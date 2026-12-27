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
 * Pure source/scope and explicit preview-plot helpers for table projections.
 *
 * Plot requests are built only after the caller chooses numeric x and y
 * columns. They use only supplied preview rows, skip incomplete pairs with an
 * explicit count, and always carry a preview-based marker instead of inventing
 * missing rows or silently claiming a complete chart.
 */

import { findTableColumn, isUnavailableTableCellValue, readTableCell, tableColumnKey } from './notebook-chart-table';
import type { ParsedTable, TableColumn, TableSourceMetadata, TableSourceKind } from './notebook-chart-table';

export function formatTableSnapshotTimestamp(timestamp: number): string {
    if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) {
        return 'unknown time';
    }
    const date = new Date(timestamp);
    if (Number.isNaN(date.getTime())) {
        return 'unknown time';
    }
    const iso = date.toISOString();
    return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

export interface TableSourcePresentation {
    readonly kind: TableSourceKind;
    readonly label: string;
    readonly badge: string;
    readonly liveSnapshot: boolean;
    readonly stale: boolean;
    readonly staleReason?: string;
    readonly capturedAt?: number;
    readonly capturedAtLabel?: string;
    readonly targetDisplayName?: string;
    readonly statusNote?: string;
}

export function describeTableSource(table: ParsedTable, sourceOverride?: string): TableSourcePresentation {
    const source: TableSourceMetadata | undefined = table.source;
    if (table.snapshot?.live === true || source?.snapshot?.live === true) {
        const snapshot = table.snapshot ?? source?.snapshot;
        if (snapshot) {
            const label = sourceOverride ?? source?.label ?? snapshot.sourceLabel;
            return {
                kind: 'live-variable-snapshot',
                label,
                badge: 'Live kernel variable snapshot · not a saved output',
                liveSnapshot: true,
                stale: snapshot.stale,
                ...(snapshot.staleReason ? { staleReason: snapshot.staleReason } : {}),
                capturedAt: snapshot.capturedAt,
                capturedAtLabel: formatTableSnapshotTimestamp(snapshot.capturedAt),
                ...(snapshot.targetDisplayName ? { targetDisplayName: snapshot.targetDisplayName } : {}),
                ...(snapshot.stale
                    ? { statusNote: snapshot.staleReason ?? 'This live variable snapshot is stale; refresh the variable inspection.' }
                    : {})
            };
        }
    }
    const kind = source?.kind ?? 'table';
    const label = sourceOverride ?? source?.label ?? 'Table data';
    if (kind === 'data-resource' || kind === 'chart' || kind === 'comparison') {
        return {
            kind,
            label,
            badge: kind === 'chart' ? 'Chart data' : 'Notebook output',
            liveSnapshot: false,
            stale: false
        };
    }
    return {
        kind,
        label,
        badge: 'Table preview',
        liveSnapshot: false,
        stale: false
    };
}

/** Concise dimensions and known preview counts for the inline table summary. */
export function describeTableSummary(table: ParsedTable, view?: { readonly visibleRows: number }): string {
    const totalColumns = table.totalColumns ?? table.columns.length;
    const totalRows = table.totalRows;
    const previewRows = table.previewRows;
    const columnWord = totalColumns === 1 ? 'column' : 'columns';
    const rowWord = previewRows === 1 ? 'row' : 'rows';
    const previewOnly = table.truncated || totalRows > previewRows;
    const parts = [`${totalRows} ${totalRows === 1 ? 'row' : 'rows'} × ${totalColumns} ${columnWord}`];
    if (previewOnly) {
        parts.push(`showing ${previewRows} supplied preview ${rowWord}`);
    } else {
        parts.push(`${previewRows} supplied ${rowWord}`);
    }
    if (view && view.visibleRows !== previewRows) {
        parts.push(`${view.visibleRows} visible`);
    }
    return parts.join(' · ');
}

export interface TablePlotColumnOption {
    readonly id: string;
    readonly label: string;
    readonly numeric: true;
}

export function isTableColumnNumericEligible(table: ParsedTable, column: TableColumn): boolean {
    if (column.precisionLimited) {
        return false;
    }
    if (column.numeric === true) {
        return true;
    }
    if (column.numeric === false) {
        return false;
    }
    let seen = false;
    for (const row of table.rows) {
        const value = readTableCell(row, column);
        if (value === null || value === undefined) {
            continue;
        }
        if (typeof value !== 'number' || !Number.isFinite(value) || isUnavailableTableCellValue(value)) {
            return false;
        }
        seen = true;
    }
    return seen;
}

export function getTablePlotColumns(table: ParsedTable): TablePlotColumnOption[] {
    return table.columns
        .filter((column) => isTableColumnNumericEligible(table, column))
        .map((column) => ({
            id: tableColumnKey(column),
            label: column.name,
            numeric: true
        }));
}

export interface TablePreviewPlotRequest {
    readonly xColumnId: string;
    readonly yColumnId: string;
    readonly xLabel: string;
    readonly yLabel: string;
    readonly xValues: readonly number[];
    readonly yValues: readonly number[];
    readonly rowIndices: readonly number[];
    readonly pointCount: number;
    readonly previewBased: true;
    readonly truncated: boolean;
    readonly suppliedRows: number;
    readonly totalRows: number;
    readonly omittedRows: number;
    readonly scopeNote: string;
    readonly warnings: readonly string[];
    readonly source?: TableSourceMetadata;
}

export type TablePreviewPlotResult = { ok: true; plot: TablePreviewPlotRequest } | { ok: false; reason: string };

/** Build an explicit preview-based plot from two chosen numeric columns. */
export function buildTablePreviewPlot(
    table: ParsedTable,
    options: { readonly xColumn: string; readonly yColumn: string }
): TablePreviewPlotResult {
    const xColumn = findTableColumn(table.columns, options.xColumn);
    if (!xColumn) {
        return { ok: false, reason: 'The selected x column is not present in this table.' };
    }
    const yColumn = findTableColumn(table.columns, options.yColumn);
    if (!yColumn) {
        return { ok: false, reason: 'The selected y column is not present in this table.' };
    }
    if (tableColumnKey(xColumn) === tableColumnKey(yColumn)) {
        return { ok: false, reason: 'Choose two different columns for the preview plot.' };
    }
    if (!isTableColumnNumericEligible(table, xColumn)) {
        return {
            ok: false,
            reason: xColumn.precisionLimited
                ? `Column "${xColumn.name}" has unavailable numeric precision and cannot be plotted.`
                : `Column "${xColumn.name}" is not numeric.`
        };
    }
    if (!isTableColumnNumericEligible(table, yColumn)) {
        return {
            ok: false,
            reason: yColumn.precisionLimited
                ? `Column "${yColumn.name}" has unavailable numeric precision and cannot be plotted.`
                : `Column "${yColumn.name}" is not numeric.`
        };
    }
    if (table.rows.length === 0) {
        return { ok: false, reason: 'The table has no supplied preview rows to plot.' };
    }
    const xValues: number[] = [];
    const yValues: number[] = [];
    const rowIndices: number[] = [];
    let omittedRows = 0;
    for (let rowIndex = 0; rowIndex < table.rows.length; rowIndex += 1) {
        const row = table.rows[rowIndex];
        const xValue = readTableCell(row, xColumn);
        const yValue = readTableCell(row, yColumn);
        if (
            typeof xValue !== 'number' ||
            !Number.isFinite(xValue) ||
            typeof yValue !== 'number' ||
            !Number.isFinite(yValue) ||
            isUnavailableTableCellValue(xValue) ||
            isUnavailableTableCellValue(yValue)
        ) {
            omittedRows += 1;
            continue;
        }
        xValues.push(xValue);
        yValues.push(yValue);
        rowIndices.push(rowIndex);
    }
    if (xValues.length !== yValues.length) {
        return { ok: false, reason: 'The selected x and y columns do not have matching lengths.' };
    }
    if (xValues.length === 0) {
        return { ok: false, reason: 'No supplied rows contain numeric x and y values for the selected columns.' };
    }
    const previewBased = true;
    const truncated = table.truncated || table.totalRows > table.previewRows;
    const suppliedRows = table.rows.length;
    const rowWord = suppliedRows === 1 ? 'row' : 'rows';
    const scopeNote = truncated
        ? `Preview-based chart from ${suppliedRows} supplied preview ${rowWord} (${table.previewRows} of ${table.totalRows} known rows); sorting/filtering are not applied and omitted rows are never synthesized.`
        : `Preview-based chart from ${suppliedRows} supplied preview ${rowWord}; sorting/filtering are not applied and omitted row pairs are never synthesized.`;
    const warnings: string[] = ['Preview-based chart uses only supplied preview rows.'];
    if (truncated) {
        warnings.push(`Showing preview rows only (${table.previewRows} of ${table.totalRows}).`);
    }
    if (omittedRows > 0) {
        warnings.push(
            `Skipped ${omittedRows} of ${suppliedRows} supplied ${rowWord} with missing or non-numeric x/y values; no rows were invented.`
        );
    }
    return {
        ok: true,
        plot: {
            xColumnId: tableColumnKey(xColumn),
            yColumnId: tableColumnKey(yColumn),
            xLabel: xColumn.name,
            yLabel: yColumn.name,
            xValues,
            yValues,
            rowIndices,
            pointCount: xValues.length,
            previewBased,
            truncated,
            suppliedRows,
            totalRows: table.totalRows,
            omittedRows,
            scopeNote,
            warnings,
            ...(table.source ? { source: table.source } : {})
        }
    };
}
