import { test, expect } from '@playwright/test';
import { closeAllEditors, collectErrors, runCommand, waitForWorkbench } from './helpers';

test.use({ viewport: { width: 1280, height: 800 } });
test.setTimeout(180_000);

test('sketch suggestions use the selected entities and diagnostics highlight individual dimensions', async ({ page }, testInfo) => {
    const errors = collectErrors(page);
    await page.goto('/');
    await waitForWorkbench(page);
    await closeAllEditors(page);
    await runCommand(page, 'New CAD Document');
    const viewport = page.locator('.cad-viewport').first();
    await viewport.locator('.cad-template-picker button', { hasText: 'Empty document' }).first().click();
    await viewport.locator('.cad-sketch-datum-picker button', { hasText: 'Start Sketch' }).first().click();
    const bar = viewport.locator('.cad-sketch-constraint-bar');
    await expect(bar).toBeVisible();
    const suggestions = bar.getByRole('group', { name: 'Suggested constraints' });
    const action = (name: string) => suggestions.getByRole('button', { name, exact: true });
    const status = viewport.locator('.cad-sketch-status-line');
    const click = (x: number, y: number, add = false) => viewport.click({ position: { x, y }, modifiers: add ? ['Control'] : [] });
    const undo = viewport.locator('.cad-sketch-toolbar').getByRole('button', { name: /^Undo( |$)/ });
    await page.keyboard.press('l');
    await click(390, 300);
    await click(750, 360);
    await click(390, 500);
    await click(750, 440);
    await page.keyboard.press('s');
    await click(570, 330);
    await expect(action('Length')).toBeVisible();
    await click(570, 470, true);
    await expect(bar).toContainText('2 lines');
    await expect(status).toContainText('share an endpoint');
    await expect(action('Parallel')).toBeEnabled();
    await expect(action('Perpendicular')).toBeVisible();
    await expect(action('Equal')).toBeVisible();
    await expect(action('Coincident')).toHaveCount(0);
    await expect(action('Angle')).toHaveCount(0);
    const all = bar.getByRole('combobox', { name: 'All constraints' });
    await all.click();
    await expect(page.locator('.nuke-select-list').getByText('Symmetry', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await viewport.screenshot({ path: testInfo.outputPath('suggestions.png') });
    await action('Parallel').press('Enter');
    await expect(action('Parallel')).toBeDisabled();
    await expect(status).toContainText('2 selected');
    await undo.click();
    await expect(action('Parallel')).toBeEnabled();
    await page.keyboard.press('Escape');
    await expect(suggestions).toBeHidden();

    // A named dimension seeds both endpoints. No model change occurs until the value is confirmed.
    await click(570, 330);
    await action('Length').click();
    const input = viewport.locator('.cad-sketch-value-input input').first();
    await expect(input).toBeFocused();
    await input.fill('20');
    await input.press('Enter');
    await expect(action('Length')).toBeDisabled();
    await viewport.screenshot({ path: testInfo.outputPath('length.png') });
    // Add a conflicting length through the manual menu, which permits a second dimension.
    // Right-click on the drawn line (390,300)-(750,360); the 12 px snap radius
    // only hits the line when the pointer stays on it.
    await viewport.click({ position: { x: 528, y: 323 }, button: 'right' });
    await viewport
        .locator('.cad-sketch-context-menu .cad-viewport-context-menu-item', { hasText: 'Add Length Dimension' })
        .click({ timeout: 5000 });
    await input.fill('25');
    await input.press('Enter');
    await expect(status).toContainText('2 conflicting');
    const review = status.getByRole('button', { name: 'Solver diagnostics' });
    await review.press('Enter');
    const panel = viewport.locator('.cad-sketch-diagnostics-popover');
    const issues = panel.locator('.cad-sketch-diagnostic');
    await expect(issues).toHaveCount(2);
    await expect(panel).toContainText('Distance = 20');
    await expect(panel).toContainText('Distance = 25');
    await expect(panel).toContainText('Another dimension sets this distance to 20');
    await issues.first().click();
    await expect(issues.first()).toHaveAttribute('aria-pressed', 'true');
    const highlighted = viewport.locator('.cad-sketch-dimension-label.highlighted');
    await expect(highlighted).toHaveCount(1);
    await issues.last().press('Enter');
    await expect(issues.first()).toHaveAttribute('aria-pressed', 'false');
    await expect(issues.last()).toHaveAttribute('aria-pressed', 'true');
    await expect(status).toContainText('1 selected');
    await viewport.screenshot({ path: testInfo.outputPath('diagnostics.png') });
    await panel.getByRole('button', { name: 'Highlight all conflicting constraints' }).click();
    await expect(highlighted).toHaveCount(2);
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(highlighted).toHaveCount(0);
    await expect(review).toBeFocused();
    await undo.click();
    await expect(review).toBeHidden();
    const severe = errors.filter((error) => !error.includes('l10n') && !error.includes('localization bundles'));
    expect(severe, severe.join('\n')).toEqual([]);
});
