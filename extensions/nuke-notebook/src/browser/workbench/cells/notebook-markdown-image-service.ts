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
 * Trusted Markdown image resolution and insertion service.
 *
 * Reads owned cell attachments and bounded base64 data URIs without touching
 * the filesystem. Relative image paths are resolved only inside the saved
 * notebook's own workspace root, only in trusted workspaces, with a bounded
 * no-symlink stat walk and fingerprint recheck around every read. Cache entries
 * are scoped to scope, root, fingerprint, source, attachment version and trust
 * state, and are invalidated on file changes, trust revocation, workspace
 * changes, save/rename/disposal and explicit Retry.
 *
 * @module nuke-notebook/browser/workbench/cells
 */

import { inject, injectable, optional } from '@theia/core/shared/inversify';
import { Emitter, type Disposable } from '@theia/core/lib/common';
import { URI } from '@theia/core/lib/common/uri';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { FileDialogService } from '@theia/filesystem/lib/browser/file-dialog';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import { WorkspaceTrustService } from '@theia/workspace/lib/browser/workspace-trust-service';
import { MessageService } from '@theia/core/lib/common/message-service';
import type { NotebookCellModel } from '@theia/notebook/lib/browser/view-model/notebook-cell-model';
import type { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import type { NotebookImageDescriptor } from '../../results/notebook-image-viewer';
import {
    NOTEBOOK_MARKDOWN_IMAGE_LIMITS,
    applyMarkdownImageInsertion,
    basenameFromPath,
    classifyMarkdownImageDestination,
    createMarkdownImageFailure,
    evaluateWorkspaceImageLink,
    findNotebookWorkspaceRoot,
    formatByteSize,
    hashText,
    isPlainObject,
    normalizePathForCompare,
    readCellDataSnapshot,
    resolveAttachmentImage,
    resolveDataUriImage,
    resolveMarkdownRelativeDestination,
    serializeMetadataSignature,
    suggestAltTextFromFilename,
    validateRasterBytes,
    type MarkdownImageEditCapture,
    type MarkdownImageFailure,
    type MarkdownImageInsertionOutcome,
    type MarkdownImageInsertionPlan,
    type MarkdownImageResolution,
    type ResolvedRelativeImagePath
} from './notebook-markdown-images';

export interface MarkdownImageResolveContext {
    readonly model?: NotebookModel;
    readonly cell?: NotebookCellModel;
    /** Rendered Markdown source used for cache scoping; defaults to the cell source. */
    readonly source?: string;
    /** Per-cell render scope; disposal invalidates all cached entries for that cell. */
    readonly scopeId?: string;
    /** Retry path; bypasses a cached descriptor and re-reads the file. */
    readonly bypassCache?: boolean;
}

export type MarkdownImageSourceKind = 'picker' | 'paste' | 'drop';

export interface PreparedMarkdownImage {
    readonly ok: true;
    readonly filename: string;
    readonly mime: 'image/png' | 'image/jpeg';
    readonly base64: string;
    readonly byteLength: number;
    readonly width: number;
    readonly height: number;
    readonly pixels: number;
    readonly suggestedAlt: string;
    readonly canLink: boolean;
    readonly linkDestination?: string;
    readonly linkExplanation?: string;
    readonly sourceKind: MarkdownImageSourceKind;
}

export type PreparedMarkdownImageResult = PreparedMarkdownImage | MarkdownImageFailure;

interface StatLike {
    readonly isFile?: boolean;
    readonly isDirectory?: boolean;
    readonly isSymbolicLink?: boolean;
    readonly size?: number;
    readonly mtime?: number;
    readonly etag?: string;
    readonly resource?: { readonly path?: { toString(): string }; toString?: () => string };
}

interface FileContentLike {
    readonly value?: { readonly buffer?: Uint8Array; readonly byteLength?: number } | Uint8Array;
    readonly size?: number;
    readonly mtime?: number;
    readonly etag?: string;
}

interface FileServiceLike {
    resolve(resource: URI, options?: { readonly resolveMetadata?: boolean }): Promise<StatLike>;
    readFile(resource: URI, options?: { readonly limits?: { readonly size?: number; readonly memory?: number } }): Promise<FileContentLike>;
    readonly onDidFilesChange?: ((listener: (event: unknown) => void) => Disposable | undefined) | undefined;
}

interface WorkspaceRootLike {
    readonly resource?: unknown;
}

interface WorkspaceServiceLike {
    tryGetRoots?(): ReadonlyArray<WorkspaceRootLike>;
    readonly roots?: Promise<ReadonlyArray<WorkspaceRootLike>>;
    readonly onWorkspaceChanged?: ((listener: () => void) => Disposable | undefined) | undefined;
}

interface TrustServiceLike {
    readonly currentWorkspaceTrust?: boolean;
    getWorkspaceTrust?(): Promise<boolean>;
    readonly onDidChangeWorkspaceTrust?: ((listener: (trusted: boolean) => void) => Disposable | undefined) | undefined;
}

interface FileDialogServiceLike {
    showOpenDialog(props: Record<string, unknown>): Promise<URI | URI[] | undefined>;
}

interface MessageServiceLike {
    error?(message: string): unknown;
    warn?(message: string): unknown;
    info?(message: string): unknown;
}

interface ImageFileFingerprint {
    readonly size: number;
    readonly mtime: number;
    readonly etag: string;
}

interface CachedImageEntry {
    readonly scopeId: string;
    readonly rootUri?: string;
    readonly targetUri?: string;
    readonly kind: 'attachment' | 'data' | 'file';
    readonly key?: string;
    readonly descriptor: NotebookImageDescriptor;
}

interface ValidatedWorkspaceFile {
    readonly ok: true;
    readonly uri: URI;
    readonly path: string;
    readonly fingerprint: ImageFileFingerprint;
    readonly size: number;
}

type ValidatedWorkspaceFileResult = ValidatedWorkspaceFile | { readonly ok: false; readonly failure: MarkdownImageFailure };

interface ExplicitImageRead {
    readonly ok: true;
    readonly uri: URI;
    readonly filename: string;
    readonly mime: 'image/png' | 'image/jpeg';
    readonly base64: string;
    readonly byteLength: number;
    readonly width: number;
    readonly height: number;
    readonly pixels: number;
    readonly descriptor: NotebookImageDescriptor;
}

type ExplicitImageReadResult = ExplicitImageRead | MarkdownImageFailure;

const MAX_CACHE_ENTRIES = 48;
const MAX_CACHE_BYTES = 64 * 1024 * 1024;
const MAX_REFERENCE_IMAGE_BYTES = NOTEBOOK_MARKDOWN_IMAGE_LIMITS.maxImageBytes;

function fingerprintKey(fingerprint: ImageFileFingerprint): string {
    return `${fingerprint.size}:${fingerprint.mtime}:${fingerprint.etag}`;
}

function fingerprintsEqual(left: ImageFileFingerprint | undefined, right: ImageFileFingerprint | undefined): boolean {
    return !!left && !!right && left.size === right.size && left.mtime === right.mtime && left.etag === right.etag;
}

function fingerprintFromStat(stat: StatLike | undefined): ImageFileFingerprint | undefined {
    if (!stat || typeof stat !== 'object') {
        return undefined;
    }
    const size = stat.size;
    if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) {
        return undefined;
    }
    const mtime = typeof stat.mtime === 'number' && Number.isFinite(stat.mtime) ? stat.mtime : 0;
    const etag = typeof stat.etag === 'string' ? stat.etag : '';
    return { size, mtime, etag };
}

function fileErrorCode(error: unknown): number | undefined {
    if (!error || typeof error !== 'object') {
        return undefined;
    }
    const candidate = error as { fileOperationResult?: unknown; code?: unknown };
    if (typeof candidate.fileOperationResult === 'number') {
        return candidate.fileOperationResult;
    }
    if (typeof candidate.code === 'number') {
        return candidate.code;
    }
    return undefined;
}

function readFailureFromError(error: unknown, fallbackMessage: string): MarkdownImageFailure {
    const code = fileErrorCode(error);
    // FileOperationResult.FILE_TOO_LARGE = 7, FILE_EXCEEDS_MEMORY_LIMIT = 9
    if (code === 7 || code === 9) {
        return createMarkdownImageFailure('oversized', 'Image is larger than the 8 MiB limit.', { retryable: true });
    }
    // FileOperationResult.FILE_PERMISSION_DENIED = 6
    if (code === 6) {
        return createMarkdownImageFailure('readFailed', 'The image file could not be read. Check its permissions.', {
            retryable: true
        });
    }
    return createMarkdownImageFailure('readFailed', fallbackMessage, { retryable: true });
}

function readFailureFromResolveError(error: unknown): MarkdownImageFailure {
    const code = fileErrorCode(error);
    // FileOperationResult.FILE_PERMISSION_DENIED = 6
    if (code === 6) {
        return createMarkdownImageFailure('readFailed', 'The image file could not be read. Check its permissions.', {
            retryable: true
        });
    }
    return createMarkdownImageFailure('missingFile', 'The image file is missing.', { retryable: true });
}

function contentBytes(content: FileContentLike | undefined): Uint8Array | undefined {
    const value = content?.value;
    if (!value) {
        return undefined;
    }
    if (value instanceof Uint8Array) {
        return value;
    }
    if (typeof value === 'object' && value.buffer instanceof Uint8Array) {
        return value.buffer;
    }
    return undefined;
}

function normalizeDisplayFilename(value: string): string {
    const base = basenameFromPath(value)
        .replace(/[\u0000-\u001f\u007f]/g, '-')
        .trim();
    return base.length > 0 ? base : 'image';
}

function sanitizeFileUri(path: string): string {
    return normalizePathForCompare(path);
}

@injectable()
export class NotebookMarkdownImageService implements Disposable {
    @inject(FileService)
    protected readonly fileService: FileService;

    @inject(WorkspaceService)
    protected readonly workspaceService: WorkspaceService;

    @inject(WorkspaceTrustService)
    @optional()
    protected readonly trustService?: WorkspaceTrustService;

    @inject(FileDialogService)
    @optional()
    protected readonly fileDialogService?: FileDialogService;

    @inject(MessageService)
    @optional()
    protected readonly messageService?: MessageService;

    protected readonly cache = new Map<string, CachedImageEntry>();
    protected cacheBytes = 0;
    protected readonly subscriptions: Disposable[] = [];
    protected subscribed = false;
    protected disposed = false;
    protected readonly invalidateEmitter = new Emitter<void>();
    readonly onDidInvalidate = this.invalidateEmitter.event;

    dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        this.invalidateEmitter.dispose();
        for (const subscription of this.subscriptions.splice(0)) {
            try {
                subscription.dispose();
            } catch {
                // Ignore disposal errors from third-party event emitters.
            }
        }
        this.cache.clear();
        this.cacheBytes = 0;
    }

    protected ensureSubscriptions(): void {
        if (this.subscribed || this.disposed) {
            return;
        }
        this.subscribed = true;
        const fileService = this.fileService as unknown as FileServiceLike;
        try {
            const event = fileService?.onDidFilesChange;
            if (typeof event === 'function') {
                const disposable = event.call(fileService, (changes) => this.handleFileChanges(changes));
                if (disposable && typeof disposable.dispose === 'function') {
                    this.subscriptions.push(disposable);
                }
            }
        } catch {
            // A provider without file change events still validates fingerprints on every resolve.
        }
        const trustService = this.trustService as unknown as TrustServiceLike | undefined;
        try {
            const event = trustService?.onDidChangeWorkspaceTrust;
            if (typeof event === 'function') {
                const disposable = event.call(trustService, () => this.invalidateAll(true));
                if (disposable && typeof disposable.dispose === 'function') {
                    this.subscriptions.push(disposable);
                }
            }
        } catch {
            // ignore optional trust events
        }
        const workspaceService = this.workspaceService as unknown as WorkspaceServiceLike;
        try {
            const event = workspaceService?.onWorkspaceChanged;
            if (typeof event === 'function') {
                const disposable = event.call(workspaceService, () => this.invalidateAll(true));
                if (disposable && typeof disposable.dispose === 'function') {
                    this.subscriptions.push(disposable);
                }
            }
        } catch {
            // ignore optional workspace events
        }
    }

    protected handleFileChanges(event: unknown): void {
        if (this.cache.size === 0) {
            return;
        }
        const changes = event as {
            contains?: (resource: URI) => boolean;
            changes?: ReadonlyArray<{ readonly resource?: unknown }>;
        };
        let removed = false;
        for (const [key, entry] of [...this.cache]) {
            if (!entry.targetUri) {
                continue;
            }
            let changed = false;
            try {
                const target = new URI(entry.targetUri);
                if (typeof changes?.contains === 'function') {
                    changed = changes.contains(target);
                } else if (Array.isArray(changes?.changes)) {
                    changed = changes.changes.some((change) => {
                        if (!change?.resource) {
                            return false;
                        }
                        try {
                            const resource = change.resource instanceof URI ? change.resource : new URI(change.resource as string);
                            return resource.toString() === target.toString();
                        } catch {
                            return false;
                        }
                    });
                }
            } catch {
                changed = false;
            }
            if (changed) {
                this.removeCacheEntry(key);
                removed = true;
            }
        }
        if (removed) {
            this.notifyInvalidated();
        }
    }

    protected notifyInvalidated(): void {
        if (!this.disposed) {
            this.invalidateEmitter.fire();
        }
    }

    protected removeCacheEntry(key: string): void {
        const entry = this.cache.get(key);
        if (!entry) {
            return;
        }
        this.cache.delete(key);
        this.cacheBytes = Math.max(0, this.cacheBytes - entry.descriptor.data.length);
    }

    protected lookupCache(key: string): CachedImageEntry | undefined {
        const entry = this.cache.get(key);
        if (!entry) {
            return undefined;
        }
        // Refresh insertion order for bounded LRU eviction.
        this.cache.delete(key);
        this.cache.set(key, entry);
        return entry;
    }

    protected storeCache(key: string, entry: CachedImageEntry): void {
        if (this.disposed) {
            return;
        }
        this.removeCacheEntry(key);
        this.cache.set(key, entry);
        this.cacheBytes += entry.descriptor.data.length;
        while (this.cache.size > MAX_CACHE_ENTRIES || this.cacheBytes > MAX_CACHE_BYTES) {
            const oldest = this.cache.keys().next().value as string | undefined;
            if (oldest === undefined) {
                break;
            }
            this.removeCacheEntry(oldest);
        }
    }

    /** Remove cached images for one per-cell render scope. */
    invalidateScope(scopeId: string, notify = false): void {
        if (!scopeId) {
            return;
        }
        let removed = false;
        for (const [key, entry] of [...this.cache]) {
            if (entry.scopeId === scopeId) {
                this.removeCacheEntry(key);
                removed = true;
            }
        }
        if (removed && notify) {
            this.notifyInvalidated();
        }
    }

    /** Remove every cached image; used on trust revocation, workspace changes and Save As. */
    invalidateAll(notify = true): void {
        const hadEntries = this.cache.size > 0;
        this.cache.clear();
        this.cacheBytes = 0;
        if (hadEntries && notify) {
            this.notifyInvalidated();
        }
    }

    /** Current trust is conservative: unresolved or missing means untrusted. */
    async isWorkspaceTrusted(): Promise<boolean> {
        const TrustService = this.trustService as unknown as TrustServiceLike | undefined;
        if (!TrustService) {
            return false;
        }
        if (typeof TrustService.currentWorkspaceTrust === 'boolean') {
            return TrustService.currentWorkspaceTrust === true;
        }
        if (typeof TrustService.getWorkspaceTrust === 'function') {
            try {
                return (await TrustService.getWorkspaceTrust()) === true;
            } catch {
                return false;
            }
        }
        return false;
    }

    protected async getWorkspaceRootUris(): Promise<URI[]> {
        const workspaceService = this.workspaceService as unknown as WorkspaceServiceLike | undefined;
        let rootStats: ReadonlyArray<WorkspaceRootLike> = [];
        try {
            rootStats = workspaceService?.tryGetRoots?.() ?? [];
        } catch {
            rootStats = [];
        }
        if (rootStats.length === 0) {
            try {
                rootStats = (await workspaceService?.roots) ?? [];
            } catch {
                rootStats = [];
            }
        }
        const roots: URI[] = [];
        const seen = new Set<string>();
        for (const root of rootStats) {
            const resource = root?.resource;
            let uri: URI | undefined;
            try {
                if (resource instanceof URI) {
                    uri = resource;
                } else if (typeof resource === 'string') {
                    uri = new URI(resource);
                } else if (resource && typeof (resource as { toString?: () => string }).toString === 'function') {
                    uri = new URI((resource as { toString: () => string }).toString());
                }
            } catch {
                uri = undefined;
            }
            if (!uri || !uri.scheme || !uri.path.toString()) {
                continue;
            }
            const key = uri.toString();
            if (!seen.has(key)) {
                seen.add(key);
                roots.push(uri);
            }
        }
        return roots;
    }

    protected attachmentVersionFor(metadata: unknown): string {
        if (!isPlainObject(metadata)) {
            return 'none';
        }
        if (!Object.prototype.hasOwnProperty.call(metadata, 'attachments')) {
            return 'none';
        }
        const attachments = metadata.attachments;
        if (attachments === undefined || attachments === null) {
            return 'none';
        }
        if (!isPlainObject(attachments)) {
            return 'invalid';
        }
        const signature = serializeMetadataSignature(attachments);
        if (signature === undefined) {
            return `invalid:${hashText(String(attachments))}`;
        }
        return `${Object.keys(attachments).length}:${signature.length}:${hashText(signature)}`;
    }

    /** Resolve one Markdown image destination using only validated embedded data or safe local reads. */
    async resolveDestination(destination: string, context: MarkdownImageResolveContext = {}): Promise<MarkdownImageResolution> {
        if (this.disposed) {
            return createMarkdownImageFailure('readFailed', 'Markdown image rendering is unavailable.');
        }
        this.ensureSubscriptions();
        const classified = classifyMarkdownImageDestination(destination);
        if (classified.kind === 'invalid') {
            return classified.failure;
        }
        const trusted = await this.isWorkspaceTrusted();
        const cell = context.cell;
        const metadata = cell ? (cell as unknown as { metadata?: unknown }).metadata : undefined;
        const source = context.source ?? (cell ? (readCellDataSnapshot(cell)?.source ?? '') : '');
        const sourceHash = hashText(source);
        const attachmentVersion = this.attachmentVersionFor(metadata);
        const scopeId = context.scopeId ?? '';
        const bypassCache = context.bypassCache === true;
        if (classified.kind === 'attachment') {
            const cacheKey = `attachment|${classified.name}|${attachmentVersion}|${sourceHash}|${trusted ? '1' : '0'}|${scopeId}`;
            if (!bypassCache) {
                const cached = this.lookupCache(cacheKey);
                if (cached) {
                    return { ok: true, descriptor: cached.descriptor, kind: 'attachment', key: classified.name, cacheHit: true };
                }
            }
            const resolved = resolveAttachmentImage(metadata, classified.name);
            if (resolved.ok) {
                this.storeCache(cacheKey, {
                    scopeId,
                    kind: 'attachment',
                    key: classified.name,
                    descriptor: resolved.descriptor
                });
            }
            return resolved;
        }
        if (classified.kind === 'data') {
            const cacheKey = `data|${hashText(destination)}|${sourceHash}|${attachmentVersion}|${trusted ? '1' : '0'}|${scopeId}`;
            if (!bypassCache) {
                const cached = this.lookupCache(cacheKey);
                if (cached) {
                    return { ok: true, descriptor: cached.descriptor, kind: 'data', cacheHit: true };
                }
            }
            const resolved = resolveDataUriImage(destination);
            if (resolved.ok) {
                this.storeCache(cacheKey, { scopeId, kind: 'data', descriptor: resolved.descriptor });
            }
            return resolved;
        }
        if (classified.kind === 'external') {
            return createMarkdownImageFailure('external', 'Remote and non-file images are not loaded.');
        }
        if (!trusted) {
            return createMarkdownImageFailure('untrusted', 'Local images are disabled in an untrusted workspace.', {
                instruction: 'Trust the workspace to load local images.'
            });
        }
        const model = context.model;
        let notebookUri: URI | undefined;
        try {
            notebookUri = model?.uri;
        } catch {
            notebookUri = undefined;
        }
        if (!notebookUri) {
            return createMarkdownImageFailure('notSaved', 'Local images require an open saved notebook.', {
                instruction: 'Save this notebook in a workspace folder to load relative images.'
            });
        }
        if (notebookUri.scheme === 'untitled') {
            return createMarkdownImageFailure('notSaved', 'Local images require a saved notebook.', {
                instruction: 'Save this notebook in a workspace folder to load relative images.'
            });
        }
        const roots = await this.getWorkspaceRootUris();
        const root = findNotebookWorkspaceRoot(notebookUri, roots);
        if (!root) {
            return createMarkdownImageFailure('outsideWorkspace', 'The notebook is not inside an open workspace folder.', {
                instruction: 'Open the notebook in its workspace folder to load relative images.'
            });
        }
        const resolved = resolveMarkdownRelativeDestination(notebookUri, classified.path, root);
        if (!resolved.ok) {
            return resolved.failure;
        }
        return this.readWorkspaceImageFile(resolved, {
            sourceHash,
            attachmentVersion,
            trusted,
            scopeId,
            bypassCache
        });
    }

    protected normalizeRootPathForWalk(rootUri: URI): string {
        const path = rootUri.path.toString();
        let normalized = path.replace(/\\/g, '/');
        while (normalized.length > 1 && normalized.endsWith('/')) {
            normalized = normalized.slice(0, -1);
        }
        return normalized || '/';
    }

    protected async validateWorkspaceImageFile(rootUri: URI, segments: readonly string[]): Promise<ValidatedWorkspaceFileResult> {
        const rootPath = this.normalizeRootPathForWalk(rootUri);
        let currentPath = rootPath;
        let finalStat: StatLike | undefined;
        for (let index = 0; index < segments.length; index += 1) {
            currentPath = currentPath === '/' ? `/${segments[index]}` : `${currentPath}/${segments[index]}`;
            let segmentUri: URI;
            try {
                segmentUri = rootUri.withPath(currentPath);
            } catch {
                return {
                    ok: false,
                    failure: createMarkdownImageFailure('unsafePath', 'The image path could not be resolved safely.')
                };
            }
            let stat: StatLike;
            try {
                stat = await (this.fileService as unknown as FileServiceLike).resolve(segmentUri, { resolveMetadata: true });
            } catch (error) {
                return { ok: false, failure: readFailureFromResolveError(error) };
            }
            if (!stat || typeof stat !== 'object') {
                return {
                    ok: false,
                    failure: createMarkdownImageFailure('missingFile', 'The image file is missing.', { retryable: true })
                };
            }
            if (stat.isSymbolicLink === true) {
                return {
                    ok: false,
                    failure: createMarkdownImageFailure('symlink', 'Symbolic links are not accepted for local images.')
                };
            }
            if (index < segments.length - 1) {
                if (stat.isDirectory !== true || stat.isFile === true) {
                    return {
                        ok: false,
                        failure: createMarkdownImageFailure('notFile', 'The image path has a component that is not a folder.')
                    };
                }
                continue;
            }
            if (stat.isDirectory === true || stat.isFile !== true) {
                return {
                    ok: false,
                    failure: createMarkdownImageFailure('notFile', 'The image path must be a regular file.')
                };
            }
            const resolvedPath = stat.resource?.path?.toString?.();
            if (typeof resolvedPath === 'string' && sanitizeFileUri(resolvedPath) !== sanitizeFileUri(currentPath)) {
                return {
                    ok: false,
                    failure: createMarkdownImageFailure('symlink', 'The image resolves to a different path than requested.')
                };
            }
            finalStat = stat;
        }
        if (!finalStat) {
            return {
                ok: false,
                failure: createMarkdownImageFailure('missingFile', 'The image file is missing.', { retryable: true })
            };
        }
        const fingerprint = fingerprintFromStat(finalStat);
        if (!fingerprint) {
            return {
                ok: false,
                failure: createMarkdownImageFailure('unsupportedRead', 'The image file size could not be verified safely.', {
                    instruction: 'Choose the file explicitly with Image to embed a copy.'
                })
            };
        }
        let uri: URI;
        try {
            uri = rootUri.withPath(currentPath);
        } catch {
            return {
                ok: false,
                failure: createMarkdownImageFailure('unsafePath', 'The image path could not be resolved safely.')
            };
        }
        return { ok: true, uri, path: currentPath, fingerprint, size: fingerprint.size };
    }

    protected async readWorkspaceImageFile(
        resolved: ResolvedRelativeImagePath,
        options: {
            readonly sourceHash: string;
            readonly attachmentVersion: string;
            readonly trusted: boolean;
            readonly scopeId: string;
            readonly bypassCache: boolean;
        }
    ): Promise<MarkdownImageResolution> {
        const pre = await this.validateWorkspaceImageFile(resolved.rootUri, resolved.segments);
        if (!pre.ok) {
            return pre.failure;
        }
        if (pre.size > MAX_REFERENCE_IMAGE_BYTES) {
            return createMarkdownImageFailure('oversized', 'Image is larger than the 8 MiB limit.', { retryable: true });
        }
        const rootKey = resolved.rootUri.toString();
        const targetKey = resolved.canonicalUri;
        const fingerprint = pre.fingerprint;
        const cacheKey = [
            'file',
            rootKey,
            targetKey,
            fingerprintKey(fingerprint),
            options.sourceHash,
            options.attachmentVersion,
            options.trusted ? '1' : '0',
            options.scopeId
        ].join('|');
        if (!options.bypassCache) {
            const cached = this.lookupCache(cacheKey);
            if (cached) {
                return { ok: true, descriptor: cached.descriptor, kind: 'file', cacheHit: true };
            }
        }
        let content: FileContentLike;
        try {
            content = await (this.fileService as unknown as FileServiceLike).readFile(pre.uri, {
                limits: { size: MAX_REFERENCE_IMAGE_BYTES, memory: MAX_REFERENCE_IMAGE_BYTES }
            });
        } catch (error) {
            return readFailureFromError(error, 'The image file could not be read.');
        }
        const bytes = contentBytes(content);
        if (!bytes) {
            return createMarkdownImageFailure('readFailed', 'The image file contents could not be read.', { retryable: true });
        }
        if (bytes.byteLength > MAX_REFERENCE_IMAGE_BYTES) {
            return createMarkdownImageFailure('oversized', 'Image is larger than the 8 MiB limit.', { retryable: true });
        }
        const post = await this.validateWorkspaceImageFile(resolved.rootUri, resolved.segments);
        if (!post.ok) {
            return createMarkdownImageFailure('stale', 'The image changed while it was being read.', { retryable: true });
        }
        if (!fingerprintsEqual(pre.fingerprint, post.fingerprint)) {
            return createMarkdownImageFailure('stale', 'The image changed while it was being read.', { retryable: true });
        }
        const validated = validateRasterBytes(bytes);
        if (!validated.ok) {
            return createMarkdownImageFailure(validated.reason, validated.message);
        }
        this.storeCache(cacheKey, {
            scopeId: options.scopeId,
            rootUri: rootKey,
            targetUri: targetKey,
            kind: 'file',
            descriptor: validated.descriptor
        });
        return { ok: true, descriptor: validated.descriptor, kind: 'file' };
    }

    protected async resolveExplicitUri(uri: URI): Promise<StatLike | undefined> {
        let normalized: URI;
        try {
            normalized = uri.normalizePath();
        } catch {
            normalized = uri;
        }
        try {
            return await (this.fileService as unknown as FileServiceLike).resolve(normalized, { resolveMetadata: true });
        } catch {
            return undefined;
        }
    }

    /** Read an explicitly chosen local image file with bounded regular-file checks and fingerprint recheck. */
    async readExplicitImageFile(uri: URI): Promise<ExplicitImageReadResult> {
        let normalized: URI;
        try {
            if (!(uri instanceof URI) || !uri.scheme) {
                return createMarkdownImageFailure('invalid', 'The selected image path is invalid.');
            }
            normalized = uri.normalizePath();
        } catch {
            return createMarkdownImageFailure('invalid', 'The selected image path is invalid.');
        }
        let preStat: StatLike | undefined;
        try {
            preStat = await (this.fileService as unknown as FileServiceLike).resolve(normalized, { resolveMetadata: true });
        } catch (error) {
            return readFailureFromResolveError(error);
        }
        if (!preStat || typeof preStat !== 'object') {
            return createMarkdownImageFailure('missingFile', 'The selected image file is missing.');
        }
        if (preStat.isSymbolicLink === true) {
            return createMarkdownImageFailure('symlink', 'Symbolic links are not accepted for local images.');
        }
        if (preStat.isDirectory === true || preStat.isFile !== true) {
            return createMarkdownImageFailure('notFile', 'The selected image must be a regular file.');
        }
        const preFingerprint = fingerprintFromStat(preStat);
        if (!preFingerprint) {
            return createMarkdownImageFailure('unsupportedRead', 'The selected image file size could not be verified.');
        }
        if (preFingerprint.size > MAX_REFERENCE_IMAGE_BYTES) {
            return createMarkdownImageFailure('oversized', 'Image is larger than the 8 MiB limit.');
        }
        let content: FileContentLike;
        try {
            content = await (this.fileService as unknown as FileServiceLike).readFile(normalized, {
                limits: { size: MAX_REFERENCE_IMAGE_BYTES, memory: MAX_REFERENCE_IMAGE_BYTES }
            });
        } catch (error) {
            return readFailureFromError(error, 'The selected image file could not be read.');
        }
        const bytes = contentBytes(content);
        if (!bytes) {
            return createMarkdownImageFailure('readFailed', 'The selected image file contents could not be read.');
        }
        if (bytes.byteLength > MAX_REFERENCE_IMAGE_BYTES) {
            return createMarkdownImageFailure('oversized', 'Image is larger than the 8 MiB limit.');
        }
        const postStat = await this.resolveExplicitUri(normalized);
        if (!postStat) {
            return createMarkdownImageFailure('stale', 'The selected image changed while it was being read.');
        }
        if (postStat.isSymbolicLink === true || postStat.isDirectory === true || postStat.isFile !== true) {
            return createMarkdownImageFailure('stale', 'The selected image changed while it was being read.');
        }
        if (!fingerprintsEqual(preFingerprint, fingerprintFromStat(postStat))) {
            return createMarkdownImageFailure('stale', 'The selected image changed while it was being read.');
        }
        const validated = validateRasterBytes(bytes);
        if (!validated.ok) {
            return createMarkdownImageFailure(validated.reason, validated.message);
        }
        const filename = normalizeDisplayFilename(normalized.path?.base || basenameFromPath(normalized.path.toString()));
        return {
            ok: true,
            uri: normalized,
            filename,
            mime: validated.mime,
            base64: validated.base64,
            byteLength: validated.byteLength,
            width: validated.width,
            height: validated.height,
            pixels: validated.pixels,
            descriptor: validated.descriptor
        };
    }

    /** Read a pasted or dropped File object with the same raster validation and bounds. */
    async prepareImageFromFile(file: File, sourceKind: 'paste' | 'drop' = 'paste'): Promise<PreparedMarkdownImageResult> {
        if (!file || typeof file !== 'object') {
            return createMarkdownImageFailure('invalid', 'No image file was provided.');
        }
        const declaredSize = (file as { size?: unknown }).size;
        if (typeof declaredSize === 'number' && Number.isFinite(declaredSize) && declaredSize > MAX_REFERENCE_IMAGE_BYTES) {
            return createMarkdownImageFailure('oversized', 'Image is larger than the 8 MiB limit.');
        }
        let buffer: ArrayBuffer;
        try {
            buffer = await file.arrayBuffer();
        } catch {
            return createMarkdownImageFailure('readFailed', 'The image file could not be read.');
        }
        const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
        if (bytes.byteLength > MAX_REFERENCE_IMAGE_BYTES) {
            return createMarkdownImageFailure('oversized', 'Image is larger than the 8 MiB limit.');
        }
        const validated = validateRasterBytes(bytes);
        if (!validated.ok) {
            return createMarkdownImageFailure(validated.reason, validated.message);
        }
        const rawName = typeof file.name === 'string' && file.name.trim().length > 0 ? file.name : 'pasted-image';
        const filename = normalizeDisplayFilename(rawName);
        return {
            ok: true,
            filename,
            mime: validated.mime,
            base64: validated.base64,
            byteLength: validated.byteLength,
            width: validated.width,
            height: validated.height,
            pixels: validated.pixels,
            suggestedAlt: suggestAltTextFromFilename(filename),
            canLink: false,
            linkExplanation:
                sourceKind === 'drop'
                    ? 'Dropped images are embedded as copies. Use Image to link a saved workspace file.'
                    : 'Pasted images are embedded as copies. Use Image to link a saved workspace file.',
            sourceKind
        };
    }

    /** Validate one explicitly picked image and evaluate whether a relative workspace link is available. */
    async prepareImageFromUri(uri: URI, model?: NotebookModel): Promise<PreparedMarkdownImageResult> {
        const read = await this.readExplicitImageFile(uri);
        if (!read.ok) {
            return read;
        }
        const roots = await this.getWorkspaceRootUris();
        const trusted = await this.isWorkspaceTrusted();
        let notebookUri: URI | undefined;
        try {
            notebookUri = model?.uri;
        } catch {
            notebookUri = undefined;
        }
        const link = evaluateWorkspaceImageLink({
            ...(notebookUri ? { notebookUri } : {}),
            targetUri: read.uri,
            roots,
            workspaceTrusted: trusted
        });
        return {
            ok: true,
            filename: read.filename,
            mime: read.mime,
            base64: read.base64,
            byteLength: read.byteLength,
            width: read.width,
            height: read.height,
            pixels: read.pixels,
            suggestedAlt: suggestAltTextFromFilename(read.filename),
            canLink: link.canLink,
            ...(link.destination ? { linkDestination: link.destination } : {}),
            ...(link.explanation ? { linkExplanation: link.explanation } : {}),
            sourceKind: 'picker'
        };
    }

    /** Open the FileDialogService picker for an image, returning undefined on cancel/unavailable. */
    async chooseImageFile(): Promise<URI | undefined> {
        const dialog = this.fileDialogService as unknown as FileDialogServiceLike | undefined;
        if (!dialog || typeof dialog.showOpenDialog !== 'function') {
            this.reportMessage('The image file picker is unavailable.', 'error');
            return undefined;
        }
        try {
            const selected = await dialog.showOpenDialog({
                title: 'Insert Image',
                openLabel: 'Select Image',
                canSelectFiles: true,
                canSelectFolders: false,
                canSelectMany: false,
                filters: { Images: ['png', 'jpg', 'jpeg'], 'All Files': ['*'] }
            });
            if (!selected) {
                return undefined;
            }
            if (Array.isArray(selected)) {
                return selected[0];
            }
            return selected;
        } catch {
            this.reportMessage('The image file picker could not be opened.', 'error');
            return undefined;
        }
    }

    /** Apply one grouped undoable image insertion after synchronous revalidation. */
    applyImageInsertion(capture: MarkdownImageEditCapture, plan: MarkdownImageInsertionPlan): MarkdownImageInsertionOutcome {
        return applyMarkdownImageInsertion(capture, plan);
    }

    reportMessage(message: string, kind: 'error' | 'warning' | 'info' = 'error'): void {
        const service = this.messageService as unknown as MessageServiceLike | undefined;
        if (!service || !message) {
            return;
        }
        const handler = kind === 'error' ? service.error : kind === 'warning' ? service.warn : service.info;
        if (typeof handler !== 'function') {
            return;
        }
        try {
            void Promise.resolve(handler.call(service, message)).catch(() => undefined);
        } catch {
            // Notifications must never break image insertion or rendering.
        }
    }

    formatSizeForReview(bytes: number): string {
        return formatByteSize(bytes);
    }
}

export { NOTEBOOK_MARKDOWN_IMAGE_LIMITS };
export type { MarkdownImageResolution };
