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
    MAX_PARAMETER_SWEEP_VALUES,
    SWEEP_HELP_COPY,
    SWEEP_PREREQUISITE_COPY,
    formatParameterBoundaryDraft,
    formatParameterChangePreview,
    formatParameterDraft,
    formatParameterLiteralChangePreview,
    formatParameterScalar,
    formatSweepPlanPreview,
    groupDeclaredParameters,
    isPreviousSweepResults,
    parameterDraftFromLogSlider,
    parameterSliderBounds,
    parameterSliderPosition,
    parameterSpinbuttonDraftForKey,
    parseSweepValues,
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

describe('declared scientific control helpers', () => {
    it('groups parameters, formats literal previews and maps logarithmic sliders', () => {
        const groups = groupDeclaredParameters([
            { name: 'a', group: 'Shield' },
            { name: 'b' },
            { name: 'c', group: 'Shield' },
            { name: 'd', group: 'Boundary' }
        ]);
        expect(groups.map((group) => ({ label: group.label, names: group.parameters.map((entry) => entry.name) }))).toEqual([
            { label: 'Shield', names: ['a', 'c'] },
            { label: undefined, names: ['b'] },
            { label: 'Boundary', names: ['d'] }
        ]);
        expect(formatParameterLiteralChangePreview('material', '"concrete"', '"steel"', 'material')).toBe(
            'material = "concrete" → material = "steel" material'
        );
        expect(formatParameterLiteralChangePreview('reflect', 'False', 'True')).toBe('reflect = False → reflect = True');
        expect(formatParameterScalar(true)).toBe('True');
        expect(formatParameterScalar(false)).toBe('False');
        expect(formatParameterScalar(12.5)).toBe('12.5');
        expect(formatSweepPlanPreview('thickness', [10, 20], 'cm')).toBe('thickness = 10, 20 cm');
        expect(formatSweepPlanPreview('flag', [1])).toBe('flag = 1');

        expect(parameterSliderBounds(0, 10, false, 0.5, false, true)).toEqual({ min: 0, max: 10, step: 0.5 });
        expect(parameterSliderBounds(0, 10, false, 0.5, false, false)).toEqual({ min: 0, max: 10, step: 'any' });
        expect(parameterSliderBounds(0, 10, false, 0.5, true, false)).toEqual({ min: 0, max: 10, step: 1 });
        const logBounds = parameterSliderBounds(1, 1000, true, 1, false, true);
        expect(logBounds.min).toBeCloseTo(0, 12);
        expect(logBounds.max).toBeCloseTo(3, 12);
        expect(typeof logBounds.step).toBe('number');
        expect(parameterSliderPosition(10, 1, 1000, true)).toBeCloseTo(1, 12);
        expect(parameterSliderPosition(5, 0, 10, false)).toBe(5);
        expect(parameterDraftFromLogSlider(0, 1, 1000, 1)).toBe('1');
        expect(parameterDraftFromLogSlider(1, 1, 1000, 1)).toBe('10');
        expect(parameterDraftFromLogSlider(1.5, 1, 1000, 1)).toBe('32');
        expect(parameterDraftFromLogSlider(99, 1, 1000, 1)).toBe('1000');
        expect(parameterDraftFromLogSlider(-99, 1, 1000, 1, true)).toBe('1.0');
    });

    it('validates bounded comma-separated sweep values against range and step grid', () => {
        const options = { min: 5, max: 50, step: 5, unit: 'cm', integerTarget: true, enforceStep: true };
        expect(parseSweepValues('10, 20, 35', options)).toEqual({ ok: true, values: [10, 20, 35] });
        expect(parseSweepValues('10\n20', options)).toEqual({ ok: true, values: [10, 20] });
        expect(parseSweepValues('   ', options)).toEqual({ ok: false, reason: 'Enter at least one value.' });
        expect(parseSweepValues('10, 12', options)).toEqual({ ok: false, reason: 'Value 2: Value must align to step 5 cm.' });
        expect(parseSweepValues('10, 99', options)).toEqual({ ok: false, reason: 'Value 2: Value must be between 5 and 50 cm.' });
        expect(parseSweepValues('10, 10.5', options)).toEqual({
            ok: false,
            reason: 'Value 2: Enter a whole number for this integer parameter.'
        });
        expect(parseSweepValues('10, 10', options)).toEqual({ ok: false, reason: 'Value 10 is listed more than once.' });
        const tooMany = Array.from({ length: MAX_PARAMETER_SWEEP_VALUES + 1 }, (_, index) => String(5 + index * 5)).join(', ');
        expect(parseSweepValues(tooMany, { ...options, max: 100 })).toEqual({
            ok: false,
            reason: `Enter at most ${MAX_PARAMETER_SWEEP_VALUES} sweep values.`
        });
        expect(parseSweepValues('5, 7.5, 10', { ...options, step: 2.5, integerTarget: false })).toEqual({
            ok: true,
            values: [5, 7.5, 10]
        });
        expect(parseSweepValues('5, 7.5, 10', { ...options, integerTarget: false, enforceStep: false })).toEqual({
            ok: true,
            values: [5, 7.5, 10]
        });
    });

    it('states the notebook-wide stop rule in the sweep help copy', () => {
        expect(SWEEP_PREREQUISITE_COPY).toBe('The parameter must be the first executable cell in its section.');
        expect(SWEEP_HELP_COPY).toBe(
            'Editing a cell in any section stops the sweep, even if you undo the edit. Completed pins stay available. The last applied value stays in the notebook.'
        );
        expect(`${SWEEP_PREREQUISITE_COPY} ${SWEEP_HELP_COPY}`).toContain('any section');
        expect(`${SWEEP_PREREQUISITE_COPY} ${SWEEP_HELP_COPY}`).not.toContain('editing section cells stops');
    });

    it('marks retained sweep results as previous only after configuration edits', () => {
        const context = {
            parameterKey: 'param-cell:thickness',
            parameterName: 'thickness',
            parameterLabel: 'Thickness',
            unit: 'cm',
            valuesText: '25, 30'
        };
        expect(
            isPreviousSweepResults({
                resultCount: 2,
                resultsContext: context,
                parameterKey: 'param-cell:thickness',
                valuesText: '25, 30'
            })
        ).toBe(false);
        expect(
            isPreviousSweepResults({
                resultCount: 2,
                resultsContext: context,
                parameterKey: 'param-cell:thickness',
                valuesText: '30, 35'
            })
        ).toBe(true);
        expect(
            isPreviousSweepResults({
                resultCount: 2,
                resultsContext: context,
                parameterKey: 'other-cell:thickness',
                valuesText: '25, 30'
            })
        ).toBe(true);
        expect(
            isPreviousSweepResults({
                resultCount: 0,
                resultsContext: context,
                parameterKey: 'param-cell:thickness',
                valuesText: '30, 35'
            })
        ).toBe(false);
        expect(
            isPreviousSweepResults({
                resultCount: 1,
                parameterKey: 'param-cell:thickness',
                valuesText: '30, 35'
            })
        ).toBe(false);
    });
});
