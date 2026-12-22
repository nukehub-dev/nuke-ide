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
import { closeAllEditors, collectErrors, dismissNotifications, runCommand, waitForWorkbench } from './helpers';

test.setTimeout(300_000);
test.use({ viewport: { width: 1680, height: 850 } });

async function openPincellCopy(page: Page, target: string): Promise<{ viewport: Locator; tree: Locator }> {
    await page.goto('/');
    await waitForWorkbench(page);
    await closeAllEditors(page);
    await runCommand(page, 'New CAD Document');
    const viewport = page.locator('.cad-viewport').first();
    await viewport.locator('.cad-template-picker button', { hasText: 'Empty document' }).first().click();
    await viewport.getByRole('button', { name: 'Cancel sketch setup' }).click();
    // Opening a fixture and immediately saving a disposable copy keeps edits and
    // sidecars under this test's output directory.
    await page.locator('#theia-app-shell').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press('Control+P');
    const input = page.locator('.quick-input-widget input');
    await expect(input).toBeVisible({ timeout: 10_000 });
    await input.fill('cad-pincell.nuke-cad');
    const row = page.locator('.quick-input-widget .monaco-list-row', { hasText: 'cad-pincell.nuke-cad' }).first();
    await expect(row).toBeVisible({ timeout: 120_000 });
    await row.click();
    const model = viewport.locator('.cad-viewport-explode input[type=range]');
    const banner = viewport.locator('.cad-viewport-error-banner');
    await expect(model.or(banner).first()).toBeVisible({ timeout: 120_000 });
    if (await banner.isVisible()) {
        test.skip(true, `CAD backend unavailable: ${(await banner.allTextContents())[0] ?? 'build failed'}`);
    }
    await dismissNotifications(page);
    await runCommand(page, 'Save CAD Document As');
    await expect(page.locator('#theia-dialog-shell')).toBeVisible({ timeout: 30_000 });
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
    await expect(tree).toBeVisible({ timeout: 30_000 });
    return { viewport, tree };
}

async function openFeatureDialog(page: Page, toolbar: Locator, group: string, label: string): Promise<Locator> {
    const section = toolbar.locator(`[role="group"][aria-label="${group}"]`);
    const tile = section.getByRole('button', { name: label, exact: true });
    if ((await tile.count()) > 0 && (await tile.isVisible().catch(() => false))) {
        await tile.click();
    } else {
        await section.locator('.nuke-ribbon-menu-trigger').click();
        const menu = page.locator('.nuke-ribbon-menu');
        await expect(menu).toBeVisible();
        const row = menu.locator('[role="menuitem"]', { hasText: label }).first();
        await expect(row).toBeEnabled();
        await row.click();
    }
    const dialog = page.locator('.cad-feature-editor-dialog').first();
    await expect(dialog).toBeVisible({ timeout: 15_000 });
    return dialog;
}

async function pickOption(page: Page, dialog: Locator, name: string, value: string): Promise<void> {
    await dialog.getByRole('combobox', { name, exact: true }).click();
    const list = page.locator('.nuke-select-list');
    await expect(list).toBeVisible();
    await list.getByText(value, { exact: true }).click();
}

function savedDocument(target: string): { bodies: Array<{ id: string; label?: string }>; features: Array<Record<string, unknown>> } {
    return JSON.parse(fs.readFileSync(target, 'utf8')) as {
        bodies: Array<{ id: string; label?: string }>;
        features: Array<Record<string, unknown>>;
    };
}

test('Pocket edits preserve the fuel body label, validation, history labels and round trips', async ({ page }, testInfo) => {
    const errors = collectErrors(page);
    const target = testInfo.outputPath('pincell-pocket.nuke-cad');
    const { viewport, tree } = await openPincellCopy(page, target);
    const toolbar = viewport.locator('.cad-document-toolbar').first();

    await tree.locator('.feature-tree-row.sketch', { hasText: 'fuel-sketch' }).click();
    const dialog = await openFeatureDialog(page, toolbar, 'Additive', 'Pocket (extrude cut)');
    await expect(dialog.locator('.nuke-dialog-title')).toHaveText('Pocket');
    // Disabled preview must not claim to be building.
    await expect(dialog.locator('.cad-feature-editor-footer-status')).toHaveText('Show the preview in the viewport.');
    // Existing bodies keep their saved label: no label input for Pocket.
    await expect(dialog.getByLabel('Label', { exact: true })).toHaveCount(0);
    await pickOption(page, dialog, 'Body', 'fuel');

    const length = dialog.getByLabel('Length', { exact: true });
    const create = dialog.getByRole('button', { name: 'Create', exact: true });
    await length.fill('0');
    await create.click();
    await expect(length).toBeFocused();
    await expect(dialog.getByRole('alert')).toContainText('greater than zero');
    await length.fill('0.2');
    const previewCheck = dialog.getByRole('checkbox', { name: 'Preview' });
    await previewCheck.focus();
    await previewCheck.press('Space');
    await expect(dialog.locator('.cad-feature-editor-footer-status')).toContainText(/Building…|Ready|failed|Preview/, { timeout: 60_000 });
    await previewCheck.press('Space');
    await expect(dialog.locator('.cad-feature-editor-footer-status')).toHaveText('Show the preview in the viewport.');
    await create.click();
    await expect(dialog).toBeHidden({ timeout: 15_000 });

    await expect.poll(() => savedDocument(target).features.length, { timeout: 60_000 }).toBe(4);
    const saved = savedDocument(target);
    expect(saved.bodies.map((body) => body.label)).toEqual(['clad', 'fuel', 'moderator']);
    const pocket = saved.features.find((feature) => feature.type === 'pocket') as
        { body: string; params: { length?: number; label?: string } } | undefined;
    expect(pocket?.body).toBe('body-2');
    expect(pocket?.params.length).toBe(0.2);
    expect(pocket?.params.label).toBeUndefined();

    // Let the creation build finish before driving undo/redo and an edit, so
    // the edit's debounced rebuild is not queued behind the initial build.
    const pocketRow = tree.locator('.feature-tree-row.feature', { hasText: 'pocket' }).first();
    await expect(pocketRow).toHaveAttribute('aria-label', /Built/, { timeout: 120_000 });

    // One named undo step removes the pocket; redo restores it.
    const undo = toolbar.getByRole('button', { name: /^Undo( |$)/ });
    await expect(undo).toHaveAccessibleName(/Undo Create Pocket/);
    await undo.click();
    await expect(tree.locator('.feature-tree-row.feature')).toHaveCount(3);
    const redo = toolbar.getByRole('button', { name: /^Redo( |$)/ });
    await expect(redo).toHaveAccessibleName(/Redo Create Pocket/);
    await redo.click();
    await expect(tree.locator('.feature-tree-row.feature')).toHaveCount(4);

    // Edit round trip: Save persists the new length; Cancel leaves it intact.
    await pocketRow.getByRole('button', { name: /Edit parameters/i }).click();
    const editDialog = page.locator('.cad-feature-editor-dialog').first();
    await expect(editDialog.locator('.nuke-dialog-title')).toHaveText('Edit Pocket');
    const editLength = editDialog.getByLabel('Length', { exact: true });
    await expect(editLength).toHaveValue('0.2');
    await editLength.fill('0.3');
    await editDialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(editDialog).toBeHidden({ timeout: 15_000 });
    await expect
        .poll(() => (savedDocument(target).features.find((feature) => feature.type === 'pocket')?.params as { length?: number }).length, {
            timeout: 60_000
        })
        .toBe(0.3);

    await pocketRow.getByRole('button', { name: /Edit parameters/i }).click();
    await expect(editLength).toHaveValue('0.3');
    await editLength.fill('0.4');
    await page.keyboard.press('Escape');
    await expect(editDialog).toBeHidden();
    expect((savedDocument(target).features.find((feature) => feature.type === 'pocket')?.params as { length?: number }).length).toBe(0.3);

    const severe = errors.filter((error) => !error.includes('l10n') && !error.includes('localization bundles'));
    expect(severe, severe.join('\n')).toEqual([]);
});

test('Revolve, Groove, Fillet and Chamfer validate drafts and preview states without changing the model', async ({ page }, testInfo) => {
    const errors = collectErrors(page);
    const target = testInfo.outputPath('pincell-dialogs.nuke-cad');
    const { viewport, tree } = await openPincellCopy(page, target);
    const toolbar = viewport.locator('.cad-document-toolbar').first();
    const selectSketch = async (): Promise<void> => {
        await tree.locator('.feature-tree-row.sketch', { hasText: 'fuel-sketch' }).click();
    };

    await selectSketch();
    const revolve = await openFeatureDialog(page, toolbar, 'Additive', 'Revolve');
    await expect(revolve.locator('.nuke-dialog-title')).toHaveText('Revolve');
    await expect(revolve.locator('.cad-feature-editor-footer-status')).toHaveText('Show the preview in the viewport.');
    // The label names a newly created body only; existing bodies keep their label.
    await expect(revolve.getByLabel('Label', { exact: true })).toHaveCount(0);
    await pickOption(page, revolve, 'Body', 'New body');
    await expect(revolve.getByLabel('Label', { exact: true })).toHaveCount(1);
    await pickOption(page, revolve, 'Body', 'clad');
    await expect(revolve.getByLabel('Label', { exact: true })).toHaveCount(0);
    const angle = revolve.getByLabel('Angle (°)', { exact: true });
    await angle.fill('0');
    await revolve.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(angle).toBeFocused();
    await expect(revolve.getByRole('alert')).toContainText('greater than 0°');
    await angle.fill('120');
    await expect(revolve).toContainText('Revolve 120° about the Z axis');
    await pickOption(page, revolve, 'End', 'Up to face');
    await expect(revolve.getByRole('checkbox', { name: 'Preview' })).toBeDisabled();
    await expect(revolve.locator('.cad-feature-editor-footer-status')).toContainText('Correct the highlighted fields to preview.');
    await pickOption(page, revolve, 'End', 'Blind');
    await angle.fill('360');
    await expect(revolve).toContainText('Full revolution (360°) about the Z axis');
    await revolve.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(revolve).toBeHidden();

    await selectSketch();
    const groove = await openFeatureDialog(page, toolbar, 'Additive', 'Groove');
    await expect(groove.locator('.nuke-dialog-title')).toHaveText('Groove');
    await groove.getByRole('combobox', { name: 'Body', exact: true }).click();
    const grooveOptions = await page.locator('.nuke-select-list [role="option"]').allTextContents();
    expect(grooveOptions.map((text) => text.trim())).not.toContain('New body');
    await page.locator('.nuke-select-list [role="option"]').first().click();
    await groove.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(groove).toBeHidden();

    const fillet = await openFeatureDialog(page, toolbar, 'Dress-up', 'Fillet');
    await expect(fillet.locator('.nuke-dialog-title')).toHaveText('Fillet');
    await expect(fillet.locator('.cad-feature-editor-footer-status')).toHaveText('Correct the highlighted fields to preview.');
    await expect(fillet.getByLabel('Label', { exact: true })).toHaveCount(0);
    const pickEdges = fillet.getByRole('button', { name: 'Pick edges', exact: true });
    await fillet.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(pickEdges).toBeFocused();
    await expect(fillet.getByRole('alert')).toContainText('Select at least one edge');
    await pickEdges.click();
    await expect(fillet.getByRole('button', { name: 'Cancel pick', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(fillet.getByRole('button', { name: 'Pick edges', exact: true })).toBeVisible();
    await expect(fillet).toBeVisible();
    await fillet.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(fillet).toBeHidden();

    const chamfer = await openFeatureDialog(page, toolbar, 'Dress-up', 'Chamfer');
    await expect(chamfer.locator('.nuke-dialog-title')).toHaveText('Chamfer');
    await expect(chamfer.locator('.cad-feature-editor-footer-status')).toHaveText('Correct the highlighted fields to preview.');
    await pickOption(page, chamfer, 'Mode', 'Two distances');
    await expect(chamfer.getByLabel('Distance 1', { exact: true })).toBeVisible();
    await chamfer.getByLabel('Distance 1', { exact: true }).fill('0');
    await chamfer.getByLabel('Distance 2', { exact: true }).fill('0');
    await pickOption(page, chamfer, 'Mode', 'Distance + angle');
    await chamfer.getByLabel('Distance', { exact: true }).fill('1');
    await chamfer.getByLabel('Angle (°)', { exact: true }).fill('90');
    await chamfer.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(chamfer.getByRole('alert')).toContainText('Select at least one edge for Chamfer.');
    await chamfer.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(chamfer).toBeHidden();

    expect(savedDocument(target).features.map((feature) => feature.type)).toEqual(['pad', 'pad', 'pad']);
    const severe = errors.filter((error) => !error.includes('l10n') && !error.includes('localization bundles'));
    expect(severe, severe.join('\n')).toEqual([]);
});
