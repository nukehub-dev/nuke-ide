import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { closeAllEditors, collectErrors, openFileByQuickOpen, runCommand, waitForWorkbench, warmQuickOpen } from './helpers';

/**
 * Fit-view framing against actual perspective projection at laptop width.
 * Uses the committed box VTI and toroidal VMEC boundary fixtures.
 */

test.setTimeout(240_000);

const THREE_PERIOD_FIXTURE = 'wout_three_period.nc';
const ROOT_SELECTOR = '.openmc-output-viewer-container.wout-viewer';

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

function isBackendDependencyUnavailable(message: string): boolean {
    const text = message.replace(/\s+/g, ' ');
    return (
        /(?:missing|requires?|install|not installed|not available|unavailable).{0,140}(?:netcdf4|numpy|\bvtk\b)/i.test(text) ||
        /(?:netcdf4|numpy|\bvtk\b).{0,140}(?:missing|required|not installed|not available|unavailable|install)/i.test(text)
    );
}

interface CubeSlotState {
    readonly transform: string;
    readonly zIndex: string;
    readonly opacity: string;
}

async function openNativeViewer(page: Page, name: string): Promise<{ readonly container: Locator; readonly canvas: Locator }> {
    await openFileByQuickOpen(page, name);
    const container = page.locator('.openmc-output-viewer-container:not(.wout-viewer)').last();
    await expect(container).toBeVisible({ timeout: 60_000 });
    const canvas = container.locator('.openmc-output-viewer-viewarea canvas').first();
    await expect(canvas).toBeVisible({ timeout: 60_000 });
    await expect(container.locator('.openmc-output-viewer-status.error')).toHaveCount(0);
    return { container, canvas };
}

async function openWoutViewer(page: Page, sourceName: string): Promise<{ readonly root: Locator; readonly canvas: Locator }> {
    test.skip(!fs.existsSync(path.join(process.cwd(), 'tests/ui/fixtures', sourceName)), `Missing fixture ${sourceName}`);
    await openFileByQuickOpen(page, sourceName);
    const root = page
        .locator(ROOT_SELECTOR)
        .filter({ has: page.locator('.wout-source-name', { hasText: sourceName }) })
        .last();
    await expect(root).toBeVisible({ timeout: 60_000 });
    const canvas = root.locator('.openmc-output-viewer-viewarea canvas').first();
    const error = root.locator('.openmc-output-viewer-status.error, .wout-error').first();
    await expect(canvas.or(error).first()).toBeVisible({ timeout: 120_000 });
    if (await error.isVisible().catch(() => false)) {
        const message = ((await error.innerText()) ?? '').trim();
        if (isBackendDependencyUnavailable(message)) {
            test.skip(true, `WOUT backend dependencies unavailable: ${message.slice(0, 240)}`);
        }
        throw new Error(`WOUT viewer failed to load: ${message}`);
    }
    await expect(root.locator('.wout-contour-curve')).toHaveCount(4);
    return { root, canvas };
}

async function openViewerSettings(page: Page): Promise<Locator> {
    await runCommand(page, 'Open Viewer Settings');
    const settings = page.locator('.viewer-settings-panel');
    await expect(settings).toBeVisible({ timeout: 30_000 });
    return settings;
}

interface GeometryPixelBounds {
    readonly width: number;
    readonly height: number;
    readonly minX: number;
    readonly minY: number;
    readonly maxX: number;
    readonly maxY: number;
    readonly count: number;
}

async function measureGeometryPixels(page: Page, canvas: Locator): Promise<GeometryPixelBounds> {
    const box = await canvas.boundingBox();
    if (!box || box.width <= 0 || box.height <= 0) {
        return { width: 0, height: 0, minX: 0, minY: 0, maxX: 0, maxY: 0, count: 0 };
    }
    // Read the WebGL drawing buffer only: element screenshots include DOM
    // overlays (badge, orientation cube, notifications) that are not geometry.
    const dataUrl = await canvas.evaluate((element) => (element as HTMLCanvasElement).toDataURL('image/png'));
    const base64 = dataUrl.replace(/^data:image\/png;base64,/, '');
    const pixels = await page.evaluate(async (base64) => {
        const blob = await (await fetch(`data:image/png;base64,${base64}`)).blob();
        const bitmap = await createImageBitmap(blob);
        const surface = document.createElement('canvas');
        surface.width = bitmap.width;
        surface.height = bitmap.height;
        const context = surface.getContext('2d')!;
        context.drawImage(bitmap, 0, 0);
        const { width, height } = surface;
        const data = context.getImageData(0, 0, width, height).data;
        const cornerIndices = [
            (1 * width + 1) * 4,
            (1 * width + width - 2) * 4,
            ((height - 2) * width + 1) * 4,
            ((height - 2) * width + width - 2) * 4
        ];
        const backgrounds = cornerIndices.map((index) => [data[index], data[index + 1], data[index + 2]] as const);
        const backgroundPixel = backgrounds[0];
        let minX = width;
        let minY = height;
        let maxX = -1;
        let maxY = -1;
        let count = 0;
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const index = (y * width + x) * 4;
                const diff =
                    Math.abs(data[index] - backgroundPixel[0]) +
                    Math.abs(data[index + 1] - backgroundPixel[1]) +
                    Math.abs(data[index + 2] - backgroundPixel[2]);
                if (diff > 20) {
                    if (x < minX) minX = x;
                    if (x > maxX) maxX = x;
                    if (y < minY) minY = y;
                    if (y > maxY) maxY = y;
                    count += 1;
                }
            }
        }
        return { width, height, minX, minY, maxX, maxY, count };
    }, base64);
    const scaleX = box.width / Math.max(1, pixels.width);
    const scaleY = box.height / Math.max(1, pixels.height);
    return {
        width: box.width,
        height: box.height,
        minX: pixels.count > 0 ? pixels.minX * scaleX : 0,
        minY: pixels.count > 0 ? pixels.minY * scaleY : 0,
        maxX: pixels.count > 0 ? (pixels.maxX + 1) * scaleX : 0,
        maxY: pixels.count > 0 ? (pixels.maxY + 1) * scaleY : 0,
        count: pixels.count
    };
}

async function expectGeometryFramed(page: Page, canvas: Locator, label: string): Promise<void> {
    await expect.poll(async () => (await measureGeometryPixels(page, canvas)).count, { timeout: 15_000 }).toBeGreaterThan(100);
    let previous = await measureGeometryPixels(page, canvas);
    await expect
        .poll(
            async () => {
                const current = await measureGeometryPixels(page, canvas);
                const stable =
                    Math.abs(current.minX - previous.minX) <= 1 &&
                    Math.abs(current.maxX - previous.maxX) <= 1 &&
                    Math.abs(current.minY - previous.minY) <= 1 &&
                    Math.abs(current.maxY - previous.maxY) <= 1;
                previous = current;
                return stable;
            },
            { timeout: 15_000 }
        )
        .toBe(true);
    const margin = 6;
    expect(previous.width, `${label} canvas width`).toBeGreaterThan(100);
    expect(previous.height, `${label} canvas height`).toBeGreaterThan(100);
    expect(previous.minX, `${label} left margin`).toBeGreaterThanOrEqual(margin);
    expect(previous.minY, `${label} top margin`).toBeGreaterThanOrEqual(margin);
    expect(previous.maxX, `${label} right margin`).toBeLessThanOrEqual(previous.width - margin);
    expect(previous.maxY, `${label} bottom margin`).toBeLessThanOrEqual(previous.height - margin);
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

test('fits a box VTI at 1024x768 with Viewer Settings open and keeps manual orbit through resizing', async ({
    page
}, testInfo: TestInfo) => {
    const errors = collectErrors(page);
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/');
    await waitForWorkbench(page);
    await warmQuickOpen(page);
    const { container, canvas } = await openNativeViewer(page, 'volume-slice.vti');
    await openViewerSettings(page);
    await expect.poll(async () => (await container.boundingBox())?.width ?? 0, { timeout: 15_000 }).toBeLessThanOrEqual(850);
    await expect(canvas).toBeVisible();
    await expect(container.locator('.nuke-view-cube-knob-slot').first()).toBeVisible({ timeout: 15_000 });

    // First fit / explicit fit at the reduced editor width.
    await container.getByRole('button', { name: 'Fit view' }).click();
    await expectGeometryFramed(page, canvas, 'VTI first fit with settings open');

    // Orbit deliberately, then explicit Fit view must frame the full box again.
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    const beforeOrbit = await waitForStableCube(container);
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.mouse.down();
    await page.mouse.move(box!.x + box!.width / 2 + 120, box!.y + box!.height / 2 + 55, { steps: 12 });
    await page.mouse.up();
    await page.mouse.move(5, 5);
    await expect.poll(async () => !cubeSlotsApproximatelyEqual(await cubeSlots(container), beforeOrbit), { timeout: 15_000 }).toBe(true);
    await container.getByRole('button', { name: 'Fit view' }).click();
    await expectGeometryFramed(page, canvas, 'VTI explicit fit after orbit');
    const explicitFitCube = await waitForStableCube(container);

    // A deliberate orbit clears fitted-pose eligibility: resizing keeps its orientation.
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.mouse.down();
    await page.mouse.move(box!.x + box!.width / 2 - 100, box!.y + box!.height / 2 + 45, { steps: 10 });
    await page.mouse.up();
    await page.mouse.move(5, 5);
    await expect
        .poll(async () => !cubeSlotsApproximatelyEqual(await cubeSlots(container), explicitFitCube), { timeout: 15_000 })
        .toBe(true);
    const manualCube = await waitForStableCube(container);
    await page.setViewportSize({ width: 960, height: 700 });
    await expect(canvas).toBeVisible({ timeout: 30_000 });
    await page.mouse.move(5, 5);
    await expect.poll(async () => cubeSlotsApproximatelyEqual(await cubeSlots(container), manualCube), { timeout: 10_000 }).toBe(true);

    // A fitted pose still refits on resize, keeping the whole geometry framed.
    await container.getByRole('button', { name: 'Fit view' }).click();
    await expectGeometryFramed(page, canvas, 'VTI fit before resize');
    await page.setViewportSize({ width: 1024, height: 768 });
    await expect(canvas).toBeVisible({ timeout: 30_000 });
    await expectGeometryFramed(page, canvas, 'VTI refit after resize');
    await page.screenshot({ path: testInfo.outputPath('fit-vti.png') });

    expect(severe(errors)).toEqual([]);
});

test('fits the toroidal VMEC boundary inside its canvas with margin', async ({ page }) => {
    const errors = collectErrors(page);
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/');
    await waitForWorkbench(page);
    await warmQuickOpen(page);
    const { root, canvas } = await openWoutViewer(page, THREE_PERIOD_FIXTURE);
    await expect(root.locator('.wout-contour-chart')).toBeVisible();
    await root.getByRole('button', { name: 'Fit view' }).click();
    await expectGeometryFramed(page, canvas, 'VMEC toroidal boundary fit');
    await expect(canvas).toBeVisible();
    expect(severe(errors)).toEqual([]);
});
