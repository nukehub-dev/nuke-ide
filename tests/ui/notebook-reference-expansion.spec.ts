import { expect, test, type Download, type Locator, type Page, type TestInfo } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
    NotebookHarnessPrerequisiteError,
    filterPageErrors,
    launchNotebook,
    preflightNotebook,
    scanNotebookServerErrors,
    writeWorkspaceSettings,
    type NotebookLauncher
} from './notebook-launcher';
import { collectErrors, dismissNotifications, runCommand, waitForWorkbench } from './helpers';

/**
 * Real-browser Reference comparison expansion evidence:
 * - Log/symlog axis controls, valid scales, signed zero-crossing ticks,
 *   refusal retention for nonpositive coordinate/data, view-only table/CSV.
 * - Reference/calculation supplied uncertainty bar controls, overlap
 *   announcement, isolate/hide, zero-vs-missing availability, full-precision
 *   readout/table and CSV columns with hidden bars preserved.
 * - Multi-calculation cards, cap, duplicate source+mapping refusal,
 *   remove, group legend/focus/visibility, compact/wide detail table, group
 *   CSV long format with hidden members and grouped PNG export.
 * - Portable comparison save/download allowlist, preview Cancel and
 *   restored detached snapshot, restored view/labels/data/exports, roundtrip
 *   save, and bounded rejection of malformed/duplicate/oversized files.
 *
 * Uses only invented synthetic inputs. Enable with NUKE_NOTEBOOK_E2E=1.
 */

test.skip(
    !process.env.NUKE_NOTEBOOK_E2E,
    'set NUKE_NOTEBOOK_E2E=1 to run the notebook Reference expansion browser spec (needs a built browser bundle and downloaded plugins)'
);
test.setTimeout(300_000);

const AXIS_REFERENCE_CSV = 'x_s,reference_V\n1,2\n10,4\n100,0\n1000,-4\n';
const AXIS_CALCULATION_CSV = 'x_s,calc_V\n1,3\n10,4\n100,-1\n1000,-3\n';
const AXIS_ZERO_X_REFERENCE_CSV = 'x_s,reference_V\n0,2\n1,4\n2,0\n3,8\n';
const AXIS_ZERO_X_CALCULATION_CSV = 'x_s,calc_V\n0,3\n1,5\n2,0\n3,9\n';

const UNCERTAINTY_REFERENCE_CSV = 'x_s,reference_V,reference_u\n1,2,0.123456789012345\n10,4,0.1\n100,0,0.5\n1000,-4,0.3\n';
const UNCERTAINTY_CALCULATION_CSV = 'x_s,calc_V,calc_u\n1,3,0.000012345678901\n10,4,0.2\n100,-1,0.4\n1000,-3,0.1\n';
const UNCERTAINTY_ZERO_REFERENCE_CSV = 'x_s,reference_V,reference_u\n0,2,0\n1,4,0.5\n2,6,0.25\n3,8,0\n';
const UNCERTAINTY_ZERO_CALCULATION_CSV = 'x_s,calc_V\n0,3\n1,5\n2,7\n3,9\n';

const GROUP_REFERENCE_CSV = 'x_s,reference_V,u_V\n0,2,0.2\n1,0,0.1\n2,-4,0\n';
const GROUP_CALC_A_CSV = 'x_s,calc_a_V,u_a\n0,3,0.2\n1,1,0.1\n2,-3,0\n';
const GROUP_CALC_B_CSV = 'x_s,calc_b_V,u_b\n0,2.5,0.1\n1,0.5,0.2\n2,0,0.3\n';

const PORTABLE_REFERENCE_CSV = 'x_s,reference_V,reference_u\n1,2,0.2\n2,4,0.1\n4,8,0.4\n';
const PORTABLE_CALC_A_CSV = 'x_s,calc_a_V,calc_a_u\n1,3,0.1\n2,5,0.2\n4,9,0.3\n';
const PORTABLE_CALC_B_CSV = 'x_s,calc_b_V\n1,2.5\n2,3.5\n4,7.5\n';

interface SyntheticMeaning {
    readonly quantity: string;
    readonly unit: string;
    readonly coordinate: string;
    readonly coordinateUnit: string;
    readonly sampling: string;
    readonly normalization: string;
    readonly region: string;
    readonly state: string;
    readonly particle?: string;
    readonly score?: string;
    readonly spectral?: 'spectral' | 'non-spectral';
    readonly uncertaintyMeaning?: 'absolute-standard';
}

const BASE_MEANING: SyntheticMeaning = {
    quantity: 'Signal',
    unit: 'V',
    coordinate: 'Time',
    coordinateUnit: 's',
    sampling: 'point',
    normalization: '1',
    region: 'whole domain',
    state: 'steady',
    spectral: 'non-spectral'
};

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

async function uploadCsv(dock: Locator, idKey: string, name: string, content: string): Promise<void> {
    const input = dock.locator(`#nuke-reference-file-input-${idKey}`);
    await input.setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(content, 'utf8') });
    await expect(dock.locator(`#nuke-reference-source-label-${idKey}`)).toHaveValue(name, { timeout: 20_000 });
}

async function setSourceLabel(dock: Locator, idKey: string, label: string): Promise<void> {
    const input = dock.locator(`#nuke-reference-source-label-${idKey}`);
    await input.fill(label);
    await expect(input).toHaveValue(label);
}

async function fillMeaning(dock: Locator, idKey: string, meaning: SyntheticMeaning): Promise<void> {
    for (const field of ['quantity', 'unit', 'coordinate', 'coordinateUnit', 'normalization', 'region', 'state'] as const) {
        await dock.locator(`#nuke-reference-${idKey}-meaning-${field}`).fill(meaning[field]);
    }
    await dock.locator(`#nuke-reference-${idKey}-meaning-sampling`).selectOption(meaning.sampling);
    if (meaning.particle !== undefined) {
        await dock.locator(`#nuke-reference-${idKey}-meaning-particle`).fill(meaning.particle);
    }
    if (meaning.score !== undefined) {
        await dock.locator(`#nuke-reference-${idKey}-meaning-score`).fill(meaning.score);
    }
    if (meaning.spectral !== undefined) {
        await dock.locator(`#nuke-reference-${idKey}-meaning-spectral`).selectOption(meaning.spectral);
    }
    if (meaning.uncertaintyMeaning !== undefined) {
        await dock.locator(`#nuke-reference-${idKey}-meaning-uncertaintyMeaning`).selectOption(meaning.uncertaintyMeaning);
    }
}

async function selectGridAndColumns(
    dock: Locator,
    idKey: string,
    grid: 'points' | 'bins',
    columns: { readonly x?: string; readonly y: string; readonly u?: string; readonly low?: string; readonly high?: string }
): Promise<void> {
    await dock.locator(`#nuke-reference-grid-${idKey}`).selectOption(grid);
    if (grid === 'points') {
        await dock.locator(`#nuke-reference-${idKey}-column-x`).selectOption({ label: columns.x! });
        await dock.locator(`#nuke-reference-${idKey}-column-y`).selectOption({ label: columns.y });
        await dock.locator(`#nuke-reference-${idKey}-column-u`).selectOption(columns.u ? { label: columns.u } : { label: 'None' });
    } else {
        await dock.locator(`#nuke-reference-${idKey}-column-low`).selectOption({ label: columns.low! });
        await dock.locator(`#nuke-reference-${idKey}-column-high`).selectOption({ label: columns.high! });
        await dock.locator(`#nuke-reference-${idKey}-column-y`).selectOption({ label: columns.y });
        await dock.locator(`#nuke-reference-${idKey}-column-u`).selectOption(columns.u ? { label: columns.u } : { label: 'None' });
    }
}

async function confirmSide(dock: Locator, idKey: string): Promise<void> {
    await dock.locator(`#nuke-reference-confirm-${idKey}`).check();
}

function calculationCards(dock: Locator): Locator {
    return dock.locator('article.nuke-reference-calc-card');
}

async function ensureReferenceTableDetailsVisible(table: Locator): Promise<void> {
    const compact = await table.evaluate((element) => element.classList.contains('nuke-reference-table-compact'));
    if (!compact) {
        return;
    }
    const expand = table.getByRole('button', { name: 'Expand table' });
    if ((await expand.count()) > 0) {
        await expand.click();
        await expect(table.getByRole('button', { name: 'Collapse table' })).toBeVisible();
    }
}

function normalizeText(text: string): string {
    return text.replace(/\s+/g, ' ').trim();
}

function parseCsv(text: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [];
    let cell = '';
    let quoted = false;
    for (let index = 0; index < text.length; index += 1) {
        const char = text[index];
        if (quoted) {
            if (char === '"') {
                if (text[index + 1] === '"') {
                    cell += '"';
                    index += 1;
                } else {
                    quoted = false;
                }
            } else {
                cell += char;
            }
            continue;
        }
        if (char === '"') {
            quoted = true;
        } else if (char === ',') {
            row.push(cell);
            cell = '';
        } else if (char === '\n') {
            row.push(cell);
            rows.push(row);
            row = [];
            cell = '';
        } else if (char !== '\r') {
            cell += char;
        }
    }
    if (cell.length > 0 || row.length > 0) {
        row.push(cell);
        rows.push(row);
    }
    return rows;
}

function parseCsvTable(text: string): { readonly header: string[]; readonly rows: string[][] } {
    const records = parseCsv(text);
    return { header: records[0] ?? [], rows: records.slice(1) };
}

function csvColumn(csv: { readonly header: string[]; readonly rows: string[][] }, name: string): string[] {
    const index = csv.header.indexOf(name);
    expect(index, `CSV column ${name}`).toBeGreaterThanOrEqual(0);
    return csv.rows.map((row) => row[index]);
}

function readPng(buffer: Buffer): { width: number; height: number; data: Buffer } {
    const pngjs = require('pngjs') as {
        PNG: { sync: { read(input: Buffer): { width: number; height: number; data: Buffer } } };
    };
    return pngjs.PNG.sync.read(buffer);
}

function countNonBackgroundPixels(image: { width: number; height: number; data: Buffer }): number {
    const background = [image.data[0], image.data[1], image.data[2]];
    let count = 0;
    for (let index = 0; index < image.data.length; index += 4) {
        if (
            Math.abs(image.data[index] - background[0]) > 8 ||
            Math.abs(image.data[index + 1] - background[1]) > 8 ||
            Math.abs(image.data[index + 2] - background[2]) > 8
        ) {
            count += 1;
        }
    }
    return count;
}

async function saveDownloadToDir(
    download: Download,
    directory: string,
    prefix = ''
): Promise<{ readonly filename: string; readonly savedPath: string }> {
    const filename = download.suggestedFilename();
    const savedPath = path.join(directory, `${prefix}${filename}`);
    await download.saveAs(savedPath);
    return { filename, savedPath };
}

async function resizeDockToWidth(page: Page, targetWidth: number): Promise<void> {
    const dock = page.locator('.nuke-notebook-results-widget');
    await expect(dock).toBeVisible({ timeout: 20_000 });
    for (let attempt = 0; attempt < 5; attempt += 1) {
        const box = await dock.boundingBox();
        if (!box || Math.abs(box.width - targetWidth) <= 3) {
            break;
        }
        const sash = await page.evaluate(() => {
            const dockElement = document.querySelector('.nuke-notebook-results-widget');
            if (!dockElement) {
                return undefined;
            }
            const dockRect = dockElement.getBoundingClientRect();
            const candidates = Array.from(document.querySelectorAll<HTMLElement>('.lm-SplitPanel-handle:not(.lm-mod-hidden)'))
                .map((element) => {
                    const rect = element.getBoundingClientRect();
                    const display = getComputedStyle(element).display;
                    return {
                        cx: rect.x + rect.width / 2,
                        cy: rect.y + rect.height / 2,
                        leftEdge: rect.x + rect.width,
                        width: rect.width,
                        height: rect.height,
                        display
                    };
                })
                .filter(
                    (rect) =>
                        rect.display !== 'none' && rect.height > 200 && rect.width < 16 && Math.abs(rect.leftEdge - dockRect.left) < 24
                )
                .sort((left, right) => right.height - left.height);
            return candidates[0];
        });
        if (!sash) {
            break;
        }
        const delta = box.width - targetWidth;
        await page.mouse.move(sash.cx, sash.cy);
        await page.mouse.down();
        await page.mouse.move(sash.cx + delta, sash.cy, { steps: 14 });
        await page.mouse.up();
        await page.waitForTimeout(350);
    }
    const finalBox = await dock.boundingBox();
    expect(finalBox, 'results dock geometry').not.toBeNull();
    expect(Math.abs(finalBox!.width - targetWidth)).toBeLessThanOrEqual(8);
}

async function runReferenceCase(
    page: Page,
    testInfo: TestInfo,
    options: {
        readonly prepareWorkspace: (workspace: string) => void;
        readonly interfaceMode: 'workbench' | 'classic';
        readonly theme: 'nukeide-light' | 'nukeide-dark';
        readonly viewport: { readonly width: number; readonly height: number };
    },
    scenario: (app: NotebookLauncher) => Promise<void>
): Promise<void> {
    let launcher: NotebookLauncher | undefined;
    let completed = false;
    let skipped = false;
    const pageErrors = collectErrors(page);
    try {
        const preflight = preflightNotebook();
        launcher = await launchNotebook({
            pluginsSourceDir: preflight.pluginsSourceDir,
            repoRoot: preflight.repoRoot,
            testOutputDir: testInfo.outputPath(),
            prepareWorkspace: (workspace) => {
                writeWorkspaceSettings(workspace, {
                    'files.autoSave': 'off',
                    'nuke.notebook.interface': options.interfaceMode,
                    'workbench.colorTheme': options.theme
                });
                options.prepareWorkspace(workspace);
            }
        });
        await page.setViewportSize({ width: options.viewport.width, height: options.viewport.height });
        await page.goto(launcher.url);
        await waitForWorkbench(page, 120_000);
        await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });
        await page.waitForTimeout(900);
        await scenario(launcher);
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

test.describe('Notebook Reference expansion', () => {
    test('switches X, overlay and metric scales with log10/symlog, preserves values on refusal and keeps table/CSV view-only', async ({
        page
    }, testInfo) => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-reference-expansion-axes-'));
        try {
            await runReferenceCase(
                page,
                testInfo,
                {
                    prepareWorkspace: () => undefined,
                    interfaceMode: 'workbench',
                    theme: 'nukeide-light',
                    viewport: { width: 1440, height: 960 }
                },
                async () => {
                    await runCommand(page, 'Compare Reference Data');
                    const dock = page.locator('.nuke-notebook-results-widget');
                    await expect(dock).toBeVisible({ timeout: 20_000 });
                    await expect(dock.getByRole('tab', { name: 'Reference', exact: true })).toHaveAttribute('aria-selected', 'true');
                    await uploadCsv(dock, 'reference', 'axes-reference.csv', AXIS_REFERENCE_CSV);
                    await uploadCsv(dock, 'calculation', 'axes-calculation.csv', AXIS_CALCULATION_CSV);
                    await dock.locator('#nuke-reference-evidence-reference').selectOption('synthetic');
                    await dock.locator('#nuke-reference-evidence-calculation').selectOption('simulation');
                    await selectGridAndColumns(dock, 'reference', 'points', { x: 'x_s', y: 'reference_V' });
                    await selectGridAndColumns(dock, 'calculation', 'points', { x: 'x_s', y: 'calc_V' });
                    await fillMeaning(dock, 'reference', BASE_MEANING);
                    await fillMeaning(dock, 'calculation', BASE_MEANING);
                    await confirmSide(dock, 'reference');
                    await confirmSide(dock, 'calculation');
                    const applyButton = dock.getByRole('button', { name: 'Compare reference' });
                    await expect(applyButton).toBeEnabled({ timeout: 20_000 });
                    await applyButton.click();

                    const figure = dock.locator('section.nuke-reference-figure');
                    await expect(figure).toBeVisible({ timeout: 20_000 });
                    await dismissNotifications(page);
                    const axes = figure.locator('.nuke-reference-axes');
                    await expect(axes).toHaveAttribute('role', 'group');
                    await expect(axes).toHaveAttribute('aria-label', 'Axes');
                    await expect(figure.locator('label.nuke-reference-axis-control')).toHaveCount(3);
                    const xScale = figure.locator('select[aria-label="X scale"]');
                    const overlayScale = figure.locator('select[aria-label="Overlay Y scale"]');
                    const metricScale = figure.locator('select[aria-label="Metric Y scale"]');
                    const metricSelect = figure.locator('select[aria-label="Metric"]');
                    const symlogConstant = figure.locator('input[aria-label="Symlog constant"]');
                    await expect(xScale).toHaveValue('linear');
                    await expect(overlayScale).toHaveValue('linear');
                    await expect(metricScale).toHaveValue('linear');
                    await expect(symlogConstant).toHaveValue('1');
                    await expect(figure.locator('.nuke-reference-axes-hint')).toContainText('Scales change display coordinates only');

                    const table = figure.locator('.nuke-reference-table');
                    await expect(table).toBeVisible();
                    const tableBefore = normalizeText(await table.innerText());

                    // Baseline CSV before changing any display scales.
                    const baselineDownloadPromise = page.waitForEvent('download');
                    await figure.getByRole('button', { name: 'Export aligned CSV' }).click();
                    const baselineSaved = await saveDownloadToDir(await baselineDownloadPromise, tempDir, 'baseline-');
                    const baselineCsvText = fs.readFileSync(baselineSaved.savedPath, 'utf8');
                    expect(baselineSaved.filename).toMatch(/\.csv$/);
                    await dismissNotifications(page);

                    // Log10 on positive X coordinates works and displays raw unit tick values.
                    await xScale.selectOption('log10');
                    await expect(xScale).toHaveValue('log10');
                    await expect(figure.locator('.nuke-reference-axis-notes')).toContainText('X axis scale: log10 (');
                    await expect(figure.locator('.nuke-reference-axis-notes')).toContainText('raw values in table and CSV are unchanged.');
                    const xTicksRaw = (await figure.locator('.nuke-reference-svg-xtick').allTextContents()).map((text) => text.trim());
                    expect(xTicksRaw.length).toBeGreaterThanOrEqual(2);
                    expect(xTicksRaw.some((label) => ['10', '100', '1000'].includes(label))).toBe(true);
                    expect(xTicksRaw.every((label) => Number.isFinite(Number(label)) && Number(label) >= 1)).toBe(true);
                    expect((await figure.locator('.nuke-reference-svg-axis-title').allTextContents()).join(' ')).toContain('[log10;');
                    await expect.poll(async () => normalizeText(await table.innerText())).toBe(tableBefore);

                    // Log10 on signed overlay data is refused; previous view stays and the message names series/row.
                    await overlayScale.selectOption('log10');
                    await expect(figure.locator('.nuke-reference-export-feedback')).toContainText(
                        /Overlay y-axis log10 requires positive finite values; series reference at row 3 has 0\. Choose linear or symlog\./
                    );
                    await expect(overlayScale).toHaveValue('linear');
                    await expect(figure.locator('.nuke-reference-axis-notes')).not.toContainText('Overlay y-axis scale: log10');
                    await expect(figure.locator('.nuke-reference-figure-svg')).toBeVisible();
                    await expect.poll(async () => normalizeText(await table.innerText())).toBe(tableBefore);

                    // Symlog accepts signed data and includes zero with negative and positive raw tick labels.
                    await overlayScale.selectOption('symlog');
                    await expect(overlayScale).toHaveValue('symlog');
                    await expect(figure.locator('.nuke-reference-axis-notes')).toContainText('Overlay y-axis scale: symlog (c=1)');
                    const overlayTicks = (await figure.locator('.nuke-reference-overlay .nuke-reference-svg-tick').allTextContents()).map(
                        (text) => text.trim()
                    );
                    expect(overlayTicks).toContain('0');
                    expect(overlayTicks.some((label) => label.startsWith('-') && Number(label) < 0)).toBe(true);
                    expect(overlayTicks.some((label) => Number(label) > 0)).toBe(true);
                    await expect.poll(async () => normalizeText(await table.innerText())).toBe(tableBefore);
                    await symlogConstant.fill('2');
                    await expect(figure.locator('.nuke-reference-axis-notes')).toContainText('Overlay y-axis scale: symlog (c=2)');
                    await symlogConstant.fill('0');
                    await expect(figure.locator('.nuke-reference-export-feedback')).toContainText('positive finite number');
                    await expect(figure.locator('.nuke-reference-axis-notes')).toContainText('Overlay y-axis scale: symlog (c=2)');
                    await symlogConstant.fill('1');
                    await expect(figure.locator('.nuke-reference-axis-notes')).toContainText('Overlay y-axis scale: symlog (c=1)');

                    // Metric ratio exposes positive derived values for Log10, then delta invalidates and resets to linear.
                    await metricSelect.selectOption('ratio');
                    await expect(metricSelect).toHaveValue('ratio');
                    await expect(figure.locator('.nuke-reference-metric-definition')).toContainText(
                        'Calculation / reference = calculation / reference; dimensionless fraction.'
                    );
                    await metricScale.selectOption('log10');
                    await expect(metricScale).toHaveValue('log10');
                    await expect(figure.locator('.nuke-reference-axis-notes')).toContainText('Metric y-axis scale: log10 (');
                    await metricSelect.selectOption('delta');
                    await expect(metricSelect).toHaveValue('delta');
                    await expect(metricScale).toHaveValue('linear');
                    await expect(figure.locator('.nuke-reference-export-feedback')).toContainText('Reset metric Y axis to linear');
                    await dismissNotifications(page);
                    await expect.poll(async () => normalizeText(await table.innerText())).toBe(tableBefore);

                    // Symlog on signed delta metric crosses zero with negative/positive/0 ticks.
                    await metricScale.selectOption('symlog');
                    await expect(metricScale).toHaveValue('symlog');
                    await expect(figure.locator('.nuke-reference-axis-notes')).toContainText('Metric y-axis scale: symlog (c=1)');
                    const metricTicks = (
                        await figure
                            .locator('.nuke-reference-metric-plot .nuke-reference-svg-tick:not(.nuke-reference-svg-xtick)')
                            .allTextContents()
                    ).map((text) => text.trim());
                    expect(metricTicks).toContain('0');
                    expect(metricTicks.some((label) => label.startsWith('-') && Number(label) < 0)).toBe(true);
                    expect(metricTicks.some((label) => Number(label) > 0)).toBe(true);
                    await expect.poll(async () => normalizeText(await table.innerText())).toBe(tableBefore);

                    // CSV values remain identical after view-only scale and metric changes.
                    const afterDownloadPromise = page.waitForEvent('download');
                    await figure.getByRole('button', { name: 'Export aligned CSV' }).click();
                    const afterSaved = await saveDownloadToDir(await afterDownloadPromise, tempDir, 'after-');
                    expect(fs.readFileSync(afterSaved.savedPath, 'utf8')).toBe(baselineCsvText);
                    await dismissNotifications(page);

                    await xScale.selectOption('linear');
                    await overlayScale.selectOption('linear');
                    await metricScale.selectOption('linear');
                    await expect(xScale).toHaveValue('linear');
                    await expect(overlayScale).toHaveValue('linear');
                    await expect(metricScale).toHaveValue('linear');

                    // A second applied dataset with zero X coordinate makes Log10 X refuse and preserve the view.
                    await dock.getByRole('button', { name: 'Edit setup' }).click();
                    await uploadCsv(dock, 'reference', 'axes-zero-x-reference.csv', AXIS_ZERO_X_REFERENCE_CSV);
                    await uploadCsv(dock, 'calculation', 'axes-zero-x-calculation.csv', AXIS_ZERO_X_CALCULATION_CSV);
                    await dock.locator('#nuke-reference-evidence-reference').selectOption('synthetic');
                    await dock.locator('#nuke-reference-evidence-calculation').selectOption('simulation');
                    await selectGridAndColumns(dock, 'reference', 'points', { x: 'x_s', y: 'reference_V' });
                    await selectGridAndColumns(dock, 'calculation', 'points', { x: 'x_s', y: 'calc_V' });
                    await fillMeaning(dock, 'reference', BASE_MEANING);
                    await fillMeaning(dock, 'calculation', BASE_MEANING);
                    await confirmSide(dock, 'reference');
                    await confirmSide(dock, 'calculation');
                    await expect(applyButton).toBeEnabled({ timeout: 20_000 });
                    await applyButton.click();
                    await expect(figure).toContainText('axes-zero-x-reference.csv');
                    await dismissNotifications(page);
                    const tableZeroX = normalizeText(await table.innerText());
                    await xScale.selectOption('log10');
                    await expect(figure.locator('.nuke-reference-export-feedback')).toContainText(
                        /X axis log10 requires positive finite values; series coordinate at row 1 has 0\. Choose linear or symlog\./
                    );
                    await expect(xScale).toHaveValue('linear');
                    await expect(figure.locator('.nuke-reference-axis-note').filter({ hasText: 'X axis scale: log10' })).toHaveCount(0);
                    await expect.poll(async () => normalizeText(await table.innerText())).toBe(tableZeroX);
                    await expect(figure.locator('.nuke-reference-figure-svg')).toBeVisible();
                    await xScale.selectOption('symlog');
                    await expect(xScale).toHaveValue('symlog');
                    await expect(figure.locator('.nuke-reference-axis-notes')).toContainText('X axis scale: symlog (c=1)');
                    await expect.poll(async () => normalizeText(await table.innerText())).toBe(tableZeroX);
                }
            );
        } finally {
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    });

    test('controls reference/calculation supplied uncertainty bars, announces overlap, isolates/hides and preserves full-precision values', async ({
        page
    }, testInfo) => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-reference-expansion-uncertainty-'));
        try {
            await runReferenceCase(
                page,
                testInfo,
                {
                    prepareWorkspace: () => undefined,
                    interfaceMode: 'workbench',
                    theme: 'nukeide-light',
                    viewport: { width: 1440, height: 960 }
                },
                async () => {
                    await runCommand(page, 'Compare Reference Data');
                    const dock = page.locator('.nuke-notebook-results-widget');
                    await expect(dock).toBeVisible({ timeout: 20_000 });
                    await uploadCsv(dock, 'reference', 'uncertainty-reference.csv', UNCERTAINTY_REFERENCE_CSV);
                    await uploadCsv(dock, 'calculation', 'uncertainty-calculation.csv', UNCERTAINTY_CALCULATION_CSV);
                    await dock.locator('#nuke-reference-evidence-reference').selectOption('synthetic');
                    await dock.locator('#nuke-reference-evidence-calculation').selectOption('simulation');
                    await selectGridAndColumns(dock, 'reference', 'points', { x: 'x_s', y: 'reference_V', u: 'reference_u' });
                    await selectGridAndColumns(dock, 'calculation', 'points', { x: 'x_s', y: 'calc_V', u: 'calc_u' });
                    await fillMeaning(dock, 'reference', { ...BASE_MEANING, uncertaintyMeaning: 'absolute-standard' });
                    await fillMeaning(dock, 'calculation', { ...BASE_MEANING, uncertaintyMeaning: 'absolute-standard' });
                    await confirmSide(dock, 'reference');
                    await confirmSide(dock, 'calculation');
                    const applyButton = dock.getByRole('button', { name: 'Compare reference' });
                    await expect(applyButton).toBeEnabled({ timeout: 20_000 });
                    await applyButton.click();

                    const figure = dock.locator('section.nuke-reference-figure');
                    await expect(figure).toBeVisible({ timeout: 20_000 });
                    await dismissNotifications(page);
                    const controls = figure.locator('.nuke-reference-uncertainty-controls');
                    await expect(controls).toHaveAttribute('role', 'group');
                    await expect(controls).toHaveAttribute('aria-label', 'Uncertainty');
                    const referenceCheckbox = figure.getByRole('checkbox', { name: 'Reference uncertainty bars', exact: true });
                    const calculationCheckbox = figure.getByRole('checkbox', { name: 'Calculation uncertainty bars', exact: true });
                    const referenceOption = figure.locator('.nuke-reference-uncertainty-option').filter({ hasText: 'Reference' });
                    const calculationOption = figure.locator('.nuke-reference-uncertainty-option').filter({ hasText: 'Calculation' });
                    const referenceBars = figure.locator('.nuke-reference-uncertainty-bar.nuke-reference-uncertainty-reference');
                    const calculationBars = figure.locator('.nuke-reference-uncertainty-bar.nuke-reference-uncertainty-calculation');
                    const legend = figure.locator('.nuke-reference-legend');
                    const note = figure.locator('.nuke-reference-uncertainty-note');
                    const readout = figure.locator('.nuke-reference-readout');
                    const table = figure.locator('.nuke-reference-table');

                    // Default: reference supplied bars on; calculation supplied bars explicitly off but available.
                    await expect(referenceCheckbox).toBeChecked();
                    await expect(referenceCheckbox).toBeEnabled();
                    await expect(calculationCheckbox).not.toBeChecked();
                    await expect(calculationCheckbox).toBeEnabled();
                    await expect(referenceOption.locator('.nuke-reference-uncertainty-state')).toHaveText('displayed');
                    await expect(calculationOption.locator('.nuke-reference-uncertainty-state')).toHaveText('hidden in chart');
                    await expect(legend).toContainText('Reference uncertainty bars');
                    await expect(legend).not.toContainText('Calculation uncertainty bars');
                    expect(await referenceBars.count()).toBeGreaterThan(0);
                    expect(await calculationBars.count()).toBe(0);
                    await expect(note).toContainText('reference absolute standard uncertainty y ± u bars are drawn');
                    await expect(note).toContainText('Calculation: supplied uncertainty bars are hidden in the chart');
                    await expect(note).toContainText('values remain in the table and CSV');
                    await expect(figure.locator('.nuke-reference-uncertainty-overlap')).toHaveCount(0);

                    // Full-precision ±u in readout and table (wide table or compact expanded details).
                    await expect(readout).toContainText('supplied u 0.123456789012345');
                    await expect(readout).toContainText('supplied u 0.000012345678901');
                    await expect(readout).toContainText('2 V ± 0.123456789012345');
                    await expect(readout).toContainText('3 V ± 0.000012345678901');
                    await ensureReferenceTableDetailsVisible(table);
                    await expect(table).toContainText('Reference supplied u');
                    await expect(table).toContainText('Calculation supplied u');
                    await expect(table).toContainText('0.123456789012345 (2 ± 0.123456789012345)');
                    await expect(table).toContainText('0.000012345678901 (3 ± 0.000012345678901)');

                    // Enable calculation bars: distinct dashed bars, legend entries and overlap announcement.
                    await calculationCheckbox.check();
                    await expect(calculationCheckbox).toBeChecked();
                    await expect(calculationOption.locator('.nuke-reference-uncertainty-state')).toHaveText('displayed');
                    await expect(legend).toContainText('Reference uncertainty bars');
                    await expect(legend).toContainText('Calculation uncertainty bars');
                    expect(await referenceBars.count()).toBeGreaterThan(0);
                    expect(await calculationBars.count()).toBeGreaterThan(0);
                    await expect(calculationBars.first()).toHaveAttribute('stroke-dasharray', '2 2');
                    await expect(note).toContainText('Calculation: absolute standard uncertainty y ± u bars are drawn');
                    const overlap = figure.locator('.nuke-reference-uncertainty-overlap');
                    await expect(overlap).toBeVisible();
                    await expect(overlap).toContainText('Reference and calculation supplied uncertainty bars are both displayed');
                    await expect(overlap).toContainText('bars overlap at 4 row(s)');
                    await expect(table).toContainText('0.123456789012345 (2 ± 0.123456789012345)');

                    // Isolate reference only.
                    await figure.getByRole('button', { name: 'Isolate reference uncertainty bars' }).click();
                    await expect(referenceCheckbox).toBeChecked();
                    await expect(calculationCheckbox).not.toBeChecked();
                    await expect(referenceOption.locator('.nuke-reference-uncertainty-state')).toHaveText('displayed');
                    await expect(calculationOption.locator('.nuke-reference-uncertainty-state')).toHaveText('hidden in chart');
                    await expect(legend).toContainText('Reference uncertainty bars');
                    await expect(legend).not.toContainText('Calculation uncertainty bars');
                    expect(await referenceBars.count()).toBeGreaterThan(0);
                    expect(await calculationBars.count()).toBe(0);
                    await expect(overlap).toHaveCount(0);

                    // Isolate calculation only.
                    await figure.getByRole('button', { name: 'Isolate calculation uncertainty bars' }).click();
                    await expect(referenceCheckbox).not.toBeChecked();
                    await expect(calculationCheckbox).toBeChecked();
                    await expect(referenceOption.locator('.nuke-reference-uncertainty-state')).toHaveText('hidden in chart');
                    await expect(calculationOption.locator('.nuke-reference-uncertainty-state')).toHaveText('displayed');
                    await expect(legend).not.toContainText('Reference uncertainty bars');
                    await expect(legend).toContainText('Calculation uncertainty bars');
                    expect(await referenceBars.count()).toBe(0);
                    expect(await calculationBars.count()).toBeGreaterThan(0);

                    // Hide calculation bars too; hidden bars are preserved in CSV columns.
                    await calculationCheckbox.uncheck();
                    await expect(referenceCheckbox).not.toBeChecked();
                    await expect(calculationCheckbox).not.toBeChecked();
                    expect(await referenceBars.count()).toBe(0);
                    expect(await calculationBars.count()).toBe(0);
                    await expect(legend).not.toContainText('Reference uncertainty bars');
                    await expect(legend).not.toContainText('Calculation uncertainty bars');
                    await expect(note).toContainText('bars are hidden in the chart');
                    await expect(note).toContainText('values remain in the table and CSV');
                    const hiddenCsvPromise = page.waitForEvent('download');
                    await figure.getByRole('button', { name: 'Export aligned CSV' }).click();
                    const hiddenCsvSaved = await saveDownloadToDir(await hiddenCsvPromise, tempDir, 'hidden-');
                    expect(hiddenCsvSaved.filename).toMatch(/\.csv$/);
                    const hiddenCsv = parseCsvTable(fs.readFileSync(hiddenCsvSaved.savedPath, 'utf8'));
                    expect(hiddenCsv.header).toContain('reference_u');
                    expect(hiddenCsv.header).toContain('calculation_u');
                    expect(csvColumn(hiddenCsv, 'reference_u')).toEqual(['0.123456789012345', '0.1', '0.5', '0.3']);
                    expect(csvColumn(hiddenCsv, 'calculation_u')).toEqual(['0.000012345678901', '0.2', '0.4', '0.1']);
                    expect(csvColumn(hiddenCsv, 'uncertainty_note')[0]).toContain(
                        'Hidden bars remain listed in reference_u and calculation_u columns.'
                    );
                    await dismissNotifications(page);

                    // Re-enable reference bars before swapping to a dataset with zero supplied vs missing uncertainty.
                    await referenceCheckbox.check();
                    await expect(referenceCheckbox).toBeChecked();
                    await dock.getByRole('button', { name: 'Edit setup' }).click();
                    await uploadCsv(dock, 'reference', 'uncertainty-zero-reference.csv', UNCERTAINTY_ZERO_REFERENCE_CSV);
                    await uploadCsv(dock, 'calculation', 'uncertainty-zero-calculation.csv', UNCERTAINTY_ZERO_CALCULATION_CSV);
                    await dock.locator('#nuke-reference-evidence-reference').selectOption('synthetic');
                    await dock.locator('#nuke-reference-evidence-calculation').selectOption('simulation');
                    await selectGridAndColumns(dock, 'reference', 'points', { x: 'x_s', y: 'reference_V', u: 'reference_u' });
                    await selectGridAndColumns(dock, 'calculation', 'points', { x: 'x_s', y: 'calc_V' });
                    await fillMeaning(dock, 'reference', { ...BASE_MEANING, uncertaintyMeaning: 'absolute-standard' });
                    await fillMeaning(dock, 'calculation', BASE_MEANING);
                    await confirmSide(dock, 'reference');
                    await confirmSide(dock, 'calculation');
                    await expect(applyButton).toBeEnabled({ timeout: 20_000 });
                    await applyButton.click();
                    await expect(figure).toContainText('uncertainty-zero-reference.csv');
                    await dismissNotifications(page);

                    const zeroReferenceCheckbox = figure.getByRole('checkbox', { name: 'Reference uncertainty bars', exact: true });
                    const missingCalculationCheckbox = figure.getByRole('checkbox', { name: 'Calculation uncertainty bars', exact: true });
                    const zeroReferenceOption = figure.locator('.nuke-reference-uncertainty-option').filter({ hasText: 'Reference' });
                    const missingCalculationOption = figure
                        .locator('.nuke-reference-uncertainty-option')
                        .filter({ hasText: 'Calculation' });
                    // Zero supplied values remain available; a missing uncertainty column is disabled with a reason.
                    await expect(zeroReferenceCheckbox).toBeChecked();
                    await expect(zeroReferenceCheckbox).toBeEnabled();
                    await expect(zeroReferenceOption.locator('.nuke-reference-uncertainty-state')).toHaveText('displayed');
                    await expect(missingCalculationCheckbox).toBeDisabled();
                    await expect(missingCalculationCheckbox).not.toBeChecked();
                    await expect(missingCalculationOption.locator('.nuke-reference-uncertainty-unavailable')).toContainText(
                        'unavailable: no supplied absolute standard uncertainty'
                    );
                    await expect(figure.locator('.nuke-reference-legend')).toContainText('Reference uncertainty bars');
                    await expect(figure.locator('.nuke-reference-legend')).not.toContainText('Calculation uncertainty bars');
                    expect(
                        await figure.locator('.nuke-reference-uncertainty-bar.nuke-reference-uncertainty-reference').count()
                    ).toBeGreaterThan(0);
                    expect(await figure.locator('.nuke-reference-uncertainty-bar.nuke-reference-uncertainty-calculation').count()).toBe(0);
                    await expect(readout).toContainText('Reference 2 V (supplied u 0 V; y ± u 2 V ± 0 V)');
                    await expect(readout).toContainText('Calculation 3 V (no supplied u)');
                    await ensureReferenceTableDetailsVisible(table);
                    await expect(table).toContainText('Reference supplied u');
                    await expect(table).toContainText('0 (2 ± 0)');
                    await expect(table).toContainText('not supplied');
                    const zeroCsvPromise = page.waitForEvent('download');
                    await figure.getByRole('button', { name: 'Export aligned CSV' }).click();
                    const zeroCsvSaved = await saveDownloadToDir(await zeroCsvPromise, tempDir, 'zero-');
                    const zeroCsv = parseCsvTable(fs.readFileSync(zeroCsvSaved.savedPath, 'utf8'));
                    expect(zeroCsv.header).toContain('reference_u');
                    expect(zeroCsv.header).toContain('calculation_u');
                    expect(csvColumn(zeroCsv, 'reference_u')).toEqual(['0', '0.5', '0.25', '0']);
                    expect(csvColumn(zeroCsv, 'calculation_u')).toEqual(['', '', '', '']);
                    await dismissNotifications(page);
                }
            );
        } finally {
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    });

    test('adds and removes multiple calculations up to the cap, refuses duplicate mappings and exports group legend/table/CSV/PNG', async ({
        page
    }, testInfo) => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-reference-expansion-group-'));
        try {
            await runReferenceCase(
                page,
                testInfo,
                {
                    prepareWorkspace: () => undefined,
                    interfaceMode: 'classic',
                    theme: 'nukeide-dark',
                    viewport: { width: 1024, height: 768 }
                },
                async () => {
                    await runCommand(page, 'Compare Reference Data');
                    const dock = page.locator('.nuke-notebook-results-widget');
                    await expect(dock).toBeVisible({ timeout: 20_000 });
                    await expect(dock.getByRole('tab', { name: 'Reference', exact: true })).toHaveAttribute('aria-selected', 'true');

                    await uploadCsv(dock, 'reference', 'group-reference.csv', GROUP_REFERENCE_CSV);
                    await uploadCsv(dock, 'calculation', 'group-calc-a.csv', GROUP_CALC_A_CSV);
                    await setSourceLabel(dock, 'reference', 'Group Ref');
                    await setSourceLabel(dock, 'calculation', 'Calc A');
                    await dock.locator('#nuke-reference-evidence-reference').selectOption('synthetic');
                    await dock.locator('#nuke-reference-evidence-calculation').selectOption('simulation');
                    await selectGridAndColumns(dock, 'reference', 'points', { x: 'x_s', y: 'reference_V', u: 'u_V' });
                    await selectGridAndColumns(dock, 'calculation', 'points', { x: 'x_s', y: 'calc_a_V', u: 'u_a' });
                    await fillMeaning(dock, 'reference', { ...BASE_MEANING, uncertaintyMeaning: 'absolute-standard' });
                    await fillMeaning(dock, 'calculation', { ...BASE_MEANING, uncertaintyMeaning: 'absolute-standard' });
                    await confirmSide(dock, 'reference');
                    await confirmSide(dock, 'calculation');
                    const applyButton = dock.getByRole('button', { name: 'Compare reference' });
                    await expect(applyButton).toBeEnabled({ timeout: 20_000 });
                    await applyButton.click();
                    const figure = dock.locator('section.nuke-reference-figure');
                    await expect(figure).toBeVisible({ timeout: 20_000 });
                    await expect(figure).toContainText('Calc A');
                    await dismissNotifications(page);

                    // After apply the setup is collapsed; Edit setup exposes Add calculation.
                    await dock.getByRole('button', { name: 'Edit setup' }).click();
                    const addButton = dock.locator('.nuke-reference-add-calculation');
                    await expect(addButton).toBeVisible({ timeout: 20_000 });
                    await expect(addButton).toHaveText('Add calculation');
                    await expect(addButton).toBeEnabled();
                    await expect(dock.locator('.nuke-reference-cap-note')).toHaveText('Up to three calculations can share one reference.');
                    await addButton.click();

                    const cards = calculationCards(dock);
                    await expect(cards).toHaveCount(2);
                    const card2 = cards.nth(1);
                    await expect(card2).toHaveClass(/\bactive\b/);
                    await expect(card2).toBeFocused();
                    await expect(dock.locator('#nuke-reference-group-heading-calculation-1')).toHaveText('Calculation 1: Calc A');
                    await expect(dock.locator('#nuke-reference-group-heading-calculation-2')).toHaveText('Calculation 2');

                    // Interacting with the frozen applied figure must not overwrite the added draft card activation.
                    const xScale = figure.locator('select[aria-label="X scale"]');
                    await xScale.selectOption('symlog');
                    await expect(xScale).toHaveValue('symlog');
                    await expect(card2).toHaveClass(/\bactive\b/);
                    await xScale.selectOption('linear');
                    await expect(xScale).toHaveValue('linear');
                    await expect(card2).toHaveClass(/\bactive\b/);

                    await uploadCsv(dock, 'calculation-2', 'group-calc-b.csv', GROUP_CALC_B_CSV);
                    await setSourceLabel(dock, 'calculation-2', 'Calc B');
                    await dock.locator('#nuke-reference-evidence-calculation-2').selectOption('simulation');
                    await selectGridAndColumns(dock, 'calculation-2', 'points', { x: 'x_s', y: 'calc_b_V', u: 'u_b' });
                    await fillMeaning(dock, 'calculation-2', { ...BASE_MEANING, uncertaintyMeaning: 'absolute-standard' });
                    await confirmSide(dock, 'calculation-2');
                    await expect(dock.locator('#nuke-reference-group-heading-calculation-2')).toHaveText('Calculation 2: Calc B');
                    await expect(applyButton).toBeEnabled({ timeout: 20_000 });
                    await expect(dock.locator('.nuke-reference-divergence')).toHaveText('Selection changed. Compare reference to update.');
                    await expect(figure.getByRole('button', { name: 'Export displayed result (CSV)' })).toBeVisible();

                    // Add the third calculation to reach the cap.
                    await addButton.click();
                    await expect(cards).toHaveCount(3);
                    const card3 = cards.nth(2);
                    await expect(card3).toHaveClass(/\bactive\b/);
                    await expect(card3).toBeFocused();
                    await expect(dock.locator('#nuke-reference-group-heading-calculation-3')).toHaveText('Calculation 3');
                    await expect(addButton).toBeDisabled();
                    await expect(dock.locator('.nuke-reference-cap-note')).toHaveText('Maximum of three calculations reached.');

                    // A duplicate source+mapping in card 3 is refused and disables Apply.
                    await uploadCsv(dock, 'calculation-3', 'group-calc-a.csv', GROUP_CALC_A_CSV);
                    await dock.locator('#nuke-reference-evidence-calculation-3').selectOption('simulation');
                    await selectGridAndColumns(dock, 'calculation-3', 'points', { x: 'x_s', y: 'calc_a_V', u: 'u_a' });
                    await fillMeaning(dock, 'calculation-3', { ...BASE_MEANING, uncertaintyMeaning: 'absolute-standard' });
                    await confirmSide(dock, 'calculation-3');
                    await expect(dock.locator('#nuke-reference-side-errors-calculation-3')).toContainText(/same source and mapping/i);
                    await expect(applyButton).toBeDisabled();

                    // Removing the third card clears the duplicate refusal and re-enables Apply.
                    await card3.locator('.nuke-reference-calc-remove').click();
                    await expect(cards).toHaveCount(2);
                    await expect(dock.locator('#nuke-reference-group-heading-calculation-3')).toHaveCount(0);
                    await expect(applyButton).toBeEnabled({ timeout: 20_000 });
                    await applyButton.click();
                    await expect(figure).toBeVisible({ timeout: 20_000 });
                    await expect(figure.getByRole('button', { name: 'Export aligned CSV' })).toBeVisible();
                    await dismissNotifications(page);

                    const applied = dock.locator('.nuke-reference-applied');
                    await expect(applied).toContainText('Group Ref');
                    await expect(applied).toContainText('Calculation 1');
                    await expect(applied).toContainText('Calculation 2');
                    await expect(applied).toContainText('Calc A');
                    await expect(applied).toContainText('Calc B');

                    // Group legend labels, unique markers and distinct dashes.
                    const legend = figure.locator('.nuke-reference-legend');
                    await expect(legend).toContainText('Reference');
                    await expect(figure.locator('.nuke-reference-legend-name')).toHaveText(['Calc A', 'Calc B']);
                    await expect(figure.locator('.nuke-reference-legend .nuke-reference-marker-calculation-2')).toHaveCount(1);
                    await expect(figure.locator('.nuke-reference-legend .nuke-reference-marker-calculation')).toHaveCount(2);
                    const legendDashes = await figure
                        .locator('.nuke-reference-legend-line')
                        .evaluateAll((nodes) =>
                            nodes.map((node) => node.getAttribute('stroke-dasharray')).filter((value): value is string => !!value)
                        );
                    expect(new Set(legendDashes).size).toBeGreaterThanOrEqual(2);
                    await expect(figure.locator('.nuke-reference-overlay path.nuke-reference-series-calculation').first()).toBeVisible();
                    await expect(figure.locator('.nuke-reference-overlay path.nuke-reference-series-calculation-2').first()).toBeVisible();

                    // Row inspection and active focus switch preserve the active row while updating the readout/table.
                    const chart = figure.locator('.nuke-reference-chart');
                    const readout = figure.locator('.nuke-reference-readout');
                    await chart.focus();
                    await page.keyboard.press('ArrowRight');
                    await expect(readout).toContainText('Row 2 of 3');
                    await figure.getByRole('button', { name: 'Focus Calc A' }).click();
                    await expect(figure.getByRole('button', { name: 'Focus Calc A' })).toHaveAttribute('aria-pressed', 'true');
                    await expect(figure.getByRole('button', { name: 'Focus Calc B' })).toHaveAttribute('aria-pressed', 'false');
                    await expect(readout).toContainText('Row 2 of 3');
                    await expect(readout).toContainText('Active Calc A');
                    await figure.getByRole('button', { name: 'Focus Calc B' }).click();
                    await expect(figure.getByRole('button', { name: 'Focus Calc B' })).toHaveAttribute('aria-pressed', 'true');
                    await expect(figure.getByRole('button', { name: 'Focus Calc A' })).toHaveAttribute('aria-pressed', 'false');
                    await expect(readout).toContainText('Row 2 of 3');
                    await expect(readout).toContainText('Active Calc B');
                    await expect(figure.locator('.nuke-reference-table-row[aria-current="true"]')).toHaveAttribute('data-row-index', '1');

                    // Hide Calc A; Calc B stays visible and its last-visible checkbox is disabled.
                    await figure.getByLabel('Show Calc A').click();
                    await expect(figure.getByLabel('Show Calc A')).not.toBeChecked();
                    await expect(figure.getByLabel('Show Calc B')).toBeDisabled();
                    await expect(figure.locator('.nuke-reference-hidden-count')).toHaveText('Showing 1 of 2 calculations; 1 hidden.');
                    const hiddenLegend = figure.locator('.nuke-reference-legend-member-hidden');
                    await expect(hiddenLegend).toHaveCount(1);
                    await expect(hiddenLegend).toContainText('Calc A');
                    await expect(hiddenLegend).toContainText('hidden');
                    await expect(figure.locator('.nuke-reference-source-hidden')).toHaveCount(1);
                    await expect(figure.locator('.nuke-reference-source-hidden')).toContainText('Calc A');
                    await expect(figure.locator('.nuke-reference-pair-meta')).toContainText('1 hidden calculation');
                    await expect(figure.locator('.nuke-reference-table-summary')).toContainText('Active calculation: Calc B');
                    await expect(figure.locator('.nuke-reference-table-summary')).toContainText('Displayed calculations: Calc B');
                    await expect(figure.locator('.nuke-reference-table-summary')).toContainText('Hidden calculations: 1');

                    // Compact expanded table lists every member value/u/metric/reason including the hidden member.
                    await resizeDockToWidth(page, 226);
                    const table = figure.locator('.nuke-reference-table');
                    await expect(table).toHaveClass(/nuke-reference-table-compact/);
                    await table.getByRole('button', { name: 'Expand table' }).click();
                    await expect(table.getByRole('button', { name: 'Collapse table' })).toBeVisible();
                    await expect(table).toContainText('Calc A (hidden) value');
                    await expect(table).toContainText('Calc A (hidden) supplied u');
                    await expect(table).toContainText('Calc A (hidden) Calculation / reference');
                    await expect(table).toContainText('Calc A (hidden) mask reasons');
                    await expect(table).toContainText('Calc B (active) value');
                    await expect(table).toContainText('Calc B (active) supplied u');
                    await expect(table).toContainText('Calc B (active) Calculation / reference');
                    await expect(table).toContainText('Hidden calculations');
                    await resizeDockToWidth(page, 509);
                    await expect(figure.locator('.nuke-reference-table-compact table')).toBeVisible();
                    await figure.getByRole('button', { name: 'Expand analysis' }).click();
                    const analysis = page.locator('#nuke-notebook-reference-analysis');
                    const wide = analysis.locator('table.nuke-reference-table-wide');
                    await expect(wide).toBeVisible();
                    await expect(dock).toBeHidden();
                    await expect(wide).toContainText('Calc A (hidden)');
                    await expect(wide).toContainText('Calc B');
                    await expect(wide).toContainText('Reference supplied u (V)');
                    await expect(wide).toContainText('Calculation / reference');
                    await expect(wide).toContainText('Masked: zero reference');

                    expect(
                        await wide
                            .locator('tbody tr')
                            .first()
                            .evaluate((row) => row.getBoundingClientRect().height)
                    ).toBeLessThan(48);
                    await analysis.getByRole('button', { name: 'Back to Results' }).click();
                    await expect(dock).toBeVisible();
                    await expect(analysis).toHaveCount(0);
                    await expect(figure.getByRole('button', { name: 'Expand analysis' })).toBeFocused();
                    // Long-format group CSV: 3 rows x 2 members in row-major/member order, hidden member displayed=false.
                    const csvPromise = page.waitForEvent('download');
                    await figure.getByRole('button', { name: 'Export aligned CSV' }).click();
                    const csvSaved = await saveDownloadToDir(await csvPromise, tempDir, 'group-');
                    expect(csvSaved.filename).toMatch(/^reference-group-group-ref-vs-calc-a-calc-b-[0-9a-f]{8}\.csv$/);
                    const csv = parseCsvTable(fs.readFileSync(csvSaved.savedPath, 'utf8'));
                    expect(csv.header.slice(0, 3)).toEqual(['member_ordinal', 'member_label', 'displayed']);
                    expect(csv.header).toContain('reference_u');
                    expect(csv.header).toContain('calculation_u');
                    expect(csv.rows).toHaveLength(6);
                    expect(new Set(csvColumn(csv, 'reference_id'))).toEqual(new Set(['reference']));
                    expect(csvColumn(csv, 'calculation_id')).toEqual([
                        'calculation-1',
                        'calculation-2',
                        'calculation-1',
                        'calculation-2',
                        'calculation-1',
                        'calculation-2'
                    ]);
                    expect(csvColumn(csv, 'member_ordinal')).toEqual(['1', '2', '1', '2', '1', '2']);
                    expect(csvColumn(csv, 'member_label')).toEqual(['Calc A', 'Calc B', 'Calc A', 'Calc B', 'Calc A', 'Calc B']);
                    expect(csvColumn(csv, 'displayed')).toEqual(['false', 'true', 'false', 'true', 'false', 'true']);
                    expect(csvColumn(csv, 'reference_value')).toEqual(['2', '2', '0', '0', '-4', '-4']);
                    expect(csvColumn(csv, 'calculation_value')).toEqual(['3', '2.5', '1', '0.5', '-3', '0']);
                    expect(csvColumn(csv, 'reference_u')).toEqual(['0.2', '0.2', '0.1', '0.1', '0', '0']);
                    expect(csvColumn(csv, 'calculation_u')).toEqual(['0.2', '0.1', '0.1', '0.2', '0', '0.3']);
                    expect(csvColumn(csv, 'ratio')).toEqual(['1.5', '1.25', '', '', '0.75', '0']);
                    expect(csvColumn(csv, 'ratio_mask_reason')).toEqual(['', '', 'zero-reference', 'zero-reference', '', '']);
                    expect(csvColumn(csv, 'signed_residual')[4]).toBe('1');
                    expect(csvColumn(csv, 'signed_residual')[5]).toBe('4');
                    await expect(figure.locator('.nuke-reference-export-feedback')).toContainText(`Exported ${csvSaved.filename}.`);
                    await dismissNotifications(page);

                    // Group PNG export includes the group discriminator and renders a real non-blank image.
                    const pngPromise = page.waitForEvent('download');
                    await figure.getByRole('button', { name: 'Export PNG' }).click();
                    const pngSaved = await saveDownloadToDir(await pngPromise, tempDir, 'group-');
                    expect(pngSaved.filename).toMatch(/^reference-group-group-ref-vs-calc-a-calc-b-delta-[0-9a-f]{8}\.png$/);
                    const pngBytes = fs.readFileSync(pngSaved.savedPath);
                    expect(pngBytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
                    const png = readPng(pngBytes);
                    expect(png.width).toBeGreaterThanOrEqual(700);
                    expect(png.height).toBeGreaterThan(400);
                    expect(countNonBackgroundPixels(png)).toBeGreaterThan(10_000);
                    await expect(page.locator('.nuke-reference-export-offscreen')).toHaveCount(0);
                    await expect(figure.locator('.nuke-reference-export-feedback')).toContainText(`Exported ${pngSaved.filename}.`);
                    await dismissNotifications(page);
                }
            );
        } finally {
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    });

    test('saves and previews portable comparison sessions, restores a detached snapshot and rejects malformed or oversized files', async ({
        page
    }, testInfo) => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-reference-expansion-portable-'));
        try {
            await runReferenceCase(
                page,
                testInfo,
                {
                    prepareWorkspace: () => undefined,
                    interfaceMode: 'workbench',
                    theme: 'nukeide-light',
                    viewport: { width: 1440, height: 960 }
                },
                async (app) => {
                    await runCommand(page, 'Compare Reference Data');
                    const dock = page.locator('.nuke-notebook-results-widget');
                    await expect(dock).toBeVisible({ timeout: 20_000 });
                    await expect(dock.getByRole('tab', { name: 'Reference', exact: true })).toHaveAttribute('aria-selected', 'true');

                    // Build one reference plus two calculations directly in multi-calculation mode.
                    await dock.getByRole('button', { name: 'Add calculation' }).click();
                    const cards = calculationCards(dock);
                    await expect(cards).toHaveCount(2);
                    await uploadCsv(dock, 'reference', 'portable-reference.csv', PORTABLE_REFERENCE_CSV);
                    await uploadCsv(dock, 'calculation-1', 'portable-calc-a.csv', PORTABLE_CALC_A_CSV);
                    await uploadCsv(dock, 'calculation-2', 'portable-calc-b.csv', PORTABLE_CALC_B_CSV);
                    await setSourceLabel(dock, 'reference', 'Portable Ref');
                    await setSourceLabel(dock, 'calculation-1', 'Calc A');
                    await setSourceLabel(dock, 'calculation-2', 'Calc B');
                    await dock.locator('#nuke-reference-evidence-reference').selectOption('synthetic');
                    await dock.locator('#nuke-reference-evidence-calculation-1').selectOption('simulation');
                    await dock.locator('#nuke-reference-evidence-calculation-2').selectOption('synthetic');
                    await selectGridAndColumns(dock, 'reference', 'points', { x: 'x_s', y: 'reference_V', u: 'reference_u' });
                    await selectGridAndColumns(dock, 'calculation-1', 'points', { x: 'x_s', y: 'calc_a_V', u: 'calc_a_u' });
                    await selectGridAndColumns(dock, 'calculation-2', 'points', { x: 'x_s', y: 'calc_b_V' });
                    await fillMeaning(dock, 'reference', { ...BASE_MEANING, uncertaintyMeaning: 'absolute-standard' });
                    await fillMeaning(dock, 'calculation-1', { ...BASE_MEANING, uncertaintyMeaning: 'absolute-standard' });
                    await fillMeaning(dock, 'calculation-2', BASE_MEANING);
                    await confirmSide(dock, 'reference');
                    await confirmSide(dock, 'calculation-1');
                    await confirmSide(dock, 'calculation-2');
                    const applyButton = dock.getByRole('button', { name: 'Compare reference' });
                    await expect(applyButton).toBeEnabled({ timeout: 20_000 });
                    await applyButton.click();
                    const figure = dock.locator('section.nuke-reference-figure');
                    await expect(figure).toBeVisible({ timeout: 20_000 });
                    await dismissNotifications(page);

                    // View state: ratio metric, log10 X, reference + Calc A bars, Calc B hidden.
                    await expect(figure.locator('.nuke-reference-pair-title')).toContainText('Portable Ref');
                    await expect(figure.locator('.nuke-reference-pair-title')).toContainText('Calc A');
                    await expect(figure.locator('.nuke-reference-pair-title')).toContainText('Calc B');
                    await figure.locator('select[aria-label="Metric"]').selectOption('ratio');
                    await figure.locator('select[aria-label="X scale"]').selectOption('log10');
                    await expect(figure.locator('select[aria-label="Metric"]')).toHaveValue('ratio');
                    await expect(figure.locator('select[aria-label="X scale"]')).toHaveValue('log10');
                    const referenceBars = figure.getByRole('checkbox', { name: 'Reference uncertainty bars', exact: true });
                    const calcABars = figure.getByRole('checkbox', { name: 'Calc A uncertainty bars', exact: true });
                    const calcBBars = figure.getByRole('checkbox', { name: 'Calc B uncertainty bars', exact: true });
                    await expect(referenceBars).toBeChecked();
                    await expect(calcABars).not.toBeChecked();
                    await expect(calcBBars).toBeDisabled();
                    await calcABars.check();
                    await expect(calcABars).toBeChecked();
                    await figure.getByLabel('Show Calc B').click();
                    await expect(figure.getByLabel('Show Calc B')).not.toBeChecked();
                    await expect(figure.locator('.nuke-reference-hidden-count')).toHaveText('Showing 1 of 2 calculations; 1 hidden.');
                    await expect(figure.locator('.nuke-reference-source-hidden')).toContainText('Calc B');

                    // Save comparison dialog explains the portable contents and includes the hidden calculation.
                    const saveButton = dock.locator('.nuke-reference-save-comparison');
                    await expect(saveButton).toBeEnabled();
                    await saveButton.click();
                    const saveDialog = page.locator('.nuke-reference-save-dialog');
                    await expect(saveDialog).toBeVisible({ timeout: 20_000 });
                    await expect(saveDialog.locator('.nuke-dialog-title')).toHaveText('Save comparison snapshot');
                    await expect(saveDialog).toContainText('selected numeric data, labels, citations and SHA-256 digests');
                    await expect(saveDialog).toContainText('Private or restricted data');
                    await expect(saveDialog).toContainText(
                        'only download and share this file when you are allowed to share the included data'
                    );
                    await expect(saveDialog).toContainText('Nothing is uploaded or stored automatically.');
                    await expect(saveDialog).toContainText('Included sources');
                    await expect(saveDialog.locator('.nuke-reference-portable-sources li')).toHaveCount(3);
                    const saveSources = saveDialog.locator('.nuke-reference-portable-sources');
                    await expect(saveSources).toContainText('Portable Ref');
                    await expect(saveSources).toContainText('Calc A');
                    await expect(saveSources).toContainText('Calculation 2 (hidden in the current view):');
                    await expect(saveSources).toContainText('Calc B');
                    await expect(saveSources).toContainText('SHA-256');
                    await expect(saveDialog).toContainText('No file is written until you choose Download comparison file.');
                    const saveDownloadPromise = page.waitForEvent('download');
                    await saveDialog.getByRole('button', { name: 'Download comparison file' }).click();
                    const saveSaved = await saveDownloadToDir(await saveDownloadPromise, tempDir);
                    expect(saveSaved.filename).toMatch(/^comparison-.*\.nuke-comparison\.json$/);
                    const portablePath = saveSaved.savedPath;
                    const portableText = fs.readFileSync(portablePath, 'utf8');
                    const portableBytes = fs.readFileSync(portablePath);
                    expect(portableBytes.byteLength).toBeGreaterThan(0);
                    expect(portableBytes.byteLength).toBeLessThan(1_048_576);
                    const portable = JSON.parse(portableText) as {
                        format: string;
                        version: number;
                        application: { name: string; version: string };
                        reference: { label: string; evidence: string; values: string[] };
                        calculations: Array<{ label: string; evidence: string }>;
                        view: {
                            metric: string;
                            x: { kind: string };
                            overlay: { kind: string };
                            derived: { kind: string };
                            active: number;
                            visible: number[];
                            bars: { reference: boolean; calculations: number[] };
                        };
                    };
                    expect(portable.format).toBe('nuke-comparison');
                    expect(portable.version).toBe(1);
                    expect(portable.application.name).toBe('NukeIDE');
                    expect(typeof portable.application.version).toBe('string');
                    expect(portable.reference.label).toBe('Portable Ref');
                    expect(portable.reference.evidence).toBe('synthetic');
                    expect(Array.isArray(portable.reference.values)).toBe(true);
                    expect(portable.calculations).toHaveLength(2);
                    expect(portable.calculations.map((entry) => entry.label)).toEqual(['Calc A', 'Calc B']);
                    expect(portable.calculations[0].evidence).toBe('simulation');
                    expect(portable.calculations[1].evidence).toBe('synthetic');
                    expect(portable.view.metric).toBe('ratio');
                    expect(portable.view.x).toEqual({ kind: 'log10' });
                    expect(portable.view.overlay).toEqual({ kind: 'linear' });
                    expect(portable.view.derived).toEqual({ kind: 'linear' });
                    expect(portable.view.active).toBe(1);
                    expect(portable.view.visible).toEqual([1]);
                    expect(portable.view.bars).toEqual({ reference: true, calculations: [1] });
                    for (const forbidden of [
                        '"id":',
                        '"slotId":',
                        '"draftFingerprint":',
                        '"rows":',
                        '"delta":',
                        '"relative":',
                        'file:',
                        'notebook://',
                        '/tmp/',
                        app.workspace
                    ]) {
                        expect(portableText).not.toContain(forbidden);
                    }
                    await expect(saveDialog).toHaveCount(0);
                    await expect(page.locator('.theia-notifications-overlay')).toContainText('Saved portable comparison', {
                        timeout: 20_000
                    });
                    await dismissNotifications(page);

                    // Open preview then Cancel: state is preserved.
                    const openButton = dock.locator('.nuke-reference-open-comparison');
                    const openFileChooser = async (): Promise<void> => {
                        const chooserPromise = page.waitForEvent('filechooser');
                        await openButton.click();
                        const chooser = await chooserPromise;
                        await chooser.setFiles(portablePath);
                    };
                    const titleBefore = normalizeText(await figure.locator('.nuke-reference-pair-title').innerText());
                    await expect(openButton).toBeEnabled();
                    await openFileChooser();
                    const openDialog = page.locator('.nuke-reference-open-dialog');
                    await expect(openDialog).toBeVisible({ timeout: 20_000 });
                    await expect(openDialog.locator('.nuke-dialog-title')).toHaveText('Open comparison snapshot');
                    await expect(openDialog).toContainText('Restored snapshot');
                    await expect(openDialog).toContainText('Included sources');
                    await expect(openDialog).toContainText('Portable Ref');
                    await expect(openDialog).toContainText('Calc A');
                    await expect(openDialog).toContainText('Calc B');
                    await expect(openDialog).toContainText('Synthetic');
                    await expect(openDialog).toContainText('Simulation');
                    await expect(openDialog).toContainText('3 rows per series');
                    await expect(openDialog).toContainText('saved by application version');
                    await expect(openDialog.getByRole('button', { name: 'Open frozen copy' })).toBeVisible();
                    await openDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
                    await expect(openDialog).toHaveCount(0);
                    await expect(figure).toBeVisible();
                    expect(normalizeText(await figure.locator('.nuke-reference-pair-title').innerText())).toBe(titleBefore);
                    await expect(figure.locator('select[aria-label="Metric"]')).toHaveValue('ratio');
                    await expect(figure.locator('select[aria-label="X scale"]')).toHaveValue('log10');
                    await expect(figure.locator('.nuke-reference-hidden-count')).toHaveText('Showing 1 of 2 calculations; 1 hidden.');
                    await expect(dock.locator('.nuke-reference-restored-note')).toHaveCount(0);

                    // Same file reselect works and opens the frozen copy.
                    await expect(dock.locator('.nuke-reference-open-comparison-input')).toHaveValue('');
                    await openFileChooser();
                    await expect(openDialog).toBeVisible({ timeout: 20_000 });
                    await openDialog.getByRole('button', { name: 'Open frozen copy' }).click();
                    await expect(openDialog).toHaveCount(0);
                    const restoredNote = dock.locator('.nuke-reference-restored-note');
                    await expect(restoredNote).toBeVisible({ timeout: 20_000 });
                    await expect(restoredNote).toHaveAttribute('role', 'status');
                    await expect(restoredNote).toContainText('Showing a detached restored snapshot.');
                    await expect(page.locator('.theia-notifications-overlay')).toContainText('Opened restored comparison snapshot', {
                        timeout: 20_000
                    });
                    await dismissNotifications(page);

                    const restoredFigure = figure;
                    await expect(restoredFigure).toBeVisible();
                    await expect(restoredFigure.locator('.nuke-reference-pair-title')).toContainText('Portable Ref');
                    await expect(restoredFigure.locator('.nuke-reference-pair-title')).toContainText('Calc A');
                    await expect(restoredFigure.locator('.nuke-reference-pair-title')).toContainText('Calc B');
                    await expect(restoredFigure.locator('select[aria-label="Metric"]')).toHaveValue('ratio');
                    await expect(restoredFigure.locator('select[aria-label="X scale"]')).toHaveValue('log10');
                    await expect(restoredFigure.getByRole('checkbox', { name: 'Reference uncertainty bars', exact: true })).toBeChecked();
                    await expect(restoredFigure.getByRole('checkbox', { name: 'Calc A uncertainty bars', exact: true })).toBeChecked();
                    await expect(restoredFigure.getByRole('checkbox', { name: 'Calc B uncertainty bars', exact: true })).toBeDisabled();
                    await expect(restoredFigure.getByLabel('Show Calc B')).not.toBeChecked();
                    await expect(restoredFigure.locator('.nuke-reference-hidden-count')).toHaveText(
                        'Showing 1 of 2 calculations; 1 hidden.'
                    );
                    await expect(restoredFigure.locator('.nuke-reference-source-hidden')).toContainText('Calc B');
                    const restoredReadout = restoredFigure.locator('.nuke-reference-readout');
                    await expect(restoredReadout).toContainText('Row 1 of 3');
                    await expect(restoredReadout).toContainText('Reference 2 V');
                    await expect(restoredReadout).toContainText('Calc A 3 V');
                    await expect(restoredReadout).toContainText('Calc B 2.5 V');
                    const restoredTable = restoredFigure.locator('.nuke-reference-table');
                    await expect(restoredTable).toContainText('Calc A');

                    // Restored active/visible controls work and exports still work.
                    await restoredFigure.getByLabel('Show Calc B').check();
                    await expect(restoredFigure.getByLabel('Show Calc B')).toBeChecked();
                    await expect(restoredFigure.locator('.nuke-reference-hidden-count')).toHaveText(
                        'Showing 2 of 2 calculations; 0 hidden.'
                    );
                    await expect(restoredTable).toContainText('Calc B');
                    await restoredFigure.getByRole('button', { name: 'Focus Calc B' }).click();
                    await expect(restoredFigure.getByRole('button', { name: 'Focus Calc B' })).toHaveAttribute('aria-pressed', 'true');
                    await expect(restoredFigure.locator('.nuke-reference-readout')).toContainText('Row 1 of 3');
                    await expect(restoredFigure.locator('.nuke-reference-readout')).toContainText('Active Calc B');
                    await expect(restoredFigure.locator('.nuke-reference-table-summary')).toContainText('Active calculation: Calc B');

                    const restoredCsvPromise = page.waitForEvent('download');
                    await restoredFigure.getByRole('button', { name: 'Export aligned CSV' }).click();
                    const restoredCsvSaved = await saveDownloadToDir(await restoredCsvPromise, tempDir, 'restored-');
                    expect(restoredCsvSaved.filename).toMatch(/^reference-group-portable-ref-vs-calc-a-calc-b-[0-9a-f]{8}\.csv$/);
                    const restoredCsv = parseCsvTable(fs.readFileSync(restoredCsvSaved.savedPath, 'utf8'));
                    expect(restoredCsv.header.slice(0, 3)).toEqual(['member_ordinal', 'member_label', 'displayed']);
                    expect(restoredCsv.rows).toHaveLength(6);
                    expect(csvColumn(restoredCsv, 'member_label')).toEqual(['Calc A', 'Calc B', 'Calc A', 'Calc B', 'Calc A', 'Calc B']);
                    expect(csvColumn(restoredCsv, 'displayed')).toEqual(['true', 'true', 'true', 'true', 'true', 'true']);
                    expect(csvColumn(restoredCsv, 'ratio')[0]).toBe('1.5');
                    await expect(restoredFigure.locator('.nuke-reference-export-feedback')).toContainText(
                        `Exported ${restoredCsvSaved.filename}.`
                    );
                    await dismissNotifications(page);

                    const restoredPngPromise = page.waitForEvent('download');
                    await restoredFigure.getByRole('button', { name: 'Export PNG' }).click();
                    const restoredPngSaved = await saveDownloadToDir(await restoredPngPromise, tempDir, 'restored-');
                    expect(restoredPngSaved.filename).toMatch(/^reference-group-portable-ref-vs-calc-a-calc-b-ratio-[0-9a-f]{8}\.png$/);
                    const restoredPng = readPng(fs.readFileSync(restoredPngSaved.savedPath));
                    expect(restoredPng.width).toBeGreaterThanOrEqual(700);
                    expect(restoredPng.height).toBeGreaterThan(400);
                    expect(countNonBackgroundPixels(restoredPng)).toBeGreaterThan(10_000);
                    await expect(page.locator('.nuke-reference-export-offscreen')).toHaveCount(0);
                    await dismissNotifications(page);

                    // Save again roundtrip from the restored snapshot with both members visible.
                    await dock.locator('.nuke-reference-save-comparison').click();
                    const roundtripDialog = page.locator('.nuke-reference-save-dialog');
                    await expect(roundtripDialog).toBeVisible({ timeout: 20_000 });
                    const roundtripPromise = page.waitForEvent('download');
                    await roundtripDialog.getByRole('button', { name: 'Download comparison file' }).click();
                    const roundtripSaved = await saveDownloadToDir(await roundtripPromise, tempDir, 'roundtrip-');
                    expect(roundtripSaved.filename).toMatch(/^comparison-.*\.nuke-comparison\.json$/);
                    const roundtripText = fs.readFileSync(roundtripSaved.savedPath, 'utf8');
                    expect(Buffer.byteLength(roundtripText, 'utf8')).toBeLessThan(1_048_576);
                    const roundtrip = JSON.parse(roundtripText) as {
                        format: string;
                        calculations: Array<{ label: string }>;
                        view: {
                            metric: string;
                            x: { kind: string };
                            active: number;
                            visible: number[];
                            bars: { reference: boolean; calculations: number[] };
                        };
                    };
                    expect(roundtrip.format).toBe('nuke-comparison');
                    expect(roundtrip.calculations.map((entry) => entry.label)).toEqual(['Calc A', 'Calc B']);
                    expect(roundtrip.view.metric).toBe('ratio');
                    expect(roundtrip.view.x).toEqual({ kind: 'log10' });
                    expect(roundtrip.view.active).toBe(2);
                    expect(roundtrip.view.visible).toEqual([1, 2]);
                    expect(roundtrip.view.bars).toEqual({ reference: true, calculations: [1] });
                    for (const forbidden of ['"id":', '"slotId":', '"draftFingerprint":', '"rows":', 'file:', '/tmp/', app.workspace]) {
                        expect(roundtripText).not.toContain(forbidden);
                    }
                    await dismissNotifications(page);

                    // Malformed, duplicate-key and oversized files show bounded errors and preserve restored state.
                    const openInput = dock.locator('.nuke-reference-open-comparison-input');
                    const overlay = page.locator('.theia-notifications-overlay');
                    const titleAfterRestore = normalizeText(await restoredFigure.locator('.nuke-reference-pair-title').innerText());
                    const expectRejected = async (name: string, buffer: Buffer, pattern: RegExp): Promise<void> => {
                        await openInput.setInputFiles({ name, mimeType: 'application/json', buffer });
                        await expect(overlay).toContainText(pattern, { timeout: 15_000 });
                        const messages = (await overlay.locator('.theia-notification-message').allTextContents()).map((text) =>
                            normalizeText(text)
                        );
                        const matched = messages.find((text) => pattern.test(text));
                        expect(matched, `notification matching ${pattern}`).toBeTruthy();
                        expect(matched!.length).toBeLessThanOrEqual(400);
                        await expect(page.locator('.nuke-reference-open-dialog')).toHaveCount(0);
                        await expect(restoredFigure).toBeVisible();
                        expect(normalizeText(await restoredFigure.locator('.nuke-reference-pair-title').innerText())).toBe(
                            titleAfterRestore
                        );
                        await expect(restoredNote).toBeVisible();
                        await expect(restoredFigure.locator('select[aria-label="Metric"]')).toHaveValue('ratio');
                        await dismissNotifications(page);
                    };
                    await expectRejected(
                        'duplicate-key.nuke-comparison.json',
                        Buffer.from('{"format":"nuke-comparison","format":"nuke-comparison"}', 'utf8'),
                        /Duplicate JSON object key/
                    );
                    await expectRejected(
                        'truncated.nuke-comparison.json',
                        Buffer.from('{"format":"nuke-comparison",', 'utf8'),
                        /Unterminated JSON object/
                    );
                    await expectRejected(
                        'oversize.nuke-comparison.json',
                        Buffer.alloc(1_048_577, 0x20),
                        /larger than the 1 MiB import limit and was not read/i
                    );
                }
            );
        } finally {
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    });
});
