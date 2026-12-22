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

/**
 * Pure draft hydration, validation, serialization, and preview mapping for
 * the Pocket, Revolve/Groove, Fillet, and Chamfer editors.
 *
 * The dialogs keep numeric input as text while typing (the Pad draft
 * convention in `pad-draft.ts`); the `validate*` functions turn a draft into
 * schema params, and the `*PreviewForDraft` functions classify a draft as a
 * field error, a valid draft with no preview, or a preview request the host
 * debounces into the viewport. Serialization never sends stale hidden
 * options: blind-only lengths and splits stay in the draft only for
 * non-blind ends, `upToBody`/`upToFace` are mutually exclusive, and inactive
 * chamfer fields are omitted per mode.
 *
 * @module nuke-cad/browser/widgets/cad-viewport
 */

import type { ExtrudeEnd, ExtrudeParams, FilletParams, RevolveEnd, RevolveParams } from '../../../common/cad-document';
import type { TopologyRef } from '../../../common/topology-refs';
import { validateExtrudeDraft, validateRevolveDraft, type FeaturePreviewRequest } from './sweep-pipe';

// Preserve in-progress numeric text (including partial exponents) in the inputs.
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

function parseDecimalField(text: string): number | undefined {
    const trimmed = text.trim();
    if (!decimal.test(trimmed)) {
        return undefined;
    }
    const value = Number(trimmed);
    return Number.isFinite(value) ? value : undefined;
}

function positiveDecimalField(text: string): number | undefined {
    const value = parseDecimalField(text);
    return value !== undefined && value > 0 ? value : undefined;
}

/**
 * Draft state update accepted by the editors: either the complete next draft
 * (the common field-edit case) or a reducer over the latest draft. Callbacks
 * that can fire more than once before a render (tangent-chain edge picks,
 * deferred viewport face picks) must use the reducer form so no pick is lost.
 */
export type DraftUpdate<T> = T | ((previous: T) => T);

/** Apply a {@link DraftUpdate} to the previous draft. */
export function applyDraftUpdate<T>(previous: T, update: DraftUpdate<T>): T {
    return typeof update === 'function' ? (update as (previous: T) => T)(previous) : update;
}

/** True when the entered revolution angle is exactly a full 360° revolution. */
export function isFullRevolutionAngle(angleText: string): boolean {
    return parseDecimalField(angleText) === 360;
}

/** Input for the editor preview status line; the footer renders the result as a live region. */
export interface FeaturePreviewStatusInput {
    readonly enabled: boolean;
    readonly canPreview: boolean;
    readonly unavailableReason?: string;
    readonly status?: string;
}

/**
 * Human-readable preview status shared by the four feature editors. A valid
 * but unsupported draft explains why it cannot preview; an invalid draft asks
 * for corrections; otherwise the host status (or the local toggle default)
 * wins.
 */
export function featurePreviewStatusText(input: FeaturePreviewStatusInput): string {
    if (input.unavailableReason !== undefined && input.unavailableReason !== '') {
        return input.unavailableReason;
    }
    if (!input.canPreview) {
        return 'Correct the highlighted fields to preview.';
    }
    if (!input.enabled) {
        return 'Show the preview in the viewport.';
    }
    if (input.status !== undefined && input.status !== '') {
        return input.status;
    }
    return 'Building…';
}

/** Outcome of classifying a draft for the ghosted preview. */
export type DraftPreviewResult =
    | { readonly kind: 'invalid'; readonly field: string; readonly message: string }
    | { readonly kind: 'valid-no-preview'; readonly reason: string }
    | { readonly kind: 'preview'; readonly request: FeaturePreviewRequest };

const EXTRUDE_ENDS: readonly ExtrudeEnd[] = ['blind', 'upToFirst', 'upToLast', 'upToFace', 'throughAll'];
const REVOLVE_ENDS: readonly RevolveEnd[] = EXTRUDE_ENDS;
const AXES = ['x', 'y', 'z'] as const;

function extrudeEndOf(params: ExtrudeParams): ExtrudeEnd {
    if (params.end !== undefined && (EXTRUDE_ENDS as readonly string[]).includes(params.end)) {
        return params.end;
    }
    // Legacy documents carry an upToFace reference without an end key.
    return params.upToFace !== undefined ? 'upToFace' : 'blind';
}

function revolveEndOf(params: RevolveParams): RevolveEnd {
    if (params.end !== undefined && (REVOLVE_ENDS as readonly string[]).includes(params.end)) {
        return params.end;
    }
    return params.upToFace !== undefined ? 'upToFace' : 'blind';
}

function axisOf(axis: string | undefined): 'x' | 'y' | 'z' {
    return axis === 'x' || axis === 'y' || axis === 'z' ? axis : 'z';
}

// ---------------------------------------------------------------------------
// Pocket
// ---------------------------------------------------------------------------

/** String-state draft of the pocket editor. The target body and label are host-owned. */
export interface PocketDraft {
    /** Blind length as entered; retained (but not sent) for non-blind ends. */
    length: string;
    /** Extrusion axis. Pocket always sends an explicit axis (unlike Pad's sketch-normal omission). */
    axis: 'x' | 'y' | 'z';
    end: ExtrudeEnd;
    /** Blind-only split; retained in the draft but never sent for non-blind ends. */
    symmetric: boolean;
    /** Blind-only split; retained in the draft but never sent for non-blind ends. */
    twoSided: boolean;
    /** Draft (taper) angle in degrees as entered; blank/0 = straight walls. */
    angle: string;
    /** Up-to body limit id; empty = none. Sent only for upToFirst/upToLast ends. */
    upToBody: string;
    /** Limit face for an upToFace end. */
    upToFace?: TopologyRef;
}

export type PocketValidation =
    | { readonly ok: true; readonly params: ExtrudeParams }
    | { readonly ok: false; readonly field: 'length' | 'angle' | 'face'; readonly message: string };

/** Prefill a pocket draft from existing params (edit flow) or the create defaults. */
export function pocketDraft(params: ExtrudeParams = {}): PocketDraft {
    return {
        length: String(params.length ?? 1),
        axis: axisOf(params.axis),
        end: extrudeEndOf(params),
        symmetric: params.symmetric ?? false,
        twoSided: params.twoSided ?? false,
        angle: String(params.angle ?? ''),
        upToBody: params.upToBody ?? '',
        upToFace: params.upToFace
    };
}

/**
 * Validate a pocket draft and serialize the schema params.
 *
 * Blind ends keep the shared extrude validator's payload (explicit axis,
 * `symmetric` always present, `twoSided` only when true; the blind end
 * itself is omitted, matching the existing pocket payload). Non-blind ends
 * omit the length and both splits, send `upToBody` only for
 * upToFirst/upToLast, and require a face for upToFace. The draft angle is
 * checked last (Pad order) and omitted when blank/0.
 */
export function validatePocket(draft: PocketDraft): PocketValidation {
    const { end, axis } = draft;
    let params: ExtrudeParams;
    if (end === 'blind') {
        const result = validateExtrudeDraft({ ...draft, type: 'pocket' });
        if (!result.ok || parseDecimalField(draft.length) === undefined) {
            return { ok: false, field: 'length', message: 'Enter a length greater than zero.' };
        }
        params = result.params;
    } else {
        params = { end, axis, symmetric: false };
        if (end === 'upToFace') {
            if (!draft.upToFace) {
                return { ok: false, field: 'face', message: 'Pick a limit face in the viewport.' };
            }
            params.upToFace = draft.upToFace;
        } else if ((end === 'upToFirst' || end === 'upToLast') && draft.upToBody) {
            params.upToBody = draft.upToBody;
        }
    }
    const angleText = draft.angle.trim();
    const angle = parseDecimalField(angleText);
    if ((angleText !== '' && angle === undefined) || (angle !== undefined && Math.abs(angle) >= 90)) {
        return { ok: false, field: 'angle', message: 'Enter an angle greater than −90° and less than 90°.' };
    }
    if (angle !== undefined && angle !== 0) {
        params.angle = angle;
    }
    return { ok: true, params };
}

/** Classify a pocket draft for preview: blind ends preview, other ends need live body state. */
export function pocketPreviewForDraft(draft: PocketDraft, sketchId: string | undefined, bodyId?: string): DraftPreviewResult {
    const validation = validatePocket(draft);
    if (!validation.ok) {
        return { kind: 'invalid', field: validation.field, message: validation.message };
    }
    if (validation.params.end !== undefined && validation.params.end !== 'blind') {
        return {
            kind: 'valid-no-preview',
            reason: 'Non-blind ends need the live body state and cannot be previewed.'
        };
    }
    if (sketchId === undefined) {
        return { kind: 'valid-no-preview', reason: 'Select a sketch to preview.' };
    }
    return {
        kind: 'preview',
        request: {
            type: 'pocket',
            sketchId,
            params: validation.params,
            ...(bodyId ? { bodyId } : {})
        }
    };
}

// ---------------------------------------------------------------------------
// Revolve / groove
// ---------------------------------------------------------------------------

/** String-state draft shared by revolve (additive) and groove (subtractive). */
export interface RevolveDraft {
    axis: 'x' | 'y' | 'z';
    /** Revolution angle in degrees as entered; required for every end. */
    angle: string;
    end: RevolveEnd;
    /** Up-to body limit id; empty = none. Sent only for upToFirst/upToLast ends. */
    upToBody: string;
    /** Limit face for an upToFace end. */
    upToFace?: TopologyRef;
}

export type RevolveEditorValidation =
    | { readonly ok: true; readonly params: RevolveParams }
    | { readonly ok: false; readonly field: 'angle' | 'axis' | 'face'; readonly message: string };

/** Prefill a revolve/groove draft from existing params (edit flow) or the create defaults. */
export function revolveDraft(params: RevolveParams = { axis: 'z', angle: 90 }): RevolveDraft {
    return {
        axis: axisOf(params.axis),
        angle: String(params.angle ?? 90),
        end: revolveEndOf(params),
        upToBody: params.upToBody ?? '',
        upToFace: params.upToFace
    };
}

/**
 * Validate a revolve/groove draft and serialize the schema params.
 *
 * The angle is required and must lie in (0, 360] for every end (the existing
 * dialog rule); the blind end is omitted, `upToBody` rides only
 * upToFirst/upToLast ends, and upToFace requires a picked face. Groove
 * shares this serialization and stays subtractive on an existing body — the
 * host owns the body choice and never offers a new body for groove.
 */
export function validateRevolveEditor(draft: RevolveDraft): RevolveEditorValidation {
    const angle = parseDecimalField(draft.angle);
    if (angle === undefined || angle <= 0 || angle > 360) {
        return { ok: false, field: 'angle', message: 'Enter an angle greater than 0° and at most 360°.' };
    }
    if (!(AXES as readonly string[]).includes(draft.axis)) {
        return { ok: false, field: 'axis', message: "Axis must be 'x', 'y' or 'z'." };
    }
    // Reuse the shared revolve validator so preview and save cannot drift.
    const shared = validateRevolveDraft({ axis: draft.axis, angle: draft.angle });
    if (!shared.ok) {
        return { ok: false, field: 'angle', message: shared.error };
    }
    const params: RevolveParams = { axis: draft.axis, angle };
    if (draft.end !== 'blind') {
        params.end = draft.end;
        if (draft.end === 'upToFace') {
            if (!draft.upToFace) {
                return { ok: false, field: 'face', message: 'Pick a limit face in the viewport.' };
            }
            params.upToFace = draft.upToFace;
        } else if ((draft.end === 'upToFirst' || draft.end === 'upToLast') && draft.upToBody) {
            params.upToBody = draft.upToBody;
        }
    }
    return { ok: true, params };
}

/** Classify a revolve/groove draft for preview: blind ends preview; groove also needs its body. */
export function revolvePreviewForDraft(
    draft: RevolveDraft,
    variant: 'revolve' | 'groove',
    sketchId: string | undefined,
    bodyId?: string
): DraftPreviewResult {
    const validation = validateRevolveEditor(draft);
    if (!validation.ok) {
        return { kind: 'invalid', field: validation.field, message: validation.message };
    }
    if (validation.params.end !== undefined) {
        return {
            kind: 'valid-no-preview',
            reason: 'Non-blind ends need the live body state and cannot be previewed.'
        };
    }
    if (sketchId === undefined) {
        return { kind: 'valid-no-preview', reason: 'Select a sketch to preview.' };
    }
    if (variant === 'groove') {
        if (!bodyId) {
            return { kind: 'valid-no-preview', reason: 'Groove preview needs an existing target body.' };
        }
        return {
            kind: 'preview',
            request: { type: 'groove', sketchId, params: validation.params, bodyId }
        };
    }
    // Additive revolve previews build standalone on the preview body; a
    // create-mode target body choice is not part of the preview request.
    return {
        kind: 'preview',
        request: { type: 'revolve', sketchId, params: validation.params }
    };
}

// ---------------------------------------------------------------------------
// Fillet / chamfer (dress-ups on picked edges)
// ---------------------------------------------------------------------------

/** Remove the edge at `index`; returns a new array and never mutates the input. */
export function removeEdgeAt(edges: readonly TopologyRef[], index: number): TopologyRef[] {
    return edges.filter((_, i) => i !== index);
}

/** Stable identity for one picked edge reference (producer, kind, and fingerprint). */
export function edgeRefIdentity(ref: TopologyRef): string {
    return `${ref.featureId}:${ref.kind}:${JSON.stringify(ref.fingerprint)}`;
}

/**
 * Unique React keys for a picked-edge list. Keys keep their identity when a
 * sibling is removed; duplicate fingerprints receive an occurrence suffix.
 */
export function edgeListKeys(edges: readonly TopologyRef[]): string[] {
    const seen = new Map<string, number>();
    return edges.map((ref) => {
        const identity = edgeRefIdentity(ref);
        const occurrence = seen.get(identity) ?? 0;
        seen.set(identity, occurrence + 1);
        return occurrence === 0 ? identity : `${identity}#${occurrence}`;
    });
}

/** String-state draft of the fillet editor. `tangentChain` is a pick-time flag, never serialized. */
export interface FilletDraft {
    radius: string;
    readonly edges: readonly TopologyRef[];
    tangentChain: boolean;
}

export type FilletValidation =
    | { readonly ok: true; readonly params: FilletParams }
    | { readonly ok: false; readonly field: 'radius' | 'edges'; readonly message: string };

/** Prefill a fillet draft from existing params (edit flow) or the create defaults. */
export function filletDraft(params: FilletParams = { edges: [] }): FilletDraft {
    return {
        radius: String(params.radius ?? 1),
        edges: [...(params.edges ?? [])],
        tangentChain: false
    };
}

/**
 * Validate a fillet draft and serialize the schema params.
 *
 * Mirrors the existing dress-up dialog validation (at least one edge,
 * positive radius) with Pad-style decimal text checking, so partial typing
 * such as `1e` stays an error instead of coercing through `Number`.
 */
export function validateFillet(draft: FilletDraft): FilletValidation {
    if (draft.edges.length === 0) {
        return { ok: false, field: 'edges', message: 'Select at least one edge for Fillet.' };
    }
    const radius = positiveDecimalField(draft.radius);
    if (radius === undefined) {
        return { ok: false, field: 'radius', message: 'Enter a radius greater than zero.' };
    }
    return { ok: true, params: { edges: [...draft.edges], radius } };
}

/** Chamfer sizing modes. Symmetric sends `distance`, two-distance sends `distances`, distance+angle sends both. */
export type ChamferEditorMode = 'symmetric' | 'twoDistance' | 'distanceAngle';

/** String-state draft of the chamfer editor. Fields inactive for the mode stay in the draft only. */
export interface ChamferDraft {
    mode: ChamferEditorMode;
    /** Symmetric distance, or the distance of the distance+angle mode, as entered. */
    distance: string;
    /** Second distance for the two-distance mode, as entered. */
    distance2: string;
    /** Angle for the distance+angle mode, as entered. */
    angle: string;
    readonly edges: readonly TopologyRef[];
    tangentChain: boolean;
}

export type ChamferValidation =
    | { readonly ok: true; readonly params: FilletParams }
    | { readonly ok: false; readonly field: 'distance' | 'distance2' | 'angle' | 'edges'; readonly message: string };

/** Prefill a chamfer draft from existing params, inferring the mode exactly like the edit flow did. */
export function chamferDraft(params: FilletParams = { edges: [] }): ChamferDraft {
    const edges = [...(params.edges ?? [])];
    if (Array.isArray(params.distances)) {
        return {
            mode: 'twoDistance',
            distance: String(params.distances[0] ?? 1),
            distance2: String(params.distances[1] ?? 1),
            angle: '45',
            edges,
            tangentChain: false
        };
    }
    if (params.angle !== undefined) {
        return {
            mode: 'distanceAngle',
            distance: String(params.distance ?? 1),
            distance2: '1',
            angle: String(params.angle),
            edges,
            tangentChain: false
        };
    }
    return {
        mode: 'symmetric',
        distance: String(params.distance ?? 1),
        distance2: '1',
        angle: '45',
        edges,
        tangentChain: false
    };
}

/**
 * Validate a chamfer draft and serialize only the active mode's fields:
 * symmetric takes one positive distance, two-distance takes two, and
 * distance+angle takes a positive distance with 0 < angle < 90.
 */
export function validateChamfer(draft: ChamferDraft): ChamferValidation {
    if (draft.edges.length === 0) {
        return { ok: false, field: 'edges', message: 'Select at least one edge for Chamfer.' };
    }
    if (draft.mode === 'symmetric') {
        const distance = positiveDecimalField(draft.distance);
        if (distance === undefined) {
            return { ok: false, field: 'distance', message: 'Enter a distance greater than zero.' };
        }
        return { ok: true, params: { edges: [...draft.edges], distance } };
    }
    if (draft.mode === 'twoDistance') {
        const distance = positiveDecimalField(draft.distance);
        if (distance === undefined) {
            return { ok: false, field: 'distance', message: 'Enter a distance greater than zero.' };
        }
        const distance2 = positiveDecimalField(draft.distance2);
        if (distance2 === undefined) {
            return { ok: false, field: 'distance2', message: 'Enter a second distance greater than zero.' };
        }
        return { ok: true, params: { edges: [...draft.edges], distances: [distance, distance2] } };
    }
    const distance = positiveDecimalField(draft.distance);
    if (distance === undefined) {
        return { ok: false, field: 'distance', message: 'Enter a distance greater than zero.' };
    }
    const angle = positiveDecimalField(draft.angle);
    if (angle === undefined || angle >= 90) {
        return { ok: false, field: 'angle', message: 'Enter an angle greater than 0° and less than 90°.' };
    }
    return { ok: true, params: { edges: [...draft.edges], distance, angle } };
}

function dressUpPreview(
    type: 'fillet' | 'chamfer',
    validation: FilletValidation | ChamferValidation,
    bodyId: string | undefined
): DraftPreviewResult {
    if (!validation.ok) {
        return { kind: 'invalid', field: validation.field, message: validation.message };
    }
    if (!bodyId) {
        return { kind: 'valid-no-preview', reason: 'Select a target body to preview.' };
    }
    return { kind: 'preview', request: { type, params: validation.params, bodyId } };
}

/** Classify a fillet draft for preview against its target body's history. */
export function filletPreviewForDraft(draft: FilletDraft, bodyId: string | undefined): DraftPreviewResult {
    return dressUpPreview('fillet', validateFillet(draft), bodyId);
}

/** Classify a chamfer draft for preview against its target body's history. */
export function chamferPreviewForDraft(draft: ChamferDraft, bodyId: string | undefined): DraftPreviewResult {
    return dressUpPreview('chamfer', validateChamfer(draft), bodyId);
}
