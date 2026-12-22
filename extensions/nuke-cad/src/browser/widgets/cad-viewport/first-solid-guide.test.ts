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
import type { NukeCadDocument } from '../../../common/cad-document';
import type { FeatureResult } from '../../../common/nuke-cad-protocol';
import { firstSolidStep, hasGuideProfile } from './first-solid-guide';

const rectangle = ['a', 'b', 'c', 'd'].map((p1Id, index, points) => ({
    type: 'line',
    p1Id,
    p2Id: points[(index + 1) % points.length]
}));
const sketch = {
    id: 's',
    name: 'Sketch 1',
    datumId: 'datum-xy',
    constraints: [],
    primitives: rectangle.map(({ type, p1Id, p2Id }) => ({ type, p1_id: p1Id, p2_id: p2Id }))
};

function makeStore() {
    const document: NukeCadDocument = {
        name: 'Untitled',
        version: 3,
        datums: [],
        parameters: {},
        features: [],
        bodies: [],
        curves: [],
        sketches: [sketch]
    };
    return { document, documentEpoch: 2, uri: 'file:///box.nuke-cad', dirty: false, featureResults: new Map<string, FeatureResult>() };
}

describe('first solid guide', () => {
    it('recognizes live and saved loops, excluding stray points, unfinished edges and construction lines', () => {
        expect(hasGuideProfile(rectangle)).toBe(true);
        expect(hasGuideProfile(sketch.primitives)).toBe(true);
        expect(hasGuideProfile([{ type: 'point' }])).toBe(false);
        expect(hasGuideProfile(rectangle.slice(1))).toBe(false);
        expect(hasGuideProfile(rectangle.map((edge) => ({ ...edge, construction: true })))).toBe(false);
        expect(hasGuideProfile([{ type: 'circle' }])).toBe(true);
    });

    it('offers the guide on a blank document and keeps opt-in local to that document', () => {
        const store = makeStore();
        store.document.sketches = [];
        expect(firstSolidStep(store, undefined, false, false)).toBe('offer');
        store.document.sketches.push(sketch);
        expect(firstSolidStep(store, undefined, false, false)).toBeUndefined();
        expect(firstSolidStep(store, 1, false, false)).toBeUndefined();
        expect(firstSolidStep(store, 2, false, false)).toBe('pad');
        store.document.sketches.push({ ...sketch, id: 'another' });
        expect(firstSolidStep(store, 2, false, false)).toBeUndefined();
    });

    it('offers editing before saving an empty sketch and opens Pad only after a save', () => {
        const store = { ...makeStore(), uri: undefined };
        store.document.sketches = [{ ...sketch, primitives: [] }];
        expect(firstSolidStep(store, 2, false, false)).toBe('edit');
        store.document.sketches = [sketch];
        expect(firstSolidStep(store, 2, false, false)).toBe('save');
    });

    it('requires a saved, built and rendered Pad and follows undo back to the sketch', () => {
        const store = makeStore();
        store.document.features.push({
            id: 'p',
            name: 'Pad',
            type: 'pad',
            body: 'b',
            sketchId: 's',
            params: { length: 1 },
            suppressed: false,
            dependsOn: []
        });
        expect(firstSolidStep(store, 2, true, false)).toBe('rebuild');
        expect(firstSolidStep(store, 2, false, true)).toBe('pending');
        store.featureResults.set('p', { featureId: 'p', status: 'built' });
        expect(firstSolidStep(store, 2, false, false)).toBe('pending');
        expect(firstSolidStep({ ...store, dirty: true }, 2, false, true)).toBe('pending');
        expect(firstSolidStep(store, 2, false, true)).toBe('done');
        store.document.features.pop();
        expect(firstSolidStep(store, 2, false, true)).toBe('pad');
    });
});
