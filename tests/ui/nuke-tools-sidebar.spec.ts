import { test, expect } from '@playwright/test';
import { collectErrors, waitForWorkbench, runCommand } from './helpers';

/**
 * Nuke Tools sidebar smoke: the activity-bar icon is present by default and the
 * sidebar can be opened from the command palette, showing the registered tool
 * categories.
 */
test.describe('nuke tools sidebar', () => {
    test('icon is visible in the left activity bar by default', async ({ page }) => {
        const errors = collectErrors(page);

        await page.goto('/');
        await waitForWorkbench(page);
        await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });

        const tab = page
            .locator('.theia-app-left.theia-app-sides .lm-TabBar-tab:not([id$="-hidden"])')
            .filter({ has: page.locator('.codicon-tools') });
        await expect(tab).toBeVisible();

        const iconOrder = await page.evaluate(() =>
            Array.from(document.querySelectorAll('.theia-app-left.theia-app-sides .lm-TabBar-tab'))
                .filter((t) => (t as HTMLElement).offsetParent !== null)
                .map((t) => (t.querySelector('.codicon-tools') ? 'tools' : t.querySelector('.codicon-extensions') ? 'extensions' : 'other'))
        );
        const toolsIndex = iconOrder.indexOf('tools');
        const extensionsIndex = iconOrder.indexOf('extensions');
        expect(toolsIndex, `expected Nuke Tools just before Extensions, got order: ${JSON.stringify(iconOrder)}`).toBe(extensionsIndex - 1);
        expect(errors, `console/page errors during boot:\n${errors.join('\n')}`).toEqual([]);
    });

    test('switches layouts from the header and keeps pinned commands', async ({ page }) => {
        const errors = collectErrors(page);

        await page.goto('/');
        await waitForWorkbench(page);
        await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });

        await runCommand(page, 'Nuke: Focus Tools Sidebar');

        const widget = page.locator('#nuke-tools-sidebar');
        await expect(widget).toBeVisible();
        await expect(widget.locator('.nuke-tools-tile')).toHaveText([
            'NukeAI',
            'Notebook',
            'Python',
            'CAD',
            'Visualizer',
            'OpenMC Studio',
            'FESTIM Studio',
            'OpenFOAM Studio',
            'Environment',
            'Health & Diagnostics'
        ]);

        await widget.getByRole('button', { name: 'OpenMC Studio', exact: true }).click();
        await expect(widget.getByRole('button', { name: 'All tools' })).toBeFocused();
        await widget.getByRole('button', { name: 'Pin CSG Builder', exact: true }).click();
        await widget.getByRole('button', { name: 'All tools' }).click();
        await expect(widget.getByRole('region', { name: 'Pinned' }).getByRole('button', { name: /^CSG Builder/ })).toBeVisible();

        const chooseLayout = async (current: string, next: string): Promise<void> => {
            await page
                .locator('.theia-sidepanel-toolbar')
                .getByRole('button', { name: `Sidebar layout, ${current}` })
                .click();
            await page.getByRole('menuitem', { name: next, exact: true }).click();
            await expect(page.getByRole('button', { name: `Sidebar layout, ${next}` })).toBeVisible();
        };
        await chooseLayout('Launcher', 'Compact list');
        const cad = widget.getByRole('button', { name: 'CAD', exact: true });
        const environment = widget.locator('.nuke-tools-content > .nuke-tools-category > button').filter({ hasText: /^Environment$/ });
        await cad.click();
        await expect(cad).toHaveAttribute('aria-expanded', 'true');
        await environment.click();
        await expect(cad).toHaveAttribute('aria-expanded', 'false');
        await expect(environment).toHaveAttribute('aria-expanded', 'true');
        await expect(widget.getByRole('button', { name: /^OpenFOAM Toolchains/ })).toBeVisible();

        await page.reload();
        await waitForWorkbench(page);
        await runCommand(page, 'Nuke: Focus Tools Sidebar');
        await expect(environment).toHaveAttribute('aria-expanded', 'true');
        await chooseLayout('Compact list', 'Launcher');
        await expect(widget.getByRole('region', { name: 'Pinned' }).getByRole('button', { name: 'Unpin CSG Builder' })).toBeVisible();

        const search = widget.getByRole('searchbox', { name: 'Search Nuke tools' });
        await search.fill('simulation dashboard');
        const dashboardResult = widget.getByRole('button', { name: /^Simulation Dashboard OpenMC Studio/ });
        await expect(dashboardResult).toBeVisible();
        await search.press('ArrowDown');
        await expect(dashboardResult).toBeFocused();
        await dashboardResult.press('Escape');
        await expect(search).toHaveValue('');
        await expect(search).toBeFocused();
        await search.fill('simulation dashboard');
        await search.press('Enter');
        await expect(page.locator('#openmc-simulation-dashboard')).toBeVisible();
        await search.press('Escape');
        const workbench = widget.getByRole('region', { name: 'Active workbench' });
        await expect(workbench).toContainText('OpenMC Studio');
        await expect(workbench.getByRole('button', { name: 'New Project', exact: true })).toBeVisible();

        expect(errors, `console/page errors while opening sidebar:\n${errors.join('\n')}`).toEqual([]);
    });

    test('finds Python and notebook workflows in both layouts and activates a result by keyboard', async ({ page }) => {
        const errors = collectErrors(page);

        await page.goto('/');
        await waitForWorkbench(page);
        await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });
        await runCommand(page, 'Nuke: Focus Tools Sidebar');

        const widget = page.locator('#nuke-tools-sidebar');
        await expect(widget).toBeVisible();
        const search = widget.getByRole('searchbox', { name: 'Search Nuke tools' });
        const resultLabels = async (): Promise<string[]> =>
            (await widget.locator('.nuke-tools-result .nuke-tools-item-label').allInnerTexts()).map((label) => label.trim());
        const resultRow = (label: string) => widget.locator('.nuke-tools-result .nuke-tools-item').filter({ hasText: label }).first();

        const queries: { query: string; labels: string[] }[] = [
            { query: 'Run Python File', labels: ['Run Python File'] },
            { query: 'Run Selection', labels: ['Run Selection'] },
            { query: 'Ruff', labels: ['Format Python Document', 'Lint Python Document'] },
            { query: 'pytest', labels: ['Discover Python Tests', 'Run Python Tests'] },
            { query: 'Insert Analysis', labels: ['Insert Analysis'] }
        ];
        for (const entry of queries) {
            await search.fill(entry.query);
            for (const label of entry.labels) {
                await expect.poll(resultLabels, { timeout: 15_000 }).toContain(label);
            }
        }

        await search.fill('Run Python File');
        const runFileRow = resultRow('Run Python File');
        await expect(runFileRow).toHaveAttribute('aria-disabled', 'true');
        await expect(runFileRow).toContainText('Open a saved standalone Python file first.');
        await expect(runFileRow.locator('.nuke-tools-detail').first()).toContainText('Python / Run');

        await search.fill('Run Selection');
        const runSelectionRow = resultRow('Run Selection');
        await expect(runSelectionRow).toHaveAttribute('aria-disabled', 'true');
        await expect(runSelectionRow).toContainText('Open a standalone Python editor');
        await search.fill('Ruff');
        await expect(resultRow('Format Python Document')).toHaveAttribute('aria-disabled', 'true');
        await expect(resultRow('Format Python Document')).toContainText('Open a standalone Python editor first.');
        await search.fill('pytest');
        await expect(resultRow('Discover Python Tests')).toHaveAttribute('aria-disabled', 'false');
        await expect(resultRow('Run Python Tests')).toHaveAttribute('aria-disabled', 'false');
        await search.fill('Insert Analysis');
        await expect(resultRow('Insert Analysis')).toHaveAttribute('aria-disabled', 'false');

        // Keyboard search navigation clears on Escape and activates once on Enter.
        await search.fill('Simulation Dashboard');
        const dashboardResult = widget.getByRole('button', { name: /^Simulation Dashboard OpenMC Studio/ });
        await expect(dashboardResult).toBeVisible();
        await search.press('ArrowDown');
        await expect(dashboardResult).toBeFocused();
        await dashboardResult.press('Escape');
        await expect(search).toHaveValue('');
        await expect(search).toBeFocused();
        await search.fill('Simulation Dashboard');
        await search.press('Enter');
        await expect(page.locator('#openmc-simulation-dashboard')).toBeVisible({ timeout: 30_000 });
        await expect(page.locator('#openmc-simulation-dashboard')).toHaveCount(1);
        await search.press('Escape');
        await expect(search).toHaveValue('');

        // Compact layout exposes the same nested Python groups and search results.
        const chooseLayout = async (current: string, next: string): Promise<void> => {
            await page
                .locator('.theia-sidepanel-toolbar')
                .getByRole('button', { name: `Sidebar layout, ${current}` })
                .click();
            await page.getByRole('menuitem', { name: next, exact: true }).click();
            await expect(page.getByRole('button', { name: `Sidebar layout, ${next}` })).toBeVisible();
        };
        await chooseLayout('Launcher', 'Compact list');
        await search.fill('Ruff');
        await expect.poll(resultLabels, { timeout: 15_000 }).toContain('Format Python Document');
        await search.fill('');
        const pythonHeader = widget.locator('.nuke-tools-category-header', { hasText: /^Python$/ }).first();
        await expect(pythonHeader).toBeVisible({ timeout: 15_000 });
        await pythonHeader.click();
        const qualityHeader = widget.locator('.nuke-tools-category-header', { hasText: /^Quality$/ }).first();
        await expect(qualityHeader).toBeVisible({ timeout: 15_000 });
        await qualityHeader.click();
        await expect(widget.locator('.nuke-tools-item-label', { hasText: 'Format Python Document' })).toBeVisible();
        await expect(widget.locator('.nuke-tools-item-label', { hasText: 'Lint Python Document' })).toBeVisible();
        await chooseLayout('Compact list', 'Launcher');

        // Keyboard-only pinning from the Notebook tile keeps the pin action
        // and its focus state usable without a pointer.
        const notebookTile = widget.locator('.nuke-tools-tile', { hasText: /^Notebook$/ }).first();
        await notebookTile.focus();
        await page.keyboard.press('Enter');
        const pinNotebook = widget.getByRole('button', { name: 'Pin New Jupyter Notebook', exact: true });
        await expect(pinNotebook).toBeVisible({ timeout: 15_000 });
        await pinNotebook.focus();
        await page.keyboard.press('Space');
        await expect(widget.getByRole('button', { name: 'Unpin New Jupyter Notebook', exact: true })).toBeVisible();
        await expect(widget.getByRole('button', { name: 'Unpin New Jupyter Notebook', exact: true })).toBeFocused();
        await widget.getByRole('button', { name: 'All tools', exact: true }).click();
        await expect(
            widget.getByRole('region', { name: 'Pinned' }).getByRole('button', { name: 'Unpin New Jupyter Notebook' })
        ).toBeVisible();

        expect(errors, `console/page errors while searching sidebar:\n${errors.join('\n')}`).toEqual([]);
    });
});
