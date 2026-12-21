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
// ARISING FROM ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
// POSSIBILITY OF SUCH DAMAGE.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { describe, expect, it } from 'vitest';
import type { FilletParams } from '../../../common/cad-document';
import type { TopologyRef } from '../../../common/topology-refs';
import {
    applyDraftUpdate,
    chamferDraft,
    chamferPreviewForDraft,
    edgeListKeys,
    edgeRefIdentity,
    featurePreviewStatusText,
    filletDraft,
    filletPreviewForDraft,
    isFullRevolutionAngle,
    pocketDraft,
    pocketPreviewForDraft,
    removeEdgeAt,
    revolveDraft,
    revolvePreviewForDraft,
    validateChamfer,
    validateFillet,
    validatePocket,
    validateRevolveEditor
} from './feature-editor-drafts';

const edge = (featureId: string): TopologyRef => ({
    featureId,
    kind: 'edge',
    fingerprint: { curveType: 'line', length: 1, start: [0, 0, 0], end: [1, 0, 0] }
});
const face: TopologyRef = {
    featureId: 'support',
    kind: 'face',
    fingerprint: { surfaceType: 'plane', area: 1, center: [0, 0, 1] }
};

describe('Pocket draft', () => {
    it('hydrates create defaults and serializes a blind pocket like the existing payload', () => {
        expect(pocketDraft()).toEqual({
            length: '1',
            axis: 'z',
            end: 'blind',
            symmetric: false,
            twoSided: false,
            angle: '',
            upToBody: '',
            upToFace: undefined
        });
        expect(validatePocket(pocketDraft({ length: 3, axis: 'x', symmetric: true, twoSided: true, angle: -2.5 }))).toEqual({
            ok: true,
            params: { length: 3, axis: 'x', symmetric: true, twoSided: true, angle: -2.5 }
        });
    });
    it('round-trips every end without sending stale hidden options', () => {
        const draft = pocketDraft({
            length: 5,
            axis: 'y',
            symmetric: true,
            twoSided: true,
            end: 'upToFirst',
            upToBody: 'target',
            angle: 4
        });
        expect(validatePocket(draft)).toEqual({
            ok: true,
            params: { end: 'upToFirst', axis: 'y', symmetric: false, upToBody: 'target', angle: 4 }
        });
        expect(validatePocket({ ...draft, end: 'upToLast', upToBody: '' })).toEqual({
            ok: true,
            params: { end: 'upToLast', axis: 'y', symmetric: false, angle: 4 }
        });
        expect(validatePocket({ ...draft, end: 'throughAll' })).toEqual({
            ok: true,
            params: { end: 'throughAll', axis: 'y', symmetric: false, angle: 4 }
        });
        expect(validatePocket({ ...draft, end: 'blind' })).toEqual({
            ok: true,
            params: { length: 5, axis: 'y', symmetric: true, twoSided: true, angle: 4 }
        });
    });
    it('requires a face only for the upToFace end and never sends body+face together', () => {
        const draft = { ...pocketDraft({ length: 5, upToBody: 'target' }), end: 'upToFace' as const };
        expect(validatePocket(draft)).toMatchObject({ ok: false, field: 'face' });
        expect(validatePocket({ ...draft, upToFace: face })).toEqual({
            ok: true,
            params: { end: 'upToFace', axis: 'z', symmetric: false, upToFace: face }
        });
        // Legacy face-only params hydrate to the face end.
        expect(pocketDraft({ upToFace: face }).end).toBe('upToFace');
    });
    it.each(['', '0', '-5', '1e', '0x2', 'Infinity', 'NaN'])('rejects invalid blind length %j', (length) => {
        expect(validatePocket({ ...pocketDraft(), length })).toMatchObject({ ok: false, field: 'length' });
    });
    it.each(['90', '-90', '91', '1e', 'no'])('rejects invalid draft angle %j; blank/zero is straight', (angle) => {
        expect(validatePocket({ ...pocketDraft(), angle })).toMatchObject({ ok: false, field: 'angle' });
    });
    it('omits a blank or zero draft angle', () => {
        for (const angle of ['', '0', '-0']) {
            expect(validatePocket({ ...pocketDraft(), angle })).toEqual({ ok: true, params: { length: 1, axis: 'z', symmetric: false } });
        }
    });
    it('distinguishes field errors, valid-no-preview, and preview requests', () => {
        expect(pocketPreviewForDraft({ ...pocketDraft(), length: '' }, 'sketch-1', 'body-1')).toMatchObject({
            kind: 'invalid',
            field: 'length'
        });
        expect(pocketPreviewForDraft({ ...pocketDraft(), end: 'throughAll' }, 'sketch-1', 'body-1')).toMatchObject({
            kind: 'valid-no-preview'
        });
        expect(pocketPreviewForDraft(pocketDraft(), undefined, 'body-1')).toMatchObject({ kind: 'valid-no-preview' });
        expect(pocketPreviewForDraft(pocketDraft(), 'sketch-1', 'body-1')).toEqual({
            kind: 'preview',
            request: { type: 'pocket', sketchId: 'sketch-1', bodyId: 'body-1', params: { length: 1, axis: 'z', symmetric: false } }
        });
        // A stale hidden up-to body does not block the blind preview because it is never serialized.
        expect(pocketPreviewForDraft({ ...pocketDraft(), upToBody: 'target' }, 'sketch-1')).toMatchObject({ kind: 'preview' });
    });
});

describe('Revolve/Groove draft', () => {
    it('hydrates defaults and round-trips the blind payload (end omitted)', () => {
        expect(revolveDraft()).toEqual({ axis: 'z', angle: '90', end: 'blind', upToBody: '', upToFace: undefined });
        expect(validateRevolveEditor(revolveDraft({ axis: 'y', angle: 120 }))).toEqual({
            ok: true,
            params: { axis: 'y', angle: 120 }
        });
        expect(validateRevolveEditor(revolveDraft({ axis: 'y', angle: 360 }))).toMatchObject({ ok: true });
    });
    it('sends end conditions without a blind length, body+face, or stale limits', () => {
        const draft = revolveDraft({ axis: 'x', angle: 180, end: 'upToLast', upToBody: 'target' });
        expect(validateRevolveEditor(draft)).toEqual({
            ok: true,
            params: { axis: 'x', angle: 180, end: 'upToLast', upToBody: 'target' }
        });
        expect(validateRevolveEditor({ ...draft, end: 'throughAll' })).toEqual({
            ok: true,
            params: { axis: 'x', angle: 180, end: 'throughAll' }
        });
        expect(validateRevolveEditor({ ...draft, end: 'upToFace' })).toMatchObject({ ok: false, field: 'face' });
        expect(validateRevolveEditor({ ...draft, end: 'upToFace', upToFace: face })).toEqual({
            ok: true,
            params: { axis: 'x', angle: 180, end: 'upToFace', upToFace: face }
        });
        expect(revolveDraft({ axis: 'x', angle: 90, upToFace: face }).end).toBe('upToFace');
    });
    it.each(['0', '-1', '361', '', '1e', 'Infinity'])('rejects revolve angle %j outside (0, 360]', (angle) => {
        expect(validateRevolveEditor({ ...revolveDraft(), angle })).toMatchObject({ ok: false, field: 'angle' });
    });
    it('previews revolve standalone, groove only against a body, and non-blind ends never', () => {
        expect(revolvePreviewForDraft(revolveDraft(), 'revolve', 'sketch-1')).toEqual({
            kind: 'preview',
            request: { type: 'revolve', sketchId: 'sketch-1', params: { axis: 'z', angle: 90 } }
        });
        // Additive revolve previews build standalone even when create mode targets an existing body.
        expect(revolvePreviewForDraft(revolveDraft(), 'revolve', 'sketch-1', 'body-1')).toEqual({
            kind: 'preview',
            request: { type: 'revolve', sketchId: 'sketch-1', params: { axis: 'z', angle: 90 } }
        });
        expect(revolvePreviewForDraft(revolveDraft(), 'groove', 'sketch-1')).toMatchObject({ kind: 'valid-no-preview' });
        expect(revolvePreviewForDraft(revolveDraft(), 'groove', 'sketch-1', 'body-1')).toMatchObject({
            kind: 'preview',
            request: { type: 'groove', bodyId: 'body-1' }
        });
        expect(revolvePreviewForDraft({ ...revolveDraft(), end: 'upToFirst' }, 'revolve', 'sketch-1')).toMatchObject({
            kind: 'valid-no-preview'
        });
        expect(revolvePreviewForDraft({ ...revolveDraft(), angle: '0' }, 'revolve', 'sketch-1')).toMatchObject({
            kind: 'invalid',
            field: 'angle'
        });
    });
});

describe('Fillet draft', () => {
    it('requires at least one edge and a positive finite radius', () => {
        expect(validateFillet(filletDraft())).toMatchObject({ ok: false, field: 'edges' });
        expect(validateFillet({ ...filletDraft(), edges: [edge('a')] })).toEqual({
            ok: true,
            params: { edges: [edge('a')], radius: 1 }
        });
        for (const radius of ['', '0', '-1', '1e', '0x2', 'Infinity']) {
            expect(validateFillet({ ...filletDraft(), radius, edges: [edge('a')] })).toMatchObject({ ok: false, field: 'radius' });
        }
    });
    it('round-trips an edited fillet and copies the edge array', () => {
        const params: FilletParams = { edges: [edge('a'), edge('b')], radius: 2.5 };
        const draft = filletDraft(params);
        const result = validateFillet(draft);
        expect(result).toEqual({ ok: true, params });
        if (result.ok) {
            expect(result.params.edges).not.toBe(draft.edges);
            expect(result.params.edges).not.toBe(params.edges);
        }
        expect(filletDraft({ edges: [] }).radius).toBe('1');
    });
    it('classifies preview by target body', () => {
        const draft = filletDraft({ edges: [edge('a')], radius: 1 });
        expect(filletPreviewForDraft(draft, undefined)).toMatchObject({ kind: 'valid-no-preview' });
        expect(filletPreviewForDraft(draft, 'body-1')).toEqual({
            kind: 'preview',
            request: { type: 'fillet', bodyId: 'body-1', params: { edges: [edge('a')], radius: 1 } }
        });
        expect(filletPreviewForDraft(filletDraft(), 'body-1')).toMatchObject({ kind: 'invalid', field: 'edges' });
    });
    it('removes one edge without mutating the list', () => {
        const edges = [edge('a'), edge('b'), edge('c')];
        expect(removeEdgeAt(edges, 1)).toEqual([edge('a'), edge('c')]);
        expect(edges).toHaveLength(3);
        expect(removeEdgeAt(edges, 9)).toEqual(edges);
    });
});

describe('Chamfer draft', () => {
    const picked = [edge('a')];
    it('round-trips all three modes sending only the active fields', () => {
        expect(validateChamfer(chamferDraft({ edges: picked, distance: 2 }))).toEqual({
            ok: true,
            params: { edges: picked, distance: 2 }
        });
        expect(validateChamfer(chamferDraft({ edges: picked, distances: [1, 3] }))).toEqual({
            ok: true,
            params: { edges: picked, distances: [1, 3] }
        });
        expect(validateChamfer(chamferDraft({ edges: picked, distance: 2, angle: 30 }))).toEqual({
            ok: true,
            params: { edges: picked, distance: 2, angle: 30 }
        });
    });
    it('infers the edit mode like the existing dialog (distances, then angle, then symmetric)', () => {
        expect(chamferDraft({ edges: picked, distances: [2, 4] })).toMatchObject({ mode: 'twoDistance', distance: '2', distance2: '4' });
        expect(chamferDraft({ edges: picked, distance: 2, angle: 30 })).toMatchObject({
            mode: 'distanceAngle',
            distance: '2',
            angle: '30'
        });
        expect(chamferDraft({ edges: picked, distance: 2 })).toMatchObject({ mode: 'symmetric', distance: '2' });
        expect(chamferDraft()).toMatchObject({ mode: 'symmetric', distance: '1', distance2: '1', angle: '45', edges: [] });
    });
    it('validates each mode independently and ignores inactive text', () => {
        const base = chamferDraft({ edges: picked, distance: 1 });
        expect(validateChamfer({ ...base, edges: [] })).toMatchObject({ ok: false, field: 'edges' });
        expect(validateChamfer({ ...base, distance: '0' })).toMatchObject({ ok: false, field: 'distance' });
        expect(validateChamfer({ ...base, mode: 'twoDistance', distance2: '1e' })).toMatchObject({
            ok: false,
            field: 'distance2'
        });
        expect(validateChamfer({ ...base, mode: 'distanceAngle', angle: '90' })).toMatchObject({ ok: false, field: 'angle' });
        expect(validateChamfer({ ...base, mode: 'distanceAngle', angle: '0' })).toMatchObject({ ok: false, field: 'angle' });
        // Stale angle/distance2 text does not leak into a symmetric payload.
        expect(validateChamfer({ ...base, angle: 'junk', distance2: '' })).toEqual({
            ok: true,
            params: { edges: picked, distance: 1 }
        });
    });
    it('classifies preview by target body', () => {
        const draft = chamferDraft({ edges: picked, distance: 1 });
        expect(chamferPreviewForDraft(draft, undefined)).toMatchObject({ kind: 'valid-no-preview' });
        expect(chamferPreviewForDraft(draft, 'body-1')).toMatchObject({ kind: 'preview', request: { type: 'chamfer', bodyId: 'body-1' } });
        expect(chamferPreviewForDraft({ ...draft, distance: '' }, 'body-1')).toMatchObject({ kind: 'invalid', field: 'distance' });
    });
});

describe('shared editor helpers', () => {
    it('applies value and reducer draft updates without mutating the previous draft', () => {
        const base = pocketDraft();
        const next = applyDraftUpdate(base, { ...base, length: '4' });
        expect(next.length).toBe('4');
        expect(base.length).toBe('1');
        const appended = applyDraftUpdate({ ...base, length: '4' }, (previous) => ({ ...previous, length: `${previous.length}5` }));
        expect(appended.length).toBe('45');
    });
    it('recognizes only a numeric 360° angle as a full revolution', () => {
        expect(isFullRevolutionAngle('360')).toBe(true);
        expect(isFullRevolutionAngle(' 360.0 ')).toBe(true);
        expect(isFullRevolutionAngle('3.6e2')).toBe(true);
        expect(isFullRevolutionAngle('360.5')).toBe(false);
        expect(isFullRevolutionAngle('')).toBe(false);
        expect(isFullRevolutionAngle('360deg')).toBe(false);
    });
    it('describes preview availability and host status', () => {
        expect(featurePreviewStatusText({ enabled: false, canPreview: false, unavailableReason: 'Non-blind ends cannot preview.' })).toBe(
            'Non-blind ends cannot preview.'
        );
        expect(featurePreviewStatusText({ enabled: true, canPreview: false })).toBe('Correct the highlighted fields to preview.');
        expect(featurePreviewStatusText({ enabled: true, canPreview: true })).toBe('Building…');
        expect(featurePreviewStatusText({ enabled: false, canPreview: true })).toBe('Show the preview in the viewport.');
        expect(featurePreviewStatusText({ enabled: false, canPreview: true, status: 'Building…' })).toBe(
            'Show the preview in the viewport.'
        );
        expect(featurePreviewStatusText({ enabled: true, canPreview: true, status: 'Ready' })).toBe('Ready');
        expect(featurePreviewStatusText({ enabled: true, canPreview: true, status: 'Preview build failed.' })).toBe(
            'Preview build failed.'
        );
    });
    it('keeps stable unique edge list keys across removals and duplicates', () => {
        const a = edge('a');
        const b = edge('b');
        const keys = edgeListKeys([a, b, a]);
        expect(keys).toHaveLength(3);
        expect(new Set(keys).size).toBe(3);
        expect(keys[0]).toBe(edgeRefIdentity(a));
        expect(edgeListKeys(removeEdgeAt([a, b, a], 0))[0]).toBe(edgeRefIdentity(b));
    });
});
