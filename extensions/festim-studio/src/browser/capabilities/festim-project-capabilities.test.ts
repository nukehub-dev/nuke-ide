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
import type { FileService } from '@theia/filesystem/lib/browser/file-service';
import { NUKE_FESTIM_MESH_HANDOFF_COMMAND } from 'nuke-core/lib/common';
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
import { CREATE_FESTIM_PROJECT, FestimProjectCapabilities, IMPORT_FESTIM_CAD_MESH } from './festim-project-capabilities';

const WORKSPACE = '/workspace';
const context: NukeCapabilityContext = { workspaceRoots: [WORKSPACE] };
const MESH_DIRECTORY = `${WORKSPACE}/festim-meshes/cad-component-3d`;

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
    frontendService: { saveProject: ReturnType<typeof vi.fn>; result: { success: boolean; error?: string } };
    activeCase: FestimActiveCase;
    widget: { showTab: ReturnType<typeof vi.fn> };
    capabilities: Map<string, NukeCapability>;
    invoke(id: string, input: unknown, roots?: readonly string[]): Promise<NukeCapabilityResult>;
}

function createHarness(): Harness {
    const stateManager = new FakeStateManager();
    const fileService = new FakeFileService();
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
        frontendService,
        activeCase,
        widget,
        capabilities: registered,
        invoke: (id, input, roots = [WORKSPACE]) => {
            const capability = registered.get(id);
            if (!capability) {
                throw new Error(`Missing capability ${id}`);
            }
            return capability.invoke(input, { ...context, workspaceRoots: roots });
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
            parameters: { thicknessMm: 2, temperatureK: 700 }
        });

        expect(result.ok).toBe(true);
        const request = harness.frontendService.saveProject.mock.calls[0][0] as SaveProjectRequest;
        const vertices = request.state.mesh[0].vertices ?? [];
        expect(vertices[vertices.length - 1]).toBeCloseTo(0.002, 12);
        expect(request.state.temperature[0]).toMatchObject({ expr: '700 + 0.1 * t' });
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
        expect(result.warnings).toContain(`Reused the bundled 3D mesh already present in ${MESH_DIRECTORY}.`);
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
            parameters: { thicknessMm: '1' }
        });
        expect(parameter).toEqual({ ok: false, message: 'Template parameter "thicknessMm" must be a finite number.' });

        const infinite = await harness.invoke(CREATE_FESTIM_PROJECT, {
            name: 'Case',
            path: 'case.nuke-festim',
            templateId: 'tds-1d',
            parameters: { thicknessMm: Number.POSITIVE_INFINITY }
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
