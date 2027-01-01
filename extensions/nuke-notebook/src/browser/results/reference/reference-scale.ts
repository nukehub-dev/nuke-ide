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
// 3. Neither the name of the copyright holder nor the names of its contributors
//    may be used to endorse or promote products derived from this software
//    without specific prior written permission.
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

/**
 * Pure scale, domain, transform and tick planning for reference comparison.
 *
 * No DOM, React or Theia service is touched here. Linear mode keeps the
 * existing offset/adaptive-tick behaviour; log10 and symlog only change display
 * coordinates and never raw values. All invalid domains and constants return
 * explicit refusals instead of throwing or silently masking rows.
 *
 * @module nuke-notebook/browser/results/reference
 */

import type { Applied, Metric, PlotView, Scale } from './reference-types';

export type ReferenceAxisName = 'x' | 'overlay' | 'derived';

export interface ScaleSample {
    readonly value: number;
    /** Source/series identifier used in refusal messages, e.g. `reference`, `calculation`, `metric`, `coordinate`. */
    readonly series?: string;
    /** One-based row number for refusal messages. */
    readonly row?: number;
    /** What the value represents, e.g. `value`, `lower-endpoint`, `upper-endpoint`, `coordinate`. */
    readonly role?: string;
}

export type ScaleSampleInput = number | ScaleSample;

export interface ScaleIssue {
    readonly code: string;
    readonly axis?: string;
    readonly series?: string;
    readonly row?: number;
    readonly value?: number;
    readonly message: string;
}

export interface IncompatibleSample {
    readonly axis: string;
    readonly series?: string;
    readonly row?: number;
    readonly value: number;
    readonly role?: string;
}

export interface ScaleRefusal {
    readonly ok: false;
    readonly axis: string;
    readonly code: string;
    readonly message: string;
    readonly issues: readonly ScaleIssue[];
    readonly firstIncompatible?: IncompatibleSample;
    readonly scale: Scale;
}

export interface AxisTick {
    readonly value: number;
    readonly residual: number;
    readonly position: number;
    readonly label: string;
}

export type ReferenceTextMeasure = (text: string, fontSize: number, fontWeight?: number) => number;

export interface PlanAxisViewport {
    /** Coordinate at the low-value end of the axis. Defaults to 0. */
    readonly start?: number;
    /** Coordinate at the high-value end of the axis. Defaults to length. */
    readonly end?: number;
    /** Alias for end-start when start is omitted; when both start/end are omitted defaults to [0, length]. */
    readonly length?: number;
    readonly orientation?: 'horizontal' | 'vertical';
}

export interface PlanAxisOptions {
    readonly axisId?: string;
    /** Explicit raw domain (already padded/expanded by the caller). */
    readonly domain?: { readonly min: number; readonly max: number };
    readonly preferredOffset?: number;
    readonly maxTickCount?: number;
    readonly compact?: boolean;
    readonly orientation?: 'horizontal' | 'vertical';
    readonly tickFontSize?: number;
    /** Include zero in a symlog domain even for strictly positive samples. */
    readonly includeZero?: boolean;
    /** Preserve existing linear zero-context domain baseline rules. */
    readonly linearIncludeZero?: boolean;
}

export interface AxisPlanOk {
    readonly ok: true;
    readonly axis: string;
    readonly scale: Scale;
    readonly scaleKind: Scale['kind'];
    readonly scaleLabel: string;
    /** Lower-case descriptor used in notes/provenance, e.g. `log10 (10^-1 to 10^2)` or `symlog (c=1)`. */
    readonly scaleDescriptor: string;
    /** Suffix appended to existing axis titles. Empty for linear without offset. */
    readonly scaleSuffix: string;
    readonly offset: number;
    readonly offsetLabel?: string;
    readonly exponentMin?: number;
    readonly exponentMax?: number;
    readonly domainMin: number;
    readonly domainMax: number;
    readonly transformMin: number;
    readonly transformMax: number;
    readonly ticks: readonly AxisTick[];
    readonly notes: readonly string[];
    readonly viewport: {
        readonly start: number;
        readonly end: number;
        readonly length: number;
        readonly orientation: 'horizontal' | 'vertical';
    };
    readonly transform: (value: number) => number | undefined;
    readonly inverseTransform: (transformed: number) => number | undefined;
    readonly project: (value: number) => number | undefined;
    readonly unproject: (position: number) => number | undefined;
}

export type AxisPlan = AxisPlanOk | ScaleRefusal;

// ---------------------------------------------------------------------------
// Numeric formatting shared with the existing linear presentation
// ---------------------------------------------------------------------------

function isFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

function normalizeExponentialText(text: string): string {
    const [rawMantissa, rawExponent] = text.split(/[eE]/);
    const mantissa = rawMantissa.includes('.') ? rawMantissa.replace(/0+$/, '').replace(/\.$/, '') : rawMantissa;
    const exponent = (rawExponent ?? '0').replace('+', '').replace(/^(-?)0+(?=\d)/, '$1');
    return `${mantissa}e${exponent}`;
}

function formatTickWithPrecision(value: number, precision: number): string {
    if (!isFiniteNumber(value)) {
        return '-';
    }
    if (value === 0) {
        return '0';
    }
    const absolute = Math.abs(value);
    if (absolute >= 10_000 || absolute < 0.001) {
        return normalizeExponentialText(value.toExponential(Math.max(0, precision - 1)));
    }
    const formatted = value.toPrecision(precision);
    if (formatted.includes('e') || formatted.includes('E')) {
        return normalizeExponentialText(formatted);
    }
    return formatted.includes('.') ? formatted.replace(/0+$/, '').replace(/\.$/, '') : formatted;
}

function adaptiveTickPrecision(values: readonly number[]): number {
    if (values.length < 2) {
        return 4;
    }
    let maxAbs = 0;
    for (const value of values) {
        maxAbs = Math.max(maxAbs, Math.abs(value));
    }
    let minStep = Number.POSITIVE_INFINITY;
    for (let index = 1; index < values.length; index += 1) {
        const step = Math.abs(values[index] - values[index - 1]);
        if (step > 0 && Number.isFinite(step)) {
            minStep = Math.min(minStep, step);
        }
    }
    if (!(maxAbs > 0) || !Number.isFinite(minStep)) {
        return 4;
    }
    const digits = Math.ceil(Math.log10(maxAbs / minStep)) + 1;
    if (!Number.isFinite(digits)) {
        return 4;
    }
    return Math.min(17, Math.max(2, digits));
}

export function formatScaleTickLabels(values: readonly number[], compact = false): string[] {
    if (values.length === 0) {
        return [];
    }
    const startPrecision = Math.max(adaptiveTickPrecision(values), compact ? 3 : 3);
    for (let precision = startPrecision; precision <= 17; precision += 1) {
        const labels = values.map((value) => formatTickWithPrecision(value, precision));
        if (new Set(labels).size === labels.length) {
            return labels;
        }
    }
    const fallback = values.map((value) => normalizeExponentialText(String(value)));
    if (new Set(fallback).size === fallback.length) {
        return fallback;
    }
    const seen = new Set<string>();
    return values.map((value) => {
        const base = formatTickWithPrecision(value, 17);
        let label = base;
        let suffix = 2;
        while (seen.has(label)) {
            label = `${base} (${suffix})`;
            suffix += 1;
        }
        seen.add(label);
        return label;
    });
}

function formatNonlinearTickWithPrecision(value: number, precision: number): string {
    if (!isFiniteNumber(value)) {
        return '-';
    }
    if (value === 0) {
        return '0';
    }
    const rounded = Number(value.toPrecision(precision));
    if (!isFiniteNumber(rounded)) {
        return formatScaleNumber(value);
    }
    if (rounded === 0) {
        return '0';
    }
    const absolute = Math.abs(rounded);
    if (absolute >= 10_000 || absolute < 0.001) {
        return normalizeExponentialText(rounded.toExponential());
    }
    return String(rounded);
}

/** Clean raw-unit labels for log10/symlog ticks without binary64 formatting noise. */
export function formatNonlinearTickLabels(values: readonly number[], compact = false): string[] {
    if (values.length === 0) {
        return [];
    }
    const startPrecision = compact ? 10 : 12;
    for (let precision = startPrecision; precision <= 17; precision += 1) {
        const labels = values.map((value) => formatNonlinearTickWithPrecision(value, precision));
        if (new Set(labels).size === labels.length) {
            return labels;
        }
    }
    return formatScaleTickLabels(values, compact);
}

export function formatScaleNumber(value: number): string {
    if (!isFiniteNumber(value)) {
        return 'nonfinite';
    }
    if (Object.is(value, -0)) {
        return '0';
    }
    return String(value);
}

export function formatScaleOffset(offset: number): string {
    if (!isFiniteNumber(offset) || offset === 0) {
        return '0';
    }
    const absolute = Math.abs(offset);
    let magnitude: string;
    if (absolute >= 10_000 || absolute < 0.001) {
        magnitude = normalizeExponentialText(offset.toExponential(0));
    } else {
        magnitude = Object.is(offset, -0) ? '0' : String(offset);
    }
    return offset > 0 ? `+${magnitude}` : magnitude;
}

export function chooseScaleAxisOffset(min: number, max: number): number {
    if (!isFiniteNumber(min) || !isFiniteNumber(max) || !(max > min)) {
        return 0;
    }
    const span = max - min;
    if (!(span > 0) || !Number.isFinite(span)) {
        return 0;
    }
    const magnitude = Math.max(Math.abs(min), Math.abs(max));
    if (!(magnitude > 0) || !Number.isFinite(magnitude) || span / magnitude > 0.01) {
        return 0;
    }
    const midpoint = min + span / 2;
    if (!isFiniteNumber(midpoint) || midpoint === 0) {
        return 0;
    }
    const absolute = Math.abs(midpoint);
    const exponent = Math.floor(Math.log10(absolute));
    const scale = Math.pow(10, exponent);
    if (!(scale > 0) || !Number.isFinite(scale)) {
        return 0;
    }
    const fraction = absolute / scale;
    const rounded = Math.max(1, Math.round(fraction));
    const base = (rounded >= 10 ? 10 : rounded) * scale;
    if (!(base > 0) || !Number.isFinite(base)) {
        return 0;
    }
    const offset = Math.sign(midpoint) * base;
    if (!isFiniteNumber(offset)) {
        return 0;
    }
    const residualMin = min - offset;
    const residualMax = max - offset;
    if (
        !Number.isFinite(residualMin) ||
        !Number.isFinite(residualMax) ||
        !(residualMax > residualMin) ||
        !Number.isFinite(residualMax - residualMin)
    ) {
        return 0;
    }
    return offset;
}

function estimateTextWidth(text: string, fontSize: number, fontWeight = 400): number {
    const factor = fontWeight >= 600 ? 0.8 : 0.72;
    return text.length * fontSize * factor + 2;
}

function clamp(value: number, min: number, max: number): number {
    return Math.min(Math.max(value, min), Math.max(min, max));
}

// ---------------------------------------------------------------------------
// Scale validation and transforms
// ---------------------------------------------------------------------------

export function isValidScale(scale: Scale | undefined): scale is Scale {
    if (!scale || typeof scale !== 'object') {
        return false;
    }
    if (scale.kind === 'linear' || scale.kind === 'log10') {
        return true;
    }
    return scale.kind === 'symlog' && isFiniteNumber(scale.constant) && scale.constant > 0;
}

export function scaleLabel(scale: Scale): string {
    switch (scale.kind) {
        case 'linear':
            return 'Linear';
        case 'log10':
            return 'Log10';
        case 'symlog':
            return `Symlog (c=${formatScaleNumber(scale.constant)})`;
    }
}

function scaleInvalidMessage(scale: Scale): string {
    if (scale.kind === 'symlog') {
        return 'Symlog constant must be a positive finite number in axis units. Choose linear or a valid symlog constant.';
    }
    return 'Unsupported scale. Choose linear, log10 or symlog.';
}

export function transformScaleValue(value: number, scale: Scale): number | undefined {
    if (!isFiniteNumber(value) || !isValidScale(scale)) {
        return undefined;
    }
    if (scale.kind === 'linear') {
        return value;
    }
    if (scale.kind === 'log10') {
        if (!(value > 0)) {
            return undefined;
        }
        const transformed = Math.log10(value);
        return Number.isFinite(transformed) ? transformed : undefined;
    }
    const constant = scale.constant;
    if (value === 0) {
        return 0;
    }
    const absolute = Math.abs(value);
    const ratio = absolute / constant;
    let magnitude: number;
    if (ratio === 0) {
        // |x|/c underflowed below the smallest positive binary64. The exact
        // transform is positive but far below the representable range, so an
        // explicit refusal is safer than returning a clamped finite value
        // whose inverse would be inaccurate.
        return undefined;
    }
    if (Number.isFinite(ratio)) {
        const log1pValue = Math.log1p(ratio);
        if (!Number.isFinite(log1pValue)) {
            return undefined;
        }
        magnitude = log1pValue / Math.LN10;
    } else {
        // |x|/c overflowed, but log10(|x|) - log10(c) can still be finite and is
        // the asymptotic value of log10(1 + |x|/c) for |x| >> c.
        const logDifference = Math.log10(absolute) - Math.log10(constant);
        if (!Number.isFinite(logDifference)) {
            return undefined;
        }
        magnitude = logDifference;
    }
    if (!Number.isFinite(magnitude) || !(magnitude > 0)) {
        return undefined;
    }
    const transformed = Math.sign(value) * magnitude;
    if (!Number.isFinite(transformed)) {
        return undefined;
    }
    // Refuse finite inputs whose forward/inverse round trip cannot meet tight
    // relative accuracy (subnormal-ratio underflow or conservative inverse
    // overflow guards). Planning and validation then report an explicit refusal
    // instead of silently distorting the axis.
    const restored = inverseTransformScaleValue(transformed, scale);
    if (!isFiniteNumber(restored)) {
        return undefined;
    }
    const relativeError = Math.abs(restored - value) / absolute;
    if (!Number.isFinite(relativeError) || relativeError > 1e-9) {
        return undefined;
    }
    return transformed;
}

export function inverseTransformScaleValue(transformed: number, scale: Scale): number | undefined {
    if (!isFiniteNumber(transformed) || !isValidScale(scale)) {
        return undefined;
    }
    if (scale.kind === 'linear') {
        return transformed;
    }
    if (scale.kind === 'log10') {
        const value = Math.pow(10, transformed);
        return Number.isFinite(value) && value > 0 ? value : undefined;
    }
    const constant = scale.constant;
    if (transformed === 0) {
        return 0;
    }
    const magnitude = Math.abs(transformed);
    if (!Number.isFinite(magnitude)) {
        return undefined;
    }
    const sign = transformed < 0 ? -1 : 1;
    if (magnitude < 1e-300) {
        // For tiny arguments expm1(y ln10) ~ y ln10. Multiplying the constant
        // before ln10 preserves relative accuracy when y is subnormal and the
        // constant is large, where rounding y * ln10 first loses significant
        // digits (and previously produced wildly inaccurate round trips).
        const linear = constant * magnitude * Math.LN10;
        if (!isFiniteNumber(linear) || !(linear > 0)) {
            return undefined;
        }
        const signedLinear = sign * linear;
        return Number.isFinite(signedLinear) ? signedLinear : undefined;
    }
    const exponent = magnitude * Math.LN10;
    if (!Number.isFinite(exponent)) {
        return undefined;
    }
    let expanded: number;
    if (exponent <= 709.0) {
        expanded = Math.expm1(exponent);
    } else {
        const power = Math.pow(10, magnitude);
        if (!Number.isFinite(power) || !(power > 1)) {
            return undefined;
        }
        expanded = power - 1;
    }
    if (!Number.isFinite(expanded) || !(expanded > 0)) {
        return undefined;
    }
    const value = constant * expanded;
    if (!isFiniteNumber(value) || !(value > 0)) {
        return undefined;
    }
    const signed = sign * value;
    return Number.isFinite(signed) ? signed : undefined;
}

/** Symlog forward transform exposed for tests and callers. */
export function symlogTransform(value: number, constant: number): number | undefined {
    return transformScaleValue(value, { kind: 'symlog', constant });
}

/** Symlog inverse transform exposed for tests and callers. */
export function symlogInverse(transformed: number, constant: number): number | undefined {
    return inverseTransformScaleValue(transformed, { kind: 'symlog', constant });
}

// ---------------------------------------------------------------------------
// Domain padding and tick candidates
// ---------------------------------------------------------------------------

function paddedLinearDomain(values: readonly number[]): { min: number; max: number; valid: boolean } {
    const finite = values.filter((value) => Number.isFinite(value));
    if (finite.length === 0) {
        return { min: 0, max: 1, valid: true };
    }
    let min = finite[0];
    let max = finite[0];
    for (const value of finite) {
        if (value < min) {
            min = value;
        }
        if (value > max) {
            max = value;
        }
    }
    if (min === max) {
        const pad = Math.max(Math.abs(min) * 0.1, 1);
        const lower = min - pad;
        const upper = max + pad;
        if (Number.isFinite(lower) && Number.isFinite(upper) && lower < upper && Number.isFinite(upper - lower)) {
            return { min: lower, max: upper, valid: true };
        }
        if (min < 0) {
            return { min, max: 0, valid: Number.isFinite(min) && min < 0 };
        }
        if (min > 0) {
            return { min: 0, max, valid: Number.isFinite(max) && max > 0 };
        }
        return { min: -1, max: 1, valid: true };
    }
    const span = max - min;
    if (!Number.isFinite(span) || !(span > 0)) {
        return { min: 0, max: 1, valid: false };
    }
    const pad = span * 0.06;
    const lower = min - pad;
    const upper = max + pad;
    if (Number.isFinite(lower) && Number.isFinite(upper) && lower < upper && Number.isFinite(upper - lower)) {
        return { min: lower, max: upper, valid: true };
    }
    if (Number.isFinite(min) && Number.isFinite(max) && max > min && Number.isFinite(max - min)) {
        return { min, max, valid: true };
    }
    return { min: 0, max: 1, valid: false };
}

function niceStep(range: number, targetCount: number): number {
    if (!Number.isFinite(range) || !(range > 0)) {
        return 1;
    }
    const rough = range / Math.max(1, targetCount - 1);
    if (!Number.isFinite(rough) || !(rough > 0)) {
        return 1;
    }
    const magnitude = Math.pow(10, Math.floor(Math.log10(rough)));
    const normalized = rough / magnitude;
    const step = normalized <= 1.5 ? 1 : normalized <= 3 ? 2 : normalized <= 7 ? 5 : 10;
    const result = step * magnitude;
    return Number.isFinite(result) && result > 0 ? result : 1;
}

function niceTicks(min: number, max: number, maxCount: number): number[] {
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
        return [];
    }
    if (!(max > min) || !Number.isFinite(max - min)) {
        return [min];
    }
    const step = niceStep(max - min, maxCount);
    if (!(step > 0) || !Number.isFinite(step)) {
        return [min, max];
    }
    const ratioMin = min / step;
    if (!Number.isFinite(ratioMin)) {
        return [min, max];
    }
    const startIndex = Math.ceil(ratioMin - 1e-9);
    if (!Number.isFinite(startIndex)) {
        return [min, max];
    }
    const ticks: number[] = [];
    for (let index = 0; index < maxCount * 3; index += 1) {
        const rawValue = (startIndex + index) * step;
        if (!Number.isFinite(rawValue)) {
            break;
        }
        if (rawValue > max + step * 1e-9) {
            break;
        }
        if (rawValue >= min - step * 1e-9) {
            const value = Object.is(rawValue, -0) ? 0 : rawValue;
            if (ticks.length === 0 || value !== ticks[ticks.length - 1]) {
                ticks.push(value);
            }
        }
        if (ticks.length >= maxCount) {
            break;
        }
    }
    if (ticks.length === 0) {
        return [min, max];
    }
    if (ticks.length === 1) {
        return max > ticks[0] ? [ticks[0], max] : ticks;
    }
    return ticks;
}

function normalizeSample(sample: ScaleSampleInput): ScaleSample {
    return typeof sample === 'number' ? { value: sample } : sample;
}

function normalizeViewport(
    viewport: number | PlanAxisViewport | undefined,
    orientationOverride?: 'horizontal' | 'vertical'
): { start: number; end: number; length: number; orientation: 'horizontal' | 'vertical' } {
    const orientation =
        orientationOverride ?? (typeof viewport === 'object' && viewport ? viewport.orientation : undefined) ?? 'horizontal';
    if (typeof viewport === 'number') {
        return { start: 0, end: viewport, length: viewport, orientation };
    }
    const explicitStart = viewport && isFiniteNumber(viewport.start) ? viewport.start : undefined;
    const explicitEnd = viewport && isFiniteNumber(viewport.end) ? viewport.end : undefined;
    const explicitLength = viewport && isFiniteNumber(viewport.length) ? viewport.length : undefined;
    let start = explicitStart ?? 0;
    let end = explicitEnd ?? (explicitLength !== undefined ? start + explicitLength : 0);
    if (explicitStart !== undefined && explicitEnd === undefined && explicitLength !== undefined) {
        end = explicitStart + explicitLength;
    }
    const length = end - start;
    return { start, end, length, orientation };
}

function refusal(
    axis: string,
    scale: Scale,
    code: string,
    message: string,
    firstIncompatible?: IncompatibleSample,
    issues?: readonly ScaleIssue[]
): ScaleRefusal {
    return {
        ok: false,
        axis,
        code,
        message,
        issues: issues ?? [
            {
                code,
                axis,
                message,
                ...(firstIncompatible?.series ? { series: firstIncompatible.series } : {}),
                ...(firstIncompatible?.row !== undefined ? { row: firstIncompatible.row } : {}),
                ...(firstIncompatible ? { value: firstIncompatible.value } : {})
            }
        ],
        ...(firstIncompatible ? { firstIncompatible } : {}),
        scale
    };
}

function tickCollisionFilter(
    ticks: readonly Omit<AxisTick, 'position'>[],
    positions: readonly number[],
    orientation: 'horizontal' | 'vertical',
    measure: ReferenceTextMeasure,
    fontSize: number,
    axisLength: number,
    priority?: (tick: Omit<AxisTick, 'position'>) => boolean
): AxisTick[] {
    const combined = ticks
        .map((tick, index) => ({ ...tick, position: positions[index] }))
        .filter((tick) => Number.isFinite(tick.position) && Number.isFinite(tick.value) && typeof tick.label === 'string')
        .sort((left, right) => left.position - right.position || left.value - right.value);
    const deduped: AxisTick[] = [];
    const epsilon = Math.max(1e-9, Math.abs(axisLength) * 1e-9);
    for (const tick of combined) {
        if (deduped.length === 0 || Math.abs(tick.position - deduped[deduped.length - 1].position) > epsilon) {
            deduped.push(tick);
        }
    }
    if (deduped.length <= 1) {
        return deduped;
    }
    if (priority) {
        const prioritized = deduped.filter((tick) => priority(tick));
        const ordinary = deduped.filter((tick) => !priority(tick));
        if (prioritized.length > 0) {
            const keptBoxes: Array<{ readonly tick: AxisTick; readonly left: number; readonly right: number; readonly position: number }> =
                [];
            const boxFor = (tick: AxisTick): { readonly tick: AxisTick; readonly left: number; readonly right: number } => {
                if (orientation === 'horizontal') {
                    const rawWidth = measure(tick.label, fontSize, 400);
                    const width = Number.isFinite(rawWidth) && rawWidth > 0 ? rawWidth : estimateTextWidth(tick.label, fontSize, 400);
                    return { tick, left: tick.position - width / 2, right: tick.position + width / 2 };
                }
                return { tick, left: 0, right: 0 };
            };
            const conflicts = (candidate: {
                readonly tick: AxisTick;
                readonly left: number;
                readonly right: number;
                readonly position: number;
            }): boolean => {
                if (orientation === 'horizontal') {
                    return keptBoxes.some((kept) => candidate.left < kept.right + 4 && kept.left < candidate.right + 4);
                }
                const minGap = Math.max(8, Math.abs(fontSize) * 1.35);
                return keptBoxes.some((kept) => Math.abs(candidate.position - kept.position) < minGap);
            };
            for (const tick of prioritized) {
                const box = boxFor(tick);
                const entry = { ...box, position: tick.position };
                if (!conflicts(entry)) {
                    keptBoxes.push(entry);
                }
            }
            for (const tick of ordinary) {
                const box = boxFor(tick);
                const entry = { ...box, position: tick.position };
                if (!conflicts(entry)) {
                    keptBoxes.push(entry);
                }
            }
            return keptBoxes.map((entry) => entry.tick).sort((left, right) => left.position - right.position || left.value - right.value);
        }
    }
    const kept: AxisTick[] = [];
    if (orientation === 'horizontal') {
        const boxes = deduped.map((tick) => {
            const rawWidth = measure(tick.label, fontSize, 400);
            const width = Number.isFinite(rawWidth) && rawWidth > 0 ? rawWidth : estimateTextWidth(tick.label, fontSize, 400);
            return { tick, left: tick.position - width / 2, right: tick.position + width / 2 };
        });
        // Keep the first and last labels when they fit, then fill interior labels without overlap.
        const first = boxes[0];
        kept.push(first.tick);
        const last = boxes[boxes.length - 1];
        let lastKept = first;
        for (let index = 1; index < boxes.length; index += 1) {
            const box = boxes[index];
            const previous = kept[kept.length - 1];
            const previousBox = boxes.find((entry) => entry.tick === previous) ?? first;
            if (box.tick === last.tick) {
                if (box.left >= previousBox.right + 4 && last.right - last.left >= 0) {
                    kept.push(box.tick);
                    lastKept = box;
                }
                continue;
            }
            const overlaps = kept.some((entry) => {
                const entryBox = boxes.find((candidate) => candidate.tick === entry);
                if (!entryBox) {
                    return false;
                }
                return box.left < entryBox.right + 4 && entryBox.left < box.right + 4;
            });
            if (!overlaps) {
                kept.push(box.tick);
            }
        }
        if (lastKept === first && boxes.length > 1) {
            const lastBox = boxes[boxes.length - 1];
            const firstBox = boxes[0];
            if (lastBox.left >= firstBox.right + 4) {
                kept.push(lastBox.tick);
            }
        }
    } else {
        const minGap = Math.max(8, Math.abs(fontSize) * 1.35);
        const first = deduped[0];
        const last = deduped[deduped.length - 1];
        kept.push(first);
        for (let index = 1; index < deduped.length; index += 1) {
            const tick = deduped[index];
            const previous = kept[kept.length - 1];
            if (Math.abs(tick.position - previous.position) < minGap) {
                continue;
            }
            if (tick === last) {
                if (Math.abs(tick.position - previous.position) >= minGap) {
                    kept.push(tick);
                }
                continue;
            }
            kept.push(tick);
        }
        if (kept.length > 1 && kept[kept.length - 1] === first) {
            kept.push(deduped[deduped.length - 1]);
        }
    }
    return kept;
}

function logTickCandidates(domainMin: number, domainMax: number, maxCount: number): number[] {
    const min = Math.max(domainMin, Number.MIN_VALUE);
    const max = Math.max(domainMax, min);
    const values: number[] = [];
    const startExponent = Math.floor(Math.log10(min)) - 1;
    const endExponent = Math.ceil(Math.log10(max)) + 1;
    if (!Number.isFinite(startExponent) || !Number.isFinite(endExponent) || endExponent - startExponent > 40) {
        return niceTicks(Math.log10(min), Math.log10(max), maxCount)
            .map((exponent) => inverseTransformScaleValue(exponent, { kind: 'log10' }))
            .filter((value): value is number => isFiniteNumber(value));
    }
    for (let exponent = startExponent; exponent <= endExponent; exponent += 1) {
        for (const multiplier of [1, 2, 5]) {
            const value = multiplier * Math.pow(10, exponent);
            if (isFiniteNumber(value) && value > 0 && value >= min * (1 - 1e-12) && value <= max * (1 + 1e-12)) {
                values.push(value);
            }
        }
    }
    if (values.length < 2) {
        const fallback = niceTicks(Math.log10(min), Math.log10(max), maxCount)
            .map((exponent) => inverseTransformScaleValue(exponent, { kind: 'log10' }))
            .filter((value): value is number => isFiniteNumber(value));
        for (const value of fallback) {
            if (value >= min * (1 - 1e-12) && value <= max * (1 + 1e-12)) {
                values.push(value);
            }
        }
    }
    const unique = Array.from(new Set(values.sort((left, right) => left - right)));
    if (unique.length === 0) {
        return [domainMin, domainMax].filter((value) => isFiniteNumber(value) && value > 0);
    }
    return unique;
}

function symlogTickCandidates(
    domainMin: number,
    domainMax: number,
    transformMin: number,
    transformMax: number,
    constant: number,
    maxCount: number
): number[] {
    const transformed = niceTicks(transformMin, transformMax, maxCount);
    const raw: number[] = [];
    for (const value of transformed) {
        const inverse = inverseTransformScaleValue(value, { kind: 'symlog', constant });
        if (!isFiniteNumber(inverse)) {
            continue;
        }
        const rounded = Math.abs(inverse) < 1e-12 * Math.max(1, Math.abs(inverse)) ? 0 : inverse;
        if (rounded >= domainMin * (1 - 1e-9) - 1e-12 && rounded <= domainMax * (1 + 1e-9) + 1e-12) {
            raw.push(rounded);
        }
    }
    if (domainMin <= 0 && domainMax >= 0 && !raw.some((value) => value === 0)) {
        raw.push(0);
    }
    raw.sort((left, right) => left - right);
    return Array.from(new Set(raw));
}

export function scaleDescriptor(scale: Scale, domainMin?: number, domainMax?: number): string {
    if (scale.kind === 'linear') {
        return 'linear';
    }
    if (scale.kind === 'log10') {
        if (isFiniteNumber(domainMin) && isFiniteNumber(domainMax) && domainMin > 0 && domainMax > 0) {
            const minExp = Math.floor(Math.log10(domainMin));
            const maxExp = Math.ceil(Math.log10(domainMax));
            return `log10 (10^${minExp} to 10^${maxExp})`;
        }
        return 'log10';
    }
    return `symlog (c=${formatScaleNumber(scale.constant)})`;
}

export function scaleSuffix(scale: Scale, offsetLabel?: string, domainMin?: number, domainMax?: number): string {
    if (scale.kind === 'linear') {
        return offsetLabel ? ` [offset ${offsetLabel}]` : '';
    }
    if (scale.kind === 'log10') {
        const descriptor = scaleDescriptor(scale, domainMin, domainMax);
        const exponentPart = descriptor.startsWith('log10 (') ? descriptor.slice('log10 ('.length, -1) : undefined;
        return ` [${exponentPart ? `log10; ${exponentPart}` : 'log10'}]`;
    }
    return ` [symlog c=${formatScaleNumber(scale.constant)}]`;
}

/**
 * Plan one display axis from visible samples and a scale descriptor.
 * Invalid scales/log non-positive data return an explicit refusal; nothing throws.
 */
export function planAxis(
    samples: readonly ScaleSampleInput[],
    scale: Scale,
    viewport: number | PlanAxisViewport,
    measureText?: ReferenceTextMeasure,
    options: PlanAxisOptions = {}
): AxisPlan {
    const axis = options.axisId ?? 'axis';
    const normalizedSamples = samples.map(normalizeSample).filter((sample) => typeof sample.value === 'number');
    const axisLabel = axis === 'x' ? 'X axis' : axis === 'overlay' ? 'Overlay y-axis' : axis === 'derived' ? 'Metric y-axis' : axis;

    if (!isValidScale(scale)) {
        const message = `${axisLabel}: ${scaleInvalidMessage(scale)}`;
        return refusal(axis, scale, 'invalid-scale', message);
    }

    const resolvedViewport = normalizeViewport(viewport, options.orientation);
    if (
        !Number.isFinite(resolvedViewport.start) ||
        !Number.isFinite(resolvedViewport.end) ||
        !Number.isFinite(resolvedViewport.length) ||
        !(Math.abs(resolvedViewport.length) > 0)
    ) {
        return refusal(axis, scale, 'invalid-viewport', `${axisLabel}: viewport length must be positive and finite.`);
    }

    if (scale.kind === 'log10') {
        for (const sample of normalizedSamples) {
            if (!isFiniteNumber(sample.value) || !(sample.value > 0)) {
                const first: IncompatibleSample = {
                    axis,
                    ...(sample.series !== undefined ? { series: sample.series } : {}),
                    ...(sample.row !== undefined ? { row: sample.row } : {}),
                    value: sample.value,
                    ...(sample.role !== undefined ? { role: sample.role } : {})
                };
                const seriesText = sample.series ? `series ${sample.series}` : 'sample';
                const rowText = sample.row !== undefined ? ` at row ${sample.row}` : '';
                const valueText = isFiniteNumber(sample.value) ? formatScaleNumber(sample.value) : String(sample.value);
                return refusal(
                    axis,
                    scale,
                    'nonpositive-log-sample',
                    `${axisLabel} log10 requires positive finite values; ${seriesText}${rowText} has ${valueText}. Choose linear or symlog.`,
                    first
                );
            }
        }
    } else if (scale.kind === 'symlog') {
        for (const sample of normalizedSamples) {
            if (!isFiniteNumber(sample.value)) {
                const first: IncompatibleSample = {
                    axis,
                    ...(sample.series !== undefined ? { series: sample.series } : {}),
                    ...(sample.row !== undefined ? { row: sample.row } : {}),
                    value: sample.value,
                    ...(sample.role !== undefined ? { role: sample.role } : {})
                };
                return refusal(
                    axis,
                    scale,
                    'nonfinite-sample',
                    `${axisLabel} symlog requires finite values; ${sample.series ? `series ${sample.series}` : 'sample'}${
                        sample.row !== undefined ? ` at row ${sample.row}` : ''
                    } is not finite. Choose linear or symlog with filtered data.`,
                    first
                );
            }
        }
    }

    if (scale.kind === 'log10' || scale.kind === 'symlog') {
        for (const sample of normalizedSamples) {
            if (!isFiniteNumber(sample.value)) {
                continue;
            }
            const first: IncompatibleSample = {
                axis,
                ...(sample.series !== undefined ? { series: sample.series } : {}),
                ...(sample.row !== undefined ? { row: sample.row } : {}),
                value: sample.value,
                ...(sample.role !== undefined ? { role: sample.role } : {})
            };
            const seriesText = sample.series ? `series ${sample.series}` : 'sample';
            const rowText = sample.row !== undefined ? ` at row ${sample.row}` : '';
            const transformed = transformScaleValue(sample.value, scale);
            if (!isFiniteNumber(transformed)) {
                return refusal(
                    axis,
                    scale,
                    scale.kind === 'symlog' ? 'symlog-transform-overflow' : 'log-transform-overflow',
                    `${axisLabel} ${scale.kind} cannot represent ${seriesText}${rowText} (${formatScaleNumber(sample.value)}) in finite transformed coordinates. Choose linear or symlog with a supported range.`,
                    first
                );
            }
            if (scale.kind === 'symlog') {
                // Symlog inverse overflow is the guard for unrepresentable |x|/c
                // ratios; log10 only needs a finite forward projection.
                const inverse = inverseTransformScaleValue(transformed, scale);
                if (!isFiniteNumber(inverse)) {
                    return refusal(
                        axis,
                        scale,
                        'symlog-inverse-overflow',
                        `${axisLabel} symlog inverse overflows for ${seriesText}${rowText} (${formatScaleNumber(sample.value)}). Choose linear or symlog with a finite constant/range.`,
                        first
                    );
                }
            }
        }
    }

    // Resolve raw domain.
    let domainMin: number;
    let domainMax: number;
    if (options.domain) {
        domainMin = options.domain.min;
        domainMax = options.domain.max;
    } else {
        const finiteValues = normalizedSamples.map((sample) => sample.value).filter((value) => Number.isFinite(value));
        if (scale.kind === 'linear') {
            const base = paddedLinearDomain(finiteValues);
            domainMin = base.min;
            domainMax = base.max;
            if (options.linearIncludeZero && finiteValues.length > 0) {
                const preOffset = chooseScaleAxisOffset(domainMin, domainMax);
                if (preOffset === 0) {
                    const withZero = paddedLinearDomain([0, ...finiteValues]);
                    domainMin = withZero.min;
                    domainMax = withZero.max;
                }
            }
        } else if (scale.kind === 'log10') {
            if (finiteValues.length === 0) {
                domainMin = 1;
                domainMax = 10;
            } else {
                const min = Math.min(...finiteValues);
                const max = Math.max(...finiteValues);
                const tMin = Math.log10(min);
                const tMax = Math.log10(max);
                const span = tMax - tMin;
                const pad = span > 0 && Number.isFinite(span) ? span * 0.06 : 0.1;
                const lowerExponent = tMin - pad;
                const upperExponent = tMax + pad;
                const lowerRaw = Math.pow(10, lowerExponent);
                const upperRaw = Math.pow(10, upperExponent);
                domainMin = isFiniteNumber(lowerRaw) && lowerRaw > 0 ? lowerRaw : Math.max(Number.MIN_VALUE, min);
                domainMax = isFiniteNumber(upperRaw) && upperRaw > 0 ? upperRaw : max;
            }
        } else {
            const constant = scale.constant;
            if (finiteValues.length === 0) {
                domainMin = -1;
                domainMax = 1;
            } else {
                let min = Math.min(...finiteValues);
                let max = Math.max(...finiteValues);
                const includeZero = options.includeZero === true || min <= 0 || max <= 0;
                if (includeZero) {
                    min = Math.min(min, 0);
                    max = Math.max(max, 0);
                }
                const transformedMin = transformScaleValue(min, scale);
                const transformedMax = transformScaleValue(max, scale);
                if (!isFiniteNumber(transformedMin) || !isFiniteNumber(transformedMax)) {
                    return refusal(
                        axis,
                        scale,
                        'symlog-domain-overflow',
                        `${axisLabel} symlog cannot plan a finite domain for these values. Choose linear or symlog with a finite constant/range.`
                    );
                }
                const tMin = transformedMin;
                const tMax = transformedMax;
                const span = tMax - tMin;
                const pad = span > 0 && Number.isFinite(span) ? span * 0.06 : 0.5;
                const lower = inverseTransformScaleValue(tMin - pad, scale);
                const upper = inverseTransformScaleValue(tMax + pad, scale);
                domainMin = isFiniteNumber(lower) ? lower : min;
                domainMax = isFiniteNumber(upper) ? upper : max;
                if (includeZero) {
                    domainMin = Math.min(domainMin, 0);
                    domainMax = Math.max(domainMax, 0);
                }
                void constant;
            }
        }
    }

    if (!isFiniteNumber(domainMin) || !isFiniteNumber(domainMax)) {
        return refusal(axis, scale, 'invalid-domain', `${axisLabel}: domain must be finite.`);
    }
    if (scale.kind === 'log10' && (!(domainMin > 0) || !(domainMax > 0))) {
        return refusal(
            axis,
            scale,
            'nonpositive-log-domain',
            `${axisLabel} log10 domain must be strictly positive. Choose linear or symlog.`
        );
    }
    if (!(domainMax > domainMin)) {
        if (scale.kind === 'linear') {
            const base = paddedLinearDomain([domainMin]);
            domainMin = base.valid ? base.min : 0;
            domainMax = base.valid ? base.max : 1;
        } else {
            // Degenerate explicit domain: create a small valid neighbourhood around the single value.
            if (scale.kind === 'log10') {
                domainMin = domainMin > 0 ? domainMin * 0.9 : 1;
                domainMax = domainMax > 0 ? domainMax * 1.1 : 10;
            } else if (domainMin === 0) {
                domainMin = -Math.max(1, scale.constant);
                domainMax = Math.max(1, scale.constant);
            } else {
                const pad = Math.max(Math.abs(domainMin) * 0.1, scale.constant * 0.1);
                domainMin = domainMin - pad;
                domainMax = domainMax + pad;
            }
        }
    }
    if (
        !isFiniteNumber(domainMin) ||
        !isFiniteNumber(domainMax) ||
        !(domainMax > domainMin) ||
        (scale.kind === 'log10' && !(domainMin > 0))
    ) {
        return refusal(axis, scale, 'invalid-domain', `${axisLabel}: domain must be finite with positive span.`);
    }

    // Linear offset handling.
    let offset = 0;
    let offsetLabel: string | undefined;
    let offsetResidualMin = domainMin;
    let offsetResidualMax = domainMax;
    if (scale.kind === 'linear') {
        const preferred =
            options.preferredOffset !== undefined && options.preferredOffset !== 0 && isFiniteNumber(options.preferredOffset)
                ? options.preferredOffset
                : chooseScaleAxisOffset(domainMin, domainMax);
        offset = preferred;
        offsetResidualMin = domainMin - offset;
        offsetResidualMax = domainMax - offset;
        if (
            !Number.isFinite(offsetResidualMin) ||
            !Number.isFinite(offsetResidualMax) ||
            !(offsetResidualMax > offsetResidualMin) ||
            !Number.isFinite(offsetResidualMax - offsetResidualMin)
        ) {
            offset = 0;
            offsetResidualMin = domainMin;
            offsetResidualMax = domainMax;
        }
        if (offset !== 0) {
            offsetLabel = formatScaleOffset(offset);
        }
    }

    const linearTransform = (value: number): number | undefined => {
        if (!isFiniteNumber(value)) {
            return undefined;
        }
        const residual = value - offset;
        return Number.isFinite(residual) ? residual : undefined;
    };
    const linearInverse = (transformed: number): number | undefined => {
        if (!isFiniteNumber(transformed)) {
            return undefined;
        }
        const value = transformed + offset;
        return Number.isFinite(value) ? value : undefined;
    };

    const transform = scale.kind === 'linear' ? linearTransform : (value: number) => transformScaleValue(value, scale);
    const inverseTransform =
        scale.kind === 'linear' ? linearInverse : (transformed: number) => inverseTransformScaleValue(transformed, scale);

    const transformMin = scale.kind === 'linear' ? offsetResidualMin : transform(domainMin);
    const transformMax = scale.kind === 'linear' ? offsetResidualMax : transform(domainMax);
    if (!isFiniteNumber(transformMin) || !isFiniteNumber(transformMax) || !(transformMax > transformMin)) {
        return refusal(axis, scale, 'invalid-domain', `${axisLabel}: transformed domain must be finite with positive span.`);
    }
    const span = transformMax - transformMin;
    const project = (value: number): number | undefined => {
        const transformed = transform(value);
        if (transformed === undefined) {
            return undefined;
        }
        const fraction = (transformed - transformMin) / span;
        if (!Number.isFinite(fraction)) {
            return undefined;
        }
        const position = resolvedViewport.start + fraction * resolvedViewport.length;
        return Number.isFinite(position) ? position : undefined;
    };
    const unproject = (position: number): number | undefined => {
        if (!isFiniteNumber(position)) {
            return undefined;
        }
        const fraction = (position - resolvedViewport.start) / resolvedViewport.length;
        if (!Number.isFinite(fraction)) {
            return undefined;
        }
        return inverseTransform(transformMin + fraction * span);
    };

    if (scale.kind === 'log10' || scale.kind === 'symlog') {
        for (const sample of normalizedSamples) {
            if (!isFiniteNumber(sample.value)) {
                continue;
            }
            const projected = project(sample.value);
            if (projected === undefined || !Number.isFinite(projected)) {
                const first: IncompatibleSample = {
                    axis,
                    ...(sample.series !== undefined ? { series: sample.series } : {}),
                    ...(sample.row !== undefined ? { row: sample.row } : {}),
                    value: sample.value,
                    ...(sample.role !== undefined ? { role: sample.role } : {})
                };
                return refusal(
                    axis,
                    scale,
                    'projection-overflow',
                    `${axisLabel} ${scale.kind} cannot project ${sample.series ? `series ${sample.series}` : 'sample'}${
                        sample.row !== undefined ? ` at row ${sample.row}` : ''
                    }. Choose linear or symlog with a supported range.`,
                    first
                );
            }
        }
    }

    // Ticks.
    const maxTickCount = Math.max(2, Math.floor(options.maxTickCount ?? 5));
    const compact = options.compact === true;
    const fontSize = options.tickFontSize ?? (compact ? 9 : 10);
    const measure = measureText ?? estimateTextWidth;
    const tickValues: number[] = [];
    if (scale.kind === 'linear') {
        const residualValues = niceTicks(transformMin, transformMax, maxTickCount).filter(
            (value, index, values) => Number.isFinite(value) && (index === 0 || value !== values[index - 1])
        );
        for (const residual of residualValues) {
            const raw = offset + residual;
            if (isFiniteNumber(raw)) {
                tickValues.push(raw);
            }
        }
    } else if (scale.kind === 'log10') {
        tickValues.push(...logTickCandidates(domainMin, domainMax, maxTickCount));
    } else {
        tickValues.push(...symlogTickCandidates(domainMin, domainMax, transformMin, transformMax, scale.constant, maxTickCount));
    }
    let uniqueTickValues = tickValues.filter(
        (value, index, values) => isFiniteNumber(value) && values.findIndex((candidate) => candidate === value) === index
    );
    if (scale.kind === 'symlog' && domainMin <= 0 && domainMax >= 0 && !uniqueTickValues.some((value) => value === 0)) {
        uniqueTickValues = [...uniqueTickValues, 0].sort((left, right) => left - right);
    }
    const labels =
        scale.kind === 'linear'
            ? formatScaleTickLabels(
                  uniqueTickValues.map((value) => value - offset),
                  compact
              )
            : formatNonlinearTickLabels(uniqueTickValues, compact);
    const preliminaryTicks: Omit<AxisTick, 'position'>[] = [];
    const preliminaryPositions: number[] = [];
    for (let index = 0; index < uniqueTickValues.length; index += 1) {
        const value = uniqueTickValues[index];
        const transformedTick = scale.kind === 'linear' ? value - offset : transform(value);
        const position = project(value);
        if (transformedTick === undefined || !Number.isFinite(transformedTick) || position === undefined || !Number.isFinite(position)) {
            continue;
        }
        preliminaryTicks.push({ value, residual: transformedTick, label: labels[index] ?? formatScaleNumber(value) });
        preliminaryPositions.push(position);
    }
    const ticks = tickCollisionFilter(
        preliminaryTicks,
        preliminaryPositions,
        resolvedViewport.orientation,
        measure,
        fontSize,
        Math.abs(resolvedViewport.length),
        scale.kind === 'symlog' && domainMin <= 0 && domainMax >= 0 ? (tick) => tick.value === 0 : undefined
    );

    const minExp = scale.kind === 'log10' ? Math.floor(Math.log10(domainMin)) : undefined;
    const maxExp = scale.kind === 'log10' ? Math.ceil(Math.log10(domainMax)) : undefined;
    const descriptor = scaleDescriptor(scale, domainMin, domainMax);
    const suffix = scaleSuffix(scale, offsetLabel, domainMin, domainMax);
    const notes: string[] = [];
    if (scale.kind === 'log10') {
        notes.push(
            `X/Y log10 scale displays positive raw values by base-10 logarithm; raw values in table and CSV are unchanged${minExp !== undefined && maxExp !== undefined ? ` (domain 10^${minExp} to 10^${maxExp})` : ''}.`
        );
    } else if (scale.kind === 'symlog') {
        notes.push(
            `Symlog scale displays sign(x) * log10(1 + |x| / c) with c = ${formatScaleNumber(scale.constant)} in axis units; raw values in table and CSV are unchanged.`
        );
    }

    return {
        ok: true,
        axis,
        scale,
        scaleKind: scale.kind,
        scaleLabel: scaleLabel(scale),
        scaleDescriptor: descriptor,
        scaleSuffix: suffix,
        offset,
        ...(offsetLabel ? { offsetLabel } : {}),
        ...(minExp !== undefined ? { exponentMin: minExp } : {}),
        ...(maxExp !== undefined ? { exponentMax: maxExp } : {}),
        domainMin,
        domainMax,
        transformMin,
        transformMax,
        ticks,
        notes,
        viewport: resolvedViewport,
        transform,
        inverseTransform,
        project,
        unproject
    };
}

// ---------------------------------------------------------------------------
// PlotView helpers
// ---------------------------------------------------------------------------

export interface PlotScaleSamples {
    readonly x: readonly ScaleSample[];
    readonly overlay: readonly ScaleSample[];
    readonly derived: readonly ScaleSample[];
}

export interface PlotViewScaleValidation {
    readonly ok: boolean;
    readonly refusals: readonly ScaleRefusal[];
    readonly first?: ScaleRefusal;
}

function uncertaintyArray(series: { readonly absoluteStandardUncertainty?: readonly number[] }): readonly number[] | undefined {
    return Array.isArray(series.absoluteStandardUncertainty) ? series.absoluteStandardUncertainty : undefined;
}

export function hasSuppliedUncertainty(series: {
    readonly absoluteStandardUncertainty?: readonly number[];
    readonly values?: readonly number[];
}): boolean {
    const u = uncertaintyArray(series);
    if (!u) {
        return false;
    }
    if (u.some((value) => isFiniteNumber(value))) {
        return true;
    }
    return u.length > 0 && u.length >= (series.values?.length ?? u.length) && u.every((value) => value === 0);
}

export function uncertaintySeriesIds(applied: Applied): { readonly reference: string; readonly calculation: string } {
    return { reference: 'reference', calculation: 'calculation' };
}

function seriesIsVisible(view: Pick<PlotView, 'visibleIds'> | undefined, id: string): boolean {
    if (!view || !Array.isArray(view.visibleIds)) {
        return true;
    }
    return view.visibleIds.includes(id);
}

export function collectPlotViewSamples(
    applied: Applied,
    metric: Metric,
    view?: Pick<PlotView, 'visibleIds' | 'uncertaintyIds'>
): PlotScaleSamples {
    const ids = uncertaintySeriesIds(applied);
    const x: ScaleSample[] = [];
    const overlay: ScaleSample[] = [];
    const derived: ScaleSample[] = [];
    const grid = applied.reference.grid;
    const rowCount = Math.min(
        applied.rows.length,
        applied.reference.values.length,
        applied.calculation.values.length,
        grid.kind === 'bins' ? Math.min(grid.low.length, grid.high.length) : grid.x.length
    );
    for (let index = 0; index < rowCount; index += 1) {
        const row = index + 1;
        if (grid.kind === 'points') {
            x.push({ value: grid.x[index], series: 'coordinate', row, role: 'coordinate' });
        } else {
            x.push({ value: grid.low[index], series: 'coordinate', row, role: 'lower-bound' });
            x.push({ value: grid.high[index], series: 'coordinate', row, role: 'upper-bound' });
        }
    }
    const enabled = Array.isArray(view?.uncertaintyIds) ? new Set(view!.uncertaintyIds) : undefined;
    const referenceVisible = seriesIsVisible(view, ids.reference);
    const calculationVisible = seriesIsVisible(view, ids.calculation);
    for (let index = 0; index < rowCount; index += 1) {
        const row = index + 1;
        const refValue = applied.reference.values[index];
        if (referenceVisible) {
            overlay.push({ value: refValue, series: 'reference', row, role: 'value' });
            const u = uncertaintyArray(applied.reference)?.[index];
            if (enabled?.has(ids.reference) && isFiniteNumber(u)) {
                const magnitude = Math.abs(u);
                overlay.push({ value: refValue - magnitude, series: 'reference', row, role: 'lower-endpoint' });
                overlay.push({ value: refValue + magnitude, series: 'reference', row, role: 'upper-endpoint' });
            }
        }
        const calcValue = applied.calculation.values[index];
        if (calculationVisible) {
            overlay.push({ value: calcValue, series: 'calculation', row, role: 'value' });
            const u = uncertaintyArray(applied.calculation)?.[index];
            if (enabled?.has(ids.calculation) && isFiniteNumber(u)) {
                const magnitude = Math.abs(u);
                overlay.push({ value: calcValue - magnitude, series: 'calculation', row, role: 'lower-endpoint' });
                overlay.push({ value: calcValue + magnitude, series: 'calculation', row, role: 'upper-endpoint' });
            }
        }
        const entry = applied.rows[index]?.[metric];
        if (entry && entry.value !== null && isFiniteNumber(entry.value) && entry.reason === undefined) {
            derived.push({ value: entry.value, series: 'metric', row, role: 'value' });
        }
    }
    return { x, overlay, derived };
}

export interface PlotViewAxes {
    readonly x: Scale;
    readonly overlay: Scale;
    readonly derived: Scale;
}

export function validatePlotViewScales(axes: PlotViewAxes, samples: PlotScaleSamples): PlotViewScaleValidation {
    const refusals: ScaleRefusal[] = [];
    for (const [axis, scale, axisSamples] of [
        ['x', axes.x, samples.x],
        ['overlay', axes.overlay, samples.overlay],
        ['derived', axes.derived, samples.derived]
    ] as const) {
        const plan = planAxis(axisSamples, scale, 100, undefined, { axisId: axis });
        if (!plan.ok) {
            refusals.push(plan);
        }
    }
    return {
        ok: refusals.length === 0,
        refusals,
        ...(refusals.length > 0 ? { first: refusals[0] } : {})
    };
}

export function defaultPlotView(applied: Applied, metric: Metric): PlotView {
    const referenceSupplied = hasSuppliedUncertainty(applied.reference);
    return {
        metric,
        x: { kind: 'linear' },
        overlay: { kind: 'linear' },
        derived: { kind: 'linear' },
        activeId: 'calculation',
        visibleIds: ['reference', 'calculation'],
        uncertaintyIds: referenceSupplied ? ['reference'] : []
    };
}

export interface PlotViewScaleReset {
    readonly view: PlotView;
    readonly refusals: readonly ScaleRefusal[];
    readonly notes: readonly string[];
}

/** Reset only invalid axes to linear while preserving valid scales and all view ids. */
export function resetInvalidPlotViewScales(view: PlotView, samples: PlotScaleSamples): PlotViewScaleReset {
    const validation = validatePlotViewScales(view, samples);
    if (validation.ok) {
        return { view, refusals: [], notes: [] };
    }
    const resetAxes = new Set(validation.refusals.map((item) => item.axis));
    const next: PlotView = {
        ...view,
        ...(resetAxes.has('x') ? { x: { kind: 'linear' as const } } : {}),
        ...(resetAxes.has('overlay') ? { overlay: { kind: 'linear' as const } } : {}),
        ...(resetAxes.has('derived') ? { derived: { kind: 'linear' as const } } : {})
    };
    const notes = validation.refusals.map(
        (item) => `${item.message} Reset ${item.axis === 'x' ? 'X' : item.axis === 'overlay' ? 'overlay Y' : 'metric Y'} axis to linear.`
    );
    return { view: next, refusals: validation.refusals, notes };
}

export interface PlotViewScaleChange {
    readonly ok: boolean;
    readonly view: PlotView;
    readonly refusal?: ScaleRefusal;
}

/** Validate one proposed axis scale; invalid proposals leave the previous view untouched. */
export function applyPlotViewScaleChange(
    current: PlotView,
    axis: ReferenceAxisName,
    nextScale: Scale,
    samples: PlotScaleSamples
): PlotViewScaleChange {
    const proposed: PlotView = { ...current, [axis]: nextScale };
    const validation = validatePlotViewScales(proposed, samples);
    if (!validation.ok) {
        return { ok: false, view: current, ...(validation.first ? { refusal: validation.first } : {}) };
    }
    return { ok: true, view: proposed };
}

export function updateSymlogConstant(current: PlotView, constant: number, samples: PlotScaleSamples): PlotViewScaleChange {
    if (!isFiniteNumber(constant) || constant <= 0) {
        const refusal: ScaleRefusal = {
            ok: false,
            axis: 'symlog',
            code: 'invalid-constant',
            message: 'Symlog constant must be a positive finite number in axis units. Choose linear or enter a valid symlog constant.',
            issues: [{ code: 'invalid-constant', message: 'Symlog constant must be a positive finite number in axis units.' }],
            scale: { kind: 'symlog', constant }
        };
        return { ok: false, view: current, refusal };
    }
    const proposed: PlotView = {
        ...current,
        ...(current.x.kind === 'symlog' ? { x: { kind: 'symlog' as const, constant } } : {}),
        ...(current.overlay.kind === 'symlog' ? { overlay: { kind: 'symlog' as const, constant } } : {}),
        ...(current.derived.kind === 'symlog' ? { derived: { kind: 'symlog' as const, constant } } : {})
    };
    const validation = validatePlotViewScales(proposed, samples);
    if (!validation.ok) {
        return { ok: false, view: current, ...(validation.first ? { refusal: validation.first } : {}) };
    }
    return { ok: true, view: proposed };
}

/** Validate a proposed uncertainty-bar selection against the current scales and visible data. */
export function applyPlotViewUncertaintyIds(
    current: PlotView,
    uncertaintyIds: readonly string[],
    applied: Applied,
    metric: Metric
): PlotViewScaleChange {
    const proposed: PlotView = { ...current, uncertaintyIds: [...uncertaintyIds] };
    const samples = collectPlotViewSamples(applied, metric, proposed);
    const validation = validatePlotViewScales(proposed, samples);
    if (!validation.ok) {
        return { ok: false, view: current, ...(validation.first ? { refusal: validation.first } : {}) };
    }
    return { ok: true, view: proposed };
}

export function toggleUncertaintySelection(view: PlotView, id: string, availableIds: readonly string[]): PlotView {
    if (!availableIds.includes(id)) {
        return view;
    }
    const current = Array.isArray(view.uncertaintyIds) ? view.uncertaintyIds : [];
    const next = current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id];
    return { ...view, uncertaintyIds: next };
}

export function isolateUncertaintySelection(view: PlotView, id: string, availableIds: readonly string[]): PlotView {
    if (!availableIds.includes(id)) {
        return view;
    }
    return { ...view, uncertaintyIds: [id] };
}

export interface UncertaintyOverlapSummary {
    readonly referenceRows: number;
    readonly calculationRows: number;
    readonly overlappingRows: number;
    readonly bothDisplayed: boolean;
}

export function hasDrawableUncertainty(series: { readonly absoluteStandardUncertainty?: readonly number[] }): boolean {
    const values = uncertaintyArray(series);
    return values !== undefined && values.some((value) => isFiniteNumber(value) && value > 0);
}

export function summarizeUncertaintyOverlap(
    applied: Applied,
    uncertaintyIds: readonly string[],
    visibleIds?: readonly string[]
): UncertaintyOverlapSummary {
    const refU = uncertaintyArray(applied.reference);
    const calcU = uncertaintyArray(applied.calculation);
    const refVisible = !visibleIds || visibleIds.includes('reference');
    const calcVisible = !visibleIds || visibleIds.includes('calculation');
    const refSelected = uncertaintyIds.includes('reference') && refVisible;
    const calcSelected = uncertaintyIds.includes('calculation') && calcVisible;
    const refDraws = refSelected && hasDrawableUncertainty(applied.reference);
    const calcDraws = calcSelected && hasDrawableUncertainty(applied.calculation);
    let referenceRows = 0;
    let calculationRows = 0;
    let overlappingRows = 0;
    const rowCount = Math.min(applied.reference.values.length, applied.calculation.values.length, applied.rows.length);
    for (let index = 0; index < rowCount; index += 1) {
        const refValue = refU?.[index];
        const calcValue = calcU?.[index];
        const refPositive = refDraws && isFiniteNumber(refValue) && refValue > 0;
        const calcPositive = calcDraws && isFiniteNumber(calcValue) && calcValue > 0;
        if (refPositive) {
            referenceRows += 1;
        }
        if (calcPositive) {
            calculationRows += 1;
        }
        if (refPositive && calcPositive) {
            overlappingRows += 1;
        }
    }
    return {
        referenceRows,
        calculationRows,
        overlappingRows,
        bothDisplayed: refDraws && calcDraws && referenceRows > 0 && calculationRows > 0
    };
}

export function clampScale(value: number, min: number, max: number): number {
    return clamp(value, min, max);
}
