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
 * Explode-aware measurement display policy for the CAD viewport.
 *
 * Measurement values are never rewritten when the explode slider moves:
 * every committed reading keeps the normalized explode factor it was
 * captured at in a viewport-only map (measurement id → factor, with 0 for
 * readings restored from the document's saved `measurements` block). The
 * helpers here classify a reading as assembled (captured at factor 0) or
 * exploded, decide pin eligibility (assembled readings only), name the
 * display state, and say when a factor change must clear pending
 * multi-point picks so points from two transforms never combine. Factors
 * are compared with the renderer's own normalization
 * ({@link clampExplodeFactor} plus `EXPLODE_EPSILON` equality), so a slider
 * return to the same percentage and direction restores a reading.
 *
 * @module nuke-cad/browser/widgets/cad-viewport
 */

import { clampExplodeFactor, EXPLODE_EPSILON, explodeDirectionLabel, sameExplodeDirection, type ExplodeDirection } from './explode-view';

/** Factor equality epsilon, shared with the explode renderer's degenerate-direction epsilon. */
export const EXPLODE_MEASURE_EPSILON = EXPLODE_EPSILON;

/** Warning shown while exploded measurements are visible or the measure tool is open. */
export const EXPLODE_MEASURE_WARNING = 'Parts are spread apart. Existing measurements use their original positions.';

/** List caption for a reading captured away from the assembled position. */
export const EXPLODE_MEASURE_EXPLODED_LABEL = 'Measured in exploded view';

/** List caption for a reading captured at the assembled position. */
export const EXPLODE_MEASURE_ASSEMBLED_LABEL = 'Original positions';

/** Disabled-pin explanation for an exploded-view reading. */
export const EXPLODE_MEASURE_PIN_DISABLED_REASON =
    'Measurements taken in an exploded view cannot be pinned. Reset Explode and measure again.';

/** Status text after pending picks are cleared by an explode change. */
export const EXPLODE_MEASURE_VIEW_CHANGED_TEXT = 'View changed. Pick the first point again.';

/** Normalized spread and direction at capture. Session state only; never serialized. */
interface ExplodeCapture {
    readonly factor: number;
    readonly direction?: ExplodeDirection;
}
export type ExplodeCaptureFactors = ReadonlyMap<string, ExplodeCapture>;

/** Whether a reading was captured assembled (factor 0) or in an exploded view. */
export type MeasurementExplodeState = 'assembled' | 'exploded';

/** Normalized explode factor (clamped to [0, 1]; non-finite reads as assembled). */
export function normalizeExplodeFactor(factor: number): number {
    return clampExplodeFactor(factor);
}

/** True when two factors are the same explode position within the renderer epsilon. */
export function explodeFactorsEqual(a: number, b: number): boolean {
    return Math.abs(normalizeExplodeFactor(a) - normalizeExplodeFactor(b)) <= EXPLODE_MEASURE_EPSILON;
}

/** True when a factor is meaningfully above the assembled position. */
export function isExplodedFactor(factor: number): boolean {
    return normalizeExplodeFactor(factor) > EXPLODE_MEASURE_EPSILON;
}

/** `50%` style explode percentage for display text. */
export function formatExplodePercent(factor: number): string {
    return `${Math.round(normalizeExplodeFactor(factor) * 100)}%`;
}

/**
 * Record the capture factor for a committed reading. Returns a new map;
 * the input is never mutated. Call this for every newly completed 3D
 * reading with the slider factor at capture time.
 */
export function withExplodeCapture(
    captures: ExplodeCaptureFactors,
    id: string,
    factor: number,
    direction?: ExplodeDirection
): Map<string, ExplodeCapture> {
    const next = new Map(captures);
    next.set(id, { factor: normalizeExplodeFactor(factor), direction });
    return next;
}

/**
 * Seed capture factor 0 for readings restored from the saved block.
 * Existing entries win, so a restored id never overwrites a live capture.
 */
export function withAssembledCaptures(captures: ExplodeCaptureFactors, ids: Iterable<string>): Map<string, ExplodeCapture> {
    const next = new Map(captures);
    for (const id of ids) {
        if (!next.has(id)) {
            next.set(id, { factor: 0 });
        }
    }
    return next;
}

/** Drop one reading's capture entry (delete/clear paths). Returns a new map. */
export function withoutExplodeCapture(captures: ExplodeCaptureFactors, id: string): Map<string, ExplodeCapture> {
    const next = new Map(captures);
    next.delete(id);
    return next;
}

/** Keep only the captures of still-live reading ids. Returns a new map. */
export function pruneExplodeCaptures(captures: ExplodeCaptureFactors, liveIds: Iterable<string>): Map<string, ExplodeCapture> {
    const live = new Set(liveIds);
    const next = new Map<string, ExplodeCapture>();
    for (const [id, factor] of captures) {
        if (live.has(id)) {
            next.set(id, factor);
        }
    }
    return next;
}

/** Classification of one reading against the capture map and the current factor. */
export interface ExplodeMeasurementClassification {
    readonly state: MeasurementExplodeState;
    /** Normalized factor the reading was captured at (0 when unrecorded, i.e. legacy/restored). */
    readonly captureFactor: number;
    /** True when the current factor is the capture factor (canvas annotations match the view). */
    readonly matchesCurrentFactor: boolean;
    /** Only assembled readings may pin into the document's measurements block. */
    readonly canPin: boolean;
    /** Short list caption: `Measured in exploded view` or `Original positions`. */
    readonly displayText: string;
    /** Longer list caption naming the capture percentage for exploded readings. */
    readonly detailText: string;
}

/**
 * Classify a reading. An id missing from the map reads as assembled at
 * factor 0 — the host seeds restored saved rows with
 * {@link withAssembledCaptures} and records every fresh reading with
 * {@link withExplodeCapture}, so a missing id only occurs for rows created
 * before this map existed.
 */
export function classifyMeasurementExplode(
    captures: ExplodeCaptureFactors,
    id: string,
    currentFactor: number,
    direction?: ExplodeDirection
): ExplodeMeasurementClassification {
    const captureFactor = normalizeExplodeFactor(captures.get(id)?.factor ?? 0);
    const exploded = isExplodedFactor(captureFactor);
    const axis = captures.get(id)?.direction;
    const suffix = axis ? ', ' + explodeDirectionLabel(axis) : '';
    return {
        state: exploded ? 'exploded' : 'assembled',
        captureFactor,
        matchesCurrentFactor: isMeasurementAnnotationVisible(captures, id, currentFactor, direction),
        canPin: !exploded,
        displayText: exploded ? EXPLODE_MEASURE_EXPLODED_LABEL : EXPLODE_MEASURE_ASSEMBLED_LABEL,
        detailText: exploded
            ? `${EXPLODE_MEASURE_EXPLODED_LABEL} (${formatExplodePercent(captureFactor)}${suffix})`
            : EXPLODE_MEASURE_ASSEMBLED_LABEL
    };
}

/** True when a reading may pin: assembled captures only, never exploded-view readings. */
export function canPinMeasurement(captures: ExplodeCaptureFactors, id: string): boolean {
    return !isExplodedFactor(captures.get(id)?.factor ?? 0);
}

/** Disabled-pin reason for an exploded reading; undefined when pinning is allowed. */
export function explodePinDisabledReason(captures: ExplodeCaptureFactors, id: string): string | undefined {
    return canPinMeasurement(captures, id) ? undefined : EXPLODE_MEASURE_PIN_DISABLED_REASON;
}

/**
 * Canvas annotation visibility: a reading's segments/labels track the
 * positions they were measured at, so they render only while the slider
 * sits at the capture factor and direction. List rows stay visible at every factor (with
 * their display caption); only the canvas annotation is suppressed at a
 * different factor.
 */
export function isMeasurementAnnotationVisible(
    captures: ExplodeCaptureFactors,
    id: string,
    currentFactor: number,
    direction?: ExplodeDirection
): boolean {
    const capture = captures.get(id);
    return (
        explodeFactorsEqual(capture?.factor ?? 0, currentFactor) &&
        (!isExplodedFactor(currentFactor) || sameExplodeDirection(capture?.direction, direction))
    );
}

/** True when the exploded warning should show: factor above zero with visible readings or the tool open. */
export function explodeMeasureWarningVisible(
    currentFactor: number,
    options: { readonly measurementCount: number; readonly measureActive: boolean }
): boolean {
    return isExplodedFactor(currentFactor) && (options.measurementCount > 0 || options.measureActive);
}

/** Transition policy result for one explode-factor change. */
export interface ExplodeMeasureTransition {
    readonly factorChanged: boolean;
    /** Pending multi-point picks must be cleared so points never mix transforms. */
    readonly clearPendingPoints: boolean;
    /** One-shot status text to announce, when picks were cleared. */
    readonly announcement: string | undefined;
}

/**
 * Decide what an explode change does to an in-progress pick. Any actual
 * factor change (beyond the renderer epsilon) invalidates pending points;
 * the announcement is spoken once per clearing, not per slider tick,
 * because ticks after the first find no pending points left.
 */
export function explodeMeasureTransition(previousFactor: number, nextFactor: number, hasPendingPoints: boolean): ExplodeMeasureTransition {
    const factorChanged = !explodeFactorsEqual(previousFactor, nextFactor);
    const clearPendingPoints = factorChanged && hasPendingPoints;
    return {
        factorChanged,
        clearPendingPoints,
        announcement: clearPendingPoints ? EXPLODE_MEASURE_VIEW_CHANGED_TEXT : undefined
    };
}
