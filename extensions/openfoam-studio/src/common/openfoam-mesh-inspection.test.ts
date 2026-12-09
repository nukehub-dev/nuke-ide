// *****************************************************************************
// Copyright (C) 2024 NukeHub and others.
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
import type { OpenFOAMMeshInspection, OpenFOAMMeshRegion } from './openfoam-mesh-inspection';
import {
    formatMeshCount,
    formatMeshMetricValue,
    meshBucketSelection,
    meshInspectionKey,
    meshInspectionMetric,
    meshInspectionRegion,
    meshInspectionRegionArtifact,
    meshInspectionRegionFingerprint,
    meshInspectionRegionKey,
    meshInspectionSet,
    meshPredicateSelection,
    meshSelectionCount,
    meshSelectionKey,
    meshSelectionView,
    parseOpenFOAMMeshInspection
} from './openfoam-mesh-inspection';

function region(): OpenFOAMMeshRegion {
    return {
        id: 'default',
        label: 'Mesh',
        available: true,
        analyzedCells: 10,
        metrics: [
            {
                id: 'nonOrthoAngle',
                label: 'Non-orthogonality',
                arrayName: 'nonOrthoAngle',
                association: 'cell',
                unit: 'deg',
                analyzedCount: 10,
                finiteCount: 10,
                available: true,
                bounds: { min: 0, max: 20 },
                histogram: {
                    bins: [
                        { lower: 0, upper: 10, count: 4 },
                        { lower: 10, upper: 20, count: 6 }
                    ],
                    total: 10
                }
            }
        ],
        sets: [
            {
                id: 'zone:core',
                label: 'core',
                arrayName: 'nukeZone_core',
                association: 'cell',
                count: 3,
                source: 'gmsh-zone'
            }
        ]
    };
}

function evidence(): OpenFOAMMeshInspection {
    return {
        version: '1.0.0',
        status: 'succeeded',
        buildId: 'case-abc',
        inputRevision: 'input-revision',
        meshFingerprint: 'mesh-fingerprint',
        artifact: '/tmp/project.builds/case-abc/mesh.vtk',
        artifactBytes: 4096,
        regions: [region()]
    };
}

describe('mesh inspection evidence', () => {
    it('accepts bounded, JSON-safe evidence with exact bucket totals', () => {
        const parsed = parseOpenFOAMMeshInspection(JSON.parse(JSON.stringify(evidence())));
        expect(parsed).toBeDefined();
        expect(parsed?.regions[0].metrics[0].histogram?.total).toBe(10);
        expect(meshInspectionMetric(parsed!.regions[0], 'nonOrthoAngle')?.finiteCount).toBe(10);
    });

    it('accepts a CHT fluid region with an explicit unavailable solid row', () => {
        const value = evidence();
        value.status = 'partial';
        value.regions = [
            { ...region(), id: 'fluid', label: 'Fluid' },
            {
                id: 'solid',
                label: 'Solid',
                available: false,
                analyzedCells: 0,
                metrics: [],
                sets: [],
                unavailable: {
                    code: 'openfoam.mesh-region-not-exported',
                    message: 'This build did not retain the solid region mesh.'
                }
            }
        ];
        expect(parseOpenFOAMMeshInspection(value)?.regions.map((entry) => entry.id)).toEqual(['fluid', 'solid']);
    });

    it('rejects mismatched histogram totals, unknown metrics, and missing failure reasons', () => {
        const mismatch = evidence();
        mismatch.status = 'partial';
        mismatch.regions[0].metrics[0].histogram = { bins: [{ lower: 0, upper: 1, count: 9 }], total: 9 };
        expect(parseOpenFOAMMeshInspection(mismatch)).toBeUndefined();

        const unknown = evidence() as unknown as Record<string, any>;
        unknown.regions[0].metrics[0].id = 'maxAspectRatio';
        expect(parseOpenFOAMMeshInspection(unknown)).toBeUndefined();

        const failed = evidence();
        failed.status = 'failed';
        expect(parseOpenFOAMMeshInspection(failed)).toBeUndefined();
    });

    it('keeps explicit unavailable regions but rejects a successful payload without one', () => {
        const value = evidence();
        value.status = 'failed';
        value.failure = { code: 'openfoam.mesh-inspection-unavailable', message: 'Reader missing.', stage: 'inspection' };
        value.regions[0].available = false;
        value.regions[0].unavailable = { code: 'openfoam.mesh-inspection-unavailable', message: 'Reader missing.' };
        expect(parseOpenFOAMMeshInspection(value)?.regions[0].available).toBe(false);
        value.status = 'succeeded';
        value.failure = undefined;
        expect(parseOpenFOAMMeshInspection(value)).toBeUndefined();
    });

    it('rejects an unsorted or overlapping histogram', () => {
        const value = evidence();
        value.regions[0].metrics[0].histogram = {
            bins: [
                { lower: 10, upper: 20, count: 6 },
                { lower: 0, upper: 10, count: 4 }
            ],
            total: 10
        };
        expect(parseOpenFOAMMeshInspection(value)).toBeUndefined();
    });

    it('keeps identity stable across JSON round trips', () => {
        const parsed = parseOpenFOAMMeshInspection(JSON.parse(JSON.stringify(evidence())))!;
        expect(meshInspectionKey(parsed)).toBe('1.0.0|case-abc|mesh-fingerprint');
        expect(meshInspectionRegion(parsed, 'default')).toBeDefined();
        expect(meshInspectionRegion(parsed, 'solid')).toBeUndefined();
    });
});

describe('mesh selection counts', () => {
    it('counts named sets and complete bucket ranges exactly', () => {
        const value = region();
        expect(meshSelectionCount(value, { kind: 'set', region: 'default', setId: 'zone:core' })).toEqual({ count: 3, exact: true });
        expect(meshSelectionCount(value, meshBucketSelection('default', 'nonOrthoAngle', 1, 1)!)).toEqual({ count: 6, exact: true });
        expect(meshSelectionCount(value, meshBucketSelection('default', 'nonOrthoAngle', 0, 1)!)).toEqual({ count: 10, exact: true });
    });

    it('counts a predicate only when every bucket is wholly inside or outside', () => {
        const value = region();
        expect(meshSelectionCount(value, meshPredicateSelection('default', 'nonOrthoAngle', 0, 20)!)).toEqual({ count: 10, exact: true });
        expect(meshSelectionCount(value, meshPredicateSelection('default', 'nonOrthoAngle', 12, 18)!)).toBeUndefined();
        expect(meshSelectionCount(value, meshPredicateSelection('default', 'nonOrthoAngle', 10, 20)!)).toBeUndefined();
    });

    it('rejects selections from another region or an unavailable set', () => {
        const value = region();
        expect(meshSelectionCount(value, meshBucketSelection('fluid', 'nonOrthoAngle', 0, 0)!)).toBeUndefined();
        expect(meshSelectionCount(value, { kind: 'set', region: 'default', setId: 'zone:absent' })).toBeUndefined();
        expect(meshBucketSelection('default', 'nonOrthoAngle', 2, 1)).toBeUndefined();
        expect(meshPredicateSelection('default', 'nonOrthoAngle', 2, 1)).toBeUndefined();
    });

    it('projects metric and set selections onto viewer threshold arrays', () => {
        const value = region();
        expect(meshSelectionView(value, meshBucketSelection('default', 'nonOrthoAngle', 0, 0)!)).toEqual({
            arrayName: 'nonOrthoAngle',
            range: [0, 9.999999999999998],
            set: false
        });
        expect(meshSelectionView(value, { kind: 'set', region: 'default', setId: 'zone:core' })).toEqual({
            arrayName: 'nukeZone_core',
            range: [0.5, 1.5],
            set: true
        });
        expect(meshSelectionKey(undefined)).toBe('');
        expect(meshSelectionKey(meshBucketSelection('default', 'nonOrthoAngle', 0, 1))).toBe('buckets|default|nonOrthoAngle|0|1');
    });

    it('excludes open predicate endpoints and keeps the last histogram edge closed', () => {
        const value = region();
        expect(meshSelectionView(value, meshPredicateSelection('default', 'nonOrthoAngle', 0, 10, false, false)!)?.range).toEqual([
            Number.MIN_VALUE,
            9.999999999999998
        ]);
        expect(meshSelectionView(value, meshPredicateSelection('default', 'nonOrthoAngle', 10, 10, true, false)!)).toBeUndefined();
        const bins = value.metrics[0].histogram!.bins;
        const last = bins.length - 1;
        expect(meshSelectionView(value, meshBucketSelection('default', 'nonOrthoAngle', last, last)!)?.range[1]).toBe(bins[last].upper);
    });
});

describe('mesh inspection display helpers', () => {
    it('formats finite metric values with a bounded unit and groups counts', () => {
        expect(formatMeshMetricValue(3.1415926, { unit: 'deg' })).toBe('3.142 deg');
        expect(formatMeshMetricValue(0, { unit: '-' })).toBe('0');
        expect(formatMeshMetricValue(Number.NaN, { unit: 'm³' })).toBe('—');
        expect(formatMeshCount(1280)).toBe('1,280');
        expect(formatMeshCount(-1)).toBe('—');
    });
});

describe('regional mesh evidence', () => {
    function regionalEvidence(): OpenFOAMMeshInspection {
        const value = evidence();
        value.regions = [
            {
                ...region(),
                id: 'fluid',
                label: 'Fluid',
                artifact: '/tmp/project.builds/case-abc/mesh.vtk',
                artifactBytes: 4096,
                meshFingerprint: 'fluid-fingerprint',
                checkStatus: 'passed',
                logFile: '/tmp/project.builds/case-abc/log.checkMesh.fluid',
                checkerSets: [
                    {
                        id: 'checker:zeroVolumeCells',
                        label: 'zeroVolumeCells',
                        arrayName: 'nukeCheck_zeroVolumeCells',
                        association: 'cell',
                        count: 2,
                        source: 'checker'
                    }
                ]
            },
            {
                ...region(),
                id: 'solid',
                label: 'Solid',
                artifact: '/tmp/project.builds/case-abc/mesh.solid.vtk',
                artifactBytes: 2048,
                meshFingerprint: 'solid-fingerprint',
                checkStatus: 'failed',
                logFile: '/tmp/project.builds/case-abc/log.checkMesh.solid',
                checkerSets: []
            }
        ];
        return value;
    }

    it('keeps per-region artifacts, check state, logs, and checker sources', () => {
        const parsed = parseOpenFOAMMeshInspection(JSON.parse(JSON.stringify(regionalEvidence())));
        expect(parsed).toBeDefined();
        expect(parsed!.regions[0].checkerSets?.[0].source).toBe('checker');
        expect(parsed!.regions[0].checkStatus).toBe('passed');
        expect(parsed!.regions[1].checkStatus).toBe('failed');
        expect(meshInspectionRegionArtifact(parsed!, 'solid')).toBe('/tmp/project.builds/case-abc/mesh.solid.vtk');
        expect(meshInspectionRegionFingerprint(parsed!, 'solid')).toBe('solid-fingerprint');
        expect(meshInspectionRegionKey(parsed!, 'solid')).toContain('solid-fingerprint');
        expect(meshInspectionSet(parsed!.regions[0], 'checker:zeroVolumeCells')?.count).toBe(2);
    });

    it('keeps older single-artifact records on their existing region', () => {
        const parsed = parseOpenFOAMMeshInspection(evidence())!;
        expect(meshInspectionRegionArtifact(parsed, 'default')).toBe('/tmp/project.builds/case-abc/mesh.vtk');
        expect(meshInspectionRegionFingerprint(parsed, 'default')).toBe('mesh-fingerprint');
        expect(meshInspectionRegionArtifact(parsed, 'fluid')).toBe('/tmp/project.builds/case-abc/mesh.vtk');
        expect(meshInspectionRegionArtifact(parsed, 'solid')).toBeUndefined();
    });

    it('does not project a solid-only build artifact onto the fluid region', () => {
        const value = regionalEvidence();
        value.regions = [value.regions[1]];
        value.artifact = '/tmp/project.builds/case-abc/mesh.solid.vtk';
        value.meshFingerprint = 'solid-fingerprint';
        const parsed = parseOpenFOAMMeshInspection(value)!;
        expect(meshInspectionRegionArtifact(parsed, 'fluid')).toBeUndefined();
        expect(meshInspectionRegionFingerprint(parsed, 'fluid')).toBeUndefined();
        expect(meshInspectionRegionArtifact(parsed, 'solid')).toBe('/tmp/project.builds/case-abc/mesh.solid.vtk');
    });

    it('rejects partial region identity, duplicate regions, and wrong set sources', () => {
        const partial = regionalEvidence();
        delete partial.regions[1].meshFingerprint;
        expect(parseOpenFOAMMeshInspection(partial)).toBeUndefined();

        const duplicate = regionalEvidence();
        duplicate.regions[1].id = 'fluid';
        expect(parseOpenFOAMMeshInspection(duplicate)).toBeUndefined();

        const wrongSource = regionalEvidence();
        (wrongSource.regions[0].checkerSets![0] as unknown as Record<string, unknown>).source = 'gmsh-zone';
        expect(parseOpenFOAMMeshInspection(wrongSource)).toBeUndefined();
    });
});
