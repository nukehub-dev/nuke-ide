// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { describe, expect, it, vi } from 'vitest';
import { URI } from '@theia/core/lib/common';
import type { PythonTargetRef } from 'nuke-core/lib/common/python-target-protocol';
import { NOTEBOOK_VIEW_TYPE } from '../../common/nuke-notebook-protocol';
import { NativeNotebookKernel, nativeNotebookKernelId } from './native-notebook-kernel';
import type { NativeNotebookKernelHost } from './native-notebook-kernel';

const TARGET: PythonTargetRef = {
    id: 'conda:nuke',
    kind: 'conda',
    displayName: 'nuke',
    displayPath: '/opt/conda/envs/nuke/bin/python',
    pythonVersion: '3.13.1',
    revision: 'rev-1'
};

function createHost(): NativeNotebookKernelHost & {
    executeCellsFromKernel: ReturnType<typeof vi.fn>;
    cancelCellsFromKernel: ReturnType<typeof vi.fn>;
    failExecutionRequest: ReturnType<typeof vi.fn>;
} {
    return {
        executeCellsFromKernel: vi.fn(async () => undefined),
        cancelCellsFromKernel: vi.fn(async () => undefined),
        failExecutionRequest: vi.fn(async () => undefined)
    };
}

describe('NativeNotebookKernel', () => {
    it('exposes target-based stable identity, capabilities and empty preload lists', () => {
        const host = createHost();
        const kernel = new NativeNotebookKernel(TARGET, host, { detail: TARGET.displayPath });
        expect(kernel.id).toBe(nativeNotebookKernelId(TARGET));
        expect(kernel.id).toBe('nuke-notebook.python.conda:nuke.rev-1');
        expect(kernel.extensionId).toBe('nuke-notebook');
        expect(kernel.viewType).toBe(NOTEBOOK_VIEW_TYPE);
        expect(kernel.targetId).toBe(TARGET.id);
        expect(kernel.targetRevision).toBe(TARGET.revision);
        expect(kernel.label).toBe('nuke');
        expect(kernel.description).toBe('Python 3.13.1');
        expect(kernel.detail).toBe('/opt/conda/envs/nuke/bin/python');
        expect(kernel.supportedLanguages).toEqual(['python', 'py']);
        expect(kernel.implementsInterrupt).toBe(true);
        expect(kernel.implementsExecutionOrder).toBe(true);
        expect(kernel.preloadUris).toEqual([]);
        expect(kernel.preloadProvides).toEqual([]);
        expect(kernel.localResourceRoot).toBeInstanceOf(URI);
        expect(kernel.localResourceRoot.scheme).toBe('file');

        const other = new NativeNotebookKernel({ ...TARGET, revision: 'rev-2' }, host);
        const third = new NativeNotebookKernel({ ...TARGET, id: 'venv:other', revision: 'rev-2' }, host);
        expect(new Set([kernel.handle, other.handle, third.handle]).size).toBe(3);
        expect(other.id).not.toBe(kernel.id);
        expect(other.detail).toBeUndefined();
        kernel.dispose();
        other.dispose();
        third.dispose();
    });

    it('formats description when a target has no version or already-prefixed version', () => {
        const host = createHost();
        const noVersion = new NativeNotebookKernel({ ...TARGET, pythonVersion: undefined }, host);
        expect(noVersion.description).toBe('Python');
        const prefixed = new NativeNotebookKernel({ ...TARGET, pythonVersion: 'Python 3.12' }, host);
        expect(prefixed.description).toBe('Python 3.12');
        noVersion.dispose();
        prefixed.dispose();
    });

    it('fires identity change events only when fields change', () => {
        const kernel = new NativeNotebookKernel(TARGET, createHost());
        const changes: unknown[] = [];
        kernel.onDidChange((change) => changes.push(change));
        kernel.updateIdentity({ detail: '/new/path', label: 'nuke' });
        expect(changes).toEqual([{ detail: true }]);
        expect(kernel.detail).toBe('/new/path');
        kernel.updateIdentity({ detail: '/new/path' });
        expect(changes).toHaveLength(1);
        kernel.updateIdentity({ detail: null });
        expect(changes).toEqual([{ detail: true }, { detail: true }]);
        expect(kernel.detail).toBeUndefined();
        kernel.dispose();
    });

    it('delegates execution and cancellation to the session host with handle copies', async () => {
        const host = createHost();
        const kernel = new NativeNotebookKernel(TARGET, host);
        const uri = new URI('file:///workspace/demo.ipynb');
        const handles = [1, 2, 3];
        await kernel.executeNotebookCellsRequest(uri, handles);
        expect(host.executeCellsFromKernel).toHaveBeenCalledTimes(1);
        expect(host.executeCellsFromKernel.mock.calls[0][0]).toBe(uri);
        expect(host.executeCellsFromKernel.mock.calls[0][1]).toEqual([1, 2, 3]);
        expect(host.executeCellsFromKernel.mock.calls[0][1]).not.toBe(handles);
        expect(host.executeCellsFromKernel.mock.calls[0][2]).toBe(kernel);

        await kernel.cancelNotebookCellExecution(uri, handles);
        expect(host.cancelCellsFromKernel).toHaveBeenCalledWith(uri, [1, 2, 3], kernel);
        kernel.dispose();
    });

    it('catches host failures and completes pending cells through failExecutionRequest', async () => {
        const host = createHost();
        const failure = new Error('boom');
        host.executeCellsFromKernel.mockRejectedValue(failure);
        const kernel = new NativeNotebookKernel(TARGET, host);
        const uri = new URI('file:///workspace/demo.ipynb');
        await expect(kernel.executeNotebookCellsRequest(uri, [4, 5])).resolves.toBeUndefined();
        expect(host.failExecutionRequest).toHaveBeenCalledWith(uri, [4, 5], failure);

        host.cancelCellsFromKernel.mockRejectedValue(new Error('cancel boom'));
        await expect(kernel.cancelNotebookCellExecution(uri, [4, 5])).resolves.toBeUndefined();
        kernel.dispose();
    });

    it('stops delegating after disposal', async () => {
        const host = createHost();
        const kernel = new NativeNotebookKernel(TARGET, host);
        kernel.dispose();
        kernel.dispose();
        await kernel.executeNotebookCellsRequest(new URI('file:///a.ipynb'), [1]);
        await kernel.cancelNotebookCellExecution(new URI('file:///a.ipynb'), [1]);
        expect(host.executeCellsFromKernel).not.toHaveBeenCalled();
        expect(host.cancelCellsFromKernel).not.toHaveBeenCalled();
        kernel.updateIdentity({ label: 'ignored' });
    });
});
