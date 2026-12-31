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

import { describe, expect, it } from 'vitest';
import { URI } from '@theia/core/lib/common/uri';
import type { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import {
    getSelectedCellHandle,
    isNotebookEditorWidgetId,
    isNotebookEditorWidgetLike,
    resolveNotebookContextFromWidget,
    resolveSelectedNotebookContext,
    resolveSelectedNotebookWidget
} from './notebook-active-context';

function createModel(uri: URI, handles: number[] = [1, 2]) {
    return {
        uri,
        cells: handles.map((handle) => ({ handle }))
    };
}

describe('notebook-active-context', () => {
    it('resolves a ready notebook widget model and selected cell handle', async () => {
        const uri = new URI('file:///workspace/demo.ipynb');
        const model = { uri, cells: [{ handle: 1 }, { handle: 2 }] };
        const viewModel = { selectedCell: model.cells[1], setSelectedCell: () => undefined };
        const widget = { id: 'notebook:1', model, viewModel, getResourceUri: () => uri };
        expect(isNotebookEditorWidgetLike(widget)).toBe(true);
        const context = await resolveNotebookContextFromWidget(widget);
        expect(context?.model).toBe(model);
        expect(context?.uri.toString()).toBe(uri.toString());
        expect(context?.viewModel).toBe(viewModel);
        expect(getSelectedCellHandle(context)).toBe(2);
    });

    it('awaits the ready promise when the model is not assigned yet', async () => {
        const uri = new URI('file:///workspace/ready.ipynb');
        const model = createModel(uri);
        const widget = {
            id: 'notebook:2',
            ready: Promise.resolve(model),
            viewModel: { setSelectedCell: () => undefined },
            getResourceUri: () => uri
        };
        const context = await resolveNotebookContextFromWidget(widget);
        expect(context?.model).toBe(model);
        expect(context?.uri.toString()).toBe(uri.toString());
        expect(getSelectedCellHandle(context)).toBeUndefined();
    });

    it('falls back to the notebook service lookup by resource URI', async () => {
        const uri = new URI('file:///workspace/lookup.ipynb');
        const model = { uri, cells: [] };
        let requested: URI | undefined;
        const widget = {
            id: 'notebook:3',
            getResourceUri: () => uri,
            viewModel: { setSelectedCell: () => undefined }
        };
        const context = await resolveNotebookContextFromWidget(widget, {
            getNotebookEditorModel: (candidate) => {
                requested = candidate;
                return model as unknown as NotebookModel;
            }
        });
        expect(requested?.toString()).toBe(uri.toString());
        expect(context?.model).toBe(model);
    });

    it('returns undefined for non-notebook widgets and failed ready promises without lookup', async () => {
        expect(isNotebookEditorWidgetLike(undefined)).toBe(false);
        expect(isNotebookEditorWidgetLike({ id: 'explorer', model: {} })).toBe(false);
        expect(await resolveNotebookContextFromWidget({ id: 'explorer' })).toBeUndefined();
        const widget = {
            id: 'notebook:4',
            ready: Promise.reject(new Error('closed')),
            getResourceUri: () => new URI('file:///workspace/closed.ipynb')
        };
        expect(await resolveNotebookContextFromWidget(widget)).toBeUndefined();
    });

    it('recognizes NotebookEditorWidget ids including split counters but not labels', () => {
        expect(isNotebookEditorWidgetId('notebook:file:///workspace/a.ipynb')).toBe(true);
        expect(isNotebookEditorWidgetId('notebook:file:///workspace/a.ipynb:1700000000000')).toBe(true);
        expect(isNotebookEditorWidgetId('notebook:')).toBe(false);
        expect(isNotebookEditorWidgetId('nuke-tools-sidebar')).toBe(false);
        expect(isNotebookEditorWidgetId('file:///workspace/a.ipynb')).toBe(false);
    });

    it('resolves the selected main-area notebook when keyboard focus is in the sidebar', async () => {
        const uri = new URI('file:///workspace/demo.ipynb');
        const model = createModel(uri);
        const notebook = { id: 'notebook:file:///workspace/demo.ipynb:2', model, getResourceUri: () => uri };
        const shell = {
            currentWidget: { id: 'nuke-tools-sidebar', label: 'Nuke Tools' },
            getCurrentWidget: (area: string) => (area === 'main' ? notebook : undefined)
        };
        expect(resolveSelectedNotebookWidget(shell)).toBe(notebook);
        const context = await resolveSelectedNotebookContext(shell);
        expect(context?.model).toBe(model);
    });

    it('uses only the selected main widget and never a stale focused/current notebook', () => {
        const uri = new URI('file:///workspace/old.ipynb');
        const oldNotebook = { id: 'notebook:file:///workspace/old.ipynb', model: createModel(uri), getResourceUri: () => uri };
        const pythonEditor = { id: 'file:///workspace/script.py', model: undefined };
        const terminal = { id: 'terminal-1' };
        const otherNotebook = {
            id: 'notebook:file:///workspace/other.ipynb',
            model: createModel(new URI('file:///workspace/other.ipynb')),
            getResourceUri: () => new URI('file:///workspace/other.ipynb')
        };

        for (const mainWidget of [pythonEditor, terminal]) {
            const shell = {
                currentWidget: oldNotebook,
                focusedEditor: oldNotebook,
                getCurrentWidget: (area: string) => (area === 'main' ? mainWidget : undefined)
            };
            expect(resolveSelectedNotebookWidget(shell)).toBeUndefined();
        }

        const shell = {
            currentWidget: oldNotebook,
            getCurrentWidget: (area: string) => (area === 'main' ? otherNotebook : undefined)
        };
        expect(resolveSelectedNotebookWidget(shell)).toBe(otherNotebook);
    });

    it('refuses a pending ready model that resolves after the widget is disposed or the main selection changes', async () => {
        const uri = new URI('file:///workspace/pending.ipynb');
        const model = createModel(uri);
        let resolveReady!: (value: unknown) => void;
        const pending = new Promise((resolve) => {
            resolveReady = resolve;
        });
        const widget: {
            id: string;
            ready: Promise<unknown>;
            isDisposed?: boolean;
            viewModel: { setSelectedCell: () => void };
            getResourceUri: () => URI;
        } = {
            id: 'notebook:file:///workspace/pending.ipynb',
            ready: pending,
            viewModel: { setSelectedCell: () => undefined },
            getResourceUri: () => uri
        };
        const shell = {
            getCurrentWidget: (area: string) => (area === 'main' ? widget : undefined)
        };
        const resolved = resolveSelectedNotebookContext(shell);
        widget.isDisposed = true;
        resolveReady(model);
        expect(await resolved).toBeUndefined();

        let resolveSwitchReady!: (value: unknown) => void;
        const pendingSwitch = new Promise((resolve) => {
            resolveSwitchReady = resolve;
        });
        const first = {
            id: 'notebook:first',
            ready: pendingSwitch,
            viewModel: { setSelectedCell: () => undefined },
            getResourceUri: () => uri
        };
        const second = { id: 'notebook:second', model: createModel(uri), getResourceUri: () => uri };
        let current: unknown = first;
        const switchingShell = { getCurrentWidget: (area: string) => (area === 'main' ? current : undefined) };
        const switched = resolveSelectedNotebookContext(switchingShell);
        current = second;
        resolveSwitchReady(model);
        expect(await switched).toBeUndefined();
    });

    it('falls back to currentWidget for legacy shells without a main selection and keeps split ids distinct', () => {
        const uri = new URI('file:///workspace/same-name.ipynb');
        const first = { id: 'notebook:file:///workspace/a/same-name.ipynb', model: createModel(uri), getResourceUri: () => uri };
        const second = {
            id: 'notebook:file:///workspace/b/same-name.ipynb:1700000000000',
            model: createModel(uri),
            getResourceUri: () => uri
        };
        expect(resolveSelectedNotebookWidget({ currentWidget: first })).toBe(first);
        expect(resolveSelectedNotebookWidget({ currentWidget: second })).toBe(second);
        expect(resolveSelectedNotebookWidget({ currentWidget: second, getCurrentWidget: () => undefined })).toBe(second);
        expect(resolveSelectedNotebookWidget({ currentWidget: { id: 'explorer' } })).toBeUndefined();
        expect(resolveSelectedNotebookWidget({ currentWidget: { id: 'notebook:disposed', isDisposed: true } })).toBeUndefined();
        expect(resolveSelectedNotebookWidget(undefined)).toBeUndefined();
    });
});
