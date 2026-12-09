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
    PLACEMENT_OFFSET_MIN_RANGE,
    PLACEMENT_OFFSET_MIN_STEP,
    clampPlacementOffset,
    offsetPlacementPosition,
    canPickSeriesFrame,
    placementOffsetRange,
    resolveSeriesVisibility,
    type NativeSeriesRegion,
    type NativeSeriesSelection
} from './native-field-series';
import {
    checkFieldDifferenceCompatibility,
    computeFieldDifference,
    type NativeFieldDifferenceFrame
} from './native-field-series-difference';

const REGIONS: NativeSeriesRegion[] = [
    { id: 'solid', label: 'Solid' },
    { id: 'fluid', label: 'Fluid' },
    { id: 'shell', label: 'Shell' }
];

describe('canPickSeriesFrame', () => {
    it('accepts only the displayed revision in the armed region', () => {
        expect(canPickSeriesFrame({ revision: 3, regions: ['solid'] }, 3, 'solid')).toBe(true);
        expect(canPickSeriesFrame({ revision: 2, regions: ['solid'] }, 3, 'solid')).toBe(false);
        expect(canPickSeriesFrame({ revision: 3, regions: ['fluid'] }, 3, 'solid')).toBe(false);
        expect(canPickSeriesFrame({ revision: 3, regions: ['fluid', 'solid'] }, 3, 'solid')).toBe(false);
    });
});

function selection(regionIds: readonly string[], timeId = '0'): NativeSeriesSelection {
    return { timeId, regionIds };
}

describe('resolveSeriesVisibility', () => {
    it('shows every region when there is no previous source or selection', () => {
        expect([...resolveSeriesVisibility(REGIONS)]).toEqual(['solid', 'fluid', 'shell']);
    });

    it('restricts the first source to an explicit region subset in source order', () => {
        expect([...resolveSeriesVisibility(REGIONS, undefined, selection(['shell', 'fluid']))]).toEqual(['fluid', 'shell']);
    });

    it('ignores unknown region ids', () => {
        expect([...resolveSeriesVisibility(REGIONS, undefined, selection(['fluid', 'missing']))]).toEqual(['fluid']);
    });

    it('falls back to the first region when the selection matches nothing', () => {
        expect([...resolveSeriesVisibility(REGIONS, undefined, selection(['missing']))]).toEqual(['solid']);
        expect([...resolveSeriesVisibility(REGIONS, undefined, selection([]))]).toEqual(['solid']);
    });

    it('preserves previous visibility for known regions and shows new ones', () => {
        const previous = { regions: REGIONS.slice(0, 2), visible: new Set(['fluid']) };
        expect([...resolveSeriesVisibility(REGIONS, previous)]).toEqual(['fluid', 'shell']);
    });

    it('falls back to the first region when a source shrinks to hidden-only regions', () => {
        const previous = { regions: REGIONS, visible: new Set(['shell']) };
        expect([...resolveSeriesVisibility(REGIONS.slice(0, 2), previous)]).toEqual(['solid']);
    });

    it('is deterministic regardless of id order and duplicates', () => {
        const forward = resolveSeriesVisibility(REGIONS, undefined, selection(['fluid', 'shell']));
        const reversed = resolveSeriesVisibility(REGIONS, undefined, selection(['shell', 'fluid', 'shell']));
        expect([...reversed]).toEqual([...forward]);
        expect([...resolveSeriesVisibility(REGIONS, undefined, selection(['shell', 'fluid'], '1'))]).toEqual(['fluid', 'shell']);
    });
});

describe('placementOffsetRange', () => {
    it('spans 25% of the dataset diagonal in diagonal/200 steps', () => {
        const range = placementOffsetRange(4);
        expect(range.min).toBe(-1);
        expect(range.max).toBe(1);
        expect(range.step).toBe(0.02);
    });

    it('is symmetric so negative offsets stay available', () => {
        const range = placementOffsetRange(0.8);
        expect(range.min).toBe(-0.2);
        expect(range.max).toBe(0.2);
        expect(range.min).toBe(-range.max);
    });

    it('falls back to a small positive range for zero, negative, and non-finite diagonals', () => {
        for (const diagonal of [0, -3, Number.NaN, Number.POSITIVE_INFINITY, undefined]) {
            const range = placementOffsetRange(diagonal);
            expect(range.min).toBe(-PLACEMENT_OFFSET_MIN_RANGE);
            expect(range.max).toBe(PLACEMENT_OFFSET_MIN_RANGE);
            expect(range.step).toBe(PLACEMENT_OFFSET_MIN_STEP);
            expect(Number.isFinite(range.min)).toBe(true);
            expect(Number.isFinite(range.max)).toBe(true);
            expect(range.max).toBeGreaterThan(range.min);
            expect(range.step).toBeGreaterThan(0);
        }
    });

    it('keeps the floor for degenerate but positive diagonals', () => {
        const range = placementOffsetRange(1e-9);
        expect(range.max).toBe(PLACEMENT_OFFSET_MIN_RANGE);
        expect(range.step).toBe(PLACEMENT_OFFSET_MIN_STEP);
    });
});

describe('clampPlacementOffset', () => {
    const range = placementOffsetRange(4);

    it('keeps offsets inside the range unchanged, including negative values', () => {
        expect(clampPlacementOffset(0, range)).toBe(0);
        expect(clampPlacementOffset(-0.75, range)).toBe(-0.75);
        expect(clampPlacementOffset(1, range)).toBe(1);
    });

    it('clamps values beyond either end', () => {
        expect(clampPlacementOffset(5, range)).toBe(1);
        expect(clampPlacementOffset(-5, range)).toBe(-1);
    });

    it('rejects non-finite offsets', () => {
        expect(clampPlacementOffset(Number.NaN, range)).toBeUndefined();
        expect(clampPlacementOffset(Number.POSITIVE_INFINITY, range)).toBeUndefined();
        expect(clampPlacementOffset(Number.NEGATIVE_INFINITY, range)).toBeUndefined();
    });
});

describe('offsetPlacementPosition', () => {
    it('moves a position along a normalized normal', () => {
        expect(offsetPlacementPosition([1, 2, 3], [0, 1, 0], 0.5)).toEqual([1, 2.5, 3]);
        expect(offsetPlacementPosition([1, 2, 3], [1, 0, 0], 2)).toEqual([3, 2, 3]);
    });

    it('supports negative and zero offsets', () => {
        expect(offsetPlacementPosition([1, 2, 3], [0, 0, 1], -4)).toEqual([1, 2, -1]);
        expect(offsetPlacementPosition([1, 2, 3], [0, 1, 0], 0)).toEqual([1, 2, 3]);
    });

    it('moves along a diagonal unit normal without renormalizing it', () => {
        const normal: [number, number, number] = [Math.SQRT1_2, 0, Math.SQRT1_2];
        const offset = offsetPlacementPosition([0, 0, 0], normal, 2);
        expect(offset).toBeDefined();
        if (!offset) {
            return;
        }
        expect(offset[0]).toBeCloseTo(Math.SQRT2);
        expect(offset[2]).toBeCloseTo(Math.SQRT2);
    });

    it('rejects non-finite offsets, positions, normals, and results', () => {
        expect(offsetPlacementPosition([0, 0, 0], [0, 1, 0], Number.NaN)).toBeUndefined();
        expect(offsetPlacementPosition([0, 0, 0], [0, 1, 0], Number.POSITIVE_INFINITY)).toBeUndefined();
        expect(offsetPlacementPosition([0, Number.NaN, 0], [0, 1, 0], 1)).toBeUndefined();
        expect(offsetPlacementPosition([0, 0, 0], [0, Number.NaN, 0], 1)).toBeUndefined();
        expect(offsetPlacementPosition([Number.MAX_VALUE, 0, 0], [1, 0, 0], Number.MAX_VALUE)).toBeUndefined();
    });
});

function differenceFrame(overrides: Partial<NativeFieldDifferenceFrame> = {}): NativeFieldDifferenceFrame {
    return {
        time: 1,
        timeUnambiguous: true,
        regions: ['fluid'],
        orderedMeshId: 'mesh-a',
        quantityId: 'cell:p:Pa',
        components: 1,
        ...overrides
    };
}

function compatibilityReason(current: NativeFieldDifferenceFrame, reference: NativeFieldDifferenceFrame): string {
    const result = checkFieldDifferenceCompatibility(current, reference);
    return result.compatible ? '' : result.reason;
}

describe('computeFieldDifference', () => {
    it('subtracts the reference from the current field and keeps the sign', () => {
        const result = computeFieldDifference(
            { name: 'p', components: 1, values: [3, 5, -2] },
            { name: 'p', components: 1, values: [1, 5, -4] }
        );
        expect(result.success).toBe(true);
        if (!result.success) {
            return;
        }
        expect([...result.values]).toEqual([2, 0, 2]);
        expect(result.components).toBe(1);
        expect(result.maxAbs).toBe(2);
    });

    it('subtracts vector tuples component by component', () => {
        const result = computeFieldDifference(
            { name: 'U', components: 3, values: [1, 2, 3] },
            { name: 'U', components: 3, values: [3, 1, 2] }
        );
        expect(result.success).toBe(true);
        if (!result.success) {
            return;
        }
        expect([...result.values]).toEqual([-2, 1, 1]);
        expect(result.components).toBe(3);
    });

    it('always returns a zero-centered range around the largest absolute difference', () => {
        const result = computeFieldDifference(
            { name: 'T', components: 1, values: [-10, 0, 4] },
            { name: 'T', components: 1, values: [0, 1, 0] }
        );
        expect(result.success).toBe(true);
        if (!result.success) {
            return;
        }
        expect(result.range).toEqual([-10, 10]);
    });

    it('falls back to a deterministic range when every difference is zero', () => {
        const result = computeFieldDifference({ name: 'T', components: 1, values: [1, 2] }, { name: 'T', components: 1, values: [1, 2] });
        expect(result.success).toBe(true);
        if (!result.success) {
            return;
        }
        expect(result.maxAbs).toBe(0);
        expect(result.range).toEqual([-1, 1]);
        expect([...result.values]).toEqual([0, 0]);
    });

    it('rejects non-finite input values', () => {
        const nan = computeFieldDifference(
            { name: 'T', components: 1, values: [1, Number.NaN] },
            { name: 'T', components: 1, values: [1, 2] }
        );
        expect(nan.success).toBe(false);
        if (!nan.success) {
            expect(nan.reason).toBe('nonfinite');
        }
        const infinite = computeFieldDifference(
            { name: 'T', components: 1, values: [1, 2] },
            { name: 'T', components: 1, values: [Number.POSITIVE_INFINITY, 2] }
        );
        expect(infinite.success).toBe(false);
        if (!infinite.success) {
            expect(infinite.reason).toBe('nonfinite');
        }
    });

    it('rejects different lengths, component counts, and names', () => {
        const length = computeFieldDifference({ name: 'T', components: 1, values: [1, 2] }, { name: 'T', components: 1, values: [1] });
        expect(length.success).toBe(false);
        if (!length.success) {
            expect(length.reason).toBe('length-mismatch');
        }
        const components = computeFieldDifference(
            { name: 'T', components: 1, values: [1, 2] },
            { name: 'T', components: 2, values: [1, 2] }
        );
        expect(components.success).toBe(false);
        if (!components.success) {
            expect(components.reason).toBe('component-count-mismatch');
        }
        const name = computeFieldDifference({ name: 'T', components: 1, values: [1] }, { name: 'p', components: 1, values: [1] });
        expect(name.success).toBe(false);
        if (!name.success) {
            expect(name.reason).toBe('name-mismatch');
        }
    });

    it('rejects tuple shapes that do not match the component count', () => {
        const result = computeFieldDifference({ name: 'U', components: 3, values: [1, 2] }, { name: 'U', components: 3, values: [1, 2] });
        expect(result.success).toBe(false);
        if (!result.success) {
            expect(result.reason).toBe('shape-mismatch');
        }
    });
});

describe('checkFieldDifferenceCompatibility', () => {
    it('requires a matching explicit component and keeps its signed range', () => {
        const current = differenceFrame({ components: 3, component: 0 });
        expect(checkFieldDifferenceCompatibility(current, current)).toEqual({ compatible: true });
        expect(compatibilityReason(current, { ...current, component: 1 })).toContain('explicit vector component');
        expect(compatibilityReason(current, { ...current, component: -1 })).toContain('explicit vector component');
        const result = computeFieldDifference(
            { name: 'U', components: 3, values: [1, 100, 0] },
            { name: 'U', components: 3, values: [2, 0, 0] },
            0
        );
        expect(result).toMatchObject({ success: true, components: 1, values: new Float64Array([-1]), range: [-1, 1] });
    });
    it('accepts matching frames regardless of region order', () => {
        const current = differenceFrame({ regions: ['fluid', 'solid'] });
        const reference = differenceFrame({ regions: ['solid', 'fluid'] });
        expect(checkFieldDifferenceCompatibility(current, reference)).toEqual({ compatible: true });
    });

    it('requires both loaded frames', () => {
        expect(compatibilityReason(differenceFrame({ time: undefined }), differenceFrame())).toContain('Waiting');
    });

    it('rejects different and ambiguous physical times', () => {
        expect(compatibilityReason(differenceFrame({ time: 2 }), differenceFrame())).toContain('different physical times');
        expect(compatibilityReason(differenceFrame({ timeUnambiguous: false }), differenceFrame())).toContain('ambiguous');
    });

    it('rejects different visible regions', () => {
        expect(compatibilityReason(differenceFrame({ regions: ['fluid', 'solid'] }), differenceFrame())).toContain('different regions');
    });

    it('rejects missing or different mesh identities', () => {
        expect(compatibilityReason(differenceFrame({ orderedMeshId: undefined }), differenceFrame())).toContain('not verified');
        expect(compatibilityReason(differenceFrame({ orderedMeshId: 'mesh-b' }), differenceFrame())).toContain('cell order differ');
    });

    it('rejects different quantities and component counts', () => {
        expect(compatibilityReason(differenceFrame({ quantityId: 'cell:T:K' }), differenceFrame())).toContain('different quantities');
        expect(compatibilityReason(differenceFrame({ components: 3 }), differenceFrame())).toContain('different component counts');
    });
});
