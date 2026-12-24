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

/**
 * Pure draft/validation helpers for declared numeric parameter controls.
 * Draft strings stay local to the inspector and never modify source until an
 * explicit Apply action.
 *
 * @module nuke-notebook/browser/workbench/inspector
 */

import { formatParameterLiteral, highestReachableParameterValue, isParameterValueOnStep } from '../../../common/notebook-parameters';

export type ParameterDraftValidation = { readonly ok: true; readonly value: number } | { readonly ok: false; readonly reason: string };

const DRAFT_NUMBER_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const EXACT_INTEGER_REASON = 'Enter an exact integer between -9007199254740991 and 9007199254740991.';
const WHOLE_NUMBER_REASON = 'Enter a whole number for this integer parameter.';

type ExactIntegerDraftResult =
    { readonly ok: true; readonly value: number } | { readonly ok: false; readonly reason: 'whole-number' | 'precision' };

/** Parse an integer-target draft from its decimal text without JS rounding first. */
function parseExactIntegerDraft(trimmed: string): ExactIntegerDraftResult {
    const match = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(trimmed);
    if (!match) {
        return { ok: false, reason: 'whole-number' };
    }
    const negative = match[1] === '-';
    const intDigits = match[2] ?? '';
    const fracDigits = match[3] ?? match[4] ?? '';
    let digits = `${intDigits}${fracDigits}`.replace(/^0+/, '');
    if (!digits) {
        return { ok: true, value: 0 };
    }
    const exponent = match[5] ? Number(match[5]) : 0;
    const shift = exponent - fracDigits.length;
    if (shift < 0) {
        const drop = -shift;
        if (!Number.isFinite(drop) || drop >= digits.length) {
            return { ok: false, reason: 'whole-number' };
        }
        if (/[^0]/.test(digits.slice(-drop))) {
            return { ok: false, reason: 'whole-number' };
        }
        digits = digits.slice(0, -drop).replace(/^0+/, '') || '0';
    } else if (shift > 0) {
        if (shift > 20) {
            return { ok: false, reason: 'precision' };
        }
        digits = `${digits}${'0'.repeat(shift)}`;
    }
    const maxSafeText = '9007199254740991';
    if (digits.length > maxSafeText.length || (digits.length === maxSafeText.length && digits > maxSafeText)) {
        return { ok: false, reason: 'precision' };
    }
    const value = Number(digits) * (negative ? -1 : 1);
    if (!Number.isSafeInteger(value)) {
        return { ok: false, reason: 'precision' };
    }
    return { ok: true, value: Object.is(value, -0) ? 0 : value };
}

export function formatParameterDraft(value: number, floatLiteral = false): string {
    return formatParameterLiteral(value, floatLiteral);
}

export function formatParameterChangePreview(
    name: string,
    sourceLiteral: string,
    value: number,
    floatLiteral: boolean,
    unit: string
): string {
    return `${name} = ${sourceLiteral} → ${name} = ${formatParameterDraft(value, floatLiteral)} ${unit}`;
}

/** Validate a user's draft string while preserving intermediate typing states. */
export function validateParameterDraft(
    draft: string,
    min: number,
    max: number,
    unit: string,
    integerTarget = false,
    step?: number
): ParameterDraftValidation {
    const trimmed = draft.trim();
    if (!trimmed) {
        return { ok: false, reason: 'Enter a number.' };
    }
    if (!DRAFT_NUMBER_PATTERN.test(trimmed)) {
        return { ok: false, reason: 'Enter a finite number.' };
    }
    const numericValue = Number(trimmed);
    if (!Number.isFinite(numericValue)) {
        return { ok: false, reason: 'Enter a finite number.' };
    }
    let value = numericValue;
    if (integerTarget) {
        const exact = parseExactIntegerDraft(trimmed);
        if (!exact.ok) {
            return { ok: false, reason: exact.reason === 'whole-number' ? WHOLE_NUMBER_REASON : EXACT_INTEGER_REASON };
        }
        value = exact.value;
    } else if (!/[.eE]/.test(trimmed) && !Number.isSafeInteger(numericValue)) {
        return { ok: false, reason: EXACT_INTEGER_REASON };
    }
    if (value < min || value > max) {
        return { ok: false, reason: `Value must be between ${min} and ${max} ${unit}.` };
    }
    if (step !== undefined && !isParameterValueOnStep(value, min, step)) {
        const unitSuffix = unit ? ` ${unit}` : '';
        return { ok: false, reason: `Value must align to step ${formatParameterDraft(step)}${unitSuffix}.` };
    }
    return { ok: true, value };
}

function decimalPlaces(value: number): number {
    const text = String(value).toLowerCase();
    const exponentIndex = text.indexOf('e');
    const mantissa = exponentIndex >= 0 ? text.slice(0, exponentIndex) : text;
    const exponent = exponentIndex >= 0 ? Number(text.slice(exponentIndex + 1)) : 0;
    const fraction = mantissa.includes('.') ? (mantissa.split('.')[1] ?? '') : '';
    return Math.max(0, fraction.length - exponent);
}

function roundToDecimalPlaces(value: number, places: number): number {
    if (!Number.isFinite(value) || value === 0) {
        return value;
    }
    if (places <= 100) {
        return Number(value.toFixed(places));
    }
    const exponential = value.toExponential();
    const exponentIndex = exponential.indexOf('e');
    const exponent = exponentIndex >= 0 ? Number(exponential.slice(exponentIndex + 1)) : 0;
    const significantDigits = places + exponent + 1;
    if (significantDigits <= 0) {
        return 0;
    }
    return Number(value.toPrecision(Math.min(100, Math.max(1, significantDigits))));
}

/** Arrow/Home/End-friendly step clamp with stable decimal rounding. */
export function stepParameterDraft(
    draft: string,
    fallbackValue: number,
    direction: 1 | -1,
    min: number,
    max: number,
    step: number,
    floatLiteral = false,
    integerTarget = false,
    enforceStep = true
): string {
    const parsed = validateParameterDraft(draft, min, max, '', integerTarget, enforceStep ? step : undefined);
    const start = parsed.ok ? parsed.value : fallbackValue;
    const places = Math.max(decimalPlaces(start), decimalPlaces(min), decimalPlaces(step));
    const ceiling = enforceStep ? roundToDecimalPlaces(highestReachableParameterValue(min, max, step), places) : max;
    const rawNext = start + direction * step;
    const next = roundToDecimalPlaces(Math.min(ceiling, Math.max(min, rawNext)), places);
    return formatParameterDraft(next, floatLiteral);
}

/** Format Home/End boundary drafts, clamping End to the highest reachable step value. */
export function formatParameterBoundaryDraft(
    which: 'min' | 'max',
    min: number,
    max: number,
    step: number,
    floatLiteral = false,
    enforceStep = true
): string {
    const raw = which === 'min' ? min : enforceStep ? highestReachableParameterValue(min, max, step) : max;
    const places = Math.max(decimalPlaces(min), decimalPlaces(step));
    return formatParameterDraft(roundToDecimalPlaces(raw, places), floatLiteral);
}

export interface ParameterSpinbuttonContext {
    readonly draft: string;
    readonly currentText: string;
    readonly value: number;
    readonly min: number;
    readonly max: number;
    readonly step: number;
    readonly floatLiteral: boolean;
    readonly integerTarget: boolean;
    readonly enforceStep: boolean;
}

/** Resolve Arrow/Home/End/Escape edits for the declared-parameter spinbutton draft. */
export function parameterSpinbuttonDraftForKey(key: string, context: ParameterSpinbuttonContext): string | undefined {
    switch (key) {
        case 'ArrowUp':
            return stepParameterDraft(
                context.draft,
                context.value,
                1,
                context.min,
                context.max,
                context.step,
                context.floatLiteral,
                context.integerTarget,
                context.enforceStep
            );
        case 'ArrowDown':
            return stepParameterDraft(
                context.draft,
                context.value,
                -1,
                context.min,
                context.max,
                context.step,
                context.floatLiteral,
                context.integerTarget,
                context.enforceStep
            );
        case 'Home':
            return formatParameterBoundaryDraft('min', context.min, context.max, context.step, context.floatLiteral, context.enforceStep);
        case 'End':
            return formatParameterBoundaryDraft('max', context.min, context.max, context.step, context.floatLiteral, context.enforceStep);
        case 'Escape':
            return context.currentText;
        default:
            return undefined;
    }
}
