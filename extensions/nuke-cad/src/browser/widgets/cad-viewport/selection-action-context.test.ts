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
import type { EdgeFingerprint, FaceFingerprint, TopologyRef } from '../../../common/topology-refs';
import {
    SelectionActionPrefillAdapter,
    featureEditorPrefillFromContext,
    normalizeSelectionCreationContext,
    selectionContextMatches,
    sketchOnFacePrefillFromContext,
    type SelectionActionCreationContext,
    type SelectionActionStamp
} from './selection-action-context';

const STAMP: SelectionActionStamp = {
    documentEpoch: 2,
    documentRevision: 5,
    meshGeneration: 9,
    buildStamp: 'build-a'
};

const EDGE_FP: EdgeFingerprint = {
    curveType: 'line',
    length: 4,
    start: [0, 0, 0],
    end: [4, 0, 0]
};

const FACE_FP: FaceFingerprint = {
    surfaceType: 'plane',
    area: 16,
    center: [0, 0, 0],
    normal: [0, 0, 1]
};

const EDGE_REF: TopologyRef = { featureId: 'pad-1', kind: 'edge', fingerprint: EDGE_FP };
const FACE_REF: TopologyRef = { featureId: 'pad-1', kind: 'face', fingerprint: FACE_FP };

function featureContext(): SelectionActionCreationContext {
    return {
        kind: 'feature',
        actionId: 'fillet',
        type: 'fillet',
        bodyId: 'body-1',
        edges: [EDGE_REF],
        tangentChain: false,
        stamp: STAMP,
        selectionKey: 'selection-1',
        occurrenceId: 'instance-a'
    };
}

function sketchContext(): SelectionActionCreationContext {
    return {
        kind: 'sketch-on-face',
        actionId: 'sketchOnFace',
        bodyId: 'body-1',
        faceRef: FACE_REF,
        datum: { kind: 'face', reference: FACE_REF, offset: 0 },
        stamp: STAMP,
        selectionKey: 'selection-1'
    };
}

function measureContext(): SelectionActionCreationContext {
    return {
        kind: 'measure',
        actionId: 'measure',
        tool: 'distance',
        startsFreshMode: false,
        point: [1, 2, 3],
        stamp: STAMP,
        selectionKey: 'selection-1'
    };
}

describe('selection action creation context', () => {
    it('normalizes and deep-freezes valid feature, sketch, and measure contexts', () => {
        const feature = normalizeSelectionCreationContext(featureContext());
        expect(feature?.kind).toBe('feature');
        expect(Object.isFrozen(feature)).toBe(true);
        expect(feature?.kind === 'feature' && Object.isFrozen(feature.edges)).toBe(true);
        expect(feature?.kind === 'feature' && Object.isFrozen(feature.edges[0].fingerprint)).toBe(true);
        expect(feature?.kind === 'feature' && feature.tangentChain).toBe(false);

        const sketch = normalizeSelectionCreationContext(sketchContext());
        expect(sketch?.kind).toBe('sketch-on-face');
        expect(Object.isFrozen(sketch)).toBe(true);
        expect(sketch?.kind === 'sketch-on-face' && Object.isFrozen(sketch.faceRef)).toBe(true);

        const measure = normalizeSelectionCreationContext(measureContext());
        expect(measure?.kind).toBe('measure');
        expect(measure?.kind === 'measure' && measure.point).toEqual([1, 2, 3]);
        expect(Object.isFrozen(measure)).toBe(true);
    });

    it('rejects malformed contexts without mutating them', () => {
        expect(normalizeSelectionCreationContext(undefined)).toBeUndefined();
        expect(normalizeSelectionCreationContext({ ...featureContext(), actionId: 'chamfer' })).toBeUndefined();
        expect(normalizeSelectionCreationContext({ ...featureContext(), edges: [] })).toBeUndefined();
        expect(
            normalizeSelectionCreationContext({
                ...featureContext(),
                edges: [{ ...FACE_REF, kind: 'face' }]
            })
        ).toBeUndefined();
        expect(normalizeSelectionCreationContext({ ...featureContext(), bodyId: '' })).toBeUndefined();
        expect(
            normalizeSelectionCreationContext({ ...sketchContext(), datum: { kind: 'face', reference: FACE_REF, offset: Number.NaN } })
        ).toBeUndefined();
        expect(
            normalizeSelectionCreationContext({
                ...sketchContext(),
                datum: {
                    kind: 'face',
                    reference: { ...FACE_REF, featureId: 'other' },
                    offset: 0
                }
            })
        ).toBeUndefined();
        expect(normalizeSelectionCreationContext({ ...measureContext(), tool: 'invalid' })).toBeUndefined();
        expect(normalizeSelectionCreationContext({ ...measureContext(), point: [1, Number.NaN, 3] })).toBeUndefined();
        expect(
            normalizeSelectionCreationContext({ ...measureContext(), stamp: { ...STAMP, documentRevision: Number.NaN } })
        ).toBeUndefined();
    });

    it('arms and consumes a context once against matching stamp/selection/action', () => {
        const adapter = new SelectionActionPrefillAdapter();
        expect(adapter.arm(featureContext())).toBe(true);
        expect(adapter.hasPending).toBe(true);
        expect(Object.isFrozen(adapter.pending)).toBe(true);

        const consumed = adapter.consume({
            stamp: { ...STAMP },
            selectionKey: 'selection-1',
            actionId: 'fillet'
        });
        expect(consumed?.kind).toBe('feature');
        expect(adapter.hasPending).toBe(false);
        expect(adapter.consume({ stamp: STAMP, selectionKey: 'selection-1', actionId: 'fillet' })).toBeUndefined();

        expect(adapter.arm(measureContext())).toBe(true);
        const staleStamp = adapter.consume({
            stamp: { ...STAMP, documentRevision: 6 },
            selectionKey: 'selection-1',
            actionId: 'measure'
        });
        expect(staleStamp).toBeUndefined();
        expect(adapter.hasPending).toBe(false);

        expect(adapter.arm(measureContext())).toBe(true);
        expect(adapter.consume({ stamp: STAMP, selectionKey: 'selection-2', actionId: 'measure' })).toBeUndefined();
        expect(adapter.arm(measureContext())).toBe(true);
        expect(adapter.consume({ stamp: STAMP, selectionKey: 'selection-1', actionId: 'fillet' })).toBeUndefined();
        expect(adapter.arm({ ...measureContext(), tool: 'invalid' } as unknown as SelectionActionCreationContext)).toBe(false);
        expect(adapter.hasPending).toBe(false);
    });

    it('clears on cancel, editor change, model replacement, and disposal', () => {
        const adapter = new SelectionActionPrefillAdapter();
        for (const clear of ['cancel', 'editorChanged', 'modelReplaced', 'dispose'] as const) {
            expect(adapter.arm(featureContext())).toBe(true);
            expect(adapter.hasPending).toBe(true);
            adapter[clear]();
            expect(adapter.hasPending).toBe(false);
            expect(adapter.pending).toBeUndefined();
            expect(adapter.consume({ stamp: STAMP, selectionKey: 'selection-1' })).toBeUndefined();
        }
    });

    it('maps contexts to host prefill seeds and checks stamp/selection matches', () => {
        const feature = normalizeSelectionCreationContext(featureContext())!;
        expect(featureEditorPrefillFromContext(feature)).toEqual({
            type: 'fillet',
            bodyId: 'body-1',
            edges: [EDGE_REF],
            tangentChain: false
        });
        expect(sketchOnFacePrefillFromContext(feature)).toBeUndefined();

        const sketch = normalizeSelectionCreationContext(sketchContext())!;
        expect(sketchOnFacePrefillFromContext(sketch)).toEqual({
            datumKind: 'face',
            bodyId: 'body-1',
            reference: FACE_REF,
            offset: 0
        });
        expect(featureEditorPrefillFromContext(sketch)).toBeUndefined();

        expect(selectionContextMatches(feature, { stamp: STAMP, selectionKey: 'selection-1', actionId: 'fillet' })).toBe(true);
        expect(selectionContextMatches(feature, { stamp: STAMP, selectionKey: 'selection-1', actionId: 'chamfer' })).toBe(false);
        expect(selectionContextMatches(feature, { stamp: { ...STAMP, buildStamp: 'build-b' }, selectionKey: 'selection-1' })).toBe(false);
    });
});
