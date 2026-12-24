import { expect, test, type Page, type TestInfo } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import {
    NUKE_KEEP_NOTEBOOK_ARTIFACTS_ENV,
    NotebookHarnessPrerequisiteError,
    ensureNotebookPythonTarget,
    filterPageErrors,
    launchNotebookProfile,
    notebookOutputText,
    preflightNotebookProfile,
    readNotebookFile,
    scanNotebookServerErrors,
    selectTargetRowIndex,
    writeNativeSmokeNotebook,
    writeNotebook,
    writeWorkspaceSettings,
    type NotebookProfileLauncher,
    type NotebookPythonTarget
} from './notebook-profile-launcher';
import { collectErrors, openFileByQuickOpen, runCommand, waitForWorkbench } from './helpers';

/**
 * Opt-in real-browser regression coverage for Save As concurrency safety.
 *
 * These tests reproduce the actual failure windows with disposable workspaces:
 * delayed backend write acknowledgements while the user edits the untitled
 * source, a competing writer creating the destination immediately before the
 * notebook write RPC reaches the backend, overwrite consent bound to a
 * destination version across post-consent metadata reads and the final
 * conditional overwrite RPC, and explicit overwrite confirmation for a
 * normalized existing destination.
 *
 * Enable with `NUKE_NOTEBOOK_E2E=1`; see `tests/ui/NOTEBOOK_PROFILE_E2E.md`.
 */

test.skip(
    !process.env.NUKE_NOTEBOOK_E2E,
    'set NUKE_NOTEBOOK_E2E=1 to run Save As safety E2E (also needs a built browser bundle and downloaded plugins)'
);

const PROBE_NOTEBOOK = 'probe.ipynb';
const RETRY_NOTEBOOK = 'probe-retry.ipynb';
const AFTER_RACE_NOTEBOOK = 'after-race.ipynb';
const OCCUPIED_NOTEBOOK = 'occupied.ipynb';
const ASYNC_SOURCE_NOTEBOOK = 'async-source.ipynb';
const ASYNC_SNAPSHOT_NOTEBOOK = 'async-snapshot.ipynb';
const CLOSE_SOURCE_NOTEBOOK = 'close-source.ipynb';
const CLOSE_SNAPSHOT_NOTEBOOK = 'close-snapshot.ipynb';
const ASYNC_RELEASE_FILE = 'release-async.txt';
const ASYNC_STARTED = 'async started';
const ASYNC_COMPLETE = 'async output complete';

/** Keep Save As safety coverage on the explicit stock Classic notebook surface. */
function prepareClassicWorkspace(workspace: string): void {
    writeWorkspaceSettings(workspace, { 'nuke.notebook.interface': 'classic' });
}

test.describe('notebook Save As safety', () => {
    test('keeps late edits while the write acknowledgement is delayed, then retries Save As', async ({ page }, testInfo) => {
        let launcher: NotebookProfileLauncher | undefined;
        let completed = false;
        let skipped = false;
        const pageErrors = collectErrors(page);

        try {
            const preflight = preflightNotebookProfile({ profile: 'native' });
            launcher = await launchNotebookProfile({
                profile: preflight.profile,
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: prepareClassicWorkspace
            });
            const workspace = launcher.workspace;
            const targetPath = path.join(workspace, PROBE_NOTEBOOK);
            const writeHold = { hold: true, pending: [] as Array<() => void> };
            await holdNotebookWriteReplies(page, writeHold, targetPath);

            await page.goto(launcher.url);
            await waitForWorkbench(page, 120_000);
            await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });
            await openSaveDialogForNewNotebook(page);
            await fillSaveDialogAndSubmit(page, PROBE_NOTEBOOK);

            await expect.poll(() => writeHold.pending.length, { timeout: 30_000 }).toBeGreaterThan(0);
            expect(JSON.parse(fs.readFileSync(targetPath, 'utf8')).cells).toHaveLength(1);

            // Edit the original cell, insert another cell and delete the
            // inserted cell while the backend write result is still delayed.
            await visibleCells(page).first().locator('.monaco-editor').first().click();
            await page.keyboard.type('print(12345)');
            await expect(visibleCells(page).first()).toContainText('print(12345)', { timeout: 10_000 });
            await addCodeCell(page);
            await expect(visibleCells(page)).toHaveCount(2, { timeout: 15_000 });
            await deleteCell(page, 1);
            await expect(visibleCells(page)).toHaveCount(1, { timeout: 15_000 });
            await expect(visibleCells(page).first()).toContainText('print(12345)', { timeout: 10_000 });

            writeHold.hold = false;
            for (const send of writeHold.pending.splice(0)) {
                send();
            }

            // The edited untitled source must stay open and dirty; the saved
            // snapshot may remain on disk with a message naming where it went.
            await expect(
                page
                    .locator('.theia-notifications-overlay .theia-notification-message')
                    .filter({ hasText: /newer edits|changed during/i })
                    .first()
            ).toBeVisible({ timeout: 30_000 });
            await expect(page.locator('.lm-TabBar-tabLabel', { hasText: 'Untitled-notebook-1.ipynb' })).toBeVisible({
                timeout: 15_000
            });
            await expect(visibleCells(page).first()).toContainText('print(12345)');
            const snapshot = readNotebookFile(workspace, PROBE_NOTEBOOK);
            expect(snapshot.cells).toHaveLength(1);
            expect(snapshot.cells[0].source).not.toContain('print(12345)');

            // Retrying Save As writes the latest edited document with the
            // surviving cell after the insert, edit and delete.
            await pressSave(page);
            const retryDialog = saveDialogOverlay(page);
            await expect(retryDialog).toBeVisible({ timeout: 30_000 });
            await fillSaveDialogAndSubmit(page, RETRY_NOTEBOOK);
            await expect(retryDialog).toBeHidden({ timeout: 30_000 });
            const retryPath = path.join(workspace, RETRY_NOTEBOOK);
            await expect.poll(() => fs.existsSync(retryPath), { timeout: 30_000 }).toBe(true);
            const retried = readNotebookFile(workspace, RETRY_NOTEBOOK);
            expect(retried.cells).toHaveLength(1);
            expect(retried.cells[0].source).toContain('print(12345)');

            const unexpected = filterSaveAsPageErrors(pageErrors);
            expect(unexpected, `console/page errors during delayed Save As:\n${unexpected.join('\n')}`).toEqual([]);
            const serverErrors = scanNotebookServerErrors(launcher.logs());
            expect(serverErrors, `notebook server errors:\n${serverErrors.join('\n')}`).toEqual([]);
            completed = true;
        } catch (error) {
            if (error instanceof NotebookHarnessPrerequisiteError) {
                skipped = true;
                test.skip(true, error.message);
                return;
            }
            throw error;
        } finally {
            await finalizeLauncher(launcher, pageErrors, completed, skipped, testInfo);
        }
    });

    test('preserves a file created by another writer after the destination check and asks for another name', async ({ page }, testInfo) => {
        let launcher: NotebookProfileLauncher | undefined;
        let completed = false;
        let skipped = false;
        const pageErrors = collectErrors(page);

        try {
            const preflight = preflightNotebookProfile({ profile: 'native' });
            launcher = await launchNotebookProfile({
                profile: preflight.profile,
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    prepareClassicWorkspace(workspace);
                    writeNativeSmokeNotebook(workspace, 'seed.ipynb');
                }
            });
            const workspace = launcher.workspace;
            const targetPath = path.join(workspace, PROBE_NOTEBOOK);
            const seed = fs.readFileSync(path.join(workspace, 'seed.ipynb'));
            let injected = false;

            await page.routeWebSocket('**/*', (socket) => {
                const server = socket.connectToServer();
                socket.onMessage((message) => {
                    if (!injected && message.includes(PROBE_NOTEBOOK) && message.includes('nbformat') && !fs.existsSync(targetPath)) {
                        fs.writeFileSync(targetPath, seed, { flag: 'wx' });
                        injected = true;
                    }
                    server.send(message);
                });
            });

            await page.goto(launcher.url);
            await waitForWorkbench(page, 120_000);
            await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });
            await openSaveDialogForNewNotebook(page);
            await fillSaveDialogAndSubmit(page, PROBE_NOTEBOOK);

            await expect.poll(() => injected, { timeout: 30_000 }).toBe(true);
            await expect(
                page
                    .locator('.theia-notifications-overlay .theia-notification-message')
                    .filter({
                        hasText: /already exists|Choose another notebook name/i
                    })
                    .first()
            ).toBeVisible({ timeout: 30_000 });
            expect(fs.readFileSync(targetPath).equals(seed), 'competing writer bytes were replaced').toBe(true);

            // The source stays usable; cancelling the re-prompt keeps the source
            // open and the competing destination untouched, and a second Save As
            // succeeds under another name.
            const dialog = saveDialogOverlay(page);
            await expect(dialog).toBeVisible({ timeout: 30_000 });
            await dialog.locator('.dialogControl button', { hasText: 'Cancel' }).click();
            await expect(dialog).toBeHidden({ timeout: 10_000 });
            expect(fs.readFileSync(targetPath).equals(seed)).toBe(true);
            await expect(page.locator('.lm-TabBar-tabLabel', { hasText: 'Untitled-notebook-1.ipynb' })).toBeVisible({
                timeout: 15_000
            });
            await expect(visibleCells(page)).toHaveCount(1, { timeout: 15_000 });

            await pressSave(page);
            const retryDialog = saveDialogOverlay(page);
            await expect(retryDialog).toBeVisible({ timeout: 30_000 });
            await fillSaveDialogAndSubmit(page, AFTER_RACE_NOTEBOOK);
            const afterRacePath = path.join(workspace, AFTER_RACE_NOTEBOOK);
            await expect.poll(() => fs.existsSync(afterRacePath), { timeout: 30_000 }).toBe(true);
            const afterRace = readNotebookFile(workspace, AFTER_RACE_NOTEBOOK);
            expect(afterRace.cells).toHaveLength(1);
            expect(fs.readFileSync(targetPath).equals(seed)).toBe(true);
            await expect(page.locator('.lm-TabBar-tabLabel', { hasText: AFTER_RACE_NOTEBOOK }).first()).toBeVisible({
                timeout: 30_000
            });

            const unexpected = filterSaveAsPageErrors(pageErrors);
            expect(unexpected, `console/page errors during competing Save As:\n${unexpected.join('\n')}`).toEqual([]);
            const serverErrors = scanNotebookServerErrors(launcher.logs());
            expect(serverErrors, `notebook server errors:\n${serverErrors.join('\n')}`).toEqual([]);
            completed = true;
        } catch (error) {
            if (error instanceof NotebookHarnessPrerequisiteError) {
                skipped = true;
                test.skip(true, error.message);
                return;
            }
            throw error;
        } finally {
            await finalizeLauncher(launcher, pageErrors, completed, skipped, testInfo);
        }
    });

    test('requires overwrite confirmation for a normalized existing destination and preserves it on cancel', async ({ page }, testInfo) => {
        let launcher: NotebookProfileLauncher | undefined;
        let completed = false;
        let skipped = false;
        const pageErrors = collectErrors(page);

        try {
            const preflight = preflightNotebookProfile({ profile: 'native' });
            launcher = await launchNotebookProfile({
                profile: preflight.profile,
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    prepareClassicWorkspace(workspace);
                    writeNativeSmokeNotebook(workspace, OCCUPIED_NOTEBOOK);
                }
            });
            const workspace = launcher.workspace;
            const occupiedPath = path.join(workspace, OCCUPIED_NOTEBOOK);
            const originalBytes = fs.readFileSync(occupiedPath);
            const initialEntries = fs.readdirSync(workspace).sort();

            await page.goto(launcher.url);
            await waitForWorkbench(page, 120_000);
            await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });
            await openSaveDialogForNewNotebook(page);
            // Omit the suffix: normalization resolves to occupied.ipynb, which
            // must still require explicit overwrite confirmation.
            await fillSaveDialogAndSubmit(page, 'occupied');
            const overwriteDialog = page.locator('.dialogOverlay', { hasText: 'already exists' }).last();
            await expect(overwriteDialog).toBeVisible({ timeout: 15_000 });
            await overwriteDialog.locator('.dialogControl button', { hasText: 'Cancel' }).click();
            const saveDialog = saveDialogOverlay(page);
            await expect(saveDialog).toBeVisible({ timeout: 15_000 });
            await saveDialog.locator('.dialogControl button', { hasText: 'Cancel' }).click();
            await expect(saveDialog).toBeHidden({ timeout: 10_000 });
            expect(fs.readFileSync(occupiedPath)).toEqual(originalBytes);
            expect(fs.readdirSync(workspace).sort()).toEqual(initialEntries);
            await expect(page.locator('.lm-TabBar-tabLabel', { hasText: 'Untitled-notebook-1.ipynb' })).toBeVisible();

            const unexpected = filterSaveAsPageErrors(pageErrors);
            expect(unexpected, `console/page errors during overwrite-decline Save As:\n${unexpected.join('\n')}`).toEqual([]);
            const serverErrors = scanNotebookServerErrors(launcher.logs());
            expect(serverErrors, `notebook server errors:\n${serverErrors.join('\n')}`).toEqual([]);
            completed = true;
        } catch (error) {
            if (error instanceof NotebookHarnessPrerequisiteError) {
                skipped = true;
                test.skip(true, error.message);
                return;
            }
            throw error;
        } finally {
            await finalizeLauncher(launcher, pageErrors, completed, skipped, testInfo);
        }
    });

    test('re-prompts when an explicitly confirmed normalized destination changes before the write', async ({ page }, testInfo) => {
        let launcher: NotebookProfileLauncher | undefined;
        let completed = false;
        let skipped = false;
        const pageErrors = collectErrors(page);

        try {
            const preflight = preflightNotebookProfile({ profile: 'native' });
            launcher = await launchNotebookProfile({
                profile: preflight.profile,
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    prepareClassicWorkspace(workspace);
                    writeNativeSmokeNotebook(workspace, OCCUPIED_NOTEBOOK);
                }
            });
            const workspace = launcher.workspace;
            const occupiedPath = path.join(workspace, OCCUPIED_NOTEBOOK);
            const originalBytes = fs.readFileSync(occupiedPath);
            const replacementBytes = Buffer.from('{"cells":[],"metadata":{},"nbformat":4,"nbformat_minor":5}\n');
            let mutateNextStat = false;
            let mutatePendingResponse = false;

            await page.routeWebSocket('**/*', (socket) => {
                const server = socket.connectToServer();
                socket.onMessage((message) => {
                    if (mutateNextStat) {
                        const text = messageText(message);
                        if (text.includes('/services/remote-filesystem') && text.includes('stat') && text.includes(OCCUPIED_NOTEBOOK)) {
                            mutatePendingResponse = true;
                        }
                    }
                    server.send(message);
                });
                server.onMessage((message) => {
                    if (mutatePendingResponse) {
                        const text = messageText(message);
                        if (text.includes('/services/remote-filesystem') && text.includes('mtime') && text.includes('size')) {
                            fs.writeFileSync(occupiedPath, replacementBytes);
                            const changed = new Date(Date.now() + 5000);
                            fs.utimesSync(occupiedPath, changed, changed);
                            mutatePendingResponse = false;
                            mutateNextStat = false;
                        }
                    }
                    socket.send(message);
                });
            });

            await page.goto(launcher.url);
            await waitForWorkbench(page, 120_000);
            await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });
            await openSaveDialogForNewNotebook(page);
            // Omit the suffix so consent is requested for normalized
            // occupied.ipynb; then change the existing destination after the
            // user confirms but before the version check and write.
            await fillSaveDialogAndSubmit(page, 'occupied');
            const overwriteDialog = page.locator('.dialogOverlay', { hasText: 'already exists' }).last();
            await expect(overwriteDialog).toBeVisible({ timeout: 15_000 });
            mutateNextStat = true;
            await overwriteDialog.locator('.dialogControl button', { hasText: /^OK$/ }).click();

            await expect(
                page
                    .locator('.theia-notifications-overlay .theia-notification-message')
                    .filter({ hasText: /changed before Save As/i })
                    .first()
            ).toBeVisible({ timeout: 30_000 });
            expect(mutateNextStat, 'destination mutation was not triggered').toBe(false);
            expect(fs.readFileSync(occupiedPath).equals(replacementBytes), 'replacement bytes were overwritten').toBe(true);
            expect(fs.readFileSync(occupiedPath).equals(originalBytes)).toBe(false);
            const saveDialog = saveDialogOverlay(page);
            await expect(saveDialog).toBeVisible({ timeout: 30_000 });
            await saveDialog.locator('.dialogControl button', { hasText: 'Cancel' }).click();
            await expect(saveDialog).toBeHidden({ timeout: 10_000 });
            expect(fs.readFileSync(occupiedPath).equals(replacementBytes)).toBe(true);
            await expect(page.locator('.lm-TabBar-tabLabel', { hasText: 'Untitled-notebook-1.ipynb' })).toBeVisible();

            const unexpected = filterSaveAsPageErrors(pageErrors);
            expect(unexpected, `console/page errors during changed-overwrite Save As:\n${unexpected.join('\n')}`).toEqual([]);
            const serverErrors = scanNotebookServerErrors(launcher.logs());
            expect(serverErrors, `notebook server errors:\n${serverErrors.join('\n')}`).toEqual([]);
            completed = true;
        } catch (error) {
            if (error instanceof NotebookHarnessPrerequisiteError) {
                skipped = true;
                test.skip(true, error.message);
                return;
            }
            throw error;
        } finally {
            await finalizeLauncher(launcher, pageErrors, completed, skipped, testInfo);
        }
    });

    test('re-prompts when an existing normalized destination changes immediately after overwrite consent', async ({ page }, testInfo) => {
        let launcher: NotebookProfileLauncher | undefined;
        let completed = false;
        let skipped = false;
        const pageErrors = collectErrors(page);

        try {
            const preflight = preflightNotebookProfile({ profile: 'native' });
            launcher = await launchNotebookProfile({
                profile: preflight.profile,
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    prepareClassicWorkspace(workspace);
                    writeNativeSmokeNotebook(workspace, OCCUPIED_NOTEBOOK);
                }
            });
            const workspace = launcher.workspace;
            const occupiedPath = path.join(workspace, OCCUPIED_NOTEBOOK);
            const originalBytes = fs.readFileSync(occupiedPath);
            const replacementBytes = Buffer.from('{"cells":[],"metadata":{},"nbformat":4,"nbformat_minor":5}\n');
            let armed = false;
            let injected = false;
            let forwarded = false;

            await routeOutboundSocketFrames(page, (frame) => {
                if (
                    armed &&
                    !injected &&
                    frame.text.includes('/services/remote-filesystem') &&
                    frame.text.includes('stat') &&
                    frame.text.includes(OCCUPIED_NOTEBOOK)
                ) {
                    fs.writeFileSync(occupiedPath, replacementBytes);
                    const changed = new Date(Date.now() + 5000);
                    fs.utimesSync(occupiedPath, changed, changed);
                    injected = true;
                    frame.forward();
                    forwarded = true;
                    return;
                }
                frame.forward();
            });

            await page.goto(launcher.url);
            await waitForWorkbench(page, 120_000);
            await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });
            await openSaveDialogForNewNotebook(page);
            await fillSaveDialogAndSubmit(page, 'occupied');
            const overwriteDialog = page.locator('.dialogOverlay', { hasText: 'already exists' }).last();
            await expect(overwriteDialog).toBeVisible({ timeout: 15_000 });
            armed = true;
            await overwriteDialog.locator('.dialogControl button', { hasText: /^OK$/ }).click();

            await expect
                .poll(() => injected, { message: 'second writer must have run before forwarding the post-consent stat' })
                .toBe(true);
            await expect.poll(() => forwarded).toBe(true);
            await expect(
                page
                    .locator('.theia-notifications-overlay .theia-notification-message')
                    .filter({ hasText: /changed before Save As/i })
                    .first()
            ).toBeVisible({ timeout: 30_000 });
            expect(fs.readFileSync(occupiedPath).equals(replacementBytes), 'replacement bytes were overwritten').toBe(true);
            expect(fs.readFileSync(occupiedPath).equals(originalBytes)).toBe(false);
            await expect(page.locator('.lm-TabBar-tabLabel', { hasText: 'Untitled-notebook-1.ipynb' })).toBeVisible({
                timeout: 15_000
            });
            const saveDialog = saveDialogOverlay(page);
            await expect(saveDialog).toBeVisible({ timeout: 30_000 });
            await saveDialog.locator('.dialogControl button', { hasText: 'Cancel' }).click();
            await expect(saveDialog).toBeHidden({ timeout: 10_000 });
            expect(fs.readFileSync(occupiedPath).equals(replacementBytes)).toBe(true);

            const unexpected = filterSaveAsPageErrors(pageErrors);
            expect(unexpected, `console/page errors during post-consent changed Save As:\n${unexpected.join('\n')}`).toEqual([]);
            const serverErrors = scanNotebookServerErrors(launcher.logs());
            expect(serverErrors, `notebook server errors:\n${serverErrors.join('\n')}`).toEqual([]);
            completed = true;
        } catch (error) {
            if (error instanceof NotebookHarnessPrerequisiteError) {
                skipped = true;
                test.skip(true, error.message);
                return;
            }
            throw error;
        } finally {
            await finalizeLauncher(launcher, pageErrors, completed, skipped, testInfo);
        }
    });

    test('re-prompts when an existing normalized destination is replaced same-size immediately before the conditional overwrite', async ({
        page
    }, testInfo) => {
        let launcher: NotebookProfileLauncher | undefined;
        let completed = false;
        let skipped = false;
        const pageErrors = collectErrors(page);

        try {
            const preflight = preflightNotebookProfile({ profile: 'native' });
            launcher = await launchNotebookProfile({
                profile: preflight.profile,
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    prepareClassicWorkspace(workspace);
                    writeNativeSmokeNotebook(workspace, OCCUPIED_NOTEBOOK);
                }
            });
            const workspace = launcher.workspace;
            const occupiedPath = path.join(workspace, OCCUPIED_NOTEBOOK);
            const originalBytes = fs.readFileSync(occupiedPath);
            const originalMtime = fs.statSync(occupiedPath).mtime.getTime();
            const originalText = originalBytes.toString('utf8');
            const replacementText = originalText.replace('value = 41', 'value = 42');
            expect(replacementText).not.toBe(originalText);
            const replacementBytes = Buffer.from(replacementText, 'utf8');
            expect(replacementBytes.byteLength).toBe(originalBytes.byteLength);
            expect(replacementBytes.equals(originalBytes)).toBe(false);
            let armed = false;
            let requestSeen = false;
            let injected = false;
            let forwarded = false;
            let mutationVerified = false;
            const events: string[] = [];

            await routeOutboundSocketFrames(page, (frame) => {
                const isConditionalOverwrite =
                    frame.text.includes('/services/nuke-notebook') &&
                    frame.text.includes('replaceFileConditional') &&
                    frame.text.includes(OCCUPIED_NOTEBOOK) &&
                    frame.text.includes('expected');
                if (armed && !injected && isConditionalOverwrite) {
                    requestSeen = true;
                    fs.writeFileSync(occupiedPath, replacementBytes);
                    const changed = new Date(Date.now() + 5000);
                    fs.utimesSync(occupiedPath, changed, changed);
                    const mutated = fs.readFileSync(occupiedPath);
                    mutationVerified =
                        mutated.equals(replacementBytes) &&
                        mutated.byteLength === originalBytes.byteLength &&
                        fs.statSync(occupiedPath).mtime.getTime() !== originalMtime;
                    injected = true;
                    events.push('mutated');
                    frame.forward();
                    forwarded = true;
                    events.push('forwarded');
                    return;
                }
                frame.forward();
            });

            await page.goto(launcher.url);
            await waitForWorkbench(page, 120_000);
            await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });
            await openSaveDialogForNewNotebook(page);
            await fillSaveDialogAndSubmit(page, 'occupied');
            const overwriteDialog = page.locator('.dialogOverlay', { hasText: 'already exists' }).last();
            await expect(overwriteDialog).toBeVisible({ timeout: 15_000 });
            armed = true;
            await overwriteDialog.locator('.dialogControl button', { hasText: /^OK$/ }).click();

            await expect.poll(() => requestSeen, { message: 'replaceFileConditional RPC must be observed after consent' }).toBe(true);
            await expect
                .poll(() => injected, { message: 'second writer must have run before forwarding replaceFileConditional' })
                .toBe(true);
            await expect.poll(() => forwarded).toBe(true);
            expect(mutationVerified, 'same-size replacement must change bytes and mtime before the RPC is forwarded').toBe(true);
            expect(events).toEqual(['mutated', 'forwarded']);
            await expect(
                page
                    .locator('.theia-notifications-overlay .theia-notification-message')
                    .filter({ hasText: /changed before Save As/i })
                    .first()
            ).toBeVisible({ timeout: 30_000 });
            const preserved = fs.readFileSync(occupiedPath);
            expect(preserved.equals(replacementBytes), 'same-size replacement bytes were overwritten').toBe(true);
            expect(preserved.byteLength).toBe(originalBytes.byteLength);
            expect(fs.statSync(occupiedPath).mtime.getTime()).not.toBe(originalMtime);
            await expect(page.locator('.lm-TabBar-tabLabel', { hasText: 'Untitled-notebook-1.ipynb' })).toBeVisible({
                timeout: 15_000
            });
            const saveDialog = saveDialogOverlay(page);
            await expect(saveDialog).toBeVisible({ timeout: 30_000 });
            await saveDialog.locator('.dialogControl button', { hasText: 'Cancel' }).click();
            await expect(saveDialog).toBeHidden({ timeout: 10_000 });
            expect(fs.readFileSync(occupiedPath).equals(replacementBytes)).toBe(true);

            const unexpected = filterSaveAsPageErrors(pageErrors);
            expect(unexpected, `console/page errors during conditional overwrite Save As:\n${unexpected.join('\n')}`).toEqual([]);
            const serverErrors = scanNotebookServerErrors(launcher.logs());
            expect(serverErrors, `notebook server errors:\n${serverErrors.join('\n')}`).toEqual([]);
            completed = true;
        } catch (error) {
            if (error instanceof NotebookHarnessPrerequisiteError) {
                skipped = true;
                test.skip(true, error.message);
                return;
            }
            throw error;
        } finally {
            await finalizeLauncher(launcher, pageErrors, completed, skipped, testInfo);
        }
    });

    test('re-prompts when an existing normalized destination is replaced with matching size and timestamp before the conditional overwrite', async ({
        page
    }, testInfo) => {
        let launcher: NotebookProfileLauncher | undefined;
        let completed = false;
        let skipped = false;
        const pageErrors = collectErrors(page);
        const stamp = new Date('2026-01-01T00:00:00.000Z');

        try {
            const preflight = preflightNotebookProfile({ profile: 'native' });
            launcher = await launchNotebookProfile({
                profile: preflight.profile,
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    prepareClassicWorkspace(workspace);
                    writeNativeSmokeNotebook(workspace, OCCUPIED_NOTEBOOK);
                    const target = path.join(workspace, OCCUPIED_NOTEBOOK);
                    fs.utimesSync(target, stamp, stamp);
                }
            });
            const workspace = launcher.workspace;
            const occupiedPath = path.join(workspace, OCCUPIED_NOTEBOOK);
            const originalBytes = fs.readFileSync(occupiedPath);
            const originalStat = fs.statSync(occupiedPath);
            const originalText = originalBytes.toString('utf8');
            const replacementText = originalText.replace('value = 41', 'value = 42');
            expect(replacementText).not.toBe(originalText);
            const replacementBytes = Buffer.from(replacementText, 'utf8');
            expect(replacementBytes.byteLength).toBe(originalBytes.byteLength);
            const incomingPath = path.join(workspace, 'incoming-replacement.ipynb');
            let armed = false;
            let requestSeen = false;
            let injected = false;
            let forwarded = false;
            let mutationVerified = false;

            await routeOutboundSocketFrames(page, (frame) => {
                const isConditionalOverwrite =
                    frame.text.includes('/services/nuke-notebook') &&
                    frame.text.includes('replaceFileConditional') &&
                    frame.text.includes(OCCUPIED_NOTEBOOK) &&
                    frame.text.includes('expected');
                if (armed && !injected && isConditionalOverwrite) {
                    requestSeen = true;
                    fs.writeFileSync(incomingPath, replacementBytes);
                    fs.utimesSync(incomingPath, stamp, stamp);
                    fs.renameSync(incomingPath, occupiedPath);
                    const current = fs.statSync(occupiedPath);
                    mutationVerified =
                        current.ino !== originalStat.ino &&
                        current.size === originalStat.size &&
                        current.mtime.getTime() === originalStat.mtime.getTime() &&
                        fs.readFileSync(occupiedPath).equals(replacementBytes);
                    injected = true;
                    frame.forward();
                    forwarded = true;
                    return;
                }
                frame.forward();
            });

            await page.goto(launcher.url);
            await waitForWorkbench(page, 120_000);
            await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });
            await openSaveDialogForNewNotebook(page);
            await fillSaveDialogAndSubmit(page, 'occupied');
            const overwriteDialog = page.locator('.dialogOverlay', { hasText: 'already exists' }).last();
            await expect(overwriteDialog).toBeVisible({ timeout: 15_000 });
            armed = true;
            await overwriteDialog.locator('.dialogControl button', { hasText: /^OK$/ }).click();

            await expect.poll(() => requestSeen, { message: 'replaceFileConditional RPC must be observed after consent' }).toBe(true);
            await expect
                .poll(() => injected, { message: 'second writer must have run before forwarding replaceFileConditional' })
                .toBe(true);
            await expect.poll(() => forwarded).toBe(true);
            expect(mutationVerified, 'replacement must keep size and mtime while changing inode and bytes').toBe(true);
            await expect(
                page
                    .locator('.theia-notifications-overlay .theia-notification-message')
                    .filter({ hasText: /changed before Save As/i })
                    .first()
            ).toBeVisible({ timeout: 30_000 });
            const preserved = fs.readFileSync(occupiedPath);
            expect(preserved.equals(replacementBytes), 'equal-metadata replacement was overwritten').toBe(true);
            const preservedStat = fs.statSync(occupiedPath);
            expect(preservedStat.ino).not.toBe(originalStat.ino);
            expect(preservedStat.size).toBe(originalStat.size);
            expect(preservedStat.mtime.getTime()).toBe(originalStat.mtime.getTime());
            await expect(page.locator('.lm-TabBar-tabLabel', { hasText: 'Untitled-notebook-1.ipynb' })).toBeVisible({
                timeout: 15_000
            });
            const saveDialog = saveDialogOverlay(page);
            await expect(saveDialog).toBeVisible({ timeout: 30_000 });
            await saveDialog.locator('.dialogControl button', { hasText: 'Cancel' }).click();
            await expect(saveDialog).toBeHidden({ timeout: 10_000 });
            expect(fs.readFileSync(occupiedPath).equals(replacementBytes)).toBe(true);

            const unexpected = filterSaveAsPageErrors(pageErrors);
            expect(unexpected, `console/page errors during equal-metadata Save As:\n${unexpected.join('\n')}`).toEqual([]);
            const serverErrors = scanNotebookServerErrors(launcher.logs());
            expect(serverErrors, `notebook server errors:\n${serverErrors.join('\n')}`).toEqual([]);
            completed = true;
        } catch (error) {
            if (error instanceof NotebookHarnessPrerequisiteError) {
                skipped = true;
                test.skip(true, error.message);
                return;
            }
            throw error;
        } finally {
            await finalizeLauncher(launcher, pageErrors, completed, skipped, testInfo);
        }
    });

    test('re-prompts and keeps a directory replacement at its original pathname during Save As', async ({ page }, testInfo) => {
        let launcher: NotebookProfileLauncher | undefined;
        let completed = false;
        let skipped = false;
        const pageErrors = collectErrors(page);

        try {
            const preflight = preflightNotebookProfile({ profile: 'native' });
            launcher = await launchNotebookProfile({
                profile: preflight.profile,
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    prepareClassicWorkspace(workspace);
                    writeNativeSmokeNotebook(workspace, OCCUPIED_NOTEBOOK);
                }
            });
            const workspace = launcher.workspace;
            const occupiedPath = path.join(workspace, OCCUPIED_NOTEBOOK);
            const movedOriginalPath = path.join(workspace, 'moved-original.ipynb');
            let armed = false;
            let requestSeen = false;
            let injected = false;
            let forwarded = false;

            await routeOutboundSocketFrames(page, (frame) => {
                const isConditionalOverwrite =
                    frame.text.includes('/services/nuke-notebook') &&
                    frame.text.includes('replaceFileConditional') &&
                    frame.text.includes(OCCUPIED_NOTEBOOK) &&
                    frame.text.includes('expected');
                if (armed && !injected && isConditionalOverwrite) {
                    requestSeen = true;
                    fs.renameSync(occupiedPath, movedOriginalPath);
                    fs.mkdirSync(occupiedPath);
                    fs.writeFileSync(path.join(occupiedPath, 'keep.txt'), 'keep');
                    injected = true;
                    frame.forward();
                    forwarded = true;
                    return;
                }
                frame.forward();
            });

            await page.goto(launcher.url);
            await waitForWorkbench(page, 120_000);
            await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });
            await openSaveDialogForNewNotebook(page);
            await fillSaveDialogAndSubmit(page, 'occupied');
            const overwriteDialog = page.locator('.dialogOverlay', { hasText: 'already exists' }).last();
            await expect(overwriteDialog).toBeVisible({ timeout: 15_000 });
            armed = true;
            await overwriteDialog.locator('.dialogControl button', { hasText: /^OK$/ }).click();

            await expect.poll(() => requestSeen, { message: 'replaceFileConditional RPC must be observed after consent' }).toBe(true);
            await expect
                .poll(() => injected, { message: 'directory replacement must run before forwarding replaceFileConditional' })
                .toBe(true);
            await expect.poll(() => forwarded).toBe(true);
            await expect(
                page
                    .locator('.theia-notifications-overlay .theia-notification-message')
                    .filter({ hasText: /changed before Save As/i })
                    .first()
            ).toBeVisible({ timeout: 30_000 });
            expect(fs.statSync(occupiedPath).isDirectory(), 'directory replacement was moved away').toBe(true);
            expect(fs.readFileSync(path.join(occupiedPath, 'keep.txt'), 'utf8')).toBe('keep');
            expect(fs.existsSync(movedOriginalPath)).toBe(true);
            expect(fs.readdirSync(workspace).filter((name) => name.startsWith('.nuke-notebook-'))).toEqual([]);
            await expect(page.locator('.lm-TabBar-tabLabel', { hasText: 'Untitled-notebook-1.ipynb' })).toBeVisible({
                timeout: 15_000
            });
            const saveDialog = saveDialogOverlay(page);
            await expect(saveDialog).toBeVisible({ timeout: 30_000 });
            await saveDialog.locator('.dialogControl button', { hasText: 'Cancel' }).click();
            await expect(saveDialog).toBeHidden({ timeout: 10_000 });
            expect(fs.statSync(occupiedPath).isDirectory()).toBe(true);
            expect(fs.readFileSync(path.join(occupiedPath, 'keep.txt'), 'utf8')).toBe('keep');

            const unexpected = filterSaveAsPageErrors(pageErrors);
            expect(unexpected, `console/page errors during directory-replacement Save As:\n${unexpected.join('\n')}`).toEqual([]);
            const serverErrors = scanNotebookServerErrors(launcher.logs());
            expect(serverErrors, `notebook server errors:\n${serverErrors.join('\n')}`).toEqual([]);
            completed = true;
        } catch (error) {
            if (error instanceof NotebookHarnessPrerequisiteError) {
                skipped = true;
                test.skip(true, error.message);
                return;
            }
            throw error;
        } finally {
            await finalizeLauncher(launcher, pageErrors, completed, skipped, testInfo);
        }
    });

    test('retains asynchronous execution output that arrives while the write acknowledgement is delayed', async ({ page }, testInfo) => {
        test.setTimeout(240_000);
        let launcher: NotebookProfileLauncher | undefined;
        let target: NotebookPythonTarget | undefined;
        let completed = false;
        let skipped = false;
        const pageErrors = collectErrors(page);

        try {
            const preflight = preflightNotebookProfile({ profile: 'native' });
            target = await ensureNotebookPythonTarget();
            launcher = await launchNotebookProfile({
                profile: preflight.profile,
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                pythonTargetPath: target.executable,
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    prepareClassicWorkspace(workspace);
                    const markerPath = path.join(workspace, ASYNC_RELEASE_FILE);
                    writeNotebook(workspace, ASYNC_SOURCE_NOTEBOOK, [
                        {
                            cellType: 'code',
                            id: 'async-output-cell',
                            source: [
                                'import pathlib',
                                'import time',
                                'print("async started", flush=True)',
                                `marker = pathlib.Path(${JSON.stringify(markerPath)})`,
                                'while not marker.exists():',
                                '    time.sleep(0.05)',
                                'print("async output complete", flush=True)'
                            ].join('\n'),
                            metadata: {},
                            outputs: [],
                            execution_count: null
                        }
                    ]);
                }
            });
            const workspace = launcher.workspace;
            const targetPath = path.join(workspace, ASYNC_SNAPSHOT_NOTEBOOK);
            const writeHold = { hold: true, pending: [] as Array<() => void> };
            await holdNotebookWriteReplies(page, writeHold, targetPath);

            await page.goto(launcher.url);
            await waitForWorkbench(page, 120_000);
            await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });
            await openFileByQuickOpen(page, ASYNC_SOURCE_NOTEBOOK);
            await expect(page.locator('.theia-notebook-main-container')).toBeVisible({ timeout: 60_000 });
            await expect(visibleCells(page)).toHaveCount(1, { timeout: 30_000 });
            await selectTargetInNotebook(page, target);
            await expectToolbarTarget(page, target);

            // Start Save As before execution so the write reply is held while
            // the cell emits both initial and later asynchronous output.
            await runCommand(page, 'Save As...');
            const saveDialog = saveDialogOverlay(page);
            await expect(saveDialog).toBeVisible({ timeout: 30_000 });
            await fillSaveDialogAndSubmit(page, ASYNC_SNAPSHOT_NOTEBOOK);
            await expect.poll(() => writeHold.pending.length, { timeout: 30_000 }).toBeGreaterThan(0);
            expect(fs.existsSync(targetPath)).toBe(true);
            const snapshot = readNotebookFile(workspace, ASYNC_SNAPSHOT_NOTEBOOK);
            expect(snapshot.cells).toHaveLength(1);
            expect(snapshot.cells[0].outputs ?? []).toEqual([]);

            await clickRunAll(page);
            await confirmFirstRunIfPrompted(page);
            await expect.poll(() => renderedNotebookOutputText(page), { timeout: 120_000 }).toContain(ASYNC_STARTED);

            // Let the running cell append its output while the Save As write
            // reply is still delayed.
            fs.writeFileSync(path.join(workspace, ASYNC_RELEASE_FILE), 'release\n');
            await expect.poll(() => renderedNotebookOutputText(page), { timeout: 120_000 }).toContain(ASYNC_COMPLETE);
            writeHold.hold = false;
            for (const send of writeHold.pending.splice(0)) {
                send();
            }

            await expect(
                page
                    .locator('.theia-notifications-overlay .theia-notification-message')
                    .filter({ hasText: /newer edits|changed during/i })
                    .first()
            ).toBeVisible({ timeout: 30_000 });
            await expect(
                page
                    .locator('.theia-notifications-overlay .theia-notification-message')
                    .filter({ hasText: ASYNC_SNAPSHOT_NOTEBOOK })
                    .first()
            ).toBeVisible({ timeout: 15_000 });
            await expect(page.locator('.lm-TabBar-tabLabel', { hasText: ASYNC_SOURCE_NOTEBOOK })).toBeVisible({
                timeout: 15_000
            });
            const sourceTab = page.locator('.lm-TabBar-tab', { hasText: ASYNC_SOURCE_NOTEBOOK }).first();
            await expect.poll(async () => await sourceTab.evaluate((element) => element.classList.contains('theia-mod-dirty'))).toBe(true);
            await expect.poll(() => renderedNotebookOutputText(page), { timeout: 30_000 }).toContain(ASYNC_COMPLETE);
            expect(notebookOutputText(readNotebookFile(workspace, ASYNC_SNAPSHOT_NOTEBOOK).cells[0])).not.toContain(ASYNC_COMPLETE);

            const unexpected = filterSaveAsPageErrors(pageErrors);
            expect(unexpected, `console/page errors during async-output Save As:\n${unexpected.join('\n')}`).toEqual([]);
            const serverErrors = scanNotebookServerErrors(launcher.logs());
            expect(serverErrors, `notebook server errors:\n${serverErrors.join('\n')}`).toEqual([]);
            completed = true;
        } catch (error) {
            if (error instanceof NotebookHarnessPrerequisiteError) {
                skipped = true;
                test.skip(true, error.message);
                return;
            }
            throw error;
        } finally {
            await finalizeLauncher(launcher, pageErrors, completed, skipped, testInfo);
            if (target) {
                try {
                    await target.cleanup({ preserve: !completed && !skipped && process.env[NUKE_KEEP_NOTEBOOK_ARTIFACTS_ENV] === '1' });
                } catch (cleanupError) {
                    console.warn(
                        `[notebook-profile] python target cleanup failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`
                    );
                }
            }
        }
    });

    test('reports the saved snapshot and does not resurrect a source closed while writing', async ({ page }, testInfo) => {
        let launcher: NotebookProfileLauncher | undefined;
        let completed = false;
        let skipped = false;
        const pageErrors = collectErrors(page);

        try {
            const preflight = preflightNotebookProfile({ profile: 'native' });
            launcher = await launchNotebookProfile({
                profile: preflight.profile,
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    prepareClassicWorkspace(workspace);
                    writeNativeSmokeNotebook(workspace, CLOSE_SOURCE_NOTEBOOK);
                }
            });
            const workspace = launcher.workspace;
            const targetPath = path.join(workspace, CLOSE_SNAPSHOT_NOTEBOOK);
            const writeHold = { hold: true, pending: [] as Array<() => void> };
            await holdNotebookWriteReplies(page, writeHold, targetPath);

            await page.goto(launcher.url);
            await waitForWorkbench(page, 120_000);
            await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });
            await openFileByQuickOpen(page, CLOSE_SOURCE_NOTEBOOK);
            await expect(visibleCells(page)).toHaveCount(3, { timeout: 30_000 });

            await runCommand(page, 'Save As...');
            const saveDialog = saveDialogOverlay(page);
            await expect(saveDialog).toBeVisible({ timeout: 30_000 });
            await fillSaveDialogAndSubmit(page, CLOSE_SNAPSHOT_NOTEBOOK);
            await expect.poll(() => writeHold.pending.length, { timeout: 30_000 }).toBeGreaterThan(0);
            expect(fs.existsSync(targetPath)).toBe(true);

            const sourceTab = page.locator('.lm-TabBar-tab', { hasText: CLOSE_SOURCE_NOTEBOOK }).first();
            await sourceTab.locator('.lm-TabBar-tabCloseIcon').click();
            await expect(page.locator('.lm-TabBar-tabLabel', { hasText: CLOSE_SOURCE_NOTEBOOK })).toHaveCount(0, {
                timeout: 15_000
            });

            writeHold.hold = false;
            for (const send of writeHold.pending.splice(0)) {
                send();
            }
            await expect(
                page
                    .locator('.theia-notifications-overlay .theia-notification-message')
                    .filter({ hasText: /source notebook was closed/i })
                    .first()
            ).toBeVisible({ timeout: 30_000 });
            await expect(
                page
                    .locator('.theia-notifications-overlay .theia-notification-message')
                    .filter({ hasText: CLOSE_SNAPSHOT_NOTEBOOK })
                    .first()
            ).toBeVisible({ timeout: 15_000 });
            await expect(page.locator('.lm-TabBar-tabLabel', { hasText: CLOSE_SOURCE_NOTEBOOK })).toHaveCount(0);
            expect(readNotebookFile(workspace, CLOSE_SNAPSHOT_NOTEBOOK).cells).toHaveLength(3);

            // The saved snapshot remains usable from disk after the close.
            await openFileByQuickOpen(page, CLOSE_SNAPSHOT_NOTEBOOK);
            await expect(page.locator('.lm-TabBar-tabLabel', { hasText: CLOSE_SNAPSHOT_NOTEBOOK }).first()).toBeVisible({
                timeout: 30_000
            });
            await expect(visibleCells(page)).toHaveCount(3, { timeout: 15_000 });

            const unexpected = filterSaveAsPageErrors(pageErrors);
            expect(unexpected, `console/page errors during closed-source Save As:\n${unexpected.join('\n')}`).toEqual([]);
            const serverErrors = scanNotebookServerErrors(launcher.logs());
            expect(serverErrors, `notebook server errors:\n${serverErrors.join('\n')}`).toEqual([]);
            completed = true;
        } catch (error) {
            if (error instanceof NotebookHarnessPrerequisiteError) {
                skipped = true;
                test.skip(true, error.message);
                return;
            }
            throw error;
        } finally {
            await finalizeLauncher(launcher, pageErrors, completed, skipped, testInfo);
        }
    });
});

function visibleCells(page: Page): ReturnType<Page['locator']> {
    return page.locator('.theia-notebook-main-container:visible .theia-notebook-cell');
}

async function addCodeCell(page: Page): Promise<void> {
    const addCodeCellButton = page.locator('#notebook-main-toolbar .theia-notebook-main-toolbar-item').filter({ hasText: /Code/ }).first();
    await expect(addCodeCellButton).toBeVisible({ timeout: 15_000 });
    await addCodeCellButton.click();
}

async function deleteCell(page: Page, index: number): Promise<void> {
    const cell = visibleCells(page).nth(index);
    await cell.locator('.monaco-editor').first().click();
    const deleteButton = cell.locator('.theia-notebook-cell-toolbar-item[title="Delete Cell"]');
    await expect(deleteButton).toBeVisible({ timeout: 15_000 });
    await deleteButton.click();
}

function messageText(message: string | Buffer): string {
    return Buffer.isBuffer(message) ? message.toString('utf8') : message;
}

interface OutboundSocketFrame {
    readonly first: string | undefined;
    readonly second: string | Buffer;
    readonly text: string;
    readonly forward: () => void;
}

/**
 * Route browser-to-server socket.io frames with placeholder/binary pairing
 * intact while server-to-client frames continue to auto-forward. The callback
 * holds each pair until it calls frame.forward(), so a test can mutate the
 * destination before the backend receives the RPC.
 */
async function routeOutboundSocketFrames(page: Page, handle: (frame: OutboundSocketFrame) => void): Promise<void> {
    await page.routeWebSocket('**/*', (socket) => {
        const server = socket.connectToServer();
        let placeholder: string | undefined;
        socket.onMessage((message) => {
            if (typeof message === 'string' && message.includes('"_placeholder"')) {
                placeholder = message;
                return;
            }
            const first = placeholder;
            placeholder = undefined;
            const text = `${first === undefined ? '' : messageText(first)}\n${messageText(message)}`;
            let forwarded = false;
            handle({
                first,
                second: message,
                text,
                forward: () => {
                    if (forwarded) {
                        return;
                    }
                    forwarded = true;
                    if (first !== undefined) {
                        server.send(first);
                    }
                    server.send(message);
                }
            });
        });
    });
}

interface SaveAsWriteHold {
    hold: boolean;
    readonly pending: Array<() => void>;
}

/**
 * Route socket.io server frames with placeholder/binary pairing intact, holding
 * only the notebook backend's reply to the exclusive Save As write while
 * allowing execution events and unrelated services to continue normally.
 */
async function holdNotebookWriteReplies(page: Page, state: SaveAsWriteHold, targetPath: string): Promise<void> {
    await page.routeWebSocket('**/*', (socket) => {
        const server = socket.connectToServer();
        let placeholder: string | undefined;
        let heldWriteReply = false;
        const deliver = (first: string | undefined, second: string | Buffer): void => {
            const text = messageText(second);
            const send = (): void => {
                if (first !== undefined) {
                    socket.send(first);
                }
                socket.send(second);
            };
            if (state.hold && !heldWriteReply && fs.existsSync(targetPath) && text.includes('/services/nuke-notebook')) {
                heldWriteReply = true;
                state.pending.push(send);
            } else {
                send();
            }
        };
        server.onMessage((message) => {
            if (typeof message === 'string' && message.includes('"_placeholder"')) {
                placeholder = message;
                return;
            }
            deliver(placeholder, message);
            placeholder = undefined;
        });
    });
}

async function renderedNotebookOutputText(page: Page): Promise<string> {
    const parts: string[] = [];
    for (const frame of page.frames()) {
        if (frame === page.mainFrame()) {
            continue;
        }
        try {
            const text = await frame.locator('body').innerText({ timeout: 1_000 });
            if (text) {
                parts.push(text);
            }
        } catch {
            // Frame may be navigating or detached while outputs re-render.
        }
    }
    return parts.join('\n');
}

async function waitForTargetRowIndex(page: Page, target: NotebookPythonTarget, timeoutMs: number): Promise<number> {
    const rows = page.locator('.quick-input-widget .monaco-list-row');
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const texts = await rows.allInnerTexts();
            if (texts.length > 0) {
                const index = selectTargetRowIndex(texts, target);
                if (index >= 0) {
                    return index;
                }
            }
        } catch {
            // Picker can be rebuilding its rows.
        }
        await page.waitForTimeout(250);
    }
    return -1;
}

async function selectTargetInNotebook(page: Page, target: NotebookPythonTarget): Promise<void> {
    const pickerInput = page.locator('.quick-input-widget input');
    const rows = page.locator('.quick-input-widget .monaco-list-row');

    await page.locator('#notebook-main-toolbar [id="notebook.selectKernel"]').click();
    try {
        await expect(pickerInput).toBeVisible({ timeout: 10_000 });
        const stockIndex = await waitForTargetRowIndex(page, target, 25_000);
        if (stockIndex >= 0) {
            await rows.nth(stockIndex).click();
            await expect(pickerInput).toBeHidden({ timeout: 10_000 });
            return;
        }
    } catch {
        // Fall through to Nuke's explicit environment picker.
    }
    await page.keyboard.press('Escape').catch(() => undefined);
    await expect(pickerInput)
        .toBeHidden({ timeout: 5_000 })
        .catch(() => undefined);

    await page.locator('#theia-app-shell').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press('Control+Shift+P');
    await expect(pickerInput).toBeVisible({ timeout: 10_000 });
    await pickerInput.fill('>Choose Notebook Environment');
    const commandRow = page.locator('.quick-input-widget .monaco-list-row', { hasText: 'Choose Notebook Environment' }).first();
    await expect(commandRow).toBeVisible({ timeout: 10_000 });
    await commandRow.click();
    await expect(pickerInput).toBeVisible({ timeout: 60_000 });
    const environmentIndex = await waitForTargetRowIndex(page, target, 90_000);
    if (environmentIndex < 0) {
        const available = await rows.allInnerTexts().catch(() => []);
        throw new Error(
            `Python target ${target.executable} was not offered by Select Kernel or Choose Notebook Environment. Picker rows: ${available.join(' | ')}`
        );
    }
    const row = rows.nth(environmentIndex);
    await expect
        .poll(async () => await row.innerText().catch(() => ''), { timeout: 60_000 })
        .not.toContain('Checking')
        .catch(() => undefined);
    await row.click();
    await expect(pickerInput).toBeHidden({ timeout: 10_000 });
}

async function expectToolbarTarget(page: Page, target: NotebookPythonTarget): Promise<void> {
    const kernelText = page.locator('#kernel-text');
    await expect(kernelText).toBeVisible({ timeout: 30_000 });
    await expect
        .poll(
            async () => {
                const text = await kernelText.innerText().catch(() => '');
                return target.nameCandidates.some((candidate) => candidate && text.includes(candidate));
            },
            { timeout: 30_000 }
        )
        .toBe(true);
    expect(await kernelText.innerText()).not.toBe('Select Kernel');
}

async function clickRunAll(page: Page): Promise<void> {
    const direct = page.locator('#notebook-main-toolbar [id="notebook.execute"]');
    if (await direct.isVisible().catch(() => false)) {
        await direct.click();
        return;
    }
    const overflow = page
        .locator('#notebook-main-toolbar .theia-notebook-main-toolbar-item')
        .filter({ has: page.locator('.codicon-ellipsis') })
        .first();
    if (await overflow.isVisible().catch(() => false)) {
        await overflow.click();
        const menuItem = page.locator('.p-Menu-item', { hasText: 'Run All' }).first();
        await expect(menuItem).toBeVisible({ timeout: 10_000 });
        await menuItem.click();
        return;
    }
    await direct.click({ timeout: 10_000 });
}

async function confirmFirstRunIfPrompted(page: Page): Promise<void> {
    await page.waitForTimeout(1_200);
    const widget = page.locator('.quick-input-widget');
    if (!(await widget.isVisible().catch(() => false))) {
        return;
    }
    const rows = page.locator('.quick-input-widget .monaco-list-row');
    const texts = await rows.allInnerTexts().catch(() => []);
    const runIndex = texts.findIndex((text) => text.includes('Run with '));
    if (runIndex >= 0) {
        await rows.nth(runIndex).click();
        await expect(page.locator('.quick-input-widget input')).toBeHidden({ timeout: 10_000 });
    }
}

async function openSaveDialogForNewNotebook(page: Page): Promise<void> {
    await runCommand(page, 'New Jupyter Notebook');
    await expect(visibleCells(page)).toHaveCount(1, { timeout: 30_000 });
    await pressSave(page);
    await expect(saveDialogOverlay(page)).toBeVisible({ timeout: 30_000 });
}

async function pressSave(page: Page): Promise<void> {
    await page.locator('#theia-app-shell').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press('Control+S');
}

function saveDialogOverlay(page: Page): ReturnType<Page['locator']> {
    return page
        .locator('.dialogOverlay')
        .filter({ has: page.locator('.theia-SaveFileDialog') })
        .last();
}

async function fillSaveDialogAndSubmit(page: Page, name: string): Promise<void> {
    const dialog = saveDialogOverlay(page);
    const field = dialog.locator('.theia-FileNameTextField');
    await expect(field).toBeVisible({ timeout: 15_000 });
    await field.fill(name);
    await field.press('End');
    await dialog.locator('.dialogControl button', { hasText: /^Save$/ }).click();
}

function filterSaveAsPageErrors(messages: readonly string[]): string[] {
    return filterPageErrors(messages).filter(
        (message) =>
            // Exact upstream Theia plugin-host assertions observed while Save
            // As replaces an untitled notebook with a file-backed model.
            !/^Error: Assertion failed \(document 'vscode-notebook-cell:[^']+' doesn't exist\)$/.test(message) &&
            !/^Error: Assertion failed \(active editor '[^']+' does not exist\)$/.test(message) &&
            // Exact upstream Theia React unmount warning logged when deleting a
            // notebook cell during the Save As regression flow.
            !message.endsWith(
                "root ERROR Can't perform a React state update on a component that hasn't mounted yet. This indicates that you have a side-effect in your render function that asynchronously tries to update the component. Move this work to useEffect instead."
            )
    );
}

async function finalizeLauncher(
    launcher: NotebookProfileLauncher | undefined,
    pageErrors: readonly string[],
    completed: boolean,
    skipped: boolean,
    testInfo: TestInfo
): Promise<void> {
    const failed = !completed && !skipped;
    if (launcher && failed) {
        try {
            await testInfo.attach('notebook-server.log', {
                body: launcher.logs(),
                contentType: 'text/plain'
            });
            if (pageErrors.length > 0) {
                await testInfo.attach('notebook-page-errors.txt', {
                    body: pageErrors.join('\n'),
                    contentType: 'text/plain'
                });
            }
        } catch {
            // Best-effort diagnostics attachment.
        }
    }
    if (launcher) {
        try {
            const result = await launcher.cleanup({ preserve: failed });
            if (result.preservedPath) {
                console.log(`[notebook-profile] preserved artifacts at ${result.preservedPath}`);
            }
        } catch (cleanupError) {
            console.warn(
                `[notebook-profile] cleanup failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`
            );
        }
    }
}
