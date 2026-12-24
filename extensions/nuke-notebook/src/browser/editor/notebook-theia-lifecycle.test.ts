// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { transformSync } from 'esbuild';
import * as React from '@theia/core/shared/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DisposableCollection, Emitter } from '@theia/core/lib/common';
import { CellKind, NotebookCellExecutionState, NotebookCellsChangeType } from '@theia/notebook/lib/common';

type CodeCellViewModule = typeof import('@theia/notebook/lib/browser/view/notebook-code-cell-view');
type CellModelModule = typeof import('@theia/notebook/lib/browser/view-model/notebook-cell-model');
type ViewModelModule = typeof import('@theia/notebook/lib/browser/view-model/notebook-view-model');
type EditorWidgetModule = typeof import('@theia/notebook/lib/browser/notebook-editor-widget');

function decorate(decorators: ReadonlyArray<(...args: any[]) => any>, target: any, key?: any, desc?: any): any {
    const c = arguments.length;
    let r = c < 3 ? target : desc === null ? (desc = Object.getOwnPropertyDescriptor(target, key)) : desc;
    for (let i = decorators.length - 1; i >= 0; i--) {
        const d = decorators[i];
        if (d) {
            r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
        }
    }
    return (c > 3 && r && Object.defineProperty(target, key, r), r);
}

function jsxStub(type: unknown, props: Record<string, unknown> | null, key?: unknown): unknown {
    return { type, props: props ?? {}, key };
}

const inversifyMock = {
    inject: () => () => undefined,
    injectable: () => (target: unknown) => target,
    postConstruct: () => () => undefined
};

/**
 * Load the shipped CommonJS-transpiled Theia lib module in isolation. The
 * browser bundle consumes lib/*.js directly, while native ESM loading of these
 * modules pulls Monaco CSS that Vitest's node environment cannot load.
 */
function loadModuleFile<T>(filePath: string, mocks: Record<string, unknown>): T {
    const source = readFileSync(filePath, 'utf8');
    const transpiled = transformSync(source, {
        loader: 'js',
        format: 'cjs',
        target: 'es2020'
    }).code;
    const module = { exports: {} as T };
    const requireMock = (specifier: string): unknown => {
        if (Object.prototype.hasOwnProperty.call(mocks, specifier)) {
            return mocks[specifier];
        }
        return {};
    };
    const evaluate = new Function('require', 'module', 'exports', transpiled);
    evaluate(requireMock, module, module.exports);
    return module.exports;
}

function loadTheiaLibModule<T>(relativePath: string, mocks: Record<string, unknown>): T {
    return loadModuleFile<T>(resolve(process.cwd(), 'node_modules/@theia/notebook/lib/browser', relativePath), mocks);
}

class DeferredStub<T> {
    readonly promise: Promise<T>;
    resolve!: (value: T | PromiseLike<T>) => void;
    reject!: (reason?: unknown) => void;

    constructor() {
        this.promise = new Promise<T>((res, rej) => {
            this.resolve = res;
            this.reject = rej;
        });
    }
}

const codeCellViewModule = loadTheiaLibModule<CodeCellViewModule>('view/notebook-code-cell-view.js', {
    tslib: { __decorate: decorate },
    '@theia/core/shared/inversify': inversifyMock,
    '@theia/core/shared/react': React,
    '@theia/core/shared/react/jsx-runtime': { jsx: jsxStub, jsxs: jsxStub, Fragment: Symbol('Fragment') },
    '@theia/core': {
        CancellationToken: { None: { isCancellationRequested: false } },
        CommandRegistry: class CommandRegistry {},
        DisposableCollection,
        nls: { localizeByDefault: (message: string) => message }
    },
    '@theia/core/lib/browser': { codicon: (name: string) => `codicon codicon-${name}` },
    '@theia/monaco/lib/browser/monaco-editor': { MonacoEditorServices: class MonacoEditorServices {} },
    '@theia/editor/lib/common/editor-preferences': { EditorPreferences: class EditorPreferences {} },
    '@theia/core/lib/browser/markdown-rendering/markdown-renderer': { MarkdownRenderer: class MarkdownRenderer {} },
    '@theia/core/lib/common/markdown-rendering/markdown-string': { MarkdownStringImpl: class MarkdownStringImpl {} },
    '@theia/core/lib/browser/label-parser': { LabelParser: class LabelParser {} },
    '../notebook-renderer-registry.js': { NotebookRendererRegistry: class NotebookRendererRegistry {} },
    './notebook-cell-editor.js': { CellEditor: () => null },
    './notebook-cell-toolbar-factory.js': { NotebookCellToolbarFactory: class NotebookCellToolbarFactory {} },
    '../contributions/notebook-cell-actions-contribution.js': {
        NotebookCellActionContribution: { CODE_CELL_SIDEBAR_MENU: [] },
        NotebookCellCommands: { CHANGE_CELL_LANGUAGE: { id: 'notebook.cell.changeLanguage' } }
    },
    '../service/notebook-execution-state-service.js': { NotebookExecutionStateService: class NotebookExecutionStateService {} },
    '../service/notebook-context-manager.js': { NotebookContextManager: class NotebookContextManager {} },
    './notebook-viewport-service.js': { NotebookViewportService: class NotebookViewportService {} },
    '../service/notebook-options.js': { NotebookOptionsService: class NotebookOptionsService {} },
    '../service/notebook-cell-editor-service.js': { NotebookCellEditorService: class NotebookCellEditorService {} },
    '../renderers/cell-output-webview.js': { CellOutputWebview: class CellOutputWebview {} },
    '../service/notebook-cell-status-bar-service.js': { NotebookCellStatusBarService: class NotebookCellStatusBarService {} },
    '../view-model/notebook-view-model.js': { NotebookViewModel: class NotebookViewModel {} },
    '../../common/index.js': { NotebookCellExecutionState }
});

const viewModelModule = loadTheiaLibModule<ViewModelModule>('view-model/notebook-view-model.js', {
    tslib: { __decorate: decorate },
    '@theia/core/shared/inversify': inversifyMock,
    '@theia/core': { DisposableCollection, Emitter }
});

const cellModelModule = loadTheiaLibModule<CellModelModule>('view-model/notebook-cell-model.js', {
    tslib: { __decorate: decorate },
    '@theia/core/shared/inversify': inversifyMock,
    '@theia/core': { DisposableCollection, Emitter },
    '@theia/core/lib/common': { PreferenceService: class PreferenceService {} },
    '@theia/core/lib/browser/language-service': { LanguageService: class LanguageService {} },
    '../service/notebook-monaco-text-model-service.js': {
        NotebookMonacoTextModelService: class NotebookMonacoTextModelService {}
    },
    './notebook-cell-output-model.js': {
        NotebookCellOutputModel: class NotebookCellOutputModel {
            constructor(readonly data: unknown) {}
            getData(): unknown {
                return this.data;
            }
        }
    },
    '../../common/index.js': { CellKind },
    '../../common/notebook-preferences.js': {
        NotebookPreferences: { NOTEBOOK_LINE_NUMBERS: 'notebook.lineNumbers' }
    }
});

const contextManagerModule = loadTheiaLibModule<typeof import('@theia/notebook/lib/browser/service/notebook-context-manager')>(
    'service/notebook-context-manager.js',
    {
        tslib: { __decorate: decorate },
        '@theia/core/shared/inversify': inversifyMock,
        '@theia/core/lib/browser/context-key-service': { ContextKeyService: Symbol('ContextKeyService') },
        '@theia/core': { DisposableCollection },
        './notebook-kernel-service.js': { NotebookKernelService: class NotebookKernelService {} },
        '../contributions/notebook-context-keys.js': new Proxy({}, { get: (_target, key) => String(key) }),
        '../../common/index.js': { CellKind, NotebookCellsChangeType },
        './notebook-execution-state-service.js': { NotebookExecutionStateService: class NotebookExecutionStateService {} }
    }
);

type CellOutputWebviewModule = {
    CellOutputWebviewImpl: new () => any;
};

const cellOutputWebviewModule = loadModuleFile<CellOutputWebviewModule>(
    resolve(process.cwd(), 'node_modules/@theia/plugin-ext/lib/main/browser/notebooks/renderers/cell-output-webview.js'),
    {
        tslib: { __decorate: decorate },
        '@theia/core/shared/react/jsx-runtime': { jsx: jsxStub, jsxs: jsxStub, Fragment: Symbol('Fragment') },
        '@theia/core/shared/inversify': { ...inversifyMock, named: () => () => undefined },
        '@theia/core/lib/common/uuid': { generateUuid: () => 'test-webview-id' },
        '@theia/notebook/lib/browser': {
            NotebookRendererMessagingService: class NotebookRendererMessagingService {},
            NotebookRendererRegistry: class NotebookRendererRegistry {},
            NotebookEditorWidgetService: class NotebookEditorWidgetService {},
            NotebookKernelService: class NotebookKernelService {}
        },
        '../../webview/webview.js': {
            WebviewWidget: class WebviewWidget {
                static readonly FACTORY_ID = 'plugin-webview';
            }
        },
        '@theia/core/lib/browser': {
            Message: class Message {
                constructor(readonly type?: string) {}
            },
            WidgetManager: class WidgetManager {}
        },
        './output-webview-internal.js': { outputWebviewPreload: '() => {}' },
        '@theia/workspace/lib/browser': { WorkspaceTrustService: class WorkspaceTrustService {} },
        '@theia/core': {
            DisposableCollection,
            Emitter,
            ILogger: Symbol('ILogger'),
            QuickPickService: Symbol('QuickPickService'),
            nls: { localizeByDefault: (message: string) => message }
        },
        '@theia/notebook/lib/browser/service/notebook-options': { NotebookOptionsService: class NotebookOptionsService {} },
        '@theia/notebook/lib/common': { NotebookCellsChangeType: { Move: 1, ModelChange: 2 } },
        '@theia/core/lib/common/promise-util': { Deferred: DeferredStub },
        '@theia/core/lib/browser/context-key-service': { ContextKeyService: Symbol('ContextKeyService') },
        '@theia/notebook/lib/browser/contributions/notebook-context-keys': { NOTEBOOK_OUTPUT_FOCUSED: 'notebookOutputFocused' }
    }
);

const documentsMainModule = loadModuleFile<{ DocumentsMainImpl: new (...args: any[]) => any }>(
    resolve(process.cwd(), 'node_modules/@theia/plugin-ext/lib/main/browser/documents-main.js'),
    {
        '../../common/plugin-api-rpc.js': { MAIN_RPC_CONTEXT: { DOCUMENTS_EXT: 'documents' } },
        '@theia/core': {
            DisposableCollection,
            Disposable: { create: (dispose: () => void) => ({ dispose }) }
        },
        '@theia/editor/lib/browser': { EncodingMode: { Decode: 0 } },
        '@theia/core/lib/common/uri': {
            __esModule: true,
            default: class URI {
                constructor(readonly value = '') {}
                toString(): string {
                    return this.value;
                }
            }
        },
        '@theia/core/shared/vscode-uri': { URI: class CodeURI {} },
        '@theia/core/lib/browser': { SaveReason: { Manual: 1 } },
        '../../common/disposable-util.js': {
            dispose: (items: Array<{ dispose?: () => void }>) => {
                for (const item of items) {
                    item?.dispose?.();
                }
                return [];
            }
        },
        '@theia/monaco-editor-core': {
            Uri: { parse: (value: string) => ({ toString: () => value }) },
            Range: { lift: (value: unknown) => value }
        },
        '../../plugin/types-impl.js': { TextDocumentChangeReason: {} }
    }
);

const outlineContributionModule = loadTheiaLibModule<{ NotebookOutlineContribution: new () => any }>(
    'contributions/notebook-outline-contribution.js',
    {
        tslib: { __decorate: decorate },
        '@theia/core/shared/inversify': inversifyMock,
        '@theia/core/lib/browser': {
            codicon: (name: string) => `codicon codicon-${name}`,
            FrontendApplicationContribution: class FrontendApplicationContribution {},
            LabelProvider: class LabelProvider {},
            TreeNode: { is: () => false }
        },
        '../service/notebook-editor-widget-service.js': { NotebookEditorWidgetService: class NotebookEditorWidgetService {} },
        '@theia/outline-view/lib/browser/outline-view-service': { OutlineViewService: class OutlineViewService {} },
        '../view-model/notebook-model.js': { NotebookModel: class NotebookModel {} },
        '@theia/outline-view/lib/browser/outline-view-widget': {
            OutlineSymbolInformationNode: { is: () => false }
        },
        '../notebook-editor-widget.js': { NotebookEditorWidget: class NotebookEditorWidget {} },
        '@theia/core': {
            DisposableCollection,
            isObject: (value: unknown) => typeof value === 'object' && value !== null,
            URI: class URI {}
        },
        '../../common/index.js': { CellKind, CellUri: { cellUriScheme: 'theia-cell' } },
        '../service/notebook-service.js': { NotebookService: class NotebookService {} }
    }
);

const notebookEditorWidgetServiceModule = loadTheiaLibModule<{ NotebookEditorWidgetService: new () => any }>(
    'service/notebook-editor-widget-service.js',
    {
        tslib: { __decorate: decorate },
        '@theia/core': { Emitter, ILogger: Symbol('ILogger') },
        '@theia/core/shared/inversify': { ...inversifyMock, named: () => () => undefined },
        '@theia/core/lib/browser': { ApplicationShell: class ApplicationShell {} },
        '../notebook-editor-widget.js': { NotebookEditorWidget: class NotebookEditorWidget {} },
        '@theia/core/lib/browser/context-key-service': { ContextKeyService: Symbol('ContextKeyService') },
        '../contributions/notebook-context-keys.js': { NOTEBOOK_EDITOR_FOCUSED: 'notebookEditorFocused' }
    }
);

class FakeDeferred<T> {
    readonly promise: Promise<T>;
    resolve!: (value: T | PromiseLike<T>) => void;
    reject!: (reason?: unknown) => void;

    constructor() {
        this.promise = new Promise<T>((res, rej) => {
            this.resolve = res;
            this.reject = rej;
        });
    }
}

class FakeReactWidget {
    isDisposed = false;
    id = '';
    title: Record<string, unknown> = {};
    scrollOptions: unknown;
    readonly toDispose = new DisposableCollection();
    update = vi.fn();

    dispose(): void {
        if (this.isDisposed) {
            return;
        }
        this.isDisposed = true;
        this.toDispose.dispose();
    }
}

const editorWidgetModule = loadTheiaLibModule<EditorWidgetModule>('notebook-editor-widget.js', {
    tslib: { __decorate: decorate },
    '@theia/core/shared/react': React,
    '@theia/core/shared/react/jsx-runtime': { jsx: jsxStub, jsxs: jsxStub, Fragment: Symbol('Fragment') },
    '@theia/core/shared/inversify': inversifyMock,
    '@theia/core/shared/vscode-languageserver-protocol': { Emitter },
    '@theia/core/shared/lodash.debounce': { __esModule: true, default: (fn: () => void) => fn },
    '@theia/core': {
        CommandRegistry: class CommandRegistry {},
        MenuModelRegistry: class MenuModelRegistry {},
        nls: { localizeByDefault: (message: string) => message }
    },
    '@theia/core/lib/browser': {
        ReactWidget: FakeReactWidget,
        DelegatingSaveable: class DelegatingSaveable {
            delegate: unknown;
        },
        lock: () => undefined,
        unlock: () => undefined,
        animationFrame: () => Promise.resolve(),
        codicon: (name: string) => `codicon codicon-${name}`
    },
    '@theia/core/lib/common/promise-util': { Deferred: FakeDeferred },
    '../common/index.js': { CellKind, NotebookCellsChangeType },
    './view/notebook-cell-list-view.js': { NotebookCellListView: () => null },
    './view/notebook-code-cell-view.js': { NotebookCodeCellRenderer: class NotebookCodeCellRenderer {} },
    './view/notebook-markdown-cell-view.js': { NotebookMarkdownCellRenderer: class NotebookMarkdownCellRenderer {} },
    './view/notebook-cell-toolbar-factory.js': { NotebookCellToolbarFactory: class NotebookCellToolbarFactory {} },
    './service/notebook-editor-widget-service.js': {
        NotebookEditorWidgetService: class NotebookEditorWidgetService {}
    },
    './view/notebook-main-toolbar.js': { NotebookMainToolbarRenderer: class NotebookMainToolbarRenderer {} },
    './service/notebook-context-manager.js': { NotebookContextManager: class NotebookContextManager {} },
    './view/notebook-viewport-service.js': { NotebookViewportService: class NotebookViewportService {} },
    './contributions/notebook-cell-actions-contribution.js': {
        NotebookCellCommands: { EDIT_COMMAND: { id: 'notebook.cell.edit' } }
    },
    './view/notebook-find-widget.js': { NotebookFindWidget: () => null },
    './renderers/cell-output-webview.js': {
        CellOutputWebview: class CellOutputWebview {},
        CellOutputWebviewFactory: Symbol('CellOutputWebviewFactory')
    },
    './view-model/notebook-view-model.js': { NotebookViewModel: class NotebookViewModel {} },
    'react-perfect-scrollbar': { __esModule: true, default: class PerfectScrollbar {} }
});

function listenerCount<T>(emitter: Emitter<T>): number {
    const callbacks = (emitter as unknown as { _callbacks?: Array<unknown> })._callbacks;
    return callbacks?.length ?? 0;
}

class FakeResizeObserver {
    static instances: FakeResizeObserver[] = [];

    readonly observe = vi.fn();
    readonly disconnect = vi.fn();

    constructor(readonly callback: ResizeObserverCallback) {
        FakeResizeObserver.instances.push(this);
    }
}

class FakeCell {
    readonly handle: number;
    readonly uri = { toString: () => `file:///workspace/demo.ipynb#${this.handle}` };
    readonly language = 'python';
    readonly languageName = 'Python';
    readonly cellKind = 2;
    readonly outputs: unknown[] = [];
    readonly internalMetadata: Record<string, unknown> = {};
    readonly toDispose = new DisposableCollection();
    readonly isTextModelWritable = true;
    readonly onDidChangeLanguageEmitter = new Emitter<string>();
    readonly onDidChangeLanguage = this.onDidChangeLanguageEmitter.event;
    cellHeight = 0;

    constructor(handle: number) {
        this.handle = handle;
    }
}

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    FakeResizeObserver.instances = [];
});

describe('Theia notebook code cell lifecycle', () => {
    function createStatusProps(cell: FakeCell) {
        const itemsEmitter = new Emitter<void>();
        const contentEmitter = new Emitter<void>();
        const executionEmitter = new Emitter<{ affectsCell(uri: unknown): boolean; changed?: { state: number } }>();
        const notebook = {
            uri: { toString: () => 'file:///workspace/demo.ipynb' },
            viewType: 'jupyter-notebook',
            cells: [cell],
            onContentChanged: contentEmitter.event
        };
        const cellStatusBarService = {
            onDidChangeItems: itemsEmitter.event,
            getStatusBarItemsForCell: vi.fn(async () => [])
        };
        const props = {
            notebook,
            cell,
            commandRegistry: {},
            executionStateService: { onDidChangeExecution: executionEmitter.event },
            cellStatusBarService,
            labelParser: {},
            onClick: () => undefined
        };
        return { props, itemsEmitter, contentEmitter, executionEmitter, cellStatusBarService };
    }

    it('disposes status bar/execution listeners and clears the execution interval on unmount', async () => {
        vi.useFakeTimers();
        const cell = new FakeCell(1);
        const { props, itemsEmitter, contentEmitter, executionEmitter } = createStatusProps(cell);
        const status = new codeCellViewModule.NotebookCodeCellStatus(props as never);
        vi.spyOn(status, 'setState').mockImplementation(() => undefined);
        const forceUpdate = vi.spyOn(status, 'forceUpdate').mockImplementation(() => undefined);
        await Promise.resolve();

        expect(listenerCount(itemsEmitter as Emitter<unknown>)).toBe(1);
        expect(listenerCount(contentEmitter as Emitter<unknown>)).toBe(1);
        expect(listenerCount(executionEmitter as Emitter<unknown>)).toBe(1);

        executionEmitter.fire({
            affectsCell: () => true,
            changed: { state: NotebookCellExecutionState.Executing }
        });
        expect((status as unknown as { currentInterval?: unknown }).currentInterval).toBeDefined();
        expect(vi.getTimerCount()).toBe(1);

        executionEmitter.fire({
            affectsCell: () => true,
            changed: { state: NotebookCellExecutionState.Pending }
        });
        expect((status as unknown as { currentInterval?: unknown }).currentInterval).toBeUndefined();
        expect(vi.getTimerCount()).toBe(0);

        executionEmitter.fire({
            affectsCell: () => true,
            changed: { state: NotebookCellExecutionState.Executing }
        });
        expect(vi.getTimerCount()).toBe(1);

        status.componentWillUnmount();

        expect(listenerCount(itemsEmitter as Emitter<unknown>)).toBe(0);
        expect(listenerCount(contentEmitter as Emitter<unknown>)).toBe(0);
        expect(listenerCount(executionEmitter as Emitter<unknown>)).toBe(0);
        expect((status as unknown as { currentInterval?: unknown }).currentInterval).toBeUndefined();
        expect(vi.getTimerCount()).toBe(0);

        const callsAfterUnmount = forceUpdate.mock.calls.length;
        itemsEmitter.fire();
        contentEmitter.fire();
        await Promise.resolve();
        expect(forceUpdate.mock.calls.length).toBe(callsAfterUnmount);
    });

    it('ignores status bar results that resolve after unmount', async () => {
        const cell = new FakeCell(2);
        const { props, cellStatusBarService } = createStatusProps(cell);
        let resolveItems!: (value: unknown[]) => void;
        cellStatusBarService.getStatusBarItemsForCell.mockImplementationOnce(
            () =>
                new Promise<never[]>((resolve) => {
                    resolveItems = resolve as unknown as (value: unknown[]) => void;
                })
        );
        const status = new codeCellViewModule.NotebookCodeCellStatus(props as never);
        const forceUpdate = vi.spyOn(status, 'forceUpdate').mockImplementation(() => undefined);
        status.componentWillUnmount();
        resolveItems([]);
        await Promise.resolve();
        await Promise.resolve();
        expect(forceUpdate).not.toHaveBeenCalled();
    });

    it('creates one height observer per cell mount and disconnects it on unmount or cell change', () => {
        vi.stubGlobal('ResizeObserver', FakeResizeObserver);
        const cell = new FakeCell(3);
        const notebook = {
            uri: { toString: () => 'file:///workspace/demo.ipynb' },
            viewType: 'jupyter-notebook',
            cells: [cell],
            onContentChanged: new Emitter<void>().event
        };
        const renderer = new codeCellViewModule.NotebookCodeCellRenderer() as unknown as {
            render(model: unknown, cell: FakeCell, handle: number): { type: new (props: unknown) => unknown; props: unknown };
        } & Record<string, unknown>;
        renderer.monacoServices = {};
        renderer.notebookCellToolbarFactory = {};
        renderer.executionStateService = {};
        renderer.notebookContextManager = {};
        renderer.notebookViewportService = {};
        renderer.editorPreferences = {};
        renderer.notebookCellEditorService = {};
        renderer.commandRegistry = {};
        renderer.notebookOptionsService = { editorFontInfo: {} };
        renderer.markdownRenderer = {};
        renderer.outputWebview = {};
        renderer.notebookCellStatusBarService = {
            onDidChangeItems: new Emitter<void>().event,
            getStatusBarItemsForCell: vi.fn(async () => [])
        };
        renderer.labelParser = {};
        renderer.notebookViewModel = { cellViewModels: new Map() };

        const rendered = renderer.render(notebook, cell, 0);
        const container = new rendered.type(rendered.props) as {
            nodeRef: { current: unknown };
            componentDidMount(): void;
            componentDidUpdate(previous: { cell: FakeCell }): void;
            componentWillUnmount(): void;
            props: { cell: FakeCell };
        };
        expect(rendered.type).toBeTypeOf('function');
        const getBoundingClientRect = vi.fn(() => ({ height: 48 }));
        container.nodeRef = { current: { getBoundingClientRect } };
        container.componentDidMount();

        expect(FakeResizeObserver.instances).toHaveLength(1);
        expect(cell.cellHeight).toBe(48);
        container.componentDidUpdate({ cell });
        expect(FakeResizeObserver.instances).toHaveLength(1);

        const observer = FakeResizeObserver.instances[0];
        observer.callback([], observer as unknown as ResizeObserver);
        expect(getBoundingClientRect).toHaveBeenCalled();

        const replacementCell = new FakeCell(5);
        (container as unknown as { props: { cell: FakeCell } }).props = { cell: replacementCell };
        container.componentDidUpdate({ cell });
        expect(observer.disconnect).toHaveBeenCalledTimes(1);
        expect(FakeResizeObserver.instances).toHaveLength(2);
        expect(replacementCell.cellHeight).toBe(48);

        container.componentWillUnmount();
        expect(FakeResizeObserver.instances[1].disconnect).toHaveBeenCalledTimes(1);
        expect(observer.observe).toHaveBeenCalledTimes(1);
    });
});

describe('Theia notebook cell model lifecycle', () => {
    const emitterNames = [
        'onDidChangeOutputsEmitter',
        'onDidChangeOutputItemsEmitter',
        'onDidChangeContentEmitter',
        'onDidChangeMetadataEmitter',
        'onDidChangeInternalMetadataEmitter',
        'onDidChangeLanguageEmitter',
        'onDidChangeEditorOptionsEmitter',
        'outputVisibilityChangeEmitter',
        'onDidFindMatchesEmitter',
        'onDidSelectFindMatchEmitter',
        'onDidRequestCenterEditorEmitter',
        'onDidCellHeightChangeEmitter'
    ] as const;
    const eventNames = [
        'onDidChangeOutputs',
        'onDidChangeOutputItems',
        'onDidChangeContent',
        'onDidChangeMetadata',
        'onDidChangeInternalMetadata',
        'onDidChangeLanguage',
        'onDidChangeEditorOptions',
        'onDidChangeOutputVisibility',
        'onDidFindMatches',
        'onDidSelectFindMatch',
        'onDidRequestCenterEditor',
        'onDidCellHeightChange'
    ] as const;

    it('disposes every cell emitter, tracked listener and cached view reference idempotently', () => {
        const cell = new cellModelModule.NotebookCellModel() as unknown as Record<string, any>;
        for (const eventName of eventNames) {
            cell[eventName](() => undefined);
        }
        for (const emitterName of emitterNames) {
            expect(listenerCount(cell[emitterName] as Emitter<unknown>)).toBe(1);
        }
        const trackedDisposable = { dispose: vi.fn() };
        cell.toDispose.push(trackedDisposable);
        cell.textModel = { isDisposed: () => false, getText: () => 'x' };
        cell.onMarkdownFind = vi.fn();

        cell.dispose();

        for (const emitterName of emitterNames) {
            expect(listenerCount(cell[emitterName] as Emitter<unknown>)).toBe(0);
        }
        expect(trackedDisposable.dispose).toHaveBeenCalledTimes(1);
        expect(cell.toDispose.disposed).toBe(true);
        expect(cell.textModel).toBeUndefined();
        expect(cell.onMarkdownFind).toBeUndefined();

        cell.dispose();
        expect(trackedDisposable.dispose).toHaveBeenCalledTimes(1);
    });

    it('detaches text-model listeners on dispose and rejects a late resolved text model', async () => {
        const cell = new cellModelModule.NotebookCellModel() as unknown as Record<string, any>;
        const textModelEmitter = new Emitter<unknown>();
        const textModel = {
            isDisposed: () => false,
            getText: () => 'resolved',
            onDidChangeContent: textModelEmitter.event
        };
        const reference = {
            object: textModel,
            dispose: vi.fn()
        };
        cell.textModelService = {
            getOrCreateNotebookCellModelReference: vi.fn(async () => reference)
        };
        cell.props = {
            uri: { toString: () => 'file:///workspace/demo.ipynb#1' },
            handle: 1,
            source: '',
            language: 'python',
            cellKind: CellKind.Code,
            outputs: []
        };
        await expect(cell.resolveTextModel()).resolves.toBe(textModel);
        expect(listenerCount(textModelEmitter)).toBe(1);
        expect(cell.textModel).toBe(textModel);

        cell.dispose();

        expect(listenerCount(textModelEmitter)).toBe(0);
        expect(reference.dispose).toHaveBeenCalledTimes(1);
        expect(cell.textModel).toBeUndefined();

        const lateModel = {
            isDisposed: () => false,
            getText: () => '',
            onDidChangeContent: vi.fn()
        };
        const lateReference = { object: lateModel, dispose: vi.fn() };
        let resolveReference!: (value: typeof lateReference) => void;
        const pendingCell = new cellModelModule.NotebookCellModel() as unknown as Record<string, any>;
        pendingCell.textModelService = {
            getOrCreateNotebookCellModelReference: vi.fn(
                () =>
                    new Promise<typeof lateReference>((resolve) => {
                        resolveReference = resolve;
                    })
            )
        };
        pendingCell.props = cell.props;
        const pending = pendingCell.resolveTextModel();
        pendingCell.dispose();
        resolveReference(lateReference);
        await expect(pending).resolves.toBe(lateModel);
        expect(lateReference.dispose).toHaveBeenCalledTimes(1);
        expect(lateModel.onDidChangeContent).not.toHaveBeenCalled();
        expect(pendingCell.textModel).toBeUndefined();
    });
});

describe('Theia notebook editor widget lifecycle', () => {
    function createWidgetHarness() {
        const deferred = new FakeDeferred<any>();
        const contentEmitter = new Emitter<Array<{ kind: number }>>();
        const changedEmitter = new Emitter<void>();
        const readOnlyEmitter = new Emitter<boolean>();
        const executeCommand = vi.fn();
        const viewModel = {
            selectedCell: undefined as unknown,
            initDataModel: vi.fn(),
            setSelectedCell: vi.fn(),
            dispose: vi.fn()
        };
        const widget = new editorWidgetModule.NotebookEditorWidget() as unknown as Record<string, any>;
        const model = {
            uri: { toString: () => 'file:///workspace/demo.ipynb' },
            cells: [{ source: 'x = 1' }],
            readOnly: false,
            onDidChangeContent: contentEmitter.event,
            onContentChanged: changedEmitter.event,
            onDidChangeReadOnly: readOnlyEmitter.event,
            dispose: vi.fn()
        };
        widget.props = {
            uri: model.uri,
            notebookType: 'jupyter-notebook',
            notebookData: deferred.promise
        };
        widget.commandRegistry = { executeCommand };
        widget.markdownCellRenderer = {};
        widget.codeCellRenderer = {};
        widget._viewModel = viewModel;
        widget.cellOutputWebview = {
            init: vi.fn(),
            cellsChanged: vi.fn(),
            dispose: vi.fn(),
            render: () => null
        };
        widget.notebookEditorService = { addNotebookEditor: vi.fn() };
        widget.notebookContextManager = { init: vi.fn(), dispose: vi.fn() };
        widget.viewportService = { dispose: vi.fn() };
        widget.debounceFind = vi.fn();
        widget.update = vi.fn();
        return { widget, model, deferred, contentEmitter, changedEmitter, readOnlyEmitter, executeCommand, viewModel };
    }

    it('tracks the ready.then content listener in widget disposal', async () => {
        const harness = createWidgetHarness();
        const { widget, model, deferred, contentEmitter, viewModel } = harness;
        widget.init();
        deferred.resolve(model);
        await widget.ready;
        await Promise.resolve();
        await Promise.resolve();

        expect(viewModel.initDataModel).toHaveBeenCalledWith(model);
        expect(listenerCount(contentEmitter as Emitter<unknown>)).toBe(2);

        widget.dispose();

        expect(listenerCount(contentEmitter as Emitter<unknown>)).toBe(0);
        expect(model.dispose).toHaveBeenCalled();
    });

    it('guards ready and waitForData when the widget disposes before the model resolves', async () => {
        const harness = createWidgetHarness();
        const { widget, model, deferred, contentEmitter, executeCommand, viewModel } = harness;
        widget.init();
        widget.dispose();
        deferred.resolve(model);
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();

        expect(viewModel.initDataModel).not.toHaveBeenCalled();
        expect(viewModel.setSelectedCell).not.toHaveBeenCalled();
        expect(executeCommand).not.toHaveBeenCalled();
        expect(widget.model).toBeUndefined();
        expect(listenerCount(contentEmitter as Emitter<unknown>)).toBe(0);
    });
});

describe('Theia notebook view model lifecycle', () => {
    it('disposes model subscriptions, cell view models and emitters when the model or view model closes', () => {
        const addRemoveEmitter = new Emitter<{ newCellIds?: number[]; externalEvent?: boolean; rawEvent?: unknown }>();
        const disposeEmitter = new Emitter<void>();
        const cells = [new FakeCell(1), new FakeCell(2)];
        const model = {
            uri: { toString: () => 'file:///workspace/demo.ipynb' },
            cells,
            getCellByHandle: (handle: number) => cells.find((cell) => cell.handle === handle),
            onDidAddOrRemoveCell: addRemoveEmitter.event,
            onDidDispose: disposeEmitter.event
        };
        const viewModel = new viewModelModule.NotebookViewModel();
        viewModel.initDataModel(model as never);
        expect(viewModel.cellViewModels.size).toBe(2);
        expect(listenerCount(addRemoveEmitter as Emitter<unknown>)).toBe(1);
        expect(listenerCount(disposeEmitter as Emitter<unknown>)).toBe(1);

        const addedCell = new FakeCell(3);
        cells.push(addedCell);
        addRemoveEmitter.fire({ newCellIds: [3], externalEvent: false });
        expect(viewModel.cellViewModels.has(3)).toBe(true);

        disposeEmitter.fire();
        expect(viewModel.cellViewModels.size).toBe(0);
        expect(viewModel.selectedCell).toBeUndefined();
        expect(listenerCount(addRemoveEmitter as Emitter<unknown>)).toBe(0);
        expect(listenerCount(disposeEmitter as Emitter<unknown>)).toBe(0);
    });

    it('disposes every CellViewModel emitter and releases the cell reference', () => {
        const cell = new FakeCell(4);
        const onDispose = vi.fn();
        const cellViewModel = new viewModelModule.CellViewModel(cell as never, onDispose);
        const focusListener = vi.fn();
        cellViewModel.onWillFocusCellEditor(focusListener);
        expect(
            listenerCount((cellViewModel as unknown as { onWillFocusCellEditorEmitter: Emitter<unknown> }).onWillFocusCellEditorEmitter)
        ).toBe(1);

        cellViewModel.dispose();

        expect(onDispose).toHaveBeenCalledTimes(1);
        expect(cellViewModel.editing).toBe(false);
        expect(
            listenerCount(
                (cellViewModel as unknown as { onDidRequestCellEditChangeEmitter: Emitter<unknown> }).onDidRequestCellEditChangeEmitter
            )
        ).toBe(0);
        expect(
            listenerCount((cellViewModel as unknown as { onWillFocusCellEditorEmitter: Emitter<unknown> }).onWillFocusCellEditorEmitter)
        ).toBe(0);
        expect(
            listenerCount((cellViewModel as unknown as { onWillBlurCellEditorEmitter: Emitter<unknown> }).onWillBlurCellEditorEmitter)
        ).toBe(0);
        expect((cellViewModel as unknown as { cell?: unknown }).cell).toBeUndefined();

        cellViewModel.requestFocusEditor();
        expect(focusListener).not.toHaveBeenCalled();
    });
});

describe('Theia notebook context manager lifecycle', () => {
    function createHarness() {
        const scopedStores: Array<{ setContext: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn> }> = [];
        const contextKeyService = {
            createScoped: vi.fn(() => {
                const store = { setContext: vi.fn(), dispose: vi.fn() };
                scopedStores.push(store);
                return store;
            }),
            createOverlay: vi.fn((entries: Iterable<[string, unknown]>) => ({ entries }))
        };
        const kernelEmitter = new Emitter<{ notebook: { toString(): string }; newKernel?: { id: string } }>();
        const executionEmitter = new Emitter<{ notebook: { toString(): string }; cellHandle: number; changed?: { state: number } }>();
        const contentEmitter = new Emitter<Array<{ kind: number }>>();
        const selectedCellEmitter = new Emitter<{ cell?: { handle: number; cellKind: number }; scrollIntoView?: boolean }>();
        const cellEditEmitter = new Emitter<boolean>();
        const outputFocusEmitter = new Emitter<boolean>();
        const cell = { handle: 1, cellKind: CellKind.Markup, outputs: [] };
        const cellViewModel = { editing: false, onDidRequestCellEditChange: cellEditEmitter.event };
        const model = {
            uri: { toString: () => 'file:///workspace/demo.ipynb' },
            cells: [cell],
            onDidChangeContent: contentEmitter.event
        };
        const viewModel = {
            selectedCell: cell,
            cellViewModels: new Map([[cell.handle, cellViewModel]]),
            onDidChangeSelectedCell: selectedCellEmitter.event
        };
        const widget = {
            node: {} as HTMLElement,
            notebookType: 'jupyter-notebook',
            model,
            viewModel,
            getResourceUri: () => model.uri,
            onDidChangeOutputInputFocus: outputFocusEmitter.event
        };
        return {
            scopedStores,
            contextKeyService,
            kernelEmitter,
            executionEmitter,
            contentEmitter,
            selectedCellEmitter,
            cellEditEmitter,
            outputFocusEmitter,
            widget
        };
    }

    it('disposes the scoped context store and every subscription on dispose', () => {
        const harness = createHarness();
        const manager = new contextManagerModule.NotebookContextManager() as unknown as Record<string, any>;
        manager.contextKeyService = harness.contextKeyService;
        manager.notebookKernelService = {
            getSelectedNotebookKernel: vi.fn(() => undefined),
            onDidChangeSelectedKernel: harness.kernelEmitter.event
        };
        manager.executionStateService = { onDidChangeExecution: harness.executionEmitter.event };

        manager.init(harness.widget);
        expect(harness.scopedStores).toHaveLength(1);
        expect(listenerCount(harness.kernelEmitter)).toBe(1);
        expect(listenerCount(harness.executionEmitter)).toBe(1);
        expect(listenerCount(harness.contentEmitter)).toBe(1);
        expect(listenerCount(harness.selectedCellEmitter)).toBe(1);
        expect(listenerCount(harness.cellEditEmitter)).toBe(1);
        expect(listenerCount(harness.outputFocusEmitter)).toBe(1);

        manager.dispose();

        expect(harness.scopedStores[0].dispose).toHaveBeenCalledTimes(1);
        expect(listenerCount(harness.kernelEmitter)).toBe(0);
        expect(listenerCount(harness.executionEmitter)).toBe(0);
        expect(listenerCount(harness.contentEmitter)).toBe(0);
        expect(listenerCount(harness.selectedCellEmitter)).toBe(0);
        expect(listenerCount(harness.cellEditEmitter)).toBe(0);
        expect(listenerCount(harness.outputFocusEmitter)).toBe(0);
        expect(manager.cellContexts.size).toBe(0);
        expect(manager.context).toBeUndefined();

        manager.dispose();
        expect(harness.scopedStores[0].dispose).toHaveBeenCalledTimes(1);
    });

    it('disposes previous scoped state and subscriptions when reinitialized', () => {
        const first = createHarness();
        const second = createHarness();
        const manager = new contextManagerModule.NotebookContextManager() as unknown as Record<string, any>;
        manager.contextKeyService = {
            createScoped: vi
                .fn()
                .mockImplementationOnce(first.contextKeyService.createScoped)
                .mockImplementationOnce(second.contextKeyService.createScoped),
            createOverlay: vi.fn(() => ({}))
        };
        manager.notebookKernelService = {
            getSelectedNotebookKernel: vi.fn(() => undefined),
            onDidChangeSelectedKernel: new Emitter().event
        };
        manager.executionStateService = { onDidChangeExecution: new Emitter().event };

        manager.init(first.widget);
        const firstScopedStore = first.scopedStores[0];
        expect(firstScopedStore).toBeDefined();
        manager.init(second.widget);

        expect(firstScopedStore.dispose).toHaveBeenCalledTimes(1);
        expect(listenerCount(first.contentEmitter)).toBe(0);
        expect(listenerCount(first.selectedCellEmitter)).toBe(0);
        expect(listenerCount(first.cellEditEmitter)).toBe(0);
        expect(listenerCount(first.outputFocusEmitter)).toBe(0);
        expect(second.scopedStores).toHaveLength(1);
        expect(listenerCount(second.contentEmitter)).toBe(1);
        expect(listenerCount(second.selectedCellEmitter)).toBe(1);
        expect(listenerCount(second.cellEditEmitter)).toBe(1);
        expect(listenerCount(second.outputFocusEmitter)).toBe(1);
    });
});

describe('Theia notebook output webview lifecycle', () => {
    function createHarness() {
        const optionsEmitter = new Emitter<unknown>();
        const addRemoveEmitter = new Emitter<{ newCellIds?: number[] }>();
        const cellOutputsEmitter = new Emitter<unknown>();
        const cellOutputItemsEmitter = new Emitter<unknown>();
        const cellHeightEmitter = new Emitter<number>();
        const cellVisibilityEmitter = new Emitter<boolean>();
        const editorKernelEmitter = new Emitter<unknown>();
        const editorRendererEmitter = new Emitter<unknown>();
        const messageEmitter = new Emitter<unknown>();
        const cell = {
            handle: 1,
            outputs: [],
            onDidChangeOutputs: cellOutputsEmitter.event,
            onDidChangeOutputItems: cellOutputItemsEmitter.event,
            onDidCellHeightChange: cellHeightEmitter.event,
            onDidChangeOutputVisibility: cellVisibilityEmitter.event
        };
        const notebook = {
            viewType: 'jupyter-notebook',
            cells: [cell],
            onDidAddOrRemoveCell: addRemoveEmitter.event,
            getVisibleCells: () => [cell],
            getCellByHandle: () => cell
        };
        const editor = {
            id: 'notebook:test',
            onDidPostKernelMessage: editorKernelEmitter.event,
            onPostRendererMessage: editorRendererEmitter.event
        };
        const webviewWidget = {
            node: { remove: vi.fn() },
            isHidden: false,
            isAttached: false,
            isDisposed: false,
            dispose: vi.fn(() => {
                if (webviewWidget.isAttached) {
                    throw new Error('Widget is not attached.');
                }
                webviewWidget.isDisposed = true;
            }),
            setContentOptions: vi.fn(),
            setHTML: vi.fn(),
            onMessage: messageEmitter.event,
            processMessage: vi.fn((message: { type?: string }) => {
                if (message?.type === 'before-attach' || message?.type === 'after-attach') {
                    webviewWidget.isAttached = true;
                } else if (message?.type === 'after-detach') {
                    webviewWidget.isAttached = false;
                }
            }),
            setIframeHeight: vi.fn(),
            sendMessage: vi.fn(),
            show: vi.fn()
        };
        const options = {
            outputNodeLeftPadding: 0,
            outputFontSize: 0,
            fontSize: 14,
            outputLineHeight: 20,
            outputLineLimit: 10,
            outputScrolling: false,
            outputWordWrap: false,
            outputFontFamily: '',
            fontFamily: ''
        };
        const widgetManager = { getOrCreateWidget: vi.fn(async () => webviewWidget) };
        const impl = new cellOutputWebviewModule.CellOutputWebviewImpl() as Record<string, any>;
        impl.widgetManager = widgetManager;
        impl.notebookOptionsService = {
            computeOutputOptions: () => options,
            onDidChangeOutputOptions: optionsEmitter.event
        };
        impl.workspaceTrustService = { getWorkspaceTrust: vi.fn(async () => true) };
        impl.notebookRendererRegistry = { notebookRenderers: {}, staticNotebookPreloads: [] };
        impl.notebookKernelService = { getSelectedOrSuggestedKernel: vi.fn(() => undefined) };
        impl.additionalOutputCss = '';
        impl.logger = { error: vi.fn() };
        return {
            impl,
            webviewWidget,
            widgetManager,
            notebook,
            editor,
            optionsEmitter,
            addRemoveEmitter,
            cellOutputsEmitter,
            cellOutputItemsEmitter,
            cellHeightEmitter,
            cellVisibilityEmitter,
            editorKernelEmitter,
            editorRendererEmitter,
            messageEmitter
        };
    }

    function expectAllListenersAttached(harness: ReturnType<typeof createHarness>): void {
        expect(listenerCount(harness.optionsEmitter)).toBe(1);
        expect(listenerCount(harness.addRemoveEmitter)).toBe(1);
        expect(listenerCount(harness.cellOutputsEmitter)).toBe(1);
        expect(listenerCount(harness.cellOutputItemsEmitter)).toBe(1);
        expect(listenerCount(harness.cellHeightEmitter)).toBe(1);
        expect(listenerCount(harness.cellVisibilityEmitter)).toBe(1);
        expect(listenerCount(harness.editorKernelEmitter)).toBe(1);
        expect(listenerCount(harness.editorRendererEmitter)).toBe(1);
        expect(listenerCount(harness.messageEmitter)).toBe(1);
    }

    function expectNoListeners(harness: ReturnType<typeof createHarness>): void {
        expect(listenerCount(harness.optionsEmitter)).toBe(0);
        expect(listenerCount(harness.addRemoveEmitter)).toBe(0);
        expect(listenerCount(harness.cellOutputsEmitter)).toBe(0);
        expect(listenerCount(harness.cellOutputItemsEmitter)).toBe(0);
        expect(listenerCount(harness.cellHeightEmitter)).toBe(0);
        expect(listenerCount(harness.cellVisibilityEmitter)).toBe(0);
        expect(listenerCount(harness.editorKernelEmitter)).toBe(0);
        expect(listenerCount(harness.editorRendererEmitter)).toBe(0);
        expect(listenerCount(harness.messageEmitter)).toBe(0);
    }

    it('disposes the WebviewWidget, its node and every model/cell listener on dispose', async () => {
        const harness = createHarness();
        await harness.impl.init(harness.notebook, harness.editor);

        expect(harness.widgetManager.getOrCreateWidget).toHaveBeenCalledWith('plugin-webview', { id: harness.impl.id });
        expectAllListenersAttached(harness);
        // Simulate a widget whose direct DOM container was removed before Lumino
        // disposal: the attached flag still set while the node is detached.
        harness.webviewWidget.isAttached = true;

        expect(() => harness.impl.dispose()).not.toThrow();

        expect(harness.webviewWidget.dispose).toHaveBeenCalledTimes(1);
        expect(harness.webviewWidget.isAttached).toBe(false);
        expect(harness.webviewWidget.isDisposed).toBe(true);
        expect(harness.webviewWidget.processMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'before-detach' }));
        expect(harness.webviewWidget.processMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'after-detach' }));
        expect(harness.webviewWidget.node.remove).toHaveBeenCalled();
        expectNoListeners(harness);
        expect(harness.impl.webviewWidget).toBeUndefined();
        expect(harness.impl.editor).toBeUndefined();
        expect(harness.impl.notebook).toBeUndefined();

        harness.impl.dispose();
        expect(harness.webviewWidget.dispose).toHaveBeenCalledTimes(1);
    });

    it('disposes a WebviewWidget that resolves after the output webview was disposed', async () => {
        const harness = createHarness();
        const pending = new DeferredStub<any>();
        harness.widgetManager.getOrCreateWidget.mockImplementationOnce(() => pending.promise as any);
        const initPromise = harness.impl.init(harness.notebook, harness.editor);

        harness.impl.dispose();
        pending.resolve(harness.webviewWidget);
        await initPromise;

        expect(harness.webviewWidget.dispose).toHaveBeenCalledTimes(1);
        expect(harness.webviewWidget.setContentOptions).not.toHaveBeenCalled();
        expect(harness.webviewWidget.setHTML).not.toHaveBeenCalled();
        expectNoListeners(harness);
    });
});

describe('Theia plugin-ext notebook cell document lifecycle', () => {
    function createHarness() {
        const documentAddEmitter = new Emitter<Array<{ textEditorModel: { uri: unknown } }>>();
        const documentRemoveEmitter = new Emitter<Array<{ toString(): string }>>();
        const cellModelAddedEmitter = new Emitter<any>();
        const modelModeChangedEmitter = new Emitter<any>();
        const modelSavedEmitter = new Emitter<any>();
        const modelWillSaveEmitter = new Emitter<any>();
        const modelDirtyEmitter = new Emitter<any>();
        const modelEncodingEmitter = new Emitter<any>();
        const proxy = {
            $acceptModelChanged: vi.fn(),
            $acceptModelSaved: vi.fn(),
            $acceptModelWillSave: vi.fn(async () => []),
            $acceptDirtyStateChanged: vi.fn(),
            $acceptEncodingChanged: vi.fn(),
            $acceptModelModeChanged: vi.fn()
        };
        const editorsAndDocuments = {
            dispose: vi.fn(),
            onDocumentAdd: documentAddEmitter.event,
            onDocumentRemove: documentRemoveEmitter.event
        };
        const notebookDocuments = { onDidAddNotebookCellModel: cellModelAddedEmitter.event };
        const modelService = {
            onModelModeChanged: modelModeChangedEmitter.event,
            onModelSaved: modelSavedEmitter.event,
            onModelWillSave: modelWillSaveEmitter.event,
            onModelDirtyChanged: modelDirtyEmitter.event,
            onModelEncodingChanged: modelEncodingEmitter.event
        };
        const rpc = { getProxy: () => proxy };
        const documentsMain = new documentsMainModule.DocumentsMainImpl(
            editorsAndDocuments,
            notebookDocuments,
            modelService,
            rpc,
            {},
            {},
            {},
            {}
        ) as Record<string, any>;
        return {
            documentsMain,
            cellModelAddedEmitter,
            documentAddEmitter,
            documentRemoveEmitter,
            proxy
        };
    }

    function createCellModel() {
        const contentEmitter = new Emitter<unknown>();
        const disposeEmitter = new Emitter<void>();
        const uri = { toString: () => 'theia-cell://workspace/demo.ipynb/1' };
        const textEditorModel = {
            uri,
            onDidChangeContent: contentEmitter.event,
            getValueLength: () => 1
        };
        const model = {
            textEditorModel,
            dirty: false,
            isDisposed: () => false,
            onWillDispose: disposeEmitter.event
        };
        return { model, contentEmitter, disposeEmitter };
    }

    it('removes per-model sync collections when notebook cell models dispose', () => {
        const harness = createHarness();
        const baseDisposables = harness.documentsMain.toDispose.disposables.length;
        const cell = createCellModel();

        harness.cellModelAddedEmitter.fire(cell.model);
        expect(harness.documentsMain.syncedModels.size).toBe(1);
        expect(harness.documentsMain.toDispose.disposables.length).toBe(baseDisposables + 1);
        expect(listenerCount(cell.contentEmitter)).toBe(1);

        cell.disposeEmitter.fire();

        expect(harness.documentsMain.syncedModels.size).toBe(0);
        expect(harness.documentsMain.toDispose.disposables.length).toBe(baseDisposables);
        expect(listenerCount(cell.contentEmitter)).toBe(0);
        expect(listenerCount(cell.disposeEmitter)).toBe(0);
    });

    it('ignores a cell model that was already disposed before it was announced', () => {
        const harness = createHarness();
        const baseDisposables = harness.documentsMain.toDispose.disposables.length;
        const cell = createCellModel();
        cell.model.isDisposed = () => true;

        harness.cellModelAddedEmitter.fire(cell.model);

        expect(harness.documentsMain.syncedModels.size).toBe(0);
        expect(harness.documentsMain.toDispose.disposables.length).toBe(baseDisposables);
        expect(listenerCount(cell.contentEmitter)).toBe(0);
    });

    it('replaces and disposes an existing sync collection when the same cell model is added again', () => {
        const harness = createHarness();
        const first = createCellModel();
        const second = createCellModel();

        harness.cellModelAddedEmitter.fire(first.model);
        harness.cellModelAddedEmitter.fire(second.model);

        expect(harness.documentsMain.syncedModels.size).toBe(1);
        expect(listenerCount(first.contentEmitter)).toBe(0);
        expect(listenerCount(second.contentEmitter)).toBe(1);

        harness.documentsMain.dispose();
        expect(harness.documentsMain.syncedModels.size).toBe(0);
        expect(listenerCount(second.contentEmitter)).toBe(0);
    });
});

describe('Theia notebook outline contribution lifecycle', () => {
    function createHarness() {
        const visibilityEmitter = new Emitter<void>();
        const disposeEmitter = new Emitter<void>();
        const selectedCellEmitter = new Emitter<{ cell?: unknown; scrollIntoView?: boolean }>();
        const outlineViewService = {
            onDidSelect: new Emitter<object>().event,
            onDidTapNode: new Emitter<object>().event,
            publish: vi.fn()
        };
        const notebookEditorWidgetService = { onDidChangeFocusedEditor: new Emitter<any>().event };
        const editor = {
            isDisposed: false,
            isVisible: true,
            ready: Promise.resolve(),
            model: { cells: [] },
            viewModel: { selectedCell: undefined, onDidChangeSelectedCell: selectedCellEmitter.event },
            onDidChangeVisibility: visibilityEmitter.event,
            onDidDispose: disposeEmitter.event
        };
        const contribution = new outlineContributionModule.NotebookOutlineContribution() as Record<string, any>;
        contribution.outlineViewService = outlineViewService;
        contribution.notebookEditorWidgetService = notebookEditorWidgetService;
        contribution.notebookService = {};
        contribution.createRoots = vi.fn(async () => [{ id: 'cell-root' }]);
        return {
            contribution,
            editor,
            outlineViewService,
            visibilityEmitter,
            disposeEmitter,
            selectedCellEmitter
        };
    }

    it('clears the current editor and its listeners when focus is lost or the editor disposes', async () => {
        const harness = createHarness();
        await harness.contribution.updateOutline(harness.editor);
        expect(harness.contribution.currentEditor).toBe(harness.editor);
        expect(harness.outlineViewService.publish).toHaveBeenCalledWith([{ id: 'cell-root' }]);
        expect(listenerCount(harness.visibilityEmitter)).toBe(1);
        expect(listenerCount(harness.disposeEmitter)).toBe(1);
        expect(listenerCount(harness.selectedCellEmitter)).toBe(1);

        await harness.contribution.updateOutline(undefined);
        expect(harness.contribution.currentEditor).toBeUndefined();
        expect(listenerCount(harness.visibilityEmitter)).toBe(0);
        expect(listenerCount(harness.disposeEmitter)).toBe(0);
        expect(listenerCount(harness.selectedCellEmitter)).toBe(0);
        expect(harness.outlineViewService.publish).toHaveBeenLastCalledWith([]);

        await harness.contribution.updateOutline(harness.editor);
        expect(listenerCount(harness.visibilityEmitter)).toBe(1);
        harness.disposeEmitter.fire();
        expect(harness.contribution.currentEditor).toBeUndefined();
        expect(listenerCount(harness.visibilityEmitter)).toBe(0);
        expect(listenerCount(harness.disposeEmitter)).toBe(0);
        expect(listenerCount(harness.selectedCellEmitter)).toBe(0);
        expect(harness.outlineViewService.publish).toHaveBeenLastCalledWith([]);
    });

    it('ignores a stale async update after focus clears while the editor becomes ready', async () => {
        const harness = createHarness();
        const deferred = new DeferredStub<void>();
        (harness.editor as unknown as { ready: Promise<void> }).ready = deferred.promise;
        const pending = harness.contribution.updateOutline(harness.editor);
        await harness.contribution.updateOutline(undefined);
        deferred.resolve();
        await pending;
        expect(harness.contribution.currentEditor).toBeUndefined();
        expect(listenerCount(harness.visibilityEmitter)).toBe(0);
        expect(listenerCount(harness.disposeEmitter)).toBe(0);
        expect(listenerCount(harness.selectedCellEmitter)).toBe(0);
        expect(harness.outlineViewService.publish).not.toHaveBeenCalledWith([{ id: 'cell-root' }]);
    });
});

describe('Theia notebook editor widget service lifecycle', () => {
    it('clears focused and current editor references when the editor is removed', () => {
        const service = new notebookEditorWidgetServiceModule.NotebookEditorWidgetService() as Record<string, any>;
        service.contextKeyService = { setContext: vi.fn() };
        service.logger = { warn: vi.fn() };
        const editor = { id: 'notebook:test', isVisible: true };
        const focusedEvents: unknown[] = [];
        const currentEvents: unknown[] = [];
        service.onDidChangeFocusedEditor((editorValue: unknown) => focusedEvents.push(editorValue));
        service.onDidChangeCurrentEditor((editorValue: unknown) => currentEvents.push(editorValue));

        service.addNotebookEditor(editor);
        service.currentEditor = editor;
        expect(service.focusedEditor).toBe(editor);
        expect(service.currentEditor).toBe(editor);
        expect(service.getNotebookEditors()).toEqual([editor]);

        service.removeNotebookEditor(editor);
        expect(service.focusedEditor).toBeUndefined();
        expect(service.currentEditor).toBeUndefined();
        expect(service.getNotebookEditors()).toEqual([]);
        expect(focusedEvents[focusedEvents.length - 1]).toBeUndefined();
        expect(currentEvents[currentEvents.length - 1]).toBeUndefined();
        expect(service.contextKeyService.setContext).toHaveBeenLastCalledWith('notebookEditorFocused', false);
    });
});
