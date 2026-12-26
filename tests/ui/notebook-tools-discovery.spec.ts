import { expect, test, type Locator, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import {
    NUKE_KEEP_NOTEBOOK_ARTIFACTS_ENV,
    NotebookHarnessPrerequisiteError,
    createTwoNotebookPythonTargets,
    describePythonTarget,
    ensureNotebookPythonTarget,
    filterPageErrors,
    launchNotebook,
    linkWorkspacePythonVenv,
    preflightNotebook,
    readNotebookFile,
    scanNotebookServerErrors,
    selectTargetRowIndex,
    writeNotebook,
    writeWorkspacePythonSettings,
    writeWorkspaceSettings,
    type NotebookLauncher,
    type NotebookPythonTarget,
    type NotebookPythonTargetPair
} from './notebook-launcher';
import { collectErrors, openFileByQuickOpen, runCommand, waitForWorkbench } from './helpers';

/**
 * Opt-in real-browser evidence for Nuke Tools discovery and selected-editor
 * routing: Python/Nuke Notebook search terms, contextual shortcuts, same-name
 * split files, dirty-run cancellation, notebook analysis preview/cancel,
 * sidebar-focus targeting, pins, and Core-vs-notebook interpreter separation.
 *
 * Enable with NUKE_NOTEBOOK_E2E=1; see tests/ui/NOTEBOOK_E2E.md.
 */

test.skip(
    !process.env.NUKE_NOTEBOOK_E2E,
    'set NUKE_NOTEBOOK_E2E=1 to run the Nuke Tools discovery browser E2E (also needs a built browser bundle, downloaded plugins, and a notebook-capable Python target)'
);

const CAD_FIXTURE = 'cad-pincell.nuke-cad';
const STUDY_NOTEBOOK = 'study.ipynb';
const TARGET_NOTEBOOK = 'target-check.ipynb';

function normalize(value: string): string {
    return value
        .replace(/\u00a0/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function filteredPageErrors(messages: readonly string[]): string[] {
    return filterPageErrors(messages).filter(
        (message) =>
            !(
                message.includes('plugin-host ERROR') &&
                message.includes('DeprecationWarning') &&
                (message.includes('[DEP0040]') || message.includes('[DEP0205]'))
            )
    );
}

function filteredServerErrors(logs: string): string[] {
    return scanNotebookServerErrors(logs).filter((line) => !line.includes('Failed to load plugin localization bundles'));
}

async function outputText(page: Page): Promise<string> {
    const output = page.locator('.theia-output');
    if ((await output.count()) === 0) {
        return '';
    }
    return normalize(
        (await output
            .first()
            .textContent()
            .catch(() => '')) ?? ''
    );
}

function resultRow(page: Page, sidebar: Locator, label: string): Locator {
    return sidebar.locator('.nuke-tools-result .nuke-tools-item').filter({
        has: page.locator('.nuke-tools-item-label', { hasText: new RegExp(`^${escapeRegExp(label)}$`) })
    });
}

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function resultLabels(sidebar: Locator): Promise<string[]> {
    return (await sidebar.locator('.nuke-tools-result .nuke-tools-item-label').allInnerTexts()).map((label) => label.trim());
}

async function ensureSidebar(page: Page): Promise<Locator> {
    const sidebar = page.locator('#nuke-tools-sidebar');
    if (!(await sidebar.isVisible().catch(() => false))) {
        await runCommand(page, 'Nuke: Focus Tools Sidebar');
    }
    await expect(sidebar).toBeVisible({ timeout: 30_000 });
    return sidebar;
}

async function clearSidebarSearch(sidebar: Locator): Promise<Locator> {
    const search = sidebar.getByRole('searchbox', { name: 'Search Nuke tools' });
    await search.fill('');
    return search;
}

async function openNotebookFile(page: Page, fileName: string): Promise<void> {
    await openFileByQuickOpen(page, fileName);
    await expect(page.locator('.lm-TabBar-tabLabel', { hasText: fileName }).first()).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('.theia-notebook-main-container:visible')).toBeVisible({ timeout: 60_000 });
}

async function openPythonFile(page: Page, relativePath: string): Promise<void> {
    const base = path.basename(relativePath);
    const directory = path.dirname(relativePath);
    if (directory === '.') {
        await openFileByQuickOpen(page, base);
    } else {
        await page.locator('#theia-app-shell').click({ position: { x: 10, y: 10 } });
        await page.keyboard.press('Control+P');
        const input = page.locator('.quick-input-widget input');
        await expect(input).toBeVisible({ timeout: 10_000 });
        await input.fill(base);
        const rows = page.locator('.quick-input-widget .monaco-list-row');
        await expect(rows.first()).toBeVisible({ timeout: 120_000 });
        const row = rows.filter({ hasText: directory }).first();
        await expect(row).toBeVisible({ timeout: 30_000 });
        await row.click();
        await expect(input).toBeHidden();
    }
    await expect(page.locator('.lm-TabBar-tabLabel', { hasText: base }).first()).toBeVisible({
        timeout: 60_000
    });
    await expect(page.locator('.theia-editor:visible .monaco-editor').first()).toBeVisible({ timeout: 60_000 });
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
            // Picker can be rebuilding rows.
        }
        await page.waitForTimeout(250);
    }
    return -1;
}

async function chooseNotebookTarget(page: Page, target: NotebookPythonTarget): Promise<void> {
    const pickerInput = page.locator('.quick-input-widget input');
    const rows = page.locator('.quick-input-widget .monaco-list-row');
    await invokeNotebookCommand(page, 'Choose Notebook Environment');
    await expect(pickerInput).toBeVisible({ timeout: 60_000 });
    const index = await waitForTargetRowIndex(page, target, 90_000);
    if (index < 0) {
        const available = await rows.allInnerTexts().catch(() => []);
        throw new Error(
            `Python target ${target.executable} was not offered by Choose Notebook Environment. Picker rows: ${available.join(' | ')}`
        );
    }
    const row = rows.nth(index);
    await expect
        .poll(async () => await row.innerText().catch(() => ''), { timeout: 60_000 })
        .not.toContain('Checking')
        .catch(() => undefined);
    await row.click();
    await expect(pickerInput).toBeHidden({ timeout: 30_000 });
}

async function startAnalysisPreview(page: Page, sidebar: Locator): Promise<Locator> {
    const workbench = sidebar.getByRole('region', { name: 'Active workbench' });
    await expect(workbench.getByRole('button', { name: 'Insert Analysis', exact: true })).toBeVisible({ timeout: 30_000 });
    await workbench.getByRole('button', { name: 'Insert Analysis', exact: true }).click();

    const recipeRow = page.locator('.quick-input-widget .monaco-list-row', { hasText: 'CAD Model Report' }).first();
    await expect(recipeRow).toBeVisible({ timeout: 30_000 });
    await recipeRow.click();

    const dialog = page
        .locator('.dialogOverlay')
        .filter({ has: page.locator('.theia-FileDialog') })
        .last();
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    const artifactRow = dialog.locator('.theia-TreeNode', { hasText: CAD_FIXTURE }).last();
    await expect(artifactRow).toBeVisible({ timeout: 30_000 });
    await artifactRow.click();
    const accept = dialog.locator('.dialogControl button', { hasText: /^Open$/ });
    await expect(accept).toBeEnabled({ timeout: 10_000 });
    await accept.click();
    await expect(dialog).toBeHidden({ timeout: 30_000 });

    const review = page.getByRole('dialog', { name: 'Review analysis' });
    await expect(review).toBeVisible({ timeout: 60_000 });
    return review;
}

test.describe('Nuke Tools discovery and selected-editor routing', () => {
    test('Python and notebook workflows are discoverable, pinned safely and bound to the selected main editor', async ({
        page
    }, testInfo) => {
        test.setTimeout(300_000);
        let launcher: NotebookLauncher | undefined;
        let target: NotebookPythonTarget | undefined;
        let completed = false;
        let skipped = false;
        const pageErrors = collectErrors(page);

        try {
            const preflight = preflightNotebook();
            target = await ensureNotebookPythonTarget();
            const pythonPath = target.executable;
            const workspaceFixture = path.join(preflight.repoRoot, 'tests', 'ui', 'fixtures', CAD_FIXTURE);
            launcher = await launchNotebook({
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                pythonTargetPath: pythonPath,
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    writeWorkspaceSettings(workspace, { 'files.autoSave': 'off' });
                    writeWorkspacePythonSettings(workspace, pythonPath);
                    fs.mkdirSync(path.join(workspace, 'left'), { recursive: true });
                    fs.mkdirSync(path.join(workspace, 'right'), { recursive: true });
                    fs.writeFileSync(
                        path.join(workspace, 'left', 'app.py'),
                        ['import sys; print("LEFT_TOKEN", sys.executable)', ''].join('\n'),
                        'utf8'
                    );
                    fs.writeFileSync(
                        path.join(workspace, 'right', 'app.py'),
                        ['import sys; print("RIGHT_TOKEN", sys.executable)', ''].join('\n'),
                        'utf8'
                    );
                    fs.writeFileSync(path.join(workspace, 'dirty.py'), ['print("DIRTY_TOKEN")', ''].join('\n'), 'utf8');
                    writeNotebook(workspace, STUDY_NOTEBOOK, [
                        { cellType: 'markdown', id: 'study-md', source: '# Study notebook' },
                        { cellType: 'code', id: 'study-code', source: 'print("untouched")' }
                    ]);
                    fs.copyFileSync(workspaceFixture, path.join(workspace, CAD_FIXTURE));
                }
            });

            const workspace = launcher.workspace;

            await page.goto(launcher.url);
            await waitForWorkbench(page, 120_000);
            await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });

            // A selected saved Python file exposes contextual shortcuts while
            // the sidebar owns keyboard focus.
            await openPythonFile(page, 'left/app.py');
            const sidebar = await ensureSidebar(page);
            const workbench = sidebar.getByRole('region', { name: 'Active workbench' });
            await expect(workbench.locator('.nuke-tools-workbench-title')).toContainText('Python');
            await expect(workbench.getByRole('button')).toHaveText(['Run Python File', 'Run Selection', 'Lint Python Document']);

            const search = await clearSidebarSearch(sidebar);
            await search.fill('Ruff');
            await expect
                .poll(async () => await resultLabels(sidebar), { timeout: 15_000 })
                .toEqual(expect.arrayContaining(['Format Python Document', 'Lint Python Document']));
            for (const label of ['Format Python Document', 'Lint Python Document']) {
                const row = resultRow(page, sidebar, label);
                await expect(row).toHaveAttribute('aria-disabled', 'false');
                await expect(row.locator('.nuke-tools-detail').first()).toContainText('Python / Quality');
            }

            await search.fill('pytest');
            await expect
                .poll(async () => await resultLabels(sidebar), { timeout: 15_000 })
                .toEqual(expect.arrayContaining(['Discover Python Tests', 'Run Python Tests']));
            for (const label of ['Discover Python Tests', 'Run Python Tests']) {
                const row = resultRow(page, sidebar, label);
                await expect(row).toHaveAttribute('aria-disabled', 'false');
                await expect(row.locator('.nuke-tools-detail').first()).toContainText('Python / Tests');
            }

            await search.fill('Run Python File');
            await expect(resultRow(page, sidebar, 'Run Python File')).toHaveAttribute('aria-disabled', 'false');
            await search.fill('Run Selection');
            await expect(resultRow(page, sidebar, 'Run Selection')).toHaveAttribute('aria-disabled', 'false');
            await search.fill('Insert Analysis');
            await expect(resultRow(page, sidebar, 'Insert Analysis')).toHaveAttribute('aria-disabled', 'false');
            await clearSidebarSearch(sidebar);

            // Invoke Run Python File and Run Selection from the sidebar while
            // focus is in the sidebar: both use the selected left file and
            // the selected Core interpreter.
            await workbench.getByRole('button', { name: 'Run Python File', exact: true }).click();
            await expect.poll(async () => await outputText(page), { timeout: 60_000 }).toContain('LEFT_TOKEN');
            await expect.poll(async () => await outputText(page), { timeout: 60_000 }).toContain(pythonPath);
            await expect.poll(async () => await outputText(page), { timeout: 60_000 }).toContain('left/app.py');
            const leftMatches = (await outputText(page)).match(/LEFT_TOKEN/g)?.length ?? 0;
            await workbench.getByRole('button', { name: 'Run Selection', exact: true }).click();
            await expect
                .poll(async () => (await outputText(page)).match(/LEFT_TOKEN/g)?.length ?? 0, { timeout: 60_000 })
                .toBeGreaterThan(leftMatches);
            await expect.poll(async () => await outputText(page), { timeout: 60_000 }).toContain(pythonPath);

            // Open the same-named split file; context and commands switch to
            // the right file and never reuse the previously selected left file.
            await openPythonFile(page, 'right/app.py');
            await expect(page.locator('.lm-TabBar-tab', { hasText: 'app.py' })).toHaveCount(2);
            const rightWorkbench = sidebar.getByRole('region', { name: 'Active workbench' });
            await expect(rightWorkbench.locator('.nuke-tools-workbench-title')).toContainText('Python');
            await rightWorkbench.getByRole('button', { name: 'Run Selection', exact: true }).click();
            await expect.poll(async () => await outputText(page), { timeout: 60_000 }).toContain('RIGHT_TOKEN');
            const afterRightSelection = await outputText(page);
            await expect.poll(async () => afterRightSelection, { timeout: 60_000 }).toContain(pythonPath);

            // Pin Run Python File from the Python tile, run it from Pinned
            // once, then confirm the pinned row disables when a notebook is
            // selected instead of executing the previous Python editor.
            await clearSidebarSearch(sidebar);
            const pythonTile = sidebar.locator('.nuke-tools-tile', { hasText: /^Python$/ }).first();
            await expect(pythonTile).toBeVisible({ timeout: 15_000 });
            await pythonTile.click();
            const pinRunFile = sidebar.getByRole('button', { name: 'Pin Run Python File', exact: true });
            await expect(pinRunFile).toBeVisible({ timeout: 15_000 });
            await pinRunFile.focus();
            await page.keyboard.press('Space');
            await expect(sidebar.getByRole('button', { name: 'Unpin Run Python File', exact: true })).toBeVisible();
            await sidebar.getByRole('button', { name: 'All tools', exact: true }).click();
            const pinnedRunFile = sidebar
                .getByRole('region', { name: 'Pinned' })
                .locator('.nuke-tools-item')
                .filter({ hasText: 'Run Python File' })
                .first();
            await expect(pinnedRunFile).toBeVisible({ timeout: 15_000 });
            const runningMatches = (await outputText(page)).match(/Running /g)?.length ?? 0;
            await pinnedRunFile.click();
            await expect
                .poll(async () => (await outputText(page)).match(/Running /g)?.length ?? 0, { timeout: 60_000 })
                .toBe(runningMatches + 1);
            await expect.poll(async () => await outputText(page), { timeout: 60_000 }).toContain('right/app.py');
            await expect.poll(async () => await outputText(page), { timeout: 60_000 }).toContain(pythonPath);

            // Dirty-file cancellation leaves disk content and output untouched.
            await openPythonFile(page, 'dirty.py');
            const dirtyPath = path.join(workspace, 'dirty.py');
            const dirtyBytes = fs.readFileSync(dirtyPath);
            const dirtyEditor = page.locator('.theia-editor:visible .monaco-editor').first();
            await dirtyEditor.click();
            await page.keyboard.press('Control+End');
            await page.keyboard.press('Enter');
            await page.keyboard.type('# dirty edit');
            await expect
                .poll(async () =>
                    page
                        .locator('.lm-TabBar-tab', { hasText: 'dirty.py' })
                        .first()
                        .evaluate((element) => element.classList.contains('theia-mod-dirty'))
                )
                .toBe(true);
            const beforeDirtyRun = await outputText(page);
            const dirtyWorkbench = sidebar.getByRole('region', { name: 'Active workbench' });
            await dirtyWorkbench.getByRole('button', { name: 'Run Python File', exact: true }).click();
            const cancelRow = page.locator('.quick-input-widget .monaco-list-row', { hasText: 'Cancel' }).first();
            await expect(cancelRow).toBeVisible({ timeout: 15_000 });
            await cancelRow.click();
            await expect(page.locator('.quick-input-widget input')).toBeHidden({ timeout: 10_000 });
            await page.waitForTimeout(300);
            expect(await outputText(page)).toBe(beforeDirtyRun);
            expect(fs.readFileSync(dirtyPath)).toEqual(dirtyBytes);

            // Selecting a notebook swaps the contextual shortcuts to Notebook,
            // disables file-dependent Python shortcuts, and keeps the target
            // notebook when Insert Analysis is invoked from the sidebar.
            await openNotebookFile(page, STUDY_NOTEBOOK);
            const notebookSearch = await clearSidebarSearch(sidebar);
            const notebookWorkbench = sidebar.getByRole('region', { name: 'Active workbench' });
            await expect(notebookWorkbench.locator('.nuke-tools-workbench-title')).toContainText('Notebook');
            await expect(notebookWorkbench.getByRole('button')).toHaveText([
                'Choose Notebook Environment',
                'Insert Analysis',
                'Toggle Notebook Outline'
            ]);
            const pinnedRunFileInNotebook = sidebar
                .getByRole('region', { name: 'Pinned' })
                .locator('.nuke-tools-item')
                .filter({ hasText: 'Run Python File' })
                .first();
            await expect(pinnedRunFileInNotebook).toHaveAttribute('aria-disabled', 'true');
            const beforeDisabledPinned = await outputText(page);
            await pinnedRunFileInNotebook.click({ force: true });
            await page.waitForTimeout(300);
            expect(await outputText(page)).toBe(beforeDisabledPinned);
            await notebookSearch.fill('Run Python File');
            const disabledRunFile = resultRow(page, sidebar, 'Run Python File');
            await expect(disabledRunFile).toHaveAttribute('aria-disabled', 'true');
            await expect(disabledRunFile).toContainText(/Open a|Select a|saved Python file/i);
            await clearSidebarSearch(sidebar);
            await notebookSearch.fill('Insert Analysis');
            await expect(resultRow(page, sidebar, 'Insert Analysis')).toHaveAttribute('aria-disabled', 'false');
            await clearSidebarSearch(sidebar);

            const studyPath = path.join(workspace, STUDY_NOTEBOOK);
            const studyBytes = fs.readFileSync(studyPath);
            const studyCells = readNotebookFile(workspace, STUDY_NOTEBOOK).cells.length;
            const preview = await startAnalysisPreview(page, sidebar);
            await expect(preview.locator('.notebook-analysis-review-artifact code')).toHaveText(CAD_FIXTURE);
            await expect(preview.getByRole('status')).toContainText(`Insert into ${STUDY_NOTEBOOK}`);
            await expect(preview.locator('.notebook-analysis-review-fact').filter({ hasText: 'Suggested environment' })).toBeVisible();
            await expect(preview.locator('.notebook-analysis-review-fact').filter({ hasText: 'Notebook interpreter' })).toHaveCount(0);
            const cancelPreview = preview.getByRole('button', { name: 'Cancel', exact: true });
            const insertPreview = preview.getByRole('button', { name: 'Insert Below Selected Cell', exact: true });
            const newPreview = preview.getByRole('button', { name: 'New Jupyter Notebook', exact: true });
            await expect(cancelPreview).toBeVisible();
            await expect(insertPreview).toBeVisible();
            await expect(newPreview).toBeVisible();
            await expect(cancelPreview).toBeFocused({ timeout: 10_000 });
            const viewport = page.viewportSize();
            expect(viewport).not.toBeNull();
            const dialogBox = await preview.boundingBox();
            expect(dialogBox).not.toBeNull();
            expect(dialogBox!.x).toBeGreaterThanOrEqual(0);
            expect(dialogBox!.y).toBeGreaterThanOrEqual(0);
            expect(dialogBox!.x + dialogBox!.width).toBeLessThanOrEqual(viewport!.width + 0.5);
            expect(dialogBox!.y + dialogBox!.height).toBeLessThanOrEqual(viewport!.height + 0.5);
            const cellSummaries = preview.locator('.notebook-analysis-review-cell > summary');
            const previewCellCount = await cellSummaries.count();
            expect(previewCellCount).toBeGreaterThan(0);
            for (let index = 0; index < previewCellCount; index += 1) {
                const details = preview.locator('.notebook-analysis-review-cell').nth(index);
                if (!(await details.getAttribute('open'))) {
                    await details.locator('summary').click();
                }
                await expect(details).toHaveJSProperty('open', true);
            }
            const previewBody = preview.locator('.nuke-dialog-body');
            const bodyMetrics = await previewBody.evaluate((element) => ({
                clientHeight: element.clientHeight,
                scrollHeight: element.scrollHeight,
                overflowY: getComputedStyle(element).overflowY
            }));
            expect(bodyMetrics.overflowY).toBe('auto');
            expect(bodyMetrics.scrollHeight).toBeGreaterThanOrEqual(bodyMetrics.clientHeight);
            for (const action of [cancelPreview, newPreview, insertPreview]) {
                const actionBox = await action.boundingBox();
                expect(actionBox).not.toBeNull();
                expect(actionBox!.x).toBeGreaterThanOrEqual(0);
                expect(actionBox!.y).toBeGreaterThanOrEqual(0);
                expect(actionBox!.x + actionBox!.width).toBeLessThanOrEqual(viewport!.width + 0.5);
                expect(actionBox!.y + actionBox!.height).toBeLessThanOrEqual(viewport!.height + 0.5);
            }
            await cancelPreview.click();
            await expect(preview).toHaveCount(0, { timeout: 15_000 });
            await expect(workbench.getByRole('button', { name: 'Insert Analysis', exact: true })).toBeFocused({ timeout: 10_000 });
            expect(fs.readFileSync(studyPath)).toEqual(studyBytes);
            expect(readNotebookFile(workspace, STUDY_NOTEBOOK).cells).toHaveLength(studyCells);

            // Replace the previewed artifact on disk while review is open and
            // explicitly attempt the stale insertion. The service must refuse
            // it with an actionable warning and leave the notebook untouched.
            const stalePreview = await startAnalysisPreview(page, sidebar);
            const artifactPath = path.join(workspace, CAD_FIXTURE);
            const originalArtifact = fs.readFileSync(artifactPath);
            fs.writeFileSync(artifactPath, Buffer.concat([originalArtifact, Buffer.from('\n', 'utf8')]));
            const staleInsert = stalePreview.getByRole('button', { name: 'Insert Below Selected Cell', exact: true });
            await expect(staleInsert).toBeVisible({ timeout: 10_000 });
            await staleInsert.click();
            await expect(stalePreview).toHaveCount(0, { timeout: 15_000 });
            const staleNotice = page
                .locator('.theia-notifications-overlay .theia-notification-list-item', { hasText: /artifact changed/i })
                .first();
            await expect(staleNotice).toBeVisible({ timeout: 15_000 });
            fs.writeFileSync(artifactPath, originalArtifact);
            expect(fs.readFileSync(studyPath)).toEqual(studyBytes);
            expect(readNotebookFile(workspace, STUDY_NOTEBOOK).cells).toHaveLength(studyCells);
            await expect(page.locator('.theia-notebook-main-container:visible .theia-notebook-cell')).toHaveCount(studyCells);
            await expect(page.locator('.lm-TabBar-tab.lm-mod-current .lm-TabBar-tabLabel', { hasText: STUDY_NOTEBOOK })).toBeVisible();

            const unexpectedPageErrors = filteredPageErrors(pageErrors);
            expect(unexpectedPageErrors, `console/page errors during discovery:\n${unexpectedPageErrors.join('\n')}`).toEqual([]);
            const serverErrors = filteredServerErrors(launcher.logs());
            expect(serverErrors, `server errors:\n${serverErrors.join('\n')}`).toEqual([]);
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
            if (launcher) {
                if (failed) {
                    try {
                        await testInfo.attach('notebook-server.log', { body: launcher.logs(), contentType: 'text/plain' });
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
                try {
                    const result = await launcher.cleanup({ preserve: failed });
                    if (result.preservedPath) {
                        console.log(`[notebook] preserved artifacts at ${result.preservedPath}`);
                    }
                } catch (cleanupError) {
                    console.warn(
                        `[notebook] cleanup failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`
                    );
                }
            }
            if (target) {
                try {
                    await target.cleanup({ preserve: failed && process.env[NUKE_KEEP_NOTEBOOK_ARTIFACTS_ENV] === '1' });
                } catch (cleanupError) {
                    console.warn(
                        `[notebook] python target cleanup failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`
                    );
                }
            }
        }
    });

    test('Python tools use the selected Core target while a notebook keeps its separate target', async ({ page }, testInfo) => {
        test.setTimeout(300_000);
        let launcher: NotebookLauncher | undefined;
        let targets: NotebookPythonTargetPair | undefined;
        let completed = false;
        let skipped = false;
        const pageErrors = collectErrors(page);

        try {
            const preflight = preflightNotebook();
            targets = await createTwoNotebookPythonTargets();
            const betaRelativeExecutable = path.relative(targets.beta.envPath, targets.beta.executable);
            let betaWorkspaceExecutable = '';
            launcher = await launchNotebook({
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                pythonTargetPath: targets.alpha.executable,
                backendCwd: 'workspace',
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    writeWorkspaceSettings(workspace, { 'files.autoSave': 'off', 'nuke.notebook.interface': 'classic' });
                    writeWorkspacePythonSettings(workspace, targets!.alpha.executable);
                    writeNotebook(workspace, TARGET_NOTEBOOK, [
                        { cellType: 'markdown', id: 'target-md', source: '# Target notebook' },
                        { cellType: 'code', id: 'target-code', source: 'print("notebook cell untouched")' }
                    ]);
                    fs.writeFileSync(
                        path.join(workspace, 'script.py'),
                        ['import sys', 'print("CORE_TARGET", sys.executable)', ''].join('\n'),
                        'utf8'
                    );
                    linkWorkspacePythonVenv(workspace, '.venv', targets!.beta.envPath);
                    betaWorkspaceExecutable = path.join(workspace, '.venv', betaRelativeExecutable);
                }
            });

            const betaTarget: NotebookPythonTarget = {
                ...describePythonTarget(betaWorkspaceExecutable),
                created: false,
                importCheckOutput: targets.beta.importCheckOutput,
                cleanup: async () => undefined
            };

            await page.goto(launcher.url);
            await waitForWorkbench(page, 120_000);
            await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });

            // Select beta for the notebook; Core remains on alpha.
            await openNotebookFile(page, TARGET_NOTEBOOK);
            await chooseNotebookTarget(page, betaTarget);
            await expect
                .poll(
                    async () =>
                        await page
                            .locator('#kernel-text')
                            .innerText()
                            .catch(() => ''),
                    { timeout: 60_000 }
                )
                .toContain('.venv');

            await openPythonFile(page, 'script.py');
            const sidebar = await ensureSidebar(page);
            const workbench = sidebar.getByRole('region', { name: 'Active workbench' });
            await expect(workbench.locator('.nuke-tools-workbench-title')).toContainText('Python');
            const search = await clearSidebarSearch(sidebar);
            await search.fill('Run Python File');
            await search.press('ArrowDown');
            await expect(resultRow(page, sidebar, 'Run Python File')).toBeFocused();
            await search.press('Enter');

            await expect.poll(async () => await outputText(page), { timeout: 60_000 }).toContain('CORE_TARGET');
            const output = await outputText(page);
            expect(output).toContain(targets.alpha.executable);
            expect(output).not.toContain(targets.beta.executable);

            await openNotebookFile(page, TARGET_NOTEBOOK);
            await expect
                .poll(
                    async () =>
                        await page
                            .locator('#kernel-text')
                            .innerText()
                            .catch(() => ''),
                    { timeout: 60_000 }
                )
                .toContain('.venv');
            await clearSidebarSearch(sidebar);
            const workbenchAfterNotebook = sidebar.getByRole('region', { name: 'Active workbench' });
            await expect(workbenchAfterNotebook.locator('.nuke-tools-workbench-title')).toContainText('Notebook');

            const unexpectedPageErrors = filteredPageErrors(pageErrors);
            expect(unexpectedPageErrors, `console/page errors during target separation:\n${unexpectedPageErrors.join('\n')}`).toEqual([]);
            const serverErrors = filteredServerErrors(launcher.logs());
            expect(serverErrors, `server errors:\n${serverErrors.join('\n')}`).toEqual([]);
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
            if (launcher) {
                if (failed) {
                    try {
                        await testInfo.attach('notebook-server.log', { body: launcher.logs(), contentType: 'text/plain' });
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
                try {
                    const result = await launcher.cleanup({ preserve: failed });
                    if (result.preservedPath) {
                        console.log(`[notebook] preserved artifacts at ${result.preservedPath}`);
                    }
                } catch (cleanupError) {
                    console.warn(
                        `[notebook] cleanup failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`
                    );
                }
            }
            if (targets) {
                try {
                    await targets.cleanup({ preserve: failed && process.env[NUKE_KEEP_NOTEBOOK_ARTIFACTS_ENV] === '1' });
                } catch (cleanupError) {
                    console.warn(
                        `[notebook] python target cleanup failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`
                    );
                }
            }
        }
    });
});
