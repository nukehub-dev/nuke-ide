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
    DEFAULT_CAMERA_FRAMING_MARGIN,
    frameBoundsForCamera,
    projectCameraPointToNdc,
    type CameraFramingInput,
    type FramingBounds,
    type Vec3Tuple
} from './camera-framing';

function corners(bounds: FramingBounds): Vec3Tuple[] {
    const { min, max } = bounds;
    const result: Vec3Tuple[] = [];
    for (let i = 0; i < 8; i++) {
        result.push([i & 1 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 4 ? max[2] : min[2]]);
    }
    return result;
}

function expectFramed(input: CameraFramingInput): {
    readonly distance: number;
    readonly maxAbsNdc: number;
    readonly allowed: number;
} {
    const result = frameBoundsForCamera(input);
    expect(result.ok).toBe(true);
    if (!result.ok) {
        throw new Error(result.error);
    }
    const margin = input.margin ?? DEFAULT_CAMERA_FRAMING_MARGIN;
    const allowed = 1 - 2 * margin;
    const zoom = input.zoom ?? 1;
    let maxAbsNdc = 0;
    for (const corner of corners(input.bounds)) {
        const projected = projectCameraPointToNdc(
            corner,
            { position: result.position, target: result.target, up: result.up },
            input.verticalFovDegrees,
            zoom,
            input.aspect
        );
        expect(projected).toBeDefined();
        if (projected === undefined) {
            continue;
        }
        expect(projected.depth).toBeGreaterThan(0);
        expect(Math.abs(projected.x)).toBeLessThanOrEqual(allowed + 1e-6);
        expect(Math.abs(projected.y)).toBeLessThanOrEqual(allowed + 1e-6);
        maxAbsNdc = Math.max(maxAbsNdc, Math.abs(projected.x), Math.abs(projected.y));
    }
    expect(maxAbsNdc).toBeGreaterThan(allowed - 1e-4);
    expect(result.margin).toBe(margin);
    return { distance: result.distance, maxAbsNdc, allowed };
}

describe('camera framing helper', () => {
    const base = {
        target: [0, 0, 0] as Vec3Tuple,
        direction: [1, -1, 1] as Vec3Tuple,
        up: [0, 0, 1] as Vec3Tuple,
        verticalFovDegrees: 45,
        zoom: 1
    };

    it('frames wide panes tightly inside the reserved margin', () => {
        const bounds: FramingBounds = { min: [-5, -2, -1], max: [5, 2, 1] };
        const result = frameBoundsForCamera({ ...base, bounds, aspect: 3 });
        expect(result.ok).toBe(true);
        if (!result.ok) {
            throw new Error(result.error);
        }
        const center: Vec3Tuple = [0, 0, 0];
        expect(result.target).toEqual(center);
        const direction = result.position.map((value, index) => value - center[index]) as unknown as Vec3Tuple;
        expect(direction[0] / result.distance).toBeCloseTo(1 / Math.sqrt(3), 8);
        expect(direction[1] / result.distance).toBeCloseTo(-1 / Math.sqrt(3), 8);
        expect(direction[2] / result.distance).toBeCloseTo(1 / Math.sqrt(3), 8);
        expectFramed({ ...base, bounds, aspect: 3 });
    });

    it('frames tall panes, off-center bounds, and preserves camera roll basis', () => {
        const bounds: FramingBounds = { min: [100, 50, -20], max: [110, 54, -18] };
        const wide = frameBoundsForCamera({ ...base, bounds, aspect: 0.4 });
        expect(wide.ok).toBe(true);
        if (!wide.ok) {
            throw new Error(wide.error);
        }
        expect(wide.target).toEqual([105, 52, -19]);
        expectFramed({ ...base, bounds, aspect: 0.4 });

        const tilted = {
            bounds,
            target: [0, 0, 0] as Vec3Tuple,
            direction: [2, 3, 4] as Vec3Tuple,
            up: [0.2, 1, 0.3] as Vec3Tuple,
            verticalFovDegrees: 35,
            aspect: 1.6
        };
        expectFramed(tilted);
    });

    it('frames deep, tiny, rotated, and exploded bounds', () => {
        expectFramed({
            ...base,
            bounds: { min: [-1, -1, -200], max: [1, 1, 200] },
            direction: [0, 0, 1],
            up: [0, 1, 0],
            aspect: 1.5
        });
        expectFramed({
            ...base,
            bounds: { min: [-5e-7, -2e-7, -1e-7], max: [5e-7, 2e-7, 1e-7] },
            aspect: 1.2
        });
        expectFramed({
            ...base,
            bounds: { min: [-40, -5, -8], max: [60, 12, 9] },
            direction: [0.3, -0.8, 0.5],
            up: [0.4, 0.5, 0.8],
            aspect: 2.4
        });
        expectFramed({
            ...base,
            bounds: { min: [-250, -80, -60], max: [310, 120, 90] },
            target: [0, 0, 0],
            aspect: 1.8
        });
    });

    it('accounts for camera zoom when computing the minimum distance', () => {
        const bounds: FramingBounds = { min: [-5, -2, -1], max: [5, 2, 1] };
        const normal = expectFramed({ ...base, bounds, aspect: 1.5, zoom: 1 });
        const zoomed = expectFramed({ ...base, bounds, aspect: 1.5, zoom: 2 });
        expect(zoomed.distance).toBeGreaterThan(normal.distance);
        expect(zoomed.maxAbsNdc).toBeCloseTo(normal.maxAbsNdc, 4);
    });

    it('respects near, far, and distance limits', () => {
        const bounds: FramingBounds = { min: [-1, -1, -1], max: [1, 1, 1] };
        const input: CameraFramingInput = { ...base, bounds, direction: [0, 0, 1], up: [0, 1, 0], aspect: 1, near: 10 };
        const nearResult = frameBoundsForCamera(input);
        expect(nearResult.ok).toBe(true);
        if (nearResult.ok) {
            const maxCorner = projectCameraPointToNdc([1, 1, 1], nearResult, input.verticalFovDegrees, 1, input.aspect);
            expect(maxCorner?.depth).toBeGreaterThanOrEqual(10 - 1e-6);
        }

        const farTooSmall = frameBoundsForCamera({ ...input, near: 0.1, far: 1 });
        expect(farTooSmall.ok).toBe(false);
        if (!farTooSmall.ok) {
            expect(farTooSmall.reason).toBe('invalid-clipping');
        }
        expect(frameBoundsForCamera({ ...input, near: 1, far: 0.5 }).ok).toBe(false);
        const capped = frameBoundsForCamera({ ...input, near: undefined, maxDistance: 0.5 });
        expect(capped.ok).toBe(false);
        if (!capped.ok) {
            expect(capped.reason).toBe('distance-limit');
        }
        const clampedMin = frameBoundsForCamera({ ...input, near: undefined, minDistance: 100 });
        expect(clampedMin.ok).toBe(true);
        if (clampedMin.ok) {
            expect(clampedMin.distance).toBe(100);
        }
    });

    it('guards empty, zero, extreme, invalid camera, collinear, and invalid optics inputs', () => {
        const bounds: FramingBounds = { min: [-1, -1, -1], max: [1, 1, 1] };
        const valid: CameraFramingInput = { ...base, bounds, aspect: 1 };
        expect(frameBoundsForCamera(undefined as unknown as CameraFramingInput)).toMatchObject({
            ok: false,
            reason: 'empty-bounds'
        });
        expect(frameBoundsForCamera({ ...valid, bounds: { min: [0, 0, 0], max: [0, 1, 1] } })).toMatchObject({
            ok: false,
            reason: 'invalid-bounds'
        });
        expect(frameBoundsForCamera({ ...valid, bounds: { min: [2, 0, 0], max: [1, 1, 1] } })).toMatchObject({
            ok: false,
            reason: 'invalid-bounds'
        });
        expect(frameBoundsForCamera({ ...valid, bounds: { min: [-1e20, -1, -1], max: [1, 1, 1] } })).toMatchObject({
            ok: false,
            reason: 'invalid-bounds'
        });
        expect(frameBoundsForCamera({ ...valid, direction: [0, 0, 0] })).toMatchObject({
            ok: false,
            reason: 'invalid-camera'
        });
        expect(frameBoundsForCamera({ ...valid, up: [0, 0, 0] })).toMatchObject({
            ok: false,
            reason: 'invalid-camera'
        });
        expect(frameBoundsForCamera({ ...valid, direction: [0, 0, 1], up: [0, 0, -2] })).toMatchObject({
            ok: false,
            reason: 'collinear-up'
        });
        expect(frameBoundsForCamera({ ...valid, verticalFovDegrees: 180 })).toMatchObject({ ok: false, reason: 'invalid-fov' });
        expect(frameBoundsForCamera({ ...valid, aspect: 0 })).toMatchObject({ ok: false, reason: 'invalid-aspect' });
        expect(frameBoundsForCamera({ ...valid, aspect: Number.NaN })).toMatchObject({ ok: false, reason: 'invalid-aspect' });
        expect(frameBoundsForCamera({ ...valid, zoom: -1 })).toMatchObject({ ok: false, reason: 'invalid-zoom' });
        expect(frameBoundsForCamera({ ...valid, margin: 0.6 })).toMatchObject({ ok: false, reason: 'invalid-margin' });
        expect(frameBoundsForCamera({ ...valid, near: Number.NaN })).toMatchObject({ ok: false, reason: 'invalid-clipping' });
    });

    it('projects world points into NDC and rejects points behind the camera or invalid poses', () => {
        const pose = { position: [0, 0, 10] as Vec3Tuple, target: [0, 0, 0] as Vec3Tuple, up: [0, 1, 0] as Vec3Tuple };
        expect(projectCameraPointToNdc([0, 0, 0], pose, 45, 1, 1)).toMatchObject({ x: 0, y: 0, depth: 10 });
        expect(projectCameraPointToNdc([10, 0, 0], pose, 45, 1, 2)).toMatchObject({ depth: 10 });
        const projected = projectCameraPointToNdc([10, 0, 0], pose, 45, 1, 2);
        expect(projected!.x).toBeCloseTo(10 / (10 * Math.tan(Math.PI / 8) * 2), 8);
        expect(projectCameraPointToNdc([0, 0, 20], pose, 45, 1, 1)).toBeUndefined();
        expect(projectCameraPointToNdc([0, 0, 0], { ...pose, up: [0, 0, 1] }, 45, 1, 1)).toBeUndefined();
        expect(projectCameraPointToNdc([Number.NaN, 0, 0], pose, 45, 1, 1)).toBeUndefined();
    });
});
