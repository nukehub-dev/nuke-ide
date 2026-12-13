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
// ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HEADERS OR CONTRIBUTORS
// BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
// CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
// SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
// INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
// CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
// ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
// POSSIBILITY OF SUCH DAMAGE.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

/**
 * Pure slice-plane extraction over a decoded native VTK model.
 *
 * A request names an axis-aligned plane (`axis` + absolute `position`), a
 * grid `resolution` (cells across the larger in-plane extent, clamped to
 * {@link MAX_SLICE_RESOLUTION}), and an interpolation mode. The result is a
 * numeric grid in data coordinates: `width` cells along `u`, `height`
 * along `v`, values row-major (`height * width`, row 0 at `vMin`, column 0
 * at `uMin`), `NaN` where the plane misses the data. Color mapping is the
 * caller's job (the shared colormap/scalar-mapping pipeline); this module
 * never produces pixels.
 *
 * Axis mapping: the plane position runs along `axis`; the in-plane axes are
 * the other two in order (`x` -> `(y, z)`, `y` -> `(x, z)`, `z` -> `(x, y)`).
 * Grid points sit at output-cell centers.
 *
 * Families:
 *
 * - `rectilinear` / `image`: the selected cell array is sampled at the
 *   containing cell (`nearest` and `linear` alike — cell data has no nodal
 *   values to blend). A selected point array uses trilinear interpolation
 *   over the grid-point lattice in `linear` mode (needs the cell-boundary
 *   `gridAxes` the rectilinear/image decoders store) and the nearest lattice
 *   point in `nearest` mode. Without `gridAxes` (structured-grid decoders),
 *   cell arrays still sample through the stored cell centers; point arrays
 *   then have no lattice coordinates and slice to undefined.
 * - `polydata`: every triangle is intersected with the plane, producing a
 *   segment whose endpoint values are barycentric-interpolated point values
 *   (cell arrays contribute their constant cell value). Segments are
 *   rasterized with a grid DDA walk: each touched cell takes the value at
 *   the point on the segment nearest its center, so cost stays
 *   O(triangles + cells touched). Later segments overwrite earlier ones in
 *   shared cells. A triangle lying in the plane contributes its outline
 *   edges only.
 *
 * Component selection mirrors the color-by pipeline (`tupleScalar`):
 * scalar arrays ignore `component`; vector arrays use the given index
 * (clamped into range, truncated), `undefined` means the first component,
 * and a negative value is the magnitude sentinel
 * ({@link MAGNITUDE_COMPONENT}).
 *
 * Unsupported families, missing arrays, degenerate bounds, and empty
 * intersections all return undefined — callers show a "no slice data"
 * state instead of a stale plane. Pure functions + types only; no DOM, no
 * three.js, no Theia imports beyond the model type.
 */

import type { NativeVtkDataArray, NativeVtkModel } from '../plugins/openmc/widgets/native-vtk/native-vtk-data';
import { MAGNITUDE_COMPONENT, tupleScalar } from './scalar-mapping';

/** Slice plane normal axis (lowercase; the orthoslice preview uses its own uppercase `SliceAxis`). */
export type SliceAxis = 'x' | 'y' | 'z';

/** Hard cap on slice-grid cells across the larger in-plane extent. */
export const MAX_SLICE_RESOLUTION = 512;

/** One slice-plane extraction request. */
export interface SliceRequest {
    readonly axis: SliceAxis;
    /** Absolute coordinate along `axis`. */
    readonly position: number;
    /** Grid cells across the larger in-plane extent; clamped to [1, {@link MAX_SLICE_RESOLUTION}]. */
    readonly resolution: number;
    readonly interpolation: 'nearest' | 'linear';
}

/** One extracted numeric slice grid (row-major, `NaN` outside the data). */
export interface SliceGrid {
    readonly axis: SliceAxis;
    readonly position: number;
    /** Cells along `u`. */
    readonly width: number;
    /** Cells along `v`. */
    readonly height: number;
    readonly uMin: number;
    readonly uMax: number;
    readonly vMin: number;
    readonly vMax: number;
    /** `height * width` values, row 0 at `vMin`, column 0 at `uMin`. */
    readonly values: Float32Array;
}

/** Axis-aligned dataset bounds in world coordinates. */
export interface SliceBounds {
    readonly min: readonly [number, number, number];
    readonly max: readonly [number, number, number];
}

/** Data-array association a slice can sample. */
export type SliceArrayAssociation = 'point' | 'cell';

/** Structural reference to one model array. */
export interface SliceArrayId {
    readonly association: SliceArrayAssociation;
    readonly name: string;
}

/**
 * How {@link extractSlice} identifies the array to sample: a color-by string
 * (`Point: <name>` / `Cell: <name>`), a bare array name (point arrays win
 * ties), an {@link SliceArrayId}, or the model array object itself.
 */
export type SliceArraySelector = string | SliceArrayId | NativeVtkDataArray;

const AXIS_INDEX: Record<SliceAxis, 0 | 1 | 2> = { x: 0, y: 1, z: 2 };

const IN_PLANE_AXES: Record<SliceAxis, readonly [SliceAxis, SliceAxis]> = {
    x: ['y', 'z'],
    y: ['x', 'z'],
    z: ['x', 'y']
};

/** Coordinate index (0 = x, 1 = y, 2 = z) of a slice axis. */
export function sliceAxisIndex(axis: SliceAxis): 0 | 1 | 2 {
    return AXIS_INDEX[axis];
}

/** In-plane `[u, v]` axes for a slice axis: the other two axes in order. */
export function sliceInPlaneAxes(axis: SliceAxis): readonly [SliceAxis, SliceAxis] {
    return IN_PLANE_AXES[axis];
}

/** Unit normal vector of the slice plane for `axis`. */
export function sliceAxisUnitVector(axis: SliceAxis): readonly [number, number, number] {
    const vector: [number, number, number] = [0, 0, 0];
    vector[sliceAxisIndex(axis)] = 1;
    return vector;
}

function isSliceAxis(value: unknown): value is SliceAxis {
    return value === 'x' || value === 'y' || value === 'z';
}

function clamp01(value: number): number {
    return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

function isStrictlyMonotonic(coords: ArrayLike<number>): boolean {
    if (coords.length < 2) {
        return false;
    }
    let increasing = true;
    let decreasing = true;
    for (let i = 1; i < coords.length; i++) {
        if (!Number.isFinite(coords[i])) {
            return false;
        }
        if (!(coords[i] > coords[i - 1])) {
            increasing = false;
        }
        if (!(coords[i] < coords[i - 1])) {
            decreasing = false;
        }
    }
    return increasing || decreasing;
}

/** Bounds over every complete xyz triple in `positions`; undefined without one finite triple per axis. */
function boundsFromPositions(positions: ArrayLike<number> | undefined): SliceBounds | undefined {
    if (!positions || positions.length < 3) {
        return undefined;
    }
    const min: [number, number, number] = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
    const max: [number, number, number] = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
    for (let at = 0; at + 2 < positions.length; at += 3) {
        for (let axis = 0; axis < 3; axis++) {
            const value = positions[at + axis];
            if (!Number.isFinite(value)) {
                continue;
            }
            if (value < min[axis]) {
                min[axis] = value;
            }
            if (value > max[axis]) {
                max[axis] = value;
            }
        }
    }
    if (!min.every(Number.isFinite) || !max.every(Number.isFinite)) {
        return undefined;
    }
    return { min, max };
}

/** Bounds from monotonic grid-boundary axes; undefined when axes are absent or malformed. */
function boundsFromGridAxes(data: NativeVtkModel): SliceBounds | undefined {
    const axes = data.gridAxes;
    if (!axes || axes.length !== 3 || !axes.every((axis) => axis && axis.length >= 2 && isStrictlyMonotonic(axis))) {
        return undefined;
    }
    const min = axes.map((axis) => Math.min(axis[0], axis[axis.length - 1])) as [number, number, number];
    const max = axes.map((axis) => Math.max(axis[0], axis[axis.length - 1])) as [number, number, number];
    return { min, max };
}

/**
 * Dataset bounds for slicing: grid-boundary extents for rectilinear/image
 * models with `gridAxes` (cell-center extents otherwise), point-coordinate
 * bounds for polydata. Undefined without usable geometry.
 */
export function sliceBounds(data: NativeVtkModel): SliceBounds | undefined {
    if (!data || typeof data !== 'object') {
        return undefined;
    }
    switch (data.family) {
        case 'rectilinear':
        case 'image':
            return boundsFromGridAxes(data) ?? boundsFromPositions(data.positions);
        case 'polydata':
            return boundsFromPositions(data.positions);
        default:
            return undefined;
    }
}

function findArray(data: NativeVtkModel, association: SliceArrayAssociation, name: string): NativeVtkDataArray | undefined {
    const list = association === 'point' ? data.pointArrays : data.cellArrays;
    return list?.find((array) => array && array.name === name);
}

const COLOR_BY_RE = /^(Point|Cell):\s*(.+)$/;

function resolveArray(data: NativeVtkModel, selector: SliceArraySelector): NativeVtkDataArray | undefined {
    if (typeof selector === 'string') {
        const trimmed = selector.trim();
        if (!trimmed) {
            return undefined;
        }
        const match = COLOR_BY_RE.exec(trimmed);
        if (match) {
            return findArray(data, match[1] === 'Point' ? 'point' : 'cell', match[2].trim());
        }
        return findArray(data, 'point', trimmed) ?? findArray(data, 'cell', trimmed);
    }
    if (selector && typeof selector === 'object') {
        const { association, name } = selector;
        if ((association === 'point' || association === 'cell') && typeof name === 'string') {
            return findArray(data, association, name);
        }
    }
    return undefined;
}

function isUsableArray(array: NativeVtkDataArray): boolean {
    return (
        typeof array.name === 'string' &&
        (array.association === 'point' || array.association === 'cell') &&
        Number.isInteger(array.components) &&
        array.components >= 1 &&
        !!array.values &&
        array.values.length >= array.components
    );
}

function tupleCount(array: NativeVtkDataArray): number {
    return Math.floor(array.values.length / array.components);
}

/**
 * Resolve a requested component for `components`-wide tuples: scalar arrays
 * ignore it (0); undefined/non-finite means the first component; a valid
 * index is truncated and clamped into range; any negative value keeps the
 * magnitude sentinel so slices match the color-by pipeline.
 */
function resolveComponent(components: number, component: number | undefined): number {
    if (components <= 1 || component === undefined || !Number.isFinite(component)) {
        return 0;
    }
    const truncated = Math.trunc(component);
    if (truncated < 0) {
        return MAGNITUDE_COMPONENT;
    }
    return Math.min(truncated, components - 1);
}

function scalarAt(array: NativeVtkDataArray, tuple: number, component: number): number {
    if (!Number.isInteger(tuple) || tuple < 0 || tuple >= tupleCount(array)) {
        return Number.NaN;
    }
    return tupleScalar(array.values, array.components, tuple, component);
}

function effectiveResolution(resolution: number): number | undefined {
    if (!Number.isFinite(resolution) || resolution <= 0) {
        return undefined;
    }
    return Math.min(MAX_SLICE_RESOLUTION, Math.max(1, Math.floor(resolution)));
}

/** Output `[width, height]`: `resolution` across the larger extent, aspect preserved. */
function sliceGridSize(uExtent: number, vExtent: number, resolution: number): { width: number; height: number } | undefined {
    // A zero in-plane extent (flat data sliced across its plane) still yields a
    // one-cell row/column along the line of intersection; only a fully
    // degenerate plane (both extents zero) has no area to sample.
    if (!Number.isFinite(uExtent) || !Number.isFinite(vExtent) || !(uExtent >= 0) || !(vExtent >= 0)) {
        return undefined;
    }
    const larger = Math.max(uExtent, vExtent);
    if (!(larger > 0)) {
        return undefined;
    }
    const clampCells = (extent: number): number => Math.min(resolution, Math.max(1, Math.round((resolution * extent) / larger)));
    return { width: clampCells(uExtent), height: clampCells(vExtent) };
}

interface Bracket {
    /** Lower interval index: `coords[lo] .. coords[lo + 1]` contains the value. */
    readonly lo: number;
    /** Position within the interval, in [0, 1] from `coords[lo]`. */
    readonly t: number;
}

/** Bracket `value` in a strictly monotonic coordinate array; undefined outside its range. */
function bracket(coords: ArrayLike<number>, value: number): Bracket | undefined {
    const count = coords.length;
    if (count < 2 || !Number.isFinite(value)) {
        return undefined;
    }
    const first = coords[0];
    const last = coords[count - 1];
    if (!Number.isFinite(first) || !Number.isFinite(last) || value < Math.min(first, last) || value > Math.max(first, last)) {
        return undefined;
    }
    const ascending = last >= first;
    let lo = 0;
    let hi = count - 1;
    while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (ascending ? coords[mid] <= value : coords[mid] >= value) {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    const span = coords[lo + 1] - coords[lo];
    return { lo, t: span === 0 ? 0 : clamp01((value - coords[lo]) / span) };
}

/** Index of the coordinate in `coords` nearest `value` (clamped to the ends). */
function nearestAlong(coords: ArrayLike<number>, value: number): number {
    if (coords.length === 1) {
        return 0;
    }
    const clamped = Math.min(
        Math.max(value, Math.min(coords[0], coords[coords.length - 1])),
        Math.max(coords[0], coords[coords.length - 1])
    );
    const hit = bracket(coords, clamped);
    if (!hit) {
        return 0;
    }
    return hit.t < 0.5 ? hit.lo : Math.min(coords.length - 1, hit.lo + 1);
}

type AxisTriplet = readonly [number, number, number];

function gridDimensionsOf(data: NativeVtkModel): AxisTriplet | undefined {
    const dims = data.gridDimensions;
    if (dims && dims.length === 3 && dims.every((dim) => Number.isInteger(dim) && dim > 0)) {
        return [dims[0], dims[1], dims[2]];
    }
    const axes = data.gridAxes;
    if (axes && axes.length === 3 && axes.every((axis) => axis && axis.length >= 2)) {
        return [axes[0].length - 1, axes[1].length - 1, axes[2].length - 1];
    }
    return undefined;
}

function validGridAxes(
    data: NativeVtkModel,
    dims: AxisTriplet
): readonly [ArrayLike<number>, ArrayLike<number>, ArrayLike<number>] | undefined {
    const axes = data.gridAxes;
    if (!axes || axes.length !== 3) {
        return undefined;
    }
    for (let axis = 0; axis < 3; axis++) {
        if (!axes[axis] || axes[axis].length !== dims[axis] + 1 || !isStrictlyMonotonic(axes[axis])) {
            return undefined;
        }
    }
    return [axes[0], axes[1], axes[2]];
}

/** Per-axis cell-center coordinates read along the first row/column of the x-fastest center buffer. */
function centersPerAxis(positions: ArrayLike<number> | undefined, dims: AxisTriplet): AxisTriplet[] | undefined {
    const [nx, ny, nz] = dims;
    if (!positions || positions.length < nx * ny * nz * 3) {
        return undefined;
    }
    const centers: AxisTriplet[] = [];
    for (let axis = 0; axis < 3; axis++) {
        const count = dims[axis];
        const coords = new Float64Array(count);
        for (let index = 0; index < count; index++) {
            const cell = axis === 0 ? index : axis === 1 ? index * nx : index * nx * ny;
            coords[index] = positions[cell * 3 + axis];
        }
        if (!isStrictlyMonotonic(coords)) {
            return undefined;
        }
        centers.push(coords as unknown as AxisTriplet);
    }
    return centers;
}

interface GridGeometry {
    readonly dims: AxisTriplet;
    /** Cell-boundary (grid-point) coordinates per axis, when the decoder stored them. */
    readonly boundaries: readonly [ArrayLike<number>, ArrayLike<number>, ArrayLike<number>] | undefined;
    /** Per-axis cell-center coordinates, only when `boundaries` is absent. */
    readonly centers: readonly [ArrayLike<number>, ArrayLike<number>, ArrayLike<number>] | undefined;
}

function resolveGridGeometry(data: NativeVtkModel): GridGeometry | undefined {
    const dims = gridDimensionsOf(data);
    if (!dims) {
        return undefined;
    }
    const boundaries = validGridAxes(data, dims);
    if (boundaries) {
        return { dims, boundaries, centers: undefined };
    }
    const centers = centersPerAxis(data.positions, dims) as readonly [ArrayLike<number>, ArrayLike<number>, ArrayLike<number>] | undefined;
    if (!centers) {
        return undefined;
    }
    return { dims, boundaries: undefined, centers };
}

type PointSampler = (x: number, y: number, z: number) => number;

function rectilinearSampler(
    array: NativeVtkDataArray,
    component: number,
    geometry: GridGeometry,
    interpolation: SliceRequest['interpolation']
): PointSampler | undefined {
    const [nx, ny, nz] = geometry.dims;
    const coordsOf = (x: number, y: number, z: number): readonly [number, number, number] => [x, y, z];

    if (array.association === 'cell') {
        if (tupleCount(array) !== nx * ny * nz) {
            return undefined;
        }
        return (x, y, z) => {
            const point = coordsOf(x, y, z);
            const cell: number[] = [];
            for (let axis = 0; axis < 3; axis++) {
                if (geometry.boundaries) {
                    const hit = bracket(geometry.boundaries[axis], point[axis]);
                    if (!hit) {
                        return Number.NaN;
                    }
                    cell.push(hit.lo);
                } else if (geometry.centers) {
                    cell.push(nearestAlong(geometry.centers[axis], point[axis]));
                } else {
                    return Number.NaN;
                }
            }
            return scalarAt(array, cell[0] + nx * (cell[1] + ny * cell[2]), component);
        };
    }

    // Point data needs the grid-point lattice; without boundary axes there
    // are no lattice coordinates to sample against.
    const boundaries = geometry.boundaries;
    if (!boundaries || tupleCount(array) !== (nx + 1) * (ny + 1) * (nz + 1)) {
        return undefined;
    }
    const pointIndex = (i: number, j: number, k: number): number => i + (nx + 1) * (j + (ny + 1) * k);

    if (interpolation === 'linear') {
        return (x, y, z) => {
            const point = coordsOf(x, y, z);
            const brackets: Bracket[] = [];
            for (let axis = 0; axis < 3; axis++) {
                const hit = bracket(boundaries[axis], point[axis]);
                if (!hit) {
                    return Number.NaN;
                }
                brackets.push(hit);
            }
            const [bx, by, bz] = brackets;
            const corner = (di: number, dj: number, dk: number): number =>
                scalarAt(array, pointIndex(bx.lo + di, by.lo + dj, bz.lo + dk), component);
            const x00 = corner(0, 0, 0) + (corner(1, 0, 0) - corner(0, 0, 0)) * bx.t;
            const x10 = corner(0, 1, 0) + (corner(1, 1, 0) - corner(0, 1, 0)) * bx.t;
            const x01 = corner(0, 0, 1) + (corner(1, 0, 1) - corner(0, 0, 1)) * bx.t;
            const x11 = corner(0, 1, 1) + (corner(1, 1, 1) - corner(0, 1, 1)) * bx.t;
            const y0 = x00 + (x10 - x00) * by.t;
            const y1 = x01 + (x11 - x01) * by.t;
            return y0 + (y1 - y0) * bz.t;
        };
    }

    return (x, y, z) => {
        const point = coordsOf(x, y, z);
        const i = nearestAlong(boundaries[0], point[0]);
        const j = nearestAlong(boundaries[1], point[1]);
        const k = nearestAlong(boundaries[2], point[2]);
        return scalarAt(array, pointIndex(i, j, k), component);
    };
}

interface GridLayout {
    readonly axisIndex: number;
    readonly uAxis: number;
    readonly vAxis: number;
    readonly uMin: number;
    readonly uMax: number;
    readonly vMin: number;
    readonly vMax: number;
    readonly width: number;
    readonly height: number;
}

function gridLayout(request: SliceRequest, bounds: SliceBounds, resolution: number): GridLayout | undefined {
    const axisIndex = sliceAxisIndex(request.axis);
    const [uAxis, vAxis] = IN_PLANE_AXES[request.axis].map((axis) => sliceAxisIndex(axis)) as [number, number];
    const uMin = bounds.min[uAxis];
    const uMax = bounds.max[uAxis];
    const vMin = bounds.min[vAxis];
    const vMax = bounds.max[vAxis];
    const size = sliceGridSize(uMax - uMin, vMax - vMin, resolution);
    if (!size) {
        return undefined;
    }
    return { axisIndex, uAxis, vAxis, uMin, uMax, vMin, vMax, width: size.width, height: size.height };
}

function makeGrid(request: SliceRequest, layout: GridLayout, values: Float32Array): SliceGrid {
    return {
        axis: request.axis,
        position: request.position,
        width: layout.width,
        height: layout.height,
        uMin: layout.uMin,
        uMax: layout.uMax,
        vMin: layout.vMin,
        vMax: layout.vMax,
        values
    };
}

function extractRectilinearSlice(
    data: NativeVtkModel,
    array: NativeVtkDataArray,
    component: number,
    request: SliceRequest,
    bounds: SliceBounds,
    resolution: number
): SliceGrid | undefined {
    const layout = gridLayout(request, bounds, resolution);
    const geometry = resolveGridGeometry(data);
    if (!layout || !geometry) {
        return undefined;
    }
    if (request.position < bounds.min[layout.axisIndex] || request.position > bounds.max[layout.axisIndex]) {
        return undefined;
    }
    const sample = rectilinearSampler(array, component, geometry, request.interpolation);
    if (!sample) {
        return undefined;
    }
    const du = (layout.uMax - layout.uMin) / layout.width;
    const dv = (layout.vMax - layout.vMin) / layout.height;
    const values = new Float32Array(layout.width * layout.height).fill(Number.NaN);
    const point: [number, number, number] = [0, 0, 0];
    point[layout.axisIndex] = request.position;
    for (let row = 0; row < layout.height; row++) {
        point[layout.vAxis] = layout.vMin + (row + 0.5) * dv;
        for (let column = 0; column < layout.width; column++) {
            point[layout.uAxis] = layout.uMin + (column + 0.5) * du;
            values[row * layout.width + column] = sample(point[0], point[1], point[2]);
        }
    }
    return makeGrid(request, layout, values);
}

interface SliceSegment {
    readonly u0: number;
    readonly v0: number;
    readonly u1: number;
    readonly v1: number;
    readonly w0: number;
    readonly w1: number;
}

/** Liang-Barsky clip of the segment parameter range to the grid rectangle; undefined when disjoint. */
function clipSegmentParameter(segment: SliceSegment, layout: GridLayout): readonly [number, number] | undefined {
    const du = segment.u1 - segment.u0;
    const dv = segment.v1 - segment.v0;
    let tMin = 0;
    let tMax = 1;
    const inequalities: readonly (readonly [number, number])[] = [
        [-du, segment.u0 - layout.uMin],
        [du, layout.uMax - segment.u0],
        [-dv, segment.v0 - layout.vMin],
        [dv, layout.vMax - segment.v0]
    ];
    for (const [p, q] of inequalities) {
        if (p === 0) {
            if (q < 0) {
                return undefined;
            }
            continue;
        }
        const r = q / p;
        if (p < 0) {
            tMin = Math.max(tMin, r);
        } else {
            tMax = Math.min(tMax, r);
        }
        if (tMin > tMax) {
            return undefined;
        }
    }
    return [tMin, tMax];
}

/**
 * Rasterize one plane segment: clip it to the grid, walk the cells it passes
 * through (grid DDA), and give each touched cell the segment value at the
 * point nearest the cell center. Returns true when a cell was marked.
 */
function rasterizeSegment(segment: SliceSegment, layout: GridLayout, values: Float32Array): boolean {
    const clipped = clipSegmentParameter(segment, layout);
    if (!clipped) {
        return false;
    }
    const [t0, t1] = clipped;
    const u0 = segment.u0 + (segment.u1 - segment.u0) * t0;
    const v0 = segment.v0 + (segment.v1 - segment.v0) * t0;
    const u1 = segment.u0 + (segment.u1 - segment.u0) * t1;
    const v1 = segment.v0 + (segment.v1 - segment.v0) * t1;
    const w0 = segment.w0 + (segment.w1 - segment.w0) * t0;
    const w1 = segment.w0 + (segment.w1 - segment.w0) * t1;

    const du = (layout.uMax - layout.uMin) / layout.width;
    const dv = (layout.vMax - layout.vMin) / layout.height;
    const duTotal = u1 - u0;
    const dvTotal = v1 - v0;
    const lengthSquared = duTotal * duTotal + dvTotal * dvTotal;

    let marked = false;
    const markCell = (column: number, row: number): void => {
        const centerU = layout.uMin + (column + 0.5) * du;
        const centerV = layout.vMin + (row + 0.5) * dv;
        const along = lengthSquared > 0 ? clamp01(((centerU - u0) * duTotal + (centerV - v0) * dvTotal) / lengthSquared) : 0;
        values[row * layout.width + column] = w0 + (w1 - w0) * along;
        marked = true;
    };

    const clampCell = (cell: number, count: number): number => Math.min(count - 1, Math.max(0, cell));
    // Zero-extent axes have one cell; dividing by the zero cell size would NaN.
    const cellIndex = (value: number, min: number, cellSize: number, count: number): number =>
        cellSize > 0 ? clampCell(Math.floor((value - min) / cellSize), count) : 0;
    const cellAt = (u: number, v: number): readonly [number, number] => [
        cellIndex(u, layout.uMin, du, layout.width),
        cellIndex(v, layout.vMin, dv, layout.height)
    ];
    let column = cellIndex(u0, layout.uMin, du, layout.width);
    let row = cellIndex(v0, layout.vMin, dv, layout.height);
    const stepColumn = duTotal > 0 ? 1 : duTotal < 0 ? -1 : 0;
    const stepRow = dvTotal > 0 ? 1 : dvTotal < 0 ? -1 : 0;
    const tDeltaColumn = stepColumn !== 0 ? Math.abs(du / duTotal) : Number.POSITIVE_INFINITY;
    const tDeltaRow = stepRow !== 0 ? Math.abs(dv / dvTotal) : Number.POSITIVE_INFINITY;
    let tMaxColumn =
        stepColumn > 0
            ? (layout.uMin + (column + 1) * du - u0) / duTotal
            : stepColumn < 0
              ? (layout.uMin + column * du - u0) / duTotal
              : Number.POSITIVE_INFINITY;
    let tMaxRow =
        stepRow > 0
            ? (layout.vMin + (row + 1) * dv - v0) / dvTotal
            : stepRow < 0
              ? (layout.vMin + row * dv - v0) / dvTotal
              : Number.POSITIVE_INFINITY;

    for (let iteration = 0; iteration <= layout.width + layout.height + 2; iteration++) {
        if (column < 0 || column >= layout.width || row < 0 || row >= layout.height) {
            break;
        }
        markCell(column, row);
        if (tMaxColumn < tMaxRow) {
            const t = tMaxColumn;
            column += stepColumn;
            tMaxColumn += tDeltaColumn;
            if (t > 1) {
                break;
            }
        } else if (tMaxRow < tMaxColumn) {
            const t = tMaxRow;
            row += stepRow;
            tMaxRow += tDeltaRow;
            if (t > 1) {
                break;
            }
        } else {
            if (!Number.isFinite(tMaxColumn)) {
                break;
            }
            const t = tMaxColumn;
            column += stepColumn;
            row += stepRow;
            tMaxColumn += tDeltaColumn;
            tMaxRow += tDeltaRow;
            if (t > 1) {
                break;
            }
        }
    }
    // Endpoint cells: a segment ending exactly on a grid corner only touches
    // its floor cell at that corner point, which the walk may exit past
    // when traversing from the other end — claim it explicitly.
    const [startColumn, startRow] = cellAt(u0, v0);
    markCell(startColumn, startRow);
    const [endColumn, endRow] = cellAt(u1, v1);
    markCell(endColumn, endRow);
    return marked;
}

interface PlanePoint {
    readonly u: number;
    readonly v: number;
    readonly w: number;
}

function extractPolydataSlice(
    data: NativeVtkModel,
    array: NativeVtkDataArray,
    component: number,
    request: SliceRequest,
    bounds: SliceBounds,
    resolution: number
): SliceGrid | undefined {
    const triangles = data.triangles;
    if (!triangles || triangles.length < 3) {
        return undefined;
    }
    const layout = gridLayout(request, bounds, resolution);
    if (!layout) {
        return undefined;
    }
    const cellTriangles = array.association === 'cell' ? data.triangleCells : undefined;
    if (array.association === 'cell' && (!cellTriangles || cellTriangles.length < Math.floor(triangles.length / 3))) {
        return undefined;
    }
    const positions = data.positions;
    const pointCount = Math.floor(positions.length / 3);
    const values = new Float32Array(layout.width * layout.height).fill(Number.NaN);
    let anyMarked = false;

    const triangleCount = Math.floor(triangles.length / 3);
    for (let triangle = 0; triangle < triangleCount; triangle++) {
        const ids: readonly [number, number, number] = [triangles[triangle * 3], triangles[triangle * 3 + 1], triangles[triangle * 3 + 2]];
        if (!ids.every((id) => Number.isInteger(id) && id >= 0 && id < pointCount)) {
            continue;
        }
        const coords = ids.map((id) => [positions[id * 3], positions[id * 3 + 1], positions[id * 3 + 2]] as const);
        if (!coords.every((coord) => coord.every(Number.isFinite))) {
            continue;
        }
        const distances = coords.map((coord) => coord[layout.axisIndex] - request.position);

        let cellValue = Number.NaN;
        if (array.association === 'cell') {
            cellValue = scalarAt(array, cellTriangles?.[triangle] ?? -1, component);
            if (!Number.isFinite(cellValue)) {
                continue;
            }
        }
        const vertexValue = (vertex: number): number =>
            array.association === 'cell' ? cellValue : scalarAt(array, ids[vertex], component);

        // Collect the plane intersection points on the triangle boundary,
        // deduplicated by vertex identity so shared edges emit one point.
        const points = new Map<string, PlanePoint>();
        const addVertex = (vertex: number): void => {
            const key = `v${ids[vertex]}`;
            if (!points.has(key)) {
                points.set(key, {
                    u: coords[vertex][layout.uAxis],
                    v: coords[vertex][layout.vAxis],
                    w: vertexValue(vertex)
                });
            }
        };
        const edges: readonly (readonly [number, number])[] = [
            [0, 1],
            [1, 2],
            [2, 0]
        ];
        edges.forEach(([a, b], edgeIndex) => {
            const da = distances[a];
            const db = distances[b];
            if (da === 0 && db === 0) {
                addVertex(a);
                addVertex(b);
            } else if (da === 0) {
                addVertex(a);
            } else if (db === 0) {
                addVertex(b);
            } else if (da < 0 !== db < 0) {
                const t = da / (da - db);
                points.set(`e${edgeIndex}`, {
                    u: coords[a][layout.uAxis] + (coords[b][layout.uAxis] - coords[a][layout.uAxis]) * t,
                    v: coords[a][layout.vAxis] + (coords[b][layout.vAxis] - coords[a][layout.vAxis]) * t,
                    w: vertexValue(a) + (vertexValue(b) - vertexValue(a)) * t
                });
            }
        });

        const hits = [...points.values()];
        if (hits.length === 0) {
            continue;
        }
        const rasterizePair = (p: PlanePoint, q: PlanePoint): void => {
            anyMarked = rasterizeSegment({ u0: p.u, v0: p.v, u1: q.u, v1: q.v, w0: p.w, w1: q.w }, layout, values) || anyMarked;
        };
        if (hits.length === 1) {
            rasterizePair(hits[0], hits[0]);
        } else if (hits.length === 2) {
            rasterizePair(hits[0], hits[1]);
        } else {
            // Coplanar triangle: rasterize its outline edges.
            for (let index = 0; index < hits.length; index++) {
                rasterizePair(hits[index], hits[(index + 1) % hits.length]);
            }
        }
    }

    if (!anyMarked) {
        return undefined;
    }
    return makeGrid(request, layout, values);
}

/**
 * Extract the slice of `data` at `request`, sampling array `arrayId` at
 * `component` (see module docs). Undefined for unsupported families,
 * missing/mismatched arrays, degenerate bounds, invalid requests, and
 * empty intersections.
 */
export function extractSlice(
    data: NativeVtkModel,
    arrayId: SliceArraySelector,
    component: number | undefined,
    request: SliceRequest
): SliceGrid | undefined {
    if (!data || typeof data !== 'object' || !request || typeof request !== 'object') {
        return undefined;
    }
    if (!isSliceAxis(request.axis) || !Number.isFinite(request.position)) {
        return undefined;
    }
    if (request.interpolation !== 'nearest' && request.interpolation !== 'linear') {
        return undefined;
    }
    const resolution = effectiveResolution(request.resolution);
    const bounds = sliceBounds(data);
    if (resolution === undefined || !bounds) {
        return undefined;
    }
    const array = resolveArray(data, arrayId);
    if (!array || !isUsableArray(array)) {
        return undefined;
    }
    const resolvedComponent = resolveComponent(array.components, component);

    switch (data.family) {
        case 'rectilinear':
        case 'image':
            return extractRectilinearSlice(data, array, resolvedComponent, request, bounds, resolution);
        case 'polydata':
            return extractPolydataSlice(data, array, resolvedComponent, request, bounds, resolution);
        default:
            return undefined;
    }
}
