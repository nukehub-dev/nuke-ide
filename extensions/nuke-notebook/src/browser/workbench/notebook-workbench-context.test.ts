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
import { NotebookCellsChangeType } from '@theia/notebook/lib/common';
import { NUKE_NOTEBOOK_PARAMETERS_VERSION, computeParameterSourceVersion } from '../../common/notebook-parameters';
import { NUKE_NOTEBOOK_METADATA_NAMESPACE } from '../../common/notebook-file-contract';

vi.mock('@theia/core/lib/browser', () => ({
    ApplicationShell: class ApplicationShell {},
    WidgetManager: class WidgetManager {}
}));
vi.mock('@theia/core/lib/common/message-service', () => ({ MessageService: class MessageService {} }));
vi.mock('@theia/workspace/lib/browser/workspace-trust-service', () => ({
    WorkspaceTrustService: class WorkspaceTrustService {}
}));
vi.mock('@theia/workspace/lib/browser', () => ({ WorkspaceService: class WorkspaceService {} }));
vi.mock('@theia/notebook/lib/browser/notebook-editor-widget', () => ({
    NotebookEditorWidget: class NotebookEditorWidget {}
}));
vi.mock('@theia/notebook/lib/browser/service/notebook-editor-widget-service', () => ({
    NotebookEditorWidgetService: class NotebookEditorWidgetService {}
}));
vi.mock('@theia/notebook/lib/browser/service/notebook-execution-state-service', () => ({
    NotebookExecutionStateService: class NotebookExecutionStateService {}
}));
vi.mock('@theia/notebook/lib/browser/service/notebook-kernel-service', () => ({
    NotebookKernelService: class NotebookKernelService {}
}));
vi.mock('@theia/notebook/lib/browser/view-model/notebook-view-model', () => ({
    NotebookViewModel: class NotebookViewModel {}
}));
vi.mock('../notebook-session-service', () => ({ NotebookSessionService: class NotebookSessionService {} }));
vi.mock('../results/notebook-results-service', () => ({ NotebookResultsService: class NotebookResultsService {} }));
vi.mock('../results/notebook-artifact-service', () => ({ NotebookArtifactService: class NotebookArtifactService {} }));
vi.mock('../results/notebook-results-widget-model', () => ({ NOTEBOOK_RESULTS_WIDGET_ID: 'nuke-notebook-results' }));
vi.mock('../../common/notebook-commands', () => ({
    NOTEBOOK_COMMANDS: { TOGGLE_RESULTS: { id: 'nuke.notebook.toggleResults' } }
}));
vi.mock('./layout/notebook-workbench-layout-controller', () => ({
    WorkbenchLayoutController: class WorkbenchLayoutController {
        dispose(): void {
            // no-op
        }
        notifyNotebookChanged(): void {
            // no-op
        }
    }
}));
vi.mock('./notebook-workbench-registry', () => ({ NotebookWorkbenchRegistry: class NotebookWorkbenchRegistry {} }));

import { NotebookWorkbenchContext } from './notebook-workbench-context';

type Listener<T> = (value: T) => void;

function makeEvent<T = void>() {
    const listeners = new Set<Listener<T>>();
    return {
        event(listener: Listener<T>) {
            listeners.add(listener);
            return {
                dispose: () => {
                    listeners.delete(listener);
                }
            };
        },
        fire(value?: T) {
            for (const listener of [...listeners]) {
                listener(value as T);
            }
        }
    };
}

function makeFakeCell(handle: number) {
    const outputsEvent = makeEvent<void>();
    const outputItemsEvent = makeEvent<void>();
    const internalMetadataEvent = makeEvent<void>();
    const outputVisibilityEvent = makeEvent<boolean>();
    const cell = {
        handle,
        uri: { toString: () => `file:///notebook.ipynb#cell-${handle}` },
        cellKind: 0,
        source: `value = ${handle}`,
        outputs: [],
        internalMetadata: {},
        onDidChangeOutputs: outputsEvent.event,
        onDidChangeOutputItems: outputItemsEvent.event,
        onDidChangeInternalMetadata: internalMetadataEvent.event,
        onDidChangeOutputVisibility: outputVisibilityEvent.event
    };
    return { cell, outputsEvent, outputItemsEvent, internalMetadataEvent, outputVisibilityEvent };
}

function makeHarness(handles: readonly number[]) {
    const cells = handles.map(makeFakeCell);
    const contentEvent = makeEvent<readonly { kind?: number; index?: number }[]>();
    const contentChangedEvent = makeEvent<void>();
    const disposeEvent = makeEvent<void>();
    const readOnlyEvent = makeEvent<void>();
    const selectedCellEvent = makeEvent<void>();
    const resultsChangedEvent = makeEvent<void>();

    const model = {
        uri: { toString: () => 'file:///notebook.ipynb' },
        cells: cells.map((entry) => entry.cell),
        readOnly: false,
        onDidChangeContent: contentEvent.event,
        onContentChanged: contentChangedEvent.event,
        onDidDispose: disposeEvent.event,
        onDidChangeReadOnly: readOnlyEvent.event
    };
    const viewModel = {
        selectedCell: undefined as unknown,
        cellViewModels: new Map(),
        onDidChangeSelectedCell: selectedCellEvent.event
    };

    let outputRecords: Array<{
        documentKey: string;
        cellHandle: number;
        outputId: string;
        primaryMime: string;
        identity: { documentKey: string; cellHandle: number; outputId: string; revision: number };
    }> = [];
    let listOutputsCalls = 0;
    const rebuildRecords = (): void => {
        outputRecords = cells.map(({ cell }) => ({
            documentKey: 'doc-1',
            cellHandle: cell.handle,
            outputId: `out-${cell.handle}`,
            primaryMime: 'text/plain',
            identity: {
                documentKey: 'doc-1',
                cellHandle: cell.handle,
                outputId: `out-${cell.handle}`,
                revision: 1
            }
        }));
    };
    rebuildRecords();

    const resultsService = {
        listOutputs: () => {
            listOutputsCalls += 1;
            return outputRecords;
        },
        getDocumentKey: () => 'doc-1',
        listPins: () => [],
        onDidChange: resultsChangedEvent.event,
        pinOutput: () => ({ ok: true as const, pin: {} }),
        unpinOutput: () => true
    };

    const context = new NotebookWorkbenchContext();
    const internals = context as unknown as {
        viewModel: typeof viewModel;
        resultsService: typeof resultsService;
    };
    internals.viewModel = viewModel;
    internals.resultsService = resultsService;
    context.attach(model as never, {} as HTMLElement);

    return {
        context,
        model,
        viewModel,
        cells,
        contentEvent,
        contentChangedEvent,
        disposeEvent,
        selectedCellEvent,
        resultsChangedEvent,
        resultsService,
        listOutputsCalls: () => listOutputsCalls,
        bumpRevision: (cellHandle: number) => {
            outputRecords = outputRecords.map((record) =>
                record.cellHandle === cellHandle
                    ? {
                          ...record,
                          identity: { ...record.identity, revision: record.identity.revision + 1 }
                      }
                    : record
            );
        }
    };
}

describe('NotebookWorkbenchContext handle-scoped events', () => {
    it('notifies only the affected cell for output streaming while preserving the legacy global event and clean cell cache', () => {
        const harness = makeHarness([1, 2, 3]);
        const { context, cells } = harness;
        const globalListener = { calls: 0 };
        const cell1 = { calls: 0 };
        const cell2 = { calls: 0 };
        context.onDidChangeOutputs(() => {
            globalListener.calls += 1;
        });
        context.onDidChangeOutputsForCell(1, () => {
            cell1.calls += 1;
        });
        context.onDidChangeOutputsForCell(2, () => {
            cell2.calls += 1;
        });

        const initial1 = context.getOutputsForCell(1);
        const initial2 = context.getOutputsForCell(2);
        expect(initial1.map((record) => record.outputId)).toEqual(['out-1']);
        expect(initial2.map((record) => record.outputId)).toEqual(['out-2']);
        expect(harness.listOutputsCalls()).toBe(1);

        harness.bumpRevision(1);
        cells[0].outputItemsEvent.fire();

        expect(globalListener.calls).toBe(1);
        expect(cell1.calls).toBe(1);
        expect(cell2.calls).toBe(0);

        const updated1 = context.getOutputsForCell(1);
        expect(updated1.map((record) => record.identity.revision)).toEqual([2]);
        expect(harness.listOutputsCalls()).toBe(2);
        const unchanged2 = context.getOutputsForCell(2);
        expect(unchanged2).toBe(initial2);
        expect(harness.listOutputsCalls()).toBe(2);
    });

    it('scopes cell and output selection to the old and new cells only', () => {
        const harness = makeHarness([1, 2, 3]);
        const { context, viewModel, cells } = harness;
        const global = { calls: 0 };
        const cellSelection = new Map<number, number>([
            [1, 0],
            [2, 0],
            [3, 0]
        ]);
        context.onDidChangeSelection(() => {
            global.calls += 1;
        });
        for (const handle of [1, 2, 3]) {
            context.onDidChangeSelectionForCell(handle, () => {
                cellSelection.set(handle, (cellSelection.get(handle) ?? 0) + 1);
            });
        }

        viewModel.selectedCell = cells[0].cell;
        harness.selectedCellEvent.fire();
        expect(global.calls).toBe(1);
        expect(cellSelection.get(1)).toBe(1);
        expect(cellSelection.get(2)).toBe(0);
        expect(cellSelection.get(3)).toBe(0);

        viewModel.selectedCell = cells[1].cell;
        harness.selectedCellEvent.fire();
        expect(global.calls).toBe(2);
        expect(cellSelection.get(1)).toBe(2);
        expect(cellSelection.get(2)).toBe(1);
        expect(cellSelection.get(3)).toBe(0);

        context.selectOutput(1, 'out-1');
        expect(global.calls).toBe(3);
        expect(cellSelection.get(1)).toBe(3);
        expect(cellSelection.get(2)).toBe(1);
        expect(cellSelection.get(3)).toBe(0);

        context.selectOutput(2, 'out-2');
        expect(global.calls).toBe(4);
        expect(cellSelection.get(1)).toBe(4);
        expect(cellSelection.get(2)).toBe(2);
        expect(cellSelection.get(3)).toBe(0);
    });

    it('scopes view-state changes and releases subscriptions on dispose', () => {
        const harness = makeHarness([1, 2]);
        const { context } = harness;
        let global = 0;
        let first = 0;
        let second = 0;
        context.onDidChangeViewState(() => {
            global += 1;
        });
        const firstDisposable = context.onDidChangeViewStateForCell(1, () => {
            first += 1;
        });
        context.onDidChangeViewStateForCell(2, () => {
            second += 1;
        });

        expect(context.toggleCodeWrapping()).toBe(true);
        expect(global).toBe(1);
        expect(first).toBe(1);
        expect(second).toBe(1);
        firstDisposable.dispose();
        context.setCodeWrapping(false);
        expect(global).toBe(2);
        expect(first).toBe(1);
        expect(second).toBe(2);

        expect(context.editorNode).toBeDefined();
        context.dispose();
        expect(context.editorNode).toBeUndefined();
        context.setCodeWrapping(true);
        expect(global).toBe(2);
        expect(second).toBe(2);
    });

    it('tracks monotonic document revisions and cell source versions across edits, restores and structural changes', () => {
        const harness = makeHarness([1, 2]);
        const { context, model, cells, contentEvent } = harness;
        const initialRevision = context.getDocumentRevision(model as never);
        const initialCellVersion = context.getCellSourceVersion(model as never, 1);
        const originalSource = cells[0].cell.source;

        cells[0].cell.source = 'value = 99';
        contentEvent.fire([{ kind: NotebookCellsChangeType.ChangeCellContent, index: 0 }]);
        const editedRevision = context.getDocumentRevision(model as never);
        const editedCellVersion = context.getCellSourceVersion(model as never, 1);
        expect(editedRevision).toBeGreaterThan(initialRevision);
        expect(editedCellVersion).toBeGreaterThan(initialCellVersion);
        expect(context.getCellSourceVersion(model as never, 2)).toBe(1);

        cells[0].cell.source = originalSource;
        contentEvent.fire([{ kind: NotebookCellsChangeType.ChangeCellContent, index: 0 }]);
        const restoredRevision = context.getDocumentRevision(model as never);
        const restoredCellVersion = context.getCellSourceVersion(model as never, 1);
        expect(cells[0].cell.source).toBe(originalSource);
        expect(restoredRevision).toBeGreaterThan(editedRevision);
        expect(restoredCellVersion).toBeGreaterThan(editedCellVersion);

        contentEvent.fire([
            { kind: NotebookCellsChangeType.Output, index: 0 },
            { kind: NotebookCellsChangeType.OutputItem, index: 0 },
            { kind: NotebookCellsChangeType.ChangeCellMetadata, index: 0 }
        ]);
        expect(context.getDocumentRevision(model as never)).toBe(restoredRevision);
        expect(context.getCellSourceVersion(model as never, 1)).toBe(restoredCellVersion);

        contentEvent.fire([{ kind: NotebookCellsChangeType.ModelChange }]);
        const modelChangeRevision = context.getDocumentRevision(model as never);
        expect(modelChangeRevision).toBeGreaterThan(restoredRevision);
        contentEvent.fire([{ kind: NotebookCellsChangeType.Move }]);
        expect(context.getDocumentRevision(model as never)).toBeGreaterThan(modelChangeRevision);
    });

    it('tracks source edits reported through model onContentChanged even when source is restored', () => {
        const harness = makeHarness([1]);
        const { context, model, cells, contentChangedEvent } = harness;
        const originalSource = cells[0].cell.source;
        const initialRevision = context.getDocumentRevision(model as never);
        const initialCellVersion = context.getCellSourceVersion(model as never, 1);

        cells[0].cell.source = 'temporary = 1';
        contentChangedEvent.fire();
        const editedRevision = context.getDocumentRevision(model as never);
        const editedCellVersion = context.getCellSourceVersion(model as never, 1);
        expect(editedRevision).toBeGreaterThan(initialRevision);
        expect(editedCellVersion).toBeGreaterThan(initialCellVersion);

        cells[0].cell.source = originalSource;
        contentChangedEvent.fire();
        expect(cells[0].cell.source).toBe(originalSource);
        expect(context.getDocumentRevision(model as never)).toBeGreaterThan(editedRevision);
        expect(context.getCellSourceVersion(model as never, 1)).toBeGreaterThan(editedCellVersion);
    });

    it('exposes a one-sync detached source version batch without treating metadata or output notifications as source changes', () => {
        const harness = makeHarness([1, 2, 3]);
        const { context, model, cells, contentEvent } = harness;
        const identity = (context as unknown as { documentIdentity: { syncModelSources: (value: unknown) => void } }).documentIdentity;
        const originalSync = identity.syncModelSources.bind(identity);
        const counters = { calls: 0, cellsVisited: 0 };
        identity.syncModelSources = (value: unknown) => {
            counters.calls += 1;
            counters.cellsVisited += (value as { cells: readonly unknown[] }).cells.length;
            originalSync(value);
        };

        const first = context.captureSourceVersions(model as never, [1, 2, 3]);
        expect(first.ok).toBe(true);
        if (!first.ok) {
            return;
        }
        expect(counters).toEqual({ calls: 1, cellsVisited: 3 });
        expect(Object.isFrozen(first)).toBe(true);
        const initialRevision = first.documentRevision;
        expect(first.getCellSourceVersion(1)).toBe(1);

        contentEvent.fire([
            { kind: NotebookCellsChangeType.Output, index: 0 },
            { kind: NotebookCellsChangeType.OutputItem, index: 0 },
            { kind: NotebookCellsChangeType.ChangeCellMetadata, index: 0 },
            { kind: NotebookCellsChangeType.ChangeCellInternalMetadata, index: 0 }
        ]);
        const afterMetadata = context.captureSourceVersions(model as never, [1, 2, 3]);
        expect(afterMetadata.ok).toBe(true);
        if (afterMetadata.ok) {
            expect(afterMetadata.documentRevision).toBe(initialRevision);
            expect(afterMetadata.getCellSourceVersion(1)).toBe(1);
        }

        const originalSource = cells[0].cell.source;
        cells[0].cell.source = 'value = 42';
        contentEvent.fire([{ kind: NotebookCellsChangeType.ChangeCellContent, index: 0 }]);
        cells[0].cell.source = originalSource;
        contentEvent.fire([{ kind: NotebookCellsChangeType.ChangeCellContent, index: 0 }]);
        expect(first.documentRevision).toBe(initialRevision);
        expect(first.getCellSourceVersion(1)).toBe(1);
        const restored = context.captureSourceVersions(model as never, [1, 2, 3]);
        expect(restored.ok).toBe(true);
        if (restored.ok) {
            expect(restored.documentRevision).toBeGreaterThan(initialRevision + 1);
            expect(restored.getCellSourceVersion(1)).toBeGreaterThan(2);
            expect(restored.getCellSourceVersion(2)).toBe(1);
        }
    });

    it('reports disposed contexts and replaced models as batched source integrity failures', () => {
        const harness = makeHarness([1, 2]);
        const { context, model } = harness;
        const second = {
            uri: { toString: () => 'file:///replacement.ipynb' },
            cells: [{ handle: 5, source: 'replacement = 1' }],
            onDidChangeContent: makeEvent<void>().event,
            onContentChanged: makeEvent<void>().event,
            onDidDispose: makeEvent<void>().event,
            onDidChangeReadOnly: makeEvent<void>().event
        };
        context.attach(second as never, {} as HTMLElement);
        expect(context.captureSourceVersions(model as never, [1])).toMatchObject({ ok: false, reason: 'disposed-handle' });
        expect(context.captureSourceVersions(second as never, [5])).toMatchObject({ ok: true });
        context.dispose();
        expect(context.captureSourceVersions(second as never, [5])).toMatchObject({ ok: false, reason: 'disposed-handle' });
    });

    it('cancels an in-flight sweep and never pins late work after a replacement model attaches', async () => {
        const source = 'thickness = 25\n';
        const metadata = {
            [NUKE_NOTEBOOK_METADATA_NAMESPACE]: {
                version: NUKE_NOTEBOOK_PARAMETERS_VERSION,
                parameters: {
                    schemaVersion: 1,
                    recipeId: 'context-sweep',
                    recipeVersion: '1',
                    declarations: [
                        {
                            cellId: 'param-cell',
                            name: 'thickness',
                            label: 'Thickness',
                            unit: 'cm',
                            type: 'number',
                            sourceVersion: computeParameterSourceVersion(source),
                            min: 5,
                            max: 50,
                            step: 5
                        }
                    ]
                }
            }
        };
        const createSweepModel = (uri: string) => {
            const contentEvent = makeEvent<readonly { kind?: number; index?: number }[]>();
            const contentChangedEvent = makeEvent<void>();
            const disposeEvent = makeEvent<void>();
            const readOnlyEvent = makeEvent<void>();
            return {
                uri: { toString: () => uri },
                readOnly: false,
                metadata,
                cells: [
                    { handle: 1, cellKind: 1, language: 'markdown', source: '## Sweep', metadata: {}, outputs: [] },
                    { handle: 2, cellKind: 2, language: 'python', source, metadata: { id: 'param-cell' }, outputs: [] },
                    { handle: 3, cellKind: 2, language: 'python', source: 'print(thickness)\n', metadata: {}, outputs: [] }
                ],
                onDidChangeContent: contentEvent.event,
                onContentChanged: contentChangedEvent.event,
                onDidDispose: disposeEvent.event,
                onDidChangeReadOnly: readOnlyEvent.event,
                contentEvent
            };
        };
        const firstModel = createSweepModel('file:///first.ipynb');
        const replacementModel = createSweepModel('file:///replacement.ipynb');
        const selectedCellEvent = makeEvent<void>();
        const viewModel = {
            selectedCell: undefined as unknown,
            cellViewModels: new Map(),
            onDidChangeSelectedCell: selectedCellEvent.event
        };
        const outputRecord = {
            documentKey: 'doc-1',
            cellHandle: 3,
            outputId: 'late-output',
            primaryMime: 'text/plain',
            identity: { documentKey: 'doc-1', cellHandle: 3, outputId: 'late-output', revision: 1 },
            projection: { kind: 'text', text: 'EXECUTED', mime: 'text/plain' },
            bundle: { items: [] }
        };
        const pinOutput = vi.fn(() => ({ ok: true as const, pin: {} }));
        const resultsService = {
            listOutputs: () => [outputRecord],
            getDocumentKey: () => 'doc-1',
            listPins: () => [],
            onDidChange: makeEvent<void>().event,
            pinOutput,
            unpinOutput: () => true
        };
        let release: (() => void) | undefined;
        const executeCellsWithOutcome = vi.fn(async () => {
            await new Promise<void>((resolve) => {
                release = resolve;
            });
            return {
                ok: true,
                status: 'ok',
                items: [
                    { handle: 2, status: 'ok' as const },
                    { handle: 3, status: 'ok' as const }
                ]
            };
        });
        const context = new NotebookWorkbenchContext();
        const internals = context as unknown as {
            viewModel: typeof viewModel;
            resultsService: typeof resultsService;
            sessionService: unknown;
            trustService: unknown;
        };
        internals.viewModel = viewModel;
        internals.resultsService = resultsService;
        internals.sessionService = { executeCellsWithOutcome };
        internals.trustService = { currentWorkspaceTrust: true };
        context.attach(firstModel as never, {} as HTMLElement);
        context.parameterSweep.setParameterKey('param-cell:thickness');
        context.parameterSweep.setValuesText('25');

        const running = context.parameterSweep.startSweep('param-cell:thickness');
        await vi.waitFor(() => expect(executeCellsWithOutcome).toHaveBeenCalledTimes(1));
        context.attach(replacementModel as never, {} as HTMLElement);
        release!();
        await running;

        expect(pinOutput).not.toHaveBeenCalled();
        expect(context.parameterSweep.state).toMatchObject({ running: false, results: [], valuesText: '' });
    });
});
