import { test, expect } from '@playwright/test';
import { collectErrors, openFileByQuickOpen, warmQuickOpen, waitForWorkbench } from './helpers';

/**
 * Validation finding navigation: the TDS fixture gets an invalid material D0
 * (schema finding) and an invalid solver tolerance (backend finding). The
 * Materials tab badge reports the local finding; the checklist Fix scrolls to
 * the material card and focuses its first editable control; Validate then
 * walks the backend finding with Next issue into Settings.
 */

test.setTimeout(180_000);

test('navigates findings and checklist fixes to the owning cards', async ({ page }) => {
    const errors = collectErrors(page);
    await page.setViewportSize({ width: 1400, height: 1000 });
    await page.goto('/');
    await waitForWorkbench(page);
    await warmQuickOpen(page);
    await openFileByQuickOpen(page, 'tds-demo.nuke-festim');

    const dashboard = page.locator('.festim-widget');
    await expect(dashboard).toBeVisible({ timeout: 30_000 });
    const tab = (label: string) => dashboard.locator('.festim-tab-bar .festim-tab', { hasText: label });

    // A zero D_0 is rejected by the schema validator and badges Materials.
    await tab('Materials').click();
    const d0 = dashboard.locator('input[aria-label="Material 1 D0"]');
    await expect(d0).toBeVisible();
    await d0.fill('0');
    const materialsTab = tab('Materials');
    await expect(materialsTab.locator('.festim-tab-badge.error')).toHaveText('1');
    await expect(materialsTab).toHaveAttribute('aria-label', /Materials, 1 error/);

    // The checklist is available before Validate and carries the local finding
    // path, so its Fix lands on the material card rather than only the tab.
    await tab('Results').click();
    await dashboard.locator('.festim-run-actions button', { hasText: 'Validate' }).click();
    const summary = dashboard.locator('.festim-validation-summary');
    const validationError = dashboard.locator('.festim-validation-error');
    await expect(summary.or(validationError)).toBeVisible({ timeout: 60_000 });

    const materialsChip = dashboard.locator('.checklist-chip', { hasText: 'Materials' });
    await materialsChip.locator('button', { hasText: 'Fix' }).click();
    await expect(tab('Materials')).toHaveClass(/is-active/);
    const materialCard = dashboard.locator('[data-festim-path="materials.1"]');
    await expect(materialCard).toBeVisible();
    await expect(d0).toBeVisible();
    await expect
        .poll(async () =>
            page.evaluate(() => {
                const card = document.querySelector('[data-festim-path="materials.1"]');
                return card !== null && card.contains(document.activeElement);
            })
        )
        .toBe(true);

    // A zero atol is rejected by the backend validator; Next issue walks to it.
    await tab('Settings').click();
    const atol = dashboard.locator('input[aria-label="atol constant"]');
    await expect(atol).toBeVisible();
    await atol.fill('0');

    await tab('Results').click();
    await dashboard.locator('.festim-run-actions button', { hasText: 'Validate' }).click();
    await expect(summary).toContainText('Validation failed', { timeout: 60_000 });
    await expect(dashboard.locator('.festim-validation-list .error')).toBeVisible();
    await dashboard.getByRole('button', { name: 'Next issue' }).click();
    await expect(tab('Settings')).toHaveClass(/is-active/);
    await expect
        .poll(async () =>
            page.evaluate(() => {
                const card = document.querySelector('[data-festim-path="settings"]');
                return card !== null && card.contains(document.activeElement);
            })
        )
        .toBe(true);

    // The badge stays visible and the tab bar still wraps without an x-scrollbar.
    await page.setViewportSize({ width: 800, height: 900 });
    await expect(tab('Materials').locator('.festim-tab-badge.error')).toBeVisible();
    const bar = await dashboard.locator('.festim-tab-bar').evaluate((element) => ({
        flexWrap: getComputedStyle(element).flexWrap,
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth
    }));
    expect(bar.flexWrap).toBe('wrap');
    expect(bar.scrollWidth).toBeLessThanOrEqual(bar.clientWidth + 1);

    expect(errors, `console/page errors:\n${errors.join('\n')}`).toEqual([]);
});
