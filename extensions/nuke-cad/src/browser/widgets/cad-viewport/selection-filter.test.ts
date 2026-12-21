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

import { describe, expect, it } from 'vitest';
import {
    allowsAdditiveSelection,
    allowsBoxSelection,
    clearStaleSelectionDetail,
    createSelectionDetail,
    decideSelectionClick,
    decideSelectionEscape,
    groupBodySelectionSolidIds,
    hasTessellationVertexData,
    isPreciseSelectionMode,
    isSelectionDetailCurrent,
    isSelectionKindAllowed,
    pickBestSelectionCandidate,
    rankSelectionCandidates,
    resolveBodySelectionLabel,
    selectionCandidateTieBreakId,
    selectionDetailKey,
    selectionDetailStatusLabel,
    selectionModeAvailability,
    type SelectionDetail
} from './selection-filter';

describe('allowed kinds per mode', () => {
    it('auto keeps the baseline solid + face kinds only', () => {
        expect(isSelectionKindAllowed('auto', 'solid')).toBe(true);
        expect(isSelectionKindAllowed('auto', 'face')).toBe(true);
        expect(isSelectionKindAllowed('auto', 'edge')).toBe(false);
        expect(isSelectionKindAllowed('auto', 'vertex')).toBe(false);
    });

    it('explicit modes admit exactly their own kind', () => {
        expect(isSelectionKindAllowed('body', 'solid')).toBe(true);
        expect(isSelectionKindAllowed('body', 'face')).toBe(false);
        expect(isSelectionKindAllowed('face', 'face')).toBe(true);
        expect(isSelectionKindAllowed('face', 'solid')).toBe(false);
        expect(isSelectionKindAllowed('edge', 'edge')).toBe(true);
        expect(isSelectionKindAllowed('edge', 'face')).toBe(false);
        expect(isSelectionKindAllowed('vertex', 'vertex')).toBe(true);
        expect(isSelectionKindAllowed('vertex', 'edge')).toBe(false);
    });

    it('box and additive selection are suppressed in precise modes', () => {
        expect(allowsBoxSelection('auto')).toBe(true);
        expect(allowsBoxSelection('body')).toBe(true);
        expect(allowsAdditiveSelection('auto')).toBe(true);
        expect(allowsAdditiveSelection('body')).toBe(true);
        for (const mode of ['face', 'edge', 'vertex'] as const) {
            expect(isPreciseSelectionMode(mode)).toBe(true);
            expect(allowsBoxSelection(mode)).toBe(false);
            expect(allowsAdditiveSelection(mode)).toBe(false);
        }
        expect(isPreciseSelectionMode('body')).toBe(false);
    });
});

describe('mode availability', () => {
    it('vertex mode requires explicit vertex data', () => {
        expect(selectionModeAvailability('vertex', { hasVertexData: true }).available).toBe(true);
        const missing = selectionModeAvailability('vertex', { hasVertexData: false });
        expect(missing.available).toBe(false);
        expect(missing.reason).toBe('Vertex data unavailable');
        expect(selectionModeAvailability('vertex', {}).available).toBe(false);
    });

    it('auto, body and face are always available; edge unless explicitly absent', () => {
        for (const mode of ['auto', 'body', 'face'] as const) {
            expect(selectionModeAvailability(mode, {}).available).toBe(true);
        }
        expect(selectionModeAvailability('edge', {}).available).toBe(true);
        expect(selectionModeAvailability('edge', { hasEdgeData: false }).reason).toBe('Edge data unavailable');
    });

    it('detects vertex data on parsed solids structurally', () => {
        expect(hasTessellationVertexData([{ vertices: new Float32Array([0, 0, 0]) }])).toBe(true);
        expect(hasTessellationVertexData([{ vertices: new Float32Array(0) }, {}])).toBe(false);
        expect(hasTessellationVertexData([])).toBe(false);
    });
});

describe('createSelectionDetail', () => {
    it('builds a detail keyed by generation, occurrence, solid, kind and local id', () => {
        const detail = createSelectionDetail('edge', 3, 2, 'edge', 7, 'inst-a');
        expect(detail).toEqual({ generation: 3, occurrenceId: 'inst-a', solidId: 2, kind: 'edge', localId: 7 });
        expect(detail !== undefined && selectionDetailKey(detail)).toBe('3|inst-a|2|edge|7');
    });

    it('rejects disallowed kinds and unusable ids', () => {
        expect(createSelectionDetail('auto', 1, 1, 'vertex', 1)).toBeUndefined();
        expect(createSelectionDetail('edge', 1, 1, 'face', 1)).toBeUndefined();
        expect(createSelectionDetail('face', -1, 1, 'face', 1)).toBeUndefined();
        expect(createSelectionDetail('face', 1.5, 1, 'face', 1)).toBeUndefined();
        expect(createSelectionDetail('face', 1, 0, 'face', 1)).toBeUndefined();
        expect(createSelectionDetail('face', 1, 1, 'face', 0)).toBeUndefined();
    });

    it('staleness follows the generation counter', () => {
        const detail: SelectionDetail = { generation: 2, solidId: 1, kind: 'face', localId: 4 };
        expect(isSelectionDetailCurrent(detail, 2)).toBe(true);
        expect(isSelectionDetailCurrent(detail, 3)).toBe(false);
        expect(clearStaleSelectionDetail(detail, 3)).toBeUndefined();
        expect(clearStaleSelectionDetail(detail, 2)).toBe(detail);
        expect(clearStaleSelectionDetail(undefined, 2)).toBeUndefined();
    });
});

describe('decideSelectionEscape', () => {
    it('clears any present detail first and falls through without one', () => {
        const detail: SelectionDetail = { generation: 1, solidId: 1, kind: 'vertex', localId: 2 };
        expect(decideSelectionEscape(detail)).toBe('clear-detail');
        expect(decideSelectionEscape(undefined)).toBe('fall-through');
    });
});

describe('body grouping', () => {
    const solids = [
        { solidId: 1, bodyId: 'body-a' },
        { solidId: 2, bodyId: 'body-a' },
        { solidId: 3, bodyId: 'body-b' },
        { solidId: 4, bodyId: 'body-a', occurrenceId: 'inst-1' },
        { solidId: 5, bodyId: 'body-a', occurrenceId: 'inst-1' },
        { solidId: 6 },
        { solidId: 7 }
    ];

    it('groups by occurrence + body, preserving input order', () => {
        expect(groupBodySelectionSolidIds(1, solids)).toEqual([1, 2]);
        expect(groupBodySelectionSolidIds(4, solids)).toEqual([4, 5]);
    });

    it('never groups unattributed solids together and tolerates unknown clicks', () => {
        expect(groupBodySelectionSolidIds(6, solids)).toEqual([6]);
        expect(groupBodySelectionSolidIds(99, solids)).toEqual([99]);
    });

    it('excludes hidden solids from a body group', () => {
        expect(groupBodySelectionSolidIds(1, solids, new Set([2]))).toEqual([1]);
        expect(groupBodySelectionSolidIds(1, solids, new Set([1]))).toEqual([1]);
        expect(groupBodySelectionSolidIds(4, solids, new Set([5]))).toEqual([4]);
    });

    it('labels groups by body label, then body id, then the Solid fallback', () => {
        expect(resolveBodySelectionLabel({ solidId: 3, bodyId: 'b1', bodyLabel: 'Clad' })).toBe('Clad');
        expect(resolveBodySelectionLabel({ solidId: 3, bodyId: 'b1' })).toBe('b1');
        expect(resolveBodySelectionLabel({ solidId: 3 })).toBe('Solid 3');
    });
});

describe('candidate ranking', () => {
    const candidates = [
        { id: 'far-near-depth', distancePx: 4, depth: 30, tieBreakId: selectionCandidateTieBreakId(2, 'edge', 1) },
        { id: 'near', distancePx: 1, depth: 50, tieBreakId: selectionCandidateTieBreakId(9, 'edge', 9) },
        { id: 'tie-b', distancePx: 4, depth: 10, tieBreakId: selectionCandidateTieBreakId(1, 'edge', 8) },
        { id: 'tie-a', distancePx: 4, depth: 10, tieBreakId: selectionCandidateTieBreakId(1, 'edge', 3) }
    ];

    it('ranks by distance, then depth, then deterministic id', () => {
        expect(rankSelectionCandidates(candidates).map((candidate) => candidate.id)).toEqual(['near', 'tie-a', 'tie-b', 'far-near-depth']);
        expect(pickBestSelectionCandidate(candidates)?.id).toBe('near');
        expect(candidates[0].id).toBe('far-near-depth');
    });

    it('drops non-finite distances and ranks non-finite depths last at equal distance', () => {
        const ranked = rankSelectionCandidates([
            { id: 'bad', distancePx: Number.NaN, depth: 1, tieBreakId: 'a' },
            { id: 'no-depth', distancePx: 2, depth: Number.NaN, tieBreakId: 'a' },
            { id: 'finite-depth', distancePx: 2, depth: 99, tieBreakId: 'z' }
        ]);
        expect(ranked.map((candidate) => candidate.id)).toEqual(['finite-depth', 'no-depth']);
        expect(pickBestSelectionCandidate([])).toBeUndefined();
    });
});

describe('decideSelectionClick', () => {
    it('auto passes through untouched, hit or miss', () => {
        expect(decideSelectionClick({ mode: 'auto', generation: 1, additive: false, toolActive: false })).toEqual({
            action: 'passthrough-auto'
        });
        expect(
            decideSelectionClick({
                mode: 'auto',
                generation: 1,
                additive: true,
                toolActive: false,
                hit: { solidId: 1, kind: 'face', localId: 2 }
            })
        ).toEqual({ action: 'passthrough-auto' });
    });

    it('tool picks outrank every mode', () => {
        expect(
            decideSelectionClick({
                mode: 'edge',
                generation: 1,
                additive: false,
                toolActive: true,
                hit: { solidId: 1, kind: 'edge', localId: 2 }
            })
        ).toEqual({ action: 'tool-pick' });
    });

    it('selects a single detail for an allowed hit in explicit modes', () => {
        const decision = decideSelectionClick({
            mode: 'vertex',
            generation: 5,
            additive: true,
            toolActive: false,
            hasVertexData: true,
            hit: { solidId: 2, kind: 'vertex', localId: 8, occurrenceId: 'inst-1' }
        });
        expect(decision).toEqual({
            action: 'select-detail',
            detail: { generation: 5, occurrenceId: 'inst-1', solidId: 2, kind: 'vertex', localId: 8 }
        });
    });

    it('a disallowed hit is a miss: plain clears, additive preserves, never a fallback kind', () => {
        const base = {
            mode: 'edge' as const,
            generation: 1,
            toolActive: false,
            hit: { solidId: 1, kind: 'face' as const, localId: 3 }
        };
        expect(decideSelectionClick({ ...base, additive: false })).toEqual({ action: 'clear-selection' });
        expect(decideSelectionClick({ ...base, additive: true })).toEqual({ action: 'preserve-selection' });
        expect(decideSelectionClick({ mode: 'edge', generation: 1, additive: false, toolActive: false })).toEqual({
            action: 'clear-selection'
        });
    });

    it('vertex mode without vertex data reports unavailable instead of selecting', () => {
        expect(
            decideSelectionClick({
                mode: 'vertex',
                generation: 1,
                additive: false,
                toolActive: false,
                hasVertexData: false,
                hit: { solidId: 1, kind: 'vertex', localId: 1 }
            })
        ).toEqual({ action: 'unavailable', reason: 'Vertex data unavailable' });
    });
});

describe('selectionDetailStatusLabel', () => {
    it('formats kind, owner and local id, with the Solid fallback owner', () => {
        const edge: SelectionDetail = { generation: 1, solidId: 2, kind: 'edge', localId: 7 };
        expect(selectionDetailStatusLabel(edge, 'Body 2')).toBe('Edge · Body 2 · Edge 7');
        expect(selectionDetailStatusLabel(edge)).toBe('Edge · Solid 2 · Edge 7');
        const solid: SelectionDetail = { generation: 1, solidId: 2, kind: 'solid', localId: 2 };
        expect(selectionDetailStatusLabel(solid, 'Body 2')).toBe('Solid · Body 2');
    });
});
