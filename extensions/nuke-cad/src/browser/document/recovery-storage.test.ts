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
import {
    IndexedDbRecoveryStorage,
    InMemoryRecoveryStorage,
    OrderedRecoveryStorage,
    type RecoveryStorageEntry,
    type RecoveryStorageProbe
} from './recovery-storage';

function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

describe('ordered recovery storage (in-memory adapter)', () => {
    it('partitions records by workspace and supports put/get/list/delete/clear', async () => {
        const storage = new InMemoryRecoveryStorage();
        expect(await storage.probe()).toEqual({ available: true, status: 'available' });
        const a = await storage.put('ws-a', 'key-1', { value: 'a' });
        const b = await storage.put('ws-b', 'key-1', { value: 'b' });
        expect(a.ok && b.ok).toBe(true);
        const listedA = await storage.list('ws-a');
        const listedB = await storage.list('ws-b');
        expect(listedA.entries).toEqual([{ key: 'key-1', workspaceId: 'ws-a', value: { value: 'a' } }]);
        expect(listedB.entries).toEqual([{ key: 'key-1', workspaceId: 'ws-b', value: { value: 'b' } }]);
        expect((await storage.get('ws-a', 'key-1')).value).toEqual({ value: 'a' });
        expect((await storage.get('ws-a', 'missing')).value).toBeUndefined();

        expect((await storage.delete('ws-a', 'key-1')).ok).toBe(true);
        expect((await storage.list('ws-a')).entries).toEqual([]);
        expect((await storage.list('ws-b')).entries).toHaveLength(1);
        expect((await storage.clearWorkspace('ws-b')).ok).toBe(true);
        expect((await storage.list('ws-b')).entries).toEqual([]);
    });

    it('serializes per-key writes so the latest write wins', async () => {
        const storage = new InMemoryRecoveryStorage();
        const first = storage.put('ws', 'key', { value: 1 });
        const second = storage.put('ws', 'key', { value: 2 });
        const third = storage.put('ws', 'key', { value: 3 });
        expect((await first).ok && (await second).ok && (await third).ok).toBe(true);
        expect((await storage.get('ws', 'key')).value).toEqual({ value: 3 });
    });

    it('handles a delayed write arriving after delete via tombstone invalidation', async () => {
        const gate = deferred();
        let started = false;
        const storage = new InMemoryRecoveryStorage({
            writeDelay: async () => {
                started = true;
                await gate.promise;
            }
        });
        const putPromise = storage.put('ws', 'key', { value: 'delayed' });
        while (!started) {
            await Promise.resolve();
        }
        const deleted = await storage.delete('ws', 'key');
        expect(deleted.ok).toBe(true);
        gate.resolve();
        const putResult = await putPromise;
        expect(putResult.ok).toBe(false);
        expect(putResult.stale).toBe(true);
        expect((await storage.list('ws')).entries).toEqual([]);

        // A delayed write that started before clearWorkspace also cannot resurrect.
        const gate2 = deferred();
        let started2 = false;
        storage.memoryBackend.setWriteDelay(async () => {
            started2 = true;
            await gate2.promise;
        });
        const put2 = storage.put('ws', 'key-2', { value: 'delayed-2' });
        while (!started2) {
            await Promise.resolve();
        }
        expect((await storage.clearWorkspace('ws')).ok).toBe(true);
        gate2.resolve();
        const put2Result = await put2;
        expect(put2Result.ok).toBe(false);
        expect(put2Result.stale).toBe(true);
        expect((await storage.list('ws')).entries).toEqual([]);
    });

    it('reports unavailable, blocked, and quota statuses gracefully and recovers when cleared', async () => {
        const storage = new InMemoryRecoveryStorage({ unavailable: true, unavailableReason: 'No profile storage' });
        expect(await storage.probe()).toEqual({ available: false, status: 'unavailable', reason: 'No profile storage' });
        expect((await storage.put('ws', 'key', { value: 1 })).status).toBe('unavailable');
        expect((await storage.list('ws')).status).toBe('unavailable');
        expect((await storage.delete('ws', 'key')).status).toBe('unavailable');

        storage.memoryBackend.setUnavailable(false);
        expect((await storage.probe()).available).toBe(true);
        storage.memoryBackend.setBlocked(true);
        expect(await storage.probe()).toEqual({
            available: false,
            status: 'blocked',
            reason: 'Local recovery storage upgrade is blocked.'
        });
        storage.memoryBackend.setBlocked(false);
        storage.memoryBackend.setQuotaExceeded(true);
        const quota = await storage.put('ws', 'key', { value: 1 });
        expect(quota.ok).toBe(false);
        expect(quota.status).toBe('quota-exceeded');
        expect((await storage.list('ws')).entries).toEqual([]);
        storage.memoryBackend.setQuotaExceeded(false);
        expect((await storage.put('ws', 'key', { value: 1 })).ok).toBe(true);
        expect((await storage.list('ws')).entries).toHaveLength(1);
    });

    it('preserves raw seeded records (including corrupted values) for service validation', async () => {
        const storage = new InMemoryRecoveryStorage();
        storage.memoryBackend.seedRaw('ws', 'corrupted', { not: 'a record' });
        const listed = await storage.list('ws');
        expect(listed.entries).toEqual([{ key: 'corrupted', workspaceId: 'ws', value: { not: 'a record' } }]);
    });
});

// Minimal fake IndexedDB used to exercise the browser backend lifecycle without a browser.
class FakeRequest<T = unknown> {
    result: T | undefined;
    error: Error | undefined;
    onsuccess?: () => void;
    onerror?: () => void;
    onblocked?: () => void;
    onupgradeneeded?: () => void;
}

class FakeTransaction {
    error: Error | undefined;
    oncomplete?: () => void;
    onerror?: () => void;
    onabort?: () => void;
    private pending = 0;
    private completing = false;
    private readonly store: FakeStore;

    constructor(
        readonly db: FakeDatabase,
        _mode: IDBTransactionMode
    ) {
        this.store = new FakeStore(this);
    }

    objectStore(_name: string): FakeStore {
        return this.store;
    }

    enqueue<T>(work: (request: FakeRequest<T>) => T): FakeRequest<T> {
        const request = new FakeRequest<T>();
        this.pending += 1;
        this.completing = false;
        void Promise.resolve().then(() => {
            if (this.db.failQuota) {
                const error = new Error('Quota exceeded') as Error & { name: string };
                error.name = 'QuotaExceededError';
                this.error = error;
                request.error = error;
                this.pending -= 1;
                request.onerror?.();
                this.onerror?.();
                this.onabort?.();
                return;
            }
            try {
                request.result = work(request);
                request.onsuccess?.();
            } catch (error) {
                request.error = error instanceof Error ? error : new Error(String(error));
                this.error = request.error;
                request.onerror?.();
                this.onerror?.();
                this.onabort?.();
            }
            this.pending -= 1;
            this.maybeComplete();
        });
        return request;
    }

    maybeComplete(): void {
        if (this.pending === 0 && !this.completing) {
            this.completing = true;
            void Promise.resolve().then(() => {
                if (this.pending === 0) {
                    this.oncomplete?.();
                } else {
                    this.completing = false;
                }
            });
        }
    }

    fail(error: Error): void {
        this.error = error;
        this.onerror?.();
        this.onabort?.();
    }
}

class FakeStore {
    constructor(private readonly tx: FakeTransaction) {}
    createIndex(): void {}
    get(key: string): FakeRequest<unknown> {
        return this.tx.enqueue((request) => {
            request.result = this.tx.db.rows.get(key);
            return request.result;
        });
    }
    getAll(): FakeRequest<unknown[]> {
        return this.tx.enqueue(() => [...this.tx.db.rows.values()]);
    }
    put(value: unknown): FakeRequest<unknown> {
        return this.tx.enqueue(() => {
            const row = value as { key: string };
            this.tx.db.rows.set(row.key, row);
            return row.key;
        });
    }
    delete(key: string): FakeRequest<unknown> {
        return this.tx.enqueue(() => {
            this.tx.db.rows.delete(key);
            return undefined;
        });
    }
}

class FakeObjectStoreNames {
    constructor(private readonly rows: Map<string, unknown>) {}
    contains(name: string): boolean {
        return this.rows.has(`__store__${name}`);
    }
}

class FakeDatabase {
    readonly rows = new Map<string, unknown>();
    readonly objectStoreNames = new FakeObjectStoreNames(this.rows);
    transactionCount = 0;
    failQuota = false;
    onversionchange?: () => void;
    closed = false;
    createObjectStore(name: string, _options: unknown): FakeStore {
        this.rows.set(`__store__${name}`, true);
        const tx = new FakeTransaction(this, 'readwrite');
        return new FakeStore(tx);
    }
    transaction(_name: string, mode: IDBTransactionMode): FakeTransaction {
        if (this.closed) {
            throw new Error('Database is closed');
        }
        this.transactionCount += 1;
        return new FakeTransaction(this, mode);
    }
    close(): void {
        this.closed = true;
    }
}

function fakeIndexedDbFactory(options: { blocked?: boolean; failOpenWithSecurity?: boolean } = {}): IDBFactory & { db: FakeDatabase } {
    const db = new FakeDatabase();
    const factory = {
        db,
        open(_name: string, _version?: number): FakeOpenRequest {
            const request = new FakeOpenRequest();
            void Promise.resolve().then(() => {
                if (options.failOpenWithSecurity) {
                    const error = new Error('Security denied') as Error & { name: string };
                    error.name = 'SecurityError';
                    request.error = error;
                    request.onerror?.();
                    return;
                }
                if (options.blocked) {
                    request.onblocked?.();
                    return;
                }
                if (typeof request.onupgradeneeded === 'function') {
                    request.result = db;
                    request.onupgradeneeded();
                }
                request.result = db;
                request.onsuccess?.();
            });
            return request;
        }
    };
    return factory as unknown as IDBFactory & { db: FakeDatabase };
}

class FakeOpenRequest extends FakeRequest<FakeDatabase> {}

describe('IndexedDb recovery storage adapter', () => {
    it('reports graceful unavailable when IndexedDB is absent, and blocked/security probe results', async () => {
        const original = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
        try {
            (globalThis as { indexedDB?: IDBFactory }).indexedDB = undefined;
            const absent = new IndexedDbRecoveryStorage();
            const probe = await absent.probe();
            expect(probe.available).toBe(false);
            expect(probe.status).toBe('unavailable');
            expect((await absent.list('ws')).ok).toBe(false);
            expect((await absent.put('ws', 'key', { value: 1 })).status).toBe('unavailable');

            const blocked = new IndexedDbRecoveryStorage({ factory: fakeIndexedDbFactory({ blocked: true }) });
            const blockedProbe = await blocked.probe();
            expect(blockedProbe.available).toBe(false);
            expect(blockedProbe.status).toBe('blocked');

            const denied = new IndexedDbRecoveryStorage({ factory: fakeIndexedDbFactory({ failOpenWithSecurity: true }) });
            const deniedProbe = await denied.probe();
            expect(deniedProbe.available).toBe(false);
            expect(deniedProbe.status).toBe('unavailable');
        } finally {
            if (original !== undefined) {
                (globalThis as { indexedDB?: IDBFactory }).indexedDB = original;
            } else {
                delete (globalThis as { indexedDB?: IDBFactory }).indexedDB;
            }
        }
    });

    it('probes, writes, reads, lists by workspace, deletes, clears, and maps quota exhaustion', async () => {
        const fake = fakeIndexedDbFactory();
        const storage = new IndexedDbRecoveryStorage({ factory: fake });
        expect(await storage.probe()).toEqual({ available: true, status: 'available' });
        expect((await storage.put('ws-a', 'a1', { value: 'a' })).ok).toBe(true);
        expect((await storage.put('ws-a', 'a2', { value: 'a2' })).ok).toBe(true);
        expect((await storage.put('ws-b', 'b1', { value: 'b' })).ok).toBe(true);
        expect((await storage.get('ws-a', 'a1')).value).toEqual({ value: 'a' });
        expect((await storage.get('ws-b', 'a1')).value).toBeUndefined();
        const listed = await storage.list('ws-a');
        expect(listed.entries.map((entry: RecoveryStorageEntry) => entry.key).sort()).toEqual(['a1', 'a2']);
        expect((await storage.delete('ws-a', 'a1')).ok).toBe(true);
        expect((await storage.list('ws-a')).entries.map((entry) => entry.key)).toEqual(['a2']);
        expect((await storage.clearWorkspace('ws-a')).ok).toBe(true);
        expect((await storage.list('ws-a')).entries).toEqual([]);
        expect((await storage.list('ws-b')).entries.map((entry) => entry.key)).toEqual(['b1']);

        fake.db.failQuota = true;
        const quota = await storage.put('ws-b', 'b2', { value: 'quota' });
        expect(quota.ok).toBe(false);
        expect(quota.status).toBe('quota-exceeded');
        fake.db.failQuota = false;
        expect((await storage.put('ws-b', 'b2', { value: 'ok' })).ok).toBe(true);
        storage.dispose();
    });

    it('conditionally deletes only the matching value within one IndexedDB transaction', async () => {
        const fake = fakeIndexedDbFactory();
        const storage = new IndexedDbRecoveryStorage({ factory: fake });
        expect((await storage.put('ws-a', 'a-key', { sequence: 1 })).ok).toBe(true);
        expect((await storage.put('ws-a', 'other', { sequence: 1 })).ok).toBe(true);
        expect((await storage.put('ws-b', 'b-key', { sequence: 1 })).ok).toBe(true);

        const before = fake.db.transactionCount;
        const removed = await storage.deleteIf('ws-a', 'a-key', (value) => (value as { sequence: number }).sequence === 1);
        expect(removed).toMatchObject({ ok: true, deleted: true });
        expect(fake.db.transactionCount - before).toBe(1);
        expect((await storage.list('ws-a')).entries.map((entry) => entry.key)).toEqual(['other']);
        expect((await storage.get('ws-b', 'b-key')).value).toEqual({ sequence: 1 });

        expect((await storage.put('ws-a', 'a-key', { sequence: 2 })).ok).toBe(true);
        const stale = await storage.deleteIf('ws-a', 'a-key', (value) => (value as { sequence: number }).sequence === 1);
        expect(stale).toMatchObject({ ok: true, deleted: false, stale: true });
        expect((await storage.get('ws-a', 'a-key')).value).toEqual({ sequence: 2 });
        storage.dispose();
    });
});

describe('OrderedRecoveryStorage custom backend status', () => {
    it('maps a throwing backend into unavailable status', async () => {
        const probe: RecoveryStorageProbe = { available: false, status: 'unavailable', reason: 'gone' };
        const storage = new OrderedRecoveryStorage({
            probe: async () => probe,
            read: async () => {
                throw new Error('offline');
            },
            readAll: async () => {
                throw new Error('offline');
            },
            write: async () => {
                throw new Error('offline');
            },
            remove: async () => {
                throw new Error('offline');
            },
            clearWorkspace: async () => {
                throw new Error('offline');
            }
        });
        expect(await storage.probe()).toEqual(probe);
        const put = await storage.put('ws', 'key', { value: 1 });
        expect(put.ok).toBe(false);
        expect(put.error).toContain('offline');
        expect((await storage.list('ws')).ok).toBe(false);
    });
});
