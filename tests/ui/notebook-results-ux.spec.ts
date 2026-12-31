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
 * Real-browser UX regressions for Notebook Results:
 * mark-scoped chart paint in the IDE and exported PNG/SVG in light/dark themes,
 * applied comparison identity with pending picker/mapping changes, repeated
 * pin labels, and compact 226 px / wide 509 px aligned-table reading.
 *
 * Enable with NUKE_NOTEBOOK_E2E=1; saved outputs only, no Python target needed.
 */

test.skip(
    !process.env.NUKE_NOTEBOOK_E2E,
    'set NUKE_NOTEBOOK_E2E=1 to run the notebook Results UX browser spec (needs a built browser bundle and downloaded plugins)'
);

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

function plotlyOutput(
    title: string,
    y: readonly number[],
    options: { executionCount: number; traces?: readonly Record<string, unknown>[] }
) {
    return {
        output_type: 'display_data',
        metadata: {},
        data: {
            'text/plain': [title],
            'application/vnd.plotly.v1+json': {
                data: options.traces ?? [
                    {
                        name: title,
                        type: 'scatter',
                        mode: 'lines+markers',
                        x: [0, 1, 2, 3],
                        y: [...y]
                    }
                ],
                layout: {
                    title: { text: title },
                    xaxis: { title: { text: 'Time [h]' } },
                    yaxis: { title: { text: 'Inventory [mg]' } }
                }
            }
        },
        execution_count: options.executionCount
    };
}

function barOutput(title: string): Record<string, unknown> {
    return {
        output_type: 'display_data',
        metadata: {},
        data: {
            'text/plain': [title],
            'application/vnd.plotly.v1+json': {
                data: [
                    { name: 'Bar A', type: 'bar', x: ['a', 'b', 'c'], y: [3, 1, 4] },
                    { name: 'Bar B', type: 'bar', x: ['a', 'b', 'c'], y: [2, 3, 1] }
                ],
                layout: {
                    title: { text: title },
                    xaxis: { title: { text: 'Category' } },
                    yaxis: { title: { text: 'Count' } }
                }
            }
        }
    };
}

function tableOutput(title: string, rows: readonly Record<string, unknown>[]): Record<string, unknown> {
    return {
        output_type: 'display_data',
        metadata: {},
        data: {
            'text/plain': [title],
            'application/vnd.dataresource+json': {
                schema: {
                    fields: [
                        { name: 'x', type: 'number' },
                        { name: 'flux [mg]', type: 'number' },
                        { name: 'mass [mg]', type: 'number' }
                    ]
                },
                data: rows
            }
        }
    };
}

function writeUxNotebook(workspace: string, relativePath: string, cells: readonly Record<string, unknown>[]): void {
    writeNotebook(workspace, relativePath, cells as never, {
        metadata: {
            kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' },
            language_info: { name: 'python', version: '3' }
        }
    });
}

async function ensureResultsDock(page: Page): Promise<Locator> {
    const dock = page.locator('.nuke-notebook-results-widget');
    if (!(await dock.isVisible().catch(() => false))) {
        await dismissNotifications(page);
        await page.locator('#theia-app-shell').click({ position: { x: 10, y: 10 } });
        await page.keyboard.press('Escape');
        await runCommand(page, 'Toggle Notebook Results');
    }
    await expect(dock).toBeVisible({ timeout: 20_000 });
    return dock;
}

async function openNotebookInDock(page: Page, notebookName: string): Promise<Locator> {
    await openFileByQuickOpen(page, notebookName);
    await expect(page.locator('.theia-notebook-main-container:visible').first()).toBeVisible({ timeout: 60_000 });
    return ensureResultsDock(page);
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

async function installExportCapture(page: Page): Promise<void> {
    await page.evaluate(() => {
        const state = window as typeof window & {
            __nukeUxCaptureInstalled?: boolean;
            __nukeUxExportedSvgs?: string[];
        };
        if (state.__nukeUxCaptureInstalled) {
            return;
        }
        state.__nukeUxCaptureInstalled = true;
        const original = URL.createObjectURL.bind(URL);
        URL.createObjectURL = (blob: Blob): string => {
            if (blob && blob.type.startsWith('image/svg+xml')) {
                void blob.text().then((text) => {
                    state.__nukeUxExportedSvgs = [...(state.__nukeUxExportedSvgs ?? []), text];
                });
            }
            return original(blob);
        };
    });
}

async function captureChartExport(page: Page, trigger: Locator): Promise<{ filename: string; svg: string; png: Buffer }> {
    await page.evaluate(() => {
        (window as typeof window & { __nukeUxExportedSvgs?: string[] }).__nukeUxExportedSvgs = [];
    });
    const downloadPromise = page.waitForEvent('download');
    await trigger.click();
    const download = await downloadPromise;
    const downloadPath = await download.path();
    expect(downloadPath).toBeTruthy();
    const png = fs.readFileSync(downloadPath!);
    await expect
        .poll(
            () => page.evaluate(() => (window as typeof window & { __nukeUxExportedSvgs?: string[] }).__nukeUxExportedSvgs?.length ?? 0),
            { timeout: 15_000 }
        )
        .toBeGreaterThan(0);
    const svg = await page.evaluate(() => (window as typeof window & { __nukeUxExportedSvgs?: string[] }).__nukeUxExportedSvgs?.[0] ?? '');
    return { filename: download.suggestedFilename(), svg, png };
}

async function readChartPaint(root: Locator) {
    return root.evaluate((container) => {
        const read = (element: Element) => {
            const style = getComputedStyle(element);
            return {
                classes: element.getAttribute('class') ?? '',
                fill: style.fill,
                stroke: style.stroke,
                strokeDasharray: style.strokeDasharray
            };
        };
        return {
            polylines: Array.from(container.querySelectorAll('polyline.nuke-notebook-chart-series')).map(read),
            circles: Array.from(container.querySelectorAll('circle.nuke-notebook-chart-series'))
                .filter((element) => !element.classList.contains('nuke-notebook-chart-hover-point'))
                .map(read),
            bars: Array.from(container.querySelectorAll('rect.nuke-notebook-chart-bar')).map(read)
        };
    });
}

function parseRgb(color: string): [number, number, number] {
    const match = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i.exec(color);
    if (!match) {
        throw new Error(`Expected an rgb color, got "${color}"`);
    }
    return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function countPixelsNearColor(png: Buffer, target: readonly [number, number, number]): { count: number; width: number; height: number } {
    const pngjs = require('pngjs') as {
        PNG: { sync: { read(buffer: Buffer): { width: number; height: number; data: Buffer } } };
    };
    const decoded = pngjs.PNG.sync.read(png);
    let count = 0;
    for (let index = 0; index < decoded.data.length; index += 4) {
        if (
            Math.abs(decoded.data[index] - target[0]) <= 45 &&
            Math.abs(decoded.data[index + 1] - target[1]) <= 45 &&
            Math.abs(decoded.data[index + 2] - target[2]) <= 45
        ) {
            count += 1;
        }
    }
    return { count, width: decoded.width, height: decoded.height };
}

function exportedTagStyles(svg: string, tagName: string): string[] {
    const matches = svg.match(new RegExp(`<${tagName}\\b[^>]*>`, 'g')) ?? [];
    return matches.map((tag) => tag);
}

function styleHasNoneFill(tag: string): boolean {
    return /fill:\s*none/i.test(tag) || /\bfill="none"/i.test(tag);
}

function styleHasSpecificFill(tag: string): boolean {
    return !styleHasNoneFill(tag) && /\bstyle="[^"]*fill:\s*rgb\(/i.test(tag);
}

function exportedTitleText(svg: string): string {
    const lines = Array.from(svg.matchAll(/<text[^>]*class="nuke-notebook-chart-export-title"[^>]*>([^<]*)<\/text>/g));
    return lines
        .map((match) => match[1] ?? '')
        .join(' ')
        .replace(/&amp;/g, '&');
}

async function assertMarkScopedPaint(
    root: Locator
): Promise<{ readonly series: ReadonlyArray<{ readonly fill: string; readonly stroke: string }> }> {
    const paint = await readChartPaint(root);
    expect(paint.polylines.length).toBeGreaterThan(0);
    for (const line of paint.polylines) {
        expect(line.fill, `polyline ${line.classes} must stay unfilled`).toBe('none');
        expect(line.stroke).not.toBe('none');
    }
    expect(paint.circles.length).toBeGreaterThan(0);
    for (const marker of paint.circles) {
        expect(marker.fill).not.toBe('none');
        expect(marker.fill).not.toBe('rgba(0, 0, 0, 0)');
    }
    const bySeries = (collection: readonly { readonly classes: string; readonly fill: string; readonly stroke: string }[]) => {
        const map = new Map<string, { fill: string; stroke: string }>();
        for (const entry of collection) {
            const series = /nuke-notebook-chart-series-(\d)/.exec(entry.classes)?.[1];
            if (series !== undefined) {
                map.set(series, { fill: entry.fill, stroke: entry.stroke });
            }
        }
        return map;
    };
    const linesBySeries = bySeries(paint.polylines);
    const markersBySeries = bySeries(paint.circles);
    for (const [series, marker] of markersBySeries) {
        const line = linesBySeries.get(series);
        if (line) {
            expect(marker.fill, `marker ${series} should use its own series color`).toBe(line.stroke);
        }
    }
    const markerFills = [...markersBySeries.values()].map((entry) => entry.fill);
    expect(new Set(markerFills).size).toBeGreaterThan(1);
    return { series: [...linesBySeries.values()] };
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

async function runNotebookUxCase(
    page: Page,
    testInfo: TestInfo,
    prepareWorkspace: (workspace: string) => void,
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
                    'nuke.notebook.interface': 'workbench',
                    'workbench.colorTheme': 'nukeide-dark'
                });
                prepareWorkspace(workspace);
            }
        });
        await page.setViewportSize({ width: 1440, height: 960 });
        await page.goto(launcher.url);
        await waitForWorkbench(page, 120_000);
        await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });
        await page.waitForTimeout(900);
        await installExportCapture(page);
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

test.describe('Notebook Results chart paint and applied comparison identity', () => {
    test('keeps lines unfilled, bars and markers own-colored, and exports the applied comparison pair in both themes', async ({
        page
    }, testInfo) => {
        await runNotebookUxCase(
            page,
            testInfo,
            (workspace) => {
                writeUxNotebook(workspace, 'chart-paint.ipynb', [
                    {
                        cellType: 'code',
                        id: 'baseline',
                        source: 'display(baseline)',
                        execution_count: 1,
                        outputs: [plotlyOutput('Baseline inventory', [240, 0, 260, 300], { executionCount: 1 })]
                    },
                    {
                        cellType: 'code',
                        id: 'latest',
                        source: 'display(latest)',
                        execution_count: 2,
                        outputs: [plotlyOutput('Updated inventory', [230, 5, 250, 320], { executionCount: 2 })]
                    },
                    {
                        cellType: 'code',
                        id: 'alternate',
                        source: 'display(alternate)',
                        execution_count: 3,
                        outputs: [plotlyOutput('Alternate inventory', [270, 10, 250, 360], { executionCount: 3 })]
                    },
                    {
                        cellType: 'code',
                        id: 'bars',
                        source: 'display(bars)',
                        execution_count: 4,
                        outputs: [barOutput('Bar counts')]
                    }
                ]);
            },
            async (app) => {
                const dock = await openNotebookInDock(page, 'chart-paint.ipynb');

                // Bars in the live preview fill with their own distinct series colors.
                await dock.getByRole('tab', { name: /Live output/ }).click();
                await dock
                    .getByRole('group', { name: 'Notebook cell outputs' })
                    .getByRole('button', { name: /Bar counts/ })
                    .click();
                const liveCard = dock.locator('.nuke-notebook-output-card');
                await expect(liveCard.locator('.nuke-notebook-chart-bar').first()).toBeVisible({ timeout: 20_000 });
                const barPaint = await readChartPaint(liveCard);
                expect(barPaint.bars.length).toBeGreaterThanOrEqual(4);
                for (const bar of barPaint.bars) {
                    expect(bar.fill).not.toBe('none');
                    expect(bar.fill).not.toBe('rgba(0, 0, 0, 0)');
                }
                expect(new Set(barPaint.bars.map((bar) => bar.fill)).size).toBeGreaterThan(1);
                const barExport = await captureChartExport(page, liveCard.getByRole('button', { name: 'Export PNG' }));
                await dismissNotifications(page);
                expect(barExport.filename).toMatch(/\.png$/);
                expect(barExport.png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
                const exportedBars = exportedTagStyles(barExport.svg, 'rect').filter((tag) => tag.includes('nuke-notebook-chart-bar'));
                expect(exportedBars.length).toBeGreaterThanOrEqual(4);
                for (const bar of exportedBars) {
                    expect(styleHasSpecificFill(bar), `exported bar should keep its series fill: ${bar}`).toBe(true);
                }

                // Compare two compatible saved chart outputs.
                await dock.getByRole('tab', { name: /Compare/ }).click();
                await selectOptionContaining(dock.getByLabel('Baseline result'), 'Baseline inventory');
                await selectOptionContaining(dock.getByLabel('Latest result'), 'Updated inventory');
                await dock.getByRole('button', { name: 'Compare selected' }).click();
                const comparison = dock.locator('.nuke-notebook-comparison');
                await expect(comparison).toBeVisible({ timeout: 20_000 });
                await expect(dock.locator('.nuke-notebook-incompatible')).toHaveCount(0);
                const appliedLabel = dock.locator('.nuke-notebook-comparison-applied');
                await expect(appliedLabel).toHaveText(/^Displaying .+ vs .+$/);
                const appliedPairText = (await appliedLabel.innerText()).trim();

                const overlayChart = comparison.locator('.nuke-notebook-comparison-chart').filter({ hasText: 'Overlay' });
                await expect(overlayChart.locator('.nuke-notebook-chart-svg')).toBeVisible({ timeout: 20_000 });
                // Toolbar notes/titles/legends do not repeat the metric heading in comparison cards.
                await expect(overlayChart.locator('.nuke-notebook-chart-title')).toHaveCount(0);
                await expect(overlayChart.locator('.nuke-notebook-chart-legend')).toHaveCount(1);

                // Dark theme: trace lines stay unfilled, markers use their own series color, dash patterns survive.
                const darkPaint = await assertMarkScopedPaint(overlayChart.locator('.nuke-notebook-chart-svg'));
                const latestLine = darkPaint.series.find((entry) => entry.stroke && entry.stroke !== 'none');
                expect(latestLine).toBeTruthy();
                await expect(overlayChart.locator('polyline.nuke-notebook-chart-series-1')).toHaveAttribute('stroke-dasharray', '7 4');
                const darkSeriesStrokes = await overlayChart
                    .locator('polyline.nuke-notebook-chart-series')
                    .evaluateAll((elements) => elements.map((element) => getComputedStyle(element).stroke));
                const darkLatestStroke = darkSeriesStrokes[darkSeriesStrokes.length - 1];
                const darkLatestRgb = parseRgb(darkLatestStroke);

                const overlayExportButton = overlayChart.getByRole('button', { name: 'Export PNG' });
                const darkExport = await captureChartExport(page, overlayExportButton);
                await dismissNotifications(page);
                expect(darkExport.filename).toBe('overlay-comparison.png');
                const darkExportedLines = exportedTagStyles(darkExport.svg, 'polyline');
                expect(darkExportedLines.length).toBeGreaterThan(0);
                for (const line of darkExportedLines) {
                    expect(styleHasNoneFill(line), `exported line must stay unfilled: ${line}`).toBe(true);
                }
                const darkExportedMarkers = exportedTagStyles(darkExport.svg, 'circle').filter((tag) =>
                    tag.includes('nuke-notebook-chart-series')
                );
                expect(darkExportedMarkers.length).toBeGreaterThan(0);
                for (const marker of darkExportedMarkers) {
                    expect(styleHasSpecificFill(marker), `exported marker keeps its own fill: ${marker}`).toBe(true);
                }
                expect(exportedTitleText(darkExport.svg)).toContain(appliedPairText);
                const darkPixelCount = countPixelsNearColor(darkExport.png, darkLatestRgb);
                expect(darkPixelCount.count, 'exported orange trace should be visible').toBeGreaterThan(40);
                expect(
                    darkPixelCount.count / (darkPixelCount.width * darkPixelCount.height),
                    'exported trace should be a thin stroke, not a filled polygon'
                ).toBeLessThan(0.05);

                // Dark theme live bar preview also keeps its series fills.
                await dock.getByRole('tab', { name: /Live output/ }).click();
                await dock
                    .getByRole('group', { name: 'Notebook cell outputs' })
                    .getByRole('button', { name: /Bar counts/ })
                    .click();
                await expect(liveCard.locator('.nuke-notebook-chart-bar').first()).toBeVisible({ timeout: 20_000 });
                const darkBars = await readChartPaint(liveCard);
                expect(darkBars.bars.every((bar) => bar.fill !== 'none')).toBe(true);

                // Switch to the light theme through workspace settings and repeat paint + PNG checks.
                await dock.getByRole('tab', { name: /Compare/ }).click();
                const darkBackground = await page.evaluate(() =>
                    getComputedStyle(document.body).getPropertyValue('--theia-editor-background').trim()
                );
                writeWorkspaceSettings(app.workspace, {
                    'files.autoSave': 'off',
                    'nuke.notebook.interface': 'workbench',
                    'workbench.colorTheme': 'nukeide-light'
                });
                // Orange uses the same chart token in both themes; wait for the
                // actual theme background/class to change before reading paint.
                await expect
                    .poll(
                        () =>
                            page.evaluate(() => ({
                                background: getComputedStyle(document.body).getPropertyValue('--theia-editor-background').trim(),
                                light: document.body.classList.contains('theia-light')
                            })),
                        { timeout: 15_000 }
                    )
                    .toMatchObject({ light: true, background: expect.not.stringMatching(new RegExp(`^${darkBackground}$`)) });

                const lightPaint = await assertMarkScopedPaint(overlayChart.locator('.nuke-notebook-chart-svg'));
                expect(lightPaint.series.length).toBeGreaterThan(1);
                const lightSeriesStrokes = await overlayChart
                    .locator('polyline.nuke-notebook-chart-series')
                    .evaluateAll((elements) => elements.map((element) => getComputedStyle(element).stroke));
                const lightLatestStroke = lightSeriesStrokes[lightSeriesStrokes.length - 1];
                const lightExport = await captureChartExport(page, overlayExportButton);
                await dismissNotifications(page);
                const lightExportedLines = exportedTagStyles(lightExport.svg, 'polyline');
                for (const line of lightExportedLines) {
                    expect(styleHasNoneFill(line)).toBe(true);
                }
                const lightPixelCount = countPixelsNearColor(lightExport.png, parseRgb(lightLatestStroke));
                expect(lightPixelCount.count).toBeGreaterThan(40);
                expect(lightPixelCount.count / (lightPixelCount.width * lightPixelCount.height)).toBeLessThan(0.05);

                // Bars also keep their own series fills in the light theme.
                await dock.getByRole('tab', { name: /Live output/ }).click();
                await dock
                    .getByRole('group', { name: 'Notebook cell outputs' })
                    .getByRole('button', { name: /Bar counts/ })
                    .click();
                await expect(liveCard.locator('.nuke-notebook-chart-bar').first()).toBeVisible({ timeout: 20_000 });
                const lightBars = await readChartPaint(liveCard);
                expect(lightBars.bars.every((bar) => bar.fill !== 'none')).toBe(true);
                expect(new Set(lightBars.bars.map((bar) => bar.fill)).size).toBeGreaterThan(1);
                await dock.getByRole('tab', { name: /Compare/ }).click();

                // Difference chart masks the zero baseline while retaining a visible gap and one explanation.
                await dock.getByRole('button', { name: 'Relative difference' }).click();
                const differenceChart = comparison.locator('.nuke-notebook-comparison-chart').filter({ hasText: 'Relative difference' });
                await expect(differenceChart.locator('.nuke-notebook-chart-title')).toHaveCount(0);
                await expect(differenceChart.locator('.nuke-notebook-chart-legend')).toHaveCount(0);
                await expect(differenceChart).toContainText('Zero and non-finite baselines are masked.');
                await expect(differenceChart).toContainText('Sample 2: zero baseline denominator');
                const differencePaint = await readChartPaint(differenceChart.locator('.nuke-notebook-chart-svg'));
                for (const line of differencePaint.polylines) {
                    expect(line.fill).toBe('none');
                }

                // Pending picker changes keep the displayed chart and export label on the applied pair.
                await selectOptionContaining(dock.getByLabel('Latest result'), 'Alternate inventory');
                const stale = dock.locator('.nuke-notebook-comparison-stale');
                await expect(stale).toHaveText('Selection changed. Compare selected to update.');
                await expect(stale).toHaveAttribute('role', 'status');
                await expect(appliedLabel).toHaveText(appliedPairText);
                const pendingExport = await captureChartExport(page, overlayExportButton);
                await dismissNotifications(page);
                expect(exportedTitleText(pendingExport.svg)).toContain(appliedPairText);
                expect(exportedTitleText(pendingExport.svg)).not.toContain('Alternate inventory');

                // Reverting the picker clears the notice.
                await selectOptionContaining(dock.getByLabel('Latest result'), 'Updated inventory');
                await expect(stale).toHaveText('');
                await expect(stale).toBeHidden();

                // Invalid pairs are refused without replacing the displayed comparison.
                await selectOptionContaining(dock.getByLabel('Baseline result'), 'Updated inventory');
                await dock.getByRole('button', { name: 'Compare selected' }).click();
                await expect(page.locator('.theia-notifications-overlay')).toContainText('Choose two different results to compare.', {
                    timeout: 15_000
                });
                await dismissNotifications(page);
                await expect(appliedLabel).toHaveText(appliedPairText);
                await expect(overlayChart.locator('.nuke-notebook-chart-svg')).toBeVisible();
            }
        );
    });
});

test.describe('Notebook Results compact comparison layout', () => {
    test('leads with the selected metric at 226 px, expands all columns, keeps mapping divergence visible, and stays usable at 509 px', async ({
        page
    }, testInfo) => {
        await runNotebookUxCase(
            page,
            testInfo,
            (workspace) => {
                writeUxNotebook(workspace, 'compact-results.ipynb', [
                    {
                        cellType: 'code',
                        id: 'baseline-table',
                        source: 'baseline',
                        outputs: [
                            tableOutput('Baseline flux', [
                                { x: 0, 'flux [mg]': 240, 'mass [mg]': 100 },
                                { x: 1, 'flux [mg]': 0, 'mass [mg]': 100 },
                                { x: 2, 'flux [mg]': -1.5, 'mass [mg]': 100 },
                                { x: 3, 'flux [mg]': 1.2345678901234567e-12, 'mass [mg]': 100 }
                            ])
                        ]
                    },
                    {
                        cellType: 'code',
                        id: 'latest-table',
                        source: 'latest',
                        outputs: [
                            tableOutput('Updated flux', [
                                { x: 0, 'flux [mg]': 230, 'mass [mg]': 110 },
                                { x: 1, 'flux [mg]': 5, 'mass [mg]': 110 },
                                { x: 2, 'flux [mg]': -4.5, 'mass [mg]': 110 },
                                { x: 3, 'flux [mg]': 2.3456789012345678e-12, 'mass [mg]': 110 }
                            ])
                        ]
                    }
                ]);
            },
            async () => {
                const dock = await openNotebookInDock(page, 'compact-results.ipynb');
                await dock.getByRole('tab', { name: /Compare/ }).click();
                await selectOptionContaining(dock.getByLabel('Baseline result'), 'Cell 1');
                await selectOptionContaining(dock.getByLabel('Latest result'), 'Cell 2');

                // Explicit column mapping is required for table comparison.
                await dock.getByLabel('Baseline x column').selectOption({ label: 'x' });
                await dock.getByLabel('Baseline y column').selectOption({ label: 'flux [mg]' });
                await dock.getByLabel('Latest x column').selectOption({ label: 'x' });
                await dock.getByLabel('Latest y column').selectOption({ label: 'flux [mg]' });
                await dock.getByRole('button', { name: 'Compare selected' }).click();
                const comparison = dock.locator('.nuke-notebook-comparison');
                await expect(comparison).toBeVisible({ timeout: 20_000 });
                await expect(dock.locator('.nuke-notebook-incompatible')).toHaveCount(0);
                const appliedPairText = (await dock.locator('.nuke-notebook-comparison-applied').innerText()).trim();

                // Mapping divergence announces and clears on revert without reapplying.
                const stale = dock.locator('.nuke-notebook-comparison-stale');
                await expect(stale).toHaveText('');
                await dock.getByLabel('Latest y column').selectOption({ label: 'mass [mg]' });
                await expect(stale).toHaveText('Selection changed. Compare selected to update.');
                await expect(dock.locator('.nuke-notebook-comparison-applied')).toHaveText(appliedPairText);
                await dock.getByLabel('Latest y column').selectOption({ label: 'flux [mg]' });
                await expect(stale).toHaveText('');
                await expect(stale).toBeHidden();

                // Switch to relative difference (zero baseline masked) and open aligned data.
                await dock.getByRole('button', { name: 'Relative difference' }).click();
                const aligned = dock.locator('details.nuke-notebook-aligned-details');
                await aligned.locator('summary').click();
                const tableView = aligned.locator('.nuke-notebook-table-view');
                await expect(tableView).toBeVisible();
                await resizeDockToWidth(page, 226);
                await expect(tableView).toHaveAttribute('data-column-layout', 'compact');

                // Compact layout leads with x + the selected metric and does not scroll horizontally.
                const headers = tableView.locator('thead th');
                await expect(headers).toHaveCount(2);
                await expect(headers.nth(0)).toContainText('x');
                await expect(headers.nth(1)).toContainText('relative');
                const compactScroll = tableView.locator('.nuke-notebook-table-scroll');
                expect(await compactScroll.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
                await expect(tableView).toContainText('0.8999999270999994');
                await expect(tableView).toContainText('relative');
                await expect(dock.locator('.nuke-notebook-comparison-series')).toContainText('mg');

                // Signed metric shows the long scientific difference at full precision.
                await dock.getByRole('button', { name: 'Signed difference' }).click();
                await expect(headers).toHaveCount(2);
                await expect(headers.nth(1)).toContainText('signed');
                await expect(tableView).toContainText('1.1111110111111111e-12');
                await expect(tableView).toContainText('-3');

                // Explicit expand exposes every aligned column; collapse restores the compact pair.
                const expandButton = tableView.getByRole('button', { name: 'Expand table' });
                await expect(expandButton).toHaveAttribute('aria-expanded', 'false');
                await expandButton.click();
                await expect(tableView).toHaveAttribute('data-column-layout', 'expanded');
                await expect(tableView.locator('thead th')).toHaveCount(5);
                const expandedHeaders = (await tableView.locator('thead th').allInnerTexts()).map((text) =>
                    text
                        .replace(/[↕▲▼!]/g, '')
                        .replace(/\s+/g, ' ')
                        .trim()
                );
                expect(expandedHeaders).toEqual(['x', 'signed', 'baseline', 'latest', 'relative']);
                const collapseButton = tableView.getByRole('button', { name: 'Collapse table' });
                await expect(collapseButton).toHaveAttribute('aria-expanded', 'true');
                await collapseButton.click();
                await expect(tableView).toHaveAttribute('data-column-layout', 'compact');
                await expect(tableView.locator('thead th')).toHaveCount(2);

                // Chart edge markers are padded inside the clip rectangle and repeated labels are reduced.
                const differenceChart = comparison.locator('.nuke-notebook-comparison-chart').filter({ hasText: 'Signed difference' });
                const clipGeometry = await differenceChart.locator('svg.nuke-notebook-chart-svg').evaluate((svg) => {
                    const clipRect = svg.querySelector('clipPath rect');
                    const plotRect = svg.querySelector('.nuke-notebook-chart-plot-bg');
                    if (!clipRect || !plotRect) {
                        return undefined;
                    }
                    const box = (element: Element) => ({
                        x: Number(element.getAttribute('x') ?? 0),
                        y: Number(element.getAttribute('y') ?? 0),
                        width: Number(element.getAttribute('width') ?? 0),
                        height: Number(element.getAttribute('height') ?? 0)
                    });
                    const clip = box(clipRect);
                    const plot = box(plotRect);
                    const markers = Array.from(svg.querySelectorAll('circle.nuke-notebook-chart-series')).map((circle) => {
                        const cx = Number(circle.getAttribute('cx') ?? 0);
                        const cy = Number(circle.getAttribute('cy') ?? 0);
                        const r = Number(circle.getAttribute('r') ?? 0);
                        return { left: cx - r, right: cx + r, top: cy - r, bottom: cy + r };
                    });
                    return {
                        clip: { left: clip.x, right: clip.x + clip.width, top: clip.y, bottom: clip.y + clip.height },
                        plot: { left: plot.x, right: plot.x + plot.width, top: plot.y, bottom: plot.y + plot.height },
                        markers
                    };
                });
                expect(clipGeometry).toBeDefined();
                expect(clipGeometry!.clip.left).toBeLessThan(clipGeometry!.plot.left);
                expect(clipGeometry!.clip.right).toBeGreaterThan(clipGeometry!.plot.right);
                expect(clipGeometry!.markers.length).toBeGreaterThan(0);
                for (const marker of clipGeometry!.markers) {
                    expect(marker.left).toBeGreaterThanOrEqual(clipGeometry!.clip.left - 0.5);
                    expect(marker.right).toBeLessThanOrEqual(clipGeometry!.clip.right + 0.5);
                    expect(marker.top).toBeGreaterThanOrEqual(clipGeometry!.clip.top - 0.5);
                    expect(marker.bottom).toBeLessThanOrEqual(clipGeometry!.clip.bottom + 0.5);
                }
                await expect(differenceChart.locator('.nuke-notebook-chart-title')).toHaveCount(0);
                await expect(differenceChart.locator('.nuke-notebook-chart-legend')).toHaveCount(0);
                await expect(comparison.locator('.nuke-notebook-chart-title')).toHaveCount(0);

                // Wide dock restores the full column order with no compact expand control.
                await resizeDockToWidth(page, 509);
                await expect(tableView).toHaveAttribute('data-column-layout', 'full');
                await expect(tableView.locator('thead th')).toHaveCount(5);
                const wideHeaders = await tableView.locator('thead th').allInnerTexts();
                expect(
                    wideHeaders.map((text) =>
                        text
                            .replace(/[↕▲▼!]/g, '')
                            .replace(/\s+/g, ' ')
                            .trim()
                    )
                ).toEqual(['x', 'baseline', 'latest', 'signed', 'relative']);
                await expect(tableView.getByRole('button', { name: 'Expand table' })).toHaveCount(0);
                await expect(tableView).toContainText('1.1111110111111111e-12');
                await expect(tableView).toContainText('-10');
                const wideScroll = tableView.locator('.nuke-notebook-table-scroll');
                expect(await wideScroll.evaluate((element) => element.clientWidth)).toBeGreaterThan(0);
            }
        );
    });
});
