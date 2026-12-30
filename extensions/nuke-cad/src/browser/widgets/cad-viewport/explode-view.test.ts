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
import {
    clampExplodeFactor,
    collectExplodeGroups,
    normalizeExplodeDirection,
    type ExplodePoint3D,
    EXPLODE_CENTERED_SPAN,
    EXPLODE_MAX_SPAN,
    explodeBoxCenterDiagonal,
    explodeOffset,
    planExplodeOffsets,
    planGroupedExplodeOffsets
} from './explode-view';

describe('explode-view', () => {
    it('clamps the slider factor into 0..1', () => {
        expect(clampExplodeFactor(-0.5)).toBe(0);
        expect(clampExplodeFactor(0)).toBe(0);
        expect(clampExplodeFactor(0.25)).toBe(0.25);
        expect(clampExplodeFactor(1)).toBe(1);
        expect(clampExplodeFactor(3)).toBe(1);
        expect(clampExplodeFactor(NaN)).toBe(0);
    });

    it('offsets along the direction from the global center to the solid centroid', () => {
        // Center at origin, solid centroid on +X: the offset must be +X only.
        // Capped by EXPLODE_MAX_SPAN: 100 * 0.5 * 0.35 = 17.5.
        const offset = explodeOffset([10, 0, 0], [0, 0, 0], 100, 0.5);
        expect(offset[0]).toBeCloseTo(17.5, 12);
        expect(offset[1]).toBeCloseTo(0, 12);
        expect(offset[2]).toBeCloseTo(0, 12);
    });

    it('caps the maximum displacement at EXPLODE_MAX_SPAN of the diagonal', () => {
        expect(EXPLODE_MAX_SPAN).toBe(0.35);
        // Factor 1 moves exactly 0.35 * diagonal.
        const offset = explodeOffset([160, 0, 0], [100, 0, 0], 40, 1);
        expect(offset[0]).toBeCloseTo(40 * EXPLODE_MAX_SPAN, 12);
        expect(offset[1]).toBeCloseTo(0, 12);
        expect(offset[2]).toBeCloseTo(0, 12);
    });

    it('normalizes the direction so only the magnitude scales with factor', () => {
        // Centroid distance from center (60, 0, 0) is irrelevant: a factor of 1
        // moves the solid exactly EXPLODE_MAX_SPAN * diagonal.
        const offset = explodeOffset([160, 0, 0], [100, 0, 0], 40, 1);
        expect(offset[0]).toBeCloseTo(40 * EXPLODE_MAX_SPAN, 12);
        // Halving the factor halves the offset.
        const half = explodeOffset([160, 0, 0], [100, 0, 0], 40, 0.5);
        expect(half[0]).toBeCloseTo(40 * EXPLODE_MAX_SPAN * 0.5, 12);
    });

    it('scales diagonally placed centroids component-wise after normalization', () => {
        const offset = explodeOffset([1, 1, 0], [0, 0, 0], 10, 1);
        const expected = (10 * EXPLODE_MAX_SPAN) / Math.sqrt(2);
        expect(offset[0]).toBeCloseTo(expected, 12);
        expect(offset[1]).toBeCloseTo(expected, 12);
        expect(offset[2]).toBe(0);
    });

    it('returns the zero vector for a centroid at the global center', () => {
        expect(explodeOffset([2, 3, 4], [2, 3, 4], 100, 1)).toEqual([0, 0, 0]);
    });

    it('returns the zero vector for a non-positive factor or diagonal', () => {
        expect(explodeOffset([10, 0, 0], [0, 0, 0], 100, 0)).toEqual([0, 0, 0]);
        expect(explodeOffset([10, 0, 0], [0, 0, 0], 100, -1)).toEqual([0, 0, 0]);
        expect(explodeOffset([10, 0, 0], [0, 0, 0], 0, 1)).toEqual([0, 0, 0]);
    });

    it('derives the center and diagonal of a bounding box', () => {
        const { center, diagonal } = explodeBoxCenterDiagonal({ min: [-1, 0, 2], max: [3, 4, 10] });
        expect(center).toEqual([1, 2, 6]);
        expect(diagonal).toBeCloseTo(Math.sqrt(4 ** 2 + 4 ** 2 + 8 ** 2), 12);
    });

    it('plans per-solid offsets for a synthetic multi-solid layout', () => {
        // Two solids on opposite sides of a 10×10×10 box centered at origin.
        const solids = [
            { solidId: 0, centroid: [5, 0, 0] as const },
            { solidId: 1, centroid: [-5, 0, 0] as const },
            { solidId: 2, centroid: [0, 0, 0] as const }
        ];
        const box = { min: [-5, -5, -5], max: [5, 5, 5] };
        const diagonal = Math.sqrt(300);
        const offsets = planExplodeOffsets(solids, box, 0.5);
        expect(offsets.get(0)?.[0]).toBeCloseTo(diagonal * 0.5 * EXPLODE_MAX_SPAN, 12);
        expect(offsets.get(0)?.[1]).toBe(0);
        expect(offsets.get(1)?.[0]).toBeCloseTo(-diagonal * 0.5 * EXPLODE_MAX_SPAN, 12);
        // The solid sitting at the explode origin does not move.
        expect(offsets.get(2)).toEqual([0, 0, 0]);
        expect(offsets.size).toBe(3);
    });

    it('plans all-zero offsets at factor 0 without needing a valid box', () => {
        const solids = [{ solidId: 7, centroid: [5, 5, 5] as const }];
        const offsets = planExplodeOffsets(solids, { min: [NaN, NaN, NaN], max: [NaN, NaN, NaN] }, 0);
        expect(offsets.get(7)).toEqual([0, 0, 0]);
    });

    it('spreads centered groups vertically and off-center groups radially', () => {
        const groups = [
            { id: 'plasma', centroid: [0, 0, 0] as const, order: 0 },
            { id: 'blanket', centroid: [0, 0, 0] as const, order: 1 },
            { id: 'coil_01_m0', centroid: [20, 0, 0] as const, order: 2 }
        ];
        const box = { min: [-10, -10, -10], max: [10, 10, 10] };
        const diagonal = Math.sqrt(1200);
        const offsets = planGroupedExplodeOffsets(groups, box, 0.5);

        const plasma = offsets.get('plasma')!;
        const blanket = offsets.get('blanket')!;
        expect(plasma[0]).toBe(0);
        expect(plasma[1]).toBe(0);
        expect(blanket[0]).toBe(0);
        expect(blanket[1]).toBe(0);
        expect(blanket[2]).toBeCloseTo(-plasma[2], 12);
        expect(Math.abs(blanket[2] - plasma[2])).toBeCloseTo(diagonal * 0.5 * EXPLODE_CENTERED_SPAN, 12);

        const coil = offsets.get('coil_01_m0')!;
        expect(coil[0]).toBeCloseTo(diagonal * 0.5 * EXPLODE_MAX_SPAN, 12);
        expect(coil[1]).toBe(0);
        expect(coil[2]).toBe(0);
    });

    it('leaves a single centered group at the origin (nothing to separate)', () => {
        const offsets = planGroupedExplodeOffsets(
            [{ id: 'vessel', centroid: [0, 0, 0] as const, order: 0 }],
            { min: [-10, -10, -10], max: [10, 10, 10] },
            1
        );
        expect(offsets.get('vessel')).toEqual([0, 0, 0]);
    });
});

describe('group clearance', () => {
    const box = { min: [-6, -1, -10], max: [6, 1, 10] };
    const groups = [1, 0.9, 0.8, 0.6, 0.95].map((w, i) => ({
        id: String(i),
        order: i,
        centroid: [-1 - i, 0, 0] as const,
        bounds: { min: [-5 * w, -w, -9 * w], max: [5 * w, w, 9 * w] }
    }));

    it('separates nested layers with parallel radial directions by their combined thin axis', () => {
        const full = planGroupedExplodeOffsets([...groups].reverse(), box, 1);
        const half = planGroupedExplodeOffsets(groups, box, 0.5);
        const assembled = planGroupedExplodeOffsets(groups, box, 0);
        let previous = -Infinity;
        for (const { id, bounds } of groups) {
            const [x, y, z] = full.get(id)!;
            expect(Math.abs(x) + Math.abs(z)).toBe(0);
            expect(bounds.min[1] + y).toBeGreaterThan(previous);
            previous = bounds.max[1] + y;
            expect(half.get(id)![1]).toBeCloseTo(y / 2, 12);
            expect(assembled.get(id)).toEqual([0, 0, 0]);
        }
    });
    it('uses the union of every face in an instance, body or fallback solid', () => {
        const face = (solidId: number, x: number, bodyId?: string, instanceId?: string) => ({
            solidId,
            bodyId,
            instanceId,
            positions: new Float32Array([x, 1, 2, x + 1, 3, 4])
        });
        const { groups, solidGroup } = collectExplodeGroups(
            [face(1, 2, 'a', 'one'), face(2, -4, 'b', 'one'), face(3, 6, 'a'), face(4, 0)],
            new Map([['one', 7]])
        );
        expect(groups.map((g) => g.id)).toEqual(['one', 'a', 'solid:4']);
        expect(solidGroup.get(2)).toBe('one');
        expect(groups[0]).toMatchObject({ order: 7, centroid: [-0.5, 2, 3], bounds: { min: [-4, 1, 2], max: [3, 3, 4] } });
    });
    it('projects all box corners onto the requested vector, including negative components', () => {
        for (const vector of [
            [1, 0, 0],
            [0, 1, 0],
            [0, 0, 1],
            [-1, 3, -2]
        ] as const) {
            const axis = normalizeExplodeDirection(vector)!;
            const offsets = planGroupedExplodeOffsets(groups, box, 1, vector);
            let previous = -Infinity;
            for (const g of groups) {
                const delta = offsets.get(g.id)!;
                const center = delta.reduce((s, v, i) => s + v * axis[i], 0);
                const half = g.bounds.max.reduce((s, v, i) => s + v * Math.abs(axis[i]), 0);
                expect(center - half).toBeGreaterThan(previous);
                previous = center + half;
                delta.forEach((v, i) => expect(v).toBeCloseTo(center * axis[i], 10));
            }
        }
        expect(normalizeExplodeDirection([0, 0, 0])).toBeUndefined();
        expect(normalizeExplodeDirection([NaN, 2, 3])).toBeUndefined();
    });
    it('preserves clear radial positions and resolves chains of crowded groups in a sparse assembly', () => {
        const unit = (x: number, i: number) => ({
            id: String(i),
            order: i,
            centroid: [x, 0, 0] as ExplodePoint3D,
            bounds: { min: [x - 1, -1, -1], max: [x + 1, 1, 1] }
        });
        const clear = [-4, 4].map(unit);
        const radial = planGroupedExplodeOffsets(clear, box, 1);
        expect(radial.get('0')).toEqual(explodeOffset(clear[0].centroid, [0, 0, 0], explodeBoxCenterDiagonal(box).diagonal, 1));
        const crowded = [-4, 1, 1.2, 1.5, 3.1].map(unit);
        const full = planGroupedExplodeOffsets(crowded, box, 1);
        for (const a of crowded)
            for (const b of crowded.slice(a.order + 1)) {
                expect(
                    a.bounds.max.some(
                        (v, i) =>
                            v + full.get(a.id)![i] < b.bounds.min[i] + full.get(b.id)![i] ||
                            b.bounds.max[i] + full.get(b.id)![i] < a.bounds.min[i] + full.get(a.id)![i]
                    )
                ).toBe(true);
            }
    });
});
