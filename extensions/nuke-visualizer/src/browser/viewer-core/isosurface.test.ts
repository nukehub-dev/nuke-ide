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
import type { NativeVtkModel } from '../plugins/openmc/widgets/native-vtk/native-vtk-data';
import {
    extractGridIsosurface,
    extractModelGridIsosurface,
    extractModelTetIsosurface,
    extractTetIsosurface,
    finiteValueRange,
    gridIsosurfaceCornerValues,
    MAX_ISOSURFACE_TRIANGLES,
    MAX_ISOVALUES,
    normalizeIsovalues,
    resolveGridIsosurfaceArray,
    resolveTetIsosurfaceArray,
    seedIsovalueQuartiles,
    suggestIsovalue,
    tetIsosurfaceValues,
    type IsosurfaceSoup
} from './isosurface';

type Vec3 = [number, number, number];

const UNIT_TET_POSITIONS = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
const UNIT_TET = new Uint32Array([0, 1, 2, 3]);
/** f(x,y,z) = x + 10y + 100z on the unit tet corners: [0, 1, 10, 100]. */
const UNIT_VALUES = [0, 1, 10, 100];
const GRADIENT: Vec3 = [1, 10, 100];
const fieldAt = (p: Vec3): number => p[0] + 10 * p[1] + 100 * p[2];

function soupTriangles(soup: IsosurfaceSoup): Vec3[][] {
    const triangles: Vec3[][] = [];
    for (let t = 0; t < soup.triangleCount; t++) {
        const triangle: Vec3[] = [];
        for (let corner = 0; corner < 3; corner++) {
            const at = (t * 3 + corner) * 3;
            triangle.push([soup.positions[at], soup.positions[at + 1], soup.positions[at + 2]]);
        }
        triangles.push(triangle);
    }
    return triangles;
}

function triangleCrossArea(p: Vec3, q: Vec3, r: Vec3): { area: number; cross: Vec3 } {
    const u: Vec3 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
    const v: Vec3 = [r[0] - p[0], r[1] - p[1], r[2] - p[2]];
    const cross: Vec3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    return { area: Math.hypot(cross[0], cross[1], cross[2]) / 2, cross };
}

function soupAreaAndCentroid(soup: IsosurfaceSoup): { area: number; centroid: Vec3 } {
    let area = 0;
    const weighted: Vec3 = [0, 0, 0];
    for (const triangle of soupTriangles(soup)) {
        const { area: triangleArea } = triangleCrossArea(triangle[0], triangle[1], triangle[2]);
        area += triangleArea;
        for (let axis = 0; axis < 3; axis++) {
            weighted[axis] += (triangleArea * (triangle[0][axis] + triangle[1][axis] + triangle[2][axis])) / 3;
        }
    }
    return { area, centroid: area > 0 ? ([weighted[0] / area, weighted[1] / area, weighted[2] / area] as Vec3) : [0, 0, 0] };
}

function expectVecClose(actual: Vec3, expected: Vec3, digits = 5): void {
    for (let axis = 0; axis < 3; axis++) {
        expect(actual[axis]).toBeCloseTo(expected[axis], digits);
    }
}

function expectPointSetClose(actual: Vec3[], expected: Vec3[]): void {
    const sortPoints = (points: Vec3[]): Vec3[] => [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
    const sortedActual = sortPoints(actual);
    const sortedExpected = sortPoints(expected);
    expect(sortedActual.length).toBe(sortedExpected.length);
    sortedExpected.forEach((point, index) => expectVecClose(sortedActual[index], point));
}

function normalAt(soup: IsosurfaceSoup, vertex: number): Vec3 {
    return [soup.normals[vertex * 3], soup.normals[vertex * 3 + 1], soup.normals[vertex * 3 + 2]];
}

function dot(a: Vec3, b: Vec3): number {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/** Subdivided unit cube (n cells per axis) split into 6 tets per cell around the body diagonal. */
function linearCube(n: number): { positions: Float32Array; tetrahedra: Uint32Array; values: Float64Array } {
    const stride = n + 1;
    const positions = new Float32Array(stride * stride * stride * 3);
    const values = new Float64Array(stride * stride * stride);
    const idOf = (i: number, j: number, k: number): number => i + stride * (j + stride * k);
    for (let k = 0; k < stride; k++) {
        for (let j = 0; j < stride; j++) {
            for (let i = 0; i < stride; i++) {
                const id = idOf(i, j, k);
                const point: Vec3 = [i / n, j / n, k / n];
                positions[id * 3] = point[0];
                positions[id * 3 + 1] = point[1];
                positions[id * 3 + 2] = point[2];
                values[id] = fieldAt(point);
            }
        }
    }
    // Local corner offsets in order 000, 100, 010, 110, 001, 101, 011, 111.
    const corners: readonly (readonly [number, number, number])[] = [
        [0, 0, 0],
        [1, 0, 0],
        [0, 1, 0],
        [1, 1, 0],
        [0, 0, 1],
        [1, 0, 1],
        [0, 1, 1],
        [1, 1, 1]
    ];
    const cellTets: readonly (readonly number[])[] = [
        [0, 1, 3, 7],
        [0, 1, 5, 7],
        [0, 2, 3, 7],
        [0, 2, 6, 7],
        [0, 4, 5, 7],
        [0, 4, 6, 7]
    ];
    const tetrahedra: number[] = [];
    for (let k = 0; k < n; k++) {
        for (let j = 0; j < n; j++) {
            for (let i = 0; i < n; i++) {
                for (const tet of cellTets) {
                    for (const cornerIndex of tet) {
                        const [dx, dy, dz] = corners[cornerIndex];
                        tetrahedra.push(idOf(i + dx, j + dy, k + dz));
                    }
                }
            }
        }
    }
    return { positions, tetrahedra: new Uint32Array(tetrahedra), values };
}

/** Analytic area/centroid of the plane `fieldAt(p) = iso` clipped to the unit cube. */
function analyticCubeCut(iso: number): { area: number; centroid: Vec3 } {
    const cubeCorners: Vec3[] = [
        [0, 0, 0],
        [1, 0, 0],
        [0, 1, 0],
        [1, 1, 0],
        [0, 0, 1],
        [1, 0, 1],
        [0, 1, 1],
        [1, 1, 1]
    ];
    const edges: (readonly [number, number])[] = [
        [0, 1],
        [0, 2],
        [0, 4],
        [1, 3],
        [1, 5],
        [2, 3],
        [2, 6],
        [3, 7],
        [4, 5],
        [4, 6],
        [5, 7],
        [6, 7]
    ];
    const points: Vec3[] = [];
    for (const [a, b] of edges) {
        const fa = fieldAt(cubeCorners[a]) - iso;
        const fb = fieldAt(cubeCorners[b]) - iso;
        if (fa === 0) {
            points.push(cubeCorners[a]);
        } else if (fa * fb < 0) {
            const t = fa / (fa - fb);
            points.push([
                cubeCorners[a][0] + (cubeCorners[b][0] - cubeCorners[a][0]) * t,
                cubeCorners[a][1] + (cubeCorners[b][1] - cubeCorners[a][1]) * t,
                cubeCorners[a][2] + (cubeCorners[b][2] - cubeCorners[a][2]) * t
            ]);
        }
    }
    const center: Vec3 = [0, 0, 0];
    for (const point of points) {
        for (let axis = 0; axis < 3; axis++) {
            center[axis] += point[axis] / points.length;
        }
    }
    const gradientLength = Math.hypot(GRADIENT[0], GRADIENT[1], GRADIENT[2]);
    const n: Vec3 = [GRADIENT[0] / gradientLength, GRADIENT[1] / gradientLength, GRADIENT[2] / gradientLength];
    const helper: Vec3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const uRaw: Vec3 = [n[1] * helper[2] - n[2] * helper[1], n[2] * helper[0] - n[0] * helper[2], n[0] * helper[1] - n[1] * helper[0]];
    const uLength = Math.hypot(uRaw[0], uRaw[1], uRaw[2]);
    const u: Vec3 = [uRaw[0] / uLength, uRaw[1] / uLength, uRaw[2] / uLength];
    const v: Vec3 = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
    const sorted = [...points].sort((p, q) => {
        const angleP = Math.atan2(
            dot([p[0] - center[0], p[1] - center[1], p[2] - center[2]], v),
            dot([p[0] - center[0], p[1] - center[1], p[2] - center[2]], u)
        );
        const angleQ = Math.atan2(
            dot([q[0] - center[0], q[1] - center[1], q[2] - center[2]], v),
            dot([q[0] - center[0], q[1] - center[1], q[2] - center[2]], u)
        );
        return angleP - angleQ;
    });
    let area = 0;
    const weighted: Vec3 = [0, 0, 0];
    for (let i = 1; i + 1 < sorted.length; i++) {
        const { area: fanArea } = triangleCrossArea(sorted[0], sorted[i], sorted[i + 1]);
        area += fanArea;
        for (let axis = 0; axis < 3; axis++) {
            weighted[axis] += (fanArea * (sorted[0][axis] + sorted[i][axis] + sorted[i + 1][axis])) / 3;
        }
    }
    return { area, centroid: [weighted[0] / area, weighted[1] / area, weighted[2] / area] };
}

describe('extractTetIsosurface analytic cases', () => {
    it('cuts one triangle for a 1-inside tetrahedron at the analytic edge points', () => {
        const soup = extractTetIsosurface({
            positions: UNIT_TET_POSITIONS,
            tetrahedra: UNIT_TET,
            values: UNIT_VALUES,
            isovalue: 50
        });
        expect(soup.truncated).toBe(false);
        expect(soup.triangleCount).toBe(1);
        expect(soup.positions.length).toBe(9);
        // Only corner 3 (value 100) is >= 50; crossings on its three edges.
        const expected: Vec3[] = [
            [0, 0, 0.5],
            [50 / 99, 0, 49 / 99],
            [0, 5 / 9, 4 / 9]
        ];
        expectPointSetClose(soupTriangles(soup)[0], expected);
        const { area, centroid } = soupAreaAndCentroid(soup);
        const analytic = triangleCrossArea(expected[0], expected[1], expected[2]);
        expect(area).toBeCloseTo(analytic.area, 6);
        expectVecClose(centroid, [
            (expected[0][0] + expected[1][0] + expected[2][0]) / 3,
            (expected[0][1] + expected[1][1] + expected[2][1]) / 3,
            (expected[0][2] + expected[1][2] + expected[2][2]) / 3
        ]);
        // Flat normals: identical per vertex, unit length, pointing away from
        // the inside apex and opposite the field gradient (outward).
        const apex: Vec3 = [0, 0, 1];
        const normals = [normalAt(soup, 0), normalAt(soup, 1), normalAt(soup, 2)];
        for (const normal of normals) {
            expect(Math.hypot(normal[0], normal[1], normal[2])).toBeCloseTo(1, 6);
            expect(dot(normal, [centroid[0] - apex[0], centroid[1] - apex[1], centroid[2] - apex[2]])).toBeGreaterThan(0);
            expect(dot(normal, GRADIENT)).toBeLessThan(0);
        }
        expectVecClose(normals[1], normals[0], 6);
        expectVecClose(normals[2], normals[0], 6);
    });

    it('cuts one triangle for a 3-inside tetrahedron facing the lone outside apex', () => {
        const soup = extractTetIsosurface({
            positions: UNIT_TET_POSITIONS,
            tetrahedra: UNIT_TET,
            values: UNIT_VALUES,
            isovalue: 0.5
        });
        expect(soup.triangleCount).toBe(1);
        expectPointSetClose(soupTriangles(soup)[0], [
            [0.5, 0, 0],
            [0, 0.05, 0],
            [0, 0, 0.005]
        ]);
        const { centroid } = soupAreaAndCentroid(soup);
        const normal = normalAt(soup, 0);
        // Outward points back toward the outside corner (the origin apex).
        expect(dot(normal, [0 - centroid[0], 0 - centroid[1], 0 - centroid[2]])).toBeGreaterThan(0);
        expect(dot(normal, GRADIENT)).toBeLessThan(0);
    });

    it('cuts a quad (two triangles) for a 2-inside tetrahedron with analytic area', () => {
        const soup = extractTetIsosurface({
            positions: UNIT_TET_POSITIONS,
            tetrahedra: UNIT_TET,
            values: UNIT_VALUES,
            isovalue: 5.5
        });
        expect(soup.triangleCount).toBe(2);
        // Analytic quad corners in cycle order AC -> AD -> BD -> BC.
        const pAC: Vec3 = [0, 0.55, 0];
        const pAD: Vec3 = [0.5, 0.5, 0];
        const pBD: Vec3 = [94.5 / 99, 0, 4.5 / 99];
        const pBC: Vec3 = [0, 0, 0.055];
        const expectedArea = triangleCrossArea(pAC, pAD, pBD).area + triangleCrossArea(pAC, pBD, pBC).area;
        expect(soupAreaAndCentroid(soup).area).toBeCloseTo(expectedArea, 6);
        for (const triangle of soupTriangles(soup)) {
            for (const point of triangle) {
                expect(Math.abs(fieldAt(point) - 5.5)).toBeLessThan(1e-5);
            }
        }
        // Both quad triangles share the outward (against-gradient) normal.
        expect(dot(normalAt(soup, 0), GRADIENT)).toBeLessThan(0);
        expect(dot(normalAt(soup, 3), GRADIENT)).toBeLessThan(0);
        expectVecClose(normalAt(soup, 3), normalAt(soup, 0), 5);
    });

    it('reproduces the clipped-cube plane area and centroid on a subdivided grid', () => {
        const { positions, tetrahedra, values } = linearCube(3);
        const iso = 55.5;
        const soup = extractTetIsosurface({ positions, tetrahedra, values, isovalue: iso });
        expect(soup.truncated).toBe(false);
        expect(soup.triangleCount).toBeGreaterThan(0);
        const analytic = analyticCubeCut(iso);
        const measured = soupAreaAndCentroid(soup);
        expect(measured.area).toBeCloseTo(analytic.area, 4);
        expectVecClose(measured.centroid, analytic.centroid, 4);
        // Every soup vertex lies on the analytic plane (linear field, exact
        // edge interpolation) and every normal is the outward plane normal.
        const gradientLength = Math.hypot(GRADIENT[0], GRADIENT[1], GRADIENT[2]);
        const outward: Vec3 = [-GRADIENT[0] / gradientLength, -GRADIENT[1] / gradientLength, -GRADIENT[2] / gradientLength];
        for (const triangle of soupTriangles(soup)) {
            for (const point of triangle) {
                expect(Math.abs(fieldAt(point) - iso)).toBeLessThan(1e-4);
            }
        }
        for (let vertex = 0; vertex < soup.normals.length / 3; vertex++) {
            expect(dot(normalAt(soup, vertex), outward)).toBeGreaterThan(0.9999);
        }
    });

    it('returns an empty soup outside the field range (all-in and all-out)', () => {
        for (const isovalue of [200, -5]) {
            const soup = extractTetIsosurface({
                positions: UNIT_TET_POSITIONS,
                tetrahedra: UNIT_TET,
                values: UNIT_VALUES,
                isovalue
            });
            expect(soup.triangleCount).toBe(0);
            expect(soup.positions.length).toBe(0);
            expect(soup.normals.length).toBe(0);
            expect(soup.truncated).toBe(false);
        }
    });

    it('skips NaN corners and non-finite positions without poisoning neighbours', () => {
        const positions = new Float32Array([...UNIT_TET_POSITIONS, 2, 0, 0, 3, 0, 0, 2, 1, 0, 2, 0, 1]);
        const tetrahedra = new Uint32Array([0, 1, 2, 3, 4, 5, 6, 7]);
        const soup = extractTetIsosurface({
            positions,
            tetrahedra,
            values: [0, 1, 10, Number.NaN, 0, 1, 10, 100],
            isovalue: 50
        });
        // Only the intact second tetrahedron contributes.
        expect(soup.triangleCount).toBe(1);
        for (const point of soupTriangles(soup)[0]) {
            expect(point[0]).toBeGreaterThanOrEqual(2);
        }

        const nanCorner = extractTetIsosurface({
            positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, Number.NaN, 0, 0, 0, 1]),
            tetrahedra: UNIT_TET,
            values: UNIT_VALUES,
            isovalue: 50
        });
        expect(nanCorner.triangleCount).toBe(0);
    });

    it('skips degenerate tetrahedra and drops zero-area output triangles', () => {
        // Coplanar corners: zero volume, no surface even though values straddle.
        const flat = extractTetIsosurface({
            positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]),
            tetrahedra: UNIT_TET,
            values: UNIT_VALUES,
            isovalue: 50
        });
        expect(flat.triangleCount).toBe(0);

        // Repeated node ids degenerate alongside a valid tetrahedron.
        const mixed = extractTetIsosurface({
            positions: UNIT_TET_POSITIONS,
            tetrahedra: new Uint32Array([0, 0, 0, 0, 0, 1, 2, 3]),
            values: UNIT_VALUES,
            isovalue: 50
        });
        expect(mixed.triangleCount).toBe(1);

        // Isovalue exactly on a node: one quad triangle collapses to zero
        // area and must be dropped, leaving finite unit normals only.
        const onNode = extractTetIsosurface({
            positions: UNIT_TET_POSITIONS,
            tetrahedra: UNIT_TET,
            values: [0, 10, 20, 30],
            isovalue: 20
        });
        expect(onNode.triangleCount).toBe(1);
        for (const triangle of soupTriangles(onNode)) {
            expect(triangleCrossArea(triangle[0], triangle[1], triangle[2]).area).toBeGreaterThan(0);
        }
        for (let vertex = 0; vertex < onNode.normals.length / 3; vertex++) {
            const normal = normalAt(onNode, vertex);
            expect(normal.every(Number.isFinite)).toBe(true);
            expect(Math.hypot(normal[0], normal[1], normal[2])).toBeCloseTo(1, 5);
        }
    });

    it('stops at the triangle budget and reports truncation', () => {
        const { positions, tetrahedra, values } = linearCube(2);
        const full = extractTetIsosurface({ positions, tetrahedra, values, isovalue: 55.5 });
        expect(full.triangleCount).toBeGreaterThan(5);
        expect(full.truncated).toBe(false);

        const capped = extractTetIsosurface({ positions, tetrahedra, values, isovalue: 55.5, maxTriangles: 5 });
        expect(capped.triangleCount).toBe(5);
        expect(capped.truncated).toBe(true);
        expect(capped.positions.length).toBe(5 * 9);

        const zero = extractTetIsosurface({ positions, tetrahedra, values, isovalue: 55.5, maxTriangles: 0 });
        expect(zero.triangleCount).toBe(0);
        expect(zero.truncated).toBe(true);

        expect(MAX_ISOSURFACE_TRIANGLES).toBeGreaterThan(0);
    });

    it('never mutates its inputs', () => {
        const positions = new Float32Array(UNIT_TET_POSITIONS);
        const tetrahedra = new Uint32Array(UNIT_TET);
        const values = [...UNIT_VALUES];
        extractTetIsosurface({ positions, tetrahedra, values, isovalue: 50 });
        expect([...positions]).toEqual([...UNIT_TET_POSITIONS]);
        expect([...tetrahedra]).toEqual([...UNIT_TET]);
        expect(values).toEqual(UNIT_VALUES);
    });
});

describe('isovalue list model', () => {
    it('normalizes unsorted, duplicated, and non-finite values', () => {
        expect(normalizeIsovalues([75, 25, 50, 25, Number.NaN, Number.POSITIVE_INFINITY, -Number.POSITIVE_INFINITY])).toEqual([25, 50, 75]);
        expect(normalizeIsovalues([])).toEqual([]);
        const signedZero = normalizeIsovalues([-0]);
        expect(signedZero).toEqual([0]);
        expect(Object.is(signedZero[0], 0)).toBe(true);
    });

    it('caps at MAX_ISOVALUES keeping both endpoints', () => {
        const many = Array.from({ length: 20 }, (_unused, i) => i);
        const capped = normalizeIsovalues(many);
        expect(capped.length).toBe(MAX_ISOVALUES);
        expect(capped[0]).toBe(0);
        expect(capped[capped.length - 1]).toBe(19);
        for (let i = 1; i < capped.length; i++) {
            expect(capped[i]).toBeGreaterThan(capped[i - 1]);
        }
    });

    it('seeds interior quartiles, degenerate ranges, and rejects non-finite ranges', () => {
        expect(seedIsovalueQuartiles([0, 100])).toEqual([25, 50, 75]);
        expect(seedIsovalueQuartiles([100, 0])).toEqual([25, 50, 75]);
        expect(seedIsovalueQuartiles([-10, 10])).toEqual([-5, 0, 5]);
        expect(seedIsovalueQuartiles([5, 5])).toEqual([5]);
        expect(seedIsovalueQuartiles([Number.NaN, 10])).toEqual([]);
        expect(seedIsovalueQuartiles([0, Number.POSITIVE_INFINITY])).toEqual([]);
    });

    it('suggests the first unused dyadic fraction for Add', () => {
        expect(suggestIsovalue([], [0, 100])).toBe(50);
        expect(suggestIsovalue([50], [0, 100])).toBe(25);
        expect(suggestIsovalue([25, 50, 75], [0, 100])).toBe(12.5);
        expect(suggestIsovalue([], [5, 5])).toBe(5);
        expect(suggestIsovalue([5], [5, 5])).toBeUndefined();
        expect(suggestIsovalue([], [Number.NaN, 1])).toBeUndefined();
        const full = Array.from({ length: MAX_ISOVALUES }, (_unused, i) => i * 10);
        expect(suggestIsovalue(full, [0, 100])).toBeUndefined();
    });
});

function tetModel(): NativeVtkModel {
    return {
        family: 'polydata',
        nPoints: 4,
        positions: new Float32Array(UNIT_TET_POSITIONS),
        tetrahedra: new Uint32Array(UNIT_TET),
        pointArrays: [
            {
                name: 'temp',
                association: 'point',
                components: 1,
                values: new Float64Array(UNIT_VALUES),
                range: [0, 100] as [number, number]
            },
            {
                name: 'vec',
                association: 'point',
                components: 2,
                values: new Float64Array([3, 4, 0, 0, 0, 0, 0, 0]),
                range: [0, 5] as [number, number]
            }
        ],
        cellArrays: [
            {
                name: 'temp',
                association: 'cell',
                components: 1,
                values: new Float64Array([42]),
                range: [42, 42] as [number, number]
            }
        ]
    };
}

describe('model field resolution', () => {
    it('resolves point color-by strings and bare names, never cell selections', () => {
        const model = tetModel();
        expect(resolveTetIsosurfaceArray(model, 'Point: temp')?.array.association).toBe('point');
        expect(resolveTetIsosurfaceArray(model, 'Point: temp')?.array.name).toBe('temp');
        expect(resolveTetIsosurfaceArray(model, 'temp')?.array.association).toBe('point');
        expect(resolveTetIsosurfaceArray(model, 'Cell: temp')).toBeUndefined();
        expect(resolveTetIsosurfaceArray(model, { association: 'cell', name: 'temp' })).toBeUndefined();
        expect(resolveTetIsosurfaceArray(model, { association: 'point', name: 'temp' })?.array.name).toBe('temp');
        expect(resolveTetIsosurfaceArray(model, model.pointArrays[0])?.array.name).toBe('temp');
        expect(resolveTetIsosurfaceArray(model, 'Solid Color')).toBeUndefined();
        expect(resolveTetIsosurfaceArray(model, 'Point: missing')).toBeUndefined();
    });

    it('resolves components with the magnitude sentinel and clamping (slice parity)', () => {
        const model = tetModel();
        expect(resolveTetIsosurfaceArray(model, 'Point: vec', -1)?.component).toBe(-1);
        expect(resolveTetIsosurfaceArray(model, 'Point: vec', 5)?.component).toBe(1);
        expect(resolveTetIsosurfaceArray(model, 'Point: vec')?.component).toBe(0);
        expect(resolveTetIsosurfaceArray(model, 'Point: temp', 3)?.component).toBe(0);
        const vec = model.pointArrays[1];
        expect([...tetIsosurfaceValues(vec, -1, 4)]).toEqual([5, 0, 0, 0]);
        expect([...tetIsosurfaceValues(vec, 1, 4)]).toEqual([4, 0, 0, 0]);
    });

    it('extracts from the model and honors a positions override (warped scene)', () => {
        const model = tetModel();
        const plain = extractModelTetIsosurface(model, 'Point: temp', undefined, 50);
        expect(plain.triangleCount).toBe(1);

        const shifted = new Float32Array(UNIT_TET_POSITIONS);
        for (let i = 2; i < shifted.length; i += 3) {
            shifted[i] += 10;
        }
        const warped = extractModelTetIsosurface(model, 'Point: temp', undefined, 50, { positions: shifted });
        expect(warped.triangleCount).toBe(1);
        for (const point of soupTriangles(warped)[0]) {
            expect(point[2]).toBeGreaterThanOrEqual(10);
        }

        const noTets = extractModelTetIsosurface({ ...model, tetrahedra: undefined }, 'Point: temp', undefined, 50);
        expect(noTets.triangleCount).toBe(0);
        const cellField = extractModelTetIsosurface(model, 'Cell: temp', undefined, 50);
        expect(cellField.triangleCount).toBe(0);
    });
});

function linspace(start: number, end: number, count: number): Float64Array {
    const out = new Float64Array(count);
    for (let i = 0; i < count; i++) {
        out[i] = start + ((end - start) * i) / (count - 1);
    }
    return out;
}

function gridPointIndex(dims: readonly [number, number, number], i: number, j: number, k: number): number {
    return i + (dims[0] + 1) * (j + (dims[1] + 1) * k);
}

/** Sphere field f = x²+y²+z² sampled at the grid points of a centered cube grid. */
function sphereGrid(
    cells: number,
    extent: number
): {
    dims: [number, number, number];
    axes: [Float64Array, Float64Array, Float64Array];
    values: Float64Array;
} {
    const dims: [number, number, number] = [cells, cells, cells];
    const axes: [Float64Array, Float64Array, Float64Array] = [
        linspace(-extent, extent, cells + 1),
        linspace(-extent, extent, cells + 1),
        linspace(-extent, extent, cells + 1)
    ];
    const values = new Float64Array((cells + 1) ** 3);
    for (let k = 0; k <= cells; k++) {
        for (let j = 0; j <= cells; j++) {
            for (let i = 0; i <= cells; i++) {
                values[gridPointIndex(dims, i, j, k)] = axes[0][i] ** 2 + axes[1][j] ** 2 + axes[2][k] ** 2;
            }
        }
    }
    return { dims, axes, values };
}

describe('extractGridIsosurface analytic cases', () => {
    it('extracts a sphere shell at the analytic radius and area', () => {
        const { dims, axes, values } = sphereGrid(24, 1.2);
        const radius = 0.75;
        const soup = extractGridIsosurface({ dims, axes, values, isovalue: radius * radius });
        expect(soup.truncated).toBe(false);
        expect(soup.triangleCount).toBeGreaterThan(100);
        const { area, centroid } = soupAreaAndCentroid(soup);
        const expectedArea = 4 * Math.PI * radius * radius;
        expect(Math.abs(area - expectedArea) / expectedArea).toBeLessThan(0.06);
        expectVecClose(centroid, [0, 0, 0], 1);
        for (const triangle of soupTriangles(soup)) {
            for (const point of triangle) {
                const distance = Math.hypot(point[0], point[1], point[2]);
                expect(Math.abs(distance - radius)).toBeLessThan(0.03);
            }
        }
        for (let vertex = 0; vertex < soup.normals.length / 3; vertex++) {
            const normal = normalAt(soup, vertex);
            expect(Math.hypot(normal[0], normal[1], normal[2])).toBeCloseTo(1, 5);
        }
    });

    it('reproduces the clipped-cube plane area and centroid for a linear field', () => {
        const dims: [number, number, number] = [3, 3, 3];
        const axes: [Float64Array, Float64Array, Float64Array] = [linspace(0, 1, 4), linspace(0, 1, 4), linspace(0, 1, 4)];
        const values = new Float64Array(64);
        for (let k = 0; k <= 3; k++) {
            for (let j = 0; j <= 3; j++) {
                for (let i = 0; i <= 3; i++) {
                    values[gridPointIndex(dims, i, j, k)] = fieldAt([axes[0][i], axes[1][j], axes[2][k]]);
                }
            }
        }
        const soup = extractGridIsosurface({ dims, axes, values, isovalue: 55.5 });
        expect(soup.truncated).toBe(false);
        expect(soup.triangleCount).toBeGreaterThan(0);
        const analytic = analyticCubeCut(55.5);
        const measured = soupAreaAndCentroid(soup);
        expect(measured.area).toBeCloseTo(analytic.area, 4);
        expectVecClose(measured.centroid, analytic.centroid, 4);
    });

    it('returns an empty soup outside the field range and for invalid grids', () => {
        const { dims, axes, values } = sphereGrid(6, 1.2);
        for (const isovalue of [99, -1, Number.NaN]) {
            const soup = extractGridIsosurface({ dims, axes, values, isovalue });
            expect(soup.triangleCount).toBe(0);
            expect(soup.truncated).toBe(false);
        }
        expect(extractGridIsosurface({ dims: [0, 6, 6], axes, values, isovalue: 0.5 }).triangleCount).toBe(0);
        expect(extractGridIsosurface({ dims, axes: [linspace(0, 1, 3), axes[1], axes[2]], values, isovalue: 0.5 }).triangleCount).toBe(0);
        expect(extractGridIsosurface({ dims, axes, values: values.subarray(0, 10), isovalue: 0.5 }).triangleCount).toBe(0);
    });

    it('suppresses NaN-corner cubes without poisoning neighbours', () => {
        const dims: [number, number, number] = [2, 1, 1];
        const axes: [Float64Array, Float64Array, Float64Array] = [
            new Float64Array([0, 1, 2]),
            new Float64Array([0, 1]),
            new Float64Array([0, 1])
        ];
        const values = new Float64Array(12);
        for (let k = 0; k <= 1; k++) {
            for (let j = 0; j <= 1; j++) {
                for (let i = 0; i <= 2; i++) {
                    values[gridPointIndex(dims, i, j, k)] = i === 2 ? Number.NaN : axes[0][i];
                }
            }
        }
        const soup = extractGridIsosurface({ dims, axes, values, isovalue: 0.5 });
        expect(soup.triangleCount).toBeGreaterThan(0);
        for (const triangle of soupTriangles(soup)) {
            for (const point of triangle) {
                expect(point[0]).toBeLessThan(0.75);
            }
        }
        const allNaN = extractGridIsosurface({ dims, axes, values: values.map(() => Number.NaN), isovalue: 0.5 });
        expect(allNaN.triangleCount).toBe(0);
    });

    it('stops at the triangle budget and reports truncation', () => {
        const { dims, axes, values } = sphereGrid(12, 1.2);
        const full = extractGridIsosurface({ dims, axes, values, isovalue: 0.5625 });
        expect(full.triangleCount).toBeGreaterThan(5);
        expect(full.truncated).toBe(false);

        const capped = extractGridIsosurface({ dims, axes, values, isovalue: 0.5625, maxTriangles: 5 });
        expect(capped.triangleCount).toBe(5);
        expect(capped.truncated).toBe(true);

        const zero = extractGridIsosurface({ dims, axes, values, isovalue: 0.5625, maxTriangles: 0 });
        expect(zero.triangleCount).toBe(0);
        expect(zero.truncated).toBe(true);
    });
});

describe('grid corner values', () => {
    const DIMS: [number, number, number] = [2, 2, 2];

    it('takes point tuples directly, including magnitude resolution', () => {
        const points = new Float64Array(27);
        for (let i = 0; i < 27; i++) {
            points[i] = i;
        }
        const corners = gridIsosurfaceCornerValues(
            { name: 'temp', association: 'point', components: 1, values: points, range: [0, 26] },
            0,
            DIMS
        );
        expect(corners).toBeDefined();
        expect([...(corners as Float64Array)]).toEqual([...points]);

        const vec = gridIsosurfaceCornerValues(
            {
                name: 'vec',
                association: 'point',
                components: 2,
                values: new Float64Array([3, 4, ...new Array(26 * 2).fill(0)]),
                range: [0, 5]
            },
            -1,
            DIMS
        );
        expect(vec?.[0]).toBe(5);
        expect(vec?.[1]).toBe(0);
    });

    it('averages adjacent cells to the corners (documented smoothing)', () => {
        const cells = new Float64Array([0, 1, 2, 3, 4, 5, 6, 7]);
        const corners = gridIsosurfaceCornerValues(
            { name: 'flux', association: 'cell', components: 1, values: cells, range: [0, 7] },
            0,
            DIMS
        );
        expect(corners).toBeDefined();
        const at = (i: number, j: number, k: number): number => (corners as Float64Array)[gridPointIndex(DIMS, i, j, k)];
        expect(at(0, 0, 0)).toBe(0);
        expect(at(2, 2, 2)).toBe(7);
        expect(at(1, 1, 1)).toBe(3.5);
        expect(at(1, 0, 0)).toBe(0.5);
        expect(at(2, 1, 0)).toBe(2);
        expect(finiteValueRange(corners as Float64Array)).toEqual([0, 7]);
    });

    it('skips non-finite neighbour cells and leaves all-NaN corners NaN', () => {
        const cells = new Float64Array([Number.NaN, 1, 2, 3, 4, 5, 6, 7]);
        const corners = gridIsosurfaceCornerValues(
            { name: 'flux', association: 'cell', components: 1, values: cells, range: [0, 7] },
            0,
            DIMS
        );
        const at = (i: number, j: number, k: number): number => (corners as Float64Array)[gridPointIndex(DIMS, i, j, k)];
        expect(Number.isNaN(at(0, 0, 0))).toBe(true);
        expect(at(1, 1, 1)).toBeCloseTo(28 / 7, 12);
    });

    it('rejects tuple counts that do not match the grid', () => {
        expect(
            gridIsosurfaceCornerValues(
                { name: 'temp', association: 'point', components: 1, values: new Float64Array(8), range: [0, 1] },
                0,
                DIMS
            )
        ).toBeUndefined();
        expect(
            gridIsosurfaceCornerValues(
                { name: 'flux', association: 'cell', components: 1, values: new Float64Array(27), range: [0, 1] },
                0,
                DIMS
            )
        ).toBeUndefined();
        expect(
            gridIsosurfaceCornerValues(
                { name: 'flux', association: 'cell', components: 1, values: new Float64Array(8), range: [0, 1] },
                0,
                [0, 2, 2]
            )
        ).toBeUndefined();
    });
});

function gridModel(): NativeVtkModel {
    const dims: [number, number, number] = [4, 4, 4];
    const axes: [Float64Array, Float64Array, Float64Array] = [linspace(-1, 1, 5), linspace(-1, 1, 5), linspace(-1, 1, 5)];
    const pointValues = new Float64Array(125);
    for (let k = 0; k <= 4; k++) {
        for (let j = 0; j <= 4; j++) {
            for (let i = 0; i <= 4; i++) {
                pointValues[gridPointIndex(dims, i, j, k)] = axes[0][i] ** 2 + axes[1][j] ** 2 + axes[2][k] ** 2;
            }
        }
    }
    const cellValues = new Float64Array(64);
    const center = (axis: Float64Array, index: number): number => (axis[index] + axis[index + 1]) / 2;
    for (let k = 0; k < 4; k++) {
        for (let j = 0; j < 4; j++) {
            for (let i = 0; i < 4; i++) {
                cellValues[i + 4 * (j + 4 * k)] = center(axes[0], i) ** 2 + center(axes[1], j) ** 2 + center(axes[2], k) ** 2;
            }
        }
    }
    return {
        family: 'rectilinear',
        nPoints: 64,
        positions: new Float32Array(64 * 3),
        gridDimensions: dims,
        gridAxes: axes,
        pointArrays: [{ name: 'temp', association: 'point', components: 1, values: pointValues, range: [0, 3] }],
        cellArrays: [{ name: 'flux', association: 'cell', components: 1, values: cellValues, range: [0, 3] }]
    };
}

describe('grid model field resolution', () => {
    it('resolves point and cell color-by strings, bare names, and array objects', () => {
        const model = gridModel();
        expect(resolveGridIsosurfaceArray(model, 'Point: temp')?.array.association).toBe('point');
        expect(resolveGridIsosurfaceArray(model, 'Cell: temp')).toBeUndefined();
        expect(resolveGridIsosurfaceArray(model, 'Cell: flux')?.array.association).toBe('cell');
        expect(resolveGridIsosurfaceArray(model, 'Point: flux')).toBeUndefined();
        expect(resolveGridIsosurfaceArray(model, 'temp')?.array.association).toBe('point');
        expect(resolveGridIsosurfaceArray(model, 'flux')?.array.association).toBe('cell');
        expect(resolveGridIsosurfaceArray(model, { association: 'cell', name: 'flux' })?.array.name).toBe('flux');
        expect(resolveGridIsosurfaceArray(model, { association: 'point', name: 'flux' })).toBeUndefined();
        expect(resolveGridIsosurfaceArray(model, model.cellArrays[0])?.array.name).toBe('flux');
        expect(resolveGridIsosurfaceArray(model, 'Solid Color')).toBeUndefined();
        expect(resolveGridIsosurfaceArray(tetModel(), 'Point: temp')).toBeUndefined();
    });

    it('extracts shells from point and averaged cell fields, empty outside the range', () => {
        const model = gridModel();
        expect(extractModelGridIsosurface(model, 'Point: temp', undefined, 0.36).triangleCount).toBeGreaterThan(0);
        expect(extractModelGridIsosurface(model, 'Cell: flux', undefined, 0.36).triangleCount).toBeGreaterThan(0);
        expect(extractModelGridIsosurface(model, 'flux', undefined, 0.36).triangleCount).toBeGreaterThan(0);
        expect(extractModelGridIsosurface(model, 'Cell: flux', undefined, 99).triangleCount).toBe(0);
        expect(extractModelGridIsosurface(tetModel(), 'Point: temp', undefined, 50).triangleCount).toBe(0);
    });
});
