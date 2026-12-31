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
 * range selection/copy, explicit scoped CSV export and explicit preview plots.
 *
 * Search and sorting only operate on the bounded supplied preview rows; the
 * viewer states this next to the table. Copy uses the guarded clipboard
 * abstraction and CSV export is an explicit host action that never modifies
 * saved output, kernel state or serialized MIME. Live variable snapshots carry
 * source/stale metadata and are visibly distinguished from saved outputs.
 *
 * @module nuke-notebook/browser/results
 */

import * as React from '@theia/core/shared/react';
import { isUnavailableTableCellValue, readTableCell, tableColumnKey } from './notebook-chart-table';
import type { ParsedTable, TableColumn } from './notebook-chart-table';
import {
    createTableCellSelection,
    describeActiveTableCell,
    formatTableCellDisplay,
    isTableCellSelected,
    mapTableSelectionColumns,
    planTableColumns,
    prepareTableView,
    resolveTableGridKey,
    serializeTableSelection,
    writeClipboardText
} from './notebook-results-widget-model';
import type { TableActiveCellDetail, TableSelection, TableSortDirection, TableViewOptions } from './notebook-results-widget-model';
import {
    availableTableExportScopes,
    prepareTableCallbackExport,
    resolveTableExportScope,
    selectTableExportData
} from './notebook-table-export';
import type { TableExportScope } from './notebook-table-export';
import { buildTablePreviewPlot, describeTableSource, describeTableSummary, getTablePlotColumns } from './notebook-table-preview';
import type { TablePreviewPlotRequest } from './notebook-table-preview';
import './notebook-data-table.css';

export interface TableCsvExportOptions {
    readonly spreadsheetSafe: boolean;
    readonly scope?: TableExportScope;
    readonly previewOnly?: boolean;
    readonly rowCount?: number;
    readonly totalRows?: number;
}

export interface NotebookTableViewProps {
    readonly table: ParsedTable;
    readonly identityKey?: string;
    readonly caption?: string;
    readonly compact?: boolean;
    /**
     * When set, narrow containers lead with the index/x column and this
     * selected metric, with an explicit expand/collapse action for other columns.
     */
    readonly leadingColumnKey?: string;
    readonly sourceLabel?: string;
    readonly onExportCsv?: (
        rows: readonly Record<string, unknown>[],
        columns: readonly TableColumn[],
        options: TableCsvExportOptions
    ) => void | Promise<void>;
    readonly onNotice?: (message: string, kind: 'info' | 'warning') => void;
    readonly onOpenInResults?: () => void;
    readonly onReturnToCell?: (cell: TableActiveCellDetail) => void;
    readonly onPlotPreview?: (request: TablePreviewPlotRequest) => void | Promise<void>;
}

export function NotebookTableView(props: NotebookTableViewProps): React.ReactElement {
    const { table, identityKey, caption, sourceLabel, onExportCsv, onNotice, onOpenInResults, onReturnToCell, onPlotPreview } = props;
    const [search, setSearch] = React.useState('');
    const [sortColumn, setSortColumn] = React.useState<string | undefined>(undefined);
    const [sortDirection, setSortDirection] = React.useState<TableSortDirection>('asc');
    const [selection, setSelection] = React.useState<TableSelection | undefined>(() => createTableCellSelection(0, 0));
    const [exportScope, setExportScope] = React.useState<TableExportScope>('visible');
    const [plotX, setPlotX] = React.useState('');
    const [plotY, setPlotY] = React.useState('');
    const [containerWidth, setContainerWidth] = React.useState<number | undefined>(undefined);
    const [compactExpanded, setCompactExpanded] = React.useState(false);
    const rootRef = React.useRef<HTMLDivElement | null>(null);
    const tableRef = React.useRef<HTMLTableElement | null>(null);
    const gridId = React.useId();
    const scopeId = React.useId();
    const summaryId = React.useId();
    const focusId = React.useId();

    const options: TableViewOptions = {
        search,
        ...(sortColumn ? { sortColumn, sortDirection } : { sortDirection })
    };
    const view = React.useMemo(() => prepareTableView(table, options), [table, search, sortColumn, sortDirection]);
    const columnPlan = planTableColumns(view.columns, {
        ...(props.leadingColumnKey ? { leadingColumnKey: props.leadingColumnKey } : {}),
        ...(containerWidth !== undefined ? { width: containerWidth } : {}),
        expanded: compactExpanded
    });
    const displayColumns = columnPlan.visibleColumns;
    const rowCount = view.rows.length;
    const columnCount = displayColumns.length;

    React.useEffect(() => {
        const element = rootRef.current;
        if (!element || typeof ResizeObserver === 'undefined') {
            return undefined;
        }
        const applyWidth = (width: number): void => {
            if (!Number.isFinite(width) || width <= 0) {
                return;
            }
            const bounded = Math.floor(width);
            setContainerWidth((previous) => (previous === bounded ? previous : bounded));
        };
        applyWidth(element.getBoundingClientRect().width);
        const observer = new ResizeObserver((entries) => {
            const entry = entries[0];
            if (entry) {
                applyWidth(entry.contentRect.width);
            }
        });
        observer.observe(element);
        return () => observer.disconnect();
    }, []);

    React.useEffect(() => {
        setSelection((previous) => {
            if (!previous) {
                return previous;
            }
            if (rowCount <= 0 || columnCount <= 0) {
                return undefined;
            }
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
        // Reset search/sort/selection/view-only choices when the table's source identity changes.
        setSearch('');
        setSortColumn(undefined);
        setSortDirection('asc');
        setSelection(createTableCellSelection(0, 0));
        setExportScope('visible');
        setPlotX('');
        setPlotY('');
        setCompactExpanded(false);
    }, [identityKey, table.columns.length, table.totalRows]);

    const toggleSort = (columnKey: string): void => {
        if (sortColumn === columnKey) {
            setSortDirection((direction) => (direction === 'asc' ? 'desc' : 'asc'));
        } else {
            setSortColumn(columnKey);
            setSortDirection('asc');
        }
    };

    const copySelection = async (): Promise<void> => {
        if (!selection || rowCount === 0 || columnCount === 0) {
            onNotice?.('No table cells are selected to copy.', 'warning');
            return;
        }
        const text = serializeTableSelection(displayColumns, view.rows, selection);
        if (await writeClipboardText(text)) {
            onNotice?.('Copied selected table cells as tab-separated text.', 'info');
        } else {
            onNotice?.('The clipboard is unavailable; selected cells were not copied.', 'warning');
        }
    };

    const handleGridKeyDown = (event: React.KeyboardEvent<HTMLTableElement>): void => {
        const resolution = resolveTableGridKey({
            key: event.key,
            shiftKey: event.shiftKey,
            ctrlKey: event.ctrlKey,
            metaKey: event.metaKey,
            selection,
            rowCount,
            columnCount
        });
        if (!resolution.handled) {
            return;
        }
        if (resolution.action === 'copy') {
            if (typeof window !== 'undefined' && typeof window.getSelection === 'function') {
                const nativeSelection = window.getSelection();
                const grid = tableRef.current;
                if (
                    nativeSelection &&
                    !nativeSelection.isCollapsed &&
                    nativeSelection.toString().length > 0 &&
                    grid &&
                    nativeSelection.anchorNode &&
                    grid.contains(nativeSelection.anchorNode)
                ) {
                    // Preserve an explicit browser text selection copy.
                    return;
                }
            }
            event.preventDefault();
            event.stopPropagation();
            void copySelection();
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (resolution.action === 'clear') {
            setSelection(undefined);
            return;
        }
        if (resolution.action === 'move') {
            setSelection(resolution.selection);
            return;
        }
        if (resolution.action === 'activate') {
            const address = resolution.address;
            const detail = address ? describeActiveTableCell(displayColumns, view.rows, { anchor: address, focus: address }) : undefined;
            if (detail) {
                onReturnToCell?.(detail);
            }
        }
    };

    const source = describeTableSource(table, sourceLabel);
    const summaryText = `${describeTableSummary(table, view)} · Source: ${source.label}`;
    const activeCell = describeActiveTableCell(displayColumns, view.rows, selection);
    const activeCellId = activeCell ? `${gridId}-cell-${activeCell.row}-${activeCell.column}` : undefined;
    const firstIndexColumn = view.columns.find((column) => column.isIndex) ?? view.columns[0];
    const stickyIndexKey = firstIndexColumn ? tableColumnKey(firstIndexColumn) : undefined;

    // Export scopes always operate on the complete aligned/full table, mapping
    // any compact column selection back to its source column.
    const exportSelection = mapTableSelectionColumns(selection, displayColumns, view.columns);
    const exportOptions = availableTableExportScopes(table, view, exportSelection);
    const effectiveExportScope = resolveTableExportScope(exportOptions, exportScope);
    const exportData = effectiveExportScope ? selectTableExportData(table, view, exportSelection, effectiveExportScope) : undefined;

    const plotColumns = getTablePlotColumns(table);
    const showPlotControls = !!onPlotPreview && plotColumns.length >= 2;
    const plotResult = plotX && plotY ? buildTablePreviewPlot(table, { xColumn: plotX, yColumn: plotY }) : undefined;

    const exportCsv = (spreadsheetSafe: boolean): void => {
        if (!onExportCsv || !exportData || !effectiveExportScope) {
            return;
        }
        const callbackData = prepareTableCallbackExport(exportData);
        const callbackOptions: TableCsvExportOptions = {
            spreadsheetSafe,
            scope: effectiveExportScope,
            previewOnly: table.truncated || table.totalRows > table.previewRows,
            rowCount: callbackData.rows.length,
            totalRows: table.totalRows
        };
        void Promise.resolve(onExportCsv(callbackData.rows, callbackData.columns, callbackOptions)).catch(() => {
            onNotice?.('The CSV export action failed.', 'warning');
        });
    };

    const runPlotPreview = (): void => {
        if (!onPlotPreview) {
            return;
        }
        const result = buildTablePreviewPlot(table, { xColumn: plotX, yColumn: plotY });
        if (!result.ok) {
            onNotice?.(result.reason, 'warning');
            return;
        }
        void Promise.resolve(onPlotPreview(result.plot)).catch(() => {
            onNotice?.('The preview plot action failed.', 'warning');
        });
    };

    const duplicateLabel = (column: TableColumn): boolean =>
        column.duplicateLabel === true || view.columns.filter((entry) => entry.name === column.name).length > 1;
    const columnLabel = (column: TableColumn, columnIndex: number): string =>
        column.name.length > 0 ? column.name : `Column ${columnIndex + 1}`;
    const plotOptionLabel = (column: { readonly id: string; readonly label: string }): string => {
        const count = table.columns.filter((entry) => entry.name === column.label).length;
        if (count <= 1) {
            return column.label.length > 0 ? column.label : 'Column';
        }
        const index = table.columns.findIndex((entry) => tableColumnKey(entry) === column.id) + 1;
        return `${column.label.length > 0 ? column.label : 'Column'} (column ${index})`;
    };

    return (
        <div
            ref={rootRef}
            className={`nuke-notebook-table-view${props.compact ? ' compact' : ''}${source.liveSnapshot ? ' live-snapshot' : ''}${columnPlan.compact ? ' compact-columns' : ''}${columnPlan.compact && compactExpanded ? ' expanded-columns' : ''}`}
            data-identity={identityKey ?? ''}
            data-table-source={source.kind}
            data-column-layout={columnPlan.compact ? (compactExpanded ? 'expanded' : 'compact') : 'full'}
        >
            <div className="nuke-notebook-table-toolbar">
                <label className="nuke-notebook-table-search">
                    <span>Find</span>
                    <input
                        type="search"
                        value={search}
                        placeholder="Find in supplied rows"
                        aria-label="Search preview rows"
                        aria-describedby={scopeId}
                        onChange={(event) => setSearch(event.target.value)}
                    />
                </label>
                <div className="nuke-notebook-table-actions">
                    <button
                        type="button"
                        className="nuke-notebook-link-button"
                        onClick={() => void copySelection()}
                        disabled={!selection || rowCount === 0 || columnCount === 0}
                        aria-label="Copy selection as TSV"
                    >
                        Copy selection (TSV)
                    </button>
                    {onExportCsv && (
                        <>
                            {exportOptions.length > 0 && (
                                <label className="nuke-notebook-table-export-scope">
                                    <span>Export scope</span>
                                    <select
                                        aria-label="Export scope"
                                        value={effectiveExportScope ?? ''}
                                        onChange={(event) => setExportScope(event.target.value as TableExportScope)}
                                    >
                                        {exportOptions.map((option) => (
                                            <option key={option.value} value={option.value}>
                                                {option.label}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                            )}
                            <button
                                type="button"
                                className="nuke-notebook-link-button"
                                onClick={() => exportCsv(false)}
                                disabled={!exportData}
                            >
                                Export CSV (raw numeric)
                            </button>
                            <button
                                type="button"
                                className="nuke-notebook-link-button"
                                onClick={() => exportCsv(true)}
                                disabled={!exportData}
                            >
                                Export CSV (spreadsheet-safe)
                            </button>
                        </>
                    )}
                    {onOpenInResults && (
                        <button type="button" className="nuke-notebook-link-button" onClick={onOpenInResults}>
                            Open in Results
                        </button>
                    )}
                </div>
            </div>
            <p id={summaryId} className="nuke-notebook-table-summary">
                <span>{summaryText}</span>
                <span className={`nuke-notebook-table-source-badge${source.liveSnapshot ? ' live' : ''}`}>{source.badge}</span>
                {source.liveSnapshot && source.capturedAtLabel && (
                    <span className="nuke-notebook-table-snapshot-time">
                        Snapshot captured {source.capturedAtLabel}
                        {source.targetDisplayName ? ` · Target ${source.targetDisplayName}` : ''}
                    </span>
                )}
            </p>
            {source.statusNote && (
                <p className="nuke-notebook-table-stale" role="note">
                    {source.statusNote}
                </p>
            )}
            {table.warnings.length > 0 && (
                <ul className="nuke-notebook-table-warnings" role="note" aria-label="Table notes">
                    {table.warnings.map((warning) => (
                        <li key={warning}>{warning}</li>
                    ))}
                </ul>
            )}
            <p id={scopeId} className="nuke-notebook-table-scope" role="status">
                {view.scopeMessage} {view.resultMessage} Nulls sort last.
            </p>
            <p className="nuke-notebook-table-range">
                {view.visibleRangeMessage} {view.filterScopeMessage}
            </p>
            {showPlotControls && (
                <div className="nuke-notebook-table-plot" role="group" aria-label="Preview plot columns">
                    <span className="nuke-notebook-table-plot-label">Plot preview</span>
                    <label>
                        <span>X column</span>
                        <select aria-label="Plot x column" value={plotX} onChange={(event) => setPlotX(event.target.value)}>
                            <option value="">Choose x column</option>
                            {plotColumns.map((column) => (
                                <option key={column.id} value={column.id}>
                                    {plotOptionLabel(column)}
                                </option>
                            ))}
                        </select>
                    </label>
                    <label>
                        <span>Y column</span>
                        <select aria-label="Plot y column" value={plotY} onChange={(event) => setPlotY(event.target.value)}>
                            <option value="">Choose y column</option>
                            {plotColumns.map((column) => (
                                <option key={column.id} value={column.id}>
                                    {plotOptionLabel(column)}
                                </option>
                            ))}
                        </select>
                    </label>
                    <button type="button" className="nuke-notebook-link-button" onClick={runPlotPreview} disabled={!plotResult?.ok}>
                        Plot preview
                    </button>
                    <span className="nuke-notebook-table-plot-note">
                        Preview-based chart uses supplied rows only; missing or non-numeric x/y pairs are skipped, never invented.
                    </span>
                </div>
            )}
            {columnPlan.compact && (
                <div className="nuke-notebook-table-compact-bar">
                    <span className="nuke-notebook-table-compact-note">
                        {columnPlan.canExpand
                            ? compactExpanded
                                ? 'Showing all columns.'
                                : 'Compact view leads with x and the selected metric.'
                            : 'Compact table columns.'}
                    </span>
                    {columnPlan.canExpand && (
                        <button
                            type="button"
                            className="nuke-notebook-link-button"
                            aria-expanded={compactExpanded}
                            aria-controls={`${gridId}-scroll`}
                            onClick={() => setCompactExpanded((value) => !value)}
                        >
                            {compactExpanded ? 'Collapse table' : 'Expand table'}
                        </button>
                    )}
                </div>
            )}
            <div className="nuke-notebook-table-scroll" id={`${gridId}-scroll`}>
                <table
                    ref={tableRef}
                    className="nuke-notebook-table"
                    role="grid"
                    tabIndex={0}
                    aria-label={caption ?? 'Notebook output table'}
                    aria-describedby={`${scopeId} ${summaryId} ${focusId}`}
                    aria-rowcount={view.rows.length + 1}
                    aria-colcount={columnCount}
                    aria-activedescendant={activeCellId}
                    onKeyDown={handleGridKeyDown}
                >
                    <thead>
                        <tr>
                            {displayColumns.map((column, columnIndex) => {
                                const columnKey = tableColumnKey(column);
                                const sorted = view.sortColumn === columnKey;
                                const ariaSort = sorted ? (sortDirection === 'desc' ? 'descending' : 'ascending') : 'none';
                                const label = columnLabel(column, columnIndex);
                                const duplicate = duplicateLabel(column);
                                const fullIndex = view.columns.findIndex((entry) => tableColumnKey(entry) === columnKey);
                                const sortable = !column.precisionLimited;
                                const sortAriaLabel = sortable
                                    ? `Sort by ${label}${duplicate ? `, column ${(fullIndex >= 0 ? fullIndex : columnIndex) + 1}` : ''}${sorted ? `, currently ${sortDirection === 'desc' ? 'descending' : 'ascending'}` : ''}`
                                    : `Sort by ${label} is unavailable: ${column.numericUnavailableReason ?? 'numeric precision is unavailable.'}`;
                                return (
                                    <th
                                        key={columnKey}
                                        scope="col"
                                        aria-sort={ariaSort}
                                        role="columnheader"
                                        className={`nuke-notebook-table-header${columnKey === stickyIndexKey ? ' nuke-notebook-table-index' : ''}`}
                                    >
                                        <button
                                            type="button"
                                            className="nuke-notebook-table-sort"
                                            onClick={() => toggleSort(columnKey)}
                                            disabled={!sortable}
                                            aria-label={sortAriaLabel}
                                        >
                                            <span>{label}</span>
                                            <span className="nuke-notebook-table-sort-indicator" aria-hidden="true">
                                                {sorted ? (sortDirection === 'asc' ? '▲' : '▼') : sortable ? '↕' : '!'}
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
                                <td colSpan={Math.max(1, columnCount)} className="nuke-notebook-table-empty">
                                    {view.search ? `No preview rows match "${view.search}".` : 'No preview rows are available.'}
                                </td>
                            </tr>
                        ) : (
                            view.rows.map((row, rowIndex) => (
                                <tr key={`row-${rowIndex}`} aria-rowindex={rowIndex + 2}>
                                    {displayColumns.map((column, columnIndex) => {
                                        const columnKey = tableColumnKey(column);
                                        const value = readTableCell(row, column);
                                        const selected = isTableCellSelected(selection, rowIndex, columnIndex);
                                        const active = selection?.focus.row === rowIndex && selection?.focus.column === columnIndex;
                                        const isNull = value === null || value === undefined;
                                        const unavailable = isUnavailableTableCellValue(value);
                                        return (
                                            <td
                                                key={columnKey}
                                                id={active ? activeCellId : undefined}
                                                role="gridcell"
                                                aria-selected={selected}
                                                aria-colindex={columnIndex + 1}
                                                className={`nuke-notebook-table-cell${selected ? ' selected' : ''}${active ? ' active' : ''}${isNull ? ' null' : ''}${unavailable ? ' unavailable' : ''}${columnKey === stickyIndexKey ? ' nuke-notebook-table-index' : ''}`}
                                                onClick={(event) => {
                                                    const address = { row: rowIndex, column: columnIndex };
                                                    setSelection((previous) =>
                                                        event.shiftKey && previous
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
            <div id={focusId} className="nuke-notebook-table-focus" aria-live="polite" aria-atomic="true">
                {activeCell ? (
                    <>
                        <span className="nuke-notebook-table-focus-label">
                            Focused cell: row {activeCell.rowNumber}, column {activeCell.columnNumber} (
                            {activeCell.columnLabel.length > 0 ? activeCell.columnLabel : `Column ${activeCell.columnNumber}`})
                        </span>{' '}
                        <span className="nuke-notebook-table-focus-value">{activeCell.valueText}</span>
                    </>
                ) : (
                    <span className="nuke-notebook-table-focus-empty">
                        No cell selected. Arrow keys select a cell; Escape clears the selection.
                    </span>
                )}
            </div>
            <p className="nuke-notebook-table-hint">
                Arrow keys move the selection; hold Shift to extend a range; Ctrl/Cmd+C copies the selected cells as TSV. Escape clears
                selection; Enter/Return activates the focused cell.
            </p>
        </div>
    );
}
