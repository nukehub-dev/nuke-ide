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

import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@theia/core/lib/common/message-service', () => ({ MessageService: class MessageService {} }));
vi.mock('@theia/core/lib/common/quick-pick-service', () => ({ QuickPickService: class QuickPickService {} }));
vi.mock('@theia/filesystem/lib/browser/file-dialog', () => ({ FileDialogService: class FileDialogService {} }));
vi.mock('@theia/filesystem/lib/browser/file-service', () => ({ FileService: class FileService {} }));
vi.mock('@theia/workspace/lib/browser', () => ({ WorkspaceService: class WorkspaceService {} }));
vi.mock('nuke-visualizer/lib/browser/plugins/openmc/openmc-service', () => ({ OpenMCService: class OpenMCService {} }));

import { URI } from '@theia/core/lib/common/uri';
import type { NukeAnalysisRecipe, NukeAnalysisRecipePreviewRequest } from 'nuke-core/lib/common/nuke-analysis-recipe-protocol';
import {
    OPENMC_ANALYZE_STATEPOINT_COMMAND,
    OPENMC_ANALYZE_STATEPOINT_COMMAND_ID,
    OPENMC_STATEPOINT_ARTIFACT_KIND,
    OPENMC_STATEPOINT_RECIPE_ID,
    OPENMC_STATEPOINT_RECIPE_VERSION,
    OPENMC_VERIFIED_ARTIFACT_OPEN_COMMAND_ID,
    OpenMCNotebookCommandContribution,
    OpenMCNotebookRecipeContribution,
    notebookRelativeArtifactPath,
    openmcArtifactRevision
} from './openmc-notebook-recipes';

const tempDirs: string[] = [];

function makeDir(): string {
    const dir = mkdtempSync(path.join(tmpdir(), 'openmc-notebook-'));
    tempDirs.push(dir);
    return dir;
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
        readFile: vi.fn(async () => ({ value: { toString: () => '' } }))
    };
}

function makeRecipe(
    fileService: ReturnType<typeof fakeFileService> = fakeFileService(),
    openmcService?: Record<string, unknown>
): OpenMCNotebookRecipeContribution {
    const contribution = new OpenMCNotebookRecipeContribution();
    Object.assign(contribution, {
        fileService,
        ...(openmcService ? { openmcService } : {})
    });
    return contribution;
}

function registeredRecipeWithFileService(
    fileService: ReturnType<typeof fakeFileService>,
    openmcService?: Record<string, unknown>
): NukeAnalysisRecipe {
    let recipe: NukeAnalysisRecipe | undefined;
    makeRecipe(fileService, openmcService).registerAnalysisRecipes({
        register(value: NukeAnalysisRecipe) {
            recipe = value;
        }
    } as never);
    if (!recipe) {
        throw new Error('recipe was not registered');
    }
    return recipe;
}

function registeredRecipe(openmcService?: Record<string, unknown>): NukeAnalysisRecipe {
    return registeredRecipeWithFileService(fakeFileService(), openmcService);
}

function makeArtifact(filePath: string, overrides: Partial<{ revision: string; size: number; kind: string }> = {}) {
    return {
        uri: URI.fromFilePath(filePath).toString(),
        kind: OPENMC_STATEPOINT_ARTIFACT_KIND,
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

describe('OpenMC notebook recipes', () => {
    it('registers the reviewed statepoint recipe with the stable id, version and accepted kinds', () => {
        const recipe = registeredRecipe();
        expect(recipe.id).toBe(OPENMC_STATEPOINT_RECIPE_ID);
        expect(recipe.id).toBe('openmc.statepoint');
        expect(recipe.version).toBe(OPENMC_STATEPOINT_RECIPE_VERSION);
        expect(recipe.label).toBe('OpenMC Statepoint');
        expect(recipe.ownerExtension).toBe('openmc-studio');
        expect(recipe.canHandle({ uri: 'file:///workspace/run/statepoint.100.h5', kind: 'openmc.statepoint' })).toBe(true);
        expect(recipe.canHandle({ uri: 'file:///workspace/run/statepoint.100.hdf5', kind: 'statepoint' })).toBe(true);
        expect(recipe.canHandle({ uri: 'file:///workspace/run/model.h5m', kind: 'openmc.statepoint' })).toBe(false);
        expect(recipe.canHandle({ uri: 'file:///workspace/run/statepoint.100.h5', kind: 'other' })).toBe(false);
    });

    it('produces truthful runtime-discovery cells when no loaded statepoint metadata matches', async () => {
        const root = makeDir();
        mkdirSync(path.join(root, 'run'));
        mkdirSync(path.join(root, 'analysis'));
        const statepointPath = path.join(root, 'run', 'statepoint.100.h5');
        writeFileSync(statepointPath, 'synthetic statepoint placeholder');
        const recipe = registeredRecipe();
        const request: NukeAnalysisRecipePreviewRequest = {
            artifact: makeArtifact(statepointPath),
            workspaceRoot: root,
            notebookUri: URI.fromFilePath(path.join(root, 'analysis', 'demo.ipynb')).toString()
        };
        const preview = await recipe.preview(request);
        expect(preview.cells.length).toBe(4);
        expect(preview.dependencies).toEqual(['openmc', 'numpy']);
        expect(preview.openArtifactCommandId).toBe(OPENMC_VERIFIED_ARTIFACT_OPEN_COMMAND_ID);
        expect(preview.openArtifactCommandId).toBe('nuke.viz.openVerifiedArtifact');
        const markdown = preview.cells[0].source;
        expect(markdown).toContain('# OpenMC Statepoint Analysis');
        expect(markdown).toContain('../run/statepoint.100.h5');
        expect(markdown).toContain('Static vs rerunnable');
        expect(markdown).toContain('runtime discovery');
        expect(markdown).not.toContain('eigenvalue mode is active');
        const allCells = preview.cells.map((cell) => cell.source).join('\n');
        expect(allCells).not.toContain(root);
        expect(allCells).not.toContain('file://');
        expect(allCells).toContain('SP_PATH = Path("../run/statepoint.100.h5")');
        expect(allCells).toContain('with openmc.StatePoint(str(SP_PATH)) as sp:');
        expect(allCells).toContain('run_mode = getattr(sp, "run_mode", None)');
        expect(allCells).toContain('import openmc');
        expect(allCells).toContain('no normalization or unit conversion');
        expect(preview.warnings?.some((warning) => warning.includes('runtime'))).toBe(true);
        expect(preview.warnings?.some((warning) => warning.includes('openmc'))).toBe(true);
        expect(preview.provenance?.nukeNotebook).toMatchObject({
            schemaVersion: 1,
            recipeId: 'openmc.statepoint',
            recipeVersion: '1.0.0',
            artifact: { relativePath: '../run/statepoint.100.h5', kind: 'openmc.statepoint' },
            packages: ['openmc', 'numpy']
        });
        expect(JSON.stringify(preview.provenance)).not.toContain(root);
    });

    it('uses actual loaded statepoint metadata, tallies, filters and a compatible tally plot when known', async () => {
        const root = makeDir();
        const statepointPath = path.join(root, 'statepoint.100.h5');
        writeFileSync(statepointPath, 'synthetic statepoint placeholder');
        const fullInfo = {
            file: statepointPath,
            runMode: 'eigenvalue',
            nBatches: 100,
            nInactive: 20,
            generationsPerBatch: 50,
            nParticles: 1000,
            energyMode: 'continuous-energy',
            version: '0.15.3',
            kCombined: [1.004, 0.0002],
            tallies: []
        };
        const tally = {
            id: 1,
            name: 'flux spectrum',
            scores: ['flux'],
            nuclides: ['total'],
            filters: [{ type: 'energy', bins: 5 }],
            hasMesh: false
        };
        const openmcService = {
            getCurrentStatepoint: () => ({
                file: statepointPath,
                batches: 100,
                generationsPerBatch: 50,
                kEff: 1.004,
                kEffStd: 0.0002,
                nTallies: 1,
                tallyIds: [1]
            }),
            getCurrentStatepointFull: () => fullInfo,
            getCurrentTallies: () => [tally]
        };
        const preview = await registeredRecipe(openmcService).preview({
            artifact: makeArtifact(statepointPath),
            workspaceRoot: root,
            notebookUri: URI.fromFilePath(path.join(root, 'analysis.ipynb')).toString()
        });
        expect(preview.dependencies).toEqual(['openmc', 'numpy', 'matplotlib']);
        expect(preview.cells).toHaveLength(5);
        const markdown = preview.cells[0].source;
        expect(markdown).toContain('eigenvalue');
        expect(markdown).toContain('100');
        expect(markdown).toContain('flux spectrum');
        expect(markdown).toContain('bins=5');
        expect(markdown).toContain('1.004');
        expect(markdown).toContain('0.0002');
        expect(markdown).toContain('No normalization');
        const plotCell = preview.cells[4].source;
        expect(plotCell).toContain('TALLY_ID = 1');
        expect(plotCell).toContain('SCORE = "flux"');
        expect(plotCell).toContain('NUCLIDE = "total"');
        expect(plotCell).toContain('tally.get_values');
        expect(preview.provenance?.nukeNotebook).toMatchObject({
            metadataSource: 'loaded',
            runMode: 'eigenvalue',
            tallyIds: [1]
        });
        expect(preview.warnings ?? []).toEqual([]);
    });

    it('can read the active dataset summary through the optional Visualizer capability without loading a file', async () => {
        const root = makeDir();
        const statepointPath = path.join(root, 'statepoint.20.h5');
        writeFileSync(statepointPath, 'synthetic statepoint placeholder');
        let invokedInput: unknown;
        let invokedId = '';
        const contribution = makeRecipe(fakeFileService());
        Object.assign(contribution, {
            capabilityRegistry: {
                ready: Promise.resolve(),
                get: (id: string) => {
                    if (id !== 'nuke.viz.summarizeStatepoint') {
                        return undefined;
                    }
                    return {
                        invoke: async (input: unknown) => {
                            invokedId = id;
                            invokedInput = input;
                            return {
                                ok: true,
                                data: {
                                    file: statepointPath,
                                    batches: 20,
                                    generationsPerBatch: 10,
                                    kEff: 1.01,
                                    kEffStd: 0.001,
                                    tallies: [{ id: 7, name: 'heating map', scores: ['heating'], nuclides: ['total'], hasMesh: true }]
                                }
                            };
                        }
                    };
                }
            },
            capabilityContext: {
                getContext: async () => ({ workspaceRoots: [root], activeDataset: statepointPath })
            }
        });
        let recipe: NukeAnalysisRecipe | undefined;
        contribution.registerAnalysisRecipes({
            register(value: NukeAnalysisRecipe) {
                recipe = value;
            }
        } as never);
        const preview = await recipe!.preview({ artifact: makeArtifact(statepointPath), workspaceRoot: root });
        expect(invokedId).toBe('nuke.viz.summarizeStatepoint');
        expect(invokedInput).toEqual({});
        expect(preview.cells).toHaveLength(4);
        expect(preview.cells[0].source).toContain('heating map');
        expect(preview.dependencies).toEqual(['openmc', 'numpy']);
        expect(preview.provenance?.nukeNotebook).toMatchObject({ metadataSource: 'capability', tallyIds: [7] });
        expect(preview.warnings?.some((warning) => warning.includes('No non-mesh tally'))).toBe(true);
    });

    it('warns about an unsaved notebook with an editable workspace-relative placeholder', async () => {
        const root = makeDir();
        const statepointPath = path.join(root, 'statepoint.10.h5');
        writeFileSync(statepointPath, 'synthetic statepoint placeholder');
        const preview = await registeredRecipe().preview({ artifact: makeArtifact(statepointPath), workspaceRoot: root });
        expect(preview.cells[1].source).toContain('SP_PATH = Path("statepoint.10.h5")');
        expect(preview.warnings?.some((warning) => warning.includes('unsaved'))).toBe(true);
    });

    it('rejects missing files, geometry .h5m files and changed fingerprints', async () => {
        const root = makeDir();
        const recipe = registeredRecipe();
        await expect(recipe.preview({ artifact: makeArtifact(path.join(root, 'missing.h5')), workspaceRoot: root })).rejects.toThrow(
            'could not be found'
        );
        const h5m = path.join(root, 'model.h5m');
        writeFileSync(h5m, 'synthetic');
        await expect(recipe.preview({ artifact: makeArtifact(h5m), workspaceRoot: root })).rejects.toThrow('.h5');
        const statepointPath = path.join(root, 'statepoint.1.h5');
        writeFileSync(statepointPath, 'one');
        const artifact = makeArtifact(statepointPath);
        const preview = await recipe.preview({ artifact, workspaceRoot: root });
        expect(await recipe.revalidate?.(artifact, preview)).toBe(true);
        writeFileSync(statepointPath, 'two-longer');
        expect(await recipe.revalidate?.(artifact, preview)).toBe(false);
        expect(openmcArtifactRevision(statLike(statepointPath))).toEqual(expect.any(String));
        expect(
            notebookRelativeArtifactPath(artifact.uri, root, URI.fromFilePath(path.join(root, 'demo.ipynb')).toString()).relativePath
        ).toBe('statepoint.1.h5');
    });

    it('offers the loaded current statepoint and inserts it without running OpenMC', async () => {
        const root = makeDir();
        const statepointPath = path.join(root, 'statepoint.100.h5');
        writeFileSync(statepointPath, 'synthetic statepoint placeholder');
        const commands = {
            getCommand: vi.fn((): unknown => ({ id: 'nuke.notebook.insertAnalysis' })),
            executeCommand: vi.fn(async () => ({ status: 'inserted' }))
        };
        const messageService = { info: vi.fn(async () => undefined), warn: vi.fn(async () => undefined) };
        const quickPickService = {
            show: vi.fn(async (items: Array<{ value: string }>) => items[0])
        };
        const fileDialogService = { showOpenDialog: vi.fn() };
        const contribution = new OpenMCNotebookCommandContribution();
        Object.assign(contribution, {
            commands,
            messageService,
            quickPickService,
            fileDialogService,
            fileService: fakeFileService(),
            workspaceService: { tryGetRoots: () => [{ resource: URI.fromFilePath(root) }] },
            openmcService: {
                getCurrentStatepoint: () => ({ file: statepointPath })
            }
        });
        const result = await contribution.analyzeStatepointInNotebook();
        expect(result.ok).toBe(true);
        expect(quickPickService.show).toHaveBeenCalledTimes(1);
        expect(fileDialogService.showOpenDialog).not.toHaveBeenCalled();
        expect(commands.executeCommand).toHaveBeenCalledWith('nuke.notebook.insertAnalysis', {
            recipeId: 'openmc.statepoint',
            artifact: expect.objectContaining({
                uri: URI.fromFilePath(statepointPath).toString(),
                kind: 'openmc.statepoint',
                displayName: 'statepoint.100.h5',
                size: statSync(statepointPath).size,
                revision: expect.any(String)
            })
        });
        expect(OPENMC_ANALYZE_STATEPOINT_COMMAND.id).toBe(OPENMC_ANALYZE_STATEPOINT_COMMAND_ID);
        expect(OPENMC_ANALYZE_STATEPOINT_COMMAND.label).toBe('OpenMC: Analyze Statepoint in Notebook');
    });

    it('browses for a statepoint when the current statepoint is absent or another file is chosen', async () => {
        const root = makeDir();
        const statepointPath = path.join(root, 'chosen.h5');
        writeFileSync(statepointPath, 'synthetic statepoint placeholder');
        const commands = {
            getCommand: vi.fn((): unknown => ({ id: 'nuke.notebook.insertAnalysis' })),
            executeCommand: vi.fn(async () => ({ status: 'inserted' }))
        };
        const messageService = { info: vi.fn(async () => undefined), warn: vi.fn(async () => undefined) };
        const quickPickService = {
            show: vi.fn(async (items: Array<{ value: string }>) => items.find((item) => item.value === '__browse__'))
        };
        const fileDialogService = { showOpenDialog: vi.fn(async () => URI.fromFilePath(statepointPath)) };
        const contribution = new OpenMCNotebookCommandContribution();
        Object.assign(contribution, {
            commands,
            messageService,
            quickPickService,
            fileDialogService,
            fileService: fakeFileService(),
            workspaceService: { tryGetRoots: () => [{ resource: URI.fromFilePath(root) }] },
            openmcService: { getCurrentStatepoint: () => ({ file: path.join(root, 'missing.h5') }) }
        });
        // The missing current file is not offered; the dialog opens directly.
        const result = await contribution.analyzeStatepointInNotebook();
        expect(result.ok).toBe(true);
        expect(quickPickService.show).not.toHaveBeenCalled();
        expect(fileDialogService.showOpenDialog).toHaveBeenCalledTimes(1);
        expect(commands.executeCommand).toHaveBeenCalledWith(
            'nuke.notebook.insertAnalysis',
            expect.objectContaining({ recipeId: 'openmc.statepoint', artifact: expect.objectContaining({ displayName: 'chosen.h5' }) })
        );
    });

    it('resolves the same validated statepoint artifact descriptor as the direct command', async () => {
        const root = makeDir();
        const statepointPath = path.join(root, 'statepoint.100.h5');
        writeFileSync(statepointPath, 'synthetic statepoint placeholder');
        const fileService = fakeFileService();
        const commands = {
            getCommand: vi.fn((): unknown => ({ id: 'nuke.notebook.insertAnalysis' })),
            executeCommand: vi.fn(async () => ({ status: 'inserted' }))
        };
        const contribution = new OpenMCNotebookCommandContribution();
        Object.assign(contribution, {
            commands,
            messageService: { info: vi.fn(async () => undefined), warn: vi.fn(async () => undefined) },
            quickPickService: { show: vi.fn() },
            fileDialogService: { showOpenDialog: vi.fn(async () => URI.fromFilePath(statepointPath)) },
            fileService,
            workspaceService: { tryGetRoots: () => [{ resource: URI.fromFilePath(root) }] },
            openmcService: { getCurrentStatepoint: () => null }
        });
        expect((await contribution.analyzeStatepointInNotebook()).ok).toBe(true);
        const directArtifact = (commands.executeCommand.mock.calls[0] as unknown as [string, { artifact: unknown }])[1].artifact;
        const recipe = registeredRecipeWithFileService(fileService);
        const resolved = await recipe.resolveArtifact!({
            uri: URI.fromFilePath(statepointPath).toString(),
            displayName: 'statepoint.100.h5'
        });
        expect(resolved).toEqual(directArtifact);
        expect(resolved).toEqual({
            uri: URI.fromFilePath(statepointPath).normalizePath().toString(),
            kind: OPENMC_STATEPOINT_ARTIFACT_KIND,
            displayName: 'statepoint.100.h5',
            size: statSync(statepointPath).size,
            revision: expect.any(String)
        });
        const lastResolveCall = fileService.resolve.mock.calls[fileService.resolve.mock.calls.length - 1] as unknown as
            [URI, { resolveMetadata?: boolean }?] | undefined;
        expect(lastResolveCall?.[0].toString()).toBe(URI.fromFilePath(statepointPath).normalizePath().toString());
        expect(lastResolveCall?.[1]).toEqual({ resolveMetadata: true });
    });

    it('rejects unsupported, geometry, missing, symlinked, non-file, and non-file-URI selections in the resolver', async () => {
        const root = makeDir();
        const statepointPath = path.join(root, 'statepoint.1.h5');
        writeFileSync(statepointPath, 'synthetic statepoint placeholder');
        const h5m = path.join(root, 'model.h5m');
        writeFileSync(h5m, 'synthetic geometry');
        const text = path.join(root, 'notes.txt');
        writeFileSync(text, 'notes');
        const missingPath = path.join(root, 'missing.h5');
        const recipe = registeredRecipe();
        await expect(recipe.resolveArtifact!({ uri: URI.fromFilePath(h5m).toString() })).rejects.toThrow('.h5m geometry');
        await expect(recipe.resolveArtifact!({ uri: URI.fromFilePath(text).toString() })).rejects.toThrow('.h5');
        await expect(recipe.resolveArtifact!({ uri: URI.fromFilePath(missingPath).toString() })).rejects.toThrow('could not be found');
        await expect(recipe.resolveArtifact!({ uri: 'https://example.com/statepoint.h5' })).rejects.toThrow(
            'Choose a workspace statepoint'
        );
        await expect(recipe.resolveArtifact!({ uri: 'not a uri' })).rejects.toThrow('Choose a workspace statepoint');
        await expect(recipe.resolveArtifact!({ uri: '' })).rejects.toThrow('Choose a workspace statepoint');

        const symlinkService = fakeFileService();
        symlinkService.resolve.mockImplementation(async (uri: URI) => ({ ...statLike(uri.path.toString()), isSymbolicLink: true }));
        await expect(
            registeredRecipeWithFileService(symlinkService).resolveArtifact!({ uri: URI.fromFilePath(statepointPath).toString() })
        ).rejects.toThrow('regular workspace file');

        const directoryPath = path.join(root, 'folder.h5');
        mkdirSync(directoryPath);
        await expect(recipe.resolveArtifact!({ uri: URI.fromFilePath(directoryPath).toString() })).rejects.toThrow(
            'regular workspace file'
        );

        const nonFileService = fakeFileService();
        nonFileService.resolve.mockImplementation(async (uri: URI) => ({
            ...statLike(uri.path.toString()),
            isFile: false,
            isDirectory: false
        }));
        await expect(
            registeredRecipeWithFileService(nonFileService).resolveArtifact!({ uri: URI.fromFilePath(statepointPath).toString() })
        ).rejects.toThrow('regular workspace file');
    });

    it('rejects resolver calls when file access is unavailable', async () => {
        const root = makeDir();
        const statepointPath = path.join(root, 'statepoint.1.h5');
        writeFileSync(statepointPath, 'synthetic statepoint placeholder');
        const contribution = new OpenMCNotebookRecipeContribution();
        let recipe: NukeAnalysisRecipe | undefined;
        contribution.registerAnalysisRecipes({
            register(value: NukeAnalysisRecipe) {
                recipe = value;
            }
        } as never);
        await expect(recipe!.resolveArtifact!({ uri: URI.fromFilePath(statepointPath).toString() })).rejects.toThrow(
            'file access is unavailable'
        );
    });

    it('does nothing without Nuke Notebook and rejects unsupported or outside-workspace selections', async () => {
        const root = makeDir();
        const outside = makeDir();
        const outsideH5 = path.join(outside, 'statepoint.1.h5');
        writeFileSync(outsideH5, 'outside');
        const h5m = path.join(root, 'model.h5m');
        writeFileSync(h5m, 'geometry');
        const commands = {
            getCommand: vi.fn((): unknown => undefined),
            executeCommand: vi.fn(async () => undefined)
        };
        const messageService = { info: vi.fn(async () => undefined), warn: vi.fn(async () => undefined) };
        const quickPickService = { show: vi.fn() };
        const fileDialogService = { showOpenDialog: vi.fn() };
        const contribution = new OpenMCNotebookCommandContribution();
        Object.assign(contribution, {
            commands,
            messageService,
            quickPickService,
            fileDialogService,
            fileService: fakeFileService(),
            workspaceService: { tryGetRoots: () => [{ resource: URI.fromFilePath(root) }] },
            openmcService: { getCurrentStatepoint: () => null }
        });
        const unavailable = await contribution.analyzeStatepointInNotebook();
        expect(unavailable.status).toBe('unavailable');
        expect(messageService.info).toHaveBeenCalled();
        expect(fileDialogService.showOpenDialog).not.toHaveBeenCalled();

        commands.getCommand.mockReturnValue({ id: 'nuke.notebook.insertAnalysis' });
        fileDialogService.showOpenDialog.mockResolvedValue(URI.fromFilePath(outsideH5));
        expect((await contribution.analyzeStatepointInNotebook()).status).toBe('error');
        fileDialogService.showOpenDialog.mockResolvedValue(URI.fromFilePath(h5m));
        expect((await contribution.analyzeStatepointInNotebook()).status).toBe('error');
        expect(commands.executeCommand).not.toHaveBeenCalled();
    });
});
