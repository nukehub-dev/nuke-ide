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
//    and/or other materials distributed with the distribution.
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
    OPENFOAM_ANALYZE_RUN_COMMAND,
    OPENFOAM_ANALYZE_RUN_COMMAND_ID,
    OPENFOAM_MONITOR_ARTIFACT_KIND,
    OPENFOAM_MONITOR_PREVIEW_MAX_BYTES,
    OPENFOAM_MONITOR_RECIPE_ID,
    OPENFOAM_MONITOR_RECIPE_VERSION,
    OpenFOAMNotebookCommandContribution,
    OpenFOAMNotebookRecipeContribution,
    notebookRelativeArtifactPath,
    openfoamArtifactRevision
} from './openfoam-notebook-recipes';

const tempDirs: string[] = [];

function makeDir(): string {
    const dir = mkdtempSync(path.join(tmpdir(), 'openfoam-notebook-'));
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
        readFile: vi.fn(async (uri: URI) => {
            const filePath = uri.path.toString();
            return { value: { toString: () => readFileSync(filePath, 'utf8') } };
        })
    };
}

function makeRecipe(fileService: ReturnType<typeof fakeFileService> = fakeFileService()): OpenFOAMNotebookRecipeContribution {
    const contribution = new OpenFOAMNotebookRecipeContribution();
    Object.assign(contribution, { fileService });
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
    const contribution = new OpenFOAMNotebookCommandContribution();
    Object.assign(contribution, {
        commands,
        messageService,
        fileDialogService,
        fileService,
        workspaceService: { tryGetRoots: () => [{ resource: URI.fromFilePath(root) }] }
    });
    return { contribution, commands, messageService, fileDialogService };
}

function makeArtifact(filePath: string, overrides: Partial<{ revision: string; size: number; kind: string }> = {}) {
    return {
        uri: URI.fromFilePath(filePath).toString(),
        kind: OPENFOAM_MONITOR_ARTIFACT_KIND,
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

describe('OpenFOAM notebook recipes', () => {
    it('registers the reviewed monitored-series recipe with the stable id, version and kind', () => {
        const recipe = registeredRecipe();
        expect(recipe.id).toBe(OPENFOAM_MONITOR_RECIPE_ID);
        expect(recipe.id).toBe('openfoam.monitor-series');
        expect(recipe.version).toBe(OPENFOAM_MONITOR_RECIPE_VERSION);
        expect(recipe.label).toBe('OpenFOAM Monitored Series');
        expect(recipe.ownerExtension).toBe('openfoam-studio');
        expect(recipe.canHandle({ uri: 'file:///workspace/monitor.json', kind: 'openfoam.monitorSeries' })).toBe(true);
        expect(recipe.canHandle({ uri: 'file:///workspace/monitor.csv', kind: 'openfoam.monitorSeries' })).toBe(true);
        expect(recipe.canHandle({ uri: 'file:///workspace/monitor.txt', kind: 'openfoam.monitorSeries' })).toBe(false);
        expect(recipe.canHandle({ uri: 'file:///workspace/monitor.json', kind: 'other' })).toBe(false);
    });

    it('previews a real temporary monitor CSV with actual columns and no invented units', async () => {
        const root = makeDir();
        mkdirSync(path.join(root, 'runs'));
        mkdirSync(path.join(root, 'analysis'));
        const csvPath = path.join(root, 'runs', 'residuals.csv');
        writeFileSync(csvPath, 'time,residual,Courant\n0,0.1,0.5\n1,0.01,0.25\n2,0.001,0.125\n');
        const request: NukeAnalysisRecipePreviewRequest = {
            artifact: makeArtifact(csvPath),
            workspaceRoot: root,
            notebookUri: URI.fromFilePath(path.join(root, 'analysis', 'demo.ipynb')).toString()
        };
        const preview = await registeredRecipe().preview(request);
        expect(preview.recipeId).toBe('openfoam.monitor-series');
        expect(preview.recipeVersion).toBe('1.0.0');
        expect(preview.dependencies).toEqual(['matplotlib']);
        expect(preview.cells).toHaveLength(4);
        const markdown = preview.cells[0].source;
        expect(markdown).toContain('# OpenFOAM Monitored Series Review');
        expect(markdown).toContain('../runs/residuals.csv');
        expect(markdown).toContain('time');
        expect(markdown).toContain('residual');
        expect(markdown).toContain('Courant');
        expect(markdown).toContain('does not require OpenFOAM or the solver');
        expect(markdown).toContain('Data completeness');
        expect(markdown).toContain('not inferred');
        expect(preview.warnings?.some((warning) => warning.includes('CSV monitor artifacts carry column names only'))).toBe(true);
        const allCells = preview.cells.map((cell) => cell.source).join('\n');
        expect(allCells).not.toContain(root);
        expect(allCells).not.toContain('file://');
        expect(allCells).toContain('SERIES_PATH = Path("../runs/residuals.csv")');
        expect(allCells).toContain('X_COLUMN = "time"');
        expect(allCells).toContain('Y_COLUMNS = ["residual", "Courant"]');
        expect(allCells).toContain('import csv');
        expect(allCells.toLowerCase()).toContain('does not require openfoam');
        expect(preview.provenance?.nukeNotebook).toMatchObject({
            schemaVersion: 1,
            recipeId: 'openfoam.monitor-series',
            recipeVersion: '1.0.0',
            artifact: { relativePath: '../runs/residuals.csv', kind: 'openfoam.monitorSeries' },
            completeness: 'unknown',
            packages: ['matplotlib']
        });
        expect(JSON.stringify(preview.provenance)).not.toContain(root);
    });

    it('preserves simple JSON metadata context and plots actual numeric fields', async () => {
        const root = makeDir();
        const jsonPath = path.join(root, 'pressure-series.json');
        writeFileSync(
            jsonPath,
            JSON.stringify({
                metadata: {
                    variable: 'p',
                    region: 'inlet',
                    units: 'Pa',
                    convergence: 'residual < 1e-6'
                },
                series: {
                    iteration: [1, 2, 3],
                    p: [101325, 101320, 101310],
                    note: ['a', 'b', 'c']
                }
            })
        );
        const preview = await registeredRecipe().preview({
            artifact: makeArtifact(jsonPath),
            workspaceRoot: root,
            notebookUri: URI.fromFilePath(path.join(root, 'analysis.ipynb')).toString()
        });
        expect(preview.dependencies).toEqual(['matplotlib']);
        const markdown = preview.cells[0].source;
        expect(markdown).toContain('Variable: p');
        expect(markdown).toContain('Region: inlet');
        expect(markdown).toContain('Units: Pa');
        expect(markdown).toContain('Convergence context: residual < 1e-6');
        expect(markdown).toContain('iteration');
        expect(markdown).toContain('p');
        const allCells = preview.cells.map((cell) => cell.source).join('\n');
        expect(allCells).toContain('X_FIELD = "iteration"');
        expect(allCells).toContain('Y_FIELDS = ["p"]');
        expect(allCells).toContain('json.loads');
        expect(preview.provenance?.nukeNotebook).toMatchObject({
            completeness: 'unknown',
            context: { variable: 'p', region: 'inlet', units: 'Pa', convergence: 'residual < 1e-6' },
            packages: ['matplotlib']
        });
        expect(preview.warnings ?? []).toEqual([]);
    });

    it('labels incomplete OpenFOAM history pages and preserves actual series context', async () => {
        const root = makeDir();
        const jsonPath = path.join(root, 'history.json');
        writeFileSync(
            jsonPath,
            JSON.stringify({
                success: true,
                timeUnit: 's',
                coverage: { state: 'incomplete', reason: 'more-available', detail: 'log still growing' },
                series: [
                    {
                        series: {
                            kind: 'residual',
                            quantity: 'Ux',
                            region: 'fluid',
                            unit: '1',
                            timeUnit: 's',
                            basis: 'final'
                        },
                        samples: [
                            { value: 0.1, time: '0', timeValue: 0, step: 1 },
                            { value: 0.01, time: '1', timeValue: 1, step: 2 }
                        ]
                    }
                ]
            })
        );
        const preview = await registeredRecipe().preview({ artifact: makeArtifact(jsonPath), workspaceRoot: root });
        expect(preview.dependencies).toEqual(['matplotlib']);
        expect(preview.cells).toHaveLength(4);
        const markdown = preview.cells[0].source;
        expect(markdown).toContain('incomplete');
        expect(markdown).toContain('more-available');
        expect(markdown).toContain('kind=residual');
        expect(markdown).toContain('quantity=Ux');
        expect(markdown).toContain('region=fluid');
        expect(markdown).toContain('unit=1');
        expect(markdown).toContain('timeUnit=s');
        expect(markdown).toContain('basis=final');
        expect(markdown).toContain('samples=2');
        expect(preview.warnings?.some((warning) => warning.includes('labelled incomplete'))).toBe(true);
        const plot = preview.cells[3].source;
        expect(plot).toContain('SERIES_INDEX = 0');
        expect(plot).toContain('SERIES_LABEL = "Ux (1)"');
        expect(plot).toContain('X_LABEL = "timeValue (s)"');
        expect(plot).toContain('samples');
        expect(preview.provenance?.nukeNotebook).toMatchObject({
            completeness: 'incomplete',
            series: [{ index: 0, label: 'residual Ux (fluid)', samples: 2 }]
        });
    });

    it('omits the plot cell for a CSV with fewer than two numeric columns and warns', async () => {
        const root = makeDir();
        const csvPath = path.join(root, 'single.csv');
        writeFileSync(csvPath, 'label,value\na,1\nb,2\n');
        const preview = await registeredRecipe().preview({ artifact: makeArtifact(csvPath), workspaceRoot: root });
        expect(preview.cells).toHaveLength(3);
        expect(preview.dependencies).toEqual([]);
        expect(preview.warnings?.some((warning) => warning.includes('Fewer than two numeric columns'))).toBe(true);
    });

    it('rejects missing, empty, invalid JSON and oversized artifacts', async () => {
        const root = makeDir();
        const recipe = registeredRecipe();
        await expect(recipe.preview({ artifact: makeArtifact(path.join(root, 'missing.json')), workspaceRoot: root })).rejects.toThrow(
            'could not be found'
        );
        const empty = path.join(root, 'empty.csv');
        writeFileSync(empty, '  \n');
        await expect(recipe.preview({ artifact: makeArtifact(empty), workspaceRoot: root })).rejects.toThrow('empty');
        const invalid = path.join(root, 'invalid.json');
        writeFileSync(invalid, '{not json');
        await expect(recipe.preview({ artifact: makeArtifact(invalid), workspaceRoot: root })).rejects.toThrow('not valid JSON');
        const noSeries = path.join(root, 'no-series.json');
        writeFileSync(noSeries, JSON.stringify({ metadata: { variable: 'p' } }));
        await expect(recipe.preview({ artifact: makeArtifact(noSeries), workspaceRoot: root })).rejects.toThrow('series or column table');
        const huge = path.join(root, 'huge.csv');
        writeFileSync(huge, `time,value\n${'0,1\n'.repeat(300_000)}`);
        await expect(recipe.preview({ artifact: makeArtifact(huge), workspaceRoot: root })).rejects.toThrow('preview limit');
    });

    it('revalidates against the artifact fingerprint and reports an unsaved-notebook placeholder', async () => {
        const root = makeDir();
        const csvPath = path.join(root, 'monitor.csv');
        writeFileSync(csvPath, 'time,value\n0,1\n1,2\n');
        const recipe = registeredRecipe();
        const artifact = makeArtifact(csvPath);
        const preview = await recipe.preview({ artifact, workspaceRoot: root });
        expect(preview.cells[1].source).toContain('SERIES_PATH = Path("monitor.csv")');
        expect(preview.warnings?.some((warning) => warning.includes('unsaved'))).toBe(true);
        expect(await recipe.revalidate?.(artifact, preview)).toBe(true);
        writeFileSync(csvPath, 'time,value\n0,1\n1,2\n2,3\n');
        expect(await recipe.revalidate?.(artifact, preview)).toBe(false);
        expect(openfoamArtifactRevision(statLike(csvPath))).toEqual(expect.any(String));
        expect(
            notebookRelativeArtifactPath(artifact.uri, root, URI.fromFilePath(path.join(root, 'demo.ipynb')).toString()).relativePath
        ).toBe('monitor.csv');
    });

    it('inserts an explicit monitor artifact through nuke.notebook.insertAnalysis without starting a solver', async () => {
        const root = makeDir();
        const jsonPath = path.join(root, 'monitor.json');
        writeFileSync(jsonPath, JSON.stringify({ metadata: { variable: 'p' }, series: { time: [0, 1], p: [1, 2] } }));
        const commands = {
            getCommand: vi.fn((): unknown => ({ id: 'nuke.notebook.insertAnalysis' })),
            executeCommand: vi.fn(async () => ({ status: 'inserted' }))
        };
        const messageService = { info: vi.fn(async () => undefined), warn: vi.fn(async () => undefined) };
        const fileDialogService = { showOpenDialog: vi.fn(async () => URI.fromFilePath(jsonPath)) };
        const contribution = new OpenFOAMNotebookCommandContribution();
        Object.assign(contribution, {
            commands,
            messageService,
            fileDialogService,
            fileService: fakeFileService(),
            workspaceService: { tryGetRoots: () => [{ resource: URI.fromFilePath(root) }] }
        });
        const result = await contribution.analyzeRunInNotebook();
        expect(result.ok).toBe(true);
        expect(commands.executeCommand).toHaveBeenCalledWith('nuke.notebook.insertAnalysis', {
            recipeId: 'openfoam.monitor-series',
            artifact: expect.objectContaining({
                uri: URI.fromFilePath(jsonPath).toString(),
                kind: 'openfoam.monitorSeries',
                displayName: 'monitor.json',
                size: statSync(jsonPath).size,
                revision: expect.any(String)
            })
        });
        expect(OPENFOAM_ANALYZE_RUN_COMMAND.id).toBe(OPENFOAM_ANALYZE_RUN_COMMAND_ID);
        expect(OPENFOAM_ANALYZE_RUN_COMMAND.label).toBe('OpenFOAM: Analyze Run Series in Notebook');
    });

    it('resolves the same validated artifact as the direct command for valid JSON and CSV selections', async () => {
        const root = makeDir();
        const cases = [
            { file: 'monitor.json', content: JSON.stringify({ series: { time: [0, 1], p: [1, 2] } }) },
            { file: 'monitor.csv', content: 'time,value\n0,1\n1,2\n' }
        ];
        for (const entry of cases) {
            const targetPath = path.join(root, entry.file);
            writeFileSync(targetPath, entry.content);
            const selectedUri = new URI(`file://${root}/./${entry.file}`);
            const fileService = fakeFileService();
            const recipe = registeredRecipe(fileService);
            const resolver = recipe.resolveArtifact;
            if (!resolver) {
                throw new Error('recipe did not expose resolveArtifact');
            }
            const resolved = await resolver({ uri: selectedUri.toString(), displayName: 'ignored.json' });
            expect(resolved).toMatchObject({
                uri: URI.fromFilePath(targetPath).toString(),
                kind: OPENFOAM_MONITOR_ARTIFACT_KIND,
                displayName: entry.file,
                size: statSync(targetPath).size,
                revision: expect.any(String)
            });
            expect(resolved?.uri).not.toBe(selectedUri.toString());
            const { contribution, commands } = makeCommand(root, selectedUri, fileService);
            expect((await contribution.analyzeRunInNotebook()).ok).toBe(true);
            const [, args] = commands.executeCommand.mock.calls[0] as unknown as [string, Record<string, unknown>];
            expect(args.artifact).toStrictEqual(resolved);
        }
    });

    it('resolves only file: JSON or CSV selections and rejects invalid suffixes, non-file schemes and missing files', async () => {
        const root = makeDir();
        const recipe = registeredRecipe();
        const resolver = recipe.resolveArtifact;
        if (!resolver) {
            throw new Error('recipe did not expose resolveArtifact');
        }
        const upper = path.join(root, 'UPPER.JSON');
        writeFileSync(upper, JSON.stringify({ series: { time: [0, 1], p: [1, 2] } }));
        expect((await resolver({ uri: URI.fromFilePath(upper).toString() }))?.displayName).toBe('UPPER.JSON');
        const txt = path.join(root, 'monitor.txt');
        writeFileSync(txt, 'not a monitor artifact');
        await expect(resolver({ uri: URI.fromFilePath(txt).toString() })).rejects.toThrow('.json or .csv');
        await expect(resolver({ uri: 'https://example.com/monitor.json' })).rejects.toThrow('monitor artifact');
        await expect(resolver({ uri: '   ' })).rejects.toThrow('monitor artifact');
        await expect(resolver({ uri: URI.fromFilePath(path.join(root, 'missing.json')).toString() })).rejects.toThrow('could not be found');
    });

    it('rejects symlinked, directory and oversized resolver selections', async () => {
        const root = makeDir();
        const jsonPath = path.join(root, 'monitor.json');
        writeFileSync(jsonPath, JSON.stringify({ series: { time: [0, 1], p: [1, 2] } }));
        const fileService = fakeFileService();
        const recipe = registeredRecipe(fileService);
        const resolver = recipe.resolveArtifact;
        if (!resolver) {
            throw new Error('recipe did not expose resolveArtifact');
        }
        const baseStat = statLike(jsonPath);
        const uri = URI.fromFilePath(jsonPath).toString();
        fileService.resolve.mockResolvedValueOnce({ ...baseStat, isSymbolicLink: true });
        await expect(resolver({ uri })).rejects.toThrow('regular workspace file');
        fileService.resolve.mockResolvedValueOnce({ ...baseStat, isDirectory: true, isFile: false });
        await expect(resolver({ uri })).rejects.toThrow('regular workspace file');
        fileService.resolve.mockResolvedValueOnce({ ...baseStat, size: OPENFOAM_MONITOR_PREVIEW_MAX_BYTES + 1 });
        await expect(resolver({ uri })).rejects.toThrow('preview limit');
    });

    it('rejects resolver selections when workspace file access is unavailable', async () => {
        const root = makeDir();
        const jsonPath = path.join(root, 'monitor.json');
        writeFileSync(jsonPath, JSON.stringify({ series: { time: [0, 1], p: [1, 2] } }));
        let recipe: NukeAnalysisRecipe | undefined;
        new OpenFOAMNotebookRecipeContribution().registerAnalysisRecipes({
            register(value: NukeAnalysisRecipe) {
                recipe = value;
            }
        } as never);
        const resolver = recipe?.resolveArtifact;
        if (!resolver) {
            throw new Error('recipe did not expose resolveArtifact');
        }
        await expect(resolver({ uri: URI.fromFilePath(jsonPath).toString() })).rejects.toThrow('Workspace file access is unavailable');
    });

    it('does nothing without Nuke Notebook and rejects cancelled, unsupported or outside selections', async () => {
        const root = makeDir();
        const outside = makeDir();
        const outsideJson = path.join(outside, 'monitor.json');
        writeFileSync(outsideJson, JSON.stringify({ series: { time: [0, 1], p: [1, 2] } }));
        const txt = path.join(root, 'monitor.txt');
        writeFileSync(txt, 'not a monitor artifact');
        const commands = {
            getCommand: vi.fn((): unknown => undefined),
            executeCommand: vi.fn(async () => undefined)
        };
        const messageService = { info: vi.fn(async () => undefined), warn: vi.fn(async () => undefined) };
        const fileDialogService = { showOpenDialog: vi.fn() };
        const contribution = new OpenFOAMNotebookCommandContribution();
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

        commands.getCommand.mockReturnValue({ id: 'nuke.notebook.insertAnalysis' });
        fileDialogService.showOpenDialog.mockResolvedValue(undefined);
        expect((await contribution.analyzeRunInNotebook()).status).toBe('cancelled');
        fileDialogService.showOpenDialog.mockResolvedValue(URI.fromFilePath(outsideJson));
        expect((await contribution.analyzeRunInNotebook()).status).toBe('error');
        fileDialogService.showOpenDialog.mockResolvedValue(URI.fromFilePath(txt));
        expect((await contribution.analyzeRunInNotebook()).status).toBe('error');
        expect(commands.executeCommand).not.toHaveBeenCalled();
    });
});
