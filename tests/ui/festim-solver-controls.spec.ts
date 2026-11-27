import { test, expect, Page } from '@playwright/test';
import { collectErrors, openFileByQuickOpen, warmQuickOpen, waitForWorkbench } from './helpers';

/**
 * FESTIM runner and solver controls: the Results Execution row drives the MPI
 * process count and previews the parallel hazards before a run, and the
 * Settings tolerance editor round-trips a time-dependent atol into the
 * generated `model.py` as `lambda t:`. No solver is required.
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

async function setProcesses(dashboard: ReturnType<Page['locator']>, processes: string): Promise<void> {
    await tab(dashboard, 'Results').click();
    await dashboard.locator('input[aria-label="Processes"]').fill(processes);
    await expect(dashboard.locator('.festim-parallel-summary')).toContainText(`${processes} MPI processes`);
}

async function setCallableAtol(page: Page, dashboard: ReturnType<Page['locator']>): Promise<void> {
    await tab(dashboard, 'Settings').click();
    const kind = dashboard.getByRole('combobox', { name: 'atol kind' });
    await kind.click();
    await page.getByRole('option', { name: 'Time-dependent (t-only)' }).click();
    await dashboard.locator('textarea[aria-label="atol expression"]').fill('1e10 if t < 100 else 1e8');
    await expect(dashboard.locator('textarea[aria-label="atol expression"]')).toHaveValue('1e10 if t < 100 else 1e8');
}

async function choosePetscPreset(page: Page, dashboard: ReturnType<Page['locator']>, preset: string): Promise<void> {
    await tab(dashboard, 'Settings').click();
    await dashboard.getByRole('combobox', { name: '3D solver preset' }).click();
    await page.getByRole('option', { name: preset }).click();
}

test.describe('festim solver controls', () => {
    test('sets the process count, shows the parallel hazard, and emits a callable atol', async ({ page }) => {
        const errors = collectErrors(page);
        await page.setViewportSize({ width: 1400, height: 1000 });
        await page.goto('/');
        await waitForWorkbench(page);
        const dashboard = await openTdsFixture(page);

        await tab(dashboard, 'Results').click();
        await expect(dashboard).toContainText('Serial run: 1 MPI process');
        await setProcesses(dashboard, '2');
        // The TDS fixture carries a Profile1D export, so the preflight warns about
        // silent per-rank truncation and the derived-CSV folding note.
        await expect(dashboard).toContainText('parallel profiles are silently truncated');
        await expect(dashboard).toContainText('folds them to one canonical CSV');
        await expect(dashboard.locator('.festim-parallel-summary')).toContainText('2 MPI processes');
        await expect(dashboard).not.toContainText('Serial run: 1 MPI process');

        await setCallableAtol(page, dashboard);
        await tab(dashboard, 'Results').click();
        const preview = dashboard.locator('pre[aria-label="Generated model.py"]');
        await expect(preview).toContainText('atol=lambda t: (1e10 if t < 100 else 1e8)');

        // The process count is project state and survives a Settings round-trip.
        await tab(dashboard, 'Settings').click();
        await tab(dashboard, 'Results').click();
        await expect(dashboard.locator('input[aria-label="Processes"]')).toHaveValue('2');

        expect(errors, `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    });

    test('selects PETSc presets and emits them into the preview', async ({ page }) => {
        const errors = collectErrors(page);
        await page.setViewportSize({ width: 1400, height: 1000 });
        await page.goto('/');
        await waitForWorkbench(page);
        const dashboard = await openTdsFixture(page);

        await choosePetscPreset(page, dashboard, '3D AMG (GAMG)');
        await expect(dashboard.getByText('Large 3D meshes')).toBeVisible();
        await tab(dashboard, 'Results').click();
        const preview = dashboard.locator('pre[aria-label="Generated model.py"]');
        await expect(preview).toContainText('"pc_type": "gamg"');
        await expect(preview).toContainText('"mg_levels_ksp_type": "chebyshev"');

        await choosePetscPreset(page, dashboard, 'Coupled fieldsplit (Schur)');
        await tab(dashboard, 'Results').click();
        await expect(preview).toContainText('"pc_type": "fieldsplit"');
        await expect(preview).toContainText('"fieldsplit_0_pc_hypre_type": "boomeramg"');

        expect(errors, `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    });

    test('stays narrow-panel safe at 800px', async ({ page }) => {
        const errors = collectErrors(page);
        await page.setViewportSize({ width: 800, height: 900 });
        await page.goto('/');
        await waitForWorkbench(page);
        const dashboard = await openTdsFixture(page);

        await setProcesses(dashboard, '2');
        await expect(dashboard).toContainText('parallel profiles are silently truncated');

        await setCallableAtol(page, dashboard);
        await tab(dashboard, 'Results').click();
        await expect(dashboard.locator('pre[aria-label="Generated model.py"]')).toContainText('atol=lambda t:');

        const overflow = await dashboard.evaluate((element) => element.scrollWidth - element.clientWidth);
        expect(overflow).toBeLessThanOrEqual(1);
        expect(errors, `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    });
});
