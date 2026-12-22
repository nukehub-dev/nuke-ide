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
import { expect, test, type Page } from '@playwright/test';
import { closeAllEditors, collectErrors, dismissNotifications, runCommand, waitForWorkbench } from './helpers';

test.setTimeout(180_000);
test.use({ viewport: { width: 1440, height: 900 } });

async function startGuide(page: Page) {
    const errors = collectErrors(page);
    await page.goto('/');
    await waitForWorkbench(page);
    await closeAllEditors(page);
    await runCommand(page, 'New CAD Document');
    const viewport = page.locator('.cad-viewport').first();
    await viewport.locator('.cad-template-picker button', { hasText: 'Empty document' }).first().click();
    const picker = viewport.locator('.cad-sketch-datum-picker');
    const optIn = picker.getByRole('checkbox', { name: 'Guide me through my first solid' });
    await expect(optIn).not.toBeChecked();
    await optIn.press('Space');
    await expect(picker).toContainText('1 of 4');
    await picker.getByRole('button', { name: 'Start Sketch' }).click();
    const guide = viewport.getByRole('region', { name: 'First solid guide' });
    await expect(guide).toContainText('2 of 4');
    return { viewport, guide, errors };
}

test('First solid guide follows the rectangle, save and Pad through a real build', async ({ page }, testInfo) => {
    const { viewport, guide, errors } = await startGuide(page);
    await guide.getByRole('button', { name: 'Rectangle' }).press('Enter');
    await expect(guide).toContainText('Click the first corner');
    await viewport.click({ position: { x: 340, y: 255 } });
    await expect(guide).toContainText('Click the opposite corner');
    await viewport.click({ position: { x: 635, y: 465 } });
    await expect(guide).toContainText('Finish your sketch');
    await viewport.screenshot({ path: testInfo.outputPath('guide-sketch.png') });
    await viewport.locator('.cad-sketch-finish-button').click();
    const prompt = page.locator('.cad-sketch-save-prompt');
    await expect(prompt).toContainText('3 of 4');
    await prompt.getByRole('button', { name: 'Not now' }).click();
    await expect(guide).toContainText('3 of 4');
    await guide.getByRole('button', { name: 'Save document…' }).click();
    const target = testInfo.outputPath('guided.nuke-cad');
    const filename = page.locator('.theia-FileNameTextField');
    await expect(filename).toBeVisible({ timeout: 120000 });
    await filename.fill(path.relative(process.cwd(), target));
    await filename.press('End');
    await page.locator('.dialogControl button', { hasText: 'Save' }).click();
    await expect.poll(() => fs.existsSync(target)).toBe(true);
    await dismissNotifications(page);
    await expect(guide).toContainText('4 of 4');
    await viewport.screenshot({ path: testInfo.outputPath('guide-pad.png') });
    const pad = guide.getByRole('button', { name: 'Open Pad' });
    await pad.click();
    const dialog = viewport.locator('.cad-pad-dialog');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await pad.click();
    await dialog.getByLabel('Length', { exact: true }).fill('4');
    await dialog.getByRole('button', { name: 'Create' }).click();
    const error = viewport.locator('.cad-viewport-error-banner');
    await expect(guide.getByText('Your solid is saved').or(error).first()).toBeVisible({ timeout: 120_000 });
    if (await error.isVisible()) {
        const failure = await error.innerText();
        test.skip(
            /not installed|not available|unavailable|missing package|environment|no module named/i.test(failure),
            'CAD backend unavailable: ' + failure
        );
        await expect(error, failure).toBeHidden();
    }
    const saved = JSON.parse(fs.readFileSync(target, 'utf8'));
    expect(saved.features).toMatchObject([{ type: 'pad', sketchId: saved.sketches[0].id, params: { length: 4 } }]);
    await viewport.screenshot({ path: testInfo.outputPath('guide-built.png') });
    await guide.getByRole('button', { name: 'Done' }).click();
    await expect(guide).toBeHidden();
    await expect(viewport.locator('.cad-viewport-explode input[type=range]')).toBeVisible();
    expect(errors.filter((error) => !error.includes('l10n') && !error.includes('localization bundles'))).toEqual([]);
});

test('A narrow guide reopens an empty sketch and skipping preserves the drawing', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 880, height: 660 });
    const { viewport, guide, errors } = await startGuide(page);
    await expect(guide.getByRole('button', { name: 'Rectangle' })).toBeInViewport();
    await viewport.screenshot({ path: testInfo.outputPath('guide-narrow.png') });
    await viewport.locator('.cad-sketch-finish-button').click();
    const prompt = page.locator('.cad-sketch-save-prompt');
    await prompt.getByRole('button', { name: 'Not now' }).click();
    await guide.getByRole('button', { name: 'Edit Sketch' }).click();
    await expect(guide).toContainText('Draw a rectangle');
    await page.keyboard.press('r');
    await viewport.click({ position: { x: 220, y: 280 } });
    await viewport.click({ position: { x: 380, y: 380 } });
    await expect(guide).toContainText('Finish your sketch');
    await guide.getByRole('button', { name: 'Skip guide' }).press('Enter');
    await expect(guide).toBeHidden();
    await viewport.locator('.cad-sketch-finish-button').click();
    await expect(prompt).toContainText('The sketch is already in the document');
    await prompt.getByRole('button', { name: 'Not now' }).click();
    await expect(viewport.locator('.cad-viewport-document-empty')).toBeVisible();
    await expect(page.locator('.feature-tree-row.sketch')).toHaveCount(1);
    await page.getByRole('button', { name: 'Edit Sketch', exact: true }).click();
    await expect(viewport.locator('.cad-sketch-finish-button')).toBeVisible();
    await expect(guide).toBeHidden();
    await expect(viewport.locator('.cad-sketch-status-line')).toContainText('4 DOF');
    expect(errors.filter((error) => !error.includes('l10n') && !error.includes('localization bundles'))).toEqual([]);
});
