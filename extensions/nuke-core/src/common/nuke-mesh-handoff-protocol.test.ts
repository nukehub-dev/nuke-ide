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

import { describe, expect, it } from 'vitest';
import { NUKE_MESH_HANDOFF_VERSION, isNukeCadMeshHandoff, type NukeCadMeshHandoff } from './nuke-mesh-handoff-protocol';

const VALID: NukeCadMeshHandoff = {
    version: NUKE_MESH_HANDOFF_VERSION,
    sourceDocument: '/workspace/tokamak.nuke-cad',
    volumeFile: '/workspace/tokamak.xdmf',
    facetFile: '/workspace/tokamak.facet.xdmf',
    meshName: 'Grid',
    volumeMeshtagsName: 'Grid',
    surfaceMeshtagsName: 'Grid',
    volumeTags: { outboard_blanket: 1, first_wall: 2 },
    facetTags: { inlet: 1, outlet: 2 },
    coordinateSystem: 'cartesian'
};

describe('isNukeCadMeshHandoff', () => {
    it('accepts a complete manifest', () => {
        expect(isNukeCadMeshHandoff(VALID)).toBe(true);
    });

    it('accepts a manifest without optional tag maps or source', () => {
        const { volumeTags: _volumeTags, facetTags: _facetTags, sourceDocument: _source, ...minimal } = VALID;
        expect(isNukeCadMeshHandoff(minimal)).toBe(true);
    });

    it('rejects an unsupported version, missing paths, and invalid tags', () => {
        expect(isNukeCadMeshHandoff({ ...VALID, version: 2 })).toBe(false);
        expect(isNukeCadMeshHandoff({ ...VALID, volumeFile: '   ' })).toBe(false);
        expect(isNukeCadMeshHandoff({ ...VALID, facetFile: undefined })).toBe(false);
        expect(isNukeCadMeshHandoff({ ...VALID, volumeTags: { blanket: 0 } })).toBe(false);
        expect(isNukeCadMeshHandoff({ ...VALID, facetTags: { '': 1 } })).toBe(false);
        expect(isNukeCadMeshHandoff({ ...VALID, coordinateSystem: 'polar' })).toBe(false);
        expect(isNukeCadMeshHandoff(null)).toBe(false);
        expect(isNukeCadMeshHandoff([])).toBe(false);
    });

    it('rejects duplicate or non-integer tag ids', () => {
        expect(isNukeCadMeshHandoff({ ...VALID, facetTags: { inlet: 1, outlet: 1 } })).toBe(false);
        expect(isNukeCadMeshHandoff({ ...VALID, volumeTags: { blanket: 1.5 } })).toBe(false);
        expect(isNukeCadMeshHandoff({ ...VALID, facetTags: { inlet: -1 } })).toBe(false);
    });

    it('accepts and validates optional handoff warnings', () => {
        expect(isNukeCadMeshHandoff({ ...VALID, warnings: ['Declared surface back was not emitted.'] })).toBe(true);
        expect(isNukeCadMeshHandoff({ ...VALID, warnings: [] })).toBe(true);
        expect(isNukeCadMeshHandoff({ ...VALID, warnings: 'back missing' })).toBe(false);
        expect(isNukeCadMeshHandoff({ ...VALID, warnings: [''] })).toBe(false);
    });

    it('accepts the optional quality summary and report path', () => {
        const enriched = {
            ...VALID,
            quality: {
                elementCount: 128,
                nodeCount: 64,
                minDihedralDeg: 20,
                maxDihedralDeg: 140,
                minAspectRatio: 1.1,
                maxAspectRatio: 4.2,
                meanAspectRatio: 2.1
            },
            qualityReportPath: '/workspace/tokamak.mesh.report.json'
        };
        expect(isNukeCadMeshHandoff(enriched)).toBe(true);
        expect(isNukeCadMeshHandoff({ ...enriched, quality: { ...enriched.quality, elementCount: 1.5 } })).toBe(false);
        expect(isNukeCadMeshHandoff({ ...enriched, quality: { ...enriched.quality, maxAspectRatio: 'wide' } })).toBe(false);
        expect(isNukeCadMeshHandoff({ ...enriched, qualityReportPath: '  ' })).toBe(false);
    });

    it('accepts region material and surface role maps keyed by tag name', () => {
        expect(
            isNukeCadMeshHandoff({
                ...VALID,
                regionMaterials: { first_wall: 'tungsten', outboard_blanket: 'Li4SiO4' },
                surfaceRoles: { inlet: 'coolant', outlet: 'coolant' }
            })
        ).toBe(true);
        expect(isNukeCadMeshHandoff({ ...VALID, regionMaterials: { first_wall: '' } })).toBe(false);
        expect(isNukeCadMeshHandoff({ ...VALID, surfaceRoles: { '': 'boundary' } })).toBe(false);
        expect(isNukeCadMeshHandoff({ ...VALID, surfaceRoles: { inlet: 2 } })).toBe(false);
    });
});
