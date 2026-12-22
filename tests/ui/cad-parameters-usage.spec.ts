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
import { expect, test } from '@playwright/test';
import { collectErrors, runCommand } from './helpers';
import { openPincellCopy, severeCadErrors, type SavedCadDocument } from './cad-workflow-helpers';

test.setTimeout(300_000);

test('parameter uses expand to a grouped list, reveal in a filtered tree, and keep the model untouched', async ({ page }, testInfo) => {
    const errors = collectErrors(page);
    const target = testInfo.outputPath('pincell-param-usage.nuke-cad');
    const { tree } = await openPincellCopy(page, target);
    if (!(await page.locator('.cad-outline-panel').isVisible())) {
        await runCommand(page, 'Open Model Outline');
    }
    const outline = page.locator('.cad-outline-panel').first();
    await expect(outline).toBeVisible({ timeout: 30_000 });
    const beforeFile = fs.readFileSync(target, 'utf8') as string;
    const before = JSON.parse(beforeFile) as SavedCadDocument;
    const row = outline.locator('.param-table-tr', { hasText: 'fuelRadius' }).first();
    const trigger = row.locator('.param-usage-trigger');

    await expect(trigger).toHaveText(/^\d+ uses?$/);
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await trigger.click();
    const detail = outline.locator('.param-usage-detail');
    await expect(detail).toBeVisible();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const detailId = await trigger.getAttribute('aria-controls');
    expect(detailId).toBeTruthy();
    await expect(detail).toHaveAttribute('id', detailId!);
    await expect(detail.locator('.param-usage-title')).toContainText('fuelRadius');
    await expect(detail.locator('.param-usage-title')).toContainText(/\d+ uses? in \d+ items?/);
    const groups = detail.locator('.param-usage-group');
    expect(await groups.count()).toBeGreaterThanOrEqual(2);
    const revealButtons = detail.getByRole('button', { name: 'Show in Feature Tree' });
    expect(await revealButtons.count()).toBe(await groups.count());
    expect((await detail.locator('.param-usage-detail-line').allTextContents()).length).toBeGreaterThanOrEqual(await groups.count());

    // Opening/closing the list never dirties the document or saves it.
    await expect(page.locator('.cad-document-toolbar-dirty')).toHaveCount(0);
    expect(fs.readFileSync(target, 'utf8')).toBe(beforeFile);
    // Escape closes only the detail and returns focus to the trigger.
    await page.keyboard.press('Escape');
    await expect(detail).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    // Enter and Space activate the real button.
    await trigger.press('Enter');
    await expect(detail).toBeVisible();
    await page.keyboard.press('Escape');
    await trigger.press('Space');
    await expect(detail).toBeVisible();

    // Filter the Feature Tree so the referenced sketch is hidden, then bring
    // Model Outline forward and reveal it from the grouped detail list.
    await runCommand(page, 'Open Feature Tree');
    await expect(tree).toBeVisible({ timeout: 30_000 });
    const search = tree.getByRole('searchbox', { name: 'Search Feature Tree' });
    await search.fill('missing-name');
    await expect(tree.locator('.feature-tree-row')).toHaveCount(0);
    await runCommand(page, 'Open Model Outline');
    await expect(outline).toBeVisible({ timeout: 30_000 });
    await expect(detail).toBeVisible();
    const sketchGroup = detail.locator('.param-usage-group', { hasText: 'fuel-sketch' }).first();
    await expect(sketchGroup).toHaveCount(1);
    await sketchGroup.getByRole('button', { name: 'Show in Feature Tree' }).click();
    const sketchRow = tree.locator('.feature-tree-row.sketch', { hasText: 'fuel-sketch' }).first();
    await expect(sketchRow).toBeVisible({ timeout: 30_000 });
    await expect(sketchRow).toBeFocused();
    await expect(sketchRow).toHaveClass(/selected/);
    await expect(search).toHaveValue('missing-name');
    await tree.getByRole('button', { name: 'Return to results' }).click();
    await expect(tree.locator('.feature-tree-row')).toHaveCount(0);
    // Revealing never edits or saves the document.
    await expect(page.locator('.cad-document-toolbar-dirty')).toHaveCount(0);
    expect(fs.readFileSync(target, 'utf8')).toBe(beforeFile);
    expect(JSON.parse(fs.readFileSync(target, 'utf8')).features).toEqual(before.features);

    // The detail stays in sync and survives only while uses exist.
    await runCommand(page, 'Open Model Outline');
    await expect(outline).toBeVisible({ timeout: 30_000 });
    await expect(detail).toBeVisible();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');

    expect(severeCadErrors(errors), severeCadErrors(errors).join('\n')).toEqual([]);
});
