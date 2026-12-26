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

/**
 * Bounded, schema-checked projections for Plotly JSON and structured tables.
 *
 * This is a pure parser/model used before a chart or table reaches any
 * renderer. It rejects unsupported trace/module types, callbacks, external
 * data, arbitrary HTML and unknown schema extensions instead of evaluating
 * them. Presentation limits are explicit (`shortened`, `truncated`,
 * `previewRows`) and never imply the saved data changed.
 */

export const CHART_TABLE_LIMITS = {
    maxTraces: 16,
    maxSamples: 50_000,
    maxHeatmapCells: 100_000,
    maxTableColumns: 64,
    maxTablePreviewRows: 200,
    maxStringLength: 8_192
} as const;

export interface ChartSeries {
    name: string;
    type: 'scatter' | 'bar';
    mode?: string;
    x: Array<number | string | null>;
    y: Array<number | null>;
    /** True when x is numeric for unambiguous chart <-> table mapping. */
    numericX: boolean;
}

export interface ParsedChart {
    kind: 'chart';
    traces: ChartSeries[];
    heatmap?: { x: Array<number | string>; y: Array<number | string>; z: Array<Array<number | null>> };
    title?: string;
    xTitle?: string;
    yTitle?: string;
    logX?: boolean;
    logY?: boolean;
    shortened: boolean;
    warnings: string[];
}

export type ChartParseResult = { ok: true; chart: ParsedChart } | { ok: false; reason: string };

export interface TableColumn {
    name: string;
    type?: string;
}

export interface ParsedTable {
    kind: 'table';
    columns: TableColumn[];
    rows: Array<Record<string, unknown>>;
    totalRows: number;
    previewRows: number;
    truncated: boolean;
    warnings: string[];
}

export type TableParseResult = { ok: true; table: ParsedTable } | { ok: false; reason: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function decodeBase64Bytes(base64: string): Uint8Array | undefined {
    if (typeof base64 !== 'string' || base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) {
        return undefined;
    }
    try {
        const binary = atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
        }
        return bytes;
    } catch {
        return undefined;
    }
}

const DTYPES: Record<
    string,
    { bytes: number; read: (view: DataView, offset: number, littleEndian: boolean) => number; integer?: boolean }
> = {
    f8: { bytes: 8, read: (view, offset) => view.getFloat64(offset, true) },
    f4: { bytes: 4, read: (view, offset) => view.getFloat32(offset, true) },
    i8: { bytes: 8, read: (view, offset) => Number(view.getBigInt64(offset, true)) },
    i4: { bytes: 4, read: (view, offset) => view.getInt32(offset, true) },
    i2: { bytes: 2, read: (view, offset) => view.getInt16(offset, true) },
    i1: { bytes: 1, read: (view, offset) => view.getInt8(offset) },
    u8: { bytes: 8, read: (view, offset) => Number(view.getBigUint64(offset, true)) },
    u4: { bytes: 4, read: (view, offset) => view.getUint32(offset, true) },
    u2: { bytes: 2, read: (view, offset) => view.getUint16(offset, true) },
    u1: { bytes: 1, read: (view, offset) => view.getUint8(offset) }
};

function typedArrayValues(value: unknown): { ok: true; values: unknown[] } | { ok: false; reason: string } {
    if (!isPlainObject(value) || typeof value.dtype !== 'string') {
        return { ok: false, reason: 'unsupported typed array shape' };
    }
    const dtype = DTYPES[value.dtype];
    if (!dtype) {
        return { ok: false, reason: `unsupported typed array dtype ${value.dtype}` };
    }
    const base64 = typeof value.bdata === 'string' ? value.bdata : undefined;
    if (!base64) {
        return { ok: false, reason: 'typed array is missing base64 data' };
    }
    const bytes = decodeBase64Bytes(base64);
    if (!bytes) {
        return { ok: false, reason: 'typed array has malformed base64 data' };
    }
    if (bytes.byteLength % dtype.bytes !== 0) {
        return { ok: false, reason: 'typed array byte length does not match dtype' };
    }
    const count = bytes.byteLength / dtype.bytes;
    if (count > CHART_TABLE_LIMITS.maxSamples * 4) {
        return { ok: false, reason: 'typed array exceeds sample limit' };
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const values: number[] = new Array(count);
    for (let i = 0; i < count; i++) {
        values[i] = dtype.read(view, i * dtype.bytes, true);
    }
    return { ok: true, values };
}

function arrayValues(value: unknown): { ok: true; values: unknown[] } | { ok: false; reason: string } {
    if (Array.isArray(value)) {
        // Allow bounded parsing headroom for explicit shortening; reject huge arrays outright.
        if (value.length > CHART_TABLE_LIMITS.maxSamples * 4) {
            return { ok: false, reason: 'array exceeds sample limit' };
        }
        return { ok: true, values: value };
    }
    if (isPlainObject(value)) {
        return typedArrayValues(value);
    }
    return { ok: false, reason: 'series data must be an array or typed array' };
}

function boundedText(value: unknown): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    return value.length > CHART_TABLE_LIMITS.maxStringLength ? value.slice(0, CHART_TABLE_LIMITS.maxStringLength) : value;
}

function titleText(value: unknown): string | undefined {
    if (typeof value === 'string') {
        return boundedText(value);
    }
    if (isPlainObject(value)) {
        return boundedText(value.text);
    }
    return undefined;
}

const ALLOWED_LAYOUT_KEYS = new Set([
    'title',
    'xaxis',
    'yaxis',
    'width',
    'height',
    'template',
    'showlegend',
    'legend',
    'margin',
    'font',
    'plot_bgcolor',
    'paper_bgcolor'
]);
const ALLOWED_AXIS_KEYS = new Set([
    'title',
    'type',
    'range',
    'autorange',
    'tickformat',
    'tickangle',
    'gridcolor',
    'zeroline',
    'scaleanchor',
    'constrain'
]);
const ALLOWED_TRACE_KEYS = new Set([
    'type',
    'mode',
    'name',
    'x',
    'y',
    'z',
    'marker',
    'line',
    'text',
    'hoverinfo',
    'hovertemplate',
    'orientation',
    'showlegend',
    'legendgroup',
    'xaxis',
    'yaxis',
    'width',
    'opacity',
    'connectgaps'
]);

function containsForbiddenPlotlyKeys(value: unknown, trail = ''): string | undefined {
    if (Array.isArray(value)) {
        for (const entry of value) {
            const hit = containsForbiddenPlotlyKeys(entry, trail);
            if (hit) {
                return hit;
            }
        }
        return undefined;
    }
    if (!isPlainObject(value)) {
        return undefined;
    }
    for (const key of Object.keys(value)) {
        const lower = key.toLowerCase();
        if (
            lower === 'updatemenus' ||
            lower === 'buttons' ||
            lower === 'geo' ||
            lower === 'mapbox' ||
            lower === 'transforms' ||
            lower === 'script' ||
            lower === 'html' ||
            lower === 'src' ||
            (lower === 'data' && trail === 'layout')
        ) {
            return `unsupported Plotly field "${key}"`;
        }
    }
    return undefined;
}

/** Parse standard `application/vnd.plotly.v1+json` into a bounded safe projection. */
export function parsePlotlyJson(input: unknown): ChartParseResult {
    if (!isPlainObject(input)) {
        return { ok: false, reason: 'Plotly payload must be an object' };
    }
    const allowedRoot = new Set(['data', 'layout', 'frames', 'config']);
    for (const key of Object.keys(input)) {
        if (!allowedRoot.has(key)) {
            return { ok: false, reason: `unsupported top-level Plotly field "${key}"` };
        }
    }
    if (input.frames !== undefined) {
        return { ok: false, reason: 'Plotly animation frames are not supported in passive notebook output' };
    }
    if (input.config !== undefined) {
        if (
            !isPlainObject(input.config) ||
            Object.keys(input.config).some((key) => /responsive|locale|toImage|modeBarButtons|displaylogo/i.test(key))
        ) {
            return { ok: false, reason: 'Plotly config merging is not supported in passive notebook output' };
        }
    }
    const forbidden = containsForbiddenPlotlyKeys(input);
    if (forbidden) {
        return { ok: false, reason: forbidden };
    }
    if (!Array.isArray(input.data) || input.data.length === 0) {
        return { ok: false, reason: 'Plotly payload has no traces' };
    }
    if (input.data.length > CHART_TABLE_LIMITS.maxTraces) {
        return { ok: false, reason: 'Plotly payload has too many traces' };
    }
    const warnings: string[] = [];
    const traces: ChartSeries[] = [];
    let heatmap: ParsedChart['heatmap'];
    let shortened = false;
    for (const rawTrace of input.data) {
        if (!isPlainObject(rawTrace)) {
            return { ok: false, reason: 'Plotly trace must be an object' };
        }
        const unsupportedKey = Object.keys(rawTrace).find((key) => !ALLOWED_TRACE_KEYS.has(key));
        if (unsupportedKey) {
            return { ok: false, reason: `unsupported Plotly trace field "${unsupportedKey}"` };
        }
        const traceType = rawTrace.type === undefined ? 'scatter' : rawTrace.type;
        if (traceType === 'heatmap') {
            if (heatmap) {
                return { ok: false, reason: 'multiple heatmap traces are not supported' };
            }
            const z = arrayValues(rawTrace.z);
            if (!z.ok) {
                return { ok: false, reason: `heatmap z: ${z.reason}` };
            }
            if (!Array.isArray(z.values[0])) {
                return { ok: false, reason: 'heatmap z must be a two-dimensional array' };
            }
            const rows = z.values as unknown[][];
            if (rows.length * (rows[0]?.length ?? 0) > CHART_TABLE_LIMITS.maxHeatmapCells) {
                return { ok: false, reason: 'heatmap exceeds cell limit' };
            }
            const zValues: Array<Array<number | null>> = [];
            for (const row of rows) {
                if (!Array.isArray(row)) {
                    return { ok: false, reason: 'heatmap z must be rectangular' };
                }
                zValues.push(row.map((cell) => (typeof cell === 'number' ? cell : null)));
            }
            const x: { ok: true; values: unknown[] } | { ok: false; reason: string } =
                rawTrace.x === undefined ? { ok: true, values: rows[0].map((_, index) => index) } : arrayValues(rawTrace.x);
            const y: { ok: true; values: unknown[] } | { ok: false; reason: string } =
                rawTrace.y === undefined ? { ok: true, values: rows.map((_, index) => index) } : arrayValues(rawTrace.y);
            if (!x.ok || !y.ok) {
                return { ok: false, reason: 'heatmap axes are invalid' };
            }
            heatmap = {
                x: x.values.map((entry) => (typeof entry === 'number' || typeof entry === 'string' ? entry : '')),
                y: y.values.map((entry) => (typeof entry === 'number' || typeof entry === 'string' ? entry : '')),
                z: zValues
            };
            continue;
        }
        if (traceType !== 'scatter' && traceType !== 'bar') {
            return { ok: false, reason: `unsupported Plotly trace type "${String(traceType)}"` };
        }
        if (rawTrace.x === undefined || rawTrace.y === undefined) {
            return { ok: false, reason: 'Plotly trace requires x and y arrays' };
        }
        const x = arrayValues(rawTrace.x);
        const y = arrayValues(rawTrace.y);
        if (!x.ok) {
            return { ok: false, reason: `x: ${x.reason}` };
        }
        if (!y.ok) {
            return { ok: false, reason: `y: ${y.reason}` };
        }
        if (x.values.length !== y.values.length) {
            return { ok: false, reason: 'Plotly trace x and y lengths differ' };
        }
        let xValues = x.values;
        let yValues = y.values;
        if (xValues.length > CHART_TABLE_LIMITS.maxSamples) {
            xValues = xValues.slice(0, CHART_TABLE_LIMITS.maxSamples);
            yValues = yValues.slice(0, CHART_TABLE_LIMITS.maxSamples);
            shortened = true;
        }
        const numericX = xValues.every((entry) => typeof entry === 'number');
        const seriesX: Array<number | string | null> = xValues.map((entry) =>
            typeof entry === 'number' || typeof entry === 'string' ? entry : null
        );
        const seriesY: Array<number | null> = yValues.map((entry) => (typeof entry === 'number' ? entry : null));
        if (seriesY.some((entry) => entry === null) && yValues.length !== seriesY.filter((entry) => entry === null).length) {
            warnings.push('non-numeric y values were masked');
        }
        traces.push({
            name: boundedText(rawTrace.name) ?? `Trace ${traces.length + 1}`,
            type: traceType === 'bar' ? 'bar' : 'scatter',
            mode: boundedText(rawTrace.mode),
            x: seriesX,
            y: seriesY,
            numericX
        });
    }
    let layout: Record<string, unknown> | undefined;
    if (input.layout !== undefined) {
        if (!isPlainObject(input.layout)) {
            return { ok: false, reason: 'Plotly layout must be an object' };
        }
        const unsupportedLayout = Object.keys(input.layout).find((key) => !ALLOWED_LAYOUT_KEYS.has(key));
        if (unsupportedLayout) {
            return { ok: false, reason: `unsupported Plotly layout field "${unsupportedLayout}"` };
        }
        layout = input.layout;
        for (const axisKey of ['xaxis', 'yaxis'] as const) {
            const axis = layout[axisKey];
            if (isPlainObject(axis)) {
                const unsupportedAxis = Object.keys(axis).find((key) => !ALLOWED_AXIS_KEYS.has(key));
                if (unsupportedAxis) {
                    return { ok: false, reason: `unsupported Plotly ${axisKey} field "${unsupportedAxis}"` };
                }
            }
        }
    }
    const xaxis = isPlainObject(layout?.xaxis) ? layout.xaxis : undefined;
    const yaxis = isPlainObject(layout?.yaxis) ? layout.yaxis : undefined;
    return {
        ok: true,
        chart: {
            kind: 'chart',
            traces,
            heatmap,
            title: titleText(layout?.title),
            xTitle: titleText(xaxis?.title),
            yTitle: titleText(yaxis?.title),
            logX: xaxis?.type === 'log',
            logY: yaxis?.type === 'log',
            shortened,
            warnings
        }
    };
}

function cellPreview(value: unknown, depth = 0): unknown {
    if (value === null || typeof value === 'boolean' || typeof value === 'number') {
        return value;
    }
    if (typeof value === 'string') {
        return boundedText(value);
    }
    if (depth > 3) {
        return '[nested value]';
    }
    if (Array.isArray(value)) {
        return value.slice(0, 32).map((entry) => cellPreview(entry, depth + 1));
    }
    if (isPlainObject(value)) {
        const result: Record<string, unknown> = {};
        for (const [key, entry] of Object.entries(value).slice(0, 32)) {
            result[key] = cellPreview(entry, depth + 1);
        }
        return result;
    }
    return undefined;
}

/** Parse standard `application/vnd.dataresource+json` into a 200-row preview model. */
export function parseDataResourceJson(input: unknown): TableParseResult {
    if (!isPlainObject(input) || !isPlainObject(input.schema) || !Array.isArray(input.data)) {
        return { ok: false, reason: 'data resource requires schema and data' };
    }
    const forbiddenRoot = Object.keys(input).filter((key) => key !== 'schema' && key !== 'data');
    if (forbiddenRoot.length > 0) {
        return { ok: false, reason: `unsupported data resource field "${forbiddenRoot[0]}"` };
    }
    if (!Array.isArray(input.schema.fields)) {
        return { ok: false, reason: 'data resource schema is missing fields' };
    }
    const columns: TableColumn[] = [];
    for (const field of input.schema.fields) {
        if (!isPlainObject(field) || typeof field.name !== 'string' || field.name.length === 0) {
            return { ok: false, reason: 'data resource field requires a name' };
        }
        if (columns.length >= CHART_TABLE_LIMITS.maxTableColumns) {
            return { ok: false, reason: 'data resource has too many columns' };
        }
        columns.push({ name: field.name, type: typeof field.type === 'string' ? field.type : undefined });
    }
    const names = new Set(columns.map((column) => column.name));
    const warnings: string[] = [];
    const previewLimit = CHART_TABLE_LIMITS.maxTablePreviewRows;
    const totalRows = input.data.length;
    const rows: Array<Record<string, unknown>> = [];
    for (let i = 0; i < Math.min(totalRows, previewLimit); i++) {
        const rawRow = input.data[i];
        if (!isPlainObject(rawRow)) {
            return { ok: false, reason: 'data resource row must be an object' };
        }
        const row: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(rawRow)) {
            if (!names.has(key)) {
                continue;
            }
            row[key] = cellPreview(value);
        }
        rows.push(row);
    }
    if (totalRows > previewLimit) {
        warnings.push(`Showing the first ${previewLimit} of ${totalRows} rows.`);
    }
    return {
        ok: true,
        table: {
            kind: 'table',
            columns,
            rows,
            totalRows,
            previewRows: rows.length,
            truncated: totalRows > previewLimit,
            warnings
        }
    };
}

export interface TableExportColumn {
    key: string;
    label?: string;
}

function escapeCsvCell(value: unknown, spreadsheetSafe: boolean): string {
    if (value === null || value === undefined) {
        return '';
    }
    let text =
        typeof value === 'number'
            ? Number.isFinite(value)
                ? String(value)
                : ''
            : typeof value === 'object'
              ? JSON.stringify(value)
              : String(value);
    if (spreadsheetSafe && /^[=+\-@]/.test(text)) {
        text = `'${text}`;
    }
    if (/[",\r\n]/.test(text)) {
        return `"${text.replace(/"/g, '""')}"`;
    }
    return text;
}

/** Export rows as CSV; spreadsheet-safe mode prefixes formula-leading strings. */
export function serializeTableCsv(
    rows: ReadonlyArray<Record<string, unknown>>,
    columns: ReadonlyArray<TableExportColumn>,
    options: { spreadsheetSafe?: boolean } = {}
): string {
    const safe = options.spreadsheetSafe !== false;
    const header = columns.map((column) => escapeCsvCell(column.label ?? column.key, false)).join(',');
    const body = rows.map((row) => columns.map((column) => escapeCsvCell(row[column.key], safe)).join(','));
    return `${[header, ...body].join('\r\n')}\r\n`;
}

/** Build a table projection for simple unambiguous numeric chart series. */
export function chartToTable(chart: ParsedChart): ParsedTable | undefined {
    if (chart.heatmap || chart.traces.length === 0) {
        return undefined;
    }
    if (chart.traces.some((trace) => !trace.numericX)) {
        return undefined;
    }
    const columns: TableColumn[] = [
        { name: 'trace', type: 'string' },
        { name: 'x', type: 'number' },
        { name: 'y', type: 'number' },
        { name: 'sample', type: 'integer' }
    ];
    const rows: Array<Record<string, unknown>> = [];
    for (const trace of chart.traces) {
        for (let i = 0; i < trace.x.length && i < CHART_TABLE_LIMITS.maxTablePreviewRows; i++) {
            rows.push({ trace: trace.name, x: trace.x[i], y: trace.y[i], sample: i });
        }
        if (trace.x.length > CHART_TABLE_LIMITS.maxTablePreviewRows) {
            break;
        }
    }
    return {
        kind: 'table',
        columns,
        rows,
        totalRows: chart.traces.reduce((total, trace) => total + trace.x.length, 0),
        previewRows: rows.length,
        truncated: chart.traces.some((trace) => trace.x.length > CHART_TABLE_LIMITS.maxTablePreviewRows),
        warnings: []
    };
}
