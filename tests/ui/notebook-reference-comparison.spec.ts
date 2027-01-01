import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import * as fs from 'fs';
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
 * Real-browser Reference comparison evidence:
 * - Compare Reference Data from Welcome with no notebook, repeat invocation,
 *   mode switch before the two-output guard, local CSV point files, leading
 *   comments, explicit metadata confirmation, experiment C/E, exports, pending
 *   edits and Clear reference.
 * - Classic/dark narrow bins workflow with true bounds, formula-safe CSV,
 *   compact/expanded table, step plot, overflow-free SVG text and refusal of a
 *   changed bin edge without replacing the applied snapshot.
 * - Live notebook output and frozen pin bridge: source selection, run context,
 *   notebook bytes unchanged, pin after notebook close, unpin frozen copy.
 *
 * Uses only invented synthetic inputs. Enable with NUKE_NOTEBOOK_E2E=1.
 */

test.skip(
    !process.env.NUKE_NOTEBOOK_E2E,
    'set NUKE_NOTEBOOK_E2E=1 to run the notebook Reference comparison browser spec (needs a built browser bundle and downloaded plugins)'
);

const SYNTHETIC_POINT_REFERENCE = 'x_s,reference_V,u_V\n0,2,0.2\n1,0,0.1\n2,-4,0\n3,1e-6,1e-8\n';
const SYNTHETIC_POINT_CALCULATION = 'x_s,calc_V\n0,3\n1,1\n2,-3\n3,8e-7\n';
const SYNTHETIC_BINS_REFERENCE = 'lo_eV,hi_eV,reference,u\n1,2,10,0.4123456789123456\n2,4,5,0.1\n4,8,0,0\n';
const SYNTHETIC_BINS_CALCULATION = 'lo_eV,hi_eV,calc\n1,2,9\n2,4,6\n4,8,0\n';
const SYNTHETIC_BINS_CALCULATION_SHIFTED = 'lo_eV,hi_eV,calc\n1,2,9\n2,4.1,6\n4,8,0\n';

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

function syntheticChartOutput(title: string, x: readonly number[], y: readonly number[]): Record<string, unknown> {
    return {
        output_type: 'display_data',
        metadata: {},
        data: {
            'text/plain': [title],
            'application/vnd.plotly.v1+json': {
                data: [{ name: title, type: 'scatter', mode: 'lines+markers', x: [...x], y: [...y] }],
                layout: {
                    title: { text: title },
                    xaxis: { title: { text: 'Time [s]' } },
                    yaxis: { title: { text: 'Signal [V]' } }
                }
            }
        },
        execution_count: 1
    };
}

function syntheticTableOutput(x: readonly number[], y: readonly number[], u: readonly number[]): Record<string, unknown> {
    return {
        output_type: 'display_data',
        metadata: {},
        data: {
            'text/plain': ['Synthetic calculation table'],
            'application/vnd.dataresource+json': {
                schema: {
                    fields: [
                        { name: 'x', type: 'number' },
                        { name: 'y', type: 'number' },
                        { name: 'u', type: 'number' }
                    ]
                },
                data: x.map((value, index) => ({ x: value, y: y[index], u: u[index] }))
            }
        },
        execution_count: 2
    };
}

function writeNotebookWithCalculation(workspace: string): string {
    return writeNotebook(
        workspace,
        'reference-source.ipynb',
        [
            {
                cellType: 'code',
                id: 'calc-chart-cell',
                source: 'display(calculation)',
                execution_count: 1,
                outputs: [syntheticChartOutput('Synthetic calculation chart', [0, 1, 2, 3], [3, 1, -3, 8e-7])]
            },
            {
                cellType: 'code',
                id: 'calc-table-cell',
                source: 'display(calculation_table)',
                execution_count: 2,
                outputs: [syntheticTableOutput([0, 1, 2, 3], [3, 1, -3, 8e-7], [0.1, 0.05, 0.2, 0.001])]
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

function referenceGroup(dock: Locator): Locator {
    return dock.locator('section.nuke-reference-group[aria-labelledby="nuke-reference-group-heading-reference"]');
}

function calculationGroup(dock: Locator): Locator {
    return dock.locator('section.nuke-reference-group[aria-labelledby="nuke-reference-group-heading-calculation"]');
}

async function uploadCsv(dock: Locator, role: 'reference' | 'calculation', name: string, content: string): Promise<void> {
    const group = role === 'reference' ? referenceGroup(dock) : calculationGroup(dock);
    const input = group.locator(`#nuke-reference-file-input-${role}`);
    await input.setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(content, 'utf8') });
    await expect(group.locator(`#nuke-reference-source-label-${role}`)).toHaveValue(name, { timeout: 20_000 });
}

async function fillMeaning(
    dock: Locator,
    role: 'reference' | 'calculation',
    meaning: {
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
): Promise<void> {
    const group = role === 'reference' ? referenceGroup(dock) : calculationGroup(dock);
    for (const field of ['quantity', 'unit', 'coordinate', 'coordinateUnit', 'normalization', 'region', 'state'] as const) {
        await group.locator(`#nuke-reference-${role}-meaning-${field}`).fill(meaning[field]);
    }
    await group.locator(`#nuke-reference-${role}-meaning-sampling`).selectOption(meaning.sampling);
    if (meaning.particle !== undefined) {
        await group.locator(`#nuke-reference-${role}-meaning-particle`).fill(meaning.particle);
    }
    if (meaning.score !== undefined) {
        await group.locator(`#nuke-reference-${role}-meaning-score`).fill(meaning.score);
    }
    if (meaning.spectral !== undefined) {
        await group.locator(`#nuke-reference-${role}-meaning-spectral`).selectOption(meaning.spectral);
    }
    if (meaning.uncertaintyMeaning !== undefined) {
        await group.locator(`#nuke-reference-${role}-meaning-uncertaintyMeaning`).selectOption(meaning.uncertaintyMeaning);
    }
}

async function selectGridAndColumns(
    dock: Locator,
    role: 'reference' | 'calculation',
    grid: 'points' | 'bins',
    columns: { readonly x?: string; readonly y: string; readonly u?: string; readonly low?: string; readonly high?: string }
): Promise<void> {
    const group = role === 'reference' ? referenceGroup(dock) : calculationGroup(dock);
    await group.locator(`#nuke-reference-grid-${role}`).selectOption(grid);
    if (grid === 'points') {
        await group.locator(`#nuke-reference-${role}-column-x`).selectOption({ label: columns.x! });
        await group.locator(`#nuke-reference-${role}-column-y`).selectOption({ label: columns.y });
        await group.locator(`#nuke-reference-${role}-column-u`).selectOption(columns.u ? { label: columns.u } : { label: 'None' });
    } else {
        await group.locator(`#nuke-reference-${role}-column-low`).selectOption({ label: columns.low! });
        await group.locator(`#nuke-reference-${role}-column-high`).selectOption({ label: columns.high! });
        await group.locator(`#nuke-reference-${role}-column-y`).selectOption({ label: columns.y });
        await group.locator(`#nuke-reference-${role}-column-u`).selectOption(columns.u ? { label: columns.u } : { label: 'None' });
    }
}

async function confirmBoth(dock: Locator): Promise<void> {
    await referenceGroup(dock).locator('#nuke-reference-confirm-reference').check();
    await calculationGroup(dock).locator('#nuke-reference-confirm-calculation').check();
}

async function selectOptionContaining(select: Locator, text: string): Promise<void> {
    const value = await select.evaluate((element, needle) => {
        const htmlSelect = element as HTMLSelectElement;
        const option = Array.from(htmlSelect.options).find((candidate) => (candidate.textContent ?? '').includes(needle));
        return option?.value;
    }, text);
    expect(value, `select option containing "${text}"`).toBeTruthy();
    await select.selectOption(value!);
}

async function invokePaletteCommand(page: Page, label: string): Promise<void> {
    await page.keyboard.press('Control+Shift+P');
    const input = page.locator('.quick-input-widget input');
    await expect(input).toBeVisible({ timeout: 15_000 });
    await input.fill(`>${label}`);
    const row = page.locator('.quick-input-widget .monaco-list-row:visible', { hasText: label }).first();
    await expect(row).toBeVisible({ timeout: 15_000 });
    await row.click();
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

async function assertNoHorizontalOverflow(page: Page): Promise<void> {
    const problems = await page.evaluate(() => {
        const selectors = ['.nuke-notebook-results-widget', '.nuke-reference-setup', '.nuke-reference-figure', '.nuke-reference-table'];
        const out: string[] = [];
        for (const selector of selectors) {
            for (const element of Array.from(document.querySelectorAll<HTMLElement>(selector))) {
                if (element.offsetParent === null) {
                    continue;
                }
                if (element.scrollWidth > element.clientWidth + 1) {
                    out.push(`${selector}: ${element.scrollWidth} > ${element.clientWidth}`);
                }
            }
        }
        for (const svg of Array.from(document.querySelectorAll<SVGSVGElement>('.nuke-reference-figure-svg'))) {
            const bounds = svg.getBoundingClientRect();
            for (const text of Array.from(svg.querySelectorAll('text'))) {
                const rect = text.getBoundingClientRect();
                if (rect.width > 0 && (rect.left < bounds.left - 2 || rect.right > bounds.right + 2)) {
                    out.push(`svg text "${text.textContent}" outside SVG horizontal bounds`);
                }
            }
        }
        return out;
    });
    expect(problems).toEqual([]);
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
    test.setTimeout(300_000);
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

test.describe('Notebook Reference comparison', () => {
    test('opens Reference from Welcome without a notebook, preserves Outputs, applies synthetic points and downloads CSV/PNG', async ({
        page
    }, testInfo) => {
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
                await runCommand(page, 'Compare Reference Data');
                const dock = page.locator('.nuke-notebook-results-widget');
                await expect(dock).toHaveCount(1);
                await expect(dock).toBeVisible({ timeout: 20_000 });
                await expect(page.locator('.theia-notebook-main-container:visible')).toHaveCount(0);
                await expect(dock.getByRole('tab', { name: 'Reference', exact: true })).toHaveAttribute('aria-selected', 'true');
                await expect(dock.getByRole('heading', { name: 'Compare reference data' })).toBeVisible();
                await expect(dock.locator('.nuke-notebook-reference-panel')).toContainText('Local file on this device');

                // Outputs keeps its existing two-result guard, reachable before the guard from the same mode switch.
                await dock.getByRole('tab', { name: 'Outputs', exact: true }).click();
                await expect(dock.getByText('Compare needs at least two pins or current outputs.')).toBeVisible();
                await dock.getByRole('tab', { name: 'Reference', exact: true }).click();

                // With no selected notebook only local CSV is offered; no pin/output options exist.
                const calcSource = dock.getByLabel('Calculation source');
                expect(await calcSource.locator('option').allTextContents()).toEqual(['Local CSV file']);

                const refGroup = referenceGroup(dock);
                const calcGroup = calculationGroup(dock);
                await refGroup.locator('#nuke-reference-leading-comments-reference').check();
                await uploadCsv(
                    dock,
                    'reference',
                    'synthetic-point-reference.csv',
                    `# synthetic point reference\n${SYNTHETIC_POINT_REFERENCE}`
                );
                await expect(refGroup).toContainText('1 leading # comment line skipped.');
                await uploadCsv(dock, 'calculation', 'synthetic-point-calculation.csv', SYNTHETIC_POINT_CALCULATION);

                await refGroup.locator('#nuke-reference-evidence-reference').selectOption('experiment');
                await refGroup.locator('#nuke-reference-citation-reference').fill('Synthetic test dataset, table 1 (invented)');
                await refGroup.locator('#nuke-reference-note-reference').fill('=SUM(A1)');
                await calcGroup.locator('#nuke-reference-evidence-calculation').selectOption('simulation');

                await selectGridAndColumns(dock, 'reference', 'points', { x: 'x_s', y: 'reference_V', u: 'u_V' });
                await selectGridAndColumns(dock, 'calculation', 'points', { x: 'x_s', y: 'calc_V' });
                const heatFluxMeaning = {
                    quantity: 'Heat flux',
                    unit: 'W/m2',
                    coordinate: 'Time',
                    coordinateUnit: 's',
                    normalization: '1',
                    region: 'whole domain',
                    state: 'steady',
                    spectral: 'non-spectral' as const
                };
                // Point data cannot declare bin-integral sampling without bin boundaries.
                await fillMeaning(dock, 'reference', {
                    ...heatFluxMeaning,
                    sampling: 'bin-integral',
                    uncertaintyMeaning: 'absolute-standard'
                });
                await fillMeaning(dock, 'calculation', { ...heatFluxMeaning, sampling: 'bin-integral' });
                await confirmBoth(dock);
                const applyButton = dock.getByRole('button', { name: 'Compare reference' });
                await expect(applyButton).toBeDisabled({ timeout: 20_000 });
                await expect(refGroup).toContainText(/requires bin boundaries|not compatible/i);
                // The uncertainty type is an explicit select with only the supported absolute option.
                const uncertaintySelect = refGroup.locator('#nuke-reference-reference-meaning-uncertaintyMeaning');
                expect(await uncertaintySelect.locator('option').allTextContents()).toEqual([
                    'Choose uncertainty type',
                    'Absolute standard uncertainty in y units'
                ]);
                expect(
                    await uncertaintySelect.locator('option').evaluateAll((options) => options.map((o) => (o as HTMLOptionElement).value))
                ).toEqual(['', 'absolute-standard']);

                await fillMeaning(dock, 'reference', {
                    ...heatFluxMeaning,
                    sampling: 'point',
                    uncertaintyMeaning: 'absolute-standard'
                });
                await fillMeaning(dock, 'calculation', { ...heatFluxMeaning, sampling: 'point' });
                await expect(applyButton).toBeDisabled();
                await confirmBoth(dock);
                await expect(applyButton).toBeEnabled({ timeout: 20_000 });
                await applyButton.click();

                const figure = dock.locator('section.nuke-reference-figure');
                await expect(figure).toBeVisible({ timeout: 20_000 });
                await expect(figure.locator('.nuke-reference-chart')).toBeInViewport({ ratio: 0.8 });
                await expect(figure.getByRole('button', { name: 'Expand analysis' })).toBeInViewport();
                await expect(figure).toContainText('Descriptive comparison');
                await expect(figure).toContainText('C/E');
                await expect(figure).toContainText('Reference: Experiment');
                await expect(figure).toContainText('Calculation: Simulation');
                await expect(figure).toContainText('C/E');
                await expect(figure).not.toContainText(/validated/i);
                const metric = figure.locator('select[aria-label="Metric"]');
                const metricLabels = (await metric.locator('option').allTextContents()).map((label) => label.trim());
                expect(metricLabels).toContain('Signed residual');
                expect(metricLabels).toContain('Relative difference');
                expect(metricLabels).toContain('C/E');
                expect(metricLabels.some((label) => label === 'Calculation / reference')).toBe(false);

                // Keyboard inspection and masked gap reasons.
                const chart = figure.locator('.nuke-reference-chart');
                const readout = figure.locator('.nuke-reference-readout');
                await expect(readout).toContainText('Row 1 of 4');
                await chart.focus();
                await page.keyboard.press('ArrowRight');
                await expect(readout).toContainText('Row 2 of 4');
                await metric.selectOption('ratio');
                await expect(readout).toContainText('C/E: masked (zero reference)');
                await expect(figure.locator('.nuke-reference-mask-list')).toContainText('zero reference');
                await expect(figure.locator('.nuke-reference-table')).toContainText('C/E');
                await page.keyboard.press('End');
                await expect(readout).toContainText('Row 4 of 4');
                await page.keyboard.press('Home');
                await expect(readout).toContainText('Row 1 of 4');
                fs.writeFileSync(
                    testInfo.outputPath('reference-point-applied.png'),
                    await dock.screenshot({ animations: 'disabled', caret: 'hide' })
                );

                // CSV export contains all aligned rows, precision, mask reasons and neutralized formula-like text.
                const csvDownloadPromise = page.waitForEvent('download');
                await figure.getByRole('button', { name: 'Export aligned CSV' }).click();
                const csvDownload = await csvDownloadPromise;
                expect(csvDownload.suggestedFilename()).toMatch(/\.csv$/);
                expect(csvDownload.suggestedFilename()).not.toMatch(/[\\/]/);
                const csvText = fs.readFileSync((await csvDownload.path())!, 'utf8');
                const csvRows = parseCsv(csvText);
                expect(csvRows[0]).toContain('signed_residual');
                expect(csvRows[0]).toContain('ratio_mask_reason');
                expect(csvRows).toHaveLength(5);
                const headerIndex = (name: string) => csvRows[0].indexOf(name);
                expect(csvRows[2][headerIndex('ratio')]).toBe('');
                expect(csvRows[2][headerIndex('ratio_mask_reason')]).toBe('zero-reference');
                expect(csvRows[2][headerIndex('signed_residual')]).toBe('1');
                expect(csvRows[3][headerIndex('reference_value')]).toBe('-4');
                expect(csvRows[3][headerIndex('calculation_value')]).toBe('-3');
                expect(csvRows[3][headerIndex('ratio')]).toBe('0.75');
                expect(csvRows[1][headerIndex('reference_label')]).toBe('synthetic-point-reference.csv');
                expect(csvRows[1][headerIndex('reference_note')]).toMatch(/^'=/);
                expect(csvRows[1][headerIndex('reference_data_type')]).toBe('non-spectral');
                expect(csvRows[1][headerIndex('reference_uncertainty_type')]).toBe('absolute-standard');
                expect(csvText).not.toContain('/tmp/');
                await dismissNotifications(page);

                // PNG download is a real non-blank image; no offscreen helper leaks.
                const pngDownloadPromise = page.waitForEvent('download');
                await figure.getByRole('button', { name: 'Export PNG' }).click();
                const pngDownload = await pngDownloadPromise;
                expect(pngDownload.suggestedFilename()).toMatch(/\.png$/);
                const pngBytes = fs.readFileSync((await pngDownload.path())!);
                expect(pngBytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
                const png = readPng(pngBytes);
                expect(png.width).toBeGreaterThanOrEqual(700);
                expect(png.height).toBeGreaterThan(400);
                expect(countNonBackgroundPixels(png)).toBeGreaterThan(10_000);
                await expect(page.locator('.nuke-reference-export-offscreen')).toHaveCount(0);
                await dismissNotifications(page);

                // Draft divergence keeps the frozen result/title and relabels exports.
                await dock.getByRole('button', { name: 'Edit setup' }).click();
                await refGroup.locator('#nuke-reference-citation-reference').fill('Synthetic test dataset, table 1 (revised)');
                await expect(dock.locator('.nuke-reference-divergence')).toHaveText('Selection changed. Compare reference to update.');
                await expect(figure.getByRole('button', { name: 'Export displayed result (PNG)' })).toBeVisible();
                await expect(figure.getByRole('button', { name: 'Export displayed result (CSV)' })).toBeVisible();
                await expect(figure).toContainText('synthetic-point-reference.csv');
                await dock.getByRole('button', { name: 'Revert' }).click();
                await expect(dock.locator('.nuke-reference-divergence')).toHaveText('');
                await expect(figure.getByRole('button', { name: 'Export PNG' })).toBeVisible();

                // Clear reference clears only Reference mode; Outputs remains available.
                await dock.getByRole('button', { name: 'Clear reference' }).click();
                await expect(figure).toHaveCount(0);
                await expect(refGroup.locator('.nuke-reference-source-summary')).toHaveCount(0);
                await expect(refGroup.locator('#nuke-reference-file-input-reference')).toBeAttached();
                await dock.getByRole('tab', { name: 'Outputs', exact: true }).click();
                await expect(dock.getByText('Compare needs at least two pins or current outputs.')).toBeVisible();
                await dock.getByRole('tab', { name: 'Reference', exact: true }).click();
                expect(app.workspace.length).toBeGreaterThan(0);
            }
        );
    });

    test('handles irregular bins in Classic dark narrow/wide docks, refuses a changed edge and keeps the applied snapshot', async ({
        page
    }, testInfo) => {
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

                const refGroup = referenceGroup(dock);
                const calcGroup = calculationGroup(dock);
                await uploadCsv(dock, 'reference', 'synthetic-bins-reference.csv', SYNTHETIC_BINS_REFERENCE);
                await uploadCsv(dock, 'calculation', 'synthetic-bins-calculation.csv', SYNTHETIC_BINS_CALCULATION);
                await refGroup.locator('#nuke-reference-evidence-reference').selectOption('synthetic');
                await calcGroup.locator('#nuke-reference-evidence-calculation').selectOption('simulation');
                await selectGridAndColumns(dock, 'reference', 'bins', {
                    low: 'lo_eV',
                    high: 'hi_eV',
                    y: 'reference',
                    u: 'u'
                });
                await selectGridAndColumns(dock, 'calculation', 'bins', { low: 'lo_eV', high: 'hi_eV', y: 'calc' });
                const binMeaning = {
                    quantity: 'Leakage spectrum',
                    unit: '1/source particle',
                    coordinate: 'Energy',
                    coordinateUnit: 'eV',
                    sampling: 'bin-integral',
                    normalization: 'absolute total',
                    region: 'whole domain',
                    state: 'steady',
                    particle: 'neutron',
                    score: 'current',
                    spectral: 'spectral' as const
                } as const;
                await fillMeaning(dock, 'reference', {
                    ...binMeaning,
                    uncertaintyMeaning: 'absolute-standard'
                });
                await fillMeaning(dock, 'calculation', { ...binMeaning });
                await confirmBoth(dock);
                const applyButton = dock.getByRole('button', { name: 'Compare reference' });
                await expect(applyButton).toBeEnabled({ timeout: 20_000 });
                await applyButton.click();

                const figure = dock.locator('section.nuke-reference-figure');
                await expect(figure).toBeVisible({ timeout: 20_000 });
                // Ratio is Calculation / reference for non-experiment reference and never C/E.
                const metric = figure.locator('select[aria-label="Metric"]');
                const labels = (await metric.locator('option').allTextContents()).map((label) => label.trim());
                expect(labels).toContain('Calculation / reference');
                expect(labels).not.toContain('C/E');
                await metric.selectOption('ratio');
                await expect(figure).toContainText('Calculation / reference');
                await expect(figure).not.toContainText('C/E');
                await expect(figure).toContainText('Contiguous bins');
                await expect(figure.locator('.nuke-reference-overlay path').first()).toBeVisible();
                await expect(figure.locator('.nuke-reference-table')).toContainText('zero reference');
                // Supplied reference-only uncertainty values appear once the compact table is expanded.
                const table = figure.locator('.nuke-reference-table');
                await expect(table).toHaveClass(/nuke-reference-table-compact/);
                await expect(table.getByRole('button', { name: 'Expand table' })).toBeVisible();
                await table.getByRole('button', { name: 'Expand table' }).click();
                await expect(table).toContainText('Reference supplied u');
                await expect(table).toContainText('0.4123456789123456');
                expect(
                    await table
                        .locator('.nuke-reference-table-detail-item dd')
                        .evaluateAll((cells) => cells.filter((cell) => cell.scrollWidth > cell.clientWidth + 1).length)
                ).toBe(0);
                await expect(table).toContainText('not supplied');
                await expect(table.getByRole('button', { name: 'Collapse table' })).toBeVisible();
                await table.getByRole('button', { name: 'Collapse table' }).click();
                await expect(table.getByRole('button', { name: 'Expand table' })).toBeVisible();

                // Narrow dock: compact table + Expand/Collapse, no overflow, SVG text inside bounds.
                await resizeDockToWidth(page, 226);
                await assertNoHorizontalOverflow(page);
                fs.writeFileSync(
                    testInfo.outputPath('reference-bins-narrow.png'),
                    await dock.screenshot({ animations: 'disabled', caret: 'hide' })
                );
                await expect(table).toHaveClass(/nuke-reference-table-compact/);
                await expect(table.getByRole('button', { name: 'Expand table' })).toBeVisible();
                await table.getByRole('button', { name: 'Expand table' }).click();
                await expect(table).toContainText('Reference supplied u');
                await expect(table.getByRole('button', { name: 'Collapse table' })).toBeVisible();
                await table.getByRole('button', { name: 'Collapse table' }).click();
                await expect(table.getByRole('button', { name: 'Expand table' })).toBeVisible();
                await resizeDockToWidth(page, 360);
                await assertNoHorizontalOverflow(page);
                await resizeDockToWidth(page, 509);
                await assertNoHorizontalOverflow(page);
                fs.writeFileSync(
                    testInfo.outputPath('reference-bins-wide.png'),
                    await dock.screenshot({ animations: 'disabled', caret: 'hide' })
                );
                await expect(figure.locator('.nuke-reference-table-compact table')).toBeVisible();

                const fillCalculationBins = async (): Promise<void> => {
                    await calcGroup.locator('#nuke-reference-evidence-calculation').selectOption('simulation');
                    await selectGridAndColumns(dock, 'calculation', 'bins', {
                        low: 'lo_eV',
                        high: 'hi_eV',
                        y: 'calc'
                    });
                    await fillMeaning(dock, 'calculation', { ...binMeaning });
                    await calcGroup.locator('#nuke-reference-confirm-calculation').check();
                };

                // Changing one bin edge is refused and does not replace the frozen applied result.
                await dock.getByRole('button', { name: 'Edit setup' }).click();
                await uploadCsv(dock, 'calculation', 'synthetic-bins-calculation.csv', SYNTHETIC_BINS_CALCULATION_SHIFTED);
                await expect(calcGroup.locator('#nuke-reference-source-label-calculation')).toHaveValue('synthetic-bins-calculation.csv');
                await expect(calcGroup.locator('#nuke-reference-confirm-calculation')).not.toBeChecked();
                // Existing applied snapshot remains displayed with previous ratio row values.
                await expect(figure).toBeVisible();
                await expect(figure.locator('.nuke-reference-table')).toContainText('0.9');
                // Refusal is explicit once the changed side is completed, confirmed and Compare reference is attempted.
                await fillCalculationBins();
                await expect(dock.getByRole('button', { name: 'Compare reference' })).toBeEnabled({ timeout: 20_000 });
                await dock.getByRole('button', { name: 'Compare reference' }).click();
                await expect(dock.locator('.nuke-reference-notice, .nuke-reference-global-errors').first()).toContainText(
                    /upper bin bound|differ exactly|bin/i,
                    { timeout: 20_000 }
                );
                await expect(figure.locator('.nuke-reference-table')).toContainText('0.9');
                await expect(figure).toContainText('synthetic-bins-calculation.csv');

                // Restore the original calculation CSV and reapply cleanly.
                await uploadCsv(dock, 'calculation', 'synthetic-bins-calculation.csv', SYNTHETIC_BINS_CALCULATION);
                await fillCalculationBins();
                await expect(dock.getByRole('button', { name: 'Compare reference' })).toBeEnabled({ timeout: 20_000 });
                await dock.getByRole('button', { name: 'Compare reference' }).click();
                await expect(figure.locator('.nuke-reference-table')).toContainText('0.9');
                await expect(dock.locator('.nuke-reference-divergence')).toHaveText('');
            }
        );
    });

    test('uses a complete notebook output, freezes a pin after notebook close and keeps the frozen copy after unpin', async ({
        page
    }, testInfo) => {
        await runReferenceCase(
            page,
            testInfo,
            {
                prepareWorkspace: (workspace) => {
                    writeNotebookWithCalculation(workspace);
                },
                interfaceMode: 'workbench',
                theme: 'nukeide-light',
                viewport: { width: 1440, height: 960 }
            },
            async (app) => {
                const notebookPath = `${app.workspace}/reference-source.ipynb`;
                const originalBytes = fs.readFileSync(notebookPath);
                await openFileByQuickOpen(page, 'reference-source.ipynb');
                await expect(page.locator('.theia-notebook-main-container:visible').first()).toBeVisible({ timeout: 60_000 });
                await runCommand(page, 'Compare Reference Data');
                const dock = page.locator('.nuke-notebook-results-widget');
                await expect(dock).toBeVisible({ timeout: 20_000 });

                const refGroup = referenceGroup(dock);
                const calcGroup = calculationGroup(dock);
                await uploadCsv(dock, 'reference', 'synthetic-point-reference.csv', SYNTHETIC_POINT_REFERENCE);
                await refGroup.locator('#nuke-reference-evidence-reference').selectOption('synthetic');
                await selectGridAndColumns(dock, 'reference', 'points', { x: 'x_s', y: 'reference_V', u: 'u_V' });
                await fillMeaning(dock, 'reference', {
                    quantity: 'Signal',
                    unit: 'V',
                    coordinate: 'Time',
                    coordinateUnit: 's',
                    sampling: 'point',
                    normalization: '1',
                    region: 'whole domain',
                    state: 'steady',
                    spectral: 'non-spectral',
                    uncertaintyMeaning: 'absolute-standard'
                });

                const calcSource = dock.getByLabel('Calculation source');
                await selectOptionContaining(calcSource, 'Cell 1');
                await calcGroup.locator('#nuke-reference-evidence-calculation').selectOption('simulation');
                await expect(calcGroup.locator('#nuke-reference-calc-source-label')).toBeVisible();
                // Hints are editable suggestions only; complete/correct the meaning explicitly.
                await fillMeaning(dock, 'calculation', {
                    quantity: 'Signal',
                    unit: 'V',
                    coordinate: 'Time',
                    coordinateUnit: 's',
                    sampling: 'point',
                    normalization: '1',
                    region: 'whole domain',
                    state: 'steady',
                    spectral: 'non-spectral'
                });
                await confirmBoth(dock);
                const applyButton = dock.getByRole('button', { name: 'Compare reference' });
                await expect(applyButton).toBeEnabled({ timeout: 20_000 });
                await applyButton.click();
                const figure = dock.locator('section.nuke-reference-figure');
                await expect(figure).toBeVisible({ timeout: 20_000 });
                await expect(figure).toContainText('Notebook output');
                await expect(figure).toContainText('Run 1');
                expect(fs.readFileSync(notebookPath).equals(originalBytes)).toBe(true);

                // Table output route requires explicit x/y/u column mapping and resolves with supplied u.
                await dock.getByRole('button', { name: 'Edit setup' }).click();
                await selectOptionContaining(dock.getByLabel('Calculation source'), 'Cell 2');
                await calcGroup.locator('#nuke-reference-calc-table-x').selectOption({ label: 'x' });
                await calcGroup.locator('#nuke-reference-calc-table-y').selectOption({ label: 'y' });
                await calcGroup.locator('#nuke-reference-calc-table-u').selectOption({ label: 'u' });
                await calcGroup.locator('#nuke-reference-evidence-calculation').selectOption('simulation');
                await fillMeaning(dock, 'calculation', {
                    quantity: 'Signal',
                    unit: 'V',
                    coordinate: 'Time',
                    coordinateUnit: 's',
                    sampling: 'point',
                    normalization: '1',
                    region: 'whole domain',
                    state: 'steady',
                    spectral: 'non-spectral',
                    uncertaintyMeaning: 'absolute-standard'
                });
                await calcGroup.locator('#nuke-reference-confirm-calculation').check();
                await expect(dock.getByRole('button', { name: 'Compare reference' })).toBeEnabled({ timeout: 20_000 });
                await dock.getByRole('button', { name: 'Compare reference' }).click();
                await expect(figure).toBeVisible({ timeout: 20_000 });
                await expect(figure).toContainText('Run 2');
                await expect(figure).toContainText('0.1');
                expect(fs.readFileSync(notebookPath).equals(originalBytes)).toBe(true);

                // Freeze the output as a pin, then close the source notebook.
                await invokePaletteCommand(page, 'Notebook: Pin Output');
                const pickerRows = page.locator('.quick-input-widget .monaco-list-row:visible');
                await expect(pickerRows.first()).toBeVisible({ timeout: 20_000 });
                const chartRow = pickerRows.filter({ hasText: 'Synthetic calculation chart' }).first();
                await expect(chartRow).toBeVisible({ timeout: 20_000 });
                await chartRow.click();
                await expect(page.locator('.theia-notifications-overlay')).toContainText('Pins live in memory', {
                    timeout: 20_000
                });
                await dismissNotifications(page);

                const tab = page
                    .locator('.lm-TabBar-tab', { hasText: 'reference-source.ipynb' })
                    .filter({ has: page.locator('.lm-TabBar-tabCloseIcon') })
                    .first();
                await tab.locator('.lm-TabBar-tabCloseIcon').click();
                await expect(page.locator('.theia-notebook-main-container:visible')).toHaveCount(0, { timeout: 30_000 });
                await expect(dock).toBeVisible({ timeout: 20_000 });

                // Closing the notebook invalidates the live draft selection while retaining the frozen applied copy;
                // the setup fields are already expanded in the diverged state.
                await expect(dock.locator('.nuke-reference-divergence')).toHaveText('Selection changed. Compare reference to update.');
                await expect(figure).toContainText('reference-source.ipynb · Cell 2');
                await dock.getByRole('tab', { name: 'Reference', exact: true }).click();
                const calcSourceAfterClose = dock.getByLabel('Calculation source');
                await selectOptionContaining(calcSourceAfterClose, 'Pin');
                await calcGroup.locator('#nuke-reference-evidence-calculation').selectOption('simulation');
                await fillMeaning(dock, 'calculation', {
                    quantity: 'Signal',
                    unit: 'V',
                    coordinate: 'Time',
                    coordinateUnit: 's',
                    sampling: 'point',
                    normalization: '1',
                    region: 'whole domain',
                    state: 'steady',
                    spectral: 'non-spectral'
                });
                await confirmBoth(dock);
                await expect(dock.getByRole('button', { name: 'Compare reference' })).toBeEnabled({ timeout: 20_000 });
                await dock.getByRole('button', { name: 'Compare reference' }).click();
                await expect(figure).toBeVisible({ timeout: 20_000 });
                await expect(figure).toContainText('Source kind: Pin');
                await expect(figure).toContainText('Run 1');

                // Unpinning invalidates the draft selection while retaining the applied frozen copy.
                await invokePaletteCommand(page, 'Notebook: Unpin Output');
                const unpinRows = page.locator('.quick-input-widget .monaco-list-row:visible');
                await expect(unpinRows.first()).toBeVisible({ timeout: 20_000 });
                await unpinRows.first().click();
                await expect(page.locator('.theia-notifications-overlay')).toContainText('Unpinned', { timeout: 20_000 });
                await dismissNotifications(page);
                await expect(figure).toBeVisible();
                await expect(dock.locator('.nuke-reference-notice, .nuke-reference-global-errors').first()).toContainText(
                    /frozen snapshot|no longer available/i,
                    { timeout: 20_000 }
                );
                await expect(figure).toContainText('Source kind: Pin');
                expect(fs.readFileSync(notebookPath).equals(originalBytes)).toBe(true);
            }
        );
    });

    test('uses adaptive offset tick labels and a precision-aware ratio span for close coordinates and near-unity ratios', async ({
        page
    }, testInfo) => {
        const referenceCsv = 'x_s,reference_W\n10000,2\n10001,2\n10002,2\n';
        const calculationCsv = 'x_s,calc_W\n10000,2.0000000000000004\n10001,2.0000000000000004\n10002,2.0000000000000004\n';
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
                const refGroup = referenceGroup(dock);
                const calcGroup = calculationGroup(dock);
                await uploadCsv(dock, 'reference', 'synthetic-close-reference.csv', referenceCsv);
                await uploadCsv(dock, 'calculation', 'synthetic-close-calculation.csv', calculationCsv);
                await refGroup.locator('#nuke-reference-evidence-reference').selectOption('synthetic');
                await calcGroup.locator('#nuke-reference-evidence-calculation').selectOption('simulation');
                await selectGridAndColumns(dock, 'reference', 'points', { x: 'x_s', y: 'reference_W' });
                await selectGridAndColumns(dock, 'calculation', 'points', { x: 'x_s', y: 'calc_W' });
                for (const [role, group] of [
                    ['reference', refGroup],
                    ['calculation', calcGroup]
                ] as const) {
                    await group.locator(`#nuke-reference-${role}-meaning-quantity`).fill('Heat flux');
                    await group.locator(`#nuke-reference-${role}-meaning-unit`).fill('W/m2');
                    await group.locator(`#nuke-reference-${role}-meaning-coordinate`).fill('Position');
                    await group.locator(`#nuke-reference-${role}-meaning-coordinateUnit`).fill('mm');
                    await group.locator(`#nuke-reference-${role}-meaning-sampling`).selectOption('point');
                    await group.locator(`#nuke-reference-${role}-meaning-normalization`).fill('1');
                    await group.locator(`#nuke-reference-${role}-meaning-region`).fill('whole domain');
                    await group.locator(`#nuke-reference-${role}-meaning-state`).fill('steady');
                    await group.locator(`#nuke-reference-${role}-meaning-spectral`).selectOption('non-spectral');
                }
                await confirmBoth(dock);
                await expect(dock.getByRole('button', { name: 'Compare reference' })).toBeEnabled({ timeout: 20_000 });
                await dock.getByRole('button', { name: 'Compare reference' }).click();

                const figure = dock.locator('section.nuke-reference-figure');
                await expect(figure).toBeVisible({ timeout: 20_000 });
                await figure.locator('select[aria-label="Metric"]').selectOption('ratio');
                const svg = figure.locator('.nuke-reference-figure-svg');
                await expect(svg).toBeVisible();
                const xLabels = (await svg.locator('.nuke-reference-svg-xtick').allTextContents()).map((text) => text.trim());
                expect(xLabels.length).toBeGreaterThanOrEqual(2);
                expect(new Set(xLabels).size).toBe(xLabels.length);
                expect(xLabels).not.toContain('1e4');
                await expect(figure).toContainText(/\[offset\s*\+1e4\]/);
                await expect(figure).toContainText(/\[offset\s*\+1\]/);
                await expect(figure).toContainText(
                    'Ratio axis uses a minimum span of 0.1 to avoid magnifying floating-point precision differences.'
                );
                const metricTickLabels = (
                    await svg.locator('.nuke-reference-metric-plot .nuke-reference-svg-tick[text-anchor="end"]').allTextContents()
                ).map((text) => text.trim());
                expect(metricTickLabels.length).toBeGreaterThan(0);
                expect(new Set(metricTickLabels).size).toBe(metricTickLabels.length);
                expect(metricTickLabels.filter((label) => label === '1').length).toBeLessThanOrEqual(1);
                await assertNoHorizontalOverflow(page);
                fs.writeFileSync(
                    testInfo.outputPath('reference-close-axes.png'),
                    await dock.screenshot({ animations: 'disabled', caret: 'hide' })
                );
            }
        );
    });
});
