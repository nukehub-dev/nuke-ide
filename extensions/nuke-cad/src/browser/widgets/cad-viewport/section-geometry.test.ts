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
import { sectionDistanceTolerance, sectionPlaneFromBox, type SectionPlane } from '../../viewer-core/section-plane';
import {
    RetainedBoundsCache,
    classifySectionBounds,
    clipSectionSegment,
    createRetainedSegment,
    createSectionClip,
    createSectionHitFilter,
    emptySectionBounds,
    isPointRetained,
    retainedMeshBounds,
    retainedPolylineBounds,
    retainedTriangleBounds,
    sectionClipFromState,
    sectionClipKey
} from './section-geometry';

const BOX = { min: [-1, -1, -2], max: [1, 1, 2] };
const TOLERANCE = sectionDistanceTolerance(BOX);

function zClip(flip = false, fraction = 0.5): ReturnType<typeof createSectionClip> {
    const plane = sectionPlaneFromBox({ axis: 'z', flip, fraction }, BOX);
    return createSectionClip(plane, TOLERANCE);
}

function translationMatrix(x: number, y: number, z: number): number[] {
    return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
}

describe('section-geometry', () => {
    describe('clip state', () => {
        it('derives the same plane and tolerance as the draw path', () => {
            const section = { axis: 'z' as const, flip: false, fraction: 0.5 };
            const plane = sectionPlaneFromBox(section, BOX);
            const clip = sectionClipFromState(section, BOX);
            expect(clip).toEqual({ plane, tolerance: TOLERANCE });
            expect(sectionClipFromState(undefined, BOX)).toBeUndefined();
        });

        it('builds a cache key that tracks axis, flip, fraction and bounding box', () => {
            const base = sectionClipKey({ axis: 'z', flip: false, fraction: 0.5 }, BOX);
            expect(sectionClipKey(undefined, BOX)).toBe('off');
            expect(sectionClipKey({ axis: 'x', flip: false, fraction: 0.5 }, BOX)).not.toBe(base);
            expect(sectionClipKey({ axis: 'z', flip: true, fraction: 0.5 }, BOX)).not.toBe(base);
            expect(sectionClipKey({ axis: 'z', flip: false, fraction: 0.25 }, BOX)).not.toBe(base);
            expect(sectionClipKey({ axis: 'z', flip: false, fraction: 0.5 }, { min: [-2, -1, -2], max: [1, 1, 2] })).not.toBe(base);
            expect(sectionClipKey({ axis: 'z', flip: false, fraction: 0.5 }, BOX)).toBe(base);
        });
    });

    describe('retained point inclusion', () => {
        it('keeps positive signed distance and rejects non-finite points', () => {
            const clip = zClip();
            expect(isPointRetained(clip, 0, 0, -1)).toBe(true);
            expect(isPointRetained(clip, 0, 0, 0)).toBe(true);
            expect(isPointRetained(clip, 0, 0, 1)).toBe(false);
            expect(isPointRetained(clip, NaN, 0, 0)).toBe(false);
            expect(isPointRetained(clip, 0, Infinity, 0)).toBe(false);
        });

        it('keeps points in the tolerance band on the clipped side (grazing)', () => {
            const clip = zClip();
            expect(isPointRetained(clip, 0, 0, TOLERANCE * 0.5)).toBe(true);
            expect(isPointRetained(clip, 0, 0, TOLERANCE * 2)).toBe(false);
        });

        it('supports X/Y/Z, both orientations and offsets 0/0.5/1', () => {
            for (const axis of ['x', 'y', 'z'] as const) {
                for (const fraction of [0, 0.5, 1]) {
                    for (const flip of [false, true]) {
                        const section = { axis, flip, fraction };
                        const clip = createSectionClip(sectionPlaneFromBox(section, BOX), TOLERANCE);
                        const offset =
                            axis === 'x' ? BOX.min[0] + fraction * 2 : axis === 'y' ? BOX.min[1] + fraction * 2 : BOX.min[2] + fraction * 4;
                        const point = (coordinate: number): [number, number, number] =>
                            axis === 'x' ? [coordinate, 0, 0] : axis === 'y' ? [0, coordinate, 0] : [0, 0, coordinate];
                        const below = point(offset - 0.25);
                        const above = point(offset + 0.25);
                        const retained = flip ? above : below;
                        const clipped = flip ? below : above;
                        expect(isPointRetained(clip, retained[0], retained[1], retained[2])).toBe(true);
                        expect(isPointRetained(clip, clipped[0], clipped[1], clipped[2])).toBe(false);
                        const onPlane = point(offset);
                        expect(isPointRetained(clip, onPlane[0], onPlane[1], onPlane[2])).toBe(true);
                    }
                }
            }
        });
    });

    describe('segment clipping', () => {
        it('returns retained segments unchanged', () => {
            const clip = zClip();
            const result = clipSectionSegment(clip, 0, 0, -2, 1, 0, -1);
            expect(result).toEqual({
                start: [0, 0, -2],
                end: [1, 0, -1],
                startCut: false,
                endCut: false,
                clipped: false
            });
        });

        it('returns undefined for fully clipped or non-finite segments', () => {
            const clip = zClip();
            expect(clipSectionSegment(clip, 0, 0, 1, 1, 0, 2)).toBeUndefined();
            expect(clipSectionSegment(clip, NaN, 0, -1, 1, 0, -1)).toBeUndefined();
            expect(clipSectionSegment(clip, 0, 0, -1, 1, 0, Infinity)).toBeUndefined();
        });

        it('clips a retained-to-clipped segment up to the plane intersection', () => {
            const clip = zClip();
            const result = clipSectionSegment(clip, 0, 0, -1, 0, 0, 1);
            expect(result?.start).toEqual([0, 0, -1]);
            expect(result?.end).toEqual([0, 0, 0]);
            expect(result?.startCut).toBe(false);
            expect(result?.endCut).toBe(true);
            expect(result?.clipped).toBe(true);
        });

        it('clips a clipped-to-retained segment from the plane intersection', () => {
            const clip = zClip();
            const result = clipSectionSegment(clip, 0, 0, 1, 2, 0, -1);
            expect(result?.start).toEqual([1, 0, 0]);
            expect(result?.startCut).toBe(true);
            expect(result?.end).toEqual([2, 0, -1]);
            expect(result?.endCut).toBe(false);
            expect(result?.clipped).toBe(true);
        });

        it('does not invent an interior cut endpoint when the retained endpoint lies on the plane', () => {
            const clip = zClip();
            const result = clipSectionSegment(clip, 0, 0, 0, 0, 0, 1);
            expect(result?.start).toEqual([0, 0, 0]);
            expect(result?.end).toEqual([0, 0, 0]);
            expect(result?.startCut).toBe(false);
            expect(result?.endCut).toBe(false);
            expect(result?.clipped).toBe(true);
        });

        it('handles coplanar and grazing segments within tolerance', () => {
            const clip = zClip();
            expect(clipSectionSegment(clip, -1, 0, 0, 1, 0, 0)?.clipped).toBe(false);
            const grazing = clipSectionSegment(clip, 0, 0, TOLERANCE * 0.4, 1, 0, TOLERANCE * 0.6);
            expect(grazing?.clipped).toBe(false);
            expect(grazing?.endCut).toBe(false);
            const grazingBeyond = clipSectionSegment(clip, 0, 0, -1, 0, 0, TOLERANCE * 2);
            expect(grazingBeyond?.end).toEqual([0, 0, 0]);
            expect(grazingBeyond?.endCut).toBe(true);
        });

        it('reuses an out segment buffer', () => {
            const clip = zClip();
            const out = createRetainedSegment();
            const result = clipSectionSegment(clip, 0, 0, -1, 0, 0, 1, out);
            expect(result).toBe(out);
            expect(out.end).toEqual([0, 0, 0]);
        });
    });

    describe('retained triangle bounds', () => {
        it('returns exact bounds for a fully retained triangle', () => {
            const clip = zClip();
            const bounds = retainedTriangleBounds(clip, [0, 0, -2], [2, 0, -1], [0, 3, -1]);
            expect(bounds).toEqual({ min: [0, 0, -2], max: [2, 3, -1] });
        });

        it('returns undefined for a fully clipped or non-finite triangle', () => {
            const clip = zClip();
            expect(retainedTriangleBounds(clip, [0, 0, 1], [2, 0, 2], [0, 3, 2])).toBeUndefined();
            expect(retainedTriangleBounds(clip, [NaN, 0, -1], [2, 0, -1], [0, 3, -1])).toBeUndefined();
        });

        it('includes cut intersections when one vertex is retained', () => {
            const clip = zClip();
            const bounds = retainedTriangleBounds(clip, [0, 0, -1], [2, 0, 1], [0, 2, 1]);
            expect(bounds).toEqual({ min: [0, 0, -1], max: [1, 1, 0] });
        });

        it('includes cut intersections when two vertices are retained', () => {
            const clip = zClip();
            const bounds = retainedTriangleBounds(clip, [0, 0, -1], [2, 0, -1], [4, 2, 1]);
            expect(bounds).toEqual({ min: [0, 0, -1], max: [3, 1, 0] });
        });

        it('keeps coplanar and grazing triangles', () => {
            const clip = zClip();
            expect(retainedTriangleBounds(clip, [0, 0, 0], [1, 0, 0], [0, 1, 0])).toEqual({
                min: [0, 0, 0],
                max: [1, 1, 0]
            });
            expect(retainedTriangleBounds(clip, [0, 0, TOLERANCE * 0.4], [1, 0, TOLERANCE * 0.5], [0, 1, TOLERANCE * 0.4])).toBeDefined();
            expect(retainedTriangleBounds(clip, [0, 0, TOLERANCE * 2], [1, 0, TOLERANCE * 2], [0, 1, TOLERANCE * 2])).toBeUndefined();
        });

        it('writes into the supplied bounds object', () => {
            const clip = zClip();
            const out = emptySectionBounds();
            const bounds = retainedTriangleBounds(clip, [0, 0, -2], [2, 0, -1], [0, 3, -1], out);
            expect(bounds).toBe(out);
            expect(out.min).toEqual([0, 0, -2]);
            expect(out.max).toEqual([2, 3, -1]);
        });
    });

    describe('box broad-phase classification', () => {
        it('classifies retained, clipped and straddling boxes', () => {
            const clip = zClip();
            expect(classifySectionBounds(clip, [-1, -1, -2], [1, 1, -1])).toBe('retained');
            expect(classifySectionBounds(clip, [-1, -1, 1], [1, 1, 2])).toBe('clipped');
            expect(classifySectionBounds(clip, [-1, -1, -1], [1, 1, 1])).toBe('straddling');
        });

        it('never culls thin parts that touch or cross the plane', () => {
            const clip = zClip();
            const thinSpanning = classifySectionBounds(clip, [-1000, -1000, -TOLERANCE * 2], [1000, 1000, TOLERANCE * 2]);
            expect(thinSpanning).toBe('straddling');
            // A thin layer just behind the plane within the tolerance band is retained, not culled.
            const thinGrazing = classifySectionBounds(clip, [-1000, -1000, TOLERANCE * 0.5], [1000, 1000, TOLERANCE * 0.6]);
            expect(thinGrazing).toBe('retained');
            // A thin part beyond the tolerance is clipped.
            const thinClipped = classifySectionBounds(clip, [-1000, -1000, TOLERANCE * 2], [1000, 1000, TOLERANCE * 3]);
            expect(thinClipped).toBe('clipped');
        });

        it('tracks orientation and axes', () => {
            const lower = zClip(false);
            const upper = zClip(true);
            expect(classifySectionBounds(lower, [-1, -1, -2], [1, 1, -1])).toBe('retained');
            expect(classifySectionBounds(upper, [-1, -1, -2], [1, 1, -1])).toBe('clipped');
            expect(classifySectionBounds(upper, [-1, -1, 1], [1, 1, 2])).toBe('retained');
            const xPlane: SectionPlane = { normal: [-1, 0, 0], constant: 0 };
            const xClip = createSectionClip(xPlane, TOLERANCE);
            expect(classifySectionBounds(xClip, [-2, -1, -1], [-1, 1, 1])).toBe('retained');
            expect(classifySectionBounds(xClip, [1, -1, -1], [2, 1, 1])).toBe('clipped');
            const yPlane: SectionPlane = { normal: [0, 1, 0], constant: 0 };
            const yClip = createSectionClip(yPlane, TOLERANCE);
            expect(classifySectionBounds(yClip, [-1, 1, -1], [1, 2, 1])).toBe('retained');
            expect(classifySectionBounds(yClip, [-1, -2, -1], [1, -1, 1])).toBe('clipped');
        });

        it('refines rather than culling non-finite bounds', () => {
            const clip = zClip();
            expect(classifySectionBounds(clip, [NaN, 0, 0], [1, 1, 1])).toBe('straddling');
        });
    });

    describe('retained mesh and polyline bounds', () => {
        const quadPositions = new Float32Array([0, 0, -1, 4, 0, -1, 4, 0, 1, 0, 0, 1]);
        const quadIndices = new Uint16Array([0, 1, 2, 0, 2, 3]);

        it('refines crossing meshes against retained triangles and cut intersections', () => {
            const clip = zClip();
            expect(retainedMeshBounds(clip, quadPositions, quadIndices)).toEqual({
                min: [0, 0, -1],
                max: [4, 0, 0]
            });
        });

        it('supports non-indexed meshes with the same triangles', () => {
            const clip = zClip();
            const nonIndexed = new Float32Array([0, 0, -1, 4, 0, -1, 4, 0, 1, 0, 0, -1, 4, 0, 1, 0, 0, 1]);
            expect(retainedMeshBounds(clip, nonIndexed)).toEqual({
                min: [0, 0, -1],
                max: [4, 0, 0]
            });
        });

        it('returns undefined when every triangle is clipped', () => {
            const clip = zClip();
            expect(retainedMeshBounds(clip, quadPositions, quadIndices, translationMatrix(0, 0, 10))).toBeUndefined();
        });

        it('applies transformed occurrence matrices to one shared source mesh', () => {
            const clip = zClip();
            const first = retainedMeshBounds(clip, quadPositions, quadIndices, translationMatrix(10, 2, 0));
            const second = retainedMeshBounds(clip, quadPositions, quadIndices, translationMatrix(-6, -3, -2));
            expect(first).toEqual({ min: [10, 2, -1], max: [14, 2, 0] });
            // Second occurrence moves below the cut, so its full local extent is retained.
            expect(second).toEqual({ min: [-6, -3, -3], max: [-2, -3, -1] });
        });

        it('handles rotated occurrence matrices', () => {
            const clip = zClip();
            // Rotate +90° about Z: local (x, 0, z) maps to (0, x, z).
            const rotationZ90 = [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
            expect(retainedMeshBounds(clip, quadPositions, quadIndices, rotationZ90)).toEqual({
                min: [0, 0, -1],
                max: [0, 4, 0]
            });
        });

        it('handles nonuniform scale and translation together', () => {
            const clip = zClip();
            const triangle = new Float32Array([0, 0, -1, 1, 0, -1, 0, 1, -1]);
            const matrix = [2, 0, 0, 0, 0, 3, 0, 0, 0, 0, 1, 0, 3, 4, -2, 1];
            expect(retainedMeshBounds(clip, triangle, undefined, matrix)).toEqual({
                min: [3, 4, -3],
                max: [5, 7, -3]
            });
        });

        it('reuses an out bounds sink', () => {
            const clip = zClip();
            const out = emptySectionBounds();
            const bounds = retainedMeshBounds(clip, quadPositions, quadIndices, translationMatrix(1, 0, 0), out);
            expect(bounds).toBe(out);
            expect(out.min).toEqual([1, 0, -1]);
        });

        it('clips curved-edge polylines segment by segment', () => {
            const clip = zClip();
            const polyline = new Float32Array([0, 0, 1, 2, 0, -1, 4, 0, -1]);
            expect(retainedPolylineBounds(clip, polyline)).toEqual({
                min: [1, 0, -1],
                max: [4, 0, 0]
            });
        });

        it('applies the transform to polyline occurrences', () => {
            const clip = zClip();
            const polyline = new Float32Array([0, 0, 1, 2, 0, -1, 4, 0, -1]);
            const translated = retainedPolylineBounds(clip, polyline, translationMatrix(10, 5, 0));
            expect(translated).toEqual({ min: [11, 5, -1], max: [14, 5, 0] });
            expect(retainedPolylineBounds(clip, polyline, translationMatrix(0, 0, 10))).toBeUndefined();
        });

        it('clips closed polylines including the wrap segment', () => {
            const clip = zClip();
            const square = new Float32Array([-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1]);
            expect(retainedPolylineBounds(clip, square, undefined, true)).toEqual({
                min: [-1, 0, -1],
                max: [1, 0, 0]
            });
        });
    });

    describe('section hit filter', () => {
        it('exposes a retained point predicate and clipped segment fallback', () => {
            const filter = createSectionHitFilter(zClip());
            expect(filter.acceptsPoint({ x: 0, y: 0, z: -1 })).toBe(true);
            expect(filter.acceptsPoint({ x: 0, y: 0, z: 1 })).toBe(false);
            expect(filter.acceptsPoint({ x: NaN, y: 0, z: -1 })).toBe(false);
            const clipped = filter.clipSegment({ x: 0, y: 0, z: -1 }, { x: 0, y: 0, z: 1 });
            expect(clipped).toEqual({
                start: { x: 0, y: 0, z: -1 },
                end: { x: 0, y: 0, z: 0 }
            });
            expect(filter.clipSegment({ x: 0, y: 0, z: 1 }, { x: 0, y: 0, z: 2 })).toBeUndefined();
        });
    });

    describe('retained bounds cache', () => {
        it('reuses entries only for matching geometry, section and pose keys', () => {
            const cache = new RetainedBoundsCache();
            const owner = {};
            const geometry = {};
            let computes = 0;
            const compute = () => {
                computes += 1;
                return { min: [0, 0, 0] as [number, number, number], max: [1, 1, 1] as [number, number, number] };
            };
            const first = cache.getOrCompute(owner, geometry, 'z|keep|0.5', 'pose-1', compute);
            expect(computes).toBe(1);
            expect(cache.getOrCompute(owner, geometry, 'z|keep|0.5', 'pose-1', compute)).toBe(first);
            expect(computes).toBe(1);
            cache.getOrCompute(owner, geometry, 'z|flip|0.5', 'pose-1', compute);
            expect(computes).toBe(2);
            cache.getOrCompute(owner, geometry, 'z|keep|0.5', 'pose-2', compute);
            expect(computes).toBe(3);
            cache.getOrCompute(owner, {}, 'z|keep|0.5', 'pose-1', compute);
            expect(computes).toBe(4);
            cache.getOrCompute({}, geometry, 'z|keep|0.5', 'pose-1', compute);
            expect(computes).toBe(5);
            cache.clear();
            cache.getOrCompute(owner, geometry, 'z|keep|0.5', 'pose-1', compute);
            expect(computes).toBe(6);
        });

        it('caches fully clipped undefined results as hits', () => {
            const cache = new RetainedBoundsCache();
            const owner = {};
            const geometry = {};
            let computes = 0;
            const compute = () => {
                computes += 1;
                return undefined;
            };
            expect(cache.getOrCompute(owner, geometry, 'key', 'pose', compute)).toBeUndefined();
            expect(cache.getOrCompute(owner, geometry, 'key', 'pose', compute)).toBeUndefined();
            expect(computes).toBe(1);
        });
    });
});
