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

/**
 * Shared attempt-history contract for the OpenFOAM Studio run monitor.
 *
 * The owned solver log is the source of truth. The parser folds complete log
 * lines into per-attempt residual and Courant series while carrying a small
 * serializable context across bounded file pages, so a large or still-growing
 * log never has to be loaded at once. Time labels keep the solver's exact
 * string; plotted axes use the parsed number and the recorded native unit.
 *
 * @module openfoam-studio/common
 */

import type { FfnFinding } from './openfoam-studio-protocol';

/** Axis a history series is charted on. */
export type OpenFOAMHistoryAxis = 'iteration' | 'time';

/** How repeated corrector rows are folded into a series sample. */
export type OpenFOAMHistoryBasis = 'initial' | 'final' | 'first-per-step' | 'final-per-step';

/** Quantity family charted by the run monitor. */
export type OpenFOAMHistoryKind = 'residual' | 'courant';

/** Native solver time unit. Values are never converted implicitly. */
export type OpenFOAMHistoryTimeUnit = 's' | 'h';

/** Default bytes read from an owned log per page. */
export const OPENFOAM_HISTORY_DEFAULT_PAGE_BYTES = 256 * 1024;

/** Hard cap for one requested page. */
export const OPENFOAM_HISTORY_MAX_PAGE_BYTES = 1024 * 1024;

/** Default complete lines parsed per page. */
export const OPENFOAM_HISTORY_DEFAULT_PAGE_LINES = 2000;

/** Hard cap for complete lines parsed per page. */
export const OPENFOAM_HISTORY_MAX_PAGE_LINES = 5000;

/** Stop following a single log after this many inspected bytes. */
export const OPENFOAM_HISTORY_MAX_TOTAL_BYTES = 256 * 1024 * 1024;

/** Bound on distinct series returned by one reader call. */
export const OPENFOAM_HISTORY_MAX_SERIES = 96;

/** Bound on retained samples per series in the browser. */
export const OPENFOAM_HISTORY_MAX_RETAINED_SAMPLES = 20000;

/** One parsed solver sample. */
export interface OpenFOAMHistorySample {
    /** One-based source log line that produced the sample. Stable across pages. */
    cursor: number;
    value: number;
    /** Zero-based solver time-step ordinal counted from the log. */
    step: number;
    /** One-based repeated corrector row for this equation within the step. */
    corrector?: number;
    /** Solver implementation printed before `Solving for`, such as `smoothSolver`. */
    source?: string;
    /** Global iteration when the log proves one, otherwise the step ordinal. */
    iteration?: number;
    /** Exact solver time label, for example `0.1` or `1e-05`. */
    time?: string;
    /** Parsed numeric value of {@link time}. */
    timeValue?: number;
    /** Native unit of {@link timeValue}. */
    timeUnit?: OpenFOAMHistoryTimeUnit;
    /** Exact written time directory id when a local write maps to this sample. */
    write?: string;
    /** How the write id was matched against the attempt's field inventory. */
    writeMatch?: 'exact' | 'numeric';
}

/** Identity and legend data for one chart series. */
export interface OpenFOAMHistorySeries {
    /** Saved attempt id. */
    runId: string;
    kind: OpenFOAMHistoryKind;
    /** Equation label (`Ux`, `p`, `h`) or measurement (`Courant max`). */
    quantity: string;
    /** Region printed by `Solving for fluid region ...` or a region-prefixed equation. */
    region?: string;
    /** Quantity unit; residuals use `1`, Courant is dimensionless. */
    unit: string;
    /** Native solver time unit for this series. */
    timeUnit: OpenFOAMHistoryTimeUnit;
    basis: OpenFOAMHistoryBasis;
    /** Solver implementation of the first contributing row. */
    source?: string;
    /** Default axis; both entries in {@link axes} can be charted. */
    axis: OpenFOAMHistoryAxis;
    /** Axes whose numeric values are proved for every emitted sample. */
    axes: readonly OpenFOAMHistoryAxis[];
    /** How {@link OpenFOAMHistorySample.iteration} was established. */
    iterationBasis: 'explicit' | 'time-step';
}

/** Samples of one series from one reader page. */
export interface OpenFOAMHistorySeriesSamples {
    series: OpenFOAMHistorySeries;
    samples: OpenFOAMHistorySample[];
}

/** Why a history read is not complete. */
export type OpenFOAMHistoryCoverageReason =
    | 'more-available'
    | 'partial-line'
    | 'line-too-long'
    | 'page-budget'
    | 'byte-limit'
    | 'series-limit'
    | 'log-missing'
    | 'log-unreadable'
    | 'log-changed'
    | 'record-unreadable'
    | 'legacy-attempt'
    | 'no-samples';

/** Explicit coverage for an attempt history read. */
export interface OpenFOAMHistoryCoverage {
    state: 'complete' | 'incomplete';
    reason?: OpenFOAMHistoryCoverageReason;
    detail?: string;
    /** Bytes of the log inspected through this page. */
    bytesRead: number;
    /** Log size observed by the reader. */
    bytesTotal?: number;
    /** One-based first complete line parsed by this read. */
    firstLine?: number;
    /** One-based last complete line parsed by this read. */
    lastLine?: number;
    /** A trailing partial line was not parsed. */
    partialLine?: boolean;
    /** The solver may still append to this log. */
    growing?: boolean;
}

/** One accumulator row for an equation within the current time step. */
export interface OpenFOAMHistoryStepRow {
    region?: string;
    quantity: string;
    value: number;
    cursor: number;
    corrector: number;
    source?: string;
}

/** Accumulators for one solver time step, carried across pages. */
export interface OpenFOAMHistoryStepState {
    /** Values from the first residual row of the step. */
    initialFirst: Record<string, OpenFOAMHistoryStepRow>;
    /** Values from the newest residual row with a final residual. */
    finalLast: Record<string, OpenFOAMHistoryStepRow>;
    /** Row count per equation key, used for the corrector ordinal. */
    rowCount: Record<string, number>;
    courantMax?: { value: number; cursor: number };
    courantMean?: { value: number; cursor: number };
}

/** Serializable parser context exchanged with the history reader. */
export interface OpenFOAMHistoryParserContext {
    timeUnit: OpenFOAMHistoryTimeUnit;
    /** Complete lines parsed so far; cursors are one-based absolute lines. */
    lines: number;
    step: number;
    /** Whether a `Time =` line has been seen. */
    hasTime: boolean;
    timeLabel?: string;
    timeValue?: number;
    deltaT?: number;
    region?: string;
    explicitIteration?: number;
    current: OpenFOAMHistoryStepState;
    /** Prefix of a wrapped residual line waiting for its continuation. */
    pending?: string;
}

/** Page request for an owned attempt log. */
export interface OpenFOAMHistoryReadRequest {
    projectFile: string;
    runId: string;
    /** Byte offset returned as `nextOffset` by the previous page. */
    offset?: number;
    byteLimit?: number;
    lineLimit?: number;
    /** Parser context returned by the previous page. */
    context?: OpenFOAMHistoryParserContext;
    /** Time unit used only when the attempt record and snapshot cannot prove one. */
    timeUnit?: OpenFOAMHistoryTimeUnit;
}

/** One bounded history page. */
export interface OpenFOAMHistoryReadResult {
    success: boolean;
    findings: FfnFinding[];
    runId: string;
    /** Resolved log inside the attempt, for example `case/log.icoFoam`. */
    logName?: string;
    timeUnit: OpenFOAMHistoryTimeUnit;
    series: OpenFOAMHistorySeriesSamples[];
    coverage: OpenFOAMHistoryCoverage;
    /** Byte offset for the next page. */
    nextOffset: number;
    /** Log size observed while reading this page. */
    size: number;
    /** True when the page reached the end of the log. */
    done: boolean;
    /** Parser context to pass into the next request. */
    context: OpenFOAMHistoryParserContext;
}

/** Empty edge coverage for a missing or unreadable log. */
export function emptyHistoryCoverage(reason?: OpenFOAMHistoryCoverageReason, detail?: string): OpenFOAMHistoryCoverage {
    return {
        state: 'incomplete',
        ...(reason === undefined ? {} : { reason }),
        ...(detail === undefined ? {} : { detail }),
        bytesRead: 0
    };
}

/** New parser context for one owned attempt. */
export function createHistoryParserContext(timeUnit: OpenFOAMHistoryTimeUnit = 's'): OpenFOAMHistoryParserContext {
    return {
        timeUnit,
        lines: 0,
        step: 0,
        hasTime: false,
        current: { initialFirst: {}, finalLast: {}, rowCount: {} }
    };
}

/**
 * Validate a context received over RPC before it enters the parser.
 *
 * The context is deliberately small; invalid or oversized fields are replaced
 * with a fresh context so a stale client cannot make the reader retain state.
 */
export function normalizeHistoryParserContext(
    value: OpenFOAMHistoryParserContext | undefined,
    timeUnit: OpenFOAMHistoryTimeUnit
): OpenFOAMHistoryParserContext {
    const fresh = createHistoryParserContext(timeUnit);
    if (value === undefined || value === null || typeof value !== 'object' || Array.isArray(value)) {
        return fresh;
    }
    const bounded = (text: unknown): string | undefined =>
        typeof text === 'string' && text.length > 0 && text.length <= 160 && !/[\u0000-\u001f\u007f]/.test(text) ? text : undefined;
    const finite = (number: unknown): number | undefined => (typeof number === 'number' && Number.isFinite(number) ? number : undefined);
    const source = value as Partial<OpenFOAMHistoryParserContext>;
    const current = source.current as Partial<OpenFOAMHistoryStepState> | undefined;
    if (typeof current !== 'object' || current === null || Array.isArray(current)) {
        return fresh;
    }
    const rows = (input: unknown): Record<string, OpenFOAMHistoryStepRow> => {
        const output: Record<string, OpenFOAMHistoryStepRow> = {};
        if (typeof input !== 'object' || input === null || Array.isArray(input)) {
            return output;
        }
        for (const [key, raw] of Object.entries(input as Record<string, unknown>)) {
            if (Object.keys(output).length >= 256 || typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
                continue;
            }
            const row = raw as Partial<OpenFOAMHistoryStepRow>;
            const quantity = bounded(row.quantity);
            const value = finite(row.value);
            const cursor = finite(row.cursor);
            const corrector = finite(row.corrector);
            if (quantity === undefined || value === undefined || cursor === undefined || corrector === undefined) {
                continue;
            }
            output[key] = {
                quantity,
                value,
                cursor: Math.max(1, Math.floor(cursor)),
                corrector: Math.max(1, Math.floor(corrector)),
                ...(bounded(row.region) === undefined ? {} : { region: bounded(row.region) }),
                ...(bounded(row.source) === undefined ? {} : { source: bounded(row.source) })
            };
        }
        return output;
    };
    const rowCount: Record<string, number> = {};
    if (typeof current.rowCount === 'object' && current.rowCount !== null && !Array.isArray(current.rowCount)) {
        for (const [key, raw] of Object.entries(current.rowCount as Record<string, unknown>)) {
            if (Object.keys(rowCount).length >= 256) {
                break;
            }
            const count = finite(raw);
            if (count !== undefined) {
                rowCount[key] = Math.max(0, Math.floor(count));
            }
        }
    }
    const point = (raw: unknown): { value: number; cursor: number } | undefined => {
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
            return undefined;
        }
        const entry = raw as { value?: unknown; cursor?: unknown };
        const value = finite(entry.value);
        const cursor = finite(entry.cursor);
        return value === undefined || cursor === undefined ? undefined : { value, cursor: Math.max(1, Math.floor(cursor)) };
    };
    const courantMax = point(current.courantMax);
    const courantMean = point(current.courantMean);
    return {
        timeUnit,
        lines: Math.max(0, Math.floor(finite(source.lines) ?? 0)),
        step: Math.max(0, Math.floor(finite(source.step) ?? 0)),
        hasTime: source.hasTime === true,
        ...(bounded(source.timeLabel) === undefined ? {} : { timeLabel: bounded(source.timeLabel) }),
        ...(finite(source.timeValue) === undefined ? {} : { timeValue: finite(source.timeValue) }),
        ...(finite(source.deltaT) === undefined ? {} : { deltaT: finite(source.deltaT) }),
        ...(bounded(source.region) === undefined ? {} : { region: bounded(source.region) }),
        ...(finite(source.explicitIteration) === undefined
            ? {}
            : { explicitIteration: Math.max(0, Math.floor(finite(source.explicitIteration)!)) }),
        current: {
            initialFirst: rows(current.initialFirst),
            finalLast: rows(current.finalLast),
            rowCount,
            ...(courantMax === undefined ? {} : { courantMax }),
            ...(courantMean === undefined ? {} : { courantMean })
        },
        ...(typeof source.pending === 'string' &&
        source.pending.length > 0 &&
        source.pending.length <= 1600 &&
        !/[\u0000-\u001f\u007f]/.test(source.pending)
            ? { pending: source.pending }
            : {})
    };
}

/** Stable key including the attempt. */
export function historySeriesKey(series: OpenFOAMHistorySeries): string {
    return JSON.stringify([series.runId, series.kind, series.quantity, series.region ?? '', series.unit, series.axis, series.basis]);
}

/** Key without the attempt, used to line up an overlay series. */
export function historySeriesIdentity(series: OpenFOAMHistorySeries): string {
    return JSON.stringify([series.kind, series.quantity, series.region ?? '', series.unit, series.basis]);
}

/** Result of comparing two series for an overlay. */
export interface OpenFOAMHistoryCompatibility {
    compatible: boolean;
    /** Common axis to chart the pair on. */
    axis?: OpenFOAMHistoryAxis;
    reason?: string;
}

/** Compare quantity semantics, region, unit, basis, and available axes. */
export function historySeriesCompatible(left: OpenFOAMHistorySeries, right: OpenFOAMHistorySeries): OpenFOAMHistoryCompatibility {
    if (left.kind !== right.kind || left.quantity !== right.quantity) {
        return { compatible: false, reason: 'Different quantities cannot share one axis.' };
    }
    if (left.unit !== right.unit) {
        return { compatible: false, reason: `Units differ (${left.unit || 'dimensionless'} vs ${right.unit || 'dimensionless'}).` };
    }
    if (left.timeUnit !== right.timeUnit) {
        return { compatible: false, reason: `Solver time units differ (${left.timeUnit} vs ${right.timeUnit}).` };
    }
    if ((left.region ?? '') !== (right.region ?? '')) {
        return { compatible: false, reason: 'Different regions cannot share one comparison series.' };
    }
    if (left.basis !== right.basis) {
        return { compatible: false, reason: 'Different evaluation bases cannot share one comparison series.' };
    }
    const axis = left.axes.includes('time') && right.axes.includes('time') ? 'time' : undefined;
    if (axis !== undefined) {
        return { compatible: true, axis };
    }
    if (left.axes.includes('iteration') && right.axes.includes('iteration')) {
        if (left.iterationBasis !== right.iterationBasis) {
            return { compatible: false, reason: 'The attempts use different iteration bases.' };
        }
        return { compatible: true, axis: 'iteration' };
    }
    return { compatible: false, reason: 'The attempts do not share an axis.' };
}

const BASIS_LABELS: Record<OpenFOAMHistoryBasis, string> = {
    initial: 'all initial rows',
    final: 'all final rows',
    'first-per-step': 'first initial / step',
    'final-per-step': 'last final / step'
};

/** Legend label for one series. */
export function historySeriesLabel(series: OpenFOAMHistorySeries): string {
    const region = series.region === undefined ? '' : ` · ${series.region}`;
    return `${series.quantity}${region} · ${BASIS_LABELS[series.basis]}${series.source === undefined ? '' : ` · ${series.source}`}`;
}

/** Short label for a basis value. */
export function historyBasisLabel(basis: OpenFOAMHistoryBasis): string {
    return BASIS_LABELS[basis];
}

/** True when the series list contains at least one finite sample. */
export function hasHistorySamples(series: readonly OpenFOAMHistorySeriesSamples[] | undefined): boolean {
    return (series ?? []).some((entry) => entry.samples.some((sample) => Number.isFinite(sample.value)));
}

const NUMBER_TOKEN = '[-+]?[0-9]*\\.?[0-9]+(?:[eE][-+]?[0-9]+)?';
const TIME_LINE = new RegExp(`^\\s*Time\\s*=\\s*(${NUMBER_TOKEN})\\s*([sh])?\\s*$`, 'i');
const DELTA_T = new RegExp(`\\bdeltaT\\s*=\\s*(${NUMBER_TOKEN})`);
const COURANT = new RegExp(`\\bCourant Number mean:\\s*(${NUMBER_TOKEN})\\s+max:\\s*(${NUMBER_TOKEN})`);
const REGION_LINE = /^\s*(?:Solving for\s+(fluid|solid)\s+region\s+[A-Za-z0-9_.-]{1,64}|Region\s*[:=]\s*([A-Za-z0-9_.-]{1,64}))\s*$/;
const GLOBAL_ITERATION = /^\s*(?:Global\s+)?Iteration\s*[:=]\s*([0-9]+)\s*$/i;
const RESIDUAL = new RegExp(
    `^\\s*(?:([A-Za-z][A-Za-z0-9_.\\-/]{0,63})\\s*:\\s*)?(?:([A-Za-z][A-Za-z0-9_.-]{0,63})\\s*:\\s*)?` +
        `Solving for\\s+([^,]+?)\\s*,\\s*Initial residual\\s*=\\s*(${NUMBER_TOKEN})` +
        `(?:\\s*,\\s*Final residual\\s*=\\s*(${NUMBER_TOKEN}))?` +
        `(?:\\s*,\\s*No Iterations\\s+([0-9]+))?`
);
const REGION_PREFIX = /^([A-Za-z][A-Za-z0-9_.-]{0,63})\s*[:/]\s*([A-Za-z][A-Za-z0-9_.-]{0,63})$/;

/** Options for one incremental parse call. */
export interface OpenFOAMHistoryParseOptions {
    runId: string;
    /** Absolute one-based line number of the first line; defaults to `context.lines + 1`. */
    startLine?: number;
}

/** Result of one incremental parse call. */
export interface OpenFOAMHistoryParseResult {
    context: OpenFOAMHistoryParserContext;
    series: OpenFOAMHistorySeriesSamples[];
}

function finiteNumber(token: string | undefined): number | undefined {
    if (token === undefined) {
        return undefined;
    }
    const value = Number(token);
    return Number.isFinite(value) ? value : undefined;
}

function cleanText(value: string | undefined, limit = 160): string | undefined {
    if (value === undefined) {
        return undefined;
    }
    const text = value.trim().replace(/\s+/g, ' ');
    return text.length === 0 || text.length > limit || /[\u0000-\u001f\u007f]/.test(text) ? undefined : text;
}

function equationKey(region: string | undefined, quantity: string): string {
    return (region ?? '') + '\u0000' + quantity;
}

interface SeriesDraft {
    runId: string;
    kind: OpenFOAMHistoryKind;
    quantity: string;
    region?: string;
    unit: string;
    timeUnit: OpenFOAMHistoryTimeUnit;
    basis: OpenFOAMHistoryBasis;
    source?: string;
    iterationBasis: 'explicit' | 'time-step';
    samples: OpenFOAMHistorySample[];
}

function sampleIteration(context: OpenFOAMHistoryParserContext): number {
    return context.explicitIteration === undefined ? context.step + 1 : context.explicitIteration;
}

function appendSample(drafts: Map<string, SeriesDraft>, draft: SeriesDraft, sample: OpenFOAMHistorySample): void {
    const key = JSON.stringify([draft.kind, draft.quantity, draft.region ?? '', draft.basis]);
    const existing = drafts.get(key);
    if (existing !== undefined) {
        existing.samples.push(sample);
        return;
    }
    drafts.set(key, { ...draft, samples: [sample] });
}

function flushStep(context: OpenFOAMHistoryParserContext, runId: string, drafts: Map<string, SeriesDraft>, reset: boolean): void {
    const timeUnit = context.timeUnit;
    const time = context.timeLabel;
    const timeValue = Number.isFinite(context.timeValue) ? context.timeValue : undefined;
    const iteration = sampleIteration(context);
    const iterationBasis: 'explicit' | 'time-step' = context.explicitIteration === undefined ? 'time-step' : 'explicit';
    const rows: OpenFOAMHistoryStepRow[] = [];
    for (const row of Object.values(context.current.initialFirst)) {
        rows.push(row);
    }
    const seen = new Set<string>();
    for (const row of rows) {
        const key = equationKey(row.region, row.quantity);
        if (seen.has(key)) {
            continue;
        }
        seen.add(key);
        const first = context.current.initialFirst[key];
        if (first !== undefined) {
            appendSample(
                drafts,
                {
                    runId,
                    kind: 'residual',
                    quantity: first.quantity,
                    ...(first.region === undefined ? {} : { region: first.region }),
                    unit: '1',
                    timeUnit,
                    basis: 'first-per-step',
                    ...(first.source === undefined ? {} : { source: first.source }),
                    iterationBasis,
                    samples: []
                },
                {
                    cursor: first.cursor,
                    value: first.value,
                    step: context.step,
                    corrector: first.corrector,
                    ...(first.source === undefined ? {} : { source: first.source }),
                    iteration,
                    ...(time === undefined ? {} : { time }),
                    ...(timeValue === undefined ? {} : { timeValue }),
                    timeUnit
                }
            );
        }
        const last = context.current.finalLast[key];
        if (last !== undefined) {
            appendSample(
                drafts,
                {
                    runId,
                    kind: 'residual',
                    quantity: last.quantity,
                    ...(last.region === undefined ? {} : { region: last.region }),
                    unit: '1',
                    timeUnit,
                    basis: 'final-per-step',
                    ...(last.source === undefined ? {} : { source: last.source }),
                    iterationBasis,
                    samples: []
                },
                {
                    cursor: last.cursor,
                    value: last.value,
                    step: context.step,
                    corrector: last.corrector,
                    ...(last.source === undefined ? {} : { source: last.source }),
                    iteration,
                    ...(time === undefined ? {} : { time }),
                    ...(timeValue === undefined ? {} : { timeValue }),
                    timeUnit
                }
            );
        }
    }
    const courantMax = context.current.courantMax;
    if (courantMax !== undefined) {
        appendSample(
            drafts,
            {
                runId,
                kind: 'courant',
                quantity: 'Courant max',
                unit: '',
                timeUnit,
                basis: 'final-per-step',
                iterationBasis,
                samples: []
            },
            {
                cursor: courantMax.cursor,
                value: courantMax.value,
                step: context.step,
                iteration,
                ...(time === undefined ? {} : { time }),
                ...(timeValue === undefined ? {} : { timeValue }),
                timeUnit
            }
        );
    }
    const courantMean = context.current.courantMean;
    if (courantMean !== undefined) {
        appendSample(
            drafts,
            {
                runId,
                kind: 'courant',
                quantity: 'Courant mean',
                unit: '',
                timeUnit,
                basis: 'final-per-step',
                iterationBasis,
                samples: []
            },
            {
                cursor: courantMean.cursor,
                value: courantMean.value,
                step: context.step,
                iteration,
                ...(time === undefined ? {} : { time }),
                ...(timeValue === undefined ? {} : { timeValue }),
                timeUnit
            }
        );
    }
    if (reset) {
        context.current = { initialFirst: {}, finalLast: {}, rowCount: {} };
    }
}

function buildSeries(draft: SeriesDraft): OpenFOAMHistorySeriesSamples {
    const hasTime = draft.samples.length > 0 && draft.samples.every((sample) => Number.isFinite(sample.timeValue));
    const hasIteration = draft.samples.length > 0 && draft.samples.every((sample) => Number.isFinite(sample.iteration));
    const axes: OpenFOAMHistoryAxis[] = [];
    if (hasTime) {
        axes.push('time');
    }
    if (hasIteration) {
        axes.push('iteration');
    }
    const axis: OpenFOAMHistoryAxis = hasTime ? 'time' : 'iteration';
    return {
        series: {
            runId: draft.runId,
            kind: draft.kind,
            quantity: draft.quantity,
            ...(draft.region === undefined ? {} : { region: draft.region }),
            unit: draft.unit,
            timeUnit: draft.timeUnit,
            basis: draft.basis,
            ...(draft.source === undefined ? {} : { source: draft.source }),
            axis,
            axes: axes.length === 0 ? ['iteration'] : axes,
            iterationBasis: draft.iterationBasis
        },
        samples: draft.samples.slice().sort((left, right) => left.cursor - right.cursor || left.value - right.value)
    };
}

function residualMatch(line: string): RegExpExecArray | null {
    const match = RESIDUAL.exec(line);
    return match === null ? null : match;
}

function applyResidual(context: OpenFOAMHistoryParserContext, match: RegExpExecArray, cursor: number): void {
    const firstPrefix = cleanText(match[1], 64);
    const secondPrefix = cleanText(match[2], 64);
    const regionPrefix = secondPrefix === undefined ? undefined : firstPrefix;
    let source = secondPrefix ?? (firstPrefix !== undefined && !firstPrefix.includes('/') ? firstPrefix : undefined);
    let rawLabel = match[3];
    let region = regionPrefix ?? context.region;
    if (secondPrefix === undefined && firstPrefix !== undefined) {
        if (firstPrefix === 'fluid' || firstPrefix === 'solid') {
            region = firstPrefix;
            source = undefined;
        } else if (firstPrefix.includes('/')) {
            region = cleanText(firstPrefix.slice(0, firstPrefix.indexOf('/')), 64);
        }
    }
    const prefixed = REGION_PREFIX.exec(rawLabel.trim());
    if (prefixed !== null) {
        region = cleanText(prefixed[1], 64);
        rawLabel = prefixed[2];
    }
    const quantity = cleanText(rawLabel, 120);
    const value = finiteNumber(match[4]);
    if (quantity === undefined || value === undefined) {
        return;
    }
    const key = equationKey(region, quantity);
    const corrector = (context.current.rowCount[key] ?? 0) + 1;
    context.current.rowCount[key] = corrector;
    const row: OpenFOAMHistoryStepRow = {
        quantity,
        value,
        cursor,
        corrector,
        ...(region === undefined ? {} : { region }),
        ...(source === undefined ? {} : { source })
    };
    if (context.current.initialFirst[key] === undefined) {
        context.current.initialFirst[key] = row;
    }
    const finalValue = finiteNumber(match[5]);
    if (finalValue !== undefined) {
        context.current.finalLast[key] = { ...row, value: finalValue };
    }
}

/**
 * Fold complete log lines into series samples.
 *
 * A paginated reader calls this once per page with the returned context. The
 * open step is always emitted so a live log shows the newest values; merging
 * on the consumer side replaces that step when the next page completes it.
 */
export function parseHistoryLines(
    source: OpenFOAMHistoryParserContext,
    lines: readonly string[],
    options: OpenFOAMHistoryParseOptions
): OpenFOAMHistoryParseResult {
    const context: OpenFOAMHistoryParserContext = {
        ...source,
        current: {
            initialFirst: { ...source.current.initialFirst },
            finalLast: { ...source.current.finalLast },
            rowCount: { ...source.current.rowCount },
            ...(source.current.courantMax === undefined ? {} : { courantMax: { ...source.current.courantMax } }),
            ...(source.current.courantMean === undefined ? {} : { courantMean: { ...source.current.courantMean } })
        }
    };
    const drafts = new Map<string, SeriesDraft>();
    let cursor = options.startLine ?? context.lines + 1;
    for (const raw of lines) {
        const line = (raw.endsWith('\r') ? raw.slice(0, -1) : raw).replace(/^\uFEFF/, '');
        context.lines += 1;
        const currentCursor = cursor;
        cursor += 1;

        const time = TIME_LINE.exec(line);
        if (time !== null) {
            const value = finiteNumber(time[1]);
            if (value !== undefined) {
                if (context.hasTime) {
                    flushStep(context, options.runId, drafts, true);
                    context.step += 1;
                }
                context.hasTime = true;
                context.timeLabel = time[1];
                context.timeValue = value;
                context.region = undefined;
                const unit = time[2] === undefined ? undefined : time[2].toLowerCase();
                if (unit === 'h' || unit === 's') {
                    context.timeUnit = unit;
                }
            }
            context.pending = undefined;
            continue;
        }

        const region = REGION_LINE.exec(line);
        if (region !== null) {
            const name = region[1] ?? region[2];
            if (name !== undefined) {
                context.region = name;
            }
            context.pending = undefined;
            continue;
        }

        const iteration = GLOBAL_ITERATION.exec(line);
        if (iteration !== null) {
            const value = finiteNumber(iteration[1]);
            if (value !== undefined) {
                context.explicitIteration = Math.max(0, Math.floor(value));
            }
            context.pending = undefined;
            continue;
        }

        const deltaT = DELTA_T.exec(line);
        if (deltaT !== null) {
            const value = finiteNumber(deltaT[1]);
            if (value !== undefined) {
                context.deltaT = value;
            }
            context.pending = undefined;
            continue;
        }

        const courant = COURANT.exec(line);
        if (courant !== null) {
            const mean = finiteNumber(courant[1]);
            const max = finiteNumber(courant[2]);
            if (mean !== undefined) {
                context.current.courantMean = { value: mean, cursor: currentCursor };
            }
            if (max !== undefined) {
                const previous = context.current.courantMax;
                context.current.courantMax =
                    previous === undefined || max >= previous.value ? { value: max, cursor: currentCursor } : previous;
            }
            context.pending = undefined;
            continue;
        }

        const combined = context.pending === undefined ? line : `${context.pending} ${line}`;
        const match = residualMatch(combined);
        if (match !== null) {
            applyResidual(context, match, currentCursor);
            context.pending = undefined;
            continue;
        }
        if (/Solving for/.test(combined) && combined.length <= 1600 && !/No Iterations/.test(combined)) {
            context.pending = combined;
            continue;
        }
        context.pending = undefined;
    }
    flushStep(context, options.runId, drafts, false);
    const series = [...drafts.values()].map(buildSeries);
    series.sort((left, right) => {
        const a = left.series;
        const b = right.series;
        return (
            (a.kind === b.kind ? 0 : a.kind === 'residual' ? -1 : 1) ||
            (a.region ?? '').localeCompare(b.region ?? '') ||
            a.quantity.localeCompare(b.quantity) ||
            a.basis.localeCompare(b.basis)
        );
    });
    return { context, series };
}
