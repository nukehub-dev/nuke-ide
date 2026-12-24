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

/**
 * Save-reliable Theia notebook model.
 *
 * The stock `NotebookModel.save` clears dirty state before serialization and
 * does not await `FileService.writeFile`. This subclass captures an immutable
 * snapshot and content revision first, serializes and writes per destination
 * through `NotebookSaveCoordinator`, checks external disk changes before
 * overwriting, and only clears dirty state and fires `onDidSaveNotebook` after
 * storage accepts the snapshot while the live revision is still current.
 *
 * @module nuke-notebook/browser
 */

import { BinaryBuffer } from '@theia/core/lib/common/buffer';
import { MessageService } from '@theia/core/lib/common/message-service';
import { inject, injectable, optional, postConstruct } from '@theia/core/shared/inversify';
import type { NotebookCellModel } from '@theia/notebook/lib/browser/view-model/notebook-cell-model';
import { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import type { Saveable, SaveOptions } from '@theia/core/lib/browser';
import type { NotebookData } from '@theia/notebook/lib/common';
import { NotebookSaveCoordinator } from './notebook-save-transaction';
import type { NotebookSaveResult } from './notebook-save-transaction';

/** Storage fingerprint captured from a notebook file stat. */
export interface NotebookFileFingerprint {
    readonly etag?: string;
    readonly mtime?: number;
    readonly size?: number;
}

/** Minimal stat shape used to derive a storage fingerprint. */
export interface NotebookStatLike {
    readonly etag?: unknown;
    readonly mtime?: unknown;
    readonly size?: unknown;
}

/** Error raised when a save is refused because the file changed externally. */
export class NotebookSaveConflictError extends Error {
    constructor(
        message = 'Notebook changed on disk since it was last loaded or saved. The save was cancelled to avoid overwriting external changes.'
    ) {
        super(message);
        this.name = 'NotebookSaveConflictError';
        Object.setPrototypeOf(this, NotebookSaveConflictError.prototype);
    }
}

/** Derive a serializable fingerprint from a file stat-like value. */
export function notebookFileFingerprint(stat: NotebookStatLike | undefined | null): NotebookFileFingerprint | undefined {
    if (!stat || typeof stat !== 'object') {
        return undefined;
    }
    const fingerprint: { etag?: string; mtime?: number; size?: number } = {};
    if (typeof stat.etag === 'string' && stat.etag.length > 0) {
        fingerprint.etag = stat.etag;
    }
    if (typeof stat.mtime === 'number' && Number.isFinite(stat.mtime)) {
        fingerprint.mtime = stat.mtime;
    }
    if (typeof stat.size === 'number' && Number.isFinite(stat.size)) {
        fingerprint.size = stat.size;
    }
    return fingerprint.etag !== undefined || fingerprint.mtime !== undefined || fingerprint.size !== undefined ? fingerprint : undefined;
}

/** Stable version key used for optimistic external-conflict comparison. */
export function notebookFileVersionKey(fingerprint: NotebookFileFingerprint | undefined): string | undefined {
    if (!fingerprint) {
        return undefined;
    }
    const parts: string[] = [];
    if (fingerprint.etag !== undefined) {
        parts.push(`etag:${fingerprint.etag}`);
    }
    if (fingerprint.mtime !== undefined) {
        parts.push(`mtime:${fingerprint.mtime}`);
    }
    if (fingerprint.size !== undefined) {
        parts.push(`size:${fingerprint.size}`);
    }
    return parts.length > 0 ? parts.join('|') : undefined;
}

/**
 * Pure revision and baseline-version state used by the notebook model.
 * Revision changes are driven by model content, output and dirty events;
 * baseline fingerprints track only the last state accepted from disk.
 */
export class NotebookSaveState {
    private currentRevision: number;
    private currentBaseline?: NotebookFileFingerprint;

    constructor(initialRevision = 0) {
        this.currentRevision = initialRevision;
    }

    get revision(): number {
        return this.currentRevision;
    }

    get baseline(): NotebookFileFingerprint | undefined {
        return this.currentBaseline;
    }

    bumpRevision(): number {
        this.currentRevision += 1;
        return this.currentRevision;
    }

    isCurrent(revision: number): boolean {
        return this.currentRevision === revision;
    }

    setBaseline(fingerprint: NotebookFileFingerprint | undefined): void {
        this.currentBaseline = fingerprint;
    }

    /** Accept our own successful write and update the optimistic-write baseline. */
    acceptWrite(fingerprint: NotebookFileFingerprint | undefined): void {
        this.currentBaseline = fingerprint;
    }

    expectedVersion(): string | undefined {
        return notebookFileVersionKey(this.currentBaseline);
    }

    writeOptions(): { mtime?: number; etag?: string } | undefined {
        if (!this.currentBaseline) {
            return undefined;
        }
        const options: { mtime?: number; etag?: string } = {};
        if (this.currentBaseline.mtime !== undefined) {
            options.mtime = this.currentBaseline.mtime;
        }
        if (this.currentBaseline.etag !== undefined) {
            options.etag = this.currentBaseline.etag;
        }
        return options.mtime !== undefined || options.etag !== undefined ? options : undefined;
    }
}

function cloneSerializableValue(value: unknown, seen: Map<object, unknown>): unknown {
    if (value === null || typeof value !== 'object') {
        return value;
    }
    if (value instanceof BinaryBuffer) {
        return BinaryBuffer.wrap(new Uint8Array(value.buffer));
    }
    if (value instanceof Date) {
        return new Date(value.getTime());
    }
    if (value instanceof Uint8Array) {
        return new Uint8Array(value);
    }
    if (value instanceof ArrayBuffer) {
        return value.slice(0);
    }
    const existing = seen.get(value);
    if (existing) {
        return existing;
    }
    if (Array.isArray(value)) {
        const result: unknown[] = [];
        seen.set(value, result);
        for (const entry of value) {
            result.push(cloneSerializableValue(entry, seen));
        }
        return result;
    }
    const result: Record<string, unknown> = {};
    seen.set(value, result);
    for (const [key, entry] of Object.entries(value)) {
        result[key] = cloneSerializableValue(entry, seen);
    }
    return result;
}

/** Deep clone notebook data, preserving binary output buffers as independent copies. */
export function cloneNotebookData(data: NotebookData): NotebookData {
    return cloneSerializableValue(data, new Map<object, unknown>()) as NotebookData;
}

function identitySnapshot<T>(value: T): T {
    return value;
}

function isModifiedSinceError(error: unknown): boolean {
    if (!error || typeof error !== 'object') {
        return false;
    }
    return (error as { fileOperationResult?: unknown }).fileOperationResult === 3;
}

const sharedNotebookSaveCoordinator = new NotebookSaveCoordinator<NotebookData>({
    cloneSnapshot: cloneNotebookData,
    isConflictError: isModifiedSinceError
});

/**
 * Notebook model with serialized, verified save transactions.
 *
 * Resolve this class from a child container created by
 * `createNotebookModelContainer` after rebinding `NotebookModel` to it; the
 * inherited property injections remain satisfied by the child container.
 */
@injectable()
export class SafeNotebookModel extends NotebookModel {
    @inject(MessageService)
    @optional()
    protected readonly messageService?: MessageService;

    protected readonly saveState = new NotebookSaveState();
    protected readonly observedCells = new WeakSet<object>();
    protected baselinePromise?: Promise<void>;
    protected disposed = false;

    constructor() {
        super();
        this.onDidChangeContent(() => this.saveState.bumpRevision());
        this.onContentChanged(() => this.saveState.bumpRevision());
        this.onDirtyChanged(() => this.saveState.bumpRevision());
        this.onDidAddOrRemoveCell((event) => {
            for (const handle of event.newCellIds ?? []) {
                const cell = this.getCellByHandle(handle);
                if (cell) {
                    this.observeCell(cell);
                }
            }
        });
    }

    /** Current model content revision, incremented for content, output and dirty changes. */
    get contentRevision(): number {
        return this.saveState.revision;
    }

    @postConstruct()
    override initialize(): void {
        super.initialize();
        for (const cell of this.cells) {
            this.observeCell(cell);
        }
        this.saveState.bumpRevision();
        void this.loadBaseline();
    }

    override dispose(): void {
        this.disposed = true;
        super.dispose();
    }

    override async save(_options?: SaveOptions): Promise<void> {
        if (this.readOnly) {
            throw new Error('Cannot save a read-only notebook.');
        }
        // Capture the immutable snapshot and revision synchronously, before any
        // queue or baseline await, so later edits cannot leak into this save.
        const snapshot = cloneNotebookData(this.getData());
        const revision = this.saveState.revision;
        try {
            await this.loadBaseline();
            const uri = this.uri.toString();
            const result = await sharedNotebookSaveCoordinator.save({
                uri,
                revision,
                snapshot,
                // Snapshot is already immutable; avoid cloning BinaryBuffer outputs twice.
                cloneSnapshot: identitySnapshot,
                expectedVersion: () => this.saveState.expectedVersion(),
                currentVersion: async () => notebookFileVersionKey(await this.readDiskFingerprint()),
                getCurrentRevision: () => this.saveState.revision,
                persist: async (immutableSnapshot) => {
                    const serialized = await this.props.serializer.fromNotebook(immutableSnapshot);
                    const writeOptions = this.saveState.writeOptions();
                    const stat = writeOptions
                        ? await this.fileService.writeFile(this.uri, serialized, writeOptions)
                        : await this.fileService.writeFile(this.uri, serialized);
                    this.saveState.acceptWrite(notebookFileFingerprint(stat));
                }
            });
            if (this.disposed) {
                return;
            }
            this.applySaveResult(result, revision);
        } catch (error) {
            if (!this.messageService) {
                throw error;
            }
            const message = error instanceof Error ? error.message : 'The notebook could not be saved.';
            void Promise.resolve(this.messageService.error(message)).catch(() => undefined);
        }
    }

    override serialize(): Promise<BinaryBuffer> {
        return this.props.serializer.fromNotebook(cloneNotebookData(this.getData()));
    }

    override async revert(options?: Saveable.RevertOptions): Promise<void> {
        if (options?.soft) {
            this.dirtyCells = [];
            this.dirty = false;
            return;
        }
        try {
            const data = await this.modelResolverService.resolveExistingNotebookData(this.props.resource, this.props.viewType);
            if (this.disposed) {
                return;
            }
            this.setData(data, false);
            this.dirtyCells = [];
            this.dirty = false;
            const fingerprint = await this.readDiskFingerprint();
            if (this.disposed) {
                return;
            }
            this.saveState.setBaseline(fingerprint);
        } catch (error) {
            this.logger.error('Failed to revert notebook', error);
        }
    }

    protected applySaveResult(result: NotebookSaveResult, revision: number): void {
        if (result.status === 'failed') {
            throw this.toError(result.error, 'Failed to save notebook.');
        }
        if (result.status === 'conflict') {
            if (result.error instanceof NotebookSaveConflictError) {
                throw result.error;
            }
            const baseMessage = new NotebookSaveConflictError().message;
            const detail = result.error instanceof Error ? result.error.message : undefined;
            throw new NotebookSaveConflictError(detail ? `${baseMessage} ${detail}` : baseMessage);
        }
        if (result.status === 'saved' && this.saveState.isCurrent(revision)) {
            this.dirtyCells = [];
            this.dirty = false;
            this.onDidSaveNotebookEmitter.fire();
        }
        // Superseded saves (edits or a newer save happened during the write)
        // leave dirty flags and dirty cells untouched for the pending save.
    }

    protected toError(error: unknown, fallback: string): Error {
        if (error instanceof Error) {
            return error;
        }
        return new Error(error === undefined ? fallback : `${fallback} ${String(error)}`);
    }

    protected observeCell(cell: NotebookCellModel): void {
        if (!cell || typeof cell !== 'object' || this.observedCells.has(cell)) {
            return;
        }
        this.observedCells.add(cell);
        const bump = () => this.saveState.bumpRevision();
        cell.onDidChangeOutputs(bump);
        cell.onDidChangeOutputItems(bump);
        cell.onDidChangeContent(bump);
        cell.onDidChangeLanguage(bump);
        cell.onDidChangeMetadata(bump);
    }

    protected loadBaseline(): Promise<void> {
        if (!this.baselinePromise) {
            this.baselinePromise = this.readDiskFingerprint().then((fingerprint) => {
                this.saveState.setBaseline(fingerprint);
            });
        }
        return this.baselinePromise;
    }

    protected async readDiskFingerprint(): Promise<NotebookFileFingerprint | undefined> {
        try {
            const stat = await this.fileService.resolve(this.uri, { resolveMetadata: true });
            return notebookFileFingerprint(stat);
        } catch {
            return undefined;
        }
    }
}
