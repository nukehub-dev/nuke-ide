import { expect, test, type Locator, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { computeParameterSourceVersion } from '../../extensions/nuke-notebook/src/common/notebook-parameters';
import {
    ensureNotebookPythonTarget,
    launchNotebook,
    preflightNotebook,
    selectTargetRowIndex,
    writeNotebook,
    type NotebookCellFixtureInput,
    type NotebookLauncher,
    type NotebookPythonTarget
} from './notebook-launcher';
import {
    KERNEL_BUTTON_PATTERNS,
    confirmFirstRunIfPrompted,
    requireVisibleToolbarButton,
    visibleNotebookContainer,
    workbenchToolbarIn,
    writeWorkbenchWorkspaceSettings
} from './notebook-workbench-helpers';
import { openFileByQuickOpen, waitForWorkbench } from './helpers';

/**
 * Real-kernel regression coverage for parameter sweeps: verify edited cell
 * handles execute the requested value and failed runs do not report success or
 * pin outputs.
 *
 * Enable with NUKE_NOTEBOOK_E2E=1 and a notebook-capable Python target.
 */
test.skip(!process.env.NUKE_NOTEBOOK_E2E, 'set NUKE_NOTEBOOK_E2E=1 to run the real-kernel notebook sweep regression spec');

const PARAMETER_SOURCE = 'thickness = 20\n';

function sweepMetadata() {
    return {
        'nuke-notebook': {
            version: 1,
            parameters: {
                schemaVersion: 1,
                recipeId: 'sweep-regression',
                recipeVersion: '1',
                declarations: [
                    {
                        cellId: 'param-cell',
                        name: 'thickness',
                        label: 'Thickness',
                        unit: 'cm',
                        type: 'number',
                        sourceVersion: computeParameterSourceVersion(PARAMETER_SOURCE),
                        min: 5,
                        max: 50,
                        step: 5
                    }
                ]
            }
        }
    };
}

function writeSweepNotebook(
    workspace: string,
    name: string,
    executableSource: string,
    options: { readonly leadingCodeSource?: string } = {}
): string {
    const cells: NotebookCellFixtureInput[] = [{ cellType: 'markdown', id: 'sweep-heading', source: '## Sweep' }];
    if (options.leadingCodeSource !== undefined) {
        cells.push({
            cellType: 'code',
            id: 'leading-cell',
            source: options.leadingCodeSource,
            metadata: {},
            outputs: [],
            execution_count: null
        });
    }
    cells.push(
        {
            cellType: 'code',
            id: 'param-cell',
            source: PARAMETER_SOURCE,
            metadata: {},
            outputs: [],
            execution_count: null
        },
        {
            cellType: 'code',
            id: 'exec-cell',
            source: executableSource,
            metadata: {},
            outputs: [],
            execution_count: null
        }
    );
    return writeNotebook(workspace, name, cells, { metadata: sweepMetadata() });
}

async function selectKernel(page: Page, container: Locator, target: NotebookPythonTarget): Promise<void> {
    const toolbar = workbenchToolbarIn(container).first();
    const kernel = await requireVisibleToolbarButton(toolbar, KERNEL_BUTTON_PATTERNS, 'Select Kernel toolbar control');
    await kernel.locator.click();
    const pickerInput = page.locator('.quick-input-widget input');
    await expect(pickerInput).toBeVisible({ timeout: 15_000 });
    const deadline = Date.now() + 90_000;
    const rows = page.locator('.quick-input-widget .monaco-list-row');
    let rowIndex = -1;
    while (Date.now() < deadline) {
        const texts = await rows.allInnerTexts().catch(() => []);
        if (texts.length > 0) {
            const index = selectTargetRowIndex(texts, target);
            if (index >= 0) {
                rowIndex = index;
                break;
            }
        }
        await page.waitForTimeout(250);
    }
    expect(rowIndex, `target ${target.executable} should appear in the notebook kernel picker`).toBeGreaterThanOrEqual(0);
    const row = rows.nth(rowIndex);
    await expect.poll(async () => await row.innerText().catch(() => ''), { timeout: 60_000 }).not.toContain('Checking');
    await row.click();
    await expect(pickerInput).toBeHidden({ timeout: 10_000 });
}

async function replaceCodeCellSource(page: Page, cell: Locator, source: string): Promise<void> {
    const editor = cell.locator('.theia-notebook-cell-editor-container .monaco-editor').first();
    await expect(editor).toBeVisible({ timeout: 30_000 });
    const firstLine = editor.locator('.view-line').first();
    await expect(firstLine).toBeVisible({ timeout: 30_000 });
    await firstLine.click();
    await page.keyboard.press('Control+A');
    await page.keyboard.type(source);
}

async function editThenRestoreCodeCellSource(page: Page, cell: Locator): Promise<void> {
    const editor = cell.locator('.theia-notebook-cell-editor-container .monaco-editor').first();
    await expect(editor).toBeVisible({ timeout: 30_000 });
    const firstLine = editor.locator('.view-line').first();
    await expect(firstLine).toBeVisible({ timeout: 30_000 });
    await firstLine.click();
    await page.keyboard.press('End');
    await page.keyboard.type('#');
    await page.keyboard.press('Backspace');
}

async function prepareSweepPage(
    page: Page,
    app: { url: string },
    notebookName: string,
    expectedCellCount = 3
): Promise<{ readonly container: Locator; readonly inspector: Locator; readonly section: Locator }> {
    await page.setViewportSize({ width: 1370, height: 1050 });
    await page.goto(app.url);
    await waitForWorkbench(page, 120_000);
    await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });
    await openFileByQuickOpen(page, notebookName);
    const container = visibleNotebookContainer(page);
    await expect(container).toBeVisible({ timeout: 60_000 });
    await expect(container.locator('.nuke-notebook-workbench-toolbar')).toHaveCount(1, { timeout: 30_000 });
    await expect(container.locator('.theia-notebook-cell')).toHaveCount(expectedCellCount, { timeout: 60_000 });
    const inspector = container.locator('.nuke-notebook-workbench-inspector-pane');
    if (!(await inspector.isVisible().catch(() => false))) {
        await workbenchToolbarIn(container)
            .first()
            .getByRole('button', { name: /^inspect$/i })
            .click();
    }
    await expect(inspector).toBeVisible({ timeout: 20_000 });
    const section = inspector.locator('.nuke-notebook-workbench-parameter-section');
    await expect(section).toBeVisible({ timeout: 20_000 });
    return { container, inspector, section };
}

test('a real-kernel sweep executes each requested literal on the live section handles and pins successful outputs', async ({
    page
}, testInfo) => {
    test.setTimeout(300_000);
    let app: NotebookLauncher | undefined;
    try {
        const preflight = preflightNotebook();
        const target = await ensureNotebookPythonTarget();
        const executableSource =
            'import pathlib, time\n' +
            'time.sleep(2.5)\n' +
            'pathlib.Path("sweep-executed.txt").open("a", encoding="utf-8").write(str(thickness) + "\\n")\n' +
            'print("EXECUTED", thickness)\n';
        app = await launchNotebook({
            pluginsSourceDir: preflight.pluginsSourceDir,
            repoRoot: preflight.repoRoot,
            pythonTargetPath: target.executable,
            testOutputDir: testInfo.outputPath(),
            prepareWorkspace: (workspace) => {
                writeWorkbenchWorkspaceSettings(workspace, { mode: 'workbench' });
                writeSweepNotebook(workspace, 'sweep-success.ipynb', executableSource);
            }
        });
        const { container, inspector, section } = await prepareSweepPage(page, app, 'sweep-success.ipynb');
        await selectKernel(page, container, target);

        await section.getByLabel('Sweep parameter').selectOption({ label: 'Thickness' });
        await section.getByLabel('Sweep values').fill('25, 30');
        await section.getByRole('button', { name: 'Run sweep' }).click();
        await confirmFirstRunIfPrompted(page);
        await expect(section).toContainText('Running sweep 1 of 2', { timeout: 20_000 });

        // Switching inspector tabs must preserve running progress, configuration and Stop.
        await inspector.getByRole('tab', { name: 'Variables' }).click();
        await inspector.getByRole('tab', { name: 'Session' }).click();
        await expect(inspector.getByRole('button', { name: 'Stop sweep after current run' })).toBeVisible({ timeout: 5_000 });
        await expect(section.getByLabel('Sweep values')).toHaveValue('25, 30');

        await expect(section).toContainText('Sweep complete: 2 runs', { timeout: 120_000 });
        const executedPath = path.join(app.workspace, 'sweep-executed.txt');
        const executedValues = fs.readFileSync(executedPath, 'utf-8').trim().split(/\r?\n/);
        expect(executedValues).toEqual(['25', '30']);
        await expect(section.locator('.nuke-notebook-workbench-parameter-sweep-results li')).toHaveCount(2);
        await expect(section).toContainText('thickness = 25');
        await expect(section).toContainText('thickness = 30');
        await expect(section).toContainText('1 pinned');

        const pinsTab = inspector.getByRole('tab', { name: /pins/i });
        await expect(pinsTab).toContainText('2');
        await pinsTab.click();
        const pinTitles = await inspector.locator('.nuke-notebook-workbench-inspector-pin-title').allInnerTexts();
        const joinedPinTitles = pinTitles.join('\n');
        expect(joinedPinTitles).toContain('Sweep thickness = 25 cm');
        expect(joinedPinTitles).toContain('Sweep thickness = 30 cm');
    } finally {
        await app?.cleanup();
    }
});

test('a failed real-kernel sweep reports failure, stops, and pins no failed outputs', async ({ page }, testInfo) => {
    test.setTimeout(300_000);
    let app: NotebookLauncher | undefined;
    try {
        const preflight = preflightNotebook();
        const target = await ensureNotebookPythonTarget();
        const executableSource = 'print("about to fail", thickness)\nraise ValueError("sweep boom")\n';
        app = await launchNotebook({
            pluginsSourceDir: preflight.pluginsSourceDir,
            repoRoot: preflight.repoRoot,
            pythonTargetPath: target.executable,
            testOutputDir: testInfo.outputPath(),
            prepareWorkspace: (workspace) => {
                writeWorkbenchWorkspaceSettings(workspace, { mode: 'workbench' });
                writeSweepNotebook(workspace, 'sweep-failure.ipynb', executableSource);
            }
        });
        const { container, inspector, section } = await prepareSweepPage(page, app, 'sweep-failure.ipynb');
        await selectKernel(page, container, target);

        await section.getByLabel('Sweep parameter').selectOption({ label: 'Thickness' });
        await section.getByLabel('Sweep values').fill('25, 30');
        await section.getByRole('button', { name: 'Run sweep' }).click();
        await confirmFirstRunIfPrompted(page);

        await expect(section).toContainText('ValueError: sweep boom', { timeout: 120_000 });
        await expect(section).toContainText('No outputs were collected or pinned', { timeout: 30_000 });
        await expect(section).not.toContainText('Sweep complete');
        await expect(section.getByLabel('Sweep values')).toHaveValue('25, 30');
        await expect(section.locator('.nuke-notebook-workbench-parameter-sweep-results li')).toHaveCount(1);
        await expect(section.locator('.nuke-notebook-workbench-parameter-sweep-results')).toContainText('failed');
        await expect(section.locator('.nuke-notebook-workbench-parameter-sweep-results')).not.toContainText('pinned');
        await expect(inspector.getByRole('tab', { name: /pins/i })).toContainText('0');
        await expect(section.getByRole('button', { name: 'Stop sweep after current run' })).toHaveCount(0);
    } finally {
        await app?.cleanup();
    }
});

test('a real-kernel sweep is disabled with an explanation when an executable cell precedes the parameter', async ({ page }, testInfo) => {
    test.setTimeout(300_000);
    let app: NotebookLauncher | undefined;
    try {
        const preflight = preflightNotebook();
        const target = await ensureNotebookPythonTarget();
        app = await launchNotebook({
            pluginsSourceDir: preflight.pluginsSourceDir,
            repoRoot: preflight.repoRoot,
            pythonTargetPath: target.executable,
            testOutputDir: testInfo.outputPath(),
            prepareWorkspace: (workspace) => {
                writeWorkbenchWorkspaceSettings(workspace, { mode: 'workbench' });
                writeSweepNotebook(workspace, 'sweep-leading-cell.ipynb', 'print("EXECUTED", thickness)\n', {
                    leadingCodeSource:
                        'import pathlib\n' + 'pathlib.Path("sweep-leading-ran.txt").open("a", encoding="utf-8").write("leading\\n")\n'
                });
            }
        });
        const { container, inspector, section } = await prepareSweepPage(page, app, 'sweep-leading-cell.ipynb', 4);
        await selectKernel(page, container, target);

        await section.getByLabel('Sweep parameter').selectOption({ label: 'Thickness' });
        await section.getByLabel('Sweep values').fill('25, 30');
        const runSweep = section.getByRole('button', { name: 'Run sweep' });
        await expect(runSweep).toHaveAttribute('aria-disabled', 'true');
        await expect(section).toContainText('Sweep requires thickness to be the first executable cell in its section');
        await runSweep.click({ force: true });
        await page.waitForTimeout(1_000);
        await expect(section).not.toContainText('Running sweep');
        await expect(section).not.toContainText('Sweep complete');
        await expect(section.locator('.nuke-notebook-workbench-parameter-sweep-results li')).toHaveCount(0);
        const pinsTab = inspector.getByRole('tab', { name: /pins/i });
        await expect(pinsTab).toContainText('0');
        await pinsTab.click();
        await expect(inspector.locator('.nuke-notebook-workbench-inspector-pin-title')).toHaveCount(0);
        expect(fs.existsSync(path.join(app.workspace, 'sweep-leading-ran.txt'))).toBe(false);
    } finally {
        await app?.cleanup();
    }
});

test('editing a section cell during a real-kernel sweep stops it with a warning and pins no stale outputs', async ({ page }, testInfo) => {
    test.setTimeout(300_000);
    let app: NotebookLauncher | undefined;
    try {
        const preflight = preflightNotebook();
        const target = await ensureNotebookPythonTarget();
        const executableSource =
            'import pathlib, time\n' +
            'time.sleep(6)\n' +
            'pathlib.Path("sweep-integrity-executed.txt").open("a", encoding="utf-8").write(str(thickness) + "\\n")\n' +
            'print("EXECUTED", thickness)\n';
        app = await launchNotebook({
            pluginsSourceDir: preflight.pluginsSourceDir,
            repoRoot: preflight.repoRoot,
            pythonTargetPath: target.executable,
            testOutputDir: testInfo.outputPath(),
            prepareWorkspace: (workspace) => {
                writeWorkbenchWorkspaceSettings(workspace, { mode: 'workbench' });
                writeSweepNotebook(workspace, 'sweep-integrity.ipynb', executableSource);
            }
        });
        const { container, inspector, section } = await prepareSweepPage(page, app, 'sweep-integrity.ipynb');
        await selectKernel(page, container, target);

        await section.getByLabel('Sweep parameter').selectOption({ label: 'Thickness' });
        await section.getByLabel('Sweep values').fill('25, 30');
        await section.getByRole('button', { name: 'Run sweep' }).click();
        await confirmFirstRunIfPrompted(page);
        await expect(section).toContainText('Running sweep 1 of 2', { timeout: 20_000 });

        const codeCells = container.locator('.theia-notebook-cell:has(.theia-notebook-cell-editor-container)');
        await expect(codeCells).toHaveCount(2, { timeout: 30_000 });
        await replaceCodeCellSource(page, codeCells.nth(1), 'print("EDITED DURING SWEEP", thickness)');

        await expect(section).toContainText('The sweep section changed during execution', { timeout: 60_000 });
        await expect(section).toContainText('outputs were not collected or pinned');
        await expect(section).not.toContainText('Sweep complete');
        await expect(section.getByRole('button', { name: 'Stop sweep after current run' })).toHaveCount(0);
        await expect(section.locator('.nuke-notebook-workbench-parameter-sweep-results li')).toHaveCount(0);
        const pinsTab = inspector.getByRole('tab', { name: /pins/i });
        await expect(pinsTab).toContainText('0');
        await pinsTab.click();
        const pinTitles = await inspector.locator('.nuke-notebook-workbench-inspector-pin-title').allInnerTexts();
        expect(pinTitles.join('\n')).not.toContain('Sweep thickness');
        expect(pinTitles.join('\n')).not.toContain('[Nuke Notebook]');
        await expect(inspector).not.toContainText('This result was produced');
        const executedPath = path.join(app.workspace, 'sweep-integrity-executed.txt');
        if (fs.existsSync(executedPath)) {
            const executedValues = fs.readFileSync(executedPath, 'utf-8').trim().split(/\r?\n/).filter(Boolean);
            expect(executedValues).not.toContain('30');
        }
    } finally {
        await app?.cleanup();
    }
});

test('editing and restoring a section cell source during a real-kernel sweep still stops it with a warning and pins no outputs', async ({
    page
}, testInfo) => {
    test.setTimeout(300_000);
    let app: NotebookLauncher | undefined;
    try {
        const preflight = preflightNotebook();
        const target = await ensureNotebookPythonTarget();
        const executableSource =
            'import pathlib, time\n' +
            'time.sleep(6)\n' +
            'pathlib.Path("sweep-restore-executed.txt").open("a", encoding="utf-8").write(str(thickness) + "\\n")\n' +
            'print("EXECUTED", thickness)\n';
        app = await launchNotebook({
            pluginsSourceDir: preflight.pluginsSourceDir,
            repoRoot: preflight.repoRoot,
            pythonTargetPath: target.executable,
            testOutputDir: testInfo.outputPath(),
            prepareWorkspace: (workspace) => {
                writeWorkbenchWorkspaceSettings(workspace, { mode: 'workbench' });
                writeSweepNotebook(workspace, 'sweep-restore.ipynb', executableSource);
            }
        });
        const { container, inspector, section } = await prepareSweepPage(page, app, 'sweep-restore.ipynb');
        await selectKernel(page, container, target);

        const codeCells = container.locator('.theia-notebook-cell:has(.theia-notebook-cell-editor-container)');
        await expect(codeCells).toHaveCount(2, { timeout: 30_000 });
        const calcCell = codeCells.nth(1);
        const calcFirstLine = calcCell
            .locator('.theia-notebook-cell-editor-container .monaco-editor')
            .first()
            .locator('.view-line')
            .first();
        await expect(calcFirstLine).toBeVisible({ timeout: 30_000 });

        await section.getByLabel('Sweep parameter').selectOption({ label: 'Thickness' });
        await section.getByLabel('Sweep values').fill('25, 30');
        await section.getByRole('button', { name: 'Run sweep' }).click();
        await confirmFirstRunIfPrompted(page);
        await expect(section).toContainText('Running sweep 1 of 2', { timeout: 20_000 });

        await editThenRestoreCodeCellSource(page, calcCell);
        await page.waitForTimeout(250);

        await expect(section).toContainText('The sweep section changed during execution', { timeout: 60_000 });
        await expect(section).toContainText('outputs were not collected or pinned');
        await expect(section).not.toContainText('Sweep complete');
        await expect(section.getByRole('button', { name: 'Stop sweep after current run' })).toHaveCount(0);
        await expect(section.locator('.nuke-notebook-workbench-parameter-sweep-results li')).toHaveCount(0);
        const pinsTab = inspector.getByRole('tab', { name: /pins/i });
        await expect(pinsTab).toContainText('0');
        await pinsTab.click();
        const pinTitles = await inspector.locator('.nuke-notebook-workbench-inspector-pin-title').allInnerTexts();
        expect(pinTitles.join('\n')).not.toContain('Sweep thickness');
        expect(pinTitles.join('\n')).not.toContain('[Nuke Notebook]');
        await expect(inspector).not.toContainText('This result was produced');
        const executedPath = path.join(app.workspace, 'sweep-restore-executed.txt');
        if (fs.existsSync(executedPath)) {
            const executedValues = fs.readFileSync(executedPath, 'utf-8').trim().split(/\r?\n/).filter(Boolean);
            expect(executedValues).not.toContain('30');
        }
    } finally {
        await app?.cleanup();
    }
});
