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

vi.mock('@theia/notebook/lib/browser/view-model/notebook-model', async () => {
    const createEmitter = <T>() => {
        const listeners = new Set<(event: T) => void>();
        return {
            event: (listener: (event: T) => void) => {
                listeners.add(listener);
                return { dispose: () => listeners.delete(listener) };
            },
            fire: (event: T) => {
                for (const listener of [...listeners]) {
                    listener(event);
                }
            }
        };
    };

    const CELL_EDIT_REPLACE = 1;
    const CELL_EDIT_OUTPUT = 2;
    const CELL_EDIT_METADATA = 3;
    const CELL_EDIT_LANGUAGE = 4;
    const CELL_EDIT_DOCUMENT_METADATA = 5;
    const CELL_EDIT_MOVE = 6;
    const CELL_EDIT_OUTPUT_ITEMS = 7;
    const CELL_EDIT_PARTIAL_METADATA = 8;
    const CELL_EDIT_PARTIAL_INTERNAL_METADATA = 9;

    class NotebookModel {
        onDirtyChangedEmitter = createEmitter<void>();
        onDirtyChanged = this.onDirtyChangedEmitter.event;
        onDidSaveNotebookEmitter = createEmitter<void>();
        onDidSaveNotebook = this.onDidSaveNotebookEmitter.event;
        onDidAddOrRemoveCellEmitter = createEmitter<{ newCellIds?: number[] }>();
        onDidAddOrRemoveCell = this.onDidAddOrRemoveCellEmitter.event;
        onDidChangeContentEmitter = createEmitter<unknown>();
        onDidChangeContent = this.onDidChangeContentEmitter.event;
        onContentChangedEmitter = createEmitter<void>();
        onContentChanged = this.onContentChangedEmitter.event;
        onDidDisposeEmitter = createEmitter<void>();
        onDidDispose = this.onDidDisposeEmitter.event;

        _dirty = false;
        dirtyCells: any[] = [];
        cells: any[] = [];
        metadata: Record<string, unknown> = {};
        nextHandle = 0;
        props: any;
        fileService: any;
        undoRedoService: any;
        logger: any;
        cellModelFactory: any;
        modelResolverService: any;

        set dirty(value: boolean) {
            const oldState = this._dirty;
            this._dirty = value;
            if (oldState !== value) {
                this.onDirtyChangedEmitter.fire(undefined);
            }
        }

        get dirty(): boolean {
            return this._dirty;
        }

        get readOnly(): boolean | object {
            return this.props?.resource?.readOnly ?? false;
        }

        get uri(): any {
            return this.props.resource.uri;
        }

        get viewType(): string {
            return this.props.viewType;
        }

        async save(): Promise<void> {
            throw new Error('base NotebookModel.save must not be called');
        }

        initialize(): void {
            this.dirty = false;
            this.cells = this.props.data.cells.map((cell: any, index: number) =>
                this.cellModelFactory({
                    uri: this.uri,
                    handle: index,
                    source: cell.source,
                    language: cell.language,
                    cellKind: cell.cellKind,
                    outputs: cell.outputs,
                    metadata: cell.metadata,
                    internalMetadata: cell.internalMetadata,
                    collapseState: cell.collapseState
                })
            );
            for (const cell of this.cells) {
                cell.onDidChangeOutputs(() => {
                    this.dirty = true;
                });
            }
            this.metadata = this.props.data.metadata;
            this.nextHandle = this.cells.length;
        }

        dispose(): void {
            this.onDidDisposeEmitter.fire(undefined);
        }

        getData(): any {
            return {
                cells: this.cells.map((cell) => cell.getData()),
                metadata: this.metadata
            };
        }

        setData(data: any, markDirty = true): void {
            this.dirtyCells = [];
            this.replaceCells(0, this.cells.length, data.cells, false, false);
            this.metadata = data.metadata;
            this.dirty = markDirty;
            this.onDidChangeContentEmitter.fire(undefined);
        }

        cellDirtyChanged(cell: any, dirtyState: boolean): void {
            if (dirtyState) {
                if (!this.dirtyCells.includes(cell)) {
                    this.dirtyCells.push(cell);
                }
            } else {
                const index = this.dirtyCells.indexOf(cell);
                if (index >= 0) {
                    this.dirtyCells.splice(index, 1);
                }
            }
            this.dirty = this.dirtyCells.length > 0;
            this.onContentChangedEmitter.fire(undefined);
        }

        applyEdits(rawEdits: any[]): void {
            for (const edit of rawEdits) {
                let cellIndex = -1;
                if ('index' in edit) {
                    cellIndex = edit.index;
                } else if ('handle' in edit) {
                    cellIndex = this.getCellIndexByHandle(edit.handle);
                }
                const cell = this.cells[cellIndex];
                if (cell) {
                    this.cellDirtyChanged(cell, true);
                }
                switch (edit.editType) {
                    case CELL_EDIT_REPLACE: {
                        const created = edit.cells.map((entry: any) => {
                            const handle = this.nextHandle++;
                            const next = this.cellModelFactory({
                                uri: this.uri,
                                handle,
                                source: entry.source,
                                language: entry.language,
                                cellKind: entry.cellKind,
                                outputs: entry.outputs,
                                metadata: entry.metadata,
                                internalMetadata: entry.internalMetadata,
                                collapseState: entry.collapseState
                            });
                            next.onDidChangeOutputs(() => {
                                this.dirty = true;
                            });
                            return next;
                        });
                        const removed = this.cells.splice(edit.index, edit.count, ...created);
                        removed.forEach((removedCell: any) => removedCell.dispose?.());
                        this.onDidAddOrRemoveCellEmitter.fire({ newCellIds: created.map((entry: any) => entry.handle) });
                        break;
                    }
                    case CELL_EDIT_OUTPUT: {
                        if (cell) {
                            cell.outputs = edit.append ? [...cell.outputs, ...edit.outputs] : [...edit.outputs];
                            cell.fireOutputs?.();
                        }
                        break;
                    }
                    case CELL_EDIT_OUTPUT_ITEMS: {
                        if (cell) {
                            const output = cell.outputs.find((entry: any) => entry.outputId === edit.outputId);
                            if (output) {
                                output.outputs = edit.append ? [...output.outputs, ...edit.items] : [...edit.items];
                                cell.fireOutputItems?.();
                            }
                        }
                        break;
                    }
                    case CELL_EDIT_METADATA: {
                        if (cell) {
                            cell.metadata = edit.metadata;
                            cell.fireMetadata?.();
                        }
                        break;
                    }
                    case CELL_EDIT_PARTIAL_METADATA: {
                        if (cell) {
                            cell.metadata = { ...cell.metadata, ...edit.metadata };
                            cell.fireMetadata?.();
                        }
                        break;
                    }
                    case CELL_EDIT_PARTIAL_INTERNAL_METADATA: {
                        if (cell) {
                            cell.internalMetadata = { ...cell.internalMetadata, ...edit.internalMetadata };
                        }
                        break;
                    }
                    case CELL_EDIT_LANGUAGE: {
                        if (cell) {
                            cell.language = edit.language;
                            cell.fireLanguage?.();
                        }
                        break;
                    }
                    case CELL_EDIT_DOCUMENT_METADATA: {
                        this.metadata = edit.metadata;
                        break;
                    }
                    case CELL_EDIT_MOVE: {
                        const moved = this.cells.splice(cellIndex, edit.length);
                        this.cells.splice(edit.newIdx, 0, ...moved);
                        break;
                    }
                }
            }
            this.onDidChangeContentEmitter.fire(undefined);
            this.onContentChangedEmitter.fire(undefined);
        }

        replaceCells(start: number, deleteCount: number, newCells: any[], computeUndoRedo: boolean, externalEvent: boolean): void {
            void computeUndoRedo;
            void externalEvent;
            const created = newCells.map((entry) => {
                const handle = this.nextHandle++;
                const next = this.cellModelFactory({
                    uri: this.uri,
                    handle,
                    source: entry.source,
                    language: entry.language,
                    cellKind: entry.cellKind,
                    outputs: entry.outputs,
                    metadata: entry.metadata,
                    internalMetadata: entry.internalMetadata,
                    collapseState: entry.collapseState
                });
                next.onDidChangeOutputs(() => {
                    this.dirty = true;
                });
                return next;
            });
            const removed = this.cells.splice(start, deleteCount, ...created);
            removed.forEach((removedCell: any) => removedCell.dispose?.());
            this.onDidAddOrRemoveCellEmitter.fire({ newCellIds: created.map((entry: any) => entry.handle) });
        }

        getCellIndexByHandle(handle: number): number {
            return this.cells.findIndex((cell) => cell.handle === handle);
        }

        getCellByHandle(handle: number): any {
            return this.cells.find((cell) => cell.handle === handle);
        }
    }

    return {
        NotebookModel,
        NotebookModelFactory: Symbol('NotebookModelFactory'),
        createNotebookModelContainer: () => undefined
    };
});

import { BinaryBuffer } from '@theia/core/lib/common/buffer';
import { URI } from '@theia/core/lib/common/uri';
import { CellEditType, CellKind } from '@theia/notebook/lib/common';
import {
    cloneNotebookData,
    NotebookSaveConflictError,
    NotebookSaveState,
    notebookFileVersionKey,
    SafeNotebookModel
} from './safe-notebook-model';

interface Deferred<T = void> {
    readonly promise: Promise<T>;
    resolve(value: T | PromiseLike<T>): void;
    reject(error: unknown): void;
}

function deferred<T = void>(): Deferred<T> {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

interface SimpleEvent<T> {
    (listener: (value: T) => void): { dispose(): void };
    fire(value: T): void;
}

function simpleEvent<T>(): SimpleEvent<T> {
    const listeners = new Set<(value: T) => void>();
    const event = ((listener: (value: T) => void) => {
        listeners.add(listener);
        return { dispose: () => listeners.delete(listener) };
    }) as unknown as SimpleEvent<T>;
    event.fire = (value: T) => {
        for (const listener of [...listeners]) {
            listener(value);
        }
    };
    return event;
}

class FakeCell {
    readonly handle: number;
    source: string;
    language: string;
    readonly cellKind: number;
    outputs: any[];
    metadata: Record<string, unknown>;
    internalMetadata: Record<string, unknown>;
    collapseState: unknown;

    private readonly outputsEmitter: SimpleEvent<unknown> = simpleEvent();
    private readonly outputItemsEmitter: SimpleEvent<unknown> = simpleEvent();
    private readonly contentEmitter: SimpleEvent<unknown> = simpleEvent();
    private readonly languageEmitter: SimpleEvent<unknown> = simpleEvent();
    private readonly metadataEmitter: SimpleEvent<unknown> = simpleEvent();

    readonly onDidChangeOutputs = this.outputsEmitter;
    readonly onDidChangeOutputItems = this.outputItemsEmitter;
    readonly onDidChangeContent = this.contentEmitter;
    readonly onDidChangeLanguage = this.languageEmitter;
    readonly onDidChangeMetadata = this.metadataEmitter;

    constructor(props: any) {
        this.handle = props.handle;
        this.source = props.source;
        this.language = props.language;
        this.cellKind = props.cellKind;
        this.outputs = props.outputs ?? [];
        this.metadata = props.metadata ?? {};
        this.internalMetadata = props.internalMetadata ?? {};
        this.collapseState = props.collapseState;
    }

    getData(): any {
        return {
            cellKind: this.cellKind,
            language: this.language,
            outputs: this.outputs,
            source: this.source,
            collapseState: this.collapseState,
            internalMetadata: this.internalMetadata,
            metadata: this.metadata
        };
    }

    fireOutputs(): void {
        this.outputsEmitter.fire(undefined);
    }

    fireOutputItems(): void {
        this.outputItemsEmitter.fire(undefined);
    }

    fireContent(): void {
        this.contentEmitter.fire(undefined);
    }

    fireLanguage(): void {
        this.languageEmitter.fire(this.language);
    }

    fireMetadata(): void {
        this.metadataEmitter.fire(undefined);
    }

    dispose(): void {
        // no-op
    }
}

async function flushMicrotasks(rounds = 10): Promise<void> {
    for (let index = 0; index < rounds; index += 1) {
        await Promise.resolve();
    }
}

interface StoredFile {
    bytes: string;
    stat: { etag: string; mtime: number; size: number };
}

class FakeFileService {
    readonly files = new Map<string, StoredFile>();
    readonly writes: Array<{ uri: string; bytes: string; options?: { mtime?: number; etag?: string } }> = [];
    writeDelay?: Promise<void>;
    writeFailure?: unknown;
    resolveFailure?: unknown;
    private version = 0;

    seed(uri: URI, bytes: string, etag = 'etag-1', mtime = 100): StoredFile {
        const file = { bytes, stat: { etag, mtime, size: bytes.length } };
        this.files.set(uri.toString(), file);
        return file;
    }

    async resolve(uri: URI, _options?: unknown): Promise<any> {
        if (this.resolveFailure !== undefined) {
            throw this.resolveFailure;
        }
        const file = this.files.get(uri.toString());
        if (!file) {
            throw new Error(`File not found: ${uri.toString()}`);
        }
        return {
            ...file.stat,
            resource: uri,
            name: uri.path.base,
            isFile: true,
            isDirectory: false,
            isSymbolicLink: false,
            isReadonly: false
        };
    }

    async writeFile(uri: URI, buffer: BinaryBuffer, options?: { mtime?: number; etag?: string }): Promise<any> {
        this.writes.push({ uri: uri.toString(), bytes: buffer.toString(), options });
        if (this.writeFailure !== undefined) {
            throw this.writeFailure;
        }
        if (this.writeDelay) {
            await this.writeDelay;
        }
        const key = uri.toString();
        const current = this.files.get(key);
        if (
            options?.etag &&
            options.mtime !== undefined &&
            current &&
            options.etag !== current.stat.etag &&
            options.mtime < current.stat.mtime
        ) {
            throw Object.assign(new Error('File Modified Since'), { fileOperationResult: 3 });
        }
        const bytes = buffer.toString();
        const nextVersion = ++this.version;
        const stat = { etag: `etag-write-${nextVersion}`, mtime: 100 + nextVersion, size: bytes.length };
        this.files.set(key, { bytes, stat });
        return {
            ...stat,
            resource: uri,
            name: uri.path.base,
            isFile: true,
            isDirectory: false,
            isSymbolicLink: false,
            isReadonly: false
        };
    }
}

interface ModelFixture {
    model: SafeNotebookModel;
    fileService: FakeFileService;
    uri: URI;
    serializerSnapshots: any[];
    serializerCalls: number;
    serializerGate?: (call: number) => Promise<void> | undefined;
    serializerFailure?: () => unknown;
    saveEvents: number[];
    dirtyAtSaveEvent: boolean[];
    resolveExistingNotebookData: ReturnType<typeof vi.fn>;
    loggerError: ReturnType<typeof vi.fn>;
    cellFactory: (props: any) => FakeCell;
}

function createModel(options?: {
    uri?: string;
    readOnly?: boolean;
    seedDisk?: boolean;
    cells?: any[];
    metadata?: Record<string, unknown>;
}): ModelFixture {
    const uri = new URI(options?.uri ?? 'file:///workspace/notebook.ipynb');
    const fileService = new FakeFileService();
    if (options?.seedDisk !== false) {
        fileService.seed(uri, '{"cells":[],"metadata":{},"nbformat":4,"nbformat_minor":5}');
    }
    const serializerSnapshots: any[] = [];
    const fixture: ModelFixture = {
        model: undefined as unknown as SafeNotebookModel,
        fileService,
        uri,
        serializerSnapshots,
        serializerCalls: 0,
        saveEvents: [],
        dirtyAtSaveEvent: [],
        resolveExistingNotebookData: vi.fn(),
        loggerError: vi.fn(),
        cellFactory: (props: any) => new FakeCell(props)
    };
    const serializer = {
        options: {},
        toNotebook: vi.fn(),
        fromNotebook: vi.fn(async (data: any) => {
            const call = ++fixture.serializerCalls;
            if (fixture.serializerFailure) {
                throw fixture.serializerFailure();
            }
            const gate = fixture.serializerGate?.(call);
            if (gate) {
                await gate;
            }
            serializerSnapshots.push(data);
            return BinaryBuffer.fromString(JSON.stringify({ source: data.cells[0]?.source ?? '', metadata: data.metadata ?? {} }));
        })
    };
    const data = {
        cells: options?.cells ?? [
            {
                source: 'print("hello")',
                language: 'python',
                cellKind: CellKind.Code,
                outputs: [
                    {
                        outputId: 'out-1',
                        outputs: [{ mime: 'text/plain', data: BinaryBuffer.fromString('hello') }]
                    }
                ],
                metadata: { tags: ['portable'] },
                internalMetadata: {}
            }
        ],
        metadata: options?.metadata ?? {
            kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' },
            language_info: { name: 'python' }
        }
    };
    const model = new SafeNotebookModel();
    Object.assign(model as any, {
        props: {
            data,
            resource: { uri, readOnly: options?.readOnly ?? false },
            viewType: 'jupyter-notebook',
            serializer
        },
        fileService,
        undoRedoService: { undo: vi.fn(), redo: vi.fn(), pushElement: vi.fn() },
        logger: { error: fixture.loggerError, warn: vi.fn(), info: vi.fn(), debug: vi.fn(), trace: vi.fn(), log: vi.fn(), fatal: vi.fn() },
        cellModelFactory: fixture.cellFactory,
        modelResolverService: { resolveExistingNotebookData: fixture.resolveExistingNotebookData }
    });
    (model as any).initialize();
    model.onDidSaveNotebook(() => {
        fixture.saveEvents.push(1);
        fixture.dirtyAtSaveEvent.push(model.dirty);
    });
    fixture.model = model;
    return fixture;
}

function markDirtyByEdit(model: SafeNotebookModel, source: string): void {
    model.applyEdits(
        [
            {
                editType: CellEditType.Replace,
                index: 0,
                count: 1,
                cells: [
                    {
                        source,
                        language: 'python',
                        cellKind: CellKind.Code,
                        outputs: [{ outputId: 'out-1', outputs: [{ mime: 'text/plain', data: BinaryBuffer.fromString(source) }] }],
                        metadata: { tags: ['portable'] },
                        internalMetadata: {}
                    }
                ]
            }
        ],
        false
    );
}

describe('notebook file fingerprint helpers', () => {
    it('builds stable version keys from etag, mtime and size', () => {
        expect(notebookFileVersionKey(undefined)).toBeUndefined();
        expect(notebookFileVersionKey({ etag: 'abc', mtime: 12, size: 34 })).toBe('etag:abc|mtime:12|size:34');
        expect(notebookFileVersionKey({ mtime: 5 })).toBe('mtime:5');
    });

    it('tracks revision and baseline in the pure state machine', () => {
        const state = new NotebookSaveState();
        expect(state.revision).toBe(0);
        expect(state.isCurrent(0)).toBe(true);
        state.bumpRevision();
        expect(state.revision).toBe(1);
        expect(state.isCurrent(0)).toBe(false);
        state.setBaseline({ etag: 'v1', mtime: 10, size: 5 });
        expect(state.expectedVersion()).toBe('etag:v1|mtime:10|size:5');
        expect(state.writeOptions()).toEqual({ mtime: 10, etag: 'v1' });
        state.acceptWrite({ etag: 'v2', mtime: 20, size: 8 });
        expect(state.expectedVersion()).toBe('etag:v2|mtime:20|size:8');
        state.setBaseline(undefined);
        expect(state.writeOptions()).toBeUndefined();
    });

    it('deep clones notebook data including independent binary output buffers', () => {
        const source = BinaryBuffer.fromString('original');
        const data: any = {
            cells: [
                {
                    source: 'x',
                    language: 'python',
                    cellKind: CellKind.Code,
                    outputs: [{ outputId: 'o', outputs: [{ mime: 'image/png', data: source }] }],
                    metadata: { nested: { keep: true } }
                }
            ],
            metadata: { custom: { value: 1 } }
        };
        const cloned = cloneNotebookData(data) as any;
        data.cells[0].metadata.nested.keep = false;
        data.cells[0].outputs[0].outputs[0].data.buffer[0] = 0;
        expect(cloned.cells[0].metadata.nested.keep).toBe(true);
        expect(cloned.cells[0].outputs[0].outputs[0].data.toString()).toBe('original');
    });
});

describe('SafeNotebookModel', () => {
    it('saves a snapshot, awaits storage, clears dirty and fires the save event last', async () => {
        const fixture = createModel();
        const { model, fileService, uri } = fixture;
        markDirtyByEdit(model, 'print("dirty")');
        expect(model.dirty).toBe(true);
        const gate = deferred();
        fileService.writeDelay = gate.promise;
        const order: string[] = [];
        const originalWrite = fileService.writeFile.bind(fileService);
        fileService.writeFile = async (target: URI, buffer: BinaryBuffer, options?: any) => {
            order.push('write-start');
            const result = await originalWrite(target, buffer, options);
            order.push('write-resolved');
            return result;
        };
        model.onDidSaveNotebook(() => order.push('save-event'));
        const savePromise = model.save();
        await flushMicrotasks();
        expect(order).toEqual(['write-start']);
        expect(model.dirty).toBe(true);
        gate.resolve();
        await savePromise;
        expect(order).toEqual(['write-start', 'write-resolved', 'save-event']);
        expect(model.dirty).toBe(false);
        expect((model as any).dirtyCells).toEqual([]);
        expect(fixture.saveEvents).toHaveLength(1);
        expect(fixture.dirtyAtSaveEvent).toEqual([false]);
        expect(fileService.writes).toHaveLength(1);
        expect(fileService.writes[0].uri).toBe(uri.toString());
        expect(JSON.parse(fileService.files.get(uri.toString())!.bytes).source).toBe('print("dirty")');
        expect(fileService.writes[0].options).toEqual({ mtime: 100, etag: 'etag-1' });
    });

    it('serializes the immutable snapshot rather than live edits made while saving', async () => {
        const fixture = createModel();
        const { model, serializerSnapshots } = fixture;
        markDirtyByEdit(model, 'print("first")');
        const serializerGate = deferred();
        fixture.serializerGate = (call) => (call === 1 ? serializerGate.promise : undefined);
        const savePromise = model.save();
        await flushMicrotasks();
        expect(fixture.serializerCalls).toBe(1);
        expect(serializerSnapshots).toHaveLength(0);
        markDirtyByEdit(model, 'print("second")');
        serializerGate.resolve();
        await savePromise;
        expect(serializerSnapshots).toHaveLength(1);
        expect(serializerSnapshots[0].cells[0].source).toBe('print("first")');
        expect(model.cells[0].source).toBe('print("second")');
    });

    it('leaves dirty state intact when serialization rejects and does not touch bytes or fire save', async () => {
        const fixture = createModel();
        const { model, fileService, uri } = fixture;
        markDirtyByEdit(model, 'print("dirty")');
        const dirtyCells = [...(model as any).dirtyCells];
        const before = fileService.files.get(uri.toString())!.bytes;
        fixture.serializerFailure = () => new Error('serializer exploded');
        await expect(model.save()).rejects.toThrow('serializer exploded');
        expect(model.dirty).toBe(true);
        expect((model as any).dirtyCells).toEqual(dirtyCells);
        expect(fixture.saveEvents).toHaveLength(0);
        expect(fileService.writes).toHaveLength(0);
        expect(fileService.files.get(uri.toString())!.bytes).toBe(before);
    });

    it('leaves dirty state intact when write rejects and allows a retry', async () => {
        const fixture = createModel();
        const { model, fileService, uri } = fixture;
        markDirtyByEdit(model, 'print("dirty")');
        const before = fileService.files.get(uri.toString())!.bytes;
        fileService.writeFailure = new Error('permission denied');
        await expect(model.save()).rejects.toThrow('permission denied');
        expect(model.dirty).toBe(true);
        expect((model as any).dirtyCells.length).toBeGreaterThan(0);
        expect(fixture.saveEvents).toHaveLength(0);
        expect(fileService.files.get(uri.toString())!.bytes).toBe(before);

        fileService.writeFailure = undefined;
        await model.save();
        expect(model.dirty).toBe(false);
        expect(fixture.saveEvents).toHaveLength(1);
        expect(JSON.parse(fileService.files.get(uri.toString())!.bytes).source).toBe('print("dirty")');
    });

    it('keeps newer edits dirty and ignores a stale completion when edits happen during a write', async () => {
        const fixture = createModel();
        const { model, fileService, serializerSnapshots, uri } = fixture;
        markDirtyByEdit(model, 'print("one")');
        const writeGate = deferred();
        fileService.writeDelay = writeGate.promise;
        const firstSave = model.save();
        await flushMicrotasks();
        expect(fileService.writes).toHaveLength(1);
        markDirtyByEdit(model, 'print("two")');
        const revisionAfterEdit = model.contentRevision;
        expect(model.dirty).toBe(true);
        writeGate.resolve();
        await firstSave;
        expect(model.dirty).toBe(true);
        expect((model as any).dirtyCells.length).toBeGreaterThan(0);
        expect(fixture.saveEvents).toHaveLength(0);
        expect(serializerSnapshots[0].cells[0].source).toBe('print("one")');
        expect(JSON.parse(fileService.files.get(uri.toString())!.bytes).source).toBe('print("one")');

        fileService.writeDelay = undefined;
        await model.save();
        expect(model.dirty).toBe(false);
        expect(model.contentRevision).toBeGreaterThan(revisionAfterEdit);
        expect(serializerSnapshots[1].cells[0].source).toBe('print("two")');
        expect(fileService.writes[1].options).toEqual({ mtime: 101, etag: 'etag-write-1' });
        expect(fixture.saveEvents).toHaveLength(1);
    });

    it('tracks content revisions for cell insertion, editing, deletion and asynchronous output updates', () => {
        const fixture = createModel();
        const { model } = fixture;
        let revision = model.contentRevision;
        const expectNewRevision = (): void => {
            expect(model.contentRevision).toBeGreaterThan(revision);
            revision = model.contentRevision;
        };

        model.applyEdits(
            [
                {
                    editType: CellEditType.Replace,
                    index: 1,
                    count: 0,
                    cells: [
                        {
                            source: 'print("inserted")',
                            language: 'python',
                            cellKind: CellKind.Code,
                            outputs: [],
                            metadata: {},
                            internalMetadata: {}
                        }
                    ]
                }
            ],
            false
        );
        expect(model.cells).toHaveLength(2);
        expectNewRevision();

        const firstCell = model.cells[0] as unknown as FakeCell;
        firstCell.source = 'print("edited")';
        firstCell.fireContent();
        expectNewRevision();

        firstCell.outputs = [
            ...firstCell.outputs,
            { outputId: 'out-async', outputs: [{ mime: 'text/plain', data: BinaryBuffer.fromString('async output') }] }
        ];
        firstCell.fireOutputs();
        expectNewRevision();
        expect(model.dirty).toBe(true);
        expect((model.getData() as any).cells[0].outputs).toHaveLength(2);

        model.applyEdits(
            [
                {
                    editType: CellEditType.Replace,
                    index: 1,
                    count: 1,
                    cells: []
                }
            ],
            false
        );
        expect(model.cells).toHaveLength(1);
        expectNewRevision();
    });

    it('keeps output changes made during a write dirty and ignores the stale completion', async () => {
        const fixture = createModel();
        const { model, fileService, serializerSnapshots } = fixture;
        markDirtyByEdit(model, 'print("outputs")');
        const writeGate = deferred();
        fileService.writeDelay = writeGate.promise;
        const firstSave = model.save();
        await flushMicrotasks();
        expect(fileService.writes).toHaveLength(1);
        model.applyEdits(
            [
                {
                    editType: CellEditType.Output,
                    index: 0,
                    append: true,
                    outputs: [
                        {
                            outputId: 'out-2',
                            outputs: [{ mime: 'text/plain', data: BinaryBuffer.fromString('second output') }]
                        }
                    ]
                }
            ],
            false
        );
        writeGate.resolve();
        await firstSave;
        expect(model.dirty).toBe(true);
        expect((model as any).dirtyCells.length).toBeGreaterThan(0);
        expect(fixture.saveEvents).toHaveLength(0);
        expect(serializerSnapshots[0].cells[0].outputs).toHaveLength(1);

        fileService.writeDelay = undefined;
        await model.save();
        expect(model.dirty).toBe(false);
        expect(serializerSnapshots[1].cells[0].outputs).toHaveLength(2);
        expect(fixture.saveEvents).toHaveLength(1);
    });

    it('detects external disk changes before overwriting and keeps dirty state', async () => {
        const fixture = createModel();
        const { model, fileService, uri } = fixture;
        markDirtyByEdit(model, 'print("mine")');
        const stored = fileService.files.get(uri.toString())!;
        stored.stat = { ...stored.stat, etag: 'external-etag', mtime: 200, size: 99 };
        const externalBytes = stored.bytes;
        await expect(model.save()).rejects.toBeInstanceOf(NotebookSaveConflictError);
        expect(model.dirty).toBe(true);
        expect((model as any).dirtyCells.length).toBeGreaterThan(0);
        expect(fixture.saveEvents).toHaveLength(0);
        expect(fileService.writes).toHaveLength(0);
        expect(fileService.files.get(uri.toString())!.bytes).toBe(externalBytes);
    });

    it('reports save conflicts through MessageService while keeping dirty state when available', async () => {
        const fixture = createModel();
        const { model, fileService, uri } = fixture;
        const error = vi.fn(async () => undefined);
        (model as any).messageService = { error };
        markDirtyByEdit(model, 'print("mine")');
        const stored = fileService.files.get(uri.toString())!;
        stored.stat = { ...stored.stat, etag: 'external-etag', mtime: 200, size: 99 };
        const externalBytes = stored.bytes;
        await expect(model.save()).resolves.toBeUndefined();
        expect(error).toHaveBeenCalledWith(expect.stringContaining('Notebook changed on disk'));
        expect(model.dirty).toBe(true);
        expect(fixture.saveEvents).toHaveLength(0);
        expect(fileService.writes).toHaveLength(0);
        expect(fileService.files.get(uri.toString())!.bytes).toBe(externalBytes);
    });

    it('maps an optimistic FILE_MODIFIED_SINCE write rejection to a conflict', async () => {
        const fixture = createModel();
        const { model, fileService } = fixture;
        markDirtyByEdit(model, 'print("mine")');
        fileService.writeFailure = Object.assign(new Error('File Modified Since'), { fileOperationResult: 3 });
        await expect(model.save()).rejects.toBeInstanceOf(NotebookSaveConflictError);
        expect(model.dirty).toBe(true);
        expect(fixture.saveEvents).toHaveLength(0);
    });

    it('clears dirtyCells and reports failure only after awaiting storage rejection', async () => {
        const fixture = createModel();
        const { model, fileService } = fixture;
        markDirtyByEdit(model, 'print("mine")');
        let settled = false;
        const rejectionGate = deferred();
        fileService.writeDelay = rejectionGate.promise;
        fileService.writeFailure = undefined;
        const originalWrite = fileService.writeFile.bind(fileService);
        fileService.writeFile = async (target: URI, buffer: BinaryBuffer, options?: any) => {
            await originalWrite(target, buffer, options);
            await rejectionGate.promise;
            throw new Error('late failure');
        };
        const promise = model.save().then(
            () => {
                settled = true;
            },
            () => {
                settled = true;
            }
        );
        await Promise.resolve();
        expect(settled).toBe(false);
        expect(model.dirty).toBe(true);
        rejectionGate.resolve();
        await promise;
        expect(settled).toBe(true);
        expect(model.dirty).toBe(true);
        expect(fixture.saveEvents).toHaveLength(0);
    });

    it('rejects saves for a read-only resource without writing or clearing dirty', async () => {
        const fixture = createModel({ readOnly: true });
        const { model, fileService } = fixture;
        markDirtyByEdit(model, 'print("mine")');
        await expect(model.save()).rejects.toThrow('read-only');
        expect(model.dirty).toBe(true);
        expect(fileService.writes).toHaveLength(0);
        expect(fixture.saveEvents).toHaveLength(0);
    });

    it('updates the baseline on revert and clears dirty state safely', async () => {
        const fixture = createModel();
        const { model, fileService, uri, resolveExistingNotebookData } = fixture;
        markDirtyByEdit(model, 'print("dirty")');
        const nextData = {
            cells: [
                {
                    source: 'print("from disk")',
                    language: 'python',
                    cellKind: CellKind.Code,
                    outputs: [],
                    metadata: {},
                    internalMetadata: {}
                }
            ],
            metadata: { kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' } }
        };
        resolveExistingNotebookData.mockResolvedValue(nextData);
        const stored = fileService.files.get(uri.toString())!;
        stored.stat = { ...stored.stat, etag: 'reverted-etag', mtime: 300 };
        await model.revert();
        expect(model.dirty).toBe(false);
        expect(model.cells[0].source).toBe('print("from disk")');
        expect((model as any).saveState.expectedVersion()).toContain('reverted-etag');

        markDirtyByEdit(model, 'print("after revert")');
        fileService.writeDelay = undefined;
        await model.save();
        expect(fileService.writes[0].options).toEqual({ mtime: 300, etag: 'reverted-etag' });
    });

    it('discards dirty changes on revert without writing or mutating the original file', async () => {
        const fixture = createModel();
        const { model, fileService, uri, resolveExistingNotebookData } = fixture;
        const stored = fileService.files.get(uri.toString())!;
        const originalBytes = stored.bytes;
        const originalStat = { ...stored.stat };
        markDirtyByEdit(model, 'print("dirty discard")');
        const diskData = {
            cells: [
                {
                    source: 'print("from original disk")',
                    language: 'python',
                    cellKind: CellKind.Code,
                    outputs: [],
                    metadata: {},
                    internalMetadata: {}
                }
            ],
            metadata: { kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' } }
        };
        let writesWhenLoaded = -1;
        resolveExistingNotebookData.mockImplementation(async () => {
            writesWhenLoaded = fileService.writes.length;
            return diskData;
        });

        await model.revert();

        expect(writesWhenLoaded).toBe(0);
        expect(fileService.writes).toHaveLength(0);
        expect(fileService.files.get(uri.toString())?.bytes).toBe(originalBytes);
        expect(fileService.files.get(uri.toString())?.stat).toEqual(originalStat);
        expect(model.dirty).toBe(false);
        expect((model as any).dirtyCells).toEqual([]);
        expect(model.cells[0].source).toBe('print("from original disk")');
        expect(fixture.loggerError).not.toHaveBeenCalled();
    });

    it('leaves the original file untouched when discard revert cannot read the notebook', async () => {
        const fixture = createModel();
        const { model, fileService, uri, resolveExistingNotebookData } = fixture;
        const stored = fileService.files.get(uri.toString())!;
        const originalBytes = stored.bytes;
        markDirtyByEdit(model, 'print("dirty discard")');
        resolveExistingNotebookData.mockRejectedValueOnce(new Error('disk read failed'));

        await model.revert();

        expect(fileService.writes).toHaveLength(0);
        expect(fileService.files.get(uri.toString())?.bytes).toBe(originalBytes);
        expect(model.dirty).toBe(true);
        expect(fixture.loggerError).toHaveBeenCalledWith('Failed to revert notebook', expect.any(Error));
    });

    it('runs multiple queued saves serially and writes the newest snapshot last', async () => {
        const fixture = createModel();
        const { model, fileService, serializerSnapshots } = fixture;
        markDirtyByEdit(model, 'print("first")');
        const firstSerializerGate = deferred();
        fixture.serializerGate = (call) => (call === 1 ? firstSerializerGate.promise : undefined);
        const first = model.save();
        await flushMicrotasks();
        expect(fixture.serializerCalls).toBe(1);
        markDirtyByEdit(model, 'print("second")');
        const second = model.save();
        firstSerializerGate.resolve();
        await Promise.all([first, second]);
        expect(serializerSnapshots.map((snapshot) => snapshot.cells[0].source)).toEqual(['print("first")', 'print("second")']);
        expect(fileService.writes).toHaveLength(2);
    });
});
