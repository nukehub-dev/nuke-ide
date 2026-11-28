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
import {
    NUKE_REVIEW_VALUE_MAX,
    flattenNukeReviewLeaves,
    formatNukeReviewConfirmation,
    formatNukeReviewValue,
    groupNukeReviewChanges,
    summarizeNukeReview,
    validationTransition,
    type NukeReviewChangeLike
} from './nuke-plan-review-model';

describe('formatNukeReviewValue', () => {
    it('renders missing, null, scalar, and empty values', () => {
        expect(formatNukeReviewValue(undefined)).toBe('\u2014');
        expect(formatNukeReviewValue(null)).toBe('null');
        expect(formatNukeReviewValue('hydrogen')).toBe('hydrogen');
        expect(formatNukeReviewValue('')).toBe('""');
        expect(formatNukeReviewValue(0.5)).toBe('0.5');
        expect(formatNukeReviewValue(false)).toBe('false');
    });

    it('summarizes objects deterministically with sorted keys', () => {
        expect(formatNukeReviewValue({ b: 2, a: 1 })).toBe('{"a":1,"b":2}');
        expect(formatNukeReviewValue({ z: { b: 2, a: 1 }, a: [3, 2, 1] })).toBe('{"a":[3,2,1],"z":{"a":1,"b":2}}');
    });

    it('summarizes arrays without object coercion', () => {
        const rendered = formatNukeReviewValue([{ id: 1 }, { id: 2 }]);
        expect(rendered).toBe('[{"id":1},{"id":2}]');
        expect(rendered).not.toContain('[object Object]');
    });

    it('truncates long strings and long structured values', () => {
        const long = 'x'.repeat(NUKE_REVIEW_VALUE_MAX + 50);
        const rendered = formatNukeReviewValue(long);
        expect(rendered).toHaveLength(NUKE_REVIEW_VALUE_MAX);
        expect(rendered.endsWith('\u2026')).toBe(true);
        expect(formatNukeReviewValue({ long })).toHaveLength(NUKE_REVIEW_VALUE_MAX);
    });

    it('never falls back to [object Object] for circular values', () => {
        const circular: Record<string, unknown> = {};
        circular['self'] = circular;
        const rendered = formatNukeReviewValue(circular);
        expect(rendered).toBe('unserializable value');
        expect(rendered).not.toContain('[object Object]');
    });
});

describe('flattenNukeReviewLeaves', () => {
    it('flattens nested objects into dotted keys and keeps arrays as leaves', () => {
        const leaves = flattenNukeReviewLeaves({
            material: { D0: 1e-7, Ed: 0.5 },
            species: ['H', 'D'],
            empty: {},
            missing: undefined
        });
        expect([...leaves.keys()]).toEqual(['material.D0', 'material.Ed', 'species', 'missing']);
        expect(leaves.get('material.D0')).toBe(1e-7);
        expect(leaves.get('species')).toEqual(['H', 'D']);
        expect(leaves.get('missing')).toBeUndefined();
    });

    it('prefixes leaves when asked', () => {
        const leaves = flattenNukeReviewLeaves({ a: { b: 2 } }, 'root');
        expect([...leaves.keys()]).toEqual(['root.a.b']);
    });
});

describe('groupNukeReviewChanges', () => {
    it('groups changes by state path and preserves first-appearance order', () => {
        const changes: readonly NukeReviewChangeLike[] = [
            { path: 'materials.1', label: 'Material', kind: 'update', before: { D0: 1 }, after: { D0: 2 } },
            { path: 'boundaryConditions.2', label: 'Boundary condition', kind: 'add', after: { value: 3 } },
            { path: 'materials.1', label: 'Material', kind: 'update', before: { Ed: 0.4 }, after: { Ed: 0.5 } }
        ];
        const groups = groupNukeReviewChanges(changes);
        expect(groups.map((group) => group.path)).toEqual(['materials.1', 'boundaryConditions.2']);
        expect(groups[0].changes).toHaveLength(2);
        expect(groups[0].changes[0].fields).toEqual([{ key: 'D0', before: '1', after: '2' }]);
    });

    it('renders leaf-level before/after for nested objects and skips unchanged leaves', () => {
        const groups = groupNukeReviewChanges([
            {
                path: 'settings',
                label: 'Settings',
                kind: 'update',
                before: { transient: false, finalTime: 10, nested: { keep: true, change: 1 } },
                after: { transient: true, finalTime: 20, nested: { keep: true, change: 2 } }
            }
        ]);
        expect(groups[0].changes[0].fields).toEqual([
            { key: 'transient', before: 'false', after: 'true' },
            { key: 'finalTime', before: '10', after: '20' },
            { key: 'nested.change', before: '1', after: '2' }
        ]);
    });

    it('shows only the after value for adds and only the before value for removes', () => {
        const groups = groupNukeReviewChanges([
            { path: 'add', label: 'Added', kind: 'add', after: { value: 'new' } },
            { path: 'remove', label: 'Removed', kind: 'remove', before: { value: 'old' } }
        ]);
        expect(groups[0].changes[0].fields).toEqual([{ key: 'value', after: 'new' }]);
        expect(groups[1].changes[0].fields).toEqual([{ key: 'value', before: 'old' }]);
    });

    it('uses one value row when shapes differ between before and after', () => {
        const groups = groupNukeReviewChanges([{ path: 'mixed', label: 'Mixed', kind: 'update', before: { value: 1 }, after: 2 }]);
        expect(groups[0].changes[0].fields).toEqual([{ key: 'value', before: '{"value":1}', after: '2' }]);
    });
});

describe('summarizeNukeReview', () => {
    it('counts steps, changes, paths, kinds, domains, and removals', () => {
        const summary = summarizeNukeReview({
            domain: 'festim',
            steps: [
                {
                    changes: [
                        { path: 'a', label: 'A', kind: 'add', after: 1 },
                        { path: 'b', label: 'B', kind: 'update', before: 1, after: 2 }
                    ]
                },
                {
                    changes: [
                        { path: 'b', label: 'B', kind: 'update', before: 2, after: 3 },
                        { path: 'c', label: 'C', kind: 'remove', before: 4 }
                    ]
                }
            ]
        });
        expect(summary).toEqual({
            stepCount: 2,
            changeCount: 4,
            pathCount: 3,
            addCount: 1,
            updateCount: 2,
            removeCount: 1,
            destructiveCount: 1,
            domains: ['festim']
        });
        expect(formatNukeReviewConfirmation(summary, 'festim')).toBe('2 steps \u00b7 4 changes \u00b7 domain festim \u00b7 1 removal');
    });

    it('uses the singular forms and omits a missing domain', () => {
        const summary = summarizeNukeReview({
            steps: [{ changes: [{ path: 'a', label: 'A', kind: 'remove', before: 1 }] }]
        });
        expect(formatNukeReviewConfirmation(summary, undefined)).toBe('1 step \u00b7 1 change \u00b7 1 removal');
    });
});

describe('validationTransition', () => {
    it('renders compact before and after counts', () => {
        expect(validationTransition({ errors: 2, warnings: 1 }, { errors: 0, warnings: 0 })).toBe('2 errors, 1 warning \u2192 clean');
        expect(validationTransition({ errors: 1, warnings: 0 }, { errors: 0, warnings: 2 })).toBe('1 error \u2192 2 warnings');
    });

    it('is undefined until both sides exist', () => {
        expect(validationTransition(undefined, { errors: 0, warnings: 0 })).toBeUndefined();
        expect(validationTransition({ errors: 0, warnings: 0 }, undefined)).toBeUndefined();
    });
});
