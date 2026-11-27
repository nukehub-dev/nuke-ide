import { test, expect } from '@playwright/test';
import { collectErrors, openFileByQuickOpen, warmQuickOpen, waitForWorkbench } from './helpers';

/**
 * Checkpoint restart: Results opens the restart dialog, the user confirms the
 * checkpoint file/name/time plus the new end time, and the dashboard adopts a
 * new unsaved case with `read_function_from_file` initial conditions. No solver
 * is required; the original fixture project is left untouched.
 */

test.setTimeout(180_000);

test('restarts a case from a checkpoint into a new unsaved project', async ({ page }) => {
    const errors = collectErrors(page);
    await page.setViewportSize({ width: 1400, height: 1000 });
    await page.goto('/');
    await waitForWorkbench(page);
    await warmQuickOpen(page);
    await openFileByQuickOpen(page, 'tds-demo.nuke-festim');

    const dashboard = page.locator('.festim-widget');
    await expect(dashboard).toBeVisible({ timeout: 30_000 });
    await dashboard.locator('.festim-tab-bar .festim-tab', { hasText: 'Results' }).click();

    await dashboard.getByRole('button', { name: /Restart from checkpoint/ }).click();
    const dialog = dashboard.locator('.festim-restart-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Restart from checkpoint');
    await expect(dialog).toContainText('unsaved');

    await dialog.locator('input[aria-label="Restart checkpoint file"]').fill('restart.h5');
    await expect(dialog.locator('[aria-label="Restart backend"]')).toContainText('h5py');
    await dialog.locator('input[aria-label="Restart stored function name"]').fill('H');
    await dialog.locator('input[aria-label="Restart timestamp"]').fill('3600');
    await expect(dialog.locator('input[aria-label="Restart case name"]')).toHaveValue(/restart-3600$/);
    await dialog.locator('input[aria-label="Restart final time"]').fill('7200');

    await dialog.getByRole('button', { name: 'Create restart case' }).click();
    await expect(dialog).toBeHidden();

    // The new unsaved case opens Sources & ICs with the imported checkpoint.
    await expect(dashboard.locator('.festim-tab.is-active')).toContainText('Sources & ICs');
    await expect(dashboard.locator('input[aria-label="IC 1 checkpoint file"]')).toHaveValue('restart.h5');
    await expect(dashboard.getByText('restart-3600').first()).toBeVisible();

    await dashboard.locator('.festim-tab-bar .festim-tab', { hasText: 'Results' }).click();
    const preview = dashboard.locator('pre[aria-label="Generated model.py"]');
    await expect(preview).toContainText('F.read_function_from_file(filename="restart.h5"');
    await expect(preview).toContainText('name="H"');
    await expect(preview).toContainText('timestamp=3600');
    await expect(preview).toContainText('backend="h5py"');
    await expect(preview).toContainText('transient=True');
    await expect(preview).toContainText('final_time=7200');

    // Nothing ran automatically and the new case is still unsaved.
    await expect(dashboard.getByRole('button', { name: /Save & Run|Run Simulation/ })).toBeVisible();

    expect(errors, `console/page errors:\n${errors.join('\n')}`).toEqual([]);
});

test('keeps the restart dialog narrow-panel safe at 800px', async ({ page }) => {
    const errors = collectErrors(page);
    await page.setViewportSize({ width: 800, height: 900 });
    await page.goto('/');
    await waitForWorkbench(page);
    await warmQuickOpen(page);
    await openFileByQuickOpen(page, 'tds-demo.nuke-festim');

    const dashboard = page.locator('.festim-widget');
    await expect(dashboard).toBeVisible({ timeout: 30_000 });
    await dashboard.locator('.festim-tab-bar .festim-tab', { hasText: 'Results' }).click();
    await dashboard.getByRole('button', { name: /Restart from checkpoint/ }).click();
    const dialog = dashboard.locator('.festim-restart-dialog');
    await expect(dialog).toBeVisible();
    await dialog.locator('input[aria-label="Restart checkpoint file"]').fill('restart.bp');
    await expect(dialog.locator('[aria-label="Restart backend"]')).toContainText('adios2');

    const overflow = await dashboard.evaluate((element) => element.scrollWidth - element.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    expect(errors, `console/page errors:\n${errors.join('\n')}`).toEqual([]);
});
