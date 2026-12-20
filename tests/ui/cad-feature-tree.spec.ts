import * as fs from 'fs';
import * as path from 'path';
import { test, expect, type Page } from '@playwright/test';
import { collectErrors, waitForWorkbench, openFileByQuickOpen, runCommand } from './helpers';

test.setTimeout(180000);
test.use({ viewport: { width: 1440, height: 960 } });

async function resizeTree(page: Page, width: number) {
    const tree = page.locator('.cad-feature-tree-panel');
    const handle = page.locator('#theia-left-right-split-panel > .lm-SplitPanel-handle:not(.lm-mod-hidden)').last();
    const box = (await handle.boundingBox({ timeout: 4000 }))!;
    const delta = (await tree.boundingBox())!.width - width;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + delta, y, { steps: 10 });
    await page.mouse.up();
    await expect.poll(() => tree.evaluate((el) => el.clientWidth)).toBeCloseTo(width, -1);
}

test('Feature Tree keeps filters, selection and viewport reveal independent', async ({ page }, testInfo) => {
    const errors = collectErrors(page);
    await page.goto('/');
    await waitForWorkbench(page);
    await openFileByQuickOpen(page, 'cad-pincell.nuke-cad');
    const tree = page.locator('.cad-feature-tree-panel');
    const viewport = page.locator('.cad-viewport').first();
    const errorBanner = viewport.locator('.cad-viewport-error-banner');
    await expect(viewport.locator('.cad-viewport-explode input[type=range]').or(errorBanner).first()).toBeVisible({ timeout: 120000 });
    if (await errorBanner.isVisible()) {
        const failure = await errorBanner.innerText();
        test.skip(
            /not installed|not available|unavailable|missing package|environment|no module named/i.test(failure),
            'CAD backend unavailable: ' + failure
        );
        await expect(errorBanner, 'Pincell failed to build: ' + failure).toBeHidden();
    }
    if (!(await tree.isVisible())) {
        await runCommand(page, 'Open Feature Tree');
    }
    const features = tree.locator('.feature-tree-row[data-feature-id]');
    const search = tree.getByRole('searchbox', { name: 'Search Feature Tree' });
    const header = tree.locator('.category-header-main', { hasText: 'Features' });
    const more = features.first().getByRole('button', { name: 'More actions for fuel' });
    const menu = page.getByRole('menu', { name: 'More actions for fuel' });
    await expect(features).toHaveCount(3);
    await expect(tree.locator('.feature-tree-row.feature.status-built .codicon-check')).toHaveCount(3);
    for (const width of [220, 360]) {
        await resizeTree(page, width);
        await features.first().hover();
        await expect(features.first().getByRole('button', { name: 'Edit parameters for fuel' })).toBeInViewport();
        await expect(more).toBeInViewport();
        expect(await tree.locator('.cad-feature-tree-content').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
        expect(
            await features
                .first()
                .locator('.feature-tree-label')
                .evaluate((el) => el.clientWidth >= el.scrollWidth)
        ).toBe(true);
        await tree.screenshot({ path: testInfo.outputPath('tree-' + width + '.png') });
    }
    await header.press('ArrowLeft');
    await expect(header).toHaveAttribute('aria-expanded', 'false');
    await search.fill(' fuel ');
    await expect(tree.getByRole('status')).toHaveText('3 matches');
    await expect(features).toHaveCount(1);
    await header.press('ArrowDown');
    await expect(features.first()).toBeFocused();
    await features.first().press('Enter');
    await expect(features.first()).toHaveAttribute('aria-pressed', 'true');
    await more.press('Enter');
    await expect(menu.getByRole('menuitem', { name: 'Move down' })).toBeDisabled();
    await expect(menu).toContainText('Reset filters to reorder');
    await page.keyboard.press('ArrowDown');
    await expect(menu.getByRole('menuitem', { name: 'Suppress' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(more).toBeFocused();
    await search.press('Escape');
    await expect(search).toHaveValue('');
    await expect(header).toHaveAttribute('aria-expanded', 'false');
    await header.press('ArrowRight');
    await expect(features.first()).toHaveAttribute('aria-pressed', 'true');
    await search.pressSequentially('q/');
    await expect(tree.getByText('No matching items')).toBeVisible();
    await expect(viewport.locator('.cad-shortcut-bar,.cad-command-search-popover')).toHaveCount(0);
    await search.fill('pad');
    await expect(features).toHaveCount(3);
    await tree.getByRole('combobox', { name: 'Feature status' }).click();
    await page.locator('.nuke-select-list').getByText('Suppressed', { exact: true }).click({ timeout: 5000 });
    await expect(features).toHaveCount(0);
    await tree.getByRole('button', { name: 'Reset filters' }).click();
    await expect(features).toHaveCount(3);
    await search.fill('clad');
    const canvas = viewport.locator('canvas').first();
    const box = (await canvas.boundingBox())!;
    // Use an empty result so this check works for any solid under the pointer.
    await expect(features).toHaveCount(1);
    await search.fill('missing');
    for (let repeat = 0; repeat < 2; repeat++) {
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' });
        await viewport.locator('.cad-viewport-context-menu-item', { hasText: 'Find in Feature Tree' }).click();
        await expect(tree.locator('.feature-tree-row.feature.selected')).toBeInViewport();
        await tree.getByRole('button', { name: 'Return to results' }).click();
        await expect(search).toHaveValue('missing');
        await expect(features).toHaveCount(0);
    }
    await search.fill('fuel');
    await more.click();
    await menu.getByRole('menuitem', { name: 'Rename' }).click();
    const nameInput = tree.getByRole('textbox', { name: 'New name' });
    await expect(nameInput).toBeFocused();
    await nameInput.fill('unsaved');
    await nameInput.press('Escape');
    await expect(features.first().locator('.feature-tree-label')).toHaveText('fuel');
    // Work on an isolated copy for all mutations, including autosave and undo.
    const copy = testInfo.outputPath('tree-edits.nuke-cad');
    await runCommand(page, 'Save CAD Document As');
    const filename = page.locator('.theia-FileNameTextField');
    await filename.fill(path.relative(process.cwd(), copy));
    await filename.press('End');
    await page.locator('.dialogControl button', { hasText: 'Save' }).click();
    await expect.poll(() => fs.existsSync(copy)).toBe(true);
    await search.fill('');
    await more.click();
    await menu.getByRole('menuitem', { name: 'Move down' }).click();
    await expect(features.locator('.feature-tree-label')).toHaveText(['clad', 'fuel', 'moderator']);
    const fuel = tree.locator('[data-feature-id="fuel"].feature-tree-row');
    await fuel.locator('.feature-tree-more').click();
    await menu.getByRole('menuitem', { name: 'Suppress' }).click();
    await tree.getByRole('combobox', { name: 'Feature status' }).click();
    await page.locator('.nuke-select-list').getByText('Suppressed', { exact: true }).click();
    await expect(features).toHaveCount(1);
    await expect(fuel).toContainText('Suppressed');
    await more.click();
    await menu.getByRole('menuitem', { name: 'Unsuppress' }).click();
    await expect(features).toHaveCount(0);
    await tree.getByRole('button', { name: 'Reset filters' }).click();
    await fuel.locator('.feature-tree-more').press('Enter');
    await page.keyboard.press('Enter');
    await nameInput.fill('Pellet');
    await nameInput.press('Enter');
    await expect(fuel.locator('.feature-tree-label')).toHaveText('Pellet');
    await fuel.locator('.feature-tree-more').press('Enter');
    await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
    await expect(features).toHaveCount(2);
    await expect(features.last()).toBeFocused();
    await viewport.getByRole('button', { name: 'Undo (Ctrl+Z)' }).click();
    await expect(fuel.locator('.feature-tree-label')).toHaveText('Pellet');
    const severe = errors.filter((error) => !error.includes('l10n') && !error.includes('localization bundles'));
    expect(severe, severe.join('\n')).toEqual([]);
});
