import { spawnSync } from 'child_process';
import { expect, test, type Locator, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { collectErrors, openFileByQuickOpen, waitForWorkbench } from './helpers';
import {
    NotebookHarnessPrerequisiteError,
    assertPlugins,
    ensureNotebookPythonTarget,
    filterPageErrors,
    launchNotebook,
    notebookOutputText,
    preflightNotebook,
    readNotebookFile,
    scanNotebookServerErrors,
    selectTargetRowIndex,
    writeWorkspaceSettings,
    type NotebookDocument,
    type NotebookLauncher,
    type NotebookPythonTarget
} from './notebook-launcher';

/**
 * Opt-in real-browser evidence for the scientific handoff workflow:
 * completed OpenMC statepoint -> Analyze in Notebook -> New Jupyter Notebook
 * -> editable cells -> saved standard `.ipynb` -> verified Open in Visualizer.
 *
 * The workspace is disposable and receives a committed real OpenMC eigenvalue
 * statepoint (no tallies) from the repository fixtures. The selected Python
 * target must provide the notebook runtime (`jupyter_client`, `ipykernel`,
 * `nbformat`) plus `openmc`, `h5py` and `numpy` so the notebook cells and the
 * OpenMC statepoint viewer backend both execute against real data. The test
 * compares notebook output against an independent direct HDF5 read and runs
 * the saved code cells outside NukeIDE.
 *
 * Enable with `NUKE_NOTEBOOK_E2E=1`; see `tests/ui/NOTEBOOK_E2E.md`.
 */

test.skip(
    !process.env.NUKE_NOTEBOOK_E2E,
    'set NUKE_NOTEBOOK_E2E=1 to run the scientific notebook workflow E2E (also needs a built browser bundle, downloaded plugins, and a Python target with openmc/h5py/numpy plus notebook runtime packages)'
);

const FIXTURE_RELATIVE_PATH = path.join('tests', 'ui', 'fixtures', 'entropy', 'statepoint.6.h5');
const ARTIFACT_RELATIVE_PATH = 'results/statepoint.6.h5';
const ANALYSIS_NOTEBOOK = 'statepoint-analysis.ipynb';
const EDITED_LINE = 'print("edited in scientific workflow")';
const REQUIRED_PLUGINS = ['vscode.ipynb', 'vscode.python', 'vscode.builtin-notebook-renderers'];

interface StatepointExpectation {
    readonly runMode: string;
    readonly batches: number;
    readonly inactiveBatches: number;
    readonly particles: number;
    readonly generationsPerBatch: number;
    readonly kMean: number;
    readonly kStd: number;
    readonly talliesPresent: number;
    readonly openmc: string;
}

interface StandaloneRun {
    readonly status: number | null;
    readonly stdout: string;
    readonly stderr: string;
}

test.describe('scientific notebook workflow', () => {
    test('analyzes a completed OpenMC statepoint, runs/saves a notebook, and reopens it in Visualizer', async ({ page }, testInfo) => {
        test.setTimeout(600_000);
        let launcher: NotebookLauncher | undefined;
        let target: NotebookPythonTarget | undefined;
        let completed = false;
        let skipped = false;
        const pageErrors = collectErrors(page);

        try {
            const preflight = preflightNotebook();
            const fixturePath = path.resolve(preflight.repoRoot, FIXTURE_RELATIVE_PATH);
            if (!fs.existsSync(fixturePath)) {
                throw new Error(`Committed real OpenMC statepoint fixture is missing: ${fixturePath}`);
            }
            target = await ensureNotebookPythonTarget();
            const expectation = probeOpenMCNotebookTarget(target.executable, fixturePath);
            expect(expectation.runMode).toBe('eigenvalue');
            expect(expectation.talliesPresent).toBe(0);

            launcher = await launchNotebook({
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                pythonTargetPath: target.executable,
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    // The scientific handoff test drives the stock Classic
                    // Select Kernel / Run All toolbar explicitly.
                    writeWorkspaceSettings(workspace, { 'nuke.notebook.interface': 'classic' });
                    const artifactPath = path.join(workspace, ARTIFACT_RELATIVE_PATH);
                    fs.mkdirSync(path.dirname(artifactPath), { recursive: true });
                    fs.copyFileSync(fixturePath, artifactPath);
                }
            });

            const pluginIds = assertPlugins(launcher.stagedPluginsDir, preflight.repoRoot);
            for (const required of REQUIRED_PLUGINS) {
                expect(pluginIds, `required staged plugin ${required} missing`).toContain(required);
            }

            const workspace = launcher.workspace;
            const artifactPath = path.join(workspace, ARTIFACT_RELATIVE_PATH);
            const artifactBytes = fs.readFileSync(artifactPath);
            expect(artifactBytes.length).toBeGreaterThan(0);
            expect(fs.existsSync(path.join(workspace, '.nuke-ide', 'settings.json'))).toBe(true);

            await page.goto(launcher.url);
            await waitForWorkbench(page, 120_000);
            await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });

            // 1. Open the completed simulation artifact in the Visualizer.
            await openFileByQuickOpen(page, 'statepoint.6.h5');
            await waitForStatepointViewer(page, expectation);

            // 2. Analyze in Notebook -> New Jupyter Notebook from the preview.
            await invokeCommandWithQuickPick(page, 'OpenMC: Analyze Statepoint in Notebook', 'Current statepoint: statepoint.6.h5');
            const currentStatepointItem = page
                .locator('.quick-input-widget .monaco-list-row', { hasText: 'Current statepoint: statepoint.6.h5' })
                .first();
            await expect(currentStatepointItem).toBeVisible({ timeout: 30_000 });
            await currentStatepointItem.click();
            await expect(page.locator('.quick-input-widget input')).toBeHidden({ timeout: 10_000 });

            const review = page.getByRole('dialog', { name: 'Review analysis' });
            await expect(review).toBeVisible({ timeout: 60_000 });
            await expect(review.locator('.notebook-analysis-review-artifact code')).toHaveText(ARTIFACT_RELATIVE_PATH);
            await expect(review.locator('.notebook-analysis-review-origin')).toContainText('Completed OpenMC statepoint');
            await expect(review.getByRole('status')).toContainText('Create a new untitled notebook');
            await expect(review.locator('.notebook-analysis-review-fact').filter({ hasText: 'Target notebook' })).toContainText(
                'New Jupyter Notebook'
            );
            await expect(review.locator('.notebook-analysis-review-fact').filter({ hasText: 'Cells' })).toContainText('4');
            await expect(review.locator('.notebook-analysis-review-fact').filter({ hasText: 'Expected dependencies' })).toContainText(
                'openmc, numpy'
            );
            await expect(
                review.locator('.notebook-analysis-review-fact').filter({ hasText: /interpreter|environment/i })
            ).not.toContainText('Not selected yet');
            // Expand every generated cell section and verify the complete
            // bounded preview contents, including long values, without running anything.
            const summaries = review.locator('.notebook-analysis-review-cell > summary');
            await expect(summaries).toHaveCount(4);
            for (let index = 0; index < 4; index += 1) {
                const details = review.locator('.notebook-analysis-review-cell').nth(index);
                if (!(await details.getAttribute('open'))) {
                    await details.locator('summary').click();
                }
                await expect(details).toHaveAttribute('open', '');
            }
            const previewText = normalizeWhitespace(await review.innerText());
            expect(previewText).toContain('# OpenMC Statepoint Analysis');
            expect(previewText).toContain(`Run mode: \`${expectation.runMode}\``);
            expect(previewText).toContain(`Batches: ${expectation.batches}`);
            expect(previewText).toContain(`Inactive batches: ${expectation.inactiveBatches}`);
            expect(previewText).toContain(`Particles per batch: ${expectation.particles}`);
            expect(previewText).toContain('k-effective:');
            expect(previewText).toContain('openmc, numpy');
            await expect(review.getByRole('button', { name: 'Insert Below Selected Cell', exact: true })).toHaveCount(0);
            const newNotebookButton = review.getByRole('button', { name: 'New Jupyter Notebook', exact: true });
            await expect(newNotebookButton).toBeVisible({ timeout: 10_000 });
            await newNotebookButton.click();
            await expect(review).toHaveCount(0, { timeout: 10_000 });

            // 3. Creation opens an untitled standard notebook containing the
            // immutable Markdown origin and three Python cells (no plot cell
            // because this real statepoint has no tallies). Nothing ran yet.
            await expect(page.locator('.theia-notebook-main-container')).toBeVisible({ timeout: 60_000 });
            await expect(page.locator('.lm-TabBar-tabLabel', { hasText: 'Untitled-notebook-1.ipynb' })).toBeVisible({
                timeout: 30_000
            });
            await expect(page.locator('.theia-notebook-cell')).toHaveCount(4, { timeout: 30_000 });
            await expect(page.locator('.theia-notebook-cell-editor-container')).toHaveCount(3, { timeout: 30_000 });
            await expect(page.locator('.theia-notebook-cell').first()).toContainText('OpenMC Statepoint Analysis');
            await expect(page.locator('.theia-notebook-output')).toHaveCount(0);
            expect(fs.readFileSync(artifactPath)).toEqual(artifactBytes);

            const createdNotice = page
                .locator('.theia-notifications-overlay .theia-notification-list-item', {
                    hasText: 'Created a new notebook with 4 analysis cells'
                })
                .first();
            await expect(createdNotice).toBeVisible({ timeout: 15_000 });
            const openInVisualizerButton = createdNotice
                .locator('.theia-notification-buttons button', { hasText: 'Open in Visualizer' })
                .first();
            await expect(openInVisualizerButton).toBeVisible({ timeout: 15_000 });

            // 4. Save the untitled notebook as a portable standard file.
            await saveNotebookViaSaveDialog(page, ANALYSIS_NOTEBOOK);
            const notebookPath = path.join(workspace, ANALYSIS_NOTEBOOK);
            await expect.poll(() => fs.existsSync(notebookPath), { timeout: 30_000 }).toBe(true);
            await expect(page.locator('.lm-TabBar-tabLabel', { hasText: ANALYSIS_NOTEBOOK }).first()).toBeVisible({
                timeout: 30_000
            });
            const initialSaved = await waitForNotebookFile(
                workspace,
                ANALYSIS_NOTEBOOK,
                (doc) => doc.cells.length === 4 && doc.cells[0].cell_type === 'markdown',
                30_000
            );
            validateNotebookWithNbformat(target.executable, notebookPath);
            assertPortableAnalysisNotebook(initialSaved, workspace, target.executable, expectation);
            expect(initialSaved.cells.map((cell) => cell.cell_type)).toEqual(['markdown', 'code', 'code', 'code']);
            for (const cell of initialSaved.cells.slice(1)) {
                expect(cell.execution_count).toBeNull();
                expect(cell.outputs ?? []).toEqual([]);
            }

            // 5. Select the real OpenMC/notebook target and run all generated
            // cells. Outputs must match an independent direct HDF5 read.
            await selectTargetInNotebook(page, target);
            await expectToolbarTarget(page, target);
            await clickRunAll(page);
            await confirmFirstRunIfPrompted(page);
            await expect.poll(async () => renderedNotebookOutputText(page), { timeout: 180_000 }).toContain('run_mode: eigenvalue');
            await expect
                .poll(async () => renderedNotebookOutputText(page), { timeout: 120_000 })
                .toContain('No tallies are stored in this statepoint.');
            const liveOutput = await renderedNotebookOutputText(page);
            assertScientificOutput(liveOutput, expectation, false);
            expect(fs.readFileSync(artifactPath)).toEqual(artifactBytes);

            // 6. Edit the last Python cell in Monaco, rerun, and save. The edit
            // and its execution output must persist in standard nbformat JSON.
            await appendLineToCodeCell(page, 2, EDITED_LINE);
            await clickRunAll(page);
            await confirmFirstRunIfPrompted(page);
            await expect
                .poll(async () => renderedNotebookOutputText(page), { timeout: 180_000 })
                .toContain('edited in scientific workflow');
            await page.waitForTimeout(750);
            await saveNotebook(page);
            const savedAfterRun = await waitForNotebookFile(
                workspace,
                ANALYSIS_NOTEBOOK,
                (doc) =>
                    doc.cells.length === 4 &&
                    doc.cells[3].source.includes(EDITED_LINE) &&
                    notebookOutputText(doc.cells[3]).includes('edited in scientific workflow'),
                60_000
            );
            validateNotebookWithNbformat(target.executable, notebookPath);
            assertPortableAnalysisNotebook(savedAfterRun, workspace, target.executable, expectation);
            expect(savedAfterRun.cells[1].execution_count).toEqual(expect.any(Number));
            expect(savedAfterRun.cells[2].execution_count).toEqual(expect.any(Number));
            expect(savedAfterRun.cells[3].execution_count).toEqual(expect.any(Number));
            const savedOutput = savedAfterRun.cells.map((cell) => notebookOutputText(cell)).join('\n');
            assertScientificOutput(savedOutput, expectation, true);
            expect(normalizeWhitespace(notebookOutputText(savedAfterRun.cells[1]))).toContain(`OpenMC: ${expectation.openmc}`);

            // 7. The saved analysis cells must rerun outside NukeIDE with only
            // the relative statepoint path and the target interpreter.
            const standalone = runSavedCodeCellsOutsideNukeIde(target.executable, workspace, savedAfterRun);
            expect(standalone.status, `standalone run failed:\n${standalone.stderr}`).toBe(0);
            assertScientificOutput(standalone.stdout, expectation, true);

            // 8. After saving, the preview-issued single-use authorization opens
            // the artifact in Visualizer through the verified route. Close the
            // earlier viewer tab first so the action must actually reopen it.
            await closeStatepointTab(page);
            expect(fs.readFileSync(artifactPath)).toEqual(artifactBytes);
            const notebookBytesBeforeOpen = fs.readFileSync(notebookPath);
            await expect(openInVisualizerButton).toBeVisible({ timeout: 15_000 });
            await openInVisualizerButton.click();
            await expect(createdNotice).toHaveCount(0, { timeout: 15_000 });
            await waitForStatepointViewer(page, expectation);
            await expect(
                page.locator('.lm-TabBar-tab.lm-mod-current .lm-TabBar-tabLabel', { hasText: 'OpenMC Statepoint Viewer' })
            ).toBeVisible({ timeout: 15_000 });
            expect(fs.readFileSync(artifactPath)).toEqual(artifactBytes);
            expect(fs.readFileSync(notebookPath)).toEqual(notebookBytesBeforeOpen);

            const unexpectedPageErrors = filterPageErrors(pageErrors);
            expect(unexpectedPageErrors, `console/page errors during scientific workflow:\n${unexpectedPageErrors.join('\n')}`).toEqual([]);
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
                        console.log(`[notebook-scientific-workflow] preserved artifacts at ${result.preservedPath}`);
                    }
                } catch (cleanupError) {
                    console.warn(
                        `[notebook-scientific-workflow] cleanup failed: ${
                            cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
                        }`
                    );
                }
            }
            if (target) {
                try {
                    await target.cleanup({ preserve: failed && process.env.NUKE_KEEP_NOTEBOOK_ARTIFACTS === '1' });
                } catch (cleanupError) {
                    console.warn(
                        `[notebook-scientific-workflow] python target cleanup failed: ${
                            cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
                        }`
                    );
                }
            }
        }
    });
});

function normalizeWhitespace(value: string): string {
    return value.replace(/\s+/g, ' ').trim();
}

function runPython(
    executable: string,
    args: readonly string[],
    options: { cwd?: string; timeoutMs?: number } = {}
): { status: number | null; stdout: string; stderr: string; error?: Error } {
    const result = spawnSync(executable, [...args], {
        shell: false,
        encoding: 'utf-8',
        timeout: options.timeoutMs ?? 60_000,
        cwd: options.cwd,
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }
    });
    return {
        status: result.status,
        stdout: result.stdout ?? '',
        stderr: result.stderr ?? '',
        ...(result.error ? { error: result.error } : {})
    };
}

function probeOpenMCNotebookTarget(executable: string, fixturePath: string): StatepointExpectation {
    const script = [
        'import json, sys',
        'try:',
        '    import openmc, h5py, numpy',
        'except Exception as exc:',
        '    print(json.dumps({"error": f"{type(exc).__name__}: {exc}"}))',
        '    sys.exit(3)',
        'with h5py.File(sys.argv[1], "r") as f:',
        '    run_mode = f["run_mode"][()]',
        '    if isinstance(run_mode, bytes):',
        '        run_mode = run_mode.decode("utf-8")',
        '    k = [float(value) for value in f["k_combined"][...]]',
        '    payload = {',
        '        "runMode": run_mode,',
        '        "batches": int(f["n_batches"][()]),',
        '        "inactiveBatches": int(f["n_inactive"][()]),',
        '        "particles": int(f["n_particles"][()]),',
        '        "generationsPerBatch": int(f["generations_per_batch"][()]),',
        '        "kMean": k[0],',
        '        "kStd": k[1],',
        '        "talliesPresent": int(f.attrs.get("tallies_present", 0)),',
        '        "openmc": getattr(openmc, "__version__", "unknown"),',
        '    }',
        'print(json.dumps(payload))'
    ].join('\n');
    const result = runPython(executable, ['-c', script, fixturePath], { timeoutMs: 60_000 });
    if (result.error || result.status !== 0) {
        throw new NotebookHarnessPrerequisiteError(
            'python-packages-failed',
            `The notebook Python target ${executable} must import openmc, h5py and numpy as well as jupyter_client, ipykernel and nbformat for the real OpenMC scientific workflow. ` +
                `Probe status=${String(result.status)} output=${normalizeWhitespace(`${result.stdout}\n${result.stderr}`).slice(0, 500)}`
        );
    }
    try {
        return JSON.parse(result.stdout.trim().split(/\r?\n/).pop() ?? '') as StatepointExpectation;
    } catch (error) {
        throw new Error(
            `Could not parse independent statepoint probe for ${fixturePath}: ${error instanceof Error ? error.message : String(error)}`
        );
    }
}

function assertScientificOutput(output: string, expectation: StatepointExpectation, includeEdit: boolean): void {
    const normalized = normalizeWhitespace(output);
    expect(normalized).toContain(`Statepoint: ${ARTIFACT_RELATIVE_PATH}`);
    expect(normalized).toContain(`OpenMC: ${expectation.openmc}`);
    expect(normalized).toContain(`run_mode: ${expectation.runMode}`);
    expect(normalized).toContain(`batches: ${expectation.batches}`);
    expect(normalized).toContain(`inactive_batches: ${expectation.inactiveBatches}`);
    expect(normalized).toContain(`generations_per_batch: ${expectation.generationsPerBatch}`);
    expect(normalized).toContain(`particles: ${expectation.particles}`);
    expect(normalized).toContain('tally_count: 0');
    expect(normalized).toContain('No tallies are stored in this statepoint.');
    const match = /k-effective:\s*([0-9.eE+-]+)\s+std_dev:\s*([0-9.eE+-]+)/.exec(normalized);
    expect(match, `k-effective output missing in:\n${normalized}`).not.toBeNull();
    expect(Number(match?.[1])).toBeCloseTo(expectation.kMean, 9);
    expect(Number(match?.[2])).toBeCloseTo(expectation.kStd, 9);
    if (includeEdit) {
        expect(normalized).toContain('edited in scientific workflow');
    } else {
        expect(normalized).not.toContain('edited in scientific workflow');
    }
}

function assertPortableAnalysisNotebook(
    doc: NotebookDocument,
    workspace: string,
    targetExecutable: string,
    expectation: StatepointExpectation
): void {
    expect(doc.nbformat).toBe(4);
    expect(doc.nbformat_minor).toBe(5);
    expect(doc.cells).toHaveLength(4);
    expect(doc.cells[0].cell_type).toBe('markdown');
    expect(doc.cells[0].source).toContain('# OpenMC Statepoint Analysis');
    expect(doc.cells[0].source).toContain(`\`${ARTIFACT_RELATIVE_PATH}\``);
    expect(doc.cells[0].source).toContain('Static vs rerunnable');
    expect(doc.cells[0].source).toContain('Run mode: `eigenvalue`');
    expect(doc.cells[0].source).toContain(`Batches: ${expectation.batches}`);
    expect(doc.cells[0].source).toContain('unsaved at preview time');
    for (const cell of doc.cells.slice(1)) {
        expect(cell.cell_type).toBe('code');
        expect(cell.source).toContain(`SP_PATH = Path("${ARTIFACT_RELATIVE_PATH}")`);
        expect(cell.source).toContain('import openmc');
        expect(cell.source).not.toContain(workspace);
        expect(cell.source).not.toContain('file://');
        expect(cell.source).not.toContain(targetExecutable);
    }
    expect(doc.cells[2].source).toContain('with openmc.StatePoint(str(SP_PATH)) as sp:');
    expect(doc.cells[3].source).toContain('No tallies are stored in this statepoint.');

    const serialized = JSON.stringify(doc.raw);
    expect(serialized).not.toContain(workspace);
    expect(serialized).not.toContain(targetExecutable);
    expect(serialized).not.toContain('file://');
    expect(serialized).not.toContain('/tmp/');

    expect(doc.metadata.kernelspec).toMatchObject({ language: 'python', name: 'python3' });
    expect(doc.metadata.language_info).toMatchObject({ name: 'python' });
    expect(doc.metadata['nuke-notebook']).toMatchObject({
        version: 1,
        provenance: {
            schemaVersion: 1,
            recipeId: 'openmc.statepoint',
            recipeVersion: '1.0.0',
            artifactKind: 'openmc.statepoint',
            artifactPath: ARTIFACT_RELATIVE_PATH
        }
    });
    expect(JSON.stringify(doc.metadata)).not.toContain(workspace);
    expect(JSON.stringify(doc.metadata)).not.toContain(targetExecutable);
}

function validateNotebookWithNbformat(executable: string, notebookPath: string): void {
    const script = [
        'import json, sys, nbformat',
        'node = nbformat.read(sys.argv[1], as_version=nbformat.NO_CONVERT)',
        'nbformat.validate(node)',
        'print(json.dumps({"nbformat": node["nbformat"], "nbformat_minor": node["nbformat_minor"], "cells": len(node["cells"])}))'
    ].join('\n');
    const result = runPython(executable, ['-c', script, notebookPath], { timeoutMs: 45_000 });
    if (result.error || result.status !== 0) {
        throw new Error(
            `nbformat validation failed for ${notebookPath} (status ${String(result.status)}): ${normalizeWhitespace(
                result.stderr || result.stdout
            ).slice(0, 1200)}`
        );
    }
    const payload = JSON.parse(result.stdout.trim().split(/\r?\n/).pop() ?? '') as {
        nbformat: number;
        nbformat_minor: number;
        cells: number;
    };
    expect(payload).toMatchObject({ nbformat: 4, nbformat_minor: 5, cells: 4 });
}

function runSavedCodeCellsOutsideNukeIde(executable: string, workspace: string, doc: NotebookDocument): StandaloneRun {
    const source = doc.cells
        .filter((cell) => cell.cell_type === 'code')
        .map((cell) => cell.source)
        .join('\n\n');
    const result = runPython(executable, ['-c', source], { cwd: workspace, timeoutMs: 120_000 });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

async function waitForStatepointViewer(page: Page, expectation: StatepointExpectation): Promise<void> {
    const viewer = page.locator('.statepoint-viewer').first();
    await expect(viewer).toBeVisible({ timeout: 90_000 });
    await expect
        .poll(async () => ((await viewer.getAttribute('class')) ?? '').includes('statepoint-viewer--empty'), {
            timeout: 90_000,
            message: 'statepoint viewer stayed in the loading/empty state'
        })
        .toBe(false);
    await expect(viewer.locator('.file-name')).toHaveText('statepoint.6.h5');
    await expect(viewer.locator('.run-mode')).toContainText(expectation.runMode);
    const headerText = normalizeWhitespace(await viewer.locator('.header').innerText());
    expect(headerText).toContain('statepoint.6.h5');
}

async function closeStatepointTab(page: Page): Promise<void> {
    const viewerTab = page.locator('.lm-TabBar-tab', { hasText: 'OpenMC Statepoint Viewer' }).first();
    await expect(viewerTab).toBeVisible({ timeout: 15_000 });
    await viewerTab.locator('.lm-TabBar-tabCloseIcon').click();
    await expect(page.locator('.lm-TabBar-tab', { hasText: 'OpenMC Statepoint Viewer' })).toHaveCount(0, {
        timeout: 15_000
    });
}

async function invokeCommandWithQuickPick(page: Page, label: string, followUpRowText: string): Promise<void> {
    await page.locator('#theia-app-shell').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press('Control+Shift+P');
    const input = page.locator('.quick-input-widget input');
    await expect(input).toBeVisible({ timeout: 10_000 });
    await input.fill(`>${label}`);
    const row = page.locator('.quick-input-widget .monaco-list-row', { hasText: label }).first();
    await expect(row).toBeVisible({ timeout: 15_000 });
    await row.click();
    const followUp = page.locator('.quick-input-widget .monaco-list-row', { hasText: followUpRowText }).first();
    await expect(followUp).toBeVisible({ timeout: 30_000 });
}

async function saveNotebookViaSaveDialog(page: Page, fileName: string): Promise<void> {
    await page.locator('#theia-app-shell').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press('Control+S');
    const saveDialog = page
        .locator('.dialogOverlay')
        .filter({ has: page.locator('.theia-SaveFileDialog') })
        .last();
    await expect(saveDialog).toBeVisible({ timeout: 30_000 });
    const field = saveDialog.locator('.theia-FileNameTextField');
    await expect(field).toBeVisible({ timeout: 15_000 });
    await field.fill(fileName);
    await field.press('End');
    await saveDialog.locator('.dialogControl button', { hasText: /^Save$/ }).click();
    await expect(saveDialog).toBeHidden({ timeout: 30_000 });
}

async function saveNotebook(page: Page): Promise<void> {
    await page.locator('#theia-app-shell').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press('Control+S');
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

async function appendLineToCodeCell(page: Page, codeCellIndex: number, line: string): Promise<void> {
    // The first cell is Markdown; code cell editors are created lazily when
    // their cell enters the notebook viewport.
    const cell = page.locator('.theia-notebook-cell').nth(codeCellIndex + 1);
    await cell.scrollIntoViewIfNeeded();
    const editor: Locator = cell.locator('.theia-notebook-cell-editor-container .monaco-editor');
    await expect(editor).toBeVisible({ timeout: 30_000 });
    const lastLine = editor.locator('.view-line').last();
    await expect(lastLine).toBeVisible({ timeout: 30_000 });
    await lastLine.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Enter');
    await page.keyboard.insertText(line);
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
