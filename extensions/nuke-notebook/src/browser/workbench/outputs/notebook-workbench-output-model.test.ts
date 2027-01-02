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
// POSSIBILITY OF SUCH DAMAGE. SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { describe, expect, it, vi } from 'vitest';
import type { ParsedChart, ParsedTable } from '../../results/notebook-chart-table';
import type { PinnedResult, PinResult } from '../../results/notebook-results-pins';
import type { NotebookOutputRecord, ResultOutputProjection } from '../../results/notebook-results-service';
import {
    chartTablePreviewNote,
    defaultCsvFilename,
    exportTableCsvInBrowser,
    findPinForOutput,
    inlineTableForRecord,
    isOutputSelected,
    isTracebackText,
    outputHeaderTitle,
    outputKindForRecord,
    outputRenderKey,
    outputSelectionKey,
    outputTextTone,
    showOutputInResults,
    toggleOutputPin
} from './notebook-workbench-output-model';

function makeRecord(projection: ResultOutputProjection, overrides: Partial<NotebookOutputRecord> = {}): NotebookOutputRecord {
    const record: NotebookOutputRecord = {
        identity: {
            documentKey: 'doc-1',
            cellHandle: 2,
            outputId: 'out-1',
            ...(overrides.identity ?? {})
        },
        documentKey: 'doc-1',
        cellHandle: 2,
        outputId: 'out-1',
        cellIndex: 0,
        cellLabel: 'Cell 1',
        cellKind: 0,
        primaryMime: projection.mime,
        mimeTypes: [projection.mime],
        items: [],
        bundle: { items: [], outputType: 'display_data' },
        projection,
        workspaceTrusted: true,
        ...overrides
    };
    return record;
}

const simpleChart: ParsedChart = {
    kind: 'chart',
    traces: [
        { name: 'A', type: 'scatter', mode: 'lines', x: [0, 1, 2], y: [1, 2, 3], numericX: true },
        { name: 'B', type: 'scatter', mode: 'lines', x: [0, 1, 2], y: [2, 3, 4], numericX: true }
    ],
    title: 'Transmission',
    shortened: false,
    warnings: []
};

const categoricalChart: ParsedChart = {
    kind: 'chart',
    traces: [{ name: 'Counts', type: 'bar', x: ['alpha', 'beta'], y: [1, 2], numericX: false }],
    shortened: false,
    warnings: []
};

const table: ParsedTable = {
    kind: 'table',
    columns: [
        { name: 'trace', type: 'string' },
        { name: 'x', type: 'number' },
        { name: 'y', type: 'number' }
    ],
    rows: [
        { trace: 'A', x: 1, y: 2 },
        { trace: 'A', x: 2, y: 3 }
    ],
    totalRows: 202,
    previewRows: 2,
    truncated: true,
    warnings: []
};

describe('workbench output model', () => {
    it('maps bounded projections to inline kinds and derives severity from real MIME/output type', () => {
        expect(
            outputKindForRecord(
                makeRecord({
                    kind: 'chart',
                    mime: 'application/vnd.plotly.v1+json',
                    chart: simpleChart,
                    displayTruncated: false,
                    outputLimited: false
                })
            )
        ).toBe('chart');
        expect(
            outputKindForRecord(
                makeRecord({
                    kind: 'table',
                    mime: 'application/vnd.dataresource+json',
                    table,
                    displayTruncated: false,
                    outputLimited: false
                })
            )
        ).toBe('table');
        expect(
            outputKindForRecord(
                makeRecord({
                    kind: 'image',
                    mime: 'image/png',
                    data: 'abc',
                    encoding: 'base64',
                    byteLength: 3,
                    width: 1,
                    height: 1,
                    pixels: 1,
                    displayTruncated: false,
                    outputLimited: false
                })
            )
        ).toBe('image');

        const stderr = makeRecord(
            {
                kind: 'text',
                mime: 'application/vnd.jupyter.stderr',
                text: 'warn',
                byteLength: 4,
                previewByteLength: 4,
                displayTruncated: false,
                outputLimited: false
            },
            { primaryMime: 'application/vnd.jupyter.stderr' }
        );
        expect(outputTextTone(stderr)).toBe('stderr');

        const traceback = makeRecord(
            {
                kind: 'text',
                mime: 'application/vnd.jupyter.error',
                text: 'Traceback (most recent call last):\nboom',
                byteLength: 40,
                previewByteLength: 40,
                displayTruncated: false,
                outputLimited: false
            },
            { primaryMime: 'application/vnd.jupyter.error' }
        );
        expect(outputTextTone(traceback)).toBe('error');
        expect(isTracebackText('Traceback (most recent call last):\n  File "<stdin>"')).toBe(true);
        expect(isTracebackText('ordinary print')).toBe(false);
        const plainWithTracebackText = makeRecord({
            kind: 'text',
            mime: 'text/plain',
            text: 'Traceback (most recent call last):\nboom',
            byteLength: 40,
            previewByteLength: 40,
            displayTruncated: false,
            outputLimited: false
        });
        expect(outputTextTone(plainWithTracebackText)).toBe('error');
    });

    it('uses genuine chart titles and indexed Output fallbacks for multiple outputs', () => {
        const titled = makeRecord({
            kind: 'chart',
            mime: 'application/vnd.plotly.v1+json',
            chart: simpleChart,
            displayTruncated: false,
            outputLimited: false
        });
        expect(outputHeaderTitle(titled, 0, 1)).toBe('Transmission');
        const untitled = makeRecord({
            kind: 'chart',
            mime: 'application/vnd.plotly.v1+json',
            chart: { ...simpleChart, title: '   ' },
            displayTruncated: false,
            outputLimited: false
        });
        expect(outputHeaderTitle(untitled, 0, 1)).toBe('Output');
        expect(outputHeaderTitle(untitled, 0, 2)).toBe('Output 1');
        expect(outputHeaderTitle(untitled, 1, 2)).toBe('Output 2');
        const tableRecord = makeRecord({
            kind: 'table',
            mime: 'application/vnd.dataresource+json',
            table,
            displayTruncated: false,
            outputLimited: false
        });
        expect(outputHeaderTitle(tableRecord, 0, 1)).toBe('Output');
        expect(outputHeaderTitle(tableRecord, 1, 3)).toBe('Output 2');
    });

    it('projects chart tables through the existing chartToTable route and leaves non-numeric charts without a table', () => {
        const chartRecord = makeRecord({
            kind: 'chart',
            mime: 'application/vnd.plotly.v1+json',
            chart: simpleChart,
            displayTruncated: false,
            outputLimited: false
        });
        const projected = inlineTableForRecord(chartRecord);
        expect(projected?.columns.map((column) => column.name)).toEqual(['trace', 'x', 'y', 'sample']);
        expect(projected?.totalRows).toBe(6);
        expect(projected?.previewRows).toBe(6);
        expect(projected?.truncated).toBe(false);
        const categorical = makeRecord({
            kind: 'chart',
            mime: 'application/vnd.plotly.v1+json',
            chart: categoricalChart,
            displayTruncated: false,
            outputLimited: false
        });
        expect(inlineTableForRecord(categorical)).toBeUndefined();
        const png = makeRecord({
            kind: 'image',
            mime: 'image/png',
            data: 'abc',
            encoding: 'base64',
            byteLength: 3,
            width: 1,
            height: 1,
            pixels: 1,
            displayTruncated: false,
            outputLimited: false
        });
        expect(inlineTableForRecord(png)).toBeUndefined();
    });

    it('keeps the 202-row chart projection and its preview limit honest', () => {
        const chart: ParsedChart = {
            kind: 'chart',
            traces: [
                {
                    name: 'Concrete',
                    type: 'scatter',
                    mode: 'lines',
                    x: Array.from({ length: 101 }, (_, index) => index / 5),
                    y: Array.from({ length: 101 }, (_, index) => 100 - index),
                    numericX: true
                },
                {
                    name: 'Steel',
                    type: 'scatter',
                    mode: 'lines',
                    x: Array.from({ length: 101 }, (_, index) => index / 5),
                    y: Array.from({ length: 101 }, (_, index) => 100 - index * 2),
                    numericX: true
                }
            ],
            title: 'Transmission',
            shortened: false,
            warnings: []
        };
        const tableProjection = inlineTableForRecord(
            makeRecord({ kind: 'chart', mime: 'application/vnd.plotly.v1+json', chart, displayTruncated: false, outputLimited: false })
        );
        expect(tableProjection?.previewRows).toBe(200);
        expect(tableProjection?.totalRows).toBe(202);
        expect(tableProjection?.truncated).toBe(true);
        if (tableProjection) {
            expect(chartTablePreviewNote(tableProjection)).toBe(
                'Chart-to-table preview rows: showing the first 200 of 202 rows. Search and sort cover the preview rows shown only.'
            );
        }
        expect(chartTablePreviewNote(table)).toBe(
            'Chart-to-table preview rows: showing the first 2 of 202 rows. Search and sort cover the preview rows shown only.'
        );
    });

    it('resolves selection keys and pinned identity with execution generation', () => {
        const record = makeRecord(
            {
                kind: 'text',
                mime: 'text/plain',
                text: 'hello',
                byteLength: 5,
                previewByteLength: 5,
                displayTruncated: false,
                outputLimited: false
            },
            { identity: { documentKey: 'doc-1', cellHandle: 2, outputId: 'out-1', runId: 'run-a', executionGeneration: 3 } }
        );
        expect(outputSelectionKey(record)).toBe('doc-1:2:out-1');
        expect(outputRenderKey(record)).toBe('out-1:run-a:3');
        expect(isOutputSelected({ documentKey: 'doc-1', cellHandle: 2, outputId: 'out-1' }, record)).toBe(true);
        expect(isOutputSelected({ documentKey: 'doc-2', cellHandle: 2, outputId: 'out-1' }, record)).toBe(false);

        const pin = (overrides: Partial<PinnedResult> = {}): PinnedResult => ({
            pinId: 'pin-1',
            label: 'Pinned',
            pinnedAt: 1,
            source: { documentKey: 'doc-1', cellHandle: 2, outputId: 'out-1', runId: 'run-a', executionGeneration: 3 },
            outputId: 'out-1',
            mime: 'text/plain',
            data: {},
            detached: false,
            ...overrides
        });
        const matching = pin();
        expect(findPinForOutput([matching], record)).toBe(matching);
        expect(
            findPinForOutput(
                [pin({ source: { documentKey: 'doc-1', cellHandle: 2, outputId: 'out-1', runId: 'run-b', executionGeneration: 3 } })],
                record
            )
        ).toBeUndefined();
        expect(
            findPinForOutput(
                [pin({ source: { documentKey: 'doc-1', cellHandle: 2, outputId: 'out-1', runId: 'run-a', executionGeneration: 4 } })],
                record
            )
        ).toBeUndefined();
        const newer = pin({ pinId: 'pin-2' });
        expect(findPinForOutput([matching, newer], record)).toBe(newer);
    });

    it('toggles pins through the host with explicit success and capacity feedback', () => {
        const record = makeRecord({
            kind: 'text',
            mime: 'text/plain',
            text: 'hello',
            byteLength: 5,
            previewByteLength: 5,
            displayTruncated: false,
            outputLimited: false
        });
        const notify = vi.fn();
        const success: PinResult = {
            ok: true,
            pin: {
                pinId: 'pin-1',
                label: 'Cell 1 · Saved output · text/plain',
                pinnedAt: 5,
                source: record.identity,
                outputId: 'out-1',
                mime: 'text/plain',
                data: {},
                detached: false
            }
        };
        const pinOutput = vi.fn(() => success);
        const unpinOutput = vi.fn(() => true);
        const pinned = toggleOutputPin({ pinOutput, unpinOutput, notify }, record);
        expect(pinned).toEqual({ action: 'pinned', pin: success.ok ? success.pin : undefined });
        expect(pinOutput).toHaveBeenCalledWith(record);
        expect(notify).toHaveBeenLastCalledWith(expect.stringContaining('Pinned text output from Cell 1'), 'info');

        const unpinned = toggleOutputPin({ pinOutput, unpinOutput, notify }, record, success.ok ? success.pin : undefined);
        expect(unpinned).toEqual({ action: 'unpinned', pinId: 'pin-1' });
        expect(unpinOutput).toHaveBeenCalledWith('pin-1');
        expect(notify).toHaveBeenLastCalledWith(expect.stringContaining('Unpinned text output from Cell 1'), 'info');

        const capacity: PinResult = {
            ok: false,
            reason: 'capacity',
            message: 'Pin capacity reached. Release an existing pin before pinning another result.'
        };
        const failed = toggleOutputPin({ pinOutput: vi.fn(() => capacity), unpinOutput: vi.fn(() => false), notify }, record);
        expect(failed).toEqual({
            action: 'failed',
            reason: 'capacity',
            message: capacity.message
        });
        expect(notify).toHaveBeenLastCalledWith(capacity.message, 'warning');
    });

    it('routes Show in Results through the stock command and falls back to the dock route', async () => {
        const executeCommand = vi.fn(async () => undefined);
        const openResultsDock = vi.fn(async () => undefined);
        const ok = await showOutputInResults({ commandRegistry: { executeCommand }, openResultsDock }, 4, 'out-9');
        expect(ok).toBe(true);
        expect(executeCommand).toHaveBeenCalledWith('nuke.notebook.showOutputInResults', { cellHandle: 4, outputId: 'out-9' });
        expect(openResultsDock).not.toHaveBeenCalled();

        const identity = {
            documentKey: 'doc-key',
            cellHandle: 4,
            outputId: 'out-9',
            cellId: 'cell-4',
            runId: 'run-1',
            executionGeneration: 2,
            revision: 7,
            payloadRevision: 'payload'
        };
        await showOutputInResults({ commandRegistry: { executeCommand }, openResultsDock }, 4, 'out-9', identity);
        expect(executeCommand).toHaveBeenLastCalledWith('nuke.notebook.showOutputInResults', identity);

        const failing = vi.fn(async () => {
            throw new Error('stale identity');
        });
        const fallback = await showOutputInResults({ commandRegistry: { executeCommand: failing }, openResultsDock }, 4, 'out-9');
        expect(fallback).toBe(true);
        expect(openResultsDock).toHaveBeenCalledTimes(1);

        const notify = vi.fn();
        const neither = await showOutputInResults(
            {
                commandRegistry: { executeCommand: failing },
                openResultsDock: () => {
                    throw new Error('dock unavailable');
                },
                notify
            },
            4,
            'out-9'
        );
        expect(neither).toBe(false);
        expect(notify).toHaveBeenCalledWith(expect.stringContaining('Could not open Notebook Results'), 'warning');
    });

    it('produces bounded CSV export feedback when browser download APIs are unavailable', () => {
        const notify = vi.fn();
        const record = makeRecord({
            kind: 'table',
            mime: 'application/vnd.dataresource+json',
            table,
            displayTruncated: false,
            outputLimited: false
        });
        expect(defaultCsvFilename(record, false)).toBe('notebook-output-2-out-1-numeric.csv');
        expect(defaultCsvFilename({ ...record, outputId: '../bad id/?' }, true)).toBe('notebook-output-2-bad-id-spreadsheet-safe.csv');
        const ok = exportTableCsvInBrowser('out.csv', table.rows, table.columns, { spreadsheetSafe: true }, notify);
        expect(ok).toBe(false);
        expect(notify).toHaveBeenCalledWith(expect.stringContaining('CSV export is unavailable'), 'warning');
    });
});
