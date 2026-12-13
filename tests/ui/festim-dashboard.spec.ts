import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { collectErrors, expectNonEmptyContent, openFileByQuickOpen, runCommand, warmQuickOpen, waitForWorkbench } from './helpers';

/**
 * FESTIM dashboard: opens via the Command Palette, shows the no-project empty
 * state, then loads the `tds-demo` fixture and presents every dashboard tab
 * with a populated Mesh editor. The tab bar scrolls horizontally at default
 * width so Results stays reachable.
 */

test.describe('festim dashboard', () => {
    test('Preview model.py reveals and focuses the generated script', async ({ page }) => {
        const errors = collectErrors(page);
        await page.goto('/');
        await waitForWorkbench(page);
        await runCommand(page, 'FESTIM/View: Open FESTIM Dashboard');

        const dashboard = page.locator('.festim-widget');
        await dashboard.getByRole('button', { name: 'Browse templates' }).click();
        const dialog = dashboard.locator('.new-project-dialog');
        await dialog.locator('.new-project-card', { hasText: '1D TDS' }).click();
        await dialog.getByRole('button', { name: 'Create Project' }).click();
        await expect(dialog).toBeHidden();
        await dashboard.getByRole('tab', { name: /^Mesh/ }).click();

        await runCommand(page, 'FESTIM/View: Preview model.py');
        await expect(dashboard.getByRole('tab', { name: /^Results/ })).toHaveAttribute('aria-selected', 'true');
        const preview = dashboard.getByLabel('Generated model.py');
        await expect(preview).toContainText('import festim as F');
        await expect(preview).toBeInViewport();
        await expect(preview).toBeFocused();

        // Running the command again also reveals the script from within Results.
        await dashboard.getByRole('button', { name: 'Validate', exact: true }).focus();
        await runCommand(page, 'FESTIM/View: Preview model.py');
        await expect(preview).toBeFocused();
        expect(errors, `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    });

    test('opens with all tabs and a populated Mesh editor', async ({ page }) => {
        const errors = collectErrors(page);
        await page.goto('/');
        await waitForWorkbench(page);

        await runCommand(page, 'FESTIM/View: Open FESTIM Dashboard');
        const dashboard = page.locator('.festim-widget');
        await expect(dashboard).toBeVisible({ timeout: 30_000 });
        await expect(dashboard).toContainText('No FESTIM project');
        const landing = dashboard.locator('.nuke-empty-state').filter({ hasText: 'No FESTIM project' });
        const actions = landing.locator('.nuke-empty-state-actions');
        await expect(actions.getByRole('button', { name: 'Create with AI' })).toBeVisible();
        await expect(actions).toHaveCSS('justify-content', 'center');
        await expect(actions).toHaveCSS('flex-wrap', 'wrap');

        // New Project opens the template picker with blank plus twelve starters.
        await dashboard.getByRole('button', { name: 'New project' }).click();
        const dialog = dashboard.locator('.new-project-dialog');
        await expect(dialog).toBeVisible();
        await expect(dialog.locator('.new-project-card')).toHaveCount(13);
        // The card gallery scrolls internally so Parameters/Preview/Create stay visible.
        const cardGallery = dialog.locator('.new-project-cards');
        await expect(cardGallery).toHaveCSS('overflow-y', 'auto');
        const galleryMetrics = await cardGallery.evaluate((element) => ({
            client: element.clientHeight,
            scroll: element.scrollHeight
        }));
        expect(galleryMetrics.scroll).toBeGreaterThan(galleryMetrics.client);
        await expect(dialog.locator('.new-project-details')).toBeVisible();
        await expect(dialog.locator('.new-project-footer')).toBeVisible();
        const benchmarkCard = dialog.locator('.new-project-card', { hasText: 'First-wall tile benchmark' });
        await expect(benchmarkCard).toContainText('Benchmark');
        await dialog.locator('.new-project-card', { hasText: '1D TDS' }).click();
        await expect(dialog).toContainText('two Arrhenius traps');
        await dialog.getByRole('button', { name: 'Create Project' }).click();
        await expect(dialog).toBeHidden();
        await expect(dashboard).toContainText('1D TDS');
        // The Theia tab label mirrors the project name, not the fixed dashboard title.
        await expect(page.locator('.lm-TabBar-tab', { hasText: /1D TDS/ })).toBeVisible();

        // The header rename is inline and commits with Enter.
        await dashboard.getByRole('button', { name: 'Rename project' }).click();
        const nameInput = dashboard.locator('input[aria-label="Project name"]');
        await nameInput.fill('My TDS case');
        await nameInput.press('Enter');
        await expect(dashboard).toContainText('My TDS case');
        await expect(page.locator('.lm-TabBar-tab', { hasText: /My TDS case/ })).toBeVisible();

        // The same inline form edits the project description.
        await dashboard.getByRole('button', { name: 'Rename project' }).click();
        const descriptionInput = dashboard.locator('input[aria-label="Project description"]');
        await descriptionInput.fill('Hydrogen transport case');
        await descriptionInput.press('Enter');
        await expect(dashboard).toContainText('Hydrogen transport case');

        // The tab-bar toolbar holds Validate/Run/Stop while the dashboard is active.
        const toolbarValidate = page.locator('.lm-TabBar-toolbar #nuke\\.festim\\.validateCase');
        const toolbarRun = page.locator('.lm-TabBar-toolbar #nuke\\.festim\\.runCase');
        const toolbarStop = page.locator('.lm-TabBar-toolbar #nuke\\.festim\\.stopCase');
        await expect(toolbarValidate).toBeVisible();
        await expect(toolbarRun).toBeVisible();
        await expect(toolbarStop).toBeVisible();
        await expect(toolbarValidate.locator('xpath=..')).toHaveClass(/enabled/);
        // Stop is idle without an active run; Run stays enabled only when the
        // selected environment reports FESTIM ready, which varies by machine.
        await expect(toolbarStop.locator('xpath=..')).not.toHaveClass(/enabled/);

        // Validate from the tab toolbar reveals Results with the run controls.
        await toolbarValidate.click();
        await expect(dashboard.locator('.festim-tab.is-active')).toContainText('Results');
        await expect(dashboard.locator('.festim-run-actions')).toBeVisible();
        await expect(dashboard.getByRole('button', { name: /Save & Run|Run Simulation/ })).toBeVisible();
        await expect(dashboard.getByRole('button', { name: 'Validate', exact: true })).toBeVisible();
        await expect(dashboard.getByRole('button', { name: 'Change environment' })).toBeVisible();
        await expect(dashboard.locator('.festim-nuke-ai-actions')).toBeVisible();
        await expect(dashboard.getByRole('button', { name: 'Diagnose Case' })).toBeVisible();
        await expect(dashboard.getByRole('button', { name: 'Validate and Explain' })).toBeVisible();
        await expect(dashboard.getByRole('button', { name: 'Diagnose Run' })).toBeVisible();
        await expect(dashboard.getByRole('button', { name: 'Explain Run' })).toBeVisible();

        // The active marker is the same 2px underline OpenMC uses, not a border.
        const activeMarker = await dashboard.locator('.festim-tab.is-active').evaluate((element) => ({
            borderBottom: getComputedStyle(element).borderBottomWidth,
            underline: getComputedStyle(element, '::after').height
        }));
        expect(activeMarker.borderBottom).toBe('0px');
        expect(activeMarker.underline).toBe('2px');

        await warmQuickOpen(page);
        await openFileByQuickOpen(page, 'tds-demo.nuke-festim');

        const tabBar = dashboard.locator('.festim-tab-bar');
        await expect(tabBar).toBeVisible();
        const tabs = tabBar.locator('.festim-tab');
        const tabCount = await tabs.count();
        expect(tabCount).toBeGreaterThanOrEqual(12);
        await expect(tabs.filter({ hasText: 'Mesh' })).toBeVisible();
        await expect(tabs.filter({ hasText: 'Mesh' }).locator('i.codicon-festim-mesh')).toBeVisible();
        await expect(tabs.filter({ hasText: 'Results' })).toBeVisible();

        // Tabs wrap instead of clipping or introducing an x-scrollbar.
        const bar = await tabBar.evaluate((element) => ({
            flexWrap: getComputedStyle(element).flexWrap,
            scrollWidth: element.scrollWidth,
            clientWidth: element.clientWidth
        }));
        expect(bar.flexWrap).toBe('wrap');
        expect(bar.scrollWidth).toBeLessThanOrEqual(bar.clientWidth + 1);

        // The Mesh editor renders the fixture vertices.
        await expectNonEmptyContent(dashboard, 100);
        const vertexInputs = dashboard.locator('.festim-tab-pane input[aria-label^="Vertex"]');
        await expect(vertexInputs.first()).toBeVisible();
        expect(await vertexInputs.count()).toBeGreaterThan(0);

        expect(errors, `console/page errors:\n${errors.join('\n')}`).toEqual([]);
    });

    test('creates the 3D layered component and materializes its mesh', async ({ page }) => {
        const errors = collectErrors(page);
        const meshDirectory = path.resolve('festim-meshes', 'cad-component-3d');
        const existedBefore = fs.existsSync(meshDirectory);
        try {
            await page.goto('/');
            await waitForWorkbench(page);
            await runCommand(page, 'FESTIM/View: Open FESTIM Dashboard');

            const dashboard = page.locator('.festim-widget');
            await expect(dashboard).toBeVisible({ timeout: 30_000 });
            await dashboard.getByRole('button', { name: 'New project' }).click();
            const dialog = dashboard.locator('.new-project-dialog');
            await expect(dialog).toBeVisible();
            const card = dialog.locator('.new-project-card', { hasText: '3D layered component' });
            await card.click();
            await expect(dialog).toContainText('bundled 3D tetrahedral mesh');
            await dialog.getByRole('button', { name: 'Create Project' }).click();
            await expect(dialog).toBeHidden();

            await dashboard.locator('.festim-tab', { hasText: 'Mesh' }).click();
            await expect(dashboard.getByRole('button', { name: 'Mesh active CAD document' })).toBeVisible();
            await expect(dashboard.getByRole('button', { name: 'Import CAD mesh…' })).toBeVisible();
            const volumeInput = dashboard.locator('input[aria-label="XDMF volume file"]');
            const facetInput = dashboard.locator('input[aria-label="XDMF facet file"]');
            await expect(volumeInput).toHaveValue(/festim-meshes\/cad-component-3d\/volume\.xdmf$/);
            await expect(facetInput).toHaveValue(/festim-meshes\/cad-component-3d\/facet\.xdmf$/);
            expect(fs.existsSync(await volumeInput.inputValue())).toBe(true);
            expect(fs.existsSync(await facetInput.inputValue())).toBe(true);
            expect(fs.existsSync(path.join(meshDirectory, 'volume.h5'))).toBe(true);
            expect(fs.existsSync(path.join(meshDirectory, 'facet.h5'))).toBe(true);

            // The bundled tags become volume/surface subdomains and region links.
            await expect(dashboard).toContainText('armour');
            await expect(dashboard).toContainText('substrate');
            await expect(dashboard).toContainText('armour → volume id 1');
            await expect(dashboard).toContainText('back → surface id 2');

            expect(errors, `console/page errors:\n${errors.join('\n')}`).toEqual([]);
        } finally {
            if (!existedBefore) {
                fs.rmSync(meshDirectory, { recursive: true, force: true });
                const parent = path.dirname(meshDirectory);
                if (fs.existsSync(parent) && fs.readdirSync(parent).length === 0) {
                    fs.rmdirSync(parent);
                }
            }
        }
    });
});
