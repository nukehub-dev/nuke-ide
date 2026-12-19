import * as fs from 'fs';
import * as path from 'path';
import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {
    OPENFOAM_STATE_SCHEMA_VERSION,
    createDefaultOpenFOAMState
} from '../../extensions/openfoam-studio/src/common/openfoam-state-schema';
import { collectErrors, openFileByQuickOpen, runCommand, waitForWorkbench } from './helpers';

/**
 * OpenFOAM Studio accessibility audit.
 *
 * Scans the five dashboard tabs in light and dark themes, checks the shared tab
 * pattern and keyboard journey, opens the OpenMC handoff dialog, and verifies
 * the narrow layout. Scans stay scoped to OpenFOAM-owned roots so upstream
 * Theia chrome is outside the audit.
 */

test.setTimeout(300_000);

type AxeAnalysis = Awaited<ReturnType<AxeBuilder['analyze']>>;
type AxeViolation = AxeAnalysis['violations'][number];

function seriousViolations(results: AxeAnalysis): AxeViolation[] {
    return results.violations.filter((violation) => violation.impact === 'serious' || violation.impact === 'critical');
}

function describeViolations(violations: readonly AxeViolation[]): string {
    return violations
        .map(
            (violation) =>
                `${violation.id} (${violation.impact}): ${violation.help}\n${violation.nodes
                    .map((node) => `  ${node.target.join(' ')} — ${node.failureSummary ?? ''}`)
                    .join('\n')}`
        )
        .join('\n\n');
}

async function scan(page: Page, selector: string): Promise<void> {
    const results = await new AxeBuilder({ page }).include(selector).analyze();
    const serious = seriousViolations(results);
    expect(serious, `axe serious/critical violations in ${selector}:\n${describeViolations(serious)}`).toEqual([]);
}

async function prepareTheme(page: Page, theme: 'dark' | 'light'): Promise<void> {
    const themeId = theme === 'dark' ? 'nukeide-dark' : 'nukeide-light';
    const label = theme === 'dark' ? 'Dark' : 'Light';
    await page.addInitScript(
        ({ id, name }) => {
            localStorage.setItem('theme', id);
            localStorage.setItem('nuke-theme', JSON.stringify({ id, label: name }));
        },
        { id: themeId, name: label }
    );
}

async function openDashboard(page: Page, theme: 'dark' | 'light') {
    await prepareTheme(page, theme);
    const errors = collectErrors(page);
    await page.goto('/');
    await waitForWorkbench(page);
    await runCommand(page, 'Open OpenFOAM Studio');
    const dashboard = page.locator('.openfoam-widget.openfoam-dashboard');
    await expect(dashboard).toBeVisible({ timeout: 30_000 });
    await expect(dashboard.locator('.openfoam-landing')).toBeVisible();
    const referenceSummary = dashboard.locator('.openfoam-reference-library > summary');
    await referenceSummary.click();
    await scan(page, '.openfoam-landing');
    await dashboard.locator('.openfoam-landing-gallery .openfoam-starter-card').filter({ hasText: 'Guided 1D reactor slab' }).click();
    await expect(dashboard.locator('.openfoam-tab-bar')).toBeVisible();
    return { dashboard, errors };
}

async function assertTabPattern(dashboard: ReturnType<Page['locator']>): Promise<void> {
    const tablist = dashboard.getByRole('tablist');
    await expect(tablist).toBeVisible();
    const tabs = tablist.getByRole('tab');
    await expect(tabs).toHaveCount(5);
    const panel = dashboard.locator('.openfoam-tab-panel');
    await expect(panel).toBeVisible();
    const panelId = await panel.getAttribute('id');
    expect(panelId).toBeTruthy();
    const selected = tablist.locator('[role="tab"][aria-selected="true"]');
    await expect(selected).toHaveCount(1);
    await expect(selected).toHaveAttribute('tabindex', '0');
    await expect(selected).toHaveAttribute('aria-controls', panelId ?? '');
    await expect(panel).toHaveAttribute('aria-labelledby', (await selected.getAttribute('id')) ?? '');
    for (const tab of await tablist.locator('[role="tab"][aria-selected="false"]').all()) {
        await expect(tab).toHaveAttribute('tabindex', '-1');
    }
}

async function scanEveryTab(page: Page, dashboard: ReturnType<Page['locator']>): Promise<void> {
    const tabs = dashboard.getByRole('tab');
    for (let index = 0; index < (await tabs.count()); index += 1) {
        const tab = tabs.nth(index);
        await tab.click();
        await expect(tab).toHaveAttribute('aria-selected', 'true');
        await scan(page, '.openfoam-widget');
    }
}

async function keyboardJourney(page: Page, dashboard: ReturnType<Page['locator']>): Promise<void> {
    const tab = (name: string) => dashboard.locator('.openfoam-tab-bar .openfoam-tab', { hasText: name });
    await tab('Case').click();
    await expect(tab('Case')).toBeFocused();

    await page.keyboard.press('ArrowRight');
    await expect(tab('Materials & Nuclear Data')).toHaveAttribute('aria-selected', 'true');
    await expect(tab('Materials & Nuclear Data')).toBeFocused();

    await page.keyboard.press('End');
    await expect(tab('Sweeps')).toHaveAttribute('aria-selected', 'true');
    await expect(tab('Sweeps')).toBeFocused();

    await page.keyboard.press('Home');
    await expect(tab('Case')).toHaveAttribute('aria-selected', 'true');
    await expect(tab('Case')).toBeFocused();

    await page.keyboard.press('ArrowLeft');
    await expect(tab('Sweeps')).toHaveAttribute('aria-selected', 'true');
    await expect(tab('Sweeps')).toBeFocused();

    await page.keyboard.press('Space');
    await expect(tab('Sweeps')).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await expect(tab('Sweeps')).toHaveAttribute('aria-selected', 'true');
}

async function auditTheme(page: Page, theme: 'dark' | 'light', projectFile: string): Promise<void> {
    const { dashboard, errors } = await openDashboard(page, theme);
    await assertTabPattern(dashboard);
    await scanEveryTab(page, dashboard);
    await keyboardJourney(page, dashboard);

    await runCommand(page, 'Open OpenFOAM Run Monitor');
    const monitor = page.locator('.openfoam-run-monitor-widget');
    await expect(monitor).toBeVisible({ timeout: 30_000 });
    await scan(page, '.openfoam-run-monitor-widget');

    await runCommand(page, 'Open OpenFOAM Results Outline');
    const outline = page.locator('.openfoam-results-outline-widget');
    await expect(outline).toBeVisible({ timeout: 30_000 });
    await scan(page, '.openfoam-results-outline-widget');

    // Explicit scans for the first-run guide, run next-step,
    // report card, and disabled run comparison controls.
    await page.getByRole('tab', { name: 'Case', exact: true }).click();
    await expect(dashboard.locator('.openfoam-quick-start')).toBeVisible();
    await expect(dashboard.getByRole('button', { name: 'Hide quick start guide', exact: true })).toBeVisible();
    await scan(page, '.openfoam-quick-start');

    // Ask AI menu: scan the open popup and exercise its keyboard contract.
    const askTrigger = dashboard.getByRole('button', { name: 'Ask AI about this case', exact: true });
    const askAvailable = await askTrigger.waitFor({ state: 'visible', timeout: 10_000 }).then(
        () => true,
        () => false
    );
    if (askAvailable) {
        const askMenu = page.locator('.nuke-ask-ai-menu-popup');
        await askTrigger.click();
        await expect(askMenu).toBeVisible();
        await expect(askMenu).toHaveAttribute('role', 'menu');
        await scan(page, '.openfoam-widget');
        await page.keyboard.press('Escape');
        await expect(askMenu).toBeHidden();
        await expect(askTrigger).toBeFocused();

        await page.keyboard.press('Enter');
        await expect(askMenu).toBeVisible();
        const askItems = askMenu.getByRole('menuitem');
        await expect(askItems.first()).toBeFocused();
        await page.keyboard.press('ArrowDown');
        await expect(askItems.nth(1)).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(askMenu).toBeHidden();
        await expect(askTrigger).toBeFocused();
    }

    await page.getByRole('tab', { name: 'Run', exact: true }).click();
    await expect(dashboard.locator('.openfoam-run-next-step')).toBeVisible();
    await scan(page, '.openfoam-run-next-step');
    await page.getByRole('tab', { name: 'Results', exact: true }).click();
    const resultsViews = dashboard.getByRole('tablist', { name: 'Results views' });
    await expect(resultsViews.getByRole('tab', { name: 'Overview', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(resultsViews.getByRole('tab', { name: 'Fields', exact: true })).toBeDisabled();
    await expect(resultsViews.getByRole('tab', { name: 'Sampling', exact: true })).toBeDisabled();
    await scan(page, '.openfoam-results-views');
    await expect(dashboard.locator('.openfoam-report-card')).toBeVisible();
    await scan(page, '.openfoam-report-card');
    await expect(dashboard.getByRole('button', { name: 'Compare runs', exact: true })).toBeDisabled();
    await scan(page, '.openfoam-compare-actions');

    // New Project template picker.
    await page.getByRole('tab', { name: 'Case', exact: true }).click();
    const newProjectButton = dashboard.getByRole('button', { name: 'New project', exact: true });
    await newProjectButton.click();
    const picker = page.locator('.openfoam-new-project-dialog');
    await expect(picker).toBeVisible({ timeout: 30_000 });
    await expect
        .poll(() => page.evaluate(() => document.querySelector('.openfoam-new-project-dialog')?.contains(document.activeElement) ?? false))
        .toBe(true);
    await scan(page, '.openfoam-new-project-dialog');
    await page.keyboard.press('Escape');
    await expect(picker).toBeHidden();

    // The `.nuke-openfoam` open handler and the handoff dialog share the same
    // project and dialog components used by the smoke path.
    await openFileByQuickOpen(page, path.basename(projectFile));
    await expect(dashboard.locator('.openfoam-header-title-text')).toContainText('Guided 1D slab');
    await expect(page.locator('.theia-notifications-overlay').getByText('Opened ffn-a11y-slab.nuke-openfoam.').first()).toBeVisible();
    await page.waitForTimeout(1000);
    await page.getByRole('tab', { name: 'Materials & Nuclear Data', exact: true }).click();
    await expect(page.getByRole('tab', { name: 'Materials & Nuclear Data', exact: true })).toHaveAttribute('aria-selected', 'true');
    await dashboard.getByRole('button', { name: 'From OpenMC…', exact: true }).click();
    const dialog = page.locator('.openfoam-openmc-dialog');
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await expect
        .poll(() => page.evaluate(() => document.querySelector('.openfoam-openmc-dialog')?.contains(document.activeElement) ?? false))
        .toBe(true);
    await scan(page, '.openfoam-openmc-dialog');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    // Narrow dock: tabs scroll and the active panel stays usable.
    await page.setViewportSize({ width: 800, height: 900 });
    await page.getByRole('tab', { name: 'Case', exact: true }).click();
    await expect(page.getByRole('tab', { name: 'Case', exact: true })).toHaveAttribute('aria-selected', 'true');
    await scan(page, '.openfoam-widget');

    expect(errors.filter((error) => !error.includes('l10n') && !error.includes('localization bundles'))).toEqual([]);
}

const CASES_DIRECTORY = path.resolve('openfoam-cases');
const HANDOFF_PROJECT = path.join(CASES_DIRECTORY, 'ffn-a11y-slab.nuke-openfoam');

test.describe('openfoam studio accessibility', () => {
    test.beforeAll(() => {
        fs.mkdirSync(CASES_DIRECTORY, { recursive: true });
        fs.writeFileSync(
            HANDOFF_PROJECT,
            JSON.stringify({ version: OPENFOAM_STATE_SCHEMA_VERSION, state: createDefaultOpenFOAMState() }, null, 2),
            'utf8'
        );
    });

    test.afterAll(() => {
        fs.rmSync(HANDOFF_PROJECT, { force: true });
        if (fs.existsSync(CASES_DIRECTORY) && fs.readdirSync(CASES_DIRECTORY).length === 0) {
            fs.rmdirSync(CASES_DIRECTORY);
        }
    });

    for (const theme of ['light', 'dark'] as const) {
        test(`tabs, keyboard, handoff, and narrow layout are accessible in ${theme}`, async ({ page }) => {
            await auditTheme(page, theme, HANDOFF_PROJECT);
        });
    }
});
