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
import { expect, test, type Locator, type Page } from '@playwright/test';
import { collectErrors, dismissNotifications, runCommand } from './helpers';
import { openPincellCopy, savedDocument, severeCadErrors } from './cad-workflow-helpers';

test.setTimeout(300_000);

async function openMeasurements(page: Page, viewport: Locator): Promise<Locator> {
    const inspect = viewport.locator('.cad-document-toolbar [role="group"][aria-label="Inspect"]');
    const promoted = inspect.locator('.nuke-ribbon-item:has(.codicon-list-unordered)');
    if (await promoted.isVisible()) {
        await promoted.click();
    } else {
        await inspect.locator('.nuke-ribbon-menu-trigger').click();
        const menuItem = page.locator('.nuke-ribbon-menu [role="menuitem"]:has(.codicon-list-unordered)').first();
        await expect(menuItem).toBeVisible();
        await menuItem.click();
    }
    const popover = viewport.locator('.cad-viewport-measure-popover');
    await expect(popover).toBeVisible({ timeout: 30_000 });
    return popover;
}

async function setExplode(page: Page, slider: Locator, percent: number): Promise<void> {
    await slider.evaluate((element: HTMLInputElement, value: string) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        setter?.call(element, value);
        element.dispatchEvent(new Event('input', { bubbles: true }));
        element.dispatchEvent(new Event('change', { bubbles: true }));
    }, String(percent));
}

test('exploded-view readings warn, stay temporary, cannot pin, clear mid-pick and reset cleanly', async ({ page }, testInfo) => {
    const errors = collectErrors(page);
    const target = testInfo.outputPath('pincell-exploded-measure.nuke-cad');
    const { viewport, toolbar } = await openPincellCopy(page, target);
    const canvas = viewport.locator('canvas').first();
    const box = await canvas.boundingBox();
    if (!box) {
        throw new Error('exploded measurement test needs a laid-out canvas');
    }
    const clickAt = async (fx: number, fy: number): Promise<void> => {
        await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
    };

    await clickAt(0.5, 0.5);
    await viewport.focus();
    await page.keyboard.press('f');
    await clickAt(0.5, 0.5);
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5, { button: 'right' });
    const menu = viewport.locator('.cad-viewport-context-menu');
    await expect(menu).toBeVisible({ timeout: 30_000 });
    await menu.locator('.cad-viewport-context-menu-item', { hasText: 'Measure Distance' }).click();
    await expect(viewport.locator('.cad-viewport-shading-hint')).toContainText('Measure: click the first point');
    await clickAt(0.45, 0.5);
    await expect(viewport.locator('.cad-viewport-shading-hint')).toContainText('click the second point');
    await clickAt(0.55, 0.5);
    await expect(viewport.locator('.cad-measure-label:not(.cad-measure-label-pending)').first()).toBeVisible({ timeout: 30_000 });

    // Pin the assembled reading at 0% and persist it.
    let popover = await openMeasurements(page, viewport);
    const assembledRow = popover.locator('.cad-measure-row').first();
    await expect(assembledRow).toBeVisible();
    const assembledValue = (await assembledRow.locator('.cad-measure-value').textContent())?.trim() ?? '';
    expect(assembledValue.length).toBeGreaterThan(0);
    await assembledRow.locator('button:has(.codicon-pin)').click();
    await expect(assembledRow.locator('button:has(.codicon-pinned)')).toBeVisible({ timeout: 30_000 });
    await popover.locator('.cad-measure-header .cad-measure-row-remove').click();
    await expect(popover).toBeHidden();
    await viewport.focus();
    await page.keyboard.press('Escape');
    await dismissNotifications(page);
    const save = toolbar.getByRole('button', { name: /^Save Document/ }).first();
    await expect(save).toBeEnabled();
    await save.click();
    // Retry parsing as well as the assertion while the save replaces the document.
    await expect(() => expect(savedDocument(target).measurements).toHaveLength(1)).toPass({ timeout: 30_000 });

    // Explode to 50%: warning + reset, values unchanged, assembled overlay hidden.
    const slider = viewport.locator('.cad-viewport-explode input[type=range]').first();
    await setExplode(page, slider, 50);
    await expect(viewport.locator('.cad-viewport-explode-value')).toHaveText('50%');
    const warning = viewport.locator('.cad-viewport-explode-measure-warning');
    await expect(warning).toContainText('Parts are spread apart. Existing measurements use their original positions.');
    await expect(warning.getByRole('button', { name: 'Reset Explode' })).toBeVisible();
    await expect(viewport.locator('.cad-measure-label:not(.cad-measure-label-pending)')).toHaveCount(0);

    popover = await openMeasurements(page, viewport);
    await expect(popover.locator('.cad-measure-explode-warning')).toContainText('Parts are spread apart');
    await expect(popover.locator('.cad-measure-row')).toHaveCount(1);
    await expect(popover.locator('.cad-measure-row').first().locator('.cad-measure-value')).toContainText(assembledValue);
    await expect(popover.locator('.cad-measure-row').first().locator('.cad-measure-row-meta')).toHaveText('Original positions');
    await popover.locator('.cad-measure-header .cad-measure-row-remove').click();
    await expect(popover).toBeHidden();

    // A reading taken while exploded keeps its percentage and cannot be pinned.
    await clickAt(0.5, 0.5);
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5, { button: 'right' });
    await expect(menu).toBeVisible({ timeout: 30_000 });
    await menu.locator('.cad-viewport-context-menu-item', { hasText: 'Measure Distance' }).click();
    await clickAt(0.45, 0.5);
    await clickAt(0.55, 0.5);
    popover = await openMeasurements(page, viewport);
    await expect(popover.locator('.cad-measure-row')).toHaveCount(2);
    const temporaryRow = popover.locator('.cad-measure-row').nth(1);
    await expect(temporaryRow.locator('.cad-measure-row-meta')).toHaveText('Measured in exploded view (50%)');
    const pin = temporaryRow.locator('button:has(.codicon-pin)');
    await expect(pin).toHaveAttribute('aria-disabled', 'true');
    await expect(pin).toHaveClass(/disabled/);
    await pin.click({ force: true });
    await expect(temporaryRow.locator('.codicon-pinned')).toHaveCount(0);

    // Moving the slider during a multi-point pick clears the pending points once.
    await popover.locator('.cad-measure-mode', { hasText: 'Angle' }).click();
    await popover.locator('.cad-measure-header .cad-measure-row-remove').click();
    await expect(popover).toBeHidden();
    await clickAt(0.5, 0.5);
    const hint = viewport.locator('.cad-viewport-shading-hint');
    await expect(hint).toContainText(/Measure: click (the vertex|the first point)/);
    await setExplode(page, slider, 60);
    await expect(viewport.locator('.cad-viewport-explode-value')).toHaveText('60%');
    await expect(hint).toContainText('View changed. Pick the first point again.');

    // Reset via the warning strip: assembled overlay and pin controls return,
    // the temporary row keeps its original percentage, and only the pinned
    // assembled reading exists in the document.
    await warning.getByRole('button', { name: 'Reset Explode' }).click();
    await expect(viewport.locator('.cad-viewport-explode-value')).toHaveText('0%');
    await expect(warning).toBeHidden();
    await viewport.focus();
    await page.keyboard.press('Escape');
    popover = await openMeasurements(page, viewport);
    await expect(popover.locator('.cad-measure-row')).toHaveCount(2);
    const restoredRow = popover.locator('.cad-measure-row').nth(0);
    await expect(restoredRow.locator('.cad-measure-value')).toContainText(assembledValue);
    await expect(restoredRow.locator('.cad-measure-row-meta')).toHaveCount(0);
    await expect(restoredRow.locator('.codicon-pinned')).toBeVisible();
    await expect(popover.locator('.cad-measure-row').nth(1).locator('.cad-measure-row-meta')).toHaveText('Measured in exploded view (50%)');
    await expect(viewport.locator('.cad-measure-label:not(.cad-measure-label-pending)').first()).toBeVisible({ timeout: 30_000 });
    expect(savedDocument(target).measurements?.length ?? 0).toBe(1);
    expect(fs.existsSync(target)).toBe(true);

    expect(severeCadErrors(errors), severeCadErrors(errors).join('\n')).toEqual([]);
});
