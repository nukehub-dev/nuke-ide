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
 * Pure presentation helpers for host-rendered inline Workbench outputs.
 *
 * Everything here derives from existing bounded projections, records and
 * pins. No function parses raw MIME, invents metadata, mutates the notebook
 * or executes active content.
 *
 * @module nuke-notebook/browser/workbench/outputs
 */

import { ERROR_MIME, STDERR_MIME } from '../../../common/nuke-notebook-protocol';
import { chartToTable, serializeTableCsv } from '../../results/notebook-chart-table';
import type { ParsedTable, TableColumn } from '../../results/notebook-chart-table';
import type { PinResult, PinnedResult } from '../../results/notebook-results-pins';
import type { NotebookOutputRecord, PinOutputOverrides, ResultOutputProjection } from '../../results/notebook-results-service';
import { describeOutputForNotice } from '../../results/notebook-results-widget-model';
import { WORKBENCH_CELL_COMMANDS } from '../notebook-workbench-cell-model';

export type WorkbenchOutputKind =
    'chart' | 'table' | 'text' | 'markdown' | 'json' | 'image' | 'animation' | 'plotly' | 'mesh' | 'widget' | 'placeholder';

export type WorkbenchOutputTextTone = 'plain' | 'stderr' | 'error';

export interface WorkbenchSelectedOutputLike {
    readonly documentKey: string;
    readonly cellHandle: number;
    readonly outputId: string;
}

/** Map a bounded result projection to its inline presentation kind. */
export function outputKindForProjection(projection: ResultOutputProjection): WorkbenchOutputKind {
    switch (projection.kind) {
        case 'chart':
            return 'chart';
        case 'table':
            return 'table';
        case 'text':
            return 'text';
        case 'markdown':
            return 'markdown';
        case 'json':
            return 'json';
        case 'image':
            return 'image';
        case 'animation':
            return 'animation';
        case 'plotly':
            return 'plotly';
        case 'mesh':
            return 'mesh';
        case 'widget':
            return 'widget';
        case 'placeholder':
            return 'placeholder';
    }
}

export function outputKindForRecord(record: NotebookOutputRecord): WorkbenchOutputKind {
    return outputKindForProjection(record.projection);
}

/** Detect Python/Jupyter traceback text only for error surface styling; content stays untouched. */
export function isTracebackText(text: string): boolean {
    return /^\s*Traceback \(most recent call last\):/.test(text);
}

/** Classify plain text severity from the actual MIME/output type; never invents errors. */
export function outputTextTone(record: NotebookOutputRecord, projection?: ResultOutputProjection): WorkbenchOutputTextTone {
    const resolved = projection ?? record.projection;
    const mime = resolved.kind === 'text' ? resolved.mime : record.primaryMime;
    const isError = mime === ERROR_MIME || mime === 'application/vnd.jupyter.error';
    const isStderr = mime === STDERR_MIME || mime === 'application/vnd.jupyter.stderr';
    if (isError || record.outputType === 'error' || (resolved.kind === 'text' && isTracebackText(resolved.text))) {
        return 'error';
    }
    if (isStderr) {
        return 'stderr';
    }
    return 'plain';
}

/**
 * Header title for chart/table cards. Genuine chart titles win; otherwise
 * "Output", indexed when the cell has multiple outputs.
 */
export function outputHeaderTitle(record: NotebookOutputRecord, outputIndex: number, outputCount: number): string {
    if (record.projection.kind === 'chart') {
        const title = record.projection.chart.title?.trim();
        if (title) {
            return title;
        }
    }
    return outputCount > 1 ? `Output ${outputIndex + 1}` : 'Output';
}

/** Existing chart -> table route; PNG-only, heatmap and categorical charts return undefined. */
export function inlineTableForRecord(record: NotebookOutputRecord): ParsedTable | undefined {
    if (record.projection.kind === 'table') {
        return record.projection.table;
    }
    if (record.projection.kind === 'chart') {
        return chartToTable(record.projection.chart);
    }
    return undefined;
}

/**
 * Explicit scope wording for the chart -> table projection. States the real
 * preview row counts and whether the bounded preview omits rows.
 */
export function chartTablePreviewNote(table: ParsedTable): string {
    const previewOnly = table.truncated || table.totalRows > table.previewRows;
    if (previewOnly) {
        return `Chart-to-table preview rows: showing the first ${table.previewRows} of ${table.totalRows} rows. Search and sort cover the preview rows shown only.`;
    }
    return `Chart-to-table preview rows: ${table.previewRows} of ${table.totalRows} rows shown. Search and sort cover these preview rows.`;
}

/** Stable identity key across Plot/Table view switches (never changes MIME or identity). */
export function outputSelectionKey(record: NotebookOutputRecord): string {
    return `${record.documentKey}:${record.cellHandle}:${record.outputId}`;
}

/** React key that resets view-local state when an output is replaced by a new run. */
export function outputRenderKey(record: NotebookOutputRecord): string {
    const run = record.identity.runId ?? '';
    const generation = record.identity.executionGeneration ?? '';
    const base = `${record.outputId}:${run}:${generation}`;
    const payload = record.identity.payloadRevision;
    return payload ? `${base}:${payload}` : base;
}

export function isOutputSelected(selected: WorkbenchSelectedOutputLike | undefined, record: NotebookOutputRecord): boolean {
    return (
        !!selected &&
        selected.documentKey === record.documentKey &&
        selected.cellHandle === record.cellHandle &&
        selected.outputId === record.outputId
    );
}

function sameExecutionIdentity(pin: PinnedResult, record: NotebookOutputRecord): boolean {
    if (
        pin.source.documentKey !== record.documentKey ||
        pin.source.cellHandle !== record.cellHandle ||
        pin.source.outputId !== record.outputId
    ) {
        return false;
    }
    if (pin.source.runId !== undefined && record.identity.runId !== undefined && pin.source.runId !== record.identity.runId) {
        return false;
    }
    if (
        pin.source.executionGeneration !== undefined &&
        record.identity.executionGeneration !== undefined &&
        pin.source.executionGeneration !== record.identity.executionGeneration
    ) {
        return false;
    }
    return true;
}

/** Find the most recent in-memory pin that belongs to this live output identity. */
export function findPinForOutput(pins: readonly PinnedResult[], record: NotebookOutputRecord): PinnedResult | undefined {
    for (let index = pins.length - 1; index >= 0; index -= 1) {
        const pin = pins[index];
        if (sameExecutionIdentity(pin, record)) {
            return pin;
        }
    }
    return undefined;
}

export interface OutputPinHost {
    pinOutput(record: NotebookOutputRecord, overrides?: PinOutputOverrides): PinResult;
    unpinOutput(pinId: string): boolean;
    notify(message: string, kind?: 'info' | 'warning'): void;
}

export type OutputPinToggleOutcome =
    | { readonly action: 'pinned'; readonly pin: PinnedResult }
    | { readonly action: 'unpinned'; readonly pinId: string }
    | { readonly action: 'failed'; readonly reason: string; readonly message: string };

/**
 * Toggle an in-memory pin for one output. Capacity and invalid results are
 * reported explicitly and never evicted silently; notebooks stay unmodified.
 */
export function toggleOutputPin(host: OutputPinHost, record: NotebookOutputRecord, existingPin?: PinnedResult): OutputPinToggleOutcome {
    const description = describeOutputForNotice(record);
    if (existingPin) {
        const removed = host.unpinOutput(existingPin.pinId);
        if (removed) {
            host.notify(`Unpinned ${description}. The notebook was not modified.`, 'info');
            return { action: 'unpinned', pinId: existingPin.pinId };
        }
        const message = 'The selected pin could not be removed.';
        host.notify(message, 'warning');
        return { action: 'failed', reason: 'invalid', message };
    }
    let result: PinResult;
    try {
        result = host.pinOutput(record);
    } catch {
        const message = 'This result could not be pinned.';
        host.notify(message, 'warning');
        return { action: 'failed', reason: 'invalid', message };
    }
    if (!result.ok) {
        host.notify(result.message, 'warning');
        return { action: 'failed', reason: result.reason, message: result.message };
    }
    host.notify(`Pinned ${description} in memory. The notebook was not modified.`, 'info');
    return { action: 'pinned', pin: result.pin };
}

export interface OutputResultsHost {
    readonly commandRegistry: {
        executeCommand(commandId: string, ...args: unknown[]): Promise<unknown> | unknown;
    };
    openResultsDock(): Promise<void> | void;
    notify?(message: string, kind?: 'info' | 'warning'): void;
}

/**
 * Route an output to the existing Results dock, revalidating current identity
 * through the stock command and falling back to the dock-only route.
 */
export async function showOutputInResults(
    host: OutputResultsHost,
    cellHandle: number,
    outputId: string,
    identity?: import('../../results/notebook-results-service').ResultOutputIdentity
): Promise<boolean> {
    try {
        await host.commandRegistry.executeCommand(WORKBENCH_CELL_COMMANDS.showOutputInResults, {
            ...(identity ?? {}),
            cellHandle,
            outputId
        });
        return true;
    } catch {
        try {
            await host.openResultsDock();
            return true;
        } catch {
            host.notify?.('Could not open Notebook Results for this output.', 'warning');
            return false;
        }
    }
}

export function defaultCsvFilename(record: NotebookOutputRecord, spreadsheetSafe: boolean): string {
    const sanitizedOutput =
        record.outputId
            .replace(/[^A-Za-z0-9._-]+/g, '-')
            .replace(/\.{2,}/g, '.')
            .replace(/^[.-]+|[.-]+$/g, '') || 'output';
    const scope = spreadsheetSafe ? 'spreadsheet-safe' : 'numeric';
    return `notebook-output-${record.cellHandle}-${sanitizedOutput}-${scope}.csv`;
}

/**
 * Explicit CSV download for inline tables. Uses a browser Blob download without
 * touching saved outputs; reports bounded feedback through the host notifier.
 */
export function exportTableCsvInBrowser(
    filename: string,
    rows: ReadonlyArray<Record<string, unknown>>,
    columns: readonly TableColumn[],
    options: { readonly spreadsheetSafe: boolean },
    notify?: (message: string, kind?: 'info' | 'warning') => void
): boolean {
    let csv: string;
    try {
        const exportColumns = columns.map((column) => ({ key: column.name, label: column.name }));
        csv = serializeTableCsv(rows, exportColumns, { spreadsheetSafe: options.spreadsheetSafe });
    } catch {
        notify?.('The CSV export failed.', 'warning');
        return false;
    }
    try {
        if (
            typeof document === 'undefined' ||
            typeof Blob === 'undefined' ||
            typeof URL === 'undefined' ||
            typeof URL.createObjectURL !== 'function'
        ) {
            notify?.('CSV export is unavailable in this environment. Open the output in Notebook Results instead.', 'warning');
            return false;
        }
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = filename;
        anchor.rel = 'noopener';
        anchor.style.display = 'none';
        const parent = document.body ?? document.documentElement;
        parent.appendChild(anchor);
        try {
            anchor.click();
        } finally {
            anchor.remove();
            const revoke = (): void => {
                try {
                    if (typeof URL.revokeObjectURL === 'function') {
                        URL.revokeObjectURL(url);
                    }
                } catch {
                    // URL may already be revoked during unload.
                }
            };
            if (typeof setTimeout === 'function') {
                setTimeout(revoke, 1000);
            } else {
                revoke();
            }
        }
        notify?.(
            `Exported ${rows.length} ${rows.length === 1 ? 'row' : 'rows'} as ${options.spreadsheetSafe ? 'spreadsheet-safe' : 'raw numeric'} CSV. The notebook was not modified.`,
            'info'
        );
        return true;
    } catch {
        notify?.('The CSV export failed.', 'warning');
        return false;
    }
}
