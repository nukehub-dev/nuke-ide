import { test, expect, Page } from '@playwright/test';
import { collectErrors, openFileByQuickOpen, warmQuickOpen, waitForWorkbench } from './helpers';

/**
 * Mesh Coverage journey on the 1D TDS fixture.
 *
 * The fixture is a complete two-surface permeation case, so this spec needs no
 * CAD environment and no solver: it checks the surface/volume summary, turns a
 * newly added surface into an unassigned coverage row, uses that row's Fix to
 * focus the owning Mesh card, then adds a boundary condition on the new
 * surface and verifies the summary/chips update. The final narrow-width pass
 * keeps the coverage panel and wrapped tab bar usable.
 */
test.setTimeout(180_000);

test('tracks coverage status and focuses the owning card', async ({ page }) => {
    const errors = collectErrors(page);
    await page.setViewportSize({ width: 1400, height: 1000 });
    await page.goto('/');
    await waitForWorkbench(page);
    await warmQuickOpen(page);
    await openFileByQuickOpen(page, 'tds-demo.nuke-festim');

    const dashboard = page.locator('.festim-widget');
    await expect(dashboard).toBeVisible({ timeout: 30_000 });
    const tab = (label: string) => dashboard.locator('.festim-tab-bar .festim-tab', { hasText: label });
    await tab('Mesh').click();

    const coverage = dashboard.locator('.festim-coverage-panel');
    const summary = coverage.locator('.festim-coverage-summary');
    const surfaceRows = coverage.locator('.festim-coverage-row[aria-label^="Surface "]');
    const volumeRows = coverage.locator('.festim-coverage-row[aria-label^="Volume "]');
    await expect(coverage).toBeVisible();

    // Two covered surfaces and one material-bound volume with a source.
    await expect(summary).toContainText('2 surfaces · 2 covered · 0 no-flux · 0 unassigned');
    await expect(summary).toContainText('1 volumes · 1 materials');
    await expect(surfaceRows).toHaveCount(2);
    await expect(surfaceRows.locator('.festim-coverage-chip.is-covered')).toHaveCount(2);
    await expect(volumeRows).toHaveCount(1);
    await expect(volumeRows.locator('.festim-coverage-chip.is-covered')).toHaveCount(1);
    await expect(volumeRows).toContainText('Tungsten');
    await expect(volumeRows).toContainText('1 source');

    // A new surface without a condition is an advisory unassigned row.
    await dashboard.getByRole('button', { name: 'Add surface' }).click();
    await expect(summary).toContainText('3 surfaces · 2 covered · 0 no-flux · 1 unassigned');
    await expect(surfaceRows).toHaveCount(3);
    const unassigned = coverage.locator('.festim-coverage-row.is-unassigned');
    await expect(unassigned).toHaveCount(1);
    await expect(unassigned.locator('.festim-coverage-chip')).toHaveText('Unassigned');

    // Fix uses the shared finding target: the Mesh tab focuses surface 3.
    await unassigned.getByRole('button', { name: 'Fix' }).click();
    await expect(tab('Mesh')).toHaveClass(/is-active/);
    const surfaceCard = dashboard.locator('[data-festim-path="subdomains.3"]');
    await expect(surfaceCard).toBeVisible();
    await expect(page.getByLabel('Surface 3 position')).toBeFocused();

    // Bind a boundary condition to surface 3 and verify coverage closes the gap.
    await tab('Boundary Conditions').click();
    await dashboard.getByRole('button', { name: 'ParticleFluxBC' }).click();
    await chooseSelectOption(page, 'Surface for boundary condition 3', /Surface 3/);
    await tab('Mesh').click();
    await expect(summary).toContainText('3 surfaces · 3 covered · 0 no-flux · 0 unassigned');
    await expect(surfaceRows.locator('.festim-coverage-chip.is-covered')).toHaveCount(3);
    await expect(coverage.locator('.festim-coverage-row.is-unassigned')).toHaveCount(0);

    // The panel and tab bar stay usable in a narrow dock.
    await page.setViewportSize({ width: 800, height: 900 });
    await expect(summary).toBeVisible();
    await expect(coverage.locator('.festim-coverage-chip').first()).toBeVisible();
    const bar = await dashboard.locator('.festim-tab-bar').evaluate((element) => ({
        flexWrap: getComputedStyle(element).flexWrap,
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth
    }));
    expect(bar.flexWrap).toBe('wrap');
    expect(bar.scrollWidth).toBeLessThanOrEqual(bar.clientWidth + 1);

    const severe = errors.filter((error) => !error.includes('l10n') && !error.includes('localization bundles'));
    expect(severe, `console/page errors:\n${severe.join('\n')}`).toEqual([]);
});

/** Drive a NukeSelect trigger and click the matching portal option. */
async function chooseSelectOption(page: Page, ariaLabel: string, option: RegExp): Promise<void> {
    await page.getByRole('combobox', { name: ariaLabel }).click();
    const list = page.locator('.nuke-select-list');
    await expect(list).toBeVisible();
    await list.getByRole('option', { name: option }).click();
}
