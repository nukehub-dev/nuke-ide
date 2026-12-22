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
import { closeAllEditors, dismissNotifications, runCommand, waitForWorkbench } from './helpers';

export interface SavedCadDocument {
    readonly bodies: Array<{ id: string; name?: string; label?: string }>;
    readonly features: Array<Record<string, unknown>>;
    readonly measurements?: Array<Record<string, unknown>>;
}

/** Console/page errors unrelated to app regressions. */
export function severeCadErrors(errors: readonly string[]): string[] {
    return errors.filter((error) => !error.includes('l10n') && !error.includes('localization bundles'));
}

/**
 * Boot a clean workbench, open the pincell fixture and save a disposable copy
 * under this test's output directory so edits never touch tracked fixtures.
 */
export async function openPincellCopy(
    page: Page,
    target: string,
    options: { readonly width?: number; readonly height?: number; readonly openTree?: boolean } = {}
): Promise<{ viewport: Locator; toolbar: Locator; tree: Locator }> {
    await page.setViewportSize({ width: options.width ?? 1680, height: options.height ?? 850 });
    await page.goto('/');
    await waitForWorkbench(page);
    await closeAllEditors(page);
    await runCommand(page, 'New CAD Document');
    const viewport = page.locator('.cad-viewport').first();
    await viewport.locator('.cad-template-picker button', { hasText: 'Empty document' }).first().click();
    await viewport.getByRole('button', { name: 'Cancel sketch setup' }).click();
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
    await expect(model).toBeVisible({ timeout: 30_000 });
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
    return { viewport, toolbar: viewport.locator('.cad-document-toolbar').first(), tree };
}

/** Open one feature creation dialog from a ribbon tile or its section menu. */
export async function openFeatureDialog(page: Page, toolbar: Locator, group: string, label: string): Promise<Locator> {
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
    const dialog = page.locator('.nuke-dialog').first();
    await expect(dialog).toBeVisible({ timeout: 15_000 });
    return dialog;
}

/** Choose one option in a shared NukeSelect row inside a dialog. */
export async function pickOption(page: Page, dialog: Locator, name: string, value: string): Promise<void> {
    await dialog.getByRole('combobox', { name, exact: true }).click();
    const list = page.locator('.nuke-select-list');
    await expect(list).toBeVisible();
    await list.getByText(value, { exact: true }).click();
}

export function savedDocument(target: string): SavedCadDocument {
    return JSON.parse(fs.readFileSync(target, 'utf8')) as SavedCadDocument;
}

/** Create one blind Pocket on `bodyName` from the selected sketch in the open copy. */
export async function createPocket(
    page: Page,
    toolbar: Locator,
    tree: Locator,
    target: string,
    options: { readonly body: string; readonly length: string; readonly sketch?: string; readonly expectedFeatures: number }
): Promise<void> {
    await tree.locator('.feature-tree-row.sketch', { hasText: options.sketch ?? 'fuel-sketch' }).click();
    const dialog = await openFeatureDialog(page, toolbar, 'Additive', 'Pocket (extrude cut)');
    await expect(dialog.locator('.nuke-dialog-title')).toHaveText('Pocket');
    await pickOption(page, dialog, 'Body', options.body);
    await dialog.getByLabel('Length', { exact: true }).fill(options.length);
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(dialog).toBeHidden({ timeout: 15_000 });
    await expect.poll(() => savedDocument(target).features.length, { timeout: 60_000 }).toBe(options.expectedFeatures);
    await dismissNotifications(page);
}
