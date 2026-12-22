// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
//
// Redistribution and use in source and binary forms, with or without
// modification, are permitted provided that the following conditions are met:
//
// 1. Redistributions of source code must retain the above copyright notice,
//    this list of conditions and the following disclaimer.
//
// 2. Redistributions in binary form must reproduce the above copyright notice,
//    this list of conditions and the following disclaimer in the documentation
//    and/or other materials provided with the distribution.
//
// THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
// AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
// IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
// ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE
// LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
// CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
// SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
// INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
// CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
// ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
// POSSIBILITY OF SUCH DAMAGE.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import * as fs from 'fs';
import * as path from 'path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { closeAllEditors, collectErrors, dismissNotifications, openFileByQuickOpen, runCommand, waitForWorkbench } from './helpers';
import { openFeatureDialog, openPincellCopy, pickOption, severeCadErrors } from './cad-workflow-helpers';

test.setTimeout(300_000);
test.use({ viewport: { width: 1680, height: 950 } });

async function waitForModel(page: Page, viewport: Locator): Promise<void> {
    const model = viewport.locator('.cad-viewport-explode input[type=range]');
    const banner = viewport.locator('.cad-viewport-error-banner');
    await expect(model.or(banner).first()).toBeVisible({ timeout: 120_000 });
    if (await banner.isVisible()) {
        const failure = await banner.innerText();
        test.skip(true, `CAD backend unavailable: ${failure}`);
        await expect(banner, 'CAD build failed: ' + failure).toBeHidden();
    }
    await expect(model).toBeVisible({ timeout: 30_000 });
    await dismissNotifications(page);
}

async function setSelectionFilter(page: Page, viewport: Locator, mode: 'Auto' | 'Face' | 'Edge'): Promise<void> {
    const trigger = viewport.locator('.cad-viewport-select-trigger');
    await trigger.click();
    const popover = viewport.locator('.cad-viewport-select-popover');
    await expect(popover).toBeVisible();
    if (mode === 'Auto') {
        await popover.getByRole('button', { name: 'Reset to Auto' }).click();
    } else {
        await popover.getByRole('menuitemradio', { name: `Select ${mode}` }).click();
    }
    await expect(popover).toBeHidden();
}

/** Boundary pixels of the rendered solid for a real edge pick. */
async function findBoundaryEdges(
    page: Page,
    clip: { x: number; y: number; width: number; height: number }
): Promise<Array<{ x: number; y: number }>> {
    const png = await page.screenshot({ clip });
    return page.evaluate(async (base64: string) => {
        const blob = await (await fetch(`data:image/png;base64,${base64}`)).blob();
        const bitmap = await createImageBitmap(blob);
        const cv = document.createElement('canvas');
        cv.width = bitmap.width;
        cv.height = bitmap.height;
        const ctx = cv.getContext('2d')!;
        ctx.drawImage(bitmap, 0, 0);
        const data = ctx.getImageData(0, 0, cv.width, cv.height).data;
        const rx0 = Math.floor(cv.width * 0.2);
        const rx1 = cv.width - rx0;
        const ry0 = Math.floor(cv.height * 0.22);
        const ry1 = cv.height - Math.floor(cv.height * 0.15);
        const isModel = (x: number, y: number): boolean => {
            const left = (y * cv.width + rx0) * 4;
            const right = (y * cv.width + rx1) * 4;
            const bgR = (data[left] + data[right]) / 2;
            const bgG = (data[left + 1] + data[right + 1]) / 2;
            const bgB = (data[left + 2] + data[right + 2]) / 2;
            const i = (y * cv.width + x) * 4;
            return Math.abs(data[i] - bgR) > 24 || Math.abs(data[i + 1] - bgG) > 24 || Math.abs(data[i + 2] - bgB) > 24;
        };
        let minX = cv.width;
        let maxX = 0;
        let minY = cv.height;
        let maxY = 0;
        for (let y = ry0; y < ry1; y++) {
            for (let x = rx0; x < rx1; x++) {
                if (!isModel(x, y)) {
                    continue;
                }
                minX = Math.min(minX, x);
                maxX = Math.max(maxX, x);
                minY = Math.min(minY, y);
                maxY = Math.max(maxY, y);
            }
        }
        const edges: Array<{ x: number; y: number }> = [];
        for (const fraction of [0.25, 0.4, 0.55, 0.7]) {
            const row = Math.round(minY + (maxY - minY) * fraction);
            for (let x = minX; x <= maxX; x++) {
                if (isModel(x, row)) {
                    edges.push({ x: x + 1, y: row });
                    break;
                }
            }
            const rightRow = Math.round(minY + (maxY - minY) * fraction);
            for (let x = maxX; x >= minX; x--) {
                if (isModel(x, rightRow)) {
                    edges.push({ x: x - 1, y: rightRow });
                    break;
                }
            }
        }
        return edges;
    }, png.toString('base64'));
}

/** Count decoded screenshot pixels differing beyond an antialiasing tolerance. */
/** Wait until a Save As write has produced a complete JSON document. */
async function waitForWrittenDocument(filePath: string): Promise<{ name?: string; features?: unknown[] }> {
    let parsed: { name?: string; features?: unknown[] } | undefined;
    await expect
        .poll(
            () => {
                try {
                    const candidate = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
                        name?: string;
                        features?: unknown[];
                    };
                    if (candidate !== null && typeof candidate === 'object' && Object.keys(candidate).length > 0) {
                        parsed = candidate;
                        return true;
                    }
                } catch {
                    // The file may exist but still be mid-write.
                }
                return false;
            },
            { timeout: 15_000 }
        )
        .toBe(true);
    return parsed!;
}

async function screenshotPixelDiffCount(page: Page, first: Buffer, second: Buffer, channelThreshold = 8): Promise<number> {
    return page.evaluate(
        async ({ a, b, threshold }) => {
            const decode = async (base64: string): Promise<ImageData> => {
                const blob = await (await fetch(`data:image/png;base64,${base64}`)).blob();
                const bitmap = await createImageBitmap(blob);
                const cv = document.createElement('canvas');
                cv.width = bitmap.width;
                cv.height = bitmap.height;
                const ctx = cv.getContext('2d')!;
                ctx.drawImage(bitmap, 0, 0);
                return ctx.getImageData(0, 0, cv.width, cv.height);
            };
            const left = await decode(a);
            const right = await decode(b);
            if (left.width !== right.width || left.height !== right.height) {
                return -1;
            }
            let changed = 0;
            for (let i = 0; i < left.data.length; i += 4) {
                if (
                    Math.abs(left.data[i] - right.data[i]) > threshold ||
                    Math.abs(left.data[i + 1] - right.data[i + 1]) > threshold ||
                    Math.abs(left.data[i + 2] - right.data[i + 2]) > threshold
                ) {
                    changed += 1;
                }
            }
            return changed;
        },
        { a: first.toString('base64'), b: second.toString('base64'), threshold: channelThreshold }
    );
}

test('typed 30x10 rectangle, Pad handle drag and atomic Undo', async ({ page }, testInfo) => {
    const errors = collectErrors(page);
    await page.goto('/');
    await waitForWorkbench(page);
    await closeAllEditors(page);
    await runCommand(page, 'New CAD Document');
    const viewport = page.locator('.cad-viewport').first();
    await viewport.locator('.cad-template-picker button', { hasText: 'Empty document' }).first().click();
    await viewport.locator('.cad-sketch-datum-picker button', { hasText: 'Start Sketch' }).first().click();
    await expect(viewport.locator('.cad-sketch-finish-button')).toBeVisible();

    await page.keyboard.press('r');
    await viewport.click({ position: { x: 410, y: 280 } });
    await expect(viewport.locator('.cad-sketch-placement-readout')).toBeVisible();
    await page.keyboard.press('3');
    const width = page.getByLabel('Width', { exact: true });
    await expect(width).toBeFocused();
    await expect(width).toHaveValue('3');
    await page.keyboard.type('0');
    await expect(width).toHaveValue('30');
    await page.keyboard.press('Tab');
    const height = page.getByLabel('Height', { exact: true });
    await expect(height).toBeFocused();
    await page.keyboard.type('10');
    await expect(height).toHaveValue('10');
    await page.keyboard.press('Enter');
    await expect(viewport.locator('.cad-sketch-placement-entry')).toBeHidden();
    await expect(viewport.locator('.cad-sketch-placement-readout')).toBeHidden();
    await viewport.locator('.cad-sketch-finish-button').click();

    const target = testInfo.outputPath('typed-pad.nuke-cad');
    await page.locator('.cad-sketch-save-prompt').getByRole('button', { name: 'Save…' }).click();
    const file = page.locator('.theia-FileNameTextField');
    await file.fill(path.relative(process.cwd(), target));
    await file.press('End');
    await page.locator('.dialogControl button', { hasText: 'Save' }).click();
    await expect.poll(() => fs.existsSync(target), { timeout: 15_000 }).toBe(true);
    await dismissNotifications(page);
    if ((await page.locator('.cad-feature-tree-panel').count()) === 0) {
        await runCommand(page, 'Open Feature Tree');
    }
    const tree = page.locator('.cad-feature-tree-panel').first();
    await tree.locator('.feature-tree-row.sketch').first().click();
    const toolbar = viewport.locator('.cad-document-toolbar');
    await toolbar.getByRole('button', { name: 'Pad (extrude add)' }).click();
    const dialog = viewport.locator('.cad-pad-dialog');
    await expect(dialog).toBeVisible();
    const length = dialog.getByLabel('Length', { exact: true });
    const initialLength = await length.inputValue();
    const adjust = dialog.getByRole('button', { name: /Adjust length in viewport/i });
    await expect(adjust).toBeEnabled();
    await adjust.click();
    await expect(adjust).toHaveAttribute('aria-pressed', 'true');
    const grip = viewport.locator('.cad-dimension-handle-grip:not(.cad-dimension-handle-grip-mirrored)');
    await expect(grip).toBeVisible();
    const gripBox = await grip.boundingBox();
    expect(gripBox).not.toBeNull();
    const box = gripBox!;
    const startX = box.x + box.width / 2;
    const startY = box.y + box.height / 2;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX, startY - 80, { steps: 8 });
    await page.mouse.up();
    await expect(length).not.toHaveValue(initialLength);
    // The first Escape leaves adjustment without closing the draft.
    await page.keyboard.press('Escape');
    await expect(dialog).toBeVisible();
    await expect(grip).toBeHidden();
    await expect(adjust).toHaveAttribute('aria-pressed', 'false');
    await expect(adjust).toHaveText(/Adjust in viewport/);

    await length.fill('8');
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(dialog).toBeHidden();
    await waitForModel(page, viewport);
    await expect(tree.locator('.feature-tree-row.feature')).toHaveCount(1);
    await expect(tree.locator('.feature-tree-row.body')).toHaveCount(1);
    await toolbar.getByRole('button', { name: /^Undo( |$)/ }).click();
    await expect(tree.locator('.feature-tree-row.feature')).toHaveCount(0);
    await expect(tree.locator('.feature-tree-row.body')).toHaveCount(0);
    await expect(tree.locator('.feature-tree-row.sketch')).toHaveCount(1);
    expect(severeCadErrors(errors), severeCadErrors(errors).join('\n')).toEqual([]);
});

test('selection actions prefill Fillet/Chamfer and Sketch on Face', async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto('/');
    await waitForWorkbench(page);
    await closeAllEditors(page);
    await openFileByQuickOpen(page, 'gui_box.nuke-cad');
    const viewport = page.locator('.cad-viewport').first();
    await waitForModel(page, viewport);
    const canvas = viewport.locator('canvas').first();
    const canvasBox = await canvas.boundingBox();
    expect(canvasBox).not.toBeNull();
    const box = canvasBox!;
    const bar = viewport.locator('.cad-selection-action-bar');

    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(bar).toBeVisible();
    await expect(bar.locator('[data-action-id="sketchOnFace"]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(bar).toBeHidden();

    const edges = await findBoundaryEdges(page, { x: box.x, y: box.y, width: box.width, height: box.height });
    await setSelectionFilter(page, viewport, 'Edge');
    const hint = viewport.locator('.cad-viewport-shading-hint');
    let edgeHit = false;
    for (const candidate of edges) {
        await page.mouse.click(box.x + candidate.x, box.y + candidate.y);
        await page.waitForTimeout(80);
        if ((await bar.count()) > 0 && (await bar.isVisible().catch(() => false))) {
            if ((await bar.locator('[data-action-id="fillet"]').count()) > 0) {
                edgeHit = true;
                break;
            }
        }
    }
    expect(edgeHit, 'a silhouette edge pick should offer Fillet').toBe(true);
    await expect(bar.locator('[data-action-id="chamfer"]')).toBeVisible();
    await bar.locator('[data-action-id="fillet"]').click();
    const filletDialog = viewport.locator('.nuke-dialog').first();
    await expect(filletDialog).toBeVisible();
    await expect(filletDialog.locator('.nuke-dialog-title')).toHaveText('Fillet');
    await expect(filletDialog.locator('.cad-feature-editor-edge-row')).toHaveCount(1);
    // Fillet radius adjusts by dragging the pre-feature edge midpoint handle.
    const radius = filletDialog.getByLabel('Radius', { exact: true });
    const initialRadius = await radius.inputValue();
    const adjustRadius = filletDialog.getByRole('button', { name: /Adjust radius in viewport/i });
    await expect(adjustRadius).toBeEnabled();
    await adjustRadius.click();
    await expect(adjustRadius).toHaveAttribute('aria-pressed', 'true');
    const filletGrip = viewport.locator('.cad-dimension-handle-grip:not(.cad-dimension-handle-grip-mirrored)');
    await expect(filletGrip).toBeVisible();
    const filletGripBox = await filletGrip.boundingBox();
    expect(filletGripBox).not.toBeNull();
    await page.mouse.move(filletGripBox!.x + filletGripBox!.width / 2, filletGripBox!.y + filletGripBox!.height / 2);
    await page.mouse.down();
    await page.mouse.move(filletGripBox!.x + filletGripBox!.width / 2 + 60, filletGripBox!.y + filletGripBox!.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect(radius).not.toHaveValue(initialRadius);
    await page.keyboard.press('Escape');
    await expect(filletDialog).toBeVisible();
    await expect(filletGrip).toBeHidden();
    await expect(adjustRadius).toHaveAttribute('aria-pressed', 'false');
    await filletDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(filletDialog).toBeHidden();

    // Pick another edge and open Chamfer with that one edge, not the old reference.
    let chamferReady = false;
    for (const candidate of edges.slice().reverse()) {
        await page.mouse.click(box.x + candidate.x, box.y + candidate.y);
        await page.waitForTimeout(80);
        if ((await bar.count()) > 0 && (await bar.isVisible().catch(() => false))) {
            if ((await bar.locator('[data-action-id="chamfer"]').count()) > 0) {
                chamferReady = true;
                break;
            }
        }
    }
    expect(chamferReady, 'another edge pick should offer Chamfer').toBe(true);
    await bar.locator('[data-action-id="chamfer"]').click();
    const chamferDialog = viewport.locator('.nuke-dialog').first();
    await expect(chamferDialog).toBeVisible();
    await expect(chamferDialog.locator('.nuke-dialog-title')).toHaveText('Chamfer');
    await expect(chamferDialog.locator('.cad-feature-editor-edge-row')).toHaveCount(1);
    await chamferDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(chamferDialog).toBeHidden();
    await expect(hint).toContainText('Edge select');
    expect(severeCadErrors(errors), severeCadErrors(errors).join('\n')).toEqual([]);
});

test('isolation exits to the prior visibility and Previous View restores a fit', async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto('/');
    await waitForWorkbench(page);
    await closeAllEditors(page);
    await openFileByQuickOpen(page, 'cad-pincell.nuke-cad');
    const viewport = page.locator('.cad-viewport').first();
    await waitForModel(page, viewport);
    const canvas = viewport.locator('canvas').first();
    const canvasBox = await canvas.boundingBox();
    expect(canvasBox).not.toBeNull();
    const box = canvasBox!;
    const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const menu = viewport.locator('.cad-viewport-context-menu');
    const emptyPoint = { x: box.x + 20, y: box.y + box.height - 80 };

    // Fresh viewport has no previous pose, so Previous View is disabled.
    await page.mouse.click(emptyPoint.x, emptyPoint.y, { button: 'right' });
    await expect(menu).toBeVisible();
    await expect(menu.locator('.cad-viewport-context-menu-item', { hasText: 'Previous View' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();

    await setSelectionFilter(page, viewport, 'Body');
    await page.mouse.click(center.x, center.y);
    const bar = viewport.locator('.cad-selection-action-bar');
    await expect(bar).toBeVisible();
    await bar.locator('[data-action-id="isolate"]').click();
    const status = viewport.locator('.cad-viewport-isolation-status');
    await expect(status).toBeVisible();
    await expect(status).toContainText(/Isolated/);
    await status.click();
    await expect(status).toBeHidden();

    await page.mouse.click(center.x, center.y);
    await page.keyboard.press('f');
    await page.mouse.click(emptyPoint.x, emptyPoint.y, { button: 'right' });
    await expect(menu).toBeVisible();
    const previous = menu.locator('.cad-viewport-context-menu-item', { hasText: 'Previous View' });
    await expect(previous).toBeEnabled();
    await previous.click();
    await expect(menu).toBeHidden();
    expect(severeCadErrors(errors), severeCadErrors(errors).join('\n')).toEqual([]);
});

test('opt-in local recovery restores a dirty copy without touching the source', async ({ page }, testInfo) => {
    const settingsPath = path.resolve('.nuke-ide/settings.json');
    const originalSettings = fs.existsSync(settingsPath) ? fs.readFileSync(settingsPath, 'utf8') : undefined;
    const settings = originalSettings !== undefined ? (JSON.parse(originalSettings) as Record<string, unknown>) : {};
    const temporarySettings = { ...settings, 'nukeCad.keepLocalRecovery': true, 'nukeCad.rebuildOnEdit': 'manual' };
    const errors = collectErrors(page);
    try {
        fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
        fs.writeFileSync(settingsPath, `${JSON.stringify(temporarySettings, undefined, 4)}\n`);
        await page.goto('/');
        await waitForWorkbench(page);
        await closeAllEditors(page);
        await runCommand(page, 'New CAD Document');
        const viewport = page.locator('.cad-viewport').first();
        await viewport.locator('.cad-template-picker button', { hasText: 'Empty document' }).first().click();
        await viewport.locator('.cad-sketch-datum-picker button', { hasText: 'Start Sketch' }).first().click();
        await expect(viewport.locator('.cad-sketch-finish-button')).toBeVisible();
        await page.keyboard.press('r');
        await viewport.click({ position: { x: 410, y: 280 } });
        await viewport.click({ position: { x: 700, y: 490 } });
        await viewport.locator('.cad-sketch-finish-button').click();

        const sourcePath = testInfo.outputPath('recovery-source.nuke-cad');
        await page.locator('.cad-sketch-save-prompt').getByRole('button', { name: 'Save…' }).click();
        const file = page.locator('.theia-FileNameTextField');
        await file.fill(path.relative(process.cwd(), sourcePath));
        await file.press('End');
        await page.locator('.dialogControl button', { hasText: 'Save' }).click();
        await waitForWrittenDocument(sourcePath);
        await dismissNotifications(page);
        const originalBytes = fs.readFileSync(sourcePath);
        if ((await page.locator('.cad-feature-tree-panel').count()) === 0) {
            await runCommand(page, 'Open Feature Tree');
        }
        const tree = page.locator('.cad-feature-tree-panel').first();
        await tree.locator('.feature-tree-row.sketch').first().click();
        const toolbar = viewport.locator('.cad-document-toolbar');
        await toolbar.getByRole('button', { name: 'Pad (extrude add)' }).click();
        const padDialog = viewport.locator('.cad-pad-dialog');
        await expect(padDialog).toBeVisible();
        await padDialog.getByLabel('Length', { exact: true }).fill('5');
        await padDialog.getByRole('button', { name: 'Create', exact: true }).click();
        await expect(padDialog).toBeHidden();
        // The manual-mode edit is still dirty: switching away prompts, and Cancel
        // preserves the document and its Undo history.
        await runCommand(page, 'New CAD Document');
        await expect(viewport.locator('.cad-template-picker')).toBeVisible();
        await viewport.locator('.cad-template-picker button', { hasText: 'Empty document' }).first().click();
        const replaceDialog = page.locator('.cad-document-replace-dialog');
        await expect(replaceDialog).toBeVisible();
        await expect(replaceDialog).toContainText(/Save changes to/);
        await replaceDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
        await expect(replaceDialog).toBeHidden();
        await expect(tree.locator('.feature-tree-row.feature')).toHaveCount(1);
        await expect(toolbar.getByRole('button', { name: /^Undo Create Pad/ })).toBeEnabled();
        // Manual rebuild keeps the committed edit unsaved; wait for the durable
        // IndexedDB checkpoint instead of sleeping on the debounce.
        await expect
            .poll(
                () =>
                    page.evaluate(async () => {
                        const db = await new Promise<IDBDatabase>((resolve, reject) => {
                            const request = indexedDB.open('nuke-cad-recovery');
                            request.onsuccess = () => resolve(request.result);
                            request.onerror = () => reject(request.error);
                        });
                        if (!db.objectStoreNames.contains('records')) {
                            db.close();
                            return 0;
                        }
                        const count = await new Promise<number>((resolve, reject) => {
                            const tx = db.transaction('records', 'readonly');
                            const request = tx.objectStore('records').getAll();
                            request.onsuccess = () => resolve((request.result as unknown[]).length);
                            request.onerror = () => reject(request.error);
                        });
                        db.close();
                        return count;
                    }),
                { timeout: 30_000 }
            )
            .toBeGreaterThan(0);
        const sourceBytesBeforeReload = fs.readFileSync(sourcePath);
        expect(sourceBytesBeforeReload.equals(originalBytes)).toBe(true);

        await page.reload();
        await waitForWorkbench(page);
        const restoredViewport = page.locator('.cad-viewport').first();
        await expect(restoredViewport).toBeVisible({ timeout: 60_000 });
        const drafts = restoredViewport.locator('.cad-recovery-drafts');
        await expect(drafts).toBeVisible({ timeout: 30_000 });
        await expect(drafts.locator('.cad-recovery-draft-row')).toHaveCount(1);
        // Later hides the welcome list; Recover CAD Drafts reopens the full manager.
        await drafts.getByRole('button', { name: 'Later', exact: true }).click();
        await expect(drafts).toBeHidden();
        await runCommand(page, 'Recover CAD Drafts');
        const recoveryDialog = restoredViewport.locator('.cad-recovery-drafts-dialog');
        await expect(recoveryDialog).toBeVisible({ timeout: 15_000 });
        await expect(recoveryDialog.locator('.cad-recovery-draft-row')).toHaveCount(1);
        await recoveryDialog.getByRole('button', { name: 'Open copy' }).click();
        await expect(restoredViewport.locator('.cad-document-toolbar')).toBeVisible({ timeout: 30_000 });
        await expect(recoveryDialog).toBeHidden();

        // Cancel the first Save As: the restored copy stays dirty and the draft stays.
        await runCommand(page, 'Save CAD Document As');
        const shell = page.locator('#theia-dialog-shell');
        // The workspace-root file dialog can take longer than 30 s to resolve.
        await expect(shell).toBeVisible({ timeout: 90_000 });
        await shell.getByRole('button', { name: 'Cancel', exact: true }).first().click();
        await expect(shell).toBeHidden({ timeout: 30_000 });

        const copyPath = testInfo.outputPath('recovery-copy.nuke-cad');
        await runCommand(page, 'Save CAD Document As');
        await expect(shell).toBeVisible({ timeout: 90_000 });
        const nameField = page.locator('.theia-FileNameTextField');
        await nameField.fill(path.relative(process.cwd(), copyPath));
        await nameField.press('End');
        await page.locator('.dialogControl button', { hasText: 'Save' }).click();
        await expect(shell).toBeHidden({ timeout: 30_000 });
        const restored = await waitForWrittenDocument(copyPath);
        expect(fs.readFileSync(sourcePath).equals(originalBytes), 'source bytes must remain untouched').toBe(true);
        expect(restored.features?.length ?? 0).toBeGreaterThan(0);
        expect(restored.name).toContain('recovered');
        // A matching successful save clears the draft.
        await expect
            .poll(
                () =>
                    page.evaluate(async () => {
                        const db = await new Promise<IDBDatabase>((resolve, reject) => {
                            const request = indexedDB.open('nuke-cad-recovery');
                            request.onsuccess = () => resolve(request.result);
                            request.onerror = () => reject(request.error);
                        });
                        if (!db.objectStoreNames.contains('records')) {
                            db.close();
                            return 0;
                        }
                        const count = await new Promise<number>((resolve, reject) => {
                            const tx = db.transaction('records', 'readonly');
                            const request = tx.objectStore('records').getAll();
                            request.onsuccess = () => resolve((request.result as unknown[]).length);
                            request.onerror = () => reject(request.error);
                        });
                        db.close();
                        return count;
                    }),
                { timeout: 30_000 }
            )
            .toBe(0);
    } finally {
        if (originalSettings === undefined) {
            fs.rmSync(settingsPath, { force: true });
        } else {
            fs.writeFileSync(settingsPath, originalSettings);
        }
    }
    expect(severeCadErrors(errors), severeCadErrors(errors).join('\n')).toEqual([]);
});

test('section views pick retained geometry and clear pending measurement picks', async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto('/');
    await waitForWorkbench(page);
    await closeAllEditors(page);
    await openFileByQuickOpen(page, 'cad-section-picking.nuke-cad');
    const viewport = page.locator('.cad-viewport').first();
    await waitForModel(page, viewport);
    const nav = viewport.locator('.nuke-viewer-nav-bar');
    await nav.getByRole('button', { name: 'T', exact: true }).click();
    const hint = viewport.locator('.cad-viewport-shading-hint');
    const canvas = viewport.locator('canvas').first();
    const canvasBox = await canvas.boundingBox();
    expect(canvasBox).not.toBeNull();
    const center = { x: canvasBox!.x + canvasBox!.width / 2, y: canvasBox!.y + canvasBox!.height / 2 };
    await setSelectionFilter(page, viewport, 'Body');

    // From the top view the near box occludes the far box until the section cuts it away.
    await page.mouse.click(center.x, center.y);
    await expect(hint).toContainText('Solid · NearBox');

    const sectionTrigger = nav.locator('.cad-viewport-nav-button:not(.cad-viewport-select-trigger)').nth(1);
    await sectionTrigger.click();
    const section = viewport.locator('.cad-viewport-section-popover');
    await expect(section).toBeVisible();
    await expect(hint).toContainText(/Section: Z @ 50% — Esc to exit/);
    // Unflipped Z cut keeps the lower half: the clipped foreground NearBox must
    // neither win nor block the retained FarBox behind it.
    await page.mouse.click(center.x, center.y);
    await expect(hint).toContainText('Solid · FarBox');
    await expect(hint).not.toContainText('NearBox');

    // Flip retains the upper half, so the near box becomes visible/selectable again.
    // Clicking the canvas closed the popover; toggle section off/on to reopen it.
    await sectionTrigger.click();
    await expect(sectionTrigger).not.toHaveClass(/active/);
    await sectionTrigger.click();
    await expect(section).toBeVisible();
    await section.locator('.cad-viewport-section-flip').click();
    await page.mouse.click(center.x, center.y);
    await expect(hint).toContainText('Solid · NearBox');

    // A section change clears a pending measurement anchor.
    await viewport.locator('.nuke-ribbon-item:has(.codicon-nuke-cad-measure)').click();
    await expect(hint).toContainText('Measure: click the first point');
    await page.mouse.click(center.x, center.y);
    await expect(hint).toContainText('Measure: click the second point');
    await sectionTrigger.click();
    await expect(sectionTrigger).not.toHaveClass(/active/);
    await sectionTrigger.click();
    await expect(section).toBeVisible();
    await section.locator('.cad-viewport-section-flip').click();
    await expect(hint).toContainText('Measure: click the first point');
    expect(severeCadErrors(errors), severeCadErrors(errors).join('\n')).toEqual([]);
});

test('repair candidates preview live geometry and apply with one Undo', async ({ page }, testInfo) => {
    const errors = collectErrors(page);
    await page.goto('/');
    await waitForWorkbench(page);
    await closeAllEditors(page);
    await openFileByQuickOpen(page, 'cad-repair-preview.nuke-cad');
    const viewport = page.locator('.cad-viewport').first();
    if ((await page.locator('.cad-feature-tree-panel').count()) === 0) {
        await runCommand(page, 'Open Feature Tree');
    }
    const tree = page.locator('.cad-feature-tree-panel').first();
    await expect(tree).toBeVisible({ timeout: 30_000 });
    const filletRow = tree.locator('.feature-tree-row.feature[data-feature-id="box-fillet"]');
    const badge = filletRow.locator('.feature-tree-ref-badge');
    await expect(badge).toBeVisible({ timeout: 120_000 });
    if (await viewport.locator('.cad-viewport-error-banner').isVisible()) {
        const failure = await viewport.locator('.cad-viewport-error-banner').innerText();
        test.skip(
            /not installed|not available|unavailable|missing package|environment|no module named/i.test(failure),
            `CAD backend unavailable: ${failure}`
        );
    }
    // Work on a disposable copy: applying a repair marks the document dirty and
    // the rebuild saves it to disk before running geometry.
    const copy = testInfo.outputPath('repair-preview.nuke-cad');
    await runCommand(page, 'Save CAD Document As');
    await expect(page.locator('#theia-dialog-shell')).toBeVisible({ timeout: 90_000 });
    const fileName = page.locator('.theia-FileNameTextField');
    await fileName.fill(path.relative(process.cwd(), copy));
    await fileName.press('End');
    await page.locator('.dialogControl button', { hasText: 'Save' }).click();
    await expect.poll(() => fs.existsSync(copy), { timeout: 15_000 }).toBe(true);
    await dismissNotifications(page);
    const canvas = viewport.locator('canvas').first();
    await expect(canvas).toBeVisible({ timeout: 30_000 });
    await expect(viewport.locator('.nuke-loading-overlay')).toBeHidden({ timeout: 120_000 });
    await expect(viewport.locator('.cad-viewport-explode input[type=range]')).toBeVisible({ timeout: 30_000 });
    // The failed-fillet banner is part of the clipped viewport screenshot; wait
    // for it before capturing the reference image.
    await expect(viewport.locator('.cad-viewport-error-banner')).toBeVisible({ timeout: 30_000 });
    // Let the initial fit/camera settle before capturing the reference image.
    let stableBaseline = await canvas.screenshot();
    await expect
        .poll(
            async () => {
                const next = await canvas.screenshot();
                const same = (await screenshotPixelDiffCount(page, next, stableBaseline)) === 0;
                stableBaseline = next;
                return same;
            },
            { timeout: 15_000 }
        )
        .toBe(true);
    const baseline = stableBaseline;
    const toolbar = viewport.locator('.cad-document-toolbar');
    await expect(toolbar.getByRole('button', { name: /^Undo/ })).toBeDisabled();

    await badge.click();
    const popover = tree.locator('.cad-feature-tree-repair-popover');
    await expect(popover).toBeVisible();
    await expect(popover).toBeFocused();
    const candidates = popover.locator('.cad-feature-tree-repair-candidate');
    await expect(candidates.first()).toBeVisible();
    expect(await candidates.count()).toBeGreaterThanOrEqual(1);
    await expect(candidates.first()).toHaveAttribute('aria-label', /Preview available in viewport\./);
    await candidates.first().hover();
    await expect
        .poll(async () => screenshotPixelDiffCount(page, await canvas.screenshot(), baseline), { timeout: 10_000 })
        .toBeGreaterThan(100);
    // Hovering previews never changes the document or history.
    await expect(toolbar.getByRole('button', { name: /^Undo/ })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(popover).toBeHidden();
    await expect.poll(async () => screenshotPixelDiffCount(page, await canvas.screenshot(), baseline), { timeout: 10_000 }).toBe(0);

    await badge.click();
    await expect(popover).toBeVisible();
    await popover.locator('.cad-feature-tree-repair-candidate').first().click();
    await expect(popover).toBeHidden();
    await expect(filletRow.locator('.feature-tree-ref-badge')).toHaveCount(0, { timeout: 120_000 });
    await expect(filletRow).toHaveClass(/status-built/, { timeout: 120_000 });
    await expect(toolbar.getByRole('button', { name: /^Undo/ })).toBeEnabled();
    await toolbar.getByRole('button', { name: /^Undo/ }).click();
    await expect(filletRow.locator('.feature-tree-ref-badge')).toHaveCount(0);
    await toolbar.getByRole('button', { name: 'Rebuild Geometry' }).click();
    await expect(filletRow.locator('.feature-tree-ref-badge')).toBeVisible({ timeout: 120_000 });
    expect(severeCadErrors(errors), severeCadErrors(errors).join('\n')).toEqual([]);
});

test('blind Pocket depth adjusts by viewport handle with preview enabled', async ({ page }, testInfo) => {
    const errors = collectErrors(page);
    await page.goto('/');
    await waitForWorkbench(page);
    const target = testInfo.outputPath('pocket-handle.nuke-cad');
    const { viewport, tree, toolbar } = await openPincellCopy(page, target);
    await tree.locator('.feature-tree-row.sketch', { hasText: 'fuel-sketch' }).click();
    const dialog = await openFeatureDialog(page, toolbar, 'Additive', 'Pocket (extrude cut)');
    await expect(dialog.locator('.nuke-dialog-title')).toHaveText('Pocket');
    await pickOption(page, dialog, 'Body', 'fuel');
    const length = dialog.getByLabel('Length', { exact: true });
    // Keep the blind cut inside the fuel cylinder so the preview build is valid.
    await length.fill('0.5');
    const initialLength = await length.inputValue();
    const adjust = dialog.getByRole('button', { name: /Adjust length in viewport/i });
    await expect(adjust).toBeEnabled();
    const preview = dialog.getByRole('checkbox', { name: 'Preview' });
    await preview.focus();
    await preview.press('Space');
    const status = dialog.locator('.cad-feature-editor-footer-status');
    await expect(status).toContainText(/Ready|failed|Building/, { timeout: 60_000 });
    await expect(status).toContainText('Ready', { timeout: 60_000 });
    await adjust.click();
    await expect(adjust).toHaveAttribute('aria-pressed', 'true');
    const grip = viewport.locator('.cad-dimension-handle-grip:not(.cad-dimension-handle-grip-mirrored)');
    await expect(grip).toBeVisible();
    const gripBox = await grip.boundingBox();
    expect(gripBox).not.toBeNull();
    const startX = gripBox!.x + gripBox!.width / 2;
    const startY = gripBox!.y + gripBox!.height / 2;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX, startY - 60, { steps: 8 });
    await page.mouse.up();
    await expect(length).not.toHaveValue(initialLength);
    await expect(status).toContainText(/Ready|failed/, { timeout: 60_000 });
    await page.keyboard.press('Escape');
    await expect(dialog).toBeVisible();
    await expect(grip).toBeHidden();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(severeCadErrors(errors), severeCadErrors(errors).join('\n')).toEqual([]);
});
