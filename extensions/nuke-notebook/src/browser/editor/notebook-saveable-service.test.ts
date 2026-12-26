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

const { openMock, confirmDialogOpenMock } = vi.hoisted(() => ({
    openMock: vi.fn(async () => undefined),
    confirmDialogOpenMock: vi.fn(async () => true)
}));
vi.mock('@theia/core/lib/browser', () => ({
    CommonCommands: { SAVE_AS: { label: 'Save As...' } },
    ConfirmDialog: class ConfirmDialog {
        async open(): Promise<boolean> {
            return confirmDialogOpenMock();
        }
    },
    open: openMock,
    Saveable: {
        Snapshot: { read: (snapshot: { value?: string; read?: () => string | null }) => snapshot.read?.() ?? snapshot.value }
    }
}));
vi.mock('@theia/filesystem/lib/browser/filesystem-saveable-service', () => ({
    FilesystemSaveableService: class FilesystemSaveableService {
        canSaveAs(widget: unknown): boolean {
            return !!widget;
        }
        async save(widget: { saveable?: { save?: () => Promise<void> } }): Promise<void> {
            await widget.saveable?.save?.();
        }
        async saveAs(): Promise<undefined> {
            return undefined;
        }
        async confirmOverwrite(): Promise<boolean> {
            return false;
        }
    }
}));
vi.mock('@theia/notebook/lib/browser/notebook-editor-widget', () => ({
    NotebookEditorWidget: class NotebookEditorWidget {}
}));
vi.mock('./safe-notebook-model', () => ({
    notebookFileFingerprint: (stat: Record<string, unknown> | undefined) =>
        stat
            ? {
                  ...(typeof stat.etag === 'string' ? { etag: stat.etag } : {}),
                  ...(typeof stat.mtime === 'number' ? { mtime: stat.mtime } : {}),
                  ...(typeof stat.size === 'number' ? { size: stat.size } : {})
              }
            : undefined
}));

import { BinaryBuffer } from '@theia/core/lib/common/buffer';
import { URI } from '@theia/core/lib/common/uri';
import { NotebookEditorWidget } from '@theia/notebook/lib/browser/notebook-editor-widget';
import type { NotebookFileCreateResult, NotebookFileOverwriteResult, NotebookFileVersionResult } from '../../common/nuke-notebook-protocol';
import { NotebookSaveableService } from './notebook-saveable-service';

function createDeferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function createHarness(selections: Array<URI | undefined>, options?: { readonly revision?: number | undefined }) {
    const sourceUri = new URI('untitled:Untitled-notebook-1.ipynb?jupyter-notebook');
    const model = {
        uri: sourceUri,
        contentRevision: options && 'revision' in options ? options.revision : 7
    };
    const widget = new NotebookEditorWidget() as unknown as NotebookEditorWidget & {
        model: typeof model;
        isDisposed: boolean;
        close: ReturnType<typeof vi.fn>;
    };
    Object.assign(widget, {
        model,
        isDisposed: false,
        close: vi.fn(async () => undefined),
        getResourceUri: () => sourceUri
    });
    const saveable = {
        dirty: true,
        onDirtyChanged: () => ({ dispose: () => undefined }),
        onContentChanged: () => ({ dispose: () => undefined }),
        save: vi.fn(async () => undefined),
        serialize: vi.fn(async () => BinaryBuffer.fromString('{"cells":[]}')),
        revert: vi.fn(async () => undefined)
    };
    saveable.revert.mockImplementation(async () => {
        saveable.dirty = false;
    });
    Object.assign(widget, { saveable });
    const fileDialogService = {
        showSaveDialog: vi.fn(async () => selections.shift())
    };
    const fileService = {
        exists: vi.fn(async () => false),
        resolve: vi.fn(async (): Promise<Record<string, unknown> | undefined> => ({ mtime: 1000, etag: 'version-1', size: 12 })),
        createFile: vi.fn(async () => undefined),
        writeFile: vi.fn(async () => ({ mtime: 2000, etag: 'version-2', size: 12 }))
    };
    const messageService = {
        info: vi.fn(async (_message: string) => undefined),
        warn: vi.fn(async (_message: string) => undefined),
        error: vi.fn(async (_message: string) => undefined)
    };
    const logger = { warn: vi.fn() };
    const notebookBackend = {
        createFileExclusive: vi.fn(async (..._args: unknown[]): Promise<NotebookFileCreateResult> => ({ ok: true })),
        readFileVersion: vi.fn(async (): Promise<NotebookFileVersionResult> => ({ ok: true, version: { token: 'token-1' } })),
        replaceFileConditional: vi.fn(async (..._args: unknown[]): Promise<NotebookFileOverwriteResult> => ({ ok: true }))
    };
    const service = new NotebookSaveableService();
    Object.assign(service as unknown as Record<string, unknown>, {
        fileDialogService,
        fileService,
        messageService,
        logger,
        notebookBackend,
        openerService: {},
        labelProvider: {}
    });
    return {
        service,
        widget,
        model,
        sourceUri,
        saveable,
        fileDialogService,
        fileService,
        messageService,
        logger,
        notebookBackend
    };
}

describe('NotebookSaveableService', () => {
    beforeEach(() => {
        openMock.mockClear();
        confirmDialogOpenMock.mockReset();
        confirmDialogOpenMock.mockResolvedValue(true);
    });

    it('normalizes omitted and repeated .ipynb suffixes and creates new destinations exclusively', async () => {
        const harness = createHarness([new URI('file:///workspace/notes')]);
        const result = await harness.service.saveAs(harness.widget);
        expect(result?.toString()).toBe('file:///workspace/notes.ipynb');
        expect(harness.fileDialogService.showSaveDialog).toHaveBeenCalledWith(
            expect.objectContaining({
                title: 'Save As...',
                inputValue: 'Untitled-notebook-1.ipynb',
                filters: { 'Jupyter Notebook': ['ipynb'] },
                disableAllFilesFilter: true
            })
        );
        expect(harness.notebookBackend.createFileExclusive).toHaveBeenCalledWith({
            uri: 'file:///workspace/notes.ipynb',
            content: '{"cells":[]}'
        });
        expect(harness.fileService.createFile).not.toHaveBeenCalled();
        expect(harness.fileService.writeFile).not.toHaveBeenCalled();
        expect(harness.saveable.revert).toHaveBeenCalledWith({ soft: true });
        expect(harness.widget.close).toHaveBeenCalledTimes(1);
        expect(openMock).toHaveBeenCalledWith(expect.anything(), result);

        const repeated = createHarness([new URI('file:///workspace/notes.ipynb.ipynb')]);
        const repeatedResult = await repeated.service.saveAs(repeated.widget);
        expect(repeatedResult?.toString()).toBe('file:///workspace/notes.ipynb');
    });

    it('checks and confirms an existing normalized destination before serializing, then binds overwrite to its version', async () => {
        const harness = createHarness([new URI('file:///workspace/occupied.IPYNB'), new URI('file:///workspace/new-name')]);
        harness.fileService.exists.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
        harness.service.confirmOverwrite = vi.fn(async () => false);
        const result = await harness.service.saveAs(harness.widget);
        expect(result?.toString()).toBe('file:///workspace/new-name.ipynb');
        expect(harness.service.confirmOverwrite).toHaveBeenCalledTimes(1);
        const confirmMock = harness.service.confirmOverwrite as unknown as ReturnType<typeof vi.fn>;
        expect(confirmMock.mock.calls[0][0].toString()).toBe('file:///workspace/occupied.ipynb');
        expect(harness.fileService.resolve).toHaveBeenCalledTimes(1);
        expect(harness.notebookBackend.readFileVersion).toHaveBeenCalledWith({ uri: 'file:///workspace/occupied.ipynb' });
        expect(harness.fileService.resolve.mock.invocationCallOrder[0]).toBeLessThan(
            harness.notebookBackend.readFileVersion.mock.invocationCallOrder[0]
        );
        expect(harness.notebookBackend.readFileVersion.mock.invocationCallOrder[0]).toBeLessThan(confirmMock.mock.invocationCallOrder[0]);
        expect(harness.fileService.writeFile).not.toHaveBeenCalled();
        expect(harness.notebookBackend.replaceFileConditional).not.toHaveBeenCalled();
        expect(harness.saveable.serialize).toHaveBeenCalledTimes(1);
        expect(harness.notebookBackend.createFileExclusive).toHaveBeenCalledTimes(1);

        const accepted = createHarness([new URI('file:///workspace/untitled.IPYNB')]);
        accepted.fileService.exists.mockResolvedValueOnce(true);
        accepted.service.confirmOverwrite = vi.fn(async () => true);
        const overwritten = await accepted.service.saveAs(accepted.widget);
        expect(overwritten?.toString()).toBe('file:///workspace/untitled.ipynb');
        expect((accepted.service.confirmOverwrite as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0].toString()).toBe(
            'file:///workspace/untitled.ipynb'
        );
        expect(accepted.fileService.resolve).toHaveBeenCalledTimes(3);
        expect(accepted.notebookBackend.readFileVersion).toHaveBeenCalledTimes(3);
        expect(accepted.notebookBackend.readFileVersion).toHaveBeenCalledWith({ uri: 'file:///workspace/untitled.ipynb' });
        expect(accepted.notebookBackend.replaceFileConditional).toHaveBeenCalledTimes(1);
        expect(accepted.notebookBackend.replaceFileConditional).toHaveBeenCalledWith({
            uri: 'file:///workspace/untitled.ipynb',
            content: '{"cells":[]}',
            expected: { token: 'token-1' }
        });
        expect(accepted.fileService.writeFile).not.toHaveBeenCalled();
        expect(accepted.fileService.createFile).not.toHaveBeenCalled();
        expect(accepted.notebookBackend.createFileExclusive).not.toHaveBeenCalled();
    });

    it('overwrites an unchanged destination through the backend conditional write only', async () => {
        const harness = createHarness([new URI('file:///workspace/existing.IPYNB')]);
        harness.fileService.exists.mockResolvedValueOnce(true);
        harness.service.confirmOverwrite = vi.fn(async () => true);
        const result = await harness.service.saveAs(harness.widget);
        expect(result?.toString()).toBe('file:///workspace/existing.ipynb');
        expect(harness.fileService.resolve).toHaveBeenCalledTimes(3);
        expect(harness.notebookBackend.replaceFileConditional).toHaveBeenCalledTimes(1);
        expect(harness.notebookBackend.replaceFileConditional).toHaveBeenCalledWith({
            uri: 'file:///workspace/existing.ipynb',
            content: '{"cells":[]}',
            expected: { token: 'token-1' }
        });
        expect(harness.fileService.writeFile).not.toHaveBeenCalled();
        expect(harness.fileService.createFile).not.toHaveBeenCalled();
        expect(harness.notebookBackend.createFileExclusive).not.toHaveBeenCalled();
        expect(openMock).toHaveBeenCalledWith(expect.anything(), result);
        expect(harness.saveable.revert).toHaveBeenCalledWith({ soft: true });
        expect(harness.widget.close).toHaveBeenCalledTimes(1);
        expect(openMock.mock.invocationCallOrder[0]).toBeLessThan(harness.saveable.revert.mock.invocationCallOrder[0]);
        expect(harness.saveable.revert.mock.invocationCallOrder[0]).toBeLessThan(harness.widget.close.mock.invocationCallOrder[0]);
        expect(harness.messageService.error).not.toHaveBeenCalled();
    });

    it('requires a fresh explicit confirmation when path normalization changes an existing Electron destination', async () => {
        const harness = createHarness([new URI('file:///workspace/occupied.IPYNB')]);
        (harness.service as unknown as { isElectron: () => boolean }).isElectron = () => true;
        harness.fileService.exists.mockResolvedValueOnce(true);
        harness.service.confirmOverwrite = vi.fn(async () => true);
        const normalizedConfirm = vi.fn(async (_target: URI) => true);
        Object.assign(harness.service as unknown as Record<string, unknown>, { confirmNormalizedOverwrite: normalizedConfirm });
        const result = await harness.service.saveAs(harness.widget);
        expect(result?.toString()).toBe('file:///workspace/occupied.ipynb');
        expect(normalizedConfirm.mock.calls[0][0].toString()).toBe('file:///workspace/occupied.ipynb');
        expect(harness.service.confirmOverwrite).not.toHaveBeenCalled();
        expect(harness.fileService.resolve).toHaveBeenCalledTimes(3);
        expect(harness.notebookBackend.replaceFileConditional).toHaveBeenCalledTimes(1);
        expect(harness.notebookBackend.replaceFileConditional).toHaveBeenCalledWith({
            uri: 'file:///workspace/occupied.ipynb',
            content: '{"cells":[]}',
            expected: { token: 'token-1' }
        });
        expect(harness.fileService.writeFile).not.toHaveBeenCalled();
        expect(harness.fileService.createFile).not.toHaveBeenCalled();
        expect(harness.notebookBackend.createFileExclusive).not.toHaveBeenCalled();
    });

    it('requires token-bound in-app confirmation for canonical existing Electron destinations', async () => {
        const declinedThenRetried = createHarness([new URI('file:///workspace/occupied.ipynb'), new URI('file:///workspace/retry.ipynb')]);
        (declinedThenRetried.service as unknown as { isElectron: () => boolean }).isElectron = () => true;
        declinedThenRetried.fileService.exists.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
        declinedThenRetried.service.confirmOverwrite = vi.fn(async () => true);
        const declinedConfirm = vi.fn(async (_target: URI) => false);
        Object.assign(declinedThenRetried.service as unknown as Record<string, unknown>, {
            confirmNormalizedOverwrite: declinedConfirm
        });
        const retried = await declinedThenRetried.service.saveAs(declinedThenRetried.widget);
        expect(retried?.toString()).toBe('file:///workspace/retry.ipynb');
        expect(declinedConfirm).toHaveBeenCalledTimes(1);
        expect(declinedConfirm.mock.calls[0][0].toString()).toBe('file:///workspace/occupied.ipynb');
        expect(declinedThenRetried.service.confirmOverwrite).not.toHaveBeenCalled();
        expect(declinedThenRetried.notebookBackend.replaceFileConditional).not.toHaveBeenCalled();
        expect(declinedThenRetried.notebookBackend.createFileExclusive).toHaveBeenCalledTimes(1);

        const accepted = createHarness([new URI('file:///workspace/occupied.ipynb')]);
        (accepted.service as unknown as { isElectron: () => boolean }).isElectron = () => true;
        accepted.fileService.exists.mockResolvedValueOnce(true);
        accepted.service.confirmOverwrite = vi.fn(async () => false);
        const acceptedConfirm = vi.fn(async (_target: URI) => true);
        Object.assign(accepted.service as unknown as Record<string, unknown>, { confirmNormalizedOverwrite: acceptedConfirm });
        const overwritten = await accepted.service.saveAs(accepted.widget);
        expect(overwritten?.toString()).toBe('file:///workspace/occupied.ipynb');
        expect(acceptedConfirm).toHaveBeenCalledTimes(1);
        expect(accepted.service.confirmOverwrite).not.toHaveBeenCalled();
        expect(accepted.notebookBackend.replaceFileConditional).toHaveBeenCalledWith({
            uri: 'file:///workspace/occupied.ipynb',
            content: '{"cells":[]}',
            expected: { token: 'token-1' }
        });
        expect(openMock).toHaveBeenCalledWith(expect.anything(), overwritten);
    });

    it('re-prompts when an Electron destination token changes after canonical overwrite consent', async () => {
        const harness = createHarness([new URI('file:///workspace/occupied.ipynb'), undefined]);
        (harness.service as unknown as { isElectron: () => boolean }).isElectron = () => true;
        harness.fileService.exists.mockResolvedValueOnce(true);
        harness.service.confirmOverwrite = vi.fn(async () => true);
        const confirmGate = createDeferred<boolean>();
        const confirm = vi.fn(async () => confirmGate.promise);
        Object.assign(harness.service as unknown as Record<string, unknown>, { confirmNormalizedOverwrite: confirm });
        harness.notebookBackend.readFileVersion
            .mockResolvedValueOnce({ ok: true, version: { token: 'token-1' } })
            .mockResolvedValueOnce({ ok: true, version: { token: 'token-2' } });
        const pending = harness.service.saveAs(harness.widget);
        await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
        confirmGate.resolve(true);
        const result = await pending;
        expect(result).toBeUndefined();
        expect(harness.notebookBackend.readFileVersion).toHaveBeenCalledTimes(2);
        expect(harness.notebookBackend.replaceFileConditional).not.toHaveBeenCalled();
        expect(harness.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('changed before Save As could write it'));
        expect(harness.fileDialogService.showSaveDialog).toHaveBeenCalledTimes(2);
        expect(harness.saveable.serialize).not.toHaveBeenCalled();
    });

    it('warns with a bounded recovery message that includes a mixed Unicode recovery basename', async () => {
        const harness = createHarness([new URI('file:///workspace/occupied.ipynb')]);
        harness.fileService.exists.mockResolvedValueOnce(true);
        harness.service.confirmOverwrite = vi.fn(async () => true);
        const longName = `${'a'.repeat(112)}${'📊'.repeat(12)}.recovered-20260101000000-12345678.ipynb`;
        expect(longName.length).toBeLessThanOrEqual(176);
        const recoveryPath = `/workspace/${longName}`;
        harness.notebookBackend.replaceFileConditional.mockResolvedValueOnce({
            ok: false,
            code: 'modified',
            recoveryPath
        });
        const result = await harness.service.saveAs(harness.widget);
        expect(result).toBeUndefined();
        const warnings = harness.messageService.warn.mock.calls.map(([message]) => String(message));
        const recoveryWarning = warnings.find((message) => message.includes(longName));
        expect(recoveryWarning).toBeDefined();
        expect(recoveryWarning!.length).toBeLessThanOrEqual(240);
        expect(recoveryWarning!.endsWith(longName)).toBe(true);
    });

    it('warns with a bounded recovery message that includes a long recovery basename', async () => {
        const harness = createHarness([new URI('file:///workspace/occupied.ipynb')]);
        harness.fileService.exists.mockResolvedValueOnce(true);
        harness.service.confirmOverwrite = vi.fn(async () => true);
        const longName = `${'r'.repeat(136)}.recovered-20260101000000-12345678.ipynb`;
        const recoveryPath = `/workspace/${longName}`;
        harness.notebookBackend.replaceFileConditional.mockResolvedValueOnce({
            ok: true,
            recoveryPath
        });
        const result = await harness.service.saveAs(harness.widget);
        expect(result?.toString()).toBe('file:///workspace/occupied.ipynb');
        const warnings = harness.messageService.warn.mock.calls.map(([message]) => String(message));
        const recoveryWarning = warnings.find((message) => message.includes(longName));
        expect(recoveryWarning).toBeDefined();
        expect(recoveryWarning!.length).toBeLessThanOrEqual(240);
        expect(recoveryWarning!.endsWith(longName)).toBe(true);
        expect(openMock).toHaveBeenCalledWith(expect.anything(), result);
        expect(harness.saveable.revert).toHaveBeenCalledWith({ soft: true });
        expect(harness.widget.close).toHaveBeenCalledTimes(1);
    });

    it('fails closed without prompting or writing when destination version metadata is unavailable before confirmation', async () => {
        const metadataCases: Array<Record<string, unknown> | undefined> = [
            undefined,
            { mtime: 1000, etag: 'version-1' },
            { mtime: 1000, size: 12 },
            { etag: 'version-1', size: 12 }
        ];
        for (const metadata of metadataCases) {
            const harness = createHarness([new URI('file:///workspace/occupied.ipynb')]);
            harness.fileService.exists.mockResolvedValueOnce(true);
            harness.service.confirmOverwrite = vi.fn(async () => true);
            harness.fileService.resolve.mockResolvedValueOnce(metadata);
            const result = await harness.service.saveAs(harness.widget);
            expect(result).toBeUndefined();
            expect(harness.fileService.resolve).toHaveBeenCalledTimes(1);
            expect(harness.notebookBackend.readFileVersion).not.toHaveBeenCalled();
            expect(harness.service.confirmOverwrite).not.toHaveBeenCalled();
            expect(harness.saveable.serialize).not.toHaveBeenCalled();
            expect(harness.notebookBackend.replaceFileConditional).not.toHaveBeenCalled();
            expect(harness.fileService.writeFile).not.toHaveBeenCalled();
            expect(harness.fileService.createFile).not.toHaveBeenCalled();
            expect(harness.saveable.revert).not.toHaveBeenCalled();
            expect(harness.widget.close).not.toHaveBeenCalled();
            expect(openMock).not.toHaveBeenCalled();
            expect(harness.fileDialogService.showSaveDialog).toHaveBeenCalledTimes(1);
            expect(harness.messageService.error).toHaveBeenCalledWith(expect.stringContaining('could not be verified'));
            expect(harness.messageService.error).toHaveBeenCalledWith(
                expect.stringContaining('Destination version metadata is unavailable.')
            );
        }
    });

    it('fails closed before prompting or writing when the backend version token is unavailable', async () => {
        const cases: Array<{
            readonly label: string;
            readonly prepare: (harness: ReturnType<typeof createHarness>) => void;
            readonly readCalls: number;
        }> = [
            {
                label: 'readFileVersion unavailable',
                prepare: (harness) => {
                    harness.notebookBackend.readFileVersion = undefined as unknown as typeof harness.notebookBackend.readFileVersion;
                },
                readCalls: 0
            },
            {
                label: 'failed result',
                prepare: (harness) => {
                    harness.notebookBackend.readFileVersion.mockResolvedValueOnce({
                        ok: false,
                        code: 'failed',
                        message: 'version lookup failed'
                    });
                },
                readCalls: 1
            },
            {
                label: 'rejected readFileVersion',
                prepare: (harness) => {
                    harness.notebookBackend.readFileVersion.mockRejectedValueOnce(new Error('rpc closed'));
                },
                readCalls: 1
            },
            {
                label: 'missing version object',
                prepare: (harness) => {
                    harness.notebookBackend.readFileVersion.mockResolvedValueOnce({ ok: true });
                },
                readCalls: 1
            },
            {
                label: 'empty token',
                prepare: (harness) => {
                    harness.notebookBackend.readFileVersion.mockResolvedValueOnce({ ok: true, version: { token: '' } });
                },
                readCalls: 1
            }
        ];
        for (const testCase of cases) {
            const harness = createHarness([new URI('file:///workspace/occupied.ipynb')]);
            harness.fileService.exists.mockResolvedValueOnce(true);
            harness.service.confirmOverwrite = vi.fn(async () => true);
            testCase.prepare(harness);
            const result = await harness.service.saveAs(harness.widget);
            expect(result, testCase.label).toBeUndefined();
            expect(harness.fileService.resolve, testCase.label).toHaveBeenCalledTimes(1);
            if (typeof harness.notebookBackend.readFileVersion === 'function') {
                expect(harness.notebookBackend.readFileVersion, testCase.label).toHaveBeenCalledWith({
                    uri: 'file:///workspace/occupied.ipynb'
                });
                expect(harness.notebookBackend.readFileVersion, testCase.label).toHaveBeenCalledTimes(testCase.readCalls);
            } else {
                expect(testCase.readCalls, testCase.label).toBe(0);
            }
            expect(harness.service.confirmOverwrite, testCase.label).not.toHaveBeenCalled();
            expect(harness.saveable.serialize, testCase.label).not.toHaveBeenCalled();
            expect(harness.notebookBackend.replaceFileConditional, testCase.label).not.toHaveBeenCalled();
            expect(harness.fileService.writeFile, testCase.label).not.toHaveBeenCalled();
            expect(harness.fileService.createFile, testCase.label).not.toHaveBeenCalled();
            expect(harness.saveable.revert, testCase.label).not.toHaveBeenCalled();
            expect(harness.widget.close, testCase.label).not.toHaveBeenCalled();
            expect(openMock, testCase.label).not.toHaveBeenCalled();
            expect(harness.fileDialogService.showSaveDialog, testCase.label).toHaveBeenCalledTimes(1);
            expect(harness.messageService.error, testCase.label).toHaveBeenCalledWith(expect.stringContaining('could not be verified'));
        }
    });

    it('re-prompts and preserves the destination when the version changes while overwrite confirmation is open', async () => {
        const harness = createHarness([new URI('file:///workspace/untitled.ipynb'), undefined]);
        harness.fileService.exists.mockResolvedValueOnce(true);
        const confirmGate = createDeferred<boolean>();
        harness.service.confirmOverwrite = vi.fn(async () => confirmGate.promise);
        harness.fileService.resolve
            .mockResolvedValueOnce({ mtime: 1000, etag: 'version-1', size: 12 })
            .mockResolvedValueOnce({ mtime: 2000, etag: 'version-2', size: 13 });
        harness.notebookBackend.readFileVersion
            .mockResolvedValueOnce({ ok: true, version: { token: 'token-1' } })
            .mockResolvedValueOnce({ ok: true, version: { token: 'token-2' } });
        const pending = harness.service.saveAs(harness.widget);
        await vi.waitFor(() => expect(harness.service.confirmOverwrite).toHaveBeenCalledTimes(1));
        expect(harness.fileService.resolve).toHaveBeenCalledTimes(1);
        confirmGate.resolve(true);
        const result = await pending;
        expect(result).toBeUndefined();
        expect(harness.fileService.resolve).toHaveBeenCalledTimes(2);
        expect(harness.notebookBackend.readFileVersion).toHaveBeenCalledTimes(2);
        expect(harness.saveable.serialize).not.toHaveBeenCalled();
        expect(harness.notebookBackend.replaceFileConditional).not.toHaveBeenCalled();
        expect(harness.fileService.writeFile).not.toHaveBeenCalled();
        expect(harness.fileService.createFile).not.toHaveBeenCalled();
        expect(harness.saveable.revert).not.toHaveBeenCalled();
        expect(harness.widget.close).not.toHaveBeenCalled();
        expect(openMock).not.toHaveBeenCalled();
        expect(harness.saveable.dirty).toBe(true);
        expect(harness.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('changed before Save As could write it'));
        expect(harness.messageService.error).not.toHaveBeenCalled();
        expect(harness.fileDialogService.showSaveDialog).toHaveBeenCalledTimes(2);
    });

    it('re-prompts when the destination changes after serialization before writing', async () => {
        const harness = createHarness([new URI('file:///workspace/untitled.ipynb'), undefined]);
        harness.fileService.exists.mockResolvedValueOnce(true);
        harness.service.confirmOverwrite = vi.fn(async () => true);
        harness.fileService.resolve
            .mockResolvedValueOnce({ mtime: 1000, etag: 'version-1', size: 12 })
            .mockResolvedValueOnce({ mtime: 1000, etag: 'version-1', size: 12 })
            .mockResolvedValueOnce({ mtime: 2000, etag: 'version-2', size: 13 });
        harness.notebookBackend.readFileVersion
            .mockResolvedValueOnce({ ok: true, version: { token: 'token-1' } })
            .mockResolvedValueOnce({ ok: true, version: { token: 'token-1' } })
            .mockResolvedValueOnce({ ok: true, version: { token: 'token-2' } });
        const result = await harness.service.saveAs(harness.widget);
        expect(result).toBeUndefined();
        expect(harness.fileService.resolve).toHaveBeenCalledTimes(3);
        expect(harness.notebookBackend.readFileVersion).toHaveBeenCalledTimes(3);
        expect(harness.saveable.serialize).toHaveBeenCalledTimes(1);
        expect(harness.notebookBackend.replaceFileConditional).not.toHaveBeenCalled();
        expect(harness.fileService.writeFile).not.toHaveBeenCalled();
        expect(harness.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('changed before Save As could write it'));
        expect(harness.messageService.error).not.toHaveBeenCalled();
        expect(harness.fileDialogService.showSaveDialog).toHaveBeenCalledTimes(2);
        expect(harness.saveable.revert).not.toHaveBeenCalled();
        expect(harness.widget.close).not.toHaveBeenCalled();
        expect(openMock).not.toHaveBeenCalled();
    });

    it('re-prompts when only the destination mtime changes at the same size before writing', async () => {
        const harness = createHarness([new URI('file:///workspace/same-size.ipynb'), undefined]);
        harness.fileService.exists.mockResolvedValueOnce(true);
        harness.service.confirmOverwrite = vi.fn(async () => true);
        harness.fileService.resolve
            .mockResolvedValueOnce({ mtime: 1000, etag: 'version-1', size: 12 })
            .mockResolvedValueOnce({ mtime: 1000, etag: 'version-1', size: 12 })
            .mockResolvedValueOnce({ mtime: 2000, etag: 'version-1', size: 12 });
        harness.notebookBackend.readFileVersion
            .mockResolvedValueOnce({ ok: true, version: { token: 'token-1' } })
            .mockResolvedValueOnce({ ok: true, version: { token: 'token-1' } })
            .mockResolvedValueOnce({ ok: true, version: { token: 'token-2' } });
        const result = await harness.service.saveAs(harness.widget);
        expect(result).toBeUndefined();
        expect(harness.fileService.resolve).toHaveBeenCalledTimes(3);
        expect(harness.notebookBackend.readFileVersion).toHaveBeenCalledTimes(3);
        expect(harness.notebookBackend.replaceFileConditional).not.toHaveBeenCalled();
        expect(harness.fileService.writeFile).not.toHaveBeenCalled();
        expect(harness.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('changed before Save As could write it'));
        expect(harness.fileDialogService.showSaveDialog).toHaveBeenCalledTimes(2);
        expect(harness.saveable.revert).not.toHaveBeenCalled();
        expect(harness.widget.close).not.toHaveBeenCalled();
        expect(openMock).not.toHaveBeenCalled();
    });

    it('re-prompts when unchanged metadata hides a changed backend version token', async () => {
        const harness = createHarness([new URI('file:///workspace/same-size.ipynb'), undefined]);
        harness.fileService.exists.mockResolvedValueOnce(true);
        harness.service.confirmOverwrite = vi.fn(async () => true);
        harness.fileService.resolve.mockResolvedValue({ mtime: 1000, etag: 'version-1', size: 12 });
        harness.notebookBackend.readFileVersion
            .mockResolvedValueOnce({ ok: true, version: { token: 'token-1' } })
            .mockResolvedValueOnce({ ok: true, version: { token: 'token-1' } })
            .mockResolvedValueOnce({ ok: true, version: { token: 'token-2' } });
        const result = await harness.service.saveAs(harness.widget);
        expect(result).toBeUndefined();
        expect(harness.fileService.resolve).toHaveBeenCalledTimes(3);
        expect(harness.notebookBackend.readFileVersion).toHaveBeenCalledTimes(3);
        expect(harness.notebookBackend.replaceFileConditional).not.toHaveBeenCalled();
        expect(harness.fileService.writeFile).not.toHaveBeenCalled();
        expect(harness.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('changed before Save As could write it'));
        expect(harness.messageService.error).not.toHaveBeenCalled();
        expect(harness.fileDialogService.showSaveDialog).toHaveBeenCalledTimes(2);
        expect(harness.saveable.revert).not.toHaveBeenCalled();
        expect(harness.widget.close).not.toHaveBeenCalled();
        expect(openMock).not.toHaveBeenCalled();
        expect(harness.saveable.dirty).toBe(true);
    });

    it('re-prompts when the backend token changes with identical metadata while overwrite confirmation is open', async () => {
        const harness = createHarness([new URI('file:///workspace/untitled.ipynb'), undefined]);
        harness.fileService.exists.mockResolvedValueOnce(true);
        const confirmGate = createDeferred<boolean>();
        harness.service.confirmOverwrite = vi.fn(async () => confirmGate.promise);
        harness.fileService.resolve.mockResolvedValue({ mtime: 1000, etag: 'version-1', size: 12 });
        harness.notebookBackend.readFileVersion
            .mockResolvedValueOnce({ ok: true, version: { token: 'token-1' } })
            .mockResolvedValueOnce({ ok: true, version: { token: 'token-2' } });
        const pending = harness.service.saveAs(harness.widget);
        await vi.waitFor(() => expect(harness.service.confirmOverwrite).toHaveBeenCalledTimes(1));
        expect(harness.fileService.resolve).toHaveBeenCalledTimes(1);
        expect(harness.notebookBackend.readFileVersion).toHaveBeenCalledTimes(1);
        confirmGate.resolve(true);
        const result = await pending;
        expect(result).toBeUndefined();
        expect(harness.fileService.resolve).toHaveBeenCalledTimes(2);
        expect(harness.notebookBackend.readFileVersion).toHaveBeenCalledTimes(2);
        expect(harness.saveable.serialize).not.toHaveBeenCalled();
        expect(harness.notebookBackend.replaceFileConditional).not.toHaveBeenCalled();
        expect(harness.fileService.writeFile).not.toHaveBeenCalled();
        expect(harness.fileService.createFile).not.toHaveBeenCalled();
        expect(harness.saveable.revert).not.toHaveBeenCalled();
        expect(harness.widget.close).not.toHaveBeenCalled();
        expect(openMock).not.toHaveBeenCalled();
        expect(harness.saveable.dirty).toBe(true);
        expect(harness.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('changed before Save As could write it'));
        expect(harness.messageService.error).not.toHaveBeenCalled();
        expect(harness.fileDialogService.showSaveDialog).toHaveBeenCalledTimes(2);
    });

    it('re-prompts without reverting or opening when the backend reports the destination as modified', async () => {
        const harness = createHarness([new URI('file:///workspace/occupied.IPYNB'), undefined]);
        harness.fileService.exists.mockResolvedValueOnce(true);
        harness.service.confirmOverwrite = vi.fn(async () => true);
        harness.notebookBackend.replaceFileConditional.mockResolvedValueOnce({
            ok: false,
            code: 'modified',
            message: 'destination changed'
        });
        const result = await harness.service.saveAs(harness.widget);
        expect(result).toBeUndefined();
        expect(harness.fileService.resolve).toHaveBeenCalledTimes(3);
        expect(harness.notebookBackend.replaceFileConditional).toHaveBeenCalledTimes(1);
        expect(harness.notebookBackend.replaceFileConditional).toHaveBeenCalledWith({
            uri: 'file:///workspace/occupied.ipynb',
            content: '{"cells":[]}',
            expected: { token: 'token-1' }
        });
        expect(harness.fileService.writeFile).not.toHaveBeenCalled();
        expect(harness.fileService.createFile).not.toHaveBeenCalled();
        expect(harness.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('changed before Save As could write it'));
        expect(harness.messageService.error).not.toHaveBeenCalled();
        expect(harness.fileDialogService.showSaveDialog).toHaveBeenCalledTimes(2);
        expect(harness.saveable.revert).not.toHaveBeenCalled();
        expect(harness.widget.close).not.toHaveBeenCalled();
        expect(openMock).not.toHaveBeenCalled();
        expect(harness.saveable.dirty).toBe(true);
    });

    it('warns with a bounded recovery location and re-prompts when a modified destination leaves a recovered copy', async () => {
        const harness = createHarness([new URI('file:///workspace/occupied.IPYNB'), undefined]);
        harness.fileService.exists.mockResolvedValueOnce(true);
        harness.service.confirmOverwrite = vi.fn(async () => true);
        const recoveryPath = `/workspace/${'deep/'.repeat(60)}recovered-name.ipynb`;
        harness.notebookBackend.replaceFileConditional.mockResolvedValueOnce({
            ok: false,
            code: 'modified',
            message: 'destination changed',
            recoveryPath
        });
        const result = await harness.service.saveAs(harness.widget);
        expect(result).toBeUndefined();
        expect(harness.notebookBackend.replaceFileConditional).toHaveBeenCalledTimes(1);
        expect(harness.notebookBackend.replaceFileConditional).toHaveBeenCalledWith({
            uri: 'file:///workspace/occupied.ipynb',
            content: '{"cells":[]}',
            expected: { token: 'token-1' }
        });
        expect(harness.fileService.writeFile).not.toHaveBeenCalled();
        expect(harness.fileService.createFile).not.toHaveBeenCalled();
        const warnings = harness.messageService.warn.mock.calls.map(([message]) => String(message));
        expect(warnings).toContainEqual(expect.stringContaining('changed before Save As could write it'));
        const recoveryWarning = warnings.find((message) => message.includes('recovered-name.ipynb'));
        expect(recoveryWarning).toBeDefined();
        expect(recoveryWarning!.length).toBeLessThanOrEqual(240);
        expect(recoveryWarning).toContain('...');
        expect(recoveryWarning).not.toContain(recoveryPath);
        expect(recoveryWarning!.endsWith('recovered-name.ipynb')).toBe(true);
        expect(harness.messageService.error).not.toHaveBeenCalled();
        expect(harness.fileDialogService.showSaveDialog).toHaveBeenCalledTimes(2);
        expect(harness.saveable.revert).not.toHaveBeenCalled();
        expect(harness.widget.close).not.toHaveBeenCalled();
        expect(openMock).not.toHaveBeenCalled();
        expect(harness.saveable.dirty).toBe(true);
        expect(harness.widget.isDisposed).toBe(false);
    });

    it('reports both the recovery location and the error when a non-modified overwrite failure leaves a recovered copy', async () => {
        const harness = createHarness([new URI('file:///workspace/occupied.ipynb')]);
        harness.fileService.exists.mockResolvedValueOnce(true);
        harness.service.confirmOverwrite = vi.fn(async () => true);
        harness.notebookBackend.replaceFileConditional.mockResolvedValueOnce({
            ok: false,
            code: 'permission',
            message: 'permission denied',
            recoveryPath: '/workspace/occupied.recovered.ipynb'
        });
        const result = await harness.service.saveAs(harness.widget);
        expect(result).toBeUndefined();
        expect(harness.notebookBackend.replaceFileConditional).toHaveBeenCalledTimes(1);
        expect(harness.fileService.writeFile).not.toHaveBeenCalled();
        expect(harness.fileService.createFile).not.toHaveBeenCalled();
        expect(harness.notebookBackend.createFileExclusive).not.toHaveBeenCalled();
        expect(harness.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('/workspace/occupied.recovered.ipynb'));
        expect(harness.messageService.error).toHaveBeenCalledWith(expect.stringContaining('permission denied'));
        expect(harness.fileDialogService.showSaveDialog).toHaveBeenCalledTimes(1);
        expect(harness.saveable.revert).not.toHaveBeenCalled();
        expect(harness.widget.close).not.toHaveBeenCalled();
        expect(openMock).not.toHaveBeenCalled();
        expect(harness.saveable.dirty).toBe(true);
    });

    it('fails closed without a file service write fallback when conditional overwrite is unavailable', async () => {
        const harness = createHarness([new URI('file:///workspace/occupied.ipynb')]);
        harness.fileService.exists.mockResolvedValueOnce(true);
        harness.service.confirmOverwrite = vi.fn(async () => true);
        harness.notebookBackend.replaceFileConditional = undefined as unknown as typeof harness.notebookBackend.replaceFileConditional;
        const result = await harness.service.saveAs(harness.widget);
        expect(result).toBeUndefined();
        expect(harness.fileService.resolve).toHaveBeenCalledTimes(3);
        expect(harness.saveable.serialize).toHaveBeenCalledTimes(1);
        expect(harness.fileService.writeFile).not.toHaveBeenCalled();
        expect(harness.fileService.createFile).not.toHaveBeenCalled();
        expect(harness.notebookBackend.createFileExclusive).not.toHaveBeenCalled();
        expect(harness.saveable.revert).not.toHaveBeenCalled();
        expect(harness.widget.close).not.toHaveBeenCalled();
        expect(openMock).not.toHaveBeenCalled();
        expect(harness.saveable.dirty).toBe(true);
        expect(harness.messageService.error).toHaveBeenCalledWith(
            expect.stringContaining('Conditional notebook overwrite is unavailable.')
        );
    });

    it('leaves the destination and source untouched when overwrite or destination selection is cancelled', async () => {
        const cancelledOverwrite = createHarness([new URI('file:///workspace/occupied.ipynb'), undefined]);
        cancelledOverwrite.fileService.exists.mockResolvedValueOnce(true);
        cancelledOverwrite.service.confirmOverwrite = vi.fn(async () => false);
        const cancelledResult = await cancelledOverwrite.service.saveAs(cancelledOverwrite.widget);
        expect(cancelledResult).toBeUndefined();
        expect(cancelledOverwrite.fileService.resolve).toHaveBeenCalledTimes(1);
        expect(cancelledOverwrite.service.confirmOverwrite).toHaveBeenCalledTimes(1);
        expect(cancelledOverwrite.saveable.serialize).not.toHaveBeenCalled();
        expect(cancelledOverwrite.notebookBackend.replaceFileConditional).not.toHaveBeenCalled();
        expect(cancelledOverwrite.notebookBackend.createFileExclusive).not.toHaveBeenCalled();
        expect(cancelledOverwrite.fileService.writeFile).not.toHaveBeenCalled();
        expect(cancelledOverwrite.fileService.createFile).not.toHaveBeenCalled();
        expect(cancelledOverwrite.saveable.revert).not.toHaveBeenCalled();
        expect(cancelledOverwrite.widget.close).not.toHaveBeenCalled();
        expect(openMock).not.toHaveBeenCalled();
        expect(cancelledOverwrite.saveable.dirty).toBe(true);
        expect(cancelledOverwrite.messageService.error).not.toHaveBeenCalled();

        const cancelledDialog = createHarness([undefined]);
        const dialogResult = await cancelledDialog.service.saveAs(cancelledDialog.widget);
        expect(dialogResult).toBeUndefined();
        expect(cancelledDialog.fileService.exists).not.toHaveBeenCalled();
        expect(cancelledDialog.fileService.resolve).not.toHaveBeenCalled();
        expect(cancelledDialog.notebookBackend.replaceFileConditional).not.toHaveBeenCalled();
        expect(cancelledDialog.notebookBackend.createFileExclusive).not.toHaveBeenCalled();
        expect(cancelledDialog.fileService.writeFile).not.toHaveBeenCalled();
        expect(cancelledDialog.fileService.createFile).not.toHaveBeenCalled();
        expect(cancelledDialog.saveable.revert).not.toHaveBeenCalled();
        expect(cancelledDialog.widget.close).not.toHaveBeenCalled();
        expect(openMock).not.toHaveBeenCalled();
        expect(cancelledDialog.saveable.dirty).toBe(true);
    });

    it('fails safely without writing when exclusive creation is unavailable or the source revision is missing', async () => {
        const unavailable = createHarness([new URI('file:///workspace/occupied.ipynb')]);
        unavailable.notebookBackend.createFileExclusive = undefined as unknown as typeof unavailable.notebookBackend.createFileExclusive;
        const unavailableResult = await unavailable.service.saveAs(unavailable.widget);
        expect(unavailableResult).toBeUndefined();
        expect(unavailable.fileService.createFile).not.toHaveBeenCalled();
        expect(unavailable.fileService.writeFile).not.toHaveBeenCalled();
        expect(unavailable.saveable.revert).not.toHaveBeenCalled();
        expect(unavailable.widget.close).not.toHaveBeenCalled();
        expect(openMock).not.toHaveBeenCalled();
        expect(unavailable.messageService.error).toHaveBeenCalledWith(
            expect.stringContaining('Exclusive notebook creation is unavailable')
        );

        const untracked = createHarness([new URI('file:///workspace/occupied.ipynb')], { revision: undefined });
        const untrackedResult = await untracked.service.saveAs(untracked.widget);
        expect(untrackedResult).toBeUndefined();
        expect(untracked.saveable.serialize).not.toHaveBeenCalled();
        expect(untracked.notebookBackend.createFileExclusive).not.toHaveBeenCalled();
        expect(untracked.fileService.writeFile).not.toHaveBeenCalled();
        expect(untracked.messageService.error).toHaveBeenCalledWith(expect.stringContaining('changes could not be tracked'));
    });

    it('re-prompts on an exclusive creation race and preserves the competing file', async () => {
        const harness = createHarness([new URI('file:///workspace/untitled'), undefined]);
        harness.notebookBackend.createFileExclusive.mockResolvedValueOnce({ ok: false, code: 'exists' });
        const result = await harness.service.saveAs(harness.widget);
        expect(result).toBeUndefined();
        expect(harness.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('untitled.ipynb'));
        expect(harness.fileDialogService.showSaveDialog).toHaveBeenCalledTimes(2);
        expect(harness.saveable.revert).not.toHaveBeenCalled();
        expect(openMock).not.toHaveBeenCalled();

        const failure = createHarness([new URI('file:///workspace/blocked.ipynb')]);
        failure.notebookBackend.createFileExclusive.mockResolvedValueOnce({
            ok: false,
            code: 'permission',
            message: 'permission denied'
        });
        const failed = await failure.service.saveAs(failure.widget);
        expect(failed).toBeUndefined();
        expect(failure.messageService.error).toHaveBeenCalledWith(expect.stringContaining('permission denied'));
        expect(failure.saveable.revert).not.toHaveBeenCalled();
    });

    it('keeps edits made during delayed serialization without writing a stale snapshot, then retries with the latest content', async () => {
        const harness = createHarness([new URI('file:///workspace/probe.ipynb'), new URI('file:///workspace/probe-retry.ipynb')]);
        const gate = createDeferred<BinaryBuffer>();
        harness.saveable.serialize
            .mockReturnValueOnce(gate.promise)
            .mockResolvedValueOnce(BinaryBuffer.fromString('{"cells":[{"source":"latest edit"}]}'));
        const pending = harness.service.saveAs(harness.widget);
        await vi.waitFor(() => expect(harness.saveable.serialize).toHaveBeenCalledTimes(1));
        harness.model.contentRevision = (harness.model.contentRevision ?? 0) + 1;
        gate.resolve(BinaryBuffer.fromString('{"cells":[]}'));
        const result = await pending;
        expect(result).toBeUndefined();
        expect(harness.notebookBackend.createFileExclusive).not.toHaveBeenCalled();
        expect(harness.saveable.revert).not.toHaveBeenCalled();
        expect(harness.widget.close).not.toHaveBeenCalled();
        expect(openMock).not.toHaveBeenCalled();
        expect(harness.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('changed during Save As'));

        const retried = await harness.service.saveAs(harness.widget);
        expect(retried?.toString()).toBe('file:///workspace/probe-retry.ipynb');
        expect(harness.notebookBackend.createFileExclusive).toHaveBeenCalledWith({
            uri: 'file:///workspace/probe-retry.ipynb',
            content: '{"cells":[{"source":"latest edit"}]}'
        });
        expect(harness.saveable.revert).toHaveBeenCalledWith({ soft: true });
        expect(harness.widget.close).toHaveBeenCalledTimes(1);
    });

    it('aborts delayed serialization without writing after the source closes, and fails safe for unknown revision', async () => {
        const harness = createHarness([new URI('file:///workspace/probe.ipynb')]);
        const gate = createDeferred<BinaryBuffer>();
        harness.saveable.serialize.mockReturnValueOnce(gate.promise);
        const pending = harness.service.saveAs(harness.widget);
        await vi.waitFor(() => expect(harness.saveable.serialize).toHaveBeenCalledTimes(1));
        harness.widget.isDisposed = true;
        gate.resolve(BinaryBuffer.fromString('{"cells":[]}'));
        const result = await pending;
        expect(result).toBeUndefined();
        expect(harness.notebookBackend.createFileExclusive).not.toHaveBeenCalled();
        expect(harness.saveable.revert).not.toHaveBeenCalled();
        expect(openMock).not.toHaveBeenCalled();
        expect(harness.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('closed during Save As'));
    });

    it('retains the edited notebook when edits arrive while the write acknowledgement is delayed', async () => {
        const harness = createHarness([new URI('file:///workspace/probe.ipynb')]);
        const gate = createDeferred<{ ok: boolean }>();
        harness.notebookBackend.createFileExclusive.mockReturnValueOnce(gate.promise);
        const pending = harness.service.saveAs(harness.widget);
        await vi.waitFor(() => expect(harness.notebookBackend.createFileExclusive).toHaveBeenCalledTimes(1));
        // Any content, cell insertion/removal or execution-output revision bump
        // must retain the source instead of reverting or replacing the tab.
        harness.model.contentRevision = (harness.model.contentRevision ?? 0) + 1;
        gate.resolve({ ok: true });
        const result = await pending;
        expect(result?.toString()).toBe('file:///workspace/probe.ipynb');
        expect(harness.notebookBackend.createFileExclusive).toHaveBeenCalledTimes(1);
        expect(harness.saveable.revert).not.toHaveBeenCalled();
        expect(harness.widget.close).not.toHaveBeenCalled();
        expect(openMock).not.toHaveBeenCalled();
        expect(harness.saveable.dirty).toBe(true);
        expect(harness.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('newer edits'));
        expect(harness.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('/workspace/probe.ipynb'));
    });

    it('retains the source when the model or URI identity changes during a delayed write', async () => {
        const harness = createHarness([new URI('file:///workspace/probe.ipynb')]);
        const gate = createDeferred<{ ok: boolean }>();
        harness.notebookBackend.createFileExclusive.mockReturnValueOnce(gate.promise);
        const pending = harness.service.saveAs(harness.widget);
        await vi.waitFor(() => expect(harness.notebookBackend.createFileExclusive).toHaveBeenCalledTimes(1));
        Object.assign(harness.widget, { model: { contentRevision: 7, uri: harness.sourceUri } });
        gate.resolve({ ok: true });
        const result = await pending;
        expect(result?.toString()).toBe('file:///workspace/probe.ipynb');
        expect(harness.saveable.revert).not.toHaveBeenCalled();
        expect(harness.widget.close).not.toHaveBeenCalled();
        expect(openMock).not.toHaveBeenCalled();
        expect(harness.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('/workspace/probe.ipynb'));
    });

    it('retains edits that arrive while the saved target is being opened, without closing the source', async () => {
        const harness = createHarness([new URI('file:///workspace/probe.ipynb')]);
        const openGate = createDeferred<undefined>();
        openMock.mockReturnValueOnce(openGate.promise);
        const pending = harness.service.saveAs(harness.widget);
        await vi.waitFor(() => expect(openMock).toHaveBeenCalledTimes(1));
        harness.model.contentRevision = (harness.model.contentRevision ?? 0) + 1;
        openGate.resolve(undefined);
        const result = await pending;
        expect(result?.toString()).toBe('file:///workspace/probe.ipynb');
        expect(harness.saveable.revert).not.toHaveBeenCalled();
        expect(harness.widget.close).not.toHaveBeenCalled();
        expect(harness.saveable.dirty).toBe(true);
        expect(harness.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('newer edits'));
        expect(harness.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('/workspace/probe.ipynb'));
    });

    it('does not resurrect a closed source and reports the saved snapshot destination', async () => {
        const harness = createHarness([new URI('file:///workspace/probe.ipynb')]);
        const gate = createDeferred<{ ok: boolean }>();
        harness.notebookBackend.createFileExclusive.mockReturnValueOnce(gate.promise);
        const pending = harness.service.saveAs(harness.widget);
        await vi.waitFor(() => expect(harness.notebookBackend.createFileExclusive).toHaveBeenCalledTimes(1));
        harness.widget.isDisposed = true;
        gate.resolve({ ok: true });
        await pending;
        expect(harness.saveable.revert).not.toHaveBeenCalled();
        expect(harness.widget.close).not.toHaveBeenCalled();
        expect(openMock).not.toHaveBeenCalled();
        expect(harness.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('source notebook was closed'));
        expect(harness.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('/workspace/probe.ipynb'));
    });

    it('keeps the source open if an edit arrives while soft revert is pending', async () => {
        const harness = createHarness([new URI('file:///workspace/probe.ipynb')]);
        const revertGate = createDeferred<void>();
        harness.saveable.revert.mockImplementationOnce(async () => {
            await revertGate.promise;
            harness.saveable.dirty = true;
        });
        const pending = harness.service.saveAs(harness.widget);
        await vi.waitFor(() => expect(harness.saveable.revert).toHaveBeenCalledTimes(1));
        revertGate.resolve();
        const result = await pending;
        expect(result?.toString()).toBe('file:///workspace/probe.ipynb');
        expect(harness.widget.close).not.toHaveBeenCalled();
        expect(harness.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('newer edits'));
        expect(harness.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('/workspace/probe.ipynb'));
    });

    it('keeps the source notebook usable when reopening the saved file fails', async () => {
        const harness = createHarness([new URI('file:///workspace/probe.ipynb')]);
        openMock.mockRejectedValueOnce(new Error('no opener'));
        const result = await harness.service.saveAs(harness.widget);
        expect(result?.toString()).toBe('file:///workspace/probe.ipynb');
        expect(harness.saveable.revert).not.toHaveBeenCalled();
        expect(harness.widget.close).not.toHaveBeenCalled();
        expect(harness.messageService.error).toHaveBeenCalledWith(expect.stringContaining('current notebook remains unchanged'));
    });

    it('delegates saving over the source URI to the normal Save path', async () => {
        const harness = createHarness([new URI('file:///workspace/note.ipynb')]);
        Object.assign(harness.widget, {
            getResourceUri: () => new URI('file:///workspace/note.ipynb')
        });
        await harness.service.saveAs(harness.widget);
        expect(harness.saveable.save).toHaveBeenCalledTimes(1);
        expect(harness.fileDialogService.showSaveDialog).toHaveBeenCalledTimes(1);
        expect(harness.notebookBackend.createFileExclusive).not.toHaveBeenCalled();
    });
});
