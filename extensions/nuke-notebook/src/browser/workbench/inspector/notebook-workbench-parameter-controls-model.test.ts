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
// POSSIBILITY OF SUCH DAMAGE. SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { describe, expect, it } from 'vitest';
import {
    formatParameterBoundaryDraft,
    formatParameterChangePreview,
    formatParameterDraft,
    parameterSpinbuttonDraftForKey,
    stepParameterDraft,
    validateParameterDraft
} from './notebook-workbench-parameter-controls-model';

describe('declared parameter draft controls', () => {
    it('preserves intermediate invalid drafts and validates finite in-range values', () => {
        expect(validateParameterDraft('', 5, 50, 'cm')).toEqual({ ok: false, reason: 'Enter a number.' });
        for (const intermediate of ['-', '.', '1e', '1e+', '+', '12abc', '0x10']) {
            expect(validateParameterDraft(intermediate, 5, 50, 'cm'), intermediate).toMatchObject({ ok: false });
        }
        expect(validateParameterDraft('20', 5, 50, 'cm')).toEqual({ ok: true, value: 20 });
        expect(validateParameterDraft(' 20.5 ', 5, 50, 'cm')).toEqual({ ok: true, value: 20.5 });
        expect(validateParameterDraft('5', 5, 50, 'cm')).toEqual({ ok: true, value: 5 });
        expect(validateParameterDraft('50', 5, 50, 'cm')).toEqual({ ok: true, value: 50 });
        expect(validateParameterDraft('4.9', 5, 50, 'cm')).toEqual({
            ok: false,
            reason: 'Value must be between 5 and 50 cm.'
        });
        expect(validateParameterDraft('50.1', 5, 50, 'cm')).toMatchObject({ ok: false });
        expect(validateParameterDraft('1e400', 0, 10, 's')).toEqual({ ok: false, reason: 'Enter a finite number.' });
        expect(formatParameterDraft(-0)).toBe('0');
        expect(formatParameterDraft(25)).toBe('25');
        expect(formatParameterDraft(2, true)).toBe('2.0');
    });

    it('rejects integer-form drafts outside the exact JS safe-integer range without rounding', () => {
        const exactReason = 'Enter an exact integer between -9007199254740991 and 9007199254740991.';
        expect(validateParameterDraft('9007199254740991', 0, 9007199254740991, 'cm')).toEqual({
            ok: true,
            value: 9007199254740991
        });
        expect(validateParameterDraft('-9007199254740991', -9007199254740991, 9007199254740991, 'cm')).toEqual({
            ok: true,
            value: -9007199254740991
        });
        for (const draft of ['9007199254740992', '9007199254740993', '-9007199254740992', '-9007199254740993']) {
            expect(validateParameterDraft(draft, -1e20, 1e20, 'cm'), draft).toEqual({ ok: false, reason: exactReason });
        }
        expect(validateParameterDraft('9007199254740993.0', 0, 1e20, 'cm')).toEqual({ ok: true, value: 9007199254740992 });
        expect(validateParameterDraft('1e21', 0, 1e30, 'cm')).toEqual({ ok: true, value: 1e21 });
    });

    it('rejects fractional drafts for integer targets and keeps stepping on whole values', () => {
        expect(validateParameterDraft('20.5', 5, 50, 'cm', true)).toEqual({
            ok: false,
            reason: 'Enter a whole number for this integer parameter.'
        });
        for (const fractional of ['24.999999999999999', '25.000000000000001', '1e-1']) {
            expect(validateParameterDraft(fractional, 5, 50, 'cm', true), fractional).toEqual({
                ok: false,
                reason: 'Enter a whole number for this integer parameter.'
            });
        }
        expect(Number('24.999999999999999')).toBe(25);
        expect(validateParameterDraft('20', 5, 50, 'cm', true)).toEqual({ ok: true, value: 20 });
        expect(validateParameterDraft('20.0', 5, 50, 'cm', true)).toEqual({ ok: true, value: 20 });
        expect(validateParameterDraft('2e1', 5, 50, 'cm', true)).toEqual({ ok: true, value: 20 });
        expect(validateParameterDraft('2.5e1', 5, 50, 'cm', true)).toEqual({ ok: true, value: 25 });
        expect(validateParameterDraft('10e-1', 0, 10, 'x', true)).toEqual({ ok: true, value: 1 });
        expect(validateParameterDraft('9007199254740993.0', 0, 1e20, 'cm', true)).toEqual({
            ok: false,
            reason: 'Enter an exact integer between -9007199254740991 and 9007199254740991.'
        });
        expect(stepParameterDraft('20.5', 20, 1, 5, 50, 1, false, true)).toBe('21');
        expect(stepParameterDraft('20', 20, 1, 5, 50, 1, false, true)).toBe('21');
    });

    it('validates drafts against the declared min/step grid for float targets too', () => {
        expect(validateParameterDraft('20.5', 0, 100, 'x', false, 1)).toEqual({
            ok: false,
            reason: 'Value must align to step 1 x.'
        });
        expect(validateParameterDraft('20', 0, 100, 'x', false, 1)).toEqual({ ok: true, value: 20 });
        expect(validateParameterDraft('0.3', 0, 1, 'x', false, 0.1)).toEqual({ ok: true, value: 0.3 });
        expect(validateParameterDraft('0.1', 0, 1, 'x', false, 0.2)).toEqual({
            ok: false,
            reason: 'Value must align to step 0.2 x.'
        });
        expect(stepParameterDraft('20.5', 20, 1, 0, 100, 1, true, false, true)).toBe('21.0');
        expect(stepParameterDraft('20.5', 20.5, 1, 0, 100, 1, true, false, false)).toBe('21.5');
    });

    it('formats before/after previews from the exact source literal', () => {
        expect(formatParameterChangePreview('ratio', '1e-3', 0.002, true, 'x')).toBe('ratio = 1e-3 → ratio = 0.002 x');
        expect(formatParameterChangePreview('max_thickness', '20', 25, false, 'cm')).toBe('max_thickness = 20 → max_thickness = 25 cm');
    });

    it('resets a spinbutton draft to the exact source literal on the first Escape after End', () => {
        const context = {
            draft: '20',
            currentText: '20',
            value: 20,
            min: 5,
            max: 50,
            step: 1,
            floatLiteral: false,
            integerTarget: true,
            enforceStep: true
        };
        const afterEnd = parameterSpinbuttonDraftForKey('End', context);
        expect(afterEnd).toBe('50');
        expect(parameterSpinbuttonDraftForKey('Escape', { ...context, draft: afterEnd ?? '' })).toBe('20');
        expect(parameterSpinbuttonDraftForKey('End', { ...context, draft: '20.0', currentText: '20.0', floatLiteral: true })).toBe('50.0');
        expect(parameterSpinbuttonDraftForKey('Escape', { ...context, draft: '50.0', currentText: '20.0' })).toBe('20.0');
        expect(parameterSpinbuttonDraftForKey('ArrowUp', context)).toBe('21');
        expect(parameterSpinbuttonDraftForKey('ArrowDown', context)).toBe('19');
        expect(parameterSpinbuttonDraftForKey('Home', context)).toBe('5');
        expect(parameterSpinbuttonDraftForKey('Tab', context)).toBeUndefined();
    });

    it('steps with stable decimal rounding, clamps boundaries, and falls back to current value for invalid drafts', () => {
        expect(stepParameterDraft('20', 20, 1, 5, 50, 1)).toBe('21');
        expect(stepParameterDraft('20', 20, -1, 5, 50, 1)).toBe('19');
        expect(stepParameterDraft('50', 50, 1, 5, 50, 1)).toBe('50');
        expect(stepParameterDraft('5', 5, -1, 5, 50, 1)).toBe('5');
        expect(stepParameterDraft('0.1', 0.1, 1, 0, 1, 0.2)).toBe('0.3');
        expect(stepParameterDraft('0.3', 0.3, -1, 0, 1, 0.2)).toBe('0.1');
        expect(stepParameterDraft('', 20, 1, 5, 50, 2.5)).toBe('22.5');
        expect(stepParameterDraft('not-a-number', 20, -1, 5, 50, 2.5)).toBe('17.5');
        expect(stepParameterDraft('1.0', 1, 1, 0, 10, 1, true)).toBe('2.0');
    });

    it('clamps keyboard stepping and End to the highest reachable grid value', () => {
        expect(stepParameterDraft('20', 20, 1, 0, 25, 10, false, false, true)).toBe('20');
        expect(stepParameterDraft('20', 20, -1, 0, 25, 10, false, false, true)).toBe('10');
        expect(stepParameterDraft('10', 10, 1, 0, 25, 10, false, false, true)).toBe('20');
        expect(stepParameterDraft('0', 0, -1, 0, 25, 10, false, false, true)).toBe('0');
        expect(formatParameterBoundaryDraft('max', 0, 25, 10, false, true)).toBe('20');
        expect(formatParameterBoundaryDraft('min', 0, 25, 10, false, true)).toBe('0');
        expect(formatParameterBoundaryDraft('max', 0, 1, 0.3, true, true)).toBe('0.9');
        expect(formatParameterBoundaryDraft('max', 5, 50, 10, false, false)).toBe('50');
        expect(formatParameterBoundaryDraft('max', 0, 1, 0.3, true, false)).toBe('1.0');
        expect(stepParameterDraft('20', 20, 1, 5, 50, 10, false, true, false)).toBe('30');
    });

    it('steps tiny scientific values without collapsing them to zero', () => {
        expect(stepParameterDraft('1e-13', 1e-13, 1, 0, 1, 1e-13)).toBe('2e-13');
        expect(stepParameterDraft('2e-13', 2e-13, -1, 0, 1, 1e-13)).toBe('1e-13');
        expect(stepParameterDraft('1.5e-13', 1.5e-13, 1, 0, 1, 1e-13)).toBe('2.5e-13');
        expect(stepParameterDraft('2.5e-13', 2.5e-13, -1, 0, 1, 1e-13)).toBe('1.5e-13');
        expect(stepParameterDraft('1e-101', 1e-101, 1, 0, 1, 1e-101)).toBe('2e-101');
        expect(stepParameterDraft('1e-13', 1e-13, 1, 0, 1e-13, 1e-13)).toBe('1e-13');
        expect(stepParameterDraft('1e-13', 1e-13, -1, 0, 1, 1e-13)).toBe('0');
    });
});
