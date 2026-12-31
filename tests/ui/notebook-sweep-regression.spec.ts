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
const DURING_RUN_WARNING =
    'The notebook changed during this run. An edit in any section stops the sweep. No results were collected or pinned for this run.';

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

function writeTwoSectionSweepNotebook(
    workspace: string,
    name: string,
    executableSource: string,
    otherSectionSource = 'other = "original"\nprint("OTHER", other)\n'
): string {
    return writeNotebook(
        workspace,
        name,
        [
            { cellType: 'markdown', id: 'sweep-heading', source: '## Sweep' },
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
            },
            { cellType: 'markdown', id: 'other-heading', source: '## Other' },
            {
                cellType: 'code',
                id: 'other-cell',
                source: otherSectionSource,
                metadata: {},
                outputs: [],
                execution_count: null
            }
        ],
        { metadata: sweepMetadata() }
    );
}

function markerDrivenExecutableSource(markers: {
    readonly started: string;
    readonly release: string;
    readonly executions: string;
}): string {
    return (
        'import pathlib, time\n' +
        `started = pathlib.Path(${JSON.stringify(markers.started)})\n` +
        `release = pathlib.Path(${JSON.stringify(markers.release)})\n` +
        `executions = pathlib.Path(${JSON.stringify(markers.executions)})\n` +
        'started.write_text(str(thickness), encoding="utf-8")\n' +
        'deadline = time.monotonic() + 120\n' +
        'while not release.exists():\n' +
        '    if time.monotonic() > deadline:\n' +
        '        raise TimeoutError("sweep release marker was not created")\n' +
        '    time.sleep(0.05)\n' +
        'with executions.open("a", encoding="utf-8") as handle:\n' +
        '    handle.write(str(thickness) + "\\n")\n' +
        'print("SWEEP EXECUTED", thickness)\n'
    );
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

async function appendThenUndoCodeCellSource(page: Page, cell: Locator): Promise<void> {
    const editor = cell.locator('.theia-notebook-cell-editor-container .monaco-editor').first();
    await expect(editor).toBeVisible({ timeout: 30_000 });
    const firstLine = editor.locator('.view-line').first();
    await expect(firstLine).toBeVisible({ timeout: 30_000 });
    const originalText = (await firstLine.innerText()).replace(/\u00a0/g, ' ').trim();
    await firstLine.click();
    await page.keyboard.press('End');
    await page.keyboard.type('#');
    await expect
        .poll(async () => (await firstLine.innerText()).replace(/\u00a0/g, ' ').trim(), { timeout: 10_000 })
        .toBe(`${originalText}#`);
    await page.keyboard.press('Control+Z');
    await expect.poll(async () => (await firstLine.innerText()).replace(/\u00a0/g, ' ').trim(), { timeout: 10_000 }).toBe(originalText);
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

        await expect(section).toContainText(DURING_RUN_WARNING, { timeout: 60_000 });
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

        await expect(section).toContainText(DURING_RUN_WARNING, { timeout: 60_000 });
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

test('editing and undoing an unrelated section cell during a real-kernel sweep stops with the notebook-scoped warning and pins nothing', async ({
    page
}, testInfo) => {
    test.setTimeout(300_000);
    let app: NotebookLauncher | undefined;
    try {
        const preflight = preflightNotebook();
        const target = await ensureNotebookPythonTarget();
        const markers = {
            started: 'sweep-unrelated-started.marker',
            release: 'sweep-unrelated-release.marker',
            executions: 'sweep-unrelated-executions.txt'
        };
        const executableSource = markerDrivenExecutableSource(markers);
        app = await launchNotebook({
            pluginsSourceDir: preflight.pluginsSourceDir,
            repoRoot: preflight.repoRoot,
            pythonTargetPath: target.executable,
            testOutputDir: testInfo.outputPath(),
            prepareWorkspace: (workspace) => {
                writeWorkbenchWorkspaceSettings(workspace, { mode: 'workbench' });
                writeTwoSectionSweepNotebook(workspace, 'sweep-unrelated-section.ipynb', executableSource);
            }
        });
        const { container, inspector, section } = await prepareSweepPage(page, app, 'sweep-unrelated-section.ipynb', 5);
        await selectKernel(page, container, target);

        await section.getByLabel('Sweep parameter').selectOption({ label: 'Thickness' });
        await section.getByLabel('Sweep values').fill('25, 30');
        await section.getByRole('button', { name: 'Run sweep' }).click();
        await confirmFirstRunIfPrompted(page);
        await expect(section).toContainText('Running sweep 1 of 2', { timeout: 20_000 });

        const startedPath = path.join(app.workspace, markers.started);
        await expect.poll(() => fs.existsSync(startedPath), { timeout: 60_000, intervals: [100, 250, 500] }).toBe(true);
        expect(fs.readFileSync(startedPath, 'utf-8').trim()).toBe('25');

        const codeCells = container.locator('.theia-notebook-cell:has(.theia-notebook-cell-editor-container)');
        await expect(codeCells).toHaveCount(3, { timeout: 30_000 });
        const otherSectionCell = codeCells.nth(2);
        await appendThenUndoCodeCellSource(page, otherSectionCell);

        fs.writeFileSync(path.join(app.workspace, markers.release), 'release\n', 'utf-8');
        const warning = section.locator('.nuke-notebook-workbench-inspector-feedback', {
            hasText: 'The notebook changed during this run.'
        });
        await expect(warning).toHaveCount(1, { timeout: 60_000 });
        await expect(warning).toHaveText(DURING_RUN_WARNING, { timeout: 30_000 });
        await expect(section).not.toContainText('Sweep complete');
        await expect(section.getByRole('button', { name: 'Stop sweep after current run' })).toHaveCount(0);
        await expect(section.locator('.nuke-notebook-workbench-parameter-sweep-results li')).toHaveCount(0);
        await expect
            .poll(async () => await page.evaluate(() => Boolean(document.activeElement?.closest('.theia-notebook-cell'))))
            .toBe(true);

        const executedValues = fs.readFileSync(path.join(app.workspace, markers.executions), 'utf-8').trim().split(/\r?\n/).filter(Boolean);
        expect(executedValues).toEqual(['25']);
        const slowCell = codeCells.nth(1);
        await expect(slowCell.locator('.nuke-notebook-workbench-execution-count')).not.toHaveAttribute(
            'aria-label',
            'Execution count not run',
            { timeout: 30_000 }
        );
        await expect(slowCell.locator('.nuke-notebook-workbench-cell-outputs')).toContainText('SWEEP EXECUTED 25', { timeout: 30_000 });

        const pinsTab = inspector.getByRole('tab', { name: /pins/i });
        await expect(pinsTab).toContainText('0');
        await pinsTab.click();
        const pinTitles = await inspector.locator('.nuke-notebook-workbench-inspector-pin-title').allInnerTexts();
        expect(pinTitles.join('\n')).not.toContain('Sweep thickness');
    } finally {
        await app?.cleanup();
    }
});

test('a two-section real-kernel sweep without edits completes normally and pins both runs', async ({ page }, testInfo) => {
    test.setTimeout(300_000);
    let app: NotebookLauncher | undefined;
    try {
        const preflight = preflightNotebook();
        const target = await ensureNotebookPythonTarget();
        const markers = {
            started: 'sweep-control-started.marker',
            release: 'sweep-control-release.marker',
            executions: 'sweep-control-executions.txt'
        };
        const executableSource = markerDrivenExecutableSource(markers);
        app = await launchNotebook({
            pluginsSourceDir: preflight.pluginsSourceDir,
            repoRoot: preflight.repoRoot,
            pythonTargetPath: target.executable,
            testOutputDir: testInfo.outputPath(),
            prepareWorkspace: (workspace) => {
                writeWorkbenchWorkspaceSettings(workspace, { mode: 'workbench' });
                writeTwoSectionSweepNotebook(workspace, 'sweep-control.ipynb', executableSource);
                fs.writeFileSync(path.join(workspace, markers.release), 'release\n', 'utf-8');
            }
        });
        const { container, inspector, section } = await prepareSweepPage(page, app, 'sweep-control.ipynb', 5);
        await selectKernel(page, container, target);

        await section.getByLabel('Sweep parameter').selectOption({ label: 'Thickness' });
        await section.getByLabel('Sweep values').fill('25, 30');
        await section.getByRole('button', { name: 'Run sweep' }).click();
        await confirmFirstRunIfPrompted(page);
        await expect(section).toContainText('Sweep complete: 2 runs', { timeout: 120_000 });
        await expect(section.locator('.nuke-notebook-workbench-parameter-sweep-results li')).toHaveCount(2);
        await expect(section).toContainText('thickness = 25');
        await expect(section).toContainText('thickness = 30');
        await expect(section).toContainText('1 pinned');

        const executedValues = fs.readFileSync(path.join(app.workspace, markers.executions), 'utf-8').trim().split(/\r?\n/).filter(Boolean);
        expect(executedValues).toEqual(['25', '30']);
        const codeCells = container.locator('.theia-notebook-cell:has(.theia-notebook-cell-editor-container)');
        const slowCell = codeCells.nth(1);
        await expect(slowCell.locator('.nuke-notebook-workbench-execution-count')).not.toHaveAttribute(
            'aria-label',
            'Execution count not run',
            { timeout: 30_000 }
        );
        await expect(slowCell.locator('.nuke-notebook-workbench-cell-outputs')).toContainText('SWEEP EXECUTED 30', { timeout: 30_000 });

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

async function ensureInspectorOpen(page: Page, container: Locator, inspector: Locator): Promise<void> {
    // Let a pending viewport ResizeObserver apply the responsive pane layout
    // before deciding whether the inspector is currently visible.
    await page.waitForTimeout(400);
    if (!(await inspector.isVisible().catch(() => false))) {
        await workbenchToolbarIn(container)
            .first()
            .getByRole('button', { name: /^inspect$/i })
            .click();
    }
    await expect(inspector).toBeVisible({ timeout: 20_000 });
}

test('repeated sweep values keep one captured cell label and distinguish runs in compare choices', async ({ page }, testInfo) => {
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
                writeSweepNotebook(workspace, 'sweep-duplicate-value.ipynb', 'print("THICKNESS", thickness)\n');
            }
        });
        const { container, inspector, section } = await prepareSweepPage(page, app, 'sweep-duplicate-value.ipynb');
        await selectKernel(page, container, target);

        await expect(section).toContainText('The parameter must be the first executable cell in its section.');
        await expect(section).toContainText(
            'Editing a cell in any section stops the sweep, even if you undo the edit. Completed pins stay available. The last applied value stays in the notebook.'
        );

        await section.getByLabel('Sweep parameter').selectOption({ label: 'Thickness' });
        await section.getByLabel('Sweep values').fill('25, 30');
        await section.getByRole('button', { name: 'Run sweep' }).click();
        await confirmFirstRunIfPrompted(page);
        await expect(section).toContainText('Sweep complete: 2 runs', { timeout: 120_000 });
        await expect(inspector.getByRole('tab', { name: /pins/i })).toContainText('2');

        await section.getByLabel('Sweep values').fill('30, 35');
        await section.getByRole('button', { name: 'Run sweep' }).click();
        await expect(inspector.getByRole('tab', { name: /pins/i })).toContainText('4', { timeout: 120_000 });
        await expect(section).toContainText('thickness = 35');

        // Retained rows become a labelled previous sweep after editing the configuration.
        await section.getByLabel('Sweep values').fill('30, 40');
        await expect(section.locator('.nuke-notebook-workbench-parameter-sweep-history')).toContainText('Previous sweep');
        const previousResults = section.getByRole('list', { name: 'Previous sweep results' });
        await expect(previousResults.locator('li')).toHaveCount(2);
        await expect(previousResults).toContainText('thickness = 30');
        await expect(previousResults).toContainText('thickness = 35');

        await inspector.getByRole('tab', { name: /pins/i }).click();
        const pinTitles = await inspector.locator('.nuke-notebook-workbench-inspector-pin-title').allInnerTexts();
        expect(pinTitles.filter((title) => title.includes('Sweep thickness = 30 cm'))).toHaveLength(2);

        const repeatedCards = inspector.locator('.nuke-notebook-workbench-inspector-pin').filter({ hasText: 'Sweep thickness = 30 cm' });
        await expect(repeatedCards).toHaveCount(2);
        const repeatedMeta = await repeatedCards.locator('.nuke-notebook-workbench-inspector-pin-meta').allInnerTexts();
        for (const meta of repeatedMeta) {
            expect(meta).toContain('Cell 3 (exec-cell)');
            expect(meta).not.toContain('Cell 2 (exec-cell)');
        }

        const baseline = inspector.getByLabel('Comparison baseline');
        const options = await baseline.locator('optgroup[label="Pinned results"] option').allInnerTexts();
        const repeatedOptions = options.filter((option) => option.includes('Sweep thickness = 30 cm'));
        expect(repeatedOptions).toHaveLength(2);
        expect(repeatedOptions[0]).not.toBe(repeatedOptions[1]);
        expect(repeatedOptions.every((option) => /Run \d+/.test(option))).toBe(true);
        expect(new Set(options).size).toBe(options.length);
    } finally {
        await app?.cleanup();
    }
});

for (const viewport of [
    { width: 1440, height: 960 },
    { width: 1024, height: 768 }
] as const) {
    test(`graceful sweep stop stays reachable from the run strip across tab switch and inspector close at ${viewport.width}x${viewport.height}`, async ({
        page
    }, testInfo) => {
        test.setTimeout(300_000);
        let app: NotebookLauncher | undefined;
        try {
            const preflight = preflightNotebook();
            const target = await ensureNotebookPythonTarget();
            const markers = {
                started: 'sweep-ux-started.marker',
                release: 'sweep-ux-release.marker',
                executions: 'sweep-ux-executions.txt'
            };
            const executableSource = markerDrivenExecutableSource(markers);
            app = await launchNotebook({
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                pythonTargetPath: target.executable,
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    writeWorkbenchWorkspaceSettings(workspace, { mode: 'workbench' });
                    writeSweepNotebook(workspace, 'sweep-ux-stop.ipynb', executableSource);
                }
            });
            const { container, inspector, section } = await prepareSweepPage(page, app, 'sweep-ux-stop.ipynb');
            await page.setViewportSize(viewport);
            await ensureInspectorOpen(page, container, inspector);
            await selectKernel(page, container, target);

            await expect(section).toContainText('The parameter must be the first executable cell in its section.');
            await expect(section).toContainText(
                'Editing a cell in any section stops the sweep, even if you undo the edit. Completed pins stay available. The last applied value stays in the notebook.'
            );

            await section.getByLabel('Sweep parameter').selectOption({ label: 'Thickness' });
            await section.getByLabel('Sweep values').fill('25, 30, 35');
            const runSweep = section.getByRole('button', { name: 'Run sweep' });
            if (viewport.width === 1024) {
                const body = inspector.locator('.nuke-notebook-workbench-inspector-body');
                await body.evaluate((element) => {
                    element.scrollTop = 0;
                });
                const panelBox = await inspector.boundingBox();
                const valuesBox = await section.getByLabel('Sweep values').boundingBox();
                const actionBox = await runSweep.boundingBox();
                expect(panelBox && valuesBox && actionBox).toBeTruthy();
                expect(valuesBox!.y).toBeGreaterThanOrEqual(panelBox!.y);
                expect(actionBox!.y).toBeGreaterThanOrEqual(panelBox!.y);
                expect(actionBox!.y + actionBox!.height).toBeLessThanOrEqual(panelBox!.y + panelBox!.height + 1);
            }

            await runSweep.click();
            await confirmFirstRunIfPrompted(page);
            const runtimeStrip = container.locator('.nuke-notebook-workbench-runtime');
            await expect(runtimeStrip).toContainText('Sweep 1 of 3 · Thickness 25 cm', { timeout: 20_000 });
            const stopAction = runtimeStrip.getByRole('button', { name: 'Stop after current run' });
            await expect(stopAction).toBeVisible();
            await expect(runtimeStrip.getByRole('button', { name: 'Interrupt' })).toBeVisible();

            const startedPath = path.join(app.workspace, markers.started);
            await expect.poll(() => fs.existsSync(startedPath), { timeout: 60_000, intervals: [100, 250, 500] }).toBe(true);
            expect(fs.readFileSync(startedPath, 'utf-8').trim()).toBe('25');

            await inspector.getByRole('tab', { name: 'Variables' }).click();
            await expect(runtimeStrip).toContainText('Sweep 1 of 3 · Thickness 25 cm');
            await expect(runtimeStrip.getByRole('button', { name: 'Stop after current run' })).toBeVisible();

            await inspector.getByRole('button', { name: 'Close inspector' }).click();
            await expect(inspector).toBeHidden({ timeout: 10_000 });
            await expect(runtimeStrip).toContainText('Sweep 1 of 3 · Thickness 25 cm');
            const visibleStop = runtimeStrip.getByRole('button', { name: 'Stop after current run' });
            await expect(visibleStop).toBeVisible();
            await visibleStop.focus();
            await page.keyboard.press('Enter');

            await expect(runtimeStrip).toContainText('Stopping after the current run…');
            await expect(runtimeStrip.getByRole('button', { name: 'Stop after current run' })).toHaveCount(0);
            await expect(
                container
                    .locator('.nuke-notebook-workbench-header .nuke-notebook-workbench-sr-only[role="status"]')
                    .filter({ hasText: 'Stopping after the current run…' })
            ).toHaveCount(1);
            await expect(runtimeStrip.getByRole('button', { name: 'Interrupt' })).toBeVisible();

            fs.writeFileSync(path.join(app.workspace, markers.release), 'release\n', 'utf-8');
            await expect(container.locator('.nuke-notebook-workbench-runtime')).toHaveCount(0, { timeout: 120_000 });
            await ensureInspectorOpen(page, container, inspector);
            await inspector.getByRole('tab', { name: 'Session' }).click();
            await expect(section).toContainText('Sweep stopped after 1 of 3 runs', { timeout: 30_000 });
            await expect(section).toContainText('thickness = 25');
            const pinsTab = inspector.getByRole('tab', { name: /pins/i });
            await expect(pinsTab).toContainText('1');
            await pinsTab.click();
            await expect(inspector.locator('.nuke-notebook-workbench-inspector-pin-title')).toHaveCount(1);
            await expect(inspector.locator('.nuke-notebook-workbench-inspector-pin-title')).toContainText('Sweep thickness = 25 cm');

            const executedValues = fs
                .readFileSync(path.join(app.workspace, markers.executions), 'utf-8')
                .trim()
                .split(/\r?\n/)
                .filter(Boolean);
            expect(executedValues).toEqual(['25']);
        } finally {
            await app?.cleanup();
        }
    });
}
