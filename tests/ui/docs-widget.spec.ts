import { test, expect } from '@playwright/test';
import { collectErrors, runCommand } from './helpers';

function severeErrors(errors: readonly string[]): string[] {
    return errors.filter(
        (error) =>
            !/l10n/i.test(error) &&
            !/localization bundles/i.test(error) &&
            !/Failed to load resource/i.test(error) &&
            !/ai\.open-vsx\.org/i.test(error)
    );
}

test('docs widget orders product navigation, fills the search field, and previews screenshots', async ({ page }) => {
    test.setTimeout(600_000);
    const errors = collectErrors(page);
    await page.goto('/');
    await expect(page.locator('#theia-app-shell')).toBeVisible({ timeout: 120_000 });
    await expect(page.locator('.theia-preload')).toBeHidden({ timeout: 300_000 });
    await runCommand(page, 'Documentation');

    const docs = page.locator('.nuke-docs-container');
    await expect(docs).toBeVisible({ timeout: 30_000 });

    const roots = docs.locator('.nuke-docs-nav > .nuke-docs-nav-item > .nuke-docs-nav-row .nuke-docs-nav-label');
    const canonical = [
        'NukeIDE',
        'Nuke Core',
        'Nuke CAD',
        'OpenMC Studio',
        'FESTIM Studio',
        'OpenFOAM Studio',
        'Nuke Visualizer',
        'NukeAI',
        'Docs Extension'
    ];
    const labels = await roots.allTextContents();
    for (const label of [
        'NukeIDE',
        'Nuke Core',
        'Nuke CAD',
        'OpenMC Studio',
        'FESTIM Studio',
        'Nuke Visualizer',
        'NukeAI',
        'Docs Extension'
    ]) {
        expect(labels).toContain(label);
    }
    // OpenFOAM is optional in this build; every present root still follows the curated order.
    expect(labels).toEqual(canonical.filter((label) => labels.includes(label)));

    const sidebar = await docs.locator('.nuke-docs-sidebar').boundingBox();
    const search = await docs.locator('.nuke-docs-search input').boundingBox();
    expect(sidebar).not.toBeNull();
    expect(search).not.toBeNull();
    expect(search!.width).toBeGreaterThan(sidebar!.width - 36);

    // Open a page with screenshots through the ordered tree.
    const openmcRoot = docs.locator('.nuke-docs-nav > .nuke-docs-nav-item').nth(3);
    await openmcRoot.locator('.nuke-docs-nav-chevron').click();
    const childLabels = await openmcRoot
        .locator('.nuke-docs-nav-children > .nuke-docs-nav-item > .nuke-docs-nav-row .nuke-docs-nav-label')
        .allTextContents();
    expect(childLabels.slice(0, 2)).toEqual(['User Guide', 'Developer Guide']);
    const userGuide = openmcRoot.locator('.nuke-docs-nav-children > .nuke-docs-nav-item').filter({ hasText: 'User Guide' }).first();
    await userGuide.locator('.nuke-docs-nav-chevron').click();
    await userGuide.locator('.nuke-docs-nav-children .nuke-docs-nav-label', { hasText: 'Getting Started with OpenMC Studio' }).click();
    await expect(docs.locator('.nuke-docs-content h1')).toContainText('Getting Started with OpenMC Studio');

    const image = docs.locator('.nuke-doc-image').first();
    await expect(image).toBeVisible();
    await image.click();
    const lightbox = docs.locator('.nuke-docs-image-lightbox');
    await expect(lightbox).toBeVisible();
    await expect(lightbox.locator('img')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(lightbox).toHaveCount(0);

    // The optional Ask AI control is present only when the neutral command exists.
    await expect(docs.locator('.nuke-docs-ai-button')).toBeVisible();
    expect(severeErrors(errors), `console/page errors:\n${errors.join('\n')}`).toEqual([]);
});
