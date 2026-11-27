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
import { NUKE_MESH_HANDOFF_VERSION, type NukeCadMeshHandoff } from 'nuke-core/lib/common';
import { buildFestimCadMeshProject } from './cad-mesh-import';
import { validateFestimState } from './festim-state-schema';

const HANDOFF: NukeCadMeshHandoff = {
    version: NUKE_MESH_HANDOFF_VERSION,
    sourceDocument: '/work/tokamak-blanket.nuke-cad',
    volumeFile: '/work/blanket.xdmf',
    facetFile: '/work/blanket.facet.xdmf',
    meshName: 'Grid',
    volumeMeshtagsName: 'Grid',
    surfaceMeshtagsName: 'Grid',
    volumeTags: { first_wall: 2, blanket: 1 },
    facetTags: { outlet: 2, inlet: 1 },
    meshDimension: 3,
    coordinateSystem: 'cartesian'
};

describe('buildFestimCadMeshProject', () => {
    it('creates a 3D XDMF scaffold with tagged subdomains and region links', () => {
        const { state, warnings } = buildFestimCadMeshProject(HANDOFF);
        expect(warnings).toEqual([]);
        expect(state.metadata.name).toBe('tokamak-blanket');
        expect(state.mesh).toEqual([
            {
                id: 1,
                kind: 'xdmf',
                name: 'tokamak-blanket',
                coordinateSystem: 'cartesian',
                meshDimension: 3,
                volumeFile: '/work/blanket.xdmf',
                facetFile: '/work/blanket.facet.xdmf',
                meshName: 'Grid',
                volumeMeshtagsName: 'Grid',
                surfaceMeshtagsName: 'Grid'
            }
        ]);
        expect(state.subdomains).toEqual([
            { id: 1, kind: 'volume', name: 'blanket' },
            { id: 2, kind: 'volume', name: 'first_wall' },
            { id: 1, kind: 'surface', name: 'inlet' },
            { id: 2, kind: 'surface', name: 'outlet' }
        ]);
        expect(state.regionLinks).toEqual([
            { selector: 'blanket', id: 1, kind: 'volume' },
            { selector: 'first_wall', id: 2, kind: 'volume' },
            { selector: 'inlet', id: 1, kind: 'surface' },
            { selector: 'outlet', id: 2, kind: 'surface' }
        ]);
        expect(state.species).toEqual([{ id: 1, name: 'H', mobile: true }]);
        expect(state.initialConditions.map((entry) => entry.volumeId)).toEqual([1, 2]);
        expect(state.exports).toEqual([
            { id: 1, kind: 'SpeciesExport', speciesId: 1, filename: 'hydrogen.vtkhdf', format: 'vtkhdf' },
            { id: 2, kind: 'TotalVolume', speciesId: 1, volumeId: 1, filename: 'hydrogen_inventory.csv' }
        ]);
        expect(state.settings.transient).toBe(true);
        expect(state.settings.finalTime).toBe(3600);
    });

    it('creates two named surface subdomains from two facet tags without the exterior fallback', () => {
        const { state, warnings } = buildFestimCadMeshProject({
            ...HANDOFF,
            volumeTags: { tile: 1 },
            facetTags: { front: 2, back: 1 }
        });
        expect(warnings).toEqual([]);
        expect(state.subdomains).toEqual([
            { id: 1, kind: 'volume', name: 'tile' },
            { id: 1, kind: 'surface', name: 'back' },
            { id: 2, kind: 'surface', name: 'front' }
        ]);
        expect(state.regionLinks).toEqual([
            { selector: 'back', id: 1, kind: 'surface' },
            { selector: 'front', id: 2, kind: 'surface' },
            { selector: 'tile', id: 1, kind: 'volume' }
        ]);
        expect(state.subdomains.some((entry) => entry.kind === 'surface' && entry.name === 'exterior')).toBe(false);
        expect(validateFestimState(state).issues.filter((issue) => issue.category === 'mesh')).toEqual([]);
    });

    it('falls back to one volume and one exterior surface when the report has no tags', () => {
        const { state, warnings } = buildFestimCadMeshProject({
            ...HANDOFF,
            volumeTags: undefined,
            facetTags: undefined
        });
        expect(warnings[0]).toContain('no volume tags');
        expect(warnings.some((warning) => warning.includes('no named surfaces'))).toBe(true);
        expect(state.subdomains).toEqual([
            { id: 1, kind: 'volume', name: 'volume' },
            { id: 1, kind: 'surface', name: 'exterior' }
        ]);
        expect(state.regionLinks).toBeUndefined();
        expect(state.initialConditions[0].volumeId).toBe(1);
    });

    it('skips duplicate or invalid tag ids and keeps the mesh/region-link validation clean', () => {
        const { state, warnings } = buildFestimCadMeshProject({
            ...HANDOFF,
            volumeTags: { blanket: 1, armour: 1 },
            facetTags: { inlet: 3, outlet: 3, leak: 0 }
        });
        expect(warnings.some((warning) => warning.includes('duplicate volume tags'))).toBe(true);
        expect(warnings.some((warning) => warning.includes('duplicate facet tags'))).toBe(true);
        expect(warnings.some((warning) => warning.includes('invalid facet tags'))).toBe(true);
        expect(state.subdomains).toEqual([
            { id: 1, kind: 'volume', name: 'armour' },
            { id: 3, kind: 'surface', name: 'inlet' }
        ]);
        const result = validateFestimState(state);
        const meshIssues = result.issues.filter((issue) => issue.category === 'mesh');
        expect(meshIssues).toEqual([]);
    });

    it('ignores an exterior tag that shares the map with named surfaces', () => {
        const { state, warnings } = buildFestimCadMeshProject({
            ...HANDOFF,
            volumeTags: { tile: 1 },
            facetTags: { exterior: 1, front: 2 }
        });
        expect(warnings.some((warning) => warning.includes('Ignored the exterior fallback'))).toBe(true);
        expect(state.subdomains).toEqual([
            { id: 1, kind: 'volume', name: 'tile' },
            { id: 2, kind: 'surface', name: 'front' }
        ]);
    });

    it('surfaces handoff warnings from the CAD mesher', () => {
        const { warnings } = buildFestimCadMeshProject({
            ...HANDOFF,
            warnings: ["The CAD region manifest declares surface 'back', but the mesher did not emit it."]
        });
        expect(warnings[0]).toContain("declares surface 'back'");
    });
});
