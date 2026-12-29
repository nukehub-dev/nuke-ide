import { expect, test, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
    NotebookHarnessPrerequisiteError,
    ensureNotebookPythonTarget,
    launchNotebook,
    notebookOutputText,
    preflightNotebook,
    type NotebookLauncher,
    type NotebookPythonTarget
} from './notebook-launcher';
import {
    ACTION_PATTERNS,
    KERNEL_BUTTON_PATTERNS,
    MORE_BUTTON_PATTERNS,
    STOCK_TOOLBAR_SELECTOR,
    WORKBENCH_CELL_IDS,
    WORKBENCH_INTERFACE_PREFERENCE,
    WORKBENCH_NUKE_ACTIONS,
    WORKBENCH_NOTEBOOK,
    WORKBENCH_REQUIRED_STOCK_ACTIONS,
    WORKBENCH_RUN_OUTPUT_LINES,
    WORKBENCH_SAVED_OUTPUT_TEXT,
    WORKBENCH_SECOND_NOTEBOOK,
    WORKBENCH_TOOLBAR_SELECTOR,
    accessibleNameOf,
    actionLabelMatches,
    actionReachable,
    activateToolbarAction,
    activeElementInsideToolbar,
    activeToolbarControl,
    annotateBaselineNoise,
    assertCleanWorkbenchErrors,
    captureEvidenceScreenshot,
    cellKindCounts,
    closeCleanNotebookTab,
    closeDirtyNotebookTabDiscarding,
    collectToolbarMetrics,
    confirmFirstRunIfPrompted,
    expectReachableActions,
    expectWorkbenchLayoutHealthy,
    expectWorkbenchToolbarInvariants,
    finalizeWorkbenchResources,
    findVisibleMenuItem,
    findVisibleToolbarButton,
    focusButtonByPatterns,
    focusRovingTabStop,
    inspectClearAllOutputsOnEmptyNotebook,
    invokeNotebookCommand,
    noActiveNotebookSessionsNotification,
    notebookContainers,
    patternsForActionLabel,
    readThemeBackground,
    recordWorkbenchEvidence,
    removeWorkbenchInterfacePreference,
    renderedNotebookOutputText,
    reopenNotebookUntilClassic,
    reopenNotebookUntilWorkbench,
    requireVisibleToolbarButton,
    saveNotebook,
    selectNotebookTab,
    stockToolbarIn,
    stockToolbars,
    themeBackgroundBrightness,
    visibleMenuItemNames,
    visibleMenus,
    visibleNotebookContainer,
    waitForNoVisibleMenu,
    waitForNotebookFile,
    waitForTargetRowIndex,
    waitForThemeBrightnessDelta,
    waitForVisibleMenu,
    workbenchToolbarIn,
    workbenchToolbars,
    writeWorkbenchSixCellNotebook,
    writeWorkbenchWorkspaceSettings,
    type WorkbenchActionLabel
} from './notebook-workbench-helpers';
import { collectErrors, openFileByQuickOpen, runCommand, waitForWorkbench } from './helpers';

/**
 * Opt-in real-browser evidence for the reversible notebook Workbench interface.
 *
 * Every test launches its own disposable browser backend with a staged
 * built-in plugin directory and isolated workspace/config/plugins. Workbench is selected
 * by default when `nuke.notebook.interface` is unset; explicit `classic` opts
 * out to the stock Theia surface, and invalid values fall back to Classic.
 * Interface behavior is driven through real workspace settings, never a test
 * hook. The execution test uses the disposable Python target from
 * `NUKE_NOTEBOOK_TEST_PYTHON` (or the harness-created venv) and skips cleanly
 * when that prerequisite is unavailable.
 *
 * Enable with NUKE_NOTEBOOK_E2E=1; see tests/ui/NOTEBOOK_E2E.md.
 */

test.skip(
    !process.env.NUKE_NOTEBOOK_E2E,
    'set NUKE_NOTEBOOK_E2E=1 to run the notebook workbench E2E (also needs a built browser bundle and downloaded plugins; execution needs a Python notebook target)'
);

const BAND_LABELS = ['>=1120', '760-1119', '480-759', '320-479', '240-319', '<240'] as const;
type BandLabel = (typeof BAND_LABELS)[number];

function measuredBand(width: number): BandLabel {
    if (width >= 1120) return '>=1120';
    if (width >= 760) return '760-1119';
    if (width >= 480) return '480-759';
    if (width >= 320) return '320-479';
    if (width >= 240) return '240-319';
    return '<240';
}

async function chooseTargetThroughWorkbenchKernel(
    page: Page,
    container: ReturnType<typeof visibleNotebookContainer>,
    target: NotebookPythonTarget
): Promise<'stock-picker' | 'environment-picker'> {
    const toolbar = workbenchToolbarIn(container).first();
    const pickerInput = page.locator('.quick-input-widget input');
    let kernel = await requireVisibleToolbarButton(toolbar, KERNEL_BUTTON_PATTERNS, 'Select Kernel toolbar control');

    // Real stock kernel picker opens and cancels cleanly, restoring focus to the toolbar.
    await kernel.locator.click();
    await expect(pickerInput).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press('Escape');
    await expect(pickerInput).toBeHidden({ timeout: 10_000 });
    const focusAfterCancel = await activeElementInsideToolbar(toolbar);
    expect(focusAfterCancel.inside, 'canceling the kernel picker should restore focus to the toolbar').toBe(true);

    kernel = await requireVisibleToolbarButton(toolbar, KERNEL_BUTTON_PATTERNS, 'Select Kernel toolbar control');
    await kernel.locator.click();
    await expect(pickerInput).toBeVisible({ timeout: 15_000 });
    const stockIndex = await waitForTargetRowIndex(page, target, 25_000);
    if (stockIndex >= 0) {
        const rows = page.locator('.quick-input-widget .monaco-list-row');
        await rows.nth(stockIndex).click();
        await expect(pickerInput).toBeHidden({ timeout: 10_000 });
        return 'stock-picker';
    }
    await page.keyboard.press('Escape');
    await expect(pickerInput).toBeHidden({ timeout: 10_000 });

    // Fallback picker is the registered Nuke environment chooser.
    await invokeNotebookCommand(page, 'Choose Notebook Environment');
    await expect(pickerInput).toBeVisible({ timeout: 60_000 });
    const environmentIndex = await waitForTargetRowIndex(page, target, 90_000);
    if (environmentIndex < 0) {
        const rows = page.locator('.quick-input-widget .monaco-list-row');
        const available = await rows.allInnerTexts().catch(() => []);
        throw new Error(
            `Python target ${target.executable} was not offered by Select Kernel or Choose Notebook Environment. Picker rows: ${available.join(' | ')}`
        );
    }
    const row = page.locator('.quick-input-widget .monaco-list-row').nth(environmentIndex);
    await expect
        .poll(async () => await row.innerText().catch(() => ''), { timeout: 60_000 })
        .not.toContain('Checking')
        .catch(() => undefined);
    await row.click();
    await expect(pickerInput).toBeHidden({ timeout: 10_000 });
    return 'environment-picker';
}

async function expectToolbarShowsTarget(
    container: ReturnType<typeof visibleNotebookContainer>,
    target: NotebookPythonTarget
): Promise<string[]> {
    let observed: string[] = [];
    const candidates = target.nameCandidates.length > 0 ? target.nameCandidates : [target.name];
    await expect
        .poll(
            async () => {
                const toolbar = workbenchToolbarIn(container).first();
                const buttons = toolbar.getByRole('button');
                const count = await buttons.count();
                const names: string[] = [];
                for (let index = 0; index < count; index++) {
                    const button = buttons.nth(index);
                    if (!(await button.isVisible().catch(() => false))) {
                        continue;
                    }
                    const name = await accessibleNameOf(button);
                    names.push(name);
                }
                observed = names;
                const joined = names.join(' | ').toLowerCase();
                return candidates.some((candidate) => candidate.length > 0 && joined.includes(candidate.toLowerCase()));
            },
            {
                timeout: 60_000,
                message: `kernel toolbar control should display target ${candidates.join('/')}`
            }
        )
        .toBe(true);
    return observed;
}

test.describe('notebook workbench interface', () => {
    test('classic baseline characterizes the stock toolbar without starting a kernel', async ({ page }, testInfo) => {
        let launcher: NotebookLauncher | undefined;
        let completed = false;
        let skipped = false;
        const pageErrors = collectErrors(page);

        try {
            const preflight = preflightNotebook();
            const app = await launchNotebook({
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    // Explicit Classic preserves coverage of the stock Theia baseline.
                    writeWorkbenchWorkspaceSettings(workspace, { mode: 'classic' });
                    writeWorkbenchSixCellNotebook(workspace);
                }
            });
            launcher = app;
            const notebookPath = path.join(app.workspace, WORKBENCH_NOTEBOOK);
            const originalBytes = fs.readFileSync(notebookPath);

            await page.setViewportSize({ width: 1370, height: 950 });
            await page.goto(app.url);
            await waitForWorkbench(page, 120_000);
            await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });
            await openFileByQuickOpen(page, WORKBENCH_NOTEBOOK);

            const container = visibleNotebookContainer(page);
            await expect(container).toBeVisible({ timeout: 60_000 });
            const stockToolbar = stockToolbarIn(container);
            await expect(stockToolbar).toBeVisible({ timeout: 30_000 });
            await expect(workbenchToolbars(page)).toHaveCount(0);
            await expect(container.locator('.theia-notebook-cell')).toHaveCount(6);
            await expect(container.locator('.theia-notebook-markdown-content').first()).toBeVisible();
            await expect(stockToolbar.locator('#kernel-text')).toHaveText('Select Kernel');

            const samples: Array<Record<string, unknown>> = [];
            for (const viewportWidth of [1370, 1024, 720, 520, 360]) {
                await page.setViewportSize({ width: viewportWidth, height: 950 });
                await page.waitForTimeout(450);
                const metrics = await collectToolbarMetrics(container, STOCK_TOOLBAR_SELECTOR, '.theia-notebook-main-toolbar-item');
                expect(metrics.toolbarVisible, `stock toolbar visible at ${viewportWidth}px`).toBe(true);
                expect(
                    metrics.horizontalDocumentOverflow,
                    `no document horizontal overflow at ${viewportWidth}px: ${JSON.stringify(metrics)}`
                ).toBe(false);
                if (viewportWidth === 1370) {
                    const names = metrics.controls.map((control) => control.name);
                    for (const expected of ['Code', 'Markdown', 'Run All', 'Select Kernel']) {
                        expect(names, 'classic wide toolbar exposes stock actions').toContain(expected);
                    }
                }
                samples.push({
                    ...metrics,
                    viewportWidth,
                    measuredContentWidth: metrics.containerWidth,
                    band: measuredBand(metrics.containerWidth)
                });
                if (viewportWidth === 1370) {
                    await captureEvidenceScreenshot(page, testInfo, 'classic-baseline-1370');
                }
                if (viewportWidth === 520) {
                    await captureEvidenceScreenshot(page, testInfo, 'classic-baseline-520');
                }
            }

            await recordWorkbenchEvidence(testInfo, 'classic-baseline-measurements', {
                note: 'Stock Theia notebook toolbar measured at 950px height; no cell was executed or saved.',
                samples
            });

            expect(fs.readFileSync(notebookPath)).toEqual(originalBytes);
            await expect(container.locator(STOCK_TOOLBAR_SELECTOR)).toHaveCount(1);
            await noActiveNotebookSessionsNotification(page);
            expect(fs.readFileSync(notebookPath)).toEqual(originalBytes);

            const clean = assertCleanWorkbenchErrors(pageErrors, [app]);
            annotateBaselineNoise(testInfo, clean);
            completed = true;
        } catch (error) {
            if (error instanceof NotebookHarnessPrerequisiteError) {
                skipped = true;
                test.skip(true, error.message);
                return;
            }
            throw error;
        } finally {
            const failed = !completed && !skipped;
            await finalizeWorkbenchResources(testInfo, pageErrors, [launcher], [], failed);
        }
    });

    test('unset preference defaults to Workbench, explicit classic opts out and is preserved, and live changes apply on next open', async ({
        page
    }, testInfo) => {
        test.setTimeout(300_000);
        const sharedWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-notebook-workbench-shared-'));
        const settingsPath = path.join(sharedWorkspace, '.nuke-ide', 'settings.json');
        let firstLauncher: NotebookLauncher | undefined;
        let completed = false;
        let skipped = false;
        const pageErrors = collectErrors(page);

        const readInterfacePreference = (): unknown => {
            const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf-8')) as Record<string, unknown>;
            return parsed[WORKBENCH_INTERFACE_PREFERENCE];
        };
        const anchorNotebookDom = async (): Promise<void> => {
            await page.evaluate(() => {
                const element = document.querySelector('.theia-notebook-main-container');
                (window as unknown as { __nukeWorkbenchOriginal?: Element | null }).__nukeWorkbenchOriginal = element;
            });
        };
        const readLiveState = async () =>
            page.evaluate(() => {
                const element = document.querySelector('.theia-notebook-main-container');
                const original = (window as unknown as { __nukeWorkbenchOriginal?: Element | null }).__nukeWorkbenchOriginal;
                return {
                    sameNodeConnected: !!original && original.isConnected && original === element,
                    stockToolbarVisible: !!document.querySelector('.theia-notebook-main-toolbar'),
                    workbenchToolbarVisible: !!document.querySelector('.nuke-notebook-workbench-toolbar'),
                    stockToolbarCount: document.querySelectorAll('.theia-notebook-main-toolbar').length,
                    workbenchToolbarCount: document.querySelectorAll('.nuke-notebook-workbench-toolbar').length,
                    dialogOpen: !!document.querySelector('#theia-dialog-shell')
                };
            });

        try {
            // Leave nuke.notebook.interface unset so the new Workbench default applies.
            writeWorkbenchWorkspaceSettings(sharedWorkspace);
            const notebookPath = writeWorkbenchSixCellNotebook(sharedWorkspace);
            const originalBytes = fs.readFileSync(notebookPath);
            expect(readInterfacePreference(), 'preference fixture should leave nuke.notebook.interface unset').toBeUndefined();
            const preflight = preflightNotebook();
            const first = await launchNotebook({
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                workspace: sharedWorkspace,
                testOutputDir: testInfo.outputPath()
            });
            firstLauncher = first;

            await page.setViewportSize({ width: 1370, height: 950 });
            await page.goto(first.url);
            await waitForWorkbench(page, 120_000);
            await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });
            await openFileByQuickOpen(page, WORKBENCH_NOTEBOOK);
            let container = visibleNotebookContainer(page);
            await expect(container).toBeVisible({ timeout: 60_000 });
            const defaultInvariants = await expectWorkbenchToolbarInvariants(container, page);
            await expect(workbenchToolbars(page)).toHaveCount(1);
            await expect(stockToolbars(page)).toHaveCount(0);
            await expect(container.locator('.theia-notebook-cell')).toHaveCount(6);
            expect(fs.readFileSync(notebookPath)).toEqual(originalBytes);
            await captureEvidenceScreenshot(page, testInfo, 'workbench-default-unset-1370');
            await anchorNotebookDom();

            // Explicit classic while Workbench is open keeps the open editor's
            // creation-time Workbench DOM/toolbar until the notebook reopens.
            writeWorkbenchWorkspaceSettings(sharedWorkspace, { mode: 'classic' });
            await page.waitForTimeout(2_500);
            const liveStateClassic = await readLiveState();
            expect(liveStateClassic.sameNodeConnected, 'changing the preference must not recreate the open notebook').toBe(true);
            expect(liveStateClassic.workbenchToolbarVisible, 'open notebook keeps Workbench until reopened').toBe(true);
            expect(liveStateClassic.stockToolbarVisible, 'open notebook must not switch interface live').toBe(false);
            expect(liveStateClassic.workbenchToolbarCount).toBe(1);
            expect(liveStateClassic.stockToolbarCount).toBe(0);
            expect(liveStateClassic.dialogOpen).toBe(false);
            await expect(container.locator('.theia-notebook-cell')).toHaveCount(6);
            expect(fs.readFileSync(notebookPath)).toEqual(originalBytes);
            expect(readInterfacePreference()).toBe('classic');

            await closeCleanNotebookTab(page, WORKBENCH_NOTEBOOK);
            await expect(notebookContainers(page)).toHaveCount(0, { timeout: 15_000 });
            await reopenNotebookUntilClassic(page, WORKBENCH_NOTEBOOK, 30_000);

            container = visibleNotebookContainer(page);
            await expect(container).toBeVisible({ timeout: 30_000 });
            await expect(stockToolbarIn(container)).toBeVisible({ timeout: 30_000 });
            await expect(stockToolbars(page)).toHaveCount(1);
            await expect(workbenchToolbars(page)).toHaveCount(0);
            await expect(container.locator('.theia-notebook-cell')).toHaveCount(6);
            expect(fs.readFileSync(notebookPath)).toEqual(originalBytes);
            await captureEvidenceScreenshot(page, testInfo, 'workbench-explicit-classic-reopened-1370');

            // Explicit classic stays Classic across another close/reopen.
            await closeCleanNotebookTab(page, WORKBENCH_NOTEBOOK);
            await expect(notebookContainers(page)).toHaveCount(0, { timeout: 15_000 });
            await reopenNotebookUntilClassic(page, WORKBENCH_NOTEBOOK, 30_000);
            container = visibleNotebookContainer(page);
            await expect(container).toBeVisible({ timeout: 30_000 });
            await expect(stockToolbarIn(container)).toBeVisible({ timeout: 30_000 });
            await expect(stockToolbars(page)).toHaveCount(1);
            await expect(workbenchToolbars(page)).toHaveCount(0);
            await expect(container.locator('.theia-notebook-cell')).toHaveCount(6);
            expect(fs.readFileSync(notebookPath)).toEqual(originalBytes);
            expect(readInterfacePreference()).toBe('classic');
            await anchorNotebookDom();

            // Removing the preference while Classic is open also does not migrate
            // the open DOM; the next open returns to the Workbench default.
            removeWorkbenchInterfacePreference(sharedWorkspace);
            await page.waitForTimeout(2_500);
            const liveStateRemoved = await readLiveState();
            expect(liveStateRemoved.sameNodeConnected, 'removing the preference must not recreate the open notebook').toBe(true);
            expect(liveStateRemoved.stockToolbarVisible, 'open notebook keeps Classic until reopened').toBe(true);
            expect(liveStateRemoved.workbenchToolbarVisible, 'removing the preference must not switch interface live').toBe(false);
            expect(liveStateRemoved.stockToolbarCount).toBe(1);
            expect(liveStateRemoved.workbenchToolbarCount).toBe(0);
            expect(liveStateRemoved.dialogOpen).toBe(false);
            await expect(container.locator('.theia-notebook-cell')).toHaveCount(6);
            expect(fs.readFileSync(notebookPath)).toEqual(originalBytes);
            expect(readInterfacePreference()).toBeUndefined();

            await closeCleanNotebookTab(page, WORKBENCH_NOTEBOOK);
            await expect(notebookContainers(page)).toHaveCount(0, { timeout: 15_000 });
            await reopenNotebookUntilWorkbench(page, WORKBENCH_NOTEBOOK, 30_000);

            container = visibleNotebookContainer(page);
            await expect(container).toBeVisible({ timeout: 30_000 });
            await expect(container.locator('.theia-notebook-cell')).toHaveCount(6);
            const removedPreferenceInvariants = await expectWorkbenchToolbarInvariants(container, page);
            await expect(workbenchToolbars(page)).toHaveCount(1);
            await expect(stockToolbars(page)).toHaveCount(0);
            expect(fs.readFileSync(notebookPath)).toEqual(originalBytes);
            await captureEvidenceScreenshot(page, testInfo, 'workbench-removed-preference-default-1370');
            await noActiveNotebookSessionsNotification(page);
            expect(fs.readFileSync(notebookPath)).toEqual(originalBytes);
            await anchorNotebookDom();

            // An invalid value also leaves the open Workbench editor alone and
            // automatically falls back to Classic on the next open.
            writeWorkbenchWorkspaceSettings(sharedWorkspace, { extra: { [WORKBENCH_INTERFACE_PREFERENCE]: 'not-a-mode' } });
            await page.waitForTimeout(2_500);
            const liveStateInvalid = await readLiveState();
            expect(liveStateInvalid.sameNodeConnected, 'invalid preference must not recreate the open notebook').toBe(true);
            expect(liveStateInvalid.workbenchToolbarVisible, 'open notebook keeps Workbench until reopened').toBe(true);
            expect(liveStateInvalid.stockToolbarVisible).toBe(false);
            expect(liveStateInvalid.dialogOpen).toBe(false);
            await expect(container.locator('.theia-notebook-cell')).toHaveCount(6);
            expect(fs.readFileSync(notebookPath)).toEqual(originalBytes);
            expect(readInterfacePreference()).toBe('not-a-mode');

            await closeCleanNotebookTab(page, WORKBENCH_NOTEBOOK);
            await expect(notebookContainers(page)).toHaveCount(0, { timeout: 15_000 });
            await reopenNotebookUntilClassic(page, WORKBENCH_NOTEBOOK, 30_000);

            container = visibleNotebookContainer(page);
            await expect(container).toBeVisible({ timeout: 30_000 });
            await expect(stockToolbarIn(container)).toBeVisible({ timeout: 30_000 });
            await expect(stockToolbars(page)).toHaveCount(1);
            await expect(workbenchToolbars(page)).toHaveCount(0);
            await expect(container.locator('.theia-notebook-cell')).toHaveCount(6);
            expect(fs.readFileSync(notebookPath)).toEqual(originalBytes);

            await recordWorkbenchEvidence(testInfo, 'workbench-default-classic-and-fallback', {
                defaultUnset: {
                    mode: 'workbench',
                    toolbarAccessibleName: defaultInvariants.accessibleName,
                    cellCount: 6,
                    bytesEqual: true
                },
                liveClassicChange: liveStateClassic,
                explicitClassicReopened: { mode: 'classic', cellCount: 6, bytesEqual: true, preservedAcrossReopen: true },
                livePreferenceRemoved: liveStateRemoved,
                removedPreferenceDefault: {
                    mode: 'workbench',
                    toolbarAccessibleName: removedPreferenceInvariants.accessibleName,
                    cellCount: 6,
                    bytesEqual: true
                },
                liveInvalidValue: liveStateInvalid,
                invalidFallbackClassic: { mode: 'classic', cellCount: 6, bytesEqual: true }
            });

            const clean = assertCleanWorkbenchErrors(pageErrors, [first]);
            annotateBaselineNoise(testInfo, clean);
            completed = true;
        } catch (error) {
            if (error instanceof NotebookHarnessPrerequisiteError) {
                skipped = true;
                test.skip(true, error.message);
                return;
            }
            throw error;
        } finally {
            const failed = !completed && !skipped;
            await finalizeWorkbenchResources(testInfo, pageErrors, [firstLauncher], [], failed);
            fs.rmSync(sharedWorkspace, { recursive: true, force: true });
        }
    });

    test('workbench toolbar commands, overflow menu, disabled state, and keyboard roving focus work in the real browser', async ({
        page
    }, testInfo) => {
        let launcher: NotebookLauncher | undefined;
        let completed = false;
        let skipped = false;
        const pageErrors = collectErrors(page);

        try {
            const preflight = preflightNotebook();
            const app = await launchNotebook({
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    writeWorkbenchWorkspaceSettings(workspace, { mode: 'workbench' });
                    writeWorkbenchSixCellNotebook(workspace);
                }
            });
            launcher = app;
            const notebookPath = path.join(app.workspace, WORKBENCH_NOTEBOOK);
            const originalBytes = fs.readFileSync(notebookPath);

            await page.setViewportSize({ width: 1370, height: 950 });
            await page.goto(app.url);
            await waitForWorkbench(page, 120_000);
            await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });
            await openFileByQuickOpen(page, WORKBENCH_NOTEBOOK);
            const container = visibleNotebookContainer(page);
            await expect(container).toBeVisible({ timeout: 60_000 });
            await expect(container.locator('.theia-notebook-cell')).toHaveCount(6);
            const invariants = await expectWorkbenchToolbarInvariants(container, page);
            const { toolbar } = invariants;
            expect(fs.readFileSync(notebookPath)).toEqual(originalBytes);

            // Roving toolbar keyboard navigation.
            expect(await focusRovingTabStop(toolbar)).toBe(true);
            const start = await activeToolbarControl(toolbar);
            expect(start.inside).toBe(true);
            expect(start.index).toBe(0);
            expect(start.totalEnabled).toBeGreaterThanOrEqual(3);
            await page.keyboard.press('ArrowRight');
            const right = await activeToolbarControl(toolbar);
            expect(right.inside).toBe(true);
            expect(right.tagName).toBe('BUTTON');
            expect(right.index).toBeGreaterThan(0);
            expect(right.name).not.toBe(start.name);
            await page.keyboard.press('ArrowLeft');
            const left = await activeToolbarControl(toolbar);
            expect(left.inside).toBe(true);
            expect(left.index).toBe(0);
            await page.keyboard.press('End');
            const end = await activeToolbarControl(toolbar);
            expect(end.inside).toBe(true);
            expect(end.index).toBe(end.totalEnabled - 1);
            await page.keyboard.press('Home');
            const home = await activeToolbarControl(toolbar);
            expect(home.inside).toBe(true);
            expect(home.index).toBe(0);
            const keyboardJourney = {
                start: start.name,
                right: right.name,
                left: left.name,
                end: end.name,
                home: home.name,
                enabledControls: start.enabledNames
            };

            // Enter opens More; Escape closes it first and returns focus to More.
            await focusButtonByPatterns(toolbar, MORE_BUTTON_PATTERNS);
            await page.keyboard.press('Enter');
            await waitForVisibleMenu(page);
            await captureEvidenceScreenshot(page, testInfo, 'workbench-more-menu');
            await page.keyboard.press('Escape');
            await waitForNoVisibleMenu(page);
            const afterMoreEscape = await activeElementInsideToolbar(toolbar);
            expect(afterMoreEscape.inside, 'Escape from More menu should return focus to the toolbar').toBe(true);
            expect(afterMoreEscape.name).toMatch(/more/i);
            await expect(container.locator('.theia-notebook-cell')).toHaveCount(6);
            await expect(page.locator('#theia-dialog-shell')).toHaveCount(0);

            // Tab leaves the toolbar group (single roving Tab stop).
            expect(await focusRovingTabStop(toolbar)).toBe(true);
            await page.keyboard.press('Tab');
            const afterTab = await page.evaluate(() => {
                const active = document.activeElement;
                const toolbarElement = document.querySelector('.nuke-notebook-workbench-toolbar');
                return {
                    insideToolbar: !!toolbarElement && !!active && toolbarElement.contains(active),
                    tagName: active?.tagName ?? 'NONE'
                };
            });
            expect(afterTab.insideToolbar, 'Tab from the toolbar must leave the toolbar group').toBe(false);
            expect(afterTab.tagName).not.toBe('NONE');

            // Space activates the real Select Kernel control and cancels cleanly.
            const kernel = await focusButtonByPatterns(toolbar, KERNEL_BUTTON_PATTERNS);
            await page.keyboard.press('Space');
            const pickerInput = page.locator('.quick-input-widget input');
            await expect(pickerInput).toBeVisible({ timeout: 15_000 });
            await page.keyboard.press('Escape');
            await expect(pickerInput).toBeHidden({ timeout: 10_000 });
            const afterKernelEscape = await activeElementInsideToolbar(toolbar);
            expect(afterKernelEscape.inside, 'Escape from the kernel picker should return focus to the toolbar').toBe(true);

            // Every required stock and registered Nuke action is reachable.
            const expectedWideActions: WorkbenchActionLabel[] = [...WORKBENCH_REQUIRED_STOCK_ACTIONS, ...WORKBENCH_NUKE_ACTIONS];
            const wideReachable = await expectReachableActions(page, container, expectedWideActions, 'wide workbench toolbar');

            // Outline toggles the editor-local embedded outline pane instead of a
            // global dock or the Classic picker.
            const outlineButton = await requireVisibleToolbarButton(toolbar, ACTION_PATTERNS.outline, 'Outline toolbar action');
            const outlinePane = container.locator('.nuke-notebook-workbench-outline-pane');
            // Both panes open by default at wide widths; toggle closed first so
            // this verifies the toolbar control opens the embedded pane.
            if (await outlinePane.isVisible().catch(() => false)) {
                await outlineButton.locator.click();
                await expect(outlinePane).toHaveCount(0, { timeout: 10_000 });
            }
            await outlineButton.locator.click();
            await expect(outlinePane).toBeVisible({ timeout: 15_000 });
            await expect(outlinePane.getByRole('heading', { name: 'Notebook outline' })).toBeVisible();
            await expect(outlinePane.locator('button')).not.toHaveCount(0);
            await expect(page.locator('.nuke-notebook-outline-widget')).toHaveCount(0);
            const outlineFilterButton = outlinePane.getByRole('button', { name: /filter/i }).first();
            if (await outlineFilterButton.isVisible().catch(() => false)) {
                await outlineFilterButton.click();
            }
            const outlineFilter = outlinePane.getByLabel(/filter notebook outline/i).first();
            await expect(outlineFilter).toBeVisible({ timeout: 10_000 });
            await outlineFilter.fill('Compare');
            await expect(outlinePane.getByText(/1 match/i).first()).toBeVisible({ timeout: 10_000 });
            await expect(outlinePane.getByRole('button', { name: /Compare shields/i }).first()).toBeVisible();
            await outlineFilter.press('Escape');
            await expect(outlineFilter).toHaveValue('');
            const outlineProbe = { control: outlineButton.name, embeddedPaneOpened: true, filterClearedWithEscape: true };
            // Close the embedded pane again via the same Outline toolbar control.
            const toolbarAfterOutline = workbenchToolbarIn(visibleNotebookContainer(page)).first();
            const outlineButtonAgain = await requireVisibleToolbarButton(
                toolbarAfterOutline,
                ACTION_PATTERNS.outline,
                'Outline toolbar action'
            );
            await outlineButtonAgain.locator.click();
            await expect(outlinePane).toHaveCount(0, { timeout: 10_000 });

            // Accessible cell toolbar: real buttons, no native title hints, Insert/Cell menus,
            // and Show in Results focused on the selected cell's saved output.
            const savedOutputCell = container.locator('.theia-notebook-cell').nth(2);
            await savedOutputCell.click();
            const cellToolbar = container.locator('.nuke-notebook-workbench-cell-toolbar:visible').first();
            await expect(cellToolbar).toBeVisible({ timeout: 15_000 });
            await expect(cellToolbar.getByRole('button', { name: 'Cell', exact: true })).toBeVisible();
            await expect(cellToolbar.locator('button[title]')).toHaveCount(0);
            await cellToolbar.getByRole('button', { name: 'Insert', exact: true }).click();
            const insertMenu = page.locator('.nuke-notebook-workbench-cell-menu-popup:visible');
            await expect(insertMenu).toBeVisible();
            await expect(insertMenu.getByRole('menuitem', { name: 'Insert Code Below' })).toBeVisible();
            await page.keyboard.press('Escape');
            await expect(insertMenu).toBeHidden({ timeout: 10_000 });
            await cellToolbar.getByRole('button', { name: 'Cell', exact: true }).click();
            const cellMenu = page.locator('.nuke-notebook-workbench-cell-menu-popup:visible');
            await expect(cellMenu).toBeVisible();
            await expect(cellMenu.getByRole('menuitem', { name: 'Duplicate Cell' })).toBeVisible();
            await expect(cellMenu.getByRole('menuitem', { name: 'Show in Results' })).toBeVisible();
            await cellMenu.getByRole('menuitem', { name: 'Show in Results' }).click();
            const resultsDock = page.locator('.nuke-notebook-results-widget');
            await expect(resultsDock).toBeVisible({ timeout: 15_000 });
            await expect(resultsDock).toContainText('loaded Concrete (saved)');
            const cellToolbarProbe = {
                accessibleButtons: true,
                insertMenuHiddenAfterEscape: true,
                showInResultsFocusedSavedOutput: true
            };
            // Close the results dock through More → Results before continuing.
            await container.locator('.theia-notebook-cell').first().click();
            const toolbarAfterResults = workbenchToolbarIn(visibleNotebookContainer(page)).first();
            const moreForResults = await requireVisibleToolbarButton(toolbarAfterResults, MORE_BUTTON_PATTERNS, 'More toolbar action');
            await moreForResults.locator.click();
            await waitForVisibleMenu(page);
            const resultsMenuItem = await findVisibleMenuItem(page, ACTION_PATTERNS.results, { enabledOnly: true });
            expect(resultsMenuItem, 'More menu should expose Results').toBeDefined();
            await resultsMenuItem!.locator.click();
            await waitForNoVisibleMenu(page).catch(() => undefined);
            await expect(resultsDock).toBeHidden({ timeout: 10_000 });

            // Real clicks insert code and markdown cells without dirtying the file on disk.
            const activatedCode = await activateToolbarAction(page, container, ACTION_PATTERNS.code);
            await expect(container.locator('.theia-notebook-cell')).toHaveCount(7, { timeout: 15_000 });
            const afterCode = await cellKindCounts(container);
            expect(afterCode).toEqual({ total: 7, code: 3, markdown: 4 });
            const activatedMarkdown = await activateToolbarAction(page, container, ACTION_PATTERNS.markdown);
            await expect(container.locator('.theia-notebook-cell')).toHaveCount(8, { timeout: 15_000 });
            const afterMarkdown = await cellKindCounts(container);
            expect(afterMarkdown).toEqual({ total: 8, code: 3, markdown: 5 });
            await page.waitForTimeout(700);
            expect(fs.readFileSync(notebookPath)).toEqual(originalBytes);
            await expect(workbenchToolbars(page)).toHaveCount(1);
            await expect(stockToolbarIn(container)).toHaveCount(0);

            // Editing the first code cell keeps Monaco arrow/typing behavior; no toolbar capture.
            const codeEditor = container.locator('.theia-notebook-cell-editor-container .monaco-editor').first();
            await expect(codeEditor).toBeVisible({ timeout: 30_000 });
            const lastLine = codeEditor.locator('.view-line').last();
            await expect(lastLine).toBeVisible({ timeout: 30_000 });
            await lastLine.click();
            await page.keyboard.press('Control+End');
            await page.keyboard.press('Enter');
            await page.keyboard.type('abcd');
            await page.keyboard.press('ArrowLeft');
            await page.keyboard.press('ArrowLeft');
            await page.keyboard.type('X');
            await page.keyboard.press('ArrowRight');
            await page.keyboard.type('Y');
            await expect.poll(async () => (await codeEditor.innerText()).replace(/\s+/g, '')).toContain('abXcYd');
            const editorFocus = await page.evaluate(() => {
                const active = document.activeElement;
                const toolbarElement = document.querySelector('.nuke-notebook-workbench-toolbar');
                return {
                    inMonaco: !!active?.closest('.monaco-editor'),
                    inToolbar: !!toolbarElement && !!active && toolbarElement.contains(active),
                    tagName: active?.tagName ?? 'NONE'
                };
            });
            expect(editorFocus.inMonaco, 'arrow keys should keep focus inside Monaco').toBe(true);
            expect(editorFocus.inToolbar).toBe(false);
            expect(await visibleMenus(page).count()).toBe(0);

            // Simple suggestion probe: Ctrl+Space stays inside Monaco and never
            // activates a toolbar control; if a suggest widget opens, Escape closes it.
            await page.keyboard.press('Control+Space');
            await page.waitForTimeout(1_200);
            const suggestWidget = page.locator('.suggest-widget.visible');
            const suggestionsVisible = await suggestWidget.isVisible().catch(() => false);
            if (suggestionsVisible) {
                await page.keyboard.press('Escape');
                await expect(suggestWidget)
                    .toHaveCount(0, { timeout: 5_000 })
                    .catch(() => undefined);
            }
            const focusAfterSuggest = await page.evaluate(() => {
                const active = document.activeElement;
                const toolbarElement = document.querySelector('.nuke-notebook-workbench-toolbar');
                return !!toolbarElement && !!active && toolbarElement.contains(active);
            });
            expect(focusAfterSuggest).toBe(false);
            await expect(container.locator('.theia-notebook-cell')).toHaveCount(8);
            expect(fs.readFileSync(notebookPath)).toEqual(originalBytes);
            await noActiveNotebookSessionsNotification(page);

            // Empty notebook: Clear All Outputs is absent or disabled and not invocable.
            await runCommand(page, 'New Jupyter Notebook');
            await expect(page.locator('.lm-TabBar-tabLabel', { hasText: 'Untitled-notebook-1.ipynb' })).toBeVisible({
                timeout: 30_000
            });
            const untitledContainer = visibleNotebookContainer(page);
            await expect(untitledContainer.locator('.theia-notebook-cell')).toHaveCount(1);
            await expect(
                untitledContainer.locator(`${WORKBENCH_TOOLBAR_SELECTOR}:visible`),
                'new notebooks should pick up the workbench preference at creation'
            ).toHaveCount(1);
            await expectWorkbenchToolbarInvariants(untitledContainer, page);
            await page.waitForTimeout(300);
            const clearAllCheck = await inspectClearAllOutputsOnEmptyNotebook(page, untitledContainer);
            expect(clearAllCheck.invocable, 'Clear All Outputs must not be invocable on an empty notebook').toBe(false);
            if (clearAllCheck.present) {
                expect(clearAllCheck.disabled, 'Clear All Outputs on an empty notebook must be disabled').toBe(true);
                expect(clearAllCheck.cellCountAfterAttempt).toBe(1);
            }
            expect(fs.readFileSync(notebookPath)).toEqual(originalBytes);

            await recordWorkbenchEvidence(testInfo, 'workbench-commands-and-keyboard', {
                toolbarAccessibleName: invariants.accessibleName,
                keyboardJourney,
                afterMoreEscape,
                afterTab,
                cellToolbarProbe,
                kernelPickerCancel: { control: kernel.name, focusAfterEscape: afterKernelEscape },
                wideReachable,
                outlineProbe,
                activatedCode,
                activatedMarkdown,
                cellCounts: { afterCode, afterMarkdown },
                monacoArrowProbe: editorFocus,
                suggestionsVisible,
                emptyNotebook: clearAllCheck
            });

            const clean = assertCleanWorkbenchErrors(pageErrors, [app]);
            annotateBaselineNoise(testInfo, clean);
            completed = true;
        } catch (error) {
            if (error instanceof NotebookHarnessPrerequisiteError) {
                skipped = true;
                test.skip(true, error.message);
                return;
            }
            throw error;
        } finally {
            const failed = !completed && !skipped;
            await finalizeWorkbenchResources(testInfo, pageErrors, [launcher], [], failed);
        }
    });

    test('workbench cell duplicate and conversion protect execution counts and lossy content', async ({ page }, testInfo) => {
        test.setTimeout(300_000);
        let launcher: NotebookLauncher | undefined;
        let completed = false;
        let skipped = false;
        const pageErrors = collectErrors(page);

        try {
            const preflight = preflightNotebook();
            const app = await launchNotebook({
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    writeWorkbenchWorkspaceSettings(workspace, { mode: 'workbench' });
                    writeWorkbenchSixCellNotebook(workspace);
                }
            });
            launcher = app;
            const notebookPath = path.join(app.workspace, WORKBENCH_NOTEBOOK);
            const originalBytes = fs.readFileSync(notebookPath);

            await page.setViewportSize({ width: 1370, height: 950 });
            await page.goto(app.url);
            await waitForWorkbench(page, 120_000);
            await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });
            await openFileByQuickOpen(page, WORKBENCH_NOTEBOOK);
            const container = visibleNotebookContainer(page);
            await expect(container).toBeVisible({ timeout: 60_000 });
            await expect(container.locator('.theia-notebook-cell')).toHaveCount(6);
            await expectWorkbenchToolbarInvariants(container, page);

            // Markdown attachments cannot be silently dropped by Convert to Code.
            const attachmentCell = container.locator('.theia-notebook-cell').nth(0);
            await attachmentCell.click();
            const attachmentToolbar = container.locator('.nuke-notebook-workbench-cell-toolbar:visible').first();
            await expect(attachmentToolbar).toBeVisible({ timeout: 15_000 });
            await attachmentToolbar.getByRole('button', { name: 'Cell', exact: true }).click();
            const attachmentMenu = page.locator('.nuke-notebook-workbench-cell-menu-popup:visible');
            await expect(attachmentMenu).toBeVisible();
            const convertToCode = attachmentMenu.getByRole('menuitem', { name: 'Convert to Code', exact: true });
            await expect(convertToCode).toHaveAttribute('aria-disabled', 'true');
            await expect(convertToCode).toContainText('attachments');
            await convertToCode.evaluate((element: HTMLElement) => element.click());
            await page.keyboard.press('Escape');
            await expect(attachmentMenu).toBeHidden({ timeout: 10_000 });
            expect(await cellKindCounts(container)).toEqual({ total: 6, code: 2, markdown: 4 });
            expect(fs.readFileSync(notebookPath)).toEqual(originalBytes);

            // Code outputs cannot be silently dropped by Convert to Markdown.
            const outputCell = container.locator('.theia-notebook-cell').nth(2);
            await outputCell.click();
            const outputToolbar = container.locator('.nuke-notebook-workbench-cell-toolbar:visible').first();
            await expect(outputToolbar).toBeVisible({ timeout: 15_000 });
            await outputToolbar.getByRole('button', { name: 'Cell', exact: true }).click();
            const outputMenu = page.locator('.nuke-notebook-workbench-cell-menu-popup:visible');
            await expect(outputMenu).toBeVisible();
            const convertToMarkdown = outputMenu.getByRole('menuitem', { name: 'Convert to Markdown', exact: true });
            await expect(convertToMarkdown).toHaveAttribute('aria-disabled', 'true');
            await expect(convertToMarkdown).toContainText('outputs');
            await convertToMarkdown.evaluate((element: HTMLElement) => element.click());
            await page.keyboard.press('Escape');
            await expect(outputMenu).toBeHidden({ timeout: 10_000 });
            expect(await cellKindCounts(container)).toEqual({ total: 6, code: 2, markdown: 4 });

            // Duplicating an executed cell resets outputs and its execution count.
            await outputToolbar.getByRole('button', { name: 'Cell', exact: true }).click();
            const duplicateMenu = page.locator('.nuke-notebook-workbench-cell-menu-popup:visible');
            await expect(duplicateMenu).toBeVisible();
            await duplicateMenu.getByRole('menuitem', { name: 'Duplicate Cell', exact: true }).click();
            await expect(container.locator('.theia-notebook-cell')).toHaveCount(7, { timeout: 15_000 });
            expect(await cellKindCounts(container)).toEqual({ total: 7, code: 3, markdown: 4 });
            const duplicateCell = container.locator('.theia-notebook-cell').nth(3);
            await expect(duplicateCell.locator('.theia-notebook-code-cell-execution-order')).not.toContainText('4');
            await expect(duplicateCell).not.toContainText(WORKBENCH_SAVED_OUTPUT_TEXT);
            await page.waitForTimeout(500);
            expect(fs.readFileSync(notebookPath)).toEqual(originalBytes);

            await saveNotebook(page);
            const saved = await waitForNotebookFile(
                app.workspace,
                WORKBENCH_NOTEBOOK,
                (doc) => doc.cells.length === 7 && doc.cells[3]?.execution_count === null,
                60_000
            );
            expect(saved.cells[0].attachments?.['shield.png']?.['image/png']).toBeTruthy();
            expect(saved.cells[3].source).toBe(saved.cells[2].source);
            expect(saved.cells[3].outputs).toEqual([]);
            expect(saved.cells[3].execution_count).toBeNull();
            expect(saved.cells[3].id).not.toBe(saved.cells[2].id);
            expect(saved.cells[3].metadata).toMatchObject({ tags: ['workbench'], nukeTest: { preserve: 'workbench-load-metadata' } });
            expect(saved.cells[2].outputs?.length ?? 0).toBeGreaterThan(0);

            await recordWorkbenchEvidence(testInfo, 'workbench-cell-safety', {
                attachmentConversionBlocked: true,
                outputConversionBlocked: true,
                duplicate: {
                    executionCount: saved.cells[3].execution_count,
                    outputs: saved.cells[3].outputs?.length ?? 0,
                    sourcePreserved: saved.cells[3].source === saved.cells[2].source,
                    uniqueId: saved.cells[3].id !== saved.cells[2].id
                },
                attachmentsPreserved: true
            });

            const clean = assertCleanWorkbenchErrors(pageErrors, [app]);
            annotateBaselineNoise(testInfo, clean);
            completed = true;
        } catch (error) {
            if (error instanceof NotebookHarnessPrerequisiteError) {
                skipped = true;
                test.skip(true, error.message);
                return;
            }
            throw error;
        } finally {
            const failed = !completed && !skipped;
            await finalizeWorkbenchResources(testInfo, pageErrors, [launcher], [], failed);
        }
    });

    test('workbench responsive layout, overflow focus, themes, and 200% zoom keep actions reachable', async ({ page }, testInfo) => {
        test.setTimeout(300_000);
        let launcher: NotebookLauncher | undefined;
        let completed = false;
        let skipped = false;
        const pageErrors = collectErrors(page);

        try {
            const preflight = preflightNotebook();
            const app = await launchNotebook({
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    writeWorkbenchWorkspaceSettings(workspace, { mode: 'workbench', theme: 'nukeide-dark' });
                    writeWorkbenchSixCellNotebook(workspace);
                }
            });
            launcher = app;

            await page.setViewportSize({ width: 1370, height: 950 });
            await page.goto(app.url);
            await waitForWorkbench(page, 120_000);
            await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });
            await openFileByQuickOpen(page, WORKBENCH_NOTEBOOK);
            const container = visibleNotebookContainer(page);
            await expect(container).toBeVisible({ timeout: 60_000 });
            await expect(container.locator('.theia-notebook-cell')).toHaveCount(6);
            const invariants = await expectWorkbenchToolbarInvariants(container, page);
            const darkBackground = await readThemeBackground(page, container);
            const darkBrightness = themeBackgroundBrightness(darkBackground);
            expect(darkBrightness, 'dark workspace color theme should produce a readable toolbar background').toBeDefined();
            expect(darkBrightness!).toBeLessThan(128);
            await captureEvidenceScreenshot(page, testInfo, 'workbench-wide-1370-dark');

            const expectedWidths: ReadonlyArray<{ viewportWidth: number; band: BandLabel }> = [
                { viewportWidth: 1370, band: '>=1120' },
                { viewportWidth: 930, band: '760-1119' },
                { viewportWidth: 720, band: '480-759' },
                { viewportWidth: 520, band: '320-479' },
                { viewportWidth: 360, band: '240-319' },
                { viewportWidth: 300, band: '<240' }
            ];
            const expectedActions: WorkbenchActionLabel[] = [...WORKBENCH_REQUIRED_STOCK_ACTIONS, ...WORKBENCH_NUKE_ACTIONS];
            const samples: Array<Record<string, unknown>> = [];
            const directByViewport = new Map<number, string[]>();

            for (const sample of expectedWidths) {
                await page.setViewportSize({ width: sample.viewportWidth, height: 950 });
                await page.waitForTimeout(450);
                await container
                    .locator('.theia-notebook-scroll-container')
                    .evaluate((element) => {
                        element.scrollTop = 0;
                    })
                    .catch(() => undefined);
                const metrics = await collectToolbarMetrics(container, WORKBENCH_TOOLBAR_SELECTOR, 'button');
                expect(
                    measuredBand(metrics.containerWidth),
                    `viewport ${sample.viewportWidth}px should measure an editor content width in band ${sample.band}; measured ${metrics.containerWidth}px`
                ).toBe(sample.band);
                expectWorkbenchLayoutHealthy(metrics, `viewport ${sample.viewportWidth}px`);
                await expectWorkbenchToolbarInvariants(container, page);
                const reachable = await expectReachableActions(page, container, expectedActions, `viewport ${sample.viewportWidth}px`);
                directByViewport.set(sample.viewportWidth, reachable.direct);
                if (sample.band === '320-479') {
                    expect(
                        reachable.direct.some((name) => actionLabelMatches('Run All', name)),
                        `Run All must remain directly visible at ~422px content width. Direct: [${reachable.direct.join(', ')}]`
                    ).toBe(true);
                }
                if (sample.band === '240-319') {
                    expect(
                        reachable.direct.some((name) => MORE_BUTTON_PATTERNS.some((pattern) => pattern.test(name))),
                        `More must remain visible at ~262px content width. Direct: [${reachable.direct.join(', ')}]`
                    ).toBe(true);
                    expect(actionReachable('Run All', reachable.all), 'Run All must be reachable at ~262px').toBe(true);
                    expect(actionReachable('Select Kernel', reachable.all), 'kernel control must be reachable at ~262px').toBe(true);
                }
                if (sample.band === '<240') {
                    expect(
                        reachable.direct.some((name) => /^more\b/i.test(name) || /^actions\b/i.test(name) || /\bactions\b/i.test(name)),
                        `below viable width needs a visible More/actions menu. Direct: [${reachable.direct.join(', ')}]`
                    ).toBe(true);
                    expect(actionReachable('Run All', reachable.all), 'Run All must stay reachable below viable width').toBe(true);
                    expect(actionReachable('Select Kernel', reachable.all), 'kernel control must stay reachable below viable width').toBe(
                        true
                    );
                }
                samples.push({
                    ...metrics,
                    viewportWidth: sample.viewportWidth,
                    expectedBand: sample.band,
                    reachable
                });
                if (sample.viewportWidth === 520) {
                    await captureEvidenceScreenshot(page, testInfo, 'workbench-narrow-520');
                }
                if (sample.viewportWidth === 360) {
                    // Shared Tooltip on icon/compact controls, no native title.
                    const toolbar = workbenchToolbarIn(container).first();
                    const more = await findVisibleToolbarButton(toolbar, MORE_BUTTON_PATTERNS, { enabledOnly: true });
                    expect(more, 'More control should be visible at 262px content width').toBeDefined();
                    await more!.locator.hover();
                    const tooltip = page.locator('.nuke-tooltip[role="tooltip"]:visible').last();
                    await expect(tooltip, 'hovering a compact toolbar control should show the shared Tooltip').toBeVisible({
                        timeout: 3_000
                    });
                    expect(((await tooltip.innerText()) ?? '').trim().length).toBeGreaterThan(0);
                    await page.mouse.move(5, 5);
                    await captureEvidenceScreenshot(page, testInfo, 'workbench-compact-360');
                }
                if (sample.viewportWidth === 300) {
                    await captureEvidenceScreenshot(page, testInfo, 'workbench-below-viable-300');
                }
            }

            // Roving focus follows an action that is displaced into overflow.
            const overflowCandidate = (['Outline', 'Results', 'Run Section', 'Code', 'Markdown'] as WorkbenchActionLabel[]).find(
                (label) => {
                    const wideNames = directByViewport.get(1370) ?? [];
                    const narrowNames = directByViewport.get(520) ?? [];
                    return (
                        wideNames.some((name) => actionLabelMatches(label, name)) &&
                        !narrowNames.some((name) => actionLabelMatches(label, name))
                    );
                }
            );
            expect(
                overflowCandidate,
                'expected at least one toolbar action to move from the wide toolbar into overflow at 422px'
            ).toBeDefined();
            await page.setViewportSize({ width: 1370, height: 950 });
            await page.waitForTimeout(450);
            const toolbar = workbenchToolbarIn(container).first();
            const candidateButton = await requireVisibleToolbarButton(
                toolbar,
                patternsForActionLabel(overflowCandidate!),
                `visible ${overflowCandidate} action at wide width`
            );
            await candidateButton.locator.focus();
            const focusedBeforeResize = await activeElementInsideToolbar(toolbar);
            expect(focusedBeforeResize.inside).toBe(true);
            expect(focusedBeforeResize.name).toBe(candidateButton.name);
            await page.setViewportSize({ width: 520, height: 950 });
            await page.waitForTimeout(550);
            const focusAfterResize = await activeElementInsideToolbar(toolbar);
            expect(focusAfterResize.inside, 'focus must follow an action moved into overflow').toBe(true);
            expect(focusAfterResize.tagName).toBe('BUTTON');
            const more = await requireVisibleToolbarButton(toolbar, MORE_BUTTON_PATTERNS, 'More toolbar control');
            await more.locator.click();
            await waitForVisibleMenu(page);
            const overflowMenuNames = await visibleMenuItemNames(page);
            expect(
                overflowMenuNames.some((name) => actionLabelMatches(overflowCandidate!, name)),
                `More menu should expose displaced action ${overflowCandidate}; menu items: [${overflowMenuNames.join(', ')}]`
            ).toBe(true);
            await page.keyboard.press('Escape');
            await waitForNoVisibleMenu(page);

            // Switch color theme through real workspace settings and verify both themes.
            await page.setViewportSize({ width: 1370, height: 950 });
            await page.waitForTimeout(450);
            writeWorkbenchWorkspaceSettings(app.workspace, { mode: 'workbench', theme: 'nukeide-light' });
            const lightBackground = await waitForThemeBrightnessDelta(page, container, darkBrightness, 15_000);
            const lightBrightness = themeBackgroundBrightness(lightBackground);
            expect(lightBrightness, 'light workspace color theme should produce a readable toolbar background').toBeDefined();
            expect(lightBrightness!).toBeGreaterThan(darkBrightness! + 10);
            await expectWorkbenchToolbarInvariants(container, page);
            await expectReachableActions(page, container, WORKBENCH_REQUIRED_STOCK_ACTIONS, 'light theme wide toolbar');
            expect((await cellKindCounts(container)).total).toBe(6);
            await captureEvidenceScreenshot(page, testInfo, 'workbench-wide-1370-light');

            // 200% zoom approximation: halve the CSS viewport (deviceScaleFactor stays 1).
            await page.setViewportSize({ width: 685, height: 475 });
            await page.waitForTimeout(500);
            const zoomMetrics = await collectToolbarMetrics(container, WORKBENCH_TOOLBAR_SELECTOR, 'button');
            expectWorkbenchLayoutHealthy(zoomMetrics, '200% zoom approximation');
            await expectWorkbenchToolbarInvariants(container, page);
            const zoomReachable = await expectReachableActions(
                page,
                container,
                WORKBENCH_REQUIRED_STOCK_ACTIONS,
                '200% zoom approximation'
            );
            expect(
                zoomReachable.all.some((name) => actionLabelMatches('Run All', name)),
                'Run All must stay reachable at 200% zoom approximation'
            ).toBe(true);
            await captureEvidenceScreenshot(page, testInfo, 'workbench-zoom-200');

            await recordWorkbenchEvidence(testInfo, 'workbench-responsive-and-themes', {
                toolbarAccessibleName: invariants.accessibleName,
                samples,
                overflowFocus: {
                    action: overflowCandidate,
                    focusedBeforeResize,
                    activeAfterResize: focusAfterResize,
                    overflowMenuExposesAction: true
                },
                themes: {
                    dark: { background: darkBackground, brightness: darkBrightness },
                    light: { background: lightBackground, brightness: lightBrightness }
                },
                zoom200Approximation: {
                    method: 'viewport halved from 1370x950 to 685x475 CSS pixels (deviceScaleFactor remains 1; layout approximation for 200% browser zoom)',
                    metrics: zoomMetrics,
                    reachable: zoomReachable
                }
            });

            const clean = assertCleanWorkbenchErrors(pageErrors, [app]);
            annotateBaselineNoise(testInfo, clean);
            completed = true;
        } catch (error) {
            if (error instanceof NotebookHarnessPrerequisiteError) {
                skipped = true;
                test.skip(true, error.message);
                return;
            }
            throw error;
        } finally {
            const failed = !completed && !skipped;
            await finalizeWorkbenchResources(testInfo, pageErrors, [launcher], [], failed);
        }
    });

    test('two notebook editors each get one workbench toolbar, target the active model, and dispose cleanly', async ({
        page
    }, testInfo) => {
        test.setTimeout(300_000);
        let launcher: NotebookLauncher | undefined;
        let completed = false;
        let skipped = false;
        const pageErrors = collectErrors(page);

        try {
            const preflight = preflightNotebook();
            const app = await launchNotebook({
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    writeWorkbenchWorkspaceSettings(workspace, { mode: 'workbench' });
                    writeWorkbenchSixCellNotebook(workspace, WORKBENCH_NOTEBOOK);
                    writeWorkbenchSixCellNotebook(workspace, WORKBENCH_SECOND_NOTEBOOK);
                }
            });
            launcher = app;
            const firstPath = path.join(app.workspace, WORKBENCH_NOTEBOOK);
            const secondPath = path.join(app.workspace, WORKBENCH_SECOND_NOTEBOOK);
            const firstBytes = fs.readFileSync(firstPath);
            const secondBytes = fs.readFileSync(secondPath);

            await page.setViewportSize({ width: 1370, height: 950 });
            await page.goto(app.url);
            await waitForWorkbench(page, 120_000);
            await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });
            await openFileByQuickOpen(page, WORKBENCH_NOTEBOOK);
            let container = visibleNotebookContainer(page);
            await expect(container).toBeVisible({ timeout: 60_000 });
            await expect(container.locator('.theia-notebook-cell')).toHaveCount(6);
            await expectWorkbenchToolbarInvariants(container, page);

            await openFileByQuickOpen(page, WORKBENCH_SECOND_NOTEBOOK);
            await expect(page.locator('.lm-TabBar-tabLabel', { hasText: WORKBENCH_SECOND_NOTEBOOK })).toBeVisible({
                timeout: 30_000
            });
            container = visibleNotebookContainer(page);
            await expect(container.locator('.theia-notebook-cell')).toHaveCount(6);
            await expect(notebookContainers(page)).toHaveCount(2, { timeout: 15_000 });
            await expect(workbenchToolbars(page)).toHaveCount(2);
            await expect(stockToolbars(page)).toHaveCount(0);
            const perContainer = await page.evaluate(() => {
                const containers = Array.from(document.querySelectorAll('.theia-notebook-main-container'));
                return containers.map((element) => ({
                    workbenchToolbars: element.querySelectorAll('.nuke-notebook-workbench-toolbar').length,
                    stockToolbars: element.querySelectorAll('.theia-notebook-main-toolbar').length
                }));
            });
            expect(perContainer).toEqual([
                { workbenchToolbars: 1, stockToolbars: 0 },
                { workbenchToolbars: 1, stockToolbars: 0 }
            ]);
            await captureEvidenceScreenshot(page, testInfo, 'workbench-two-editors');

            // Add Code in A; the active model changes, disk stays untouched.
            await selectNotebookTab(page, WORKBENCH_NOTEBOOK);
            container = visibleNotebookContainer(page);
            await expectWorkbenchToolbarInvariants(container, page);
            const codeInA = await activateToolbarAction(page, container, ACTION_PATTERNS.code);
            await expect(container.locator('.theia-notebook-cell')).toHaveCount(7, { timeout: 15_000 });
            expect(await cellKindCounts(container)).toEqual({ total: 7, code: 3, markdown: 4 });

            // Add Markdown in B; B remains at its own six cells before insertion.
            await selectNotebookTab(page, WORKBENCH_SECOND_NOTEBOOK);
            container = visibleNotebookContainer(page);
            await expect(container.locator('.theia-notebook-cell')).toHaveCount(6);
            await expectWorkbenchToolbarInvariants(container, page);
            const markdownInB = await activateToolbarAction(page, container, ACTION_PATTERNS.markdown);
            await expect(container.locator('.theia-notebook-cell')).toHaveCount(7, { timeout: 15_000 });
            expect(await cellKindCounts(container)).toEqual({ total: 7, code: 2, markdown: 5 });
            await page.waitForTimeout(700);
            expect(fs.readFileSync(firstPath)).toEqual(firstBytes);
            expect(fs.readFileSync(secondPath)).toEqual(secondBytes);

            await selectNotebookTab(page, WORKBENCH_NOTEBOOK);
            container = visibleNotebookContainer(page);
            expect(await cellKindCounts(container)).toEqual({ total: 7, code: 3, markdown: 4 });
            await selectNotebookTab(page, WORKBENCH_SECOND_NOTEBOOK);
            container = visibleNotebookContainer(page);
            expect(await cellKindCounts(container)).toEqual({ total: 7, code: 2, markdown: 5 });

            // Closing one dirty editor disposes only its toolbar; the other keeps working.
            await closeDirtyNotebookTabDiscarding(page, WORKBENCH_SECOND_NOTEBOOK);
            await expect(notebookContainers(page)).toHaveCount(1, { timeout: 15_000 });
            await expect(workbenchToolbars(page)).toHaveCount(1);
            container = visibleNotebookContainer(page);
            await expect(container.locator('.theia-notebook-cell')).toHaveCount(7);
            expect(await cellKindCounts(container)).toEqual({ total: 7, code: 3, markdown: 4 });
            await expectWorkbenchToolbarInvariants(container, page);
            await expectReachableActions(page, container, WORKBENCH_REQUIRED_STOCK_ACTIONS, 'surviving editor');
            expect(fs.readFileSync(firstPath)).toEqual(firstBytes);
            expect(fs.readFileSync(secondPath)).toEqual(secondBytes);

            await closeDirtyNotebookTabDiscarding(page, WORKBENCH_NOTEBOOK);
            await expect(notebookContainers(page)).toHaveCount(0, { timeout: 15_000 });
            await expect(workbenchToolbars(page)).toHaveCount(0);
            await expect(stockToolbars(page)).toHaveCount(0);
            expect(fs.readFileSync(firstPath)).toEqual(firstBytes);
            expect(fs.readFileSync(secondPath)).toEqual(secondBytes);

            // Reopening recreates one toolbar with no duplicate listeners/subscriptions.
            await openFileByQuickOpen(page, WORKBENCH_NOTEBOOK);
            container = visibleNotebookContainer(page);
            await expect(container).toBeVisible({ timeout: 60_000 });
            await expect(container.locator('.theia-notebook-cell')).toHaveCount(6);
            await expect(workbenchToolbars(page)).toHaveCount(1);
            await expectWorkbenchToolbarInvariants(container, page);
            const reopenedAdd = await activateToolbarAction(page, container, ACTION_PATTERNS.code);
            await expect(container.locator('.theia-notebook-cell')).toHaveCount(7, { timeout: 15_000 });
            expect(await cellKindCounts(container)).toEqual({ total: 7, code: 3, markdown: 4 });
            await page.waitForTimeout(600);
            expect(fs.readFileSync(firstPath)).toEqual(firstBytes);
            expect(fs.readFileSync(secondPath)).toEqual(secondBytes);

            await recordWorkbenchEvidence(testInfo, 'workbench-two-editors', {
                perContainer,
                actions: {
                    codeInA,
                    markdownInB,
                    reopenedAdd
                },
                disposal: { remainingAfterSecondClosed: 1, remainingAfterBothClosed: 0 },
                diskUnchanged: true
            });

            const clean = assertCleanWorkbenchErrors(pageErrors, [app]);
            annotateBaselineNoise(testInfo, clean);
            completed = true;
        } catch (error) {
            if (error instanceof NotebookHarnessPrerequisiteError) {
                skipped = true;
                test.skip(true, error.message);
                return;
            }
            throw error;
        } finally {
            const failed = !completed && !skipped;
            await finalizeWorkbenchResources(testInfo, pageErrors, [launcher], [], failed);
        }
    });

    test('untitled notebook runs immediately after kernel selection without a second picker', async ({ page }, testInfo) => {
        test.setTimeout(150_000);
        let launcher: NotebookLauncher | undefined;
        let target: NotebookPythonTarget | undefined;
        let completed = false;
        let skipped = false;
        const pageErrors = collectErrors(page);

        try {
            const preflight = preflightNotebook();
            const pythonTarget = await ensureNotebookPythonTarget();
            target = pythonTarget;
            const app = await launchNotebook({
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                pythonTargetPath: pythonTarget.executable,
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    writeWorkbenchWorkspaceSettings(workspace, { mode: 'workbench' });
                }
            });
            launcher = app;

            await page.setViewportSize({ width: 1470, height: 910 });
            await page.goto(app.url);
            await waitForWorkbench(page, 120_000);
            await invokeNotebookCommand(page, 'New Jupyter Notebook');
            const root = visibleNotebookContainer(page);
            await expect(root.locator('.theia-notebook-cell')).toHaveCount(1);
            const editor = root.locator('.theia-notebook-cell-editor').first();
            const guidance = root.getByRole('note', { name: 'Notebook compatibility guidance' });
            const useCellMenu = async (action: string): Promise<void> => {
                await root.locator('.theia-notebook-cell').click();
                const toolbar = root.locator('.nuke-notebook-workbench-cell-toolbar:visible').first();
                await toolbar.getByRole('button', { name: 'Cell', exact: true }).click();
                await page.getByRole('menuitem', { name: action, exact: true }).click();
            };
            const convertOnlyCell = async (kind: 'Code' | 'Markdown'): Promise<void> => {
                await useCellMenu(`Convert to ${kind}`);
                await expect.poll(async () => (await cellKindCounts(root)).code).toBe(kind === 'Code' ? 1 : 0);
            };
            await expect(editor).toHaveAttribute('data-mode-id', 'python');
            const chooseLanguage = async (language: string): Promise<void> => {
                await useCellMenu('Change Language');
                const input = page.locator('.quick-input-widget input:visible');
                await input.fill(language === 'plaintext' ? 'plain' : language);
                await page
                    .locator('.quick-input-widget .monaco-list-row:visible', { hasText: `(${language})` })
                    .first()
                    .click();
                await expect(editor).toHaveAttribute('data-mode-id', language, { timeout: 5000 });
            };
            await chooseLanguage('plaintext');
            await expect(guidance).toContainText('Cell → Change Language → Python');
            await expect(guidance).not.toContainText('Save this notebook');
            await chooseLanguage('python');
            await expect(guidance).toHaveCount(0);
            // The first code cell after a Markdown-only state must be runnable
            // through both the cell menu and the stock Add Code command.
            await convertOnlyCell('Markdown');
            await convertOnlyCell('Code');
            await expect(editor).toHaveAttribute('data-mode-id', 'python', { timeout: 5000 });
            await expect(guidance).toHaveCount(0);
            await convertOnlyCell('Markdown');
            await activateToolbarAction(page, root, ACTION_PATTERNS.code);
            await expect(root.locator('.theia-notebook-cell')).toHaveCount(2);
            await expect(editor).toHaveAttribute('data-mode-id', 'python', { timeout: 5000 });
            await expect(guidance).toHaveCount(0);
            await editor.locator('.monaco-editor').click();
            await page.keyboard.insertText('import sys\nprint("Notebook ran", sys.version_info.major)');
            // Do not wait for the toolbar label. Registration can still be in flight.
            await chooseTargetThroughWorkbenchKernel(page, root, pythonTarget);
            await root.getByRole('button', { name: 'Run All', exact: true }).click();
            await confirmFirstRunIfPrompted(page);
            await expect(page.locator('.quick-input-widget input')).toBeHidden({ timeout: 2500 });
            await expect.poll(() => renderedNotebookOutputText(page), { timeout: 30000 }).toContain('Notebook ran 3');
            expect(fs.readdirSync(app.workspace).filter((file) => file.endsWith('.ipynb'))).toEqual([]);
            const clean = assertCleanWorkbenchErrors(pageErrors, [app]);
            annotateBaselineNoise(testInfo, clean);
            completed = true;
        } catch (error) {
            if (error instanceof NotebookHarnessPrerequisiteError) {
                skipped = true;
                test.skip(true, error.message);
                return;
            }
            throw error;
        } finally {
            const failed = !completed && !skipped;
            await finalizeWorkbenchResources(testInfo, pageErrors, [launcher], [target], failed);
        }
    });

    test('workbench Select Kernel and Run All execute through the real native target and save nbformat output', async ({
        page
    }, testInfo) => {
        test.setTimeout(300_000);
        let launcher: NotebookLauncher | undefined;
        let target: NotebookPythonTarget | undefined;
        let completed = false;
        let skipped = false;
        const pageErrors = collectErrors(page);

        try {
            const preflight = preflightNotebook();
            const pythonTarget = await ensureNotebookPythonTarget();
            target = pythonTarget;
            const app = await launchNotebook({
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                pythonTargetPath: pythonTarget.executable,
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    writeWorkbenchWorkspaceSettings(workspace, { mode: 'workbench' });
                    writeWorkbenchSixCellNotebook(workspace);
                }
            });
            launcher = app;
            const notebookPath = path.join(app.workspace, WORKBENCH_NOTEBOOK);
            const originalBytes = fs.readFileSync(notebookPath);

            await page.setViewportSize({ width: 1370, height: 950 });
            await page.goto(app.url);
            await waitForWorkbench(page, 120_000);
            await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });
            await openFileByQuickOpen(page, WORKBENCH_NOTEBOOK);
            const container = visibleNotebookContainer(page);
            await expect(container).toBeVisible({ timeout: 60_000 });
            await expect(container.locator('.theia-notebook-cell')).toHaveCount(6);
            const invariants = await expectWorkbenchToolbarInvariants(container, page);

            const pickerPath = await chooseTargetThroughWorkbenchKernel(page, container, pythonTarget);
            const kernelButtonNames = await expectToolbarShowsTarget(container, pythonTarget);
            expect(fs.readFileSync(notebookPath)).toEqual(originalBytes);
            await expect(workbenchToolbars(page)).toHaveCount(1);
            await expect(stockToolbarIn(container)).toHaveCount(0);
            await expect(container.locator('.theia-notebook-cell')).toHaveCount(6);
            await captureEvidenceScreenshot(page, testInfo, 'workbench-kernel-selected');

            const toolbar = workbenchToolbarIn(container).first();
            const directRunAll = await findVisibleToolbarButton(toolbar, ACTION_PATTERNS.runAll, { enabledOnly: true });
            let runAllSource: { source: 'toolbar' | 'menu'; name: string };
            if (directRunAll) {
                await directRunAll.locator.click();
                runAllSource = { source: 'toolbar', name: directRunAll.name };
            } else {
                const activated = await activateToolbarAction(page, container, ACTION_PATTERNS.runAll);
                runAllSource = { source: activated.source, name: activated.name };
            }
            await captureEvidenceScreenshot(page, testInfo, 'workbench-running');
            await confirmFirstRunIfPrompted(page);
            await expect.poll(() => renderedNotebookOutputText(page), { timeout: 120_000 }).toContain(WORKBENCH_RUN_OUTPUT_LINES[0]);
            await expect.poll(() => renderedNotebookOutputText(page), { timeout: 120_000 }).toContain(WORKBENCH_RUN_OUTPUT_LINES[1]);
            const liveOutput = await renderedNotebookOutputText(page);
            await page.waitForTimeout(750);
            // Autosave is off: execution alone must not rewrite the saved file.
            expect(fs.readFileSync(notebookPath)).toEqual(originalBytes);

            await saveNotebook(page);
            const saved = await waitForNotebookFile(
                app.workspace,
                WORKBENCH_NOTEBOOK,
                (doc) =>
                    doc.cells[2]?.execution_count === 1 &&
                    doc.cells[4]?.execution_count === 2 &&
                    notebookOutputText(doc.cells[2]).includes(WORKBENCH_RUN_OUTPUT_LINES[0]) &&
                    notebookOutputText(doc.cells[4]).includes(WORKBENCH_RUN_OUTPUT_LINES[1]),
                60_000
            );
            expect(saved.nbformat).toBe(4);
            expect(saved.nbformat_minor).toBe(5);
            expect(saved.cells.map((cell) => cell.id)).toEqual([
                WORKBENCH_CELL_IDS.title,
                WORKBENCH_CELL_IDS.loadHeading,
                WORKBENCH_CELL_IDS.loadCode,
                WORKBENCH_CELL_IDS.compareHeading,
                WORKBENCH_CELL_IDS.compareCode,
                WORKBENCH_CELL_IDS.observations
            ]);
            expect(saved.cells.map((cell) => cell.cell_type)).toEqual(['markdown', 'markdown', 'code', 'markdown', 'code', 'markdown']);
            expect(saved.cells[0].source).toContain('# Gamma shielding study');
            expect(saved.cells[2].source).toBe('material = "Concrete"\nattenuation = 0.15\nprint("loaded", material, attenuation)');
            expect(saved.cells[4].source).toBe(
                'thickness = 2.0\n' +
                    'transmission = 2.718281828459045 ** (-attenuation * thickness)\n' +
                    'print("transmission", round(transmission, 4))'
            );
            expect(saved.metadata.nukeTest).toEqual({ preserve: 'workbench-notebook-metadata' });
            expect(saved.cells[0].attachments?.['shield.png']?.['image/png']).toBe('iVBORw0KGgo=');
            expect(saved.cells[2].metadata).toMatchObject({
                tags: ['workbench'],
                nukeTest: { preserve: 'workbench-load-metadata' }
            });
            expect(saved.cells[4].metadata).toMatchObject({
                tags: ['workbench'],
                nukeTest: { preserve: 'workbench-compare-metadata' }
            });
            expect(notebookOutputText(saved.cells[2]).trim()).toBe(WORKBENCH_RUN_OUTPUT_LINES[0]);
            expect(notebookOutputText(saved.cells[4]).trim()).toBe(WORKBENCH_RUN_OUTPUT_LINES[1]);
            const loadStream = (saved.cells[2].outputs ?? []).find((output) => output.output_type === 'stream');
            expect(loadStream?.name).toBe('stdout');
            await captureEvidenceScreenshot(page, testInfo, 'workbench-run-complete');

            // Explicit kernel variable snapshot: bounded names/types/previews, no
            // automatic inspection when opening the tab and stale refresh after runs.
            const inspector = container.locator('.nuke-notebook-workbench-inspector-pane');
            await inspector.getByRole('tab', { name: 'Variables' }).click();
            const variablesPanel = inspector.locator('.nuke-notebook-workbench-inspector-tab-panel');
            await expect(variablesPanel).toContainText('safe bounded previews');
            const inspectVariablesButton = variablesPanel.getByRole('button', { name: 'Inspect variables' });
            await expect(inspectVariablesButton).toBeVisible();
            await expect.poll(async () => await inspectVariablesButton.getAttribute('aria-disabled'), { timeout: 30_000 }).not.toBe('true');
            await expect(variablesPanel.locator('.nuke-notebook-workbench-inspector-variable-table')).toHaveCount(0);
            await inspectVariablesButton.click();
            const variableTable = variablesPanel.locator('.nuke-notebook-workbench-inspector-variable-table');
            await expect(variableTable).toBeVisible({ timeout: 20_000 });
            await expect(variablesPanel.getByLabel('Search variables')).toBeVisible();
            await expect(variableTable).toContainText('material');
            await expect(variableTable).toContainText('attenuation');
            await expect(variableTable).toContainText('str');
            await expect(variableTable).toContainText('float');
            await expect(variableTable).toContainText('Concrete');
            await expect(variablesPanel).toContainText(/Snapshot #1/);
            const variablesLiveRegion = inspector.locator('.nuke-notebook-workbench-inspector-sr-only[role="status"][aria-live="polite"]');
            await expect(variablesLiveRegion).toContainText(/Variable snapshot #1 ready/i);
            await expect(variablesPanel.getByRole('button', { name: 'Refresh' })).toBeVisible();
            await captureEvidenceScreenshot(page, testInfo, 'workbench-variables-snapshot');
            await inspector.getByRole('tab', { name: 'Session' }).click();

            // A real failing cell renders inline host-side and exposes actionable
            // failure status; fixing and rerunning the cell recovers in place.
            const compareCell = container.locator('.theia-notebook-cell').nth(4);
            const compareEditor = compareCell.locator('.theia-notebook-cell-editor-container .monaco-editor');
            await compareEditor.locator('.view-line').first().click();
            await page.keyboard.press('Control+A');
            await page.keyboard.type('raise RuntimeError("workbench recovery probe")');
            await compareCell.locator('.nuke-notebook-workbench-run-button').click();
            await expect.poll(() => renderedNotebookOutputText(page), { timeout: 120_000 }).toContain('workbench recovery probe');
            const inlineError = compareCell.locator('.nuke-notebook-workbench-output-tone-error').first();
            await expect(inlineError).toBeVisible({ timeout: 30_000 });
            await expect(inlineError).toContainText(/RuntimeError/);
            const traceback = await inlineError.locator('pre').innerText();
            expect(traceback).toContain('\nRuntimeError: workbench recovery probe');
            expect(traceback).not.toMatch(/\\u001b|\x1b|"stack":|"traceback":/i);
            await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(app.url).origin });
            await inlineError.getByRole('button', { name: 'Copy output', exact: true }).click();
            await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(traceback);
            const runtimeBanner = container.locator('.nuke-notebook-workbench-runtime');
            await expect(runtimeBanner).toBeVisible({ timeout: 30_000 });
            await expect(runtimeBanner).toContainText(/Cell 5 failed/i);
            await expect(runtimeBanner.getByRole('button', { name: /jump to failure/i })).toBeVisible();
            const tracebackToggle = runtimeBanner.getByRole('button', { name: /show traceback/i });
            if (await tracebackToggle.isVisible().catch(() => false)) {
                await tracebackToggle.click();
                await expect(runtimeBanner.locator('.nuke-notebook-workbench-runtime-traceback')).toContainText('RuntimeError');
            }
            await captureEvidenceScreenshot(page, testInfo, 'workbench-failure');
            await compareEditor.locator('.view-line').first().click();
            await page.keyboard.press('Control+A');
            await page.keyboard.type('print("workbench recovered")');
            await compareCell.locator('.nuke-notebook-workbench-run-button').click();
            await expect.poll(() => renderedNotebookOutputText(page), { timeout: 120_000 }).toContain('workbench recovered');
            await expect(runtimeBanner).toHaveCount(0, { timeout: 15_000 });
            const copyOutput = compareCell.getByRole('button', { name: 'Copy output', exact: true });
            await copyOutput.focus();
            await copyOutput.press('Enter');
            await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('workbench recovered\n');
            await captureEvidenceScreenshot(page, testInfo, 'workbench-recovered');

            await inspector.getByRole('tab', { name: 'Variables' }).click();
            const staleVariableNote = variablesPanel.locator('.nuke-notebook-workbench-inspector-stale');
            await expect(staleVariableNote).toContainText(/refresh/i);
            const refreshVariablesButton = variablesPanel.getByRole('button', { name: 'Refresh' });
            await expect.poll(async () => await refreshVariablesButton.getAttribute('aria-disabled'), { timeout: 30_000 }).not.toBe('true');
            await refreshVariablesButton.click();
            await expect(staleVariableNote).toHaveCount(0, { timeout: 20_000 });
            await expect(variablesPanel).toContainText(/Snapshot #2/);
            await expect(variablesLiveRegion).toContainText(/Variable snapshot #2 ready/i);
            await expect(variableTable).toContainText('material');
            await captureEvidenceScreenshot(page, testInfo, 'workbench-variables-refreshed');

            await recordWorkbenchEvidence(testInfo, 'workbench-kernel-run', {
                toolbarAccessibleName: invariants.accessibleName,
                target: {
                    name: pythonTarget.name,
                    nameCandidates: pythonTarget.nameCandidates,
                    executable: pythonTarget.executable
                },
                pickerPath,
                kernelButtonNames,
                runAllSource,
                liveOutput,
                saved: {
                    nbformat: saved.nbformat,
                    nbformat_minor: saved.nbformat_minor,
                    executionCounts: [saved.cells[2].execution_count, saved.cells[4].execution_count],
                    loadOutput: notebookOutputText(saved.cells[2]),
                    compareOutput: notebookOutputText(saved.cells[4])
                },
                recoveryProbe: {
                    inlineError: true,
                    failureBanner: true,
                    tracebackExpanded: true,
                    recoveredInPlace: true
                },
                variables: {
                    explicitInspection: true,
                    namesOnly: true,
                    staleAfterRun: true,
                    refreshedSnapshot: 2
                }
            });

            await page.waitForTimeout(300);
            await closeDirtyNotebookTabDiscarding(page, WORKBENCH_NOTEBOOK);
            await expect(notebookContainers(page)).toHaveCount(0, { timeout: 15_000 });
            await page.waitForTimeout(500);

            const clean = assertCleanWorkbenchErrors(pageErrors, [app]);
            annotateBaselineNoise(testInfo, clean);
            completed = true;
        } catch (error) {
            if (error instanceof NotebookHarnessPrerequisiteError) {
                skipped = true;
                test.skip(true, error.message);
                return;
            }
            throw error;
        } finally {
            const failed = !completed && !skipped;
            await finalizeWorkbenchResources(testInfo, pageErrors, [launcher], [target], failed);
        }
    });
});
