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
 * Isosurface extraction over a decoded native VTK model: marching tetrahedra
 * for tetrahedral volumes, and grid-corner extraction for axis-aligned
 * rectilinear/image grids (see the grid section below).
 *
 * For every tetrahedron whose corner values straddle the isovalue, the cut
 * polygon is emitted as one triangle (1 or 3 corners inside) or a quad split
 * into two triangles (2 inside), with edge crossings linearly interpolated
 * in the point field. A terrahedron is read-only input: `positions`,
 * `tetrahedra`, and the resolved point values are never mutated. Callers may
 * pass warped scene positions instead of `model.positions` (warp parity).
 *
 * Normals are flat per-triangle cross products, oriented away from the
 * `>= isovalue` region. Smooth vertex normals would need per-point field
 * gradients accumulated over incident tetrahedra; that plumbing is not built
 * yet, so flat shading is the honest v1 (and matches the non-indexed soup
 * the surface renderer already shades). Triangles with zero area (an
 * isovalue landing exactly on a node, repeated points) are dropped rather
 * than emitted with a zero normal.
 *
 * Skipped without emitting: tetrahedra with out-of-range/non-integer node
 * ids, non-finite corner positions or values (NaN fields included), and
 * degenerate (zero-volume) tetrahedra. Emission stops at the caller's
 * triangle budget ({@link MAX_ISOSURFACE_TRIANGLES} by default, the shared
 * viewer triangle budget) and reports `truncated` instead of silently
 * dropping the rest.
 *
 * Pure functions + types only; no three.js, no DOM, no Theia imports beyond
 * the model type. Tet array resolution mirrors `slice-extraction.ts`
 * (color-by strings, component/magnitude rules) restricted to point arrays:
 * a cell field is constant per tetrahedron, so it can never straddle an
 * isovalue inside one and is rejected there instead of producing empty
 * shells. Grid resolution (below) accepts point fields directly and cell
 * fields through adjacent-cell averaging to the grid corners.
 *
 * Grid extraction choice: cubes are decomposed into six tetrahedra around
 * the body diagonal and marched with the same tet core, instead of shipping
 * the 256-case marching-cubes edge/triangle tables. The decomposition is
 * conforming across neighbours (every cube uses the same diagonal, so face
 * diagonals agree), reuses the budget/NaN/degenerate semantics above, and
 * needs no new table data to audit; the cost is the usual tet-diagonal
 * faceting bias along each cube's main diagonal, hidden by the flat-shaded
 * soup look. Sphere-field tests pin the radius/area tolerances this yields.
 */

import type { NativeVtkDataArray, NativeVtkModel } from '../plugins/openmc/widgets/native-vtk/native-vtk-data';
import { MAX_CAP_TRIANGLES } from './capped-clip';
import { MAGNITUDE_COMPONENT, tupleScalar } from './scalar-mapping';

/** Hard cap on simultaneous isovalue shells (the settings list stays readable). */
export const MAX_ISOVALUES = 8;

/** Total triangle budget across all shells — the shared viewer budget ({@link MAX_CAP_TRIANGLES}). */
export const MAX_ISOSURFACE_TRIANGLES = MAX_CAP_TRIANGLES;

/** One extracted isosurface: flat triangle soup, 9 floats per triangle, flat normals. */
export interface IsosurfaceSoup {
    /** `xyz xyz xyz ...` per triangle (non-indexed). */
    readonly positions: Float32Array;
    /** Unit flat normal per soup vertex (3 identical per triangle). */
    readonly normals: Float32Array;
    readonly triangleCount: number;
    /** True when emission stopped at the triangle budget with surface left over. */
    readonly truncated: boolean;
}

function emptySoup(truncated = false): IsosurfaceSoup {
    return { positions: new Float32Array(0), normals: new Float32Array(0), triangleCount: 0, truncated };
}

/** Normalize a triangle budget request (default {@link MAX_ISOSURFACE_TRIANGLES}); garbage falls back. Pure. */
function normalizeTriangleBudget(value: number | undefined): number {
    if (value === undefined) {
        return MAX_ISOSURFACE_TRIANGLES;
    }
    return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : MAX_ISOSURFACE_TRIANGLES;
}

type Vec3 = readonly [number, number, number];

/** Linearly interpolated crossing point on the edge corner `a` -> corner `b` at `isovalue`. */
function edgePoint(aPos: Vec3, bPos: Vec3, aValue: number, bValue: number, isovalue: number): [number, number, number] {
    const span = bValue - aValue;
    const t = span === 0 ? 0 : Math.min(1, Math.max(0, (isovalue - aValue) / span));
    return [aPos[0] + (bPos[0] - aPos[0]) * t, aPos[1] + (bPos[1] - aPos[1]) * t, aPos[2] + (bPos[2] - aPos[2]) * t];
}

/**
 * Extract the `isovalue` surface over `tetrahedra` (4 node ids each) with
 * per-point `values`, as a flat-shaded triangle soup. `maxTriangles` caps
 * the emission for this call (the caller shares one budget across shells);
 * hitting it stops the scan and sets `truncated`. Pure; inputs are read-only.
 */
export function extractTetIsosurface(input: {
    readonly positions: ArrayLike<number>;
    readonly tetrahedra: ArrayLike<number>;
    readonly values: ArrayLike<number>;
    readonly isovalue: number;
    readonly maxTriangles?: number;
}): IsosurfaceSoup {
    const { positions, tetrahedra, values, isovalue } = input;
    if (!positions || !tetrahedra || !values || !Number.isFinite(isovalue)) {
        return emptySoup();
    }
    const budget = normalizeTriangleBudget(input.maxTriangles);
    const pointCount = Math.floor(positions.length / 3);
    const tetCount = Math.floor(tetrahedra.length / 4);
    if (pointCount < 4 || tetCount === 0) {
        return emptySoup();
    }

    const outPositions: number[] = [];
    const outNormals: number[] = [];
    let triangleCount = 0;
    let truncated = false;

    // Emit one oriented triangle; returns false when the budget is exhausted
    // (the caller stops scanning). Zero-area triangles are skipped silently.
    const emit = (p: Vec3, qIn: Vec3, rIn: Vec3, outward: Vec3): boolean => {
        if (triangleCount >= budget) {
            truncated = true;
            return false;
        }
        let q = qIn;
        let r = rIn;
        let ux = q[0] - p[0];
        let uy = q[1] - p[1];
        let uz = q[2] - p[2];
        let vx = r[0] - p[0];
        let vy = r[1] - p[1];
        let vz = r[2] - p[2];
        let cx = uy * vz - uz * vy;
        let cy = uz * vx - ux * vz;
        let cz = ux * vy - uy * vx;
        let length = Math.hypot(cx, cy, cz);
        if (!(length > 0) || !Number.isFinite(length)) {
            return true;
        }
        if (cx * outward[0] + cy * outward[1] + cz * outward[2] < 0) {
            const swap = q;
            q = r;
            r = swap;
            ux = q[0] - p[0];
            uy = q[1] - p[1];
            uz = q[2] - p[2];
            vx = r[0] - p[0];
            vy = r[1] - p[1];
            vz = r[2] - p[2];
            cx = uy * vz - uz * vy;
            cy = uz * vx - ux * vz;
            cz = ux * vy - uy * vx;
            length = Math.hypot(cx, cy, cz);
            if (!(length > 0) || !Number.isFinite(length)) {
                return true;
            }
        }
        const nx = cx / length;
        const ny = cy / length;
        const nz = cz / length;
        outPositions.push(p[0], p[1], p[2], q[0], q[1], q[2], r[0], r[1], r[2]);
        outNormals.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
        triangleCount++;
        return true;
    };

    const centroidOf = (points: readonly Vec3[]): Vec3 => {
        let x = 0;
        let y = 0;
        let z = 0;
        for (const point of points) {
            x += point[0];
            y += point[1];
            z += point[2];
        }
        const scale = 1 / points.length;
        return [x * scale, y * scale, z * scale];
    };

    for (let tet = 0; tet < tetCount && !truncated; tet++) {
        const ids: [number, number, number, number] = [
            tetrahedra[tet * 4],
            tetrahedra[tet * 4 + 1],
            tetrahedra[tet * 4 + 2],
            tetrahedra[tet * 4 + 3]
        ];
        if (!ids.every((id) => Number.isInteger(id) && id >= 0 && id < pointCount)) {
            continue;
        }
        const corners: [Vec3, Vec3, Vec3, Vec3] = [
            [positions[ids[0] * 3], positions[ids[0] * 3 + 1], positions[ids[0] * 3 + 2]],
            [positions[ids[1] * 3], positions[ids[1] * 3 + 1], positions[ids[1] * 3 + 2]],
            [positions[ids[2] * 3], positions[ids[2] * 3 + 1], positions[ids[2] * 3 + 2]],
            [positions[ids[3] * 3], positions[ids[3] * 3 + 1], positions[ids[3] * 3 + 2]]
        ];
        const cornerValues: [number, number, number, number] = [values[ids[0]], values[ids[1]], values[ids[2]], values[ids[3]]];
        if (!corners.every((corner) => corner.every(Number.isFinite)) || !cornerValues.every(Number.isFinite)) {
            continue;
        }
        // Degenerate (zero-volume) tetrahedra carry no cut surface.
        const e1: Vec3 = [corners[1][0] - corners[0][0], corners[1][1] - corners[0][1], corners[1][2] - corners[0][2]];
        const e2: Vec3 = [corners[2][0] - corners[0][0], corners[2][1] - corners[0][1], corners[2][2] - corners[0][2]];
        const e3: Vec3 = [corners[3][0] - corners[0][0], corners[3][1] - corners[0][1], corners[3][2] - corners[0][2]];
        const determinant =
            e1[0] * (e2[1] * e3[2] - e2[2] * e3[1]) - e1[1] * (e2[0] * e3[2] - e2[2] * e3[0]) + e1[2] * (e2[0] * e3[1] - e2[1] * e3[0]);
        if (!Number.isFinite(determinant) || determinant === 0) {
            continue;
        }

        const inside: number[] = [];
        const outside: number[] = [];
        for (let cornerIndex = 0; cornerIndex < 4; cornerIndex++) {
            (cornerValues[cornerIndex] >= isovalue ? inside : outside).push(cornerIndex);
        }
        if (inside.length === 0 || inside.length === 4) {
            continue;
        }
        const crossing = (a: number, b: number): [number, number, number] =>
            edgePoint(corners[a], corners[b], cornerValues[a], cornerValues[b], isovalue);

        if (inside.length === 1 || inside.length === 3) {
            // One apex on the minority side; the cut is the triangle on the
            // three edges from that apex to the opposite face.
            const apex = inside.length === 1 ? inside[0] : outside[0];
            const others = inside.length === 1 ? outside : inside;
            const points: [Vec3, Vec3, Vec3] = [crossing(apex, others[0]), crossing(apex, others[1]), crossing(apex, others[2])];
            const center = centroidOf(points);
            const apexPos = corners[apex];
            // Outward = away from the >= isovalue region.
            const outward: Vec3 =
                inside.length === 1
                    ? [center[0] - apexPos[0], center[1] - apexPos[1], center[2] - apexPos[2]]
                    : [apexPos[0] - center[0], apexPos[1] - center[1], apexPos[2] - center[2]];
            emit(points[0], points[1], points[2], outward);
        } else {
            // 2 inside / 2 outside: the cut is a quad. Cycle order around the
            // quad is AC -> AD -> BD -> BC (A, B inside; C, D outside).
            const [a, b] = inside;
            const [c, d] = outside;
            const pAC = crossing(a, c);
            const pAD = crossing(a, d);
            const pBD = crossing(b, d);
            const pBC = crossing(b, c);
            const insideCenter = centroidOf([corners[a], corners[b]]);
            const outsideCenter = centroidOf([corners[c], corners[d]]);
            const outward: Vec3 = [
                outsideCenter[0] - insideCenter[0],
                outsideCenter[1] - insideCenter[1],
                outsideCenter[2] - insideCenter[2]
            ];
            if (emit(pAC, pAD, pBD, outward)) {
                emit(pAC, pBD, pBC, outward);
            }
        }
    }

    return {
        positions: Float32Array.from(outPositions),
        normals: Float32Array.from(outNormals),
        triangleCount,
        truncated
    };
}

// ============================================================================
// Grid (rectilinear / image) extraction: cube -> six-tetrahedra decomposition
// ============================================================================

/** Local cube corners in order 000, 100, 010, 110, 001, 101, 011, 111. */
const GRID_CUBE_CORNERS: readonly (readonly [number, number, number])[] = [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
    [1, 1, 0],
    [0, 0, 1],
    [1, 0, 1],
    [0, 1, 1],
    [1, 1, 1]
];

/**
 * Six tetrahedra around the 000-111 body diagonal (local corner indices).
 * Every cube uses the same diagonal, so the face diagonals agree between
 * neighbours and the decomposition is conforming across the whole grid.
 */
const GRID_CUBE_TETS: readonly (readonly number[])[] = [
    [0, 1, 3, 7],
    [0, 1, 5, 7],
    [0, 2, 3, 7],
    [0, 2, 6, 7],
    [0, 4, 5, 7],
    [0, 4, 6, 7]
];

/** Grid-point count for cell `dims` ([nx, ny, nz] cells -> (nx+1)(ny+1)(nz+1) corners). Pure. */
export function gridCornerCount(dims: readonly [number, number, number]): number {
    return (dims[0] + 1) * (dims[1] + 1) * (dims[2] + 1);
}

function gridPointIndex(dims: readonly [number, number, number], i: number, j: number, k: number): number {
    return i + (dims[0] + 1) * (j + (dims[1] + 1) * k);
}

function gridCellIndex(dims: readonly [number, number, number], i: number, j: number, k: number): number {
    return i + dims[0] * (j + dims[1] * k);
}

function isValidGridDims(dims: readonly number[]): dims is [number, number, number] {
    return dims.length === 3 && dims.every((value) => Number.isInteger(value) && value > 0);
}

/**
 * Corner values for one grid cell cube from its eight corner values
 * (x-fastest grid-point order): the finite range straddling `isovalue`, or
 * undefined when no corner is finite. Pure helper for the cube scan.
 */
function gridCubeFiniteRange(values: ArrayLike<number>, cornerIds: readonly number[]): readonly [number, number] | undefined {
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    for (const id of cornerIds) {
        const value = values[id];
        if (Number.isFinite(value)) {
            min = Math.min(min, value);
            max = Math.max(max, value);
        }
    }
    return Number.isFinite(min) && Number.isFinite(max) ? [min, max] : undefined;
}

/**
 * Extract one isovalue shell over an axis-aligned grid: `dims` is the cell
 * count `[nx, ny, nz]`, `axes` the cell-boundary coordinates (length
 * `dims[axis] + 1` each), and `values` one corner value per grid point in
 * x-fastest order. Each cell cube is decomposed into the six tetrahedra of
 * {@link GRID_CUBE_TETS} and marched with {@link extractTetIsosurface}, so
 * budget, NaN-corner, and degenerate semantics match the tet path: cubes
 * whose finite corners all sit on one side emit nothing, non-finite corners
 * only suppress the tetrahedra touching them, and emission stops at
 * `maxTriangles` with `truncated` set. Grid positions come from `axes`
 * (warp is a polydata scene-position concept and does not apply here).
 * Pure; inputs are read-only.
 */
export function extractGridIsosurface(input: {
    readonly dims: readonly [number, number, number];
    readonly axes: readonly [ArrayLike<number>, ArrayLike<number>, ArrayLike<number>];
    readonly values: ArrayLike<number>;
    readonly isovalue: number;
    readonly maxTriangles?: number;
}): IsosurfaceSoup {
    const { dims, axes, values, isovalue } = input;
    if (!dims || !axes || !values || !isValidGridDims(dims) || !Number.isFinite(isovalue)) {
        return emptySoup();
    }
    if (axes.length !== 3 || axes.some((axis, index) => !axis || axis.length !== dims[index] + 1)) {
        return emptySoup();
    }
    const cornerCount = gridCornerCount(dims);
    if (values.length < cornerCount) {
        return emptySoup();
    }
    const budget = normalizeTriangleBudget(input.maxTriangles);

    // Grid-point positions from the boundary axes (x-fastest order).
    const positions = new Float32Array(cornerCount * 3);
    for (let k = 0; k <= dims[2]; k++) {
        for (let j = 0; j <= dims[1]; j++) {
            for (let i = 0; i <= dims[0]; i++) {
                const at = gridPointIndex(dims, i, j, k) * 3;
                positions[at] = axes[0][i];
                positions[at + 1] = axes[1][j];
                positions[at + 2] = axes[2][k];
            }
        }
    }

    const outPositions: number[] = [];
    const outNormals: number[] = [];
    let triangleCount = 0;
    let truncated = false;
    const tetrahedra = new Uint32Array(GRID_CUBE_TETS.length * 4);

    for (let k = 0; k < dims[2] && !truncated; k++) {
        for (let j = 0; j < dims[1] && !truncated; j++) {
            for (let i = 0; i < dims[0]; i++) {
                const cornerIds = GRID_CUBE_CORNERS.map(([di, dj, dk]) => gridPointIndex(dims, i + di, j + dj, k + dk));
                const range = gridCubeFiniteRange(values, cornerIds);
                if (!range || range[0] >= isovalue || range[1] < isovalue) {
                    continue;
                }
                if (triangleCount >= budget) {
                    truncated = true;
                    break;
                }
                for (let tet = 0; tet < GRID_CUBE_TETS.length; tet++) {
                    for (let corner = 0; corner < 4; corner++) {
                        tetrahedra[tet * 4 + corner] = cornerIds[GRID_CUBE_TETS[tet][corner]];
                    }
                }
                const soup = extractTetIsosurface({
                    positions,
                    tetrahedra,
                    values,
                    isovalue,
                    maxTriangles: budget - triangleCount
                });
                for (const value of soup.positions) {
                    outPositions.push(value);
                }
                for (const value of soup.normals) {
                    outNormals.push(value);
                }
                triangleCount += soup.triangleCount;
                if (soup.truncated) {
                    truncated = true;
                    break;
                }
            }
        }
    }

    return {
        positions: Float32Array.from(outPositions),
        normals: Float32Array.from(outNormals),
        triangleCount,
        truncated
    };
}

/** Finite `[min, max]` over a value series; `[0, 0]` when nothing is finite. Pure. */
export function finiteValueRange(values: ArrayLike<number>): [number, number] {
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    for (let index = 0; index < values.length; index++) {
        const value = values[index];
        if (Number.isFinite(value)) {
            min = Math.min(min, value);
            max = Math.max(max, value);
        }
    }
    return Number.isFinite(min) && Number.isFinite(max) ? [min, max] : [0, 0];
}

/**
 * Materialize per-corner grid values from a resolved array (component
 * already resolved): a point array contributes its tuples directly (one per
 * grid point); a cell array is smoothed to the corners by averaging the
 * adjacent cells touching each corner (up to eight, fewer on the boundary;
 * non-finite cells are skipped, and a corner with no finite neighbour stays
 * NaN so its cubes are suppressed like NaN tet corners). Returns undefined
 * when the tuple count does not match the grid for the array's association.
 * Pure; inputs are read-only.
 */
export function gridIsosurfaceCornerValues(
    array: NativeVtkDataArray,
    component: number,
    dims: readonly [number, number, number]
): Float64Array | undefined {
    if (!array || !isValidGridDims(dims) || !Number.isInteger(array.components) || array.components < 1 || !array.values) {
        return undefined;
    }
    const tupleCount = Math.floor(array.values.length / array.components);
    const components = array.components;
    if (array.association === 'point') {
        if (tupleCount !== gridCornerCount(dims)) {
            return undefined;
        }
        const values = new Float64Array(tupleCount);
        for (let tuple = 0; tuple < tupleCount; tuple++) {
            values[tuple] = tupleScalar(array.values, components, tuple, component);
        }
        return values;
    }
    if (array.association === 'cell') {
        const cellCount = dims[0] * dims[1] * dims[2];
        if (tupleCount !== cellCount) {
            return undefined;
        }
        const cellValues = new Float64Array(cellCount);
        for (let tuple = 0; tuple < cellCount; tuple++) {
            cellValues[tuple] = tupleScalar(array.values, components, tuple, component);
        }
        const values = new Float64Array(gridCornerCount(dims));
        for (let k = 0; k <= dims[2]; k++) {
            for (let j = 0; j <= dims[1]; j++) {
                for (let i = 0; i <= dims[0]; i++) {
                    let sum = 0;
                    let count = 0;
                    for (let dk = -1; dk <= 0; dk++) {
                        const ck = k + dk;
                        if (ck < 0 || ck >= dims[2]) {
                            continue;
                        }
                        for (let dj = -1; dj <= 0; dj++) {
                            const cj = j + dj;
                            if (cj < 0 || cj >= dims[1]) {
                                continue;
                            }
                            for (let di = -1; di <= 0; di++) {
                                const ci = i + di;
                                if (ci < 0 || ci >= dims[0]) {
                                    continue;
                                }
                                const value = cellValues[gridCellIndex(dims, ci, cj, ck)];
                                if (Number.isFinite(value)) {
                                    sum += value;
                                    count++;
                                }
                            }
                        }
                    }
                    values[gridPointIndex(dims, i, j, k)] = count > 0 ? sum / count : Number.NaN;
                }
            }
        }
        return values;
    }
    return undefined;
}

// ============================================================================
// Isovalue list model (settings seeding / add-remove normalization)
// ============================================================================

/**
 * Normalize an isovalue list: non-finite entries dropped, sorted ascending,
 * duplicates collapsed, capped at {@link MAX_ISOVALUES} by even downsampling
 * that keeps both endpoints. Always returns a fresh array. Pure.
 */
export function normalizeIsovalues(values: readonly number[]): number[] {
    const cleaned: number[] = [];
    for (const value of values) {
        if (Number.isFinite(value)) {
            cleaned.push(value === 0 ? 0 : value);
        }
    }
    cleaned.sort((a, b) => a - b);
    const deduped: number[] = [];
    for (const value of cleaned) {
        if (deduped.length === 0 || deduped[deduped.length - 1] !== value) {
            deduped.push(value);
        }
    }
    if (deduped.length <= MAX_ISOVALUES) {
        return deduped;
    }
    const capped: number[] = [];
    for (let i = 0; i < MAX_ISOVALUES; i++) {
        const index = Math.round((i * (deduped.length - 1)) / (MAX_ISOVALUES - 1));
        const value = deduped[index];
        if (capped.length === 0 || capped[capped.length - 1] !== value) {
            capped.push(value);
        }
    }
    return capped;
}

/**
 * Seed values for a first enable: the interior quartiles of `range`
 * (25% / 50% / 75%). A degenerate range seeds its single value; a
 * non-finite range seeds nothing. Pure.
 */
export function seedIsovalueQuartiles(range: readonly [number, number]): number[] {
    if (!Number.isFinite(range[0]) || !Number.isFinite(range[1])) {
        return [];
    }
    const lo = Math.min(range[0], range[1]);
    const hi = Math.max(range[0], range[1]);
    if (lo === hi) {
        return [lo];
    }
    const span = hi - lo;
    return [lo + span * 0.25, lo + span * 0.5, lo + span * 0.75];
}

/**
 * A sensible next value for the settings "Add" action: the first unused
 * dyadic fraction of `range` (1/2, then 1/4 / 3/4, then eighths, ...).
 * Undefined at the {@link MAX_ISOVALUES} cap or without a usable range.
 * Pure.
 */
export function suggestIsovalue(values: readonly number[], range: readonly [number, number]): number | undefined {
    if (!Number.isFinite(range[0]) || !Number.isFinite(range[1])) {
        return undefined;
    }
    const existing = normalizeIsovalues(values);
    if (existing.length >= MAX_ISOVALUES) {
        return undefined;
    }
    const lo = Math.min(range[0], range[1]);
    const hi = Math.max(range[0], range[1]);
    if (lo === hi) {
        return existing.includes(lo) ? undefined : lo;
    }
    const span = hi - lo;
    for (const denominator of [2, 4, 8, 16, 32]) {
        for (let numerator = 1; numerator < denominator; numerator += 2) {
            const candidate = lo + (span * numerator) / denominator;
            if (!existing.includes(candidate)) {
                return candidate;
            }
        }
    }
    return undefined;
}

// ============================================================================
// Model field resolution (slice-extraction patterns, point arrays only)
// ============================================================================

/** How {@link resolveTetIsosurfaceArray} identifies the point field (mirrors the slice selector). */
export type IsosurfaceArraySelector = string | { readonly association: 'point' | 'cell'; readonly name: string } | NativeVtkDataArray;

/** A resolved point field: the array plus its component resolution (magnitude is -1). */
export interface ResolvedTetIsosurfaceArray {
    readonly array: NativeVtkDataArray;
    readonly component: number;
}

const COLOR_BY_RE = /^(Point|Cell):\s*(.+)$/;

function isUsablePointArray(array: NativeVtkDataArray, pointCount: number): boolean {
    return (
        typeof array.name === 'string' &&
        array.association === 'point' &&
        Number.isInteger(array.components) &&
        array.components >= 1 &&
        !!array.values &&
        Math.floor(array.values.length / array.components) === pointCount
    );
}

/** Component resolution mirroring `slice-extraction.ts`: scalar ignores it, negatives keep the magnitude sentinel. */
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

/**
 * Resolve the point field a tet isosurface should be extracted from: a
 * color-by string (`Point: <name>`; `Cell:` never resolves), a bare point
 * array name, an `{ association: 'point', name }` id, or the array object
 * itself. The array must carry exactly one tuple per point. Undefined when
 * the model has no points or no matching usable point array. Read-only.
 */
export function resolveTetIsosurfaceArray(
    data: NativeVtkModel,
    selector: IsosurfaceArraySelector,
    component?: number
): ResolvedTetIsosurfaceArray | undefined {
    if (!data || typeof data !== 'object' || !data.positions) {
        return undefined;
    }
    const pointCount = Math.floor(data.positions.length / 3);
    if (pointCount === 0) {
        return undefined;
    }
    let array: NativeVtkDataArray | undefined;
    if (typeof selector === 'string') {
        const trimmed = selector.trim();
        if (!trimmed) {
            return undefined;
        }
        const match = COLOR_BY_RE.exec(trimmed);
        if (match) {
            if (match[1] !== 'Point') {
                return undefined;
            }
            const name = match[2].trim();
            array = data.pointArrays?.find((entry) => entry && entry.name === name);
        } else {
            array = data.pointArrays?.find((entry) => entry && entry.name === trimmed);
        }
    } else if (selector && typeof selector === 'object') {
        if ('values' in selector) {
            array = selector as NativeVtkDataArray;
        } else if (selector.association === 'point' && typeof selector.name === 'string') {
            array = data.pointArrays?.find((entry) => entry && entry.name === selector.name);
        }
    }
    if (!array || !isUsablePointArray(array, pointCount)) {
        return undefined;
    }
    return { array, component: resolveComponent(array.components, component) };
}

/** Materialize per-point field values from a resolved array (component already resolved). Pure. */
export function tetIsosurfaceValues(array: NativeVtkDataArray, component: number, pointCount: number): Float64Array {
    const values = new Float64Array(Math.max(0, pointCount));
    const components = Math.max(1, array.components);
    for (let tuple = 0; tuple < values.length; tuple++) {
        values[tuple] = tupleScalar(array.values, components, tuple, component);
    }
    return values;
}

/**
 * Extract one isovalue shell directly from a decoded model: resolves the
 * point field, then marches `data.tetrahedra`. `options.positions`
 * overrides the sampling positions (warped scene positions, warp parity);
 * `options.maxTriangles` shares the caller's budget across shells. An
 * unresolved field or missing tetrahedra yields an empty soup. Read-only.
 */
export function extractModelTetIsosurface(
    data: NativeVtkModel,
    selector: IsosurfaceArraySelector,
    component: number | undefined,
    isovalue: number,
    options: { readonly positions?: ArrayLike<number>; readonly maxTriangles?: number } = {}
): IsosurfaceSoup {
    if (!data || typeof data !== 'object' || !data.tetrahedra || data.tetrahedra.length < 4) {
        return emptySoup();
    }
    const resolved = resolveTetIsosurfaceArray(data, selector, component);
    if (!resolved) {
        return emptySoup();
    }
    const positions = options.positions ?? data.positions;
    const values = tetIsosurfaceValues(resolved.array, resolved.component, Math.floor(positions.length / 3));
    return extractTetIsosurface({
        positions,
        tetrahedra: data.tetrahedra,
        values,
        isovalue,
        maxTriangles: options.maxTriangles
    });
}

// ============================================================================
// Grid model field resolution (point arrays direct, cell arrays averaged)
// ============================================================================

/** A resolved grid field: the array plus its component resolution (magnitude is -1). */
export interface ResolvedGridIsosurfaceArray {
    readonly array: NativeVtkDataArray;
    readonly component: number;
}

function isUsableGridArray(array: NativeVtkDataArray, dims: readonly [number, number, number]): boolean {
    if (typeof array.name !== 'string' || !Number.isInteger(array.components) || array.components < 1 || !array.values) {
        return false;
    }
    const tupleCount = Math.floor(array.values.length / array.components);
    return array.association === 'point'
        ? tupleCount === gridCornerCount(dims)
        : array.association === 'cell'
          ? tupleCount === dims[0] * dims[1] * dims[2]
          : false;
}

/**
 * Resolve the field a grid isosurface should be extracted from: a color-by
 * string (`Point: <name>` / `Cell: <name>`; a bare name prefers the point
 * array, then the cell array), an `{ association, name }` id, or the array
 * object itself. The model must be an axis-aligned grid (`gridDimensions`
 * plus boundary `gridAxes` of matching lengths); the array must carry one
 * tuple per grid point (point) or per cell (cell). Undefined otherwise.
 * Read-only.
 */
export function resolveGridIsosurfaceArray(
    data: NativeVtkModel,
    selector: IsosurfaceArraySelector,
    component?: number
): ResolvedGridIsosurfaceArray | undefined {
    if (!data || typeof data !== 'object' || !data.gridDimensions || !data.gridAxes) {
        return undefined;
    }
    const dims = data.gridDimensions;
    if (
        !isValidGridDims(dims) ||
        data.gridAxes.length !== 3 ||
        data.gridAxes.some((axis, index) => !axis || axis.length !== dims[index] + 1)
    ) {
        return undefined;
    }
    let array: NativeVtkDataArray | undefined;
    if (typeof selector === 'string') {
        const trimmed = selector.trim();
        if (!trimmed) {
            return undefined;
        }
        const match = COLOR_BY_RE.exec(trimmed);
        if (match) {
            const name = match[2].trim();
            array =
                match[1] === 'Point'
                    ? data.pointArrays?.find((entry) => entry && entry.name === name)
                    : data.cellArrays?.find((entry) => entry && entry.name === name);
        } else {
            array =
                data.pointArrays?.find((entry) => entry && entry.name === trimmed) ??
                data.cellArrays?.find((entry) => entry && entry.name === trimmed);
        }
    } else if (selector && typeof selector === 'object') {
        if ('values' in selector) {
            array = selector as NativeVtkDataArray;
        } else if (typeof selector.name === 'string') {
            array =
                selector.association === 'point'
                    ? data.pointArrays?.find((entry) => entry && entry.name === selector.name)
                    : selector.association === 'cell'
                      ? data.cellArrays?.find((entry) => entry && entry.name === selector.name)
                      : undefined;
        }
    }
    if (!array || !isUsableGridArray(array, dims)) {
        return undefined;
    }
    return { array, component: resolveComponent(array.components, component) };
}

/**
 * Extract one isovalue shell directly from a decoded grid model: resolves
 * the point/cell field, materializes corner values (cell fields averaged to
 * the corners), then marches the grid cubes. An unresolved field or a
 * non-grid model yields an empty soup. Read-only.
 */
export function extractModelGridIsosurface(
    data: NativeVtkModel,
    selector: IsosurfaceArraySelector,
    component: number | undefined,
    isovalue: number,
    options: { readonly maxTriangles?: number } = {}
): IsosurfaceSoup {
    if (!data || typeof data !== 'object' || !data.gridDimensions || !data.gridAxes) {
        return emptySoup();
    }
    const resolved = resolveGridIsosurfaceArray(data, selector, component);
    if (!resolved) {
        return emptySoup();
    }
    const values = gridIsosurfaceCornerValues(resolved.array, resolved.component, data.gridDimensions);
    if (!values) {
        return emptySoup();
    }
    return extractGridIsosurface({
        dims: data.gridDimensions,
        axes: data.gridAxes,
        values,
        isovalue,
        maxTriangles: options.maxTriangles
    });
}
