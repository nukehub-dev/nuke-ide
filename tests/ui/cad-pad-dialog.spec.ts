import * as fs from 'fs';
import * as path from 'path';
import { expect, test } from '@playwright/test';
import { closeAllEditors, collectErrors, dismissNotifications, runCommand, waitForWorkbench } from './helpers';

test.setTimeout(240_000);
test.use({ viewport: { width: 1680, height: 850 } });

test('Pad corrects invalid fields, previews a rectangle and edits it in one undo step', async ({ page }, testInfo) => {
    const errors = collectErrors(page);
    await page.goto('/');
    await waitForWorkbench(page);
    await closeAllEditors(page);
    await runCommand(page, 'New CAD Document');
    const viewport = page.locator('.cad-viewport').first();
    await viewport.locator('.cad-template-picker button', { hasText: 'Empty document' }).first().click();
    await viewport.locator('.cad-sketch-datum-picker button', { hasText: 'Start Sketch' }).first().click();
    const finish = viewport.locator('.cad-sketch-finish-button');
    await expect(finish).toBeVisible();
    await page.keyboard.press('r');
    await viewport.click({ position: { x: 410, y: 280 } });
    await viewport.click({ position: { x: 700, y: 490 } });
    await expect(viewport.locator('.cad-sketch-status-line')).toContainText('Click the first corner');
    await finish.click();

    // Editing auto-saves. Keep the entire model and all sidecars in this test's output.
    const target = testInfo.outputPath('pad.nuke-cad');
    await page.locator('.cad-sketch-save-prompt').getByRole('button', { name: 'Save…' }).click();
    const file = page.locator('.theia-FileNameTextField');
    await file.fill(path.relative(process.cwd(), target));
    await file.press('End');
    await page.locator('.dialogControl button', { hasText: 'Save' }).click();
    await expect.poll(() => fs.existsSync(target)).toBe(true);
    await dismissNotifications(page);
    await page.locator('.feature-tree-row.sketch').first().click();
    const toolbar = viewport.locator('.cad-document-toolbar');
    await toolbar.getByRole('button', { name: 'Pad (extrude add)' }).click();
    const dialog = viewport.locator('.cad-pad-dialog');
    const length = dialog.getByLabel('Length', { exact: true });
    const create = dialog.getByRole('button', { name: 'Create' });
    const preview = dialog.getByRole('checkbox', { name: 'Preview' });
    const status = dialog.locator('.cad-pad-preview [role="status"]');
    const select = async (name: string, value: string): Promise<void> => {
        await dialog.getByRole('combobox', { name, exact: true }).click();
        await page.locator('.nuke-select-list').getByText(value, { exact: true }).click({ timeout: 5000 });
    };

    await expect(length).toBeFocused();
    await expect(dialog).toContainText('1 model unit along the sketch normal');
    await length.fill('0');
    await create.click();
    await expect(length).toBeFocused();
    await expect(length).toHaveAccessibleDescription(/greater than zero/);
    await length.fill('6');
    await select('End', 'Up to face');
    await expect(preview).toBeDisabled();
    await expect(status).toContainText('Only blind ends');
    await create.click();
    await expect(dialog.getByRole('button', { name: 'Pick face' })).toBeFocused();
    await select('End', 'Blind');
    await expect(length).toHaveValue('6');

    await page.setViewportSize({ width: 1680, height: 560 });
    await dialog.getByRole('button', { name: 'Extent and draft' }).press('Enter');
    await dialog.getByRole('checkbox', { name: 'Symmetric' }).press('Space');
    await expect(dialog).toContainText('3 model units on each side');
    const angle = dialog.getByLabel('Draft angle (°)');
    await angle.fill('-90');
    await expect(create).toBeInViewport();
    await create.click();
    await expect(angle).toBeFocused();
    await angle.fill('0');
    await page.setViewportSize({ width: 1680, height: 850 });
    await create.click();
    await expect(dialog).toBeHidden();
    const model = viewport.locator('.cad-viewport-explode input[type=range]');
    const banner = viewport.locator('.cad-viewport-error-banner');
    await expect(model.or(banner).first()).toBeVisible({ timeout: 120_000 });
    if (await banner.isVisible()) {
        const failure = await banner.innerText();
        test.skip(
            /not installed|not available|unavailable|missing package|environment|no module named/i.test(failure),
            'CAD backend unavailable: ' + failure
        );
        await expect(banner, 'Pad failed to build: ' + failure).toBeHidden();
    }
    const edit = page
        .locator('.feature-tree-row.feature')
        .first()
        .getByRole('button', { name: /Edit parameters/i });
    await edit.click();
    await expect(dialog.getByRole('checkbox', { name: 'Symmetric' })).toBeChecked();
    for (const label of ['Save', 'Cancel']) {
        const button = dialog.getByRole('button', { name: label, exact: true });
        const offset = await button.evaluate((element) => {
            const icon = element.querySelector('.codicon')!.getBoundingClientRect();
            const range = document.createRange();
            range.selectNodeContents(element.lastChild!);
            const text = range.getBoundingClientRect();
            return Math.abs(icon.y + icon.height / 2 - (text.y + text.height / 2));
        });
        expect(offset, label + ' icon and label vertical alignment').toBeLessThanOrEqual(1);
    }
    await select('Direction', 'X');
    await preview.press('Space');
    await expect(status).toContainText('Preview build failed', { timeout: 60_000 });
    await select('Direction', 'Z');
    await length.fill('8');
    await length.fill('9');
    await expect(status).toHaveText('Ready', { timeout: 60_000 });
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await edit.click();
    await expect(length).toHaveValue('6');
    await length.fill('7');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await toolbar.getByRole('button', { name: /^Undo( |$)/ }).click();
    await edit.click();
    await expect(length).toHaveValue('6');
    await page.keyboard.press('Escape');
    const severe = errors.filter((error) => !error.includes('l10n') && !error.includes('localization bundles'));
    expect(severe, severe.join('\n')).toEqual([]);
});
