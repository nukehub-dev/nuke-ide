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
import { parseDataResourceJson, tableColumnKey } from './notebook-chart-table';
import type { ParsedTable } from './notebook-chart-table';
import {
    buildTablePreviewPlot,
    describeTableSource,
    describeTableSummary,
    formatTableSnapshotTimestamp,
    getTablePlotColumns,
    isTableColumnNumericEligible
} from './notebook-table-preview';

function parsedTable() {
    const result = parseDataResourceJson({
        schema: {
            fields: [
                { name: 'index', type: 'integer' },
                { name: 'x', type: 'number' },
                { name: 'y', type: 'number' },
                { name: 'label', type: 'string' },
                { name: 'big', type: 'integer' }
            ],
            primaryKey: ['index'],
            pandas_version: '1.4.0'
        },
        data: [
            { index: 0, x: 1, y: 10, label: 'a', big: 9223372036854775807 },
            { index: 1, x: 2, y: null, label: 'b', big: 2 },
            { index: 2, x: 3, y: 30, label: 'c', big: 3 }
        ]
    });
    if (!result.ok) {
        throw new Error(result.reason);
    }
    return result.table;
}

describe('table source and summary helpers', () => {
    it('distinguishes live variable snapshots from saved outputs and formats snapshot times', () => {
        const dataTable = parsedTable();
        const saved = describeTableSource(dataTable);
        expect(saved.liveSnapshot).toBe(false);
        expect(saved.label).toBe('Notebook output (data resource)');
        expect(saved.badge).toBe('Notebook output');

        const table: ParsedTable = {
            kind: 'table',
            columns: [{ id: 'col-0', name: 'value', type: 'number', numeric: true }],
            rows: [{ 'col-0': 1 }],
            totalRows: 4,
            previewRows: 1,
            truncated: true,
            warnings: [],
            totalColumns: 1,
            source: {
                kind: 'live-variable-snapshot',
                label: 'Live kernel variable snapshot: frame (DataFrame)',
                snapshot: {
                    kind: 'live-variable',
                    live: true,
                    variableName: 'frame',
                    typeName: 'DataFrame',
                    capturedAt: Date.UTC(2026, 11, 23, 10, 30),
                    stale: true,
                    staleReason: 'The kernel restarted after this snapshot.',
                    snapshotSequence: 4,
                    targetDisplayName: 'nuke',
                    sourceLabel: 'Live kernel variable snapshot: frame (DataFrame)'
                }
            },
            snapshot: {
                kind: 'live-variable',
                live: true,
                variableName: 'frame',
                typeName: 'DataFrame',
                capturedAt: Date.UTC(2026, 11, 23, 10, 30),
                stale: true,
                staleReason: 'The kernel restarted after this snapshot.',
                snapshotSequence: 4,
                targetDisplayName: 'nuke',
                sourceLabel: 'Live kernel variable snapshot: frame (DataFrame)'
            }
        };
        const presentation = describeTableSource(table);
        expect(presentation).toMatchObject({
            kind: 'live-variable-snapshot',
            liveSnapshot: true,
            stale: true,
            staleReason: 'The kernel restarted after this snapshot.',
            capturedAt: Date.UTC(2026, 11, 23, 10, 30),
            capturedAtLabel: '2026-12-23 10:30 UTC'
        });
        expect(presentation.badge).toContain('Live kernel variable snapshot');
        expect(presentation.badge).toContain('not a saved output');
        expect(presentation.statusNote).toContain('kernel restarted');
        expect(formatTableSnapshotTimestamp(Number.NaN)).toBe('unknown time');
        expect(formatTableSnapshotTimestamp(Date.UTC(2026, 0, 2, 3, 4))).toBe('2026-01-02 03:04 UTC');
    });

    it('summarizes dimensions, preview counts and visible rows honestly', () => {
        const table = parsedTable();
        expect(describeTableSummary(table)).toBe('3 rows × 5 columns · 3 supplied rows');
        expect(describeTableSummary(table, { visibleRows: 1 })).toBe('3 rows × 5 columns · 3 supplied rows · 1 visible');
        const preview = parseDataResourceJson({
            schema: { fields: [{ name: 'x', type: 'number' }] },
            data: Array.from({ length: 201 }, (_value, index) => ({ x: index }))
        });
        expect(preview.ok).toBe(true);
        if (preview.ok) {
            expect(describeTableSummary(preview.table)).toBe('201 rows × 1 column · showing 200 supplied preview rows');
        }
    });
});

describe('preview plot eligibility', () => {
    it('only offers safe numeric columns and marks preview-based plots without inventing rows', () => {
        const table = parsedTable();
        const plotColumns = getTablePlotColumns(table);
        expect(plotColumns.map((column) => column.label)).toEqual(['index', 'x', 'y']);
        expect(plotColumns.find((column) => column.label === 'big')).toBeUndefined();
        const columns = table.columns;
        const xColumn = columns.find((column) => column.name === 'x')!;
        const yColumn = columns.find((column) => column.name === 'y')!;
        const bigColumn = columns.find((column) => column.name === 'big')!;
        const labelColumn = columns.find((column) => column.name === 'label')!;
        expect(isTableColumnNumericEligible(table, xColumn)).toBe(true);
        expect(isTableColumnNumericEligible(table, bigColumn)).toBe(false);
        expect(isTableColumnNumericEligible(table, labelColumn)).toBe(false);

        const result = buildTablePreviewPlot(table, {
            xColumn: tableColumnKey(xColumn),
            yColumn: tableColumnKey(yColumn)
        });
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        expect(result.plot).toMatchObject({
            xLabel: 'x',
            yLabel: 'y',
            xValues: [1, 3],
            yValues: [10, 30],
            rowIndices: [0, 2],
            pointCount: 2,
            previewBased: true,
            suppliedRows: 3,
            totalRows: 3,
            omittedRows: 1,
            truncated: false
        });
        expect(result.plot.scopeNote).toContain('Preview-based chart');
        expect(result.plot.warnings.join(' ')).toContain('Skipped 1 of 3 supplied rows');
        expect(result.plot.warnings.join(' ')).toContain('no rows were invented');

        expect(buildTablePreviewPlot(table, { xColumn: tableColumnKey(xColumn), yColumn: tableColumnKey(xColumn) })).toMatchObject({
            ok: false,
            reason: expect.stringContaining('two different columns')
        });
        expect(buildTablePreviewPlot(table, { xColumn: tableColumnKey(bigColumn), yColumn: tableColumnKey(yColumn) })).toMatchObject({
            ok: false,
            reason: expect.stringContaining('precision')
        });
        expect(buildTablePreviewPlot(table, { xColumn: tableColumnKey(labelColumn), yColumn: tableColumnKey(yColumn) })).toMatchObject({
            ok: false,
            reason: expect.stringContaining('not numeric')
        });
    });

    it('marks truncated preview plots and supports legacy numeric tables without capability flags', () => {
        const parsed = parseDataResourceJson({
            schema: {
                fields: [
                    { name: 'x', type: 'number' },
                    { name: 'y', type: 'number' }
                ]
            },
            data: Array.from({ length: 205 }, (_value, index) => ({
                x: index,
                y: index % 10 === 0 ? null : index * 2
            }))
        });
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) {
            return;
        }
        const result = buildTablePreviewPlot(parsed.table, { xColumn: 'x', yColumn: 'y' });
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        expect(result.plot.previewBased).toBe(true);
        expect(result.plot.truncated).toBe(true);
        expect(result.plot.suppliedRows).toBe(200);
        expect(result.plot.totalRows).toBe(205);
        expect(result.plot.pointCount).toBe(180);
        expect(result.plot.omittedRows).toBe(20);
        expect(result.plot.warnings.join(' ')).toContain('preview rows only');

        const legacy: ParsedTable = {
            kind: 'table',
            columns: [
                { name: 'x', type: 'number' },
                { name: 'y', type: 'number' }
            ],
            rows: [
                { x: 1, y: 2 },
                { x: 2, y: 4 }
            ],
            totalRows: 2,
            previewRows: 2,
            truncated: false,
            warnings: []
        };
        expect(getTablePlotColumns(legacy).map((column) => column.label)).toEqual(['x', 'y']);
        expect(buildTablePreviewPlot(legacy, { xColumn: 'x', yColumn: 'y' })).toMatchObject({
            ok: true,
            plot: { xValues: [1, 2], yValues: [2, 4], previewBased: true, pointCount: 2 }
        });
    });
});
