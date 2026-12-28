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

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@theia/filesystem/lib/browser/file-service', () => ({ FileService: class FileService {} }));
vi.mock('@theia/filesystem/lib/browser/file-dialog', () => ({ FileDialogService: class FileDialogService {} }));
vi.mock('@theia/workspace/lib/browser', () => ({ WorkspaceService: class WorkspaceService {} }));
vi.mock('@theia/workspace/lib/browser/workspace-trust-service', () => ({
    WorkspaceTrustService: class WorkspaceTrustService {}
}));
vi.mock('@theia/core/lib/common/message-service', () => ({ MessageService: class MessageService {} }));

import { URI } from '@theia/core/lib/common/uri';
import { CellKind } from '@theia/notebook/lib/common';
import type { NotebookCellModel } from '@theia/notebook/lib/browser/view-model/notebook-cell-model';
import type { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import {
    captureMarkdownImageEditTarget,
    encodeBase64,
    type MarkdownImageEditorControlLike,
    type MarkdownImageTextModelLike
} from './notebook-markdown-images';
import { NotebookMarkdownImageService } from './notebook-markdown-image-service';

type Listener<T> = (value: T) => void;

function makeEvent<T = void>() {
    const listeners = new Set<Listener<T>>();
    return {
        event(listener: Listener<T>) {
            listeners.add(listener);
            return {
                dispose: () => {
                    listeners.delete(listener);
                }
            };
        },
        fire(value?: T) {
            for (const listener of [...listeners]) {
                listener(value as T);
            }
        }
    };
}

function makePng(width = 2, height = 3, extra = 0): Uint8Array {
    const bytes = new Uint8Array(24 + extra);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x08], 0);
    bytes[11] = 13;
    bytes.set([0x49, 0x48, 0x44, 0x52], 12);
    bytes[16] = (width >>> 24) & 255;
    bytes[17] = (width >>> 16) & 255;
    bytes[18] = (width >>> 8) & 255;
    bytes[19] = width & 255;
    bytes[20] = (height >>> 24) & 255;
    bytes[21] = (height >>> 16) & 255;
    bytes[22] = (height >>> 8) & 255;
    bytes[23] = height & 255;
    if (extra > 0) {
        bytes[24] = 0x11;
    }
    return bytes;
}

function makePngFixed(width = 2, height = 3, extra = 0): Uint8Array {
    const bytes = makePng(width, height, extra);
    bytes[7] = 0x0a;
    return bytes;
}

function pngBase64(width = 2, height = 3): string {
    return encodeBase64(makePngFixed(width, height));
}

interface Entry {
    kind: 'file' | 'dir' | 'symlink';
    bytes?: Uint8Array;
    size?: number;
    mtime?: number;
    etag?: string;
    missingSize?: boolean;
}

interface Harness {
    service: NotebookMarkdownImageService;
    entries: Map<string, Entry>;
    resolveCalls: string[];
    readCalls: string[];
    messages: Array<{ kind: string; message: string }>;
    setReadHook(hook: ((path: string) => void) | undefined): void;
    fireFileChange(path: string): void;
    fireTrustChange(trusted: boolean): void;
    fireWorkspaceChange(): void;
    setTrusted(trusted: boolean): void;
    rootUri: URI;
    notebookUri: URI;
    model: NotebookModel;
    cell: NotebookCellModel;
}

function createHarness(options: { trusted?: boolean; roots?: URI[] } = {}): Harness {
    const rootUri = new URI('file:///workspace');
    const notebookUri = new URI('file:///workspace/notebooks/study.ipynb');
    const png = makePngFixed(2, 3);
    const entries = new Map<string, Entry>([
        ['/workspace/notebooks', { kind: 'dir' }],
        ['/workspace/img', { kind: 'dir' }],
        ['/workspace/img/fig.png', { kind: 'file', bytes: png, mtime: 100, etag: 'etag-1' }],
        ['/workspace/img/link.png', { kind: 'symlink', bytes: png, mtime: 100, etag: 'etag-1' }],
        ['/workspace/img/dir.png', { kind: 'dir' }],
        ['/workspace/img/linkdir', { kind: 'symlink' }]
    ]);
    const resolveCalls: string[] = [];
    const readCalls: string[] = [];
    const messages: Array<{ kind: string; message: string }> = [];
    const fileChange = makeEvent<unknown>();
    const trustChange = makeEvent<boolean>();
    const workspaceChange = makeEvent<void>();
    let readHook: ((path: string) => void) | undefined;
    let trusted = options.trusted ?? true;
    const roots = options.roots ?? [rootUri];
    const statFor = (path: string, uri: URI) => {
        const entry = entries.get(path);
        if (!entry) {
            throw Object.assign(new Error('not found'), { fileOperationResult: 1 });
        }
        return {
            isFile: entry.kind === 'file',
            isDirectory: entry.kind === 'dir',
            isSymbolicLink: entry.kind === 'symlink',
            size: entry.missingSize ? undefined : (entry.size ?? entry.bytes?.byteLength ?? 0),
            mtime: entry.mtime ?? 100,
            etag: entry.etag ?? 'etag-1',
            resource: uri
        };
    };
    const fileService = {
        resolve: vi.fn(async (uri: URI) => {
            const path = uri.path.toString();
            resolveCalls.push(path);
            return statFor(path, uri);
        }),
        readFile: vi.fn(async (uri: URI) => {
            const path = uri.path.toString();
            readCalls.push(path);
            readHook?.(path);
            const entry = entries.get(path);
            if (!entry) {
                throw Object.assign(new Error('not found'), { fileOperationResult: 1 });
            }
            if (entry.kind !== 'file') {
                throw Object.assign(new Error('directory'), { fileOperationResult: 0 });
            }
            return {
                value: { buffer: entry.bytes ?? new Uint8Array() },
                size: entry.bytes?.byteLength ?? 0,
                mtime: entry.mtime ?? 100,
                etag: entry.etag ?? 'etag-1'
            };
        }),
        get onDidFilesChange() {
            return fileChange.event;
        }
    };
    const workspaceService = {
        tryGetRoots: () => roots.map((resource) => ({ resource })),
        roots: Promise.resolve(roots.map((resource) => ({ resource }))),
        get onWorkspaceChanged() {
            return workspaceChange.event;
        }
    };
    const trustService = {
        get currentWorkspaceTrust() {
            return trusted;
        },
        getWorkspaceTrust: async () => trusted,
        get onDidChangeWorkspaceTrust() {
            return trustChange.event;
        }
    };
    const messageService = {
        error: (message: string) => {
            messages.push({ kind: 'error', message });
            return Promise.resolve(undefined);
        },
        warn: (message: string) => {
            messages.push({ kind: 'warning', message });
            return Promise.resolve(undefined);
        },
        info: (message: string) => {
            messages.push({ kind: 'info', message });
            return Promise.resolve(undefined);
        }
    };
    const service = new NotebookMarkdownImageService();
    const target = service as unknown as Record<string, unknown>;
    target.fileService = fileService;
    target.workspaceService = workspaceService;
    target.trustService = trustService;
    target.messageService = messageService;

    const metadata = { id: 'cell-1', attachments: {} };
    const source = '![fig](img/fig.png)';
    const cell = {
        handle: 0,
        cellKind: CellKind.Markup,
        language: 'markdown',
        source,
        text: source,
        metadata,
        getData: () => ({
            cellKind: CellKind.Markup,
            language: 'markdown',
            source,
            outputs: [],
            metadata,
            internalMetadata: {}
        })
    } as unknown as NotebookCellModel;
    const model = { uri: notebookUri } as unknown as NotebookModel;

    return {
        service,
        entries,
        resolveCalls,
        readCalls,
        messages,
        setReadHook(hook) {
            readHook = hook;
        },
        fireFileChange(path: string) {
            fileChange.fire({
                contains: (resource: URI) => resource.path.toString() === path,
                changes: [{ resource: new URI(`file://${path}`) }]
            });
        },
        fireTrustChange(next: boolean) {
            trusted = next;
            trustChange.fire(next);
        },
        fireWorkspaceChange() {
            workspaceChange.fire();
        },
        setTrusted(next: boolean) {
            trusted = next;
        },
        rootUri,
        notebookUri,
        model,
        cell
    };
}

function fakeFile(bytes: Uint8Array, name = 'plot.png', type = 'image/png', declaredSize?: number): File {
    let arrayBufferCalled = false;
    const file = {
        name,
        type,
        size: declaredSize ?? bytes.byteLength,
        arrayBuffer: async () => {
            arrayBufferCalled = true;
            return Uint8Array.from(bytes).buffer;
        },
        wasRead: () => arrayBufferCalled
    };
    return file as unknown as File;
}

describe('NotebookMarkdownImageService read path', () => {
    it('resolves owned attachments and data URIs without filesystem access, even when untrusted', async () => {
        const harness = createHarness({ trusted: false });
        const metadata = {
            attachments: {
                'my pic.png': { 'image/png': pngBase64(2, 3), 'text/plain': 'kept' }
            }
        };
        (harness.cell as unknown as { metadata: unknown }).metadata = metadata;
        const result = await harness.service.resolveDestination('attachment:my%20pic.png', {
            model: harness.model,
            cell: harness.cell,
            source: '![a](attachment:my%20pic.png)'
        });
        expect(result).toMatchObject({
            ok: true,
            kind: 'attachment',
            key: 'my pic.png',
            descriptor: { mime: 'image/png', width: 2, height: 3 }
        });
        expect(harness.resolveCalls).toHaveLength(0);
        expect(harness.readCalls).toHaveLength(0);
        const cached = await harness.service.resolveDestination('attachment:my%20pic.png', {
            model: harness.model,
            cell: harness.cell,
            source: '![a](attachment:my%20pic.png)'
        });
        expect(cached).toMatchObject({ ok: true, cacheHit: true });
        // Attachment version change invalidates the cached descriptor.
        (harness.cell as unknown as { metadata: unknown }).metadata = {
            attachments: { 'my pic.png': { 'image/png': pngBase64(5, 6) } }
        };
        const changed = await harness.service.resolveDestination('attachment:my%20pic.png', {
            model: harness.model,
            cell: harness.cell,
            source: '![a](attachment:my%20pic.png)'
        });
        expect(changed).toMatchObject({ ok: true, descriptor: { width: 5, height: 6 } });
        expect(changed).not.toMatchObject({ cacheHit: true });

        const data = await harness.service.resolveDestination(`data:image/png;base64,${pngBase64(4, 4)}`, {
            model: harness.model,
            cell: harness.cell,
            source: '![d](data:image/png;base64,...)'
        });
        expect(data).toMatchObject({ ok: true, kind: 'data', descriptor: { width: 4, height: 4 } });
        expect(
            await harness.service.resolveDestination('https://example.com/x.png', {
                model: harness.model,
                cell: harness.cell
            })
        ).toMatchObject({ ok: false, reason: 'external' });
        expect(
            await harness.service.resolveDestination('/abs.png', {
                model: harness.model,
                cell: harness.cell
            })
        ).toMatchObject({ ok: false, reason: 'unsafePath' });
        expect(harness.resolveCalls).toHaveLength(0);
        expect(harness.readCalls).toHaveLength(0);
    });

    it('resolves a relative image inside the notebook root with bounded read and scoped cache invalidation', async () => {
        const harness = createHarness();
        const invalidations: number[] = [];
        harness.service.onDidInvalidate(() => invalidations.push(invalidations.length + 1));
        const context = { model: harness.model, cell: harness.cell, source: 'src', scopeId: 'scope-a' };
        const first = await harness.service.resolveDestination('../img/fig.png', context);
        expect(first).toMatchObject({
            ok: true,
            kind: 'file',
            descriptor: { mime: 'image/png', width: 2, height: 3, byteLength: 24 }
        });
        expect(harness.readCalls).toEqual(['/workspace/img/fig.png']);
        const second = await harness.service.resolveDestination('../img/fig.png', context);
        expect(second).toMatchObject({ ok: true, cacheHit: true });
        expect(harness.readCalls).toHaveLength(1);
        // Source change is part of the cache scope.
        await harness.service.resolveDestination('../img/fig.png', { ...context, source: 'src-2' });
        expect(harness.readCalls).toHaveLength(2);
        // Different cell scope does not reuse another cell's cache.
        await harness.service.resolveDestination('../img/fig.png', { ...context, scopeId: 'scope-b' });
        expect(harness.readCalls).toHaveLength(3);
        // Fingerprint change invalidates even without an event.
        const entry = harness.entries.get('/workspace/img/fig.png')!;
        entry.bytes = makePngFixed(6, 7);
        entry.mtime = 200;
        entry.etag = 'etag-2';
        const changed = await harness.service.resolveDestination('../img/fig.png', context);
        expect(changed).toMatchObject({ ok: true, descriptor: { width: 6, height: 7 } });
        expect(changed).not.toMatchObject({ cacheHit: true });
        expect(harness.readCalls).toHaveLength(4);
        // File change event clears cached entries for that file and notifies views.
        harness.fireFileChange('/workspace/img/fig.png');
        expect(invalidations.length).toBeGreaterThan(0);
        const afterEvent = await harness.service.resolveDestination('../img/fig.png', context);
        expect(afterEvent).not.toMatchObject({ cacheHit: true });
        expect(harness.readCalls).toHaveLength(5);
        // Scope invalidation releases only that scope.
        const beforeScopeInvalidation = harness.readCalls.length;
        harness.service.invalidateScope('scope-a');
        await harness.service.resolveDestination('../img/fig.png', context);
        expect(harness.readCalls.length).toBe(beforeScopeInvalidation + 1);
        await harness.service.resolveDestination('../img/fig.png', { ...context, scopeId: 'scope-c' });
        // Workspace and trust changes clear all cached entries.
        harness.fireWorkspaceChange();
        await harness.service.resolveDestination('../img/fig.png', { ...context, scopeId: 'scope-c' });
        expect(harness.readCalls.length).toBe(beforeScopeInvalidation + 3);
        harness.fireTrustChange(false);
        const denied = await harness.service.resolveDestination('../img/fig.png', { ...context, scopeId: 'scope-c' });
        expect(denied).toMatchObject({ ok: false, reason: 'untrusted' });
        expect(denied).toMatchObject({ instruction: expect.stringContaining('Trust') });
        const readsAfterUntrusted = harness.readCalls.length;
        await harness.service.resolveDestination('../img/fig.png', { ...context, scopeId: 'scope-c' });
        expect(harness.readCalls.length).toBe(readsAfterUntrusted);
    });

    it('rejects untrusted, unsaved, out-of-root, symlink, non-file, oversized, unverifiable and raced reads without leaking', async () => {
        const untrusted = createHarness({ trusted: false });
        expect(
            await untrusted.service.resolveDestination('../img/fig.png', {
                model: untrusted.model,
                cell: untrusted.cell,
                scopeId: 'a'
            })
        ).toMatchObject({ ok: false, reason: 'untrusted' });
        expect(untrusted.resolveCalls).toHaveLength(0);
        expect(untrusted.readCalls).toHaveLength(0);

        const harness = createHarness();
        const context = { model: harness.model, cell: harness.cell, source: 's', scopeId: 's' };
        expect(
            await harness.service.resolveDestination('../img/fig.png', {
                ...context,
                model: { uri: new URI('untitled:Untitled-1') } as unknown as NotebookModel
            })
        ).toMatchObject({
            ok: false,
            reason: 'notSaved'
        });
        expect(await harness.service.resolveDestination('../../outside.png', context)).toMatchObject({
            ok: false,
            reason: 'outsideWorkspace'
        });
        expect(await harness.service.resolveDestination('../img/link.png', context)).toMatchObject({ ok: false, reason: 'symlink' });
        expect(await harness.service.resolveDestination('../img/linkdir/fig.png', context)).toMatchObject({ ok: false, reason: 'symlink' });
        expect(await harness.service.resolveDestination('../img/dir.png', context)).toMatchObject({ ok: false, reason: 'notFile' });
        expect(await harness.service.resolveDestination('../img/missing.png', context)).toMatchObject({ ok: false, reason: 'missingFile' });
        expect(harness.readCalls).toHaveLength(0);
        // Oversized by stat before reading.
        harness.entries.set('/workspace/img/big.png', {
            kind: 'file',
            bytes: makePngFixed(),
            size: 9 * 1024 * 1024,
            mtime: 100,
            etag: 'big'
        });
        expect(await harness.service.resolveDestination('../img/big.png', context)).toMatchObject({ ok: false, reason: 'oversized' });
        expect(harness.readCalls).toHaveLength(0);
        // Missing size cannot enforce safe reads; requires explicit choice.
        harness.entries.set('/workspace/img/nosize.png', {
            kind: 'file',
            bytes: makePngFixed(),
            missingSize: true,
            mtime: 100,
            etag: 'nosize'
        });
        const unverifiable = await harness.service.resolveDestination('../img/nosize.png', context);
        expect(unverifiable).toMatchObject({ ok: false, reason: 'unsupportedRead' });
        expect(unverifiable).toMatchObject({ instruction: expect.stringContaining('explicitly') });
        expect(harness.readCalls).toHaveLength(0);
        // Race replacement during read is rejected and not cached.
        harness.entries.set('/workspace/img/race.png', { kind: 'file', bytes: makePngFixed(2, 2), mtime: 100, etag: 'race-1' });
        harness.setReadHook((path) => {
            if (path === '/workspace/img/race.png') {
                const entry = harness.entries.get(path)!;
                entry.bytes = makePngFixed(4, 4);
                entry.mtime = 101;
                entry.etag = 'race-2';
            }
        });
        expect(await harness.service.resolveDestination('../img/race.png', context)).toMatchObject({ ok: false, reason: 'stale' });
        harness.setReadHook(undefined);
        // Post-read non-image bytes are rejected.
        harness.entries.set('/workspace/img/notimage.png', {
            kind: 'file',
            bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'),
            mtime: 100,
            etag: 'notimage'
        });
        expect(await harness.service.resolveDestination('../img/notimage.png', context)).toMatchObject({
            ok: false,
            reason: 'unsupported'
        });
    });

    it('reads explicit files/pasted files with bounds and evaluates link eligibility honestly', async () => {
        const harness = createHarness();
        const selected = await harness.service.prepareImageFromUri(new URI('file:///workspace/img/fig.png'), harness.model);
        expect(selected).toMatchObject({
            ok: true,
            filename: 'fig.png',
            mime: 'image/png',
            width: 2,
            height: 3,
            suggestedAlt: 'fig',
            canLink: true,
            linkDestination: '../img/fig.png',
            sourceKind: 'picker'
        });
        const untitled = await harness.service.prepareImageFromUri(new URI('file:///workspace/img/fig.png'), {
            uri: new URI('untitled:Untitled-1')
        } as unknown as NotebookModel);
        expect(untitled).toMatchObject({
            ok: true,
            canLink: false,
            linkExplanation: expect.stringContaining('untitled')
        });
        const untrusted = createHarness({ trusted: false });
        const untrustedLink = await untrusted.service.prepareImageFromUri(new URI('file:///workspace/img/fig.png'), untrusted.model);
        expect(untrustedLink).toMatchObject({
            ok: true,
            canLink: false,
            linkExplanation: expect.stringContaining('trusted')
        });
        const outside = await harness.service.prepareImageFromUri(new URI('file:///other/fig.png'), harness.model);
        expect(outside).toMatchObject({ ok: false, reason: 'missingFile' });
        harness.entries.set('/workspace/../other.png', { kind: 'file', bytes: makePngFixed(), mtime: 1, etag: 'x' });
        expect(await harness.service.readExplicitImageFile(new URI('file:///elsewhere/fig.png'))).toMatchObject({
            ok: false,
            reason: 'missingFile'
        });

        const file = fakeFile(makePngFixed(3, 4), 'my plot.png', 'image/png');
        const pasted = await harness.service.prepareImageFromFile(file, 'paste');
        expect(pasted).toMatchObject({
            ok: true,
            filename: 'my plot.png',
            mime: 'image/png',
            width: 3,
            height: 4,
            suggestedAlt: 'my plot',
            canLink: false,
            sourceKind: 'paste'
        });
        const dropped = await harness.service.prepareImageFromFile(
            fakeFile(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'drop.svg', 'image/svg+xml'),
            'drop'
        );
        expect(dropped).toMatchObject({ ok: false, reason: 'unsupported' });
        const oversizedFile = fakeFile(makePngFixed(), 'big.png', 'image/png', 9 * 1024 * 1024);
        expect(await harness.service.prepareImageFromFile(oversizedFile)).toMatchObject({ ok: false, reason: 'oversized' });
        expect((oversizedFile as unknown as { wasRead(): boolean }).wasRead()).toBe(false);
        const failing = {
            name: 'fail.png',
            type: 'image/png',
            size: 10,
            arrayBuffer: async () => {
                throw new Error('read failed');
            }
        } as unknown as File;
        expect(await harness.service.prepareImageFromFile(failing)).toMatchObject({ ok: false, reason: 'readFailed' });
        harness.entries.set('/workspace/img/link.png', { kind: 'symlink', bytes: makePngFixed(), mtime: 100, etag: 'etag-1' });
        expect(await harness.service.readExplicitImageFile(new URI('file:///workspace/img/link.png'))).toMatchObject({
            ok: false,
            reason: 'symlink'
        });
    });

    it('uses the optional file dialog picker and reports unavailable/selected results', async () => {
        const harness = createHarness();
        const dialogCalls: Array<Record<string, unknown>> = [];
        (harness.service as unknown as Record<string, unknown>).fileDialogService = {
            showOpenDialog: async (props: Record<string, unknown>) => {
                dialogCalls.push(props);
                return new URI('file:///workspace/img/fig.png');
            }
        };
        expect((await harness.service.chooseImageFile())?.toString()).toBe('file:///workspace/img/fig.png');
        expect(dialogCalls[0]).toMatchObject({
            title: 'Insert Image',
            canSelectFiles: true,
            canSelectFolders: false,
            canSelectMany: false
        });
        (harness.service as unknown as Record<string, unknown>).fileDialogService = {
            showOpenDialog: async () => undefined
        };
        expect(await harness.service.chooseImageFile()).toBeUndefined();
        (harness.service as unknown as Record<string, unknown>).fileDialogService = undefined;
        expect(await harness.service.chooseImageFile()).toBeUndefined();
        expect(harness.messages[harness.messages.length - 1]).toMatchObject({ kind: 'error' });
    });
});

describe('NotebookMarkdownImageService insertion path', () => {
    class FakeTextModel implements MarkdownImageTextModelLike {
        constructor(public value: string) {}
        getValue(): string {
            return this.value;
        }
        getOffsetAt(position: { readonly lineNumber: number; readonly column: number }): number {
            const lines = this.value.split('\n');
            let offset = 0;
            for (let index = 0; index < position.lineNumber - 1; index += 1) {
                offset += (lines[index]?.length ?? 0) + 1;
            }
            return offset + position.column - 1;
        }
        getPositionAt(offset: number) {
            const lines = this.value.split('\n');
            let remaining = offset;
            for (let index = 0; index < lines.length; index += 1) {
                if (remaining <= lines[index].length) {
                    return { lineNumber: index + 1, column: remaining + 1 };
                }
                remaining -= lines[index].length + 1;
            }
            return { lineNumber: lines.length, column: 1 };
        }
    }
    let applied: Array<{ edits: unknown[]; computeUndoRedo: boolean }> = [];
    let cellData: { source: string; metadata: Record<string, unknown> };
    let model: Record<string, unknown>;
    let cell: Record<string, unknown>;
    let editor: Record<string, unknown>;
    let textModel: FakeTextModel;

    beforeEach(() => {
        applied = [];
        cellData = { source: 'Start\nEnd', metadata: { id: 'md-cell', attachments: {} } };
        model = {
            readOnly: false,
            modelDisposed: false,
            uri: new URI('file:///workspace/notebooks/study.ipynb'),
            cells: [],
            applyEdits(edits: unknown[], computeUndoRedo: boolean) {
                applied.push({ edits, computeUndoRedo });
            }
        };
        cell = {
            cellKind: CellKind.Markup,
            language: 'markdown',
            isTextModelWritable: true,
            get metadata() {
                return cellData.metadata;
            },
            get source() {
                return cellData.source;
            },
            getData: () => ({
                cellKind: CellKind.Markup,
                language: 'markdown',
                source: cellData.source,
                outputs: [],
                metadata: cellData.metadata,
                internalMetadata: {}
            })
        };
        (model.cells as unknown[]).push(cell);
        textModel = new FakeTextModel('Start\nEnd');
        editor = {
            getModel: () => textModel,
            getSelection: () => ({ startLineNumber: 2, startColumn: 1, endLineNumber: 2, endColumn: 1 }),
            isDisposed: () => false
        };
    });

    function capture() {
        const result = captureMarkdownImageEditTarget(
            model as unknown as NotebookModel,
            cell as unknown as NotebookCellModel,
            editor as unknown as MarkdownImageEditorControlLike
        );
        if (!result.ok) {
            throw new Error(result.message);
        }
        return result.capture;
    }

    it('revalidates stale captures and applies one grouped Replace edit via the service', async () => {
        const harness = createHarness();
        const stale = capture();
        cellData.source = 'Changed\nEnd';
        const denied = harness.service.applyImageInsertion(stale, {
            mode: 'embed',
            alt: 'plot',
            filename: 'plot.png',
            mime: 'image/png',
            base64: pngBase64()
        });
        expect(denied).toMatchObject({ ok: false });
        expect(applied).toHaveLength(0);

        cellData.source = 'Start\nEnd';
        textModel.value = 'Start\nEnd';
        const fresh = capture();
        const result = harness.service.applyImageInsertion(fresh, {
            mode: 'embed',
            alt: 'plot',
            filename: 'plot.png',
            mime: 'image/png',
            base64: pngBase64()
        });
        expect(result).toMatchObject({ ok: true, mode: 'embed', attachmentKey: 'plot.png' });
        expect(applied).toHaveLength(1);
        expect(applied[0].computeUndoRedo).toBe(true);
        expect(applied[0].edits).toHaveLength(1);
        expect((applied[0].edits[0] as any).editType).toBe(1);
        expect((applied[0].edits[0] as any).cells[0].source).toBe('Start\n![plot](attachment:plot.png)End');
    });

    it('reports bounded error messages through MessageService and formats sizes', () => {
        const harness = createHarness();
        harness.service.reportMessage('Insert one image at a time. Multiple files were provided.', 'error');
        harness.service.reportMessage('Heads up', 'warning');
        expect(harness.messages).toEqual([
            { kind: 'error', message: 'Insert one image at a time. Multiple files were provided.' },
            { kind: 'warning', message: 'Heads up' }
        ]);
        expect(harness.service.formatSizeForReview(1536)).toBe('1.5 KiB');
    });
});
