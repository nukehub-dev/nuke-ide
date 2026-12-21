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
import type { SketchPrimitive } from '../../common/sketch-solver';
import type { ConstraintRecord } from './sketch-session';
import { sketchDiagnosticDetails } from './sketch-diagnostic-details';

const primitives: SketchPrimitive[] = [
    { type: 'point', id: 'point-1', x: 0, y: 0 },
    { type: 'point', id: 'tip', x: 2, y: 4 },
    { type: 'circle', id: 'circle-7', centerId: 'tip', radius: 3 }
];
const distance: ConstraintRecord = { id: 'distance-8', kind: 'distance', targetIds: ['point-1', 'tip'], driving: true, value: 5 };

describe('sketchDiagnosticDetails', () => {
    it('preserves geometry ids and identifies the requested value without guessing a conflicting pair', () => {
        const details = sketchDiagnosticDetails(distance.id, 'conflicting', [distance], primitives);
        expect(details).toMatchObject({ label: 'Distance = 5', targets: 'Point 1, Point tip', canHighlight: true });
        expect(details.explanation).toContain('Check other constraints');
    });
    it('explains two different driving distances on the same pair without confusing axis offsets or measurements', () => {
        const other = { ...distance, id: 'other', targetIds: [...distance.targetIds].reverse(), value: 7 };
        const explain = (c: ConstraintRecord) => sketchDiagnosticDetails(distance.id, 'conflicting', [distance, c], primitives).explanation;
        expect(explain(other)).toContain('sets this distance to 7');
        expect(explain({ ...other, direction: 'horizontal' })).not.toContain('sets this distance');
        expect(explain({ ...other, driving: false })).not.toContain('sets this distance');
        expect(explain({ ...other, value: 'width' })).not.toContain('sets this distance');
        expect(explain({ ...other, targetIds: ['point-1', 'point-3'] })).not.toContain('sets this distance');
    });
    it('disambiguates signed axis distances, parameter bindings and diameters', () => {
        for (const direction of ['horizontal', 'vertical'] as const) {
            const details = sketchDiagnosticDetails(distance.id, 'redundant', [{ ...distance, direction, value: 'width' }], primitives);
            expect(details.label.toLowerCase()).toBe(direction + ' distance = width');
            expect(details.explanation).toContain('already enforce');
        }
        const diameter: ConstraintRecord = { id: 'd', kind: 'radius', targetIds: ['circle-7'], driving: true, diameter: true, value: 6 };
        expect(sketchDiagnosticDetails('d', 'redundant', [diameter], primitives)).toMatchObject({
            label: 'Diameter = 6',
            targets: 'Circle 7',
            canHighlight: true
        });
    });
    it('disables missing records or partially missing geometry', () => {
        expect(sketchDiagnosticDetails('missing', 'redundant', [distance], primitives).canHighlight).toBe(false);
        expect(sketchDiagnosticDetails(distance.id, 'conflicting', [distance], primitives.slice(1))).toMatchObject({
            canHighlight: false,
            targets: 'Missing geometry, Point tip'
        });
    });
});
