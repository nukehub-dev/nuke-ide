import * as fs from 'fs';
import * as path from 'path';
import { expect, test } from '@playwright/test';
import { collectErrors, dismissNotifications, openFileByQuickOpen, runCommand, waitForWorkbench } from './helpers';

test.setTimeout(180000);
test.use({ viewport: { width: 1440, height: 920 } });

test('A partial build links the failed Pad to the filtered tree and its editor', async ({ page }, testInfo) => {
    const errors = collectErrors(page);
    await page.goto('/');
    await waitForWorkbench(page);
    await openFileByQuickOpen(page, 'cad-pincell.nuke-cad');
    const viewport = page.locator('.cad-viewport').first();
    const banner = viewport.locator('.cad-viewport-error-banner');
    const tree = page.locator('.cad-feature-tree-panel');
    const fuel = tree.locator('.feature-tree-row.feature[data-feature-id="fuel"]');
    await expect(viewport.locator('.cad-viewport-explode input[type=range]').or(banner).first()).toBeVisible({ timeout: 120000 });
    if (await banner.isVisible()) {
        const failure = await banner.innerText();
        test.skip(
            /not installed|not available|unavailable|missing package|environment|no module named/i.test(failure),
            'CAD backend unavailable: ' + failure
        );
        await expect(banner, failure).toBeHidden();
    }
    if (!(await tree.isVisible())) {
        await runCommand(page, 'Open Feature Tree');
    }
    // Work on a copy so the broken extrusion and automatic saves stay in the test output.
    const copy = testInfo.outputPath('failed-pad.nuke-cad');
    await runCommand(page, 'Save CAD Document As');
    const filename = page.locator('.theia-FileNameTextField');
    await filename.fill(path.relative(process.cwd(), copy));
    await filename.press('End');
    await page.locator('.dialogControl button', { hasText: 'Save' }).click();
    await expect.poll(() => fs.existsSync(copy)).toBe(true);
    await dismissNotifications(page);
    const dialog = viewport.locator('.cad-pad-dialog');
    const setDirection = async (axis: string): Promise<void> => {
        await dialog.getByRole('combobox', { name: 'Direction' }).click();
        await page.locator('.nuke-select-list').getByText(axis, { exact: true }).click();
        await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    };
    await fuel.getByRole('button', { name: 'Edit parameters for fuel' }).click();
    await setDirection('X');
    await expect(banner).toContainText('1 feature failed to build', { timeout: 60000 });
    await expect(banner.locator('strong')).toHaveText('fuel');
    await expect(tree.locator('.feature-tree-row.feature.status-built')).toHaveCount(2);
    await tree.getByRole('searchbox', { name: 'Search Feature Tree' }).fill('clad');
    await expect(fuel).toHaveCount(0);
    await banner.getByRole('button', { name: 'Find in Feature Tree' }).press('Enter');
    await expect(fuel).toBeFocused();
    await expect(fuel).toHaveAttribute('aria-pressed', 'true');
    await expect(tree.getByRole('button', { name: 'Return to results' })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('build-failure.png') });
    await banner.getByRole('button', { name: 'Find in Feature Tree' }).press('Tab');
    const edit = banner.getByRole('button', { name: 'Edit', exact: true });
    await expect(edit).toBeFocused();
    await edit.press('Enter');
    await expect(dialog.getByRole('combobox', { name: 'Direction' })).toContainText('X');
    await setDirection('Sketch normal');
    await expect(tree.locator('.feature-tree-row.feature.status-built')).toHaveCount(3, { timeout: 60000 });
    await expect(banner).toBeHidden();
    expect(JSON.parse(fs.readFileSync(copy, 'utf8')).features[0].params).not.toHaveProperty('axis');
    const severe = errors.filter((error) => !error.includes('l10n') && !error.includes('localization bundles'));
    expect(severe, severe.join('\n')).toEqual([]);
});

test('A document with no solids lists each failed feature and keeps the last action reachable', async ({ page }, testInfo) => {
    const errors = collectErrors(page);
    const fixtures = path.join(process.cwd(), 'tests/ui/fixtures');
    const scratch = fs.mkdtempSync(path.join(fixtures, 'cad-failures-'));
    const name = path.basename(scratch) + '.nuke-cad';
    try {
        const document = JSON.parse(fs.readFileSync(path.join(fixtures, 'cad-pincell.nuke-cad'), 'utf8'));
        for (const feature of document.features) {
            feature.params.axis = 'x';
        }
        fs.writeFileSync(path.join(scratch, name), JSON.stringify(document));
        await page.setViewportSize({ width: 1040, height: 640 });
        await page.goto('/');
        await waitForWorkbench(page);
        await openFileByQuickOpen(page, name);
        const viewport = page.locator('.cad-viewport').first();
        const banner = viewport.locator('.cad-viewport-error-banner');
        await expect(banner).toBeVisible({ timeout: 120000 });
        const failure = await banner.innerText();
        test.skip(
            /not installed|not available|unavailable|missing package|environment|no module named/i.test(failure),
            'CAD backend unavailable: ' + failure
        );
        // Build order can differ from document order.
        expect((await banner.locator('strong').allTextContents()).sort()).toEqual(['clad', 'fuel', 'moderator']);
        await expect(viewport.locator('.cad-viewport-document-empty')).toBeHidden();
        await dismissNotifications(page);
        await page.screenshot({ path: testInfo.outputPath('no-solids.png') });
        await banner.getByRole('group', { name: 'moderator' }).getByRole('button', { name: 'Find in Feature Tree' }).click();
        await expect(page.locator('.feature-tree-row.feature[data-feature-id="moderator"]')).toBeFocused();
        await banner.getByRole('button', { name: 'Dismiss build error' }).click();
        await expect(banner).toBeHidden();
        const severe = errors.filter((error) => !error.includes('l10n') && !error.includes('localization bundles'));
        expect(severe, severe.join('\n')).toEqual([]);
    } finally {
        fs.rmSync(scratch, { recursive: true, force: true });
    }
});
