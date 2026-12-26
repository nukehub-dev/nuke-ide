// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
//
// Redistribution and use in source and binary forms, with or without
// modification, are permitted provided that the following conditions are met:
//
// 1. Redistributions of source code must retain the above copyright notice,
//    this list of conditions and the following disclaimer.
//
// 2. Redistributions in binary form must reproduce the above copyright notice,
//    this list of conditions and the following disclaimer in the documentation
//    and/or other materials provided with the distribution.
//
// THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
// AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
// IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
// ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE
// LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
// CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
// SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
// INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
// CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
// ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
// POSSIBILITY OF SUCH DAMAGE.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

/**
 * Generic Insert Analysis and direct domain commands must review and insert the
 * same validated recipe cells for the same workspace file. These tests drive
 * the public NotebookAnalysisService boundary with the real FESTIM and OpenFOAM
 * recipe contributions plus real temporary CSV files.
 */

import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@theia/notebook/lib/browser/service/notebook-service', () => ({ NotebookService: class NotebookService {} }));
vi.mock('@theia/notebook/lib/browser/service/notebook-model-resolver-service', () => ({
    NotebookModelResolverService: class NotebookModelResolverService {}
}));
vi.mock('@theia/notebook/lib/browser/notebook-open-handler', () => ({ NotebookOpenHandler: class NotebookOpenHandler {} }));
vi.mock('@theia/notebook/lib/browser/notebook-editor-widget', () => ({
    NotebookEditorWidget: class NotebookEditorWidget {
        id = 'notebook:1';
        model: any;
        viewModel: any = {};
        ready?: Promise<any>;
    }
}));
vi.mock('@theia/workspace/lib/browser', () => ({ WorkspaceService: class WorkspaceService {} }));
vi.mock('@theia/workspace/lib/browser/workspace-trust-service', () => ({ WorkspaceTrustService: class WorkspaceTrustService {} }));
vi.mock('@theia/filesystem/lib/browser/file-service', () => ({ FileService: class FileService {} }));
vi.mock('@theia/filesystem/lib/browser/file-dialog', () => ({ FileDialogService: class FileDialogService {} }));
vi.mock('@theia/core/lib/browser', () => ({ ApplicationShell: class ApplicationShell {} }));
vi.mock('@theia/core/lib/common/message-service', () => ({ MessageService: class MessageService {} }));
vi.mock('@theia/core/lib/common/quick-pick-service', () => ({ QuickPickService: Symbol('QuickPickService') }));
vi.mock('nuke-core/lib/browser/services', () => ({ NukeCoreService: class NukeCoreService {} }));
vi.mock('../../extensions/nuke-notebook/src/browser/notebook-session-service', () => ({
    NotebookSessionService: class NotebookSessionService {}
}));

import { URI } from '@theia/core/lib/common/uri';
import { CellEditType, CellKind } from '@theia/notebook/lib/common';
import { NotebookEditorWidget } from '@theia/notebook/lib/browser/notebook-editor-widget';
import type { NukeAnalysisRecipe } from 'nuke-core/lib/common/nuke-analysis-recipe-protocol';
import { NUKE_NOTEBOOK_METADATA_NAMESPACE } from '../../extensions/nuke-notebook/src/common/notebook-file-contract';
import { NotebookAnalysisService } from '../../extensions/nuke-notebook/src/browser/analysis/notebook-analysis-service';
import { NotebookArtifactService } from '../../extensions/nuke-notebook/src/browser/results/notebook-artifact-service';
import type {
    NotebookAnalysisReviewChoice,
    NotebookAnalysisReviewModel
} from '../../extensions/nuke-notebook/src/browser/analysis/notebook-analysis-review-model';
import {
    FESTIM_OUTPUT_CSV_RECIPE_ID,
    FestimNotebookRecipeContribution
} from '../../extensions/festim-studio/src/browser/notebook/festim-notebook-recipes';
import {
    OPENFOAM_MONITOR_RECIPE_ID,
    OpenFOAMNotebookRecipeContribution
} from '../../extensions/openfoam-studio/src/browser/notebook/openfoam-notebook-recipes';

const tempDirs: string[] = [];

afterEach(() => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop();
        if (dir) {
            rmSync(dir, { recursive: true, force: true });
        }
    }
});

function statLike(filePath: string) {
    const stat = statSync(filePath);
    return {
        isFile: stat.isFile(),
        isDirectory: stat.isDirectory(),
        isSymbolicLink: false,
        size: stat.size,
        mtime: stat.mtimeMs,
        etag: `etag-${stat.size}-${stat.mtimeMs}`
    };
}

function fileServiceFor() {
    return {
        resolve: vi.fn(async (resource: URI, options?: { resolveMetadata?: boolean }) => {
            if (!options?.resolveMetadata) {
                return { ...statLike(resource.path.toString()), resource };
            }
            return { ...statLike(resource.path.toString()), resource };
        }),
        readFile: vi.fn(async (resource: URI) => ({
            value: { toString: () => readFileSync(resource.path.toString(), 'utf8') }
        }))
    };
}

function recipeFrom(contribution: { registerAnalysisRecipes(registry: any): void }, fileService: ReturnType<typeof fileServiceFor>) {
    (contribution as unknown as { fileService: unknown }).fileService = fileService;
    let recipe: NukeAnalysisRecipe | undefined;
    contribution.registerAnalysisRecipes({
        register(value: NukeAnalysisRecipe) {
            recipe = value;
        }
    } as never);
    if (!recipe) {
        throw new Error('recipe was not registered');
    }
    return recipe;
}

function makeModel(uri: string) {
    const cells = [
        {
            handle: 11,
            id: 'cell-a',
            source: 'x = 1',
            text: 'x = 1',
            language: 'python',
            cellKind: CellKind.Code,
            metadata: { id: 'cell-a' },
            outputs: [{ outputId: 'saved', outputs: [] }]
        },
        {
            handle: 27,
            id: 'cell-b',
            source: 'print(x)',
            text: 'print(x)',
            language: 'python',
            cellKind: CellKind.Code,
            metadata: { id: 'cell-b' },
            outputs: []
        }
    ];
    const editCalls: Array<{ edits: any[]; computeUndoRedo: boolean }> = [];
    const model: any = {
        uri: new URI(uri),
        cells,
        metadata: { kernelspec: { name: 'python3' }, custom: { keep: true } },
        readOnly: false,
        dirty: false,
        applyEdits: vi.fn((edits: any[], computeUndoRedo: boolean) => {
            editCalls.push({ edits, computeUndoRedo });
            for (const edit of edits) {
                if (edit.editType === CellEditType.Replace) {
                    const inserted = edit.cells.map((cell: any, index: number) => ({
                        handle: 900 + index,
                        id: `inserted-${index}`,
                        source: cell.source,
                        text: cell.source,
                        language: cell.language,
                        cellKind: cell.cellKind,
                        metadata: {},
                        outputs: cell.outputs ?? []
                    }));
                    model.cells.splice(edit.index, edit.count, ...inserted);
                } else if (edit.editType === CellEditType.DocumentMetadata) {
                    model.metadata = edit.metadata;
                }
            }
        }),
        getCellByHandle(handle: number) {
            return model.cells.find((cell: any) => cell.handle === handle);
        },
        editCalls
    };
    return model;
}

function createHarness(root: string, recipe: NukeAnalysisRecipe, selectedFile: string) {
    const workspace = URI.fromFilePath(root);
    const fileService = fileServiceFor();
    const model = makeModel(URI.fromFilePath(path.join(root, 'study.ipynb')).toString());
    const editor = new NotebookEditorWidget() as NotebookEditorWidget & { model: any; viewModel: any };
    editor.model = model;
    editor.viewModel = { selectedCell: model.cells[1] };
    const shell = {
        currentWidget: editor,
        mainWidget: undefined as unknown,
        getCurrentWidget(area: string) {
            return area === 'main' ? editor : undefined;
        }
    };
    const workspaceService = {
        workspace: { resource: workspace },
        tryGetRoots: () => [{ resource: workspace }],
        getRootName: () => 'workspace'
    };
    const commandRegistry = { getCommand: () => undefined };
    const artifactService = new NotebookArtifactService(fileService as any, workspaceService as any, commandRegistry as any, {
        allowedCommands: [],
        now: () => 1_700_000_000_000
    });
    const files = new Map<string, any>([[root, { isFile: false, isDirectory: true, isSymbolicLink: false, size: 0 }]]);
    const originalResolve = fileService.resolve.getMockImplementation()!;
    fileService.resolve.mockImplementation(async (resource: URI, options?: { resolveMetadata?: boolean }) => {
        const result = await originalResolve(resource, options);
        files.set(resource.path.toString(), result);
        return result;
    });
    const messageService = {
        info: vi.fn(async () => undefined as string | undefined),
        warn: vi.fn(async () => undefined),
        error: vi.fn(async () => undefined)
    };
    const reviewDialog = {
        showReview: vi.fn(async (_model: NotebookAnalysisReviewModel) => 'cancel' as NotebookAnalysisReviewChoice),
        cancelActive: vi.fn(),
        dispose: vi.fn()
    };
    const registry = {
        list: () => [recipe],
        find: (id: string) => (recipe.id === id ? recipe : undefined),
        findByArtifact: () => [recipe],
        register: vi.fn(),
        onDidChange: () => ({ dispose: () => undefined })
    };
    const service = new NotebookAnalysisService();
    Object.assign(service as unknown as Record<string, unknown>, {
        registry,
        notebookService: { getNotebookEditorModel: vi.fn(() => model) },
        notebookCreationService: { createUntitledNotebook: vi.fn() },
        workspaceService,
        quickPickService: {
            show: vi.fn(async () => ({ label: recipe.label, value: recipe.id }))
        },
        messageService,
        nukeCore: {
            listPythonTargets: vi.fn(async () => ({
                targets: [{ id: 'conda:nuke', displayName: 'nuke', revision: 'r1' }],
                selectedTargetId: 'conda:nuke'
            }))
        },
        sessionService: { getSessionState: vi.fn(() => undefined) },
        artifactService,
        shell,
        fileDialogService: {
            showOpenDialog: vi.fn(async () => URI.fromFilePath(path.join(root, selectedFile))),
            showSaveDialog: vi.fn()
        },
        reviewDialog,
        now: () => 1_700_000_000_000
    });
    return { service, recipe, model, reviewDialog, fileService, files, messageService, root, selectedFile };
}

function fixtureRoot(files: Record<string, string>): string {
    const root = mkdtempSync(path.join(tmpdir(), 'nuke-analysis-route-'));
    tempDirs.push(root);
    for (const [name, content] of Object.entries(files)) {
        writeFileSync(path.join(root, name), content, 'utf8');
    }
    return root;
}

const FESTIM_CSV = 'time_s,flux\n0,1.25\n1,2.75\n2,4.25\n';
const OPENFOAM_CSV = 'time,residual,Courant\n0,0.1,0.5\n1,0.01,0.25\n2,0.001,0.125\n';

async function runRoute(
    route: 'generic' | 'direct',
    contribution: new () => FestimNotebookRecipeContribution | OpenFOAMNotebookRecipeContribution,
    recipeId: string,
    root: string,
    file: string,
    choice: NotebookAnalysisReviewChoice
) {
    const harness = createHarness(root, recipeFrom(new contribution(), fileServiceFor()), file);
    // Rebind recipe with the harness's file service so resolver/preview/revalidate share one FS view.
    const reboundRecipe = recipeFrom(new contribution(), harness.fileService);
    (harness.service as unknown as Record<string, unknown>).registry = {
        list: () => [reboundRecipe],
        find: (id: string) => (reboundRecipe.id === id ? reboundRecipe : undefined),
        findByArtifact: () => [reboundRecipe],
        register: vi.fn(),
        onDidChange: () => ({ dispose: () => undefined })
    };
    harness.reviewDialog.showReview.mockImplementation(async () => choice);
    const outcome =
        route === 'generic'
            ? await harness.service.insertAnalysis()
            : await harness.service.insertAnalysis({
                  recipeId,
                  artifact: await reboundRecipe.resolveArtifact!({
                      uri: URI.fromFilePath(path.join(root, file)).toString(),
                      displayName: file
                  })
              });
    return { harness, outcome, recipe: reboundRecipe };
}

describe('analysis generic and direct route parity', () => {
    it.each([
        {
            label: 'FESTIM CSV',
            id: FESTIM_OUTPUT_CSV_RECIPE_ID,
            contribution: FestimNotebookRecipeContribution,
            file: 'flux.csv',
            content: FESTIM_CSV,
            dependency: 'matplotlib'
        },
        {
            label: 'OpenFOAM monitored series',
            id: OPENFOAM_MONITOR_RECIPE_ID,
            contribution: OpenFOAMNotebookRecipeContribution,
            file: 'monitor.csv',
            content: OPENFOAM_CSV,
            dependency: 'matplotlib'
        }
    ])('reviews the same validated artifact, cells, target and destination for $label', async (fixture) => {
        const root = fixtureRoot({ [fixture.file]: fixture.content });
        const generic = await runRoute('generic', fixture.contribution, fixture.id, root, fixture.file, 'cancel');
        const direct = await runRoute('direct', fixture.contribution, fixture.id, root, fixture.file, 'cancel');
        expect(generic.outcome.status).toBe('cancelled');
        expect(direct.outcome.status).toBe('cancelled');
        expect(generic.harness.reviewDialog.showReview).toHaveBeenCalledTimes(1);
        expect(direct.harness.reviewDialog.showReview).toHaveBeenCalledTimes(1);
        const genericModel = (generic.harness.reviewDialog.showReview.mock.calls as any[])[0][0] as NotebookAnalysisReviewModel;
        const directModel = (direct.harness.reviewDialog.showReview.mock.calls as any[])[0][0] as NotebookAnalysisReviewModel;
        for (const key of [
            'title',
            'previewTitle',
            'origin',
            'recipeId',
            'recipeVersion',
            'relativeArtifactPath',
            'rootLabel',
            'notebookLabel',
            'insertionLabel',
            'destinationLabel',
            'interpreterLabel',
            'interpreter',
            'dependencies',
            'warnings',
            'cellCount',
            'canInsert',
            'canNew',
            'insertLabel',
            'newLabel',
            'cancelLabel'
        ] as const) {
            expect(genericModel[key], `generic/direct mismatch for ${key}`).toEqual(directModel[key]);
        }
        expect(genericModel.cells.map((cell) => cell.source)).toEqual(directModel.cells.map((cell) => cell.source));
        expect(genericModel.cells.map((cell) => cell.kind)).toEqual(directModel.cells.map((cell) => cell.kind));
        expect(genericModel.relativeArtifactPath).toBe(fixture.file);
        expect(genericModel.dependencies).toEqual([fixture.dependency]);
        expect(genericModel.insertionLabel).toBe('Insert below the selected cell (2)');
        expect(genericModel.destinationLabel).toBe('Insert into study.ipynb below cell 2');
        expect(genericModel.cells[0].source).toContain(fixture.file);
        expect(JSON.stringify(genericModel)).not.toContain(root);
        expect(fsRead(root, fixture.file)).toBe(fixture.content);
    });

    it.each([
        {
            label: 'FESTIM CSV',
            id: FESTIM_OUTPUT_CSV_RECIPE_ID,
            contribution: FestimNotebookRecipeContribution,
            file: 'flux.csv',
            content: FESTIM_CSV
        },
        {
            label: 'OpenFOAM monitored series',
            id: OPENFOAM_MONITOR_RECIPE_ID,
            contribution: OpenFOAMNotebookRecipeContribution,
            file: 'monitor.csv',
            content: OPENFOAM_CSV
        }
    ])('inserts one undoable output-free group with portable provenance for $label on both routes', async (fixture) => {
        const root = fixtureRoot({ [fixture.file]: fixture.content });
        const generic = await runRoute('generic', fixture.contribution, fixture.id, root, fixture.file, 'insert');
        const direct = await runRoute('direct', fixture.contribution, fixture.id, root, fixture.file, 'insert');
        for (const result of [generic, direct]) {
            expect(result.outcome.status).toBe('inserted');
            const calls = result.harness.model.editCalls;
            expect(calls).toHaveLength(1);
            expect(calls[0].computeUndoRedo).toBe(true);
            const edits = calls[0].edits;
            expect(edits).toHaveLength(2);
            expect(edits[0]).toMatchObject({ editType: CellEditType.Replace, index: 2, count: 0 });
            expect(edits[0].cells.length).toBe(4);
            expect(edits[0].cells.every((cell: any) => Array.isArray(cell.outputs) && cell.outputs.length === 0)).toBe(true);
            expect(edits[1].editType).toBe(CellEditType.DocumentMetadata);
            const provenance = edits[1].metadata[NUKE_NOTEBOOK_METADATA_NAMESPACE].provenance;
            expect(provenance).toMatchObject({
                schemaVersion: 1,
                recipeId: fixture.id,
                artifactPath: fixture.file
            });
            expect(JSON.stringify(edits[1].metadata)).not.toContain(root);
            expect(result.harness.model.dirty).toBe(true);
            expect(result.outcome.status === 'inserted' && result.outcome.cellsInserted).toBe(4);
            expect(fsRead(root, fixture.file)).toBe(fixture.content);
        }
        const genericCells = generic.harness.model.editCalls[0].edits[0].cells.map((cell: any) => cell.source);
        const directCells = direct.harness.model.editCalls[0].edits[0].cells.map((cell: any) => cell.source);
        expect(genericCells).toEqual(directCells);
    });
});

function fsRead(root: string, file: string): string {
    return readFileSync(path.join(root, file), 'utf8');
}
