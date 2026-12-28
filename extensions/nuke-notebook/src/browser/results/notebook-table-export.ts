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
 * Pure CSV export scope selection and callback projection for notebook tables.
 *
 * Export choices are derived only from data that actually exists: selected
 * cells, the current visible (filtered/sorted) rows, or all supplied preview
 * rows. Nothing here mutates the source table or view.
 */

import { serializeTableCsv, tableColumnKey } from './notebook-chart-table';
import type { ParsedTable, TableColumn } from './notebook-chart-table';

export type TableExportScope = 'selected' | 'visible' | 'all-supplied';

export interface TableExportSelection {
    readonly anchor: { readonly row: number; readonly column: number };
    readonly focus: { readonly row: number; readonly column: number };
}

export interface TableExportView {
    readonly columns: readonly TableColumn[];
    readonly rows: readonly Record<string, unknown>[];
}

export interface TableExportData {
    readonly columns: readonly TableColumn[];
    readonly rows: ReadonlyArray<Record<string, unknown>>;
}

export interface TableExportScopeOption {
    readonly value: TableExportScope;
    readonly label: string;
    readonly rowCount: number;
    readonly columnCount: number;
}

function normalizedSelectionBounds(
    selection: TableExportSelection,
    rowCount: number,
    columnCount: number
): { top: number; bottom: number; left: number; right: number } | undefined {
    if (rowCount <= 0 || columnCount <= 0) {
        return undefined;
    }
    const top = Math.max(0, Math.min(rowCount - 1, Math.min(selection.anchor.row, selection.focus.row)));
    const bottom = Math.max(0, Math.min(rowCount - 1, Math.max(selection.anchor.row, selection.focus.row)));
    const left = Math.max(0, Math.min(columnCount - 1, Math.min(selection.anchor.column, selection.focus.column)));
    const right = Math.max(0, Math.min(columnCount - 1, Math.max(selection.anchor.column, selection.focus.column)));
    return { top, bottom, left, right };
}

/** Resolve the exact rows and columns for one available export scope. */
export function selectTableExportData(
    table: ParsedTable,
    view: TableExportView,
    selection: TableExportSelection | undefined,
    scope: TableExportScope
): TableExportData | undefined {
    if (scope === 'all-supplied') {
        if (table.rows.length === 0 || table.columns.length === 0) {
            return undefined;
        }
        return { columns: table.columns, rows: table.rows };
    }
    if (scope === 'visible') {
        if (view.rows.length === 0 || view.columns.length === 0) {
            return undefined;
        }
        return { columns: view.columns, rows: view.rows };
    }
    if (!selection) {
        return undefined;
    }
    const bounds = normalizedSelectionBounds(selection, view.rows.length, view.columns.length);
    if (!bounds) {
        return undefined;
    }
    const columns = view.columns.slice(bounds.left, bounds.right + 1);
    const rows = view.rows.slice(bounds.top, bounds.bottom + 1);
    if (columns.length === 0 || rows.length === 0) {
        return undefined;
    }
    return { columns, rows };
}

/** List export choices only where each underlying data set exists. */
export function availableTableExportScopes(
    table: ParsedTable,
    view: TableExportView,
    selection: TableExportSelection | undefined
): TableExportScopeOption[] {
    const options: TableExportScopeOption[] = [];
    if (selection && view.rows.length > 0 && view.columns.length > 0) {
        const bounds = normalizedSelectionBounds(selection, view.rows.length, view.columns.length);
        if (bounds) {
            const rowCount = bounds.bottom - bounds.top + 1;
            const columnCount = bounds.right - bounds.left + 1;
            options.push({
                value: 'selected',
                label: `Selected cells (${rowCount}×${columnCount})`,
                rowCount,
                columnCount
            });
        }
    }
    if (view.rows.length > 0 && view.columns.length > 0) {
        options.push({
            value: 'visible',
            label: `Visible rows (${view.rows.length})`,
            rowCount: view.rows.length,
            columnCount: view.columns.length
        });
    }
    if (table.rows.length > 0 && table.columns.length > 0) {
        options.push({
            value: 'all-supplied',
            label: `All supplied rows (${table.rows.length})`,
            rowCount: table.rows.length,
            columnCount: table.columns.length
        });
    }
    return options;
}

export function resolveTableExportScope(
    options: readonly TableExportScopeOption[],
    preferred: TableExportScope
): TableExportScope | undefined {
    if (options.some((option) => option.value === preferred)) {
        return preferred;
    }
    return options[0]?.value;
}

/** Serialize one chosen export scope with stable column keys and readable labels. */
export function serializeTableExportCsv(data: TableExportData, options: { spreadsheetSafe?: boolean } = {}): string {
    const rows = data.rows.map((row) => {
        const projected: Record<string, unknown> = {};
        for (const column of data.columns) {
            const key = tableColumnKey(column);
            const value =
                column.id && Object.prototype.hasOwnProperty.call(row, column.id)
                    ? row[column.id]
                    : Object.prototype.hasOwnProperty.call(row, column.name)
                      ? row[column.name]
                      : null;
            Object.defineProperty(projected, key, {
                value,
                enumerable: true,
                writable: true,
                configurable: true
            });
        }
        return projected;
    });
    return serializeTableCsv(
        rows,
        data.columns.map((column) => ({ key: tableColumnKey(column), label: column.name })),
        options
    );
}

function uniqueCallbackLabels(columns: readonly TableColumn[]): string[] {
    const counts = new Map<string, number>();
    for (const column of columns) {
        counts.set(column.name, (counts.get(column.name) ?? 0) + 1);
    }
    const used = new Set<string>();
    const occurrences = new Map<string, number>();
    return columns.map((column) => {
        const count = counts.get(column.name) ?? 0;
        let label = column.name;
        if (count > 1) {
            const occurrence = (occurrences.get(column.name) ?? 0) + 1;
            occurrences.set(column.name, occurrence);
            if (occurrence > 1) {
                let candidate = `${column.name} (${occurrence})`;
                let suffix = occurrence;
                while (used.has(candidate)) {
                    suffix += 1;
                    candidate = `${column.name} (${suffix})`;
                }
                label = candidate;
            }
        }
        while (used.has(label)) {
            label = `${label} (2)`;
        }
        used.add(label);
        return label;
    });
}

function defineCallbackValue(row: Record<string, unknown>, key: string, value: unknown): void {
    Object.defineProperty(row, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true
    });
}

/**
 * Adapt export rows for host callbacks that address columns by `column.name`.
 * Unique labels stay exact; duplicate labels receive a deterministic suffix in
 * the callback copy only so no column or value is merged or lost.
 */
export function prepareTableCallbackExport(data: TableExportData): TableExportData {
    const labels = uniqueCallbackLabels(data.columns);
    const columns = data.columns.map((column, index) => ({ ...column, name: labels[index] }));
    const rows: Array<Record<string, unknown>> = [];
    for (const sourceRow of data.rows) {
        const row: Record<string, unknown> = {};
        for (let columnIndex = 0; columnIndex < data.columns.length; columnIndex += 1) {
            const column = data.columns[columnIndex];
            const key = tableColumnKey(column);
            const value = Object.prototype.hasOwnProperty.call(sourceRow, key)
                ? sourceRow[key]
                : Object.prototype.hasOwnProperty.call(sourceRow, column.name)
                  ? sourceRow[column.name]
                  : null;
            defineCallbackValue(row, labels[columnIndex], value);
        }
        rows.push(row);
    }
    return { columns, rows };
}
