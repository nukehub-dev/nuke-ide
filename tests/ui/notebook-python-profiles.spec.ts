import { expect, test, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import {
    NotebookHarnessPrerequisiteError,
    assertProfilePlugins,
    ensureNotebookPythonTarget,
    filterPageErrors,
    launchNotebookProfile,
    preflightNotebookProfile,
    scanNotebookServerErrors,
    type NotebookProfileLauncher,
    type NotebookProfileName,
    type NotebookPythonTarget
} from './notebook-profile-launcher';
import { collectErrors, openFileByQuickOpen, waitForWorkbench } from './helpers';

/**
 * Opt-in real-browser evidence for profile action ownership.
 *
 * Nuke Python owns visible Python editor actions only in the `bridge` and
 * `native` profiles. `legacy` and `native-with-python` keep the Microsoft
 * Python plugin as the visible action owner, and `minimal` prunes optional
 * native extensions; in all three profiles the Nuke-owned toolbar/context
 * actions must stay hidden even though the explicit palette commands remain
 * registered when nuke-python is part of the build.
 *
 * Enable with `NUKE_NOTEBOOK_E2E=1`; see `tests/ui/NOTEBOOK_PROFILE_E2E.md`.
 */

test.skip(
    !process.env.NUKE_NOTEBOOK_E2E,
    'set NUKE_NOTEBOOK_E2E=1 to run the notebook/Python profile E2E (also needs a built browser bundle, downloaded plugins, and a Python notebook target)'
);

interface ProfileActionCase {
    readonly profile: NotebookProfileName;
    readonly expectedProviders: readonly string[];
    readonly nukePythonOwnsActions: boolean;
}

const PROFILE_CASES: readonly ProfileActionCase[] = [
    { profile: 'bridge', expectedProviders: ['ms-toolsai.jupyter'], nukePythonOwnsActions: true },
    { profile: 'native', expectedProviders: [], nukePythonOwnsActions: true },
    { profile: 'legacy', expectedProviders: ['ms-python.python', 'ms-toolsai.jupyter'], nukePythonOwnsActions: false },
    { profile: 'native-with-python', expectedProviders: ['ms-python.python'], nukePythonOwnsActions: false },
    { profile: 'minimal', expectedProviders: [], nukePythonOwnsActions: false }
];

const PROVIDER_IDS = ['ms-python.python', 'ms-toolsai.jupyter'] as const;
const REQUIRED_PLUGINS = ['vscode.ipynb', 'vscode.python', 'vscode.builtin-notebook-renderers', 'pkief.material-icon-theme'];
const PYTHON_FIXTURE = 'ownership-smoke.py';
const PYTHON_SOURCE = 'print("profile ownership smoke")\n';
const PALETTE_CONTROL = 'Nuke Python: Run Python File';
const NUKE_PYTHON_TOOLBAR_COMMANDS = [
    'nuke.python.runFile',
    'nuke.python.runSelection',
    'nuke.python.formatDocument',
    'nuke.python.stop'
] as const;
const NUKE_PYTHON_TOOLBAR_IDS = NUKE_PYTHON_TOOLBAR_COMMANDS.map((command) => `${command}.toolbar`);

interface ToolbarSnapshot {
    readonly directToolbarIds: string[];
    readonly directTitles: string[];
    readonly moreMenuAvailable: boolean;
    readonly menuCommands: string[];
    readonly menuLabels: string[];
    readonly toolbarHtml: string;
}

function isKnownPluginHostDeprecationNoise(message: string): boolean {
    return (
        message.includes('plugin-host ERROR') &&
        message.includes('DeprecationWarning') &&
        (message.includes('[DEP0040]') || message.includes('[DEP0205]'))
    );
}

function filterProfilePageErrors(messages: readonly string[]): string[] {
    return filterPageErrors(messages).filter((message) => !isKnownPluginHostDeprecationNoise(message));
}

function filterProfileServerErrors(logs: string): string[] {
    // Downloaded Microsoft plugins omit optional l10n folders; the plugin
    // host logs those as baseline localization noise. The temp layout path
    // also contains "nuke-notebook", which otherwise trips the generic
    // notebook server-error scan.
    return scanNotebookServerErrors(logs).filter((line) => !line.includes('Failed to load plugin localization bundles'));
}

function hasNukePythonInBuild(extensionSetPath: string): boolean {
    try {
        const parsed = JSON.parse(fs.readFileSync(extensionSetPath, 'utf-8')) as { included?: unknown };
        return !Array.isArray(parsed.included) || parsed.included.includes('nuke-python');
    } catch {
        return true;
    }
}

async function assertPaletteCommandState(page: Page, expectedPresent: boolean): Promise<void> {
    await page.locator('#theia-app-shell').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press('Control+Shift+P');
    const input = page.locator('.quick-input-widget input');
    await expect(input).toBeVisible({ timeout: 10_000 });
    await input.fill(`>${PALETTE_CONTROL}`);
    const row = page.locator('.quick-input-widget .monaco-list-row', { hasText: PALETTE_CONTROL }).first();
    if (expectedPresent) {
        await expect(row).toBeVisible({ timeout: 15_000 });
    } else {
        await expect(row).toHaveCount(0, { timeout: 5_000 });
    }
    await page.keyboard.press('Escape');
    await expect(input).toBeHidden({ timeout: 5_000 });
}

async function inspectEditorToolbar(page: Page): Promise<ToolbarSnapshot> {
    const tab = page.locator('.lm-TabBar-tab', { hasText: PYTHON_FIXTURE }).first();
    await expect(tab).toBeVisible({ timeout: 30_000 });
    const tabBar = tab.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " lm-TabBar ")][1]');
    const toolbar = tabBar.locator('.lm-TabBar-toolbar').first();
    await expect(toolbar).toBeVisible({ timeout: 30_000 });

    const directToolbarIds = await toolbar
        .locator('[id]')
        .evaluateAll((elements) => elements.map((element) => element.id).filter((id) => id.length > 0));
    const directTitles = await toolbar
        .locator('[title]')
        .evaluateAll((elements) => elements.map((element) => element.getAttribute('title') ?? '').filter((title) => title.length > 0));
    const toolbarHtml = await toolbar.evaluate((element) => element.outerHTML);

    const more = toolbar.locator('#__more__').first();
    const moreMenuAvailable = await more.isVisible().catch(() => false);
    if (!moreMenuAvailable) {
        return {
            directToolbarIds,
            directTitles,
            moreMenuAvailable,
            menuCommands: [],
            menuLabels: [],
            toolbarHtml
        };
    }

    await more.click();
    const menuItems = page.locator('.lm-Menu-item:visible, .p-Menu-item:visible');
    await expect(menuItems.first()).toBeVisible({ timeout: 10_000 });
    const entries = await menuItems.evaluateAll((items) =>
        items.map((item) => ({
            command: item.getAttribute('data-command') ?? (item as HTMLElement).dataset.command ?? '',
            label: (item.querySelector('.lm-Menu-itemLabel, .p-Menu-itemLabel')?.textContent ?? item.textContent ?? '')
                .replace(/\s+/g, ' ')
                .trim()
        }))
    );
    await page.keyboard.press('Escape');
    await expect(menuItems.first())
        .toBeHidden({ timeout: 5_000 })
        .catch(() => undefined);
    return {
        directToolbarIds,
        directTitles,
        moreMenuAvailable,
        menuCommands: entries.map((entry) => entry.command).filter((command) => command.length > 0),
        menuLabels: entries.map((entry) => entry.label).filter((label) => label.length > 0),
        toolbarHtml
    };
}

function nukeOwnedEntries(snapshot: ToolbarSnapshot): string[] {
    return [
        ...snapshot.directToolbarIds.filter((id) => id.startsWith('nuke.python.')),
        ...snapshot.menuCommands.filter((command) => command.startsWith('nuke.python.'))
    ];
}

async function waitForOwnershipState(page: Page, expectedOwned: boolean, timeoutMs = 20_000): Promise<ToolbarSnapshot> {
    const started = Date.now();
    let snapshot = await inspectEditorToolbar(page);
    while (Date.now() - started < timeoutMs) {
        const entries = nukeOwnedEntries(snapshot);
        if (expectedOwned) {
            if (NUKE_PYTHON_TOOLBAR_COMMANDS.every((command) => entries.includes(command))) {
                return snapshot;
            }
        } else if (Date.now() - started >= 2_000) {
            // Wait past the asynchronous getProfileInfo()/context-key refresh
            // before asserting absence so a startup race cannot pass silently.
            return snapshot;
        }
        await page.waitForTimeout(400);
        snapshot = await inspectEditorToolbar(page);
    }
    return snapshot;
}

for (const profileCase of PROFILE_CASES) {
    test(`${profileCase.profile} profile owns visible Python editor actions correctly`, async ({ page }, testInfo) => {
        let launcher: NotebookProfileLauncher | undefined;
        let target: NotebookPythonTarget | undefined;
        let completed = false;
        let skipped = false;
        let snapshot: ToolbarSnapshot | undefined;
        const pageErrors = collectErrors(page);

        try {
            const preflight = preflightNotebookProfile({ profile: profileCase.profile });
            target = await ensureNotebookPythonTarget();
            launcher = await launchNotebookProfile({
                profile: profileCase.profile,
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                pythonTargetPath: target.executable,
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    fs.writeFileSync(path.join(workspace, PYTHON_FIXTURE), PYTHON_SOURCE, 'utf-8');
                    // Keep the Microsoft Python plugin quiet when it is staged
                    // into legacy/native-with-python profiles.
                    const vscodeDir = path.join(workspace, '.vscode');
                    fs.mkdirSync(vscodeDir, { recursive: true });
                    fs.writeFileSync(
                        path.join(vscodeDir, 'settings.json'),
                        JSON.stringify({ 'python.defaultInterpreterPath': target?.executable ?? '' }, null, 2) + '\n',
                        'utf-8'
                    );
                }
            });

            const pluginIds = assertProfilePlugins(launcher.stagedPluginsDir, profileCase.profile, preflight.repoRoot);
            for (const required of REQUIRED_PLUGINS) {
                expect(pluginIds, `${profileCase.profile}: required built-in ${required}`).toContain(required);
            }
            for (const provider of PROVIDER_IDS) {
                if (profileCase.expectedProviders.includes(provider)) {
                    expect(pluginIds, `${profileCase.profile}: expected provider ${provider}`).toContain(provider);
                } else {
                    expect(pluginIds, `${profileCase.profile}: unexpected provider ${provider}`).not.toContain(provider);
                }
            }
            expect([...pluginIds].sort()).toEqual([...launcher.pluginIds].sort());

            await page.goto(launcher.url);
            await waitForWorkbench(page, 120_000);
            await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });

            await openFileByQuickOpen(page, PYTHON_FIXTURE);
            await expect(page.locator('.lm-TabBar-tabLabel', { hasText: PYTHON_FIXTURE })).toBeVisible({ timeout: 60_000 });
            await expect(page.locator('.theia-editor .monaco-editor').first()).toBeVisible({ timeout: 60_000 });

            const hasNukePython = hasNukePythonInBuild(preflight.bundle.extensionSetPath);
            await assertPaletteCommandState(page, hasNukePython);

            snapshot = await waitForOwnershipState(page, profileCase.nukePythonOwnsActions);
            const nukeEntries = nukeOwnedEntries(snapshot);
            console.log(
                `[profile-ownership] ${profileCase.profile}: owns=${String(profileCase.nukePythonOwnsActions)} ` +
                    `entries=${JSON.stringify(nukeEntries)} moreMenu=${String(snapshot.moreMenuAvailable)} ` +
                    `direct=${JSON.stringify(snapshot.directToolbarIds)} titles=${JSON.stringify(snapshot.directTitles)} ` +
                    `menuCommands=${JSON.stringify(snapshot.menuCommands)} menuLabels=${JSON.stringify(snapshot.menuLabels)}`
            );

            if (profileCase.nukePythonOwnsActions) {
                for (const command of NUKE_PYTHON_TOOLBAR_COMMANDS) {
                    expect(nukeEntries, `${profileCase.profile}: Nuke Python action ${command} must be visible`).toContain(command);
                }
                for (const label of ['Run Python File', 'Run Selection', 'Format Python Document', 'Stop Python']) {
                    expect(snapshot.menuLabels, `${profileCase.profile}: visible toolbar action label ${label}`).toContain(label);
                }
                expect(snapshot.moreMenuAvailable, `${profileCase.profile}: toolbar actions menu`).toBe(true);
            } else {
                expect(nukeEntries, `${profileCase.profile}: Nuke Python editor actions must stay hidden`).toEqual([]);
                for (const id of NUKE_PYTHON_TOOLBAR_IDS) {
                    expect(snapshot.directToolbarIds, `${profileCase.profile}: direct Nuke toolbar item ${id}`).not.toContain(id);
                }
            }

            await page.waitForTimeout(300);
            const unexpectedPageErrors = filterProfilePageErrors(pageErrors);
            expect(unexpectedPageErrors, `${profileCase.profile}: console/page errors:\n${unexpectedPageErrors.join('\n')}`).toEqual([]);
            const serverErrors = filterProfileServerErrors(launcher.logs());
            expect(serverErrors, `${profileCase.profile}: server errors:\n${serverErrors.join('\n')}`).toEqual([]);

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
                    await testInfo.attach('profile-action-diagnostics.json', {
                        body: JSON.stringify(
                            {
                                test: testInfo.title,
                                snapshot,
                                pageErrors
                            },
                            null,
                            2
                        ),
                        contentType: 'application/json'
                    });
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
}
