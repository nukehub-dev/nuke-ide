import { expect, test, type Locator, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { collectErrors, openFileByQuickOpen, waitForWorkbench, warmQuickOpen } from './helpers';

/**
 * Browser coverage for the static VMEC equilibrium viewer expansion:
 * spatial section sweep playback, composite equilibrium figure export, and
 * interior magnetic-field surface selection/legend/cut highlight. Uses only
 * ordinary DOM controls, keyboard events and the committed
 * wout fixtures with canonical bmnc/xm_nyq/xn_nyq field variables.
 */

test.setTimeout(240_000);
test.describe.configure({ mode: 'serial' });

const THREE_PERIOD_FIXTURE = 'wout_three_period.nc';
const FIXTURES_DIRECTORY = path.join(process.cwd(), 'tests/ui/fixtures');
const PERIOD_DEGREES = 120;
const ROOT_SELECTOR = '.openmc-output-viewer-container.wout-viewer';

interface WoutRpcTracker {
    readonly loadWout: () => number;
    readonly loadWoutField: () => number;
}

function severe(errors: readonly string[]): string[] {
    return errors.filter(
        (error) =>
            !error.includes('l10n') &&
            !error.includes('localization bundles') &&
            !error.includes('INVALID tab') &&
            !(
                error.includes('plugin-host ERROR') &&
                error.includes('DeprecationWarning') &&
                (error.includes('[DEP0205]') || error.includes('[DEP0040]'))
            )
    );
}

function fixturePath(name: string): string {
    return path.join(FIXTURES_DIRECTORY, name);
}

function skipForMissingFixture(name: string, purpose: string): void {
    test.skip(!fs.existsSync(fixturePath(name)), `Missing fixture tests/ui/fixtures/${name}; needed to verify ${purpose}.`);
}

function trackWoutRpcRequests(page: Page): WoutRpcTracker {
    let loadWoutCalls = 0;
    let loadWoutFieldCalls = 0;
    page.on('websocket', (socket) => {
        socket.on('framesent', ({ payload }) => {
            try {
                const text = payload.toString();
                const fieldMatches = text.match(/\bloadWoutField\b/g);
                if (fieldMatches) {
                    loadWoutFieldCalls += fieldMatches.length;
                }
                const baseMatches = text.replace(/\bloadWoutField\b/g, '').match(/\bloadWout\b/g);
                if (baseMatches) {
                    loadWoutCalls += baseMatches.length;
                }
            } catch {
                // Binary frames cannot carry the JSON-RPC method name.
            }
        });
    });
    return { loadWout: () => loadWoutCalls, loadWoutField: () => loadWoutFieldCalls };
}

async function prepareTheme(page: Page, theme: 'dark' | 'light'): Promise<void> {
    const themeId = theme === 'dark' ? 'nukeide-dark' : 'nukeide-light';
    const label = theme === 'dark' ? 'Dark' : 'Light';
    await page.addInitScript(
        ({ id, name }) => {
            localStorage.setItem('theme', id);
            localStorage.setItem('nuke-theme', JSON.stringify({ id, label: name }));
        },
        { id: themeId, name: label }
    );
}

async function gotoNotebookReadyWorkspace(page: Page): Promise<void> {
    await page.goto('/');
    await waitForWorkbench(page);
    await warmQuickOpen(page);
}

function woutRoot(page: Page, sourceName?: string): Locator {
    const roots = page.locator(ROOT_SELECTOR);
    return sourceName ? roots.filter({ has: page.locator('.wout-source-name', { hasText: sourceName }) }).last() : roots.last();
}

function woutErrorPanel(root: Locator): Locator {
    return root.locator('.openmc-output-viewer-status.error, .wout-error, .wout-error-panel').first();
}

function isBackendDependencyUnavailable(message: string): boolean {
    const text = message.replace(/\s+/g, ' ');
    return (
        /(?:missing|requires?|install|not installed|not available|unavailable).{0,140}(?:netcdf4|numpy|\bvtk\b)/i.test(text) ||
        /(?:netcdf4|numpy|\bvtk\b).{0,140}(?:missing|required|not installed|not available|unavailable|install)/i.test(text)
    );
}

async function openWoutFile(page: Page, sourceName: string): Promise<Locator> {
    await openFileByQuickOpen(page, sourceName);
    const root = woutRoot(page, sourceName);
    await expect(root).toBeVisible({ timeout: 60_000 });
    return root;
}

async function waitForWoutGeometry(root: Locator): Promise<Locator> {
    const canvas = root.locator('.openmc-output-viewer-viewarea canvas').first();
    const error = woutErrorPanel(root);
    await expect(canvas.or(error).first()).toBeVisible({ timeout: 120_000 });
    if (await error.isVisible().catch(() => false)) {
        const message = ((await error.innerText()) ?? '').trim();
        if (isBackendDependencyUnavailable(message)) {
            test.skip(true, `WOUT backend dependencies unavailable: ${message.slice(0, 240)}`);
        }
        throw new Error(`WOUT viewer failed to load: ${message}`);
    }
    await expect(canvas).toBeVisible({ timeout: 30_000 });
    await expect(root.locator('.openmc-output-viewer-status.error, .wout-error')).toHaveCount(0);
    return canvas;
}

async function openReadyWout(page: Page, sourceName: string): Promise<{ readonly root: Locator; readonly canvas: Locator }> {
    const root = await openWoutFile(page, sourceName);
    const canvas = await waitForWoutGeometry(root);
    await expect(root.locator('.wout-source-name')).toHaveText(sourceName);
    await expect(root.locator('.wout-contour-chart')).toBeVisible();
    await expect(root.locator('.wout-contour-curve')).toHaveCount(4);
    await expect(root.locator('.wout-profiles')).toBeVisible();
    return { root, canvas };
}

function sectionSlider(root: Locator): Locator {
    return root.getByRole('slider', { name: 'Section angle' });
}

function angleSpinbutton(root: Locator): Locator {
    return root.getByRole('spinbutton', { name: 'Section angle in degrees' });
}

function parseDegreeValue(text: string): number {
    const degree = /(-?\d+(?:\.\d+)?)\s*°/u.exec(text);
    if (degree) {
        return Number(degree[1]);
    }
    const number = /-?\d+(?:\.\d+)?/.exec(text.replace(/,/g, ''));
    if (!number) {
        throw new Error(`Expected a numeric degree value in "${text}"`);
    }
    return Number(number[0]);
}

async function readSectionLabel(root: Locator): Promise<string> {
    return ((await root.locator('.wout-section-label').innerText()) ?? '').replace(/\s+/g, ' ').trim();
}

async function readSectionAngle(root: Locator): Promise<number> {
    return parseDegreeValue(await readSectionLabel(root));
}

async function setNumericAngle(root: Locator, degrees: number, applyWith: 'enter' | 'blur' = 'enter'): Promise<void> {
    const input = angleSpinbutton(root);
    await input.fill(String(degrees));
    if (applyWith === 'enter') {
        await input.press('Enter');
    } else {
        await input.blur();
    }
    await expect(root.locator('.openmc-output-viewer-status.error, .wout-error')).toHaveCount(0);
}

async function expectAngleReadout(root: Locator, expectedDegrees: number): Promise<void> {
    await expect.poll(() => readSectionAngle(root), { timeout: 10_000 }).toBe(expectedDegrees);
    await expect(root.locator('.wout-section-label')).toHaveText(new RegExp(`Section\\s+${expectedDegrees}\\s*°`));
}

async function contourPaths(root: Locator): Promise<string[]> {
    const curves = root.locator('.wout-contour-chart .wout-contour-curve');
    await expect(curves).toHaveCount(4);
    const paths = await curves.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('d') ?? ''));
    for (const d of paths) {
        expect(d.trim().length, 'contour path must have geometry').toBeGreaterThan(0);
        expect(/z\s*$/i.test(d.trim()), `contour path must close: ${d.slice(0, 80)}`).toBe(true);
    }
    return paths;
}

async function waitForFieldSurfaceLegend(root: Locator, timeout = 60_000): Promise<Locator> {
    const legend = root.locator('.wout-field-legend');
    const error = root.locator('.wout-field-error');
    await expect(legend.or(error).first()).toBeVisible({ timeout });
    if (await error.isVisible().catch(() => false)) {
        const message = ((await error.innerText()) ?? '').replace(/\s+/g, ' ').trim();
        throw new Error(`WOUT field surface failed to load: ${message}`);
    }
    await expect(legend).toBeVisible({ timeout: 30_000 });
    return legend;
}

function pngDimensions(buffer: Buffer): { readonly width: number; readonly height: number } {
    if (buffer.length < 24 || buffer.toString('ascii', 1, 4) !== 'PNG') {
        throw new Error('Expected a PNG image');
    }
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

async function assertDownloadedFigurePng(download: import('@playwright/test').Download, expectedHeightMin = 1600): Promise<void> {
    const filename = download.suggestedFilename();
    expect(filename).toMatch(/^wout_three_period\.nc-step18-30deg-nfp3-\d{8}-\d{6}(?:-\d+)?\.png$/);
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-wout-figure-'));
    try {
        const savedPath = path.join(tempDir, filename);
        await download.saveAs(savedPath);
        const buffer = fs.readFileSync(savedPath);
        const image = pngDimensions(buffer);
        expect(image.width).toBe(2400);
        expect(image.height).toBeGreaterThanOrEqual(expectedHeightMin);
        expect(image.height).toBeLessThanOrEqual(6000);
        expect(buffer.length).toBeGreaterThan(10_000);
    } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
}

test('sweeps sections with Play/Pause, speed, loop, live-region and reduced-motion behavior without backend RPCs', async ({ page }) => {
    skipForMissingFixture(THREE_PERIOD_FIXTURE, 'spatial section sweep playback controls');
    const errors = collectErrors(page);
    const rpc = trackWoutRpcRequests(page);
    await gotoNotebookReadyWorkspace(page);
    const { root, canvas } = await openReadyWout(page, THREE_PERIOD_FIXTURE);
    const rpcAfterOpen = { loadWout: rpc.loadWout(), loadWoutField: rpc.loadWoutField() };
    expect(rpcAfterOpen.loadWout).toBeGreaterThanOrEqual(1);
    expect(rpcAfterOpen.loadWoutField).toBe(0);

    const playbackState = root.locator('.wout-playback-state');
    const playbackAnnouncement = root.locator('.wout-playback-announcement');
    const angleAnnouncement = root.locator('.wout-section-controls > .wout-announcement');
    const playButton = root.locator('.wout-playback-button.wout-playback-play');
    const pauseButton = root.locator('.wout-playback-button.wout-playback-pause');
    const speedHalf = root.locator('.wout-playback-speed-0-5');
    const speedOne = root.locator('.wout-playback-speed-1');
    const speedTwo = root.locator('.wout-playback-speed-2');
    const loopInput = root.locator('.wout-playback-loop-input');

    await expect(playbackState).toHaveText('Paused');
    await expect(playButton).toHaveText('Play section');
    await expect(pauseButton).toHaveText('Pause');
    expect(await playButton.getAttribute('aria-pressed')).toBeNull();
    expect(await pauseButton.getAttribute('aria-pressed')).toBeNull();
    await expect(root.locator('.wout-playback-speed')).toHaveCount(3);
    expect(await root.locator('.wout-playback-speed').allTextContents()).toEqual(['0.5×', '1×', '2×']);
    await expect(speedHalf).toHaveAttribute('aria-pressed', 'false');
    await expect(speedOne).toHaveAttribute('aria-pressed', 'true');
    await expect(speedTwo).toHaveAttribute('aria-pressed', 'false');
    await expect(loopInput).toBeVisible();
    await expect(loopInput).not.toBeChecked();
    await expect(playbackAnnouncement).toHaveAttribute('role', 'status');
    await expect(playbackAnnouncement).toHaveAttribute('aria-live', 'polite');
    await expect(playbackAnnouncement).toContainText('Sweep paused.');
    await expect(angleAnnouncement).toHaveAttribute('role', 'status');
    await expect(angleAnnouncement).toHaveAttribute('aria-live', 'polite');
    await expect(angleAnnouncement).toHaveAttribute('aria-atomic', 'true');

    await playButton.click();
    await expect(playbackState).toHaveText('Playing');
    await expect(playbackAnnouncement).toContainText('Playing spatial section sweep at 1× from section 0 degrees.');
    await expect(angleAnnouncement).toHaveAttribute('aria-live', 'off');
    expect(await angleAnnouncement.getAttribute('role')).toBeNull();
    expect(await angleAnnouncement.getAttribute('aria-atomic')).toBeNull();

    // Sample rendered section labels inside the page so Playwright round-trip
    // latency cannot miss rendered cuts or stretch the observation window.
    // Headless software WebGL can stall the first frames, so allow a generous
    // observation window while still bounding the unique cuts by sweep rate.
    const sampledAngles = new Set<number>();
    const sampledTexts = await page.evaluate(async () => {
        const roots = Array.from(document.querySelectorAll('.openmc-output-viewer-container.wout-viewer'));
        const viewer = roots[roots.length - 1];
        const seen = new Set<string>();
        const started = performance.now();
        await new Promise<void>((resolve) => {
            const timer = window.setInterval(() => {
                const text = (viewer?.querySelector('.wout-section-label')?.textContent ?? '').replace(/\s+/g, ' ').trim();
                if (text) {
                    seen.add(text);
                }
                if (performance.now() - started >= 2400) {
                    window.clearInterval(timer);
                    resolve();
                }
            }, 25);
        });
        return Array.from(seen);
    });
    for (const text of sampledTexts) {
        sampledAngles.add(parseDegreeValue(text));
    }
    sampledAngles.add(await readSectionAngle(root));
    await expect(playbackState).toHaveText('Playing');
    expect(sampledAngles.size, '1x sweep must advance through multiple distinct sections').toBeGreaterThanOrEqual(2);
    expect(sampledAngles.size, 'observed step count must stay bounded by the 12 steps/s 1x sweep').toBeLessThanOrEqual(40);
    for (const angle of sampledAngles) {
        expect(angle).toBeGreaterThanOrEqual(0);
        expect(angle).toBeLessThanOrEqual(PERIOD_DEGREES);
    }
    expect(rpc.loadWout(), 'playback must not request geometry conversion').toBe(rpcAfterOpen.loadWout);
    expect(rpc.loadWoutField(), 'playback must not request field data').toBe(rpcAfterOpen.loadWoutField);

    await pauseButton.click();
    await expect(playbackState).toHaveText('Paused');
    await expect(playbackAnnouncement).toHaveText(/^Sweep paused at section [\d.]+ degrees\.$/);
    await expect(angleAnnouncement).toHaveAttribute('role', 'status');
    await expect(angleAnnouncement).toHaveAttribute('aria-live', 'polite');
    await expect(angleAnnouncement).toHaveAttribute('aria-atomic', 'true');

    // Keyboard stepping pauses an active sweep before applying the manual step.
    await playButton.click();
    await expect(playbackState).toHaveText('Playing');
    await sectionSlider(root).focus();
    await expect(sectionSlider(root)).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(playbackState).toHaveText('Paused');
    await expect(playbackAnnouncement).toHaveText(/Sweep paused for manual section stepping at section [\d.]+ degrees\./);

    // Focusing the numeric angle input also pauses an active sweep.
    await playButton.click();
    await expect(playbackState).toHaveText('Playing');
    await angleSpinbutton(root).focus();
    await expect(angleSpinbutton(root)).toBeFocused();
    await expect(playbackState).toHaveText('Paused');
    await expect(playbackAnnouncement).toHaveText(/Sweep paused for manual section stepping at section [\d.]+ degrees\./);

    // Losing window focus pauses the sweep and announces the inactive reason.
    await playButton.click();
    await expect(playbackState).toHaveText('Playing');
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await expect(playbackState).toHaveText('Paused');
    await expect(playbackAnnouncement).toHaveText(/Sweep paused because the editor is inactive at section [\d.]+ degrees\./);

    await speedHalf.click();
    await expect(speedHalf).toHaveAttribute('aria-pressed', 'true');
    await expect(speedOne).toHaveAttribute('aria-pressed', 'false');
    await expect(playbackAnnouncement).toHaveText('Sweep speed 0.5×.');
    await speedTwo.click();
    await expect(speedTwo).toHaveAttribute('aria-pressed', 'true');
    await expect(speedHalf).toHaveAttribute('aria-pressed', 'false');
    await expect(playbackAnnouncement).toHaveText('Sweep speed 2×.');
    await loopInput.check();
    await expect(loopInput).toBeChecked();
    await expect(playbackAnnouncement).toHaveText('Loop on: endpoint holds one step then returns to zero.');

    // Starting near the end of the field period exercises endpoint hold and loop restart quickly at 2x.
    await setNumericAngle(root, 115, 'enter');
    await expectAngleReadout(root, 115);
    await playButton.click();
    await expect(playbackState).toHaveText('Playing');
    await expect(playbackAnnouncement).toHaveText(/Loop restarted at section 0 degrees\./, { timeout: 20_000 });
    await expect(playbackState).toHaveText('Playing');
    await pauseButton.click();
    await expect(playbackState).toHaveText('Paused');

    // Play from the endpoint replays from zero at the selected speed.
    await speedHalf.click();
    await expect(speedHalf).toHaveAttribute('aria-pressed', 'true');
    await setNumericAngle(root, 120, 'enter');
    await expectAngleReadout(root, 120);
    await playButton.click();
    await expect(playbackState).toHaveText('Playing');
    await expect(playbackAnnouncement).toHaveText(/Replaying spatial section sweep at 0\.5× from section 0 degrees\./);
    await pauseButton.click();
    await expect(playbackState).toHaveText('Paused');

    // Reduced motion pauses on preference change but still allows an explicit Play.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(playbackAnnouncement).toHaveText(
        /Reduced motion preference on: manual stepping available; use Play for an explicit sweep\./
    );
    await expect(root.locator('.wout-playback-controls')).toHaveAttribute(
        'aria-label',
        'Spatial section sweep controls (reduced motion: explicit Play)'
    );
    await expect(playbackState).toHaveText('Paused');
    const angleBeforeReducedPlay = await readSectionAngle(root);
    await playButton.click();
    await expect(playbackState).toHaveText('Playing');
    await expect(playbackAnnouncement).toHaveText(/Playing spatial section sweep .* Explicit start with reduced motion preference\./);
    await expect.poll(() => readSectionAngle(root), { timeout: 10_000 }).not.toBe(angleBeforeReducedPlay);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await expect(playbackState).toHaveText('Paused');
    await expect(playbackAnnouncement).toHaveText(/Motion preference changed: sweep paused at section [\d.]+ degrees\./);
    await expect(root.locator('.wout-playback-controls')).toHaveAttribute('aria-label', 'Spatial section sweep controls');
    await expect(angleAnnouncement).toHaveAttribute('role', 'status');
    await expect(angleAnnouncement).toHaveAttribute('aria-live', 'polite');

    expect(rpc.loadWout(), 'playback must not request geometry conversion').toBe(rpcAfterOpen.loadWout);
    expect(rpc.loadWoutField(), 'playback must not request field data').toBe(rpcAfterOpen.loadWoutField);
    await expect(canvas).toBeVisible();
    expect(severe(errors), `console/page errors:\n${severe(errors).join('\n')}`).toEqual([]);
});

test('exports a composite equilibrium figure PNG in the light theme with stable viewer state and status', async ({ page }) => {
    skipForMissingFixture(THREE_PERIOD_FIXTURE, 'composite equilibrium figure export');
    const errors = collectErrors(page);
    await prepareTheme(page, 'light');
    await gotoNotebookReadyWorkspace(page);
    await expect
        .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--theia-editor-background').trim()))
        .toBe('#fdfcf9');
    const { root, canvas } = await openReadyWout(page, THREE_PERIOD_FIXTURE);
    await setNumericAngle(root, 30, 'enter');
    await expectAngleReadout(root, 30);

    const trigger = root.locator('.viewer-export-trigger');
    await expect(trigger).toHaveAttribute('aria-label', 'Export screenshot options');
    await trigger.click();
    const popover = root.locator('.viewer-export-popover');
    await expect(popover).toBeVisible({ timeout: 30_000 });
    await expect(popover).toHaveAttribute('role', 'dialog');
    await expect(popover).toHaveAttribute('aria-label', 'Screenshot export options');
    const figureButton = popover.locator('.viewer-export-extra-action.viewer-export-equilibrium-figure');
    await expect(figureButton).toBeVisible();
    await expect(figureButton).toHaveText('Export equilibrium figure');

    const downloadPromise = page.waitForEvent('download', { timeout: 90_000 });
    await figureButton.click();
    await expect(popover).toHaveCount(0);
    const download = await downloadPromise;
    await assertDownloadedFigurePng(download, 1600);

    const status = root.locator('.wout-figure-status');
    await expect(status).toBeVisible({ timeout: 30_000 });
    await expect(status).toHaveText(`Exported ${download.suggestedFilename()}`);
    await expect(status).toHaveAttribute('role', 'status');
    await expect(status).not.toHaveClass(/wout-figure-error/);
    await expect(status).not.toHaveAttribute('aria-busy', 'true');
    await expect(root.locator('.wout-figure-error')).toHaveCount(0);
    await expectAngleReadout(root, 30);
    expect(await contourPaths(root)).toHaveLength(4);
    await expect(canvas).toBeVisible();
    await expect(root.locator('.openmc-output-viewer-status.error, .wout-error')).toHaveCount(0);
    expect(severe(errors), `console/page errors:\n${severe(errors).join('\n')}`).toEqual([]);
});

test('loads interior magnetic-field surfaces on demand, caches across boundary switches, highlights the R-Z cut and exports an active-field figure', async ({
    page
}) => {
    skipForMissingFixture(THREE_PERIOD_FIXTURE, 'interior magnetic-field surfaces');
    const errors = collectErrors(page);
    const rpc = trackWoutRpcRequests(page);
    await prepareTheme(page, 'dark');
    await gotoNotebookReadyWorkspace(page);
    await expect
        .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--theia-editor-background').trim()))
        .toBe('#1e1e1e');
    const { root, canvas } = await openReadyWout(page, THREE_PERIOD_FIXTURE);
    const rpcAfterOpen = { loadWout: rpc.loadWout(), loadWoutField: rpc.loadWoutField() };
    expect(rpcAfterOpen.loadWout).toBeGreaterThanOrEqual(1);
    expect(rpcAfterOpen.loadWoutField).toBe(0);

    const select = root.locator('.wout-field-select');
    await expect(root.locator('.wout-field-controls')).toBeVisible();
    await expect(select).toBeVisible();
    await expect(select).toHaveAttribute('aria-label', 'Field surface');
    await expect(select).toHaveValue('boundary');
    const optionValues = await select
        .locator('option')
        .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value));
    const optionLabels = await select.locator('option').allTextContents();
    expect(optionValues).toEqual(['boundary', '1', '2', '4']);
    expect(optionLabels).toEqual(['Boundary', 's = 0.125 · row 1', 's = 0.25 · row 2', 's = 0.5 · row 4']);
    await expect(root.locator('.wout-field-legend')).toHaveCount(0);
    await expect(root.locator('.wout-field-cut-label')).toHaveCount(0);
    await expect(root.locator('.wout-field-status')).toHaveCount(0);
    await expect(root.locator('.wout-field-error')).toHaveCount(0);
    await expect(root.locator('.wout-contour-curve')).toHaveCount(4);
    await expect(root.locator('.wout-contour-field-surface')).toHaveCount(0);

    await select.selectOption('1');
    const legend = await waitForFieldSurfaceLegend(root);
    await expect(select).toHaveValue('1');
    await expect(root).toContainText('VMEC interior |B| · Level 1 · s = 0.125 · row 1');
    await expect.poll(() => rpc.loadWoutField(), { timeout: 10_000 }).toBe(1);
    await expect(root.locator('.wout-field-status')).toHaveCount(0);
    await expect(root.locator('.wout-field-error')).toHaveCount(0);
    await expect(legend.locator('.wout-field-surface-label')).toHaveText('Selected surface: s = 0.125 · row 1');
    const cutLabel = root.locator('.wout-field-cut-label');
    await expect(cutLabel).toBeVisible();
    await expect(cutLabel).toHaveText('Selected surface: s = 0.125 · row 1');
    const minLabel = legend.locator('.wout-field-range-min');
    const maxLabel = legend.locator('.wout-field-range-max');
    await expect(minLabel).toHaveText(/^min -?\d+(?:\.\d+)?(?:e[+-]?\d+)? T$/);
    await expect(maxLabel).toHaveText(/^max -?\d+(?:\.\d+)?(?:e[+-]?\d+)? T$/);
    const minValue = Number(/^min (.+) T$/.exec((await minLabel.innerText()).trim())?.[1]);
    const maxValue = Number(/^max (.+) T$/.exec((await maxLabel.innerText()).trim())?.[1]);
    expect(Number.isFinite(minValue)).toBe(true);
    expect(Number.isFinite(maxValue)).toBe(true);
    expect(minValue).toBeLessThanOrEqual(maxValue);
    await expect(legend.locator('.wout-field-meta')).toHaveText('Interpolation: linear half-grid · Unit: T');
    await expect(legend.locator('.wout-field-constant')).toHaveCount(0);
    const gradient = legend.locator('.wout-field-gradient');
    await expect(gradient).toHaveAttribute('role', 'img');
    await expect(gradient).toHaveAttribute('aria-label', /^Viridis color scale from min .+ T to max .+ T$/);
    await expect(gradient).toHaveCSS('background-image', /linear-gradient/);
    const fieldContour = root.locator('.wout-contour-curve.wout-contour-field-surface');
    await expect(fieldContour).toHaveCount(1);
    await expect(fieldContour).toHaveAttribute('data-level', '1');
    await expect(fieldContour).toHaveAttribute('data-field-surface', 'true');
    await expect(root.locator('.wout-contour-curve')).toHaveCount(4);

    // Selecting another interior surface reuses the cached field data.
    await select.selectOption('2');
    await expect(legend.locator('.wout-field-surface-label')).toHaveText('Selected surface: s = 0.25 · row 2');
    await expect(cutLabel).toHaveText('Selected surface: s = 0.25 · row 2');
    await expect(root.locator('.wout-contour-curve.wout-contour-field-surface')).toHaveCount(1);
    await expect(root.locator('.wout-contour-curve.wout-contour-field-surface')).toHaveAttribute('data-level', '2');
    expect(rpc.loadWoutField(), 'reselecting an interior surface must reuse the cached field API').toBe(1);

    // Boundary restores the original contour/legend presentation without clearing the cache.
    await select.selectOption('boundary');
    await expect(root.locator('.wout-field-legend')).toHaveCount(0);
    await expect(root.locator('.wout-field-cut-label')).toHaveCount(0);
    await expect(root.locator('.wout-contour-field-surface')).toHaveCount(0);
    await expect(root.locator('.wout-contour-curve')).toHaveCount(4);
    await expect(select).toHaveValue('boundary');
    expect(rpc.loadWoutField(), 'switching to Boundary must not issue a new field request').toBe(1);

    await select.selectOption('1');
    const cachedLegend = await waitForFieldSurfaceLegend(root);
    await expect(cachedLegend.locator('.wout-field-surface-label')).toHaveText('Selected surface: s = 0.125 · row 1');
    await expect(root.locator('.wout-contour-curve.wout-contour-field-surface')).toHaveAttribute('data-level', '1');
    await expect(root.locator('.wout-field-status')).toHaveCount(0);
    expect(rpc.loadWoutField(), 'returning to a previously loaded surface must reuse the cache').toBe(1);

    await setNumericAngle(root, 30, 'enter');
    await expectAngleReadout(root, 30);
    await expect(root.locator('.wout-field-legend')).toBeVisible();
    const trigger = root.locator('.viewer-export-trigger');
    await trigger.click();
    const popover = root.locator('.viewer-export-popover');
    await expect(popover).toBeVisible({ timeout: 30_000 });
    const figureButton = popover.locator('.viewer-export-extra-action.viewer-export-equilibrium-figure');
    await expect(figureButton).toBeVisible();
    await expect(figureButton).toHaveText('Export equilibrium figure');
    const downloadPromise = page.waitForEvent('download', { timeout: 90_000 });
    await figureButton.click();
    await expect(popover).toHaveCount(0);
    const download = await downloadPromise;
    await assertDownloadedFigurePng(download, 1600);

    const status = root.locator('.wout-figure-status');
    await expect(status).toBeVisible({ timeout: 30_000 });
    await expect(status).toHaveText(`Exported ${download.suggestedFilename()}`);
    await expect(status).toHaveAttribute('role', 'status');
    await expect(status).not.toHaveClass(/wout-figure-error/);
    await expect(root.locator('.wout-figure-error')).toHaveCount(0);
    await expect(root.locator('.wout-field-error')).toHaveCount(0);
    await expect(root.locator('.wout-field-legend')).toBeVisible();
    await expect(root.locator('.wout-field-surface-label')).toHaveText('Selected surface: s = 0.125 · row 1');
    await expect(root.locator('.wout-contour-curve.wout-contour-field-surface')).toHaveAttribute('data-level', '1');
    await expectAngleReadout(root, 30);
    expect(await contourPaths(root)).toHaveLength(4);
    await expect(canvas).toBeVisible();
    expect(rpc.loadWoutField(), 'figure export must not reload field data').toBe(1);
    expect(rpc.loadWout(), 'field selection and figure export must not reload geometry conversion').toBe(rpcAfterOpen.loadWout);
    expect(severe(errors), `console/page errors:\n${severe(errors).join('\n')}`).toEqual([]);
});
