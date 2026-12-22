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
 * Bounded in-memory camera history for discontinuous view changes.
 *
 * Stores up to ten plain camera poses. Hosts capture the current pose before a
 * successful discontinuous move (Fit, standard views, cube snaps, saved-view
 * recall). Previous View pops the stored pose without pushing the current pose
 * back, so repeated Previous View walks backward through the stack without a
 * restore/push loop. No state is persisted.
 *
 * @module nuke-cad/browser/viewer-core
 */

import type { CameraPoseLike, Vec3Tuple } from './camera-framing';

export type CameraPose = CameraPoseLike;

export const CAMERA_HISTORY_LIMIT = 10;
export const CAMERA_POSE_EPSILON = 1e-6;
export const PREVIOUS_VIEW_DISABLED_REASON = 'No previous view to restore.';

const MAX_POSE_COORDINATE = 1e15;
const MIN_UP_LENGTH = 1e-12;
const MIN_TARGET_DISTANCE = 1e-12;

function isFiniteVec3(value: unknown): value is Vec3Tuple {
    return (
        Array.isArray(value) &&
        value.length === 3 &&
        value.every(
            (component) => typeof component === 'number' && Number.isFinite(component) && Math.abs(component) <= MAX_POSE_COORDINATE
        )
    );
}

function frozenVec3(value: Vec3Tuple): Vec3Tuple {
    return Object.freeze([value[0], value[1], value[2]]);
}

/**
 * Validate and copy a camera pose. Non-finite vectors, extreme coordinates,
 * zero-length up vectors, and zero-distance position/target pairs are rejected.
 */
export function normalizeCameraPose(pose: unknown): CameraPose | undefined {
    if (pose === null || typeof pose !== 'object') {
        return undefined;
    }
    const candidate = pose as { readonly position?: unknown; readonly target?: unknown; readonly up?: unknown };
    if (!isFiniteVec3(candidate.position) || !isFiniteVec3(candidate.target) || !isFiniteVec3(candidate.up)) {
        return undefined;
    }
    const upLength = Math.hypot(candidate.up[0], candidate.up[1], candidate.up[2]);
    if (!Number.isFinite(upLength) || upLength <= MIN_UP_LENGTH) {
        return undefined;
    }
    const targetDistance = Math.hypot(
        candidate.position[0] - candidate.target[0],
        candidate.position[1] - candidate.target[1],
        candidate.position[2] - candidate.target[2]
    );
    if (!Number.isFinite(targetDistance) || targetDistance <= MIN_TARGET_DISTANCE) {
        return undefined;
    }
    return Object.freeze({
        position: frozenVec3(candidate.position),
        target: frozenVec3(candidate.target),
        up: frozenVec3([candidate.up[0] / upLength, candidate.up[1] / upLength, candidate.up[2] / upLength])
    });
}

/** Plain deep copy of a valid pose, or undefined for an invalid pose. */
export function cloneCameraPose(pose: unknown): CameraPose | undefined {
    return normalizeCameraPose(pose);
}

function maxComponentDelta(a: Vec3Tuple, b: Vec3Tuple): number {
    return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
}

/**
 * Whether two valid poses are visually equivalent within `epsilon`. Invalid
 * poses never compare equal.
 */
export function cameraPosesNearlyEqual(a: unknown, b: unknown, epsilon = CAMERA_POSE_EPSILON): boolean {
    const normalizedA = normalizeCameraPose(a);
    const normalizedB = normalizeCameraPose(b);
    if (normalizedA === undefined || normalizedB === undefined) {
        return false;
    }
    if (!Number.isFinite(epsilon) || epsilon < 0) {
        return false;
    }
    return (
        maxComponentDelta(normalizedA.position, normalizedB.position) <= epsilon &&
        maxComponentDelta(normalizedA.target, normalizedB.target) <= epsilon &&
        maxComponentDelta(normalizedA.up, normalizedB.up) <= epsilon
    );
}

/** Bounded last-in-first-out stack of previous camera poses. */
export class CameraHistory {
    private readonly stack: CameraPose[] = [];

    /** Number of stored previous poses (0..10). */
    get size(): number {
        return this.stack.length;
    }

    /** Whether a previous pose can be restored. */
    get canRestore(): boolean {
        return this.stack.length > 0;
    }

    /** Disabled reason for the Previous View menu item, when empty. */
    get previousDisabledReason(): string | undefined {
        return this.canRestore ? undefined : PREVIOUS_VIEW_DISABLED_REASON;
    }

    /** Read-only copies of stored poses, oldest first. */
    get entries(): readonly CameraPose[] {
        return Object.freeze(this.stack.map((pose) => normalizeCameraPose(pose)!));
    }

    /**
     * Capture a pose before a move. Returns false for invalid poses and for
     * poses nearly identical to the current top of the stack.
     */
    capture(pose: CameraPose): boolean {
        const normalized = normalizeCameraPose(pose);
        if (normalized === undefined) {
            return false;
        }
        const top = this.stack[this.stack.length - 1];
        if (top !== undefined && cameraPosesNearlyEqual(top, normalized)) {
            return false;
        }
        this.stack.push(normalized);
        if (this.stack.length > CAMERA_HISTORY_LIMIT) {
            this.stack.splice(0, this.stack.length - CAMERA_HISTORY_LIMIT);
        }
        return true;
    }

    /**
     * Capture `current` only when a discontinuous move to `next` is actually
     * valid and changes the pose. Invalid or no-op moves consume no entry.
     */
    captureBeforeDiscontinuousMove(current: CameraPose, next?: CameraPose): boolean {
        const normalizedCurrent = normalizeCameraPose(current);
        if (normalizedCurrent === undefined) {
            return false;
        }
        if (next !== undefined) {
            const normalizedNext = normalizeCameraPose(next);
            if (normalizedNext === undefined || cameraPosesNearlyEqual(normalizedCurrent, normalizedNext)) {
                return false;
            }
        }
        return this.capture(normalizedCurrent);
    }

    /** Inspect the next previous pose without popping it. */
    peek(): CameraPose | undefined {
        const top = this.stack[this.stack.length - 1];
        return top !== undefined ? normalizeCameraPose(top) : undefined;
    }

    /**
     * Pop and return the previous pose without pushing the live pose back.
     * Repeated calls walk backward until the history is empty.
     */
    previous(): CameraPose | undefined {
        const pose = this.stack.pop();
        return pose !== undefined ? normalizeCameraPose(pose) : undefined;
    }

    /** Clear on document/model replacement or viewport disposal. */
    clear(): void {
        this.stack.length = 0;
    }
}
