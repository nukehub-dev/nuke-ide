import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import {
    NotebookHarnessPrerequisiteError,
    filterPageErrors,
    launchNotebook,
    preflightNotebook,
    scanNotebookServerErrors,
    writeNotebook,
    writeWorkspaceSettings,
    type NotebookLauncher
} from './notebook-launcher';
import { collectErrors, dismissNotifications, openFileByQuickOpen, runCommand, waitForWorkbench } from './helpers';

/**
 * Real-browser routing regressions for Notebook Results:
 * selected-main notebook resolution from Tools/Results/terminal focus,
 * stale selection refusal, same-named split instances, non-notebook refusals,
 * frozen pin comparison after source close, and Escape focus recovery.
 *
 * Enable with NUKE_NOTEBOOK_E2E=1; needs a built browser bundle and plugins.
 * No Python target is required because all checked outputs are saved.
 */

test.skip(
    !process.env.NUKE_NOTEBOOK_E2E,
    'set NUKE_NOTEBOOK_E2E=1 to run the notebook Results routing browser E2E (also needs a built browser bundle and downloaded plugins)'
);

const STUDY_FIXTURE = 'tests/ui/fixtures/parameterized-shielding-study.ipynb';
const STUDY_TEXT = 'At 20 cm: Concrete 4.979%, Steel 0.010%';

type RoutingMode = 'workbench' | 'classic';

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

function copyStudyWithText(repoRoot: string, workspace: string, relativePath: string, outputText?: string): string {
    const destination = path.join(workspace, relativePath);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    const fixture = JSON.parse(fs.readFileSync(path.join(repoRoot, STUDY_FIXTURE), 'utf8'));
    if (outputText !== undefined) {
        for (const cell of fixture.cells ?? []) {
            for (const output of cell.outputs ?? []) {
                if (output.output_type === 'stream') {
                    output.text = [outputText + '\n'];
                }
            }
        }
    }
    fs.writeFileSync(destination, JSON.stringify(fixture, null, 2) + '\n', 'utf8');
    return destination;
}

function plotlyChartOutput(title: string, y: number[]): Record<string, unknown> {
    return {
        output_type: 'display_data',
        metadata: {},
        data: {
            'text/plain': [`At 20 cm: ${title}`],
            'application/vnd.plotly.v1+json': {
                data: [{ name: 'Concrete', type: 'scatter', mode: 'lines', x: [0, 10, 20], y }],
                layout: {
                    title: { text: title },
                    xaxis: { title: { text: 'Thickness [cm]' } },
                    yaxis: { title: { text: 'Transmission [%]' } }
                }
            }
        }
    };
}

function writePairNotebook(workspace: string): string {
    return writeNotebook(
        workspace,
        'pair.ipynb',
        [
            {
                cellType: 'code',
                id: 'baseline-chart',
                source: 'display(baseline)',
                execution_count: 1,
                outputs: [plotlyChartOutput('Baseline scan', [100, 50, 25])]
            },
            {
                cellType: 'code',
                id: 'latest-chart',
                source: 'display(latest)',
                execution_count: 2,
                outputs: [plotlyChartOutput('Latest scan', [100, 45, 20])]
            }
        ],
        {
            metadata: {
                kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' },
                language_info: { name: 'python', version: '3' }
            }
        }
    );
}

async function activeInsideNotebook(page: Page): Promise<boolean> {
    return page.evaluate(() => {
        const active = document.activeElement;
        if (!active) {
            return false;
        }
        if (active.closest('.theia-notebook-main-container')) {
            return true;
        }
        return Array.from(document.querySelectorAll('.theia-notebook-main-container')).some((element) => element.contains(active));
    });
}

async function invokePaletteCommand(page: Page, label: string): Promise<void> {
    // Direct shortcut: never click the shell first, so the invoker/focus route is preserved.
    await page.keyboard.press('Control+Shift+P');
    const input = page.locator('.quick-input-widget input');
    await expect(input).toBeVisible({ timeout: 15_000 });
    await input.fill(`>${label}`);
    const row = page.locator('.quick-input-widget .monaco-list-row:visible', { hasText: label }).first();
    await expect(row).toBeVisible({ timeout: 15_000 });
    await row.click();
}

async function visibleQuickRows(page: Page): Promise<Locator> {
    return page.locator('.quick-input-widget .monaco-list-row:visible');
}

async function pickQuickRow(page: Page, text: string | RegExp, expectClose = true): Promise<void> {
    const input = page.locator('.quick-input-widget input');
    const rows = page.locator('.quick-input-widget .monaco-list-row:visible');
    const row = rows.filter({ hasText: text }).first();
    await expect(row).toBeVisible({ timeout: 20_000 });
    if (typeof text === 'string') {
        await input.fill(text);
        await expect(rows).toHaveCount(1, { timeout: 10_000 });
        await expect(row).toBeVisible({ timeout: 10_000 });
        await row.click();
    } else {
        await row.click();
    }
    if (expectClose) {
        await expect(input).toBeHidden({ timeout: 15_000 });
    }
}

async function cancelQuickPicker(page: Page): Promise<void> {
    await expect(page.locator('.quick-input-widget input')).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press('Escape');
    await expect(page.locator('.quick-input-widget input')).toBeHidden({ timeout: 15_000 });
}

async function ensureResultsDock(page: Page): Promise<Locator> {
    const dock = page.locator('.nuke-notebook-results-widget');
    if (!(await dock.isVisible().catch(() => false))) {
        await runCommand(page, 'Toggle Notebook Results');
    }
    await expect(dock).toBeVisible({ timeout: 20_000 });
    return dock;
}

async function pinFromPicker(page: Page, rowText: string | RegExp): Promise<void> {
    await invokePaletteCommand(page, 'Notebook: Pin Output');
    const rows = await visibleQuickRows(page);
    await expect(rows.first()).toBeVisible({ timeout: 20_000 });
    await pickQuickRow(page, rowText);
    await expect(page.locator('.theia-notifications-overlay')).toContainText('Pins live in memory', { timeout: 20_000 });
    await dismissNotifications(page);
}

async function pinnedRows(dock: Locator): Promise<Locator> {
    await dock.getByRole('tab', { name: /Pinned/ }).click();
    return dock.getByRole('group', { name: 'Pinned results' }).getByRole('button');
}

async function showLastPinnedArticle(dock: Locator): Promise<string> {
    const rows = await pinnedRows(dock);
    await expect(rows.last()).toBeVisible({ timeout: 15_000 });
    await rows.last().click();
    const article = dock.locator('article.nuke-notebook-pin-detail').last();
    await expect(article).toBeVisible({ timeout: 15_000 });
    return (await article.innerText()).replace(/\s+/g, ' ').trim();
}

async function openNotebook(page: Page, relativePath: string): Promise<Locator> {
    const base = path.basename(relativePath);
    const directory = path.dirname(relativePath);
    if (directory === '.') {
        await openFileByQuickOpen(page, base);
    } else {
        await page.locator('#theia-app-shell').click({ position: { x: 10, y: 10 } });
        await page.keyboard.press('Control+P');
        const input = page.locator('.quick-input-widget input');
        await expect(input).toBeVisible({ timeout: 15_000 });
        await input.fill(base);
        const rows = page.locator('.quick-input-widget .monaco-list-row');
        await expect(rows.first()).toBeVisible({ timeout: 120_000 });
        const row = rows.filter({ hasText: directory }).first();
        await expect(row).toBeVisible({ timeout: 30_000 });
        await row.click();
        await expect(input).toBeHidden({ timeout: 15_000 });
    }
    const container = page.locator('.theia-notebook-main-container:visible').first();
    await expect(container).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('.lm-TabBar-tabLabel', { hasText: base }).first()).toBeVisible({ timeout: 30_000 });
    return container;
}

async function focusNotebookEditor(page: Page, container: Locator): Promise<void> {
    const cell = container.locator('.theia-notebook-cell').first();
    await expect(cell).toBeVisible({ timeout: 30_000 });
    await cell.scrollIntoViewIfNeeded();
    await cell.click();
    await expect.poll(() => activeInsideNotebook(page)).toBe(true);
}

async function closeOpenNotebookTabs(page: Page): Promise<void> {
    for (let attempt = 0; attempt < 20; attempt += 1) {
        const tab = page
            .locator('.lm-TabBar-tab', { hasText: /study\.ipynb|choices\.ipynb|pair\.ipynb/ })
            .filter({ has: page.locator('.lm-TabBar-tabCloseIcon') })
            .first();
        if ((await tab.count()) === 0) {
            break;
        }
        await tab.locator('.lm-TabBar-tabCloseIcon').click();
        await page.waitForTimeout(150);
    }
    await expect(page.locator('.theia-notebook-main-container:visible')).toHaveCount(0, { timeout: 30_000 });
}

async function runResultsRoutingScenario(page: Page, app: NotebookLauncher, mode: RoutingMode, repoRoot: string): Promise<void> {
    const originalFiles = new Map<string, Buffer>();
    const remember = (filePath: string) => originalFiles.set(filePath, fs.readFileSync(filePath));

    remember(path.join(app.workspace, 'study.ipynb'));
    remember(path.join(app.workspace, 'left', 'choices.ipynb'));
    remember(path.join(app.workspace, 'right', 'choices.ipynb'));
    remember(path.join(app.workspace, 'pair.ipynb'));
    remember(path.join(app.workspace, 'script.py'));

    await page.setViewportSize({ width: 1370, height: 950 });
    await page.goto(app.url);
    await waitForWorkbench(page, 120_000);
    await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });
    await page.waitForTimeout(1200);

    // 1. Open the saved shielding study and verify the expected interface mode.
    const studyContainer = await openNotebook(page, 'study.ipynb');
    if (mode === 'workbench') {
        await expect(page.locator('.nuke-notebook-workbench-toolbar:visible').first()).toBeVisible({ timeout: 30_000 });
    } else {
        await expect(page.locator('.nuke-notebook-workbench-toolbar')).toHaveCount(0);
    }

    // 2. Editor focus: palette cancellation restores the invoker; a real pin freezes verified values.
    await focusNotebookEditor(page, studyContainer);
    await invokePaletteCommand(page, 'Notebook: Pin Output');
    await expect(page.locator('.quick-input-widget .monaco-list-row:visible', { hasText: 'Cell 5 · Text' }).first()).toBeVisible({
        timeout: 20_000
    });
    await cancelQuickPicker(page);
    await expect.poll(() => activeInsideNotebook(page)).toBe(true);

    await focusNotebookEditor(page, studyContainer);
    await pinFromPicker(page, 'Cell 5 · Text');
    let dock = await ensureResultsDock(page);
    let articleText = await showLastPinnedArticle(dock);
    expect(articleText).toContain('Frozen snapshot');
    expect(articleText).toContain('Concrete 4.979%, Steel 0.010%');

    // 3. Tools focus: palette route uses the selected main notebook and Escape restores sidebar focus.
    await runCommand(page, 'Nuke: Focus Tools Sidebar');
    const sidebar = page.locator('#nuke-tools-sidebar');
    await expect(sidebar).toBeVisible({ timeout: 20_000 });
    const search = sidebar.getByRole('searchbox', { name: 'Search Nuke tools' });
    await search.click();
    await invokePaletteCommand(page, 'Notebook: Pin Output');
    await expect(page.locator('.quick-input-widget .monaco-list-row:visible', { hasText: 'Cell 5 · Text' }).first()).toBeVisible({
        timeout: 20_000
    });
    await cancelQuickPicker(page);
    await expect(search).toBeFocused();
    await expect(studyContainer).toBeVisible();

    await search.click();
    await pinFromPicker(page, 'Cell 5 · Text');
    dock = await ensureResultsDock(page);
    let rows = await pinnedRows(dock);
    await expect(rows).toHaveCount(2, { timeout: 15_000 });

    // 4. Results focus: a palette pin from the dock uses the selected main notebook too.
    await dock.getByRole('tab', { name: /Live output/ }).click();
    const liveRow = dock.getByRole('group', { name: 'Notebook cell outputs' }).getByRole('button').first();
    await expect(liveRow).toBeVisible({ timeout: 20_000 });
    await liveRow.focus();
    await pinFromPicker(page, 'Cell 5 · Text');
    rows = await pinnedRows(dock);
    await expect(rows).toHaveCount(3, { timeout: 15_000 });

    // 5. Same-named notebooks in different folders use their actual instances.
    await openNotebook(page, 'left/choices.ipynb');
    await openNotebook(page, 'right/choices.ipynb');
    await expect(page.locator('.lm-TabBar-tabLabel', { hasText: 'choices.ipynb' })).toHaveCount(2);
    const choicesTabs = page.locator('.lm-TabBar-tab', { hasText: 'choices.ipynb' });

    await choicesTabs.nth(0).click();
    const leftContainer = page.locator('.theia-notebook-main-container:visible').first();
    await expect(leftContainer).toBeVisible({ timeout: 30_000 });
    await focusNotebookEditor(page, leftContainer);
    await invokePaletteCommand(page, 'Notebook: Pin Output');
    const leftPicker = page.locator('.quick-input-widget .monaco-list-row:visible', { hasText: 'Cell 5 · Text' }).first();
    await expect(leftPicker).toBeVisible({ timeout: 20_000 });
    await expect(leftPicker).toContainText('LEFT_ONLY');
    await pickQuickRow(page, 'Cell 5 · Text');
    await expect(page.locator('.theia-notifications-overlay')).toContainText('Pins live in memory', { timeout: 20_000 });
    await dismissNotifications(page);
    articleText = await showLastPinnedArticle(dock);
    await expect(dock.locator('.nuke-notebook-results-context-value')).toHaveText('left/choices.ipynb');
    expect(articleText).toContain('LEFT_ONLY');
    expect(articleText).not.toContain('RIGHT_ONLY');

    await choicesTabs.nth(1).click();
    const rightContainer = page.locator('.theia-notebook-main-container:visible').first();
    await expect(rightContainer).toBeVisible({ timeout: 30_000 });
    await focusNotebookEditor(page, rightContainer);
    await invokePaletteCommand(page, 'Notebook: Pin Output');
    const rightPicker = page.locator('.quick-input-widget .monaco-list-row:visible', { hasText: 'Cell 5 · Text' }).first();
    await expect(rightPicker).toBeVisible({ timeout: 20_000 });
    await expect(rightPicker).toContainText('RIGHT_ONLY');
    await pickQuickRow(page, 'Cell 5 · Text');
    await expect(page.locator('.theia-notifications-overlay')).toContainText('Pins live in memory', { timeout: 20_000 });
    await dismissNotifications(page);
    articleText = await showLastPinnedArticle(dock);
    expect(articleText).toContain('RIGHT_ONLY');
    expect(articleText).not.toContain('LEFT_ONLY');

    // Two views of one live model: split the active notebook and verify focus/cancel in the selected view.
    await focusNotebookEditor(page, rightContainer);
    await page.getByRole('button', { name: 'Split Editor Right' }).first().click();
    await expect(page.locator('.theia-notebook-main-container:visible')).toHaveCount(2, { timeout: 20_000 });
    const splitContainers = page.locator('.theia-notebook-main-container:visible');
    const lastSplit = splitContainers.last();
    await focusNotebookEditor(page, lastSplit);
    await invokePaletteCommand(page, 'Notebook: Pin Output');
    const splitPicker = page.locator('.quick-input-widget .monaco-list-row:visible', { hasText: 'Cell 5 · Text' }).first();
    await expect(splitPicker).toBeVisible({ timeout: 20_000 });
    await expect(splitPicker).toContainText('RIGHT_ONLY');
    await cancelQuickPicker(page);
    await expect.poll(() => activeInsideNotebook(page)).toBe(true);
    await closeOpenNotebookTabs(page);

    // 6. Pin two compatible chart outputs before closing the source notebook.
    const pairContainer = await openNotebook(page, 'pair.ipynb');
    await focusNotebookEditor(page, pairContainer);
    await pinFromPicker(page, 'Baseline scan · Chart');
    await dismissNotifications(page);
    await pinFromPicker(page, 'Latest scan · Chart');
    await dismissNotifications(page);
    const pairPinCount = await (await pinnedRows(dock)).count();
    expect(pairPinCount).toBeGreaterThanOrEqual(2);

    // Close all source notebooks; frozen pins remain usable and become detached sources.
    await closeOpenNotebookTabs(page);
    rows = await pinnedRows(dock);
    await expect(rows.first()).toBeVisible({ timeout: 15_000 });
    const pinnedListText = await dock.getByRole('group', { name: 'Pinned results' }).innerText();
    expect(pinnedListText).toContain('Detached');
    await rows.last().click();
    await expect(dock.locator('.nuke-notebook-results-context-value')).toHaveText('pair.ipynb');

    // 7. Selected main Python and Welcome refuse live actions and never use the most recent notebook.
    await openFileByQuickOpen(page, 'script.py');
    await expect(page.locator('.theia-editor:visible .monaco-editor').first()).toBeVisible({ timeout: 60_000 });
    await page.locator('.theia-editor:visible .monaco-editor').first().locator('.view-line').first().click();
    await invokePaletteCommand(page, 'Notebook: Pin Output');
    await expect(page.locator('.theia-notifications-overlay')).toContainText('Open a notebook in the main area to pin an output.', {
        timeout: 20_000
    });
    await expect(page.locator('.quick-input-widget .monaco-list-row:visible', { hasText: 'Cell 5 · Text' })).toHaveCount(0);
    await dismissNotifications(page);

    await runCommand(page, 'Welcome');
    const welcome = page.locator('.gs-container');
    await expect(welcome).toBeVisible({ timeout: 30_000 });
    await welcome.click({ position: { x: 20, y: 20 } });
    await invokePaletteCommand(page, 'Notebook: Pin Output');
    await expect(page.locator('.theia-notifications-overlay')).toContainText('Open a notebook in the main area to pin an output.', {
        timeout: 20_000
    });
    await expect(page.locator('.quick-input-widget .monaco-list-row:visible', { hasText: 'Cell 5 · Text' })).toHaveCount(0);
    await dismissNotifications(page);

    // 8. Explicit frozen pin-to-pin comparison remains available with a non-notebook selected.
    await invokePaletteCommand(page, 'Notebook: Compare Outputs');
    const baselineRows = await visibleQuickRows(page);
    await expect(baselineRows.filter({ hasText: 'Pinned' }).first()).toBeVisible({ timeout: 20_000 });
    await expect(baselineRows.filter({ hasText: 'Cell 5 · Text' })).toHaveCount(0);
    await pickQuickRow(page, 'Baseline scan · Pinned', false);
    await expect(page.locator('.quick-input-widget input')).toHaveAttribute('placeholder', 'Choose the latest pin or current output', {
        timeout: 20_000
    });
    await pickQuickRow(page, 'Latest scan · Pinned');
    await expect(page.locator('.theia-notifications-overlay')).toContainText('Comparison ready in Notebook Results', { timeout: 20_000 });
    dock = await ensureResultsDock(page);
    await expect(dock.getByRole('tab', { name: /Compare/ })).toHaveAttribute('aria-selected', 'true');
    await expect(dock.locator('.nuke-notebook-comparison')).toBeVisible({ timeout: 20_000 });
    await expect(dock.locator('.nuke-notebook-comparison')).toContainText(/Overlay|Signed difference/);
    await expect(dock.locator('.nuke-notebook-incompatible')).toHaveCount(0);
    await dismissNotifications(page);

    // Unpin picker remains available independent of the selected main editor; cancel is side-effect free.
    await invokePaletteCommand(page, 'Notebook: Unpin Output');
    const unpinRows = await visibleQuickRows(page);
    await expect(unpinRows.filter({ hasText: 'Pinned' }).first()).toBeVisible({ timeout: 20_000 });
    await cancelQuickPicker(page);
    const finalPinnedRows = await pinnedRows(dock);
    await expect(finalPinnedRows).toHaveCount(pairPinCount, { timeout: 15_000 });

    // 9. No notebook bytes changed and no unexpected execution occurred.
    for (const [filePath, original] of originalFiles.entries()) {
        expect(fs.readFileSync(filePath).equals(original), `${path.relative(app.workspace, filePath)} must stay byte-identical`).toBe(true);
    }
    expect(await page.locator('.theia-notebook-cell.running').count()).toBe(0);
}

async function runModeTest(page: Page, testInfo: TestInfo, mode: RoutingMode): Promise<void> {
    test.setTimeout(300_000);
    let launcher: NotebookLauncher | undefined;
    let completed = false;
    let skipped = false;
    const pageErrors = collectErrors(page);

    try {
        const preflight = preflightNotebook();
        const repoRoot = preflight.repoRoot;
        launcher = await launchNotebook({
            pluginsSourceDir: preflight.pluginsSourceDir,
            repoRoot,
            testOutputDir: testInfo.outputPath(),
            prepareWorkspace: (workspace) => {
                writeWorkspaceSettings(workspace, {
                    'files.autoSave': 'off',
                    ...(mode === 'classic' ? { 'nuke.notebook.interface': 'classic' } : {})
                });
                copyStudyWithText(repoRoot, workspace, 'study.ipynb');
                copyStudyWithText(repoRoot, workspace, 'left/choices.ipynb', 'LEFT_ONLY ' + STUDY_TEXT);
                copyStudyWithText(repoRoot, workspace, 'right/choices.ipynb', 'RIGHT_ONLY ' + STUDY_TEXT);
                writePairNotebook(workspace);
                fs.writeFileSync(path.join(workspace, 'script.py'), 'print("PYTHON_ONLY")\n', 'utf8');
            }
        });

        await runResultsRoutingScenario(page, launcher, mode, repoRoot);

        const errors = filteredPageErrors(pageErrors);
        expect(errors, `console/page errors:\n${errors.join('\n')}`).toEqual([]);
        const serverErrors = filteredServerErrors(launcher.logs());
        expect(serverErrors, `notebook server errors:\n${serverErrors.join('\n')}`).toEqual([]);
        completed = true;
    } catch (error) {
        if (error instanceof NotebookHarnessPrerequisiteError) {
            skipped = true;
            test.skip(true, error.message);
            return;
        }
        if (launcher) {
            await testInfo.attach('notebook-server.log', { body: launcher.logs(), contentType: 'text/plain' }).catch(() => undefined);
        }
        throw error;
    } finally {
        if (launcher) {
            const result = await launcher.cleanup({ preserve: !completed && !skipped });
            if (result.preservedPath) {
                await testInfo
                    .attach('notebook-artifacts', { body: result.preservedPath, contentType: 'text/plain' })
                    .catch(() => undefined);
            }
        }
    }
}

test.describe('Notebook Results selected-main routing', () => {
    test('routes Workbench Tools/Results commands, refuses stale or non-notebook selection and keeps frozen pins', async ({
        page
    }, testInfo) => {
        await runModeTest(page, testInfo, 'workbench');
    });

    test('routes Classic Tools/Results commands, refuses stale or non-notebook selection and keeps frozen pins', async ({
        page
    }, testInfo) => {
        await runModeTest(page, testInfo, 'classic');
    });
});
