import { test, expect } from '@playwright/test';
import { collectErrors, openFileByQuickOpen, warmQuickOpen, waitForWorkbench } from './helpers';

/**
 * Recorded-run comparison: a project with two labeled run summaries opens
 * Results and shows the manual mesh-convergence panel with baseline/candidate
 * selects, deltas, and the 5% warning. No solver or CSV artifact is required.
 */

test.setTimeout(180_000);

test('compares two labeled runs and flags a >5% change', async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto('/');
    await waitForWorkbench(page);
    await warmQuickOpen(page);
    await openFileByQuickOpen(page, 'run-history.nuke-festim');

    const dashboard = page.locator('.festim-widget');
    await expect(dashboard).toBeVisible({ timeout: 30_000 });
    await dashboard.locator('.festim-tab-bar .festim-tab', { hasText: 'Results' }).click();

    await expect(dashboard.getByText('Run comparison', { exact: true }).first()).toBeVisible();
    await expect(dashboard.getByText('Manual mesh convergence')).toBeVisible();
    await expect(dashboard.getByLabel('Label for run 1')).toHaveValue('coarse');
    await expect(dashboard.getByLabel('Label for run 2')).toHaveValue('fine');

    const table = dashboard.getByRole('table', { name: 'Run comparison' });
    await expect(table).toBeVisible();
    await expect(table).toContainText('Total H volume 1');
    await expect(table).toContainText('1e+19');
    await expect(dashboard.locator('.festim-run-comparison-alert')).toContainText('changed by more than 5%');

    const bad = errors.filter((error) => !error.includes('l10n') && !error.includes('localization bundles'));
    expect(bad, `console/page errors:\n${bad.join('\n')}`).toEqual([]);
});
