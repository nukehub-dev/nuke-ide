import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { collectErrors, openFileByQuickOpen, waitForWorkbench, warmQuickOpen } from './helpers';

/**
 * FESTIM OpenMC handoff: open Sources & ICs → From OpenMC, map a synthetic
 * tally (no `openmc` dependency) plus a same-mesh checkpoint temperature,
 * preview the descriptor table and model.py patch, apply, and confirm the
 * dashboard adopts the returned state. Runs at the default width and at a
 * narrow viewport with zero console errors.
 */

const FIXTURE_DIRECTORY = path.resolve('tests/ui/fixtures');
const MODEL_PY = path.join(FIXTURE_DIRECTORY, 'model.py');
const PATCHED_PROJECT = path.join(FIXTURE_DIRECTORY, 'tds-demo.patched.nuke-festim');

test.afterAll(() => {
    fs.rmSync(MODEL_PY, { force: true });
    fs.rmSync(PATCHED_PROJECT, { force: true });
});

async function openHandoffDialog(page: Page): Promise<ReturnType<Page['locator']>> {
    await warmQuickOpen(page);
    await openFileByQuickOpen(page, 'tds-demo.nuke-festim');
    const dashboard = page.locator('.festim-widget');
    await expect(dashboard).toBeVisible({ timeout: 30_000 });

    await dashboard.locator('.festim-tab-bar .festim-tab', { hasText: 'Sources & ICs' }).click();
    await dashboard.getByRole('button', { name: 'From OpenMC', exact: true }).click();
    const dialog = dashboard.locator('.festim-handoff-dialog');
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    return dialog;
}

async function runHandoffJourney(page: Page): Promise<void> {
    const dialog = await openHandoffDialog(page);

    await dialog.getByRole('button', { name: 'Add tally row' }).click();
    await dialog.getByLabel('Tally row 1 id').fill('1');
    await dialog.getByLabel('Tally row 1 score').fill('flux');
    await dialog.getByLabel('Tally row 1 value').fill('2.5e13');
    await dialog.getByLabel('Tally row 1 name').fill('synthetic flux');

    const preset = dialog.locator('label.nuke-checkbox', { hasText: 'Add the tritium generation preset' });
    if (await preset.locator('input').isChecked()) {
        await preset.click();
    }
    const checkpoint = dialog.locator('label.nuke-checkbox', { hasText: 'Import a checkpoint temperature into model.temperature' });
    if (!(await checkpoint.locator('input').isChecked())) {
        await checkpoint.click();
    }
    await dialog.getByLabel('Checkpoint file').fill('state.h5');
    await dialog.getByLabel('Checkpoint mesh id').fill('1');

    await dialog.getByRole('button', { name: 'Preview', exact: true }).click();
    const preview = dialog.locator('.festim-handoff-preview');
    await expect(preview).toBeVisible({ timeout: 60_000 });
    const descriptorTable = preview.locator('.festim-handoff-table');
    await expect(descriptorTable).toContainText('synthetic flux');
    await expect(descriptorTable).toContainText('atoms/m^3/s');
    const patch = preview.locator('pre[aria-label="OpenMC handoff patch"]');
    await expect(patch).toContainText('ParticleSource(value=25000000000000.0');
    await expect(patch).toContainText('read_function_from_file');
    await expect(patch).toContainText("filename='state.h5'");

    const applyButton = dialog.getByRole('button', { name: 'Apply to case...' });
    await expect(applyButton).toBeEnabled();
    await applyButton.click();
    await dialog.getByRole('button', { name: 'Confirm apply' }).click();

    const applied = dialog.locator('.festim-handoff-applied');
    await expect(applied).toBeVisible({ timeout: 60_000 });
    await expect(applied).toContainText('model.py');
    await expect(applied).toContainText('.patched.nuke-festim');
    expect(fs.existsSync(MODEL_PY), `expected ${MODEL_PY}`).toBe(true);
    expect(fs.existsSync(PATCHED_PROJECT), `expected ${PATCHED_PROJECT}`).toBe(true);

    await dialog.locator('.nuke-dialog-footer').getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();

    const dashboard = page.locator('.festim-widget');
    await expect(dashboard).toContainText('Source 2');
    await dashboard.locator('.festim-tab-bar .festim-tab', { hasText: 'Temperature & Heat' }).click();
    await expect(dashboard.getByLabel('Temperature checkpoint file')).toHaveValue('state.h5');
}

function severeErrors(errors: readonly string[]): string[] {
    return errors.filter((error) => !error.includes('l10n') && !error.includes('localization bundles'));
}

test.describe('festim OpenMC handoff', () => {
    test('previews a synthetic tally and checkpoint, then applies it to the case', async ({ page }) => {
        const errors = collectErrors(page);
        await page.setViewportSize({ width: 1400, height: 1000 });
        await page.goto('/');
        await waitForWorkbench(page);

        await runHandoffJourney(page);

        expect(severeErrors(errors), `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    });

    test('stays narrow-panel safe at 800px', async ({ page }) => {
        const errors = collectErrors(page);
        await page.setViewportSize({ width: 800, height: 900 });
        await page.goto('/');
        await waitForWorkbench(page);

        await runHandoffJourney(page);

        const dashboard = page.locator('.festim-widget');
        const overflow = await dashboard.evaluate((element) => element.scrollWidth - element.clientWidth);
        expect(overflow).toBeLessThanOrEqual(1);

        expect(severeErrors(errors), `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    });
});
