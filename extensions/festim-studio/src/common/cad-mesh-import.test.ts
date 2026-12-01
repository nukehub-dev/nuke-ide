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
import { FUSION_LIBRARY } from './fusion-library';
import { FestimPythonExporter } from '../browser/script-generator/python-exporter';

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

/** Handoff view with the optional CAD interface links. */
type CadHandoffWithInterfaces = NukeCadMeshHandoff & {
    readonly interfaces?: readonly { surface: string; volumes: readonly [string, string] }[];
};

/** Attach CAD interface links to a base handoff. */
function withInterfaces(
    handoff: NukeCadMeshHandoff,
    interfaces: readonly { surface: string; volumes: readonly [string, string] }[]
): CadHandoffWithInterfaces {
    return { ...handoff, interfaces };
}

describe('buildFestimCadMeshProject', () => {
    it('creates a 3D XDMF scaffold with tagged subdomains and region links', () => {
        const { state, warnings } = buildFestimCadMeshProject(HANDOFF);
        expect(warnings).toEqual([]);
        expect(state.cadSource).toBe('/work/tokamak-blanket.nuke-cad');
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

    it('builds LTE interfaces from CAD interface surfaces and switches to the discontinuous family', () => {
        const { state, warnings } = buildFestimCadMeshProject(
            withInterfaces(
                {
                    ...HANDOFF,
                    sourceDocument: '/work/blanket-module.nuke-cad',
                    volumeTags: { copper: 2, eurofer: 3, tungsten: 1 },
                    facetTags: { front: 1, back: 2, w_cu: 3, cu_eurofer: 4 },
                    regionMaterials: { copper: 'Copper', eurofer: 'EUROFER97', tungsten: 'Tungsten' },
                    surfaceRoles: { front: 'boundary', back: 'boundary', w_cu: 'interface', cu_eurofer: 'interface' }
                },
                [
                    { surface: 'w_cu', volumes: ['tungsten', 'copper'] },
                    { surface: 'cu_eurofer', volumes: ['copper', 'eurofer'] }
                ]
            )
        );

        expect(state.materials).toEqual([
            { id: 1, name: 'Copper' },
            {
                id: 2,
                name: 'EUROFER97',
                library: 'eurofer97',
                citation: FUSION_LIBRARY.find((entry) => entry.id === 'eurofer97')?.citation
            },
            { id: 3, name: 'Tungsten', library: 'tungsten', citation: FUSION_LIBRARY.find((entry) => entry.id === 'tungsten')?.citation }
        ]);
        expect(state.subdomains).toEqual([
            { id: 2, kind: 'volume', name: 'copper', materialId: 1, material: 'Copper' },
            { id: 3, kind: 'volume', name: 'eurofer', materialId: 2, material: 'EUROFER97' },
            { id: 1, kind: 'volume', name: 'tungsten', materialId: 3, material: 'Tungsten' },
            { id: 2, kind: 'surface', name: 'back' },
            { id: 1, kind: 'surface', name: 'front' }
        ]);
        expect(state.subdomains.filter((entry) => entry.kind === 'surface').map((entry) => entry.name)).toEqual(['back', 'front']);
        expect(state.subdomains.some((entry) => entry.name === 'exterior')).toBe(false);
        expect(state.interfaces).toEqual([
            { id: 3, name: 'w_cu', subdomains: [1, 2], mode: 'lte', method: 'penalty', penaltyTerm: 10 },
            { id: 4, name: 'cu_eurofer', subdomains: [2, 3], mode: 'lte', method: 'penalty', penaltyTerm: 10 }
        ]);
        expect(state.problemKind).toBe('discontinuous');
        expect(state.discontinuousProblem).toEqual([{ id: 1, name: 'CAD interfaces' }]);
        expect(state.species).toEqual([{ id: 1, name: 'H', mobile: true, subdomains: [1, 2, 3] }]);
        expect(state.regionLinks).toEqual([
            { selector: 'back', id: 2, kind: 'surface', role: 'boundary' },
            { selector: 'copper', id: 2, kind: 'volume', materialId: 1 },
            { selector: 'eurofer', id: 3, kind: 'volume', materialId: 2 },
            { selector: 'front', id: 1, kind: 'surface', role: 'boundary' },
            { selector: 'tungsten', id: 1, kind: 'volume', materialId: 3 }
        ]);
        expect(state.regionLinks?.some((link) => link.selector === 'w_cu' || link.selector === 'cu_eurofer')).toBe(false);
        expect(state.exports).toEqual([
            { id: 1, kind: 'SpeciesExport', speciesId: 1, subdomainId: 2, filename: 'hydrogen_copper.vtkhdf', format: 'vtkhdf' },
            { id: 2, kind: 'SpeciesExport', speciesId: 1, subdomainId: 3, filename: 'hydrogen_eurofer.vtkhdf', format: 'vtkhdf' },
            { id: 3, kind: 'SpeciesExport', speciesId: 1, subdomainId: 1, filename: 'hydrogen_tungsten.vtkhdf', format: 'vtkhdf' },
            { id: 4, kind: 'TotalVolume', speciesId: 1, volumeId: 2, filename: 'hydrogen_copper_inventory.csv' },
            { id: 5, kind: 'TotalVolume', speciesId: 1, volumeId: 3, filename: 'hydrogen_eurofer_inventory.csv' },
            { id: 6, kind: 'TotalVolume', speciesId: 1, volumeId: 1, filename: 'hydrogen_tungsten_inventory.csv' }
        ]);
        expect(warnings).toEqual([
            'Imported material names from CAD: Copper, EUROFER97, Tungsten. Assign D0/ED or pick a fusion-library entry before running.'
        ]);
        const issues = validateFestimState(state).issues;
        expect(issues.filter((issue) => issue.category === 'interfaces' && issue.severity === 'error')).toEqual([]);
        expect(issues.filter((issue) => issue.category === 'species' && issue.severity === 'error')).toEqual([]);
    });

    it('skips unresolvable CAD interfaces with warnings and keeps the continuous scaffold', () => {
        const baseline = buildFestimCadMeshProject(HANDOFF).state;
        const { state, warnings } = buildFestimCadMeshProject(
            withInterfaces(HANDOFF, [
                { surface: 'ghost', volumes: ['blanket', 'first_wall'] },
                { surface: 'inlet', volumes: ['blanket', 'missing'] }
            ])
        );

        expect(warnings.some((warning) => warning.includes("'ghost'") && warning.includes('no emitted facet tag'))).toBe(true);
        expect(warnings.some((warning) => warning.includes("'inlet'") && warning.includes("volume 'missing'"))).toBe(true);
        expect(state.interfaces).toEqual([]);
        expect(state.problemKind).toBeUndefined();
        expect(state.discontinuousProblem).toBeUndefined();
        expect(state.species).toEqual([{ id: 1, name: 'H', mobile: true }]);
        expect(state.subdomains).toEqual(baseline.subdomains);
        expect(state.regionLinks).toEqual(baseline.regionLinks);
    });

    it('keeps the exterior fallback for a one-volume mesh without interface entries', () => {
        const { state, warnings } = buildFestimCadMeshProject({
            ...HANDOFF,
            volumeTags: { tile: 1 },
            facetTags: undefined
        });
        expect(warnings.some((warning) => warning.includes('no named surfaces'))).toBe(true);
        expect(state.subdomains).toEqual([
            { id: 1, kind: 'volume', name: 'tile' },
            { id: 1, kind: 'surface', name: 'exterior' }
        ]);
        expect(state.interfaces).toEqual([]);
        expect(state.problemKind).toBeUndefined();
        expect(state.species).toEqual([{ id: 1, name: 'H', mobile: true }]);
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

    it('adds one advisory warning for a poor-quality mesh and never blocks the scaffold', () => {
        const { state, warnings } = buildFestimCadMeshProject({
            ...HANDOFF,
            quality: {
                elementCount: 120,
                nodeCount: 48,
                minDihedralDeg: 6.5,
                maxDihedralDeg: 158,
                minAspectRatio: 1.2,
                maxAspectRatio: 72,
                meanAspectRatio: 4.5
            }
        });
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain('low quality');
        expect(warnings[0]).toContain('6.5°');
        expect(warnings[0]).toContain('72.0');
        expect(state.mesh).toHaveLength(1);
        expect(state.subdomains.length).toBeGreaterThan(0);
    });

    it('does not warn for a healthy quality summary', () => {
        const { warnings } = buildFestimCadMeshProject({
            ...HANDOFF,
            quality: {
                elementCount: 120,
                nodeCount: 48,
                minDihedralDeg: 25,
                maxDihedralDeg: 140,
                minAspectRatio: 1.2,
                maxAspectRatio: 4,
                meanAspectRatio: 2.2
            }
        });
        expect(warnings).toEqual([]);
    });

    it('creates one named material per unique CAD material, dedupes case variants, and binds volumes', () => {
        const tungstenCitation = FUSION_LIBRARY.find((entry) => entry.id === 'tungsten')?.citation;
        const euroferCitation = FUSION_LIBRARY.find((entry) => entry.id === 'eurofer97')?.citation;
        const { state, warnings } = buildFestimCadMeshProject({
            ...HANDOFF,
            volumeTags: { first_wall: 2, blanket: 1, shield: 3 },
            regionMaterials: { first_wall: 'Tungsten', blanket: 'tungsten', shield: 'EUROFER97' }
        });

        expect(state.materials).toEqual([
            { id: 1, name: 'EUROFER97', library: 'eurofer97', citation: euroferCitation },
            { id: 2, name: 'Tungsten', library: 'tungsten', citation: tungstenCitation }
        ]);
        expect(state.subdomains.filter((entry) => entry.kind === 'volume')).toEqual([
            { id: 1, kind: 'volume', name: 'blanket', materialId: 2, material: 'Tungsten' },
            { id: 2, kind: 'volume', name: 'first_wall', materialId: 2, material: 'Tungsten' },
            { id: 3, kind: 'volume', name: 'shield', materialId: 1, material: 'EUROFER97' }
        ]);
        expect(state.regionLinks).toEqual([
            { selector: 'blanket', id: 1, kind: 'volume', materialId: 2 },
            { selector: 'first_wall', id: 2, kind: 'volume', materialId: 2 },
            { selector: 'inlet', id: 1, kind: 'surface' },
            { selector: 'outlet', id: 2, kind: 'surface' },
            { selector: 'shield', id: 3, kind: 'volume', materialId: 1 }
        ]);
        expect(warnings).toContain(
            'Imported material names from CAD: EUROFER97, Tungsten. Assign D0/ED or pick a fusion-library entry before running.'
        );
    });

    it('never invents Arrhenius values and only marks exact fusion-library names', () => {
        const tungstenCitation = FUSION_LIBRARY.find((entry) => entry.id === 'tungsten')?.citation;
        const { state } = buildFestimCadMeshProject({
            ...HANDOFF,
            volumeTags: { tile: 1 },
            facetTags: { front: 1 },
            regionMaterials: { tile: ' tUnGsTeN ' }
        });
        const material = state.materials[0];
        expect(material).toEqual({ id: 1, name: 'tUnGsTeN', library: 'tungsten', citation: tungstenCitation });
        expect(material.d0).toBeUndefined();
        expect(material.eD).toBeUndefined();
        expect(material.kS0).toBeUndefined();
        expect(material.eKS).toBeUndefined();
        expect(material.solubilityLaw).toBeUndefined();
        expect(material.thermalConductivity).toBeUndefined();
        expect(validateFestimState(state).issues.some((issue) => issue.code === 'missing-diffusion')).toBe(true);

        const uncurated = buildFestimCadMeshProject({
            ...HANDOFF,
            volumeTags: { tile: 1 },
            facetTags: { front: 1 },
            regionMaterials: { tile: 'Inconel 718' }
        });
        expect(uncurated.state.materials).toEqual([{ id: 1, name: 'Inconel 718' }]);
    });

    it('copies surface roles by emitted tag name and tolerates blank roles', () => {
        const { state, warnings } = buildFestimCadMeshProject({
            ...HANDOFF,
            volumeTags: { tile: 1 },
            facetTags: { front: 2, back: 1, outlet: 3 },
            surfaceRoles: { front: 'plasma', back: 'coolant', outlet: '   ' }
        });

        expect(state.regionLinks).toEqual([
            { selector: 'back', id: 1, kind: 'surface', role: 'coolant' },
            { selector: 'front', id: 2, kind: 'surface', role: 'plasma' },
            { selector: 'outlet', id: 3, kind: 'surface' },
            { selector: 'tile', id: 1, kind: 'volume' }
        ]);
        expect(warnings).toEqual([]);
    });

    it('warns when a surface role names no emitted facet tag instead of dropping it silently', () => {
        const { warnings } = buildFestimCadMeshProject({
            ...HANDOFF,
            surfaceRoles: { ghost: 'symmetry' }
        });
        expect(warnings.some((warning) => warning.includes("selector 'ghost'") && warning.includes('not attached'))).toBe(true);
    });

    it('keeps the CAD source hint out of codegen and omits it when the handoff has no source', () => {
        const sourced = buildFestimCadMeshProject({
            ...HANDOFF,
            sourceDocument: '/work/source-hint-only.nuke-cad',
            volumeTags: { tile: 1 },
            facetTags: { front: 1 }
        });
        expect(sourced.state.cadSource).toBe('/work/source-hint-only.nuke-cad');

        const output = new FestimPythonExporter().generate(sourced.state);
        expect(output).not.toContain('/work/source-hint-only.nuke-cad');
        expect(output.toLowerCase()).not.toContain('cadsource');

        const unsourced = buildFestimCadMeshProject({ ...HANDOFF, sourceDocument: undefined });
        expect(unsourced.state.cadSource).toBeUndefined();
    });
});
