import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { collectErrors, openFileByQuickOpen, waitForWorkbench, warmQuickOpen } from './helpers';

/**
 * Field probes on a temporal XDMF export: the **Field probe** header action opens
 * the point/line dialog, a known node resolves through nearest-node sampling
 * to its full-resolution values at every exported time, and CSV export writes
 * the `probe_<file>.csv` payload. The fixture is the tiny XDMF + HDF5 pair
 * (4 nodes, 1 quad, 3 out-of-order times, H and T arrays), so no CAD or
 * mesher dependency is involved. Extraction needs meshio/h5py/vtk, so the
 * spec skips gracefully when the configured Python environment cannot read
 * the file.
 */

test.setTimeout(180_000);

function severe(errors: string[]): string[] {
    return errors.filter((error) => !error.includes('l10n') && !error.includes('localization bundles') && !error.includes('INVALID tab'));
}

test('field probe samples a node across every exported time and exports CSV', async ({ page }) => {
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

    const probe = container.getByRole('button', { name: 'Probe field values' });
    await expect(probe).toBeVisible({ timeout: 120_000 });
    await probe.click();

    const dialog = container.locator('.field-probe-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('Field probe', { exact: true })).toBeVisible();

    // Probe the node at (1, 0, 0): H = 0.2/0.4/0.6, T = 310/360/420.
    await dialog.locator('.field-probe-x').fill('1');
    await dialog.locator('.field-probe-y').fill('0');
    await dialog.locator('.field-probe-z').fill('0');
    await dialog.getByRole('button', { name: 'Run probe' }).click();

    const table = dialog.locator('.field-probe-table');
    await expect(table).toBeVisible({ timeout: 120_000 });
    // Point, X, Y, Z, t=0.5, t=1, t=2
    await expect(table.locator('thead th')).toHaveCount(7);
    await expect(table.getByText('t=0.5', { exact: true })).toBeVisible();
    await expect(table.getByText('t=1', { exact: true })).toBeVisible();
    await expect(table.getByText('t=2', { exact: true })).toBeVisible();

    const row = table.locator('tbody tr').first();
    await expect(row.locator('td')).toHaveText(['1', '1', '0', '0', '0.2', '0.4', '0.6']);
    const hCells = await row.locator('td').allTextContents();
    expect(hCells.some((cell) => /NaN|Infinity|—/.test(cell))).toBe(false);

    await dialog.getByRole('button', { name: 'T', exact: true }).click();
    await expect(row.locator('td')).toHaveText(['1', '1', '0', '0', '310', '360', '420']);

    const downloadPromise = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Export CSV' }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('probe_field-series.csv');
    const downloadPath = await download.path();
    expect(downloadPath).toBeTruthy();
    const csv = await readFile(downloadPath!, 'utf8');
    expect(csv).toContain('point,x,y,z,time,array,value');
    expect(csv).toContain('1,1,0,0,0.5,H,0.2');
    expect(csv).toContain(',T,310');

    await dialog.getByRole('button', { name: 'Clear' }).click();
    await expect(table).toBeHidden();

    // Line mode keeps the 20-sample default without a second backend run.
    await dialog.getByRole('button', { name: 'Line', exact: true }).click();
    await expect(dialog.locator('.field-probe-start')).toBeVisible();
    await expect(dialog.locator('.field-probe-samples')).toHaveValue('20');

    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();

    const bad = severe(errors);
    expect(bad, `unexpected severe errors:\n${bad.join('\n')}`).toEqual([]);
});
