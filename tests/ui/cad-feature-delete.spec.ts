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
import { collectErrors } from './helpers';
import { createPocket, openPincellCopy, savedDocument, severeCadErrors } from './cad-workflow-helpers';

test.setTimeout(360_000);

test('deleting a chain previews every dependent, cancels safely, cascades once and undoes in one step', async ({ page }, testInfo) => {
    const errors = collectErrors(page);
    const target = testInfo.outputPath('pincell-delete.nuke-cad');
    const { toolbar, tree } = await openPincellCopy(page, target);

    await createPocket(page, toolbar, tree, target, { body: 'fuel', length: '0.1', expectedFeatures: 4 });
    await createPocket(page, toolbar, tree, target, { body: 'fuel', length: '0.05', expectedFeatures: 5 });
    const beforeDelete = savedDocument(target);
    const pockets = beforeDelete.features.filter((feature) => feature.type === 'pocket') as Array<{ id: string; dependsOn: string[] }>;
    expect(pockets).toHaveLength(2);
    expect(pockets[1].dependsOn).toContain(pockets[0].id);

    const fuelRow = tree.locator('.feature-tree-row.feature[data-feature-id="fuel"]').first();
    const deleteFromMenu = async (row: typeof fuelRow): Promise<void> => {
        await row.locator('.feature-tree-more').click();
        const menu = page.getByRole('menu', { name: /More actions for/ }).last();
        await expect(menu).toBeVisible();
        await menu.getByRole('menuitem', { name: 'Delete', exact: true }).click();
    };
    const openDeleteDialog = async (): Promise<void> => {
        await deleteFromMenu(fuelRow);
        await expect(page.locator('.cad-feature-delete-dialog')).toBeVisible();
    };

    await openDeleteDialog();
    const dialog = page.locator('.cad-feature-delete-dialog');
    await expect(dialog.locator('.nuke-dialog-title')).toHaveText('Delete 3 features?');
    // Root separately, then dependents in document order with causes.
    const rootSection = dialog.locator('.feature-delete-section').first();
    await expect(rootSection.locator('.feature-delete-row')).toHaveCount(1);
    await expect(rootSection.locator('.feature-delete-row-name')).toHaveText('fuel');
    const dependentNames = await dialog.locator('.feature-delete-dependent-list .feature-delete-row-name').allTextContents();
    expect(dependentNames).toEqual(['pocket 4', 'pocket 5']);
    const causes = await dialog.locator('.feature-delete-dependent-list .feature-delete-cause').allTextContents();
    expect(causes).toEqual(['Uses Pad fuel', 'Uses Pocket 4']);
    await expect(dialog).toContainText('Undo restores these features in this document.');
    await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
    // Cancel preserves the document and history depth.
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(savedDocument(target).features).toHaveLength(5);

    // Escape also cancels without changes.
    await openDeleteDialog();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    expect(savedDocument(target).features).toHaveLength(5);

    await openDeleteDialog();
    await dialog.getByRole('button', { name: 'Delete 3 features', exact: true }).click();
    await expect(dialog).toBeHidden({ timeout: 15_000 });
    await expect(tree.locator('.feature-tree-row.feature')).toHaveCount(2);
    await expect(tree.locator('.feature-tree-row.feature[data-feature-id="fuel"]')).toHaveCount(0);
    await expect(tree.locator('.feature-tree-row.feature[data-feature-id="feature-4"]')).toHaveCount(0);
    await expect(tree.locator('.feature-tree-row.feature[data-feature-id="feature-5"]')).toHaveCount(0);
    // One undo restores the entire affected chain; redo removes it again.
    const undo = toolbar.getByRole('button', { name: /^Undo( |$)/ });
    await expect(undo).toHaveAccessibleName(/Undo Delete Pad fuel and 2 dependents/);
    await undo.click();
    await expect(tree.locator('.feature-tree-row.feature')).toHaveCount(5);
    await expect(tree.locator('.feature-tree-row.feature[data-feature-id="fuel"]')).toHaveCount(1);
    const redo = toolbar.getByRole('button', { name: /^Redo( |$)/ });
    await expect(redo).toHaveAccessibleName(/Redo Delete Pad fuel and 2 dependents/);
    await redo.click();
    await expect(tree.locator('.feature-tree-row.feature')).toHaveCount(2);

    // Restore the chain for the no-dependent fast path on a separate feature.
    await undo.click();
    await expect(tree.locator('.feature-tree-row.feature')).toHaveCount(5);
    // Preserve an active tree filter while deleting a feature without dependents.
    const search = tree.getByRole('searchbox', { name: 'Search Feature Tree' });
    await search.fill('moderator');
    const moderatorRow = tree.locator('.feature-tree-row.feature[data-feature-id="moderator"]').first();
    await deleteFromMenu(moderatorRow);
    await expect(page.locator('.cad-feature-delete-dialog')).toHaveCount(0);
    await expect(tree.locator('.feature-tree-row.feature[data-feature-id="moderator"]')).toHaveCount(0);
    await expect(search).toHaveValue('moderator');

    expect(severeCadErrors(errors), severeCadErrors(errors).join('\n')).toEqual([]);
});
