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
 * Marching-tetrahedra isosurface extraction over a decoded native VTK model
 * (tetrahedral volumes only — rectilinear marching cubes stay deferred).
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
 * the model type. Array resolution mirrors `slice-extraction.ts` (color-by
 * strings, component/magnitude rules) restricted to point arrays: a cell
 * field is constant per tetrahedron, so it can never straddle an isovalue
 * inside one and is rejected here instead of producing empty shells.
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
