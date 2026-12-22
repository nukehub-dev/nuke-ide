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
    CAMERA_HISTORY_LIMIT,
    CAMERA_POSE_EPSILON,
    CameraHistory,
    PREVIOUS_VIEW_DISABLED_REASON,
    cameraPosesNearlyEqual,
    normalizeCameraPose,
    type CameraPose
} from './camera-history';

function pose(x: number, y = 0, z = 10): CameraPose {
    return {
        position: [x, y, z],
        target: [0, 0, 0],
        up: [0, 1, 0]
    };
}

describe('camera history', () => {
    it('rejects invalid poses when normalizing or capturing', () => {
        expect(normalizeCameraPose(undefined)).toBeUndefined();
        expect(normalizeCameraPose({ position: [0, 0, 10], target: [0, 0, 0], up: [0, 1, 0] })).toBeDefined();
        expect(normalizeCameraPose({ position: [Number.NaN, 0, 10], target: [0, 0, 0], up: [0, 1, 0] })).toBeUndefined();
        expect(normalizeCameraPose({ position: [Infinity, 0, 10], target: [0, 0, 0], up: [0, 1, 0] })).toBeUndefined();
        expect(normalizeCameraPose({ position: [0, 0, 10], target: [0, 0, 0], up: [0, 0, 0] })).toBeUndefined();
        expect(normalizeCameraPose({ position: [0, 0, 0], target: [0, 0, 0], up: [0, 1, 0] })).toBeUndefined();
        expect(normalizeCameraPose({ position: [1e20, 0, 10], target: [0, 0, 0], up: [0, 1, 0] })).toBeUndefined();
        expect(normalizeCameraPose({ position: [0, 0], target: [0, 0, 0], up: [0, 1, 0] })).toBeUndefined();

        const history = new CameraHistory();
        expect(history.capture({ position: [Number.NaN, 0, 10], target: [0, 0, 0], up: [0, 1, 0] })).toBe(false);
        expect(history.size).toBe(0);
        expect(history.canRestore).toBe(false);
        expect(history.previousDisabledReason).toBe(PREVIOUS_VIEW_DISABLED_REASON);
    });

    it('captures and pops previous poses without pushing the live pose back', () => {
        const history = new CameraHistory();
        expect(history.capture(pose(1))).toBe(true);
        expect(history.capture(pose(2))).toBe(true);
        expect(history.capture(pose(3))).toBe(true);
        expect(history.size).toBe(3);
        expect(history.previousDisabledReason).toBeUndefined();

        expect(history.previous()?.position).toEqual([3, 0, 10]);
        expect(history.previous()?.position).toEqual([2, 0, 10]);
        expect(history.previous()?.position).toEqual([1, 0, 10]);
        expect(history.size).toBe(0);
        expect(history.previous()).toBeUndefined();
        expect(history.previousDisabledReason).toBe(PREVIOUS_VIEW_DISABLED_REASON);
    });

    it('deduplicates nearly identical poses and keeps genuinely different poses', () => {
        const history = new CameraHistory();
        const first = pose(1, 2, 10);
        expect(history.capture(first)).toBe(true);
        expect(history.capture({ ...first, position: [1 + CAMERA_POSE_EPSILON / 2, 2, 10] })).toBe(false);
        expect(history.capture({ ...first, up: [0, 1 + 1e-9, 0] })).toBe(false);
        expect(history.size).toBe(1);
        expect(history.capture(pose(1.01, 2, 10))).toBe(true);
        expect(history.size).toBe(2);
        expect(cameraPosesNearlyEqual(first, pose(1, 2, 10))).toBe(true);
        expect(cameraPosesNearlyEqual(first, pose(1.01, 2, 10))).toBe(false);
        expect(cameraPosesNearlyEqual(first, { ...first, position: [Number.NaN, 0, 10] })).toBe(false);
    });

    it('skips invalid and no-op discontinuous moves but records successful moves once', () => {
        const history = new CameraHistory();
        const current = pose(1);
        expect(history.captureBeforeDiscontinuousMove(current, { ...current, position: [1 + 1e-9, 0, 10] })).toBe(false);
        expect(history.captureBeforeDiscontinuousMove(current, { ...current, up: [0, 0, 0] })).toBe(false);
        expect(history.captureBeforeDiscontinuousMove({ ...current, position: [0, 0, 0] }, pose(2))).toBe(false);
        expect(history.size).toBe(0);

        expect(history.captureBeforeDiscontinuousMove(current, pose(2))).toBe(true);
        expect(history.size).toBe(1);
        expect(history.peek()?.position).toEqual([1, 0, 10]);
        expect(history.captureBeforeDiscontinuousMove(pose(2))).toBe(true);
        expect(history.size).toBe(2);
    });

    it('caps the stack at ten poses and drops the oldest entry', () => {
        const history = new CameraHistory();
        for (let i = 0; i < 11; i++) {
            expect(history.capture(pose(i + 1))).toBe(true);
        }
        expect(CAMERA_HISTORY_LIMIT).toBe(10);
        expect(history.size).toBe(10);
        expect(history.entries[0].position).toEqual([2, 0, 10]);
        expect(history.entries[history.entries.length - 1].position).toEqual([11, 0, 10]);
        const popped: number[] = [];
        while (history.canRestore) {
            const previous = history.previous();
            expect(previous).toBeDefined();
            popped.push(previous!.position[0]);
        }
        expect(popped).toEqual([11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
    });

    it('returns frozen plain copies and clears on replacement or disposal', () => {
        const history = new CameraHistory();
        const source: { position: number[]; target: number[]; up: number[] } = {
            position: [1, 2, 3],
            target: [0, 0, 0],
            up: [0, 1, 0]
        };
        expect(history.capture(source as unknown as CameraPose)).toBe(true);
        source.position[0] = 99;
        expect(history.peek()?.position).toEqual([1, 2, 3]);
        const copy = history.peek()!;
        expect(Object.isFrozen(copy)).toBe(true);
        expect(Object.isFrozen(copy.position)).toBe(true);
        expect(Object.isFrozen(history.entries)).toBe(true);
        const restored = history.previous()!;
        expect(Object.isFrozen(restored)).toBe(true);
        expect(restored.position).toEqual([1, 2, 3]);

        expect(history.capture(pose(1))).toBe(true);
        history.clear();
        expect(history.size).toBe(0);
        expect(history.canRestore).toBe(false);
        expect(history.peek()).toBeUndefined();
        expect(history.previous()).toBeUndefined();
        expect(history.previousDisabledReason).toBe(PREVIOUS_VIEW_DISABLED_REASON);
    });
});
