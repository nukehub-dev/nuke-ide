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
vi.mock('@theia/notebook/lib/browser/view/notebook-cell-editor', () => ({
    CellEditor: (props: {
        readonly cell: { readonly handle: number };
        readonly notebookModel: { readonly uri?: { toString(): string } };
        readonly notebookViewModel?: unknown;
        readonly monacoServices?: unknown;
        readonly notebookContextManager?: unknown;
        readonly notebookCellEditorService?: unknown;
        readonly notebookViewportService?: unknown;
        readonly fontInfo?: unknown;
        readonly workbenchCodeWrapping?: boolean;
    }) => (
        <div
            className="theia-notebook-cell-editor"
            data-cell-editor
            data-handle={String(props.cell.handle)}
            data-has-model={props.notebookModel ? 'true' : 'false'}
            data-has-view-model={props.notebookViewModel ? 'true' : 'false'}
            data-has-monaco={props.monacoServices ? 'true' : 'false'}
            data-has-context-manager={props.notebookContextManager ? 'true' : 'false'}
            data-has-editor-service={props.notebookCellEditorService ? 'true' : 'false'}
            data-has-font-info={props.fontInfo === undefined ? 'false' : 'true'}
            data-editor-wrapping={props.workbenchCodeWrapping ? 'on' : 'off'}
        />
    )
}));

import type { NotebookCellModel } from '@theia/notebook/lib/browser/view-model/notebook-cell-model';
import type { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import type { NotebookWorkbenchContext } from '../notebook-workbench-context';
import type { NotebookOutputRecord } from '../../results/notebook-results-service';
import { NotebookCellExecutionState } from '@theia/notebook/lib/common';
import {
    WorkbenchCellStatusBarItems,
    WorkbenchCodeCell,
    executeWorkbenchCell,
    statusBarContentChangeRequiresRefresh,
    stopWorkbenchCell
} from './notebook-workbench-code-cell';
import { formatCellDuration, formatExecutionCount, resolveWorkbenchCellRunStatus } from '../notebook-workbench-cell-model';

function makeRecord(outputId = 'out-1'): NotebookOutputRecord {
    return {
        identity: { documentKey: 'doc-1', cellHandle: 3, outputId },
        documentKey: 'doc-1',
        cellHandle: 3,
        outputId,
        cellIndex: 0,
        cellLabel: 'Cell 1',
        cellKind: 0,
        primaryMime: 'text/plain',
        mimeTypes: ['text/plain'],
        items: [],
        bundle: { items: [], outputType: 'stream' },
        projection: {
            kind: 'text',
            mime: 'text/plain',
            text: 'saved result',
            byteLength: 13,
            previewByteLength: 13,
            displayTruncated: false,
            outputLimited: false
        },
        workspaceTrusted: true
    };
}

interface CellSetupOptions {
    readonly internalMetadata?: Record<string, unknown>;
    readonly outputVisible?: boolean;
    readonly outputs?: unknown[];
    readonly records?: NotebookOutputRecord[];
    readonly executionStateService?: unknown;
    readonly readOnly?: boolean;
    readonly statusItems?: unknown[];
    readonly codeWrapping?: boolean;
}

function makeSetup(options: CellSetupOptions = {}) {
    const cell = {
        handle: 3,
        cellKind: 0,
        language: 'python',
        uri: { toString: () => 'file:///notebook.ipynb#cell-3' },
        outputs: options.outputs ?? [],
        outputVisible: options.outputVisible ?? true,
        internalMetadata: {
            executionOrder: options.internalMetadata?.executionOrder,
            lastRunSuccess: options.internalMetadata?.lastRunSuccess,
            runStartTime: options.internalMetadata?.runStartTime,
            runEndTime: options.internalMetadata?.runEndTime
        },
        onDidChangeInternalMetadata: () => ({ dispose: () => undefined }),
        onDidChangeOutputVisibility: () => ({ dispose: () => undefined })
    };
    const model = {
        readOnly: options.readOnly ?? false,
        cells: [cell],
        viewType: 'jupyter-notebook',
        uri: { toString: () => 'file:///notebook.ipynb' },
        onContentChanged: () => ({ dispose: () => undefined })
    };
    const records = options.records ?? [];
    const context = {
        codeWrapping: options.codeWrapping === true,
        onDidChangeViewState: () => ({ dispose: () => undefined }),
        getOutputsForCell: (handle: number) => (handle === 3 ? records : []),
        onDidChangeOutputs: () => ({ dispose: () => undefined }),
        onDidChangeSelection: () => ({ dispose: () => undefined }),
        selectedOutput: undefined,
        resultsService: {
            listPins: () => [],
            onDidChange: () => ({ dispose: () => undefined })
        },
        notify: vi.fn(),
        selectOutput: vi.fn(),
        pinOutput: vi.fn(),
        unpinOutput: vi.fn(() => true),
        commandRegistry: { executeCommand: vi.fn(async () => undefined) },
        openResultsDock: vi.fn(async () => undefined)
    };
    const commandRegistry = { executeCommand: vi.fn(async () => undefined) };
    const props = {
        notebookModel: model as unknown as NotebookModel,
        cell: cell as unknown as NotebookCellModel,
        handle: 3,
        context: context as unknown as NotebookWorkbenchContext,
        monacoServices: {},
        notebookViewModel: {},
        notebookContextManager: {},
        notebookCellEditorService: {},
        notebookViewportService: undefined,
        fontInfo: undefined,
        commandRegistry: commandRegistry as never,
        executionStateService: options.executionStateService as never,
        notebookCellStatusBarService: options.statusItems
            ? ({
                  getStatusBarItemsForCell: async () => [{ items: options.statusItems }],
                  onDidChangeItems: () => ({ dispose: () => undefined })
              } as never)
            : undefined,
        labelParser: undefined,
        persistentActions: undefined
    };
    return { cell, model, context, records, commandRegistry, props };
}

function renderCard(options: CellSetupOptions = {}, extraProps: Record<string, unknown> = {}): string {
    const setup = makeSetup(options);
    return renderToStaticMarkup(React.createElement(WorkbenchCodeCell, { ...setup.props, ...extraProps } as never));
}

describe('workbench code cell run status model', () => {
    it('formats execution counts without a stray zero and preserves valid zero counts', () => {
        expect(formatExecutionCount(undefined)).toBe('[ ]');
        expect(formatExecutionCount(null)).toBe('[ ]');
        expect(formatExecutionCount(Number.NaN)).toBe('[ ]');
        expect(formatExecutionCount(0)).toBe('[0]');
        expect(formatExecutionCount(12)).toBe('[12]');
    });

    it('formats only real durations and rejects missing/invalid timestamps', () => {
        expect(formatCellDuration(undefined)).toBeUndefined();
        expect(formatCellDuration(Number.NaN)).toBeUndefined();
        expect(formatCellDuration(-1)).toBeUndefined();
        expect(formatCellDuration(0)).toBe('0.0 s');
        expect(formatCellDuration(500)).toBe('0.5 s');
        expect(formatCellDuration(1234)).toBe('1.2 s');
    });

    it('derives queued, executing, interrupting, success, failed and idle states from real metadata', () => {
        const idle = resolveWorkbenchCellRunStatus({ cellExists: true });
        expect(idle).toMatchObject({ phase: 'idle', state: 'idle', running: false, countLabel: '[ ]', runActionLabel: 'Run cell' });
        expect(idle.durationLabel).toBeUndefined();

        const savedNoTimestamps = resolveWorkbenchCellRunStatus({ lastRunSuccess: true, executionOrder: 2 });
        expect(savedNoTimestamps).toMatchObject({ state: 'success', statusIcon: 'check', countLabel: '[2]', tone: 'success' });
        expect(savedNoTimestamps.durationLabel).toBeUndefined();

        const savedWithTimestamps = resolveWorkbenchCellRunStatus({
            lastRunSuccess: false,
            executionOrder: 0,
            runStartTime: 1000,
            runEndTime: 1500
        });
        expect(savedWithTimestamps).toMatchObject({
            state: 'failed',
            statusIcon: 'error',
            countLabel: '[0]',
            durationLabel: '0.5 s',
            tone: 'failed'
        });

        const queued = resolveWorkbenchCellRunStatus({
            executionState: 2,
            executionOrder: 3,
            cellExists: true
        });
        expect(queued).toMatchObject({
            phase: 'queued',
            state: 'queued',
            running: true,
            statusIcon: 'clock',
            metaLabel: 'Queued',
            runActionLabel: 'Stop cell execution',
            runDisabled: false
        });

        const executing = resolveWorkbenchCellRunStatus({
            executionState: 3,
            executionOrder: 4,
            runStartTime: 1000,
            liveElapsedMs: 850
        });
        expect(executing).toMatchObject({ phase: 'executing', state: 'executing', running: true, durationLabel: '0.8 s' });

        const interrupting = resolveWorkbenchCellRunStatus({
            executionState: 3,
            interruptRequested: true,
            liveElapsedMs: 200
        });
        expect(interrupting).toMatchObject({
            phase: 'interrupting',
            state: 'interrupting',
            running: true,
            metaLabel: 'Interrupting…'
        });

        const readOnly = resolveWorkbenchCellRunStatus({ readOnly: true, cellExists: true });
        expect(readOnly.runDisabled).toBe(true);
        expect(readOnly.runTooltip).toContain('read-only');
        const missing = resolveWorkbenchCellRunStatus({ readOnly: false, cellExists: false });
        expect(missing.runDisabled).toBe(true);
        expect(missing.runTooltip).toContain('no longer in the notebook');
    });

    it('invokes the stock execute and stop commands with explicit model and cell arguments', async () => {
        const registry = { executeCommand: vi.fn(async () => undefined) };
        const model = {} as NotebookModel;
        const cell = {} as NotebookCellModel;
        await executeWorkbenchCell(registry, model, cell);
        expect(registry.executeCommand).toHaveBeenCalledWith('notebook.cell.execute-cell', model, cell);
        await stopWorkbenchCell(registry, model, cell);
        expect(registry.executeCommand).toHaveBeenCalledWith('notebook.cell.stop-cell-execution', model, cell);
    });
});

describe('WorkbenchCodeCell rendering', () => {
    it('renders a unified card with the real editor, circular run button and no stray zero footer', () => {
        const html = renderCard(
            {},
            {
                persistentActions: (
                    <button type="button" aria-label="Cell actions">
                        …
                    </button>
                )
            }
        );
        expect(html).toContain('class="theia-notebook-cell-with-sidebar nuke-notebook-workbench-code-card"');
        expect(html).toContain('nuke-notebook-workbench-code-source');
        expect(html).toContain('theia-notebook-cell-editor-container nuke-notebook-workbench-code-editor');
        expect(html).toContain('nuke-notebook-workbench-code-gutter');
        expect(html).toContain('aria-label="Run cell"');
        expect(html).toContain('codicon-play');
        expect(html).toContain('nuke-notebook-workbench-execution-count');
        expect(html).toContain('[ ]');
        expect(html).not.toContain('notebook-cell-status');
        expect(html).not.toMatch(/\btitle=/);
        expect(html).toContain('data-cell-editor');
        expect(html).toContain('data-handle="3"');
        expect(html).toContain('data-has-model="true"');
        expect(html).toContain('data-has-view-model="true"');
        expect(html).toContain('data-has-monaco="true"');
        expect(html).toContain('data-has-context-manager="true"');
        expect(html).toContain('data-has-editor-service="true"');
        expect(html).toContain('aria-label="Cell actions"');
        expect(html).not.toContain('nuke-notebook-workbench-cell-outputs');
        expect(html).toContain('data-code-wrapping="off"');
        expect(html).toContain('data-editor-wrapping="off"');
        const wrapped = renderCard({ codeWrapping: true });
        expect(wrapped).toContain('data-code-wrapping="on"');
        expect(wrapped).toContain('data-editor-wrapping="on"');
    });

    it('shows saved success/failed metadata and durations only from real run timestamps', () => {
        const success = renderCard({
            internalMetadata: { executionOrder: 1, lastRunSuccess: true, runStartTime: 1000, runEndTime: 1300 }
        });
        expect(success).toContain('data-execution-state="success"');
        expect(success).toContain('codicon-check');
        expect(success).toContain('0.3 s');
        expect(success).toContain('[1]');
        expect(success).toContain('nuke-notebook-workbench-code-meta-success');

        const failed = renderCard({
            internalMetadata: { executionOrder: 0, lastRunSuccess: false, runStartTime: 1000, runEndTime: 2000 }
        });
        expect(failed).toContain('data-execution-state="failed"');
        expect(failed).toContain('codicon-error');
        expect(failed).toContain('1.0 s');
        expect(failed).toContain('[0]');

        const savedWithoutTimestamps = renderCard({ internalMetadata: { lastRunSuccess: true } });
        expect(savedWithoutTimestamps).toContain('data-execution-state="success"');
        expect(savedWithoutTimestamps).not.toContain('nuke-notebook-workbench-code-duration');
    });

    it('switches the gutter to stop for queued and executing cells', () => {
        const executingService = {
            getCellExecution: () => ({ state: NotebookCellExecutionState.Executing }),
            onDidChangeExecution: () => ({ dispose: () => undefined })
        };
        const executing = renderCard({ executionStateService: executingService, internalMetadata: { executionOrder: 5 } });
        expect(executing).toContain('data-execution-state="executing"');
        expect(executing).toContain('aria-label="Stop cell execution"');
        expect(executing).toContain('codicon-debug-stop');
        expect(executing).toContain('codicon-sync');
        expect(executing).toContain('[5]');

        const queuedService = {
            getCellExecution: () => ({ state: NotebookCellExecutionState.Pending }),
            onDidChangeExecution: () => ({ dispose: () => undefined })
        };
        const queued = renderCard({ executionStateService: queuedService });
        expect(queued).toContain('data-execution-state="queued"');
        expect(queued).toContain('aria-label="Stop cell execution"');
        expect(queued).toContain('Queued');
    });

    it('renders host-rendered outputs in the card and a compact reveal row when outputs are collapsed', () => {
        const record = makeRecord();
        const rawOutputs = [{ outputId: 'out-1', outputs: [] }];
        const visible = renderCard({
            outputs: rawOutputs,
            records: [record],
            outputVisible: true,
            internalMetadata: { executionOrder: 1 }
        });
        expect(visible).toContain('data-has-outputs="true"');
        expect(visible).toContain('class="nuke-notebook-workbench-cell-outputs"');
        expect(visible).toContain('class="nuke-notebook-workbench-output-text nuke-notebook-workbench-output-text-text"');
        expect(visible).toContain('saved result');
        expect(visible).toContain('data-output-id="out-1"');

        const collapsed = renderCard({
            outputs: rawOutputs,
            records: [record],
            outputVisible: false
        });
        expect(collapsed).toContain('nuke-notebook-workbench-collapsed-outputs');
        expect(collapsed).toContain('Outputs hidden · Show 1 output');
        expect(collapsed).not.toContain('nuke-notebook-workbench-cell-outputs');
    });

    it('renders stock status bar items only when present (no stray zero bug)', () => {
        const commandRegistry = { executeCommand: vi.fn() } as never;
        expect(renderToStaticMarkup(React.createElement(WorkbenchCellStatusBarItems, { items: [], commandRegistry }))).toBe('');
        const html = renderToStaticMarkup(
            React.createElement(WorkbenchCellStatusBarItems, {
                items: [{ alignment: 1, text: 'Kernel $(check)', command: 'test.command' }],
                commandRegistry
            })
        );
        expect(html).toContain('nuke-notebook-workbench-cell-status-bar');
        expect(html).toContain('Kernel');
        expect(html).toContain('$(check)');
        expect(html).not.toMatch(/\btitle=/);
    });

    it('refreshes status bar items only for structural or same-index content changes', () => {
        expect(statusBarContentChangeRequiresRefresh(undefined, 3)).toBe(false);
        expect(statusBarContentChangeRequiresRefresh([], 3)).toBe(false);
        expect(statusBarContentChangeRequiresRefresh([{ kind: 10, index: 3 }], 3)).toBe(false);
        expect(statusBarContentChangeRequiresRefresh([{ kind: 8, index: 3 }], 3)).toBe(false);
        expect(statusBarContentChangeRequiresRefresh([{ kind: 12, index: 2 }], 3)).toBe(false);
        expect(statusBarContentChangeRequiresRefresh([{ kind: 12, index: 3 }], 3)).toBe(true);
        expect(statusBarContentChangeRequiresRefresh([{ kind: 5, index: 3 }], 3)).toBe(true);
        expect(statusBarContentChangeRequiresRefresh([{ kind: 1 }], 3)).toBe(true);
        expect(statusBarContentChangeRequiresRefresh([{ kind: 2, index: 0 }], 3)).toBe(true);
    });
});
