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

import { expect, test } from '@playwright/test';
import { closeAllEditors, collectErrors, runCommand, waitForWorkbench } from './helpers';

test.setTimeout(180_000);

test('keyboard shortcut reference searches both modes without dispatching CAD keys', async ({ page }) => {
    const errors = collectErrors(page);
    await page.setViewportSize({ width: 1500, height: 900 });
    await page.goto('/');
    await waitForWorkbench(page);
    await closeAllEditors(page);
    await runCommand(page, 'New CAD Document');
    const viewport = page.locator('.cad-viewport').first();
    await viewport.locator('.cad-template-picker button', { hasText: 'Empty document' }).first().click();
    await viewport.getByRole('button', { name: 'Cancel sketch setup' }).click();

    // Open from command search and verify typed shortcut keys stay inside the query.
    const launcher = viewport.getByRole('button', { name: 'Search CAD commands' });
    const search = viewport.getByRole('dialog', { name: 'Search CAD commands' });
    const searchInput = search.getByRole('searchbox');
    await launcher.click();
    await expect(searchInput).toBeFocused();
    await searchInput.fill('keyboard');
    await search
        .getByRole('button', { name: /Keyboard Shortcuts/ })
        .first()
        .click();
    const panel = viewport.getByRole('dialog', { name: 'Keyboard Shortcuts' });
    const input = panel.getByRole('searchbox');
    await expect(panel).toBeVisible();
    await expect(input).toBeFocused();
    await input.fill('');
    await input.pressSequentially('qmf/.');
    await expect(input).toHaveValue('qmf/.');
    await expect(viewport.locator('.cad-shortcut-bar')).toHaveCount(0);
    await expect(viewport.locator('.cad-sketch-toolbar')).toHaveCount(0);

    // An exact key match surfaces the document action in Current mode, and
    // selecting a result never runs a CAD command.
    await input.fill('Ctrl+Z');
    await expect(panel.locator('.cad-shortcut-reference-row').first()).toContainText('Undo');
    await panel.locator('.cad-shortcut-reference-row').first().click();
    await expect(panel).toBeVisible();
    await expect(viewport.locator('.nuke-dialog')).toHaveCount(0);

    // All scope exposes Document, Sketch and Shared groups with mode badges
    // and finds sketch tools such as copy.
    await panel.getByRole('button', { name: 'All' }).click();
    await input.fill('');
    expect(await panel.locator('.cad-shortcut-reference-title').allTextContents()).toEqual(['Document', 'Sketch', 'Shared']);
    await expect(panel.locator('.cad-shortcut-reference-badge').first()).toBeVisible();
    await input.fill('copy');
    await expect(panel.locator('.cad-shortcut-reference-row').first()).toContainText('Copy');

    // Empty state has a clear action.
    await input.fill('no-such-shortcut');
    await expect(panel.getByText('No shortcuts match')).toBeVisible();
    await panel.locator('.cad-shortcut-reference-clear').click();
    await expect(input).toHaveValue('');
    await expect(input).toBeFocused();

    // Escape closes only the panel and returns focus to the viewport.
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(viewport.locator('.cad-shortcut-bar')).toHaveCount(0);
    await expect.poll(() => viewport.evaluate((element) => element.contains(document.activeElement))).toBe(true);

    // Q still opens the shortcut bar after dismissal.
    await page.keyboard.press('q');
    await expect(viewport.locator('.cad-shortcut-bar')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(viewport.locator('.cad-shortcut-bar')).toBeHidden();

    // Inspect ribbon menu opens the same reference in document mode.
    await viewport.locator('.cad-document-toolbar').getByRole('group', { name: 'Inspect' }).locator('.nuke-ribbon-menu-trigger').click();
    await page.locator('.nuke-ribbon-menu-row', { hasText: 'Keyboard Shortcuts' }).click();
    await expect(panel).toBeVisible();
    expect(await panel.locator('.cad-shortcut-reference-title').allTextContents()).not.toContain('Sketch');
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();

    // Sketch mode defaults to the sketch context and keeps a working help button.
    await viewport.getByRole('button', { name: 'Create Sketch' }).click();
    const datumPicker = viewport.locator('.cad-sketch-datum-picker').first();
    await expect(datumPicker).toBeVisible({ timeout: 30_000 });
    await datumPicker.locator('button', { hasText: 'Start Sketch' }).first().click();
    await expect(viewport.locator('.cad-sketch-finish-button')).toBeVisible({ timeout: 30_000 });
    const sketchHelp = viewport.locator('.cad-sketch-toolbar').getByRole('button', { name: 'Keyboard Shortcuts' });
    await sketchHelp.click();
    await expect(panel).toBeVisible();
    expect(await panel.locator('.cad-shortcut-reference-title').allTextContents()).toContain('Sketch');
    const sketchInput = panel.getByRole('searchbox');
    await sketchInput.fill('line');
    await expect(panel.locator('.cad-shortcut-reference-row').first()).toContainText('Line');
    await sketchInput.pressSequentially('ml');
    await expect(sketchInput).toHaveValue('lineml');
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(viewport.locator('.cad-sketch-finish-button')).toBeVisible();
    await expect(sketchHelp).toBeFocused();

    const severe = errors.filter((error) => !error.includes('l10n') && !error.includes('localization bundles'));
    expect(severe, severe.join('\n')).toEqual([]);
});
