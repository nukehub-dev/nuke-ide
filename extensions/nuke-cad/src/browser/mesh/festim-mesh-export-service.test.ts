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

vi.mock('@theia/filesystem/lib/browser/file-service', () => ({ FileService: class FileService {} }));
vi.mock('@theia/filesystem/lib/browser/file-dialog', () => ({ FileDialogService: class FileDialogService {} }));

import { URI } from '@theia/core/lib/common/uri';
import type { FileService } from '@theia/filesystem/lib/browser/file-service';
import type { NukeCadDocument } from '../../common/cad-document';
import type { BuildDocumentRequest, GeometryBuildResult, GeometryBuildRequest } from '../../common/nuke-cad-protocol';
import type { CadDocumentSaveResult } from '../document/cad-document-save-service';
import type { CadDocumentSaveService } from '../document/cad-document-save-service';
import type { CadDocumentStore } from '../document/cad-document-store';
import type { CadModel, NukeCadStateManager } from '../state/nuke-cad-state-manager';
import { FestimMeshExportService } from './festim-mesh-export-service';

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
    service: FestimMeshExportService;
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
        failWrite?: boolean;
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
        write: vi.fn(async (_uri: URI, _content: string) => {
            if (fileService.failWrite === true) {
                throw new Error('disk full');
            }
        })
    };
    const saveService: Harness['saveService'] = {
        result: { ok: true, uri: `file://${DOCUMENT_URI}`, path: DOCUMENT_URI },
        save: vi.fn(async () => saveService.result)
    };
    const service = new FestimMeshExportService(
        documentStore as unknown as CadDocumentStore,
        stateManager as unknown as NukeCadStateManager,
        backend as never,
        fileService as unknown as FileService,
        saveService as unknown as CadDocumentSaveService
    );
    return { service, documentStore, stateManager, backend, fileService, saveService };
}

describe('FestimMeshExportService', () => {
    it('builds with the authored options, writes the manifest, and returns the handoff payload', async () => {
        const harness = createHarness();

        const result = await harness.service.export({
            options: { meshSize: 0.2, meshMinSize: 0.1, meshMaxSize: 2, meshOrder: 2, regionMeshSizes: { tile: 0.15 } }
        });

        expect(result.success).toBe(true);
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
        expect(harness.backend.buildGeometry).not.toHaveBeenCalled();
        expect(harness.fileService.write).toHaveBeenCalledTimes(1);
        const [manifestUri, content] = harness.fileService.write.mock.calls[0] as [URI, string];
        expect(manifestUri.path.toString()).toBe(MANIFEST_PATH);
        const handoff = JSON.parse(content);
        expect(handoff).toMatchObject({
            version: 1,
            sourceDocument: DOCUMENT_URI,
            volumeFile: VOLUME_FILE,
            facetFile: FACET_FILE,
            meshName: 'Grid',
            volumeMeshtagsName: 'Grid',
            surfaceMeshtagsName: 'Grid',
            volumeTags: { tile: 1 },
            facetTags: { front: 1 },
            coordinateSystem: 'cartesian'
        });
        expect(result).toMatchObject({
            success: true,
            manifestPath: MANIFEST_PATH,
            volumeFile: VOLUME_FILE,
            facetFile: FACET_FILE,
            warnings: ['Unmatched region refinement key "ghost" was ignored.']
        });
        expect(harness.stateManager.setModel).toHaveBeenCalledWith(
            expect.objectContaining({
                scriptPath: DOCUMENT_URI,
                result: expect.objectContaining({ xdmfPath: VOLUME_FILE, facetXdmfPath: FACET_FILE, meshSuccess: true })
            })
        );
    });

    it('passes no options through as linear elements and the legacy centimetre scale for scripts', async () => {
        const harness = createHarness();
        harness.documentStore.document = undefined;
        harness.stateManager.scriptPath = `${WORKSPACE}/script.py`;

        const result = await harness.service.export();

        expect(result.success).toBe(true);
        expect(harness.backend.buildGeometry).toHaveBeenCalledWith({
            scriptPath: `${WORKSPACE}/script.py`,
            exportMesh: true,
            exportXdmf: true,
            exportDagmc: false,
            includeExteriorSideset: true,
            lengthScale: 0.01,
            meshOrder: 1
        });
        expect(harness.backend.buildDocument).not.toHaveBeenCalled();
    });

    it('reports no active model without writing anything', async () => {
        const harness = createHarness();
        harness.documentStore.document = undefined;

        const result = await harness.service.export();

        expect(result).toEqual({ success: false, error: 'No CAD model is active. Open a saved CAD document or script first.' });
        expect(harness.backend.buildDocument).not.toHaveBeenCalled();
        expect(harness.fileService.write).not.toHaveBeenCalled();
    });

    it('refuses an unsaved document, a dirty document, and a sandboxed model', async () => {
        const unsaved = createHarness();
        unsaved.documentStore.uri = undefined;
        const unsavedResult = await unsaved.service.export();
        expect(unsavedResult.success).toBe(false);
        expect(unsavedResult.error).toContain('has not been saved');
        expect(unsaved.backend.buildDocument).not.toHaveBeenCalled();

        const dirty = createHarness();
        dirty.documentStore.dirty = true;
        const dirtyResult = await dirty.service.export();
        expect(dirtyResult.success).toBe(false);
        expect(dirtyResult.error).toContain('unsaved changes');
        expect(dirty.saveService.save).not.toHaveBeenCalled();
        expect(dirty.backend.buildDocument).not.toHaveBeenCalled();

        const sandboxed = createHarness();
        sandboxed.stateManager.model = { scriptPath: DOCUMENT_URI, result: { success: true }, sandboxed: true };
        const sandboxedResult = await sandboxed.service.export();
        expect(sandboxedResult.success).toBe(false);
        expect(sandboxedResult.error).toContain('Sandboxed AI models');
        expect(sandboxed.backend.buildDocument).not.toHaveBeenCalled();
    });

    it('saves a dirty document when saveDirty is true', async () => {
        const harness = createHarness();
        harness.documentStore.dirty = true;
        harness.saveService.save.mockImplementation(async () => {
            harness.documentStore.dirty = false;
            return { ok: true, uri: `file://${DOCUMENT_URI}`, path: DOCUMENT_URI };
        });

        const result = await harness.service.export({ saveDirty: true });

        expect(result.success).toBe(true);
        expect(harness.saveService.save).toHaveBeenCalledTimes(1);
        expect(harness.backend.buildDocument).toHaveBeenCalledTimes(1);
    });

    it('stops before meshing when the requested save fails', async () => {
        const harness = createHarness();
        harness.documentStore.dirty = true;
        harness.saveService.result = { ok: false, reason: 'error', message: 'read-only document' };

        const result = await harness.service.export({ saveDirty: true });

        expect(result).toEqual({ success: false, error: 'Failed to save the CAD document: read-only document' });
        expect(harness.backend.buildDocument).not.toHaveBeenCalled();
        expect(harness.fileService.write).not.toHaveBeenCalled();
    });

    it('reports an empty mesh without writing a manifest', async () => {
        const harness = createHarness();
        harness.backend.result = { ...BUILD_RESULT, meshReport: { ...BUILD_RESULT.meshReport!, elementCount: 0 } };

        const result = await harness.service.export();

        expect(result.success).toBe(false);
        expect(result.error).toContain('no volume elements');
        expect(harness.fileService.write).not.toHaveBeenCalled();
    });

    it('reports backend and mesh failures without writing a manifest', async () => {
        const backendFailure = createHarness();
        backendFailure.backend.result = { success: false, error: 'OCC build failed.' };
        const failedBuild = await backendFailure.service.export();
        expect(failedBuild).toEqual({ success: false, error: 'OCC build failed.' });
        expect(backendFailure.fileService.write).not.toHaveBeenCalled();

        const meshFailure = createHarness();
        meshFailure.backend.result = { ...BUILD_RESULT, meshSuccess: false, meshError: 'gmsh found no volume.' };
        const failedMesh = await meshFailure.service.export();
        expect(failedMesh).toMatchObject({ success: false, error: 'gmsh found no volume.' });
        expect(meshFailure.fileService.write).not.toHaveBeenCalled();
    });

    it('reports an invalid tag map without writing a manifest', async () => {
        const harness = createHarness();
        harness.backend.result = {
            ...BUILD_RESULT,
            meshReport: { ...BUILD_RESULT.meshReport!, volumeTags: { tile: 0 } }
        };

        const result = await harness.service.export();

        expect(result.success).toBe(false);
        expect(result.error).toContain("volume tag 'tile' has id 0");
        expect(harness.fileService.write).not.toHaveBeenCalled();
    });

    it('refuses an explicit URI that is not the active document', async () => {
        const harness = createHarness();

        const result = await harness.service.export({ uri: `${WORKSPACE}/other.nuke-cad` });

        expect(result.success).toBe(false);
        expect(result.error).toContain('not active');
        expect(harness.backend.buildDocument).not.toHaveBeenCalled();
    });

    it('reports a manifest write failure and does not claim success', async () => {
        const harness = createHarness();
        harness.fileService.failWrite = true;

        const result = await harness.service.export();

        expect(result.success).toBe(false);
        expect(result.error).toContain('Failed to write the FESTIM mesh manifest: disk full');
        expect(result.volumeFile).toBe(VOLUME_FILE);
        expect(result.facetFile).toBe(FACET_FILE);
    });

    it('separates the build from manifest writing for dialog confirmation', async () => {
        const harness = createHarness();

        const build = await harness.service.build();
        expect(build.success).toBe(true);
        expect(build.handoff).toBeDefined();
        expect(build.manifestPath).toBe(MANIFEST_PATH);
        expect(build.assessment?.elementCount).toBe(120);
        expect(build.buildResult).toBeDefined();
        expect(harness.fileService.write).not.toHaveBeenCalled();

        const written = await harness.service.writeManifest(build.handoff!, build.buildResult);
        expect(written).toEqual({ ok: true, manifestPath: MANIFEST_PATH });
        expect(harness.fileService.write).toHaveBeenCalledTimes(1);
    });
});
