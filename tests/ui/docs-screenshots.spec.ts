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
import {
    OPENFOAM_STATE_SCHEMA_VERSION,
    createDefaultOpenFOAMState
} from '../../extensions/openfoam-studio/src/common/openfoam-state-schema';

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
    return errors.filter(
        (error) =>
            !error.includes('l10n') &&
            !error.includes('localization bundles') &&
            !error.includes('INVALID tab') &&
            !(
                error.includes('plugin-host ERROR') &&
                error.includes('DeprecationWarning') &&
                (error.includes('[DEP0205]') || error.includes('[DEP0040]'))
            )
    );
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
    endAt?: Locator;
}

function wantsCapture(id: string): boolean {
    return CAPTURE_ONLY.length === 0 || CAPTURE_ONLY.includes(id);
}

/** Wait until the Environment toolchain summary has finished its bounded discovery. */
async function waitForToolchainSummary(dashboard: Locator): Promise<void> {
    const summary = dashboard.locator('[data-openfoam-toolchain-summary]');
    await expect(summary).toBeVisible();
    await expect(summary).toHaveAttribute('aria-busy', 'false', { timeout: 30_000 });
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
        if (options?.endAt !== undefined) {
            const box = await target.boundingBox();
            const end = await options.endAt.boundingBox();
            if (!box || !end || end.y + end.height > box.y + box.height) {
                throw new Error(`The content for '${id}' does not fit the capture viewport.`);
            }
            await page.screenshot({
                path: output,
                clip: { x: box.x, y: box.y, width: box.width, height: Math.min(box.height, end.y + end.height - box.y + 14) },
                animations: 'disabled',
                caret: 'hide'
            });
        } else {
            await target.screenshot({
                path: output,
                animations: 'disabled',
                caret: 'hide',
                mask: options?.mask,
                maskColor: '#fdfcf9'
            });
        }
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

    test('Notebook Workbench default interface', async ({ page }) => {
        test.skip(!CAPTURE_ENABLED, 'set NUKE_DOCS_SCREENSHOTS=1 to capture docs screenshots');
        test.skip(!wantsCapture('notebook-workbench'), 'targeted docs capture does not include the Notebook Workbench image');
        const errors = collectErrors(page);
        await openWorkbench(page);
        await warmQuickOpen(page);
        await closeAllEditors(page);
        await openFileByQuickOpen(page, 'parameterized-shielding-study.ipynb');
        const notebook = page.locator('.theia-notebook-main-container:visible').first();
        await expect(notebook).toBeVisible({ timeout: 60_000 });
        await expect(notebook.locator('.nuke-notebook-workbench-toolbar')).toBeVisible({ timeout: 30_000 });
        await expect(notebook.locator('.nuke-notebook-workbench-outline-pane')).toBeVisible({ timeout: 30_000 });
        await expect(notebook.locator('.nuke-notebook-workbench-inspector-pane')).toBeVisible({ timeout: 30_000 });
        await expect(notebook.locator('.theia-notebook-cell')).toHaveCount(5);
        await dismissNotifications(page);
        // The default native notebook runtime has no onboarding warning before a kernel is selected.
        await expect(notebook.locator('.nuke-notebook-workbench-runtime')).toHaveCount(0);
        await expect(notebook.locator('.nuke-notebook-workbench-runtime-warning')).toHaveCount(0);
        await capture(page, 'notebook-workbench', notebook);
        expect(severeErrors(errors), `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    });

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
        await capture(page, 'cad-templates', viewport.locator('.cad-template-dialog'));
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
        // Draw with snapping off so the vertices land exactly on the click
        // coordinates; the snap toggle is restored before the capture.
        const snapToggle = viewport.getByRole('button', { name: 'Snapping', exact: true });
        await snapToggle.click();
        await page.keyboard.press('r');
        await page.mouse.click(viewportBox.x + 560, viewportBox.y + 390);
        const guide = viewport.locator('.cad-sketch-status-line').getByRole('status');
        await expect(guide).toContainText('Click the opposite corner');
        await page.mouse.click(viewportBox.x + 820, viewportBox.y + 560);
        await expect(guide).toContainText('Click the first corner');
        await snapToggle.click();
        await page.keyboard.press('s');
        await page.mouse.click(viewportBox.x + 690, viewportBox.y + 390);
        await expect(viewport.getByRole('group', { name: 'Suggested constraints' })).toContainText('Length');
        await page.mouse.move(10, 10);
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
    // The canvas can still show a placeholder before the first build starts.
    await expect(viewport.locator('.cad-viewport-explode input[type=range]')).toBeVisible({ timeout: 120_000 });
    await expect(viewport.locator('.nuke-loading-overlay')).toBeHidden({ timeout: 180_000 });
    const errorBanner = viewport.locator('.cad-viewport-error-banner');
    await expect(errorBanner).toBeHidden({ timeout: 30_000 });
    await expect(viewport.locator('canvas').first()).toBeVisible({ timeout: 30_000 });

    if (!(await page.locator('.cad-feature-tree-panel').first().isVisible())) {
        await runCommand(page, 'Open Feature Tree');
    }
    const tree = page.locator('.cad-feature-tree-panel').first();
    await expect(tree).toBeVisible({ timeout: 30_000 });
    const firstFeature = tree.locator('.feature-tree-row.feature.status-built').first();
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

        // Template picker with the blank card and all twelve starters. A taller
        // viewport keeps every card in the element screenshot.
        await page.setViewportSize({ width: 1440, height: 1400 });
        await dashboard.getByRole('button', { name: 'New project' }).click();
        const dialog = dashboard.locator('.new-project-dialog');
        await expect(dialog).toBeVisible({ timeout: 30_000 });
        await expect(dialog.locator('.new-project-card')).toHaveCount(13);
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

test('OpenFOAM Studio custom case setup', async ({ page }) => {
    test.skip(!CAPTURE_ENABLED || !wantsCapture('openfoam-custom-draft'), 'capture the custom case setup');
    test.setTimeout(300_000);
    const errors = collectErrors(page);
    await openWorkbench(page);
    await runCommand(page, 'Open OpenFOAM Studio');
    await page.setViewportSize({ width: 1440, height: 2600 });
    const dashboard = page.locator('.openfoam-widget.openfoam-dashboard');
    await dashboard.locator('.openfoam-landing').getByRole('button', { name: 'New project', exact: true }).click();
    const picker = dashboard.locator('.openfoam-new-project-dialog');
    await picker.getByLabel('Project name', { exact: true }).fill('Heated-channel');
    await picker.getByRole('button', { name: 'Create Project' }).click();
    await waitForToolchainSummary(dashboard);
    await dashboard.getByRole('button', { name: 'Use heated channel defaults' }).click();
    await expect(dashboard.getByRole('combobox', { name: 'Custom solver' })).toContainText('buoyantPimpleFoam');
    await expect(dashboard.getByText('Build and check mesh', { exact: true })).toBeVisible();
    await expect(dashboard.locator('.openfoam-action-readiness')).toContainText('Build mesh · Ready');
    await expect(dashboard.getByText('Runtime details', { exact: true })).toBeVisible({ timeout: 60_000 });
    // Keep the runtime labels while shortening machine-specific path prefixes.
    await dashboard.locator('.openfoam-action-readiness code').evaluateAll((paths) => {
        for (const element of paths) {
            const text = element.textContent ?? '';
            if (text.startsWith('/')) {
                element.textContent = '…/' + text.split('/').slice(-3).join('/');
            }
        }
    });
    await page.mouse.click(10, 10);
    await capture(page, 'openfoam-custom-draft', dashboard, { endAt: dashboard.locator('.openfoam-section').last() });
    expect(severeErrors(errors)).toEqual([]);
});

test('OpenFOAM Studio solid cover setup', async ({ page }) => {
    test.skip(!CAPTURE_ENABLED || !wantsCapture('openfoam-solid-cover'), 'capture the solid cover setup');
    test.setTimeout(300_000);
    const errors = collectErrors(page);
    await openWorkbench(page);
    await runCommand(page, 'Open OpenFOAM Studio');
    await page.setViewportSize({ width: 920, height: 1500 });
    const dashboard = page.locator('.openfoam-widget.openfoam-dashboard');
    await dashboard.locator('.openfoam-landing').getByRole('button', { name: 'New project', exact: true }).click();
    const picker = dashboard.locator('.openfoam-new-project-dialog');
    await picker.getByLabel('Project name', { exact: true }).fill('Fluid-Solid-Channel');
    await picker.getByRole('button', { name: 'Create Project' }).click();
    await waitForToolchainSummary(dashboard);
    await dashboard.getByRole('combobox', { name: 'Custom solver' }).click();
    await page.getByRole('option', { name: /Conjugate fluid–solid heat transfer/ }).click();
    await dashboard.getByRole('button', { name: 'Use fluid–solid channel defaults' }).click();
    const cover = dashboard.locator('.openfoam-section').filter({ has: page.locator('.nuke-section-title', { hasText: 'Solid cover' }) });
    await expect(cover.getByLabel('Exterior solid temperature (K)')).toHaveValue('330');
    await page.mouse.click(10, 10);
    await capture(page, 'openfoam-solid-cover', cover);
    expect(severeErrors(errors)).toEqual([]);
});

test('OpenFOAM Studio dashboard', async ({ page }) => {
    test.skip(!CAPTURE_ENABLED, 'set NUKE_DOCS_SCREENSHOTS=1 to capture docs screenshots');
    test.setTimeout(600_000);
    page.setDefaultTimeout(30_000);
    const wanted = [
        'openfoam-landing',
        'openfoam-dashboard',
        'openfoam-environment',
        'openfoam-new-project',
        'openfoam-sweeps',
        'openfoam-results',
        'openfoam-field-difference',
        'openfoam-nukeai'
    ].some((id) => wantsCapture(id));
    test.skip(!wanted, 'targeted docs capture does not include the OpenFOAM dashboard');
    const errors = collectErrors(page);
    await openWorkbench(page);
    await runCommand(page, 'Open OpenFOAM Studio');

    const dashboard = page.locator('.openfoam-widget.openfoam-dashboard');
    await expect(dashboard).toBeVisible({ timeout: 30_000 });

    // Empty-workspace landing page before any project exists.
    await expect(dashboard.locator('.openfoam-landing')).toBeVisible();
    if (wantsCapture('openfoam-landing')) {
        await page.setViewportSize({ width: 1440, height: 1320 });
        await dashboard.locator('.openfoam-reference-library > summary').click();
        await expect(dashboard.locator('.openfoam-reference-card').first()).toBeVisible();
        await page.mouse.move(10, 10);
        await capture(page, 'openfoam-landing', dashboard, { endAt: dashboard.locator('.openfoam-landing-gallery') });
    }
    await dashboard.locator('.openfoam-landing-gallery .openfoam-starter-card').filter({ hasText: 'Guided 1D reactor slab' }).click();
    await expect(dashboard.locator('.openfoam-tab-bar')).toBeVisible();
    await waitForToolchainSummary(dashboard);

    const environmentStatus = dashboard.locator('.openfoam-stat', { hasText: 'Environment' }).locator('.openfoam-stat-value');
    await dashboard.getByRole('button', { name: 'Check again' }).click();
    await expect(dashboard.locator('.openfoam-env-checklist')).toBeVisible();
    await expect(environmentStatus).toHaveText('Ready', { timeout: 60_000 });
    await expect(dashboard.getByRole('button', { name: 'Check again' })).toHaveAttribute('aria-busy', 'false');

    // Hide the machine-specific interpreter path so the image documents the
    // workflow, not this checkout.
    await page.addStyleTag({
        content: '.openfoam-dashboard .openfoam-interpreter { display: none !important; }'
    });
    // Keep the docs image free of machine-specific absolute paths.
    await dashboard
        .locator('.openfoam-env-row', { hasText: 'Python environment' })
        .locator('.openfoam-env-row-value')
        .evaluate((element) => (element.textContent = 'nuke (selected)'));
    await dashboard
        .locator('.openfoam-runtime-fact', { hasText: 'Project Python' })
        .locator('code')
        .evaluate((element) => (element.textContent = 'nuke (selected)'));
    await dashboard
        .locator('.openfoam-runtime-fact', { hasText: 'OpenFOAM source' })
        .locator('code')
        .evaluate((element) => {
            const value = element.textContent ?? '';
            if (value.startsWith('/')) {
                element.textContent = '…/' + value.split('/').slice(-3).join('/');
            }
        });
    await page.setViewportSize({ width: 1440, height: 1400 });
    const checklist = dashboard.locator('.openfoam-environment-checklist');
    if ((await checklist.getAttribute('open')) === null) {
        await checklist.locator('summary').first().click();
    }
    await dashboard.locator('.openfoam-tab-panel').evaluate((element) => (element.scrollTop = 0));
    await capture(page, 'openfoam-environment', dashboard, { endAt: checklist });

    // Case tab: collapse the environment checklist so the guide and guided
    // form are the focus. The environment capture above keeps it open.
    await dashboard.locator('.openfoam-environment-checklist > summary').click();
    await page.getByRole('tab', { name: 'Case', exact: true }).click();
    await page.setViewportSize({ width: 1440, height: 2000 });
    await dashboard.locator('.openfoam-tab-panel').evaluate((element) => (element.scrollTop = 0));
    if (wantsCapture('openfoam-dashboard')) {
        await dashboard.getByLabel('Output directory', { exact: true }).evaluate((input: HTMLInputElement) => {
            input.value = 'openfoam-cases';
        });
    }
    await capture(page, 'openfoam-dashboard', dashboard, {
        endAt: dashboard
            .locator('.openfoam-section')
            .filter({ has: page.getByRole('heading', { name: 'Guided case parameters', exact: true }) })
    });

    // Header Ask AI menu resolved from the published dashboard context. The
    // popup sits below the header trigger; capture it over the Case tab.
    if (wantsCapture('openfoam-nukeai')) {
        const askTrigger = dashboard.getByRole('button', { name: 'Ask AI about this case', exact: true });
        await expect(askTrigger).toBeVisible({ timeout: 60_000 });
        await askTrigger.click();
        const askMenu = page.locator('.nuke-ask-ai-menu-popup');
        await expect(askMenu).toBeVisible();
        await expect(askMenu).toHaveAttribute('role', 'menu');
        await expect(askMenu.getByRole('menuitem')).toHaveCount(8);
        await page.mouse.move(10, 10);
        await page.setViewportSize({ width: 1440, height: 1400 });
        await dashboard.locator('.openfoam-tab-panel').evaluate((element) => (element.scrollTop = 0));
        await capture(page, 'openfoam-nukeai', dashboard, { endAt: askMenu });
        await page.keyboard.press('Escape');
        await expect(askMenu).toBeHidden();
    }

    // New Project opens the template picker from the project header.
    await dashboard.getByRole('button', { name: 'New project', exact: true }).click();
    const picker = page.locator('.openfoam-new-project-dialog');
    await expect(picker).toBeVisible({ timeout: 30_000 });
    await page.setViewportSize({ width: 1440, height: 1100 });
    await capture(page, 'openfoam-new-project', picker);
    await picker.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(picker).toBeHidden();

    // Save a real three-variant plan through the UI without starting the solver.
    if (wantsCapture('openfoam-sweeps')) {
        const directory = fs.mkdtempSync(path.resolve('openfoam-docs-sweep-'));
        const projectFile = path.join(directory, 'docs-sweep.nuke-openfoam');
        try {
            const state = createDefaultOpenFOAMState();
            state.metadata.name = 'Guided slab sweep';
            fs.writeFileSync(projectFile, JSON.stringify({ version: OPENFOAM_STATE_SCHEMA_VERSION, state }, null, 2), 'utf8');
            await openFileByQuickOpen(page, path.basename(projectFile));
            await expect(dashboard.locator('.openfoam-header-title-text')).toContainText('Guided slab sweep');
            await page.getByRole('tab', { name: 'Sweeps', exact: true }).click();
            await dashboard.getByLabel('Sweep values', { exact: true }).fill('1, 1.25, 1.5');
            await dashboard.getByRole('button', { name: 'Plan sweep' }).click();
            await dashboard.getByRole('button', { name: 'Save sweep' }).click();
            await expect(dashboard.getByRole('button', { name: 'Run sweep' })).toBeEnabled();
            await expect(dashboard.locator('.openfoam-sweep-table tbody tr')).toHaveCount(3);
            await page.setViewportSize({ width: 1440, height: 1100 });
            await dashboard.locator('.openfoam-tab-panel').evaluate((element) => (element.scrollTop = 0));
            await capture(page, 'openfoam-sweeps', dashboard, {
                endAt: dashboard
                    .locator('.openfoam-section')
                    .filter({ has: page.getByRole('heading', { name: 'Sweep comparison', exact: true }) })
            });
        } finally {
            fs.rmSync(directory, { recursive: true, force: true });
        }
    }
    await page.setViewportSize({ width: 1440, height: 900 });

    // Results: summarize the committed fixture case through the Python bridge.
    // The log and CSV are committed, so the capture needs Python but neither
    // foamForNuclear nor OpenFOAM.
    if (wantsCapture('openfoam-results')) {
        const projectDirectory = path.resolve('openfoam-cases');
        const projectFile = path.join(projectDirectory, 'docs-results.nuke-openfoam');
        const caseDirectory = path.resolve('tests/ui/fixtures/openfoam-results-case');
        try {
            fs.mkdirSync(projectDirectory, { recursive: true });
            const state = createDefaultOpenFOAMState();
            state.metadata.name = 'FFN slab results';
            state.artifacts = { projectFile, caseDirectory };
            fs.writeFileSync(projectFile, JSON.stringify({ version: OPENFOAM_STATE_SCHEMA_VERSION, state }, null, 2), 'utf8');
            await page.waitForTimeout(500);
            await openFileByQuickOpen(page, path.basename(projectFile));
            await expect(dashboard.locator('.openfoam-header-title-text')).toContainText('FFN slab results');
            await page.getByRole('tab', { name: 'Results', exact: true }).click();
            const resultsPanel = page.locator('.openfoam-tab-panel');
            await resultsPanel.getByRole('button', { name: 'Summarize results', exact: true }).click();
            await expect(dashboard.locator('.openfoam-metrics')).toBeVisible({ timeout: 180_000 });
            await expect(dashboard.locator('.openfoam-metric-value').first()).toContainText('0.99736');
            await expect(dashboard.locator('.openfoam-artifact-list').first()).toBeVisible();
            // Keep the docs image free of machine-specific checkout paths.
            await page.addStyleTag({
                content: '.openfoam-dashboard .openfoam-artifact-dir { display: none !important; }'
            });
            await page.setViewportSize({ width: 1440, height: 1600 });
            await dashboard.locator('.openfoam-tab-panel').evaluate((element) => (element.scrollTop = 0));
            await capture(page, 'openfoam-results', dashboard, {
                endAt: dashboard.locator('.openfoam-section').filter({ has: page.getByRole('heading', { name: 'Report', exact: true }) })
            });
        } finally {
            fs.rmSync(projectFile, { force: true });
            if (fs.existsSync(projectDirectory) && fs.readdirSync(projectDirectory).length === 0) {
                fs.rmdirSync(projectDirectory);
            }
        }
    }

    expect(severeErrors(errors), `console/page errors:\n${errors.join('\n')}`).toEqual([]);
});

test('OpenFOAM Studio saved run fields', async ({ page }) => {
    test.skip(
        !CAPTURE_ENABLED ||
            (!wantsCapture('openfoam-fields') && !wantsCapture('openfoam-model-metrics') && !wantsCapture('openfoam-field-difference')),
        'targeted docs capture does not include saved OpenFOAM results'
    );
    test.setTimeout(300_000);
    const directory = fs.mkdtempSync(path.resolve('openfoam-docs-fields-'));
    const errors = collectErrors(page);
    try {
        await openWorkbench(page);
        await runCommand(page, 'Open OpenFOAM Studio');
        const dashboard = page.locator('.openfoam-widget.openfoam-dashboard');
        await dashboard.locator('.openfoam-landing-gallery .openfoam-starter-card').filter({ hasText: '2D FFTF core' }).click();
        const casePanel = dashboard.getByRole('tabpanel');
        const check = casePanel.getByRole('button', { name: 'Check again', exact: true });
        await check.click();
        await expect(check).toHaveAttribute('aria-busy', 'false', { timeout: 60_000 });
        await expect(dashboard.locator('.openfoam-stat', { hasText: 'Environment' })).toContainText('Ready');
        await casePanel.getByLabel('Output directory', { exact: true }).fill(directory);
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
        await dashboard.getByRole('tab', { name: 'Run', exact: true }).click();
        await dashboard.getByRole('tabpanel').getByRole('button', { name: 'Run case', exact: true }).last().click();
        await expect(
            page
                .locator('.theia-notifications-overlay')
                .getByText(/GeN-Foam finished/)
                .first()
        ).toBeVisible({ timeout: 60_000 });
        await dashboard.getByRole('tab', { name: 'Results', exact: true }).click();
        await dashboard.getByRole('tablist', { name: 'Results views' }).getByRole('tab', { name: 'Fields', exact: true }).click();
        const fields = dashboard
            .locator('.openfoam-section')
            .filter({ has: page.getByRole('heading', { name: 'Saved run fields', exact: true }) });
        await expect(fields.getByRole('combobox', { name: 'Field time' })).toContainText('0.1 s');
        await expect(fields.getByRole('button', { name: 'Open in viewer', exact: true })).toBeEnabled();
        await expect(fields.getByRole('button', { name: 'Open run in Visualizer', exact: true })).toBeEnabled();
        await page.setViewportSize({ width: 1440, height: 1100 });
        await dashboard.locator('.openfoam-tab-panel').evaluate((element) => (element.scrollTop = 0));
        await page.mouse.move(10, 10);
        await capture(page, 'openfoam-fields', dashboard, { endAt: fields });
        if (wantsCapture('openfoam-model-metrics') || wantsCapture('openfoam-field-difference')) {
            await dashboard.getByRole('tab', { name: 'Case', exact: true }).click();
            await casePanel.getByLabel('Coolant inlet temperature (K)', { exact: true }).fill('643.15');
            await dashboard.getByRole('button', { name: 'Save project', exact: true }).click();
            await expect(page.locator('.theia-notifications-overlay').getByText('Saved ffn-fftf.nuke-openfoam.').first()).toBeVisible();
            await dashboard.getByRole('tab', { name: 'Run', exact: true }).click();
            await dashboard.getByRole('tabpanel').getByRole('button', { name: 'Run case', exact: true }).last().click();
            await expect(
                page
                    .locator('.theia-notifications-overlay')
                    .getByText(/GeN-Foam finished/)
                    .first()
            ).toBeVisible({ timeout: 60_000 });
            await dashboard.getByRole('tab', { name: 'Results', exact: true }).click();
            await dashboard.getByRole('tablist', { name: 'Results views' }).getByRole('tab', { name: 'Overview', exact: true }).click();
            const metrics = dashboard
                .locator('.openfoam-section')
                .filter({ has: page.getByRole('heading', { name: 'FFTF coolant and power', exact: true }) });
            await expect(metrics.getByRole('row', { name: /^Coolant inlet temperature/ })).toContainText('643.15');
            await metrics.getByRole('combobox', { name: 'Reference run' }).click();
            await page.getByRole('option').last().click({ timeout: 10_000 });
            await expect(metrics.getByRole('columnheader', { name: 'Reference run · 0.1 s' })).toBeVisible();
            await expect(metrics.getByRole('row', { name: /^Coolant inlet temperature/ })).toContainText('633.15');
            await page.setViewportSize({ width: 1440, height: 1600 });
            await dashboard.locator('.openfoam-tab-panel').evaluate((element) => (element.scrollTop = 0));
            await page.mouse.move(10, 10);
            await capture(page, 'openfoam-model-metrics', dashboard, { endAt: metrics });
        }
        if (wantsCapture('openfoam-field-difference')) {
            await dashboard.getByRole('tablist', { name: 'Results views' }).getByRole('tab', { name: 'Fields', exact: true }).click();
            const fieldsSection = dashboard
                .locator('.openfoam-section')
                .filter({ has: page.getByRole('heading', { name: 'Saved run fields', exact: true }) });
            await fieldsSection.getByRole('button', { name: 'Compare with saved attempt' }).click();
            const otherAttempt = page.locator('.quick-input-widget input');
            await expect(otherAttempt).toBeVisible();
            await otherAttempt.press('Enter');
            const left = page
                .locator('.nuke-native-field-series')
                .filter({ has: page.locator('.nuke-viewer-comparison-badge').getByText('A', { exact: true }) });
            await expect(left).toContainText('Exported mesh and cell order match.', { timeout: 60_000 });
            await left.getByRole('button', { name: 'Show field difference (current minus reference)' }).click();
            await expect(left.locator('.nuke-view-badge-text')).toContainText('Difference', { timeout: 60_000 });
            await page.setViewportSize({ width: 1440, height: 1100 });
            await page.mouse.move(10, 10);
            await capture(page, 'openfoam-field-difference');
        }
        expect(severeErrors(errors), `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    } finally {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

test('OpenFOAM Studio run monitor from a committed attempt fixture', async ({ page }) => {
    test.skip(!CAPTURE_ENABLED || !wantsCapture('openfoam-run-monitor'), 'capture the OpenFOAM run monitor');
    test.setTimeout(300_000);
    const errors = collectErrors(page);
    await openWorkbench(page);
    await page.setViewportSize({ width: 1440, height: 1600 });
    await openFileByQuickOpen(page, 'openfoam-monitor.nuke-openfoam');
    const dashboard = page.locator('.openfoam-widget.openfoam-dashboard');
    await expect(dashboard.locator('.openfoam-header-title-text')).toContainText('Channel run monitor', { timeout: 30_000 });

    await runCommand(page, 'Open OpenFOAM Run Monitor');
    const monitor = page.locator('.openfoam-run-monitor-widget');
    await expect(monitor).toBeVisible({ timeout: 30_000 });
    await expect(monitor.getByRole('heading', { name: 'Residuals', exact: true })).toBeVisible();
    await expect(monitor.locator('.openfoam-run-monitor-svg').first()).toBeVisible({ timeout: 60_000 });
    await expect(monitor.locator('.openfoam-run-monitor-svg')).toHaveCount(2, { timeout: 60_000 });
    await expect(monitor).toContainText('Ux');
    await expect(monitor).toContainText('Courant max');

    // Widen the right dock so the attempt controls, legend, and both charts
    // fit one readable capture without truncating a series label.
    const dockStart = (await monitor.boundingBox())?.x;
    const handles = page.locator('.lm-SplitPanel-handle');
    const handleCount = await handles.count();
    for (let index = 0; dockStart !== undefined && index < handleCount; index += 1) {
        const handle = handles.nth(index);
        const box = await handle.boundingBox();
        if (box !== null && box.height > 400 && Math.abs(box.x + box.width - dockStart) < 8) {
            await page.mouse.move(box.x + box.width / 2, box.y + 200);
            await page.mouse.down();
            await page.mouse.move(box.x - 260, box.y + 200, { steps: 8 });
            await page.mouse.up();
            break;
        }
    }
    await monitor.locator('.openfoam-run-monitor-widget-body').evaluate((element) => (element.scrollTop = 0));
    await page.mouse.move(10, 10);
    await capture(page, 'openfoam-run-monitor', monitor);

    await runCommand(page, 'Open OpenFOAM Results Outline');
    const outline = page.locator('.openfoam-results-outline-widget');
    await expect(outline).toBeVisible({ timeout: 30_000 });
    await expect(outline).toContainText('Channel outlet');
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

test('Visualizer VMEC equilibrium viewer', async ({ page }) => {
    test.skip(!CAPTURE_ENABLED, 'set NUKE_DOCS_SCREENSHOTS=1 to capture docs screenshots');
    test.skip(
        !['visualizer-wout', 'visualizer-wout-narrow', 'visualizer-wout-error'].some(wantsCapture),
        'targeted docs capture does not include the VMEC viewer'
    );
    const errors = collectErrors(page);
    await page.setViewportSize({ width: 1440, height: 1200 });
    await openWorkbench(page);
    await warmQuickOpen(page);
    await closeAllEditors(page);
    await openFileByQuickOpen(page, 'wout_three_period.nc');

    const viewer = page.locator('.openmc-output-viewer-container.wout-viewer').first();
    await expect(viewer).toBeVisible({ timeout: 60_000 });
    const error = viewer.locator('.openmc-output-viewer-status.error');
    await expect(viewer.locator('.openmc-output-viewer-viewarea canvas').or(error)).toBeVisible({ timeout: 120_000 });
    if (await error.isVisible()) {
        test.skip(true, `VMEC backend unavailable: ${((await error.textContent()) ?? '').trim().slice(0, 240)}`);
    }
    await expect(viewer.locator('.wout-contour-curve')).toHaveCount(4, { timeout: 30_000 });
    await viewer.getByRole('button', { name: '30°', exact: true }).click();
    await viewer.getByRole('button', { name: /Level 3/ }).click();
    await expect(viewer.locator('.wout-section-label')).toHaveText(/Section\s+30\s*°/, { timeout: 15_000 });
    await expect(viewer.locator('.wout-profile-presf strong')).toHaveText('50000');
    await expect(viewer.locator('.wout-coordinates-details')).not.toHaveAttribute('open');
    await page.mouse.move(5, 5);
    await capture(page, 'visualizer-wout', viewer);

    await page.setViewportSize({ width: 760, height: 1160 });
    await expect(viewer.locator('.openmc-output-viewer-viewarea canvas')).toBeVisible({ timeout: 30_000 });
    await capture(page, 'visualizer-wout-narrow', viewer);
    await page.setViewportSize({ width: 1440, height: 900 });

    await closeAllEditors(page);
    await openFileByQuickOpen(page, 'wout_asymmetric.nc');
    const failed = page
        .locator('.openmc-output-viewer-container.wout-viewer')
        .filter({ has: page.locator('.wout-source-name', { hasText: 'wout_asymmetric.nc' }) })
        .last();
    await expect(failed.locator('.openmc-output-viewer-status.error')).toBeVisible({ timeout: 120_000 });
    await capture(page, 'visualizer-wout-error', failed);
    expect(severeErrors(errors), `console/page errors:\n${errors.join('\n')}`).toEqual([]);
});

test.afterAll(() => {
    if (!CAPTURE_ENABLED || !REQUIRE_ALL_CAPTURES) {
        return;
    }
    const missing = manifest.screenshots.map((entry) => entry.id).filter((id) => !captured.has(id));
    expect(missing, `docs/screenshots.json ids that were never captured: ${missing.join(', ')}`).toEqual([]);
});
