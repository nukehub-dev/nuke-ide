import { expect, test, type Locator, type Page } from '@playwright/test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import {
    NotebookHarnessPrerequisiteError,
    assertPlugins,
    ensureNotebookPythonTarget,
    filterPageErrors,
    launchNotebook,
    preflightNotebook,
    readNotebookFile,
    scanNotebookServerErrors,
    writeNotebook,
    writeWorkspaceSettings,
    type NotebookLauncher,
    type NotebookPythonTarget
} from './notebook-launcher';
import {
    KERNEL_BUTTON_PATTERNS,
    confirmFirstRunIfPrompted,
    invokeNotebookCommand,
    renderedNotebookOutputText,
    requireVisibleToolbarButton,
    visibleNotebookContainer,
    waitForTargetRowIndex,
    workbenchToolbarIn
} from './notebook-workbench-helpers';
import { collectErrors, openFileByQuickOpen, waitForWorkbench } from './helpers';

/**
 * Opt-in trusted live ipywidgets evidence.
 *
 * Launches an isolated browser backend and disposable notebook with a saved
 * passive widget summary, runs a cell that displays IntSlider, Checkbox,
 * Dropdown and Button controls with Python observers/callbacks, verifies the
 * explicit opt-in gesture, native control commits, one-callback semantics,
 * Python-originated state updates, busy disabling and no startup execution.
 *
 * Enable with NUKE_NOTEBOOK_E2E=1; the Python target must provide
 * jupyter_client, ipykernel and ipywidgets under isolated `python -I`.
 */

test.skip(
    !process.env.NUKE_NOTEBOOK_E2E,
    'set NUKE_NOTEBOOK_E2E=1 to run the live notebook widget E2E (also needs a built browser bundle, downloaded plugins, and a Python target with jupyter_client/ipykernel/ipywidgets)'
);

const NOTEBOOK_NAME = 'live-widgets.ipynb';
const SAVED_MODEL_ID = 'saved-widget-model';
const REQUIRED_PLUGINS = ['vscode.ipynb', 'vscode.python', 'vscode.builtin-notebook-renderers'];
const CELL_IDS = {
    title: 'widget-md-title',
    widgets: 'widget-code-create',
    probe: 'widget-code-probe',
    pythonUpdate: 'widget-code-python-update',
    busy: 'widget-code-busy'
} as const;

const WIDGET_SOURCE = [
    'import time',
    'import ipywidgets as widgets',
    'from IPython.display import display',
    "log = {'slider': 0, 'checkbox': 0, 'dropdown': 0, 'button': 0}",
    'seen = {}',
    "slider = widgets.IntSlider(value=2, min=0, max=10, step=2, description='Live Level')",
    "checkbox = widgets.Checkbox(value=False, description='Live Enable')",
    "dropdown = widgets.Dropdown(options=[('Water', 'water'), ('Concrete', 'concrete')], value='concrete', description='Live Material')",
    "button = widgets.Button(description='Run Live Callback')",
    'def on_slider(change):',
    "    log['slider'] += 1",
    "    seen['slider'] = change['new']",
    'def on_checkbox(change):',
    "    log['checkbox'] += 1",
    "    seen['checkbox'] = change['new']",
    'def on_dropdown(change):',
    "    log['dropdown'] += 1",
    "    seen['dropdown'] = change['new']",
    'def on_button(_):',
    "    log['button'] += 1",
    '    time.sleep(0.7)',
    "slider.observe(on_slider, names='value')",
    "checkbox.observe(on_checkbox, names='value')",
    "dropdown.observe(on_dropdown, names='value')",
    'button.on_click(on_button)',
    'display(slider, checkbox, dropdown, button)'
].join('\n');

const PROBE_SOURCE = [
    'import json',
    "print('widget-probe', json.dumps(log, sort_keys=True), seen, slider.value, checkbox.value, dropdown.value)"
].join('\n');

const PYTHON_UPDATE_SOURCE = ['slider.value = 8', "print('python-updated', slider.value)"].join('\n');

const BUSY_SOURCE = ['import time', 'time.sleep(2.0)', "print('busy-finished')"].join('\n');

function writeLiveWidgetNotebook(workspace: string): string {
    const savedWidgetState = {
        'application/vnd.jupyter.widget-state+json': {
            version_major: 2,
            version_minor: 0,
            state: {
                [SAVED_MODEL_ID]: {
                    model_module: '@jupyter-widgets/controls',
                    model_name: 'IntSliderModel',
                    model_module_version: '2.0.0',
                    state: {
                        value: 4,
                        min: 0,
                        max: 10,
                        step: 2,
                        description: 'Saved Level',
                        disabled: false
                    }
                }
            }
        }
    };
    return writeNotebook(
        workspace,
        NOTEBOOK_NAME,
        [
            {
                cellType: 'markdown',
                id: CELL_IDS.title,
                source: [
                    '# Live widget opt-in check\n',
                    '\n',
                    'Saved widget state renders passively until explicitly enabled and connected.'
                ]
            },
            {
                cellType: 'code',
                id: CELL_IDS.widgets,
                source: WIDGET_SOURCE,
                metadata: { tags: ['widgets'] },
                execution_count: null,
                outputs: [
                    {
                        output_type: 'display_data',
                        data: {
                            'application/vnd.jupyter.widget-view+json': {
                                version_major: 2,
                                version_minor: 0,
                                model_id: SAVED_MODEL_ID
                            },
                            'text/plain': "IntSlider(value=4, description='Saved Level')"
                        },
                        metadata: {}
                    }
                ]
            },
            {
                cellType: 'code',
                id: CELL_IDS.probe,
                source: PROBE_SOURCE,
                metadata: { tags: ['widgets'] },
                execution_count: null,
                outputs: []
            },
            {
                cellType: 'code',
                id: CELL_IDS.pythonUpdate,
                source: PYTHON_UPDATE_SOURCE,
                metadata: { tags: ['widgets'] },
                execution_count: null,
                outputs: []
            },
            {
                cellType: 'code',
                id: CELL_IDS.busy,
                source: BUSY_SOURCE,
                metadata: { tags: ['widgets'] },
                execution_count: null,
                outputs: []
            }
        ],
        { metadata: { widgets: savedWidgetState } }
    );
}

function hasIsolatedWidgetRuntime(executable: string): boolean {
    const result = spawnSync(executable, ['-I', '-c', 'import jupyter_client, ipykernel, ipywidgets, nbformat; print("ok")'], {
        shell: false,
        encoding: 'utf-8',
        timeout: 30_000
    });
    return result.status === 0 && (result.stdout ?? '').includes('ok');
}

async function selectWorkbenchTarget(page: Page, container: Locator, target: NotebookPythonTarget): Promise<void> {
    const toolbar = workbenchToolbarIn(container).first();
    const kernelButton = await requireVisibleToolbarButton(toolbar, KERNEL_BUTTON_PATTERNS, 'Select Kernel toolbar control');
    await kernelButton.locator.click();
    const input = page.locator('.quick-input-widget input');
    await expect(input, 'kernel picker should open from the Workbench toolbar').toBeVisible({ timeout: 30_000 });
    let index = await waitForTargetRowIndex(page, target, 45_000);
    if (index < 0) {
        await page.keyboard.press('Escape');
        await expect(input).toBeHidden({ timeout: 10_000 });
        await invokeNotebookCommand(page, 'Choose Notebook Environment');
        await expect(input).toBeVisible({ timeout: 30_000 });
        index = await waitForTargetRowIndex(page, target, 60_000);
    }
    if (index < 0) {
        const rows = await page
            .locator('.quick-input-widget .monaco-list-row')
            .allInnerTexts()
            .catch(() => []);
        throw new Error(
            `Python target ${target.executable} was not offered by Select Kernel or Choose Notebook Environment. Rows: ${rows.join(' | ')}`
        );
    }
    const rows = page.locator('.quick-input-widget .monaco-list-row');
    await rows.nth(index).click();
    await expect(input).toBeHidden({ timeout: 10_000 });
}

function codeCell(container: Locator, index: number): Locator {
    return container.locator('.theia-notebook-cell:has(.theia-notebook-cell-editor-container)').nth(index);
}

async function runCodeCell(page: Page, container: Locator, index: number): Promise<void> {
    const cell = codeCell(container, index);
    const runButton = cell.locator('.nuke-notebook-workbench-run-button').first();
    await expect(runButton, `Run button for code cell ${index} should be visible`).toBeVisible({ timeout: 30_000 });
    expect(await runButton.getAttribute('aria-disabled')).not.toBe('true');
    await runButton.click();
    if (index === 0) {
        await confirmFirstRunIfPrompted(page);
    }
}

function liveCard(container: Locator, kind: 'slider' | 'checkbox' | 'dropdown' | 'button'): Locator {
    return container.locator(`.nuke-notebook-live-widget[data-widget-kind="${kind}"]`).first();
}

function knownPluginHostNoise(message: string): boolean {
    return (
        message.includes('plugin-host ERROR') &&
        message.includes('DeprecationWarning') &&
        (message.includes('[DEP0040]') || message.includes('[DEP0205]'))
    );
}

test.describe('live notebook widgets', () => {
    test('requires opt-in, commits each native control once, mirrors Python updates and disables while busy', async ({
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
            if (!hasIsolatedWidgetRuntime(target.executable)) {
                throw new NotebookHarnessPrerequisiteError(
                    'python-packages-failed',
                    'The selected notebook Python target cannot import jupyter_client, ipykernel and ipywidgets under isolated `python -I`; set NUKE_NOTEBOOK_TEST_PYTHON to a target with the notebook widget runtime.'
                );
            }
            launcher = await launchNotebook({
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                pythonTargetPath: target.executable,
                backendCwd: 'workspace',
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    writeWorkspaceSettings(workspace, {
                        'files.autoSave': 'off',
                        'nuke.notebook.interface': 'workbench'
                    });
                    writeLiveWidgetNotebook(workspace);
                }
            });

            const pluginIds = assertPlugins(launcher.stagedPluginsDir, preflight.repoRoot);
            for (const required of REQUIRED_PLUGINS) {
                expect(pluginIds, `required staged plugin ${required} missing`).toContain(required);
            }
            const workspace = launcher.workspace;
            const notebookPath = path.join(workspace, NOTEBOOK_NAME);
            const savedBeforeOpen = fs.readFileSync(notebookPath, 'utf-8');

            await page.goto(launcher.url);
            await waitForWorkbench(page, 120_000);
            await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });

            await openFileByQuickOpen(page, NOTEBOOK_NAME);
            const container = visibleNotebookContainer(page);
            await expect(container).toBeVisible({ timeout: 60_000 });
            await expect(container.locator('.nuke-notebook-workbench-toolbar')).toBeVisible({ timeout: 30_000 });
            await expect(container.locator('.theia-notebook-cell')).toHaveCount(5, { timeout: 30_000 });

            // Saved widget summary is passive/disconnected and nothing executes on open.
            await expect.poll(() => renderedNotebookOutputText(page), { timeout: 60_000 }).toContain('Saved widget · disconnected');
            const outputText = await renderedNotebookOutputText(page);
            expect(outputText).toContain('Pressing or changing these controls has no effect');
            await expect(container.locator('.nuke-notebook-live-widget')).toHaveCount(0);
            expect(fs.readFileSync(notebookPath, 'utf-8')).toBe(savedBeforeOpen);
            const openedDoc = readNotebookFile(workspace, NOTEBOOK_NAME);
            expect(openedDoc.cells[1].execution_count).toBeNull();
            expect(openedDoc.cells[1].outputs?.[0]).toMatchObject({ output_type: 'display_data' });

            await selectWorkbenchTarget(page, container, target);

            // Run only the widget-defining cell.
            await runCodeCell(page, container, 0);
            const optInCards = container.locator('.nuke-notebook-live-widget[data-live-state="opt-in"]');
            await expect(optInCards).toHaveCount(4, { timeout: 60_000 });
            await expect(optInCards.first()).toContainText('Live widgets off');
            await expect(optInCards.first()).toContainText('arbitrary Python callbacks registered by the notebook author');
            await expect(container.locator('.nuke-notebook-live-widget input[type="range"]')).toHaveCount(0);
            await expect(container.locator('.nuke-notebook-live-widget select')).toHaveCount(0);

            // Explicit opt-in gesture enables all four live controls.
            const enableButton = optInCards.first().getByRole('button', { name: 'Enable live controls', exact: true });
            await expect(enableButton).toBeVisible({ timeout: 15_000 });
            await enableButton.click();
            const liveCards = container.locator('.nuke-notebook-live-widget[data-live-state="live"]');
            await expect(liveCards).toHaveCount(4, { timeout: 30_000 });
            await expect(container.locator('.nuke-notebook-live-widget[data-widget-kind="slider"]')).toContainText(
                'Live · changes can run Python'
            );
            await expect(container.locator('.nuke-notebook-live-widget[data-widget-kind="slider"]')).toContainText(
                'make variable/result snapshots stale'
            );

            // Slider commits on keyboard release, not every value tick.
            const sliderInput = liveCard(container, 'slider').locator('input[type="range"]');
            await expect(sliderInput).toBeEnabled({ timeout: 15_000 });
            await expect(sliderInput).toHaveValue('2');
            await sliderInput.focus();
            await page.keyboard.press('ArrowRight');
            await expect(sliderInput).toHaveValue('4');
            await expect(liveCard(container, 'slider').locator('.nuke-notebook-live-widget-status')).toContainText('Live Level set to 4', {
                timeout: 15_000
            });

            const checkboxInput = liveCard(container, 'checkbox').locator('input[type="checkbox"]');
            await expect(checkboxInput).toBeEnabled({ timeout: 15_000 });
            await checkboxInput.check();
            await expect(checkboxInput).toBeChecked();
            await expect(liveCard(container, 'checkbox').locator('.nuke-notebook-live-widget-status')).toContainText(
                'Enable set to checked',
                { timeout: 15_000 }
            );

            const select = liveCard(container, 'dropdown').locator('select');
            await expect(select).toBeEnabled({ timeout: 15_000 });
            await expect(select).toHaveValue('1');
            await select.selectOption('0');
            await expect(select).toHaveValue('0');
            await expect(liveCard(container, 'dropdown').locator('.nuke-notebook-live-widget-status')).toContainText('Material set to', {
                timeout: 15_000
            });

            const button = liveCard(container, 'button').locator('button.nuke-notebook-live-widget-control-button');
            await expect(button).toBeEnabled({ timeout: 15_000 });
            await button.click();
            await expect(liveCard(container, 'button').locator('.nuke-notebook-live-widget-status')).toContainText('clicked', {
                timeout: 15_000
            });
            // The callback is still running in the kernel; competing controls disable
            // until the kernel emits idle for the widget comm message.
            await expect(button).toBeDisabled({ timeout: 5_000 });
            await expect(liveCard(container, 'button').locator('.nuke-notebook-live-widget-reason')).toContainText(
                'Kernel is busy. Controls resume when idle.'
            );
            await expect(button).toBeEnabled({ timeout: 30_000 });

            // A probe cell confirms each Python observer/callback ran exactly once.
            await runCodeCell(page, container, 1);
            await expect.poll(() => renderedNotebookOutputText(page), { timeout: 60_000 }).toContain('widget-probe');
            const probeOutput = await renderedNotebookOutputText(page);
            expect(probeOutput).toContain('{"button": 1, "checkbox": 1, "dropdown": 1, "slider": 1}');
            expect(probeOutput).toContain("'slider': 4");
            expect(probeOutput).toContain("'checkbox': True");
            expect(probeOutput).toContain("'dropdown': 'water'");
            expect(probeOutput).toContain('4 True water');

            // Python-originated trait update flows back into the live control.
            await runCodeCell(page, container, 2);
            await expect.poll(() => renderedNotebookOutputText(page), { timeout: 60_000 }).toContain('python-updated 8');
            await expect(liveCard(container, 'slider').locator('input[type="range"]')).toHaveValue('8', { timeout: 15_000 });

            // Busy kernel disables live controls with an explicit reason; idle restores them.
            await runCodeCell(page, container, 3);
            await expect(liveCard(container, 'slider').locator('.nuke-notebook-live-widget-reason')).toContainText(
                'Kernel is busy. Controls resume when idle.',
                { timeout: 30_000 }
            );
            await expect(liveCard(container, 'slider').locator('input[type="range"]')).toBeDisabled();
            await expect(liveCard(container, 'checkbox').locator('input[type="checkbox"]')).toBeDisabled();
            await expect.poll(() => renderedNotebookOutputText(page), { timeout: 60_000 }).toContain('busy-finished');
            await expect(liveCard(container, 'slider').locator('input[type="range"]')).toBeEnabled({ timeout: 30_000 });

            const unexpectedPageErrors = filterPageErrors(pageErrors).filter((message) => !knownPluginHostNoise(message));
            expect(unexpectedPageErrors, `console/page errors during live widget test:\n${unexpectedPageErrors.join('\n')}`).toEqual([]);
            const serverErrors = scanNotebookServerErrors(launcher.logs()).filter(
                (line) =>
                    !line.includes('Failed to load plugin localization bundles') &&
                    !line.includes('Uncaught Exception:  Error: Child process has been terminated') &&
                    !line.includes('Uncaught Exception:  Error: read ECONNRESET')
            );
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
            if (launcher) {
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
                    await target.cleanup({ preserve: failed });
                } catch {
                    // Best-effort disposable target cleanup.
                }
            }
        }
    });
});
