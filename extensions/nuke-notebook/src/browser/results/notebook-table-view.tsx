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
 * Accessible preview table with stable sorting, preview-scope messaging,
 * range selection/copy and explicit CSV export.
 *
 * Search and sorting only operate on the bounded preview rows; the viewer
 * states this next to the table. Copy uses the guarded clipboard abstraction
 * and CSV export is an explicit host action that never modifies saved output.
 *
 * @module nuke-notebook/browser/results
 */

import * as React from '@theia/core/shared/react';
import type { ParsedTable, TableColumn } from './notebook-chart-table';
import {
    createTableCellSelection,
    formatTableCellDisplay,
    isTableCellSelected,
    moveTableSelection,
    prepareTableView,
    serializeTableSelection,
    writeClipboardText
} from './notebook-results-widget-model';
import type { TableSelection, TableSortDirection, TableViewOptions } from './notebook-results-widget-model';

export interface NotebookTableViewProps {
    readonly table: ParsedTable;
    readonly identityKey?: string;
    readonly caption?: string;
    readonly compact?: boolean;
    readonly onExportCsv?: (
        rows: readonly Record<string, unknown>[],
        columns: readonly TableColumn[],
        options: { spreadsheetSafe: boolean }
    ) => void | Promise<void>;
    readonly onNotice?: (message: string, kind: 'info' | 'warning') => void;
}

export function NotebookTableView(props: NotebookTableViewProps): React.ReactElement {
    const { table, identityKey, caption, onExportCsv, onNotice } = props;
    const [search, setSearch] = React.useState('');
    const [sortColumn, setSortColumn] = React.useState<string | undefined>(undefined);
    const [sortDirection, setSortDirection] = React.useState<TableSortDirection>('asc');
    const [selection, setSelection] = React.useState<TableSelection>(() => createTableCellSelection(0, 0));

    const options: TableViewOptions = {
        search,
        ...(sortColumn ? { sortColumn, sortDirection } : { sortDirection })
    };
    const view = React.useMemo(() => prepareTableView(table, options), [table, search, sortColumn, sortDirection]);
    const rowCount = view.rows.length;
    const columnCount = view.columns.length;
    const scopeId = React.useId();
    const summaryId = React.useId();

    React.useEffect(() => {
        setSelection((previous) => {
            const maxRow = Math.max(0, rowCount - 1);
            const maxColumn = Math.max(0, columnCount - 1);
            const clamp = (address: { row: number; column: number }) => ({
                row: Math.min(maxRow, Math.max(0, address.row)),
                column: Math.min(maxColumn, Math.max(0, address.column))
            });
            const anchor = clamp(previous.anchor);
            const focus = clamp(previous.focus);
            if (
                anchor.row === previous.anchor.row &&
                anchor.column === previous.anchor.column &&
                focus.row === previous.focus.row &&
                focus.column === previous.focus.column
            ) {
                return previous;
            }
            return { anchor, focus };
        });
    }, [rowCount, columnCount]);

    React.useEffect(() => {
        // Reset search/sort/selection when the table's source identity changes.
        setSearch('');
        setSortColumn(undefined);
        setSortDirection('asc');
        setSelection(createTableCellSelection(0, 0));
    }, [identityKey, table.columns.length, table.totalRows]);

    const toggleSort = (columnName: string): void => {
        if (sortColumn === columnName) {
            setSortDirection((direction) => (direction === 'asc' ? 'desc' : 'asc'));
        } else {
            setSortColumn(columnName);
            setSortDirection('asc');
        }
    };

    const copySelection = async (): Promise<void> => {
        if (rowCount === 0 || columnCount === 0) {
            onNotice?.('There are no table rows to copy.', 'warning');
            return;
        }
        const text = serializeTableSelection(view.columns, view.rows, selection);
        if (await writeClipboardText(text)) {
            onNotice?.('Copied selected table cells as tab-separated text.', 'info');
        } else {
            onNotice?.('The clipboard is unavailable; selected cells were not copied.', 'warning');
        }
    };

    const handleGridKeyDown = (event: React.KeyboardEvent<HTMLTableElement>): void => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c') {
            event.preventDefault();
            void copySelection();
            return;
        }
        const next = moveTableSelection(selection, rowCount, columnCount, event.key, event.shiftKey);
        if (next !== selection) {
            event.preventDefault();
            setSelection(next);
        }
    };

    const exportCsv = (spreadsheetSafe: boolean): void => {
        if (!onExportCsv) {
            return;
        }
        void Promise.resolve(onExportCsv(view.rows, view.columns, { spreadsheetSafe })).catch(() => {
            onNotice?.('The CSV export action failed.', 'warning');
        });
    };

    const summaryText = `${view.columns.length} columns, ${view.rows.length} visible rows. ${view.scopeMessage} Nulls sort last.`;

    return (
        <div className={`nuke-notebook-table-view${props.compact ? ' compact' : ''}`} data-identity={identityKey ?? ''}>
            <div className="nuke-notebook-table-toolbar">
                <label className="nuke-notebook-table-search">
                    <span>Search preview</span>
                    <input
                        type="search"
                        value={search}
                        placeholder="Filter preview rows"
                        aria-label="Search preview rows"
                        aria-describedby={scopeId}
                        onChange={(event) => setSearch(event.target.value)}
                    />
                </label>
                <div className="nuke-notebook-table-actions">
                    <button type="button" className="nuke-notebook-link-button" onClick={() => void copySelection()}>
                        Copy selection
                    </button>
                    {onExportCsv && (
                        <>
                            <button
                                type="button"
                                className="nuke-notebook-link-button"
                                onClick={() => exportCsv(false)}
                                disabled={view.rows.length === 0}
                            >
                                Export CSV (raw numeric)
                            </button>
                            <button
                                type="button"
                                className="nuke-notebook-link-button"
                                onClick={() => exportCsv(true)}
                                disabled={view.rows.length === 0}
                            >
                                Export CSV (spreadsheet-safe)
                            </button>
                        </>
                    )}
                </div>
            </div>
            <p id={scopeId} className="nuke-notebook-table-scope" role="status">
                {view.scopeMessage} {view.resultMessage}
            </p>
            <p id={summaryId} className="nuke-notebook-visually-hidden">
                {summaryText}
            </p>
            <div className="nuke-notebook-table-scroll">
                <table
                    className="nuke-notebook-table"
                    role="grid"
                    tabIndex={0}
                    aria-label={caption ?? 'Notebook output table'}
                    aria-describedby={`${scopeId} ${summaryId}`}
                    aria-rowcount={view.rows.length + 1}
                    aria-colcount={view.columns.length}
                    onKeyDown={handleGridKeyDown}
                >
                    <thead>
                        <tr>
                            {view.columns.map((column, columnIndex) => {
                                const sorted = sortColumn === column.name;
                                const ariaSort = sorted ? (sortDirection === 'desc' ? 'descending' : 'ascending') : 'none';
                                return (
                                    <th key={column.name} scope="col" aria-sort={ariaSort} role="columnheader">
                                        <button
                                            type="button"
                                            className="nuke-notebook-table-sort"
                                            onClick={() => toggleSort(column.name)}
                                            aria-label={`Sort by ${column.name}${sorted ? `, currently ${sortDirection}ending` : ''}`}
                                        >
                                            <span>{column.name}</span>
                                            <span className="nuke-notebook-table-sort-indicator" aria-hidden="true">
                                                {sorted ? (sortDirection === 'asc' ? '▲' : '▼') : '↕'}
                                            </span>
                                        </button>
                                    </th>
                                );
                            })}
                        </tr>
                    </thead>
                    <tbody>
                        {view.rows.length === 0 ? (
                            <tr>
                                <td colSpan={Math.max(1, view.columns.length)} className="nuke-notebook-table-empty">
                                    {view.search ? `No preview rows match "${view.search}".` : 'No preview rows are available.'}
                                </td>
                            </tr>
                        ) : (
                            view.rows.map((row, rowIndex) => (
                                <tr key={`row-${rowIndex}`} aria-rowindex={rowIndex + 2}>
                                    {view.columns.map((column, columnIndex) => {
                                        const value = row[column.name];
                                        const selected = isTableCellSelected(selection, rowIndex, columnIndex);
                                        const active = selection.focus.row === rowIndex && selection.focus.column === columnIndex;
                                        const isNull = value === null || value === undefined;
                                        return (
                                            <td
                                                key={column.name}
                                                role="gridcell"
                                                aria-selected={selected}
                                                aria-colindex={columnIndex + 1}
                                                className={`nuke-notebook-table-cell${selected ? ' selected' : ''}${active ? ' active' : ''}${isNull ? ' null' : ''}`}
                                                onClick={(event) => {
                                                    const grid = event.currentTarget.closest('table');
                                                    (grid as HTMLElement | null)?.focus();
                                                    const address = { row: rowIndex, column: columnIndex };
                                                    setSelection((previous) =>
                                                        event.shiftKey
                                                            ? { anchor: previous.anchor, focus: address }
                                                            : { anchor: address, focus: address }
                                                    );
                                                }}
                                            >
                                                {isNull ? <span aria-label="null">∅</span> : formatTableCellDisplay(value)}
                                            </td>
                                        );
                                    })}
                                </tr>
                            ))
                        )}
                    </tbody>
                </table>
            </div>
            <p className="nuke-notebook-table-hint">
                Arrow keys move the selection; hold Shift to extend a range; Ctrl/Cmd+C copies the selected cells as TSV.
            </p>
        </div>
    );
}
