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

/**
 * Tests for the Slice View pane model: state resolution (no viewer /
 * loading / no sliceable / disabled / ready), Parallel and Ortho plane
 * clamping + fractions + labels, snapshot mapping sharing, and both paint
 * paths (host plane grids with NaN transparency, grid orthoslice preview).
 * No React, no DOM, no Theia.
 */

import { describe, expect, it, vi } from 'vitest';
import type { DatasetBounds } from '../../../../viewer-core/dataset-inspector';
import type { SliceGrid } from '../../../../viewer-core/slice-extraction';
import type { ViewerSettingsSnapshot, ViewerSlicePlaneSettings } from '../../../../viewer-settings/viewer-settings-model';
import { getColormap } from '../../../../viewer-core/colormaps';
import { mapScalar } from '../../../../viewer-core/scalar-mapping';
import {
    isSlicePaneHost,
    paintSlicePlane,
    resolveSlicePaneState,
    scalarMappingFromSnapshot,
    sliceGridToRgba,
    type SlicePaneHost
} from './slice-pane-model';

const BOUNDS: DatasetBounds = { min: [0, -10, 100], max: [20, 10, 200] };

function slicePlanes(overrides: Partial<ViewerSlicePlaneSettings> = {}): ViewerSlicePlaneSettings {
    return {
        enabled: true,
        preset: 'parallel',
        axis: 'Z',
        position: 150,
        min: 100,
        max: 200,
        resolution: 256,
        interpolation: 'nearest',
        interpolationDisabled: false,
        planeCount: 1,
        opacity: 0.9,
        hasData: true,
        ...overrides
    };
}

function snapshot(overrides: Partial<ViewerSettingsSnapshot> = {}): ViewerSettingsSnapshot {
    return {
        widgetId: 'native-vtk-viewer-widget:/tmp/a.vti',
        title: 'a.vti',
        hasDataset: true,
        colorBy: { value: 'Cell: flux', options: [{ value: 'Cell: flux', label: 'Cell: flux' }] },
        colormap: {
            value: 'Viridis',
            options: ['Viridis'],
            disabled: false,
            invert: false,
            logScale: { value: false, disabled: false }
        },
        range: { mode: 'auto', min: 0, max: 10, dataMin: 0, dataMax: 10 },
        slicePlanes: slicePlanes(),
        ...overrides
    };
}

describe('isSlicePaneHost', () => {
    it('accepts widgets with a snapshot reader and rejects the rest', () => {
        expect(isSlicePaneHost({ getViewerSettingsSnapshot: () => undefined })).toBe(true);
        expect(isSlicePaneHost({})).toBe(false);
        expect(isSlicePaneHost({ getViewerSettingsSnapshot: 'nope' })).toBe(false);
        expect(isSlicePaneHost(undefined)).toBe(false);
    });
});

describe('resolveSlicePaneState', () => {
    it('reports the hint states', () => {
        expect(resolveSlicePaneState(undefined, BOUNDS)).toEqual({ kind: 'no-viewer' });
        expect(resolveSlicePaneState(snapshot({ isLoading: true, hasDataset: false }), BOUNDS)).toEqual({
            kind: 'loading',
            title: 'a.vti'
        });
        expect(resolveSlicePaneState(snapshot({ slicePlanes: undefined }), BOUNDS)).toEqual({
            kind: 'no-sliceable',
            title: 'a.vti'
        });
        expect(resolveSlicePaneState(snapshot({ slicePlanes: slicePlanes({ enabled: false }) }), BOUNDS)).toEqual({
            kind: 'disabled',
            title: 'a.vti'
        });
    });

    it('resolves the single Parallel plane with clamped position and fraction', () => {
        const state = resolveSlicePaneState(snapshot({ slicePlanes: slicePlanes({ position: 250 }) }), BOUNDS);
        expect(state.kind).toBe('ready');
        if (state.kind !== 'ready') {
            return;
        }
        expect(state.planes).toHaveLength(1);
        const plane = state.planes[0];
        // Bounds (cell centers [100, 200]) clamp the out-of-range position.
        expect(plane.axis).toBe('Z');
        expect(plane.label).toBe('XY');
        expect(plane.position).toBe(200);
        expect(plane.fraction).toBe(1);
        expect(plane.uMin).toBe(0);
        expect(plane.uMax).toBe(20);
        expect(plane.vMin).toBe(-10);
        expect(plane.vMax).toBe(10);
    });

    it('falls back to the section extent without dataset bounds', () => {
        const state = resolveSlicePaneState(snapshot({ slicePlanes: slicePlanes({ position: 125 }) }), undefined);
        expect(state.kind).toBe('ready');
        if (state.kind !== 'ready') {
            return;
        }
        const plane = state.planes[0];
        expect(plane.position).toBe(125);
        expect(plane.fraction).toBe(0.25);
        expect(plane.uMin).toBeUndefined();
    });

    it('clamps each Ortho plane into its own axis extent', () => {
        // Shared position 150: beyond X max (20) and Y max (10), inside Z.
        const state = resolveSlicePaneState(snapshot({ slicePlanes: slicePlanes({ preset: 'ortho', position: 150 }) }), BOUNDS);
        expect(state.kind).toBe('ready');
        if (state.kind !== 'ready') {
            return;
        }
        expect(state.planes.map((plane) => plane.axis)).toEqual(['X', 'Y', 'Z']);
        expect(state.planes.map((plane) => plane.label)).toEqual(['YZ', 'XZ', 'XY']);
        expect(state.planes.map((plane) => plane.position)).toEqual([20, 10, 150]);
        expect(state.planes.map((plane) => plane.fraction)).toEqual([1, 1, 0.5]);
    });

    it('omits the fraction for a degenerate axis extent', () => {
        const flat: DatasetBounds = { min: [0, 0, 5], max: [10, 10, 5] };
        const state = resolveSlicePaneState(snapshot(), flat);
        expect(state.kind).toBe('ready');
        if (state.kind !== 'ready') {
            return;
        }
        expect(state.planes[0].fraction).toBeUndefined();
        expect(state.planes[0].position).toBe(5);
    });
});

describe('scalarMappingFromSnapshot', () => {
    it('shares colormap, invert/log, range, and component with the snapshot', () => {
        const mapping = scalarMappingFromSnapshot(
            snapshot({
                colormap: {
                    value: 'Jet',
                    options: ['Jet'],
                    disabled: false,
                    invert: true,
                    logScale: { value: true, disabled: false }
                },
                range: { mode: 'custom', min: 2, max: 8, dataMin: 0, dataMax: 10 },
                component: { value: 1, options: [{ value: 1, label: 'X' }] }
            })
        );
        expect(mapping?.definition).toBe(getColormap('Jet'));
        expect(mapping?.range).toEqual([2, 8]);
        expect(mapping?.invert).toBe(true);
        expect(mapping?.logScale).toBe(true);
        expect(mapping?.component).toBe(1);
    });

    it('is undefined without scalar mapping (solid/categorical, no range, unknown map)', () => {
        const base = snapshot();
        expect(scalarMappingFromSnapshot({ ...base, colormap: { ...base.colormap!, disabled: true } })).toBeUndefined();
        expect(scalarMappingFromSnapshot({ ...base, range: undefined })).toBeUndefined();
        expect(scalarMappingFromSnapshot({ ...base, colormap: undefined })).toBeUndefined();
        expect(scalarMappingFromSnapshot({ ...base, colormap: { ...base.colormap!, value: 'NoSuchMap' } })).toBeUndefined();
    });
});

describe('sliceGridToRgba', () => {
    it('maps finite cells and leaves NaN transparent', () => {
        const mapping = scalarMappingFromSnapshot(snapshot());
        expect(mapping).toBeDefined();
        const grid: SliceGrid = {
            axis: 'z',
            position: 150,
            width: 3,
            height: 1,
            uMin: 0,
            uMax: 3,
            vMin: 0,
            vMax: 1,
            values: new Float32Array([0, Number.NaN, 10])
        };
        const rgba = sliceGridToRgba(grid, mapping!);
        expect(rgba).toHaveLength(12);
        expect(rgba[3]).toBe(255);
        // NaN cell: fully transparent, never the preset nanColor.
        expect([rgba[4], rgba[5], rgba[6], rgba[7]]).toEqual([0, 0, 0, 0]);
        expect(rgba[11]).toBe(255);
        const mid = mapScalar(10, mapping!)!;
        expect([rgba[8], rgba[9], rgba[10]]).toEqual(mid.map((channel) => Math.round(Math.min(1, Math.max(0, channel)) * 255)));
    });
});

describe('paintSlicePlane', () => {
    const plane = {
        axis: 'Z' as const,
        position: 150,
        fraction: 0.5,
        label: 'XY',
        uAxis: 'X' as const,
        vAxis: 'Y' as const
    };

    it('paints host plane grids through the shared mapping (polydata path)', () => {
        const grid: SliceGrid = {
            axis: 'z',
            position: 150,
            width: 2,
            height: 1,
            uMin: 0,
            uMax: 2,
            vMin: 0,
            vMax: 1,
            values: new Float32Array([5, Number.NaN])
        };
        const getSlicePlaneGrids = vi.fn(() => [grid]);
        const host: SlicePaneHost = { getViewerSettingsSnapshot: () => snapshot(), getSlicePlaneGrids };
        const image = paintSlicePlane(host, snapshot(), plane, slicePlanes({ resolution: 128, interpolation: 'linear' }));
        expect(getSlicePlaneGrids).toHaveBeenCalledWith([{ axis: 'z', position: 150, resolution: 128, interpolation: 'linear' }]);
        expect(image?.width).toBe(2);
        expect(image?.rgba[3]).toBe(255);
        expect(image?.rgba[7]).toBe(0);
        expect(image?.range).toEqual([0, 10]);
    });

    it('forces nearest when the snapshot disables interpolation', () => {
        const getSlicePlaneGrids = vi.fn(() => [undefined]);
        const host: SlicePaneHost = { getViewerSettingsSnapshot: () => snapshot(), getSlicePlaneGrids };
        paintSlicePlane(host, snapshot(), plane, slicePlanes({ interpolation: 'linear', interpolationDisabled: true }));
        expect(getSlicePlaneGrids).toHaveBeenCalledWith([{ axis: 'z', position: 150, resolution: 256, interpolation: 'nearest' }]);
    });

    it('falls back to the grid orthoslice preview at the plane fraction', () => {
        const preview = { width: 2, height: 2, rgba: new Uint8ClampedArray(16), range: [0, 10] as const };
        const getSlicePreview = vi.fn(() => preview);
        const host: SlicePaneHost = { getViewerSettingsSnapshot: () => snapshot(), getSlicePreview };
        const image = paintSlicePlane(host, snapshot(), plane, slicePlanes({ interpolation: 'linear' }));
        expect(getSlicePreview).toHaveBeenCalledWith({ axis: 'Z', fraction: 0.5, smooth: true });
        expect(image).toBe(preview);
    });

    it('returns undefined without a data path or a fraction', () => {
        const host: SlicePaneHost = { getViewerSettingsSnapshot: () => snapshot() };
        expect(paintSlicePlane(host, snapshot(), plane, slicePlanes())).toBeUndefined();
        const previewHost: SlicePaneHost = {
            getViewerSettingsSnapshot: () => snapshot(),
            getSlicePreview: () => undefined
        };
        expect(paintSlicePlane(previewHost, snapshot(), { ...plane, fraction: undefined }, slicePlanes())).toBeUndefined();
    });
});
