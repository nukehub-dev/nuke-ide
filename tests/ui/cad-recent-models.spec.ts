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
import { pathToFileURL } from 'url';
import { expect, test, type Page } from '@playwright/test';
import { closeAllEditors, collectErrors, dismissNotifications, runCommand, waitForWorkbench } from './helpers';
import { severeCadErrors } from './cad-workflow-helpers';

test.setTimeout(300_000);

async function saveAs(page: Page, target: string): Promise<void> {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    await runCommand(page, 'Save CAD Document As');
    await expect(page.locator('#theia-dialog-shell')).toBeVisible({ timeout: 30_000 });
    const file = page.locator('.theia-FileNameTextField');
    await file.fill(path.relative(process.cwd(), target));
    await file.press('End');
    await page.locator('.dialogControl button', { hasText: 'Save' }).click();
    await expect.poll(() => fs.existsSync(target), { timeout: 15_000 }).toBe(true);
    await dismissNotifications(page);
}

async function reloadToWelcome(page: Page): Promise<void> {
    await page.reload();
    await waitForWorkbench(page);
    await closeAllEditors(page);
    await runCommand(page, 'Open CAD Viewport');
    const viewport = page.locator('.cad-viewport').first();
    await expect(viewport.locator('.cad-viewport-welcome')).toBeVisible({ timeout: 60_000 });
}

test('recent models reopen the right duplicate name, recover missing files and clear independently', async ({ page }, testInfo) => {
    const errors = collectErrors(page);
    const dirOne = testInfo.outputPath('one');
    const dirTwo = testInfo.outputPath('two');
    const copyOne = path.join(dirOne, 'same-name.nuke-cad');
    const copyTwo = path.join(dirTwo, 'same-name.nuke-cad');
    await page.setViewportSize({ width: 1500, height: 900 });
    await page.goto('/');
    await waitForWorkbench(page);
    await closeAllEditors(page);
    await runCommand(page, 'Open CAD Viewport');
    const viewport = page.locator('.cad-viewport').first();
    await expect(viewport.locator('.cad-viewport-welcome')).toBeVisible({ timeout: 60_000 });
    await expect(viewport.locator('.cad-viewport-recent-models')).toHaveCount(0);

    // Open the fixture once and save two copies sharing a filename in different folders.
    await page.locator('#theia-app-shell').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press('Control+P');
    const input = page.locator('.quick-input-widget input');
    await expect(input).toBeVisible({ timeout: 10_000 });
    await input.fill('cad-pincell.nuke-cad');
    const fixtureRow = page.locator('.quick-input-widget .monaco-list-row', { hasText: 'cad-pincell.nuke-cad' }).first();
    await expect(fixtureRow).toBeVisible({ timeout: 120_000 });
    await fixtureRow.click();
    const banner = viewport.locator('.cad-viewport-error-banner');
    const explode = viewport.locator('.cad-viewport-explode input[type=range]');
    await expect(explode.or(banner).first()).toBeVisible({ timeout: 120_000 });
    if (await banner.isVisible()) {
        test.skip(true, `CAD backend unavailable: ${(await banner.allTextContents())[0] ?? 'build failed'}`);
    }
    await dismissNotifications(page);
    await saveAs(page, copyOne);
    await saveAs(page, copyTwo);
    // Give each copy a distinct document name so the opened path is observable.
    for (const [file, name] of [
        [copyOne, 'From-One'],
        [copyTwo, 'From-Two']
    ] as const) {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
        parsed.name = name;
        fs.writeFileSync(file, JSON.stringify(parsed));
    }

    // The storage-backed list survives a reload and lists both duplicate names.
    await reloadToWelcome(page);
    const recent = viewport.locator('.cad-viewport-recent-models');
    await expect(recent).toBeVisible({ timeout: 30_000 });
    const rows = recent.locator('.cad-viewport-recent-row');
    expect(await rows.count()).toBeGreaterThanOrEqual(2);
    const rowTwo = recent.locator('.cad-viewport-recent-row', { hasText: 'same-name.nuke-cad' }).filter({ hasText: 'two' }).first();
    const rowOne = recent.locator('.cad-viewport-recent-row', { hasText: 'same-name.nuke-cad' }).filter({ hasText: 'one' }).first();
    await expect(rowTwo).toBeVisible();
    await expect(rowOne).toBeVisible();
    await expect(rowOne.locator('.cad-viewport-recent-format')).toHaveText('Nuke CAD');
    // Listing is text only; the entry remains while the file exists.
    expect(fs.existsSync(copyOne)).toBe(true);

    // Activating the older duplicate opens that exact path.
    await rowOne.locator('.cad-viewport-recent-open').click();
    await expect(viewport.locator('.cad-viewport-welcome')).toBeHidden({ timeout: 60_000 });
    await expect(viewport.locator('.cad-document-toolbar-name')).toHaveText('From-One', { timeout: 30_000 });

    // Missing-file recovery keeps the welcome actions and the entry until removal.
    fs.rmSync(copyTwo, { force: true });
    await reloadToWelcome(page);
    const missingRow = viewport.locator('.cad-viewport-recent-row', { hasText: 'same-name.nuke-cad' }).filter({ hasText: 'two' }).first();
    await missingRow.locator('.cad-viewport-recent-open').click();
    const error = viewport.locator('.cad-viewport-recent-error');
    await expect(error).toBeVisible({ timeout: 60_000 });
    await expect(error).toContainText('same-name.nuke-cad');
    await expect(error.getByRole('button', { name: 'Retry' })).toBeVisible();
    await expect(viewport.locator('.cad-viewport-document-empty-primary')).toBeVisible();
    await expect(viewport.locator('.cad-viewport-recent-row', { hasText: 'same-name.nuke-cad' }).filter({ hasText: 'two' })).toHaveCount(1);
    await error.getByRole('button', { name: 'Remove from recent' }).click();
    await expect(error).toBeHidden();
    await expect(viewport.locator('.cad-viewport-recent-row', { hasText: 'same-name.nuke-cad' }).filter({ hasText: 'two' })).toHaveCount(0);
    // Removing history never deletes files.
    expect(fs.existsSync(copyOne)).toBe(true);

    // Row removal and Clear recent models remove only this history.
    await viewport
        .locator('.cad-viewport-recent-row', { hasText: 'same-name.nuke-cad' })
        .filter({ hasText: 'one' })
        .first()
        .locator('.cad-viewport-recent-remove')
        .click();
    await expect(viewport.locator('.cad-viewport-recent-row', { hasText: 'same-name.nuke-cad' })).toHaveCount(0);
    expect(fs.existsSync(copyOne)).toBe(true);
    const remainingBeforeClear = await viewport.locator('.cad-viewport-recent-row').count();
    if (remainingBeforeClear > 0) {
        await viewport.getByRole('button', { name: 'Clear recent models' }).click();
        await expect(viewport.locator('.cad-viewport-recent-models')).toHaveCount(0);
    }
    await dismissNotifications(page);

    expect(severeCadErrors(errors), severeCadErrors(errors).join('\n')).toEqual([]);
});

/** Populate only this browser context's workspace history, without running a script or building geometry. */
async function openRecentList(page: Page, paths: string[]): Promise<void> {
    const workspace = pathToFileURL(process.cwd()).href;
    const entries = paths.map((file) => ({ uri: pathToFileURL(file).href }));
    await page.addInitScript(
        ({ workspace, entries }) => {
            if (window === window.top) {
                const key = `theia:${location.pathname}:${workspace}:nuke-cad.recent-models`;
                localStorage.setItem(key, JSON.stringify({ version: 1, entries }));
            }
        },
        { workspace, entries }
    );
    await page.goto('/');
    await waitForWorkbench(page);
    await closeAllEditors(page);
    await runCommand(page, 'Open CAD Viewport');
    await expect(page.locator('.cad-viewport-recent-row')).toHaveCount(entries.length);
}

test('recent Python models ask before each retry and drop confirmation when removed', async ({ page }, testInfo) => {
    const errors = collectErrors(page);
    await openRecentList(page, [testInfo.outputPath('missing-model.py')]);
    const welcome = page.locator('.cad-viewport-welcome');
    const row = welcome.getByRole('button', { name: /^Open missing-model\.py/ });
    const prompt = welcome.getByRole('alertdialog', { name: 'Open Python CAD model' });
    const error = welcome.getByRole('alert');
    const retry = error.getByRole('button', { name: 'Retry' });
    await row.click();
    await expect(prompt).toContainText('missing-model.py');
    await prompt.getByRole('button', { name: 'Open and Run Script' }).click();
    await expect(error).toContainText('missing-model.py');
    await retry.click();
    await expect(prompt).toBeVisible();
    await prompt.getByRole('button', { name: 'Cancel' }).click();
    await expect(prompt).toBeHidden();
    await retry.click();
    await expect(prompt).toBeVisible();
    await welcome.getByRole('button', { name: 'Remove missing-model.py from recent' }).click();
    await expect(prompt).toBeHidden();
    await expect(row).toBeHidden();
    await expect(error).toBeHidden();
    expect(severeCadErrors(errors), severeCadErrors(errors).join('\n')).toEqual([]);
});

test('another recent row stays usable while the first file is being checked', async ({ page }, testInfo) => {
    const errors = collectErrors(page);
    // Hold real file-service replies until both choices have reached the viewport.
    let paused = false;
    const pending: Array<() => void> = [];
    await page.routeWebSocket('**/*', (socket) => {
        const server = socket.connectToServer();
        server.onMessage((message) => {
            if (paused) {
                pending.push(() => socket.send(message));
            } else {
                socket.send(message);
            }
        });
    });
    await openRecentList(page, [testInfo.outputPath('first.step'), testInfo.outputPath('second.nuke-cad')]);
    const welcome = page.locator('.cad-viewport-welcome');
    const first = welcome.getByRole('button', { name: /^Open first\.step/ });
    const second = welcome.getByRole('button', { name: /^Open second\.nuke-cad/ });
    paused = true;
    try {
        await first.click();
        await expect(first).toContainText('Opening…');
        await second.click();
        await expect(second).toContainText('Opening…');
        await expect(first).toBeEnabled();
    } finally {
        paused = false;
        for (const send of pending) {
            send();
        }
    }
    await expect(welcome.getByRole('alert')).toContainText('second.nuke-cad');
    await expect(second).toBeEnabled();
    expect(severeCadErrors(errors), severeCadErrors(errors).join('\n')).toEqual([]);
});
