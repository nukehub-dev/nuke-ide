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
 * Pure selection-filter policy for the CAD viewport.
 *
 * `auto` is a passthrough: the existing click / Alt+click / Select Other /
 * Ctrl+Cmd-toggle / box behaviour (which writes `{ solidId, faceId }` into
 * `CadSelection`) is preserved exactly, and tool pick modes (sketch,
 * measure, face/edge reference picks, dress-ups, hole, curves, booleans,
 * drawing dimensions, connectors) always outrank ordinary selection. The
 * explicit modes (`body`, `face`, `edge`, `vertex`) only ever produce a
 * single transient detail (see {@link SelectionDetail}); they never write
 * document state.
 *
 * This module is deliberately free of three.js and Theia imports. The
 * viewport owns pointer math, raycasts and markers; it feeds this policy
 * resolved screen-space candidates and applies the decisions returned here.
 *
 * @module nuke-cad/browser/widgets/cad-viewport
 */

/** Ordinary-selection filter modes. `auto` preserves the baseline behaviour. */
export type SelectionFilterMode = 'auto' | 'body' | 'face' | 'edge' | 'vertex';

/** Kinds of item an explicit filter can pick. */
export type SelectionDetailKind = 'solid' | 'face' | 'edge' | 'vertex';

/**
 * Transient picked-item detail, valid for one tessellation generation only.
 *
 * `localId` is the per-solid 1-based id of the picked item (`faceId`,
 * `edgeId` or `vertexId`); for `kind: 'solid'` it equals `solidId`.
 * `solidId` is the positional tessellation solid id (1-based), matching
 * `CadSelection.solidId`. `occurrenceId` is the assembly instance id when
 * the pick came from a placed instance.
 */
export interface SelectionDetail {
    readonly generation: number;
    readonly occurrenceId?: string;
    readonly solidId: number;
    readonly kind: SelectionDetailKind;
    readonly localId: number;
}

/** Every filter mode, in menu order. */
export const SELECTION_FILTER_MODES: readonly SelectionFilterMode[] = ['auto', 'body', 'face', 'edge', 'vertex'];

const ALLOWED_KINDS: Record<SelectionFilterMode, readonly SelectionDetailKind[]> = {
    auto: ['solid', 'face'],
    body: ['solid'],
    face: ['face'],
    edge: ['edge'],
    vertex: ['vertex']
};

const KIND_LABELS: Record<SelectionDetailKind, string> = {
    solid: 'Solid',
    face: 'Face',
    edge: 'Edge',
    vertex: 'Vertex'
};

/** Kinds a mode may select. `auto` keeps today's solid + precise-face picks. */
export function allowedSelectionKinds(mode: SelectionFilterMode): readonly SelectionDetailKind[] {
    return ALLOWED_KINDS[mode];
}

/** Whether `kind` may be selected under `mode`. */
export function isSelectionKindAllowed(mode: SelectionFilterMode, kind: SelectionDetailKind): boolean {
    return ALLOWED_KINDS[mode].includes(kind);
}

/** Precise modes pick one exact item: no box gesture, no additive toggling. */
export function isPreciseSelectionMode(mode: SelectionFilterMode): boolean {
    return mode === 'face' || mode === 'edge' || mode === 'vertex';
}

/** Box (rubber-band) selection is available in `auto` and `body` only. */
export function allowsBoxSelection(mode: SelectionFilterMode): boolean {
    return mode === 'auto' || mode === 'body';
}

/** Ctrl/Cmd additive multi-selection is available in `auto` and `body` only. */
export function allowsAdditiveSelection(mode: SelectionFilterMode): boolean {
    return mode === 'auto' || mode === 'body';
}

/**
 * Data availability inputs for a mode menu.
 *
 * `hasVertexData` must be supplied explicitly: vertex mode is available only
 * when it is `true` (legacy or vertex-less payloads report `false`). Edge
 * data rides every current tessellation payload, so edge mode is available
 * unless `hasEdgeData` is explicitly `false`.
 */
export interface SelectionFilterAvailability {
    readonly hasVertexData?: boolean;
    readonly hasEdgeData?: boolean;
}

/** Availability verdict for one mode, with a user-facing reason when unavailable. */
export interface SelectionModeAvailability {
    readonly mode: SelectionFilterMode;
    readonly available: boolean;
    readonly reason?: string;
}

/** Decide whether `mode` can be offered for the current tessellation payload. */
export function selectionModeAvailability(
    mode: SelectionFilterMode,
    availability: SelectionFilterAvailability = {}
): SelectionModeAvailability {
    if (mode === 'vertex' && availability.hasVertexData !== true) {
        return { mode, available: false, reason: 'Vertex data unavailable' };
    }
    if (mode === 'edge' && availability.hasEdgeData === false) {
        return { mode, available: false, reason: 'Edge data unavailable' };
    }
    return { mode, available: true };
}

/** Structural subset of a parsed solid carrying optional vertex positions. */
export interface SolidVertexDataLike {
    readonly vertices?: ArrayLike<number>;
}

/** True when at least one solid carries non-empty topological vertex data. */
export function hasTessellationVertexData(solids: readonly SolidVertexDataLike[]): boolean {
    return solids.some((solid) => solid.vertices !== undefined && solid.vertices.length > 0);
}

/**
 * Create a transient detail when `kind` is allowed under `mode` and the ids
 * are usable; otherwise return `undefined`. `auto` never produces edge or
 * vertex detail, and no mode produces a detail for a disallowed kind.
 */
export function createSelectionDetail(
    mode: SelectionFilterMode,
    generation: number,
    solidId: number,
    kind: SelectionDetailKind,
    localId: number,
    occurrenceId?: string
): SelectionDetail | undefined {
    if (!isSelectionKindAllowed(mode, kind)) {
        return undefined;
    }
    if (!Number.isInteger(generation) || generation < 0) {
        return undefined;
    }
    if (!Number.isInteger(solidId) || solidId <= 0 || !Number.isInteger(localId) || localId <= 0) {
        return undefined;
    }
    return occurrenceId !== undefined ? { generation, occurrenceId, solidId, kind, localId } : { generation, solidId, kind, localId };
}

/** Stable identity string for one transient detail (one geometry generation). */
export function selectionDetailKey(detail: SelectionDetail): string {
    return `${detail.generation}|${detail.occurrenceId ?? ''}|${detail.solidId}|${detail.kind}|${detail.localId}`;
}

/** Whether a detail still belongs to the current tessellation generation. */
export function isSelectionDetailCurrent(detail: SelectionDetail, generation: number): boolean {
    return detail.generation === generation;
}

/** Drop a detail that belongs to an older generation (rebuild / model replacement). */
export function clearStaleSelectionDetail(detail: SelectionDetail | undefined, generation: number): SelectionDetail | undefined {
    return detail !== undefined && isSelectionDetailCurrent(detail, generation) ? detail : undefined;
}

export type SelectionEscapeAction = 'clear-detail' | 'fall-through';

/**
 * Escape priority for a picked detail: any present detail (current or stale)
 * is cleared first; with no detail the key falls through to the existing
 * Escape chain (tools and overlays keep their own higher priority).
 */
export function decideSelectionEscape(detail: SelectionDetail | undefined): SelectionEscapeAction {
    return detail !== undefined ? 'clear-detail' : 'fall-through';
}

/** One solid taking part in body-mode grouping. */
export interface BodySelectionSolid {
    readonly solidId: number;
    readonly occurrenceId?: string;
    readonly bodyId?: string;
}

/**
 * Solid ids selected by Body mode for a clicked solid: every visible solid in
 * the same occurrence carrying the same body id, in input order. Hidden
 * solids never join the group. An unattributed solid (no body id) selects
 * only itself — script/STEP geometry is never grouped by guesswork. A clicked
 * solid absent from the list selects itself.
 */
export function groupBodySelectionSolidIds(
    clickedSolidId: number,
    solids: readonly BodySelectionSolid[],
    hiddenSolidIds?: ReadonlySet<number>
): number[] {
    const visible = hiddenSolidIds === undefined ? solids : solids.filter((solid) => !hiddenSolidIds.has(solid.solidId));
    const clicked = visible.find((solid) => solid.solidId === clickedSolidId);
    if (clicked === undefined || clicked.bodyId === undefined) {
        return [clickedSolidId];
    }
    const occurrenceKey = clicked.occurrenceId ?? '';
    return visible
        .filter((solid) => solid.bodyId === clicked.bodyId && (solid.occurrenceId ?? '') === occurrenceKey)
        .map((solid) => solid.solidId);
}

/**
 * Display label for a body-mode group: the resolved body label when the
 * caller has one, else the body id, else the `Solid <solidId>` fallback used
 * for unattributed geometry.
 */
export function resolveBodySelectionLabel(solid: {
    readonly solidId: number;
    readonly bodyId?: string;
    readonly bodyLabel?: string;
}): string {
    return solid.bodyLabel ?? solid.bodyId ?? `Solid ${solid.solidId}`;
}

/**
 * Screen-space pick candidate. `depth` is the camera distance of the
 * candidate (smaller is nearer); `tieBreakId` is the deterministic final
 * ordering key, built by {@link selectionCandidateTieBreakId}.
 */
export interface RankableSelectionCandidate {
    readonly distancePx: number;
    readonly depth: number;
    readonly tieBreakId: string;
}

/** Deterministic tie-break id for one candidate: occurrence, solid, kind, local id. */
export function selectionCandidateTieBreakId(solidId: number, kind: SelectionDetailKind, localId: number, occurrenceId?: string): string {
    return `${occurrenceId ?? ''}|${solidId}|${kind}|${localId}`;
}

function effectiveDepth(candidate: RankableSelectionCandidate): number {
    return Number.isFinite(candidate.depth) ? candidate.depth : Number.POSITIVE_INFINITY;
}

/**
 * Rank candidates by screen-space distance, then depth (nearer first), then
 * deterministic id. Non-finite distances are dropped; a non-finite depth
 * loses to any finite depth at the same distance. The input is not mutated.
 */
export function rankSelectionCandidates<T extends RankableSelectionCandidate>(candidates: readonly T[]): T[] {
    return candidates
        .filter((candidate) => Number.isFinite(candidate.distancePx))
        .sort((a, b) => {
            if (a.distancePx !== b.distancePx) {
                return a.distancePx - b.distancePx;
            }
            const depthA = effectiveDepth(a);
            const depthB = effectiveDepth(b);
            if (depthA !== depthB) {
                return depthA - depthB;
            }
            if (a.tieBreakId < b.tieBreakId) {
                return -1;
            }
            if (a.tieBreakId > b.tieBreakId) {
                return 1;
            }
            return 0;
        });
}

/** The winning candidate under {@link rankSelectionCandidates}, if any. */
export function pickBestSelectionCandidate<T extends RankableSelectionCandidate>(candidates: readonly T[]): T | undefined {
    return rankSelectionCandidates(candidates)[0];
}

/** A resolved pick hit presented to the click policy. */
export interface SelectionClickHit {
    readonly solidId: number;
    readonly kind: SelectionDetailKind;
    readonly localId: number;
    readonly occurrenceId?: string;
}

/** Inputs for {@link decideSelectionClick}. */
export interface SelectionClickInput {
    readonly mode: SelectionFilterMode;
    readonly generation: number;
    readonly additive: boolean;
    /** Any tool pick mode is active; ordinary filters are suspended. */
    readonly toolActive: boolean;
    /** The resolved candidate under the pointer, if the mode's picker hit. */
    readonly hit?: SelectionClickHit;
    /** Vertex mode only: whether the current payload carries vertex data. */
    readonly hasVertexData?: boolean;
}

/** What the viewport should do with one ordinary click. */
export type SelectionClickDecision =
    | { readonly action: 'passthrough-auto' }
    | { readonly action: 'tool-pick' }
    | { readonly action: 'select-detail'; readonly detail: SelectionDetail }
    | { readonly action: 'clear-selection' }
    | { readonly action: 'preserve-selection' }
    | { readonly action: 'unavailable'; readonly reason: string };

/**
 * Decide one ordinary click.
 *
 * Tool picks outrank every mode. `auto` passes through untouched (the
 * viewport's existing handler runs, including its own miss/additive rules).
 * Explicit modes select single details only: a hit of a disallowed kind is a
 * miss (never a silent fallback to another kind), a plain miss clears like
 * empty space, and an additive miss preserves the current selection — the
 * same miss semantics the baseline click already has.
 */
export function decideSelectionClick(input: SelectionClickInput): SelectionClickDecision {
    if (input.toolActive) {
        return { action: 'tool-pick' };
    }
    if (input.mode === 'auto') {
        return { action: 'passthrough-auto' };
    }
    if (input.mode === 'vertex' && input.hasVertexData !== true) {
        return { action: 'unavailable', reason: 'Vertex data unavailable' };
    }
    const hit = input.hit;
    if (hit !== undefined) {
        const detail = createSelectionDetail(input.mode, input.generation, hit.solidId, hit.kind, hit.localId, hit.occurrenceId);
        if (detail !== undefined) {
            return { action: 'select-detail', detail };
        }
    }
    return input.additive ? { action: 'preserve-selection' } : { action: 'clear-selection' };
}

/**
 * Short status text for a picked detail, e.g. `Edge · Body 2 · Edge 7`.
 * `bodyLabel` is the resolved owning-body label; unattributed solids fall
 * back to `Solid <solidId>`.
 */
export function selectionDetailStatusLabel(detail: SelectionDetail, bodyLabel?: string): string {
    const owner = bodyLabel ?? `Solid ${detail.solidId}`;
    const kindName = KIND_LABELS[detail.kind];
    if (detail.kind === 'solid') {
        return `Solid · ${owner}`;
    }
    return `${kindName} · ${owner} · ${kindName} ${detail.localId}`;
}
