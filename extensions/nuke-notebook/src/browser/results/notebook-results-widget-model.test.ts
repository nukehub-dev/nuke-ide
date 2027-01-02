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

import { describe, expect, it } from 'vitest';
import { chartToTable, parseDataResourceJson, tableColumnKey } from './notebook-chart-table';
import type { ParsedChart, ParsedTable } from './notebook-chart-table';
import type { PinnedResult } from './notebook-results-pins';
import type { NotebookOutputRecord, ResultOutputProjection } from './notebook-results-service';
import type { LiveWidgetState } from '../../common/nuke-notebook-protocol';
import { WIDGET_VIEW_MIME } from './notebook-passive-widget';
import {
    buildChartViewData,
    buildPinCsv,
    collectChartSamples,
    computeLinearTicks,
    computeLogTicks,
    createTableCellSelection,
    describeActiveTableCell,
    describeOutputForNotice,
    describeOutputKind,
    describeOutputPickerEntry,
    describePinForNotice,
    describePinPickerEntry,
    describeProjectionDetail,
    formatAxes,
    formatCellValue,
    formatChartTick,
    formatPinnedAt,
    formatComparisonAppliedLabel,
    formatComparisonChartExportTitle,
    formatPinSource,
    formatSampleEntry,
    isTableCellSelected,
    mapTableSelectionColumns,
    mirrorLiveWidgetOutputs,
    moveTableSelection,
    normalizeTableSelection,
    planTableColumns,
    prepareTableView,
    resolveTableGridKey,
    resultRefKey,
    resultRowContent,
    sampleIndices,
    compareItemOptionLabel,
    comparisonSelectionDiverged,
    serializePinJson,
    serializeProjectionCsv,
    serializeTableSelection,
    serializeTableSelectionCsv,
    tableForProjectionExport,
    writeClipboardText
} from './notebook-results-widget-model';

function table(): ParsedTable {
    return {
        kind: 'table',
        columns: [
            { name: 'name', type: 'string' },
            { name: 'value', type: 'number' },
            { name: 'group', type: 'string' }
        ],
        rows: [
            { name: 'b', value: 0.30000000000000004, group: 'x' },
            { name: 'a', value: null, group: 'x' },
            { name: 'c', value: 10, group: 'y' },
            { name: 'd', value: 2, group: 'x' }
        ],
        totalRows: 4,
        previewRows: 4,
        truncated: false,
        warnings: []
    };
}

function previewTable(): ParsedTable {
    return {
        kind: 'table',
        columns: [
            { name: 'x', type: 'number' },
            { name: 'y', type: 'number' }
        ],
        rows: Array.from({ length: 200 }, (_value, index) => ({ x: index, y: index * 2 })),
        totalRows: 500,
        previewRows: 200,
        truncated: true,
        warnings: ['Showing the first 200 of 500 rows.']
    };
}

function chart(overrides: Partial<ParsedChart> = {}): ParsedChart {
    return {
        kind: 'chart',
        traces: [
            { name: 'Run A', type: 'scatter', mode: 'lines+markers', x: [1, 2, 3], y: [10, 20, 30], numericX: true },
            { name: 'Run B', type: 'bar', mode: undefined, x: [1, 2, 3], y: [5, 6, 7], numericX: true }
        ],
        title: 'Flux profile',
        xTitle: 'Distance [cm]',
        yTitle: 'Flux [n/cm2-s]',
        shortened: false,
        warnings: [],
        ...overrides
    };
}

describe('Results rows', () => {
    it('describes the chosen preview with a bounded readable caption', () => {
        const base = { displayTruncated: false, outputLimited: false, mime: 'application/vnd.plotly.v1+json' };
        expect(resultRowContent({ ...base, kind: 'chart', chart: chart() })).toMatchObject({ title: 'Flux profile', detail: '2 series' });
        expect(resultRowContent({ ...base, kind: 'table', table: previewTable() })).toMatchObject({
            title: 'Table',
            detail: '200 of 500 rows'
        });
        const text = { ...base, kind: 'text' as const, text: 'a\nb' + 'c'.repeat(200), byteLength: 203, previewByteLength: 203 };
        const error = resultRowContent({ ...text, mime: 'application/vnd.code.notebook.stderr' });
        expect(error.title).toBe('Standard error');
        expect(error.detail.length).toBeLessThanOrEqual(100);
        expect(error.detail).not.toContain('\n');
        expect(resultRowContent({ ...text, mime: 'application/vnd.example.error' }).title).toBe('Text');
    });
});

describe('table view model', () => {
    it('filters and stably sorts preview rows with nulls last and preserved numeric precision', () => {
        const source = table();
        const filtered = prepareTableView(source, { search: 'x' });
        expect(filtered.visibleRows).toBe(3);
        expect(filtered.scopeMessage).toContain('all 4 rows');
        expect(filtered.resultMessage).toContain('3 of 4 preview rows match');

        const asc = prepareTableView(source, { sortColumn: 'value', sortDirection: 'asc' });
        expect(asc.rows.map((row) => row.name)).toEqual(['b', 'd', 'c', 'a']);
        expect(formatCellValue(asc.rows[0].value)).toBe('0.30000000000000004');
        const desc = prepareTableView(source, { sortColumn: 'value', sortDirection: 'desc' });
        expect(desc.rows.map((row) => row.name)).toEqual(['c', 'd', 'b', 'a']);

        const grouped = prepareTableView(source, { sortColumn: 'group' });
        // Equal category values keep their original order.
        expect(grouped.rows.map((row) => row.name)).toEqual(['b', 'a', 'd', 'c']);
        // Source rows and ordering are not mutated.
        expect(source.rows.map((row) => row.name)).toEqual(['b', 'a', 'c', 'd']);
    });

    it('states clearly when search and sort cover only preview rows', () => {
        const view = prepareTableView(previewTable(), { sortColumn: 'y', sortDirection: 'desc', search: '19' });
        expect(view.previewOnly).toBe(true);
        expect(view.scopeMessage).toBe('Showing the first 200 of 500 rows. Search and sort cover the preview rows only.');
        expect(view.totalRows).toBe(500);
        expect(view.previewRows).toBe(200);
        expect(view.columns).toEqual([
            { name: 'x', type: 'number' },
            { name: 'y', type: 'number' }
        ]);
        expect(view.rows[0].y).toBe(398);
    });

    it('handles keyboard selection ranges, clamping and TSV/CSV serialization', () => {
        let selection = createTableCellSelection(1, 1);
        expect(isTableCellSelected(selection, 1, 1)).toBe(true);
        selection = moveTableSelection(selection, 4, 3, 'ArrowDown', true);
        expect(normalizeTableSelection(selection)).toEqual({ top: 1, bottom: 2, left: 1, right: 1 });
        selection = moveTableSelection(selection, 4, 3, 'ArrowRight', true);
        expect(normalizeTableSelection(selection)).toEqual({ top: 1, bottom: 2, left: 1, right: 2 });
        expect(isTableCellSelected(selection, 2, 2)).toBe(true);
        expect(moveTableSelection(createTableCellSelection(0, 0), 1, 1, 'ArrowDown', false)).toEqual(createTableCellSelection(0, 0));
        expect(moveTableSelection(createTableCellSelection(0, 0), 4, 3, 'End', false)).toEqual({
            anchor: { row: 0, column: 2 },
            focus: { row: 0, column: 2 }
        });
        expect(moveTableSelection(createTableCellSelection(0, 0), 4, 3, 'PageDown', false).focus.row).toBe(3);
        const source = table();
        const tsv = serializeTableSelection(source.columns, source.rows, { anchor: { row: 0, column: 0 }, focus: { row: 1, column: 1 } });
        expect(tsv).toBe('b\t0.30000000000000004\na\t');
        const rawCsv = serializeTableSelectionCsv(
            [{ name: 'formula' }, { name: 'num' }],
            [{ formula: '=1+1', num: 0.30000000000000004 }],
            { anchor: { row: 0, column: 0 }, focus: { row: 0, column: 1 } },
            { spreadsheetSafe: false }
        );
        expect(rawCsv).toContain('=1+1,0.30000000000000004');
        const safeCsv = serializeTableSelectionCsv(
            [{ name: 'formula' }, { name: 'num' }],
            [{ formula: '=1+1', num: 0.30000000000000004 }],
            { anchor: { row: 0, column: 0 }, focus: { row: 0, column: 1 } },
            { spreadsheetSafe: true }
        );
        expect(safeCsv).toContain("'=1+1,0.30000000000000004");
    });

    it('sorts duplicate labels independently by stable id and never mutates the source table', () => {
        const parsed = parseDataResourceJson({
            schema: {
                fields: [
                    { name: 'a', title: 'value', type: 'number' },
                    { name: 'b', title: 'value', type: 'number' }
                ]
            },
            data: [
                { a: 2, b: 10 },
                { a: 1, b: 20 }
            ]
        });
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) {
            return;
        }
        const table = parsed.table;
        const sourceSnapshot = JSON.parse(JSON.stringify(table));
        const [first, second] = table.columns;
        const sortedFirst = prepareTableView(table, { sortColumn: tableColumnKey(first), sortDirection: 'asc' });
        expect(sortedFirst.rows.map((row) => row[tableColumnKey(first)])).toEqual([1, 2]);
        expect(sortedFirst.rows.map((row) => row[tableColumnKey(second)])).toEqual([20, 10]);
        const sortedSecond = prepareTableView(table, { sortColumn: tableColumnKey(second), sortDirection: 'desc' });
        expect(sortedSecond.rows.map((row) => row[tableColumnKey(second)])).toEqual([20, 10]);
        expect(sortedSecond.rows.map((row) => row[tableColumnKey(first)])).toEqual([1, 2]);
        const selected = serializeTableSelection(sortedFirst.columns, sortedFirst.rows, {
            anchor: { row: 0, column: 0 },
            focus: { row: 1, column: 1 }
        });
        expect(selected).toBe('1\t20\n2\t10');
        expect(table).toEqual(sourceSnapshot);
    });

    it('disables sorting for precision-limited rounded integer columns and reports scope text', () => {
        const parsed = parseDataResourceJson({
            schema: {
                fields: [
                    { name: 'big', type: 'integer' },
                    { name: 'x', type: 'number' }
                ]
            },
            data: [
                { big: 9223372036854775807, x: 2 },
                { big: 1, x: 1 }
            ]
        });
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) {
            return;
        }
        const table = parsed.table;
        const bigColumn = table.columns[0];
        const sorted = prepareTableView(table, { sortColumn: tableColumnKey(bigColumn), sortDirection: 'asc' });
        expect(sorted.sortColumn).toBeUndefined();
        expect(sorted.rows.map((row) => row.x)).toEqual([2, 1]);
        expect(sorted.scopeMessage).toBe('Search and sort cover all 2 rows.');
        expect(sorted.filterScopeMessage).toContain('Filtering is off');
        expect(sorted.filterScopeMessage).toContain('supplied preview rows');
        expect(sorted.visibleRangeMessage).toBe('Showing rows 1-2 of 2 supplied preview rows.');
        const filtered = prepareTableView(table, { search: '1' });
        expect(filtered.filterScopeMessage).toContain('Filter searched only the 2 supplied preview rows');
        expect(filtered.visibleRangeMessage).toBe('Showing rows 1-1 of 2 supplied preview rows.');
    });

    it('resolves keyboard actions for range selection, Escape, Return and copy', () => {
        const initial = createTableCellSelection(0, 0);
        const extended = resolveTableGridKey({ key: 'ArrowDown', shiftKey: true, selection: initial, rowCount: 4, columnCount: 3 });
        expect(extended).toMatchObject({ handled: true, action: 'move' });
        if (extended.handled && extended.action === 'move') {
            expect(normalizeTableSelection(extended.selection)).toEqual({ top: 0, bottom: 1, left: 0, right: 0 });
        }
        const cleared = resolveTableGridKey({ key: 'Escape', selection: initial, rowCount: 4, columnCount: 3 });
        expect(cleared).toEqual({ handled: true, action: 'clear', selection: undefined });
        const activated = resolveTableGridKey({ key: 'Enter', selection: initial, rowCount: 4, columnCount: 3 });
        expect(activated).toMatchObject({ handled: true, action: 'activate', address: { row: 0, column: 0 } });
        expect(resolveTableGridKey({ key: 'Enter', rowCount: 4, columnCount: 3 })).toEqual({ handled: false });
        expect(resolveTableGridKey({ key: 'c', ctrlKey: true, selection: initial, rowCount: 4, columnCount: 3 })).toEqual({
            handled: true,
            action: 'copy'
        });
        const fromCleared = resolveTableGridKey({ key: 'ArrowRight', rowCount: 2, columnCount: 2 });
        expect(fromCleared).toMatchObject({
            handled: true,
            action: 'move',
            selection: { anchor: { row: 0, column: 1 }, focus: { row: 0, column: 1 } }
        });
        expect(resolveTableGridKey({ key: 'a', selection: initial, rowCount: 4, columnCount: 3 })).toEqual({ handled: false });
        expect(resolveTableGridKey({ key: 'ArrowDown', rowCount: 0, columnCount: 3 })).toEqual({ handled: false });
    });

    it('describes the active cell with full text for accessibility callbacks', () => {
        const source = table();
        const active = describeActiveTableCell(source.columns, source.rows, createTableCellSelection(0, 1));
        expect(active).toMatchObject({
            row: 0,
            column: 1,
            rowNumber: 1,
            columnNumber: 2,
            columnId: 'value',
            columnLabel: 'value',
            valueText: '0.30000000000000004',
            isNull: false,
            unavailable: false
        });
        const missing = describeActiveTableCell(source.columns, source.rows, createTableCellSelection(1, 1));
        expect(missing).toMatchObject({ isNull: true, valueText: 'null (missing)', displayText: '∅' });
        expect(describeActiveTableCell(source.columns, source.rows, undefined)).toBeUndefined();
        expect(describeActiveTableCell(source.columns, source.rows, createTableCellSelection(99, 99))).toBeUndefined();
    });
});

describe('chart view model and export helpers', () => {
    it('samples over-limit traces explicitly, keeps dash patterns and reports dimensions/summary', () => {
        const large = chart({
            traces: [
                {
                    name: 'Big',
                    type: 'scatter',
                    mode: 'lines',
                    x: Array.from({ length: 1_500 }, (_value, index) => index),
                    y: Array.from({ length: 1_500 }, (_value, index) => index * 2),
                    numericX: true
                }
            ]
        });
        const view = buildChartViewData(large);
        expect(view.sampled).toBe(true);
        expect(view.traces[0].sampled).toBe(true);
        expect(view.traces[0].originalCount).toBe(1_500);
        expect(view.traces[0].x.length).toBeLessThanOrEqual(600);
        expect(view.summary).toContain('drawing sampled');
        expect(view.dashPatterns[0]).toBe('');
        expect(view.dashPatterns[1]).not.toBe('');
        const samples = collectChartSamples(view);
        expect(samples.length).toBe(view.traces[0].x.length);
        expect(formatSampleEntry(samples[0])).toContain('Big sample 1');
        expect(formatSampleEntry(undefined)).toBe('No sample selected.');
        expect(sampleIndices(5, 3)).toEqual([0, 2, 4]);
        expect(sampleIndices(3, 5)).toEqual([0, 1, 2]);

        const normal = buildChartViewData(chart());
        expect(normal.sampled).toBe(false);
        expect(normal.summary).toContain('2 series');
        expect(normal.traces.map((trace) => trace.mode)).toEqual(['lines+markers', 'bar']);

        const heatmap = buildChartViewData({
            kind: 'chart',
            traces: [],
            heatmap: {
                x: Array.from({ length: 60 }, (_value, index) => index),
                y: Array.from({ length: 60 }, (_value, index) => index),
                z: Array.from({ length: 60 }, (_value, row) => Array.from({ length: 60 }, (_v, col) => row + col))
            },
            shortened: false,
            warnings: []
        });
        expect(heatmap.heatmap?.sampledRows).toBe(true);
        expect(heatmap.heatmap?.sampledColumns).toBe(true);
        expect(heatmap.sampled).toBe(true);
        expect(heatmap.summary).toContain('60×60 heatmap');
    });

    it('computes linear/log ticks and formats chart ticks without crashing on edge ranges', () => {
        expect(computeLinearTicks(0, 10, 5)).toContain(0);
        expect(computeLinearTicks(0, 10, 5)).toContain(10);
        expect(computeLinearTicks(5, 5)).toEqual([5]);
        expect(computeLogTicks(1, 100)).toEqual([1, 10, 100]);
        expect(computeLogTicks(0, 100)).toEqual([]);
        expect(computeLogTicks(2, 8)).toEqual([2, 3, 4, 5, 6, 7, 8]);
        expect(computeLogTicks(0.02, 0.08)).toEqual([0.02, 0.03, 0.04, 0.05, 0.06, 0.07, 0.08]);
        const narrowLinear = computeLogTicks(1.1, 1.3);
        expect(narrowLinear.length).toBeGreaterThan(0);
        expect(narrowLinear.every((tick) => tick >= 1.1 && tick <= 1.3)).toBe(true);
        const single = computeLogTicks(5, 5);
        expect(single).toEqual([5]);
        expect(formatChartTick(100000)).toContain('e+');
        expect(formatChartTick(1.23456789)).toBe('1.23457');
    });

    it('exports explicit CSV and JSON for pins and charts while preserving numeric precision', () => {
        const tableSource = table();
        const csv = serializeProjectionCsv(
            { kind: 'table', mime: 'application/vnd.dataresource+json', table: tableSource, displayTruncated: false, outputLimited: false },
            { spreadsheetSafe: false }
        )!;
        expect(csv).toContain('name,value,group');
        expect(csv).toContain('b,0.30000000000000004,x');
        expect(
            tableForProjectionExport({
                kind: 'text',
                mime: 'text/plain',
                text: 'x',
                byteLength: 1,
                previewByteLength: 1,
                displayTruncated: false,
                outputLimited: false
            })
        ).toBeUndefined();
        expect(chartToTable(chart())?.columns.map((column) => column.name)).toEqual(['trace', 'x', 'y', 'sample']);
        const chartProjection = {
            kind: 'chart' as const,
            mime: 'application/vnd.plotly.v1+json',
            chart: chart(),
            displayTruncated: false,
            outputLimited: false
        };
        expect(serializeProjectionCsv(chartProjection, { spreadsheetSafe: false })).toContain('Run A,1,10,0');

        const pin: PinnedResult = {
            pinId: 'pin-1',
            label: 'Run 1 flux',
            pinnedAt: 1_700_000_000_000,
            source: { documentKey: 'doc', cellHandle: 2, cellId: 'cell-2', outputId: 'out-1' },
            targetDisplayName: 'nuke',
            runLabel: 'Run 4',
            outputId: 'out-1',
            mime: 'application/vnd.dataresource+json',
            data: { items: [] },
            units: 'n/cm2-s',
            detached: false
        };
        const pinCsv = buildPinCsv({ pin, projection: chartProjection }, { spreadsheetSafe: false });
        expect(pinCsv).toContain('Run A,1,10,0');
        const safePinCsv = buildPinCsv({ pin, projection: chartProjection }, { spreadsheetSafe: true });
        expect(safePinCsv).toBe(pinCsv?.replace(/Run A/g, 'Run A'));
        const json = JSON.parse(serializePinJson(pin, chartProjection));
        expect(json).toMatchObject({
            schemaVersion: 1,
            pinId: 'pin-1',
            label: 'Run 1 flux',
            units: 'n/cm2-s',
            detached: false,
            projectionKind: 'chart',
            data: { items: [] }
        });
        expect(formatPinnedAt(pin.pinnedAt)).toBe('2023-11-14T22:13:20.000Z');
        expect(formatPinnedAt(Number.NaN)).toBe('unknown time');
        expect(formatPinSource(pin)).toBe('Cell (cell-2) · output out-1');
        expect(formatPinSource({ ...pin, sourceCellLabel: 'Cell 3 (exec-cell)' })).toBe('Cell 3 (exec-cell) · output out-1');
        expect(formatPinSource({ ...pin, source: { documentKey: 'doc', cellHandle: 2, outputId: 'out-1' } })).toBe('output out-1');
        expect(formatPinSource({ ...pin, sourceCellLabel: 'Cell 3 (exec-cell)' })).not.toContain('Cell handle');
        expect(formatAxes({ x: 'x [cm]', y: 'y [MeV]' })).toBe('x: x [cm] · y: y [MeV]');
        expect(formatAxes(undefined)).toBe('');
    });

    it('labels the applied comparison pair and export title independently of pending picker state', () => {
        expect(formatComparisonAppliedLabel('Run 1', 'Run 2')).toBe('Displaying Run 1 vs Run 2');
        expect(formatComparisonChartExportTitle('Overlay comparison', 'Run 1', 'Run 2')).toBe(
            'Displaying Run 1 vs Run 2 · Overlay comparison'
        );
        expect(formatComparisonChartExportTitle('', 'Run 1', 'Run 2')).toBe('Displaying Run 1 vs Run 2');
    });

    it('detects picker and column-mapping changes and clears after revert', () => {
        const appliedMapping = { baselineX: 'x', baselineY: 'flux', latestX: 'x', latestY: 'flux' };
        const applied = { appliedBaselineKey: 'pin:a', appliedLatestKey: 'pin:b', appliedMapping };
        expect(comparisonSelectionDiverged({ ...applied, baselineKey: 'pin:a', latestKey: 'pin:b', currentMapping: appliedMapping })).toBe(
            false
        );
        expect(comparisonSelectionDiverged({ ...applied, baselineKey: 'pin:c', latestKey: 'pin:b', currentMapping: appliedMapping })).toBe(
            true
        );
        expect(comparisonSelectionDiverged({ ...applied, baselineKey: 'pin:a', latestKey: 'pin:c', currentMapping: appliedMapping })).toBe(
            true
        );
        expect(
            comparisonSelectionDiverged({
                ...applied,
                baselineKey: 'pin:a',
                latestKey: 'pin:b',
                currentMapping: { ...appliedMapping, latestY: 'other' }
            })
        ).toBe(true);
        expect(comparisonSelectionDiverged({ ...applied, baselineKey: 'pin:a', latestKey: 'pin:b', currentMapping: appliedMapping })).toBe(
            false
        );
    });

    it('distinguishes repeated pin labels using captured run and source cell labels', () => {
        const first = compareItemOptionLabel({ label: 'Sweep thickness = 30 cm', runLabel: 'Run 4' }, { duplicateLabel: true });
        const second = compareItemOptionLabel({ label: 'Sweep thickness = 30 cm', runLabel: 'Run 8' }, { duplicateLabel: true });
        expect(first).toBe('Sweep thickness = 30 cm · Run 4');
        expect(second).toBe('Sweep thickness = 30 cm · Run 8');
        expect(first).not.toBe(second);
        expect(compareItemOptionLabel({ label: 'Sweep 30 cm', sourceCellLabel: 'Cell 3 (exec-cell)' }, { duplicateLabel: true })).toBe(
            'Sweep 30 cm · Cell 3 (exec-cell)'
        );
        expect(compareItemOptionLabel({ label: 'Cell 1 · Run 4', runLabel: 'Run 4' })).toBe('Cell 1 · Run 4');
    });

    it('plans compact aligned table columns for narrow docks while keeping wide columns available', () => {
        const columns = [
            { name: 'x', type: 'number' as const },
            { name: 'baseline', type: 'number' as const },
            { name: 'latest', type: 'number' as const },
            { name: 'signed', type: 'number' as const },
            { name: 'relative', type: 'number' as const }
        ];
        const narrow = planTableColumns(columns, { leadingColumnKey: 'relative', width: 212 });
        expect(narrow.compact).toBe(true);
        expect(narrow.canExpand).toBe(true);
        expect(narrow.visibleColumns.map((column) => column.name)).toEqual(['x', 'relative']);
        expect(narrow.orderedColumns.map((column) => column.name)).toEqual(['x', 'relative', 'baseline', 'latest', 'signed']);
        const expanded = planTableColumns(columns, { leadingColumnKey: 'relative', width: 212, expanded: true });
        expect(expanded.visibleColumns.map((column) => column.name)).toEqual(['x', 'relative', 'baseline', 'latest', 'signed']);
        const wide = planTableColumns(columns, { leadingColumnKey: 'relative', width: 495 });
        expect(wide.compact).toBe(false);
        expect(wide.visibleColumns.map((column) => column.name)).toEqual(['x', 'baseline', 'latest', 'signed', 'relative']);
        const collapsedSelection = { anchor: { row: 0, column: 1 }, focus: { row: 0, column: 1 } };
        expect(mapTableSelectionColumns(collapsedSelection, narrow.visibleColumns, columns)).toEqual({
            anchor: { row: 0, column: 4 },
            focus: { row: 0, column: 4 }
        });
        expect(formatCellValue(-2.5)).toBe('-2.5');
        expect(formatCellValue(1.2345678901234567e-12)).toBe('1.2345678901234567e-12');
    });

    it('describes projections and reference keys clearly', () => {
        expect(
            describeOutputKind({
                kind: 'chart',
                mime: 'application/vnd.plotly.v1+json',
                chart: chart(),
                displayTruncated: false,
                outputLimited: false
            })
        ).toBe('Chart · 2 series');
        expect(
            describeOutputKind({
                kind: 'placeholder',
                mime: 'text/html',
                reason: 'unsafeMime',
                message: '[Output not rendered]',
                displayTruncated: false,
                outputLimited: false
            })
        ).toBe('Placeholder · unsafeMime');
        expect(
            describeProjectionDetail({
                kind: 'text',
                mime: 'text/plain',
                text: 'a\nb',
                byteLength: 3,
                previewByteLength: 3,
                displayTruncated: false,
                outputLimited: false
            })
        ).toBe('a b');
        expect(resultRefKey({ kind: 'pin', pinId: 'p1' })).toBe('pin:p1');
        expect(resultRefKey({ kind: 'output', documentKey: 'doc', cellHandle: 2, outputId: 'out' })).toBe('output:doc:2:out');
    });

    it('builds friendly MIME-free notification descriptions', () => {
        const chartProjection = {
            kind: 'chart' as const,
            mime: 'application/vnd.plotly.v1+json',
            chart: { ...chart(), title: 'Transmission (%)' },
            displayTruncated: false,
            outputLimited: false
        };
        expect(
            describeOutputForNotice({
                projection: chartProjection,
                cellLabel: 'Cell 5 (plot)',
                primaryMime: chartProjection.mime,
                outputType: 'display_data'
            } as never)
        ).toBe('"Transmission (%)" chart from Cell 5');
        expect(
            describeOutputForNotice({
                projection: {
                    kind: 'text',
                    mime: 'text/plain',
                    text: 'oops',
                    byteLength: 4,
                    previewByteLength: 4,
                    displayTruncated: false,
                    outputLimited: false
                },
                cellLabel: 'Cell 2',
                primaryMime: 'text/plain',
                outputType: 'error'
            } as never)
        ).toBe('error output from Cell 2');
        const pin = {
            pinId: 'pin-1',
            label: 'Cell 5 (plot) · Run 2 · application/vnd.plotly.v1+json',
            pinnedAt: 1,
            source: { documentKey: 'doc', cellHandle: 5, outputId: 'out' },
            outputId: 'out',
            mime: 'application/vnd.plotly.v1+json',
            data: {},
            detached: false
        } as PinnedResult;
        expect(describePinForNotice(pin, chartProjection)).toBe('"Transmission (%)" chart from Cell 5');
        expect(describePinForNotice(pin)).toBe('pinned result from Cell 5');
        expect(describePinForNotice(pin, chartProjection)).not.toMatch(/application\/vnd|plotly/i);
    });

    it('guards clipboard writes when navigator.clipboard is missing or rejects', async () => {
        expect(await writeClipboardText('hello', {})).toBe(false);
        expect(
            await writeClipboardText('hello', {
                clipboard: {
                    writeText: async () => undefined
                }
            })
        ).toBe(true);
        expect(
            await writeClipboardText('hello', {
                clipboard: {
                    writeText: async () => {
                        throw new Error('denied');
                    }
                }
            })
        ).toBe(false);
    });

    it('mirrors current live widget values as read-only passive Result projections without mutating outputs', () => {
        const output = {
            documentKey: 'doc',
            cellHandle: 1,
            outputId: 'out-1',
            workspaceTrusted: true,
            items: [
                {
                    mime: WIDGET_VIEW_MIME,
                    encoding: 'utf8',
                    data: JSON.stringify({ version_major: 2, version_minor: 0, model_id: 'model-1' })
                }
            ],
            projection: {
                kind: 'placeholder',
                mime: 'application/vnd.jupyter.widget-view+json',
                reason: 'invalid',
                message: 'saved widget',
                displayTruncated: false,
                outputLimited: false
            }
        } as unknown as NotebookOutputRecord;
        const live: LiveWidgetState = {
            commId: 'comm-1',
            modelId: 'model-1',
            module: '@jupyter-widgets/controls',
            modelName: 'IntSliderModel',
            moduleVersion: '2.0.0',
            description: 'Level',
            disabled: false,
            revision: 3,
            origin: { runId: 'run-1', cellHandle: 1 },
            kind: 'slider',
            numericKind: 'integer',
            value: 8,
            min: 0,
            max: 10,
            step: 2
        };
        const outputs = [output];
        const mirrored = mirrorLiveWidgetOutputs(outputs, [live]);
        expect(mirrored[0].projection).toMatchObject({
            kind: 'widget',
            mime: WIDGET_VIEW_MIME,
            widget: { modelId: 'model-1', modelName: 'IntSliderModel', value: 8, min: 0, max: 10, step: 2 }
        });
        expect(output.projection.kind).toBe('placeholder');
        expect(mirrorLiveWidgetOutputs(outputs, [])).toBe(outputs);
        expect(mirrorLiveWidgetOutputs(outputs, [{ ...live, modelId: 'other-model' }])).toBe(outputs);
    });
});

function pickerRecord(projection: ResultOutputProjection, overrides: Partial<NotebookOutputRecord> = {}): NotebookOutputRecord {
    const mime = projection.mime;
    return {
        identity: {
            documentKey: 'doc-1',
            cellHandle: 17,
            cellId: 'raw-cell-id',
            outputId: 'raw-output-id',
            runId: 'raw-run-id',
            executionGeneration: 2,
            revision: 4,
            payloadRevision: 'payload-a'
        },
        documentKey: 'doc-1',
        cellHandle: 17,
        outputId: 'raw-output-id',
        cellIndex: 6,
        outputPosition: 2,
        cellLabel: 'Cell 7 (raw-cell-id)',
        cellKind: 2,
        executionCount: 2,
        runLabel: 'Run 2',
        primaryMime: mime,
        mimeTypes: [mime],
        items: [{ mime, data: '', encoding: 'utf8', byteLength: 0 }],
        bundle: { items: [] },
        projection,
        workspaceTrusted: true,
        sourceLabel: 'study.ipynb',
        ...overrides
    };
}

describe('Results picker presentations', () => {
    it('uses human positions, short chart titles and bounded safe previews without duplicated MIME', () => {
        const chartProjection: ResultOutputProjection = {
            kind: 'chart',
            mime: 'application/vnd.plotly.v1+json',
            chart: {
                ...chart(),
                title: 'Transmission',
                traces: [
                    { name: 'Concrete', type: 'bar', mode: 'bar', x: [1, 2], y: [4, 5], numericX: true },
                    { name: 'Steel', type: 'bar', mode: 'bar', x: [1, 2], y: [0.01, 0.02], numericX: true }
                ]
            },
            displayTruncated: false,
            outputLimited: false
        };
        const chartRecord = pickerRecord(chartProjection);
        const chartEntry = describeOutputPickerEntry(chartRecord);
        expect(chartEntry.label).toBe('Transmission · Chart');
        expect(chartEntry.description).toBe('Cell 7 · Run 2 · Output 2');
        expect(chartEntry.preview).toContain('Concrete');
        expect(chartEntry.preview).toContain('Steel');
        expect(chartEntry.detail).toContain('application/vnd.plotly.v1+json');
        const mimeOccurrences =
            [chartEntry.label, chartEntry.description, chartEntry.preview ?? '', chartEntry.detail]
                .join(' ')
                .split('application/vnd.plotly.v1+json').length - 1;
        expect(mimeOccurrences).toBe(1);
        expect(chartEntry.label).not.toContain('raw-cell-id');
        expect(chartEntry.label).not.toContain('raw-output-id');
        expect(chartEntry.detail).not.toContain('Cell handle');
        expect(chartEntry.detail).not.toContain('raw-cell-id');
        expect(chartEntry.detail).not.toContain('raw-output-id');

        const textProjection: ResultOutputProjection = {
            kind: 'text',
            mime: 'text/plain',
            text: '<script>alert(1)</script> ' + 'sensitive output '.repeat(40),
            byteLength: 700,
            previewByteLength: 700,
            displayTruncated: false,
            outputLimited: false
        };
        const textEntry = describeOutputPickerEntry(
            pickerRecord(textProjection, { cellIndex: 4, executionCount: 1, outputPosition: 1, mimeTypes: ['text/plain'] })
        );
        expect(textEntry.label).toBe('Cell 5 · Text');
        expect(textEntry.description).toBe('Run 1 · Output 1');
        expect(textEntry.preview).toBeTruthy();
        expect(textEntry.preview!.length).toBeLessThanOrEqual(120);
        expect(textEntry.preview).not.toContain('<script');
        expect(textEntry.label).not.toContain('text/plain');
        expect(textEntry.description).not.toContain('text/plain');
        expect(textEntry.detail).toContain('text/plain');
        expect([textEntry.label, textEntry.description, textEntry.detail].join(' ').split('text/plain').length - 1).toBe(1);
        expect(textEntry.detail).not.toContain('sensitive output '.repeat(5));

        const tableEntry = describeOutputPickerEntry(
            pickerRecord(
                {
                    kind: 'table',
                    mime: 'application/vnd.dataresource+json',
                    table: previewTable(),
                    displayTruncated: false,
                    outputLimited: false
                },
                {
                    cellIndex: 0,
                    outputPosition: undefined,
                    executionCount: undefined,
                    runLabel: 'Saved',
                    mimeTypes: ['application/vnd.dataresource+json']
                }
            )
        );
        expect(tableEntry.label).toBe('Cell 1 · Table');
        expect(tableEntry.detail).toContain('application/vnd.dataresource+json');

        const imageEntry = describeOutputPickerEntry(
            pickerRecord(
                {
                    kind: 'image',
                    mime: 'image/png',
                    data: 'AAAA',
                    encoding: 'base64',
                    byteLength: 3,
                    width: 20,
                    height: 30,
                    pixels: 600,
                    displayTruncated: false,
                    outputLimited: false
                },
                { mimeTypes: ['image/png'] }
            )
        );
        expect(imageEntry.label).toBe('Cell 7 · Image');

        const animationEntry = describeOutputPickerEntry(
            pickerRecord(
                {
                    kind: 'animation',
                    mime: 'image/gif',
                    animation: {
                        version: 1,
                        mime: 'image/gif',
                        width: 2,
                        height: 2,
                        frameCount: 2,
                        loopCount: 0,
                        totalDurationMs: 200,
                        frames: []
                    } as never,
                    displayTruncated: false,
                    outputLimited: false
                },
                { mimeTypes: ['image/gif'] }
            )
        );
        expect(animationEntry.label).toBe('Cell 7 · Animation');

        const meshEntry = describeOutputPickerEntry(
            pickerRecord(
                {
                    kind: 'mesh',
                    mime: 'application/vnd.nuke.mesh+json',
                    mesh: {
                        schemaVersion: 1,
                        positions: new Float32Array(9),
                        indices: new Uint32Array(3),
                        vertexCount: 3,
                        triangleCount: 1,
                        bounds: { min: [0, 0, 0], max: [1, 1, 1] },
                        fields: [],
                        name: 'First wall'
                    },
                    displayTruncated: false,
                    outputLimited: false
                },
                { mimeTypes: ['application/vnd.nuke.mesh+json'] }
            )
        );
        expect(meshEntry.label).toBe('First wall · Mesh');

        const widgetEntry = describeOutputPickerEntry(
            pickerRecord(
                {
                    kind: 'widget',
                    mime: WIDGET_VIEW_MIME,
                    widget: {
                        modelId: 'raw-model-id',
                        module: '@jupyter-widgets/controls',
                        modelName: 'IntSliderModel',
                        description: 'Level',
                        disabled: false,
                        kind: 'slider',
                        numericKind: 'integer',
                        value: 3,
                        valueOutOfRange: false
                    },
                    displayTruncated: false,
                    outputLimited: false
                },
                { mimeTypes: [WIDGET_VIEW_MIME] }
            )
        );
        expect(widgetEntry.label).toBe('Level · Widget');
        expect(widgetEntry.label).not.toContain('raw-model-id');

        const placeholderProjection: ResultOutputProjection = {
            kind: 'placeholder',
            mime: 'text/html',
            reason: 'unsafeMime',
            message: '[Output not rendered: text/html — unsafeMime]',
            displayTruncated: false,
            outputLimited: false
        };
        const placeholderEntry = describeOutputPickerEntry(pickerRecord(placeholderProjection, { mimeTypes: ['text/html'] }));
        expect(placeholderEntry.label).not.toContain('text/html');
        expect(placeholderEntry.preview).toBeUndefined();
        expect(placeholderEntry.detail).not.toContain('[Output not rendered');
        expect(placeholderEntry.detail.split('text/html').length - 1).toBe(1);
    });

    it('supports keyboard search by cell number, result kind and title without leaking handles or paths', () => {
        const chartEntry = describeOutputPickerEntry(
            pickerRecord(
                {
                    kind: 'chart',
                    mime: 'application/vnd.plotly.v1+json',
                    chart: { ...chart(), title: 'Transmission' },
                    displayTruncated: false,
                    outputLimited: false
                },
                { cellIndex: 6 }
            )
        );
        const searchable = `${chartEntry.label} ${chartEntry.description} ${chartEntry.detail}`.toLowerCase();
        expect(searchable).toContain('cell 7');
        expect(searchable).toContain('chart');
        expect(searchable).toContain('transmission');
        expect(searchable).not.toContain('raw-cell-id');
        expect(searchable).not.toContain('raw-output-id');
        expect(searchable).not.toContain('cell handle');
        expect(searchable).not.toContain('/home/');

        const pin: PinnedResult = {
            pinId: 'pin-1',
            label: 'Cell 7 · Run 2 · application/vnd.plotly.v1+json',
            pinnedAt: 1_700_000_000_000,
            source: {
                documentKey: 'doc-1',
                cellHandle: 17,
                cellId: 'raw-cell-id',
                outputId: 'raw-output-id',
                payloadRevision: 'payload-a'
            },
            sourceLabel: '/home/tahmid/private/study.ipynb',
            outputId: 'raw-output-id',
            mime: 'application/vnd.plotly.v1+json',
            data: { items: [] },
            detached: false
        };
        const pinEntry = describePinPickerEntry(pin, {
            kind: 'chart',
            mime: 'application/vnd.plotly.v1+json',
            chart: { ...chart(), title: 'Transmission' },
            displayTruncated: false,
            outputLimited: false
        });
        expect(pinEntry.label).toBe('Transmission · Pinned');
        expect(pinEntry.description).toBe('study.ipynb · Cell 7');
        expect(pinEntry.preview).toBe('Frozen at capture');
        expect(pinEntry.detail).toContain('application/vnd.plotly.v1+json');
        expect(pinEntry.detail.split('application/vnd.plotly.v1+json').length - 1).toBe(1);
        expect(pinEntry.label).not.toContain('/home/');
        expect(pinEntry.description).not.toContain('/home/');
        expect(pinEntry.detail).not.toContain('/home/');
        expect(pinEntry.detail).not.toContain('raw-cell-id');
        expect(pinEntry.detail).not.toContain('raw-output-id');

        const legacyPin: PinnedResult = {
            pinId: 'legacy',
            label: 'Cell 5 (plot) · Run 2 · application/vnd.plotly.v1+json',
            pinnedAt: 1,
            source: { documentKey: 'doc-old', cellHandle: 99, outputId: 'out-raw' },
            outputId: 'out-raw',
            mime: 'application/vnd.plotly.v1+json',
            data: { items: [] },
            detached: true
        };
        const legacyEntry = describePinPickerEntry(legacyPin);
        expect(legacyEntry.label).not.toContain('application/');
        expect(legacyEntry.description).not.toContain('out-raw');
        expect(legacyEntry.detail).not.toContain('out-raw');
        expect(legacyEntry.preview).toBe('Frozen at capture');
    });

    it('keeps announcements free of a second copy of sensitive output text', () => {
        const secret = 'SECRET_OUTPUT_TOKEN_7391';
        const record = pickerRecord({
            kind: 'text',
            mime: 'text/plain',
            text: secret,
            byteLength: secret.length,
            previewByteLength: secret.length,
            displayTruncated: false,
            outputLimited: false
        });
        const notice = describeOutputForNotice(record);
        expect(notice).not.toContain(secret);
        expect(describeOutputForNotice(record)).not.toMatch(/text\/plain/);
        const pin: PinnedResult = {
            pinId: 'pin-secret',
            label: 'Cell 1 · Run 2',
            pinnedAt: 1,
            source: { documentKey: 'doc-1', cellHandle: 17, outputId: 'raw-output-id' },
            outputId: 'raw-output-id',
            mime: 'text/plain',
            data: { items: [{ mime: 'text/plain', data: secret, encoding: 'utf8', byteLength: secret.length }] },
            detached: false
        };
        expect(describePinForNotice(pin)).not.toContain(secret);
        const entry = describePinPickerEntry(pin, record.projection);
        expect(`${entry.label} ${entry.description} ${entry.detail}`).not.toContain(secret);
    });
});
