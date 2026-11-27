import { test, expect } from '@playwright/test';
import { collectErrors, openFileByQuickOpen, waitForWorkbench, warmQuickOpen } from './helpers';

/**
 * FESTIM run observability: the monitor shows honest blanks while idle, the
 * queue starts empty with its in-memory policy visible, and the scalar sweep
 * previews labeled runs without touching the solver. No solver is required.
 */

test.setTimeout(180_000);

test('shows the idle monitor, queue policy, and a solver-free sweep preview', async ({ page }) => {
    const errors = collectErrors(page);
    await page.setViewportSize({ width: 1400, height: 1000 });
    await page.goto('/');
    await waitForWorkbench(page);
    await warmQuickOpen(page);
    await openFileByQuickOpen(page, 'tds-demo.nuke-festim');

    const dashboard = page.locator('.festim-widget');
    await expect(dashboard).toBeVisible({ timeout: 30_000 });
    const tab = (label: string) => dashboard.locator('.festim-tab-bar .festim-tab', { hasText: label });
    await tab('Results').click();

    // Run monitor: idle phase, process count, and blank fields the log has not reported.
    const monitor = dashboard.locator('.festim-run-monitor');
    await expect(monitor).toBeVisible();
    await expect(monitor.locator('.festim-run-monitor-phase')).toContainText('Idle');
    const metric = (label: string) =>
        monitor.locator('.festim-run-monitor-metric', { hasText: label }).locator('.festim-run-monitor-value');
    await expect(metric('Step')).toHaveText('');
    await expect(metric('Time')).toHaveText('');
    await expect(metric('dt')).toHaveText('');
    await expect(metric('Newton')).toHaveText('');
    await expect(metric('Residual')).toHaveText('');
    await expect(metric('Elapsed')).toHaveText('');
    await expect(metric('ETA')).toHaveText('');
    await expect(metric('Processes')).toHaveText('Serial (1)');

    // The log stays the source of truth; the jump action is disabled without an error line.
    await expect(dashboard.getByRole('button', { name: 'Jump to first error' })).toBeDisabled();

    // Queue panel: empty state plus the explicit in-memory/reload policy.
    const queuePanel = dashboard.locator('.nuke-panel').filter({ has: page.locator('.nuke-panel-title', { hasText: 'Queue' }) });
    await expect(queuePanel).toBeVisible();
    await expect(queuePanel.locator('.festim-run-queue-empty')).toContainText('No queued runs');
    await expect(queuePanel).toContainText('Queue state is in-memory for this dashboard session');
    await expect(queuePanel.getByRole('button', { name: 'Run queue' })).toBeDisabled();
    await expect(queuePanel.getByRole('button', { name: 'Cancel current' })).toBeDisabled();

    // Sweep dialog: values produce a stable, bounded preview before enqueue.
    await queuePanel.getByRole('button', { name: 'Scalar sweep…' }).click();
    const sweep = page.locator('.festim-sweep-dialog');
    await expect(sweep).toBeVisible({ timeout: 10_000 });
    await expect(sweep.locator('input[aria-label="Sweep value 1"]')).toHaveValue('3600');
    await sweep.locator('input[aria-label="Sweep value 1"]').fill('7200');
    await sweep.getByRole('button', { name: 'Add value' }).click();
    await sweep.locator('input[aria-label="Sweep value 2"]').fill('10800');

    const previewRows = sweep.locator('.festim-sweep-run');
    await expect(previewRows).toHaveCount(2);
    await expect(previewRows.nth(0).locator('.festim-sweep-run-label')).toHaveText('finalTime=7200s');
    await expect(previewRows.nth(1).locator('.festim-sweep-run-label')).toHaveText('finalTime=10800s');
    const directories = await previewRows.locator('.festim-sweep-run-directory').allInnerTexts();
    expect(new Set(directories).size).toBe(2);
    await expect(sweep.locator('button.festim-sweep-enqueue')).toContainText('Enqueue 2 runs');
    await expect(sweep.locator('button.festim-sweep-enqueue')).toBeEnabled();

    // A duplicate value is rejected in the preview instead of enqueueing twice.
    await sweep.locator('input[aria-label="Sweep value 2"]').fill('7200');
    await expect(sweep.locator('.festim-sweep-errors')).toContainText('Values must be unique; 7200 is repeated.');
    await expect(sweep.locator('button.festim-sweep-enqueue')).toBeDisabled();

    await sweep.getByRole('button', { name: 'Cancel' }).click();
    await expect(sweep).toBeHidden();

    // Narrow panel: monitor and queue stay inside the dashboard width.
    await page.setViewportSize({ width: 760, height: 900 });
    await expect(monitor).toBeVisible();
    const overflow = await dashboard.evaluate((element) => element.scrollWidth - element.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);

    expect(errors, `console/page errors:\n${errors.join('\n')}`).toEqual([]);
});
