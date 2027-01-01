// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { describe, expect, it, vi } from 'vitest';

vi.mock('@theia/core/lib/browser', () => ({
    ApplicationShell: class ApplicationShell {},
    AbstractViewContribution: class AbstractViewContribution<T> {
        constructor(protected readonly options: unknown) {}
        registerCommands(): void {
            void this.options;
        }
        registerMenus(): void {
            void this.options;
        }
    }
}));
vi.mock('@theia/core/lib/browser/widgets/react-widget', () => {
    class ReactWidget {
        isDisposed = false;
        id = '';
        title: Record<string, unknown> = {};
        scrollOptions: unknown;
        readonly toDispose = {
            push: vi.fn(),
            dispose: vi.fn()
        };
        addClass(): void {}
        update = vi.fn();
        dispose(): void {
            this.isDisposed = true;
            this.toDispose.dispose();
        }
    }
    return { ReactWidget };
});
vi.mock('@theia/core/lib/common/message-service', () => ({ MessageService: class MessageService {} }));
vi.mock('@theia/filesystem/lib/browser/file-dialog', () => ({ FileDialogService: class FileDialogService {} }));
vi.mock('@theia/filesystem/lib/browser/file-service', () => ({ FileService: class FileService {} }));
vi.mock('@theia/notebook/lib/browser/notebook-editor-widget', () => ({
    NotebookEditorWidget: class NotebookEditorWidget {}
}));
vi.mock('@theia/notebook/lib/browser/service/notebook-service', () => ({ NotebookService: class NotebookService {} }));
vi.mock('@theia/workspace/lib/browser', () => ({ WorkspaceService: class WorkspaceService {} }));
vi.mock('@theia/workspace/lib/browser/workspace-trust-service', () => ({ WorkspaceTrustService: class WorkspaceTrustService {} }));
vi.mock('nuke-essentials/lib/theme/browser/components', () => ({
    Tooltip: (props: { children?: unknown }) => props.children
}));
vi.mock('../notebook-session-service', () => ({ NotebookSessionService: class NotebookSessionService {} }));

import { DisposableCollection, Emitter } from '@theia/core/lib/common';
import { NotebookEditorWidget } from '@theia/notebook/lib/browser/notebook-editor-widget';
import { compareItemOptionLabel } from './notebook-results-widget-model';
import { NotebookResultsWidget } from './notebook-results-widget';

function createWidgetHarness() {
    const widget = new NotebookResultsWidget() as unknown as Record<string, any>;
    widget.modelDisposables = new DisposableCollection();
    widget.cellDisposables = new DisposableCollection();
    widget.cellHandlesSignature = '';
    widget.outputs = [];
    widget.workspaceTrusted = true;
    widget.pinProjectionCache = new Map();
    widget.resultsService = {
        getActiveNotebookModel: () => undefined,
        isModelLive: (model: any) => !!model && !!model.uri && Array.isArray(model.cells),
        listOutputs: vi.fn(() => []),
        getActiveOutputs: vi.fn(() => []),
        getDocumentKey: vi.fn(() => 'doc-1'),
        listPins: vi.fn(() => []),
        projectPin: vi.fn(() => ({
            kind: 'text',
            mime: 'text/plain',
            text: 'pin',
            byteLength: 3,
            previewByteLength: 3,
            displayTruncated: false,
            outputLimited: false
        }))
    };
    widget.shell = { currentWidget: undefined };
    widget.update = vi.fn();
    widget.messageService = { info: vi.fn(), warn: vi.fn() };
    return widget;
}

function listenerCount(emitter: Emitter<unknown>): number {
    const callbacks = (emitter as unknown as { _callbacks?: Array<unknown> })._callbacks;
    return callbacks?.length ?? 0;
}

describe('NotebookResultsWidget lifecycle', () => {
    it('releases model listeners and editor/model references when the model is disposed', () => {
        const widget = createWidgetHarness();
        const contentEmitter = new Emitter<unknown[]>();
        const changedEmitter = new Emitter<void>();
        const disposeEmitter = new Emitter<void>();
        const cell = {
            handle: 1,
            onDidChangeOutputs: new Emitter<unknown>().event,
            onDidChangeOutputItems: new Emitter<unknown>().event
        };
        const model = {
            uri: { path: { base: 'demo.ipynb' } },
            cells: [cell],
            onDidChangeContent: contentEmitter.event,
            onContentChanged: changedEmitter.event,
            onDidDispose: disposeEmitter.event
        };
        const editor = { model, isDisposed: false };
        widget.activeModel = model;
        widget.activeEditor = editor;
        widget.lastNotebookEditor = editor;
        widget.outputs = [{ outputId: 'out-1' }];
        widget.focusedOutputKey = 'output:demo';

        widget.attachModelListeners(model);
        expect(listenerCount(contentEmitter as Emitter<unknown>)).toBe(1);
        expect(listenerCount(changedEmitter as Emitter<unknown>)).toBe(1);
        expect(listenerCount(disposeEmitter as Emitter<unknown>)).toBe(1);

        disposeEmitter.fire();

        expect(widget.activeModel).toBeUndefined();
        expect(widget.activeEditor).toBeUndefined();
        expect(widget.lastNotebookEditor).toBeUndefined();
        expect(widget.outputs).toEqual([]);
        expect(widget.focusedOutputKey).toBeUndefined();
        expect(listenerCount(contentEmitter as Emitter<unknown>)).toBe(0);
        expect(listenerCount(changedEmitter as Emitter<unknown>)).toBe(0);
        expect(listenerCount(disposeEmitter as Emitter<unknown>)).toBe(0);
        expect(widget.update).toHaveBeenCalled();
    });

    it('drops disposed editor references and releases retained state on widget dispose', () => {
        const widget = createWidgetHarness();
        widget.lastNotebookEditor = { model: { cells: [] }, isDisposed: true };
        widget.activeEditor = { model: { cells: [] }, isDisposed: false };
        widget.activeModel = { cells: [] };
        widget.outputs = [{ outputId: 'out-1' }];
        widget.focusedOutputKey = 'output:demo';
        widget.pinProjectionCache.set('pin-1', {});

        const resolved = widget.resolveActiveNotebook();
        expect(resolved).toEqual({});
        expect(widget.lastNotebookEditor).toBeUndefined();
        expect(widget.activeEditor?.isDisposed).toBe(false);

        widget.dispose();

        expect(widget.isDisposed).toBe(true);
        expect(widget.activeModel).toBeUndefined();
        expect(widget.activeEditor).toBeUndefined();
        expect(widget.lastNotebookEditor).toBeUndefined();
        expect(widget.outputs).toEqual([]);
        expect(widget.focusedOutputKey).toBeUndefined();
        expect(widget.pinProjectionCache.size).toBe(0);
    });

    it('resolves the selected main notebook while Tools is focused and reveals only the intended split view', () => {
        const widget = createWidgetHarness();
        const model = {
            uri: { path: { base: 'same.ipynb' }, toString: () => 'file:///workspace/same.ipynb' },
            cells: [{ handle: 7, source: 'print(1)' }],
            metadata: {}
        };
        const firstView = Object.assign(new NotebookEditorWidget(), {
            id: 'notebook:file:///workspace/a/same.ipynb',
            model,
            isDisposed: false,
            viewModel: { setSelectedCell: vi.fn() }
        });
        const secondView = Object.assign(new NotebookEditorWidget(), {
            id: 'notebook:file:///workspace/a/same.ipynb:2',
            model,
            isDisposed: false,
            viewModel: { setSelectedCell: vi.fn() }
        });
        widget.shell = {
            currentWidget: { id: 'nuke-tools-sidebar' },
            getCurrentWidget: (area: string) => (area === 'main' ? secondView : undefined),
            activateWidget: vi.fn(async () => undefined)
        };
        widget.resultsService.listOutputs.mockReturnValue([]);
        expect(widget.resolveActiveNotebook()).toEqual({ model, editor: secondView });

        widget.lastNotebookEditor = firstView;
        widget.activeEditor = firstView;
        widget.refreshFromActiveNotebook();
        expect(widget.activeEditor).toBe(secondView);
        widget.focusSourceCell({ documentKey: 'doc-1', cellHandle: 7, outputId: 'raw' } as never);
        expect(widget.shell.activateWidget).toHaveBeenCalledTimes(1);
        expect(widget.shell.activateWidget).toHaveBeenCalledWith(secondView.id);
        expect(secondView.viewModel.setSelectedCell).toHaveBeenCalledWith(model.cells[0], true);
        expect(firstView.viewModel.setSelectedCell).not.toHaveBeenCalled();
    });

    it('clears detached current rows without deleting frozen pins', () => {
        const widget = createWidgetHarness();
        const model = { uri: { toString: () => 'file:///workspace/closed.ipynb' }, cells: [], metadata: {} };
        const editor = { id: 'notebook:closed', model, isDisposed: false, viewModel: { setSelectedCell: vi.fn() } };
        widget.shell = {
            currentWidget: undefined,
            getCurrentWidget: (area: string) => (area === 'main' ? editor : undefined)
        };
        widget.resultsService.isModelLive = vi.fn(() => false);
        widget.resultsService.listOutputs.mockReturnValue([{ outputId: 'stale-row' } as never]);
        widget.resultsService.listPins.mockReturnValue([
            {
                pinId: 'frozen-pin',
                label: 'Cell 1 · Run 1',
                pinnedAt: 1,
                source: { documentKey: 'doc-1', cellHandle: 1, outputId: 'out' },
                outputId: 'out',
                mime: 'text/plain',
                data: { items: [] },
                detached: true
            } as never
        ]);
        widget.activeModel = model as never;
        widget.activeEditor = editor as never;
        widget.lastNotebookEditor = editor as never;
        widget.outputs = [{ outputId: 'stale-row' } as never];
        widget.handleExternalChange();
        expect(widget.activeModel).toBeUndefined();
        expect(widget.outputs).toEqual([]);
        expect(widget.pinViews()).toHaveLength(1);
        expect(widget.pinViews()[0].pin.detached).toBe(true);
    });

    it('passes captured run and source-cell labels into compare options for repeated pin labels', () => {
        const widget = createWidgetHarness();
        const pinBase = {
            label: 'Sweep thickness = 30 cm · Cell 3 (exec-cell)',
            pinnedAt: 1,
            source: { documentKey: 'doc-1', cellHandle: 5, outputId: 'out' },
            sourceCellLabel: 'Cell 3 (exec-cell)',
            outputId: 'out',
            mime: 'text/plain',
            data: { items: [] },
            detached: false
        };
        widget.resultsService.listPins.mockReturnValue([
            { ...pinBase, pinId: 'pin-4', runLabel: 'Run 4' },
            { ...pinBase, pinId: 'pin-8', runLabel: 'Run 8' }
        ]);
        widget.resultsService.projectRef = vi.fn(() => undefined);
        const items = widget.compareItems(widget.pinViews());
        expect(items).toHaveLength(2);
        expect(items.map((item: { runLabel?: string }) => item.runLabel)).toEqual(['Run 4', 'Run 8']);
        const labels = items.map((item: { label: string; runLabel?: string; sourceCellLabel?: string }) =>
            compareItemOptionLabel(item, { duplicateLabel: true })
        );
        expect(labels).toEqual([
            'Sweep thickness = 30 cm · Cell 3 (exec-cell) · Run 4',
            'Sweep thickness = 30 cm · Cell 3 (exec-cell) · Run 8'
        ]);
        expect(new Set(labels).size).toBe(2);
    });

    it('does not bind duplicate model or cell listeners across repeated refreshes', () => {
        const widget = createWidgetHarness();
        const contentEmitter = new Emitter<unknown[]>();
        const outputEmitter = new Emitter<void>();
        const model = {
            uri: { toString: () => 'file:///workspace/demo.ipynb' },
            cells: [{ handle: 1, onDidChangeOutputs: outputEmitter.event }],
            metadata: {},
            onDidChangeContent: contentEmitter.event
        };
        const editor = Object.assign(new NotebookEditorWidget(), {
            id: 'notebook:demo',
            model,
            isDisposed: false,
            viewModel: { setSelectedCell: vi.fn() }
        });
        widget.shell = {
            currentWidget: editor,
            getCurrentWidget: (area: string) => (area === 'main' ? editor : undefined)
        };
        widget.refreshFromActiveNotebook();
        widget.refreshFromActiveNotebook();
        widget.refreshFromActiveNotebook();
        expect(listenerCount(contentEmitter as Emitter<unknown>)).toBe(1);
        expect(listenerCount(outputEmitter as Emitter<unknown>)).toBe(1);
    });
});

describe('NotebookResultsWidget mode requests', () => {
    it('selects Reference and Outputs with fresh tokens, including repeat requests', () => {
        const widget = createWidgetHarness();
        expect(widget.requestReferenceComparison()).toBe(true);
        expect(widget.modeRequest).toEqual({ mode: 'reference', token: 1 });
        expect(widget.requestReferenceComparison()).toBe(true);
        expect(widget.modeRequest).toEqual({ mode: 'reference', token: 2 });
        expect(widget.requestOutputComparisonFocus()).toBe(true);
        expect(widget.modeRequest).toEqual({ mode: 'outputs', token: 3 });
        expect(widget.update).toHaveBeenCalledTimes(3);
        widget.dispose();
        expect(widget.modeRequest).toBeUndefined();
        expect(widget.requestReferenceComparison()).toBe(false);
        expect(widget.requestOutputComparisonFocus()).toBe(false);
    });
});

describe('NotebookResultsWidget reference controller lifetime', () => {
    it('invalidates Reference synchronously on trust loss/workspace change and disposes with the widget', () => {
        const widget = createWidgetHarness();
        let trustListener: ((trusted: boolean) => void) | undefined;
        let workspaceListener: (() => void) | undefined;
        widget.resultsService.onDidChange = vi.fn(() => ({ dispose: () => undefined }));
        widget.resultsService.onDidChangeComparison = vi.fn(() => ({ dispose: () => undefined }));
        widget.resultsService.onDidRequestOutputFocus = vi.fn(() => ({ dispose: () => undefined }));
        widget.trustService = {
            currentWorkspaceTrust: true,
            getWorkspaceTrust: async () => true,
            onDidChangeWorkspaceTrust: (listener: (trusted: boolean) => void) => {
                trustListener = listener;
                return { dispose: () => undefined };
            }
        };
        widget.workspaceService = {
            onWorkspaceChanged: (listener: () => void) => {
                workspaceListener = listener;
                return { dispose: () => undefined };
            }
        };
        widget.shell = { currentWidget: undefined };
        widget.init();
        const controller = widget.getReferenceController();
        const invalidate = vi.spyOn(controller, 'invalidateTrust');
        const reset = vi.spyOn(controller, 'resetWorkspace');
        trustListener!(false);
        expect(invalidate).toHaveBeenCalledTimes(1);
        expect(widget.workspaceTrusted).toBe(false);
        workspaceListener!();
        expect(reset).toHaveBeenCalledTimes(1);
        expect(widget.workspaceEpoch).toBe(1);
        widget.dispose();
        expect(controller.isDisposed()).toBe(true);
        expect(widget.referenceController).toBeUndefined();
    });
});
