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
 * Workspace-partitioned asynchronous storage for CAD recovery records.
 *
 * {@link OrderedRecoveryStorage} wraps a low-level backend with status
 * reporting, per-key write serialization, and generation tombstones so a
 * delayed write that completes after deletion cannot resurrect a record.
 * {@link IndexedDbRecoveryStorage} provides the browser profile backend;
 * {@link InMemoryRecoveryStorage} is a deterministic test adapter only.
 *
 * @module nuke-cad/browser/document
 */

/** Storage availability/operation status. */
export type RecoveryStorageStatus = 'available' | 'unavailable' | 'blocked' | 'quota-exceeded' | 'error';

/** Result of probing recovery storage availability. */
export interface RecoveryStorageProbe {
    readonly available: boolean;
    readonly status: RecoveryStorageStatus;
    readonly reason?: string;
}

/** One raw stored record under a workspace partition. */
export interface RecoveryStorageEntry {
    readonly key: string;
    readonly workspaceId: string;
    readonly value: unknown;
}

/** Result of writing a raw record. */
export interface RecoveryStorageWriteResult {
    readonly ok: boolean;
    /** True when a delete/clear tombstone invalidated this write before completion. */
    readonly stale?: boolean;
    readonly status: RecoveryStorageStatus;
    readonly error?: string;
}

/** Result of deleting one raw record or one workspace partition. */
export interface RecoveryStorageDeleteResult {
    readonly ok: boolean;
    readonly status: RecoveryStorageStatus;
    readonly error?: string;
}

/** Result of a conditional single-record delete. */
export interface RecoveryStorageConditionalDeleteResult extends RecoveryStorageDeleteResult {
    /** True only when the stored value matched and was removed. */
    readonly deleted: boolean;
    /** True when the record was left in place because its value no longer matched. */
    readonly stale?: boolean;
}

/** Result of listing one workspace partition. */
export interface RecoveryStorageListResult {
    readonly ok: boolean;
    readonly entries: readonly RecoveryStorageEntry[];
    readonly status: RecoveryStorageStatus;
    readonly error?: string;
}

/** Result of reading one raw record. */
export interface RecoveryStorageGetResult {
    readonly ok: boolean;
    readonly value?: unknown;
    readonly status: RecoveryStorageStatus;
    readonly error?: string;
}

/** Public asynchronous recovery storage adapter contract. */
export interface RecoveryStorageAdapter {
    probe(): Promise<RecoveryStorageProbe>;
    put(workspaceId: string, key: string, value: unknown): Promise<RecoveryStorageWriteResult>;
    get(workspaceId: string, key: string): Promise<RecoveryStorageGetResult>;
    list(workspaceId: string): Promise<RecoveryStorageListResult>;
    delete(workspaceId: string, key: string): Promise<RecoveryStorageDeleteResult>;
    /** Atomically remove a record only if its current value matches. */
    deleteIf(workspaceId: string, key: string, matches: (value: unknown) => boolean): Promise<RecoveryStorageConditionalDeleteResult>;
    clearWorkspace(workspaceId: string): Promise<RecoveryStorageDeleteResult>;
    dispose(): void;
}

/** Error carrying an explicit storage status from a backend. */
export class RecoveryStorageBackendError extends Error {
    constructor(
        readonly status: RecoveryStorageStatus,
        message: string
    ) {
        super(message);
        this.name = 'RecoveryStorageBackendError';
    }
}

/** Low-level storage backend used by {@link OrderedRecoveryStorage}. */
export interface RecoveryStorageBackend {
    probe(): Promise<RecoveryStorageProbe>;
    read(workspaceId: string, key: string): Promise<unknown | undefined>;
    readAll(workspaceId: string): Promise<readonly RecoveryStorageEntry[]>;
    write(workspaceId: string, key: string, value: unknown): Promise<void>;
    remove(workspaceId: string, key: string): Promise<void>;
    /** Transactional compare-and-remove when supported by the backend. */
    deleteIf?(workspaceId: string, key: string, matches: (value: unknown) => boolean): Promise<boolean>;
    clearWorkspace(workspaceId: string): Promise<void>;
    close?(): void;
}

function storedValuesEqual(left: unknown, right: unknown): boolean {
    if (Object.is(left, right)) {
        return true;
    }
    try {
        return JSON.stringify(left) === JSON.stringify(right);
    } catch {
        return false;
    }
}

function mapError(error: unknown): RecoveryStorageBackendError {
    if (error instanceof RecoveryStorageBackendError) {
        return error;
    }
    const name = typeof (error as { name?: unknown } | null)?.name === 'string' ? ((error as { name: string }).name as string) : '';
    const message = error instanceof Error ? error.message : String(error);
    switch (name) {
        case 'QuotaExceededError':
            return new RecoveryStorageBackendError('quota-exceeded', message || 'Local recovery storage quota was exceeded.');
        case 'SecurityError':
            return new RecoveryStorageBackendError('unavailable', message || 'Local recovery storage is not available.');
        case 'VersionError':
            return new RecoveryStorageBackendError('blocked', message || 'Local recovery storage upgrade is blocked.');
        default:
            return new RecoveryStorageBackendError('error', message || 'Local recovery storage operation failed.');
    }
}

/**
 * Ordering/tombstone layer shared by recovery storage adapters.
 *
 * Writes are serialized per key. Deletes and workspace clears bump generation
 * counters immediately; any in-flight write that completes with a stale
 * generation is compensated with a backend remove so it cannot resurrect.
 * Deletes do not wait for in-flight delayed writes, avoiding deadlocks while
 * still leaving the store authoritative.
 */
export class OrderedRecoveryStorage implements RecoveryStorageAdapter {
    protected readonly workspaceGenerations = new Map<string, number>();
    protected readonly keyGenerations = new Map<string, number>();
    protected readonly writeChains = new Map<string, Promise<void>>();
    protected lastStatus: RecoveryStorageProbe = { available: true, status: 'available' };

    constructor(protected readonly backend: RecoveryStorageBackend) {}

    private compositeKey(workspaceId: string, key: string): string {
        return `${workspaceId}\u0000${key}`;
    }

    private workspaceGeneration(workspaceId: string): number {
        return this.workspaceGenerations.get(workspaceId) ?? 0;
    }

    private keyGeneration(composite: string): number {
        return this.keyGenerations.get(composite) ?? 0;
    }

    private recordStatus(status: RecoveryStorageStatus, error?: string): void {
        if (status === 'available') {
            this.lastStatus = { available: true, status: 'available' };
        } else {
            this.lastStatus = {
                available: status !== 'unavailable' && status !== 'blocked',
                status,
                ...(error !== undefined ? { reason: error } : {})
            };
        }
    }

    async probe(): Promise<RecoveryStorageProbe> {
        try {
            const result = await this.backend.probe();
            this.lastStatus = result;
            return result;
        } catch (error) {
            const mapped = mapError(error);
            this.recordStatus(mapped.status, mapped.message);
            return {
                available: mapped.status !== 'unavailable' && mapped.status !== 'blocked',
                status: mapped.status,
                reason: mapped.message
            };
        }
    }

    async put(workspaceId: string, key: string, value: unknown): Promise<RecoveryStorageWriteResult> {
        const composite = this.compositeKey(workspaceId, key);
        const workspaceGeneration = this.workspaceGeneration(workspaceId);
        const keyGeneration = this.keyGeneration(composite);
        const previous = this.writeChains.get(composite) ?? Promise.resolve();
        let result!: RecoveryStorageWriteResult;
        const task = previous.then(async () => {
            if (workspaceGeneration !== this.workspaceGeneration(workspaceId) || keyGeneration !== this.keyGeneration(composite)) {
                result = { ok: false, stale: true, status: this.lastStatus.status };
                return;
            }
            try {
                await this.backend.write(workspaceId, key, value);
                if (workspaceGeneration !== this.workspaceGeneration(workspaceId) || keyGeneration !== this.keyGeneration(composite)) {
                    try {
                        // Remove only the exact value this stale write stored; a
                        // newer checkpoint written meanwhile must survive.
                        if (this.backend.deleteIf !== undefined) {
                            await this.backend.deleteIf(workspaceId, key, (current) => storedValuesEqual(current, value));
                        } else {
                            const current = await this.backend.read(workspaceId, key);
                            if (current !== undefined && storedValuesEqual(current, value)) {
                                await this.backend.remove(workspaceId, key);
                            }
                        }
                    } catch {
                        // The tombstone still rejects this stale value; best effort cleanup.
                    }
                    result = { ok: false, stale: true, status: this.lastStatus.status };
                    return;
                }
                this.recordStatus('available');
                result = { ok: true, status: 'available' };
            } catch (error) {
                const mapped = mapError(error);
                this.recordStatus(mapped.status, mapped.message);
                result = { ok: false, status: mapped.status, error: mapped.message };
            }
        });
        const tail = task.then(
            () => undefined,
            () => undefined
        );
        this.writeChains.set(composite, tail);
        void tail.then(() => {
            if (this.writeChains.get(composite) === tail) {
                this.writeChains.delete(composite);
            }
        });
        await task;
        return result;
    }

    async get(workspaceId: string, key: string): Promise<RecoveryStorageGetResult> {
        try {
            const value = await this.backend.read(workspaceId, key);
            const composite = this.compositeKey(workspaceId, key);
            const pending = this.writeChains.get(composite);
            if (value === undefined && pending !== undefined) {
                await pending;
                const retry = await this.backend.read(workspaceId, key);
                this.recordStatus('available');
                return { ok: true, status: 'available', ...(retry !== undefined ? { value: retry } : {}) };
            }
            this.recordStatus('available');
            return { ok: true, status: 'available', ...(value !== undefined ? { value } : {}) };
        } catch (error) {
            const mapped = mapError(error);
            this.recordStatus(mapped.status, mapped.message);
            return { ok: false, status: mapped.status, error: mapped.message };
        }
    }

    async list(workspaceId: string): Promise<RecoveryStorageListResult> {
        try {
            const entries = await this.backend.readAll(workspaceId);
            this.recordStatus('available');
            return { ok: true, status: 'available', entries };
        } catch (error) {
            const mapped = mapError(error);
            this.recordStatus(mapped.status, mapped.message);
            return { ok: false, status: mapped.status, error: mapped.message, entries: [] };
        }
    }

    async delete(workspaceId: string, key: string): Promise<RecoveryStorageDeleteResult> {
        const composite = this.compositeKey(workspaceId, key);
        this.keyGenerations.set(composite, this.keyGeneration(composite) + 1);
        try {
            await this.backend.remove(workspaceId, key);
            this.recordStatus('available');
            return { ok: true, status: 'available' };
        } catch (error) {
            const mapped = mapError(error);
            this.recordStatus(mapped.status, mapped.message);
            return { ok: false, status: mapped.status, error: mapped.message };
        }
    }

    async deleteIf(
        workspaceId: string,
        key: string,
        matches: (value: unknown) => boolean
    ): Promise<RecoveryStorageConditionalDeleteResult> {
        const composite = this.compositeKey(workspaceId, key);
        this.keyGenerations.set(composite, this.keyGeneration(composite) + 1);
        try {
            let deleted: boolean;
            if (this.backend.deleteIf !== undefined) {
                deleted = await this.backend.deleteIf(workspaceId, key, matches);
            } else {
                const current = await this.backend.read(workspaceId, key);
                if (current === undefined || !matches(current)) {
                    deleted = false;
                } else {
                    await this.backend.remove(workspaceId, key);
                    deleted = true;
                }
            }
            this.recordStatus('available');
            return deleted
                ? { ok: true, deleted: true, status: 'available' }
                : { ok: true, deleted: false, stale: true, status: 'available' };
        } catch (error) {
            const mapped = mapError(error);
            this.recordStatus(mapped.status, mapped.message);
            return { ok: false, deleted: false, status: mapped.status, error: mapped.message };
        }
    }

    async clearWorkspace(workspaceId: string): Promise<RecoveryStorageDeleteResult> {
        this.workspaceGenerations.set(workspaceId, this.workspaceGeneration(workspaceId) + 1);
        try {
            await this.backend.clearWorkspace(workspaceId);
            this.recordStatus('available');
            return { ok: true, status: 'available' };
        } catch (error) {
            const mapped = mapError(error);
            this.recordStatus(mapped.status, mapped.message);
            return { ok: false, status: mapped.status, error: mapped.message };
        }
    }

    dispose(): void {
        try {
            this.backend.close?.();
        } catch {
            // Release is best effort.
        }
        this.writeChains.clear();
    }
}

/** Fault-injection options for the in-memory recovery backend (tests only). */
export interface InMemoryRecoveryBackendOptions {
    readonly unavailable?: boolean;
    readonly blocked?: boolean;
    readonly quotaExceeded?: boolean;
    readonly unavailableReason?: string;
    /** Optional async delay before applying a write (used to exercise delayed writes). */
    readonly writeDelay?: (workspaceId: string, key: string, value: unknown) => Promise<void> | void;
}

/** Deterministic in-memory backend; never used for production persistence. */
export class InMemoryRecoveryBackend implements RecoveryStorageBackend {
    private readonly entries = new Map<string, RecoveryStorageEntry>();
    private unavailable: boolean;
    private blocked: boolean;
    private quotaExceeded: boolean;
    private unavailableReason?: string;
    private writeDelay?: (workspaceId: string, key: string, value: unknown) => Promise<void> | void;

    constructor(options: InMemoryRecoveryBackendOptions = {}) {
        this.unavailable = options.unavailable ?? false;
        this.blocked = options.blocked ?? false;
        this.quotaExceeded = options.quotaExceeded ?? false;
        this.unavailableReason = options.unavailableReason;
        this.writeDelay = options.writeDelay;
    }

    setUnavailable(unavailable: boolean, reason?: string): void {
        this.unavailable = unavailable;
        this.unavailableReason = reason;
    }

    setBlocked(blocked: boolean): void {
        this.blocked = blocked;
    }

    setQuotaExceeded(quotaExceeded: boolean): void {
        this.quotaExceeded = quotaExceeded;
    }

    setWriteDelay(delay: ((workspaceId: string, key: string, value: unknown) => Promise<void> | void) | undefined): void {
        this.writeDelay = delay;
    }

    /** Directly seed a raw value (including malformed/corrupted test fixtures). */
    seedRaw(workspaceId: string, key: string, value: unknown): void {
        this.entries.set(this.composite(workspaceId, key), { key, workspaceId, value });
    }

    snapshotRaw(workspaceId: string): readonly RecoveryStorageEntry[] {
        return [...this.entries.values()].filter((entry) => entry.workspaceId === workspaceId);
    }

    private composite(workspaceId: string, key: string): string {
        return `${workspaceId}\u0000${key}`;
    }

    private checkAvailable(): void {
        if (this.unavailable) {
            throw new RecoveryStorageBackendError('unavailable', this.unavailableReason ?? 'Local recovery storage is unavailable.');
        }
        if (this.blocked) {
            throw new RecoveryStorageBackendError('blocked', 'Local recovery storage upgrade is blocked.');
        }
    }

    async probe(): Promise<RecoveryStorageProbe> {
        if (this.unavailable) {
            return { available: false, status: 'unavailable', reason: this.unavailableReason ?? 'Local recovery storage is unavailable.' };
        }
        if (this.blocked) {
            return { available: false, status: 'blocked', reason: 'Local recovery storage upgrade is blocked.' };
        }
        return { available: true, status: 'available' };
    }

    async read(workspaceId: string, key: string): Promise<unknown | undefined> {
        this.checkAvailable();
        return this.entries.get(this.composite(workspaceId, key))?.value;
    }

    async readAll(workspaceId: string): Promise<readonly RecoveryStorageEntry[]> {
        this.checkAvailable();
        return [...this.entries.values()].filter((entry) => entry.workspaceId === workspaceId);
    }

    async write(workspaceId: string, key: string, value: unknown): Promise<void> {
        this.checkAvailable();
        if (this.writeDelay !== undefined) {
            await this.writeDelay(workspaceId, key, value);
        }
        this.checkAvailable();
        if (this.quotaExceeded) {
            throw new RecoveryStorageBackendError('quota-exceeded', 'Local recovery storage quota exceeded.');
        }
        this.entries.set(this.composite(workspaceId, key), { key, workspaceId, value });
    }

    async remove(workspaceId: string, key: string): Promise<void> {
        this.checkAvailable();
        this.entries.delete(this.composite(workspaceId, key));
    }

    async deleteIf(workspaceId: string, key: string, matches: (value: unknown) => boolean): Promise<boolean> {
        this.checkAvailable();
        const composite = this.composite(workspaceId, key);
        const entry = this.entries.get(composite);
        if (entry === undefined || !matches(entry.value)) {
            return false;
        }
        this.entries.delete(composite);
        return true;
    }

    async clearWorkspace(workspaceId: string): Promise<void> {
        this.checkAvailable();
        for (const [composite, entry] of [...this.entries.entries()]) {
            if (entry.workspaceId === workspaceId) {
                this.entries.delete(composite);
            }
        }
    }

    close(): void {
        // Nothing to release.
    }
}

/** In-memory recovery storage adapter for unit tests only. */
export class InMemoryRecoveryStorage extends OrderedRecoveryStorage {
    readonly memoryBackend: InMemoryRecoveryBackend;

    constructor(options: InMemoryRecoveryBackendOptions = {}) {
        const backend = new InMemoryRecoveryBackend(options);
        super(backend);
        this.memoryBackend = backend;
    }
}

/** IndexedDB database constants used by the browser profile recovery adapter. */
export const RECOVERY_INDEXED_DB_NAME = 'nuke-cad-recovery';
export const RECOVERY_INDEXED_DB_VERSION = 1;
export const RECOVERY_INDEXED_DB_STORE = 'records';

/** Options for the IndexedDB recovery backend (factory injection is for probes/tests). */
export interface IndexedDbRecoveryBackendOptions {
    readonly factory?: IDBFactory;
    readonly dbName?: string;
    readonly storeName?: string;
    readonly version?: number;
}

/** Low-level IndexedDB backend partitioned by `workspaceId` entries. */
export class IndexedDbRecoveryBackend implements RecoveryStorageBackend {
    private readonly dbName: string;
    private readonly storeName: string;
    private readonly version: number;
    private readonly factoryOverride?: IDBFactory;
    private dbPromise?: Promise<IDBDatabase>;
    private db?: IDBDatabase;

    constructor(options: IndexedDbRecoveryBackendOptions = {}) {
        this.factoryOverride = options.factory;
        this.dbName = options.dbName ?? RECOVERY_INDEXED_DB_NAME;
        this.storeName = options.storeName ?? RECOVERY_INDEXED_DB_STORE;
        this.version = options.version ?? RECOVERY_INDEXED_DB_VERSION;
    }

    private factory(): IDBFactory | undefined {
        if (this.factoryOverride !== undefined) {
            return this.factoryOverride;
        }
        return typeof globalThis.indexedDB !== 'undefined' ? globalThis.indexedDB : undefined;
    }

    private openDatabase(): Promise<IDBDatabase> {
        if (this.dbPromise !== undefined) {
            return this.dbPromise;
        }
        const factory = this.factory();
        if (factory === undefined) {
            return Promise.reject(new RecoveryStorageBackendError('unavailable', 'IndexedDB is not available in this environment.'));
        }
        const promise = new Promise<IDBDatabase>((resolve, reject) => {
            let settled = false;
            let request: IDBOpenDBRequest;
            try {
                request = factory.open(this.dbName, this.version);
            } catch (error) {
                reject(mapError(error));
                return;
            }
            request.onupgradeneeded = () => {
                const db = request.result;
                if (!db.objectStoreNames.contains(this.storeName)) {
                    const store = db.createObjectStore(this.storeName, { keyPath: 'key' });
                    store.createIndex('workspaceId', 'workspaceId', { unique: false });
                }
            };
            request.onblocked = () => {
                if (!settled) {
                    settled = true;
                    reject(new RecoveryStorageBackendError('blocked', 'Recovery storage upgrade is blocked by another window.'));
                }
            };
            request.onerror = () => {
                if (!settled) {
                    settled = true;
                    reject(mapError(request.error ?? new RecoveryStorageBackendError('error', 'Failed to open recovery storage.')));
                }
            };
            request.onsuccess = () => {
                if (settled) {
                    request.result.close();
                    return;
                }
                settled = true;
                const db = request.result;
                this.db = db;
                db.onversionchange = () => {
                    db.close();
                    this.db = undefined;
                    this.dbPromise = undefined;
                };
                resolve(db);
            };
        });
        this.dbPromise = promise;
        void promise.catch(() => {
            if (this.dbPromise === promise) {
                this.dbPromise = undefined;
            }
        });
        return promise;
    }

    private async transaction<T>(
        mode: IDBTransactionMode,
        work: (store: IDBObjectStore, setResult: (value: T) => void) => void
    ): Promise<T> {
        const db = await this.openDatabase();
        return new Promise<T>((resolve, reject) => {
            let settled = false;
            let result!: T;
            let tx: IDBTransaction;
            const fail = (error: unknown): void => {
                if (!settled) {
                    settled = true;
                    reject(mapError(error));
                }
            };
            try {
                tx = db.transaction(this.storeName, mode);
            } catch (error) {
                fail(error);
                return;
            }
            tx.oncomplete = () => {
                if (!settled) {
                    settled = true;
                    resolve(result);
                }
            };
            tx.onerror = () => fail(tx.error ?? new Error('Recovery storage transaction failed.'));
            tx.onabort = () => fail(tx.error ?? new Error('Recovery storage transaction was aborted.'));
            try {
                work(tx.objectStore(this.storeName), (value) => {
                    result = value;
                });
            } catch (error) {
                try {
                    tx.abort();
                } catch {
                    // Ignore abort failure; fail explicitly below.
                }
                fail(error);
            }
        });
    }

    async probe(): Promise<RecoveryStorageProbe> {
        const factory = this.factory();
        if (factory === undefined) {
            return { available: false, status: 'unavailable', reason: 'IndexedDB is not available in this environment.' };
        }
        try {
            await this.openDatabase();
            return { available: true, status: 'available' };
        } catch (error) {
            const mapped = mapError(error);
            return {
                available: mapped.status !== 'unavailable' && mapped.status !== 'blocked',
                status: mapped.status,
                reason: mapped.message
            };
        }
    }

    async read(workspaceId: string, key: string): Promise<unknown | undefined> {
        const record = await this.transaction<unknown>('readonly', (store, setResult) => {
            const request = store.get(key);
            request.onsuccess = () => {
                const value = request.result as Record<string, unknown> | undefined;
                setResult(value !== undefined && value.workspaceId === workspaceId ? value.value : undefined);
            };
        });
        return record;
    }

    async readAll(workspaceId: string): Promise<readonly RecoveryStorageEntry[]> {
        return this.transaction<readonly RecoveryStorageEntry[]>('readonly', (store, setResult) => {
            const request = store.getAll();
            request.onsuccess = () => {
                const rows = (request.result ?? []) as Array<Record<string, unknown>>;
                setResult(
                    rows
                        .filter((row) => row.workspaceId === workspaceId)
                        .map((row) => ({
                            key: String(row.key),
                            workspaceId: String(row.workspaceId),
                            value: row.value
                        }))
                );
            };
        });
    }

    async write(workspaceId: string, key: string, value: unknown): Promise<void> {
        await this.transaction<void>('readwrite', (store) => {
            store.put({ key, workspaceId, value });
        });
    }

    async remove(workspaceId: string, key: string): Promise<void> {
        void workspaceId;
        await this.transaction<void>('readwrite', (store) => {
            store.delete(key);
        });
    }

    async deleteIf(workspaceId: string, key: string, matches: (value: unknown) => boolean): Promise<boolean> {
        return this.transaction<boolean>('readwrite', (store, setResult) => {
            let deleted = false;
            const request = store.get(key);
            request.onsuccess = () => {
                const row = request.result as Record<string, unknown> | undefined;
                if (row !== undefined && row.workspaceId === workspaceId && matches(row.value)) {
                    deleted = true;
                    store.delete(key);
                }
                setResult(deleted);
            };
        });
    }

    async clearWorkspace(workspaceId: string): Promise<void> {
        await this.transaction<void>('readwrite', (store) => {
            const request = store.getAll();
            request.onsuccess = () => {
                const rows = (request.result ?? []) as Array<Record<string, unknown>>;
                for (const row of rows) {
                    if (row.workspaceId === workspaceId && typeof row.key === 'string') {
                        store.delete(row.key);
                    }
                }
            };
        });
    }

    close(): void {
        this.db?.close();
        this.db = undefined;
        this.dbPromise = undefined;
    }
}

/** Ordered recovery storage adapter backed by workspace-partitioned IndexedDB. */
export class IndexedDbRecoveryStorage extends OrderedRecoveryStorage {
    constructor(options: IndexedDbRecoveryBackendOptions = {}) {
        super(new IndexedDbRecoveryBackend(options));
    }
}
