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
 * Workspace-scoped persistence adapter for recently opened CAD models.
 *
 * The pure list rules live in {@link ./recent-models}; this adapter only owns
 * asynchronous storage reads/writes, stale-response protection, write
 * serialization, and the in-memory fallback used when no workspace is open or
 * storage fails. It stores versioned canonical URI records only.
 *
 * @module nuke-cad/browser/document
 */

import { inject, injectable, optional } from '@theia/core/shared/inversify';
import { StorageService } from '@theia/core/lib/browser/storage-service';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import {
    canonicalRecentModelUri,
    parseRecentModels,
    promoteRecentModel,
    removeRecentModel,
    serializeRecentModels,
    type RecentModelEntry
} from './recent-models';

/** Storage key for the workspace-scoped recent-models snapshot. */
export const RECENT_MODELS_STORAGE_KEY = 'nuke-cad.recent-models';

type RecentModelOperation =
    { readonly kind: 'record'; readonly uri: string } | { readonly kind: 'remove'; readonly uri: string } | { readonly kind: 'clear' };

function applyRecentModelOperations(entries: readonly RecentModelEntry[], operations: readonly RecentModelOperation[]): RecentModelEntry[] {
    let result: RecentModelEntry[] = [...entries];
    for (const operation of operations) {
        if (operation.kind === 'clear') {
            result = [];
        } else if (operation.kind === 'record') {
            result = promoteRecentModel(result, operation.uri);
        } else {
            result = removeRecentModel(result, operation.uri);
        }
    }
    return result;
}

function sameRecentEntries(left: readonly RecentModelEntry[], right: readonly RecentModelEntry[]): boolean {
    return left.length === right.length && left.every((entry, index) => entry.uri === right[index].uri);
}

interface WorkspaceResourceLike {
    toString(): string;
}

interface WorkspaceStatLike {
    readonly resource?: WorkspaceResourceLike;
}

interface WorkspaceScopeLike {
    readonly workspace?: WorkspaceStatLike;
    tryGetRoots?(): ReadonlyArray<WorkspaceStatLike>;
    readonly onWorkspaceLocationChanged?: (listener: () => void) => { dispose(): void } | (() => void);
}

/**
 * Recent CAD models for the current workspace.
 *
 * `hydrate()` is lazy and never blocks rendering; mutations update memory
 * immediately and persist behind a serialized write chain. A late hydration
 * read can never replace a newer record, remove, or clear, and entries from a
 * previous workspace are discarded when the workspace location changes.
 */
@injectable()
export class RecentModelsService {
    protected entriesValue: RecentModelEntry[] = [];
    protected pendingOps: RecentModelOperation[] = [];
    protected workspaceSession = 0;
    protected activeWorkspaceKey: string | undefined;
    protected hydrated = false;
    protected hydrationRequested = false;
    protected hydratePromise?: Promise<void>;
    protected writeChain: Promise<void> = Promise.resolve();
    protected readonly listeners = new Set<() => void>();
    protected readonly workspaceDisposable?: { dispose(): void };

    constructor(
        @inject(StorageService) @optional() protected readonly storage?: StorageService,
        @inject(WorkspaceService) @optional() protected readonly workspaceService?: WorkspaceService
    ) {
        const scope = workspaceService as WorkspaceScopeLike | undefined;
        const subscribe = scope?.onWorkspaceLocationChanged;
        if (scope !== undefined && typeof subscribe === 'function') {
            const disposable = subscribe.call(scope, () => this.handleWorkspaceLocationChanged());
            if (typeof disposable === 'function') {
                this.workspaceDisposable = { dispose: disposable };
            } else if (disposable !== undefined && typeof disposable.dispose === 'function') {
                this.workspaceDisposable = disposable;
            }
        }
    }

    /** Current recent entries, newest first (a defensive copy). */
    get entries(): readonly RecentModelEntry[] {
        return [...this.entriesValue];
    }

    /** Subscribe to in-memory list changes. Returns an unsubscribe function. */
    onChange(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    /**
     * Load the workspace snapshot once. Safe to call without awaiting; late
     * reads replay newer local record/remove/clear operations instead of
     * replacing them, and responses from a previous workspace are ignored.
     * Failed reads leave the in-memory list usable.
     */
    hydrate(): Promise<void> {
        this.hydrationRequested = true;
        if (this.hydrated) {
            return Promise.resolve();
        }
        if (this.hydratePromise !== undefined) {
            return this.hydratePromise;
        }
        const key = this.currentWorkspaceKey();
        this.activeWorkspaceKey = key;
        const session = this.workspaceSession;
        const storage = this.storage;
        if (key === undefined || storage === undefined) {
            this.pendingOps = [];
            this.hydrated = true;
            return Promise.resolve();
        }
        let promise: Promise<void>;
        promise = (async () => {
            let stored: unknown;
            let readFailed = false;
            try {
                stored = await storage.getData<unknown>(RECENT_MODELS_STORAGE_KEY);
            } catch {
                readFailed = true;
            }
            if (session !== this.workspaceSession || this.currentWorkspaceKey() !== key) {
                return;
            }
            const pending = this.pendingOps;
            this.pendingOps = [];
            this.hydrated = true;
            if (readFailed) {
                if (pending.length > 0) {
                    await this.enqueueWrite(key, this.entriesValue);
                }
                return;
            }
            const merged = applyRecentModelOperations(parseRecentModels(stored), pending);
            const changed = !sameRecentEntries(this.entriesValue, merged);
            this.entriesValue = merged;
            if (changed) {
                this.emitChange();
            }
            if (pending.length > 0) {
                await this.enqueueWrite(key, merged);
            }
        })().finally(() => {
            if (this.hydratePromise === promise) {
                this.hydratePromise = undefined;
            }
        });
        this.hydratePromise = promise;
        return promise;
    }

    /** Promote a supported model URI to the front and persist the list. */
    record(uri: string): Promise<void> {
        const canonical = canonicalRecentModelUri(uri);
        if (canonical === undefined) {
            return Promise.resolve();
        }
        return this.mutate({ kind: 'record', uri: canonical }, () => promoteRecentModel(this.entriesValue, canonical));
    }

    /** Remove one model URI by canonical identity and persist the list. */
    remove(uri: string): Promise<void> {
        const canonical = canonicalRecentModelUri(uri);
        if (canonical === undefined) {
            return Promise.resolve();
        }
        return this.mutate({ kind: 'remove', uri: canonical }, () => removeRecentModel(this.entriesValue, canonical));
    }

    /** Clear this workspace's recent-model history and persist the empty list. */
    clear(): Promise<void> {
        return this.mutate({ kind: 'clear' }, () => []);
    }

    /** Release the workspace listener. */
    dispose(): void {
        this.workspaceDisposable?.dispose();
    }

    protected emitChange(): void {
        for (const listener of [...this.listeners]) {
            listener();
        }
    }

    protected mutate(operation: RecentModelOperation, apply: () => RecentModelEntry[]): Promise<void> {
        this.activeWorkspaceKey = this.currentWorkspaceKey();
        this.entriesValue = apply();
        this.emitChange();
        if (this.hydrated) {
            return this.persistCurrent();
        }
        this.pendingOps.push(operation);
        if (this.hydratePromise !== undefined) {
            // Hydration replays these operations over the stored list and persists once.
            return Promise.resolve();
        }
        return this.hydrate();
    }

    protected currentWorkspaceKey(): string | undefined {
        const scope = this.workspaceService as WorkspaceScopeLike | undefined;
        if (scope === undefined) {
            return undefined;
        }
        const roots = typeof scope.tryGetRoots === 'function' ? scope.tryGetRoots() : [];
        const workspace = scope.workspace;
        if (roots.length === 0 && workspace === undefined) {
            return undefined;
        }
        const resource = workspace?.resource ?? roots[0]?.resource;
        const key = resource?.toString();
        return key !== undefined && key.length > 0 ? key : undefined;
    }

    protected handleWorkspaceLocationChanged(): void {
        const next = this.currentWorkspaceKey();
        if (next === this.activeWorkspaceKey && (this.hydrated || this.hydratePromise !== undefined)) {
            return;
        }
        this.workspaceSession++;
        this.activeWorkspaceKey = next;
        this.entriesValue = [];
        this.pendingOps = [];
        this.hydrated = false;
        this.hydratePromise = undefined;
        this.emitChange();
        if (this.hydrationRequested) {
            void this.hydrate();
        }
    }

    protected persistCurrent(): Promise<void> {
        const key = this.currentWorkspaceKey();
        if (key === undefined || this.storage === undefined) {
            return Promise.resolve();
        }
        return this.enqueueWrite(key, this.entriesValue);
    }

    protected enqueueWrite(key: string, entries: readonly RecentModelEntry[]): Promise<void> {
        const storage = this.storage;
        if (storage === undefined) {
            return Promise.resolve();
        }
        const snapshot = serializeRecentModels(entries);
        const session = this.workspaceSession;
        const task = this.writeChain.then(async () => {
            if (session !== this.workspaceSession || this.currentWorkspaceKey() !== key) {
                return;
            }
            try {
                await storage.setData(RECENT_MODELS_STORAGE_KEY, snapshot);
            } catch {
                // Keep in-memory state authoritative; the next write persists a full snapshot.
            }
        });
        this.writeChain = task;
        return task;
    }
}
