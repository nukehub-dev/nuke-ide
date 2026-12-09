import * as fs from 'fs';
import * as path from 'path';
import { test, expect } from '@playwright/test';
import { collectErrors, runCommand, waitForWorkbench } from './helpers';

/**
 * Real OpenFOAM toolchain registration smoke.
 *
 * Opt-in because it discovers a local ESI OpenFOAM v2606 tree and writes a
 * machine-local manifest under NUKE_OPENFOAM_TOOLCHAIN_ROOT. Use a disposable
 * root; the test never builds or runs a solver.
 */

test.describe('openfoam toolchain registration', () => {
    test.skip(
        process.env.NUKE_E2E_OPENFOAM_TOOLCHAIN !== '1' || !process.env.NUKE_OPENFOAM_TOOLCHAIN_ROOT,
        'Set NUKE_E2E_OPENFOAM_TOOLCHAIN=1 and a disposable NUKE_OPENFOAM_TOOLCHAIN_ROOT.'
    );

    test('registers a detected OpenFOAM tree, validates it, and saves the first project pin', async ({ page }) => {
        test.setTimeout(180_000);
        const root = process.env.NUKE_OPENFOAM_TOOLCHAIN_ROOT!;
        fs.rmSync(root, { recursive: true, force: true });
        fs.mkdirSync(root, { recursive: true });
        const workspaceCases = path.resolve('openfoam-cases');
        fs.mkdirSync(workspaceCases, { recursive: true });
        const projectFolder = fs.mkdtempSync(path.join(workspaceCases, 'toolchain-pin-'));
        const projectFile = path.join(projectFolder, 'toolchain-registration.nuke-openfoam');
        const errors = collectErrors(page);
        try {
            await page.goto('/');
            await waitForWorkbench(page);
            await runCommand(page, 'Open OpenFOAM Studio');
            const dashboard = page.locator('.openfoam-widget.openfoam-dashboard');
            await dashboard.locator('.openfoam-landing').getByRole('button', { name: 'New project', exact: true }).click();
            const picker = dashboard.getByRole('dialog', { name: 'New OpenFOAM Project' });
            await picker.getByLabel('Project name', { exact: true }).fill('toolchain-registration');
            await picker.getByRole('button', { name: 'Create Project' }).click();

            const panel = dashboard.locator('[data-openfoam-toolchain-panel]');
            await expect(panel.getByText(/REGISTERED|No OpenFOAM toolchains/)).toBeVisible({ timeout: 30_000 });
            const detected = panel.locator('.openfoam-toolchain-row.is-detected').first();
            await expect(detected).toBeVisible({ timeout: 30_000 });
            await detected.getByRole('button', { name: 'Register', exact: true }).click();
            await expect(panel.locator('.openfoam-toolchain-row.is-detected')).toHaveCount(0, { timeout: 30_000 });
            await expect(panel.getByText('Registered', { exact: true })).toBeVisible();
            await expect(panel.getByText('OpenFOAM-v2606', { exact: true }).first()).toBeVisible();

            const registered = panel.locator('.openfoam-toolchain-row').first();
            await registered.getByRole('button', { name: 'Validate', exact: true }).click();
            await expect(registered).toHaveAttribute('data-health', 'ready', { timeout: 90_000 });
            await registered.getByRole('button', { name: 'Use for this project' }).click();
            await expect(panel).toContainText('Pinned openfoam-v2606 for this project.');
            await dashboard.getByRole('button', { name: 'Save draft', exact: true }).click();
            const dialog = page.locator('.theia-SaveFileDialog');
            await expect(dialog).toBeVisible();
            const fileName = page.locator('.theia-FileNameTextField');
            await fileName.fill(path.relative(process.cwd(), projectFile));
            await fileName.press('End');
            await page.locator('.dialogControl button', { hasText: 'Save' }).click();
            await expect(dialog).toBeHidden();
            await expect.poll(() => fs.existsSync(projectFile)).toBe(true);
            expect(JSON.parse(fs.readFileSync(projectFile, 'utf8')).state.toolchainId).toBe('openfoam-v2606');
            expect(errors.filter((error) => !error.includes('l10n') && !error.includes('localization bundles'))).toEqual([]);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
            fs.rmSync(projectFolder, { recursive: true, force: true });
        }
    });
});
