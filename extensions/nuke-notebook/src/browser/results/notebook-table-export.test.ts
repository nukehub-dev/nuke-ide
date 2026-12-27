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
import { prepareTableView } from './notebook-results-widget-model';
import {
    availableTableExportScopes,
    prepareTableCallbackExport,
    resolveTableExportScope,
    selectTableExportData,
    serializeTableExportCsv
} from './notebook-table-export';

function sampleTable() {
    const parsed = parseDataResourceJson({
        schema: {
            fields: [
                { name: 'index', type: 'integer' },
                { name: 'label', type: 'string' },
                { name: 'value', type: 'number' }
            ],
            primaryKey: ['index']
        },
        data: [
            { index: 0, label: '=SUM(A1)', value: -1.5 },
            { index: 1, label: 'second, "quoted"', value: 2 },
            { index: 2, label: 'λ line\r\nbreak', value: 3 }
        ]
    });
    if (!parsed.ok) {
        throw new Error(parsed.reason);
    }
    return parsed.table;
}

describe('table export scopes', () => {
    it('offers only scopes whose data exists and selects each scope without mutating sources', () => {
        const table = sampleTable();
        const originalRows = JSON.parse(JSON.stringify(table.rows));
        const originalColumns = JSON.parse(JSON.stringify(table.columns));
        const view = prepareTableView(table, { search: 'λ' });
        expect(view.visibleRows).toBe(1);
        const selection = { anchor: { row: 0, column: 1 }, focus: { row: 0, column: 2 } };

        const options = availableTableExportScopes(table, view, selection);
        expect(options.map((option) => option.value)).toEqual(['selected', 'visible', 'all-supplied']);
        expect(options.find((option) => option.value === 'selected')).toMatchObject({ rowCount: 1, columnCount: 2 });
        expect(resolveTableExportScope(options, 'selected')).toBe('selected');
        expect(resolveTableExportScope(options, 'all-supplied')).toBe('all-supplied');
        expect(resolveTableExportScope([], 'visible')).toBeUndefined();

        const selected = selectTableExportData(table, view, selection, 'selected')!;
        expect(selected.columns.map((column) => column.name)).toEqual(['label', 'value']);
        expect(selected.rows).toHaveLength(1);
        expect(serializeTableExportCsv(selected, { spreadsheetSafe: false })).toContain('"λ line\r\nbreak",3');

        const visible = selectTableExportData(table, view, selection, 'visible')!;
        expect(visible.rows).toHaveLength(1);
        expect(visible.columns.map((column) => column.name)).toEqual(['index', 'label', 'value']);
        expect(serializeTableExportCsv(visible, { spreadsheetSafe: false })).toContain('2,"λ line\r\nbreak",3');

        const all = selectTableExportData(table, view, selection, 'all-supplied')!;
        expect(all.rows).toHaveLength(3);
        expect(all.rows.map((row) => row.index)).toEqual([0, 1, 2]);
        const allCsv = serializeTableExportCsv(all, { spreadsheetSafe: true });
        expect(allCsv).toContain("'=SUM(A1)");
        expect(allCsv).toContain(',-1.5\r\n');
        expect(allCsv).toContain('"second, ""quoted"""');

        expect(availableTableExportScopes(table, view, undefined).map((option) => option.value)).toEqual(['visible', 'all-supplied']);
        const empty = parseDataResourceJson({ schema: { fields: [{ name: 'a' }] }, data: [] });
        expect(empty.ok).toBe(true);
        if (empty.ok) {
            expect(availableTableExportScopes(empty.table, { columns: [], rows: [] }, undefined)).toEqual([]);
            expect(selectTableExportData(empty.table, { columns: [], rows: [] }, undefined, 'all-supplied')).toBeUndefined();
        }

        // Exporting and filtering never mutate the source table or view.
        expect(table.rows).toEqual(originalRows);
        expect(table.columns).toEqual(originalColumns);
    });

    it('preserves distinct columns with duplicate display labels in CSV and callback projections', () => {
        const parsed = parseDataResourceJson({
            schema: {
                fields: [
                    { name: 'a', title: 'value', type: 'number' },
                    { name: 'b', title: 'value', type: 'number' }
                ]
            },
            data: [
                { a: 1, b: 10 },
                { a: 2, b: 20 }
            ]
        });
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) {
            return;
        }
        const table = parsed.table;
        const data = selectTableExportData(table, { columns: table.columns, rows: table.rows }, undefined, 'all-supplied')!;
        const csv = serializeTableExportCsv(data, { spreadsheetSafe: false });
        expect(csv).toBe('value,value\r\n1,10\r\n2,20\r\n');
        expect(table.columns.map(tableColumnKey)).toHaveLength(2);

        const callbackData = prepareTableCallbackExport(data);
        expect(callbackData.columns.map((column) => column.name)).toEqual(['value', 'value (2)']);
        expect(callbackData.rows).toEqual([
            { value: 1, 'value (2)': 10 },
            { value: 2, 'value (2)': 20 }
        ]);
    });

    it('keeps unique callback labels exact and returns selected rows in callback-keyed form', () => {
        const table = sampleTable();
        const data = selectTableExportData(
            table,
            { columns: table.columns, rows: table.rows },
            { anchor: { row: 1, column: 0 }, focus: { row: 2, column: 2 } },
            'selected'
        )!;
        const callbackData = prepareTableCallbackExport(data);
        expect(callbackData.columns.map((column) => column.name)).toEqual(['index', 'label', 'value']);
        expect(callbackData.rows).toEqual([
            { index: 1, label: 'second, "quoted"', value: 2 },
            { index: 2, label: 'λ line\r\nbreak', value: 3 }
        ]);
    });
});
