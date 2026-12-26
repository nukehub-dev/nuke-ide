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

import * as fs from 'fs';
import * as path from 'path';
import { transformSync } from 'esbuild';
import * as React from '@theia/core/shared/react';
import { describe, expect, it, vi } from 'vitest';
import { DisposableCollection } from '@theia/core/lib/common';

type CellEditorModule = {
    CellEditor: new (props: Record<string, unknown>) => any;
};

const variants = [
    { name: 'source', path: 'node_modules/@theia/notebook/src/browser/view/notebook-cell-editor.tsx', loader: 'tsx' as const },
    { name: 'lib', path: 'node_modules/@theia/notebook/lib/browser/view/notebook-cell-editor.js', loader: 'js' as const }
];

function loadCellEditor(variant: (typeof variants)[number], SimpleMonacoEditor: new (...args: unknown[]) => unknown): CellEditorModule {
    const file = path.resolve(process.cwd(), variant.path);
    const source = fs.readFileSync(file, 'utf8');
    const transformed = transformSync(source, {
        loader: variant.loader,
        format: 'cjs',
        target: 'es2020',
        sourcefile: file
    }).code;
    const dependencies: Record<string, unknown> = {
        '@theia/core/shared/react': React,
        '@theia/core/shared/react/jsx-runtime': {
            jsx: () => null,
            jsxs: () => null,
            Fragment: Symbol('Fragment')
        },
        '../view-model/notebook-model.js': { NotebookModel: class NotebookModel {} },
        '../view-model/notebook-cell-model.js': {
            NotebookCellModel: class NotebookCellModel {},
            NotebookCodeEditorFindMatch: class NotebookCodeEditorFindMatch {}
        },
        '@theia/monaco/lib/browser/simple-monaco-editor': { SimpleMonacoEditor },
        '@theia/monaco/lib/browser/monaco-editor': {
            MonacoEditor: class MonacoEditor {},
            MonacoEditorServices: class MonacoEditorServices {}
        },
        '@theia/monaco/lib/browser/monaco-editor-provider': {
            MonacoEditorProvider: Object.assign(class MonacoEditorProvider {}, {
                inlineOptions: { scrollbar: {} }
            })
        },
        '@theia/monaco-editor-core/esm/vs/platform/contextkey/common/contextkey.js': {
            IContextKeyService: Symbol('IContextKeyService')
        },
        '../service/notebook-context-manager.js': { NotebookContextManager: class NotebookContextManager {} },
        '@theia/core': {
            Disposable: class Disposable {},
            DisposableCollection,
            OS: { backend: { EOL: '\n' } }
        },
        './notebook-viewport-service.js': { NotebookViewportService: class NotebookViewportService {} },
        '@theia/monaco-editor-core/esm/vs/editor/common/config/fontInfo.js': {},
        '../contributions/notebook-context-keys.js': {
            NOTEBOOK_CELL_CURSOR_FIRST_LINE: 'notebookCellCursorFirstLine',
            NOTEBOOK_CELL_CURSOR_LAST_LINE: 'notebookCellCursorLastLine'
        },
        '@theia/monaco-editor-core/esm/vs/editor/browser/editorExtensions.js': {
            EditorExtensionsRegistry: { getEditorContributions: () => [] }
        },
        '@theia/monaco-editor-core/esm/vs/editor/common/model/textModel.js': {
            ModelDecorationOptions: { register: (options: unknown) => options }
        },
        '@theia/monaco-editor-core/esm/vs/editor/common/model.js': {
            OverviewRulerLane: { Center: 2 },
            TrackedRangeStickiness: { NeverGrowsWhenTypingAtEdges: 1 }
        },
        '@theia/core/lib/browser': { animationFrame: () => Promise.resolve() },
        '../service/notebook-cell-editor-service.js': { NotebookCellEditorService: class NotebookCellEditorService {} }
    };
    const module = { exports: {} as CellEditorModule };
    const requireForModule = (specifier: string): unknown => {
        if (Object.prototype.hasOwnProperty.call(dependencies, specifier)) {
            return dependencies[specifier];
        }
        throw new Error(`Unexpected dependency '${specifier}' while loading ${variant.path}`);
    };
    const evaluate = new Function('require', 'module', 'exports', transformed) as (
        requireFn: (specifier: string) => unknown,
        module: { exports: CellEditorModule },
        exports: CellEditorModule
    ) => void;
    evaluate(requireForModule, module, module.exports);
    return module.exports;
}

describe.each(variants)('@theia/notebook $name CellEditor lifecycle', (variant) => {
    it('does not create or register an editor when unmounted while the text model resolves', async () => {
        const instances: unknown[] = [];
        class FakeSimpleMonacoEditor {
            readonly uri: unknown;
            constructor(uri: unknown) {
                this.uri = uri;
                instances.push(this);
            }
            setLanguage = vi.fn();
            refresh = vi.fn();
            dispose = vi.fn();
            getControl = () => ({
                onDidContentSizeChange: () => ({ dispose: () => undefined }),
                onDidFocusEditorText: () => ({ dispose: () => undefined }),
                onDidBlurEditorText: () => ({ dispose: () => undefined }),
                onDidChangeCursorSelection: () => ({ dispose: () => undefined }),
                onDidChangeCursorPosition: () => ({ dispose: () => undefined }),
                focus: vi.fn(),
                hasTextFocus: vi.fn(() => false),
                getModel: vi.fn(() => ({ getLineCount: () => 1, getValueInRange: () => '' }))
            });
            onDocumentContentChanged = () => ({ dispose: () => undefined });
        }
        const module = loadCellEditor(variant, FakeSimpleMonacoEditor);

        let resolveTextModel!: (model: unknown) => void;
        const textModel = new Promise((resolve) => {
            resolveTextModel = resolve;
        });
        const container = {
            style: {},
            querySelector: vi.fn(() => null),
            closest: vi.fn(() => null)
        } as unknown as HTMLDivElement;
        const notebookCellEditorService = {
            editorCreated: vi.fn(),
            editorDisposed: vi.fn(),
            editorFocusChanged: vi.fn(),
            getActiveCell: vi.fn(() => undefined)
        };
        const props = {
            notebookModel: { cellDirtyChanged: vi.fn() },
            notebookViewModel: {
                cellViewModels: new Map(),
                selectedCell: undefined,
                onDidChangeSelectedCell: vi.fn(() => ({ dispose: () => undefined })),
                setSelectedCell: vi.fn()
            },
            cell: {
                uri: { toString: () => 'file:///workspace/cell.ipynb#cell' },
                language: 'python',
                editorOptions: {},
                resolveTextModel: vi.fn(() => textModel)
            },
            monacoServices: {},
            notebookContextManager: { scopedStore: {} },
            notebookCellEditorService,
            fontInfo: undefined
        };
        const editor = new module.CellEditor(props as unknown as Record<string, unknown>);
        editor.container = container;

        const pending = editor.initEditor();
        expect(props.cell.resolveTextModel).toHaveBeenCalledTimes(1);
        editor.componentWillUnmount();
        resolveTextModel({ textEditorModel: {} });
        await pending;

        expect(instances).toHaveLength(0);
        expect(notebookCellEditorService.editorCreated).not.toHaveBeenCalled();
        expect(editor.editor).toBeUndefined();
    });
});
