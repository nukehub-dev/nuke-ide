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
import { isNukeCadMeshHandoff } from 'nuke-core/lib/common';
import type { GeometryBuildResult, MeshQualityReport } from './nuke-cad-protocol';
import { buildFestimMeshHandoff, festimLengthScale } from './festim-mesh-handoff';

const REPORT: MeshQualityReport = {
    elementCount: 128,
    nodeCount: 64,
    elementTypes: { tetra: 128 },
    blocks: [{ name: 'armour', elementCount: 64, dimension: 3 }],
    volumeTags: { armour: 1, substrate: 2 },
    facetTags: { inlet: 1, outlet: 2 },
    xdmf: {
        meshName: 'Grid',
        volumeTagName: 'Grid',
        facetTagName: 'Grid',
        volumeXdmf: '/work/component.xdmf',
        volumeH5: '/work/component.h5',
        facetXdmf: '/work/component.facet.xdmf',
        facetH5: '/work/component.facet.h5'
    },
    quality: {
        minDihedralDeg: 20,
        maxDihedralDeg: 140,
        minAspectRatio: 1.1,
        maxAspectRatio: 4.2,
        meanAspectRatio: 2.1
    }
};

const BUILD: GeometryBuildResult = {
    success: true,
    solidCount: 2,
    meshSuccess: true,
    xdmfPath: '/work/component.xdmf',
    facetXdmfPath: '/work/component.facet.xdmf',
    meshReport: REPORT
};

describe('buildFestimMeshHandoff', () => {
    it('builds a payload from the XDMF pair and tag report', () => {
        const result = buildFestimMeshHandoff('/work/component.nuke-cad', BUILD);
        expect(result.error).toBeUndefined();
        expect(result.handoff).toEqual({
            version: 1,
            sourceDocument: '/work/component.nuke-cad',
            volumeFile: '/work/component.xdmf',
            facetFile: '/work/component.facet.xdmf',
            meshName: 'Grid',
            volumeMeshtagsName: 'Grid',
            surfaceMeshtagsName: 'Grid',
            volumeTags: { armour: 1, substrate: 2 },
            facetTags: { inlet: 1, outlet: 2 },
            meshDimension: 3,
            quality: {
                elementCount: 128,
                nodeCount: 64,
                minDihedralDeg: 20,
                maxDihedralDeg: 140,
                minAspectRatio: 1.1,
                maxAspectRatio: 4.2,
                meanAspectRatio: 2.1
            },
            coordinateSystem: 'cartesian'
        });
        expect(isNukeCadMeshHandoff(result.handoff)).toBe(true);
    });

    it('carries the quality report path and region annotations keyed by tag name', () => {
        const result = buildFestimMeshHandoff('/work/tile.nuke-cad', {
            ...BUILD,
            meshReportPath: '/work/component.mesh.report.json',
            meshReport: { ...REPORT, volumeTags: { armour: 3, substrate: 1 }, facetTags: { outlet: 2, inlet: 1 } },
            regionManifest: {
                version: 1,
                volumes: [
                    { selector: 'armour.bodies', name: 'armour', material: 'tungsten' },
                    { selector: 'substrate', material: 'eurofer97' }
                ],
                surfaces: [
                    { selector: 'inlet.faces', name: 'inlet', role: 'coolant' },
                    { selector: 'outlet', role: 'boundary' }
                ]
            }
        });
        expect(result.error).toBeUndefined();
        expect(result.handoff?.qualityReportPath).toBe('/work/component.mesh.report.json');
        expect(result.handoff?.regionMaterials).toEqual({ armour: 'tungsten', substrate: 'eurofer97' });
        expect(result.handoff?.surfaceRoles).toEqual({ inlet: 'coolant', outlet: 'boundary' });
        expect(Object.keys(result.handoff?.regionMaterials ?? {})).toEqual(['armour', 'substrate']);
        expect(Object.keys(result.handoff?.surfaceRoles ?? {})).toEqual(['inlet', 'outlet']);
        expect(isNukeCadMeshHandoff(result.handoff)).toBe(true);
    });

    it('omits empty and unresolved region annotations instead of writing blank values', () => {
        const result = buildFestimMeshHandoff(undefined, {
            ...BUILD,
            regionManifest: {
                version: 1,
                volumes: [
                    { selector: 'armour', name: 'armour', material: '   ' },
                    { selector: 'substrate', name: 'substrate' }
                ],
                surfaces: [{ selector: 'inlet', name: 'inlet' }]
            }
        });
        expect(result.error).toBeUndefined();
        expect(result.handoff?.regionMaterials).toBeUndefined();
        expect(result.handoff?.surfaceRoles).toBeUndefined();
    });

    it('keys surface roles by the emitted facet tags only, never the ignored exterior fallback', () => {
        const result = buildFestimMeshHandoff(undefined, {
            ...BUILD,
            meshReport: { ...REPORT, facetTags: { exterior: 1, front: 2 } },
            regionManifest: {
                version: 1,
                volumes: [],
                surfaces: [
                    { selector: 'front', name: 'front', role: 'boundary' },
                    { selector: 'exterior', name: 'exterior', role: 'boundary' }
                ]
            }
        });
        expect(result.handoff?.facetTags).toEqual({ front: 2 });
        expect(result.handoff?.surfaceRoles).toEqual({ front: 'boundary' });
    });

    it('omits a quality summary with non-finite metrics rather than writing an invalid manifest', () => {
        const result = buildFestimMeshHandoff(undefined, {
            ...BUILD,
            meshReport: { ...REPORT, quality: { ...REPORT.quality, maxAspectRatio: Number.NaN } }
        });
        expect(result.handoff?.quality).toBeUndefined();
    });

    it('keeps 1-based ids and sorts two named surfaces by name', () => {
        const result = buildFestimMeshHandoff('/work/tile.nuke-cad', {
            ...BUILD,
            meshReport: { ...REPORT, volumeTags: { tile: 1 }, facetTags: { front: 2, back: 1 } },
            regionManifest: {
                version: 1,
                volumes: [{ selector: 'tile', name: 'tile' }],
                surfaces: [
                    { selector: 'tile', side: '+z', name: 'front' },
                    { selector: 'tile', side: '-z', name: 'back' }
                ]
            }
        });
        expect(result.error).toBeUndefined();
        expect(result.handoff?.facetTags).toEqual({ back: 1, front: 2 });
        expect(Object.keys(result.handoff?.facetTags ?? {})).toEqual(['back', 'front']);
        expect(result.warnings).toBeUndefined();
    });

    it('warns when a declared surface is not emitted instead of dropping it silently', () => {
        const result = buildFestimMeshHandoff(undefined, {
            ...BUILD,
            meshReport: { ...REPORT, volumeTags: { tile: 1 }, facetTags: { front: 1 } },
            regionManifest: {
                version: 1,
                volumes: [{ selector: 'tile', name: 'tile' }],
                surfaces: [
                    { selector: 'tile', side: '+z', name: 'front' },
                    { selector: 'tile', side: '-z', name: 'back' }
                ]
            }
        });
        expect(result.error).toBeUndefined();
        expect(result.handoff?.facetTags).toEqual({ front: 1 });
        expect(result.warnings?.join('\n')).toContain("declares surface 'back'");
        expect(result.handoff?.warnings).toEqual(result.warnings);
    });

    it('drops an exterior fallback that shares the map with named surfaces', () => {
        const result = buildFestimMeshHandoff(undefined, {
            ...BUILD,
            meshReport: { ...REPORT, facetTags: { exterior: 1, front: 2 } }
        });
        expect(result.handoff?.facetTags).toEqual({ front: 2 });
        expect(result.warnings?.join('\n')).toContain('exterior fallback');
    });

    it('omits an empty facet map so FESTIM uses its exterior fallback', () => {
        const result = buildFestimMeshHandoff(undefined, {
            ...BUILD,
            meshReport: { ...REPORT, volumeTags: { tile: 1 }, facetTags: {} }
        });
        expect(result.handoff?.facetTags).toBeUndefined();
        expect(result.handoff?.volumeTags).toEqual({ tile: 1 });
    });

    it('refuses duplicate or zero tag ids', () => {
        expect(
            buildFestimMeshHandoff(undefined, { ...BUILD, meshReport: { ...REPORT, facetTags: { inlet: 1, outlet: 1 } } }).error
        ).toContain('repeats id 1');
        expect(buildFestimMeshHandoff(undefined, { ...BUILD, meshReport: { ...REPORT, volumeTags: { armour: 0 } } }).error).toContain(
            'positive integers'
        );
        expect(buildFestimMeshHandoff(undefined, { ...BUILD, meshReport: { ...REPORT, facetTags: { inlet: -2 } } }).error).toContain(
            'positive integers'
        );
    });

    it('emits interface surfaces between emitted volume tags, sorted by surface name', () => {
        const result = buildFestimMeshHandoff('/work/layer.nuke-cad', {
            ...BUILD,
            meshReport: {
                ...REPORT,
                volumeTags: { w_cu: 1, cu: 2, eurofer: 3 },
                facetTags: { front: 1, back: 2, w_cu: 3, cu_eurofer: 4 }
            },
            regionManifest: {
                version: 1,
                volumes: [
                    { selector: 'w_cu.bodies', name: 'w_cu', material: 'tungsten' },
                    { selector: 'cu.bodies', name: 'cu', material: 'copper' },
                    { selector: 'eurofer.bodies', name: 'eurofer', material: 'eurofer97' }
                ],
                surfaces: [
                    { selector: 'w_cu', side: '+z', name: 'front', role: 'boundary' },
                    { selector: 'eurofer', side: '-z', name: 'back', role: 'boundary' },
                    { selector: 'w_cu|cu', name: 'w_cu', role: 'interface', volumes: ['w_cu', 'cu'] },
                    { selector: 'cu|eurofer', name: 'cu_eurofer', role: 'interface', volumes: ['cu.bodies', 'eurofer.bodies'] }
                ]
            }
        });
        expect(result.error).toBeUndefined();
        expect(result.handoff?.interfaces).toEqual([
            { surface: 'cu_eurofer', volumes: ['cu', 'eurofer'] },
            { surface: 'w_cu', volumes: ['w_cu', 'cu'] }
        ]);
        expect(result.handoff?.facetTags).toEqual({ back: 2, cu_eurofer: 4, front: 1, w_cu: 3 });
        expect(result.handoff?.surfaceRoles).toEqual({
            back: 'boundary',
            cu_eurofer: 'interface',
            front: 'boundary',
            w_cu: 'interface'
        });
        expect(result.warnings).toBeUndefined();
        expect(isNukeCadMeshHandoff(result.handoff)).toBe(true);
    });

    it('warns and omits an interface surface the mesher did not emit or whose volume is unknown', () => {
        const result = buildFestimMeshHandoff(undefined, {
            ...BUILD,
            meshReport: {
                ...REPORT,
                volumeTags: { w_cu: 1, cu: 2 },
                facetTags: { front: 1, ghost_interface: 2, undeclared_interface: 3 }
            },
            regionManifest: {
                version: 1,
                volumes: [
                    { selector: 'w_cu.bodies', name: 'w_cu' },
                    { selector: 'cu.bodies', name: 'cu' },
                    { selector: 'ghost.bodies', name: 'ghost' }
                ],
                surfaces: [
                    { selector: 'front', name: 'front', role: 'boundary' },
                    { selector: 'w_cu|cu', name: 'w_cu', role: 'interface', volumes: ['w_cu', 'cu'] },
                    { selector: 'w_cu|ghost', name: 'ghost_interface', role: 'interface', volumes: ['w_cu', 'ghost'] },
                    {
                        selector: 'w_cu|undeclared',
                        name: 'undeclared_interface',
                        role: 'interface',
                        volumes: ['w_cu', 'not_declared']
                    }
                ]
            }
        });
        expect(result.error).toBeUndefined();
        expect(result.handoff?.interfaces).toBeUndefined();
        expect(result.warnings?.join('\n')).toContain("interface surface 'w_cu', but the mesher did not emit it");
        expect(result.warnings?.join('\n')).toContain("'ghost' does not resolve to an emitted volume tag");
        expect(result.warnings?.join('\n')).toContain("'not_declared' does not resolve to an emitted volume tag");
    });

    it('reports a failed build, mesh failure, or missing XDMF output', () => {
        expect(buildFestimMeshHandoff(undefined, { ...BUILD, success: false, error: 'no solids' }).error).toBe('no solids');
        expect(buildFestimMeshHandoff(undefined, { ...BUILD, meshSuccess: false, meshError: 'mesher failed' }).error).toBe('mesher failed');
        expect(
            buildFestimMeshHandoff(undefined, {
                ...BUILD,
                xdmfPath: undefined,
                meshReport: { ...REPORT, xdmf: undefined }
            }).error
        ).toContain('XDMF');
    });
});

describe('isNukeCadMeshHandoff interfaces', () => {
    const HANDOFF = {
        version: 1,
        volumeFile: '/work/layer.xdmf',
        facetFile: '/work/layer.facet.xdmf',
        meshName: 'Grid',
        volumeMeshtagsName: 'Grid',
        surfaceMeshtagsName: 'Grid',
        volumeTags: { w_cu: 1, cu: 2 },
        facetTags: { front: 1, w_cu: 2 }
    };
    const withInterfaces = (interfaces: unknown) => ({ ...HANDOFF, interfaces });

    it('accepts interface entries that reference emitted facet and volume tags', () => {
        expect(isNukeCadMeshHandoff(HANDOFF)).toBe(true);
        expect(isNukeCadMeshHandoff(withInterfaces([{ surface: 'w_cu', volumes: ['w_cu', 'cu'] }]))).toBe(true);
    });

    it('rejects malformed, duplicate, and unknown interface entries', () => {
        expect(isNukeCadMeshHandoff(withInterfaces('w_cu'))).toBe(false);
        expect(isNukeCadMeshHandoff(withInterfaces([null]))).toBe(false);
        expect(isNukeCadMeshHandoff(withInterfaces([{ surface: '  ', volumes: ['w_cu', 'cu'] }]))).toBe(false);
        expect(isNukeCadMeshHandoff(withInterfaces([{ surface: 'w_cu' }]))).toBe(false);
        expect(isNukeCadMeshHandoff(withInterfaces([{ surface: 'w_cu', volumes: ['w_cu'] }]))).toBe(false);
        expect(isNukeCadMeshHandoff(withInterfaces([{ surface: 'w_cu', volumes: ['w_cu', 'w_cu'] }]))).toBe(false);
        expect(isNukeCadMeshHandoff(withInterfaces([{ surface: 'w_cu', volumes: ['w_cu', 'ghost'] }]))).toBe(false);
        expect(isNukeCadMeshHandoff(withInterfaces([{ surface: 'w_cu', volumes: ['w_cu', 2] }]))).toBe(false);
        expect(isNukeCadMeshHandoff(withInterfaces([{ surface: 'ghost', volumes: ['w_cu', 'cu'] }]))).toBe(false);
        expect(
            isNukeCadMeshHandoff(
                withInterfaces([
                    { surface: 'w_cu', volumes: ['w_cu', 'cu'] },
                    { surface: 'w_cu', volumes: ['cu', 'w_cu'] }
                ])
            )
        ).toBe(false);
        expect(isNukeCadMeshHandoff({ ...HANDOFF, facetTags: undefined, interfaces: [{ surface: 'w_cu', volumes: ['w_cu', 'cu'] }] })).toBe(
            false
        );
        expect(
            isNukeCadMeshHandoff({ ...HANDOFF, volumeTags: undefined, interfaces: [{ surface: 'w_cu', volumes: ['w_cu', 'cu'] }] })
        ).toBe(false);
    });
});

describe('festimLengthScale', () => {
    it('maps document units to metres', () => {
        expect(festimLengthScale('mm')).toBe(0.001);
        expect(festimLengthScale('cm')).toBe(0.01);
        expect(festimLengthScale('m')).toBe(1);
    });

    it('defaults unitless documents and scripts to the centimetre convention', () => {
        expect(festimLengthScale(undefined)).toBe(0.01);
    });
});
