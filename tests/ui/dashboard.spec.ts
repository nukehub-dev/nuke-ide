import { test, expect } from '@playwright/test';
import { collectErrors, createBlankProject, expectNonEmptyContent, runCommand, waitForWorkbench } from './helpers';

/**
 * Simulation dashboard: opens via the command, every registered tab renders
 * non-empty content, and the New Project flow reveals a populated dashboard
 * (the blank-dashboard regression class).
 */

const DASHBOARD_TABS = ['Settings', 'Materials', 'Tallies', 'Depletion', 'Variance Reduction', 'Random Ray', 'Simulation'];

test.describe('simulation dashboard', () => {
    test('opens on the project landing page and renders all tabs after creating a project', async ({ page }) => {
        const errors = collectErrors(page);
        await page.goto('/');
        await waitForWorkbench(page);

        await runCommand(page, 'Open Simulation Dashboard');
        const dashboard = page.locator('.simulation-dashboard');
        await expect(dashboard).toBeVisible({ timeout: 30_000 });
        await expect(page.locator('.lm-TabBar-tabLabel', { hasText: 'OpenMC Simulation Dashboard' })).toBeVisible();
        await expect(dashboard.getByText('No OpenMC project')).toBeVisible();
        await expect(dashboard.getByRole('button', { name: 'Open project', exact: true })).toBeVisible();
        await expect(dashboard.getByRole('button', { name: 'Import XML', exact: true })).toBeVisible();
        await expect(dashboard.locator('.dashboard-tabs')).toHaveCount(0);
        await dashboard.getByRole('button', { name: 'Browse templates' }).click();
        const picker = dashboard.locator('.new-project-dialog');
        await expect(picker).toBeVisible();
        await picker.getByRole('button', { name: 'Create Project' }).click();
        await expect(picker).toBeHidden();

        const tabBar = dashboard.locator('.dashboard-tabs');
        await expect(tabBar).toBeVisible();

        for (const label of DASHBOARD_TABS) {
            const button = tabBar.locator('.tab-button', { hasText: label });
            await expect(button, `tab button '${label}' missing`).toBeVisible();
            await button.click();
            // Each tab must paint meaningful content — a blank area here is
            // the ReactWidget-never-updates bug class.
            await expectNonEmptyContent(dashboard, 100);
        }

        expect(errors, `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    });

    test('New Project creates a populated dashboard', async ({ page }) => {
        const errors = collectErrors(page);
        await page.goto('/');
        await waitForWorkbench(page);

        await createBlankProject(page);
        const dashboard = page.locator('.simulation-dashboard');
        await expect(dashboard).toBeVisible({ timeout: 30_000 });

        // The new untitled project must show real content, not an empty shell
        await expectNonEmptyContent(dashboard, 100);
        await expect(tabBarHasTabs(dashboard)).resolves.toBe(true);

        expect(errors, `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    });

    test('multi-group checkbox keeps sentence-case prose and an aligned input', async ({ page }) => {
        const errors = collectErrors(page);
        await page.goto('/');
        await waitForWorkbench(page);
        await createBlankProject(page);

        const dashboard = page.locator('.simulation-dashboard');
        await expect(dashboard).toBeVisible({ timeout: 30_000 });
        await dashboard.getByRole('button', { name: 'Random Ray', exact: true }).click();

        const label = dashboard.locator('.checkbox-label', { hasText: 'Nuclide-wise MGXS' });
        await expect(label).toBeVisible();
        const styles = await label.evaluate((element) => ({
            textTransform: getComputedStyle(element).textTransform,
            display: getComputedStyle(element).display,
            gap: getComputedStyle(element).gap
        }));
        expect(styles.textTransform).toBe('none');
        expect(styles.display).toBe('flex');
        expect(styles.gap).not.toBe('0px');
        await expect(label.locator('input[type="checkbox"]')).toBeVisible();

        expect(errors, `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    });

    test('narrow editor panels keep tabs reachable and avoid horizontal overflow', async ({ page }) => {
        const errors = collectErrors(page);
        // A split-editor-sized viewport leaves roughly 350 px for the widget.
        await page.setViewportSize({ width: 700, height: 900 });
        await page.goto('/');
        await waitForWorkbench(page);

        await runCommand(page, 'Open Simulation Dashboard');
        const dashboard = page.locator('.simulation-dashboard');
        await expect(dashboard).toBeVisible({ timeout: 30_000 });

        // The page shell must not grow a horizontal scrollbar because of the
        // dashboard header, tab row, or form grids.
        const overflow = await dashboard.evaluate((element) => element.scrollWidth - element.clientWidth);
        expect(overflow).toBeLessThanOrEqual(1);
        await createBlankProject(page);

        const tabBar = dashboard.locator('.dashboard-tabs');
        await expect(tabBar).toBeVisible();
        // Tab labels may collapse to icons; the accessible name stays.
        const materialsTab = tabBar.getByRole('button', { name: 'Materials' });
        await expect(materialsTab).toBeVisible();
        await materialsTab.click();
        await expectNonEmptyContent(dashboard, 100);

        expect(errors, `console/page errors in narrow dashboard:\n${errors.join('\n')}`).toEqual([]);
    });
});

async function tabBarHasTabs(dashboard: ReturnType<import('@playwright/test').Page['locator']>): Promise<boolean> {
    return (await dashboard.locator('.dashboard-tabs .tab-button').count()) >= 5;
}
