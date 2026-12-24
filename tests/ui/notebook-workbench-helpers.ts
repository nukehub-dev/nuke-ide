import { expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import {
    NUKE_KEEP_NOTEBOOK_ARTIFACTS_ENV,
    filterPageErrors,
    readNotebookFile,
    scanNotebookServerErrors,
    selectTargetRowIndex,
    writeNotebook,
    writeWorkspaceSettings,
    type NotebookDocument,
    type NotebookProfileLauncher,
    type NotebookPythonTarget
} from './notebook-profile-launcher';
import { openFileByQuickOpen, runCommand } from './helpers';

/**
 * Scoped helpers for the notebook Workbench browser spec.
 *
 * The product contract exercised here: the Workbench toolbar root has class
 * `nuke-notebook-workbench-toolbar`, `role="toolbar"` with an explicit
 * accessible name, and real `<button>` controls with accessible labels
 * ("Outline", "Code", "Markdown", "Run All", "Run Section", "More",
 * "Select Kernel" / kernel name, "Results", "Add") or equivalent descriptive
 * names. Overflow menus use `role="menu"` / `role="menuitem"` (or Theia's
 * `.p-Menu`), preserve focus return, and never use native `title` hints.
 */

export const WORKBENCH_NOTEBOOK = 'transmission.ipynb';
export const WORKBENCH_SECOND_NOTEBOOK = 'comparison.ipynb';
export const WORKBENCH_SHIELDING_NOTEBOOK = 'shielding-study.ipynb';
export const WORKBENCH_MATERIALS_CSV = 'materials.csv';
export const WORKBENCH_INTERFACE_PREFERENCE = 'nuke.notebook.interface';
export const WORKBENCH_COLOR_THEME_PREFERENCE = 'workbench.colorTheme';
export const WORKBENCH_EVIDENCE_DIR_ENV = 'NUKE_WORKBENCH_EVIDENCE_DIR';
export const WORKBENCH_TOOLBAR_SELECTOR = '.nuke-notebook-workbench-toolbar';
export const STOCK_TOOLBAR_SELECTOR = '.theia-notebook-main-toolbar';
export const NOTEBOOK_CONTAINER_SELECTOR = '.theia-notebook-main-container';

export const WORKBENCH_SAVED_OUTPUT_TEXT = 'loaded Concrete (saved)';
export const WORKBENCH_RUN_OUTPUT_LINES = ['loaded Concrete 0.15', 'transmission 0.7408'] as const;

export const WORKBENCH_CELL_IDS = {
    title: 'wb-md-title',
    loadHeading: 'wb-md-load',
    loadCode: 'wb-code-load',
    compareHeading: 'wb-md-compare',
    compareCode: 'wb-code-compare',
    observations: 'wb-md-observations'
} as const;

export const WORKBENCH_REQUIRED_STOCK_ACTIONS = ['Code', 'Markdown', 'Run All', 'Clear All Outputs', 'Select Kernel'] as const;
export const WORKBENCH_NUKE_ACTIONS = ['Outline', 'Results', 'Run Section', 'Inspect'] as const;
export type WorkbenchActionLabel = (typeof WORKBENCH_REQUIRED_STOCK_ACTIONS)[number] | (typeof WORKBENCH_NUKE_ACTIONS)[number];

export const MORE_BUTTON_PATTERNS: readonly RegExp[] = [/^more\b/i, /\bmore\b/i];
export const ACTIONS_BUTTON_PATTERNS: readonly RegExp[] = [/^actions\b/i];
export const KERNEL_BUTTON_PATTERNS: readonly RegExp[] = [/select\s+kernel/i, /^kernel\b/i];
export const ACTION_PATTERNS = {
    code: [/^code$/i, /\badd code\b/i, /\bcode cell\b/i],
    markdown: [/^markdown$/i, /\badd markdown\b/i, /\bmarkdown cell\b/i],
    runAll: [/^run all$/i, /\brun\s+all\b/i],
    clearAllOutputs: [/^clear all outputs$/i, /\bclear\s+all\s+outputs\b/i],
    selectKernel: KERNEL_BUTTON_PATTERNS,
    outline: [/^outline$/i, /\boutline\b/i],
    results: [/^results$/i, /\bresults\b/i],
    runSection: [/^run section$/i, /\brun\s+(?:notebook\s+)?section\b/i],
    inspect: [/^inspect$/i, /\binspect\b/i],
    add: [/^add(?:\s+cell)?$/i, /^add\b/i]
} as const;

/** Seed the realistic six-cell study notebook used across the Workbench spec. */
export function writeWorkbenchSixCellNotebook(workspace: string, relativePath = WORKBENCH_NOTEBOOK): string {
    return writeNotebook(
        workspace,
        relativePath,
        [
            {
                cellType: 'markdown',
                id: WORKBENCH_CELL_IDS.title,
                source: [
                    '# Gamma shielding study\n',
                    '\n',
                    'Compare the fraction of photons transmitted through two materials at the same thickness.'
                ],
                metadata: { nukeTest: { preserve: 'workbench-title-metadata' } },
                attachments: { 'shield.png': { 'image/png': 'iVBORw0KGgo=' } }
            },
            {
                cellType: 'markdown',
                id: WORKBENCH_CELL_IDS.loadHeading,
                source: '## Load the model',
                metadata: { nukeTest: { preserve: 'workbench-load-heading-metadata' } }
            },
            {
                cellType: 'code',
                id: WORKBENCH_CELL_IDS.loadCode,
                source: 'material = "Concrete"\nattenuation = 0.15\nprint("loaded", material, attenuation)',
                metadata: { tags: ['workbench'], nukeTest: { preserve: 'workbench-load-metadata' } },
                outputs: [{ output_type: 'stream', name: 'stdout', text: ['loaded Concrete (saved)\n'] }],
                execution_count: 4
            },
            {
                cellType: 'markdown',
                id: WORKBENCH_CELL_IDS.compareHeading,
                source: '## Compare shields',
                metadata: { nukeTest: { preserve: 'workbench-compare-heading-metadata' } }
            },
            {
                cellType: 'code',
                id: WORKBENCH_CELL_IDS.compareCode,
                source:
                    'thickness = 2.0\n' +
                    'transmission = 2.718281828459045 ** (-attenuation * thickness)\n' +
                    'print("transmission", round(transmission, 4))',
                metadata: { tags: ['workbench'], nukeTest: { preserve: 'workbench-compare-metadata' } },
                outputs: [],
                execution_count: null
            },
            {
                cellType: 'markdown',
                id: WORKBENCH_CELL_IDS.observations,
                source: ['## Observations\n', '\n', 'Illustrative inputs only.'],
                metadata: { nukeTest: { preserve: 'workbench-observations-metadata' } }
            }
        ],
        { metadata: { nukeTest: { preserve: 'workbench-notebook-metadata' } } }
    );
}

/** Write the small illustrative CSV paired with the scientific Workbench fixture. */
export function writeWorkbenchMaterialsCsv(workspace: string): string {
    const filePath = path.join(workspace, WORKBENCH_MATERIALS_CSV);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, 'material,illustrative_rate\nConcrete,0.15\nSteel,0.46\n', 'utf-8');
    return filePath;
}

/**
 * Write a six-cell scientific notebook with a real saved Plotly MIME bundle
 * (101 samples per series) and plain-text fallback. It is generated here from
 * the illustrative coefficients instead of depending on local study files.
 */
export function writeWorkbenchShieldingStudyNotebook(workspace: string, relativePath = WORKBENCH_SHIELDING_NOTEBOOK): string {
    const depth = Array.from({ length: 101 }, (_, index) => (index * 20) / 100);
    const series = (name: string, rate: number) => ({
        mode: 'lines',
        name,
        type: 'scatter',
        x: depth,
        y: depth.map((x) => 100 * Math.exp(-rate * x))
    });
    const bundle = {
        data: [series('Concrete', 0.15), series('Steel', 0.46)],
        layout: {
            title: 'Transmission',
            xaxis: { title: 'Thickness (cm)' },
            yaxis: { title: 'Transmission (%)' }
        }
    };
    return writeNotebook(
        workspace,
        relativePath,
        [
            {
                cellType: 'markdown',
                id: 'study',
                source: [
                    '# Gamma shielding study\n',
                    '\n',
                    'Compare the fraction of photons transmitted through two materials at the same thickness.'
                ]
            },
            { cellType: 'markdown', id: 'load', source: '## Load the model' },
            {
                cellType: 'code',
                id: 'inputs',
                source:
                    'import csv, math\n' +
                    'from IPython.display import display\n' +
                    'with open("materials.csv", encoding="utf-8") as f:\n' +
                    '    mu = {r["material"]: float(r["illustrative_rate"]) for r in csv.DictReader(f)}\n' +
                    'print(mu)',
                outputs: [
                    {
                        output_type: 'stream',
                        name: 'stdout',
                        text: ["{'Concrete': 0.15, 'Steel': 0.46}\n"]
                    }
                ],
                execution_count: 1
            },
            { cellType: 'markdown', id: 'comparison', source: '## Compare shields' },
            {
                cellType: 'code',
                id: 'plot',
                source:
                    'limit = 20\n' +
                    'depth = [i * limit / 100 for i in range(101)]\n' +
                    'lines = [{"name": k, "type": "scatter", "mode": "lines", "x": depth,\n' +
                    '          "y": [100 * math.exp(-v * x) for x in depth]} for k, v in mu.items()]\n' +
                    'axes = {"title": "Transmission", "xaxis": {"title": "Thickness (cm)"},\n' +
                    '        "yaxis": {"title": "Transmission (%)"}}\n' +
                    'summary = ", ".join(f"{s[\'name\']} {s[\'y\'][-1]:.3f}%" for s in lines)\n' +
                    'display({"application/vnd.plotly.v1+json": {"data": lines, "layout": axes},\n' +
                    '         "text/plain": f"At {limit} cm: {summary}"}, raw=True)',
                outputs: [
                    {
                        output_type: 'display_data',
                        data: {
                            'application/vnd.plotly.v1+json': bundle,
                            'text/plain': ['At 20 cm: Concrete 4.979%, Steel 0.010%']
                        },
                        metadata: {}
                    }
                ],
                execution_count: 2
            },
            {
                cellType: 'markdown',
                id: 'notes',
                source: ['## Observations\n', '\n', 'Illustrative coefficients for interface testing only.']
            }
        ],
        { metadata: { nukeTest: { preserve: 'shielding-study-metadata' } } }
    );
}

/** Write a plain notebook carrying reviewed, namespaced recipe provenance metadata. */
export function writeWorkbenchProvenanceNotebook(workspace: string, relativePath = 'input-review.ipynb'): string {
    return writeNotebook(
        workspace,
        relativePath,
        [
            { cellType: 'markdown', id: 'input-title', source: '# Input review' },
            { cellType: 'markdown', id: 'input-section', source: '## OpenMC statepoint' },
            {
                cellType: 'code',
                id: 'input-code',
                source: 'print("review ready")',
                outputs: [{ output_type: 'stream', name: 'stdout', text: ['review ready\n'] }],
                execution_count: 1
            }
        ],
        {
            metadata: {
                'nuke-notebook': {
                    version: 1,
                    provenance: {
                        schemaVersion: 1,
                        recipeId: 'openmc-statepoint',
                        recipeVersion: '1',
                        title: 'Statepoint review',
                        origin: 'OpenMC',
                        artifactKind: 'openmc-statepoint',
                        artifactPath: 'run/statepoint.h5'
                    }
                }
            }
        }
    );
}

/**
 * Copy the reviewed parameterized shielding recipe example into the workspace.
 * Its optional declared metadata is separate from the plain study example,
 * whose plain `limit = 20` must never become a control.
 */
export function writeWorkbenchParameterizedNotebook(workspace: string, relativePath = 'parameterized-shielding.ipynb'): string {
    const source = path.resolve('tests/ui/fixtures/parameterized-shielding-study.ipynb');
    const destination = path.join(workspace, relativePath);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(source, destination);
    return destination;
}

/** Copy the float parameter probe with a min/step grid for control consistency checks. */
export function writeWorkbenchFloatParameterizedNotebook(workspace: string, relativePath = 'float-parameterized.ipynb'): string {
    const source = path.resolve('tests/ui/fixtures/float-parameterized-study.ipynb');
    const destination = path.join(workspace, relativePath);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(source, destination);
    return destination;
}

/** Copy the boundary/legacy integer parameter probe for keyboard and slider steps. */
export function writeWorkbenchBoundaryParameterizedNotebook(workspace: string, relativePath = 'boundary-parameterized.ipynb'): string {
    const source = path.resolve('tests/ui/fixtures/boundary-parameterized-study.ipynb');
    const destination = path.join(workspace, relativePath);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(source, destination);
    return destination;
}

const TRANSPARENT_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+X5f5WQAAAABJRU5ErkJggg==';

/**
 * Write a repeated heading/code/saved-output/document sequence for output
 * alignment checks across long notebooks. Unique stream markers let the test
 * pair each painted host output with its source card.
 */
export function writeWorkbenchLongNotebook(workspace: string, relativePath: string, sectionCount = 12): string {
    const cells: Array<Record<string, unknown>> = [];
    for (let index = 1; index <= sectionCount; index++) {
        cells.push({
            cellType: 'markdown',
            id: `long-heading-${index}`,
            source: `## Section ${index}`
        });
        cells.push({
            cellType: 'code',
            id: `long-code-${index}`,
            source: `value = ${index}\nprint("marker-${index}-" + str(value * 2))`,
            outputs: [
                {
                    output_type: 'stream',
                    name: 'stdout',
                    text: [`marker-${index}-${index * 2}\n`]
                }
            ],
            execution_count: index
        });
        if (index % 3 === 0) {
            cells.push({
                cellType: 'markdown',
                id: `long-prose-${index}`,
                source: `Observation ${index} with **formatted** text and a [link](https://example.invalid/).`
            });
            cells.push({
                cellType: 'code',
                id: `long-image-${index}`,
                source: `print("image-marker-${index}")\n# tiny saved image`,
                outputs: [
                    {
                        output_type: 'display_data',
                        data: {
                            'image/png': TRANSPARENT_PNG_BASE64,
                            'text/plain': [`image output ${index}`]
                        },
                        metadata: {}
                    }
                ],
                execution_count: index
            });
        }
    }
    return writeNotebook(workspace, relativePath, cells as never, {
        metadata: { nukeTest: { preserve: 'long-workbench-notebook' } }
    });
}

export interface WorkbenchWorkspaceSettingsOptions {
    readonly mode?: 'classic' | 'workbench';
    readonly theme?: string;
    readonly extra?: Record<string, unknown>;
}

/** Write isolated workspace settings with autosave off by default. */
export function writeWorkbenchWorkspaceSettings(workspace: string, options: WorkbenchWorkspaceSettingsOptions = {}): void {
    const updates: Record<string, unknown> = { 'files.autoSave': 'off', ...(options.extra ?? {}) };
    if (options.mode !== undefined) {
        updates[WORKBENCH_INTERFACE_PREFERENCE] = options.mode;
    }
    if (options.theme !== undefined) {
        updates[WORKBENCH_COLOR_THEME_PREFERENCE] = options.theme;
    }
    writeWorkspaceSettings(workspace, updates);
}

/** Remove the interface preference while preserving the rest of the settings file. */
export function removeWorkbenchInterfacePreference(workspace: string): void {
    const settingsPath = path.join(workspace, '.nuke-ide', 'settings.json');
    let parsed: Record<string, unknown> = {};
    if (fs.existsSync(settingsPath)) {
        const raw = JSON.parse(fs.readFileSync(settingsPath, 'utf-8')) as unknown;
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
            parsed = raw as Record<string, unknown>;
        }
    }
    delete parsed[WORKBENCH_INTERFACE_PREFERENCE];
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    fs.writeFileSync(settingsPath, JSON.stringify(parsed, null, 2) + '\n', 'utf-8');
}

export function notebookContainers(page: Page): Locator {
    return page.locator(NOTEBOOK_CONTAINER_SELECTOR);
}

export function visibleNotebookContainer(page: Page): Locator {
    return page.locator(`${NOTEBOOK_CONTAINER_SELECTOR}:visible`).first();
}

export function workbenchToolbars(page: Page): Locator {
    return page.locator(WORKBENCH_TOOLBAR_SELECTOR);
}

export function stockToolbars(page: Page): Locator {
    return page.locator(STOCK_TOOLBAR_SELECTOR);
}

export function workbenchToolbarIn(container: Locator): Locator {
    return container.locator(WORKBENCH_TOOLBAR_SELECTOR);
}

export function stockToolbarIn(container: Locator): Locator {
    return container.locator(STOCK_TOOLBAR_SELECTOR);
}

/** Explicit author-provided accessible name (aria-label/aria-labelledby only). */
export async function explicitAccessibleName(locator: Locator): Promise<string> {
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
        return '';
    });
}

/** Accessible name approximation including text fallback, used for buttons/menu items. */
export async function accessibleNameOf(locator: Locator): Promise<string> {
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

export interface ToolbarButtonSnapshot {
    name: string;
    ariaLabel: string | null;
    title: string | null;
    tagName: string;
    role: string | null;
    tabIndex: number;
    disabled: boolean;
    ariaDisabled: string | null;
    ariaExpanded: string | null;
    ariaHaspopup: string | null;
    width: number;
    height: number;
    left: number;
    right: number;
    top: number;
    bottom: number;
    text: string;
}

export interface ToolbarInspection {
    buttons: ToolbarButtonSnapshot[];
    roleButtonsNonButton: string[];
    focusableNonButtons: string[];
    titleCount: number;
    tabIndexZeroCount: number;
}

export async function inspectToolbar(toolbar: Locator): Promise<ToolbarInspection> {
    return toolbar.evaluate((root) => {
        const isVisible = (element: Element): boolean => {
            const rect = element.getBoundingClientRect();
            const style = window.getComputedStyle(element);
            return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
        };
        const nameOf = (element: Element): string => {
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
        };
        const describe = (element: Element): string => {
            const html = element as HTMLElement;
            const name = nameOf(element);
            return `${element.tagName.toLowerCase()}${name ? ` "${name}"` : ''}${html.id ? `#${html.id}` : ''}`;
        };
        const buttons = Array.from(root.querySelectorAll('button'))
            .filter(isVisible)
            .map((element) => {
                const rect = element.getBoundingClientRect();
                const ariaDisabled = element.getAttribute('aria-disabled');
                return {
                    name: nameOf(element),
                    ariaLabel: element.getAttribute('aria-label'),
                    title: element.getAttribute('title'),
                    tagName: element.tagName,
                    role: element.getAttribute('role'),
                    tabIndex: (element as HTMLElement).tabIndex,
                    disabled: (element as HTMLButtonElement).disabled || ariaDisabled === 'true',
                    ariaDisabled,
                    ariaExpanded: element.getAttribute('aria-expanded'),
                    ariaHaspopup: element.getAttribute('aria-haspopup'),
                    width: rect.width,
                    height: rect.height,
                    left: rect.left,
                    right: rect.right,
                    top: rect.top,
                    bottom: rect.bottom,
                    text: ((element as HTMLElement).innerText || element.textContent || '').replace(/\s+/g, ' ').trim()
                } satisfies ToolbarButtonSnapshot;
            });
        const roleButtons = Array.from(root.querySelectorAll('[role="button"]'))
            .filter(isVisible)
            .filter((element) => element.tagName !== 'BUTTON')
            .map(describe);
        const focusableNonButtons = Array.from(root.querySelectorAll('[tabindex]'))
            .filter((element) => element !== root && isVisible(element))
            .filter((element) => !['BUTTON', 'A', 'INPUT', 'SELECT', 'TEXTAREA'].includes(element.tagName))
            .map(describe);
        const titleCount = Array.from(root.querySelectorAll('[title]')).length;
        const tabIndexZeroCount = Array.from(root.querySelectorAll('[tabindex="0"]')).filter(
            (element) => element === root || isVisible(element)
        ).length;
        return { buttons, roleButtonsNonButton: roleButtons, focusableNonButtons, titleCount, tabIndexZeroCount };
    });
}

export interface FoundButton {
    readonly locator: Locator;
    readonly name: string;
}

export async function isButtonEnabled(locator: Locator): Promise<boolean> {
    return locator.evaluate((element) => {
        if ((element as HTMLButtonElement).disabled) {
            return false;
        }
        if (element.getAttribute('aria-disabled') === 'true') {
            return false;
        }
        return true;
    });
}

export async function findVisibleToolbarButton(
    toolbar: Locator,
    patterns: readonly RegExp[],
    options: { enabledOnly?: boolean } = {}
): Promise<FoundButton | undefined> {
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
        if (options.enabledOnly !== false && !(await isButtonEnabled(locator))) {
            continue;
        }
        return { locator, name };
    }
    return undefined;
}

export async function requireVisibleToolbarButton(
    toolbar: Locator,
    patterns: readonly RegExp[],
    description: string,
    options: { enabledOnly?: boolean } = {}
): Promise<FoundButton> {
    const found = await findVisibleToolbarButton(toolbar, patterns, options);
    if (!found) {
        const inspection = await inspectToolbar(toolbar);
        const names = inspection.buttons.map((button) => `${button.name || '(unnamed)'}${button.disabled ? ' [disabled]' : ''}`);
        throw new Error(`Workbench toolbar is missing ${description}. Visible buttons: [${names.join(', ')}]`);
    }
    return found;
}

export interface WorkbenchToolbarInvariants {
    readonly toolbar: Locator;
    readonly accessibleName: string;
}

/** Assert the structural, accessible, and naming invariants of the Workbench toolbar. */
export async function expectWorkbenchToolbarInvariants(container: Locator, page: Page): Promise<WorkbenchToolbarInvariants> {
    const toolbarRoots = workbenchToolbarIn(container);
    await expect(toolbarRoots, 'each notebook editor must have exactly one workbench toolbar').toHaveCount(1);
    const toolbar = toolbarRoots.first();
    await expect(toolbar).toBeVisible({ timeout: 30_000 });
    expect(await toolbar.getAttribute('role'), 'workbench toolbar root must have role="toolbar"').toBe('toolbar');
    const accessibleName = await explicitAccessibleName(toolbar);
    expect(accessibleName, 'workbench toolbar root must have an explicit accessible name (aria-label/aria-labelledby)').not.toBe('');
    await expect(container.getByRole('toolbar', { name: accessibleName, exact: true })).toHaveCount(1);
    await expect(stockToolbarIn(container), 'stock Theia notebook toolbar must not be duplicated in Workbench mode').toHaveCount(0);
    await expect(page.locator(`${STOCK_TOOLBAR_SELECTOR}:visible`)).toHaveCount(0);
    const inspection = await inspectToolbar(toolbar);
    expect(inspection.buttons.length, 'workbench toolbar should expose visible controls').toBeGreaterThan(0);
    for (const button of inspection.buttons) {
        expect(button.tagName, `toolbar control "${button.name || '(unnamed)'}" must be a real <button>`).toBe('BUTTON');
        expect(
            button.name.length,
            `toolbar control ${button.tagName}${button.title ? ` title="${button.title}"` : ''} needs an accessible name`
        ).toBeGreaterThan(0);
        expect(button.title, `toolbar control "${button.name}" must not use a native title attribute`).toBeNull();
    }
    expect(
        inspection.roleButtonsNonButton,
        `toolbar controls with role=button must be real <button> elements, got: ${inspection.roleButtonsNonButton.join(', ')}`
    ).toEqual([]);
    expect(
        inspection.focusableNonButtons,
        `toolbar must not use focusable div/span controls: ${inspection.focusableNonButtons.join(', ')}`
    ).toEqual([]);
    expect(inspection.titleCount, 'workbench toolbar must not contain native title attributes; use the shared Tooltip').toBe(0);
    const tabStops = inspection.buttons.filter((button) => !button.disabled && button.tabIndex === 0);
    expect(tabStops.length, 'workbench toolbar must have exactly one Tab stop (roving tabindex)').toBe(1);
    expect(inspection.tabIndexZeroCount, 'workbench toolbar must expose exactly one tabindex=0 control').toBe(1);
    const geometry = await container.evaluate((containerEl, selector) => {
        const toolbarEl = containerEl.querySelector(selector) as HTMLElement | null;
        if (!toolbarEl) {
            return {
                ok: false,
                reason: 'toolbar missing',
                toolbarInsideContainer: false,
                toolbarHorizontalOverflow: false,
                clipped: [] as string[]
            };
        }
        const containerRect = containerEl.getBoundingClientRect();
        const toolbarRect = toolbarEl.getBoundingClientRect();
        const buttons = Array.from(toolbarEl.querySelectorAll('button')).filter((element) => {
            const rect = element.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
        });
        const clipped = buttons
            .filter((element) => {
                const rect = element.getBoundingClientRect();
                return (
                    rect.left < toolbarRect.left - 1 ||
                    rect.right > toolbarRect.right + 1 ||
                    rect.top < toolbarRect.top - 1 ||
                    rect.bottom > toolbarRect.bottom + 1
                );
            })
            .map((element) => (element.getAttribute('aria-label') || element.textContent || '').trim());
        return {
            ok: true,
            reason: '',
            toolbarInsideContainer: toolbarRect.left >= containerRect.left - 1 && toolbarRect.right <= containerRect.right + 1,
            toolbarHorizontalOverflow: toolbarEl.scrollWidth > toolbarEl.clientWidth + 1,
            clipped
        };
    }, WORKBENCH_TOOLBAR_SELECTOR);
    expect(geometry.ok, `workbench toolbar root missing: ${geometry.reason}`).toBe(true);
    expect(geometry.toolbarInsideContainer, 'workbench toolbar must stay inside the notebook editor container').toBe(true);
    expect(geometry.toolbarHorizontalOverflow, 'workbench toolbar must not scroll horizontally').toBe(false);
    expect(geometry.clipped, `toolbar controls clipped outside toolbar: ${geometry.clipped.join(', ')}`).toEqual([]);
    return { toolbar, accessibleName };
}

export function visibleMenus(page: Page): Locator {
    // Scope to actual popup menus. Theia's persistent application chrome can
    // include role="menu" containers that are always visible.
    return page.locator('.nuke-notebook-workbench-menu-popup:visible, .nuke-action-menu-popup:visible, .p-Menu:visible');
}

export function visibleMenuItems(page: Page): Locator {
    return page.locator('.nuke-notebook-workbench-menu-item:visible, .p-Menu-item:visible, .nuke-action-menu-item:visible');
}

export async function waitForVisibleMenu(page: Page): Promise<Locator> {
    const menu = visibleMenus(page).last();
    await expect(menu).toBeVisible({ timeout: 10_000 });
    return menu;
}

export async function waitForNoVisibleMenu(page: Page): Promise<void> {
    await expect(visibleMenus(page)).toHaveCount(0, { timeout: 10_000 });
}

export async function visibleMenuItemNames(page: Page): Promise<string[]> {
    const items = visibleMenuItems(page);
    const count = await items.count();
    const names: string[] = [];
    for (let index = 0; index < count; index++) {
        const locator = items.nth(index);
        if (!(await locator.isVisible().catch(() => false))) {
            continue;
        }
        const name = await accessibleNameOf(locator);
        if (name) {
            names.push(name);
        }
    }
    return names;
}

export async function isMenuItemEnabled(locator: Locator): Promise<boolean> {
    return locator.evaluate((element) => {
        if ((element as HTMLButtonElement).disabled) {
            return false;
        }
        if (element.getAttribute('aria-disabled') === 'true') {
            return false;
        }
        return !element.classList.contains('p-mod-disabled') && !element.classList.contains('disabled');
    });
}

export interface FoundMenuItem {
    readonly locator: Locator;
    readonly name: string;
}

export async function findVisibleMenuItem(
    page: Page,
    patterns: readonly RegExp[],
    options: { enabledOnly?: boolean } = {}
): Promise<FoundMenuItem | undefined> {
    const items = visibleMenuItems(page);
    const count = await items.count();
    for (let index = 0; index < count; index++) {
        const locator = items.nth(index);
        if (!(await locator.isVisible().catch(() => false))) {
            continue;
        }
        const name = await accessibleNameOf(locator);
        if (!name || !patterns.some((pattern) => pattern.test(name))) {
            continue;
        }
        if (options.enabledOnly !== false && !(await isMenuItemEnabled(locator))) {
            continue;
        }
        return { locator, name };
    }
    return undefined;
}

export interface OpenedMenu {
    readonly trigger: FoundButton;
    readonly menu: Locator;
}

export async function openMoreMenu(page: Page, container: Locator): Promise<OpenedMenu> {
    const toolbar = workbenchToolbarIn(container).first();
    const trigger = await requireVisibleToolbarButton(toolbar, MORE_BUTTON_PATTERNS, 'a "More" toolbar action');
    await trigger.locator.click();
    const menu = await waitForVisibleMenu(page);
    return { trigger, menu };
}

export interface ReachableActions {
    readonly direct: string[];
    readonly menu: string[];
    readonly all: string[];
    readonly openedMenus: string[];
}

/** Collect toolbar button names plus actions inside any opened overflow menus. */
export async function collectReachableToolbarActions(page: Page, container: Locator): Promise<ReachableActions> {
    const toolbar = workbenchToolbarIn(container).first();
    const inspection = await inspectToolbar(toolbar);
    const direct = inspection.buttons.map((button) => button.name).filter((name) => name.length > 0);
    const menuNames: string[] = [];
    const openedMenus: string[] = [];
    const triggerPatternSets: readonly (readonly RegExp[])[] = [MORE_BUTTON_PATTERNS, ACTIONS_BUTTON_PATTERNS, ACTION_PATTERNS.add];
    const clickedTriggerNames = new Set<string>();
    for (const patterns of triggerPatternSets) {
        const trigger = await findVisibleToolbarButton(toolbar, patterns, { enabledOnly: true });
        if (!trigger || clickedTriggerNames.has(trigger.name)) {
            continue;
        }
        clickedTriggerNames.add(trigger.name);
        await trigger.locator.click();
        if ((await visibleMenus(page).count()) === 0) {
            continue;
        }
        await waitForVisibleMenu(page);
        openedMenus.push(trigger.name);
        menuNames.push(...(await visibleMenuItemNames(page)));
        await page.keyboard.press('Escape');
        await waitForNoVisibleMenu(page);
    }
    const unique = (values: readonly string[]): string[] => Array.from(new Set(values));
    return { direct, menu: unique(menuNames), all: unique([...direct, ...menuNames]), openedMenus };
}

export function actionLabelMatches(label: WorkbenchActionLabel, name: string): boolean {
    switch (label) {
        case 'Code':
            return /\bcode\b/i.test(name) && !/clear\s+all\s+outputs/i.test(name);
        case 'Markdown':
            return /\bmarkdown\b/i.test(name);
        case 'Run All':
            return /\brun\s+all\b/i.test(name);
        case 'Clear All Outputs':
            return /\bclear\s+all\s+outputs\b/i.test(name);
        case 'Select Kernel':
            return /\bselect\s+kernel\b/i.test(name);
        case 'Outline':
            return /\boutline\b/i.test(name);
        case 'Results':
            return /\bresults\b/i.test(name);
        case 'Run Section':
            return /\brun\s+(?:notebook\s+)?section\b/i.test(name);
        case 'Inspect':
            return /\binspect\b/i.test(name);
    }
}

export function patternsForActionLabel(label: WorkbenchActionLabel): readonly RegExp[] {
    switch (label) {
        case 'Code':
            return ACTION_PATTERNS.code;
        case 'Markdown':
            return ACTION_PATTERNS.markdown;
        case 'Run All':
            return ACTION_PATTERNS.runAll;
        case 'Clear All Outputs':
            return ACTION_PATTERNS.clearAllOutputs;
        case 'Select Kernel':
            return ACTION_PATTERNS.selectKernel;
        case 'Outline':
            return ACTION_PATTERNS.outline;
        case 'Results':
            return ACTION_PATTERNS.results;
        case 'Run Section':
            return ACTION_PATTERNS.runSection;
        case 'Inspect':
            return ACTION_PATTERNS.inspect;
    }
}

export interface ClearAllOutputsInspection {
    readonly present: boolean;
    readonly disabled: boolean;
    readonly reasonText: string;
    readonly invocable: boolean;
    readonly cellCountAfterAttempt?: number;
}

/**
 * On an empty notebook, check that Clear All Outputs is either absent (stock
 * `when` visibility hides it) or disabled with an accessible reason and not
 * invocable from the menu.
 */
export async function inspectClearAllOutputsOnEmptyNotebook(page: Page, container: Locator): Promise<ClearAllOutputsInspection> {
    const toolbar = workbenchToolbarIn(container).first();
    const before = await cellKindCounts(container);
    const triggerSets: readonly (readonly RegExp[])[] = [MORE_BUTTON_PATTERNS, ACTIONS_BUTTON_PATTERNS, ACTION_PATTERNS.add];
    for (const triggerPatterns of triggerSets) {
        const trigger = await findVisibleToolbarButton(toolbar, triggerPatterns, { enabledOnly: true });
        if (!trigger) {
            continue;
        }
        await trigger.locator.click();
        if ((await visibleMenus(page).count()) === 0) {
            continue;
        }
        await waitForVisibleMenu(page);
        const item = await findVisibleMenuItem(page, ACTION_PATTERNS.clearAllOutputs, { enabledOnly: false });
        if (!item) {
            await page.keyboard.press('Escape');
            await waitForNoVisibleMenu(page);
            continue;
        }
        const details = await item.locator.evaluate((element) => {
            const describedBy = element.getAttribute('aria-describedby');
            const describedByText = describedBy
                ? describedBy
                      .split(/\s+/)
                      .map((id) => document.getElementById(id)?.textContent ?? '')
                      .join(' ')
                      .replace(/\s+/g, ' ')
                      .trim()
                : '';
            const ariaDisabled = element.getAttribute('aria-disabled');
            const nativeDisabled = (element as HTMLButtonElement).disabled === true;
            const classDisabled = element.classList.contains('p-mod-disabled') || element.classList.contains('disabled');
            return {
                ariaDisabled,
                nativeDisabled,
                classDisabled,
                ariaDescription: (element.getAttribute('aria-description') ?? '').trim(),
                describedByText,
                text: ((element as HTMLElement).innerText || element.textContent || '').replace(/\s+/g, ' ').trim()
            };
        });
        const disabled = details.ariaDisabled === 'true' || details.nativeDisabled || details.classDisabled;
        if (disabled) {
            // A disabled action must stay inert even if a user attempts to invoke it.
            await item.locator.evaluate((element) => (element as HTMLElement).click());
            await page.waitForTimeout(250);
        }
        if ((await visibleMenus(page).count()) > 0) {
            await page.keyboard.press('Escape');
            await waitForNoVisibleMenu(page).catch(() => undefined);
        }
        const after = await cellKindCounts(container);
        const notebookStillVisible = await container.isVisible().catch(() => false);
        const invocable = !disabled || !notebookStillVisible || after.total !== before.total;
        const reasonText = [details.ariaDescription, details.describedByText].filter(Boolean).join(' ');
        return {
            present: true,
            disabled,
            reasonText,
            invocable,
            cellCountAfterAttempt: after.total
        };
    }
    return { present: false, disabled: false, reasonText: '', invocable: false };
}

export function actionReachable(label: WorkbenchActionLabel, names: readonly string[]): boolean {
    return names.some((name) => actionLabelMatches(label, name));
}

export async function expectReachableActions(
    page: Page,
    container: Locator,
    labels: readonly WorkbenchActionLabel[],
    contextLabel: string
): Promise<ReachableActions> {
    const reachable = await collectReachableToolbarActions(page, container);
    for (const label of labels) {
        expect(
            actionReachable(label, reachable.all),
            `${contextLabel}: action "${label}" must be reachable via the toolbar or its overflow menu. ` +
                `Direct: [${reachable.direct.join(', ')}]; menu: [${reachable.menu.join(', ')}]`
        ).toBe(true);
    }
    return reachable;
}

export interface ActivatedAction {
    readonly source: 'toolbar' | 'menu';
    readonly name: string;
    readonly via?: string;
}

/** Activate a toolbar action directly or through the Add/More overflow menu. */
export async function activateToolbarAction(
    page: Page,
    container: Locator,
    patterns: readonly RegExp[],
    options: { key?: 'Enter' | 'Space' } = {}
): Promise<ActivatedAction> {
    const toolbar = workbenchToolbarIn(container).first();
    const direct = await findVisibleToolbarButton(toolbar, patterns, { enabledOnly: true });
    if (direct) {
        if (options.key) {
            await direct.locator.focus();
            await page.keyboard.press(options.key);
        } else {
            await direct.locator.click();
        }
        return { source: 'toolbar', name: direct.name };
    }
    for (const triggerPatterns of [ACTION_PATTERNS.add, MORE_BUTTON_PATTERNS, ACTIONS_BUTTON_PATTERNS]) {
        const trigger = await findVisibleToolbarButton(toolbar, triggerPatterns, { enabledOnly: true });
        if (!trigger) {
            continue;
        }
        await trigger.locator.click();
        if ((await visibleMenus(page).count()) === 0) {
            continue;
        }
        await waitForVisibleMenu(page);
        const item = await findVisibleMenuItem(page, patterns, { enabledOnly: true });
        if (!item) {
            await page.keyboard.press('Escape');
            await waitForNoVisibleMenu(page);
            continue;
        }
        if (options.key) {
            await item.locator.focus();
            await page.keyboard.press(options.key);
        } else {
            await item.locator.click();
        }
        await waitForNoVisibleMenu(page).catch(() => undefined);
        return { source: 'menu', name: item.name, via: trigger.name };
    }
    const reachable = await collectReachableToolbarActions(page, container);
    throw new Error(`Workbench toolbar action not reachable: direct [${reachable.direct.join(', ')}], menu [${reachable.menu.join(', ')}]`);
}

export async function cellKindCounts(container: Locator): Promise<{ total: number; code: number; markdown: number }> {
    return container.evaluate((element) => {
        const cells = Array.from(element.querySelectorAll('.theia-notebook-cell'));
        let code = 0;
        let markdown = 0;
        for (const cell of cells) {
            if (cell.querySelector('.theia-notebook-cell-editor-container')) {
                code++;
            } else if (cell.querySelector('.theia-notebook-markdown-content, .theia-notebook-markdown-editor-container')) {
                markdown++;
            }
        }
        return { total: cells.length, code, markdown };
    });
}

export interface MeasuredControl {
    name: string;
    tagName: string;
    role: string | null;
    tabIndex: number;
    ariaLabel: string | null;
    title: string | null;
    disabled: boolean;
    width: number;
    height: number;
    left: number;
    right: number;
    clipped: boolean;
}

export interface ToolbarMetricsSample {
    viewportWidth: number;
    viewportHeight: number;
    documentClientWidth: number;
    documentScrollWidth: number;
    bodyScrollWidth: number;
    documentOverflowSuppressed: boolean;
    horizontalDocumentOverflow: boolean;
    containerWidth: number;
    containerHeight: number;
    containerScrollWidth: number;
    containerClientWidth: number;
    horizontalContainerOverflow: boolean;
    toolbarVisible: boolean;
    toolbarWidth: number;
    toolbarHeight: number;
    toolbarLeft: number;
    toolbarRight: number;
    toolbarTop: number;
    toolbarBottom: number;
    toolbarScrollWidth: number;
    toolbarClientWidth: number;
    horizontalToolbarOverflow: boolean;
    toolbarInsideContainer: boolean;
    controls: MeasuredControl[];
    controlOverflowCount: number;
    cellCount: number;
    cellListVisible: boolean;
    firstCellTop: number | null;
    firstCellObscured: boolean;
}

/** Measure toolbar/container geometry and visible controls at the current viewport. */
export async function collectToolbarMetrics(
    container: Locator,
    toolbarSelector: string,
    controlSelector: string
): Promise<ToolbarMetricsSample> {
    return container.evaluate(
        (containerEl, args) => {
            const isVisible = (element: Element): boolean => {
                const rect = element.getBoundingClientRect();
                const style = window.getComputedStyle(element);
                return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
            };
            const nameOf = (element: Element): string => {
                const ariaLabel = element.getAttribute('aria-label');
                if (ariaLabel && ariaLabel.trim()) {
                    return ariaLabel.trim().replace(/\s+/g, ' ');
                }
                const text = ((element as HTMLElement).innerText || element.textContent || '').replace(/\s+/g, ' ').trim();
                if (text) {
                    return text;
                }
                if (element.querySelector('.codicon-ellipsis') || element.classList.contains('codicon-ellipsis')) {
                    return 'overflow';
                }
                return element.id || element.tagName.toLowerCase();
            };
            const toolbarEl = containerEl.querySelector(args.toolbarSelector) as HTMLElement | null;
            const containerRect = containerEl.getBoundingClientRect();
            const documentElement = document.documentElement;
            const body = document.body;
            const htmlStyle = window.getComputedStyle(documentElement);
            const bodyStyle = window.getComputedStyle(body);
            const documentOverflowSuppressed =
                bodyStyle.overflowX === 'hidden' ||
                bodyStyle.overflowX === 'clip' ||
                htmlStyle.overflowX === 'hidden' ||
                htmlStyle.overflowX === 'clip';
            const rawDocumentOverflow = documentElement.scrollWidth > window.innerWidth + 1 || body.scrollWidth > window.innerWidth + 1;
            const result: ToolbarMetricsSample = {
                viewportWidth: window.innerWidth,
                viewportHeight: window.innerHeight,
                documentClientWidth: documentElement.clientWidth,
                documentScrollWidth: documentElement.scrollWidth,
                bodyScrollWidth: body.scrollWidth,
                documentOverflowSuppressed,
                horizontalDocumentOverflow: rawDocumentOverflow && !documentOverflowSuppressed,
                containerWidth: containerRect.width,
                containerHeight: containerRect.height,
                containerScrollWidth: containerEl.scrollWidth,
                containerClientWidth: containerEl.clientWidth,
                horizontalContainerOverflow: containerEl.scrollWidth > containerEl.clientWidth + 1,
                toolbarVisible: !!toolbarEl && isVisible(toolbarEl),
                toolbarWidth: 0,
                toolbarHeight: 0,
                toolbarLeft: 0,
                toolbarRight: 0,
                toolbarTop: 0,
                toolbarBottom: 0,
                toolbarScrollWidth: 0,
                toolbarClientWidth: 0,
                horizontalToolbarOverflow: false,
                toolbarInsideContainer: false,
                controls: [],
                controlOverflowCount: 0,
                cellCount: 0,
                cellListVisible: false,
                firstCellTop: null,
                firstCellObscured: false
            };
            if (toolbarEl) {
                const toolbarRect = toolbarEl.getBoundingClientRect();
                result.toolbarWidth = toolbarRect.width;
                result.toolbarHeight = toolbarRect.height;
                result.toolbarLeft = toolbarRect.left;
                result.toolbarRight = toolbarRect.right;
                result.toolbarTop = toolbarRect.top;
                result.toolbarBottom = toolbarRect.bottom;
                result.toolbarScrollWidth = toolbarEl.scrollWidth;
                result.toolbarClientWidth = toolbarEl.clientWidth;
                result.horizontalToolbarOverflow = toolbarEl.scrollWidth > toolbarEl.clientWidth + 1;
                result.toolbarInsideContainer = toolbarRect.left >= containerRect.left - 1 && toolbarRect.right <= containerRect.right + 1;
                const controls = Array.from(toolbarEl.querySelectorAll(args.controlSelector)).filter(isVisible);
                result.controls = controls.map((element) => {
                    const rect = element.getBoundingClientRect();
                    const ariaDisabled = element.getAttribute('aria-disabled');
                    return {
                        name: nameOf(element),
                        tagName: element.tagName,
                        role: element.getAttribute('role'),
                        tabIndex: (element as HTMLElement).tabIndex,
                        ariaLabel: element.getAttribute('aria-label'),
                        title: element.getAttribute('title'),
                        disabled: (element as HTMLButtonElement).disabled === true || ariaDisabled === 'true',
                        width: rect.width,
                        height: rect.height,
                        left: rect.left,
                        right: rect.right,
                        clipped:
                            rect.left < toolbarRect.left - 1 ||
                            rect.right > toolbarRect.right + 1 ||
                            rect.top < toolbarRect.top - 1 ||
                            rect.bottom > toolbarRect.bottom + 1
                    };
                });
                result.controlOverflowCount = result.controls.filter((control) => control.clipped).length;
            }
            const cells = Array.from(containerEl.querySelectorAll('.theia-notebook-cell'));
            result.cellCount = cells.length;
            const cellList = containerEl.querySelector('.theia-notebook-cell-list');
            result.cellListVisible = !!cellList && isVisible(cellList);
            const firstCell = cells[0];
            if (firstCell) {
                const firstRect = firstCell.getBoundingClientRect();
                result.firstCellTop = firstRect.top;
                result.firstCellObscured = !!toolbarEl && firstRect.top < toolbarEl.getBoundingClientRect().bottom - 1;
            }
            return result;
        },
        { toolbarSelector, controlSelector }
    );
}

export function expectWorkbenchLayoutHealthy(metrics: ToolbarMetricsSample, contextLabel: string): void {
    expect(metrics.toolbarVisible, `${contextLabel}: toolbar must be visible`).toBe(true);
    expect(metrics.toolbarWidth, `${contextLabel}: toolbar must have positive width`).toBeGreaterThan(0);
    expect(metrics.toolbarHeight, `${contextLabel}: toolbar must have positive height`).toBeGreaterThan(0);
    expect(metrics.horizontalDocumentOverflow, `${contextLabel}: document must not overflow horizontally`).toBe(false);
    expect(metrics.horizontalContainerOverflow, `${contextLabel}: notebook container must not overflow horizontally`).toBe(false);
    expect(metrics.horizontalToolbarOverflow, `${contextLabel}: toolbar must not scroll horizontally`).toBe(false);
    expect(metrics.toolbarInsideContainer, `${contextLabel}: toolbar must fit inside the notebook container`).toBe(true);
    expect(metrics.controlOverflowCount, `${contextLabel}: toolbar controls must not be clipped outside the toolbar`).toBe(0);
    expect(metrics.cellCount, `${contextLabel}: notebook cells must remain rendered`).toBeGreaterThan(0);
    expect(metrics.cellListVisible, `${contextLabel}: notebook cell list must remain visible`).toBe(true);
    expect(metrics.firstCellObscured, `${contextLabel}: toolbar must not obscure the first notebook cell`).toBe(false);
}

export async function focusRovingTabStop(toolbar: Locator): Promise<boolean> {
    return toolbar.evaluate((root) => {
        const isVisible = (element: Element): boolean => {
            const rect = element.getBoundingClientRect();
            const style = window.getComputedStyle(element);
            return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
        };
        const buttons = Array.from(root.querySelectorAll('button')).filter(isVisible);
        const stop = buttons.find((button) => button.tabIndex === 0) ?? buttons[0];
        if (!stop) {
            return false;
        }
        stop.focus();
        return document.activeElement === stop;
    });
}

export interface ActiveToolbarControl {
    inside: boolean;
    name: string;
    tagName: string;
    index: number;
    totalEnabled: number;
    enabledNames: string[];
}

export async function activeToolbarControl(toolbar: Locator): Promise<ActiveToolbarControl> {
    return toolbar.evaluate((root) => {
        const isVisible = (element: Element): boolean => {
            const rect = element.getBoundingClientRect();
            const style = window.getComputedStyle(element);
            return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
        };
        const nameOf = (element: Element): string => {
            const ariaLabel = element.getAttribute('aria-label');
            if (ariaLabel && ariaLabel.trim()) {
                return ariaLabel.trim().replace(/\s+/g, ' ');
            }
            const text = ((element as HTMLElement).innerText || element.textContent || '').replace(/\s+/g, ' ').trim();
            return text;
        };
        const buttons = Array.from(root.querySelectorAll('button')).filter(isVisible);
        const enabled = buttons.filter(
            (button) => !(button as HTMLButtonElement).disabled && button.getAttribute('aria-disabled') !== 'true'
        );
        const active = document.activeElement;
        const index = active ? enabled.indexOf(active as HTMLButtonElement) : -1;
        return {
            inside: !!active && root.contains(active),
            name: active ? nameOf(active) : '',
            tagName: active ? active.tagName : 'NONE',
            index,
            totalEnabled: enabled.length,
            enabledNames: enabled.map(nameOf)
        };
    });
}

export async function focusButtonByPatterns(toolbar: Locator, patterns: readonly RegExp[]): Promise<FoundButton> {
    const button = await requireVisibleToolbarButton(toolbar, patterns, `button matching ${patterns.map(String).join(' or ')}`);
    await button.locator.focus();
    return button;
}

export async function activeElementInsideToolbar(toolbar: Locator): Promise<{ inside: boolean; name: string; tagName: string }> {
    return toolbar.evaluate((root) => {
        const active = document.activeElement;
        const name = active
            ? (active.getAttribute('aria-label') || (active as HTMLElement).innerText || active.textContent || '')
                  .replace(/\s+/g, ' ')
                  .trim()
            : '';
        return { inside: !!active && root.contains(active), name, tagName: active ? active.tagName : 'NONE' };
    });
}

export interface ThemeBackground {
    editorBackgroundVar: string;
    toolbarBackground: string;
    containerBackground: string;
    bodyBackground: string;
}

export async function readThemeBackground(page: Page, container: Locator): Promise<ThemeBackground> {
    return container.evaluate((element) => {
        const toolbar = element.querySelector('.nuke-notebook-workbench-toolbar');
        const containerStyle = window.getComputedStyle(element);
        const toolbarStyle = toolbar ? window.getComputedStyle(toolbar) : containerStyle;
        return {
            editorBackgroundVar: containerStyle.getPropertyValue('--theia-editor-background').trim(),
            toolbarBackground: toolbarStyle.backgroundColor,
            containerBackground: containerStyle.backgroundColor,
            bodyBackground: window.getComputedStyle(document.body).backgroundColor
        };
    });
}

function parseColorBrightness(value: string): number | undefined {
    const trimmed = value.trim();
    const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(trimmed);
    if (hex) {
        const digits = hex[1];
        const normalized =
            digits.length === 3
                ? digits
                      .split('')
                      .map((char) => char + char)
                      .join('')
                : digits.slice(0, 6);
        const r = parseInt(normalized.slice(0, 2), 16);
        const g = parseInt(normalized.slice(2, 4), 16);
        const b = parseInt(normalized.slice(4, 6), 16);
        return (r + g + b) / 3;
    }
    const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(trimmed);
    if (rgb) {
        const alpha = rgb[4] === undefined ? 1 : Number(rgb[4]);
        if (alpha === 0) {
            return undefined;
        }
        return (Number(rgb[1]) + Number(rgb[2]) + Number(rgb[3])) / 3;
    }
    return undefined;
}

export function themeBackgroundBrightness(theme: ThemeBackground): number | undefined {
    for (const candidate of [theme.toolbarBackground, theme.editorBackgroundVar, theme.containerBackground, theme.bodyBackground]) {
        if (!candidate) {
            continue;
        }
        const brightness = parseColorBrightness(candidate);
        if (brightness !== undefined) {
            return brightness;
        }
    }
    return undefined;
}

export async function waitForThemeBrightnessDelta(
    page: Page,
    container: Locator,
    previousBrightness: number | undefined,
    timeoutMs = 15_000
): Promise<ThemeBackground> {
    let latest: ThemeBackground | undefined;
    await expect
        .poll(
            async () => {
                latest = await readThemeBackground(page, container);
                const brightness = themeBackgroundBrightness(latest);
                if (brightness === undefined) {
                    return false;
                }
                return previousBrightness === undefined || Math.abs(brightness - previousBrightness) > 10;
            },
            { timeout: timeoutMs, message: 'expected theme background to change after updating workbench.colorTheme' }
        )
        .toBe(true);
    if (!latest) {
        throw new Error('Theme background could not be read');
    }
    return latest;
}

export async function renderedNotebookOutputText(page: Page): Promise<string> {
    const parts: string[] = [];
    // Workbench renders outputs host-side inside the cell cards; Classic keeps
    // the shared output webview in an iframe.
    try {
        const hostTexts = await page.locator('.nuke-notebook-workbench-cell-outputs:visible').allInnerTexts();
        if (hostTexts.length > 0) {
            parts.push(hostTexts.join('\n'));
        }
    } catch {
        // No host-rendered Workbench outputs.
    }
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
            // Output frame may navigate or detach while outputs render.
        }
    }
    return parts.join('\n');
}

export async function waitForTargetRowIndex(page: Page, target: NotebookPythonTarget, timeoutMs: number): Promise<number> {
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

export async function invokeNotebookCommand(page: Page, label: string): Promise<void> {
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

export async function confirmFirstRunIfPrompted(page: Page): Promise<void> {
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

export async function saveNotebook(page: Page): Promise<void> {
    await page.locator('#theia-app-shell').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press('Control+S');
}

export async function waitForNotebookFile(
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

export async function selectNotebookTab(page: Page, label: string): Promise<void> {
    const tab = page.locator('.lm-TabBar-tab', { hasText: label }).first();
    await expect(tab).toBeVisible({ timeout: 15_000 });
    await tab.click();
    await expect(page.locator('.lm-TabBar-tab.lm-mod-current .lm-TabBar-tabLabel', { hasText: label })).toBeVisible({
        timeout: 15_000
    });
}

export async function closeCleanNotebookTab(page: Page, label: string): Promise<void> {
    const tab = page.locator('.lm-TabBar-tab', { hasText: label }).first();
    await expect(tab).toBeVisible({ timeout: 15_000 });
    await tab.locator('.lm-TabBar-tabCloseIcon').click();
    await expect(page.locator('.lm-TabBar-tab', { hasText: label })).toHaveCount(0, { timeout: 15_000 });
}

export async function closeDirtyNotebookTabDiscarding(page: Page, label: string): Promise<void> {
    const tab = page.locator('.lm-TabBar-tab', { hasText: label }).first();
    await expect(tab).toBeVisible({ timeout: 15_000 });
    await tab.locator('.lm-TabBar-tabCloseIcon').click();
    const dialog = page.locator('#theia-dialog-shell');
    await expect(dialog).toBeVisible({ timeout: 15_000 });
    await expect(dialog.locator('.dialogTitle')).toContainText('Do you want to save the changes');
    await dialog.getByRole('button', { name: "Don't Save", exact: true }).click();
    await expect(dialog).toBeHidden({ timeout: 10_000 });
    await expect(page.locator('.lm-TabBar-tab', { hasText: label })).toHaveCount(0, { timeout: 15_000 });
}

/**
 * Reopen a notebook until it picks up the requested interface preference. The
 * preference is read at editor creation time, so the caller closes/reopens
 * while the settings file watcher delivers the workspace settings change.
 */
async function reopenNotebookUntilInterface(
    page: Page,
    label: string,
    expected: 'classic' | 'workbench',
    timeoutMs: number
): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    let lastObserved = 'not-opened';
    while (Date.now() < deadline) {
        await openFileByQuickOpen(page, label);
        const container = visibleNotebookContainer(page);
        await expect(container).toBeVisible({ timeout: 60_000 });
        const workbench = workbenchToolbarIn(container);
        const stock = stockToolbarIn(container);
        await expect
            .poll(async () => (await workbench.isVisible().catch(() => false)) || (await stock.isVisible().catch(() => false)), {
                timeout: 30_000
            })
            .toBe(true);
        if (expected === 'workbench' && (await workbench.isVisible().catch(() => false))) {
            return;
        }
        if (expected === 'classic' && (await stock.isVisible().catch(() => false))) {
            return;
        }
        lastObserved = (await workbench.isVisible().catch(() => false)) ? 'workbench' : 'classic';
        await closeCleanNotebookTab(page, label);
        await page.waitForTimeout(500);
    }
    throw new Error(`Notebook "${label}" did not reopen in ${expected} mode within ${timeoutMs} ms (last observed: ${lastObserved})`);
}

export async function reopenNotebookUntilWorkbench(page: Page, label: string, timeoutMs = 30_000): Promise<void> {
    await reopenNotebookUntilInterface(page, label, 'workbench', timeoutMs);
}

export async function reopenNotebookUntilClassic(page: Page, label: string, timeoutMs = 30_000): Promise<void> {
    await reopenNotebookUntilInterface(page, label, 'classic', timeoutMs);
}

export async function noActiveNotebookSessionsNotification(page: Page): Promise<void> {
    await runCommand(page, 'Show Notebook Sessions');
    await expect(page.locator('.theia-notifications-overlay')).toContainText('No active notebook sessions.', { timeout: 15_000 });
}

export async function captureEvidenceScreenshot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
    const buffer = await page.screenshot({ animations: 'disabled' });
    await testInfo.attach(name, { body: buffer, contentType: 'image/png' });
    const directory = process.env[WORKBENCH_EVIDENCE_DIR_ENV];
    if (directory) {
        fs.mkdirSync(directory, { recursive: true });
        fs.writeFileSync(path.join(directory, `${name}.png`), buffer);
    }
}

export async function recordWorkbenchEvidence(testInfo: TestInfo, name: string, data: unknown): Promise<void> {
    const body = JSON.stringify(data, null, 2) + '\n';
    await testInfo.attach(name, { body, contentType: 'application/json' });
    const directory = process.env[WORKBENCH_EVIDENCE_DIR_ENV];
    if (directory) {
        fs.mkdirSync(directory, { recursive: true });
        fs.writeFileSync(path.join(directory, `${name}.json`), body, 'utf-8');
    }
}

export function isKnownBaselineDep0205(message: string): boolean {
    return (
        message.includes('plugin-host ERROR') &&
        message.includes('[DEP0205] DeprecationWarning') &&
        message.includes('module.register()') &&
        message.includes('is deprecated')
    );
}

/** Node plugin-host deprecation from upstream dependency loading (not product code). */
export function isKnownBaselinePunycodeDeprecation(message: string): boolean {
    return (
        message.includes('plugin-host ERROR') &&
        message.includes('[DEP0040] DeprecationWarning') &&
        message.includes('`punycode` module is deprecated')
    );
}

/**
 * Upstream Theia `NotebookCellActionBar` subscribes to context changes in its
 * constructor and can call setState before mount when a newly inserted cell is
 * torn down. Reproduced in Classic mode without the Workbench interface.
 */
export function isKnownBaselineCellToolbarReactWarning(message: string): boolean {
    return message.includes(
        "root ERROR Can't perform a React state update on a component that hasn't mounted yet. This indicates that you have a side-effect in your render function that asynchronously tries to update the component. Move this work to useEffect instead."
    );
}

export interface CleanErrorResult {
    readonly baselineDep0205: number;
    readonly baselinePunycode: number;
    readonly baselineCellToolbarReact: number;
}

export function assertCleanWorkbenchErrors(pageErrors: readonly string[], launchers: readonly NotebookProfileLauncher[]): CleanErrorResult {
    const baselineDep0205 = pageErrors.filter(isKnownBaselineDep0205).length;
    const baselinePunycode = pageErrors.filter(isKnownBaselinePunycodeDeprecation).length;
    const baselineCellToolbarReact = pageErrors.filter(isKnownBaselineCellToolbarReactWarning).length;
    const unexpectedPageErrors = filterPageErrors(pageErrors).filter(
        (message) => !isKnownBaselinePunycodeDeprecation(message) && !isKnownBaselineCellToolbarReactWarning(message)
    );
    expect(
        unexpectedPageErrors,
        `unexpected console/page errors during notebook workbench test:\n${unexpectedPageErrors.join('\n')}`
    ).toEqual([]);
    const serverErrors = launchers
        .flatMap((launcher) => scanNotebookServerErrors(launcher.logs()))
        // Stopping a launcher with a process-group signal can terminate the
        // plugin host concurrently with Theia's SIGTERM shutdown handler, and
        // navigating away before stop resets the websocket; these backend log
        // lines are shutdown/disconnect sequencing, not notebook failures.
        .filter(
            (line) =>
                !line.includes('Uncaught Exception:  Error: Child process has been terminated') &&
                !line.includes('Uncaught Exception:  Error: read ECONNRESET')
        );
    expect(serverErrors, `notebook server errors:\n${serverErrors.join('\n')}`).toEqual([]);
    return { baselineDep0205, baselinePunycode, baselineCellToolbarReact };
}

export function annotateBaselineNoise(testInfo: TestInfo, result: CleanErrorResult): void {
    const parts: string[] = [];
    if (result.baselineDep0205 > 0) {
        parts.push(`plugin-host DEP0205 module.register deprecation x${result.baselineDep0205}`);
    }
    if (result.baselinePunycode > 0) {
        parts.push(`plugin-host DEP0040 punycode deprecation x${result.baselinePunycode}`);
    }
    if (result.baselineCellToolbarReact > 0) {
        parts.push(`upstream Theia cell-toolbar React pre-mount warning x${result.baselineCellToolbarReact}`);
    }
    if (parts.length > 0) {
        const description = parts.join('; ');
        testInfo.annotations.push({ type: 'known-baseline', description });
        console.log(`[notebook-workbench] known baseline noise: ${description}`);
    }
}

export async function finalizeWorkbenchResources(
    testInfo: TestInfo,
    pageErrors: readonly string[],
    launchers: ReadonlyArray<NotebookProfileLauncher | undefined>,
    targets: ReadonlyArray<NotebookPythonTarget | undefined>,
    failed: boolean
): Promise<void> {
    if (failed) {
        try {
            for (let index = 0; index < launchers.length; index++) {
                const launcher = launchers[index];
                if (launcher) {
                    await testInfo.attach(`notebook-workbench-server-${index}.log`, {
                        body: launcher.logs(),
                        contentType: 'text/plain'
                    });
                }
            }
            if (pageErrors.length > 0) {
                await testInfo.attach('notebook-workbench-page-errors.txt', {
                    body: pageErrors.join('\n'),
                    contentType: 'text/plain'
                });
            }
        } catch {
            // Best-effort diagnostics attachment.
        }
    }
    for (const launcher of launchers) {
        if (!launcher) {
            continue;
        }
        try {
            const result = await launcher.cleanup({ preserve: failed });
            if (result.preservedPath) {
                console.log(`[notebook-workbench] preserved artifacts at ${result.preservedPath}`);
            }
        } catch (cleanupError) {
            console.warn(
                `[notebook-workbench] cleanup failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`
            );
        }
    }
    for (const target of targets) {
        if (!target) {
            continue;
        }
        try {
            await target.cleanup({ preserve: failed && process.env[NUKE_KEEP_NOTEBOOK_ARTIFACTS_ENV] === '1' });
        } catch (cleanupError) {
            console.warn(
                `[notebook-workbench] python target cleanup failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`
            );
        }
    }
}
