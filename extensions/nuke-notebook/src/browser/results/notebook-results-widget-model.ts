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
 * Pure view-model helpers for the Notebook Results dock.
 *
 * Sorting, selection, chart sampling and export formatting stay deterministic
 * and testable without a DOM. Nothing here mutates saved notebook outputs.
 */

import {
    chartToTable,
    findTableColumn,
    isUnavailableTableCellValue,
    readTableCell,
    serializeTableCsv,
    tableColumnKey
} from './notebook-chart-table';
import type { ParsedChart, ParsedTable, TableColumn } from './notebook-chart-table';
import type { PinnedResult } from './notebook-results-pins';
import type { NotebookOutputRecord, ResultOutputProjection } from './notebook-results-service';
import { WIDGET_VIEW_MIME } from './notebook-passive-widget';
import { liveWidgetModelIdForRecord, liveWidgetToPassiveSummary } from './notebook-live-widget-model';
import { STDOUT_MIME, STDERR_MIME, ERROR_MIME } from '../../common/nuke-notebook-protocol';
import type { LiveWidgetState } from '../../common/nuke-notebook-protocol';

export const NOTEBOOK_RESULTS_WIDGET_ID = 'nuke-notebook-results';
export const NOTEBOOK_RESULTS_WIDGET_LABEL = 'Notebook Results';

/**
 * Mirror current live widget state as read-only passive projections for the
 * Results dock. Saved outputs and pins are never mutated; unmatched outputs
 * keep their original projection.
 */
export function mirrorLiveWidgetOutputs(
    outputs: readonly NotebookOutputRecord[],
    liveModels: readonly LiveWidgetState[]
): readonly NotebookOutputRecord[] {
    if (liveModels.length === 0) {
        return outputs;
    }
    const byModelId = new Map(liveModels.map((widget) => [widget.modelId, widget]));
    let changed = false;
    const mirrored = outputs.map((output) => {
        const modelId = liveWidgetModelIdForRecord(output);
        const widget = modelId ? byModelId.get(modelId) : undefined;
        if (!widget) {
            return output;
        }
        changed = true;
        return {
            ...output,
            projection: {
                kind: 'widget',
                mime: WIDGET_VIEW_MIME,
                widget: liveWidgetToPassiveSummary(widget),
                displayTruncated: false,
                outputLimited: false
            } satisfies ResultOutputProjection
        };
    });
    return changed ? mirrored : outputs;
}

export type NotebookResultsTab = 'live' | 'pins' | 'compare';

export const CHART_RENDER_LIMITS = {
    maxRenderedSamplesPerTrace: 600,
    maxRenderedSamplesTotal: 2_000,
    maxHeatmapRows: 48,
    maxHeatmapColumns: 48,
    maxSampleInspectorEntries: 2_000
} as const;

/** Human-readable output kind used in quick picks and summaries. */
export function describeOutputKind(projection: ResultOutputProjection): string {
    switch (projection.kind) {
        case 'chart': {
            const traces = projection.chart.traces.length;
            if (projection.chart.heatmap && traces === 0) {
                return 'Heatmap';
            }
            return `Chart · ${traces} series`;
        }
        case 'table':
            return `Table · ${projection.table.previewRows} of ${projection.table.totalRows} rows`;
        case 'text':
            return 'Text';
        case 'markdown':
            return 'Markdown (inert)';
        case 'json':
            return 'JSON';
        case 'image':
            return `Image · ${projection.width}×${projection.height}`;
        case 'animation':
            return `Animation · ${projection.animation.frameCount} frames`;
        case 'plotly':
            return projection.figure.is3d
                ? '3D figure · Plotly'
                : projection.figure.hasFrames
                  ? `Animated figure · ${projection.figure.frameCount} frames`
                  : 'Figure · Plotly';
        case 'mesh':
            return `3D mesh · ${projection.mesh.vertexCount} vertices`;
        case 'widget':
            return `Saved widget · disconnected (${projection.widget.modelName})`;
        case 'placeholder':
            return `Placeholder · ${projection.reason}`;
    }
}

/** Presentation only. Use the selected projection even when text/plain came first in the bundle. */
export function resultRowContent(projection: ResultOutputProjection): { icon: string; title: string; detail: string } {
    switch (projection.kind) {
        case 'plotly': {
            const figure = projection.figure;
            const type = figure.is3d ? '3D figure' : figure.hasFrames ? 'Animated figure' : 'Plotly figure';
            const count = figure.hasFrames ? figure.frameCount : figure.traceCount;
            const isAssembly = figure.title === 'CadQuery' && figure.is3d && figure.data.every((trace) => trace.type === 'mesh3d');
            const unit = figure.hasFrames ? 'frame' : isAssembly ? 'part' : 'trace';
            const detail = `${count} ${unit}${count === 1 ? '' : 's'}`;
            return {
                icon: figure.is3d ? 'package' : 'graph',
                title: figure.title || type,
                detail: figure.title ? `${type} · ${detail}` : detail
            };
        }
        case 'chart':
            return {
                icon: 'graph-line',
                title: projection.chart.title || (projection.chart.heatmap ? 'Heatmap' : 'Chart'),
                detail: projection.chart.heatmap
                    ? `${projection.chart.heatmap.z.length} × ${projection.chart.heatmap.z[0]?.length ?? 0} grid`
                    : `${projection.chart.traces.length} series`
            };
        case 'mesh':
            return {
                icon: 'package',
                title: projection.mesh.name || '3D mesh',
                detail: `${projection.mesh.triangleCount} triangles`
            };
        case 'text':
        case 'markdown':
        case 'json': {
            const preview = boundText(projection.text.slice(0, 160), 100);
            if (projection.kind === 'json') return { icon: 'json', title: 'JSON', detail: preview };
            if (projection.kind === 'markdown') return { icon: 'markdown', title: 'Markdown', detail: preview };
            if (projection.mime === ERROR_MIME) return { icon: 'error', title: 'Error', detail: preview };
            if (projection.mime === STDERR_MIME) return { icon: 'terminal', title: 'Standard error', detail: preview };
            if (projection.mime === STDOUT_MIME) return { icon: 'terminal', title: 'Standard output', detail: preview };
            return { icon: 'symbol-string', title: 'Text', detail: preview };
        }
        case 'widget':
            return { icon: 'settings-gear', title: projection.widget.modelName, detail: projection.widget.description || 'Widget' };
        case 'placeholder':
            return { icon: 'info', title: 'Preview unavailable', detail: boundText(projection.message, 100) };
        case 'animation':
            return { icon: 'play-circle', title: 'Animation', detail: `${projection.animation.frameCount} frames` };
        case 'image':
            return { icon: 'file-media', title: 'Image', detail: `${projection.width} × ${projection.height} px` };
        case 'table':
            return { icon: 'table', title: 'Table', detail: `${projection.table.previewRows} of ${projection.table.totalRows} rows` };
    }
}

function boundText(text: string, maxLength: number): string {
    const singleLine = text.replace(/\s+/g, ' ').trim();
    return singleLine.length > maxLength ? `${singleLine.slice(0, Math.max(0, maxLength - 3))}...` : singleLine;
}

/** Bounded one-line detail for output pickers. */
export function describeProjectionDetail(projection: ResultOutputProjection): string {
    switch (projection.kind) {
        case 'chart': {
            const parts: string[] = [];
            if (projection.chart.title) {
                parts.push(boundText(projection.chart.title, 80));
            }
            if (projection.chart.heatmap && projection.chart.traces.length === 0) {
                parts.push(`${projection.chart.heatmap.z.length}×${projection.chart.heatmap.z[0]?.length ?? 0} heatmap`);
            } else {
                parts.push(projection.chart.traces.map((trace) => boundText(trace.name, 28)).join(', '));
            }
            if (projection.chart.xTitle || projection.chart.yTitle) {
                parts.push(`${projection.chart.xTitle ?? 'x'} / ${projection.chart.yTitle ?? 'y'}`);
            }
            if (projection.chart.shortened) {
                parts.push('data shortened');
            }
            return boundText(parts.join(' · '), 200);
        }
        case 'table':
            return boundText(
                `${projection.table.columns.map((column) => column.name).join(', ')} · ${projection.table.previewRows} preview rows`,
                200
            );
        case 'text':
        case 'markdown':
        case 'json':
            return boundText(projection.text, 200);
        case 'image':
            return `PNG/JPEG · ${projection.width}×${projection.height} · ${projection.byteLength} bytes`;
        case 'animation':
            return boundText(
                `${projection.animation.mime} · ${projection.animation.width}×${projection.animation.height} · ${projection.animation.frameCount} frames · ${(projection.animation.totalDurationMs / 1000).toFixed(3)} s`,
                200
            );
        case 'plotly':
            return boundText(
                `${projection.figure.is3d ? '3D ' : ''}${projection.figure.hasFrames ? `${projection.figure.frameCount}-frame ` : ''}Plotly figure · ${projection.figure.traceCount} traces · ${projection.figure.summaryLines.slice(0, 2).join(' · ')}`,
                200
            );
        case 'mesh':
            return boundText(
                `${projection.mesh.vertexCount} vertices · ${projection.mesh.triangleCount} triangles · ${projection.mesh.fields.length} scalar fields`,
                200
            );
        case 'widget':
            return boundText(
                `${projection.widget.modelName} · saved state only (disconnected) · ${projection.widget.description || 'no description'}`,
                200
            );
        case 'placeholder':
            return boundText(projection.message, 200);
    }
}

function noticeResultNoun(projection: ResultOutputProjection, isError = false): string {
    switch (projection.kind) {
        case 'chart': {
            const title = projection.chart.title?.trim();
            if (title) {
                return `"${boundText(title.replace(/"/g, "'"), 72)}" chart`;
            }
            return projection.chart.heatmap && projection.chart.traces.length === 0 ? 'heatmap' : 'chart';
        }
        case 'table':
            return 'table';
        case 'image':
            return 'image';
        case 'animation':
            return 'animation';
        case 'plotly':
            return projection.figure.is3d ? '3D figure' : projection.figure.hasFrames ? 'animated figure' : 'figure';
        case 'mesh':
            return '3D mesh';
        case 'widget':
            return 'saved widget summary';
        case 'text':
        case 'markdown':
            return isError ? 'error output' : 'text output';
        case 'json':
            return 'JSON output';
        case 'placeholder':
            return 'output';
    }
}

/** Friendly, MIME-free description for pin and result notifications. */
export function describeResultForNotice(
    projection: ResultOutputProjection,
    cellLabel: string | undefined,
    options: { readonly error?: boolean } = {}
): string {
    const noun = noticeResultNoun(projection, options.error === true);
    const cell = typeof cellLabel === 'string' ? boundText(cellLabel.replace(/^(Cell \d+) \(.+\)$/, '$1'), 48) : '';
    return cell ? `${noun} from ${cell}` : noun;
}

/** Friendly notification description derived from one live output record. */
export function describeOutputForNotice(output: NotebookOutputRecord): string {
    const mime = output.primaryMime.toLowerCase();
    const isError = output.outputType === 'error' || mime.endsWith('.error');
    return describeResultForNotice(output.projection, output.cellLabel, { error: isError });
}

function cellLabelFromPin(pin: PinnedResult): string | undefined {
    const first = pin.label
        .split('·', 1)[0]
        ?.trim()
        .replace(/^(Cell \d+) \(.+\)$/, '$1');
    return first && first.length <= 80 ? first : undefined;
}

/** Friendly notification description for a pin, using its projection when available. */
export function describePinForNotice(pin: PinnedResult, projection?: ResultOutputProjection): string {
    const cell = cellLabelFromPin(pin);
    if (projection) {
        return describeResultForNotice(projection, cell);
    }
    return cell ? `pinned result from ${cell}` : 'pinned result';
}

export function describeOutputRecord(output: NotebookOutputRecord): string {
    const mime = output.primaryMime.length > 48 ? `${output.primaryMime.slice(0, 45)}...` : output.primaryMime;
    return `${output.cellLabel} · ${output.runLabel ?? 'Saved output'} · ${describeOutputKind(output.projection)} · ${mime}`;
}

export function describeOutputRecordDetail(output: NotebookOutputRecord): string {
    const mimeList = output.mimeTypes.length > 0 ? output.mimeTypes.join(', ') : 'unknown MIME';
    const detail = describeProjectionDetail(output.projection);
    return boundText(`Cell handle ${output.cellHandle} · ${mimeList}${detail ? ` · ${detail}` : ''}`, 240);
}

// ---------------------------------------------------------------------------
// Table sorting, filtering and selection
// ---------------------------------------------------------------------------

export type TableSortDirection = 'asc' | 'desc';

export interface TableViewOptions {
    readonly search?: string;
    readonly sortColumn?: string;
    readonly sortDirection?: TableSortDirection;
}

export interface TableViewModel {
    readonly columns: readonly TableColumn[];
    readonly rows: readonly Record<string, unknown>[];
    readonly totalRows: number;
    readonly previewRows: number;
    readonly visibleRows: number;
    readonly previewOnly: boolean;
    readonly scopeMessage: string;
    readonly resultMessage: string;
    readonly filterScopeMessage: string;
    readonly visibleRangeMessage: string;
    readonly sortColumn?: string;
    readonly sortColumnLabel?: string;
    readonly sortDirection?: TableSortDirection;
    readonly search: string;
}

/** Format a value for display/copy/CSV without losing numeric precision. */
export function formatCellValue(value: unknown): string {
    if (value === null || value === undefined) {
        return '';
    }
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) {
            return '';
        }
        return String(value);
    }
    if (typeof value === 'boolean') {
        return value ? 'true' : 'false';
    }
    if (typeof value === 'string') {
        return value;
    }
    if (typeof value === 'bigint') {
        return value.toString();
    }
    try {
        const serialized = JSON.stringify(value);
        return typeof serialized === 'string' ? serialized : String(value);
    } catch {
        return String(value);
    }
}

/** Format a value for the grid; null stays visibly distinct from an empty string. */
export function formatTableCellDisplay(value: unknown): string {
    if (value === null || value === undefined) {
        return '∅';
    }
    const text = formatCellValue(value);
    return text.length > 512 ? `${text.slice(0, 509)}...` : text;
}

function compareCellValues(left: unknown, right: unknown, direction: TableSortDirection): number {
    const leftNull = left === null || left === undefined;
    const rightNull = right === null || right === undefined;
    if (leftNull || rightNull) {
        if (leftNull && rightNull) {
            return 0;
        }
        // Nulls stay last in both directions so readers can scan complete data first.
        return leftNull ? 1 : -1;
    }
    let comparison: number;
    if (typeof left === 'number' && typeof right === 'number') {
        comparison = left === right ? 0 : left < right ? -1 : 1;
    } else if (typeof left === 'boolean' && typeof right === 'boolean') {
        comparison = left === right ? 0 : left ? 1 : -1;
    } else {
        comparison = String(left).localeCompare(String(right), undefined, { numeric: true, sensitivity: 'base' });
    }
    if (comparison === 0) {
        return 0;
    }
    return direction === 'desc' ? -comparison : comparison;
}

/** Filter and stably sort the bounded table preview; never changes the source rows. */
export function prepareTableView(table: ParsedTable, options: TableViewOptions = {}): TableViewModel {
    const columns = table.columns.map((column) => ({ ...column }));
    const search = (options.search ?? '').trim();
    const needle = search.toLowerCase();
    const indexed = table.rows.map((row, index) => ({ row, index }));
    const filtered = needle
        ? indexed.filter(({ row }) => columns.some((column) => formatCellValue(readTableCell(row, column)).toLowerCase().includes(needle)))
        : indexed;
    const requestedSortColumn = findTableColumn(columns, options.sortColumn);
    const sortableColumn = requestedSortColumn && !requestedSortColumn.precisionLimited ? requestedSortColumn : undefined;
    const sortColumn = sortableColumn ? tableColumnKey(sortableColumn) : undefined;
    const sortDirection: TableSortDirection = options.sortDirection === 'desc' ? 'desc' : 'asc';
    const sorted =
        sortableColumn !== undefined
            ? [...filtered].sort((left, right) => {
                  const comparison = compareCellValues(
                      readTableCell(left.row, sortableColumn),
                      readTableCell(right.row, sortableColumn),
                      sortDirection
                  );
                  return comparison !== 0 ? comparison : left.index - right.index;
              })
            : filtered;
    const previewRows = table.rows.length;
    const previewOnly = table.truncated || table.totalRows > previewRows;
    const scopeMessage = previewOnly
        ? `Showing the first ${previewRows} of ${table.totalRows} rows. Search and sort cover the preview rows only.`
        : `Search and sort cover all ${table.totalRows} ${table.totalRows === 1 ? 'row' : 'rows'}.`;
    const resultMessage = needle
        ? `${sorted.length} of ${previewRows} preview ${previewRows === 1 ? 'row matches' : 'rows match'} "${boundText(search, 80)}".`
        : `${sorted.length} ${sorted.length === 1 ? 'row' : 'rows'} shown.`;
    const rowWord = previewRows === 1 ? 'row' : 'rows';
    const filterScopeMessage = needle
        ? `Filter searched only the ${previewRows} supplied preview ${rowWord}; omitted rows were not searched.`
        : `Filtering is off; search and sort apply only to the ${previewRows} supplied preview ${rowWord}.`;
    const visibleRangeMessage =
        sorted.length === 0
            ? `Showing rows 0 of ${previewRows} supplied preview ${rowWord}.`
            : `Showing rows 1-${sorted.length} of ${previewRows} supplied preview ${rowWord}.`;
    return {
        columns,
        rows: sorted.map((entry) => ({ ...entry.row })),
        totalRows: table.totalRows,
        previewRows,
        visibleRows: sorted.length,
        previewOnly,
        scopeMessage,
        resultMessage,
        filterScopeMessage,
        visibleRangeMessage,
        ...(sortColumn ? { sortColumn, sortColumnLabel: sortableColumn?.name } : {}),
        sortDirection,
        search
    };
}

export interface TableCellAddress {
    readonly row: number;
    readonly column: number;
}

export interface TableSelection {
    readonly anchor: TableCellAddress;
    readonly focus: TableCellAddress;
}

export interface NormalizedTableSelection {
    readonly top: number;
    readonly bottom: number;
    readonly left: number;
    readonly right: number;
}

export function createTableCellSelection(row = 0, column = 0): TableSelection {
    return { anchor: { row, column }, focus: { row, column } };
}

export function normalizeTableSelection(selection: TableSelection): NormalizedTableSelection {
    return {
        top: Math.min(selection.anchor.row, selection.focus.row),
        bottom: Math.max(selection.anchor.row, selection.focus.row),
        left: Math.min(selection.anchor.column, selection.focus.column),
        right: Math.max(selection.anchor.column, selection.focus.column)
    };
}

export function isTableCellSelected(selection: TableSelection | undefined, row: number, column: number): boolean {
    if (!selection) {
        return false;
    }
    const normalized = normalizeTableSelection(selection);
    return row >= normalized.top && row <= normalized.bottom && column >= normalized.left && column <= normalized.right;
}

export function clampTableCellAddress(address: TableCellAddress, rowCount: number, columnCount: number): TableCellAddress {
    const maxRow = Math.max(0, rowCount - 1);
    const maxColumn = Math.max(0, columnCount - 1);
    return {
        row: Math.min(maxRow, Math.max(0, address.row)),
        column: Math.min(maxColumn, Math.max(0, address.column))
    };
}

/** Keyboard navigation for the table grid; Shift extends the selection. */
export function moveTableSelection(
    selection: TableSelection,
    rowCount: number,
    columnCount: number,
    key: string,
    extend: boolean
): TableSelection {
    if (rowCount <= 0 || columnCount <= 0) {
        return selection;
    }
    const focus = { ...selection.focus };
    switch (key) {
        case 'ArrowUp':
            focus.row -= 1;
            break;
        case 'ArrowDown':
            focus.row += 1;
            break;
        case 'ArrowLeft':
            focus.column -= 1;
            break;
        case 'ArrowRight':
            focus.column += 1;
            break;
        case 'Home':
            focus.column = 0;
            break;
        case 'End':
            focus.column = columnCount - 1;
            break;
        case 'PageUp':
            focus.row -= 10;
            break;
        case 'PageDown':
            focus.row += 10;
            break;
        default:
            return selection;
    }
    const clamped = clampTableCellAddress(focus, rowCount, columnCount);
    return extend ? { anchor: selection.anchor, focus: clamped } : { anchor: clamped, focus: clamped };
}

export type TableGridKeyResolution =
    | { readonly handled: false }
    | { readonly handled: true; readonly action: 'copy' }
    | { readonly handled: true; readonly action: 'clear'; readonly selection: undefined }
    | { readonly handled: true; readonly action: 'activate'; readonly address?: TableCellAddress }
    | { readonly handled: true; readonly action: 'move'; readonly selection: TableSelection };

export interface TableGridKeyInput {
    readonly key: string;
    readonly shiftKey?: boolean;
    readonly ctrlKey?: boolean;
    readonly metaKey?: boolean;
    readonly selection?: TableSelection;
    readonly rowCount: number;
    readonly columnCount: number;
}

const TABLE_NAVIGATION_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']);

/** Pure grid key handling: navigation, range extension, Escape, Return and copy. */
export function resolveTableGridKey(input: TableGridKeyInput): TableGridKeyResolution {
    if ((input.ctrlKey === true || input.metaKey === true) && input.key.toLowerCase() === 'c') {
        return { handled: true, action: 'copy' };
    }
    if (input.key === 'Escape') {
        return { handled: true, action: 'clear', selection: undefined };
    }
    if (input.key === 'Enter' || input.key === 'Return') {
        if (!input.selection || input.rowCount <= 0 || input.columnCount <= 0) {
            return { handled: false };
        }
        return { handled: true, action: 'activate', address: input.selection.focus };
    }
    if (!TABLE_NAVIGATION_KEYS.has(input.key) || input.rowCount <= 0 || input.columnCount <= 0) {
        return { handled: false };
    }
    const base = input.selection ?? createTableCellSelection(0, 0);
    const selection = moveTableSelection(base, input.rowCount, input.columnCount, input.key, input.shiftKey === true);
    return { handled: true, action: 'move', selection };
}

export interface TableActiveCellDetail {
    readonly row: number;
    readonly column: number;
    readonly rowNumber: number;
    readonly columnNumber: number;
    readonly columnId: string;
    readonly columnLabel: string;
    readonly value: unknown;
    readonly valueText: string;
    readonly displayText: string;
    readonly isNull: boolean;
    readonly unavailable: boolean;
}

/** Full-value detail for the focused cell, used for accessibility and optional callbacks. */
export function describeActiveTableCell(
    columns: readonly TableColumn[],
    rows: ReadonlyArray<Record<string, unknown>>,
    selection: TableSelection | undefined
): TableActiveCellDetail | undefined {
    if (!selection) {
        return undefined;
    }
    const row = rows[selection.focus.row];
    const column = columns[selection.focus.column];
    if (!row || !column) {
        return undefined;
    }
    const value = readTableCell(row, column);
    const isNull = value === null || value === undefined;
    const unavailable = isUnavailableTableCellValue(value);
    const valueText = isNull ? 'null (missing)' : unavailable ? String(value) : formatCellValue(value);
    return {
        row: selection.focus.row,
        column: selection.focus.column,
        rowNumber: selection.focus.row + 1,
        columnNumber: selection.focus.column + 1,
        columnId: tableColumnKey(column),
        columnLabel: column.name,
        value,
        valueText,
        displayText: isNull ? '∅' : formatTableCellDisplay(value),
        isNull,
        unavailable
    };
}

function defineProjectedValue(row: Record<string, unknown>, key: string, value: unknown): void {
    Object.defineProperty(row, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true
    });
}

function projectRowsForCsv(rows: ReadonlyArray<Record<string, unknown>>, columns: readonly TableColumn[]): Array<Record<string, unknown>> {
    return rows.map((row) => {
        const projected: Record<string, unknown> = {};
        for (const column of columns) {
            defineProjectedValue(projected, tableColumnKey(column), readTableCell(row, column));
        }
        return projected;
    });
}

/** Serialize a rectangular cell selection as TSV for clipboard copy. */
export function serializeTableSelection(
    columns: readonly TableColumn[],
    rows: ReadonlyArray<Record<string, unknown>>,
    selection: TableSelection
): string {
    const normalized = normalizeTableSelection(selection);
    const lines: string[] = [];
    for (let rowIndex = normalized.top; rowIndex <= Math.min(normalized.bottom, rows.length - 1); rowIndex += 1) {
        const cells: string[] = [];
        for (let columnIndex = normalized.left; columnIndex <= Math.min(normalized.right, columns.length - 1); columnIndex += 1) {
            cells.push(formatCellValue(readTableCell(rows[rowIndex], columns[columnIndex])).replace(/\t/g, ' ').replace(/\r?\n/g, ' '));
        }
        lines.push(cells.join('\t'));
    }
    return lines.join('\n');
}

export function serializeTableSelectionCsv(
    columns: readonly TableColumn[],
    rows: ReadonlyArray<Record<string, unknown>>,
    selection: TableSelection,
    options: { spreadsheetSafe?: boolean } = {}
): string {
    const normalized = normalizeTableSelection(selection);
    const selectedColumns = columns.slice(normalized.left, Math.min(normalized.right + 1, columns.length));
    const selectedRows = rows.slice(normalized.top, Math.min(normalized.bottom + 1, rows.length));
    return serializeTableCsv(
        projectRowsForCsv(selectedRows, selectedColumns),
        selectedColumns.map((column) => ({ key: tableColumnKey(column), label: column.name })),
        options
    );
}

/** Guarded clipboard write for browsers and tests. */
export async function writeClipboardText(
    text: string,
    navigatorLike?: { readonly clipboard?: { writeText?(value: string): Promise<void> } }
): Promise<boolean> {
    const candidate = navigatorLike ?? (typeof globalThis !== 'undefined' ? (globalThis as { navigator?: unknown }).navigator : undefined);
    const clipboard =
        candidate && typeof candidate === 'object' ? (candidate as { clipboard?: { writeText?: unknown } }).clipboard : undefined;
    if (!clipboard || typeof clipboard.writeText !== 'function') {
        return false;
    }
    try {
        await clipboard.writeText(text);
        return true;
    } catch {
        return false;
    }
}

// ---------------------------------------------------------------------------
// Chart sampling, ticks and summaries
// ---------------------------------------------------------------------------

export interface ChartTraceView {
    readonly traceIndex: number;
    readonly name: string;
    readonly type: 'scatter' | 'bar' | 'line';
    readonly mode: string;
    readonly dash: string;
    readonly x: ReadonlyArray<number | string | null>;
    readonly y: ReadonlyArray<number | null>;
    readonly originalCount: number;
    readonly sampled: boolean;
    readonly numericX: boolean;
}

export interface HeatmapView {
    readonly x: ReadonlyArray<number | string>;
    readonly y: ReadonlyArray<number | string>;
    readonly z: ReadonlyArray<ReadonlyArray<number | null>>;
    readonly sampledRows: boolean;
    readonly sampledColumns: boolean;
}

export interface ChartViewData {
    readonly chart: ParsedChart;
    readonly traces: readonly ChartTraceView[];
    readonly heatmap?: HeatmapView;
    readonly dashPatterns: readonly string[];
    readonly summary: string;
    readonly sampled: boolean;
    readonly shortened: boolean;
    readonly warnings: readonly string[];
}

export const CHART_DASH_PATTERNS: readonly string[] = ['', '7 4', '2 3', '10 3 2 3', '4 2 1 2', '12 4'];

export function sampleIndices(length: number, maxSamples: number): number[] {
    if (length <= 0 || maxSamples <= 0) {
        return [];
    }
    if (length <= maxSamples) {
        return Array.from({ length }, (_value, index) => index);
    }
    const indices: number[] = [];
    const step = (length - 1) / (maxSamples - 1);
    let previous = -1;
    for (let i = 0; i < maxSamples; i += 1) {
        const index = Math.min(length - 1, Math.round(i * step));
        if (index !== previous) {
            indices.push(index);
            previous = index;
        }
    }
    return indices;
}

function parseTraceMode(type: 'scatter' | 'bar', mode: string | undefined): string {
    if (type === 'bar') {
        return 'bar';
    }
    const normalized = (mode ?? '').toLowerCase();
    if (!normalized) {
        return 'lines';
    }
    if (normalized.includes('lines') && normalized.includes('markers')) {
        return 'lines+markers';
    }
    if (normalized.includes('markers')) {
        return 'markers';
    }
    return 'lines';
}

/** Build bounded chart drawing data with explicit sampling metadata. */
export function buildChartViewData(chart: ParsedChart): ChartViewData {
    let sampled = false;
    const perTraceBudget = Math.max(
        1,
        Math.min(
            CHART_RENDER_LIMITS.maxRenderedSamplesPerTrace,
            Math.floor(CHART_RENDER_LIMITS.maxRenderedSamplesTotal / Math.max(1, chart.traces.length))
        )
    );
    const traces: ChartTraceView[] = chart.traces.map((trace, traceIndex) => {
        const indices = sampleIndices(trace.x.length, perTraceBudget);
        const traceSampled = indices.length < trace.x.length;
        if (traceSampled) {
            sampled = true;
        }
        const x: Array<number | string | null> = [];
        const y: Array<number | null> = [];
        for (const index of indices) {
            x.push(trace.x[index] ?? null);
            y.push(typeof trace.y[index] === 'number' && Number.isFinite(trace.y[index]) ? trace.y[index] : null);
        }
        const mode = parseTraceMode(trace.type, trace.mode);
        return {
            traceIndex,
            name: trace.name,
            type: trace.type === 'bar' ? 'bar' : mode === 'lines' ? 'line' : 'scatter',
            mode,
            dash: CHART_DASH_PATTERNS[traceIndex % CHART_DASH_PATTERNS.length],
            x,
            y,
            originalCount: trace.x.length,
            sampled: traceSampled,
            numericX: trace.numericX
        };
    });
    let heatmap: HeatmapView | undefined;
    if (chart.heatmap) {
        const rows = chart.heatmap.z;
        const rowCount = rows.length;
        const columnCount = rows[0]?.length ?? 0;
        const rowIndices = sampleIndices(rowCount, CHART_RENDER_LIMITS.maxHeatmapRows);
        const columnIndices = sampleIndices(columnCount, CHART_RENDER_LIMITS.maxHeatmapColumns);
        const sampledRows = rowIndices.length < rowCount;
        const sampledColumns = columnIndices.length < columnCount;
        if (sampledRows || sampledColumns) {
            sampled = true;
        }
        heatmap = {
            x: columnIndices.map((index) => chart.heatmap?.x[index] ?? ''),
            y: rowIndices.map((index) => chart.heatmap?.y[index] ?? ''),
            z: rowIndices.map((rowIndex) => columnIndices.map((columnIndex) => rows[rowIndex]?.[columnIndex] ?? null)),
            sampledRows,
            sampledColumns
        };
    }
    const kindLabel =
        chart.heatmap && chart.traces.length === 0 ? 'Heatmap' : chart.traces.some((trace) => trace.type === 'bar') ? 'Bar chart' : 'Chart';
    const parts = [`${kindLabel}`, `${chart.traces.length} series`];
    if (chart.heatmap) {
        parts.push(`${chart.heatmap.z.length}×${chart.heatmap.z[0]?.length ?? 0} heatmap`);
    }
    const samples = chart.traces.reduce((total, trace) => total + trace.x.length, 0);
    parts.push(`${samples} samples`);
    if (sampled) {
        parts.push('drawing sampled');
    }
    if (chart.shortened) {
        parts.push('parsed data shortened');
    }
    if (chart.warnings.length > 0) {
        parts.push(`${chart.warnings.length} warning${chart.warnings.length === 1 ? '' : 's'}`);
    }
    return {
        chart,
        traces,
        ...(heatmap ? { heatmap } : {}),
        dashPatterns: CHART_DASH_PATTERNS,
        summary: parts.join(' · '),
        sampled,
        shortened: chart.shortened,
        warnings: [...chart.warnings]
    };
}

export interface ChartSampleEntry {
    readonly traceIndex: number;
    readonly traceName: string;
    readonly sampleIndex: number;
    readonly x: number | string | null;
    readonly y: number | null;
}

/** Aggregate bounded samples for keyboard inspection. */
export function collectChartSamples(view: ChartViewData): ChartSampleEntry[] {
    const samples: ChartSampleEntry[] = [];
    for (const trace of view.traces) {
        for (let index = 0; index < trace.x.length; index += 1) {
            if (samples.length >= CHART_RENDER_LIMITS.maxSampleInspectorEntries) {
                return samples;
            }
            samples.push({
                traceIndex: trace.traceIndex,
                traceName: trace.name,
                sampleIndex: index,
                x: trace.x[index] ?? null,
                y: trace.y[index] ?? null
            });
        }
    }
    return samples;
}

export function formatSampleEntry(sample: ChartSampleEntry | undefined): string {
    if (!sample) {
        return 'No sample selected.';
    }
    const y = sample.y === null ? '∅' : String(sample.y);
    return `${sample.traceName} sample ${sample.sampleIndex + 1}: x=${String(sample.x ?? '∅')}, y=${y}`;
}

function niceStep(rawStep: number): number {
    if (!Number.isFinite(rawStep) || rawStep <= 0) {
        return 1;
    }
    const exponent = Math.floor(Math.log10(rawStep));
    const fraction = rawStep / Math.pow(10, exponent);
    let niceFraction: number;
    if (fraction <= 1) {
        niceFraction = 1;
    } else if (fraction <= 2) {
        niceFraction = 2;
    } else if (fraction <= 5) {
        niceFraction = 5;
    } else {
        niceFraction = 10;
    }
    return niceFraction * Math.pow(10, exponent);
}

export function computeLinearTicks(min: number, max: number, targetCount = 5): number[] {
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
        return [0, 1];
    }
    if (min === max) {
        return [min];
    }
    const span = max - min;
    const step = niceStep(span / Math.max(1, targetCount));
    const start = Math.ceil(min / step) * step;
    const ticks: number[] = [];
    for (let value = start; value <= max + step * 1e-9 && ticks.length < 32; value += step) {
        ticks.push(Math.abs(value) < step * 1e-9 ? 0 : Number(value.toPrecision(12)));
    }
    return ticks.length > 0 ? ticks : [min, max];
}

export function computeLogTicks(min: number, max: number): number[] {
    if (!Number.isFinite(min) || !Number.isFinite(max) || min <= 0 || max <= 0) {
        return [];
    }
    if (min === max) {
        return [min];
    }
    const startExponent = Math.floor(Math.log10(min));
    const endExponent = Math.ceil(Math.log10(max));
    const decades: number[] = [];
    for (let exponent = startExponent; exponent <= endExponent && decades.length < 24; exponent += 1) {
        const value = Math.pow(10, exponent);
        if (value >= min * 0.999999 && value <= max * 1.000001) {
            decades.push(value);
        }
    }
    if (decades.length > 0) {
        return decades;
    }
    // Zoomed ranges between powers of ten contain no 10^k tick. Use bounded
    // log minor ticks (2..9 x 10^k) so both axes keep readable labels.
    const minor: number[] = [];
    for (let exponent = startExponent - 1; exponent <= endExponent && minor.length < 8; exponent += 1) {
        const base = Math.pow(10, exponent);
        for (let digit = 2; digit <= 9 && minor.length < 8; digit += 1) {
            const value = Number((digit * base).toPrecision(12));
            if (value >= min * 0.999999 && value <= max * 1.000001) {
                minor.push(value);
            }
        }
    }
    if (minor.length >= 2) {
        return minor;
    }
    // Very narrow ranges (for example 1.1..1.3) fall between minor ticks too;
    // fall back to evenly stepped positive data-space ticks.
    const linear = computeLinearTicks(min, max, 5).filter((value) => value > 0 && value >= min * 0.999999 && value <= max * 1.000001);
    if (linear.length > 0) {
        return linear;
    }
    return [min, max];
}

export function formatChartTick(value: number): string {
    if (!Number.isFinite(value)) {
        return '';
    }
    const absolute = Math.abs(value);
    if (absolute !== 0 && (absolute >= 10_000 || absolute < 0.001)) {
        return value.toExponential(2);
    }
    const rounded = Number(value.toPrecision(6));
    return String(rounded);
}

// ---------------------------------------------------------------------------
// Export helpers
// ---------------------------------------------------------------------------

export function tableForProjectionExport(projection: ResultOutputProjection): ParsedTable | undefined {
    if (projection.kind === 'table') {
        return projection.table;
    }
    if (projection.kind === 'chart') {
        return chartToTable(projection.chart);
    }
    return undefined;
}

/** Explicit CSV export from a projection; returns undefined when no tabular data exists. */
export function serializeProjectionCsv(
    projection: ResultOutputProjection,
    options: { spreadsheetSafe?: boolean } = {}
): string | undefined {
    const table = tableForProjectionExport(projection);
    if (!table) {
        return undefined;
    }
    return serializeTableCsv(
        projectRowsForCsv(table.rows, table.columns),
        table.columns.map((column) => ({ key: tableColumnKey(column), label: column.name })),
        { spreadsheetSafe: options.spreadsheetSafe !== false }
    );
}

export function buildPinCsv(pin: PickedPinView, options: { spreadsheetSafe?: boolean } = {}): string | undefined {
    return serializeProjectionCsv(pin.projection, options);
}

export interface PickedPinView {
    readonly pin: PinnedResult;
    readonly projection: ResultOutputProjection;
}

/** Explicit JSON export of one frozen pin, including bounded display metadata and canonical data. */
export function serializePinJson(pin: PinnedResult, projection: ResultOutputProjection): string {
    const payload = {
        schemaVersion: 1,
        pinId: pin.pinId,
        label: pin.label,
        pinnedAt: new Date(pin.pinnedAt).toISOString(),
        source: pin.source,
        targetDisplayName: pin.targetDisplayName,
        runLabel: pin.runLabel,
        mime: pin.mime,
        field: pin.field,
        axes: pin.axes,
        units: pin.units,
        quantity: pin.quantity,
        normalization: pin.normalization,
        score: pin.score,
        region: pin.region,
        coordinateGrid: pin.coordinateGrid,
        binEdges: pin.binEdges,
        detached: pin.detached,
        projectionKind: projection.kind,
        data: pin.data
    };
    return `${JSON.stringify(payload, null, 2)}\n`;
}

export function formatPinnedAt(timestamp: number): string {
    if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) {
        return 'unknown time';
    }
    try {
        return new Date(timestamp).toISOString();
    } catch {
        return String(timestamp);
    }
}

export function formatPinSource(pin: PinnedResult): string {
    const cell = `Cell handle ${pin.source.cellHandle}${pin.source.cellId ? ' (' + pin.source.cellId + ')' : ''}`;
    return `${cell} · output ${pin.source.outputId}`;
}

/** Stable key for a pin or current-output reference used by compare pickers. */
export function resultRefKey(
    ref:
        | { readonly kind: 'pin'; readonly pinId: string }
        | { readonly kind: 'output'; readonly documentKey: string; readonly cellHandle: number; readonly outputId: string }
): string {
    return ref.kind === 'pin' ? `pin:${ref.pinId}` : `output:${ref.documentKey}:${ref.cellHandle}:${ref.outputId}`;
}

export function formatAxes(axes: { readonly x?: string; readonly y?: string } | undefined): string {
    if (!axes) {
        return '';
    }
    const parts: string[] = [];
    if (axes.x) {
        parts.push(`x: ${axes.x}`);
    }
    if (axes.y) {
        parts.push(`y: ${axes.y}`);
    }
    return parts.join(' · ');
}
