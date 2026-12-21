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

test('CAD search shares toolbar pins and remembers only commands that ran', async ({ page }, testInfo) => {
    const errors = collectErrors(page);
    await page.setViewportSize({ width: 1750, height: 900 });
    await page.goto('/');
    await waitForWorkbench(page);
    await closeAllEditors(page);
    await runCommand(page, 'New CAD Document');
    const viewport = page.locator('.cad-viewport').first();
    await viewport.locator('.cad-template-picker button', { hasText: 'Empty document' }).first().click();
    const cancel = viewport.getByRole('button', { name: 'Cancel sketch setup' });
    await cancel.click();
    const launcher = viewport.getByRole('button', { name: 'Search CAD commands' });
    const search = viewport.getByRole('dialog', { name: 'Search CAD commands' });
    const input = search.getByRole('searchbox');
    const rows = search.locator('.cad-command-search-item');
    const headings = search.locator('.cad-command-search-heading');
    const toolbar = viewport.locator('.cad-document-toolbar');
    await toolbar.getByRole('button', { name: 'New Sketch', exact: true }).click();
    await cancel.click();
    await viewport.focus();
    await page.keyboard.press('/');
    await expect(input).toBeFocused();
    await expect(rows.first()).toContainText('New Sketch');
    await input.fill('Primitive');
    await input.press('Enter');
    await expect(viewport.locator('.nuke-dialog-title')).toContainText('Primitive');
    await page.keyboard.press('Escape');
    await launcher.click();
    await expect(rows.first()).toContainText('Primitive');
    await expect(rows.nth(1)).toContainText('New Sketch');
    await input.fill('pad');
    await expect(rows.first()).toBeDisabled();
    await input.press('Enter');
    await expect(input).toBeFocused();
    await input.press('Tab');
    await page.keyboard.press('Tab');
    const pin = search.getByRole('button', { name: /Pin to toolbar .*Pad/ });
    await expect(pin).toBeFocused();
    await pin.press('q');
    await expect(viewport.locator('.cad-shortcut-bar')).toBeHidden();
    await pin.press('Enter');
    const unpin = search.getByRole('button', { name: /Unpin from toolbar .*Pad/ });
    await expect(unpin).toBeVisible({ timeout: 90_000 });
    try {
        await expect(input).toBeFocused();
        await expect(input).toHaveValue('pad');
        await input.fill('');
        await expect(headings).toHaveText(['Favorites', 'Recent', 'Commands']);
        await expect(rows.first()).toContainText('Select a sketch first.');
        await expect(rows.nth(1)).toContainText('Primitive');
        await expect(rows.filter({ hasText: 'New Sketch' })).toHaveCount(1);
        await search.screenshot({ path: testInfo.outputPath('search.png') });
        await viewport.evaluate((element) => (element.style.maxWidth = '310px'));
        await expect(search).toBeInViewport();
        await expect.poll(() => search.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
        await search.screenshot({ path: testInfo.outputPath('search-compact.png') });
        await viewport.evaluate((element) => element.style.removeProperty('max-width'));
        await input.press('ArrowUp');
        await expect(rows.last()).toHaveAttribute('aria-current', 'true');
        await expect(rows.last()).toBeInViewport();
        await input.press('ArrowDown');
        await expect(rows.first()).toHaveAttribute('aria-current', 'true');
        await input.press('Tab');
        const clear = search.getByRole('button', { name: 'Clear recent' });
        await expect(clear).toBeFocused();
        await clear.press('Space');
        await expect(input).toBeFocused();
        await expect(headings).toHaveText(['Favorites', 'Commands']);
        await expect(clear).toHaveCount(0);
        await input.press('Escape');
        await expect(launcher).toBeFocused();
        await toolbar.getByRole('group', { name: 'Additive' }).locator('.nuke-ribbon-menu-trigger').click();
        const padMenuRow = page.locator('.nuke-ribbon-menu-row', { hasText: 'Pad (extrude add)' });
        await expect(padMenuRow.getByLabel('Unpin from toolbar')).toBeVisible();
        await page.keyboard.press('Escape');
    } finally {
        await page.keyboard.press('Escape');
        await launcher.click();
        await input.fill('pad');
        await unpin.click();
        await expect(pin).toBeVisible({ timeout: 90_000 });
    }
    await input.fill('');
    await expect(headings).toHaveCount(0);
    await launcher.click();
    await expect(search).toBeHidden();
    await launcher.click();
    await input.press('Tab');
    await expect(search.locator('.cad-command-search-pin').first()).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(search).toBeHidden();
    const severe = errors.filter((error) => !error.includes('l10n') && !error.includes('localization bundles'));
    expect(severe, severe.join('\n')).toEqual([]);
});
