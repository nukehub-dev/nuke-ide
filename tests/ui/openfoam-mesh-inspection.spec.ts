import * as fs from 'fs';
import * as path from 'path';
import { test, expect, type Page } from '@playwright/test';
import { collectErrors, runCommand, waitForWorkbench } from './helpers';

/**
 * Docked OpenFOAM mesh inspection.
 *
 * Opt-in because it builds a real channel through the configured OpenFOAM
 * toolchain and reads the retained mesh with PyVista. The spec creates a
 * disposable project under `openfoam-cases/` and removes it afterwards.
 */

const CASES_DIRECTORY = path.resolve('openfoam-cases');

function severeErrors(errors: readonly string[]): string[] {
    return errors.filter((error) => !error.includes('l10n') && !error.includes('localization bundles'));
}

function section(page: Page, name: string): ReturnType<Page['locator']> {
    return page.locator('.openfoam-section').filter({ has: page.locator('.nuke-section-title', { hasText: name }) });
}

async function saveProject(page: Page, file: string, action: () => Promise<void>): Promise<void> {
    await action();
    const dialog = page.locator('.theia-SaveFileDialog');
    await expect(dialog).toBeVisible();
    const name = page.locator('.theia-FileNameTextField');
    await name.fill(path.relative(process.cwd(), file));
    await name.press('End');
    await page.locator('.dialogControl button', { hasText: 'Save' }).click();
    await expect(dialog).toBeHidden();
    await expect.poll(() => fs.existsSync(file)).toBe(true);
}

test.describe('openfoam mesh inspection', () => {
    test.skip(process.env.NUKE_E2E_OPENFOAM_MESH !== '1', 'Set NUKE_E2E_OPENFOAM_MESH=1 with OpenFOAM and PyVista configured.');

    test('isolates checked cells in the docked inspector and keeps one mesh view', async ({ page }) => {
        test.setTimeout(480_000);
        const errors = collectErrors(page);
        fs.mkdirSync(CASES_DIRECTORY, { recursive: true });
        const root = fs.mkdtempSync(path.join(CASES_DIRECTORY, 'mesh-inspection-'));
        const file = path.join(root, path.basename(root) + '.nuke-openfoam');
        try {
            await page.setViewportSize({ width: 1500, height: 1000 });
            await page.goto('/');
            await waitForWorkbench(page);
            await runCommand(page, 'Open OpenFOAM Studio');

            const dashboard = page.locator('.openfoam-widget.openfoam-dashboard');
            await dashboard.locator('.openfoam-landing').getByRole('button', { name: 'New project', exact: true }).click();
            const picker = dashboard.getByRole('dialog', { name: 'New OpenFOAM Project' });
            await picker.getByLabel('Project name', { exact: true }).fill(path.basename(root));
            await picker.getByRole('button', { name: 'Create Project' }).click();

            const setup = section(page, 'Custom case setup');
            await setup.getByRole('button', { name: 'Use channel defaults' }).click();
            const mesh = section(page, 'Build and check mesh');
            await saveProject(page, file, () => setup.getByRole('button', { name: 'Save draft' }).click());
            await expect(mesh).toContainText('Build mesh · Ready', { timeout: 60_000 });
            await mesh.getByRole('button', { name: 'Build case', exact: true }).click();
            await expect(mesh).toContainText('Mesh checked', { timeout: 120_000 });

            const inspect = mesh.locator('[data-openfoam-inspect-mesh]');
            await expect(inspect).toBeVisible();
            await expect(mesh.locator('[data-openfoam-inspection-summary]')).toContainText('1,280');
            await inspect.click();

            const inspection = page.locator('.openfoam-mesh-inspection-panel[data-openfoam-mesh-inspection="ready"]');
            await expect(inspection).toBeVisible({ timeout: 30_000 });
            await expect(inspection.locator('[data-openfoam-inspection-status]')).toHaveText('Mesh check passed');
            await expect(inspection).toContainText('Analyzed cells');
            await expect(inspection).toContainText('1,280');
            await expect(inspection.locator('[data-openfoam-selected-count]')).toContainText('No cells selected');

            // The first bucket selects the complete bucket range and reports an
            // exact count without a backend round trip.
            await inspection.locator('[data-openfoam-bucket="0"]').click();
            await expect(inspection.locator('[data-openfoam-selected-count]')).toContainText('1,280 selected');
            await inspection.getByRole('button', { name: 'Show selected cells' }).click();

            const viewer = page.locator('.openmc-output-viewer-container').last();
            await expect(viewer).toBeVisible({ timeout: 60_000 });
            await expect(page.locator('.lm-TabBar-tab', { hasText: 'VTK Viewer: mesh.vtk' })).toHaveCount(1);
            await inspection.getByRole('button', { name: 'Fit selection' }).click();
            await expect(inspection).not.toContainText('No rendered cells match the selection.');

            // Switching metric keeps the same viewer (camera) and clears the old
            // metric selection because its bounds do not apply to another array.
            await inspection.getByRole('combobox', { name: 'Inspection metric' }).click();
            await page.getByRole('option', { name: /Skewness/ }).click();
            await expect(inspection.locator('[data-openfoam-selected-count]')).toContainText('No cells selected');
            await expect(page.locator('.lm-TabBar-tab', { hasText: 'VTK Viewer: mesh.vtk' })).toHaveCount(1);

            // A typed range requests an exact backend count and highlights the
            // same viewer when selection display is active.
            await inspection.getByLabel('Lower bound', { exact: true }).fill('0');
            await inspection.getByLabel('Upper bound', { exact: true }).fill('0.0000001');
            await inspection.getByRole('button', { name: 'Apply range' }).click();
            await expect(inspection.locator('[data-openfoam-selected-count]')).toContainText('selected', { timeout: 30_000 });

            await inspection.getByRole('button', { name: 'Clear selection' }).click();
            await expect(inspection.locator('[data-openfoam-selected-count]')).toContainText('No cells selected');

            // Closing the inspector returns keyboard focus to the originating
            // Case action.
            await page.getByRole('button', { name: 'Close mesh inspection' }).click();
            await expect
                .poll(() => page.evaluate(() => document.activeElement?.hasAttribute('data-openfoam-inspect-mesh') ?? false))
                .toBe(true);

            await expect(severeErrors(errors), `console/page errors:\n${errors.join('\n')}`).toEqual([]);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    test('switches fluid and solid regions through one retained viewer', async ({ page }) => {
        test.setTimeout(480_000);
        const errors = collectErrors(page);
        fs.mkdirSync(CASES_DIRECTORY, { recursive: true });
        const root = fs.mkdtempSync(path.join(CASES_DIRECTORY, 'mesh-inspection-regional-'));
        const file = path.join(root, path.basename(root) + '.nuke-openfoam');
        try {
            await page.setViewportSize({ width: 1500, height: 1000 });
            await page.goto('/');
            await waitForWorkbench(page);
            await runCommand(page, 'Open OpenFOAM Studio');

            const dashboard = page.locator('.openfoam-widget.openfoam-dashboard');
            await dashboard.locator('.openfoam-landing').getByRole('button', { name: 'New project', exact: true }).click();
            const picker = dashboard.getByRole('dialog', { name: 'New OpenFOAM Project' });
            await picker.getByLabel('Project name', { exact: true }).fill(path.basename(root));
            await picker.getByRole('button', { name: 'Create Project' }).click();

            const setup = section(page, 'Custom case setup');
            await setup.getByRole('combobox', { name: 'Custom solver' }).click();
            await page.getByRole('option', { name: /Conjugate fluid/ }).click();
            await setup.getByRole('button', { name: 'Use fluid–solid channel defaults' }).click();
            const mesh = section(page, 'Build and check mesh');
            await saveProject(page, file, () => setup.getByRole('button', { name: 'Save draft' }).click());
            await expect(mesh).toContainText('Build mesh · Ready', { timeout: 60_000 });
            await mesh.getByRole('button', { name: 'Build case', exact: true }).click();
            await expect(mesh).toContainText('Mesh check passed', { timeout: 180_000 });

            await mesh.locator('[data-openfoam-inspect-mesh]').click();
            const inspection = page.locator('.openfoam-mesh-inspection-panel[data-openfoam-mesh-inspection="ready"]');
            await expect(inspection).toBeVisible({ timeout: 30_000 });
            await expect(inspection.locator('[data-openfoam-region-metadata]')).toContainText('checkMesh passed');
            await expect(inspection).toContainText('160');

            // Showing a fluid selection opens one viewer. Switching to the solid
            // region loads that region into the same viewer tab.
            await inspection.locator('[data-openfoam-bucket="0"]').click();
            await inspection.getByRole('button', { name: 'Show selected cells' }).click();
            await expect(page.locator('.lm-TabBar-tab', { hasText: 'VTK Viewer: mesh.vtk' })).toHaveCount(1);

            await inspection.getByRole('combobox', { name: 'Inspection region' }).click();
            await page.getByRole('option', { name: /Solid/ }).click();
            await expect(inspection.locator('[data-openfoam-selected-count]')).toContainText('No cells selected');
            await expect(inspection).toContainText('120');
            await expect(page.locator('.lm-TabBar-tab', { hasText: 'VTK Viewer: mesh.solid.vtk' })).toHaveCount(1);

            await inspection.locator('[data-openfoam-bucket="0"]').click();
            await inspection.getByRole('button', { name: 'Show selected cells' }).click();
            await inspection.getByRole('button', { name: 'Fit selection' }).click();
            await expect(inspection).not.toContainText('No rendered cells match the selection.');

            await expect(severeErrors(errors), `console/page errors:\n${errors.join('\n')}`).toEqual([]);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });
});
