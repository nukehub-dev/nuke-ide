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
 * Pure hidden/isolation visibility state for CAD solids.
 *
 * Visibility is viewport-only state: hidden solid ids plus an optional
 * remembered starting set for one isolation session. `undefined` means no
 * isolation session; an empty array means isolation started from an
 * all-visible model. All arrays are copied, normalized to positive known
 * solid ids, sorted, and frozen.
 *
 * @module nuke-cad/browser/state
 */

/** One frozen visibility state; `isolationStartingHiddenSolidIds` is the session marker. */
export interface SolidVisibilityState {
    readonly hiddenSolidIds: readonly number[];
    readonly isolationStartingHiddenSolidIds: readonly number[] | undefined;
}

/** Read-only snapshot exposed by the state manager and visibility events. */
export interface SolidVisibilitySnapshot extends SolidVisibilityState {
    readonly isIsolated: boolean;
    readonly canExitIsolation: boolean;
}

/** Result of one visibility transition. */
export interface SolidVisibilityTransition {
    readonly success: boolean;
    readonly changed: boolean;
    readonly state: SolidVisibilityState;
    readonly error?: string;
}

/** Result returned by state-manager visibility operations. */
export interface SolidVisibilityOperationResult {
    readonly success: boolean;
    readonly changed: boolean;
    readonly error?: string;
    readonly snapshot: SolidVisibilitySnapshot;
}

/** One solid participating in occurrence-aware isolation target resolution. */
export interface IsolationTargetSolid {
    readonly solidId: number;
    readonly bodyId?: string;
    readonly occurrenceId?: string;
}

/** Status descriptor shared by the viewport status action and outline chrome. */
export interface IsolationStatusDescriptor {
    readonly active: boolean;
    readonly canExit: boolean;
    readonly hiddenCount: number;
    /** Compact viewport status action caption; empty when not isolated. */
    readonly statusText: string;
    /** Full action label for menus and the outline button. */
    readonly actionLabel: string;
}

export const ISOLATION_STATUS_TEXT = 'Isolated · Exit';
export const ISOLATION_EXIT_LABEL = 'Exit Isolation';

function frozenIds(ids: readonly number[]): readonly number[] {
    return Object.freeze([...ids]);
}

function isPositiveInteger(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

/** Normalize positive finite integer ids (sorted, unique, frozen). */
export function normalizeAvailableSolidIds(ids: readonly number[]): readonly number[] {
    const unique = new Set<number>();
    for (const id of ids) {
        if (isPositiveInteger(id)) {
            unique.add(id);
        }
    }
    return frozenIds([...unique].sort((a, b) => a - b));
}

/** Normalize ids to positive, unique, sorted ids known to the current solid universe. */
export function normalizeKnownSolidIds(ids: readonly number[], knownSolidIds: Iterable<number>): readonly number[] {
    const known = new Set<number>();
    for (const id of knownSolidIds) {
        if (isPositiveInteger(id)) {
            known.add(id);
        }
    }
    const unique = new Set<number>();
    for (const id of ids) {
        if (isPositiveInteger(id) && known.has(id)) {
            unique.add(id);
        }
    }
    return frozenIds([...unique].sort((a, b) => a - b));
}

function makeState(
    hiddenSolidIds: readonly number[],
    isolationStartingHiddenSolidIds: readonly number[] | undefined
): SolidVisibilityState {
    return Object.freeze({
        hiddenSolidIds: frozenIds(hiddenSolidIds),
        isolationStartingHiddenSolidIds:
            isolationStartingHiddenSolidIds !== undefined ? frozenIds(isolationStartingHiddenSolidIds) : undefined
    });
}

function sameIds(a: readonly number[], b: readonly number[]): boolean {
    return a.length === b.length && a.every((value, index) => value === b[index]);
}

function sameState(a: SolidVisibilityState, b: SolidVisibilityState): boolean {
    const aIsolation = a.isolationStartingHiddenSolidIds;
    const bIsolation = b.isolationStartingHiddenSolidIds;
    return (
        sameIds(a.hiddenSolidIds, b.hiddenSolidIds) &&
        (aIsolation === undefined) === (bIsolation === undefined) &&
        (aIsolation === undefined || sameIds(aIsolation, bIsolation!))
    );
}

/** Empty visibility state (no hidden solids, no isolation session). */
export function emptyVisibilityState(): SolidVisibilityState {
    return Object.freeze({
        hiddenSolidIds: frozenIds([]),
        isolationStartingHiddenSolidIds: undefined
    });
}

/** Project one internal state to its immutable public snapshot. */
export function toVisibilitySnapshot(state: SolidVisibilityState): SolidVisibilitySnapshot {
    const isIsolated = state.isolationStartingHiddenSolidIds !== undefined;
    return Object.freeze({
        hiddenSolidIds: state.hiddenSolidIds,
        isolationStartingHiddenSolidIds: state.isolationStartingHiddenSolidIds,
        isIsolated,
        canExitIsolation: isIsolated
    });
}

/** Describe isolation chrome/status text for a snapshot. */
export function describeIsolationStatus(snapshot: SolidVisibilitySnapshot): IsolationStatusDescriptor {
    const active = snapshot.isIsolated;
    return {
        active,
        canExit: snapshot.canExitIsolation,
        hiddenCount: snapshot.hiddenSolidIds.length,
        statusText: active ? ISOLATION_STATUS_TEXT : '',
        actionLabel: active ? ISOLATION_EXIT_LABEL : ''
    };
}

function changedState(previous: SolidVisibilityState, next: SolidVisibilityState): SolidVisibilityTransition {
    if (sameState(previous, next)) {
        return { success: true, changed: false, state: previous };
    }
    return { success: true, changed: true, state: next };
}

function refused(previous: SolidVisibilityState, error: string): SolidVisibilityTransition {
    return { success: false, changed: false, state: previous, error };
}

/**
 * Add valid known solids to the manual hidden set. Preserves any active
 * isolation session so manual visibility changes stay inside the temporary view.
 */
export function hideSolidIds(
    state: SolidVisibilityState,
    ids: readonly number[],
    knownSolidIds: Iterable<number>
): SolidVisibilityTransition {
    const target = normalizeKnownSolidIds(ids, knownSolidIds);
    if (target.length === 0) {
        return refused(state, 'No known solids to hide.');
    }
    const hidden = [...new Set([...state.hiddenSolidIds, ...target])].sort((a, b) => a - b);
    return changedState(state, makeState(hidden, state.isolationStartingHiddenSolidIds));
}

/**
 * Remove valid known solids from the manual hidden set. Preserves any active
 * isolation session (including when the last hidden solid is shown).
 */
export function showSolidIds(
    state: SolidVisibilityState,
    ids: readonly number[],
    knownSolidIds: Iterable<number>
): SolidVisibilityTransition {
    const target = normalizeKnownSolidIds(ids, knownSolidIds);
    if (target.length === 0) {
        return refused(state, 'No known solids to show.');
    }
    const targetSet = new Set(target);
    const hidden = state.hiddenSolidIds.filter((id) => !targetSet.has(id));
    return changedState(state, makeState(hidden, state.isolationStartingHiddenSolidIds));
}

/**
 * Isolate valid known target solids: hide every other known solid, including
 * known solids with no manifest mapping. The first isolation captures the
 * current hidden set as the remembered starting set; re-isolation keeps that
 * original starting set and replaces only the temporary view.
 */
export function isolateSolidIds(
    state: SolidVisibilityState,
    ids: readonly number[],
    knownSolidIds: Iterable<number>
): SolidVisibilityTransition {
    const known = normalizeAvailableSolidIds([...knownSolidIds]);
    if (known.length === 0) {
        return refused(state, 'No known solids to isolate.');
    }
    const knownSet = new Set(known);
    const keep = normalizeKnownSolidIds(ids, knownSet);
    if (keep.length === 0) {
        return refused(state, 'Select at least one visible solid to isolate.');
    }
    const keepSet = new Set(keep);
    const hidden = known.filter((id) => !keepSet.has(id));
    const starting = state.isolationStartingHiddenSolidIds ?? state.hiddenSolidIds;
    return changedState(state, makeState(hidden, starting));
}

/** Restore the exact remembered starting hidden set and clear the isolation session. */
export function exitIsolationState(state: SolidVisibilityState): SolidVisibilityTransition {
    if (state.isolationStartingHiddenSolidIds === undefined) {
        return { success: true, changed: false, state };
    }
    return changedState(state, makeState(state.isolationStartingHiddenSolidIds, undefined));
}

/** Clear both hidden solids and any isolation session (Show All / model invalidation). */
export function showAllSolidsState(state: SolidVisibilityState): SolidVisibilityTransition {
    if (state.hiddenSolidIds.length === 0 && state.isolationStartingHiddenSolidIds === undefined) {
        return { success: true, changed: false, state };
    }
    return changedState(state, emptyVisibilityState());
}

/** Invalidate visibility state on a new model or geometry generation. */
export function clearVisibilityState(state: SolidVisibilityState): SolidVisibilityTransition {
    return showAllSolidsState(state);
}

/**
 * Raw manual replacement of the hidden set, preserving any active isolation
 * session. When `knownSolidIds` is supplied, unknown ids are filtered out;
 * when omitted (legacy raw calls before summaries exist), positive integer ids
 * are accepted.
 */
export function setHiddenSolidIdsManual(
    state: SolidVisibilityState,
    ids: readonly number[],
    knownSolidIds?: Iterable<number>
): SolidVisibilityTransition {
    const hidden = knownSolidIds !== undefined ? normalizeKnownSolidIds(ids, knownSolidIds) : normalizeAvailableSolidIds(ids);
    return changedState(state, makeState(hidden, state.isolationStartingHiddenSolidIds));
}

/**
 * Resolve clicked/selected ids to the solids an isolate action keeps using
 * occurrence-aware body grouping: every solid with the same body id and the
 * same occurrence id joins the keep set, while repeated instances of the same
 * body stay independent. Solids without a body id fall back to the single id.
 */
export function resolveIsolationTargetIds(
    requestedIds: readonly number[],
    solids: readonly IsolationTargetSolid[],
    knownSolidIds?: Iterable<number>
): readonly number[] {
    const known =
        knownSolidIds !== undefined
            ? new Set(normalizeAvailableSolidIds([...knownSolidIds]))
            : new Set(normalizeAvailableSolidIds(solids.map((solid) => solid.solidId)));
    const byId = new Map<number, IsolationTargetSolid>();
    for (const solid of solids) {
        if (known.has(solid.solidId) && !byId.has(solid.solidId)) {
            byId.set(solid.solidId, solid);
        }
    }
    const keep = new Set<number>();
    for (const requested of normalizeAvailableSolidIds(requestedIds)) {
        if (!known.has(requested)) {
            continue;
        }
        keep.add(requested);
        const source = byId.get(requested);
        if (source?.bodyId === undefined) {
            continue;
        }
        const occurrence = source.occurrenceId ?? '';
        for (const solid of solids) {
            if (known.has(solid.solidId) && solid.bodyId === source.bodyId && (solid.occurrenceId ?? '') === occurrence) {
                keep.add(solid.solidId);
            }
        }
    }
    return frozenIds([...keep].sort((a, b) => a - b));
}
