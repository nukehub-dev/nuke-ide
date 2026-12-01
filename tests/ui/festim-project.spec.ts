import { test, expect } from '@playwright/test';
import { collectErrors, expectNonEmptyContent, openFileByQuickOpen, runCommand, warmQuickOpen, waitForWorkbench } from './helpers';

/**
 * FESTIM project fixture: `tests/ui/fixtures/tds-demo.nuke-festim` (the 1D TDS
 * template state) opens already validated. The Mesh editor shows its vertices,
 * the Materials tab its tungsten material, and at an 800px viewport the tab
 * bar scrolls horizontally so Results stays reachable with zero console errors.
 */

test.describe('festim project', () => {
    test('opens the tds-demo fixture and keeps the tab bar reachable at 800px', async ({ page }) => {
        const errors = collectErrors(page);
        await page.setViewportSize({ width: 800, height: 900 });
        await page.goto('/');
        await waitForWorkbench(page);

        await warmQuickOpen(page);
        await openFileByQuickOpen(page, 'tds-demo.nuke-festim');

        const dashboard = page.locator('.festim-widget');
        await expect(dashboard).toBeVisible({ timeout: 30_000 });
        // The Theia tab title follows the loaded project, not the fixed dashboard name.
        await expect(page.locator('.lm-TabBar-tab', { hasText: /1D TDS/ })).toBeVisible();

        // Tabs populate from the fixture state: vertices in the Mesh editor.
        const vertexInputs = dashboard.locator('.festim-tab-pane input[aria-label^="Vertex"]');
        await expect(vertexInputs.first()).toBeVisible({ timeout: 30_000 });
        expect(await vertexInputs.count()).toBeGreaterThan(0);
        await expectNonEmptyContent(dashboard, 100);

        // The Materials tab shows the template material.
        await dashboard.locator('.festim-tab-bar .festim-tab', { hasText: 'Materials' }).click();
        await expect(dashboard).toContainText('Tungsten');

        // UFL expressions use the full form width and leave room for several lines.
        await dashboard.locator('.festim-tab-bar .festim-tab', { hasText: 'Sources & ICs' }).click();
        await dashboard.getByRole('combobox', { name: 'Value shape for source 1' }).click();
        await page.getByRole('option', { name: 'Spatial expression (ufl)' }).click();
        const expression = dashboard.locator('textarea[aria-label="Source 1 expression"]');
        await expect(expression).toBeVisible();
        await expect(expression).toHaveAttribute('placeholder', /ufl\.exp/);
        const expressionBox = await expression.boundingBox();
        expect(expressionBox?.width ?? 0).toBeGreaterThan(500);
        expect(expressionBox?.height ?? 0).toBeGreaterThanOrEqual(80);

        // The page shell must not grow a horizontal scrollbar because of the
        // dashboard header, tab row, or form grids.
        const overflow = await dashboard.evaluate((element) => element.scrollWidth - element.clientWidth);
        expect(overflow).toBeLessThanOrEqual(1);

        // The tab bar wraps and Results stays visible without an x-scrollbar.
        const tabBar = dashboard.locator('.festim-tab-bar');
        const bar = await tabBar.evaluate((element) => ({
            flexWrap: getComputedStyle(element).flexWrap,
            scrollWidth: element.scrollWidth,
            clientWidth: element.clientWidth
        }));
        expect(bar.flexWrap).toBe('wrap');
        expect(bar.scrollWidth).toBeLessThanOrEqual(bar.clientWidth + 1);
        const resultsTab = tabBar.locator('.festim-tab', { hasText: /^Results$/ });
        await expect(resultsTab).toBeVisible();
        await resultsTab.click();
        await expectNonEmptyContent(dashboard, 100);

        expect(errors, `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    });

    test('opens the dashboard via the Command Palette', async ({ page }) => {
        const errors = collectErrors(page);
        await page.goto('/');
        await waitForWorkbench(page);
        await runCommand(page, 'FESTIM/View: Open FESTIM Dashboard');

        const dashboard = page.locator('.festim-widget');
        await expect(dashboard).toBeVisible({ timeout: 30_000 });
        await expect(dashboard).toContainText('No FESTIM project');

        expect(errors, `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    });
});
