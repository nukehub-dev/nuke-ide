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
 * Save As flow for standard notebooks.
 *
 * Replaces the generic FilesystemSaveableService Save As only for the stock
 * NotebookEditorWidget. It offers a notebook filter, normalizes omitted or
 * repeated `.ipynb` suffixes to one canonical extension, confirms before
 * replacing an existing file, creates new destinations through an exclusive
 * backend write, and keeps newer edits in the source editor when the notebook
 * changes while the serialized snapshot is being written or opened.
 *
 * @module nuke-notebook/browser/editor
 */

import { BinaryBuffer } from '@theia/core/lib/common/buffer';
import { URI } from '@theia/core/lib/common/uri';
import { inject, injectable } from '@theia/core/shared/inversify';
import { CommonCommands, ConfirmDialog, Navigatable, Saveable, SaveableSource, SaveOptions, Widget, open } from '@theia/core/lib/browser';
import { FilesystemSaveableService } from '@theia/filesystem/lib/browser/filesystem-saveable-service';
import { NotebookEditorWidget } from '@theia/notebook/lib/browser/notebook-editor-widget';
import type { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import {
    NukeNotebookBackendService,
    type NotebookFileVersion,
    type NukeNotebookBackendServiceInterface
} from '../../common/nuke-notebook-protocol';
import { normalizeNotebookFilePath } from '../ux/notebook-new-notebook';
import { notebookFileFingerprint } from './safe-notebook-model';

function normalizeDestination(selected: URI): URI {
    const originalPath = selected.path?.toString?.() ?? '';
    const normalizedPath = normalizeNotebookFilePath(originalPath);
    return normalizedPath === originalPath ? selected : selected.withPath(normalizedPath);
}

function readSourceRevision(model: NotebookModel | undefined): number | undefined {
    if (!model) {
        return undefined;
    }
    const value = (model as unknown as { contentRevision?: unknown }).contentRevision;
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

interface NotebookSourceSnapshot {
    readonly widget: NotebookEditorWidget;
    readonly model: NotebookModel;
    readonly uri: URI;
    readonly revision: number | undefined;
}

interface DestinationVersion {
    readonly fingerprint: NotebookFileVersion;
}

@injectable()
export class NotebookSaveableService extends FilesystemSaveableService {
    @inject(NukeNotebookBackendService)
    protected readonly notebookBackend: NukeNotebookBackendServiceInterface;

    override async saveAs(sourceWidget: Widget & SaveableSource & Navigatable, options?: SaveOptions): Promise<URI | undefined> {
        if (!(sourceWidget instanceof NotebookEditorWidget)) {
            return super.saveAs(sourceWidget, options);
        }
        return this.saveNotebookAs(sourceWidget as NotebookEditorWidget, options);
    }

    protected async saveNotebookAs(sourceWidget: NotebookEditorWidget, options?: SaveOptions): Promise<URI | undefined> {
        if (!this.canSaveAs(sourceWidget)) {
            return undefined;
        }
        const saveable = sourceWidget.saveable;
        const sourceUri = sourceWidget.getResourceUri()!;
        for (;;) {
            let selected: URI | undefined;
            try {
                selected = await this.fileDialogService.showSaveDialog({
                    title: CommonCommands.SAVE_AS.label!,
                    filters: { 'Jupyter Notebook': ['ipynb'] },
                    inputValue: sourceUri.path.base,
                    disableAllFilesFilter: true
                });
            } catch (error) {
                this.reportSaveError('The notebook destination could not be selected.', error);
                return undefined;
            }
            if (!selected) {
                return undefined;
            }
            let target: URI;
            try {
                target = normalizeDestination(selected);
            } catch (error) {
                this.reportSaveError('The notebook destination could not be prepared.', error);
                return undefined;
            }
            if (target.isEqual(sourceUri)) {
                return this.save(sourceWidget, options);
            }

            let exists = false;
            try {
                exists = await this.fileService.exists(target);
            } catch (error) {
                this.reportSaveError('The notebook destination could not be checked.', error);
                return undefined;
            }
            let overwriteVersion: DestinationVersion | undefined;
            if (exists) {
                overwriteVersion = await this.readDestinationVersion(target);
                if (!overwriteVersion) {
                    this.reportSaveError(
                        `The version of ${target.path.base} could not be verified, so the file was not overwritten.`,
                        new Error('Destination version metadata is unavailable.')
                    );
                    return undefined;
                }
                // The native Electron picker's consent is not tied to the version
                // token observed here, so every existing destination (including
                // canonical `.ipynb` names) needs an explicit in-app confirmation.
                const overwrite = this.isElectronHost()
                    ? await this.confirmNormalizedOverwrite(target)
                    : await this.confirmOverwrite(target);
                if (!overwrite) {
                    continue;
                }
                const confirmedVersion = await this.readDestinationVersion(target);
                if (!confirmedVersion || confirmedVersion.fingerprint.token !== overwriteVersion.fingerprint.token) {
                    this.warnDestinationChanged(target);
                    continue;
                }
                overwriteVersion = confirmedVersion;
            }

            const model = sourceWidget.model;
            if (!model) {
                this.reportSaveError('The notebook is not ready to save.', new Error('The notebook editor has no model.'));
                return undefined;
            }
            const source: NotebookSourceSnapshot = {
                widget: sourceWidget,
                model,
                uri: sourceUri,
                revision: readSourceRevision(model)
            };
            const snapshotRevision = source.revision;
            if (snapshotRevision === undefined) {
                this.reportSaveError(
                    'The notebook changes could not be tracked, so Save As was cancelled.',
                    new Error('The source notebook has no content revision.')
                );
                return undefined;
            }

            // Capture and serialize the snapshot synchronously at the same
            // revision: SafeNotebookModel.serialize clones getData before its
            // first await, so later edits cannot leak into this snapshot.
            let serialized: Promise<BinaryBuffer>;
            try {
                if (saveable.serialize) {
                    serialized = Promise.resolve(saveable.serialize());
                } else if (saveable.createSnapshot) {
                    const snapshot = saveable.createSnapshot();
                    serialized = Promise.resolve(BinaryBuffer.fromString(Saveable.Snapshot.read(snapshot) ?? ''));
                } else {
                    throw new Error('The notebook cannot be serialized.');
                }
            } catch (error) {
                this.reportSaveError('The notebook could not be serialized.', error);
                return undefined;
            }
            let buffer: BinaryBuffer;
            try {
                buffer = await serialized;
            } catch (error) {
                this.reportSaveError('The notebook could not be serialized.', error);
                return undefined;
            }
            if (sourceWidget.isDisposed) {
                this.notifySourceClosedDuringPreparation();
                return undefined;
            }
            if (!this.isSourceStateCurrent(source, snapshotRevision)) {
                this.notifySourceChangedDuringPreparation();
                return undefined;
            }

            if (overwriteVersion) {
                const currentVersion = await this.readDestinationVersion(target);
                if (!currentVersion || currentVersion.fingerprint.token !== overwriteVersion.fingerprint.token) {
                    this.warnDestinationChanged(target);
                    continue;
                }
                if (!this.isSourceStateCurrent(source, snapshotRevision)) {
                    this.notifySourceChangedDuringPreparation();
                    return undefined;
                }
            }

            try {
                if (overwriteVersion) {
                    if (!this.notebookBackend || typeof this.notebookBackend.replaceFileConditional !== 'function') {
                        throw new Error('Conditional notebook overwrite is unavailable.');
                    }
                    const result = await this.notebookBackend.replaceFileConditional({
                        uri: target.toString(),
                        content: buffer.toString(),
                        expected: overwriteVersion.fingerprint
                    });
                    if (!result?.ok) {
                        if (typeof result?.recoveryPath === 'string' && result.recoveryPath.length > 0) {
                            this.warnRecovery(result.recoveryPath);
                        }
                        if (result?.code === 'modified') {
                            this.warnDestinationChanged(target);
                            continue;
                        }
                        throw new Error(result?.message || 'Conditional notebook overwrite failed.');
                    }
                    if (typeof result.recoveryPath === 'string' && result.recoveryPath.length > 0) {
                        this.warnRecovery(result.recoveryPath);
                    }
                } else {
                    if (!this.notebookBackend || typeof this.notebookBackend.createFileExclusive !== 'function') {
                        throw new Error('Exclusive notebook creation is unavailable.');
                    }
                    const result = await this.notebookBackend.createFileExclusive({
                        uri: target.toString(),
                        content: buffer.toString()
                    });
                    if (!result?.ok) {
                        if (result?.code === 'exists') {
                            this.warnExistingDestination(target);
                            continue;
                        }
                        throw new Error(result?.message || 'Exclusive notebook creation failed.');
                    }
                }
            } catch (error) {
                this.reportSaveError(`The notebook could not be saved to ${target.path.base}.`, error);
                return undefined;
            }

            if (sourceWidget.isDisposed) {
                this.notifySnapshotWritten(target, 'the source notebook was closed');
                return target;
            }
            if (!this.isSourceStateCurrent(source, snapshotRevision)) {
                this.notifySnapshotWritten(target, 'newer edits were kept in the notebook');
                return target;
            }

            // Open the saved file in a new tab first. Only after that succeeds
            // and the source is still unchanged do we clear and close the old
            // tab, so a reopen failure never discards the source notebook.
            try {
                await open(this.openerService, target);
            } catch (error) {
                this.reportSaveError(
                    `The notebook was saved to ${target.path.base}, but the editor could not be opened. The current notebook remains unchanged.`,
                    error
                );
                return target;
            }
            if (sourceWidget.isDisposed) {
                return target;
            }
            if (!this.isSourceStateCurrent(source, snapshotRevision)) {
                this.notifySnapshotWritten(target, 'newer edits were kept in the notebook');
                return target;
            }
            try {
                await saveable.revert?.({ soft: true });
                if (this.isSourceIdentityCurrent(source) && saveable.dirty) {
                    this.notifySnapshotWritten(target, 'newer edits were kept in the notebook');
                    return target;
                }
                if (!this.isSourceIdentityCurrent(source)) {
                    return target;
                }
                await Promise.resolve((sourceWidget as unknown as { close?: () => unknown }).close?.());
            } catch (error) {
                this.reportSaveError(`Saved ${target.path.base}, but the original notebook tab could not be closed.`, error);
            }
            return target;
        }
    }

    protected isSourceIdentityCurrent(source: NotebookSourceSnapshot): boolean {
        if (source.widget.isDisposed || source.widget.model !== source.model) {
            return false;
        }
        let currentUri: URI | undefined;
        try {
            currentUri = source.widget.getResourceUri();
        } catch {
            currentUri = undefined;
        }
        return !!currentUri && currentUri.isEqual(source.uri);
    }

    protected isSourceStateCurrent(source: NotebookSourceSnapshot, snapshotRevision?: number): boolean {
        if (!this.isSourceIdentityCurrent(source)) {
            return false;
        }
        const expectedRevision = snapshotRevision ?? source.revision;
        if (expectedRevision === undefined) {
            return false;
        }
        return readSourceRevision(source.model) === expectedRevision;
    }

    protected async readDestinationVersion(target: URI): Promise<DestinationVersion | undefined> {
        try {
            const stat = await this.fileService.resolve(target, { resolveMetadata: true });
            const fingerprint = notebookFileFingerprint(stat);
            if (
                !fingerprint ||
                typeof fingerprint.mtime !== 'number' ||
                !Number.isFinite(fingerprint.mtime) ||
                typeof fingerprint.etag !== 'string' ||
                fingerprint.etag.length === 0 ||
                typeof fingerprint.size !== 'number' ||
                !Number.isFinite(fingerprint.size)
            ) {
                return undefined;
            }
            if (!this.notebookBackend || typeof this.notebookBackend.readFileVersion !== 'function') {
                return undefined;
            }
            const result = await this.notebookBackend.readFileVersion({ uri: target.toString() });
            if (!result?.ok || !result.version || typeof result.version.token !== 'string' || result.version.token.length === 0) {
                return undefined;
            }
            return { fingerprint: { token: result.version.token } };
        } catch {
            return undefined;
        }
    }

    protected warnExistingDestination(target: URI): void {
        this.notify(`A file already exists at ${target.path.base}. Choose another notebook name or Cancel.`, 'warn');
    }

    protected warnDestinationChanged(target: URI): void {
        this.notify(`The file ${target.path.base} changed before Save As could write it. Choose another notebook name or Cancel.`, 'warn');
    }

    protected warnRecovery(recoveryPath: string): void {
        const prefix = 'A recoverable copy of the original notebook was kept at ';
        const fullPath = `${prefix}${recoveryPath}`;
        if (fullPath.length <= 240) {
            this.notify(fullPath, 'warn');
            return;
        }
        const basename = recoveryPath.split(/[\\/]/).filter(Boolean).pop() || recoveryPath;
        const abbreviated = `${prefix}.../${basename}`;
        if (abbreviated.length <= 240) {
            this.notify(abbreviated, 'warn');
            return;
        }
        this.notify(`${prefix}${basename.slice(basename.length - Math.max(3, 240 - prefix.length))}`, 'warn');
    }

    protected notifySourceChangedDuringPreparation(): void {
        this.notify('The notebook changed during Save As, so nothing was written. The latest edits remain in the notebook.', 'warn');
    }

    protected notifySourceClosedDuringPreparation(): void {
        this.notify('The source notebook was closed during Save As, so nothing was written.', 'warn');
    }

    protected async confirmNormalizedOverwrite(target: URI): Promise<boolean> {
        const confirmed = await new ConfirmDialog({
            title: 'Overwrite',
            msg: `${target.path.base} already exists. Are you sure you want to overwrite it?`
        }).open();
        return !!confirmed;
    }

    protected isElectronHost(): boolean {
        // The inherited FilesystemSaveableService keeps this helper private,
        // but Electron shells still expose it at runtime.
        const host = this as unknown as { isElectron?: () => boolean };
        return typeof host.isElectron === 'function' ? host.isElectron() : false;
    }

    protected notifySnapshotWritten(target: URI, detail: string): void {
        this.notify(`Saved a snapshot to ${target.path.toString()}, but ${detail}.`, 'warn');
    }

    protected notify(message: string, level: 'warn' | 'info'): void {
        // Notifications without actions can stay open until dismissed; never
        // block the save loop or the replacement check on that lifetime.
        try {
            void Promise.resolve(level === 'warn' ? this.messageService.warn(message) : this.messageService.info(message)).catch(
                () => undefined
            );
        } catch {
            // Notifications must never break the save lifecycle.
        }
    }

    protected reportSaveError(fallback: string, error: unknown): void {
        const detail = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
        const bounded = detail.length > 240 ? `${detail.slice(0, 237)}...` : detail;
        const message = bounded ? `${fallback} ${bounded}` : fallback;
        this.logger.warn(message, error);
        void Promise.resolve(this.messageService.error(message)).catch(() => undefined);
    }
}
