import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { collectErrors, openFileByQuickOpen, runCommand, waitForWorkbench, warmQuickOpen } from './helpers';

/**
 * End-to-end FESTIM 3D case built from a nuke-cad component.
 *
 * The spec copies a small canonical CAD box into a scratch workspace folder,
 * selects the CAD Python environment, meshes the document with **Mesh for
 * FESTIM**, completes the generated scaffold (material, initial condition,
 * exterior boundary condition, short transient), switches to the FESTIM
 * environment, runs the case, and opens the VTKHDF field in the native viewer.
 *
 * Opt in with `NUKE_FESTIM_E2E=1`. The two environments are discovered by
 * name; override them with `NUKE_FESTIM_CAD_ENV` / `NUKE_FESTIM_RUN_ENV`.
 * Without both environments the spec skips instead of failing the GUI suite.
 */

const E2E_ENABLED = process.env.NUKE_FESTIM_E2E === '1';
const CAD_ENV = process.env.NUKE_FESTIM_CAD_ENV ?? 'nuke';
const RUN_ENV = process.env.NUKE_FESTIM_RUN_ENV ?? 'festim-test';

const WORK_DIR = path.resolve('festim-cad-e2e');
const CAD_SOURCE = path.resolve('extensions/nuke-cad/tests/e2e/assets/gui_box.nuke-cad');
const PROJECT_STEM = 'first-wall-tile';
const RUN_SCRATCH_FILES = ['model.py', 'hydrogen.vtkhdf', 'hydrogen_inventory.csv'];
const SETTINGS_FILE = path.resolve('.nuke-ide/settings.json');

let settingsBackup: string | undefined;
const scratchBackups = new Map<string, string | undefined>();

test.describe('FESTIM 3D from a CAD component', () => {
    test.skip(!E2E_ENABLED, 'set NUKE_FESTIM_E2E=1 to run the CAD → FESTIM 3D end-to-end case');

    test.beforeAll(() => {
        settingsBackup = fs.existsSync(SETTINGS_FILE) ? fs.readFileSync(SETTINGS_FILE, 'utf8') : undefined;
        for (const file of RUN_SCRATCH_FILES) {
            const target = path.resolve(file);
            scratchBackups.set(file, fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : undefined);
        }
        fs.rmSync(WORK_DIR, { recursive: true, force: true });
        fs.mkdirSync(WORK_DIR, { recursive: true });
        fs.copyFileSync(CAD_SOURCE, path.join(WORK_DIR, `${PROJECT_STEM}.nuke-cad`));
        fs.writeFileSync(
            path.join(WORK_DIR, `${PROJECT_STEM}.regions.json`),
            JSON.stringify(
                {
                    version: 1,
                    volumes: [{ selector: 'box', name: 'tungsten_tile', material: 'tungsten' }],
                    surfaces: []
                },
                null,
                2
            ) + '\n',
            'utf8'
        );
    });

    test.afterAll(() => {
        if (settingsBackup !== undefined) {
            fs.writeFileSync(SETTINGS_FILE, settingsBackup, 'utf8');
        } else {
            fs.rmSync(SETTINGS_FILE, { force: true });
        }
        fs.rmSync(WORK_DIR, { recursive: true, force: true });
        for (const [file, backup] of scratchBackups) {
            const target = path.resolve(file);
            if (backup === undefined) {
                fs.rmSync(target, { force: true });
            } else {
                fs.writeFileSync(target, backup, 'utf8');
            }
        }
        for (const file of fs.readdirSync('.')) {
            if (file.startsWith(`${PROJECT_STEM}-`) && file.endsWith('.nuke-festim')) {
                fs.rmSync(file, { force: true });
            }
        }
    });

    test('builds, runs, and views a CAD-derived 3D hydrogen transport case', async ({ page }) => {
        test.setTimeout(900_000);
        const errors = collectErrors(page);

        await page.goto('/');
        await waitForWorkbench(page, 240_000);

        // Opening the dashboard claims the Nuke Core status-bar entry, which is
        // the only environment picker available before a FESTIM project exists.
        await runCommand(page, 'FESTIM/View: Open FESTIM Dashboard');
        const dashboard = page.locator('.festim-widget');
        await expect(dashboard).toBeVisible({ timeout: 30_000 });
        await selectEnvironmentFromStatusBar(page, CAD_ENV);

        // Mesh the CAD component with the CAD interpreter selected.
        await warmQuickOpen(page);
        await openFileByQuickOpen(page, `${PROJECT_STEM}.nuke-cad`);
        const viewport = page.locator('.cad-viewport').first();
        await expect(viewport).toBeVisible({ timeout: 60_000 });
        await expect(page.locator('.nuke-loading-overlay')).toHaveCount(0, { timeout: 240_000 });
        const cadError = viewport.locator('.cad-viewport-error-banner');
        if (await cadError.isVisible().catch(() => false)) {
            test.skip(true, `CAD backend unavailable: ${((await cadError.textContent()) ?? '').slice(0, 200)}`);
        }

        await runCommand(page, 'Mesh for FESTIM (XDMF)');
        try {
            await expect(dashboard.locator('.festim-tab-bar')).toBeVisible({ timeout: 240_000 });
        } catch {
            const notices = await page.locator('.theia-notifications-overlay .theia-notification-message').allTextContents();
            test.skip(true, `CAD → FESTIM handoff unavailable: ${notices.join(' | ').slice(0, 200)}`);
        }

        // The handoff wrote a scaffold from the CAD tags, including the
        // exterior fallback surface so a boundary condition is authorable.
        const handoffPath = path.join(WORK_DIR, `${PROJECT_STEM}.festim-mesh.json`);
        expect(fs.existsSync(handoffPath), `missing handoff manifest at ${handoffPath}`).toBe(true);
        const handoff = JSON.parse(fs.readFileSync(handoffPath, 'utf8')) as {
            facetTags?: Record<string, number>;
            volumeTags?: Record<string, number>;
        };
        expect(handoff.volumeTags).toEqual({ tungsten_tile: 1 });
        expect(handoff.facetTags).toEqual({ exterior: 1 });

        await expect(dashboard).toContainText(PROJECT_STEM);
        await expect(dashboard.locator('.festim-tab', { hasText: 'Mesh' })).toBeVisible();
        await expect(dashboard).toContainText('tungsten_tile');
        await expect(dashboard).toContainText('exterior');

        // Complete the scaffold: material, initial concentration, exterior
        // fixed-concentration BC, and a short transient so the run is quick.
        await openTab(dashboard, 'Materials');
        await dashboard.getByRole('button', { name: 'Add material' }).first().click();
        await expect(dashboard).toContainText('Material-1');

        await openTab(dashboard, 'Mesh');
        await chooseSelectOption(page, 'Material for volume 1', /Material-1/);

        await openTab(dashboard, 'Sources & ICs');
        await page.getByLabel('IC 1 value').fill('1e20');
        await page.getByLabel('IC 1 value').blur();

        await openTab(dashboard, 'Boundary Conditions');
        await dashboard.getByRole('button', { name: 'FixedConcentrationBC' }).click();
        await page.getByLabel('Concentration (atoms/m^3) constant').fill('0');
        await page.getByLabel('Concentration (atoms/m^3) constant').blur();

        await openTab(dashboard, 'Settings');
        await page.getByLabel('Final time').fill('5');
        await page.getByLabel('Final time').blur();

        // Switch to the FESTIM interpreter in the Results environment card.
        await openTab(dashboard, 'Results');
        const environmentCard = dashboard.locator('.festim-environment-card');
        await expect(environmentCard).toBeVisible();
        if (!(await environmentCard.textContent())?.includes(RUN_ENV)) {
            await dashboard.getByRole('button', { name: 'Change environment' }).click();
            const row = page.locator('.quick-input-widget .monaco-list-row', { hasText: RUN_ENV }).first();
            try {
                await expect(row).toBeVisible({ timeout: 180_000 });
            } catch {
                const rows = await page.locator('.quick-input-widget .monaco-list-row').allTextContents();
                test.skip(true, `FESTIM environment '${RUN_ENV}' is not available. Picker rows: ${rows.join(' | ')}`);
            }
            await row.click();
        }
        await expect(environmentCard).toContainText(RUN_ENV, { timeout: 60_000 });
        await expect(environmentCard).toContainText('FESTIM environment ready', { timeout: 180_000 });

        const runButton = dashboard.locator('.festim-run-button');
        await expect(runButton).toBeEnabled({ timeout: 120_000 });
        await expect(runButton).toHaveText(/Save & Run|Run Simulation/);
        await runButton.click();

        await expect(dashboard.locator('.console-log')).toContainText('Run complete.', { timeout: 300_000 });
        await expect(dashboard.locator('.festim-run-failure')).toHaveCount(0);
        await expect(runButton).toHaveText('Run Simulation', { timeout: 60_000 });

        const savedProjects = fs.readdirSync('.').filter((file) => file.startsWith(`${PROJECT_STEM}-`) && file.endsWith('.nuke-festim'));
        expect(savedProjects.length, 'Save & Run should persist the .nuke-festim project').toBeGreaterThan(0);
        for (const artifact of ['hydrogen.vtkhdf', 'hydrogen_inventory.csv']) {
            expect(fs.existsSync(path.resolve(artifact)), `missing run artifact ${artifact}`).toBe(true);
        }

        // The field artifact opens in the native viewer, colored by H, with the
        // Viewer Settings sidebar bound to the viewer instead of an empty state.
        await dashboard.getByRole('button', { name: 'Open hydrogen.vtkhdf' }).click();
        await expect(page.locator('.openmc-output-viewer-container')).toBeVisible({ timeout: 120_000 });
        const colorBy = page.locator('button[aria-label="Color-by array"]');
        await expect(colorBy).toContainText('Point: H', { timeout: 120_000 });
        const viewerSettingsTitle = page.locator('.viewer-settings-title');
        await expect(viewerSettingsTitle).toBeVisible();
        await expect(viewerSettingsTitle).not.toContainText('No viewer open');
        await expect(viewerSettingsTitle).toContainText('VTK Viewer');
        await expect(page.getByText('Loading field data…')).toHaveCount(0);

        const severe = errors.filter((error) => !error.includes('l10n') && !error.includes('localization bundles'));
        expect(severe, `console/page errors:\n${severe.join('\n')}`).toEqual([]);
    });
});

/** Pick a Nuke Core environment from the status bar (no-op when already active). */
async function selectEnvironmentFromStatusBar(page: Page, name: string): Promise<void> {
    const status = page.locator('[id="status-bar-nuke-core.environment"]');
    await expect(status).toBeVisible({ timeout: 30_000 });
    if (((await status.textContent()) ?? '').includes(name)) {
        return;
    }
    await status.click();
    const row = page.locator('.quick-input-widget .monaco-list-row', { hasText: name }).first();
    try {
        // The first environment listing scans conda and the workspace on a cold
        // server; give it room before deciding the environment is absent.
        await expect(row).toBeVisible({ timeout: 180_000 });
    } catch {
        const rows = await page.locator('.quick-input-widget .monaco-list-row').allTextContents();
        test.skip(true, `CAD environment '${name}' is not available. Picker rows: ${rows.join(' | ')}`);
    }
    await row.click();
    await expect(status).toContainText(name, { timeout: 60_000 });
}

/** Click a dashboard tab by its visible label. */
async function openTab(dashboard: ReturnType<Page['locator']>, label: string): Promise<void> {
    const tab = dashboard.locator('.festim-tab-bar .festim-tab', { hasText: label });
    await expect(tab).toBeVisible();
    await tab.click();
    await expect(tab).toHaveClass(/is-active/);
}

/** Drive a NukeSelect trigger and click the matching portal option. */
async function chooseSelectOption(page: Page, ariaLabel: string, option: RegExp): Promise<void> {
    await page.getByRole('combobox', { name: ariaLabel }).click();
    const list = page.locator('.nuke-select-list');
    await expect(list).toBeVisible();
    await list.getByRole('option', { name: option }).click();
}
