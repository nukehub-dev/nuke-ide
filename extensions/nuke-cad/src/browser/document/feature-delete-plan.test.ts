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
import { NUKE_CAD_SCHEMA_VERSION, type FeatureDef, type NukeCadDocument } from '../../common/cad-document';
import { cadFeatureDisplayName, isFeatureDeleteConfirmationStale, planFeatureDelete, type FeatureDeletePlan } from './feature-delete-plan';

function feature(partial: Partial<FeatureDef> & Pick<FeatureDef, 'id' | 'type'>): FeatureDef {
    return {
        name: partial.id,
        body: 'body-1',
        params: {},
        suppressed: false,
        dependsOn: [],
        ...partial
    };
}

function doc(features: FeatureDef[]): NukeCadDocument {
    return {
        version: NUKE_CAD_SCHEMA_VERSION,
        name: 'test',
        parameters: {},
        datums: [{ id: 'datum-xy', kind: 'XY', name: 'XY' }],
        bodies: [{ id: 'body-1', name: 'Body 1' }],
        sketches: [],
        features,
        curves: []
    };
}

function planOf(document: NukeCadDocument, rootId: string): FeatureDeletePlan {
    const result = planFeatureDelete(document, rootId);
    if (!result.ok) {
        throw new Error(result.error);
    }
    return result.plan;
}

describe('planFeatureDelete', () => {
    it('returns an explicit failure for a missing root', () => {
        const result = planFeatureDelete(doc([feature({ id: 'pad1', type: 'pad' })]), 'missing');
        expect(result).toEqual({ ok: false, error: "Feature 'missing' not found", rootId: 'missing' });
    });

    it('plans a lone feature with no dependents', () => {
        const plan = planOf(doc([feature({ id: 'pad1', type: 'pad', name: 'Pad A' })]), 'pad1');
        expect(plan.totalCount).toBe(1);
        expect(plan.dependentCount).toBe(0);
        expect(plan.removalIds).toEqual(['pad1']);
        expect(plan.directDependentIds).toEqual([]);
        expect(plan.rows[0]).toMatchObject({ id: 'pad1', name: 'Pad A', type: 'pad', typeLabel: 'Pad', isRoot: true });
    });

    it('walks a chain in document order with direct causes', () => {
        const plan = planOf(
            doc([
                feature({ id: 'a', type: 'pad', name: 'Pad A' }),
                feature({ id: 'b', type: 'pocket', name: 'Pocket B', dependsOn: ['a'] }),
                feature({ id: 'c', type: 'fillet', name: 'Fillet C', dependsOn: ['b'] })
            ]),
            'a'
        );
        expect(plan.removalIds).toEqual(['a', 'b', 'c']);
        expect(plan.directDependentIds).toEqual(['b']);
        expect(plan.rows[1].causes).toEqual([{ parentId: 'a', parentName: 'Pad A', parentType: 'pad', parentTypeLabel: 'Pad' }]);
        expect(plan.rows[2].directParentIds).toEqual(['b']);
        expect(plan.rows.map((row) => row.displayName)).toEqual(['Pad A', 'Pocket B', 'Fillet C']);
    });

    it('keeps repeated display names distinct by id', () => {
        const plan = planOf(
            doc([feature({ id: 'a', type: 'pad', name: 'Same' }), feature({ id: 'b', type: 'pad', name: 'Same', dependsOn: ['a'] })]),
            'a'
        );
        expect(plan.rows.map((row) => row.id)).toEqual(['a', 'b']);
        expect(plan.rows.map((row) => row.name)).toEqual(['Same', 'Same']);
    });

    it('collapses a diamond to one row carrying both causes', () => {
        const plan = planOf(
            doc([
                feature({ id: 'a', type: 'pad' }),
                feature({ id: 'b', type: 'pad', dependsOn: ['a'] }),
                feature({ id: 'c', type: 'pad', dependsOn: ['a'] }),
                feature({ id: 'd', type: 'pocket', dependsOn: ['b', 'c'] }),
                feature({ id: 'unrelated', type: 'pad' })
            ]),
            'a'
        );
        expect(plan.removalIds).toEqual(['a', 'b', 'c', 'd']);
        const diamond = plan.rows.find((row) => row.id === 'd')!;
        expect(diamond.directParentIds).toEqual(['b', 'c']);
        expect(diamond.causes.map((cause) => cause.parentId)).toEqual(['b', 'c']);
    });

    it('follows mirror and pattern source edges', () => {
        const plan = planOf(
            doc([
                feature({ id: 'pad1', type: 'pad' }),
                feature({
                    id: 'mir1',
                    type: 'mirror',
                    params: { source: 'pad1', plane: 'XY' },
                    dependsOn: ['pad1']
                }),
                feature({
                    id: 'pat1',
                    type: 'linearPattern',
                    params: { source: 'pad1', count: 2, spacing: 1, axis: 'x' }
                })
            ]),
            'pad1'
        );
        expect(plan.removalIds).toEqual(['pad1', 'mir1', 'pat1']);
        expect(plan.directDependentIds).toEqual(['mir1', 'pat1']);
    });

    it('follows multiTransform first and second inputs without double counting', () => {
        const plan = planOf(
            doc([
                feature({ id: 'pad1', type: 'pad' }),
                feature({ id: 'linA', type: 'linearPattern', params: { source: 'pad1' }, dependsOn: ['pad1'] }),
                feature({ id: 'linB', type: 'linearPattern', params: { source: 'pad1' }, dependsOn: ['pad1'] }),
                feature({
                    id: 'mt1',
                    type: 'multiTransform',
                    params: { first: 'linA', second: 'linB' },
                    dependsOn: ['linA']
                })
            ]),
            'pad1'
        );
        expect(plan.removalIds).toEqual(['pad1', 'linA', 'linB', 'mt1']);
        const mt = plan.rows.find((row) => row.id === 'mt1')!;
        expect(mt.directParentIds).toEqual(['linA', 'linB']);
    });

    it('counts suppressed dependents', () => {
        const plan = planOf(
            doc([feature({ id: 'a', type: 'pad' }), feature({ id: 'b', type: 'pocket', dependsOn: ['a'], suppressed: true })]),
            'a'
        );
        expect(plan.removalIds).toEqual(['a', 'b']);
        expect(plan.rows[1].suppressed).toBe(true);
    });

    it('collapses duplicate dependency edges', () => {
        const plan = planOf(
            doc([
                feature({ id: 'a', type: 'pad' }),
                feature({ id: 'b', type: 'mirror', params: { source: 'a', first: 'a', second: 'a' }, dependsOn: ['a', 'a'] })
            ]),
            'a'
        );
        expect(plan.removalIds).toEqual(['a', 'b']);
        expect(plan.rows[1].directParentIds).toEqual(['a']);
        expect(plan.rows[1].causes).toHaveLength(1);
    });

    it('terminates on a malformed dependency cycle', () => {
        const plan = planOf(
            doc([
                feature({ id: 'a', type: 'pad', dependsOn: ['c'] }),
                feature({ id: 'b', type: 'pad', dependsOn: ['a'] }),
                feature({ id: 'c', type: 'pad', dependsOn: ['b'] }),
                feature({ id: 'outside', type: 'pad' })
            ]),
            'a'
        );
        expect(plan.removalIds).toEqual(['a', 'b', 'c']);
    });

    it('ignores parents outside the removal set as causes', () => {
        const plan = planOf(
            doc([
                feature({ id: 'other', type: 'pad' }),
                feature({ id: 'a', type: 'pad' }),
                feature({ id: 'b', type: 'pocket', dependsOn: ['a', 'other'] })
            ]),
            'a'
        );
        expect(plan.rows.find((row) => row.id === 'b')!.directParentIds).toEqual(['a']);
    });
});

describe('cadFeatureDisplayName', () => {
    it('joins the type label with the feature name', () => {
        expect(cadFeatureDisplayName({ type: 'pad', name: 'Bracket' })).toBe('Pad Bracket');
        expect(cadFeatureDisplayName({ type: 'fillet', name: 'Fillet 2' })).toBe('Fillet 2');
        expect(cadFeatureDisplayName({ type: 'linearPattern', name: 'linearPattern 2' })).toBe('Linear Pattern 2');
        expect(cadFeatureDisplayName({ type: 'pad', name: 'Pad' })).toBe('Pad');
        expect(cadFeatureDisplayName({ type: 'pad', name: '' })).toBe('Pad');
    });
});

describe('isFeatureDeleteConfirmationStale', () => {
    const captured = { rootId: 'a', documentEpoch: 1, revision: 3 };

    it('accepts an unchanged document', () => {
        expect(isFeatureDeleteConfirmationStale(captured, { ...captured })).toBe(false);
    });

    it('rejects epoch, revision, or root changes', () => {
        expect(isFeatureDeleteConfirmationStale(captured, { ...captured, documentEpoch: 2 })).toBe(true);
        expect(isFeatureDeleteConfirmationStale(captured, { ...captured, revision: 4 })).toBe(true);
        expect(isFeatureDeleteConfirmationStale(captured, { ...captured, rootId: 'b' })).toBe(true);
    });
});
