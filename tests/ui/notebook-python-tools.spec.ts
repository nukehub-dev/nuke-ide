import { expect, test, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import {
    NotebookHarnessPrerequisiteError,
    ensureNotebookPythonTarget,
    filterPageErrors,
    launchNotebookProfile,
    preflightNotebookProfile,
    scanNotebookServerErrors,
    writeWorkspacePythonSettings,
    type NotebookProfileLauncher,
    type NotebookPythonTarget
} from './notebook-profile-launcher';
import { collectErrors, openFileByQuickOpen, runCommand, waitForWorkbench } from './helpers';

/**
 * Opt-in real-browser evidence for the Nuke Python native-profile tools:
 * target-aware completion/hover/definition, Theia Test Explorer pytest
 * integration and the Nuke-owned debugpy configuration.
 *
 * Enable with NUKE_NOTEBOOK_E2E=1; see tests/ui/NOTEBOOK_PROFILE_E2E.md.
 */

test.skip(
    !process.env.NUKE_NOTEBOOK_E2E,
    'set NUKE_NOTEBOOK_E2E=1 to run the Python tools browser E2E (also needs a built browser bundle, downloaded plugins, and a Python target with debugpy/jedi/pytest)'
);

const COMPLETION_FILE = 'completion_smoke.py';
const DEBUG_FILE = 'debug_smoke.py';
const TEST_FILE = 'tests/test_python_tools.py';

function filteredPageErrors(messages: readonly string[]): string[] {
    return filterPageErrors(messages).filter(
        (message) =>
            !(
                message.includes('plugin-host ERROR') &&
                message.includes('DeprecationWarning') &&
                (message.includes('[DEP0040]') || message.includes('[DEP0205]'))
            ) &&
            // Exact baseline warning emitted by Theia's upstream TestTreeWidget
            // inline-action Fragment when the Testing view renders.
            !(
                message.includes('root ERROR Each child in a list should have a unique "key" prop.') &&
                message.includes('Check the render method of `Fragment`')
            )
    );
}

function filteredServerErrors(logs: string): string[] {
    return scanNotebookServerErrors(logs).filter((line) => !line.includes('Failed to load plugin localization bundles'));
}

async function expandTestTreeRow(page: Page, text: string): Promise<void> {
    const view = page.locator('.theia-test-view');
    await expect(view).toBeVisible({ timeout: 30_000 });
    const row = view.locator('.theia-TreeNode', { hasText: text }).first();
    await expect(row).toBeVisible({ timeout: 30_000 });
    const expanded = await row.evaluate((element) => element.classList.contains('theia-mod-expanded'));
    if (!expanded) {
        const twistie = row.locator('.theia-tree-node-expansion, .codicon-chevron-right').first();
        if ((await twistie.count()) > 0) {
            await twistie.click();
        } else {
            await row.click();
            await page.keyboard.press('ArrowRight');
        }
    }
    await expect(view.locator('.theia-TreeNode', { hasText: text }).first()).toBeVisible();
}

test('native profile Python language server: explicit start, status and stop with a fake server', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    let launcher: NotebookProfileLauncher | undefined;
    let target: NotebookPythonTarget | undefined;
    let completed = false;
    let skipped = false;
    const pageErrors = collectErrors(page);
    const lspFile = 'lsp_smoke.py';

    try {
        const preflight = preflightNotebookProfile({ profile: 'native' });
        target = await ensureNotebookPythonTarget();
        const fakeServer = path.join(
            preflight.repoRoot,
            'extensions',
            'nuke-python',
            'tests',
            'fixtures',
            'fake-python-language-server.cjs'
        );
        launcher = await launchNotebookProfile({
            profile: preflight.profile,
            pluginsSourceDir: preflight.pluginsSourceDir,
            repoRoot: preflight.repoRoot,
            pythonTargetPath: target.executable,
            extraEnv: {
                NUKE_PYTHON_BASEDPYRIGHT_SERVER: fakeServer,
                NUKE_FAKE_LSP_MARKER: 'browser-e2e'
            },
            testOutputDir: testInfo.outputPath(),
            prepareWorkspace: (workspace) => {
                writeWorkspacePythonSettings(workspace, target!.executable);
                fs.writeFileSync(path.join(workspace, lspFile), ['value = 1', 'FAKE_ERROR', 'print(value)', ''].join('\n'), 'utf8');
            }
        });

        await page.goto(launcher.url);
        await waitForWorkbench(page, 120_000);
        await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });
        await openFileByQuickOpen(page, lspFile);
        await expect(page.locator('.lm-TabBar-tabLabel', { hasText: lspFile })).toBeVisible({ timeout: 60_000 });
        await expect(page.locator('.theia-editor .monaco-editor').first()).toBeVisible({ timeout: 60_000 });

        await runCommand(page, 'Start Python Language Server');
        await expect(page.locator('.theia-notifications-overlay')).toContainText(/Python language server started/i, { timeout: 30_000 });
        await runCommand(page, 'Show Python Language Server Status');
        await expect(page.locator('.theia-notifications-overlay')).toContainText(/fake-basedpyright/i, { timeout: 30_000 });
        await expect(page.locator('.theia-notifications-overlay')).toContainText(/open document/i, { timeout: 30_000 });

        await runCommand(page, 'Stop Python Language Server');
        await expect(page.locator('.theia-notifications-overlay')).toContainText(/Python language server stopped/i, { timeout: 30_000 });

        const unexpectedPageErrors = filteredPageErrors(pageErrors);
        expect(unexpectedPageErrors, `console/page errors:\n${unexpectedPageErrors.join('\n')}`).toEqual([]);
        const serverErrors = filteredServerErrors(launcher.logs());
        expect(serverErrors, `server errors:\n${serverErrors.join('\n')}`).toEqual([]);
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
        if (launcher) {
            if (failed) {
                try {
                    await testInfo.attach('notebook-server.log', { body: launcher.logs(), contentType: 'text/plain' });
                    if (pageErrors.length > 0) {
                        await testInfo.attach('notebook-page-errors.txt', { body: pageErrors.join('\n'), contentType: 'text/plain' });
                    }
                } catch {
                    // Best-effort diagnostics attachment.
                }
            }
            await launcher.cleanup({ preserve: failed });
        }
        if (target) {
            await target.cleanup();
        }
    }
});

test('native profile Python editor tools: completion, Test Explorer and debugpy', async ({ page }, testInfo) => {
    test.setTimeout(300_000);
    let launcher: NotebookProfileLauncher | undefined;
    let target: NotebookPythonTarget | undefined;
    let completed = false;
    let skipped = false;
    const pageErrors = collectErrors(page);

    try {
        const preflight = preflightNotebookProfile({ profile: 'native' });
        target = await ensureNotebookPythonTarget();
        const pythonPath = target.executable;
        launcher = await launchNotebookProfile({
            profile: preflight.profile,
            pluginsSourceDir: preflight.pluginsSourceDir,
            repoRoot: preflight.repoRoot,
            pythonTargetPath: pythonPath,
            testOutputDir: testInfo.outputPath(),
            prepareWorkspace: (workspace) => {
                writeWorkspacePythonSettings(workspace, pythonPath);
                fs.writeFileSync(
                    path.join(workspace, 'alpha_mod.py'),
                    ['def greet_alpha(who: str) -> str:', '    """Return an alpha greeting."""', '    return "alpha " + who', ''].join(
                        '\n'
                    ),
                    'utf8'
                );
                fs.writeFileSync(path.join(workspace, COMPLETION_FILE), 'import alpha_mod\nalpha_mod.gr', 'utf8');
                fs.writeFileSync(
                    path.join(workspace, DEBUG_FILE),
                    ['import time', 'print("debug smoke output", flush=True)', 'time.sleep(1)', ''].join('\n'),
                    'utf8'
                );
                fs.mkdirSync(path.join(workspace, 'tests'), { recursive: true });
                fs.writeFileSync(path.join(workspace, TEST_FILE), ['def test_alpha():', '    assert 1 + 1 == 2', ''].join('\n'), 'utf8');
            }
        });

        await page.goto(launcher.url);
        await waitForWorkbench(page, 120_000);
        await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });

        // Completion: the selected target's local module is resolved (jedi).
        await openFileByQuickOpen(page, COMPLETION_FILE);
        await expect(page.locator('.lm-TabBar-tabLabel', { hasText: COMPLETION_FILE })).toBeVisible({ timeout: 60_000 });
        const editor = page.locator('.theia-editor .monaco-editor').first();
        await expect(editor).toBeVisible({ timeout: 60_000 });
        await editor.click();
        await page.keyboard.press('Control+End');
        await page.waitForTimeout(200);
        await page.keyboard.press('Control+Space');
        const suggest = page.locator('.suggest-widget, .monaco-editor .suggest-widget').first();
        await expect(suggest).toBeVisible({ timeout: 30_000 });
        await expect
            .poll(async () => (await suggest.innerText().catch(() => '')).replace(/\s+/g, ' '), { timeout: 30_000 })
            .toContain('greet_alpha');
        await page.keyboard.press('Escape');

        // Test Explorer: open the Testing activity-bar container, refresh,
        // expand the controller tree and run the test.
        await page.locator('#shell-tab-test-view-container').click();
        const testView = page.locator('.theia-test-view');
        await expect(testView).toBeVisible({ timeout: 30_000 });
        await runCommand(page, 'Refresh Tests');
        await expect(testView).toContainText('Nuke Python (pytest)', { timeout: 60_000 });
        await expandTestTreeRow(page, 'Nuke Python (pytest)');
        await expandTestTreeRow(page, 'workspace');
        await expandTestTreeRow(page, 'tests/test_python_tools.py');
        await expect(testView).toContainText('test_alpha', { timeout: 30_000 });
        await runCommand(page, 'Run All Tests');
        const testRunView = page.locator('.theia-test-run-view');
        await expect
            .poll(async () => (await testRunView.innerText().catch(() => '')).replace(/\s+/g, ' '), { timeout: 60_000 })
            .toContain('test_alpha');
        await expect(page.locator('.theia-test-run-view .passed').first()).toBeVisible({ timeout: 60_000 });

        // Debug Current File: starts a real debugpy session and streams output.
        await openFileByQuickOpen(page, DEBUG_FILE);
        await expect(page.locator('.lm-TabBar-tabLabel', { hasText: DEBUG_FILE })).toBeVisible({ timeout: 60_000 });
        await runCommand(page, 'Debug Python File');
        await expect
            .poll(async () => (await page.locator('body').innerText()).replace(/\s+/g, ' '), { timeout: 60_000 })
            .toMatch(/debug smoke output|Debug .*debug_smoke\.py/i);
        await page.keyboard.press('Control+Shift+Y');
        await expect
            .poll(
                async () =>
                    (
                        await page
                            .locator('#debug-console')
                            .innerText()
                            .catch(() => '')
                    ).replace(/\s+/g, ' '),
                {
                    timeout: 60_000
                }
            )
            .toContain('debug smoke output');

        await page.waitForTimeout(300);
        const unexpectedPageErrors = filteredPageErrors(pageErrors);
        expect(unexpectedPageErrors, `console/page errors during Python tools run:\n${unexpectedPageErrors.join('\n')}`).toEqual([]);
        const serverErrors = filteredServerErrors(launcher.logs());
        expect(serverErrors, `Python tools server errors:\n${serverErrors.join('\n')}`).toEqual([]);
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
        if (failed) {
            try {
                if (launcher) {
                    await testInfo.attach('notebook-server.log', {
                        body: launcher.logs(),
                        contentType: 'text/plain'
                    });
                }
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
                    console.log(`[notebook-profile] preserved artifacts at ${result.preservedPath}`);
                }
            } catch (cleanupError) {
                console.warn(
                    `[notebook-profile] cleanup failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`
                );
            }
        }
        if (target) {
            try {
                await target.cleanup({ preserve: failed && process.env.NUKE_KEEP_NOTEBOOK_ARTIFACTS === '1' });
            } catch (cleanupError) {
                console.warn(
                    `[notebook-profile] python target cleanup failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`
                );
            }
        }
    }
});
