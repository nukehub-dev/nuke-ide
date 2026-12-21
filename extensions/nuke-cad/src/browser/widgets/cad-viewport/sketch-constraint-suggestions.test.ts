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
import type { ConstraintRecord, SketchPrimitive } from '../../sketch/sketch-session';
import { buildSketchConstraintSuggestions, sketchContextTargets } from './sketch-constraint-suggestions';
import { buildSketchContextMenu } from './sketch-context-menu';

const point: SketchPrimitive = { id: 'a', type: 'point', x: 1, y: 0, construction: false };
const line: SketchPrimitive = { id: 'ab', type: 'line', p1Id: 'a', p2Id: 'b', construction: true };
const circle: SketchPrimitive = { id: 'c1', type: 'circle', centerId: 'center', radius: 1, construction: false };
const ellipse: SketchPrimitive = { id: 'e1', type: 'ellipse', centerId: 'center', focus1Id: 'focus', radmin: 1, construction: false };
const otherLine: SketchPrimitive = { ...line, id: 'cd', p1Id: 'c', p2Id: 'd' };

function constraint(kind: ConstraintRecord['kind'], ...targetIds: string[]): ConstraintRecord {
    return { id: kind, kind, targetIds, driving: true };
}

describe('sketch constraint suggestions', () => {
    it('guides an empty selection and an oversized selection without offering invalid targets', () => {
        const empty = buildSketchConstraintSuggestions([]);
        expect(empty.suggestions).toEqual([]);
        expect(empty.guidance).toContain('Select geometry');
        const group = buildSketchConstraintSuggestions([point, line, circle]);
        expect(group.selectionLabel).toBe('3 selected');
        expect(group.suggestions).toEqual([]);
        expect(group.guidance).toContain('one or two');
    });

    it('keeps construction and endpoint data and suggests the endpoint distance for one line', () => {
        expect(sketchContextTargets([line])).toEqual([{ id: 'ab', type: 'line', construction: true, linePointIds: ['a', 'b'] }]);
        const model = buildSketchConstraintSuggestions([line, line]);
        expect(model.selectionLabel).toBe('1 line');
        expect(model.guidance).toContain('Ctrl/Cmd-click');
        expect(model.suggestions.map((item) => item.label)).toEqual(['Horizontal', 'Vertical', 'Length', 'Block']);
        expect(model.suggestions[2]).toMatchObject({ kind: 'distance', targetIds: ['a', 'b'] });
    });

    it('shares the angle anchor rule with the context menu and explains why disjoint lines have no angle', () => {
        const model = buildSketchConstraintSuggestions([line, otherLine]);
        expect(model.selectionLabel).toBe('2 lines');
        expect(model.suggestions.map((item) => item.label)).toEqual(['Parallel', 'Perpendicular', 'Equal']);
        expect(model.guidance).toContain('share an endpoint');
        const connected = buildSketchConstraintSuggestions([line, { ...otherLine, p1Id: 'b' }]);
        expect(connected.suggestions[3]).toMatchObject({ kind: 'angle', targetIds: ['ab', 'cd'] });
    });

    it('uses the same target order as the right-click menu for line tangency and point-on-object', () => {
        for (const primitives of [
            [circle, line],
            [circle, point]
        ]) {
            const model = buildSketchConstraintSuggestions(primitives);
            const menu = buildSketchContextMenu({ selection: sketchContextTargets(primitives), gridEnabled: true, canvas: false });
            expect(model.suggestions).toHaveLength(1);
            const [item] = model.suggestions;
            expect(menu[0].label).toBe(item.label);
            expect(menu[0].action).toEqual({ kind: 'constraint', constraint: item.kind, targetIds: item.targetIds });
            expect(item.targetIds).toEqual([primitives[1].id, circle.id]);
        }
        expect(buildSketchConstraintSuggestions([line, circle]).selectionLabel).toBe('Line + circle');
    });

    it('keeps unsupported curves at point level', () => {
        const model = buildSketchConstraintSuggestions([ellipse, line]);
        expect(model.suggestions).toEqual([]);
        expect(model.guidance).toContain('individual points');
        expect(buildSketchConstraintSuggestions([ellipse]).suggestions.map((item) => item.kind)).toEqual(['block']);
    });

    it('offers the same tools in either pick order and reserves Coincident for two points', () => {
        const arc: SketchPrimitive = {
            ...circle,
            id: 'arc',
            type: 'arc',
            startId: 'start',
            endId: 'end',
            startAngle: 0,
            endAngle: Math.PI
        };
        const primitives = [point, line, arc, circle, ellipse];
        const kinds = (a: SketchPrimitive, b: SketchPrimitive) =>
            buildSketchConstraintSuggestions([a, b]).suggestions.map((item) => item.kind);
        for (const a of primitives) {
            for (const primitive of primitives) {
                const b = { ...primitive, id: 'other' };
                const offered = kinds(a, b);
                expect(offered).toEqual(kinds(b, a));
                expect(offered.includes('coincident')).toBe(a.type === 'point' && b.type === 'point');
            }
        }
        expect(kinds(arc, circle)).toEqual(['concentric', 'equal', 'tangent']);
    });

    it('marks the same relation on a reversed pair and leaves other pairs alone', () => {
        const relation = constraint('parallel', otherLine.id, line.id);
        const model = buildSketchConstraintSuggestions([line, otherLine], [relation, constraint('equal', 'cd', 'ef')]);
        expect(model.suggestions[0].disabledReason).toBe('Parallel is already applied.');
        expect(model.suggestions[2].disabledReason).toBeUndefined();
        expect(relation.targetIds).toEqual(['cd', 'ab']);
    });

    it('distinguishes signed distances from ordinary ones and skips reference measurements', () => {
        const model = buildSketchConstraintSuggestions(
            [point, { ...point, id: 'b' }],
            [
                { ...constraint('distance', 'b', 'a'), direction: 'horizontal' },
                { ...constraint('distance', 'a', 'b'), driving: false }
            ]
        );
        expect(model.suggestions.filter((item) => item.disabledReason).map((item) => item.label)).toEqual(['Distance X']);
        expect(model.suggestions[3]).toMatchObject({ kind: 'distanceY', targetIds: ['a', 'b'] });
    });

    it('allows blocking until every owned point is fixed', () => {
        const fixA = constraint('fix', 'a');
        const fixB = constraint('fix', 'b');
        const block = (records: ConstraintRecord[]) =>
            buildSketchConstraintSuggestions([line], records).suggestions.find((item) => item.kind === 'block');
        expect(block([fixA])?.disabledReason).toBeUndefined();
        expect(block([fixA, fixB])?.disabledReason).toBe('Block is already applied.');
        const fixed = buildSketchConstraintSuggestions([point], [fixA]);
        expect(fixed.selectionLabel).toBe('1 point');
        expect(fixed.guidance).toContain('already applied');
    });
});
