import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { collectErrors, openFileByQuickOpen, runCommand, waitForWorkbench, warmQuickOpen } from './helpers';

/**
 * FESTIM accessibility audit.
 *
 * The solver-free TDS fixture drives every dashboard tab and the key dialogs.
 * Scans are scoped to FESTIM-owned roots (`.festim-widget` and the dialog
 * boxes), so upstream Theia chrome is outside the audit. Serious/critical
 * violations fail. The documented exception list stays empty on purpose:
 * FESTIM-owned violations are fixed, never suppressed.
 */

test.setTimeout(300_000);

type AxeAnalysis = Awaited<ReturnType<AxeBuilder['analyze']>>;
type AxeViolation = AxeAnalysis['violations'][number];

interface UpstreamException {
    readonly rule: string;
    readonly target: string;
    readonly reason: string;
}

/** Known upstream-only violations; none are needed while scans stay FESTIM-scoped. */
const UPSTREAM_EXCEPTIONS: readonly UpstreamException[] = [];

function isUpstreamException(violation: AxeViolation): boolean {
    return UPSTREAM_EXCEPTIONS.some(
        (exception) =>
            exception.rule === violation.id &&
            violation.nodes.every((node) => node.target.some((target) => String(target).includes(exception.target)))
    );
}

function seriousViolations(results: AxeAnalysis): AxeViolation[] {
    return results.violations.filter(
        (violation) => (violation.impact === 'serious' || violation.impact === 'critical') && !isUpstreamException(violation)
    );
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

async function openTdsFixture(page: Page, theme: 'dark' | 'light') {
    await prepareTheme(page, theme);
    const errors = collectErrors(page);
    await page.goto('/');
    await waitForWorkbench(page);
    await warmQuickOpen(page);
    await openFileByQuickOpen(page, 'tds-demo.nuke-festim');
    const dashboard = page.locator('.festim-widget');
    await expect(dashboard).toBeVisible({ timeout: 30_000 });
    await expect(dashboard.locator('.festim-tab-bar')).toBeVisible();
    const expectedBackground = theme === 'dark' ? '#1e1e1e' : '#fdfcf9';
    await expect
        .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--theia-editor-background').trim()))
        .toBe(expectedBackground);
    return { dashboard, errors };
}

/** Create the validated 1D TDS template without relying on the workspace file index. */
async function openTdsTemplate(page: Page, theme: 'dark' | 'light') {
    await prepareTheme(page, theme);
    const errors = collectErrors(page);
    await page.goto('/');
    await waitForWorkbench(page);
    await runCommand(page, 'FESTIM/View: Open FESTIM Dashboard');
    const dashboard = page.locator('.festim-widget');
    await expect(dashboard).toBeVisible({ timeout: 30_000 });
    await dashboard.getByRole('button', { name: 'New project' }).click();
    const dialog = page.locator('.new-project-dialog');
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await dialog.locator('.new-project-card', { hasText: '1D TDS' }).click();
    await dialog.getByRole('button', { name: 'Create Project' }).click();
    await expect(dialog).toBeHidden();
    await expect(dashboard.locator('.festim-tab-bar')).toBeVisible();
    const expectedBackground = theme === 'dark' ? '#1e1e1e' : '#fdfcf9';
    await expect
        .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--theia-editor-background').trim()))
        .toBe(expectedBackground);
    return { dashboard, errors };
}

/** Scan the whole FESTIM dashboard with every tab selected in order. */
async function scanEveryTab(page: Page, dashboard: ReturnType<Page['locator']>): Promise<void> {
    const tabs = dashboard.getByRole('tab');
    const count = await tabs.count();
    expect(count).toBeGreaterThanOrEqual(13);
    for (let index = 0; index < count; index += 1) {
        const tab = tabs.nth(index);
        await tab.click();
        await expect(tab).toHaveAttribute('aria-selected', 'true');
        await expect(dashboard.locator('.festim-tab-pane').first()).toBeVisible();
        await scan(page, '.festim-widget');
    }
}

/** Open a dialog from a trigger, scan its box, close with Escape, and check focus return. */
async function scanDialog(
    page: Page,
    trigger: ReturnType<Page['locator']>,
    dialogSelector: string,
    expectedFocusTestId?: string
): Promise<void> {
    await trigger.click();
    const dialog = page.locator(dialogSelector);
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await expect
        .poll(() =>
            page.evaluate((selector) => document.querySelector(selector)?.contains(document.activeElement) ?? false, dialogSelector)
        )
        .toBe(true);
    await scan(page, dialogSelector);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    if (expectedFocusTestId !== undefined) {
        await expect(page.locator(expectedFocusTestId)).toBeFocused();
    }
}

async function assertTabPattern(page: Page, dashboard: ReturnType<Page['locator']>): Promise<void> {
    const tablist = dashboard.getByRole('tablist');
    await expect(tablist).toBeVisible();
    const tabs = tablist.getByRole('tab');
    expect(await tabs.count()).toBeGreaterThanOrEqual(13);
    const panel = dashboard.getByRole('tabpanel');
    await expect(panel).toBeVisible();
    const panelId = await panel.getAttribute('id');
    expect(panelId).toBeTruthy();
    const selected = tablist.locator('[role="tab"][aria-selected="true"]');
    await expect(selected).toHaveCount(1);
    await expect(selected).toHaveAttribute('tabindex', '0');
    await expect(selected).toHaveAttribute('aria-controls', panelId ?? '');
    await expect(panel).toHaveAttribute('aria-labelledby', (await selected.getAttribute('id')) ?? '');
    const inactive = tablist.locator('[role="tab"][aria-selected="false"]');
    for (const tab of await inactive.all()) {
        await expect(tab).toHaveAttribute('tabindex', '-1');
    }
}

async function keyboardTabJourney(page: Page, dashboard: ReturnType<Page['locator']>): Promise<void> {
    const tab = (name: string) => dashboard.locator('.festim-tab-bar .festim-tab', { hasText: name });
    await tab('Mesh').click();
    await expect(tab('Mesh')).toBeFocused();

    await page.keyboard.press('ArrowRight');
    await expect(tab('Materials')).toHaveAttribute('aria-selected', 'true');
    await expect(tab('Materials')).toBeFocused();

    await page.keyboard.press('End');
    await expect(tab('Results')).toHaveAttribute('aria-selected', 'true');
    await expect(tab('Results')).toBeFocused();

    await page.keyboard.press('Home');
    await expect(tab('Mesh')).toHaveAttribute('aria-selected', 'true');
    await expect(tab('Mesh')).toBeFocused();

    // ArrowLeft wraps from the first tab to the last.
    await page.keyboard.press('ArrowLeft');
    await expect(tab('Results')).toHaveAttribute('aria-selected', 'true');
    await expect(tab('Results')).toBeFocused();

    // Enter/Space keep the focused tab selected without moving focus to the panel.
    await page.keyboard.press('Space');
    await expect(tab('Results')).toHaveAttribute('aria-selected', 'true');
    await expect(tab('Results')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(tab('Results')).toHaveAttribute('aria-selected', 'true');
    await expect(tab('Results')).toBeFocused();
}

async function reviewDialogFocusTrap(page: Page, dashboard: ReturnType<Page['locator']>): Promise<void> {
    const reviewButton = dashboard.locator('.festim-run-actions button.festim-run-review-button');
    await reviewButton.focus();
    await page.keyboard.press('Enter');
    const dialog = page.locator('.festim-run-review-dialog');
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await expect
        .poll(() => page.evaluate(() => document.querySelector('.festim-run-review-dialog')?.contains(document.activeElement) ?? false))
        .toBe(true);
    await scan(page, '.festim-run-review-dialog');

    // Shift+Tab from the first control wraps to the last; Tab from there wraps back.
    const close = dialog.locator('.nuke-dialog-close');
    await close.focus();
    await page.keyboard.press('Shift+Tab');
    expect(await page.evaluate(() => document.activeElement?.closest('.festim-run-review-dialog') !== null)).toBe(true);
    expect(await page.evaluate(() => document.activeElement?.classList.contains('nuke-dialog-close') ?? false)).toBe(false);
    await page.keyboard.press('Tab');
    await expect(close).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(reviewButton).toBeFocused();
}

async function auditTheme(page: Page, theme: 'dark' | 'light'): Promise<void> {
    const { dashboard, errors } = theme === 'dark' ? await openTdsFixture(page, theme) : await openTdsTemplate(page, theme);
    await assertTabPattern(page, dashboard);
    await scanEveryTab(page, dashboard);
    await keyboardTabJourney(page, dashboard);

    await reviewDialogFocusTrap(page, dashboard);

    await dashboard.locator('.festim-tab-bar .festim-tab', { hasText: 'Results' }).click();
    await scanDialog(
        page,
        dashboard.getByRole('button', { name: 'Restart from checkpoint…' }),
        '.festim-restart-dialog',
        '.festim-restart-button'
    );
    await scanDialog(page, dashboard.getByRole('button', { name: 'Scalar sweep…' }), '.festim-sweep-dialog', '.festim-run-sweep-open');

    await dashboard.locator('.festim-tab-bar .festim-tab', { hasText: 'Sources & ICs' }).click();
    await scanDialog(page, dashboard.getByRole('button', { name: 'From OpenMC' }), '.festim-handoff-dialog');

    const newProjectButton = dashboard.getByRole('button', { name: 'New project' });
    await newProjectButton.focus();
    await page.keyboard.press('Enter');
    const newProject = page.locator('.new-project-dialog');
    await expect(newProject).toBeVisible();
    await scan(page, '.new-project-dialog');
    await expect
        .poll(() => page.evaluate(() => document.querySelector('.new-project-dialog')?.contains(document.activeElement) ?? false))
        .toBe(true);
    await page.keyboard.press('Escape');
    await expect(newProject).toBeHidden();
    await expect(newProjectButton).toBeFocused();

    // Narrow dock: wrapping tabs and the panel stay usable and clean.
    await page.setViewportSize({ width: 800, height: 900 });
    await dashboard.locator('.festim-tab-bar .festim-tab', { hasText: 'Mesh' }).click();
    await scan(page, '.festim-widget');
    const bar = await dashboard.locator('.festim-tab-bar').evaluate((element) => ({
        flexWrap: getComputedStyle(element).flexWrap,
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth
    }));
    expect(bar.flexWrap).toBe('wrap');
    expect(bar.scrollWidth).toBeLessThanOrEqual(bar.clientWidth + 1);

    const severe = errors.filter((error) => !error.includes('l10n') && !error.includes('localization bundles'));
    expect(severe, `console/page errors in the ${theme} theme:\n${severe.join('\n')}`).toEqual([]);
}

test.describe('festim accessibility', () => {
    test('empty-state actions keep names, focus and reachability at compact container widths', async ({ page }) => {
        test.setTimeout(300_000);
        const errors = collectErrors(page);
        await prepareTheme(page, 'light');
        await page.goto('/');
        await waitForWorkbench(page);
        await runCommand(page, 'Nuke: Focus Tools Sidebar');
        await runCommand(page, 'Open Feature Tree');
        await expect(page.locator('.cad-feature-tree-panel').first()).toBeVisible({ timeout: 30_000 });
        await runCommand(page, 'FESTIM/View: Open FESTIM Dashboard');
        const dashboard = page.locator('.festim-widget:visible').first();
        await expect(dashboard).toBeVisible({ timeout: 30_000 });
        const landing = dashboard.locator('.nuke-empty-state').filter({ hasText: 'No FESTIM project' });
        const actions = landing.locator('.nuke-empty-state-actions');
        const browse = actions.getByRole('button', { name: 'Browse templates', exact: true });
        const open = actions.getByRole('button', { name: 'Open project', exact: true });
        await expect(browse).toBeVisible();
        await expect(open).toBeVisible();

        const initialViewport = page.viewportSize();
        expect(initialViewport).not.toBeNull();
        const initialWidth = await dashboard.evaluate((element) => element.getBoundingClientRect().width);
        const overhead = initialViewport!.width - initialWidth;
        const setContainerWidth = async (target: number): Promise<number> => {
            await page.setViewportSize({ width: Math.round(target + overhead), height: 900 });
            await expect
                .poll(async () => Math.round(await dashboard.evaluate((element) => element.getBoundingClientRect().width)), {
                    timeout: 10_000
                })
                .toBe(target);
            return dashboard.evaluate((element) => element.getBoundingClientRect().width);
        };

        for (const target of [1100, 722, 496, 270]) {
            const actual = await setContainerWidth(target);
            expect(Math.abs(actual - target)).toBeLessThanOrEqual(2);
            const compact = actual <= 560;
            for (const button of [browse, open]) {
                await expect(button).toBeVisible();
                await expect(button).toBeInViewport();
                const box = await button.boundingBox();
                expect(box).not.toBeNull();
                expect(box!.width).toBeGreaterThan(0);
                expect(box!.height).toBeGreaterThan(0);
                await expect(button.locator('i.codicon').first()).toHaveAttribute('aria-hidden', 'true');
                const label = button.locator('.festim-action-label');
                if (compact) {
                    await expect(label).toBeHidden();
                } else {
                    await expect(label).toBeVisible();
                }
            }
            if (target === 270) {
                await browse.hover();
                const tooltip = page.locator('.nuke-tooltip:visible').filter({
                    hasText: 'Browse the starter templates with editable parameters.'
                });
                await expect(tooltip).toBeVisible({ timeout: 10_000 });
                await page.mouse.move(0, 0);
                await scan(page, '.festim-widget');
            }
        }

        // A live wide-to-narrow transition keeps the focused action named and usable.
        await setContainerWidth(1100);
        await open.focus();
        await expect(open).toBeFocused();
        const narrowWidth = await setContainerWidth(270);
        expect(narrowWidth).toBeLessThanOrEqual(560);
        await expect(open).toBeFocused();
        await page.keyboard.press('Enter');
        const fileDialog = page
            .locator('.dialogOverlay')
            .filter({ has: page.locator('.theia-FileDialog') })
            .last();
        await expect(fileDialog).toBeVisible({ timeout: 30_000 });
        await page.keyboard.press('Escape');
        await expect(fileDialog).toBeHidden();
        await open.focus();
        await expect(open).toBeFocused();

        await browse.focus();
        await page.keyboard.press('Enter');
        const newProject = page.locator('.new-project-dialog');
        await expect(newProject).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(newProject).toBeHidden();
        await expect(browse).toBeFocused();

        await page.emulateMedia({ forcedColors: 'active' });
        await expect(browse).toBeVisible();
        await expect(open).toBeVisible();
        await expect(browse).toHaveAccessibleName('Browse templates');
        await expect(open).toHaveAccessibleName('Open project');
        await scan(page, '.festim-widget');
        await page.emulateMedia({ forcedColors: 'none' });

        const severe = errors.filter((error) => !error.includes('l10n') && !error.includes('localization bundles'));
        expect(severe, `console/page errors during compact FESTIM accessibility check:\n${severe.join('\n')}`).toEqual([]);
    });

    test('dark theme: tabs, dialogs, keyboard journey, and axe serious/critical pass', async ({ page }) => {
        await auditTheme(page, 'dark');
    });

    test('light theme: tabs, dialogs, keyboard journey, and axe serious/critical pass', async ({ page }) => {
        await auditTheme(page, 'light');
    });

    test('AI insight dialog passes axe and restores focus', async ({ page }) => {
        const { dashboard, errors } = await openTdsTemplate(page, 'dark');
        await dashboard.locator('.festim-tab-bar .festim-tab', { hasText: 'Materials' }).click();
        const d0 = dashboard.locator('input[aria-label="Material 1 D0"]');
        await expect(d0).toBeVisible();
        await d0.fill('0');
        await dashboard.locator('.festim-tab-bar .festim-tab', { hasText: 'Results' }).click();
        await expect(dashboard.locator('.festim-run-actions')).toBeVisible({ timeout: 30_000 });
        await dashboard.getByRole('button', { name: 'Review & Run' }).click();
        const review = dashboard.locator('.festim-run-review-dialog');
        await expect(review).toBeVisible();
        await review
            .locator('.festim-run-review-finding')
            .first()
            .getByRole('button', { name: /^Explain finding:/ })
            .click();
        const insight = dashboard.locator('.festim-ai-insight-dialog');
        await expect(insight).toBeVisible({ timeout: 30_000 });
        await expect(insight).toContainText('FESTIM finding explanation');
        await scan(page, '.festim-ai-insight-dialog');
        await page.keyboard.press('Escape');
        await expect(insight).toBeHidden();
        const severe = errors.filter((error) => !error.includes('l10n') && !error.includes('localization bundles'));
        expect(severe, `console/page errors:\n${severe.join('\n')}`).toEqual([]);
    });
});
