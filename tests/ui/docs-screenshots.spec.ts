import * as fs from 'fs';
import * as path from 'path';
import { test, expect, type Locator, type Page } from '@playwright/test';
import {
    closeAllEditors,
    collectErrors,
    createBlankProject,
    dismissNotifications,
    expectNonEmptyContent,
    openFileByQuickOpen,
    runCommand,
    waitForWorkbench,
    warmQuickOpen
} from './helpers';

/**
 * Deterministic product screenshots for the in-IDE docs. The manifest
 * (`docs/screenshots.json`) owns every capture id and output path; this spec
 * only renders the scenarios.
 *
 * Skipped unless NUKE_DOCS_SCREENSHOTS=1 so the regular GUI smoke suite is
 * unaffected. The browser app must be bundled first (`yarn build:browser`).
 *
 * Captures are grouped by app area: each test boots the workbench once and
 * emits every image for that area. Fixed 1440x900 viewport, light theme,
 * animations disabled, caret hidden, and fonts awaited. Whole-workbench
 * images clip the dynamic status bar (clock, CPU, RAM).
 */

interface ScreenshotEntry {
    id: string;
    file: string;
    title: string;
    description: string;
}

interface ScreenshotManifest {
    version: number;
    screenshots: ScreenshotEntry[];
}

const CAPTURE_ENABLED = process.env.NUKE_DOCS_SCREENSHOTS === '1';
const CAPTURE_ONLY = (process.env.NUKE_DOCS_SCREENSHOTS_ONLY ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
const REQUIRE_ALL_CAPTURES = process.env.NUKE_DOCS_SCREENSHOTS_PARTIAL !== '1' && CAPTURE_ONLY.length === 0;
const MANIFEST_PATH = path.resolve('docs/screenshots.json');
// Do not read the manifest when the suite is disabled: a missing or malformed
// manifest must not break the regular UI smoke suite.
const manifest: ScreenshotManifest = CAPTURE_ENABLED
    ? (JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')) as ScreenshotManifest)
    : { version: 1, screenshots: [] };
const entries = new Map(manifest.screenshots.map((entry) => [entry.id, entry]));
const captured = new Set<string>();

/** Ignore known upstream noise unrelated to the captured UI. */
function severeErrors(errors: readonly string[]): string[] {
    return errors.filter((error) => !error.includes('l10n') && !error.includes('localization bundles') && !error.includes('INVALID tab'));
}

test.use({ viewport: { width: 1440, height: 900 } });
test.describe.configure({ mode: 'serial' });
test.setTimeout(300_000);

/** Open the workbench in the documented light theme. */
async function openWorkbench(page: Page): Promise<void> {
    await page.addInitScript(() => {
        localStorage.setItem('theme', 'nukeide-light');
        localStorage.setItem('nuke-theme', JSON.stringify({ id: 'nukeide-light', label: 'Light' }));
    });
    await page.goto('/');
    await waitForWorkbench(page);
    await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });
    await expect
        .poll(
            () =>
                page.evaluate(() =>
                    getComputedStyle(document.documentElement).getPropertyValue('--theia-editor-background').trim().toLowerCase()
                ),
            { message: 'docs screenshots require the NukeIDE light theme' }
        )
        .toBe('#fdfcf9');
}

/** Select the CAD interpreter; skip the capture when it is unavailable. */
async function selectCadEnvironment(page: Page): Promise<void> {
    const name = process.env.NUKE_FESTIM_CAD_ENV ?? 'nuke';
    // The status-bar entry only exists while a surface claims it, so use the
    // environment command's own picker instead of depending on the dashboard.
    await page.locator('#theia-app-shell').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press('Control+Shift+P');
    const paletteInput = page.locator('.quick-input-widget input');
    await expect(paletteInput).toBeVisible();
    await paletteInput.fill('>Nuke: Switch Environment');
    const commandRow = page.locator('.quick-input-widget .monaco-list-row', { hasText: 'Nuke: Switch Environment' }).first();
    await expect(commandRow).toBeVisible();
    await commandRow.click();
    const row = page.locator('.quick-input-widget .monaco-list-row', { hasText: name }).first();
    try {
        await expect(row).toBeVisible({ timeout: 180_000 });
    } catch {
        test.skip(true, `CAD environment '${name}' is not available.`);
        return;
    }
    await row.click();
    await expect(page.locator('.quick-input-widget')).toBeHidden({ timeout: 60_000 });
}

/**
 * Select the FESTIM interpreter before the preflight capture. A missing
 * environment does not fail the capture: Review & Run still renders every
 * section and reports the environment state.
 */
async function selectFestimEnvironment(page: Page): Promise<string | undefined> {
    const name = process.env.NUKE_FESTIM_RUN_ENV ?? 'festim-test';
    const status = page.locator('[id="status-bar-nuke-core.environment"]');
    await expect(status).toBeVisible({ timeout: 30_000 });
    if (((await status.textContent()) ?? '').includes(name)) {
        return name;
    }
    await status.click();
    const row = page.locator('.quick-input-widget .monaco-list-row', { hasText: name }).first();
    try {
        await expect(row).toBeVisible({ timeout: 120_000 });
    } catch {
        await page.keyboard.press('Escape');
        console.warn(`FESTIM environment '${name}' is not available; the Review & Run capture keeps the environment state.`);
        return undefined;
    }
    await row.click();
    await expect(status).toContainText(name, { timeout: 60_000 });
    return name;
}

/** Wait for fonts and two rendered frames so transitions cannot leak into a capture. */
async function waitForStable(page: Page): Promise<void> {
    await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
}

/** Do not capture transient backend overlays. */
async function waitForNoLoadingOverlay(page: Page): Promise<void> {
    await expect(page.locator('.nuke-loading-overlay:visible')).toHaveCount(0, { timeout: 60_000 });
}

/** Full-workbench clip that stops above the dynamic status bar. */
async function clipAboveStatusBar(page: Page): Promise<{ x: number; y: number; width: number; height: number }> {
    const statusBar = page.locator('#theia-statusBar');
    await expect(statusBar).toBeVisible();
    const box = await statusBar.boundingBox();
    const viewport = page.viewportSize();
    if (!box || !viewport) {
        throw new Error('Cannot compute the workbench clip: status bar or viewport has no box.');
    }
    return { x: 0, y: 0, width: viewport.width, height: Math.floor(box.y) };
}

/**
 * Capture one manifest entry. A capture id without a manifest entry fails
 * immediately; successful ids are tracked for the completeness gate after the
 * suite. `target` selects a panel locator; otherwise the full workbench minus
 * the status bar is captured.
 */
interface CaptureOptions {
    mask?: Locator[];
}

function wantsCapture(id: string): boolean {
    return CAPTURE_ONLY.length === 0 || CAPTURE_ONLY.includes(id);
}

async function capture(page: Page, id: string, target?: Locator, options?: CaptureOptions): Promise<void> {
    if (CAPTURE_ONLY.length > 0 && !CAPTURE_ONLY.includes(id)) {
        return;
    }
    const entry = entries.get(id);
    if (!entry) {
        throw new Error(`Capture id '${id}' has no entry in docs/screenshots.json.`);
    }
    if (!entry.file.endsWith('.png')) {
        throw new Error(`Manifest entry '${id}' must point at a .png file, got '${entry.file}'.`);
    }

    const output = path.resolve(entry.file);
    fs.mkdirSync(path.dirname(output), { recursive: true });
    await dismissNotifications(page);
    await waitForNoLoadingOverlay(page);
    await waitForStable(page);

    if (target) {
        await expect(target).toBeVisible({ timeout: 60_000 });
        await target.screenshot({
            path: output,
            animations: 'disabled',
            caret: 'hide',
            mask: options?.mask,
            maskColor: '#fdfcf9'
        });
    } else {
        const clip = await clipAboveStatusBar(page);
        await page.screenshot({ path: output, clip, animations: 'disabled', caret: 'hide' });
    }

    const size = fs.statSync(output).size;
    expect(size, `Generated screenshot ${entry.file} is empty`).toBeGreaterThan(0);
    captured.add(id);
    console.log(`docs screenshot ${id} -> ${entry.file} (${size} bytes)`);
}

/** Open a committed OpenMC project fixture and one of its widgets. */
async function openFixtureWidget(page: Page, fixture: string, command: string, widget: string): Promise<Locator> {
    await closeAllEditors(page);
    await openFileByQuickOpen(page, fixture);
    await runCommand(page, command);
    const locator = page.locator(widget);
    await expect(locator).toBeVisible({ timeout: 30_000 });
    return locator;
}

/** Compare every open viewer by filename through the multi-select quick pick. */
async function compareOpenViews(page: Page, names: readonly string[]): Promise<void> {
    await page.locator('#theia-app-shell').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press('Control+Shift+P');
    const input = page.locator('.quick-input-widget input');
    await expect(input).toBeVisible();
    await input.fill('>Compare Open Views');
    const commandRow = page.locator('.quick-input-widget .monaco-list-row', { hasText: 'Compare Open Views' }).first();
    await expect(commandRow).toBeVisible();
    await commandRow.click();
    const picker = page.locator('.quick-input-widget');
    for (const name of names) {
        const row = picker.locator('.monaco-list-row', { hasText: name }).first();
        await expect(row).toBeVisible({ timeout: 60_000 });
        await row.click();
        await expect(row.locator('.monaco-checkbox')).toHaveAttribute('aria-checked', 'true');
    }
    await page.keyboard.press('Enter');
    await expect(page.locator('.nuke-viewer-comparison-badge')).toHaveCount(names.length, { timeout: 60_000 });
}

/** Create a project from a template card so captures show populated UI. */
async function createTemplateProject(page: Page, template: RegExp): Promise<Locator> {
    await runCommand(page, 'New Project');
    const dialog = page.locator('.new-project-dialog');
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await dialog.getByRole('radio', { name: template }).click();
    await dialog.getByRole('button', { name: 'Create Project' }).click();
    await expect(dialog).toBeHidden();
    const dashboard = page.locator('.simulation-dashboard');
    await expect(dashboard).toBeVisible({ timeout: 30_000 });
    return dashboard;
}

test.describe('docs screenshots', () => {
    test.skip(!CAPTURE_ENABLED, 'set NUKE_DOCS_SCREENSHOTS=1 to capture docs screenshots');

    test('workbench and Nuke Tools sidebar', async ({ page }) => {
        const errors = collectErrors(page);
        await openWorkbench(page);

        await runCommand(page, 'Nuke: Focus Tools Sidebar');
        const sidebar = page.locator('#nuke-tools-sidebar');
        await expect(sidebar).toBeVisible();

        await sidebar.getByRole('button', { name: 'OpenMC Studio', exact: true }).click();
        await expect(sidebar.locator('.nuke-tools-item-label', { hasText: 'New Project' })).toBeVisible();
        await expect(sidebar.locator('.nuke-tools-item-label', { hasText: 'CSG Builder' })).toBeVisible();
        await expect(sidebar.locator('.nuke-tools-item-label', { hasText: 'Simulation Dashboard' })).toBeVisible();
        await sidebar.getByRole('button', { name: 'All tools', exact: true }).click();

        const dashboard = await createTemplateProject(page, /^Pin Cell/);
        await expectNonEmptyContent(dashboard, 100);
        const workbench = sidebar.getByRole('region', { name: 'Active workbench' });
        await expect(workbench.getByRole('button', { name: 'Validate Model', exact: true })).toBeVisible();
        const panel = sidebar.locator('xpath=ancestor::*[./div[contains(@class, "theia-sidepanel-toolbar")]][1]');
        await expect(panel.getByRole('button', { name: 'Sidebar layout, Launcher' })).toBeVisible();
        const handle = page.locator('#theia-left-right-split-panel > .lm-SplitPanel-handle').first();
        const handleBox = await handle.boundingBox();
        const panelBox = await panel.boundingBox();
        if (handleBox && panelBox && panelBox.width < 332) {
            const x = handleBox.x + handleBox.width / 2;
            const y = handleBox.y + handleBox.height / 2;
            await page.mouse.move(x, y);
            await page.mouse.down();
            await page.mouse.move(x + 344 - panelBox.width, y, { steps: 6 });
            await page.mouse.up();
        }
        await expect.poll(async () => (await panel.boundingBox())?.width ?? 0).toBeGreaterThan(255);
        await page.mouse.move(1, 1);

        await capture(page, 'workbench');
        await capture(page, 'tools-sidebar', panel);

        await sidebar.getByRole('button', { name: 'NukeAI', exact: true }).click();
        await expect(sidebar.locator('.nuke-tools-item-label', { hasText: 'Check Active CAD Model' })).toBeVisible();
        await expect(sidebar.locator('.nuke-tools-item-label', { hasText: 'Validate OpenMC Project' })).toBeVisible();
        await expect(sidebar.locator('.nuke-tools-item-label', { hasText: 'Validate FESTIM Case' })).toBeVisible();
        await expect(sidebar.locator('.nuke-tools-item-label', { hasText: 'Diagnose FESTIM Case' })).toBeVisible();
        await expect(sidebar.locator('.nuke-tools-item-label', { hasText: 'Attach Active Context' })).toBeVisible();
        await page.mouse.move(1, 1);
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await capture(page, 'nuke-ai-actions', panel);
        expect(severeErrors(errors), `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    });

    test('OpenMC dashboard tabs and project templates', async ({ page }) => {
        const errors = collectErrors(page);
        await openWorkbench(page);
        await createBlankProject(page);

        const dashboard = page.locator('.simulation-dashboard');
        await expect(dashboard).toBeVisible({ timeout: 30_000 });
        const tabBar = dashboard.locator('.dashboard-tabs');
        await expect(tabBar).toBeVisible();

        const materials = tabBar.locator('.tab-button', { hasText: 'Materials' });
        await materials.click();
        await expect(materials).toHaveClass(/active/);
        await expect(dashboard.getByText('How to Create Materials')).toBeVisible();
        await capture(page, 'openmc-dashboard', dashboard);

        const settings = tabBar.locator('.tab-button', { hasText: 'Settings' });
        await settings.click();
        await expect(settings).toHaveClass(/active/);
        await expect(dashboard.getByText('Quick Start Guide')).toBeVisible();
        await capture(page, 'openmc-settings', dashboard);

        const simulation = tabBar.locator('.tab-button', { hasText: 'Simulation' });
        await simulation.click();
        await expect(simulation).toHaveClass(/active/);
        await expect(dashboard.getByRole('button', { name: 'Run Simulation' })).toBeVisible();
        await expect(dashboard.getByText(/\d+ \/ \d+ configured/)).toBeVisible();
        await capture(page, 'openmc-simulation', dashboard);

        await runCommand(page, 'New Project');
        const dialog = page.locator('.new-project-dialog');
        await expect(dialog).toBeVisible({ timeout: 30_000 });
        await expect(dialog.getByRole('radio')).toHaveCount(8);
        await expect(dialog.getByRole('radio').first()).toHaveAttribute('aria-checked', 'true');
        await dialog.getByRole('radio', { name: /^Pin Cell/ }).click();
        await expect(dialog.locator('.new-project-preview-summary')).toContainText('fuel pin');
        await expect(dialog.getByLabel('U-235 enrichment')).toBeVisible();
        await capture(page, 'openmc-templates', dialog);

        await dialog.getByRole('button', { name: 'Close' }).click();
        await expect(dialog).toBeHidden();

        const pinDashboard = await createTemplateProject(page, /^Pin Cell/);

        // The dashboard header Ask AI menu inherits the compact header-button
        // styles; assert every row keeps its full description height.
        if (wantsCapture('openmc-ai-menu')) {
            // Keep machine-specific environment details out of the image while
            // keeping the Simulation tab and the header menu anchored.
            await pinDashboard.locator('.simulation-actions').evaluate((element) => element.scrollIntoView({ block: 'start' }));
            await expect(pinDashboard.locator('.openmc-environment-detail')).not.toBeInViewport();
            const askTrigger = pinDashboard.getByRole('button', { name: 'Ask AI about this project' });
            await expect(askTrigger).toBeVisible({ timeout: 60_000 });
            await askTrigger.click();
            const askMenu = pinDashboard.locator('.nuke-ask-ai-menu-popup');
            await expect(askMenu).toBeVisible();
            await expect(askTrigger).toHaveAttribute('aria-expanded', 'true');
            await expect(askMenu.getByRole('menuitem', { name: /^Ask About Context/ })).toBeEnabled();
            const askRows = askMenu.locator('.nuke-ask-ai-menu-item');
            await expect(askRows.first()).toBeVisible();
            const collapsedRows = await askRows.evaluateAll(
                (items) => items.filter((item) => item.scrollHeight > item.clientHeight + 1).length
            );
            expect(collapsedRows, 'Ask AI menu rows must not collapse').toBe(0);
            const menuBox = await askMenu.boundingBox();
            const dashboardBox = await pinDashboard.boundingBox();
            expect(menuBox, 'the Ask AI menu must have a box').toBeTruthy();
            expect(dashboardBox, 'the dashboard must have a box').toBeTruthy();
            expect(menuBox!.x).toBeGreaterThanOrEqual(dashboardBox!.x);
            expect(menuBox!.y).toBeGreaterThanOrEqual(dashboardBox!.y);
            expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(dashboardBox!.x + dashboardBox!.width);
            expect(menuBox!.y + menuBox!.height).toBeLessThanOrEqual(dashboardBox!.y + dashboardBox!.height);
            await page.mouse.move(10, 10);
            await capture(page, 'openmc-ai-menu', pinDashboard);
            await page.keyboard.press('Escape');
            await expect(askMenu).toBeHidden();
        }

        await pinDashboard.getByRole('button', { name: 'Materials' }).click();
        const water = pinDashboard.locator('.material-card').filter({ hasText: 'Light water' });
        await expect(water).toBeVisible({ timeout: 30_000 });
        await water.locator('.material-actions button').nth(1).click();
        const materialForm = pinDashboard.locator('.material-form').first();
        await expect(materialForm).toBeVisible({ timeout: 30_000 });
        await expect(materialForm.locator('.thermal-section')).toBeVisible();
        await page.setViewportSize({ width: 1440, height: 1100 });
        await materialForm.evaluate((element) => element.scrollIntoView({ block: 'start', inline: 'nearest' }));
        await expect(materialForm.locator('.thermal-section')).toBeInViewport();
        await capture(page, 'openmc-material-form', pinDashboard);

        expect(severeErrors(errors), `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    });

    test('OpenMC fixture widgets', async ({ page }) => {
        const errors = collectErrors(page);
        await openWorkbench(page);
        await warmQuickOpen(page);

        const csg = await openFixtureWidget(page, 'csg-assembly.nuke-openmc', 'Open CSG Builder', '.csg-builder');
        await expect(csg.locator('.csg-builder-tabs')).toBeVisible();
        await expect(csg.locator('.csg-builder-tabs .tab-button').first()).toBeVisible();
        await capture(page, 'openmc-csg-builder', csg);

        const tally = await openFixtureWidget(page, 'derived-tally.nuke-openmc', 'Open Tally Configurator', '.tally-configurator');
        await expect(tally.locator('.tally-configurator-tabs')).toBeVisible();
        await expect(tally.locator('.quick-add-panel')).toBeVisible();
        await capture(page, 'openmc-tally-config', tally);
        await tally.locator('.tally-card').first().click();
        await expect(tally.locator('.tally-editor')).toBeVisible({ timeout: 30_000 });
        await expect(tally.locator('.tally-editor .editor-header')).toContainText('Edit Tally');
        await capture(page, 'openmc-tally-editor', tally);

        const shutdown = await openFixtureWidget(page, 'shutdown-dose-project.nuke-openmc', 'Shutdown Dose', '.shutdown-dose-widget');
        await expect(shutdown.locator('.shutdown-dose-step')).toHaveCount(5);
        await expect(shutdown.locator('.shutdown-dose-result-card').first()).toBeVisible({ timeout: 30_000 });
        await capture(page, 'openmc-shutdown-dose', shutdown, {
            mask: [shutdown.locator('.shutdown-dose-output-path')]
        });
        expect(severeErrors(errors), `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    });

    test('DAGMC Editor fixture', async ({ page }) => {
        const errors = collectErrors(page);
        await openWorkbench(page);
        await warmQuickOpen(page);

        const dagmc = await openFixtureWidget(page, 'dagmc-fuel-pin.nuke-openmc', 'Open DAGMC Editor', '.dagmc-editor');
        await expect(dagmc.locator('.volume-card')).toHaveCount(4, { timeout: 60_000 });
        await dagmc.locator('.volume-card').nth(2).click();
        await expect(dagmc.locator('.volume-details-panel')).toBeVisible({ timeout: 30_000 });
        await dagmc.locator('.volume-details-panel .edit-btn').click();
        await expect(dagmc.locator('.material-editor-inline')).toBeVisible();
        await capture(page, 'openmc-dagmc-editor', dagmc);
        expect(severeErrors(errors), `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    });

    test('CAD viewport and sketch mode', async ({ page }) => {
        const errors = collectErrors(page);
        await openWorkbench(page);
        await closeAllEditors(page);
        await runCommand(page, 'Open CAD Viewport');

        const viewport = page.locator('.cad-viewport').first();
        await expect(viewport).toBeVisible({ timeout: 30_000 });
        await expect(viewport.locator('.cad-viewport-welcome')).toBeVisible({ timeout: 10_000 });
        await expect(viewport.locator('.cad-viewport-document-empty-primary')).toContainText('New Document');
        await capture(page, 'cad-start', viewport);

        await runCommand(page, 'New CAD Document');
        const picker = page.locator('.cad-template-picker').first();
        await expect(picker).toBeVisible({ timeout: 10_000 });
        await picker.locator('button', { hasText: 'Empty document' }).first().click();

        const datumPicker = viewport.locator('.cad-sketch-datum-picker').first();
        await expect(datumPicker).toBeVisible({ timeout: 30_000 });
        await expect(viewport.locator('.cad-document-toolbar').first()).toBeVisible({ timeout: 60_000 });
        await datumPicker.locator('button', { hasText: 'Start Sketch' }).first().click();

        await expect(viewport.locator('.cad-sketch-constraint-bar')).toBeVisible({ timeout: 30_000 });
        await expect(viewport.locator('.cad-sketch-finish-button')).toBeVisible();
        await expect(viewport.locator('.cad-sketch-status-badge').first()).toBeVisible();

        // Draw one rectangle so the guide shows sketch geometry and solver state,
        // not just an empty grid.
        const viewportBox = await viewport.boundingBox();
        if (!viewportBox) {
            throw new Error('CAD viewport has no bounding box.');
        }
        await page.keyboard.press('r');
        await page.mouse.click(viewportBox.x + 560, viewportBox.y + 390);
        await page.mouse.click(viewportBox.x + 820, viewportBox.y + 560);
        await page.waitForTimeout(250);
        await page.keyboard.press('Escape');
        await capture(page, 'cad-sketch', viewport);
        expect(severeErrors(errors), `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    });

    test('native VTK viewer with settings sidebar', async ({ page }) => {
        const errors = collectErrors(page);
        await openWorkbench(page);
        await warmQuickOpen(page);
        await closeAllEditors(page);
        await openFileByQuickOpen(page, 'native-polydata.vtp');

        const viewer = page.locator('.openmc-output-viewer-container').first();
        await expect(viewer).toBeVisible({ timeout: 60_000 });
        await expect(viewer.locator('.openmc-output-viewer-viewarea canvas')).toBeVisible({ timeout: 60_000 });
        await expect(viewer.locator('.openmc-output-viewer-status.error')).toHaveCount(0);

        await runCommand(page, 'Open Viewer Settings');
        const settings = page.locator('.viewer-settings-panel');
        await expect(settings).toBeVisible({ timeout: 30_000 });
        await expect(settings.locator('.viewer-settings-title')).toContainText('native-polydata.vtp');
        await expect(settings.locator('.viewer-settings-category-header').first()).toBeVisible();

        await capture(page, 'native-viewer');
        expect(severeErrors(errors), `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    });
});

test('CAD Feature Tree with a built pincell', async ({ page }) => {
    test.skip(!CAPTURE_ENABLED, 'set NUKE_DOCS_SCREENSHOTS=1 to capture docs screenshots');
    const errors = collectErrors(page);
    await openWorkbench(page);
    await selectCadEnvironment(page);
    await warmQuickOpen(page);
    await closeAllEditors(page);
    await openFileByQuickOpen(page, 'cad-pincell.nuke-cad');

    const viewport = page.locator('.cad-viewport').first();
    await expect(viewport).toBeVisible({ timeout: 60_000 });
    await expect(viewport.locator('.nuke-loading-overlay')).toBeHidden({ timeout: 180_000 });
    const errorBanner = viewport.locator('.cad-viewport-error-banner');
    await expect(errorBanner).toBeHidden({ timeout: 30_000 });
    await expect(viewport.locator('canvas').first()).toBeVisible({ timeout: 30_000 });

    if (!(await page.locator('.cad-feature-tree-panel').first().isVisible())) {
        await runCommand(page, 'Open Feature Tree');
    }
    const tree = page.locator('.cad-feature-tree-panel').first();
    await expect(tree).toBeVisible({ timeout: 30_000 });
    const firstFeature = tree.locator('.feature-tree-row.feature').first();
    await expect(firstFeature).toBeVisible({ timeout: 30_000 });
    await firstFeature.locator('button:has(.codicon-edit)').click();

    const dialog = page.locator('.nuke-dialog:visible').first();
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await expect(dialog.locator('.nuke-dialog-header')).toBeVisible();
    if (await errorBanner.isVisible()) {
        test.skip(true, `CAD backend unavailable: ${((await errorBanner.textContent()) ?? '').trim().slice(0, 200)}`);
    }
    await capture(page, 'cad-feature-tree');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    // The menu beside Search lists contextual commands and prompt actions for the open pincell document.
    if (wantsCapture('cad-ai-menu')) {
        await page.mouse.move(10, 10);
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        const askTrigger = viewport.locator('.cad-command-search-launcher').getByRole('button', { name: 'NukeAI actions', exact: true });
        await expect(askTrigger).toBeVisible({ timeout: 30_000 });
        await askTrigger.click();
        const askMenu = page.locator('.nuke-ask-ai-menu-popup');
        await expect(askMenu).toBeVisible();
        for (const label of [
            'Create from template',
            'Mesh this CAD for FESTIM',
            'Create a FESTIM case from this CAD',
            'Change this feature parameter'
        ]) {
            await expect(askMenu.getByRole('menuitem', { name: new RegExp(label) })).toBeVisible();
        }
        const menuBox = await askMenu.boundingBox();
        const viewportBox = await viewport.boundingBox();
        expect(menuBox, 'the Ask AI menu must have a box').toBeTruthy();
        expect(viewportBox, 'the CAD viewport must have a box').toBeTruthy();
        expect(menuBox!.x).toBeGreaterThanOrEqual(viewportBox!.x);
        expect(menuBox!.y).toBeGreaterThanOrEqual(viewportBox!.y);
        expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(viewportBox!.x + viewportBox!.width);
        expect(menuBox!.y + menuBox!.height).toBeLessThanOrEqual(viewportBox!.y + viewportBox!.height);
        await capture(page, 'cad-ai-menu', viewport);
        await page.keyboard.press('Escape');
        await expect(askMenu).toBeHidden();
    }

    expect(severeErrors(errors), `console/page errors:\n${errors.join('\n')}`).toEqual([]);
});

test('Visualizer four-pane comparison workspace', async ({ page }) => {
    test.skip(!CAPTURE_ENABLED, 'set NUKE_DOCS_SCREENSHOTS=1 to capture docs screenshots');
    const errors = collectErrors(page);
    await openWorkbench(page);
    await warmQuickOpen(page);
    await closeAllEditors(page);

    const fixtures = ['native-polydata.vtp', 'filter-pipeline.vtp', 'native-volume_1.vtu', 'capped-cube.vtu'];
    for (const fixture of fixtures) {
        await openFileByQuickOpen(page, fixture);
        await expect(
            page.locator('.openmc-output-viewer-container').filter({ has: page.locator('.nuke-view-badge', { hasText: fixture }) })
        ).toBeVisible({ timeout: 60_000 });
    }
    await compareOpenViews(page, fixtures);
    const panes = page.locator('.openmc-output-viewer-container');
    await expect(panes).toHaveCount(fixtures.length, { timeout: 60_000 });
    for (let index = 0; index < fixtures.length; index += 1) {
        await expect(panes.nth(index)).toBeVisible({ timeout: 60_000 });
    }
    await expect
        .poll(
            async () => {
                const boxes = await Promise.all(Array.from({ length: fixtures.length }, (_, index) => panes.nth(index).boundingBox()));
                if (boxes.some((box) => !box)) {
                    return false;
                }
                const xs = new Set(boxes.map((box) => Math.round(box!.x / 10)));
                const ys = new Set(boxes.map((box) => Math.round(box!.y / 10)));
                return xs.size === 2 && ys.size === 2;
            },
            { timeout: 30_000, message: 'four comparison panes should form a 2x2 grid' }
        )
        .toBe(true);
    await capture(page, 'visualizer-comparison');

    expect(severeErrors(errors), `console/page errors:\n${errors.join('\n')}`).toEqual([]);
});

test('FESTIM Studio dashboard, templates, and CAD mesh', async ({ page }) => {
    test.skip(!CAPTURE_ENABLED, 'set NUKE_DOCS_SCREENSHOTS=1 to capture docs screenshots');
    const errors = collectErrors(page);
    const meshDirectory = path.resolve('festim-meshes', 'cad-component-3d');
    const existedBefore = fs.existsSync(meshDirectory);
    const settingsFile = path.resolve('.nuke-ide', 'settings.json');
    const settingsBefore = fs.existsSync(settingsFile) ? fs.readFileSync(settingsFile, 'utf8') : undefined;
    try {
        await openWorkbench(page);
        await runCommand(page, 'FESTIM/View: Open FESTIM Dashboard');
        const dashboard = page.locator('.festim-widget');
        await expect(dashboard).toBeVisible({ timeout: 30_000 });
        await expect(dashboard).toContainText('No FESTIM project');

        // Template picker with the blank card and all eleven starters. A taller
        // viewport keeps every card in the element screenshot.
        await page.setViewportSize({ width: 1440, height: 1400 });
        await dashboard.getByRole('button', { name: 'New project' }).click();
        const dialog = dashboard.locator('.new-project-dialog');
        await expect(dialog).toBeVisible({ timeout: 30_000 });
        await expect(dialog.locator('.new-project-card')).toHaveCount(12);
        await dialog.locator('.new-project-card', { hasText: '1D TDS' }).click();
        await expect(dialog).toContainText('two Arrhenius traps');
        await capture(page, 'festim-templates', dialog);
        await page.setViewportSize({ width: 1440, height: 900 });

        await dialog.getByRole('button', { name: 'Create Project' }).click();
        await expect(dialog).toBeHidden();

        // The populated 1D case shows the header, wrapped tabs, quick start, and Mesh editor.
        const meshTab = dashboard.locator('.festim-tab-bar .festim-tab', { hasText: 'Mesh' });
        await meshTab.click();
        await expect(meshTab).toHaveClass(/is-active/);
        await expect(dashboard.locator('input[aria-label^="Vertex"]').first()).toBeVisible({ timeout: 30_000 });
        await capture(page, 'festim-dashboard', dashboard);

        // The Coverage panel tracks every surface and volume without the guide.
        if (wantsCapture('festim-coverage')) {
            await dashboard.getByRole('button', { name: 'Hide the quick start guide' }).click();
            const coverage = dashboard.locator('.festim-coverage-panel');
            await expect(coverage).toBeVisible();
            await expect(coverage.locator('.festim-coverage-summary')).toContainText('2 surfaces · 2 covered · 0 no-flux · 0 unassigned');
            await expect(coverage.locator('.festim-coverage-summary')).toContainText('1 volumes · 1 materials');
            await expect(coverage.locator('.festim-coverage-row.is-covered')).toHaveCount(3);
            // The whole panel must fit the dashboard so the element screenshot
            // keeps its title, summary, rows, and link audit together.
            await page.setViewportSize({ width: 1440, height: 1500 });
            await coverage.scrollIntoViewIfNeeded();
            await capture(page, 'festim-coverage', coverage);
            await page.setViewportSize({ width: 1440, height: 900 });
        }

        // Display units keep the SI storage note next to the five pickers.
        if (wantsCapture('festim-units')) {
            const settingsTab = dashboard.locator('.festim-tab-bar .festim-tab', { hasText: 'Settings' });
            await settingsTab.click();
            await expect(settingsTab).toHaveClass(/is-active/);
            const units = dashboard.locator('.festim-units-panel');
            await expect(units).toContainText('Values stay stored in SI');
            await expect(units.getByRole('combobox', { name: /^Display unit for/ })).toHaveCount(5);
            await units.scrollIntoViewIfNeeded();
            await capture(page, 'festim-units', units);
        }

        // Results keeps the environment card, checklist, and run controls together.
        const resultsTab = dashboard.locator('.festim-tab-bar .festim-tab', { hasText: 'Results' });
        await page.setViewportSize({ width: 1440, height: 1100 });
        await resultsTab.click();
        await expect(resultsTab).toHaveClass(/is-active/);
        const runActions = dashboard.locator('.festim-run-actions');
        await expect(runActions).toBeVisible({ timeout: 30_000 });
        await expect(dashboard.locator('.festim-environment-card .readiness-pill')).toBeVisible({ timeout: 60_000 });
        await dashboard.locator('.festim-content').evaluate((element) => {
            element.scrollTop = 0;
        });
        await capture(page, 'festim-results', dashboard);

        // The Ask AI menu lives in the Results Run panel. Scroll its row to the
        // top of the content so the open menu stays inside the dashboard.
        if (wantsCapture('festim-ai-menu')) {
            const askRow = dashboard.locator('.festim-ai-ask-row');
            await expect(askRow).toBeVisible({ timeout: 60_000 });
            await askRow.evaluate((element) => element.scrollIntoView({ block: 'start' }));
            await page.mouse.move(10, 10);
            await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
            const askTrigger = askRow.locator('.nuke-ask-ai-menu-trigger');
            await expect(askTrigger).toHaveAttribute('aria-expanded', 'false');
            await askTrigger.click();
            const askMenu = page.locator('.nuke-ask-ai-menu-popup');
            await expect(askMenu).toBeVisible();
            await expect(askTrigger).toHaveAttribute('aria-expanded', 'true');
            await expect(askMenu.getByRole('menuitem', { name: /Create a project with AI/ })).toBeVisible();
            await expect(askMenu.getByRole('menuitem', { name: /Make this case runnable/ })).toBeVisible();
            const menuBox = await askMenu.boundingBox();
            const contentBox = await dashboard.locator('.festim-content').boundingBox();
            expect(menuBox, 'the Ask AI menu must have a box').toBeTruthy();
            expect(contentBox, 'the Results content must have a box').toBeTruthy();
            expect(menuBox!.x).toBeGreaterThanOrEqual(contentBox!.x);
            expect(menuBox!.y).toBeGreaterThanOrEqual(contentBox!.y);
            expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(contentBox!.x + contentBox!.width);
            expect(menuBox!.y + menuBox!.height).toBeLessThanOrEqual(contentBox!.y + contentBox!.height);
            await capture(page, 'festim-ai-menu', dashboard);
            await page.keyboard.press('Escape');
            await expect(askMenu).toBeHidden();
        }

        // Review & Run opens the preflight sheet with every section. Select the
        // FESTIM interpreter so the capture shows the ready state when the
        // environment is available; a missing environment still renders the
        // sections and is reported as such.
        if (wantsCapture('festim-review')) {
            const environment = await selectFestimEnvironment(page);
            if (environment !== undefined) {
                await expect(dashboard.locator('.festim-environment-card .readiness-pill')).toContainText('FESTIM environment ready', {
                    timeout: 180_000
                });
            }
            const reviewTrigger = dashboard.locator('.festim-run-actions button.festim-run-review-button');
            await expect(reviewTrigger).toBeEnabled();
            await reviewTrigger.click();
            const review = page.locator('.festim-run-review-dialog');
            await expect(review).toBeVisible({ timeout: 30_000 });
            await expect(review.locator('.festim-run-review-section')).toHaveCount(11);
            if (environment !== undefined) {
                await expect(review.locator('.festim-run-review-banner')).toContainText(/Ready to run|warnings?/);
                // Collapse the environment details so the image shows the ready
                // summary and the physics sections without a machine path.
                await review.locator('[data-run-review-section="environment"] summary').click();
                await expect(review.locator('[data-run-review-section="environment"]')).not.toHaveAttribute('open', '');
            }
            await capture(page, 'festim-review', review);
            await page.keyboard.press('Escape');
            await expect(review).toBeHidden();
        }
        await page.setViewportSize({ width: 1440, height: 900 });

        // The idle Run monitor sits directly above the Queue and sweep entry points.
        if (wantsCapture('festim-run-monitor')) {
            await page.setViewportSize({ width: 1440, height: 1100 });
            // Closing Review & Run returns focus to its trigger, whose tooltip
            // would otherwise stay open over the workbench header.
            await page.mouse.move(10, 10);
            await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
            const monitor = dashboard.locator('.festim-run-monitor');
            await expect(monitor).toBeVisible();
            await expect(monitor.locator('.festim-run-monitor-phase')).toHaveText('Idle');
            await expect(monitor).toContainText('Run monitor');
            await monitor.evaluate((element) => element.scrollIntoView({ block: 'start' }));
            const sweep = dashboard.locator('.festim-run-queue-actions button.festim-run-sweep-open');
            await expect(sweep).toBeEnabled();
            await expect(sweep).toBeInViewport();
            await capture(page, 'festim-run-monitor', dashboard);
            await page.setViewportSize({ width: 1440, height: 900 });
        }

        // The bundled 3D starter shows CAD ingestion with tagged subdomains.
        // Skip this unrelated, slower creation when a targeted capture does not
        // include the CAD-mesh image.
        if (CAPTURE_ONLY.length === 0 || CAPTURE_ONLY.includes('festim-cad-mesh')) {
            await dashboard.getByRole('button', { name: 'New project' }).click();
            const cadDialog = dashboard.locator('.new-project-dialog');
            await expect(cadDialog).toBeVisible({ timeout: 30_000 });
            await cadDialog.locator('.new-project-card', { hasText: '3D layered component' }).click();
            await expect(cadDialog).toContainText('bundled 3D tetrahedral mesh');
            await cadDialog.getByRole('button', { name: 'Create Project' }).click();
            // The first project's Results render and the mesh materialization can
            // exceed the default expect timeout on a cold workbench.
            await expect(cadDialog).toBeHidden({ timeout: 120_000 });

            const cadMeshTab = dashboard.locator('.festim-tab-bar .festim-tab', { hasText: 'Mesh' });
            await cadMeshTab.click();
            const volumeInput = dashboard.locator('input[aria-label="XDMF volume file"]');
            const facetInput = dashboard.locator('input[aria-label="XDMF facet file"]');
            await expect(volumeInput).toHaveValue(/festim-meshes\/cad-component-3d\/volume\.xdmf$/, { timeout: 30_000 });
            await expect(dashboard).toContainText('armour');
            await expect(dashboard).toContainText('substrate');
            // The coverage capture above may already have dismissed the guide.
            const hideGuide = dashboard.getByRole('button', { name: 'Hide the quick start guide' });
            if (await hideGuide.isVisible().catch(() => false)) {
                await hideGuide.click();
            }
            // Show the supported project-relative form instead of a machine-specific path.
            await volumeInput.fill('festim-meshes/cad-component-3d/volume.xdmf');
            await facetInput.fill('festim-meshes/cad-component-3d/facet.xdmf');
            await dashboard.getByText('From CAD', { exact: true }).scrollIntoViewIfNeeded();
            await dashboard.locator('.festim-content').evaluate((element) => {
                element.scrollTop += 40;
            });
            await capture(page, 'festim-cad-mesh', dashboard);
        }

        expect(severeErrors(errors), `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    } finally {
        if (!existedBefore) {
            fs.rmSync(meshDirectory, { recursive: true, force: true });
            const parent = path.dirname(meshDirectory);
            if (fs.existsSync(parent) && fs.readdirSync(parent).length === 0) {
                fs.rmdirSync(parent);
            }
        }
        // Selecting the FESTIM interpreter persists a workspace preference;
        // keep the capture side-effect free.
        if (settingsBefore !== undefined) {
            fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
            fs.writeFileSync(settingsFile, settingsBefore, 'utf8');
        } else {
            fs.rmSync(settingsFile, { force: true });
        }
    }
});

test('FESTIM OpenFOAM field handoff dialog', async ({ page }) => {
    test.skip(!CAPTURE_ENABLED, 'set NUKE_DOCS_SCREENSHOTS=1 to capture docs screenshots');
    test.skip(!wantsCapture('festim-cfd-handoff'), 'targeted docs capture does not include the CFD handoff image');
    const errors = collectErrors(page);
    await openWorkbench(page);
    await warmQuickOpen(page);
    await closeAllEditors(page);
    await openFileByQuickOpen(page, 'festim-cfd-handoff.nuke-festim');

    const dashboard = page.locator('.festim-widget');
    await expect(dashboard).toBeVisible({ timeout: 30_000 });
    await dashboard.locator('.festim-tab-bar .festim-tab', { hasText: 'Mesh' }).click();
    await expect(dashboard.getByText('From CFD', { exact: true })).toBeVisible();
    await runCommand(page, 'Import OpenFOAM Fields');

    const dialog = dashboard.locator('.festim-cfd-handoff-dialog');
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    // A taller viewport keeps every section in the dialog element capture.
    await page.setViewportSize({ width: 1440, height: 1600 });
    await dialog
        .getByLabel('OpenFOAM case path')
        .fill('../../../extensions/festim-studio/tests/e2e/assets/openfoam-channel/openfoam-channel.foam');
    for (const section of ['Case', 'Mesh', 'Fields', 'Diffusivity', 'Patches', 'Preview']) {
        await expect(dialog.getByRole('heading', { name: new RegExp(`${section}$`) })).toBeVisible();
    }
    await expect(dialog.getByRole('combobox', { name: 'CFD diffusivity material' })).toContainText('Channel material');
    // Capture before Preview (and before Read case) so the docs environment
    // does not need foam2dolfinx.
    await capture(page, 'festim-cfd-handoff', dialog);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await page.setViewportSize({ width: 1440, height: 900 });

    expect(severeErrors(errors), `console/page errors:\n${errors.join('\n')}`).toEqual([]);
});

test('OpenFOAM Studio dashboard', async ({ page }) => {
    test.skip(!CAPTURE_ENABLED, 'set NUKE_DOCS_SCREENSHOTS=1 to capture docs screenshots');
    test.skip(!wantsCapture('openfoam-dashboard'), 'targeted docs capture does not include the OpenFOAM dashboard');
    const errors = collectErrors(page);
    await openWorkbench(page);
    await runCommand(page, 'Open OpenFOAM Studio');

    const dashboard = page.locator('.openfoam-widget.openfoam-dashboard');
    await expect(dashboard).toBeVisible({ timeout: 30_000 });

    // Probe the selected interpreter so the Environment section shows the real
    // state; the capture does not require foamForNuclear or OpenFOAM.
    await dashboard.getByRole('button', { name: 'Check environment' }).click();
    const environment = dashboard.locator('.openfoam-section').filter({
        has: page.locator('.nuke-section-title', { hasText: 'Environment' })
    });
    await expect(environment.locator('.openfoam-env-grid')).toBeVisible({ timeout: 120_000 });
    await expect(dashboard.locator('.openfoam-header-stats .nuke-badge').first()).not.toHaveText('Not checked');

    // Show a project-relative output directory and hide the machine-specific
    // interpreter path so the image documents the workflow, not this checkout.
    await dashboard.getByLabel('Output directory', { exact: true }).fill('openfoam-cases');
    await page.addStyleTag({
        content: '.openfoam-dashboard .openfoam-interpreter { display: none !important; }'
    });

    // Plan a session sweep so the comparison table is visible without running FFN.
    await dashboard.getByLabel('Sweep values', { exact: true }).fill('1, 1.25, 1.5');
    await dashboard.getByRole('button', { name: 'Plan sweep' }).click();
    await expect(dashboard.locator('.openfoam-sweep-table')).toBeVisible();
    await expect(dashboard.locator('.openfoam-sweep-table tbody tr')).toHaveCount(3);

    // The dashboard body scrolls inside the widget; a taller viewport keeps the
    // header and all six sections inside the element capture.
    await page.setViewportSize({ width: 1440, height: 3100 });
    await dashboard.locator('.openfoam-workbench-body').evaluate((element) => {
        element.scrollTop = 0;
    });
    for (const name of ['Environment', 'Guided case', 'Materials & nuclear data', 'Run', 'Results', 'Sweeps & comparison']) {
        await expect(dashboard.locator('.nuke-section-title', { hasText: name })).toBeInViewport();
    }
    await expect(dashboard.getByRole('button', { name: 'From OpenMC…', exact: true })).toBeVisible();
    await expect(dashboard.getByRole('heading', { name: 'Session comparison' })).toBeInViewport();
    await expect(dashboard.locator('.openfoam-sweep-table tbody tr').last()).toBeInViewport();
    await capture(page, 'openfoam-dashboard', dashboard);
    await page.setViewportSize({ width: 1440, height: 900 });

    expect(severeErrors(errors), `console/page errors:\n${errors.join('\n')}`).toEqual([]);
});

test('CAD Mesh for FESTIM options and quality', async ({ page }) => {
    test.skip(!CAPTURE_ENABLED, 'set NUKE_DOCS_SCREENSHOTS=1 to capture docs screenshots');
    const wantsOptions = wantsCapture('cad-mesh-for-festim');
    const wantsQuality = wantsCapture('cad-mesh-quality');
    test.skip(!wantsOptions && !wantsQuality, 'targeted docs capture does not include the CAD mesh images');
    test.setTimeout(900_000);
    const errors = collectErrors(page);
    const workDir = path.resolve('festim-cad-mesh-options-docs');
    const stem = 'named-surfaces-tile';
    const cadSource = path.resolve('tests/ui/fixtures/cad-named-surfaces.nuke-cad');
    const regionsSource = path.resolve('tests/ui/fixtures/cad-named-surfaces.regions.json');
    const settingsFile = path.resolve('.nuke-ide', 'settings.json');
    const settingsBefore = fs.existsSync(settingsFile) ? fs.readFileSync(settingsFile, 'utf8') : undefined;
    fs.rmSync(workDir, { recursive: true, force: true });
    fs.mkdirSync(workDir, { recursive: true });
    fs.copyFileSync(cadSource, path.join(workDir, `${stem}.nuke-cad`));
    fs.copyFileSync(regionsSource, path.join(workDir, `${stem}.regions.json`));
    try {
        await openWorkbench(page);
        // The dashboard claims the Nuke Core status-bar entry used to pick the
        // CAD interpreter; closing it keeps the selected environment.
        await runCommand(page, 'FESTIM/View: Open FESTIM Dashboard');
        const dashboard = page.locator('.festim-widget');
        await expect(dashboard).toBeVisible({ timeout: 30_000 });
        await selectCadEnvironment(page);
        await warmQuickOpen(page);
        await closeAllEditors(page);
        await openFileByQuickOpen(page, `${stem}.nuke-cad`);

        const viewport = page.locator('.cad-viewport').first();
        await expect(viewport).toBeVisible({ timeout: 60_000 });
        await expect(page.locator('.nuke-loading-overlay')).toHaveCount(0, { timeout: 240_000 });
        const errorBanner = viewport.locator('.cad-viewport-error-banner');
        if (await errorBanner.isVisible().catch(() => false)) {
            test.skip(true, `CAD backend unavailable: ${((await errorBanner.textContent()) ?? '').trim().slice(0, 200)}`);
        }

        await runCommand(page, 'Mesh for FESTIM (XDMF)');
        const options = page.locator('.cad-mesh-for-festim-dialog');
        await expect(options).toBeVisible({ timeout: 30_000 });
        await expect(options).toContainText('Sizes are in cm');
        await expect(options.getByLabel('Target size', { exact: true })).toBeVisible();
        await expect(options.getByLabel('Mesh size for first_wall_tile')).toBeVisible();
        await options.getByLabel('Target size', { exact: true }).fill('2.5');
        await options.getByLabel('Mesh size for first_wall_tile').fill('1.5');
        await capture(page, 'cad-mesh-for-festim', options);

        if (!wantsQuality) {
            await options.getByRole('button', { name: 'Cancel' }).click();
            await expect(options).toBeHidden();
        } else {
            await options.getByRole('button', { name: 'Mesh', exact: true }).click();
            await expect(options).toBeHidden();
            const quality = page.locator('.cad-mesh-quality-dialog');
            await expect(quality).toBeVisible({ timeout: 300_000 });
            for (const label of ['Elements', 'Nodes', 'Blocks', 'Sidesets', 'Min dihedral', 'Max aspect ratio']) {
                await expect(quality).toContainText(label);
            }
            await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
            await capture(page, 'cad-mesh-quality', quality);

            // Cancel the handoff; the capture only needs the review dialog.
            await quality.getByRole('button', { name: 'Cancel' }).click();
            await expect(quality).toBeHidden();
        }
    } finally {
        fs.rmSync(workDir, { recursive: true, force: true });
        for (const file of fs.readdirSync('.')) {
            if (file.startsWith(`${stem}-`) && file.endsWith('.nuke-festim')) {
                fs.rmSync(file, { force: true });
            }
        }
        if (settingsBefore !== undefined) {
            fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
            fs.writeFileSync(settingsFile, settingsBefore, 'utf8');
        } else {
            fs.rmSync(settingsFile, { force: true });
        }
    }
    expect(severeErrors(errors), `console/page errors:\n${errors.join('\n')}`).toEqual([]);
});

test('Visualizer field probe dialog', async ({ page }) => {
    test.skip(!CAPTURE_ENABLED, 'set NUKE_DOCS_SCREENSHOTS=1 to capture docs screenshots');
    test.skip(!wantsCapture('visualizer-field-probe'), 'targeted docs capture does not include the field probe');
    const errors = collectErrors(page);
    await openWorkbench(page);
    await warmQuickOpen(page);
    await closeAllEditors(page);
    await openFileByQuickOpen(page, 'field-series.xdmf');

    const viewer = page.locator('.openmc-output-viewer-container').first();
    await expect(viewer).toBeVisible({ timeout: 60_000 });
    const canvas = viewer.locator('.openmc-output-viewer-viewarea canvas');
    const conversionError = viewer.locator('.openmc-output-viewer-status.error');
    await expect(canvas.or(conversionError)).toBeVisible({ timeout: 120_000 });
    if (await conversionError.isVisible()) {
        test.skip(true, `field-series backend unavailable: ${((await conversionError.textContent()) ?? '').trim().slice(0, 240)}`);
    }

    const probe = viewer.getByRole('button', { name: 'Probe field values' });
    await expect(probe).toBeVisible({ timeout: 120_000 });
    await probe.click();
    const dialog = viewer.locator('.field-probe-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('Field probe', { exact: true })).toBeVisible();

    // Probe a known node so the table shows full-resolution values at every
    // exported time instead of an empty form.
    await dialog.locator('.field-probe-x').fill('1');
    await dialog.locator('.field-probe-y').fill('0');
    await dialog.locator('.field-probe-z').fill('0');
    await dialog.getByRole('button', { name: 'Run probe' }).click();
    const table = dialog.locator('.field-probe-table');
    await expect(table).toBeVisible({ timeout: 120_000 });
    await expect(table.locator('tbody tr').first()).toContainText('0.2');
    await expect(table.getByText('t=0.5', { exact: true })).toBeVisible();
    await capture(page, 'visualizer-field-probe', dialog);

    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();

    expect(severeErrors(errors), `console/page errors:\n${errors.join('\n')}`).toEqual([]);
});

test.afterAll(() => {
    if (!CAPTURE_ENABLED || !REQUIRE_ALL_CAPTURES) {
        return;
    }
    const missing = manifest.screenshots.map((entry) => entry.id).filter((id) => !captured.has(id));
    expect(missing, `docs/screenshots.json ids that were never captured: ${missing.join(', ')}`).toEqual([]);
});
