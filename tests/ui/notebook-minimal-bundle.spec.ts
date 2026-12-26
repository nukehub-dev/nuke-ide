import { expect, test, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import {
    NotebookHarnessPrerequisiteError,
    assertPlugins,
    filterPageErrors,
    launchNotebook,
    preflightNotebook,
    scanNotebookServerErrors,
    writeNotebook,
    type NotebookLauncher
} from './notebook-launcher';
import { collectErrors, openFileByQuickOpen, runCommand, waitForWorkbench } from './helpers';

/**
 * Opt-in evidence for a genuinely pruned application bundle.
 *
 * Unlike the full browser bundle (which stages a plugin tree alongside all
 * optional extensions), this spec requires `applications/browser` to have been
 * built with `NUKE_EXTENSIONS=none`, which removes optional extensions from
 * the bundle itself. It verifies Core boot, stock `.ipynb` opening/creation
 * through the required built-in plugin, and the absence of dead Nuke
 * Notebook/Nuke Python UI.
 *
 * Build and run:
 *   NUKE_EXTENSIONS=none yarn build:browser
 *   NUKE_MINIMAL_BUNDLE_E2E=1 npx playwright test -c playwright.notebook.config.ts \
 *     tests/ui/notebook-minimal-bundle.spec.ts
 * Restore the default browser bundle afterwards (`yarn build:browser`).
 */

test.skip(!process.env.NUKE_MINIMAL_BUNDLE_E2E, 'set NUKE_MINIMAL_BUNDLE_E2E=1 with a browser bundle built using NUKE_EXTENSIONS=none');

const REQUIRED_PLUGINS = ['vscode.ipynb', 'vscode.python', 'vscode.builtin-notebook-renderers', 'pkief.material-icon-theme'];

interface ExtensionSetManifest {
    included?: unknown;
    excluded?: unknown;
}

function readExtensionSetManifest(repoRoot: string): ExtensionSetManifest | undefined {
    const manifestPath = path.join(repoRoot, 'applications', 'browser', 'lib', 'extension-set.json');
    try {
        return JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as ExtensionSetManifest;
    } catch {
        return undefined;
    }
}

function filterMinimalBundlePageErrors(messages: readonly string[]): string[] {
    return filterPageErrors(messages).filter(
        (message) =>
            // Exact upstream Theia plugin-host assertion reproduced by the
            // stock built-in ipynb create command when nuke-notebook is pruned.
            !/^Error: Assertion failed \(document 'vscode-notebook-cell:[^']+' already exists!\)$/.test(message)
    );
}

test.describe('minimal pruned browser bundle', () => {
    test('boots Core without optional notebook/Python extensions and keeps stock notebook support', async ({ page }, testInfo) => {
        let launcher: NotebookLauncher | undefined;
        let completed = false;
        let skipped = false;
        const pageErrors = collectErrors(page);

        try {
            const preflight = preflightNotebook({ requireNotebookExtension: false });
            const manifest = readExtensionSetManifest(preflight.repoRoot);
            const included = Array.isArray(manifest?.included)
                ? manifest.included.filter((entry): entry is string => typeof entry === 'string')
                : [];
            if (included.includes('nuke-notebook') || included.includes('nuke-python')) {
                skipped = true;
                test.skip(true, 'requires a pruned minimal bundle: run "NUKE_EXTENSIONS=none yarn build:browser" first');
                return;
            }
            expect(included, 'minimal bundle must keep required Core extensions').toEqual(
                expect.arrayContaining(['nuke-core', 'nuke-essentials'])
            );

            launcher = await launchNotebook({
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                requireNotebookExtension: false,
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    writeNotebook(workspace, 'minimal-read.ipynb', [
                        { cellType: 'markdown', id: 'minimal-md', source: '# Minimal bundle fixture' },
                        { cellType: 'code', id: 'minimal-code', source: 'print("minimal fixture")' }
                    ]);
                }
            });

            const pluginIds = assertPlugins(launcher.stagedPluginsDir, preflight.repoRoot);
            for (const required of REQUIRED_PLUGINS) {
                expect(pluginIds, `minimal required built-in ${required}`).toContain(required);
            }

            await page.goto(launcher.url);
            await waitForWorkbench(page, 120_000);
            await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });

            // Stock .ipynb editor/serializer from the required built-in plugin
            // still opens standard notebooks after optional extensions are pruned.
            await openFileByQuickOpen(page, 'minimal-read.ipynb');
            await expect(page.locator('.theia-notebook-main-container')).toBeVisible({ timeout: 60_000 });
            await expect(page.locator('.lm-TabBar-tabLabel', { hasText: 'minimal-read.ipynb' })).toBeVisible({ timeout: 30_000 });
            await expect(page.locator('.theia-notebook-cell')).toHaveCount(2);

            // No dead Nuke Notebook/Nuke Python actions remain in the palette.
            await expectPaletteMatches(page, 'Nuke Notebook', 0);
            await expectPaletteMatches(page, 'Choose Notebook Environment', 0);
            await expectPaletteMatches(page, 'Nuke Python: Run Python File', 0);

            // The built-in plugin's own creation command stays available when
            // nuke-notebook is pruned, and creates a stock untitled notebook.
            await expectPaletteMatches(page, 'New Jupyter Notebook', 1);
            await page.locator('#theia-app-shell').click({ position: { x: 10, y: 10 } });
            await runCommand(page, 'New Jupyter Notebook');
            await expect(page.locator('.theia-notebook-main-container:visible')).toBeVisible({ timeout: 60_000 });
            await expect(page.locator('.theia-notebook-main-container:visible .theia-notebook-cell')).toHaveCount(1);
            await expect(page.locator('.lm-TabBar-tabLabel', { hasText: /Untitled-notebook-1/ })).toBeVisible({ timeout: 30_000 });

            // Nuke Tools has no dead Notebook or Python sections when their
            // extensions are pruned, and Welcome hides the optional shortcut
            // while keeping its generic Start actions.
            await runCommand(page, 'Nuke: Focus Tools Sidebar');
            const sidebar = page.locator('#nuke-tools-sidebar');
            await expect(sidebar).toBeVisible({ timeout: 30_000 });
            await expect(sidebar.locator('.nuke-tools-tile', { hasText: 'Notebook' })).toHaveCount(0);
            await expect(sidebar.locator('.nuke-tools-tile', { hasText: 'Python' })).toHaveCount(0);
            await expect(sidebar.locator('.nuke-tools-item-label', { hasText: 'New Jupyter Notebook' })).toHaveCount(0);
            await expect(sidebar.locator('.nuke-tools-item-label', { hasText: 'Run Python File' })).toHaveCount(0);
            await expect(sidebar.locator('.nuke-tools-item-label', { hasText: 'Insert Analysis' })).toHaveCount(0);

            await runCommand(page, 'Welcome');
            const start = page.locator('.gs-section-1');
            await expect(start.locator('.gs-section-header')).toHaveText('Start');
            await expect(start.locator('.gs-link', { hasText: /^New File/ })).toBeVisible();
            await expect(start.locator('.gs-link', { hasText: /^New Jupyter Notebook$/ })).toHaveCount(0);

            const unexpectedPageErrors = filterMinimalBundlePageErrors(pageErrors);
            expect(unexpectedPageErrors, `console/page errors during minimal bundle run:\n${unexpectedPageErrors.join('\n')}`).toEqual([]);
            const serverErrors = scanNotebookServerErrors(launcher.logs());
            expect(serverErrors, `minimal bundle server errors:\n${serverErrors.join('\n')}`).toEqual([]);

            completed = true;
        } catch (error) {
            if (error instanceof NotebookHarnessPrerequisiteError) {
                skipped = true;
                test.skip(true, error.message);
                return;
            }
            throw error;
        } finally {
            const failed = !completed && !skipped;
            if (launcher && failed) {
                try {
                    await testInfo.attach('notebook-server.log', {
                        body: launcher.logs(),
                        contentType: 'text/plain'
                    });
                    if (pageErrors.length > 0) {
                        await testInfo.attach('notebook-page-errors.txt', {
                            body: pageErrors.join('\n'),
                            contentType: 'text/plain'
                        });
                    }
                } catch {
                    // Best-effort diagnostics attachment.
                }
            }
            if (launcher) {
                try {
                    const result = await launcher.cleanup({ preserve: failed });
                    if (result.preservedPath) {
                        console.log(`[notebook] preserved artifacts at ${result.preservedPath}`);
                    }
                } catch (cleanupError) {
                    console.warn(
                        `[notebook] cleanup failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`
                    );
                }
            }
        }
    });
});

async function expectPaletteMatches(page: Page, query: string, expectedCount: number): Promise<void> {
    await page.locator('#theia-app-shell').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press('Control+Shift+P');
    const input = page.locator('.quick-input-widget input');
    await expect(input).toBeVisible({ timeout: 10_000 });
    await input.fill(`>${query}`);
    const rows = page.locator('.quick-input-widget .monaco-list-row', { hasText: query });
    if (expectedCount === 0) {
        await expect(rows).toHaveCount(0, { timeout: 5_000 });
    } else {
        await expect.poll(async () => await rows.count(), { timeout: 20_000, message: `palette matches for ${query}` }).toBe(expectedCount);
    }
    await page.keyboard.press('Escape');
    await expect(input).toBeHidden({ timeout: 5_000 });
}
