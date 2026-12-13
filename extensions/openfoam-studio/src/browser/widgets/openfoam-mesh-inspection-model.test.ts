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
import type { OpenFOAMMeshInspection, OpenFOAMMeshMetric, OpenFOAMMeshRegion } from '../../common/openfoam-mesh-inspection';
import {
    clearMeshInspectionSelection,
    createMeshInspectionView,
    meshInspectionAnalyzedCells,
    meshInspectionBucketFraction,
    meshInspectionBucketLabel,
    meshInspectionMetricCountText,
    meshInspectionMetricOptions,
    meshInspectionMetricRange,
    meshInspectionRegionCheckLabel,
    meshInspectionRegionOptions,
    meshInspectionSelectedArtifact,
    meshInspectionSelectionCountText,
    meshInspectionSelectionLabel,
    meshInspectionSelectedBuckets,
    meshInspectionStatusLabel,
    meshInspectionSummary,
    meshInspectionUnavailableReasons,
    meshInspectionViewApplies,
    meshInspectionViewerProps,
    selectMeshInspectionBuckets,
    selectMeshInspectionMetric,
    selectMeshInspectionPredicate,
    selectMeshInspectionRegion,
    selectMeshInspectionSet,
    setMeshInspectionShown,
    withMeshInspectionSelectedCount
} from './openfoam-mesh-inspection-model';

function metric(id: 'nonOrthoAngle' | 'skewness', available = true): OpenFOAMMeshMetric {
    return {
        id,
        label: id === 'nonOrthoAngle' ? 'Non-orthogonality' : 'Skewness',
        arrayName: id,
        association: 'cell',
        unit: id === 'nonOrthoAngle' ? 'deg' : '-',
        analyzedCount: 10,
        finiteCount: 8,
        available,
        ...(available
            ? {
                  bounds: { min: 0, max: 20 },
                  histogram: {
                      bins: [
                          { lower: 0, upper: 10, count: 3 },
                          { lower: 10, upper: 20, count: 5 }
                      ],
                      total: 8
                  }
              }
            : {
                  unavailable: { code: 'openfoam.mesh-metric-missing', message: 'checkMesh did not write this array.' }
              })
    };
}

function region(): OpenFOAMMeshRegion {
    return {
        id: 'fluid',
        label: 'Fluid',
        available: true,
        analyzedCells: 10,
        metrics: [metric('nonOrthoAngle'), metric('skewness')],
        sets: [
            {
                id: 'zone:core',
                label: 'core',
                arrayName: 'nukeZone_core',
                association: 'cell',
                count: 4,
                source: 'gmsh-zone'
            }
        ]
    };
}

function evidence(): OpenFOAMMeshInspection {
    return {
        version: '1.0.0',
        status: 'partial',
        buildId: 'case-abc',
        inputRevision: 'revision',
        meshFingerprint: 'fingerprint',
        artifact: '/tmp/project.builds/case-abc/mesh.vtk',
        artifactBytes: 4096,
        regions: [
            region(),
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
        ]
    };
}

describe('mesh inspection view transitions', () => {
    it('starts on the first available region and preferred available metric', () => {
        const value = evidence();
        value.regions[0].metrics[0] = metric('nonOrthoAngle', false);
        const view = createMeshInspectionView(value, '/workspace/channel.nuke-openfoam');
        expect(view.regionId).toBe('fluid');
        expect(view.metricId).toBe('skewness');
        expect(view.selection).toBeUndefined();
        expect(meshInspectionViewApplies(view, value, '/workspace/channel.nuke-openfoam')).toBe(true);
        expect(meshInspectionViewApplies(view, value, '/workspace/other.nuke-openfoam')).toBe(false);
    });

    it('clears the selection when switching metric or region', () => {
        const value = evidence();
        let view = createMeshInspectionView(value, 'project');
        view = selectMeshInspectionBuckets(value, view, 0, 0);
        expect(view.selection?.kind).toBe('buckets');
        expect(view.selectedCount).toBe(3);
        view = setMeshInspectionShown(view, true);
        expect(meshInspectionViewerProps(value, view)).toEqual({
            colorBy: 'Cell: nonOrthoAngle',
            thresholdEnabled: true,
            thresholdRange: [0, 9.999999999999998]
        });
        expect(selectMeshInspectionRegion(value, view, 'fluid')).toBe(view);
        expect(selectMeshInspectionMetric(value, view, 'nonOrthoAngle')).toBe(view);
        const switched = selectMeshInspectionMetric(value, view, 'skewness');
        expect(switched.metricId).toBe('skewness');
        expect(switched.selection).toBeUndefined();
        expect(switched.showSelected).toBe(false);
        expect(meshInspectionViewerProps(value, switched)).toBeUndefined();
        const unavailable = selectMeshInspectionRegion(value, view, 'solid');
        expect(unavailable.regionId).toBe('fluid');
        expect(unavailable.selection?.kind).toBe('buckets');
    });

    it('counts buckets exactly and leaves an unaligned predicate pending', () => {
        const value = evidence();
        let view = createMeshInspectionView(value, 'project');
        view = selectMeshInspectionBuckets(value, view, 1, 1);
        expect(view.selectedCount).toBe(5);
        expect(meshInspectionSelectedBuckets(view)).toEqual([1]);
        view = selectMeshInspectionPredicate(value, view, 0, 20);
        expect(view.selectedCount).toBe(8);
        view = selectMeshInspectionPredicate(value, view, 5, 15);
        expect(view.selectedCount).toBeUndefined();
        expect(meshInspectionSelectionCountText(view)).toBe('Counting selected cells…');
        const selection = view.selection!;
        view = withMeshInspectionSelectedCount(view, selection, 7);
        expect(view.selectedCount).toBe(7);
        expect(meshInspectionSelectionCountText(view)).toBe('7 selected');
        expect(withMeshInspectionSelectedCount(view, { kind: 'set', region: 'fluid', setId: 'zone:core' }, 9)).toBe(view);
    });

    it('clears the selection and threshold state', () => {
        const value = evidence();
        let view = createMeshInspectionView(value, 'project');
        view = selectMeshInspectionBuckets(value, view, 0, 1);
        view = setMeshInspectionShown(view, true);
        const cleared = clearMeshInspectionSelection(view);
        expect(cleared.selection).toBeUndefined();
        expect(cleared.selectedCount).toBeUndefined();
        expect(cleared.showSelected).toBe(false);
        expect(meshInspectionViewerProps(value, cleared)).toBeUndefined();
    });
});

describe('mesh inspection display model', () => {
    it('keeps unavailable regions and metrics visible with reasons', () => {
        const value = evidence();
        value.regions[0].metrics.push(metric('skewness', false));
        expect(meshInspectionRegionOptions(value)).toEqual([
            { value: 'fluid', label: 'Fluid', disabled: false },
            { value: 'solid', label: 'Solid (unavailable)', disabled: true }
        ]);
        expect(meshInspectionMetricOptions(value.regions[0])).toContainEqual({
            value: 'skewness',
            label: 'Skewness (unavailable)',
            disabled: true
        });
        expect(meshInspectionUnavailableReasons(value).map((reason) => reason.scope)).toEqual(['metric', 'region']);
        expect(meshInspectionUnavailableReasons(value)[0].message).toContain('did not write');
    });

    it('keeps an unavailable-only payload explicit without inventing metrics', () => {
        const value = evidence();
        value.status = 'failed';
        value.failure = { code: 'openfoam.mesh-inspection-unavailable', message: 'Reader missing.', stage: 'inspection' };
        value.regions = [
            {
                id: 'default',
                label: 'Mesh',
                available: false,
                analyzedCells: 0,
                metrics: [],
                sets: [],
                unavailable: { code: 'openfoam.mesh-inspection-unavailable', message: 'Reader missing.' }
            }
        ];
        const view = createMeshInspectionView(value, 'project');
        expect(view.metricId).toBeUndefined();
        expect(meshInspectionSummary(value)).toBe('Mesh check failed · no readable region');
        expect(meshInspectionUnavailableReasons(value)[0].message).toBe('Reader missing.');
    });

    it('formats status, counts, bounds, and the selected range', () => {
        const value = evidence();
        let view = createMeshInspectionView(value, 'project');
        expect(meshInspectionStatusLabel(value)).toBe('Inspection partial');
        expect(meshInspectionSummary(value)).toBe('Inspection partial · 10 cells · Fluid');
        expect(meshInspectionAnalyzedCells(value.regions[0])).toBe(10);
        expect(meshInspectionMetricCountText(value.regions[0].metrics[0])).toBe('10 cells · 8 finite · 2 excluded');
        expect(meshInspectionMetricRange(value.regions[0].metrics[0])).toBe('0 deg – 20 deg');
        expect(meshInspectionMetricRange(metric('skewness', false))).toBe('Unavailable');
        view = selectMeshInspectionBuckets(value, view, 0, 1);
        expect(meshInspectionSelectionLabel(value, view)).toBe('Non-orthogonality 0 deg – 20 deg');
        expect(meshInspectionBucketFraction(value.regions[0].metrics[0], value.regions[0].metrics[0].histogram!.bins[1])).toBe(1);
        expect(meshInspectionBucketLabel(value.regions[0].metrics[0], value.regions[0].metrics[0].histogram!.bins[0], 0)).toContain(
            'bucket 1'
        );
    });
});

function regionalEvidence(): OpenFOAMMeshInspection {
    const value = evidence();
    value.regions = [
        {
            ...region(),
            artifact: '/tmp/project.builds/case-abc/mesh.vtk',
            artifactBytes: 4096,
            meshFingerprint: 'fluid-fingerprint',
            checkStatus: 'passed',
            logFile: '/tmp/project.builds/case-abc/log.checkMesh.fluid',
            sets: []
        },
        {
            ...region(),
            id: 'solid',
            label: 'Solid',
            analyzedCells: 8,
            artifact: '/tmp/project.builds/case-abc/mesh.solid.vtk',
            artifactBytes: 2048,
            meshFingerprint: 'solid-fingerprint',
            checkStatus: 'failed',
            logFile: '/tmp/project.builds/case-abc/log.checkMesh.solid',
            sets: [],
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
        }
    ];
    return value;
}

describe('regional mesh inspection transitions', () => {
    it('switches to a readable solid region and selects its checker set', () => {
        const value = regionalEvidence();
        let view = createMeshInspectionView(value, 'project');
        expect(meshInspectionSelectedArtifact(value, view)).toBe('/tmp/project.builds/case-abc/mesh.vtk');
        view = selectMeshInspectionRegion(value, view, 'solid');
        expect(view.regionId).toBe('solid');
        expect(view.selection).toBeUndefined();
        expect(meshInspectionSelectedArtifact(value, view)).toBe('/tmp/project.builds/case-abc/mesh.solid.vtk');
        view = selectMeshInspectionSet(value, view, 'checker:zeroVolumeCells');
        expect(view.selection).toEqual({ kind: 'set', region: 'solid', setId: 'checker:zeroVolumeCells' });
        expect(view.selectedCount).toBe(2);
        expect(meshInspectionSelectionLabel(value, view)).toBe('Checker cell set zeroVolumeCells');
        expect(meshInspectionSelectionCountText(view)).toBe('2 selected');
        view = setMeshInspectionShown(view, true);
        expect(meshInspectionViewerProps(value, view)).toEqual({
            colorBy: 'Cell: nukeCheck_zeroVolumeCells',
            thresholdEnabled: true,
            thresholdRange: [0.5, 1.5]
        });
        expect(selectMeshInspectionSet(value, view, 'checker:absent')).toBe(view);
    });

    it('labels region check state and keeps unavailable membership explicit', () => {
        const value = regionalEvidence();
        expect(meshInspectionRegionCheckLabel(value.regions[0])).toBe('checkMesh passed');
        expect(meshInspectionRegionCheckLabel(value.regions[1])).toBe('checkMesh failed');
        value.regions[1].checkerSetsUnavailable = {
            code: 'openfoam.mesh-checker-set-unavailable',
            message: 'Face sets are not cell selections.'
        };
        expect(meshInspectionUnavailableReasons(value)).toContainEqual({
            scope: 'set',
            regionId: 'solid',
            label: 'Solid / checker cells',
            message: 'Face sets are not cell selections.'
        });
    });

    it('keeps the older single-artifact region artifact fallback', () => {
        const value = evidence();
        const view = createMeshInspectionView(value, 'project');
        expect(meshInspectionSelectedArtifact(value, view)).toBe(value.artifact);
    });
});
