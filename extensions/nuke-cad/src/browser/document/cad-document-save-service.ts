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
 * Save pipeline for the active `.nuke-cad` document.
 *
 * Saves are serialized per store. Once a destination is resolved, the service
 * captures the document epoch, revision, URI, and exact JSON payload, then
 * writes that snapshot. After the write completes it commits the URI and clean
 * state atomically only if the snapshot still matches the active document; a
 * stale completed write is reported distinctly and leaves newer edits intact.
 * Failed and cancelled writes never change the store.
 *
 * @module nuke-cad/browser/document
 */

import { inject, injectable } from '@theia/core/shared/inversify';
import { URI } from '@theia/core/lib/common/uri';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { FileDialogService } from '@theia/filesystem/lib/browser/file-dialog';
import { CadDocumentStore, type DocumentSnapshot } from './cad-document-store';
import { ensureNukeCadExtension } from '../widgets/cad-viewport/cad-save-path';

/** Options for {@link CadDocumentSaveService.save}. */
export interface CadDocumentSaveOptions {
    /** Always open the save dialog, even when the document is already backed by a file. */
    readonly forceDialog?: boolean;
    /** Write exactly here instead of opening a dialog. Must already carry `.nuke-cad`. */
    readonly targetPath?: string;
    /** Dialog title override (default `Save CAD Document`). */
    readonly title?: string;
}

/** Outcome of {@link CadDocumentSaveService.save}. */
export type CadDocumentSaveResult =
    | { readonly ok: true; readonly uri: string; readonly path: string }
    | { readonly ok: false; readonly reason: 'no-document' | 'cancelled' | 'error'; readonly message?: string }
    | {
          readonly ok: false;
          readonly reason: 'stale';
          /** True when the file was already written before the snapshot went stale. */
          readonly written: boolean;
          readonly message: string;
          /** Target written when {@link written} is true. */
          readonly uri?: string;
          readonly path?: string;
      };

/** Default title used by the save dialog. */
export const CAD_DOCUMENT_SAVE_TITLE = 'Save CAD Document';

const saveQueues = new WeakMap<object, Promise<void>>();

function enqueueSaveForStore<T>(store: object, task: () => Promise<T>): Promise<T> {
    const previous = saveQueues.get(store) ?? Promise.resolve();
    const result = previous.then(task);
    const settled = result.then(
        () => undefined,
        () => undefined
    );
    saveQueues.set(store, settled);
    void settled.then(() => {
        if (saveQueues.get(store) === settled) {
            saveQueues.delete(store);
        }
    });
    return result;
}

/** Resolves a save destination and writes the active document as JSON. */
@injectable()
export class CadDocumentSaveService {
    constructor(
        @inject(FileService) protected readonly fileService: FileService,
        @inject(FileDialogService) protected readonly fileDialogService: FileDialogService,
        @inject(CadDocumentStore) protected readonly store: CadDocumentStore
    ) {}

    /**
     * Save the active document, serialized with other saves for the same store.
     *
     * The document intent (epoch, revision and exact JSON) is captured when
     * `save` is called, so a request queued for model A can never capture a
     * later model B. The target is resolved inside the serialized task so
     * queued saves of the same document re-evaluate a URI assigned by an
     * earlier save. Intent is rechecked after target resolution and before
     * writing; the atomic store transition rechecks the full snapshot after
     * the write. A stale completed write returns `{ ok: false, reason: 'stale',
     * written: true }` without claiming the URI or clearing newer edits.
     */
    async save(options: CadDocumentSaveOptions = {}): Promise<CadDocumentSaveResult> {
        const intent = this.store.captureDocumentSnapshot();
        if (intent === undefined) {
            return { ok: false, reason: 'no-document' };
        }
        return enqueueSaveForStore(this.store, () => this.saveSerialized(options, intent));
    }

    /**
     * Whether the active document still matches the intent captured when the
     * save was requested. The backing URI is deliberately excluded so queued
     * saves of the same document can adopt a URI assigned by an earlier save;
     * epoch, revision and exact JSON must all still match.
     */
    protected intentMatches(intent: DocumentSnapshot): boolean {
        const current = this.store.captureDocumentSnapshot();
        return (
            current !== undefined && current.epoch === intent.epoch && current.revision === intent.revision && current.json === intent.json
        );
    }

    protected async saveSerialized(options: CadDocumentSaveOptions, intent: DocumentSnapshot): Promise<CadDocumentSaveResult> {
        if (!this.intentMatches(intent)) {
            return this.staleWithoutWrite('The document changed before saving; nothing was written.');
        }
        let target: URI;
        try {
            const resolved = await this.resolveTarget(options);
            if (resolved === 'cancelled') {
                return { ok: false, reason: 'cancelled' };
            }
            target = resolved;
        } catch (error) {
            return { ok: false, reason: 'error', message: error instanceof Error ? error.message : String(error) };
        }

        if (!this.intentMatches(intent)) {
            return this.staleWithoutWrite('The document changed while choosing a save target; nothing was written.');
        }
        const snapshot = this.store.captureDocumentSnapshot();
        if (snapshot === undefined) {
            return this.staleWithoutWrite('The document changed while choosing a save target; nothing was written.');
        }
        if (!this.store.isDocumentSnapshotCurrent(snapshot)) {
            return this.staleWithoutWrite('The document changed before saving; nothing was written.');
        }

        try {
            await this.fileService.write(target, snapshot.json);
        } catch (error) {
            return { ok: false, reason: 'error', message: error instanceof Error ? error.message : String(error) };
        }

        const targetUri = target.toString();
        const targetPath = target.path.toString();
        const commit = this.store.commitSavedSnapshot(snapshot, targetUri);
        if (!commit.success) {
            const detail =
                commit.reason === 'no-document' ? 'the document is no longer active' : 'the document changed before the write completed';
            return {
                ok: false,
                reason: 'stale',
                written: true,
                uri: targetUri,
                path: targetPath,
                message: `Saved ${target.path.base}, but ${detail}. The file contains the earlier snapshot; your newer changes are still unsaved.`
            };
        }
        return { ok: true, uri: targetUri, path: targetPath };
    }

    protected staleWithoutWrite(message: string): CadDocumentSaveResult {
        return { ok: false, reason: 'stale', written: false, message };
    }

    /** Resolve the destination URI, asking the user when no path is available. */
    protected async resolveTarget(options: CadDocumentSaveOptions): Promise<URI | 'cancelled'> {
        if (options.targetPath !== undefined) {
            return new URI(options.targetPath);
        }
        const current = this.store.uri !== undefined ? new URI(this.store.uri) : undefined;
        if (current !== undefined && options.forceDialog !== true) {
            return current;
        }
        const requested = await this.fileDialogService.showSaveDialog({
            title: options.title ?? CAD_DOCUMENT_SAVE_TITLE,
            inputValue: current?.path.base ?? `${this.store.document?.name ?? 'document'}.nuke-cad`,
            filters: { 'CAD Document': ['nuke-cad'] }
        });
        if (requested === undefined) {
            return 'cancelled';
        }
        return requested.withPath(ensureNukeCadExtension(requested.path.toString()));
    }
}
