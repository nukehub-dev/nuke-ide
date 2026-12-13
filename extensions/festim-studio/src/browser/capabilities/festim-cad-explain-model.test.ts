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

import { describe, expect, it } from 'vitest';
import { NUKE_MESH_HANDOFF_VERSION, type NukeCadMeshHandoff } from 'nuke-core/lib/common';
import { buildFestimCadMeshProject } from '../../common/cad-mesh-import';
import { buildCadExplainEvidence } from './festim-cad-explain-model';
import { FestimCadExplainContextService } from './festim-cad-explain-context';

const HANDOFF: NukeCadMeshHandoff = {
    version: NUKE_MESH_HANDOFF_VERSION,
    sourceDocument: '/home/user/secret/tokamak-blanket.nuke-cad',
    volumeFile: '/home/user/secret/blanket.xdmf',
    facetFile: '/home/user/secret/blanket.facet.xdmf',
    meshName: 'Grid',
    volumeMeshtagsName: 'Grid',
    surfaceMeshtagsName: 'Grid',
    volumeTags: { first_wall: 2, blanket: 1 },
    facetTags: { interface_wall: 3, inlet: 1, outlet: 2 },
    meshDimension: 3,
    coordinateSystem: 'cartesian',
    regionMaterials: { blanket: 'EUROFER97', first_wall: 'Tungsten' },
    surfaceRoles: { inlet: 'inlet', outlet: 'outlet', interface_wall: 'interface' },
    interfaces: [{ surface: 'interface_wall', volumes: ['blanket', 'first_wall'] }],
    quality: {
        elementCount: 12000,
        nodeCount: 3000,
        minDihedralDeg: 5,
        maxDihedralDeg: 170,
        minAspectRatio: 1,
        maxAspectRatio: 80,
        meanAspectRatio: 4
    },
    warnings: ['Declared surface back was not emitted.']
};

describe('buildCadExplainEvidence', () => {
    it('returns bounded, redacted evidence with regions, surfaces, quality, scaffold effect, and warnings', () => {
        const scaffold = buildFestimCadMeshProject(HANDOFF);
        const evidence = buildCadExplainEvidence(HANDOFF, scaffold);

        expect(evidence.sourceDocument).toBe('tokamak-blanket.nuke-cad');
        expect(evidence.volumeFile).toBe('blanket.xdmf');
        expect(evidence.facetFile).toBe('blanket.facet.xdmf');
        expect(JSON.stringify(evidence)).not.toContain('/home/user/secret');

        expect(evidence.regions).toEqual([
            { tag: 'blanket', id: 1, material: 'EUROFER97' },
            { tag: 'first_wall', id: 2, material: 'Tungsten' }
        ]);
        expect(evidence.regionCount).toBe(2);
        expect(evidence.regionsTruncated).toBe(false);
        expect(evidence.surfaces).toEqual([
            { tag: 'inlet', id: 1, role: 'inlet', interface: false },
            { tag: 'interface_wall', id: 3, role: 'interface', interface: true },
            { tag: 'outlet', id: 2, role: 'outlet', interface: false }
        ]);
        expect(evidence.surfaceCount).toBe(3);

        expect(evidence.quality).toMatchObject({
            elementCount: 12000,
            nodeCount: 3000,
            minDihedralDeg: 5,
            maxAspectRatio: 80,
            belowMinDihedralThreshold: true,
            aboveMaxAspectThreshold: true
        });

        expect(evidence.materials.map((material) => material.name)).toEqual(['EUROFER97', 'Tungsten']);
        expect(evidence.scaffold.problemKind).toBe('discontinuous');
        expect(evidence.scaffold.volumeSubdomainCount).toBe(2);
        expect(evidence.scaffold.surfaceSubdomainCount).toBe(2);
        expect(evidence.scaffold.interfaces).toHaveLength(1);
        expect(evidence.scaffold.interfaces[0]).toMatchObject({ name: 'interface_wall', subdomains: [1, 2], method: 'penalty' });
        expect(evidence.scaffold.exports.map((entry) => entry.kind)).toContain('SpeciesExport');
        expect(evidence.scaffold.boundaryConditionHints).toEqual(
            expect.arrayContaining([
                { surface: 'inlet', subdomainId: 1, role: 'inlet' },
                { surface: 'outlet', subdomainId: 2, role: 'outlet' }
            ])
        );
        expect(evidence.scaffold.boundaryConditionHints.map((hint) => hint.surface)).not.toContain('interface_wall');
        expect(evidence.scaffold.notes.join(' ')).toContain('name-only');
        expect(evidence.scaffold.notes.join(' ')).toContain('No boundary conditions are created');

        expect(evidence.warnings.map((warning) => warning.message)).toContain('Declared surface back was not emitted.');
        expect(evidence.warnings.map((warning) => warning.message).join(' ')).toContain('low quality');
        expect(evidence.warningCount).toBe(scaffold.warnings.length);
        expect(evidence.caseCreated).toBe(scaffold.state.metadata.created);
    });

    it('caps regions, surfaces, and warnings at 20 with truncated flags', () => {
        const volumeTags: Record<string, number> = {};
        const facetTags: Record<string, number> = {};
        for (let index = 1; index <= 25; index += 1) {
            volumeTags[`volume_${String(index).padStart(2, '0')}`] = index;
            facetTags[`surface_${String(index).padStart(2, '0')}`] = index;
        }
        const handoff: NukeCadMeshHandoff = {
            version: NUKE_MESH_HANDOFF_VERSION,
            volumeFile: '/work/big.xdmf',
            facetFile: '/work/big.facet.xdmf',
            meshName: 'Grid',
            volumeMeshtagsName: 'Grid',
            surfaceMeshtagsName: 'Grid',
            volumeTags,
            facetTags,
            warnings: Array.from({ length: 25 }, (_entry, index) => `Handoff warning ${index + 1} at /work/secret/file_${index + 1}.xdmf`)
        };
        const evidence = buildCadExplainEvidence(handoff, buildFestimCadMeshProject(handoff));

        expect(evidence.sourceDocument).toBe('big.xdmf');
        expect(evidence.regions).toHaveLength(20);
        expect(evidence.regionCount).toBe(25);
        expect(evidence.regionsTruncated).toBe(true);
        expect(evidence.surfaces).toHaveLength(20);
        expect(evidence.surfaceCount).toBe(25);
        expect(evidence.surfacesTruncated).toBe(true);
        expect(evidence.warnings).toHaveLength(20);
        expect(evidence.warningsTruncated).toBe(true);
        expect(JSON.stringify(evidence)).not.toContain('/work/secret');
        expect(evidence.warnings[0].message).toContain('file_1.xdmf');
        expect(evidence.quality).toBeUndefined();
    });

    it('expires through the context service like the CFD snapshot', () => {
        const context = new FestimCadExplainContextService();
        expect(context.hasEvidence()).toBe(false);
        const evidence = buildCadExplainEvidence(HANDOFF, buildFestimCadMeshProject(HANDOFF));
        context.setEvidence(evidence);
        expect(context.hasEvidence()).toBe(true);
        const copy = context.getEvidence();
        expect(copy).toEqual(evidence);
        (copy!.regions as unknown[]).length = 0;
        expect(context.getEvidence()?.regions).toHaveLength(2);
        context.clear();
        expect(context.getEvidence()).toBeUndefined();
    });
});
