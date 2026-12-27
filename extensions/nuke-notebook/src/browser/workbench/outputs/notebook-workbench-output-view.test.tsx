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

import * as React from '@theia/core/shared/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('nuke-essentials/lib/theme/browser/components', () => ({
    Tooltip: (props: { children?: unknown }) => props.children
}));

import type { NotebookCellModel } from '@theia/notebook/lib/browser/view-model/notebook-cell-model';
import type { NotebookWorkbenchContext } from '../notebook-workbench-context';
import type { ParsedChart, ParsedTable } from '../../results/notebook-chart-table';
import type { PinnedResult } from '../../results/notebook-results-pins';
import type { NotebookOutputRecord, ResultOutputProjection } from '../../results/notebook-results-service';
import { WorkbenchCellOutputs } from './notebook-workbench-output-view';

function makeRecord(projection: ResultOutputProjection, overrides: Partial<NotebookOutputRecord> = {}): NotebookOutputRecord {
    const cellHandle = overrides.cellHandle ?? 3;
    const outputId = overrides.outputId ?? 'out-1';
    return {
        identity: { documentKey: 'doc-1', cellHandle, outputId, ...(overrides.identity ?? {}) },
        documentKey: 'doc-1',
        cellHandle,
        outputId,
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
}

const numericChart: ParsedChart = {
    kind: 'chart',
    traces: [
        { name: 'Concrete', type: 'scatter', mode: 'lines', x: [0, 1, 2], y: [100, 50, 25], numericX: true },
        { name: 'Steel', type: 'scatter', mode: 'lines', x: [0, 1, 2], y: [100, 20, 4], numericX: true }
    ],
    title: 'Transmission',
    xTitle: 'Thickness (cm)',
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
        { trace: 'Concrete', x: 0, y: 4.9 },
        { trace: 'Steel', x: 20, y: 0.01 }
    ],
    totalRows: 250,
    previewRows: 2,
    truncated: true,
    warnings: []
};

function makeContext(
    options: {
        readonly pins?: PinnedResult[];
        readonly selectedOutput?: { documentKey: string; cellHandle: number; outputId: string };
    } = {}
) {
    const pins = options.pins ?? [];
    const context = {
        selectedOutput: options.selectedOutput,
        resultsService: {
            listPins: () => pins,
            onDidChange: () => ({ dispose: () => undefined })
        },
        onDidChangeSelection: () => ({ dispose: () => undefined }),
        selectOutput: vi.fn(),
        notify: vi.fn(),
        pinOutput: vi.fn(),
        unpinOutput: vi.fn(() => true),
        commandRegistry: { executeCommand: vi.fn(async () => undefined) },
        openResultsDock: vi.fn(async () => undefined)
    };
    return { context: context as unknown as NotebookWorkbenchContext, raw: context, pins };
}

function renderOutputs(
    records: readonly NotebookOutputRecord[],
    options: {
        readonly contextOptions?: Parameters<typeof makeContext>[0];
        readonly outputVisible?: boolean;
        readonly hasRawOutputs?: boolean;
    } = {}
): { readonly html: string; readonly harness: ReturnType<typeof makeContext> } {
    const harness = makeContext(options.contextOptions);
    const cell = {
        handle: 3,
        outputs: options.hasRawOutputs === false ? [] : [{ outputId: 'out-1', outputs: [] }],
        outputVisible: options.outputVisible ?? true
    } as unknown as NotebookCellModel;
    const html = renderToStaticMarkup(
        React.createElement(WorkbenchCellOutputs, {
            context: harness.context,
            cell,
            records,
            hasRawOutputs: options.hasRawOutputs ?? records.length > 0,
            outputVisible: options.outputVisible ?? true,
            onShowOutputs: () => undefined
        })
    );
    return { html, harness };
}

function pinForRecord(record: NotebookOutputRecord): PinnedResult {
    return {
        pinId: 'pin-1',
        label: 'Cell 1 · Saved output · chart',
        pinnedAt: 1,
        source: { ...record.identity },
        outputId: record.outputId,
        mime: record.primaryMime,
        data: {},
        detached: false
    };
}

describe('Workbench inline outputs', () => {
    it('renders plain text outputs host-side with safe escaping, tone classes and model order', () => {
        const plain = makeRecord(
            {
                kind: 'text',
                mime: 'text/plain',
                text: 'hello <script>alert(1)</script>',
                byteLength: 34,
                previewByteLength: 34,
                displayTruncated: false,
                outputLimited: false
            },
            { outputId: 'out-text' }
        );
        const stderr = makeRecord(
            {
                kind: 'text',
                mime: 'application/vnd.jupyter.stderr',
                text: 'warning text\n',
                byteLength: 13,
                previewByteLength: 13,
                displayTruncated: false,
                outputLimited: false
            },
            { outputId: 'out-err', primaryMime: 'application/vnd.jupyter.stderr' }
        );
        const { html } = renderOutputs([plain, stderr], {
            contextOptions: { selectedOutput: { documentKey: 'doc-1', cellHandle: 3, outputId: 'out-text' } }
        });
        expect(html).toContain('class="nuke-notebook-workbench-cell-outputs"');
        expect(html).toContain('role="list"');
        expect(html).toContain('data-output-id="out-text"');
        expect(html).toContain('data-cell-handle="3"');
        expect(html).toContain('data-output-kind="text"');
        expect(html).toContain('data-selected="true"');
        expect(html).toContain('class="nuke-notebook-workbench-output-text nuke-notebook-workbench-output-text-text"');
        expect(html).toContain('hello &lt;script&gt;alert(1)&lt;/script&gt;');
        expect(html).not.toContain('<script>');
        expect(html).toContain('nuke-notebook-workbench-output-tone-stderr');
        expect(html).toContain('warning text');
        expect(html.indexOf('data-output-id="out-text"')).toBeLessThan(html.indexOf('data-output-id="out-err"'));
    });

    it('renders an inline chart with a genuine header, Plot/Table/Pin controls and no duplicate SVG title', () => {
        const record = makeRecord(
            { kind: 'chart', mime: 'application/vnd.plotly.v1+json', chart: numericChart, displayTruncated: false, outputLimited: false },
            { outputId: 'out-chart', primaryMime: 'application/vnd.plotly.v1+json' }
        );
        const { html } = renderOutputs([record]);
        expect(html).toContain('class="nuke-notebook-workbench-inline-chart"');
        expect(html).toContain('data-output-kind="chart"');
        expect(html).toContain('nuke-notebook-workbench-output-title">Transmission<');
        expect(html).toContain('aria-label="Plot"');
        expect(html).toContain('aria-label="Table"');
        expect(html).toContain('aria-label="Pin result"');
        expect(html).toContain('aria-pressed="true"');
        expect(html).toContain('class="nuke-notebook-chart-svg"');
        expect(html).toContain('viewBox="0 0 560 256"');
        expect(html).not.toContain('nuke-notebook-chart-title');
        expect(html).not.toContain('<script');
    });

    it('omits the Table control for categorical charts and keeps PNG images passive and unbounded by fake headers', () => {
        const categorical = makeRecord(
            {
                kind: 'chart',
                mime: 'application/vnd.plotly.v1+json',
                chart: categoricalChart,
                displayTruncated: false,
                outputLimited: false
            },
            { outputId: 'out-cat' }
        );
        const png = makeRecord(
            {
                kind: 'image',
                mime: 'image/png',
                data: 'iVBORw0KGgo=',
                encoding: 'base64',
                byteLength: 8,
                width: 12,
                height: 8,
                pixels: 96,
                displayTruncated: false,
                outputLimited: false
            },
            { outputId: 'out-png' }
        );
        const { html } = renderOutputs([categorical, png]);
        expect(html).toContain('aria-label="Plot"');
        expect(html).not.toContain('aria-label="Table"');
        expect(html).toContain('nuke-notebook-image-view');
        expect(html).toContain('Inspect image');
        expect(html).not.toContain('data-output-id="out-png" data-output-kind="chart"');
        expect(html).toContain('data-output-kind="image"');
        expect(html).toContain('alt="Notebook output image (image/png, 12 by 8 pixels)"');
        expect(html).toContain('src="data:image/png;base64,iVBORw0KGgo="');
        expect(html.match(/class="nuke-notebook-workbench-inline-chart"/g)).toHaveLength(1);
        const imageOutputStart = html.indexOf('data-output-id="out-png"');
        expect(html.slice(imageOutputStart)).not.toContain('nuke-notebook-workbench-inline-chart');
        expect(html.slice(imageOutputStart)).not.toContain('aria-label="Table"');
    });

    it('renders table outputs with honest preview scope, export controls and a Pin action', () => {
        const record = makeRecord(
            { kind: 'table', mime: 'application/vnd.dataresource+json', table, displayTruncated: false, outputLimited: false },
            { outputId: 'out-table', primaryMime: 'application/vnd.dataresource+json' }
        );
        const { html } = renderOutputs([record]);
        expect(html).toContain('class="nuke-notebook-workbench-inline-table"');
        expect(html).toContain('data-output-kind="table"');
        expect(html).toContain('role="grid"');
        expect(html).toContain('Showing the first 2 of 250 rows. Search and sort cover the preview rows only.');
        expect(html).toContain('Export CSV (raw numeric)');
        expect(html).toContain('Export CSV (spreadsheet-safe)');
        expect(html).toContain('Copy selection');
        expect(html).toContain('aria-label="Pin result"');
        expect(html).not.toContain('aria-label="Table"');
        expect(html).not.toContain('<script');
    });

    it('shows pinned state and keeps untrusted or unknown outputs inert with Show in Results', () => {
        const chartRecord = makeRecord(
            { kind: 'chart', mime: 'application/vnd.plotly.v1+json', chart: numericChart, displayTruncated: false, outputLimited: false },
            { outputId: 'out-pinned' }
        );
        const pinned = renderOutputs([chartRecord], { contextOptions: { pins: [pinForRecord(chartRecord)] } }).html;
        expect(pinned).toContain('aria-label="Unpin result"');
        expect(pinned).toContain('nuke-notebook-workbench-output-pin-pinned');
        expect(pinned).toContain('aria-pressed="true"');

        const placeholderRecord = makeRecord(
            {
                kind: 'placeholder',
                mime: 'application/vnd.plotly.v1+json',
                reason: 'untrusted',
                message: '[Output not rendered: application/vnd.plotly.v1+json (123 bytes) — output requires a trusted workspace]',
                displayTruncated: false,
                outputLimited: false
            },
            { outputId: 'out-untrusted', workspaceTrusted: false }
        );
        const placeholder = renderOutputs([placeholderRecord]).html;
        expect(placeholder).toContain('data-output-kind="placeholder"');
        expect(placeholder).toContain('output requires a trusted workspace');
        expect(placeholder).toContain('Show in Results');
        expect(placeholder).not.toContain('nuke-notebook-chart-svg');
        expect(placeholder).not.toContain('<script');
        expect(placeholder).not.toContain('<img');
    });

    it('indexes unnamed multiple outputs and renders a compact collapsed row when outputs are hidden', () => {
        const first = makeRecord(
            {
                kind: 'chart',
                mime: 'application/vnd.plotly.v1+json',
                chart: categoricalChart,
                displayTruncated: false,
                outputLimited: false
            },
            { outputId: 'a' }
        );
        const second = makeRecord(
            {
                kind: 'chart',
                mime: 'application/vnd.plotly.v1+json',
                chart: categoricalChart,
                displayTruncated: false,
                outputLimited: false
            },
            { outputId: 'b' }
        );
        const multi = renderOutputs([first, second]).html;
        expect(multi).toContain('Output 1');
        expect(multi).toContain('Output 2');

        const collapsed = renderOutputs([first, second], { outputVisible: false }).html;
        expect(collapsed).toContain('nuke-notebook-workbench-collapsed-outputs');
        expect(collapsed).toContain('aria-expanded="false"');
        expect(collapsed).toContain('Outputs hidden · Show 2 outputs');
        expect(collapsed).not.toContain('class="nuke-notebook-workbench-output ');
        expect(collapsed).not.toContain('role="list"');

        const empty = renderOutputs([], { hasRawOutputs: false }).html;
        expect(empty).toBe('');
    });

    it('reads records from the context cache when no preloaded records are provided', () => {
        const record = makeRecord({
            kind: 'text',
            mime: 'text/plain',
            text: 'context cached output',
            byteLength: 21,
            previewByteLength: 21,
            displayTruncated: false,
            outputLimited: false
        });
        const harness = makeContext();
        const context = {
            ...harness.raw,
            getOutputsForCell: (handle: number) => (handle === 3 ? [record] : [])
        } as unknown as NotebookWorkbenchContext;
        const cell = {
            handle: 3,
            outputs: [{ outputId: 'out-1', outputs: [] }],
            outputVisible: true
        } as unknown as NotebookCellModel;
        const html = renderToStaticMarkup(
            React.createElement(WorkbenchCellOutputs, {
                context,
                cell,
                outputVisible: true,
                onShowOutputs: () => undefined
            })
        );
        expect(html).toContain('context cached output');
        expect(html).toContain('data-output-id="out-1"');
    });
});
