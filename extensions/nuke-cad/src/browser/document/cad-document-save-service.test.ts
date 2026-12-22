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
import { URI } from '@theia/core/lib/common/uri';
import type { FileService } from '@theia/filesystem/lib/browser/file-service';
import type { FileDialogService } from '@theia/filesystem/lib/browser/file-dialog';
import { NUKE_CAD_SCHEMA_VERSION, type NukeCadDocument } from '../../common/cad-document';

vi.mock('@theia/filesystem/lib/browser/file-service', () => ({ FileService: class FileService {} }));
vi.mock('@theia/filesystem/lib/browser/file-dialog', () => ({ FileDialogService: class FileDialogService {} }));

import { CadDocumentStore } from './cad-document-store';
import { CadDocumentSaveService } from './cad-document-save-service';

function minimalDoc(name = 'bracket'): NukeCadDocument {
    return {
        version: NUKE_CAD_SCHEMA_VERSION,
        name,
        parameters: {},
        datums: [{ id: 'datum-xy', kind: 'XY', name: 'XY' }],
        bodies: [{ id: 'body-1', name: 'Body 1' }],
        sketches: [],
        features: [],
        curves: []
    };
}

function deferred<T>(): {
    promise: Promise<T>;
    resolve: (value: T) => void;
    reject: (error: unknown) => void;
} {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function storeSnapshot(store: CadDocumentStore): Record<string, unknown> {
    return {
        json: store.toJson(),
        uri: store.uri,
        dirty: store.dirty,
        revision: store.revision,
        epoch: store.documentEpoch,
        selection: store.selection,
        canUndo: store.canUndo,
        canRedo: store.canRedo,
        undoDescription: store.nextUndoDescription,
        redoDescription: store.nextRedoDescription,
        drawingVersion: store.drawingVersion
    };
}

function makeStore(doc: NukeCadDocument = minimalDoc()): CadDocumentStore {
    const store = new CadDocumentStore();
    expect(store.loadDocument(doc).success).toBe(true);
    return store;
}

function createHarness(store: CadDocumentStore): {
    service: CadDocumentSaveService;
    fileService: { write: ReturnType<typeof vi.fn> };
    fileDialogService: { showSaveDialog: ReturnType<typeof vi.fn> };
} {
    const fileService = { write: vi.fn(async (_uri: URI, _content: string) => undefined) };
    const fileDialogService = { showSaveDialog: vi.fn(async () => undefined as URI | undefined) };
    const service = new CadDocumentSaveService(
        fileService as unknown as FileService,
        fileDialogService as unknown as FileDialogService,
        store
    );
    return { service, fileService, fileDialogService };
}

describe('CadDocumentSaveService', () => {
    it('reports no-document when nothing is active', async () => {
        const store = new CadDocumentStore();
        const { service, fileService, fileDialogService } = createHarness(store);

        const result = await service.save();

        expect(result).toEqual({ ok: false, reason: 'no-document' });
        expect(fileDialogService.showSaveDialog).not.toHaveBeenCalled();
        expect(fileService.write).not.toHaveBeenCalled();
        expect(store.document).toBeUndefined();
        expect(store.revision).toBe(0);
    });

    it('returns cancelled without writing and preserves the dirty document and history', async () => {
        const store = makeStore();
        store.addBody('Edited');
        store.selectBody('body-1');
        const before = storeSnapshot(store);
        const { service, fileService, fileDialogService } = createHarness(store);
        let changes = 0;
        store.onChange(() => changes++);

        const result = await service.save();

        expect(result).toEqual({ ok: false, reason: 'cancelled' });
        expect(fileDialogService.showSaveDialog).toHaveBeenCalledWith({
            title: 'Save CAD Document',
            inputValue: 'bracket.nuke-cad',
            filters: { 'CAD Document': ['nuke-cad'] }
        });
        expect(fileService.write).not.toHaveBeenCalled();
        expect(changes).toBe(0);
        expect(storeSnapshot(store)).toEqual(before);
        expect(store.dirty).toBe(true);
        expect(store.canUndo).toBe(true);
    });

    it('appends .nuke-cad to a dialog path and commits URI plus clean state in one event', async () => {
        const store = makeStore();
        store.addBody('Edited');
        const expectedJson = store.toJson();
        const revisionBefore = store.revision;
        const epochBefore = store.documentEpoch;
        const selectionBefore = store.selection;
        const { service, fileService, fileDialogService } = createHarness(store);
        fileDialogService.showSaveDialog.mockResolvedValue(new URI('file:///work/project/bracket'));
        const observed: Array<{ uri?: string; dirty: boolean; revision: number }> = [];
        store.onChange(() => observed.push({ uri: store.uri, dirty: store.dirty, revision: store.revision }));

        const result = await service.save();

        expect(result).toEqual({
            ok: true,
            uri: 'file:///work/project/bracket.nuke-cad',
            path: '/work/project/bracket.nuke-cad'
        });
        expect(fileService.write).toHaveBeenCalledTimes(1);
        const [target, content] = fileService.write.mock.calls[0];
        expect(target.toString()).toBe('file:///work/project/bracket.nuke-cad');
        expect(content).toBe(expectedJson);
        expect(observed).toEqual([
            {
                uri: 'file:///work/project/bracket.nuke-cad',
                dirty: false,
                revision: revisionBefore
            }
        ]);
        expect(store.uri).toBe('file:///work/project/bracket.nuke-cad');
        expect(store.dirty).toBe(false);
        expect(store.revision).toBe(revisionBefore);
        expect(store.documentEpoch).toBe(epochBefore);
        expect(store.selection).toEqual(selectionBefore);
        expect(store.canUndo).toBe(true);
    });

    it('writes an existing backing URI without opening the dialog', async () => {
        const store = makeStore();
        store.setUri('file:///work/project/bracket.nuke-cad');
        store.markSaved();
        store.addBody('Edited');
        const { service, fileService, fileDialogService } = createHarness(store);

        const result = await service.save();

        expect(result.ok).toBe(true);
        expect(fileDialogService.showSaveDialog).not.toHaveBeenCalled();
        const [target] = fileService.write.mock.calls[0];
        expect(target.toString()).toBe('file:///work/project/bracket.nuke-cad');
    });

    it('opens the dialog for forceDialog even when a backing URI exists', async () => {
        const store = makeStore();
        store.setUri('file:///work/project/bracket.nuke-cad');
        store.markSaved();
        const { service, fileDialogService } = createHarness(store);
        fileDialogService.showSaveDialog.mockResolvedValue(new URI('file:///work/project/bracket-copy.nuke-cad'));

        const result = await service.save({ forceDialog: true, title: 'Save Copy' });

        expect(result.ok).toBe(true);
        expect(fileDialogService.showSaveDialog).toHaveBeenCalledWith({
            title: 'Save Copy',
            inputValue: 'bracket.nuke-cad',
            filters: { 'CAD Document': ['nuke-cad'] }
        });
    });

    it('writes an explicit targetPath without opening the dialog', async () => {
        const store = makeStore();
        const { service, fileService, fileDialogService } = createHarness(store);

        const result = await service.save({ targetPath: 'file:///templates/pincell.nuke-cad' });

        expect(result).toEqual({
            ok: true,
            uri: 'file:///templates/pincell.nuke-cad',
            path: '/templates/pincell.nuke-cad'
        });
        expect(fileDialogService.showSaveDialog).not.toHaveBeenCalled();
        const [target] = fileService.write.mock.calls[0];
        expect(target.toString()).toBe('file:///templates/pincell.nuke-cad');
        expect(store.uri).toBe('file:///templates/pincell.nuke-cad');
    });

    it('reports a write error and leaves document, URI, dirty state and history unchanged', async () => {
        const store = makeStore();
        store.addBody('Edited');
        store.selectBody('body-1');
        const before = storeSnapshot(store);
        const { service, fileService, fileDialogService } = createHarness(store);
        fileDialogService.showSaveDialog.mockResolvedValue(new URI('file:///work/project/bracket'));
        fileService.write.mockRejectedValue(new Error('disk full'));
        let changes = 0;
        store.onChange(() => changes++);

        const result = await service.save();

        expect(result).toEqual({ ok: false, reason: 'error', message: 'disk full' });
        expect(changes).toBe(0);
        expect(storeSnapshot(store)).toEqual(before);
        expect(store.uri).toBeUndefined();
        expect(store.dirty).toBe(true);
        expect(store.canUndo).toBe(true);
    });

    it('reports a stale completed write when the document is edited during the write', async () => {
        const store = makeStore(minimalDoc('A'));
        store.addParameter('width', 1);
        store.selectBody('body-1');
        const writtenJsonBeforeEdit = store.toJson();
        const targetPath = 'file:///work/A.nuke-cad';
        const { service, fileService } = createHarness(store);
        const writeStarted = deferred<void>();
        const finishWrite = deferred<void>();
        fileService.write.mockImplementationOnce(async () => {
            writeStarted.resolve();
            await finishWrite.promise;
        });
        let changes = 0;
        store.onChange(() => changes++);

        const pending = service.save({ targetPath });
        await writeStarted.promise;
        expect(store.setParameter('width', 2).success).toBe(true);
        const revisionAfterEdit = store.revision;
        const selectionAfterEdit = store.selection;
        const changesAfterEdit = changes;
        const jsonAfterEdit = store.toJson();
        finishWrite.resolve();

        const result = await pending;

        expect(result.ok).toBe(false);
        if (result.ok || result.reason !== 'stale') {
            throw new Error(`Expected stale result, got ${JSON.stringify(result)}`);
        }
        expect(result.written).toBe(true);
        expect(result.uri).toBe(targetPath);
        expect(result.path).toBe('/work/A.nuke-cad');
        expect(result.message).toContain('newer changes are still unsaved');
        expect(fileService.write).toHaveBeenCalledTimes(1);
        expect(fileService.write.mock.calls[0][1]).toBe(writtenJsonBeforeEdit);
        expect(store.uri).toBeUndefined();
        expect(store.dirty).toBe(true);
        expect(store.document?.parameters.width).toBe(2);
        expect(store.toJson()).toBe(jsonAfterEdit);
        expect(store.revision).toBe(revisionAfterEdit);
        expect(store.selection).toEqual(selectionAfterEdit);
        expect(changes).toBe(changesAfterEdit);
        expect(store.canUndo).toBe(true);
        expect(store.undo().success).toBe(true);
        expect(store.document?.parameters.width).toBe(1);
    });

    it('leaves a replacement document B active and untouched when A finishes writing', async () => {
        const store = makeStore(minimalDoc('A'));
        store.setUri('file:///work/A.nuke-cad');
        store.markSaved();
        store.addParameter('a', 1);
        const targetPath = 'file:///work/A-copy.nuke-cad';
        const { service, fileService } = createHarness(store);
        const writeStarted = deferred<void>();
        const finishWrite = deferred<void>();
        fileService.write.mockImplementationOnce(async () => {
            writeStarted.resolve();
            await finishWrite.promise;
        });

        const pending = service.save({ targetPath });
        await writeStarted.promise;
        expect(store.loadDocument(minimalDoc('B')).success).toBe(true);
        store.setUri('file:///work/B.nuke-cad');
        store.markSaved();
        store.addParameter('b', 2);
        store.selectBody('body-1');
        const beforeB = storeSnapshot(store);
        let changes = 0;
        store.onChange(() => changes++);
        finishWrite.resolve();

        const result = await pending;

        expect(result.ok).toBe(false);
        if (result.ok || result.reason !== 'stale') {
            throw new Error(`Expected stale result, got ${JSON.stringify(result)}`);
        }
        expect(result.written).toBe(true);
        expect(result.uri).toBe(targetPath);
        expect(changes).toBe(0);
        expect(storeSnapshot(store)).toEqual(beforeB);
        expect(store.document?.name).toBe('B');
        expect(store.uri).toBe('file:///work/B.nuke-cad');
        expect(store.dirty).toBe(true);
        expect(store.document?.parameters.b).toBe(2);
        const written = JSON.parse(fileService.write.mock.calls[0][1]) as NukeCadDocument;
        expect(written.name).toBe('A');
    });

    it('reports stale when the backing URI changes during the write without an edit', async () => {
        const store = makeStore(minimalDoc('A'));
        store.setUri('file:///work/A.nuke-cad');
        store.markSaved();
        store.addParameter('a', 1);
        const { service, fileService } = createHarness(store);
        const writeStarted = deferred<void>();
        const finishWrite = deferred<void>();
        fileService.write.mockImplementationOnce(async () => {
            writeStarted.resolve();
            await finishWrite.promise;
        });

        const pending = service.save({ targetPath: 'file:///work/A-copy.nuke-cad' });
        await writeStarted.promise;
        store.setUri('file:///work/other.nuke-cad');
        const before = storeSnapshot(store);
        finishWrite.resolve();

        const result = await pending;

        expect(result.ok).toBe(false);
        if (result.ok || result.reason !== 'stale') {
            throw new Error(`Expected stale result, got ${JSON.stringify(result)}`);
        }
        expect(result.written).toBe(true);
        expect(result.uri).toBe('file:///work/A-copy.nuke-cad');
        expect(storeSnapshot(store)).toEqual(before);
        expect(store.uri).toBe('file:///work/other.nuke-cad');
        expect(store.dirty).toBe(true);
    });

    it('prevents a stale Save As from reclaiming ownership and later saves target the active document', async () => {
        const store = makeStore(minimalDoc('A'));
        store.setUri('file:///work/A.nuke-cad');
        store.markSaved();
        store.addParameter('a', 1);
        const { service, fileService, fileDialogService } = createHarness(store);
        const dialogResult = deferred<URI | undefined>();
        fileDialogService.showSaveDialog.mockImplementationOnce(() => dialogResult.promise);
        const writeStarted = deferred<void>();
        const finishWrite = deferred<void>();
        fileService.write.mockImplementationOnce(async () => {
            writeStarted.resolve();
            await finishWrite.promise;
        });

        const pending = service.save({ forceDialog: true });
        await vi.waitFor(() => expect(fileDialogService.showSaveDialog).toHaveBeenCalledTimes(1));
        const selectedPath = new URI('file:///work/B.nuke-cad');
        dialogResult.resolve(selectedPath);
        await writeStarted.promise;

        expect(store.loadDocument(minimalDoc('C')).success).toBe(true);
        store.setUri('file:///work/C.nuke-cad');
        store.markSaved();
        const beforeC = storeSnapshot(store);
        finishWrite.resolve();

        const stale = await pending;
        expect(stale.ok).toBe(false);
        if (stale.ok || stale.reason !== 'stale') {
            throw new Error(`Expected stale result, got ${JSON.stringify(stale)}`);
        }
        expect(stale.written).toBe(true);
        expect(stale.uri).toBe('file:///work/B.nuke-cad');
        expect(storeSnapshot(store)).toEqual(beforeC);
        expect(store.uri).toBe('file:///work/C.nuke-cad');

        const savedC = await service.save();
        expect(savedC).toEqual({ ok: true, uri: 'file:///work/C.nuke-cad', path: '/work/C.nuke-cad' });
        expect(fileDialogService.showSaveDialog).toHaveBeenCalledTimes(1);
        expect(fileService.write).toHaveBeenCalledTimes(2);
        expect(fileService.write.mock.calls[1][0].toString()).toBe('file:///work/C.nuke-cad');
        expect(JSON.parse(fileService.write.mock.calls[1][1]).name).toBe('C');
    });

    it.each(['edit', 'replacement'] as const)(
        'rechecks the source after the save picker and discards the switch on %s without writing',
        async (mutation) => {
            const store = makeStore(minimalDoc('A'));
            store.addParameter('width', 1);
            const { service, fileService, fileDialogService } = createHarness(store);
            const dialogResult = deferred<URI | undefined>();
            fileDialogService.showSaveDialog.mockImplementationOnce(() => dialogResult.promise);

            const pending = service.save({ forceDialog: true });
            await vi.waitFor(() => expect(fileDialogService.showSaveDialog).toHaveBeenCalledTimes(1));
            if (mutation === 'edit') {
                expect(store.setParameter('width', 2).success).toBe(true);
            } else {
                expect(store.loadDocument(minimalDoc('B')).success).toBe(true);
                store.setUri('file:///work/B.nuke-cad');
                store.markSaved();
                store.addParameter('b', 1);
            }
            const before = storeSnapshot(store);
            let changes = 0;
            store.onChange(() => changes++);
            dialogResult.resolve(new URI('file:///work/A.nuke-cad'));

            const result = await pending;

            expect(result.ok).toBe(false);
            if (result.ok || result.reason !== 'stale') {
                throw new Error(`Expected stale result, got ${JSON.stringify(result)}`);
            }
            expect(result.written).toBe(false);
            expect(result.uri).toBeUndefined();
            expect(result.path).toBeUndefined();
            expect(fileService.write).not.toHaveBeenCalled();
            expect(changes).toBe(0);
            expect(storeSnapshot(store)).toEqual(before);
        }
    );

    it('rejects a queued save for model A after model B replaces it without writing B or marking it clean', async () => {
        const store = makeStore(minimalDoc('A'));
        store.setUri('file:///work/A.nuke-cad');
        store.markSaved();
        store.addParameter('a', 1);
        const { service, fileService } = createHarness(store);
        const firstWriteStarted = deferred<void>();
        const firstWriteFinish = deferred<void>();
        fileService.write.mockImplementationOnce(async () => {
            firstWriteStarted.resolve();
            await firstWriteFinish.promise;
        });

        const first = service.save({ targetPath: 'file:///work/A-first.nuke-cad' });
        await firstWriteStarted.promise;
        // Queued while A is still active; it must retain A's intent.
        const queued = service.save({ targetPath: 'file:///work/A-intended.nuke-cad' });
        expect(store.loadDocument(minimalDoc('B')).success).toBe(true);
        store.setUri('file:///work/B.nuke-cad');
        store.markSaved();
        store.addParameter('b', 2);
        const beforeB = storeSnapshot(store);
        const undoBefore = store.nextUndoDescription;
        let changes = 0;
        store.onChange(() => changes++);
        firstWriteFinish.resolve();

        const [firstResult, queuedResult] = await Promise.all([first, queued]);

        expect(firstResult.ok).toBe(false);
        if (firstResult.ok || firstResult.reason !== 'stale') {
            throw new Error(`Expected stale first result, got ${JSON.stringify(firstResult)}`);
        }
        expect(firstResult.written).toBe(true);
        expect(queuedResult.ok).toBe(false);
        if (queuedResult.ok || queuedResult.reason !== 'stale') {
            throw new Error(`Expected stale queued result, got ${JSON.stringify(queuedResult)}`);
        }
        expect(queuedResult.written).toBe(false);
        expect(fileService.write).toHaveBeenCalledTimes(1);
        expect(fileService.write.mock.calls[0][0].toString()).toBe('file:///work/A-first.nuke-cad');
        expect(changes).toBe(0);
        expect(storeSnapshot(store)).toEqual(beforeB);
        expect(store.document?.name).toBe('B');
        expect(store.uri).toBe('file:///work/B.nuke-cad');
        expect(store.dirty).toBe(true);
        expect(store.document?.parameters).toMatchObject({ b: 2 });
        expect(store.nextUndoDescription).toBe(undoBefore);
    });

    it('serializes overlapping saves per store and re-evaluates queued targets to the saved URI', async () => {
        const store = makeStore();
        store.addBody('Edited');
        const { service, fileService, fileDialogService } = createHarness(store);
        const secondService = new CadDocumentSaveService(
            fileService as unknown as FileService,
            fileDialogService as unknown as FileDialogService,
            store
        );
        fileDialogService.showSaveDialog.mockResolvedValue(new URI('file:///work/queued.nuke-cad'));
        const firstWriteStarted = deferred<void>();
        const firstWriteFinish = deferred<void>();
        let activeWrites = 0;
        let maxActiveWrites = 0;
        fileService.write.mockImplementation(async () => {
            activeWrites++;
            maxActiveWrites = Math.max(maxActiveWrites, activeWrites);
            if (fileService.write.mock.calls.length === 1) {
                firstWriteStarted.resolve();
                await firstWriteFinish.promise;
            }
            activeWrites--;
            return undefined;
        });

        const first = service.save({ forceDialog: true });
        await firstWriteStarted.promise;
        const second = secondService.save();
        await Promise.resolve();
        expect(fileService.write).toHaveBeenCalledTimes(1);
        expect(fileService.write.mock.calls[0][0].toString()).toBe('file:///work/queued.nuke-cad');
        firstWriteFinish.resolve();

        const [firstResult, secondResult] = await Promise.all([first, second]);

        expect(firstResult).toEqual({ ok: true, uri: 'file:///work/queued.nuke-cad', path: '/work/queued.nuke-cad' });
        expect(secondResult).toEqual({ ok: true, uri: 'file:///work/queued.nuke-cad', path: '/work/queued.nuke-cad' });
        expect(fileDialogService.showSaveDialog).toHaveBeenCalledTimes(1);
        expect(fileService.write).toHaveBeenCalledTimes(2);
        expect(fileService.write.mock.calls[1][0].toString()).toBe('file:///work/queued.nuke-cad');
        expect(maxActiveWrites).toBe(1);
        expect(store.uri).toBe('file:///work/queued.nuke-cad');
        expect(store.dirty).toBe(false);
    });

    it('writes two sequential saves of the same path with the latest document content', async () => {
        const store = makeStore();
        store.addParameter('width', 1);
        const { service, fileService, fileDialogService } = createHarness(store);
        fileDialogService.showSaveDialog.mockResolvedValue(new URI('file:///work/sequential.nuke-cad'));

        const first = await service.save();
        expect(first.ok).toBe(true);
        const firstJson = fileService.write.mock.calls[0][1] as string;
        expect(store.setParameter('width', 2).success).toBe(true);
        const second = await service.save();

        expect(second).toEqual({ ok: true, uri: 'file:///work/sequential.nuke-cad', path: '/work/sequential.nuke-cad' });
        expect(fileDialogService.showSaveDialog).toHaveBeenCalledTimes(1);
        expect(fileService.write).toHaveBeenCalledTimes(2);
        expect(fileService.write.mock.calls[1][0].toString()).toBe('file:///work/sequential.nuke-cad');
        const secondJson = fileService.write.mock.calls[1][1] as string;
        expect(secondJson).not.toBe(firstJson);
        expect((JSON.parse(firstJson) as NukeCadDocument).parameters.width).toBe(1);
        expect((JSON.parse(secondJson) as NukeCadDocument).parameters.width).toBe(2);
        expect(store.dirty).toBe(false);
        expect(store.uri).toBe('file:///work/sequential.nuke-cad');
        expect(store.canUndo).toBe(true);
    });
});
