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
import type { InspectedVariableDetail } from '../../common/nuke-notebook-protocol';
import { UNSAFE_INTEGER_CELL_TEXT, readTableCell, tableColumnKey } from './notebook-chart-table';
import { canInspectVariableAsTable, inspectedVariableDetailToTable, projectInspectedVariableToTable } from './notebook-dataframe-inspector';

const snapshotContext = {
    inspectedAt: Date.UTC(2026, 11, 23, 10, 30),
    stale: false,
    snapshotSequence: 7,
    targetDisplayName: 'nuke'
};

describe('live variable detail table projection', () => {
    it('projects a validated table detail with live snapshot metadata and distinct duplicate columns', () => {
        const detail: InspectedVariableDetail = {
            name: 'frame',
            typeName: 'DataFrame',
            kind: 'table',
            columns: ['value', 'value'],
            rows: [
                [1, 'north'],
                [2, null]
            ],
            totalRows: 5,
            totalColumns: 2,
            truncated: true
        };
        const before = JSON.parse(JSON.stringify(detail));
        const result = inspectedVariableDetailToTable(detail, {
            ...snapshotContext,
            stale: true,
            staleReason: 'The kernel restarted after this snapshot.'
        });
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        const { table } = result;
        expect(table.columns).toHaveLength(2);
        expect(table.columns.map((column) => column.name)).toEqual(['value', 'value']);
        expect(table.columns.every((column) => column.duplicateLabel === true)).toBe(true);
        expect(tableColumnKey(table.columns[0])).not.toBe(tableColumnKey(table.columns[1]));
        expect(table.rows).toHaveLength(2);
        expect(readTableCell(table.rows[0], table.columns[0])).toBe(1);
        expect(readTableCell(table.rows[0], table.columns[1])).toBe('north');
        expect(readTableCell(table.rows[1], table.columns[0])).toBe(2);
        expect(readTableCell(table.rows[1], table.columns[1])).toBeNull();
        expect(table.totalRows).toBe(5);
        expect(table.previewRows).toBe(2);
        expect(table.totalColumns).toBe(2);
        expect(table.truncated).toBe(true);
        expect(table.warnings.join(' ')).toContain('Duplicate column labels');
        expect(table.warnings.join(' ')).toContain('supplies 2 of 5 rows');
        expect(table.snapshot).toMatchObject({
            kind: 'live-variable',
            live: true,
            variableName: 'frame',
            typeName: 'DataFrame',
            capturedAt: Date.UTC(2026, 11, 23, 10, 30),
            stale: true,
            staleReason: 'The kernel restarted after this snapshot.',
            snapshotSequence: 7,
            targetDisplayName: 'nuke'
        });
        expect(table.source).toMatchObject({
            kind: 'live-variable-snapshot',
            label: 'Live kernel variable snapshot: frame (DataFrame)',
            snapshot: { live: true, stale: true }
        });
        expect(table.columns[0].numeric).toBe(true);
        expect(table.columns[1].numeric).toBe(false);
        expect(detail).toEqual(before);
        expect(projectInspectedVariableToTable(detail, snapshotContext)).toMatchObject({ ok: true });
    });

    it('reports omitted preview columns without inventing values and defaults stale reasons honestly', () => {
        const detail: InspectedVariableDetail = {
            name: 'wide',
            kind: 'table',
            columns: ['x', 'y'],
            rows: [[1, 2]],
            totalRows: 1,
            totalColumns: 3,
            truncated: true
        };
        const result = inspectedVariableDetailToTable(detail, { inspectedAt: 1_700_000_000_000, stale: true });
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        expect(result.table.columns.map((column) => column.name)).toEqual(['x', 'y']);
        expect(result.table.totalColumns).toBe(3);
        expect(result.table.warnings.join(' ')).toContain('supplies 2 of 3 columns');
        expect(result.table.snapshot?.staleReason).toContain('changed after this variable snapshot');
        expect(result.table.rows).toEqual([{ x: 1, y: 2 }]);
    });

    it('projects 1-D array values and 2-D array grids into bounded tables', () => {
        const values = inspectedVariableDetailToTable(
            {
                name: 'series',
                typeName: 'Series',
                kind: 'array',
                shape: [300],
                dtype: 'float64',
                values: [1.5, null],
                truncated: true
            },
            snapshotContext
        );
        expect(values.ok).toBe(true);
        if (!values.ok) {
            return;
        }
        expect(values.table.columns.map((column) => column.name)).toEqual(['index', 'value']);
        expect(values.table.columns[0]).toMatchObject({ name: 'index', isIndex: true, numeric: true });
        expect(values.table.columns[1]).toMatchObject({ name: 'value', type: 'number', extDtype: 'float64', numeric: true });
        expect(values.table.primaryKey).toEqual(['index']);
        expect(values.table.rows).toEqual([
            { index: 0, value: 1.5 },
            { index: 1, value: null }
        ]);
        expect(values.table).toMatchObject({
            totalRows: 300,
            previewRows: 2,
            totalColumns: 2,
            truncated: true
        });
        expect(values.table.warnings.join(' ')).toContain('supplies 2 of 300 values');
        expect(values.table.source?.label).toBe('Live kernel variable snapshot: series (Series)');

        const grid = inspectedVariableDetailToTable(
            {
                name: 'matrix',
                typeName: 'ndarray',
                kind: 'array',
                shape: [3, 2],
                dtype: 'float64',
                grid: [
                    [1, null],
                    [3, 4]
                ],
                truncated: true
            },
            snapshotContext
        );
        expect(grid.ok).toBe(true);
        if (!grid.ok) {
            return;
        }
        expect(grid.table.columns.map((column) => column.name)).toEqual(['0', '1']);
        expect(grid.table.rows).toEqual([
            { '0': 1, '1': null },
            { '0': 3, '1': 4 }
        ]);
        expect(grid.table).toMatchObject({ totalRows: 3, previewRows: 2, totalColumns: 2, truncated: true });
        expect(grid.table.warnings.join(' ')).toContain('supplies 2 of 3 rows');
    });

    it('projects unsafe live numeric cells with explicit precision warnings', () => {
        const result = inspectedVariableDetailToTable(
            {
                name: 'ints',
                kind: 'table',
                columns: ['big'],
                rows: [[9223372036854775807]],
                totalRows: 1,
                totalColumns: 1,
                truncated: false
            },
            snapshotContext
        );
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        expect(result.table.rows[0].big).toBe(UNSAFE_INTEGER_CELL_TEXT);
        expect(result.table.columns[0]).toMatchObject({ precisionLimited: true, numeric: false });
        expect(result.table.warnings.join(' ')).toContain('safe integer range');
    });
});

describe('live variable detail validation', () => {
    it('only accepts validated table/array structure and never parses output text', () => {
        expect(canInspectVariableAsTable(undefined)).toBe(false);
        expect(canInspectVariableAsTable({ name: 'x', kind: 'value', text: 'DataFrame({"a":[1]})' })).toBe(false);
        expect(canInspectVariableAsTable({ name: 'x', kind: 'summary', text: '3 rows × 2 columns' })).toBe(false);
        expect(canInspectVariableAsTable({ name: 'x', kind: 'table', columns: ['a'], rows: [[1]], totalRows: 1, totalColumns: 1 })).toBe(
            true
        );
        expect(canInspectVariableAsTable({ name: 'x', kind: 'array', shape: [2], values: [1, 2] })).toBe(true);

        const textOnly = inspectedVariableDetailToTable({ name: 'frame', kind: 'value', text: 'DataFrame({"a":[1]})' }, snapshotContext);
        expect(textOnly).toMatchObject({ ok: false, reason: expect.stringContaining('validated table or array') });
        expect(inspectedVariableDetailToTable({ name: 'arr', kind: 'array', shape: [2] }, snapshotContext)).toMatchObject({
            ok: false
        });
        expect(
            inspectedVariableDetailToTable({ name: 'arr', kind: 'array', shape: [2, 2, 2], grid: [[1]] }, snapshotContext)
        ).toMatchObject({ ok: false });
        expect(
            inspectedVariableDetailToTable(
                {
                    name: 'arr',
                    kind: 'array',
                    shape: [2, 2],
                    grid: [[1, 2], [3]]
                },
                snapshotContext
            )
        ).toMatchObject({ ok: false });

        const wrongRowLength = inspectedVariableDetailToTable(
            { name: 'frame', kind: 'table', columns: ['a', 'b'], rows: [[1]], totalRows: 1, totalColumns: 2 },
            snapshotContext
        );
        expect(wrongRowLength).toMatchObject({ ok: false, reason: expect.stringContaining('column count') });
        const missingShape = inspectedVariableDetailToTable(
            { name: 'frame', kind: 'table', rows: [[1]], totalRows: 1, totalColumns: 1 },
            snapshotContext
        );
        expect(missingShape).toMatchObject({ ok: false });
        const inconsistentDimensions = inspectedVariableDetailToTable(
            { name: 'frame', kind: 'table', columns: ['a'], rows: [[1], [2]], totalRows: 1, totalColumns: 1 },
            snapshotContext
        );
        expect(inconsistentDimensions).toMatchObject({ ok: false });
        const invalidTimestamp = inspectedVariableDetailToTable(
            { name: 'frame', kind: 'table', columns: ['a'], rows: [[1]], totalRows: 1, totalColumns: 1 },
            { inspectedAt: Number.NaN }
        );
        expect(invalidTimestamp).toMatchObject({ ok: false, reason: expect.stringContaining('timestamp') });
        const dangerousColumn = inspectedVariableDetailToTable(
            { name: 'frame', kind: 'table', columns: ['__proto__'], rows: [[1]], totalRows: 1, totalColumns: 1 },
            snapshotContext
        );
        expect(dangerousColumn).toMatchObject({ ok: false });
    });
});
