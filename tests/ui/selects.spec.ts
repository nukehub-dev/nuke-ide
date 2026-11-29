import { test, expect } from '@playwright/test';
import { collectErrors, createBlankProject, waitForWorkbench } from './helpers';

/**
 * Controlled-select regression: changing a select in the settings tab must
 * stick (the select must not snap back to its previous value on the next
 * render pass). Dropdowns are the shared NukeSelect (portal list), so the
 * spec drives the trigger + listbox instead of a native select.
 */
test.describe('controlled selects', () => {
    test('settings tab select value sticks after change', async ({ page }) => {
        const errors = collectErrors(page);
        await page.goto('/');
        await waitForWorkbench(page);

        await createBlankProject(page);
        const dashboard = page.locator('.simulation-dashboard');
        await expect(dashboard).toBeVisible({ timeout: 30_000 });
        await dashboard.getByRole('button', { name: 'Settings', exact: true }).click();

        // Find the first enabled Settings select with multiple options.
        const trigger = dashboard.locator('.nuke-select-trigger:not([disabled])').first();
        await expect(trigger).toBeVisible({ timeout: 30_000 });
        await trigger.click();
        const list = page.locator('.nuke-select-list');
        await expect(list).toBeVisible();
        const options = list.getByRole('option');
        expect(await options.count(), 'settings select should offer multiple options').toBeGreaterThan(1);

        const current = ((await trigger.textContent()) ?? '').trim();
        const labels = await options.allTextContents();
        const next = labels.map((label) => label.trim()).find((label) => label !== current);
        expect(next, 'no alternative option found').toBeTruthy();

        await list.getByRole('option', { name: next! }).click();

        // Let any state round-trip / re-render settle, then verify it stuck
        await page.waitForTimeout(500);
        await expect(trigger).toHaveText(next!);

        expect(errors, `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    });
});
