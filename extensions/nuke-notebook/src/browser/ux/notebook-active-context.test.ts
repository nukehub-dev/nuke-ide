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
import { getSelectedCellHandle, isNotebookEditorWidgetLike, resolveNotebookContextFromWidget } from './notebook-active-context';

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
});
