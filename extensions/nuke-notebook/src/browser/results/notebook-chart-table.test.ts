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
import {
    CHART_TABLE_LIMITS,
    UNSAFE_INTEGER_CELL_TEXT,
    chartToTable,
    findTableColumn,
    isUnavailableTableCellValue,
    parseDataResourceJson,
    parsePlotlyJson,
    readTableCell,
    serializeTableCsv,
    tableColumnKey
} from './notebook-chart-table';

function typedArrayBase64(values: number[], dtype: 'f8' | 'f4' | 'i4'): string {
    const buffer = new ArrayBuffer(values.length * (dtype === 'f8' ? 8 : 4));
    const view = new DataView(buffer);
    values.forEach((value, index) => {
        if (dtype === 'f8') {
            view.setFloat64(index * 8, value, true);
        } else if (dtype === 'f4') {
            view.setFloat32(index * 4, value, true);
        } else {
            view.setInt32(index * 4, value, true);
        }
    });
    const bytes = new Uint8Array(buffer);
    let binary = '';
    bytes.forEach((byte) => {
        binary += String.fromCharCode(byte);
    });
    return btoa(binary);
}

describe('Plotly projection', () => {
    it('accepts regular line/bar traces and typed-array payloads', () => {
        const result = parsePlotlyJson({
            data: [
                { type: 'scatter', mode: 'lines+markers', name: 'Run 4', x: [1, 2, 3], y: [1, 4, 9] },
                { type: 'bar', name: 'Counts', x: [1, 2], y: { dtype: 'f8', bdata: typedArrayBase64([5, 6], 'f8') } },
                { type: 'scatter', x: { dtype: 'i4', bdata: typedArrayBase64([1, 2], 'i4') }, y: [3, 4] }
            ],
            layout: {
                title: { text: 'Quadratic probe' },
                xaxis: { title: { text: 'Energy [MeV]' }, type: 'log' },
                yaxis: { title: 'Value' }
            }
        });
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        expect(result.chart.title).toBe('Quadratic probe');
        expect(result.chart.traces.map((trace) => trace.name)).toEqual(['Run 4', 'Counts', 'Trace 3']);
        expect(result.chart.traces[1].y).toEqual([5, 6]);
        expect(result.chart.logX).toBe(true);
        expect(result.chart.xTitle).toBe('Energy [MeV]');
        expect(result.chart.yTitle).toBe('Value');
    });

    it('supports small heatmaps and rejects oversized/unsupported structures', () => {
        const heatmap = parsePlotlyJson({
            data: [
                {
                    type: 'heatmap',
                    z: [
                        [1, 2],
                        [3, null]
                    ]
                }
            ]
        });
        expect(heatmap.ok && heatmap.chart.heatmap?.z).toEqual([
            [1, 2],
            [3, null]
        ]);
        expect(parsePlotlyJson({ data: [{ type: 'sankey' }] })).toMatchObject({ ok: false });
        expect(parsePlotlyJson({ data: [{ type: 'scatter', x: [1], y: [2], transforms: [{ type: 'filter' }] }] })).toMatchObject({
            ok: false
        });
        expect(parsePlotlyJson({ data: [], layout: { updatemenus: [] } })).toMatchObject({ ok: false });
        expect(parsePlotlyJson({ data: [{ type: 'scatter', x: [1], y: [2] }], frames: [] })).toMatchObject({ ok: false });
        expect(parsePlotlyJson({ data: [{ type: 'scatter', x: { dtype: 'f8', bdata: 'not base64!' }, y: [1] }] })).toMatchObject({
            ok: false
        });
    });

    it('shortens over-limit traces explicitly and maps simple series to a table', () => {
        const x = Array.from({ length: CHART_TABLE_LIMITS.maxSamples + 2 }, (_, index) => index);
        const y = x.map((value) => value * 2);
        const result = parsePlotlyJson({ data: [{ type: 'scatter', x, y }] });
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        expect(result.chart.shortened).toBe(true);
        expect(result.chart.traces[0].x).toHaveLength(CHART_TABLE_LIMITS.maxSamples);
        const table = chartToTable(result.chart)!;
        expect(table.columns.map((column) => column.name)).toEqual(['trace', 'x', 'y', 'sample']);
        expect(table.previewRows).toBe(CHART_TABLE_LIMITS.maxTablePreviewRows);
        expect(table.truncated).toBe(true);
        expect(table.rows[1]).toMatchObject({ x: 1, y: 2, sample: 1 });
    });
});

describe('data resource table projection', () => {
    it('previews 200 rows, preserves order/nulls and reports truncation', () => {
        const data = Array.from({ length: CHART_TABLE_LIMITS.maxTablePreviewRows + 5 }, (_, index) => ({
            run: `Run ${index}`,
            flux: index % 7 === 0 ? null : index / 2
        }));
        const result = parseDataResourceJson({
            schema: {
                fields: [
                    { name: 'run', type: 'string' },
                    { name: 'flux', type: 'number' }
                ]
            },
            data
        });
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        expect(result.table.totalRows).toBe(205);
        expect(result.table.previewRows).toBe(200);
        expect(result.table.truncated).toBe(true);
        expect(result.table.rows[0]).toEqual({ run: 'Run 0', flux: null });
        expect(result.table.warnings.join(' ')).toContain('first 200 of 205');
        expect(parseDataResourceJson({ schema: { fields: [{ name: 'a' }] }, data: [{ a: 1 }], extra: true })).toMatchObject({
            ok: false
        });
    });

    it('serializes safe CSV without changing raw numeric mode', () => {
        const rows = [
            { name: '=SUM(A1)', value: -1.5 },
            { name: 'a,b', value: null }
        ];
        const columns = [{ key: 'name' }, { key: 'value' }];
        const safe = serializeTableCsv(rows, columns, { spreadsheetSafe: true });
        expect(safe).toContain("'=SUM(A1)");
        expect(safe).toContain('"a,b"');
        expect(safe).toContain('-1.5');
        const raw = serializeTableCsv(rows, columns, { spreadsheetSafe: false });
        expect(raw).toContain('=SUM(A1)');
    });

    it('parses a Pandas-observed data resource with schema metadata and mixed scalar values', () => {
        const longText = 'x'.repeat(20_000);
        const result = parseDataResourceJson({
            schema: {
                fields: [
                    { name: 'sample', type: 'string', extDtype: 'str' },
                    { name: 'energy', type: 'number' },
                    { name: 'count', type: 'integer' },
                    { name: 'active', type: 'boolean', extDtype: 'boolean' },
                    { name: 'captured', type: 'datetime', tz: 'UTC' },
                    { name: 'region', type: 'void' },
                    { name: 'category', type: 'any', constraints: { enum: ['alpha', 'beta'] }, ordered: true },
                    { name: 'note', type: 'string', extDtype: 'str' }
                ],
                primaryKey: ['sample'],
                pandas_version: '1.4.0'
            },
            data: [
                {
                    sample: 'run-1',
                    energy: 1e-13,
                    count: 2,
                    active: true,
                    captured: '2024-01-01T00:00:00.000Z',
                    region: 'Europe/London',
                    category: 'alpha',
                    note: longText
                },
                {
                    sample: 'run-2',
                    energy: -2.5e-7,
                    count: -1,
                    active: false,
                    captured: '2024-01-02T12:30:00.000Z',
                    region: null,
                    category: 'beta',
                    note: null
                }
            ]
        });
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        const { table } = result;
        expect(table.columns.map((column) => column.name)).toEqual([
            'sample',
            'energy',
            'count',
            'active',
            'captured',
            'region',
            'category',
            'note'
        ]);
        expect(table.columns.every((column) => !!column.id)).toBe(true);
        expect(new Set(table.columns.map(tableColumnKey)).size).toBe(table.columns.length);
        expect(table.columns.every((column) => column.id !== column.name)).toBe(true);
        expect(table.columns[0]).toMatchObject({ name: 'sample', type: 'string', extDtype: 'str', isIndex: true });
        expect(table.columns[2]).toMatchObject({ name: 'count', type: 'integer', numeric: true });
        expect(table.columns[3]).toMatchObject({ name: 'active', type: 'boolean', extDtype: 'boolean', numeric: false });
        expect(table.columns[4]).toMatchObject({ name: 'captured', type: 'datetime', tz: 'UTC' });
        expect(table.columns[6]).toMatchObject({
            name: 'category',
            type: 'any',
            constraints: { enum: ['alpha', 'beta'] },
            ordered: true
        });
        expect(table.primaryKey).toEqual(['sample']);
        expect(table.primaryKeyColumnIds).toEqual([tableColumnKey(table.columns[0])]);
        expect(table.pandasVersion).toBe('1.4.0');
        expect(table.source).toMatchObject({ kind: 'data-resource', producer: 'pandas', schemaVersion: '1.4.0' });
        expect(table.rows[0]).toMatchObject({
            sample: 'run-1',
            energy: 1e-13,
            count: 2,
            active: true,
            captured: '2024-01-01T00:00:00.000Z',
            region: 'Europe/London',
            category: 'alpha',
            note: longText
        });
        expect(table.rows[0].note).toHaveLength(20_000);
        expect(table.rows[1]).toMatchObject({
            sample: 'run-2',
            energy: -2.5e-7,
            count: -1,
            active: false,
            captured: '2024-01-02T12:30:00.000Z',
            region: null,
            category: 'beta',
            note: null
        });
        expect(readTableCell(table.rows[0], table.columns[1])).toBe(1e-13);
        expect(readTableCell(table.rows[0], findTableColumn(table.columns, tableColumnKey(table.columns[4]))!)).toBe(
            '2024-01-01T00:00:00.000Z'
        );
    });

    it('supports Pandas numeric, float and boolean column labels in schema names and row keys', () => {
        const result = parseDataResourceJson({
            schema: {
                fields: [
                    { name: 3, type: 'integer' },
                    { name: 1, type: 'integer' },
                    { name: 1.5, type: 'integer' },
                    { name: true, type: 'integer' },
                    { name: false, type: 'integer' }
                ],
                primaryKey: [3],
                pandas_version: '1.4.0'
            },
            data: [
                {
                    '3': 30,
                    '1.0': 10,
                    '1.5': 15,
                    True: 100,
                    False: 0
                }
            ]
        });
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        expect(result.table.columns.map((column) => column.name)).toEqual(['3', '1', '1.5', 'True', 'False']);
        expect(result.table.columns[0].isIndex).toBe(true);
        expect(result.table.primaryKey).toEqual(['3']);
        expect(result.table.rows[0]).toMatchObject({
            '3': 30,
            '1': 10,
            '1.5': 15,
            True: 100,
            False: 0
        });
    });

    it('preserves MultiIndex primary-key field identities and repeated index values', () => {
        const result = parseDataResourceJson({
            schema: {
                fields: [
                    { name: 'lvl1', type: 'string', extDtype: 'str' },
                    { name: 'lvl2', type: 'integer' },
                    { name: 'value', type: 'number' }
                ],
                primaryKey: ['lvl1', 'lvl2'],
                pandas_version: '1.4.0'
            },
            data: [
                { lvl1: 'a', lvl2: 1, value: 1.5 },
                { lvl1: 'a', lvl2: 1, value: null },
                { lvl1: 'b', lvl2: 2, value: -3.0 }
            ]
        });
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        expect(result.table.primaryKey).toEqual(['lvl1', 'lvl2']);
        expect(result.table.columns.slice(0, 2).every((column) => column.isIndex === true)).toBe(true);
        expect(result.table.primaryKeyColumnIds).toEqual(result.table.columns.slice(0, 2).map(tableColumnKey));
        expect(result.table.columns[2].isIndex).toBeUndefined();
        expect(result.table.rows.map((row) => [row.lvl1, row.lvl2, row.value])).toEqual([
            ['a', 1, 1.5],
            ['a', 1, null],
            ['b', 2, -3]
        ]);
        expect(result.table.previewRows).toBe(3);
        expect(result.table.truncated).toBe(false);
    });

    it('keeps duplicate display labels as distinct columns with stable ids', () => {
        const titled = parseDataResourceJson({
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
        expect(titled.ok).toBe(true);
        if (!titled.ok) {
            return;
        }
        expect(titled.table.columns).toHaveLength(2);
        expect(titled.table.columns.map((column) => column.name)).toEqual(['value', 'value']);
        expect(titled.table.columns.every((column) => column.duplicateLabel === true)).toBe(true);
        const [first, second] = titled.table.columns;
        expect(tableColumnKey(first)).not.toBe(tableColumnKey(second));
        expect(readTableCell(titled.table.rows[0], first)).toBe(1);
        expect(readTableCell(titled.table.rows[0], second)).toBe(10);
        expect(readTableCell(titled.table.rows[1], first)).toBe(2);
        expect(readTableCell(titled.table.rows[1], second)).toBe(20);
        expect(titled.table.warnings.join(' ')).toContain('Duplicate display label');

        const repeatedFields = parseDataResourceJson({
            schema: {
                fields: [
                    { name: 'index', type: 'integer' },
                    { name: 'v', type: 'integer' },
                    { name: 'v', type: 'integer' }
                ],
                primaryKey: ['index'],
                pandas_version: '1.4.0'
            },
            data: [
                { index: 0, v: 3 },
                { index: 1, v: 4 }
            ]
        });
        expect(repeatedFields.ok).toBe(true);
        if (!repeatedFields.ok) {
            return;
        }
        expect(repeatedFields.table.columns).toHaveLength(3);
        expect(repeatedFields.table.columns.map((column) => column.name)).toEqual(['index', 'v', 'v']);
        expect(new Set(repeatedFields.table.columns.map(tableColumnKey)).size).toBe(3);
        const repeated = repeatedFields.table.columns.filter((column) => column.name === 'v');
        expect(repeated.every((column) => column.duplicateLabel === true)).toBe(true);
        expect(readTableCell(repeatedFields.table.rows[0], repeated[0])).toBe(3);
        expect(readTableCell(repeatedFields.table.rows[0], repeated[1])).toBe(3);
        expect(repeatedFields.table.warnings.join(' ')).toContain('repeated field name');
    });

    it('bounds preview rows for 0, 1, 200, 201 and 100000 supplied rows', () => {
        const schema = {
            fields: [
                { name: 'index', type: 'integer' },
                { name: 'x', type: 'integer' },
                { name: 'y', type: 'number' }
            ],
            primaryKey: ['index']
        };
        const makeData = (count: number): Array<Record<string, unknown>> =>
            Array.from({ length: count }, (_value, index) => ({ index, x: index, y: index / 2 }));
        const zero = parseDataResourceJson({ schema, data: [] });
        expect(zero.ok && zero.table).toMatchObject({ totalRows: 0, previewRows: 0, truncated: false });
        const one = parseDataResourceJson({ schema, data: makeData(1) });
        expect(one.ok && one.table).toMatchObject({ totalRows: 1, previewRows: 1, truncated: false });
        const twoHundred = parseDataResourceJson({ schema, data: makeData(200) });
        expect(twoHundred.ok && twoHundred.table).toMatchObject({ totalRows: 200, previewRows: 200, truncated: false });
        const twoHundredOne = parseDataResourceJson({ schema, data: makeData(201) });
        expect(twoHundredOne.ok).toBe(true);
        if (twoHundredOne.ok) {
            expect(twoHundredOne.table).toMatchObject({ totalRows: 201, previewRows: 200, truncated: true });
            expect(twoHundredOne.table.warnings.join(' ')).toContain('first 200 of 201');
            expect(twoHundredOne.table.rows).toHaveLength(200);
        }
        const sharedRow = { index: 0, x: 0, y: 0 };
        const hundredThousand = parseDataResourceJson({
            schema,
            data: new Array(100_000).fill(sharedRow)
        });
        expect(hundredThousand.ok).toBe(true);
        if (hundredThousand.ok) {
            expect(hundredThousand.table.totalRows).toBe(100_000);
            expect(hundredThousand.table.previewRows).toBe(200);
            expect(hundredThousand.table.truncated).toBe(true);
            expect(hundredThousand.table.rows).toHaveLength(200);
            expect(hundredThousand.table.warnings.join(' ')).toContain('first 200 of 100000');
        }
    });

    it('marks unsafe integers explicitly, preserves safe strings/floats and disables numeric metadata', () => {
        const result = parseDataResourceJson({
            schema: {
                fields: [
                    { name: 'big', type: 'integer' },
                    { name: 'bigText', type: 'integer' },
                    { name: 'tiny', type: 'number' },
                    { name: 'negative', type: 'number' },
                    { name: 'exponent', type: 'number' },
                    { name: 'missing', type: 'number' },
                    { name: 'precise', type: 'number' }
                ],
                primaryKey: ['big']
            },
            data: [
                {
                    big: 9223372036854775807,
                    bigText: '9223372036854775807',
                    tiny: 1e-13,
                    negative: -2.5e-7,
                    exponent: 1e-9,
                    missing: null,
                    precise: 0.30000000000000004
                }
            ]
        });
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        const { table } = result;
        expect(table.rows[0].big).toBe(UNSAFE_INTEGER_CELL_TEXT);
        expect(isUnavailableTableCellValue(table.rows[0].big)).toBe(true);
        expect(table.columns[0]).toMatchObject({
            name: 'big',
            precisionLimited: true,
            numeric: false,
            numericUnavailableReason: expect.stringContaining('safe integer')
        });
        expect(table.columns[1]).toMatchObject({ name: 'bigText', numeric: false });
        expect(table.columns[1].precisionLimited).toBeUndefined();
        expect(table.rows[0].bigText).toBe('9223372036854775807');
        expect(table.rows[0].tiny).toBe(1e-13);
        expect(table.rows[0].negative).toBe(-2.5e-7);
        expect(table.rows[0].exponent).toBe(1e-9);
        expect(table.rows[0].missing).toBeNull();
        expect(table.rows[0].precise).toBe(0.30000000000000004);
        expect(table.columns[2].numeric).toBe(true);
        expect(table.warnings.join(' ')).toContain('safe integer range');
        expect(table.warnings.join(' ')).toContain('numeric sorting/charts are disabled');
    });

    it('represents nested object/array cells as bounded JSON text with a warning', () => {
        const result = parseDataResourceJson({
            schema: {
                fields: [
                    { name: 'index', type: 'integer' },
                    { name: 'meta', type: 'any' }
                ],
                primaryKey: ['index']
            },
            data: [
                { index: 0, meta: { a: 1, b: [true, 'x'] } },
                { index: 1, meta: [1, 2] }
            ]
        });
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        expect(result.table.rows[0].meta).toBe('{"a":1,"b":[true,"x"]}');
        expect(result.table.rows[1].meta).toBe('[1,2]');
        expect(result.table.columns[1].nested).toBe(true);
        expect(result.table.columns[1].numeric).toBe(false);
        expect(result.table.warnings.join(' ')).toContain('bounded JSON text');
    });

    it('rejects invalid schemas, malformed rows, dangerous keys and out-of-bounds nested cells', () => {
        const field = { name: 'a' };
        const schema = { fields: [field] };
        expect(parseDataResourceJson(null)).toMatchObject({ ok: false });
        expect(parseDataResourceJson({ schema, data: {} })).toMatchObject({ ok: false });
        expect(parseDataResourceJson({ schema: { fields: [field], extra: true }, data: [] })).toMatchObject({ ok: false });
        expect(parseDataResourceJson({ schema: { fields: [{ name: '' }] }, data: [] })).toMatchObject({ ok: false });
        expect(parseDataResourceJson({ schema: { fields: [{ name: 'a', extra: true }] }, data: [] })).toMatchObject({
            ok: false
        });
        expect(parseDataResourceJson({ schema: { fields: [{ name: '__proto__' }] }, data: [] })).toMatchObject({
            ok: false
        });
        expect(parseDataResourceJson({ schema: { fields: [{ name: 'a', title: 'constructor' }] }, data: [] })).toMatchObject({
            ok: false
        });
        expect(parseDataResourceJson({ schema: { fields: [{ name: 'a', ordered: 'yes' }] }, data: [] })).toMatchObject({
            ok: false
        });
        expect(
            parseDataResourceJson({ schema: { fields: [{ name: 'a', constraints: { enum: [{ nested: true }] } }] }, data: [] })
        ).toMatchObject({ ok: false });
        expect(parseDataResourceJson({ schema: { ...schema, primaryKey: ['missing'] }, data: [] })).toMatchObject({
            ok: false
        });
        expect(parseDataResourceJson({ schema: { ...schema, primaryKey: ['a', 'a'] }, data: [] })).toMatchObject({
            ok: false
        });
        expect(parseDataResourceJson({ schema: { ...schema, pandas_version: 'not a version!' }, data: [] })).toMatchObject({
            ok: false
        });
        expect(
            parseDataResourceJson({
                schema: {
                    fields: Array.from({ length: CHART_TABLE_LIMITS.maxTableColumns + 1 }, (_value, index) => ({ name: `c${index}` }))
                },
                data: []
            })
        ).toMatchObject({ ok: false });

        expect(parseDataResourceJson({ schema, data: [[1]] })).toMatchObject({ ok: false });
        expect(parseDataResourceJson({ schema, data: [null] })).toMatchObject({ ok: false });
        expect(parseDataResourceJson({ schema, data: [{ a: 1, extra: 2 }] })).toMatchObject({ ok: false });
        const dangerousRow = JSON.parse('{"a":1,"__proto__":{"polluted":true}}');
        expect(parseDataResourceJson({ schema, data: [dangerousRow] })).toMatchObject({ ok: false });
        expect(parseDataResourceJson({ schema, data: [{ a: 1, constructor: 2 }] })).toMatchObject({ ok: false });
        const dangerousNested = JSON.parse('{"a":{"__proto__":{"polluted":true}}}');
        expect(parseDataResourceJson({ schema, data: [dangerousNested] })).toMatchObject({ ok: false });
        let deep: unknown = 1;
        for (let depth = 0; depth < 10; depth += 1) {
            deep = [deep];
        }
        expect(parseDataResourceJson({ schema, data: [{ a: deep }] })).toMatchObject({ ok: false });
        expect(parseDataResourceJson({ schema, data: [{ a: Number.NaN }] })).toMatchObject({
            ok: true
        });
        const nestedNaN = parseDataResourceJson({ schema, data: [{ a: { value: Number.NaN } }] });
        expect(nestedNaN).toMatchObject({ ok: false });
    });

    it('escapes delimiters, quotes, CRLF, Unicode and formula-like text while preserving negative numbers', () => {
        const rows = [
            {
                formula: '=SUM(A1)',
                plus: '+1+1',
                minusText: '-cmd',
                at: '@value',
                column: 'a,"b"\r\nline',
                unicode: 'λ 🚀 café',
                negative: -1.5,
                negativeText: '-1e-13'
            }
        ];
        const columns = [
            { key: 'formula' },
            { key: 'plus' },
            { key: 'minusText' },
            { key: 'at' },
            { key: 'column' },
            { key: 'unicode' },
            { key: 'negative' },
            { key: 'negativeText' }
        ];
        const safe = serializeTableCsv(rows, columns, { spreadsheetSafe: true });
        expect(safe).toContain("'=SUM(A1)");
        expect(safe).toContain("'+1+1");
        expect(safe).toContain("'-cmd");
        expect(safe).toContain("'@value");
        expect(safe).toContain('"a,""b""\r\nline"');
        expect(safe).toContain('λ 🚀 café');
        expect(safe).toContain(',-1.5,');
        expect(safe).toContain(',-1e-13');
        const raw = serializeTableCsv(rows, columns, { spreadsheetSafe: false });
        expect(raw).toContain('=SUM(A1)');
        expect(raw).not.toContain("'=SUM");
        expect(raw).toContain('"a,""b""\r\nline"');
    });
});
