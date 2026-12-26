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

import { describe, expect, it, vi } from 'vitest';

vi.mock('@theia/notebook/lib/browser/notebook-open-handler', () => ({ NotebookOpenHandler: class NotebookOpenHandler {} }));
vi.mock('@theia/notebook/lib/browser/service/notebook-service', () => ({ NotebookService: class NotebookService {} }));

import { URI } from '@theia/core/lib/common/uri';
import { NotebookCreationService } from './notebook-creation-service';

function createHarness(options?: { openRejects?: boolean }) {
    const data = {
        cells: [{ kind: 2, languageId: 'python', source: '', metadata: { id: 'cell-1' }, outputs: [] }],
        metadata: { nbformat: 4, nbformat_minor: 5, metadata: {} }
    };
    const serialize = vi.fn(async (buffer: { toString(): string }) => {
        const raw = JSON.parse(buffer.toString()) as { cells: unknown[] };
        return { ...data, cells: raw.cells.length === 0 ? [] : data.cells };
    });
    const model = {
        uri: new URI('untitled:/Untitled-notebook-1.ipynb?jupyter-notebook'),
        metadata: {},
        dirty: false,
        dispose: vi.fn()
    };
    const widget = { id: 'notebook:1', model };
    const existingModels = new Map<string, unknown>();
    const notebookService = {
        willOpenNotebook: vi.fn(async () => undefined),
        getNotebookDataProvider: vi.fn(async () => ({ serializer: { toNotebook: serialize } })),
        getNotebookEditorModel: vi.fn((uri: URI) => existingModels.get(uri.toString())),
        createNotebookModel: vi.fn(async (_data: unknown, _viewType: string, resource: { uri: URI }) => {
            model.uri = resource.uri;
            existingModels.set(resource.uri.toString(), model);
            return model;
        })
    };
    const resourceProvider = vi.fn(async (uri: URI) => ({ uri }));
    const openHandler = {
        open: vi.fn(async () => {
            if (options?.openRejects) {
                throw new Error('open failed');
            }
            return widget;
        })
    };
    const service = new NotebookCreationService();
    Object.assign(service as unknown as Record<string, unknown>, {
        notebookService,
        resourceProvider,
        openHandler
    });
    return { service, notebookService, resourceProvider, openHandler, model, widget, serialize, existingModels };
}

describe('NotebookCreationService', () => {
    it('creates an untitled standard notebook from the built-in serializer without writing workspace files', async () => {
        const harness = createHarness();
        const result = await harness.service.createUntitledNotebook();

        expect(harness.notebookService.willOpenNotebook).toHaveBeenCalledWith('jupyter-notebook');
        expect(harness.notebookService.getNotebookDataProvider).toHaveBeenCalledWith('jupyter-notebook');
        expect(harness.serialize).toHaveBeenCalledTimes(1);
        const raw = JSON.parse((harness.serialize.mock.calls[0][0] as { toString(): string }).toString()) as {
            cells: unknown[];
            metadata: Record<string, unknown>;
        };
        expect(raw.cells).toHaveLength(1);
        expect(raw.metadata).toMatchObject({ kernelspec: { name: 'python3', language: 'python' } });
        expect(harness.resourceProvider).toHaveBeenCalledWith(
            expect.objectContaining({
                scheme: 'untitled',
                path: expect.objectContaining({ base: 'Untitled-notebook-1.ipynb' })
            })
        );
        expect(harness.notebookService.createNotebookModel).toHaveBeenCalledWith(
            expect.objectContaining({ cells: expect.any(Array) }),
            'jupyter-notebook',
            expect.objectContaining({ uri: harness.model.uri })
        );
        expect(harness.model.dirty).toBe(true);
        expect(harness.openHandler.open).toHaveBeenCalledWith(harness.model.uri, {
            notebookType: 'jupyter-notebook',
            mode: 'activate'
        });
        expect(result.model).toBe(harness.model);
        expect(result.model.uri.toString()).toBe('untitled:Untitled-notebook-1.ipynb?jupyter-notebook');
        expect(result.widget).toBe(harness.widget);
    });

    it('supports zero initial cells and prepares the model before opening', async () => {
        const harness = createHarness();
        const order: string[] = [];
        harness.openHandler.open.mockImplementationOnce(async () => {
            order.push('open');
            return harness.widget;
        });
        await harness.service.createUntitledNotebook({
            includeInitialCell: false,
            prepare: (model) => {
                order.push(`prepare:${(model as unknown as typeof harness.model).dirty}`);
            }
        });
        const raw = JSON.parse((harness.serialize.mock.calls[0][0] as { toString(): string }).toString()) as { cells: unknown[] };
        expect(raw.cells).toEqual([]);
        expect(order).toEqual(['prepare:false', 'open']);
        expect(harness.model.dirty).toBe(true);
    });

    it('disposes the untitled model and does not open an editor when preparation or opening fails', async () => {
        const harness = createHarness({ openRejects: true });
        await expect(harness.service.createUntitledNotebook()).rejects.toThrow('open failed');
        expect(harness.model.dispose).toHaveBeenCalledTimes(1);

        const prepareHarness = createHarness();
        await expect(
            prepareHarness.service.createUntitledNotebook({
                prepare: () => {
                    throw new Error('prepare failed');
                }
            })
        ).rejects.toThrow('prepare failed');
        expect(prepareHarness.model.dispose).toHaveBeenCalledTimes(1);
        expect(prepareHarness.openHandler.open).not.toHaveBeenCalled();
    });
});
