import { expect, test, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import {
    NotebookHarnessPrerequisiteError,
    filterPageErrors,
    launchNotebookProfile,
    preflightNotebookProfile,
    readNotebookFile,
    scanNotebookServerErrors,
    writeNativeSmokeNotebook,
    writeWorkspaceSettings,
    type NotebookProfileLauncher
} from './notebook-profile-launcher';
import { collectErrors, runCommand, waitForWorkbench } from './helpers';

/**
 * Opt-in real-browser regression coverage for notebook creation safety.
 *
 * Seeds a disposable workspace with an existing three-cell `untitled.ipynb`,
 * then exercises New Jupyter Notebook from the command palette, File menu and
 * Nuke Tools. Creation must open untitled models without writing workspace
 * files, expose exactly one visible New Jupyter Notebook command, preserve
 * the existing notebook bytes through cancellation and overwrite-confirmation
 * cancellation, and save a new notebook through Save As.
 *
 * Enable with `NUKE_NOTEBOOK_E2E=1`; see `tests/ui/NOTEBOOK_PROFILE_E2E.md`.
 */

test.skip(
    !process.env.NUKE_NOTEBOOK_E2E,
    'set NUKE_NOTEBOOK_E2E=1 to run notebook creation safety E2E (also needs a built browser bundle and downloaded plugins)'
);

const EXISTING_NOTEBOOK = 'untitled.ipynb';
const CREATED_NOTEBOOK = 'created-from-new.ipynb';
const OMITTED_SUFFIX_NOTEBOOK = 'saved-without-suffix.ipynb';

test.describe('notebook creation safety', () => {
    test('creates untitled notebooks without overwriting existing files and exposes one create command', async ({ page }, testInfo) => {
        let launcher: NotebookProfileLauncher | undefined;
        let completed = false;
        let skipped = false;
        const pageErrors = collectErrors(page);

        try {
            const preflight = preflightNotebookProfile({ profile: 'native' });
            launcher = await launchNotebookProfile({
                profile: preflight.profile,
                pluginsSourceDir: preflight.pluginsSourceDir,
                repoRoot: preflight.repoRoot,
                testOutputDir: testInfo.outputPath(),
                prepareWorkspace: (workspace) => {
                    // Creation-safety coverage intentionally exercises the stock
                    // Classic Theia toolbar and cell surface.
                    writeWorkspaceSettings(workspace, { 'nuke.notebook.interface': 'classic' });
                    writeNativeSmokeNotebook(workspace, EXISTING_NOTEBOOK);
                }
            });

            const workspace = launcher.workspace;
            const existingPath = path.join(workspace, EXISTING_NOTEBOOK);
            const originalBytes = fs.readFileSync(existingPath);
            const originalDocument = readNotebookFile(workspace, EXISTING_NOTEBOOK);
            const initialEntries = fs.readdirSync(workspace).sort();

            await page.goto(launcher.url);
            await waitForWorkbench(page, 120_000);
            await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });

            // The command palette exposes one visible creation action, owned by
            // Nuke Notebook; the built-in plugin command is redirected/hidden.
            await page.locator('#theia-app-shell').click({ position: { x: 10, y: 10 } });
            await page.keyboard.press('Control+Shift+P');
            const paletteInput = page.locator('.quick-input-widget input');
            await expect(paletteInput).toBeVisible({ timeout: 10_000 });
            await paletteInput.fill('>New Jupyter Notebook');
            const paletteRows = page.locator('.quick-input-widget .monaco-list-row', { hasText: 'New Jupyter Notebook' });
            await expect
                .poll(async () => await paletteRows.count(), {
                    timeout: 20_000,
                    message: 'expected one visible New Jupyter Notebook command'
                })
                .toBe(1);
            await expect(paletteRows.first()).toContainText('Nuke Notebook: New Jupyter Notebook');
            await paletteRows.first().click();
            await expect(paletteInput).toBeHidden({ timeout: 10_000 });

            // Creation opens an untitled notebook with one empty editable cell
            // and no write dialog or automatic kernel/output activity.
            await expect(page.locator('.theia-notebook-main-container')).toBeVisible({ timeout: 60_000 });
            await expect(page.locator('.lm-TabBar-tabLabel', { hasText: 'Untitled-notebook-1.ipynb' })).toBeVisible({
                timeout: 30_000
            });
            await expect(page.locator('.theia-notebook-cell')).toHaveCount(1);
            await expect(page.locator('.theia-notebook-cell-editor-container .monaco-editor')).toHaveCount(1);
            await expect(page.locator('.theia-notebook-output')).toHaveCount(0);
            expect(await page.locator('.theia-SaveFileDialog').count()).toBe(0);
            expect(fs.readFileSync(existingPath)).toEqual(originalBytes);
            expect(readNotebookFile(workspace, EXISTING_NOTEBOOK).cells).toHaveLength(originalDocument.cells.length);
            expect(fs.readdirSync(workspace).sort()).toEqual(initialEntries);

            // File > New Jupyter Notebook opens the same untitled flow.
            await page
                .locator('.lm-MenuBar-itemLabel', { hasText: /^File$/ })
                .first()
                .click();
            const fileMenuItem = page.locator('.lm-Menu-itemLabel', { hasText: /^New Jupyter Notebook$/ }).first();
            await expect(fileMenuItem).toBeVisible({ timeout: 10_000 });
            await fileMenuItem.click();
            await expect(page.locator('.lm-TabBar-tabLabel', { hasText: 'Untitled-notebook-2.ipynb' })).toBeVisible({
                timeout: 30_000
            });
            expect(fs.readFileSync(existingPath)).toEqual(originalBytes);
            expect(fs.readdirSync(workspace).sort()).toEqual(initialEntries);

            // Nuke Tools exposes the same single creation command.
            await runCommand(page, 'Nuke: Focus Tools Sidebar');
            const sidebar = page.locator('#nuke-tools-sidebar');
            await expect(sidebar).toBeVisible({ timeout: 30_000 });
            const search = sidebar.getByRole('searchbox', { name: 'Search Nuke tools' });
            await search.fill('new jupyter notebook');
            const toolRow = sidebar.locator('.nuke-tools-result .nuke-tools-item', { hasText: 'New Jupyter Notebook' }).first();
            await expect(toolRow).toBeVisible({ timeout: 15_000 });
            await toolRow.click();
            await expect(page.locator('.lm-TabBar-tabLabel', { hasText: 'Untitled-notebook-3.ipynb' })).toBeVisible({
                timeout: 30_000
            });
            expect(fs.readFileSync(existingPath)).toEqual(originalBytes);
            expect(fs.readdirSync(workspace).sort()).toEqual(initialEntries);

            // Save As cancellation leaves the workspace untouched and keeps the
            // untitled notebook open.
            await selectNotebookTab(page, 'Untitled-notebook-1.ipynb');
            await pressSave(page);
            const saveDialog = page.locator('.theia-SaveFileDialog');
            await expect(saveDialog).toBeVisible({ timeout: 30_000 });
            await saveDialogOverlay(page).locator('.dialogControl button', { hasText: 'Cancel' }).click();
            await expect(saveDialog).toBeHidden({ timeout: 10_000 });
            expect(fs.readdirSync(workspace).sort()).toEqual(initialEntries);
            expect(fs.readFileSync(existingPath)).toEqual(originalBytes);
            await expect(page.locator('.lm-TabBar-tabLabel', { hasText: 'Untitled-notebook-1.ipynb' })).toBeVisible();

            // Saving over the existing notebook requires explicit confirmation.
            // Declining overwrite re-prompts for a destination; cancelling that
            // prompt preserves the original bytes and the untitled editor.
            await pressSave(page);
            await expect(saveDialog).toBeVisible({ timeout: 30_000 });
            await fillSaveDialogAndSubmit(page, EXISTING_NOTEBOOK);
            const overwriteDialog = page.locator('.dialogOverlay', { hasText: 'already exists' }).last();
            await expect(overwriteDialog).toBeVisible({ timeout: 15_000 });
            await overwriteDialog.locator('.dialogControl button', { hasText: 'Cancel' }).click();
            await expect(saveDialog).toBeVisible({ timeout: 15_000 });
            await saveDialogOverlay(page).locator('.dialogControl button', { hasText: 'Cancel' }).click();
            await expect(saveDialog).toBeHidden({ timeout: 10_000 });
            expect(fs.readFileSync(existingPath)).toEqual(originalBytes);
            expect(readNotebookFile(workspace, EXISTING_NOTEBOOK).cells).toHaveLength(3);
            expect(fs.readdirSync(workspace).sort()).toEqual(initialEntries);

            // Saving under a new name normalizes a repeated .ipynb suffix and
            // creates a valid standard notebook with one editable cell and
            // portable Python kernelspec metadata, while the pre-existing
            // untitled.ipynb remains untouched.
            await pressSave(page);
            await expect(saveDialog).toBeVisible({ timeout: 30_000 });
            await fillSaveDialogAndSubmit(page, `${CREATED_NOTEBOOK}.ipynb`);
            await expect(saveDialog).toBeHidden({ timeout: 30_000 });
            const createdPath = path.join(workspace, CREATED_NOTEBOOK);
            await expect.poll(() => fs.existsSync(createdPath), { timeout: 30_000 }).toBe(true);
            expect(fs.existsSync(`${createdPath}.ipynb`)).toBe(false);
            const created = readNotebookFile(workspace, CREATED_NOTEBOOK);
            expect(created.nbformat).toBe(4);
            expect(created.nbformat_minor).toBe(5);
            expect(created.cells).toHaveLength(1);
            expect(created.cells[0].cell_type).toBe('code');
            expect(created.cells[0].source).toBe('');
            expect(created.cells[0].id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
            expect(created.cells[0].execution_count).toBeNull();
            expect(created.cells[0].outputs ?? []).toEqual([]);
            expect(created.metadata).toMatchObject({
                kernelspec: { display_name: 'Python 3 (ipykernel)', language: 'python', name: 'python3' },
                language_info: { name: 'python' }
            });
            await expect(page.locator('.lm-TabBar-tabLabel', { hasText: CREATED_NOTEBOOK }).first()).toBeVisible({
                timeout: 30_000
            });

            // Adding a cell to an untitled notebook before its first Save As
            // must still produce nbformat 4.5 ids, and saving without a suffix
            // appends one canonical .ipynb extension.
            await selectNotebookTab(page, 'Untitled-notebook-2.ipynb');
            const addCodeCell = page
                .locator('#notebook-main-toolbar .theia-notebook-main-toolbar-item')
                .filter({ hasText: /Code/ })
                .first();
            await expect(addCodeCell).toBeVisible({ timeout: 15_000 });
            await addCodeCell.click();
            await expect(page.locator('.theia-notebook-main-container:visible .theia-notebook-cell')).toHaveCount(2, {
                timeout: 15_000
            });
            await pressSave(page);
            await expect(saveDialog).toBeVisible({ timeout: 30_000 });
            await fillSaveDialogAndSubmit(page, 'saved-without-suffix');
            await expect(saveDialog).toBeHidden({ timeout: 30_000 });
            const omittedPath = path.join(workspace, OMITTED_SUFFIX_NOTEBOOK);
            await expect.poll(() => fs.existsSync(omittedPath), { timeout: 30_000 }).toBe(true);
            expect(fs.existsSync(path.join(workspace, 'saved-without-suffix'))).toBe(false);
            const omitted = readNotebookFile(workspace, OMITTED_SUFFIX_NOTEBOOK);
            expect(omitted.cells).toHaveLength(2);
            const omittedIds = omitted.cells.map((cell) => cell.id);
            for (const id of omittedIds) {
                expect(id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
            }
            expect(new Set(omittedIds).size).toBe(2);
            expect(fs.readFileSync(existingPath)).toEqual(originalBytes);
            expect(fs.readdirSync(workspace).sort()).toEqual([...initialEntries, CREATED_NOTEBOOK, OMITTED_SUFFIX_NOTEBOOK].sort());

            const unexpectedPageErrors = filterCreationPageErrors(pageErrors);
            expect(unexpectedPageErrors, `console/page errors during notebook creation:\n${unexpectedPageErrors.join('\n')}`).toEqual([]);
            const serverErrors = scanNotebookServerErrors(launcher.logs());
            expect(serverErrors, `notebook server errors:\n${serverErrors.join('\n')}`).toEqual([]);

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
                        console.log(`[notebook-profile] preserved artifacts at ${result.preservedPath}`);
                    }
                } catch (cleanupError) {
                    console.warn(
                        `[notebook-profile] cleanup failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`
                    );
                }
            }
        }
    });
});

function filterCreationPageErrors(messages: readonly string[]): string[] {
    return filterPageErrors(messages).filter(
        (message) =>
            // Exact upstream Theia plugin-host assertions observed while Save
            // As replaces an untitled notebook with a file-backed model.
            !/^Error: Assertion failed \(document 'vscode-notebook-cell:[^']+' doesn't exist\)$/.test(message) &&
            !/^Error: Assertion failed \(active editor '[^']+' does not exist\)$/.test(message)
    );
}

async function pressSave(page: Page): Promise<void> {
    await page.locator('#theia-app-shell').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press('Control+S');
}

async function selectNotebookTab(page: Page, label: string): Promise<void> {
    const tab = page.locator('.lm-TabBar-tab', { hasText: label }).first();
    await expect(tab).toBeVisible({ timeout: 15_000 });
    await tab.click();
    await expect(page.locator('.lm-TabBar-tab.lm-mod-current .lm-TabBar-tabLabel', { hasText: label })).toBeVisible({ timeout: 15_000 });
}

function saveDialogOverlay(page: Page): ReturnType<Page['locator']> {
    return page
        .locator('.dialogOverlay')
        .filter({ has: page.locator('.theia-SaveFileDialog') })
        .last();
}

async function fillSaveDialogAndSubmit(page: Page, name: string): Promise<void> {
    const dialog = saveDialogOverlay(page);
    const field = dialog.locator('.theia-FileNameTextField');
    await expect(field).toBeVisible({ timeout: 15_000 });
    await field.fill(name);
    await field.press('End');
    await dialog.locator('.dialogControl button', { hasText: /^Save$/ }).click();
}
