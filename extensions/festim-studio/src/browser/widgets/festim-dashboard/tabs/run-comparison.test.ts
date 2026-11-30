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

import { describe, expect, it } from 'vitest';
import { createDefaultFestimState, type FestimRunHistoryEntry, type FestimRunHistoryRow } from '../../../../common/festim-state-schema';
import type { FestimExportSummaryRow } from './results-summary';
import {
    appendRunHistory,
    buildFestimRunHistoryEntry,
    buildRunHistoryRecordKey,
    capRunHistory,
    compareRuns,
    formatRunComparisonPercent,
    nextRunHistoryId,
    renameRunHistoryEntry,
    runHistoryEntryLabel,
    toRunHistoryRows
} from './run-comparison';

function historyRow(exportId: number, kind: string, latest: number, target?: string): FestimRunHistoryRow {
    return { exportId, kind, label: kind, rows: 3, latest, target };
}

function historyEntry(id: number, rows: FestimRunHistoryRow[], label?: string): FestimRunHistoryEntry {
    return { id, recordedAt: `2026-01-${String(id).padStart(2, '0')}T00:00:00.000Z`, label, rows };
}

function summaryRow(exportId: number, kind: string, latest: number, path?: string): FestimExportSummaryRow {
    return {
        exportId,
        kind,
        label: kind,
        filename: path,
        latest,
        min: latest - 1,
        max: latest + 1,
        rows: 3,
        target: 'bulk',
        path
    };
}

describe('run history helpers', () => {
    it('derives the display label and the next id', () => {
        expect(runHistoryEntryLabel({ id: 3, label: ' medium ' })).toBe('medium');
        expect(runHistoryEntryLabel({ id: 3 })).toBe('Run 3');
        expect(runHistoryEntryLabel({ id: 3, label: '   ' })).toBe('Run 3');
        expect(nextRunHistoryId([])).toBe(1);
        expect(nextRunHistoryId([historyEntry(2, []), historyEntry(7, [])])).toBe(8);
        expect(nextRunHistoryId([historyEntry(2, []), { ...historyEntry(0, []), id: 0 }])).toBe(3);
    });

    it('caps the history at the newest entries', () => {
        const entries = Array.from({ length: 25 }, (_, index) => historyEntry(index + 1, []));
        const capped = capRunHistory(entries);
        expect(capped).toHaveLength(20);
        expect(capped[0].id).toBe(6);
        expect(capped[19].id).toBe(25);
        expect(capRunHistory(entries, 5).map((entry) => entry.id)).toEqual([21, 22, 23, 24, 25]);
        expect(capRunHistory([], 5)).toEqual([]);
    });

    it('appends without mutating the input state and drops the oldest entry', () => {
        const state = createDefaultFestimState();
        state.runHistory = Array.from({ length: 20 }, (_, index) => historyEntry(index + 1, []));
        const next = appendRunHistory(state, historyEntry(21, []));
        expect(next).not.toBe(state);
        expect(state.runHistory).toHaveLength(20);
        expect(next.runHistory).toHaveLength(20);
        expect(next.runHistory?.[0].id).toBe(2);
        expect(next.runHistory?.[19].id).toBe(21);
    });

    it('renames entries, trims labels, and falls back to Run N on an empty label', () => {
        const history = [historyEntry(1, []), historyEntry(2, [])];
        const renamed = renameRunHistoryEntry(history, 2, ' fine ');
        expect(renamed[1].label).toBe('fine');
        expect(renamed[0]).toBe(history[0]);
        expect(history[1].label).toBeUndefined();
        expect(renameRunHistoryEntry(history, 2, '   ')[1].label).toBe('Run 2');
    });

    it('stores only documented summary fields with basename filenames and no paths', () => {
        const rows = toRunHistoryRows([
            summaryRow(1, 'TotalVolume', 10, '/tmp/run/inventory.csv'),
            { ...summaryRow(2, 'SurfaceFlux', 4), rows: 0 },
            { ...summaryRow(3, 'AverageVolume', Number.NaN) }
        ]);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
            exportId: 1,
            kind: 'TotalVolume',
            label: 'TotalVolume',
            filename: 'inventory.csv',
            latest: 10,
            min: 9,
            max: 11,
            rows: 3,
            target: 'bulk'
        });
        expect(JSON.stringify(rows)).not.toContain('/tmp');
        expect(JSON.stringify(rows)).not.toContain('"path"');
    });

    it('builds a default Run N entry with final time and processes, and skips empty runs', () => {
        const existing = [historyEntry(3, [])];
        const entry = buildFestimRunHistoryEntry({
            history: existing,
            rows: [summaryRow(1, 'TotalVolume', 10, '/run/inventory.csv')],
            recordedAt: '2026-02-01T12:00:00.000Z',
            finalTime: 100,
            processes: 2
        });
        expect(entry).toMatchObject({
            id: 4,
            label: 'Run 4',
            recordedAt: '2026-02-01T12:00:00.000Z',
            finalTime: 100,
            processes: 2
        });
        expect(entry?.rows).toHaveLength(1);
        expect(JSON.stringify(entry)).not.toContain('/run');

        expect(
            buildFestimRunHistoryEntry({
                history: existing,
                rows: [],
                recordedAt: '2026-02-01T12:00:00.000Z'
            })
        ).toBeUndefined();

        const labeled = buildFestimRunHistoryEntry({
            history: existing,
            rows: [summaryRow(1, 'TotalVolume', 10)],
            recordedAt: '2026-02-01T12:00:00.000Z',
            label: ' coarse ',
            finalTime: Number.NaN,
            processes: 0
        });
        expect(labeled?.label).toBe('coarse');
        expect(labeled?.finalTime).toBeUndefined();
        expect(labeled?.processes).toBeUndefined();
    });

    it('keys a recording by the run start and the output-file set', () => {
        const first = buildRunHistoryRecordKey(1000, ['/run/a.csv', '/run/b.csv']);
        const reordered = buildRunHistoryRecordKey(1000, ['/run/b.csv', '/run/a.csv']);
        expect(first).toBe(reordered);
        expect(buildRunHistoryRecordKey(1001, ['/run/a.csv', '/run/b.csv'])).not.toBe(first);
        expect(buildRunHistoryRecordKey(1000, ['/run/a.csv', '/run/c.csv'])).not.toBe(first);
    });
});

describe('compareRuns', () => {
    it('matches exports by id and computes delta and relative change', () => {
        const baseline = historyEntry(1, [historyRow(1, 'TotalVolume', 100), historyRow(2, 'SurfaceFlux', 100)]);
        const candidate = historyEntry(2, [historyRow(2, 'SurfaceFlux', 106), historyRow(1, 'TotalVolume', 105)]);
        const rows = compareRuns(baseline, candidate);
        expect(rows).toHaveLength(2);
        expect(rows[0]).toMatchObject({
            exportId: 1,
            baselineLatest: 100,
            candidateLatest: 105,
            delta: 5,
            relativePercent: 5,
            exceedsTolerance: false,
            missing: undefined
        });
        expect(rows[1]).toMatchObject({
            exportId: 2,
            delta: 6,
            relativePercent: 6,
            exceedsTolerance: true,
            missing: undefined
        });
        expect(rows[1].key).not.toBe(rows[0].key);
    });

    it('adds run-level derived series as comparison rows matched by name', () => {
        const baseline = {
            ...historyEntry(1, [historyRow(1, 'TotalVolume', 100)]),
            derivedSeries: [
                {
                    id: 1,
                    name: 'Total flux',
                    unit: 'particles/m²/s',
                    expression: 'left_flux + right_flux',
                    sources: [{ name: 'left_flux', filename: 'left.csv' }],
                    latest: 10,
                    min: 1,
                    max: 10,
                    samples: 3,
                    alignment: 'exact' as const
                }
            ]
        };
        const candidate = {
            ...historyEntry(2, [historyRow(1, 'TotalVolume', 101)]),
            derivedSeries: [
                {
                    id: 1,
                    name: 'Total flux',
                    unit: 'particles/m²/s',
                    expression: 'left_flux + right_flux',
                    sources: [{ name: 'left_flux', filename: 'left.csv' }],
                    latest: 12,
                    min: 2,
                    max: 12,
                    samples: 4,
                    alignment: 'interpolated' as const
                }
            ]
        };
        const rows = compareRuns(baseline, candidate);
        const derived = rows.find((row) => row.kind === 'Derived series');
        expect(derived).toMatchObject({
            label: 'Total flux',
            exportId: undefined,
            unit: 'particles/m²/s',
            baselineLatest: 10,
            candidateLatest: 12,
            delta: 2,
            relativePercent: 20,
            exceedsTolerance: true,
            missing: undefined
        });
    });

    it('falls back to kind and target when export ids were re-authored', () => {
        const baseline = historyEntry(1, [historyRow(1, 'SurfaceFlux', 100, 'outer')]);
        const candidate = historyEntry(2, [historyRow(9, 'surface_flux', 90, 'outer')]);
        const rows = compareRuns(baseline, candidate);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
            exportId: 9,
            baselineLatest: 100,
            candidateLatest: 90,
            delta: -10,
            relativePercent: -10,
            missing: undefined,
            exceedsTolerance: true
        });
    });

    it('keeps one-sided exports visible with an explicit missing side', () => {
        const baseline = historyEntry(1, [historyRow(1, 'TotalVolume', 100), historyRow(2, 'SurfaceFlux', 7)]);
        const candidate = historyEntry(2, [historyRow(1, 'TotalVolume', 101), historyRow(3, 'GasPressure', 4)]);
        const rows = compareRuns(baseline, candidate);
        const missingCandidate = rows.find((row) => row.exportId === 2);
        const missingBaseline = rows.find((row) => row.exportId === 3);
        expect(missingCandidate).toMatchObject({
            missing: 'candidate',
            baselineLatest: 7,
            candidateLatest: undefined,
            delta: undefined,
            relativePercent: undefined,
            exceedsTolerance: false
        });
        expect(missingBaseline).toMatchObject({
            missing: 'baseline',
            baselineLatest: undefined,
            candidateLatest: 4,
            delta: undefined,
            relativePercent: undefined,
            exceedsTolerance: false
        });
        expect(rows.filter((row) => row.missing !== undefined)).toHaveLength(2);
    });

    it('leaves relative change undefined for a zero baseline and warns on a nonzero candidate', () => {
        const baseline = historyEntry(1, [historyRow(1, 'SurfaceFlux', 0), historyRow(2, 'TotalVolume', 0)]);
        const candidate = historyEntry(2, [historyRow(1, 'SurfaceFlux', 2), historyRow(2, 'TotalVolume', 0)]);
        const rows = compareRuns(baseline, candidate);
        expect(rows[0]).toMatchObject({
            baselineZero: true,
            delta: 2,
            relativePercent: undefined,
            exceedsTolerance: true
        });
        expect(rows[1]).toMatchObject({
            baselineZero: true,
            delta: 0,
            relativePercent: undefined,
            exceedsTolerance: false
        });
    });

    it('uses the magnitude of a negative baseline for relative change', () => {
        const rows = compareRuns(
            historyEntry(1, [historyRow(1, 'SurfaceFlux', -100)]),
            historyEntry(2, [historyRow(1, 'SurfaceFlux', -90)])
        );
        expect(rows[0]).toMatchObject({ delta: 10, relativePercent: 10, exceedsTolerance: true });
    });
});

describe('formatRunComparisonPercent', () => {
    it('formats signed percentages and undefined baselines', () => {
        expect(formatRunComparisonPercent(undefined)).toBe('n/a');
        expect(formatRunComparisonPercent(Number.NaN)).toBe('n/a');
        expect(formatRunComparisonPercent(0)).toBe('0%');
        expect(formatRunComparisonPercent(5)).toBe('+5.0%');
        expect(formatRunComparisonPercent(-4.24)).toBe('-4.2%');
        expect(formatRunComparisonPercent(12.345)).toBe('+12.3%');
    });
});
