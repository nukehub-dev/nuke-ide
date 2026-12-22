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

import { beforeAll, describe, expect, it, vi } from 'vitest';
import { URI } from '@theia/core/lib/common/uri';

vi.mock('@theia/core/lib/browser/widgets/react-widget', () => ({ ReactWidget: class {} }));
vi.mock('@theia/core/lib/browser', () => ({ Message: class {} }));
vi.mock('@theia/core/lib/common/message-service', () => ({ MessageService: class MessageService {} }));
vi.mock('@theia/core/lib/common/command', () => ({ CommandService: class CommandService {} }));
vi.mock('@theia/filesystem/lib/browser/file-service', () => ({ FileService: class FileService {} }));
vi.mock('@theia/filesystem/lib/browser/file-dialog', () => ({ FileDialogService: class FileDialogService {} }));
vi.mock('nuke-essentials/lib/theme/browser/components', () => ({
    NukeCheckbox: () => null,
    NukeFormRow: () => null,
    NukeSection: () => null,
    NukeSelect: () => null,
    NukeToolbar: () => null,
    NukeToolbarGroup: () => null
}));
vi.mock('nuke-essentials/lib/theme/browser/components/tooltip', () => ({ Tooltip: () => null }));

import type { FileService } from '@theia/filesystem/lib/browser/file-service';
import type { FileDialogService } from '@theia/filesystem/lib/browser/file-dialog';
import { NUKE_CAD_SCHEMA_VERSION, type NukeCadDocument } from '../../../common/cad-document';
import { CadDocumentStore } from '../../document/cad-document-store';
import { CadDocumentSaveService } from '../../document/cad-document-save-service';

function minimalDoc(): NukeCadDocument {
    return {
        version: NUKE_CAD_SCHEMA_VERSION,
        name: 'drawing-test',
        parameters: {},
        datums: [{ id: 'datum-xy', kind: 'XY', name: 'XY' }],
        bodies: [{ id: 'body-1', name: 'Body 1' }],
        sketches: [],
        features: [],
        curves: []
    };
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

type WidgetModule = typeof import('./drawing-sheet-widget.js');

function makeStoreWithSheet(): { store: CadDocumentStore; sheetId: string } {
    const store = new CadDocumentStore();
    expect(store.loadDocument(minimalDoc()).success).toBe(true);
    const added = store.addSheet('A4');
    expect(added.success).toBe(true);
    const sheetId = store.document?.drawings?.[0]?.id;
    expect(sheetId).toBeDefined();
    return { store, sheetId: sheetId! };
}

function makeWidget(
    widgetModule: WidgetModule,
    store: CadDocumentStore,
    sheetId: string,
    options?: {
        fileService?: { write: ReturnType<typeof vi.fn> };
        fileDialogService?: { showSaveDialog: ReturnType<typeof vi.fn> };
    }
): {
    widget: any;
    fileService: { write: ReturnType<typeof vi.fn> };
    fileDialogService: { showSaveDialog: ReturnType<typeof vi.fn> };
    buildDrawing: ReturnType<typeof vi.fn>;
    messageService: { info: ReturnType<typeof vi.fn>; warn: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };
} {
    const fileService = options?.fileService ?? { write: vi.fn(async () => undefined) };
    const fileDialogService = options?.fileDialogService ?? { showSaveDialog: vi.fn(async () => undefined as URI | undefined) };
    const saveService = new CadDocumentSaveService(
        fileService as unknown as FileService,
        fileDialogService as unknown as FileDialogService,
        store
    );
    const backendService = {
        buildDrawing: vi.fn(async (request: { scriptPath: string; sheetId: string }) => ({
            success: true,
            sheetId: request.sheetId,
            views: []
        }))
    };
    const messageService = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const widget = Object.create(widgetModule.DrawingSheetWidget.prototype);
    Object.assign(widget, {
        documentStore: store,
        documentSaveService: saveService,
        backendService,
        messageService,
        update: vi.fn(),
        closeViewMenu: vi.fn(),
        pendingDocumentDrawingRefresh: false,
        buildGeneration: 0,
        building: false,
        drawingBackendReady: true,
        activeSheetId: sheetId,
        selectedViewId: undefined,
        pendingAutoFitViewId: undefined
    });
    return { widget, fileService, fileDialogService, buildDrawing: backendService.buildDrawing, messageService };
}

describe('DrawingSheetWidget guarded save', () => {
    let widgetModule: WidgetModule;

    beforeAll(async () => {
        widgetModule = await import('./drawing-sheet-widget.js');
    });

    it('routes drawing saves through CadDocumentSaveService and reports cancelled saves without writing or building', async () => {
        const { store, sheetId } = makeStoreWithSheet();
        expect(store.addParameter('width', 1).success).toBe(true);
        const before = {
            json: store.toJson(),
            dirty: store.dirty,
            revision: store.revision,
            epoch: store.documentEpoch,
            canUndo: store.canUndo,
            undoDescription: store.nextUndoDescription
        };
        const { widget, fileService, fileDialogService, buildDrawing, messageService } = makeWidget(widgetModule, store, sheetId);
        fileDialogService.showSaveDialog.mockResolvedValueOnce(undefined);

        await widget.refreshDrawing();

        expect(fileDialogService.showSaveDialog).toHaveBeenCalledWith({
            title: 'Save CAD Document',
            inputValue: 'drawing-test.nuke-cad',
            filters: { 'CAD Document': ['nuke-cad'] }
        });
        expect(fileService.write).not.toHaveBeenCalled();
        expect(buildDrawing).not.toHaveBeenCalled();
        expect(messageService.error).not.toHaveBeenCalled();
        expect(store.toJson()).toBe(before.json);
        expect(store.dirty).toBe(before.dirty);
        expect(store.revision).toBe(before.revision);
        expect(store.documentEpoch).toBe(before.epoch);
        expect(store.canUndo).toBe(before.canUndo);
        expect(store.nextUndoDescription).toBe(before.undoDescription);
    });

    it('does not build drawing linework from a stale save and preserves newer edits', async () => {
        const { store, sheetId } = makeStoreWithSheet();
        store.setUri('file:///work/drawing.nuke-cad');
        store.markSaved();
        expect(store.addParameter('width', 1).success).toBe(true);
        store.selectBody('body-1');
        const writeStarted = deferred<void>();
        const finishWrite = deferred<void>();
        const fileService = {
            write: vi.fn(async () => {
                writeStarted.resolve();
                await finishWrite.promise;
            })
        };
        const { widget, buildDrawing, messageService } = makeWidget(widgetModule, store, sheetId, { fileService });

        const refresh = widget.refreshDrawing();
        await writeStarted.promise;
        expect(store.addParameter('height', 2).success).toBe(true);
        const revisionAfterEdit = store.revision;
        const selectionAfterEdit = store.selection;
        finishWrite.resolve();
        await refresh;

        expect(buildDrawing).not.toHaveBeenCalled();
        expect(messageService.warn).toHaveBeenCalledWith(expect.stringContaining('newer changes are still unsaved'));
        expect(store.dirty).toBe(true);
        expect(store.uri).toBe('file:///work/drawing.nuke-cad');
        expect(store.document?.parameters.height).toBe(2);
        expect(store.revision).toBe(revisionAfterEdit);
        expect(store.selection).toEqual(selectionAfterEdit);
        expect(store.canUndo).toBe(true);
    });

    it('saves through the save service before a clean drawing refresh and builds once', async () => {
        const { store, sheetId } = makeStoreWithSheet();
        expect(store.addParameter('width', 1).success).toBe(true);
        const { widget, fileService, fileDialogService, buildDrawing, messageService } = makeWidget(widgetModule, store, sheetId);
        fileDialogService.showSaveDialog.mockResolvedValueOnce(new URI('file:///work/drawing'));

        await widget.refreshDrawing();

        expect(fileService.write).toHaveBeenCalledTimes(1);
        const [target, content] = fileService.write.mock.calls[0];
        expect(target.toString()).toBe('file:///work/drawing.nuke-cad');
        expect((JSON.parse(content) as NukeCadDocument).parameters.width).toBe(1);
        expect(store.uri).toBe('file:///work/drawing.nuke-cad');
        expect(store.dirty).toBe(false);
        expect(messageService.info).toHaveBeenCalledWith('Saved drawing.nuke-cad');
        expect(buildDrawing).toHaveBeenCalledTimes(1);
        expect(buildDrawing).toHaveBeenCalledWith({ scriptPath: '/work/drawing.nuke-cad', sheetId });
        expect(store.revision).toBe(3);
    });
});
