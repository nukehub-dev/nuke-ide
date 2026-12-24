import { expect, test, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { collectErrors, openFileByQuickOpen, waitForWorkbench } from './helpers';
import {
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
    writeWorkspaceSettings,
    type NotebookDocument,
    type NotebookProfileLauncher,
    type NotebookPythonTarget
} from './notebook-profile-launcher';
import {
    JupyterLabHarnessPrerequisiteError,
    ensureJupyterLabInteropReady,
    launchJupyterLabInteropServer,
    validateNotebookWithNbformat,
    type JupyterLabInteropRuntime,
    type JupyterLabInteropServer,
    type NotebookOutputSummary,
    type NotebookSummary,
    type NotebookValidationResult
} from './notebook-jupyterlab-harness';

/**
 * Opt-in real-browser two-way interoperability evidence with a real
 * JupyterLab 4 server/UI and the native NukeIDE notebook profile.
 *
 * Direction 1: create/run/save a standard notebook in JupyterLab UI, reopen it
 * in NukeIDE (passive output before execution), edit an input, Run All, save,
 * reopen it in JupyterLab, edit and restart-run-all, save.
 *
 * Direction 2 (fixture): NukeIDE runs/saves a portable standard notebook with
 * rich outputs and standard fallbacks, JupyterLab opens its saved outputs
 * without execution, edits and restart-runs-all with a clean kernel, saves,
 * and NukeIDE reopens/reruns it.
 *
 * Direction 2 (UI-created): create an untitled notebook with the New Jupyter
 * Notebook palette command, author Python and Markdown, save through the real
 * Save As dialog, run/save in NukeIDE, edit/run/save in JupyterLab, reopen in
 * NukeIDE, insert reviewed analysis cells, remove optional namespaced Nuke
 * provenance, and confirm both JupyterLab and NukeIDE still open, run and save
 * the stripped notebook.
 *
 * Every save is validated with `nbformat.validate` using the JupyterLab
 * verification interpreter; versions are logged and attached as artifacts.
 * Cell ids, attachments, metadata and MIME alternatives are checked for
 * semantic preservation; writer-specific normalization is recorded separately.
 *
 * Enable with NUKE_NOTEBOOK_E2E=1. See tests/ui/NOTEBOOK_PROFILE_E2E.md.
 */

test.skip(
    !process.env.NUKE_NOTEBOOK_E2E,
    'set NUKE_NOTEBOOK_E2E=1 to run the JupyterLab interoperability E2E (needs built browser bundle, plugins, native Python target and a JupyterLab verification Python)'
);

const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nXQAAAAASUVORK5CYII=';
const JL_NOTEBOOK = 'jl-origin.ipynb';
const NUKE_NOTEBOOK = 'nuke-origin.ipynb';
const UI_NOTEBOOK = 'ui-created.ipynb';
const PROVENANCE_ARTIFACT = 'provenance-probe.nuke-cad';
const RICH_FALLBACK_MIME = 'application/vnd.example.nuke-unsupported+json';
const NATIVE_REQUIRED_PLUGINS = ['vscode.ipynb', 'vscode.python', 'vscode.builtin-notebook-renderers'];
const NATIVE_FORBIDDEN_PLUGINS = ['ms-python.python', 'ms-toolsai.jupyter'];

const NUKE_MARKDOWN_CELL_ID = 'nuke-jl-md-001';
const NUKE_SETUP_CELL_ID = 'nuke-jl-setup-001';
const NUKE_RESULT_CELL_ID = 'nuke-jl-result-001';

interface InteropReport {
    versions: JupyterLabInteropRuntime['versions'] | null;
    stages: Array<{
        stage: string;
        file: string;
        cellIds: (string | null)[];
        executionCounts: (number | null)[];
        cellMetadataKeys: string[][];
        notebookMetadataKeys: string[];
        outputs: NotebookOutputSummary[][];
    }>;
    writerSpecificNotes: string[];
}

test.describe('JupyterLab interoperability', () => {
    test('round-trips standard notebooks with real JupyterLab UI and native Nuke execution', async ({ page }, testInfo) => {
        test.setTimeout(600_000);
        let launcher: NotebookProfileLauncher | undefined;
        let target: NotebookPythonTarget | undefined;
        let jupyterlabServer: JupyterLabInteropServer | undefined;
        let sharedRoot: string | undefined;
        let completed = false;
        let skipped = false;
        const pageErrors = collectErrors(page);
        const jupyterLabPages: Page[] = [];
        const report: InteropReport = {
            versions: null,
            stages: [],
            writerSpecificNotes: [
                'Writers may split/rejoin multi-line source, stream text and text MIME values as nbformat line arrays or strings; comparisons normalize line arrays to joined strings.',
                'A fresh run-all resets code-cell execution_count to 1..N and replaces cell outputs.',
                'Jupyter clients can add per-cell metadata.execution timestamps or server-side metadata.trusted; Nuke preserves the original metadata keys and JupyterLab may omit or refresh execution timestamps.',
                'JSON-like MIME values may be stored as JSON objects or UTF-8 JSON strings; comparisons parse JSON MIME values semantically.',
                'Nuke/the native serializer can persist a final Python expression result as a standard display_data MIME bundle instead of execute_result; both are valid nbformat output types and JupyterLab renders the text/plain payload.'
            ]
        };

        const recordStage = (stage: string, file: string, validation: NotebookValidationResult): NotebookSummary => {
            const notebook = validation.notebook;
            report.stages.push({
                stage,
                file,
                cellIds: notebook.cell_ids,
                executionCounts: notebook.execution_counts,
                cellMetadataKeys: notebook.cell_metadata.map((metadata) => Object.keys(metadata).sort()),
                notebookMetadataKeys: Object.keys(notebook.notebook_metadata).sort(),
                outputs: notebook.outputs
            });
            console.log(
                `[notebook-jupyterlab-interop] stage ${stage} validated ${file}: cells=${notebook.cell_ids.join(',')} ` +
                    `types=${notebook.cell_types.join(',')} counts=${JSON.stringify(notebook.execution_counts)} ` +
                    `cellMeta=${JSON.stringify(notebook.cell_metadata.map((metadata) => Object.keys(metadata).sort()))} ` +
                    `nbMeta=${JSON.stringify(Object.keys(notebook.notebook_metadata).sort())} ` +
                    `outputTypes=${JSON.stringify(notebook.outputs.map((outputs) => outputs.map((output) => output.type)))}`
            );
            return notebook;
        };

        const validateAndRecord = (stage: string, filePath: string): NotebookValidationResult => {
            if (!jupyterlabServer) {
                throw new Error('JupyterLab server is not running');
            }
            const validation = validateNotebookWithNbformat(jupyterlabServer.pythonExecutable, filePath);
            recordStage(stage, path.basename(filePath), validation);
            return validation;
        };

        try {
            const preflight = preflightNotebookProfile({ profile: 'native' });
            const jupyterlab = ensureJupyterLabInteropReady();
            report.versions = jupyterlab.versions;
            console.log(`[notebook-jupyterlab-interop] versions ${JSON.stringify(jupyterlab.versions)}`);
            await testInfo.attach('jupyterlab-versions.json', {
                body: JSON.stringify(jupyterlab.versions, null, 2) + '\n',
                contentType: 'application/json'
            });

            target = await ensureNotebookPythonTarget();

            sharedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-notebook-jupyterlab-workspace-'));
            const workspace = path.join(sharedRoot, 'workspace');
            fs.mkdirSync(workspace, { recursive: true });
            // Keep the interoperability flow on the explicit stock Classic
            // Theia notebook surface and toolbar.
            writeWorkspaceSettings(workspace, { 'nuke.notebook.interface': 'classic' });

            const nukeSetupSource = 'import sys\n' + 'base = 6\n' + 'factor = 7\n' + "print('nuke setup', base * factor)\n";
            const nukeResultSource = [
                'from IPython.display import display',
                `display({'image/png': '${TINY_PNG_BASE64}', 'text/plain': 'nuke image fallback'}, raw=True)`,
                `display({'text/plain': 'nuke rich fallback', '${RICH_FALLBACK_MIME}': {'unknown': [1, 2]}}, raw=True)`,
                "print('nuke dependent', base * factor)",
                'base * factor + 1',
                ''
            ].join('\n');
            const nukeEditedResultSource = nukeResultSource.replace('base * factor + 1', 'base * factor + 5\n# edited in jupyterlab');
            writePortableNotebook(workspace, NUKE_NOTEBOOK, {
                nbformat: 4,
                nbformat_minor: 5,
                metadata: {
                    kernelspec: {
                        display_name: 'Python 3 (ipykernel)',
                        language: 'python',
                        name: 'python3'
                    },
                    language_info: { name: 'python' },
                    custom: { origin: 'nuke', preserved: true }
                },
                cells: [
                    {
                        cell_type: 'markdown',
                        id: NUKE_MARKDOWN_CELL_ID,
                        metadata: { tags: ['nuke-md'], custom: { origin: 'nuke' } },
                        source: ['# Nuke origin\n', '\n', '![tiny](attachment:tiny.png)\n', '\n', 'Portable **standard** notebook.\n'],
                        attachments: { 'tiny.png': { 'image/png': TINY_PNG_BASE64 } }
                    },
                    {
                        cell_type: 'code',
                        id: NUKE_SETUP_CELL_ID,
                        metadata: { tags: ['nuke-setup'], custom: { stage: 1 } },
                        source: nukeSetupSource,
                        outputs: [],
                        execution_count: null
                    },
                    {
                        cell_type: 'code',
                        id: NUKE_RESULT_CELL_ID,
                        metadata: { tags: ['nuke-result'], custom: { stage: 2 } },
                        source: nukeResultSource,
                        outputs: [],
                        execution_count: null
                    }
                ]
            });

            jupyterlabServer = await launchJupyterLabInteropServer({
                workspace,
                pythonExecutable: jupyterlab.executable
            });

            // ------------------------------------------------------------------
            // Direction 1: JupyterLab creates/executes/saves -> NukeIDE -> JLab
            // ------------------------------------------------------------------
            const jlPage = await page.context().newPage();
            jupyterLabPages.push(jlPage);
            const jlSetupSource = "value = 40\nvalue += 2\nprint('jl setup', value)\n";
            const jlResultSource = [
                'from IPython.display import display',
                `display({'image/png': '${TINY_PNG_BASE64}', 'text/plain': 'jl image fallback'}, raw=True)`,
                "fresh_state = 'stale' if 'prior_run' in globals() else 'fresh'",
                'prior_run = True',
                "print('JL dependent', value, fresh_state)",
                'value + 1',
                ''
            ].join('\n');
            const jlMarkdownSource = '# JupyterLab origin\n\nCreated, executed and saved in JupyterLab UI.';

            await openJupyterLabLauncher(jlPage, jupyterlabServer.url);
            await createJupyterLabNotebook(jlPage, JL_NOTEBOOK, path.join(workspace, JL_NOTEBOOK));
            await authorJupyterLabNotebook(jlPage, jlMarkdownSource, jlSetupSource, jlResultSource);
            await runAllJupyterLabCells(jlPage);
            await expect.poll(async () => jupyterLabOutputText(jlPage), { timeout: 120_000 }).toContain('JL dependent 42 fresh');
            await expect.poll(async () => jupyterLabOutputText(jlPage), { timeout: 30_000 }).toContain('43');
            await expect(jlPage).toHaveURL(new RegExp(`${escapeRegExp(JL_NOTEBOOK)}$`));
            const jlImageCount = await jlPage.locator('.jp-OutputArea img').count();
            expect(jlImageCount, 'JupyterLab did not render the PNG display output').toBeGreaterThan(0);
            await saveJupyterLabNotebook(jlPage);
            const jlPath = path.join(workspace, JL_NOTEBOOK);
            await waitForNotebookFile(
                workspace,
                JL_NOTEBOOK,
                (doc) =>
                    doc.cells.length === 3 &&
                    notebookOutputText(doc.cells[2]).includes('JL dependent 42 fresh') &&
                    notebookOutputText(doc.cells[2]).includes('43'),
                60_000
            );
            const jlInitialValidation = validateAndRecord('direction1-jupyterlab-create', jlPath);
            const jlInitial = jlInitialValidation.notebook;
            expect(jlInitial.cell_types).toEqual(['markdown', 'code', 'code']);
            expect(jlInitial.cell_ids).toHaveLength(3);
            for (const id of jlInitial.cell_ids) {
                expect(id, 'JupyterLab saved a missing cell id').toBeTruthy();
                expect(id ?? '').toMatch(/^[A-Za-z0-9_-]{1,64}$/);
            }
            const jlInitialIds = jlInitial.cell_ids.map((id) => id as string);
            expect(normalizeText(jlInitial.sources[0])).toContain('# JupyterLab origin');
            expect(normalizeText(jlInitial.sources[1])).toBe(normalizeText(jlSetupSource));
            expect(normalizeText(jlInitial.sources[2])).toBe(normalizeText(jlResultSource));
            expect(jlInitial.notebook_metadata.kernelspec).toMatchObject({
                name: 'python3',
                language: 'python'
            });
            expect(jlInitial.notebook_metadata.language_info).toMatchObject({ name: 'python' });
            expect(jlInitial.execution_counts).toEqual([1, 2]);
            assertJLResultSummary(jlInitial, {
                fallback: 'jl image fallback',
                stream: 'JL dependent 42 fresh',
                result: '43',
                forbiddenResults: []
            });
            await closeJupyterLabNotebook(jlPage, JL_NOTEBOOK);
            await jlPage.close();

            launcher = await launchNotebookProfile({
                profile: preflight.profile,
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                workspace,
                pythonTargetPath: target.executable,
                testOutputDir: testInfo.outputPath()
            });
            const pluginIds = assertProfilePlugins(launcher.stagedPluginsDir, 'native', preflight.repoRoot);
            for (const required of NATIVE_REQUIRED_PLUGINS) {
                expect(pluginIds, `required staged plugin ${required} missing`).toContain(required);
            }
            for (const forbidden of NATIVE_FORBIDDEN_PLUGINS) {
                expect(pluginIds, `forbidden plugin ${forbidden} present in native staging`).not.toContain(forbidden);
            }

            await page.goto(launcher.url);
            await waitForWorkbench(page, 120_000);
            await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });

            await openFileByQuickOpen(page, JL_NOTEBOOK);
            await expect(page.locator('.theia-notebook-main-container')).toBeVisible({ timeout: 60_000 });
            await expect(page.locator('.theia-notebook-cell')).toHaveCount(3);
            // Saved passive output must render before selecting a kernel or running.
            await expect.poll(async () => renderedNotebookOutputText(page), { timeout: 60_000 }).toContain('JL dependent 42 fresh');

            await selectTargetInNotebook(page, target);
            await expectToolbarTarget(page, target);

            // Edit the result cell in Monaco: append an override expression and
            // a marker comment so the fresh Nuke run computes a distinct result.
            await appendLinesToNukeCodeCell(page, 1, ['', '# edited by nuke', 'value + 10']);
            await clickRunAll(page);
            await confirmFirstRunIfPrompted(page);
            await expect.poll(async () => renderedNotebookOutputText(page), { timeout: 120_000 }).toContain('52');
            await page.waitForTimeout(750);
            await saveNotebook(page);
            await waitForNotebookFile(
                workspace,
                JL_NOTEBOOK,
                (doc) =>
                    doc.cells.length === 3 &&
                    doc.cells[2].source.includes('# edited by nuke') &&
                    notebookOutputText(doc.cells[2]).includes('52'),
                60_000
            );
            const nukeSavedValidation = validateAndRecord('direction1-nuke-save', jlPath);
            const nukeSaved = nukeSavedValidation.notebook;
            expect(nukeSaved.cell_ids).toEqual(jlInitialIds);
            expect(nukeSaved.cell_types).toEqual(['markdown', 'code', 'code']);
            expect(normalizeText(nukeSaved.sources[1])).toBe(normalizeText(jlSetupSource));
            expect(normalizeText(nukeSaved.sources[2])).toContain('# edited by nuke');
            expect(normalizeText(nukeSaved.sources[2])).toContain('value + 10');
            expect(nukeSaved.notebook_metadata.kernelspec).toMatchObject({
                name: 'python3',
                language: 'python'
            });
            expect(nukeSaved.notebook_metadata.language_info).toMatchObject({ name: 'python' });
            expect(nukeSaved.execution_counts).toEqual([1, 2]);
            assertJLResultSummary(nukeSaved, {
                fallback: 'jl image fallback',
                stream: 'JL dependent 42 fresh',
                result: '52',
                forbiddenResults: ['43']
            });
            await closeNukeNotebookTab(page, JL_NOTEBOOK);

            // Reopen the Nuke-saved file in JupyterLab, verify the edit/result,
            // then edit and restart-run-all with a fresh kernel and save.
            const jlReopenPage = await page.context().newPage();
            jupyterLabPages.push(jlReopenPage);
            await openJupyterLabFile(jlReopenPage, jupyterlabServer.url, JL_NOTEBOOK);
            await expect(jlReopenPage.locator('.jp-Cell')).toHaveCount(3, { timeout: 30_000 });
            await expect
                .poll(async () => await jlReopenPage.locator('.jp-CodeCell .cm-content').last().innerText(), {
                    timeout: 30_000
                })
                .toContain('# edited by nuke');
            await expect.poll(async () => jupyterLabOutputText(jlReopenPage), { timeout: 30_000 }).toContain('JL dependent 42 fresh');
            expect(await jlReopenPage.locator('.jp-OutputArea img').count()).toBeGreaterThan(0);
            const jlFinalSource = [
                'from IPython.display import display',
                `display({'image/png': '${TINY_PNG_BASE64}', 'text/plain': 'jl image fallback'}, raw=True)`,
                "fresh_state = 'stale' if 'prior_run' in globals() else 'fresh'",
                'prior_run = True',
                "print('JL dependent', value, fresh_state)",
                'value + 20',
                '# reopened in jupyterlab',
                ''
            ].join('\n');
            await editJupyterLabCodeCell(jlReopenPage, 1, jlFinalSource);
            await restartAndRunAllJupyterLab(jlReopenPage);
            await expect.poll(async () => jupyterLabOutputText(jlReopenPage), { timeout: 120_000 }).toContain('62');
            await expect.poll(async () => jupyterLabOutputText(jlReopenPage), { timeout: 30_000 }).toContain('JL dependent 42 fresh');
            await saveJupyterLabNotebook(jlReopenPage);
            await waitForNotebookFile(
                workspace,
                JL_NOTEBOOK,
                (doc) =>
                    doc.cells.length === 3 && doc.cells[2].source.includes('value + 20') && notebookOutputText(doc.cells[2]).includes('62'),
                60_000
            );
            const jlFinalValidation = validateAndRecord('direction1-jupyterlab-reopen', jlPath);
            const jlFinal = jlFinalValidation.notebook;
            expect(jlFinal.cell_ids).toEqual(jlInitialIds);
            expect(jlFinal.cell_types).toEqual(['markdown', 'code', 'code']);
            expect(normalizeText(jlFinal.sources[1])).toBe(normalizeText(jlSetupSource));
            expect(normalizeText(jlFinal.sources[2])).toContain('value + 20');
            expect(normalizeText(jlFinal.sources[2])).toContain('# reopened in jupyterlab');
            expect(jlFinal.notebook_metadata.kernelspec).toMatchObject({
                name: 'python3',
                language: 'python'
            });
            expect(jlFinal.notebook_metadata.language_info).toMatchObject({ name: 'python' });
            expect(jlFinal.execution_counts).toEqual([1, 2]);
            assertJLResultSummary(jlFinal, {
                fallback: 'jl image fallback',
                stream: 'JL dependent 42 fresh',
                result: '62',
                forbiddenResults: ['43', '52']
            });
            await closeJupyterLabNotebook(jlReopenPage, JL_NOTEBOOK);
            await jlReopenPage.close();

            // ------------------------------------------------------------------
            // Direction 2: NukeIDE -> JupyterLab -> NukeIDE
            // ------------------------------------------------------------------
            await openFileByQuickOpen(page, NUKE_NOTEBOOK);
            await expect(page.locator('.theia-notebook-main-container')).toBeVisible({ timeout: 60_000 });
            await expect(page.locator('.theia-notebook-cell')).toHaveCount(3);
            await selectTargetInNotebook(page, target);
            await expectToolbarTarget(page, target);
            await clickRunAll(page);
            await confirmFirstRunIfPrompted(page);
            await expect.poll(async () => renderedNotebookOutputText(page), { timeout: 120_000 }).toContain('nuke dependent 42');
            await expect.poll(async () => renderedNotebookOutputText(page), { timeout: 60_000 }).toContain('nuke rich fallback');
            await page.waitForTimeout(750);
            await saveNotebook(page);
            const nukePath = path.join(workspace, NUKE_NOTEBOOK);
            await waitForNotebookFile(
                workspace,
                NUKE_NOTEBOOK,
                (doc) =>
                    doc.cells.length === 3 &&
                    notebookOutputText(doc.cells[2]).includes('nuke dependent 42') &&
                    notebookOutputText(doc.cells[2]).includes('43'),
                60_000
            );
            const nukeFlowValidation = validateAndRecord('direction2-nuke-save', nukePath);
            const nukeFlow = nukeFlowValidation.notebook;
            assertNukeIdentity(nukeFlow, nukeSetupSource, nukeResultSource, jupyterlab);
            expect(nukeFlow.execution_counts).toEqual([1, 2]);
            assertNukeResultSummary(nukeFlow, {
                stream: 'nuke dependent 42',
                imageFallback: 'nuke image fallback',
                richFallback: 'nuke rich fallback',
                result: '43',
                forbiddenResults: []
            });
            await closeNukeNotebookTab(page, NUKE_NOTEBOOK);

            // Open the Nuke-saved notebook in JupyterLab without executing it:
            // saved outputs and standard fallbacks must render immediately.
            const nukeSavedFileContent = fs.readFileSync(nukePath, 'utf-8');
            const jlNukePage = await page.context().newPage();
            jupyterLabPages.push(jlNukePage);
            await openJupyterLabFile(jlNukePage, jupyterlabServer.url, NUKE_NOTEBOOK);
            await expect(jlNukePage.locator('.jp-Cell')).toHaveCount(3, { timeout: 30_000 });
            await expect.poll(async () => jupyterLabOutputText(jlNukePage), { timeout: 30_000 }).toContain('nuke rich fallback');
            await expect.poll(async () => jupyterLabOutputText(jlNukePage), { timeout: 30_000 }).toContain('nuke dependent 42');
            await expect.poll(async () => jupyterLabOutputText(jlNukePage), { timeout: 30_000 }).toContain('nuke setup 42');
            expect(await jlNukePage.locator('.jp-OutputArea img').count()).toBeGreaterThan(0);
            const jlNukeImage = await jlNukePage.locator('.jp-OutputArea img').first().getAttribute('src');
            expect(jlNukeImage ?? '').toContain(TINY_PNG_BASE64);
            await expect(jlNukePage.locator('.jp-MarkdownCell')).toContainText('Nuke origin');
            // Opening in JupyterLab must not have executed cells or modified the file.
            expect(fs.readFileSync(nukePath, 'utf-8')).toBe(nukeSavedFileContent);

            await editJupyterLabCodeCell(jlNukePage, 1, nukeEditedResultSource);
            await restartAndRunAllJupyterLab(jlNukePage);
            await expect.poll(async () => jupyterLabOutputText(jlNukePage), { timeout: 120_000 }).toContain('47');
            await expect.poll(async () => jupyterLabOutputText(jlNukePage), { timeout: 30_000 }).toContain('nuke rich fallback');
            await saveJupyterLabNotebook(jlNukePage);
            await waitForNotebookFile(
                workspace,
                NUKE_NOTEBOOK,
                (doc) =>
                    doc.cells.length === 3 &&
                    doc.cells[2].source.includes('base * factor + 5') &&
                    notebookOutputText(doc.cells[2]).includes('47'),
                60_000
            );
            const jlSavedValidation = validateAndRecord('direction2-jupyterlab-save', nukePath);
            const jlSaved = jlSavedValidation.notebook;
            assertNukeIdentity(jlSaved, nukeSetupSource, nukeEditedResultSource, jupyterlab);
            expect(jlSaved.execution_counts).toEqual([1, 2]);
            assertNukeResultSummary(jlSaved, {
                stream: 'nuke dependent 42',
                imageFallback: 'nuke image fallback',
                richFallback: 'nuke rich fallback',
                result: '47',
                forbiddenResults: ['43']
            });
            await closeJupyterLabNotebook(jlNukePage, NUKE_NOTEBOOK);
            await jlNukePage.close();

            // Reopen in NukeIDE native profile, verify the edit and run fresh.
            await openFileByQuickOpen(page, NUKE_NOTEBOOK);
            await expect(page.locator('.theia-notebook-main-container')).toBeVisible({ timeout: 60_000 });
            await expect(page.locator('.theia-notebook-cell')).toHaveCount(3);
            await expect.poll(async () => renderedNotebookOutputText(page), { timeout: 60_000 }).toContain('nuke dependent 42');
            await selectTargetInNotebook(page, target);
            await expectToolbarTarget(page, target);
            await clickRunAll(page);
            await confirmFirstRunIfPrompted(page);
            await expect.poll(async () => renderedNotebookOutputText(page), { timeout: 120_000 }).toContain('47');
            await expect.poll(async () => renderedNotebookOutputText(page), { timeout: 60_000 }).toContain('nuke rich fallback');
            await page.waitForTimeout(750);
            await saveNotebook(page);
            await waitForNotebookFile(
                workspace,
                NUKE_NOTEBOOK,
                (doc) =>
                    doc.cells.length === 3 &&
                    doc.cells[2].source.includes('base * factor + 5') &&
                    notebookOutputText(doc.cells[2]).includes('47'),
                60_000
            );
            const nukeFinalValidation = validateAndRecord('direction2-nuke-reopen', nukePath);
            const nukeFinal = nukeFinalValidation.notebook;
            assertNukeIdentity(nukeFinal, nukeSetupSource, nukeEditedResultSource, jupyterlab);
            expect(nukeFinal.execution_counts).toEqual([1, 2]);
            assertNukeResultSummary(nukeFinal, {
                stream: 'nuke dependent 42',
                imageFallback: 'nuke image fallback',
                richFallback: 'nuke rich fallback',
                result: '47',
                forbiddenResults: ['43']
            });
            await closeNukeNotebookTab(page, NUKE_NOTEBOOK);

            expect(
                fs.readFileSync(jlPath, 'utf-8').includes('nuke-notebook'),
                'portable notebooks must not require Nuke proprietary metadata'
            ).toBe(false);

            const unexpectedPageErrors = filterInteropPageErrors(pageErrors);
            expect(
                unexpectedPageErrors,
                `console/page errors during JupyterLab interoperability run:\n${unexpectedPageErrors.join('\n')}`
            ).toEqual([]);
            const serverErrors = scanNotebookServerErrors(launcher.logs());
            expect(serverErrors, `notebook server errors:\n${serverErrors.join('\n')}`).toEqual([]);

            completed = true;
        } catch (error) {
            if (error instanceof NotebookHarnessPrerequisiteError || error instanceof JupyterLabHarnessPrerequisiteError) {
                skipped = true;
                test.skip(true, error.message);
                return;
            }
            throw error;
        } finally {
            for (const jlPage of jupyterLabPages) {
                if (!jlPage.isClosed()) {
                    await jlPage.close().catch(() => undefined);
                }
            }
            const failed = !completed && !skipped;
            if (jupyterlabServer) {
                if (failed) {
                    await testInfo
                        .attach('jupyterlab-server.log', {
                            body: jupyterlabServer.logs(),
                            contentType: 'text/plain'
                        })
                        .catch(() => undefined);
                }
                await jupyterlabServer.stop().catch((cleanupError) => {
                    console.warn(
                        `[notebook-jupyterlab-interop] JupyterLab cleanup failed: ${
                            cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
                        }`
                    );
                });
            }
            if (sharedRoot && fs.existsSync(sharedRoot)) {
                for (const fileName of [JL_NOTEBOOK, NUKE_NOTEBOOK]) {
                    const filePath = path.join(sharedRoot, 'workspace', fileName);
                    if (fs.existsSync(filePath)) {
                        await testInfo
                            .attach(fileName, {
                                path: filePath,
                                contentType: 'application/json'
                            })
                            .catch(() => undefined);
                    }
                }
                if (process.env.NUKE_KEEP_NOTEBOOK_ARTIFACTS === '1') {
                    console.log(`[notebook-jupyterlab-interop] preserved workspace at ${sharedRoot}`);
                } else if (path.basename(sharedRoot).startsWith('nuke-notebook-jupyterlab-workspace-')) {
                    fs.rmSync(sharedRoot, { recursive: true, force: true });
                }
            }
            await testInfo
                .attach('jupyterlab-interop-report.json', {
                    body: JSON.stringify(report, null, 2) + '\n',
                    contentType: 'application/json'
                })
                .catch(() => undefined);
            if (launcher) {
                if (failed) {
                    await testInfo
                        .attach('notebook-server.log', {
                            body: launcher.logs(),
                            contentType: 'text/plain'
                        })
                        .catch(() => undefined);
                    if (pageErrors.length > 0) {
                        await testInfo
                            .attach('notebook-page-errors.txt', {
                                body: pageErrors.join('\n'),
                                contentType: 'text/plain'
                            })
                            .catch(() => undefined);
                    }
                }
                try {
                    const result = await launcher.cleanup({ preserve: failed });
                    if (result.preservedPath) {
                        console.log(`[notebook-jupyterlab-interop] preserved artifacts at ${result.preservedPath}`);
                    }
                } catch (cleanupError) {
                    console.warn(
                        `[notebook-jupyterlab-interop] launcher cleanup failed: ${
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
                        `[notebook-jupyterlab-interop] python target cleanup failed: ${
                            cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
                        }`
                    );
                }
            }
        }
    });

    test('creates a notebook through New Jupyter Notebook, removes optional provenance and round-trips with JupyterLab', async ({
        page
    }, testInfo) => {
        test.setTimeout(600_000);
        let launcher: NotebookProfileLauncher | undefined;
        let target: NotebookPythonTarget | undefined;
        let jupyterlabServer: JupyterLabInteropServer | undefined;
        let sharedRoot: string | undefined;
        let completed = false;
        let skipped = false;
        const pageErrors = collectErrors(page);
        const jupyterLabPages: Page[] = [];
        const report: InteropReport = {
            versions: null,
            stages: [],
            writerSpecificNotes: [
                'Writers may split/rejoin multi-line source, stream text and text MIME values as nbformat line arrays or strings; comparisons normalize line arrays to joined strings.',
                'A fresh run-all resets code-cell execution_count to 1..N and replaces cell outputs.',
                'Jupyter clients can add per-cell metadata.execution timestamps or server-side metadata.trusted; Nuke preserves the original metadata keys and JupyterLab may omit or refresh execution timestamps.',
                'JSON-like MIME values may be stored as JSON objects or UTF-8 JSON strings; comparisons parse JSON MIME values semantically.',
                'Nuke/the native serializer can persist a final Python expression result as a standard display_data MIME bundle instead of execute_result; both are valid nbformat output types and JupyterLab renders the text/plain payload.',
                'UI-created notebooks start from one empty code cell and portable nbformat 4.5 kernelspec metadata; newly added file-backed cells receive ids from the bundled ipynb plugin.',
                'Removing the optional metadata["nuke-notebook"] provenance namespace leaves notebook content, outputs, kernelspec and language metadata semantically unchanged.'
            ]
        };

        const recordStage = (stage: string, file: string, validation: NotebookValidationResult): NotebookSummary => {
            const notebook = validation.notebook;
            report.stages.push({
                stage,
                file,
                cellIds: notebook.cell_ids,
                executionCounts: notebook.execution_counts,
                cellMetadataKeys: notebook.cell_metadata.map((metadata) => Object.keys(metadata).sort()),
                notebookMetadataKeys: Object.keys(notebook.notebook_metadata).sort(),
                outputs: notebook.outputs
            });
            console.log(
                `[notebook-jupyterlab-interop] stage ${stage} validated ${file}: cells=${notebook.cell_ids.join(',')} ` +
                    `types=${notebook.cell_types.join(',')} counts=${JSON.stringify(notebook.execution_counts)} ` +
                    `cellMeta=${JSON.stringify(notebook.cell_metadata.map((metadata) => Object.keys(metadata).sort()))} ` +
                    `nbMeta=${JSON.stringify(Object.keys(notebook.notebook_metadata).sort())} ` +
                    `outputTypes=${JSON.stringify(notebook.outputs.map((outputs) => outputs.map((output) => output.type)))}`
            );
            return notebook;
        };

        const validateAndRecord = (stage: string, filePath: string): NotebookValidationResult => {
            if (!jupyterlabServer) {
                throw new Error('JupyterLab server is not running');
            }
            const validation = validateNotebookWithNbformat(jupyterlabServer.pythonExecutable, filePath);
            recordStage(stage, path.basename(filePath), validation);
            return validation;
        };

        try {
            const preflight = preflightNotebookProfile({ profile: 'native' });
            const jupyterlab = ensureJupyterLabInteropReady();
            report.versions = jupyterlab.versions;
            console.log(`[notebook-jupyterlab-interop] versions ${JSON.stringify(jupyterlab.versions)}`);
            await testInfo.attach('jupyterlab-versions.json', {
                body: JSON.stringify(jupyterlab.versions, null, 2) + '\n',
                contentType: 'application/json'
            });

            target = await ensureNotebookPythonTarget();

            sharedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-notebook-jupyterlab-workspace-'));
            const workspace = path.join(sharedRoot, 'workspace');
            fs.mkdirSync(workspace, { recursive: true });
            writeWorkspaceSettings(workspace, { 'nuke.notebook.interface': 'classic' });
            writeAnalysisProbeArtifact(workspace, PROVENANCE_ARTIFACT);

            const nukeSetupSource = 'import sys\n' + 'base = 6\n' + 'factor = 7\n' + "print('nuke setup', base * factor)\n";
            const nukeResultSource = [
                'from IPython.display import display',
                `display({'image/png': '${TINY_PNG_BASE64}', 'text/plain': 'nuke image fallback'}, raw=True)`,
                `display({'text/plain': 'nuke rich fallback', '${RICH_FALLBACK_MIME}': {'unknown': [1, 2]}}, raw=True)`,
                "print('nuke dependent', base * factor)",
                'base * factor + 1',
                ''
            ].join('\n');
            const nukeEditedResultSource = nukeResultSource.replace('base * factor + 1', 'base * factor + 5\n# edited in jupyterlab');

            jupyterlabServer = await launchJupyterLabInteropServer({
                workspace,
                pythonExecutable: jupyterlab.executable
            });

            launcher = await launchNotebookProfile({
                profile: preflight.profile,
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                workspace,
                pythonTargetPath: target.executable,
                testOutputDir: testInfo.outputPath()
            });
            const pluginIds = assertProfilePlugins(launcher.stagedPluginsDir, 'native', preflight.repoRoot);
            for (const required of NATIVE_REQUIRED_PLUGINS) {
                expect(pluginIds, `required staged plugin ${required} missing`).toContain(required);
            }
            for (const forbidden of NATIVE_FORBIDDEN_PLUGINS) {
                expect(pluginIds, `forbidden plugin ${forbidden} present in native staging`).not.toContain(forbidden);
            }

            await page.goto(launcher.url);
            await waitForWorkbench(page, 120_000);
            await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });

            // ------------------------------------------------------------------
            // Direction 2 (UI-created): New Jupyter Notebook -> Save As ->
            // JupyterLab -> NukeIDE, including optional provenance removal.
            // ------------------------------------------------------------------
            const uiMarkdownSource = [
                '# Nuke UI origin',
                '',
                'Created with **New Jupyter Notebook** and saved with Save As.',
                '',
                'Portable **standard** notebook.'
            ].join('\n');
            const uiPath = path.join(workspace, UI_NOTEBOOK);

            await createNukeNotebookViaPalette(page);
            await replaceNukeCellSource(page, 0, nukeSetupSource);
            await saveUntitledNotebookAs(page, UI_NOTEBOOK);
            await expect(page.locator('.lm-TabBar-tabLabel', { hasText: UI_NOTEBOOK }).first()).toBeVisible({
                timeout: 30_000
            });
            await waitForNotebookFile(
                workspace,
                UI_NOTEBOOK,
                (doc) =>
                    doc.cells.length === 1 &&
                    doc.cells[0].cell_type === 'code' &&
                    normalizeText(doc.cells[0].source) === normalizeText(nukeSetupSource),
                60_000
            );
            const uiCreatedValidation = validateAndRecord('direction2-ui-created-save', uiPath);
            const uiCreated = uiCreatedValidation.notebook;
            expect(uiCreated.nbformat).toBe(4);
            expect(uiCreated.nbformat_minor).toBe(5);
            expect(uiCreated.cell_types).toEqual(['code']);
            expect(uiCreated.cell_ids).toHaveLength(1);
            expect(uiCreated.cell_ids[0], 'UI-created notebook saved a missing cell id').toBeTruthy();
            expect(uiCreated.cell_ids[0] ?? '').toMatch(/^[A-Za-z0-9_-]{1,64}$/);
            expect(normalizeText(uiCreated.sources[0])).toBe(normalizeText(nukeSetupSource));
            expect(uiCreated.attachments[0]).toBeNull();
            expect(uiCreated.notebook_metadata.kernelspec).toMatchObject({
                name: 'python3',
                language: 'python'
            });
            expect(uiCreated.notebook_metadata.language_info).toMatchObject({ name: 'python' });
            expect(uiCreated.execution_counts).toEqual([null]);
            expect(uiCreated.outputs).toEqual([[]]);
            expect(JSON.stringify(uiCreated.notebook_metadata)).not.toContain('nuke-notebook');

            // The untitled model is replaced by the file-backed notebook after
            // Save As; author the Markdown heading and result cell there, let
            // the ipynb plugin's generated ids settle, and save.
            await expect(page.locator('.theia-notebook-cell')).toHaveCount(1, { timeout: 30_000 });
            await authorNukeUiNotebookAfterSave(page, uiMarkdownSource, nukeResultSource);
            await saveNotebook(page);
            await waitForNotebookFile(
                workspace,
                UI_NOTEBOOK,
                (doc) =>
                    doc.cells.length === 3 &&
                    doc.cells[0].cell_type === 'code' &&
                    normalizeText(doc.cells[0].source) === normalizeText(nukeSetupSource) &&
                    doc.cells[1].cell_type === 'markdown' &&
                    normalizeText(doc.cells[1].source).includes('# Nuke UI origin') &&
                    doc.cells[2].cell_type === 'code' &&
                    normalizeText(doc.cells[2].source) === normalizeText(nukeResultSource),
                60_000
            );
            const uiAuthoredValidation = validateAndRecord('direction2-ui-authored-save', uiPath);
            const uiAuthored = uiAuthoredValidation.notebook;
            expect(uiAuthored.nbformat).toBe(4);
            expect(uiAuthored.nbformat_minor).toBe(5);
            expect(uiAuthored.cell_types).toEqual(['code', 'markdown', 'code']);
            expect(uiAuthored.cell_ids).toHaveLength(3);
            for (const id of uiAuthored.cell_ids) {
                expect(id, 'UI-authored notebook saved a missing cell id').toBeTruthy();
                expect(id ?? '').toMatch(/^[A-Za-z0-9_-]{1,64}$/);
            }
            const uiCellIds = uiAuthored.cell_ids.map((id) => id as string);
            expect(new Set(uiCellIds).size).toBe(3);
            expect(normalizeText(uiAuthored.sources[0])).toBe(normalizeText(nukeSetupSource));
            expect(normalizeText(uiAuthored.sources[1])).toBe(normalizeText(uiMarkdownSource));
            expect(normalizeText(uiAuthored.sources[2])).toBe(normalizeText(nukeResultSource));
            expect(uiAuthored.attachments).toEqual([null, null, null]);
            expect(uiAuthored.execution_counts).toEqual([null, null]);
            expect(uiAuthored.outputs).toEqual([[], [], []]);

            // Close and reopen the saved file so the notebook editor model is
            // created from disk before selecting a target and running cells.
            await closeNukeNotebookTab(page, UI_NOTEBOOK);
            await openFileByQuickOpen(page, UI_NOTEBOOK);
            await expect(page.locator('.theia-notebook-main-container')).toBeVisible({ timeout: 60_000 });
            await expect(page.locator('.theia-notebook-cell')).toHaveCount(3);

            await selectTargetInNotebook(page, target);
            await expectToolbarTarget(page, target);
            await clickRunAll(page);
            await confirmFirstRunIfPrompted(page);
            await expect.poll(async () => renderedNotebookOutputText(page), { timeout: 120_000 }).toContain('nuke dependent 42');
            await expect.poll(async () => renderedNotebookOutputText(page), { timeout: 60_000 }).toContain('nuke rich fallback');
            await page.waitForTimeout(750);
            await saveNotebook(page);
            await waitForNotebookFile(
                workspace,
                UI_NOTEBOOK,
                (doc) =>
                    doc.cells.length === 3 &&
                    doc.cells[2].source.includes('base * factor + 1') &&
                    notebookOutputText(doc.cells[2]).includes('nuke dependent 42') &&
                    notebookOutputText(doc.cells[2]).includes('43'),
                60_000
            );
            const uiNukeValidation = validateAndRecord('direction2-ui-nuke-save', uiPath);
            const uiNuke = uiNukeValidation.notebook;
            assertUiNukeIdentity(uiNuke, uiCellIds, uiMarkdownSource, nukeSetupSource, nukeResultSource, jupyterlab);
            expect(uiNuke.execution_counts).toEqual([1, 2]);
            assertUiResultSummary(uiNuke, {
                stream: 'nuke dependent 42',
                imageFallback: 'nuke image fallback',
                richFallback: 'nuke rich fallback',
                result: '43',
                forbiddenResults: []
            });
            await closeNukeNotebookTab(page, UI_NOTEBOOK);

            // Open the UI-created notebook in JupyterLab without executing it;
            // saved outputs and standard fallbacks must render immediately.
            const uiSavedFileContent = fs.readFileSync(uiPath, 'utf-8');
            const jlUiPage = await page.context().newPage();
            jupyterLabPages.push(jlUiPage);
            await openJupyterLabFile(jlUiPage, jupyterlabServer.url, UI_NOTEBOOK);
            await expect(jlUiPage.locator('.jp-Cell')).toHaveCount(3, { timeout: 30_000 });
            await expect.poll(async () => jupyterLabOutputText(jlUiPage), { timeout: 30_000 }).toContain('nuke rich fallback');
            await expect.poll(async () => jupyterLabOutputText(jlUiPage), { timeout: 30_000 }).toContain('nuke dependent 42');
            await expect.poll(async () => jupyterLabOutputText(jlUiPage), { timeout: 30_000 }).toContain('nuke setup 42');
            expect(await jlUiPage.locator('.jp-OutputArea img').count()).toBeGreaterThan(0);
            const jlUiImage = await jlUiPage.locator('.jp-OutputArea img').first().getAttribute('src');
            expect(jlUiImage ?? '').toContain(TINY_PNG_BASE64);
            await expect(jlUiPage.locator('.jp-MarkdownCell')).toContainText('Nuke UI origin');
            expect(fs.readFileSync(uiPath, 'utf-8')).toBe(uiSavedFileContent);

            await editJupyterLabCodeCell(jlUiPage, 1, nukeEditedResultSource);
            await restartAndRunAllJupyterLab(jlUiPage);
            await expect.poll(async () => jupyterLabOutputText(jlUiPage), { timeout: 120_000 }).toContain('47');
            await expect.poll(async () => jupyterLabOutputText(jlUiPage), { timeout: 30_000 }).toContain('nuke rich fallback');
            await saveJupyterLabNotebook(jlUiPage);
            await waitForNotebookFile(
                workspace,
                UI_NOTEBOOK,
                (doc) =>
                    doc.cells.length === 3 &&
                    doc.cells[2].source.includes('base * factor + 5') &&
                    notebookOutputText(doc.cells[2]).includes('47'),
                60_000
            );
            const uiJlValidation = validateAndRecord('direction2-ui-jupyterlab-save', uiPath);
            const uiJl = uiJlValidation.notebook;
            assertUiNukeIdentity(uiJl, uiCellIds, uiMarkdownSource, nukeSetupSource, nukeEditedResultSource, jupyterlab);
            expect(uiJl.execution_counts).toEqual([1, 2]);
            assertUiResultSummary(uiJl, {
                stream: 'nuke dependent 42',
                imageFallback: 'nuke image fallback',
                richFallback: 'nuke rich fallback',
                result: '47',
                forbiddenResults: ['43']
            });
            await closeJupyterLabNotebook(jlUiPage, UI_NOTEBOOK);
            await jlUiPage.close();

            // Reopen in NukeIDE native profile, verify the edit and run fresh.
            await openFileByQuickOpen(page, UI_NOTEBOOK);
            await expect(page.locator('.theia-notebook-main-container')).toBeVisible({ timeout: 60_000 });
            await expect(page.locator('.theia-notebook-cell')).toHaveCount(3);
            await expect.poll(async () => renderedNotebookOutputText(page), { timeout: 60_000 }).toContain('nuke dependent 42');
            await selectTargetInNotebook(page, target);
            await expectToolbarTarget(page, target);
            await clickRunAll(page);
            await confirmFirstRunIfPrompted(page);
            await expect.poll(async () => renderedNotebookOutputText(page), { timeout: 120_000 }).toContain('47');
            await expect.poll(async () => renderedNotebookOutputText(page), { timeout: 60_000 }).toContain('nuke rich fallback');
            await page.waitForTimeout(750);
            await saveNotebook(page);
            await waitForNotebookFile(
                workspace,
                UI_NOTEBOOK,
                (doc) =>
                    doc.cells.length === 3 &&
                    doc.cells[2].source.includes('base * factor + 5') &&
                    notebookOutputText(doc.cells[2]).includes('47'),
                60_000
            );
            const uiNukeReopenValidation = validateAndRecord('direction2-ui-nuke-reopen', uiPath);
            const uiNukeReopen = uiNukeReopenValidation.notebook;
            assertUiNukeIdentity(uiNukeReopen, uiCellIds, uiMarkdownSource, nukeSetupSource, nukeEditedResultSource, jupyterlab);
            expect(uiNukeReopen.execution_counts).toEqual([1, 2]);
            assertUiResultSummary(uiNukeReopen, {
                stream: 'nuke dependent 42',
                imageFallback: 'nuke image fallback',
                richFallback: 'nuke rich fallback',
                result: '47',
                forbiddenResults: ['43']
            });

            // Insert reviewed analysis cells with optional namespaced Nuke
            // provenance through the real CAD command and save them.
            await selectNukeCell(page, 2);
            await insertCadAnalysisProvenance(page, PROVENANCE_ARTIFACT);
            await expect(page.locator('.theia-notebook-cell')).toHaveCount(5, { timeout: 30_000 });
            await page.waitForTimeout(1200);
            await saveNotebook(page);
            await waitForNotebookFile(
                workspace,
                UI_NOTEBOOK,
                (doc) =>
                    doc.cells.length === 5 &&
                    doc.cells[3].cell_type === 'markdown' &&
                    normalizeText(doc.cells[3].source).includes('# CAD Model Report') &&
                    doc.cells[4].cell_type === 'code' &&
                    normalizeText(doc.cells[4].source).includes('TABLE_PATH'),
                60_000
            );
            const uiProvenanceValidation = validateAndRecord('direction2-ui-provenance-nuke-save', uiPath);
            const uiProvenance = uiProvenanceValidation.notebook;
            expect(uiProvenance.cell_types).toEqual(['code', 'markdown', 'code', 'markdown', 'code']);
            expect(uiProvenance.cell_ids.slice(0, 3)).toEqual(uiCellIds);
            expect(uiProvenance.cell_ids).toHaveLength(5);
            for (const id of uiProvenance.cell_ids) {
                expect(id).toBeTruthy();
                expect(id ?? '').toMatch(/^[A-Za-z0-9_-]{1,64}$/);
            }
            const uiProvenanceCellIds = uiProvenance.cell_ids.map((id) => id as string);
            expect(new Set(uiProvenanceCellIds).size).toBe(5);
            expect(normalizeText(uiProvenance.sources[0])).toBe(normalizeText(nukeSetupSource));
            expect(normalizeText(uiProvenance.sources[1])).toContain('# Nuke UI origin');
            expect(normalizeText(uiProvenance.sources[2])).toBe(normalizeText(nukeEditedResultSource));
            expect(normalizeText(uiProvenance.sources[3])).toContain('# CAD Model Report');
            expect(normalizeText(uiProvenance.sources[3])).toContain(PROVENANCE_ARTIFACT);
            expect(normalizeText(uiProvenance.sources[4])).toContain('TABLE_PATH');
            expect(uiProvenance.execution_counts).toEqual([1, 2, null]);
            assertUiResultSummary(uiProvenance, {
                stream: 'nuke dependent 42',
                imageFallback: 'nuke image fallback',
                richFallback: 'nuke rich fallback',
                result: '47',
                forbiddenResults: ['43']
            });
            expect(
                (uiProvenance.notebook_metadata['nuke-notebook'] as Record<string, unknown> | undefined)?.provenance,
                'analysis provenance must persist in the saved standard notebook'
            ).toBeTruthy();
            await closeNukeNotebookTab(page, UI_NOTEBOOK);

            // Optional namespaced provenance must be dispensable.
            const uiProvenanceWithMetadata = uiProvenance;
            const uiNukeNamespace = uiProvenanceWithMetadata.notebook_metadata['nuke-notebook'] as Record<string, unknown>;
            expect(uiNukeNamespace.version).toBe(1);
            expect(uiNukeNamespace.provenance).toMatchObject({
                schemaVersion: 1,
                recipeId: 'nuke-cad.document',
                recipeVersion: '1.0.0',
                artifactKind: 'nuke-cad.document',
                artifactPath: PROVENANCE_ARTIFACT
            });
            expect(JSON.stringify(uiProvenanceWithMetadata.notebook_metadata)).not.toContain(workspace);

            // Remove only the optional Nuke provenance metadata namespace.
            stripOptionalNukeMetadataFromFile(uiPath);
            const uiStrippedValidation = validateAndRecord('direction2-ui-provenance-stripped', uiPath);
            const uiStripped = uiStrippedValidation.notebook;
            expect(uiStripped.notebook_metadata).not.toHaveProperty('nuke-notebook');
            const expectedStrippedMetadata = JSON.parse(JSON.stringify(uiProvenanceWithMetadata.notebook_metadata)) as Record<
                string,
                unknown
            >;
            delete expectedStrippedMetadata['nuke-notebook'];
            expect(uiStripped.notebook_metadata).toEqual(expectedStrippedMetadata);
            expect(uiStripped.cell_ids).toEqual(uiProvenanceWithMetadata.cell_ids);
            expect(uiStripped.cell_types).toEqual(uiProvenanceWithMetadata.cell_types);
            expect(uiStripped.sources.map(normalizeText)).toEqual(uiProvenanceWithMetadata.sources.map(normalizeText));
            expect(uiStripped.cell_metadata).toEqual(uiProvenanceWithMetadata.cell_metadata);
            expect(uiStripped.attachments).toEqual(uiProvenanceWithMetadata.attachments);
            expect(uiStripped.execution_counts).toEqual(uiProvenanceWithMetadata.execution_counts);
            expect(uiStripped.outputs).toEqual(uiProvenanceWithMetadata.outputs);

            // The stripped notebook still opens and runs in JupyterLab, and
            // saves without restoring the optional metadata.
            const uiStrippedFileContent = fs.readFileSync(uiPath, 'utf-8');
            const jlStrippedPage = await page.context().newPage();
            jupyterLabPages.push(jlStrippedPage);
            await openJupyterLabFile(jlStrippedPage, jupyterlabServer.url, UI_NOTEBOOK);
            await expect(jlStrippedPage.locator('.jp-Cell')).toHaveCount(5, { timeout: 30_000 });
            await expect.poll(async () => jupyterLabOutputText(jlStrippedPage), { timeout: 30_000 }).toContain('nuke rich fallback');
            await expect.poll(async () => jupyterLabOutputText(jlStrippedPage), { timeout: 30_000 }).toContain('nuke dependent 42');
            await expect(jlStrippedPage.locator('.jp-MarkdownCell')).toHaveCount(2);
            await expect(jlStrippedPage.locator('.jp-MarkdownCell', { hasText: 'Nuke UI origin' })).toBeVisible();
            await expect(jlStrippedPage.locator('.jp-MarkdownCell', { hasText: 'CAD Model Report' })).toBeVisible();
            expect(await jlStrippedPage.locator('.jp-OutputArea img').count()).toBeGreaterThan(0);
            expect(fs.readFileSync(uiPath, 'utf-8')).toBe(uiStrippedFileContent);
            await restartAndRunAllJupyterLab(jlStrippedPage);
            await expect.poll(async () => jupyterLabOutputText(jlStrippedPage), { timeout: 120_000 }).toContain('47');
            await expect.poll(async () => jupyterLabOutputText(jlStrippedPage), { timeout: 30_000 }).toContain('nuke rich fallback');
            await expect
                .poll(async () => jupyterLabOutputText(jlStrippedPage), { timeout: 30_000 })
                .toContain('Exported dimensions/properties table not found');
            await saveJupyterLabNotebook(jlStrippedPage);
            await waitForNotebookFile(
                workspace,
                UI_NOTEBOOK,
                (doc) =>
                    doc.cells.length === 5 &&
                    doc.cells[2].source.includes('base * factor + 5') &&
                    notebookOutputText(doc.cells[2]).includes('47') &&
                    notebookOutputText(doc.cells[4]).includes('Exported dimensions/properties table not found'),
                60_000
            );
            const uiStrippedJlValidation = validateAndRecord('direction2-ui-provenance-jupyterlab-save', uiPath);
            const uiStrippedJl = uiStrippedJlValidation.notebook;
            expect(uiStrippedJl.notebook_metadata).not.toHaveProperty('nuke-notebook');
            expect(uiStrippedJl.cell_ids).toEqual(uiProvenanceCellIds);
            expect(uiStrippedJl.cell_types).toEqual(['code', 'markdown', 'code', 'markdown', 'code']);
            expect(uiStrippedJl.sources.map(normalizeText)).toEqual(uiStripped.sources.map(normalizeText));
            expect(uiStrippedJl.execution_counts).toEqual([1, 2, 3]);
            assertUiResultSummary(uiStrippedJl, {
                stream: 'nuke dependent 42',
                imageFallback: 'nuke image fallback',
                richFallback: 'nuke rich fallback',
                result: '47',
                forbiddenResults: ['43']
            });
            expect(outputText(uiStrippedJl.outputs[4] ?? [])).toContain('Exported dimensions/properties table not found');
            await closeJupyterLabNotebook(jlStrippedPage, UI_NOTEBOOK);
            await jlStrippedPage.close();

            // Reopen the stripped notebook in NukeIDE, run fresh and save; the
            // optional metadata must not return and the rest must stay intact.
            await openFileByQuickOpen(page, UI_NOTEBOOK);
            await expect(page.locator('.theia-notebook-main-container')).toBeVisible({ timeout: 60_000 });
            await expect(page.locator('.theia-notebook-cell')).toHaveCount(5);
            await expect.poll(async () => renderedNotebookOutputText(page), { timeout: 60_000 }).toContain('nuke dependent 42');
            await selectTargetInNotebook(page, target);
            await expectToolbarTarget(page, target);
            await clickRunAll(page);
            await confirmFirstRunIfPrompted(page);
            await expect.poll(async () => renderedNotebookOutputText(page), { timeout: 120_000 }).toContain('47');
            await expect.poll(async () => renderedNotebookOutputText(page), { timeout: 60_000 }).toContain('nuke rich fallback');
            await expect
                .poll(async () => renderedNotebookOutputText(page), { timeout: 60_000 })
                .toContain('Exported dimensions/properties table not found');
            await page.waitForTimeout(750);
            await saveNotebook(page);
            await waitForNotebookFile(
                workspace,
                UI_NOTEBOOK,
                (doc) =>
                    doc.cells.length === 5 &&
                    doc.cells[2].source.includes('base * factor + 5') &&
                    notebookOutputText(doc.cells[2]).includes('47') &&
                    notebookOutputText(doc.cells[4]).includes('Exported dimensions/properties table not found'),
                60_000
            );
            const uiFinalValidation = validateAndRecord('direction2-ui-provenance-nuke-final', uiPath);
            const uiFinal = uiFinalValidation.notebook;
            expect(uiFinal.notebook_metadata).not.toHaveProperty('nuke-notebook');
            const expectedUiFinalMetadata = JSON.parse(JSON.stringify(uiStrippedJl.notebook_metadata)) as Record<string, unknown>;
            expect(uiFinal.notebook_metadata).toEqual(expectedUiFinalMetadata);
            expect(uiFinal.cell_ids).toEqual(uiProvenanceCellIds);
            expect(uiFinal.cell_types).toEqual(['code', 'markdown', 'code', 'markdown', 'code']);
            expect(uiFinal.sources.map(normalizeText)).toEqual(uiStrippedJl.sources.map(normalizeText));
            expect(uiFinal.cell_metadata).toEqual(uiStrippedJl.cell_metadata);
            expect(uiFinal.execution_counts).toEqual([1, 2, 3]);
            assertUiResultSummary(uiFinal, {
                stream: 'nuke dependent 42',
                imageFallback: 'nuke image fallback',
                richFallback: 'nuke rich fallback',
                result: '47',
                forbiddenResults: ['43']
            });
            expect(outputText(uiFinal.outputs[4] ?? [])).toContain('Exported dimensions/properties table not found');
            await closeNukeNotebookTab(page, UI_NOTEBOOK);
            expect(
                fs.readFileSync(uiPath, 'utf-8').includes('nuke-notebook'),
                'removed optional provenance must not reappear after the Nuke round trip'
            ).toBe(false);

            const unexpectedPageErrors = filterInteropPageErrors(pageErrors);
            expect(
                unexpectedPageErrors,
                `console/page errors during JupyterLab interoperability run:\n${unexpectedPageErrors.join('\n')}`
            ).toEqual([]);
            const serverErrors = scanNotebookServerErrors(launcher.logs());
            expect(serverErrors, `notebook server errors:\n${serverErrors.join('\n')}`).toEqual([]);

            completed = true;
        } catch (error) {
            if (error instanceof NotebookHarnessPrerequisiteError || error instanceof JupyterLabHarnessPrerequisiteError) {
                skipped = true;
                test.skip(true, error.message);
                return;
            }
            throw error;
        } finally {
            for (const jlPage of jupyterLabPages) {
                if (!jlPage.isClosed()) {
                    await jlPage.close().catch(() => undefined);
                }
            }
            const failed = !completed && !skipped;
            if (jupyterlabServer) {
                if (failed) {
                    await testInfo
                        .attach('jupyterlab-server.log', {
                            body: jupyterlabServer.logs(),
                            contentType: 'text/plain'
                        })
                        .catch(() => undefined);
                }
                await jupyterlabServer.stop().catch((cleanupError) => {
                    console.warn(
                        `[notebook-jupyterlab-interop] JupyterLab cleanup failed: ${
                            cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
                        }`
                    );
                });
            }
            if (sharedRoot && fs.existsSync(sharedRoot)) {
                const filePath = path.join(sharedRoot, 'workspace', UI_NOTEBOOK);
                if (fs.existsSync(filePath)) {
                    await testInfo
                        .attach(UI_NOTEBOOK, {
                            path: filePath,
                            contentType: 'application/json'
                        })
                        .catch(() => undefined);
                }
                if (process.env.NUKE_KEEP_NOTEBOOK_ARTIFACTS === '1') {
                    console.log(`[notebook-jupyterlab-interop] preserved workspace at ${sharedRoot}`);
                } else if (path.basename(sharedRoot).startsWith('nuke-notebook-jupyterlab-workspace-')) {
                    fs.rmSync(sharedRoot, { recursive: true, force: true });
                }
            }
            await testInfo
                .attach('jupyterlab-interop-report.json', {
                    body: JSON.stringify(report, null, 2) + '\n',
                    contentType: 'application/json'
                })
                .catch(() => undefined);
            if (launcher) {
                if (failed) {
                    await testInfo
                        .attach('notebook-server.log', {
                            body: launcher.logs(),
                            contentType: 'text/plain'
                        })
                        .catch(() => undefined);
                    if (pageErrors.length > 0) {
                        await testInfo
                            .attach('notebook-page-errors.txt', {
                                body: pageErrors.join('\n'),
                                contentType: 'text/plain'
                            })
                            .catch(() => undefined);
                    }
                }
                try {
                    const result = await launcher.cleanup({ preserve: failed });
                    if (result.preservedPath) {
                        console.log(`[notebook-jupyterlab-interop] preserved artifacts at ${result.preservedPath}`);
                    }
                } catch (cleanupError) {
                    console.warn(
                        `[notebook-jupyterlab-interop] launcher cleanup failed: ${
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
                        `[notebook-jupyterlab-interop] python target cleanup failed: ${
                            cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
                        }`
                    );
                }
            }
        }
    });
});

// ---------------------------------------------------------------------------
// Portable fixture and semantic assertions
// ---------------------------------------------------------------------------

function filterInteropPageErrors(messages: readonly string[]): string[] {
    return filterPageErrors(messages).filter(
        (message) =>
            // Exact baseline Node deprecation warnings emitted by the plugin
            // host while notebooks load (same triage as the sibling specs).
            !(
                message.includes('plugin-host ERROR') &&
                message.includes('DeprecationWarning') &&
                (message.includes('[DEP0040]') || message.includes('[DEP0205]'))
            ) &&
            // Exact upstream Theia plugin-host assertions observed while Save
            // As replaces an untitled notebook with a file-backed model. Keep
            // this triage strictly to those assertion shapes.
            !/^Error: Assertion failed \(document 'vscode-notebook-cell:[^']+' doesn't exist\)$/.test(message) &&
            !/^Error: Assertion failed \(active editor '[^']+' does not exist\)$/.test(message)
    );
}

function writePortableNotebook(workspace: string, relativePath: string, notebook: Record<string, unknown>): string {
    const filePath = path.join(workspace, relativePath);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(notebook, null, 2) + '\n', 'utf-8');
    return filePath;
}

function writeAnalysisProbeArtifact(workspace: string, relativePath: string): string {
    const filePath = path.join(workspace, relativePath);
    fs.writeFileSync(
        filePath,
        JSON.stringify(
            {
                version: 3,
                name: 'Provenance Probe',
                units: 'cm',
                parameters: { width: 10 },
                datums: [{ id: 'xy', kind: 'XY', name: 'XY' }],
                bodies: [{ id: 'body-1', name: 'Base', label: 'base' }],
                sketches: [],
                features: [],
                curves: []
            },
            null,
            2
        ) + '\n',
        'utf-8'
    );
    return filePath;
}

function normalizeText(value: string): string {
    return value.replace(/\r\n/g, '\n').replace(/\s+$/, '');
}

function outputText(outputs: NotebookOutputSummary[]): string {
    const parts: string[] = [];
    for (const output of outputs) {
        if (output.type === 'stream') {
            parts.push(output.text);
        } else if (output.type === 'display_data' || output.type === 'execute_result') {
            for (const value of Object.values(output.data)) {
                parts.push(typeof value === 'string' ? value : JSON.stringify(value));
            }
        } else if (output.type === 'error') {
            parts.push(`${output.ename}: ${output.evalue}`);
        }
    }
    return parts.join('\n');
}

function findDisplayOutputs(
    outputs: NotebookOutputSummary[],
    mime: string
): Array<Extract<NotebookOutputSummary, { type: 'display_data' | 'execute_result' }>> {
    return outputs.filter(
        (output): output is Extract<NotebookOutputSummary, { type: 'display_data' | 'execute_result' }> =>
            (output.type === 'display_data' || output.type === 'execute_result') &&
            Boolean(output.data && typeof output.data === 'object' && mime in output.data)
    );
}

function assertJLResultSummary(
    notebook: NotebookSummary,
    expected: {
        fallback: string;
        stream: string;
        result: string;
        forbiddenResults: string[];
    }
): void {
    const outputs = notebook.outputs[2] ?? [];
    expect(outputText(outputs)).toContain(expected.stream);
    const imageOutputs = findDisplayOutputs(outputs, 'image/png');
    expect(imageOutputs.length, 'missing PNG display output').toBeGreaterThan(0);
    const imageOutput = imageOutputs[0];
    const bundle = imageOutput.data as Record<string, unknown>;
    expect(String(bundle['image/png'])).toBe(TINY_PNG_BASE64);
    expect(String(bundle['text/plain'])).toContain(expected.fallback);
    const resultTexts = mimeTextValues(outputs, 'text/plain');
    expect(resultTexts).toContain(expected.result);
    for (const forbidden of expected.forbiddenResults) {
        expect(resultTexts).not.toContain(forbidden);
    }
}

function mimeTextValues(outputs: NotebookOutputSummary[], mime: string): string[] {
    const values: string[] = [];
    for (const output of outputs) {
        if (output.type === 'display_data' || output.type === 'execute_result') {
            const value = output.data[mime];
            if (typeof value === 'string') {
                values.push(value);
            } else if (value !== undefined && value !== null) {
                values.push(JSON.stringify(value));
            }
        }
    }
    return values;
}

function assertNukeIdentity(
    notebook: NotebookSummary,
    setupSource: string,
    resultSource: string,
    jupyterlab: JupyterLabInteropRuntime
): void {
    expect(jupyterlab.versions.jupyterlab).toBeTruthy();
    expect(notebook.nbformat).toBe(4);
    expect(notebook.nbformat_minor).toBe(5);
    expect(notebook.cell_ids).toEqual([NUKE_MARKDOWN_CELL_ID, NUKE_SETUP_CELL_ID, NUKE_RESULT_CELL_ID]);
    expect(notebook.cell_types).toEqual(['markdown', 'code', 'code']);
    expect(normalizeText(notebook.sources[0])).toContain('# Nuke origin');
    expect(normalizeText(notebook.sources[0])).toContain('Portable **standard** notebook.');
    expect(normalizeText(notebook.sources[1])).toBe(normalizeText(setupSource));
    expect(normalizeText(notebook.sources[2])).toBe(normalizeText(resultSource));
    expect(notebook.attachments[0]).toEqual({
        'tiny.png': { 'image/png': TINY_PNG_BASE64 }
    });
    assertCellMetadataPreserved(notebook.cell_metadata[0], { tags: ['nuke-md'], custom: { origin: 'nuke' } });
    assertCellMetadataPreserved(notebook.cell_metadata[1], { tags: ['nuke-setup'], custom: { stage: 1 } });
    assertCellMetadataPreserved(notebook.cell_metadata[2], { tags: ['nuke-result'], custom: { stage: 2 } });
    expect(notebook.notebook_metadata.kernelspec).toMatchObject({
        name: 'python3',
        language: 'python'
    });
    expect(notebook.notebook_metadata.language_info).toMatchObject({ name: 'python' });
    expect(notebook.notebook_metadata.custom).toEqual({ origin: 'nuke', preserved: true });
    expect(JSON.stringify(notebook.notebook_metadata)).not.toContain('nuke-notebook');
}

function assertCellMetadataPreserved(actual: Record<string, unknown>, expected: Record<string, unknown>): void {
    for (const [key, value] of Object.entries(expected)) {
        expect(actual[key], `cell metadata key ${key} was not preserved`).toEqual(value);
    }
}

function assertUiNukeIdentity(
    notebook: NotebookSummary,
    expectedIds: string[],
    markdownSource: string,
    setupSource: string,
    resultSource: string,
    jupyterlab: JupyterLabInteropRuntime
): void {
    expect(jupyterlab.versions.jupyterlab).toBeTruthy();
    expect(notebook.nbformat).toBe(4);
    expect(notebook.nbformat_minor).toBe(5);
    expect(notebook.cell_ids).toEqual(expectedIds);
    expect(notebook.cell_types).toEqual(['code', 'markdown', 'code']);
    expect(normalizeText(notebook.sources[0])).toBe(normalizeText(setupSource));
    expect(normalizeText(notebook.sources[1])).toBe(normalizeText(markdownSource));
    expect(normalizeText(notebook.sources[2])).toBe(normalizeText(resultSource));
    expect(notebook.attachments).toEqual([null, null, null]);
    expect(notebook.notebook_metadata.kernelspec).toMatchObject({
        name: 'python3',
        language: 'python'
    });
    expect(notebook.notebook_metadata.language_info).toMatchObject({ name: 'python' });
    expect(JSON.stringify(notebook.notebook_metadata)).not.toContain('nuke-notebook');
}

function assertNukeResultSummary(
    notebook: NotebookSummary,
    expected: {
        stream: string;
        imageFallback: string;
        richFallback: string;
        result: string;
        forbiddenResults: string[];
    }
): void {
    assertResultSummaryAt(notebook, 1, 2, expected);
}

function assertUiResultSummary(
    notebook: NotebookSummary,
    expected: {
        stream: string;
        imageFallback: string;
        richFallback: string;
        result: string;
        forbiddenResults: string[];
    }
): void {
    assertResultSummaryAt(notebook, 0, 2, expected);
}

function assertResultSummaryAt(
    notebook: NotebookSummary,
    setupCellIndex: number,
    resultCellIndex: number,
    expected: {
        stream: string;
        imageFallback: string;
        richFallback: string;
        result: string;
        forbiddenResults: string[];
    }
): void {
    expect(outputText(notebook.outputs[setupCellIndex] ?? [])).toContain('nuke setup 42');
    const outputs = notebook.outputs[resultCellIndex] ?? [];
    expect(outputText(outputs)).toContain(expected.stream);
    expect(outputText(outputs)).toContain(expected.richFallback);

    const imageOutputs = findDisplayOutputs(outputs, 'image/png');
    expect(imageOutputs.length, 'missing image/png rich output').toBeGreaterThan(0);
    const imageBundle = imageOutputs[0].data as Record<string, unknown>;
    expect(String(imageBundle['image/png'])).toBe(TINY_PNG_BASE64);
    expect(String(imageBundle['text/plain'])).toBe(expected.imageFallback);

    const customOutputs = findDisplayOutputs(outputs, RICH_FALLBACK_MIME);
    expect(customOutputs.length, 'missing custom MIME rich output').toBeGreaterThan(0);
    const customBundle = customOutputs[0].data as Record<string, unknown>;
    expect(customBundle[RICH_FALLBACK_MIME]).toEqual({ unknown: [1, 2] });
    expect(String(customBundle['text/plain'])).toBe(expected.richFallback);

    const resultTexts = mimeTextValues(outputs, 'text/plain');
    expect(resultTexts).toContain(expected.result);
    for (const forbidden of expected.forbiddenResults) {
        expect(resultTexts).not.toContain(forbidden);
    }
}

// ---------------------------------------------------------------------------
// JupyterLab UI helpers
// ---------------------------------------------------------------------------

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function openJupyterLabLauncher(page: Page, baseUrl: string): Promise<void> {
    await page.goto(`${baseUrl}/lab`);
    await expect(page.locator('.jp-LauncherCard').first()).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('.jp-LauncherCard[title="Python 3 (ipykernel)"]').first()).toBeVisible({
        timeout: 60_000
    });
}

async function createJupyterLabNotebook(page: Page, fileName: string, filePath: string): Promise<void> {
    await page.locator('.jp-LauncherCard[title="Python 3 (ipykernel)"]').first().click();
    await expect(page.locator('.jp-Notebook')).toHaveCount(1, { timeout: 60_000 });
    await expect(page.locator('.jp-Cell')).toHaveCount(1, { timeout: 30_000 });
    await page.waitForTimeout(500);
    await clickJupyterLabMenuCommand(page, 'File', /Rename Notebook/);
    const dialog = page.locator('.jp-Dialog');
    await expect(dialog).toBeVisible({ timeout: 15_000 });
    const input = dialog.locator('input');
    await input.fill(fileName);
    await dialog.locator('button', { hasText: /^Rename$/ }).click();
    await expect(dialog).toBeHidden({ timeout: 15_000 });
    await expect.poll(() => fs.existsSync(filePath), { timeout: 30_000 }).toBe(true);
    await expect(page.locator('.lm-TabBar-tabLabel', { hasText: fileName })).toBeVisible({ timeout: 15_000 });
    await expect(page).toHaveURL(new RegExp(`${escapeRegExp(fileName)}$`));
}

async function authorJupyterLabNotebook(page: Page, markdownSource: string, setupSource: string, resultSource: string): Promise<void> {
    const firstCell = page.locator('.jp-Cell').first();
    await firstCell.locator('.cm-content').click();
    await page.keyboard.press('Escape');
    await page.keyboard.press('M');
    await expect(page.locator('.jp-MarkdownCell')).toHaveCount(1, { timeout: 10_000 });
    await page.keyboard.press('Enter');
    const markdownEditor = page.locator('.jp-MarkdownCell .cm-content');
    await expect(markdownEditor).toBeVisible({ timeout: 10_000 });
    await markdownEditor.click();
    await page.keyboard.insertText(markdownSource);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);

    await insertJupyterLabCodeCell(page, setupSource);
    await insertJupyterLabCodeCell(page, resultSource);
    await expect(page.locator('.jp-MarkdownCell')).toHaveCount(1, { timeout: 15_000 });
    await expect(page.locator('.jp-CodeCell')).toHaveCount(2, { timeout: 15_000 });
}

async function insertJupyterLabCodeCell(page: Page, source: string): Promise<void> {
    await page.keyboard.press('Escape').catch(() => undefined);
    const before = await page.locator('.jp-CodeCell').count();
    await page.locator('.jp-NotebookPanel-toolbar jp-button[data-command="notebook:insert-cell-below"]').click();
    await expect.poll(async () => await page.locator('.jp-CodeCell').count(), { timeout: 15_000 }).toBe(before + 1);
    const lastCell = page.locator('.jp-CodeCell').last();
    await lastCell.locator('.cm-content').click();
    await page.keyboard.insertText(source);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);
}

async function clickJupyterLabMenuCommand(page: Page, menuLabel: string, itemPattern: RegExp): Promise<void> {
    await page
        .locator('.lm-MenuBar-itemLabel', { hasText: new RegExp(`^${escapeRegExp(menuLabel)}$`) })
        .first()
        .click();
    const item = page.locator('.lm-Menu-itemLabel', { hasText: itemPattern }).first();
    await expect(item).toBeVisible({ timeout: 10_000 });
    await item.click();
}

async function runAllJupyterLabCells(page: Page): Promise<void> {
    await clickJupyterLabMenuCommand(page, 'Run', /^Run All Cells$/);
}

async function restartAndRunAllJupyterLab(page: Page): Promise<void> {
    await clickJupyterLabMenuCommand(page, 'Run', /Restart Kernel and Run All Cells/);
    await page.waitForTimeout(600);
    const dialog = page.locator('.jp-Dialog');
    if (await dialog.isVisible().catch(() => false)) {
        const restart = dialog.locator('button', { hasText: /^Restart$/ }).first();
        if (await restart.isVisible().catch(() => false)) {
            await restart.click();
        } else {
            await dialog.locator('button.jp-mod-accept').first().click();
        }
        await expect(dialog).toBeHidden({ timeout: 15_000 });
    }
}

async function jupyterLabOutputText(page: Page): Promise<string> {
    return (await jupyterLabCellOutputTexts(page)).join('\n');
}

async function jupyterLabCellOutputTexts(page: Page): Promise<string[]> {
    return await page.evaluate(() =>
        Array.from(document.querySelectorAll('.jp-NotebookPanel .jp-OutputArea')).map((element) => element.textContent ?? '')
    );
}

async function saveJupyterLabNotebook(page: Page): Promise<void> {
    const saveButton = page.locator('.jp-NotebookPanel-toolbar jp-button[data-command="docmanager:save"]');
    if (await saveButton.isVisible().catch(() => false)) {
        await saveButton.click();
    } else {
        await page.keyboard.press('Control+S');
    }
}

async function editJupyterLabCodeCell(page: Page, codeCellIndex: number, source: string): Promise<void> {
    const codeCells = page.locator('.jp-Notebook .jp-CodeCell');
    await expect(codeCells).toHaveCount(2, { timeout: 30_000 });
    const editor = codeCells.nth(codeCellIndex).locator('.cm-content');
    await editor.click();
    await page.keyboard.press('Control+A');
    await page.keyboard.insertText(source);
    await page.waitForTimeout(300);
    await page.keyboard.press('Escape');
    await expect
        .poll(async () => await codeCells.nth(codeCellIndex).locator('.cm-content').innerText(), { timeout: 15_000 })
        .toContain(source.split('\n').find((line) => line.trim().length > 0) ?? source);
}

async function openJupyterLabFile(page: Page, baseUrl: string, fileName: string): Promise<void> {
    await page.goto(`${baseUrl}/lab/tree/${encodeURIComponent(fileName)}`);
    await expect(page.locator('.jp-Notebook')).toHaveCount(1, { timeout: 60_000 });
    await expect(page.locator('.jp-NotebookPanel-toolbar')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.lm-TabBar-tabLabel', { hasText: fileName })).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1000);
}

async function closeJupyterLabNotebook(page: Page, fileName: string): Promise<void> {
    await page.keyboard.press('Escape').catch(() => undefined);
    await clickJupyterLabMenuCommand(page, 'File', /^Close Tab$/);
    await page.waitForTimeout(600);
    const dialog = page.locator('.jp-Dialog');
    if (await dialog.isVisible().catch(() => false)) {
        const save = dialog.locator('button', { hasText: /^Save$/ }).first();
        if (await save.isVisible().catch(() => false)) {
            await save.click();
        } else {
            const discard = dialog.locator('button', { hasText: /^Discard$/ }).first();
            if (await discard.isVisible().catch(() => false)) {
                await discard.click();
            }
        }
        await expect(dialog).toBeHidden({ timeout: 15_000 });
    }
    await expect(page.locator('.lm-TabBar-tabLabel', { hasText: fileName })).toHaveCount(0, { timeout: 15_000 });
    await page.waitForTimeout(400);
}

// ---------------------------------------------------------------------------
// NukeIDE native notebook UI helpers
// ---------------------------------------------------------------------------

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

async function saveNotebook(page: Page): Promise<void> {
    await page.locator('#theia-app-shell').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press('Control+S');
}

async function createNukeNotebookViaPalette(page: Page): Promise<void> {
    await invokeNotebookCommand(page, 'New Jupyter Notebook');
    await expect(page.locator('.theia-notebook-main-container')).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('.lm-TabBar-tabLabel', { hasText: /^Untitled-notebook-\d+\.ipynb$/ }).first()).toBeVisible({
        timeout: 30_000
    });
    await expect(page.locator('.theia-notebook-cell')).toHaveCount(1);
    await expect(page.locator('.theia-notebook-cell-editor-container .monaco-editor')).toHaveCount(1);
    await expect(page.locator('.theia-notebook-output')).toHaveCount(0);
    expect(await page.locator('.theia-SaveFileDialog').count()).toBe(0);
}

async function selectNukeCell(page: Page, cellIndex: number): Promise<void> {
    const cell = page.locator('.theia-notebook-cell').nth(cellIndex);
    await expect(cell).toBeVisible({ timeout: 30_000 });
    await cell.hover();
    const marker = cell.locator('.theia-notebook-cell-marker');
    await expect(marker).toBeVisible({ timeout: 10_000 });
    await marker.click();
}

async function replaceNukeCellSource(page: Page, cellIndex: number, source: string): Promise<void> {
    const cell = page.locator('.theia-notebook-cell').nth(cellIndex);
    const editor = cell.locator('.monaco-editor').first();
    await expect(editor).toBeVisible({ timeout: 30_000 });
    const viewLine = editor.locator('.view-line').first();
    await expect(viewLine).toBeVisible({ timeout: 30_000 });
    await viewLine.click();
    await page.keyboard.press('Control+A');
    await page.keyboard.insertText(source);
    await page.waitForTimeout(200);
}

async function addNukeCellAtDivider(page: Page, dividerIndex: number, label: 'Code' | 'Markdown'): Promise<void> {
    const divider = page.locator('.theia-notebook-cell-divider').nth(dividerIndex);
    await expect(divider).toBeAttached({ timeout: 30_000 });
    await divider.hover();
    const button = divider.locator('.theia-notebook-add-cell-button', { hasText: new RegExp(`^${label}$`) });
    await expect(button).toBeVisible({ timeout: 10_000 });
    await button.click();
}

async function authorNukeUiNotebookAfterSave(page: Page, markdownSource: string, resultSource: string): Promise<void> {
    // The saved notebook has one code cell with the setup source. Append a
    // Markdown cell through the cell divider, author it, then append the
    // result code cell below.
    const dividers = page.locator('.theia-notebook-cell-divider');
    await expect(dividers).toHaveCount(2, { timeout: 15_000 });
    await addNukeCellAtDivider(page, 1, 'Markdown');
    await expect(page.locator('.theia-notebook-cell')).toHaveCount(2, { timeout: 15_000 });
    const markdownCell = page.locator('.theia-notebook-cell').nth(1);
    const markdownEditor = markdownCell.locator('.theia-notebook-markdown-editor-container .monaco-editor');
    if (!(await markdownEditor.isVisible().catch(() => false))) {
        const markdownContent = markdownCell.locator('.theia-notebook-markdown-content');
        await expect(markdownContent).toBeVisible({ timeout: 30_000 });
        await markdownContent.dblclick();
    }
    await expect(markdownEditor).toBeVisible({ timeout: 30_000 });
    await replaceNukeCellSource(page, 1, markdownSource);
    await expect(page.locator('.theia-notebook-cell')).toHaveCount(2, { timeout: 15_000 });
    await expect(dividers).toHaveCount(3, { timeout: 15_000 });
    await addNukeCellAtDivider(page, 2, 'Code');
    await expect(page.locator('.theia-notebook-cell')).toHaveCount(3, { timeout: 15_000 });
    await replaceNukeCellSource(page, 2, resultSource);
    await expect(page.locator('.theia-notebook-cell')).toHaveCount(3);
    // The ipynb plugin debounces generated nbformat 4.5 cell ids for newly
    // added cells; let that metadata commit settle before saving.
    await page.waitForTimeout(1200);
}

async function saveUntitledNotebookAs(page: Page, fileName: string): Promise<void> {
    await page.locator('#theia-app-shell').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press('Control+S');
    const dialog = page
        .locator('.dialogOverlay')
        .filter({ has: page.locator('.theia-SaveFileDialog') })
        .last();
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    const field = dialog.locator('.theia-FileNameTextField');
    await expect(field).toBeVisible({ timeout: 15_000 });
    await field.fill(fileName);
    await field.press('End');
    await dialog.locator('.dialogControl button', { hasText: /^Save$/ }).click();
    await expect(dialog).toBeHidden({ timeout: 30_000 });
}

async function insertCadAnalysisProvenance(page: Page, artifactName: string): Promise<void> {
    await invokeNotebookCommand(page, 'CAD: Analyze Model in Notebook');
    const dialog = page
        .locator('.dialogOverlay')
        .filter({ has: page.locator('.theia-FileDialog') })
        .last();
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    const artifactRow = dialog.locator('.theia-TreeNode', { hasText: artifactName }).last();
    await expect(artifactRow).toBeVisible({ timeout: 30_000 });
    await artifactRow.click();
    const accept = dialog.locator('.dialogControl button', { hasText: /^Analyze in Notebook$/ });
    await expect(accept).toBeEnabled({ timeout: 10_000 });
    await accept.click();
    await expect(dialog).toBeHidden({ timeout: 30_000 });
    const overlay = page.locator('.theia-notifications-overlay');
    await expect(overlay).toContainText('Analysis preview', { timeout: 60_000 });
    const preview = overlay.locator('.theia-notification-toasts .theia-notification-list-item', { hasText: 'Analysis preview' }).last();
    const expand = preview.locator('.theia-notification-actions li.expand');
    if (await expand.isVisible().catch(() => false)) {
        await expand.click();
    }
    const insertButton = preview.locator('.theia-notification-buttons button', { hasText: /^Insert/ }).last();
    await expect(insertButton).toBeVisible({ timeout: 10_000 });
    await insertButton.click();
}

function stripOptionalNukeMetadataFromFile(filePath: string): void {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Record<string, unknown>;
    const metadata = raw.metadata as Record<string, unknown> | undefined;
    expect(metadata?.['nuke-notebook'], 'expected optional nuke-notebook metadata before removal').toBeTruthy();
    delete metadata!['nuke-notebook'];
    fs.writeFileSync(filePath, JSON.stringify(raw, null, 2) + '\n', 'utf-8');
}

async function appendLinesToNukeCodeCell(page: Page, codeCellIndex: number, lines: string[]): Promise<void> {
    const editors = page.locator('.theia-notebook-cell-editor-container .monaco-editor');
    await expect(editors).toHaveCount(2, { timeout: 30_000 });
    const editor = editors.nth(codeCellIndex);
    const lastLine = editor.locator('.view-line').last();
    await expect(lastLine).toBeVisible({ timeout: 30_000 });
    await lastLine.click();
    await page.keyboard.press('Control+End');
    for (const line of lines) {
        await page.keyboard.press('Enter');
        if (line.length > 0) {
            await page.keyboard.type(line);
        }
    }
}

async function closeNukeNotebookTab(page: Page, fileName: string): Promise<void> {
    const notebookTab = page.locator('.lm-TabBar-tab', { hasText: fileName }).first();
    await expect(notebookTab).toBeVisible({ timeout: 15_000 });
    await notebookTab.locator('.lm-TabBar-tabCloseIcon').click();
    await expect(page.locator('.theia-notebook-main-container')).toHaveCount(0, { timeout: 30_000 });
    await page.waitForTimeout(500);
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
