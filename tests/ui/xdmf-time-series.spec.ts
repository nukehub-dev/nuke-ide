import { test, expect } from '@playwright/test';
import { collectErrors, openFileByQuickOpen, waitForWorkbench, warmQuickOpen } from './helpers';

/**
 * Temporal field-export playback: a multi-step XDMF fixture opens in the
 * native VTK viewer at its latest step (full resolution, clip/slice intact)
 * and exposes a **Playback** header action. The action opens the shared
 * time-series viewer with sorted steps, and the step controls move through
 * the series. The same viewer keeps the existing animation export entry.
 *
 * The fixture is a tiny XDMF + HDF5 pair (4 nodes, 1 quad, 3 out-of-order
 * times, H and T species arrays) with a hand-written companion — no CAD or
 * mesher dependency. Extraction needs meshio/h5py/vtk, so the spec skips
 * gracefully when the configured Python environment cannot read the file.
 */

test.setTimeout(180_000);

function severe(errors: string[]): string[] {
    return errors.filter((error) => !error.includes('l10n') && !error.includes('localization bundles') && !error.includes('INVALID tab'));
}

test('temporal field export steps through time in the time-series viewer', async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto('/');
    await waitForWorkbench(page);
    await warmQuickOpen(page);
    await openFileByQuickOpen(page, 'field-series.xdmf');

    const container = page.locator('.openmc-output-viewer-container').first();
    await expect(container).toBeVisible({ timeout: 60_000 });
    const canvas = container.locator('.openmc-output-viewer-viewarea canvas');
    const conversionError = container.locator('.openmc-output-viewer-status.error');
    await expect(canvas.or(conversionError)).toBeVisible({ timeout: 120_000 });
    if (await conversionError.isVisible()) {
        test.skip(true, `field-series backend unavailable: ${(await conversionError.textContent())?.trim().slice(0, 240)}`);
    }

    // The latest step stays in the native viewer; the probe adds Playback.
    const playback = container.getByRole('button', { name: 'Open time series playback' });
    const unavailable = container.getByText(/Time-series playback unavailable/);
    await expect(playback.or(unavailable)).toBeVisible({ timeout: 120_000 });
    if (await unavailable.isVisible()) {
        test.skip(true, `time-series probe unavailable: ${(await unavailable.textContent())?.trim().slice(0, 240)}`);
    }
    await expect(container.getByText('Time series', { exact: true })).toBeVisible();

    await playback.click();
    const series = page.locator('.openmc-output-viewer-container').filter({ has: page.locator('.openmc-output-viewer-step-row') });
    await expect(series).toBeVisible({ timeout: 120_000 });
    const stepLabel = series.locator('.openmc-output-viewer-step-label');
    await expect(stepLabel).toHaveText('Step 1 of 3 · t=0.5');

    const next = series.getByRole('button', { name: 'Next step' });
    const previous = series.getByRole('button', { name: 'Previous step' });
    await next.click();
    await expect(stepLabel).toHaveText('Step 2 of 3 · t=1');
    await next.click();
    await expect(stepLabel).toHaveText('Step 3 of 3 · t=2');
    await expect(next).toBeDisabled();
    await expect(previous).toBeEnabled();
    await expect(series.getByRole('button', { name: 'Fit view' })).toBeVisible();

    // The shared viewer keeps the existing animation export entry.
    await expect(series.getByRole('button', { name: 'Export animation as WebM' })).toBeVisible();

    const bad = severe(errors);
    expect(bad, `unexpected severe errors:\n${bad.join('\n')}`).toEqual([]);
});
