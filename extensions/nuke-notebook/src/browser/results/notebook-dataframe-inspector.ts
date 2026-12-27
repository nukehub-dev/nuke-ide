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
 * Pure projection from an already-validated live-kernel variable detail snapshot
 * to a bounded table model. It reads only structured table/array detail DTOs;
 * it never parses output text, evaluates expressions, or mutates inspection
 * state. Live variable snapshots carry explicit captured-at, source and stale
 * metadata so they cannot be mistaken for frozen saved outputs.
 */

import type { InspectedVariableDetail } from '../../common/nuke-notebook-protocol';
import {
    CHART_TABLE_LIMITS,
    createTableColumnIds,
    isDangerousTableKey,
    NON_FINITE_NUMBER_CELL_TEXT,
    UNSAFE_INTEGER_CELL_TEXT
} from './notebook-chart-table';
import type { ParsedTable, TableColumn, TableSnapshotMetadata } from './notebook-chart-table';

export interface VariableTableSnapshotContext {
    readonly inspectedAt: number;
    readonly stale?: boolean;
    readonly staleReason?: string;
    readonly snapshotSequence?: number;
    readonly targetDisplayName?: string;
    readonly generation?: number;
}

export type VariableTableProjection = { ok: true; table: ParsedTable } | { ok: false; reason: string };

type MatrixCell = string | number | boolean | null;

const DEFAULT_STALE_REASON = 'The kernel session, target or notebook changed after this variable snapshot was captured.';

function defineRowValue(row: Record<string, unknown>, key: string, value: unknown): void {
    Object.defineProperty(row, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true
    });
}

function boundedStaleReason(reason: unknown): string | undefined {
    if (typeof reason !== 'string') {
        return undefined;
    }
    const trimmed = reason.trim();
    if (!trimmed) {
        return undefined;
    }
    return trimmed.length > 240 ? `${trimmed.slice(0, 237)}...` : trimmed;
}

function snapshotMetadata(
    detail: InspectedVariableDetail,
    context: VariableTableSnapshotContext
): { ok: true; snapshot: TableSnapshotMetadata } | { ok: false; reason: string } {
    if (typeof context.inspectedAt !== 'number' || !Number.isFinite(context.inspectedAt) || context.inspectedAt < 0) {
        return { ok: false, reason: 'A valid variable snapshot timestamp is required.' };
    }
    if (typeof detail.name !== 'string' || detail.name.length === 0) {
        return { ok: false, reason: 'The variable detail is missing a variable name.' };
    }
    const stale = context.stale === true;
    const staleReason = stale ? (boundedStaleReason(context.staleReason) ?? DEFAULT_STALE_REASON) : undefined;
    const typeName = typeof detail.typeName === 'string' && detail.typeName.length > 0 ? detail.typeName : undefined;
    const sourceLabel = `Live kernel variable snapshot: ${detail.name}${typeName ? ` (${typeName})` : ''}`;
    return {
        ok: true,
        snapshot: {
            kind: 'live-variable',
            live: true,
            variableName: detail.name,
            ...(typeName ? { typeName } : {}),
            capturedAt: context.inspectedAt,
            stale,
            ...(staleReason ? { staleReason } : {}),
            ...(typeof context.snapshotSequence === 'number' && Number.isInteger(context.snapshotSequence) && context.snapshotSequence >= 0
                ? { snapshotSequence: context.snapshotSequence }
                : {}),
            ...(typeof context.targetDisplayName === 'string' && context.targetDisplayName.trim().length > 0
                ? { targetDisplayName: context.targetDisplayName.trim().slice(0, 120) }
                : {}),
            sourceLabel
        }
    };
}

function normalizeMatrixCell(
    value: unknown
): { ok: true; value: MatrixCell; precisionLimited: boolean; nonFinite: boolean; unsafeInteger: boolean } | { ok: false; reason: string } {
    if (value === null || value === undefined) {
        return { ok: true, value: null, precisionLimited: false, nonFinite: false, unsafeInteger: false };
    }
    if (typeof value === 'string' || typeof value === 'boolean') {
        return { ok: true, value, precisionLimited: false, nonFinite: false, unsafeInteger: false };
    }
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) {
            return {
                ok: true,
                value: NON_FINITE_NUMBER_CELL_TEXT,
                precisionLimited: true,
                nonFinite: true,
                unsafeInteger: false
            };
        }
        if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
            return {
                ok: true,
                value: UNSAFE_INTEGER_CELL_TEXT,
                precisionLimited: true,
                nonFinite: false,
                unsafeInteger: true
            };
        }
        return { ok: true, value, precisionLimited: false, nonFinite: false, unsafeInteger: false };
    }
    return { ok: false, reason: 'contains an unsupported cell value type' };
}

function inferColumnType(values: readonly MatrixCell[], extDtype?: string): string | undefined {
    const present = values.filter((value) => value !== null);
    if (present.length === 0) {
        return extDtype;
    }
    if (present.every((value) => typeof value === 'number')) {
        return values.some((value) => typeof value === 'number' && !Number.isInteger(value)) ? 'number' : 'integer';
    }
    if (present.every((value) => typeof value === 'boolean')) {
        return 'boolean';
    }
    if (present.every((value) => typeof value === 'string')) {
        return 'string';
    }
    if (extDtype) {
        return extDtype;
    }
    return 'any';
}

function buildMatrixTable(
    detail: InspectedVariableDetail,
    snapshot: TableSnapshotMetadata,
    labels: readonly string[],
    rowValues: ReadonlyArray<ReadonlyArray<unknown>>,
    options: {
        readonly totalRows: number;
        readonly totalColumns: number;
        readonly indexColumn?: boolean;
        readonly extDtype?: string;
        readonly previewTruncated?: boolean;
        readonly missingRowReason: string;
        readonly missingColumnReason: string;
    }
): VariableTableProjection {
    if (labels.length > CHART_TABLE_LIMITS.maxTableColumns) {
        return { ok: false, reason: `The variable snapshot supplies more than ${CHART_TABLE_LIMITS.maxTableColumns} columns.` };
    }
    if (labels.some((label) => isDangerousTableKey(label))) {
        return { ok: false, reason: 'The variable snapshot contains a column label that is not allowed.' };
    }
    const previewLimit = CHART_TABLE_LIMITS.maxTablePreviewRows;
    const previewRows = Math.min(rowValues.length, previewLimit);
    const duplicateLabels = labels.length !== new Set(labels).size;
    const useLabelsAsKeys =
        !duplicateLabels && labels.every((label) => !isDangerousTableKey(label) && label.length > 0) && !labels.includes('');
    const ids = createTableColumnIds(labels);
    const warnings: string[] = [];
    const warningSet = new Set<string>();
    const addWarning = (message: string): void => {
        if (!warningSet.has(message)) {
            warningSet.add(message);
            warnings.push(message);
        }
    };
    if (duplicateLabels) {
        addWarning('Duplicate column labels are kept as separate columns with stable IDs.');
    }
    const matrix: MatrixCell[][] = [];
    const precision = labels.map(() => false);
    const nonFinite = labels.map(() => false);
    const unsafeInteger = labels.map(() => false);
    for (let rowIndex = 0; rowIndex < previewRows; rowIndex += 1) {
        const sourceRow = rowValues[rowIndex];
        if (!Array.isArray(sourceRow) || sourceRow.length !== labels.length) {
            return { ok: false, reason: `The variable snapshot row ${rowIndex + 1} does not match the column count.` };
        }
        const row: MatrixCell[] = [];
        for (let columnIndex = 0; columnIndex < labels.length; columnIndex += 1) {
            const normalized = normalizeMatrixCell(sourceRow[columnIndex]);
            if (!normalized.ok) {
                return {
                    ok: false,
                    reason: `The variable snapshot row ${rowIndex + 1} column "${labels[columnIndex]}" ${normalized.reason}`
                };
            }
            row.push(normalized.value);
            if (normalized.precisionLimited) {
                precision[columnIndex] = true;
            }
            if (normalized.nonFinite) {
                nonFinite[columnIndex] = true;
            }
            if (normalized.unsafeInteger) {
                unsafeInteger[columnIndex] = true;
            }
        }
        matrix.push(row);
    }
    const columns: TableColumn[] = labels.map((label, columnIndex) => {
        const values = matrix.map((row) => row[columnIndex]);
        const nonNull = values.filter((value) => value !== null);
        const allNumeric =
            nonNull.length > 0 && !precision[columnIndex] && nonNull.every((value) => typeof value === 'number' && Number.isFinite(value));
        if (unsafeInteger[columnIndex]) {
            addWarning(
                `Column "${label}" contains integers outside the exact JavaScript safe integer range; values are unavailable and numeric sorting/charts are disabled for that column.`
            );
        }
        if (nonFinite[columnIndex]) {
            addWarning(`Column "${label}" contains non-finite numbers; values are unavailable and numeric sorting/charts are disabled.`);
        }
        const isIndex = options.indexColumn === true && columnIndex === 0;
        const type = inferColumnType(values, options.extDtype);
        const extDtype = !isIndex && options.extDtype ? { extDtype: options.extDtype } : {};
        return {
            id: ids[columnIndex],
            name: label,
            ...(type ? { type } : {}),
            ...extDtype,
            ...(isIndex ? { isIndex: true } : {}),
            ...(labels.filter((entry) => entry === label).length > 1 ? { duplicateLabel: true } : {}),
            numeric: allNumeric,
            ...(precision[columnIndex]
                ? {
                      precisionLimited: true,
                      numericUnavailableReason: unsafeInteger[columnIndex]
                          ? 'Contains integers outside the exact JavaScript safe integer range.'
                          : 'Contains non-finite numbers.'
                  }
                : {})
        };
    });
    const rows: Array<Record<string, unknown>> = [];
    for (let rowIndex = 0; rowIndex < matrix.length; rowIndex += 1) {
        const row: Record<string, unknown> = {};
        for (let columnIndex = 0; columnIndex < columns.length; columnIndex += 1) {
            const key = useLabelsAsKeys ? labels[columnIndex] : ids[columnIndex];
            defineRowValue(row, key, matrix[rowIndex][columnIndex]);
        }
        rows.push(row);
    }
    const previewTruncated =
        options.previewTruncated === true ||
        options.totalRows > previewRows ||
        options.totalColumns > labels.length ||
        rowValues.length > previewRows;
    if (options.totalRows > previewRows) {
        addWarning(options.missingRowReason);
    }
    if (options.totalColumns > labels.length) {
        addWarning(options.missingColumnReason);
    }
    if (options.previewTruncated === true && options.totalRows <= previewRows && options.totalColumns <= labels.length) {
        addWarning('The variable snapshot preview is truncated by the inspection bounds.');
    }
    return {
        ok: true,
        table: {
            kind: 'table',
            columns,
            rows,
            totalRows: options.totalRows,
            previewRows: rows.length,
            truncated: previewTruncated,
            warnings,
            totalColumns: options.totalColumns,
            ...(options.indexColumn === true && labels.length > 0 ? { primaryKey: [labels[0]], primaryKeyColumnIds: [ids[0]] } : {}),
            source: {
                kind: 'live-variable-snapshot',
                label: snapshot.sourceLabel,
                snapshot
            },
            snapshot
        }
    };
}

function tableDetailProjection(detail: InspectedVariableDetail, snapshot: TableSnapshotMetadata): VariableTableProjection {
    if (!Array.isArray(detail.columns) || !Array.isArray(detail.rows)) {
        return { ok: false, reason: 'The variable table snapshot is missing columns or rows.' };
    }
    const labels = detail.columns as unknown[];
    if (labels.some((label) => typeof label !== 'string')) {
        return { ok: false, reason: 'The variable table snapshot columns must be strings.' };
    }
    const rows = detail.rows as unknown[];
    if (labels.length > CHART_TABLE_LIMITS.maxTableColumns) {
        return { ok: false, reason: `The variable snapshot supplies more than ${CHART_TABLE_LIMITS.maxTableColumns} columns.` };
    }
    const totalRows =
        typeof detail.totalRows === 'number' && Number.isInteger(detail.totalRows) && detail.totalRows >= 0
            ? detail.totalRows
            : rows.length;
    const totalColumns =
        typeof detail.totalColumns === 'number' && Number.isInteger(detail.totalColumns) && detail.totalColumns >= 0
            ? detail.totalColumns
            : labels.length;
    if (totalRows < Math.min(rows.length, CHART_TABLE_LIMITS.maxTablePreviewRows) || totalColumns < labels.length) {
        return { ok: false, reason: 'The variable table snapshot dimensions are inconsistent with its supplied preview.' };
    }
    if (rows.some((row) => !Array.isArray(row))) {
        return { ok: false, reason: 'The variable table snapshot rows must be arrays.' };
    }
    return buildMatrixTable(detail, snapshot, labels as string[], rows as unknown[][], {
        totalRows,
        totalColumns,
        previewTruncated: detail.truncated === true,
        missingRowReason: `The snapshot preview supplies ${Math.min(rows.length, CHART_TABLE_LIMITS.maxTablePreviewRows)} of ${totalRows} rows; omitted rows are not available.`,
        missingColumnReason: `The snapshot preview supplies ${labels.length} of ${totalColumns} columns; omitted columns are not available.`
    });
}

function arrayDetailProjection(detail: InspectedVariableDetail, snapshot: TableSnapshotMetadata): VariableTableProjection {
    const shape = detail.shape;
    if (shape !== undefined) {
        if (
            !Array.isArray(shape) ||
            shape.length === 0 ||
            shape.length > 2 ||
            shape.some((dim) => typeof dim !== 'number' || !Number.isInteger(dim) || dim < 0)
        ) {
            return { ok: false, reason: 'Only bounded one-dimensional or two-dimensional array snapshots can be inspected as a table.' };
        }
    }
    if (detail.values !== undefined) {
        if (!Array.isArray(detail.values)) {
            return { ok: false, reason: 'The variable array snapshot has invalid values.' };
        }
        if (shape && shape.length === 2 && shape[1] !== 1) {
            return { ok: false, reason: 'The variable array snapshot shape does not match its supplied values.' };
        }
        const values = detail.values as unknown[];
        const totalRows = shape?.[0] ?? values.length;
        if (totalRows < Math.min(values.length, CHART_TABLE_LIMITS.maxTablePreviewRows)) {
            return { ok: false, reason: 'The variable array snapshot shape does not match its supplied values.' };
        }
        const rows = values.slice(0, CHART_TABLE_LIMITS.maxTablePreviewRows).map((value, index) => [index, value]);
        return buildMatrixTable(detail, snapshot, ['index', 'value'], rows, {
            totalRows,
            totalColumns: 2,
            indexColumn: true,
            ...(detail.dtype ? { extDtype: detail.dtype } : {}),
            previewTruncated: detail.truncated === true,
            missingRowReason: `The snapshot preview supplies ${Math.min(values.length, CHART_TABLE_LIMITS.maxTablePreviewRows)} of ${totalRows} values; omitted values are not available.`,
            missingColumnReason: 'The snapshot preview supplies the value column only.'
        });
    }
    if (detail.grid !== undefined) {
        if (!Array.isArray(detail.grid)) {
            return { ok: false, reason: 'The variable array snapshot has an invalid grid.' };
        }
        const grid = detail.grid as unknown[];
        const rowCount = grid.length;
        let columnCount = shape && shape.length === 2 ? shape[1] : 0;
        if (rowCount > 0) {
            if (!Array.isArray(grid[0])) {
                return { ok: false, reason: 'The variable array snapshot rows must be arrays.' };
            }
            columnCount = (grid[0] as unknown[]).length;
            for (const row of grid) {
                if (!Array.isArray(row) || row.length !== columnCount) {
                    return { ok: false, reason: 'The variable array snapshot grid must be rectangular.' };
                }
            }
        }
        if (columnCount > CHART_TABLE_LIMITS.maxTableColumns) {
            return { ok: false, reason: `The variable array snapshot supplies more than ${CHART_TABLE_LIMITS.maxTableColumns} columns.` };
        }
        const totalRows = shape?.[0] ?? rowCount;
        const totalColumns = shape?.[1] ?? columnCount;
        if (totalRows < Math.min(rowCount, CHART_TABLE_LIMITS.maxTablePreviewRows) || totalColumns < columnCount) {
            return { ok: false, reason: 'The variable array snapshot shape does not match its supplied grid.' };
        }
        const labels = Array.from({ length: columnCount }, (_value, index) => String(index));
        return buildMatrixTable(detail, snapshot, labels, grid.slice(0, CHART_TABLE_LIMITS.maxTablePreviewRows) as unknown[][], {
            totalRows,
            totalColumns,
            ...(detail.dtype ? { extDtype: detail.dtype } : {}),
            previewTruncated: detail.truncated === true,
            missingRowReason: `The snapshot preview supplies ${Math.min(rowCount, CHART_TABLE_LIMITS.maxTablePreviewRows)} of ${totalRows} rows; omitted rows are not available.`,
            missingColumnReason: `The snapshot preview supplies ${columnCount} of ${totalColumns} columns; omitted columns are not available.`
        });
    }
    return { ok: false, reason: 'The variable array snapshot has no bounded values preview.' };
}

/** True only for validated table/array detail DTOs that can produce a bounded table. */
export function canInspectVariableAsTable(detail: InspectedVariableDetail | undefined): boolean {
    if (!detail || (detail.kind !== 'table' && detail.kind !== 'array')) {
        return false;
    }
    if (detail.kind === 'table') {
        return Array.isArray(detail.columns) && Array.isArray(detail.rows) && detail.columns.length <= CHART_TABLE_LIMITS.maxTableColumns;
    }
    return Array.isArray(detail.values) || Array.isArray(detail.grid);
}

/**
 * Project a validated live-kernel variable detail into a bounded ParsedTable.
 * Only structured table/array detail DTO fields are read; output text or repr
 * strings are never parsed or evaluated.
 */
export function inspectedVariableDetailToTable(
    detail: InspectedVariableDetail,
    context: VariableTableSnapshotContext
): VariableTableProjection {
    if (!detail || (detail.kind !== 'table' && detail.kind !== 'array')) {
        return { ok: false, reason: 'Only validated table or array variable details can be inspected as a table.' };
    }
    const snapshot = snapshotMetadata(detail, context);
    if (!snapshot.ok) {
        return snapshot;
    }
    if (detail.kind === 'table') {
        return tableDetailProjection(detail, snapshot.snapshot);
    }
    return arrayDetailProjection(detail, snapshot.snapshot);
}

export const projectInspectedVariableToTable = inspectedVariableDetailToTable;
