import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { closeAllEditors, collectErrors, openFileByQuickOpen, waitForWorkbench, warmQuickOpen } from './helpers';

/**
 * Equilibrium viewer browser coverage for symmetric VMEC `wout*.nc` files.
 *
 * Uses the committed analytic fixtures under tests/ui/fixtures: a one-period
 * circular equilibrium with no optional profiles and a three-period
 * non-axisymmetric equilibrium with rotational-transform and pressure
 * profiles. The physical workspace settings select the scientific conda
 * environment that provides netCDF4, NumPy and VTK for backend conversion.
 *
 * All interactions use ordinary DOM controls, keyboard events and canvas
 * pointer gestures; no private application hooks are installed.
 */

test.setTimeout(240_000);

const THREE_PERIOD_FIXTURE = 'wout_three_period.nc';
const CIRCLE_FIXTURE = 'wout_circle.nc';
const INVALID_FIXTURE = 'wout_invalid.nc';
const ASYMMETRIC_FIXTURE = 'wout_asymmetric.nc';
const NONCONVERGED_FIXTURE = 'wout_nonconverged.nc';
const UNRELATED_NETCDF_FIXTURE = 'not_wout.nc';
const FIXTURES_DIRECTORY = path.join(process.cwd(), 'tests/ui/fixtures');
const PERIOD_DEGREES = 120;
const STEPS_PER_PERIOD = 72;
const ROOT_SELECTOR = '.openmc-output-viewer-container.wout-viewer';

interface CubeSlotState {
    readonly transform: string;
    readonly zIndex: string;
    readonly opacity: string;
}

interface ChartTickState {
    readonly value: number;
    readonly x: number;
    readonly y: number;
}

interface ChartState {
    readonly labels: readonly string[];
    readonly ticks: readonly ChartTickState[];
    readonly viewBox: string;
}

interface ProfileState {
    readonly text: string;
    readonly numbers: readonly number[];
    readonly plottedCount: number;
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

function fixtureExists(name: string): boolean {
    return fs.existsSync(fixturePath(name));
}

function skipForMissingFixture(name: string, purpose: string): void {
    test.skip(!fixtureExists(name), `Missing fixture tests/ui/fixtures/${name}; needed to verify ${purpose}.`);
}

function trackLoadWoutRequests(page: Page): { count: () => number } {
    let calls = 0;
    page.on('websocket', (socket) => {
        socket.on('framesent', ({ payload }) => {
            try {
                const matches = payload.toString().match(/\bloadWout\b/g);
                if (matches) {
                    calls += matches.length;
                }
            } catch {
                // Binary frames cannot carry the JSON-RPC method name.
            }
        });
    });
    return { count: () => calls };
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

async function waitForWoutError(root: Locator): Promise<{ readonly panel: Locator; readonly text: string }> {
    const panel = woutErrorPanel(root);
    await expect(panel).toBeVisible({ timeout: 120_000 });
    const text = ((await panel.innerText()) ?? '').replace(/\s+/g, ' ').trim();
    if (isBackendDependencyUnavailable(text)) {
        test.skip(true, `WOUT backend dependencies unavailable: ${text.slice(0, 240)}`);
    }
    return { panel, text };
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

async function readMarkerAngle(root: Locator): Promise<number> {
    return parseDegreeValue(await root.locator('.wout-marker-readout').innerText());
}

async function readNumericDegrees(root: Locator): Promise<number> {
    return Number((await angleSpinbutton(root).inputValue()).replace(/,/g, ''));
}

async function readSliderAccessibleDegrees(root: Locator): Promise<number> {
    return sectionSlider(root).evaluate((element) => {
        const input = element as HTMLInputElement;
        const ariaText = element.getAttribute('aria-valuetext') ?? '';
        const degreeMatch = /(-?\d+(?:\.\d+)?)\s*°/.exec(ariaText);
        if (degreeMatch) {
            return Number(degreeMatch[1]);
        }
        const ariaNow = element.getAttribute('aria-valuenow');
        const raw = ariaNow !== null && ariaNow !== '' ? Number(ariaNow) : Number(input.value);
        const ariaMax = element.getAttribute('aria-valuemax');
        const max = ariaMax !== null && ariaMax !== '' ? Number(ariaMax) : Number(input.max);
        const ariaMin = element.getAttribute('aria-valuemin');
        const min = ariaMin !== null && ariaMin !== '' ? Number(ariaMin) : Number(input.min);
        const lower = Number.isFinite(min) ? min : 0;
        if (Number.isFinite(raw) && Number.isFinite(max) && Math.abs(max - 72) < 1e-6) {
            return ((raw - lower) * 120) / (max - lower);
        }
        return raw;
    });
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

function pathNumbers(d: string): number[] {
    return (d.match(/-?\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi) ?? []).map(Number);
}

function expectPathsEquivalent(left: readonly string[], right: readonly string[], tolerance = 1e-3): void {
    expect(right).toHaveLength(left.length);
    for (let index = 0; index < left.length; index += 1) {
        const a = pathNumbers(left[index]);
        const b = pathNumbers(right[index]);
        expect(b.length, `curve ${index} coordinate count`).toBe(a.length);
        for (let coordinate = 0; coordinate < a.length; coordinate += 1) {
            expect(
                Math.abs(a[coordinate] - b[coordinate]),
                `curve ${index} coordinate ${coordinate} differs between repeated sections`
            ).toBeLessThanOrEqual(tolerance);
        }
    }
}

async function readChartState(chart: Locator): Promise<ChartState> {
    return chart.evaluate((element) => {
        const svg = element as SVGSVGElement;
        const svgRect = svg.getBoundingClientRect();
        const textNodes = Array.from(svg.querySelectorAll('text'));
        const labels = textNodes.map((node) => (node.textContent ?? '').replace(/\s+/g, ' ').trim()).filter((text) => text.length > 0);
        const ticks: ChartTickState[] = [];
        for (const node of textNodes) {
            const raw = (node.textContent ?? '').replace(/\s+/g, ' ').trim();
            const normalized = raw.replace(/,/g, '');
            if (!/^-?\d+(?:\.\d+)?$/.test(normalized)) {
                continue;
            }
            const rect = node.getBoundingClientRect();
            ticks.push({
                value: Number(normalized),
                x: rect.left + rect.width / 2 - svgRect.left,
                y: rect.top + rect.height / 2 - svgRect.top
            });
        }
        return { labels, ticks, viewBox: svg.getAttribute('viewBox') ?? '' };
    });
}

function tickClusterScale(ticks: readonly ChartTickState[], fixedAxis: 'x' | 'y', varyingAxis: 'x' | 'y'): number | undefined {
    let best: ChartTickState[] = [];
    for (const seed of ticks) {
        const cluster = ticks.filter((candidate) => Math.abs(candidate[fixedAxis] - seed[fixedAxis]) <= 3);
        const distinctValues = new Set(cluster.map((tick) => tick.value));
        if (distinctValues.size >= 2 && cluster.length > best.length) {
            best = cluster;
        }
    }
    if (best.length === 0) {
        return undefined;
    }
    const values = best.map((tick) => tick.value);
    const positions = best.map((tick) => tick[varyingAxis]);
    const valueSpan = Math.max(...values) - Math.min(...values);
    const positionSpan = Math.max(...positions) - Math.min(...positions);
    if (valueSpan <= 0 || positionSpan <= 0) {
        return undefined;
    }
    return positionSpan / valueSpan;
}

function expectFixedChartTicks(baseline: ChartState, current: ChartState): void {
    expect(current.ticks).toHaveLength(baseline.ticks.length);
    for (let index = 0; index < baseline.ticks.length; index += 1) {
        const a = baseline.ticks[index];
        const b = current.ticks[index];
        expect(b.value).toBe(a.value);
        expect(Math.abs(b.x - a.x)).toBeLessThanOrEqual(1.5);
        expect(Math.abs(b.y - a.y)).toBeLessThanOrEqual(1.5);
    }
}

async function readProfileState(root: Locator): Promise<ProfileState> {
    const profiles = root.locator('.wout-profiles');
    await expect(profiles).toBeVisible();
    const text = ((await profiles.innerText()) ?? '').replace(/\s+/g, ' ').trim();
    const numbers = (text.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
    const plottedCount = await profiles
        .locator('svg path, svg polyline, svg line, canvas')
        .evaluateAll(
            (nodes) =>
                nodes.filter((node) => node.getAttribute('d') || node.getAttribute('points') || node.tagName.toLowerCase() === 'canvas')
                    .length
        );
    return { text, numbers, plottedCount };
}

async function switchToTab(page: Page, sourceName: string): Promise<void> {
    const tab = page.locator('.lm-TabBar-tab', { hasText: sourceName }).first();
    await expect(tab).toBeVisible({ timeout: 30_000 });
    await tab.click();
}

async function closeTab(page: Page, sourceName: string): Promise<void> {
    const tab = page.locator('.lm-TabBar-tab', { hasText: sourceName }).first();
    await expect(tab).toBeVisible({ timeout: 30_000 });
    await tab.locator('.lm-TabBar-tabCloseIcon').click();
    await expect(tab).toHaveCount(0, { timeout: 30_000 });
}

async function cubeSlots(root: Locator): Promise<CubeSlotState[]> {
    return root.locator('.nuke-view-cube-knob-slot').evaluateAll((nodes) =>
        nodes.map((node) => ({
            transform: (node as HTMLElement).style.transform,
            zIndex: (node as HTMLElement).style.zIndex,
            opacity: (node as HTMLElement).style.opacity
        }))
    );
}

function cubeTranslate(transform: string): { readonly x: number; readonly y: number } | undefined {
    const match = /translate\(\s*(-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)px\s*,\s*(-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)px\s*\)/i.exec(
        transform
    );
    if (!match) {
        return undefined;
    }
    return { x: Number(match[1]), y: Number(match[2]) };
}

function cubeSlotsApproximatelyEqual(left: readonly CubeSlotState[], right: readonly CubeSlotState[], tolerancePx = 0.5): boolean {
    if (left.length !== right.length) {
        return false;
    }
    for (let index = 0; index < left.length; index += 1) {
        const a = left[index];
        const b = right[index];
        if (a.opacity !== b.opacity || a.zIndex !== b.zIndex) {
            return false;
        }
        const translateA = cubeTranslate(a.transform);
        const translateB = cubeTranslate(b.transform);
        if (!translateA || !translateB) {
            if (a.transform !== b.transform) {
                return false;
            }
            continue;
        }
        if (Math.abs(translateA.x - translateB.x) > tolerancePx || Math.abs(translateA.y - translateB.y) > tolerancePx) {
            return false;
        }
    }
    return true;
}

async function waitForStableCube(root: Locator): Promise<CubeSlotState[]> {
    let previous = await cubeSlots(root);
    await expect
        .poll(
            async () => {
                const next = await cubeSlots(root);
                const stable = cubeSlotsApproximatelyEqual(next, previous, 0.02);
                previous = next;
                return stable;
            },
            { timeout: 15_000 }
        )
        .toBe(true);
    return previous;
}

async function screenshotPixelDiffCount(page: Page, first: Buffer, second: Buffer, channelThreshold = 8): Promise<number> {
    return page.evaluate(
        async ({ a, b, threshold }) => {
            const decode = async (base64: string): Promise<ImageData> => {
                const blob = await (await fetch(`data:image/png;base64,${base64}`)).blob();
                const bitmap = await createImageBitmap(blob);
                const canvas = document.createElement('canvas');
                canvas.width = bitmap.width;
                canvas.height = bitmap.height;
                const context = canvas.getContext('2d')!;
                context.drawImage(bitmap, 0, 0);
                return context.getImageData(0, 0, canvas.width, canvas.height);
            };
            const left = await decode(a);
            const right = await decode(b);
            if (left.width !== right.width || left.height !== right.height) {
                return -1;
            }
            let changed = 0;
            for (let index = 0; index < left.data.length; index += 4) {
                if (
                    Math.abs(left.data[index] - right.data[index]) > threshold ||
                    Math.abs(left.data[index + 1] - right.data[index + 1]) > threshold ||
                    Math.abs(left.data[index + 2] - right.data[index + 2]) > threshold
                ) {
                    changed += 1;
                }
            }
            return changed;
        },
        { a: first.toString('base64'), b: second.toString('base64'), threshold: channelThreshold }
    );
}

async function waitForStableCanvas(page: Page, canvas: Locator): Promise<Buffer> {
    let previous = await canvas.screenshot();
    await expect
        .poll(
            async () => {
                const next = await canvas.screenshot();
                const same = (await screenshotPixelDiffCount(page, next, previous)) === 0;
                previous = next;
                return same;
            },
            { timeout: 15_000 }
        )
        .toBe(true);
    return previous;
}

async function assertCoordinatesAlternative(root: Locator): Promise<void> {
    const tables = root.locator('table, [role="table"], [role="grid"]');
    const closedDetails = root.locator('.wout-coordinates-details:not([open])');
    if ((await closedDetails.count()) > 0) {
        await closedDetails.locator('summary').first().click();
    }
    await expect(tables.first()).toBeVisible({ timeout: 30_000 });
    const text = (await tables.allInnerTexts()).join('\n');
    expect(text).toMatch(/\bs\b/);
    expect(text).toMatch(/\bR\b/);
    expect(text).toMatch(/\bZ\b/);
    const minimumRows = await tables.evaluateAll((nodes) =>
        Math.max(
            0,
            ...nodes.map((node) =>
                node.matches('table')
                    ? node.querySelectorAll('tbody tr').length
                    : Math.max(0, node.querySelectorAll('[role="row"]').length - (node.querySelector('[role="columnheader"]') ? 1 : 0))
            )
        )
    );
    expect(minimumRows).toBeGreaterThanOrEqual(4);
}

async function contrastRatio(locator: Locator): Promise<number> {
    return locator.evaluate((element) => {
        const parseColor = (value: string): [number, number, number, number] => {
            const match = /rgba?\(([^)]+)\)/.exec(value);
            if (!match) {
                return [0, 0, 0, 0];
            }
            const parts = match[1]
                .split(/[\s,/]+/)
                .filter(Boolean)
                .map(Number);
            return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
        };
        let background = [0, 0, 0, 0] as [number, number, number, number];
        let node: Element | null = element;
        while (node) {
            const candidate = parseColor(getComputedStyle(node).backgroundColor);
            if (candidate[3] > 0.05) {
                background = candidate;
                break;
            }
            node = node.parentElement;
        }
        if (background[3] <= 0.05) {
            background = [255, 255, 255, 1];
        }
        const foreground = parseColor(getComputedStyle(element).color);
        const composite = (foreground: [number, number, number, number], backdrop: [number, number, number, number]) => {
            const alpha = foreground[3];
            return [
                foreground[0] * alpha + backdrop[0] * (1 - alpha),
                foreground[1] * alpha + backdrop[1] * (1 - alpha),
                foreground[2] * alpha + backdrop[2] * (1 - alpha)
            ] as [number, number, number];
        };
        const luminance = (rgb: [number, number, number]): number => {
            const linear = rgb.map((component) => {
                const value = component / 255;
                return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
        };
        const fg = luminance(composite(foreground, background));
        const bg = luminance([background[0], background[1], background[2]]);
        const lighter = Math.max(fg, bg);
        const darker = Math.min(fg, bg);
        return (lighter + 0.05) / (darker + 0.05);
    });
}

test('loads a three-period equilibrium with fixed metre axes, four nested contours and available profiles', async ({ page }) => {
    const errors = collectErrors(page);
    const rpc = trackLoadWoutRequests(page);
    await gotoNotebookReadyWorkspace(page);
    const { root, canvas } = await openReadyWout(page, THREE_PERIOD_FIXTURE);

    await expect(canvas).toBeVisible();
    await expect(root.locator('.wout-source-name')).toHaveText(THREE_PERIOD_FIXTURE);
    await expect(root.locator('.wout-status')).toContainText(/3 field periods/i);
    await expect(root.locator('.wout-status')).toContainText(/4 levels/i);
    await expect(root.locator('.wout-warning')).toHaveCount(0);
    await expectAngleReadout(root, 0);
    expect(await readMarkerAngle(root)).toBeCloseTo(0, 1);
    expect(await readNumericDegrees(root)).toBeCloseTo(0, 1);
    expect(await readSliderAccessibleDegrees(root)).toBeCloseTo(0, 1);
    await expect(sectionSlider(root)).toHaveAttribute('aria-label', 'Section angle');
    await expect(angleSpinbutton(root)).toHaveAttribute('aria-label', 'Section angle in degrees');
    expect(rpc.count()).toBeGreaterThanOrEqual(1);

    const paths = await contourPaths(root);
    expect(paths).toHaveLength(4);
    const chart = root.locator('.wout-contour-chart');
    const chartState = await readChartState(chart);
    const chartText = chartState.labels.join(' | ');
    expect(chartText).toMatch(/R\s*\(m\)/);
    expect(chartText).toMatch(/Z\s*\(m\)/);
    expect(chartState.ticks.length).toBeGreaterThanOrEqual(4);
    const horizontalScale = tickClusterScale(chartState.ticks, 'y', 'x');
    const verticalScale = tickClusterScale(chartState.ticks, 'x', 'y');
    expect(horizontalScale, 'R axis tick scale in pixels per metre').toBeDefined();
    expect(verticalScale, 'Z axis tick scale in pixels per metre').toBeDefined();
    expect(Math.abs(horizontalScale! / verticalScale! - 1)).toBeLessThanOrEqual(0.12);
    await expect(root.locator('.wout-coordinates-details')).not.toHaveAttribute('open');
    await assertCoordinatesAlternative(root);
    const theta = root.locator('.wout-coordinates-table tbody td:nth-child(3)');
    expect((await theta.allTextContents()).slice(0, 4)).toEqual(['0', '90', '180', '270']);
    await root.locator('.wout-coordinates-details summary').click();

    const conversions = rpc.count();
    await root.getByRole('button', { name: '30°', exact: true }).click();
    await expectAngleReadout(root, 30);
    expect(await readMarkerAngle(root)).toBeCloseTo(30, 1);
    await root.getByRole('button', { name: /Level 3/ }).click();
    await expect(root.locator('.wout-profiles h2')).toContainText('s = 0.5');
    await expect(root.locator('.wout-profile-iotaf strong')).toHaveText('0.75');
    await expect(root.locator('.wout-profile-presf strong')).toHaveText('50000');
    await expect(root.locator('.wout-profile-chart circle')).toHaveCount(2);
    await expect(root.locator('.wout-profile-table')).toHaveCount(0);
    await root.locator('.wout-profile-presf summary').click();
    await expect(root.locator('.wout-profile-table tr[aria-current="true"] td')).toHaveText(['0.5', '50000']);
    expect(rpc.count()).toBe(conversions);

    const profiles = await readProfileState(root);
    expect(profiles.text).toContain('Rotational transform');
    expect(profiles.text).toContain('dimensionless');
    expect(profiles.text).toContain('Pressure');
    expect(profiles.text).toMatch(/\bPa\b/);
    expect(profiles.plottedCount).toBeGreaterThanOrEqual(2);
    expect(profiles.numbers.some((value) => value >= 0.69 && value <= 0.81)).toBe(true);
    expect(profiles.numbers.some((value) => value >= 0 && value <= 100_000)).toBe(true);

    expect(severe(errors)).toEqual([]);
});

test('keeps slider, numeric input, keyboard steps and range edits synchronized', async ({ page }) => {
    const errors = collectErrors(page);
    await gotoNotebookReadyWorkspace(page);
    const { root } = await openReadyWout(page, THREE_PERIOD_FIXTURE);
    const slider = sectionSlider(root);
    const numeric = angleSpinbutton(root);
    const pathsAtZero = await contourPaths(root);
    const markerAtZero = await readMarkerAngle(root);

    await slider.focus();
    await expect(slider).toBeFocused();
    await page.keyboard.press('Home');
    await expectAngleReadout(root, 0);

    await page.keyboard.press('ArrowRight');
    await expect.poll(() => readSectionAngle(root), { timeout: 10_000 }).toBeGreaterThan(0);
    const firstStep = await readSectionAngle(root);
    expect(firstStep).toBeGreaterThanOrEqual(1);
    expect(firstStep).toBeLessThanOrEqual(3);
    const numericAfterStep = await readNumericDegrees(root);
    const expectedStep = PERIOD_DEGREES / STEPS_PER_PERIOD;
    expect(Math.abs(numericAfterStep - expectedStep)).toBeLessThanOrEqual(0.4);
    expect(Math.abs((await readSliderAccessibleDegrees(root)) - numericAfterStep)).toBeLessThanOrEqual(0.75);
    await expect(numeric).toHaveValue(/^\d+(?:\.\d+)?$/);

    await page.keyboard.press('ArrowLeft');
    await expectAngleReadout(root, 0);
    await page.keyboard.press('End');
    await expectAngleReadout(root, 120);
    await page.keyboard.press('Home');
    await expectAngleReadout(root, 0);

    // Enter applies the numeric value and all representations share the same step.
    await setNumericAngle(root, 60, 'enter');
    await expectAngleReadout(root, 60);
    expect(await readMarkerAngle(root)).toBeCloseTo(60, 1);
    expect(await readNumericDegrees(root)).toBeCloseTo(60, 1);
    expect(Math.abs((await readSliderAccessibleDegrees(root)) - 60)).toBeLessThanOrEqual(0.6);
    const pathsAtMiddle = await contourPaths(root);
    expect(pathsAtMiddle.some((d, index) => d !== pathsAtZero[index])).toBe(true);
    expect(Math.abs((await readMarkerAngle(root)) - markerAtZero)).toBeGreaterThan(1);

    // Blur also applies the numeric edit.
    await setNumericAngle(root, 30, 'blur');
    await expectAngleReadout(root, 30);
    expect(await readMarkerAngle(root)).toBeCloseTo(30, 1);

    // Out-of-range edits clamp or are refused, never producing an invalid selected step.
    await numeric.focus();
    await numeric.fill('-15');
    await numeric.press('Enter');
    await expect
        .poll(async () => {
            const angle = await readSectionAngle(root);
            return angle >= 0 && angle <= PERIOD_DEGREES;
        })
        .toBe(true);
    const afterLow = await readSectionAngle(root);
    expect([0, 30]).toContain(afterLow);

    await numeric.focus();
    await numeric.fill('240');
    await numeric.press('Enter');
    await expect
        .poll(async () => {
            const angle = await readSectionAngle(root);
            return angle >= 0 && angle <= PERIOD_DEGREES;
        })
        .toBe(true);
    const afterHigh = await readSectionAngle(root);
    expect([afterLow, 120]).toContain(afterHigh);

    // Escape must leave the control usable and the selected angle valid.
    const beforeEscape = await readSectionAngle(root);
    await numeric.focus();
    await numeric.fill('45');
    await numeric.press('Escape');
    const afterEscape = await readSectionAngle(root);
    expect(afterEscape).toBeGreaterThanOrEqual(0);
    expect(afterEscape).toBeLessThanOrEqual(PERIOD_DEGREES);
    expect([beforeEscape, 45]).toContain(afterEscape);
    await expect(root.locator('.openmc-output-viewer-status.error, .wout-error')).toHaveCount(0);

    // Keyboard Tab order reaches both angle controls.
    await slider.focus();
    let reachedNumeric = false;
    for (let attempt = 0; attempt < 5; attempt += 1) {
        await page.keyboard.press('Tab');
        if (await numeric.evaluate((element) => element === document.activeElement)) {
            reachedNumeric = true;
            break;
        }
    }
    if (!reachedNumeric) {
        await numeric.focus();
        for (let attempt = 0; attempt < 5; attempt += 1) {
            await page.keyboard.press('Shift+Tab');
            if (await slider.evaluate((element) => element === document.activeElement)) {
                reachedNumeric = true;
                break;
            }
        }
    }
    expect(reachedNumeric, 'Tab order must reach the slider and numeric angle control').toBe(true);

    expect(severe(errors)).toEqual([]);
});

test('repeats the 0-degree contour at 120 degrees while keeping the physical marker at 120 degrees', async ({ page }) => {
    const errors = collectErrors(page);
    await gotoNotebookReadyWorkspace(page);
    const { root } = await openReadyWout(page, THREE_PERIOD_FIXTURE);

    await expectAngleReadout(root, 0);
    const pathsAtZero = await contourPaths(root);
    const markerAtZero = await readMarkerAngle(root);
    const chartBaseline = await readChartState(root.locator('.wout-contour-chart'));

    await setNumericAngle(root, 60, 'enter');
    await expectAngleReadout(root, 60);
    const pathsAtMiddle = await contourPaths(root);
    expect(pathsAtMiddle.some((d, index) => d !== pathsAtZero[index])).toBe(true);
    expect(Math.abs((await readMarkerAngle(root)) - markerAtZero)).toBeGreaterThan(1);
    expectFixedChartTicks(chartBaseline, await readChartState(root.locator('.wout-contour-chart')));

    await setNumericAngle(root, 120, 'enter');
    await expectAngleReadout(root, 120);
    const pathsAtPeriod = await contourPaths(root);
    expectPathsEquivalent(pathsAtZero, pathsAtPeriod);
    expectFixedChartTicks(chartBaseline, await readChartState(root.locator('.wout-contour-chart')));

    const markerAtPeriod = await readMarkerAngle(root);
    expect(markerAtPeriod).toBeCloseTo(120, 1);
    const markerText = ((await root.locator('.wout-marker-readout').innerText()) ?? '').replace(/\s+/g, ' ').trim();
    expect(markerText).toMatch(/120\s*°/);
    expect(markerText).not.toMatch(/(?:^|[^\d.])0\s*°/);

    // End also lands on the full 120-degree physical azimuth.
    await sectionSlider(root).focus();
    await page.keyboard.press('End');
    await expectAngleReadout(root, 120);
    expect(await readMarkerAngle(root)).toBeCloseTo(120, 1);
    expectPathsEquivalent(pathsAtZero, await contourPaths(root));

    expect(severe(errors)).toEqual([]);
});

test('preserves the 3D camera across orbit, section changes and pane resizing', async ({ page }) => {
    const errors = collectErrors(page);
    const rpc = trackLoadWoutRequests(page);
    await gotoNotebookReadyWorkspace(page);
    const { root, canvas } = await openReadyWout(page, THREE_PERIOD_FIXTURE);
    const rpcAfterOpen = rpc.count();

    const initialCube = await waitForStableCube(root);
    const box = await canvas.boundingBox();
    expect(box, 'viewer canvas bounding box').not.toBeNull();
    const centerX = box!.x + box!.width / 2;
    const centerY = box!.y + box!.height / 2;
    await page.mouse.move(centerX, centerY);
    await page.mouse.down();
    await page.mouse.move(centerX + 120, centerY + 55, { steps: 12 });
    await page.mouse.up();
    await page.mouse.move(5, 5);

    await expect.poll(async () => !cubeSlotsApproximatelyEqual(await cubeSlots(root), initialCube), { timeout: 15_000 }).toBe(true);
    const orbitedCube = await waitForStableCube(root);
    expect(cubeSlotsApproximatelyEqual(orbitedCube, initialCube), 'orbit drag must change camera orientation').toBe(false);
    const baseline = await waitForStableCanvas(page, canvas);

    // Changing the selected section and returning must not refit or spin the camera.
    await setNumericAngle(root, 60, 'enter');
    await expectAngleReadout(root, 60);
    expect(cubeSlotsApproximatelyEqual(await cubeSlots(root), orbitedCube), 'section change must preserve camera').toBe(true);
    await setNumericAngle(root, 0, 'enter');
    await expectAngleReadout(root, 0);
    await page.mouse.move(5, 5);
    expect(cubeSlotsApproximatelyEqual(await cubeSlots(root), orbitedCube), 'returning section must preserve camera').toBe(true);
    // Tiny orbit/viewport rounding can move a few hundred anti-aliased edge
    // pixels; a real camera refit or spin changes far more of the viewport.
    await expect
        .poll(async () => screenshotPixelDiffCount(page, await canvas.screenshot(), baseline), { timeout: 15_000 })
        .toBeLessThanOrEqual(5000);
    expect(rpc.count()).toBe(rpcAfterOpen);

    // A temporary pane width change must keep the camera, and restoring the width restores the framing.
    await page.setViewportSize({ width: 980, height: 760 });
    await expect(canvas).toBeVisible({ timeout: 30_000 });
    await expect.poll(async () => cubeSlotsApproximatelyEqual(await cubeSlots(root), orbitedCube), { timeout: 10_000 }).toBe(true);
    await page.setViewportSize({ width: 1280, height: 720 });
    await expect(canvas).toBeVisible({ timeout: 30_000 });
    await page.mouse.move(5, 5);
    await expect.poll(async () => cubeSlotsApproximatelyEqual(await cubeSlots(root), orbitedCube), { timeout: 10_000 }).toBe(true);
    await expect
        .poll(async () => screenshotPixelDiffCount(page, await canvas.screenshot(), baseline), { timeout: 15_000 })
        .toBeLessThanOrEqual(5000);
    expect(rpc.count()).toBe(rpcAfterOpen);

    // If the profile panel exposes an interactive emphasis/toggle control, it must not move the camera either.
    const profileToggle = root.locator('.wout-profiles button[aria-pressed], .wout-profiles input[type="checkbox"]').first();
    if ((await profileToggle.count()) > 0 && (await profileToggle.isVisible().catch(() => false))) {
        await profileToggle.click();
        await expect(canvas).toBeVisible();
        expect(cubeSlotsApproximatelyEqual(await cubeSlots(root), orbitedCube), 'profile toggle must preserve camera').toBe(true);
        await profileToggle.click();
        await expect(canvas).toBeVisible();
        expect(cubeSlotsApproximatelyEqual(await cubeSlots(root), orbitedCube), 'profile restore must preserve camera').toBe(true);
    }

    expect(severe(errors)).toEqual([]);
});

test('scrubs all 73 section positions locally with zero backend conversion requests after opening', async ({
    page
}, testInfo: TestInfo) => {
    const errors = collectErrors(page);
    const rpc = trackLoadWoutRequests(page);
    await page.goto('/');
    await waitForWorkbench(page);
    await warmQuickOpen(page);
    const loadStarted = Date.now();
    await openFileByQuickOpen(page, THREE_PERIOD_FIXTURE);
    const root = woutRoot(page, THREE_PERIOD_FIXTURE);
    await expect(root).toBeVisible({ timeout: 60_000 });
    const canvas = await waitForWoutGeometry(root);
    await expect(canvas).toBeVisible();
    await expect(root.locator('.wout-contour-curve')).toHaveCount(4);
    const initialLoadMs = Date.now() - loadStarted;
    const rpcAfterOpen = rpc.count();
    expect(rpcAfterOpen).toBeGreaterThanOrEqual(1);

    const slider = sectionSlider(root);
    await slider.focus();
    await expect(slider).toBeFocused();
    await page.keyboard.press('Home');
    await expectAngleReadout(root, 0);
    let previousLabel = await readSectionLabel(root);
    const seenLabels = new Set<string>([previousLabel]);
    const stepDurations: number[] = [];
    const scrubStarted = Date.now();
    for (let step = 1; step <= STEPS_PER_PERIOD; step += 1) {
        const started = Date.now();
        await page.keyboard.press('ArrowRight');
        await expect
            .poll(
                async () => {
                    const label = await readSectionLabel(root);
                    return label !== previousLabel;
                },
                { timeout: 5_000 }
            )
            .toBe(true);
        stepDurations.push(Date.now() - started);
        previousLabel = await readSectionLabel(root);
        seenLabels.add(previousLabel);
        if (step % 12 === 0) {
            await expect(root.locator('.wout-contour-curve')).toHaveCount(4);
        }
    }
    const scrubDurationMs = Date.now() - scrubStarted;
    await expectAngleReadout(root, 120);
    expect(seenLabels.size).toBe(STEPS_PER_PERIOD + 1);
    expect(rpc.count(), 'no backend conversion RPCs during angle scrubbing').toBe(rpcAfterOpen);
    await expect(root.locator('.openmc-output-viewer-status.error, .wout-error')).toHaveCount(0);

    const maxStepMs = Math.max(...stepDurations);
    const sortedDurations = [...stepDurations].sort((a, b) => a - b);
    const medianStepMs = sortedDurations[Math.floor(sortedDurations.length / 2)];
    testInfo.annotations.push({
        type: 'wout-scrub-timing',
        description: `initialLoadMs=${initialLoadMs}; positions=${STEPS_PER_PERIOD + 1}; stepChanges=${STEPS_PER_PERIOD}; totalScrubMs=${scrubDurationMs}; medianStepMs=${medianStepMs}; maxStepMs=${maxStepMs}; loadWoutCalls=${rpcAfterOpen}`
    });
    expect(maxStepMs, 'each section step update must complete without a long-task bomb').toBeLessThan(2_000);
    expect(severe(errors)).toEqual([]);
});

test('keeps independent per-editor angle state across two fixtures and resets on reopen', async ({ page }) => {
    const errors = collectErrors(page);
    await gotoNotebookReadyWorkspace(page);

    const circle = await openReadyWout(page, CIRCLE_FIXTURE);
    expect(await contourPaths(circle.root)).toHaveLength(4);
    await expect(circle.root.locator('.wout-status')).toContainText(/1 field period/i);
    await expect(circle.root.locator('.wout-status')).toContainText(/4 levels/i);
    await expect(circle.root.locator('.wout-warning-diagnostic')).toHaveCount(0);
    await expect(circle.root.locator('.wout-warning[role="alert"]')).toHaveCount(0);
    await expect(circle.root.locator('.wout-warning[role="status"]').filter({ hasText: /unavailable/i })).toHaveCount(2);
    const circleProfiles = await readProfileState(circle.root);
    expect(circleProfiles.text).toContain('Rotational transform');
    expect(circleProfiles.text).toContain('dimensionless');
    expect(circleProfiles.text).toContain('Pressure');
    expect(circleProfiles.text).toMatch(/\bPa\b/);
    expect(
        (circleProfiles.text.match(/unavailable|not available|not present|not supplied|missing|no (?:profile|profile data|data)/gi) ?? [])
            .length
    ).toBeGreaterThanOrEqual(2);
    await expectAngleReadout(circle.root, 0);
    await setNumericAngle(circle.root, 60, 'enter');
    await expectAngleReadout(circle.root, 60);

    const three = await openReadyWout(page, THREE_PERIOD_FIXTURE);
    await expect(three.root.locator('.wout-status')).toContainText(/3 field periods/i);
    await expectAngleReadout(three.root, 0);
    expect(await readMarkerAngle(three.root)).toBeCloseTo(0, 1);
    await setNumericAngle(three.root, 30, 'enter');
    await expectAngleReadout(three.root, 30);

    await switchToTab(page, CIRCLE_FIXTURE);
    await expect(circle.root).toBeVisible({ timeout: 30_000 });
    await expectAngleReadout(circle.root, 60);
    expect(await readMarkerAngle(circle.root)).toBeCloseTo(60, 1);

    await switchToTab(page, THREE_PERIOD_FIXTURE);
    await expect(three.root).toBeVisible({ timeout: 30_000 });
    await expectAngleReadout(three.root, 30);
    expect(await readMarkerAngle(three.root)).toBeCloseTo(30, 1);

    // Closing and reopening creates a fresh editor with no stale geometry or selected angle.
    await closeTab(page, THREE_PERIOD_FIXTURE);
    const reopened = await openReadyWout(page, THREE_PERIOD_FIXTURE);
    await expect(reopened.root.locator('.wout-source-name')).toHaveText(THREE_PERIOD_FIXTURE);
    await expectAngleReadout(reopened.root, 0);
    expect(await readMarkerAngle(reopened.root)).toBeCloseTo(0, 1);
    await expect(reopened.root.locator('.openmc-output-viewer-status.error, .wout-error')).toHaveCount(0);
    expect(await contourPaths(reopened.root)).toHaveLength(4);

    expect(severe(errors)).toEqual([]);
});

test('shows a nonconverged warning without hiding diagnostic geometry', async ({ page }) => {
    skipForMissingFixture(NONCONVERGED_FIXTURE, 'nonconverged/unknown status warning');
    const errors = collectErrors(page);
    await gotoNotebookReadyWorkspace(page);
    const { root } = await openReadyWout(page, NONCONVERGED_FIXTURE);
    const warning = root.locator('.wout-warning');
    await expect(warning).toHaveCount(1);
    await expect(warning).toBeVisible({ timeout: 30_000 });
    await expect(warning).toHaveAttribute('role', 'alert');
    await expect(warning).toContainText(/nonconverged|not converged|unknown|diagnostic|status/i);
    expect(await contourPaths(root)).toHaveLength(4);
    expect(severe(errors)).toEqual([]);
});

async function verifyFailureState(page: Page, fixtureName: string, expectedMessage?: RegExp): Promise<Locator> {
    const rpc = trackLoadWoutRequests(page);
    await gotoNotebookReadyWorkspace(page);
    const root = await openWoutFile(page, fixtureName);
    const { text } = await waitForWoutError(root);
    expect(text.length).toBeGreaterThan(0);
    if (expectedMessage) {
        expect(text).toMatch(expectedMessage);
    }
    await expect(root.locator('.openmc-output-viewer-status.error, .wout-error').first()).toBeVisible();
    const retry = root.getByRole('button', { name: 'Retry' }).first();
    await expect(retry).toBeVisible({ timeout: 30_000 });
    await expect(root.locator('.wout-contour-chart')).toHaveCount(0);
    await expect(root.locator('.wout-contour-curve')).toHaveCount(0);
    await expect(root.locator('.wout-profiles')).toHaveCount(0);

    const beforeRetry = rpc.count();
    await retry.click();
    await expect.poll(() => rpc.count(), { timeout: 60_000 }).toBeGreaterThan(beforeRetry);
    await expect(root.locator('.openmc-output-viewer-status.error, .wout-error').first()).toBeVisible({ timeout: 120_000 });
    await expect(root.locator('.wout-contour-chart')).toHaveCount(0);
    await expect(root.locator('.wout-contour-curve')).toHaveCount(0);
    await expect(root.locator('.wout-profiles')).toHaveCount(0);
    return root;
}

test('rejects malformed wout content in-tab with Retry and recovers on a valid file', async ({ page }) => {
    skipForMissingFixture(INVALID_FIXTURE, 'malformed/wrong-content wout refusal and recovery');
    const errors = collectErrors(page);
    const root = await verifyFailureState(page, INVALID_FIXTURE);
    await expect(root).toBeVisible();

    await closeAllEditors(page);
    const recovered = await openReadyWout(page, THREE_PERIOD_FIXTURE);
    await expect(recovered.root.locator('.openmc-output-viewer-status.error, .wout-error')).toHaveCount(0);
    await expectAngleReadout(recovered.root, 0);
    expect(await contourPaths(recovered.root)).toHaveLength(4);
    expect(severe(errors)).toEqual([]);
});

test('rejects unsupported symmetry in-tab with clear guidance', async ({ page }) => {
    skipForMissingFixture(ASYMMETRIC_FIXTURE, 'unsupported symmetry refusal');
    const errors = collectErrors(page);
    await verifyFailureState(page, ASYMMETRIC_FIXTURE, /asymmetr|symmetric|unsupported/i);
    expect(severe(errors)).toEqual([]);
});

test('leaves unrelated NetCDF files outside the equilibrium viewer', async ({ page }) => {
    skipForMissingFixture(UNRELATED_NETCDF_FIXTURE, 'unrelated NetCDF routing collision');
    const errors = collectErrors(page);
    const rpc = trackLoadWoutRequests(page);
    await gotoNotebookReadyWorkspace(page);
    const tabsBefore = await page.locator('.lm-TabBar-tab').count();
    await openFileByQuickOpen(page, UNRELATED_NETCDF_FIXTURE);
    await expect
        .poll(
            async () => {
                const tabsAfter = await page.locator('.lm-TabBar-tab').count();
                const notices = await page.locator('.theia-dialog-shell, .dialogControl, .theia-notifications-overlay').count();
                return tabsAfter > tabsBefore || notices > 0;
            },
            { timeout: 30_000 }
        )
        .toBe(true);
    await expect(page.locator(ROOT_SELECTOR)).toHaveCount(0);
    await expect(page.locator('.wout-source-name')).toHaveCount(0);
    expect(rpc.count(), 'unrelated NetCDF must not call loadWout').toBe(0);
    expect(severe(errors)).toEqual([]);
});

test('supports narrow viewports, keyboard focus order, accessible values and unique ids', async ({ page }) => {
    const errors = collectErrors(page);
    await page.setViewportSize({ width: 700, height: 900 });
    await gotoNotebookReadyWorkspace(page);
    const { root } = await openReadyWout(page, THREE_PERIOD_FIXTURE);
    const slider = sectionSlider(root);
    const numeric = angleSpinbutton(root);

    await expect(root.locator('.wout-source-name')).toHaveText(THREE_PERIOD_FIXTURE);
    const sourceMetrics = await root.locator('.wout-source-name').evaluate((element) => ({
        text: (element.textContent ?? '').trim(),
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
        right: element.getBoundingClientRect().right,
        viewportWidth: window.innerWidth
    }));
    expect(sourceMetrics.text).toBe(THREE_PERIOD_FIXTURE);
    expect(sourceMetrics.scrollWidth).toBeLessThanOrEqual(sourceMetrics.clientWidth + 1);
    expect(sourceMetrics.right).toBeLessThanOrEqual(sourceMetrics.viewportWidth + 1);

    const overflow = await root.evaluate((element) => element.scrollWidth - element.clientWidth);
    expect(overflow, 'narrow viewer root must not overflow horizontally').toBeLessThanOrEqual(1);
    await expect(root.locator('.wout-layout')).toHaveCSS('flex-direction', 'column');
    await page.setViewportSize({ width: 768, height: 700 });
    await expect
        .poll(() =>
            root
                .locator('.openmc-output-viewer-viewarea canvas')
                .first()
                .evaluate((canvas) => canvas.getBoundingClientRect().height)
        )
        .toBeGreaterThan(200);
    await page.setViewportSize({ width: 700, height: 900 });
    await expect(root.locator('.wout-contour-chart')).toBeVisible();
    await expect(root.locator('.wout-profiles')).toBeVisible();

    await slider.scrollIntoViewIfNeeded();
    await expect(slider).toBeVisible();
    await expect(numeric).toBeVisible();
    for (const control of [slider, numeric]) {
        const box = await control.boundingBox();
        expect(box, 'angle control should be laid out').not.toBeNull();
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(701);
    }

    await expect(slider).toHaveAttribute('aria-label', 'Section angle');
    await expect(numeric).toHaveAttribute('aria-label', 'Section angle in degrees');
    await slider.focus();
    await page.keyboard.press('End');
    await expectAngleReadout(root, 120);
    expect(await readNumericDegrees(root)).toBeCloseTo(120, 1);
    expect(await readSliderAccessibleDegrees(root)).toBeCloseTo(120, 1);
    await page.keyboard.press('Home');
    await expectAngleReadout(root, 0);
    expect(await readNumericDegrees(root)).toBeCloseTo(0, 1);

    await page.setViewportSize({ width: 440, height: 900 });
    const toolbar = root.locator('.nuke-viewer-nav-bar');
    await expect(toolbar).toBeVisible();
    const canvas = root.locator('.openmc-output-viewer-viewarea canvas').first();
    await expect
        .poll(async () => {
            const bar = await toolbar.boundingBox();
            const area = await canvas.boundingBox();
            return !!bar && !!area && area.height > 120 && area.y + area.height <= bar.y + 1;
        })
        .toBe(true);
    await expect(root.locator('.wout-angle-stops button').last()).toBeInViewport();

    const uniqueIds = await root.evaluate((element) => {
        const ids = Array.from(element.querySelectorAll('[id]')).map((node) => node.id);
        return new Set(ids).size === ids.length;
    });
    expect(uniqueIds, 'viewer must not emit duplicate element ids').toBe(true);

    expect(severe(errors)).toEqual([]);
});

async function openOrdinaryNativeViewer(page: Page, name: string): Promise<Locator> {
    await openFileByQuickOpen(page, name);
    const container = page.locator('.openmc-output-viewer-container:not(.wout-viewer)').last();
    await expect(container).toBeVisible({ timeout: 60_000 });
    await expect(container.locator('.openmc-output-viewer-viewarea canvas').first()).toBeVisible({ timeout: 60_000 });
    await expect(container.locator('.openmc-output-viewer-status.error')).toHaveCount(0);
    return container;
}

function pngDimensions(buffer: Buffer): { readonly width: number; readonly height: number } {
    if (buffer.length < 24 || buffer.toString('ascii', 1, 4) !== 'PNG') {
        throw new Error('Expected a PNG image');
    }
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

test('offers only supported actions for VMEC and keeps every ordinary VTI dataset control', async ({ page }) => {
    const errors = collectErrors(page);
    await gotoNotebookReadyWorkspace(page);

    // Order 1: VMEC opens first and must expose image capture/reload plus no dataset actions.
    const wout = await openReadyWout(page, THREE_PERIOD_FIXTURE);
    const woutExportTrigger = wout.root.locator('.viewer-export-trigger');
    await expect(woutExportTrigger).toHaveAttribute('aria-label', 'Export screenshot options');
    await expect(wout.root.locator('.viewer-nav-screenshot')).toBeVisible();
    await expect(wout.root.locator('.viewer-nav-reload')).toBeVisible();
    await expect(wout.root.locator('.viewer-nav-viewer-settings')).toBeVisible();
    await expect(wout.root.locator('.viewer-quality-trigger')).toHaveCount(0);
    await expect(wout.root.locator('.viewer-nav-find-data')).toHaveCount(0);
    await expect(wout.root.locator('.viewer-nav-probe')).toHaveCount(0);
    await expect(wout.root.locator('.viewer-nav-dataset-inspector')).toHaveCount(0);

    await woutExportTrigger.focus();
    await expect(woutExportTrigger).toBeFocused();
    await page.keyboard.press('Enter');
    const woutPopover = wout.root.locator('.viewer-export-popover');
    await expect(woutPopover).toBeVisible({ timeout: 30_000 });
    await expect(woutPopover).toHaveAttribute('role', 'dialog');
    await expect(woutPopover).toHaveAttribute('aria-label', 'Screenshot export options');
    await expect(woutPopover.locator('.viewer-export-title').first()).toHaveText('Screenshot');
    await expect(woutPopover.locator('.viewer-export-data')).toHaveCount(0);
    await expect(woutPopover.locator('.viewer-export-data-csv')).toHaveCount(0);
    await expect(woutPopover.locator('.viewer-export-data-vtk')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(woutPopover).toHaveCount(0);
    await expect(woutExportTrigger).toBeFocused();

    // Image capture remains available and captures only the 3D canvas, not the whole viewer.
    await woutExportTrigger.click();
    await expect(woutPopover).toBeVisible({ timeout: 30_000 });
    const downloadPromise = page.waitForEvent('download', { timeout: 30_000 });
    await woutPopover.locator('.viewer-export-export').click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/wout_three_period\.nc.*\.png$/i);
    const downloadedPath = await download.path();
    expect(downloadedPath).toBeTruthy();
    const image = pngDimensions(fs.readFileSync(downloadedPath!));
    const canvasBox = await wout.canvas.boundingBox();
    expect(canvasBox).not.toBeNull();
    expect(image.width).toBeLessThanOrEqual(Math.ceil(canvasBox!.width) + 2);
    expect(image.height).toBeLessThanOrEqual(Math.ceil(canvasBox!.height) + 2);

    // Order 2: an ordinary VTI opened first keeps all inherited dataset controls.
    await closeAllEditors(page);
    const vti = await openOrdinaryNativeViewer(page, 'volume-slice.vti');
    const vtiExportTrigger = vti.locator('.viewer-export-trigger');
    await expect(vtiExportTrigger).toHaveAttribute('aria-label', 'Export screenshot or dataset');
    await expect(vti.locator('.viewer-quality-trigger')).toBeVisible();
    await expect(vti.locator('.viewer-nav-find-data')).toBeVisible();
    await expect(vti.locator('.viewer-nav-probe')).toBeVisible();
    await expect(vti.locator('.viewer-nav-dataset-inspector')).toBeVisible();
    await expect(vti.locator('.viewer-nav-screenshot')).toBeVisible();
    await expect(vti.locator('.viewer-nav-reload')).toBeVisible();

    await vtiExportTrigger.focus();
    await page.keyboard.press('Enter');
    const vtiPopover = vti.locator('.viewer-export-popover');
    await expect(vtiPopover).toBeVisible({ timeout: 30_000 });
    await expect(vtiPopover).toHaveAttribute('aria-label', 'Export screenshot or dataset');
    await expect(vtiPopover.locator('.viewer-export-data-csv')).toBeVisible();
    await expect(vtiPopover.locator('.viewer-export-data-vtk')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(vtiPopover).toHaveCount(0);
    await expect(vtiExportTrigger).toBeFocused();

    // Both tabs open together: capabilities stay per viewer, regardless of open order.
    const secondWout = await openReadyWout(page, THREE_PERIOD_FIXTURE);
    await expect(secondWout.root.locator('.viewer-quality-trigger')).toHaveCount(0);
    await expect(secondWout.root.locator('.viewer-nav-probe')).toHaveCount(0);
    await expect(secondWout.root.locator('.viewer-export-trigger')).toHaveAttribute('aria-label', 'Export screenshot options');
    await switchToTab(page, 'volume-slice.vti');
    await expect(vti.locator('.viewer-quality-trigger')).toBeVisible();
    await expect(vti.locator('.viewer-nav-find-data')).toBeVisible();
    await expect(vti.locator('.viewer-export-trigger')).toHaveAttribute('aria-label', 'Export screenshot or dataset');

    expect(severe(errors)).toEqual([]);
});

test('keeps section, status and profile text readable in the dark theme', async ({ page }) => {
    const errors = collectErrors(page);
    await prepareTheme(page, 'dark');
    await gotoNotebookReadyWorkspace(page);
    await expect
        .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--theia-editor-background').trim()))
        .toBe('#1e1e1e');
    const { root } = await openReadyWout(page, THREE_PERIOD_FIXTURE);
    for (const selector of ['.wout-source-name', '.wout-status', '.wout-section-label', '.wout-marker-readout']) {
        const locator = root.locator(selector).first();
        await expect(locator).toBeVisible();
        const ratio = await contrastRatio(locator);
        expect(ratio, `${selector} contrast in dark theme`).toBeGreaterThanOrEqual(3);
    }
    const profileText = root.locator('.wout-profiles');
    await expect(profileText).toContainText('Rotational transform');
    expect(severe(errors)).toEqual([]);
});
