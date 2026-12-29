import { expect, test, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import {
    NotebookHarnessPrerequisiteError,
    launchNotebook,
    preflightNotebook,
    writeNotebook,
    type NotebookLauncher
} from './notebook-launcher';
import {
    WORKBENCH_SHIELDING_NOTEBOOK,
    assertCleanWorkbenchErrors,
    annotateBaselineNoise,
    captureEvidenceScreenshot,
    finalizeWorkbenchResources,
    invokeNotebookCommand,
    recordWorkbenchEvidence,
    visibleNotebookContainer,
    workbenchToolbarIn,
    writeWorkbenchBoundaryParameterizedNotebook,
    writeWorkbenchFloatParameterizedNotebook,
    writeWorkbenchLongNotebook,
    writeWorkbenchMaterialsCsv,
    writeWorkbenchParameterizedNotebook,
    writeWorkbenchProvenanceNotebook,
    writeWorkbenchShieldingStudyNotebook,
    writeWorkbenchSixCellNotebook,
    writeWorkbenchWorkspaceSettings
} from './notebook-workbench-helpers';
import { collectErrors, openFileByQuickOpen, runCommand, waitForWorkbench } from './helpers';

/**
 * Opt-in visual and interaction evidence for the integrated Workbench
 * workspace: embedded panes, compact cells, inline scientific results and
 * long-notebook output alignment. Use NUKE_NOTEBOOK_E2E=1.
 */
test.skip(
    !process.env.NUKE_NOTEBOOK_E2E,
    'set NUKE_NOTEBOOK_E2E=1 to run the integrated Workbench UI browser spec (needs a built browser bundle and downloaded plugins)'
);

async function preparePage(page: Page, app: { url: string }, notebook: string): Promise<Locator> {
    await page.setViewportSize({ width: 1370, height: 1050 });
    await page.goto(app.url);
    await waitForWorkbench(page, 120_000);
    await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });
    await openFileByQuickFindOrQuickOpen(page, notebook);
    const container = visibleNotebookContainer(page);
    await expect(container).toBeVisible({ timeout: 60_000 });
    await expect(container.locator('.nuke-notebook-workbench-toolbar')).toHaveCount(1, { timeout: 30_000 });
    return container;
}

async function openFileByQuickFindOrQuickOpen(page: Page, notebook: string): Promise<void> {
    await openFileByQuickOpen(page, notebook);
}

async function clickToolbarAction(page: Page, container: Locator, pane: 'outline' | 'inspect'): Promise<'direct' | 'menu'> {
    const toolbar = workbenchToolbarIn(container).first();
    const key = pane === 'outline' ? 'nuke:outline' : 'nuke:inspect';
    const direct = toolbar.locator(`[data-nuke-workbench-key="${key}"]`);
    if (await direct.isVisible().catch(() => false)) {
        await direct.click();
        return 'direct';
    }
    const more = toolbar
        .getByRole('button', { name: /^more$/i })
        .or(toolbar.getByRole('button', { name: /^actions$/i }))
        .first();
    await expect(more).toBeVisible({ timeout: 10_000 });
    await more.click();
    const menuItem = page
        .locator('.nuke-notebook-workbench-menu-item:visible, [role="menuitem"]:visible')
        .filter({ hasText: pane === 'outline' ? /outline/i : /inspect/i })
        .first();
    await expect(menuItem).toBeVisible({ timeout: 10_000 });
    await menuItem.click();
    await page.waitForTimeout(250);
    return 'menu';
}

async function toolbarFocusDescriptor(page: Page): Promise<string> {
    return page.evaluate(() => {
        const active = document.activeElement as HTMLElement | null;
        return active?.dataset?.nukeWorkbenchKey || active?.getAttribute('aria-label') || '';
    });
}

async function workspaceDocumentBox(
    container: Locator,
    selector: string
): Promise<{ x: number; y: number; width: number; height: number; bottom: number } | null> {
    return container.evaluate((root, target) => {
        const element = (root.matches(target) ? root : root.querySelector(target)) as HTMLElement | null;
        if (!element) {
            return null;
        }
        const rect = element.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, bottom: rect.bottom };
    }, selector);
}

test.describe('notebook workbench integrated redesign', () => {
    test('shows the three-column workspace, embedded outline, inline plot/table/pin and inspector summary for the saved scientific example', async ({
        page
    }, testInfo) => {
        test.setTimeout(300_000);
        let launcher: NotebookLauncher | undefined;
        let completed = false;
        let skipped = false;
        const pageErrors = collectErrors(page);
        try {
            const preflight = preflightNotebook();
            const app = await launchNotebook({
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    writeWorkbenchWorkspaceSettings(workspace, { mode: 'workbench', theme: 'nukeide-light' });
                    writeWorkbenchShieldingStudyNotebook(workspace);
                    writeWorkbenchMaterialsCsv(workspace);
                }
            });
            launcher = app;
            const notebookPath = path.join(app.workspace, WORKBENCH_SHIELDING_NOTEBOOK);
            const originalBytes = fs.readFileSync(notebookPath);
            const container = await preparePage(page, app, WORKBENCH_SHIELDING_NOTEBOOK);
            await expect(container.locator('.theia-notebook-cell')).toHaveCount(6, { timeout: 60_000 });
            await page.waitForTimeout(900);

            const outline = container.locator('.nuke-notebook-workbench-outline-pane');
            const inspector = container.locator('.nuke-notebook-workbench-inspector-pane');
            const viewport = container.locator('.theia-notebook-viewport');
            await expect(outline).toBeVisible({ timeout: 20_000 });
            await expect(inspector).toBeVisible({ timeout: 20_000 });
            await expect(viewport).toBeVisible();

            const geometry = await container.evaluate((root) => {
                const rectOf = (selector: string): DOMRect | null => {
                    const node = root.querySelector(selector) as HTMLElement | null;
                    return node ? node.getBoundingClientRect() : null;
                };
                const all = (selector: string): HTMLElement[] =>
                    Array.from(root.querySelectorAll(selector) as NodeListOf<HTMLElement>).filter(
                        (node) => node.getBoundingClientRect().width > 0 && node.getBoundingClientRect().height > 0
                    );
                const containerRect = root.getBoundingClientRect();
                const toolbarRect = rectOf('.nuke-notebook-workbench-toolbar');
                const title = rectOf('.theia-notebook-markdown-content h1');
                const body = rectOf('.theia-notebook-markdown-content p');
                const headings = all('.theia-notebook-markdown-content h2').map((node) => node.getBoundingClientRect());
                const cards = all('.nuke-notebook-workbench-code-card');
                const inside = cards.map((card) => {
                    const cardRect = card.getBoundingClientRect();
                    const editor = card.querySelector('.theia-notebook-cell-editor-container')?.getBoundingClientRect();
                    const output = card.querySelector('.nuke-notebook-workbench-cell-outputs')?.getBoundingClientRect();
                    const runButton = card.querySelector('button[aria-label*="Run" i]')?.getBoundingClientRect();
                    return {
                        card: { left: cardRect.left, right: cardRect.right, top: cardRect.top, bottom: cardRect.bottom },
                        editor: editor ? { left: editor.left, top: editor.top, bottom: editor.bottom } : null,
                        output: output
                            ? {
                                  left: output.left,
                                  right: output.right,
                                  top: output.top,
                                  bottom: output.bottom
                              }
                            : null,
                        hasRunButton: !!runButton
                    };
                });
                const styleOf = (selector: string): CSSStyleDeclaration | null => {
                    const node = root.querySelector(selector) as HTMLElement | null;
                    return node ? getComputedStyle(node) : null;
                };
                const titleStyle = styleOf('.theia-notebook-markdown-content h1');
                const bodyStyle = styleOf('.theia-notebook-markdown-content p');
                const headingStyle = styleOf('.theia-notebook-markdown-content h2');
                const outlineRect = rectOf('.nuke-notebook-workbench-outline-pane');
                const inspectorRect = rectOf('.nuke-notebook-workbench-inspector-pane');
                const viewportRect = rectOf('.theia-notebook-viewport');
                const kernel = rectOf('[data-nuke-workbench-key="select-kernel"], .nuke-notebook-workbench-kernel');
                const inspectButton = rectOf('[data-nuke-workbench-key="nuke:inspect"]');
                const webview = root.querySelector('.theia-notebook-cell-output-webview') as HTMLElement | null;
                return {
                    container: { left: containerRect.left, right: containerRect.right, width: containerRect.width },
                    outline: outlineRect
                        ? { left: outlineRect.left, right: outlineRect.right, width: outlineRect.width, top: outlineRect.top }
                        : null,
                    viewport: viewportRect
                        ? { left: viewportRect.left, right: viewportRect.right, width: viewportRect.width, top: viewportRect.top }
                        : null,
                    inspector: inspectorRect
                        ? { left: inspectorRect.left, right: inspectorRect.right, width: inspectorRect.width, top: inspectorRect.top }
                        : null,
                    toolbarHeight: toolbarRect?.height ?? null,
                    titleFont: titleStyle?.fontSize ?? null,
                    bodyFont: bodyStyle?.fontSize ?? null,
                    headingFont: headingStyle?.fontSize ?? null,
                    topGap: toolbarRect && title ? Math.round((title.top - toolbarRect.bottom) * 10) / 10 : null,
                    introToSection: body && headings[0] ? Math.round((headings[0].top - body.bottom) * 10) / 10 : null,
                    headingToSource: headings.slice(0, 2).map((heading, index) => {
                        const editor = inside[index]?.editor;
                        return editor ? Math.round((editor.top - heading.bottom) * 10) / 10 : null;
                    }),
                    leftAlignment: headings.slice(0, inside.length).map((heading, index) => {
                        const card = inside[index]?.card;
                        return card ? Math.round((card.left - heading.left) * 10) / 10 : null;
                    }),
                    inside,
                    kernelRight: kernel?.right ?? null,
                    inspectRight: inspectButton?.right ?? null,
                    sharedWebviewHidden: !!webview && getComputedStyle(webview).display === 'none',
                    outlineRows: Array.from(
                        root.querySelectorAll(
                            '.nuke-notebook-workbench-outline-pane button, .nuke-notebook-workbench-outline-pane [role="button"]'
                        )
                    )
                        .map((node) => ((node as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim())
                        .filter((text) => text.length > 0),
                    horizontalOverflow:
                        document.documentElement.scrollWidth > window.innerWidth + 1 || root.scrollWidth > root.clientWidth + 1
                };
            });

            expect(geometry.outline, 'outline pane should be visible inside the editor').not.toBeNull();
            expect(geometry.inspector, 'inspector pane should be visible inside the editor').not.toBeNull();
            expect(geometry.viewport).not.toBeNull();
            expect(geometry.outline!.width).toBeGreaterThanOrEqual(184);
            expect(geometry.outline!.width).toBeLessThanOrEqual(280);
            expect(geometry.inspector!.width).toBeGreaterThanOrEqual(248);
            expect(geometry.inspector!.width).toBeLessThanOrEqual(340);
            expect(geometry.outline!.right).toBeLessThanOrEqual(geometry.viewport!.left + 1);
            expect(geometry.viewport!.right).toBeLessThanOrEqual(geometry.inspector!.left + 1);
            expect(geometry.toolbarHeight).toBeGreaterThanOrEqual(44);
            expect(geometry.toolbarHeight).toBeLessThanOrEqual(52);
            expect(parseFloat(geometry.titleFont ?? '0')).toBeGreaterThanOrEqual(26);
            expect(parseFloat(geometry.titleFont ?? '0')).toBeLessThanOrEqual(31);
            expect(parseFloat(geometry.bodyFont ?? '0')).toBeGreaterThanOrEqual(14);
            expect(parseFloat(geometry.bodyFont ?? '0')).toBeLessThanOrEqual(15.5);
            expect(parseFloat(geometry.headingFont ?? '0')).toBeGreaterThanOrEqual(18);
            expect(parseFloat(geometry.headingFont ?? '0')).toBeLessThanOrEqual(20.5);
            expect(geometry.topGap).not.toBeNull();
            expect(geometry.topGap!).toBeGreaterThanOrEqual(22);
            expect(geometry.topGap!).toBeLessThanOrEqual(38);
            expect(geometry.introToSection).not.toBeNull();
            expect(geometry.introToSection!).toBeGreaterThanOrEqual(18);
            expect(geometry.introToSection!).toBeLessThanOrEqual(34);
            for (const gap of geometry.headingToSource) {
                expect(gap).not.toBeNull();
                expect(gap!).toBeGreaterThanOrEqual(8);
                expect(gap!).toBeLessThanOrEqual(22);
            }
            for (const delta of geometry.leftAlignment) {
                expect(Math.abs(delta ?? 99)).toBeLessThanOrEqual(2);
            }
            expect(geometry.inside).toHaveLength(2);
            for (const card of geometry.inside) {
                expect(card.hasRunButton, 'each code card should expose a circular Run control in its gutter').toBe(true);
                expect(card.editor).not.toBeNull();
                expect(card.output).not.toBeNull();
                expect(card.editor!.left).toBeGreaterThanOrEqual(card.card.left);
                expect(card.output!.left).toBeGreaterThanOrEqual(card.card.left);
                expect(card.output!.right ?? card.card.right).toBeLessThanOrEqual(card.card.right + 1);
                expect(card.output!.top).toBeGreaterThanOrEqual(card.editor!.bottom - 1);
                expect(card.output!.bottom).toBeLessThanOrEqual(card.card.bottom + 1);
            }
            expect(geometry.kernelRight, 'kernel control should sit near the right edge').not.toBeNull();
            expect(geometry.inspectRight, 'Inspect control should sit at the far right').not.toBeNull();
            expect(Math.abs(geometry.container.right - geometry.inspectRight!)).toBeLessThanOrEqual(24);
            expect(geometry.sharedWebviewHidden, 'Workbench must render outputs host-side without duplicate webview paint').toBe(true);
            expect(geometry.horizontalOverflow, 'wide Workbench should not overflow horizontally').toBe(false);
            expect(geometry.outlineRows.join(' | ')).toMatch(/Load the model/);
            expect(geometry.outlineRows.join(' | ')).toMatch(/Compare shields/);
            expect(geometry.outlineRows.join(' | ')).toMatch(/Observations/);
            expect(geometry.outlineRows.join(' | ')).not.toMatch(/Gamma shielding study/);
            await expect(outline).not.toContainText('Notebook inputs');
            await expect(inspector).toContainText(/latest result/i, { timeout: 15_000 });
            await expect(inspector).not.toContainText(/cell parameters/i);
            await expect(inspector).not.toContainText('Max thickness');
            await expect(inspector.locator('.nuke-notebook-workbench-parameter-section')).toHaveCount(0);
            await expect(inspector.getByRole('tab', { name: /variables/i })).toBeVisible();
            await expect(inspector.locator('.nuke-notebook-workbench-inspector-variable-table')).toHaveCount(0);

            // Embedded outline filtering and navigation.
            const outlineFilterButton = outline.getByRole('button', { name: /filter/i }).first();
            if (await outlineFilterButton.isVisible().catch(() => false)) {
                await outlineFilterButton.click();
            }
            const filterInput = outline.getByLabel(/filter notebook outline/i).first();
            if (await filterInput.isVisible().catch(() => false)) {
                await filterInput.fill('Compare');
                await expect(outline).toContainText(/1 match/i);
                await expect(outline.getByRole('button', { name: /Compare shields/i }).first()).toBeVisible();
                await filterInput.press('Escape');
                await expect(filterInput).toHaveValue('');
            }
            await outline
                .getByRole('button', { name: /Compare shields/i })
                .first()
                .click();
            await page.waitForTimeout(500);
            const chart = container.locator('.nuke-notebook-workbench-inline-chart').first();
            await expect(chart).toBeVisible({ timeout: 20_000 });
            // Selected output backgrounds/inset accents stay clipped to the card's rounded bottom corners.
            const outputsOverflow = await chart.evaluate((root) => {
                const outputs = root.closest('.nuke-notebook-workbench-cell-outputs');
                return outputs ? getComputedStyle(outputs).overflow : null;
            });
            expect(outputsOverflow).toBe('hidden');
            await captureEvidenceScreenshot(page, testInfo, 'workbench-design-wide-chart');

            // Inspector summary comes from the canonical saved chart data.
            await expect(inspector).toContainText(/At 20 cm/i, { timeout: 15_000 });
            await expect(inspector).toContainText(/Concrete/i);
            await expect(inspector).toContainText(/Steel/i);
            await expect(inspector).toContainText(/4\.979\s*%/);
            await expect(inspector).toContainText(/0\.010\s*%/);
            const endpointValue = inspector.locator('.nuke-notebook-workbench-inspector-endpoint-value').first();
            await expect(endpointValue).toBeVisible();
            await expect(endpointValue).not.toHaveAttribute('aria-label', /.+/);
            await expect(
                inspector.locator('span.nuke-notebook-workbench-inspector-sr-only', { hasText: 'Full precision:' }).first()
            ).toHaveCount(1);
            const summaryOutlinePane = container.locator('.nuke-notebook-workbench-outline-pane');
            const summaryOutlineRows = summaryOutlinePane.locator('.nuke-notebook-workbench-outline-row');
            await expect(summaryOutlineRows.first()).toBeVisible({ timeout: 15_000 });
            const outlineTabStops = await summaryOutlineRows.evaluateAll((rows) => rows.map((row) => (row as HTMLElement).tabIndex));
            expect(outlineTabStops.filter((tabIndex) => tabIndex === 0)).toHaveLength(1);

            // Inline Plot / Table / Pin interactions remain view-only.
            const plotButton = chart.getByRole('button', { name: /plot/i }).first();
            const tableButton = chart.getByRole('button', { name: /table/i }).first();
            const pinButton = chart.getByRole('button', { name: /pin/i }).first();
            await expect(plotButton).toHaveAttribute('aria-pressed', 'true');
            await tableButton.click();
            const table = container.locator('.nuke-notebook-workbench-inline-table').first();
            await expect(table).toBeVisible();
            await expect(table).toContainText(/Concrete/i);
            await expect(table).toContainText(/Steel/i);
            await expect(table).toContainText(/200 of 202|first 200 of 202|preview rows/i);
            await expect(container.locator('.nuke-notebook-workbench-inline-chart svg')).toHaveCount(0);
            await plotButton.click();
            await expect(container.locator('.nuke-notebook-workbench-inline-chart svg').first()).toBeVisible();

            // Interactive chart: hover values, zoom, drag-pan, reset and PNG export.
            const chartSvg = chart.locator('.nuke-notebook-chart-svg');
            await chartSvg.scrollIntoViewIfNeeded();
            const svgBox = await chartSvg.boundingBox();
            expect(svgBox).not.toBeNull();
            await page.mouse.move(svgBox!.x + svgBox!.width * 0.5, svgBox!.y + svgBox!.height * 0.5);
            const chartTooltip = chart.locator('.nuke-notebook-chart-tooltip');
            await expect(chartTooltip).toBeVisible({ timeout: 5_000 });
            await expect(chartTooltip).toContainText(/Thickness \(cm\):/);
            await expect(chartTooltip).toContainText(/Concrete/);
            await expect(chartTooltip).toContainText(/Steel/);
            await chartSvg.click({ position: { x: 30, y: 30 } });
            const selectedOutputStyle = await chart.evaluate((root) => {
                const output = root.closest('.nuke-notebook-workbench-output') as HTMLElement | null;
                const outputs = root.closest('.nuke-notebook-workbench-cell-outputs') as HTMLElement | null;
                if (!output || !outputs) {
                    return null;
                }
                return {
                    selected: output.classList.contains('nuke-notebook-workbench-output-selected'),
                    overflow: getComputedStyle(outputs).overflow,
                    boxShadow: getComputedStyle(output).boxShadow
                };
            });
            expect(selectedOutputStyle).not.toBeNull();
            expect(selectedOutputStyle!.selected).toBe(true);
            expect(selectedOutputStyle!.overflow).toBe('hidden');
            expect(selectedOutputStyle!.boxShadow).toContain('0px 2px 0px 0px inset');
            expect(selectedOutputStyle!.boxShadow).not.toContain('2px 0px 0px 0px inset');
            const chartViewport = chart.locator('.nuke-notebook-chart-viewport');
            const chartLine = chart.locator('.nuke-notebook-chart-plot polyline').first();
            const chartToolbar = chart.getByRole('toolbar', { name: 'Chart controls' });
            const zoomInButton = chartToolbar.getByRole('button', { name: 'Zoom in' });
            const zoomOutButton = chartToolbar.getByRole('button', { name: 'Zoom out' });
            const resetZoomButton = chartToolbar.getByRole('button', { name: 'Reset zoom' });
            const exportButton = chartToolbar.getByRole('button', { name: 'Export PNG' });
            const toolbarTabStops = await chartToolbar
                .locator('button')
                .evaluateAll((buttons) => buttons.map((button) => (button as HTMLButtonElement).tabIndex));
            expect(toolbarTabStops.filter((tabIndex) => tabIndex === 0)).toHaveLength(1);
            await zoomInButton.focus();
            await page.keyboard.press('ArrowRight');
            await expect(zoomOutButton).toBeFocused();
            await page.keyboard.press('End');
            await expect(exportButton).toBeFocused();
            await page.keyboard.press('ArrowRight');
            await expect(zoomInButton).toBeFocused();
            await page.keyboard.press('Home');
            await expect(zoomInButton).toBeFocused();
            const initialPoints = await chartLine.getAttribute('points');
            await zoomInButton.click();
            await expect(chartViewport).toHaveAttribute('data-chart-zoomed', 'true');
            await expect.poll(async () => await chartLine.getAttribute('points')).not.toBe(initialPoints);
            const zoomedPoints = await chartLine.getAttribute('points');
            const zoomBox = await chartSvg.boundingBox();
            expect(zoomBox).not.toBeNull();
            await page.mouse.move(zoomBox!.x + zoomBox!.width * 0.5, zoomBox!.y + zoomBox!.height * 0.55);
            await page.mouse.down();
            await page.mouse.move(zoomBox!.x + zoomBox!.width * 0.5 + 70, zoomBox!.y + zoomBox!.height * 0.55 + 12, { steps: 6 });
            await page.mouse.up();
            await expect.poll(async () => await chartLine.getAttribute('points')).not.toBe(zoomedPoints);
            await resetZoomButton.click();
            await expect(chartViewport).toHaveAttribute('data-chart-zoomed', 'false');
            await expect.poll(async () => await chartLine.getAttribute('points')).toBe(initialPoints);
            await expect(resetZoomButton).toBeFocused();
            await page.evaluate(() => {
                const original = URL.createObjectURL.bind(URL);
                const target = window as typeof window & { __nukeExportedChartSvgs?: string[] };
                target.__nukeExportedChartSvgs = [];
                URL.createObjectURL = (blob: Blob): string => {
                    if (blob && blob.type.startsWith('image/svg+xml')) {
                        void blob.text().then((text) => target.__nukeExportedChartSvgs?.push(text));
                    }
                    return original(blob);
                };
            });
            const downloadPromise = page.waitForEvent('download');
            await chart.getByRole('button', { name: 'Export PNG' }).click();
            const download = await downloadPromise;
            expect(download.suggestedFilename()).toBe('transmission.png');
            const downloadPath = await download.path();
            expect(downloadPath).toBeTruthy();
            const pngBytes = fs.readFileSync(downloadPath!);
            expect(pngBytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
            expect(pngBytes.length).toBeGreaterThan(1_000);
            // Exported standalone figures keep the inline card's visible title
            // and include the series legend that lives outside the SVG.
            await expect
                .poll(() =>
                    page.evaluate(
                        () => (window as typeof window & { __nukeExportedChartSvgs?: string[] }).__nukeExportedChartSvgs?.length ?? 0
                    )
                )
                .toBeGreaterThan(0);
            const exportedSvg = await page.evaluate(
                () => (window as typeof window & { __nukeExportedChartSvgs?: string[] }).__nukeExportedChartSvgs?.[0] ?? ''
            );
            expect(exportedSvg).toContain('nuke-notebook-chart-export-title');
            expect(exportedSvg).toContain('Transmission');
            expect(exportedSvg).toContain('nuke-notebook-chart-export-legend');
            expect(exportedSvg).toContain('Concrete');
            expect(exportedSvg).toContain('Steel');
            const pngWidth = pngBytes.readUInt32BE(16);
            const pngHeight = pngBytes.readUInt32BE(20);
            const renderedBox = await chartSvg.boundingBox();
            expect(renderedBox).not.toBeNull();
            expect(pngHeight / pngWidth).toBeGreaterThan(renderedBox!.height / renderedBox!.width + 0.03);
            await pinButton.click();
            await expect(inspector.getByRole('tab', { name: /pins/i })).toContainText('1', { timeout: 10_000 });
            await inspector.getByRole('tab', { name: /pins/i }).click();
            await expect(inspector).toContainText(/in-memory/i);
            await expect(inspector.getByRole('button', { name: /unpin/i }).first()).toBeVisible();

            // Select the code cell: the contextual action group stays in the
            // reserved right rail and never covers the code or scroll surface.
            const plotCard = container.locator('.nuke-notebook-workbench-code-card').last();
            await plotCard.locator('.theia-notebook-cell-editor-container').click();
            const actionGeometry = await container.evaluate((root) => {
                const card = Array.from(root.querySelectorAll('.nuke-notebook-workbench-code-card')).pop() as HTMLElement | undefined;
                const editor = card?.querySelector('.theia-notebook-cell-editor-container')?.getBoundingClientRect();
                const rail = card?.querySelector('.nuke-notebook-workbench-code-rail')?.getBoundingClientRect();
                const toolbar = card
                    ?.closest('.theia-notebook-cell')
                    ?.querySelector('.theia-notebook-cell-toolbar')
                    ?.getBoundingClientRect();
                return editor && rail && toolbar
                    ? {
                          toolbarLeft: toolbar.left,
                          editorRight: editor.right,
                          railLeft: rail.left,
                          railRight: rail.right,
                          toolbarRight: toolbar.right,
                          toolbarTop: toolbar.top,
                          cardBottom: card!.getBoundingClientRect().bottom
                      }
                    : null;
            });
            expect(actionGeometry, 'selected code cell should show its contextual action group').not.toBeNull();
            expect(actionGeometry!.toolbarLeft).toBeGreaterThanOrEqual(actionGeometry!.editorRight - 1);
            expect(actionGeometry!.toolbarLeft).toBeGreaterThanOrEqual(actionGeometry!.railLeft - 1);
            expect(actionGeometry!.toolbarRight).toBeLessThanOrEqual(actionGeometry!.railRight + 1);
            expect(actionGeometry!.toolbarTop).toBeLessThan(actionGeometry!.cardBottom);

            // Optional code wrapping toggles through the Cell menu without changing the model.
            const plotCell = container.locator('.theia-notebook-cell').nth(4);
            const cardHeight = async (): Promise<number> =>
                plotCell.locator('.nuke-notebook-workbench-code-card').evaluate((element) => element.getBoundingClientRect().height);
            const unwrappedHeight = await cardHeight();
            await plotCell
                .locator('.nuke-notebook-workbench-cell-toolbar:visible')
                .getByRole('button', { name: 'Cell', exact: true })
                .click();
            const cellMenu = page.locator('.nuke-notebook-workbench-cell-menu-popup:visible');
            await expect(cellMenu).toBeVisible();
            const wrapOn = cellMenu.getByRole('menuitemcheckbox', { name: 'Wrap Code', exact: true });
            await expect(wrapOn).toHaveAttribute('aria-checked', 'false');
            await wrapOn.click();
            await expect(plotCard).toHaveAttribute('data-code-wrapping', 'on', { timeout: 10_000 });
            await expect.poll(() => page.evaluate(() => localStorage.getItem('nuke.notebook.workbench.codeWrapping.v1'))).toBe('true');
            await expect.poll(cardHeight, { timeout: 10_000 }).toBeGreaterThan(unwrappedHeight + 12);
            await captureEvidenceScreenshot(page, testInfo, 'workbench-design-code-wrapping');
            await plotCell
                .locator('.nuke-notebook-workbench-cell-toolbar:visible')
                .getByRole('button', { name: 'Cell', exact: true })
                .click();
            const wrapOff = page
                .locator('.nuke-notebook-workbench-cell-menu-popup:visible')
                .getByRole('menuitemcheckbox', { name: 'Wrap Code', exact: true });
            await expect(wrapOff).toHaveAttribute('aria-checked', 'true');
            await wrapOff.click();
            await expect(plotCard).toHaveAttribute('data-code-wrapping', 'off', { timeout: 10_000 });
            await expect.poll(() => page.evaluate(() => localStorage.getItem('nuke.notebook.workbench.codeWrapping.v1'))).toBe('false');
            await expect.poll(cardHeight, { timeout: 10_000 }).toBeLessThanOrEqual(unwrappedHeight + 2);
            await inspector.getByRole('tab', { name: /session/i }).click();
            await expect(inspector).toContainText(/selected result/i, { timeout: 15_000 });

            // Passive scrolling highlights the in-view section, while Run Section
            // stays bound to the selected cell's section with an explicit marker
            // and footer note so expensive runs cannot target a hidden surprise.
            await page.setViewportSize({ width: 1370, height: 760 });
            await page.waitForTimeout(400);
            const loadCard = container.locator('.nuke-notebook-workbench-code-card').first();
            await loadCard.locator('.theia-notebook-cell-editor-container').click();
            await outline.locator('.nuke-notebook-workbench-pane-title').click();
            await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
            await page.waitForTimeout(150);
            await container.locator('.theia-notebook-scroll-container').evaluate((element) => {
                (element as HTMLElement).scrollTop = 100000;
            });
            await expect
                .poll(
                    async () =>
                        (
                            await outline
                                .locator('.nuke-notebook-workbench-outline-row-wrap.nuke-notebook-workbench-outline-current')
                                .innerText()
                        )
                            .replace(/\s+/g, ' ')
                            .trim(),
                    { timeout: 10_000 }
                )
                .toMatch(/Compare shields/i);
            const outlineTargetState = await outline.evaluate((root) => {
                const current = root.querySelector('.nuke-notebook-workbench-outline-row-wrap.nuke-notebook-workbench-outline-current');
                const target = root.querySelector('.nuke-notebook-workbench-outline-row-wrap.nuke-notebook-workbench-outline-run-target');
                const note = root.querySelector('.nuke-notebook-workbench-outline-run-view-note');
                const button = root.querySelector('.nuke-notebook-workbench-outline-run-button');
                return {
                    currentText: current?.textContent?.replace(/\s+/g, ' ').trim(),
                    targetText: target?.textContent?.replace(/\s+/g, ' ').trim(),
                    targetHasMarker: !!target?.querySelector('[aria-label="Run Section target"]'),
                    viewingMarker: !!current?.querySelector('[aria-label="Section in view"]'),
                    scope: root.querySelector('.nuke-notebook-workbench-outline-run-scope')?.textContent,
                    note: note?.textContent?.replace(/\s+/g, ' ').trim(),
                    runDescription: button?.getAttribute('aria-description')
                };
            });
            expect(outlineTargetState.currentText).toContain('Compare shields');
            expect(outlineTargetState.targetText).toContain('Load the model');
            expect(outlineTargetState.targetHasMarker).toBe(true);
            expect(outlineTargetState.viewingMarker).toBe(true);
            expect(outlineTargetState.scope).toContain('Selected section · Load the model');
            expect(outlineTargetState.note).toContain('In view: Compare shields');
            expect(outlineTargetState.note).toContain('selected cell');
            expect(outlineTargetState.runDescription).toContain('Load the model');
            expect(outlineTargetState.runDescription).toContain('not the section in view');
            await captureEvidenceScreenshot(page, testInfo, 'workbench-design-outline-run-target');
            expect(fs.readFileSync(notebookPath)).toEqual(originalBytes);

            // The full Results dock stays the single source of truth for pins/output details.
            const compareBefore = fs.readFileSync(notebookPath);
            expect(compareBefore).toEqual(originalBytes);
            await page.waitForTimeout(500);
            expect(fs.readFileSync(notebookPath)).toEqual(originalBytes);
            await recordWorkbenchEvidence(testInfo, 'workbench-design-scientific', {
                geometry,
                summary: {
                    at: 'At 20 cm',
                    concrete: '4.979%',
                    steel: '0.010%'
                },
                bytesUnchanged: true
            });
            const clean = assertCleanWorkbenchErrors(pageErrors, [app]);
            annotateBaselineNoise(testInfo, clean);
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
            await finalizeWorkbenchResources(testInfo, pageErrors, [launcher], [], failed);
        }
    });

    test('install review cancels safely and checks the approved interpreter after the installer exits', async ({ page }, testInfo) => {
        test.setTimeout(150_000);
        const python = process.env.NUKE_NOTEBOOK_TEST_PYTHON;
        test.skip(!python, 'Set NUKE_NOTEBOOK_TEST_PYTHON to create an empty disposable venv.');
        const errors = collectErrors(page);
        let launcher: NotebookLauncher | undefined;
        let completed = false;
        let skipped = false;
        try {
            const preflight = preflightNotebook();
            const tools = testInfo.outputPath('test tools');
            const marker = path.join(tools, 'uv-args');
            const uv = path.join(tools, 'uv');
            if (process.platform !== 'win32') {
                fs.mkdirSync(tools, { recursive: true });
                // Record the actual terminal argv, simulate failure then success, and never contact a registry.
                fs.writeFileSync(
                    uv,
                    '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "uv 0.8.0"; exit 0; fi\nif [ -f "$0-args" ]; then exit 0; fi\nprintf "%s\\n" "$@" > "$0-args"\nsleep 2\nexit 1\n',
                    { mode: 0o755 }
                );
            }
            const app = await launchNotebook({
                extraEnv: { PATH: tools + path.delimiter + process.env.PATH },
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                testOutputDir: testInfo.outputPath(),
                backendCwd: 'workspace',
                prepareWorkspace: (workspace) => {
                    writeWorkbenchWorkspaceSettings(workspace, { mode: 'workbench', theme: 'nukeide-light' });
                    writeWorkbenchSixCellNotebook(workspace);
                    execFileSync(python!, ['-m', 'venv', '--without-pip', path.join(workspace, '.venv')], { timeout: 30_000 });
                }
            });
            launcher = app;
            await preparePage(page, app, 'transmission.ipynb');
            await invokeNotebookCommand(page, 'Choose Notebook Environment');
            const rows = page.locator('.quick-input-widget .monaco-list-row');
            await rows.filter({ hasText: '.venv' }).first().click({ timeout: 40_000 });
            await rows.filter({ hasText: 'Install notebook support' }).first().click({ timeout: 30_000 });
            const dialog = page.getByRole('dialog', { name: 'Install notebook support' });
            await expect(dialog).toBeVisible();
            await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
            await expect(dialog.getByRole('button', { name: 'Install in terminal' })).toBeEnabled();
            await expect(dialog.locator('dl')).toContainText('ipykernel');
            await expect(dialog.locator('dl')).not.toContainText('Required packages');
            await dialog.locator('summary').click();
            await expect(dialog.locator('pre').first()).toContainText('ipykernel');
            await expect(dialog.locator('pre').first()).toContainText(path.join(app.workspace, '.venv'));
            await expect(dialog.locator('dl')).not.toContainText('ipython');
            await captureEvidenceScreenshot(page, testInfo, 'workbench-install-review');
            await page.keyboard.press('Escape');
            await expect(dialog).toHaveCount(0);
            await expect(page.locator('.xterm')).toHaveCount(0);
            if (process.platform !== 'win32') {
                expect(fs.existsSync(marker)).toBe(false);
                const approveFixtureInstaller = async () => {
                    await invokeNotebookCommand(page, 'Choose Notebook Environment');
                    await rows.filter({ hasText: '.venv' }).first().click({ timeout: 40_000 });
                    await rows.filter({ hasText: 'Install notebook support' }).first().click({ timeout: 30_000 });
                    await dialog.locator('summary').click();
                    // Never confirm a real installer, even if discovery unexpectedly used a different executable.
                    await expect(dialog.locator('pre')).toHaveCount(1);
                    expect((await dialog.locator('pre').innerText()).startsWith(`"${uv}" pip install `)).toBe(true);
                    await dialog.getByRole('button', { name: 'Install in terminal' }).click();
                };
                await approveFixtureInstaller();
                await expect.poll(() => fs.existsSync(marker)).toBe(true);
                await expect(page.locator('.xterm:visible').first()).toBeVisible();
                const args = fs.readFileSync(marker, 'utf8').trim().split('\n');
                expect(args.slice(0, 4)).toEqual(['pip', 'install', '--python', path.join(app.workspace, '.venv', 'bin', 'python')]);
                await expect(page.getByText(/Notebook support installation failed or was cancelled/).first()).toBeVisible({
                    timeout: 20_000
                });
                // An immediate zero exit must not flash a disposed terminal or confirm missing packages.
                await approveFixtureInstaller();
                await expect(page.getByText(/Notebook support installation finished, but/).first()).toBeVisible({ timeout: 20_000 });
            }
            annotateBaselineNoise(testInfo, assertCleanWorkbenchErrors(errors, [app]));
            completed = true;
        } catch (error) {
            if (error instanceof NotebookHarnessPrerequisiteError) {
                skipped = true;
                test.skip(true, error.message);
                return;
            }
            throw error;
        } finally {
            await finalizeWorkbenchResources(testInfo, errors, [launcher], [], !completed && !skipped);
        }
    });

    test('Results dock keeps long lists, pinned previews and keyboard navigation usable at sidebar widths', async ({ page }, testInfo) => {
        test.setTimeout(150_000);
        let launcher: NotebookLauncher | undefined;
        let completed = false;
        let skipped = false;
        const errors = collectErrors(page);
        try {
            const preflight = preflightNotebook();
            const app = await launchNotebook({
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    writeWorkbenchWorkspaceSettings(workspace, { mode: 'workbench', theme: 'nukeide-dark' });
                    writeNotebook(
                        workspace,
                        'results.ipynb',
                        Array.from({ length: 14 }, (_, i) => ({
                            cellType: 'code' as const,
                            id: 'internal-id-' + i,
                            source: 'print(' + i + ')',
                            execution_count: i + 1,
                            outputs: [
                                { output_type: 'stream', name: 'stdout', text: 'Value ' + i },
                                ...(i === 0 ? [{ output_type: 'stream', name: 'stderr', text: 'Warning' }] : [])
                            ]
                        }))
                    );
                }
            });
            launcher = app;
            const file = path.join(app.workspace, 'results.ipynb');
            const bytes = fs.readFileSync(file);
            const notebook = await preparePage(page, app, 'results.ipynb');
            await runCommand(page, 'Toggle Notebook Results');
            const dock = page.locator('.nuke-notebook-results-widget');
            const list = dock.getByRole('group', { name: 'Notebook cell outputs' });
            const rows = list.getByRole('button');
            await expect(rows).toHaveCount(15, { timeout: 20000 });
            await expect(rows.first()).toContainText('Cell 1 · Output 1');
            await expect(rows.nth(1)).toContainText('Standard error');
            await expect(list).not.toContainText(/internal-id|application[/]|text[/]plain/);
            const sidebarIcon = page.locator('.lm-TabBar-tabIcon.codicon-nuke-notebook-results').first();
            await expect(sidebarIcon).toBeVisible();
            expect(await sidebarIcon.evaluate((el) => getComputedStyle(el, '::before').maskImage)).toContain('svg');
            await rows.first().focus();
            await page.keyboard.press('End');
            await expect(rows.last()).toBeFocused();
            await expect(rows.last()).toBeInViewport();
            const preview = dock.getByRole('article');
            await expect(preview).toContainText('Value 13');
            await expect(preview).toBeInViewport();
            await expect(preview.getByText('internal-id-13', { exact: true })).toBeHidden();
            await preview.getByText('Output details').click();
            await expect(preview.getByText('internal-id-13', { exact: true })).toBeVisible();
            await dock.getByRole('button', { name: 'Hide result list' }).click();
            await expect(list).toBeHidden();
            await dock.getByRole('button', { name: 'Show result list' }).click();
            await expect(rows.last()).toBeInViewport();
            await preview.getByRole('button', { name: 'Pin output' }).click();
            await expect(preview).toContainText('Value 13');
            const live = dock.getByRole('tab', { name: /Live output/ });
            await live.focus();
            await page.keyboard.press('ArrowRight');
            await expect(dock.getByRole('tab', { name: /Pinned/ })).toBeFocused();
            await expect(preview).toContainText('Frozen snapshot');
            await expect(preview).toContainText('Value 13');
            await page.keyboard.press('ArrowRight');
            await expect(dock.getByLabel('Baseline result')).toBeVisible();
            await page.keyboard.press('Home');
            await expect(live).toBeFocused();
            await expect(preview).toContainText('Value 13');
            expect(await dock.getByRole('tabpanel').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
            await captureEvidenceScreenshot(page, testInfo, 'results-sidebar');
            await preview.getByRole('button', { name: 'Go to source cell' }).click();
            await expect(notebook.locator('.theia-notebook-cell').last()).toHaveClass(/focused/);
            expect(fs.readFileSync(file).equals(bytes)).toBe(true);
            annotateBaselineNoise(testInfo, assertCleanWorkbenchErrors(errors, [app]));
            completed = true;
        } catch (error) {
            if (error instanceof NotebookHarnessPrerequisiteError) {
                skipped = true;
                test.skip(true, error.message);
                return;
            }
            throw error;
        } finally {
            await finalizeWorkbenchResources(testInfo, errors, [launcher], [], !completed && !skipped);
        }
    });

    test('3D drags stay in the viewer and Full view retains the scene above the notebook', async ({ page }, testInfo) => {
        test.setTimeout(150_000);
        let launcher: NotebookLauncher | undefined;
        let completed = false;
        let skipped = false;
        const errors = collectErrors(page);
        try {
            const preflight = preflightNotebook();
            const app = await launchNotebook({
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    writeWorkbenchWorkspaceSettings(workspace, { mode: 'workbench', theme: 'nukeide-light' });
                    writeNotebook(workspace, 'preview.ipynb', [
                        {
                            cellType: 'code',
                            id: 'model',
                            source: 'model',
                            execution_count: 1,
                            outputs: [
                                {
                                    output_type: 'display_data',
                                    metadata: {},
                                    data: {
                                        'text/plain': 'CadQuery · 1 part',
                                        'application/vnd.plotly.v1+json': {
                                            layout: { title: { text: 'CadQuery' }, scene: { aspectmode: 'data' } },
                                            data: [
                                                {
                                                    name: 'Part 1',
                                                    type: 'mesh3d',
                                                    color: '#3988c6',
                                                    x: [0, 2, 0, 0],
                                                    y: [0, 0, 1, 0],
                                                    z: [0, 0, 0, 1],
                                                    i: [0, 0, 0, 1],
                                                    j: [2, 1, 3, 2],
                                                    k: [1, 3, 2, 3]
                                                }
                                            ]
                                        }
                                    }
                                }
                            ]
                        }
                    ]);
                }
            });
            launcher = app;
            const root = await preparePage(page, app, 'preview.ipynb');
            const drag = async (surface: Locator) => {
                await surface.evaluate((el) => el.scrollIntoView({ block: 'center' }));
                await page.mouse.move(1, 1);
                const before = await surface.screenshot();
                const box = (await surface.boundingBox())!;
                const x = box.x + box.width / 2;
                const y = box.y + box.height / 2;
                await page.mouse.move(x, y);
                await page.mouse.down();
                try {
                    await page.mouse.move(x + 90, y + 40, { steps: 10 });
                    await expect(page.locator('.theia-notebook-drag-ghost-image')).toHaveCount(0, { timeout: 1000 });
                } finally {
                    await page.mouse.up();
                }
                await page.mouse.move(1, 1);
                await expect.poll(async () => (await surface.screenshot()).equals(before)).toBe(false);
            };
            const host = root.locator('.nuke-notebook-plotly-host');
            const activate = host.getByRole('button', { name: 'Interact in 3D' });
            await expect(activate).toBeVisible();
            const visualizer = host.getByRole('button', { name: 'View with Visualizer' });
            if (await visualizer.isVisible()) {
                await visualizer.click();
                const mesh = root.locator('.nuke-notebook-mesh-view');
                await expect(mesh.locator('canvas')).toBeVisible();
                await drag(mesh.locator('.nuke-notebook-mesh-host'));
                await mesh.getByRole('button', { name: 'Return to poster' }).click();
            }
            await activate.click();
            const plot = host.locator('.nuke-notebook-plotly-plot');
            await expect(plot).toHaveAttribute('data-plotly-status', 'ready', { timeout: 60000 });
            await drag(plot);
            const canvas = await plot.locator('canvas').first().elementHandle();
            const full = host.getByRole('button', { name: 'Full view', exact: true });
            const inline = (await plot.boundingBox())!.height;
            await full.click();
            const dialog = page.getByRole('dialog', { name: /full view/ });
            const checkFull = async () => {
                await expect(dialog).toBeVisible();
                await expect
                    .poll(() =>
                        dialog.evaluate((el) => {
                            const top = document.elementFromPoint(100, 100);
                            const view = el.querySelector('.nuke-notebook-plotly-plot')!.getBoundingClientRect();
                            const svg = el.querySelector('.main-svg')!.getBoundingClientRect();
                            return (
                                top &&
                                el.contains(top) &&
                                view.height >= innerHeight * 0.65 &&
                                Math.abs(view.height - svg.height) < 2 &&
                                Math.abs(view.width - svg.width) < 2
                            );
                        })
                    )
                    .toBe(true);
                expect(await canvas.evaluate((el) => el.isConnected)).toBe(true);
            };
            await checkFull();
            await captureEvidenceScreenshot(page, testInfo, 'workbench-plotly-full-view');
            await page.setViewportSize({ width: 940, height: 660 });
            await checkFull();
            await page.keyboard.press('Escape');
            await expect(dialog).toHaveCount(0);
            await expect(full).toBeFocused();
            await expect.poll(async () => (await plot.boundingBox())!.height).toBe(inline);
            expect(await canvas.evaluate((el) => el.isConnected)).toBe(true);
            await full.click();
            await host.getByRole('button', { name: 'Return to poster' }).click();
            await expect(activate).toBeVisible();
            await expect(dialog).toHaveCount(0);
            await activate.click();
            await expect(plot).toHaveAttribute('data-plotly-status', 'ready');
            await full.click();
            await dialog.getByRole('button', { name: 'Show in Results' }).click();
            await expect(dialog).toHaveCount(0);
            const dock = page.locator('.nuke-notebook-results-widget');
            await expect(dock).toBeVisible();
            await expect(dock.locator('.nuke-notebook-output-item')).toContainText('3D figure · 1 part');
            await host.getByRole('button', { name: 'Return to poster' }).click();
            await page.setViewportSize({ width: 680, height: 660 });
            const actions = root.getByRole('button', { name: 'Cell actions', exact: true });
            await actions.click({ timeout: 10000 });
            const menu = root.locator('.nuke-notebook-workbench-cell-menu-popup');
            await expect(menu).toBeVisible();
            const bounds = await menu.evaluate((el) => {
                const editor = el.closest('.theia-notebook-main-container')!.getBoundingClientRect();
                const popup = el.getBoundingClientRect();
                return {
                    left: popup.left - editor.left,
                    right: editor.right - popup.right,
                    top: popup.top - editor.top,
                    bottom: editor.bottom - popup.bottom,
                    hit: el.contains(document.elementFromPoint(popup.right - 10, popup.top + 15))
                };
            });
            expect(Math.min(bounds.left, bounds.right, bounds.top, bounds.bottom)).toBeGreaterThanOrEqual(7);
            expect(bounds.hit).toBe(true);
            await captureEvidenceScreenshot(page, testInfo, 'workbench-cell-menu-results');
            await page.keyboard.press('End');
            await expect(menu.locator('[role^=menuitem]').last()).toBeFocused();
            await expect(menu.locator('[role^=menuitem]').last()).toBeInViewport();
            await page.keyboard.press('Escape');
            await expect(actions).toBeFocused();
            annotateBaselineNoise(testInfo, assertCleanWorkbenchErrors(errors, [app]));
            completed = true;
        } catch (error) {
            if (error instanceof NotebookHarnessPrerequisiteError) {
                skipped = true;
                test.skip(true, error.message);
                return;
            }
            throw error;
        } finally {
            await finalizeWorkbenchResources(testInfo, errors, [launcher], [], !completed && !skipped);
        }
    });

    test('Markdown formatting previews source edits, native scrolling and cell actions keep their geometry', async ({ page }, testInfo) => {
        test.setTimeout(150_000);
        let launcher: NotebookLauncher | undefined;
        let completed = false;
        let skipped = false;
        const errors = collectErrors(page);
        try {
            const preflight = preflightNotebook();
            const app = await launchNotebook({
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    writeWorkbenchWorkspaceSettings(workspace, { mode: 'workbench', theme: 'nukeide-light' });
                    writeWorkbenchSixCellNotebook(workspace);
                }
            });
            launcher = app;
            const root = await preparePage(page, app, 'transmission.ipynb');
            await expect(root.locator('.nuke-notebook-native-scroll')).toBeVisible();
            await expect(root.locator('.ps__thumb-y')).toHaveCount(0);
            const card = root.locator('.nuke-notebook-workbench-code-card').first();
            await expect(card.locator('.monaco-editor')).toBeVisible();
            const height = () => card.evaluate((el) => el.getBoundingClientRect().height);
            const before = await height();
            await card.hover();
            await expect(card.getByRole('button', { name: 'Cell actions', exact: true })).toBeVisible();
            expect(await height()).toBe(before);
            await card.locator('.theia-notebook-cell-editor-container').click();
            expect(await height()).toBe(before);
            const more = root.locator('.theia-notebook-cell-toolbar').getByRole('button', { name: 'More', exact: true });
            await more.click();
            const menu = page.locator('.nuke-notebook-workbench-cell-menu-popup:visible');
            await expect(menu).toBeVisible();
            await expect(menu.getByRole('menuitem', { name: 'More', exact: true })).toHaveCount(0);
            await page.keyboard.press('Escape');

            const cell = root.locator('.theia-notebook-cell-markdown').nth(1);
            await cell.locator('h2').dblclick();
            const panel = cell.locator('.nuke-md-edit');
            await expect(panel.locator('.nuke-md-preview h2')).toHaveText('Load the model');
            await expect(panel.locator('button[title]')).toHaveCount(0);
            const bold = panel.getByRole('button', { name: 'Bold', exact: true });
            await bold.hover();
            await expect(page.getByRole('tooltip', { name: 'Bold' })).toBeVisible();
            await panel.locator('.monaco-editor').click();
            await page.keyboard.press('ControlOrMeta+a');
            await page.keyboard.press('Backspace');
            await panel.getByRole('button', { name: 'Markdown preview' }).click();
            await expect(panel.locator('.nuke-md-preview')).toHaveCount(0);
            const sourceInsets = () =>
                panel.evaluate((el) => {
                    const panes = el.querySelector('.nuke-md-panes')!.getBoundingClientRect();
                    // Measure the caret viewport. Monaco's outer box also includes theme padding.
                    const editor = el.querySelector('.monaco-editor .overflow-guard')!.getBoundingClientRect();
                    const top = editor.top - panes.top;
                    const bottom = panes.bottom - editor.bottom;
                    return top >= 7 && Math.abs(bottom - top) <= 1 && editor.width >= panes.width - 26 && editor.right <= panes.right - 7;
                });
            await expect.poll(sourceInsets).toBe(true);
            await panel.locator('.monaco-editor').click();
            await page.keyboard.type('Study data');
            await expect.poll(sourceInsets).toBe(true);
            await panel.getByRole('button', { name: 'Markdown preview' }).click();
            await panel.locator('.monaco-editor').click();
            await page.keyboard.press('ControlOrMeta+a');
            await bold.click();
            await expect(panel.locator('.nuke-md-preview strong')).toHaveText('Study data');
            await captureEvidenceScreenshot(page, testInfo, 'workbench-markdown-side-by-side');
            await page.keyboard.press('ControlOrMeta+z');
            await expect(panel.locator('.nuke-md-preview strong')).toHaveCount(0);
            await expect(panel.locator('.nuke-md-preview')).toHaveText('Study data');
            await page.keyboard.press('ControlOrMeta+a');
            await page.keyboard.insertText('E=mc^2');
            await page.keyboard.press('ControlOrMeta+a');
            await panel.getByRole('button', { name: 'Equation', exact: true }).click();
            await expect(panel.locator('.nuke-md-preview math annotation')).toHaveText('E=mc^2');
            const mathSource = [
                'Energy $E=mc^2$',
                '',
                '$$',
                '\\frac{I}{I_0} = e^{-\\mu x}',
                '$$',
                '',
                'Code: `$a_b$`',
                '',
                'Invalid: $\\unknownMacro$'
            ].join('\n');
            await page.keyboard.press('ControlOrMeta+a');
            await page.keyboard.insertText(mathSource);
            await expect(panel.locator('.nuke-md-preview math')).toHaveCount(2);
            await expect(panel.locator('.nuke-md-preview .katex-display mfrac')).toHaveCount(1);
            await expect(panel.locator('.nuke-md-preview code')).toHaveText('$a_b$');
            await expect(panel.locator('.nuke-md-preview')).toContainText('$\\unknownMacro$');
            await captureEvidenceScreenshot(page, testInfo, 'workbench-equations');
            await panel.getByRole('button', { name: 'Markdown preview' }).click();
            await expect(panel.locator('.nuke-md-preview')).toHaveCount(0);
            await expect.poll(sourceInsets).toBe(true);
            await panel.getByRole('button', { name: 'Markdown preview' }).click();
            await page.setViewportSize({ width: 520, height: 800 });
            await expect
                .poll(() =>
                    panel.evaluate((el) => {
                        const a = el.querySelector('.theia-notebook-cell-editor')!.getBoundingClientRect();
                        const b = el.querySelector('.nuke-md-preview')!.getBoundingClientRect();
                        return b.top >= a.bottom - 1 && el.scrollWidth <= el.clientWidth + 1;
                    })
                )
                .toBe(true);
            await panel.getByRole('button', { name: 'Done', exact: true }).click();
            const reading = cell.locator('.theia-notebook-markdown-content');
            await expect(reading.locator('math')).toHaveCount(2);
            await expect(reading.locator('math mfrac')).toHaveCount(1);
            await expect(reading.locator('code')).toHaveText('$a_b$');
            await page.keyboard.press('ControlOrMeta+s');
            await expect
                .poll(() => {
                    const { source } = JSON.parse(fs.readFileSync(path.join(app.workspace, 'transmission.ipynb'), 'utf8')).cells[1];
                    return Array.isArray(source) ? source.join('') : source;
                })
                .toBe(mathSource);
            annotateBaselineNoise(testInfo, assertCleanWorkbenchErrors(errors, [app]));
            completed = true;
        } catch (error) {
            if (error instanceof NotebookHarnessPrerequisiteError) {
                skipped = true;
                test.skip(true, error.message);
                return;
            }
            throw error;
        } finally {
            await finalizeWorkbenchResources(testInfo, errors, [launcher], [], !completed && !skipped);
        }
    });

    test('panes resize with keyboard, collapse independently, and use dismissible sheets at narrow widths', async ({ page }, testInfo) => {
        test.setTimeout(300_000);
        let launcher: NotebookLauncher | undefined;
        let completed = false;
        let skipped = false;
        const pageErrors = collectErrors(page);
        try {
            const preflight = preflightNotebook();
            const app = await launchNotebook({
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    writeWorkbenchWorkspaceSettings(workspace, { mode: 'workbench', theme: 'nukeide-dark' });
                    writeWorkbenchSixCellNotebook(workspace);
                }
            });
            launcher = app;
            const container = await preparePage(page, app, 'transmission.ipynb');
            await expect(container.locator('.theia-notebook-cell')).toHaveCount(6, { timeout: 60_000 });
            await page.waitForTimeout(700);

            const outline = container.locator('.nuke-notebook-workbench-outline-pane');
            const inspector = container.locator('.nuke-notebook-workbench-inspector-pane');
            await expect(outline).toBeVisible();
            await expect(inspector).toBeVisible();
            const initialOutline = await outline.boundingBox();
            const outlineSeparator = container.locator('[role="separator"][data-nuke-workbench-separator="outline"]');
            await expect(outlineSeparator).toBeVisible();
            const separatorGeometry = await outlineSeparator.evaluate((element) => {
                const rect = element.getBoundingClientRect();
                return { width: rect.width, visibleRuleWidth: getComputedStyle(element, '::after').width };
            });
            expect(separatorGeometry.width).toBeGreaterThanOrEqual(24);
            expect(separatorGeometry.visibleRuleWidth).toBe('1px');
            await outlineSeparator.focus();
            await page.keyboard.press('ArrowRight');
            await page.keyboard.press('ArrowRight');
            const grownOutline = await outline.boundingBox();
            expect(grownOutline!.width, 'keyboard separator should widen the outline').toBeGreaterThan(initialOutline!.width + 10);
            await outlineSeparator.dblclick();
            const resetOutline = await outline.boundingBox();
            expect(Math.abs(resetOutline!.width - 208)).toBeLessThanOrEqual(3);

            const toolbar = workbenchToolbarIn(container).first();
            const outlineToggle = toolbar.locator('[data-nuke-workbench-key="nuke:outline"]');
            const inspectToggle = toolbar.locator('[data-nuke-workbench-key="nuke:inspect"]');
            await expect(outlineToggle).toHaveAttribute('aria-expanded', 'true');
            await outlineToggle.click();
            await expect(outline).toHaveCount(0);
            await expect(outlineToggle).toHaveAttribute('aria-expanded', 'false');
            const viewportAfterClose = await workspaceDocumentBox(container, '.theia-notebook-viewport');
            expect(viewportAfterClose!.width).toBeGreaterThan(initialOutline!.width + 400);
            await outlineToggle.click();
            await expect(outline).toBeVisible();
            await inspectToggle.click();
            await expect(inspector).toHaveCount(0);
            await inspectToggle.click();
            await expect(inspector).toBeVisible();
            await captureEvidenceScreenshot(page, testInfo, 'workbench-design-dark-panes');

            // Plain Enter activates an in-cell toolbar button; modified Enter
            // shortcuts such as Shift+Enter still reach the notebook and advance
            // the selected cell instead of opening the button's menu.
            const markdownCell = container.locator('.theia-notebook-cell').nth(1);
            await markdownCell.click();
            const markdownToolbar = container.locator('.nuke-notebook-workbench-cell-toolbar:visible').first();
            await expect(markdownToolbar).toBeVisible({ timeout: 15_000 });
            const cellMenuTrigger = markdownToolbar.getByRole('button', { name: 'Cell', exact: true });
            await cellMenuTrigger.focus();
            await page.keyboard.press('Enter');
            const cellMenu = page.locator('.nuke-notebook-workbench-cell-menu-popup:visible');
            await expect(cellMenu).toBeVisible();
            await page.keyboard.press('Escape');
            await expect(cellMenu).toBeHidden({ timeout: 10_000 });
            await cellMenuTrigger.focus();
            await page.keyboard.press('Shift+Enter');
            await expect(cellMenu).toBeHidden({ timeout: 5_000 });
            await expect
                .poll(
                    async () =>
                        await container.evaluate((root) =>
                            Array.from(root.querySelectorAll('.theia-notebook-cell')).findIndex((cell) =>
                                cell.classList.contains('focused')
                            )
                        ),
                    { timeout: 10_000 }
                )
                .toBe(2);

            // Narrow widths use full-width notebook plus dismissible sheets with focus return.
            await page.setViewportSize({ width: 720, height: 950 });
            await page.waitForTimeout(700);
            expect(await container.getAttribute('data-nuke-workbench-mode')).toBe('narrow');
            await expect(container.locator('.nuke-notebook-workbench-outline-pane')).toHaveCount(0);
            await expect(container.locator('.nuke-notebook-workbench-inspector-pane')).toHaveCount(0);
            const narrowViewport = await workspaceDocumentBox(container, '.theia-notebook-viewport');
            const narrowContainer = await workspaceDocumentBox(container, '.theia-notebook-main-container');
            expect(Math.abs(narrowViewport!.width - narrowContainer!.width)).toBeLessThanOrEqual(2);
            const outlineHost = await clickToolbarAction(page, container, 'outline');
            const sheet = container.locator('.nuke-notebook-workbench-outline-pane');
            await expect(sheet).toBeVisible();
            await expect(sheet).toHaveClass(/nuke-notebook-workbench-pane-sheet/);
            await captureEvidenceScreenshot(page, testInfo, 'workbench-design-narrow-sheet');
            await page.keyboard.press('Escape');
            await expect(sheet).toHaveCount(0);
            await expect
                .poll(() => toolbarFocusDescriptor(page), { timeout: 5_000 })
                .toMatch(outlineHost === 'direct' ? /nuke:outline/i : /more|actions/i);
            const inspectHost = await clickToolbarAction(page, container, 'inspect');
            const inspectorSheet = container.locator('.nuke-notebook-workbench-inspector-pane');
            await expect(inspectorSheet).toBeVisible();
            await inspectorSheet.getByRole('button', { name: /close inspector/i }).click();
            await expect(inspectorSheet).toHaveCount(0);
            await expect
                .poll(() => toolbarFocusDescriptor(page), { timeout: 5_000 })
                .toMatch(inspectHost === 'direct' ? /nuke:inspect/i : /more|actions/i);

            await page.setViewportSize({ width: 360, height: 800 });
            await page.waitForTimeout(600);
            expect(await container.getAttribute('data-nuke-workbench-mode')).toBe('compact');
            // Compact code cards keep code width by collapsing the contextual
            // group into the persistent Cell actions trigger in the rail.
            const narrowCodeCard = container.locator('.nuke-notebook-workbench-code-card').first();
            await narrowCodeCard.locator('.theia-notebook-cell-editor-container').click();
            await expect(container.locator('.nuke-notebook-workbench-cell-toolbar:visible')).toHaveCount(0);
            const persistentTrigger = narrowCodeCard.locator('.nuke-notebook-workbench-cell-actions-trigger');
            await expect(persistentTrigger).toBeVisible();
            await persistentTrigger.click();
            const narrowMenu = page.locator('.nuke-notebook-workbench-cell-menu-popup:visible');
            await expect(narrowMenu).toBeVisible();
            await expect(narrowMenu.getByRole('menuitem', { name: 'Duplicate Cell', exact: true })).toBeVisible();
            await expect(narrowMenu.getByRole('menuitem', { name: 'Insert Code Below' })).toBeVisible();
            await page.keyboard.press('Escape');
            await expect(narrowMenu).toBeHidden({ timeout: 10_000 });
            await expect
                .poll(() => page.evaluate(() => document.activeElement?.className ?? ''))
                .toContain('nuke-notebook-workbench-cell-actions-trigger');
            await clickToolbarAction(page, container, 'outline');
            const fullPanel = container.locator('.nuke-notebook-workbench-outline-pane');
            await expect(fullPanel).toBeVisible();
            await expect(fullPanel).toHaveClass(/nuke-notebook-workbench-pane-full/);
            const panelBox = await fullPanel.boundingBox();
            const containerBox = await container.boundingBox();
            expect(Math.abs(panelBox!.width - containerBox!.width)).toBeLessThanOrEqual(2);
            await captureEvidenceScreenshot(page, testInfo, 'workbench-design-compact-panel');

            // Restoring width brings both panes back; an IDE split gives each
            // narrow editor its own independent workspace and selection.
            await page.setViewportSize({ width: 1370, height: 950 });
            await page.waitForTimeout(700);
            expect(await container.getAttribute('data-nuke-workbench-mode')).toBe('wide');
            await expect(outline).toBeVisible();
            await expect(inspector).toBeVisible();
            await runCommand(page, 'Split Editor Right');
            await expect(page.locator('.theia-notebook-main-container')).toHaveCount(2, { timeout: 15_000 });
            await page.waitForTimeout(800);
            const splitState = await page.evaluate(() =>
                Array.from(document.querySelectorAll('.theia-notebook-main-container')).map((element) => {
                    const root = element as HTMLElement;
                    const rect = root.getBoundingClientRect();
                    return {
                        width: Math.round(rect.width),
                        mode: root.getAttribute('data-nuke-workbench-mode'),
                        toolbars: root.querySelectorAll('.nuke-notebook-workbench-toolbar').length,
                        cells: root.querySelectorAll('.theia-notebook-cell').length,
                        panes: root.querySelectorAll('.nuke-notebook-workbench-pane').length
                    };
                })
            );
            expect(splitState).toHaveLength(2);
            for (const pane of splitState) {
                expect(pane.width).toBeLessThan(800);
                expect(pane.mode).toBe('narrow');
                expect(pane.toolbars).toBe(1);
                expect(pane.cells).toBe(6);
                expect(pane.panes).toBe(0);
            }
            const splitContainers = page.locator('.theia-notebook-main-container');
            await clickToolbarAction(page, splitContainers.nth(0), 'outline');
            const leftOutlineSheet = splitContainers.nth(0).locator('.nuke-notebook-workbench-outline-pane');
            await expect(leftOutlineSheet).toBeVisible({ timeout: 10_000 });
            await expect(leftOutlineSheet).toHaveClass(/nuke-notebook-workbench-pane-sheet/);
            await splitContainers.nth(1).locator('.nuke-notebook-workbench-toolbar button').first().focus();
            await page.keyboard.press('Escape');
            await expect(leftOutlineSheet).toBeVisible();
            const splitFocusContainer = await page.evaluate(() => {
                const active = document.activeElement as HTMLElement | null;
                const containers = Array.from(document.querySelectorAll('.theia-notebook-main-container'));
                return containers.findIndex((candidate) => !!active && candidate.contains(active));
            });
            expect(splitFocusContainer).toBe(1);
            await leftOutlineSheet.getByRole('button', { name: /close outline/i }).click();
            await expect(leftOutlineSheet).toHaveCount(0);

            await splitContainers.nth(1).locator('.theia-notebook-cell').nth(4).click();
            await page.waitForTimeout(300);
            const selectionIndices = await page.evaluate(() =>
                Array.from(document.querySelectorAll('.theia-notebook-main-container')).map((element) =>
                    Array.from(element.querySelectorAll('.theia-notebook-cell')).findIndex((cell) => cell.classList.contains('focused'))
                )
            );
            expect(selectionIndices).toEqual([2, 4]);
            await captureEvidenceScreenshot(page, testInfo, 'workbench-design-split');

            const clean = assertCleanWorkbenchErrors(pageErrors, [app]);
            annotateBaselineNoise(testInfo, clean);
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
            await finalizeWorkbenchResources(testInfo, pageErrors, [launcher], [], failed);
        }
    });

    test('keeps long-notebook source and output cards aligned at the start, middle, end, and after resizing', async ({
        page
    }, testInfo) => {
        test.setTimeout(300_000);
        let launcher: NotebookLauncher | undefined;
        let completed = false;
        let skipped = false;
        const pageErrors = collectErrors(page);
        try {
            const preflight = preflightNotebook();
            const app = await launchNotebook({
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    writeWorkbenchWorkspaceSettings(workspace, { mode: 'workbench', theme: 'nukeide-light' });
                    writeWorkbenchLongNotebook(workspace, 'long-study.ipynb', 12);
                }
            });
            launcher = app;
            const container = await preparePage(page, app, 'long-study.ipynb');
            const codeCells = container.locator('.nuke-notebook-workbench-code-card');
            expect(await codeCells.count()).toBeGreaterThanOrEqual(12);
            await expect(container.locator('.theia-notebook-cell').first()).toBeVisible({ timeout: 60_000 });
            await page.waitForTimeout(700);

            const alignment = async (): Promise<Array<{ index: number; sourceToOutput: number; withinCard: boolean; cardWidth: number }>> =>
                container.evaluate((root) => {
                    const cards = Array.from(root.querySelectorAll('.nuke-notebook-workbench-code-card') as NodeListOf<HTMLElement>);
                    return cards.map((card, index) => {
                        const cardRect = card.getBoundingClientRect();
                        const editor = card.querySelector('.theia-notebook-cell-editor-container') as HTMLElement | null;
                        const output = card.querySelector('.nuke-notebook-workbench-cell-outputs') as HTMLElement | null;
                        if (!editor || !output) {
                            return { index, sourceToOutput: Number.NaN, withinCard: false, cardWidth: cardRect.width };
                        }
                        const editorRect = editor.getBoundingClientRect();
                        const outputRect = output.getBoundingClientRect();
                        return {
                            index,
                            sourceToOutput: Math.round((outputRect.top - editorRect.bottom) * 10) / 10,
                            withinCard:
                                outputRect.left >= cardRect.left - 1 &&
                                outputRect.right <= cardRect.right + 1 &&
                                outputRect.top >= editorRect.bottom - 1 &&
                                outputRect.bottom <= cardRect.bottom + 1,
                            cardWidth: Math.round(cardRect.width * 10) / 10
                        };
                    });
                });
            const initial = await alignment();
            for (const entry of initial) {
                expect(entry.withinCard, `output should stay inside its card (index ${entry.index})`).toBe(true);
                expect(entry.sourceToOutput, `source/output gap should be stable (index ${entry.index})`).toBeGreaterThanOrEqual(0);
                expect(entry.sourceToOutput).toBeLessThanOrEqual(2);
            }
            const gaps = initial.map((entry) => entry.sourceToOutput);
            expect(Math.max(...gaps) - Math.min(...gaps), 'no cumulative source/output drift across the notebook').toBeLessThanOrEqual(1.5);

            await container.locator('.theia-notebook-scroll-container').evaluate((element) => {
                element.scrollTop = 100000;
            });
            await page.waitForTimeout(500);
            await expect(container).toContainText('image-marker-12');
            const bottom = await alignment();
            for (const entry of bottom.slice(-3)) {
                expect(entry.withinCard, `tail output should stay inside its card (index ${entry.index})`).toBe(true);
            }
            await captureEvidenceScreenshot(page, testInfo, 'workbench-design-long-notebook-end');

            // After resizing both panes, horizontal card alignment stays identical and outputs remain inside cards.
            await container.locator('.theia-notebook-scroll-container').evaluate((element) => {
                element.scrollTop = 0;
            });
            const outlineSeparator = container.locator('[role="separator"][data-nuke-workbench-separator="outline"]');
            await outlineSeparator.focus();
            await page.keyboard.press('ArrowRight');
            await page.keyboard.press('ArrowRight');
            const inspectorSeparator = container.locator('[role="separator"][data-nuke-workbench-separator="inspector"]');
            if (await inspectorSeparator.isVisible().catch(() => false)) {
                await inspectorSeparator.focus();
                await page.keyboard.press('ArrowLeft');
            }
            await page.waitForTimeout(400);
            const resized = await alignment();
            const widths = new Set(resized.map((entry) => entry.cardWidth));
            expect(widths.size, 'all code cards should keep one shared width after resize').toBe(1);
            for (const entry of resized.slice(0, 6)) {
                expect(entry.withinCard, `resized output should stay inside its card (index ${entry.index})`).toBe(true);
            }
            await recordWorkbenchEvidence(testInfo, 'workbench-design-long-alignment', {
                initial: initial.slice(0, 8),
                bottom: bottom.slice(-4),
                resized: resized.slice(0, 6)
            });
            const clean = assertCleanWorkbenchErrors(pageErrors, [app]);
            annotateBaselineNoise(testInfo, clean);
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
            await finalizeWorkbenchResources(testInfo, pageErrors, [launcher], [], failed);
        }
    });

    test('shows reviewed notebook inputs only when provenance is declared and keeps plain notebooks clean', async ({ page }, testInfo) => {
        test.setTimeout(300_000);
        let launcher: NotebookLauncher | undefined;
        let completed = false;
        let skipped = false;
        const pageErrors = collectErrors(page);
        try {
            const preflight = preflightNotebook();
            const app = await launchNotebook({
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    writeWorkbenchWorkspaceSettings(workspace, { mode: 'workbench', theme: 'nukeide-light' });
                    writeWorkbenchProvenanceNotebook(workspace);
                }
            });
            launcher = app;
            const notebookPath = path.join(app.workspace, 'input-review.ipynb');
            const originalBytes = fs.readFileSync(notebookPath);
            const container = await preparePage(page, app, 'input-review.ipynb');
            await expect(container.locator('.theia-notebook-cell')).toHaveCount(3, { timeout: 60_000 });
            const outline = container.locator('.nuke-notebook-workbench-outline-pane');
            const inspector = container.locator('.nuke-notebook-workbench-inspector-pane');
            await expect(outline).toBeVisible({ timeout: 20_000 });
            await expect(inspector).toBeVisible({ timeout: 20_000 });
            const inputs = outline.locator('.nuke-notebook-workbench-outline-inputs');
            await expect(inputs).toBeVisible();
            await expect(inputs.getByRole('heading', { name: 'Notebook inputs' })).toBeVisible();
            await expect(inputs).toContainText('statepoint.h5');
            await expect(inputs).toContainText('run/statepoint.h5');
            await expect(inputs).toContainText('OpenMC');
            await expect(inputs).toContainText('openmc-statepoint');
            await expect(inputs.getByRole('button', { name: 'Copy relative path run/statepoint.h5' })).toBeVisible();
            await expect(inputs.locator('button[title]')).toHaveCount(0);
            // Navigation/filter remains view-only for the declared-input notebook.
            const outlineFilterButton = outline.getByRole('button', { name: /filter/i }).first();
            if (await outlineFilterButton.isVisible().catch(() => false)) {
                await outlineFilterButton.click();
            }
            const filterInput = outline.getByLabel(/filter notebook outline/i).first();
            await filterInput.fill('OpenMC');
            await expect(outline).toContainText(/1 match/i);
            await filterInput.press('Escape');
            await expect(filterInput).toHaveValue('');
            await expect(inputs).toBeVisible();
            const openVisualizer = inputs.getByRole('button', { name: 'Open in Visualizer: run/statepoint.h5' });
            await expect(openVisualizer).toBeVisible();
            // Missing workspace artifacts fail closed without launching Visualizer or changing bytes.
            await openVisualizer.click();
            await expect(inputs.locator('.nuke-notebook-workbench-outline-input-feedback')).toContainText(
                /does not exist in the workspace/i,
                { timeout: 10_000 }
            );
            await captureEvidenceScreenshot(page, testInfo, 'workbench-design-declared-inputs');
            await page.waitForTimeout(400);
            expect(fs.readFileSync(notebookPath)).toEqual(originalBytes);
            await recordWorkbenchEvidence(testInfo, 'workbench-design-declared-inputs', {
                filename: 'statepoint.h5',
                relativePath: 'run/statepoint.h5',
                origin: 'OpenMC',
                bytesUnchanged: true
            });
            const clean = assertCleanWorkbenchErrors(pageErrors, [app]);
            annotateBaselineNoise(testInfo, clean);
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
            await finalizeWorkbenchResources(testInfo, pageErrors, [launcher], [], failed);
        }
    });

    test('declared parameters validate drafts, preview and apply only the literal with one undoable source edit', async ({
        page
    }, testInfo) => {
        test.setTimeout(300_000);
        let launcher: NotebookLauncher | undefined;
        let completed = false;
        let skipped = false;
        const pageErrors = collectErrors(page);
        try {
            const preflight = preflightNotebook();
            const app = await launchNotebook({
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    writeWorkbenchWorkspaceSettings(workspace, { mode: 'workbench', theme: 'nukeide-light' });
                    writeWorkbenchParameterizedNotebook(workspace);
                    writeWorkbenchFloatParameterizedNotebook(workspace);
                    writeWorkbenchBoundaryParameterizedNotebook(workspace);
                }
            });
            launcher = app;
            const notebookPath = path.join(app.workspace, 'parameterized-shielding.ipynb');
            const originalBytes = fs.readFileSync(notebookPath);
            const container = await preparePage(page, app, 'parameterized-shielding.ipynb');
            await expect(container.locator('.theia-notebook-cell')).toHaveCount(5, { timeout: 60_000 });
            const inspector = container.locator('.nuke-notebook-workbench-inspector-pane');
            await expect(inspector).toBeVisible({ timeout: 20_000 });
            const section = inspector.locator('.nuke-notebook-workbench-parameter-section');
            await expect(section).toBeVisible({ timeout: 20_000 });
            await expect(section).toContainText('PARAMETERS');
            await expect(section).toContainText('Max thickness');
            await expect(section).toContainText('Cell 3 · max_thickness');
            const numberInput = section.getByRole('spinbutton', { name: 'Max thickness (cm)' });
            const slider = section.getByRole('slider', { name: 'Max thickness slider (cm)' });
            const apply = section.getByRole('button', { name: 'Apply Max thickness' });
            const reset = section.getByRole('button', { name: 'Reset Max thickness' });
            await expect(numberInput).toHaveValue('20');
            await expect(slider).toHaveValue('20');
            await expect(section).toContainText('Min 5 cm');
            await expect(section).toContainText('Step 1 cm');
            await expect(section).toContainText('Max 50 cm');
            await expect(section.locator('button[title]')).toHaveCount(0);

            // Intermediate invalid drafts stay visible with an honest error.
            await numberInput.fill('');
            await expect(section.getByRole('alert')).toHaveText('Enter a number.');
            await expect(apply).toHaveAttribute('aria-disabled', 'true');
            await numberInput.fill('42.');
            await expect(numberInput).toHaveValue('42.');
            await numberInput.fill('2');
            await expect(section.getByRole('alert')).toContainText('between 5 and 50 cm');
            await expect(apply).toHaveAttribute('aria-disabled', 'true');

            // Integer assignments reject fractional drafts in the field, slider and Apply.
            await numberInput.fill('20.5');
            await expect(section.getByRole('alert')).toHaveText('Enter a whole number for this integer parameter.');
            await expect(apply).toHaveAttribute('aria-disabled', 'true');
            await expect(slider).toHaveValue('20');
            await expect(section.locator('.nuke-notebook-workbench-parameter-preview')).toHaveCount(0);
            await numberInput.fill('24.999999999999999');
            await expect(section.getByRole('alert')).toHaveText('Enter a whole number for this integer parameter.');
            await expect(apply).toHaveAttribute('aria-disabled', 'true');
            await expect(slider).toHaveValue('20');

            // Valid draft shows the exact one-line before/after and named scope.
            await numberInput.fill('25');
            const preview = section.locator('.nuke-notebook-workbench-parameter-preview');
            await expect(preview).toContainText('max_thickness = 20 → max_thickness = 25 cm');
            await expect(preview).toContainText('Cell 3');
            await expect(preview).toContainText('gamma-shielding-parameterized v1');
            await expect(apply).not.toHaveAttribute('aria-disabled', 'true');

            // Arrow stepping, Home/End and Escape reset drafts only.
            await numberInput.focus();
            await numberInput.press('ArrowUp');
            await expect(numberInput).toHaveValue('26');
            await numberInput.press('Home');
            await expect(numberInput).toHaveValue('5');
            await numberInput.press('End');
            await expect(numberInput).toHaveValue('50');
            await numberInput.press('Escape');
            await expect(numberInput).toHaveValue('20');
            await expect(preview).toHaveCount(0);

            // Slider/drag stepping changes only the draft; source stays untouched.
            const sourceCard = container.locator('.nuke-notebook-workbench-code-card').first();
            await expect(sourceCard).toContainText('max_thickness = 20');
            await slider.focus();
            await slider.press('ArrowRight');
            await expect(numberInput).toHaveValue('21');
            await expect(preview).toContainText('max_thickness = 20 → max_thickness = 21 cm');
            await expect(sourceCard).toContainText('max_thickness = 20');
            await expect(reset).not.toHaveAttribute('aria-disabled', 'true');
            await reset.click();
            await expect(numberInput).toHaveValue('20');
            await expect(preview).toHaveCount(0);

            // Apply edits only the literal and keeps comments/formatting/metadata.
            await numberInput.fill('25');
            await apply.click();
            const feedback = section.locator('.nuke-notebook-workbench-inspector-feedback');
            await expect(feedback).toContainText('Applied max_thickness = 25 cm.');
            await expect(feedback).toContainText(/Existing results may be stale/);
            await expect(sourceCard).toContainText('max_thickness = 25');
            await expect(sourceCard).toContainText('# Maximum shield thickness');
            await expect(sourceCard).toContainText('# cm');
            await expect(numberInput).toHaveValue('25');
            await expect(slider).toHaveValue('25');
            await expect(preview).toHaveCount(0);
            await captureEvidenceScreenshot(page, testInfo, 'workbench-design-declared-parameters');
            expect(fs.readFileSync(notebookPath)).toEqual(originalBytes);

            // One Undo restores the original source.
            await runCommand(page, 'Undo');
            await expect(sourceCard).toContainText('max_thickness = 20', { timeout: 10_000 });
            await expect(numberInput).toHaveValue('20');
            await expect(sourceCard).toContainText('# Maximum shield thickness');
            await expect(sourceCard).toContainText('# cm');

            // Float parameter step grid: 20.5 is off-grid, so field/slider/Apply agree.
            await openFileByQuickFindOrQuickOpen(page, 'float-parameterized.ipynb');
            const floatContainer = visibleNotebookContainer(page);
            await expect(floatContainer.locator('.theia-notebook-cell')).toHaveCount(2, { timeout: 60_000 });
            const floatInspector = floatContainer.locator('.nuke-notebook-workbench-inspector-pane');
            await expect(floatInspector).toBeVisible({ timeout: 20_000 });
            const floatSection = floatInspector.locator('.nuke-notebook-workbench-parameter-section');
            await expect(floatSection).toBeVisible({ timeout: 20_000 });
            const floatInput = floatSection.getByRole('spinbutton', { name: 'Gain (x)' });
            const floatSlider = floatSection.getByRole('slider', { name: 'Gain slider (x)' });
            const floatApply = floatSection.getByRole('button', { name: 'Apply Gain' });
            await expect(floatInput).toHaveValue('1.0');
            await expect(floatSlider).toHaveValue('1');
            await floatInput.fill('20.5');
            await expect(floatSection.getByRole('alert')).toHaveText('Value must align to step 1 x.');
            await expect(floatApply).toHaveAttribute('aria-disabled', 'true');
            await expect(floatSlider).toHaveValue('1');
            await expect(floatSection.locator('.nuke-notebook-workbench-parameter-preview')).toHaveCount(0);
            await floatInput.fill('20');
            await expect(floatSection.locator('.nuke-notebook-workbench-parameter-preview')).toContainText('gain = 1.0 → gain = 20.0 x');
            await expect(floatApply).not.toHaveAttribute('aria-disabled', 'true');

            // Keyboard stepping clamps to the highest reachable grid value and
            // legacy off-grid integer sliders step by whole numbers.
            await openFileByQuickFindOrQuickOpen(page, 'boundary-parameterized.ipynb');
            const boundaryContainer = visibleNotebookContainer(page);
            await expect(boundaryContainer.locator('.theia-notebook-cell')).toHaveCount(3, { timeout: 60_000 });
            const boundaryInspector = boundaryContainer.locator('.nuke-notebook-workbench-inspector-pane');
            await expect(boundaryInspector).toBeVisible({ timeout: 20_000 });
            const boundarySection = boundaryInspector.locator('.nuke-notebook-workbench-parameter-section');
            await expect(boundarySection).toBeVisible({ timeout: 20_000 });
            const boundedParameter = boundarySection.locator('.nuke-notebook-workbench-parameter[data-parameter-name="bounded"]');
            const boundedInput = boundedParameter.getByRole('spinbutton', { name: 'Bounded step (u)' });
            const boundedSlider = boundedParameter.getByRole('slider', { name: 'Bounded step slider (u)' });
            await expect(boundedInput).toHaveValue('20');
            await expect(boundedSlider).toHaveValue('20');
            await expect(boundedSlider).toHaveAttribute('step', '10');
            await boundedInput.focus();
            await boundedInput.press('ArrowUp');
            await expect(boundedInput).toHaveValue('20');
            await expect(boundedParameter.getByRole('alert')).toHaveCount(0);
            await boundedInput.press('Home');
            await expect(boundedInput).toHaveValue('0');
            await boundedInput.press('ArrowUp');
            await expect(boundedInput).toHaveValue('10');
            await boundedInput.press('End');
            await expect(boundedInput).toHaveValue('20');
            await expect(boundedParameter.getByRole('alert')).toHaveCount(0);

            const legacyParameter = boundarySection.locator('.nuke-notebook-workbench-parameter[data-parameter-name="legacy"]');
            const legacyInput = legacyParameter.getByRole('spinbutton', { name: 'Legacy slider (u)' });
            const legacySlider = legacyParameter.getByRole('slider', { name: 'Legacy slider slider (u)' });
            await expect(legacyInput).toHaveValue('20');
            await expect(legacySlider).toHaveValue('20');
            await expect(legacySlider).toHaveAttribute('step', '1');
            await legacySlider.focus();
            await legacySlider.press('ArrowRight');
            await expect(legacyInput).toHaveValue('21');
            await expect(legacySlider).toHaveValue('21');
            await expect(legacyParameter.getByRole('alert')).toHaveCount(0);
            await expect(legacyParameter.locator('.nuke-notebook-workbench-parameter-preview')).toContainText(
                'legacy = 20 → legacy = 21 u'
            );
            await recordWorkbenchEvidence(testInfo, 'workbench-design-declared-parameters', {
                parameter: 'max_thickness',
                unit: 'cm',
                min: 5,
                max: 50,
                step: 1,
                draftOnlyBeforeApply: true,
                literalOnlyEdit: true,
                undoRestored: true,
                bytesUnchanged: true
            });
            const clean = assertCleanWorkbenchErrors(pageErrors, [app]);
            annotateBaselineNoise(testInfo, clean);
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
            await finalizeWorkbenchResources(testInfo, pageErrors, [launcher], [], failed);
        }
    });
});
