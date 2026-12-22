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

import { expect, test, type Locator, type Page } from '@playwright/test';
import { closeAllEditors, collectErrors, dismissNotifications, openFileByQuickOpen, waitForWorkbench } from './helpers';
import { severeCadErrors } from './cad-workflow-helpers';

test.setTimeout(240_000);

async function selectMode(page: Page, viewport: Locator, mode: string): Promise<void> {
    const trigger = viewport.locator('.cad-viewport-select-trigger');
    await trigger.click();
    const popover = viewport.locator('.cad-viewport-select-popover');
    await expect(popover).toBeVisible();
    if (mode === 'Reset to Auto') {
        await popover.getByRole('button', { name: 'Reset to Auto' }).click();
    } else {
        await popover.getByRole('menuitemradio', { name: `Select ${mode}` }).click();
    }
    await expect(popover).toBeHidden();
    await expect(trigger).toHaveAccessibleName(`Selection filter: ${mode === 'Reset to Auto' ? 'Auto' : mode}`);
}

/**
 * Find projected boundary pixels of the rendered solid: the topmost model pixel
 * (a silhouette vertex) and a left-boundary pixel at mid height (a silhouette
 * edge). Decoding uses the browser's native image bitmap support.
 */
async function findModelPixels(
    page: Page,
    clip: { x: number; y: number; width: number; height: number }
): Promise<{ vertices: Array<{ x: number; y: number }>; edges: Array<{ x: number; y: number }> }> {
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
        // The viewport backdrop can be a vertical gradient: compare each pixel
        // with the background sampled at the left/right edges of its own row.
        // Keep the scan inside the central model region, clear of viewport
        // chrome overlays (assembly panel, view cube, status pill).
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
        // Extreme points of the rendered solid are projected silhouette corners.
        type Point = { x: number; y: number };
        type Ranked = { point: Point; rank: number };
        const extrema: Record<string, Ranked> = {};
        let minX = cv.width;
        let maxX = 0;
        let minY = cv.height;
        let maxY = 0;
        const consider = (key: string, x: number, y: number, rank: number): void => {
            const current = extrema[key];
            if (current === undefined || rank < current.rank) {
                extrema[key] = { point: { x, y }, rank };
            }
        };
        for (let y = ry0; y < ry1; y++) {
            for (let x = rx0; x < rx1; x++) {
                if (!isModel(x, y)) {
                    continue;
                }
                minX = Math.min(minX, x);
                maxX = Math.max(maxX, x);
                minY = Math.min(minY, y);
                maxY = Math.max(maxY, y);
                consider('top', x, y, y);
                consider('bottom', x, y, -y);
                consider('left', x, y, x);
                consider('right', x, y, -x);
                consider('tl', x, y, x + y);
                consider('tr', x, y, -x + y);
                consider('bl', x, y, x - y);
                consider('br', x, y, -x - y);
            }
        }
        const vertices: Point[] = [];
        for (const entry of Object.values(extrema)) {
            if (!vertices.some((point) => Math.abs(point.x - entry.point.x) <= 2 && Math.abs(point.y - entry.point.y) <= 2)) {
                vertices.push(entry.point);
            }
        }
        // Boundary pixels along silhouette rows lie on visible edge lines.
        const edges: Point[] = [];
        for (const fraction of [0.25, 0.4, 0.55, 0.7]) {
            const row = Math.round(minY + (maxY - minY) * fraction);
            for (let x = minX; x <= maxX; x++) {
                if (isModel(x, row)) {
                    edges.push({ x: x + 1, y: row });
                    break;
                }
            }
        }
        return { vertices, edges };
    }, png.toString('base64'));
}
test('selection filters gate kinds explicitly, keep Auto unchanged and reset to Auto locally', async ({ page }) => {
    const errors = collectErrors(page);
    await page.setViewportSize({ width: 1600, height: 950 });
    await page.goto('/');
    await waitForWorkbench(page);
    await closeAllEditors(page);
    await openFileByQuickOpen(page, 'gui_box.nuke-cad');
    const viewport = page.locator('.cad-viewport').first();
    const banner = viewport.locator('.cad-viewport-error-banner');
    const explode = viewport.locator('.cad-viewport-explode input[type=range]');
    await expect(explode.or(banner).first()).toBeVisible({ timeout: 120_000 });
    if (await banner.isVisible()) {
        test.skip(true, `CAD backend unavailable: ${(await banner.allTextContents())[0] ?? 'build failed'}`);
    }
    await dismissNotifications(page);
    const canvas = viewport.locator('canvas').first();
    const box = await canvas.boundingBox();
    if (!box) {
        throw new Error('selection filter test needs a laid-out canvas');
    }
    const hint = viewport.locator('.cad-viewport-shading-hint');
    const trigger = viewport.locator('.cad-viewport-select-trigger');
    await expect(trigger).toHaveAccessibleName('Selection filter: Auto');

    // Menu lists all five modes and offers reset only when away from Auto.
    await trigger.click();
    const popover = viewport.locator('.cad-viewport-select-popover');
    await expect(popover.locator('[role="menuitemradio"]')).toHaveCount(5);
    await expect(popover.getByRole('menuitemradio', { name: 'Select Auto' })).toHaveAttribute('aria-checked', 'true');
    await expect(popover.getByRole('menuitemradio', { name: 'Select Vertex' })).toBeEnabled();
    await expect(popover.getByRole('button', { name: 'Reset to Auto' })).toHaveCount(0);
    await popover.getByRole('menuitemradio', { name: 'Select Body' }).click();
    await expect(trigger).toHaveAccessibleName('Selection filter: Body');
    await expect(hint).toContainText('Body select: click a body');

    // Body mode selects the owning body without changing the document.
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(hint).toContainText(/Solid · /);
    await expect(page.locator('.cad-document-toolbar-dirty')).toHaveCount(0);

    // Reset to Auto clears the detail and removes the filter status.
    await selectMode(page, viewport, 'Reset to Auto');
    await expect(hint).toBeHidden();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(hint).toBeHidden();

    // Face mode picks one face and shows the precise-mode hint.
    await selectMode(page, viewport, 'Face');
    await expect(hint).toContainText('Face select: single pick');
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(hint).toContainText(/Face · .+ · Face \d+/);

    // Edge mode picks the nearest silhouette edge; a face-center click misses.
    const pixels = await findModelPixels(page, { x: box.x, y: box.y, width: box.width, height: box.height });
    await selectMode(page, viewport, 'Edge');
    await expect(hint).toContainText('Edge select: single pick');
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(hint).not.toContainText('Edge ·');
    let edgeHit = false;
    for (const candidate of pixels.edges) {
        await page.mouse.click(box.x + candidate.x, box.y + candidate.y);
        await page.waitForTimeout(80);
        if (/Edge · .+ · Edge \d+/.test((await hint.textContent()) ?? '')) {
            edgeHit = true;
            break;
        }
    }
    expect(edgeHit, 'a silhouette boundary click should pick an edge').toBe(true);
    await expect(hint).toContainText('Edge select: single pick');

    // Vertex mode picks a topological vertex from the silhouette.
    await selectMode(page, viewport, 'Vertex');
    await expect(hint).toContainText('Vertex select: single pick');
    let vertexHit = false;
    for (const candidate of pixels.vertices) {
        await page.mouse.click(box.x + candidate.x, box.y + candidate.y);
        await page.waitForTimeout(80);
        if (/Vertex · .+ · Vertex \d+/.test((await hint.textContent()) ?? '')) {
            vertexHit = true;
            break;
        }
    }
    expect(vertexHit, `a silhouette extreme click should pick a vertex: ${JSON.stringify(pixels)}`).toBe(true);

    // First Esc dismisses the contextual selection bar while preserving the
    // picked item; the next Esc clears the picked item and keeps the mode.
    await page.keyboard.press('Escape');
    await expect(viewport.locator('.cad-selection-action-bar')).toBeHidden();
    await expect(hint).toContainText(/Vertex ·/);
    await page.keyboard.press('Escape');
    await expect(hint).not.toContainText(/Vertex ·/);
    await expect(trigger).toHaveAccessibleName('Selection filter: Vertex');
    await selectMode(page, viewport, 'Reset to Auto');
    await expect(trigger).toHaveAccessibleName('Selection filter: Auto');
    await expect(page.locator('.cad-document-toolbar-dirty')).toHaveCount(0);

    expect(severeCadErrors(errors), severeCadErrors(errors).join('\n')).toEqual([]);
});
