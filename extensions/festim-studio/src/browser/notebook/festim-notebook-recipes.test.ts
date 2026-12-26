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
vi.mock('@theia/filesystem/lib/browser/file-dialog', () => ({ FileDialogService: class FileDialogService {} }));
vi.mock('@theia/filesystem/lib/browser/file-service', () => ({ FileService: class FileService {} }));
vi.mock('@theia/workspace/lib/browser', () => ({ WorkspaceService: class WorkspaceService {} }));

import { URI } from '@theia/core/lib/common/uri';
import type { NukeAnalysisRecipe, NukeAnalysisRecipePreviewRequest } from 'nuke-core/lib/common/nuke-analysis-recipe-protocol';
import {
    FESTIM_ANALYZE_RUN_COMMAND,
    FESTIM_ANALYZE_RUN_COMMAND_ID,
    FESTIM_CSV_PREVIEW_MAX_BYTES,
    FESTIM_OUTPUT_CSV_ARTIFACT_KIND,
    FESTIM_OUTPUT_CSV_RECIPE_ID,
    FESTIM_OUTPUT_CSV_RECIPE_VERSION,
    FestimNotebookCommandContribution,
    FestimNotebookRecipeContribution,
    festimArtifactRevision,
    notebookRelativeArtifactPath,
    summarizeFestimCsv
} from './festim-notebook-recipes';

const tempDirs: string[] = [];

function makeDir(): string {
    const dir = mkdtempSync(path.join(tmpdir(), 'festim-notebook-'));
    tempDirs.push(dir);
    return dir;
}

function statLike(filePath: string): {
    isFile: boolean;
    isDirectory: boolean;
    isSymbolicLink: boolean;
    size: number;
    mtime: number;
    etag: string;
} {
    const stat = statSync(filePath);
    return {
        isFile: stat.isFile(),
        isDirectory: stat.isDirectory(),
        isSymbolicLink: false,
        size: stat.size,
        mtime: stat.mtimeMs,
        etag: `size-${stat.size}-mtime-${stat.mtimeMs}`
    };
}

function fakeFileService() {
    return {
        resolve: vi.fn(async (uri: URI) => {
            const filePath = uri.path.toString();
            return statLike(filePath);
        }),
        readFile: vi.fn(async (uri: URI) => {
            const filePath = uri.path.toString();
            return { value: { toString: () => readFileSync(filePath, 'utf8') } };
        })
    };
}

function makeRecipe(fileService: ReturnType<typeof fakeFileService> = fakeFileService()): FestimNotebookRecipeContribution {
    const contribution = new FestimNotebookRecipeContribution();
    (contribution as unknown as { fileService: unknown }).fileService = fileService;
    return contribution;
}

function registeredRecipe(fileService: ReturnType<typeof fakeFileService> = fakeFileService()): NukeAnalysisRecipe {
    let recipe: NukeAnalysisRecipe | undefined;
    makeRecipe(fileService).registerAnalysisRecipes({
        register(value: NukeAnalysisRecipe) {
            recipe = value;
        }
    } as never);
    if (!recipe) {
        throw new Error('recipe was not registered');
    }
    return recipe;
}

function makeCommand(root: string, selected: URI | undefined, fileService = fakeFileService()) {
    const commands = {
        getCommand: vi.fn((): unknown => ({ id: 'nuke.notebook.insertAnalysis' })),
        executeCommand: vi.fn(async () => ({ status: 'inserted' }))
    };
    const messageService = { info: vi.fn(async () => undefined), warn: vi.fn(async () => undefined) };
    const fileDialogService = { showOpenDialog: vi.fn(async () => selected) };
    const contribution = new FestimNotebookCommandContribution();
    Object.assign(contribution, {
        commands,
        messageService,
        fileDialogService,
        fileService,
        workspaceService: { tryGetRoots: () => [{ resource: URI.fromFilePath(root) }] }
    });
    return { contribution, commands, messageService, fileDialogService };
}

function makeArtifact(filePath: string, overrides: Partial<{ revision: string; size: number; displayName: string }> = {}) {
    return {
        uri: URI.fromFilePath(filePath).toString(),
        kind: FESTIM_OUTPUT_CSV_ARTIFACT_KIND,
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

describe('FESTIM notebook recipes', () => {
    it('registers the reviewed CSV recipe with the stable id, version and kind', () => {
        const recipe = registeredRecipe();
        expect(recipe.id).toBe(FESTIM_OUTPUT_CSV_RECIPE_ID);
        expect(recipe.id).toBe('festim.output-csv');
        expect(recipe.version).toBe(FESTIM_OUTPUT_CSV_RECIPE_VERSION);
        expect(recipe.label).toBe('FESTIM Results CSV');
        expect(recipe.ownerExtension).toBe('festim-studio');
        expect(recipe.canHandle({ uri: 'file:///workspace/run/out.csv', kind: FESTIM_OUTPUT_CSV_ARTIFACT_KIND })).toBe(true);
        expect(recipe.canHandle({ uri: 'file:///workspace/run/out.csv', kind: 'other' })).toBe(false);
    });

    it('previews a real temporary CSV with verified columns, relative path and no absolute paths in cells', async () => {
        const root = makeDir();
        mkdirSync(path.join(root, 'run'));
        mkdirSync(path.join(root, 'analysis'));
        const csvPath = path.join(root, 'run', 'inventory.csv');
        writeFileSync(csvPath, 'time,value,label\n0,1.0,a\n1,2.5,b\n2,4.0,c\n');
        const recipe = registeredRecipe();
        const request: NukeAnalysisRecipePreviewRequest = {
            artifact: makeArtifact(csvPath),
            workspaceRoot: root,
            notebookUri: URI.fromFilePath(path.join(root, 'analysis', 'demo.ipynb')).toString()
        };
        const preview = await recipe.preview(request);
        expect(preview.recipeId).toBe('festim.output-csv');
        expect(preview.recipeVersion).toBe('1.0.0');
        expect(preview.artifact.uri).toBe(request.artifact.uri);
        expect(preview.dependencies).toEqual(['matplotlib']);
        expect(preview.cells).toHaveLength(4);
        const markdown = preview.cells[0].source;
        expect(markdown).toContain('# FESTIM Results CSV Analysis');
        expect(markdown).toContain('../run/inventory.csv');
        expect(markdown).toContain('time');
        expect(markdown).toContain('value');
        expect(markdown).toContain('label');
        expect(markdown).toContain('no units are recorded');
        expect(markdown).toContain('Static vs rerunnable');
        const allCells = preview.cells.map((cell) => cell.source).join('\n');
        expect(allCells).not.toContain(root);
        expect(allCells).not.toContain('file://');
        expect(allCells).toContain('CSV_PATH = Path("../run/inventory.csv")');
        expect(allCells).toContain('import csv');
        expect(allCells).toContain('First sample');
        expect(allCells).toContain('Last sample');
        expect(allCells).toContain('x_index = 0');
        expect(allCells).toContain('y_index = 1');
        expect(allCells).toContain('x_label = "time"');
        expect(allCells).toContain('y_label = "value"');
        expect(preview.provenance?.nukeNotebook).toMatchObject({
            schemaVersion: 1,
            recipeId: 'festim.output-csv',
            recipeVersion: '1.0.0',
            artifact: { relativePath: '../run/inventory.csv', kind: 'festim.outputCsv' },
            packages: ['matplotlib']
        });
        expect(JSON.stringify(preview.provenance)).not.toContain(root);
        expect(preview.warnings ?? []).toEqual([]);
    });

    it('uses an editable workspace-relative placeholder and warns when the notebook is unsaved', async () => {
        const root = makeDir();
        const csvPath = path.join(root, 'inventory.csv');
        writeFileSync(csvPath, 'time,value\n0,1\n1,2\n');
        const preview = await registeredRecipe().preview({
            artifact: makeArtifact(csvPath),
            workspaceRoot: root
        });
        expect(preview.cells[0].source).toContain('inventory.csv');
        expect(preview.cells[1].source).toContain('CSV_PATH = Path("inventory.csv")');
        expect(preview.warnings?.some((warning) => warning.includes('unsaved'))).toBe(true);
    });

    it('omits the plot cell when fewer than two numeric columns are verified', async () => {
        const root = makeDir();
        const csvPath = path.join(root, 'odd.csv');
        writeFileSync(csvPath, 'name,note\nalpha,one\nbeta,two\n');
        const preview = await registeredRecipe().preview({ artifact: makeArtifact(csvPath), workspaceRoot: root });
        expect(preview.cells).toHaveLength(3);
        expect(preview.dependencies).toEqual([]);
        expect(preview.warnings?.some((warning) => warning.includes('Fewer than two numeric columns'))).toBe(true);
    });

    it('rejects missing, empty, non-CSV and oversized artifacts in preview', async () => {
        const root = makeDir();
        const recipe = registeredRecipe();
        await expect(recipe.preview({ artifact: makeArtifact(path.join(root, 'missing.csv')), workspaceRoot: root })).rejects.toThrow(
            'could not be found'
        );
        const empty = path.join(root, 'empty.csv');
        writeFileSync(empty, '   \n');
        await expect(recipe.preview({ artifact: makeArtifact(empty), workspaceRoot: root })).rejects.toThrow('empty');
        const txt = path.join(root, 'notes.txt');
        writeFileSync(txt, 'time,value\n0,1\n');
        await expect(recipe.preview({ artifact: makeArtifact(txt), workspaceRoot: root })).rejects.toThrow('.csv');
        const huge = path.join(root, 'huge.csv');
        writeFileSync(huge, `a,b\n${'1,2\n'.repeat(400_000)}`);
        await expect(recipe.preview({ artifact: makeArtifact(huge), workspaceRoot: root })).rejects.toThrow('preview limit');
    });

    it('handles quoted CSV headers and reports malformed rows without inventing values', () => {
        const summary = summarizeFestimCsv('"time (s)","heat flux",note\n0,1.5,ok\n1\n2,3.0,done\n');
        expect(summary.columns).toEqual(['time (s)', 'heat flux', 'note']);
        expect(summary.rowCount).toBe(3);
        expect(summary.numericColumns).toEqual(['time (s)', 'heat flux']);
        expect(summary.warnings.some((warning) => warning.includes('CSV data row 2'))).toBe(true);
    });

    it('revalidates against the artifact fingerprint and fails after the file changes', async () => {
        const root = makeDir();
        const csvPath = path.join(root, 'inventory.csv');
        writeFileSync(csvPath, 'time,value\n0,1\n1,2\n');
        const recipe = registeredRecipe();
        const artifact = makeArtifact(csvPath);
        const preview = await recipe.preview({ artifact, workspaceRoot: root });
        expect(await recipe.revalidate?.(artifact, preview)).toBe(true);
        writeFileSync(csvPath, 'time,value\n0,1\n1,2\n2,3\n');
        expect(await recipe.revalidate?.(artifact, preview)).toBe(false);
        const freshRevision = festimArtifactRevision(statLike(csvPath));
        expect(freshRevision).toBeDefined();
        expect(
            notebookRelativeArtifactPath(artifact.uri, root, URI.fromFilePath(path.join(root, 'demo.ipynb')).toString()).relativePath
        ).toBe('inventory.csv');
    });

    it('inserts an explicit workspace CSV through nuke.notebook.insertAnalysis', async () => {
        const root = makeDir();
        const csvPath = path.join(root, 'run.csv');
        writeFileSync(csvPath, 'time,value\n0,1\n1,2\n');
        const uri = URI.fromFilePath(csvPath);
        const commands = {
            getCommand: vi.fn((): unknown => ({ id: 'nuke.notebook.insertAnalysis' })),
            executeCommand: vi.fn(async () => ({ status: 'inserted' }))
        };
        const messageService = { info: vi.fn(async () => undefined), warn: vi.fn(async () => undefined) };
        const fileDialogService = { showOpenDialog: vi.fn(async () => uri) };
        const fileService = fakeFileService();
        const workspaceService = { tryGetRoots: () => [{ resource: URI.fromFilePath(root) }] };
        const contribution = new FestimNotebookCommandContribution();
        Object.assign(contribution, { commands, messageService, fileDialogService, fileService, workspaceService });
        const result = await contribution.analyzeRunInNotebook();
        expect(result.ok).toBe(true);
        expect(commands.executeCommand).toHaveBeenCalledTimes(1);
        const [commandId, args] = commands.executeCommand.mock.calls[0] as unknown as [string, Record<string, unknown>];
        expect(commandId).toBe('nuke.notebook.insertAnalysis');
        expect(args.recipeId).toBe('festim.output-csv');
        expect(args.artifact).toMatchObject({
            uri: uri.toString(),
            kind: 'festim.outputCsv',
            displayName: 'run.csv',
            size: statSync(csvPath).size
        });
        expect((args.artifact as Record<string, unknown>).revision).toEqual(expect.any(String));
    });

    it('does nothing when Nuke Notebook is unavailable or the picker is cancelled', async () => {
        const root = makeDir();
        const commands = {
            getCommand: vi.fn((): unknown => undefined),
            executeCommand: vi.fn(async () => undefined)
        };
        const messageService = { info: vi.fn(async () => undefined), warn: vi.fn(async () => undefined) };
        const fileDialogService = { showOpenDialog: vi.fn() };
        const contribution = new FestimNotebookCommandContribution();
        Object.assign(contribution, {
            commands,
            messageService,
            fileDialogService,
            fileService: fakeFileService(),
            workspaceService: { tryGetRoots: () => [{ resource: URI.fromFilePath(root) }] }
        });
        const unavailable = await contribution.analyzeRunInNotebook();
        expect(unavailable.status).toBe('unavailable');
        expect(messageService.info).toHaveBeenCalled();
        expect(fileDialogService.showOpenDialog).not.toHaveBeenCalled();
        expect(FESTIM_ANALYZE_RUN_COMMAND.id).toBe(FESTIM_ANALYZE_RUN_COMMAND_ID);
        expect(FESTIM_ANALYZE_RUN_COMMAND.label).toBe('FESTIM: Analyze Run CSV in Notebook');

        commands.getCommand.mockReturnValue({ id: 'nuke.notebook.insertAnalysis' });
        fileDialogService.showOpenDialog.mockResolvedValue(undefined);
        const cancelled = await contribution.analyzeRunInNotebook();
        expect(cancelled.status).toBe('cancelled');
        expect(commands.executeCommand).not.toHaveBeenCalled();
    });

    it('resolves the same validated artifact as the direct command with a normalized file URI', async () => {
        const root = makeDir();
        const csvPath = path.join(root, 'run.csv');
        writeFileSync(csvPath, 'time,value\n0,1\n1,2\n');
        const selectedUri = new URI(`file://${root}/./run.csv`);
        const fileService = fakeFileService();
        const recipe = registeredRecipe(fileService);
        const resolver = recipe.resolveArtifact;
        if (!resolver) {
            throw new Error('recipe did not expose resolveArtifact');
        }
        const resolved = await resolver({ uri: selectedUri.toString(), displayName: 'ignored.csv' });
        expect(resolved).toMatchObject({
            uri: URI.fromFilePath(csvPath).toString(),
            kind: FESTIM_OUTPUT_CSV_ARTIFACT_KIND,
            displayName: 'run.csv',
            size: statSync(csvPath).size,
            revision: expect.any(String)
        });
        expect(resolved?.uri).not.toBe(selectedUri.toString());
        const { contribution, commands } = makeCommand(root, selectedUri, fileService);
        const result = await contribution.analyzeRunInNotebook();
        expect(result.ok).toBe(true);
        const [, args] = commands.executeCommand.mock.calls[0] as unknown as [string, Record<string, unknown>];
        expect(args.artifact).toStrictEqual(resolved);
    });

    it('resolves only file: CSV selections and rejects invalid suffixes, non-file schemes and missing files', async () => {
        const root = makeDir();
        const recipe = registeredRecipe();
        const resolver = recipe.resolveArtifact;
        if (!resolver) {
            throw new Error('recipe did not expose resolveArtifact');
        }
        const upper = path.join(root, 'UPPER.CSV');
        writeFileSync(upper, 'time,value\n0,1\n');
        expect((await resolver({ uri: URI.fromFilePath(upper).toString() }))?.displayName).toBe('UPPER.CSV');
        const txt = path.join(root, 'notes.txt');
        writeFileSync(txt, 'not csv');
        await expect(resolver({ uri: URI.fromFilePath(txt).toString() })).rejects.toThrow('.csv');
        await expect(resolver({ uri: 'https://example.com/run.csv' })).rejects.toThrow('workspace CSV');
        await expect(resolver({ uri: '   ' })).rejects.toThrow('workspace CSV');
        await expect(resolver({ uri: URI.fromFilePath(path.join(root, 'missing.csv')).toString() })).rejects.toThrow('could not be found');
    });

    it('rejects symlinked, directory and oversized resolver selections', async () => {
        const root = makeDir();
        const csvPath = path.join(root, 'run.csv');
        writeFileSync(csvPath, 'time,value\n0,1\n');
        const fileService = fakeFileService();
        const recipe = registeredRecipe(fileService);
        const resolver = recipe.resolveArtifact;
        if (!resolver) {
            throw new Error('recipe did not expose resolveArtifact');
        }
        const baseStat = statLike(csvPath);
        const uri = URI.fromFilePath(csvPath).toString();
        fileService.resolve.mockResolvedValueOnce({ ...baseStat, isSymbolicLink: true });
        await expect(resolver({ uri })).rejects.toThrow('regular workspace file');
        fileService.resolve.mockResolvedValueOnce({ ...baseStat, isDirectory: true, isFile: false });
        await expect(resolver({ uri })).rejects.toThrow('regular workspace file');
        fileService.resolve.mockResolvedValueOnce({ ...baseStat, size: FESTIM_CSV_PREVIEW_MAX_BYTES + 1 });
        await expect(resolver({ uri })).rejects.toThrow('preview limit');
    });

    it('rejects resolver selections when workspace file access is unavailable', async () => {
        const root = makeDir();
        const csvPath = path.join(root, 'run.csv');
        writeFileSync(csvPath, 'time,value\n0,1\n');
        let recipe: NukeAnalysisRecipe | undefined;
        new FestimNotebookRecipeContribution().registerAnalysisRecipes({
            register(value: NukeAnalysisRecipe) {
                recipe = value;
            }
        } as never);
        const resolver = recipe?.resolveArtifact;
        if (!resolver) {
            throw new Error('recipe did not expose resolveArtifact');
        }
        await expect(resolver({ uri: URI.fromFilePath(csvPath).toString() })).rejects.toThrow('Workspace file access is unavailable');
    });

    it('rejects selections outside the workspace, non-CSV files and invalid CSV content', async () => {
        const root = makeDir();
        const outside = makeDir();
        const outsideCsv = path.join(outside, 'outside.csv');
        writeFileSync(outsideCsv, 'time,value\n0,1\n');
        const txt = path.join(root, 'file.txt');
        writeFileSync(txt, 'not csv');
        const commands = {
            getCommand: vi.fn((): unknown => ({ id: 'nuke.notebook.insertAnalysis' })),
            executeCommand: vi.fn(async () => undefined)
        };
        const messageService = { info: vi.fn(async () => undefined), warn: vi.fn(async () => undefined) };
        const fileDialogService = { showOpenDialog: vi.fn() };
        const contribution = new FestimNotebookCommandContribution();
        Object.assign(contribution, {
            commands,
            messageService,
            fileDialogService,
            fileService: fakeFileService(),
            workspaceService: { tryGetRoots: () => [{ resource: URI.fromFilePath(root) }] }
        });
        fileDialogService.showOpenDialog.mockResolvedValue(URI.fromFilePath(outsideCsv));
        expect((await contribution.analyzeRunInNotebook()).status).toBe('error');
        fileDialogService.showOpenDialog.mockResolvedValue(URI.fromFilePath(txt));
        expect((await contribution.analyzeRunInNotebook()).status).toBe('error');
        expect(commands.executeCommand).not.toHaveBeenCalled();
        await expect(
            registeredRecipe().preview({ artifact: makeArtifact(path.join(root, 'missing.csv')), workspaceRoot: root })
        ).rejects.toThrow();
    });
});
