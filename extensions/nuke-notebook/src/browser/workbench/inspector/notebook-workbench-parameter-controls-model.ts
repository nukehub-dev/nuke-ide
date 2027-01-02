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

import {
    formatParameterLiteral,
    highestReachableParameterValue,
    isParameterValueOnStep,
    type ParameterScalar
} from '../../../common/notebook-parameters';

export type ParameterDraftValidation = { readonly ok: true; readonly value: number } | { readonly ok: false; readonly reason: string };

export const MAX_PARAMETER_SWEEP_VALUES = 8;

export const SWEEP_PREREQUISITE_COPY = 'The parameter must be the first executable cell in its section.';
export const SWEEP_HELP_COPY =
    'Editing a cell in any section stops the sweep, even if you undo the edit. Completed pins stay available. The last applied value stays in the notebook.';

export interface SweepResultsContextLike {
    readonly parameterKey: string;
    readonly parameterName: string;
    readonly parameterLabel?: string;
    readonly unit?: string;
    readonly valuesText: string;
}

/** True when retained result rows came from an earlier sweep configuration. */
export function isPreviousSweepResults(input: {
    readonly resultCount: number;
    readonly resultsContext?: SweepResultsContextLike;
    readonly parameterKey: string;
    readonly valuesText: string;
}): boolean {
    if (input.resultCount <= 0 || !input.resultsContext) {
        return false;
    }
    return input.resultsContext.parameterKey !== input.parameterKey || input.resultsContext.valuesText !== input.valuesText;
}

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

export function formatParameterLiteralChangePreview(name: string, sourceLiteral: string, nextLiteral: string, unit?: string): string {
    const suffix = unit && unit.length > 0 ? ` ${unit}` : '';
    return `${name} = ${sourceLiteral} → ${name} = ${nextLiteral}${suffix}`;
}

export interface DeclaredParameterGroup<T> {
    readonly label?: string;
    readonly parameters: readonly T[];
}

/** Group resolved controls by optional metadata group label, preserving declaration order. */
export function groupDeclaredParameters<T extends { readonly group?: string }>(parameters: readonly T[]): DeclaredParameterGroup<T>[] {
    const groups: Array<{ label?: string; parameters: T[] }> = [];
    const byLabel = new Map<string, { label?: string; parameters: T[] }>();
    for (const parameter of parameters) {
        const label = parameter.group;
        const key = label ?? '';
        let group = byLabel.get(key);
        if (!group) {
            group = { ...(label ? { label } : {}), parameters: [] };
            byLabel.set(key, group);
            groups.push(group);
        }
        group.parameters.push(parameter);
    }
    return groups;
}

export function parameterSliderBounds(
    min: number,
    max: number,
    logScale: boolean,
    step: number,
    integerTarget: boolean,
    enforceStep: boolean
): { readonly min: number; readonly max: number; readonly step: string | number } {
    if (logScale && min > 0 && max > 0) {
        const minLog = Math.log10(min);
        const maxLog = Math.log10(max);
        return { min: minLog, max: maxLog, step: (maxLog - minLog) / 200 };
    }
    return { min, max, step: enforceStep ? step : integerTarget ? 1 : 'any' };
}

export function parameterSliderPosition(value: number, min: number, max: number, logScale: boolean): number {
    if (logScale && min > 0 && max > 0 && value > 0) {
        return Math.log10(value);
    }
    return value;
}

/** Map a logarithmic range position back to a grid-aligned draft literal. */
export function parameterDraftFromLogSlider(position: number, min: number, max: number, step: number, floatLiteral = false): string {
    if (!(min > 0) || !(max > min) || !Number.isFinite(position)) {
        return formatParameterDraft(min, floatLiteral);
    }
    const raw = Math.min(max, Math.max(min, 10 ** position));
    let snapped = raw;
    if (Number.isFinite(step) && step > 0) {
        const steps = Math.round((raw - min) / step);
        snapped = Math.min(max, Math.max(min, min + steps * step));
        if (isParameterValueOnStep(max, min, step)) {
            snapped = Math.min(snapped, max);
        } else {
            snapped = Math.min(snapped, highestReachableParameterValue(min, max, step));
        }
        snapped = roundToDecimalPlaces(snapped, Math.max(decimalPlaces(min), decimalPlaces(step)));
    }
    return formatParameterDraft(snapped, floatLiteral);
}

export interface SweepValueValidationOptions {
    readonly min: number;
    readonly max: number;
    readonly step: number;
    readonly unit: string;
    readonly integerTarget: boolean;
    readonly enforceStep: boolean;
}

export type SweepValuesValidation =
    { readonly ok: true; readonly values: readonly number[] } | { readonly ok: false; readonly reason: string };

/** Validate comma-separated numeric sweep values against the declared range and step grid. */
export function parseSweepValues(text: string, options: SweepValueValidationOptions): SweepValuesValidation {
    const tokens = text
        .split(/[,\n]+/)
        .map((token) => token.trim())
        .filter((token) => token.length > 0);
    if (tokens.length === 0) {
        return { ok: false, reason: 'Enter at least one value.' };
    }
    if (tokens.length > MAX_PARAMETER_SWEEP_VALUES) {
        return { ok: false, reason: `Enter at most ${MAX_PARAMETER_SWEEP_VALUES} sweep values.` };
    }
    const values: number[] = [];
    const seen = new Set<number>();
    for (let index = 0; index < tokens.length; index++) {
        const validation = validateParameterDraft(
            tokens[index],
            options.min,
            options.max,
            options.unit,
            options.integerTarget,
            options.enforceStep ? options.step : undefined
        );
        if (!validation.ok) {
            return { ok: false, reason: `Value ${index + 1}: ${validation.reason}` };
        }
        if (seen.has(validation.value)) {
            return { ok: false, reason: `Value ${validation.value} is listed more than once.` };
        }
        seen.add(validation.value);
        values.push(validation.value);
    }
    return { ok: true, values };
}

export function formatSweepPlanPreview(name: string, values: readonly number[], unit?: string): string {
    const suffix = unit && unit.length > 0 ? ` ${unit}` : '';
    return `${name} = ${values.map((value) => formatParameterDraft(value)).join(', ')}${suffix}`;
}

export function formatParameterScalar(value: ParameterScalar): string {
    if (typeof value === 'boolean') {
        return value ? 'True' : 'False';
    }
    return String(value);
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
