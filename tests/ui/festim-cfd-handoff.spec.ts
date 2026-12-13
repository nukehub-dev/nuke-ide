import { test, expect, type Page } from '@playwright/test';
import * as path from 'path';
import { collectErrors, openFileByQuickOpen, runCommand, waitForWorkbench, warmQuickOpen } from './helpers';

/**
 * FESTIM CFD field handoff: open the eligible fixture case, reach the dialog
 * from the Mesh tab and the Command Palette, fill the committed OpenFOAM
 * marker, and read the case. The smoke suite must not depend on
 * `foam2dolfinx`: when the selected interpreter lacks the reader stack the
 * dialog renders the structured `cfd.missing-dependency` finding; when the
 * stack is present it shows the inspected case summary. Either way Apply stays
 * disabled until an explicit Preview succeeds, and the dialog never crashes.
 *
 * Real preview/apply is covered by the gated Python e2e.
 */

const FIXTURE_PROJECT = 'festim-cfd-handoff.nuke-festim';
const FOAM_CASE = path.resolve('extensions/festim-studio/tests/e2e/assets/openfoam-channel/openfoam-channel.foam');

function severeErrors(errors: readonly string[]): string[] {
    return errors.filter((error) => !error.includes('l10n') && !error.includes('localization bundles'));
}

async function openCfdDialog(page: Page): Promise<ReturnType<Page['locator']>> {
    await warmQuickOpen(page);
    await openFileByQuickOpen(page, FIXTURE_PROJECT);
    const dashboard = page.locator('.festim-widget');
    await expect(dashboard).toBeVisible({ timeout: 30_000 });

    await dashboard.locator('.festim-tab-bar .festim-tab', { hasText: 'Mesh' }).click();
    await expect(dashboard.getByText('From CFD', { exact: true })).toBeVisible();
    await expect(dashboard.getByRole('button', { name: 'Import OpenFOAM fields…' })).toBeVisible();

    // The Command Palette entry shares the Mesh tab's command handler.
    await runCommand(page, 'Import OpenFOAM Fields');
    const dialog = dashboard.locator('.festim-cfd-handoff-dialog');
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    return dialog;
}

test.describe('festim CFD field handoff', () => {
    test('reads the committed case from the Mesh tab dialog without a reader stack', async ({ page }) => {
        const errors = collectErrors(page);
        await page.setViewportSize({ width: 1400, height: 1000 });
        await page.goto('/');
        await waitForWorkbench(page);

        const dialog = await openCfdDialog(page);
        await expect(dialog.locator('.nuke-dialog-title')).toHaveText('Import OpenFOAM fields');
        for (const section of ['Case', 'Mesh', 'Fields', 'Diffusivity', 'Patches', 'Preview']) {
            await expect(dialog.getByRole('heading', { name: new RegExp(`${section}$`) })).toBeVisible();
        }

        // The fixture has no mesh, so opening the Mesh tab or the dialog must not
        // synthesize one behind the scenes.
        await expect(dialog.getByText('The CFD mesh will be attached as the FESTIM mesh.')).toBeVisible();

        // The eligible fixture material/species prefill the diffusivity target.
        await expect(dialog.getByRole('combobox', { name: 'CFD diffusivity material' })).toContainText('Channel material');
        await expect(dialog.getByRole('combobox', { name: 'CFD diffusivity species' })).toContainText('H');
        await expect(dialog.getByLabel('Turbulent Schmidt number')).toHaveValue('0.5');
        await expect(dialog.getByLabel('Stabilization delta')).toHaveValue('0.1');
        await expect(dialog.getByText('D_eff = D_fickian(T) + nut/Sc_t + delta · h · |U|')).toBeVisible();

        // Fill the committed case marker and read the case through the backend.
        await dialog.getByLabel('OpenFOAM case path').fill(FOAM_CASE);
        await dialog.getByRole('button', { name: 'Read case' }).click();

        // Missing reader stack: a structured dependency finding with the install
        // hint. Full stack: the inspected 8-cell channel mesh. No interpreter: an
        // inline environment error. All three keep the dialog usable.
        const dependencyFinding = dialog.locator('.festim-cfd-issue').filter({ hasText: /foam2dolfinx|dolfinx/ });
        const inspection = dialog.getByText('8 cells', { exact: false });
        const environmentError = dialog.locator('.festim-handoff-error');
        await expect(dependencyFinding.or(inspection).or(environmentError).first()).toBeVisible({ timeout: 120_000 });
        if ((await dependencyFinding.count()) > 0) {
            await expect(dependencyFinding.first()).toContainText('cfd.missing-dependency');
            await expect(dependencyFinding.first()).toContainText('foam2dolfinx');
            await expect(dialog.getByRole('button', { name: 'Install foam2dolfinx' })).toBeVisible();
        }

        // Apply is gated on a successful explicit Preview, never on a read-only
        // case inspection.
        await expect(dialog.getByRole('button', { name: 'Preview', exact: true })).toBeEnabled();
        await expect(dialog.getByRole('button', { name: 'Apply', exact: true })).toBeDisabled();
        await expect(dialog.locator('.festim-cfd-footer-status')).toContainText('openfoam-channel.foam');

        expect(severeErrors(errors), `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    });
});
