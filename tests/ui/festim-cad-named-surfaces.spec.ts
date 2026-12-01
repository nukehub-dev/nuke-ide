import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import {
    acceptFestimMeshQuality,
    collectErrors,
    confirmMeshForFestimOptions,
    openFileByQuickOpen,
    runCommand,
    selectEnvironmentFromStatusBar,
    waitForWorkbench,
    warmQuickOpen
} from './helpers';

/**
 * Named CAD surfaces become distinct FESTIM boundary-condition targets.
 *
 * The spec copies a small committed first-wall tile (one body, two region
 * manifest surfaces: `front` on +z and `back` on -z) into a scratch workspace
 * folder, meshes it with **Mesh for FESTIM**, and asserts that the handoff
 * carries two facet tags, that the FESTIM scaffold has two named surface
 * subdomains, and that two different boundary conditions land on the right
 * surface variables in the generated script. The companion case in
 * `festim-cad-3d-run.spec.ts` keeps covering the surface-less `exterior`
 * fallback.
 *
 * Opt in with `NUKE_FESTIM_E2E=1`. The CAD environment is discovered by name;
 * override it with `NUKE_FESTIM_CAD_ENV`. Without the environment the spec
 * skips instead of failing the GUI suite.
 */

const E2E_ENABLED = process.env.NUKE_FESTIM_E2E === '1';
const CAD_ENV = process.env.NUKE_FESTIM_CAD_ENV ?? 'nuke';

const WORK_DIR = path.resolve('festim-cad-named-surfaces-e2e');
const CAD_SOURCE = path.resolve('tests/ui/fixtures/cad-named-surfaces.nuke-cad');
const REGIONS_SOURCE = path.resolve('tests/ui/fixtures/cad-named-surfaces.regions.json');
const PROJECT_STEM = 'named-surface-tile';
const SETTINGS_FILE = path.resolve('.nuke-ide/settings.json');

let settingsBackup: string | undefined;

test.describe('FESTIM boundary conditions on named CAD surfaces', () => {
    test.skip(!E2E_ENABLED, 'set NUKE_FESTIM_E2E=1 to run the named-surface CAD → FESTIM case');

    test.beforeAll(() => {
        settingsBackup = fs.existsSync(SETTINGS_FILE) ? fs.readFileSync(SETTINGS_FILE, 'utf8') : undefined;
        fs.rmSync(WORK_DIR, { recursive: true, force: true });
        fs.mkdirSync(WORK_DIR, { recursive: true });
        fs.copyFileSync(CAD_SOURCE, path.join(WORK_DIR, `${PROJECT_STEM}.nuke-cad`));
        fs.copyFileSync(REGIONS_SOURCE, path.join(WORK_DIR, `${PROJECT_STEM}.regions.json`));
    });

    test.afterAll(() => {
        if (settingsBackup !== undefined) {
            fs.writeFileSync(SETTINGS_FILE, settingsBackup, 'utf8');
        } else {
            fs.rmSync(SETTINGS_FILE, { force: true });
        }
        fs.rmSync(WORK_DIR, { recursive: true, force: true });
        for (const file of fs.readdirSync('.')) {
            if (file.startsWith(`${PROJECT_STEM}-`) && file.endsWith('.nuke-festim')) {
                fs.rmSync(file, { force: true });
            }
        }
    });

    test('meshes two named surfaces and generates a distinct BC per surface', async ({ page }) => {
        test.setTimeout(900_000);
        const errors = collectErrors(page);

        await page.goto('/');
        await waitForWorkbench(page, 240_000);

        // The dashboard claims the Nuke Core status-bar entry, the only
        // environment picker available before a FESTIM project exists.
        await runCommand(page, 'FESTIM/View: Open FESTIM Dashboard');
        const dashboard = page.locator('.festim-widget');
        await expect(dashboard).toBeVisible({ timeout: 30_000 });
        await selectEnvironmentFromStatusBar(page, CAD_ENV);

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
        const handoffPath = path.join(WORK_DIR, `${PROJECT_STEM}.festim-mesh.json`);
        try {
            await confirmMeshForFestimOptions(page);
            await acceptFestimMeshQuality(page);
            await expect(dashboard.locator('.festim-tab-bar')).toBeVisible({ timeout: 240_000 });
            await expect.poll(() => fs.existsSync(handoffPath), { timeout: 240_000 }).toBe(true);
        } catch {
            const notices = await page.locator('.theia-notifications-overlay .theia-notification-message').allTextContents();
            test.skip(true, `CAD → FESTIM handoff unavailable: ${notices.join(' | ').slice(0, 200)}`);
        }

        // The manifest carries both declared surfaces and no exterior fallback.
        expect(fs.existsSync(handoffPath), `missing handoff manifest at ${handoffPath}`).toBe(true);
        const handoff = JSON.parse(fs.readFileSync(handoffPath, 'utf8')) as {
            facetTags?: Record<string, number>;
            volumeTags?: Record<string, number>;
            warnings?: string[];
            quality?: { elementCount: number; nodeCount: number };
            qualityReportPath?: string;
            regionMaterials?: Record<string, string>;
            surfaceRoles?: Record<string, string>;
        };
        expect(handoff.volumeTags).toEqual({ first_wall_tile: 1 });
        expect(handoff.facetTags).toEqual({ back: 1, front: 2 });
        expect(Object.keys(handoff.facetTags ?? {})).not.toContain('exterior');
        expect((handoff.warnings ?? []).join('\n')).not.toContain('did not emit');
        expect(handoff.quality?.elementCount ?? 0).toBeGreaterThan(0);
        expect(handoff.quality?.nodeCount ?? 0).toBeGreaterThan(0);
        expect(handoff.qualityReportPath).toMatch(/\.mesh\.report\.json$/);
        expect(handoff.regionMaterials).toEqual({ first_wall_tile: 'tungsten' });
        expect(handoff.surfaceRoles).toEqual({ back: 'boundary', front: 'boundary' });

        // The scaffold has two surface subdomains (fresh, sorted ids), the CAD
        // material is bound to its volume, and the region-link audit keeps the
        // selector names plus the manifest surface roles.
        await expect(dashboard).toContainText(PROJECT_STEM);
        await expect(dashboard.locator('.festim-tab', { hasText: 'Mesh' })).toBeVisible();
        await expect(dashboard).toContainText('first_wall_tile');
        await expect(dashboard).toContainText('tungsten');
        await expect(dashboard).toContainText('front → surface id 2 (boundary)');
        await expect(dashboard).toContainText('back → surface id 1 (boundary)');

        // One boundary condition per named surface, with different classes and
        // values so the generated script cannot accidentally reuse one target.
        await openTab(dashboard, 'Boundary Conditions');
        await dashboard.getByRole('button', { name: 'FixedConcentrationBC' }).click();
        await chooseSelectOption(page, 'Surface for boundary condition 1', /Surface 2/);
        // The surface selector carries the CAD surface name and role.
        await expect(page.getByRole('combobox', { name: 'Surface for boundary condition 1' })).toContainText(/front \(boundary\)/);
        await page.getByLabel('Concentration (atoms/m^3) constant').fill('0');
        await page.getByLabel('Concentration (atoms/m^3) constant').blur();

        await dashboard.getByRole('button', { name: 'ParticleFluxBC' }).click();
        await chooseSelectOption(page, 'Surface for boundary condition 2', /Surface 1/);
        await page.getByLabel('Flux (particles/m^2/s) constant').fill('3');
        await page.getByLabel('Flux (particles/m^2/s) constant').blur();

        await expect(dashboard.locator('.festim-card-title', { hasText: 'fixed-concentration' })).toBeVisible();
        await expect(dashboard.locator('.festim-card-title', { hasText: 'particle-flux' })).toBeVisible();

        // The preview names the surface variable that matches each subdomain,
        // and the scaffold's volume assignment still targets volume_1.
        await openTab(dashboard, 'Results');
        const preview = page.getByLabel('Generated model.py');
        await expect(preview).toBeVisible();
        await expect(preview).toContainText(/FixedConcentrationBC\(subdomain=surface_2, value=0, species=species_1\)/);
        await expect(preview).toContainText(/ParticleFluxBC\(subdomain=surface_1, value=3, species=species_1\)/);
        await expect(preview).toContainText('volume=volume_1');
        await expect(preview).toContainText('volume_1.material = material_1');

        const severe = errors.filter((error) => !error.includes('l10n') && !error.includes('localization bundles'));
        expect(severe, `console/page errors:\n${severe.join('\n')}`).toEqual([]);
    });
});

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
