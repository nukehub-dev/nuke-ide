import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import {
    acceptFestimMeshQuality,
    collectErrors,
    openFileByQuickOpen,
    runCommand,
    selectEnvironmentFromStatusBar,
    waitForWorkbench,
    warmQuickOpen
} from './helpers';

/**
 * “Mesh for FESTIM” authors density and reviews quality before handoff.
 *
 * Opens the named-surface tile, confirms the options dialog labels model units
 * and offers per-volume refinement, rejects an out-of-order size range, meshes
 * with a coarse target, and asserts the quality review plus the handoff
 * manifest's quality/region annotations. The companion specs cover the
 * exterior fallback and the named-surface boundary-condition workflow.
 *
 * Opt in with `NUKE_FESTIM_E2E=1`. The CAD environment is discovered by name;
 * override it with `NUKE_FESTIM_CAD_ENV`. Without the environment the spec
 * skips instead of failing the GUI suite.
 */

const E2E_ENABLED = process.env.NUKE_FESTIM_E2E === '1';
const CAD_ENV = process.env.NUKE_FESTIM_CAD_ENV ?? 'nuke';

const WORK_DIR = path.resolve('festim-cad-mesh-options-e2e');
const CAD_SOURCE = path.resolve('tests/ui/fixtures/cad-named-surfaces.nuke-cad');
const REGIONS_SOURCE = path.resolve('tests/ui/fixtures/cad-named-surfaces.regions.json');
const PROJECT_STEM = 'mesh-options-tile';
const SETTINGS_FILE = path.resolve('.nuke-ide/settings.json');

let settingsBackup: string | undefined;

test.describe('FESTIM mesh options and quality review', () => {
    test.skip(!E2E_ENABLED, 'set NUKE_FESTIM_E2E=1 to run the CAD mesh-options case');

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

    test('authors size/order/refinement and reviews quality before handoff', async ({ page }) => {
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
        const options = page.locator('.cad-mesh-for-festim-dialog');
        await expect(options).toBeVisible({ timeout: 30_000 });

        // Units and every field are labelled; the fixture is centimetres.
        await expect(options).toContainText('Sizes are in cm');
        await expect(options.getByLabel('Target size', { exact: true })).toBeVisible();
        await expect(options.getByLabel('Minimum size', { exact: true })).toBeVisible();
        await expect(options.getByLabel('Maximum size', { exact: true })).toBeVisible();
        await expect(options.getByRole('combobox', { name: 'Element order' })).toBeVisible();
        await expect(options.getByLabel('Mesh size for first_wall_tile')).toHaveValue('');

        // Both the global sizes and the per-volume refinement input carry the
        // active theme, rather than the browser's default input chrome.
        const themedInputs = await page.evaluate(() => {
            const style = (label: string): Record<string, string> | undefined => {
                const input = document.querySelector<HTMLInputElement>(`.cad-mesh-for-festim-dialog input[aria-label="${label}"]`);
                if (input === null) {
                    return undefined;
                }
                const computed = getComputedStyle(input);
                return {
                    background: computed.backgroundColor,
                    color: computed.color,
                    border: computed.borderTopColor,
                    radius: computed.borderTopLeftRadius
                };
            };
            return {
                target: style('Target size'),
                refinement: style('Mesh size for first_wall_tile')
            };
        });
        expect(themedInputs.target).toBeDefined();
        expect(themedInputs.refinement).toEqual(themedInputs.target);

        // The range check keeps target inside min/max before any build runs.
        await options.getByLabel('Target size', { exact: true }).fill('6');
        await options.getByLabel('Maximum size', { exact: true }).fill('4');
        await options.getByRole('button', { name: 'Mesh', exact: true }).click();
        await expect(options.getByRole('alert')).toContainText('must not exceed the maximum');

        // Coarse global size plus per-volume refinement, linear elements.
        await options.getByLabel('Maximum size', { exact: true }).fill('');
        await options.getByLabel('Target size', { exact: true }).fill('2.5');
        await options.getByLabel('Mesh size for first_wall_tile').fill('1.5');
        await options.getByRole('button', { name: 'Mesh', exact: true }).click();
        await expect(options).toBeHidden();

        const quality = page.locator('.cad-mesh-quality-dialog');
        await expect(quality).toBeVisible({ timeout: 240_000 });
        for (const label of ['Elements', 'Nodes', 'Blocks', 'Sidesets', 'Min dihedral', 'Max aspect ratio']) {
            await expect(quality).toContainText(label);
        }
        await acceptFestimMeshQuality(page);

        const handoffPath = path.join(WORK_DIR, `${PROJECT_STEM}.festim-mesh.json`);
        await expect.poll(() => fs.existsSync(handoffPath), { timeout: 240_000 }).toBe(true);
        const handoff = JSON.parse(fs.readFileSync(handoffPath, 'utf8')) as {
            volumeTags?: Record<string, number>;
            facetTags?: Record<string, number>;
            warnings?: string[];
            quality?: { elementCount: number; nodeCount: number };
            qualityReportPath?: string;
            regionMaterials?: Record<string, string>;
            surfaceRoles?: Record<string, string>;
        };
        expect(handoff.volumeTags).toEqual({ first_wall_tile: 1 });
        expect(handoff.facetTags).toEqual({ back: 1, front: 2 });
        expect(handoff.quality?.elementCount ?? 0).toBeGreaterThan(0);
        expect(handoff.quality?.nodeCount ?? 0).toBeGreaterThan(0);
        expect(handoff.qualityReportPath).toMatch(/\.mesh\.report\.json$/);
        expect(handoff.regionMaterials).toEqual({ first_wall_tile: 'tungsten' });
        expect(handoff.surfaceRoles).toEqual({ back: 'boundary', front: 'boundary' });
        expect((handoff.warnings ?? []).join('\n')).not.toContain('did not emit');

        const severe = errors.filter((error) => !error.includes('l10n') && !error.includes('localization bundles'));
        expect(severe, `console/page errors:\n${severe.join('\n')}`).toEqual([]);
    });
});
