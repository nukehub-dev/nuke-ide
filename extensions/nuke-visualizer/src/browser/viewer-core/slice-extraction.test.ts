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
 * Tests for the pure slice-extraction model: analytic linear fields on
 * rectilinear grids (exact nearest/trilinear plane values), triangle and
 * tetrahedron plane intersections (exact segment values, NaN outside),
 * bounds, component selection, array selectors, resolution aspect, and
 * unsupported-input rejection.
 */

import { describe, expect, it } from 'vitest';
import type { NativeVtkDataArray, NativeVtkModel } from '../plugins/openmc/widgets/native-vtk/native-vtk-data';
import {
    extractSlice,
    sliceAxisIndex,
    sliceAxisUnitVector,
    sliceBounds,
    sliceInPlaneAxes,
    type SliceGrid,
    type SliceRequest
} from './slice-extraction';

type Dims = readonly [number, number, number];
type Boundaries = readonly [ArrayLike<number>, ArrayLike<number>, ArrayLike<number>];

const LINEAR_FIELD = (x: number, y: number, z: number): number => x + 10 * y + 100 * z;

function dataArray(name: string, association: 'point' | 'cell', components: number, values: readonly number[]): NativeVtkDataArray {
    return {
        name,
        association,
        components,
        values: Float64Array.from(values),
        range: [Math.min(...values), Math.max(...values)]
    };
}

function scalarCellArray(
    name: string,
    dims: Dims,
    boundaries: Boundaries,
    field: (x: number, y: number, z: number) => number
): NativeVtkDataArray {
    const values: number[] = [];
    for (let k = 0; k < dims[2]; k++) {
        const z = (boundaries[2][k] + boundaries[2][k + 1]) / 2;
        for (let j = 0; j < dims[1]; j++) {
            const y = (boundaries[1][j] + boundaries[1][j + 1]) / 2;
            for (let i = 0; i < dims[0]; i++) {
                values.push(field((boundaries[0][i] + boundaries[0][i + 1]) / 2, y, z));
            }
        }
    }
    return dataArray(name, 'cell', 1, values);
}

function scalarPointArray(
    name: string,
    dims: Dims,
    boundaries: Boundaries,
    field: (x: number, y: number, z: number) => number
): NativeVtkDataArray {
    const values: number[] = [];
    for (let k = 0; k <= dims[2]; k++) {
        for (let j = 0; j <= dims[1]; j++) {
            for (let i = 0; i <= dims[0]; i++) {
                values.push(field(boundaries[0][i], boundaries[1][j], boundaries[2][k]));
            }
        }
    }
    return dataArray(name, 'point', 1, values);
}

interface GridFixture {
    readonly dims?: Dims;
    readonly boundaries?: Boundaries;
    readonly family?: NativeVtkModel['family'];
    readonly includeAxes?: boolean;
    readonly cellArrays?: NativeVtkDataArray[];
    readonly pointArrays?: NativeVtkDataArray[];
}

function gridModel(fixture: GridFixture = {}): { model: NativeVtkModel; dims: Dims; boundaries: Boundaries } {
    const dims: Dims = fixture.dims ?? [4, 4, 4];
    const boundaries: Boundaries = fixture.boundaries ?? [
        Float64Array.from({ length: dims[0] + 1 }, (_, i) => i),
        Float64Array.from({ length: dims[1] + 1 }, (_, i) => i),
        Float64Array.from({ length: dims[2] + 1 }, (_, i) => i)
    ];
    const centers: number[] = [];
    for (let k = 0; k < dims[2]; k++) {
        const z = (boundaries[2][k] + boundaries[2][k + 1]) / 2;
        for (let j = 0; j < dims[1]; j++) {
            const y = (boundaries[1][j] + boundaries[1][j + 1]) / 2;
            for (let i = 0; i < dims[0]; i++) {
                centers.push((boundaries[0][i] + boundaries[0][i + 1]) / 2, y, z);
            }
        }
    }
    const model: NativeVtkModel = {
        family: fixture.family ?? 'rectilinear',
        nPoints: dims[0] * dims[1] * dims[2],
        positions: Float32Array.from(centers),
        gridDimensions: [dims[0], dims[1], dims[2]],
        gridAxes:
            fixture.includeAxes === false
                ? undefined
                : [Float64Array.from(boundaries[0]), Float64Array.from(boundaries[1]), Float64Array.from(boundaries[2])],
        pointArrays: fixture.pointArrays ?? [],
        cellArrays: fixture.cellArrays ?? []
    };
    return { model, dims, boundaries };
}

/** 4x4x4 unit grid over [0,4]^3 carrying the linear field as a cell array and/or a point array. */
function linearGridModel(withCell = true, withPoint = false, includeAxes = true): NativeVtkModel {
    const dims: Dims = [4, 4, 4];
    const boundaries: Boundaries = [
        [0, 1, 2, 3, 4],
        [0, 1, 2, 3, 4],
        [0, 1, 2, 3, 4]
    ];
    return gridModel({
        dims,
        boundaries,
        includeAxes,
        cellArrays: withCell ? [scalarCellArray('f', dims, boundaries, LINEAR_FIELD)] : [],
        pointArrays: withPoint ? [scalarPointArray('f', dims, boundaries, LINEAR_FIELD)] : []
    }).model;
}

function tetraModel(pointArrays: NativeVtkDataArray[], cellArrays: NativeVtkDataArray[] = []): NativeVtkModel {
    return {
        family: 'polydata',
        nPoints: 4,
        positions: Float32Array.from([0, 0, 0, 4, 0, 0, 0, 4, 0, 0, 0, 4]),
        triangles: Uint32Array.from([0, 1, 2, 0, 1, 3, 0, 2, 3, 1, 2, 3]),
        triangleCells: Uint32Array.from([0, 1, 2, 3]),
        pointArrays,
        cellArrays
    };
}

function mustSlice(grid: SliceGrid | undefined): SliceGrid {
    if (!grid) {
        throw new Error('Expected a slice grid');
    }
    return grid;
}

function request(overrides: Partial<SliceRequest> = {}): SliceRequest {
    return { axis: 'z', position: 1.5, resolution: 4, interpolation: 'nearest', ...overrides };
}

describe('axis helpers', () => {
    it('maps each axis to its in-plane axes in order', () => {
        expect(sliceInPlaneAxes('x')).toEqual(['y', 'z']);
        expect(sliceInPlaneAxes('y')).toEqual(['x', 'z']);
        expect(sliceInPlaneAxes('z')).toEqual(['x', 'y']);
        expect(sliceAxisIndex('x')).toBe(0);
        expect(sliceAxisIndex('y')).toBe(1);
        expect(sliceAxisIndex('z')).toBe(2);
        expect(sliceAxisUnitVector('y')).toEqual([0, 1, 0]);
    });
});

describe('sliceBounds', () => {
    it('reports polydata point bounds', () => {
        const model = tetraModel([dataArray('f', 'point', 1, [0, 4, 40, 400])]);
        expect(sliceBounds(model)).toEqual({ min: [0, 0, 0], max: [4, 4, 4] });
    });

    it('reports rectilinear grid extents from the boundary axes', () => {
        const { model } = gridModel({
            dims: [2, 3, 1],
            boundaries: [
                [10, 20, 30],
                [-5, 0, 5, 9],
                [7, 8]
            ]
        });
        expect(sliceBounds(model)).toEqual({ min: [10, -5, 7], max: [30, 9, 8] });
    });

    it('falls back to cell-center extents without grid axes', () => {
        expect(sliceBounds(linearGridModel(true, false, false))).toEqual({ min: [0.5, 0.5, 0.5], max: [3.5, 3.5, 3.5] });
    });

    it('returns undefined without geometry or for unsupported families', () => {
        const empty: NativeVtkModel = { family: 'polydata', nPoints: 0, positions: new Float32Array(0), pointArrays: [], cellArrays: [] };
        expect(sliceBounds(empty)).toBeUndefined();
        const alien = { ...tetraModel([]), family: 'hyperdata' } as unknown as NativeVtkModel;
        expect(sliceBounds(alien)).toBeUndefined();
        expect(sliceBounds(undefined as unknown as NativeVtkModel)).toBeUndefined();
    });
});

describe('extractSlice rectilinear nearest', () => {
    it('samples the containing cell exactly on a center plane', () => {
        const slice = mustSlice(extractSlice(linearGridModel(), 'Cell: f', undefined, request()));
        expect(slice.axis).toBe('z');
        expect(slice.position).toBe(1.5);
        expect(slice.width).toBe(4);
        expect(slice.height).toBe(4);
        expect([slice.uMin, slice.uMax, slice.vMin, slice.vMax]).toEqual([0, 4, 0, 4]);
        // Cell centers (0.5..3.5) at z=1.5: f = x + 10y + 150.
        expect(Array.from(slice.values)).toEqual([
            155.5, 156.5, 157.5, 158.5, 165.5, 166.5, 167.5, 168.5, 175.5, 176.5, 177.5, 178.5, 185.5, 186.5, 187.5, 188.5
        ]);
    });

    it('orients x planes as (y, z) with z as rows', () => {
        const slice = mustSlice(extractSlice(linearGridModel(), 'f', undefined, request({ axis: 'x', position: 2.5 })));
        expect([slice.uMin, slice.uMax, slice.vMin, slice.vMax]).toEqual([0, 4, 0, 4]);
        // Row 0 at z=0.5: 2.5 + 10y + 50 for y centers 0.5..3.5.
        expect(Array.from(slice.values.slice(0, 4))).toEqual([57.5, 67.5, 77.5, 87.5]);
        expect(slice.values[15]).toBe(387.5);
    });

    it('slices through cell centers when grid axes are absent', () => {
        const withAxes = mustSlice(extractSlice(linearGridModel(true, false, true), 'f', undefined, request()));
        const withoutAxes = mustSlice(extractSlice(linearGridModel(true, false, false), 'f', undefined, request()));
        expect(Array.from(withoutAxes.values)).toEqual(Array.from(withAxes.values));
    });

    it('clamps the max-boundary plane to the last cell layer', () => {
        const slice = mustSlice(extractSlice(linearGridModel(), 'f', undefined, request({ position: 4 })));
        expect(slice.values[0]).toBe(355.5);
    });

    it('samples descending boundary axes', () => {
        const dims: Dims = [4, 1, 1];
        const boundaries: Boundaries = [
            [4, 3, 2, 1, 0],
            [0, 1],
            [0, 1]
        ];
        const model = gridModel({ dims, boundaries, cellArrays: [scalarCellArray('f', dims, boundaries, (x) => x)] }).model;
        const slice = mustSlice(extractSlice(model, 'f', undefined, request({ position: 0.5, resolution: 4 })));
        expect(slice.width).toBe(4);
        expect(slice.height).toBe(1);
        expect(Array.from(slice.values)).toEqual([0.5, 1.5, 2.5, 3.5]);
    });
});

describe('extractSlice rectilinear linear', () => {
    it('trilinearly interpolates point data exactly for a linear field', () => {
        const model = linearGridModel(false, true);
        const slice = mustSlice(extractSlice(model, 'Point: f', undefined, request({ position: 1.25, interpolation: 'linear' })));
        const expected: number[] = [];
        for (const y of [0.5, 1.5, 2.5, 3.5]) {
            for (const x of [0.5, 1.5, 2.5, 3.5]) {
                expected.push(LINEAR_FIELD(x, y, 1.25));
            }
        }
        expect(Array.from(slice.values)).toEqual(expected);
    });

    it('uses the nearest lattice point for point data in nearest mode', () => {
        const model = linearGridModel(false, true);
        const slice = mustSlice(extractSlice(model, 'f', undefined, request({ position: 1.25 })));
        expect(slice.values[0]).toBe(111);
        expect(slice.values[5]).toBe(122);
        expect(slice.values[15]).toBe(144);
    });

    it('falls back to the containing cell for cell data in linear mode', () => {
        const linear = mustSlice(extractSlice(linearGridModel(), 'f', undefined, request({ position: 1.9, interpolation: 'linear' })));
        const nearest = mustSlice(extractSlice(linearGridModel(), 'f', undefined, request({ position: 1.9 })));
        expect(Array.from(linear.values)).toEqual(Array.from(nearest.values));
        expect(linear.values[0]).toBe(155.5);
    });
});

describe('extractSlice resolution', () => {
    it('preserves aspect across the larger in-plane extent', () => {
        const dims: Dims = [4, 2, 2];
        const boundaries: Boundaries = [
            [0, 1, 2, 3, 4],
            [0, 1, 2],
            [0, 1, 2]
        ];
        const model = gridModel({ dims, boundaries, cellArrays: [scalarCellArray('f', dims, boundaries, () => 1)] }).model;
        const slice = mustSlice(extractSlice(model, 'f', undefined, request({ position: 1, resolution: 8 })));
        expect([slice.width, slice.height]).toEqual([8, 4]);
        expect([slice.uMax, slice.vMax]).toEqual([4, 2]);
    });

    it('rounds the smaller extent proportionally', () => {
        const dims: Dims = [4, 1, 2];
        const boundaries: Boundaries = [
            [0, 1, 2, 3, 4],
            [0, 1],
            [0, 1, 2]
        ];
        const model = gridModel({ dims, boundaries, cellArrays: [scalarCellArray('f', dims, boundaries, () => 1)] }).model;
        const slice = mustSlice(extractSlice(model, 'f', undefined, request({ position: 1, resolution: 7 })));
        expect([slice.width, slice.height]).toEqual([7, 2]);
    });

    it('caps resolution at 512', () => {
        const dims: Dims = [4, 2, 2];
        const boundaries: Boundaries = [
            [0, 1, 2, 3, 4],
            [0, 1, 2],
            [0, 1, 2]
        ];
        const model = gridModel({ dims, boundaries, cellArrays: [scalarCellArray('f', dims, boundaries, () => 1)] }).model;
        const slice = mustSlice(extractSlice(model, 'f', undefined, request({ position: 1, resolution: 1000 })));
        expect([slice.width, slice.height]).toEqual([512, 256]);
    });
});

describe('extractSlice components', () => {
    function vectorModel(): NativeVtkModel {
        const dims: Dims = [4, 4, 4];
        const boundaries: Boundaries = [
            [0, 1, 2, 3, 4],
            [0, 1, 2, 3, 4],
            [0, 1, 2, 3, 4]
        ];
        const values: number[] = [];
        for (let k = 0; k < 4; k++) {
            for (let j = 0; j < 4; j++) {
                for (let i = 0; i < 4; i++) {
                    values.push(i + 0.5, 10 * (j + 0.5), 100 * (k + 0.5));
                }
            }
        }
        return gridModel({ dims, boundaries, cellArrays: [dataArray('vec', 'cell', 3, values)] }).model;
    }

    it('defaults to the first component', () => {
        const slice = mustSlice(extractSlice(vectorModel(), 'vec', undefined, request()));
        expect(slice.values[0]).toBe(0.5);
        expect(slice.values[1]).toBe(1.5);
        expect(slice.values[4]).toBe(0.5);
    });

    it('selects the requested component', () => {
        const slice = mustSlice(extractSlice(vectorModel(), 'vec', 1, request()));
        expect(slice.values[0]).toBe(5);
        expect(slice.values[4]).toBe(15);
    });

    it('clamps out-of-range components to the last', () => {
        const slice = mustSlice(extractSlice(vectorModel(), 'vec', 99, request()));
        expect(slice.values[0]).toBe(150);
        expect(slice.values[15]).toBe(150);
    });

    it('treats a negative component as the magnitude sentinel', () => {
        const slice = mustSlice(extractSlice(vectorModel(), 'vec', -1, request()));
        expect(slice.values[0]).toBeCloseTo(Math.sqrt(0.25 + 25 + 22500), 3);
        expect(slice.values[15]).toBeCloseTo(Math.sqrt(12.25 + 1225 + 22500), 3);
    });

    it('ignores the component for scalar arrays', () => {
        const plain = mustSlice(extractSlice(linearGridModel(), 'f', undefined, request()));
        const withComponent = mustSlice(extractSlice(linearGridModel(), 'f', 2, request()));
        expect(Array.from(withComponent.values)).toEqual(Array.from(plain.values));
    });
});

describe('extractSlice array selectors', () => {
    it('accepts color-by strings, bare names, ids, and array objects', () => {
        const model = linearGridModel();
        const byColorBy = mustSlice(extractSlice(model, 'Cell: f', undefined, request()));
        const byName = mustSlice(extractSlice(model, 'f', undefined, request()));
        const byId = mustSlice(extractSlice(model, { association: 'cell', name: 'f' }, undefined, request()));
        const byObject = mustSlice(extractSlice(model, model.cellArrays[0], undefined, request()));
        expect(Array.from(byName.values)).toEqual(Array.from(byColorBy.values));
        expect(Array.from(byId.values)).toEqual(Array.from(byColorBy.values));
        expect(Array.from(byObject.values)).toEqual(Array.from(byColorBy.values));
    });

    it('honors the association in color-by strings', () => {
        expect(extractSlice(linearGridModel(), 'Point: f', undefined, request())).toBeUndefined();
    });
});

describe('extractSlice polydata', () => {
    it('interpolates a single triangle segment exactly, NaN outside', () => {
        const model: NativeVtkModel = {
            family: 'polydata',
            nPoints: 3,
            positions: Float32Array.from([0, 0, 0, 4, 0, 0, 0, 4, 4]),
            triangles: Uint32Array.from([0, 1, 2]),
            pointArrays: [dataArray('f', 'point', 1, [0, 4, 440])],
            cellArrays: []
        };
        // Plane z=2 cuts AC at (0,2,2)=220 and BC at (2,2,2)=222.
        const coarse = mustSlice(extractSlice(model, 'f', undefined, request({ position: 2, resolution: 2 })));
        expect(Array.from(coarse.values.slice(0, 2))).toEqual([Number.NaN, Number.NaN]);
        // Cell (0,1) center (1,3) projects onto the segment midpoint (1,2): (220+222)/2.
        expect(coarse.values[2]).toBe(221);
        expect(coarse.values[3]).toBe(222);

        const fine = mustSlice(extractSlice(model, 'f', undefined, request({ position: 2, resolution: 4 })));
        expect(Array.from(fine.values.slice(8, 12))).toEqual([220.5, 221.5, 222, Number.NaN]);
        for (const corner of [0, 3, 12, 15]) {
            expect(Number.isNaN(fine.values[corner])).toBe(true);
        }
    });

    it('slices a tetrahedron cross-section with known edge values', () => {
        // Vertices A(0,0,0) B(4,0,0) C(0,4,0) D(0,0,4), f = x + 10y + 100z.
        const model = tetraModel([dataArray('f', 'point', 1, [0, 4, 40, 400])]);
        const slice = mustSlice(extractSlice(model, 'f', undefined, request({ position: 2, resolution: 2 })));
        expect([slice.uMin, slice.uMax, slice.vMin, slice.vMax]).toEqual([0, 4, 0, 4]);
        // Cross-section triangle (0,0)-(2,0)-(0,2); cell (0,0) center (1,1) lies on
        // the hypotenuse segment at its midpoint: (202 + 220) / 2 = 211.
        expect(slice.values[0]).toBe(211);
        expect(slice.values[1]).toBe(202);
        expect(slice.values[2]).toBe(220);
        expect(Number.isNaN(slice.values[3])).toBe(true);
    });

    it('slices a flat quad across its plane (zero in-plane extent)', () => {
        // Unit square in z=0 with energy 1,2,4,3 at (0,0),(1,0),(1,1),(0,1).
        const model: NativeVtkModel = {
            family: 'polydata',
            nPoints: 4,
            positions: Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
            triangles: Uint32Array.from([0, 1, 2, 0, 2, 3]),
            triangleCells: Uint32Array.from([0, 1]),
            pointArrays: [dataArray('energy', 'point', 1, [1, 2, 4, 3])],
            cellArrays: []
        };
        const slice = mustSlice(extractSlice(model, 'energy', undefined, request({ axis: 'x', position: 0.5, resolution: 4 })));
        expect([slice.uMin, slice.uMax, slice.vMin, slice.vMax]).toEqual([0, 1, 0, 0]);
        expect([slice.width, slice.height]).toEqual([4, 1]);
        // Segment at x=0.5 runs y=0..1 with f = 1.5 + 2y; cell centers y=1/8..7/8.
        expect(Array.from(slice.values)).toEqual([expect.closeTo(1.75), expect.closeTo(2.25), expect.closeTo(2.75), expect.closeTo(3.25)]);
    });

    it('uses constant cell values for cell arrays', () => {
        const model = tetraModel([], [dataArray('f', 'cell', 1, [10, 20, 30, 40])]);
        const slice = mustSlice(extractSlice(model, 'Cell: f', undefined, request({ position: 2, resolution: 2 })));
        // The hypotenuse face (cell 3) is processed last and wins every cell it
        // touches, endpoints included; the far corner stays NaN.
        expect(Array.from(slice.values)).toEqual([40, 40, 40, Number.NaN]);

        const single: NativeVtkModel = {
            family: 'polydata',
            nPoints: 3,
            positions: Float32Array.from([0, 0, 0, 4, 0, 0, 0, 4, 4]),
            triangles: Uint32Array.from([0, 1, 2]),
            triangleCells: Uint32Array.from([0]),
            pointArrays: [],
            cellArrays: [dataArray('g', 'cell', 1, [7])]
        };
        const singleSlice = mustSlice(extractSlice(single, 'g', undefined, request({ position: 2, resolution: 2 })));
        expect(Array.from(singleSlice.values)).toEqual([Number.NaN, Number.NaN, 7, 7]);
    });

    it('interpolates vector point values per selected component', () => {
        const vectors = dataArray('v', 'point', 3, [
            0,
            0,
            0, // A
            4,
            40,
            400, // B
            0,
            4,
            40, // C
            0,
            0,
            4 // D
        ]);
        const model = tetraModel([vectors]);
        const slice = mustSlice(extractSlice(model, 'v', 2, request({ position: 2, resolution: 2 })));
        // Hypotenuse endpoints from component 2: 202 at (2,0,2), 22 at (0,2,2);
        // the cell center (1,1) projects onto the segment midpoint.
        expect(slice.values[0]).toBe(112);
    });

    it('returns undefined when the plane misses every triangle', () => {
        const model = tetraModel([dataArray('f', 'point', 1, [0, 4, 40, 400])]);
        expect(extractSlice(model, 'f', undefined, request({ position: 99 }))).toBeUndefined();
        expect(extractSlice(model, 'f', undefined, request({ position: -1 }))).toBeUndefined();
    });
});

describe('extractSlice invalid input', () => {
    it('returns undefined for a missing array', () => {
        const model = linearGridModel();
        expect(extractSlice(model, 'Cell: nope', undefined, request())).toBeUndefined();
        expect(extractSlice(model, 'nope', undefined, request())).toBeUndefined();
        expect(extractSlice(model, 'Solid Color', undefined, request())).toBeUndefined();
    });

    it('returns undefined for unsupported families and triangle-free polydata', () => {
        const alien = { ...tetraModel([dataArray('f', 'point', 1, [0, 4, 40, 400])]), family: 'hyperdata' } as unknown as NativeVtkModel;
        expect(extractSlice(alien, 'f', undefined, request({ position: 2 }))).toBeUndefined();
        const noTriangles: NativeVtkModel = { ...tetraModel([dataArray('f', 'point', 1, [0, 4, 40, 400])]), triangles: undefined };
        expect(extractSlice(noTriangles, 'f', undefined, request({ position: 2 }))).toBeUndefined();
    });

    it('returns undefined for fully degenerate bounds', () => {
        const point: NativeVtkModel = {
            family: 'polydata',
            nPoints: 3,
            positions: Float32Array.from([0, 0, 0, 0, 0, 0, 0, 0, 0]),
            triangles: Uint32Array.from([0, 1, 2]),
            pointArrays: [dataArray('f', 'point', 1, [0, 4, 2])],
            cellArrays: []
        };
        expect(sliceBounds(point)).toEqual({ min: [0, 0, 0], max: [0, 0, 0] });
        expect(extractSlice(point, 'f', undefined, request({ position: 0 }))).toBeUndefined();
    });

    it('returns undefined outside the rectilinear extent', () => {
        expect(extractSlice(linearGridModel(), 'f', undefined, request({ position: 99 }))).toBeUndefined();
        expect(extractSlice(linearGridModel(), 'f', undefined, request({ position: -0.5 }))).toBeUndefined();
    });

    it('returns undefined for invalid requests', () => {
        const model = linearGridModel();
        for (const resolution of [0, -2, Number.NaN, Number.POSITIVE_INFINITY]) {
            expect(extractSlice(model, 'f', undefined, request({ resolution }))).toBeUndefined();
        }
        expect(extractSlice(model, 'f', undefined, request({ position: Number.NaN }))).toBeUndefined();
        expect(extractSlice(model, 'f', undefined, request({ axis: 'w' as SliceRequest['axis'] }))).toBeUndefined();
        expect(extractSlice(model, 'f', undefined, request({ interpolation: 'cubic' as SliceRequest['interpolation'] }))).toBeUndefined();
        expect(extractSlice(model, 'f', undefined, null as unknown as SliceRequest)).toBeUndefined();
    });

    it('returns undefined for point data without a sampling lattice', () => {
        // Structured-grid decoders store cell centers only; point arrays then
        // have no grid-point coordinates to interpolates against.
        const model = linearGridModel(false, true, false);
        expect(extractSlice(model, 'Point: f', undefined, request({ interpolation: 'linear' }))).toBeUndefined();
    });
});
