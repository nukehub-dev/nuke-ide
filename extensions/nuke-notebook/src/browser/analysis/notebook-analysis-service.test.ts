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

import { describe, expect, it, vi } from 'vitest';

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
vi.mock('../notebook-session-service', () => ({ NotebookSessionService: class NotebookSessionService {} }));

import { URI } from '@theia/core/lib/common/uri';
import { CellEditType, CellKind } from '@theia/notebook/lib/common';
import { NotebookEditorWidget } from '@theia/notebook/lib/browser/notebook-editor-widget';
import { NOTEBOOK_COMMANDS } from '../../common/notebook-commands';
import { NOTEBOOK_LIMITS } from '../../common/nuke-notebook-protocol';
import { NUKE_NOTEBOOK_METADATA_NAMESPACE } from '../../common/notebook-file-contract';
import { NotebookArtifactService } from '../results/notebook-artifact-service';
import { ANALYSIS_CONFIRM_ACTIONS } from './notebook-analysis-service';
import {
    ANALYSIS_LIMITS,
    NotebookAnalysisService,
    buildAnalysisDocumentMetadata,
    buildAnalysisInsertionEdits,
    buildAnalysisProvenance,
    checkAnalysisSessionFresh,
    createAnalysisAnchor,
    formatAnalysisPreviewMessage,
    parseInsertAnalysisArgs,
    previewAnalysis,
    stripOptionalProvenance,
    validateAnalysisPreview
} from './notebook-analysis-service';
import type { ValidatedAnalysisPreview } from './notebook-analysis-service';
import { NotebookDocumentIdentityTracker } from '../notebook-document-identity';
import { NotebookAnalysisCommandContribution } from './notebook-analysis-commands';
import type { NotebookAnalysisReviewChoice, NotebookAnalysisReviewDialog } from './notebook-analysis-review-model';

function makePreview(overrides: Partial<ValidatedAnalysisPreview> = {}): ValidatedAnalysisPreview {
    return {
        recipeId: 'openmc.summary',
        recipeVersion: '1.0.0',
        title: 'Statepoint summary',
        origin: 'Completed OpenMC run · statepoint.100.h5',
        artifact: { uri: 'file:///workspace/run/statepoint.h5', kind: 'openmc.statepoint', displayName: 'statepoint.h5' },
        dependencies: ['openmc'],
        cells: [
            { kind: 'markdown', source: '## Statepoint' },
            { kind: 'code', source: 'import openmc\nsp = openmc.StatePoint("statepoint.100.h5")' }
        ],
        warnings: ['Review tally names before running.'],
        openArtifactCommandId: 'nuke.viz.openVerified',
        ...overrides
    };
}

function makeRecipe(overrides: Record<string, unknown> = {}) {
    const recipe: any = {
        id: 'openmc.summary',
        version: '1.0.0',
        label: 'OpenMC Summary',
        ownerExtension: 'openmc-studio',
        canHandle: vi.fn((artifact: any) => artifact.kind === 'openmc.statepoint'),
        resolveArtifact: vi.fn(async (selection: any) => ({
            uri: selection.uri,
            kind: 'openmc.statepoint',
            displayName: selection.displayName
        })),
        preview: vi.fn(async (request: any) => ({
            recipeId: 'openmc.summary',
            recipeVersion: '1.0.0',
            title: 'Statepoint summary',
            origin: 'Completed OpenMC run · statepoint.100.h5',
            artifact: request.artifact,
            dependencies: ['openmc'],
            cells: [
                { kind: 'markdown', source: '## Statepoint' },
                { kind: 'code', source: 'import openmc\nsp = openmc.StatePoint("statepoint.100.h5")' }
            ],
            warnings: ['Review tally names before running.'],
            provenance: { run: 42, token: 'secret-value', nested: { temp: '/home/alice/run' } },
            openArtifactCommandId: 'nuke.viz.openVerified'
        })),
        ...overrides
    };
    return recipe;
}

function makeModel(uri = 'file:///workspace/demo.ipynb', cells?: any[]) {
    const modelCells = cells ?? [
        {
            handle: 5,
            id: 'cell-5',
            source: 'x = 1',
            text: 'x = 1',
            language: 'python',
            cellKind: CellKind.Code,
            metadata: { id: 'cell-5' },
            outputs: [{ outputId: 'preserved', outputs: [{ mime: 'text/plain', data: 'saved output' }] }]
        },
        {
            handle: 7,
            id: 'cell-7',
            source: 'print(x)',
            text: 'print(x)',
            language: 'python',
            cellKind: CellKind.Code,
            metadata: { id: 'cell-7' },
            outputs: []
        },
        {
            handle: 9,
            id: 'cell-9',
            source: 'plot()',
            text: 'plot()',
            language: 'python',
            cellKind: CellKind.Code,
            metadata: { id: 'cell-9' },
            outputs: []
        }
    ];
    const calls: Array<{ edits: any[]; computeUndoRedo: boolean }> = [];
    const model: any = {
        uri: new URI(uri),
        cells: modelCells,
        metadata: {
            kernelspec: { name: 'python3', display_name: 'Python 3', language: 'python' },
            custom: { keep: true },
            [NUKE_NOTEBOOK_METADATA_NAMESPACE]: { version: 1, existing: 'keep' }
        },
        readOnly: false,
        dirty: false,
        applyEdits: vi.fn((edits: any[], computeUndoRedo: boolean) => {
            calls.push({ edits, computeUndoRedo });
            for (const edit of edits) {
                if (edit.editType === CellEditType.Replace) {
                    const inserted = edit.cells.map((cell: any, index: number) => ({
                        handle: 1000 + calls.length * 10 + index,
                        id: `inserted-${index}`,
                        source: cell.source,
                        text: cell.source,
                        language: cell.language,
                        cellKind: cell.cellKind,
                        metadata: cell.metadata ?? {},
                        outputs: cell.outputs ?? []
                    }));
                    model.cells.splice(edit.index, edit.count, ...inserted);
                    edit.cells = inserted.map((cell: any) => ({ ...cell }));
                } else if (edit.editType === CellEditType.DocumentMetadata) {
                    model.metadata = edit.metadata;
                }
            }
        }),
        getCellByHandle(handle: number) {
            return model.cells.find((cell: any) => cell.handle === handle);
        },
        editCalls: calls
    };
    return model;
}

function createHarness(options: { recipe?: any; recipes?: any[]; model?: any; selectedHandle?: number } = {}) {
    const recipe = options.recipe ?? makeRecipe();
    const recipes = options.recipes ?? [recipe];
    const registry = {
        list: () => recipes,
        find: (id: string) => recipes.find((entry) => entry.id === id),
        findByArtifact: (artifact: any) => recipes.filter((entry) => entry.canHandle(artifact)),
        register: vi.fn(),
        onDidChange: () => ({ dispose: () => undefined })
    };
    const model = options.model ?? makeModel();
    const editor = new NotebookEditorWidget() as NotebookEditorWidget & { model: any; viewModel: any };
    editor.model = model;
    editor.viewModel = {
        selectedCell: model.cells.find((cell: any) => cell.handle === (options.selectedHandle ?? 7))
    };
    const shell = {
        currentWidget: editor as unknown,
        mainWidget: undefined as unknown,
        getCurrentWidget: function (area: string): unknown {
            if (area !== 'main') {
                return undefined;
            }
            return this.mainWidget !== undefined ? this.mainWidget : this.currentWidget;
        }
    };
    const files = new Map<string, any>([
        ['/workspace', { isFile: false, isDirectory: true, isSymbolicLink: false, size: 0, mtime: 1_700_000_000_000, etag: 'd' }],
        ['/workspace/run', { isFile: false, isDirectory: true, isSymbolicLink: false, size: 0, mtime: 1_700_000_000_000, etag: 'd' }],
        [
            '/workspace/run/statepoint.h5',
            {
                isFile: true,
                isDirectory: false,
                isSymbolicLink: false,
                size: 120,
                mtime: 1_700_000_000_000,
                etag: 'fp-1'
            }
        ]
    ]);
    const commandCalls: Array<{ id: string; args: unknown[] }> = [];
    const commandHandlers = new Map<string, (...args: unknown[]) => unknown>();
    commandHandlers.set('nuke.viz.openVerified', (...args) => {
        commandCalls.push({ id: 'nuke.viz.openVerified', args });
        return { opened: true };
    });
    const commandRegistry = {
        getCommand: (id: string) => (commandHandlers.has(id) ? { id } : undefined),
        executeCommand: vi.fn(async (id: string, ...args: unknown[]) => {
            const handler = commandHandlers.get(id);
            if (!handler) {
                throw new Error('missing command');
            }
            return handler(...args);
        })
    };
    const fileService = {
        resolve: vi.fn(async (resource: URI) => {
            const stat = files.get(resource.path.toString());
            if (!stat) {
                throw new Error('missing');
            }
            return { ...stat, resource };
        }),
        writeFile: vi.fn(async () => undefined),
        exists: vi.fn(async () => false)
    };
    const workspaceService = {
        workspace: { resource: new URI('file:///workspace') },
        tryGetRoots: () => [{ resource: new URI('file:///workspace') }]
    };
    let now = 1_700_000_000_000;
    const artifactService = new NotebookArtifactService(fileService as any, workspaceService as any, commandRegistry as any, {
        allowedCommands: [],
        now: () => now,
        authorizationTtlMs: 60_000
    });
    const notebookService = {
        getNotebookEditorModel: vi.fn(() => model)
    };
    const newModel = makeModel('untitled:/Untitled-notebook-1.ipynb?jupyter-notebook', []);
    const createdWidget = {
        id: 'notebook:created',
        model: newModel,
        ready: Promise.resolve(newModel)
    };
    const notebookCreationService = {
        createUntitledNotebook: vi.fn(
            async (options?: { includeInitialCell?: boolean; prepare?: (model: any) => void | Promise<void> }) => {
                if (options?.prepare) {
                    await options.prepare(newModel);
                }
                newModel.dirty = true;
                return { model: newModel, widget: createdWidget };
            }
        )
    };
    const messageService = {
        info: vi.fn(async () => undefined as string | undefined),
        warn: vi.fn(async () => undefined),
        error: vi.fn(async () => undefined)
    };
    const reviewDialog: NotebookAnalysisReviewDialog & { showReview: ReturnType<typeof vi.fn> } = {
        showReview: vi.fn(async () => 'cancel' as NotebookAnalysisReviewChoice),
        cancelActive: vi.fn(),
        dispose: vi.fn()
    };
    const quickPickService = {
        show: vi.fn()
    };
    const fileDialogService = {
        showOpenDialog: vi.fn(async () => undefined as URI | undefined),
        showSaveDialog: vi.fn(async () => new URI('file:///workspace/created.ipynb') as URI | undefined)
    };
    const commandService = { executeCommand: vi.fn(async () => undefined) };
    const commands = { getCommand: vi.fn(() => undefined) };
    const nukeCore = {
        listPythonTargets: vi.fn(async () => ({
            targets: [{ id: 'conda:nuke', displayName: 'nuke', revision: 'r1' }],
            selectedTargetId: 'conda:nuke'
        }))
    };
    const sessionService = {
        getSessionState: vi.fn((): Record<string, unknown> | undefined => undefined)
    };
    const service = new NotebookAnalysisService();
    const internals = service as unknown as Record<string, unknown>;
    internals.registry = registry;
    internals.notebookService = notebookService;
    internals.notebookCreationService = notebookCreationService;
    internals.workspaceService = workspaceService;
    internals.fileService = fileService;
    internals.commandService = commandService;
    internals.commands = commands;
    internals.quickPickService = quickPickService;
    internals.messageService = messageService;
    internals.nukeCore = nukeCore;
    internals.sessionService = sessionService;
    internals.artifactService = artifactService;
    internals.shell = shell;
    internals.fileDialogService = fileDialogService;
    internals.reviewDialog = reviewDialog;
    internals.now = () => now;
    return {
        service,
        recipe,
        recipes,
        registry,
        model,
        newModel,
        editor,
        shell,
        files,
        fileService,
        workspaceService,
        artifactService,
        notebookService,
        notebookCreationService,
        createdWidget,
        messageService,
        reviewDialog,
        quickPickService,
        fileDialogService,
        commandService,
        commands,
        commandRegistry,
        commandCalls,
        nukeCore,
        sessionService,
        advance: (ms: number) => {
            now += ms;
        }
    };
}

const EXPLICIT_ARGS = {
    recipeId: 'openmc.summary',
    artifact: { uri: '/workspace/run/statepoint.h5', kind: 'openmc.statepoint', displayName: 'statepoint.h5' },
    destination: 'insert' as const
};

describe('analysis preview validation and pure helpers', () => {
    it('validates recipe id/version, bounded cells, dependencies, warnings, provenance and command ids', () => {
        const recipe = makeRecipe();
        const artifact = EXPLICIT_ARGS.artifact;
        const valid = makePreview({ artifact: { ...artifact, uri: 'file:///workspace/run/statepoint.h5' } });
        const raw = {
            recipeId: valid.recipeId,
            recipeVersion: valid.recipeVersion,
            title: valid.title,
            origin: valid.origin,
            artifact: valid.artifact,
            dependencies: valid.dependencies,
            cells: valid.cells,
            warnings: valid.warnings,
            provenance: { run: 42, token: 'secret-value', nested: { temp: '/home/alice/run' } },
            openArtifactCommandId: valid.openArtifactCommandId
        };
        const accepted = validateAnalysisPreview(raw, {
            recipe,
            artifact,
            canonicalArtifactUri: 'file:///workspace/run/statepoint.h5'
        });
        expect(accepted.ok).toBe(true);
        if (!accepted.ok) {
            return;
        }
        expect(accepted.preview.cells).toEqual(valid.cells);
        expect(accepted.preview.artifact.uri).toBe('file:///workspace/run/statepoint.h5');
        expect(accepted.preview.provenance).toEqual({ run: 42, nested: {} });

        expect(validateAnalysisPreview({ ...raw, recipeId: 'other' }, { recipe, artifact }).ok).toBe(false);
        expect(validateAnalysisPreview({ ...raw, recipeVersion: '2.0.0' }, { recipe, artifact }).ok).toBe(false);
        expect(validateAnalysisPreview({ ...raw, title: '' }, { recipe, artifact }).ok).toBe(false);
        expect(validateAnalysisPreview({ ...raw, origin: '   ' }, { recipe, artifact }).ok).toBe(false);
        expect(validateAnalysisPreview({ ...raw, artifact: { ...valid.artifact, kind: 'cad.document' } }, { recipe, artifact }).ok).toBe(
            false
        );
        expect(
            validateAnalysisPreview(
                { ...raw, artifact: { ...valid.artifact, uri: 'file:///workspace/run/other.h5' } },
                { recipe, artifact, canonicalArtifactUri: 'file:///workspace/run/statepoint.h5' }
            ).ok
        ).toBe(false);
        expect(
            validateAnalysisPreview(
                { ...raw, cells: Array.from({ length: ANALYSIS_LIMITS.maxCells + 1 }, () => ({ kind: 'code', source: 'x=1' })) },
                { recipe, artifact }
            )
        ).toMatchObject({ ok: false, reason: expect.stringContaining('cell limit') });
        expect(
            validateAnalysisPreview(
                { ...raw, cells: [{ kind: 'code', source: 'x'.repeat(NOTEBOOK_LIMITS.maxSourceBytes + 1) }] },
                { recipe, artifact }
            )
        ).toMatchObject({ ok: false, reason: expect.stringContaining('size limit') });
        expect(
            validateAnalysisPreview({ ...raw, cells: [{ kind: 'code', source: 'x', outputs: [] }] }, { recipe, artifact })
        ).toMatchObject({
            ok: false,
            reason: expect.stringContaining('outputs')
        });
        expect(validateAnalysisPreview({ ...raw, cells: [{ kind: 'raw', source: 'x' }] }, { recipe, artifact }).ok).toBe(false);
        expect(
            validateAnalysisPreview(
                { ...raw, dependencies: Array.from({ length: ANALYSIS_LIMITS.maxDependencies + 1 }, () => 'numpy') },
                { recipe, artifact }
            ).ok
        ).toBe(false);
        expect(
            validateAnalysisPreview({ ...raw, dependencies: ['x'.repeat(ANALYSIS_LIMITS.maxDependencyLength + 1)] }, { recipe, artifact })
                .ok
        ).toBe(false);
        expect(
            validateAnalysisPreview({ ...raw, warnings: ['w'.repeat(ANALYSIS_LIMITS.maxWarningLength + 1)] }, { recipe, artifact }).ok
        ).toBe(false);
        expect(validateAnalysisPreview({ ...raw, provenance: [] }, { recipe, artifact }).ok).toBe(false);
        expect(validateAnalysisPreview({ ...raw, openArtifactCommandId: 'bad command!' }, { recipe, artifact }).ok).toBe(false);
    });

    it('catches recipe preview failures and validates preview analysis output', async () => {
        const recipe = makeRecipe();
        const artifact = {
            uri: 'file:///workspace/run/statepoint.h5',
            kind: 'openmc.statepoint',
            displayName: 'statepoint.h5'
        };
        const request = { artifact, workspaceRoot: '/workspace', notebookUri: 'file:///workspace/demo.ipynb', targetDisplayName: 'nuke' };
        const ok = await previewAnalysis(recipe, request, artifact.uri);
        expect(ok.ok).toBe(true);
        const throwing = makeRecipe({ preview: async () => Promise.reject(new Error('boom')) });
        expect(await previewAnalysis(throwing, request)).toMatchObject({
            ok: false,
            reason: expect.stringContaining('could not generate')
        });
        const bad = makeRecipe({ preview: async () => ({ recipeId: 'other' }) });
        expect(await previewAnalysis(bad, request)).toMatchObject({ ok: false });
    });

    it('converts preview cells to output-free CellData and builds one undoable insertion batch', () => {
        const preview = makePreview();
        const edits = buildAnalysisInsertionEdits({
            index: 2,
            preview,
            existingMetadata: {
                kernelspec: { name: 'python3' },
                custom: { keep: true },
                [NUKE_NOTEBOOK_METADATA_NAMESPACE]: { version: 1, existing: 'keep' }
            },
            provenance: {
                schemaVersion: 1,
                recipeId: 'openmc.summary',
                artifactPath: 'run/statepoint.h5',
                capturedAt: '2026-12-22T00:00:00.000Z',
                token: 'secret-value',
                weird: '/home/alice/run'
            }
        });
        expect(edits).toHaveLength(2);
        const replace = edits[0] as any;
        expect(replace).toMatchObject({ editType: CellEditType.Replace, index: 2, count: 0 });
        expect(replace.cells).toEqual([
            {
                source: '## Statepoint',
                language: 'markdown',
                cellKind: CellKind.Markup,
                outputs: [],
                metadata: {}
            },
            {
                source: 'import openmc\nsp = openmc.StatePoint("statepoint.100.h5")',
                language: 'python',
                cellKind: CellKind.Code,
                outputs: [],
                metadata: {}
            }
        ]);
        const metadataEdit = edits[1] as any;
        expect(metadataEdit.editType).toBe(CellEditType.DocumentMetadata);
        expect(metadataEdit.metadata.kernelspec).toEqual({ name: 'python3' });
        expect(metadataEdit.metadata.custom).toEqual({ keep: true });
        expect(metadataEdit.metadata[NUKE_NOTEBOOK_METADATA_NAMESPACE]).toMatchObject({
            version: 1,
            existing: 'keep',
            provenance: {
                schemaVersion: 1,
                recipeId: 'openmc.summary',
                artifactPath: 'run/statepoint.h5',
                capturedAt: '2026-12-22T00:00:00.000Z'
            }
        });
        expect(JSON.stringify(metadataEdit.metadata)).not.toContain('secret-value');
        expect(JSON.stringify(metadataEdit.metadata)).not.toContain('/home/alice');
        expect(metadataEdit.metadata.custom).not.toBe(undefined);

        const provenance = buildAnalysisProvenance({
            preview: makePreview({ provenance: { run: 1 } }),
            relativeArtifactPath: 'run/statepoint.h5',
            capturedAt: 1_700_000_000_000,
            targetDisplayName: 'nuke'
        });
        expect(provenance).toMatchObject({
            schemaVersion: 1,
            recipeId: 'openmc.summary',
            recipeVersion: '1.0.0',
            artifactPath: 'run/statepoint.h5',
            targetDisplayName: 'nuke'
        });
        const merged = buildAnalysisDocumentMetadata({ custom: { keep: true } }, provenance);
        expect(merged.custom).toEqual({ keep: true });
        expect((merged[NUKE_NOTEBOOK_METADATA_NAMESPACE] as any).provenance.recipeId).toBe('openmc.summary');
        const stripped = stripOptionalProvenance(merged);
        expect(stripped).toEqual({ custom: { keep: true }, [NUKE_NOTEBOOK_METADATA_NAMESPACE]: { version: 1 } });
        expect(stripped.custom).toEqual({ keep: true });
        expect(merged.custom).toEqual({ keep: true });
    });

    it('merges optional provenance inside the Theia ipynb metadata wrapper so serialization keeps it', () => {
        const wrapper = {
            cells: [],
            metadata: {
                kernelspec: { name: 'python3', language: 'python', display_name: 'Python 3 (ipykernel)' },
                language_info: { name: 'python' }
            },
            nbformat: 4,
            nbformat_minor: 5,
            indentAmount: ' '
        };
        const provenance = buildAnalysisProvenance({
            preview: makePreview({ provenance: { run: 1 } }),
            relativeArtifactPath: 'results/statepoint.6.h5',
            capturedAt: 1_700_000_000_000
        });
        const merged = buildAnalysisDocumentMetadata(wrapper, provenance);
        expect(merged).toMatchObject({ nbformat: 4, nbformat_minor: 5, cells: [], indentAmount: ' ' });
        expect(merged[NUKE_NOTEBOOK_METADATA_NAMESPACE]).toBeUndefined();
        expect((merged.metadata as Record<string, unknown>).kernelspec).toEqual(wrapper.metadata.kernelspec);
        expect((merged.metadata as Record<string, unknown>).language_info).toEqual(wrapper.metadata.language_info);
        expect((merged.metadata as Record<string, unknown>)[NUKE_NOTEBOOK_METADATA_NAMESPACE]).toMatchObject({
            version: 1,
            provenance: {
                schemaVersion: 1,
                recipeId: 'openmc.summary',
                artifactPath: 'results/statepoint.6.h5',
                capturedAt: '2023-11-14T22:13:20.000Z'
            }
        });
        // The caller's wrapper object stays untouched.
        expect((wrapper.metadata as Record<string, unknown>)[NUKE_NOTEBOOK_METADATA_NAMESPACE]).toBeUndefined();

        const stripped = stripOptionalProvenance(merged);
        expect(stripped).toMatchObject({ nbformat: 4, nbformat_minor: 5, cells: [], indentAmount: ' ' });
        expect((stripped.metadata as Record<string, unknown>)[NUKE_NOTEBOOK_METADATA_NAMESPACE]).toEqual({ version: 1 });
        expect((stripped.metadata as Record<string, unknown>).kernelspec).toEqual(wrapper.metadata.kernelspec);
        expect(stripped[NUKE_NOTEBOOK_METADATA_NAMESPACE]).toBeUndefined();
    });

    it('parses explicit insertion arguments and rejects malformed values', () => {
        expect(parseInsertAnalysisArgs(undefined)).toEqual({ ok: true });
        expect(parseInsertAnalysisArgs(EXPLICIT_ARGS)).toEqual({ ok: true, args: EXPLICIT_ARGS });
        expect(parseInsertAnalysisArgs({ recipeId: '', artifact: EXPLICIT_ARGS.artifact })).toMatchObject({ ok: false });
        expect(parseInsertAnalysisArgs({ recipeId: 'x', artifact: { uri: 'a' } })).toMatchObject({ ok: false });
        expect(parseInsertAnalysisArgs({ recipeId: 'x', artifact: EXPLICIT_ARGS.artifact, destination: 'other' })).toMatchObject({
            ok: false
        });
        expect(parseInsertAnalysisArgs([])).toMatchObject({ ok: false });
    });

    it('snapshots identity/anchors and detects stale fingerprints, revisions, anchors and models', () => {
        const model = makeModel();
        const tracker = new NotebookDocumentIdentityTracker();
        const anchor = createAnalysisAnchor(model, tracker, 'file:///workspace', 7);
        expect(anchor.insertIndex).toBe(2);
        expect(anchor.selectedHandle).toBe(7);
        expect(anchor.selectedCellId).toBe('cell-7');
        expect(anchor.selectedSourceVersion).toBe(1);
        const noSelection = createAnalysisAnchor(model, tracker, 'file:///workspace', undefined);
        expect(noSelection.insertIndex).toBe(model.cells.length);
        expect(noSelection.selectedHandle).toBeUndefined();

        const fingerprint = { size: 120, mtime: 1_700_000_000_000, etag: 'fp-1' };
        const session = { fingerprint, anchor, notebookUri: 'file:///workspace/demo.ipynb' };
        expect(
            checkAnalysisSessionFresh(session, {
                fingerprint: { ...fingerprint },
                anchor: createAnalysisAnchor(model, tracker, 'file:///workspace', 7),
                notebookUri: 'file:///workspace/demo.ipynb'
            }).fresh
        ).toBe(true);
        expect(checkAnalysisSessionFresh(session, { fingerprint: { ...fingerprint, size: 121 }, anchor }).reasons.join(' ')).toContain(
            'artifact changed'
        );
        model.cells[1].source = 'print(2)';
        const editedAnchor = createAnalysisAnchor(model, tracker, 'file:///workspace', 7);
        expect(editedAnchor.revision).toBeGreaterThan(anchor.revision);
        expect(editedAnchor.selectedSourceVersion).toBeGreaterThan(anchor.selectedSourceVersion!);
        const stale = checkAnalysisSessionFresh(session, { fingerprint, anchor: editedAnchor });
        expect(stale.fresh).toBe(false);
        expect(stale.reasons.join(' ')).toContain('notebook changed');
        expect(stale.reasons.join(' ')).toContain('insertion anchor changed');
        expect(checkAnalysisSessionFresh(session, { fingerprint, anchor: undefined }).reasons.join(' ')).toContain('closed');
        expect(
            checkAnalysisSessionFresh(session, {
                fingerprint,
                anchor: { ...anchor, documentKey: 'other::model', modelId: 'other' }
            }).reasons.join(' ')
        ).toContain('document model changed');

        const target = { id: 'conda:nuke', revision: 'r1', displayName: 'nuke' };
        const targetedSession = { ...session, target, targetConfirmed: true };
        expect(
            checkAnalysisSessionFresh(targetedSession, {
                fingerprint,
                anchor,
                notebookUri: 'file:///workspace/demo.ipynb',
                target: { ...target },
                targetConfirmed: true
            }).fresh
        ).toBe(true);
        expect(
            checkAnalysisSessionFresh(targetedSession, {
                fingerprint,
                anchor,
                target: { ...target, id: 'conda:other' },
                targetConfirmed: true
            }).reasons.join(' ')
        ).toContain('interpreter target changed');
        expect(
            checkAnalysisSessionFresh(targetedSession, {
                fingerprint,
                anchor,
                target: { ...target, revision: 'r2' },
                targetConfirmed: true
            }).reasons.join(' ')
        ).toContain('interpreter target changed');
        expect(
            checkAnalysisSessionFresh(targetedSession, {
                fingerprint,
                anchor,
                target,
                targetConfirmed: false
            }).reasons.join(' ')
        ).toContain('interpreter confirmation changed');
    });

    it('bounds the confirmation preview text and includes file, origin, target, interpreter, dependencies and cells', () => {
        const preview = makePreview();
        const text = formatAnalysisPreviewMessage({
            preview,
            relativeArtifactPath: 'run/statepoint.h5',
            canonicalArtifactUri: 'file:///workspace/run/statepoint.h5',
            targetNotebookLabel: 'file:///workspace/demo.ipynb',
            insertionLabel: 'Insert below the selected cell (2)',
            targetDisplayName: 'nuke · Python 3.13',
            canInsert: true
        });
        expect(text).toContain('File: run/statepoint.h5 (file:///workspace/run/statepoint.h5)');
        expect(text).toContain('Origin: Completed OpenMC run');
        expect(text).toContain('Interpreter: nuke · Python 3.13');
        expect(text).toContain('Expected dependencies: openmc');
        expect(text).toContain('Insert below the selected cell (2)');
        expect(text).toContain('## Statepoint');
        expect(text).toContain('Nothing has been inserted, executed, installed or launched yet.');
        const huge = formatAnalysisPreviewMessage({
            ...{
                preview: { ...preview, cells: [{ kind: 'code', source: 'x'.repeat(ANALYSIS_LIMITS.maxPreviewChars * 2) }] },
                relativeArtifactPath: 'run/statepoint.h5',
                canonicalArtifactUri: 'file:///workspace/run/statepoint.h5',
                targetNotebookLabel: 'demo.ipynb',
                insertionLabel: 'Insert below the selected cell'
            }
        } as any);
        expect(huge.length).toBeLessThanOrEqual(ANALYSIS_LIMITS.maxPreviewChars);
        expect(huge.endsWith('...')).toBe(true);
    });
});

describe('NotebookAnalysisService insertion flow', () => {
    it('previews, requires confirmation, inserts one undoable edit batch, marks dirty and never runs code', async () => {
        const harness = createHarness();
        harness.reviewDialog.showReview.mockResolvedValueOnce('insert');
        const outcome = await harness.service.insertAnalysis({
            recipeId: EXPLICIT_ARGS.recipeId,
            artifact: EXPLICIT_ARGS.artifact
        });
        expect(outcome.status).toBe('inserted');
        if (outcome.status !== 'inserted') {
            return;
        }
        expect(outcome.cellsInserted).toBe(2);
        expect(outcome.notebookUri).toBe('file:///workspace/demo.ipynb');
        expect(harness.model.editCalls).toHaveLength(1);
        expect(harness.model.editCalls[0].computeUndoRedo).toBe(true);
        const edits = harness.model.editCalls[0].edits;
        expect(edits[0]).toMatchObject({ editType: CellEditType.Replace, index: 2, count: 0 });
        expect(edits[0].cells.every((cell: any) => Array.isArray(cell.outputs) && cell.outputs.length === 0)).toBe(true);
        expect(edits[1].editType).toBe(CellEditType.DocumentMetadata);
        expect(edits[1].metadata[NUKE_NOTEBOOK_METADATA_NAMESPACE].provenance).toMatchObject({
            schemaVersion: 1,
            recipeId: 'openmc.summary',
            recipeVersion: '1.0.0',
            artifactPath: 'run/statepoint.h5',
            targetDisplayName: 'nuke'
        });
        expect(JSON.stringify(edits[1].metadata)).not.toContain('/home/alice');
        // Existing saved output from the first cell is preserved.
        expect(harness.model.cells[0].outputs[0].outputId).toBe('preserved');
        expect(harness.model.dirty).toBe(true);
        expect(harness.recipe.preview).toHaveBeenCalledTimes(1);
        const previewRequest = (harness.recipe.preview.mock.calls as unknown as any[])[0][0];
        expect(previewRequest.artifact.uri).toBe('file:///workspace/run/statepoint.h5');
        expect(previewRequest.workspaceRoot).toBe('/workspace');
        expect(previewRequest.notebookUri).toBe('file:///workspace/demo.ipynb');
        expect(previewRequest.targetDisplayName).toBe('nuke');
        // The review dialog receives an immutable presentation model with all
        // required facts, relative artifact path, and no absolute machine path.
        expect(harness.reviewDialog.showReview).toHaveBeenCalledTimes(1);
        const reviewModel = (harness.reviewDialog.showReview.mock.calls as unknown as any[])[0][0];
        expect(reviewModel).toMatchObject({
            title: 'Review analysis',
            previewTitle: 'Statepoint summary',
            origin: 'Completed OpenMC run · statepoint.100.h5',
            recipeId: 'openmc.summary',
            recipeVersion: '1.0.0',
            relativeArtifactPath: 'run/statepoint.h5',
            rootLabel: 'workspace',
            notebookLabel: 'demo.ipynb',
            insertionLabel: 'Insert below the selected cell (2)',
            destinationLabel: 'Insert into demo.ipynb below cell 2',
            interpreterLabel: 'Suggested environment',
            interpreter: 'nuke',
            cellCount: 2,
            canInsert: true,
            canNew: true,
            insertLabel: ANALYSIS_CONFIRM_ACTIONS.INSERT,
            newLabel: ANALYSIS_CONFIRM_ACTIONS.NEW,
            cancelLabel: ANALYSIS_CONFIRM_ACTIONS.CANCEL
        });
        expect(reviewModel.dependencies).toEqual(['openmc']);
        expect(reviewModel.warnings).toEqual(['Review tally names before running.']);
        expect(reviewModel.cells.map((cell: any) => cell.label)).toEqual(['Cell 1', 'Cell 2']);
        expect(JSON.stringify(reviewModel)).not.toContain('/workspace');
        // Explicit confirmation was requested through the review dialog; the
        // ordinary notification only offers the post-insert Open action.
        const infoCalls = (harness.messageService.info.mock.calls as unknown as any[])[0];
        expect(infoCalls[0]).toContain('Inserted 2 analysis cells into demo.ipynb.');
        expect(infoCalls.slice(1)).toEqual([ANALYSIS_CONFIRM_ACTIONS.OPEN_ARTIFACT]);
        // Artifact authorization is registered on confirmation; no command runs without the user opening it.
        expect(harness.commandCalls).toHaveLength(0);
        expect(harness.commandService.executeCommand).not.toHaveBeenCalled();
        expect(outcome.artifactAuthorization).toMatchObject({
            commandId: 'nuke.viz.openVerified',
            uri: 'file:///workspace/run/statepoint.h5'
        });
        const summaries = harness.artifactService.getAuthorizationSummaries();
        expect(summaries).toHaveLength(1);
        expect(summaries[0].uri).toBe('file:///workspace/run/statepoint.h5');
    });

    it('labels the environment as suggested until the notebook target is confirmed', async () => {
        const unconfirmed = createHarness();
        unconfirmed.sessionService.getSessionState.mockReturnValue({
            targetConfirmed: false,
            target: { id: 'pending', displayName: 'pending-env', revision: 'r1' }
        });
        unconfirmed.reviewDialog.showReview.mockResolvedValueOnce('cancel');
        await unconfirmed.service.insertAnalysis(EXPLICIT_ARGS);
        let reviewModel = (unconfirmed.reviewDialog.showReview.mock.calls as unknown as any[])[0][0];
        expect(reviewModel.interpreterLabel).toBe('Suggested environment');
        expect(reviewModel.interpreter).toBe('nuke');

        const confirmed = createHarness();
        confirmed.sessionService.getSessionState.mockReturnValue({
            targetConfirmed: true,
            target: { id: 'nb', displayName: 'Notebook env', revision: 'r1' }
        });
        confirmed.reviewDialog.showReview.mockResolvedValueOnce('cancel');
        await confirmed.service.insertAnalysis(EXPLICIT_ARGS);
        reviewModel = (confirmed.reviewDialog.showReview.mock.calls as unknown as any[])[0][0];
        expect(reviewModel.interpreterLabel).toBe('Notebook interpreter');
        expect(reviewModel.interpreter).toBe('Notebook env');
        expect((confirmed.recipe.preview.mock.calls as unknown as any[])[0][0].targetDisplayName).toBe('Notebook env');

        const newDestination = createHarness();
        newDestination.sessionService.getSessionState.mockReturnValue({
            targetConfirmed: true,
            target: { id: 'nb', displayName: 'Notebook env', revision: 'r1' }
        });
        newDestination.reviewDialog.showReview.mockResolvedValueOnce('cancel');
        await newDestination.service.insertAnalysis({ ...EXPLICIT_ARGS, destination: 'new' });
        reviewModel = (newDestination.reviewDialog.showReview.mock.calls as unknown as any[])[0][0];
        expect(reviewModel.interpreterLabel).toBe('Suggested environment');
        expect(reviewModel.interpreter).toBe('nuke');
        expect((newDestination.recipe.preview.mock.calls as unknown as any[])[0][0].targetDisplayName).toBe('nuke');
    });

    it('resolves the suggested environment separately when switching from an existing notebook to a new one', async () => {
        const harness = createHarness();
        harness.sessionService.getSessionState.mockReturnValue({
            targetConfirmed: true,
            target: { id: 'nb', displayName: 'Notebook env', revision: 'r1' }
        });
        harness.reviewDialog.showReview.mockResolvedValueOnce('new').mockResolvedValueOnce('cancel');
        const outcome = await harness.service.insertAnalysis({
            recipeId: EXPLICIT_ARGS.recipeId,
            artifact: EXPLICIT_ARGS.artifact
        });
        expect(outcome.status).toBe('cancelled');
        expect(harness.reviewDialog.showReview).toHaveBeenCalledTimes(2);
        const reviewModels = (harness.reviewDialog.showReview.mock.calls as unknown as any[]).map((call) => call[0]);
        expect(reviewModels[0]).toMatchObject({
            notebookLabel: 'demo.ipynb',
            interpreterLabel: 'Notebook interpreter',
            interpreter: 'Notebook env'
        });
        expect(reviewModels[1]).toMatchObject({
            notebookLabel: 'New Jupyter Notebook',
            interpreterLabel: 'Suggested environment',
            interpreter: 'nuke'
        });
        const previewRequests = (harness.recipe.preview.mock.calls as unknown as any[]).map((call) => call[0]);
        expect(previewRequests[0]).toMatchObject({
            notebookUri: 'file:///workspace/demo.ipynb',
            targetDisplayName: 'Notebook env'
        });
        expect(previewRequests[1].notebookUri).toBeUndefined();
        expect(previewRequests[1].targetDisplayName).toBe('nuke');
    });

    it('refuses stale confirmation when the interpreter target identity, revision or confirmation state changes', async () => {
        const cases: Array<[string, (state: any) => void, string]> = [
            [
                'identity',
                (state) => {
                    state.target = { ...state.target, id: 'nb-other' };
                },
                'interpreter target changed'
            ],
            [
                'revision',
                (state) => {
                    state.target = { ...state.target, revision: 'r2' };
                },
                'interpreter target changed'
            ],
            [
                'display name',
                (state) => {
                    state.target = { ...state.target, displayName: 'Other notebook env' };
                },
                'interpreter target changed'
            ],
            [
                'confirmation',
                (state) => {
                    state.targetConfirmed = false;
                },
                'interpreter confirmation changed'
            ]
        ];
        for (const [label, mutate, expectedMessage] of cases) {
            const harness = createHarness();
            let state: any = {
                targetConfirmed: true,
                target: { id: 'nb', displayName: 'Notebook env', revision: 'r1' }
            };
            harness.sessionService.getSessionState.mockImplementation(() => state);
            harness.reviewDialog.showReview.mockImplementationOnce(async () => {
                mutate(state);
                return 'insert';
            });
            const outcome = await harness.service.insertAnalysis(EXPLICIT_ARGS);
            expect(outcome.status, label).toBe('stale');
            expect(outcome.message, label).toContain(expectedMessage);
            expect(harness.messageService.warn).toHaveBeenCalledWith(expect.stringContaining(expectedMessage));
            expect(harness.model.editCalls).toHaveLength(0);
            expect(harness.model.dirty).toBe(false);
            expect(harness.artifactService.getAuthorizationSummaries()).toHaveLength(0);
        }
    });

    it('refuses a stale suggested interpreter revision before creating a new notebook', async () => {
        const harness = createHarness();
        let revision = 'r1';
        harness.nukeCore.listPythonTargets.mockImplementation(async () => ({
            targets: [{ id: 'conda:nuke', kind: 'conda', displayName: 'nuke', revision }],
            selectedTargetId: 'conda:nuke'
        }));
        harness.reviewDialog.showReview.mockImplementationOnce(async () => {
            revision = 'r2';
            return 'new';
        });
        const outcome = await harness.service.insertAnalysis({ ...EXPLICIT_ARGS, destination: 'new' });
        expect(outcome.status).toBe('stale');
        expect(outcome.message).toContain('interpreter target changed');
        expect(harness.notebookCreationService.createUntitledNotebook).not.toHaveBeenCalled();
        expect(harness.newModel.editCalls).toHaveLength(0);
        expect(harness.artifactService.getAuthorizationSummaries()).toHaveLength(0);
    });

    it('writes provenance from the revalidated confirmed notebook interpreter', async () => {
        const harness = createHarness();
        harness.sessionService.getSessionState.mockReturnValue({
            targetConfirmed: true,
            target: { id: 'nb', displayName: 'Notebook env', revision: 'r1' }
        });
        harness.reviewDialog.showReview.mockResolvedValueOnce('insert');
        const outcome = await harness.service.insertAnalysis(EXPLICIT_ARGS);
        expect(outcome.status).toBe('inserted');
        const edits = harness.model.editCalls[0].edits;
        const metadataEdit = edits.find((edit: any) => edit.editType === CellEditType.DocumentMetadata);
        expect(metadataEdit.metadata[NUKE_NOTEBOOK_METADATA_NAMESPACE].provenance.targetDisplayName).toBe('Notebook env');
    });

    it('shows workspace-relative destination paths for nested notebooks and keeps basenames outside the workspace', async () => {
        const nested = createHarness({ model: makeModel('file:///workspace/studies/study.ipynb') });
        nested.reviewDialog.showReview.mockResolvedValueOnce('cancel');
        await nested.service.insertAnalysis(EXPLICIT_ARGS);
        const nestedModel = (nested.reviewDialog.showReview.mock.calls as unknown as any[])[0][0];
        expect(nestedModel.notebookLabel).toBe('studies/study.ipynb');
        expect(nestedModel.destinationLabel).toBe('Insert into studies/study.ipynb below cell 2');
        expect(JSON.stringify(nestedModel)).not.toContain('/workspace');

        const other = createHarness({ model: makeModel('file:///workspace/archive/study.ipynb') });
        other.reviewDialog.showReview.mockResolvedValueOnce('cancel');
        await other.service.insertAnalysis(EXPLICIT_ARGS);
        const otherModel = (other.reviewDialog.showReview.mock.calls as unknown as any[])[0][0];
        expect(otherModel.notebookLabel).toBe('archive/study.ipynb');
        expect(otherModel.destinationLabel).toBe('Insert into archive/study.ipynb below cell 2');
        expect(otherModel.notebookLabel).not.toBe(nestedModel.notebookLabel);

        const outside = createHarness({ model: makeModel('file:///elsewhere/study.ipynb') });
        outside.reviewDialog.showReview.mockResolvedValueOnce('cancel');
        await outside.service.insertAnalysis(EXPLICIT_ARGS);
        const outsideModel = (outside.reviewDialog.showReview.mock.calls as unknown as any[])[0][0];
        expect(outsideModel.notebookLabel).toBe('study.ipynb');
        expect(outsideModel.destinationLabel).toBe('Insert into study.ipynb below cell 2');
        expect(JSON.stringify(outsideModel)).not.toContain('/elsewhere');
    });

    it('qualifies nested destination labels with distinct workspace roots in multi-root workspaces', async () => {
        const configureRoots = (harness: ReturnType<typeof createHarness>): void => {
            harness.workspaceService.tryGetRoots = () => [
                { resource: new URI('file:///workspace') },
                { resource: new URI('file:///other/root') }
            ];
            (harness.workspaceService as any).getRootName = (resource: URI) =>
                resource.path.toString() === '/workspace' ? 'workspace' : 'other-root';
        };
        const first = createHarness({ model: makeModel('file:///workspace/reports/study.ipynb') });
        configureRoots(first);
        first.reviewDialog.showReview.mockResolvedValueOnce('cancel');
        await first.service.insertAnalysis(EXPLICIT_ARGS);
        const firstModel = (first.reviewDialog.showReview.mock.calls as unknown as any[])[0][0];
        expect(firstModel.notebookLabel).toBe('workspace/reports/study.ipynb');
        expect(firstModel.destinationLabel).toBe('Insert into workspace/reports/study.ipynb below cell 2');

        const second = createHarness({ model: makeModel('file:///other/root/reports/study.ipynb') });
        configureRoots(second);
        second.reviewDialog.showReview.mockResolvedValueOnce('cancel');
        await second.service.insertAnalysis(EXPLICIT_ARGS);
        const secondModel = (second.reviewDialog.showReview.mock.calls as unknown as any[])[0][0];
        expect(secondModel.notebookLabel).toBe('other-root/reports/study.ipynb');
        expect(secondModel.destinationLabel).toBe('Insert into other-root/reports/study.ipynb below cell 2');
        expect(secondModel.notebookLabel).not.toBe(firstModel.notebookLabel);
        expect(JSON.stringify(firstModel)).not.toContain('/workspace');
        expect(JSON.stringify(firstModel)).not.toContain('/other/root');
        expect(JSON.stringify(secondModel)).not.toContain('/workspace');
        expect(JSON.stringify(secondModel)).not.toContain('/other/root');
    });

    it('cancelling the preview is side-effect free and registers no artifact authorization', async () => {
        const harness = createHarness();
        harness.reviewDialog.showReview.mockResolvedValueOnce('cancel');
        const outcome = await harness.service.insertAnalysis(EXPLICIT_ARGS);
        expect(outcome.status).toBe('cancelled');
        expect(harness.model.editCalls).toHaveLength(0);
        expect(harness.model.dirty).toBe(false);
        expect(harness.artifactService.getAuthorizationSummaries()).toHaveLength(0);
        expect(harness.commandCalls).toHaveLength(0);
        expect(harness.commandService.executeCommand).not.toHaveBeenCalled();
        expect(harness.messageService.warn).not.toHaveBeenCalled();
        expect(harness.messageService.info).not.toHaveBeenCalled();
    });

    it('offers and handles Open in Visualizer through verified routing only after confirmation and with a fresh artifact', async () => {
        const harness = createHarness();
        harness.reviewDialog.showReview.mockResolvedValueOnce('insert');
        harness.messageService.info.mockResolvedValueOnce(ANALYSIS_CONFIRM_ACTIONS.OPEN_ARTIFACT);
        const outcome = await harness.service.insertAnalysis(EXPLICIT_ARGS);
        expect(outcome.status).toBe('inserted');
        expect(harness.artifactService.getAuthorizationSummaries()).toHaveLength(0);
        expect(harness.commandCalls).toHaveLength(1);
        expect(harness.commandRegistry.executeCommand).toHaveBeenCalledWith('nuke.viz.openVerified', 'file:///workspace/run/statepoint.h5');
    });

    it('refuses stale previews when the artifact changed or the recipe revalidation fails, without editing', async () => {
        const harness = createHarness();
        harness.reviewDialog.showReview.mockImplementationOnce(async () => {
            const file = harness.files.get('/workspace/run/statepoint.h5');
            harness.files.set('/workspace/run/statepoint.h5', { ...file, size: 121, etag: 'fp-2' });
            return 'insert';
        });
        const changed = await harness.service.insertAnalysis(EXPLICIT_ARGS);
        expect(changed.status).toBe('stale');
        expect(changed.message).toContain('artifact changed');
        expect(harness.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('artifact changed'));
        expect(harness.model.editCalls).toHaveLength(0);
        expect(harness.model.dirty).toBe(false);
        expect(harness.artifactService.getAuthorizationSummaries()).toHaveLength(0);
        expect(harness.commandCalls).toHaveLength(0);

        const rejected = createHarness({
            recipe: makeRecipe({
                revalidate: vi.fn(async () => false)
            })
        });
        rejected.reviewDialog.showReview.mockResolvedValueOnce('insert');
        const recipeStale = await rejected.service.insertAnalysis(EXPLICIT_ARGS);
        expect(recipeStale.status).toBe('stale');
        expect(rejected.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('no longer accepts'));
        expect(rejected.model.editCalls).toHaveLength(0);
        expect(rejected.recipe.revalidate).toHaveBeenCalledWith(
            expect.objectContaining({ uri: 'file:///workspace/run/statepoint.h5', kind: 'openmc.statepoint' }),
            expect.objectContaining({ recipeId: 'openmc.summary' })
        );
    });

    it('refuses stale previews when the notebook revision, selection anchor or model changed while prompting', async () => {
        const revisionHarness = createHarness();
        revisionHarness.reviewDialog.showReview.mockImplementationOnce(async () => {
            revisionHarness.model.cells[0].source = 'x = 99';
            return 'insert';
        });
        const revisionOutcome = await revisionHarness.service.insertAnalysis(EXPLICIT_ARGS);
        expect(revisionOutcome.status).toBe('stale');
        expect(revisionHarness.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('notebook changed'));
        expect(revisionHarness.model.editCalls).toHaveLength(0);

        const anchorHarness = createHarness();
        anchorHarness.reviewDialog.showReview.mockImplementationOnce(async () => {
            anchorHarness.editor.viewModel = { selectedCell: anchorHarness.model.cells[0] };
            return 'insert';
        });
        expect((await anchorHarness.service.insertAnalysis(EXPLICIT_ARGS)).status).toBe('stale');
        expect(anchorHarness.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('anchor changed'));
        expect(anchorHarness.model.editCalls).toHaveLength(0);

        const modelHarness = createHarness();
        modelHarness.reviewDialog.showReview.mockImplementationOnce(async () => {
            const other = makeModel('file:///workspace/other.ipynb');
            const otherEditor = new NotebookEditorWidget() as any;
            otherEditor.model = other;
            otherEditor.viewModel = { selectedCell: other.cells[0] };
            modelHarness.shell.currentWidget = otherEditor;
            return 'insert';
        });
        expect((await modelHarness.service.insertAnalysis(EXPLICIT_ARGS)).status).toBe('stale');
        expect(modelHarness.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('notebook'));
        expect(modelHarness.model.editCalls).toHaveLength(0);
    });

    it('refuses invalid previews, read-only notebooks and missing recipes without editing or executing', async () => {
        const badRecipe = makeRecipe({
            preview: async (request: any) => ({
                recipeId: 'openmc.summary',
                recipeVersion: '1.0.0',
                title: 'Bad',
                origin: 'origin',
                artifact: request.artifact,
                dependencies: [],
                cells: [{ kind: 'code', source: 'x = 1', outputs: [{ mime: 'text/plain' }] }]
            })
        });
        const invalid = createHarness({ recipe: badRecipe });
        const invalidOutcome = await invalid.service.insertAnalysis(EXPLICIT_ARGS);
        expect(invalidOutcome.status).toBe('error');
        expect(invalid.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('outputs'));
        expect(invalid.reviewDialog.showReview).not.toHaveBeenCalled();
        expect(invalid.model.editCalls).toHaveLength(0);

        const readOnly = createHarness();
        readOnly.model.readOnly = true;
        readOnly.reviewDialog.showReview.mockResolvedValueOnce('insert');
        const readOnlyOutcome = await readOnly.service.insertAnalysis(EXPLICIT_ARGS);
        expect(readOnlyOutcome.status).toBe('error');
        expect(readOnly.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('read-only'));
        expect(readOnly.model.editCalls).toHaveLength(0);
        expect(readOnly.commandCalls).toHaveLength(0);

        const missing = createHarness();
        const missingOutcome = await missing.service.insertAnalysis({
            recipeId: 'missing.recipe',
            artifact: EXPLICIT_ARGS.artifact
        });
        expect(missingOutcome.status).toBe('error');
        expect(missing.model.editCalls).toHaveLength(0);
        expect(missing.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('not registered'));
    });

    it('creates an untitled notebook through the built-in provider after a fresh new-destination preview, without saving a file', async () => {
        const harness = createHarness();
        harness.reviewDialog.showReview.mockResolvedValueOnce('new').mockResolvedValueOnce('new');
        const outcome = await harness.service.insertAnalysis({
            recipeId: EXPLICIT_ARGS.recipeId,
            artifact: EXPLICIT_ARGS.artifact
        });
        expect(outcome.status).toBe('created');
        if (outcome.status !== 'created') {
            return;
        }
        expect(outcome.notebookUri).toBe('untitled:/Untitled-notebook-1.ipynb?jupyter-notebook');
        expect(outcome.message).toContain('Created a new notebook with 2 analysis cells.');
        expect(outcome.message).toContain('Save it as a .ipynb file.');
        expect(harness.reviewDialog.showReview).toHaveBeenCalledTimes(2);
        const reviewModels = (harness.reviewDialog.showReview.mock.calls as unknown as any[]).map((call) => call[0]);
        expect(reviewModels[0]).toMatchObject({ canInsert: true, canNew: true, notebookLabel: 'demo.ipynb' });
        expect(reviewModels[1]).toMatchObject({
            canInsert: false,
            canNew: true,
            notebookLabel: 'New Jupyter Notebook',
            insertionLabel: 'New untitled notebook',
            destinationLabel: 'Create a new untitled notebook',
            interpreterLabel: 'Suggested environment'
        });
        expect(harness.recipe.preview).toHaveBeenCalledTimes(2);
        const previewRequests = (harness.recipe.preview.mock.calls as unknown as any[]).map((call) => call[0]);
        expect(previewRequests[0].notebookUri).toBe('file:///workspace/demo.ipynb');
        expect(previewRequests[1].notebookUri).toBeUndefined();
        expect(harness.notebookCreationService.createUntitledNotebook).toHaveBeenCalledTimes(1);
        const options = (harness.notebookCreationService.createUntitledNotebook.mock.calls as unknown as any[])[0][0];
        expect(options.includeInitialCell).toBe(false);
        expect(typeof options.prepare).toBe('function');
        expect(harness.fileDialogService.showSaveDialog).not.toHaveBeenCalled();
        expect(harness.fileService.writeFile).not.toHaveBeenCalled();
        expect(harness.newModel.editCalls).toHaveLength(1);
        expect(harness.newModel.editCalls[0].computeUndoRedo).toBe(true);
        expect(harness.newModel.editCalls[0].edits[0]).toMatchObject({ editType: CellEditType.Replace, index: 0, count: 0 });
        expect(harness.newModel.dirty).toBe(true);
        expect(harness.model.editCalls).toHaveLength(0);
        expect(harness.commandService.executeCommand).not.toHaveBeenCalled();
    });

    it('reports new-notebook creation failure without editing the target or authorizing the artifact', async () => {
        const harness = createHarness();
        harness.reviewDialog.showReview.mockResolvedValueOnce('new');
        harness.notebookCreationService.createUntitledNotebook.mockRejectedValueOnce(new Error('serializer unavailable'));
        const outcome = await harness.service.insertAnalysis({ ...EXPLICIT_ARGS, destination: 'new' });
        expect(outcome.status).toBe('error');
        expect(outcome.message).toContain('new analysis notebook could not be created');
        expect((harness.reviewDialog.showReview.mock.calls as unknown as any[])[0][0]).toMatchObject({
            canInsert: false,
            canNew: true,
            notebookLabel: 'New Jupyter Notebook'
        });
        expect((harness.recipe.preview.mock.calls as unknown as any[])[0][0].notebookUri).toBeUndefined();
        expect(harness.model.editCalls).toHaveLength(0);
        expect(harness.newModel.editCalls).toHaveLength(0);
        expect(harness.artifactService.getAuthorizationSummaries()).toHaveLength(0);
    });

    it('supports the no-argument recipe and workspace artifact picker flow through the recipe resolver', async () => {
        const harness = createHarness();
        harness.quickPickService.show.mockResolvedValueOnce({
            label: 'OpenMC Summary',
            value: 'openmc.summary'
        });
        harness.fileDialogService.showOpenDialog.mockResolvedValueOnce(new URI('file:///workspace/run/statepoint.h5'));
        harness.reviewDialog.showReview.mockResolvedValueOnce('insert');
        const outcome = await harness.service.insertAnalysis();
        expect(outcome.status).toBe('inserted');
        expect(harness.recipe.resolveArtifact).toHaveBeenCalledWith({
            uri: 'file:///workspace/run/statepoint.h5',
            displayName: 'statepoint.h5'
        });
        expect(harness.recipe.canHandle).toHaveBeenCalledWith(
            expect.objectContaining({
                uri: 'file:///workspace/run/statepoint.h5',
                kind: 'openmc.statepoint',
                displayName: 'statepoint.h5'
            })
        );
        expect(harness.recipe.preview).toHaveBeenCalledTimes(1);
        expect((harness.recipe.preview.mock.calls as unknown as any[])[0][0].artifact).toMatchObject({
            uri: 'file:///workspace/run/statepoint.h5',
            kind: 'openmc.statepoint'
        });
        expect(harness.model.editCalls).toHaveLength(1);
    });

    it('keeps exact recipe-id compatibility for legacy recipes without a resolver and refuses unknown generic files', async () => {
        const legacyPreview = vi.fn(async (request: any) => ({
            recipeId: 'legacy.kind',
            recipeVersion: '1.0.0',
            title: 'Legacy artifact',
            origin: 'Legacy source',
            artifact: request.artifact,
            dependencies: [],
            cells: [{ kind: 'code', source: 'print(1)' }]
        }));
        const legacyRecipe = makeRecipe({
            id: 'legacy.kind',
            label: 'Legacy Recipe',
            resolveArtifact: undefined,
            canHandle: vi.fn((artifact: any) => artifact.kind === 'legacy.kind'),
            preview: legacyPreview
        });
        const legacyHarness = createHarness({ recipe: legacyRecipe });
        legacyHarness.quickPickService.show.mockResolvedValueOnce({ label: 'Legacy Recipe', value: 'legacy.kind' });
        legacyHarness.fileDialogService.showOpenDialog.mockResolvedValueOnce(new URI('file:///workspace/run/statepoint.h5'));
        legacyHarness.reviewDialog.showReview.mockResolvedValueOnce('cancel');
        const cancelled = await legacyHarness.service.insertAnalysis();
        expect(cancelled.status).toBe('cancelled');
        expect(legacyPreview).toHaveBeenCalledTimes(1);
        expect((legacyPreview.mock.calls as unknown as any[])[0][0].artifact).toMatchObject({
            uri: 'file:///workspace/run/statepoint.h5',
            kind: 'legacy.kind',
            displayName: 'statepoint.h5'
        });

        const unsupportedRecipe = makeRecipe({
            id: 'legacy.kind',
            label: 'Legacy Recipe',
            resolveArtifact: undefined,
            canHandle: vi.fn((artifact: any) => artifact.kind === 'other.kind')
        });
        const unsupported = createHarness({ recipe: unsupportedRecipe });
        unsupported.quickPickService.show.mockResolvedValueOnce({ label: 'Legacy Recipe', value: 'legacy.kind' });
        unsupported.fileDialogService.showOpenDialog.mockResolvedValueOnce(new URI('file:///workspace/run/statepoint.h5'));
        const refused = await unsupported.service.insertAnalysis();
        expect(refused.status).toBe('error');
        expect(unsupported.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('does not provide generic file selection'));
        expect(unsupportedRecipe.preview).not.toHaveBeenCalled();
        expect(unsupported.reviewDialog.showReview).not.toHaveBeenCalled();
    });

    it('rejects resolver path swaps, invalid descriptors, unsupported artifacts and throwing resolvers', async () => {
        const pickFile = (harness: ReturnType<typeof createHarness>, uri = 'file:///workspace/run/statepoint.h5') => {
            harness.quickPickService.show.mockResolvedValueOnce({ label: 'OpenMC Summary', value: 'openmc.summary' });
            harness.fileDialogService.showOpenDialog.mockResolvedValueOnce(new URI(uri));
            return harness.service.insertAnalysis();
        };

        const swapped = createHarness({
            recipe: makeRecipe({
                resolveArtifact: vi.fn(async () => ({
                    uri: 'file:///workspace/run/other.h5',
                    kind: 'openmc.statepoint',
                    displayName: 'other.h5'
                }))
            })
        });
        expect((await pickFile(swapped)).status).toBe('error');
        expect(swapped.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('must keep the selected local workspace file'));
        expect(swapped.recipe.preview).not.toHaveBeenCalled();
        expect(swapped.reviewDialog.showReview).not.toHaveBeenCalled();

        const remote = createHarness({
            recipe: makeRecipe({
                resolveArtifact: vi.fn(async () => ({
                    uri: 'https://example.invalid/workspace/run/statepoint.h5',
                    kind: 'openmc.statepoint',
                    displayName: 'statepoint.h5'
                }))
            })
        });
        expect((await pickFile(remote)).status).toBe('error');
        expect(remote.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('must keep the selected local workspace file'));
        expect(remote.recipe.preview).not.toHaveBeenCalled();

        const normalized = createHarness({
            recipe: makeRecipe({
                resolveArtifact: vi.fn(async () => ({
                    uri: '/workspace/run/statepoint.h5',
                    kind: 'openmc.statepoint',
                    displayName: 'statepoint.h5'
                }))
            })
        });
        normalized.reviewDialog.showReview.mockResolvedValueOnce('cancel');
        const normalizedOutcome = await pickFile(normalized);
        expect(normalizedOutcome.status).toBe('cancelled');
        expect((normalized.recipe.preview.mock.calls as unknown as any[])[0][0].artifact.uri).toBe('file:///workspace/run/statepoint.h5');

        const invalid = createHarness({
            recipe: makeRecipe({
                resolveArtifact: vi.fn(async () => ({ uri: 'file:///workspace/run/statepoint.h5', kind: '' }))
            })
        });
        expect((await pickFile(invalid)).status).toBe('error');
        expect(invalid.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('invalid artifact descriptor'));
        expect(invalid.recipe.preview).not.toHaveBeenCalled();

        const missing = createHarness({
            recipe: makeRecipe({
                resolveArtifact: vi.fn(async () => undefined)
            })
        });
        expect((await pickFile(missing)).status).toBe('error');
        expect(missing.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('did not accept this workspace artifact'));
        expect(missing.recipe.preview).not.toHaveBeenCalled();

        const throwingResolver = createHarness({
            recipe: makeRecipe({
                resolveArtifact: vi.fn(async () => {
                    throw new Error('Select a .csv file with numeric columns.\nLine two');
                })
            })
        });
        const thrown = await pickFile(throwingResolver);
        expect(thrown.status).toBe('error');
        expect(throwingResolver.messageService.warn).toHaveBeenCalledWith('Select a .csv file with numeric columns. Line two');
        expect(throwingResolver.recipe.preview).not.toHaveBeenCalled();

        const throwingPredicate = createHarness({
            recipe: makeRecipe({
                canHandle: vi.fn(() => {
                    throw new Error('predicate failed');
                })
            })
        });
        expect((await pickFile(throwingPredicate)).status).toBe('error');
        expect(throwingPredicate.messageService.warn).toHaveBeenCalledWith(
            expect.stringContaining('does not support this workspace artifact')
        );
        expect(throwingPredicate.recipe.preview).not.toHaveBeenCalled();
        expect(throwingPredicate.reviewDialog.showReview).not.toHaveBeenCalled();
    });

    it('rechecks recipe registration after asynchronous selection and preview steps', async () => {
        const replacedDuringResolver = createHarness();
        replacedDuringResolver.recipe.resolveArtifact.mockImplementationOnce(async () => {
            replacedDuringResolver.recipes[0] = makeRecipe();
            return {
                uri: 'file:///workspace/run/statepoint.h5',
                kind: 'openmc.statepoint',
                displayName: 'statepoint.h5'
            };
        });
        replacedDuringResolver.quickPickService.show.mockResolvedValueOnce({ label: 'OpenMC Summary', value: 'openmc.summary' });
        replacedDuringResolver.fileDialogService.showOpenDialog.mockResolvedValueOnce(new URI('file:///workspace/run/statepoint.h5'));
        const replacedSelection = await replacedDuringResolver.service.insertAnalysis();
        expect(replacedSelection.status).toBe('error');
        expect(replacedDuringResolver.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('replaced'));
        expect(replacedDuringResolver.recipe.preview).not.toHaveBeenCalled();

        const replacedDuringPreview = createHarness();
        const validPreview = await replacedDuringPreview.recipe.preview({
            artifact: {
                uri: 'file:///workspace/run/statepoint.h5',
                kind: 'openmc.statepoint',
                displayName: 'statepoint.h5'
            },
            workspaceRoot: '/workspace'
        });
        replacedDuringPreview.recipe.preview.mockImplementationOnce(async () => {
            replacedDuringPreview.recipes[0] = makeRecipe();
            return validPreview;
        });
        const replacedPreview = await replacedDuringPreview.service.insertAnalysis(EXPLICIT_ARGS);
        expect(replacedPreview.status).toBe('error');
        expect(replacedDuringPreview.messageService.warn).toHaveBeenCalledWith(
            expect.stringContaining('replaced while preparing the preview')
        );
        expect(replacedDuringPreview.reviewDialog.showReview).not.toHaveBeenCalled();
        expect(replacedDuringPreview.model.editCalls).toHaveLength(0);

        const replacedDuringReview = createHarness();
        replacedDuringReview.reviewDialog.showReview.mockImplementationOnce(async () => {
            replacedDuringReview.recipes[0] = makeRecipe();
            return 'insert';
        });
        const replacedReview = await replacedDuringReview.service.insertAnalysis(EXPLICIT_ARGS);
        expect(replacedReview.status).toBe('stale');
        expect(replacedDuringReview.messageService.warn).toHaveBeenCalledWith(
            expect.stringContaining('replaced while the preview was open')
        );
        expect(replacedDuringReview.model.editCalls).toHaveLength(0);
    });

    it('rejects workspace-outside files after resolution before any preview or review', async () => {
        const harness = createHarness();
        harness.quickPickService.show.mockResolvedValueOnce({ label: 'OpenMC Summary', value: 'openmc.summary' });
        harness.fileDialogService.showOpenDialog.mockResolvedValueOnce(new URI('file:///outside/statepoint.h5'));
        const outcome = await harness.service.insertAnalysis();
        expect(outcome.status).toBe('error');
        expect(harness.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('outside'));
        expect(harness.recipe.preview).not.toHaveBeenCalled();
        expect(harness.reviewDialog.showReview).not.toHaveBeenCalled();
    });

    it('labels insertion from the selected cell current position, not its internal handle, and handles no selection', async () => {
        const firstHarness = createHarness({ selectedHandle: 5 });
        firstHarness.reviewDialog.showReview.mockResolvedValueOnce('cancel');
        await firstHarness.service.insertAnalysis(EXPLICIT_ARGS);
        const firstModel = (firstHarness.reviewDialog.showReview.mock.calls as unknown as any[])[0][0];
        expect(firstModel.insertionLabel).toBe('Insert below the selected cell (1)');
        expect(firstModel.insertionLabel).not.toContain('6');
        expect(firstModel.destinationLabel).toBe('Insert into demo.ipynb below cell 1');

        const middleHarness = createHarness({ selectedHandle: 7 });
        middleHarness.reviewDialog.showReview.mockResolvedValueOnce('cancel');
        await middleHarness.service.insertAnalysis(EXPLICIT_ARGS);
        const middleModel = (middleHarness.reviewDialog.showReview.mock.calls as unknown as any[])[0][0];
        expect(middleModel.insertionLabel).toBe('Insert below the selected cell (2)');
        expect(middleModel.insertionLabel).not.toContain('8');

        const endHarness = createHarness();
        endHarness.editor.viewModel.selectedCell = undefined;
        endHarness.reviewDialog.showReview.mockResolvedValueOnce('cancel');
        await endHarness.service.insertAnalysis(EXPLICIT_ARGS);
        const endModel = (endHarness.reviewDialog.showReview.mock.calls as unknown as any[])[0][0];
        expect(endModel.insertionLabel).toBe('Insert at the end of the notebook (no cell selected)');
        expect(endModel.destinationLabel).toBe('Insert into demo.ipynb at the end');
    });

    it('gates review actions by explicit destination and labels multiple roots without absolute paths', async () => {
        const insertHarness = createHarness();
        insertHarness.reviewDialog.showReview.mockResolvedValueOnce('cancel');
        await insertHarness.service.insertAnalysis(EXPLICIT_ARGS);
        const insertModel = (insertHarness.reviewDialog.showReview.mock.calls as unknown as any[])[0][0];
        expect(insertModel).toMatchObject({ canInsert: true, canNew: false });

        const newHarness = createHarness();
        newHarness.reviewDialog.showReview.mockResolvedValueOnce('new');
        const outcome = await newHarness.service.insertAnalysis({ ...EXPLICIT_ARGS, destination: 'new' });
        expect(outcome.status).toBe('created');
        const newModel = (newHarness.reviewDialog.showReview.mock.calls as unknown as any[])[0][0];
        expect(newModel).toMatchObject({
            canInsert: false,
            canNew: true,
            notebookLabel: 'New Jupyter Notebook',
            insertionLabel: 'New untitled notebook',
            destinationLabel: 'Create a new untitled notebook'
        });
        expect((newHarness.recipe.preview.mock.calls as unknown as any[])[0][0].notebookUri).toBeUndefined();
        expect(newHarness.newModel.editCalls).toHaveLength(1);

        const multiRoot = createHarness();
        multiRoot.workspaceService.tryGetRoots = () => [
            { resource: new URI('file:///workspace') },
            { resource: new URI('file:///other/root') }
        ];
        (multiRoot.workspaceService as any).getRootName = (resource: URI) =>
            resource.path.toString() === '/workspace' ? 'workspace' : 'other-root';
        multiRoot.reviewDialog.showReview.mockResolvedValueOnce('cancel');
        await multiRoot.service.insertAnalysis(EXPLICIT_ARGS);
        const multiRootModel = (multiRoot.reviewDialog.showReview.mock.calls as unknown as any[])[0][0];
        expect(multiRootModel.rootLabel).toBe('workspace');
        expect(JSON.stringify(multiRootModel)).not.toContain('/workspace');
        expect(JSON.stringify(multiRootModel)).not.toContain('/other/root');
    });

    it('keeps Insert Analysis available after a failed preview or unavailable review dialog', async () => {
        const recipe = makeRecipe();
        const originalPreview = recipe.preview.getMockImplementation();
        recipe.preview.mockRejectedValueOnce(new Error('preview failed'));
        recipe.preview.mockImplementation(originalPreview);
        const harness = createHarness({ recipe });
        const first = await harness.service.insertAnalysis(EXPLICIT_ARGS);
        expect(first.status).toBe('error');
        expect(harness.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('could not generate'));
        expect(harness.reviewDialog.showReview).not.toHaveBeenCalled();
        expect(harness.model.editCalls).toHaveLength(0);

        harness.reviewDialog.showReview.mockRejectedValueOnce(new Error('review host unavailable'));
        const unavailable = await harness.service.insertAnalysis(EXPLICIT_ARGS);
        expect(unavailable.status).toBe('error');
        expect(harness.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('could not be shown'));
        expect(harness.model.editCalls).toHaveLength(0);

        harness.reviewDialog.showReview.mockResolvedValueOnce('insert');
        const recovered = await harness.service.insertAnalysis(EXPLICIT_ARGS);
        expect(recovered.status).toBe('inserted');
        expect(harness.reviewDialog.showReview).toHaveBeenCalledTimes(2);
        expect(harness.model.editCalls).toHaveLength(1);
    });

    it('requires an open notebook for an explicit insert destination', async () => {
        const harness = createHarness();
        harness.shell.mainWidget = { id: 'terminal-1' };
        const outcome = await harness.service.insertAnalysis(EXPLICIT_ARGS);
        expect(outcome.status).toBe('error');
        expect(outcome.message).toContain('Open a notebook to insert analysis cells');
        expect(harness.recipe.preview).not.toHaveBeenCalled();
        expect(harness.reviewDialog.showReview).not.toHaveBeenCalled();
        expect(harness.model.editCalls).toHaveLength(0);
    });

    it('exposes the exact INSERT_ANALYSIS command id through the command contribution', () => {
        const harness = createHarness();
        const commands = new Map<string, any>();
        const contribution = new NotebookAnalysisCommandContribution();
        (contribution as any).analysisService = harness.service;
        contribution.registerCommands({
            registerCommand: (command: any, handler: any) => {
                commands.set(command.id, { command, handler });
                return { dispose: () => undefined };
            }
        } as any);
        expect(commands.get(NOTEBOOK_COMMANDS.INSERT_ANALYSIS)?.command).toMatchObject({
            id: 'nuke.notebook.insertAnalysis',
            label: 'Insert Analysis'
        });
    });
});

describe('NotebookAnalysisService selected main-area routing and async freshness', () => {
    it('resolves activeEditor from the selected main widget even when shell.currentWidget is the sidebar', () => {
        const harness = createHarness();
        const activeEditor = (harness.service as unknown as { activeEditor(): unknown }).activeEditor;
        harness.shell.currentWidget = { id: 'nuke-tools-sidebar', label: 'Nuke Tools' };
        harness.shell.mainWidget = harness.editor;
        expect(activeEditor.call(harness.service)).toBe(harness.editor);

        const staleNotebook = harness.editor;
        harness.shell.currentWidget = staleNotebook;
        harness.shell.mainWidget = { id: 'file:///workspace/script.py', model: undefined };
        expect(activeEditor.call(harness.service)).toBeUndefined();
        harness.shell.mainWidget = { id: 'terminal-1' };
        expect(activeEditor.call(harness.service)).toBeUndefined();
    });

    it('inserts into the selected main notebook while keyboard focus is in the Nuke Tools sidebar', async () => {
        const harness = createHarness();
        harness.shell.currentWidget = { id: 'nuke-tools-sidebar', label: 'Nuke Tools' };
        harness.shell.mainWidget = harness.editor;
        harness.reviewDialog.showReview.mockResolvedValueOnce('insert');
        const outcome = await harness.service.insertAnalysis(EXPLICIT_ARGS);
        expect(outcome.status).toBe('inserted');
        expect(harness.model.editCalls).toHaveLength(1);
        expect(harness.model.dirty).toBe(true);
    });

    it('returns stale without editing when the selected main widget switches to Python, a terminal, or another notebook during preview', async () => {
        const otherModel = makeModel('file:///workspace/other/demo.ipynb');
        const otherEditor = new NotebookEditorWidget() as NotebookEditorWidget & { model: any; viewModel: any };
        otherEditor.model = otherModel;
        otherEditor.viewModel = { selectedCell: otherModel.cells[0] };
        for (const nextMain of [{ id: 'file:///workspace/script.py', model: undefined }, { id: 'terminal-1' }, otherEditor]) {
            const harness = createHarness();
            harness.shell.currentWidget = { id: 'nuke-tools-sidebar', label: 'Nuke Tools' };
            harness.shell.mainWidget = harness.editor;
            harness.reviewDialog.showReview.mockImplementationOnce(async () => {
                harness.shell.mainWidget = nextMain;
                return 'insert';
            });
            const outcome = await harness.service.insertAnalysis(EXPLICIT_ARGS);
            expect(outcome.status).toBe('stale');
            expect(harness.messageService.warn).toHaveBeenCalled();
            expect(harness.model.editCalls).toHaveLength(0);
            expect(harness.model.dirty).toBe(false);
            expect(otherModel.cells.some((cell: any) => cell.source.includes('openmc'))).toBe(false);
            expect(harness.commandCalls).toHaveLength(0);
        }
    });

    it('returns stale when the selected notebook closes during preview', async () => {
        const harness = createHarness();
        harness.shell.currentWidget = { id: 'nuke-tools-sidebar', label: 'Nuke Tools' };
        harness.shell.mainWidget = harness.editor;
        harness.reviewDialog.showReview.mockImplementationOnce(async () => {
            harness.shell.mainWidget = null;
            return 'insert';
        });
        const outcome = await harness.service.insertAnalysis(EXPLICIT_ARGS);
        expect(outcome.status).toBe('stale');
        expect(harness.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('closed'));
        expect(harness.model.editCalls).toHaveLength(0);
        expect(harness.model.dirty).toBe(false);
    });

    it('keeps Cancel side-effect free when the selected main widget changes during preview', async () => {
        const harness = createHarness();
        harness.shell.currentWidget = { id: 'nuke-tools-sidebar', label: 'Nuke Tools' };
        harness.shell.mainWidget = harness.editor;
        harness.reviewDialog.showReview.mockImplementationOnce(async () => {
            harness.shell.mainWidget = { id: 'file:///workspace/script.py', model: undefined };
            return 'cancel';
        });
        const outcome = await harness.service.insertAnalysis(EXPLICIT_ARGS);
        expect(outcome.status).toBe('cancelled');
        expect(harness.messageService.warn).not.toHaveBeenCalled();
        expect(harness.model.editCalls).toHaveLength(0);
        expect(harness.model.dirty).toBe(false);
        expect(harness.artifactService.getAuthorizationSummaries()).toHaveLength(0);
        expect(harness.commandCalls).toHaveLength(0);
    });

    it('rejects edits to the selected main notebook while the preview is open', async () => {
        const harness = createHarness();
        harness.shell.currentWidget = { id: 'nuke-tools-sidebar', label: 'Nuke Tools' };
        harness.shell.mainWidget = harness.editor;
        harness.reviewDialog.showReview.mockImplementationOnce(async () => {
            harness.model.cells[0].source = 'x = 42';
            return 'insert';
        });
        const outcome = await harness.service.insertAnalysis(EXPLICIT_ARGS);
        expect(outcome.status).toBe('stale');
        expect(harness.model.editCalls).toHaveLength(0);
        expect(harness.model.dirty).toBe(false);
    });
});

describe('NotebookAnalysisService review-only confirmation flow', () => {
    it('never uses messageService.info for preview confirmation', async () => {
        const harness = createHarness();
        harness.reviewDialog.showReview.mockResolvedValueOnce('cancel');
        await harness.service.insertAnalysis(EXPLICIT_ARGS);
        expect(harness.messageService.info).not.toHaveBeenCalled();
        expect(harness.reviewDialog.showReview).toHaveBeenCalledTimes(1);
    });
});
