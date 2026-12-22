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
 * Pure viewport dimension-handle model for Pad length, blind Pocket depth and
 * Fillet radius adjustment.
 *
 * No DOM, React, store, or three.js objects live here. The editor owns a
 * plain descriptor with stable callbacks; the viewport overlay captures one
 * pointer and feeds pointer/ray samples into {@link DimensionHandleSession}.
 * Every drag frame is recomputed from the frozen start value and start point,
 * so clamped/rounded intermediate frames never accumulate.
 *
 * @module nuke-cad/browser/widgets/cad-viewport
 */

import { clampDecimals, formatDecimal } from '../../../common/number-format';

/** Plain world-space point/vector; structurally compatible with THREE.Vector3. */
export interface Vec3 {
    readonly x: number;
    readonly y: number;
    readonly z: number;
}

/** Plain CSS-pixel / screen-space vector. */
export interface Vec2 {
    readonly x: number;
    readonly y: number;
}

/** Plain world-space pointer ray. */
export interface DimensionRay {
    readonly origin: Vec3;
    readonly direction: Vec3;
}

/** Editable feature fields supported by viewport dimension handles. */
export type DimensionHandleFieldKind = 'padLength' | 'pocketDepth' | 'filletRadius';

/**
 * Drag scaling rule:
 * - `total`: handle extent is the field value; one world unit changes one unit.
 * - `half-span` / `symmetric` / `two-sided`: the builder splits the total
 *   field length equally on both sides, so the handle is drawn at half-span
 *   and a half-span drag converts to twice the total-length delta.
 */
export type DimensionHandleScaling = 'total' | 'half-span' | 'symmetric' | 'two-sided';

/** Identity/provenance that invalidates stale handles, drags and previews. */
export interface DimensionHandleIdentity {
    readonly editorToken: string;
    readonly documentEpoch: number;
    readonly revision: number;
    readonly geometryGeneration: number;
}

/** One field-text update routed through the same draft path as typing. */
export interface DimensionHandleUpdate {
    readonly editorToken: string;
    readonly fieldKind: DimensionHandleFieldKind;
    readonly text: string;
    readonly value: number;
    readonly source: 'drag' | 'escape-restore';
    readonly signedAxisDelta?: number;
    readonly scaling?: DimensionHandleScaling;
}

/** Stable callbacks carried by a descriptor; no Three objects or mutable state. */
export interface DimensionHandleCallbacks {
    /** Apply the field text update; preserve unrelated draft fields and taper. */
    readonly applyUpdate: (update: DimensionHandleUpdate) => void;
    /** Optional drag lifecycle hook for dialog/controls ownership. */
    readonly setDragging?: (dragging: boolean) => void;
    /** Optional accessible announcement hook. */
    readonly announce?: (message: string) => void;
}

interface DimensionHandleDescriptorBase {
    readonly editorToken: string;
    readonly documentEpoch: number;
    readonly revision: number;
    readonly geometryGeneration: number;
    readonly fieldKind: DimensionHandleFieldKind;
    readonly scaling: DimensionHandleScaling;
    /** Raw draft field text; restored verbatim when Escape cancels a drag. */
    readonly text: string;
    readonly callbacks: DimensionHandleCallbacks;
    readonly label?: string;
    /** Display unit suffix (`mm`, `cm`, `m`, `model units`). */
    readonly unitLabel?: string;
    /** Display precision (clamped 0..6; defaults to 2). */
    readonly decimals?: number;
    /** Draft text precision (defaults to `decimals` or 2). */
    readonly draftDecimals?: number;
    /** Optional inclusive positive lower bound from a field validator. */
    readonly minimum?: number;
}

export interface ValidDimensionHandleDescriptor extends DimensionHandleDescriptorBase {
    readonly valid: true;
    readonly anchor: Vec3;
    readonly direction: Vec3;
    readonly value: number;
}

export interface DisabledDimensionHandleDescriptor extends DimensionHandleDescriptorBase {
    readonly valid: false;
    readonly disabledReason: string;
}

export type DimensionHandleDescriptor = ValidDimensionHandleDescriptor | DisabledDimensionHandleDescriptor;

export const DEFAULT_HANDLE_DECIMALS = 2;
export const DEFAULT_SCREEN_RULER_DIRECTION: Vec2 = { x: 0, y: -1 };
export const DEFAULT_MIN_AXIS_PROJECTION_PIXELS = 12;
export const MIN_RAY_PLANE_DOT = 1e-6;
export const MIN_DRAG_PLANE_NORMAL = 1e-6;
export const MAX_HANDLE_TOLERANCE = 1e-9;

const FIELD_LABELS: Record<DimensionHandleFieldKind, string> = {
    padLength: 'Length',
    pocketDepth: 'Depth',
    filletRadius: 'Radius'
};

export const DIMENSION_HANDLE_EXPLODED_REASON = 'Reset Explode before adjusting dimensions in the viewport.';
export const DIMENSION_HANDLE_SECTION_CLIPPED_REASON =
    'The dimension handle anchor is clipped by the section; move or exit the section to adjust it.';
export const DIMENSION_HANDLE_BEHIND_CAMERA_REASON = 'The dimension handle anchor is behind the camera.';

export function defaultDimensionHandleLabel(fieldKind: DimensionHandleFieldKind): string {
    return FIELD_LABELS[fieldKind];
}

/** Short disabled reason for display-state gates (explode, section, camera). */
export function dimensionHandleViewDisabledReason(input: {
    readonly exploded?: boolean;
    readonly anchorClippedBySection?: boolean;
    readonly anchorBehindCamera?: boolean;
}): string | undefined {
    if (input.exploded === true) {
        return DIMENSION_HANDLE_EXPLODED_REASON;
    }
    if (input.anchorClippedBySection === true) {
        return DIMENSION_HANDLE_SECTION_CLIPPED_REASON;
    }
    if (input.anchorBehindCamera === true) {
        return DIMENSION_HANDLE_BEHIND_CAMERA_REASON;
    }
    return undefined;
}

function isFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

function isNonNegativeInteger(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isFiniteVec3(value: Vec3 | undefined): value is Vec3 {
    return value !== undefined && isFiniteNumber(value.x) && isFiniteNumber(value.y) && isFiniteNumber(value.z);
}

function isFiniteVec2(value: Vec2 | undefined): value is Vec2 {
    return value !== undefined && isFiniteNumber(value.x) && isFiniteNumber(value.y);
}

function addScaled(a: Vec3, b: Vec3, scale: number): Vec3 {
    return { x: a.x + b.x * scale, y: a.y + b.y * scale, z: a.z + b.z * scale };
}

function subtract(a: Vec3, b: Vec3): Vec3 {
    return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function dot(a: Vec3, b: Vec3): number {
    return a.x * b.x + a.y * b.y + a.z * b.z;
}

function length(a: Vec3): number {
    return Math.hypot(a.x, a.y, a.z);
}

function normalize(v: Vec3): Vec3 | undefined {
    if (!isFiniteVec3(v)) {
        return undefined;
    }
    const len = length(v);
    if (!Number.isFinite(len) || len < MAX_HANDLE_TOLERANCE) {
        return undefined;
    }
    return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function normalizeVec2(v: Vec2 | undefined, fallback = DEFAULT_SCREEN_RULER_DIRECTION): Vec2 {
    if (!isFiniteVec2(v)) {
        return fallback;
    }
    const len = Math.hypot(v.x, v.y);
    if (!Number.isFinite(len) || len < MAX_HANDLE_TOLERANCE) {
        return fallback;
    }
    return { x: v.x / len, y: v.y / len };
}

/** Field kind/scaling-derived scale factor from signed world-axis delta to value delta. */
export function dimensionHandleScaleFactor(scaling: DimensionHandleScaling): 1 | 2 {
    return scaling === 'total' ? 1 : 2;
}

/** Displayed extent from the anchor to one grip (half-span for split rules). */
export function dimensionHandleDisplayedExtent(scaling: DimensionHandleScaling, value: number): number {
    return scaling === 'total' ? value : value / 2;
}

/** Apply a signed world-axis delta to the frozen start value, without clamping. */
export function dimensionHandleRawValueFromAxisDelta(scaling: DimensionHandleScaling, startValue: number, signedAxisDelta: number): number {
    return startValue + dimensionHandleScaleFactor(scaling) * signedAxisDelta;
}

/** Active draft/display decimals for a descriptor. */
export function dimensionHandleDecimals(descriptor: Pick<ValidDimensionHandleDescriptor, 'decimals' | 'draftDecimals'>): {
    readonly display: number;
    readonly draft: number;
} {
    const display = clampDecimals(descriptor.decimals ?? DEFAULT_HANDLE_DECIMALS);
    const draft = clampDecimals(descriptor.draftDecimals ?? descriptor.decimals ?? DEFAULT_HANDLE_DECIMALS);
    return { display, draft };
}

/**
 * Inclusive positive floor consistent with positive validators and the draft
 * text precision: the formatted draft text can never round to `0` or `-0`.
 */
export function dimensionHandleMinimumValue(
    descriptor: Pick<ValidDimensionHandleDescriptor, 'decimals' | 'draftDecimals' | 'minimum'>
): number {
    const decimals = dimensionHandleDecimals(descriptor).draft;
    const precisionFloor = Math.pow(10, -decimals);
    const minimum = isFiniteNumber(descriptor.minimum) && descriptor.minimum > 0 ? descriptor.minimum : 0;
    return Math.max(precisionFloor, minimum);
}

/** Clamp any finite/non-finite candidate value to the descriptor's positive floor. */
export function clampDimensionHandleValue(
    value: number,
    descriptor: Pick<ValidDimensionHandleDescriptor, 'decimals' | 'draftDecimals' | 'minimum'>
): number {
    const floor = dimensionHandleMinimumValue(descriptor);
    if (!isFiniteNumber(value)) {
        return floor;
    }
    return value <= floor ? floor : value;
}

/** Plain numeric draft text (no unit suffix), rounded only for display/input. */
export function formatDimensionHandleDraftText(value: number, decimals: number): string {
    return formatDecimal(value, decimals);
}

/** Numeric readout with the document/model unit suffix. */
export function formatDimensionHandleReadout(value: number, decimals: number, unitLabel?: string): string {
    const text = formatDecimal(value, decimals);
    const suffix = unitLabel?.trim();
    return suffix !== undefined && suffix.length > 0 ? `${text} ${suffix}` : text;
}

export interface DimensionHandleGeometry {
    readonly anchor: Vec3;
    readonly direction: Vec3;
    /** Primary grip position. */
    readonly handle: Vec3;
    /** Mirrored grip for symmetric/two-sided/half-span rules. */
    readonly mirroredHandle?: Vec3;
    readonly extent: number;
    readonly value: number;
    readonly text: string;
    readonly readout: string;
    readonly label: string;
}

/** World-space overlay geometry for one descriptor and value. */
export function dimensionHandleGeometry(
    descriptor: ValidDimensionHandleDescriptor,
    value: number = descriptor.value
): DimensionHandleGeometry {
    const direction = normalize(descriptor.direction);
    const directionSafe = direction ?? descriptor.direction;
    const extent = dimensionHandleDisplayedExtent(descriptor.scaling, value);
    const handle = addScaled(descriptor.anchor, directionSafe, extent);
    const mirroredHandle = descriptor.scaling === 'total' ? undefined : addScaled(descriptor.anchor, directionSafe, -extent);
    const { display, draft } = dimensionHandleDecimals(descriptor);
    const text = formatDimensionHandleDraftText(value, draft);
    const readout = formatDimensionHandleReadout(value, display, descriptor.unitLabel);
    const label = `${descriptor.label ?? defaultDimensionHandleLabel(descriptor.fieldKind)} ${readout}`;
    return {
        anchor: descriptor.anchor,
        direction: directionSafe,
        handle,
        ...(mirroredHandle !== undefined ? { mirroredHandle } : {}),
        extent,
        value,
        text,
        readout,
        label
    };
}

export interface DimensionHandleCamera {
    readonly position: Vec3;
    readonly projection: 'perspective' | 'orthographic';
    /** Vertical FOV in degrees for perspective cameras. */
    readonly fovYDegrees?: number;
    /** Visible world height for orthographic cameras. */
    readonly orthoWorldHeight?: number;
    readonly viewportWidth: number;
    readonly viewportHeight: number;
    /** Column-major 4x4 view-projection matrix (THREE.Matrix4.elements layout). */
    readonly viewProjection: ArrayLike<number>;
}

export interface DimensionScreenPoint {
    readonly x: number;
    readonly y: number;
    readonly visible: boolean;
}

/** Project a world point into CSS-pixel viewport coordinates. */
export function projectDimensionWorldPoint(point: Vec3, camera: DimensionHandleCamera): DimensionScreenPoint {
    if (
        !isFiniteVec3(point) ||
        !isFiniteNumber(camera.viewportWidth) ||
        !isFiniteNumber(camera.viewportHeight) ||
        camera.viewportWidth <= 0 ||
        camera.viewportHeight <= 0 ||
        camera.viewProjection.length < 16
    ) {
        return { x: 0, y: 0, visible: false };
    }
    const m = camera.viewProjection;
    const clipX = m[0] * point.x + m[4] * point.y + m[8] * point.z + m[12];
    const clipY = m[1] * point.x + m[5] * point.y + m[9] * point.z + m[13];
    const clipW = m[3] * point.x + m[7] * point.y + m[11] * point.z + m[15];
    if (!Number.isFinite(clipW) || clipW <= 0) {
        return { x: 0, y: 0, visible: false };
    }
    const ndcX = clipX / clipW;
    const ndcY = clipY / clipW;
    if (!Number.isFinite(ndcX) || !Number.isFinite(ndcY)) {
        return { x: 0, y: 0, visible: false };
    }
    return {
        x: ((ndcX + 1) / 2) * camera.viewportWidth,
        y: ((1 - ndcY) / 2) * camera.viewportHeight,
        visible: true
    };
}

/**
 * World units per CSS pixel at the anchor depth: perspective uses the anchor's
 * view-space depth and vertical FOV; orthographic uses visible height.
 */
export function worldUnitsPerCssPixelAtAnchor(camera: DimensionHandleCamera, anchor: Vec3): number | undefined {
    if (!isFiniteVec3(camera.position) || !isFiniteVec3(anchor) || !isFiniteNumber(camera.viewportHeight) || camera.viewportHeight <= 0) {
        return undefined;
    }
    if (camera.projection === 'orthographic') {
        if (!isFiniteNumber(camera.orthoWorldHeight) || camera.orthoWorldHeight <= 0) {
            return undefined;
        }
        return camera.orthoWorldHeight / camera.viewportHeight;
    }
    if (!isFiniteNumber(camera.fovYDegrees) || camera.fovYDegrees <= 0 || camera.fovYDegrees >= 180) {
        return undefined;
    }
    let depth: number | undefined;
    if (camera.viewProjection.length >= 16) {
        const m = camera.viewProjection;
        const clipW = m[3] * anchor.x + m[7] * anchor.y + m[11] * anchor.z + m[15];
        if (Number.isFinite(clipW) && clipW > MAX_HANDLE_TOLERANCE) {
            depth = clipW;
        }
    }
    if (depth === undefined) {
        const distance = length(subtract(anchor, camera.position));
        if (Number.isFinite(distance) && distance > MAX_HANDLE_TOLERANCE) {
            depth = distance;
        }
    }
    if (depth === undefined) {
        return undefined;
    }
    return (2 * Math.tan((camera.fovYDegrees * Math.PI) / 360) * depth) / camera.viewportHeight;
}

export interface ProjectedAxisScreen {
    readonly pixels: number;
    readonly tooShort: boolean;
    /** Unit screen direction when long enough to project reliably. */
    readonly screenDirection?: Vec2;
}

/** Screen-space projection of the axis direction at the anchor. */
export function projectDimensionAxisScreen(
    anchor: Vec3,
    direction: Vec3,
    camera: DimensionHandleCamera,
    minPixels = DEFAULT_MIN_AXIS_PROJECTION_PIXELS
): ProjectedAxisScreen {
    const unitDirection = normalize(direction);
    const unitsPerPixel = worldUnitsPerCssPixelAtAnchor(camera, anchor);
    if (unitDirection === undefined || unitsPerPixel === undefined) {
        return { pixels: 0, tooShort: true };
    }
    const probeLength = Math.max(unitsPerPixel * 50, 1e-9);
    const start = projectDimensionWorldPoint(anchor, camera);
    const end = projectDimensionWorldPoint(addScaled(anchor, unitDirection, probeLength), camera);
    if (!start.visible || !end.visible) {
        return { pixels: 0, tooShort: true };
    }
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const pixels = Math.hypot(dx, dy);
    if (!Number.isFinite(pixels) || pixels < minPixels) {
        return { pixels: Number.isFinite(pixels) ? pixels : 0, tooShort: true };
    }
    return {
        pixels,
        tooShort: false,
        screenDirection: { x: dx / pixels, y: dy / pixels }
    };
}

export interface DimensionDragPlane {
    readonly anchor: Vec3;
    readonly normal: Vec3;
}

/**
 * A plane containing the anchor and axis that faces the camera as much as
 * possible. Returns undefined when the camera view is parallel to the axis.
 */
export function resolveDimensionDragPlane(anchor: Vec3, direction: Vec3, cameraPosition: Vec3): DimensionDragPlane | undefined {
    const axis = normalize(direction);
    if (axis === undefined || !isFiniteVec3(anchor) || !isFiniteVec3(cameraPosition)) {
        return undefined;
    }
    const view = normalize(subtract(cameraPosition, anchor));
    if (view === undefined) {
        return undefined;
    }
    const projection = dot(view, axis);
    const facing = { x: view.x - axis.x * projection, y: view.y - axis.y * projection, z: view.z - axis.z * projection };
    if (length(facing) < MIN_DRAG_PLANE_NORMAL) {
        return undefined;
    }
    const normal = normalize(facing);
    return normal === undefined ? undefined : { anchor, normal };
}

/** Intersect a forward pointer ray with the frozen drag plane. */
export function intersectPointerRayWithDragPlane(ray: DimensionRay | undefined, plane: DimensionDragPlane): Vec3 | undefined {
    if (
        ray === undefined ||
        !isFiniteVec3(ray.origin) ||
        !isFiniteVec3(ray.direction) ||
        !isFiniteVec3(plane.anchor) ||
        !isFiniteVec3(plane.normal)
    ) {
        return undefined;
    }
    const rayDirection = normalize(ray.direction);
    if (rayDirection === undefined) {
        return undefined;
    }
    const denominator = dot(rayDirection, plane.normal);
    if (!Number.isFinite(denominator) || Math.abs(denominator) < MIN_RAY_PLANE_DOT) {
        return undefined;
    }
    const t = dot(subtract(plane.anchor, ray.origin), plane.normal) / denominator;
    if (!Number.isFinite(t) || t < 0) {
        return undefined;
    }
    return addScaled(ray.origin, rayDirection, t);
}

export interface DimensionHandlePointer {
    readonly pointerId: number;
    /** CSS pixels relative to the viewport element. */
    readonly clientX: number;
    readonly clientY: number;
    /** World ray through the pointer, from the frozen camera. */
    readonly ray?: DimensionRay;
}

export interface DimensionHandleDragOptions {
    /** Screen ruler direction in CSS pixels for fallback mode; default up. */
    readonly screenRulerDirection?: Vec2;
    /** Threshold below which the projected axis is treated as too short. */
    readonly minAxisProjectionPixels?: number;
}

export type DimensionHandleDragMode = 'ray-plane' | 'screen-ruler';

export interface DimensionHandleDragSnapshot {
    readonly descriptor: ValidDimensionHandleDescriptor;
    readonly identity: DimensionHandleIdentity;
    readonly pointerId: number;
    readonly originalText: string;
    readonly startValue: number;
    readonly startClientX: number;
    readonly startClientY: number;
    readonly mode: DimensionHandleDragMode;
    readonly direction: Vec3;
    readonly planeNormal?: Vec3;
    readonly startHit?: Vec3;
    readonly worldUnitsPerPixel: number;
    readonly rulerDirection: Vec2;
    readonly scaling: DimensionHandleScaling;
}

export interface DimensionHandleDragUpdate {
    readonly value: number;
    readonly rawValue: number;
    readonly text: string;
    readonly readout: string;
    readonly signedAxisDelta: number;
    readonly scaling: DimensionHandleScaling;
    readonly mode: DimensionHandleDragMode;
    readonly changed: boolean;
}

export type DimensionHandleStartResult =
    | { readonly kind: 'started'; readonly drag: DimensionHandleDragSnapshot }
    | { readonly kind: 'ignored'; readonly reason: 'already-dragging' | 'stale-token' | 'invalid-pointer' }
    | { readonly kind: 'unavailable'; readonly reason: string };

export type DimensionHandleMoveIgnoreReason =
    'not-dragging' | 'pointer-mismatch' | 'duplicate-pointer' | 'invalid-pointer-ray' | 'non-finite-delta';

export type DimensionHandleMoveResult =
    | { readonly kind: 'update'; readonly update: DimensionHandleDragUpdate }
    | { readonly kind: 'ignored'; readonly reason: DimensionHandleMoveIgnoreReason }
    | { readonly kind: 'stale'; readonly reason: 'stale-token' };

export type DimensionHandleEndReason = 'pointerup' | 'lost-capture' | 'blur' | 'editor-close' | 'geometry-change' | 'dispose';

export interface DimensionHandleEnded {
    readonly kind: 'ended';
    readonly reason: DimensionHandleEndReason;
    readonly text: string;
    readonly value: number;
    readonly changed: boolean;
}

export type DimensionHandleStopResult =
    DimensionHandleEnded | { readonly kind: 'ignored'; readonly reason: 'not-dragging' | 'pointer-mismatch' | 'stale-token' };

export type DimensionHandleCancelResult =
    | { readonly kind: 'cancelled'; readonly restoredText: string; readonly changed: boolean }
    | { readonly kind: 'ignored'; readonly reason: 'not-dragging' | 'pointer-mismatch' | 'stale-token' };

/** Extract the four-field identity stamp from a descriptor or identity. */
export function dimensionHandleIdentityOf(value: DimensionHandleDescriptor | DimensionHandleIdentity): DimensionHandleIdentity {
    return {
        editorToken: value.editorToken,
        documentEpoch: value.documentEpoch,
        revision: value.revision,
        geometryGeneration: value.geometryGeneration
    };
}

/** Exact identity comparison (editor token + document/build provenance). */
export function isDimensionHandleIdentityCurrent(identity: DimensionHandleIdentity, current: DimensionHandleIdentity | undefined): boolean {
    return (
        current !== undefined &&
        identity.editorToken === current.editorToken &&
        identity.documentEpoch === current.documentEpoch &&
        identity.revision === current.revision &&
        identity.geometryGeneration === current.geometryGeneration
    );
}

/** Validate a descriptor's geometry/provenance; returns a reason when unusable. */
export function validateDimensionHandleDescriptor(descriptor: DimensionHandleDescriptor): string | undefined {
    if (descriptor.valid !== true) {
        return descriptor.disabledReason || 'Viewport adjustment is unavailable.';
    }
    if (typeof descriptor.editorToken !== 'string' || descriptor.editorToken.length === 0) {
        return 'Missing editor token.';
    }
    if (
        !isNonNegativeInteger(descriptor.documentEpoch) ||
        !isNonNegativeInteger(descriptor.revision) ||
        !isNonNegativeInteger(descriptor.geometryGeneration)
    ) {
        return 'Invalid editor provenance stamp.';
    }
    if (!isFiniteVec3(descriptor.anchor)) {
        return 'The dimension handle anchor is not finite.';
    }
    if (normalize(descriptor.direction) === undefined) {
        return 'The dimension handle direction is invalid.';
    }
    if (!isFiniteNumber(descriptor.value) || descriptor.value <= 0) {
        return 'Enter a positive finite dimension before dragging.';
    }
    if (typeof descriptor.callbacks?.applyUpdate !== 'function') {
        return 'The dimension handle update callback is missing.';
    }
    return undefined;
}

interface ActiveDimensionHandleDrag {
    readonly drag: DimensionHandleDragSnapshot;
    lastClientX: number;
    lastClientY: number;
    lastText: string;
    lastValue: number;
    lastSignedDelta: number;
    lastUpdate?: DimensionHandleDragUpdate;
}

function createDragSnapshot(
    descriptor: ValidDimensionHandleDescriptor,
    camera: DimensionHandleCamera,
    pointer: DimensionHandlePointer,
    options: DimensionHandleDragOptions
): DimensionHandleStartResult {
    if (!isFiniteNumber(pointer.pointerId) || !isFiniteNumber(pointer.clientX) || !isFiniteNumber(pointer.clientY)) {
        return { kind: 'ignored', reason: 'invalid-pointer' };
    }
    const axis = normalize(descriptor.direction);
    if (axis === undefined) {
        return { kind: 'unavailable', reason: 'The dimension handle direction is invalid.' };
    }
    const unitsPerPixel = worldUnitsPerCssPixelAtAnchor(camera, descriptor.anchor);
    if (unitsPerPixel === undefined) {
        return { kind: 'unavailable', reason: 'The camera projection is not usable for viewport adjustment.' };
    }
    const minPixels = isFiniteNumber(options.minAxisProjectionPixels)
        ? Math.max(0, options.minAxisProjectionPixels)
        : DEFAULT_MIN_AXIS_PROJECTION_PIXELS;
    const projected = projectDimensionAxisScreen(descriptor.anchor, axis, camera, minPixels);
    let mode: DimensionHandleDragMode;
    let planeNormal: Vec3 | undefined;
    let startHit: Vec3 | undefined;
    if (projected.tooShort) {
        // The axis is nearly end-on: drag on an explicit screen-space ruler
        // scaled by world units per CSS pixel at the frozen anchor.
        mode = 'screen-ruler';
    } else {
        const plane = resolveDimensionDragPlane(descriptor.anchor, axis, camera.position);
        if (plane === undefined) {
            return {
                kind: 'unavailable',
                reason: 'The camera view is parallel to this axis; change the view or use the editor field.'
            };
        }
        startHit = pointer.ray === undefined ? undefined : intersectPointerRayWithDragPlane(pointer.ray, plane);
        if (startHit === undefined) {
            // The axis is visible but there is no usable frozen camera ray for
            // this pointer down (missing or parallel ray): ignore it rather
            // than silently switching to a different drag model.
            return { kind: 'ignored', reason: 'invalid-pointer' };
        }
        mode = 'ray-plane';
        planeNormal = plane.normal;
    }
    const rulerDirection = normalizeVec2(options.screenRulerDirection);
    const drag: DimensionHandleDragSnapshot = {
        descriptor,
        identity: dimensionHandleIdentityOf(descriptor),
        pointerId: pointer.pointerId,
        originalText: descriptor.text,
        startValue: descriptor.value,
        startClientX: pointer.clientX,
        startClientY: pointer.clientY,
        mode,
        direction: axis,
        ...(planeNormal !== undefined && startHit !== undefined ? { planeNormal, startHit } : {}),
        worldUnitsPerPixel: unitsPerPixel,
        rulerDirection,
        scaling: descriptor.scaling
    };
    return { kind: 'started', drag };
}

function applyUpdate(descriptor: ValidDimensionHandleDescriptor, update: DimensionHandleUpdate): void {
    descriptor.callbacks.applyUpdate(update);
}

function createDragUpdate(
    active: ActiveDimensionHandleDrag,
    signedAxisDelta: number,
    pointer: DimensionHandlePointer
): DimensionHandleMoveResult {
    const descriptor = active.drag.descriptor;
    const rawValue = dimensionHandleRawValueFromAxisDelta(active.drag.scaling, active.drag.startValue, signedAxisDelta);
    if (!Number.isFinite(rawValue)) {
        return { kind: 'ignored', reason: 'non-finite-delta' };
    }
    const value = clampDimensionHandleValue(rawValue, descriptor);
    const { display, draft } = dimensionHandleDecimals(descriptor);
    const text = formatDimensionHandleDraftText(value, draft);
    const readout = formatDimensionHandleReadout(value, display, descriptor.unitLabel);
    const changed = text !== active.lastText;
    active.lastClientX = pointer.clientX;
    active.lastClientY = pointer.clientY;
    active.lastText = text;
    active.lastValue = value;
    active.lastSignedDelta = signedAxisDelta;
    const update: DimensionHandleDragUpdate = {
        value,
        rawValue,
        text,
        readout,
        signedAxisDelta,
        scaling: active.drag.scaling,
        mode: active.drag.mode,
        changed
    };
    active.lastUpdate = update;
    if (changed) {
        applyUpdate(descriptor, {
            editorToken: descriptor.editorToken,
            fieldKind: descriptor.fieldKind,
            text,
            value,
            source: 'drag',
            signedAxisDelta,
            scaling: active.drag.scaling
        });
    }
    return { kind: 'update', update };
}

/**
 * Stateful but DOM-free dimension drag owner.
 *
 * Owns one pointer id at a time, ignores duplicate/foreign pointer events,
 * freezes the start value/pointer/camera plane at begin, applies updates
 * through descriptor callbacks, restores exactly the pre-drag text on cancel,
 * and invalidates on identity/context changes.
 */
export class DimensionHandleSession {
    private active?: ActiveDimensionHandleDrag;

    get isDragging(): boolean {
        return this.active !== undefined;
    }

    get activePointerId(): number | undefined {
        return this.active?.drag.pointerId;
    }

    get activeDescriptor(): ValidDimensionHandleDescriptor | undefined {
        return this.active?.drag.descriptor;
    }

    get activeIdentity(): DimensionHandleIdentity | undefined {
        return this.active?.drag.identity;
    }

    get activeMode(): DimensionHandleDragMode | undefined {
        return this.active?.drag.mode;
    }

    get activeDrag(): DimensionHandleDragSnapshot | undefined {
        return this.active?.drag;
    }

    get lastUpdate(): DimensionHandleDragUpdate | undefined {
        return this.active?.lastUpdate;
    }

    begin(
        descriptor: DimensionHandleDescriptor,
        camera: DimensionHandleCamera,
        pointer: DimensionHandlePointer,
        options: DimensionHandleDragOptions = {},
        currentIdentity?: DimensionHandleIdentity
    ): DimensionHandleStartResult {
        if (this.active !== undefined) {
            return { kind: 'ignored', reason: 'already-dragging' };
        }
        if (currentIdentity !== undefined && !isDimensionHandleIdentityCurrent(dimensionHandleIdentityOf(descriptor), currentIdentity)) {
            return { kind: 'ignored', reason: 'stale-token' };
        }
        if (descriptor.valid !== true) {
            return { kind: 'unavailable', reason: descriptor.disabledReason || 'Viewport adjustment is unavailable.' };
        }
        const invalidReason = validateDimensionHandleDescriptor(descriptor);
        if (invalidReason !== undefined) {
            return { kind: 'unavailable', reason: invalidReason };
        }
        const created = createDragSnapshot(descriptor, camera, pointer, options);
        if (created.kind !== 'started') {
            return created;
        }
        this.active = {
            drag: created.drag,
            lastClientX: pointer.clientX,
            lastClientY: pointer.clientY,
            lastText: created.drag.originalText,
            lastValue: descriptor.value,
            lastSignedDelta: 0
        };
        descriptor.callbacks.setDragging?.(true);
        return created;
    }

    move(pointer: DimensionHandlePointer, currentIdentity?: DimensionHandleIdentity): DimensionHandleMoveResult {
        const active = this.active;
        if (active === undefined) {
            return { kind: 'ignored', reason: 'not-dragging' };
        }
        if (pointer.pointerId !== active.drag.pointerId) {
            return { kind: 'ignored', reason: 'pointer-mismatch' };
        }
        if (currentIdentity !== undefined && !isDimensionHandleIdentityCurrent(active.drag.identity, currentIdentity)) {
            this.invalidate();
            return { kind: 'stale', reason: 'stale-token' };
        }
        if (!isFiniteNumber(pointer.clientX) || !isFiniteNumber(pointer.clientY)) {
            return { kind: 'ignored', reason: 'non-finite-delta' };
        }
        if (pointer.clientX === active.lastClientX && pointer.clientY === active.lastClientY) {
            return { kind: 'ignored', reason: 'duplicate-pointer' };
        }
        let signedAxisDelta: number;
        if (active.drag.mode === 'ray-plane') {
            const planeNormal = active.drag.planeNormal;
            const startHit = active.drag.startHit;
            if (planeNormal === undefined || startHit === undefined) {
                return { kind: 'ignored', reason: 'invalid-pointer-ray' };
            }
            const hit = intersectPointerRayWithDragPlane(pointer.ray, {
                anchor: active.drag.descriptor.anchor,
                normal: planeNormal
            });
            if (hit === undefined) {
                return { kind: 'ignored', reason: 'invalid-pointer-ray' };
            }
            signedAxisDelta = dot(subtract(hit, startHit), active.drag.direction);
        } else {
            const dx = pointer.clientX - active.drag.startClientX;
            const dy = pointer.clientY - active.drag.startClientY;
            signedAxisDelta = (dx * active.drag.rulerDirection.x + dy * active.drag.rulerDirection.y) * active.drag.worldUnitsPerPixel;
        }
        if (!Number.isFinite(signedAxisDelta)) {
            return { kind: 'ignored', reason: 'non-finite-delta' };
        }
        return createDragUpdate(active, signedAxisDelta, pointer);
    }

    private finishActive(reason: DimensionHandleEndReason): DimensionHandleEnded {
        const active = this.active as ActiveDimensionHandleDrag;
        this.active = undefined;
        active.drag.descriptor.callbacks.setDragging?.(false);
        return {
            kind: 'ended',
            reason,
            text: active.lastText,
            value: active.lastValue,
            changed: active.lastText !== active.drag.originalText
        };
    }

    finish(reason: DimensionHandleEndReason, pointerId?: number, currentIdentity?: DimensionHandleIdentity): DimensionHandleStopResult {
        const active = this.active;
        if (active === undefined) {
            return { kind: 'ignored', reason: 'not-dragging' };
        }
        if (pointerId !== undefined && pointerId !== active.drag.pointerId) {
            return { kind: 'ignored', reason: 'pointer-mismatch' };
        }
        if (currentIdentity !== undefined && !isDimensionHandleIdentityCurrent(active.drag.identity, currentIdentity)) {
            this.invalidate();
            return { kind: 'ignored', reason: 'stale-token' };
        }
        return this.finishActive(reason);
    }

    end(pointerId?: number, currentIdentity?: DimensionHandleIdentity): DimensionHandleStopResult {
        return this.finish('pointerup', pointerId, currentIdentity);
    }

    lostCapture(pointerId?: number): DimensionHandleStopResult {
        return this.finish('lost-capture', pointerId);
    }

    blur(): DimensionHandleStopResult {
        return this.finish('blur');
    }

    editorClose(): DimensionHandleStopResult {
        return this.finish('editor-close');
    }

    cancel(pointerId?: number, currentIdentity?: DimensionHandleIdentity): DimensionHandleCancelResult {
        const active = this.active;
        if (active === undefined) {
            return { kind: 'ignored', reason: 'not-dragging' };
        }
        if (pointerId !== undefined && pointerId !== active.drag.pointerId) {
            return { kind: 'ignored', reason: 'pointer-mismatch' };
        }
        if (currentIdentity !== undefined && !isDimensionHandleIdentityCurrent(active.drag.identity, currentIdentity)) {
            this.invalidate();
            return { kind: 'ignored', reason: 'stale-token' };
        }
        const descriptor = active.drag.descriptor;
        this.active = undefined;
        descriptor.callbacks.setDragging?.(false);
        const changed = active.lastText !== active.drag.originalText;
        if (changed) {
            applyUpdate(descriptor, {
                editorToken: descriptor.editorToken,
                fieldKind: descriptor.fieldKind,
                text: active.drag.originalText,
                value: active.drag.startValue,
                source: 'escape-restore',
                scaling: active.drag.scaling
            });
        }
        return { kind: 'cancelled', restoredText: active.drag.originalText, changed };
    }

    /** Drop the active drag without updating the draft (geometry/editor change). */
    invalidate(): boolean {
        if (this.active === undefined) {
            return false;
        }
        const descriptor = this.active.drag.descriptor;
        this.active = undefined;
        descriptor.callbacks.setDragging?.(false);
        return true;
    }
}

/**
 * Pure preview invalidation gate: increment via `stamp` on every draft/text
 * change, invalidate on close/cancel/geometry change, and reject late results
 * whose stamp is no longer current.
 */
export interface DimensionHandlePreviewStamp {
    readonly gateToken: number;
    readonly identity: DimensionHandleIdentity;
    readonly draftText: string;
}

export class DimensionHandlePreviewGate {
    private nextToken = 0;
    private current?: DimensionHandlePreviewStamp;

    stamp(descriptor: DimensionHandleDescriptor, draftText: string): DimensionHandlePreviewStamp {
        this.nextToken += 1;
        const stamp: DimensionHandlePreviewStamp = {
            gateToken: this.nextToken,
            identity: dimensionHandleIdentityOf(descriptor),
            draftText
        };
        this.current = stamp;
        return stamp;
    }

    invalidate(): void {
        this.nextToken += 1;
        this.current = undefined;
    }

    get currentStamp(): DimensionHandlePreviewStamp | undefined {
        return this.current;
    }

    isCurrent(stamp: DimensionHandlePreviewStamp | undefined, editorActive = true): boolean {
        if (!editorActive || stamp === undefined || this.current === undefined) {
            return false;
        }
        return (
            stamp.gateToken === this.current.gateToken &&
            stamp.draftText === this.current.draftText &&
            isDimensionHandleIdentityCurrent(stamp.identity, this.current.identity)
        );
    }
}
