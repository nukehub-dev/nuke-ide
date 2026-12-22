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
 * Pure perspective-camera framing math for fitting world-space bounds.
 *
 * Computes the minimal distance along the current target-to-camera direction
 * that keeps all eight axis-aligned bounding-box corners inside both the
 * horizontal and vertical field of view, reserving a per-side margin. The
 * helper is framework-free so native viewers and vitest can share it.
 *
 * @module nuke-cad/browser/viewer-core
 */

export type Vec3Tuple = readonly [number, number, number];

/** Axis-aligned world-space bounding box. */
export interface FramingBounds {
    readonly min: Vec3Tuple;
    readonly max: Vec3Tuple;
}

/** Camera pose subset accepted by projection and framing helpers. */
export interface CameraPoseLike {
    readonly position: Vec3Tuple;
    readonly target: Vec3Tuple;
    readonly up: Vec3Tuple;
}

/** Inputs for {@link frameBoundsForCamera}. */
export interface CameraFramingInput {
    readonly bounds: FramingBounds;
    /** Current camera target (validated; the result recenters on the bounds center). */
    readonly target: Vec3Tuple;
    /** Vector from the target toward the camera (camera offset direction). */
    readonly direction: Vec3Tuple;
    readonly up: Vec3Tuple;
    /** Vertical field of view in degrees. */
    readonly verticalFovDegrees: number;
    /** PerspectiveCamera.zoom (default 1). */
    readonly zoom?: number;
    /** CSS pane width / height. */
    readonly aspect: number;
    /** Per-side inset as a fraction of the pane dimension (default 0.05). */
    readonly margin?: number;
    /** Optional near plane; the fit moves farther so all corners stay in front. */
    readonly near?: number;
    /** Optional far plane; returns an error when the required fit cannot fit inside it. */
    readonly far?: number;
    /** Optional OrbitControls distance limits. */
    readonly minDistance?: number;
    readonly maxDistance?: number;
}

export type CameraFramingFailureReason =
    | 'empty-bounds'
    | 'invalid-bounds'
    | 'invalid-camera'
    | 'collinear-up'
    | 'invalid-fov'
    | 'invalid-aspect'
    | 'invalid-zoom'
    | 'invalid-distance'
    | 'invalid-margin'
    | 'invalid-clipping'
    | 'distance-limit';

/** Result of {@link frameBoundsForCamera}. */
export type CameraFramingResult =
    | {
          readonly ok: true;
          readonly position: Vec3Tuple;
          readonly target: Vec3Tuple;
          readonly up: Vec3Tuple;
          readonly distance: number;
          readonly margin: number;
      }
    | {
          readonly ok: false;
          readonly reason: CameraFramingFailureReason;
          readonly error: string;
      };

/** Result of projecting a world point through a camera pose. */
export interface CameraNdcPoint {
    readonly x: number;
    readonly y: number;
    readonly depth: number;
}

export const DEFAULT_CAMERA_FRAMING_MARGIN = 0.05;

const MAX_FRAMING_COORDINATE = 1e15;
const MIN_DIRECTION_LENGTH = 1e-12;
const MIN_CROSS_LENGTH = 1e-8;

function isFiniteVec3(value: unknown): value is Vec3Tuple {
    return (
        Array.isArray(value) &&
        value.length === 3 &&
        value.every((component) => typeof component === 'number' && Number.isFinite(component))
    );
}

function length3(value: Vec3Tuple): number {
    return Math.hypot(value[0], value[1], value[2]);
}

function normalize3(value: Vec3Tuple): Vec3Tuple | undefined {
    const length = length3(value);
    if (!Number.isFinite(length) || length <= MIN_DIRECTION_LENGTH) {
        return undefined;
    }
    return [value[0] / length, value[1] / length, value[2] / length];
}

function dot3(a: Vec3Tuple, b: Vec3Tuple): number {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

interface CameraBasis {
    readonly backward: Vec3Tuple;
    readonly right: Vec3Tuple;
    readonly up: Vec3Tuple;
}

function cameraBasis(direction: Vec3Tuple, up: Vec3Tuple): CameraBasis | 'invalid-camera' | 'collinear-up' {
    const backward = normalize3(direction);
    const normalizedUp = normalize3(up);
    if (backward === undefined || normalizedUp === undefined) {
        return 'invalid-camera';
    }
    const rightRaw = cross3(normalizedUp, backward);
    if (length3(rightRaw) <= MIN_CROSS_LENGTH) {
        return 'collinear-up';
    }
    const right = normalize3(rightRaw);
    if (right === undefined) {
        return 'collinear-up';
    }
    const upBasis = cross3(backward, right);
    return { backward, right, up: upBasis };
}

/**
 * Compute the minimal camera position along the current viewing direction that
 * fits every corner of `bounds` inside the horizontal and vertical FOV with
 * the requested per-side margin.
 */
export function frameBoundsForCamera(input: CameraFramingInput): CameraFramingResult {
    if (input === undefined || input === null || input.bounds === undefined || input.bounds === null) {
        return { ok: false, reason: 'empty-bounds', error: 'No bounds were provided to frame.' };
    }
    const bounds = input.bounds as { readonly min?: unknown; readonly max?: unknown };
    if (!isFiniteVec3(bounds.min) || !isFiniteVec3(bounds.max)) {
        return { ok: false, reason: 'invalid-bounds', error: 'Bounds must have finite [min, max] min/max triples.' };
    }
    const min = bounds.min;
    const max = bounds.max;
    for (let axis = 0; axis < 3; axis++) {
        if (Math.abs(min[axis]) > MAX_FRAMING_COORDINATE || Math.abs(max[axis]) > MAX_FRAMING_COORDINATE) {
            return { ok: false, reason: 'invalid-bounds', error: 'Bounds coordinates are outside the supported framing range.' };
        }
        if (!(max[axis] > min[axis])) {
            return { ok: false, reason: 'invalid-bounds', error: 'Bounds must be non-empty with positive extent on every axis.' };
        }
    }
    if (!isFiniteVec3(input.target)) {
        return { ok: false, reason: 'invalid-camera', error: 'Camera target must be a finite [x, y, z] triple.' };
    }
    if (!isFiniteVec3(input.direction)) {
        return { ok: false, reason: 'invalid-camera', error: 'Camera direction must be a finite non-zero [x, y, z] triple.' };
    }
    if (!isFiniteVec3(input.up)) {
        return { ok: false, reason: 'invalid-camera', error: 'Camera up must be a finite non-zero [x, y, z] triple.' };
    }
    const basis = cameraBasis(input.direction, input.up);
    if (basis === 'invalid-camera') {
        return { ok: false, reason: 'invalid-camera', error: 'Camera direction/up must be finite non-zero vectors.' };
    }
    if (basis === 'collinear-up') {
        return { ok: false, reason: 'collinear-up', error: 'Camera up is collinear with the view direction.' };
    }
    if (
        typeof input.verticalFovDegrees !== 'number' ||
        !Number.isFinite(input.verticalFovDegrees) ||
        input.verticalFovDegrees <= 0 ||
        input.verticalFovDegrees >= 180
    ) {
        return { ok: false, reason: 'invalid-fov', error: 'Vertical field of view must be in (0, 180) degrees.' };
    }
    if (typeof input.aspect !== 'number' || !Number.isFinite(input.aspect) || input.aspect <= 0) {
        return { ok: false, reason: 'invalid-aspect', error: 'Pane aspect must be a positive finite width/height ratio.' };
    }
    const zoom = input.zoom ?? 1;
    if (typeof zoom !== 'number' || !Number.isFinite(zoom) || zoom <= 0) {
        return { ok: false, reason: 'invalid-zoom', error: 'Camera zoom must be a positive finite number.' };
    }
    const margin = input.margin ?? DEFAULT_CAMERA_FRAMING_MARGIN;
    if (typeof margin !== 'number' || !Number.isFinite(margin) || margin < 0 || margin >= 0.5) {
        return { ok: false, reason: 'invalid-margin', error: 'Framing margin must be in [0, 0.5).' };
    }
    const near = input.near;
    const far = input.far;
    if (near !== undefined && (typeof near !== 'number' || !Number.isFinite(near) || near <= 0)) {
        return { ok: false, reason: 'invalid-clipping', error: 'Near plane must be a positive finite number when present.' };
    }
    if (far !== undefined && (typeof far !== 'number' || !Number.isFinite(far) || far <= 0)) {
        return { ok: false, reason: 'invalid-clipping', error: 'Far plane must be a positive finite number when present.' };
    }
    if (near !== undefined && far !== undefined && far <= near) {
        return { ok: false, reason: 'invalid-clipping', error: 'Far plane must be greater than the near plane.' };
    }
    for (const [name, value] of [
        ['minDistance', input.minDistance],
        ['maxDistance', input.maxDistance]
    ] as const) {
        if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || value < 0)) {
            return { ok: false, reason: 'distance-limit', error: `${name} must be a non-negative finite number when present.` };
        }
    }
    if (
        input.minDistance !== undefined &&
        input.maxDistance !== undefined &&
        input.maxDistance > 0 &&
        input.minDistance > input.maxDistance
    ) {
        return { ok: false, reason: 'distance-limit', error: 'minDistance cannot exceed maxDistance.' };
    }

    const center: Vec3Tuple = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
    const tanVertical = Math.tan((input.verticalFovDegrees * Math.PI) / 360);
    const usableFraction = 1 - 2 * margin;
    const effectiveTanVertical = tanVertical * usableFraction;
    const effectiveTanHorizontal = effectiveTanVertical * input.aspect;
    if (
        !Number.isFinite(effectiveTanVertical) ||
        !Number.isFinite(effectiveTanHorizontal) ||
        effectiveTanVertical <= 0 ||
        effectiveTanHorizontal <= 0
    ) {
        return { ok: false, reason: 'invalid-distance', error: 'Camera framing produced an invalid field-of-view tangent.' };
    }

    let requiredDistance = 0;
    let maxTowardCamera = -Infinity;
    let minTowardCamera = Infinity;
    for (let i = 0; i < 8; i++) {
        const corner: Vec3Tuple = [i & 1 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 4 ? max[2] : min[2]];
        const relative: Vec3Tuple = [corner[0] - center[0], corner[1] - center[1], corner[2] - center[2]];
        const horizontal = dot3(relative, basis.right);
        const vertical = dot3(relative, basis.up);
        const towardCamera = dot3(relative, basis.backward);
        maxTowardCamera = Math.max(maxTowardCamera, towardCamera);
        minTowardCamera = Math.min(minTowardCamera, towardCamera);
        const offsetRequirement = Math.max(Math.abs(horizontal) / effectiveTanHorizontal, Math.abs(vertical) / effectiveTanVertical);
        const cornerRequirement = towardCamera + zoom * offsetRequirement;
        requiredDistance = Math.max(requiredDistance, cornerRequirement);
    }
    if (!Number.isFinite(requiredDistance)) {
        return { ok: false, reason: 'invalid-distance', error: 'Bounds are too extreme to frame with finite camera coordinates.' };
    }

    const nearDistance = near ?? 0;
    let distance = Math.max(requiredDistance, maxTowardCamera + nearDistance);
    if (near !== undefined) {
        const epsilon = Math.max(1e-9, Math.abs(maxTowardCamera) * 1e-12);
        distance = Math.max(distance, maxTowardCamera + near + epsilon);
    } else if (!(distance > maxTowardCamera)) {
        distance = maxTowardCamera + Math.max(1e-9, Math.abs(maxTowardCamera) * 1e-12);
    }
    if (input.minDistance !== undefined) {
        distance = Math.max(distance, input.minDistance);
    }
    if (!Number.isFinite(distance) || distance <= 0) {
        return { ok: false, reason: 'invalid-distance', error: 'Camera framing produced a non-positive or non-finite distance.' };
    }
    if (input.maxDistance !== undefined && input.maxDistance > 0 && distance > input.maxDistance) {
        return {
            ok: false,
            reason: 'distance-limit',
            error: `Required fit distance ${distance} exceeds the camera maximum distance ${input.maxDistance}.`
        };
    }
    if (far !== undefined && distance - minTowardCamera > far) {
        return {
            ok: false,
            reason: 'invalid-clipping',
            error: 'Required fit distance places a box corner beyond the camera far plane.'
        };
    }

    const position: Vec3Tuple = [
        center[0] + basis.backward[0] * distance,
        center[1] + basis.backward[1] * distance,
        center[2] + basis.backward[2] * distance
    ];
    const normalizedUp = normalize3(input.up) ?? [0, 1, 0];
    return {
        ok: true,
        position,
        target: center,
        up: normalizedUp,
        distance,
        margin
    };
}

/**
 * Project a world-space point through a camera pose using the same basis and
 * FOV/zoom/aspect convention as {@link frameBoundsForCamera}. Returns undefined
 * for invalid inputs or points not in front of the camera.
 */
export function projectCameraPointToNdc(
    point: Vec3Tuple,
    pose: CameraPoseLike,
    verticalFovDegrees: number,
    zoom: number,
    aspect: number
): CameraNdcPoint | undefined {
    if (!isFiniteVec3(point) || !isFiniteVec3(pose.position) || !isFiniteVec3(pose.target) || !isFiniteVec3(pose.up)) {
        return undefined;
    }
    if (
        typeof verticalFovDegrees !== 'number' ||
        !Number.isFinite(verticalFovDegrees) ||
        verticalFovDegrees <= 0 ||
        verticalFovDegrees >= 180 ||
        typeof zoom !== 'number' ||
        !Number.isFinite(zoom) ||
        zoom <= 0 ||
        typeof aspect !== 'number' ||
        !Number.isFinite(aspect) ||
        aspect <= 0
    ) {
        return undefined;
    }
    const direction: Vec3Tuple = [pose.position[0] - pose.target[0], pose.position[1] - pose.target[1], pose.position[2] - pose.target[2]];
    const basis = cameraBasis(direction, pose.up);
    if (basis === 'invalid-camera' || basis === 'collinear-up') {
        return undefined;
    }
    const relative: Vec3Tuple = [point[0] - pose.target[0], point[1] - pose.target[1], point[2] - pose.target[2]];
    const distance = length3(direction);
    const depth = distance - dot3(relative, basis.backward);
    if (!(depth > 0) || !Number.isFinite(depth)) {
        return undefined;
    }
    const tanVertical = Math.tan((verticalFovDegrees * Math.PI) / 360);
    if (!(tanVertical > 0) || !Number.isFinite(tanVertical)) {
        return undefined;
    }
    const x = (dot3(relative, basis.right) * zoom) / (depth * tanVertical * aspect);
    const y = (dot3(relative, basis.up) * zoom) / (depth * tanVertical);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
        return undefined;
    }
    return { x, y, depth };
}
