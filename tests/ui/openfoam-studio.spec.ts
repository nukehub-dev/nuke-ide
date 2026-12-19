import * as fs from 'fs';
import * as path from 'path';
import { test, expect, type Page } from '@playwright/test';
import {
    OPENFOAM_STATE_SCHEMA_VERSION,
    createDefaultOpenFOAMState
} from '../../extensions/openfoam-studio/src/common/openfoam-state-schema';
import { collectErrors, openFileByQuickOpen, runCommand, waitForWorkbench, warmQuickOpen } from './helpers';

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

/** Switch the Results tab among Overview, Fields, and Sampling. */
async function openResultsView(page: Page, view: 'Overview' | 'Fields' | 'Sampling'): Promise<void> {
    const views = page.locator('.openfoam-dashboard').getByRole('tablist', { name: 'Results views' });
    await views.getByRole('tab', { name: view, exact: true }).click();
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
        await expect(landing.getByRole('button', { name: 'New project' })).toBeVisible();
        await expect(landing.getByRole('button', { name: 'Open project or case' })).toBeVisible();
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
        await expect(dashboard.locator('[data-openfoam-toolchain-summary]')).toBeVisible();
        await expect(dashboard.locator('[data-openfoam-toolchain-panel]')).toHaveCount(0);
        await dashboard.getByRole('button', { name: 'Manage toolchains' }).click();
        const toolchainDialog = dashboard.locator('.openfoam-toolchain-dialog');
        await expect(toolchainDialog).toBeVisible();
        await expect(toolchainDialog.locator('[data-openfoam-toolchain-panel]')).toBeVisible();
        await expect(toolchainDialog.getByRole('button', { name: 'Installation guide' })).toBeVisible();
        await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
        await page.evaluate(() => navigator.clipboard.writeText(''));
        await toolchainDialog.getByRole('button', { name: 'Copy install command' }).click();
        await expect
            .poll(() => page.evaluate(() => navigator.clipboard.readText()), { timeout: 60_000 })
            .toContain('/extensions/openfoam-studio/python/install_openfoam_toolchain.sh');
        const copiedInstallCommand = await page.evaluate(() => navigator.clipboard.readText());
        expect(copiedInstallCommand).not.toContain('raw.githubusercontent.com');
        await toolchainDialog.getByRole('button', { name: 'Close' }).first().click();
        await expect(toolchainDialog).toBeHidden();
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
        await page
            .locator('.dialogBlock')
            .filter({ hasText: 'Save OpenFOAM Studio Project' })
            .getByRole('button', { name: 'Cancel', exact: true })
            .click();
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
        const runReview = section(page, 'Run review');
        await expect(runReview).toBeVisible();
        await expect(runReview).toContainText(/Setup|Runtime|Mesh|Solver|Ready|Build/i);
        if ((await dashboard.locator('.openfoam-header-ai').count()) > 0) {
            await expect(runReview.getByRole('button', { name: 'Review with NukeAI' })).toBeVisible();
        }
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
        await expect(casePanel.getByRole('button', { name: 'Copy install command' })).toHaveCount(0);
        await expect(casePanel.getByRole('button', { name: 'Open installation docs' })).toHaveCount(0);
        await casePanel.getByRole('button', { name: 'Check again' }).click();
        const environmentValue = dashboard.locator('.openfoam-stat', { hasText: 'Environment' }).locator('.openfoam-stat-value');
        await expect(environmentValue).not.toHaveText('Not checked', { timeout: 120_000 });
        const status = ((await environmentValue.textContent()) ?? '').trim();
        if (status !== 'Ready') {
            expect(['Incomplete', 'Check failed']).toContain(status);
        }
        await expect(casePanel.getByRole('button', { name: 'Manage toolchains' })).toBeVisible();

        // The Case tab stays focused on the active project. New project in the
        // header opens the picker without embedding a gallery beside the form.
        await expect(casePanel.locator('.openfoam-starter-card')).toHaveCount(0);
        await expect(casePanel.locator('.openfoam-reference-library')).toHaveCount(0);
        await expect(casePanel.getByRole('heading', { name: 'What a template gives you' })).toHaveCount(0);
        await dashboard.getByRole('button', { name: 'New project', exact: true }).click();
        const picker = page.locator('.openfoam-new-project-dialog');
        await expect(picker).toBeVisible({ timeout: 30_000 });
        await expect(picker.locator('.nuke-dialog-title')).toHaveText('New OpenFOAM Project');
        await expect(picker.locator('.openfoam-new-project-card')).toHaveCount(7);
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
        await expect(
            page
                .locator('.theia-notifications-overlay')
                .getByText(/Created ffn-guided-slab from Guided 1D reactor slab/)
                .first()
        ).toBeVisible();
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
        await expect(page.locator('.theia-notifications-overlay').getByText('Opened ffn-guided-slab.nuke-openfoam.').first()).toBeVisible();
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

        await expect(page.locator('.theia-notifications-overlay').getByText('Created ffn-fftf from 2D FFTF core.').first()).toBeVisible();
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

        const recentMenu = dashboard.locator('.openfoam-recent');
        await recentMenu.locator('summary').click();
        await expect(recentMenu).toHaveAttribute('open', '');
        await trigger.click();
        await expect(recentMenu).not.toHaveAttribute('open', '');
        const menu = page.getByRole('menu', { name: 'Ask AI about this case' });
        await expect(menu).toBeVisible();
        await expect(menu.getByRole('menuitem')).toHaveCount(8);
        for (const title of [
            'Summarize the case',
            'Validate the case',
            'Explain the last run',
            'Diagnose the last run',
            'Edit template parameters with AI',
            'Create a project with AI',
            'Explain this sweep',
            'Fix readiness with AI'
        ]) {
            await expect(menu.getByRole('menuitem', { name: title })).toBeVisible();
        }

        // Escape closes the popup and restores focus to the header trigger.
        await page.keyboard.press('Escape');
        await expect(menu).toBeHidden();
        await expect(trigger).toBeFocused();

        expect(severeErrors(errors), `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    });

    test('opens the dockable run monitor and Results outline', async ({ page }) => {
        const errors = collectErrors(page);
        await page.setViewportSize({ width: 1440, height: 1000 });
        await page.goto('/');
        await waitForWorkbench(page);
        await runCommand(page, 'Open OpenFOAM Studio');
        const dashboard = page.locator('.openfoam-widget.openfoam-dashboard');
        await expect(dashboard).toBeVisible({ timeout: 30_000 });
        const guided = dashboard.locator('.openfoam-landing .openfoam-starter-card').filter({ hasText: 'Guided 1D reactor slab' });
        if (await guided.isVisible()) {
            await guided.click();
        }

        await runCommand(page, 'Open OpenFOAM Run Monitor');
        const monitor = page.locator('.openfoam-run-monitor-widget');
        await expect(monitor).toBeVisible({ timeout: 30_000 });
        await expect(monitor).toContainText(/No saved attempts|Open an OpenFOAM project|residual/i);

        await runCommand(page, 'Open OpenFOAM Results Outline');
        const outline = page.locator('.openfoam-results-outline-widget');
        await expect(outline).toBeVisible({ timeout: 30_000 });
        await expect(outline).toContainText(/Attempt|No saved|Open an OpenFOAM project/i);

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
        await expect(
            page
                .locator('.theia-notifications-overlay')
                .getByText(/Case written/)
                .first()
        ).toBeVisible({ timeout: 60_000 });
        const project = fs.readdirSync(output).find((name) => name.endsWith('.nuke-openfoam'));
        expect(project).toBeDefined();
        const runs = path.join(output, project!.replace(/\.nuke-openfoam$/, '.runs'));
        const runPanel = await openTab(page, 'Run');
        await runPanel.getByRole('button', { name: 'Run case', exact: true }).last().click();
        await expect(
            page
                .locator('.theia-notifications-overlay')
                .getByText(/GeN-Foam finished/)
                .first()
        ).toBeVisible({ timeout: 60_000 });
        const first = fs.readdirSync(runs)[0];
        const log = path.join(runs, first, 'case', 'log.GeN-Foam');
        const before = fs.readFileSync(log, 'utf8');
        await runPanel.getByRole('button', { name: 'Run case', exact: true }).last().click();
        await expect(
            page
                .locator('.theia-notifications-overlay')
                .getByText(/GeN-Foam finished/)
                .first()
        ).toBeVisible({ timeout: 60_000 });
        expect(fs.readdirSync(runs)).toHaveLength(2);
        expect(fs.readFileSync(log, 'utf8')).toBe(before);

        await page.reload();
        await waitForWorkbench(page);
        await openFileByQuickOpen(page, project!);
        await openTab(page, 'Results');
        await expect(section(page, 'Saved attempt')).toBeVisible();
        await section(page, 'Saved attempt').getByRole('combobox', { name: 'Saved attempt' }).click();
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
        await openResultsView(page, 'Fields');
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
        await openResultsView(page, 'Overview');
        await expect(section(page, 'Saved run results')).toContainText('Saved solver result');
        await openResultsView(page, 'Fields');
        await field.click();
        await page.getByRole('option').filter({ hasText: 'Coolant velocity (U, m/s)' }).click({ timeout: 10_000 });
        await open.click();
        const viewer = page.locator('[id^="nuke-visualizer.widget:"]');
        await expect(viewer).toContainText('PolyData', { timeout: 60_000 });
        await expect(viewer.locator('canvas').first()).toBeVisible();
        expect(fs.readdirSync(path.join(runs, first, 'fields')).some((file) => /-0\.05-U-[\da-f]+\.vtk$/.test(file))).toBe(true);
        await runCommand(page, 'Open OpenFOAM Studio');
        await fields.getByRole('button', { name: 'Open run in Visualizer', exact: true }).click();
        const playback = page.locator('.nuke-native-field-series');
        await expect(playback.locator('.nuke-view-badge-text')).toContainText('0.05 s · Coolant velocity (m/s) · Coolant (fluidRegion)', {
            timeout: 60_000
        });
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
        await expect(
            page
                .locator('.theia-notifications-overlay')
                .getByText(/Case written/)
                .first()
        ).toBeVisible({ timeout: 60_000 });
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
        await expect(section(page, 'Saved attempt').getByRole('button', { name: 'Open solver log' })).toBeVisible();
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
    test.setTimeout(480_000);
    const errors = collectErrors(page);
    fs.mkdirSync(CASES_DIRECTORY, { recursive: true });
    const root = fs.mkdtempSync(path.join(CASES_DIRECTORY, 'blank-'));
    const file = path.join(root, path.basename(root) + '.nuke-openfoam');
    try {
        await page.goto('/');
        await waitForWorkbench(page);
        await runCommand(page, 'Open OpenFOAM Studio');
        const dashboard = page.locator('.openfoam-widget.openfoam-dashboard');
        await dashboard.locator('.openfoam-landing').getByRole('button', { name: 'New project', exact: true }).click();
        const picker = dashboard.getByRole('dialog', { name: 'New OpenFOAM Project' });
        await expect(picker.getByRole('button', { name: /Blank project/ })).toHaveAttribute('aria-pressed', 'true');
        await picker.getByLabel('Project name', { exact: true }).fill(path.basename(root));
        await picker.getByRole('button', { name: 'Create Project' }).click();
        const setup = section(page, 'Custom case setup');
        await expect(setup.getByRole('combobox', { name: 'Custom solver' })).toContainText('Choose a solver');
        await expect(section(page, 'Build and check mesh').getByRole('button', { name: 'Build case' })).toBeDisabled();
        await saveOpenFOAMFixture(page, file, () => setup.getByRole('button', { name: 'Save draft' }).click());
        await expect(
            page
                .locator('.theia-notifications-overlay')
                .getByText(`Saved ${path.basename(file)}.`)
                .first()
        ).toBeVisible();
        expect(JSON.parse(fs.readFileSync(file, 'utf8')).state).not.toHaveProperty('templateId');
        await warmQuickOpen(page);
        await page.reload();
        await waitForWorkbench(page);
        await openFileByQuickOpen(page, path.basename(file));
        await expect(setup.getByRole('combobox', { name: 'Custom solver' })).toContainText('Choose a solver');
        if (process.env.NUKE_E2E_OPENFOAM_CUSTOM === '1') {
            await setup.getByRole('button', { name: 'Use channel defaults' }).click();
            await section(page, 'Mesh and patches').getByLabel('Patch name 1', { exact: true }).fill('feed');
            await section(page, 'Mesh and patches').getByLabel('Patch name 2', { exact: true }).fill('drain');
            const mesh = section(page, 'Build and check mesh');
            await expect(mesh).toContainText('Build mesh · Ready', { timeout: 60_000 });
            await expect(mesh.getByRole('button', { name: 'Check again for Build mesh' })).toBeVisible();
            await mesh.getByRole('button', { name: 'Build case', exact: true }).click();
            await expect(mesh).toContainText('Mesh checked', { timeout: 60_000 });
            const run = await openTab(page, 'Run');
            await expect(section(page, 'Run custom case')).toContainText('icoFoam available');
            await expect(section(page, 'Run custom case').getByRole('button', { name: 'Check again for Run locally' })).toBeVisible();
            await run.getByRole('button', { name: 'Run case', exact: true }).click();
            await expect(page.locator('.theia-notifications-overlay').getByText('OpenFOAM run finished.').first()).toBeVisible({
                timeout: 60_000
            });
            await openTab(page, 'Results');
            const outcomes = section(page, 'Run outcomes');
            await expect(outcomes).toContainText('Completion');
            await expect(outcomes.getByText('Passed').first()).toBeVisible({ timeout: 30_000 });
            await expect
                .poll(() => {
                    const runs = file.replace(/\.nuke-openfoam$/, '.runs');
                    return fs.existsSync(runs) && fs.readdirSync(runs).some((id) => fs.existsSync(path.join(runs, id, 'evidence.json')));
                })
                .toBe(true);

            await runCommand(page, 'Open OpenFOAM Run Monitor');
            const monitor = page.locator('.openfoam-run-monitor-widget');
            await expect(monitor).toBeVisible({ timeout: 30_000 });
            await expect(monitor.getByRole('heading', { name: 'Residuals', exact: true })).toBeVisible({ timeout: 30_000 });
            await expect(monitor).toContainText(/Ux|Uy|Courant/);

            await runCommand(page, 'Open OpenFOAM Results Outline');
            const outline = page.locator('.openfoam-results-outline-widget');
            await expect(outline).toBeVisible({ timeout: 30_000 });
            await expect(outline).toContainText(/Channel baseline|Saved attempt/i);

            const benchmark = section(page, 'Benchmark');
            await expect(benchmark).toContainText('Closed-form steady plane Poiseuille solution');
            await benchmark.getByRole('button', { name: 'Evaluate saved attempt' }).click();
            await expect(benchmark).toContainText(/Measured|Verdict|Unavailable|outside tolerance|geometry/i, { timeout: 60_000 });

            const report = section(page, 'Engineering report');
            await report.getByRole('button', { name: 'Export engineering report' }).click();
            await expect(report.getByRole('button', { name: 'Open HTML report' })).toBeVisible({ timeout: 60_000 });
            await expect
                .poll(() => {
                    const runs = file.replace(/\.nuke-openfoam$/, '.runs');
                    return (
                        fs.existsSync(runs) &&
                        fs.readdirSync(runs).some((id) => fs.existsSync(path.join(runs, id, 'engineering-report.html')))
                    );
                })
                .toBe(true);

            await openResultsView(page, 'Fields');
            const fields = section(page, 'Saved run fields');
            await expect(fields.getByRole('combobox', { name: 'Field time' })).toContainText('0.2 s');
            await expect(fields.getByRole('combobox', { name: 'Field', exact: true })).toContainText('U (m/s)');
            const attempt = section(page, 'Saved attempt');
            await attempt.getByRole('button', { name: 'Rename', exact: true }).click();
            await page.getByPlaceholder('e.g. Heated channel, baseline').fill('Channel baseline');
            await page.getByRole('button', { name: 'OK', exact: true }).click();
            await expect(attempt.getByRole('combobox', { name: 'Saved attempt' })).toContainText('Channel baseline');
            await attempt.getByRole('button', { name: 'Pin as reference', exact: true }).click();
            await expect(attempt).toContainText('This attempt is the project reference.');
            await openResultsView(page, 'Overview');
            const notes = section(page, 'Attempt notes');
            await notes.locator('summary').click();
            await notes.getByLabel('Attempt notes').fill('Baseline icoFoam channel.');
            await notes.getByRole('button', { name: 'Save notes', exact: true }).click();
            await expect(page.locator('.theia-notifications-overlay').getByText('Attempt notes saved.').first()).toBeVisible();
            const history = section(page, 'Patch time series');
            await history.getByRole('button', { name: 'Sample written times' }).click();
            await expect(history.getByText(/Outlet volumetric flow/).first()).toBeVisible();
            await expect(history.getByRole('button', { name: 'Open CSV' })).toBeVisible();
            await openResultsView(page, 'Fields');
            await fields.getByRole('button', { name: 'Open in viewer', exact: true }).click();
            const viewer = page.locator('[id^="nuke-visualizer.widget:"][id*="/fields/"]');
            await expect(viewer.locator('canvas').first()).toBeVisible({ timeout: 60_000 });
            await runCommand(page, 'Open OpenFOAM Studio');
            await openResultsView(page, 'Sampling');

            const sampling = section(page, 'Point probes, lines, and cut planes');
            const choose = async (name: string, option: string | RegExp) => {
                await sampling.getByRole('combobox', { name, exact: true }).click();
                await page.getByRole('option', { name: option }).click();
            };
            await sampling.getByLabel('Sample name').fill('Channel center');
            await choose('Sample region', 'Default region');
            await choose('Sample field', 'U (m/s)');
            await sampling.getByLabel('Point X').fill('0.51');
            await sampling.getByLabel('Point Y').fill('0.04');
            await sampling.getByLabel('Point Z').fill('0.04');
            await sampling.getByRole('button', { name: 'Save sample', exact: true }).click();
            await expect(sampling).toContainText('Sample saved in this project.');
            expect(JSON.parse(fs.readFileSync(file, 'utf8')).state.sampling[0].label).toBe('Channel center');
            await sampling.getByRole('button', { name: 'Sample point history' }).click();
            await expect(sampling).toContainText('2 of 2 writes sampled.');
            await expect(sampling.getByRole('button', { name: 'Open point CSV' })).toBeVisible();
            await sampling.getByRole('button', { name: 'Preview point in Visualizer' }).click();
            await expect(page.locator('[id^="nuke-visualizer.widget:"][id*="/samples/sample-"] canvas').first()).toBeVisible();
            await runCommand(page, 'Open OpenFOAM Studio');
            await choose('Saved sample', 'New sample');
            await choose('Sample region', 'Default region');
            await choose('Sample field', 'U (m/s)');
            await sampling.getByRole('button', { name: 'Pick point on mesh', exact: true }).click();
            const placementViewer = page.locator('.nuke-native-field-series').filter({ hasText: 'Click the mesh to place a point' });
            await expect(placementViewer).toBeVisible({ timeout: 60_000 });
            const placementCanvas = placementViewer.locator('canvas').first();
            await expect(placementCanvas).toBeVisible({ timeout: 60_000 });
            await expect(placementViewer.locator('.nuke-view-badge-text')).toContainText('U (m/s)', { timeout: 60_000 });
            const bounds = await placementCanvas.boundingBox();
            expect(bounds).not.toBeNull();
            for (const [fx, fy] of [
                [0.55, 0.7],
                [0.5, 0.75],
                [0.6, 0.65],
                [0.45, 0.8],
                [0.65, 0.75]
            ]) {
                await page.mouse.click(bounds!.x + bounds!.width * fx, bounds!.y + bounds!.height * fy);
                if ((await sampling.textContent())?.includes('Placement received from Visualizer')) {
                    break;
                }
            }
            await expect(sampling).toContainText('Placement received from Visualizer', { timeout: 15_000 });
            await runCommand(page, 'Open OpenFOAM Studio');
            await sampling.getByLabel('Sample name').fill('Picked center');
            await sampling.getByRole('button', { name: 'Save sample', exact: true }).click();
            await expect(sampling).toContainText('Sample saved in this project.');

            await page.reload();
            await waitForWorkbench(page);
            await openFileByQuickOpen(page, path.basename(file));
            await openTab(page, 'Results');
            await openResultsView(page, 'Fields');
            await expect(fields.getByRole('combobox', { name: 'Field time' })).toContainText('0.2 s');
            await expect(attempt.getByRole('combobox', { name: 'Saved attempt' })).toContainText('Channel baseline');
            await expect(attempt).toContainText('This attempt is the project reference.');
            await openResultsView(page, 'Overview');
            const reopenedNotes = section(page, 'Attempt notes');
            await reopenedNotes.locator('summary').click();
            await expect(reopenedNotes.getByLabel('Attempt notes')).toHaveValue('Baseline icoFoam channel.');
            await openResultsView(page, 'Sampling');
            await expect(sampling.getByRole('combobox', { name: 'Saved sample' })).toContainText('Channel center');

            await (await openTab(page, 'Run')).getByRole('button', { name: 'Run case', exact: true }).click();
            await expect(page.locator('.theia-notifications-overlay').getByText('OpenFOAM run finished.').first()).toBeVisible({
                timeout: 60_000
            });
            await openTab(page, 'Results');
            await openResultsView(page, 'Sampling');
            await choose('Compare point with', /·/);
            await sampling.getByRole('button', { name: 'Sample point history' }).click();
            await expect(sampling).toContainText('2 exact written times with values in both attempts.');
            await expect(sampling.getByRole('button', { name: 'Open reference CSV' })).toBeVisible();

            await choose('Sample type', 'Cut plane');
            await sampling.getByLabel('Sample name').fill('Mid-channel slice');
            await sampling.getByRole('button', { name: 'Export plane CSV' }).click();
            await expect(sampling.getByRole('button', { name: 'Open plane CSV' })).toBeVisible();
            await expect(sampling.getByRole('region', { name: 'Cut-plane measurements' })).toContainText('Area');
            await expect(sampling.getByRole('region', { name: 'Cut-plane measurements' })).toContainText('Volumetric flow');
            const planeHistory = sampling.getByRole('region', { name: 'Plane measurement history' });
            await planeHistory.getByRole('button', { name: 'Measure plane history' }).click();
            await expect(planeHistory).toContainText('2 of 2 writes measured.');
            await expect(planeHistory.getByRole('button', { name: 'Open history CSV' })).toBeVisible();
            await sampling.getByRole('button', { name: 'Open plane in Visualizer' }).click();
            const plane = page.locator('[id^="native-field-series-widget:plane:"]');
            await expect(plane).toContainText('0.2 s', { timeout: 60_000 });

            await runCommand(page, 'Open OpenFOAM Studio');
            await choose('Sample type', 'Line profile');
            await sampling.getByLabel('Sample name').fill('Channel centreline');
            await sampling.getByLabel('Start X').fill('0.1');
            await sampling.getByLabel('Start Y').fill('0.04');
            await sampling.getByLabel('Start Z').fill('0.04');
            await sampling.getByLabel('End X').fill('0.9');
            await sampling.getByLabel('End Y').fill('0.04');
            await sampling.getByLabel('End Z').fill('0.04');
            await sampling.getByRole('button', { name: 'Sample line profile' }).click();
            await expect(sampling).toContainText('stations sampled');
            await expect(sampling.getByRole('button', { name: 'Open line CSV' })).toBeVisible();

            const patchMeasurement = section(page, 'Named patch measurement');
            const patchSelector = patchMeasurement.getByRole('combobox', { name: 'Measurement patch' });
            await expect(patchSelector).toBeVisible();
            await patchMeasurement.getByRole('button', { name: 'Measure patch', exact: true }).click();
            const patchResult = patchMeasurement.getByRole('region', { name: 'Named patch measurement result' });
            await expect(patchResult).toContainText('Area');
            const originalPatch = await patchSelector.textContent();
            await patchSelector.press('Enter');
            await patchSelector.press('ArrowDown');
            await patchSelector.press('Enter');
            await expect(patchSelector).not.toHaveText(originalPatch ?? '');
            await expect(patchResult).toHaveCount(0);
            const patchHistory = patchMeasurement.getByRole('region', { name: 'Patch measurement history' });
            await patchHistory.getByRole('button', { name: 'Measure patch history' }).click();
            await expect(patchHistory).toContainText('2 of 2 writes measured.');
            await expect(patchHistory.getByRole('button', { name: 'Open history CSV' })).toBeVisible();

            await choose('Sample type', 'Cut plane');
            await sampling.getByLabel('Sample name').fill('Picked slice');
            await sampling.getByRole('button', { name: 'Pick plane on mesh', exact: true }).click();
            const planePlacementViewer = page.locator('.nuke-native-field-series').filter({ hasText: 'Click the mesh to place a plane' });
            await expect(planePlacementViewer).toBeVisible({ timeout: 60_000 });
            const planePlacementCanvas = planePlacementViewer.locator('canvas').first();
            await expect(planePlacementCanvas).toBeVisible({ timeout: 60_000 });
            await expect(planePlacementViewer.locator('.nuke-view-badge-text')).toContainText('U (m/s)', {
                timeout: 60_000
            });
            const planeBounds = await planePlacementCanvas.boundingBox();
            expect(planeBounds).not.toBeNull();
            for (const [fx, fy] of [
                [0.55, 0.7],
                [0.5, 0.6],
                [0.6, 0.6],
                [0.45, 0.75],
                [0.65, 0.75],
                [0.5, 0.8],
                [0.6, 0.8]
            ]) {
                await page.mouse.click(planeBounds!.x + planeBounds!.width * fx, planeBounds!.y + planeBounds!.height * fy);
                if ((await sampling.textContent())?.includes('Placement received from Visualizer')) {
                    break;
                }
            }
            await expect(sampling).toContainText('Placement received from Visualizer', { timeout: 15_000 });
            const originValue = async () =>
                (await Promise.all(['Origin X', 'Origin Y', 'Origin Z'].map((label) => sampling.getByLabel(label).inputValue()))).join(',');
            const beforeOffset = await originValue();
            const offset = planePlacementViewer.getByRole('slider', {
                name: 'Offset along the picked plane normal in metres'
            });
            await offset.focus();
            for (let index = 0; index < 5; index++) {
                await offset.press('ArrowRight');
            }
            await expect(
                page
                    .locator('.theia-notifications-overlay')
                    .getByText(/Placement updated/)
                    .first()
            ).toBeVisible();
            await expect.poll(originValue).not.toBe(beforeOffset);
            await runCommand(page, 'Open OpenFOAM Studio');
            await sampling.getByRole('button', { name: 'Discard placement', exact: true }).click();

            await runCommand(page, 'Open OpenFOAM Studio');
            await openTab(page, 'Results');
            await openResultsView(page, 'Fields');
            await fields.getByRole('button', { name: 'Compare with saved attempt' }).click();
            const otherAttempt = page.locator('.quick-input-widget input');
            await expect(otherAttempt).toBeVisible();
            await otherAttempt.press('Enter');
            const comparison = page.locator('.nuke-native-field-series');
            const left = comparison.filter({
                has: page.locator('.nuke-viewer-comparison-badge').getByText('A', { exact: true })
            });
            const right = comparison.filter({
                has: page.locator('.nuke-viewer-comparison-badge').getByText('B', { exact: true })
            });
            const difference = left.getByRole('button', { name: 'Show field difference (current minus reference)' });
            await expect(left).toContainText('Select the same explicit vector component');
            await expect(difference).toBeDisabled();
            for (const pane of [left, right]) {
                const component = pane.getByRole('combobox', { name: 'Comparison vector component' });
                await component.click({ timeout: 15_000 });
                await page
                    .getByRole('option')
                    .filter({ has: page.getByText('X', { exact: true }) })
                    .click({ timeout: 15_000 });
                await expect(component).toContainText('X');
            }
            await expect(left).toContainText('Exported mesh and cell order match.');
            await difference.click();
            await expect(left.locator('.nuke-view-badge-text')).toContainText('Difference · Current − Reference');
            await expect(left.locator('.nuke-view-badge-text')).toContainText('U X (m/s)');
            await expect(right.locator('.nuke-view-badge-text')).not.toContainText('Difference');
            await left.getByRole('button', { name: 'Hide field difference' }).click();
            await expect(left.locator('.nuke-view-badge-text')).toContainText('0.2 s · U (m/s)');
        }
        expect(severeErrors(errors)).toEqual([]);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('runs the benchmark channel preset and evaluates the analytic reference', async ({ page }) => {
    test.skip(process.env.NUKE_E2E_OPENFOAM_CUSTOM !== '1', 'requires the configured OpenFOAM toolchain');
    test.setTimeout(300_000);
    const errors = collectErrors(page);
    fs.mkdirSync(CASES_DIRECTORY, { recursive: true });
    const root = fs.mkdtempSync(path.join(CASES_DIRECTORY, 'benchmark-'));
    const name = path.basename(root);
    const file = path.join(root, name + '.nuke-openfoam');
    try {
        await page.goto('/');
        await waitForWorkbench(page);
        await runCommand(page, 'Open OpenFOAM Studio');
        const dashboard = page.locator('.openfoam-widget.openfoam-dashboard');
        await dashboard.locator('.openfoam-landing').getByRole('button', { name: 'New project', exact: true }).click();
        const picker = dashboard.getByRole('dialog', { name: 'New OpenFOAM Project' });
        await picker.getByLabel('Project name', { exact: true }).fill(name);
        await picker.getByRole('button', { name: 'Create Project' }).click();
        const setup = section(page, 'Custom case setup');
        await setup.getByRole('button', { name: 'Use benchmark channel' }).click();
        await expect(setup.getByRole('combobox', { name: 'Custom solver' })).toContainText('Laminar incompressible flow (icoFoam)');
        const meshSetup = section(page, 'Mesh and patches');
        await expect(meshSetup.getByLabel('Block dimensions (m) X')).toHaveValue('0.1');
        await expect(meshSetup.getByLabel('Block dimensions (m) Y')).toHaveValue('0.002');
        await expect(meshSetup.getByLabel('Block dimensions (m) Z')).toHaveValue('0.02');
        await expect(meshSetup.getByLabel('Block cell counts X')).toHaveValue('20');
        await expect(meshSetup.getByLabel('Block cell counts Y')).toHaveValue('20');
        await expect(meshSetup.getByLabel('Block cell counts Z')).toHaveValue('4');
        await expect(meshSetup.getByLabel('Patch name 1', { exact: true })).toHaveValue('inlet');
        await expect(meshSetup.getByLabel('Patch name 2', { exact: true })).toHaveValue('outlet');
        await expect(meshSetup.getByLabel('Patch name 3', { exact: true })).toHaveValue('wall');
        const fluid = section(page, 'Fluid, initial values, and time');
        await expect(fluid.getByLabel('Kinematic viscosity (m²/s)')).toHaveValue('0.000001');
        await expect(fluid.getByLabel('Inlet velocity (m/s) X')).toHaveValue('0.001');
        await expect(fluid.getByLabel('End time (s)')).toHaveValue('24');
        await expect(fluid.getByLabel('Time step (s)')).toHaveValue('0.005');
        await expect(fluid.getByLabel('Write interval (s)')).toHaveValue('12');
        await saveOpenFOAMFixture(page, file, () => setup.getByRole('button', { name: 'Save draft' }).click());
        const saved = JSON.parse(fs.readFileSync(file, 'utf8')).state;
        expect(saved).toMatchObject({
            solver: 'icoFoam',
            mesh: { kind: 'block', size: [0.1, 0.002, 0.02], cells: [20, 20, 4] },
            viscosity: 1e-6,
            inletVelocity: [0.001, 0, 0],
            endTime: 24,
            deltaT: 0.005,
            writeInterval: 12
        });
        expect(saved).not.toHaveProperty('thermal');
        expect(saved).not.toHaveProperty('heating');
        expect(saved).not.toHaveProperty('solidLayer');

        const mesh = section(page, 'Build and check mesh');
        await expect(mesh).toContainText('Build mesh · Ready', { timeout: 60_000 });
        await mesh.getByRole('button', { name: 'Build case', exact: true }).click();
        await expect(mesh).toContainText('Mesh checked', { timeout: 60_000 });
        const run = await openTab(page, 'Run');
        await expect(section(page, 'Run custom case')).toContainText('icoFoam available');
        await run.getByRole('button', { name: 'Run case', exact: true }).click();
        await expect(page.locator('.theia-notifications-overlay').getByText('OpenFOAM run finished.').first()).toBeVisible({
            timeout: 120_000
        });

        await openTab(page, 'Results');
        const outcomes = section(page, 'Run outcomes');
        await expect(outcomes).toContainText('Completion');
        const benchmark = section(page, 'Benchmark');
        await expect(benchmark).toContainText('Closed-form steady plane Poiseuille solution');
        await benchmark.getByRole('button', { name: 'Evaluate saved attempt' }).click();
        await expect(benchmark.getByText('Passed', { exact: true })).toBeVisible({ timeout: 60_000 });
        await expect(benchmark).toContainText('11 comparison rows');
        await expect(benchmark).toContainText('write 24 (24 s)');
        await expect(benchmark.getByText('Outside', { exact: true })).toHaveCount(0);
        await expect(benchmark).toContainText('4.0005e-8');
        await expect(benchmark).toContainText('0.00302823');
        await expect(benchmark).toContainText('Axial velocity at 0 m from the wall');
        await expect(benchmark).toContainText('1.4500e-4');
        await expect(benchmark).toContainText('1.5289e-4');
        await expect(benchmark).toContainText('0.001495');
        await expect(benchmark).toContainText('0.00152771');
        await expect(benchmark.locator('tbody tr')).toHaveCount(11);
        await benchmark.locator('summary', { hasText: 'Checks and evidence' }).click();
        await expect(benchmark).toContainText('Write 24 (24 s).');
        await expect(benchmark).toContainText('inside 12–24 s');
        await expect(benchmark).toContainText('9 positions are within tolerance.');
        await expect(benchmark).toContainText(/Measured 4\.0005e-8 m³\/s; reference 4\.0000e-8 m³\/s\./);
        await expect(benchmark).toContainText(/Measured 0\.00302823 m\/s²; reference 0\.003 m\/s²\./);
        // Past measurements stay tied to the frozen build and run, even while editing the next run.
        await openTab(page, 'Case');
        await fluid.getByLabel('MPI processes').fill('2');
        await fluid.getByLabel('Kinematic viscosity (m²/s)').fill('0.000002');
        await openTab(page, 'Results');
        await benchmark.getByRole('button', { name: 'Evaluate saved attempt' }).click();
        await expect(benchmark.getByText('Passed', { exact: true })).toBeVisible({ timeout: 60_000 });
        const report = section(page, 'Engineering report');
        await report.getByRole('button', { name: 'Export engineering report' }).click();
        await expect(report.getByRole('button', { name: 'Open HTML report' })).toBeVisible({ timeout: 60_000 });
        const runs = file.replace(/\.nuke-openfoam$/, '.runs');
        const reportDirectory = fs
            .readdirSync(runs)
            .map((id) => path.join(runs, id))
            .find((directory) => fs.existsSync(path.join(directory, 'engineering-report.json')));
        expect(reportDirectory).toBeDefined();
        const evidence = JSON.parse(fs.readFileSync(path.join(reportDirectory!, 'engineering-report.json'), 'utf8'));
        expect(evidence.runtime).toMatchObject({ processes: 1 });
        expect(evidence.mesh).toMatchObject({ cells: 1600 });
        expect(evidence.benchmark).toMatchObject({ verdict: 'passed', write: { id: '24' } });
        expect(evidence.chart).toMatchObject({ title: 'Saved initial residuals' });

        await runCommand(page, 'Open OpenFOAM Results Outline');
        const outline = page.locator('.openfoam-results-outline-widget');
        await outline.getByRole('searchbox', { name: 'Filter Results outline' }).fill('inlet');
        await outline.getByRole('button', { name: 'Isolate patch inlet' }).click();
        await expect(page.getByRole('combobox', { name: 'Pick boundary' })).toContainText('inlet', { timeout: 45_000 });
        await expect(outline).toContainText('Opened isolated patch default/inlet · 24');
        expect(severeErrors(errors), `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('adds, saves, and reopens derived Visualizer views at an exact write', async ({ page }) => {
    test.skip(process.env.NUKE_E2E_OPENFOAM_HEATED !== '1', 'requires buoyantPimpleFoam and PyVista');
    test.setTimeout(420_000);
    const errors = collectErrors(page);
    fs.mkdirSync(CASES_DIRECTORY, { recursive: true });
    const root = fs.mkdtempSync(path.join(CASES_DIRECTORY, 'derived-'));
    const name = path.basename(root);
    const file = path.join(root, name + '.nuke-openfoam');
    try {
        await page.goto('/');
        await waitForWorkbench(page);
        await runCommand(page, 'Open OpenFOAM Studio');
        const dashboard = page.locator('.openfoam-widget.openfoam-dashboard');
        await dashboard.locator('.openfoam-landing').getByRole('button', { name: 'New project', exact: true }).click();
        const picker = dashboard.getByRole('dialog', { name: 'New OpenFOAM Project' });
        await picker.getByLabel('Project name', { exact: true }).fill(name);
        await picker.getByRole('button', { name: 'Create Project' }).click();
        const setup = section(page, 'Custom case setup');
        await setup.getByRole('button', { name: 'Use heated channel defaults' }).click();
        await saveOpenFOAMFixture(page, file, () => setup.getByRole('button', { name: 'Save draft' }).click());
        const mesh = section(page, 'Build and check mesh');
        await expect(mesh).toContainText('Build mesh · Ready', { timeout: 60_000 });
        await mesh.getByRole('button', { name: 'Build case', exact: true }).click();
        await expect(mesh).toContainText('Mesh checked', { timeout: 120_000 });
        const run = await openTab(page, 'Run');
        await run.getByRole('button', { name: 'Run case', exact: true }).click();
        await expect(page.locator('.theia-notifications-overlay').getByText('OpenFOAM run finished.').first()).toBeVisible({
            timeout: 120_000
        });

        await openTab(page, 'Results');
        await openResultsView(page, 'Fields');
        const fields = section(page, 'Saved run fields');
        await expect(fields.getByRole('combobox', { name: 'Field time' })).toContainText('0.2 s');
        await fields.getByRole('button', { name: 'Open run in Visualizer' }).click();
        const panel = page.locator('.openfoam-derived-panel');
        await expect(panel).toBeVisible({ timeout: 60_000 });

        await panel.getByRole('button', { name: 'Add temperature isosurface' }).click();
        const isosurface = panel.locator('.openfoam-derived-form');
        await isosurface.getByLabel('View name').fill('Hot isosurface');
        await expect(isosurface.getByRole('button', { name: 'Add isosurface' })).toBeEnabled();
        await isosurface.getByRole('button', { name: 'Add isosurface' }).click();
        await expect(panel).toContainText(/Isosurface at .* K · \d+ triangles/, { timeout: 60_000 });
        await expect(panel).toContainText('Hot isosurface is shown.');

        await panel.getByRole('button', { name: 'Add velocity streamlines' }).click();
        const streamlines = panel.locator('.openfoam-derived-form');
        await streamlines.getByLabel('Seed count').fill('8');
        await streamlines.getByRole('button', { name: 'Add streamlines' }).click();
        await expect(panel.locator('.openfoam-derived-legend')).toContainText('Speed', { timeout: 60_000 });
        await expect(panel).toContainText(/Streamlines · \d+\/\d+ completed from inlet/, { timeout: 60_000 });

        await runCommand(page, 'Open OpenFOAM Results Outline');
        const outline = page.locator('.openfoam-results-outline-widget');
        await expect(outline).toContainText('Saved derived views', { timeout: 30_000 });
        await outline.getByRole('searchbox', { name: 'Filter Results outline' }).fill('Hot isosurface');
        await outline.getByRole('button', { name: 'Open derived view' }).first().click();
        await expect(panel).toContainText('Restored Hot isosurface', { timeout: 60_000 });
        await expect(panel).toContainText('Hot isosurface is shown.');
        expect(severeErrors(errors), `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('runs the thermal conduction fixture and evaluates its analytic profile and heat budget', async ({ page }) => {
    test.skip(process.env.NUKE_E2E_OPENFOAM_THERMAL !== '1', 'requires chtMultiRegionFoam and PyVista');
    test.setTimeout(300_000);
    const errors = collectErrors(page);
    fs.mkdirSync(CASES_DIRECTORY, { recursive: true });
    const root = fs.mkdtempSync(path.join(CASES_DIRECTORY, 'thermal-'));
    const name = path.basename(root);
    const file = path.join(root, name + '.nuke-openfoam');
    try {
        await page.goto('/');
        await waitForWorkbench(page);
        await runCommand(page, 'Open OpenFOAM Studio');
        const dashboard = page.locator('.openfoam-widget.openfoam-dashboard');
        await dashboard.locator('.openfoam-landing').getByRole('button', { name: 'New project', exact: true }).click();
        const picker = dashboard.getByRole('dialog', { name: 'New OpenFOAM Project' });
        await picker.getByLabel('Project name', { exact: true }).fill(name);
        await picker.getByRole('button', { name: 'Create Project' }).click();
        const verification = section(page, 'Independent verification');
        await verification.getByRole('button', { name: 'Use thermal conduction benchmark' }).click();
        const setup = section(page, 'Custom case setup');
        await expect(setup.getByRole('combobox', { name: 'Custom solver' })).toContainText('chtMultiRegionFoam');
        await saveOpenFOAMFixture(page, file, () => setup.getByRole('button', { name: 'Save draft' }).click());
        const mesh = section(page, 'Build and check mesh');
        await expect(mesh).toContainText('Build mesh · Ready', { timeout: 60_000 });
        await mesh.getByRole('button', { name: 'Build case', exact: true }).click();
        await expect(mesh).toContainText('Fluid and solid meshes checked', { timeout: 120_000 });
        const run = await openTab(page, 'Run');
        await expect(section(page, 'Run custom case')).toContainText('chtMultiRegionFoam available');
        await run.getByRole('button', { name: 'Run case', exact: true }).click();
        await expect(page.locator('.theia-notifications-overlay').getByText('OpenFOAM run finished.').first()).toBeVisible({
            timeout: 120_000
        });

        await openTab(page, 'Results');
        await openResultsView(page, 'Overview');
        const thermal = section(page, 'Thermal benchmark');
        await expect(thermal).toContainText('two-layer conduction');
        await thermal.getByRole('button', { name: 'Evaluate thermal benchmark' }).click();
        await expect(thermal).toContainText('Passed', { timeout: 90_000 });
        await expect(thermal).toContainText('388.889', { timeout: 30_000 });
        const budget = section(page, 'Heat budget');
        await expect(budget).toContainText('Balanced', { timeout: 30_000 });
        await expect(budget).toContainText('22.222');
        await budget.getByRole('combobox', { name: 'Heat budget evaluation' }).click();
        await page.getByRole('option', { name: 'Instantaneous read' }).click();
        await budget.getByRole('combobox', { name: 'Heat budget write', exact: true }).click();
        await page.getByRole('option', { name: '400 (400 s)' }).click();
        await expect(budget).not.toContainText('Balanced');
        await budget.getByRole('button', { name: 'Evaluate heat budget' }).click();
        await expect(budget).toContainText('Instantaneous read at write 400', { timeout: 60_000 });
        await expect(budget).toContainText('Balanced');

        const energy = section(page, 'Integrated energy budget');
        await expect(energy).toBeVisible();
        await energy.getByRole('button', { name: 'Evaluate integrated budget' }).click();
        await expect(energy).toContainText(/Complete and balanced|Incomplete coverage|Outside tolerance/, { timeout: 90_000 });
        // Changing the cadence invalidates the retained result; the next evaluation is explicit.
        await energy.getByLabel('Maximum integration step in seconds').fill('1');
        await expect(energy.locator('.openfoam-thermal-evaluation')).toHaveCount(0);
        await energy.getByRole('button', { name: 'Evaluate integrated budget' }).click();
        await expect(energy).toContainText(/Complete and balanced|Incomplete coverage|Outside tolerance/, { timeout: 90_000 });
        await energy.locator('tbody tr').first().getByRole('button', { name: 'Select', exact: true }).click();
        await expect(energy.locator('[data-openfoam-engineering-evidence="thermal"]')).toContainText('Explain with AI');
        await expect(energy.getByRole('button', { name: 'Open evidence', exact: true })).toBeVisible();
        expect(severeErrors(errors), `console/page errors:\n${errors.join('\n')}`).toEqual([]);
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
        await dashboard.locator('.openfoam-landing').getByRole('button', { name: 'New project', exact: true }).click();
        const picker = dashboard.getByRole('dialog', { name: 'New OpenFOAM Project' });
        await picker.getByLabel('Project name', { exact: true }).fill(name);
        await picker.getByRole('button', { name: 'Create Project' }).click();
        const setup = section(page, 'Custom case setup');
        await setup.getByText('1 to review', { exact: true }).click();
        await setup.getByRole('button', { name: 'Choose a supported flow solver.' }).click();
        await expect(setup.getByRole('combobox', { name: 'Custom solver' })).toBeFocused();
        await setup.getByRole('button', { name: 'Use heated channel defaults' }).click();
        await saveOpenFOAMFixture(page, file, () => setup.getByRole('button', { name: 'Save draft' }).click());
        const mesh = section(page, 'Build and check mesh');
        let bashrc = process.env.NUKE_E2E_OPENFOAM_BASHRC;
        const reattach = process.env.NUKE_E2E_OPENFOAM_REATTACH === '1';
        const entered = path.resolve(root, 'solver-entered');
        const release = path.resolve(root, 'release-solver');
        if (reattach) {
            if (!bashrc) {
                throw new Error('Set NUKE_E2E_OPENFOAM_BASHRC for the reload test.');
            }
            const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
            const wrapper = path.resolve(root, 'buoyantPimpleFoam');
            fs.writeFileSync(
                wrapper,
                [
                    '#!/bin/bash',
                    'set -eu',
                    `touch ${quote(entered)}`,
                    `for ((n = 0; n < 300; n++)); do [[ -f ${quote(release)} ]] && exec "$NUKE_UI_REAL_SOLVER" "$@"; sleep 0.2; done`,
                    'exit 1'
                ].join('\n'),
                { mode: 0o700 }
            );
            const shim = path.resolve(root, 'openfoam-test.bashrc');
            fs.writeFileSync(
                shim,
                [
                    `source ${quote(bashrc)}`,
                    'export NUKE_UI_REAL_SOLVER="$(command -v buoyantPimpleFoam)"',
                    `export PATH=${quote(path.resolve(root))}:"$PATH"`
                ].join('\n')
            );
            bashrc = shim;
        }
        if (bashrc) {
            await mesh.getByRole('button', { name: 'Project runtime' }).click();
            await page.locator('.quick-input-widget .monaco-list-row', { hasText: 'OpenFOAM bashrc' }).click();
            await page.getByPlaceholder('Absolute path to etc/bashrc, or blank for workspace default').fill(bashrc);
            await page.getByRole('button', { name: 'OK', exact: true }).click();
        }
        await expect(mesh).toContainText('Build mesh · Ready', { timeout: 60_000 });
        await expect(mesh).not.toContainText('buoyantPimpleFoam available');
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
        await expect(section(page, 'Run custom case')).toContainText('buoyantPimpleFoam available');
        await runTab.getByRole('button', { name: 'Run case', exact: true }).click();
        if (reattach) {
            await expect.poll(() => fs.existsSync(entered), { timeout: 45_000 }).toBe(true);
            await page.reload();
            await waitForWorkbench(page);
            await openFileByQuickOpen(page, name + '.nuke-openfoam');
            await openTab(page, 'Run');
            await expect(
                page.locator('.theia-notifications-overlay').getByText('Reconnected to the running OpenFOAM solver.').first()
            ).toBeVisible();
            fs.writeFileSync(release, '');
        }
        await expect(page.locator('.theia-notifications-overlay').getByText('OpenFOAM run finished.').first()).toBeVisible({
            timeout: 60_000
        });
        await openTab(page, 'Results');
        await openResultsView(page, 'Fields');
        const fields = section(page, 'Saved run fields');
        await expect(fields.getByRole('combobox', { name: 'Field time' })).toContainText('0.2 s');
        await openResultsView(page, 'Overview');
        const outcomes = section(page, 'Run outcomes');
        const conservation = outcomes.locator('[data-assessment="conservation"]');
        await expect(conservation).toContainText(/Passed|Failed/, { timeout: 60_000 });
        await expect(conservation).toContainText('sampleCase');
        await expect(conservation).not.toContainText('Unavailable');
        await expect(conservation).not.toContainText('Not recorded');
        const history = section(page, 'Patch time series');
        await history.getByRole('button', { name: 'Sample written times' }).click();
        await expect(history.getByRole('figure', { name: /^Sensible heat balance residual \(W\)/ })).toBeVisible();
        await expect(history.getByRole('figure', { name: /^Net outward mass flow \(kg\/s\)/ })).toBeVisible();
        await openResultsView(page, 'Fields');
        await fields.getByRole('button', { name: 'Find latest complete checkpoint' }).click();
        await fields.getByRole('button', { name: 'Review continuation from 0.2 s' }).click();
        await page.getByPlaceholder('New end time (s)').fill('0.3');
        await page.getByRole('button', { name: 'Review continuation', exact: true }).click();
        await expect(page.locator('.dialogTitle')).toContainText('Review OpenFOAM continuation');
        await page.getByRole('button', { name: 'Run continuation', exact: true }).click();
        await expect(page.locator('.theia-notifications-overlay').getByText('OpenFOAM run finished.').first()).toBeVisible({
            timeout: 60_000
        });
        await openTab(page, 'Results');
        await openResultsView(page, 'Fields');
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
        const planRoot = path.join(attemptsRoot, '.sweeps');
        const [sweepId] = fs.readdirSync(planRoot);
        await openTab(page, 'Case');
        await section(page, 'Fluid, initial values, and time').getByLabel('Time step (s)').fill('0.025');
        await openTab(page, 'Sweeps');
        const verification = section(page, 'Verification study');
        await verification.getByRole('textbox', { name: 'Verification written time' }).fill('0.2');
        await verification.getByRole('button', { name: 'Save verification' }).click();
        const convergence = section(page, 'Mesh convergence (GCI)');
        await convergence.getByRole('button', { name: 'Analyze mesh convergence' }).click();
        await expect(convergence.getByRole('columnheader', { name: 'Realized cells' })).toBeVisible({ timeout: 60_000 });
        await verification.getByRole('button', { name: 'Export sweep engineering report' }).click();
        await expect(verification.getByRole('button', { name: 'Open sweep HTML' })).toBeVisible({ timeout: 60_000 });
        const engineering = JSON.parse(fs.readFileSync(path.join(planRoot, sweepId, 'engineering-report.json'), 'utf8'));
        expect(
            engineering.meshConvergence.levels.map(({ cells }: { cells: number }) => cells).sort((x: number, y: number) => x - y)
        ).toEqual([160, 1280, 4320]);
        expect(engineering.chart.title).toContain('grid size');
        await sweeps.getByRole('button', { name: 'Export JSON' }).click();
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

test('picks named Gmsh boundaries and reviews a changed mesh', async ({ page }) => {
    test.skip(process.env.NUKE_E2E_OPENFOAM_CUSTOM !== '1', 'requires real Gmsh conversion and PyVista');
    test.setTimeout(300_000);
    const errors = collectErrors(page);
    fs.mkdirSync(CASES_DIRECTORY, { recursive: true });
    const root = fs.mkdtempSync(path.join(CASES_DIRECTORY, 'named-boundary-'));
    const name = path.basename(root);
    const file = path.join(root, name + '.nuke-openfoam');
    const meshFile = path.join(root, 'channel.msh');
    fs.copyFileSync(path.resolve('tests/ui/fixtures/openfoam-boundary-channel.msh'), meshFile);
    const choose = async (control: ReturnType<Page['locator']>, label: string) => {
        await control.click();
        await page
            .getByRole('option')
            .filter({ has: page.getByText(label, { exact: true }) })
            .click({ timeout: 15_000 });
    };
    try {
        await page.setViewportSize({ width: 1500, height: 1000 });
        await page.goto('/');
        await waitForWorkbench(page);
        await runCommand(page, 'Open OpenFOAM Studio');
        const dashboard = page.locator('.openfoam-widget.openfoam-dashboard');
        await dashboard.locator('.openfoam-landing').getByRole('button', { name: 'New project', exact: true }).click();
        const picker = dashboard.getByRole('dialog', { name: 'New OpenFOAM Project' });
        await picker.getByLabel('Project name', { exact: true }).fill(name);
        await picker.getByRole('button', { name: 'Create Project' }).click();
        const setup = section(page, 'Custom case setup');
        await setup.getByRole('button', { name: 'Use channel defaults' }).click();
        const patches = section(page, 'Mesh and patches');
        await choose(patches.getByRole('combobox', { name: 'Mesh source' }), 'Gmsh / CAD mesh');
        await patches.getByRole('textbox', { name: 'Gmsh file', exact: true }).fill(meshFile);
        const read = patches.getByRole('button', { name: 'Read patches' });
        await saveOpenFOAMFixture(page, file, () => read.click());
        await expect(patches.getByRole('combobox', { name: 'Patch role feed' })).toContainText('Unassigned');
        const build = section(page, 'Build and check mesh').getByRole('button', { name: 'Build case' });
        await expect(build).toBeDisabled();
        await patches.getByRole('button', { name: 'Open boundary preview' }).click();
        const viewer = page.locator('.nuke-native-surface-selection');
        const viewPatch = viewer.getByRole('combobox', { name: 'Pick boundary' });
        await expect(viewPatch).toBeEnabled({ timeout: 60_000 });
        await viewer.getByRole('button', { name: 'R', exact: true }).click();
        await viewer.locator('canvas').click();
        await expect(viewPatch).toContainText('drain');
        await expect(patches.locator('[data-boundary-key="default/drain"]')).toHaveClass(/is-selected/);
        await choose(patches.getByRole('combobox', { name: 'Patch role drain' }), 'Outlet');
        const studioPatch = patches.getByRole('combobox', { name: 'Boundary patch' });
        await studioPatch.press('Enter');
        await studioPatch.press('ArrowDown');
        await studioPatch.press('Enter');
        await expect(studioPatch).toContainText('feed');
        await expect(viewPatch).toContainText('feed');
        await choose(patches.getByRole('combobox', { name: 'Patch role feed' }), 'Inlet');
        await choose(patches.getByRole('combobox', { name: 'Patch role sides' }), 'Wall');
        await setup.getByRole('button', { name: 'Save draft' }).click();
        await expect
            .poll(() => JSON.parse(fs.readFileSync(file, 'utf8')).state.patches.map((entry: { role: string }) => entry.role))
            .toEqual(['outlet', 'inlet', 'wall']);
        await build.click();
        await expect(section(page, 'Build and check mesh')).toContainText('Mesh checked', { timeout: 60_000 });
        await page.reload();
        await waitForWorkbench(page);
        await page.keyboard.press('Control+P');
        const quickOpen = page.locator('.quick-input-widget input');
        await quickOpen.fill(path.basename(file));
        await expect(page.locator('.quick-input-widget .monaco-list-row.focused', { hasText: path.basename(file) })).toBeAttached({
            timeout: 60_000
        });
        await quickOpen.press('Enter');
        await expect(patches.getByRole('combobox', { name: 'Patch role feed' })).toContainText('Inlet');
        const replacement = fs.readFileSync(meshFile, 'utf8').replace('"feed"', '"feedUpdated"').replace('\n1 0 0 0\n', '\n1 0 0 0.005\n');
        fs.writeFileSync(meshFile, replacement);
        await build.click();
        await expect(
            page
                .locator('.theia-notifications-overlay')
                .getByText(/Read its patches again before building/)
                .first()
        ).toBeVisible();
        await read.click();
        await expect(patches.locator('[data-boundary-key="default/feed"]')).toContainText('Missing from the current mesh');
        await expect(patches.getByRole('combobox', { name: 'Patch role feedUpdated' })).toContainText('Unassigned');
        await expect(patches.getByRole('combobox', { name: 'Patch role drain' })).toContainText('Outlet');
        const confirmWall = patches.getByRole('button', { name: 'Confirm role for sides' });
        await expect(confirmWall).toBeVisible();
        await expect(build).toBeDisabled();
        await confirmWall.click();
        await expect(confirmWall).toHaveCount(0);
        await patches.getByRole('button', { name: 'Remove obsolete patch feed', exact: true }).click();
        await choose(patches.getByRole('combobox', { name: 'Patch role feedUpdated' }), 'Inlet');
        await expect(build).toBeEnabled();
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
        await dashboard.locator('.openfoam-landing').getByRole('button', { name: 'New project', exact: true }).click();
        const picker = dashboard.getByRole('dialog', { name: 'New OpenFOAM Project' });
        await picker.getByLabel('Project name', { exact: true }).fill(name);
        await picker.getByRole('button', { name: 'Create Project' }).click();
        const setup = section(page, 'Custom case setup');
        await setup.getByRole('combobox', { name: 'Custom solver' }).click();
        await page.getByRole('option', { name: /Conjugate fluid–solid heat transfer/ }).click();
        await setup.getByRole('button', { name: 'Use fluid–solid channel defaults' }).click();
        await expect(section(page, 'Solid cover').getByLabel('Exterior solid temperature (K)')).toHaveValue('330');
        const mesh = section(page, 'Build and check mesh');
        await expect(mesh).toContainText('Build mesh · Ready', { timeout: 60_000 });
        await saveOpenFOAMFixture(page, file, () => setup.getByRole('button', { name: 'Save draft' }).click());
        await expect(mesh).toContainText('Build mesh · Ready', { timeout: 60_000 });
        await expect(mesh).toContainText('splitMeshRegions available');
        await expect(mesh).not.toContainText('chtMultiRegionFoam available');
        await mesh.getByRole('button', { name: 'Build case', exact: true }).click();
        await expect(mesh.getByRole('button', { name: 'Open solid mesh check log' })).toBeVisible({ timeout: 60_000 });
        const patchSetup = section(page, 'Mesh and patches');
        await patchSetup.getByRole('button', { name: 'Open boundary preview' }).click();
        const boundaryViewer = page.locator('.nuke-native-surface-selection');
        const pickedBoundary = boundaryViewer.getByRole('combobox', { name: 'Pick boundary' });
        await expect(pickedBoundary).toBeEnabled();
        await pickedBoundary.click();
        await page
            .getByRole('option')
            .filter({ hasText: /^fluid \/ fluid_to_solid/ })
            .click({ timeout: 15_000 });
        await expect(patchSetup).toContainText('paired with solid / solid_to_fluid · Read-only');
        await boundaryViewer.getByRole('checkbox', { name: 'Isolate boundary' }).press('Space');
        await expect(boundaryViewer.getByRole('checkbox', { name: 'Isolate boundary' })).toBeChecked();

        const run = await openTab(page, 'Run');
        await expect(section(page, 'Run custom case')).toContainText('Run locally · Ready');
        await expect(section(page, 'Run custom case')).toContainText('chtMultiRegionFoam available');
        const remote = section(page, 'Remote runs');
        await remote.getByRole('combobox', { name: 'Remote launcher' }).click();
        await page.getByRole('option', { name: 'Slurm over SSH' }).click();
        await remote.getByLabel('SSH host', { exact: true }).fill('openfoam-test-cluster');
        await remote.getByLabel('Slurm partition', { exact: true }).fill('compute');
        await remote.getByRole('button', { name: 'Save remote profile' }).click();
        await expect(remote.getByText('Remote runtime saved for this project.', { exact: true })).toBeVisible();
        await expect(remote).toContainText('Local preparation ready');
        await expect(remote.getByRole('button', { name: 'Edit remote profile for Run remotely' })).toBeVisible();
        await expect(remote.getByRole('button', { name: 'Test connection for Run remotely' })).toBeVisible();
        await expect(remote.getByRole('button', { name: 'Check again for Run remotely' })).toBeVisible();
        await expect(remote).toContainText('openfoam-test-cluster · Connection unchecked');
        if (process.env.NUKE_E2E_OPENFOAM_SSH_FIXTURE === '1') {
            await remote.getByRole('button', { name: 'Test connection' }).click();
            await expect(remote).toContainText('openfoam-test-cluster · Connection ready');
            await expect(remote).toContainText('Remote OpenFOAM v2606');
            expect(fs.existsSync(path.join(root, name + '.runs'))).toBe(false);
            await remote.getByLabel('SSH host', { exact: true }).fill('changed-host');
            await expect(remote).toContainText('changed-host · Connection unchecked');
            await remote.getByLabel('SSH host', { exact: true }).fill('openfoam-test-cluster');
            await expect(remote).toContainText('openfoam-test-cluster · Connection unchecked');
        }
        expect(JSON.parse(fs.readFileSync(file, 'utf8')).state).not.toHaveProperty('remote');
        await run.getByRole('button', { name: 'Run case', exact: true }).click();
        await expect(page.locator('.theia-notifications-overlay').getByText('OpenFOAM run finished.').first()).toBeVisible({
            timeout: 60_000
        });
        await openTab(page, 'Results');
        await openResultsView(page, 'Fields');
        const fields = section(page, 'Saved run fields');
        await expect(fields).toContainText('View results · Ready');
        await expect(fields.getByRole('button', { name: 'Check again for View results' })).toBeVisible();
        await fields.getByRole('combobox', { name: 'Field region' }).click();
        await page
            .getByRole('option')
            .filter({ has: page.getByText('solid', { exact: true }) })
            .click({ timeout: 15_000 });
        await expect(fields.getByRole('combobox', { name: 'Field time' })).toContainText('0.2 s');
        await openResultsView(page, 'Overview');
        const outcomes = section(page, 'Run outcomes');
        const conservation = outcomes.locator('[data-assessment="conservation"]');
        await expect(conservation).toContainText(/Passed|Failed/, { timeout: 60_000 });
        await expect(conservation).toContainText('sampleInterface');
        await expect(conservation).not.toContainText('Unavailable');
        await expect(conservation).not.toContainText('Not recorded');
        const heat = section(page, 'Fluid–solid interface heat');
        await heat.getByRole('button', { name: 'Read interface heat history' }).click();
        await expect(heat.getByRole('row').filter({ has: page.getByRole('cell', { name: '0.1', exact: true }) })).toContainText('28.716');
        await openTab(page, 'Run');
        await expect(remote.getByLabel('SSH host', { exact: true })).toHaveValue('openfoam-test-cluster');
        await openTab(page, 'Results');
        await openResultsView(page, 'Fields');
        await fields.getByRole('button', { name: 'Open run in Visualizer', exact: true }).click();
        const viewer = page.locator('.nuke-native-field-series');
        const badge = viewer.locator('.nuke-view-badge-text');
        await expect(badge).toHaveText(/0\.2 s · T \(K\) · solid/i);
        await expect(viewer.locator('canvas')).toBeVisible();
        await viewer.getByRole('checkbox', { name: 'fluid', exact: true }).press('Space');
        await expect(badge).toHaveText(/0\.2 s · T \(K\) · solid, fluid/i);
        await runCommand(page, 'Open OpenFOAM Results Outline');
        const outline = page.locator('.openfoam-results-outline-widget');
        await outline.getByRole('searchbox', { name: 'Filter Results outline' }).fill('solid');
        const solidRow = outline.getByRole('treeitem', { name: /Region · solid/ });
        await solidRow.getByRole('button', { name: 'Hide solid', exact: true }).click();
        await expect(badge).toHaveText('0.2 s · T (K) · fluid');
        await solidRow.getByRole('button', { name: 'Show solid', exact: true }).click();
        await expect(badge).toHaveText(/0\.2 s · T \(K\) · (solid, fluid|fluid, solid)/i);
        await viewer.getByRole('checkbox', { name: 'fluid', exact: true }).press('Space');
        await expect(badge).toHaveText('0.2 s · T (K) · solid');
        await viewer.getByRole('checkbox', { name: 'fluid', exact: true }).press('Space');
        await expect(badge).toHaveText('0.2 s · T (K) · solid, fluid');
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
        await expect(badge).toHaveText(/0\.15 s · T \(K\) · solid, fluid/i);
        await expect(clip).toHaveClass(/active/);
        await expect(viewer.getByRole('checkbox', { name: 'Fixed color range' })).toBeChecked();
        await viewer.getByRole('checkbox', { name: 'solid', exact: true }).press('Space');
        await expect(badge).toHaveText(/0\.15 s · T \(K\) · fluid/i);
        await viewer.getByRole('combobox', { name: 'Run field' }).click();
        await page
            .getByRole('option')
            .filter({ has: page.getByText('U (m/s)', { exact: true }) })
            .click({ timeout: 15_000 });
        await expect(badge).toHaveText('0.15 s · U (m/s) · fluid');
        await viewer.getByRole('button', { name: 'Play', exact: true }).click();
        await expect(badge).toHaveText('0.2 s · U (m/s) · fluid');
        await viewer.getByRole('button', { name: 'Pause', exact: true }).click();

        await runCommand(page, 'Open OpenFOAM Studio');
        await openTab(page, 'Case');
        await patchSetup.getByLabel('Block cell counts X', { exact: true }).fill('12');
        await dashboard.getByLabel('End time (s)', { exact: true }).fill('0.25');
        await openTab(page, 'Run');
        await run.getByRole('button', { name: 'Run case', exact: true }).click();
        await expect(page.locator('.theia-notifications-overlay').getByText('OpenFOAM run finished.').first()).toBeVisible({
            timeout: 60_000
        });
        await openTab(page, 'Results');
        await openResultsView(page, 'Fields');
        await fields.getByRole('button', { name: 'Compare with saved attempt' }).click();
        const otherAttempt = page.locator('.quick-input-widget input');
        await expect(otherAttempt).toBeVisible();
        await otherAttempt.press('Enter');

        const pane = (label: string) =>
            viewer.filter({ has: page.locator('.nuke-viewer-comparison-badge').getByText(label, { exact: true }) });
        const left = pane('A');
        const right = pane('B');
        const settings = page.locator('.viewer-settings-panel');
        await expect(left.locator('.nuke-view-badge-text')).toHaveText('0.2 s · T (K) · fluid, solid');
        await expect(right.locator('.nuke-view-badge-text')).toHaveText('0.2 s · T (K) · fluid, solid');
        await expect(left).toContainText('The exported meshes or cell order differ.');
        await expect(left.getByRole('button', { name: 'Show field difference (current minus reference)' })).toBeDisabled();
        await expect(settings.getByRole('switch', { name: 'Link comparison cameras' })).toBeChecked();
        await expect(settings.locator('.viewer-settings-comparison-range-value')).toBeVisible();

        await left.getByRole('button', { name: 'Next step' }).click();
        await expect(left.locator('.nuke-view-badge-text')).toHaveText('0.25 s · T (K) · fluid, solid');
        await expect(right).toContainText('The panes show different physical times.');
        await left.getByRole('button', { name: 'Match written time' }).click();
        await expect(left.locator('.nuke-view-badge-text')).toHaveText('0.2 s · T (K) · fluid, solid');

        await left.getByRole('combobox', { name: 'Run field' }).click();
        await page
            .getByRole('option')
            .filter({ has: page.getByText('U (m/s)', { exact: true }) })
            .click();
        await expect(left.locator('.nuke-view-badge-text')).toHaveText('0.2 s · U (m/s) · fluid');
        await expect(settings.locator('.viewer-settings-comparison-range-note')).toContainText('same field and component');
        await expect(settings.locator('.viewer-settings-comparison-range-value')).toHaveCount(0);

        await right.getByRole('combobox', { name: 'Run field' }).click();
        await page
            .getByRole('option')
            .filter({ has: page.getByText('U (m/s)', { exact: true }) })
            .click();
        await expect(right.locator('.nuke-view-badge-text')).toHaveText('0.2 s · U (m/s) · fluid');
        await expect(settings.locator('.viewer-settings-comparison-range-value')).toBeVisible();
        await settings.getByRole('combobox', { name: 'Vector component' }).click();
        await page
            .getByRole('option')
            .filter({ has: page.getByText('X', { exact: true }) })
            .click();
        await expect(settings.locator('.viewer-settings-comparison-range-value')).toHaveCount(0);
        await runCommand(page, 'Open OpenFOAM Studio');
        await openTab(page, 'Results');
        await section(page, 'Saved attempt').getByRole('button', { name: 'Save comparison view', exact: true }).click();
        await expect(
            page.locator('.theia-notifications-overlay').getByText('Comparison view saved with the project.').first()
        ).toBeVisible();
        const savedView = JSON.parse(fs.readFileSync(file, 'utf8')).state.results.comparison;
        expect(savedView.panes.map((pane: { selection: { timeId: string } }) => pane.selection.timeId)).toEqual(['0.2', '0.2']);
        expect(savedView.panes[0].view.camera.position).toHaveLength(3);
        await page.reload();
        await waitForWorkbench(page);
        await openFileByQuickOpen(page, name + '.nuke-openfoam');
        await openTab(page, 'Results');
        await section(page, 'Saved attempt').getByRole('button', { name: 'Reopen saved comparison' }).click();
        await expect(left.locator('.nuke-view-badge-text')).toHaveText('0.2 s · U (m/s) · fluid');
        await expect(right.locator('.nuke-view-badge-text')).toHaveText('0.2 s · U (m/s) · fluid');
        await runCommand(page, 'Open OpenFOAM Studio');
        await openTab(page, 'Case');
        await dashboard.getByLabel('End time (s)', { exact: true }).fill('0.2');
        await dashboard.getByRole('button', { name: 'Save project', exact: true }).click();
        await expect(
            page
                .locator('.theia-notifications-overlay')
                .getByText(`Saved ${path.basename(file)}.`)
                .first()
        ).toBeVisible();
        await openTab(page, 'Sweeps');
        const planner = section(page, 'Sweep planner');
        await planner.getByLabel('Sweep values', { exact: true }).fill('1, 2');
        await planner.getByRole('button', { name: 'Plan sweep', exact: true }).click();
        await planner.getByRole('button', { name: 'Save sweep', exact: true }).click();
        await planner.getByRole('button', { name: 'Run sweep', exact: true }).click();
        await expect(planner).toContainText('2 of 2 variants completed.', { timeout: 90_000 });
        const study = section(page, 'Verification study');
        const measurement = study.getByRole('combobox', { name: 'Verification measurement' });
        await measurement.press('Enter');
        await measurement.press('ArrowDown');
        await measurement.press('Enter');
        await expect(measurement).toContainText('Interface heat on the fluid side');
        await study.getByLabel('Verification tolerance', { exact: true }).fill('0');
        await study.getByRole('button', { name: 'Add measurement' }).click();
        await study.getByLabel('Verification tolerance 2', { exact: true }).fill('1000000');
        await study.getByRole('button', { name: 'Save verification' }).click();
        await expect(study).toContainText('Verification saved with this sweep.');
        await study.getByRole('button', { name: 'Measure variants' }).click();
        await expect(study.getByText(/2 of 2 variants measured at 0.2 s/)).toHaveCount(2);
        await expect(study.getByText(/Differences use variant 2/)).toHaveCount(2);
        await expect(study.getByRole('table', { name: 'Pressure drop by variant' })).toContainText('Within tolerance');
        await study.getByRole('button', { name: 'Export verification report' }).click();
        await expect(study.getByRole('button', { name: 'Open report' })).toBeVisible();
        const store = path.join(root, name + '.runs', '.sweeps');
        const report = JSON.parse(fs.readFileSync(path.join(store, fs.readdirSync(store)[0], 'verification-report.json'), 'utf8'));
        expect(report.definition).toMatchObject({ quantity: 'interfaceHeat', timeId: '0.2' });
        expect(report.rows.map((row: { unit: string }) => row.unit)).toEqual(['W', 'W']);
        expect(report.measurements[1].rows.map((row: { verdict: string }) => row.verdict)).toEqual(['within', 'reference']);
        await study
            .getByRole('table', { name: 'Pressure drop by variant' })
            .getByRole('button', { name: 'Inspect variant 1 in Visualizer' })
            .click();
        await expect(
            viewer
                .locator('.nuke-view-badge-text')
                .filter({ hasText: /^0.2 s · p / })
                .first()
        ).toBeVisible();
        expect(severeErrors(errors)).toEqual([]);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('hands a named CAD mesh to Studio and continues the solved fluid–solid case', async ({ page }) => {
    test.skip(process.env.NUKE_E2E_OPENFOAM_CAD !== '1', 'requires a CAD Gmsh export and the conjugate OpenFOAM solver');
    test.setTimeout(300_000);
    const errors = collectErrors(page);
    fs.mkdirSync(CASES_DIRECTORY, { recursive: true });
    const root = fs.mkdtempSync(path.join(CASES_DIRECTORY, 'cad-cht-'));
    const name = path.basename(root);
    const cad = name + '.nuke-cad';
    const project = path.join(root, name + '.nuke-openfoam');
    for (const suffix of ['nuke-cad', 'regions.json']) {
        fs.copyFileSync(path.resolve('tests/ui/fixtures/cad-conjugate-channel.' + suffix), path.join(root, name + '.' + suffix));
    }
    const choose = async (control: ReturnType<Page['locator']>, label: string) => {
        await control.click();
        await page
            .getByRole('option')
            .filter({ has: page.getByText(label, { exact: true }) })
            .click({ timeout: 15_000 });
    };
    const reopen = async (fileName: string) => {
        await page.keyboard.press('Control+P');
        const input = page.locator('.quick-input-widget input');
        await input.fill(fileName);
        await expect(page.locator('.quick-input-widget .monaco-list-row.focused', { hasText: fileName })).toBeAttached({ timeout: 60_000 });
        await input.press('Enter');
    };
    try {
        await page.goto('/');
        await waitForWorkbench(page);
        await reopen(cad);
        await expect(page.locator('.cad-viewport').first()).toBeVisible({ timeout: 60_000 });
        await expect(
            page
                .getByText(/^CAD rebuild: 2 solids/)
                .filter({ visible: true })
                .first()
        ).toBeVisible({ timeout: 60_000 });
        await expect(page.locator('.nuke-loading-overlay')).toHaveCount(0, { timeout: 60_000 });
        await runCommand(page, 'Open OpenFOAM Case Panel');
        const panel = page.locator('#nuke-cad-foam-panel-widget');
        const tab = page.locator('.lm-TabBar-tabLabel').filter({ hasText: /^OpenFOAM Case$/ });
        const send = panel.getByRole('button', { name: 'Send fluid–solid mesh to OpenFOAM Studio' });
        await expect(async () => {
            await tab.click();
            await expect(send).toBeEnabled({ timeout: 1000 });
        }).toPass({ timeout: 15_000 });
        await send.click({ timeout: 30_000 });
        const dashboard = page.locator('.openfoam-widget.openfoam-dashboard');
        const mesh = section(page, 'Mesh and patches');
        await expect(mesh.getByRole('combobox', { name: 'Mesh coordinate units' })).toContainText('Millimetres', { timeout: 90_000 });
        await expect(mesh.getByRole('combobox', { name: 'Mesh coordinate units' })).toBeDisabled();
        await expect(section(page, 'Solid material').getByLabel('Solid conductivity (W/m·K)')).toHaveValue('80');
        await saveOpenFOAMFixture(page, project, () => mesh.getByRole('button', { name: 'Read named groups' }).click());
        await choose(mesh.getByRole('combobox', { name: 'Fluid volume group' }), 'waterVolume');
        await choose(mesh.getByRole('combobox', { name: 'Solid volume group' }), 'coverVolume');
        await choose(mesh.getByRole('combobox', { name: 'Interface surface group' }), 'contact');
        await mesh.getByRole('button', { name: 'Read patches' }).click();
        await expect(mesh.getByRole('button', { name: 'Open boundary preview' })).toBeEnabled();
        await mesh.getByRole('combobox', { name: 'Boundary patch' }).click();
        await page
            .getByRole('option')
            .filter({ hasText: /^fluid \/ fluid_to_solid/ })
            .click();
        await expect(mesh).toContainText('paired with solid / solid_to_fluid · Read-only');
        await choose(mesh.getByRole('combobox', { name: 'Patch role feed', exact: true }), 'Inlet');
        await choose(mesh.getByRole('combobox', { name: 'Patch role exit', exact: true }), 'Outlet');
        for (const name of ['baseWall', 'farWall', 'nearWall']) {
            await choose(mesh.getByRole('combobox', { name: 'Patch role ' + name, exact: true }), 'Wall');
        }
        await dashboard.getByLabel('Time step (s)', { exact: true }).fill('0.001');
        await dashboard.getByLabel('End time (s)', { exact: true }).fill('0.1');
        const run = await openTab(page, 'Run');
        await run.getByRole('button', { name: 'Run case', exact: true }).click();
        await expect(page.locator('.theia-notifications-overlay').getByText('OpenFOAM run finished.').first()).toBeVisible({
            timeout: 90_000
        });

        // Editing the source export leaves the saved attempt and its checkpoint reproducible.
        const state = JSON.parse(fs.readFileSync(project, 'utf8')).state;
        expect(state.mesh.regional).toEqual({ fluid: 'waterVolume', solid: 'coverVolume', interface: 'contact' });
        fs.appendFileSync(state.mesh.file, '\n');
        await page.reload();
        await waitForWorkbench(page);
        await reopen(path.basename(project));
        await expect(mesh.getByRole('combobox', { name: 'Fluid volume group' })).toContainText('waterVolume');
        await openTab(page, 'Results');
        await openResultsView(page, 'Fields');
        const fields = section(page, 'Saved run fields');
        await expect(fields.getByRole('combobox', { name: 'Field time' })).toContainText('0.1 s');
        await openResultsView(page, 'Overview');
        await section(page, 'Fluid–solid interface heat').getByRole('button', { name: 'Read interface heat history' }).click();
        await expect(section(page, 'Fluid–solid interface heat').getByRole('cell', { name: '0.1', exact: true })).toBeVisible();
        await openResultsView(page, 'Fields');
        await fields.getByRole('button', { name: 'Continue from this time' }).click();
        await page.getByPlaceholder('New end time (s)').fill('0.15');
        await page.getByRole('button', { name: 'Review continuation', exact: true }).click();
        await expect(page.locator('.dialogTitle')).toContainText('Review OpenFOAM continuation');
        await page.getByRole('button', { name: 'Run continuation', exact: true }).click();
        await expect(page.locator('.theia-notifications-overlay').getByText('OpenFOAM run finished.').first()).toBeVisible({
            timeout: 90_000
        });

        const runs = path.join(root, name + '.runs');
        const attempts = fs.readdirSync(runs);
        const continuation = attempts.find((id) => fs.existsSync(path.join(runs, id, 'case/0.15/fluid/T')));
        expect(attempts).toHaveLength(2);
        expect(continuation).toBeDefined();
        expect(fs.existsSync(path.join(runs, continuation!, 'case/0.15/solid/T'))).toBe(true);
        expect(severeErrors(errors)).toEqual([]);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});
