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
 * Tests for the shared orbit-controls fit math (no DOM, no controls
 * instance): bound centers, bounding-sphere radii, and fit distances.
 */

import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
    boundsCenter,
    boundsRadius,
    createCoalescedChangeNotifier,
    fitDistanceForBounds,
    fitDistanceForRadius,
    ORBIT_DAMPING_FACTOR,
    ORBIT_FIT_FACTOR,
    ORBIT_FIT_MARGIN,
    ORBIT_MIN_DISTANCE,
    ORBIT_POSE_EPSILON,
    orbitPosesEqual,
    projectBoundsToNdc,
    STANDARD_VIEW_DIRECTIONS,
    standardViewDirection,
    type BoundsCorner,
    type FitBoundsOptions,
    type OrbitControlsPose
} from './orbit-controls';

describe('boundsCenter', () => {
    it('returns the midpoint of each axis', () => {
        expect(boundsCenter([0, -2, 4], [2, 6, 8])).toEqual([1, 2, 6]);
    });

    it('collapses degenerate bounds to the shared point', () => {
        expect(boundsCenter([3, 3, 3], [3, 3, 3])).toEqual([3, 3, 3]);
    });
});

describe('boundsRadius', () => {
    it('returns half the diagonal length', () => {
        expect(boundsRadius([0, 0, 0], [2, 0, 0])).toBeCloseTo(1, 12);
        expect(boundsRadius([-1, -1, -1], [1, 1, 1])).toBeCloseTo(Math.sqrt(3), 12);
    });

    it('returns zero for degenerate bounds', () => {
        expect(boundsRadius([5, 5, 5], [5, 5, 5])).toBe(0);
    });
});

describe('fitDistanceForRadius', () => {
    it('scales the radius by the fit factor', () => {
        expect(fitDistanceForRadius(10)).toBeCloseTo(10 * ORBIT_FIT_FACTOR, 12);
    });

    it('floors zero and negative radii at the minimum distance', () => {
        expect(fitDistanceForRadius(0)).toBe(ORBIT_MIN_DISTANCE);
        expect(fitDistanceForRadius(-4)).toBe(ORBIT_MIN_DISTANCE);
    });

    it('floors non-finite radii at the minimum distance', () => {
        expect(fitDistanceForRadius(NaN)).toBe(ORBIT_MIN_DISTANCE);
        expect(fitDistanceForRadius(Infinity)).toBe(ORBIT_MIN_DISTANCE);
    });

    it('keeps the legacy distance at aspect >= 1 (vertical FOV stays limiting)', () => {
        expect(fitDistanceForRadius(10, 1)).toBeCloseTo(22, 12);
        expect(fitDistanceForRadius(10, 2.5)).toBeCloseTo(22, 12);
    });

    it('grows the distance when a narrow aspect makes the horizontal FOV limiting', () => {
        // tan-preserved fill: aspect 0.5 at 45deg vertical -> radius 10 needs ~40.45.
        expect(fitDistanceForRadius(10, 0.5)).toBeCloseTo(40.44749683231337, 8);
        expect(fitDistanceForRadius(10, 0.25)).toBeGreaterThan(fitDistanceForRadius(10, 0.5));
        expect(fitDistanceForRadius(10, 0.5)).toBeGreaterThan(fitDistanceForRadius(10, 1));
    });

    it('falls back to the legacy distance for unusable aspect/FOV inputs', () => {
        expect(fitDistanceForRadius(10, 0)).toBeCloseTo(22, 12);
        expect(fitDistanceForRadius(10, NaN)).toBeCloseTo(22, 12);
        expect(fitDistanceForRadius(10, 0.5, 0)).toBeCloseTo(22, 12);
        expect(fitDistanceForRadius(10, 0.5, 180)).toBeCloseTo(22, 12);
    });
});

function normalized(direction: BoundsCorner): [number, number, number] {
    const length = Math.hypot(direction[0], direction[1], direction[2]);
    return [direction[0] / length, direction[1] / length, direction[2] / length];
}

function boxCorners(min: BoundsCorner, max: BoundsCorner): BoundsCorner[] {
    const corners: BoundsCorner[] = [];
    for (const x of [min[0], max[0]]) {
        for (const y of [min[1], max[1]]) {
            for (const z of [min[2], max[2]]) {
                corners.push([x, y, z]);
            }
        }
    }
    return corners;
}

function makeFitCamera(
    min: BoundsCorner,
    max: BoundsCorner,
    direction: BoundsCorner,
    distance: number,
    aspect: number,
    fovDegrees = 45
): THREE.PerspectiveCamera {
    const center = boundsCenter(min, max);
    const dir = normalized(direction);
    const camera = new THREE.PerspectiveCamera(fovDegrees, aspect, 0.01, 1e9);
    camera.position.set(center[0] + dir[0] * distance, center[1] + dir[1] * distance, center[2] + dir[2] * distance);
    camera.lookAt(center[0], center[1], center[2]);
    camera.updateMatrixWorld(true);
    camera.updateProjectionMatrix();
    return camera;
}

function projectedBounds(
    camera: THREE.PerspectiveCamera,
    points: readonly BoundsCorner[]
): { minX: number; maxX: number; minY: number; maxY: number } {
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const point of points) {
        const projected = new THREE.Vector3(point[0], point[1], point[2]).project(camera);
        minX = Math.min(minX, projected.x);
        maxX = Math.max(maxX, projected.x);
        minY = Math.min(minY, projected.y);
        maxY = Math.max(maxY, projected.y);
    }
    return { minX, maxX, minY, maxY };
}

function expectInsideSafeArea(bounds: ReturnType<typeof projectedBounds>, options: FitBoundsOptions = {}): void {
    const margin = options.margin ?? ORBIT_FIT_MARGIN;
    const left = Math.min(0.45, Math.max(0, options.insets?.left ?? 0)) + margin;
    const right = Math.min(0.45, Math.max(0, options.insets?.right ?? 0)) + margin;
    const top = Math.min(0.45, Math.max(0, options.insets?.top ?? 0)) + margin;
    const bottom = Math.min(0.45, Math.max(0, options.insets?.bottom ?? 0)) + margin;
    expect(bounds.minX).toBeGreaterThanOrEqual(-1 + 2 * left - 1e-5);
    expect(bounds.maxX).toBeLessThanOrEqual(1 - 2 * right + 1e-5);
    expect(bounds.minY).toBeGreaterThanOrEqual(-1 + 2 * bottom - 1e-5);
    expect(bounds.maxY).toBeLessThanOrEqual(1 - 2 * top + 1e-5);
}

describe('fitDistanceForBounds projected-corner fitting', () => {
    it('fits all eight box corners where the legacy sphere factor crops them', () => {
        const min: BoundsCorner = [-1, -1, -1];
        const max: BoundsCorner = [1, 1, 1];
        const direction: BoundsCorner = [1, 1, 1];
        const legacy = fitDistanceForRadius(boundsRadius(min, max), 1, 45);
        const legacyBounds = projectedBounds(makeFitCamera(min, max, direction, legacy, 1), boxCorners(min, max));
        expect(Math.max(Math.abs(legacyBounds.minX), Math.abs(legacyBounds.maxX))).toBeGreaterThan(1);

        const options: FitBoundsOptions = { aspect: 1, fovDegrees: 45, margin: 0.05 };
        const distance = fitDistanceForBounds(min, max, direction, options);
        const fitted = projectedBounds(makeFitCamera(min, max, direction, distance, 1), boxCorners(min, max));
        expectInsideSafeArea(fitted, options);
        expect(distance).toBeGreaterThan(legacy);
    });

    it('fits every corner across view directions and aspect ratios including narrow panes', () => {
        const min: BoundsCorner = [-2, -0.5, 1];
        const max: BoundsCorner = [4, 2.5, 3];
        const directions: BoundsCorner[] = [
            [1, 1, 1],
            [1, 0, 0],
            [0, 0, 1],
            [0.2, 2, -0.4],
            [-1, -0.5, 2]
        ];
        for (const aspect of [0.4, 0.7, 1, 1.6]) {
            for (const direction of directions) {
                const options: FitBoundsOptions = { aspect, fovDegrees: 45, margin: 0.06 };
                const distance = fitDistanceForBounds(min, max, direction, options);
                const camera = makeFitCamera(min, max, direction, distance, aspect);
                expectInsideSafeArea(projectedBounds(camera, boxCorners(min, max)), options);
            }
        }
        const wide = fitDistanceForBounds(min, max, [1, 2, 3], { aspect: 1.6, margin: 0.06 });
        const narrow = fitDistanceForBounds(min, max, [1, 2, 3], { aspect: 0.4, margin: 0.06 });
        expect(narrow).toBeGreaterThan(wide);
    });

    it('respects overlay insets and the margin on the asymmetric sides', () => {
        const min: BoundsCorner = [-1, -2, -1];
        const max: BoundsCorner = [2, 1, 1.5];
        const options: FitBoundsOptions = {
            aspect: 700 / 600,
            fovDegrees: 45,
            margin: 0.04,
            insets: { left: 0.02, right: 0.03, top: 0.02, bottom: 0.12 }
        };
        const direction: BoundsCorner = [1, 0.8, 1.2];
        const distance = fitDistanceForBounds(min, max, direction, options);
        const camera = makeFitCamera(min, max, direction, distance, options.aspect!);
        const bounds = projectedBounds(camera, boxCorners(min, max));
        expectInsideSafeArea(bounds, options);
        // The bottom toolbar inset leaves extra room below the object.
        expect(bounds.minY).toBeGreaterThan(-0.75);
    });

    it('encloses a curved toroidal surface bounded by its box', () => {
        const major = 2.5;
        const minor = 0.8;
        const points: BoundsCorner[] = [];
        for (let majorIndex = 0; majorIndex < 36; majorIndex++) {
            const majorAngle = (majorIndex * 2 * Math.PI) / 36;
            for (let minorIndex = 0; minorIndex < 24; minorIndex++) {
                const minorAngle = (minorIndex * 2 * Math.PI) / 24;
                const radius = major + minor * Math.cos(minorAngle);
                points.push([radius * Math.cos(majorAngle), minor * Math.sin(minorAngle), radius * Math.sin(majorAngle)]);
            }
        }
        const min: BoundsCorner = [
            Math.min(...points.map((point) => point[0])),
            Math.min(...points.map((point) => point[1])),
            Math.min(...points.map((point) => point[2]))
        ];
        const max: BoundsCorner = [
            Math.max(...points.map((point) => point[0])),
            Math.max(...points.map((point) => point[1])),
            Math.max(...points.map((point) => point[2]))
        ];
        const options: FitBoundsOptions = {
            aspect: 700 / 600,
            fovDegrees: 45,
            margin: 0.05,
            insets: { bottom: 0.08 }
        };
        const direction: BoundsCorner = [1, 0.7, 1.1];
        const distance = fitDistanceForBounds(min, max, direction, options);
        const camera = makeFitCamera(min, max, direction, distance, options.aspect!);
        expectInsideSafeArea(projectedBounds(camera, points), options);
        const projected = projectBoundsToNdc(min, max, direction, distance, options);
        const cameraBounds = projectedBounds(camera, boxCorners(min, max));
        expect(projected.minX).toBeCloseTo(cameraBounds.minX, 5);
        expect(projected.maxY).toBeCloseTo(cameraBounds.maxY, 5);
    });

    it('returns finite positive distances for degenerate or invalid inputs', () => {
        const point: BoundsCorner = [3, 4, 5];
        expect(fitDistanceForBounds(point, point, [1, 1, 1])).toBeGreaterThan(0);
        expect(fitDistanceForBounds(point, point, [0, 0, 0])).toBeGreaterThan(0);
        expect(Number.isFinite(fitDistanceForBounds([0, 0, 0], [1, 1, 1], [1, 1, 1], { aspect: 0 }))).toBe(true);
        expect(Number.isFinite(fitDistanceForBounds([0, 0, 0], [1, 1, 1], [1, 1, 1], { margin: Number.NaN }))).toBe(true);
        expect(fitDistanceForBounds([NaN, 0, 0], [1, 1, 1], [1, 1, 1])).toBeGreaterThan(0);
        expect(ORBIT_FIT_MARGIN).toBeGreaterThan(0);
    });
});

describe('orbitPosesEqual', () => {
    const fitted: OrbitControlsPose = { position: [10, 10, 10], target: [1, 2, 3], up: [0, 1, 0] };

    it('matches identical poses', () => {
        expect(orbitPosesEqual(fitted, { position: [10, 10, 10], target: [1, 2, 3] })).toBe(true);
    });

    it('tolerates drift within the relative epsilon and rejects drift beyond it', () => {
        const drift = 10 * ORBIT_POSE_EPSILON * 0.5;
        expect(orbitPosesEqual(fitted, { position: [10 + drift, 10, 10], target: [1, 2, 3] })).toBe(true);
        expect(orbitPosesEqual(fitted, { position: [10 + drift * 10, 10, 10], target: [1, 2, 3] })).toBe(false);
    });

    it('scales the tolerance with coordinate magnitude', () => {
        const large: OrbitControlsPose = { position: [1e6, 0, 0], target: [0, 0, 0] };
        // 0.5 absolute is within 1e-6 relative of 1e6; the same drift at unit scale is not.
        expect(orbitPosesEqual(large, { position: [1e6 + 0.5, 0, 0], target: [0, 0, 0] })).toBe(true);
        expect(orbitPosesEqual(fitted, { position: [10.5, 10, 10], target: [1, 2, 3] })).toBe(false);
    });

    it('rejects target movement even when the position is unchanged (pan)', () => {
        expect(orbitPosesEqual(fitted, { position: [10, 10, 10], target: [1, 2, 3.5] })).toBe(false);
    });

    it('never matches non-finite components or an unusable epsilon', () => {
        expect(orbitPosesEqual(fitted, { position: [NaN, 10, 10], target: [1, 2, 3] })).toBe(false);
        expect(orbitPosesEqual(fitted, fitted, NaN)).toBe(false);
        expect(orbitPosesEqual(fitted, fitted, -1)).toBe(false);
    });

    it('honours a custom epsilon, including exact comparison at zero', () => {
        expect(orbitPosesEqual(fitted, { position: [11, 10, 10], target: [1, 2, 3] }, 0.2)).toBe(true);
        expect(orbitPosesEqual(fitted, { position: [10 + 1e-9, 10, 10], target: [1, 2, 3] }, 0)).toBe(false);
        expect(orbitPosesEqual(fitted, fitted, 0)).toBe(true);
    });
});

describe('standardViewDirection', () => {
    it('maps each standard view to its Y-up direction triple', () => {
        expect(standardViewDirection('iso')).toEqual([1, 1, 1]);
        expect(standardViewDirection('top')).toEqual([0, 1, 0]);
        expect(standardViewDirection('front')).toEqual([0, 0, 1]);
        expect(standardViewDirection('right')).toEqual([1, 0, 0]);
    });

    it('matches the directions record entry for entry', () => {
        for (const view of ['iso', 'top', 'front', 'right'] as const) {
            expect(standardViewDirection(view)).toEqual(STANDARD_VIEW_DIRECTIONS[view]);
        }
    });
});

describe('orbit damping', () => {
    it('pins an explicit damping factor (the orbit feel must not float with three defaults)', () => {
        expect(ORBIT_DAMPING_FACTOR).toBe(0.05);
    });
});

/** Synchronous frame stub: queued callbacks run on `flush`, like one animation frame. */
function stubFrame() {
    let nextId = 1;
    const queued = new Map<number, () => void>();
    return {
        requestAnimationFrame: (callback: () => void): number => {
            const id = nextId++;
            queued.set(id, callback);
            return id;
        },
        cancelAnimationFrame: (handle: number): void => {
            queued.delete(handle);
        },
        flush: (): void => {
            for (const [, callback] of [...queued]) {
                queued.clear();
                callback();
            }
        },
        get scheduledCount(): number {
            return queued.size;
        }
    };
}

describe('createCoalescedChangeNotifier', () => {
    it('collapses a burst of changes into one repaint per frame', () => {
        const frame = stubFrame();
        let calls = 0;
        const notifier = createCoalescedChangeNotifier(
            () => {
                calls++;
            },
            frame,
            () => false
        );
        notifier.notify();
        notifier.notify();
        notifier.notify();
        expect(notifier.pending).toBe(true);
        expect(frame.scheduledCount).toBe(1);
        frame.flush();
        expect(calls).toBe(1);
        expect(notifier.pending).toBe(false);
    });

    it('skips the repaint while the tab is hidden (camera state is already current)', () => {
        const frame = stubFrame();
        let calls = 0;
        const notifier = createCoalescedChangeNotifier(
            () => {
                calls++;
            },
            frame,
            () => true
        );
        notifier.notify();
        frame.flush();
        expect(calls).toBe(0);
        expect(notifier.pending).toBe(false);
    });

    it('cancels a scheduled repaint on dispose', () => {
        const frame = stubFrame();
        let calls = 0;
        const notifier = createCoalescedChangeNotifier(
            () => {
                calls++;
            },
            frame,
            () => false
        );
        notifier.notify();
        notifier.dispose();
        expect(notifier.pending).toBe(false);
        frame.flush();
        expect(calls).toBe(0);
    });
});
