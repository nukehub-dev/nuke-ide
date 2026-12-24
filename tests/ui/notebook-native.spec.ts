import { expect, test, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import {
    NATIVE_SMOKE_CELL_IDS,
    NATIVE_SMOKE_NOTEBOOK,
    NUKE_KEEP_NOTEBOOK_ARTIFACTS_ENV,
    NotebookHarnessPrerequisiteError,
    assertProfilePlugins,
    ensureNotebookPythonTarget,
    filterPageErrors,
    launchNotebookProfile,
    notebookOutputText,
    preflightNotebookProfile,
    readNotebookFile,
    scanNotebookServerErrors,
    selectTargetRowIndex,
    writeNativeSmokeNotebook,
    writeWorkspaceSettings,
    type NotebookDocument,
    type NotebookProfileLauncher,
    type NotebookPythonTarget
} from './notebook-profile-launcher';
import { collectErrors, openFileByQuickOpen, waitForWorkbench } from './helpers';

/**
 * Opt-in real-browser evidence for the native notebook profile.
 *
 * Launches its own disposable browser backend with the `native` plugin profile,
 * a temp workspace containing `native-smoke.ipynb`, and a disposable Python
 * target configured through workspace `.nuke-ide/settings.json`. It verifies
 * passive saved-output rendering, explicit target selection, stock Run All
 * execution, standard nbformat 4.5 save output, Monaco edit persistence,
 * kernel restart clearing variables, and clean shutdown.
 *
 * Enable with `NUKE_NOTEBOOK_E2E=1`; see `tests/ui/NOTEBOOK_PROFILE_E2E.md`.
 */

test.skip(
    !process.env.NUKE_NOTEBOOK_E2E,
    'set NUKE_NOTEBOOK_E2E=1 to run the native notebook profile E2E (also needs a built browser bundle, downloaded plugins, and a Python notebook target)'
);

const SAVED_OUTPUT_TEXT = 'saved passive output before execution';
const EDITED_COMMENT = '# edited in ui';
const REQUIRED_PLUGINS = ['vscode.ipynb', 'vscode.python', 'vscode.builtin-notebook-renderers', 'pkief.material-icon-theme'];
const FORBIDDEN_PLUGINS = ['ms-python.python', 'ms-toolsai.jupyter'];

test.describe('native notebook profile', () => {
    test('runs, saves, edits, and restarts a notebook with native execution', async ({ page }, testInfo) => {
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
                    // This stock-toolbar execution test opts into Classic explicitly.
                    writeWorkspaceSettings(workspace, { 'nuke.notebook.interface': 'classic' });
                    writeNativeSmokeNotebook(workspace);
                }
            });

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

            await page.goto(launcher.url);
            await waitForWorkbench(page, 120_000);
            await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });

            // Open the fixture via Quick Open; the first query warms the tiny
            // temp workspace index and can be slow.
            await openFileByQuickOpen(page, NATIVE_SMOKE_NOTEBOOK);
            await expect(page.locator('.theia-notebook-main-container')).toBeVisible({ timeout: 60_000 });
            await expect(page.locator('.theia-notebook-main-toolbar')).toBeVisible();
            await expect(page.locator('.theia-notebook-cell-list')).toBeVisible();
            await expect(page.locator('.lm-TabBar-tabLabel', { hasText: NATIVE_SMOKE_NOTEBOOK })).toBeVisible();
            await expect(page.locator('.theia-notebook-cell')).toHaveCount(3);

            // Passive saved output must render before any kernel starts.
            await expect.poll(() => renderedNotebookOutputText(page), { timeout: 60_000 }).toContain(SAVED_OUTPUT_TEXT);

            await selectTargetInNotebook(page, target);
            await expectToolbarTarget(page, target);

            await clickRunAll(page);
            await confirmFirstRunIfPrompted(page);

            await expect.poll(() => renderedNotebookOutputText(page), { timeout: 120_000 }).toContain('first 42');
            const liveOutput = await renderedNotebookOutputText(page);
            expect(liveOutput).toContain(target.executable);

            await saveNotebook(page);
            const saved = await waitForNotebookFile(
                workspace,
                NATIVE_SMOKE_NOTEBOOK,
                (doc) =>
                    doc.cells[1].execution_count === 1 &&
                    doc.cells[2].execution_count === 2 &&
                    notebookOutputText(doc.cells[2]).includes('first 42'),
                60_000
            );
            assertSavedNotebook(saved, target, false);

            // Edit the second code cell through Monaco, save, and verify disk
            // content while IDs/metadata/attachments stay intact.
            await appendCommentToSecondCodeCell(page, EDITED_COMMENT);
            await saveNotebook(page);
            const edited = await waitForNotebookFile(
                workspace,
                NATIVE_SMOKE_NOTEBOOK,
                (doc) => doc.cells[2].source.includes(EDITED_COMMENT),
                30_000
            );
            assertSavedNotebook(edited, target, true);
            expect(edited.cells[2].source).toContain(EDITED_COMMENT);

            // Restart via the Nuke command (confirm prompt), then run only the
            // dependent cell: `value` must be gone, producing a NameError.
            await invokeNotebookCommand(page, 'Restart Notebook Kernel');
            const restartRow = page.locator('.quick-input-widget .monaco-list-row', { hasText: 'Restart Notebook Kernel' }).first();
            await expect(restartRow).toBeVisible({ timeout: 15_000 });
            await restartRow.click();
            await expect(page.locator('.quick-input-widget input')).toBeHidden({ timeout: 10_000 });
            await expect(page.locator('.theia-notifications-overlay')).toContainText('Notebook kernel restarted', { timeout: 60_000 });

            await runSecondCodeCell(page);
            await expect.poll(() => renderedNotebookOutputText(page), { timeout: 120_000 }).toMatch(/NameError/);
            // Let the cellFinished/batchFinished updates settle before saving so
            // the save snapshot includes the final execution metadata.
            await page.waitForTimeout(750);
            await saveNotebook(page);
            const restarted = await waitForNotebookFile(
                workspace,
                NATIVE_SMOKE_NOTEBOOK,
                (doc) => /NameError/.test(`${notebookOutputText(doc.cells[2])} ${JSON.stringify(doc.cells[2].outputs ?? [])}`),
                60_000
            );
            expect(notebookOutputText(restarted.cells[2])).toContain('NameError');
            expect(restarted.cells[2].source).toContain(EDITED_COMMENT);

            // Close the notebook tab and check clean error state on the page
            // and in the collected server log. A clean saved notebook closes
            // without a save prompt.
            const notebookTab = page.locator('.lm-TabBar-tab', { hasText: NATIVE_SMOKE_NOTEBOOK }).first();
            await expect(notebookTab).toBeVisible({ timeout: 15_000 });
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

function assertSavedNotebook(doc: NotebookDocument, target: NotebookPythonTarget, edited: boolean): void {
    expect(doc.nbformat).toBe(4);
    expect(doc.nbformat_minor).toBe(5);
    expect(doc.cells.map((cell) => cell.id)).toEqual([
        NATIVE_SMOKE_CELL_IDS.markdown,
        NATIVE_SMOKE_CELL_IDS.setup,
        NATIVE_SMOKE_CELL_IDS.print
    ]);
    expect(doc.cells[0].cell_type).toBe('markdown');
    expect(doc.cells[0].source).toContain('# Native notebook smoke');
    expect(doc.cells[1].cell_type).toBe('code');
    expect(doc.cells[1].source).toBe('import sys\nvalue = 41\nvalue += 1');
    expect(doc.cells[2].cell_type).toBe('code');
    if (edited) {
        expect(doc.cells[2].source).toContain('print("first", 6 * 7, sys.executable)');
        expect(doc.cells[2].source).toContain('print("value", value)');
    } else {
        expect(doc.cells[2].source).toBe('import sys\nprint("first", 6 * 7, sys.executable)\nprint("value", value)');
    }

    // Metadata, attachments and notebook-level metadata survive the save.
    expect(doc.metadata.nukeTest).toEqual({ preserve: 'notebook-metadata' });
    expect(doc.cells[0].metadata.nukeTest).toEqual({ preserve: 'markdown-metadata' });
    expect(doc.cells[1].metadata).toMatchObject({ tags: ['smoke'], nukeTest: { preserve: 'setup-metadata' } });
    expect(doc.cells[2].metadata).toMatchObject({ tags: ['smoke'], nukeTest: { preserve: 'output-metadata' } });
    expect(doc.cells[0].attachments?.['pixel.png']?.['image/png']).toBeTruthy();
    expect(doc.cells[0].attachments?.['pixel.png']?.['image/png']).toContain('iVBORw0KGgo');

    if (!edited) {
        expect(doc.cells[1].execution_count).toBe(1);
        expect(doc.cells[2].execution_count).toBe(2);
        const outputText = notebookOutputText(doc.cells[2]);
        expect(outputText).toContain('first 42');
        expect(outputText).toContain(target.executable);
        expect(outputText).toContain('value 42');
        const stream = (doc.cells[2].outputs ?? []).find((output) => output.output_type === 'stream');
        expect(stream?.name).toBe('stdout');
    }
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

    // Fallback: Nuke Notebook: Choose Notebook Environment via Command Palette.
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
    await expect(pickerInput).toBeHidden({ timeout: 10_000 });
}

/**
 * Execute one command through the Command Palette (Ctrl+Shift+P with `>`
 * prefix), tolerating a command that opens its own quick pick immediately:
 * wait until the palette filter is cleared or the palette hides.
 */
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

async function saveNotebook(page: Page): Promise<void> {
    await page.locator('#theia-app-shell').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press('Control+S');
}

async function appendCommentToSecondCodeCell(page: Page, comment: string): Promise<void> {
    const editors = page.locator('.theia-notebook-cell-editor-container .monaco-editor');
    await expect(editors).toHaveCount(2, { timeout: 30_000 });
    const editor = editors.nth(1);
    const lastLine = editor.locator('.view-line').last();
    await expect(lastLine).toBeVisible({ timeout: 30_000 });
    await lastLine.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Enter');
    await page.keyboard.type(comment);
}

async function runSecondCodeCell(page: Page): Promise<void> {
    const codeCells = page.locator('.theia-notebook-cell:has(.theia-notebook-cell-editor-container)');
    await expect(codeCells).toHaveCount(2, { timeout: 30_000 });
    const executeButton = codeCells.nth(1).locator('.theia-notebook-cell-sidebar-toolbar .theia-notebook-cell-toolbar-item').first();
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
