import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { collectErrors, openFileByQuickOpen, runCommand, waitForWorkbench } from './helpers';
import {
    NotebookHarnessPrerequisiteError,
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
    type NotebookCellFixtureInput,
    type NotebookLauncher,
    type NotebookPythonTarget
} from './notebook-launcher';
import {
    ACTION_PATTERNS,
    KERNEL_BUTTON_PATTERNS,
    confirmFirstRunIfPrompted,
    renderedNotebookOutputText,
    requireVisibleToolbarButton,
    saveNotebook,
    visibleNotebookContainer,
    waitForNotebookFile,
    workbenchToolbarIn
} from './notebook-workbench-helpers';

/**
 * Opt-in real-browser evidence for scientific rendering in Notebook Workbench:
 * live/saved MIME parity (Matplotlib, Seaborn, Pillow, PyVista), safe Markdown
 * images, image inspection/copy/download, Plotly Express + advanced/3D/frames,
 * DataFrame tables, bounded animation, portable mesh activation and saved
 * widget summaries.
 *
 * Enable with NUKE_NOTEBOOK_E2E=1 (see tests/ui/NOTEBOOK_E2E.md). The
 * disposable Python target must include the plotting packages used below.
 */

test.skip(
    !process.env.NUKE_NOTEBOOK_E2E,
    'set NUKE_NOTEBOOK_E2E=1 to run the notebook scientific rendering E2E (requires a built browser bundle, downloaded plugins and a plotting Python target)'
);

const PLOT_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAYAAAAECAYAAACtBE5DAAAAFUlEQVR4nGNk2MLwnwELYMImSJ4EAKZ8AbuDlIKpAAAAAElFTkSuQmCC';
const PHOTO_JPG_BASE64 =
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAAEAAYDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDwqiiiv7NPyw//2Q==';
const PLOT_PNG_BYTES = Buffer.from(PLOT_PNG_BASE64, 'base64');
const PHOTO_JPG_BYTES = Buffer.from(PHOTO_JPG_BASE64, 'base64');

function writeRenderAssets(workspace: string): void {
    fs.writeFileSync(path.join(workspace, 'plot.png'), PLOT_PNG_BYTES);
    fs.writeFileSync(path.join(workspace, 'photo.jpg'), PHOTO_JPG_BYTES);
}

function scientificRenderingNotebook(): NotebookCellFixtureInput[] {
    return [
        {
            cellType: 'markdown',
            id: 'render-md-images',
            source: [
                '# Images\n\n',
                '![relative](plot.png) ![embedded](attachment:plot.png)\n\n',
                'Code sample: `![not-an-image](https://example.invalid/code.png)`\n\n',
                'Inline math $E=mc^2$.\n'
            ],
            attachments: { 'plot.png': { 'image/png': PLOT_PNG_BASE64 } }
        },
        {
            cellType: 'code',
            id: 'render-explicit-images',
            source:
                'from IPython.display import display, Image\n' +
                "display(Image(filename='plot.png'))\n" +
                "display(Image(filename='photo.jpg'))\n"
        },
        {
            cellType: 'code',
            id: 'render-matplotlib',
            source:
                "get_ipython().run_line_magic('matplotlib', 'inline')\n" +
                'import matplotlib.pyplot as plt\n' +
                'plt.figure(figsize=(3,1.6))\n' +
                'plt.plot([1,2,3],[4,1,5])\n' +
                'plt.show()\n'
        },
        {
            cellType: 'code',
            id: 'render-seaborn',
            source: 'import seaborn as sns\n' + 'plt.figure(figsize=(3,1.6))\n' + 'sns.heatmap([[1,3],[2,5]])\n' + 'plt.show()\n'
        },
        {
            cellType: 'code',
            id: 'render-pillow',
            source: 'from PIL import Image as PILImage\ndisplay(PILImage.open("plot.png"))\n'
        },
        {
            cellType: 'code',
            id: 'render-pyvista',
            source:
                'import pyvista as pv\n' +
                'from PIL import Image as PILImage\n' +
                'p = pv.Plotter(off_screen=True, notebook=False, window_size=(300,200))\n' +
                'p.add_mesh(pv.Sphere())\n' +
                'img = p.screenshot(return_img=True)\n' +
                'display(PILImage.fromarray(img))\n'
        },
        {
            cellType: 'code',
            id: 'render-plotly-express',
            source:
                'import plotly.express as px\n' + "px.line(x=[1,2,3], y=[3,1,4], title='Express line').show(renderer='plotly_mimetype')\n"
        },
        {
            cellType: 'code',
            id: 'render-plotly-advanced',
            source:
                'import plotly.graph_objects as go\n' +
                'from plotly.subplots import make_subplots\n' +
                "fig = make_subplots(specs=[[{'secondary_y': True}]])\n" +
                'fig.add_trace(go.Scatter(x=[1,2,3], y=[2,4,3], error_y=dict(type="data", array=[0.2,0.4,0.1]), name="left"), secondary_y=False)\n' +
                'fig.add_trace(go.Scatter(x=[1,2,3], y=[100,80,120], name="right"), secondary_y=True)\n' +
                "fig.update_layout(title='Dual axis')\n" +
                "fig.show(renderer='plotly_mimetype')\n"
        },
        {
            cellType: 'code',
            id: 'render-plotly-3d',
            source:
                'import plotly.graph_objects as go\n' +
                'fig = go.Figure(go.Scatter3d(x=[1,2,3], y=[1,3,2], z=[2,1,4], mode="markers", marker=dict(size=6)))\n' +
                "fig.update_layout(title='3D scatter')\n" +
                "fig.show(renderer='plotly_mimetype')\n"
        },
        {
            cellType: 'code',
            id: 'render-dataframe',
            source:
                'import pandas as pd\n' +
                "df = pd.DataFrame({'x':[1,2,3], 'y':[3.5, None, 4.5], 'flag':[True, False, True], 'label':['alpha','beta','gamma']}, index=['row-a','row-b','row-c'])\n" +
                'with pd.option_context("display.html.table_schema", True):\n' +
                '    display(df)\n'
        },
        {
            cellType: 'code',
            id: 'render-animation',
            source:
                'import io\n' +
                'from PIL import Image as PILImage\n' +
                'from IPython.display import Image as IPImage\n' +
                'frames = [PILImage.new("RGB", (4, 3), color) for color in [(255,0,0), (0,255,0), (0,0,255)]]\n' +
                'buf = io.BytesIO()\n' +
                'frames[0].save(buf, format="GIF", save_all=True, append_images=frames[1:], duration=[100,200,300], loop=1)\n' +
                'display(IPImage(data=buf.getvalue(), format="gif"))\n'
        },
        {
            cellType: 'code',
            id: 'render-mesh',
            source:
                'from IPython.display import display\n' +
                "mesh = {'version': 1, 'name': 'Tetrahedron', 'unit': 'cm', " +
                "'positions': [0,0,0, 2,0,0, 0,3,0, 0,0,4], 'triangles': [0,1,2, 0,1,3, 1,2,3, 0,2,3], " +
                "'fields': [{'name': 'temperature', 'association': 'point', 'values': [100,200,300,400], 'unit': 'K'}, " +
                "{'name': 'flux', 'association': 'cell', 'values': [1.5, 2.0, 2.5, 3.0]}]}\n" +
                `display({'application/vnd.nuke.mesh+json': mesh, 'image/png': '${PLOT_PNG_BASE64}', 'text/plain': 'Tetrahedron fallback'}, raw=True)\n`
        },
        {
            cellType: 'code',
            id: 'render-plotly-heatmap',
            source:
                'import plotly.graph_objects as go\n' +
                "fig = go.Figure(go.Heatmap(x=['100','2','1'], y=[0,1], z=[[1,None,3],[4,5,6]], colorscale=[[0,'#111111'],[1,'#ffcc00']]))\n" +
                "fig.update_layout(title='Heatmap gate')\n" +
                "fig.show(renderer='plotly_mimetype')\n"
        },
        {
            cellType: 'code',
            id: 'render-done',
            source: "print('doneplots')\n"
        }
    ];
}

function writeSavedWidgetNotebook(workspace: string): void {
    writeNotebook(
        workspace,
        'saved-widget.ipynb',
        [
            {
                cellType: 'code',
                id: 'widget-cell',
                source:
                    'import ipywidgets as widgets\n' +
                    'slider = widgets.IntSlider(value=4, min=0, max=10, step=2, description="Level")\n' +
                    'display(slider)\n',
                outputs: [
                    {
                        output_type: 'display_data',
                        metadata: {},
                        data: {
                            'application/vnd.jupyter.widget-view+json': {
                                version_major: 2,
                                version_minor: 0,
                                model_id: '01234567-89ab-cdef-0123-456789abcdef'
                            },
                            'text/plain': ['interactive widget fallback']
                        }
                    }
                ],
                execution_count: 1
            }
        ],
        {
            metadata: {
                widgets: {
                    'application/vnd.jupyter.widget-state+json': {
                        version_major: 2,
                        version_minor: 0,
                        state: {
                            '01234567-89ab-cdef-0123-456789abcdef': {
                                model_module: '@jupyter-widgets/controls',
                                model_name: 'IntSliderModel',
                                model_module_version: '2.0.0',
                                state: { value: 4, min: 0, max: 10, step: 2, description: 'Level', disabled: false }
                            }
                        }
                    }
                }
            }
        }
    );
}

async function chooseWorkbenchTarget(page: Page, container: Locator, target: NotebookPythonTarget): Promise<void> {
    const toolbar = workbenchToolbarIn(container).first();
    const pickerInput = page.locator('.quick-input-widget input');
    const rows = page.locator('.quick-input-widget .monaco-list-row');
    let kernel = await requireVisibleToolbarButton(toolbar, KERNEL_BUTTON_PATTERNS, 'Select Kernel toolbar control');
    await kernel.locator.click();
    await expect(pickerInput).toBeVisible({ timeout: 15_000 });
    const stockIndex = await waitForTargetRow(page, target, 25_000);
    if (stockIndex >= 0) {
        await rows.nth(stockIndex).click();
        await expect(pickerInput).toBeHidden({ timeout: 10_000 });
        return;
    }
    await page.keyboard.press('Escape');
    await expect(pickerInput).toBeHidden({ timeout: 10_000 });

    await page.locator('#theia-app-shell').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press('Control+Shift+P');
    await expect(pickerInput).toBeVisible({ timeout: 10_000 });
    await pickerInput.fill('>Choose Notebook Environment');
    const commandRow = rows.filter({ hasText: 'Choose Notebook Environment' }).first();
    await expect(commandRow).toBeVisible({ timeout: 10_000 });
    await commandRow.click();
    await expect(pickerInput).toBeVisible({ timeout: 30_000 });
    const environmentIndex = await waitForTargetRow(page, target, 90_000);
    expect(environmentIndex, 'Choose Notebook Environment should offer the disposable target').toBeGreaterThanOrEqual(0);
    const row = rows.nth(environmentIndex);
    await expect
        .poll(async () => await row.innerText().catch(() => ''), { timeout: 60_000 })
        .not.toContain('Checking')
        .catch(() => undefined);
    await row.click();
    await expect(pickerInput).toBeHidden({ timeout: 10_000 });
    kernel = await requireVisibleToolbarButton(toolbar, KERNEL_BUTTON_PATTERNS, 'Select Kernel toolbar control');
    await expect(kernel.locator).toBeVisible();
}

async function waitForTargetRow(page: Page, target: NotebookPythonTarget, timeout: number): Promise<number> {
    const rows = page.locator('.quick-input-widget .monaco-list-row');
    try {
        await expect
            .poll(
                async () => {
                    const texts = await rows.allInnerTexts().catch(() => []);
                    return selectTargetRowIndex(texts, target);
                },
                { timeout }
            )
            .not.toBe(-1);
    } catch {
        return -1;
    }
    const texts = await rows.allInnerTexts().catch(() => []);
    return selectTargetRowIndex(texts, target);
}

function assertNoExternalRequests(urls: readonly string[], appUrl: string): void {
    const allowed = new URL(appUrl);
    const external = urls.filter((url) => {
        try {
            const parsed = new URL(url);
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
                return false;
            }
            const localHost = parsed.hostname === allowed.hostname || parsed.hostname.endsWith(`.${allowed.hostname}`);
            return !localHost || parsed.port !== allowed.port;
        } catch {
            return false;
        }
    });
    expect(external, 'notebook scientific rendering must not fetch external network resources').toEqual([]);
}

function recordRequests(page: Page): string[] {
    const urls: string[] = [];
    page.on('request', (request) => urls.push(request.url()));
    return urls;
}

async function canvasPixel(locator: Locator): Promise<number[]> {
    return locator.evaluate((canvas: HTMLCanvasElement) => {
        const context = canvas.getContext('2d');
        if (!context) {
            return [];
        }
        return Array.from(context.getImageData(1, 1, 1, 1).data);
    });
}

async function imageDimensions(locator: Locator): Promise<{ width: number; height: number; naturalWidth: number; naturalHeight: number }> {
    return locator.evaluate((img: HTMLImageElement) => ({
        width: img.width,
        height: img.height,
        naturalWidth: img.naturalWidth,
        naturalHeight: img.naturalHeight
    }));
}

test.describe('notebook scientific rendering', () => {
    test('renders standard scientific outputs live and after fresh reopen with safe fallbacks', async ({ page }, testInfo) => {
        test.setTimeout(900_000);
        let launcher: NotebookLauncher | undefined;
        let reopenLauncher: NotebookLauncher | undefined;
        let target: NotebookPythonTarget | undefined;
        let reopenWorkspace: string | undefined;
        const pageErrors = collectErrors(page);
        let externalRequests: string[] = [];
        try {
            const preflight = preflightNotebook();
            target = await ensureNotebookPythonTarget();
            launcher = await launchNotebook({
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                pythonTargetPath: target.executable,
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    writeWorkspaceSettings(workspace, { 'nuke.notebook.interface': 'workbench', 'files.autoSave': 'off' });
                    writeRenderAssets(workspace);
                    writeNotebook(workspace, 'scientific-rendering.ipynb', scientificRenderingNotebook());
                    writeSavedWidgetNotebook(workspace);
                }
            });
            const app = launcher;
            const notebookPath = path.join(app.workspace, 'scientific-rendering.ipynb');
            externalRequests = recordRequests(page);
            await page.addInitScript(() => {
                const w = window as unknown as { ImageDecoder?: { prototype: { decode: (...args: any[]) => any } } };
                const Original = w.ImageDecoder;
                if (!Original) {
                    return;
                }
                const originalDecode = Original.prototype.decode;
                Original.prototype.decode = function (this: unknown, init: any): any {
                    const index = init && typeof init === 'object' ? init.frameIndex : undefined;
                    const state = window as unknown as { __failNextAnimationDecode?: boolean };
                    if (index === 2 && state.__failNextAnimationDecode === true) {
                        state.__failNextAnimationDecode = false;
                        return Promise.reject(new Error('simulated frame decode failure'));
                    }
                    const result = originalDecode.call(this, init);
                    if (index !== 1 && index !== 2) {
                        return result;
                    }
                    return new Promise((resolve, reject) => {
                        setTimeout(() => Promise.resolve(result).then(resolve, reject), 1500);
                    });
                };
            });
            await page.setViewportSize({ width: 1370, height: 950 });
            await page.goto(app.url);
            await waitForWorkbench(page, 120_000);
            await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });
            await openFileByQuickOpen(page, 'scientific-rendering.ipynb');
            const container = visibleNotebookContainer(page);
            await expect(container).toBeVisible({ timeout: 60_000 });
            await expect(container.locator('.theia-notebook-cell')).toHaveCount(14);

            // Saved Markdown images render before any kernel starts: relative + attachment are both green 6x4.
            const markdownCell = container.locator('.theia-notebook-cell').nth(0);
            await expect(markdownCell.locator('.nuke-md-image-mount img')).toHaveCount(2, { timeout: 30_000 });
            const markdownImages = markdownCell.locator('.nuke-md-image-mount img');
            for (let index = 0; index < 2; index += 1) {
                await expect
                    .poll(async () => {
                        const dims = await imageDimensions(markdownImages.nth(index));
                        return `${dims.naturalWidth}x${dims.naturalHeight}`;
                    })
                    .toBe('6x4');
            }
            const greenPixel = await markdownImages.nth(0).evaluate((img: HTMLImageElement) => {
                const canvas = document.createElement('canvas');
                canvas.width = 6;
                canvas.height = 4;
                const context = canvas.getContext('2d')!;
                context.drawImage(img, 0, 0);
                return Array.from(context.getImageData(0, 0, 1, 1).data);
            });
            expect(greenPixel[1]).toBeGreaterThan(120);
            expect(greenPixel[0]).toBeLessThan(40);
            // Code sample and math remain literal/rendered; no HTML image request exists.
            await expect(markdownCell).toContainText('not-an-image');
            await expect(markdownCell.locator('.katex').first()).toBeVisible();

            // Passive saved widget notebook shows disconnected summary without any kernel.
            await openFileByQuickOpen(page, 'saved-widget.ipynb');
            const widgetContainer = visibleNotebookContainer(page);
            await expect(widgetContainer.locator('.nuke-notebook-saved-widget')).toContainText('Saved widget · disconnected', {
                timeout: 15_000
            });
            await expect(widgetContainer.locator('.nuke-notebook-saved-widget input[type="range"]')).toBeDisabled();
            await openFileByQuickOpen(page, 'scientific-rendering.ipynb');
            await expect(container).toBeVisible({ timeout: 30_000 });

            await chooseWorkbenchTarget(page, container, target);
            const toolbar = workbenchToolbarIn(container).first();
            const runAll = await requireVisibleToolbarButton(toolbar, ACTION_PATTERNS.runAll, 'Run All');
            await runAll.locator.click();
            await confirmFirstRunIfPrompted(page);
            await expect.poll(() => renderedNotebookOutputText(page), { timeout: 240_000 }).toContain('doneplots');
            // Allow lazy imports and bounded animation first-frame decode to settle.
            await expect(container.locator('[data-output-kind="image"]').first()).toBeVisible({ timeout: 30_000 });

            const cells = container.locator('.theia-notebook-cell');
            // 1: explicit PNG and JPEG Image displays.
            await expect(cells.nth(1).locator('.nuke-notebook-image-view')).toHaveCount(2);
            const explicitImages = cells.nth(1).locator('.nuke-notebook-image-preview');
            await expect.poll(async () => `${(await imageDimensions(explicitImages.nth(0))).naturalWidth}`).toBe('6');
            expect((await imageDimensions(explicitImages.nth(0))).naturalHeight).toBe(4);
            expect((await imageDimensions(explicitImages.nth(1))).naturalWidth).toBe(6);
            // 2-5: Matplotlib, Seaborn, Pillow and PyVista screenshots render as images live (not text-only).
            for (const [index, minimumWidth] of [
                [2, 120],
                [3, 120],
                [4, 6],
                [5, 250]
            ] as const) {
                const image = cells.nth(index).locator('.nuke-notebook-image-preview').first();
                await expect(image).toBeVisible({ timeout: 30_000 });
                await expect.poll(async () => (await imageDimensions(image)).naturalWidth).toBeGreaterThanOrEqual(minimumWidth);
                const dimensions = await imageDimensions(image);
                expect(dimensions.naturalHeight).toBeGreaterThan(0);
            }
            expect((await imageDimensions(cells.nth(5).locator('.nuke-notebook-image-preview').first())).naturalWidth).toBe(300);

            // 6: Plotly Express line keeps the local SVG chart path with genuine title.
            const expressCell = cells.nth(6);
            await expect(expressCell.locator('.nuke-notebook-chart-svg')).toBeVisible({ timeout: 30_000 });
            await expect(expressCell.locator('.nuke-notebook-workbench-inline-chart')).toContainText('Express line');

            // 7: advanced 2D Plotly (two y scales + error bars) loads local Plotly.js automatically.
            const advancedCell = cells.nth(7);
            const advancedHost = advancedCell.locator('.nuke-notebook-plotly-host');
            await expect(advancedHost).toHaveAttribute('data-plotly-host-phase', 'active');
            const advancedPlot = advancedCell.locator('.nuke-notebook-plotly-plot');
            await expect(advancedPlot).toHaveAttribute('data-plotly-status', 'ready', { timeout: 60_000 });
            await expect(advancedPlot).toContainText('Dual axis');
            const advancedText = (await advancedPlot.textContent()) ?? '';
            expect(advancedText).toContain('left');
            expect(advancedText).toContain('right');
            expect(advancedText).not.toMatch(/undefined|NaN/);
            const downloadPromise = page.waitForEvent('download', { timeout: 20_000 });
            await advancedCell.getByRole('button', { name: 'Export PNG' }).click();
            const download = await downloadPromise;
            expect(download.suggestedFilename()).toMatch(/\.png$/);
            expect(fs.statSync(await download.path()).size).toBeGreaterThan(500);

            // 8: 3D Plotly stays on the poster until explicit Interact in 3D.
            const plot3dCell = cells.nth(8);
            const host3d = plot3dCell.locator('.nuke-notebook-plotly-host');
            await expect(host3d).toHaveAttribute('data-plotly-host-phase', 'poster');
            await expect(host3d.getByRole('button', { name: 'Interact in 3D' })).toBeVisible();
            await host3d.getByRole('button', { name: 'Interact in 3D' }).click();
            const plot3d = plot3dCell.locator('.nuke-notebook-plotly-plot');
            await expect(plot3d).toHaveAttribute('data-plotly-status', /ready|failed/, { timeout: 60_000 });
            if ((await plot3d.getAttribute('data-plotly-status')) === 'ready') {
                await expect(plot3d.locator('canvas').first()).toBeVisible({ timeout: 30_000 });
            } else {
                await expect(plot3dCell.locator('.nuke-notebook-plotly-fallback')).toBeVisible();
                await expect(plot3dCell.locator('.nuke-notebook-plotly-fallback')).toContainText('3D scatter');
            }

            // 9: DataFrame data resource table with index/null values and search scope.
            const tableCell = cells.nth(9);
            const table = tableCell.locator('.nuke-notebook-table-view');
            await expect(table).toBeVisible({ timeout: 30_000 });
            await expect(table.locator('table')).toContainText('row-a');
            await expect(table.locator('table')).toContainText('3.5');
            await expect(table.locator('table')).toContainText('∅');
            await expect(table.locator('table')).not.toContainText('<!DOCTYPE');
            const findInput = table.getByLabel('Search preview rows');
            await findInput.fill('gamma');
            await expect(table.locator('tbody tr')).toHaveCount(1);
            await expect(table.locator('tbody tr')).toContainText('gamma');
            await findInput.fill('');
            await expect(table.locator('tbody tr')).toHaveCount(3);

            // 10: bounded GIF animation opens paused on red frame, plays explicitly and seeks to blue.
            const animationCell = cells.nth(10);
            const animation = animationCell.locator('.nuke-notebook-animation-view');
            await expect(animation).toBeVisible({ timeout: 30_000 });
            await expect(animation).toHaveAttribute('data-playback-capability', 'full', { timeout: 30_000 });
            await expect(animation).toHaveAttribute('data-playback-state', 'poster');
            const canvas = animation.locator('canvas');
            const startPixel = await canvasPixel(canvas);
            expect(startPixel[0]).toBeGreaterThan(180);
            expect(startPixel[2]).toBeLessThan(60);
            await expect(animation.getByRole('button', { name: 'Play' })).toBeEnabled();
            const saveFrameButton = animation.getByRole('button', { name: 'Save current frame' });
            const fullViewButton = animation.getByRole('button', { name: 'Full view' });
            const nextFrameButton = animation.getByRole('button', { name: 'Next frame' });
            await nextFrameButton.click();
            await expect(animation.locator('input[type="range"]')).toHaveValue('1');
            await expect(saveFrameButton).toBeDisabled();
            await expect(fullViewButton).toBeDisabled();
            await expect.poll(async () => (await canvasPixel(canvas))[1]).toBeGreaterThan(180);
            await expect(saveFrameButton).toBeEnabled({ timeout: 5_000 });
            await expect(fullViewButton).toBeEnabled({ timeout: 5_000 });
            await expect(animation.locator('.nuke-notebook-animation-status')).toContainText('Paused · Frame 2 of 3');
            const frameDownload = page.waitForEvent('download', { timeout: 20_000 });
            await saveFrameButton.click();
            const downloadedFrame = await frameDownload;
            expect(downloadedFrame.suggestedFilename()).toMatch(/frame-2\.png$/);
            const savedFrameBase64 = fs.readFileSync(await downloadedFrame.path()).toString('base64');
            const savedFramePixel = await page.evaluate(async (base64) => {
                const binary = atob(base64);
                const bytes = new Uint8Array(binary.length);
                for (let index = 0; index < binary.length; index += 1) {
                    bytes[index] = binary.charCodeAt(index);
                }
                const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
                const pixelCanvas = document.createElement('canvas');
                pixelCanvas.width = bitmap.width;
                pixelCanvas.height = bitmap.height;
                const context = pixelCanvas.getContext('2d')!;
                context.drawImage(bitmap, 0, 0);
                const pixel = Array.from(context.getImageData(0, 0, 1, 1).data);
                bitmap.close();
                return pixel;
            }, savedFrameBase64);
            expect(savedFramePixel[1]).toBeGreaterThan(180);
            expect(savedFramePixel[0]).toBeLessThan(60);
            expect(savedFramePixel[2]).toBeLessThan(60);

            await fullViewButton.click();
            const fullViewDialog = page.locator('.nuke-notebook-animation-dialog');
            await expect(fullViewDialog).toBeVisible({ timeout: 15_000 });
            await expect
                .poll(
                    async () =>
                        await fullViewDialog
                            .locator('.nuke-notebook-animation-full-image')
                            .evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)
                )
                .toBe(true);
            const fullViewPixel = await fullViewDialog.locator('.nuke-notebook-animation-full-image').evaluate((img: HTMLImageElement) => {
                const pixelCanvas = document.createElement('canvas');
                pixelCanvas.width = img.naturalWidth;
                pixelCanvas.height = img.naturalHeight;
                const context = pixelCanvas.getContext('2d')!;
                context.drawImage(img, 0, 0);
                return Array.from(context.getImageData(0, 0, 1, 1).data);
            });
            expect(fullViewPixel[1]).toBeGreaterThan(180);
            expect(fullViewPixel[0]).toBeLessThan(60);
            await fullViewDialog.locator('.nuke-dialog-close').click();
            await expect(fullViewDialog).toHaveCount(0, { timeout: 10_000 });

            // Decode failure for the requested third frame keeps the successfully
            // rendered second frame visible and explicitly labels the failure instead
            // of showing the green pixels under a "Frame 3" label.
            await page.evaluate(() => {
                (window as unknown as { __failNextAnimationDecode?: boolean }).__failNextAnimationDecode = true;
            });
            await nextFrameButton.click();
            await expect(animation.locator('input[type="range"]')).toHaveValue('2');
            await expect(animation).toHaveAttribute('data-frame-failure', '2');
            const decodeFailure = animation.locator('.nuke-notebook-animation-error');
            await expect(decodeFailure).toContainText('Frame 3 of 3 could not be decoded.');
            await expect(decodeFailure).toContainText('Showing frame 2 of 3.');
            await expect(animation.locator('.nuke-notebook-animation-status')).toContainText('Frame decode failed · Frame 2 of 3');
            await expect(saveFrameButton).toBeDisabled();
            await expect(fullViewButton).toBeDisabled();
            const failedPixel = await canvasPixel(canvas);
            expect(failedPixel[1]).toBeGreaterThan(180);
            expect(failedPixel[2]).toBeLessThan(60);

            // Manual stepping back describes the successfully rendered frame as paused,
            // not "Paused on first frame".
            await animation.getByRole('button', { name: 'Previous frame' }).click();
            await expect(animation.locator('input[type="range"]')).toHaveValue('1');
            await expect(animation.locator('.nuke-notebook-animation-error')).toHaveCount(0);
            await expect(animation.locator('.nuke-notebook-animation-status')).toContainText('Paused · Frame 2 of 3');
            await expect(saveFrameButton).toBeEnabled({ timeout: 5_000 });

            // Retrying the failed frame succeeds after idle/reset of the retry path.
            await nextFrameButton.click();
            await expect(animation.locator('input[type="range"]')).toHaveValue('2');
            await expect(saveFrameButton).toBeDisabled();
            await expect.poll(async () => (await canvasPixel(canvas))[2]).toBeGreaterThan(180);
            await expect(saveFrameButton).toBeEnabled({ timeout: 5_000 });
            await expect(animation.locator('.nuke-notebook-animation-status')).toContainText('Paused · Frame 3 of 3');
            const frameDownload3 = page.waitForEvent('download', { timeout: 20_000 });
            await saveFrameButton.click();
            const downloadedFrame3 = await frameDownload3;
            expect(downloadedFrame3.suggestedFilename()).toMatch(/frame-3\.png$/);
            const savedFrame3Base64 = fs.readFileSync(await downloadedFrame3.path()).toString('base64');
            const savedFrame3Pixel = await page.evaluate(async (base64) => {
                const binary = atob(base64);
                const bytes = new Uint8Array(binary.length);
                for (let index = 0; index < binary.length; index += 1) {
                    bytes[index] = binary.charCodeAt(index);
                }
                const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
                const pixelCanvas = document.createElement('canvas');
                pixelCanvas.width = bitmap.width;
                pixelCanvas.height = bitmap.height;
                const context = pixelCanvas.getContext('2d')!;
                context.drawImage(bitmap, 0, 0);
                const pixel = Array.from(context.getImageData(0, 0, 1, 1).data);
                bitmap.close();
                return pixel;
            }, savedFrame3Base64);
            expect(savedFrame3Pixel[2]).toBeGreaterThan(180);
            expect(savedFrame3Pixel[0]).toBeLessThan(60);
            expect(savedFrame3Pixel[1]).toBeLessThan(60);
            await animation.getByRole('button', { name: 'Reset' }).click();
            await expect(animation.locator('input[type="range"]')).toHaveValue('0');

            // 11: portable mesh shows poster first, then explicit interactive 2D/3D activation if WebGL is available.
            const meshCell = cells.nth(11);
            const meshView = meshCell.locator('.nuke-notebook-mesh-view');
            await expect(meshView).toBeVisible({ timeout: 30_000 });
            await expect(meshView).toHaveAttribute('data-mesh-phase', 'poster');
            await expect(meshView).toContainText('Tetrahedron');
            const interact3d = meshView.getByRole('button', { name: 'Interact in 3D' });
            if (await interact3d.isVisible().catch(() => false)) {
                await interact3d.click();
                await expect(meshView).toHaveAttribute('data-mesh-phase', /active|failed/, { timeout: 60_000 });
                if ((await meshView.getAttribute('data-mesh-phase')) === 'active') {
                    await expect(meshView.locator('.nuke-notebook-mesh-host canvas')).toBeVisible({ timeout: 30_000 });
                    await meshView.getByLabel('Color by field').selectOption('Point: temperature');
                    await expect(meshView.locator('.nuke-notebook-mesh-legend')).toContainText('temperature');
                    await meshView.getByRole('button', { name: 'Top' }).click();
                    const meshDownload = page.waitForEvent('download', { timeout: 20_000 });
                    await meshView.getByRole('button', { name: 'Screenshot' }).click();
                    expect((await meshDownload).suggestedFilename()).toMatch(/3d\.png$/);
                    await meshView.getByRole('button', { name: 'Return to poster' }).click();
                    await expect(meshView).toHaveAttribute('data-mesh-phase', 'poster');
                    await expect(meshView.locator('.nuke-notebook-mesh-host canvas')).toHaveCount(0);
                }
            } else {
                await expect(meshView).toContainText('Interactive 3D needs Nuke Visualizer');
            }

            // 12: a heatmap with nonuniform coordinates, missing cells and a custom colorscale
            // must route through local Plotly instead of the misleading simplified SVG renderer.
            const heatmapCell = cells.nth(12);
            const heatmapHost = heatmapCell.locator('.nuke-notebook-plotly-host');
            await expect(heatmapHost).toHaveAttribute('data-plotly-host-phase', 'active');
            const heatmapPlot = heatmapCell.locator('.nuke-notebook-plotly-plot');
            await expect(heatmapPlot).toHaveAttribute('data-plotly-status', 'ready', { timeout: 60_000 });
            await expect(heatmapPlot).toContainText('Heatmap gate');
            await expect(heatmapCell.locator('.nuke-notebook-chart-svg')).toHaveCount(0);

            assertNoExternalRequests(externalRequests, app.url);

            // Save and verify canonical nbformat/interchange preservation.
            await saveNotebook(page);
            const saved = await waitForNotebookFile(
                app.workspace,
                'scientific-rendering.ipynb',
                (doc) => notebookOutputText(doc.cells[13]).includes('doneplots'),
                120_000
            );
            expect(saved.nbformat).toBe(4);
            expect(saved.nbformat_minor).toBe(5);
            expect(saved.cells.map((cell) => cell.id)).toEqual(scientificRenderingNotebook().map((cell) => cell.id));
            expect(saved.cells[0].attachments?.['plot.png']?.['image/png']).toBe(PLOT_PNG_BASE64);
            const matplotlibOutput = saved.cells[2].outputs?.find((output) => output.data && 'image/png' in (output.data as object));
            expect(matplotlibOutput).toBeTruthy();
            const exportCheck = spawnSync(
                target.executable,
                [
                    '-c',
                    'import json, sys, nbformat; nb = nbformat.read(sys.argv[1], as_version=4); nbformat.validate(nb); print("nbformat-ok", len(nb.cells))',
                    path.join(app.workspace, 'scientific-rendering.ipynb')
                ],
                { encoding: 'utf-8' }
            );
            expect(exportCheck.status, exportCheck.stderr).toBe(0);
            expect(exportCheck.stdout).toContain('nbformat-ok');

            // Fresh process reopen on a copy of the saved workspace: no kernel, saved outputs render.
            reopenWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-sci-rendering-reopen-'));
            fs.cpSync(app.workspace, reopenWorkspace, { recursive: true });
            expect(filterPageErrors(pageErrors)).toEqual([]);
            expect(scanNotebookServerErrors(app.logs())).toEqual([]);
            await page.goto('about:blank');
            await launcher.stop();
            launcher = undefined;
            pageErrors.length = 0;
            reopenLauncher = await launchNotebook({
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                pythonTargetPath: target.executable,
                workspace: reopenWorkspace,
                testOutputDir: testInfo.outputPath()
            });
            const freshExternal = recordRequests(page);
            await page.setViewportSize({ width: 1370, height: 950 });
            await page.goto(reopenLauncher.url);
            await waitForWorkbench(page, 120_000);
            await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });
            await openFileByQuickOpen(page, 'scientific-rendering.ipynb');
            const reopened = visibleNotebookContainer(page);
            await expect(reopened).toBeVisible({ timeout: 60_000 });
            await expect(reopened.locator('.theia-notebook-cell')).toHaveCount(14);
            // Markdown images remain valid after fresh reopen.
            const reopenedMarkdown = reopened.locator('.theia-notebook-cell').nth(0);
            await expect(reopenedMarkdown.locator('.nuke-md-image-mount img')).toHaveCount(2, { timeout: 30_000 });
            const reopenedCells = reopened.locator('.theia-notebook-cell');
            await expect(reopenedCells.nth(1).locator('.nuke-notebook-image-view')).toHaveCount(2);
            for (const index of [2, 3, 4, 5]) {
                const image = reopenedCells.nth(index).locator('.nuke-notebook-image-preview').first();
                await expect(image).toBeVisible({ timeout: 30_000 });
                await expect.poll(async () => (await imageDimensions(image)).naturalWidth).toBeGreaterThan(4);
            }
            await expect(reopenedCells.nth(6).locator('.nuke-notebook-chart-svg')).toBeVisible({ timeout: 30_000 });
            const reopenedHost = reopenedCells.nth(7).locator('.nuke-notebook-plotly-host');
            await expect(reopenedHost).toHaveAttribute('data-plotly-host-phase', 'active');
            await expect(reopenedCells.nth(7).locator('.nuke-notebook-plotly-plot')).toHaveAttribute('data-plotly-status', 'ready', {
                timeout: 60_000
            });
            await expect(reopenedCells.nth(8).locator('.nuke-notebook-plotly-host')).toHaveAttribute('data-plotly-host-phase', 'poster');
            await expect(reopenedCells.nth(9).locator('.nuke-notebook-table-view table')).toContainText('row-a');
            const reopenedAnimation = reopenedCells.nth(10).locator('.nuke-notebook-animation-view');
            await expect(reopenedAnimation).toHaveAttribute('data-playback-capability', 'full', { timeout: 30_000 });
            await expect(reopenedAnimation).toHaveAttribute('data-playback-state', 'poster');
            const reopenedCanvas = reopenedAnimation.locator('canvas');
            expect((await canvasPixel(reopenedCanvas))[0]).toBeGreaterThan(180);
            await expect(reopenedCells.nth(11).locator('.nuke-notebook-mesh-view')).toHaveAttribute('data-mesh-phase', 'poster');
            const reopenedHeatmapHost = reopenedCells.nth(12).locator('.nuke-notebook-plotly-host');
            await expect(reopenedHeatmapHost).toHaveAttribute('data-plotly-host-phase', 'active');
            await expect(reopenedCells.nth(12).locator('.nuke-notebook-plotly-plot')).toHaveAttribute('data-plotly-status', 'ready', {
                timeout: 60_000
            });
            await expect(reopenedCells.nth(12).locator('.nuke-notebook-plotly-plot')).toContainText('Heatmap gate');
            assertNoExternalRequests(freshExternal, reopenLauncher.url);
            expect(filterPageErrors(pageErrors)).toEqual([]);
            expect(scanNotebookServerErrors(reopenLauncher.logs())).toEqual([]);

            // Unmount cleanup removes the animation player from the captured container.
            const playersBeforeUnmount = await page.evaluate(() => {
                const view = document.querySelector('.theia-notebook-main-container .nuke-notebook-animation-view');
                const container = view?.closest('.theia-notebook-main-container') ?? view?.closest('.nuke-notebook-results-widget');
                (window as any).__sciAnimationContainer = container;
                const registry = (globalThis as any).theia?.['nuke-notebook/lib/browser/results/notebook-animation-player-registry'];
                return container && registry ? registry.activeAnimationPlayerCount(container) : -1;
            });
            expect(playersBeforeUnmount).toBeGreaterThan(0);
            await runCommand(page, 'Close All Tabs');
            await expect
                .poll(
                    () =>
                        page.evaluate(() => {
                            const container = (window as any).__sciAnimationContainer;
                            const registry = (globalThis as any).theia?.[
                                'nuke-notebook/lib/browser/results/notebook-animation-player-registry'
                            ];
                            return container && registry ? registry.activeAnimationPlayerCount(container) : -1;
                        }),
                    { timeout: 10_000 }
                )
                .toBe(0);
        } catch (error) {
            if (error instanceof NotebookHarnessPrerequisiteError) {
                test.skip(true, error.message);
            }
            throw error;
        } finally {
            if (launcher) {
                await launcher.cleanup({ preserve: test.info().status !== test.info().expectedStatus }).catch(() => undefined);
            }
            if (reopenLauncher) {
                await reopenLauncher.cleanup({ preserve: test.info().status !== test.info().expectedStatus }).catch(() => undefined);
            }
            if (reopenWorkspace) {
                fs.rmSync(reopenWorkspace, { recursive: true, force: true });
            }
            if (target) {
                await target.cleanup().catch(() => undefined);
            }
        }
    });

    test('inspects saved images and edits Markdown images safely without external requests', async ({ page }, testInfo) => {
        test.setTimeout(420_000);
        let launcher: NotebookLauncher | undefined;
        let target: NotebookPythonTarget | undefined;
        const pageErrors = collectErrors(page);
        try {
            const preflight = preflightNotebook();
            target = await ensureNotebookPythonTarget();
            launcher = await launchNotebook({
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                pythonTargetPath: target.executable,
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    writeWorkspaceSettings(workspace, { 'nuke.notebook.interface': 'workbench', 'files.autoSave': 'off' });
                    writeRenderAssets(workspace);
                    writeNotebook(workspace, 'image-inspection.ipynb', [
                        {
                            cellType: 'markdown',
                            id: 'inspect-md',
                            source: [
                                '# Images\n\n',
                                '![relative green](plot.png) ![embedded green](attachment:plot.png) ![missing](missing.png)\n\n',
                                '![remote](https://example.invalid/remote.png)\n\n',
                                'Code: `![literal](https://example.invalid/code.png)`\n'
                            ],
                            attachments: { 'plot.png': { 'image/png': PLOT_PNG_BASE64 } }
                        },
                        {
                            cellType: 'code',
                            id: 'inspect-png-output',
                            source: 'image_output = True\n',
                            outputs: [
                                {
                                    output_type: 'display_data',
                                    metadata: {},
                                    data: {
                                        'text/plain': ['Figure fallback text for clipboard'],
                                        'image/png': PLOT_PNG_BASE64
                                    }
                                }
                            ],
                            execution_count: 1
                        },
                        {
                            cellType: 'code',
                            id: 'inspect-jpeg-output',
                            source: 'jpeg_output = True\n',
                            outputs: [
                                {
                                    output_type: 'display_data',
                                    metadata: {},
                                    data: {
                                        'text/plain': ['JPEG fallback text'],
                                        'image/jpeg': PHOTO_JPG_BASE64
                                    }
                                }
                            ],
                            execution_count: 2
                        }
                    ]);
                }
            });
            const app = launcher;
            const requests = recordRequests(page);
            await page.setViewportSize({ width: 1024, height: 820 });
            await page.goto(app.url);
            await waitForWorkbench(page, 120_000);
            await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });
            await openFileByQuickOpen(page, 'image-inspection.ipynb');
            const container = visibleNotebookContainer(page);
            await expect(container).toBeVisible({ timeout: 60_000 });
            const cells = container.locator('.theia-notebook-cell');
            await expect(cells.nth(0)).toBeVisible({ timeout: 30_000 });
            // Two valid images load; missing/remote stay inert fallbacks with alt text; no network.
            await expect(cells.nth(0).locator('.nuke-md-image-mount img')).toHaveCount(2, { timeout: 30_000 });
            await expect(cells.nth(0).locator('.nuke-md-image-fallback')).toHaveCount(2, { timeout: 30_000 });
            const missingFallback = cells.nth(0).locator('.nuke-md-image-fallback').first();
            await expect(missingFallback).toContainText('missing');
            await expect(missingFallback.getByRole('button', { name: /Retry/ })).toBeVisible();
            const remoteFallback = cells.nth(0).locator('.nuke-md-image-fallback').nth(1);
            await expect(remoteFallback).toContainText('remote');
            await expect(remoteFallback.locator('button')).toHaveCount(0);
            assertNoExternalRequests(requests, app.url);

            // Inspect PNG output: dialog controls, keyboard zoom, original-byte download and focus return.
            const pngCell = cells.nth(1);
            const inspectButton = pngCell.getByRole('button', { name: 'Inspect image' }).first();
            await inspectButton.click();
            const dialog = page.getByRole('dialog');
            await expect(dialog).toBeVisible({ timeout: 15_000 });
            await expect(dialog).toContainText('6×4 px');
            await expect(dialog.getByRole('button', { name: 'Fit' })).toBeVisible();
            await expect(dialog.getByRole('button', { name: 'Actual size' })).toBeVisible();
            await expect(dialog.getByRole('button', { name: 'Zoom in' })).toBeVisible();
            await expect(dialog.getByRole('button', { name: 'Zoom out' })).toBeVisible();
            await expect(dialog.getByRole('button', { name: 'Copy image' })).toBeVisible();
            await expect(dialog.getByRole('button', { name: 'Download original' })).toBeVisible();
            const stage = dialog.getByRole('group', { name: /viewer/ });
            await stage.focus();
            await page.keyboard.press('1');
            await expect(dialog.locator('.nuke-notebook-image-zoom')).toHaveText('100%');
            await page.keyboard.press('+');
            await expect(dialog.locator('.nuke-notebook-image-zoom')).not.toHaveText('100%');
            await page.keyboard.press('0');
            await expect(dialog.locator('.nuke-notebook-image-zoom')).toHaveText(/\d+%/);
            const pngDownload = page.waitForEvent('download', { timeout: 20_000 });
            await dialog.getByRole('button', { name: 'Download original' }).click();
            const downloadedPng = await pngDownload;
            expect(downloadedPng.suggestedFilename()).toMatch(/\.png$/);
            expect(fs.readFileSync(await downloadedPng.path())).toEqual(PLOT_PNG_BYTES);
            // Clipboard behavior: either copied or a clear denial message; notebook stays untouched.
            await dialog.getByRole('button', { name: 'Copy image' }).click();
            await expect(dialog.locator('.nuke-notebook-image-dialog-notice')).toContainText(/clipboard|Copied/i);
            await page.keyboard.press('Escape');
            await expect(dialog).toHaveCount(0, { timeout: 10_000 });
            await expect(inspectButton).toBeFocused();

            // JPEG download preserves JPEG bytes and extension.
            const jpegCell = cells.nth(2);
            await jpegCell.getByRole('button', { name: 'Inspect image' }).first().click();
            const jpegDialog = page.getByRole('dialog');
            await expect(jpegDialog).toBeVisible({ timeout: 15_000 });
            const jpegDownload = page.waitForEvent('download', { timeout: 20_000 });
            await jpegDialog.getByRole('button', { name: 'Download original' }).click();
            const downloadedJpeg = await jpegDownload;
            expect(downloadedJpeg.suggestedFilename()).toMatch(/\.jpg$/);
            expect(fs.readFileSync(await downloadedJpeg.path())).toEqual(PHOTO_JPG_BYTES);
            await page.keyboard.press('Escape');
            await expect(jpegDialog).toHaveCount(0, { timeout: 10_000 });

            // Edit Markdown: shared resolver shows images next to source; paste review embeds one undoable edit.
            const markdownCell = cells.nth(0);
            await markdownCell.locator('h1').dblclick();
            await expect(markdownCell.locator('.nuke-md-edit')).toBeVisible({ timeout: 15_000 });
            await expect(markdownCell.locator('.nuke-md-preview img')).toHaveCount(2, { timeout: 30_000 });
            await expect(markdownCell.getByRole('button', { name: 'Image', exact: true })).toBeVisible();
            await markdownCell.locator('.monaco-editor').first().click();
            const beforeSource = (await markdownCell.locator('.view-lines').innerText()).replace(/\u00a0/g, ' ');
            // Paste a PNG File through the real clipboard event path without touching developer clipboard.
            await markdownCell
                .locator('.monaco-editor')
                .first()
                .evaluate((editor) => {
                    const bytes = Uint8Array.from(
                        atob('iVBORw0KGgoAAAANSUhEUgAAAAYAAAAECAYAAACtBE5DAAAAFUlEQVR4nGNk2MLwnwELYMImSJ4EAKZ8AbuDlIKpAAAAAElFTkSuQmCC'),
                        (c) => c.charCodeAt(0)
                    );
                    const file = new File([bytes], 'pasted-diagram.png', { type: 'image/png' });
                    const transfer = new DataTransfer();
                    transfer.items.add(file);
                    const target = editor.querySelector('textarea') ?? editor;
                    target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
                });
            const review = page.getByRole('dialog');
            await expect(review).toBeVisible({ timeout: 20_000 });
            await expect(review).toContainText('Insert image');
            await expect(review.getByLabel(/Alt text/i)).toBeVisible();
            await expect(review.getByText('Embed a copy')).toBeVisible();
            await review.getByRole('button', { name: 'Cancel' }).click();
            await expect(review).toHaveCount(0, { timeout: 10_000 });
            // Paste again and confirm with Insert.
            await markdownCell
                .locator('.monaco-editor')
                .first()
                .evaluate((editor) => {
                    const bytes = Uint8Array.from(
                        atob('iVBORw0KGgoAAAANSUhEUgAAAAYAAAAECAYAAACtBE5DAAAAFUlEQVR4nGNk2MLwnwELYMImSJ4EAKZ8AbuDlIKpAAAAAElFTkSuQmCC'),
                        (c) => c.charCodeAt(0)
                    );
                    const file = new File([bytes], 'pasted-diagram.png', { type: 'image/png' });
                    const transfer = new DataTransfer();
                    transfer.items.add(file);
                    const target = editor.querySelector('textarea') ?? editor;
                    target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
                });
            const insertReview = page.getByRole('dialog');
            await expect(insertReview).toBeVisible({ timeout: 20_000 });
            const altInput = insertReview.getByLabel(/Alt text/i);
            await altInput.fill('Pasted green diagram');
            await insertReview.getByRole('button', { name: 'Insert' }).click();
            await expect(insertReview).toHaveCount(0, { timeout: 10_000 });
            await expect
                .poll(async () => (await markdownCell.locator('.view-lines').innerText()).replace(/\u00a0/g, ' '), { timeout: 15_000 })
                .toContain('attachment:');
            await expect
                .poll(async () => (await markdownCell.locator('.view-lines').innerText()).replace(/\u00a0/g, ' '), { timeout: 15_000 })
                .toContain('Pasted green diagram');
            await runCommand(page, 'Undo');
            await expect.poll(async () => await markdownCell.innerText(), { timeout: 15_000 }).not.toContain('Pasted green diagram');
            await expect(markdownCell.locator('.nuke-md-edit')).toHaveCount(0);
            expect(beforeSource).toContain('relative green');
            // Save remains a standard notebook with the original attachment preserved.
            await saveNotebook(page);
            const saved = readNotebookFile(app.workspace, 'image-inspection.ipynb');
            expect(saved.cells[0].attachments?.['plot.png']?.['image/png']).toBe(PLOT_PNG_BASE64);
            assertNoExternalRequests(requests, app.url);
            expect(filterPageErrors(pageErrors)).toEqual([]);
            expect(scanNotebookServerErrors(app.logs())).toEqual([]);
        } catch (error) {
            if (error instanceof NotebookHarnessPrerequisiteError) {
                test.skip(true, error.message);
            }
            throw error;
        } finally {
            if (launcher) {
                await launcher.cleanup({ preserve: test.info().status !== test.info().expectedStatus }).catch(() => undefined);
            }
            if (target) {
                await target.cleanup().catch(() => undefined);
            }
        }
    });
});
