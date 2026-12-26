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
        listOutputs: vi.fn(() => []),
        getActiveOutputs: vi.fn(() => [])
    };
    widget.shell = { currentWidget: undefined };
    widget.update = vi.fn();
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
});
