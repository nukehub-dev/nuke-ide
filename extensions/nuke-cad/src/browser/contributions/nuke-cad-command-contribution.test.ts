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

vi.mock('@theia/core/lib/browser', () => ({ ApplicationShell: class {}, WidgetManager: class {} }));
vi.mock('@theia/core/lib/browser/quick-input', () => ({ QuickInputService: class {} }));
vi.mock('@theia/filesystem/lib/browser/file-service', () => ({ FileService: class {} }));
vi.mock('@theia/filesystem/lib/browser/file-dialog', () => ({ FileDialogService: class {} }));
vi.mock('@theia/workspace/lib/browser', () => ({ WorkspaceService: class {} }));
vi.mock('@theia/editor/lib/browser', () => ({ EditorManager: class {} }));
vi.mock('./nuke-cad-openhandler-contribution', () => ({ NukeCadOpenHandler: class {} }));
vi.mock('../document/cad-document-store', () => ({ CadDocumentStore: class {} }));
vi.mock('../widgets/cad-viewport/cad-viewport-widget', () => ({
    CadViewportWidget: class CadViewportWidget {
        static readonly ID = 'nuke-cad-viewport';
    }
}));
vi.mock('../widgets/outline-panel/outline-panel-widget', () => ({
    CadOutlinePanelWidget: class CadOutlinePanelWidget {
        static readonly ID = 'nuke-cad-outline';
    }
}));
vi.mock('../widgets/feature-tree/feature-tree-widget', () => ({
    CadFeatureTreeWidget: class CadFeatureTreeWidget {
        static readonly ID = 'nuke-cad-feature-tree';
    }
}));
vi.mock('../widgets/bom-panel/bom-panel', () => ({ CadBomPanelWidget: class CadBomPanelWidget {} }));
vi.mock('../widgets/review-panel/review-panel-widget', () => ({ CadReviewPanelWidget: class CadReviewPanelWidget {} }));
vi.mock('../widgets/drawing-sheet/drawing-sheet-widget', () => ({ DrawingSheetWidget: class DrawingSheetWidget {} }));
vi.mock('../widgets/fem-panel/fem-panel-widget', () => ({ FemPanelWidget: class FemPanelWidget {} }));
vi.mock('../widgets/foam-panel/foam-panel-widget', () => ({ FoamPanelWidget: class FoamPanelWidget {} }));
vi.mock('../mesh/festim-mesh-export-service', () => ({ FestimMeshExportService: class FestimMeshExportService {} }));

import { URI } from '@theia/core/lib/common/uri';
import type { CommandRegistry } from '@theia/core/lib/common/command';
import type {
    GeometryBuildResult,
    MicrostructureGenerateRequest,
    MicrostructureGenerateResult,
    SandboxedScriptBuildRequest
} from '../../common/nuke-cad-protocol';
import type { FestimMeshExportRequest, FestimMeshExportResult } from '../mesh/festim-mesh-export-service';
import type { WorkspaceService } from '@theia/workspace/lib/browser';
import type { CadModel, NukeCadStateManager } from '../state/nuke-cad-state-manager';
import { NukeCadCommands } from '../commands';
import { NukeCadCommandContribution, type CadSelectRegionsArgs, type CadSelectRegionsResult } from './nuke-cad-command-contribution';

const WORKSPACE = '/workspace/project';
const SCRIPT_PATH = `${WORKSPACE}/pincell_model.py`;

const BUILD_RESULT: GeometryBuildResult = {
    success: true,
    solidCount: 1,
    faceCount: 6,
    triangleCount: 12,
    boundingBox: { min: [0, 0, 0], max: [2, 2, 2] }
};

const SANDBOX_RESULT = {
    success: true,
    solidCount: 1,
    faceCount: 6,
    triangleCount: 12,
    boundingBox: { min: [0, 0, 0] as [number, number, number], max: [2, 2, 2] as [number, number, number] },
    tessPath: `${WORKSPACE}/sandbox/model.tess.json`,
    durationMs: 100,
    exitCode: 0
};

const MICROSTRUCTURE_RESULT: MicrostructureGenerateResult = {
    success: true,
    name: 'microstructure-6g-seed7',
    outputDirectory: `${WORKSPACE}/microstructures`,
    reportPath: `${WORKSPACE}/microstructures/microstructure-6g-seed7.microstructure.json`,
    grainCount: 6,
    requestedGrainCount: 6,
    grainBoundaryCount: 1,
    volumeTags: { grain: 1, grain_boundary: 2 },
    facetTags: { left: 1, right: 2 },
    skippedGrains: [],
    warnings: []
};

interface Harness {
    contribution: NukeCadCommandContribution;
    handlers: Map<string, { execute: (...args: unknown[]) => unknown }>;
    backendService: {
        buildGeometry: ReturnType<typeof vi.fn>;
        buildSandboxedScript: ReturnType<typeof vi.fn>;
        getScriptSandboxStatus: ReturnType<typeof vi.fn>;
        generateMicrostructure: ReturnType<typeof vi.fn>;
    };
    stateManager: NukeCadStateManager & { setModel: ReturnType<typeof vi.fn>; setSelection: ReturnType<typeof vi.fn> };
    messageService: { info: ReturnType<typeof vi.fn>; warn: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };
    fileService: { createFolder: ReturnType<typeof vi.fn> };
    openHandler: { open: ReturnType<typeof vi.fn> };
    documentStore: { hasDocument: boolean; uri?: string; dirty?: boolean };
    scriptBuilds: SandboxedScriptBuildRequest[];
    microstructureRequests: MicrostructureGenerateRequest[];
    quickInput: { input: ReturnType<typeof vi.fn> };
    editorManager: { open: ReturnType<typeof vi.fn> };
    viewport: {
        setLoading: ReturnType<typeof vi.fn>;
        showBuildError: ReturnType<typeof vi.fn>;
        exportFestimMesh: ReturnType<typeof vi.fn>;
        requiresInteractiveReplacement: ReturnType<typeof vi.fn>;
    };
    meshExportService: {
        export: ReturnType<typeof vi.fn>;
        result: FestimMeshExportResult;
    };
    commands: { getCommand: ReturnType<typeof vi.fn>; executeCommand: ReturnType<typeof vi.fn> };
}

interface HarnessOptions {
    sandboxed?: boolean;
    sandboxAvailable?: boolean;
    sandboxSuccess?: boolean;
    selectorMap?: Record<string, number[]> | null;
    activeDocumentUri?: string;
    dirty?: boolean;
    liveSession?: boolean;
    modelPresent?: boolean;
    regionManifest?: GeometryBuildResult['regionManifest'];
}

function createHarness(options: HarnessOptions = {}): Harness {
    const handlers = new Map<string, { execute: (...args: unknown[]) => unknown }>();
    const scriptBuilds: SandboxedScriptBuildRequest[] = [];
    const microstructureRequests: MicrostructureGenerateRequest[] = [];
    const viewport = {
        setLoading: vi.fn(),
        showBuildError: vi.fn(),
        exportFestimMesh: vi.fn(async () => undefined),
        requiresInteractiveReplacement: vi.fn(() => options.liveSession === true)
    };
    const selectorMap =
        options.selectorMap === null
            ? undefined
            : (options.selectorMap ?? {
                  tile: [1, 2],
                  blanket: [3]
              });
    const model: CadModel = {
        scriptPath: SCRIPT_PATH,
        result: {
            ...BUILD_RESULT,
            ...(selectorMap !== undefined ? { selectorMap } : {}),
            ...(options.regionManifest !== undefined ? { regionManifest: options.regionManifest } : {})
        },
        ...(options.sandboxed === true ? { sandboxed: true } : {})
    };
    const modelPresent = options.modelPresent ?? true;
    const stateManager = {
        model: modelPresent ? model : undefined,
        scriptPath: modelPresent ? SCRIPT_PATH : undefined,
        setModel: vi.fn(),
        setSelection: vi.fn()
    } as unknown as NukeCadStateManager & { setModel: ReturnType<typeof vi.fn>; setSelection: ReturnType<typeof vi.fn> };
    const backendService = {
        buildGeometry: vi.fn(async () => BUILD_RESULT),
        getScriptSandboxStatus: vi.fn(async () => ({
            available: options.sandboxAvailable ?? true,
            engine: 'bubblewrap' as const,
            ...(options.sandboxAvailable === false ? { reason: 'bwrap is missing.' } : {})
        })),
        buildSandboxedScript: vi.fn(async (request: SandboxedScriptBuildRequest) => {
            scriptBuilds.push(request);
            return options.sandboxSuccess === false ? { success: false, error: 'The sandbox rejected the script.' } : SANDBOX_RESULT;
        }),
        generateMicrostructure: vi.fn(async (request: MicrostructureGenerateRequest) => {
            microstructureRequests.push(request);
            return MICROSTRUCTURE_RESULT;
        })
    };
    const messageService = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const fileService = { createFolder: vi.fn(async () => undefined) };
    const commands = { getCommand: vi.fn(), executeCommand: vi.fn() };
    const quickInput = { input: vi.fn(async (): Promise<string | undefined> => undefined) };
    const editorManager = { open: vi.fn(async () => undefined) };
    const meshExportResult: FestimMeshExportResult = {
        success: true,
        manifestPath: `${WORKSPACE}/component.festim-mesh.json`,
        volumeFile: `${WORKSPACE}/component-volume.xdmf`,
        facetFile: `${WORKSPACE}/component-facet.xdmf`
    };
    const meshExportService = {
        result: meshExportResult,
        export: vi.fn(async (_request: FestimMeshExportRequest) => meshExportResult)
    };
    const documentStore: Harness['documentStore'] = {
        hasDocument: options.activeDocumentUri !== undefined,
        ...(options.dirty !== undefined ? { dirty: options.dirty } : {}),
        ...(options.activeDocumentUri !== undefined ? { uri: options.activeDocumentUri } : {})
    };
    const openHandler = {
        open: vi.fn(async (uri: URI) => {
            documentStore.hasDocument = true;
            documentStore.uri = uri.toString();
        })
    };
    const contribution = new NukeCadCommandContribution();
    Object.assign(contribution as unknown as Record<string, unknown>, {
        widgetManager: {
            getWidget: vi.fn(async () => viewport),
            getOrCreateWidget: vi.fn(async () => viewport)
        },
        shell: { addWidget: vi.fn(), activateWidget: vi.fn(), revealWidget: vi.fn() },
        backendService,
        stateManager,
        documentStore,
        openHandler,
        fileService,
        meshExportService,
        commands,
        fileDialogService: {},
        quickInput,
        editorManager,
        workspaceService: {
            tryGetRoots: () => [{ resource: new URI(WORKSPACE) }]
        } as unknown as WorkspaceService,
        messageService
    });
    contribution.registerCommands({
        registerCommand: (command: { id: string }, handler: { execute: (...args: unknown[]) => unknown }) => {
            handlers.set(command.id, handler);
        }
    } as unknown as CommandRegistry);
    return {
        contribution,
        handlers,
        backendService: backendService as unknown as Harness['backendService'],
        stateManager,
        messageService: messageService as unknown as Harness['messageService'],
        fileService: fileService as unknown as Harness['fileService'],
        openHandler,
        documentStore,
        scriptBuilds,
        microstructureRequests,
        quickInput,
        editorManager,
        viewport,
        meshExportService: meshExportService as unknown as Harness['meshExportService'],
        commands
    };
}

async function rebuild(harness: Harness): Promise<void> {
    const handler = harness.handlers.get(NukeCadCommands.REBUILD_GEOMETRY.id);
    expect(handler).toBeDefined();
    await handler!.execute();
}

async function selectRegions(harness: Harness, args: CadSelectRegionsArgs): Promise<CadSelectRegionsResult> {
    const handler = harness.handlers.get(NukeCadCommands.SELECT_REGIONS.id);
    expect(handler).toBeDefined();
    return (await handler!.execute(args)) as CadSelectRegionsResult;
}

async function meshForFestim(harness: Harness, args?: unknown): Promise<FestimMeshExportResult | undefined> {
    const handler = harness.handlers.get(NukeCadCommands.MESH_FOR_FESTIM.id);
    expect(handler).toBeDefined();
    return (await (args === undefined ? handler!.execute() : handler!.execute(args))) as FestimMeshExportResult | undefined;
}

async function generateMicrostructure(harness: Harness, args?: unknown): Promise<MicrostructureGenerateResult | undefined> {
    const handler = harness.handlers.get(NukeCadCommands.GENERATE_MICROSTRUCTURE.id);
    expect(handler).toBeDefined();
    return (await (args === undefined ? handler!.execute() : handler!.execute(args))) as MicrostructureGenerateResult | undefined;
}

const ACTIVE_DOCUMENT = 'file:///workspace/project/component.nuke-cad';

describe('NukeCadCommandContribution FESTIM handoff', () => {
    it('runs the FESTIM mesh export through the active viewport', async () => {
        const harness = createHarness();

        await meshForFestim(harness);

        expect(harness.viewport.exportFestimMesh).toHaveBeenCalledTimes(1);
        expect(harness.meshExportService.export).not.toHaveBeenCalled();
    });

    it('returns the structured result for headless arguments and validates the options', async () => {
        const harness = createHarness();

        const result = await meshForFestim(harness, {
            options: { meshSize: 0.2, meshMinSize: 0.1, meshMaxSize: 2, meshOrder: 2, regionMeshSizes: { tile: 0.15 } },
            saveDirty: true
        });

        expect(result).toEqual(harness.meshExportService.result);
        expect(harness.meshExportService.export).toHaveBeenCalledWith({
            options: { meshSize: 0.2, meshMinSize: 0.1, meshMaxSize: 2, meshOrder: 2, regionMeshSizes: { tile: 0.15 } },
            saveDirty: true
        });
        expect(harness.viewport.exportFestimMesh).not.toHaveBeenCalled();
        // Headless export returns the payload; it never dispatches a FESTIM command.
        expect(harness.commands.executeCommand).not.toHaveBeenCalled();
    });

    it('rejects malformed headless arguments without calling the service', async () => {
        const harness = createHarness();
        const cases: Array<{ args: unknown; error: string }> = [
            { args: null, error: 'must be an object' },
            { args: { unknown: true }, error: 'Unknown meshForFestim argument "unknown"' },
            { args: { uri: '' }, error: 'uri must be a non-empty' },
            { args: { saveDirty: 'yes' }, error: 'saveDirty must be a boolean' },
            { args: { options: { meshSize: 0 } }, error: 'meshSize must be a finite number greater than 0' },
            { args: { options: { meshOrder: 3 } }, error: 'meshOrder must be 1 or 2' },
            { args: { options: { regionMeshSizes: [] } }, error: 'regionMeshSizes must be an object' },
            { args: { options: { regionMeshSizes: { tile: -1 } } }, error: 'regionMeshSizes must map' }
        ];

        for (const testCase of cases) {
            const result = await meshForFestim(harness, testCase.args);
            expect(result?.success).toBe(false);
            expect(result?.error).toContain(testCase.error);
        }
        expect(harness.meshExportService.export).not.toHaveBeenCalled();
    });

    it('opens an explicit non-active URI through the CAD open handler before exporting', async () => {
        const harness = createHarness({ activeDocumentUri: 'file:///workspace/project/old.nuke-cad' });

        const result = await meshForFestim(harness, { uri: '/workspace/project/component.nuke-cad' });

        expect(result?.success).toBe(true);
        expect(harness.openHandler.open).toHaveBeenCalledTimes(1);
        expect((harness.openHandler.open.mock.calls[0][0] as URI).path.toString()).toBe('/workspace/project/component.nuke-cad');
        expect(harness.meshExportService.export).toHaveBeenCalledWith({ uri: '/workspace/project/component.nuke-cad' });
        expect(harness.viewport.exportFestimMesh).not.toHaveBeenCalled();
    });

    it('rejects headless URI switching when the current document is dirty or has a live session', async () => {
        const dirty = createHarness({ activeDocumentUri: 'file:///workspace/project/old.nuke-cad', dirty: true });
        const dirtyResult = await meshForFestim(dirty, { uri: '/workspace/project/component.nuke-cad' });
        expect(dirtyResult?.success).toBe(false);
        expect(dirtyResult?.error).toContain('unsaved changes');
        expect(dirty.openHandler.open).not.toHaveBeenCalled();
        expect(dirty.meshExportService.export).not.toHaveBeenCalled();

        const live = createHarness({ activeDocumentUri: 'file:///workspace/project/old.nuke-cad', liveSession: true });
        const liveResult = await meshForFestim(live, { uri: '/workspace/project/component.nuke-cad' });
        expect(liveResult?.success).toBe(false);
        expect(liveResult?.error).toContain('unfinished sketch/editor');
        expect(live.openHandler.open).not.toHaveBeenCalled();
        expect(live.meshExportService.export).not.toHaveBeenCalled();
    });

    it('returns a clear error when an explicit URI cannot be opened', async () => {
        const harness = createHarness({ activeDocumentUri: 'file:///workspace/project/old.nuke-cad' });
        harness.openHandler.open.mockRejectedValueOnce(new Error('unsupported file'));

        const result = await meshForFestim(harness, { uri: '/workspace/project/missing.nuke-cad' });

        expect(result?.success).toBe(false);
        expect(result?.error).toContain('Could not open the CAD document: unsupported file');
        expect(harness.meshExportService.export).not.toHaveBeenCalled();
    });
});

describe('NukeCadCommandContribution script rebuild routing', () => {
    it('rebuilds a sandboxed model through the sandbox and never calls buildGeometry', async () => {
        const harness = createHarness({ sandboxed: true });

        await rebuild(harness);

        expect(harness.backendService.buildGeometry).not.toHaveBeenCalled();
        expect(harness.backendService.buildSandboxedScript).toHaveBeenCalledTimes(1);
        expect(harness.scriptBuilds[0]).toMatchObject({
            scriptPath: SCRIPT_PATH,
            workspaceRoot: WORKSPACE,
            timeoutSeconds: 120,
            memoryLimitMb: 4096,
            processLimit: 128,
            fileSizeLimitMb: 512
        });
        expect(harness.scriptBuilds[0].outputDirectory).toMatch(/\/\.nuke-ide\/ai\/cad-scripts\/rebuild-[0-9a-f-]+\/out$/);
        expect(harness.scriptBuilds[0].jobId).toMatch(/^cad-ai-script-rebuild-/);
        expect(harness.fileService.createFolder).toHaveBeenCalledTimes(1);
        expect(harness.stateManager.setModel).toHaveBeenCalledWith(
            expect.objectContaining({
                scriptPath: SCRIPT_PATH,
                sandboxed: true,
                result: expect.objectContaining({ success: true, sandboxed: true, solidCount: 1 })
            })
        );
        expect(harness.messageService.error).not.toHaveBeenCalled();
    });

    it('keeps the unsandboxed buildGeometry path for a trusted script model', async () => {
        const harness = createHarness({ sandboxed: false });

        await rebuild(harness);

        expect(harness.backendService.buildGeometry).toHaveBeenCalledWith({ scriptPath: SCRIPT_PATH });
        expect(harness.backendService.buildSandboxedScript).not.toHaveBeenCalled();
        expect(harness.stateManager.setModel).toHaveBeenCalledWith({
            scriptPath: SCRIPT_PATH,
            result: BUILD_RESULT,
            manifest: undefined
        });
    });

    it('refuses to fall back when the sandbox is unavailable or the build fails', async () => {
        const unavailable = createHarness({ sandboxed: true, sandboxAvailable: false });
        await rebuild(unavailable);
        expect(unavailable.backendService.buildGeometry).not.toHaveBeenCalled();
        expect(unavailable.backendService.buildSandboxedScript).not.toHaveBeenCalled();
        expect(unavailable.stateManager.setModel).not.toHaveBeenCalled();
        expect(unavailable.messageService.error).toHaveBeenCalledWith(expect.stringContaining('sandbox is unavailable'));
        expect(unavailable.viewport.showBuildError).toHaveBeenCalledWith(expect.stringContaining('sandbox is unavailable'));

        const failed = createHarness({ sandboxed: true, sandboxSuccess: false });
        await rebuild(failed);
        expect(failed.backendService.buildGeometry).not.toHaveBeenCalled();
        expect(failed.stateManager.setModel).not.toHaveBeenCalled();
        expect(failed.messageService.error).toHaveBeenCalledWith('The sandbox rejected the script.');
        expect(failed.viewport.showBuildError).toHaveBeenCalledWith('The sandbox rejected the script.');
    });
});

describe('NukeCadCommandContribution selectRegions', () => {
    it('registers the internal command', () => {
        const harness = createHarness();
        expect(harness.handlers.has(NukeCadCommands.SELECT_REGIONS.id)).toBe(true);
    });

    it('maps selectors to solids, unions duplicates, and sorts the selection', async () => {
        const harness = createHarness({ activeDocumentUri: ACTIVE_DOCUMENT });

        const result = await selectRegions(harness, {
            selectors: ['blanket', 'tile', 'tile'],
            uri: '/workspace/project/component.nuke-cad'
        });

        expect(result).toEqual({ success: true, selected: [1, 2, 3] });
        expect(harness.openHandler.open).not.toHaveBeenCalled();
        expect(harness.stateManager.setSelection).toHaveBeenCalledWith({ solidId: 1, solidIds: [1, 2, 3] });
    });

    it('opens a non-active CAD document through the open handler', async () => {
        const harness = createHarness({ activeDocumentUri: 'file:///workspace/project/old.nuke-cad' });

        const result = await selectRegions(harness, {
            selectors: ['tile'],
            uri: '/workspace/project/component.nuke-cad'
        });

        expect(harness.openHandler.open).toHaveBeenCalledTimes(1);
        expect(harness.openHandler.open.mock.calls[0][0]).toBeInstanceOf(URI);
        expect((harness.openHandler.open.mock.calls[0][0] as URI).path.toString()).toBe('/workspace/project/component.nuke-cad');
        expect(result).toEqual({ success: true, selected: [1, 2] });
        expect(harness.stateManager.setSelection).toHaveBeenCalledWith({ solidId: 1, solidIds: [1, 2] });
    });

    it('rejects headless region selection in another URI when the current document is dirty or has a live session', async () => {
        const dirty = createHarness({ activeDocumentUri: 'file:///workspace/project/old.nuke-cad', dirty: true });
        const dirtyResult = await selectRegions(dirty, {
            selectors: ['tile'],
            uri: '/workspace/project/component.nuke-cad'
        });
        expect(dirtyResult.success).toBe(false);
        expect(dirtyResult.error).toContain('unsaved changes');
        expect(dirty.openHandler.open).not.toHaveBeenCalled();
        expect(dirty.stateManager.setSelection).not.toHaveBeenCalled();

        const live = createHarness({ activeDocumentUri: 'file:///workspace/project/old.nuke-cad', liveSession: true });
        const liveResult = await selectRegions(live, {
            selectors: ['tile'],
            uri: '/workspace/project/component.nuke-cad'
        });
        expect(liveResult.success).toBe(false);
        expect(liveResult.error).toContain('unfinished sketch/editor');
        expect(live.openHandler.open).not.toHaveBeenCalled();
        expect(live.stateManager.setSelection).not.toHaveBeenCalled();
    });

    it('resolves a named surface through its parent volume selector', async () => {
        const harness = createHarness({
            activeDocumentUri: ACTIVE_DOCUMENT,
            selectorMap: { tile: [4] },
            regionManifest: {
                version: 1,
                volumes: [{ selector: 'tile', name: 'tile' }],
                surfaces: [{ selector: 'tile', name: 'front', role: 'plasma', side: '+z' }]
            }
        });

        const result = await selectRegions(harness, { selectors: ['front'], uri: ACTIVE_DOCUMENT });

        expect(result).toEqual({ success: true, selected: [4] });
    });

    it('reports a missing selector without applying a partial selection', async () => {
        const harness = createHarness({ activeDocumentUri: ACTIVE_DOCUMENT });

        const result = await selectRegions(harness, { selectors: ['tile', 'ghost'], uri: ACTIVE_DOCUMENT });

        expect(result).toEqual({ success: false, error: 'selector not found: ghost' });
        expect(harness.stateManager.setSelection).not.toHaveBeenCalled();
    });

    it('reports no active document when no CAD model is loaded', async () => {
        const harness = createHarness({ modelPresent: false });

        const result = await selectRegions(harness, { selectors: ['tile'] });

        expect(result).toEqual({ success: false, error: 'no active document' });
        expect(harness.stateManager.setSelection).not.toHaveBeenCalled();
    });

    it('reports unavailable mapping when the build carries no selector map', async () => {
        const harness = createHarness({ activeDocumentUri: ACTIVE_DOCUMENT, selectorMap: null });

        const result = await selectRegions(harness, { selectors: ['tile'], uri: ACTIVE_DOCUMENT });

        expect(result).toEqual({ success: false, error: 'mapped solids unavailable' });
        expect(harness.stateManager.setSelection).not.toHaveBeenCalled();
    });

    it('rejects an empty selector list', async () => {
        const harness = createHarness({ activeDocumentUri: ACTIVE_DOCUMENT });

        const result = await selectRegions(harness, { selectors: ['  '], uri: ACTIVE_DOCUMENT });

        expect(result).toEqual({ success: false, error: 'no selectors requested' });
        expect(harness.stateManager.setSelection).not.toHaveBeenCalled();
    });
});

describe('NukeCadCommandContribution microstructure generation', () => {
    it('runs a headless request with the shared defaults', async () => {
        const harness = createHarness();

        const result = await generateMicrostructure(harness, {
            outputDirectory: `${WORKSPACE}/out`,
            grainCount: 6,
            seed: 7,
            meshSize: 0.02
        });

        expect(result?.success).toBe(true);
        expect(harness.microstructureRequests).toEqual([
            {
                outputDirectory: `${WORKSPACE}/out`,
                name: 'microstructure-6g-seed7',
                domainSize: 1,
                grainCount: 6,
                grainBoundaryThickness: 0.01,
                meshSize: 0.02,
                seed: 7,
                includeTopBottom: false
            }
        ]);
        expect(harness.editorManager.open).not.toHaveBeenCalled();
        expect(harness.messageService.error).not.toHaveBeenCalled();
    });

    it('defaults the headless output directory to the workspace microstructures folder', async () => {
        const harness = createHarness();

        const result = await generateMicrostructure(harness, { grainCount: 5, seed: 3 });

        expect(result?.success).toBe(true);
        expect(harness.microstructureRequests[0].outputDirectory).toBe(`${WORKSPACE}/microstructures`);
        expect(harness.microstructureRequests[0].name).toBe('microstructure-5g-seed3');
    });

    it('prompts for parameters and opens the report in the interactive flow', async () => {
        const harness = createHarness();
        harness.quickInput.input
            .mockResolvedValueOnce('6')
            .mockResolvedValueOnce('2')
            .mockResolvedValueOnce('0.02')
            .mockResolvedValueOnce('0.01')
            .mockResolvedValueOnce('7')
            .mockResolvedValueOnce('microstructure-6g-seed7');

        const result = await generateMicrostructure(harness);

        expect(result?.success).toBe(true);
        expect(harness.microstructureRequests).toEqual([
            {
                outputDirectory: `${WORKSPACE}/microstructures`,
                name: 'microstructure-6g-seed7',
                domainSize: 2,
                grainCount: 6,
                grainBoundaryThickness: 0.02,
                meshSize: 0.01,
                seed: 7,
                includeTopBottom: false
            }
        ]);
        expect(harness.editorManager.open).toHaveBeenCalledTimes(1);
        expect(harness.editorManager.open.mock.calls[0][0].toString()).toContain('microstructure-6g-seed7.microstructure.json');
    });

    it('cancels cleanly when a prompt is dismissed', async () => {
        const harness = createHarness();
        harness.quickInput.input.mockResolvedValueOnce(undefined);

        const result = await generateMicrostructure(harness);

        expect(result).toBeUndefined();
        expect(harness.microstructureRequests).toEqual([]);
        expect(harness.editorManager.open).not.toHaveBeenCalled();
    });

    it('rejects unknown arguments before calling the backend', async () => {
        const harness = createHarness();

        const result = await generateMicrostructure(harness, { unknown: true });

        expect(result).toEqual({ success: false, error: 'Unknown generateMicrostructure argument "unknown".' });
        expect(harness.microstructureRequests).toEqual([]);
        expect(harness.messageService.error).toHaveBeenCalledWith('Unknown generateMicrostructure argument "unknown".');
    });

    it('rejects a request without a workspace root or explicit output directory', async () => {
        const harness = createHarness();
        (harness.contribution as unknown as { workspaceService: { tryGetRoots: () => [] } }).workspaceService = {
            tryGetRoots: () => []
        };

        const result = await generateMicrostructure(harness, { grainCount: 6 });

        expect(result).toEqual({
            success: false,
            error: 'Microstructure outputDirectory is required when no workspace folder is open.'
        });
        expect(harness.microstructureRequests).toEqual([]);
    });
});
