import * as fs from 'fs';
import * as path from 'path';
import { test, expect, type Page } from '@playwright/test';
import {
    OPENFOAM_STATE_SCHEMA_VERSION,
    createDefaultOpenFOAMState
} from '../../extensions/openfoam-studio/src/common/openfoam-state-schema';
import { collectErrors, runCommand, waitForWorkbench } from './helpers';

/**
 * OpenFOAM Studio smoke: the dashboard opens from the Command Palette with the
 * six workbench sections, the guided `slab-1d-1g` form, the reference gallery,
 * the run-readiness strip, and a planned session sweep. The environment probe
 * renders live values when foamForNuclear/OpenFOAM are available and structured
 * findings when they are not. The OpenMC handoff dialog is opened from
 * Materials & nuclear data and its preview must render backend findings without
 * an OpenMC/FFN install; the suite must never require either toolchain.
 */

const SECTIONS = ['Environment', 'Guided case', 'Materials & nuclear data', 'Run', 'Results', 'Sweeps & comparison'] as const;

const GUIDED_FIELDS = [
    'Slab height (m)',
    'Axial cells',
    'Cross-section width (m)',
    'Cross-section depth (m)',
    'End time (s)',
    'Time step (s)',
    'Write interval',
    'Fuel fraction'
];

const CASES_DIRECTORY = path.resolve('openfoam-cases');
const HANDOFF_PROJECT = path.join(CASES_DIRECTORY, 'ffn-guided-slab.nuke-openfoam');
const STATEPOINT = path.resolve('tests/ui/fixtures/statepoint.10.h5');
const MODEL_DIRECTORY = path.resolve('tests/ui/fixtures');

function severeErrors(errors: readonly string[]): string[] {
    return errors.filter((error) => !error.includes('l10n') && !error.includes('localization bundles'));
}

/**
 * One dashboard section card, matched by its rendered title. The shared
 * `NukeSection` icon glyph joins the heading text, so the title class is the
 * stable selector.
 */
function section(page: Page, name: string): ReturnType<Page['locator']> {
    return page.locator('.openfoam-section').filter({ has: page.locator('.nuke-section-title', { hasText: name }) });
}

/**
 * Write the guided project the form targets so the handoff preview reaches the
 * backend's dependency checks instead of stopping at a missing file. The test
 * removes only the file it created.
 */
function writeHandoffProject(): void {
    fs.mkdirSync(CASES_DIRECTORY, { recursive: true });
    const payload = { version: OPENFOAM_STATE_SCHEMA_VERSION, state: createDefaultOpenFOAMState() };
    fs.writeFileSync(HANDOFF_PROJECT, JSON.stringify(payload, null, 2), 'utf8');
}

function removeHandoffProject(): void {
    fs.rmSync(HANDOFF_PROJECT, { force: true });
    if (fs.existsSync(CASES_DIRECTORY) && fs.readdirSync(CASES_DIRECTORY).length === 0) {
        fs.rmdirSync(CASES_DIRECTORY);
    }
}

test.describe('openfoam studio', () => {
    test.afterAll(() => {
        removeHandoffProject();
    });

    test('opens the dashboard, reviews the workbench, and previews the OpenMC handoff without a toolchain', async ({ page }) => {
        const errors = collectErrors(page);
        writeHandoffProject();
        await page.setViewportSize({ width: 1440, height: 1000 });
        await page.goto('/');
        await waitForWorkbench(page);
        await runCommand(page, 'Open OpenFOAM Studio');

        const dashboard = page.locator('.openfoam-widget.openfoam-dashboard');
        await expect(dashboard).toBeVisible({ timeout: 30_000 });
        for (const name of SECTIONS) {
            await expect(section(page, name).locator('.nuke-section-title')).toBeVisible();
        }

        // The guided card names the only buildable template and exposes every
        // physics-preserving override plus the project and output fields.
        const guided = section(page, 'Guided case');
        await expect(guided).toContainText('slab-1d-1g');
        await expect(guided.getByLabel('Project name', { exact: true })).toHaveValue('ffn-guided-slab');
        await expect(guided.getByLabel('Output directory', { exact: true })).not.toHaveValue('');
        for (const label of GUIDED_FIELDS) {
            await expect(guided.getByLabel(label, { exact: true })).toBeVisible();
        }
        await expect(guided.getByRole('combobox', { name: 'MPI processes' })).toBeVisible();

        // Reactor and fuel references stay visible without a build action.
        const references = guided.getByRole('group', { name: 'Reactor and fuel references' });
        await expect(references).toBeVisible({ timeout: 60_000 });
        const referenceCards = references.locator('.openfoam-reference-card');
        await expect(referenceCards).toHaveCount(8);
        await expect(referenceCards.filter({ hasText: 'Reference only' })).toHaveCount(8);
        await expect(referenceCards.locator('button')).toHaveCount(0);
        for (const id of ['msr', 'htgr', 'sfr', 'generic-pwr', 'triso-benchmark']) {
            await expect(references.locator('.openfoam-template-id', { hasText: new RegExp(`^${id}$`) })).toHaveCount(1);
        }

        // Run readiness mirrors the displayed state without repeating gate reasons.
        const readiness = dashboard.getByRole('group', { name: 'Run readiness' });
        await expect(readiness).toBeVisible();
        for (const label of ['Environment', 'Project', 'Case directory', 'Log & artifacts']) {
            await expect(readiness.locator('.openfoam-readiness-label', { hasText: label })).toBeVisible();
        }

        // Session sweeps plan one guided parameter without building or running.
        const sweeps = section(page, 'Sweeps & comparison');
        const planSweep = sweeps.getByRole('button', { name: 'Plan sweep' });
        const runSweep = sweeps.getByRole('button', { name: 'Run sweep' });
        await expect(sweeps.getByRole('combobox', { name: 'Sweep parameter' })).toContainText('Slab height');
        await expect(runSweep).toBeDisabled();

        const sweepValues = sweeps.getByLabel('Sweep values', { exact: true });
        await sweepValues.fill('1, nope');
        await planSweep.click();
        await expect(sweeps.locator('.openfoam-finding-code')).toContainText('openfoam.sweep-invalid-value');
        await expect(sweeps.locator('.openfoam-sweep-table')).toHaveCount(0);

        await sweepValues.fill('1, 1.25, 1.5');
        await planSweep.click();
        const comparison = sweeps.locator('.openfoam-sweep-table');
        await expect(comparison).toBeVisible();
        await expect(comparison.locator('tbody tr')).toHaveCount(3);
        await expect(comparison).toContainText('ffn-guided-slab-sweep-1');
        await expect(comparison).toContainText('ffn-guided-slab-sweep-3');
        await expect(sweeps.getByRole('heading', { name: 'Session comparison' })).toBeVisible();
        await expect(sweeps.getByRole('status')).toContainText('Planned 3 slab height variants');
        await expect(runSweep).toBeDisabled();

        // Materials & nuclear data opens the one-shot OpenMC handoff.
        const nuclear = section(page, 'Materials & nuclear data');
        await expect(nuclear).toContainText('No nuclear data yet');
        const fromOpenMc = nuclear.getByRole('button', { name: 'From OpenMC…', exact: true });
        await expect(fromOpenMc).toBeVisible();
        await expect(fromOpenMc).toBeEnabled();
        await fromOpenMc.click();

        const dialog = page.locator('.openfoam-openmc-dialog');
        await expect(dialog).toBeVisible({ timeout: 30_000 });
        await expect(dialog.locator('.nuke-dialog-title')).toHaveText('Import OpenMC nuclear data');
        for (const heading of ['OpenMC source', 'Groups', 'Zones', 'Preview']) {
            await expect(dialog.getByRole('heading', { name: new RegExp(`${heading}$`) })).toBeVisible();
        }

        await expect(dialog.getByLabel('OpenMC project file')).toHaveValue(/openfoam-cases\/ffn-guided-slab\.nuke-openfoam$/);
        await expect(dialog.getByLabel('Energy group edges')).toHaveValue('0, 0.625, 20e6');
        await expect(dialog.getByLabel('Delayed neutron groups')).toHaveValue('1,2,3,4,5,6');
        await expect(dialog.getByLabel('Nuclear-data state name')).toHaveValue('openmc');
        await expect(dialog.getByRole('combobox', { name: 'Scattering matrix order' })).toContainText('P6');
        await expect(dialog.getByLabel('Use prompt nu-fission cross sections')).not.toBeChecked();

        // The three default zones map fuel, cladding, and water.
        await expect(dialog.getByLabel('Zone row 1 domain', { exact: true })).toHaveValue('fuel');
        await expect(dialog.getByLabel('Zone row 1 zone name', { exact: true })).toHaveValue('Fuel');
        await expect(dialog.getByLabel('Zone row 1 fuel fraction', { exact: true })).toHaveValue('1');
        await expect(dialog.getByLabel('Zone row 2 domain', { exact: true })).toHaveValue('cladding');
        await expect(dialog.getByLabel('Zone row 3 domain', { exact: true })).toHaveValue('water');
        await dialog.getByRole('button', { name: 'Add zone row' }).click();
        await expect(dialog.getByLabel('Zone row 4 domain', { exact: true })).toBeVisible();
        await dialog.getByRole('button', { name: 'Remove zone row 4' }).click();
        await expect(dialog.getByLabel('Zone row 4 domain', { exact: true })).toHaveCount(0);

        // Apply stays closed until a preview succeeds; Preview itself is open.
        const previewButton = dialog.getByRole('button', { name: 'Preview', exact: true });
        const applyButton = dialog.getByRole('button', { name: 'Apply', exact: true });
        await expect(previewButton).toBeEnabled();
        await expect(applyButton).toBeDisabled();

        await dialog.getByLabel('OpenMC statepoint file').fill(STATEPOINT);
        await dialog.getByLabel('OpenMC model directory').fill(MODEL_DIRECTORY);
        await previewButton.click();

        // Without foamForNuclear/OpenMC the preview returns structured findings
        // (or, when the toolchain exists, a converted zone table). Either way the
        // dialog stays usable and Apply only opens for an error-free preview.
        const previewPanel = dialog.locator('.openfoam-openmc-preview');
        await expect(previewPanel).toBeVisible({ timeout: 120_000 });
        await expect(previewPanel.locator('table, .openfoam-finding').first()).toBeVisible();
        const errorFindings = previewPanel.locator('.openfoam-finding.severity-error');
        const previewReady = (await errorFindings.count()) === 0;
        if (previewReady) {
            await expect(applyButton).toBeEnabled();
        } else {
            await expect(applyButton).toBeDisabled();
            const codes = await previewPanel.locator('.openfoam-finding-code').allTextContents();
            expect(codes.some((code) => code.startsWith('openfoam.'))).toBe(true);
        }
        await expect(previewPanel.getByRole('heading', { name: 'Planned changes' })).toBeVisible();

        await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
        await expect(dialog).toBeHidden();

        // The probe is optional on this machine: a missing toolchain must render
        // findings, not throw or hide the workbench.
        await dashboard.getByRole('button', { name: 'Check environment' }).click();
        const environment = section(page, 'Environment');
        const envGrid = environment.locator('.openfoam-env-grid');
        await expect(envGrid).toBeVisible({ timeout: 120_000 });

        const statusBadge = dashboard.locator('.openfoam-header-stats .nuke-badge').first();
        await expect(statusBadge).not.toHaveText('Not checked');
        const status = ((await statusBadge.textContent()) ?? '').trim();

        if (status === 'Ready') {
            // A ready toolchain renders the five environment values instead of
            // findings; nothing on this path may fail.
            await expect(environment.locator('.openfoam-env-item')).toHaveCount(5);
            for (const label of ['foamForNuclear', 'ESI OpenFOAM', 'GeN-Foam', 'foamlib', 'MPI']) {
                await expect(environment).toContainText(label);
            }
            await expect(dashboard.getByRole('button', { name: 'Build guided case' })).toBeEnabled();
            await expect(runSweep).toBeEnabled();
        } else {
            expect(['Incomplete', 'Check failed']).toContain(status);
            const codes = await environment.locator('.openfoam-finding-code').allTextContents();
            expect(
                codes.some((code) => /^openfoam\.(missing|mismatch)-/.test(code)),
                `environment findings should include a missing/mismatch code, got: ${codes.join(', ')}`
            ).toBe(true);

            const build = dashboard.getByRole('button', { name: 'Build guided case' });
            const run = dashboard.getByRole('button', { name: 'Run case' });
            await expect(build).toBeDisabled();
            await expect(run).toBeDisabled();
            await expect(runSweep).toBeDisabled();
            await expect(guided).toContainText('Build unavailable:');
            await expect(section(page, 'Run')).toContainText('Build the guided case first');
        }

        expect(severeErrors(errors), `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    });
});
