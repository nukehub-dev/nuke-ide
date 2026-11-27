import { test, expect } from '@playwright/test';
import { collectErrors, openFileByQuickOpen, runCommand, warmQuickOpen, waitForWorkbench } from './helpers';

/**
 * FESTIM Results AI review UI: finding actions, explain dialog, and read-only run insight
 * actions. Solver-free: the explanation and run summary/comparison calls use
 * the in-process read capabilities, never a model or a run.
 */
test.describe('festim AI review entry points', () => {
    test('explains a finding and opens run summary/comparison dialogs', async ({ page }) => {
        const errors = collectErrors(page);
        await page.goto('/');
        await waitForWorkbench(page);

        await runCommand(page, 'FESTIM/View: Open FESTIM Dashboard');
        const dashboard = page.locator('.festim-widget');
        await expect(dashboard).toBeVisible({ timeout: 30_000 });
        await warmQuickOpen(page);

        // A local schema finding gives Review & Run its Explain / Fix with AI row.
        await openFileByQuickOpen(page, 'ai-review.nuke-festim');
        await dashboard.locator('.festim-tab', { hasText: 'Results' }).click();
        await expect(dashboard.locator('.festim-run-actions')).toBeVisible({ timeout: 30_000 });
        await dashboard.getByRole('button', { name: 'Review & Run' }).click();

        const review = dashboard.locator('.festim-run-review-dialog');
        await expect(review).toBeVisible();
        const findingRow = review.locator('.festim-run-review-finding').first();
        await expect(findingRow).toContainText('missing-diffusion');
        await expect(findingRow.getByRole('button', { name: /^Fix error:/ })).toBeVisible();
        await expect(findingRow.getByRole('button', { name: /^Explain finding:/ })).toBeVisible();
        await expect(findingRow.getByRole('button', { name: /^Fix with AI:/ })).toBeVisible();

        await findingRow.getByRole('button', { name: /^Explain finding:/ }).click();
        const explanation = dashboard.locator('.festim-ai-insight-dialog');
        await expect(explanation).toBeVisible({ timeout: 30_000 });
        await expect(explanation).toContainText('FESTIM finding explanation');
        await expect(explanation).toContainText('missing-diffusion');
        await expect(explanation).toContainText('Cause');
        await expect(explanation).toContainText('Suggested fix');
        await explanation.locator('.nuke-dialog-footer').getByRole('button', { name: 'Close' }).click();
        await expect(explanation).toBeHidden();

        // A fixture with two recorded runs drives the read-only summary/compare buttons.
        await openFileByQuickOpen(page, 'run-history.nuke-festim');
        await dashboard.locator('.festim-tab', { hasText: 'Results' }).click();
        await expect(dashboard.locator('.festim-run-actions')).toBeVisible({ timeout: 30_000 });

        await dashboard.getByRole('button', { name: 'Summarize run' }).click();
        const summary = dashboard.locator('.festim-ai-insight-dialog');
        await expect(summary).toBeVisible({ timeout: 30_000 });
        await expect(summary).toContainText('FESTIM run summary');
        await expect(summary).toContainText('Selected run');
        await summary.locator('.nuke-dialog-footer').getByRole('button', { name: 'Close' }).click();
        await expect(summary).toBeHidden();

        await dashboard.getByRole('button', { name: 'Compare runs' }).click();
        const comparison = dashboard.locator('.festim-ai-insight-dialog');
        await expect(comparison).toBeVisible({ timeout: 30_000 });
        await expect(comparison).toContainText('FESTIM run comparison');
        await expect(comparison).toContainText('Per-export comparison');
        await comparison.locator('.nuke-dialog-footer').getByRole('button', { name: 'Close' }).click();
        await expect(comparison).toBeHidden();

        expect(errors, `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    });
});
