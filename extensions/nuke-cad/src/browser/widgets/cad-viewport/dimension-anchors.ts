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
 * Pure world-space anchor resolution for viewport dimension handles.
 *
 * Pad/Pocket anchors follow the actual backend sketch-plane and extrusion
 * direction rules (`_plane_from_datum` / `_extrude_direction`): Pad's default
 * follows the resolved sketch-plane normal, while explicit axes must be
 * aligned and always use the positive axis vector (Pocket never reverses its
 * cutter direction). Fillet anchors resolve the selected original edge on a
 * caller-supplied fixed pre-feature model; the final fillet mesh is never
 * accepted as preview evidence.
 *
 * @module nuke-cad/browser/widgets/cad-viewport
 */

import type { DatumPlane as DocumentDatum, NukeCadDocument, SketchDef } from '../../../common/cad-document';
import type { EdgeFingerprint, FaceFingerprint, Point3, TopologyRef } from '../../../common/topology-refs';
import { edgeFingerprintsEquivalent, isValidRepairEdgeFingerprint, sampledPolylinesEquivalent } from '../../geometry/repair-preview';
import type {
    DimensionHandleCallbacks,
    DimensionHandleDescriptor,
    DimensionHandleFieldKind,
    DimensionHandleScaling,
    ValidDimensionHandleDescriptor,
    Vec3
} from './dimension-handle';
import { dimensionHandleViewDisabledReason } from './dimension-handle';
import { validateFillet, validatePocket, type FilletDraft, type PocketDraft } from './feature-editor-drafts';
import { validatePad, type PadDraft } from './pad-draft';

export const DIMENSION_ANCHOR_TRANSFORMED_REASON =
    'Transformed assembly instances are not supported for viewport adjustment until pose handling is proven.';
export const FILLET_CONSUMED_EDGE_REASON =
    'The original edge was consumed by the existing fillet; provide verified pre-feature geometry to preview it, or type the radius.';
export const FILLET_FINAL_MESH_REASON =
    'Fillet radius adjustment requires the fixed pre-feature model; the final fillet mesh is not preview evidence.';
export const PAD_NON_BLIND_REASON = 'Only blind Pad ends can be adjusted in the viewport; type the length for this end condition.';
export const POCKET_THROUGH_ALL_REASON =
    'Through All Pocket depth is derived from geometry and cannot be dragged; use a blind depth or type the dimension.';
export const POCKET_UP_TO_REASON =
    'Up-to Pocket depth is derived from geometry and cannot be dragged; use a blind depth or type the dimension.';

const AXIS_ALIGNMENT_TOLERANCE = 1e-6;
const GEOMETRY_EPSILON = 1e-12;
const MIDPLANE_PARALLEL_COS = Math.cos(Math.PI / 180);

export interface ResolvedSketchPlane {
    readonly origin: Vec3;
    readonly normal: Vec3;
    readonly xAxis: Vec3;
    readonly yAxis: Vec3;
}

export type SketchPlaneResolution =
    | { readonly ok: true; readonly plane: ResolvedSketchPlane; readonly sketch: SketchDef }
    | { readonly ok: false; readonly reason: string };

export interface DimensionAnchorDetails {
    readonly sketchOrigin?: Vec3;
    readonly sketchNormal?: Vec3;
    readonly profileCenterLocal?: { readonly x: number; readonly y: number };
    readonly axisSource?: 'sketch-normal' | 'explicit-positive-axis' | 'pocket-explicit-positive-axis';
    readonly edgeMidpoint?: Vec3;
    readonly edgeTangent?: Vec3;
    readonly directionSource?: 'edge-center' | 'local-perpendicular';
    readonly resolvedEdgeCount?: number;
}

export type DimensionAnchorResolution =
    | {
          readonly ok: true;
          readonly fieldKind: DimensionHandleFieldKind;
          readonly anchor: Vec3;
          readonly direction: Vec3;
          readonly value: number;
          readonly scaling: DimensionHandleScaling;
          readonly label: string;
          readonly minimum?: number;
          readonly details?: DimensionAnchorDetails;
      }
    | {
          readonly ok: false;
          readonly fieldKind: DimensionHandleFieldKind;
          readonly scaling: DimensionHandleScaling;
          readonly unavailableReason: string;
      };

export interface DimensionAnchorInstanceContext {
    /** True when the source geometry is displayed through a non-identity occurrence pose. */
    readonly transformed?: boolean;
}

function isFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

function vec3(x: number, y: number, z: number): Vec3 {
    return { x, y, z };
}

function isFiniteVec3(value: Vec3 | undefined): value is Vec3 {
    return value !== undefined && isFiniteNumber(value.x) && isFiniteNumber(value.y) && isFiniteNumber(value.z);
}

function add(a: Vec3, b: Vec3): Vec3 {
    return vec3(a.x + b.x, a.y + b.y, a.z + b.z);
}

function subtract(a: Vec3, b: Vec3): Vec3 {
    return vec3(a.x - b.x, a.y - b.y, a.z - b.z);
}

function scale(a: Vec3, scalar: number): Vec3 {
    return vec3(a.x * scalar, a.y * scalar, a.z * scalar);
}

function dot(a: Vec3, b: Vec3): number {
    return a.x * b.x + a.y * b.y + a.z * b.z;
}

function cross(a: Vec3, b: Vec3): Vec3 {
    return vec3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
}

function length(a: Vec3): number {
    return Math.hypot(a.x, a.y, a.z);
}

function normalize(v: Vec3): Vec3 | undefined {
    if (!isFiniteVec3(v)) {
        return undefined;
    }
    const len = length(v);
    if (!Number.isFinite(len) || len < GEOMETRY_EPSILON) {
        return undefined;
    }
    return vec3(v.x / len, v.y / len, v.z / len);
}

function finitePoint(point: Point3 | undefined): Vec3 | undefined {
    if (!Array.isArray(point) || point.length < 3) {
        return undefined;
    }
    const x = Number(point[0]);
    const y = Number(point[1]);
    const z = Number(point[2]);
    return isFiniteNumber(x) && isFiniteNumber(y) && isFiniteNumber(z) ? vec3(x, y, z) : undefined;
}

function deterministicXAxis(normal: Vec3): Vec3 | undefined {
    const candidate = Math.abs(normal.z) < 0.999 ? vec3(-normal.y, normal.x, 0) : vec3(1, 0, 0);
    return normalize(candidate);
}

function planeFromNormal(origin: Vec3, normal: Vec3): ResolvedSketchPlane | undefined {
    const unitNormal = normalize(normal);
    if (unitNormal === undefined) {
        return undefined;
    }
    const xAxis = deterministicXAxis(unitNormal);
    if (xAxis === undefined) {
        return undefined;
    }
    const yAxis = normalize(cross(unitNormal, xAxis));
    if (yAxis === undefined) {
        return undefined;
    }
    return { origin, normal: unitNormal, xAxis, yAxis };
}

function planeFromFace(reference: TopologyRef | undefined, offset: number): ResolvedSketchPlane | undefined {
    if (reference === undefined || reference.kind !== 'face') {
        return undefined;
    }
    const fingerprint = reference.fingerprint as FaceFingerprint;
    if (
        fingerprint.surfaceType !== 'plane' ||
        !isFiniteNumber(fingerprint.area) ||
        fingerprint.area <= 0 ||
        !Array.isArray(fingerprint.center) ||
        fingerprint.normal === undefined
    ) {
        return undefined;
    }
    const center = finitePoint(fingerprint.center);
    const normal = normalize(vec3(fingerprint.normal[0], fingerprint.normal[1], fingerprint.normal[2]));
    if (center === undefined || normal === undefined) {
        return undefined;
    }
    const origin = add(center, scale(normal, offset));
    return planeFromNormal(origin, normal);
}

function planeFromMidplane(faces: readonly TopologyRef[] | undefined): ResolvedSketchPlane | undefined {
    if (faces === undefined || faces.length !== 2) {
        return undefined;
    }
    const readFace = (ref: TopologyRef): { center: Vec3; normal: Vec3 } | undefined => {
        if (ref.kind !== 'face') {
            return undefined;
        }
        const fp = ref.fingerprint as FaceFingerprint;
        const center = finitePoint(fp.center);
        if (fp.surfaceType !== 'plane' || fp.normal === undefined || center === undefined || !isFiniteNumber(fp.area) || fp.area <= 0) {
            return undefined;
        }
        const normal = normalize(vec3(fp.normal[0], fp.normal[1], fp.normal[2]));
        return normal === undefined ? undefined : { center, normal };
    };
    const first = readFace(faces[0]);
    const second = readFace(faces[1]);
    if (first === undefined || second === undefined) {
        return undefined;
    }
    if (Math.abs(dot(first.normal, second.normal)) < MIDPLANE_PARALLEL_COS) {
        return undefined;
    }
    const normal2 = dot(first.normal, second.normal) < 0 ? scale(second.normal, -1) : second.normal;
    let normal = normalize(add(first.normal, normal2));
    if (normal === undefined) {
        return undefined;
    }
    const toSecond = subtract(second.center, first.center);
    if (dot(normal, toSecond) < 0) {
        normal = scale(normal, -1);
    }
    const origin = scale(add(first.center, second.center), 0.5);
    return planeFromNormal(origin, normal);
}

function planeFromThreePoints(points: readonly Point3[] | undefined): ResolvedSketchPlane | undefined {
    if (points === undefined || points.length !== 3) {
        return undefined;
    }
    const a = finitePoint(points[0]);
    const b = finitePoint(points[1]);
    const c = finitePoint(points[2]);
    if (a === undefined || b === undefined || c === undefined) {
        return undefined;
    }
    const ab = subtract(b, a);
    const ac = subtract(c, a);
    const abLen = length(ab);
    const acLen = length(ac);
    const rawCross = cross(ab, ac);
    const twiceArea = length(rawCross);
    const area = 0.5 * twiceArea;
    if (abLen <= GEOMETRY_EPSILON || acLen <= GEOMETRY_EPSILON || area <= 1e-9) {
        return undefined;
    }
    const normal = normalize(rawCross);
    const xAxis = normalize(ab);
    if (normal === undefined || xAxis === undefined) {
        return undefined;
    }
    const yAxis = normalize(cross(normal, xAxis));
    if (yAxis === undefined) {
        return undefined;
    }
    return { origin: a, normal, xAxis, yAxis };
}

function resolveDatumPlane(datum: DocumentDatum): { plane?: ResolvedSketchPlane; reason?: string } {
    const offset = datum.offset ?? 0;
    if (datum.offset !== undefined && !isFiniteNumber(datum.offset)) {
        return { reason: `Datum '${datum.id}' has a non-finite offset.` };
    }
    switch (datum.kind) {
        case 'XY':
            // Built-in coordinate planes ignore `offset`, matching the backend's
            // canonical bd.Plane.XY/YZ/XZ frames. Only `offset` datums displace.
            return { plane: { origin: vec3(0, 0, 0), normal: vec3(0, 0, 1), xAxis: vec3(1, 0, 0), yAxis: vec3(0, 1, 0) } };
        case 'YZ':
            return { plane: { origin: vec3(0, 0, 0), normal: vec3(1, 0, 0), xAxis: vec3(0, 1, 0), yAxis: vec3(0, 0, 1) } };
        case 'XZ':
            // Matches build123d Plane.XZ used by the backend: normal is -Y and
            // the in-plane axes are (1, 0, 0) / (0, 0, 1).
            return { plane: { origin: vec3(0, 0, 0), normal: vec3(0, -1, 0), xAxis: vec3(1, 0, 0), yAxis: vec3(0, 0, 1) } };
        case 'offset':
            return {
                plane: { origin: vec3(0, 0, offset), normal: vec3(0, 0, 1), xAxis: vec3(1, 0, 0), yAxis: vec3(0, 1, 0) }
            };
        case 'face': {
            const plane = planeFromFace(datum.reference, offset);
            return plane === undefined ? { reason: `Face datum '${datum.id}' has no resolved planar reference normal.` } : { plane };
        }
        case 'midplane': {
            const plane = planeFromMidplane(datum.faces);
            return plane === undefined
                ? { reason: `Midplane datum '${datum.id}' requires two parallel resolved planar faces.` }
                : { plane };
        }
        case 'threePoint': {
            // Deliberately uses the backend `_three_point_frame` basis
            // (x_dir = normalize(p2 - p1)) because actual sketch geometry is
            // built on that frame; sketch-math's deterministic-X basis differs
            // for tilted triangles and would misplace the profile center.
            const plane = planeFromThreePoints(datum.points as readonly Point3[] | undefined);
            return plane === undefined
                ? { reason: `Three-point datum '${datum.id}' requires three finite non-collinear points.` }
                : { plane };
        }
        case 'line2Point':
            return { reason: `Datum '${datum.id}' is a line and cannot be used as a sketch plane.` };
        default:
            return { reason: `Sketch datum '${datum.id}' is unresolved.` };
    }
}

/** Resolve one sketch's plane frame in model units (backend-compatible axes). */
export function resolveSketchPlaneFrame(document: NukeCadDocument, sketchId: string | undefined): SketchPlaneResolution {
    if (sketchId === undefined || sketchId.length === 0) {
        return { ok: false, reason: 'Select a sketch to anchor this dimension.' };
    }
    const sketch = document.sketches.find((candidate) => candidate.id === sketchId);
    if (sketch === undefined) {
        return { ok: false, reason: 'The selected sketch is no longer available.' };
    }
    const datum = document.datums.find((candidate) => candidate.id === sketch.datumId);
    if (datum === undefined) {
        return { ok: false, reason: 'The sketch datum is unresolved; choose or repair its sketch plane.' };
    }
    const resolved = resolveDatumPlane(datum);
    if (resolved.plane === undefined) {
        return { ok: false, reason: resolved.reason ?? 'The sketch datum is unresolved.' };
    }
    return { ok: true, plane: resolved.plane, sketch };
}

function aliasString(record: Record<string, unknown>, ...names: string[]): string | undefined {
    for (const name of names) {
        const value = record[name];
        if (typeof value === 'string' && value.length > 0) {
            return value;
        }
    }
    return undefined;
}

function aliasNumber(record: Record<string, unknown>, ...names: string[]): number | undefined {
    for (const name of names) {
        const value = record[name];
        if (isFiniteNumber(value)) {
            return value;
        }
    }
    return undefined;
}

interface SketchBounds {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    any: boolean;
}

function includePoint(bounds: SketchBounds, x: number, y: number): void {
    if (!isFiniteNumber(x) || !isFiniteNumber(y)) {
        return;
    }
    bounds.minX = Math.min(bounds.minX, x);
    bounds.minY = Math.min(bounds.minY, y);
    bounds.maxX = Math.max(bounds.maxX, x);
    bounds.maxY = Math.max(bounds.maxY, y);
    bounds.any = true;
}

export type ProfileCenterResolution =
    { readonly ok: true; readonly center: { readonly x: number; readonly y: number } } | { readonly ok: false; readonly reason: string };

/**
 * Bounding-box center of the non-construction sketch profile geometry. Returns
 * unavailable for construction-only or drawable-geometry-free sketches.
 */
export function sketchRepresentativeProfileCenter(sketch: SketchDef): ProfileCenterResolution {
    const points = new Map<string, { x: number; y: number }>();
    const primitives = sketch.primitives.filter(
        (primitive): primitive is Record<string, unknown> => typeof primitive === 'object' && primitive !== null
    );
    for (const primitive of primitives) {
        if (primitive.type !== 'point') {
            continue;
        }
        const id = aliasString(primitive, 'id');
        const x = aliasNumber(primitive, 'x');
        const y = aliasNumber(primitive, 'y');
        if (id !== undefined && x !== undefined && y !== undefined) {
            points.set(id, { x, y });
        }
    }
    const bounds: SketchBounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity, any: false };
    let sawCurve = false;
    const pointById = (id: string | undefined): { x: number; y: number } | undefined => (id === undefined ? undefined : points.get(id));
    for (const primitive of primitives) {
        if (primitive.construction === true) {
            continue;
        }
        const type = primitive.type;
        if (type === 'point') {
            continue;
        }
        if (type === 'line') {
            const p1 = pointById(aliasString(primitive, 'p1_id', 'p1Id'));
            const p2 = pointById(aliasString(primitive, 'p2_id', 'p2Id'));
            if (p1 !== undefined && p2 !== undefined) {
                includePoint(bounds, p1.x, p1.y);
                includePoint(bounds, p2.x, p2.y);
                sawCurve = true;
            }
        } else if (type === 'circle') {
            const center = pointById(aliasString(primitive, 'c_id', 'centerId'));
            const radius = aliasNumber(primitive, 'radius');
            if (center !== undefined && radius !== undefined && radius >= 0) {
                includePoint(bounds, center.x - radius, center.y - radius);
                includePoint(bounds, center.x + radius, center.y + radius);
                sawCurve = true;
            }
        } else if (type === 'arc') {
            const center = pointById(aliasString(primitive, 'c_id', 'centerId'));
            const radius = aliasNumber(primitive, 'radius');
            const startAngle = aliasNumber(primitive, 'start_angle', 'startAngle');
            const endAngle = aliasNumber(primitive, 'end_angle', 'endAngle');
            const start = pointById(aliasString(primitive, 'start_id', 'startId'));
            const end = pointById(aliasString(primitive, 'end_id', 'endId'));
            if (center !== undefined && radius !== undefined && radius >= 0) {
                includePoint(bounds, center.x, center.y);
                if (startAngle !== undefined && endAngle !== undefined) {
                    const sweep = endAngle - startAngle;
                    for (let step = 0; step <= 16; step++) {
                        const angle = startAngle + (sweep * step) / 16;
                        includePoint(bounds, center.x + radius * Math.cos(angle), center.y + radius * Math.sin(angle));
                    }
                }
                if (start !== undefined) {
                    includePoint(bounds, start.x, start.y);
                }
                if (end !== undefined) {
                    includePoint(bounds, end.x, end.y);
                }
                sawCurve = true;
            }
        } else if (type === 'ellipse') {
            const center = pointById(aliasString(primitive, 'c_id', 'centerId'));
            const focus = pointById(aliasString(primitive, 'focus1_id', 'focus1Id'));
            const radmin = aliasNumber(primitive, 'radmin');
            if (center !== undefined && focus !== undefined && radmin !== undefined && radmin >= 0) {
                const dx = focus.x - center.x;
                const dy = focus.y - center.y;
                const focusDistance = Math.hypot(dx, dy);
                const major = Math.sqrt(radmin * radmin + focusDistance * focusDistance);
                if (focusDistance > 0) {
                    const ux = dx / focusDistance;
                    const uy = dy / focusDistance;
                    const halfX = Math.hypot(major * ux, radmin * -uy);
                    const halfY = Math.hypot(major * uy, radmin * ux);
                    includePoint(bounds, center.x - halfX, center.y - halfY);
                    includePoint(bounds, center.x + halfX, center.y + halfY);
                } else {
                    includePoint(bounds, center.x - major, center.y - major);
                    includePoint(bounds, center.x + major, center.y + major);
                }
                sawCurve = true;
            }
        } else if (type === 'bspline') {
            const poleIds = Array.isArray(primitive.pole_ids)
                ? primitive.pole_ids
                : Array.isArray(primitive.poleIds)
                  ? primitive.poleIds
                  : [];
            let foundPole = false;
            for (const poleId of poleIds) {
                if (typeof poleId !== 'string') {
                    continue;
                }
                const pole = points.get(poleId);
                if (pole !== undefined) {
                    includePoint(bounds, pole.x, pole.y);
                    foundPole = true;
                }
            }
            if (foundPole) {
                sawCurve = true;
            }
        }
    }
    if (!sawCurve || !bounds.any) {
        return { ok: false, reason: 'Selected sketch has no drawable profile geometry to anchor the handle.' };
    }
    const center = { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2 };
    if (!isFiniteNumber(center.x) || !isFiniteNumber(center.y)) {
        return { ok: false, reason: 'Sketch profile bounds are not finite.' };
    }
    return { ok: true, center };
}

export function sketchLocalPointToWorld(point: { readonly x: number; readonly y: number }, plane: ResolvedSketchPlane): Vec3 {
    return vec3(
        plane.origin.x + plane.xAxis.x * point.x + plane.yAxis.x * point.y,
        plane.origin.y + plane.xAxis.y * point.x + plane.yAxis.y * point.y,
        plane.origin.z + plane.xAxis.z * point.x + plane.yAxis.z * point.y
    );
}

function scalingForExtrude(symmetric: boolean | undefined, twoSided: boolean | undefined): DimensionHandleScaling {
    if (symmetric === true) {
        return 'symmetric';
    }
    if (twoSided === true) {
        return 'two-sided';
    }
    return 'total';
}

function failAnchor(
    fieldKind: DimensionHandleFieldKind,
    scaling: DimensionHandleScaling,
    unavailableReason: string
): DimensionAnchorResolution {
    return { ok: false, fieldKind, scaling, unavailableReason };
}

function resolveDraftExtrudeAnchor(
    input: {
        readonly document: NukeCadDocument;
        readonly sketchId: string | undefined;
        readonly resolvedPlane?: ResolvedSketchPlane;
        readonly instance?: DimensionAnchorInstanceContext;
    },
    fieldKind: 'padLength' | 'pocketDepth',
    scaling: DimensionHandleScaling,
    axis: 'normal' | 'x' | 'y' | 'z' | string,
    value: number,
    axisSource: 'sketch-normal' | 'explicit-positive-axis' | 'pocket-explicit-positive-axis',
    featureType: 'Pad' | 'Pocket'
): DimensionAnchorResolution {
    if (input.instance?.transformed === true) {
        return failAnchor(fieldKind, scaling, DIMENSION_ANCHOR_TRANSFORMED_REASON);
    }
    const sketch = input.sketchId === undefined ? undefined : input.document.sketches.find((item) => item.id === input.sketchId);
    if (sketch === undefined) {
        return failAnchor(fieldKind, scaling, 'Select a sketch to anchor this dimension.');
    }
    const frameResult =
        input.resolvedPlane !== undefined
            ? { ok: true as const, plane: input.resolvedPlane, sketch }
            : resolveSketchPlaneFrame(input.document, input.sketchId);
    if (!frameResult.ok) {
        return failAnchor(fieldKind, scaling, frameResult.reason);
    }
    const frame = frameResult.plane;
    const centerResult = sketchRepresentativeProfileCenter(sketch);
    if (!centerResult.ok) {
        return failAnchor(fieldKind, scaling, centerResult.reason);
    }
    const normal = normalize(frame.normal);
    if (normal === undefined) {
        return failAnchor(fieldKind, scaling, `The sketch plane for ${featureType} has no finite normal.`);
    }
    let direction: Vec3;
    if (axis === 'normal') {
        direction = normal;
    } else if (axis === 'x' || axis === 'y' || axis === 'z') {
        const axisVector = axis === 'x' ? vec3(1, 0, 0) : axis === 'y' ? vec3(0, 1, 0) : vec3(0, 0, 1);
        if (Math.abs(Math.abs(dot(normal, axisVector)) - 1) > AXIS_ALIGNMENT_TOLERANCE) {
            const noun = featureType === 'Pocket' ? 'cutter axis' : 'axis';
            return failAnchor(fieldKind, scaling, `${featureType} ${noun} '${axis}' is not aligned with the sketch plane normal.`);
        }
        direction = axisVector;
    } else {
        return failAnchor(fieldKind, scaling, `Unknown ${featureType} axis '${axis}'.`);
    }
    if (!isFiniteNumber(value) || value <= 0) {
        return failAnchor(fieldKind, scaling, `Enter a positive ${featureType === 'Pocket' ? 'depth' : 'length'}.`);
    }
    const anchor = sketchLocalPointToWorld(centerResult.center, frame);
    if (!isFiniteVec3(anchor)) {
        return failAnchor(fieldKind, scaling, 'The dimension anchor is not finite.');
    }
    return {
        ok: true,
        fieldKind,
        anchor,
        direction,
        value,
        scaling,
        label: featureType === 'Pocket' ? 'Depth' : 'Length',
        details: {
            sketchOrigin: frame.origin,
            sketchNormal: normal,
            profileCenterLocal: centerResult.center,
            axisSource
        }
    };
}

export interface PadAnchorInput {
    readonly document: NukeCadDocument;
    readonly sketchId: string | undefined;
    readonly draft: PadDraft;
    readonly instance?: DimensionAnchorInstanceContext;
    /** Optional already-resolved frame (e.g. from the sketch session path). */
    readonly resolvedPlane?: ResolvedSketchPlane;
}

/** Resolve Pad length handle anchor/direction/value from the resolved sketch frame. */
export function resolvePadAnchor(input: PadAnchorInput): DimensionAnchorResolution {
    const scaling = scalingForExtrude(input.draft.symmetric, input.draft.twoSided);
    const fieldKind: DimensionHandleFieldKind = 'padLength';
    if (input.draft.end !== 'blind') {
        return failAnchor(fieldKind, scaling, PAD_NON_BLIND_REASON);
    }
    const validation = validatePad(input.draft);
    if (!validation.ok) {
        return failAnchor(fieldKind, scaling, validation.message);
    }
    const length = validation.params.length;
    if (length === undefined) {
        return failAnchor(fieldKind, scaling, 'Enter a length greater than zero.');
    }
    return resolveDraftExtrudeAnchor(
        input,
        fieldKind,
        scaling,
        input.draft.axis,
        length,
        input.draft.axis === 'normal' ? 'sketch-normal' : 'explicit-positive-axis',
        'Pad'
    );
}

export interface PocketAnchorInput {
    readonly document: NukeCadDocument;
    readonly sketchId: string | undefined;
    readonly draft: PocketDraft;
    readonly instance?: DimensionAnchorInstanceContext;
    readonly resolvedPlane?: ResolvedSketchPlane;
}

/** Resolve blind Pocket depth handle anchor/direction/value from its explicit cutter axis. */
export function resolvePocketAnchor(input: PocketAnchorInput): DimensionAnchorResolution {
    const scaling = scalingForExtrude(input.draft.symmetric, input.draft.twoSided);
    const fieldKind: DimensionHandleFieldKind = 'pocketDepth';
    if (input.draft.end === 'throughAll') {
        return failAnchor(fieldKind, scaling, POCKET_THROUGH_ALL_REASON);
    }
    if (input.draft.end !== 'blind') {
        return failAnchor(fieldKind, scaling, POCKET_UP_TO_REASON);
    }
    const validation = validatePocket(input.draft);
    if (!validation.ok) {
        return failAnchor(fieldKind, scaling, validation.message);
    }
    const length = validation.params.length;
    if (length === undefined) {
        return failAnchor(fieldKind, scaling, 'Enter a depth greater than zero.');
    }
    const axis = validation.params.axis ?? input.draft.axis;
    return resolveDraftExtrudeAnchor(input, fieldKind, scaling, axis, length, 'pocket-explicit-positive-axis', 'Pocket');
}

export interface FilletSourceEdgeRow {
    readonly edgeId: number;
    readonly solidId: number;
    readonly bodyId?: string;
    readonly instanceId?: string;
    readonly fingerprint?: EdgeFingerprint;
    readonly positions: ArrayLike<number>;
    readonly pointCount?: number;
}

export type FilletPrePreviewSource =
    | { readonly kind: 'pre-feature'; readonly edges: readonly FilletSourceEdgeRow[] }
    | { readonly kind: 'final' }
    | { readonly kind: 'unavailable'; readonly reason?: string };

export interface FilletAnchorInput {
    readonly draft: FilletDraft;
    readonly bodyId?: string;
    readonly occurrenceId?: string;
    readonly instance?: DimensionAnchorInstanceContext;
    /** Fixed pre-preview model edge rows; final fillet geometry is rejected. */
    readonly source: FilletPrePreviewSource;
    readonly isEdit?: boolean;
}

interface EdgeMidpointGeometry {
    readonly midpoint: Vec3;
    readonly tangent: Vec3;
    readonly totalLength: number;
}

function edgeMidpointAndTangent(positions: ArrayLike<number>): EdgeMidpointGeometry | undefined {
    const count = Math.floor(positions.length / 3);
    if (count < 2) {
        return undefined;
    }
    const points: Vec3[] = [];
    for (let index = 0; index < count; index++) {
        const x = positions[index * 3];
        const y = positions[index * 3 + 1];
        const z = positions[index * 3 + 2];
        if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z)) {
            return undefined;
        }
        points.push(vec3(x, y, z));
    }
    let totalLength = 0;
    for (let index = 1; index < points.length; index++) {
        totalLength += length(subtract(points[index], points[index - 1]));
    }
    if (!Number.isFinite(totalLength) || totalLength <= GEOMETRY_EPSILON) {
        return undefined;
    }
    const half = totalLength / 2;
    let travelled = 0;
    for (let index = 1; index < points.length; index++) {
        const start = points[index - 1];
        const end = points[index];
        const segment = subtract(end, start);
        const segmentLength = length(segment);
        if (segmentLength <= GEOMETRY_EPSILON) {
            continue;
        }
        if (travelled + segmentLength >= half) {
            const t = Math.max(0, Math.min(1, (half - travelled) / segmentLength));
            const midpoint = add(start, scale(segment, t));
            const tangent = normalize(segment);
            if (tangent === undefined) {
                return undefined;
            }
            return { midpoint, tangent, totalLength };
        }
        travelled += segmentLength;
    }
    return undefined;
}

function localPerpendicular(
    tangent: Vec3,
    midpoint: Vec3,
    fingerprint: EdgeFingerprint
): { direction: Vec3; source: 'edge-center' | 'local-perpendicular' } | undefined {
    const center = finitePoint(fingerprint.center);
    if (center !== undefined) {
        const radial = subtract(center, midpoint);
        const along = dot(radial, tangent);
        const projected = subtract(radial, scale(tangent, along));
        const direction = normalize(projected);
        if (direction !== undefined) {
            return { direction, source: 'edge-center' };
        }
    }
    const axes = [vec3(1, 0, 0), vec3(0, 1, 0), vec3(0, 0, 1)];
    let best: Vec3 | undefined;
    let bestNormSq = -1;
    for (const axis of axes) {
        const along = dot(axis, tangent);
        const projected = subtract(axis, scale(tangent, along));
        const normSq = dot(projected, projected);
        if (normSq > bestNormSq + 1e-12) {
            best = projected;
            bestNormSq = normSq;
        }
    }
    if (best === undefined || bestNormSq <= GEOMETRY_EPSILON * GEOMETRY_EPSILON) {
        return undefined;
    }
    const direction = normalize(best);
    return direction === undefined ? undefined : { direction, source: 'local-perpendicular' };
}

interface ResolvedFilletEdge {
    readonly edgeId: number;
    readonly solidId: number;
    readonly bodyId?: string;
    readonly instanceId?: string;
    readonly positions: ArrayLike<number>;
    readonly fingerprint: EdgeFingerprint;
    readonly midpoint: Vec3;
    readonly tangent: Vec3;
    readonly direction: Vec3;
    readonly directionSource: 'edge-center' | 'local-perpendicular';
}

function resolveFilletEdgeRow(
    ref: TopologyRef,
    index: number,
    input: FilletAnchorInput
): { readonly ok: true; readonly edge: ResolvedFilletEdge } | { readonly ok: false; readonly reason: string } {
    if (
        ref.kind !== 'edge' ||
        typeof ref.featureId !== 'string' ||
        ref.featureId.length === 0 ||
        !isValidRepairEdgeFingerprint(ref.fingerprint)
    ) {
        return { ok: false, reason: `Selected edge reference ${index + 1} is invalid.` };
    }
    const fingerprint = ref.fingerprint as EdgeFingerprint;
    if (input.source.kind !== 'pre-feature') {
        return { ok: false, reason: input.isEdit === true ? FILLET_CONSUMED_EDGE_REASON : 'Pre-feature edge geometry is unavailable.' };
    }
    const bodyId = input.bodyId !== undefined && input.bodyId.length > 0 ? input.bodyId : undefined;
    const occurrenceId = input.occurrenceId !== undefined && input.occurrenceId.length > 0 ? input.occurrenceId : undefined;
    const sourceRows = input.source.edges;
    if (bodyId !== undefined && sourceRows.length > 0 && !sourceRows.some((row) => row.bodyId !== undefined && row.bodyId.length > 0)) {
        return {
            ok: false,
            reason: `Pre-feature edge rows carry no body attribution; cannot resolve selected edge reference ${index + 1}.`
        };
    }
    if (
        occurrenceId !== undefined &&
        sourceRows.length > 0 &&
        !sourceRows.some((row) => row.instanceId !== undefined && row.instanceId.length > 0)
    ) {
        return {
            ok: false,
            reason: `Pre-feature edge rows carry no occurrence attribution; cannot resolve selected edge reference ${index + 1}.`
        };
    }
    const matching = sourceRows.filter((row) => {
        if (!isValidRepairEdgeFingerprint(row.fingerprint)) {
            return false;
        }
        if (!edgeFingerprintsEquivalent(fingerprint, row.fingerprint)) {
            return false;
        }
        if (bodyId !== undefined && row.bodyId !== bodyId) {
            return false;
        }
        if (occurrenceId !== undefined && row.instanceId !== occurrenceId) {
            return false;
        }
        return true;
    });
    if (matching.length === 0) {
        return {
            ok: false,
            reason:
                input.isEdit === true
                    ? FILLET_CONSUMED_EDGE_REASON
                    : `Selected edge reference ${index + 1} is not present on the fixed pre-feature model.`
        };
    }
    const byScope = new Map<string, FilletSourceEdgeRow[]>();
    for (const row of matching) {
        const key = `${row.instanceId ?? ''}|${row.solidId}`;
        const group = byScope.get(key);
        if (group === undefined) {
            byScope.set(key, [row]);
        } else {
            group.push(row);
        }
    }
    const resolvedScope: { row: FilletSourceEdgeRow; fingerprint: EdgeFingerprint }[] = [];
    for (const group of byScope.values()) {
        group.sort((a, b) => a.edgeId - b.edgeId);
        const primary = group[0];
        let compatible = true;
        for (let i = 1; i < group.length; i++) {
            if (!sampledPolylinesEquivalent(primary.positions, group[i].positions)) {
                compatible = false;
                break;
            }
        }
        if (!compatible) {
            return {
                ok: false,
                reason: `Selected edge reference ${index + 1} matches conflicting edge paths on the pre-feature model.`
            };
        }
        resolvedScope.push({ row: primary, fingerprint: primary.fingerprint as EdgeFingerprint });
    }
    if (resolvedScope.length > 1) {
        const instances = new Set(resolvedScope.map((item) => item.row.instanceId ?? ''));
        const solids = new Set(resolvedScope.map((item) => item.row.solidId));
        if (instances.size > 1) {
            return {
                ok: false,
                reason: `Selected edge reference ${index + 1} is ambiguous across assembly occurrences.`
            };
        }
        if (solids.size > 1) {
            return {
                ok: false,
                reason: `Selected edge reference ${index + 1} is ambiguous across multiple solids.`
            };
        }
        return { ok: false, reason: `Selected edge reference ${index + 1} matches multiple edges on the pre-feature model.` };
    }
    const chosen = resolvedScope[0];
    const midpoint = edgeMidpointAndTangent(chosen.row.positions);
    if (midpoint === undefined) {
        return {
            ok: false,
            reason: `Selected edge reference ${index + 1} has degenerate tangent geometry; only typing is available.`
        };
    }
    const perpendicular = localPerpendicular(midpoint.tangent, midpoint.midpoint, chosen.fingerprint);
    if (perpendicular === undefined) {
        return {
            ok: false,
            reason: `Selected edge reference ${index + 1} has a degenerate tangent; only typing is available.`
        };
    }
    return {
        ok: true,
        edge: {
            edgeId: chosen.row.edgeId,
            solidId: chosen.row.solidId,
            ...(chosen.row.bodyId !== undefined ? { bodyId: chosen.row.bodyId } : {}),
            ...(chosen.row.instanceId !== undefined ? { instanceId: chosen.row.instanceId } : {}),
            positions: chosen.row.positions,
            fingerprint: chosen.fingerprint,
            midpoint: midpoint.midpoint,
            tangent: midpoint.tangent,
            direction: perpendicular.direction,
            directionSource: perpendicular.source
        }
    };
}

/** Resolve Fillet radius handle on the selected original edge(s) of the fixed pre-feature model. */
export function resolveFilletAnchor(input: FilletAnchorInput): DimensionAnchorResolution {
    const scaling: DimensionHandleScaling = 'total';
    const fieldKind: DimensionHandleFieldKind = 'filletRadius';
    if (input.instance?.transformed === true) {
        return failAnchor(fieldKind, scaling, DIMENSION_ANCHOR_TRANSFORMED_REASON);
    }
    const validation = validateFillet(input.draft);
    if (!validation.ok) {
        return failAnchor(fieldKind, scaling, validation.message);
    }
    if (input.source.kind === 'final') {
        return failAnchor(fieldKind, scaling, FILLET_FINAL_MESH_REASON);
    }
    if (input.source.kind === 'unavailable') {
        const reason =
            input.isEdit === true
                ? (input.source.reason ?? FILLET_CONSUMED_EDGE_REASON)
                : (input.source.reason ?? 'Pre-feature edge geometry is unavailable; type the radius.');
        return failAnchor(fieldKind, scaling, reason);
    }
    const radius = validation.params.radius;
    if (radius === undefined) {
        return failAnchor(fieldKind, scaling, 'Enter a radius greater than zero.');
    }
    const resolvedEdges: ResolvedFilletEdge[] = [];
    for (let index = 0; index < input.draft.edges.length; index++) {
        const resolved = resolveFilletEdgeRow(input.draft.edges[index], index, input);
        if (!resolved.ok) {
            return failAnchor(fieldKind, scaling, resolved.reason);
        }
        resolvedEdges.push(resolved.edge);
    }
    if (resolvedEdges.length === 0) {
        return failAnchor(fieldKind, scaling, 'Select at least one edge for Fillet.');
    }
    const primary = resolvedEdges[0];
    return {
        ok: true,
        fieldKind,
        anchor: primary.midpoint,
        direction: primary.direction,
        value: radius,
        scaling,
        label: 'Radius',
        details: {
            edgeMidpoint: primary.midpoint,
            edgeTangent: primary.tangent,
            directionSource: primary.directionSource,
            resolvedEdgeCount: resolvedEdges.length
        }
    };
}

export interface DimensionHandlePresentation {
    readonly editorToken: string;
    readonly documentEpoch: number;
    readonly revision: number;
    readonly geometryGeneration: number;
    /** Current raw draft text for the field (restored verbatim on Escape). */
    readonly text: string;
    readonly callbacks: DimensionHandleCallbacks;
    readonly label?: string;
    readonly unitLabel?: string;
    readonly decimals?: number;
    readonly draftDecimals?: number;
    readonly minimum?: number;
}

export interface DimensionHandleViewAvailability {
    readonly exploded?: boolean;
    readonly anchorClippedBySection?: boolean;
    readonly anchorBehindCamera?: boolean;
}

/** Build the plain descriptor handed from an editor to the viewport overlay. */
export function dimensionHandleDescriptorFromAnchor(
    resolution: DimensionAnchorResolution,
    presentation: DimensionHandlePresentation,
    view: DimensionHandleViewAvailability = {}
): DimensionHandleDescriptor {
    const base = {
        editorToken: presentation.editorToken,
        documentEpoch: presentation.documentEpoch,
        revision: presentation.revision,
        geometryGeneration: presentation.geometryGeneration,
        fieldKind: resolution.fieldKind,
        scaling: resolution.scaling,
        text: presentation.text,
        callbacks: presentation.callbacks,
        ...(presentation.label !== undefined ? { label: presentation.label } : {}),
        ...(presentation.unitLabel !== undefined ? { unitLabel: presentation.unitLabel } : {}),
        ...(presentation.decimals !== undefined ? { decimals: presentation.decimals } : {}),
        ...(presentation.draftDecimals !== undefined ? { draftDecimals: presentation.draftDecimals } : {}),
        ...(presentation.minimum !== undefined ? { minimum: presentation.minimum } : {})
    };
    if (!resolution.ok) {
        return { ...base, valid: false, disabledReason: resolution.unavailableReason };
    }
    const viewReason = dimensionHandleViewDisabledReason(view);
    if (viewReason !== undefined) {
        return { ...base, valid: false, disabledReason: viewReason };
    }
    const valid: ValidDimensionHandleDescriptor = {
        ...base,
        valid: true,
        anchor: resolution.anchor,
        direction: resolution.direction,
        value: resolution.value
    };
    return valid;
}

/** Update only Pad length text; taper, axis, end and split flags stay unchanged. */
export function padDraftWithHandleText(draft: PadDraft, text: string): PadDraft {
    return { ...draft, length: text };
}

/** Update only Pocket blind length text; taper, axis, end and split flags stay unchanged. */
export function pocketDraftWithHandleText(draft: PocketDraft, text: string): PocketDraft {
    return { ...draft, length: text };
}

/** Update only Fillet radius text; selected edge references and tangent-chain flag stay unchanged. */
export function filletDraftWithHandleText(draft: FilletDraft, text: string): FilletDraft {
    return { ...draft, radius: text };
}
