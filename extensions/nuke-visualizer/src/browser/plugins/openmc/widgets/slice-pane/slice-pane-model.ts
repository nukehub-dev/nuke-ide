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
 * Pure model for the read-only 2D Slice View pane.
 *
 * The pane is a pure observer of the active viewer's Slice planes section:
 * it reads the shared settings snapshot (plus the dataset bounds the
 * viewer already publishes to the Dataset Inspector) and paints the current
 * plane(s) — the single Parallel plane, or the three Ortho planes — as 2D
 * heatmaps. It never writes settings and never moves the 3D camera.
 *
 * Painting follows the Slice preview pattern (`viewer-settings/
 * slice-preview.tsx`): prefer a host that can extract plane grids over its
 * decoded model ({@link SlicePaneHost.getSlicePlaneGrids}, the
 * `slice-extraction` raster for polydata and grids alike, mapped here with
 * the snapshot colormap/range); otherwise fall back to the grid orthoslice
 * preview (`getSlicePreview`, the `slice-view` extraction the Viewer
 * Settings Slice section uses). Hosts without either surface paint nothing
 * and the pane shows its muted hint instead.
 *
 * Pure types + functions only; no React, no DOM, no Theia imports.
 */

import { getColormap } from '../../../../viewer-core/colormaps';
import type { DatasetBounds } from '../../../../viewer-core/dataset-inspector';
import { mapScalar, MAGNITUDE_COMPONENT, type ScalarMapping } from '../../../../viewer-core/scalar-mapping';
import type { SliceGrid, SliceRequest } from '../../../../viewer-core/slice-extraction';
import { SLICE_AXES, type SliceAxis } from '../../../../viewer-core/slice-view';
import {
    clampSlicePlanePosition,
    type ViewerSettingsSnapshot,
    type ViewerSlicePlaneSettings,
    type ViewerSlicePreview,
    type ViewerSliceSettings
} from '../../../../viewer-settings/viewer-settings-model';

/** One painted slice already mapped to RGBA pixels (the preview contract). */
export type SlicePaneImage = ViewerSlicePreview;

/**
 * Structural surface the pane binds to: the Viewer Settings host snapshot
 * subscription plus the two existing data surfaces (dataset summary bounds,
 * grid orthoslice preview) and the optional plane-grid extraction a host
 * with model access can offer. Structural on purpose (Dataset Inspector
 * pattern): any widget with these methods binds, no viewer class imports.
 */
export interface SlicePaneHost {
    /** Current settings snapshot; undefined when the widget cannot report any. */
    getViewerSettingsSnapshot(): ViewerSettingsSnapshot | undefined;
    /** Fires after settings edits; the pane re-reads the snapshot on each event. */
    onDidChangeViewerSettings?(listener: () => void): { dispose(): void };
    /** Grid orthoslice RGBA for the Slice section (rectilinear/image hosts). */
    getSlicePreview?(settings: ViewerSliceSettings): ViewerSlicePreview | undefined;
    /** Dataset summary; only `bounds` is read (per-axis extents for labels/fractions). */
    getDatasetSummary?(): { readonly bounds?: DatasetBounds | undefined } | undefined;
    /**
     * Extract numeric plane grids over the decoded model (one result per
     * request, aligned by index; undefined per plane with no data). Hosts
     * with model access implement this over `slice-extraction`; the pane
     * maps the grids with the snapshot colormap/range.
     */
    getSlicePlaneGrids?(requests: readonly SliceRequest[]): readonly (SliceGrid | undefined)[];
}

/** Whether a widget implements the slice-pane host surface. */
export function isSlicePaneHost(candidate: object | undefined): candidate is SlicePaneHost {
    if (candidate === undefined) {
        return false;
    }
    return typeof (candidate as SlicePaneHost).getViewerSettingsSnapshot === 'function';
}

/** One pane plane: the slice-plane axis/position plus label and axis extents. */
export interface SlicePanePlane {
    /** Plane normal axis (settings casing). */
    readonly axis: SliceAxis;
    /** Absolute position along `axis`, clamped to the resolved axis extent. */
    readonly position: number;
    /** Orthoslice fraction along the axis extent; undefined without a usable extent. */
    readonly fraction?: number;
    /** In-plane axes label (`XY`, `XZ`, or `YZ`). */
    readonly label: string;
    /** Horizontal (width) in-plane axis. */
    readonly uAxis: SliceAxis;
    /** Vertical (height) in-plane axis. */
    readonly vAxis: SliceAxis;
    /** In-plane extents for the axis tick labels; undefined without bounds. */
    readonly uMin?: number;
    readonly uMax?: number;
    readonly vMin?: number;
    readonly vMax?: number;
}

/** What the pane renders for the bound viewer (hint states carry no planes). */
export type SlicePaneState =
    | { readonly kind: 'no-viewer' }
    | { readonly kind: 'loading'; readonly title: string }
    | { readonly kind: 'no-sliceable'; readonly title: string }
    | { readonly kind: 'disabled'; readonly title: string }
    | { readonly kind: 'ready'; readonly title: string; readonly planes: readonly SlicePanePlane[] };

const AXIS_INDEX: Record<SliceAxis, 0 | 1 | 2> = { X: 0, Y: 1, Z: 2 };

/** In-plane `[u, v]` axes per plane axis (same order as the extraction grids). */
const IN_PLANE_AXES: Record<SliceAxis, readonly [SliceAxis, SliceAxis]> = {
    X: ['Y', 'Z'],
    Y: ['X', 'Z'],
    Z: ['X', 'Y']
};

function axisExtent(bounds: DatasetBounds, axis: SliceAxis): readonly [number, number] {
    const index = AXIS_INDEX[axis];
    return [bounds.min[index], bounds.max[index]];
}

/**
 * Resolved extent for one axis: the dataset bounds when reported,
 * otherwise the slice-plane section extent for its selected axis (the only
 * extent that section carries). Undefined when neither is known.
 */
function extentFor(
    axis: SliceAxis,
    slicePlanes: ViewerSlicePlaneSettings,
    bounds: DatasetBounds | undefined
): readonly [number, number] | undefined {
    if (bounds) {
        return axisExtent(bounds, axis);
    }
    return axis === slicePlanes.axis ? [slicePlanes.min, slicePlanes.max] : undefined;
}

function panePlane(
    axis: SliceAxis,
    sharedPosition: number,
    slicePlanes: ViewerSlicePlaneSettings,
    bounds: DatasetBounds | undefined
): SlicePanePlane {
    const [uAxis, vAxis] = IN_PLANE_AXES[axis];
    const extent = extentFor(axis, slicePlanes, bounds);
    const position = extent ? clampSlicePlanePosition(sharedPosition, extent[0], extent[1]) : sharedPosition;
    const fraction =
        extent && extent[1] > extent[0] && Number.isFinite(position)
            ? Math.min(1, Math.max(0, (position - extent[0]) / (extent[1] - extent[0])))
            : undefined;
    const uExtent = bounds ? axisExtent(bounds, uAxis) : undefined;
    const vExtent = bounds ? axisExtent(bounds, vAxis) : undefined;
    return {
        axis,
        position,
        ...(fraction !== undefined ? { fraction } : {}),
        label: `${uAxis}${vAxis}`,
        uAxis,
        vAxis,
        ...(uExtent ? { uMin: uExtent[0], uMax: uExtent[1] } : {}),
        ...(vExtent ? { vMin: vExtent[0], vMax: vExtent[1] } : {})
    };
}

/**
 * Resolve what the pane shows from one settings snapshot plus the dataset
 * bounds (when the host publishes them). Parallel shows the single current
 * plane; Ortho shows one plane per axis at the shared position clamped
 * into each axis extent (the same clamping the 3D Ortho preset applies).
 */
export function resolveSlicePaneState(snapshot: ViewerSettingsSnapshot | undefined, bounds: DatasetBounds | undefined): SlicePaneState {
    if (!snapshot) {
        return { kind: 'no-viewer' };
    }
    if (snapshot.isLoading === true && !snapshot.hasDataset) {
        return { kind: 'loading', title: snapshot.title };
    }
    const slicePlanes = snapshot.slicePlanes;
    if (!slicePlanes) {
        return { kind: 'no-sliceable', title: snapshot.title };
    }
    if (!slicePlanes.enabled) {
        return { kind: 'disabled', title: snapshot.title };
    }
    const planes =
        slicePlanes.preset === 'ortho'
            ? SLICE_AXES.map((axis) => panePlane(axis, slicePlanes.position, slicePlanes, bounds))
            : [panePlane(slicePlanes.axis, slicePlanes.position, slicePlanes, bounds)];
    return { kind: 'ready', title: snapshot.title, planes };
}

/**
 * The scalar mapping the pane shares with the 3D view, rebuilt from the
 * snapshot (colormap, invert/log, effective range, component). Undefined
 * in Solid Color / categorical modes and without a range, where there is
 * no scalar field to paint.
 */
export function scalarMappingFromSnapshot(snapshot: ViewerSettingsSnapshot): ScalarMapping | undefined {
    const colormap = snapshot.colormap;
    const range = snapshot.range;
    if (!colormap || colormap.disabled || !range) {
        return undefined;
    }
    const definition = getColormap(colormap.value);
    if (!definition) {
        return undefined;
    }
    return {
        definition,
        range: [range.min, range.max],
        logScale: colormap.logScale.value,
        invert: colormap.invert,
        component: snapshot.component?.value ?? MAGNITUDE_COMPONENT
    };
}

function toByte(channel: number): number {
    return Math.round(Math.min(1, Math.max(0, channel)) * 255);
}

/**
 * Paint one extracted numeric grid with the shared mapping. Non-finite
 * samples stay fully transparent (alpha 0) so NaN cells never read as data,
 * matching the 3D slice-plane texture painting.
 */
export function sliceGridToRgba(grid: SliceGrid, mapping: ScalarMapping): Uint8ClampedArray {
    const rgba = new Uint8ClampedArray(grid.width * grid.height * 4);
    for (let i = 0; i < grid.width * grid.height; i++) {
        const value = grid.values[i];
        if (!Number.isFinite(value)) {
            continue;
        }
        const color = mapScalar(value, mapping);
        if (!color) {
            continue;
        }
        const at = i * 4;
        rgba[at] = toByte(color[0]);
        rgba[at + 1] = toByte(color[1]);
        rgba[at + 2] = toByte(color[2]);
        rgba[at + 3] = 255;
    }
    return rgba;
}

/**
 * Paint one pane plane from the bound host: host plane-grid extraction
 * first (mapped with the snapshot), then the grid orthoslice preview at
 * the plane fraction. Undefined when neither path yields data (the pane
 * then shows its muted per-plane hint).
 */
export function paintSlicePlane(
    host: SlicePaneHost,
    snapshot: ViewerSettingsSnapshot,
    plane: SlicePanePlane,
    slicePlanes: ViewerSlicePlaneSettings
): SlicePaneImage | undefined {
    if (host.getSlicePlaneGrids) {
        const request: SliceRequest = {
            axis: plane.axis === 'X' ? 'x' : plane.axis === 'Y' ? 'y' : 'z',
            position: plane.position,
            resolution: slicePlanes.resolution,
            interpolation: slicePlanes.interpolationDisabled ? 'nearest' : slicePlanes.interpolation
        };
        const grid = host.getSlicePlaneGrids([request])?.[0];
        if (grid) {
            const mapping = scalarMappingFromSnapshot(snapshot);
            if (mapping) {
                return {
                    width: grid.width,
                    height: grid.height,
                    rgba: sliceGridToRgba(grid, mapping),
                    range: snapshot.range ? [snapshot.range.min, snapshot.range.max] : [grid.uMin, grid.uMax]
                };
            }
        }
    }
    if (host.getSlicePreview && plane.fraction !== undefined) {
        return host.getSlicePreview({
            axis: plane.axis,
            fraction: plane.fraction,
            smooth: slicePlanes.interpolation === 'linear' && !slicePlanes.interpolationDisabled
        });
    }
    return undefined;
}
