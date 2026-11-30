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
// 3. Neither the name of the copyright holder nor the names of its
//    contributors may be used to endorse or promote products derived from
//    this software without specific prior written permission.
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

// Keep the suite in the Node environment: these modules pull in browser widgets.
vi.mock('@theia/core/lib/browser', () => ({ ApplicationShell: class {}, WidgetManager: class {} }));
vi.mock('@theia/filesystem/lib/browser/file-service', () => ({ FileService: class FileService {} }));
vi.mock('@theia/core/lib/common/message-service', () => ({ MessageService: class {} }));
vi.mock('@theia/workspace/lib/browser/workspace-service', () => ({ WorkspaceService: class {} }));

import { URI } from '@theia/core/lib/common/uri';
import type { CommandRegistry } from '@theia/core/lib/common/command';
import type { FileService } from '@theia/filesystem/lib/browser/file-service';
import { NUKE_CAD_MESH_FOR_FESTIM_COMMAND, NUKE_FESTIM_MESH_HANDOFF_COMMAND } from 'nuke-core/lib/common';
import type {
    NukeCapability,
    NukeCapabilityContext,
    NukeCapabilityRegistry,
    NukeCapabilityResult
} from 'nuke-core/lib/common/nuke-capability-protocol';
import { validateCapability } from 'nuke-core/lib/browser/capabilities/nuke-capability-registry';
import { createDefaultFestimState, type FestimState } from '../../common/festim-state-schema';
import type { SaveProjectRequest } from '../../common/festim-protocol';
import type { FestimFrontendService } from '../festim-frontend-service';
import type { FestimStateManager } from '../festim-state-manager';
import { FestimActiveCase } from './festim-capabilities';
import {
    CREATE_FESTIM_PROJECT,
    CREATE_FESTIM_PROJECT_FROM_CAD,
    FestimProjectCapabilities,
    IMPORT_FESTIM_CAD_MESH
} from './festim-project-capabilities';

const WORKSPACE = '/workspace';
const context: NukeCapabilityContext = { workspaceRoots: [WORKSPACE] };
const MESH_DIRECTORY = `${WORKSPACE}/festim-meshes/cad-component-3d`;
const UNIT_SQUARE_MESH_DIRECTORY = `${WORKSPACE}/festim-meshes/unit-square-2d`;

interface FakeStat {
    isDirectory: boolean;
    isFile: boolean;
    isSymbolicLink: boolean;
}

class FakeFileService {
    readonly directories = new Set<string>([WORKSPACE, `${WORKSPACE}/cases`, `${WORKSPACE}/festim-meshes`, MESH_DIRECTORY]);
    readonly files = new Map<string, string>();
    readonly symlinks = new Set<string>();
    readonly deleted: string[] = [];
    failWriteName?: string;

    readonly resolve = vi.fn(async (uri: URI): Promise<FakeStat> => {
        const filePath = uri.path.toString();
        if (this.symlinks.has(filePath)) {
            return { isDirectory: false, isFile: false, isSymbolicLink: true };
        }
        if (this.directories.has(filePath)) {
            return { isDirectory: true, isFile: false, isSymbolicLink: false };
        }
        if (this.files.has(filePath)) {
            return { isDirectory: false, isFile: true, isSymbolicLink: false };
        }
        throw new Error(`Not found: ${filePath}`);
    });

    readonly exists = vi.fn(async (uri: URI): Promise<boolean> => {
        const filePath = uri.path.toString();
        return this.directories.has(filePath) || this.files.has(filePath) || this.symlinks.has(filePath);
    });

    readonly createFolder = vi.fn(async (uri: URI): Promise<void> => {
        this.directories.add(uri.path.toString());
    });

    readonly writeFile = vi.fn(async (uri: URI, content: { toString(): string }): Promise<void> => {
        const filePath = uri.path.toString();
        if (this.failWriteName !== undefined && filePath.endsWith(`/${this.failWriteName}`)) {
            throw new Error('disk full');
        }
        this.files.set(filePath, content.toString());
        const parent = filePath.slice(0, filePath.lastIndexOf('/'));
        this.directories.add(parent);
    });

    readonly write = vi.fn(async (uri: URI, content: string): Promise<void> => {
        this.files.set(uri.path.toString(), content);
    });

    readonly readFile = vi.fn(async (uri: URI): Promise<{ value: { toString(): string } }> => {
        const content = this.files.get(uri.path.toString());
        if (content === undefined) {
            throw new Error('File not found');
        }
        return { value: { toString: () => content } };
    });

    readonly delete = vi.fn(async (uri: URI): Promise<void> => {
        const filePath = uri.path.toString();
        this.files.delete(filePath);
        this.deleted.push(filePath);
    });

    asService(): FileService {
        return this as unknown as FileService;
    }
}

class FakeCommandRegistry {
    readonly handlers = new Map<string, (args?: unknown) => unknown>();

    readonly executeCommand = vi.fn(async (commandId: string, args?: unknown): Promise<unknown> => {
        const handler = this.handlers.get(commandId);
        if (handler === undefined) {
            throw new Error(`Command not found: ${commandId}`);
        }
        return handler(args);
    });

    readonly getCommand = vi.fn((commandId: string): { id: string } | undefined =>
        this.handlers.has(commandId) ? { id: commandId } : undefined
    );

    register(commandId: string, handler: (args?: unknown) => unknown): void {
        this.handlers.set(commandId, handler);
    }

    registerResult(commandId: string, result: unknown): void {
        this.register(commandId, () => result);
    }

    asRegistry(): CommandRegistry {
        return this as unknown as CommandRegistry;
    }
}

class FakeStateManager {
    state: FestimState = createDefaultFestimState();
    hasProject = false;
    isDirty = false;
    projectPath?: string;

    readonly setState = vi.fn((next: FestimState, markDirty = true): void => {
        this.state = JSON.parse(JSON.stringify(next)) as FestimState;
        this.hasProject = true;
        if (markDirty) {
            this.isDirty = true;
        }
    });

    readonly setProjectPath = vi.fn((projectPath: string): void => {
        this.hasProject = true;
        this.projectPath = projectPath;
    });

    readonly markClean = vi.fn((): void => {
        this.isDirty = false;
    });

    readonly startProject = vi.fn((next: FestimState): void => {
        this.state = JSON.parse(JSON.stringify(next)) as FestimState;
        this.hasProject = true;
        this.isDirty = true;
        this.projectPath = undefined;
    });

    getState(): FestimState {
        return JSON.parse(JSON.stringify(this.state)) as FestimState;
    }

    asManager(): FestimStateManager {
        return this as unknown as FestimStateManager;
    }
}

interface Harness {
    stateManager: FakeStateManager;
    fileService: FakeFileService;
    commands: FakeCommandRegistry;
    frontendService: { saveProject: ReturnType<typeof vi.fn>; result: { success: boolean; error?: string } };
    activeCase: FestimActiveCase;
    widget: { showTab: ReturnType<typeof vi.fn> };
    capabilities: Map<string, NukeCapability>;
    invoke(id: string, input: unknown, extraContext?: Partial<NukeCapabilityContext>): Promise<NukeCapabilityResult>;
}

function createHarness(): Harness {
    const stateManager = new FakeStateManager();
    const fileService = new FakeFileService();
    const commands = new FakeCommandRegistry();
    const saveResult: { success: boolean; error?: string } = { success: true };
    const frontendService = {
        get result(): { success: boolean; error?: string } {
            return saveResult;
        },
        set result(next: { success: boolean; error?: string }) {
            saveResult.success = next.success;
            saveResult.error = next.error;
        },
        saveProject: vi.fn(async (_request: SaveProjectRequest) => saveResult)
    };
    const activeCase = new FestimActiveCase();
    const widget = { showTab: vi.fn() };
    const capabilities = new FestimProjectCapabilities(
        stateManager.asManager(),
        frontendService as unknown as FestimFrontendService,
        fileService.asService(),
        activeCase,
        commands.asRegistry(),
        { getOrCreateWidget: vi.fn(async () => widget) } as never,
        { addWidget: vi.fn(), activateWidget: vi.fn() } as never
    );
    const registered = new Map<string, NukeCapability>();
    capabilities.registerCapabilities({
        register: (capability: NukeCapability) => registered.set(capability.id, capability)
    } as unknown as NukeCapabilityRegistry);
    return {
        stateManager,
        fileService,
        commands,
        frontendService,
        activeCase,
        widget,
        capabilities: registered,
        invoke: (id, input, extraContext = {}) => {
            const capability = registered.get(id);
            if (!capability) {
                throw new Error(`Missing capability ${id}`);
            }
            return capability.invoke(input, { ...context, ...extraContext });
        }
    };
}

function sampleHandoff(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
    return {
        version: 1,
        sourceDocument: `${WORKSPACE}/component.nuke-cad`,
        volumeFile: `${WORKSPACE}/mesh/volume.xdmf`,
        facetFile: `${WORKSPACE}/mesh/facet.xdmf`,
        meshName: 'Grid',
        volumeMeshtagsName: 'Grid',
        surfaceMeshtagsName: 'Grid',
        volumeTags: { armour: 1, substrate: 2 },
        facetTags: { back: 2, front: 1 },
        regionMaterials: { armour: 'Tungsten', substrate: 'EUROFER97' },
        surfaceRoles: { back: 'coolant', front: 'plasma' },
        warnings: ['The CAD region manifest declares surface side, but the mesher did not emit it.'],
        meshDimension: 3,
        coordinateSystem: 'cartesian',
        ...overrides
    };
}

function registerHandoffFiles(harness: Harness, handoff: Record<string, unknown>): void {
    harness.fileService.files.set(String(handoff.volumeFile), '<xdmf/>');
    harness.fileService.files.set(String(handoff.facetFile), '<xdmf/>');
}

const READY_CAD_SOURCE = `${WORKSPACE}/component.nuke-cad`;

/** Register a saved CAD source, its mesh files, and a successful mesh result. */
function readyCadHarness(overrides: Record<string, unknown> = {}): { harness: Harness; handoff: Record<string, unknown> } {
    const harness = createHarness();
    harness.fileService.files.set(READY_CAD_SOURCE, '{"bodies":[]}');
    const handoff = sampleHandoff({ sourceDocument: READY_CAD_SOURCE, ...overrides });
    registerHandoffFiles(harness, handoff);
    harness.commands.registerResult(NUKE_CAD_MESH_FOR_FESTIM_COMMAND, {
        success: true,
        handoff,
        manifestPath: `${WORKSPACE}/mesh/component.festim-mesh.json`,
        volumeFile: handoff.volumeFile,
        facetFile: handoff.facetFile,
        warnings: ['Named surface "front" is advisory.']
    });
    return { harness, handoff };
}

/** Context with the saved CAD document focused in nuke-cad. */
function focusedCadContext(dirty = false): Partial<NukeCapabilityContext> {
    return { activeDocument: { kind: 'nuke-cad', path: READY_CAD_SOURCE, dirty } };
}

describe('FESTIM project creation capability', () => {
    it('declares a confirmed, non-undoable write with no MCP hint', () => {
        const harness = createHarness();
        const capability = harness.capabilities.get(CREATE_FESTIM_PROJECT)!;

        expect(validateCapability(capability)).toEqual([]);
        expect(capability.title).toBe('Create FESTIM project');
        expect(capability.risk).toBe('write');
        expect(capability.annotations).toEqual({
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false
        });
        expect(capability.requiresConfirmation).toBe(true);
        expect(capability.undoable).toBe(false);
        expect(capability.outputSchema?.required).toEqual(['projectPath', 'templateId', 'counts', 'validation']);
        expect((capability as unknown as { mcpReadOnly?: boolean }).mcpReadOnly).toBeUndefined();
        expect(harness.capabilities.get(IMPORT_FESTIM_CAD_MESH)!.requiresConfirmation).toBe(true);
        expect(harness.capabilities.get(IMPORT_FESTIM_CAD_MESH)!.undoable).toBe(false);
    });

    it('creates a blank project, saves it, adopts it clean, and opens the Mesh tab', async () => {
        const harness = createHarness();

        const result = await harness.invoke(CREATE_FESTIM_PROJECT, { name: '  Blank Case  ', path: 'blank.nuke-festim' });

        expect(result.ok).toBe(true);
        expect(result.data).toMatchObject({
            projectPath: `${WORKSPACE}/blank.nuke-festim`,
            templateId: 'blank',
            counts: { materials: 0, species: 0, mesh: 0 },
            validation: { valid: true }
        });
        expect(harness.frontendService.saveProject).toHaveBeenCalledTimes(1);
        const request = harness.frontendService.saveProject.mock.calls[0][0] as SaveProjectRequest;
        expect(request.projectPath).toBe(`${WORKSPACE}/blank.nuke-festim`);
        expect(request.state.metadata.name).toBe('Blank Case');
        expect(harness.stateManager.projectPath).toBe(`${WORKSPACE}/blank.nuke-festim`);
        expect(harness.stateManager.isDirty).toBe(false);
        expect(harness.activeCase.activeCasePath).toBe(`${WORKSPACE}/blank.nuke-festim`);
        expect(harness.widget.showTab).toHaveBeenCalledWith('mesh');
    });

    it('forwards numeric parameters to the 1D template and opens Results', async () => {
        const harness = createHarness();

        const result = await harness.invoke(CREATE_FESTIM_PROJECT, {
            name: 'Thin wall',
            path: 'cases/thin.nuke-festim',
            templateId: 'tds-1d',
            parameters: { thicknessUm: 50, implantTemperatureK: 700 }
        });

        expect(result.ok).toBe(true);
        const request = harness.frontendService.saveProject.mock.calls[0][0] as SaveProjectRequest;
        const vertices = request.state.mesh[0].vertices ?? [];
        expect(vertices[vertices.length - 1]).toBeCloseTo(50e-6, 15);
        expect(request.state.temperature[0]).toMatchObject({ expr: '700 if t <= 450 else 700 + 8 * (t - 450)' });
        expect(harness.widget.showTab).toHaveBeenCalledWith('results');
    });

    it('materializes all four 3D starter files and rewrites the state mesh to absolute paths', async () => {
        const harness = createHarness();

        const result = await harness.invoke(CREATE_FESTIM_PROJECT, {
            name: 'Benchmark',
            path: 'cases/benchmark.nuke-festim',
            templateId: 'first-wall-benchmark'
        });

        expect(result.ok).toBe(true);
        expect(harness.fileService.writeFile).toHaveBeenCalledTimes(4);
        expect([...harness.fileService.files.keys()].sort()).toEqual([
            `${MESH_DIRECTORY}/facet.h5`,
            `${MESH_DIRECTORY}/facet.xdmf`,
            `${MESH_DIRECTORY}/volume.h5`,
            `${MESH_DIRECTORY}/volume.xdmf`
        ]);
        const request = harness.frontendService.saveProject.mock.calls[0][0] as SaveProjectRequest;
        expect(request.state.mesh[0].volumeFile).toBe(`${MESH_DIRECTORY}/volume.xdmf`);
        expect(request.state.mesh[0].facetFile).toBe(`${MESH_DIRECTORY}/facet.xdmf`);
        expect((result.data as { meshFiles: { directory: string } }).meshFiles.directory).toBe(MESH_DIRECTORY);
        expect(harness.fileService.deleted).toEqual([]);
    });

    it('materializes the bundled 2D unit-square mesh for the heat-transfer template', async () => {
        const harness = createHarness();

        const result = await harness.invoke(CREATE_FESTIM_PROJECT, {
            name: 'Heat case',
            path: 'cases/heat.nuke-festim',
            templateId: 'heat-transfer'
        });

        expect(result.ok).toBe(true);
        expect(harness.fileService.writeFile).toHaveBeenCalledTimes(4);
        expect([...harness.fileService.files.keys()].sort()).toEqual([
            `${UNIT_SQUARE_MESH_DIRECTORY}/facet.h5`,
            `${UNIT_SQUARE_MESH_DIRECTORY}/facet.xdmf`,
            `${UNIT_SQUARE_MESH_DIRECTORY}/volume.h5`,
            `${UNIT_SQUARE_MESH_DIRECTORY}/volume.xdmf`
        ]);
        const request = harness.frontendService.saveProject.mock.calls[0][0] as SaveProjectRequest;
        expect(request.state.mesh[0].volumeFile).toBe(`${UNIT_SQUARE_MESH_DIRECTORY}/volume.xdmf`);
        expect(request.state.mesh[0].facetFile).toBe(`${UNIT_SQUARE_MESH_DIRECTORY}/facet.xdmf`);
        expect((result.data as { meshFiles: { directory: string } }).meshFiles.directory).toBe(UNIT_SQUARE_MESH_DIRECTORY);
        expect(harness.fileService.deleted).toEqual([]);
    });

    it('reuses an existing shared mesh without overwriting it', async () => {
        const harness = createHarness();
        harness.fileService.files.set(`${MESH_DIRECTORY}/volume.xdmf`, 'existing-volume');
        harness.fileService.files.set(`${MESH_DIRECTORY}/facet.xdmf`, 'existing-facet');

        const result = await harness.invoke(CREATE_FESTIM_PROJECT, {
            name: 'Second 3D',
            path: 'second.nuke-festim',
            templateId: 'cad-component-3d'
        });

        expect(result.ok).toBe(true);
        expect(harness.fileService.writeFile).toHaveBeenCalledTimes(2);
        expect(harness.fileService.files.get(`${MESH_DIRECTORY}/volume.xdmf`)).toBe('existing-volume');
        expect(harness.fileService.files.get(`${MESH_DIRECTORY}/facet.xdmf`)).toBe('existing-facet');
        expect(result.warnings).toContain(`Reused the bundled mesh already present in ${MESH_DIRECTORY}.`);
    });

    it('removes only newly written mesh files when materialization fails', async () => {
        const harness = createHarness();
        harness.fileService.failWriteName = 'facet.h5';
        const before = harness.stateManager.getState();

        const result = await harness.invoke(CREATE_FESTIM_PROJECT, {
            name: 'Broken 3D',
            path: 'broken.nuke-festim',
            templateId: 'cad-component-3d'
        });

        expect(result.ok).toBe(false);
        expect(result.message).toContain('Could not materialize the 3D template mesh');
        expect(harness.frontendService.saveProject).not.toHaveBeenCalled();
        expect(harness.fileService.deleted.sort()).toEqual([
            `${MESH_DIRECTORY}/facet.h5`,
            `${MESH_DIRECTORY}/facet.xdmf`,
            `${MESH_DIRECTORY}/volume.h5`,
            `${MESH_DIRECTORY}/volume.xdmf`
        ]);
        expect(harness.stateManager.getState()).toEqual(before);
        expect(harness.stateManager.projectPath).toBeUndefined();
    });

    it('cleans up bundled mesh files when the save fails and leaves the prior project untouched', async () => {
        const harness = createHarness();
        harness.stateManager.projectPath = `${WORKSPACE}/previous.nuke-festim`;
        harness.stateManager.hasProject = true;
        const before = harness.stateManager.getState();
        harness.frontendService.result = { success: false, error: 'disk full' };

        const result = await harness.invoke(CREATE_FESTIM_PROJECT, {
            name: 'Benchmark',
            path: 'cases/benchmark.nuke-festim',
            templateId: 'first-wall-benchmark',
            replaceExisting: true
        });

        expect(result).toEqual({ ok: false, message: 'disk full' });
        expect(harness.fileService.deleted).toHaveLength(4);
        expect(harness.stateManager.getState()).toEqual(before);
        expect(harness.stateManager.projectPath).toBe(`${WORKSPACE}/previous.nuke-festim`);
        expect(harness.stateManager.isDirty).toBe(false);
    });

    it('rejects invalid target paths before writing anything', async () => {
        const harness = createHarness();
        harness.fileService.symlinks.add(`${WORKSPACE}/linked`);
        harness.fileService.files.set(`${WORKSPACE}/taken.nuke-festim`, '{}');
        const cases: Array<{ input: Record<string, unknown>; message: string }> = [
            { input: { name: 'Case', path: '../outside.nuke-festim' }, message: 'inside the workspace' },
            { input: { name: 'Case', path: '/elsewhere/outside.nuke-festim' }, message: 'inside the workspace' },
            { input: { name: 'Case', path: 'case.json' }, message: 'must end with .nuke-festim' },
            { input: { name: 'Case', path: 'bad\u0001case.nuke-festim' }, message: 'control characters' },
            { input: { name: 'Case', path: `${'a'.repeat(1100)}.nuke-festim` }, message: '1024 characters or fewer' },
            { input: { name: 'Case', path: 'linked/case.nuke-festim' }, message: 'crosses a symbolic link' },
            { input: { name: 'Case', path: 'missing/case.nuke-festim' }, message: 'does not exist' },
            { input: { name: 'Case', path: 'taken.nuke-festim' }, message: 'already exists' }
        ];

        for (const testCase of cases) {
            const result = await harness.invoke(CREATE_FESTIM_PROJECT, testCase.input);
            expect(result.ok).toBe(false);
            expect(result.message).toContain(testCase.message);
        }
        expect(harness.frontendService.saveProject).not.toHaveBeenCalled();
        expect(harness.fileService.writeFile).not.toHaveBeenCalled();
    });

    it('rejects unknown templates, empty names, and non-finite parameters', async () => {
        const harness = createHarness();

        const unknown = await harness.invoke(CREATE_FESTIM_PROJECT, { name: 'Case', path: 'case.nuke-festim', templateId: 'missing' });
        expect(unknown.message).toContain('Unknown FESTIM template "missing"');
        expect(unknown.message).toContain('blank');

        const empty = await harness.invoke(CREATE_FESTIM_PROJECT, { name: '   ', path: 'case.nuke-festim' });
        expect(empty).toEqual({ ok: false, message: 'Project name is required.' });

        const parameter = await harness.invoke(CREATE_FESTIM_PROJECT, {
            name: 'Case',
            path: 'case.nuke-festim',
            templateId: 'tds-1d',
            parameters: { thicknessUm: '1' }
        });
        expect(parameter).toEqual({ ok: false, message: 'Template parameter "thicknessUm" must be a finite number.' });

        const infinite = await harness.invoke(CREATE_FESTIM_PROJECT, {
            name: 'Case',
            path: 'case.nuke-festim',
            templateId: 'tds-1d',
            parameters: { thicknessUm: Number.POSITIVE_INFINITY }
        });
        expect(infinite.ok).toBe(false);
        expect(harness.frontendService.saveProject).not.toHaveBeenCalled();
    });

    it('refuses a dirty saved project and a dirty unsaved project', async () => {
        const saved = createHarness();
        saved.stateManager.projectPath = `${WORKSPACE}/active.nuke-festim`;
        saved.stateManager.hasProject = true;
        saved.stateManager.isDirty = true;
        const savedResult = await saved.invoke(CREATE_FESTIM_PROJECT, {
            name: 'New',
            path: 'new.nuke-festim',
            replaceExisting: true
        });
        expect(savedResult).toEqual({ ok: false, message: 'Save or discard the current FESTIM project first.' });
        expect(saved.frontendService.saveProject).not.toHaveBeenCalled();

        const unsaved = createHarness();
        unsaved.stateManager.hasProject = true;
        unsaved.stateManager.isDirty = true;
        const unsavedResult = await unsaved.invoke(CREATE_FESTIM_PROJECT, { name: 'New', path: 'new.nuke-festim', replaceExisting: true });
        expect(unsavedResult).toEqual({ ok: false, message: 'Save or discard the current FESTIM project first.' });
        expect(unsaved.frontendService.saveProject).not.toHaveBeenCalled();
    });

    it('requires replaceExisting for a clean project even without a path', async () => {
        const harness = createHarness();
        harness.stateManager.hasProject = true;
        harness.stateManager.isDirty = false;

        const refused = await harness.invoke(CREATE_FESTIM_PROJECT, { name: 'New', path: 'new.nuke-festim' });
        expect(refused.ok).toBe(false);
        expect(refused.message).toContain('replaceExisting');
        expect(harness.frontendService.saveProject).not.toHaveBeenCalled();

        const replaced = await harness.invoke(CREATE_FESTIM_PROJECT, { name: 'New', path: 'new.nuke-festim', replaceExisting: true });
        expect(replaced.ok).toBe(true);
        expect(harness.stateManager.projectPath).toBe(`${WORKSPACE}/new.nuke-festim`);
    });
});

describe('FESTIM CAD mesh import capability', () => {
    const importId = IMPORT_FESTIM_CAD_MESH;

    it('keeps the capability id aligned with the neutral CAD handoff command', () => {
        expect(NUKE_FESTIM_MESH_HANDOFF_COMMAND).toBe(importId);
        expect(createHarness().capabilities.has(importId)).toBe(true);
    });

    it('imports a handoff into a saved project and adopts it clean', async () => {
        const harness = createHarness();
        const handoff = sampleHandoff();
        registerHandoffFiles(harness, handoff);

        const result = await harness.invoke(importId, { handoff, projectPath: 'cases/imported.nuke-festim' });

        expect(result.ok).toBe(true);
        expect(result.data).toMatchObject({
            projectPath: `${WORKSPACE}/cases/imported.nuke-festim`,
            saved: true,
            meshFiles: { volumeFile: `${WORKSPACE}/mesh/volume.xdmf`, facetFile: `${WORKSPACE}/mesh/facet.xdmf` },
            cadSource: `${WORKSPACE}/component.nuke-cad`,
            validation: { valid: false }
        });
        expect((result.data as { validation: { errors: number } }).validation.errors).toBeGreaterThan(0);
        expect(result.warnings ?? []).toContain(String((handoff.warnings as string[] | undefined)?.[0]));
        expect(harness.frontendService.saveProject).toHaveBeenCalledTimes(1);
        expect(harness.stateManager.projectPath).toBe(`${WORKSPACE}/cases/imported.nuke-festim`);
        expect(harness.stateManager.isDirty).toBe(false);
        expect(harness.activeCase.activeCasePath).toBe(`${WORKSPACE}/cases/imported.nuke-festim`);
        expect(harness.widget.showTab).toHaveBeenCalledWith('mesh');
        const request = harness.frontendService.saveProject.mock.calls[0][0] as SaveProjectRequest;
        expect(request.state.cadSource).toBe(`${WORKSPACE}/component.nuke-cad`);
    });

    it('imports a manifest as an unsaved scaffold and warns that Save As is required', async () => {
        const harness = createHarness();
        const handoff = sampleHandoff();
        registerHandoffFiles(harness, handoff);
        const manifestPath = `${WORKSPACE}/mesh/component.festim-mesh.json`;
        harness.fileService.files.set(manifestPath, JSON.stringify(handoff));

        const result = await harness.invoke(importId, { manifestPath });

        expect(result.ok).toBe(true);
        expect(result.data).toMatchObject({
            projectPath: undefined,
            saved: false,
            manifestPath,
            validation: { valid: false }
        });
        expect(result.warnings ?? []).toContain(
            'The CAD scaffold is unsaved. Use Save As to choose a .nuke-festim project path before running.'
        );
        expect(harness.frontendService.saveProject).not.toHaveBeenCalled();
        expect(harness.stateManager.startProject).toHaveBeenCalledTimes(1);
        expect(harness.stateManager.hasProject).toBe(true);
        expect(harness.stateManager.projectPath).toBeUndefined();
        expect(harness.stateManager.isDirty).toBe(true);
        expect(harness.activeCase.activeCasePath).toBeUndefined();
    });

    it('refuses a dirty active project before reading the manifest', async () => {
        const harness = createHarness();
        harness.stateManager.hasProject = true;
        harness.stateManager.isDirty = true;
        const handoff = sampleHandoff();
        registerHandoffFiles(harness, handoff);

        const result = await harness.invoke(importId, { handoff, replaceExisting: true });

        expect(result).toEqual({ ok: false, message: 'Save or discard the current FESTIM project first.' });
        expect(harness.fileService.readFile).not.toHaveBeenCalled();
        expect(harness.stateManager.startProject).not.toHaveBeenCalled();
    });

    it('rejects malformed manifests, missing sources, and paths outside the workspace', async () => {
        const harness = createHarness();
        const manifestPath = `${WORKSPACE}/mesh/broken.festim-mesh.json`;
        harness.fileService.files.set(manifestPath, '{"version":1}');

        const malformed = await harness.invoke(importId, { manifestPath });
        expect(malformed.ok).toBe(false);
        expect(malformed.message).toContain('not a FESTIM mesh handoff manifest');

        const neither = await harness.invoke(importId, {});
        expect(neither).toEqual({ ok: false, message: 'Provide a CAD mesh handoff payload or a manifestPath.' });

        const both = await harness.invoke(importId, { handoff: sampleHandoff(), manifestPath });
        expect(both).toEqual({ ok: false, message: 'Provide either handoff or manifestPath, not both.' });

        const outside = sampleHandoff({ volumeFile: '/elsewhere/volume.xdmf', facetFile: '/elsewhere/facet.xdmf' });
        const outsideResult = await harness.invoke(importId, { handoff: outside });
        expect(outsideResult.ok).toBe(false);
        expect(outsideResult.message).toContain('inside the workspace');

        const missing = sampleHandoff({ volumeFile: `${WORKSPACE}/mesh/missing.xdmf`, facetFile: `${WORKSPACE}/mesh/missing-facet.xdmf` });
        const missingResult = await harness.invoke(importId, { handoff: missing });
        expect(missingResult.ok).toBe(false);
        expect(missingResult.message).toContain('does not exist');
        expect(harness.frontendService.saveProject).not.toHaveBeenCalled();
        expect(harness.stateManager.startProject).not.toHaveBeenCalled();
    });

    it('leaves state untouched when a saved import cannot be written', async () => {
        const harness = createHarness();
        harness.stateManager.projectPath = `${WORKSPACE}/active.nuke-festim`;
        harness.stateManager.hasProject = true;
        const before = harness.stateManager.getState();
        harness.frontendService.result = { success: false, error: 'permission denied' };
        const handoff = sampleHandoff();
        registerHandoffFiles(harness, handoff);

        const result = await harness.invoke(importId, { handoff, projectPath: 'target.nuke-festim', replaceExisting: true });

        expect(result).toEqual({ ok: false, message: 'permission denied' });
        expect(harness.stateManager.getState()).toEqual(before);
        expect(harness.stateManager.projectPath).toBe(`${WORKSPACE}/active.nuke-festim`);
        expect(harness.stateManager.isDirty).toBe(false);
        expect(harness.stateManager.startProject).not.toHaveBeenCalled();
    });
});

describe('FESTIM create project from CAD capability', () => {
    const id = CREATE_FESTIM_PROJECT_FROM_CAD;

    it('declares a confirmed, non-undoable write with no MCP hint', () => {
        const harness = createHarness();
        const capability = harness.capabilities.get(id)!;

        expect(validateCapability(capability)).toEqual([]);
        expect(capability.title).toBe('Create FESTIM project from CAD');
        expect(capability.risk).toBe('write');
        expect(capability.annotations).toEqual({
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false
        });
        expect(capability.requiresConfirmation).toBe(true);
        expect(capability.undoable).toBe(false);
        expect(capability.inputSchema.required).toEqual(['projectPath']);
        expect(capability.outputSchema?.required).toEqual(['projectPath', 'saved']);
        expect((capability as unknown as { mcpReadOnly?: boolean }).mcpReadOnly).toBeUndefined();
    });

    it('meshes the explicit CAD URI with options, then builds, saves, and adopts the project', async () => {
        const { harness, handoff } = readyCadHarness();
        const meshWarnings = ['Named surface "front" is advisory.'];

        const result = await harness.invoke(
            id,
            {
                projectPath: 'cases/armour.nuke-festim',
                cadUri: 'component.nuke-cad',
                name: '  Armour tile  ',
                meshOptions: { meshSize: 0.004, meshOrder: 2 },
                saveDirty: true
            },
            focusedCadContext()
        );

        expect(harness.commands.getCommand).toHaveBeenCalledWith(NUKE_CAD_MESH_FOR_FESTIM_COMMAND);
        expect(harness.commands.executeCommand).toHaveBeenCalledWith(NUKE_CAD_MESH_FOR_FESTIM_COMMAND, {
            uri: READY_CAD_SOURCE,
            options: { meshSize: 0.004, meshOrder: 2 },
            saveDirty: true
        });
        expect(result.ok).toBe(true);
        const data = result.data as {
            projectPath: string;
            saved: boolean;
            mesh: {
                handoff: Record<string, unknown>;
                manifestPath: string;
                volumeFile: string;
                facetFile: string;
                warnings: string[];
            };
            counts: { materials: number; species: number; mesh: number; boundaryConditions: number };
            validation: { valid: boolean; errors: number };
            cadSource: string;
        };
        expect(data.projectPath).toBe(`${WORKSPACE}/cases/armour.nuke-festim`);
        expect(data.saved).toBe(true);
        expect(data.mesh.handoff).toMatchObject({ volumeFile: `${WORKSPACE}/mesh/volume.xdmf` });
        expect(data.mesh.manifestPath).toBe(`${WORKSPACE}/mesh/component.festim-mesh.json`);
        expect(data.mesh.volumeFile).toBe(`${WORKSPACE}/mesh/volume.xdmf`);
        expect(data.mesh.facetFile).toBe(`${WORKSPACE}/mesh/facet.xdmf`);
        expect(data.mesh.warnings).toEqual(expect.arrayContaining([...meshWarnings, ...(handoff.warnings as string[])]));
        expect(data.counts).toMatchObject({ materials: 2, species: 1, mesh: 1, boundaryConditions: 0 });
        expect(data.validation.valid).toBe(false);
        expect(data.validation.errors).toBeGreaterThan(0);
        expect(data.cadSource).toBe(READY_CAD_SOURCE);
        expect(result.warnings ?? []).toEqual(expect.arrayContaining([...(handoff.warnings as string[]), ...meshWarnings]));

        expect(harness.frontendService.saveProject).toHaveBeenCalledTimes(1);
        const request = harness.frontendService.saveProject.mock.calls[0][0] as SaveProjectRequest;
        expect(request.projectPath).toBe(`${WORKSPACE}/cases/armour.nuke-festim`);
        expect(request.state.metadata.name).toBe('Armour tile');
        expect(request.state.cadSource).toBe(READY_CAD_SOURCE);
        expect(request.state.mesh[0]).toMatchObject({
            kind: 'xdmf',
            name: 'Armour tile',
            volumeFile: `${WORKSPACE}/mesh/volume.xdmf`,
            facetFile: `${WORKSPACE}/mesh/facet.xdmf`
        });
        expect(harness.stateManager.projectPath).toBe(`${WORKSPACE}/cases/armour.nuke-festim`);
        expect(harness.stateManager.isDirty).toBe(false);
        expect(harness.activeCase.activeCasePath).toBe(`${WORKSPACE}/cases/armour.nuke-festim`);
        expect(harness.widget.showTab).toHaveBeenCalledWith('mesh');
        expect(result.nextActions?.map((action) => action.capability)).toEqual(['nuke.festim.validateCase', 'nuke.festim.summarizeCase']);
    });

    it('defaults to the focused CAD document and names the project from its stem', async () => {
        const { harness } = readyCadHarness();

        const result = await harness.invoke(id, { projectPath: 'component.nuke-festim' }, focusedCadContext());

        expect(result.ok).toBe(true);
        expect(harness.commands.executeCommand).toHaveBeenCalledWith(NUKE_CAD_MESH_FOR_FESTIM_COMMAND, {
            uri: READY_CAD_SOURCE,
            saveDirty: false
        });
        const request = harness.frontendService.saveProject.mock.calls[0][0] as SaveProjectRequest;
        expect(request.state.metadata.name).toBe('component');
        expect(harness.stateManager.projectPath).toBe(`${WORKSPACE}/component.nuke-festim`);
    });

    it('falls back to the legacy active CAD script path', async () => {
        const harness = createHarness();
        const scriptPath = `${WORKSPACE}/part.py`;
        harness.fileService.files.set(scriptPath, 'model = None');
        const handoff = sampleHandoff({ sourceDocument: scriptPath });
        registerHandoffFiles(harness, handoff);
        harness.commands.registerResult(NUKE_CAD_MESH_FOR_FESTIM_COMMAND, { success: true, handoff });

        const result = await harness.invoke(id, { projectPath: 'part.nuke-festim' }, { activeCadDocument: scriptPath });

        expect(result.ok).toBe(true);
        expect(harness.commands.executeCommand).toHaveBeenCalledWith(NUKE_CAD_MESH_FOR_FESTIM_COMMAND, {
            uri: scriptPath,
            saveDirty: false
        });
        const request = harness.frontendService.saveProject.mock.calls[0][0] as SaveProjectRequest;
        expect(request.state.metadata.name).toBe('part');
        expect(request.state.cadSource).toBe(scriptPath);
    });

    it('returns a manual fallback without saving when the CAD command is absent', async () => {
        const harness = createHarness();
        harness.fileService.files.set(READY_CAD_SOURCE, '{}');

        const result = await harness.invoke(id, { projectPath: 'cad.nuke-festim' }, focusedCadContext());

        expect(result.ok).toBe(false);
        expect(result.message).toContain('CAD meshing is unavailable');
        expect(result.message).toContain('Mesh tab');
        expect(harness.commands.executeCommand).not.toHaveBeenCalled();
        expect(harness.frontendService.saveProject).not.toHaveBeenCalled();
        expect(harness.stateManager.hasProject).toBe(false);
    });

    it('refuses when no saved CAD document is active', async () => {
        const harness = createHarness();
        harness.commands.registerResult(NUKE_CAD_MESH_FOR_FESTIM_COMMAND, { success: true });

        const result = await harness.invoke(id, { projectPath: 'cad.nuke-festim' });

        expect(result.ok).toBe(false);
        expect(result.message).toContain('No saved CAD document is active');
        expect(harness.commands.executeCommand).not.toHaveBeenCalled();
        expect(harness.frontendService.saveProject).not.toHaveBeenCalled();
    });

    it('validates an explicit CAD path before meshing', async () => {
        const harness = createHarness();
        harness.commands.registerResult(NUKE_CAD_MESH_FOR_FESTIM_COMMAND, { success: true });

        const missing = await harness.invoke(id, { projectPath: 'cad.nuke-festim', cadUri: 'missing.nuke-cad' });
        expect(missing.ok).toBe(false);
        expect(missing.message).toContain('CAD document path does not exist');

        const outside = await harness.invoke(id, { projectPath: 'cad.nuke-festim', cadUri: '/elsewhere/part.nuke-cad' });
        expect(outside.ok).toBe(false);
        expect(outside.message).toContain('inside the workspace');

        expect(harness.commands.executeCommand).not.toHaveBeenCalled();
        expect(harness.frontendService.saveProject).not.toHaveBeenCalled();
    });

    it('refuses a dirty focused CAD document unless saveDirty is true', async () => {
        const { harness } = readyCadHarness();

        const refused = await harness.invoke(id, { projectPath: 'cad.nuke-festim' }, focusedCadContext(true));
        expect(refused.ok).toBe(false);
        expect(refused.message).toContain('has unsaved changes');
        expect(harness.commands.executeCommand).not.toHaveBeenCalled();
        expect(harness.frontendService.saveProject).not.toHaveBeenCalled();

        const saved = await harness.invoke(id, { projectPath: 'cad.nuke-festim', saveDirty: true }, focusedCadContext(true));
        expect(saved.ok).toBe(true);
        expect(harness.commands.executeCommand).toHaveBeenCalledWith(NUKE_CAD_MESH_FOR_FESTIM_COMMAND, {
            uri: READY_CAD_SOURCE,
            saveDirty: true
        });
    });

    it('refuses a different CAD document while the focused one is dirty', async () => {
        const { harness } = readyCadHarness();
        const otherPath = `${WORKSPACE}/other.nuke-cad`;
        harness.fileService.files.set(otherPath, '{}');

        const result = await harness.invoke(
            id,
            { projectPath: 'cad.nuke-festim', cadUri: otherPath, saveDirty: true },
            focusedCadContext(true)
        );

        expect(result.ok).toBe(false);
        expect(result.message).toContain('before meshing a different CAD document');
        expect(harness.commands.executeCommand).not.toHaveBeenCalled();
        expect(harness.frontendService.saveProject).not.toHaveBeenCalled();
    });

    it('reports the CAD command dirty refusal without creating a project', async () => {
        const harness = createHarness();
        harness.fileService.files.set(READY_CAD_SOURCE, '{}');
        harness.commands.registerResult(NUKE_CAD_MESH_FOR_FESTIM_COMMAND, {
            success: false,
            error: 'The CAD document has unsaved changes. Save it first, or pass saveDirty: true to save before meshing.'
        });

        const result = await harness.invoke(id, { projectPath: 'cad.nuke-festim' }, focusedCadContext());

        expect(result.ok).toBe(false);
        expect(result.message).toContain('The CAD mesh step failed');
        expect(result.message).toContain('unsaved changes');
        expect(result.message).toContain('No FESTIM project was created or adopted');
        expect(harness.frontendService.saveProject).not.toHaveBeenCalled();
        expect(harness.stateManager.hasProject).toBe(false);
    });

    it('reports any written mesh paths when the CAD step fails', async () => {
        const harness = createHarness();
        harness.fileService.files.set(READY_CAD_SOURCE, '{}');
        harness.commands.registerResult(NUKE_CAD_MESH_FOR_FESTIM_COMMAND, {
            success: false,
            error: 'Failed to write the FESTIM mesh manifest: disk full',
            volumeFile: `${WORKSPACE}/mesh/volume.xdmf`,
            facetFile: `${WORKSPACE}/mesh/facet.xdmf`,
            warnings: ['The mesh was built before the manifest write failed.']
        });

        const result = await harness.invoke(id, { projectPath: 'cad.nuke-festim' }, focusedCadContext());

        expect(result.ok).toBe(false);
        expect(result.message).toContain('manifest: disk full');
        expect(result.message).toContain(`${WORKSPACE}/mesh/volume.xdmf`);
        expect(result.message).toContain('No FESTIM project was created or adopted');
        expect(result.warnings).toEqual(['The mesh was built before the manifest write failed.']);
        expect(result.data).toEqual({
            projectPath: `${WORKSPACE}/cad.nuke-festim`,
            saved: false,
            mesh: {
                volumeFile: `${WORKSPACE}/mesh/volume.xdmf`,
                facetFile: `${WORKSPACE}/mesh/facet.xdmf`,
                warnings: ['The mesh was built before the manifest write failed.'],
                error: 'Failed to write the FESTIM mesh manifest: disk full'
            }
        });
        expect(harness.frontendService.saveProject).not.toHaveBeenCalled();
        expect(harness.stateManager.projectPath).toBeUndefined();
    });

    it('reports a thrown CAD command without creating a project', async () => {
        const harness = createHarness();
        harness.fileService.files.set(READY_CAD_SOURCE, '{}');
        harness.commands.register(NUKE_CAD_MESH_FOR_FESTIM_COMMAND, () => {
            throw new Error('CAD backend unavailable');
        });

        const result = await harness.invoke(id, { projectPath: 'cad.nuke-festim' }, focusedCadContext());

        expect(result.ok).toBe(false);
        expect(result.message).toContain('CAD backend unavailable');
        expect(result.message).toContain('No FESTIM project was created or adopted');
        expect(result.data).toMatchObject({
            projectPath: `${WORKSPACE}/cad.nuke-festim`,
            saved: false,
            mesh: { error: 'CAD backend unavailable' }
        });
        expect(harness.frontendService.saveProject).not.toHaveBeenCalled();
    });

    it('refuses an incomplete handoff or a mesh pair outside the workspace', async () => {
        const incomplete = createHarness();
        incomplete.fileService.files.set(READY_CAD_SOURCE, '{}');
        incomplete.commands.registerResult(NUKE_CAD_MESH_FOR_FESTIM_COMMAND, {
            success: true,
            handoff: { version: 1 },
            volumeFile: `${WORKSPACE}/mesh/volume.xdmf`,
            facetFile: `${WORKSPACE}/mesh/facet.xdmf`
        });

        const incompleteResult = await incomplete.invoke(id, { projectPath: 'cad.nuke-festim' }, focusedCadContext());
        expect(incompleteResult.ok).toBe(false);
        expect(incompleteResult.message).toContain('did not return a complete handoff payload');
        expect(incomplete.frontendService.saveProject).not.toHaveBeenCalled();

        const missingFiles = createHarness();
        missingFiles.fileService.files.set(READY_CAD_SOURCE, '{}');
        const handoff = sampleHandoff({ sourceDocument: READY_CAD_SOURCE });
        missingFiles.commands.registerResult(NUKE_CAD_MESH_FOR_FESTIM_COMMAND, { success: true, handoff });

        const missingResult = await missingFiles.invoke(id, { projectPath: 'cad.nuke-festim' }, focusedCadContext());
        expect(missingResult.ok).toBe(false);
        expect(missingResult.message).toContain('handoff.volumeFile does not exist');
        expect(missingFiles.frontendService.saveProject).not.toHaveBeenCalled();
    });

    it('reports partial state when the project save fails after a successful mesh', async () => {
        const { harness } = readyCadHarness();
        const previousPath = `${WORKSPACE}/previous.nuke-festim`;
        harness.stateManager.projectPath = previousPath;
        harness.stateManager.hasProject = true;
        harness.activeCase.setActiveCasePath(previousPath);
        const before = harness.stateManager.getState();
        harness.frontendService.result = { success: false, error: 'permission denied' };

        const result = await harness.invoke(id, { projectPath: 'cases/cad.nuke-festim', replaceExisting: true }, focusedCadContext());

        expect(result.ok).toBe(false);
        expect(result.message).toContain('CAD mesh and handoff were written');
        expect(result.message).toContain('not saved or adopted: permission denied');
        expect(result.message).toContain('previous FESTIM project is unchanged');
        const data = result.data as {
            saved: boolean;
            mesh: { handoff: Record<string, unknown>; volumeFile: string; facetFile: string };
            counts: { mesh: number };
            validation: { valid: boolean };
        };
        expect(data.saved).toBe(false);
        expect(data.mesh.handoff).toBeDefined();
        expect(data.mesh.volumeFile).toBe(`${WORKSPACE}/mesh/volume.xdmf`);
        expect(data.mesh.facetFile).toBe(`${WORKSPACE}/mesh/facet.xdmf`);
        expect(data.counts.mesh).toBe(1);
        expect(data.validation.valid).toBe(false);
        expect(result.warnings ?? []).toContain('The CAD mesh and handoff remain on disk; no FESTIM project was adopted.');
        expect(harness.stateManager.getState()).toEqual(before);
        expect(harness.stateManager.projectPath).toBe(previousPath);
        expect(harness.stateManager.isDirty).toBe(false);
        expect(harness.activeCase.activeCasePath).toBe(previousPath);
        expect(harness.stateManager.startProject).not.toHaveBeenCalled();
    });

    it('rejects invalid target paths and input shapes before meshing', async () => {
        const harness = createHarness();
        harness.fileService.files.set(`${WORKSPACE}/taken.nuke-festim`, '{}');
        const cases: Array<{ input: Record<string, unknown>; message: string }> = [
            { input: { projectPath: '../outside.nuke-festim' }, message: 'inside the workspace' },
            { input: { projectPath: 'case.json' }, message: 'must end with .nuke-festim' },
            { input: { projectPath: 'bad\u0001case.nuke-festim' }, message: 'control characters' },
            { input: { projectPath: 'taken.nuke-festim' }, message: 'already exists' },
            { input: { projectPath: 'cad.nuke-festim', name: '   ' }, message: 'Project name must not be blank.' },
            { input: { projectPath: 'cad.nuke-festim', cadUri: '   ' }, message: 'cadUri must be a non-empty CAD document path.' },
            { input: { projectPath: 'cad.nuke-festim', meshOptions: 'small' }, message: 'meshOptions must be an object.' },
            { input: { projectPath: 'cad.nuke-festim', saveDirty: 'yes' }, message: 'saveDirty must be a boolean.' }
        ];

        for (const testCase of cases) {
            const result = await harness.invoke(id, testCase.input);
            expect(result.ok).toBe(false);
            expect(result.message).toContain(testCase.message);
        }
        expect(harness.commands.executeCommand).not.toHaveBeenCalled();
        expect(harness.frontendService.saveProject).not.toHaveBeenCalled();
    });

    it('refuses a dirty FESTIM project and requires replaceExisting for a clean one', async () => {
        const dirty = readyCadHarness().harness;
        dirty.stateManager.hasProject = true;
        dirty.stateManager.isDirty = true;

        const refused = await dirty.invoke(id, { projectPath: 'new.nuke-festim', replaceExisting: true }, focusedCadContext());
        expect(refused).toEqual({ ok: false, message: 'Save or discard the current FESTIM project first.' });
        expect(dirty.commands.executeCommand).not.toHaveBeenCalled();

        const clean = readyCadHarness().harness;
        clean.stateManager.hasProject = true;
        clean.stateManager.isDirty = false;

        const needsReplace = await clean.invoke(id, { projectPath: 'new.nuke-festim' }, focusedCadContext());
        expect(needsReplace.ok).toBe(false);
        expect(needsReplace.message).toContain('replaceExisting');
        expect(clean.commands.executeCommand).not.toHaveBeenCalled();

        const replaced = await clean.invoke(id, { projectPath: 'new.nuke-festim', replaceExisting: true }, focusedCadContext());
        expect(replaced.ok).toBe(true);
        expect(clean.stateManager.projectPath).toBe(`${WORKSPACE}/new.nuke-festim`);
    });
});
