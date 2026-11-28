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

vi.mock('@theia/filesystem/lib/browser/file-service', () => ({ FileService: class FileService {} }));
vi.mock('@theia/filesystem/lib/browser/file-dialog', () => ({ FileDialogService: class FileDialogService {} }));

import type { URI } from '@theia/core/lib/common/uri';
import type { FileService } from '@theia/filesystem/lib/browser/file-service';
import type { NukeCapability, NukeCapabilityRegistry, NukeCapabilityResult } from 'nuke-core/lib/common/nuke-capability-protocol';
import type { NukeCadDocument } from '../../common/cad-document';
import type { BuildDocumentRequest, GeometryBuildResult, GeometryBuildRequest } from '../../common/nuke-cad-protocol';
import type { CadDocumentSaveResult } from '../document/cad-document-save-service';
import type { CadDocumentSaveService } from '../document/cad-document-save-service';
import type { CadDocumentStore } from '../document/cad-document-store';
import type { CadModel, NukeCadStateManager } from '../state/nuke-cad-state-manager';
import { FestimMeshExportService } from '../mesh/festim-mesh-export-service';
import { MESH_FOR_FESTIM_ID, NukeCadMeshCapabilities } from './nuke-cad-mesh-capabilities';

const WORKSPACE = '/workspace';
const DOCUMENT_URI = `${WORKSPACE}/component.nuke-cad`;
const VOLUME_FILE = `${WORKSPACE}/mesh/volume.xdmf`;
const FACET_FILE = `${WORKSPACE}/mesh/facet.xdmf`;
const MANIFEST_PATH = `${WORKSPACE}/mesh/volume.festim-mesh.json`;

const BUILD_RESULT: GeometryBuildResult = {
    success: true,
    xdmfPath: VOLUME_FILE,
    facetXdmfPath: FACET_FILE,
    meshSuccess: true,
    warnings: ['Unmatched region refinement key "ghost" was ignored.'],
    meshReport: {
        elementCount: 120,
        nodeCount: 80,
        elementTypes: { tetrahedron: 120 },
        blocks: [{ name: 'tile', elementCount: 120, dimension: 3 }],
        sidesets: [{ name: 'front', elementCount: 12 }],
        volumeTags: { tile: 1 },
        facetTags: { front: 1 },
        xdmf: {
            meshName: 'Grid',
            volumeTagName: 'Grid',
            facetTagName: 'Grid',
            volumeXdmf: VOLUME_FILE,
            volumeH5: `${WORKSPACE}/mesh/volume.h5`,
            facetXdmf: FACET_FILE,
            facetH5: `${WORKSPACE}/mesh/facet.h5`
        },
        quality: {
            minDihedralDeg: 24,
            maxDihedralDeg: 88,
            minAspectRatio: 1.1,
            maxAspectRatio: 4.2,
            meanAspectRatio: 2.1
        }
    }
};

interface Harness {
    capability: NukeCapability;
    exportService: FestimMeshExportService;
    documentStore: {
        document?: NukeCadDocument;
        uri?: string;
        dirty: boolean;
    };
    stateManager: {
        model?: CadModel;
        scriptPath?: string;
        setModel: ReturnType<typeof vi.fn>;
    };
    backend: {
        result: GeometryBuildResult;
        buildDocument: ReturnType<typeof vi.fn>;
        buildGeometry: ReturnType<typeof vi.fn>;
    };
    fileService: {
        write: ReturnType<typeof vi.fn>;
    };
    saveService: {
        result: CadDocumentSaveResult;
        save: ReturnType<typeof vi.fn>;
    };
}

function createHarness(): Harness {
    const documentStore: Harness['documentStore'] = {
        document: { units: 'mm', displayTolerance: 0.1 } as unknown as NukeCadDocument,
        uri: `file://${DOCUMENT_URI}`,
        dirty: false
    };
    const stateManager: Harness['stateManager'] = {
        model: { scriptPath: DOCUMENT_URI, result: { success: true } },
        setModel: vi.fn()
    };
    const backend: Harness['backend'] = {
        result: { ...BUILD_RESULT },
        buildDocument: vi.fn(async (_request: BuildDocumentRequest) => backend.result),
        buildGeometry: vi.fn(async (_request: GeometryBuildRequest) => backend.result)
    };
    const fileService: Harness['fileService'] = {
        write: vi.fn(async (_uri: URI, _content: string) => undefined)
    };
    const saveService: Harness['saveService'] = {
        result: { ok: true, uri: `file://${DOCUMENT_URI}`, path: DOCUMENT_URI },
        save: vi.fn(async () => saveService.result)
    };
    const exportService = new FestimMeshExportService(
        documentStore as unknown as CadDocumentStore,
        stateManager as unknown as NukeCadStateManager,
        backend as never,
        fileService as unknown as FileService,
        saveService as unknown as CadDocumentSaveService
    );
    const registered: NukeCapability[] = [];
    new NukeCadMeshCapabilities(exportService).registerCapabilities({
        register: (capability: NukeCapability) => registered.push(capability)
    } as unknown as NukeCapabilityRegistry);
    return {
        capability: registered.find((capability) => capability.id === MESH_FOR_FESTIM_ID)!,
        exportService,
        documentStore,
        stateManager,
        backend,
        fileService,
        saveService
    };
}

async function invoke(harness: Harness, input?: unknown): Promise<NukeCapabilityResult> {
    return harness.capability.invoke(input, { workspaceRoots: [WORKSPACE] });
}

describe('nuke.cad.meshForFestim capability', () => {
    it('meshes an active saved document, passes options, and returns the handoff and paths', async () => {
        const harness = createHarness();

        const result = await invoke(harness, {
            options: { meshSize: 0.2, meshMinSize: 0.1, meshMaxSize: 2, meshOrder: 2, regionMeshSizes: { tile: 0.15 } }
        });

        expect(result.ok).toBe(true);
        expect(harness.backend.buildDocument).toHaveBeenCalledWith({
            scriptPath: DOCUMENT_URI,
            tolerance: 0.1,
            exportMesh: true,
            exportXdmf: true,
            includeExteriorSideset: true,
            lengthScale: 0.001,
            meshSize: 0.2,
            meshMinSize: 0.1,
            meshMaxSize: 2,
            meshOrder: 2,
            regionMeshSizes: { tile: 0.15 }
        });
        expect(result.data).toMatchObject({
            success: true,
            manifestPath: MANIFEST_PATH,
            volumeFile: VOLUME_FILE,
            facetFile: FACET_FILE,
            warnings: ['Unmatched region refinement key "ghost" was ignored.']
        });
        expect(result.artifacts?.map((artifact) => artifact.path)).toEqual([VOLUME_FILE, FACET_FILE, MANIFEST_PATH]);
        expect(result.nextActions).toEqual([expect.objectContaining({ capability: 'nuke.festim.importCadMesh' })]);
        expect(result.message).toContain('separate confirmed step');
        expect(result.message).toContain(MANIFEST_PATH);
        expect(result.undoToken).toBeUndefined();
        expect(harness.fileService.write).toHaveBeenCalledTimes(1);
        expect(harness.stateManager.setModel).toHaveBeenCalledTimes(1);
    });

    it('refuses a dirty saved document by default and never opens a save dialog', async () => {
        const harness = createHarness();
        harness.documentStore.dirty = true;

        const result = await invoke(harness);

        expect(result.ok).toBe(false);
        expect(result.message).toContain('unsaved changes');
        expect(result.message).toContain('saveDirty: true');
        expect(harness.saveService.save).not.toHaveBeenCalled();
        expect(harness.backend.buildDocument).not.toHaveBeenCalled();
        expect(harness.fileService.write).not.toHaveBeenCalled();
        expect(harness.stateManager.setModel).not.toHaveBeenCalled();
    });

    it('saves a dirty document only when saveDirty is true', async () => {
        const harness = createHarness();
        harness.documentStore.dirty = true;
        harness.saveService.save.mockImplementation(async () => {
            harness.documentStore.dirty = false;
            return { ok: true, uri: `file://${DOCUMENT_URI}`, path: DOCUMENT_URI };
        });

        const result = await invoke(harness, { saveDirty: true });

        expect(result.ok).toBe(true);
        expect(harness.saveService.save).toHaveBeenCalledTimes(1);
        expect(harness.backend.buildDocument).toHaveBeenCalledTimes(1);
    });

    it('refuses an unsaved document and an empty CAD surface', async () => {
        const unsaved = createHarness();
        unsaved.documentStore.uri = undefined;
        const unsavedResult = await invoke(unsaved);
        expect(unsavedResult.ok).toBe(false);
        expect(unsavedResult.message).toContain('has not been saved');
        expect(unsaved.backend.buildDocument).not.toHaveBeenCalled();

        const empty = createHarness();
        empty.documentStore.document = undefined;
        empty.stateManager.model = undefined;
        const emptyResult = await invoke(empty);
        expect(emptyResult.ok).toBe(false);
        expect(emptyResult.message).toContain('No CAD model is active');
        expect(empty.backend.buildDocument).not.toHaveBeenCalled();
        expect(empty.backend.buildGeometry).not.toHaveBeenCalled();
    });

    it('reports a backend failure without writing a manifest or mutating CAD state', async () => {
        const harness = createHarness();
        harness.backend.result = { success: false, error: 'OCC build failed.' };

        const result = await invoke(harness);

        expect(result.ok).toBe(false);
        expect(result.message).toBe('OCC build failed.');
        expect(harness.fileService.write).not.toHaveBeenCalled();
        expect(harness.stateManager.setModel).not.toHaveBeenCalled();
    });

    it('reports a manifest write failure and does not claim success', async () => {
        const harness = createHarness();
        harness.fileService.write.mockRejectedValueOnce(new Error('disk full'));

        const result = await invoke(harness);

        expect(result.ok).toBe(false);
        expect(result.message).toContain('Failed to write the FESTIM mesh manifest: disk full');
        expect(result.data).toMatchObject({ success: false, volumeFile: VOLUME_FILE, facetFile: FACET_FILE });
        expect(harness.stateManager.setModel).not.toHaveBeenCalled();
    });

    it('rejects null and malformed options before calling the export service', async () => {
        const harness = createHarness();
        const exportSpy = vi.spyOn(harness.exportService, 'export');

        const nullResult = await invoke(harness, null);
        expect(nullResult.ok).toBe(false);
        expect(nullResult.message).toContain('must be an object');

        const result = await invoke(harness, { options: { meshOrder: 3 } });

        expect(result.ok).toBe(false);
        expect(result.message).toContain('meshOrder must be 1 or 2');
        expect(exportSpy).not.toHaveBeenCalled();
    });

    it('is a confirmed, non-undoable write with no MCP tag', () => {
        const harness = createHarness();

        expect(harness.capability.risk).toBe('write');
        expect(harness.capability.requiresConfirmation).toBe(true);
        expect(harness.capability.undoable).toBe(false);
        expect(harness.capability.annotations?.readOnlyHint).toBe(false);
        expect(harness.capability.tags ?? []).not.toContain('mcp');
        expect(harness.capability.outputSchema?.properties.success).toBeDefined();
    });
});
