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
 * Pure run-history and manual mesh-convergence model for the Results tab.
 *
 * Every successful run records one summary entry: the export-summary rows, the
 * final time, and the process count, with no artifact paths or raw field data.
 * Two entries compare per export (latest values, absolute delta, relative
 * change), flag changes above the convergence threshold, and show exports that
 * exist in only one run. Remeshing and rerunning stay manual: the user picks a
 * mesh size in the CAD mesh dialog and runs each case.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import type { FestimRunHistoryEntry, FestimRunHistoryRow, FestimState } from '../../../../common/festim-state-schema';
import { FESTIM_MAX_RUN_HISTORY } from '../../../../common/festim-state-schema';
import type { FestimExportSummaryRow } from './results-summary';

/** Relative-change threshold above which a compared export warns. */
export const RUN_COMPARISON_THRESHOLD_PERCENT = 5;

/** One row of a baseline/candidate comparison. */
export interface FestimRunComparisonRow {
    /** Stable row key for React rendering. */
    key: string;
    /** Authoring export id from the run that still defines the row. */
    exportId?: number;
    /** Export kind as authored. */
    kind: string;
    /** Row title (prefers the candidate's authored name). */
    label: string;
    /** Value unit. */
    unit?: string;
    /** Resolved surface/volume target. */
    target?: string;
    /** Baseline latest value. */
    baselineLatest?: number;
    /** Candidate latest value. */
    candidateLatest?: number;
    /** Candidate minus baseline (when both values exist). */
    delta?: number;
    /** Relative change against `|baseline|` in percent; undefined for a zero baseline. */
    relativePercent?: number;
    /** Side that has no matching export row. */
    missing?: 'baseline' | 'candidate';
    /** Whether the relative change exceeds {@link RUN_COMPARISON_THRESHOLD_PERCENT}. */
    exceedsTolerance: boolean;
    /** Whether the baseline latest value is exactly zero (relative change is undefined). */
    baselineZero: boolean;
}

/** Input for {@link buildFestimRunHistoryEntry}. */
export interface FestimRunHistoryEntryInput {
    /** Existing history, used for the next id and default label. */
    history: readonly FestimRunHistoryEntry[];
    /** Summary rows built from the run's CSV artifacts. */
    rows: readonly FestimExportSummaryRow[];
    /** Record timestamp (ISO 8601); defaults to now. */
    recordedAt?: string;
    /** Hydrogen-problem final time (s). */
    finalTime?: number;
    /** MPI process count used by the run. */
    processes?: number;
    /** Optional user label; defaults to `Run N`. */
    label?: string;
}

/** Normalize an export kind for fallback matching. */
function normalizeComparisonKind(kind: string): string {
    return kind
        .toLowerCase()
        .replace(/[\s_-]+/g, '')
        .trim();
}

/** Basename that tolerates both POSIX and Windows separators. */
function comparisonBasename(value: string): string {
    const normalized = value.replace(/\\/g, '/');
    const index = normalized.lastIndexOf('/');
    return (index >= 0 ? normalized.slice(index + 1) : normalized).trim();
}

/** Display label for a recorded run: the user label, otherwise `Run N`. */
export function runHistoryEntryLabel(entry: Pick<FestimRunHistoryEntry, 'id' | 'label'>): string {
    const label = entry.label?.trim();
    return label !== undefined && label.length > 0 ? label : `Run ${entry.id}`;
}

/** Next positive history id (maximum recorded id plus one). */
export function nextRunHistoryId(history: readonly FestimRunHistoryEntry[]): number {
    let maximum = 0;
    for (const entry of history) {
        if (Number.isInteger(entry.id) && entry.id > maximum) {
            maximum = entry.id;
        }
    }
    return maximum + 1;
}

/** Keep the newest entries; the oldest drop first at the cap. */
export function capRunHistory(
    entries: readonly FestimRunHistoryEntry[],
    maximum: number = FESTIM_MAX_RUN_HISTORY
): FestimRunHistoryEntry[] {
    const safeMaximum = Number.isFinite(maximum) ? Math.max(1, Math.floor(maximum)) : FESTIM_MAX_RUN_HISTORY;
    return entries.slice(Math.max(0, entries.length - safeMaximum));
}

/**
 * Append one recorded entry and cap the history. Returns a new state object;
 * the input state and its history array stay untouched.
 */
export function appendRunHistory(state: FestimState, entry: FestimRunHistoryEntry): FestimState {
    return { ...state, runHistory: capRunHistory([...(state.runHistory ?? []), entry]) };
}

/** Rename one entry; an empty label falls back to `Run N`. Returns a new list. */
export function renameRunHistoryEntry(history: readonly FestimRunHistoryEntry[], id: number, label: string): FestimRunHistoryEntry[] {
    const trimmed = label.trim();
    return history.map((entry) => (entry.id === id ? { ...entry, label: trimmed.length > 0 ? trimmed : `Run ${entry.id}` } : entry));
}

/**
 * Convert export summary rows to durable history rows. Only documented summary
 * fields are copied, filenames are reduced to basenames, and empty or
 * non-finite rows are skipped so a malformed CSV never becomes history.
 */
export function toRunHistoryRows(rows: readonly FestimExportSummaryRow[]): FestimRunHistoryRow[] {
    const historyRows: FestimRunHistoryRow[] = [];
    for (const row of rows) {
        if (!Number.isInteger(row.exportId) || row.exportId < 1) {
            continue;
        }
        if (typeof row.latest !== 'number' || !Number.isFinite(row.latest)) {
            continue;
        }
        if (!Number.isInteger(row.rows) || row.rows < 1) {
            continue;
        }
        const filename = row.filename !== undefined ? comparisonBasename(row.filename) : undefined;
        historyRows.push({
            exportId: row.exportId,
            kind: row.kind,
            label: row.label,
            unit: row.unit,
            filename: filename !== undefined && filename.length > 0 ? filename : undefined,
            latest: row.latest,
            min: row.min,
            max: row.max,
            rows: row.rows,
            target: row.target
        });
    }
    return historyRows;
}

/**
 * Build one history entry from a successful run's summary rows. Returns
 * `undefined` when the run wrote no usable summary row, which keeps failed,
 * empty, and zero-sample runs out of the history.
 */
export function buildFestimRunHistoryEntry(input: FestimRunHistoryEntryInput): FestimRunHistoryEntry | undefined {
    const rows = toRunHistoryRows(input.rows);
    if (rows.length === 0) {
        return undefined;
    }
    const id = nextRunHistoryId(input.history);
    const requestedLabel = input.label?.trim();
    const label = requestedLabel !== undefined && requestedLabel.length > 0 ? requestedLabel : `Run ${id}`;
    const entry: FestimRunHistoryEntry = {
        id,
        recordedAt: input.recordedAt ?? new Date().toISOString(),
        label,
        rows
    };
    if (input.finalTime !== undefined && Number.isFinite(input.finalTime) && input.finalTime >= 0) {
        entry.finalTime = input.finalTime;
    }
    if (input.processes !== undefined && Number.isInteger(input.processes) && input.processes >= 1) {
        entry.processes = input.processes;
    }
    return entry;
}

/**
 * Guard key for one run recording: the run start plus the output-file set.
 * The key is transient and never persisted, so it may carry full artifact
 * paths even though history entries never do.
 */
export function buildRunHistoryRecordKey(startedAt: number, files: readonly string[]): string {
    const names = files.map(comparisonBasename).sort().join('|');
    return `${startedAt}:${names}`;
}

/** Candidate key used when two runs disagree on export ids after re-authoring. */
function fallbackRowKey(row: FestimRunHistoryRow): string {
    if (!Number.isInteger(row.exportId) || row.exportId < 1) {
        return `label:${(row.label ?? '').trim().toLowerCase()}`;
    }
    return `kind:${normalizeComparisonKind(row.kind)}|target:${(row.target ?? '').trim().toLowerCase()}`;
}

/** Run-level derived series exposed as comparison rows by display name. */
function derivedComparisonRows(entry: FestimRunHistoryEntry): FestimRunHistoryRow[] {
    return (entry.derivedSeries ?? []).map((series) => ({
        exportId: 0,
        kind: 'Derived series',
        label: series.name,
        ...(series.unit !== undefined ? { unit: series.unit } : {}),
        ...(series.latest !== undefined ? { latest: series.latest } : {}),
        ...(series.min !== undefined ? { min: series.min } : {}),
        ...(series.max !== undefined ? { max: series.max } : {}),
        rows: Number.isInteger(series.samples) && series.samples >= 0 ? series.samples : 0
    }));
}

/** Build one comparison row from an optional baseline and candidate row. */
function comparisonRow(
    baseline: FestimRunHistoryRow | undefined,
    candidate: FestimRunHistoryRow | undefined,
    index: number
): FestimRunComparisonRow {
    const base = candidate ?? baseline;
    const baselineLatest =
        baseline !== undefined && typeof baseline.latest === 'number' && Number.isFinite(baseline.latest) ? baseline.latest : undefined;
    const candidateLatest =
        candidate !== undefined && typeof candidate.latest === 'number' && Number.isFinite(candidate.latest) ? candidate.latest : undefined;
    const delta = baselineLatest !== undefined && candidateLatest !== undefined ? candidateLatest - baselineLatest : undefined;
    const relativePercent =
        delta !== undefined && baselineLatest !== undefined && baselineLatest !== 0 ? (delta / Math.abs(baselineLatest)) * 100 : undefined;
    const baselineZero = baselineLatest === 0;
    const missing: FestimRunComparisonRow['missing'] =
        baseline === undefined ? 'baseline' : candidate === undefined ? 'candidate' : undefined;
    const exportId = base?.exportId !== undefined && Number.isInteger(base.exportId) && base.exportId > 0 ? base.exportId : undefined;
    const rowKey = exportId !== undefined ? `id:${exportId}` : base !== undefined ? fallbackRowKey(base) : `row:${index}`;
    const exceedsTolerance =
        relativePercent !== undefined
            ? Math.abs(relativePercent) > RUN_COMPARISON_THRESHOLD_PERCENT
            : baselineZero && candidateLatest !== undefined && candidateLatest !== 0;
    return {
        key: `${rowKey}#${index}`,
        exportId,
        kind: base?.kind ?? '—',
        label: base?.label ?? base?.kind ?? '—',
        unit: candidate?.unit ?? baseline?.unit,
        target: candidate?.target ?? baseline?.target,
        baselineLatest,
        candidateLatest,
        delta,
        relativePercent,
        missing,
        exceedsTolerance,
        baselineZero
    };
}

/**
 * Compare two recorded runs per export. Rows match by `exportId` first, then
 * by normalized `kind` + `target` for exports re-authored between runs.
 * Exports present in only one run stay in the result with `missing` set, so
 * disappearing series are visible instead of silently omitted.
 */
export function compareRuns(baseline: FestimRunHistoryEntry, candidate: FestimRunHistoryEntry): FestimRunComparisonRow[] {
    const baselineRows = [...(baseline.rows ?? []), ...derivedComparisonRows(baseline)];
    const candidateRows = [...(candidate.rows ?? []), ...derivedComparisonRows(candidate)];
    const candidateUsed = new Array<boolean>(candidateRows.length).fill(false);
    const baselineUsed = new Array<boolean>(baselineRows.length).fill(false);
    const pairs: Array<{ baseline?: FestimRunHistoryRow; candidate?: FestimRunHistoryRow }> = [];

    // Pass 1: exact export ids (stable across a normal remesh + rerun).
    baselineRows.forEach((row, index) => {
        if (!Number.isInteger(row.exportId) || row.exportId < 1) {
            return;
        }
        const match = candidateRows.findIndex(
            (candidateRow, candidateIndex) => !candidateUsed[candidateIndex] && candidateRow.exportId === row.exportId
        );
        if (match >= 0) {
            baselineUsed[index] = true;
            candidateUsed[match] = true;
            pairs.push({ baseline: row, candidate: candidateRows[match] });
        }
    });

    // Pass 2: re-authored ids fall back to kind + target.
    baselineRows.forEach((row, index) => {
        if (baselineUsed[index]) {
            return;
        }
        const key = fallbackRowKey(row);
        const match = candidateRows.findIndex(
            (candidateRow, candidateIndex) => !candidateUsed[candidateIndex] && fallbackRowKey(candidateRow) === key
        );
        if (match >= 0) {
            baselineUsed[index] = true;
            candidateUsed[match] = true;
            pairs.push({ baseline: row, candidate: candidateRows[match] });
        }
    });

    // Baseline-only exports are explicit missing-in-candidate rows.
    baselineRows.forEach((row, index) => {
        if (!baselineUsed[index]) {
            pairs.push({ baseline: row });
        }
    });
    // Candidate-only exports are explicit missing-in-baseline rows.
    candidateRows.forEach((row, index) => {
        if (!candidateUsed[index]) {
            pairs.push({ candidate: row });
        }
    });

    return pairs.map((pair, index) => comparisonRow(pair.baseline, pair.candidate, index));
}

/** Signed percent label; `n/a` when the baseline is zero or a value is missing. */
export function formatRunComparisonPercent(value: number | undefined): string {
    if (value === undefined || !Number.isFinite(value)) {
        return 'n/a';
    }
    if (value === 0) {
        return '0%';
    }
    const rounded = value.toFixed(1);
    return `${value > 0 ? '+' : ''}${rounded === '-0.0' ? '0.0' : rounded}%`;
}
