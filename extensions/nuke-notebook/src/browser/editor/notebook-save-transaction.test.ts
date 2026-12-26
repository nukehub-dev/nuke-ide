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

import { describe, expect, it } from 'vitest';
import { captureNotebookSnapshot, NotebookSaveCoordinator } from './notebook-save-transaction';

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

interface TestSnapshot {
    revision: number;
    cells: Array<{ source: string; outputs?: Array<{ mime: string; data: Uint8Array }> }>;
}

function snapshot(revision: number, source = `print(${revision})`): TestSnapshot {
    return {
        revision,
        cells: [{ source, outputs: [{ mime: 'text/plain', data: new Uint8Array([revision, 0, 1]) }] }]
    };
}

describe('captureNotebookSnapshot', () => {
    it('deep clones nested objects, arrays and binary buffers without sharing state', () => {
        const source = snapshot(1);
        const captured = captureNotebookSnapshot(source);
        source.cells[0].source = 'mutated';
        source.cells[0].outputs![0].data[0] = 99;
        source.cells.push({ source: 'added' });
        expect(captured.cells).toHaveLength(1);
        expect(captured.cells[0].source).toBe('print(1)');
        expect(Array.from(captured.cells[0].outputs![0].data)).toEqual([1, 0, 1]);
    });

    it('uses the provided clone callback for opaque binary outputs', () => {
        const binary = { bytes: new Uint8Array([1, 2, 3]), id: 'binary-1' };
        let cloneCalls = 0;
        const captured = captureNotebookSnapshot({ cells: [{ outputs: [binary] }] }, (value) => {
            cloneCalls += 1;
            return JSON.parse(JSON.stringify(value, (_key, entry) => (entry instanceof Uint8Array ? Array.from(entry) : entry)));
        });
        expect(cloneCalls).toBe(1);
        binary.bytes[0] = 9;
        expect(captured).toEqual({ cells: [{ outputs: [{ bytes: [1, 2, 3], id: 'binary-1' }] }] });
    });

    it('returns a failed result when snapshot capture throws', async () => {
        const coordinator = new NotebookSaveCoordinator<TestSnapshot>();
        const result = await coordinator.save({
            uri: 'file:///workspace/a.ipynb',
            revision: 1,
            snapshot: snapshot(1),
            cloneSnapshot: () => {
                throw new Error('cannot clone');
            },
            persist: async () => undefined
        });
        expect(result.status).toBe('failed');
        expect((result.error as Error).message).toBe('cannot clone');
    });
});

describe('NotebookSaveCoordinator', () => {
    it('saves a first document and reports saved only after persistence resolves', async () => {
        const coordinator = new NotebookSaveCoordinator<TestSnapshot>();
        const gate = deferred();
        const writes: TestSnapshot[] = [];
        let settled = false;
        const promise = coordinator.save({
            uri: 'file:///workspace/a.ipynb',
            revision: 1,
            snapshot: snapshot(1),
            persist: async (value) => {
                await gate.promise;
                writes.push(value);
            }
        });
        expect(coordinator.isSaving('file:///workspace/a.ipynb')).toBe(true);
        promise.then(() => {
            settled = true;
        });
        await Promise.resolve();
        expect(settled).toBe(false);
        expect(writes).toHaveLength(0);
        gate.resolve();
        await expect(promise).resolves.toEqual({ status: 'saved' });
        expect(writes).toHaveLength(1);
        expect(settled).toBe(true);
        expect(coordinator.isSaving('file:///workspace/a.ipynb')).toBe(false);
    });

    it('supports repeated saves with outputs while keeping snapshots immutable', async () => {
        const coordinator = new NotebookSaveCoordinator<TestSnapshot>();
        const storage = new Map<string, TestSnapshot>();
        const save = (value: TestSnapshot) =>
            coordinator.save({
                uri: 'file:///workspace/a.ipynb',
                revision: value.revision,
                snapshot: value,
                persist: async (captured) => {
                    storage.set('a', captureNotebookSnapshot(captured));
                }
            });
        const first = snapshot(1);
        await expect(save(first)).resolves.toEqual({ status: 'saved' });
        const second = snapshot(2, 'print(2)');
        second.cells[0].outputs!.push({ mime: 'text/html', data: new Uint8Array([60, 104, 49, 62]) });
        await expect(save(second)).resolves.toEqual({ status: 'saved' });
        second.cells[0].outputs![0].data[0] = 42;
        expect(storage.get('a')!.cells[0].outputs).toHaveLength(2);
        expect(storage.get('a')!.cells[0].outputs![0].data[0]).toBe(2);
        expect(storage.get('a')!.cells[0].outputs![1].data[0]).toBe(60);
    });

    it('serializes concurrent saves for the same destination and ignores stale completions', async () => {
        const coordinator = new NotebookSaveCoordinator<TestSnapshot>();
        const order: string[] = [];
        const gates = [deferred(), deferred()];
        let active = 0;
        let maxActive = 0;
        const uri = 'file:///workspace/a.ipynb';
        const first = coordinator.save({
            uri,
            revision: 1,
            snapshot: snapshot(1),
            getCurrentRevision: () => 2,
            persist: async () => {
                active += 1;
                maxActive = Math.max(maxActive, active);
                order.push('start-1');
                await gates[0].promise;
                order.push('end-1');
                active -= 1;
            }
        });
        const second = coordinator.save({
            uri,
            revision: 2,
            snapshot: snapshot(2),
            getCurrentRevision: () => 2,
            persist: async () => {
                active += 1;
                maxActive = Math.max(maxActive, active);
                order.push('start-2');
                await gates[1].promise;
                order.push('end-2');
                active -= 1;
            }
        });
        await Promise.resolve();
        expect(order).toEqual(['start-1']);
        gates[0].resolve();
        await expect(first).resolves.toEqual({ status: 'superseded' });
        await Promise.resolve();
        await Promise.resolve();
        expect(order).toEqual(['start-1', 'end-1', 'start-2']);
        gates[1].resolve();
        await expect(second).resolves.toEqual({ status: 'saved' });
        expect(order).toEqual(['start-1', 'end-1', 'start-2', 'end-2']);
        expect(maxActive).toBe(1);
    });

    it('serializes saves independently for different destinations', async () => {
        const coordinator = new NotebookSaveCoordinator<TestSnapshot>();
        const firstGate = deferred();
        const order: string[] = [];
        const first = coordinator.save({
            uri: 'file:///workspace/a.ipynb',
            revision: 1,
            snapshot: snapshot(1),
            persist: async () => {
                order.push('a-start');
                await firstGate.promise;
                order.push('a-end');
            }
        });
        const second = coordinator.save({
            uri: 'file:///workspace/b.ipynb',
            revision: 1,
            snapshot: snapshot(1),
            persist: async () => {
                order.push('b');
            }
        });
        await expect(second).resolves.toEqual({ status: 'saved' });
        expect(order).toEqual(['a-start', 'b']);
        firstGate.resolve();
        await expect(first).resolves.toEqual({ status: 'saved' });
        expect(order).toEqual(['a-start', 'b', 'a-end']);
    });

    it('leaves storage untouched after serialize/write failure and allows retry', async () => {
        const coordinator = new NotebookSaveCoordinator<TestSnapshot>();
        const storage = new Map<string, string>();
        storage.set('file:///workspace/a.ipynb', 'original bytes');
        let attempts = 0;
        const persist = async (value: TestSnapshot) => {
            attempts += 1;
            if (attempts === 1) {
                throw new Error('disk full');
            }
            storage.set('file:///workspace/a.ipynb', JSON.stringify(value));
        };
        const failure = await coordinator.save({
            uri: 'file:///workspace/a.ipynb',
            revision: 1,
            snapshot: snapshot(1),
            persist: async (value) => {
                throw new Error(`serialize failed before write: ${value.revision}`);
            }
        });
        expect(failure.status).toBe('failed');
        expect(storage.get('file:///workspace/a.ipynb')).toBe('original bytes');

        const writeFailure = await coordinator.save({
            uri: 'file:///workspace/a.ipynb',
            revision: 1,
            snapshot: snapshot(1),
            persist
        });
        expect(writeFailure.status).toBe('failed');
        expect((writeFailure.error as Error).message).toBe('disk full');
        expect(storage.get('file:///workspace/a.ipynb')).toBe('original bytes');

        await expect(
            coordinator.save({
                uri: 'file:///workspace/a.ipynb',
                revision: 1,
                snapshot: snapshot(1),
                persist
            })
        ).resolves.toEqual({ status: 'saved' });
        expect(attempts).toBe(2);
        expect(JSON.parse(storage.get('file:///workspace/a.ipynb')!).revision).toBe(1);
    });

    it('keeps dirty state and newer edits pending when revision changes during a write', async () => {
        const coordinator = new NotebookSaveCoordinator<TestSnapshot>();
        const state = { revision: 1, dirty: true, content: 'v1' };
        const gate = deferred();
        const written: string[] = [];
        const first = coordinator.save({
            uri: 'file:///workspace/a.ipynb',
            revision: 1,
            snapshot: snapshot(1, state.content),
            getCurrentRevision: () => state.revision,
            persist: async (value) => {
                written.push(value.cells[0].source);
                await gate.promise;
            }
        });
        state.revision = 2;
        state.content = 'v2';
        state.dirty = true;
        gate.resolve();
        await expect(first).resolves.toEqual({ status: 'superseded' });
        expect(state.dirty).toBe(true);
        expect(written).toEqual(['v1']);

        let pending: TestSnapshot | undefined;
        const second = coordinator.save({
            uri: 'file:///workspace/a.ipynb',
            revision: state.revision,
            snapshot: snapshot(state.revision, state.content),
            getCurrentRevision: () => state.revision,
            persist: async (value) => {
                pending = value;
                state.dirty = false;
            }
        });
        await expect(second).resolves.toEqual({ status: 'saved' });
        expect(pending?.cells[0].source).toBe('v2');
        expect(state.dirty).toBe(false);
    });

    it('ignores a stale async completion from an older save after a newer save', async () => {
        const coordinator = new NotebookSaveCoordinator<TestSnapshot>();
        const firstGate = deferred();
        const events: string[] = [];
        let revision = 1;
        const first = coordinator.save({
            uri: 'file:///workspace/a.ipynb',
            revision: 1,
            snapshot: snapshot(1),
            getCurrentRevision: () => revision,
            persist: async () => {
                await firstGate.promise;
                events.push('first-written');
            }
        });
        revision = 2;
        const second = coordinator.save({
            uri: 'file:///workspace/a.ipynb',
            revision: 2,
            snapshot: snapshot(2),
            getCurrentRevision: () => revision,
            persist: async () => {
                events.push('second-written');
            }
        });
        firstGate.resolve();
        await expect(first).resolves.toEqual({ status: 'superseded' });
        await expect(second).resolves.toEqual({ status: 'saved' });
        expect(events).toEqual(['first-written', 'second-written']);
    });

    it('detects external conflicts before writing and leaves bytes unchanged', async () => {
        const coordinator = new NotebookSaveCoordinator<TestSnapshot>();
        let persistCalls = 0;
        const result = await coordinator.save({
            uri: 'file:///workspace/a.ipynb',
            revision: 1,
            snapshot: snapshot(1),
            expectedVersion: 'etag-1',
            currentVersion: async () => 'etag-2',
            persist: async () => {
                persistCalls += 1;
            }
        });
        expect(result.status).toBe('conflict');
        expect(persistCalls).toBe(0);
        expect((result.error as Error).message).toContain('expected version etag-1');
    });

    it('accepts literal currentVersion and maps FILE_MODIFIED_SINCE rejections to conflict', async () => {
        const coordinator = new NotebookSaveCoordinator<TestSnapshot>();
        const literal = await coordinator.save({
            uri: 'file:///workspace/a.ipynb',
            revision: 1,
            snapshot: snapshot(1),
            expectedVersion: 'v1',
            currentVersion: 'v1',
            persist: async () => undefined
        });
        expect(literal).toEqual({ status: 'saved' });

        const modified = Object.assign(new Error('File Modified Since'), { fileOperationResult: 3 });
        const conflict = await coordinator.save({
            uri: 'file:///workspace/a.ipynb',
            revision: 2,
            snapshot: snapshot(2),
            expectedVersion: 'v1',
            currentVersion: 'v1',
            persist: async () => {
                throw modified;
            }
        });
        expect(conflict.status).toBe('conflict');
        expect(conflict.error).toBe(modified);
    });

    it('leaves original bytes intact when Save As is cancelled or persistence rejects', async () => {
        const coordinator = new NotebookSaveCoordinator<TestSnapshot>();
        const storage = new Map<string, string>([
            ['file:///workspace/original.ipynb', 'original bytes'],
            ['file:///workspace/copy.ipynb', 'existing target bytes']
        ]);
        const result = await coordinator.save({
            uri: 'file:///workspace/copy.ipynb',
            revision: 3,
            snapshot: snapshot(3),
            persist: async () => {
                throw new Error('Save As cancelled');
            }
        });
        expect(result.status).toBe('failed');
        expect(storage.get('file:///workspace/original.ipynb')).toBe('original bytes');
        expect(storage.get('file:///workspace/copy.ipynb')).toBe('existing target bytes');

        await expect(
            coordinator.save({
                uri: 'file:///workspace/copy.ipynb',
                revision: 3,
                snapshot: snapshot(3),
                persist: async (value) => {
                    storage.set('file:///workspace/copy.ipynb', value.cells[0].source);
                }
            })
        ).resolves.toEqual({ status: 'saved' });
        expect(storage.get('file:///workspace/original.ipynb')).toBe('original bytes');
        expect(storage.get('file:///workspace/copy.ipynb')).toBe('print(3)');
    });

    it('tracks in-flight chains and waitForIdle resolves after queued writes finish', async () => {
        const coordinator = new NotebookSaveCoordinator<TestSnapshot>();
        const gate = deferred();
        const savePromise = coordinator.save({
            uri: 'file:///workspace/a.ipynb',
            revision: 1,
            snapshot: snapshot(1),
            persist: async () => {
                await gate.promise;
            }
        });
        expect(coordinator.isSaving('file:///workspace/a.ipynb')).toBe(true);
        expect(coordinator.isSaving('file:///workspace/b.ipynb')).toBe(false);
        let idle = false;
        const idlePromise = coordinator.waitForIdle('file:///workspace/a.ipynb').then(() => {
            idle = true;
        });
        await Promise.resolve();
        expect(idle).toBe(false);
        gate.resolve();
        await savePromise;
        await idlePromise;
        expect(idle).toBe(true);
        expect(coordinator.isSaving('file:///workspace/a.ipynb')).toBe(false);
    });
});
