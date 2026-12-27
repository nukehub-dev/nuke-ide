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

export type TableSourceKind = 'data-resource' | 'chart' | 'comparison' | 'live-variable-snapshot' | 'table';

/** Metadata for an explicit live-kernel variable snapshot; never present on saved output tables. */
export interface TableSnapshotMetadata {
    readonly kind: 'live-variable';
    readonly live: true;
    readonly variableName: string;
    readonly typeName?: string;
    readonly capturedAt: number;
    readonly stale: boolean;
    readonly staleReason?: string;
    readonly snapshotSequence?: number;
    readonly targetDisplayName?: string;
    readonly sourceLabel: string;
}

export interface TableSourceMetadata {
    readonly kind: TableSourceKind;
    readonly label: string;
    readonly producer?: string;
    readonly schemaVersion?: string;
    readonly snapshot?: TableSnapshotMetadata;
}

export interface TableColumn {
    /** Stable column identity distinct from the human-readable label; legacy literals may omit it. */
    id?: string;
    /** Human-readable column label (Pandas field name or field title). */
    name: string;
    type?: string;
    /** Producer dtype metadata (for example Pandas extDtype). */
    extDtype?: string;
    /** Producer timezone metadata when present. */
    tz?: string;
    constraints?: { readonly enum?: ReadonlyArray<string | number | boolean | null> };
    ordered?: boolean;
    /** True for fields listed in the producer primary key (DataFrame index/MultiIndex levels). */
    isIndex?: boolean;
    /** True when another column has the same display label. */
    duplicateLabel?: boolean;
    /** True only when every non-null supplied value is a safe finite JavaScript number. */
    numeric?: boolean;
    /** True when values lost precision during parsing (unsafe integers or non-finite numbers). */
    precisionLimited?: boolean;
    numericUnavailableReason?: string;
    /** True when nested object/array cells were represented as bounded JSON text. */
    nested?: boolean;
    /** True when long cell text was bounded for display/export. */
    textTruncated?: boolean;
}

export interface ParsedTable {
    kind: 'table';
    columns: TableColumn[];
    rows: Array<Record<string, unknown>>;
    totalRows: number;
    previewRows: number;
    truncated: boolean;
    warnings: string[];
    /** Number of columns supplied by the producer. */
    totalColumns?: number;
    /** Producer schema primary key field labels, in order. */
    primaryKey?: string[];
    /** Stable column ids matching `primaryKey`, in order. */
    primaryKeyColumnIds?: string[];
    /** Producer schema version (for example Pandas table schema `pandas_version`). */
    pandasVersion?: string;
    source?: TableSourceMetadata;
    /** Present only for an explicit live-kernel variable snapshot. */
    snapshot?: TableSnapshotMetadata;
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

const DANGEROUS_TABLE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const DATA_RESOURCE_ROOT_KEYS = new Set(['schema', 'data']);
const DATA_RESOURCE_SCHEMA_KEYS = new Set(['fields', 'primaryKey', 'pandas_version']);
const DATA_RESOURCE_FIELD_KEYS = new Set(['name', 'type', 'title', 'extDtype', 'tz', 'constraints', 'ordered']);
const DATA_RESOURCE_CONSTRAINT_KEYS = new Set(['enum']);

const TABLE_PARSER_LIMITS = {
    maxColumns: CHART_TABLE_LIMITS.maxTableColumns,
    maxPreviewRows: CHART_TABLE_LIMITS.maxTablePreviewRows,
    maxCellTextLength: 1_000_000,
    maxNestedDepth: 8,
    maxNestedNodes: 256,
    maxNestedSerializedLength: CHART_TABLE_LIMITS.maxStringLength,
    maxSchemaEnumValues: 4096
} as const;

/** Explicit display marker for JSON integers that cannot be represented exactly in JavaScript. */
export const UNSAFE_INTEGER_CELL_TEXT = '[unavailable: integer outside JavaScript safe integer range]';
/** Explicit display marker for non-finite numbers (which JSON itself cannot carry). */
export const NON_FINITE_NUMBER_CELL_TEXT = '[unavailable: non-finite number]';

export function isDangerousTableKey(key: string): boolean {
    return DANGEROUS_TABLE_KEYS.has(key);
}

export function isUnavailableTableCellValue(value: unknown): boolean {
    return value === UNSAFE_INTEGER_CELL_TEXT || value === NON_FINITE_NUMBER_CELL_TEXT;
}

/** Stable column identity; legacy tables without `id` fall back to the label. */
export function tableColumnKey(column: TableColumn): string {
    return column.id && column.id.length > 0 ? column.id : column.name;
}

/** Resolve a stable column id (preferred) or legacy display label. */
export function findTableColumn(columns: readonly TableColumn[], key: string | undefined): TableColumn | undefined {
    if (!key) {
        return undefined;
    }
    return columns.find((column) => tableColumnKey(column) === key) ?? columns.find((column) => column.name === key);
}

/** Read a cell from either stable-id-keyed rows or legacy label-keyed rows. */
export function readTableCell(row: Record<string, unknown> | undefined, column: TableColumn): unknown {
    if (!row) {
        return null;
    }
    if (column.id && Object.prototype.hasOwnProperty.call(row, column.id)) {
        return row[column.id];
    }
    if (Object.prototype.hasOwnProperty.call(row, column.name)) {
        return row[column.name];
    }
    return null;
}

/** Deterministic unique ids that never collide with any display label. */
export function createTableColumnIds(labels: readonly string[]): string[] {
    const reserved = new Set(labels);
    const used = new Set<string>();
    return labels.map((_label, index) => {
        let candidate = `col-${index}`;
        let suffix = 0;
        while (reserved.has(candidate) || used.has(candidate)) {
            candidate = `col-${index}-${suffix}`;
            suffix += 1;
        }
        used.add(candidate);
        return candidate;
    });
}

function isTableRecord(value: unknown): value is Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return false;
    }
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

function defineRowValue(row: Record<string, unknown>, key: string, value: unknown): void {
    Object.defineProperty(row, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true
    });
}

function boundedMetaString(value: unknown, maxLength: number): string | undefined {
    if (typeof value !== 'string' || value.length === 0 || value.length > maxLength) {
        return undefined;
    }
    return value;
}

function normalizeNestedCell(
    value: unknown,
    depth: number,
    counter: { nodes: number }
): { ok: true; value: unknown } | { ok: false; reason: string } {
    if (counter.nodes >= TABLE_PARSER_LIMITS.maxNestedNodes) {
        return { ok: false, reason: 'nested cell exceeds the bounded node limit' };
    }
    counter.nodes += 1;
    if (value === null || typeof value === 'string' || typeof value === 'boolean') {
        return { ok: true, value };
    }
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) {
            return { ok: false, reason: 'nested cell contains a non-finite number' };
        }
        if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
            return { ok: false, reason: 'nested cell contains an integer outside the JavaScript safe integer range' };
        }
        return { ok: true, value };
    }
    if (depth >= TABLE_PARSER_LIMITS.maxNestedDepth) {
        return { ok: false, reason: 'nested cell exceeds the bounded depth limit' };
    }
    if (Array.isArray(value)) {
        const result: unknown[] = [];
        for (const entry of value) {
            const normalized = normalizeNestedCell(entry, depth + 1, counter);
            if (!normalized.ok) {
                return normalized;
            }
            result.push(normalized.value);
        }
        return { ok: true, value: result };
    }
    if (!isTableRecord(value)) {
        return { ok: false, reason: 'nested cell has an unsupported value type' };
    }
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
        if (isDangerousTableKey(key)) {
            return { ok: false, reason: `nested cell contains dangerous key "${key}"` };
        }
        const normalized = normalizeNestedCell(value[key], depth + 1, counter);
        if (!normalized.ok) {
            return normalized;
        }
        defineRowValue(result, key, normalized.value);
    }
    return { ok: true, value: result };
}

interface CellNormalization {
    readonly value: unknown;
    readonly isNull: boolean;
    readonly safeNumber: boolean;
    readonly precisionLimited: boolean;
    readonly unsafeInteger: boolean;
    readonly nonFinite: boolean;
    readonly nested: boolean;
    readonly textTruncated: boolean;
}

type CellNormalizationResult = { ok: true; cell: CellNormalization } | { ok: false; reason: string };

const NULL_CELL: CellNormalization = {
    value: null,
    isNull: true,
    safeNumber: false,
    precisionLimited: false,
    unsafeInteger: false,
    nonFinite: false,
    nested: false,
    textTruncated: false
};

function normalizeTableCellValue(value: unknown): CellNormalizationResult {
    if (value === null || value === undefined) {
        return { ok: true, cell: NULL_CELL };
    }
    if (typeof value === 'string') {
        if (value.length > TABLE_PARSER_LIMITS.maxCellTextLength) {
            return {
                ok: true,
                cell: {
                    ...NULL_CELL,
                    value: value.slice(0, TABLE_PARSER_LIMITS.maxCellTextLength),
                    isNull: false,
                    textTruncated: true
                }
            };
        }
        return { ok: true, cell: { ...NULL_CELL, value, isNull: false } };
    }
    if (typeof value === 'boolean') {
        return { ok: true, cell: { ...NULL_CELL, value, isNull: false } };
    }
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) {
            return {
                ok: true,
                cell: {
                    ...NULL_CELL,
                    value: NON_FINITE_NUMBER_CELL_TEXT,
                    isNull: false,
                    precisionLimited: true,
                    nonFinite: true
                }
            };
        }
        if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
            return {
                ok: true,
                cell: {
                    ...NULL_CELL,
                    value: UNSAFE_INTEGER_CELL_TEXT,
                    isNull: false,
                    precisionLimited: true,
                    unsafeInteger: true
                }
            };
        }
        return { ok: true, cell: { ...NULL_CELL, value, isNull: false, safeNumber: true } };
    }
    if (typeof value === 'bigint') {
        return { ok: true, cell: { ...NULL_CELL, value: value.toString(), isNull: false } };
    }
    if (Array.isArray(value) || isTableRecord(value)) {
        const normalized = normalizeNestedCell(value, 0, { nodes: 0 });
        if (!normalized.ok) {
            return normalized;
        }
        let text = JSON.stringify(normalized.value);
        if (typeof text !== 'string') {
            return { ok: false, reason: 'nested cell could not be serialized' };
        }
        let textTruncated = false;
        if (text.length > TABLE_PARSER_LIMITS.maxNestedSerializedLength) {
            const limit = TABLE_PARSER_LIMITS.maxNestedSerializedLength;
            text = `${text.slice(0, Math.max(0, limit - 1))}…`;
            textTruncated = true;
        }
        return {
            ok: true,
            cell: {
                ...NULL_CELL,
                value: text,
                isNull: false,
                nested: true,
                textTruncated
            }
        };
    }
    return { ok: false, reason: 'cell has an unsupported value type' };
}

interface ParsedDataResourceField {
    readonly id: string;
    /** Typed identity used for primaryKey matching without conflating `3`, `"3"` or `true`. */
    readonly identity: string;
    /** Candidate JSON row keys produced by Pandas for string, integer, float and boolean labels. */
    readonly sourceKeys: readonly string[];
    readonly schemaName: string;
    readonly label: string;
    readonly type?: string;
    readonly extDtype?: string;
    readonly tz?: string;
    readonly constraints?: { readonly enum?: ReadonlyArray<string | number | boolean | null> };
    readonly ordered?: boolean;
    isIndex: boolean;
}

type SchemaFieldName =
    | { readonly ok: true; readonly identity: string; readonly sourceKeys: readonly string[]; readonly display: string }
    | { readonly ok: false; readonly reason: string };

function parseSchemaFieldName(value: unknown): SchemaFieldName {
    if (typeof value === 'string') {
        if (value.length === 0) {
            return { ok: false, reason: 'data resource field requires a name' };
        }
        if (isDangerousTableKey(value)) {
            return { ok: false, reason: `data resource field name "${value}" is not allowed` };
        }
        if (value.length > CHART_TABLE_LIMITS.maxStringLength) {
            return { ok: false, reason: 'data resource field name is too long' };
        }
        return { ok: true, identity: `s:${value}`, sourceKeys: [value], display: value };
    }
    if (typeof value === 'boolean') {
        const display = value ? 'True' : 'False';
        return { ok: true, identity: `b:${display}`, sourceKeys: [display], display };
    }
    if (typeof value === 'number') {
        if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) {
            return { ok: false, reason: 'data resource field name is not a safe finite value' };
        }
        const display = String(value);
        const sourceKeys = Number.isInteger(value) ? [display, `${display}.0`] : [display];
        return { ok: true, identity: `n:${display}`, sourceKeys, display };
    }
    return { ok: false, reason: 'data resource field requires a name' };
}

function parseDataResourceField(
    rawField: unknown,
    index: number
): { ok: true; field: Omit<ParsedDataResourceField, 'id'> } | { ok: false; reason: string } {
    if (!isTableRecord(rawField)) {
        return { ok: false, reason: 'data resource field must be an object' };
    }
    for (const key of Object.keys(rawField)) {
        if (isDangerousTableKey(key)) {
            return { ok: false, reason: `data resource field contains dangerous key "${key}"` };
        }
        if (!DATA_RESOURCE_FIELD_KEYS.has(key)) {
            return { ok: false, reason: `unsupported data resource field property "${key}"` };
        }
    }
    const parsedName = parseSchemaFieldName(rawField.name);
    if (!parsedName.ok) {
        return parsedName;
    }
    let label = parsedName.display;
    if (rawField.title !== undefined) {
        if (typeof rawField.title !== 'string' || rawField.title.length === 0) {
            return { ok: false, reason: 'data resource field title must be a non-empty string' };
        }
        if (rawField.title.length > CHART_TABLE_LIMITS.maxStringLength) {
            return { ok: false, reason: 'data resource field title is too long' };
        }
        if (isDangerousTableKey(rawField.title)) {
            return { ok: false, reason: `data resource field title "${rawField.title}" is not allowed` };
        }
        label = rawField.title;
    }
    let type: string | undefined;
    if (rawField.type !== undefined) {
        const bounded = boundedMetaString(rawField.type, 64);
        if (!bounded) {
            return { ok: false, reason: `data resource field ${index + 1} has an invalid type` };
        }
        type = bounded;
    }
    let extDtype: string | undefined;
    if (rawField.extDtype !== undefined) {
        const bounded = boundedMetaString(rawField.extDtype, 64);
        if (!bounded) {
            return { ok: false, reason: `data resource field ${index + 1} has invalid extDtype metadata` };
        }
        extDtype = bounded;
    }
    let tz: string | undefined;
    if (rawField.tz !== undefined) {
        const bounded = boundedMetaString(rawField.tz, 64);
        if (!bounded) {
            return { ok: false, reason: `data resource field ${index + 1} has invalid timezone metadata` };
        }
        tz = bounded;
    }
    let constraints: { readonly enum?: ReadonlyArray<string | number | boolean | null> } | undefined;
    if (rawField.constraints !== undefined) {
        if (!isTableRecord(rawField.constraints)) {
            return { ok: false, reason: `data resource field ${index + 1} has invalid constraints` };
        }
        for (const key of Object.keys(rawField.constraints)) {
            if (isDangerousTableKey(key) || !DATA_RESOURCE_CONSTRAINT_KEYS.has(key)) {
                return { ok: false, reason: `unsupported data resource constraint "${key}"` };
            }
        }
        if (rawField.constraints.enum !== undefined) {
            const enumValues = rawField.constraints.enum;
            if (
                !Array.isArray(enumValues) ||
                enumValues.length > TABLE_PARSER_LIMITS.maxSchemaEnumValues ||
                enumValues.some(
                    (entry) =>
                        !(
                            entry === null ||
                            typeof entry === 'string' ||
                            typeof entry === 'boolean' ||
                            (typeof entry === 'number' && Number.isFinite(entry))
                        )
                )
            ) {
                return { ok: false, reason: `data resource field ${index + 1} has invalid enum constraints` };
            }
            constraints = { enum: [...(enumValues as Array<string | number | boolean | null>)] };
        } else {
            constraints = {};
        }
    }
    let ordered: boolean | undefined;
    if (rawField.ordered !== undefined) {
        if (typeof rawField.ordered !== 'boolean') {
            return { ok: false, reason: `data resource field ${index + 1} has invalid ordered metadata` };
        }
        ordered = rawField.ordered;
    }
    return {
        ok: true,
        field: {
            identity: parsedName.identity,
            sourceKeys: parsedName.sourceKeys,
            schemaName: parsedName.display,
            label,
            ...(type !== undefined ? { type } : {}),
            ...(extDtype !== undefined ? { extDtype } : {}),
            ...(tz !== undefined ? { tz } : {}),
            ...(constraints !== undefined ? { constraints } : {}),
            ...(ordered !== undefined ? { ordered } : {}),
            isIndex: false
        }
    };
}

interface ColumnValueStats {
    seenNonNull: number;
    numeric: boolean;
    precisionLimited: boolean;
    unsafeInteger: boolean;
    nonFinite: boolean;
    nested: boolean;
    textTruncated: boolean;
}

/**
 * Parse explicit `application/vnd.dataresource+json` into a bounded preview
 * model. Ordinary Pandas `text/plain`/`text/html` reprs are never parsed into
 * a grid; notebooks need an explicit structured data resource (for example
 * Pandas's scoped `display.html.table_schema` option).
 */
export function parseDataResourceJson(input: unknown): TableParseResult {
    if (!isTableRecord(input)) {
        return { ok: false, reason: 'data resource requires schema and data' };
    }
    const rawSchema = input.schema;
    if (!isTableRecord(rawSchema) || !Array.isArray(input.data)) {
        return { ok: false, reason: 'data resource requires schema and data' };
    }
    for (const key of Object.keys(input)) {
        if (!DATA_RESOURCE_ROOT_KEYS.has(key)) {
            return { ok: false, reason: `unsupported data resource field "${key}"` };
        }
    }
    for (const key of Object.keys(rawSchema)) {
        if (isDangerousTableKey(key) || !DATA_RESOURCE_SCHEMA_KEYS.has(key)) {
            return { ok: false, reason: `unsupported data resource schema field "${key}"` };
        }
    }
    if (!Array.isArray(rawSchema.fields)) {
        return { ok: false, reason: 'data resource schema is missing fields' };
    }
    if (rawSchema.fields.length > TABLE_PARSER_LIMITS.maxColumns) {
        return { ok: false, reason: 'data resource has too many columns' };
    }
    const parsedFields: Array<Omit<ParsedDataResourceField, 'id'>> = [];
    for (let index = 0; index < rawSchema.fields.length; index += 1) {
        const parsed = parseDataResourceField(rawSchema.fields[index], index);
        if (!parsed.ok) {
            return parsed;
        }
        parsedFields.push(parsed.field);
    }
    const ids = createTableColumnIds(parsedFields.map((field) => field.label));
    const fields: ParsedDataResourceField[] = parsedFields.map((field, index) => ({ ...field, id: ids[index] }));

    let pandasVersion: string | undefined;
    if (rawSchema.pandas_version !== undefined) {
        const version = boundedMetaString(rawSchema.pandas_version, 32);
        if (!version || !/^[0-9A-Za-z][0-9A-Za-z._+-]*$/.test(version)) {
            return { ok: false, reason: 'data resource schema has an invalid pandas_version' };
        }
        pandasVersion = version;
    }

    const labelCounts = new Map<string, number>();
    const sourceNameCounts = new Map<string, number>();
    for (const field of fields) {
        labelCounts.set(field.label, (labelCounts.get(field.label) ?? 0) + 1);
        for (const sourceKey of field.sourceKeys) {
            sourceNameCounts.set(sourceKey, (sourceNameCounts.get(sourceKey) ?? 0) + 1);
        }
    }
    const duplicateLabels = Array.from(labelCounts.entries())
        .filter(([, count]) => count > 1)
        .map(([label]) => label);
    const duplicateSourceNames = Array.from(sourceNameCounts.entries())
        .filter(([, count]) => count > 1)
        .map(([name]) => name);

    let primaryKey: string[] | undefined;
    let primaryKeyColumnIds: string[] | undefined;
    if (rawSchema.primaryKey !== undefined) {
        const rawPrimaryKey = rawSchema.primaryKey;
        if (!Array.isArray(rawPrimaryKey) || rawPrimaryKey.length === 0) {
            return { ok: false, reason: 'data resource schema primaryKey must be an array of unique field names' };
        }
        const parsedKeyIdentities: Array<{ identity: string; label: string }> = [];
        const seenIdentities = new Set<string>();
        for (const entry of rawPrimaryKey) {
            const parsedKey = parseSchemaFieldName(entry);
            if (!parsedKey.ok) {
                return { ok: false, reason: 'data resource schema primaryKey must be an array of unique field names' };
            }
            if (seenIdentities.has(parsedKey.identity)) {
                return { ok: false, reason: 'data resource schema primaryKey must be an array of unique field names' };
            }
            seenIdentities.add(parsedKey.identity);
            parsedKeyIdentities.push({ identity: parsedKey.identity, label: parsedKey.display });
        }
        const fieldIdentities = new Set(fields.map((field) => field.identity));
        for (const key of parsedKeyIdentities) {
            if (!fieldIdentities.has(key.identity)) {
                return { ok: false, reason: `data resource schema primaryKey references unknown field "${key.label}"` };
            }
        }
        const keyIds: string[] = [];
        const keyLabels: string[] = [];
        for (const key of parsedKeyIdentities) {
            const match = fields.find((field) => field.identity === key.identity);
            if (match) {
                match.isIndex = true;
                keyLabels.push(match.schemaName);
                if (!keyIds.includes(match.id)) {
                    keyIds.push(match.id);
                }
            }
        }
        primaryKey = keyLabels;
        primaryKeyColumnIds = keyIds;
    }

    const warnings: string[] = [];
    const warningSet = new Set<string>();
    const addWarning = (message: string): void => {
        if (!warningSet.has(message)) {
            warningSet.add(message);
            warnings.push(message);
        }
    };

    if (duplicateLabels.length > 0) {
        addWarning(
            `Duplicate display label${duplicateLabels.length === 1 ? '' : 's'} ${duplicateLabels
                .map((label) => `"${label}"`)
                .join(', ')} appear on multiple columns; columns remain separate with stable IDs.`
        );
    }
    if (duplicateSourceNames.length > 0) {
        addWarning(
            `Serialized rows contain one value for repeated field name${duplicateSourceNames.length === 1 ? '' : 's'} ${duplicateSourceNames
                .map((name) => `"${name}"`)
                .join(', ')}; repeated fields may be ambiguous in object rows.`
        );
    }

    const previewLimit = TABLE_PARSER_LIMITS.maxPreviewRows;
    const totalRows = input.data.length;
    const previewCount = Math.min(totalRows, previewLimit);
    const useLabelsAsRowKeys = duplicateLabels.length === 0 && fields.every((field) => !isDangerousTableKey(field.label));
    const fieldNameSet = new Set<string>();
    for (const field of fields) {
        for (const sourceKey of field.sourceKeys) {
            fieldNameSet.add(sourceKey);
        }
    }
    const stats: ColumnValueStats[] = fields.map(() => ({
        seenNonNull: 0,
        numeric: true,
        precisionLimited: false,
        unsafeInteger: false,
        nonFinite: false,
        nested: false,
        textTruncated: false
    }));
    const rows: Array<Record<string, unknown>> = [];

    for (let rowIndex = 0; rowIndex < previewCount; rowIndex += 1) {
        const rawRow = input.data[rowIndex];
        if (!isTableRecord(rawRow)) {
            return { ok: false, reason: 'data resource row must be an object' };
        }
        for (const key of Object.keys(rawRow)) {
            if (isDangerousTableKey(key)) {
                return { ok: false, reason: `data resource row contains dangerous key "${key}"` };
            }
            if (!fieldNameSet.has(key)) {
                return { ok: false, reason: `data resource row has unknown field "${key}"` };
            }
        }
        const row: Record<string, unknown> = {};
        for (let fieldIndex = 0; fieldIndex < fields.length; fieldIndex += 1) {
            const field = fields[fieldIndex];
            const matchingKey = field.sourceKeys.find((key) => Object.prototype.hasOwnProperty.call(rawRow, key));
            const rawValue = matchingKey !== undefined ? rawRow[matchingKey] : null;
            const normalized = normalizeTableCellValue(rawValue);
            if (!normalized.ok) {
                return {
                    ok: false,
                    reason: `data resource row ${rowIndex + 1} column "${field.label}" ${normalized.reason}`
                };
            }
            const cell = normalized.cell;
            const columnStats = stats[fieldIndex];
            if (!cell.isNull) {
                columnStats.seenNonNull += 1;
                if (!cell.safeNumber) {
                    columnStats.numeric = false;
                }
            }
            if (cell.precisionLimited) {
                columnStats.precisionLimited = true;
            }
            if (cell.unsafeInteger) {
                columnStats.unsafeInteger = true;
            }
            if (cell.nonFinite) {
                columnStats.nonFinite = true;
            }
            if (cell.nested) {
                columnStats.nested = true;
                addWarning('Nested object or array cells are represented as bounded JSON text.');
            }
            if (cell.textTruncated) {
                columnStats.textTruncated = true;
            }
            const rowKey = useLabelsAsRowKeys ? field.label : field.id;
            defineRowValue(row, rowKey, cell.value);
        }
        rows.push(row);
    }

    const columns: TableColumn[] = fields.map((field, index) => {
        const columnStats = stats[index];
        if (columnStats.unsafeInteger) {
            addWarning(
                `Column "${field.label}" contains integers outside the exact JavaScript safe integer range; exact values are unavailable and numeric sorting/charts are disabled for that column.`
            );
        }
        if (columnStats.nonFinite) {
            addWarning(
                `Column "${field.label}" contains non-finite numbers; values are shown as unavailable and numeric sorting/charts are disabled for that column.`
            );
        }
        if (columnStats.textTruncated) {
            addWarning(`Column "${field.label}" contains text longer than the bounded cell length; values were truncated.`);
        }
        const duplicateLabel = (labelCounts.get(field.label) ?? 0) > 1;
        const numeric = columnStats.numeric && columnStats.seenNonNull > 0 && !columnStats.precisionLimited;
        const numericUnavailableReason = columnStats.precisionLimited
            ? columnStats.unsafeInteger
                ? 'Contains integers outside the exact JavaScript safe integer range.'
                : 'Contains non-finite numbers.'
            : undefined;
        return {
            id: field.id,
            name: field.label,
            ...(field.type !== undefined ? { type: field.type } : {}),
            ...(field.extDtype !== undefined ? { extDtype: field.extDtype } : {}),
            ...(field.tz !== undefined ? { tz: field.tz } : {}),
            ...(field.constraints !== undefined ? { constraints: field.constraints } : {}),
            ...(field.ordered !== undefined ? { ordered: field.ordered } : {}),
            ...(field.isIndex ? { isIndex: true } : {}),
            ...(duplicateLabel ? { duplicateLabel: true } : {}),
            numeric,
            ...(columnStats.precisionLimited ? { precisionLimited: true } : {}),
            ...(numericUnavailableReason !== undefined ? { numericUnavailableReason } : {}),
            ...(columnStats.nested ? { nested: true } : {}),
            ...(columnStats.textTruncated ? { textTruncated: true } : {})
        };
    });
    if (totalRows > previewLimit) {
        addWarning(`Showing the first ${previewLimit} of ${totalRows} rows.`);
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
            warnings,
            totalColumns: fields.length,
            ...(primaryKey ? { primaryKey } : {}),
            ...(primaryKeyColumnIds ? { primaryKeyColumnIds } : {}),
            ...(pandasVersion ? { pandasVersion } : {}),
            source: {
                kind: 'data-resource',
                label: 'Notebook output (data resource)',
                ...(pandasVersion ? { producer: 'pandas', schemaVersion: pandasVersion } : {})
            }
        }
    };
}

export interface TableExportColumn {
    key: string;
    label?: string;
}

function csvCellText(value: unknown): string {
    if (value === null || value === undefined) {
        return '';
    }
    if (typeof value === 'number') {
        return Number.isFinite(value) ? String(value) : '';
    }
    if (typeof value === 'boolean') {
        return value ? 'true' : 'false';
    }
    if (typeof value === 'string') {
        return value;
    }
    try {
        const serialized = JSON.stringify(value);
        return typeof serialized === 'string' ? serialized : String(value);
    } catch {
        return String(value);
    }
}

const PLAIN_CSV_NUMERIC_LITERAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

function escapeCsvCell(value: unknown, spreadsheetSafe: boolean): string {
    let text = csvCellText(value);
    if (spreadsheetSafe && /^[=+\-@\t\r\n]/.test(text)) {
        const keepNumeric = (text.startsWith('-') || text.startsWith('+')) && PLAIN_CSV_NUMERIC_LITERAL.test(text);
        if (!keepNumeric) {
            text = `'${text}`;
        }
    }
    if (/[",\r\n]/.test(text)) {
        return `"${text.replace(/"/g, '""')}"`;
    }
    return text;
}

/**
 * Export rows as CSV. Spreadsheet-safe mode prefixes formula-leading text
 * unless it is a legitimate numeric literal (including negative numbers).
 */
export function serializeTableCsv(
    rows: ReadonlyArray<Record<string, unknown>>,
    columns: ReadonlyArray<TableExportColumn>,
    options: { spreadsheetSafe?: boolean } = {}
): string {
    const safe = options.spreadsheetSafe !== false;
    const header = columns.map((column) => escapeCsvCell(column.label ?? column.key, safe)).join(',');
    const body = rows.map((row) =>
        columns
            .map((column) => {
                const value = Object.prototype.hasOwnProperty.call(row, column.key)
                    ? row[column.key]
                    : column.label && Object.prototype.hasOwnProperty.call(row, column.label)
                      ? row[column.label]
                      : undefined;
                return escapeCsvCell(value, safe);
            })
            .join(',')
    );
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
        { id: 'chart-trace', name: 'trace', type: 'string' },
        { id: 'chart-x', name: 'x', type: 'number' },
        { id: 'chart-y', name: 'y', type: 'number' },
        { id: 'chart-sample', name: 'sample', type: 'integer' }
    ];
    const rows: Array<Record<string, unknown>> = [];
    const totalRows = chart.traces.reduce((total, trace) => total + trace.x.length, 0);
    const previewLimit = CHART_TABLE_LIMITS.maxTablePreviewRows;
    for (const trace of chart.traces) {
        for (let i = 0; i < trace.x.length && rows.length < previewLimit; i++) {
            rows.push({ trace: trace.name, x: trace.x[i], y: trace.y[i], sample: i });
        }
        if (rows.length >= previewLimit) {
            break;
        }
    }
    return {
        kind: 'table',
        columns,
        rows,
        totalRows,
        previewRows: rows.length,
        truncated: totalRows > rows.length,
        warnings: [],
        source: { kind: 'chart', label: 'Chart data table' }
    };
}
