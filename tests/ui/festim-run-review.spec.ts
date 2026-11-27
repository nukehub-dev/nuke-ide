import { test, expect } from '@playwright/test';
import { collectErrors, openFileByQuickOpen, waitForWorkbench, warmQuickOpen } from './helpers';

/**
 * Review & Run preflight: the TDS fixture opens the sheet with every case
 * section, Escape returns focus to the trigger, a schema error disables the
 * sheet's Save & Run, and Fix closes the sheet before focusing the owning
 * material card. The sheet stays usable at a narrow viewport with no console
 * or page errors.
 */

test.setTimeout(180_000);

test('reviews the case, blocks on errors, and fixes into the owning card', async ({ page }) => {
    const errors = collectErrors(page);
    await page.setViewportSize({ width: 1400, height: 1000 });
    await page.goto('/');
    await waitForWorkbench(page);
    await warmQuickOpen(page);
    await openFileByQuickOpen(page, 'tds-demo.nuke-festim');

    const dashboard = page.locator('.festim-widget');
    await expect(dashboard).toBeVisible({ timeout: 30_000 });
    const tab = (label: string) => dashboard.locator('.festim-tab-bar .festim-tab', { hasText: label });
    const reviewButton = dashboard.locator('.festim-run-actions button.festim-run-review-button');
    const dialog = page.locator('.festim-run-review-dialog');

    await tab('Results').click();
    await expect(reviewButton).toBeVisible();
    await reviewButton.click();
    await expect(dialog).toBeVisible({ timeout: 10_000 });

    // Every preflight section is present, starting with the environment.
    const sections = dialog.locator('.festim-run-review-section');
    await expect(sections).toHaveCount(11);
    for (const label of [
        'Environment',
        'Mesh',
        'Materials',
        'Species & Reactions',
        'Boundary Conditions',
        'Settings',
        'Parallel',
        'Exports',
        'Validation'
    ]) {
        await expect(dialog.locator('.festim-run-review-label', { hasText: label })).toBeVisible();
    }
    const environment = dialog.locator('[data-run-review-section="environment"]');
    await expect(environment.locator('.festim-run-review-chip')).toBeVisible();
    await expect(environment.locator('.festim-run-review-summary-text')).not.toHaveText('');

    // Escape closes and returns focus to the Results trigger.
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect
        .poll(async () => page.evaluate(() => document.activeElement?.classList.contains('festim-run-review-button') ?? false))
        .toBe(true);

    // A zero D_0 is a schema error; the sheet marks Materials and disables run.
    await tab('Materials').click();
    const d0 = dashboard.locator('input[aria-label="Material 1 D0"]');
    await expect(d0).toBeVisible();
    await d0.fill('0');

    await tab('Results').click();
    await reviewButton.click();
    await expect(dialog).toBeVisible({ timeout: 10_000 });
    const materialsSection = dialog.locator('[data-run-review-section="materials"]');
    await expect(materialsSection).toHaveAttribute('data-status', 'error');
    await expect(materialsSection.locator('.festim-run-review-chip')).toContainText('Error');
    await expect(dialog.locator('.nuke-dialog-footer button', { hasText: 'Save & Run' })).toBeDisabled();

    // Fix closes the sheet first, switches to Materials, and focuses D_0.
    await materialsSection.locator('button.festim-run-review-fix').click();
    await expect(dialog).toBeHidden();
    await expect(tab('Materials')).toHaveClass(/is-active/);
    const materialCard = dashboard.locator('[data-festim-path="materials.1"]');
    await expect(materialCard).toBeVisible();
    await expect
        .poll(async () =>
            page.evaluate(() => {
                const card = document.querySelector('[data-festim-path="materials.1"]');
                return card !== null && card.contains(document.activeElement);
            })
        )
        .toBe(true);

    // Narrow viewport: the sheet stays reachable and never scrolls sideways.
    await page.setViewportSize({ width: 760, height: 900 });
    await tab('Results').click();
    await reviewButton.click();
    await expect(dialog).toBeVisible({ timeout: 10_000 });
    const body = dialog.locator('.festim-run-review-body');
    await expect(body).toBeVisible();
    const bodyMetrics = await body.evaluate((element) => ({ scrollWidth: element.scrollWidth, clientWidth: element.clientWidth }));
    expect(bodyMetrics.scrollWidth).toBeLessThanOrEqual(bodyMetrics.clientWidth + 1);
    const dialogMetrics = await dialog.evaluate((element) => ({ scrollWidth: element.scrollWidth, clientWidth: element.clientWidth }));
    expect(dialogMetrics.scrollWidth).toBeLessThanOrEqual(dialogMetrics.clientWidth + 1);
    await expect(dialog.locator('.nuke-dialog-footer button', { hasText: 'Save & Run' })).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    expect(errors, `console/page errors:\n${errors.join('\n')}`).toEqual([]);
});
