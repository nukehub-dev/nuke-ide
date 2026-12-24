import { expect, test, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import {
    NATIVE_TWO_TARGET_CELL_IDS,
    NATIVE_TWO_TARGET_NOTEBOOK,
    NUKE_KEEP_NOTEBOOK_ARTIFACTS_ENV,
    NotebookHarnessPrerequisiteError,
    assertProfilePlugins,
    createTwoNotebookPythonTargets,
    describePythonTarget,
    ensureNotebookPythonTarget,
    filterPageErrors,
    launchNotebookProfile,
    linkWorkspacePythonVenv,
    notebookOutputText,
    preflightNotebookProfile,
    readNotebookFile,
    scanNotebookServerErrors,
    selectTargetRowIndex,
    writeNativeTwoTargetNotebook,
    writeWorkspaceSettings,
    type NotebookDocument,
    type NotebookProfileLauncher,
    type NotebookPythonTarget,
    type NotebookPythonTargetPair
} from './notebook-profile-launcher';
import { collectErrors, openFileByQuickOpen, waitForWorkbench } from './helpers';

/**
 * Opt-in real-browser evidence for distinct native notebook targets sharing a
 * Python binary (two disposable copies with different target markers).
 *
 * Launches its own isolated browser backend with the `native` plugin profile
 * and a disposable workspace containing a standard notebook plus a workspace
 * venv link to the second target. Verifies naming/selection/toolbar display,
 * target-specific execution (`nuke_target_marker.TARGET` + `sys.executable`),
 * variable reset after switching targets, saved nbformat 4.5 output/IDs/counts,
 * dirty-close cancellation, and external-modification save conflicts.
 *
 * Enable with `NUKE_NOTEBOOK_E2E=1`; see `tests/ui/NOTEBOOK_PROFILE_E2E.md`.
 */

test.skip(
    !process.env.NUKE_NOTEBOOK_E2E,
    'set NUKE_NOTEBOOK_E2E=1 to run the native notebook two-target E2E (also needs a built browser bundle, downloaded plugins, and a copyable venv Python target)'
);

const SAVED_OUTPUT_TEXT = 'saved passive output before execution';
const REQUIRED_PLUGINS = ['vscode.ipynb', 'vscode.python', 'vscode.builtin-notebook-renderers', 'pkief.material-icon-theme'];
const FORBIDDEN_PLUGINS = ['ms-python.python', 'ms-toolsai.jupyter'];

test.describe('native notebook profile target switching', () => {
    test('runs on two disposable targets, switches with confirmation, and preserves saved nbformat output', async ({ page }, testInfo) => {
        let launcher: NotebookProfileLauncher | undefined;
        let targets: NotebookPythonTargetPair | undefined;
        let completed = false;
        let skipped = false;
        const pageErrors = collectErrors(page);

        try {
            const preflight = preflightNotebookProfile({ profile: 'native' });
            targets = await createTwoNotebookPythonTargets();
            const betaRelativeExecutable = path.relative(targets.beta.envPath, targets.beta.executable);
            let betaWorkspaceExecutable = '';
            launcher = await launchNotebookProfile({
                profile: preflight.profile,
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                pythonTargetPath: targets.alpha.executable,
                backendCwd: 'workspace',
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    // The browser build defaults files.autoSave to afterDelay;
                    // disable it so dirty close prompts and external-modification
                    // save conflicts are exercised deterministically. This test
                    // intentionally targets the stock Classic Theia notebook UI.
                    writeWorkspaceSettings(workspace, { 'files.autoSave': 'off', 'nuke.notebook.interface': 'classic' });
                    writeNativeTwoTargetNotebook(workspace);
                    linkWorkspacePythonVenv(workspace, '.venv', targets!.beta.envPath);
                    betaWorkspaceExecutable = path.join(workspace, '.venv', betaRelativeExecutable);
                }
            });
            expect(betaWorkspaceExecutable, 'beta workspace executable path was prepared').toBeTruthy();

            const pluginIds = assertProfilePlugins(launcher.stagedPluginsDir, 'native', preflight.repoRoot);
            for (const required of REQUIRED_PLUGINS) {
                expect(pluginIds, `required staged plugin ${required} missing`).toContain(required);
            }
            for (const forbidden of FORBIDDEN_PLUGINS) {
                expect(pluginIds, `forbidden plugin ${forbidden} present in native staging`).not.toContain(forbidden);
            }

            const workspace = launcher.workspace;
            expect(fs.existsSync(path.join(workspace, '.nuke-ide', 'settings.json'))).toBe(true);
            expect(launcher.url.startsWith('http://localhost:')).toBe(true);
            expect(launcher.url).not.toContain('127.0.0.1');

            const alphaTarget: NotebookPythonTarget = targets.alpha;
            const betaTarget: NotebookPythonTarget = {
                ...describePythonTarget(betaWorkspaceExecutable),
                created: false,
                importCheckOutput: targets.beta.importCheckOutput,
                cleanup: async () => undefined
            };

            await page.goto(launcher.url);
            await waitForWorkbench(page, 120_000);
            await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });

            await openFileByQuickOpen(page, NATIVE_TWO_TARGET_NOTEBOOK);
            await expect(page.locator('.theia-notebook-main-container')).toBeVisible({ timeout: 60_000 });
            await expect(page.locator('.theia-notebook-main-toolbar')).toBeVisible();
            await expect(page.locator('.theia-notebook-cell-list')).toBeVisible();
            await expect(page.locator('.lm-TabBar-tabLabel', { hasText: NATIVE_TWO_TARGET_NOTEBOOK })).toBeVisible();
            await expect(page.locator('.theia-notebook-cell')).toHaveCount(3);

            // Passive saved output must render before any kernel starts.
            await expect.poll(() => renderedNotebookOutputText(page), { timeout: 60_000 }).toContain(SAVED_OUTPUT_TEXT);

            // Select target alpha and run all cells.
            await selectTargetInNotebook(page, alphaTarget);
            await expectToolbarTargetDisplay(page, { includes: ['system'], excludes: ['.venv'] });

            await clickRunAll(page);
            await confirmFirstRunIfPrompted(page);
            await expect.poll(() => renderedNotebookOutputText(page), { timeout: 120_000 }).toContain('target alpha');
            await expect.poll(() => renderedNotebookOutputText(page), { timeout: 120_000 }).toContain('value from-alpha');
            const alphaLiveOutput = await renderedNotebookOutputText(page);
            expect(alphaLiveOutput).toContain(`executable ${alphaTarget.executable}`);

            await saveNotebook(page);
            const savedAlpha = await waitForNotebookFile(
                workspace,
                NATIVE_TWO_TARGET_NOTEBOOK,
                (doc) =>
                    doc.cells[1].execution_count === 1 &&
                    doc.cells[2].execution_count === 2 &&
                    notebookOutputText(doc.cells[1]).includes('target alpha') &&
                    notebookOutputText(doc.cells[2]).includes('value from-alpha'),
                60_000
            );
            assertTwoTargetNotebook(savedAlpha, {
                setupCount: 1,
                dependentCount: 2,
                setupOutput: ['target alpha', `executable ${alphaTarget.executable}`],
                dependentOutput: ['value from-alpha']
            });
            assertNoNameError(savedAlpha.cells[2]);

            // Explicitly switch to target beta through the Nuke environment
            // picker, confirm the live-session switch warning, and verify the
            // toolbar and session move to beta.
            await switchTargetViaEnvironmentPicker(page, betaTarget);
            await expectToolbarTargetDisplay(page, { includes: ['.venv'], excludes: ['system'] });

            // The old session variable must be gone: run the dependent cell
            // first and expect a NameError from the new beta session.
            await runCodeCell(page, 1);
            await expect.poll(() => renderedNotebookOutputText(page), { timeout: 120_000 }).toMatch(/NameError/);

            // Then run the setup cell: it prints beta and the beta executable path.
            await runCodeCell(page, 0);
            await expect.poll(() => renderedNotebookOutputText(page), { timeout: 120_000 }).toContain('target beta');
            const betaLiveOutput = await renderedNotebookOutputText(page);
            expect(betaLiveOutput).toContain(`executable ${betaTarget.executable}`);
            expect(betaLiveOutput).not.toContain(`executable ${alphaTarget.executable}`);

            await page.waitForTimeout(750);
            await saveNotebook(page);
            const savedBeta = await waitForNotebookFile(
                workspace,
                NATIVE_TWO_TARGET_NOTEBOOK,
                (doc) =>
                    notebookOutputText(doc.cells[1]).includes('target beta') &&
                    notebookOutputText(doc.cells[1]).includes(`executable ${betaTarget.executable}`) &&
                    /NameError/.test(`${notebookOutputText(doc.cells[2])} ${JSON.stringify(doc.cells[2].outputs ?? [])}`),
                60_000
            );
            assertTwoTargetNotebook(savedBeta, {
                setupCount: savedBeta.cells[1].execution_count as number,
                dependentCount: savedBeta.cells[2].execution_count as number,
                setupOutput: ['target beta', `executable ${betaTarget.executable}`],
                dependentOutput: []
            });
            expect(savedBeta.cells[1].execution_count).not.toBe(1);
            expect(savedBeta.cells[2].execution_count).not.toBe(2);
            expect(notebookOutputText(savedBeta.cells[1])).not.toContain('target alpha');
            expect(notebookOutputText(savedBeta.cells[2])).not.toContain('value from-alpha');
            expect(`${notebookOutputText(savedBeta.cells[2])} ${JSON.stringify(savedBeta.cells[2].outputs ?? [])}`).toContain('NameError');

            // Close the saved notebook cleanly; no save prompt is shown.
            const notebookTab = page.locator('.lm-TabBar-tab', { hasText: NATIVE_TWO_TARGET_NOTEBOOK }).first();
            await notebookTab.locator('.lm-TabBar-tabCloseIcon').click();
            await expect(page.locator('.theia-notebook-main-container')).toHaveCount(0, { timeout: 30_000 });
            await page.waitForTimeout(500);

            const unexpectedPageErrors = filterPageErrors(pageErrors);
            expect(unexpectedPageErrors, `console/page errors during native notebook run:\n${unexpectedPageErrors.join('\n')}`).toEqual([]);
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
            if (targets) {
                try {
                    await targets.cleanup({ preserve: failed && process.env[NUKE_KEEP_NOTEBOOK_ARTIFACTS_ENV] === '1' });
                } catch (cleanupError) {
                    console.warn(
                        `[notebook-profile] python target cleanup failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`
                    );
                }
            }
        }
    });

    test('cancels a dirty close prompt and keeps dirty state on an external save conflict', async ({ page }, testInfo) => {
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
                    writeWorkspaceSettings(workspace, { 'files.autoSave': 'off', 'nuke.notebook.interface': 'classic' });
                    writeNativeTwoTargetNotebook(workspace);
                }
            });
            const workspace = launcher.workspace;
            await page.goto(launcher.url);
            await waitForWorkbench(page, 120_000);
            await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });
            await openFileByQuickOpen(page, NATIVE_TWO_TARGET_NOTEBOOK);
            await expect(page.locator('.theia-notebook-main-container')).toBeVisible({ timeout: 60_000 });
            await expect(page.locator('.theia-notebook-cell')).toHaveCount(3);
            await expect.poll(() => renderedNotebookOutputText(page), { timeout: 60_000 }).toContain(SAVED_OUTPUT_TEXT);

            const notebookPath = path.join(workspace, NATIVE_TWO_TARGET_NOTEBOOK);
            const notebookTab = page.locator('.lm-TabBar-tab', { hasText: NATIVE_TWO_TARGET_NOTEBOOK }).first();
            const dialog = page.locator('#theia-dialog-shell');

            // Closing a dirty notebook prompts Save / Don't Save / Cancel and
            // Cancel keeps the tab, edit and dirty state.
            const dirtyComment = '# dirty close cancel';
            await appendCommentToCodeCell(page, 1, dirtyComment);
            await expectDirtyNotebookTab(page);
            const editors = page.locator('.theia-notebook-cell-editor-container .monaco-editor');
            await expect.poll(async () => editorText(await editors.nth(1).innerText())).toContain(dirtyComment);
            await notebookTab.locator('.lm-TabBar-tabCloseIcon').click();
            await expect(dialog).toBeVisible({ timeout: 15_000 });
            await expect(dialog.locator('.dialogTitle')).toContainText('Do you want to save the changes');
            await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
            await expect(dialog.getByRole('button', { name: "Don't Save", exact: true })).toBeVisible();
            await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeVisible();
            await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
            await expect(dialog).toBeHidden({ timeout: 10_000 });
            await expect(page.locator('.theia-notebook-main-container')).toBeVisible();
            await expect(page.locator('.lm-TabBar-tabLabel', { hasText: NATIVE_TWO_TARGET_NOTEBOOK })).toBeVisible();
            await expectDirtyNotebookTab(page);
            expect(editorText(await editors.nth(1).innerText())).toContain(dirtyComment);
            expect(readNotebookFile(workspace, NATIVE_TWO_TARGET_NOTEBOOK).cells[2].source).toBe('print("value", value)');

            // External modification before saving must detect the conflict,
            // keep the notebook dirty, and leave the external bytes untouched.
            const externalRaw = JSON.parse(fs.readFileSync(notebookPath, 'utf-8')) as Record<string, unknown>;
            const externalCells = externalRaw.cells as Array<Record<string, unknown>>;
            externalCells[1].source = ['print("externally changed on disk")'];
            const externalBytes = JSON.stringify(externalRaw, null, 2) + '\n';
            fs.writeFileSync(notebookPath, externalBytes, 'utf-8');

            await saveNotebook(page);
            await expect(page.locator('.theia-notifications-overlay')).toContainText('Notebook changed on disk', {
                timeout: 10_000
            });
            await page.waitForTimeout(1_500);
            expect(fs.readFileSync(notebookPath, 'utf-8')).toBe(externalBytes);
            await expectDirtyNotebookTab(page);
            expect(editorText(await editors.nth(1).innerText())).toContain(dirtyComment);

            // Leave the dirty notebook open; the isolated browser/server cleanup
            // owns teardown so a discard-close does not add unrelated React noise.
            const unexpectedPageErrors = filterPageErrors(pageErrors);
            expect(unexpectedPageErrors, `console/page errors during fault-path run:\n${unexpectedPageErrors.join('\n')}`).toEqual([]);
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
            if (target) {
                try {
                    await target.cleanup({ preserve: failed && process.env[NUKE_KEEP_NOTEBOOK_ARTIFACTS_ENV] === '1' });
                } catch (cleanupError) {
                    console.warn(
                        `[notebook-profile] python target cleanup failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`
                    );
                }
            }
        }
    });
});

interface ExpectedTwoTargetOutput {
    readonly setupCount: number;
    readonly dependentCount: number;
    readonly setupOutput: readonly string[];
    readonly dependentOutput: readonly string[];
}

function assertTwoTargetNotebook(doc: NotebookDocument, expected: ExpectedTwoTargetOutput): void {
    expect(doc.nbformat).toBe(4);
    expect(doc.nbformat_minor).toBe(5);
    expect(doc.cells.map((cell) => cell.id)).toEqual([
        NATIVE_TWO_TARGET_CELL_IDS.markdown,
        NATIVE_TWO_TARGET_CELL_IDS.setup,
        NATIVE_TWO_TARGET_CELL_IDS.dependent
    ]);
    expect(doc.cells[0].cell_type).toBe('markdown');
    expect(doc.cells[0].source).toContain('# Native notebook target switching');
    expect(doc.cells[1].cell_type).toBe('code');
    expect(doc.cells[1].source).toBe(
        'import sys\nimport nuke_target_marker\nvalue = "from-" + nuke_target_marker.TARGET\n' +
            'print("target", nuke_target_marker.TARGET)\nprint("executable", sys.executable)'
    );
    expect(doc.cells[2].cell_type).toBe('code');
    expect(doc.cells[2].source).toBe('print("value", value)');
    expect(doc.metadata.nukeTest).toEqual({ preserve: 'notebook-metadata' });
    expect(doc.cells[0].metadata.nukeTest).toEqual({ preserve: 'two-target-markdown-metadata' });
    expect(doc.cells[1].metadata).toMatchObject({ tags: ['targets'], nukeTest: { preserve: 'two-target-setup-metadata' } });
    expect(doc.cells[2].metadata).toMatchObject({ tags: ['targets'], nukeTest: { preserve: 'two-target-dependent-metadata' } });
    expect(doc.cells[1].execution_count).toBe(expected.setupCount);
    expect(doc.cells[2].execution_count).toBe(expected.dependentCount);
    const setupText = notebookOutputText(doc.cells[1]);
    for (const expectedPart of expected.setupOutput) {
        expect(setupText).toContain(expectedPart);
    }
    const dependentText = notebookOutputText(doc.cells[2]);
    for (const expectedPart of expected.dependentOutput) {
        expect(dependentText).toContain(expectedPart);
    }
}

function editorText(value: string): string {
    return value.replace(/\u00a0/g, ' ');
}

function assertNoNameError(cell: NotebookDocument['cells'][number]): void {
    expect(notebookOutputText(cell)).not.toContain('NameError');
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

    // Preferred: stock Select Kernel picker on the notebook toolbar.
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

    await chooseEnvironmentInPicker(page, target);
}

async function chooseEnvironmentInPicker(page: Page, target: NotebookPythonTarget): Promise<void> {
    const pickerInput = page.locator('.quick-input-widget input');
    const rows = page.locator('.quick-input-widget .monaco-list-row');
    await invokeNotebookCommand(page, 'Choose Notebook Environment');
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
}

async function switchTargetViaEnvironmentPicker(page: Page, target: NotebookPythonTarget): Promise<void> {
    const pickerInput = page.locator('.quick-input-widget input');
    await chooseEnvironmentInPicker(page, target);
    const switchRow = page.locator('.quick-input-widget .monaco-list-row', { hasText: 'Switch Environment' }).first();
    await expect(switchRow).toBeVisible({ timeout: 30_000 });
    await expect(switchRow)
        .toContainText(`Use ${target.nameCandidates[target.nameCandidates.length - 1] || target.name}`)
        .catch(() => undefined);
    await switchRow.click();
    await expect(pickerInput).toBeHidden({ timeout: 30_000 });
}

async function invokeNotebookCommand(page: Page, label: string): Promise<void> {
    await page.locator('#theia-app-shell').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press('Control+Shift+P');
    const input = page.locator('.quick-input-widget input');
    await expect(input).toBeVisible({ timeout: 10_000 });
    await input.fill(`>${label}`);
    const row = page.locator('.quick-input-widget .monaco-list-row', { hasText: label }).first();
    await expect(row).toBeVisible({ timeout: 10_000 });
    await row.click();
    await expect
        .poll(
            async () => {
                if (!(await input.isVisible().catch(() => false))) {
                    return '';
                }
                return input.inputValue().catch(() => '');
            },
            { timeout: 15_000 }
        )
        .not.toContain(label);
}

async function expectToolbarTargetDisplay(
    page: Page,
    expected: { includes: readonly string[]; excludes?: readonly string[] }
): Promise<void> {
    const kernelText = page.locator('#kernel-text');
    await expect(kernelText).toBeVisible({ timeout: 30_000 });
    await expect
        .poll(
            async () => {
                const text = await kernelText.innerText().catch(() => '');
                if (text === 'Select Kernel') {
                    return false;
                }
                return (
                    expected.includes.every((part) => text.includes(part)) &&
                    (expected.excludes ?? []).every((part) => !text.includes(part))
                );
            },
            { timeout: 60_000 }
        )
        .toBe(true);
}

async function expectDirtyNotebookTab(page: Page): Promise<void> {
    await expect
        .poll(
            async () =>
                page
                    .locator('.lm-TabBar-tab', { hasText: NATIVE_TWO_TARGET_NOTEBOOK })
                    .first()
                    .evaluate((element) => element.classList.contains('theia-mod-dirty')),
            { timeout: 30_000 }
        )
        .toBe(true);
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

async function saveNotebook(page: Page): Promise<void> {
    await page.locator('#theia-app-shell').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press('Control+S');
}

async function appendCommentToCodeCell(page: Page, codeCellIndex: number, comment: string): Promise<void> {
    const editors = page.locator('.theia-notebook-cell-editor-container .monaco-editor');
    await expect(editors).toHaveCount(2, { timeout: 30_000 });
    const editor = editors.nth(codeCellIndex);
    const lastLine = editor.locator('.view-line').last();
    await expect(lastLine).toBeVisible({ timeout: 30_000 });
    await lastLine.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Enter');
    await page.keyboard.type(comment);
}

async function runCodeCell(page: Page, codeCellIndex: number): Promise<void> {
    const codeCells = page.locator('.theia-notebook-cell:has(.theia-notebook-cell-editor-container)');
    await expect(codeCells).toHaveCount(2, { timeout: 30_000 });
    const executeButton = codeCells
        .nth(codeCellIndex)
        .locator('.theia-notebook-cell-sidebar-toolbar .theia-notebook-cell-toolbar-item')
        .first();
    await expect(executeButton).toBeVisible({ timeout: 30_000 });
    await executeButton.click();
}

async function waitForNotebookFile(
    workspace: string,
    relativePath: string,
    predicate: (doc: NotebookDocument) => boolean,
    timeoutMs: number
): Promise<NotebookDocument> {
    const deadline = Date.now() + timeoutMs;
    let lastError: unknown;
    for (;;) {
        try {
            const doc = readNotebookFile(workspace, relativePath);
            if (predicate(doc)) {
                return doc;
            }
            lastError = undefined;
        } catch (error) {
            lastError = error;
        }
        if (Date.now() >= deadline) {
            break;
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (lastError) {
        throw lastError;
    }
    throw new Error(`Notebook ${relativePath} did not satisfy the expected saved state within ${timeoutMs} ms`);
}
