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

import * as React from '@theia/core/shared/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('nuke-essentials/lib/theme/browser/components', () => ({
    Tooltip: (props: { children?: unknown }) => props.children
}));

import type { PinnedResult } from '../../results/notebook-results-pins';
import type { NotebookOutputRecord, ResultOutputProjection } from '../../results/notebook-results-service';
import type { NotebookWorkbenchContext } from '../notebook-workbench-context';
import { NotebookWorkbenchInspectorPane } from './notebook-workbench-inspector-pane';

function endpointProjection(): ResultOutputProjection {
    return {
        kind: 'chart',
        mime: 'application/vnd.plotly.v1+json',
        displayTruncated: false,
        outputLimited: false,
        chart: {
            kind: 'chart',
            traces: [
                { name: 'Concrete', type: 'scatter', mode: 'lines', x: [0, 20], y: [100, 4.978706836786395], numericX: true },
                { name: 'Steel', type: 'scatter', mode: 'lines', x: [0, 20], y: [100, 0.010103940183709324], numericX: true }
            ],
            title: 'Transmission',
            xTitle: 'Thickness (cm)',
            yTitle: 'Transmission (%)',
            shortened: false,
            warnings: []
        }
    };
}

function chartRecord(overrides: Partial<NotebookOutputRecord> = {}): NotebookOutputRecord {
    const documentKey = overrides.documentKey ?? 'doc-key';
    const outputId = overrides.outputId ?? 'out-chart';
    const projection = overrides.projection ?? endpointProjection();
    return {
        identity: { documentKey, cellHandle: overrides.cellHandle ?? 5, outputId },
        documentKey,
        cellHandle: overrides.cellHandle ?? 5,
        outputId,
        cellIndex: 4,
        cellLabel: overrides.cellLabel ?? 'Cell 5 (plot)',
        cellKind: 2,
        primaryMime: 'application/vnd.plotly.v1+json',
        mimeTypes: ['application/vnd.plotly.v1+json'],
        items: [],
        bundle: { items: [] },
        projection,
        workspaceTrusted: true,
        ...(overrides.runLabel ? { runLabel: overrides.runLabel } : {})
    };
}

function makePin(overrides: Partial<PinnedResult> = {}): PinnedResult {
    return {
        pinId: overrides.pinId ?? 'pin-1',
        label: overrides.label ?? 'Cell 5 (plot) · Run 2 · application/vnd.plotly.v1+json',
        pinnedAt: overrides.pinnedAt ?? Date.UTC(2026, 11, 23, 10, 30),
        source: overrides.source ?? { documentKey: 'doc-key', cellHandle: 5, cellId: 'plot', outputId: 'out-chart' },
        outputId: overrides.outputId ?? 'out-chart',
        mime: overrides.mime ?? 'application/vnd.plotly.v1+json',
        data: overrides.data ?? { items: [] },
        detached: overrides.detached ?? false,
        ...(overrides.targetDisplayName ? { targetDisplayName: overrides.targetDisplayName } : {}),
        ...(overrides.runLabel ? { runLabel: overrides.runLabel } : {})
    };
}

interface ContextOptions {
    readonly activeTab?: 'session' | 'pins';
    readonly outputs?: readonly NotebookOutputRecord[];
    readonly selectedOutput?: { readonly documentKey: string; readonly cellHandle: number; readonly outputId: string };
    readonly selectedHandle?: number;
    readonly pins?: readonly PinnedResult[];
    readonly sessionState?: Record<string, unknown>;
    readonly selectedKernelLabel?: string;
    readonly trusted?: boolean;
}

function makeContext(options: ContextOptions = {}): NotebookWorkbenchContext {
    const outputs = options.outputs ?? [chartRecord({ runLabel: 'Run 2' })];
    const pins = options.pins ?? [];
    const selectedCell = { handle: options.selectedHandle ?? 5, cellKind: 2 };
    const model = {
        uri: { toString: () => 'file:///workspace/study.ipynb' },
        cells: [{ handle: 5, cellKind: 2, source: 'plot()', outputs: [], internalMetadata: {} }],
        metadata: {},
        readOnly: false,
        onDidDispose: () => ({ dispose: () => undefined }),
        onDidChangeContent: () => ({ dispose: () => undefined })
    };
    return {
        model,
        editorNode: undefined,
        viewModel: { selectedCell, onDidChangeSelectedCell: () => ({ dispose: () => undefined }) },
        layout: {
            subscribe: () => () => undefined,
            getLayout: () => ({ mode: 'wide' }),
            getState: () => ({ activeInspectorTab: options.activeTab ?? 'session' })
        },
        resultsService: {
            onDidChange: () => ({ dispose: () => undefined }),
            listPins: () => pins,
            projectPin: () => endpointProjection(),
            getCurrentOutput: () => outputs[0],
            requestOutputFocus: () => true
        },
        sessionService: {
            getSessionState: () => options.sessionState,
            onDidChangeSessions: () => ({ dispose: () => undefined })
        },
        executionStateService: {
            getCellExecution: () => undefined,
            onDidChangeExecution: () => ({ dispose: () => undefined })
        },
        kernelService: {
            getSelectedNotebookKernel: () => (options.selectedKernelLabel ? { label: options.selectedKernelLabel } : undefined),
            onDidChangeSelectedKernel: () => ({ dispose: () => undefined })
        },
        trustService: { onDidChangeWorkspaceTrust: () => ({ dispose: () => undefined }) },
        commandRegistry: {
            getCommand: (id: string) =>
                [
                    'nuke.notebook.chooseEnvironment',
                    'notebook.selectKernel',
                    'nuke.notebook.restart',
                    'nuke.notebook.shutdown',
                    'nuke.notebook.interrupt'
                ].includes(id)
                    ? { id, label: id }
                    : undefined,
            executeCommand: vi.fn(async () => undefined)
        },
        selectedOutput: options.selectedOutput,
        getDocumentKey: () => 'doc-key',
        getOutputs: () => outputs,
        isWorkspaceTrusted: () => options.trusted ?? true,
        getTargetDisplayName: () => undefined,
        onDidChangeOutputs: () => ({ dispose: () => undefined }),
        onDidChangeSelection: () => ({ dispose: () => undefined }),
        selectOutput: vi.fn(),
        revealCell: () => true,
        pinOutput: vi.fn(),
        unpinOutput: vi.fn(() => true),
        notify: vi.fn(),
        openResultsDock: vi.fn(async () => undefined),
        openComparison: vi.fn(async () => true)
    } as unknown as NotebookWorkbenchContext;
}

function renderPane(context: NotebookWorkbenchContext, mode: 'hidden' | 'inline' | 'sheet' = 'inline'): string {
    return renderToStaticMarkup(
        React.createElement(NotebookWorkbenchInspectorPane, {
            context,
            onClose: vi.fn(),
            layoutMode: mode
        })
    );
}

describe('NotebookWorkbenchInspectorPane markup', () => {
    it('renders Session and Pins tabs, live kernel details and the endpoint result summary without placeholder tabs', () => {
        const html = renderPane(
            makeContext({
                selectedOutput: { documentKey: 'doc-key', cellHandle: 5, outputId: 'out-chart' },
                sessionState: {
                    status: 'ready',
                    target: { displayName: 'nuke', pythonVersion: '3.13', kind: 'conda' },
                    session: { sessionId: 's', generation: 1 },
                    activeCellHandles: [],
                    queuedCellHandles: []
                }
            })
        );
        expect(html).toContain('role="tablist"');
        expect(html).toContain('Session');
        expect(html).toContain('Pins · 0');
        expect(html).not.toContain('Variables');
        expect(html).not.toContain('CELL PARAMETERS');
        expect(html).not.toContain('Max thickness');
        expect(html).toContain('nuke');
        expect(html).toContain('Idle');
        expect(html).toContain('Python 3.13 · Local kernel');
        expect(html).toContain('Select Kernel');
        expect(html).toContain('Kernel actions');
        expect(html).toContain('SELECTED RESULT');
        expect(html).toContain('Transmission');
        expect(html).toContain('Cell 5 (plot) · Run 2 · Live');
        expect(html).toContain('At 20 cm');
        expect(html).toContain('4.979%');
        expect(html).toContain('0.010%');
        expect(html).toContain('4.978706836786395%');
        expect(html).toContain('Full precision');
        expect(html).toContain('Pin');
        expect(html).toContain('Open in Results');
        expect(html).toContain('Jump to Cell');
        expect(html).toContain('aria-label="Close inspector"');
        expect(html).not.toContain('title=');
    });

    it('shows an honest no-kernel saved-output state and a multi-output chooser', () => {
        const other = chartRecord({
            outputId: 'out-text',
            projection: {
                kind: 'text',
                mime: 'text/plain',
                text: 'hello',
                byteLength: 5,
                previewByteLength: 5,
                displayTruncated: false,
                outputLimited: false
            }
        });
        const html = renderPane(
            makeContext({
                outputs: [chartRecord(), other],
                selectedHandle: 5
            })
        );
        expect(html).toContain('No kernel selected');
        expect(html).toContain('No session');
        expect(html).toContain('Saved outputs are present, but no live kernel session is connected.');
        expect(html).toContain('Saved output');
        expect(html).toContain('aria-label="Choose output to inspect"');
        expect(html).toContain('Output 1 · Chart');
        expect(html).toContain('Output 2 · Text');
    });

    it('renders the Pins tab with in-memory note, pin summary, actions and comparison controls', () => {
        const pin = makePin({ targetDisplayName: 'nuke', runLabel: 'Run 2' });
        const detached = makePin({
            pinId: 'pin-2',
            label: 'Cell 7 · Saved output',
            source: { documentKey: 'doc-key', cellHandle: 7, outputId: 'out-2' },
            detached: true
        });
        const html = renderPane(
            makeContext({
                activeTab: 'pins',
                pins: [pin, detached],
                outputs: [chartRecord({ runLabel: 'Run 2' })]
            }),
            'sheet'
        );
        expect(html).toContain('Pins · 2');
        expect(html).toContain('in-memory snapshots');
        expect(html).toContain('never modify the notebook');
        expect(html).toContain('At 20 cm: Concrete 4.979%, Steel 0.010%');
        expect(html).toContain('Source detached');
        expect(html).toContain('Inspect');
        expect(html).toContain('Baseline');
        expect(html).toContain('Latest');
        expect(html).toContain('Unpin');
        expect(html).toContain('COMPARE');
        expect(html).toContain('aria-label="Comparison baseline"');
        expect(html).toContain('aria-label="Comparison latest"');
        expect(html).toContain('Compare opens the larger Results panel.');
        expect(html).toContain('Pinned results');
        expect(html).toContain('Current outputs');
        expect(html).not.toContain('title=');
    });

    it('renders a helpful empty Pins state without a Compare control', () => {
        const html = renderPane(makeContext({ activeTab: 'pins', pins: [], outputs: [] }));
        expect(html).toContain('No pinned results yet.');
        expect(html).toContain('never modify the notebook');
        expect(html).not.toContain('COMPARE');
        expect(html).toContain('Pins · 0');
    });
});
