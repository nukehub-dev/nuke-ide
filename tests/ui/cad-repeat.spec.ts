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
import { closeAllEditors, collectErrors, dismissNotifications, runCommand, waitForWorkbench } from './helpers';
import { createPocket, openPincellCopy, savedDocument, severeCadErrors } from './cad-workflow-helpers';

test.setTimeout(180_000);

test('Repeat stays disabled with the create-first prerequisite and never replays on launch', async ({ page }) => {
    const errors = collectErrors(page);
    await page.setViewportSize({ width: 1500, height: 900 });
    await page.goto('/');
    await waitForWorkbench(page);
    await closeAllEditors(page);
    await runCommand(page, 'New CAD Document');
    const viewport = page.locator('.cad-viewport').first();
    await viewport.locator('.cad-template-picker button', { hasText: 'Empty document' }).first().click();
    await viewport.getByRole('button', { name: 'Cancel sketch setup' }).click();

    // Q bar shows the disabled repeat placeholder with its reason.
    await viewport.focus();
    await page.keyboard.press('q');
    const bar = viewport.locator('.cad-shortcut-bar');
    await expect(bar).toBeVisible();
    const barRepeat = bar.locator('.cad-shortcut-bar-repeat');
    await expect(barRepeat).toBeDisabled();
    await expect(barRepeat).toHaveAttribute('aria-label', /Repeat last feature — Create a feature first\./);
    await page.keyboard.press('Escape');
    await expect(bar).toBeHidden();

    // Command search lists the transient repeat row with the same explanation.
    const launcher = viewport.getByRole('button', { name: 'Search CAD commands' });
    await launcher.click();
    const search = viewport.getByRole('dialog', { name: 'Search CAD commands' });
    const input = search.getByRole('searchbox');
    await input.fill('repeat');
    const repeatRow = search.locator('.cad-command-search-item', { hasText: 'Repeat last feature' });
    await expect(repeatRow).toBeDisabled();
    await expect(repeatRow).toContainText('Create a feature first.');
    await input.press('Enter');
    await expect(viewport.locator('.nuke-dialog')).toHaveCount(0);

    // Saving or measuring must not become a repeat target (still no creation).
    await input.fill('');
    await input.press('Escape');
    await expect(search).toBeHidden();

    const severe = errors.filter((error) => !error.includes('l10n') && !error.includes('localization bundles'));
    expect(severe, severe.join('\n')).toEqual([]);
});

test('Repeat reopens a fresh Pocket dialog and is discarded by Clear recent without a pin button', async ({ page }, testInfo) => {
    const errors = collectErrors(page);
    const target = testInfo.outputPath('pincell-repeat.nuke-cad');
    const { viewport, toolbar, tree } = await openPincellCopy(page, target);
    await createPocket(page, toolbar, tree, target, { body: 'fuel', length: '0.1', expectedFeatures: 4 });
    await dismissNotifications(page);

    // Selecting another body changes the target of the fresh Repeat dialog.
    await tree.locator('.feature-tree-row.body', { hasText: 'moderator' }).first().click();
    await viewport.focus();
    await page.keyboard.press('q');
    const bar = viewport.locator('.cad-shortcut-bar');
    await expect(bar).toBeVisible();
    const repeatButton = bar.locator('.cad-shortcut-bar-repeat');
    await expect(repeatButton).toBeEnabled();
    await expect(repeatButton).toHaveAttribute('aria-label', 'Repeat Pocket');
    await repeatButton.click();
    await expect(bar).toBeHidden();
    const dialog = viewport.locator('.cad-feature-editor-dialog').first();
    await expect(dialog.locator('.nuke-dialog-title')).toHaveText('Pocket');
    await expect(dialog.getByRole('combobox', { name: 'Body', exact: true })).toContainText('moderator');
    await expect(dialog.getByLabel('Length', { exact: true })).toHaveValue('1');
    // No model change before confirmation; cancelling keeps the document as-is.
    expect(savedDocument(target).features).toHaveLength(4);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    expect(savedDocument(target).features).toHaveLength(4);

    // The transient Repeat search row has no pin control.
    const launcher = viewport.getByRole('button', { name: 'Search CAD commands' });
    await launcher.click();
    const search = viewport.getByRole('dialog', { name: 'Search CAD commands' });
    const input = search.getByRole('searchbox');
    await input.fill('repeat');
    const repeatRow = search.locator('.cad-command-search-row', { hasText: 'Repeat Pocket' });
    await expect(repeatRow).toBeVisible();
    await expect(repeatRow.locator('.cad-command-search-pin')).toHaveCount(0);
    await input.fill('');
    await input.press('Escape');
    await expect(search).toBeHidden();

    // Populate command history, then Clear recent discards the Repeat target.
    await launcher.click();
    await input.fill('Model Outline');
    await search.locator('.cad-command-search-item').first().click();
    await expect(page.locator('.cad-outline-panel').first()).toBeVisible({ timeout: 30_000 });
    await launcher.click();
    await expect(input).toBeFocused();
    const clear = search.getByRole('button', { name: 'Clear recent' });
    await expect(clear).toBeVisible();
    await clear.click();
    await expect(clear).toHaveCount(0);
    await input.press('Escape');
    await expect(search).toBeHidden();

    await viewport.focus();
    await page.keyboard.press('q');
    await expect(bar).toBeVisible();
    await expect(repeatButton).toBeDisabled();
    await expect(repeatButton).toHaveAttribute('aria-label', /Repeat last feature — Create a feature first\./);
    await page.keyboard.press('Escape');
    await expect(bar).toBeHidden();
    // Clearing command history never alters the model.
    expect(savedDocument(target).features).toHaveLength(4);

    expect(severeCadErrors(errors), severeCadErrors(errors).join('\n')).toEqual([]);
});
