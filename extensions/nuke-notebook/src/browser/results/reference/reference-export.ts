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
    AppliedGroup,
    AppliedMember,
    CalculationSeries,
    Evidence,
    MaskReason,
    Meaning,
    Metric,
    PlotView,
    ReferenceSeries,
    Row,
    Sampling,
    Scale,
    Source,
    SpectralDeclaration,
    UncertaintyType
} from './reference-types';
import { SPECTRAL_DECLARATION_LABELS, UNCERTAINTY_TYPE_LABELS } from './reference-types';

import {
    collectPlotViewSamples,
    defaultPlotView,
    hasDrawableUncertainty,
    hasSuppliedUncertainty,
    planAxis,
    scaleLabel,
    validatePlotViewScales
} from './reference-scale';
import type {
    AxisPlanOk,
    PlanAxisViewport,
    PlotScaleSamples,
    PlotViewScaleChange,
    PlotViewScaleValidation,
    ScaleRefusal,
    ScaleSample
} from './reference-scale';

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
    readonly uncertaintyCalculation: string;
    readonly calculation2: string;
    readonly calculation3: string;
    readonly uncertaintyCalculation2: string;
    readonly uncertaintyCalculation3: string;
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
    uncertaintyCalculation: '#af4c10',
    calculation2: '#7b3f9e',
    calculation3: '#1f7a4d',
    uncertaintyCalculation2: '#7b3f9e',
    uncertaintyCalculation3: '#1f7a4d',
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
    uncertaintyCalculation: '#ffad70',
    calculation2: '#d6a3ff',
    calculation3: '#7fe0b0',
    uncertaintyCalculation2: '#d6a3ff',
    uncertaintyCalculation3: '#7fe0b0',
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
// Frozen group model (one reference, one to three calculations)
// ---------------------------------------------------------------------------

export type ReferenceMemberMarkerShape = 'square' | 'diamond' | 'triangle';
export type ReferenceMarkerShape = 'circle' | ReferenceMemberMarkerShape;

export const REFERENCE_MEMBER_DASHES = ['6 3', '2 4', '8 2 2 2'] as const;
export const REFERENCE_MEMBER_UNCERTAINTY_DASHES = ['2 2', '4 2', '1 3'] as const;
export const REFERENCE_MEMBER_UNCERTAINTY_CAP_DASHES = ['1 1', '2 1', '3 1'] as const;
export const REFERENCE_MEMBER_SHAPES: readonly ReferenceMemberMarkerShape[] = ['square', 'diamond', 'triangle'];

export interface ReferenceGroupMemberView {
    /** Private member id used only for state keys; never rendered in visible labels. */
    readonly id: string;
    /** 1-based calculation ordinal in applied member order. */
    readonly ordinal: number;
    readonly sourceLabel: string;
    /** Unique user-facing calculation name (sanitized source label or legacy "Calculation"). */
    readonly displayLabel: string;
    readonly run?: string;
    readonly calculation: CalculationSeries;
    readonly applied: Applied;
    readonly member?: AppliedMember;
    readonly visible: boolean;
    readonly active: boolean;
    readonly markerShape: ReferenceMemberMarkerShape;
    readonly dash: string;
    readonly uncertaintyDash: string;
    readonly uncertaintyCapDash: string;
    readonly seriesClassModifier: string;
    readonly uncertaintyClassModifier: string;
}

export interface ReferenceGroupModel {
    readonly grouped: boolean;
    readonly multiMember: boolean;
    readonly reference: ReferenceSeries;
    readonly referenceLabel: string;
    readonly referenceVisible: boolean;
    readonly members: readonly ReferenceGroupMemberView[];
    readonly activeMember: ReferenceGroupMemberView;
    readonly visibleMembers: readonly ReferenceGroupMemberView[];
    readonly hiddenMembers: readonly ReferenceGroupMemberView[];
    readonly hiddenCount: number;
    readonly view: PlotView;
    readonly activeApplied: Applied;
    readonly revision: number;
    readonly group?: AppliedGroup;
}

function pairForGroupMember(group: AppliedGroup, member: AppliedMember, appliedFallback?: Applied): Applied {
    if (
        appliedFallback &&
        group.members.length === 1 &&
        appliedFallback.reference === group.reference &&
        appliedFallback.calculation === member.calculation &&
        appliedFallback.rows === member.rows
    ) {
        return appliedFallback;
    }
    return {
        reference: group.reference,
        calculation: member.calculation,
        rows: member.rows,
        revision: group.revision,
        mappingSummary: [...group.referenceMapping, ...member.mapping],
        transformations: {
            reference: group.referenceTransformations,
            calculation: member.transformations
        },
        draftFingerprint: group.draftFingerprint
    };
}

function sanitizedMemberSourceLabel(member: AppliedMember, ordinal: number): string {
    const label = sanitizeReferenceDisplayText(member.calculation.source.label).trim();
    return label.length > 0 ? label : `Calculation ${ordinal}`;
}

function uniqueMemberDisplayLabels(members: readonly AppliedMember[], multiMember: boolean): string[] {
    if (!multiMember) {
        return members.map(() => 'Calculation');
    }
    const bases = members.map((member, index) => sanitizedMemberSourceLabel(member, index + 1));
    const counts = new Map<string, number>();
    for (const base of bases) {
        counts.set(base, (counts.get(base) ?? 0) + 1);
    }
    return bases.map((base, index) => {
        const ordinal = index + 1;
        const needsSuffix = (counts.get(base) ?? 0) > 1 || base.toLowerCase() === 'reference';
        return needsSuffix ? `${base} (${ordinal})` : base;
    });
}

function memberViewFor(
    group: AppliedGroup | undefined,
    applied: Applied,
    metric: Metric,
    view: PlotView,
    options: {
        readonly grouped: boolean;
        readonly multiMember: boolean;
        readonly activeId: string;
        readonly visibleIds: ReadonlySet<string>;
        readonly legacyCalculationVisible?: boolean;
    }
): ReferenceGroupMemberView[] {
    const sourceMembers: readonly AppliedMember[] = group
        ? group.members
        : [
              {
                  slotId: 'calculation',
                  calculation: applied.calculation,
                  rows: applied.rows,
                  mapping: applied.mappingSummary.slice(1),
                  transformations: applied.transformations.calculation
              }
          ];
    const labels = group ? uniqueMemberDisplayLabels(group.members, options.multiMember) : ['Calculation'];
    return sourceMembers.map((member, index) => {
        const ordinal = index + 1;
        const id = group ? member.slotId : 'calculation';
        const pair = group ? pairForGroupMember(group, member, applied) : applied;
        const shape = REFERENCE_MEMBER_SHAPES[(ordinal - 1) % REFERENCE_MEMBER_SHAPES.length];
        const dash = REFERENCE_MEMBER_DASHES[(ordinal - 1) % REFERENCE_MEMBER_DASHES.length];
        const uncertaintyDash = REFERENCE_MEMBER_UNCERTAINTY_DASHES[(ordinal - 1) % REFERENCE_MEMBER_UNCERTAINTY_DASHES.length];
        const uncertaintyCapDash = REFERENCE_MEMBER_UNCERTAINTY_CAP_DASHES[(ordinal - 1) % REFERENCE_MEMBER_UNCERTAINTY_CAP_DASHES.length];
        const visible = group ? options.visibleIds.has(id) : options.legacyCalculationVisible === true;
        const source = member.calculation.source;
        const run = source.kind === 'pin' || source.kind === 'output' ? source.run : undefined;
        return {
            id,
            ordinal,
            sourceLabel: sanitizedMemberSourceLabel(member, ordinal),
            displayLabel: labels[index] ?? `Calculation ${ordinal}`,
            ...(run !== undefined ? { run } : {}),
            calculation: member.calculation,
            applied: pair,
            ...(group ? { member } : {}),
            visible,
            active: options.activeId === id,
            markerShape: shape,
            dash,
            uncertaintyDash,
            uncertaintyCapDash,
            seriesClassModifier: ordinal > 1 ? ` nuke-reference-series-calculation-${ordinal}` : '',
            uncertaintyClassModifier: ordinal > 1 ? ` nuke-reference-uncertainty-calculation-${ordinal}` : ''
        };
    });
}

function defaultGroupPlotView(applied: Applied, metric: Metric, group: AppliedGroup): PlotView {
    const memberIds = group.members.map((member) => member.slotId);
    return {
        metric,
        x: { kind: 'linear' },
        overlay: { kind: 'linear' },
        derived: { kind: 'linear' },
        activeId: memberIds[0] ?? 'calculation',
        visibleIds: memberIds,
        uncertaintyIds: hasSuppliedUncertainty(group.reference) ? ['reference'] : []
    };
}

export function defaultReferenceFigureView(applied: Applied, metric: Metric, group?: AppliedGroup): PlotView {
    return group ? defaultGroupPlotView(applied, metric, group) : defaultPlotView(applied, metric);
}

function validGroupScale(scale: unknown): Scale | undefined {
    if (!scale || typeof scale !== 'object') {
        return undefined;
    }
    const record = scale as Record<string, unknown>;
    if (record['kind'] === 'linear' || record['kind'] === 'log10') {
        return { kind: record['kind'] };
    }
    if (
        record['kind'] === 'symlog' &&
        typeof record['constant'] === 'number' &&
        Number.isFinite(record['constant']) &&
        record['constant'] > 0
    ) {
        return { kind: 'symlog', constant: record['constant'] };
    }
    return undefined;
}

function normalizeGroupViewStructure(
    rawView: PlotView | undefined,
    applied: Applied,
    metric: Metric,
    group: AppliedGroup
): { readonly view: PlotView; readonly notes: readonly string[] } {
    const base = defaultGroupPlotView(applied, metric, group);
    const input = rawView && typeof rawView === 'object' ? rawView : base;
    const notes: string[] = [];
    const memberIds = group.members.map((member) => member.slotId);
    const memberIdSet = new Set(memberIds);
    const resolveId = (id: unknown): string | undefined => {
        if (typeof id !== 'string') {
            return undefined;
        }
        if (memberIdSet.has(id)) {
            return id;
        }
        if (memberIds.length === 1 && id === 'calculation') {
            return memberIds[0];
        }
        return undefined;
    };
    let activeId = resolveId(input.activeId);
    if (activeId === undefined) {
        const firstVisible = Array.isArray(input.visibleIds)
            ? input.visibleIds.map(resolveId).find((id): id is string => id !== undefined)
            : undefined;
        activeId = firstVisible ?? memberIds[0];
        notes.push('Replaced an invalid active calculation with a visible calculation.');
    }
    const visible: string[] = [];
    let invalidVisible = false;
    if (Array.isArray(input.visibleIds)) {
        for (const raw of input.visibleIds) {
            if (raw === 'reference') {
                continue;
            }
            const resolved = resolveId(raw);
            if (resolved === undefined) {
                if (typeof raw !== 'string' || (memberIds.length > 1 && raw !== 'reference')) {
                    invalidVisible = true;
                }
                continue;
            }
            if (!visible.includes(resolved)) {
                visible.push(resolved);
            }
        }
    } else {
        invalidVisible = true;
    }
    if (visible.length === 0) {
        visible.push(activeId);
        notes.push('Kept at least one calculation visible.');
    }
    if (!visible.includes(activeId)) {
        visible.push(activeId);
        notes.push('Added the active calculation to the visible calculations.');
    }
    if (invalidVisible) {
        notes.push('Removed an invalid visible calculation selection.');
    }
    const uncertaintySupplied = new Set<string>();
    if (hasSuppliedUncertainty(group.reference)) {
        uncertaintySupplied.add('reference');
    }
    for (const member of group.members) {
        if (hasSuppliedUncertainty(member.calculation)) {
            uncertaintySupplied.add(member.slotId);
        }
    }
    const uncertaintyIds: string[] = [];
    let removedUnavailable = false;
    if (Array.isArray(input.uncertaintyIds)) {
        for (const raw of input.uncertaintyIds) {
            const resolved = raw === 'reference' ? 'reference' : resolveId(raw);
            if (resolved === undefined) {
                continue;
            }
            if (!uncertaintySupplied.has(resolved)) {
                removedUnavailable = true;
                continue;
            }
            if (!uncertaintyIds.includes(resolved)) {
                uncertaintyIds.push(resolved);
            }
        }
    }
    if (removedUnavailable) {
        notes.push('Removed uncertainty bars that have no supplied absolute standard uncertainty.');
    }
    const x = validGroupScale(input.x) ?? { kind: 'linear' as const };
    const overlay = validGroupScale(input.overlay) ?? { kind: 'linear' as const };
    const derived = validGroupScale(input.derived) ?? { kind: 'linear' as const };
    if (!validGroupScale(input.x) || !validGroupScale(input.overlay) || !validGroupScale(input.derived)) {
        notes.push('Reset an invalid axis scale to linear.');
    }
    return {
        view: {
            metric,
            x,
            overlay,
            derived,
            activeId,
            visibleIds: visible,
            uncertaintyIds
        },
        notes
    };
}

export function collectReferenceGroupScaleSamples(
    applied: Applied,
    metric: Metric,
    group: AppliedGroup | undefined,
    view?: Pick<PlotView, 'visibleIds' | 'uncertaintyIds'> | null
): PlotScaleSamples {
    if (!group) {
        return collectPlotViewSamples(applied, metric, view ?? undefined);
    }
    const ids = new Set<string>();
    if (Array.isArray(view?.uncertaintyIds)) {
        for (const id of view.uncertaintyIds) {
            if (id === 'reference') {
                ids.add('reference');
            } else if (group.members.length === 1 && id === 'calculation') {
                ids.add(group.members[0].slotId);
            } else {
                ids.add(id);
            }
        }
    } else if (hasSuppliedUncertainty(group.reference)) {
        ids.add('reference');
    }
    const x: ScaleSample[] = [];
    const overlay: ScaleSample[] = [];
    const derived: ScaleSample[] = [];
    const reference = group.reference;
    const grid = reference.grid;
    const rowCount = Math.min(reference.values.length, grid.kind === 'bins' ? Math.min(grid.low.length, grid.high.length) : grid.x.length);
    for (let index = 0; index < rowCount; index += 1) {
        const row = index + 1;
        if (grid.kind === 'points') {
            x.push({ value: grid.x[index], series: 'coordinate', row, role: 'coordinate' });
        } else {
            x.push({ value: grid.low[index], series: 'coordinate', row, role: 'lower-bound' });
            x.push({ value: grid.high[index], series: 'coordinate', row, role: 'upper-bound' });
        }
    }
    const appendSeries = (
        seriesLabel: string,
        values: readonly number[],
        uncertainty: readonly number[] | undefined,
        barsSelected: boolean,
        metricEntries?: readonly Row[]
    ): void => {
        for (let index = 0; index < rowCount; index += 1) {
            const row = index + 1;
            const value = values[index];
            if (value !== undefined) {
                overlay.push({ value, series: seriesLabel, row, role: 'value' });
                if (barsSelected && uncertainty !== undefined) {
                    const magnitude = Math.abs(uncertainty[index]);
                    overlay.push({ value: value - magnitude, series: seriesLabel, row, role: 'lower-endpoint' });
                    overlay.push({ value: value + magnitude, series: seriesLabel, row, role: 'upper-endpoint' });
                }
            }
            if (metricEntries) {
                const entry = metricEntries[index]?.[metric];
                if (entry && entry.value !== null && Number.isFinite(entry.value) && entry.reason === undefined) {
                    derived.push({ value: entry.value, series: seriesLabel, row, role: 'metric' });
                }
            }
        }
    };
    appendSeries('reference', reference.values, reference.absoluteStandardUncertainty, ids.has('reference'));
    for (let index = 0; index < group.members.length; index += 1) {
        const member = group.members[index];
        const ordinal = index + 1;
        const sourceMember = index === 0 ? group.members[0] : member;
        appendSeries(
            `calculation-${ordinal}`,
            sourceMember.calculation.values,
            sourceMember.calculation.absoluteStandardUncertainty,
            ids.has(member.slotId),
            member.rows
        );
    }
    return { x, overlay, derived };
}

export function validateReferenceGroupScales(
    view: Pick<PlotView, 'x' | 'overlay' | 'derived'>,
    applied: Applied,
    metric: Metric,
    group?: AppliedGroup
): PlotViewScaleValidation {
    const samples = collectReferenceGroupScaleSamples(applied, metric, group, view as PlotView);
    return validatePlotViewScales({ x: view.x, overlay: view.overlay, derived: view.derived }, samples);
}

export function normalizeReferenceGroupView(
    rawView: PlotView | undefined,
    applied: Applied,
    metric: Metric,
    group: AppliedGroup
): { readonly view: PlotView; readonly notes: readonly string[] } {
    const structural = normalizeGroupViewStructure(rawView, applied, metric, group);
    const validation = validateReferenceGroupScales(structural.view, applied, metric, group);
    if (validation.ok) {
        return structural;
    }
    const resetAxes = new Set(validation.refusals.map((entry) => entry.axis));
    const notes = [...structural.notes];
    for (const refusal of validation.refusals) {
        notes.push(
            `${refusal.message} Reset ${refusal.axis === 'x' ? 'X' : refusal.axis === 'overlay' ? 'overlay Y' : 'metric Y'} axis to linear.`
        );
    }
    return {
        view: {
            ...structural.view,
            ...(resetAxes.has('x') ? { x: { kind: 'linear' as const } } : {}),
            ...(resetAxes.has('overlay') ? { overlay: { kind: 'linear' as const } } : {}),
            ...(resetAxes.has('derived') ? { derived: { kind: 'linear' as const } } : {})
        },
        notes
    };
}

export function applyReferenceGroupScaleChange(
    current: PlotView,
    axis: 'x' | 'overlay' | 'derived',
    nextScale: Scale,
    applied: Applied,
    metric: Metric,
    group?: AppliedGroup
): PlotViewScaleChange {
    const proposed: PlotView = { ...current, [axis]: nextScale };
    const validation = validateReferenceGroupScales(proposed, applied, metric, group);
    if (!validation.ok) {
        return { ok: false, view: current, ...(validation.first ? { refusal: validation.first } : {}) };
    }
    return { ok: true, view: proposed };
}

export interface ReferenceGroupUncertaintyOverlap {
    readonly displayedIds: readonly string[];
    readonly overlappingRows: number;
    readonly bothDisplayed: boolean;
}

export function summarizeReferenceGroupUncertaintyOverlap(
    applied: Applied,
    group: AppliedGroup | undefined,
    view: Pick<PlotView, 'visibleIds' | 'uncertaintyIds'>
): ReferenceGroupUncertaintyOverlap {
    if (!group) {
        const states = resolveReferenceUncertaintyDisplayState(applied, view);
        const refState = states.reference;
        const calcState = states.calculation;
        const rowCount = Math.min(applied.reference.values.length, applied.calculation.values.length, applied.rows.length);
        let referenceRows = 0;
        let calculationRows = 0;
        let overlappingRows = 0;
        for (let index = 0; index < rowCount; index += 1) {
            const refU = applied.reference.absoluteStandardUncertainty?.[index];
            const calcU = applied.calculation.absoluteStandardUncertainty?.[index];
            const refPositive = refState.drawn && typeof refU === 'number' && Number.isFinite(refU) && refU > 0;
            const calcPositive = calcState.drawn && typeof calcU === 'number' && Number.isFinite(calcU) && calcU > 0;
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
            displayedIds: [...(refState.drawn ? ['reference'] : []), ...(calcState.drawn ? ['calculation'] : [])],
            overlappingRows,
            bothDisplayed: refState.drawn && calcState.drawn && referenceRows > 0 && calculationRows > 0
        };
    }
    const memberIds = new Set(group.members.map((member) => member.slotId));
    const visibleSlots = new Set(
        view.visibleIds
            .map((id) => (group.members.length === 1 && id === 'calculation' ? group.members[0].slotId : id))
            .filter((id) => memberIds.has(id))
    );
    const selectedIds = new Set(
        view.uncertaintyIds.map((id) => (group.members.length === 1 && id === 'calculation' ? group.members[0].slotId : id))
    );
    const refState = resolveReferenceUncertaintySeriesState(group.reference, {
        visible: true,
        selected: selectedIds.has('reference')
    });
    const memberStates = group.members.map((member) => ({
        member,
        state: resolveReferenceUncertaintySeriesState(member.calculation, {
            visible: visibleSlots.has(member.slotId),
            selected: selectedIds.has(member.slotId)
        })
    }));
    const displayedIds: string[] = [];
    if (refState.drawn) {
        displayedIds.push('reference');
    }
    for (const entry of memberStates) {
        if (entry.state.drawn) {
            displayedIds.push(entry.member.slotId);
        }
    }
    const rowCount = group.reference.values.length;
    let overlappingRows = 0;
    for (let index = 0; index < rowCount; index += 1) {
        let count = 0;
        if (refState.drawn) {
            const u = group.reference.absoluteStandardUncertainty?.[index];
            if (typeof u === 'number' && Number.isFinite(u) && u > 0) {
                count += 1;
            }
        }
        for (const entry of memberStates) {
            if (!entry.state.drawn) {
                continue;
            }
            const u = entry.member.calculation.absoluteStandardUncertainty?.[index];
            if (typeof u === 'number' && Number.isFinite(u) && u > 0) {
                count += 1;
            }
        }
        if (count >= 2) {
            overlappingRows += 1;
        }
    }
    return { displayedIds, overlappingRows, bothDisplayed: displayedIds.length >= 2 };
}

export function resolveReferenceGroupModel(
    applied: Applied,
    view: PlotView | undefined,
    group: AppliedGroup | undefined,
    metric: Metric
): ReferenceGroupModel {
    if (!group) {
        const normalizedView = normalizeSceneView(applied, metric, view);
        const referenceVisible = normalizedView.visibleIds.includes('reference');
        const members = memberViewFor(undefined, applied, metric, normalizedView, {
            grouped: false,
            multiMember: false,
            activeId: 'calculation',
            visibleIds: new Set(),
            legacyCalculationVisible: normalizedView.visibleIds.includes('calculation')
        });
        return {
            grouped: false,
            multiMember: false,
            reference: applied.reference,
            referenceLabel: applied.reference.source.label,
            referenceVisible,
            members,
            activeMember: members[0],
            visibleMembers: members[0].visible ? members : [],
            hiddenMembers: members[0].visible ? [] : [members[0]],
            hiddenCount: members[0].visible ? 0 : 1,
            view: normalizedView,
            activeApplied: applied,
            revision: applied.revision
        };
    }
    const multiMember = group.members.length > 1;
    const structural = normalizeGroupViewStructure(view, applied, metric, group);
    const visibleSet = new Set(structural.view.visibleIds);
    const members = memberViewFor(group, applied, metric, structural.view, {
        grouped: true,
        multiMember,
        activeId: structural.view.activeId,
        visibleIds: visibleSet
    });
    const activeMember = members.find((member) => member.id === structural.view.activeId) ?? members[0];
    const visibleMembers = members.filter((member) => member.visible);
    const hiddenMembers = members.filter((member) => !member.visible);
    const activeApplied = activeMember.applied;
    return {
        grouped: true,
        multiMember,
        reference: group.reference,
        referenceLabel: group.reference.source.label,
        referenceVisible: true,
        members,
        activeMember,
        visibleMembers,
        hiddenMembers,
        hiddenCount: hiddenMembers.length,
        view: structural.view,
        activeApplied,
        revision: group.revision,
        group
    };
}

export type ReferenceUncertaintyVisualState = 'on' | 'off' | 'hidden' | 'zero' | 'unavailable';

export interface ReferenceUncertaintySeriesState {
    readonly visible: boolean;
    readonly supplied: boolean;
    readonly positive: boolean;
    readonly selected: boolean;
    readonly drawn: boolean;
    readonly state: ReferenceUncertaintyVisualState;
}

export interface ReferenceUncertaintyDisplayState {
    readonly reference: ReferenceUncertaintySeriesState;
    readonly calculation: ReferenceUncertaintySeriesState;
}

/** Resolve one series' uncertainty display state from visibility, selection, supplied data and drawable intervals. */
export function resolveReferenceUncertaintySeriesState(
    series: { readonly absoluteStandardUncertainty?: readonly number[]; readonly values?: readonly number[] },
    options: { readonly visible: boolean; readonly selected: boolean }
): ReferenceUncertaintySeriesState {
    const supplied = hasSuppliedUncertainty(series);
    const positive = hasDrawableUncertainty(series);
    const drawn = options.visible && supplied && options.selected && positive;
    let state: ReferenceUncertaintyVisualState;
    if (!options.visible) {
        state = 'hidden';
    } else if (!supplied) {
        state = 'unavailable';
    } else if (!options.selected) {
        state = 'off';
    } else if (!positive) {
        state = 'zero';
    } else {
        state = 'on';
    }
    return {
        visible: options.visible,
        supplied,
        positive,
        selected: options.selected,
        drawn,
        state
    };
}

/** Resolve reference/calculation uncertainty display states for the single-pair model. */
export function resolveReferenceUncertaintyDisplayState(
    applied: Applied,
    view?: Pick<PlotView, 'visibleIds' | 'uncertaintyIds'>
): ReferenceUncertaintyDisplayState {
    const visibleIds = view && Array.isArray(view.visibleIds) ? view.visibleIds : undefined;
    // Group views carry private member slot ids instead of the single-pair
    // reference/calculation ids. When only unknown ids are present, the
    // reference is always shown and the single calculation is shown iff any
    // slot id is visible; uncertainty selection resolves a non-reference id to
    // the calculation. This keeps single-member group CSV metadata accurate and
    // byte-compatible with the legacy single-pair call shape.
    const legacySlotVisibility =
        visibleIds !== undefined && visibleIds.length > 0 && !visibleIds.some((id) => id === 'reference' || id === 'calculation');
    const referenceVisible = !visibleIds || (legacySlotVisibility ? true : visibleIds.includes('reference'));
    const calculationVisible = !visibleIds || (legacySlotVisibility ? true : visibleIds.includes('calculation'));
    const ids =
        view && Array.isArray(view.uncertaintyIds) ? view.uncertaintyIds : hasSuppliedUncertainty(applied.reference) ? ['reference'] : [];
    const calculationSelected = ids.includes('calculation') || ids.some((id) => id !== 'reference');
    return {
        reference: resolveReferenceUncertaintySeriesState(applied.reference, {
            visible: referenceVisible,
            selected: ids.includes('reference')
        }),
        calculation: resolveReferenceUncertaintySeriesState(applied.calculation, {
            visible: calculationVisible,
            selected: calculationSelected
        })
    };
}

export function referenceUncertaintyStateText(state: ReferenceUncertaintySeriesState): string {
    switch (state.state) {
        case 'on':
            return 'on';
        case 'off':
            return 'off';
        case 'zero':
            return 'supplied zero (no bars drawn)';
        case 'hidden':
            return 'hidden (bars not drawn)';
        case 'unavailable':
        default:
            return 'unavailable (no supplied uncertainty)';
    }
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

function formatSeriesReadout(value: number | undefined, uncertainty: number | undefined, unitSuffix: string): string {
    const safeValue = isFiniteReferenceNumber(value) ? formatReferenceNumber(value) : 'unavailable';
    if (!isFiniteReferenceNumber(uncertainty)) {
        return `${safeValue}${unitSuffix} (no supplied u)`;
    }
    const safeU = formatReferenceNumber(uncertainty);
    if (!isFiniteReferenceNumber(value)) {
        return `${safeValue}${unitSuffix} (supplied u ${safeU}${unitSuffix}; y ± u ${safeU}${unitSuffix})`;
    }
    const lower = value - uncertainty;
    const upper = value + uncertainty;
    const interval =
        Number.isFinite(lower) && Number.isFinite(upper) ? `${safeValue}${unitSuffix} ± ${safeU}${unitSuffix}` : `${safeU}${unitSuffix}`;
    return `${safeValue}${unitSuffix} (supplied u ${safeU}${unitSuffix}; y ± u ${interval})`;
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
    parts.push(`Reference ${formatSeriesReadout(referenceValue, referenceU, unitSuffix)}`);
    parts.push(`Calculation ${formatSeriesReadout(calculationValue, calculationU, unitSuffix)}`);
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

export interface ReferenceGroupRowMemberDescription {
    readonly ordinal: number;
    readonly label: string;
    readonly active: boolean;
    readonly value: number;
    readonly uncertainty?: number;
    readonly metric: Metric;
    readonly metricValue?: number;
    readonly maskReason?: MaskReason;
    readonly text: string;
}

export interface ReferenceGroupRowDescription extends ReferenceRowDescription {
    readonly activeMemberLabel: string;
    readonly memberDescriptions: readonly ReferenceGroupRowMemberDescription[];
}

/** Group-aware row readout used by the multi-calculation figure; no private slot ids are shown. */
export function describeReferenceGroupRow(
    applied: Applied,
    metric: Metric,
    rowIndex: number,
    group?: AppliedGroup,
    view?: PlotView
): ReferenceGroupRowDescription {
    if (!group) {
        const base = describeReferenceRow(applied, metric, rowIndex);
        return {
            ...base,
            activeMemberLabel: 'Calculation',
            memberDescriptions: []
        };
    }
    const model = resolveReferenceGroupModel(applied, view, group, metric);
    const rowCount = model.reference.values.length;
    const index = Math.min(Math.max(0, rowIndex), Math.max(0, rowCount - 1));
    const meaning = model.reference.meaning;
    const unit = meaning.unit.trim();
    const unitSuffix = unit.length > 0 ? ` ${unit}` : '';
    const coordinateText = rowCoordinateText(model.activeApplied, index);
    const referenceValue = model.reference.values[index];
    const referenceU = model.reference.absoluteStandardUncertainty?.[index];
    const memberDescriptions: ReferenceGroupRowMemberDescription[] = model.members.map((member) => {
        const value = member.calculation.values[index];
        const uncertainty = member.calculation.absoluteStandardUncertainty?.[index];
        const entry = member.applied.rows[index]?.[metric];
        const maskReason = maskedRowReason(entry);
        const metricValue =
            entry && entry.value !== null && isFiniteReferenceNumber(entry.value) && entry.reason === undefined ? entry.value : undefined;
        const metricParts = METRIC_ORDER.map((option) => {
            const rowEntry = member.applied.rows[index]?.[option];
            const reason = maskedRowReason(rowEntry);
            if (reason) {
                return `${metricLabel(member.applied, option)}: masked (${maskReasonLabel(reason)})`;
            }
            if (rowEntry && rowEntry.value !== null && isFiniteReferenceNumber(rowEntry.value)) {
                return `${metricLabel(member.applied, option)}: ${formatReferenceNumber(rowEntry.value)}`;
            }
            return `${metricLabel(member.applied, option)}: unavailable`;
        }).join('; ');
        const label = model.multiMember ? member.displayLabel : 'Calculation';
        const prefix = member.active ? `Active ${label}` : label;
        return {
            ordinal: member.ordinal,
            label,
            active: member.active,
            value,
            ...(isFiniteReferenceNumber(uncertainty) ? { uncertainty } : {}),
            metric,
            ...(metricValue !== undefined ? { metricValue } : {}),
            ...(maskReason ? { maskReason } : {}),
            text: `${prefix} ${formatSeriesReadout(value, uncertainty, unitSuffix)}; ${metricParts}`
        };
    });
    const active = model.activeMember;
    const activeEntry = model.activeApplied.rows[index]?.[metric];
    const activeMaskReason = maskedRowReason(activeEntry);
    const activeMetricValue =
        activeEntry && activeEntry.value !== null && isFiniteReferenceNumber(activeEntry.value) && activeEntry.reason === undefined
            ? activeEntry.value
            : undefined;
    const activeValue = active.calculation.values[index];
    const activeU = active.calculation.absoluteStandardUncertainty?.[index];
    const parts: string[] = [`Row ${index + 1} of ${rowCount}`];
    if (coordinateText) {
        parts.push(coordinateText);
    }
    parts.push(`Reference ${formatSeriesReadout(referenceValue, referenceU, unitSuffix)}`);
    for (const member of memberDescriptions) {
        parts.push(member.text);
    }
    const activeLabel = model.multiMember ? active.displayLabel : 'Calculation';
    if (activeMaskReason) {
        parts.push(`${metricLabel(model.activeApplied, metric)} for ${activeLabel}: masked (${maskReasonLabel(activeMaskReason)})`);
    } else if (activeMetricValue !== undefined) {
        const valueUnit = metric === 'delta' ? unitSuffix : '';
        parts.push(
            `${metricLabel(model.activeApplied, metric)} for ${activeLabel}: ${formatReferenceNumber(activeMetricValue)}${valueUnit}`
        );
    } else {
        parts.push(`${metricLabel(model.activeApplied, metric)} for ${activeLabel}: unavailable`);
    }
    return {
        ...describeReferenceRow(model.activeApplied, metric, index),
        rowCount,
        coordinateText,
        referenceValue,
        ...(isFiniteReferenceNumber(referenceU) ? { referenceU } : {}),
        calculationValue: activeValue,
        ...(isFiniteReferenceNumber(activeU) ? { calculationU: activeU } : {}),
        ...(activeMetricValue !== undefined ? { metricValue: activeMetricValue } : {}),
        ...(activeMaskReason ? { maskReason: activeMaskReason } : {}),
        activeMemberLabel: activeLabel,
        memberDescriptions,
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

function csvMetadata(
    rowIndex: number,
    applied: Applied,
    view?: PlotView,
    uncertaintyNoteOverride?: string,
    memberOrdinal = 1
): Record<(typeof CSV_HEADERS)[number], CsvCell> {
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
    let uncertaintyNote: string;
    if (uncertaintyNoteOverride !== undefined) {
        uncertaintyNote = uncertaintyNoteOverride;
    } else if (view) {
        const states = resolveReferenceUncertaintyDisplayState(applied, view);
        uncertaintyNote = [
            'Supplied uncertainties are absolute standard uncertainty y +/- u values as provided.',
            `Displayed uncertainty bars: reference ${referenceUncertaintyStateText(states.reference)}; calculation ${referenceUncertaintyStateText(
                states.calculation
            )}.`,
            `Visible series: reference ${states.reference.visible ? 'shown' : 'hidden'}; calculation ${
                states.calculation.visible ? 'shown' : 'hidden'
            }.`,
            'Hidden bars remain listed in reference_u and calculation_u columns.',
            'No propagation, fitting or significance is implied.'
        ].join(' ');
    } else {
        uncertaintyNote = [
            'Supplied uncertainties are absolute standard uncertainty y +/- u values as provided.',
            'Uncertainty bars are drawn on the reference source overlay only; no propagation, fitting or significance is implied.'
        ].join(' ');
    }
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
        reference_id: textCell('reference'),
        reference_kind: textCell(reference.source.kind),
        reference_digest: textCell(sourceDigest(reference.source) ?? ''),
        reference_evidence: textCell(reference.source.evidence),
        reference_citation: textCell(reference.source.citation ?? ''),
        reference_note: textCell(reference.source.note ?? ''),
        calculation_label: textCell(calculation.source.label),
        calculation_id: textCell('calculation-' + memberOrdinal),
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
export function buildReferenceCsv(applied: Applied, view?: PlotView): string {
    const header = CSV_HEADERS.map((heading) => serializeCsvCell(textCell(heading))).join(',');
    const lines: string[] = [header];
    for (let rowIndex = 0; rowIndex < applied.rows.length; rowIndex += 1) {
        const metadata = csvMetadata(rowIndex, applied, view) as Record<string, CsvCell>;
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

const GROUP_CSV_PREFIX_HEADERS = ['member_ordinal', 'member_label', 'displayed'] as const;

/** Group-aware CSV: single-member groups keep the legacy single-pair layout. */
function adaptGroupViewForSingleMember(group: AppliedGroup, view: PlotView | undefined): PlotView | undefined {
    if (!view || group.members.length !== 1) {
        return view;
    }
    const slotId = group.members[0].slotId;
    const memberVisible = view.visibleIds.includes(slotId) || view.visibleIds.includes('calculation');
    const visibleIds = ['reference', ...(memberVisible ? ['calculation'] : [])];
    const mapUncertaintyId = (id: string): string =>
        id === 'reference' ? 'reference' : id === slotId || id === 'calculation' ? 'calculation' : id;
    const uncertaintyIds = Array.from(
        new Set(view.uncertaintyIds.map(mapUncertaintyId).filter((id) => id === 'reference' || id === 'calculation'))
    );
    return {
        ...view,
        activeId: 'calculation',
        visibleIds,
        uncertaintyIds
    };
}

function groupCsvUncertaintyNote(group: AppliedGroup, view?: PlotView): string {
    const model = resolveReferenceGroupModel(pairForGroupMember(group, group.members[0]), view, group, 'delta');
    const refState = resolveReferenceUncertaintySeriesState(model.reference, {
        visible: true,
        selected: model.view.uncertaintyIds.includes('reference')
    });
    const memberStates = model.members.map((member) => ({
        label: model.multiMember ? member.displayLabel : 'Calculation',
        state: resolveReferenceUncertaintySeriesState(member.calculation, {
            visible: member.visible,
            selected: model.view.uncertaintyIds.includes(member.id)
        })
    }));
    const barParts = [
        `reference ${referenceUncertaintyStateText(refState)}`,
        ...memberStates.map((entry) => `${entry.label} ${referenceUncertaintyStateText(entry.state)}`)
    ];
    const visibleParts = ['reference shown', ...memberStates.map((entry) => `${entry.label} ${entry.state.visible ? 'shown' : 'hidden'}`)];
    return [
        'Supplied uncertainties are absolute standard uncertainty y +/- u values as provided.',
        `Displayed uncertainty bars: ${barParts.join('; ')}.`,
        `Visible series: ${visibleParts.join('; ')}.`,
        `Active calculation: ${model.multiMember ? model.activeMember.displayLabel : 'Calculation'}.`,
        'Hidden bars remain listed in reference_u and calculation_u columns.',
        'No propagation, fitting or significance is implied.'
    ].join(' ');
}

/** Group-aware CSV: single-member groups keep the legacy single-pair layout. */
export function buildReferenceGroupCsv(group: AppliedGroup, view?: PlotView): string {
    if (group.members.length === 1) {
        const member = group.members[0];
        return buildReferenceCsv(pairForGroupMember(group, member), adaptGroupViewForSingleMember(group, view));
    }
    const headers = [...GROUP_CSV_PREFIX_HEADERS, ...CSV_HEADERS] as const;
    const header = headers.map((heading) => serializeCsvCell(textCell(heading))).join(',');
    const displayLabels = uniqueMemberDisplayLabels(group.members, true);
    const visible = group.members.map((member) => {
        if (!view) {
            return true;
        }
        const ids = Array.isArray(view.visibleIds) ? view.visibleIds : [];
        return ids.includes(member.slotId);
    });
    const memberRows = group.members.map((member) => pairForGroupMember(group, member));
    const rowCount = Math.min(
        group.reference.values.length,
        ...memberRows.map((applied) => Math.min(applied.calculation.values.length, applied.rows.length))
    );
    const uncertaintyNote = groupCsvUncertaintyNote(group, view);
    const lines: string[] = [header];
    for (let rowIndex = 0; rowIndex < rowCount; rowIndex += 1) {
        for (let memberIndex = 0; memberIndex < group.members.length; memberIndex += 1) {
            const applied = memberRows[memberIndex];
            const metadata = csvMetadata(rowIndex, applied, view, uncertaintyNote, memberIndex + 1) as Record<string, CsvCell>;
            const row = applied.rows[rowIndex];
            metricCsvCells(row, 'delta', metadata);
            metricCsvCells(row, 'relative', metadata);
            metricCsvCells(row, 'ratio', metadata);
            const prefix: CsvCell[] = [
                numberCell(memberIndex + 1),
                textCell(displayLabels[memberIndex] ?? `Calculation ${memberIndex + 1}`),
                textCell(visible[memberIndex] ? 'true' : 'false')
            ];
            const ordered = [...prefix, ...CSV_HEADERS.map((heading) => metadata[heading])];
            lines.push(serializeCsvRow(ordered));
        }
    }
    return `${lines.join('\r\n')}\r\n`;
}

function referenceGroupFilenameDiscriminator(group: AppliedGroup, view: PlotView | undefined, metric?: Metric): string {
    const identity = [
        `group-revision:${group.revision}`,
        `group-fingerprint:${group.draftFingerprint}`,
        `reference:${group.reference.source.kind}:${group.reference.source.label}:${group.reference.source.digest}:${group.reference.source.evidence}`,
        ...group.members.map(
            (member, index) =>
                `calculation:${index + 1}:${member.calculation.source.kind}:${member.calculation.source.label}:${
                    member.calculation.source.kind === 'csv' ? member.calculation.source.digest : member.calculation.source.run
                }:${member.calculation.source.evidence}`
        ),
        `view:${metric ?? view?.metric ?? ''}:${(view?.visibleIds ?? []).join(',')}:${(view?.uncertaintyIds ?? []).join(',')}:${JSON.stringify(
            view ? [view.x, view.overlay, view.derived] : []
        )}`
    ].join('|');
    return stableReferenceHashHex(identity);
}

export function referenceGroupCsvFilename(group: AppliedGroup, view?: PlotView): string {
    if (group.members.length === 1) {
        return referenceCsvFilename(pairForGroupMember(group, group.members[0]));
    }
    const referenceSlug = sanitizeReferenceFilenamePart(group.reference.source.label, 'reference');
    const memberSlug = group.members
        .slice(0, 3)
        .map((member) => sanitizeReferenceFilenamePart(member.calculation.source.label, 'calculation').slice(0, 20))
        .join('-');
    const discriminator = referenceGroupFilenameDiscriminator(group, view);
    return `reference-group-${referenceSlug}-vs-${memberSlug}-${discriminator}.csv`;
}

export function referenceGroupPngFilename(group: AppliedGroup, metric: Metric, view?: PlotView): string {
    if (group.members.length === 1) {
        return referencePngFilename(pairForGroupMember(group, group.members[0]), metric);
    }
    const referenceSlug = sanitizeReferenceFilenamePart(group.reference.source.label, 'reference');
    const memberSlug = group.members
        .slice(0, 3)
        .map((member) => sanitizeReferenceFilenamePart(member.calculation.source.label, 'calculation').slice(0, 20))
        .join('-');
    const discriminator = referenceGroupFilenameDiscriminator(group, view, metric);
    return `reference-group-${referenceSlug}-vs-${memberSlug}-${metric}-${discriminator}.png`;
}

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
    readonly seriesId?: string;
    readonly seriesLabel?: string;
    readonly seriesOrdinal?: number;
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
    readonly seriesId?: string;
    readonly seriesLabel?: string;
    readonly seriesOrdinal?: number;
}

export interface ReferenceSceneMarkerPrimitive {
    readonly kind: 'marker';
    readonly panel: 'overlay' | 'metric';
    readonly shape: ReferenceMarkerShape;
    readonly role: ReferenceFillRole;
    readonly className: string;
    readonly cx: number;
    readonly cy: number;
    readonly size: number;
    readonly rowIndex: number;
    readonly seriesId?: string;
    readonly seriesLabel?: string;
    readonly seriesOrdinal?: number;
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

function axisOffsetSuffix(offsetLabel: string | undefined): string {
    return offsetLabel ? ` [offset ${offsetLabel}]` : '';
}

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
    readonly scale?: Scale;
    readonly scaleLabel?: string;
    readonly scaleDescriptor?: string;
    readonly scaleSuffix?: string;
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
    readonly memberY?: Readonly<Record<string, number>>;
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
    readonly view?: PlotView;
    readonly scales?: Readonly<{ readonly x: Scale; readonly overlay: Scale; readonly derived: Scale }>;
    readonly scaleDescriptors?: Readonly<{ readonly x: string; readonly overlay: string; readonly derived: string }>;
    readonly scaleRefusal?: ScaleRefusal;
    readonly uncertaintyDisplay?: Readonly<{ readonly reference: boolean; readonly calculation: boolean }>;
    readonly visibleSeries?: Readonly<{ readonly reference: boolean; readonly calculation: boolean }>;
    readonly grouped?: boolean;
    readonly multiMember?: boolean;
    readonly hiddenCount?: number;
    readonly hiddenMemberLabels?: readonly string[];
    readonly visibleMemberLabels?: readonly string[];
    readonly memberLabels?: readonly string[];
    readonly activeMemberLabel?: string;
    readonly visibleSeriesIds?: readonly string[];
    readonly uncertaintySeriesDisplay?: Readonly<Record<string, boolean>>;
    readonly uncertaintySeriesLabels?: Readonly<Record<string, string>>;
}

export interface ReferenceChartSceneOptions {
    readonly width: number;
    readonly padding?: number;
    readonly compact?: boolean;
    readonly overlayHeight?: number;
    readonly metricHeight?: number;
    readonly measureText?: ReferenceTextMeasure;
    readonly view?: PlotView;
    readonly group?: AppliedGroup;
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

function normalizeSceneView(applied: Applied, metric: Metric, view: PlotView | undefined): PlotView {
    const base = defaultPlotView(applied, metric);
    if (!view || typeof view !== 'object') {
        return base;
    }
    return {
        metric,
        x: view.x && typeof view.x === 'object' ? view.x : base.x,
        overlay: view.overlay && typeof view.overlay === 'object' ? view.overlay : base.overlay,
        derived: view.derived && typeof view.derived === 'object' ? view.derived : base.derived,
        activeId: typeof view.activeId === 'string' ? view.activeId : base.activeId,
        visibleIds: Array.isArray(view.visibleIds) ? view.visibleIds : base.visibleIds,
        uncertaintyIds: Array.isArray(view.uncertaintyIds) ? view.uncertaintyIds : base.uncertaintyIds
    };
}

interface PlannedAxis {
    readonly plan: AxisPlanOk;
    readonly refusal?: ScaleRefusal;
}

function planSceneAxis(
    samples: readonly ScaleSample[],
    requestedScale: Scale,
    viewport: number | PlanAxisViewport,
    measure: ReferenceTextMeasure,
    axisId: 'x' | 'overlay' | 'derived',
    options: {
        readonly domain?: { readonly min: number; readonly max: number };
        readonly preferredOffset?: number;
        readonly maxTickCount: number;
        readonly compact: boolean;
        readonly tickFontSize: number;
        readonly orientation: 'horizontal' | 'vertical';
        readonly linearDomain: ReferenceDomain;
        readonly linearOffset?: number;
        readonly nonlinearDomain?: { readonly min: number; readonly max: number };
    }
): PlannedAxis {
    if (requestedScale.kind === 'linear') {
        const plan = planAxis(samples, requestedScale, viewport, measure, {
            axisId,
            domain: options.domain,
            preferredOffset: options.preferredOffset,
            maxTickCount: options.maxTickCount,
            compact: options.compact,
            tickFontSize: options.tickFontSize,
            orientation: options.orientation
        });
        if (plan.ok) {
            return { plan };
        }
        // A linear plan should only fail on pathological numeric input; fall back to a safe unit domain.
        const safe = planAxis(samples, { kind: 'linear' }, viewport, measure, {
            axisId,
            domain: { min: 0, max: 1 },
            maxTickCount: options.maxTickCount,
            compact: options.compact,
            tickFontSize: options.tickFontSize,
            orientation: options.orientation
        });
        if (!safe.ok) {
            throw new Error('Unable to plan linear axis');
        }
        return { plan: safe, refusal: plan };
    }
    const plan = planAxis(samples, requestedScale, viewport, measure, {
        axisId,
        domain: options.nonlinearDomain,
        maxTickCount: options.maxTickCount,
        compact: options.compact,
        tickFontSize: options.tickFontSize,
        orientation: options.orientation
    });
    if (plan.ok) {
        return { plan };
    }
    const fallback = planAxis(samples, { kind: 'linear' }, viewport, measure, {
        axisId,
        domain: options.domain ?? { min: options.linearDomain.min, max: options.linearDomain.max },
        preferredOffset: options.preferredOffset,
        maxTickCount: options.maxTickCount,
        compact: options.compact,
        tickFontSize: options.tickFontSize,
        orientation: options.orientation
    });
    if (fallback.ok) {
        return { plan: fallback, refusal: plan };
    }
    const safe = planAxis(samples, { kind: 'linear' }, viewport, measure, {
        axisId,
        domain: { min: 0, max: 1 },
        maxTickCount: options.maxTickCount,
        compact: options.compact,
        tickFontSize: options.tickFontSize,
        orientation: options.orientation
    });
    if (!safe.ok) {
        throw new Error('Unable to plan fallback axis');
    }
    return { plan: safe, refusal: plan };
}

export function buildReferenceChartScene(applied: Applied, metric: Metric, options: ReferenceChartSceneOptions): ReferenceChartScene {
    if (options.group) {
        return buildReferenceGroupChartScene(applied, metric, options, options.group);
    }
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
    const view = normalizeSceneView(applied, metric, options.view);
    const scaleIds = { reference: 'reference', calculation: 'calculation' };
    const showReference = view.visibleIds.includes(scaleIds.reference);
    const showCalculation = view.visibleIds.includes(scaleIds.calculation);
    const singleUncertaintyState = resolveReferenceUncertaintyDisplayState(applied, view);
    const showReferenceBars = singleUncertaintyState.reference.drawn;
    const showCalculationBars = singleUncertaintyState.calculation.drawn;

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
    const linearXDomain: ReferenceDomain = { min: xMin, max: xMax, valid: xDomainValid };

    // Build visible overlay samples. Uncertainty endpoints only participate when
    // their series bar is actually displayed; hidden bars never change the domain.
    const overlaySamplesRich: Array<{ readonly value: number; readonly series: string; readonly row: number; readonly role: string }> = [];
    const overlayDataSamples: number[] = [];
    const pushOverlayFinite = (value: number): void => {
        if (Number.isFinite(value)) {
            overlayDataSamples.push(value);
        }
    };
    for (let index = 0; index < rowCount; index += 1) {
        const row = index + 1;
        const refValue = reference.values[index];
        if (showReference) {
            overlaySamplesRich.push({ value: refValue, series: 'reference', row, role: 'value' });
            pushOverlayFinite(refValue);
            if (showReferenceBars) {
                const u = reference.absoluteStandardUncertainty?.[index];
                if (isFiniteReferenceNumber(u)) {
                    const magnitude = Math.abs(u);
                    const lower = refValue - magnitude;
                    const upper = refValue + magnitude;
                    overlaySamplesRich.push({ value: lower, series: 'reference', row, role: 'lower-endpoint' });
                    overlaySamplesRich.push({ value: upper, series: 'reference', row, role: 'upper-endpoint' });
                    if (Number.isFinite(lower)) {
                        overlayDataSamples.push(lower);
                    }
                    if (Number.isFinite(upper)) {
                        overlayDataSamples.push(upper);
                    }
                }
            }
        }
        const calcValue = calculation.values[index];
        if (showCalculation) {
            overlaySamplesRich.push({ value: calcValue, series: 'calculation', row, role: 'value' });
            pushOverlayFinite(calcValue);
            if (showCalculationBars) {
                const u = calculation.absoluteStandardUncertainty?.[index];
                if (isFiniteReferenceNumber(u)) {
                    const magnitude = Math.abs(u);
                    const lower = calcValue - magnitude;
                    const upper = calcValue + magnitude;
                    overlaySamplesRich.push({ value: lower, series: 'calculation', row, role: 'lower-endpoint' });
                    overlaySamplesRich.push({ value: upper, series: 'calculation', row, role: 'upper-endpoint' });
                    if (Number.isFinite(lower)) {
                        overlayDataSamples.push(lower);
                    }
                    if (Number.isFinite(upper)) {
                        overlayDataSamples.push(upper);
                    }
                }
            }
        }
    }
    const overlayDataDomain = paddedDomain(overlayDataSamples);
    const overlayPreOffset = chooseReferenceAxisOffset(overlayDataDomain.min, overlayDataDomain.max);
    const overlaySamples = overlayPreOffset !== 0 ? overlayDataSamples : [0, ...overlayDataSamples];
    const overlayDomainResult = paddedDomain(overlaySamples);
    const overlayValid = overlayDomainResult.valid;
    const linearOverlayDomain: ReferenceDomain = overlayValid ? overlayDomainResult : { min: 0, max: 1, valid: false };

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
    const metricSamplesLinear = includeGuideInDomain && guideValue !== undefined ? [...metricDataSamples, guideValue] : metricDataSamples;
    let metricDomainResult = paddedDomain(metricSamplesLinear);
    const metricPreOffset = chooseReferenceAxisOffset(metricDomainResult.min, metricDomainResult.max);
    let ratioMinSpanNoteText: string | undefined;
    let ratioMinSpanApplied = false;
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
                ratioMinSpanApplied = true;
            }
        }
    }
    const metricValid = metricDomainResult.valid;
    const linearMetricDomain: ReferenceDomain = metricValid ? metricDomainResult : { min: 0, max: 1, valid: false };

    // Rich samples for scale validation/planning.
    const xSamples: Array<{ readonly value: number; readonly series: string; readonly row: number; readonly role: string }> = [];
    for (let index = 0; index < rowCount; index += 1) {
        const row = index + 1;
        if (grid.kind === 'points') {
            xSamples.push({ value: grid.x[index], series: 'coordinate', row, role: 'coordinate' });
        } else if (grid.kind === 'bins') {
            xSamples.push({ value: grid.low[index], series: 'coordinate', row, role: 'lower-bound' });
            xSamples.push({ value: grid.high[index], series: 'coordinate', row, role: 'upper-bound' });
        }
    }
    const metricRichSamples: Array<{ readonly value: number; readonly series: string; readonly row: number; readonly role: string }> = [];
    for (let index = 0; index < rowCount; index += 1) {
        const entry = applied.rows[index]?.[metric];
        if (entry && entry.value !== null && isFiniteReferenceNumber(entry.value) && entry.reason === undefined) {
            metricRichSamples.push({ value: entry.value, series: 'metric', row: index + 1, role: 'value' });
        }
    }
    if (guideAllowed && guideValue !== undefined && guideValue !== null) {
        const guideCompatible = view.derived.kind === 'log10' ? guideValue > 0 : view.derived.kind === 'symlog' ? true : false;
        if (guideCompatible) {
            metricRichSamples.push({ value: guideValue, series: 'guide', row: 0, role: 'guide' });
        }
    }

    const yTickCount = compact ? 4 : 5;
    const placeholderViewport = (orientation: 'horizontal' | 'vertical', length = 1) =>
        orientation === 'vertical' ? { start: length, end: 0, orientation } : { start: 0, end: length, orientation };
    const nonlinearMetricDomain = ratioMinSpanApplied ? { min: metricDomainResult.min, max: metricDomainResult.max } : undefined;

    // Pre-plan y axes for titles/ticks/label widths. For non-linear scales the
    // domain is derived by planAxis from the visible samples.
    const preOverlayPlanned = planSceneAxis(
        overlaySamplesRich,
        view.overlay,
        placeholderViewport('vertical', overlayHeight),
        measure,
        'overlay',
        {
            domain: { min: linearOverlayDomain.min, max: linearOverlayDomain.max },
            preferredOffset: overlayPreOffset,
            maxTickCount: yTickCount,
            compact,
            tickFontSize: fontSizeTick,
            orientation: 'vertical',
            linearDomain: linearOverlayDomain
        }
    );
    const preMetricPlanned = planSceneAxis(
        metricRichSamples,
        view.derived,
        placeholderViewport('vertical', metricHeight),
        measure,
        'derived',
        {
            domain: { min: linearMetricDomain.min, max: linearMetricDomain.max },
            nonlinearDomain: nonlinearMetricDomain,
            preferredOffset: metricPreOffset,
            maxTickCount: yTickCount,
            compact,
            tickFontSize: fontSizeTick,
            orientation: 'vertical',
            linearDomain: linearMetricDomain
        }
    );
    const preXPlanned = planSceneAxis(xSamples, view.x, placeholderViewport('horizontal'), measure, 'x', {
        domain: { min: linearXDomain.min, max: linearXDomain.max },
        maxTickCount: compact ? 4 : 6,
        compact,
        tickFontSize: fontSizeTick,
        orientation: 'horizontal',
        linearDomain: linearXDomain
    });

    let overlayAxis = preOverlayPlanned.plan;
    let metricAxis = preMetricPlanned.plan;
    let xAxis = preXPlanned.plan;
    const scaleRefusals: ScaleRefusal[] = [];
    if (preOverlayPlanned.refusal) {
        scaleRefusals.push(preOverlayPlanned.refusal);
    }
    if (preMetricPlanned.refusal) {
        scaleRefusals.push(preMetricPlanned.refusal);
    }
    if (preXPlanned.refusal) {
        scaleRefusals.push(preXPlanned.refusal);
    }

    const overlayDomain: ReferenceDomain =
        overlayAxis.scale.kind === 'linear'
            ? linearOverlayDomain
            : { min: overlayAxis.domainMin, max: overlayAxis.domainMax, valid: overlayValid };
    const metricDomain: ReferenceDomain =
        metricAxis.scale.kind === 'linear'
            ? linearMetricDomain
            : { min: metricAxis.domainMin, max: metricAxis.domainMax, valid: metricValid };

    const overlayTicks = overlayAxis.ticks;
    const metricTicks = metricAxis.ticks;
    let maxYLabelWidth = 0;
    for (const tick of [...overlayTicks, ...metricTicks]) {
        maxYLabelWidth = Math.max(maxYLabelWidth, measure(tick.label, fontSizeTick, 400));
    }
    const plotLeft = Math.min(padding + maxYLabelWidth + 6, Math.max(padding + 4, width - padding - 20));
    const plotRight = Math.max(plotLeft + 20, width - padding);
    const plotWidth = plotRight - plotLeft;

    const meaning = reference.meaning;
    const unit = meaning.unit.trim();
    const quantity = meaning.quantity.trim() || 'Value';
    const overlayTitleSource = `Source overlay \u2014 ${quantity}${unit ? ` (${unit})` : ''}${overlayAxis.scaleSuffix}`;
    const metricTitleSource = `${metricHeading(applied, metric)}${metricAxis.scaleSuffix}`;
    const overlayTitleLines = wrapReferenceText(overlayTitleSource, contentWidth, fontSizeTitle, 600, measure);
    const metricTitleLines = wrapReferenceText(metricTitleSource, contentWidth, fontSizeTitle, 600, measure);
    const xTitleSource = `${meaning.coordinate.trim() || 'Coordinate'}${meaning.coordinateUnit.trim() ? ` (${meaning.coordinateUnit.trim()})` : ''}${xAxis.scaleSuffix}`;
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

    // Re-plan axes with the actual viewports for projection and tick positions.
    const overlayPlanned = planSceneAxis(
        overlaySamplesRich,
        overlayAxis.scale,
        { start: overlayBottom, end: overlayTop, orientation: 'vertical' },
        measure,
        'overlay',
        {
            domain: { min: linearOverlayDomain.min, max: linearOverlayDomain.max },
            preferredOffset: overlayPreOffset,
            maxTickCount: yTickCount,
            compact,
            tickFontSize: fontSizeTick,
            orientation: 'vertical',
            linearDomain: linearOverlayDomain
        }
    );
    const metricPlanned = planSceneAxis(
        metricRichSamples,
        metricAxis.scale,
        { start: metricBottom, end: metricTop, orientation: 'vertical' },
        measure,
        'derived',
        {
            domain: { min: linearMetricDomain.min, max: linearMetricDomain.max },
            preferredOffset: metricPreOffset,
            maxTickCount: yTickCount,
            compact,
            tickFontSize: fontSizeTick,
            orientation: 'vertical',
            linearDomain: linearMetricDomain,
            nonlinearDomain: nonlinearMetricDomain
        }
    );
    const xPlanned = planSceneAxis(xSamples, xAxis.scale, { start: plotLeft, end: plotRight, orientation: 'horizontal' }, measure, 'x', {
        domain: { min: linearXDomain.min, max: linearXDomain.max },
        maxTickCount: compact ? 4 : 6,
        compact,
        tickFontSize: fontSizeTick,
        orientation: 'horizontal',
        linearDomain: linearXDomain
    });
    overlayAxis = overlayPlanned.plan;
    metricAxis = metricPlanned.plan;
    xAxis = xPlanned.plan;

    const overlayScale = (value: number): number | undefined => overlayAxis.project(value);
    const metricScale = (value: number): number | undefined => metricAxis.project(value);
    const xScale = (value: number): number | undefined => xAxis.project(value);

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

    // X ticks are selected data coordinates/boundaries for linear axes (baseline
    // behaviour); log/symlog axes use planned raw-unit ticks. Labels are dropped
    // when they would collide.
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
    if (xAxis.scale.kind === 'linear' && xAxis.ok) {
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
            if (!Number.isFinite(boxWidth) || boxWidth > Math.max(0, width - padding * 2)) {
                continue;
            }
            const boxLeft = clamp(entry.centerX - boxWidth / 2, padding, Math.max(padding, width - padding - boxWidth));
            candidates.push({ value: entry.value, label, centerX: entry.centerX, xText: boxLeft, boxLeft, boxWidth });
        }
    } else {
        for (const tick of xAxis.ticks) {
            const boxWidth = measure(tick.label, fontSizeTick, 400);
            if (!Number.isFinite(boxWidth) || boxWidth > Math.max(0, width - padding * 2) || !Number.isFinite(tick.position)) {
                continue;
            }
            const centerX = clamp(tick.position, plotLeft, plotRight);
            const boxLeft = clamp(centerX - boxWidth / 2, padding, Math.max(padding, width - padding - boxWidth));
            candidates.push({ value: tick.value, label: tick.label, centerX, xText: boxLeft, boxLeft, boxWidth });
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
    for (const tick of overlayAxis.ticks) {
        const y = overlayScale(tick.value);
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
    for (const tick of metricAxis.ticks) {
        const y = metricScale(tick.value);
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
    const sourceValues: {
        readonly role: 'reference' | 'calculation';
        readonly values: readonly number[];
        readonly dash?: string;
        readonly visible: boolean;
    }[] = [
        { role: 'reference', values: reference.values, visible: showReference },
        { role: 'calculation', values: calculation.values, dash: CALCULATION_DASH, visible: showCalculation }
    ];
    const overlaySeriesPaths: ReferenceScenePrimitive[] = [];
    const overlaySeriesMarkers: ReferenceScenePrimitive[] = [];
    const overlayUnitValid = overlayAxis.scale.kind === 'linear' ? overlayValid : overlayDomain.valid;
    for (const series of sourceValues) {
        if (!series.visible) {
            continue;
        }
        const finiteRows: number[] = [];
        if (overlayUnitValid) {
            for (let index = 0; index < rowCount; index += 1) {
                if (isFiniteReferenceNumber(series.values[index]) && rows[index].xValid) {
                    if (overlayScale(series.values[index]) !== undefined) {
                        finiteRows.push(index);
                    }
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

    // Supplied uncertainty bars on the source overlay. Reference and visible
    // calculation series use distinct line styles and cap widths, and every
    // endpoint is projected separately in the active scale.
    const uncertaintySeries: {
        readonly id: 'reference' | 'calculation';
        readonly role: 'reference' | 'calculation';
        readonly values: readonly number[];
        readonly uncertainty: readonly number[] | undefined;
        readonly visible: boolean;
    }[] = [
        {
            id: 'reference',
            role: 'reference',
            values: reference.values,
            uncertainty: reference.absoluteStandardUncertainty,
            visible: showReferenceBars
        },
        {
            id: 'calculation',
            role: 'calculation',
            values: calculation.values,
            uncertainty: calculation.absoluteStandardUncertainty,
            visible: showCalculationBars
        }
    ];
    if (overlayUnitValid) {
        for (const series of uncertaintySeries) {
            if (!series.visible || !series.uncertainty) {
                continue;
            }
            const capWidth = series.role === 'calculation' ? capHalf + 1.5 : capHalf;
            for (let index = 0; index < rowCount; index += 1) {
                const value = series.values[index];
                const uncertainty = series.uncertainty[index];
                if (!isFiniteReferenceNumber(value) || !isFiniteReferenceNumber(uncertainty) || uncertainty <= 0) {
                    continue;
                }
                const row = rows[index];
                if (!row.xValid) {
                    continue;
                }
                const upperRaw = value + Math.abs(uncertainty);
                const lowerRaw = value - Math.abs(uncertainty);
                if (!Number.isFinite(upperRaw) || !Number.isFinite(lowerRaw)) {
                    continue;
                }
                const yUpper = overlayScale(upperRaw);
                const yLower = overlayScale(lowerRaw);
                if (yUpper === undefined || yLower === undefined) {
                    continue;
                }
                pushLine(
                    overlayPrimitives,
                    'overlay',
                    'uncertainty',
                    `nuke-reference-uncertainty nuke-reference-uncertainty-bar nuke-reference-uncertainty-${series.role}${
                        series.role === 'calculation' ? ' nuke-reference-uncertainty-dashed' : ''
                    }`,
                    row.xCenter,
                    yUpper,
                    row.xCenter,
                    yLower,
                    {
                        strokeWidth: series.role === 'calculation' ? 1.4 : 1.2,
                        series: series.role,
                        ...(series.role === 'calculation' ? { dash: '2 2' } : {})
                    }
                );
                const capExtra = {
                    strokeWidth: series.role === 'calculation' ? 1.6 : 1.2,
                    series: series.role,
                    ...(series.role === 'calculation' ? { dash: '1 1' } : {})
                };
                pushLine(
                    overlayPrimitives,
                    'overlay',
                    'uncertainty',
                    `nuke-reference-uncertainty nuke-reference-uncertainty-cap nuke-reference-uncertainty-cap-${series.role}`,
                    row.xCenter - capWidth,
                    yUpper,
                    row.xCenter + capWidth,
                    yUpper,
                    capExtra
                );
                pushLine(
                    overlayPrimitives,
                    'overlay',
                    'uncertainty',
                    `nuke-reference-uncertainty nuke-reference-uncertainty-cap nuke-reference-uncertainty-cap-${series.role}`,
                    row.xCenter - capWidth,
                    yLower,
                    row.xCenter + capWidth,
                    yLower,
                    capExtra
                );
            }
        }
    }

    // Metric guides exist only for signed residual (zero) and ratio (unity) with unmasked data.
    let guide: { readonly kind: 'zero' | 'unity'; readonly value: number; readonly y: number } | undefined;
    const guideCompatible = guideValue !== undefined && (metricAxis.scale.kind === 'log10' ? guideValue > 0 : true);
    const guideInDomain =
        metricAxis.scale.kind === 'linear'
            ? guideValue !== undefined && guideValue >= metricDomain.min && guideValue <= metricDomain.max
            : guideCompatible && guideValue !== undefined && guideValue >= metricDomain.min && guideValue <= metricDomain.max;
    if (guideAllowed && guideKind !== undefined && guideValue !== undefined && metricValid && guideCompatible && guideInDomain) {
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
    const metricUnitValid = metricAxis.scale.kind === 'linear' ? metricValid : metricDomain.valid;
    if (metricUnitValid && isBins && grid.kind === 'bins') {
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
    } else if (metricUnitValid) {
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
        const referenceY = showReference && isFiniteReferenceNumber(refValue) ? overlayScale(refValue) : undefined;
        const calculationY = showCalculation && isFiniteReferenceNumber(calcValue) ? overlayScale(calcValue) : undefined;
        const metricY = metricValue !== undefined ? metricScale(metricValue) : undefined;
        return {
            ...row,
            ...(referenceY !== undefined ? { referenceY } : {}),
            ...(calculationY !== undefined ? { calculationY } : {}),
            ...(metricY !== undefined ? { metricY } : {})
        };
    });

    const sceneNotes: string[] = [];
    if (ratioMinSpanNoteText) {
        sceneNotes.push(ratioMinSpanNoteText);
    }
    if (xAxis.scale.kind !== 'linear') {
        sceneNotes.push(`X axis scale: ${xAxis.scaleDescriptor}; raw values in table and CSV are unchanged.`);
    }
    if (overlayAxis.scale.kind !== 'linear') {
        sceneNotes.push(`Overlay y-axis scale: ${overlayAxis.scaleDescriptor}; raw values in table and CSV are unchanged.`);
    }
    if (metricAxis.scale.kind !== 'linear') {
        sceneNotes.push(`Metric y-axis scale: ${metricAxis.scaleDescriptor}; raw values in table and CSV are unchanged.`);
    }
    for (const scaleRefusal of scaleRefusals) {
        sceneNotes.push(`${scaleRefusal.message} Display kept linear for that axis.`);
    }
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
    const scaleAria = `Axis scales: X ${xAxis.scaleDescriptor}; overlay ${overlayAxis.scaleDescriptor}; metric ${metricAxis.scaleDescriptor}.`;
    const offsetAria = offsetAriaParts.length > 0 ? ` ${offsetAriaParts.join(' ')}` : '';
    const noteAria = sceneNotes.length > 0 ? ` ${sceneNotes.join(' ')}` : '';
    const ariaLabel = `Reference comparison overlay and ${metricHeading(applied, metric)}${metricAxis.scaleSuffix} for ${reference.source.label} and ${calculation.source.label}. ${rowCount} rows. ${formatMaskSummary(applied)}. ${scaleAria}${offsetAria}${noteAria} Values are available in the table.`;

    const overlayPanel: ReferencePanelGeometry = {
        top: overlayTop,
        bottom: overlayBottom,
        left: plotLeft,
        right: plotRight,
        yMin: overlayDomain.min,
        yMax: overlayDomain.max,
        residualMin: overlayAxis.transformMin,
        residualMax: overlayAxis.transformMax,
        offset: overlayAxis.offset,
        ...(overlayAxis.offsetLabel ? { offsetLabel: overlayAxis.offsetLabel } : {}),
        titleLines: overlayTitleLines,
        scale: overlayAxis.scale,
        scaleLabel: overlayAxis.scaleLabel,
        scaleDescriptor: overlayAxis.scaleDescriptor,
        scaleSuffix: overlayAxis.scaleSuffix
    };
    const metricPanel: ReferencePanelGeometry = {
        top: metricTop,
        bottom: metricBottom,
        left: plotLeft,
        right: plotRight,
        yMin: metricDomain.min,
        yMax: metricDomain.max,
        residualMin: metricAxis.transformMin,
        residualMax: metricAxis.transformMax,
        offset: metricAxis.offset,
        ...(metricAxis.offsetLabel ? { offsetLabel: metricAxis.offsetLabel } : {}),
        titleLines: metricTitleLines,
        scale: metricAxis.scale,
        scaleLabel: metricAxis.scaleLabel,
        scaleDescriptor: metricAxis.scaleDescriptor,
        scaleSuffix: metricAxis.scaleSuffix
    };

    return {
        width,
        height,
        compact,
        padding,
        plotLeft,
        plotRight,
        overlay: overlayPanel,
        metric: metricPanel,
        rows: enrichedRows,
        xOffset: xAxis.offset,
        ...(xAxis.offsetLabel ? { xOffsetLabel: xAxis.offsetLabel } : {}),
        notes: sceneNotes,
        ...(guide ? { guide } : {}),
        primitives: [...overlayPrimitives, ...metricPrimitives],
        ariaLabel,
        view,
        scales: { x: xAxis.scale, overlay: overlayAxis.scale, derived: metricAxis.scale },
        scaleDescriptors: {
            x: xAxis.scaleDescriptor,
            overlay: overlayAxis.scaleDescriptor,
            derived: metricAxis.scaleDescriptor
        },
        ...(scaleRefusals.length > 0 ? { scaleRefusal: scaleRefusals[0] } : {}),
        uncertaintyDisplay: { reference: showReferenceBars, calculation: showCalculationBars },
        visibleSeries: { reference: showReference, calculation: showCalculation }
    };
}

interface GroupSceneSeriesDef {
    readonly id: string;
    readonly ordinal: number;
    readonly label: string;
    readonly scaleSeries: string;
    readonly role: 'reference' | 'calculation';
    readonly values: readonly number[];
    readonly uncertainty?: readonly number[];
    readonly visible: boolean;
    readonly barsVisible: boolean;
    readonly shape: ReferenceMarkerShape;
    readonly dash?: string;
    readonly uncertaintyDash?: string;
    readonly uncertaintyCapDash?: string;
    readonly markerClassModifier: string;
    readonly seriesClassModifier: string;
    readonly uncertaintyClassModifier: string;
}

function buildReferenceGroupChartScene(
    applied: Applied,
    metric: Metric,
    options: ReferenceChartSceneOptions,
    group: AppliedGroup
): ReferenceChartScene {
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

    const model = resolveReferenceGroupModel(applied, options.view, group, metric);
    const rawView = model.view;
    const groupValidation = validateReferenceGroupScales(rawView, applied, metric, group);
    const scaleRefusalMap = new Map<string, ScaleRefusal>();
    for (const refusal of groupValidation.refusals) {
        scaleRefusalMap.set(refusal.axis, refusal);
    }
    const scaleFor = (axis: 'x' | 'overlay' | 'derived', current: Scale): Scale =>
        scaleRefusalMap.has(axis) ? { kind: 'linear' } : current;
    const view: PlotView = {
        ...rawView,
        x: scaleFor('x', rawView.x),
        overlay: scaleFor('overlay', rawView.overlay),
        derived: scaleFor('derived', rawView.derived)
    };

    const reference = model.reference;
    const activeApplied = model.activeApplied;
    const activeMember = model.activeMember;
    const grid = reference.grid;
    const isBins = grid.kind === 'bins';
    const coordinateCount = isBins ? Math.min(grid.low.length, grid.high.length) : grid.x.length;
    const rowCount = Math.min(
        coordinateCount,
        reference.values.length,
        ...model.members.map((member) => Math.min(member.calculation.values.length, member.applied.rows.length))
    );

    const referenceBars =
        hasSuppliedUncertainty(reference) &&
        hasDrawableUncertainty(reference) &&
        model.referenceVisible &&
        view.uncertaintyIds.includes('reference');
    const seriesDefs: GroupSceneSeriesDef[] = [
        {
            id: 'reference',
            ordinal: 0,
            label: 'Reference',
            scaleSeries: 'reference',
            role: 'reference',
            values: reference.values,
            uncertainty: reference.absoluteStandardUncertainty,
            visible: model.referenceVisible,
            barsVisible: referenceBars,
            shape: 'circle',
            markerClassModifier: '',
            seriesClassModifier: '',
            uncertaintyClassModifier: ''
        },
        ...model.members.map((member) => ({
            id: member.id,
            ordinal: member.ordinal,
            label: member.displayLabel,
            scaleSeries: member.displayLabel,
            role: 'calculation' as const,
            values: member.calculation.values,
            uncertainty: member.calculation.absoluteStandardUncertainty,
            visible: member.visible,
            barsVisible:
                member.visible &&
                hasSuppliedUncertainty(member.calculation) &&
                hasDrawableUncertainty(member.calculation) &&
                view.uncertaintyIds.includes(member.id),
            shape: member.markerShape,
            dash: member.dash,
            uncertaintyDash: member.uncertaintyDash,
            uncertaintyCapDash: member.uncertaintyCapDash,
            markerClassModifier: member.ordinal > 1 ? ` nuke-reference-marker-calculation-${member.ordinal}` : '',
            seriesClassModifier: member.seriesClassModifier,
            uncertaintyClassModifier: member.uncertaintyClassModifier
        }))
    ];
    const visibleSeriesDefs = seriesDefs.filter((entry) => entry.visible);
    const visibleMemberLabels = model.visibleMembers.map((member) => member.displayLabel);
    const hiddenMemberLabels = model.hiddenMembers.map((member) => member.displayLabel);

    // X domain.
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
    const linearXDomain: ReferenceDomain = { min: xMin, max: xMax, valid: xDomainValid };

    // Visible overlay domain; hidden members and hidden bars never alter it.
    const overlaySamplesRich: ScaleSample[] = [];
    const overlayDataSamples: number[] = [];
    for (const series of visibleSeriesDefs) {
        for (let index = 0; index < rowCount; index += 1) {
            const row = index + 1;
            const value = series.values[index];
            if (!isFiniteReferenceNumber(value)) {
                overlaySamplesRich.push({ value, series: series.scaleSeries, row, role: 'value' });
                continue;
            }
            overlaySamplesRich.push({ value, series: series.scaleSeries, row, role: 'value' });
            overlayDataSamples.push(value);
            if (series.barsVisible && series.uncertainty) {
                const u = series.uncertainty[index];
                if (isFiniteReferenceNumber(u)) {
                    const magnitude = Math.abs(u);
                    const lower = value - magnitude;
                    const upper = value + magnitude;
                    overlaySamplesRich.push({ value: lower, series: series.scaleSeries, row, role: 'lower-endpoint' });
                    overlaySamplesRich.push({ value: upper, series: series.scaleSeries, row, role: 'upper-endpoint' });
                    if (Number.isFinite(lower)) {
                        overlayDataSamples.push(lower);
                    }
                    if (Number.isFinite(upper)) {
                        overlayDataSamples.push(upper);
                    }
                }
            }
        }
    }
    const overlayDataDomain = paddedDomain(overlayDataSamples);
    const overlayPreOffset = chooseReferenceAxisOffset(overlayDataDomain.min, overlayDataDomain.max);
    const overlaySamples = overlayPreOffset !== 0 ? overlayDataSamples : [0, ...overlayDataSamples];
    const overlayDomainResult = paddedDomain(overlaySamples);
    const overlayValid = overlayDomainResult.valid;
    const linearOverlayDomain: ReferenceDomain = overlayValid ? overlayDomainResult : { min: 0, max: 1, valid: false };

    // Active member derived metric samples.
    const metricDataSamples: number[] = [];
    const guideKind: 'zero' | 'unity' | undefined = metric === 'delta' ? 'zero' : metric === 'ratio' ? 'unity' : undefined;
    const guideValue = guideKind === 'zero' ? 0 : guideKind === 'unity' ? 1 : undefined;
    for (let index = 0; index < rowCount; index += 1) {
        const entry = activeApplied.rows[index]?.[metric];
        if (entry && entry.value !== null && isFiniteReferenceNumber(entry.value) && entry.reason === undefined) {
            metricDataSamples.push(entry.value);
        }
    }
    const hasUnmaskedMetric = metricDataSamples.length > 0;
    const guideAllowed = hasUnmaskedMetric && guideKind !== undefined && guideValue !== undefined;
    const metricDataDomain = paddedDomain(metricDataSamples);
    const metricDataOffset = chooseReferenceAxisOffset(metricDataDomain.min, metricDataDomain.max);
    const includeGuideInDomain = guideAllowed && guideValue !== undefined && (metric === 'ratio' || metricDataOffset === 0);
    const metricSamplesLinear = includeGuideInDomain && guideValue !== undefined ? [...metricDataSamples, guideValue] : metricDataSamples;
    let metricDomainResult = paddedDomain(metricSamplesLinear);
    const metricPreOffset = chooseReferenceAxisOffset(metricDomainResult.min, metricDomainResult.max);
    let ratioMinSpanNoteText: string | undefined;
    let ratioMinSpanApplied = false;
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
                ratioMinSpanApplied = true;
            }
        }
    }
    const metricValid = metricDomainResult.valid;
    const linearMetricDomain: ReferenceDomain = metricValid ? metricDomainResult : { min: 0, max: 1, valid: false };

    const xSamples: ScaleSample[] = [];
    for (let index = 0; index < rowCount; index += 1) {
        const row = index + 1;
        if (grid.kind === 'points') {
            xSamples.push({ value: grid.x[index], series: 'coordinate', row, role: 'coordinate' });
        } else if (grid.kind === 'bins') {
            xSamples.push({ value: grid.low[index], series: 'coordinate', row, role: 'lower-bound' });
            xSamples.push({ value: grid.high[index], series: 'coordinate', row, role: 'upper-bound' });
        }
    }
    const metricRichSamples: ScaleSample[] = [];
    for (let index = 0; index < rowCount; index += 1) {
        const entry = activeApplied.rows[index]?.[metric];
        if (entry && entry.value !== null && isFiniteReferenceNumber(entry.value) && entry.reason === undefined) {
            metricRichSamples.push({ value: entry.value, series: activeMember.displayLabel, row: index + 1, role: 'value' });
        }
    }
    if (guideAllowed && guideValue !== undefined) {
        const guideCompatible = view.derived.kind === 'log10' ? guideValue > 0 : view.derived.kind === 'symlog' ? true : false;
        if (guideCompatible) {
            metricRichSamples.push({ value: guideValue, series: 'guide', row: 0, role: 'guide' });
        }
    }

    const yTickCount = compact ? 4 : 5;
    const placeholderViewport = (orientation: 'horizontal' | 'vertical', length = 1) =>
        orientation === 'vertical' ? { start: length, end: 0, orientation } : { start: 0, end: length, orientation };
    const nonlinearMetricDomain = ratioMinSpanApplied ? { min: metricDomainResult.min, max: metricDomainResult.max } : undefined;
    const preOverlayPlanned = planSceneAxis(
        overlaySamplesRich,
        view.overlay,
        placeholderViewport('vertical', overlayHeight),
        measure,
        'overlay',
        {
            domain: { min: linearOverlayDomain.min, max: linearOverlayDomain.max },
            preferredOffset: overlayPreOffset,
            maxTickCount: yTickCount,
            compact,
            tickFontSize: fontSizeTick,
            orientation: 'vertical',
            linearDomain: linearOverlayDomain
        }
    );
    const preMetricPlanned = planSceneAxis(
        metricRichSamples,
        view.derived,
        placeholderViewport('vertical', metricHeight),
        measure,
        'derived',
        {
            domain: { min: linearMetricDomain.min, max: linearMetricDomain.max },
            nonlinearDomain: nonlinearMetricDomain,
            preferredOffset: metricPreOffset,
            maxTickCount: yTickCount,
            compact,
            tickFontSize: fontSizeTick,
            orientation: 'vertical',
            linearDomain: linearMetricDomain
        }
    );
    const preXPlanned = planSceneAxis(xSamples, view.x, placeholderViewport('horizontal'), measure, 'x', {
        domain: { min: linearXDomain.min, max: linearXDomain.max },
        maxTickCount: compact ? 4 : 6,
        compact,
        tickFontSize: fontSizeTick,
        orientation: 'horizontal',
        linearDomain: linearXDomain
    });
    for (const planned of [preOverlayPlanned, preMetricPlanned, preXPlanned]) {
        if (planned.refusal && !scaleRefusalMap.has(planned.refusal.axis)) {
            scaleRefusalMap.set(planned.refusal.axis, planned.refusal);
        }
    }
    const scaleRefusals = [...scaleRefusalMap.values()];
    let overlayAxis = preOverlayPlanned.plan;
    let metricAxis = preMetricPlanned.plan;
    let xAxis = preXPlanned.plan;

    const overlayDomain: ReferenceDomain =
        overlayAxis.scale.kind === 'linear'
            ? linearOverlayDomain
            : { min: overlayAxis.domainMin, max: overlayAxis.domainMax, valid: overlayValid };
    const metricDomain: ReferenceDomain =
        metricAxis.scale.kind === 'linear'
            ? linearMetricDomain
            : { min: metricAxis.domainMin, max: metricAxis.domainMax, valid: metricValid };

    let maxYLabelWidth = 0;
    for (const tick of [...overlayAxis.ticks, ...metricAxis.ticks]) {
        maxYLabelWidth = Math.max(maxYLabelWidth, measure(tick.label, fontSizeTick, 400));
    }
    const plotLeft = Math.min(padding + maxYLabelWidth + 6, Math.max(padding + 4, width - padding - 20));
    const plotRight = Math.max(plotLeft + 20, width - padding);
    const plotWidth = plotRight - plotLeft;

    const meaning = reference.meaning;
    const unit = meaning.unit.trim();
    const quantity = meaning.quantity.trim() || 'Value';
    const overlayTitleSource = `Source overlay \u2014 ${quantity}${unit ? ` (${unit})` : ''}${overlayAxis.scaleSuffix}`;
    const metricTitleSource = `${metricHeading(activeApplied, metric)}${metricAxis.scaleSuffix}`;
    const overlayTitleLines = wrapReferenceText(overlayTitleSource, contentWidth, fontSizeTitle, 600, measure);
    const metricTitleLines = wrapReferenceText(metricTitleSource, contentWidth, fontSizeTitle, 600, measure);
    const xTitleSource = `${meaning.coordinate.trim() || 'Coordinate'}${meaning.coordinateUnit.trim() ? ` (${meaning.coordinateUnit.trim()})` : ''}${xAxis.scaleSuffix}`;
    const xTitleLines = wrapReferenceText(xTitleSource, Math.max(20, plotWidth - 2), fontSizeAxis, 400, measure);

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

    const overlayPlanned = planSceneAxis(
        overlaySamplesRich,
        overlayAxis.scale,
        { start: overlayBottom, end: overlayTop, orientation: 'vertical' },
        measure,
        'overlay',
        {
            domain: { min: linearOverlayDomain.min, max: linearOverlayDomain.max },
            preferredOffset: overlayPreOffset,
            maxTickCount: yTickCount,
            compact,
            tickFontSize: fontSizeTick,
            orientation: 'vertical',
            linearDomain: linearOverlayDomain
        }
    );
    const metricPlanned = planSceneAxis(
        metricRichSamples,
        metricAxis.scale,
        { start: metricBottom, end: metricTop, orientation: 'vertical' },
        measure,
        'derived',
        {
            domain: { min: linearMetricDomain.min, max: linearMetricDomain.max },
            preferredOffset: metricPreOffset,
            maxTickCount: yTickCount,
            compact,
            tickFontSize: fontSizeTick,
            orientation: 'vertical',
            linearDomain: linearMetricDomain,
            nonlinearDomain: nonlinearMetricDomain
        }
    );
    const xPlanned = planSceneAxis(xSamples, xAxis.scale, { start: plotLeft, end: plotRight, orientation: 'horizontal' }, measure, 'x', {
        domain: { min: linearXDomain.min, max: linearXDomain.max },
        maxTickCount: compact ? 4 : 6,
        compact,
        tickFontSize: fontSizeTick,
        orientation: 'horizontal',
        linearDomain: linearXDomain
    });
    overlayAxis = overlayPlanned.plan;
    metricAxis = metricPlanned.plan;
    xAxis = xPlanned.plan;
    const overlayScale = (value: number): number | undefined => overlayAxis.project(value);
    const metricScale = (value: number): number | undefined => metricAxis.project(value);
    const xScale = (value: number): number | undefined => xAxis.project(value);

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
        const entry = activeApplied.rows[index]?.[metric];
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

    // X ticks.
    const rawCandidates = xTickCandidates(activeApplied, rowCount, isBins);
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
    if (xAxis.scale.kind === 'linear') {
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
            if (!Number.isFinite(boxWidth) || boxWidth > Math.max(0, width - padding * 2)) {
                continue;
            }
            const boxLeft = clamp(entry.centerX - boxWidth / 2, padding, Math.max(padding, width - padding - boxWidth));
            candidates.push({ value: entry.value, label, centerX: entry.centerX, xText: boxLeft, boxLeft, boxWidth });
        }
    } else {
        for (const tick of xAxis.ticks) {
            const boxWidth = measure(tick.label, fontSizeTick, 400);
            if (!Number.isFinite(boxWidth) || boxWidth > Math.max(0, width - padding * 2) || !Number.isFinite(tick.position)) {
                continue;
            }
            const centerX = clamp(tick.position, plotLeft, plotRight);
            const boxLeft = clamp(centerX - boxWidth / 2, padding, Math.max(padding, width - padding - boxWidth));
            candidates.push({ value: tick.value, label: tick.label, centerX, xText: boxLeft, boxLeft, boxWidth });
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
        extra: {
            dash?: string;
            strokeWidth?: number;
            guide?: 'zero' | 'unity';
            series?: ReferenceSeriesRole;
            seriesId?: string;
            seriesLabel?: string;
            seriesOrdinal?: number;
        } = {}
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
    for (const tick of overlayAxis.ticks) {
        const y = overlayScale(tick.value);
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
    for (const tick of metricAxis.ticks) {
        const y = metricScale(tick.value);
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

    // Overlay series paths/markers for every visible calculation and the reference.
    const overlayUnitValid = overlayAxis.scale.kind === 'linear' ? overlayValid : overlayDomain.valid;
    for (const series of visibleSeriesDefs) {
        const finiteRows: number[] = [];
        if (overlayUnitValid) {
            for (let index = 0; index < rowCount; index += 1) {
                if (
                    isFiniteReferenceNumber(series.values[index]) &&
                    rows[index].xValid &&
                    overlayScale(series.values[index]) !== undefined
                ) {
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
                    overlayPrimitives.push({
                        kind: 'path',
                        panel: 'overlay',
                        role: series.role,
                        className: `nuke-reference-mark nuke-reference-series nuke-reference-series-${series.role}${series.seriesClassModifier}`,
                        d,
                        ...(series.dash ? { dash: series.dash } : {}),
                        strokeWidth: 2,
                        series: series.role,
                        seriesId: series.id,
                        seriesLabel: series.label,
                        seriesOrdinal: series.ordinal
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
                    overlayPrimitives.push({
                        kind: 'path',
                        panel: 'overlay',
                        role: series.role,
                        className: `nuke-reference-mark nuke-reference-series nuke-reference-series-${series.role}${series.seriesClassModifier}`,
                        d,
                        ...(series.dash ? { dash: series.dash } : {}),
                        strokeWidth: 2,
                        series: series.role,
                        seriesId: series.id,
                        seriesLabel: series.label,
                        seriesOrdinal: series.ordinal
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
            overlayPrimitives.push({
                kind: 'marker',
                panel: 'overlay',
                shape: series.shape,
                role: series.role,
                className: `nuke-reference-marker nuke-reference-marker-${series.role}${series.markerClassModifier}`,
                cx: row.xCenter,
                cy: y,
                size: markerSize,
                rowIndex,
                seriesId: series.id,
                seriesLabel: series.label,
                seriesOrdinal: series.ordinal
            });
        }
    }

    // Uncertainty bars for visible reference/calculation series with supplied u.
    if (overlayUnitValid) {
        for (const series of seriesDefs) {
            if (!series.barsVisible || !series.uncertainty) {
                continue;
            }
            const ordinalIndex = series.role === 'reference' ? 0 : Math.max(1, series.ordinal);
            const capWidth = series.role === 'reference' ? capHalf : capHalf + 1.5 + (ordinalIndex - 1) * 1.1;
            for (let index = 0; index < rowCount; index += 1) {
                const value = series.values[index];
                const uncertainty = series.uncertainty[index];
                if (!isFiniteReferenceNumber(value) || !isFiniteReferenceNumber(uncertainty) || uncertainty <= 0) {
                    continue;
                }
                const row = rows[index];
                if (!row.xValid) {
                    continue;
                }
                const upperRaw = value + Math.abs(uncertainty);
                const lowerRaw = value - Math.abs(uncertainty);
                if (!Number.isFinite(upperRaw) || !Number.isFinite(lowerRaw)) {
                    continue;
                }
                const yUpper = overlayScale(upperRaw);
                const yLower = overlayScale(lowerRaw);
                if (yUpper === undefined || yLower === undefined) {
                    continue;
                }
                const isCalculation = series.role === 'calculation';
                pushLine(
                    overlayPrimitives,
                    'overlay',
                    'uncertainty',
                    `nuke-reference-uncertainty nuke-reference-uncertainty-bar nuke-reference-uncertainty-${series.role}${series.uncertaintyClassModifier}${
                        isCalculation ? ' nuke-reference-uncertainty-dashed' : ''
                    }`,
                    row.xCenter,
                    yUpper,
                    row.xCenter,
                    yLower,
                    {
                        strokeWidth: isCalculation ? 1.4 : 1.2,
                        series: series.role,
                        seriesId: series.id,
                        seriesLabel: series.label,
                        seriesOrdinal: series.ordinal,
                        ...(series.uncertaintyDash ? { dash: series.uncertaintyDash } : {})
                    }
                );
                const capExtra = {
                    strokeWidth: isCalculation ? 1.6 : 1.2,
                    series: series.role,
                    seriesId: series.id,
                    seriesLabel: series.label,
                    seriesOrdinal: series.ordinal,
                    ...(series.uncertaintyCapDash ? { dash: series.uncertaintyCapDash } : {})
                };
                pushLine(
                    overlayPrimitives,
                    'overlay',
                    'uncertainty',
                    `nuke-reference-uncertainty nuke-reference-uncertainty-cap nuke-reference-uncertainty-cap-${series.role}${series.uncertaintyClassModifier}`,
                    row.xCenter - capWidth,
                    yUpper,
                    row.xCenter + capWidth,
                    yUpper,
                    capExtra
                );
                pushLine(
                    overlayPrimitives,
                    'overlay',
                    'uncertainty',
                    `nuke-reference-uncertainty nuke-reference-uncertainty-cap nuke-reference-uncertainty-cap-${series.role}${series.uncertaintyClassModifier}`,
                    row.xCenter - capWidth,
                    yLower,
                    row.xCenter + capWidth,
                    yLower,
                    capExtra
                );
            }
        }
    }

    // Metric guides and active member metric series.
    let guide: { readonly kind: 'zero' | 'unity'; readonly value: number; readonly y: number } | undefined;
    const guideCompatible = guideValue !== undefined && (metricAxis.scale.kind === 'log10' ? guideValue > 0 : true);
    const guideInDomain = guideValue !== undefined && guideCompatible && guideValue >= metricDomain.min && guideValue <= metricDomain.max;
    if (guideAllowed && guideKind !== undefined && guideValue !== undefined && metricValid && guideInDomain) {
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
    const metricUnitValid = metricAxis.scale.kind === 'linear' ? metricValid : metricDomain.valid;
    if (metricUnitValid) {
        const metricPoints = (index: number): number | undefined => {
            const entry = activeApplied.rows[index]?.[metric];
            const value =
                entry && entry.value !== null && isFiniteReferenceNumber(entry.value) && entry.reason === undefined
                    ? entry.value
                    : undefined;
            return value === undefined ? undefined : metricScale(value);
        };
        if (isBins && grid.kind === 'bins') {
            let run: { readonly xLow: number; readonly xHigh: number; readonly y: number; readonly rowIndex: number }[] = [];
            const flushRun = (): void => {
                if (run.length === 0) {
                    return;
                }
                const d = binStepPath(run);
                if (d) {
                    metricPrimitives.push({
                        kind: 'path',
                        panel: 'metric',
                        role: 'metric',
                        className: 'nuke-reference-mark nuke-reference-series nuke-reference-series-metric',
                        d,
                        strokeWidth: 2,
                        series: 'metric',
                        seriesId: activeMember.id,
                        seriesLabel: activeMember.displayLabel,
                        seriesOrdinal: activeMember.ordinal
                    });
                }
                run = [];
            };
            for (let index = 0; index < rowCount; index += 1) {
                const y = metricPoints(index);
                if (y === undefined || !rows[index].xValid) {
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
                if (xLow === undefined || xHigh === undefined) {
                    flushRun();
                    continue;
                }
                const previous = run[run.length - 1];
                if (previous && grid.high[previous.rowIndex] !== low) {
                    flushRun();
                }
                run.push({ xLow, xHigh, y, rowIndex: index });
                metricPrimitives.push({
                    kind: 'marker',
                    panel: 'metric',
                    shape: 'diamond',
                    role: 'metric',
                    className: 'nuke-reference-marker nuke-reference-marker-metric',
                    cx: rows[index].xCenter,
                    cy: y,
                    size: markerSize,
                    rowIndex: index,
                    seriesId: activeMember.id,
                    seriesLabel: activeMember.displayLabel,
                    seriesOrdinal: activeMember.ordinal
                });
            }
            flushRun();
        } else {
            let run: PointValue[] = [];
            const flushRun = (): void => {
                const d = pointPath(run);
                if (d) {
                    metricPrimitives.push({
                        kind: 'path',
                        panel: 'metric',
                        role: 'metric',
                        className: 'nuke-reference-mark nuke-reference-series nuke-reference-series-metric',
                        d,
                        strokeWidth: 2,
                        series: 'metric',
                        seriesId: activeMember.id,
                        seriesLabel: activeMember.displayLabel,
                        seriesOrdinal: activeMember.ordinal
                    });
                }
                run = [];
            };
            for (let index = 0; index < rowCount; index += 1) {
                const y = metricPoints(index);
                if (y === undefined || !rows[index].xValid) {
                    flushRun();
                    continue;
                }
                run.push({ x: rows[index].xCenter, y, rowIndex: index });
                metricPrimitives.push({
                    kind: 'marker',
                    panel: 'metric',
                    shape: 'diamond',
                    role: 'metric',
                    className: 'nuke-reference-marker nuke-reference-marker-metric',
                    cx: rows[index].xCenter,
                    cy: y,
                    size: markerSize,
                    rowIndex: index,
                    seriesId: activeMember.id,
                    seriesLabel: activeMember.displayLabel,
                    seriesOrdinal: activeMember.ordinal
                });
            }
            flushRun();
        }
    }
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

    const enrichedRows: ReferenceRowGeometry[] = rows.map((row) => {
        const refValue = reference.values[row.index];
        const entry = activeApplied.rows[row.index]?.[metric];
        const metricValue =
            entry && entry.value !== null && isFiniteReferenceNumber(entry.value) && entry.reason === undefined ? entry.value : undefined;
        const referenceY = model.referenceVisible && isFiniteReferenceNumber(refValue) ? overlayScale(refValue) : undefined;
        const memberY: Record<string, number> = {};
        for (const member of model.visibleMembers) {
            const value = member.calculation.values[row.index];
            if (isFiniteReferenceNumber(value)) {
                const projected = overlayScale(value);
                if (projected !== undefined) {
                    memberY[member.id] = projected;
                }
            }
        }
        const activeValue = activeMember.calculation.values[row.index];
        const calculationY = isFiniteReferenceNumber(activeValue) ? overlayScale(activeValue) : undefined;
        const metricY = metricValue !== undefined ? metricScale(metricValue) : undefined;
        return {
            ...row,
            ...(referenceY !== undefined ? { referenceY } : {}),
            ...(calculationY !== undefined ? { calculationY } : {}),
            ...(metricY !== undefined ? { metricY } : {}),
            memberY
        };
    });

    const sceneNotes: string[] = [];
    if (ratioMinSpanNoteText) {
        sceneNotes.push(ratioMinSpanNoteText);
    }
    if (xAxis.scale.kind !== 'linear') {
        sceneNotes.push(`X axis scale: ${xAxis.scaleDescriptor}; raw values in table and CSV are unchanged.`);
    }
    if (overlayAxis.scale.kind !== 'linear') {
        sceneNotes.push(`Overlay y-axis scale: ${overlayAxis.scaleDescriptor}; raw values in table and CSV are unchanged.`);
    }
    if (metricAxis.scale.kind !== 'linear') {
        sceneNotes.push(`Metric y-axis scale: ${metricAxis.scaleDescriptor}; raw values in table and CSV are unchanged.`);
    }
    for (const scaleRefusal of scaleRefusals) {
        sceneNotes.push(`${scaleRefusal.message} Display kept linear for that axis.`);
    }
    if (model.hiddenCount > 0) {
        sceneNotes.push(`Hidden calculations: ${model.hiddenCount}. Values remain in the table and CSV.`);
    }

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
    const scaleAria = `Axis scales: X ${xAxis.scaleDescriptor}; overlay ${overlayAxis.scaleDescriptor}; metric ${metricAxis.scaleDescriptor}.`;
    const offsetAria = offsetAriaParts.length > 0 ? ` ${offsetAriaParts.join(' ')}` : '';
    const noteAria = sceneNotes.length > 0 ? ` ${sceneNotes.join(' ')}` : '';
    const ariaLabel = `Active calculation: ${activeMember.displayLabel}. Reference comparison overlay and ${metricHeading(activeApplied, metric)}${metricAxis.scaleSuffix} for ${reference.source.label} and ${visibleMemberLabels.join(', ')}. ${rowCount} rows. ${formatMaskSummary(activeApplied)}. ${scaleAria}${offsetAria}${noteAria} Values are available in the table.`;

    const uncertaintyDisplay = {
        reference: referenceBars,
        calculation: model.visibleMembers.some((member) => seriesDefs.some((def) => def.id === member.id && def.barsVisible))
    };
    const uncertaintySeriesDisplay: Record<string, boolean> = {};
    const uncertaintySeriesLabels: Record<string, string> = {};
    for (const series of seriesDefs) {
        uncertaintySeriesDisplay[series.id] = series.barsVisible;
        uncertaintySeriesLabels[series.id] = series.label;
    }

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
            residualMin: overlayAxis.transformMin,
            residualMax: overlayAxis.transformMax,
            offset: overlayAxis.offset,
            ...(overlayAxis.offsetLabel ? { offsetLabel: overlayAxis.offsetLabel } : {}),
            titleLines: overlayTitleLines,
            scale: overlayAxis.scale,
            scaleLabel: overlayAxis.scaleLabel,
            scaleDescriptor: overlayAxis.scaleDescriptor,
            scaleSuffix: overlayAxis.scaleSuffix
        },
        metric: {
            top: metricTop,
            bottom: metricBottom,
            left: plotLeft,
            right: plotRight,
            yMin: metricDomain.min,
            yMax: metricDomain.max,
            residualMin: metricAxis.transformMin,
            residualMax: metricAxis.transformMax,
            offset: metricAxis.offset,
            ...(metricAxis.offsetLabel ? { offsetLabel: metricAxis.offsetLabel } : {}),
            titleLines: metricTitleLines,
            scale: metricAxis.scale,
            scaleLabel: metricAxis.scaleLabel,
            scaleDescriptor: metricAxis.scaleDescriptor,
            scaleSuffix: metricAxis.scaleSuffix
        },
        rows: enrichedRows,
        xOffset: xAxis.offset,
        ...(xAxis.offsetLabel ? { xOffsetLabel: xAxis.offsetLabel } : {}),
        notes: sceneNotes,
        ...(guide ? { guide } : {}),
        primitives: [...overlayPrimitives, ...metricPrimitives],
        ariaLabel,
        view,
        scales: { x: xAxis.scale, overlay: overlayAxis.scale, derived: metricAxis.scale },
        scaleDescriptors: {
            x: xAxis.scaleDescriptor,
            overlay: overlayAxis.scaleDescriptor,
            derived: metricAxis.scaleDescriptor
        },
        ...(scaleRefusals.length > 0 ? { scaleRefusal: scaleRefusals[0] } : {}),
        uncertaintyDisplay,
        visibleSeries: { reference: model.referenceVisible, calculation: model.visibleMembers.length > 0 },
        grouped: true,
        multiMember: model.multiMember,
        hiddenCount: model.hiddenCount,
        hiddenMemberLabels,
        visibleMemberLabels,
        memberLabels: model.members.map((member) => member.displayLabel),
        activeMemberLabel: activeMember.displayLabel,
        visibleSeriesIds: model.visibleMembers.map((member) => member.id),
        uncertaintySeriesDisplay,
        uncertaintySeriesLabels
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
    readonly view?: PlotView;
    readonly group?: AppliedGroup;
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

function calculationColorForOrdinal(palette: ReferenceChartPalette, ordinal: number | undefined): string {
    if (ordinal === 3) {
        return palette.calculation3;
    }
    if (ordinal === 2) {
        return palette.calculation2;
    }
    return palette.calculation;
}

function uncertaintyColorForSeries(
    palette: ReferenceChartPalette,
    series: ReferenceSeriesRole | undefined,
    ordinal: number | undefined
): string {
    if (series === 'calculation') {
        if (ordinal === 3) {
            return palette.uncertaintyCalculation3;
        }
        if (ordinal === 2) {
            return palette.uncertaintyCalculation2;
        }
        return palette.uncertaintyCalculation;
    }
    return palette.uncertainty;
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
        const stroke =
            primitive.role === 'uncertainty'
                ? uncertaintyColorForSeries(palette, primitive.series, primitive.seriesOrdinal)
                : primitive.role === 'calculation'
                  ? calculationColorForOrdinal(palette, primitive.seriesOrdinal)
                  : strokeColorForRole(primitive.role, palette);
        const widthAttr =
            primitive.strokeWidth !== undefined && Number.isFinite(primitive.strokeWidth)
                ? primitive.strokeWidth
                : primitive.role === 'grid' || primitive.role === 'axis'
                  ? 1
                  : 2;
        const dashAttr = primitive.dash ? ` stroke-dasharray="${escapeXmlAttr(primitive.dash)}"` : '';
        const guideAttr = primitive.guide ? ` data-guide="${primitive.guide}"` : '';
        const seriesAttr = primitive.series ? ` data-series="${primitive.series}"` : '';
        const ordinalAttr = primitive.seriesOrdinal !== undefined ? ` data-series-ordinal="${primitive.seriesOrdinal}"` : '';
        return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${stroke}" stroke-width="${widthAttr}"${dashAttr} fill="none" class="${escapeXmlAttr(primitive.className)}"${seriesAttr}${ordinalAttr}${guideAttr} />`;
    }
    if (primitive.kind === 'path') {
        if (/(?:NaN|Infinity|undefined)/.test(primitive.d)) {
            return '';
        }
        const stroke =
            primitive.role === 'calculation'
                ? calculationColorForOrdinal(palette, primitive.seriesOrdinal)
                : strokeColorForRole(primitive.role, palette);
        const widthAttr = primitive.strokeWidth !== undefined && Number.isFinite(primitive.strokeWidth) ? primitive.strokeWidth : 2;
        const dashAttr = primitive.dash ? ` stroke-dasharray="${escapeXmlAttr(primitive.dash)}"` : '';
        const ordinalAttr = primitive.seriesOrdinal !== undefined ? ` data-series-ordinal="${primitive.seriesOrdinal}"` : '';
        return `<path d="${escapeXmlAttr(primitive.d)}" fill="none" stroke="${stroke}" stroke-width="${widthAttr}" stroke-linecap="round" stroke-linejoin="round"${dashAttr} class="${escapeXmlAttr(primitive.className)}" data-series="${primitive.series}"${ordinalAttr} />`;
    }
    if (primitive.kind === 'marker') {
        const fill =
            primitive.role === 'calculation'
                ? calculationColorForOrdinal(palette, primitive.seriesOrdinal)
                : fillColorForRole(primitive.role, palette);
        const stroke = palette.background;
        const ordinalAttr = primitive.seriesOrdinal !== undefined ? ` data-series-ordinal="${primitive.seriesOrdinal}"` : '';
        const seriesAttr = `data-series="${primitive.role}"${ordinalAttr}`;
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
        if (primitive.shape === 'triangle') {
            const cx = formatSvgCoord(primitive.cx);
            const top = formatSvgCoord(primitive.cy - primitive.size);
            const bottom = formatSvgCoord(primitive.cy + primitive.size);
            const left = formatSvgCoord(primitive.cx - primitive.size);
            const right = formatSvgCoord(primitive.cx + primitive.size);
            if (cx === undefined || top === undefined || bottom === undefined || left === undefined || right === undefined) {
                return '';
            }
            const points = [`${cx},${top}`, `${right},${bottom}`, `${left},${bottom}`].join(' ');
            return `<polygon points="${points}" fill="${fill}" stroke="${stroke}" stroke-width="1" class="${escapeXmlAttr(primitive.className)}" ${seriesAttr} />`;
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

export function referenceUncertaintyWording(applied: Applied, view?: Pick<PlotView, 'uncertaintyIds' | 'visibleIds'>): string {
    const states = resolveReferenceUncertaintyDisplayState(applied, view);
    const ref = states.reference;
    const calc = states.calculation;
    const calcDrawnPhrase =
        ' Calculation supplied absolute standard uncertainty y \u00b1 u bars are drawn on the source overlay with distinct dashed bars and wider caps; no propagation, fitting or statistical significance is implied.';
    const calcTablePhrase = ' Calculation supplied uncertainty values appear in the table and CSV only.';
    let base: string;
    if (!ref.supplied) {
        base = 'Supplied uncertainty: none supplied for the reference.';
    } else if (ref.drawn) {
        base =
            'Supplied uncertainty: reference absolute standard uncertainty y \u00b1 u bars are drawn on the source overlay only as provided; no propagation.';
    } else if (!ref.visible) {
        base =
            'Supplied uncertainty: reference series is hidden; its supplied uncertainty values remain in the table and CSV; no uncertainty bars are drawn. No propagation.';
    } else if (!ref.selected) {
        base =
            'Supplied uncertainty: reference absolute standard uncertainty values are supplied; bars are hidden in the chart and values remain in the table and CSV. No propagation.';
    } else if (!ref.positive) {
        base =
            'Supplied uncertainty: reference supplied uncertainty values are zero; no uncertainty bars are drawn; values remain in the table and CSV. No propagation.';
    } else {
        base =
            'Supplied uncertainty: reference absolute standard uncertainty values are supplied; bars are hidden in the chart and values remain in the table and CSV. No propagation.';
    }
    if (!calc.supplied) {
        return base;
    }
    if (calc.drawn) {
        return `${base}${calcDrawnPhrase}`;
    }
    if (!calc.visible) {
        return `${base} Calculation series is hidden; its supplied uncertainty values remain in the table and CSV; no uncertainty bars are drawn.`;
    }
    if (calc.selected && !calc.positive) {
        return `${base} Calculation supplied uncertainty values are zero; no uncertainty bars are drawn; values remain in the table and CSV.`;
    }
    return `${base}${calcTablePhrase}`;
}

export function referenceGroupUncertaintyWording(
    applied: Applied,
    group: AppliedGroup | undefined,
    view?: PlotView,
    visibleOnly = false
): string {
    if (!group) {
        return referenceUncertaintyWording(applied, view);
    }
    const model = resolveReferenceGroupModel(applied, view, group, view?.metric ?? 'delta');
    const effectiveView = model.view;
    const referenceState = resolveReferenceUncertaintySeriesState(model.reference, {
        visible: true,
        selected: effectiveView.uncertaintyIds.includes('reference')
    });
    if (
        !referenceState.supplied &&
        !model.members.some((member) => (!visibleOnly || member.visible) && hasSuppliedUncertainty(member.calculation))
    ) {
        return 'No uncertainty supplied.';
    }
    const parts: string[] = [];
    if (!referenceState.supplied) {
        parts.push('none supplied for the reference');
    } else if (referenceState.drawn) {
        parts.push('reference absolute standard uncertainty y \u00b1 u bars are drawn on the source overlay as provided');
    } else if (!referenceState.selected) {
        parts.push('reference absolute standard uncertainty bars are hidden in the chart; values remain in the table and CSV');
    } else {
        parts.push('reference supplied uncertainty values are zero; no bars are drawn; values remain in the table and CSV');
    }
    for (const member of model.members) {
        if (visibleOnly && !member.visible) {
            continue;
        }
        const state = resolveReferenceUncertaintySeriesState(member.calculation, {
            visible: member.visible,
            selected: effectiveView.uncertaintyIds.includes(member.id)
        });
        const label = model.multiMember ? member.displayLabel : 'Calculation';
        if (!state.supplied) {
            parts.push(`${label}: unavailable (no supplied uncertainty)`);
        } else if (state.drawn) {
            parts.push(
                `${label}: absolute standard uncertainty y \u00b1 u bars are drawn on the source overlay with distinct line style and caps`
            );
        } else if (!state.visible) {
            parts.push(`${label}: series is hidden from the chart; bars are not drawn; values remain in the table, CSV and snapshot`);
        } else if (!state.selected) {
            parts.push(`${label}: supplied uncertainty bars are hidden in the chart; values remain in the table and CSV`);
        } else {
            parts.push(`${label}: supplied uncertainty values are zero; no bars are drawn; values remain in the table and CSV`);
        }
    }
    return `Supplied uncertainty: ${parts.join('; ')}. No propagation, fitting or statistical significance is implied.`;
}

const DESCRIPTIVE_NOTE = 'Descriptive comparison: no propagation, fitting, statistical significance or paper replication is implied.';

/** Build the deterministic standalone SVG used for PNG export. Pure and DOM-free. */
export function buildReferenceFigureSvg(applied: Applied, metric: Metric, options: ReferenceFigureSvgOptions = {}): string {
    if (options.group) {
        return buildReferenceGroupFigureSvg(applied, metric, options.group, options);
    }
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

    // Legend with matching dash and marker-shape swatches plus uncertainty
    // display states and the descriptive note, all inside the legend group.
    const sceneViewForLegend = normalizeSceneView(applied, metric, options.view);
    const singleLegendStates = resolveReferenceUncertaintyDisplayState(applied, sceneViewForLegend);
    const legendItems: readonly {
        readonly label: string;
        readonly kind: 'series' | 'uncertainty';
        readonly series: 'reference' | 'calculation';
    }[] = [
        {
            label: `Reference${sceneViewForLegend.visibleIds.includes('reference') ? '' : ' (hidden)'}`,
            kind: 'series',
            series: 'reference'
        },
        {
            label: `Calculation${sceneViewForLegend.visibleIds.includes('calculation') ? '' : ' (hidden)'}`,
            kind: 'series',
            series: 'calculation'
        },
        {
            label: `Reference uncertainty bars: ${referenceUncertaintyStateText(singleLegendStates.reference)}`,
            kind: 'uncertainty',
            series: 'reference'
        },
        {
            label: `Calculation uncertainty bars: ${referenceUncertaintyStateText(singleLegendStates.calculation)}`,
            kind: 'uncertainty',
            series: 'calculation'
        }
    ];
    let legendCursorX = padding;
    let legendRowTop = cursor;
    let legendRowHeight = 0;
    const legendLineHeight = Math.round(EXPORT_LEGEND_FONT_SIZE * 1.4);
    const legendLabelWidth = Math.max(40, contentWidth - EXPORT_LEGEND_SWATCH_WIDTH - EXPORT_LEGEND_SWATCH_GAP);
    for (const item of legendItems) {
        if (item.kind === 'uncertainty' && !singleLegendStates[item.series].supplied) {
            continue;
        }
        const labelLines = wrapReferenceText(item.label, legendLabelWidth, EXPORT_LEGEND_FONT_SIZE, 500, measure);
        if (labelLines.length === 0) {
            continue;
        }
        let maxLineWidth = 0;
        for (const line of labelLines) {
            const lineWidth = measure(line, EXPORT_LEGEND_FONT_SIZE, 500);
            if (Number.isFinite(lineWidth) && lineWidth > maxLineWidth) {
                maxLineWidth = lineWidth;
            }
        }
        const itemWidth = EXPORT_LEGEND_SWATCH_WIDTH + EXPORT_LEGEND_SWATCH_GAP + maxLineWidth;
        if (!Number.isFinite(itemWidth) || itemWidth < 0) {
            continue;
        }
        if (legendCursorX > padding && legendCursorX + itemWidth > width - padding) {
            legendCursorX = padding;
            legendRowTop += Math.max(EXPORT_LEGEND_ROW_HEIGHT, legendRowHeight);
            legendRowHeight = 0;
        }
        const itemHeight = Math.max(EXPORT_LEGEND_ROW_HEIGHT, labelLines.length * legendLineHeight + 2);
        const cy = legendRowTop + 9;
        const color =
            item.kind === 'uncertainty'
                ? uncertaintyColorForSeries(palette, item.series, undefined)
                : item.series === 'reference'
                  ? palette.reference
                  : palette.calculation;
        const dash =
            item.kind === 'uncertainty'
                ? item.series === 'calculation'
                    ? ' stroke-dasharray="2 2"'
                    : ''
                : item.series === 'calculation'
                  ? ` stroke-dasharray="${CALCULATION_DASH}"`
                  : '';
        const x1 = formatSvgCoord(legendCursorX);
        const x2 = formatSvgCoord(legendCursorX + EXPORT_LEGEND_SWATCH_WIDTH);
        const lineY = formatSvgCoord(cy);
        const lineClass =
            item.kind === 'uncertainty'
                ? 'nuke-reference-legend-swatch-line nuke-reference-legend-swatch-uncertainty'
                : 'nuke-reference-legend-swatch-line';
        if (x1 !== undefined && x2 !== undefined && lineY !== undefined) {
            legendSwatches.push(
                `<line x1="${x1}" y1="${lineY}" x2="${x2}" y2="${lineY}" stroke="${color}" stroke-width="2"${dash} fill="none" class="${lineClass}" />`
            );
            if (item.kind === 'uncertainty') {
                const capTop = formatSvgCoord(cy - 3.5);
                const capBottom = formatSvgCoord(cy + 3.5);
                if (capTop !== undefined && capBottom !== undefined) {
                    legendSwatches.push(
                        `<line x1="${x1}" y1="${capTop}" x2="${x1}" y2="${capBottom}" stroke="${color}" stroke-width="1.5" class="nuke-reference-legend-swatch-uncertainty-cap" />`
                    );
                    legendSwatches.push(
                        `<line x1="${x2}" y1="${capTop}" x2="${x2}" y2="${capBottom}" stroke="${color}" stroke-width="1.5" class="nuke-reference-legend-swatch-uncertainty-cap" />`
                    );
                }
            }
        }
        const centerX = legendCursorX + EXPORT_LEGEND_SWATCH_WIDTH / 2;
        const centerXCoord = formatSvgCoord(centerX);
        if (item.kind === 'series' && centerXCoord !== undefined && lineY !== undefined) {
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
        for (let lineIndex = 0; lineIndex < labelLines.length; lineIndex += 1) {
            legendTexts.push({
                x: legendCursorX + EXPORT_LEGEND_SWATCH_WIDTH + EXPORT_LEGEND_SWATCH_GAP,
                y: legendRowTop + 13 + lineIndex * legendLineHeight,
                text: labelLines[lineIndex],
                fontSize: EXPORT_LEGEND_FONT_SIZE,
                fontWeight: 500,
                anchor: 'start',
                fill: 'ink',
                className: 'nuke-reference-export-legend-label'
            });
        }
        legendRowHeight = Math.max(legendRowHeight, itemHeight);
        legendCursorX += itemWidth + EXPORT_LEGEND_ITEM_GAP;
    }
    cursor = legendRowTop + Math.max(EXPORT_LEGEND_ROW_HEIGHT, legendRowHeight) + 4;
    cursor = makeTextLayout(
        legendTexts,
        DESCRIPTIVE_NOTE,
        padding,
        cursor,
        contentWidth,
        EXPORT_LEGEND_FONT_SIZE,
        400,
        Math.round(EXPORT_LEGEND_FONT_SIZE * 1.4),
        'muted',
        'nuke-reference-export-legend-note',
        measure
    );
    const scene = buildReferenceChartScene(applied, metric, {
        width,
        padding,
        compact: false,
        overlayHeight: options.overlayHeight ?? 205,
        metricHeight: options.metricHeight ?? 140,
        measureText: measure,
        ...(options.view ? { view: options.view } : {})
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
        `Reference source: ${reference.source.label} (${sourceKindLabel(reference.source.kind)}; evidence ${evidenceLabel(reference.source.evidence)})`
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
        `Calculation source: ${calculation.source.label} (${sourceKindLabel(calculation.source.kind)}${calcRun ? `; run ${calcRun}` : ''}; evidence ${evidenceLabel(calculation.source.evidence)})`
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
    addProvenanceLine(referenceUncertaintyWording(applied, scene.view));
    const scaleState = scene.scales ?? {
        x: { kind: 'linear' as const },
        overlay: { kind: 'linear' as const },
        derived: { kind: 'linear' as const }
    };
    const scaleDescriptors = scene.scaleDescriptors ?? {
        x: scaleLabel(scaleState.x),
        overlay: scaleLabel(scaleState.overlay),
        derived: scaleLabel(scaleState.derived)
    };
    addProvenanceLine(
        `Axes: X ${scaleDescriptors.x}${scene.xOffsetLabel ? ` [offset ${scene.xOffsetLabel}]` : ''}; overlay Y ${scaleDescriptors.overlay}${scene.overlay.offsetLabel ? ` [offset ${scene.overlay.offsetLabel}]` : ''}; metric Y ${scaleDescriptors.derived}${scene.metric.offsetLabel ? ` [offset ${scene.metric.offsetLabel}]` : ''}.`
    );
    const uncertaintyDisplay = scene.uncertaintyDisplay ?? { reference: sourceUncertaintyPresent(reference), calculation: false };
    const visibleSeries = scene.visibleSeries ?? { reference: true, calculation: true };
    addProvenanceLine(
        `Displayed uncertainty bars: reference ${uncertaintyDisplay.reference ? 'on' : 'off'}; calculation ${uncertaintyDisplay.calculation ? 'on' : 'off'}. Visible series: reference ${visibleSeries.reference ? 'shown' : 'hidden'}; calculation ${visibleSeries.calculation ? 'shown' : 'hidden'}.`
    );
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
    const exportScaleParts = scene.scaleDescriptors
        ? [
              `X axis scale ${scene.scaleDescriptors.x}.`,
              `Overlay y-axis scale ${scene.scaleDescriptors.overlay}.`,
              `Metric y-axis scale ${scene.scaleDescriptors.derived}.`
          ]
        : [];
    const exportBanner = [...exportScaleParts, ...exportOffsetParts, ...scene.notes].join(' ');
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

function buildReferenceGroupFigureSvg(applied: Applied, metric: Metric, group: AppliedGroup, options: ReferenceFigureSvgOptions): string {
    const requestedWidth =
        Number.isFinite(options.width) && (options.width as number) > 0 ? Math.floor(options.width as number) : REFERENCE_EXPORT_WIDTH;
    const width = Math.max(REFERENCE_CHART_MIN_WIDTH, requestedWidth);
    const padding = REFERENCE_EXPORT_PADDING;
    const contentWidth = Math.max(40, width - padding * 2);
    const theme: ReferenceTheme = options.theme === 'dark' ? 'dark' : 'light';
    const palette = referencePalette(theme);
    const measure = options.measureText ?? estimateReferenceTextWidth;
    const model = resolveReferenceGroupModel(applied, options.view, group, metric);
    const reference = model.reference;
    const activeApplied = model.activeApplied;
    const activeLabel = model.multiMember ? model.activeMember.displayLabel : 'Calculation';
    const visibleLabels = model.visibleMembers.map((member) => (model.multiMember ? member.displayLabel : 'Calculation'));
    const hiddenCount = model.hiddenCount;
    const rowCount = reference.values.length;

    const headerLines: ExportTextLine[] = [];
    const legendTexts: ExportTextLine[] = [];
    const provenanceLines: ExportTextLine[] = [];
    const legendSwatches: string[] = [];
    let cursor = padding;
    const titleSource = `Reference comparison: ${reference.source.label} vs ${visibleLabels.join(', ')}`;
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
    const subtitle = `Reference evidence: ${evidenceLabel(reference.source.evidence)} \u00b7 Displayed calculations: ${visibleLabels.join(', ')} (${hiddenCount} hidden) \u00b7 Active: ${activeLabel} \u00b7 ${samplingLabel(reference.meaning.sampling)} \u00b7 ${reference.grid.kind === 'bins' ? 'contiguous bins' : 'points'} \u00b7 ${rowCount} rows \u00b7 Metric: ${metricLabel(activeApplied, metric)}`;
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

    // Legend shows Reference plus the visible calculations and the uncertainty
    // display states, with hidden counts and descriptive note inside the group.
    const groupLegendView = model.view;
    const referenceLegendUncertainty = resolveReferenceUncertaintySeriesState(model.reference, {
        visible: model.referenceVisible,
        selected: groupLegendView.uncertaintyIds.includes('reference')
    });
    const memberLegendUncertainties = model.visibleMembers.map((member) => ({
        member,
        state: resolveReferenceUncertaintySeriesState(member.calculation, {
            visible: member.visible,
            selected: groupLegendView.uncertaintyIds.includes(member.id)
        })
    }));
    const legendItems: readonly {
        readonly label: string;
        readonly kind: 'series' | 'uncertainty';
        readonly shape?: ReferenceMarkerShape;
        readonly dash?: string;
        readonly color: string;
        readonly ordinal: number;
    }[] = [
        { label: 'Reference', kind: 'series', shape: 'circle', color: palette.reference, ordinal: 0 },
        ...model.visibleMembers.map((member) => ({
            label: model.multiMember ? member.displayLabel : 'Calculation',
            kind: 'series' as const,
            shape: member.markerShape,
            dash: member.dash,
            color: calculationColorForOrdinal(palette, member.ordinal),
            ordinal: member.ordinal
        })),
        {
            label: `Reference uncertainty bars: ${referenceUncertaintyStateText(referenceLegendUncertainty)}`,
            kind: 'uncertainty',
            color: uncertaintyColorForSeries(palette, 'reference', undefined),
            ordinal: 0
        },
        ...memberLegendUncertainties
            .filter((entry) => entry.state.supplied)
            .map((entry) => ({
                label: `${model.multiMember ? entry.member.displayLabel : 'Calculation'} uncertainty bars: ${referenceUncertaintyStateText(entry.state)}`,
                kind: 'uncertainty' as const,
                dash: entry.member.uncertaintyDash,
                color: uncertaintyColorForSeries(palette, 'calculation', entry.member.ordinal),
                ordinal: entry.member.ordinal
            }))
    ];
    let legendCursorX = padding;
    let legendRowTop = cursor;
    let legendRowHeight = 0;
    const legendLineHeight = Math.round(EXPORT_LEGEND_FONT_SIZE * 1.4);
    const legendLabelWidth = Math.max(40, contentWidth - EXPORT_LEGEND_SWATCH_WIDTH - EXPORT_LEGEND_SWATCH_GAP);
    for (const item of legendItems) {
        if (item.kind === 'uncertainty' && item.ordinal === 0 && !referenceLegendUncertainty.supplied) {
            continue;
        }
        const labelLines = wrapReferenceText(item.label, legendLabelWidth, EXPORT_LEGEND_FONT_SIZE, 500, measure);
        if (labelLines.length === 0) {
            continue;
        }
        let maxLineWidth = 0;
        for (const line of labelLines) {
            const lineWidth = measure(line, EXPORT_LEGEND_FONT_SIZE, 500);
            if (Number.isFinite(lineWidth) && lineWidth > maxLineWidth) {
                maxLineWidth = lineWidth;
            }
        }
        const itemWidth = EXPORT_LEGEND_SWATCH_WIDTH + EXPORT_LEGEND_SWATCH_GAP + maxLineWidth;
        if (!Number.isFinite(itemWidth) || itemWidth < 0) {
            continue;
        }
        if (legendCursorX > padding && legendCursorX + itemWidth > width - padding) {
            legendCursorX = padding;
            legendRowTop += Math.max(EXPORT_LEGEND_ROW_HEIGHT, legendRowHeight);
            legendRowHeight = 0;
        }
        const itemHeight = Math.max(EXPORT_LEGEND_ROW_HEIGHT, labelLines.length * legendLineHeight + 2);
        const cy = legendRowTop + 9;
        const x1 = formatSvgCoord(legendCursorX);
        const x2 = formatSvgCoord(legendCursorX + EXPORT_LEGEND_SWATCH_WIDTH);
        const lineY = formatSvgCoord(cy);
        if (x1 !== undefined && x2 !== undefined && lineY !== undefined) {
            const dash = item.dash ? ` stroke-dasharray="${escapeXmlAttr(item.dash)}"` : '';
            const ordinalAttr = item.ordinal > 0 ? ` data-series-ordinal="${item.ordinal}"` : '';
            const lineClass =
                item.kind === 'uncertainty'
                    ? 'nuke-reference-legend-swatch-line nuke-reference-legend-swatch-uncertainty'
                    : 'nuke-reference-legend-swatch-line';
            legendSwatches.push(
                `<line x1="${x1}" y1="${lineY}" x2="${x2}" y2="${lineY}" stroke="${item.color}" stroke-width="2"${dash} fill="none" class="${lineClass}"${ordinalAttr} />`
            );
            if (item.kind === 'uncertainty') {
                const capTop = formatSvgCoord(cy - 3.5);
                const capBottom = formatSvgCoord(cy + 3.5);
                if (capTop !== undefined && capBottom !== undefined) {
                    legendSwatches.push(
                        `<line x1="${x1}" y1="${capTop}" x2="${x1}" y2="${capBottom}" stroke="${item.color}" stroke-width="1.5" class="nuke-reference-legend-swatch-uncertainty-cap" />`
                    );
                    legendSwatches.push(
                        `<line x1="${x2}" y1="${capTop}" x2="${x2}" y2="${capBottom}" stroke="${item.color}" stroke-width="1.5" class="nuke-reference-legend-swatch-uncertainty-cap" />`
                    );
                }
            }
        }
        const centerX = legendCursorX + EXPORT_LEGEND_SWATCH_WIDTH / 2;
        const centerXCoord = formatSvgCoord(centerX);
        if (item.kind === 'series' && centerXCoord !== undefined && lineY !== undefined) {
            if (item.shape === 'circle') {
                legendSwatches.push(
                    `<circle cx="${centerXCoord}" cy="${lineY}" r="3" fill="${item.color}" class="nuke-reference-legend-swatch-marker" />`
                );
            } else if (item.shape === 'square') {
                const boxX = formatSvgCoord(centerX - 2.5);
                const boxY = formatSvgCoord(cy - 2.5);
                if (boxX !== undefined && boxY !== undefined) {
                    legendSwatches.push(
                        `<rect x="${boxX}" y="${boxY}" width="5" height="5" fill="${item.color}" class="nuke-reference-legend-swatch-marker" />`
                    );
                }
            } else if (item.shape === 'diamond') {
                const points = [
                    `${centerXCoord},${formatSvgCoord(cy - 3.5)}`,
                    `${formatSvgCoord(centerX + 3.5)},${lineY}`,
                    `${centerXCoord},${formatSvgCoord(cy + 3.5)}`,
                    `${formatSvgCoord(centerX - 3.5)},${lineY}`
                ].join(' ');
                legendSwatches.push(`<polygon points="${points}" fill="${item.color}" class="nuke-reference-legend-swatch-marker" />`);
            } else {
                const points = [
                    `${centerXCoord},${formatSvgCoord(cy - 3.5)}`,
                    `${formatSvgCoord(centerX + 3.5)},${formatSvgCoord(cy + 3)}`,
                    `${formatSvgCoord(centerX - 3.5)},${formatSvgCoord(cy + 3)}`
                ].join(' ');
                legendSwatches.push(`<polygon points="${points}" fill="${item.color}" class="nuke-reference-legend-swatch-marker" />`);
            }
        }
        for (let lineIndex = 0; lineIndex < labelLines.length; lineIndex += 1) {
            legendTexts.push({
                x: legendCursorX + EXPORT_LEGEND_SWATCH_WIDTH + EXPORT_LEGEND_SWATCH_GAP,
                y: legendRowTop + 13 + lineIndex * legendLineHeight,
                text: labelLines[lineIndex],
                fontSize: EXPORT_LEGEND_FONT_SIZE,
                fontWeight: 500,
                anchor: 'start',
                fill: 'ink',
                className: 'nuke-reference-export-legend-label'
            });
        }
        legendRowHeight = Math.max(legendRowHeight, itemHeight);
        legendCursorX += itemWidth + EXPORT_LEGEND_ITEM_GAP;
    }
    cursor = legendRowTop + Math.max(EXPORT_LEGEND_ROW_HEIGHT, legendRowHeight) + 4;
    const addGroupLegendLine = (text: string, className = 'nuke-reference-export-legend-note'): void => {
        cursor = makeTextLayout(
            legendTexts,
            text,
            padding,
            cursor,
            contentWidth,
            EXPORT_LEGEND_FONT_SIZE,
            400,
            Math.round(EXPORT_LEGEND_FONT_SIZE * 1.4),
            'muted',
            className,
            measure
        );
    };
    addGroupLegendLine(
        hiddenCount > 0
            ? `Hidden calculations: ${hiddenCount} - excluded from curves and legend; retained in table, CSV and snapshot.`
            : 'Hidden calculations: 0.',
        'nuke-reference-export-hidden-note'
    );
    addGroupLegendLine(DESCRIPTIVE_NOTE);
    cursor += 4;

    const scene = buildReferenceChartScene(applied, metric, {
        width,
        padding,
        compact: false,
        overlayHeight: options.overlayHeight ?? 205,
        metricHeight: options.metricHeight ?? 140,
        measureText: measure,
        ...(options.view ? { view: options.view } : {}),
        group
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
        `Reference source: ${reference.source.label} (${sourceKindLabel(reference.source.kind)}; evidence ${evidenceLabel(reference.source.evidence)})`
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
    const sameTransformations = model.visibleMembers.every((member) => member.member?.transformations === group.referenceTransformations);
    addProvenanceLine(`${sameTransformations ? 'Shared' : 'Reference'} transformations: ${group.referenceTransformations || 'None'}`);
    const referenceMapping = group.referenceMapping.map((line) => line.replace(/^Reference: /, ''));
    const sharedMapping = model.visibleMembers.every(
        ({ member }) =>
            member?.mapping.length === referenceMapping.length &&
            member.mapping.every((line, index) => line.replace(/^Calculation: /, '') === referenceMapping[index])
    );
    for (const mapping of referenceMapping) {
        addProvenanceLine(`${sharedMapping ? 'Shared' : 'Reference'} mapping: ${mapping}`);
    }
    for (const label of model.multiMember ? model.visibleMembers.map((member) => member.displayLabel) : ['Calculation']) {
        const member = model.visibleMembers.find((entry) => (model.multiMember ? entry.displayLabel === label : true));
        if (!member) {
            continue;
        }
        const calcSource = member.calculation.source;
        const calcDigest = sourceDigest(calcSource);
        const calcRun = sourceRun(calcSource);
        addProvenanceLine(
            `Displayed calculation ${member.ordinal} (${label}) source: ${calcSource.label} (${sourceKindLabel(calcSource.kind)}${calcRun ? `; run ${calcRun}` : ''}; evidence ${evidenceLabel(calcSource.evidence)})`
        );
        if (calcDigest) {
            addProvenanceLine(`Calculation ${member.ordinal} SHA-256 digest: ${calcDigest}`);
        }
        if (calcSource.citation) {
            addProvenanceLine(`Calculation ${member.ordinal} citation: ${calcSource.citation}`);
        }
        if (calcSource.note) {
            addProvenanceLine(`Calculation ${member.ordinal} note: ${calcSource.note}`);
        }
        if (!sameTransformations) {
            addProvenanceLine(`Calculation ${member.ordinal} transformations: ${member.member?.transformations || 'None'}`);
        }
        if (!sharedMapping) {
            for (const mapping of member.member?.mapping ?? []) {
                addProvenanceLine(`Calculation ${member.ordinal} mapping: ${mapping.replace(/^Calculation: /, '')}`);
            }
        }
    }
    cursor += 4;

    addProvenanceHeading('Meaning and provenance');
    const meaning: Meaning = reference.meaning;
    addProvenanceLine(
        `Quantity: ${meaning.quantity}; y unit: ${meaning.unit}; coordinate: ${meaning.coordinate}; coordinate unit: ${meaning.coordinateUnit}; sampling: ${samplingLabel(meaning.sampling)} (${meaning.sampling}); normalization: ${meaning.normalization}; region: ${meaning.region}; state: ${meaning.state}`
    );
    if (meaning.particle || meaning.score || activeApplied.calculation.meaning.particle || activeApplied.calculation.meaning.score) {
        addProvenanceLine(
            `Particle: ${meaning.particle || activeApplied.calculation.meaning.particle || 'not specified'}; score: ${meaning.score || activeApplied.calculation.meaning.score || 'not specified'}`
        );
    }
    // Applied groups have exactly matching data types. Supplied uncertainties can differ.
    addProvenanceLine(`Data type: ${spectralDeclarationLabel(meaning.spectral)} (all displayed series)`);
    const anyUncertainty = referenceLegendUncertainty.supplied || memberLegendUncertainties.some((entry) => entry.state.supplied);
    if (anyUncertainty) {
        addProvenanceLine(
            `Uncertainty type: reference ${uncertaintyTypeLabel(meaning.uncertaintyMeaning)}; ${model.visibleMembers
                .map(
                    (member) =>
                        `${model.multiMember ? member.displayLabel : 'calculation'} ${uncertaintyTypeLabel(member.calculation.meaning.uncertaintyMeaning)}`
                )
                .join('; ')}`
        );
    }
    addProvenanceLine(
        `Grid: ${reference.grid.kind === 'bins' ? 'contiguous bins' : 'points'}; rows: ${rowCount}; applied snapshot revision: ${group.revision}`
    );
    cursor += 4;

    addProvenanceHeading('Descriptive comparison and metric');
    addProvenanceLine(referenceGroupUncertaintyWording(applied, group, scene.view ?? model.view, true));
    const scaleState = scene.scales ?? {
        x: { kind: 'linear' as const },
        overlay: { kind: 'linear' as const },
        derived: { kind: 'linear' as const }
    };
    const scaleDescriptors = scene.scaleDescriptors ?? {
        x: scaleLabel(scaleState.x),
        overlay: scaleLabel(scaleState.overlay),
        derived: scaleLabel(scaleState.derived)
    };
    addProvenanceLine(
        `Axes: X ${scaleDescriptors.x}${scene.xOffsetLabel ? ` [offset ${scene.xOffsetLabel}]` : ''}; overlay Y ${scaleDescriptors.overlay}${scene.overlay.offsetLabel ? ` [offset ${scene.overlay.offsetLabel}]` : ''}; metric Y ${scaleDescriptors.derived}${scene.metric.offsetLabel ? ` [offset ${scene.metric.offsetLabel}]` : ''}.`
    );
    const uncertaintyStates = model.members
        .filter((member) => member.visible && hasSuppliedUncertainty(member.calculation))
        .map(
            (member) =>
                `${model.multiMember ? member.displayLabel : 'Calculation'} ${(scene.view ?? model.view).uncertaintyIds.includes(member.id) ? 'on' : 'off'}`
        );
    if (anyUncertainty) {
        addProvenanceLine(
            `Displayed uncertainty bars: reference ${scene.uncertaintyDisplay?.reference ? 'on' : 'off'}${uncertaintyStates.length ? '; ' + uncertaintyStates.join('; ') : ''}.`
        );
    }
    addProvenanceLine(
        `Visible series: reference shown; ${visibleLabels.join(', ')} shown; ${hiddenCount} hidden. Active calculation: ${activeLabel}.`
    );
    addProvenanceLine(`Metric: ${metricDefinition(activeApplied, metric)}`);
    for (const note of scene.notes) {
        addProvenanceLine(note);
    }
    const masks = model.visibleMembers.map((member) => formatMaskSummary(member.applied));
    if (masks.every((summary) => summary === masks[0])) {
        addProvenanceLine(`Masked values (each displayed calculation): ${masks[0]}.`);
    } else {
        model.visibleMembers.forEach((member, index) => addProvenanceLine(`Masked values (${member.displayLabel}): ${masks[index]}.`));
    }
    const completeMask = fullyMaskedMetricExplanation(activeApplied, metric);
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
    const exportScaleParts = scene.scaleDescriptors
        ? [
              `X axis scale ${scene.scaleDescriptors.x}.`,
              `Overlay y-axis scale ${scene.scaleDescriptors.overlay}.`,
              `Metric y-axis scale ${scene.scaleDescriptors.derived}.`
          ]
        : [];
    const exportBanner = [...exportScaleParts, ...exportOffsetParts, ...scene.notes].join(' ');
    const ariaLabel = `Reference comparison figure: ${reference.source.label} vs ${visibleLabels.join(', ')}. ${metricHeading(activeApplied, metric)}${axisOffsetSuffix(scene.metric.offsetLabel)}. ${rowCount} rows. Active calculation ${activeLabel}. Hidden calculations ${hiddenCount}. ${formatMaskSummary(activeApplied)}.${exportBanner ? ` ${exportBanner}` : ''}`;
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
    readonly view?: PlotView;
    readonly group?: AppliedGroup;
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
export function downloadReferenceCsv(applied: Applied, view?: PlotView): ReferenceExportResult {
    if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined' || !document.body) {
        return boundedFailure('CSV export is unavailable in this environment.');
    }
    try {
        const filename = referenceCsvFilename(applied);
        const text = buildReferenceCsv(applied, view);
        const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
        triggerBlobDownload(blob, filename);
        return { ok: true, filename, message: `Exported ${filename}.` };
    } catch {
        return boundedFailure('CSV export failed; the applied rows remain available in the panel.');
    }
}

/** Explicit group CSV download; uses the legacy layout for a one-member group. */
export function downloadReferenceGroupCsv(group: AppliedGroup, view?: PlotView): ReferenceExportResult {
    if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined' || !document.body) {
        return boundedFailure('CSV export is unavailable in this environment.');
    }
    try {
        const filename = referenceGroupCsvFilename(group, view);
        const text =
            group.members.length === 1
                ? buildReferenceCsv(pairForGroupMember(group, group.members[0]), adaptGroupViewForSingleMember(group, view))
                : buildReferenceGroupCsv(group, view);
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
            ...(safeOptions.height !== undefined ? { minHeight: safeOptions.height } : {}),
            ...(safeOptions.view ? { view: safeOptions.view } : {}),
            ...(safeOptions.group ? { group: safeOptions.group } : {})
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
        const filename =
            safeOptions.group && safeOptions.group.members.length > 1
                ? referenceGroupPngFilename(safeOptions.group, metric, safeOptions.view)
                : referencePngFilename(applied, metric);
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
