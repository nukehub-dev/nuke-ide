import { test, expect, Page } from '@playwright/test';
import { collectErrors, openFileByQuickOpen, warmQuickOpen, waitForWorkbench } from './helpers';

/**
 * FESTIM checkpoint/export authoring: a concentration IC restart with the
 * advanced `read_function_from_file` fields, field-export times, and the
 * filename-inferred checkpoint backend. No solver is required.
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

async function addIcCheckpoint(page: Page, dashboard: ReturnType<Page['locator']>): Promise<void> {
    await tab(dashboard, 'Sources & ICs').click();
    await dashboard.getByRole('button', { name: 'Add concentration IC' }).click();
    await dashboard.getByRole('combobox', { name: 'Value shape for IC 1' }).click();
    await page.getByRole('option', { name: 'Checkpoint import (read_function_from_file)' }).click();

    await dashboard.locator('input[aria-label="IC 1 checkpoint file"]').fill('restart.h5');
    await expect(dashboard.getByRole('combobox', { name: 'IC 1 checkpoint backend' })).toContainText('h5py');

    await dashboard.getByRole('button', { name: 'IC 1 checkpoint advanced' }).click();
    await dashboard.locator('input[aria-label="IC 1 checkpoint name"]').fill('H');
    await dashboard.locator('input[aria-label="IC 1 checkpoint timestamp"]').fill('10');
    await dashboard.locator('input[aria-label="IC 1 checkpoint family"]').fill('P');
    await dashboard.locator('input[aria-label="IC 1 checkpoint order"]').fill('1');
}

async function addFieldTimes(page: Page, dashboard: ReturnType<Page['locator']>): Promise<void> {
    await tab(dashboard, 'Exports').click();
    await dashboard.getByRole('combobox', { name: 'Field export format' }).click();
    await page.getByRole('option', { name: 'checkpoint' }).click();
    await dashboard.getByRole('button', { name: 'Add field' }).click();

    const filename = dashboard.locator('input[aria-label^="Filename for export"]').last();
    await filename.fill('state.h5');
    const times = dashboard.locator('input[aria-label^="Times for export"]').last();
    await times.fill('10, 1, 10');
    await expect(dashboard.locator('.festim-export-times').last()).toContainText('2 time(s): 1, 10');
}

test.describe('festim checkpoint and export authoring', () => {
    test('authors an IC checkpoint and field-export times into the preview', async ({ page }) => {
        const errors = collectErrors(page);
        await page.setViewportSize({ width: 1400, height: 1000 });
        await page.goto('/');
        await waitForWorkbench(page);
        const dashboard = await openTdsFixture(page);

        await addIcCheckpoint(page, dashboard);
        await tab(dashboard, 'Results').click();
        const preview = dashboard.locator('pre[aria-label="Generated model.py"]');
        await expect(preview).toContainText('F.read_function_from_file(filename="restart.h5"');
        await expect(preview).toContainText('name="H"');
        await expect(preview).toContainText('timestamp=10');
        await expect(preview).toContainText('family="P"');
        await expect(preview).toContainText('order=1');
        await expect(preview).toContainText('backend="h5py"');

        await addFieldTimes(page, dashboard);
        await tab(dashboard, 'Results').click();
        await expect(preview).toContainText('F.SpeciesExport(field=species_1, filename="state.h5", format=\'checkpoint\'');
        await expect(preview).toContainText('times=[1, 10]');
        await expect(preview).toContainText('backend="h5py"');

        expect(errors, `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    });

    test('stays narrow-panel safe at 800px', async ({ page }) => {
        const errors = collectErrors(page);
        await page.setViewportSize({ width: 800, height: 900 });
        await page.goto('/');
        await waitForWorkbench(page);
        const dashboard = await openTdsFixture(page);

        await addIcCheckpoint(page, dashboard);
        await tab(dashboard, 'Results').click();
        await expect(dashboard.locator('pre[aria-label="Generated model.py"]')).toContainText('F.read_function_from_file');

        const overflow = await dashboard.evaluate((element) => element.scrollWidth - element.clientWidth);
        expect(overflow).toBeLessThanOrEqual(1);
        expect(errors, `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    });
});
