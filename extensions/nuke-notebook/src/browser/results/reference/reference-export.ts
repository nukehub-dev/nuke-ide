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

/**
 * Presentation model, deterministic figure geometry, and explicit downloads
 * for scientific reference comparison.
 *
 * Everything here works from the frozen `Applied` snapshot and the selected
 * metric. No draft field, live model, kernel or Theia service is consulted.
 * Local SVG rendering and PNG composition stay bounded; CSV export neutralizes
 * formula-like text while keeping numeric cells numeric.
 *
 * @module nuke-notebook/browser/results/reference
 */

import { buildExportableChartSvg } from '../notebook-chart-export';
import type {
    Applied,
    Evidence,
    MaskReason,
    Meaning,
    Metric,
    Row,
    Sampling,
    Source,
    SpectralDeclaration,
    UncertaintyType
} from './reference-types';
import { SPECTRAL_DECLARATION_LABELS, UNCERTAINTY_TYPE_LABELS } from './reference-types';

const SVG_NS = 'http://www.w3.org/2000/svg';
const METRIC_ORDER: readonly Metric[] = ['delta', 'relative', 'ratio'];
const MAX_SCENE_WIDTH = 1_400;
export const REFERENCE_CHART_MIN_WIDTH = 120;
const MIN_SCENE_WIDTH = REFERENCE_CHART_MIN_WIDTH;
const TICK_FONT_SIZE_WIDE = 10;
const TICK_FONT_SIZE_COMPACT = 9;
const TITLE_FONT_SIZE_WIDE = 11;
const TITLE_FONT_SIZE_COMPACT = 10;
const AXIS_FONT_SIZE_WIDE = 10;
const AXIS_FONT_SIZE_COMPACT = 9;
const MARKER_RADIUS_WIDE = 3;
const MARKER_RADIUS_COMPACT = 2.5;
const UNCERTAINTY_CAP_WIDE = 4;
const UNCERTAINTY_CAP_COMPACT = 3;
const CALCULATION_DASH = '6 3';
const GUIDE_DASH = '3 3';
const EXPORT_TITLE_FONT_SIZE = 16;
const EXPORT_SUBTITLE_FONT_SIZE = 11;
const EXPORT_SECTION_FONT_SIZE = 12;
const EXPORT_BODY_FONT_SIZE = 11;
const EXPORT_LEGEND_FONT_SIZE = 11;
const EXPORT_LEGEND_SWATCH_WIDTH = 28;
const EXPORT_LEGEND_SWATCH_GAP = 6;
const EXPORT_LEGEND_ITEM_GAP = 16;
const EXPORT_LEGEND_ROW_HEIGHT = 20;

export const REFERENCE_EXPORT_WIDTH = 760;
export const REFERENCE_EXPORT_PADDING = 24;
export const REFERENCE_EXPORT_MAX_HEIGHT = 12_000;

export type ReferenceTheme = 'light' | 'dark';

export interface ReferenceChartPalette {
    readonly background: string;
    readonly ink: string;
    readonly muted: string;
    readonly grid: string;
    readonly axis: string;
    readonly reference: string;
    readonly calculation: string;
    readonly metric: string;
    readonly uncertainty: string;
    readonly guide: string;
    readonly fontFamily: string;
}

export const REFERENCE_LIGHT_PALETTE: ReferenceChartPalette = Object.freeze({
    background: '#ffffff',
    ink: '#1f2328',
    muted: '#5f6368',
    grid: '#d7e0e7',
    axis: '#5f6368',
    reference: '#006c88',
    calculation: '#af4c10',
    metric: '#154e67',
    uncertainty: '#006c88',
    guide: '#5f6368',
    fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif'
});

export const REFERENCE_DARK_PALETTE: ReferenceChartPalette = Object.freeze({
    background: '#121820',
    ink: '#ebf1f6',
    muted: '#b5c4d2',
    grid: '#405366',
    axis: '#b5c4d2',
    reference: '#57d8e8',
    calculation: '#ffad70',
    metric: '#8fd3e8',
    uncertainty: '#57d8e8',
    guide: '#b5c4d2',
    fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif'
});

export function referencePalette(theme: ReferenceTheme): ReferenceChartPalette {
    return theme === 'dark' ? REFERENCE_DARK_PALETTE : REFERENCE_LIGHT_PALETTE;
}

export function resolveReferenceTheme(theme: 'light' | 'dark' | 'auto' | undefined): ReferenceTheme {
    if (theme === 'light' || theme === 'dark') {
        return theme;
    }
    if (typeof document !== 'undefined') {
        const body = document.body;
        const root = document.documentElement;
        const hasDark = (element: Element | null | undefined): boolean =>
            !!element && (element.classList.contains('theia-dark') || element.classList.contains('vs-dark'));
        if (hasDark(body) || hasDark(root)) {
            return 'dark';
        }
    }
    return 'light';
}

// ---------------------------------------------------------------------------
// Labels, numbers and scientific wording
// ---------------------------------------------------------------------------

export function isFiniteReferenceNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

export function metricLabel(applied: Applied, metric: Metric): string {
    switch (metric) {
        case 'delta':
            return 'Signed residual';
        case 'relative':
            return 'Relative difference';
        case 'ratio':
            return applied.reference.source.evidence === 'experiment' ? 'C/E' : 'Calculation / reference';
    }
}

export function metricHeading(applied: Applied, metric: Metric): string {
    const label = metricLabel(applied, metric);
    const unit = applied.reference.meaning.unit.trim();
    if (metric === 'delta' && unit.length > 0) {
        return `${label} (${unit})`;
    }
    return label;
}

export function metricDefinition(applied: Applied, metric: Metric): string {
    const unit = applied.reference.meaning.unit.trim();
    switch (metric) {
        case 'delta':
            return `Signed residual = calculation - reference${unit ? ` (${unit})` : ''}; y units.`;
        case 'relative':
            return 'Relative difference = (calculation - reference) / |reference|; dimensionless fraction.';
        case 'ratio': {
            const label = metricLabel(applied, metric);
            return `${label} = calculation / reference; dimensionless fraction.`;
        }
    }
}

export function evidenceLabel(evidence: Evidence | 'simulation' | string): string {
    switch (evidence) {
        case 'experiment':
            return 'Experiment';
        case 'analytical':
            return 'Analytical';
        case 'regression':
            return 'Regression';
        case 'published-calculation':
            return 'Published calculation';
        case 'synthetic':
            return 'Synthetic';
        case 'simulation':
            return 'Simulation';
        default:
            return String(evidence);
    }
}

export function samplingLabel(sampling: Sampling | string): string {
    switch (sampling) {
        case 'point':
            return 'Point';
        case 'cell-average':
            return 'Cell average';
        case 'bin-integral':
            return 'Bin integral';
        case 'bin-density':
            return 'Bin density';
        default:
            return String(sampling);
    }
}

export function sourceKindLabel(kind: Source['kind']): string {
    switch (kind) {
        case 'csv':
            return 'CSV';
        case 'pin':
            return 'Pin';
        case 'output':
            return 'Notebook output';
        default:
            return String(kind);
    }
}

export function maskReasonLabel(reason: MaskReason): string {
    return reason === 'zero-reference' ? 'zero reference' : 'nonfinite result';
}

export function spectralDeclarationLabel(value: SpectralDeclaration | string | undefined): string {
    if (value === 'spectral' || value === 'non-spectral') {
        return SPECTRAL_DECLARATION_LABELS[value];
    }
    return 'Not declared';
}

export function uncertaintyTypeLabel(value: UncertaintyType | string | undefined): string {
    if (value === 'absolute-standard') {
        return UNCERTAINTY_TYPE_LABELS[value];
    }
    return 'Not supplied';
}

/** Shortest round-trip decimal text for a finite binary64 value. */
export function formatReferenceNumber(value: number): string {
    if (!isFiniteReferenceNumber(value)) {
        return 'nonfinite';
    }
    if (Object.is(value, -0)) {
        return '0';
    }
    return String(value);
}

function normalizeExponentialText(text: string): string {
    const [rawMantissa, rawExponent] = text.split(/[eE]/);
    const mantissa = rawMantissa.includes('.') ? rawMantissa.replace(/0+$/, '').replace(/\.$/, '') : rawMantissa;
    const exponent = (rawExponent ?? '0').replace('+', '').replace(/^(-?)0+(?=\d)/, '$1');
    return `${mantissa}e${exponent}`;
}

function formatTickWithPrecision(value: number, precision: number): string {
    if (!isFiniteReferenceNumber(value)) {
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

/** Format tick residuals with enough significant digits to keep adjacent labels distinct. */
export function formatReferenceTickLabels(values: readonly number[], compact = false): string[] {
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

/** Short readable tick label; full precision stays in the table and exports. */
export function formatReferenceTick(value: number, compact = false): string {
    return formatTickWithPrecision(value, compact ? 4 : 6);
}

/** Format a nice axis offset with an explicit sign, e.g. `+1e4` or `-1e4`. */
export function formatReferenceOffset(offset: number): string {
    if (!isFiniteReferenceNumber(offset) || offset === 0) {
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

/** Choose a 1-significant-digit base near the midpoint when values share a dominant magnitude. */
export function chooseReferenceAxisOffset(min: number, max: number): number {
    if (!isFiniteReferenceNumber(min) || !isFiniteReferenceNumber(max) || !(max > min)) {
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
    if (!isFiniteReferenceNumber(midpoint) || midpoint === 0) {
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
    if (!isFiniteReferenceNumber(offset)) {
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

function coordinateValue(applied: Applied, rowIndex: number): string {
    const grid = applied.reference.grid;
    if (grid.kind === 'points') {
        const x = grid.x[rowIndex];
        return isFiniteReferenceNumber(x) ? formatReferenceNumber(x) : '';
    }
    const low = grid.low[rowIndex];
    const high = grid.high[rowIndex];
    if (!isFiniteReferenceNumber(low) || !isFiniteReferenceNumber(high)) {
        return '';
    }
    return `${formatReferenceNumber(low)}\u2013${formatReferenceNumber(high)}`;
}

export function formatCoordinateValue(applied: Applied, rowIndex: number): string {
    return coordinateValue(applied, rowIndex);
}

export function formatCoordinateLabel(applied: Applied): string {
    const meaning = applied.reference.meaning;
    const coordinate = meaning.coordinate.trim() || 'Coordinate';
    const unit = meaning.coordinateUnit.trim();
    return unit.length > 0 ? `${coordinate} (${unit})` : coordinate;
}

export function formatCoordinateWithUnit(applied: Applied, rowIndex: number): string {
    const value = coordinateValue(applied, rowIndex);
    const unit = applied.reference.meaning.coordinateUnit.trim();
    return unit.length > 0 && value.length > 0 ? `${value} ${unit}` : value;
}

export function rowCoordinateText(applied: Applied, rowIndex: number): string {
    const meaning = applied.reference.meaning;
    const coordinate = meaning.coordinate.trim();
    const value = formatCoordinateWithUnit(applied, rowIndex);
    return coordinate.length > 0 ? `${coordinate} ${value}` : value;
}

function gridKindLabel(applied: Applied): string {
    return applied.reference.grid.kind === 'bins' ? 'contiguous bins' : 'points';
}

function sourceRun(source: Source): string | undefined {
    if (source.kind === 'pin' || source.kind === 'output') {
        return source.run;
    }
    return undefined;
}

function sourceDigest(source: Source): string | undefined {
    return source.kind === 'csv' ? source.digest : undefined;
}

// ---------------------------------------------------------------------------
// Masks, row readout and keyboard navigation
// ---------------------------------------------------------------------------

export interface ReferenceMetricMaskCount {
    readonly metric: Metric;
    readonly label: string;
    readonly shown: number;
    readonly masked: number;
    readonly byReason: Readonly<Record<MaskReason, number>>;
}

export interface ReferenceMaskSummary {
    readonly totalRows: number;
    readonly metrics: Readonly<Record<Metric, ReferenceMetricMaskCount>>;
}

function metricCount(applied: Applied, metric: Metric): ReferenceMetricMaskCount {
    let shown = 0;
    let masked = 0;
    const byReason: Record<MaskReason, number> = { 'zero-reference': 0, 'nonfinite-result': 0 };
    for (const row of applied.rows) {
        const entry = row[metric];
        if (entry && entry.value !== null && isFiniteReferenceNumber(entry.value) && entry.reason === undefined) {
            shown += 1;
        } else {
            masked += 1;
            const reason: MaskReason = entry && entry.reason ? entry.reason : 'nonfinite-result';
            byReason[reason] += 1;
        }
    }
    return { metric, label: metricLabel(applied, metric), shown, masked, byReason };
}

export function summarizeReferenceMasks(applied: Applied): ReferenceMaskSummary {
    const metrics: Record<Metric, ReferenceMetricMaskCount> = {
        delta: metricCount(applied, 'delta'),
        relative: metricCount(applied, 'relative'),
        ratio: metricCount(applied, 'ratio')
    };
    return { totalRows: applied.rows.length, metrics };
}

export function formatMaskSummary(applied: Applied): string {
    const summary = summarizeReferenceMasks(applied);
    return METRIC_ORDER.map((metric) => {
        const item = summary.metrics[metric];
        const reasons: string[] = [];
        if (item.byReason['zero-reference'] > 0) {
            reasons.push(`${item.byReason['zero-reference']} zero reference`);
        }
        if (item.byReason['nonfinite-result'] > 0) {
            reasons.push(`${item.byReason['nonfinite-result']} nonfinite result`);
        }
        return `${item.label} ${item.shown} shown, ${item.masked} masked${reasons.length > 0 ? ` (${reasons.join('; ')})` : ''}`;
    }).join('; ');
}

export function fullyMaskedMetricExplanation(applied: Applied, metric: Metric): string | undefined {
    const item = metricCount(applied, metric);
    if (item.masked === 0 || item.masked !== applied.rows.length || item.shown > 0) {
        return undefined;
    }
    const label = item.label;
    const total = applied.rows.length;
    const zero = item.byReason['zero-reference'];
    const nonfinite = item.byReason['nonfinite-result'];
    if (nonfinite === 0) {
        return `All ${total} rows are masked for ${label} because the reference value is zero (zero reference); no value is plotted or assumed to be zero.`;
    }
    if (zero === 0) {
        return `All ${total} rows are masked for ${label} because the derived result is not finite (nonfinite result); no value is plotted or assumed to be zero.`;
    }
    return `All ${total} rows are masked for ${label}: ${zero} zero reference and ${nonfinite} nonfinite result rows; no value is plotted or assumed to be zero.`;
}

export function maskedRowReason(entry: Row[Metric] | undefined): MaskReason | undefined {
    if (!entry || entry.value !== null) {
        return undefined;
    }
    return entry.reason ?? 'nonfinite-result';
}

export interface ReferenceRowDescription {
    readonly rowIndex: number;
    readonly rowNumber: number;
    readonly rowCount: number;
    readonly coordinateKind: 'points' | 'bins';
    readonly coordinateText: string;
    readonly referenceValue: number;
    readonly referenceU?: number;
    readonly calculationValue: number;
    readonly calculationU?: number;
    readonly metric: Metric;
    readonly metricLabel: string;
    readonly metricHeading: string;
    readonly metricValue?: number;
    readonly maskReason?: MaskReason;
    readonly text: string;
}

export function describeReferenceRow(applied: Applied, metric: Metric, rowIndex: number): ReferenceRowDescription {
    const rowCount = applied.rows.length;
    const index = Math.min(Math.max(0, rowIndex), Math.max(0, rowCount - 1));
    const meaning = applied.reference.meaning;
    const unit = meaning.unit.trim();
    const unitSuffix = unit.length > 0 ? ` ${unit}` : '';
    const referenceValue = applied.reference.values[index];
    const calculationValue = applied.calculation.values[index];
    const referenceU = applied.reference.absoluteStandardUncertainty?.[index];
    const calculationU = applied.calculation.absoluteStandardUncertainty?.[index];
    const row = applied.rows[index];
    const entry = row ? row[metric] : undefined;
    const maskReason = maskedRowReason(entry);
    const metricValue =
        entry && entry.value !== null && isFiniteReferenceNumber(entry.value) && entry.reason === undefined ? entry.value : undefined;
    const label = metricLabel(applied, metric);
    const heading = metricHeading(applied, metric);
    const coordinateText = rowCoordinateText(applied, index);
    const parts: string[] = [`Row ${index + 1} of ${rowCount}`];
    if (coordinateText) {
        parts.push(coordinateText);
    }
    const safeReference = isFiniteReferenceNumber(referenceValue) ? formatReferenceNumber(referenceValue) : 'unavailable';
    const safeCalculation = isFiniteReferenceNumber(calculationValue) ? formatReferenceNumber(calculationValue) : 'unavailable';
    parts.push(
        `Reference ${safeReference}${unitSuffix}${
            isFiniteReferenceNumber(referenceU) ? ` (supplied u ${formatReferenceNumber(referenceU)}${unitSuffix})` : ' (no supplied u)'
        }`
    );
    parts.push(
        `Calculation ${safeCalculation}${unitSuffix}${
            isFiniteReferenceNumber(calculationU) ? ` (supplied u ${formatReferenceNumber(calculationU)}${unitSuffix})` : ' (no supplied u)'
        }`
    );
    if (maskReason) {
        parts.push(`${label}: masked (${maskReasonLabel(maskReason)})`);
    } else if (metricValue !== undefined) {
        const valueUnit = metric === 'delta' ? unitSuffix : '';
        parts.push(`${label}: ${formatReferenceNumber(metricValue)}${valueUnit}`);
    } else {
        parts.push(`${label}: unavailable`);
    }
    return {
        rowIndex: index,
        rowNumber: index + 1,
        rowCount,
        coordinateKind: applied.reference.grid.kind,
        coordinateText,
        referenceValue,
        ...(isFiniteReferenceNumber(referenceU) ? { referenceU } : {}),
        calculationValue,
        ...(isFiniteReferenceNumber(calculationU) ? { calculationU } : {}),
        metric,
        metricLabel: label,
        metricHeading: heading,
        ...(metricValue !== undefined ? { metricValue } : {}),
        ...(maskReason ? { maskReason } : {}),
        text: parts.join(' \u00b7 ')
    };
}

export function nextReferenceRowIndex(current: number, key: string, rowCount: number): number | undefined {
    if (rowCount <= 0) {
        return undefined;
    }
    const clamped = Math.min(Math.max(0, Number.isFinite(current) ? Math.floor(current) : 0), rowCount - 1);
    switch (key) {
        case 'ArrowRight':
        case 'ArrowDown':
            return Math.min(rowCount - 1, clamped + 1);
        case 'ArrowLeft':
        case 'ArrowUp':
            return Math.max(0, clamped - 1);
        case 'Home':
            return 0;
        case 'End':
            return rowCount - 1;
        default:
            return undefined;
    }
}

// ---------------------------------------------------------------------------
// CSV export
// ---------------------------------------------------------------------------

const CSV_HEADERS = [
    'row',
    'grid_kind',
    'x',
    'low',
    'high',
    'reference_value',
    'reference_u',
    'calculation_value',
    'calculation_u',
    'signed_residual',
    'relative_difference',
    'ratio',
    'signed_residual_mask_reason',
    'relative_difference_mask_reason',
    'ratio_mask_reason',
    'reference_label',
    'reference_id',
    'reference_kind',
    'reference_digest',
    'reference_evidence',
    'reference_citation',
    'reference_note',
    'calculation_label',
    'calculation_id',
    'calculation_kind',
    'calculation_digest',
    'calculation_run',
    'calculation_evidence',
    'calculation_citation',
    'calculation_note',
    'quantity',
    'unit',
    'coordinate',
    'coordinate_unit',
    'sampling',
    'normalization',
    'region',
    'state',
    'particle',
    'score',
    'reference_data_type',
    'calculation_data_type',
    'reference_uncertainty_type',
    'calculation_uncertainty_type',
    'reference_transformations',
    'calculation_transformations',
    'mapping_summary',
    'ratio_label',
    'metric_definitions',
    'uncertainty_note'
] as const;

type CsvCell =
    { readonly kind: 'blank' } | { readonly kind: 'number'; readonly value: number } | { readonly kind: 'text'; readonly value: string };

/** Redact local path-like tokens before presentation or export; scientific text is otherwise preserved. */
export function sanitizeReferenceDisplayText(text: string): string {
    if (!text) {
        return text;
    }
    let result = text.replace(/file:\/\/[^\s]+/gi, '[local path omitted]');
    result = result.replace(/\b[A-Za-z]:\\[^\s]+/g, '[local path omitted]');
    result = result.replace(/(^|[\s(])(?:\.\.\/)+[^\s]*/g, (_match, prefix: string) => `${prefix}[local path omitted]`);
    result = result.replace(/(^|[\s("'=,;])\/(?:[^\s/]+\/)+[^\s]*/g, (_match, prefix: string) => `${prefix}[local path omitted]`);
    return result;
}

function textCell(value: string | undefined | null): CsvCell {
    return { kind: 'text', value: typeof value === 'string' ? sanitizeReferenceDisplayText(value) : '' };
}

function numberCell(value: number | undefined | null): CsvCell {
    if (!isFiniteReferenceNumber(value)) {
        return { kind: 'blank' };
    }
    return { kind: 'number', value };
}

/**
 * Inspect leading whitespace and controls before spreadsheet export. Formula-like
 * text receives the standard apostrophe prefix; ordinary prose is unchanged.
 */
export function neutralizeReferenceCsvText(text: string): string {
    if (!text) {
        return text;
    }
    const first = text.charAt(0);
    const code = first.charCodeAt(0);
    const leadingControl =
        first === '\t' || first === '\r' || first === '\n' || first === '\f' || first === '\v' || code < 0x20 || code === 0x7f;
    const leadingPattern = /^[\s\u0000-\u001f\u007f-\u009f]*/;
    const match = leadingPattern.exec(text);
    const rest = match ? text.slice(match[0].length) : text;
    const firstRest = rest.charAt(0);
    const formula = firstRest === '=' || firstRest === '+' || firstRest === '-' || firstRest === '@';
    return leadingControl || formula ? `'${text}` : text;
}

function serializeCsvCell(cell: CsvCell): string {
    if (cell.kind === 'blank') {
        return '';
    }
    if (cell.kind === 'number') {
        return formatReferenceNumber(cell.value);
    }
    const text = neutralizeReferenceCsvText(cell.value);
    if (/[",\r\n]/.test(text)) {
        return `"${text.replace(/"/g, '""')}"`;
    }
    return text;
}

function serializeCsvRow(cells: readonly CsvCell[]): string {
    return cells.map(serializeCsvCell).join(',');
}

function csvMetadata(rowIndex: number, applied: Applied): Record<(typeof CSV_HEADERS)[number], CsvCell> {
    const reference = applied.reference;
    const calculation = applied.calculation;
    const refGrid = reference.grid;
    const unit = reference.meaning.unit;
    const ratioLabel = metricLabel(applied, 'ratio');
    const definitions = [
        `Signed residual = calculation - reference${unit ? ` (${unit})` : ''}`,
        'Relative difference = (calculation - reference) / |reference| (dimensionless fraction)',
        `${ratioLabel} = calculation / reference (dimensionless fraction)`
    ].join('; ');
    const uncertaintyNote = [
        'Supplied uncertainties are absolute standard uncertainty y +/- u values as provided.',
        'Uncertainty bars are drawn on the reference source overlay only; no propagation, fitting or significance is implied.'
    ].join(' ');
    let x: CsvCell = { kind: 'blank' };
    let low: CsvCell = { kind: 'blank' };
    let high: CsvCell = { kind: 'blank' };
    if (refGrid.kind === 'points') {
        x = numberCell(refGrid.x[rowIndex]);
    } else {
        low = numberCell(refGrid.low[rowIndex]);
        high = numberCell(refGrid.high[rowIndex]);
    }
    return {
        row: { kind: 'number', value: rowIndex + 1 },
        grid_kind: textCell(refGrid.kind),
        x,
        low,
        high,
        reference_value: numberCell(reference.values[rowIndex]),
        reference_u: numberCell(reference.absoluteStandardUncertainty?.[rowIndex]),
        calculation_value: numberCell(calculation.values[rowIndex]),
        calculation_u: numberCell(calculation.absoluteStandardUncertainty?.[rowIndex]),
        signed_residual: { kind: 'blank' },
        relative_difference: { kind: 'blank' },
        ratio: { kind: 'blank' },
        signed_residual_mask_reason: { kind: 'blank' },
        relative_difference_mask_reason: { kind: 'blank' },
        ratio_mask_reason: { kind: 'blank' },
        reference_label: textCell(reference.source.label),
        reference_id: textCell(reference.source.id),
        reference_kind: textCell(reference.source.kind),
        reference_digest: textCell(sourceDigest(reference.source) ?? ''),
        reference_evidence: textCell(reference.source.evidence),
        reference_citation: textCell(reference.source.citation ?? ''),
        reference_note: textCell(reference.source.note ?? ''),
        calculation_label: textCell(calculation.source.label),
        calculation_id: textCell(calculation.source.id),
        calculation_kind: textCell(calculation.source.kind),
        calculation_digest: textCell(sourceDigest(calculation.source) ?? ''),
        calculation_run: textCell(sourceRun(calculation.source) ?? ''),
        calculation_evidence: textCell(calculation.source.evidence),
        calculation_citation: textCell(calculation.source.citation ?? ''),
        calculation_note: textCell(calculation.source.note ?? ''),
        quantity: textCell(reference.meaning.quantity),
        unit: textCell(unit),
        coordinate: textCell(reference.meaning.coordinate),
        coordinate_unit: textCell(reference.meaning.coordinateUnit),
        sampling: textCell(reference.meaning.sampling),
        normalization: textCell(reference.meaning.normalization),
        region: textCell(reference.meaning.region),
        state: textCell(reference.meaning.state),
        particle: textCell(reference.meaning.particle ?? ''),
        score: textCell(reference.meaning.score ?? ''),
        reference_data_type: textCell(reference.meaning.spectral),
        calculation_data_type: textCell(calculation.meaning.spectral),
        reference_uncertainty_type: textCell(reference.meaning.uncertaintyMeaning ?? ''),
        calculation_uncertainty_type: textCell(calculation.meaning.uncertaintyMeaning ?? ''),
        reference_transformations: textCell(applied.transformations.reference || 'None'),
        calculation_transformations: textCell(applied.transformations.calculation || 'None'),
        mapping_summary: textCell(applied.mappingSummary.join(' | ')),
        ratio_label: textCell(ratioLabel),
        metric_definitions: textCell(definitions),
        uncertainty_note: textCell(uncertaintyNote)
    };
}

function metricCsvCells(row: Row | undefined, metric: Metric, cells: Record<string, CsvCell>): void {
    const entry = row ? row[metric] : undefined;
    const valueColumn = metric === 'delta' ? 'signed_residual' : metric === 'relative' ? 'relative_difference' : 'ratio';
    const reasonColumn = `${valueColumn}_mask_reason`;
    if (entry && entry.value !== null && isFiniteReferenceNumber(entry.value) && entry.reason === undefined) {
        cells[valueColumn] = { kind: 'number', value: entry.value };
        cells[reasonColumn] = { kind: 'blank' };
    } else {
        cells[valueColumn] = { kind: 'blank' };
        const reason: MaskReason = entry && entry.reason ? entry.reason : 'nonfinite-result';
        cells[reasonColumn] = textCell(reason);
    }
}

/** Build the complete aligned CSV from the frozen applied snapshot. */
export function buildReferenceCsv(applied: Applied): string {
    const header = CSV_HEADERS.map((heading) => serializeCsvCell(textCell(heading))).join(',');
    const lines: string[] = [header];
    for (let rowIndex = 0; rowIndex < applied.rows.length; rowIndex += 1) {
        const metadata = csvMetadata(rowIndex, applied) as Record<string, CsvCell>;
        const row = applied.rows[rowIndex];
        metricCsvCells(row, 'delta', metadata);
        metricCsvCells(row, 'relative', metadata);
        metricCsvCells(row, 'ratio', metadata);
        const ordered = CSV_HEADERS.map((heading) => metadata[heading]);
        lines.push(serializeCsvRow(ordered));
    }
    return `${lines.join('\r\n')}\r\n`;
}

export function sanitizeReferenceFilenamePart(text: string, fallback = 'reference'): string {
    let normalized = typeof text === 'string' ? text : '';
    try {
        normalized = normalized.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
    } catch {
        // Keep original text when normalization is unavailable.
    }
    const slug = normalized
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48)
        .replace(/-+$/g, '');
    return slug.length > 0 ? slug : fallback;
}

function stableReferenceHashHex(input: string): string {
    let hash = 0x811c9dc5;
    for (let index = 0; index < input.length; index += 1) {
        hash ^= input.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16).padStart(8, '0');
}

/** Short deterministic discriminator for labels whose sanitized slugs can collide. */
export function referenceFilenameDiscriminator(applied: Applied): string {
    const reference = applied.reference.source;
    const calculation = applied.calculation.source;
    const identity = [
        `revision:${applied.revision}`,
        `reference:${reference.kind}:${reference.id}:${reference.label}:${sourceDigest(reference) ?? ''}`,
        `calculation:${calculation.kind}:${calculation.id}:${calculation.label}:${sourceDigest(calculation) ?? ''}:${sourceRun(calculation) ?? ''}`,
        `fingerprint:${applied.draftFingerprint}`
    ].join('|');
    return stableReferenceHashHex(identity);
}

export function referenceCsvFilename(applied: Applied): string {
    const reference = sanitizeReferenceFilenamePart(applied.reference.source.label, 'reference');
    const calculation = sanitizeReferenceFilenamePart(applied.calculation.source.label, 'calculation');
    const discriminator = referenceFilenameDiscriminator(applied);
    return `reference-${reference}-vs-${calculation}-${discriminator}.csv`;
}

export function referencePngFilename(applied: Applied, metric: Metric): string {
    const reference = sanitizeReferenceFilenamePart(applied.reference.source.label, 'reference');
    const calculation = sanitizeReferenceFilenamePart(applied.calculation.source.label, 'calculation');
    const discriminator = referenceFilenameDiscriminator(applied);
    return `reference-${reference}-vs-${calculation}-${metric}-${discriminator}.png`;
}

export function referenceExportButtonLabels(pendingChanges: boolean | undefined): { readonly png: string; readonly csv: string } {
    if (pendingChanges === true) {
        return { png: 'Export displayed result (PNG)', csv: 'Export displayed result (CSV)' };
    }
    return { png: 'Export PNG', csv: 'Export aligned CSV' };
}

// ---------------------------------------------------------------------------
// Deterministic text layout
// ---------------------------------------------------------------------------

export type ReferenceTextMeasure = (text: string, fontSize: number, fontWeight?: number) => number;

export function estimateReferenceTextWidth(text: string, fontSize: number, fontWeight = 400): number {
    const factor = fontWeight >= 600 ? 0.8 : 0.72;
    return text.length * fontSize * factor + 2;
}

export function wrapReferenceText(
    text: string,
    maxWidth: number,
    fontSize: number,
    fontWeight = 400,
    measure: ReferenceTextMeasure = estimateReferenceTextWidth
): string[] {
    const content = typeof text === 'string' ? text : '';
    if (!content) {
        return [];
    }
    const safeWidth = Math.max(fontSize, Number.isFinite(maxWidth) ? maxWidth : fontSize);
    const lines: string[] = [];
    const paragraphs = content.split(/\r\n|\r|\n/);
    for (const paragraph of paragraphs) {
        const words = paragraph
            .trim()
            .split(/\s+/)
            .filter((word) => word.length > 0);
        if (words.length === 0) {
            continue;
        }
        let current = '';
        const flush = (): void => {
            if (current) {
                lines.push(current);
                current = '';
            }
        };
        for (const word of words) {
            const candidate = current ? `${current} ${word}` : word;
            if (measure(candidate, fontSize, fontWeight) <= safeWidth || current.length === 0) {
                if (measure(word, fontSize, fontWeight) <= safeWidth) {
                    current = candidate;
                    continue;
                }
            }
            if (current) {
                flush();
            }
            if (measure(word, fontSize, fontWeight) <= safeWidth) {
                current = word;
                continue;
            }
            // Long unbroken token: split deterministically into fit-width chunks.
            let chunk = '';
            for (const character of word) {
                const candidateChunk = chunk + character;
                if (chunk.length > 0 && measure(candidateChunk, fontSize, fontWeight) > safeWidth) {
                    lines.push(chunk);
                    chunk = character;
                } else {
                    chunk = candidateChunk;
                }
            }
            current = chunk;
        }
        flush();
    }
    return lines;
}

// ---------------------------------------------------------------------------
// Chart scene geometry shared by interactive SVG and export SVG
// ---------------------------------------------------------------------------

export type ReferenceStrokeRole = 'grid' | 'axis' | 'reference' | 'calculation' | 'metric' | 'uncertainty' | 'guide';
export type ReferenceFillRole = 'reference' | 'calculation' | 'metric';
export type ReferenceTextRole = 'title' | 'tick' | 'axis-title' | 'muted' | 'ink';
export type ReferenceSeriesRole = 'reference' | 'calculation' | 'metric';

export interface ReferenceSceneLinePrimitive {
    readonly kind: 'line';
    readonly panel: 'overlay' | 'metric';
    readonly role: ReferenceStrokeRole;
    readonly className: string;
    readonly x1: number;
    readonly y1: number;
    readonly x2: number;
    readonly y2: number;
    readonly dash?: string;
    readonly strokeWidth?: number;
    readonly guide?: 'zero' | 'unity';
    readonly series?: ReferenceSeriesRole;
}

export interface ReferenceScenePathPrimitive {
    readonly kind: 'path';
    readonly panel: 'overlay' | 'metric';
    readonly role: ReferenceStrokeRole;
    readonly className: string;
    readonly d: string;
    readonly dash?: string;
    readonly strokeWidth?: number;
    readonly series: ReferenceSeriesRole;
}

export interface ReferenceSceneMarkerPrimitive {
    readonly kind: 'marker';
    readonly panel: 'overlay' | 'metric';
    readonly shape: 'circle' | 'square' | 'diamond';
    readonly role: ReferenceFillRole;
    readonly className: string;
    readonly cx: number;
    readonly cy: number;
    readonly size: number;
    readonly rowIndex: number;
}

export interface ReferenceSceneTextPrimitive {
    readonly kind: 'text';
    readonly panel: 'overlay' | 'metric';
    readonly role: ReferenceTextRole;
    readonly className: string;
    readonly x: number;
    readonly y: number;
    readonly text: string;
    readonly fontSize: number;
    readonly fontWeight: number;
    readonly anchor: 'start' | 'middle' | 'end';
}

export type ReferenceScenePrimitive =
    ReferenceSceneLinePrimitive | ReferenceScenePathPrimitive | ReferenceSceneMarkerPrimitive | ReferenceSceneTextPrimitive;

export interface ReferencePanelGeometry {
    readonly top: number;
    readonly bottom: number;
    readonly left: number;
    readonly right: number;
    readonly yMin: number;
    readonly yMax: number;
    readonly residualMin: number;
    readonly residualMax: number;
    readonly offset: number;
    readonly offsetLabel?: string;
    readonly titleLines: readonly string[];
}

export interface ReferenceRowGeometry {
    readonly index: number;
    readonly isBin: boolean;
    readonly xLow: number;
    readonly xHigh: number;
    readonly xCenter: number;
    readonly xValid: boolean;
    readonly referenceY?: number;
    readonly calculationY?: number;
    readonly metricY?: number;
    readonly maskedMetric: boolean;
}

export interface ReferenceChartScene {
    readonly width: number;
    readonly height: number;
    readonly compact: boolean;
    readonly padding: number;
    readonly plotLeft: number;
    readonly plotRight: number;
    readonly overlay: ReferencePanelGeometry;
    readonly metric: ReferencePanelGeometry;
    readonly rows: readonly ReferenceRowGeometry[];
    readonly xOffset: number;
    readonly xOffsetLabel?: string;
    readonly notes: readonly string[];
    readonly guide?: { readonly kind: 'zero' | 'unity'; readonly value: number; readonly y: number };
    readonly primitives: readonly ReferenceScenePrimitive[];
    readonly ariaLabel: string;
}

export interface ReferenceChartSceneOptions {
    readonly width: number;
    readonly padding?: number;
    readonly compact?: boolean;
    readonly overlayHeight?: number;
    readonly metricHeight?: number;
    readonly measureText?: ReferenceTextMeasure;
}

function clamp(value: number, min: number, max: number): number {
    return Math.min(Math.max(value, min), Math.max(min, max));
}

function formatSvgCoord(value: number): string | undefined {
    if (!Number.isFinite(value)) {
        return undefined;
    }
    const rounded = Number(value.toFixed(2));
    if (!Number.isFinite(rounded)) {
        return undefined;
    }
    return String(Object.is(rounded, -0) ? 0 : rounded);
}

interface ReferenceDomain {
    readonly min: number;
    readonly max: number;
    readonly valid: boolean;
}

function paddedDomain(values: readonly number[]): ReferenceDomain {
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

interface ReferenceAxisScale {
    readonly offset: number;
    readonly offsetLabel?: string;
    readonly min: number;
    readonly max: number;
    readonly residualMin: number;
    readonly residualMax: number;
    readonly span: number;
    readonly valid: boolean;
}

interface ReferenceAxisTick {
    readonly value: number;
    readonly residual: number;
    readonly label: string;
}

function buildReferenceAxisScale(domain: ReferenceDomain, preferredOffset?: number): ReferenceAxisScale {
    if (!domain.valid || !Number.isFinite(domain.min) || !Number.isFinite(domain.max) || !(domain.max > domain.min)) {
        return { offset: 0, min: 0, max: 1, residualMin: 0, residualMax: 1, span: 1, valid: false };
    }
    const chosenOffset =
        preferredOffset !== undefined && preferredOffset !== 0 && isFiniteReferenceNumber(preferredOffset)
            ? preferredOffset
            : chooseReferenceAxisOffset(domain.min, domain.max);
    let offset = chosenOffset;
    let residualMin = domain.min - offset;
    let residualMax = domain.max - offset;
    let span = residualMax - residualMin;
    if (
        !Number.isFinite(residualMin) ||
        !Number.isFinite(residualMax) ||
        !(residualMax > residualMin) ||
        !(span > 0) ||
        !Number.isFinite(span)
    ) {
        offset = 0;
        residualMin = domain.min;
        residualMax = domain.max;
        span = residualMax - residualMin;
    }
    if (!Number.isFinite(span) || !(span > 0)) {
        return { offset: 0, min: 0, max: 1, residualMin: 0, residualMax: 1, span: 1, valid: false };
    }
    const offsetLabel = offset !== 0 ? formatReferenceOffset(offset) : undefined;
    return {
        offset,
        ...(offsetLabel ? { offsetLabel } : {}),
        min: domain.min,
        max: domain.max,
        residualMin,
        residualMax,
        span,
        valid: true
    };
}

function axisOffsetSuffix(offsetLabel: string | undefined): string {
    return offsetLabel ? ` [offset ${offsetLabel}]` : '';
}

function buildReferenceAxisTicks(axis: ReferenceAxisScale, maxCount: number, compact: boolean): ReferenceAxisTick[] {
    if (!axis.valid) {
        return [];
    }
    const residualValues = niceTicks(axis.residualMin, axis.residualMax, maxCount).filter(
        (value, index, values) => Number.isFinite(value) && (index === 0 || value !== values[index - 1])
    );
    if (residualValues.length === 0) {
        return [];
    }
    const labels = formatReferenceTickLabels(residualValues, compact);
    return residualValues.map((residual, index) => ({
        value: axis.offset + residual,
        residual,
        label: labels[index]
    }));
}

function formatRatioMinSpanValue(minSpan: number): string {
    return isFiniteReferenceNumber(minSpan) ? String(Number(minSpan.toPrecision(6))) : '0.1';
}

export function ratioMinimumSpanNote(minSpan: number): string {
    return `Ratio axis uses a minimum span of ${formatRatioMinSpanValue(minSpan)} to avoid magnifying floating-point precision differences.`;
}

function xTickCandidates(applied: Applied, rowCount: number, isBins: boolean): number[] {
    if (isBins) {
        const grid = applied.reference.grid;
        if (grid.kind !== 'bins') {
            return [];
        }
        const values: number[] = [];
        for (let index = 0; index < rowCount; index += 1) {
            const low = grid.low[index];
            const high = grid.high[index];
            if (isFiniteReferenceNumber(low)) {
                values.push(low);
            }
            if (isFiniteReferenceNumber(high)) {
                values.push(high);
            }
        }
        values.sort((left, right) => left - right);
        const unique: number[] = [];
        for (const value of values) {
            if (unique.length === 0 || unique[unique.length - 1] !== value) {
                unique.push(value);
            }
        }
        return unique;
    }
    const grid = applied.reference.grid;
    if (grid.kind !== 'points') {
        return [];
    }
    const values: number[] = [];
    for (let index = 0; index < rowCount; index += 1) {
        const value = grid.x[index];
        if (isFiniteReferenceNumber(value) && (values.length === 0 || values[values.length - 1] !== value)) {
            values.push(value);
        }
    }
    return values;
}

function selectEvenly(values: readonly number[], maxCount: number): number[] {
    if (values.length <= maxCount) {
        return values.slice();
    }
    if (maxCount <= 1) {
        return [values[0]];
    }
    const picked: number[] = [];
    for (let index = 0; index < maxCount; index += 1) {
        const sourceIndex = Math.round((index * (values.length - 1)) / (maxCount - 1));
        const value = values[sourceIndex];
        if (picked.length === 0 || picked[picked.length - 1] !== value) {
            picked.push(value);
        }
    }
    return picked;
}

interface PointValue {
    readonly x: number;
    readonly y: number;
    readonly rowIndex: number;
}

function pointPath(points: readonly PointValue[]): string | undefined {
    if (points.length < 2) {
        return undefined;
    }
    const commands: string[] = [];
    for (const point of points) {
        const x = formatSvgCoord(point.x);
        const y = formatSvgCoord(point.y);
        if (x === undefined || y === undefined) {
            return undefined;
        }
        commands.push(`${commands.length === 0 ? 'M' : 'L'} ${x} ${y}`);
    }
    return commands.length >= 2 ? commands.join(' ') : undefined;
}

function binStepPath(points: readonly { readonly xLow: number; readonly xHigh: number; readonly y: number }[]): string | undefined {
    if (points.length === 0) {
        return undefined;
    }
    const firstXLow = formatSvgCoord(points[0].xLow);
    const firstXHigh = formatSvgCoord(points[0].xHigh);
    const firstY = formatSvgCoord(points[0].y);
    if (firstXLow === undefined || firstXHigh === undefined || firstY === undefined) {
        return undefined;
    }
    let path = `M ${firstXLow} ${firstY} H ${firstXHigh}`;
    for (let index = 1; index < points.length; index += 1) {
        const y = formatSvgCoord(points[index].y);
        const xHigh = formatSvgCoord(points[index].xHigh);
        if (y === undefined || xHigh === undefined) {
            return undefined;
        }
        path += ` V ${y} H ${xHigh}`;
    }
    return path;
}

export function buildReferenceChartScene(applied: Applied, metric: Metric, options: ReferenceChartSceneOptions): ReferenceChartScene {
    const requestedWidth = Number.isFinite(options.width) && options.width > 0 ? options.width : 360;
    const width = clamp(Math.floor(requestedWidth), MIN_SCENE_WIDTH, MAX_SCENE_WIDTH);
    const compact = options.compact ?? width <= 320;
    const padding = clamp(options.padding ?? (compact ? 5 : 6), 0, Math.floor(width / 6));
    const measure = options.measureText ?? estimateReferenceTextWidth;
    const fontSizeTick = compact ? TICK_FONT_SIZE_COMPACT : TICK_FONT_SIZE_WIDE;
    const fontSizeTitle = compact ? TITLE_FONT_SIZE_COMPACT : TITLE_FONT_SIZE_WIDE;
    const fontSizeAxis = compact ? AXIS_FONT_SIZE_COMPACT : AXIS_FONT_SIZE_WIDE;
    const lineHeightTitle = Math.ceil(fontSizeTitle * 1.3);
    const lineHeightAxis = Math.ceil(fontSizeAxis * 1.3);
    const markerSize = compact ? MARKER_RADIUS_COMPACT : MARKER_RADIUS_WIDE;
    const capHalf = compact ? UNCERTAINTY_CAP_COMPACT : UNCERTAINTY_CAP_WIDE;
    const overlayHeight = Math.max(50, options.overlayHeight ?? (compact ? 112 : 138));
    const metricHeight = Math.max(44, options.metricHeight ?? (compact ? 84 : 104));
    const contentWidth = Math.max(20, width - padding * 2);

    const reference = applied.reference;
    const calculation = applied.calculation;
    const grid = reference.grid;
    const isBins = grid.kind === 'bins';
    const coordinateCount = isBins ? Math.min(grid.low.length, grid.high.length) : grid.x.length;
    const rowCount = Math.min(applied.rows.length, reference.values.length, calculation.values.length, coordinateCount);

    // X domain: true bin bounds stay exact; point data gets small edge padding
    // so markers do not sit on the SVG clipping edge.
    let xMin = 0;
    let xMax = 1;
    let xDomainValid = true;
    if (rowCount > 0) {
        if (isBins && grid.kind === 'bins') {
            xMin = grid.low[0];
            xMax = grid.high[rowCount - 1];
            if (!isFiniteReferenceNumber(xMin) || !isFiniteReferenceNumber(xMax) || !(xMax > xMin) || !Number.isFinite(xMax - xMin)) {
                xDomainValid = false;
                xMin = 0;
                xMax = 1;
            }
        } else if (grid.kind === 'points') {
            const xs: number[] = [];
            for (let index = 0; index < rowCount; index += 1) {
                const value = grid.x[index];
                if (isFiniteReferenceNumber(value)) {
                    xs.push(value);
                }
            }
            const domain = paddedDomain(xs);
            xDomainValid = domain.valid;
            xMin = domain.valid ? domain.min : 0;
            xMax = domain.valid ? domain.max : 1;
        }
    }
    if (!(xMax > xMin) || !Number.isFinite(xMax - xMin)) {
        xDomainValid = false;
        xMin = 0;
        xMax = 1;
    }

    // Y domains include source values, supplied reference uncertainty endpoints,
    // and the selected metric guide. The zero context on the source overlay is
    // retained unless a dominant shared base selects offset notation.
    const overlayDataSamples: number[] = [];
    let overlayEndpointsValid = true;
    for (let index = 0; index < rowCount; index += 1) {
        const refValue = reference.values[index];
        const calcValue = calculation.values[index];
        if (isFiniteReferenceNumber(refValue)) {
            overlayDataSamples.push(refValue);
            const u = reference.absoluteStandardUncertainty?.[index];
            if (isFiniteReferenceNumber(u)) {
                const magnitude = Math.abs(u);
                const lowerEndpoint = refValue - magnitude;
                const upperEndpoint = refValue + magnitude;
                if (Number.isFinite(lowerEndpoint) && Number.isFinite(upperEndpoint)) {
                    overlayDataSamples.push(lowerEndpoint);
                    overlayDataSamples.push(upperEndpoint);
                } else {
                    overlayEndpointsValid = false;
                }
            }
        }
        if (isFiniteReferenceNumber(calcValue)) {
            overlayDataSamples.push(calcValue);
        }
    }
    const overlayDataDomain = paddedDomain(overlayDataSamples);
    const overlayPreOffset = overlayEndpointsValid ? chooseReferenceAxisOffset(overlayDataDomain.min, overlayDataDomain.max) : 0;
    const overlaySamples = overlayPreOffset !== 0 ? overlayDataSamples : [0, ...overlayDataSamples];
    const overlayDomainResult = paddedDomain(overlaySamples);
    const overlayValid = overlayDomainResult.valid && overlayEndpointsValid;
    const overlayDomain: ReferenceDomain = overlayValid ? overlayDomainResult : { min: 0, max: 1, valid: false };

    const metricDataSamples: number[] = [];
    const guideKind: 'zero' | 'unity' | undefined = metric === 'delta' ? 'zero' : metric === 'ratio' ? 'unity' : undefined;
    const guideValue = guideKind === 'zero' ? 0 : guideKind === 'unity' ? 1 : undefined;
    for (let index = 0; index < rowCount; index += 1) {
        const entry = applied.rows[index]?.[metric];
        if (entry && entry.value !== null && isFiniteReferenceNumber(entry.value) && entry.reason === undefined) {
            metricDataSamples.push(entry.value);
        }
    }
    const hasUnmaskedMetric = metricDataSamples.length > 0;
    const guideAllowed = hasUnmaskedMetric && guideKind !== undefined && guideValue !== undefined;
    const metricDataDomain = paddedDomain(metricDataSamples);
    const metricDataOffset = chooseReferenceAxisOffset(metricDataDomain.min, metricDataDomain.max);
    const includeGuideInDomain = guideAllowed && guideValue !== undefined && (metric === 'ratio' || metricDataOffset === 0);
    const metricSamples = includeGuideInDomain && guideValue !== undefined ? [...metricDataSamples, guideValue] : metricDataSamples;
    let metricDomainResult = paddedDomain(metricSamples);
    const metricPreOffset = chooseReferenceAxisOffset(metricDomainResult.min, metricDomainResult.max);
    let ratioMinSpanNoteText: string | undefined;
    if (metric === 'ratio' && hasUnmaskedMetric && metricDomainResult.valid) {
        const span = metricDomainResult.max - metricDomainResult.min;
        const maxAbs = Math.max(Math.abs(metricDomainResult.min), Math.abs(metricDomainResult.max), 1);
        const minSpan = Math.max(0.1, 0.02 * maxAbs);
        if (span < minSpan) {
            const midpoint = metricDomainResult.min + span / 2;
            const expandedMin = midpoint - minSpan / 2;
            const expandedMax = midpoint + minSpan / 2;
            if (
                Number.isFinite(expandedMin) &&
                Number.isFinite(expandedMax) &&
                expandedMax > expandedMin &&
                Number.isFinite(expandedMax - expandedMin)
            ) {
                metricDomainResult = { min: expandedMin, max: expandedMax, valid: true };
                ratioMinSpanNoteText = ratioMinimumSpanNote(minSpan);
            }
        }
    }
    const metricValid = metricDomainResult.valid;
    const metricDomain: ReferenceDomain = metricValid ? metricDomainResult : { min: 0, max: 1, valid: false };
    const overlayAxis = buildReferenceAxisScale(overlayDomain, overlayPreOffset);
    const metricAxis = buildReferenceAxisScale(metricDomain, metricPreOffset);
    const xAxis = buildReferenceAxisScale({ min: xMin, max: xMax, valid: xDomainValid });

    const yTickCount = compact ? 4 : 5;
    const overlayTicks = buildReferenceAxisTicks(overlayAxis, yTickCount, compact);
    const metricTicks = buildReferenceAxisTicks(metricAxis, yTickCount, compact);
    let maxYLabelWidth = 0;
    for (const tick of [...overlayTicks, ...metricTicks]) {
        maxYLabelWidth = Math.max(maxYLabelWidth, measure(tick.label, fontSizeTick, 400));
    }
    const plotLeft = Math.min(padding + maxYLabelWidth + 6, Math.max(padding + 10, width - padding - 46));
    const plotRight = Math.max(plotLeft + 20, width - padding);
    const plotWidth = plotRight - plotLeft;
    const xScale = (value: number): number | undefined => {
        if (!xAxis.valid || !isFiniteReferenceNumber(value)) {
            return undefined;
        }
        const residualValue = value - xAxis.offset;
        if (!Number.isFinite(residualValue)) {
            return undefined;
        }
        const offset = residualValue - xAxis.residualMin;
        if (!Number.isFinite(offset)) {
            return undefined;
        }
        const result = plotLeft + (offset / xAxis.span) * plotWidth;
        return Number.isFinite(result) ? result : undefined;
    };

    const rows: ReferenceRowGeometry[] = [];
    for (let index = 0; index < rowCount; index += 1) {
        let xLow: number | undefined;
        let xHigh: number | undefined;
        if (isBins && grid.kind === 'bins') {
            xLow = xScale(grid.low[index]);
            xHigh = xScale(grid.high[index]);
        } else if (grid.kind === 'points') {
            xLow = xScale(grid.x[index]);
            xHigh = xLow;
        }
        const xValid = xLow !== undefined && xHigh !== undefined && Number.isFinite(xLow) && Number.isFinite(xHigh);
        const safeXLow = xValid ? (xLow as number) : plotLeft;
        const safeXHigh = xValid ? (xHigh as number) : plotLeft;
        const row = applied.rows[index];
        const entry = row?.[metric];
        const masked = !entry || entry.value === null || !isFiniteReferenceNumber(entry.value) || entry.reason !== undefined;
        rows.push({
            index,
            isBin: isBins,
            xLow: safeXLow,
            xHigh: safeXHigh,
            xCenter: isBins ? (safeXLow + safeXHigh) / 2 : safeXLow,
            xValid,
            maskedMetric: masked
        });
    }

    // X ticks are selected data coordinates/boundaries, dropped when labels would collide.
    const rawCandidates = xTickCandidates(applied, rowCount, isBins);
    const selectedValues = selectEvenly(rawCandidates.length > 0 ? rawCandidates : [xMin, xMax], compact ? 4 : 6);
    interface XTickCandidate {
        readonly value: number;
        readonly label: string;
        readonly centerX: number;
        readonly xText: number;
        readonly boxLeft: number;
        readonly boxWidth: number;
    }
    const candidates: XTickCandidate[] = [];
    if (xAxis.valid) {
        const projectedTicks: Array<{ readonly value: number; readonly residual: number; readonly centerX: number }> = [];
        for (const value of selectedValues) {
            const projected = xScale(value);
            const residual = value - xAxis.offset;
            if (projected === undefined || !Number.isFinite(residual)) {
                continue;
            }
            projectedTicks.push({ value, residual, centerX: clamp(projected, plotLeft, plotRight) });
        }
        const labels = formatReferenceTickLabels(
            projectedTicks.map((entry) => entry.residual),
            compact
        );
        for (let index = 0; index < projectedTicks.length; index += 1) {
            const entry = projectedTicks[index];
            const label = labels[index];
            const boxWidth = measure(label, fontSizeTick, 400);
            if (!Number.isFinite(boxWidth)) {
                continue;
            }
            const boxLeft = clamp(entry.centerX - boxWidth / 2, padding, Math.max(padding, width - padding - boxWidth));
            candidates.push({ value: entry.value, label, centerX: entry.centerX, xText: boxLeft, boxLeft, boxWidth });
        }
    }
    const keptTicks: XTickCandidate[] = [];
    if (candidates.length > 0) {
        keptTicks.push(candidates[0]);
        const lastCandidate = candidates[candidates.length - 1];
        if (lastCandidate !== candidates[0]) {
            const previous = keptTicks[keptTicks.length - 1];
            if (lastCandidate.boxLeft >= previous.boxLeft + previous.boxWidth + 4) {
                keptTicks.push(lastCandidate);
            }
        }
        for (let index = 1; index < candidates.length - 1; index += 1) {
            const candidate = candidates[index];
            const overlaps = keptTicks.some(
                (kept) => candidate.boxLeft < kept.boxLeft + kept.boxWidth + 4 && kept.boxLeft < candidate.boxLeft + candidate.boxWidth + 4
            );
            if (!overlaps) {
                keptTicks.push(candidate);
            }
        }
        keptTicks.sort((left, right) => left.boxLeft - right.boxLeft);
    }

    const meaning = reference.meaning;
    const unit = meaning.unit.trim();
    const quantity = meaning.quantity.trim() || 'Value';
    const overlayTitleSource = `Source overlay \u2014 ${quantity}${unit ? ` (${unit})` : ''}${axisOffsetSuffix(overlayAxis.offsetLabel)}`;
    const metricTitleSource = `${metricHeading(applied, metric)}${axisOffsetSuffix(metricAxis.offsetLabel)}`;
    const overlayTitleLines = wrapReferenceText(overlayTitleSource, contentWidth, fontSizeTitle, 600, measure);
    const metricTitleLines = wrapReferenceText(metricTitleSource, contentWidth, fontSizeTitle, 600, measure);
    const xTitleSource = `${meaning.coordinate.trim() || 'Coordinate'}${meaning.coordinateUnit.trim() ? ` (${meaning.coordinateUnit.trim()})` : ''}${axisOffsetSuffix(xAxis.offsetLabel)}`;
    const xTitleLines = wrapReferenceText(xTitleSource, Math.max(20, plotWidth - 2), fontSizeAxis, 400, measure);

    // Vertical layout is deterministic from wrapped line counts and fixed panel heights.
    let cursor = padding;
    const titleTextPlacements: { readonly panel: 'overlay' | 'metric'; readonly x: number; readonly y: number; readonly text: string }[] =
        [];
    const placeTitle = (panel: 'overlay' | 'metric', lines: readonly string[], startTop: number): number => {
        let top = startTop;
        for (const line of lines) {
            titleTextPlacements.push({ panel, x: padding, y: top + fontSizeTitle, text: line });
            top += lineHeightTitle;
        }
        return top;
    };
    cursor = placeTitle('overlay', overlayTitleLines, cursor);
    const overlayTop = cursor + 4;
    const overlayBottom = overlayTop + overlayHeight;
    cursor = overlayBottom + 16;
    cursor = placeTitle('metric', metricTitleLines, cursor);
    const metricTop = cursor + 4;
    const metricBottom = metricTop + metricHeight;
    const xTickBaseline = metricBottom + 4 + fontSizeTick;
    const xTitleTop = xTickBaseline + 3;
    let xTitleCursor = xTitleTop;
    const xTitlePlacements: { readonly y: number; readonly text: string }[] = [];
    for (const line of xTitleLines) {
        xTitlePlacements.push({ y: xTitleCursor + fontSizeAxis, text: line });
        xTitleCursor += lineHeightAxis;
    }
    const height = (xTitleLines.length > 0 ? xTitleCursor : xTickBaseline + Math.ceil(fontSizeAxis * 0.4) + 1) + padding;

    const overlayYForResidual = (residual: number): number | undefined => {
        if (!overlayAxis.valid || !isFiniteReferenceNumber(residual)) {
            return undefined;
        }
        const offset = residual - overlayAxis.residualMin;
        if (!Number.isFinite(offset)) {
            return undefined;
        }
        const result = overlayBottom - (offset / overlayAxis.span) * overlayHeight;
        return Number.isFinite(result) ? result : undefined;
    };
    const overlayScale = (value: number): number | undefined => {
        if (!overlayAxis.valid || !isFiniteReferenceNumber(value)) {
            return undefined;
        }
        const residual = value - overlayAxis.offset;
        return Number.isFinite(residual) ? overlayYForResidual(residual) : undefined;
    };
    const metricYForResidual = (residual: number): number | undefined => {
        if (!metricAxis.valid || !isFiniteReferenceNumber(residual)) {
            return undefined;
        }
        const offset = residual - metricAxis.residualMin;
        if (!Number.isFinite(offset)) {
            return undefined;
        }
        const result = metricBottom - (offset / metricAxis.span) * metricHeight;
        return Number.isFinite(result) ? result : undefined;
    };
    const metricScale = (value: number): number | undefined => {
        if (!metricAxis.valid || !isFiniteReferenceNumber(value)) {
            return undefined;
        }
        const residual = value - metricAxis.offset;
        return Number.isFinite(residual) ? metricYForResidual(residual) : undefined;
    };

    const overlayPrimitives: ReferenceScenePrimitive[] = [];
    const metricPrimitives: ReferenceScenePrimitive[] = [];
    const pushLine = (
        target: ReferenceScenePrimitive[],
        panel: 'overlay' | 'metric',
        role: ReferenceStrokeRole,
        className: string,
        x1: number,
        y1: number,
        x2: number,
        y2: number,
        extra: { dash?: string; strokeWidth?: number; guide?: 'zero' | 'unity'; series?: ReferenceSeriesRole } = {}
    ): void => {
        if (!Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(x2) || !Number.isFinite(y2)) {
            return;
        }
        target.push({ kind: 'line', panel, role, className, x1, y1, x2, y2, ...extra });
    };
    const pushText = (
        target: ReferenceScenePrimitive[],
        panel: 'overlay' | 'metric',
        role: ReferenceTextRole,
        className: string,
        x: number,
        y: number,
        text: string,
        fontSize: number,
        fontWeight: number,
        anchor: 'start' | 'middle' | 'end'
    ): void => {
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(fontSize)) {
            return;
        }
        target.push({ kind: 'text', panel, role, className, x, y, text, fontSize, fontWeight, anchor });
    };

    // Shared grid and axes.
    for (const placement of titleTextPlacements) {
        const target = placement.panel === 'overlay' ? overlayPrimitives : metricPrimitives;
        pushText(
            target,
            placement.panel,
            'title',
            'nuke-reference-svg-title',
            placement.x,
            placement.y,
            placement.text,
            fontSizeTitle,
            600,
            'start'
        );
    }
    for (const tick of keptTicks) {
        pushLine(
            overlayPrimitives,
            'overlay',
            'grid',
            'nuke-reference-grid nuke-reference-grid-x',
            tick.centerX,
            overlayTop,
            tick.centerX,
            overlayBottom
        );
        pushLine(
            metricPrimitives,
            'metric',
            'grid',
            'nuke-reference-grid nuke-reference-grid-x',
            tick.centerX,
            metricTop,
            tick.centerX,
            metricBottom
        );
    }
    for (const tick of overlayTicks) {
        const y = overlayYForResidual(tick.residual);
        if (y === undefined) {
            continue;
        }
        pushLine(overlayPrimitives, 'overlay', 'grid', 'nuke-reference-grid', plotLeft, y, plotRight, y);
        pushText(
            overlayPrimitives,
            'overlay',
            'tick',
            'nuke-reference-svg-tick',
            plotLeft - 5,
            y + fontSizeTick * 0.35,
            tick.label,
            fontSizeTick,
            400,
            'end'
        );
    }
    for (const tick of metricTicks) {
        const y = metricYForResidual(tick.residual);
        if (y === undefined) {
            continue;
        }
        pushLine(metricPrimitives, 'metric', 'grid', 'nuke-reference-grid', plotLeft, y, plotRight, y);
        pushText(
            metricPrimitives,
            'metric',
            'tick',
            'nuke-reference-svg-tick',
            plotLeft - 5,
            y + fontSizeTick * 0.35,
            tick.label,
            fontSizeTick,
            400,
            'end'
        );
    }
    pushLine(overlayPrimitives, 'overlay', 'axis', 'nuke-reference-axis', plotLeft, overlayTop, plotLeft, overlayBottom);
    pushLine(overlayPrimitives, 'overlay', 'axis', 'nuke-reference-axis', plotLeft, overlayBottom, plotRight, overlayBottom);
    pushLine(metricPrimitives, 'metric', 'axis', 'nuke-reference-axis', plotLeft, metricTop, plotLeft, metricBottom);
    pushLine(metricPrimitives, 'metric', 'axis', 'nuke-reference-axis', plotLeft, metricBottom, plotRight, metricBottom);

    // Source overlay series (reference solid circles; calculation dashed squares).
    const sourceValues: { readonly role: 'reference' | 'calculation'; readonly values: readonly number[]; readonly dash?: string }[] = [
        { role: 'reference', values: reference.values },
        { role: 'calculation', values: calculation.values, dash: CALCULATION_DASH }
    ];
    const overlaySeriesPaths: ReferenceScenePrimitive[] = [];
    const overlaySeriesMarkers: ReferenceScenePrimitive[] = [];
    for (const series of sourceValues) {
        const finiteRows: number[] = [];
        if (overlayValid) {
            for (let index = 0; index < rowCount; index += 1) {
                if (isFiniteReferenceNumber(series.values[index]) && rows[index].xValid) {
                    finiteRows.push(index);
                }
            }
        }
        if (isBins && grid.kind === 'bins') {
            let run: { readonly xLow: number; readonly xHigh: number; readonly y: number; readonly rowIndex: number }[] = [];
            const flushRun = (): void => {
                if (run.length === 0) {
                    return;
                }
                const d = binStepPath(run);
                if (d) {
                    overlaySeriesPaths.push({
                        kind: 'path',
                        panel: 'overlay',
                        role: series.role,
                        className: `nuke-reference-mark nuke-reference-series nuke-reference-series-${series.role}`,
                        d,
                        ...(series.dash ? { dash: series.dash } : {}),
                        strokeWidth: 2,
                        series: series.role
                    });
                }
                run = [];
            };
            for (const rowIndex of finiteRows) {
                const low = grid.low[rowIndex];
                const high = grid.high[rowIndex];
                if (!isFiniteReferenceNumber(low) || !isFiniteReferenceNumber(high) || high <= low) {
                    flushRun();
                    continue;
                }
                const xLow = xScale(low);
                const xHigh = xScale(high);
                const y = overlayScale(series.values[rowIndex]);
                if (xLow === undefined || xHigh === undefined || y === undefined) {
                    flushRun();
                    continue;
                }
                const previous = run[run.length - 1];
                if (previous && grid.high[previous.rowIndex] !== low) {
                    flushRun();
                }
                run.push({ xLow, xHigh, y, rowIndex });
            }
            flushRun();
        } else {
            let run: PointValue[] = [];
            const flushRun = (): void => {
                const d = pointPath(run);
                if (d) {
                    overlaySeriesPaths.push({
                        kind: 'path',
                        panel: 'overlay',
                        role: series.role,
                        className: `nuke-reference-mark nuke-reference-series nuke-reference-series-${series.role}`,
                        d,
                        ...(series.dash ? { dash: series.dash } : {}),
                        strokeWidth: 2,
                        series: series.role
                    });
                }
                run = [];
            };
            for (const rowIndex of finiteRows) {
                const row = rows[rowIndex];
                const y = overlayScale(series.values[rowIndex]);
                if (y === undefined) {
                    flushRun();
                    continue;
                }
                run.push({ x: row.xCenter, y, rowIndex });
            }
            flushRun();
        }
        for (const rowIndex of finiteRows) {
            const row = rows[rowIndex];
            const y = overlayScale(series.values[rowIndex]);
            if (!row.xValid || y === undefined) {
                continue;
            }
            overlaySeriesMarkers.push({
                kind: 'marker',
                panel: 'overlay',
                shape: series.role === 'reference' ? 'circle' : 'square',
                role: series.role,
                className: `nuke-reference-marker nuke-reference-marker-${series.role}`,
                cx: row.xCenter,
                cy: y,
                size: markerSize,
                rowIndex
            });
        }
    }
    overlayPrimitives.push(...overlaySeriesPaths, ...overlaySeriesMarkers);

    // Supplied reference uncertainty bars with short caps on the source overlay only.
    if (overlayValid && reference.absoluteStandardUncertainty) {
        for (let index = 0; index < rowCount; index += 1) {
            const value = reference.values[index];
            const uncertainty = reference.absoluteStandardUncertainty[index];
            if (!isFiniteReferenceNumber(value) || !isFiniteReferenceNumber(uncertainty) || uncertainty <= 0) {
                continue;
            }
            const row = rows[index];
            if (!row.xValid) {
                continue;
            }
            const yUpper = overlayScale(value + uncertainty);
            const yLower = overlayScale(value - uncertainty);
            if (yUpper === undefined || yLower === undefined) {
                continue;
            }
            pushLine(
                overlayPrimitives,
                'overlay',
                'uncertainty',
                'nuke-reference-uncertainty nuke-reference-uncertainty-bar',
                row.xCenter,
                yUpper,
                row.xCenter,
                yLower,
                { strokeWidth: 1.2, series: 'reference' }
            );
            pushLine(
                overlayPrimitives,
                'overlay',
                'uncertainty',
                'nuke-reference-uncertainty nuke-reference-uncertainty-cap',
                row.xCenter - capHalf,
                yUpper,
                row.xCenter + capHalf,
                yUpper,
                { strokeWidth: 1.2, series: 'reference' }
            );
            pushLine(
                overlayPrimitives,
                'overlay',
                'uncertainty',
                'nuke-reference-uncertainty nuke-reference-uncertainty-cap',
                row.xCenter - capHalf,
                yLower,
                row.xCenter + capHalf,
                yLower,
                { strokeWidth: 1.2, series: 'reference' }
            );
        }
    }

    // Metric guides exist only for signed residual (zero) and ratio (unity) with unmasked data.
    let guide: { readonly kind: 'zero' | 'unity'; readonly value: number; readonly y: number } | undefined;
    if (
        guideAllowed &&
        guideKind !== undefined &&
        guideValue !== undefined &&
        metricValid &&
        guideValue >= metricDomain.min &&
        guideValue <= metricDomain.max
    ) {
        const y = metricScale(guideValue);
        if (y !== undefined) {
            guide = { kind: guideKind, value: guideValue, y };
            pushLine(
                metricPrimitives,
                'metric',
                'guide',
                `nuke-reference-guide nuke-reference-guide-${guideKind}`,
                plotLeft,
                y,
                plotRight,
                y,
                {
                    dash: GUIDE_DASH,
                    strokeWidth: 1,
                    guide: guideKind
                }
            );
        }
    }

    // Metric series segments break across masked rows; no point or connecting line is drawn there.
    const metricPaths: ReferenceScenePrimitive[] = [];
    const metricMarkers: ReferenceScenePrimitive[] = [];
    if (metricValid && isBins && grid.kind === 'bins') {
        let run: { readonly xLow: number; readonly xHigh: number; readonly y: number; readonly rowIndex: number }[] = [];
        const flushRun = (): void => {
            if (run.length === 0) {
                return;
            }
            const d = binStepPath(run);
            if (d) {
                metricPaths.push({
                    kind: 'path',
                    panel: 'metric',
                    role: 'metric',
                    className: 'nuke-reference-mark nuke-reference-series nuke-reference-series-metric',
                    d,
                    strokeWidth: 2,
                    series: 'metric'
                });
            }
            run = [];
        };
        for (let index = 0; index < rowCount; index += 1) {
            const entry = applied.rows[index]?.[metric];
            const value =
                entry && entry.value !== null && isFiniteReferenceNumber(entry.value) && entry.reason === undefined
                    ? entry.value
                    : undefined;
            if (value === undefined || !rows[index].xValid) {
                flushRun();
                continue;
            }
            const low = grid.low[index];
            const high = grid.high[index];
            if (!isFiniteReferenceNumber(low) || !isFiniteReferenceNumber(high) || high <= low) {
                flushRun();
                continue;
            }
            const xLow = xScale(low);
            const xHigh = xScale(high);
            const y = metricScale(value);
            if (xLow === undefined || xHigh === undefined || y === undefined) {
                flushRun();
                continue;
            }
            const previous = run[run.length - 1];
            if (previous && grid.high[previous.rowIndex] !== low) {
                flushRun();
            }
            run.push({ xLow, xHigh, y, rowIndex: index });
            metricMarkers.push({
                kind: 'marker',
                panel: 'metric',
                shape: 'diamond',
                role: 'metric',
                className: 'nuke-reference-marker nuke-reference-marker-metric',
                cx: rows[index].xCenter,
                cy: y,
                size: markerSize,
                rowIndex: index
            });
        }
        flushRun();
    } else if (metricValid) {
        let run: PointValue[] = [];
        const flushRun = (): void => {
            const d = pointPath(run);
            if (d) {
                metricPaths.push({
                    kind: 'path',
                    panel: 'metric',
                    role: 'metric',
                    className: 'nuke-reference-mark nuke-reference-series nuke-reference-series-metric',
                    d,
                    strokeWidth: 2,
                    series: 'metric'
                });
            }
            run = [];
        };
        for (let index = 0; index < rowCount; index += 1) {
            const entry = applied.rows[index]?.[metric];
            const value =
                entry && entry.value !== null && isFiniteReferenceNumber(entry.value) && entry.reason === undefined
                    ? entry.value
                    : undefined;
            if (value === undefined || !rows[index].xValid) {
                flushRun();
                continue;
            }
            const row = rows[index];
            const y = metricScale(value);
            if (y === undefined) {
                flushRun();
                continue;
            }
            run.push({ x: row.xCenter, y, rowIndex: index });
            metricMarkers.push({
                kind: 'marker',
                panel: 'metric',
                shape: 'diamond',
                role: 'metric',
                className: 'nuke-reference-marker nuke-reference-marker-metric',
                cx: row.xCenter,
                cy: y,
                size: markerSize,
                rowIndex: index
            });
        }
        flushRun();
    }
    metricPrimitives.push(...metricPaths, ...metricMarkers);

    // X ticks and axis title are drawn once below the metric panel.
    for (const tick of keptTicks) {
        pushLine(
            metricPrimitives,
            'metric',
            'axis',
            'nuke-reference-axis nuke-reference-axis-tick',
            tick.centerX,
            metricBottom,
            tick.centerX,
            metricBottom + 3
        );
        pushText(
            metricPrimitives,
            'metric',
            'tick',
            'nuke-reference-svg-tick nuke-reference-svg-xtick',
            tick.xText,
            xTickBaseline,
            tick.label,
            fontSizeTick,
            400,
            'start'
        );
    }
    for (const placement of xTitlePlacements) {
        pushText(
            metricPrimitives,
            'metric',
            'axis-title',
            'nuke-reference-svg-axis-title',
            plotLeft + plotWidth / 2,
            placement.y,
            placement.text,
            fontSizeAxis,
            400,
            'middle'
        );
    }

    // Row geometry gains scaled y values once both panel scales exist.
    const enrichedRows: ReferenceRowGeometry[] = rows.map((row) => {
        const refValue = reference.values[row.index];
        const calcValue = calculation.values[row.index];
        const entry = applied.rows[row.index]?.[metric];
        const metricValue =
            entry && entry.value !== null && isFiniteReferenceNumber(entry.value) && entry.reason === undefined ? entry.value : undefined;
        const referenceY = isFiniteReferenceNumber(refValue) ? overlayScale(refValue) : undefined;
        const calculationY = isFiniteReferenceNumber(calcValue) ? overlayScale(calcValue) : undefined;
        const metricY = metricValue !== undefined ? metricScale(metricValue) : undefined;
        return {
            ...row,
            ...(referenceY !== undefined ? { referenceY } : {}),
            ...(calculationY !== undefined ? { calculationY } : {}),
            ...(metricY !== undefined ? { metricY } : {})
        };
    });

    const sceneNotes = ratioMinSpanNoteText ? [ratioMinSpanNoteText] : [];
    const offsetAriaParts: string[] = [];
    if (xAxis.offsetLabel) {
        offsetAriaParts.push(`X axis offset ${xAxis.offsetLabel}.`);
    }
    if (overlayAxis.offsetLabel) {
        offsetAriaParts.push(`Overlay y-axis offset ${overlayAxis.offsetLabel}.`);
    }
    if (metricAxis.offsetLabel) {
        offsetAriaParts.push(`Metric y-axis offset ${metricAxis.offsetLabel}.`);
    }
    const offsetAria = offsetAriaParts.length > 0 ? ` ${offsetAriaParts.join(' ')}` : '';
    const noteAria = sceneNotes.length > 0 ? ` ${sceneNotes.join(' ')}` : '';
    const ariaLabel = `Reference comparison overlay and ${metricHeading(applied, metric)}${axisOffsetSuffix(metricAxis.offsetLabel)} for ${reference.source.label} and ${calculation.source.label}. ${rowCount} rows. ${formatMaskSummary(applied)}.${offsetAria}${noteAria} Values are available in the table.`;

    return {
        width,
        height,
        compact,
        padding,
        plotLeft,
        plotRight,
        overlay: {
            top: overlayTop,
            bottom: overlayBottom,
            left: plotLeft,
            right: plotRight,
            yMin: overlayDomain.min,
            yMax: overlayDomain.max,
            residualMin: overlayAxis.residualMin,
            residualMax: overlayAxis.residualMax,
            offset: overlayAxis.offset,
            ...(overlayAxis.offsetLabel ? { offsetLabel: overlayAxis.offsetLabel } : {}),
            titleLines: overlayTitleLines
        },
        metric: {
            top: metricTop,
            bottom: metricBottom,
            left: plotLeft,
            right: plotRight,
            yMin: metricDomain.min,
            yMax: metricDomain.max,
            residualMin: metricAxis.residualMin,
            residualMax: metricAxis.residualMax,
            offset: metricAxis.offset,
            ...(metricAxis.offsetLabel ? { offsetLabel: metricAxis.offsetLabel } : {}),
            titleLines: metricTitleLines
        },
        rows: enrichedRows,
        xOffset: xAxis.offset,
        ...(xAxis.offsetLabel ? { xOffsetLabel: xAxis.offsetLabel } : {}),
        notes: sceneNotes,
        ...(guide ? { guide } : {}),
        primitives: [...overlayPrimitives, ...metricPrimitives],
        ariaLabel
    };
}

// ---------------------------------------------------------------------------
// Standalone export SVG
// ---------------------------------------------------------------------------

export interface ReferenceFigureSvgOptions {
    readonly width?: number;
    readonly minHeight?: number;
    readonly theme?: ReferenceTheme;
    readonly measureText?: ReferenceTextMeasure;
    readonly overlayHeight?: number;
    readonly metricHeight?: number;
}

interface ExportTextLine {
    readonly x: number;
    readonly y: number;
    readonly text: string;
    readonly fontSize: number;
    readonly fontWeight: number;
    readonly anchor: 'start' | 'middle' | 'end';
    readonly fill: 'ink' | 'muted';
    readonly className: string;
}

function escapeXmlText(text: string): string {
    return sanitizeReferenceDisplayText(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function escapeXmlAttr(text: string): string {
    return escapeXmlText(text);
}

function strokeColorForRole(role: ReferenceStrokeRole, palette: ReferenceChartPalette): string {
    switch (role) {
        case 'reference':
            return palette.reference;
        case 'calculation':
            return palette.calculation;
        case 'metric':
            return palette.metric;
        case 'uncertainty':
            return palette.uncertainty;
        case 'guide':
            return palette.guide;
        case 'axis':
            return palette.axis;
        case 'grid':
        default:
            return palette.grid;
    }
}

function fillColorForRole(role: ReferenceFillRole, palette: ReferenceChartPalette): string {
    switch (role) {
        case 'reference':
            return palette.reference;
        case 'calculation':
            return palette.calculation;
        case 'metric':
        default:
            return palette.metric;
    }
}

function textColorForRole(role: ReferenceTextRole, palette: ReferenceChartPalette): string {
    switch (role) {
        case 'title':
        case 'axis-title':
        case 'ink':
            return palette.ink;
        case 'tick':
        case 'muted':
        default:
            return palette.muted;
    }
}

function serializeScenePrimitive(primitive: ReferenceScenePrimitive, palette: ReferenceChartPalette): string {
    if (primitive.kind === 'line') {
        const x1 = formatSvgCoord(primitive.x1);
        const y1 = formatSvgCoord(primitive.y1);
        const x2 = formatSvgCoord(primitive.x2);
        const y2 = formatSvgCoord(primitive.y2);
        if (x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined) {
            return '';
        }
        const stroke = strokeColorForRole(primitive.role, palette);
        const widthAttr =
            primitive.strokeWidth !== undefined && Number.isFinite(primitive.strokeWidth)
                ? primitive.strokeWidth
                : primitive.role === 'grid' || primitive.role === 'axis'
                  ? 1
                  : 2;
        const dashAttr = primitive.dash ? ` stroke-dasharray="${escapeXmlAttr(primitive.dash)}"` : '';
        const guideAttr = primitive.guide ? ` data-guide="${primitive.guide}"` : '';
        const seriesAttr = primitive.series ? ` data-series="${primitive.series}"` : '';
        return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${stroke}" stroke-width="${widthAttr}"${dashAttr} fill="none" class="${escapeXmlAttr(primitive.className)}"${seriesAttr}${guideAttr} />`;
    }
    if (primitive.kind === 'path') {
        if (/(?:NaN|Infinity|undefined)/.test(primitive.d)) {
            return '';
        }
        const stroke = strokeColorForRole(primitive.role, palette);
        const widthAttr = primitive.strokeWidth !== undefined && Number.isFinite(primitive.strokeWidth) ? primitive.strokeWidth : 2;
        const dashAttr = primitive.dash ? ` stroke-dasharray="${escapeXmlAttr(primitive.dash)}"` : '';
        return `<path d="${escapeXmlAttr(primitive.d)}" fill="none" stroke="${stroke}" stroke-width="${widthAttr}" stroke-linecap="round" stroke-linejoin="round"${dashAttr} class="${escapeXmlAttr(primitive.className)}" data-series="${primitive.series}" />`;
    }
    if (primitive.kind === 'marker') {
        const fill = fillColorForRole(primitive.role, palette);
        const stroke = palette.background;
        const seriesAttr = `data-series="${primitive.role}"`;
        if (primitive.shape === 'circle') {
            const cx = formatSvgCoord(primitive.cx);
            const cy = formatSvgCoord(primitive.cy);
            const size = formatSvgCoord(primitive.size);
            if (cx === undefined || cy === undefined || size === undefined) {
                return '';
            }
            return `<circle cx="${cx}" cy="${cy}" r="${size}" fill="${fill}" stroke="${stroke}" stroke-width="1" class="${escapeXmlAttr(primitive.className)}" ${seriesAttr} />`;
        }
        if (primitive.shape === 'square') {
            const x = formatSvgCoord(primitive.cx - primitive.size);
            const y = formatSvgCoord(primitive.cy - primitive.size);
            const width = formatSvgCoord(primitive.size * 2);
            if (x === undefined || y === undefined || width === undefined) {
                return '';
            }
            return `<rect x="${x}" y="${y}" width="${width}" height="${width}" fill="${fill}" stroke="${stroke}" stroke-width="1" class="${escapeXmlAttr(primitive.className)}" ${seriesAttr} />`;
        }
        const top = formatSvgCoord(primitive.cy - primitive.size);
        const right = formatSvgCoord(primitive.cx + primitive.size);
        const bottom = formatSvgCoord(primitive.cy + primitive.size);
        const left = formatSvgCoord(primitive.cx - primitive.size);
        const cx = formatSvgCoord(primitive.cx);
        const cy = formatSvgCoord(primitive.cy);
        if (
            top === undefined ||
            right === undefined ||
            bottom === undefined ||
            left === undefined ||
            cx === undefined ||
            cy === undefined
        ) {
            return '';
        }
        const points = [`${cx},${top}`, `${right},${cy}`, `${cx},${bottom}`, `${left},${cy}`].join(' ');
        return `<polygon points="${points}" fill="${fill}" stroke="${stroke}" stroke-width="1" class="${escapeXmlAttr(primitive.className)}" ${seriesAttr} />`;
    }
    const x = formatSvgCoord(primitive.x);
    const y = formatSvgCoord(primitive.y);
    if (x === undefined || y === undefined || !Number.isFinite(primitive.fontSize) || !Number.isFinite(primitive.fontWeight)) {
        return '';
    }
    const fill = textColorForRole(primitive.role, palette);
    return `<text x="${x}" y="${y}" font-size="${primitive.fontSize}" font-weight="${primitive.fontWeight}" fill="${fill}" text-anchor="${primitive.anchor}" class="${escapeXmlAttr(primitive.className)}">${escapeXmlText(primitive.text)}</text>`;
}

function serializeExportText(line: ExportTextLine, palette: ReferenceChartPalette): string {
    const x = formatSvgCoord(line.x);
    const y = formatSvgCoord(line.y);
    if (x === undefined || y === undefined || !Number.isFinite(line.fontSize) || !Number.isFinite(line.fontWeight)) {
        return '';
    }
    const fill = line.fill === 'muted' ? palette.muted : palette.ink;
    return `<text x="${x}" y="${y}" font-size="${line.fontSize}" font-weight="${line.fontWeight}" fill="${fill}" text-anchor="${line.anchor}" class="${escapeXmlAttr(line.className)}">${escapeXmlText(line.text)}</text>`;
}

function makeTextLayout(
    lines: ExportTextLine[],
    text: string,
    x: number,
    top: number,
    maxWidth: number,
    fontSize: number,
    fontWeight: number,
    lineHeight: number,
    fill: 'ink' | 'muted',
    className: string,
    measure: ReferenceTextMeasure,
    anchor: 'start' | 'middle' = 'start'
): number {
    const wrapped = wrapReferenceText(text, maxWidth, fontSize, fontWeight, measure);
    let cursor = top;
    for (const line of wrapped) {
        lines.push({
            x,
            y: cursor + fontSize,
            text: line,
            fontSize,
            fontWeight,
            anchor,
            fill,
            className
        });
        cursor += lineHeight;
    }
    return cursor;
}

function sourceUncertaintyPresent(series: { readonly absoluteStandardUncertainty?: readonly number[] }): boolean {
    return Array.isArray(series.absoluteStandardUncertainty);
}

function uncertaintyWording(applied: Applied): string {
    const refPresent = sourceUncertaintyPresent(applied.reference);
    const calcPresent = sourceUncertaintyPresent(applied.calculation);
    if (refPresent) {
        const base =
            'Supplied uncertainty: reference absolute standard uncertainty y \u00b1 u bars are drawn on the source overlay only as provided; no propagation, fitting or statistical significance is implied.';
        return calcPresent ? `${base} Calculation supplied uncertainty values are listed in the table and CSV only.` : base;
    }
    return calcPresent
        ? 'Supplied uncertainty: none supplied for the reference; no uncertainty bars are drawn. Calculation supplied uncertainty values are listed in the table and CSV only.'
        : 'Supplied uncertainty: none supplied for the reference; no uncertainty bars are drawn.';
}

/** Build the deterministic standalone SVG used for PNG export. Pure and DOM-free. */
export function buildReferenceFigureSvg(applied: Applied, metric: Metric, options: ReferenceFigureSvgOptions = {}): string {
    const requestedWidth =
        Number.isFinite(options.width) && (options.width as number) > 0 ? Math.floor(options.width as number) : REFERENCE_EXPORT_WIDTH;
    const width = Math.max(REFERENCE_CHART_MIN_WIDTH, requestedWidth);
    const padding = REFERENCE_EXPORT_PADDING;
    const contentWidth = Math.max(40, width - padding * 2);
    const theme: ReferenceTheme = options.theme === 'dark' ? 'dark' : 'light';
    const palette = referencePalette(theme);
    const measure = options.measureText ?? estimateReferenceTextWidth;
    const reference = applied.reference;
    const calculation = applied.calculation;
    const rowCount = applied.rows.length;

    const headerLines: ExportTextLine[] = [];
    const legendTexts: ExportTextLine[] = [];
    const provenanceLines: ExportTextLine[] = [];
    const legendSwatches: string[] = [];

    let cursor = padding;
    const titleSource = `Reference comparison: ${reference.source.label} vs ${calculation.source.label}`;
    cursor = makeTextLayout(
        headerLines,
        titleSource,
        padding,
        cursor,
        contentWidth,
        EXPORT_TITLE_FONT_SIZE,
        700,
        Math.round(EXPORT_TITLE_FONT_SIZE * 1.35),
        'ink',
        'nuke-reference-export-title',
        measure
    );
    const subtitle = `Reference evidence: ${evidenceLabel(reference.source.evidence)} \u00b7 Calculation evidence: ${evidenceLabel(calculation.source.evidence)} \u00b7 ${samplingLabel(reference.meaning.sampling)} \u00b7 ${gridKindLabel(applied)} \u00b7 ${rowCount} rows \u00b7 Metric: ${metricLabel(applied, metric)}`;
    cursor = makeTextLayout(
        headerLines,
        subtitle,
        padding,
        cursor,
        contentWidth,
        EXPORT_SUBTITLE_FONT_SIZE,
        400,
        Math.round(EXPORT_SUBTITLE_FONT_SIZE * 1.45),
        'muted',
        'nuke-reference-export-subtitle',
        measure
    );
    cursor += 8;

    // Legend with matching dash and marker-shape swatches.
    const legendItems: readonly { readonly label: string; readonly series: 'reference' | 'calculation' }[] = [
        { label: 'Reference', series: 'reference' },
        { label: 'Calculation', series: 'calculation' }
    ];
    let legendCursorX = padding;
    let legendRowTop = cursor;
    for (const item of legendItems) {
        const labelWidth = measure(item.label, EXPORT_LEGEND_FONT_SIZE, 500);
        const itemWidth = EXPORT_LEGEND_SWATCH_WIDTH + EXPORT_LEGEND_SWATCH_GAP + labelWidth;
        if (!Number.isFinite(itemWidth) || itemWidth < 0) {
            continue;
        }
        if (legendCursorX > padding && legendCursorX + itemWidth > width - padding) {
            legendCursorX = padding;
            legendRowTop += EXPORT_LEGEND_ROW_HEIGHT;
        }
        const cy = legendRowTop + 9;
        const color = item.series === 'reference' ? palette.reference : palette.calculation;
        const dash = item.series === 'calculation' ? ` stroke-dasharray="${CALCULATION_DASH}"` : '';
        const x1 = formatSvgCoord(legendCursorX);
        const x2 = formatSvgCoord(legendCursorX + EXPORT_LEGEND_SWATCH_WIDTH);
        const lineY = formatSvgCoord(cy);
        if (x1 !== undefined && x2 !== undefined && lineY !== undefined) {
            legendSwatches.push(
                `<line x1="${x1}" y1="${lineY}" x2="${x2}" y2="${lineY}" stroke="${color}" stroke-width="2"${dash} fill="none" class="nuke-reference-legend-swatch-line" />`
            );
        }
        const centerX = legendCursorX + EXPORT_LEGEND_SWATCH_WIDTH / 2;
        const centerXCoord = formatSvgCoord(centerX);
        if (centerXCoord !== undefined && lineY !== undefined) {
            if (item.series === 'reference') {
                legendSwatches.push(
                    `<circle cx="${centerXCoord}" cy="${lineY}" r="3" fill="${color}" class="nuke-reference-legend-swatch-marker" />`
                );
            } else {
                const boxX = formatSvgCoord(centerX - 2.5);
                const boxY = formatSvgCoord(cy - 2.5);
                if (boxX !== undefined && boxY !== undefined) {
                    legendSwatches.push(
                        `<rect x="${boxX}" y="${boxY}" width="5" height="5" fill="${color}" class="nuke-reference-legend-swatch-marker" />`
                    );
                }
            }
        }
        legendTexts.push({
            x: legendCursorX + EXPORT_LEGEND_SWATCH_WIDTH + EXPORT_LEGEND_SWATCH_GAP,
            y: legendRowTop + 13,
            text: item.label,
            fontSize: EXPORT_LEGEND_FONT_SIZE,
            fontWeight: 500,
            anchor: 'start',
            fill: 'ink',
            className: 'nuke-reference-export-legend-label'
        });
        legendCursorX += itemWidth + EXPORT_LEGEND_ITEM_GAP;
    }
    cursor = legendRowTop + EXPORT_LEGEND_ROW_HEIGHT + 4;

    const scene = buildReferenceChartScene(applied, metric, {
        width,
        padding,
        compact: false,
        overlayHeight: options.overlayHeight ?? 205,
        metricHeight: options.metricHeight ?? 140,
        measureText: measure
    });
    const chartY = cursor;
    cursor += scene.height;

    const addProvenanceHeading = (text: string): void => {
        cursor = makeTextLayout(
            provenanceLines,
            text,
            padding,
            cursor,
            contentWidth,
            EXPORT_SECTION_FONT_SIZE,
            700,
            Math.round(EXPORT_SECTION_FONT_SIZE * 1.4),
            'ink',
            'nuke-reference-export-heading',
            measure
        );
    };
    const addProvenanceLine = (text: string): void => {
        cursor = makeTextLayout(
            provenanceLines,
            text,
            padding,
            cursor,
            contentWidth,
            EXPORT_BODY_FONT_SIZE,
            400,
            Math.round(EXPORT_BODY_FONT_SIZE * 1.4),
            'muted',
            'nuke-reference-export-provenance-line',
            measure
        );
    };

    addProvenanceHeading('Sources');
    const refDigest = sourceDigest(reference.source);
    addProvenanceLine(
        `Reference source: ${reference.source.label} (id ${reference.source.id}; ${sourceKindLabel(reference.source.kind)}; evidence ${evidenceLabel(reference.source.evidence)})`
    );
    if (refDigest) {
        addProvenanceLine(`Reference SHA-256 digest: ${refDigest}`);
    }
    if (reference.source.citation) {
        addProvenanceLine(`Reference citation: ${reference.source.citation}`);
    }
    if (reference.source.note) {
        addProvenanceLine(`Reference note: ${reference.source.note}`);
    }
    addProvenanceLine(`Reference transformations: ${applied.transformations.reference || 'None'}`);
    const calcDigest = sourceDigest(calculation.source);
    const calcRun = sourceRun(calculation.source);
    addProvenanceLine(
        `Calculation source: ${calculation.source.label} (id ${calculation.source.id}; ${sourceKindLabel(calculation.source.kind)}${calcRun ? `; run ${calcRun}` : ''}; evidence ${evidenceLabel(calculation.source.evidence)})`
    );
    if (calcDigest) {
        addProvenanceLine(`Calculation SHA-256 digest: ${calcDigest}`);
    }
    if (calculation.source.citation) {
        addProvenanceLine(`Calculation citation: ${calculation.source.citation}`);
    }
    if (calculation.source.note) {
        addProvenanceLine(`Calculation note: ${calculation.source.note}`);
    }
    addProvenanceLine(`Calculation transformations: ${applied.transformations.calculation || 'None'}`);
    cursor += 4;

    addProvenanceHeading('Meaning and provenance');
    const meaning: Meaning = reference.meaning;
    addProvenanceLine(
        `Quantity: ${meaning.quantity}; y unit: ${meaning.unit}; coordinate: ${meaning.coordinate}; coordinate unit: ${meaning.coordinateUnit}; sampling: ${samplingLabel(meaning.sampling)} (${meaning.sampling}); normalization: ${meaning.normalization}; region: ${meaning.region}; state: ${meaning.state}`
    );
    if (meaning.particle || meaning.score || calculation.meaning.particle || calculation.meaning.score) {
        addProvenanceLine(
            `Particle: ${meaning.particle || calculation.meaning.particle || 'not specified'}; score: ${meaning.score || calculation.meaning.score || 'not specified'}`
        );
    }
    addProvenanceLine(
        `Data type: Reference ${spectralDeclarationLabel(reference.meaning.spectral)}; calculation ${spectralDeclarationLabel(calculation.meaning.spectral)}`
    );
    addProvenanceLine(
        `Uncertainty type: reference ${uncertaintyTypeLabel(meaning.uncertaintyMeaning)}; calculation ${uncertaintyTypeLabel(calculation.meaning.uncertaintyMeaning)}`
    );
    addProvenanceLine(`Grid: ${gridKindLabel(applied)}; rows: ${rowCount}; applied snapshot revision: ${applied.revision}`);
    if (applied.mappingSummary.length > 0) {
        for (const mapping of applied.mappingSummary) {
            addProvenanceLine(`Mapping: ${mapping}`);
        }
    } else {
        addProvenanceLine('Mapping: none recorded');
    }
    cursor += 4;

    addProvenanceHeading('Descriptive comparison and metric');
    addProvenanceLine(
        'Descriptive comparison: supplied uncertainties are shown as provided; no propagation, fitting, statistical significance, or paper replication is implied.'
    );
    addProvenanceLine(uncertaintyWording(applied));
    addProvenanceLine(`Metric: ${metricDefinition(applied, metric)}`);
    for (const note of scene.notes) {
        addProvenanceLine(note);
    }
    addProvenanceLine(`Masked values: ${formatMaskSummary(applied)}.`);
    const completeMask = fullyMaskedMetricExplanation(applied, metric);
    if (completeMask) {
        addProvenanceLine(completeMask);
    }

    const minHeight =
        options.minHeight !== undefined && Number.isFinite(options.minHeight) && options.minHeight > 0 ? options.minHeight : 0;
    const computedHeight = Math.ceil(cursor + padding);
    const totalHeight = Math.min(Math.max(computedHeight, Math.ceil(minHeight)), REFERENCE_EXPORT_MAX_HEIGHT);
    const chartYCoord = formatSvgCoord(chartY);
    const chartTransform = chartYCoord !== undefined ? `translate(0 ${chartYCoord})` : undefined;
    const overlayPrimitives = scene.primitives.filter((primitive) => primitive.panel === 'overlay');
    const metricPrimitives = scene.primitives.filter((primitive) => primitive.panel === 'metric');
    const exportOffsetParts: string[] = [];
    if (scene.xOffsetLabel) {
        exportOffsetParts.push(`X axis offset ${scene.xOffsetLabel}.`);
    }
    if (scene.overlay.offsetLabel) {
        exportOffsetParts.push(`Overlay y-axis offset ${scene.overlay.offsetLabel}.`);
    }
    if (scene.metric.offsetLabel) {
        exportOffsetParts.push(`Metric y-axis offset ${scene.metric.offsetLabel}.`);
    }
    const exportBanner = [...exportOffsetParts, ...scene.notes].join(' ');
    const ariaLabel = `Reference comparison figure: ${reference.source.label} vs ${calculation.source.label}. ${metricHeading(applied, metric)}${axisOffsetSuffix(scene.metric.offsetLabel)}. ${rowCount} rows. ${formatMaskSummary(applied)}.${exportBanner ? ` ${exportBanner}` : ''}`;
    const fontFamily = palette.fontFamily;

    return [
        `<svg xmlns="${SVG_NS}" width="${width}" height="${totalHeight}" viewBox="0 0 ${width} ${totalHeight}" role="img" aria-label="${escapeXmlAttr(ariaLabel)}" class="nuke-reference-export-svg" font-family="${escapeXmlAttr(fontFamily)}">`,
        `<rect x="0" y="0" width="${width}" height="${totalHeight}" fill="${palette.background}" />`,
        `<g class="nuke-reference-export-header">`,
        ...headerLines.map((line) => serializeExportText(line, palette)).filter((line) => line.length > 0),
        `</g>`,
        `<g class="nuke-reference-export-legend">`,
        ...legendSwatches,
        ...legendTexts.map((line) => serializeExportText(line, palette)).filter((line) => line.length > 0),
        `</g>`,
        chartTransform !== undefined
            ? `<g class="nuke-reference-overlay" transform="${chartTransform}">`
            : `<g class="nuke-reference-overlay">`,
        ...overlayPrimitives.map((primitive) => serializeScenePrimitive(primitive, palette)).filter((line) => line.length > 0),
        `</g>`,
        chartTransform !== undefined
            ? `<g class="nuke-reference-metric-plot" transform="${chartTransform}">`
            : `<g class="nuke-reference-metric-plot">`,
        ...metricPrimitives.map((primitive) => serializeScenePrimitive(primitive, palette)).filter((line) => line.length > 0),
        `</g>`,
        `<g class="nuke-reference-provenance">`,
        ...provenanceLines.map((line) => serializeExportText(line, palette)).filter((line) => line.length > 0),
        `</g>`,
        `</svg>`
    ].join('\n');
}

// ---------------------------------------------------------------------------
// Explicit browser downloads
// ---------------------------------------------------------------------------

export interface ReferenceExportResult {
    readonly ok: boolean;
    readonly filename?: string;
    readonly message: string;
    readonly cancelled?: boolean;
}

export interface ReferencePngExportOptions {
    readonly width?: number;
    readonly height?: number;
    readonly theme?: 'light' | 'dark' | 'auto';
    readonly measureText?: ReferenceTextMeasure;
    /** Abort queued exports when the host invalidates the applied result. */
    readonly signal?: AbortSignal;
    /** Synchronous host validity check evaluated before starting and around awaits/download. */
    readonly isStillValid?: () => boolean;
}

/**
 * True only when mounted, the abort signal is live and any supplied host guard
 * confirms the frozen applied result is still current. Guard errors fail closed.
 */
export function referenceExportAllowed(guard: (() => boolean) | undefined, signal?: AbortSignal, mounted = true): boolean {
    if (!mounted) {
        return false;
    }
    if (signal) {
        try {
            if (signal.aborted) {
                return false;
            }
        } catch {
            return false;
        }
    }
    if (guard) {
        try {
            return guard() === true;
        } catch {
            return false;
        }
    }
    return true;
}

function boundedFailure(message: string): ReferenceExportResult {
    return { ok: false, message: message.length > 220 ? `${message.slice(0, 217)}...` : message };
}

function referenceExportCancelled(options: ReferencePngExportOptions): boolean {
    return !referenceExportAllowed(options.isStillValid, options.signal, true);
}

function cancelledReferenceExportFailure(): ReferenceExportResult {
    return {
        ok: false,
        cancelled: true,
        message: 'Reference figure export aborted because the displayed result is no longer current.'
    };
}

function revokeObjectUrl(url: string): void {
    try {
        URL.revokeObjectURL(url);
    } catch {
        // URL cleanup is best effort after an explicit download.
    }
}

function triggerBlobDownload(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    try {
        anchor.href = url;
        anchor.download = filename;
        anchor.rel = 'noopener';
        anchor.style.display = 'none';
        document.body.appendChild(anchor);
        anchor.click();
    } finally {
        anchor.remove();
        if (typeof setTimeout === 'function') {
            setTimeout(() => revokeObjectUrl(url), 1_000);
        } else {
            revokeObjectUrl(url);
        }
    }
}

/** Explicit CSV download; pure builder stays available for tests and hosts. */
export function downloadReferenceCsv(applied: Applied): ReferenceExportResult {
    if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined' || !document.body) {
        return boundedFailure('CSV export is unavailable in this environment.');
    }
    try {
        const filename = referenceCsvFilename(applied);
        const text = buildReferenceCsv(applied);
        const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
        triggerBlobDownload(blob, filename);
        return { ok: true, filename, message: `Exported ${filename}.` };
    } catch {
        return boundedFailure('CSV export failed; the applied rows remain available in the panel.');
    }
}

let referencePngExportInFlight = false;

function createDomTextMeasure(container: HTMLElement, fontFamily: string): ReferenceTextMeasure {
    const measureSvg = document.createElementNS(SVG_NS, 'svg');
    measureSvg.setAttribute('width', '1');
    measureSvg.setAttribute('height', '1');
    measureSvg.style.position = 'absolute';
    measureSvg.style.visibility = 'hidden';
    measureSvg.style.pointerEvents = 'none';
    measureSvg.setAttribute('aria-hidden', 'true');
    const measureText = document.createElementNS(SVG_NS, 'text');
    measureText.style.fontFamily = fontFamily;
    measureSvg.appendChild(measureText);
    container.appendChild(measureSvg);
    return (text: string, fontSize: number, fontWeight = 400): number => {
        measureText.textContent = text;
        measureText.setAttribute('font-size', String(fontSize));
        measureText.setAttribute('font-weight', String(fontWeight));
        try {
            if (typeof measureText.getComputedTextLength === 'function') {
                const length = measureText.getComputedTextLength();
                if (Number.isFinite(length) && length >= 0) {
                    return length;
                }
            }
        } catch {
            // Fall through to bounding-box and estimated measurements.
        }
        try {
            if (typeof measureText.getBBox === 'function') {
                const box = measureText.getBBox();
                if (box && Number.isFinite(box.width) && box.width >= 0) {
                    return box.width;
                }
            }
        } catch {
            // Fall back to deterministic estimation.
        }
        return estimateReferenceTextWidth(text, fontSize, fontWeight);
    };
}

/** Render the frozen applied figure to PNG and download it on an explicit click. */
export async function exportReferencePng(
    applied: Applied,
    metric: Metric,
    options: ReferencePngExportOptions = {}
): Promise<ReferenceExportResult> {
    const safeOptions: ReferencePngExportOptions = options && typeof options === 'object' ? options : {};
    if (referenceExportCancelled(safeOptions)) {
        return cancelledReferenceExportFailure();
    }
    const requestedWidth = safeOptions.width ?? REFERENCE_EXPORT_WIDTH;
    if (!Number.isFinite(requestedWidth) || requestedWidth <= 0) {
        return boundedFailure('Reference figure export failed because the figure width must be positive.');
    }
    if (safeOptions.height !== undefined && (!Number.isFinite(safeOptions.height) || safeOptions.height <= 0)) {
        return boundedFailure('Reference figure export failed because the figure height must be positive.');
    }
    if (
        typeof document === 'undefined' ||
        typeof Image === 'undefined' ||
        typeof URL === 'undefined' ||
        typeof XMLSerializer === 'undefined' ||
        typeof Blob === 'undefined'
    ) {
        return boundedFailure('Reference figure export is unavailable in this environment.');
    }
    if (referencePngExportInFlight) {
        return boundedFailure('A reference figure export is already in progress.');
    }
    referencePngExportInFlight = true;
    let container: HTMLDivElement | undefined;
    let svgUrl: string | undefined;
    try {
        if (referenceExportCancelled(safeOptions)) {
            return cancelledReferenceExportFailure();
        }
        if (!document.body) {
            return boundedFailure('Reference figure export failed because the document is not ready.');
        }
        const width = Math.max(MIN_SCENE_WIDTH, Math.floor(requestedWidth));
        const theme = resolveReferenceTheme(safeOptions.theme ?? 'auto');
        const palette = referencePalette(theme);
        container = document.createElement('div');
        container.className = 'nuke-reference-export-offscreen';
        container.style.cssText = `position:fixed;left:-10000px;top:0;width:${width}px;height:1px;overflow:visible;pointer-events:none;opacity:0;`;
        container.setAttribute('aria-hidden', 'true');
        document.body.appendChild(container);
        if (referenceExportCancelled(safeOptions)) {
            return cancelledReferenceExportFailure();
        }
        const measure = safeOptions.measureText ?? createDomTextMeasure(container, palette.fontFamily);
        const svgString = buildReferenceFigureSvg(applied, metric, {
            width,
            theme,
            measureText: measure,
            ...(safeOptions.height !== undefined ? { minHeight: safeOptions.height } : {})
        });
        container.insertAdjacentHTML('beforeend', svgString);
        if (referenceExportCancelled(safeOptions)) {
            return cancelledReferenceExportFailure();
        }
        const svg = container.querySelector('svg.nuke-reference-export-svg') as SVGSVGElement | null;
        if (!svg) {
            return boundedFailure('Reference figure export failed because the figure could not be built.');
        }
        const attributeWidth = Number(svg.getAttribute('width'));
        const attributeHeightEarly = Number(svg.getAttribute('height'));
        if (Number.isFinite(attributeWidth) && attributeWidth > 0 && Number.isFinite(attributeHeightEarly) && attributeHeightEarly > 0) {
            svg.style.display = 'block';
            svg.style.width = `${attributeWidth}px`;
            svg.style.height = `${attributeHeightEarly}px`;
        }
        const rect = typeof svg.getBoundingClientRect === 'function' ? svg.getBoundingClientRect() : undefined;
        const viewBox = svg.viewBox && svg.viewBox.baseVal ? svg.viewBox.baseVal : undefined;
        const measuredWidth = rect ? rect.width : 0;
        const measuredHeight = rect ? rect.height : viewBox ? viewBox.height : 0;
        if (!(measuredWidth > 0) || !(measuredHeight > 0) || !viewBox || !(viewBox.width > 0) || !(viewBox.height > 0)) {
            return boundedFailure('Reference figure export failed because the rendered figure has zero size.');
        }
        const attributeHeight = Number(svg.getAttribute('height'));
        const exportHeight = Number.isFinite(attributeHeight) && attributeHeight > 0 ? attributeHeight : viewBox.height;
        if (referenceExportCancelled(safeOptions)) {
            return cancelledReferenceExportFailure();
        }
        const filename = referencePngFilename(applied, metric);
        const exportable = buildExportableChartSvg(svg, {
            width,
            height: exportHeight,
            title: filename.replace(/\.png$/i, ''),
            includeTitle: false,
            background: palette.background
        });
        const serialized = new XMLSerializer().serializeToString(exportable);
        if (referenceExportCancelled(safeOptions)) {
            return cancelledReferenceExportFailure();
        }
        const svgBlob = new Blob([serialized], { type: 'image/svg+xml;charset=utf-8' });
        svgUrl = URL.createObjectURL(svgBlob);
        const scale = Math.min(2, 2400 / Math.max(width, exportHeight));
        const renderScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(width * renderScale));
        canvas.height = Math.max(1, Math.round(exportHeight * renderScale));
        const context = canvas.getContext('2d');
        if (!context) {
            return boundedFailure('Reference figure export could not create a drawing surface.');
        }
        context.fillStyle = palette.background;
        context.fillRect(0, 0, canvas.width, canvas.height);
        const image = new Image();
        if (!svgUrl) {
            return boundedFailure('Reference figure export could not prepare the image.');
        }
        if (referenceExportCancelled(safeOptions)) {
            return cancelledReferenceExportFailure();
        }
        await new Promise<void>((resolve, reject) => {
            let timeoutId: ReturnType<typeof setTimeout> | undefined;
            let abortListener: (() => void) | undefined;
            const signal = safeOptions.signal;
            const cleanup = (): void => {
                if (timeoutId !== undefined) {
                    clearTimeout(timeoutId);
                }
                image.onload = null;
                image.onerror = null;
                if (signal && abortListener) {
                    try {
                        signal.removeEventListener('abort', abortListener);
                    } catch {
                        // Best-effort listener cleanup for synthetic signals.
                    }
                }
            };
            abortListener = () => {
                cleanup();
                reject(new Error('aborted'));
            };
            if (signal) {
                try {
                    if (signal.aborted) {
                        cleanup();
                        reject(new Error('aborted'));
                        return;
                    }
                    if (typeof signal.addEventListener === 'function') {
                        signal.addEventListener('abort', abortListener, { once: true });
                    }
                } catch {
                    cleanup();
                    reject(new Error('aborted'));
                    return;
                }
            }
            if (typeof setTimeout === 'function') {
                timeoutId = setTimeout(() => {
                    cleanup();
                    reject(new Error('timeout'));
                }, 15_000);
            }
            image.onload = () => {
                cleanup();
                resolve();
            };
            image.onerror = () => {
                cleanup();
                reject(new Error('rasterization failed'));
            };
            image.src = svgUrl as string;
        });
        if (referenceExportCancelled(safeOptions)) {
            return cancelledReferenceExportFailure();
        }
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        if (referenceExportCancelled(safeOptions)) {
            return cancelledReferenceExportFailure();
        }
        const blob = await new Promise<Blob | null>((resolve) => {
            let settled = false;
            let abortListener: (() => void) | undefined;
            const signal = safeOptions.signal;
            const cleanup = (): void => {
                if (signal && abortListener) {
                    try {
                        signal.removeEventListener('abort', abortListener);
                    } catch {
                        // Best-effort listener cleanup for synthetic signals.
                    }
                }
            };
            const finish = (value: Blob | null): void => {
                if (settled) {
                    return;
                }
                settled = true;
                cleanup();
                resolve(value);
            };
            abortListener = () => finish(null);
            if (signal) {
                try {
                    if (signal.aborted) {
                        finish(null);
                        return;
                    }
                    if (typeof signal.addEventListener === 'function') {
                        signal.addEventListener('abort', abortListener, { once: true });
                    }
                } catch {
                    finish(null);
                    return;
                }
            }
            canvas.toBlob(finish, 'image/png');
        });
        if (referenceExportCancelled(safeOptions)) {
            return cancelledReferenceExportFailure();
        }
        if (!blob) {
            return boundedFailure('Reference figure export could not encode a PNG.');
        }
        if (referenceExportCancelled(safeOptions)) {
            return cancelledReferenceExportFailure();
        }
        triggerBlobDownload(blob, filename);
        return { ok: true, filename, message: `Exported ${filename}.` };
    } catch {
        if (referenceExportCancelled(safeOptions)) {
            return cancelledReferenceExportFailure();
        }
        return boundedFailure('Reference figure export failed; the applied result remains available in the panel.');
    } finally {
        referencePngExportInFlight = false;
        if (container && container.parentNode) {
            container.parentNode.removeChild(container);
        }
        if (svgUrl) {
            revokeObjectUrl(svgUrl);
        }
    }
}
