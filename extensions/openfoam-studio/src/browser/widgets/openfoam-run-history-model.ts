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
 * Browser-side history helpers for the dockable run monitor.
 *
 * The common module owns the incremental parser and the wire contract. This
 * model merges bounded pages, downsamples only for display while keeping
 * full-window extrema, finds gaps, and maps a sample's exact solver time to an
 * owned field-inventory write without inventing an alias.
 *
 * @module openfoam-studio/browser/widgets
 */

import type { OpenFOAMExactWrite } from '../../common/openfoam-evidence';
import {
    historySeriesIdentity,
    OPENFOAM_HISTORY_MAX_RETAINED_SAMPLES,
    type OpenFOAMHistoryAxis,
    type OpenFOAMHistoryCoverage,
    type OpenFOAMHistorySeries,
    type OpenFOAMHistorySeriesSamples,
    type OpenFOAMHistorySample,
    type OpenFOAMHistoryTimeUnit
} from '../../common/openfoam-history';
import type { FfnRunFieldsResult } from '../../common/openfoam-studio-protocol';

export {
    createHistoryParserContext,
    emptyHistoryCoverage,
    hasHistorySamples,
    historyBasisLabel,
    historySeriesCompatible,
    historySeriesIdentity,
    historySeriesKey,
    historySeriesLabel,
    normalizeHistoryParserContext,
    parseHistoryLines,
    OPENFOAM_HISTORY_DEFAULT_PAGE_BYTES,
    OPENFOAM_HISTORY_DEFAULT_PAGE_LINES,
    OPENFOAM_HISTORY_MAX_PAGE_BYTES,
    OPENFOAM_HISTORY_MAX_PAGE_LINES,
    OPENFOAM_HISTORY_MAX_RETAINED_SAMPLES,
    OPENFOAM_HISTORY_MAX_SERIES,
    OPENFOAM_HISTORY_MAX_TOTAL_BYTES
} from '../../common/openfoam-history';
export type {
    OpenFOAMHistoryAxis,
    OpenFOAMHistoryBasis,
    OpenFOAMHistoryCompatibility,
    OpenFOAMHistoryCoverage,
    OpenFOAMHistoryCoverageReason,
    OpenFOAMHistoryKind,
    OpenFOAMHistoryParseOptions,
    OpenFOAMHistoryParseResult,
    OpenFOAMHistoryParserContext,
    OpenFOAMHistoryReadRequest,
    OpenFOAMHistoryReadResult,
    OpenFOAMHistorySeries,
    OpenFOAMHistorySeriesSamples,
    OpenFOAMHistorySample,
    OpenFOAMHistoryStepRow,
    OpenFOAMHistoryStepState,
    OpenFOAMHistoryTimeUnit
} from '../../common/openfoam-history';

/** Numeric x value for one sample on the chosen axis. */
export function historySampleAxisValue(sample: OpenFOAMHistorySample, axis: OpenFOAMHistoryAxis): number | undefined {
    const value = axis === 'iteration' ? sample.iteration : sample.timeValue;
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Axes available across a set of series. */
export function historyAxes(series: readonly OpenFOAMHistorySeriesSamples[]): OpenFOAMHistoryAxis[] {
    const axes = new Set<OpenFOAMHistoryAxis>();
    for (const entry of series) {
        for (const axis of entry.series.axes) {
            if (entry.samples.some((sample) => historySampleAxisValue(sample, axis) !== undefined)) {
                axes.add(axis);
            }
        }
    }
    return (['time', 'iteration'] as const).filter((axis) => axes.has(axis));
}

/**
 * Merge reader pages into one bounded sample set per series.
 *
 * Per-step aggregates replace the open step emitted by the previous page;
 * every other basis deduplicates by source cursor and corrector. Series from
 * different pages are matched without their default axis so a log whose first
 * page has no `Time =` line converges onto the time series.
 */
export function mergeHistorySeriesPages(
    existing: readonly OpenFOAMHistorySeriesSamples[],
    incoming: readonly OpenFOAMHistorySeriesSamples[],
    limit = OPENFOAM_HISTORY_MAX_RETAINED_SAMPLES
): OpenFOAMHistorySeriesSamples[] {
    const merged = existing.map((entry) => ({ series: entry.series, samples: [...entry.samples] }));
    const index = new Map<string, number>();
    merged.forEach((entry, position) => index.set(mergeKey(entry.series), position));
    for (const page of incoming) {
        const key = mergeKey(page.series);
        const position = index.get(key);
        if (position === undefined) {
            index.set(key, merged.length);
            merged.push({
                series: page.series,
                samples: retainHistorySamples(page.samples, limit)
            });
            continue;
        }
        const target = merged[position];
        const axes = new Set<OpenFOAMHistoryAxis>([...target.series.axes, ...page.series.axes]);
        const axis: OpenFOAMHistoryAxis = axes.has('time') ? 'time' : 'iteration';
        target.series = { ...page.series, axis, axes: [...axes] };
        const perStep = page.series.basis === 'first-per-step' || page.series.basis === 'final-per-step';
        const samples = new Map<string, OpenFOAMHistorySample>();
        for (const sample of target.samples) {
            samples.set(sampleMergeKey(sample, perStep), sample);
        }
        for (const sample of page.samples) {
            samples.set(sampleMergeKey(sample, perStep), sample);
        }
        target.samples = [...samples.values()].sort((left, right) => left.cursor - right.cursor || left.step - right.step);
        if (target.samples.length > limit) {
            target.samples = downsampleHistorySamples(target.samples, limit);
        }
    }
    return merged;
}

function sampleMergeKey(sample: OpenFOAMHistorySample, perStep: boolean): string {
    return perStep ? `step:${sample.step}` : `cursor:${sample.cursor}:${sample.corrector ?? 0}`;
}

function mergeKey(series: OpenFOAMHistorySeries): string {
    return series.runId + '|' + historySeriesIdentity(series);
}

/** Keep at most `limit` samples, preserving first/last and per-bucket extrema. */
export function retainHistorySamples(samples: readonly OpenFOAMHistorySample[], limit: number): OpenFOAMHistorySample[] {
    return samples.length <= limit ? [...samples] : downsampleHistorySamples(samples, limit);
}

/**
 * Extrema-preserving display downsampling.
 *
 * The first and last sample always survive. The interior is split into
 * buckets and each bucket contributes its lowest and highest value, so a
 * residual spike is never dropped just because it is not a bucket boundary.
 */
export function downsampleHistorySamples(samples: readonly OpenFOAMHistorySample[], limit = 400): OpenFOAMHistorySample[] {
    if (samples.length <= limit || limit < 4) {
        return [...samples];
    }
    const first = 0;
    const last = samples.length - 1;
    const interior = samples.length - 2;
    const buckets = Math.max(1, Math.floor((limit - 2) / 2));
    const picked = new Set<number>([first, last]);
    for (let bucket = 0; bucket < buckets; bucket++) {
        const start = 1 + Math.floor((bucket * interior) / buckets);
        const end = 1 + Math.floor(((bucket + 1) * interior) / buckets);
        if (end <= start) {
            continue;
        }
        let minimum = start;
        let maximum = start;
        for (let position = start + 1; position < end; position++) {
            if (samples[position].value < samples[minimum].value) {
                minimum = position;
            }
            if (samples[position].value > samples[maximum].value) {
                maximum = position;
            }
        }
        picked.add(Math.min(minimum, maximum));
        picked.add(Math.max(minimum, maximum));
    }
    return [...picked]
        .sort((left, right) => left - right)
        .slice(0, Math.max(4, limit))
        .map((position) => samples[position]);
}

/** Full-window extents independent of the plotted/downsampled points. */
export interface OpenFOAMHistoryExtent {
    minimum: number;
    maximum: number;
    /** Smallest positive value; log charts need it. */
    positiveMinimum?: number;
    first?: OpenFOAMHistorySample;
    last?: OpenFOAMHistorySample;
}

export function historySeriesExtents(samples: readonly OpenFOAMHistorySample[]): OpenFOAMHistoryExtent | undefined {
    let minimum = Number.POSITIVE_INFINITY;
    let maximum = Number.NEGATIVE_INFINITY;
    let positiveMinimum = Number.POSITIVE_INFINITY;
    for (const sample of samples) {
        if (!Number.isFinite(sample.value)) {
            continue;
        }
        minimum = Math.min(minimum, sample.value);
        maximum = Math.max(maximum, sample.value);
        if (sample.value > 0) {
            positiveMinimum = Math.min(positiveMinimum, sample.value);
        }
    }
    if (!Number.isFinite(minimum) || !Number.isFinite(maximum)) {
        return undefined;
    }
    return {
        minimum,
        maximum,
        ...(Number.isFinite(positiveMinimum) ? { positiveMinimum } : {}),
        ...(samples.length === 0 ? {} : { first: samples[0], last: samples[samples.length - 1] })
    };
}

/** A break in the x axis, used to draw a gap marker instead of a false line. */
export interface OpenFOAMHistoryGap {
    /** Index of the first sample after the gap. */
    index: number;
    from: OpenFOAMHistorySample;
    to: OpenFOAMHistorySample;
}

export function historySeriesGaps(samples: readonly OpenFOAMHistorySample[], axis: OpenFOAMHistoryAxis, factor = 6): OpenFOAMHistoryGap[] {
    const gaps = new Map<number, OpenFOAMHistoryGap>();
    const addGap = (index: number) => {
        if (!gaps.has(index)) {
            gaps.set(index, { index, from: samples[index - 1], to: samples[index] });
        }
    };
    const deltas: number[] = [];
    for (let index = 1; index < samples.length; index++) {
        if (samples[index].step - samples[index - 1].step > 1) {
            addGap(index);
        }
        const previous = historySampleAxisValue(samples[index - 1], axis);
        const current = historySampleAxisValue(samples[index], axis);
        if (previous === undefined || current === undefined) {
            addGap(index);
            continue;
        }
        if (current <= previous) {
            addGap(index);
            continue;
        }
        deltas.push(current - previous);
    }
    if (deltas.length === 0) {
        return [...gaps.values()].sort((left, right) => left.index - right.index);
    }
    const ordered = [...deltas].sort((left, right) => left - right);
    const median = ordered[Math.floor(ordered.length / 2)];
    const threshold = Math.max(median * factor, Number.EPSILON);
    for (let index = 1; index < samples.length; index++) {
        const previous = historySampleAxisValue(samples[index - 1], axis);
        const current = historySampleAxisValue(samples[index], axis);
        if (previous !== undefined && current !== undefined && current > previous && current - previous > threshold) {
            addGap(index);
        }
    }
    return [...gaps.values()].sort((left, right) => left.index - right.index);
}

/** Split one series into continuous drawing segments. */
export function historySeriesSegments(
    samples: readonly OpenFOAMHistorySample[],
    axis: OpenFOAMHistoryAxis,
    factor = 6
): OpenFOAMHistorySample[][] {
    const gaps = historySeriesGaps(samples, axis, factor);
    if (gaps.length === 0) {
        return samples.length === 0 ? [] : [[...samples]];
    }
    const boundaries = new Set(gaps.map((gap) => gap.index));
    const segments: OpenFOAMHistorySample[][] = [];
    let current: OpenFOAMHistorySample[] = [];
    samples.forEach((sample, index) => {
        if (boundaries.has(index) && current.length > 0) {
            segments.push(current);
            current = [];
        }
        current.push(sample);
    });
    if (current.length > 0) {
        segments.push(current);
    }
    return segments;
}

/** One write-inventory entry shared by the exact and numeric aliases. */
export interface OpenFOAMHistoryWriteEntry {
    write: OpenFOAMExactWrite;
    regions: readonly string[];
}

/** Exact and numeric write aliases for one attempt. */
export interface OpenFOAMHistoryWriteIndex {
    timeUnit?: OpenFOAMHistoryTimeUnit;
    exact: ReadonlyMap<string, OpenFOAMHistoryWriteEntry>;
    numeric: ReadonlyMap<number, readonly OpenFOAMHistoryWriteEntry[]>;
}

/** Build a write index from one attempt's saved field inventory only. */
export function buildHistoryWriteIndex(inventory: FfnRunFieldsResult | undefined): OpenFOAMHistoryWriteIndex {
    const entries = new Map<string, { write: OpenFOAMExactWrite; regions: Set<string> }>();
    const inventoryUnit: OpenFOAMHistoryTimeUnit | undefined = inventory?.success === true ? (inventory.timeUnit ?? 's') : undefined;
    if (inventory?.success) {
        for (const region of inventory.regions ?? []) {
            for (const time of region.times ?? []) {
                const id = typeof time.id === 'string' ? time.id : '';
                if (id.length === 0) {
                    continue;
                }
                const value = Number.isFinite(time.value) ? time.value : Number(id);
                let entry = entries.get(id);
                if (entry === undefined) {
                    entry = {
                        write: { id, value, unit: inventoryUnit ?? 's' },
                        regions: new Set<string>()
                    };
                    entries.set(id, entry);
                }
                entry.regions.add(region.id);
            }
        }
    }
    const exact = new Map<string, OpenFOAMHistoryWriteEntry>();
    const numeric = new Map<number, OpenFOAMHistoryWriteEntry[]>();
    for (const [id, entry] of entries) {
        const resolved: OpenFOAMHistoryWriteEntry = { write: entry.write, regions: [...entry.regions].sort() };
        exact.set(id, resolved);
        if (Number.isFinite(entry.write.value)) {
            const list = numeric.get(entry.write.value);
            if (list === undefined) {
                numeric.set(entry.write.value, [resolved]);
            } else {
                list.push(resolved);
            }
        }
    }
    return {
        ...(inventoryUnit === undefined ? {} : { timeUnit: inventoryUnit }),
        exact,
        numeric
    };
}

/** How one sample maps to a local write. */
export interface OpenFOAMHistoryWriteResolution {
    status: 'linked' | 'missing' | 'ambiguous' | 'unit-mismatch' | 'region-unavailable';
    write?: OpenFOAMExactWrite;
    match?: 'exact' | 'numeric';
    detail: string;
}

/**
 * Resolve a sample's exact solver time against one attempt's write inventory.
 *
 * Exact directory strings win. Numeric aliases are accepted only when exactly
 * one write shares the parsed value, and only within the same attempt. A
 * series region must exist at that write before a link is reported.
 */
export function resolveHistoryWrite(
    series: OpenFOAMHistorySeries,
    sample: OpenFOAMHistorySample,
    index: OpenFOAMHistoryWriteIndex
): OpenFOAMHistoryWriteResolution {
    if (index.exact.size === 0) {
        return { status: 'missing', detail: 'No local writes are available for this attempt.' };
    }
    if (sample.timeUnit !== undefined && index.timeUnit !== undefined && sample.timeUnit !== index.timeUnit) {
        return {
            status: 'unit-mismatch',
            detail: `The log records ${sample.timeUnit} while the field inventory records ${index.timeUnit}.`
        };
    }
    if (sample.time === undefined) {
        return { status: 'missing', detail: 'The log line did not carry a solver time.' };
    }
    const exact = index.exact.get(sample.time);
    if (exact !== undefined) {
        return linkWrite(series, exact, 'exact', sample.time);
    }
    const value = sample.timeValue;
    if (value === undefined || !Number.isFinite(value)) {
        return { status: 'missing', detail: `No local write matches ${sample.time}.` };
    }
    const aliases = index.numeric.get(value) ?? [];
    if (aliases.length === 0) {
        return { status: 'missing', detail: `No local write matches ${sample.time}.` };
    }
    if (aliases.length > 1) {
        return {
            status: 'ambiguous',
            detail: `Several local writes share the numeric time ${sample.time}; pick the exact directory.`
        };
    }
    const resolved = linkWrite(series, aliases[0], 'numeric', sample.time);
    return resolved.status === 'linked'
        ? { ...resolved, detail: `${resolved.write?.id ?? sample.time} matched ${sample.time} by numeric value.` }
        : resolved;
}

function linkWrite(
    series: OpenFOAMHistorySeries,
    entry: OpenFOAMHistoryWriteEntry,
    match: 'exact' | 'numeric',
    label: string
): OpenFOAMHistoryWriteResolution {
    if (series.region !== undefined && !entry.regions.includes(series.region)) {
        return {
            status: 'region-unavailable',
            detail: `The write ${entry.write.id} has no ${series.region} region.`
        };
    }
    return { status: 'linked', write: entry.write, match, detail: `Local write ${entry.write.id} (${label}).` };
}

/**
 * Annotate samples with their exact local write when one is proved.
 *
 * The input samples are not mutated; the returned series is safe to pass to a
 * props-only chart, while a missing write stays unlinked.
 */
export function linkHistorySeriesWrites(
    entries: readonly OpenFOAMHistorySeriesSamples[],
    index: OpenFOAMHistoryWriteIndex
): OpenFOAMHistorySeriesSamples[] {
    return entries.map((entry) => ({
        series: entry.series,
        samples: entry.samples.map((sample) => {
            const resolution = resolveHistoryWrite(entry.series, sample, index);
            return resolution.status === 'linked' && resolution.write !== undefined
                ? { ...sample, write: resolution.write.id, writeMatch: resolution.match }
                : sample;
        })
    }));
}

const compact = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 4 });

/** Compact number for legends and sample rows. */
export function formatHistoryValue(value: number): string {
    if (!Number.isFinite(value)) {
        return '—';
    }
    if (value === 0) {
        return '0';
    }
    const absolute = Math.abs(value);
    if (absolute < 1e-3 || absolute >= 1e5) {
        return value.toExponential(2);
    }
    return compact.format(value);
}

/** X-axis tick label for an iteration or time value. */
export function formatHistoryAxisValue(value: number, axis: OpenFOAMHistoryAxis, timeUnit?: OpenFOAMHistoryTimeUnit): string {
    if (!Number.isFinite(value)) {
        return '—';
    }
    if (axis === 'iteration') {
        return String(Math.round(value));
    }
    return `${compact.format(value)}${timeUnit === undefined ? '' : ` ${timeUnit}`}`;
}

/** Solver time label for a sample, keeping the exact printed string. */
export function formatHistorySampleTime(sample: OpenFOAMHistorySample): string {
    if (sample.time !== undefined) {
        const unit = sample.timeUnit === 'h' ? ' h' : sample.timeUnit === 's' ? ' s' : '';
        return sample.time + unit;
    }
    return sample.timeValue === undefined ? 'no time' : `${compact.format(sample.timeValue)} ${sample.timeUnit ?? ''}`.trim();
}

const COVERAGE_REASONS: Record<string, string> = {
    'more-available': 'More log remains to read.',
    'partial-line': 'The log ends in a partial line.',
    'line-too-long': 'A very long log line was skipped.',
    'page-budget': 'Reading stopped at the page budget.',
    'byte-limit': 'Reading stopped at the byte limit.',
    'series-limit': 'Some series were omitted at the series limit.',
    'log-missing': 'The attempt log is unavailable.',
    'log-unreadable': 'The attempt log could not be read.',
    'log-changed': 'The log changed while it was being read.',
    'record-unreadable': 'The attempt record is damaged; the log was still read.',
    'legacy-attempt': 'This older attempt has limited history metadata.',
    'no-samples': 'No residual or Courant lines were found.'
};

/** Preserve omissions when a later history page finishes the read. */
export function mergeHistoryCoverage(previous: OpenFOAMHistoryCoverage, page: OpenFOAMHistoryCoverage): OpenFOAMHistoryCoverage {
    const loss = previous.reason === 'line-too-long' || previous.reason === 'series-limit';
    const retainLoss = loss && (page.state === 'complete' || page.reason === 'more-available' || page.reason === 'partial-line');
    return {
        ...page,
        ...(retainLoss ? { state: 'incomplete', reason: previous.reason, detail: previous.detail } : {}),
        firstLine: previous.firstLine ?? page.firstLine,
        lastLine: page.lastLine ?? previous.lastLine
    };
}

/** One-line coverage summary for the monitor status line. */
export function summarizeHistoryCoverage(coverage: OpenFOAMHistoryCoverage | undefined): string {
    if (coverage === undefined) {
        return 'History not read yet.';
    }
    const bytes = coverage.bytesTotal === undefined ? '' : ` · ${formatBytes(coverage.bytesRead)} of ${formatBytes(coverage.bytesTotal)}`;
    if (coverage.state === 'complete') {
        return `Complete history${bytes}`;
    }
    const reason = coverage.reason === undefined ? 'Incomplete history' : (COVERAGE_REASONS[coverage.reason] ?? 'Incomplete history');
    return `${reason}${coverage.detail === undefined ? '' : ` ${coverage.detail}`}${bytes}`;
}

/** Human byte count used by coverage text. */
export function formatBytes(value: number): string {
    if (!Number.isFinite(value) || value < 0) {
        return '—';
    }
    if (value < 1024) {
        return `${Math.round(value)} B`;
    }
    if (value < 1024 * 1024) {
        return `${(value / 1024).toFixed(1)} KB`;
    }
    return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}
