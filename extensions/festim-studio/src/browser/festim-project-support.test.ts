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
import { URI } from '@theia/core/lib/common/uri';
import type { FileService } from '@theia/filesystem/lib/browser/file-service';
import { UNIT_SQUARE_2D_MESH_FILES } from '../common/unit-square-2d-mesh';
import { ARC_BLANKET_SECTOR_MESH_FILES } from '../common/arc-blanket-sector-mesh';
import { MICROSTRUCTURE_2D_MESH_FILES } from '../common/microstructure-2d-mesh';
import { ARC_BLANKET_SECTOR_TEMPLATE_MESH_DIRECTORY } from '../common/project-templates';
import { MICROSTRUCTURE_2D_TEMPLATE_MESH_DIRECTORY, UNIT_SQUARE_2D_TEMPLATE_MESH_DIRECTORY } from '../common/project-templates';
import { materializeBundledFestimMesh } from './festim-project-support';

const WORKSPACE = '/workspace';
const MESH_DIRECTORY = `${WORKSPACE}/${UNIT_SQUARE_2D_TEMPLATE_MESH_DIRECTORY}`;
const MICROSTRUCTURE_MESH_DIRECTORY = `${WORKSPACE}/${MICROSTRUCTURE_2D_TEMPLATE_MESH_DIRECTORY}`;
const MESH_FILES = ['facet.h5', 'facet.xdmf', 'volume.h5', 'volume.xdmf'];

class FakeFileService {
    readonly directories = new Set<string>([WORKSPACE]);
    readonly files = new Map<string, string>();

    readonly exists = vi.fn(
        async (uri: URI): Promise<boolean> => this.directories.has(uri.path.toString()) || this.files.has(uri.path.toString())
    );

    readonly createFolder = vi.fn(async (uri: URI): Promise<void> => {
        this.directories.add(uri.path.toString());
    });

    readonly writeFile = vi.fn(async (uri: URI, content: { toString(): string }): Promise<void> => {
        this.files.set(uri.path.toString(), content.toString());
    });

    asService(): FileService {
        return this as unknown as FileService;
    }
}

describe('materializeBundledFestimMesh for 2D templates', () => {
    it.each(['heat-transfer', 'advection-diffusion'])('writes the four unit-square files for %s', async (templateId) => {
        const fileService = new FakeFileService();
        const result = await materializeBundledFestimMesh(fileService.asService(), new URI(`file://${WORKSPACE}`), templateId);

        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        expect(result.mesh.directory).toBe(MESH_DIRECTORY);
        expect(result.mesh.volumeFile).toBe(`${MESH_DIRECTORY}/volume.xdmf`);
        expect(result.mesh.facetFile).toBe(`${MESH_DIRECTORY}/facet.xdmf`);
        expect(result.mesh.files.map((file) => file.name).sort()).toEqual(MESH_FILES);
        expect([...result.mesh.createdFiles].sort()).toEqual(MESH_FILES.map((name) => `${MESH_DIRECTORY}/${name}`));
        expect(result.mesh.reusedFiles).toEqual([]);
        expect(fileService.writeFile).toHaveBeenCalledTimes(4);
        expect(Object.keys(UNIT_SQUARE_2D_MESH_FILES).sort()).toEqual(MESH_FILES);
        for (const name of MESH_FILES) {
            expect(fileService.files.has(`${MESH_DIRECTORY}/${name}`)).toBe(true);
        }
    });

    it('reuses the same unit-square mesh for a second 2D template', async () => {
        const fileService = new FakeFileService();
        const root = new URI(`file://${WORKSPACE}`);
        const first = await materializeBundledFestimMesh(fileService.asService(), root, 'heat-transfer');
        const second = await materializeBundledFestimMesh(fileService.asService(), root, 'advection-diffusion');

        expect(first.ok && second.ok).toBe(true);
        if (!first.ok || !second.ok) {
            return;
        }
        expect(second.mesh.directory).toBe(first.mesh.directory);
        expect(second.mesh.createdFiles).toEqual([]);
        expect([...second.mesh.reusedFiles].sort()).toEqual(MESH_FILES.map((name) => `${MESH_DIRECTORY}/${name}`));
        expect(fileService.writeFile).toHaveBeenCalledTimes(4);
    });

    it('writes the four bundled Voronoi microstructure files for microstructure-2d', async () => {
        const fileService = new FakeFileService();
        const result = await materializeBundledFestimMesh(fileService.asService(), new URI(`file://${WORKSPACE}`), 'microstructure-2d');

        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        expect(result.mesh.directory).toBe(MICROSTRUCTURE_MESH_DIRECTORY);
        expect(result.mesh.volumeFile).toBe(`${MICROSTRUCTURE_MESH_DIRECTORY}/volume.xdmf`);
        expect(result.mesh.facetFile).toBe(`${MICROSTRUCTURE_MESH_DIRECTORY}/facet.xdmf`);
        expect(result.mesh.files.map((file) => file.name).sort()).toEqual(MESH_FILES);
        expect([...result.mesh.createdFiles].sort()).toEqual(MESH_FILES.map((name) => `${MICROSTRUCTURE_MESH_DIRECTORY}/${name}`));
        expect(result.mesh.reusedFiles).toEqual([]);
        expect(fileService.writeFile).toHaveBeenCalledTimes(4);
        expect(Object.keys(MICROSTRUCTURE_2D_MESH_FILES).sort()).toEqual(MESH_FILES);
        for (const name of MESH_FILES) {
            expect(fileService.files.has(`${MICROSTRUCTURE_MESH_DIRECTORY}/${name}`)).toBe(true);
        }
        // The microstructure payload does not collide with the unit-square fixture.
        expect(fileService.files.has(`${MESH_DIRECTORY}/volume.xdmf`)).toBe(false);
        expect(Buffer.from(MICROSTRUCTURE_2D_MESH_FILES['volume.h5'], 'base64').length).toBeGreaterThan(
            Buffer.from(UNIT_SQUARE_2D_MESH_FILES['volume.h5'], 'base64').length
        );
    });

    it('writes the bundled ARC V3A blanket-sector mesh for arc-blanket-sector', async () => {
        const fileService = new FakeFileService();
        const result = await materializeBundledFestimMesh(fileService.asService(), new URI(`file://${WORKSPACE}`), 'arc-blanket-sector');

        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        expect(result.mesh.directory).toBe(`${WORKSPACE}/${ARC_BLANKET_SECTOR_TEMPLATE_MESH_DIRECTORY}`);
        expect(result.mesh.volumeFile).toBe(`${WORKSPACE}/${ARC_BLANKET_SECTOR_TEMPLATE_MESH_DIRECTORY}/volume.xdmf`);
        expect(result.mesh.facetFile).toBe(`${WORKSPACE}/${ARC_BLANKET_SECTOR_TEMPLATE_MESH_DIRECTORY}/facet.xdmf`);
        expect(result.mesh.files.map((file) => file.name).sort()).toEqual(MESH_FILES);
        expect(Object.keys(ARC_BLANKET_SECTOR_MESH_FILES).sort()).toEqual(MESH_FILES);
        expect(Buffer.from(ARC_BLANKET_SECTOR_MESH_FILES['volume.h5'], 'base64').length).toBeGreaterThan(100_000);
    });

    it('refuses a template without a bundled mesh', async () => {
        const fileService = new FakeFileService();
        const result = await materializeBundledFestimMesh(fileService.asService(), new URI(`file://${WORKSPACE}`), 'tds-1d');

        expect(result).toEqual({ ok: false, message: "Template 'tds-1d' has no bundled mesh." });
        expect(fileService.writeFile).not.toHaveBeenCalled();
    });
});
