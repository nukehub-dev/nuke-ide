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
import type { ParamReferrer, ParameterUsage } from '../../document/cad-document-store';
import {
    buildParamUsageSummary,
    buildParameterUsageModel,
    classifyParamUsageDetail,
    formatParamUseCount,
    formatParamUsageSummary,
    isParamUsageRevealTargetInDocument
} from './param-usage-model';

function referrer(kind: ParamReferrer['kind'], id: string, label: string, detail: string): ParamReferrer {
    return { kind, id, label, detail };
}

describe('buildParamUsageSummary', () => {
    it("groups the study's four uses in three items, sketch dimensions together", () => {
        const summary = buildParamUsageSummary([
            referrer('sketch', 'sk1', 'Profile', "dimension 'w1'"),
            referrer('sketch', 'sk1', 'Profile', "dimension 'h1'"),
            referrer('feature', 'pad1', 'Pad', "via sketch 'Profile'"),
            referrer('feature', 'pocket1', 'Pocket', 'dependent')
        ]);
        expect(summary.totalUses).toBe(4);
        expect(summary.itemCount).toBe(3);
        expect(formatParamUsageSummary(summary)).toBe('4 uses in 3 items');
        expect(summary.groups.map((group) => group.target)).toEqual([
            { kind: 'sketch', id: 'sk1' },
            { kind: 'feature', id: 'pad1' },
            { kind: 'feature', id: 'pocket1' }
        ]);
        const sketch = summary.groups[0];
        expect(sketch.heading).toBe('Profile');
        expect(sketch.useCount).toBe(2);
        expect(sketch.details.map((line) => line.text)).toEqual(["dimension 'w1'", "dimension 'h1'"]);
        expect(sketch.details.map((line) => line.kind)).toEqual(['dimension', 'dimension']);
        expect(summary.groups[1].details[0].kind).toBe('via-sketch');
        expect(summary.groups[2].details[0].kind).toBe('dependent');
    });

    it('keeps same-name objects with different ids apart, and same ids across kinds apart', () => {
        const summary = buildParamUsageSummary([
            referrer('sketch', 'sk1', 'Profile', "dimension 'd1'"),
            referrer('sketch', 'sk2', 'Profile', "constraint 'c1'"),
            referrer('feature', 'sk1', 'Profile', "via sketch 'Profile'")
        ]);
        expect(summary.totalUses).toBe(3);
        expect(summary.itemCount).toBe(3);
        expect(summary.groups.map((group) => `${group.target.kind}:${group.target.id}`)).toEqual([
            'sketch:sk1',
            'sketch:sk2',
            'feature:sk1'
        ]);
        expect(summary.groups[1].details[0].kind).toBe('constraint');
    });

    it('keeps repeated curve-expression axes as separate detail lines under one curve', () => {
        const summary = buildParamUsageSummary([
            referrer('curve', 'cv1', 'Helix', 'x(t)'),
            referrer('curve', 'cv1', 'Helix', 'y(t)'),
            referrer('curve', 'cv1', 'Helix', 'z(t)'),
            referrer('feature', 'pipe1', 'Pipe', "via curve 'Helix'")
        ]);
        expect(summary.itemCount).toBe(2);
        expect(summary.groups[0].useCount).toBe(3);
        expect(summary.groups[0].details.map((line) => [line.kind, line.text])).toEqual([
            ['curve-expression', 'x(t)'],
            ['curve-expression', 'y(t)'],
            ['curve-expression', 'z(t)']
        ]);
        expect(summary.groups[1].details[0].kind).toBe('via-curve');
    });

    it('preserves collector order across interleaved kinds and duplicate detail text', () => {
        const summary = buildParamUsageSummary([
            referrer('feature', 'f1', 'Pad', "via sketch 'S'"),
            referrer('sketch', 's1', 'S', "constraint 'c1'"),
            referrer('feature', 'f1', 'Pad', "via sketch 'S'"),
            referrer('sketch', 's1', 'S', "constraint 'c1'")
        ]);
        expect(summary.groups.map((group) => group.target.id)).toEqual(['f1', 's1']);
        expect(summary.groups.map((group) => group.useCount)).toEqual([2, 2]);
    });

    it('falls back to the stable id when a label is empty', () => {
        const summary = buildParamUsageSummary([referrer('sketch', 'sk9', '', "dimension 'd1'")]);
        expect(summary.groups[0].heading).toBe('sk9');
        expect(summary.groups[0].label).toBe('');
    });

    it('reports zero uses and zero items for an unused parameter', () => {
        const summary = buildParamUsageSummary([]);
        expect(summary).toEqual({ totalUses: 0, itemCount: 0, groups: [] });
        expect(formatParamUsageSummary(summary)).toBe('0 uses in 0 items');
    });
});

describe('buildParameterUsageModel', () => {
    it('carries name and value through with grouped totals', () => {
        const usage: ParameterUsage = {
            name: 'width',
            value: 12.5,
            usedBy: [referrer('sketch', 'sk1', 'Profile', "dimension 'w1'"), referrer('feature', 'pad1', 'Pad', "via sketch 'Profile'")]
        };
        const model = buildParameterUsageModel(usage);
        expect(model.name).toBe('width');
        expect(model.value).toBe(12.5);
        expect(model.totalUses).toBe(2);
        expect(model.itemCount).toBe(2);
    });

    it('pluralises counts and summaries', () => {
        expect(formatParamUseCount(1)).toBe('1 use');
        expect(formatParamUseCount(0)).toBe('0 uses');
        expect(formatParamUseCount(7)).toBe('7 uses');
        expect(formatParamUsageSummary({ totalUses: 1, itemCount: 1 })).toBe('1 use in 1 item');
    });
});

describe('classifyParamUsageDetail', () => {
    it('labels only the collector prefixes and leaves unknown text as other', () => {
        expect(classifyParamUsageDetail("dimension 'd1'")).toBe('dimension');
        expect(classifyParamUsageDetail('something else')).toBe('other');
        expect(classifyParamUsageDetail('dependent')).toBe('dependent');
    });
});

describe('isParamUsageRevealTargetInDocument', () => {
    const document = {
        sketches: [{ id: 'sk1' }],
        curves: [{ id: 'cv1' }],
        features: [{ id: 'pad1' }, { id: 'sk1' }]
    };

    it('validates targets by kind and stable id, never by display name', () => {
        expect(isParamUsageRevealTargetInDocument({ kind: 'sketch', id: 'sk1' }, document)).toBe(true);
        expect(isParamUsageRevealTargetInDocument({ kind: 'curve', id: 'cv1' }, document)).toBe(true);
        expect(isParamUsageRevealTargetInDocument({ kind: 'feature', id: 'pad1' }, document)).toBe(true);
        expect(isParamUsageRevealTargetInDocument({ kind: 'curve', id: 'sk1' }, document)).toBe(false);
        expect(isParamUsageRevealTargetInDocument({ kind: 'feature', id: 'missing' }, document)).toBe(false);
    });
});
