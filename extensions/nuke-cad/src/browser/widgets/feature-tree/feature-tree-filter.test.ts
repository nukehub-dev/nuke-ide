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
import { filterFeatureTree, type FeatureTreeStatusFilter } from './feature-tree-filter';

const doc: NukeCadDocument = {
    version: 3,
    name: 'Test assembly',
    parameters: {},
    datums: [{ id: 'base', name: 'Reference plane', kind: 'XY' }],
    sketches: [{ id: 's1', name: 'Section', datumId: 'base', primitives: [], constraints: [] }],
    curves: [{ id: 'c1', name: 'Trajectory', source: { kind: 'points' }, samples: [] }],
    bodies: [
        { id: 'b1', name: 'Pellet', label: 'core', material: 'UO2' },
        { id: 'b2', name: 'Can', material: 'Zircaloy' }
    ],
    features: [
        { id: 'f1', type: 'pad', name: 'Cylinder', sketchId: 's1', body: 'b1', params: { length: 8 }, suppressed: false, dependsOn: [] },
        {
            id: 'f2',
            type: 'linearPattern',
            name: 'Stack',
            body: 'b1',
            params: { source: 'f1', count: 3, spacing: 10 },
            suppressed: false,
            dependsOn: ['f1']
        },
        { id: 'f3', type: 'translate', name: 'Offset', body: 'b1', params: { vector: [2, 0, 0] }, suppressed: true, dependsOn: ['f2'] },
        {
            id: 'f4',
            type: 'import',
            name: 'Jacket',
            body: 'b2',
            params: { sourcePath: './parts/cover.step' },
            suppressed: false,
            dependsOn: []
        }
    ],
    assembly: {
        instances: [
            { id: 'outer', part: 'body:b2', placement: { position: [0, 0, 0], orientation: [0, 0, 0, 1] } },
            { id: 'inner', part: 'body:b1', placement: { position: [0, 0, 0], orientation: [0, 0, 0, 1] } }
        ],
        connectors: [],
        mates: [{ id: 'joint', type: 'slider', instanceA: 'outer', instanceB: 'inner', connectorA: 'axis', connectorB: 'center' }],
        groundedInstanceId: 'outer'
    }
};

const results = new Map<string, FeatureResult>([
    ['f1', { featureId: 'f1', status: 'built' }],
    ['f2', { featureId: 'f2', status: 'failed', error: 'Cannot build pattern' }],
    ['f4', { featureId: 'f4', status: 'stale' }]
]);

function search(query: string, status: FeatureTreeStatusFilter = 'all') {
    return filterFeatureTree(doc, results, query, status);
}

describe('Feature Tree filters', () => {
    it('shows every section for a blank query and preserves document order and row identity', () => {
        const rows = search('  ');
        expect(rows.count).toBe(12);
        expect(rows.features).toBe(doc.features);
        expect(rows.instances).toBe(doc.assembly?.instances);
        expect(rows.mates).toBe(doc.assembly?.mates);
        expect(search('missing').count).toBe(0);
        expect(filterFeatureTree({ ...doc, assembly: undefined }, results, '', 'all').count).toBe(9);
    });

    it('matches names, labels, material tags and target body ids without changing the underlying rows', () => {
        for (const query of ['pellet', 'CORE', '  uo2  ', 'b1']) {
            const rows = search(query);
            expect(rows.bodies).toEqual([doc.bodies[0]]);
            expect(rows.features).toEqual(doc.features.slice(0, 3));
            expect(rows.features[1]).toBe(doc.features[1]);
        }
        expect(search('UO2').count).toBe(4);
        expect(search('UO2', 'failed').features).toEqual([doc.features[1]]);
        expect(search('UO2', 'failed').count).toBe(1);
        expect(search('zircaloy', 'failed').count).toBe(0);
    });

    it('filters by build result independently from suppression and treats missing results as stale', () => {
        expect(search('', 'failed').count).toBe(1);
        expect(search('', 'stale').features).toEqual(doc.features.slice(2));
        expect(search('', 'suppressed').features).toEqual([doc.features[2]]);
        const rebuilt = new Map(results);
        rebuilt.set('f1', { featureId: 'f1', status: 'cached' });
        rebuilt.set('f3', { featureId: 'f3', status: 'built' });
        expect(filterFeatureTree(doc, rebuilt, '', 'stale').features).toEqual([doc.features[3]]);
        expect(filterFeatureTree(doc, rebuilt, '', 'suppressed').features).toEqual([doc.features[2]]);
    });

    it('matches feature ids, command labels, raw feature types and import sources', () => {
        for (const query of ['f2', 'linear pattern', 'LinearPattern']) {
            expect(search(query).features).toEqual([doc.features[1]]);
        }
        expect(search('move').features).toEqual([doc.features[2]]);
        expect(search('COVER.step').features).toEqual([doc.features[3]]);
    });

    it('includes the target and tool body names displayed on boolean rows', () => {
        const booleanDoc: NukeCadDocument = {
            ...doc,
            features: [{ ...doc.features[0], type: 'booleanCut', params: { targetBody: 'b1', toolBodies: ['b2'] } }]
        };
        for (const query of ['pellet', 'can', 'boolean cut', 'UO2']) {
            expect(filterFeatureTree(booleanDoc, results, query, 'all').features).toEqual(booleanDoc.features);
        }
        expect(filterFeatureTree(booleanDoc, results, 'zircaloy', 'all').features).toEqual([]);
    });

    it('matches the displayed datums, sketches, curve kinds, assembly parts and mate endpoints', () => {
        expect(search('reference').datums).toEqual(doc.datums);
        expect(search('S1').sketches).toEqual(doc.sketches);
        expect(search('points').curves).toEqual(doc.curves);
        expect(search('body:b1').instances).toEqual([doc.assembly?.instances[1]]);
        expect(search('grounded').instances).toEqual([doc.assembly?.instances[0]]);
        expect(search('slider').mates).toEqual(doc.assembly?.mates);
        expect(search('inner:center').mates).toEqual(doc.assembly?.mates);
        expect(search('outer', 'stale').count).toBe(0);
    });
});
