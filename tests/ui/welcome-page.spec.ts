import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import * as fs from 'fs';
import * as path from 'path';
import { collectErrors, runCommand, waitForWorkbench } from './helpers';
import { launchNotebook, type NotebookLauncher } from './notebook-launcher';

async function prepareTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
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

function parseCssColor(value: string): [number, number, number] {
    const match = value.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/);
    if (!match) {
        throw new Error(`Could not parse computed CSS color: ${value}`);
    }
    return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function relativeLuminance(color: [number, number, number]): number {
    const channels = color.map((channel) => {
        const normalized = channel / 255;
        return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrastRatio(first: string, second: string): number {
    const firstLuminance = relativeLuminance(parseCssColor(first));
    const secondLuminance = relativeLuminance(parseCssColor(second));
    return (Math.max(firstLuminance, secondLuminance) + 0.05) / (Math.min(firstLuminance, secondLuminance) + 0.05);
}

async function switchThumbTrackContrast(page: Page): Promise<number> {
    // Let the switch's color transition settle before measuring.
    await page.waitForTimeout(350);
    const colors = await page.locator('.gs-toggle').evaluate((toggle) => {
        const thumb = toggle.querySelector('.gs-toggle-thumb');
        return {
            track: getComputedStyle(toggle).backgroundColor,
            thumb: thumb ? getComputedStyle(thumb).backgroundColor : ''
        };
    });
    return contrastRatio(colors.thumb, colors.track);
}

/**
 * Theia 1.76's `@theia/getting-started` extension owns the shared Welcome
 * contribution, while nuke-essentials supplies the Nuke widget. Registering
 * both view/command contributions produced a blank tab and duplicate warnings;
 * this guards the single-contribution binding.
 */
test('Welcome startup switch has a stable accessible name, reusable state and persisted changes', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const errors = collectErrors(page);
    let launcher: NotebookLauncher | undefined;
    let completed = false;
    try {
        launcher = await launchNotebook({
            testOutputDir: testInfo.outputPath(),
            requireNotebookExtension: false
        });
        await page.goto(launcher.url);
        await waitForWorkbench(page, 120_000);
        await runCommand(page, 'Welcome');

        const toggle = page.getByRole('switch', { name: 'Show NukeIDE welcome page on startup' });
        await expect(toggle).toBeVisible();
        await expect(toggle).toBeEnabled();
        await expect(toggle).toHaveAttribute('aria-checked', 'true');
        expect(await switchThumbTrackContrast(page), 'Welcome switch on-state thumb contrast').toBeGreaterThanOrEqual(3);
        const label = page.locator('.gs-preference-label');

        await label.click();
        await expect(toggle).toHaveAttribute('aria-checked', 'false');
        await expect(toggle).toBeEnabled();
        expect(await switchThumbTrackContrast(page), 'Welcome switch off-state thumb contrast').toBeGreaterThanOrEqual(3);
        await label.click();
        await expect(toggle).toHaveAttribute('aria-checked', 'true');
        await expect(toggle).toBeEnabled();

        await toggle.click();
        await expect(toggle).toHaveAttribute('aria-checked', 'false');
        await toggle.click();
        await expect(toggle).toHaveAttribute('aria-checked', 'true');
        await expect(toggle).toBeEnabled();

        await toggle.focus();
        await page.keyboard.press('Space');
        await expect(toggle).toHaveAttribute('aria-checked', 'false');
        await expect(toggle).toBeEnabled();
        await expect(toggle).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(toggle).toHaveAttribute('aria-checked', 'true');
        await expect(toggle).toBeEnabled();
        await expect(toggle).toBeFocused();

        // Leave a changed value in the disposable preferences and verify it survives reload.
        await toggle.click();
        await expect(toggle).toHaveAttribute('aria-checked', 'false');
        const settingsPath = path.join(launcher.configDir, 'settings.json');
        await expect
            .poll(
                () => {
                    try {
                        return JSON.parse(fs.readFileSync(settingsPath, 'utf8'))['workbench.startupEditor'];
                    } catch {
                        return undefined;
                    }
                },
                { timeout: 30_000 }
            )
            .toBe('none');

        await page.reload();
        await waitForWorkbench(page, 120_000);
        await runCommand(page, 'Welcome');
        const reloadedToggle = page.getByRole('switch', { name: 'Show NukeIDE welcome page on startup' });
        await expect(reloadedToggle).toHaveAttribute('aria-checked', 'false');
        await expect(reloadedToggle).toBeEnabled();
        expect(await switchThumbTrackContrast(page), 'reloaded Welcome switch off-state thumb contrast').toBeGreaterThanOrEqual(3);
        expect(errors, `console/page errors during Welcome preference interaction:\n${errors.join('\n')}`).toEqual([]);
        completed = true;
    } finally {
        if (launcher) {
            const result = await launcher.cleanup({ preserve: !completed });
            if (result.preservedPath) {
                console.log(`[welcome] preserved isolated artifacts at ${result.preservedPath}`);
            }
        }
    }
});

for (const theme of ['light', 'dark'] as const) {
    test(`Welcome page passes axe serious/critical checks in the ${theme} theme`, async ({ page }) => {
        const errors = collectErrors(page);
        await prepareTheme(page, theme);
        await page.goto('/');
        await waitForWorkbench(page);
        await runCommand(page, 'Welcome');
        const welcome = page.locator('.gs-container');
        await expect(welcome).toBeVisible();
        await expect(page.locator('.gs-quote-text')).toBeVisible({ timeout: 10_000 });

        const results = await new AxeBuilder({ page }).include('.gs-container').analyze();
        const serious = results.violations.filter((violation) => violation.impact === 'serious' || violation.impact === 'critical');
        expect(
            serious,
            `axe serious/critical violations in Welcome (${theme}):\n${serious
                .map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`)
                .join('\n')}`
        ).toEqual([]);
        expect(errors, `console/page errors during Welcome axe check (${theme}):\n${errors.join('\n')}`).toEqual([]);
    });
}

test('Welcome page renders the Nuke layout without duplicate registrations', async ({ page }) => {
    const errors = collectErrors(page);
    const duplicateWarnings: string[] = [];
    page.on('console', (message) => {
        if (message.type() === 'warning' && /getting\.started\.widget.*already registered/i.test(message.text())) {
            duplicateWarnings.push(message.text());
        }
    });

    await page.goto('/');
    await waitForWorkbench(page);
    await runCommand(page, 'Welcome');

    await expect(page.locator('.gs-header-title')).toHaveText('NukeIDE');
    await expect(page.locator('.gs-left-column')).toBeVisible();
    await expect(page.locator('.gs-quote-text')).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('.gs-main-column')).toHaveCount(0);

    const container = page.locator('.gs-container');
    const scroll = await container.evaluate((element) => ({
        overflowY: getComputedStyle(element).overflowY,
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight
    }));
    expect(scroll.overflowY).toBe('auto');
    expect(scroll.scrollHeight).toBeGreaterThan(scroll.clientHeight);
    const scrollTop = await container.evaluate((element) => {
        element.scrollTo(0, element.scrollHeight);
        return element.scrollTop;
    });
    expect(scrollTop).toBeGreaterThan(0);

    const recent = page.locator('.gs-link-recent').first();
    if ((await recent.count()) > 0) {
        await recent.hover();
        expect(await recent.evaluate((element) => getComputedStyle(element).textDecorationLine)).toBe('none');
    }

    expect(duplicateWarnings).toEqual([]);
    expect(errors, `console/page errors:\n${errors.join('\n')}`).toEqual([]);
});

test('Welcome offers New Jupyter Notebook and opens one untitled notebook without writing workspace files', async ({ page }) => {
    const errors = collectErrors(page);
    const workspaceEntries = fs.readdirSync(process.cwd()).sort();

    await page.goto('/');
    await waitForWorkbench(page);
    await runCommand(page, 'Welcome');

    const start = page.locator('.gs-section-1');
    await expect(start.locator('.gs-section-header')).toHaveText('Start');
    await expect(start.locator('.gs-link', { hasText: /^New File/ })).toBeVisible();
    await expect(start.locator('.gs-link', { hasText: /^Open$/ })).toBeVisible();
    await expect(start.locator('.gs-link', { hasText: /^Open Workspace$/ })).toBeVisible();
    const newNotebook = start.locator('.gs-link', { hasText: /^New Jupyter Notebook$/ });
    await expect(newNotebook).toHaveCount(1);
    await expect(newNotebook).toBeVisible();

    await newNotebook.click();

    const notebook = page.locator('.theia-notebook-main-container:visible');
    await expect(notebook).toHaveCount(1, { timeout: 60_000 });
    await expect(page.locator('.lm-TabBar-tabLabel', { hasText: /^Untitled-notebook-1\.ipynb$/ })).toBeVisible({
        timeout: 30_000
    });
    await expect(page.locator('.lm-TabBar-tabLabel', { hasText: /^Untitled-notebook-\d+\.ipynb$/ })).toHaveCount(1);
    await expect(notebook.locator('.theia-notebook-cell')).toHaveCount(1);
    await expect(notebook.locator('.theia-notebook-output')).toHaveCount(0);
    await expect(page.locator('.theia-SaveFileDialog')).toHaveCount(0);
    await expect(page.locator('.quick-input-widget:visible')).toHaveCount(0);
    expect(fs.readdirSync(process.cwd()).sort()).toEqual(workspaceEntries);

    expect(errors, `console/page errors during Welcome notebook creation:\n${errors.join('\n')}`).toEqual([]);
});
