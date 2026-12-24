import { expect, test } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import {
    NotebookHarnessPrerequisiteError,
    launchNotebookProfile,
    preflightNotebookProfile,
    readNotebookFile,
    scanNotebookServerErrors,
    writeNotebook,
    writeWorkspaceSettings,
    type NotebookProfileLauncher
} from './notebook-profile-launcher';
import { collectErrors, openFileByQuickOpen, waitForWorkbench } from './helpers';
import {
    annotateBaselineNoise,
    assertCleanWorkbenchErrors,
    closeDirtyNotebookTabDiscarding,
    finalizeWorkbenchResources
} from './notebook-workbench-helpers';

/**
 * Opt-in browser regression for dirty-discard close and immediate reopen.
 *
 * The fixture uses ten code cells so the edited cell has handle 8 (the cell
 * URI shape observed when a stale disposed model deleted the replacement model
 * registration). Each cycle edits the cell, closes with "Don't Save", verifies
 * the disk file is untouched, and immediately reopens the notebook through
 * Quick Open; reopening must resolve the new model and all cell URIs and show
 * the original disk content.
 *
 * Enable with NUKE_NOTEBOOK_E2E=1; see tests/ui/NOTEBOOK_PROFILE_E2E.md.
 */

test.skip(
    !process.env.NUKE_NOTEBOOK_E2E,
    'set NUKE_NOTEBOOK_E2E=1 to run the dirty-discard reopen E2E (also needs a built browser bundle and downloaded plugins)'
);

const NOTEBOOK = 'dirty-discard-reopen.ipynb';
const CELL_COUNT = 10;
const EDITED_CELL_INDEX = 8;
const ORIGINAL_CELL_TEXT = 'print("original cell 9")';

test.describe('notebook dirty discard reopen', () => {
    test('discards dirty changes on close and reopens the original notebook without stale model state', async ({ page }, testInfo) => {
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
                    // Exercise stock Classic notebook cells and keep dirty edits
                    // unsaved so the discard prompt is deterministic.
                    writeWorkspaceSettings(workspace, { 'files.autoSave': 'off', 'nuke.notebook.interface': 'classic' });
                    writeNotebook(
                        workspace,
                        NOTEBOOK,
                        Array.from({ length: CELL_COUNT }, (_, index) => ({
                            cellType: 'code' as const,
                            id: `discard-cell-${String(index + 1).padStart(2, '0')}`,
                            source: index === EDITED_CELL_INDEX ? ORIGINAL_CELL_TEXT : `print("original cell ${index + 1}")`,
                            outputs:
                                index === EDITED_CELL_INDEX
                                    ? [
                                          {
                                              output_type: 'stream' as const,
                                              name: 'stdout' as const,
                                              text: ['saved output 9\n']
                                          }
                                      ]
                                    : [],
                            execution_count: index === EDITED_CELL_INDEX ? 4 : null
                        }))
                    );
                }
            });
            const workspace = launcher.workspace;
            const notebookPath = path.join(workspace, NOTEBOOK);
            const originalBytes = fs.readFileSync(notebookPath);

            await page.goto(launcher.url);
            await waitForWorkbench(page, 120_000);
            await expect(page.locator('#theia-statusBar')).toBeVisible({ timeout: 60_000 });

            await openFileByQuickOpen(page, NOTEBOOK);
            await expect(page.locator('.theia-notebook-main-container')).toBeVisible({ timeout: 60_000 });
            const cells = page.locator('.theia-notebook-cell');
            await expect(cells).toHaveCount(CELL_COUNT, { timeout: 30_000 });

            for (let cycle = 1; cycle <= 3; cycle += 1) {
                await expect(page.locator('.theia-notebook-main-container.error-message')).toHaveCount(0);
                await expect(cells).toHaveCount(CELL_COUNT, { timeout: 30_000 });
                const editedCell = cells.nth(EDITED_CELL_INDEX);
                await editedCell.scrollIntoViewIfNeeded();
                const editor = editedCell.locator('.monaco-editor').first();
                await expect(editor).toBeVisible({ timeout: 30_000 });
                const viewLines = editor.locator('.view-lines').first();
                await expect(viewLines).toContainText(ORIGINAL_CELL_TEXT, { timeout: 30_000 });
                await editor.click();
                await page.keyboard.press('Control+End');
                await page.keyboard.type(`\n# dirty discard edit ${cycle}`);
                await expect(viewLines).toContainText(`dirty discard edit ${cycle}`, { timeout: 15_000 });

                await closeDirtyNotebookTabDiscarding(page, NOTEBOOK);
                await expect(page.locator('.lm-TabBar-tab', { hasText: NOTEBOOK })).toHaveCount(0, { timeout: 15_000 });
                expect(fs.readFileSync(notebookPath).equals(originalBytes), 'discard mutated the original notebook on disk').toBe(true);

                await openFileByQuickOpen(page, NOTEBOOK);
                await expect(page.locator('.theia-notebook-main-container')).toBeVisible({ timeout: 60_000 });
                await expect(page.locator('.theia-notebook-main-container.error-message')).toHaveCount(0, { timeout: 30_000 });
                await expect(cells).toHaveCount(CELL_COUNT, { timeout: 30_000 });
                const reopenedEditedCell = cells.nth(EDITED_CELL_INDEX);
                await reopenedEditedCell.scrollIntoViewIfNeeded();
                const reopenedEditor = reopenedEditedCell.locator('.monaco-editor').first();
                await expect(reopenedEditor).toBeVisible({ timeout: 30_000 });
                const reopenedViewLines = reopenedEditor.locator('.view-lines').first();
                await expect(reopenedViewLines).toContainText(ORIGINAL_CELL_TEXT, { timeout: 30_000 });
                await expect(reopenedViewLines).not.toContainText('dirty discard edit');
                expect(fs.readFileSync(notebookPath).equals(originalBytes), 'reopen mutated the original notebook on disk').toBe(true);
            }

            const finalDocument = readNotebookFile(workspace, NOTEBOOK);
            expect(finalDocument.cells).toHaveLength(CELL_COUNT);
            expect(finalDocument.cells[EDITED_CELL_INDEX].source).toBe(ORIGINAL_CELL_TEXT);
            expect(fs.readFileSync(notebookPath).equals(originalBytes)).toBe(true);

            const clean = assertCleanWorkbenchErrors(pageErrors, [launcher]);
            annotateBaselineNoise(testInfo, clean);
            const serverLogs = launcher.logs();
            const staleResolutionErrors = [
                /Error resolving notebook model/i,
                /No notebook found for uri/i,
                /No cell found with handle/i,
                /Invalid vscode-notebook-cell URI/i
            ]
                .filter((pattern) => pattern.test(serverLogs))
                .map((pattern) => pattern.source);
            expect(staleResolutionErrors, `stale notebook model resolution errors in server log:\n${serverLogs}`).toEqual([]);
            expect(
                scanNotebookServerErrors(serverLogs).filter(
                    (line) =>
                        !line.includes('Uncaught Exception:  Error: Child process has been terminated') &&
                        !line.includes('Uncaught Exception:  Error: read ECONNRESET')
                ),
                `notebook server errors:\n${serverLogs}`
            ).toEqual([]);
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
            await finalizeWorkbenchResources(testInfo, pageErrors, [launcher], [], failed);
        }
    });
});
