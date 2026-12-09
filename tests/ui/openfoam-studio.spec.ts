import * as fs from 'fs';
import * as path from 'path';
import { test, expect, type Page } from '@playwright/test';
import {
    OPENFOAM_STATE_SCHEMA_VERSION,
    createDefaultOpenFOAMState
} from '../../extensions/openfoam-studio/src/common/openfoam-state-schema';
import { collectErrors, openFileByQuickOpen, runCommand, waitForWorkbench } from './helpers';

/**
 * OpenFOAM Studio smoke: the dashboard opens from the Command Palette with the
 * six workflow tabs, the environment checklist, the buildable template
 * gallery, the guided and descriptor-driven case forms, the Materials/Run/
 * Results/Sweeps empty states, and the OpenMC handoff dialog. The environment
 * probe renders live values when foamForNuclear/OpenFOAM are available and
 * structured findings when they are not; the suite must never require either
 * toolchain.
 */

const TABS = ['Case', 'Materials & Nuclear Data', 'Run', 'Results', 'Sweeps'] as const;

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

/** Open one dashboard tab and return its panel. */
async function openTab(page: Page, name: (typeof TABS)[number]): Promise<ReturnType<Page['locator']>> {
    await page.getByRole('tab', { name, exact: true }).click();
    const panel = page.locator('.openfoam-tab-panel');
    await expect(panel).toBeVisible();
    return panel;
}

/**
 * Write the guided project the form targets so the handoff preview reaches the
 * backend's dependency checks instead of stopping at a missing file. The test
 * removes only the file it created.
 */
function writeHandoffProject(): void {
    fs.mkdirSync(CASES_DIRECTORY, { recursive: true });
    const state = createDefaultOpenFOAMState();
    state.artifacts = {
        projectFile: HANDOFF_PROJECT,
        caseDirectory: path.join(CASES_DIRECTORY, 'ffn-guided-slab')
    };
    const payload = { version: OPENFOAM_STATE_SCHEMA_VERSION, state };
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

    test('opens the tabbed workbench, plans a sweep, and previews the OpenMC handoff with the detected toolchain', async ({ page }) => {
        const errors = collectErrors(page);
        writeHandoffProject();
        await page.setViewportSize({ width: 1440, height: 1000 });
        await page.goto('/');
        await waitForWorkbench(page);
        await runCommand(page, 'Open OpenFOAM Studio');

        const dashboard = page.locator('.openfoam-widget.openfoam-dashboard');
        await expect(dashboard).toBeVisible({ timeout: 30_000 });

        // An empty workspace opens on the landing page; the tabbed workbench
        // appears only after a project is created or opened.
        const landing = dashboard.locator('.openfoam-landing');
        await expect(landing).toBeVisible();
        await expect(landing.getByText('No OpenFOAM project')).toBeVisible();
        await expect(dashboard.locator('.openfoam-tab-bar')).toHaveCount(0);
        await expect(landing.getByRole('button', { name: 'Browse templates' })).toBeVisible();
        await expect(landing.getByRole('button', { name: 'Open project' })).toBeVisible();
        const landingGuided = landing.locator('.openfoam-starter-card').filter({ hasText: 'Guided 1D reactor slab' });
        await expect(landingGuided).toContainText('Use template');

        // The header Environment stat reveals the checklist on the landing page
        // without creating a project.
        await dashboard.locator('.openfoam-stat', { hasText: 'Environment' }).click();
        await expect(landing.locator('.openfoam-landing-environment .openfoam-environment-checklist')).toBeVisible();
        await expect.poll(() => page.evaluate(() => document.activeElement?.classList.contains('openfoam-env-row') ?? false)).toBe(true);

        await landingGuided.click();

        // Five tabs are the only navigation after project creation; the header
        // keeps project identity, template/case/environment stats, and actions.
        await expect(dashboard.locator('.openfoam-tab-bar')).toBeVisible();
        for (const name of TABS) {
            await expect(page.getByRole('tab', { name, exact: true })).toBeVisible();
        }
        await expect(dashboard.locator('.openfoam-header-title-text')).toContainText('Guided 1D reactor slab');
        await expect(dashboard.locator('.openfoam-header-stats')).toContainText('slab-1d-1g');
        await expect(dashboard.locator('.openfoam-stat', { hasText: 'Environment' })).toBeVisible();

        // Nuke Tools uses the official OpenFOAM mark and the dashboard label.
        await runCommand(page, 'Nuke: Focus Tools Sidebar');
        const openFoamTile = page.locator('.nuke-tools-tile', { hasText: 'OpenFOAM Studio' }).first();
        await expect(openFoamTile.locator('.nuke-domain-icon-openfoam')).toBeVisible();
        await openFoamTile.click();
        await expect(
            page.locator('.nuke-tools-section-title', { hasText: 'OpenFOAM Studio' }).locator('.nuke-domain-icon-openfoam')
        ).toBeVisible();
        await expect(page.locator('.nuke-tools-item-label', { hasText: 'Open Dashboard' }).first()).toBeVisible();

        // The Case tab starts with the dismissible quick start above the inline
        // environment checklist and the active case form.
        const casePanel = await openTab(page, 'Case');
        const quickStart = casePanel.locator('.openfoam-quick-start');
        await expect(quickStart).toBeVisible();
        await expect(quickStart).toHaveAttribute('role', 'note');
        await expect(quickStart).toHaveAttribute('aria-label', 'Quick start guide');
        for (const label of ['Review environment', 'Save project', 'Build and run']) {
            await expect(quickStart.getByRole('button', { name: new RegExp(`^${label}`) })).toBeVisible();
        }
        await expect(quickStart.getByRole('button', { name: 'Hide quick start guide', exact: true })).toBeVisible();

        // Save from the guide can name an unsaved project.
        await quickStart.getByRole('button', { name: /^Save project/ }).click();
        const saveDialogTitle = page.getByText('Save OpenFOAM Studio Project', { exact: true });
        await expect(saveDialogTitle).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(saveDialogTitle).toBeHidden();

        // Quick start → Review environment expands the checklist and focuses
        // the first row that needs attention (Python, before the first probe).
        const environmentChecklist = casePanel.locator('.openfoam-environment-checklist');
        await casePanel.getByText('Setup checklist', { exact: true }).click();
        await expect(environmentChecklist).not.toHaveAttribute('open', '');
        await quickStart.getByRole('button', { name: /^Review environment/ }).click();
        await expect(environmentChecklist).toHaveAttribute('open', '');
        await expect.poll(() => page.evaluate(() => document.activeElement?.classList.contains('openfoam-env-row') ?? false)).toBe(true);
        await expect(page.locator('.openfoam-env-row:focus')).toHaveAttribute('id', /-env-python$/);
        await expect(page.locator('.openfoam-env-row:focus')).toBeVisible();

        // Quick start → Build and run cannot jump to Run before a build; it
        // explains the missing step and reveals the Build case action or its
        // visible gate reason.
        await quickStart.getByRole('button', { name: /^Build and run/ }).click();
        await expect(page.getByRole('tab', { name: 'Case', exact: true })).toHaveAttribute('aria-selected', 'true');
        await expect(quickStart.locator('.openfoam-quick-start-status')).toContainText(
            /Build the active template first|The built case uses/
        );
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const active = document.activeElement;
                    return active?.getAttribute('aria-label') === 'Build case' || (active?.id ?? '').endsWith('-build-gate');
                })
            )
            .toBe(true);

        // Dismissal is session-only and survives tab switches in the same widget.
        await quickStart.getByRole('button', { name: 'Hide quick start guide', exact: true }).click();
        await expect(quickStart).toHaveCount(0);
        await page.getByRole('tab', { name: 'Run', exact: true }).click();
        await expect(page.getByRole('tab', { name: 'Run', exact: true })).toHaveAttribute('aria-selected', 'true');
        await page.getByRole('tab', { name: 'Case', exact: true }).click();
        await expect(quickStart).toHaveCount(0);

        // The header Environment stat returns to Case and focuses the first
        // actionable checklist row from any tab.
        await page.getByRole('tab', { name: 'Materials & Nuclear Data', exact: true }).click();
        await dashboard.locator('.openfoam-stat', { hasText: 'Environment' }).click();
        await expect(page.getByRole('tab', { name: 'Case', exact: true })).toHaveAttribute('aria-selected', 'true');
        await expect.poll(() => page.evaluate(() => document.activeElement?.classList.contains('openfoam-env-row') ?? false)).toBe(true);

        await expect(casePanel).toContainText('Environment');
        await expect(casePanel.locator('.openfoam-env-row')).toHaveCount(7);
        for (const label of [
            'Python environment',
            'foamForNuclear v2512',
            'foamlib',
            'ESI OpenFOAM v2606',
            'GeN-Foam executable',
            'MPI',
            'OpenMC (nuclear-data handoff)'
        ]) {
            await expect(casePanel.locator('.openfoam-env-row-label', { hasText: label })).toHaveCount(1);
        }
        await casePanel.getByRole('button', { name: 'Check again' }).click();
        const environmentValue = dashboard.locator('.openfoam-stat', { hasText: 'Environment' }).locator('.openfoam-stat-value');
        await expect(environmentValue).not.toHaveText('Not checked', { timeout: 120_000 });
        const status = ((await environmentValue.textContent()) ?? '').trim();
        if (status !== 'Ready') {
            expect(['Incomplete', 'Check failed']).toContain(status);
        }
        await expect(casePanel.getByRole('button', { name: 'Copy install command' })).toBeVisible();
        await expect(casePanel.getByRole('button', { name: 'Open installation docs' })).toBeVisible();

        // The Case tab stays focused on the active project. New project in the
        // header opens the picker without embedding a gallery beside the form.
        await expect(casePanel.locator('.openfoam-starter-card')).toHaveCount(0);
        await expect(casePanel.locator('.openfoam-reference-library')).toHaveCount(0);
        await expect(casePanel.getByRole('heading', { name: 'What a template gives you' })).toHaveCount(0);
        await dashboard.getByRole('button', { name: 'New project', exact: true }).click();
        const picker = page.locator('.openfoam-new-project-dialog');
        await expect(picker).toBeVisible({ timeout: 30_000 });
        await expect(picker.locator('.nuke-dialog-title')).toHaveText('New OpenFOAM Project');
        await expect(picker.locator('.openfoam-new-project-card')).toHaveCount(3);
        await expect(picker.getByLabel('Project name', { exact: true })).toHaveValue('ffn-guided-slab');
        await picker.locator('.openfoam-new-project-card', { hasText: '2D FFTF core' }).click();
        await expect(picker.getByLabel('Project name', { exact: true })).toHaveValue('ffn-fftf');
        await picker.locator('.openfoam-new-project-card', { hasText: 'Generic PWR fuel rod' }).click();
        await expect(picker.getByLabel('Project name', { exact: true })).toHaveValue('ffn-pwr');
        await picker.locator('.openfoam-new-project-card', { hasText: 'Guided 1D reactor slab' }).click();
        await expect(picker.getByLabel('Project name', { exact: true })).toHaveValue('ffn-guided-slab');
        await picker.getByRole('button', { name: 'Create Project' }).click();
        const createDiscard = page.locator('#theia-dialog-shell');
        await expect(createDiscard).toBeVisible();
        await createDiscard.getByRole('button', { name: 'Discard', exact: true }).click();
        await expect(createDiscard).toBeHidden();
        await expect(picker).toBeHidden();
        await expect(dashboard.getByText(/Created ffn-guided-slab from Guided 1D reactor slab/)).toBeVisible();
        await expect(casePanel.locator('.openfoam-quick-start')).toHaveCount(0);

        // The guided form stays in the Case tab with grouped fields.
        for (const group of ['Mesh', 'Time', 'Physics', 'Output']) {
            await expect(casePanel.locator('.openfoam-fieldset legend', { hasText: group })).toHaveCount(1);
        }
        for (const label of GUIDED_FIELDS) {
            await expect(casePanel.getByLabel(label, { exact: true })).toBeVisible();
        }
        await expect(casePanel.getByRole('combobox', { name: 'MPI processes' })).toBeVisible();
        await expect(casePanel.getByLabel('Project name', { exact: true })).toHaveValue('ffn-guided-slab');
        await expect(casePanel.getByLabel('Output directory', { exact: true })).not.toHaveValue('');

        // Open the written project through the `.nuke-openfoam` open handler;
        // this exercises the real lifecycle before the handoff.
        await openFileByQuickOpen(page, 'ffn-guided-slab.nuke-openfoam');
        await expect(dashboard.locator('.openfoam-header-title-text')).toContainText('Guided 1D slab');
        await expect(dashboard.getByText('Opened ffn-guided-slab.nuke-openfoam.')).toBeVisible();
        await page.waitForTimeout(1000);

        // Materials: compact empty state and the one-shot OpenMC handoff.
        const materials = await openTab(page, 'Materials & Nuclear Data');
        await expect(page.getByRole('tab', { name: 'Materials & Nuclear Data', exact: true })).toHaveAttribute('aria-selected', 'true');
        await expect(materials).toContainText('zone0');
        await expect(materials).toContainText('reference');
        const fromOpenMc = materials.getByRole('button', { name: 'From OpenMC…', exact: true });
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
        await expect(dialog.getByLabel('Zone row 1 domain', { exact: true })).toHaveValue('Fuel');
        await expect(dialog.getByLabel('Zone row 1 zone name', { exact: true })).toHaveValue('fuel');
        await expect(dialog.getByLabel('Zone row 1 fuel fraction', { exact: true })).toHaveValue('1');
        await expect(dialog.getByLabel('Zone row 2 domain', { exact: true })).toHaveValue('Cladding');
        await expect(dialog.getByLabel('Zone row 3 domain', { exact: true })).toHaveValue('Water');
        await dialog.getByRole('button', { name: 'Add zone row' }).click();
        await expect(dialog.getByLabel('Zone row 4 domain', { exact: true })).toBeVisible();
        await dialog.getByRole('button', { name: 'Remove zone row 4' }).click();
        await expect(dialog.getByLabel('Zone row 4 domain', { exact: true })).toHaveCount(0);

        // Auto-detect reads the fixture XML and fills rows without a preview.
        await dialog.getByLabel('OpenMC model directory').fill(MODEL_DIRECTORY);
        await dialog.getByRole('button', { name: 'Auto-detect domains' }).click();
        await expect(dialog.getByText(/Replaced the zone rows|No OpenMC domains|openfoam\./).first()).toBeVisible({ timeout: 60_000 });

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

        // Run: one lead action, then the readiness checklist. The checked
        // environment decides the state without requiring a real toolchain.
        const run = await openTab(page, 'Run');
        const nextStep = run.locator('.openfoam-run-next-step');
        await expect(nextStep).toBeVisible();
        await expect(nextStep).toHaveAttribute('role', 'note');
        await expect(nextStep).toHaveAttribute('aria-label', 'Run next step');
        const nextStepTitle = ((await nextStep.locator('.nuke-badge').first().textContent()) ?? '').trim();
        expect(['Environment missing', 'Build first', 'Ready to run']).toContain(nextStepTitle);
        if (status === 'Ready') {
            await expect(nextStep).toContainText('Ready to run');
            await expect(nextStep.getByRole('button', { name: 'Run case', exact: true })).toBeVisible();
        } else {
            await expect(nextStep).toContainText('Environment missing');
            await expect(nextStep.getByRole('button', { name: 'Review environment', exact: true })).toBeVisible();
        }
        const readiness = run.locator('.openfoam-readiness-list');
        await expect(readiness).toBeVisible();
        for (const label of ['Environment', 'Project', 'Case directory']) {
            await expect(readiness.locator('.openfoam-readiness-label', { hasText: label })).toBeVisible();
        }
        const readinessRun = run.getByRole('button', { name: 'Run case' }).last();
        if (status === 'Ready') {
            await expect(readinessRun).toBeEnabled();
        } else {
            await expect(readinessRun).toBeDisabled();
        }

        // Results: the empty state names the summary, the report card names the
        // export, and the comparison stays disabled with a visible reason.
        const results = await openTab(page, 'Results');
        await expect(results.locator('.nuke-empty-state-title')).toHaveText('Run or summarize a case');
        await expect(results.locator('.nuke-empty-state-message')).toContainText('Summarize the case directory');
        await expect(results.getByRole('button', { name: 'Summarize results', exact: true })).toBeEnabled();
        await expect(results.getByRole('button', { name: 'Go to Run', exact: true })).toBeVisible();
        const reportCard = results.locator('.openfoam-report-card');
        await expect(reportCard).toBeVisible();
        await expect(reportCard).toHaveAttribute('role', 'note');
        await expect(reportCard).toContainText('latest k-eff, reported power, residuals per equation');
        await expect(reportCard).toContainText('Saved runs keep their cases and logs beside the project.');
        await expect(reportCard.locator('.openfoam-summary-row', { hasText: 'Output file' }).locator('dd')).toHaveText(
            /ffn-guided-slab-results\.md$/
        );
        await expect(reportCard.getByRole('button', { name: 'Export report', exact: true })).toBeDisabled();
        await expect(
            results.locator('.openfoam-compare-actions').getByRole('button', { name: 'Compare runs', exact: true })
        ).toBeDisabled();
        await expect(results.locator('.openfoam-compare-reason')).toContainText('Run the case twice');
        await expect(results).toContainText('No runs in this session yet');

        // Sweeps: preview one guided parameter without starting the solver.
        const sweeps = await openTab(page, 'Sweeps');
        const planSweep = sweeps.getByRole('button', { name: 'Plan sweep' });
        const saveSweep = sweeps.getByRole('button', { name: 'Save sweep' });
        await expect(sweeps.getByRole('combobox', { name: 'Sweep parameter' })).toContainText('Slab height');
        await expect(saveSweep).toBeDisabled();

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
        await expect(comparison).toContainText('Variant 1');
        await expect(comparison).toContainText('Variant 3');
        await expect(sweeps.getByRole('heading', { name: 'Sweep comparison' })).toBeVisible();
        await expect(sweeps.locator('.openfoam-sweep-status')).toContainText('Planned 3 slab height variants');
        await expect(saveSweep).toBeEnabled();

        expect(severeErrors(errors), `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    });

    test('creates an unsaved project directly from a starter template card', async ({ page }) => {
        const errors = collectErrors(page);
        await page.goto('/');
        await waitForWorkbench(page);
        await runCommand(page, 'Open OpenFOAM Studio');

        const dashboard = page.locator('.openfoam-widget.openfoam-dashboard');
        await expect(dashboard).toBeVisible({ timeout: 30_000 });
        const landingCard = dashboard.locator('.openfoam-landing-gallery .openfoam-starter-card').filter({ hasText: '2D FFTF core' });
        const referenceLibrary = dashboard.locator('.openfoam-reference-library');
        const referenceSummary = referenceLibrary.getByText('Reference templates (6)', { exact: true });
        await expect(referenceSummary).toBeVisible();
        await expect(referenceLibrary).not.toHaveAttribute('open', '');
        await referenceSummary.press('Enter');
        await expect(referenceLibrary).toHaveAttribute('open', '');
        await expect(referenceLibrary.locator('.openfoam-reference-card')).toHaveCount(6);
        await expect(referenceLibrary.getByText('3D SmallESFR core', { exact: true })).toBeVisible();
        await landingCard.click();

        await expect(dashboard.getByText('Created ffn-fftf from 2D FFTF core.')).toBeVisible();
        await expect(dashboard.locator('.openfoam-tab-bar')).toBeVisible();
        await expect(dashboard.locator('.openfoam-starter-card')).toHaveCount(0);
        await expect(dashboard.locator('.openfoam-header-title-text')).toContainText('2D FFTF core');
        await expect(dashboard.getByLabel('Project name', { exact: true })).toHaveValue('ffn-fftf');
        await expect(dashboard.getByText('2D FFTF core parameters')).toBeVisible();

        expect(severeErrors(errors), `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    });

    test('uses the Theia discard confirmation instead of a browser confirm', async ({ page }) => {
        const errors = collectErrors(page);
        await page.goto('/');
        await waitForWorkbench(page);
        await runCommand(page, 'Open OpenFOAM Studio');
        const dashboard = page.locator('.openfoam-widget.openfoam-dashboard');
        await expect(dashboard).toBeVisible({ timeout: 30_000 });
        await dashboard.locator('.openfoam-landing-gallery .openfoam-starter-card').filter({ hasText: 'Guided 1D reactor slab' }).click();
        const casePanel = await openTab(page, 'Case');
        await casePanel.getByLabel('Slab height (m)', { exact: true }).fill('1.6');

        let nativeDialog = false;
        page.on('dialog', (dialog) => {
            nativeDialog = true;
            void dialog.dismiss();
        });
        await dashboard.getByRole('button', { name: 'New project', exact: true }).click();
        const picker = page.locator('.openfoam-new-project-dialog');
        await picker.locator('.openfoam-new-project-card', { hasText: '2D FFTF core' }).click();
        await picker.getByRole('button', { name: 'Create Project' }).click();
        const dialogShell = page.locator('#theia-dialog-shell');
        await expect(dialogShell).toBeVisible();
        await expect(dialogShell).toContainText('Discard unsaved changes?');
        expect(nativeDialog).toBe(false);
        await dialogShell.getByRole('button', { name: 'Cancel', exact: true }).click();
        await expect(dialogShell).toBeHidden();
        await expect(casePanel.getByLabel('Slab height (m)', { exact: true })).toHaveValue('1.6');

        expect(severeErrors(errors), `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    });

    test('resolves the Ask AI menu from the visible dashboard context', async ({ page }) => {
        const errors = collectErrors(page);
        await page.setViewportSize({ width: 1440, height: 1000 });
        await page.goto('/');
        await waitForWorkbench(page);
        await runCommand(page, 'Open OpenFOAM Studio');

        const dashboard = page.locator('.openfoam-widget.openfoam-dashboard');
        await expect(dashboard).toBeVisible({ timeout: 30_000 });
        await dashboard.locator('.openfoam-landing-gallery .openfoam-starter-card').filter({ hasText: 'Guided 1D reactor slab' }).click();
        await expect(dashboard.locator('.openfoam-tab-bar')).toBeVisible();

        // NukeAI is optional; a build without it renders no Ask AI control.
        const trigger = dashboard.getByRole('button', { name: 'Ask AI about this case', exact: true });
        const available = await trigger.waitFor({ state: 'visible', timeout: 30_000 }).then(
            () => true,
            () => false
        );
        test.skip(!available, 'NukeAI is not part of this build; the Ask AI menu is absent.');
        await expect(trigger).toHaveAttribute('aria-haspopup', 'menu');

        await trigger.click();
        const menu = page.getByRole('menu', { name: 'Ask AI about this case' });
        await expect(menu).toBeVisible();
        await expect(menu.getByRole('menuitem')).toHaveCount(6);
        for (const title of [
            'Summarize the case',
            'Validate the case',
            'Explain the last run',
            'Diagnose the last run',
            'Edit template parameters with AI',
            'Create a project with AI'
        ]) {
            await expect(menu.getByRole('menuitem', { name: title })).toBeVisible();
        }

        // Escape closes the popup and restores focus to the header trigger.
        await page.keyboard.press('Escape');
        await expect(menu).toBeHidden();
        await expect(trigger).toBeFocused();

        expect(severeErrors(errors), `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    });
});

test('opens an earlier FFTF vector field after a reload and a missing-field error', async ({ page }) => {
    test.skip(process.env.NUKE_E2E_OPENFOAM_SAVED_RUNS !== '1', 'requires the configured FFN toolchain');
    test.setTimeout(300_000);
    fs.mkdirSync(CASES_DIRECTORY, { recursive: true });
    const output = fs.mkdtempSync(path.join(CASES_DIRECTORY, 'fftf-history-'));
    const errors = collectErrors(page);
    try {
        await page.goto('/');
        await waitForWorkbench(page);
        await runCommand(page, 'Open OpenFOAM Studio');
        const dashboard = page.locator('.openfoam-widget.openfoam-dashboard');
        await dashboard.locator('.openfoam-landing-gallery .openfoam-starter-card').filter({ hasText: '2D FFTF' }).click();
        const casePanel = await openTab(page, 'Case');
        await casePanel.getByRole('button', { name: 'Check again' }).click();
        await expect(dashboard.locator('.openfoam-stat', { hasText: 'Environment' })).toContainText('Ready', { timeout: 60_000 });
        await casePanel.getByLabel('Output directory', { exact: true }).fill(output);
        const transient = casePanel.getByRole('checkbox', { name: 'Transient', exact: true });
        await transient.press('Space');
        await expect(transient).toBeChecked();
        await casePanel.getByLabel('End time (s)', { exact: true }).fill('0.1');
        await casePanel.getByLabel('Time step (s)', { exact: true }).fill('0.05');
        await casePanel.getByRole('button', { name: 'Build case', exact: true }).click();
        await expect(dashboard.locator('.openfoam-status')).toContainText('Case written', { timeout: 60_000 });
        const project = fs.readdirSync(output).find((name) => name.endsWith('.nuke-openfoam'));
        expect(project).toBeDefined();
        const runs = path.join(output, project!.replace(/\.nuke-openfoam$/, '.runs'));
        const runPanel = await openTab(page, 'Run');
        await runPanel.getByRole('button', { name: 'Run case', exact: true }).last().click();
        await expect(dashboard.locator('.openfoam-status')).toContainText('GeN-Foam finished', { timeout: 60_000 });
        const first = fs.readdirSync(runs)[0];
        const log = path.join(runs, first, 'case', 'log.GeN-Foam');
        const before = fs.readFileSync(log, 'utf8');
        await runPanel.getByRole('button', { name: 'Run case', exact: true }).last().click();
        await expect(dashboard.locator('.openfoam-status')).toContainText('GeN-Foam finished', { timeout: 60_000 });
        expect(fs.readdirSync(runs)).toHaveLength(2);
        expect(fs.readFileSync(log, 'utf8')).toBe(before);

        await page.reload();
        await waitForWorkbench(page);
        await openFileByQuickOpen(page, project!);
        await openTab(page, 'Results');
        await expect(section(page, 'Saved runs')).toBeVisible();
        await section(page, 'Saved runs').getByRole('combobox', { name: 'Saved run' }).click();
        await page.getByRole('option').last().click();
        await expect(section(page, 'Saved run results')).toContainText('Saved solver result');
        const metrics = section(page, 'FFTF coolant and power');
        await expect(metrics.getByRole('row', { name: /^Coolant inlet temperature/ })).toContainText('633.15');
        await expect(metrics.getByRole('row', { name: /^Wedge fuel-pin power/ })).not.toContainText('—');
        await metrics.getByRole('combobox', { name: 'Reference run' }).click();
        await page.getByRole('option').last().click({ timeout: 10_000 });
        await expect(metrics.getByRole('columnheader', { name: 'Reference run · 0.1 s' })).toBeVisible();
        await expect(
            metrics
                .getByRole('row', { name: /^Full-core power input/ })
                .getByRole('cell')
                .last()
        ).toHaveText('0');
        const fields = section(page, 'Saved run fields');
        const time = fields.getByRole('combobox', { name: 'Field time' });
        const field = fields.getByRole('combobox', { name: 'Field', exact: true });
        await expect(time).toContainText('0.1 s');
        await expect(field).toContainText('Coolant temperature (T, K)');
        await time.click();
        await page
            .getByRole('option')
            .filter({ hasText: /^0\.05 s$/ })
            .click({ timeout: 10_000 });
        await expect(time).toContainText('0.05 s');
        const source = path.join(runs, first, 'case', '0.05', 'fluidRegion', 'T');
        fs.renameSync(source, source + '.hold');
        const open = fields.getByRole('button', { name: 'Open in viewer', exact: true });
        await open.click();
        await expect(fields).toContainText('openfoam.field-unavailable');
        await expect(section(page, 'Saved run results')).toContainText('Saved solver result');
        await field.click();
        await page.getByRole('option').filter({ hasText: 'Coolant velocity (U, m/s)' }).click({ timeout: 10_000 });
        await open.click();
        const viewer = page.locator('[id^="nuke-visualizer.widget:"]');
        await expect(viewer).toContainText('PolyData', { timeout: 60_000 });
        await expect(viewer.locator('canvas').first()).toBeVisible();
        expect(fs.readdirSync(path.join(runs, first, 'fields')).some((file) => /-0\.05-U-[\da-f]+\.vtk$/.test(file))).toBe(true);
        expect(severeErrors(errors)).toEqual([]);
    } finally {
        fs.rmSync(output, { recursive: true, force: true });
    }
});

test('runs and inspects a saved FFTF sweep after a reload', async ({ page }) => {
    test.skip(process.env.NUKE_E2E_OPENFOAM_SAVED_RUNS !== '1', 'requires the configured FFN toolchain');
    test.setTimeout(300_000);
    const output = fs.mkdtempSync(path.resolve('openfoam-fftf-sweep-'));
    const errors = collectErrors(page);
    try {
        await page.goto('/');
        await waitForWorkbench(page);
        await runCommand(page, 'Open OpenFOAM Studio');
        const dashboard = page.locator('.openfoam-widget.openfoam-dashboard');
        await dashboard.locator('.openfoam-landing-gallery .openfoam-starter-card').filter({ hasText: '2D FFTF' }).click();
        const casePanel = await openTab(page, 'Case');
        await casePanel.getByRole('button', { name: 'Check again' }).click();
        await expect(casePanel.getByRole('button', { name: 'Check again' })).toHaveAttribute('aria-busy', 'false');
        await expect(dashboard.locator('.openfoam-stat', { hasText: 'Environment' })).toContainText('Ready');
        await casePanel.getByLabel('Output directory', { exact: true }).fill(output);
        const caseName = 'fftf-sweep-browser';
        await casePanel.getByLabel('Project name', { exact: true }).fill(caseName);
        await casePanel.getByRole('button', { name: 'Build case', exact: true }).click();
        await expect(dashboard.locator('.openfoam-status')).toContainText('Case written', { timeout: 60_000 });
        const project = caseName + '.nuke-openfoam';

        const planner = await openTab(page, 'Sweeps');
        await expect(planner.getByRole('combobox', { name: 'Sweep parameter' })).toContainText('Coolant inlet temperature');
        await planner.getByLabel('Sweep values', { exact: true }).fill('630, 650');
        await planner.getByRole('button', { name: 'Plan sweep' }).click();
        await planner.getByRole('button', { name: 'Save sweep' }).click();
        await expect(planner).toContainText('0 of 2 variants completed.');

        await page.reload();
        await waitForWorkbench(page);
        await openFileByQuickOpen(page, project);
        await expect(dashboard.locator('.openfoam-header-stats')).toContainText('2d-fftf');
        const reopened = await openTab(page, 'Sweeps');
        await expect(reopened.locator('.openfoam-sweep-table tbody tr')).toHaveCount(2);
        await expect(reopened).toContainText('0 of 2 variants completed.');
        const run = reopened.getByRole('button', { name: 'Run sweep', exact: true });
        if (!(await run.isEnabled())) {
            await openTab(page, 'Case');
            await dashboard.getByRole('button', { name: 'Check again' }).click();
            await expect(dashboard.getByRole('button', { name: 'Check again' })).toHaveAttribute('aria-busy', 'false');
            await openTab(page, 'Sweeps');
        }
        await run.click();
        await expect(reopened).toContainText('2 of 2 variants completed.', { timeout: 120_000 });
        const table = reopened.locator('.openfoam-sweep-table');
        await expect(table.getByRole('button', { name: 'Attempt 1 · Succeeded' })).toHaveCount(2);
        await reopened.getByRole('button', { name: 'Export JSON' }).click();
        const planRoot = path.join(output, caseName + '.runs', '.sweeps');
        const [id] = fs.readdirSync(planRoot);
        const report = path.join(planRoot, id, 'comparison.json');
        await expect.poll(() => fs.existsSync(report)).toBe(true);
        expect(JSON.parse(fs.readFileSync(report, 'utf8'))).toMatchObject({ baselineIndex: 1, parameter: 'inletTemperature', unit: 'K' });
        await expect(dashboard).toBeHidden();
        await runCommand(page, 'Open OpenFOAM Studio');
        await table.getByRole('button', { name: 'Attempt 1 · Succeeded' }).first().click();
        await expect(section(page, 'Saved runs').getByRole('button', { name: 'Open solver log' })).toBeVisible();
        await expect(severeErrors(errors), `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    } finally {
        fs.rmSync(output, { recursive: true, force: true });
    }
});

async function saveOpenFOAMFixture(page: Page, file: string, action: () => Promise<void>): Promise<void> {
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

test('saves and reopens a blank OpenFOAM project and can complete a custom run', async ({ page }) => {
    test.setTimeout(300_000);
    const errors = collectErrors(page);
    fs.mkdirSync(CASES_DIRECTORY, { recursive: true });
    const root = fs.mkdtempSync(path.join(CASES_DIRECTORY, 'blank-'));
    const file = path.join(root, path.basename(root) + '.nuke-openfoam');
    try {
        await page.goto('/');
        await waitForWorkbench(page);
        await runCommand(page, 'Open OpenFOAM Studio');
        const dashboard = page.locator('.openfoam-widget.openfoam-dashboard');
        await dashboard.getByRole('button', { name: 'Blank project', exact: true }).click();
        const picker = dashboard.getByRole('dialog', { name: 'New OpenFOAM Project' });
        await expect(picker.getByRole('button', { name: /Blank project/ })).toHaveAttribute('aria-pressed', 'true');
        await picker.getByLabel('Project name', { exact: true }).fill(path.basename(root));
        await picker.getByRole('button', { name: 'Create Project' }).click();
        const setup = section(page, 'Custom case setup');
        await expect(setup.getByRole('combobox', { name: 'Custom solver' })).toContainText('Choose a solver');
        await expect(section(page, 'Build and check mesh').getByRole('button', { name: 'Build case' })).toBeDisabled();
        await saveOpenFOAMFixture(page, file, () => setup.getByRole('button', { name: 'Save draft' }).click());
        expect(JSON.parse(fs.readFileSync(file, 'utf8')).state).not.toHaveProperty('templateId');
        await page.reload();
        await waitForWorkbench(page);
        await openFileByQuickOpen(page, path.basename(file));
        await expect(setup.getByRole('combobox', { name: 'Custom solver' })).toContainText('Choose a solver');
        if (process.env.NUKE_E2E_OPENFOAM_CUSTOM === '1') {
            await setup.getByRole('button', { name: 'Use channel defaults' }).click();
            await section(page, 'Mesh and patches').getByLabel('Patch name 1', { exact: true }).fill('feed');
            await section(page, 'Mesh and patches').getByLabel('Patch name 2', { exact: true }).fill('drain');
            const mesh = section(page, 'Build and check mesh');
            await expect(mesh).toContainText('icoFoam available', { timeout: 60_000 });
            await mesh.getByRole('button', { name: 'Build case', exact: true }).click();
            await expect(mesh).toContainText('Mesh checked', { timeout: 60_000 });
            const run = await openTab(page, 'Run');
            await run.getByRole('button', { name: 'Run case', exact: true }).click();
            await expect(dashboard.locator('.openfoam-status')).toContainText('OpenFOAM run finished.', { timeout: 60_000 });
            await openTab(page, 'Results');
            const fields = section(page, 'Saved run fields');
            await expect(fields.getByRole('combobox', { name: 'Field time' })).toContainText('0.2 s');
            await expect(fields.getByRole('combobox', { name: 'Field', exact: true })).toContainText('U (m/s)');
            const history = section(page, 'Patch time series');
            await history.getByRole('button', { name: 'Sample written times' }).click();
            await expect(history.getByText(/Outlet volumetric flow/).first()).toBeVisible();
            await expect(history.getByRole('button', { name: 'Open CSV' })).toBeVisible();
            await page.reload();
            await waitForWorkbench(page);
            await openFileByQuickOpen(page, path.basename(file));
            await openTab(page, 'Results');
            await expect(fields.getByRole('combobox', { name: 'Field time' })).toContainText('0.2 s');
            await fields.getByRole('button', { name: 'Open in viewer', exact: true }).click();
            const viewer = page.locator('[id^="nuke-visualizer.widget:"]');
            await expect(viewer.locator('canvas').first()).toBeVisible({ timeout: 60_000 });
        }
        expect(severeErrors(errors)).toEqual([]);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('opens an external OpenFOAM marker and sends the written snapshot to FESTIM', async ({ page }) => {
    test.skip(process.env.NUKE_E2E_OPENFOAM_CUSTOM !== '1', 'requires the configured OpenFOAM field reader');
    test.setTimeout(300_000);
    const errors = collectErrors(page);
    fs.mkdirSync(CASES_DIRECTORY, { recursive: true });
    const root = fs.mkdtempSync(path.join(CASES_DIRECTORY, 'external-'));
    const slug = path.basename(root);
    const project = path.join(root, slug + '.nuke-openfoam');
    try {
        fs.cpSync('extensions/festim-studio/tests/e2e/assets/openfoam-channel', path.join(root, 'case'), { recursive: true });
        fs.renameSync(path.join(root, 'case', 'openfoam-channel.foam'), path.join(root, 'case', slug + '.foam'));
        await page.goto('/');
        await waitForWorkbench(page);
        await openFileByQuickOpen(page, 'festim-cfd-handoff.nuke-festim');
        await expect(page.locator('.festim-dashboard')).toBeVisible();
        await openFileByQuickOpen(page, slug + '.foam');
        const casePanel = section(page, 'Existing OpenFOAM case');
        await expect(casePanel).toBeVisible();
        await saveOpenFOAMFixture(page, project, () => casePanel.getByRole('button', { name: 'Inspect case' }).click());
        const fields = section(page, 'Saved run fields');
        await expect(fields.getByRole('combobox', { name: 'Field time' })).toContainText('1 s');
        await fields.getByRole('button', { name: 'Send to FESTIM' }).click();
        const handoff = page.locator('.festim-cfd-handoff-dialog');
        await expect(handoff.getByLabel('OpenFOAM case path')).toHaveValue(new RegExp(slug + '\\.foam$'));
        await expect(handoff.getByRole('combobox', { name: 'CFD source time' })).toContainText('1 s');
        expect(severeErrors(errors)).toEqual([]);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('continues a heated OpenFOAM run after showing the mass and heat balance', async ({ page }) => {
    test.skip(process.env.NUKE_E2E_OPENFOAM_HEATED !== '1', 'requires buoyantPimpleFoam and PyVista');
    test.setTimeout(300_000);
    const errors = collectErrors(page);
    fs.mkdirSync(CASES_DIRECTORY, { recursive: true });
    const root = fs.mkdtempSync(path.join(CASES_DIRECTORY, 'heated-'));
    const name = path.basename(root);
    const file = path.join(root, name + '.nuke-openfoam');
    try {
        await page.goto('/');
        await waitForWorkbench(page);
        await runCommand(page, 'Open OpenFOAM Studio');
        const dashboard = page.locator('.openfoam-widget.openfoam-dashboard');
        await dashboard.getByRole('button', { name: 'Blank project', exact: true }).click();
        const picker = dashboard.getByRole('dialog', { name: 'New OpenFOAM Project' });
        await picker.getByLabel('Project name', { exact: true }).fill(name);
        await picker.getByRole('button', { name: 'Create Project' }).click();
        const setup = section(page, 'Custom case setup');
        await setup.getByRole('button', { name: 'Use heated channel defaults' }).click();
        await saveOpenFOAMFixture(page, file, () => setup.getByRole('button', { name: 'Save draft' }).click());
        const mesh = section(page, 'Build and check mesh');
        const bashrc = process.env.NUKE_E2E_OPENFOAM_BASHRC;
        if (bashrc) {
            await mesh.getByRole('button', { name: 'Project runtime' }).click();
            await page.locator('.quick-input-widget .monaco-list-row', { hasText: 'OpenFOAM bashrc' }).click();
            await page.getByPlaceholder('Absolute path to etc/bashrc, or blank for workspace default').fill(bashrc);
            await page.getByRole('button', { name: 'OK', exact: true }).click();
        }
        await expect(mesh).toContainText('buoyantPimpleFoam available', { timeout: 60_000 });
        const statepoint = process.env.NUKE_E2E_OPENFOAM_HEATING_STATEPOINT;
        if (statepoint) {
            const heating = section(page, 'OpenMC heating');
            await heating.getByLabel('Heating statepoint path').fill(statepoint);
            await heating.getByLabel('Heating tally ID').fill('15');
            await heating.getByLabel('Source rate (particles/s)').fill('1e15');
            await heating.getByRole('button', { name: 'Preview heating transfer' }).click();
            await expect(heating.getByRole('status')).toContainText('160 CFD cells · 100% coverage');
            await heating.getByRole('button', { name: 'Use heating map' }).click();
            await setup.getByRole('button', { name: 'Save draft' }).click();
            await expect.poll(() => JSON.parse(fs.readFileSync(file, 'utf8')).state.heating?.tallyId).toBe(15);
        }
        const runTab = await openTab(page, 'Run');
        await runTab.getByRole('button', { name: 'Run case', exact: true }).click();
        await expect(dashboard.locator('.openfoam-status')).toContainText('OpenFOAM run finished.', { timeout: 60_000 });
        await openTab(page, 'Results');
        const fields = section(page, 'Saved run fields');
        await expect(fields.getByRole('combobox', { name: 'Field time' })).toContainText('0.2 s');
        const history = section(page, 'Patch time series');
        await history.getByRole('button', { name: 'Sample written times' }).click();
        await expect(history.getByRole('figure', { name: /^Sensible heat balance residual \(W\)/ })).toBeVisible();
        await expect(history.getByRole('figure', { name: /^Net outward mass flow \(kg\/s\)/ })).toBeVisible();
        await fields.getByRole('button', { name: 'Continue from this time' }).click();
        await page.getByPlaceholder('New end time (s)').fill('0.3');
        await page.getByRole('button', { name: 'Run continuation' }).click();
        await expect(dashboard.locator('.openfoam-status')).toContainText('OpenFOAM run finished.', { timeout: 60_000 });
        await openTab(page, 'Results');
        await expect(fields.getByText(/Continued from 0\.2 s in attempt/)).toBeVisible();
        await expect(fields.getByRole('combobox', { name: 'Field time' })).toContainText('0.3 s');
        const attemptsRoot = path.join(root, name + '.runs');
        const attempts = fs
            .readdirSync(attemptsRoot)
            .map((id) => JSON.parse(fs.readFileSync(path.join(attemptsRoot, id, 'run.json'), 'utf8')));
        expect(attempts).toHaveLength(2);
        expect(attempts.find((attempt) => attempt.restart)?.restart).toMatchObject({ timeId: '0.2', endTime: 0.3 });
        await openTab(page, 'Case');
        await mesh.getByRole('button', { name: 'Build case', exact: true }).click();
        await expect(mesh.getByText('Maximum non-orthogonality (°)', { exact: true })).toBeVisible();
        await expect(mesh.getByRole('button', { name: 'Open mesh quality fields' })).toBeVisible();
        const sweeps = await openTab(page, 'Sweeps');
        await sweeps.getByRole('textbox', { name: 'Sweep values' }).fill('1, 2, 3');
        await sweeps.getByRole('button', { name: 'Plan sweep' }).click();
        await sweeps.getByRole('button', { name: 'Save sweep' }).click();
        await sweeps.getByRole('button', { name: 'Run sweep', exact: true }).click();
        await expect(sweeps).toContainText('3 of 3 variants completed.', { timeout: 90_000 });
        await expect(sweeps.getByRole('columnheader', { name: 'Peak temperature (K)' })).toBeVisible();
        await sweeps.getByRole('button', { name: 'Export JSON' }).click();
        const planRoot = path.join(attemptsRoot, '.sweeps');
        const [sweepId] = fs.readdirSync(planRoot);
        const report = path.join(planRoot, sweepId, 'comparison.json');
        await expect.poll(() => fs.existsSync(report)).toBe(true);
        const comparison = JSON.parse(fs.readFileSync(report, 'utf8'));
        expect(comparison.parameter).toBe('meshRefinement');
        expect(comparison.rows.map((row: { time: number }) => row.time)).toEqual([0.2, 0.2, 0.2]);
        expect(comparison.rows.every((row: { peakTemperature?: number }) => (row.peakTemperature ?? 0) > 300)).toBe(true);
        expect(severeErrors(errors)).toEqual([]);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('authors a fluid–solid case and reads interface heat after a real solve', async ({ page }) => {
    test.skip(process.env.NUKE_E2E_OPENFOAM_CHT !== '1', 'requires chtMultiRegionFoam and splitMeshRegions');
    test.setTimeout(300_000);
    const errors = collectErrors(page);
    fs.mkdirSync(CASES_DIRECTORY, { recursive: true });
    const root = fs.mkdtempSync(path.join(CASES_DIRECTORY, 'conjugate-'));
    const name = path.basename(root);
    const file = path.join(root, name + '.nuke-openfoam');
    try {
        await page.goto('/');
        await waitForWorkbench(page);
        await runCommand(page, 'Open OpenFOAM Studio');
        const dashboard = page.locator('.openfoam-widget.openfoam-dashboard');
        await dashboard.getByRole('button', { name: 'Blank project', exact: true }).click();
        const picker = dashboard.getByRole('dialog', { name: 'New OpenFOAM Project' });
        await picker.getByLabel('Project name', { exact: true }).fill(name);
        await picker.getByRole('button', { name: 'Create Project' }).click();
        const setup = section(page, 'Custom case setup');
        await setup.getByRole('combobox', { name: 'Custom solver' }).click();
        await page.getByRole('option', { name: /Conjugate fluid–solid heat transfer/ }).click();
        await setup.getByRole('button', { name: 'Use fluid–solid channel defaults' }).click();
        await expect(section(page, 'Solid cover').getByLabel('Exterior solid temperature (K)')).toHaveValue('330');
        await saveOpenFOAMFixture(page, file, () => setup.getByRole('button', { name: 'Save draft' }).click());
        const mesh = section(page, 'Build and check mesh');
        await expect(mesh).toContainText('splitMeshRegions available', { timeout: 60_000 });
        await mesh.getByRole('button', { name: 'Build case', exact: true }).click();
        await expect(mesh.getByRole('button', { name: 'Open solid mesh check log' })).toBeVisible({ timeout: 60_000 });
        const run = await openTab(page, 'Run');
        const remote = section(page, 'Remote runs');
        await remote.getByRole('combobox', { name: 'Remote launcher' }).click();
        await page.getByRole('option', { name: 'Slurm over SSH' }).click();
        await remote.getByLabel('SSH host', { exact: true }).fill('openfoam-test-cluster');
        await remote.getByLabel('Slurm partition', { exact: true }).fill('compute');
        await remote.getByRole('button', { name: 'Save remote profile' }).click();
        await expect(remote.getByRole('status')).toContainText('Remote runtime saved');
        expect(JSON.parse(fs.readFileSync(file, 'utf8')).state).not.toHaveProperty('remote');
        await run.getByRole('button', { name: 'Run case', exact: true }).click();
        await expect(dashboard.locator('.openfoam-status')).toContainText('OpenFOAM run finished.', { timeout: 60_000 });
        await openTab(page, 'Results');
        const fields = section(page, 'Saved run fields');
        await fields.getByRole('combobox', { name: 'Field region' }).click();
        await page
            .getByRole('option')
            .filter({ has: page.getByText('solid', { exact: true }) })
            .click({ timeout: 15_000 });
        await expect(fields.getByRole('combobox', { name: 'Field time' })).toContainText('0.2 s');
        const heat = section(page, 'Fluid–solid interface heat');
        await heat.getByRole('button', { name: 'Read interface heat history' }).click();
        await expect(heat.getByRole('row').filter({ has: page.getByRole('cell', { name: '0.1', exact: true }) })).toContainText('28.716');
        await openTab(page, 'Run');
        await expect(remote.getByLabel('SSH host', { exact: true })).toHaveValue('openfoam-test-cluster');
        await openTab(page, 'Results');
        await fields.getByRole('button', { name: 'Open run in Visualizer', exact: true }).click();
        const viewer = page.locator('.nuke-native-field-series');
        const badge = viewer.locator('.nuke-view-badge-text');
        await expect(badge).toHaveText('0.2 s · T (K) · fluid, solid');
        await expect(viewer.locator('canvas')).toBeVisible();
        await viewer.getByRole('checkbox', { name: 'Fixed color range' }).press('Space');
        const clip = viewer.locator('.viewer-nav-clip-trigger');
        await clip.click();
        const clipPopover = viewer.locator('.viewer-nav-clip-popover');
        const offset = clipPopover.locator('input.viewer-nav-clip-offset');
        await offset.focus();
        await offset.press('ArrowRight');
        await expect(clip).toHaveClass(/active/);
        await clip.click();
        await viewer.getByRole('button', { name: 'Previous step' }).click();
        await expect(badge).toHaveText('0.15 s · T (K) · fluid, solid');
        await expect(clip).toHaveClass(/active/);
        await expect(viewer.getByRole('checkbox', { name: 'Fixed color range' })).toBeChecked();
        await viewer.getByRole('checkbox', { name: 'solid', exact: true }).press('Space');
        await expect(badge).toHaveText('0.15 s · T (K) · fluid');
        await viewer.getByRole('combobox', { name: 'Run field' }).click();
        await page
            .getByRole('option')
            .filter({ has: page.getByText('U (m/s)', { exact: true }) })
            .click({ timeout: 15_000 });
        await expect(badge).toHaveText('0.15 s · U (m/s) · fluid');
        await viewer.getByRole('button', { name: 'Play', exact: true }).click();
        await expect(badge).toHaveText('0.2 s · U (m/s) · fluid');
        await viewer.getByRole('button', { name: 'Pause', exact: true }).click();
        expect(severeErrors(errors)).toEqual([]);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});
