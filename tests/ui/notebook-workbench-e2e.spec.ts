import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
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
    writeNotebook,
    writeWorkspaceSettings,
    type NotebookDocument,
    type NotebookLauncher,
    type NotebookPythonTarget
} from './notebook-launcher';
import { collectErrors, openFileByQuickOpen, waitForWorkbench } from './helpers';

/**
 * Opt-in real-browser evidence that the default Workbench notebook interface
 * works end to end with native execution.
 *
 * Each launch isolates its workspace/config/plugins and leaves
 * `nuke.notebook.interface` unset so the real default resolves to Workbench.
 * The test verifies toolbar defaults, kernel selection/presentation, real
 * scripted execution, Monaco editing, save validation, and persisted reopen
 * content.
 *
 * Enable with NUKE_NOTEBOOK_E2E=1; see tests/ui/NOTEBOOK_E2E.md.
 */

test.skip(
    !process.env.NUKE_NOTEBOOK_E2E,
    'set NUKE_NOTEBOOK_E2E=1 to run the notebook Workbench E2E (needs a built browser bundle, downloaded plugins, and a Python notebook target)'
);

const NOTEBOOK_NAME = 'workbench-e2e.ipynb';
const CELL_IDS = {
    title: 'workbench-md-title',
    setup: 'workbench-code-setup',
    output: 'workbench-code-output'
} as const;
const SETUP_SOURCE = 'import sys\nworkbench_value = 41\nworkbench_value += 1\nprint("workbench setup", workbench_value, sys.executable)';
const INITIAL_OUTPUT_SOURCE = 'print("workbench initial output", workbench_value, sys.executable)';
const EDITED_OUTPUT_SOURCE = 'print("edited workbench output", 6 * 7)';
const SETUP_OUTPUT_MARKER = 'workbench setup 42';
const INITIAL_OUTPUT_MARKER = 'workbench initial output 42';
const EDITED_OUTPUT_MARKER = 'edited workbench output 42';
const WORKBENCH_TOOLBAR_SELECTOR = '.nuke-notebook-workbench-toolbar';
const STOCK_TOOLBAR_SELECTOR = '.theia-notebook-main-toolbar';
const KERNEL_BUTTON_PATTERNS = [/select\s+kernel/i, /^kernel\b/i];
const RUN_ALL_PATTERN = /\brun\s+all\b/i;

interface ToolbarButtonInfo {
    readonly name: string;
    readonly disabled: boolean;
}

interface PickerSnapshot {
    readonly title: string;
    readonly placeholder: string;
    readonly rows: string[];
}

function writeWorkbenchNotebook(workspace: string): string {
    return writeNotebook(workspace, NOTEBOOK_NAME, [
        {
            cellType: 'markdown',
            id: CELL_IDS.title,
            source: ['# Workbench E2E check\n', '\n', 'Saved passive output and metadata survive rounds.'],
            metadata: { nukeTest: { preserve: 'workbench-title-metadata' } },
            attachments: { 'pixel.png': { 'image/png': 'iVBORw0KGgo=' } }
        },
        {
            cellType: 'code',
            id: CELL_IDS.setup,
            source: SETUP_SOURCE,
            metadata: { tags: ['workbench'], nukeTest: { preserve: 'workbench-setup-metadata' } },
            outputs: [{ output_type: 'stream', name: 'stdout', text: ['saved passive setup output\n'] }],
            execution_count: 3
        },
        {
            cellType: 'code',
            id: CELL_IDS.output,
            source: INITIAL_OUTPUT_SOURCE,
            metadata: { tags: ['workbench'], nukeTest: { preserve: 'workbench-output-metadata' } },
            outputs: [{ output_type: 'stream', name: 'stdout', text: ['saved passive output\n'] }],
            execution_count: 4
        }
    ]);
}

function visibleNotebookContainer(page: Page): Locator {
    return page.locator('.theia-notebook-main-container:visible').first();
}

function workbenchToolbar(container: Locator): Locator {
    return container.locator(WORKBENCH_TOOLBAR_SELECTOR).first();
}

async function accessibleNameOf(locator: Locator): Promise<string> {
    return locator.evaluate((element) => {
        const ariaLabel = element.getAttribute('aria-label');
        if (ariaLabel && ariaLabel.trim()) {
            return ariaLabel.trim().replace(/\s+/g, ' ');
        }
        const labelledBy = element.getAttribute('aria-labelledby');
        if (labelledBy) {
            const text = labelledBy
                .split(/\s+/)
                .map((id) => document.getElementById(id)?.textContent ?? '')
                .join(' ')
                .replace(/\s+/g, ' ')
                .trim();
            if (text) {
                return text;
            }
        }
        return ((element as HTMLElement).innerText || element.textContent || '').replace(/\s+/g, ' ').trim();
    });
}

async function toolbarButtons(toolbar: Locator): Promise<ToolbarButtonInfo[]> {
    const buttons = toolbar.getByRole('button');
    const count = await buttons.count();
    const result: ToolbarButtonInfo[] = [];
    for (let index = 0; index < count; index++) {
        const button = buttons.nth(index);
        if (!(await button.isVisible().catch(() => false))) {
            continue;
        }
        const ariaDisabled = await button.getAttribute('aria-disabled');
        const disabled = (await button.isDisabled().catch(() => false)) || ariaDisabled === 'true';
        result.push({ name: await accessibleNameOf(button), disabled });
    }
    return result;
}

async function requireToolbarButton(
    toolbar: Locator,
    patterns: readonly RegExp[],
    description: string
): Promise<{ locator: Locator; name: string }> {
    const buttons = toolbar.getByRole('button');
    const count = await buttons.count();
    for (let index = 0; index < count; index++) {
        const locator = buttons.nth(index);
        if (!(await locator.isVisible().catch(() => false))) {
            continue;
        }
        const name = await accessibleNameOf(locator);
        if (!patterns.some((pattern) => pattern.test(name))) {
            continue;
        }
        if ((await locator.isDisabled().catch(() => false)) || (await locator.getAttribute('aria-disabled')) === 'true') {
            continue;
        }
        return { locator, name };
    }
    const names = (await toolbarButtons(toolbar)).map((button) => `${button.name}${button.disabled ? ' [disabled]' : ''}`);
    throw new Error(`Workbench toolbar is missing ${description}. Visible buttons: [${names.join(', ')}]`);
}

async function expectWorkbenchToolbar(container: Locator, page: Page): Promise<{ toolbar: Locator; accessibleName: string }> {
    const toolbars = container.locator(WORKBENCH_TOOLBAR_SELECTOR);
    await expect(toolbars, 'expected exactly one Workbench toolbar in the notebook container').toHaveCount(1);
    const toolbar = toolbars.first();
    await expect(toolbar).toBeVisible({ timeout: 30_000 });
    expect(await toolbar.getAttribute('role')).toBe('toolbar');
    const accessibleName = await accessibleNameOf(toolbar);
    expect(accessibleName.length, 'Workbench toolbar must have an accessible name').toBeGreaterThan(0);
    await expect(container.getByRole('toolbar', { name: accessibleName, exact: true })).toHaveCount(1);
    await expect(container.locator(STOCK_TOOLBAR_SELECTOR), 'stock notebook toolbar must be absent in Workbench mode').toHaveCount(0);
    await expect(page.locator(`${STOCK_TOOLBAR_SELECTOR}:visible`)).toHaveCount(0);
    const buttons = await toolbarButtons(toolbar);
    expect(buttons.length, 'Workbench toolbar should expose visible controls').toBeGreaterThan(0);
    return { toolbar, accessibleName };
}

async function renderedNotebookOutputText(page: Page): Promise<string> {
    try {
        const hostTexts = await page.locator('.nuke-notebook-workbench-cell-outputs:visible').allInnerTexts();
        if (hostTexts.length > 0) {
            return hostTexts.join('\n');
        }
    } catch {
        // Host-rendered outputs may be updating.
    }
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
            // Output frame may navigate or detach.
        }
    }
    return parts.join('\n');
}

async function pickerSnapshot(page: Page): Promise<PickerSnapshot> {
    const widget = page.locator('.quick-input-widget');
    const title = await widget
        .locator('.quick-input-title')
        .first()
        .innerText()
        .catch(() => '');
    const placeholder = await widget
        .locator('input')
        .first()
        .getAttribute('placeholder')
        .catch(() => '');
    const rows = await widget
        .locator('.monaco-list-row')
        .allInnerTexts()
        .catch(() => []);
    return {
        title: title.replace(/\s+/g, ' ').trim(),
        placeholder: (placeholder ?? '').replace(/\s+/g, ' ').trim(),
        rows: rows.map((text) => text.replace(/\s+/g, ' ').trim())
    };
}

async function waitForPickerRowIndex(page: Page, target: NotebookPythonTarget, timeoutMs: number): Promise<number> {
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
            // Picker rows may be rebuilding.
        }
        await page.waitForTimeout(250);
    }
    return -1;
}

async function invokePaletteCommand(page: Page, label: string): Promise<void> {
    await page.locator('#theia-app-shell').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press('Control+Shift+P');
    const input = page.locator('.quick-input-widget input');
    await expect(input).toBeVisible({ timeout: 10_000 });
    await input.fill(`>${label}`);
    const row = page.locator('.quick-input-widget .monaco-list-row', { hasText: label }).first();
    await expect(row).toBeVisible({ timeout: 15_000 });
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

interface KernelSelectionEvidence {
    readonly initialButtonName: string;
    readonly route: string;
    readonly snapshots: PickerSnapshot[];
    readonly selectedRow: string;
    readonly selectedKernelButtonName: string;
    readonly selectedButtonNames: string[];
}

async function selectKernelThroughWorkbench(
    page: Page,
    container: Locator,
    target: NotebookPythonTarget
): Promise<KernelSelectionEvidence> {
    const toolbar = workbenchToolbar(container);
    const initial = await requireToolbarButton(toolbar, KERNEL_BUTTON_PATTERNS, 'Select Kernel toolbar control');
    const snapshots: PickerSnapshot[] = [];
    await initial.locator.click();

    const pickerInput = page.locator('.quick-input-widget input');
    await expect(pickerInput, 'kernel picker should open from the Workbench toolbar').toBeVisible({ timeout: 30_000 });

    const stockInput = page.locator('.quick-input-widget input');
    let stockIndex = await waitForPickerRowIndex(page, target, 25_000);
    snapshots.push(await pickerSnapshot(page));
    if (stockIndex >= 0) {
        const rows = page.locator('.quick-input-widget .monaco-list-row');
        const selectedRow = (await rows.nth(stockIndex).innerText()).replace(/\s+/g, ' ').trim();
        await rows.nth(stockIndex).click();
        await expect(stockInput).toBeHidden({ timeout: 10_000 });
        const presentation = await waitForSelectedKernelName(toolbar, target);
        return {
            initialButtonName: initial.name,
            route: 'stock-picker',
            snapshots,
            selectedRow,
            selectedKernelButtonName: presentation.kernelButtonName,
            selectedButtonNames: presentation.selectedButtonNames
        };
    }
    await page.keyboard.press('Escape');
    await expect(stockInput).toBeHidden({ timeout: 10_000 });
    await invokePaletteCommand(page, 'Choose Notebook Environment');
    await expect(pickerInput).toBeVisible({ timeout: 60_000 });
    stockIndex = await waitForPickerRowIndex(page, target, 90_000);
    snapshots.push(await pickerSnapshot(page));
    if (stockIndex < 0) {
        const rows = await page
            .locator('.quick-input-widget .monaco-list-row')
            .allInnerTexts()
            .catch(() => []);
        throw new Error(
            `Python target ${target.executable} was not offered by Select Kernel or Choose Notebook Environment. Picker rows: ${rows.join(' | ')}`
        );
    }
    const rows = page.locator('.quick-input-widget .monaco-list-row');
    const row = rows.nth(stockIndex);
    const selectedRow = (await row.innerText()).replace(/\s+/g, ' ').trim();
    await expect
        .poll(async () => await row.innerText().catch(() => ''), { timeout: 60_000 })
        .not.toContain('Checking')
        .catch(() => undefined);
    await row.click();
    await expect(pickerInput).toBeHidden({ timeout: 10_000 });
    const presentation = await waitForSelectedKernelName(toolbar, target);
    return {
        initialButtonName: initial.name,
        route: 'environment-picker',
        snapshots,
        selectedRow,
        selectedKernelButtonName: presentation.kernelButtonName,
        selectedButtonNames: presentation.selectedButtonNames
    };
}

async function waitForSelectedKernelName(
    toolbar: Locator,
    target: NotebookPythonTarget
): Promise<{ kernelButtonName: string; selectedButtonNames: string[] }> {
    const candidates = [...(target.nameCandidates.length > 0 ? target.nameCandidates : [target.name])];
    const kernelButton = toolbar.locator('button.nuke-notebook-workbench-kernel').first();
    const deadline = Date.now() + 60_000;
    let selectedButtonNames: string[] = [];
    let kernelButtonName = '';
    while (Date.now() < deadline) {
        if (await kernelButton.isVisible().catch(() => false)) {
            selectedButtonNames = (await toolbarButtons(toolbar)).map((button) => button.name);
            kernelButtonName = await accessibleNameOf(kernelButton);
        }
        const hasSelected = kernelButtonName.length > 0 && !KERNEL_BUTTON_PATTERNS[0].test(kernelButtonName);
        const matchesTarget = candidates.some(
            (candidate) => candidate.length > 0 && kernelButtonName.toLowerCase().includes(candidate.toLowerCase())
        );
        if (hasSelected && matchesTarget) {
            return { kernelButtonName, selectedButtonNames };
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error(
        `Workbench kernel toolbar control did not present target ${candidates.join('/')}. ` +
            `Kernel button: "${kernelButtonName}". Toolbar buttons: [${selectedButtonNames.join(', ')}]`
    );
}

async function activateRunAll(page: Page, container: Locator): Promise<{ source: 'toolbar' | 'menu'; name: string }> {
    const toolbar = workbenchToolbar(container);
    const directButtons = toolbar.getByRole('button');
    const directCount = await directButtons.count();
    for (let index = 0; index < directCount; index++) {
        const button = directButtons.nth(index);
        if (!(await button.isVisible().catch(() => false))) {
            continue;
        }
        const name = await accessibleNameOf(button);
        if (!RUN_ALL_PATTERN.test(name)) {
            continue;
        }
        if ((await button.isDisabled().catch(() => false)) || (await button.getAttribute('aria-disabled')) === 'true') {
            continue;
        }
        await button.click();
        return { source: 'toolbar', name };
    }
    const more = await requireToolbarButton(toolbar, [/^more\b/i, /\bmore\b/i], 'More toolbar action');
    await more.locator.click();
    const menu = page.locator('.nuke-notebook-workbench-menu-popup:visible, .p-Menu:visible').last();
    await expect(menu).toBeVisible({ timeout: 10_000 });
    const item = menu.locator('button, .p-Menu-item').filter({ hasText: RUN_ALL_PATTERN }).first();
    await expect(item).toBeVisible({ timeout: 10_000 });
    const name = (await item.innerText()).replace(/\s+/g, ' ').trim();
    await item.click();
    return { source: 'menu', name };
}

async function confirmFirstRunIfPrompted(page: Page): Promise<string | undefined> {
    await page.waitForTimeout(1_200);
    const widget = page.locator('.quick-input-widget');
    if (!(await widget.isVisible().catch(() => false))) {
        return undefined;
    }
    const rows = page.locator('.quick-input-widget .monaco-list-row');
    const texts = await rows.allInnerTexts().catch(() => []);
    const runIndex = texts.findIndex((text) => text.includes('Run with '));
    if (runIndex < 0) {
        return undefined;
    }
    const label = texts[runIndex].replace(/\s+/g, ' ').trim();
    await rows.nth(runIndex).click();
    await expect(page.locator('.quick-input-widget input')).toBeHidden({ timeout: 10_000 });
    return label;
}

async function waitForRenderedOutput(page: Page, expected: string, timeoutMs: number): Promise<string> {
    await expect.poll(() => renderedNotebookOutputText(page), { timeout: timeoutMs }).toContain(expected);
    return renderedNotebookOutputText(page);
}

async function readMonacoText(locator: Locator): Promise<string> {
    return locator.evaluate((element) => (element as HTMLElement).innerText ?? '');
}

async function editSecondCodeCell(page: Page, container: Locator, source: string): Promise<void> {
    const codeCells = container.locator('.theia-notebook-cell:has(.theia-notebook-cell-editor-container)');
    await expect(codeCells).toHaveCount(2, { timeout: 30_000 });
    const editor = codeCells.nth(1).locator('.theia-notebook-cell-editor-container .monaco-editor').first();
    await expect(editor).toBeVisible({ timeout: 30_000 });
    const firstLine = editor.locator('.view-line').first();
    await expect(firstLine).toBeVisible({ timeout: 30_000 });
    await firstLine.click();
    await page.keyboard.press('Control+A');
    await page.keyboard.type(source);
    await expect.poll(async () => (await readMonacoText(editor)).replace(/\s+/g, ' ')).toContain(source.replace(/\s+/g, ' '));
}

async function runSecondCodeCell(container: Locator): Promise<void> {
    const codeCells = container.locator('.theia-notebook-cell:has(.theia-notebook-cell-editor-container)');
    await expect(codeCells).toHaveCount(2, { timeout: 30_000 });
    const runButton = codeCells.nth(1).locator('.nuke-notebook-workbench-run-button').first();
    await expect(runButton).toBeVisible({ timeout: 30_000 });
    expect(await runButton.getAttribute('aria-disabled')).not.toBe('true');
    await runButton.click();
}

async function saveNotebook(page: Page): Promise<void> {
    await page.locator('#theia-app-shell').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press('Control+S');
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

function validateSavedNotebookWithNbformat(pythonExecutable: string, notebookPath: string): string {
    const script = [
        'import nbformat, sys',
        'node = nbformat.read(sys.argv[1], as_version=nbformat.NO_CONVERT)',
        'nbformat.validate(node)',
        'print(f"nbformat {node.nbformat}.{node.nbformat_minor}")'
    ].join('\n');
    const result = spawnSync(pythonExecutable, ['-c', script, notebookPath], {
        shell: false,
        encoding: 'utf-8',
        timeout: 30_000
    });
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
    if (result.error || result.status !== 0) {
        throw new Error(
            `nbformat validation failed for ${notebookPath} using ${pythonExecutable}: ` +
                `${result.error?.message ?? `status ${String(result.status)}`} ${output}`.trim()
        );
    }
    return output;
}

async function closeCleanNotebookTab(page: Page, label: string): Promise<void> {
    const tab = page.locator('.lm-TabBar-tab', { hasText: label }).first();
    await expect(tab).toBeVisible({ timeout: 15_000 });
    await tab.locator('.lm-TabBar-tabCloseIcon').click();
    await expect(page.locator('.lm-TabBar-tab', { hasText: label })).toHaveCount(0, { timeout: 15_000 });
    await expect(page.locator('.theia-notebook-main-container')).toHaveCount(0, { timeout: 15_000 });
}

function isKnownPluginHostDeprecationNoise(message: string): boolean {
    return (
        message.includes('plugin-host ERROR') &&
        message.includes('DeprecationWarning') &&
        (message.includes('[DEP0040]') || message.includes('[DEP0205]'))
    );
}

function filterWorkbenchPageErrors(messages: readonly string[]): string[] {
    return filterPageErrors(messages).filter((message) => !isKnownPluginHostDeprecationNoise(message));
}

function filterWorkbenchServerErrors(logs: string): string[] {
    return scanNotebookServerErrors(logs)
        .filter((line) => !line.includes('Failed to load plugin localization bundles'))
        .filter((line) => !line.includes('Uncaught Exception:  Error: Child process has been terminated'))
        .filter((line) => !line.includes('Uncaught Exception:  Error: read ECONNRESET'));
}

async function recordEvidence(testInfo: TestInfo, name: string, data: unknown): Promise<void> {
    const body = JSON.stringify(data, null, 2) + '\n';
    await testInfo.attach(`${name}.json`, { body, contentType: 'application/json' });
    console.log(`[notebook-workbench-e2e] ${name}: ${JSON.stringify(data)}`);
}

async function captureScreenshot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
    const buffer = await page.screenshot({ animations: 'disabled' });
    await testInfo.attach(name, { body: buffer, contentType: 'image/png' });
}

async function inspectOutlineRunSection(
    container: Locator
): Promise<{ visible: boolean; runSectionVisible: boolean; runTargetMarkers: number }> {
    const toolbar = workbenchToolbar(container);
    const outlineButton = await requireToolbarButton(toolbar, [/^outline$/i, /\boutline\b/i], 'Outline toolbar control');
    const outlinePane = container.locator('.nuke-notebook-workbench-outline-pane');
    // Both panes open by default at wide widths; only click when the pane is closed.
    if (!(await outlinePane.isVisible().catch(() => false))) {
        await outlineButton.locator.click();
    }
    await expect(outlinePane).toBeVisible({ timeout: 30_000 });
    await expect(outlinePane.getByRole('heading', { name: 'Notebook outline' })).toBeVisible({ timeout: 15_000 });
    const runSection = outlinePane.getByRole('button', { name: 'Run Section' });
    await expect(runSection, 'native notebook execution exposes Outline Run Section').toBeVisible({ timeout: 15_000 });
    const result = {
        visible: true,
        runSectionVisible: (await runSection.count()) > 0,
        runTargetMarkers: await outlinePane.locator('.nuke-notebook-workbench-outline-run-target-marker').count()
    };
    const closeButton = await requireToolbarButton(toolbar, [/^outline$/i, /\boutline\b/i], 'Outline toolbar control');
    await closeButton.locator.click();
    await expect(outlinePane).toHaveCount(0, { timeout: 10_000 });
    return result;
}

test('default Workbench interface completes kernel select, run, edit, save, and reopen with native execution', async ({
    page
}, testInfo) => {
    test.setTimeout(360_000);
    let launcher: NotebookLauncher | undefined;
    let target: NotebookPythonTarget | undefined;
    let completed = false;
    let skipped = false;
    const pageErrors = collectErrors(page);

    try {
        const preflight = preflightNotebook();
        const pythonTarget = await ensureNotebookPythonTarget();
        target = pythonTarget;
        const app = await launchNotebook({
            pluginsSourceDir: preflight.pluginsSourceDir,
            repoRoot: preflight.repoRoot,
            pythonTargetPath: pythonTarget.executable,
            testOutputDir: testInfo.outputPath(),
            prepareWorkspace: (workspace) => {
                // Deliberately leave nuke.notebook.interface unset so the
                // default resolves to Workbench.
                writeWorkspaceSettings(workspace, { 'files.autoSave': 'off' });
                writeWorkbenchNotebook(workspace);
            }
        });
        launcher = app;

        const pluginIds = assertPlugins(app.stagedPluginsDir, preflight.repoRoot);
        const workspaceSettingsPath = path.join(app.workspace, '.nuke-ide', 'settings.json');
        const workspaceSettings = JSON.parse(fs.readFileSync(workspaceSettingsPath, 'utf-8')) as Record<string, unknown>;
        expect(workspaceSettings['nuke.notebook.interface'], 'nuke.notebook.interface must remain unset').toBeUndefined();

        const notebookPath = path.join(app.workspace, NOTEBOOK_NAME);
        const originalBytes = fs.readFileSync(notebookPath);
        const expectedExecutableCandidates = [pythonTarget.executable];
        await page.setViewportSize({ width: 1370, height: 950 });
        await page.goto(app.url);
        await waitForWorkbench(page, 120_000);
        await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });
        await openFileByQuickOpen(page, NOTEBOOK_NAME);

        const container = visibleNotebookContainer(page);
        await expect(container).toBeVisible({ timeout: 60_000 });
        await expect(container.locator('.theia-notebook-cell')).toHaveCount(3, { timeout: 30_000 });
        const initialToolbar = await expectWorkbenchToolbar(container, page);
        const initialToolbarButtons = await toolbarButtons(initialToolbar.toolbar);
        await expect(container.locator('.nuke-notebook-workbench-runtime-warning')).toHaveCount(0);
        const outlineRunSection = await inspectOutlineRunSection(container);

        const selection = await selectKernelThroughWorkbench(page, container, pythonTarget);
        const kernelPresentation = {
            initialButtonName: selection.initialButtonName,
            selectedButtonNames: selection.selectedButtonNames,
            inspectorKernelName: await container
                .locator('.nuke-notebook-workbench-inspector-kernel-name')
                .first()
                .innerText()
                .catch(() => '')
        };
        expect(kernelPresentation.inspectorKernelName.length).toBeGreaterThan(0);
        await captureScreenshot(page, testInfo, 'workbench-kernel-selected');

        const runAllSource = await activateRunAll(page, container);
        const firstRunPrompt = await confirmFirstRunIfPrompted(page);
        await waitForRenderedOutput(page, SETUP_OUTPUT_MARKER, 120_000);
        await waitForRenderedOutput(page, INITIAL_OUTPUT_MARKER, 120_000);
        const initialLiveOutput = await renderedNotebookOutputText(page);
        expect(
            expectedExecutableCandidates.some((candidate) => initialLiveOutput.includes(candidate)),
            `live output should name the selected target interpreter (${expectedExecutableCandidates.join(' or ')}); got:\n${initialLiveOutput}`
        ).toBe(true);
        expect(fs.readFileSync(notebookPath), 'execution alone must not rewrite the saved file').toEqual(originalBytes);
        await captureScreenshot(page, testInfo, 'workbench-executed');

        await editSecondCodeCell(page, container, EDITED_OUTPUT_SOURCE);
        await runSecondCodeCell(container);
        await waitForRenderedOutput(page, EDITED_OUTPUT_MARKER, 120_000);
        const editedLiveOutput = await renderedNotebookOutputText(page);
        await page.waitForTimeout(750);

        await saveNotebook(page);
        const saved = await waitForNotebookFile(
            app.workspace,
            NOTEBOOK_NAME,
            (doc) =>
                doc.cells[2]?.source === EDITED_OUTPUT_SOURCE &&
                doc.cells[2]?.execution_count !== null &&
                notebookOutputText(doc.cells[2]).includes(EDITED_OUTPUT_MARKER) &&
                notebookOutputText(doc.cells[1]).includes(SETUP_OUTPUT_MARKER),
            60_000
        );
        expect(saved.nbformat).toBe(4);
        expect(saved.nbformat_minor).toBe(5);
        expect(saved.cells.map((cell) => cell.id)).toEqual([CELL_IDS.title, CELL_IDS.setup, CELL_IDS.output]);
        expect(saved.cells.map((cell) => cell.cell_type)).toEqual(['markdown', 'code', 'code']);
        expect(saved.cells[0].source).toContain('# Workbench E2E check');
        expect(saved.cells[0].metadata.nukeTest).toEqual({ preserve: 'workbench-title-metadata' });
        expect(saved.cells[0].attachments?.['pixel.png']?.['image/png']).toBe('iVBORw0KGgo=');
        expect(saved.metadata.nukeTest).toEqual({ preserve: 'notebook-metadata' });
        expect(saved.cells[1].source).toBe(SETUP_SOURCE);
        expect(saved.cells[1].metadata).toMatchObject({
            tags: ['workbench'],
            nukeTest: { preserve: 'workbench-setup-metadata' }
        });
        expect(typeof saved.cells[1].execution_count).toBe('number');
        expect(notebookOutputText(saved.cells[1])).toContain(SETUP_OUTPUT_MARKER);
        expect(
            expectedExecutableCandidates.some((candidate) => notebookOutputText(saved.cells[1]).includes(candidate)),
            'saved setup output should name the selected target interpreter'
        ).toBe(true);
        expect(saved.cells[2].source).toBe(EDITED_OUTPUT_SOURCE);
        expect(saved.cells[2].metadata).toMatchObject({
            tags: ['workbench'],
            nukeTest: { preserve: 'workbench-output-metadata' }
        });
        expect(typeof saved.cells[2].execution_count).toBe('number');
        expect(notebookOutputText(saved.cells[2])).toContain(EDITED_OUTPUT_MARKER);
        expect(notebookOutputText(saved.cells[2])).not.toContain(INITIAL_OUTPUT_MARKER);
        const nbformatValidation = validateSavedNotebookWithNbformat(pythonTarget.executable, notebookPath);
        expect(nbformatValidation).toContain('nbformat 4.5');
        await captureScreenshot(page, testInfo, 'workbench-saved');

        await closeCleanNotebookTab(page, NOTEBOOK_NAME);
        await page.waitForTimeout(400);
        await openFileByQuickOpen(page, NOTEBOOK_NAME);
        const reopenedContainer = visibleNotebookContainer(page);
        await expect(reopenedContainer).toBeVisible({ timeout: 60_000 });
        await expect(reopenedContainer.locator('.theia-notebook-cell')).toHaveCount(3, { timeout: 30_000 });
        const reopenedToolbar = await expectWorkbenchToolbar(reopenedContainer, page);
        const reopenedToolbarButtons = await toolbarButtons(reopenedToolbar.toolbar);
        const reopenedOutput = await waitForRenderedOutput(page, EDITED_OUTPUT_MARKER, 60_000);
        expect(reopenedOutput).toContain(SETUP_OUTPUT_MARKER);
        expect(reopenedOutput).toContain(EDITED_OUTPUT_MARKER);
        const reopenedEditors = reopenedContainer.locator('.theia-notebook-cell-editor-container .monaco-editor');
        await expect(reopenedEditors).toHaveCount(2, { timeout: 30_000 });
        await expect
            .poll(async () => (await readMonacoText(reopenedEditors.nth(1))).replace(/\s+/g, ' '))
            .toContain(EDITED_OUTPUT_SOURCE.replace(/\s+/g, ' '));
        await captureScreenshot(page, testInfo, 'workbench-reopened');

        await recordEvidence(testInfo, 'workbench-e2e-evidence', {
            stagedPluginIds: pluginIds,
            workspaceSettings,
            defaultInterfaceUnset: true,
            outlineRunSection,
            workbenchToolbar: {
                visible: true,
                role: await reopenedToolbar.toolbar.getAttribute('role'),
                accessibleName: reopenedToolbar.accessibleName,
                initialButtons: initialToolbarButtons,
                reopenedButtons: reopenedToolbarButtons
            },
            kernelSelection: selection,
            kernelPresentation,
            execution: {
                runAllSource,
                firstRunPrompt,
                initialLiveOutput,
                editedLiveOutput
            },
            savedNotebook: {
                nbformat: saved.nbformat,
                nbformat_minor: saved.nbformat_minor,
                nbformatValidation,
                cellIds: saved.cells.map((cell) => cell.id),
                cellTypes: saved.cells.map((cell) => cell.cell_type),
                executionCounts: [saved.cells[1].execution_count, saved.cells[2].execution_count],
                setupOutput: notebookOutputText(saved.cells[1]),
                editedSource: saved.cells[2].source,
                editedOutput: notebookOutputText(saved.cells[2])
            },
            reopened: {
                toolbarVisible: true,
                output: reopenedOutput,
                sourceRenderedInMonaco: true
            }
        });

        await page.waitForTimeout(500);
        const unexpectedPageErrors = filterWorkbenchPageErrors(pageErrors);
        expect(unexpectedPageErrors, `unexpected console/page errors:\n${unexpectedPageErrors.join('\n')}`).toEqual([]);
        const serverErrors = filterWorkbenchServerErrors(app.logs());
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
        if (failed) {
            try {
                if (launcher) {
                    await testInfo.attach('notebook-workbench-e2e-server.log', {
                        body: launcher.logs(),
                        contentType: 'text/plain'
                    });
                }
                if (pageErrors.length > 0) {
                    await testInfo.attach('notebook-workbench-e2e-page-errors.txt', {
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
                    console.log(`[notebook-workbench-e2e] preserved artifacts at ${result.preservedPath}`);
                }
            } catch (cleanupError) {
                console.warn(
                    `[notebook-workbench-e2e] cleanup failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`
                );
            }
        }
        if (target) {
            try {
                await target.cleanup({ preserve: failed && process.env.NUKE_KEEP_NOTEBOOK_ARTIFACTS === '1' });
            } catch (cleanupError) {
                console.warn(
                    `[notebook-workbench-e2e] python target cleanup failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`
                );
            }
        }
    }
});
