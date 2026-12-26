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

import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@theia/core/lib/common/message-service', () => ({ MessageService: class MessageService {} }));
vi.mock('@theia/core/lib/common/quick-pick-service', () => ({ QuickPickService: class QuickPickService {} }));
vi.mock('@theia/filesystem/lib/browser/file-dialog', () => ({ FileDialogService: class FileDialogService {} }));
vi.mock('@theia/filesystem/lib/browser/file-service', () => ({ FileService: class FileService {} }));
vi.mock('@theia/workspace/lib/browser', () => ({ WorkspaceService: class WorkspaceService {} }));
vi.mock('../document/cad-document-store', () => ({ CadDocumentStore: class CadDocumentStore {} }));
vi.mock('../state/nuke-cad-state-manager', () => ({ NukeCadStateManager: class NukeCadStateManager {} }));

import { URI } from '@theia/core/lib/common/uri';
import type { NukeAnalysisRecipe, NukeAnalysisRecipePreviewRequest } from 'nuke-core/lib/common/nuke-analysis-recipe-protocol';
import {
    NUKE_CAD_ANALYZE_IN_NOTEBOOK_COMMAND,
    NUKE_CAD_ANALYZE_IN_NOTEBOOK_COMMAND_ID,
    NUKE_CAD_DOCUMENT_ARTIFACT_KIND,
    NUKE_CAD_DOCUMENT_RECIPE_ID,
    NUKE_CAD_DOCUMENT_RECIPE_VERSION,
    NUKE_CAD_PREVIEW_MAX_BYTES,
    NukeCadNotebookCommandContribution,
    NukeCadNotebookRecipeContribution,
    cadArtifactRevision,
    notebookRelativeArtifactPath
} from './nuke-cad-notebook-recipes';

const tempDirs: string[] = [];

function makeDir(): string {
    const dir = mkdtempSync(path.join(tmpdir(), 'cad-notebook-'));
    tempDirs.push(dir);
    return dir;
}

function validDocument(overrides: Record<string, unknown> = {}) {
    return {
        version: 3,
        name: 'Bracket',
        units: 'cm',
        parameters: { width: 10, height: 5 },
        datums: [{ id: 'xy', kind: 'XY', name: 'XY' }],
        bodies: [{ id: 'body-1', name: 'Base', label: 'base', material: 'UO2' }],
        sketches: [],
        features: [
            {
                id: 'pad1',
                name: 'Pad',
                type: 'pad',
                body: 'body-1',
                params: { length: 2 },
                suppressed: false,
                dependsOn: []
            }
        ],
        curves: [],
        ...overrides
    };
}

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

function fakeFileService() {
    return {
        resolve: vi.fn(async (uri: URI) => statLike(uri.path.toString())),
        readFile: vi.fn(async (uri: URI) => {
            const filePath = uri.path.toString();
            return { value: { toString: () => readFileSync(filePath, 'utf8') } };
        })
    };
}

function makeRecipe(
    fileService: ReturnType<typeof fakeFileService> = fakeFileService(),
    documentStore?: Record<string, unknown>,
    stateManager?: Record<string, unknown>
): NukeCadNotebookRecipeContribution {
    const contribution = new NukeCadNotebookRecipeContribution();
    Object.assign(contribution, {
        fileService,
        ...(documentStore ? { documentStore } : {}),
        ...(stateManager ? { stateManager } : {})
    });
    return contribution;
}

function registeredRecipe(
    options: {
        fileService?: ReturnType<typeof fakeFileService>;
        documentStore?: Record<string, unknown>;
        stateManager?: Record<string, unknown>;
    } = {}
): { recipe: NukeAnalysisRecipe; contribution: NukeCadNotebookRecipeContribution } {
    const contribution = makeRecipe(options.fileService, options.documentStore, options.stateManager);
    let recipe: NukeAnalysisRecipe | undefined;
    contribution.registerAnalysisRecipes({
        register(value: NukeAnalysisRecipe) {
            recipe = value;
        }
    } as never);
    if (!recipe) {
        throw new Error('recipe was not registered');
    }
    return { recipe, contribution };
}

function makeArtifact(filePath: string, overrides: Partial<{ revision: string; size: number; kind: string }> = {}) {
    return {
        uri: URI.fromFilePath(filePath).toString(),
        kind: NUKE_CAD_DOCUMENT_ARTIFACT_KIND,
        displayName: path.basename(filePath),
        ...overrides
    };
}

afterEach(() => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop();
        if (dir) {
            rmSync(dir, { recursive: true, force: true });
        }
    }
});

describe('CAD notebook recipes', () => {
    it('registers the reviewed CAD model report recipe with accepted document kinds', () => {
        const { recipe } = registeredRecipe();
        expect(recipe.id).toBe(NUKE_CAD_DOCUMENT_RECIPE_ID);
        expect(recipe.id).toBe('nuke-cad.document');
        expect(recipe.version).toBe(NUKE_CAD_DOCUMENT_RECIPE_VERSION);
        expect(recipe.label).toBe('CAD Model Report');
        expect(recipe.ownerExtension).toBe('nuke-cad');
        expect(recipe.canHandle({ uri: 'file:///workspace/part.nuke-cad', kind: 'nuke-cad.document' })).toBe(true);
        expect(recipe.canHandle({ uri: 'file:///workspace/part.nuke-cad', kind: 'cad.document' })).toBe(true);
        expect(recipe.canHandle({ uri: 'file:///workspace/model.py', kind: 'cad.document' })).toBe(false);
        expect(recipe.canHandle({ uri: 'file:///workspace/part.nuke-cad', kind: 'other' })).toBe(false);
    });

    it('reports the saved document snapshot and warns that the table path is a placeholder', async () => {
        const root = makeDir();
        mkdirSync(path.join(root, 'models'));
        mkdirSync(path.join(root, 'analysis'));
        const docPath = path.join(root, 'models', 'bracket.nuke-cad');
        writeFileSync(docPath, JSON.stringify(validDocument()));
        const { recipe } = registeredRecipe();
        const request: NukeAnalysisRecipePreviewRequest = {
            artifact: makeArtifact(docPath),
            workspaceRoot: root,
            notebookUri: URI.fromFilePath(path.join(root, 'analysis', 'demo.ipynb')).toString()
        };
        const preview = await recipe.preview(request);
        expect(preview.recipeId).toBe('nuke-cad.document');
        expect(preview.recipeVersion).toBe('1.0.0');
        expect(preview.dependencies).toEqual([]);
        expect(preview.cells).toHaveLength(2);
        const markdown = preview.cells[0].source;
        expect(markdown).toContain('# CAD Model Report');
        expect(markdown).toContain('Bracket');
        expect(markdown).toContain('Units:** cm');
        expect(markdown).toContain('width');
        expect(markdown).toContain('Base');
        expect(markdown).toContain('UO2');
        expect(markdown).toContain('pad: 1');
        expect(markdown).toContain('does not execute CAD scripts');
        expect(markdown).toContain('No dimensions/properties table was found');
        expect(markdown).toContain('../models/bracket.properties.json');
        expect(markdown).not.toContain(root);
        const code = preview.cells[1].source;
        expect(code).toContain('# Placeholder path');
        expect(code).toContain('TABLE_PATH = Path("../models/bracket.properties.json")');
        expect(code).toContain('not found at {TABLE_PATH}');
        expect(code).not.toContain(root);
        expect(code).not.toContain('file://');
        expect(preview.provenance?.nukeNotebook).toMatchObject({
            schemaVersion: 1,
            recipeId: 'nuke-cad.document',
            recipeVersion: '1.0.0',
            artifact: { relativePath: '../models/bracket.nuke-cad', kind: 'nuke-cad.document' },
            documentName: 'Bracket',
            units: 'cm',
            packages: []
        });
        expect(JSON.stringify(preview.provenance)).not.toContain(root);
        expect(preview.warnings?.some((warning) => warning.includes('No exported dimensions/properties table'))).toBe(true);
    });

    it('uses a real sibling dimensions/properties table and preserves its verified columns', async () => {
        const root = makeDir();
        const docPath = path.join(root, 'bracket.nuke-cad');
        writeFileSync(docPath, JSON.stringify(validDocument()));
        writeFileSync(path.join(root, 'bracket.properties.json'), JSON.stringify([{ name: 'Base', volume: 12.5, area: 30 }]));
        const { recipe } = registeredRecipe();
        const preview = await recipe.preview({
            artifact: makeArtifact(docPath),
            workspaceRoot: root,
            notebookUri: URI.fromFilePath(path.join(root, 'analysis.ipynb')).toString()
        });
        const markdown = preview.cells[0].source;
        expect(markdown).toContain('Table found at');
        expect(markdown).toContain('bracket.properties.json');
        expect(markdown).toContain('name');
        expect(markdown).toContain('volume');
        expect(markdown).toContain('area');
        const code = preview.cells[1].source;
        expect(code).toContain('Preview observed this exported table');
        expect(code).toContain('TABLE_PATH = Path("bracket.properties.json")');
        expect(preview.warnings ?? []).toEqual([]);
    });

    it('includes derived properties only for the clean active matching document and skips them when dirty', async () => {
        const root = makeDir();
        const docPath = path.join(root, 'bracket.nuke-cad');
        writeFileSync(docPath, JSON.stringify(validDocument()));
        const documentStore = {
            hasDocument: true,
            uri: URI.fromFilePath(docPath).toString(),
            dirty: false
        };
        const stateManager = {
            model: {
                scriptPath: docPath,
                result: {
                    success: true,
                    solidCount: 2,
                    faceCount: 12,
                    triangleCount: 24,
                    boundingBox: { min: [0, 0, 0], max: [1, 2, 3] },
                    warnings: ['touching bodies']
                }
            },
            solidSummaries: [
                { solidId: 1, bodyId: 'body-1', faceCount: 6, edgeCount: 12, triangleCount: 12, properties: { volume: 12.5, area: 30 } }
            ]
        };
        const clean = await registeredRecipe({ documentStore, stateManager }).recipe.preview({
            artifact: makeArtifact(docPath),
            workspaceRoot: root
        });
        const cleanMarkdown = clean.cells[0].source;
        expect(cleanMarkdown).toContain('Solid count:** 2');
        expect(cleanMarkdown).toContain('Volume');
        expect(cleanMarkdown).toContain('12.5');
        expect(cleanMarkdown).toContain('30');
        expect(cleanMarkdown).toContain('Bounding box');

        const dirty = await registeredRecipe({
            documentStore: { ...documentStore, dirty: true },
            stateManager
        }).recipe.preview({ artifact: makeArtifact(docPath), workspaceRoot: root });
        expect(dirty.cells[0].source).toContain('unsaved edits');
        expect(dirty.cells[0].source).not.toContain('Solid count:** 2');
    });

    it('revalidates the document fingerprint and rejects missing, invalid or script artifacts', async () => {
        const root = makeDir();
        const docPath = path.join(root, 'bracket.nuke-cad');
        writeFileSync(docPath, JSON.stringify(validDocument()));
        const { recipe } = registeredRecipe();
        const artifact = makeArtifact(docPath);
        const preview = await recipe.preview({ artifact, workspaceRoot: root });
        expect(await recipe.revalidate?.(artifact, preview)).toBe(true);
        writeFileSync(docPath, JSON.stringify(validDocument({ parameters: { width: 11, height: 5 } })));
        expect(await recipe.revalidate?.(artifact, preview)).toBe(false);
        expect(cadArtifactRevision(statLike(docPath))).toEqual(expect.any(String));

        await expect(recipe.preview({ artifact: makeArtifact(path.join(root, 'missing.nuke-cad')), workspaceRoot: root })).rejects.toThrow(
            'could not be found'
        );
        const invalid = path.join(root, 'invalid.nuke-cad');
        writeFileSync(invalid, '{not json');
        await expect(recipe.preview({ artifact: makeArtifact(invalid), workspaceRoot: root })).rejects.toThrow('not valid JSON');
        const script = path.join(root, 'model.py');
        writeFileSync(script, 'print("model")');
        await expect(recipe.preview({ artifact: makeArtifact(script), workspaceRoot: root })).rejects.toThrow('.nuke-cad');
        expect(
            notebookRelativeArtifactPath(artifact.uri, root, URI.fromFilePath(path.join(root, 'demo.ipynb')).toString()).relativePath
        ).toBe('bracket.nuke-cad');
        expect(preview.warnings?.some((warning) => warning.includes('unsaved'))).toBe(true);
        // Unsaved notebook warning when notebookUri is undefined.
        const unsaved = await recipe.preview({ artifact, workspaceRoot: root });
        expect(unsaved.warnings?.some((warning) => warning.includes('unsaved'))).toBe(true);
    });

    it('refuses to analyze a dirty active CAD document and never saves or inserts', async () => {
        const root = makeDir();
        const docPath = path.join(root, 'bracket.nuke-cad');
        writeFileSync(docPath, JSON.stringify(validDocument()));
        const commands = {
            getCommand: vi.fn((): unknown => ({ id: 'nuke.notebook.insertAnalysis' })),
            executeCommand: vi.fn(async () => ({ status: 'inserted' }))
        };
        const messageService = { info: vi.fn(async () => undefined), warn: vi.fn(async () => undefined) };
        const quickPickService = { show: vi.fn() };
        const fileDialogService = { showOpenDialog: vi.fn() };
        const contribution = new NukeCadNotebookCommandContribution();
        const documentStore = {
            hasDocument: true,
            dirty: true,
            uri: URI.fromFilePath(docPath).toString()
        };
        Object.assign(contribution, {
            commands,
            messageService,
            quickPickService,
            fileDialogService,
            fileService: fakeFileService(),
            workspaceService: { tryGetRoots: () => [{ resource: URI.fromFilePath(root) }] },
            documentStore,
            stateManager: { model: undefined, solidSummaries: [] }
        });
        const result = await contribution.analyzeInNotebook();
        expect(result.status).toBe('error');
        expect(result.message).toContain('unsaved changes');
        expect(messageService.warn).toHaveBeenCalledTimes(1);
        expect(quickPickService.show).not.toHaveBeenCalled();
        expect(fileDialogService.showOpenDialog).not.toHaveBeenCalled();
        expect(commands.executeCommand).not.toHaveBeenCalled();
        expect(documentStore.dirty).toBe(true);
        expect(NUKE_CAD_ANALYZE_IN_NOTEBOOK_COMMAND.id).toBe(NUKE_CAD_ANALYZE_IN_NOTEBOOK_COMMAND_ID);
        expect(NUKE_CAD_ANALYZE_IN_NOTEBOOK_COMMAND.label).toBe('CAD: Analyze Model in Notebook');
    });

    it('offers the clean active document or Browse and inserts an explicit .nuke-cad artifact', async () => {
        const root = makeDir();
        const docPath = path.join(root, 'bracket.nuke-cad');
        writeFileSync(docPath, JSON.stringify(validDocument()));
        const commands = {
            getCommand: vi.fn((): unknown => ({ id: 'nuke.notebook.insertAnalysis' })),
            executeCommand: vi.fn(async () => ({ status: 'inserted' }))
        };
        const messageService = { info: vi.fn(async () => undefined), warn: vi.fn(async () => undefined) };
        const quickPickService: { show: ReturnType<typeof vi.fn> } = {
            show: vi.fn(async (items: Array<{ value: string }>) => items[0])
        };
        const fileDialogService = { showOpenDialog: vi.fn() };
        const contribution = new NukeCadNotebookCommandContribution();
        Object.assign(contribution, {
            commands,
            messageService,
            quickPickService,
            fileDialogService,
            fileService: fakeFileService(),
            workspaceService: { tryGetRoots: () => [{ resource: URI.fromFilePath(root) }] },
            documentStore: { hasDocument: true, dirty: false, uri: URI.fromFilePath(docPath).toString() },
            stateManager: { model: undefined, solidSummaries: [] }
        });
        const result = await contribution.analyzeInNotebook();
        expect(result.ok).toBe(true);
        expect(quickPickService.show).toHaveBeenCalledTimes(1);
        expect(commands.executeCommand).toHaveBeenCalledWith('nuke.notebook.insertAnalysis', {
            recipeId: 'nuke-cad.document',
            artifact: expect.objectContaining({
                uri: URI.fromFilePath(docPath).toString(),
                kind: 'nuke-cad.document',
                displayName: 'bracket.nuke-cad',
                size: statSync(docPath).size,
                revision: expect.any(String)
            })
        });

        // Browse for another document.
        commands.executeCommand.mockClear();
        const otherPath = path.join(root, 'other.nuke-cad');
        writeFileSync(otherPath, JSON.stringify(validDocument({ name: 'Other' })));
        quickPickService.show.mockImplementation(async (items: Array<{ value: string }>) =>
            items.find((item) => item.value === '__browse__')
        );
        fileDialogService.showOpenDialog.mockResolvedValue(URI.fromFilePath(otherPath));
        const browsed = await contribution.analyzeInNotebook();
        expect(browsed.ok).toBe(true);
        expect(fileDialogService.showOpenDialog).toHaveBeenCalledTimes(1);
        const [, args] = commands.executeCommand.mock.calls[0] as unknown as [string, Record<string, unknown>];
        expect(args.recipeId).toBe('nuke-cad.document');
        expect((args.artifact as Record<string, unknown>).displayName).toBe('other.nuke-cad');
    });

    it('resolves the same validated CAD artifact descriptor as the direct command', async () => {
        const root = makeDir();
        const docPath = path.join(root, 'bracket.nuke-cad');
        writeFileSync(docPath, JSON.stringify(validDocument()));
        const fileService = fakeFileService();
        const commands = {
            getCommand: vi.fn((): unknown => ({ id: 'nuke.notebook.insertAnalysis' })),
            executeCommand: vi.fn(async () => ({ status: 'inserted' }))
        };
        const contribution = new NukeCadNotebookCommandContribution();
        Object.assign(contribution, {
            commands,
            messageService: { info: vi.fn(async () => undefined), warn: vi.fn(async () => undefined) },
            quickPickService: { show: vi.fn() },
            fileDialogService: { showOpenDialog: vi.fn(async () => URI.fromFilePath(docPath)) },
            fileService,
            workspaceService: { tryGetRoots: () => [{ resource: URI.fromFilePath(root) }] },
            documentStore: { hasDocument: false, dirty: false, uri: undefined }
        });
        expect((await contribution.analyzeInNotebook()).ok).toBe(true);
        const directArtifact = (commands.executeCommand.mock.calls[0] as unknown as [string, { artifact: unknown }])[1].artifact;
        const { recipe } = registeredRecipe({ fileService });
        const resolved = await recipe.resolveArtifact!({
            uri: URI.fromFilePath(docPath).toString(),
            displayName: 'bracket.nuke-cad'
        });
        expect(resolved).toEqual(directArtifact);
        expect(resolved).toEqual({
            uri: URI.fromFilePath(docPath).normalizePath().toString(),
            kind: NUKE_CAD_DOCUMENT_ARTIFACT_KIND,
            displayName: 'bracket.nuke-cad',
            size: statSync(docPath).size,
            revision: expect.any(String)
        });
        const lastResolveCall = fileService.resolve.mock.calls[fileService.resolve.mock.calls.length - 1] as unknown as
            [URI, { resolveMetadata?: boolean }?] | undefined;
        expect(lastResolveCall?.[0].toString()).toBe(URI.fromFilePath(docPath).normalizePath().toString());
        expect(lastResolveCall?.[1]).toEqual({ resolveMetadata: true });
    });

    it('rejects unsupported, missing, symlinked, non-file, oversized and non-file-URI selections in the resolver', async () => {
        const root = makeDir();
        const docPath = path.join(root, 'bracket.nuke-cad');
        writeFileSync(docPath, JSON.stringify(validDocument()));
        const scriptPath = path.join(root, 'model.py');
        writeFileSync(scriptPath, 'print(1)');
        const missingPath = path.join(root, 'missing.nuke-cad');
        const { recipe } = registeredRecipe();
        await expect(recipe.resolveArtifact!({ uri: URI.fromFilePath(scriptPath).toString() })).rejects.toThrow('.nuke-cad');
        await expect(recipe.resolveArtifact!({ uri: URI.fromFilePath(missingPath).toString() })).rejects.toThrow('could not be found');
        await expect(recipe.resolveArtifact!({ uri: 'http://example.com/bracket.nuke-cad' })).rejects.toThrow('Choose a saved .nuke-cad');
        await expect(recipe.resolveArtifact!({ uri: 'not a uri' })).rejects.toThrow('Choose a saved .nuke-cad');
        await expect(recipe.resolveArtifact!({ uri: '' })).rejects.toThrow('Choose a saved .nuke-cad');

        const symlinkService = fakeFileService();
        symlinkService.resolve.mockImplementation(async (uri: URI) => ({ ...statLike(uri.path.toString()), isSymbolicLink: true }));
        await expect(
            registeredRecipe({ fileService: symlinkService }).recipe.resolveArtifact!({ uri: URI.fromFilePath(docPath).toString() })
        ).rejects.toThrow('regular workspace file');

        const directoryPath = path.join(root, 'folder.nuke-cad');
        mkdirSync(directoryPath);
        await expect(registeredRecipe().recipe.resolveArtifact!({ uri: URI.fromFilePath(directoryPath).toString() })).rejects.toThrow(
            'regular workspace file'
        );

        const nonFileService = fakeFileService();
        nonFileService.resolve.mockImplementation(async (uri: URI) => ({
            ...statLike(uri.path.toString()),
            isFile: false,
            isDirectory: false
        }));
        await expect(
            registeredRecipe({ fileService: nonFileService }).recipe.resolveArtifact!({ uri: URI.fromFilePath(docPath).toString() })
        ).rejects.toThrow('regular workspace file');

        const oversizeService = fakeFileService();
        oversizeService.resolve.mockImplementation(async (uri: URI) => ({
            ...statLike(uri.path.toString()),
            size: NUKE_CAD_PREVIEW_MAX_BYTES + 1
        }));
        await expect(
            registeredRecipe({ fileService: oversizeService }).recipe.resolveArtifact!({ uri: URI.fromFilePath(docPath).toString() })
        ).rejects.toThrow('preview limit');
    });

    it('rejects resolver calls without file access and preserves the dirty active document refusal', async () => {
        const root = makeDir();
        const docPath = path.join(root, 'bracket.nuke-cad');
        writeFileSync(docPath, JSON.stringify(validDocument()));
        const contribution = new NukeCadNotebookRecipeContribution();
        let recipe: NukeAnalysisRecipe | undefined;
        contribution.registerAnalysisRecipes({
            register(value: NukeAnalysisRecipe) {
                recipe = value;
            }
        } as never);
        await expect(recipe!.resolveArtifact!({ uri: URI.fromFilePath(docPath).toString() })).rejects.toThrow('file access is unavailable');

        const dirty = registeredRecipe({
            documentStore: { hasDocument: true, dirty: true, uri: URI.fromFilePath(docPath).toString() }
        }).recipe;
        await expect(dirty.resolveArtifact!({ uri: URI.fromFilePath(docPath).toString() })).rejects.toThrow(
            'The active CAD document has unsaved changes. Save it explicitly first so the notebook report reads the saved file snapshot instead of stale contents; nothing was saved or inserted.'
        );
    });

    it('does nothing without Nuke Notebook and rejects outside-workspace or script selections', async () => {
        const root = makeDir();
        const outside = makeDir();
        const outsideDoc = path.join(outside, 'outside.nuke-cad');
        writeFileSync(outsideDoc, JSON.stringify(validDocument()));
        const scriptPath = path.join(root, 'model.py');
        writeFileSync(scriptPath, 'print(1)');
        const commands = {
            getCommand: vi.fn((): unknown => undefined),
            executeCommand: vi.fn(async () => undefined)
        };
        const messageService = { info: vi.fn(async () => undefined), warn: vi.fn(async () => undefined) };
        const quickPickService = { show: vi.fn() };
        const fileDialogService = { showOpenDialog: vi.fn() };
        const contribution = new NukeCadNotebookCommandContribution();
        Object.assign(contribution, {
            commands,
            messageService,
            quickPickService,
            fileDialogService,
            fileService: fakeFileService(),
            workspaceService: { tryGetRoots: () => [{ resource: URI.fromFilePath(root) }] },
            documentStore: { hasDocument: false, dirty: false, uri: undefined },
            stateManager: undefined
        });
        expect((await contribution.analyzeInNotebook()).status).toBe('unavailable');
        expect(messageService.info).toHaveBeenCalled();
        expect(fileDialogService.showOpenDialog).not.toHaveBeenCalled();

        commands.getCommand.mockReturnValue({ id: 'nuke.notebook.insertAnalysis' });
        fileDialogService.showOpenDialog.mockResolvedValue(URI.fromFilePath(outsideDoc));
        expect((await contribution.analyzeInNotebook()).status).toBe('error');
        fileDialogService.showOpenDialog.mockResolvedValue(URI.fromFilePath(scriptPath));
        expect((await contribution.analyzeInNotebook()).status).toBe('error');
        expect(commands.executeCommand).not.toHaveBeenCalled();
    });
});
