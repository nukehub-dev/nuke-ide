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
import {
    clampSlicePlaneOpacity,
    clampSlicePlanePosition,
    DEFAULT_SLICE_PLANES_PRESET,
    normalizeSlicePlaneCount,
    normalizeSlicePlaneResolution,
    normalizeSlicePlanesPreset,
    orthoSlicePlanePositions,
    RANGE_SLIDER_STEPS,
    sliceAxisIndex,
    sliceDragAxisCoordinate,
    slicePlaneExtent,
    slicePlanePositions,
    VIEWER_SETTINGS_WIDGET_IDS,
    VIEWER_SNAP_ACTIONS,
    isViewerSettingsWidgetId,
    rangeSliderToValue,
    rangeValueToSlider,
    resolveViewerSettingsTargetId,
    ViewerSettingsPatch,
    ViewerSettingsSnapshot,
    viewerSnapDirection
} from './viewer-settings-model';

describe('viewer-settings-model binding', () => {
    it('matches every bound viewer base id', () => {
        for (const id of VIEWER_SETTINGS_WIDGET_IDS) {
            expect(isViewerSettingsWidgetId(id)).toBe(true);
        }
    });

    it('matches per-file instance ids carrying a path suffix', () => {
        expect(isViewerSettingsWidgetId('native-vtk-viewer-widget:/tmp/native-polydata.vtp')).toBe(true);
        expect(isViewerSettingsWidgetId('native-field-series-widget:compare:project:run-a:run-b:left')).toBe(true);
        expect(isViewerSettingsWidgetId('openfoam-derived-view-widget:project:run')).toBe(true);
        expect(isViewerSettingsWidgetId('dagmc-viewer-widget:/tmp/native-volumes.vtm')).toBe(true);
        expect(isViewerSettingsWidgetId('tally-native-viewer-widget:/tmp/tally.vti')).toBe(true);
        expect(isViewerSettingsWidgetId('geometry-native-viewer-widget:/tmp/geometry.xml')).toBe(true);
        expect(isViewerSettingsWidgetId('xdmf-viewer-widget:/tmp/field.xdmf')).toBe(true);
        expect(isViewerSettingsWidgetId('exodus-time-slider-widget:/tmp/series.e')).toBe(true);
    });

    it('rejects non-viewer widgets and near-miss prefixes', () => {
        expect(isViewerSettingsWidgetId('nuke-cad-outline-panel-widget')).toBe(false);
        expect(isViewerSettingsWidgetId('nuke-visualizer-viewer-settings-widget')).toBe(false);
        expect(isViewerSettingsWidgetId('native-vtk-viewer-widget-extra')).toBe(false);
        expect(isViewerSettingsWidgetId('')).toBe(false);
    });

    it('prefers the active tab over the current tab', () => {
        expect(resolveViewerSettingsTargetId('dagmc-viewer-widget:/tmp/a.vtm', 'native-vtk-viewer-widget:/tmp/b.vtp')).toBe(
            'dagmc-viewer-widget:/tmp/a.vtm'
        );
    });

    it('falls back to the current tab when the active tab is not a viewer', () => {
        expect(resolveViewerSettingsTargetId('code-editor-widget', 'native-vtk-viewer-widget:/tmp/b.vtp')).toBe(
            'native-vtk-viewer-widget:/tmp/b.vtp'
        );
    });

    it('resolves to nothing when no tab is a viewer', () => {
        expect(resolveViewerSettingsTargetId('code-editor-widget', 'explorer-widget')).toBe(undefined);
        expect(resolveViewerSettingsTargetId(undefined, undefined)).toBe(undefined);
    });

    it('binds the main-area viewer when the panel itself holds active and current', () => {
        expect(
            resolveViewerSettingsTargetId(
                'nuke-visualizer-viewer-settings-widget',
                'nuke-visualizer-viewer-settings-widget',
                'native-vtk-viewer-widget:/tmp/native-polydata.vtp'
            )
        ).toBe('native-vtk-viewer-widget:/tmp/native-polydata.vtp');
    });

    it('prefers active, then current, then the main-area tab', () => {
        expect(
            resolveViewerSettingsTargetId(
                'dagmc-viewer-widget:/tmp/a.vtm',
                'native-vtk-viewer-widget:/tmp/b.vtp',
                'tally-native-viewer-widget:/tmp/c.vti'
            )
        ).toBe('dagmc-viewer-widget:/tmp/a.vtm');
        expect(
            resolveViewerSettingsTargetId(
                'code-editor-widget',
                'native-vtk-viewer-widget:/tmp/b.vtp',
                'tally-native-viewer-widget:/tmp/c.vti'
            )
        ).toBe('native-vtk-viewer-widget:/tmp/b.vtp');
        expect(resolveViewerSettingsTargetId('code-editor-widget', 'explorer-widget', 'tally-native-viewer-widget:/tmp/c.vti')).toBe(
            'tally-native-viewer-widget:/tmp/c.vti'
        );
        expect(resolveViewerSettingsTargetId('code-editor-widget', 'explorer-widget', 'terminal-widget')).toBe(undefined);
    });
});

describe('viewer-settings-model snap actions', () => {
    it('offers ISO/T/F/R/X/Y/Z exactly once each', () => {
        expect(VIEWER_SNAP_ACTIONS.map((action) => action.id)).toEqual(['iso', 'top', 'front', 'right', 'x', 'y', 'z']);
    });

    it('maps every button to a non-zero direction', () => {
        for (const action of VIEWER_SNAP_ACTIONS) {
            const [x, y, z] = viewerSnapDirection(action.id);
            expect(Math.sqrt(x * x + y * y + z * z)).toBeGreaterThan(0);
        }
    });

    it('keeps cluster views and axis snaps geometrically consistent', () => {
        expect(viewerSnapDirection('x')).toEqual(viewerSnapDirection('right'));
        expect(viewerSnapDirection('y')).toEqual(viewerSnapDirection('top'));
        expect(viewerSnapDirection('z')).toEqual(viewerSnapDirection('front'));
    });
});

describe('viewer-settings-model display contract', () => {
    it('composes a patch with every display-section field', () => {
        const patch: ViewerSettingsPatch = {
            colorBy: 'Point: flux',
            colormap: 'Cool to Warm',
            component: 0,
            range: [0, 2.5],
            invert: true,
            logScale: true,
            scalarBarVisible: false,
            solidColor: '#4A90D9',
            background: '#1E1E1E',
            shading: 'shaded',
            pointSize: 3,
            lineWidth: 2,
            opacity: 0.8
        };
        expect(patch.range).toEqual([0, 2.5]);
        expect(patch.component).toBe(0);
        expect(patch.solidColor).toBe('#4A90D9');
        expect(patch.background).toBe('#1E1E1E');
    });

    it('accepts the auto range sentinel alongside custom tuples', () => {
        const auto: ViewerSettingsPatch = { range: 'auto' };
        const custom: ViewerSettingsPatch = { range: [-1, 1] };
        expect(auto.range).toBe('auto');
        expect(custom.range).toEqual([-1, 1]);
    });

    it('carries the extended display sections on a full snapshot', () => {
        const snapshot: ViewerSettingsSnapshot = {
            widgetId: 'native-vtk-viewer-widget:/tmp/mesh.vtu',
            title: 'mesh.vtu',
            hasDataset: true,
            colorBy: {
                value: 'Point: flux',
                options: [
                    { value: 'Solid Color', label: 'Solid Color' },
                    { value: 'Point: flux', label: 'Point: flux' }
                ]
            },
            component: {
                value: -1,
                options: [
                    { value: -1, label: 'Magnitude' },
                    { value: 0, label: 'X' }
                ]
            },
            colormap: {
                value: 'Cool to Warm',
                options: ['Cool to Warm'],
                disabled: false,
                invert: true,
                logScale: { value: false, disabled: true }
            },
            range: { mode: 'custom', min: 0, max: 2.5, dataMin: -0.5, dataMax: 4 },
            scalarBar: { visible: true },
            solidColor: { value: '#DDDDDD' },
            background: { value: '#1E1E1E' },
            pointSize: { value: 2, min: 1, max: 10, step: 1 },
            lineWidth: { value: 1, min: 1, max: 5, step: 0.5 },
            opacity: { value: 1, min: 0, max: 1, step: 0.05 }
        };
        expect(snapshot.component?.value).toBe(-1);
        expect(snapshot.colormap?.invert).toBe(true);
        expect(snapshot.colormap?.logScale.disabled).toBe(true);
        expect(snapshot.range?.dataMax).toBe(4);
    });

    it('leaves the extended sections absent on viewers that do not offer them', () => {
        const snapshot: ViewerSettingsSnapshot = {
            widgetId: 'geometry-native-viewer-widget:/tmp/geometry.xml',
            title: 'geometry.xml',
            hasDataset: true
        };
        expect(snapshot.component).toBeUndefined();
        expect(snapshot.range).toBeUndefined();
        expect(snapshot.scalarBar).toBeUndefined();
        expect(snapshot.solidColor).toBeUndefined();
        expect(snapshot.background).toBeUndefined();
        expect(snapshot.pointSize).toBeUndefined();
        expect(snapshot.lineWidth).toBeUndefined();
        expect(snapshot.note).toBeUndefined();
    });

    it('carries an optional categorical-mode note', () => {
        const snapshot: ViewerSettingsSnapshot = {
            widgetId: 'dagmc-viewer-widget:/tmp/fuel_pin_volumes.vtm',
            title: 'fuel_pin_volumes.vtm',
            hasDataset: true,
            colorBy: {
                value: 'Material',
                options: [
                    { value: 'Solid Color', label: 'Solid Color' },
                    { value: 'Material', label: 'Material' }
                ]
            },
            note: 'Color by material'
        };
        expect(snapshot.note).toBe('Color by material');
        expect(snapshot.colorBy?.value).toBe('Material');
        expect(snapshot.scalarBar).toBeUndefined();
        expect(snapshot.solidColor).toBeUndefined();
    });

    it('carries Volume and Group categorical-mode notes without a legend or solid color', () => {
        const options = [
            { value: 'Solid Color', label: 'Solid Color' },
            { value: 'Material', label: 'Material' },
            { value: 'Volume', label: 'Volume' },
            { value: 'Group', label: 'Group' }
        ];
        const volume: ViewerSettingsSnapshot = {
            widgetId: 'dagmc-viewer-widget:/tmp/fuel_pin_volumes.vtm',
            title: 'fuel_pin_volumes.vtm',
            hasDataset: true,
            colorBy: { value: 'Volume', options },
            note: 'Color by volume'
        };
        const group: ViewerSettingsSnapshot = {
            widgetId: 'dagmc-viewer-widget:/tmp/fuel_pin_volumes.vtm',
            title: 'fuel_pin_volumes.vtm',
            hasDataset: true,
            colorBy: { value: 'Group', options },
            note: 'Color by group'
        };
        expect(volume.note).toBe('Color by volume');
        expect(group.note).toBe('Color by group');
        expect(group.colorBy?.options.map((entry) => entry.value)).toEqual(['Solid Color', 'Material', 'Volume', 'Group']);
        expect(volume.scalarBar).toBeUndefined();
        expect(group.scalarBar).toBeUndefined();
        expect(volume.solidColor).toBeUndefined();
        expect(group.solidColor).toBeUndefined();
    });
});

describe('viewer-settings-model warp contract', () => {
    it('composes a patch with every warp field', () => {
        const patch: ViewerSettingsPatch = {
            warpEnabled: true,
            warpArray: 'Point: DISP',
            warpScaleMode: 'capped',
            warpScale: 12.5
        };
        expect(patch.warpArray).toBe('Point: DISP');
        expect(patch.warpScaleMode).toBe('capped');
        expect(patch.warpScale).toBe(12.5);
    });

    it('carries the warp section on a dataset with a vector array', () => {
        const snapshot: ViewerSettingsSnapshot = {
            widgetId: 'native-vtk-viewer-widget:/tmp/fem.vtu',
            title: 'fem.vtu',
            hasDataset: true,
            warp: {
                enabled: true,
                array: 'Point: DISP',
                options: [{ value: 'Point: DISP', label: 'Point: DISP' }],
                scaleMode: 'auto',
                scale: 1,
                autoScale: 23.5,
                effectiveScale: 23.5
            }
        };
        expect(snapshot.warp?.enabled).toBe(true);
        expect(snapshot.warp?.array).toBe('Point: DISP');
        expect(snapshot.warp?.effectiveScale).toBe(23.5);
    });

    it('leaves the warp section absent without a 3-component vector array', () => {
        const snapshot: ViewerSettingsSnapshot = {
            widgetId: 'native-vtk-viewer-widget:/tmp/flux.vti',
            title: 'flux.vti',
            hasDataset: true
        };
        expect(snapshot.warp).toBeUndefined();
    });
});

describe('viewer-settings-model threshold contract', () => {
    it('composes a patch with every threshold field', () => {
        const enable: ViewerSettingsPatch = { thresholdEnabled: true };
        const window: ViewerSettingsPatch = { thresholdRange: [1e5, 1e6] };
        const reset: ViewerSettingsPatch = { thresholdRange: 'data' };
        expect(enable.thresholdEnabled).toBe(true);
        expect(window.thresholdRange).toEqual([1e5, 1e6]);
        expect(reset.thresholdRange).toBe('data');
    });

    it('carries the threshold section beside the range on a dataset with a color-by array', () => {
        const snapshot: ViewerSettingsSnapshot = {
            widgetId: 'tally-native-viewer-widget:/tmp/tally.vti',
            title: 'tally.vti',
            hasDataset: true,
            colorBy: {
                value: 'Cell: flux',
                options: [{ value: 'Solid Color', label: 'Solid Color' }]
            },
            range: { mode: 'custom', min: 0, max: 2.5, dataMin: -0.5, dataMax: 4 },
            threshold: { enabled: true, min: 1, max: 2, dataMin: -0.5, dataMax: 4, visible: 60, total: 100 }
        };
        expect(snapshot.threshold?.enabled).toBe(true);
        expect(snapshot.threshold?.min).toBe(1);
        expect(snapshot.threshold?.visible).toBe(60);
        expect(snapshot.threshold?.total).toBe(100);
    });

    it('leaves the threshold section absent in Solid Color mode (no array to test)', () => {
        const snapshot: ViewerSettingsSnapshot = {
            widgetId: 'native-vtk-viewer-widget:/tmp/mesh.vtu',
            title: 'mesh.vtu',
            hasDataset: true
        };
        expect(snapshot.threshold).toBeUndefined();
    });
});

describe('viewer-settings-model glyph contract', () => {
    it('composes a patch with every glyph field', () => {
        const patch: ViewerSettingsPatch = {
            glyphEnabled: true,
            glyphDensity: 0.25,
            glyphScale: 1.5
        };
        expect(patch.glyphEnabled).toBe(true);
        expect(patch.glyphDensity).toBe(0.25);
        expect(patch.glyphScale).toBe(1.5);
    });

    it('carries the glyph section on a viewer resolving per-point vectors', () => {
        const snapshot: ViewerSettingsSnapshot = {
            widgetId: 'openmc-tracks-viewer-widget:/tmp/tracks.h5',
            title: 'tracks.h5',
            hasDataset: true,
            glyph: { enabled: true, density: 0.1, scale: 1, count: 120, total: 1200 }
        };
        expect(snapshot.glyph?.enabled).toBe(true);
        expect(snapshot.glyph?.count).toBe(120);
        expect(snapshot.glyph?.total).toBe(1200);
    });

    it('leaves the glyph section absent without per-point vectors', () => {
        const snapshot: ViewerSettingsSnapshot = {
            widgetId: 'tally-native-viewer-widget:/tmp/tally.vti',
            title: 'tally.vti',
            hasDataset: true
        };
        expect(snapshot.glyph).toBeUndefined();
    });
});

describe('viewer-settings-model slice-plane contract', () => {
    it('clamps positions to the axis extent and pins non-finite input to the midpoint', () => {
        expect(clampSlicePlanePosition(2.5, 0, 10)).toBe(2.5);
        expect(clampSlicePlanePosition(-4, 0, 10)).toBe(0);
        expect(clampSlicePlanePosition(44, 0, 10)).toBe(10);
        expect(clampSlicePlanePosition(Number.NaN, 0, 10)).toBe(5);
        expect(clampSlicePlanePosition(Number.POSITIVE_INFINITY, -2, 6)).toBe(2);
        expect(clampSlicePlanePosition(3, 4, 4)).toBe(4);
        // Swapped endpoints still produce a clamped value inside the extent.
        expect(clampSlicePlanePosition(99, 10, 0)).toBe(10);
        expect(clampSlicePlanePosition(-99, 10, 0)).toBe(0);
    });

    it('spreads counts evenly across the extent centered on the position', () => {
        expect(slicePlanePositions(0, 10, 5, 1)).toEqual([5]);
        expect(slicePlanePositions(0, 10, 5, 3)).toEqual([0, 5, 10]);
        expect(slicePlanePositions(0, 10, 5, 5)).toEqual([0, 2.5, 5, 7.5, 10]);
        expect(slicePlanePositions(-10, 10, 0, 3)).toEqual([-10, 0, 10]);
        // Off-center positions keep the extent-wide spacing; out-of-extent
        // planes are left for the extractor to decline (no clamped duplicates).
        expect(slicePlanePositions(0, 10, 2, 3)).toEqual([-3, 2, 7]);
        expect(slicePlanePositions(0, 10, 8, 5)).toEqual([3, 5.5, 8, 10.5, 13]);
        // The center itself clamps into the extent first.
        expect(slicePlanePositions(0, 10, 99, 3)).toEqual([5, 10, 15]);
        expect(slicePlanePositions(0, 10, -99, 1)).toEqual([0]);
        // Degenerate extents and invalid counts collapse to the single center plane.
        expect(slicePlanePositions(4, 4, 9, 5)).toEqual([4]);
        expect(slicePlanePositions(0, 10, Number.NaN, 3)).toEqual([0, 5, 10]);
        expect(slicePlanePositions(0, 10, 5, 2)).toEqual([0, 5, 10]);
    });

    it('normalizes counts, resolutions, and opacity onto the offered values', () => {
        expect(normalizeSlicePlaneCount(1)).toBe(1);
        expect(normalizeSlicePlaneCount(0)).toBe(1);
        expect(normalizeSlicePlaneCount(Number.NaN)).toBe(1);
        expect(normalizeSlicePlaneCount(2)).toBe(3);
        expect(normalizeSlicePlaneCount(3)).toBe(3);
        expect(normalizeSlicePlaneCount(4)).toBe(5);
        expect(normalizeSlicePlaneCount(5)).toBe(5);
        expect(normalizeSlicePlaneCount(500)).toBe(5);

        expect(normalizeSlicePlaneResolution(128)).toBe(128);
        expect(normalizeSlicePlaneResolution(256)).toBe(256);
        expect(normalizeSlicePlaneResolution(512)).toBe(512);
        expect(normalizeSlicePlaneResolution(64)).toBe(128);
        expect(normalizeSlicePlaneResolution(200)).toBe(256);
        expect(normalizeSlicePlaneResolution(4096)).toBe(512);
        expect(normalizeSlicePlaneResolution(Number.NaN)).toBe(256);

        expect(clampSlicePlaneOpacity(0.5)).toBe(0.5);
        expect(clampSlicePlaneOpacity(-1)).toBe(0);
        expect(clampSlicePlaneOpacity(2)).toBe(1);
        expect(clampSlicePlaneOpacity(Number.NaN)).toBe(0.9);
    });

    it('normalizes the preset onto parallel/ortho with parallel as the default', () => {
        expect(DEFAULT_SLICE_PLANES_PRESET).toBe('parallel');
        expect(normalizeSlicePlanesPreset('parallel')).toBe('parallel');
        expect(normalizeSlicePlanesPreset('ortho')).toBe('ortho');
        expect(normalizeSlicePlanesPreset(undefined)).toBe('parallel');
        expect(normalizeSlicePlanesPreset(null)).toBe('parallel');
        expect(normalizeSlicePlanesPreset('bogus')).toBe('parallel');
        expect(normalizeSlicePlanesPreset(3)).toBe('parallel');
    });

    it('clamps the shared ortho position into each axis extent independently', () => {
        const bounds = { min: [-1, -2, -3] as [number, number, number], max: [10, 20, 30] as [number, number, number] };
        // Inside every extent: the shared value wins on all three planes.
        expect(orthoSlicePlanePositions(bounds, 5)).toEqual([
            { axis: 'X', position: 5 },
            { axis: 'Y', position: 5 },
            { axis: 'Z', position: 5 }
        ]);
        // Past each upper end: each plane pins to its own axis maximum.
        expect(orthoSlicePlanePositions(bounds, 99)).toEqual([
            { axis: 'X', position: 10 },
            { axis: 'Y', position: 20 },
            { axis: 'Z', position: 30 }
        ]);
        // Below each lower end: each plane pins to its own axis minimum.
        expect(orthoSlicePlanePositions(bounds, -99)).toEqual([
            { axis: 'X', position: -1 },
            { axis: 'Y', position: -2 },
            { axis: 'Z', position: -3 }
        ]);
        // Mixed extents: inside X/Z but past Y's top, so only Y clamps.
        expect(orthoSlicePlanePositions({ min: [0, 0, 0], max: [10, 4, 10] }, 7)).toEqual([
            { axis: 'X', position: 7 },
            { axis: 'Y', position: 4 },
            { axis: 'Z', position: 7 }
        ]);
        // Non-finite positions pin to each axis midpoint.
        expect(orthoSlicePlanePositions(bounds, Number.NaN)).toEqual([
            { axis: 'X', position: 4.5 },
            { axis: 'Y', position: 9 },
            { axis: 'Z', position: 13.5 }
        ]);
    });

    it('reads the per-axis extent out of slice bounds', () => {
        const bounds = { min: [-1, -2, -3] as [number, number, number], max: [10, 20, 30] as [number, number, number] };
        expect(slicePlaneExtent(bounds, 'X')).toEqual([-1, 10]);
        expect(slicePlaneExtent(bounds, 'Y')).toEqual([-2, 20]);
        expect(slicePlaneExtent(bounds, 'Z')).toEqual([-3, 30]);
    });

    it('maps a pointer ray onto each slice axis through the plane centre', () => {
        expect(sliceAxisIndex('X')).toBe(0);
        expect(sliceAxisIndex('Y')).toBe(1);
        expect(sliceAxisIndex('Z')).toBe(2);
        // Ray along -X at z=3: closest point on the Z axis line is z=3.
        expect(sliceDragAxisCoordinate({ rayOrigin: [5, 0, 3], rayDirection: [-1, 0, 0], axisPoint: [0, 0, 0], axis: 'Z' })).toBe(3);
        // Ray along -X at y=-2: closest point on the Y axis line is y=-2.
        expect(sliceDragAxisCoordinate({ rayOrigin: [5, -2, 7], rayDirection: [-2, 0, 0], axisPoint: [1, 0, 1], axis: 'Y' })).toBe(-2);
        // Diagonal ray: origin (4,4,4) toward (-1,-1,-1), X line through (0,1,1).
        // With P = O + λ(-1,-1,-1) and Q = (t,1,1), the distance minimises at
        // λ=3 (P=(1,1,1)) and t=1, so the axis coordinate is 1.
        const diagonal = sliceDragAxisCoordinate({
            rayOrigin: [4, 4, 4],
            rayDirection: [-1, -1, -1],
            axisPoint: [0, 1, 1],
            axis: 'X'
        });
        expect(diagonal).toBeCloseTo(1, 12);
    });

    it('declines parallel rays and non-finite drag inputs', () => {
        expect(
            sliceDragAxisCoordinate({ rayOrigin: [2, 3, 5], rayDirection: [0, 0, -1], axisPoint: [0, 0, 0], axis: 'Z' })
        ).toBeUndefined();
        expect(
            sliceDragAxisCoordinate({ rayOrigin: [Number.NaN, 0, 0], rayDirection: [0, 0, -1], axisPoint: [0, 0, 0], axis: 'X' })
        ).toBeUndefined();
        expect(sliceDragAxisCoordinate({ rayOrigin: [1, 2, 3], rayDirection: [0, 0, 0], axisPoint: [0, 0, 0], axis: 'X' })).toBeUndefined();
        expect(
            sliceDragAxisCoordinate({
                rayOrigin: [1, 2, 3],
                rayDirection: [0, Number.POSITIVE_INFINITY, 0],
                axisPoint: [0, 0, 0],
                axis: 'X'
            })
        ).toBeUndefined();
    });

    it('carries the slice-plane section and patch fields', () => {
        const snapshot: ViewerSettingsSnapshot = {
            widgetId: 'native-vtk-viewer-widget:/tmp/grid.vti',
            title: 'grid.vti',
            hasDataset: true,
            slicePlanes: {
                enabled: true,
                preset: 'parallel',
                axis: 'Y',
                position: 2.5,
                min: -5,
                max: 5,
                resolution: 256,
                interpolation: 'linear',
                interpolationDisabled: false,
                planeCount: 3,
                opacity: 0.9,
                hasData: false
            }
        };
        expect(snapshot.slicePlanes?.planeCount).toBe(3);
        expect(snapshot.slicePlanes?.hasData).toBe(false);
        const patch: ViewerSettingsPatch = {
            slicePlanesEnabled: true,
            slicePlanesPreset: 'ortho',
            slicePlanesAxis: 'X',
            slicePlanesPosition: 1.25,
            slicePlanesResolution: 512,
            slicePlanesInterpolation: 'nearest',
            slicePlanesCount: 5,
            slicePlanesOpacity: 0.5
        };
        expect(patch.slicePlanesPosition).toBe(1.25);
        expect(patch.slicePlanesCount).toBe(5);
        expect(patch.slicePlanesPreset).toBe('ortho');
        expect(snapshot.slicePlanes?.preset).toBe('parallel');
    });

    it('leaves the slice-plane section absent without sliceable geometry', () => {
        const snapshot: ViewerSettingsSnapshot = {
            widgetId: 'native-vtk-viewer-widget:/tmp/cloud.vtp',
            title: 'cloud.vtp',
            hasDataset: true
        };
        expect(snapshot.slicePlanes).toBeUndefined();
    });
});

describe('viewer-settings-model volume crop and histogram contract', () => {
    it('carries the crop window, its extent, and the histogram additively', () => {
        const snapshot: ViewerSettingsSnapshot = {
            widgetId: 'native-vtk-viewer-widget:/tmp/grid.vti',
            title: 'grid.vti',
            hasDataset: true,
            volume: {
                visible: true,
                smooth: true,
                opacityStops: [{ t: 0, alpha: 0 }],
                blendMode: 'mip',
                shade: false,
                crop: { min: [1, 0, 2], max: [3, 4, 5] },
                cropExtent: { min: [0, 0, 0], max: [4, 4, 6] },
                histogram: { binCount: 2, bins: [3, 1], edges: [0, 0.5, 1], sampledCount: 4, totalCount: 4, finiteCount: 4 }
            }
        };
        expect(snapshot.volume?.crop?.min).toEqual([1, 0, 2]);
        expect(snapshot.volume?.cropExtent?.max).toEqual([4, 4, 6]);
        expect(snapshot.volume?.histogram?.bins).toEqual([3, 1]);
        const patch: ViewerSettingsPatch = { volumeCrop: { min: [0, 0, 0], max: [4, 4, 6] } };
        expect(patch.volumeCrop?.max).toEqual([4, 4, 6]);
    });

    it('leaves crop and histogram absent on plain volume snapshots', () => {
        const snapshot: ViewerSettingsSnapshot = {
            widgetId: 'native-vtk-viewer-widget:/tmp/grid.vti',
            title: 'grid.vti',
            hasDataset: true,
            volume: { visible: true, smooth: false, opacityStops: [], blendMode: 'composite', shade: true }
        };
        expect(snapshot.volume?.crop).toBeUndefined();
        expect(snapshot.volume?.histogram).toBeUndefined();
    });
});

describe('viewer-settings-model volume isosurface contract', () => {
    it('carries MinIP blend mode on the snapshot and the patch', () => {
        const snapshot: ViewerSettingsSnapshot = {
            widgetId: 'native-vtk-viewer-widget:/tmp/grid.vti',
            title: 'grid.vti',
            hasDataset: true,
            volume: { visible: true, smooth: true, opacityStops: [], blendMode: 'minip', shade: false }
        };
        expect(snapshot.volume?.blendMode).toBe('minip');
        const patch: ViewerSettingsPatch = { volumeBlendMode: 'minip' };
        expect(patch.volumeBlendMode).toBe('minip');
    });

    it('carries the isosurface subsection and its patch fields additively', () => {
        const snapshot: ViewerSettingsSnapshot = {
            widgetId: 'native-vtk-viewer-widget:/tmp/fem.vtu',
            title: 'fem.vtu',
            hasDataset: true,
            volume: {
                visible: true,
                smooth: false,
                smoothAvailable: false,
                opacityStops: [{ t: 0, alpha: 0 }],
                blendMode: 'mip',
                shade: false,
                isosurfaces: {
                    enabled: true,
                    values: [25, 50, 75],
                    maxValues: 8,
                    range: [0, 100],
                    triangleCount: 1200,
                    truncated: true,
                    note: 'Isosurface shells stopped at 100,000 triangles (shared viewer budget).'
                }
            }
        };
        expect(snapshot.volume?.smoothAvailable).toBe(false);
        expect(snapshot.volume?.isosurfaces?.values).toEqual([25, 50, 75]);
        expect(snapshot.volume?.isosurfaces?.maxValues).toBe(8);
        expect(snapshot.volume?.isosurfaces?.range).toEqual([0, 100]);
        expect(snapshot.volume?.isosurfaces?.truncated).toBe(true);
        expect(snapshot.volume?.isosurfaces?.note).toContain('100,000 triangles');
        const enable: ViewerSettingsPatch = { volumeIsosurfacesEnabled: true };
        const values: ViewerSettingsPatch = { volumeIsovalues: [10, 20] };
        const clear: ViewerSettingsPatch = { volumeIsovalues: [] };
        expect(enable.volumeIsosurfacesEnabled).toBe(true);
        expect(values.volumeIsovalues).toEqual([10, 20]);
        expect(clear.volumeIsovalues).toEqual([]);
    });

    it('leaves isosurfaces and smoothAvailable absent on plain grid snapshots', () => {
        const snapshot: ViewerSettingsSnapshot = {
            widgetId: 'native-vtk-viewer-widget:/tmp/grid.vti',
            title: 'grid.vti',
            hasDataset: true,
            volume: { visible: true, smooth: false, opacityStops: [], blendMode: 'mip', shade: false }
        };
        expect(snapshot.volume?.isosurfaces).toBeUndefined();
        // Absent reads as available (legacy shape: the raycast rows show).
        expect(snapshot.volume?.smoothAvailable).toBeUndefined();
    });
});

describe('viewer-settings-model tally volume transfer contract', () => {
    it('carries the drape transfer fields and the partial patch additively', () => {
        const snapshot: ViewerSettingsSnapshot = {
            widgetId: 'dagmc-viewer-widget:/tmp/fuel_pin_volumes.vtm',
            title: 'fuel_pin_volumes.vtm',
            hasDataset: true,
            tallyVolume: {
                visible: true,
                smooth: true,
                smoothAvailable: true,
                opacityStops: [
                    { t: 0, alpha: 0 },
                    { t: 1, alpha: 1 }
                ],
                blendMode: 'composite',
                shade: true,
                crop: { min: [1, 0, 2], max: [3, 4, 5] },
                cropExtent: { min: [0, 0, 0], max: [4, 4, 6] },
                histogram: { binCount: 2, bins: [3, 1], edges: [0, 0.5, 1], sampledCount: 4, totalCount: 4, finiteCount: 4 }
            }
        };
        expect(snapshot.tallyVolume?.smoothAvailable).toBe(true);
        expect(snapshot.tallyVolume?.blendMode).toBe('composite');
        expect(snapshot.tallyVolume?.shade).toBe(true);
        expect(snapshot.tallyVolume?.crop?.min).toEqual([1, 0, 2]);
        expect(snapshot.tallyVolume?.cropExtent?.max).toEqual([4, 4, 6]);
        expect(snapshot.tallyVolume?.histogram?.bins).toEqual([3, 1]);
        const patch: ViewerSettingsPatch = {
            tallyVolumeTransfer: {
                opacityStops: [{ t: 0.5, alpha: 0.75 }],
                blendMode: 'minip',
                shade: false,
                crop: { min: [0, 0, 0], max: [4, 4, 6] }
            }
        };
        expect(patch.tallyVolumeTransfer?.blendMode).toBe('minip');
        expect(patch.tallyVolumeTransfer?.opacityStops).toEqual([{ t: 0.5, alpha: 0.75 }]);
        expect(patch.tallyVolumeTransfer?.crop?.max).toEqual([4, 4, 6]);
    });

    it('keeps the legacy visible/smooth-only tally shape valid and absent transfer fields undefined', () => {
        const snapshot: ViewerSettingsSnapshot = {
            widgetId: 'dagmc-viewer-widget:/tmp/fuel_pin_volumes.vtm',
            title: 'fuel_pin_volumes.vtm',
            hasDataset: true,
            tallyVolume: { visible: false, smooth: false }
        };
        expect(snapshot.tallyVolume?.visible).toBe(false);
        expect(snapshot.tallyVolume?.smooth).toBe(false);
        expect(snapshot.tallyVolume?.smoothAvailable).toBeUndefined();
        expect(snapshot.tallyVolume?.opacityStops).toBeUndefined();
        expect(snapshot.tallyVolume?.blendMode).toBeUndefined();
        expect(snapshot.tallyVolume?.crop).toBeUndefined();
        expect(snapshot.tallyVolume?.histogram).toBeUndefined();
    });

    it('reports smooth unavailable while carrying the transfer state', () => {
        const snapshot: ViewerSettingsSnapshot = {
            widgetId: 'dagmc-viewer-widget:/tmp/fuel_pin_volumes.vtm',
            title: 'fuel_pin_volumes.vtm',
            hasDataset: true,
            tallyVolume: {
                visible: true,
                smooth: false,
                smoothAvailable: false,
                opacityStops: [{ t: 0, alpha: 0 }],
                blendMode: 'mip',
                shade: false
            }
        };
        expect(snapshot.tallyVolume?.smoothAvailable).toBe(false);
        expect(snapshot.tallyVolume?.opacityStops).toEqual([{ t: 0, alpha: 0 }]);
    });
});

describe('viewer-settings-model range slider', () => {
    it('round-trips thumbs and values over the data span', () => {
        expect(rangeSliderToValue(0, 2, 10)).toBe(2);
        expect(rangeSliderToValue(RANGE_SLIDER_STEPS, 2, 10)).toBe(10);
        expect(rangeSliderToValue(RANGE_SLIDER_STEPS / 2, 0, 100)).toBe(50);
        expect(rangeSliderToValue(-5, 2, 10)).toBe(2);
        expect(rangeSliderToValue(RANGE_SLIDER_STEPS + 9, 2, 10)).toBe(10);
        expect(rangeValueToSlider(2, 2, 10)).toBe(0);
        expect(rangeValueToSlider(10, 2, 10)).toBe(RANGE_SLIDER_STEPS);
        expect(rangeValueToSlider(6, 2, 10)).toBe(RANGE_SLIDER_STEPS / 2);
        expect(rangeValueToSlider(-99, 2, 10)).toBe(0);
        expect(rangeValueToSlider(99, 2, 10)).toBe(RANGE_SLIDER_STEPS);
        expect(rangeValueToSlider(5, 5, 5)).toBe(0);
    });
});
