import { test, expect, Page } from '@playwright/test';
import { collectErrors, openFileByQuickOpen, warmQuickOpen, waitForWorkbench } from './helpers';

/**
 * FESTIM discontinuous authoring: the TDS fixture is split into two volumes,
 * switched to the discontinuous problem family (from both the shared notice
 * and the Settings selector), and completed with species subdomains, an
 * enclosure, an LTE interface, and a point manifold. Validation must not ask
 * for the discontinuous family, and the generated model.py must use
 * `F.HydrogenTransportProblemDiscontinuous` with explicit species subdomains.
 * The journey runs at the default width and at a narrow viewport.
 */

async function openTdsFixture(page: Page) {
    await warmQuickOpen(page);
    await openFileByQuickOpen(page, 'tds-demo.nuke-festim');
    const dashboard = page.locator('.festim-widget');
    await expect(dashboard).toBeVisible({ timeout: 30_000 });
    return dashboard;
}

function tab(dashboard: ReturnType<Page['locator']>, label: string) {
    return dashboard.locator('.festim-tab-bar .festim-tab', { hasText: label });
}

async function runDiscontinuousJourney(page: Page): Promise<void> {
    const dashboard = await openTdsFixture(page);

    // Split the single TDS volume so an interface can genuinely couple two volumes.
    await tab(dashboard, 'Mesh').click();
    await dashboard.locator('button', { hasText: 'Add volume' }).click();
    await dashboard.locator('input[aria-label="Volume 1 max"]').fill('0.0005');
    await dashboard.locator('input[aria-label="Volume 2 min"]').fill('0.0005');

    // The dependent tab warns while continuous and switches in one click.
    await tab(dashboard, 'Enclosures').click();
    const notice = dashboard.locator('.festim-problem-family-notice');
    await expect(notice).toContainText('belongs to the discontinuous problem family');
    await notice.getByRole('button', { name: 'Switch to discontinuous' }).click();
    await expect(dashboard.locator('.festim-problem-family-notice')).toContainText('Discontinuous problem family');

    await dashboard.locator('button', { hasText: 'Add enclosure' }).click();
    await expect(dashboard).toContainText('Enclosure 1');

    // The Settings selector reflects the switch and can round-trip the family.
    await tab(dashboard, 'Settings').click();
    const family = dashboard.getByRole('combobox', { name: 'Problem family' });
    await expect(family).toContainText('Discontinuous (HydrogenTransportProblemDiscontinuous)');
    await family.click();
    await page.getByRole('option', { name: 'Continuous (HydrogenTransportProblem)' }).click();
    await expect(family).toContainText('Continuous (HydrogenTransportProblem)');
    await family.click();
    await page.getByRole('option', { name: 'Discontinuous (HydrogenTransportProblemDiscontinuous)' }).click();
    await expect(family).toContainText('Discontinuous (HydrogenTransportProblemDiscontinuous)');

    // Species default to every volume and the one-click recovery restores them.
    await tab(dashboard, 'Species & Reactions').click();
    const speciesCard = dashboard.locator('.festim-card', { has: page.locator('input[aria-label="Species 1 name"]') });
    const subdomainTrigger = speciesCard.locator('.nuke-searchable-multi-select-trigger');
    await expect(subdomainTrigger).toContainText('2 selected');
    await subdomainTrigger.click();
    const menu = page.locator('.nuke-searchable-multi-select-dropdown');
    await menu.locator('.nuke-searchable-multi-select-item', { hasText: 'Volume 1' }).click();
    await menu.locator('.nuke-searchable-multi-select-item', { hasText: 'Volume 2' }).click();
    await expect(subdomainTrigger).toContainText('Select volume subdomains');
    await page.keyboard.press('Escape');
    const useAll = speciesCard.getByRole('button', { name: 'Use all volumes for species 1' });
    await expect(useAll).toBeVisible();
    await useAll.click();
    await expect(subdomainTrigger).toContainText('2 selected');

    // An LTE interface couples the two volumes; the two point-manifold actions stay distinct.
    await tab(dashboard, 'Interfaces').click();
    await dashboard.locator('button', { hasText: 'Add interface' }).click();
    await expect(dashboard.getByRole('combobox', { name: /Interface \d+ subdomain 1/ })).toContainText('Volume 1');
    await expect(dashboard.getByRole('combobox', { name: /Interface \d+ subdomain 2/ })).toContainText('Volume 2');

    await tab(dashboard, 'Manifolds').click();
    await dashboard.locator('button', { hasText: 'Add point manifold' }).click();
    await expect(dashboard).toContainText('codim-1 point');
    await expect(dashboard.locator('input[aria-label="Manifold 4 dim"]')).toHaveValue('0');

    // Validation must never ask for the discontinuous family now.
    await tab(dashboard, 'Results').click();
    await dashboard.locator('.festim-run-actions button', { hasText: 'Validate' }).click();
    const summary = dashboard.locator('.festim-validation-summary');
    const validationError = dashboard.locator('.festim-validation-error');
    await expect(summary.or(validationError)).toBeVisible({ timeout: 60_000 });
    if ((await summary.count()) > 0) {
        await expect(summary).not.toContainText('requires discontinuous');
        await expect(summary).not.toContainText('not supported by HydrogenTransportProblem');
    }

    // Preview and run-path codegen agree on the class and the restrictions.
    const preview = dashboard.locator('pre[aria-label="Generated model.py"]');
    await expect(preview).toContainText('F.HydrogenTransportProblemDiscontinuous');
    await expect(preview).toContainText('subdomains=[volume_1, volume_2]');
    await expect(preview).toContainText('dim=0');
}

test.describe('festim discontinuous authoring', () => {
    test('authors the family, species subdomains, interface, and point manifold', async ({ page }) => {
        const errors = collectErrors(page);
        await page.setViewportSize({ width: 1400, height: 1000 });
        await page.goto('/');
        await waitForWorkbench(page);
        await runDiscontinuousJourney(page);
        expect(errors, `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    });

    test('stays narrow-panel safe at 800px', async ({ page }) => {
        const errors = collectErrors(page);
        await page.setViewportSize({ width: 800, height: 900 });
        await page.goto('/');
        await waitForWorkbench(page);
        await runDiscontinuousJourney(page);

        const dashboard = page.locator('.festim-widget');
        const overflow = await dashboard.evaluate((element) => element.scrollWidth - element.clientWidth);
        expect(overflow).toBeLessThanOrEqual(1);
        const bar = await dashboard.locator('.festim-tab-bar').evaluate((element) => ({
            flexWrap: getComputedStyle(element).flexWrap,
            scrollWidth: element.scrollWidth,
            clientWidth: element.clientWidth
        }));
        expect(bar.flexWrap).toBe('wrap');
        expect(bar.scrollWidth).toBeLessThanOrEqual(bar.clientWidth + 1);

        expect(errors, `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    });
});
