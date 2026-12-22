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
    ROUNDED_RECTANGLE_RADIUS_RATIO,
    clearPlacementFieldTexts,
    createPlacementDraft,
    getPlacementField,
    getPlacementFieldDefinitions,
    resolvePlacement,
    setPlacementFieldText,
    updatePlacementQuadrant,
    type PlacementDraft
} from './placement-dimensions';

function rectDraft(tool: 'rectangle-corner' | 'rectangle-center' | 'rectangle-rounded' = 'rectangle-corner'): PlacementDraft {
    return createPlacementDraft(tool, { x: 2, y: 4 });
}

describe('placement-dimensions pure resolver', () => {
    it('resolves corner rectangles in all quadrants and preserves signed spans', () => {
        const anchor = { x: 2, y: 4 };
        const quadrants: Array<{ pointer: { x: number; y: number }; target: { x: number; y: number } }> = [
            { pointer: { x: 12, y: 9 }, target: { x: 32, y: 14 } },
            { pointer: { x: -8, y: 9 }, target: { x: -28, y: 14 } },
            { pointer: { x: -8, y: -1 }, target: { x: -28, y: -6 } },
            { pointer: { x: 12, y: -1 }, target: { x: 32, y: -6 } }
        ];
        for (const { pointer, target } of quadrants) {
            let draft = rectDraft();
            draft = updatePlacementQuadrant(draft, pointer);
            draft = setPlacementFieldText(draft, 'width', '30');
            draft = setPlacementFieldText(draft, 'height', '10');
            const resolution = resolvePlacement(draft, pointer);
            expect(resolution.valid).toBe(true);
            expect(resolution.errors).toEqual({});
            expect(resolution.constraints.width).toEqual({ value: 30, resolved: 30 });
            expect(resolution.constraints.height).toEqual({ value: 10, resolved: 10 });
            expect(resolution.request.kind).toBe('rectangle-corner');
            expect(resolution.request.target.x).toBeCloseTo(target.x, 10);
            expect(resolution.request.target.y).toBeCloseTo(target.y, 10);
            if (resolution.geometry.kind !== 'rectangle') {
                throw new Error('expected rectangle geometry');
            }
            expect(resolution.geometry.width).toBeCloseTo(30, 10);
            expect(resolution.geometry.height).toBeCloseTo(10, 10);
            expect(resolution.geometry.target.x).toBeCloseTo(anchor.x + target.x - anchor.x, 10);
            expect(resolution.geometry.min.x).toBeCloseTo(anchor.x + Math.min(0, target.x - anchor.x), 10);
            expect(resolution.geometry.max.x).toBeCloseTo(anchor.x + Math.max(0, target.x - anchor.x), 10);
            expect(resolution.geometry.min.y).toBeCloseTo(anchor.y + Math.min(0, target.y - anchor.y), 10);
            expect(resolution.geometry.max.y).toBeCloseTo(anchor.y + Math.max(0, target.y - anchor.y), 10);
        }
    });

    it('uses full width/height and keeps the center for center rectangles', () => {
        let draft = rectDraft('rectangle-center');
        draft = updatePlacementQuadrant(draft, { x: 32, y: 14 });
        draft = setPlacementFieldText(draft, 'width', '30');
        draft = setPlacementFieldText(draft, 'height', '10');
        draft = updatePlacementQuadrant(draft, { x: -30, y: -20 });
        const resolution = resolvePlacement(draft, { x: -30, y: -20 });
        expect(resolution.valid).toBe(true);
        if (resolution.geometry.kind !== 'rectangle') {
            throw new Error('expected rectangle geometry');
        }
        expect(resolution.geometry.mode).toBe('center');
        expect(resolution.geometry.width).toBeCloseTo(30, 10);
        expect(resolution.geometry.height).toBeCloseTo(10, 10);
        // Quadrant sits bottom-left of the center (2, 4): half spans 15 x 5.
        expect(resolution.request.target.x).toBeCloseTo(2 - 15, 10);
        expect(resolution.request.target.y).toBeCloseTo(4 - 5, 10);
        expect(resolution.geometry.min.x).toBeCloseTo(2 - 15, 10);
        expect(resolution.geometry.max.x).toBeCloseTo(2 + 15, 10);
        expect(resolution.geometry.min.y).toBeCloseTo(4 - 5, 10);
        expect(resolution.geometry.max.y).toBeCloseTo(4 + 5, 10);
        expect((resolution.geometry.min.x + resolution.geometry.max.x) / 2).toBeCloseTo(2, 10);
        expect((resolution.geometry.min.y + resolution.geometry.max.y) / 2).toBeCloseTo(4, 10);

        // Pointer supplies full 2x spans when unlocked.
        const live = resolvePlacement(createPlacementDraft('rectangle-center', { x: 2, y: 4 }), { x: 12, y: 9 });
        if (live.geometry.kind !== 'rectangle') {
            throw new Error('expected rectangle geometry');
        }
        expect(live.geometry.width).toBeCloseTo(20, 10);
        expect(live.geometry.height).toBeCloseTo(10, 10);
    });

    it('resolves rounded rectangles with outer spans and the existing radius ratio', () => {
        let draft = rectDraft('rectangle-rounded');
        draft = updatePlacementQuadrant(draft, { x: 32, y: 14 });
        draft = setPlacementFieldText(draft, 'width', '30');
        draft = setPlacementFieldText(draft, 'height', '10');
        const resolution = resolvePlacement(draft, { x: 32, y: 14 });
        expect(resolution.valid).toBe(true);
        expect(resolution.request.kind).toBe('rectangle-rounded');
        if (resolution.geometry.kind !== 'rectangle') {
            throw new Error('expected rectangle geometry');
        }
        expect(resolution.geometry.width).toBeCloseTo(30, 10);
        expect(resolution.geometry.height).toBeCloseTo(10, 10);
        expect(resolution.geometry.roundedRadius).toBeCloseTo(ROUNDED_RECTANGLE_RADIUS_RATIO * 10, 10);
        expect(resolution.hints.join(' ')).toContain('outer spans');
    });

    it('resolves horizontal, vertical and oblique lines with placement-only angles', () => {
        const draft = createPlacementDraft('line', { x: 1, y: 2 });
        const fields = getPlacementFieldDefinitions('line');
        expect(fields.find((field) => field.key === 'angle')?.placementOnly).toBe(true);
        expect(fields.find((field) => field.key === 'length')?.placementOnly).toBe(false);

        let horizontal = setPlacementFieldText(setPlacementFieldText(draft, 'length', '5'), 'angle', '0');
        let resolved = resolvePlacement(horizontal, { x: 0, y: 0 });
        expect(resolved.valid).toBe(true);
        expect(resolved.constraints.length).toEqual({ value: 5, resolved: 5 });
        expect(resolved.request.angleDegrees).toBe(0);
        expect(resolved.skipAxisAuto).toBe(false);
        if (resolved.geometry.kind !== 'line') {
            throw new Error('expected line geometry');
        }
        expect(resolved.geometry.p2.x).toBeCloseTo(6, 10);
        expect(resolved.geometry.p2.y).toBeCloseTo(2, 10);

        let vertical = setPlacementFieldText(setPlacementFieldText(draft, 'length', '5'), 'angle', '90');
        resolved = resolvePlacement(vertical, { x: 0, y: 0 });
        if (resolved.geometry.kind !== 'line') {
            throw new Error('expected line geometry');
        }
        expect(resolved.geometry.p2.x).toBeCloseTo(1, 10);
        expect(resolved.geometry.p2.y).toBeCloseTo(7, 10);
        expect(resolved.skipAxisAuto).toBe(false);

        let oblique = setPlacementFieldText(setPlacementFieldText(draft, 'length', '10'), 'angle', '2');
        resolved = resolvePlacement(oblique, { x: 0, y: 0 });
        if (resolved.geometry.kind !== 'line') {
            throw new Error('expected line geometry');
        }
        expect(resolved.geometry.p2.x).toBeCloseTo(1 + 10 * Math.cos((2 * Math.PI) / 180), 10);
        expect(resolved.geometry.p2.y).toBeCloseTo(2 + 10 * Math.sin((2 * Math.PI) / 180), 10);
        expect(resolved.skipAxisAuto).toBe(true);
        expect(resolved.angleDegrees).toBe(2);
        expect(resolved.hints.join(' ')).toContain('placement-only');

        let negative = setPlacementFieldText(setPlacementFieldText(draft, 'length', '10'), 'angle', '-90');
        resolved = resolvePlacement(negative, { x: 0, y: 0 });
        if (resolved.geometry.kind !== 'line') {
            throw new Error('expected line geometry');
        }
        expect(resolved.geometry.p2.x).toBeCloseTo(1, 10);
        expect(resolved.geometry.p2.y).toBeCloseTo(-8, 10);

        // Pointer orientation snaps to axis only when untyped and within threshold.
        const pointerAxis = resolvePlacement(
            setPlacementFieldText(draft, 'length', '10'),
            { x: 11, y: 2.2 },
            {},
            { autoConstraintAngleThresholdDeg: 5 }
        );
        if (pointerAxis.geometry.kind !== 'line') {
            throw new Error('expected line geometry');
        }
        expect(pointerAxis.geometry.p2.y).toBeCloseTo(2, 10);
        expect(pointerAxis.geometry.p2.x).toBeCloseTo(11, 10);
    });

    it('uses decimal degrees only for angle and rejects parameters/partial exponents', () => {
        let draft = setPlacementFieldText(createPlacementDraft('line', { x: 0, y: 0 }), 'length', '1e');
        let resolution = resolvePlacement(draft, { x: 5, y: 0 });
        expect(resolution.valid).toBe(false);
        expect(resolution.errors.length).toContain('Invalid value');
        expect(resolution.fields.find((field) => field.key === 'length')?.fromPointer).toBe(true);
        // Partial text does not alter geometry: pointer length remains 5.
        if (resolution.geometry.kind !== 'line') {
            throw new Error('expected line geometry');
        }
        expect(resolution.geometry.length).toBeCloseTo(5, 10);

        draft = setPlacementFieldText(createPlacementDraft('line', { x: 0, y: 0 }), 'angle', 'span');
        resolution = resolvePlacement(draft, { x: 5, y: 0 }, { span: 45 });
        expect(resolution.valid).toBe(false);
        expect(resolution.errors.angle).toContain('decimal degrees only');

        draft = setPlacementFieldText(createPlacementDraft('line', { x: 0, y: 0 }), 'angle', '1e');
        resolution = resolvePlacement(draft, { x: 5, y: 0 });
        expect(resolution.valid).toBe(false);
        expect(resolution.errors.angle).toContain('Invalid angle');
    });

    it('binds driving fields to existing parameters and preserves the parameter name', () => {
        let draft = rectDraft();
        draft = updatePlacementQuadrant(draft, { x: 32, y: 14 });
        draft = setPlacementFieldText(draft, 'width', 'span');
        draft = setPlacementFieldText(draft, 'height', '10');
        const resolution = resolvePlacement(draft, { x: 32, y: 14 }, { span: 30 });
        expect(resolution.valid).toBe(true);
        expect(resolution.constraints.width).toEqual({ value: 'span', resolved: 30, parameter: 'span' });
        expect(resolution.fields.find((field) => field.key === 'width')?.parameter).toBe('span');
        expect(resolution.fields.find((field) => field.key === 'width')?.value).toBe(30);
        expect(resolution.request.target.x).toBeCloseTo(32, 10);

        const unknown = resolvePlacement(setPlacementFieldText(draft, 'width', 'missing'), { x: 32, y: 14 });
        expect(unknown.valid).toBe(false);
        expect(unknown.errors.width).toContain("Unknown parameter 'missing'");
        expect(unknown.focusField).toBe('width');

        const nonPositive = resolvePlacement(setPlacementFieldText(draft, 'width', 'zero'), { x: 32, y: 14 }, { zero: 0 });
        expect(nonPositive.valid).toBe(false);
        expect(nonPositive.errors.width).toContain('positive');
    });

    it('resolves circle radius including parameter binding and rejects zero spans', () => {
        const draft = setPlacementFieldText(createPlacementDraft('circle', { x: 5, y: 0 }), 'radius', '7.5');
        const resolution = resolvePlacement(draft, { x: 5, y: 0 });
        expect(resolution.valid).toBe(true);
        expect(resolution.constraints.radius).toEqual({ value: 7.5, resolved: 7.5 });
        if (resolution.geometry.kind !== 'circle') {
            throw new Error('expected circle geometry');
        }
        expect(resolution.geometry.center).toEqual({ x: 5, y: 0 });
        expect(resolution.geometry.radius).toBeCloseTo(7.5, 10);
        expect(resolution.request.target).toEqual({ x: 12.5, y: 0 });

        const zero = resolvePlacement(createPlacementDraft('circle', { x: 5, y: 0 }), { x: 5, y: 0 });
        expect(zero.valid).toBe(false);
        expect(zero.errors.radius).toContain('greater than 0');
    });

    it('handles no pointer motion and a quadrant change while only one dimension is locked', () => {
        let draft = rectDraft('rectangle-center');
        // No pointer motion: both spans are zero until typed.
        let resolution = resolvePlacement(draft, { x: 2, y: 4 });
        expect(resolution.valid).toBe(false);
        expect(resolution.errors.width).toBeDefined();
        expect(resolution.errors.height).toBeDefined();

        draft = updatePlacementQuadrant(draft, { x: 12, y: 9 });
        draft = setPlacementFieldText(draft, 'width', '30');
        expect(getPlacementField(draft, 'width')?.locked).toBe(true);
        expect(getPlacementField(draft, 'height')?.locked).toBe(false);

        // New quadrant with width still locked and height pointer-supplied.
        draft = updatePlacementQuadrant(draft, { x: -8, y: 12 });
        resolution = resolvePlacement(draft, { x: -8, y: 12 });
        expect(resolution.valid).toBe(true);
        if (resolution.geometry.kind !== 'rectangle') {
            throw new Error('expected rectangle geometry');
        }
        expect(resolution.geometry.width).toBeCloseTo(30, 10);
        expect(resolution.geometry.height).toBeCloseTo(16, 10); // 2 * |12 - 4|
        expect(resolution.geometry.min.x).toBeCloseTo(2 - 15, 10);
        expect(resolution.geometry.max.x).toBeCloseTo(2 + 15, 10);
        expect(resolution.geometry.max.y).toBeCloseTo(4 + 8, 10);

        // Moving along an axis or back to the anchor preserves the last quadrant.
        draft = updatePlacementQuadrant(draft, { x: -8, y: 4 });
        if (draft.tool !== 'rectangle-center') {
            throw new Error('expected rectangle draft');
        }
        expect(draft.quadrant).toEqual({ x: -1, y: 1 });
        draft = updatePlacementQuadrant(draft, { x: 2, y: 4 });
        if (draft.tool !== 'rectangle-center') {
            throw new Error('expected rectangle draft');
        }
        expect(draft.quadrant).toEqual({ x: -1, y: 1 });
    });

    it('unlocks cleared fields and clears all texts while keeping the anchor and quadrant', () => {
        let draft = rectDraft();
        draft = updatePlacementQuadrant(draft, { x: -10, y: -10 });
        draft = setPlacementFieldText(draft, 'width', '30');
        draft = setPlacementFieldText(draft, 'height', '10');
        expect(getPlacementField(draft, 'width')).toEqual({ text: '30', locked: true });
        const cleared = clearPlacementFieldTexts(draft);
        expect(getPlacementField(cleared, 'width')).toEqual({ text: '', locked: false });
        expect(getPlacementField(cleared, 'height')).toEqual({ text: '', locked: false });
        if (cleared.tool !== 'rectangle-corner') {
            throw new Error('expected rectangle draft');
        }
        expect(cleared.quadrant).toEqual({ x: -1, y: -1 });
        expect(cleared.anchor).toEqual({ x: 2, y: 4 });
    });
});
