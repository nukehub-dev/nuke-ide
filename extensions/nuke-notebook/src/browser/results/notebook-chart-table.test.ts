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
import { CHART_TABLE_LIMITS, chartToTable, parseDataResourceJson, parsePlotlyJson, serializeTableCsv } from './notebook-chart-table';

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
});
