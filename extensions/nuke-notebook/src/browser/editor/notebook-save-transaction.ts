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
 * Pure save transaction coordination for notebook models.
 *
 * The coordinator owns immutable snapshot capture, per-destination write
 * serialization, optimistic external-conflict detection and completion
 * classification. It deliberately has no dirty-state ownership and no Theia
 * imports so the save ordering rules can be tested in isolation.
 *
 * @module nuke-notebook/browser
 */

/** Clone callback used to capture an immutable document snapshot. */
export type NotebookSnapshotClone<T> = (snapshot: T) => T;

/** Context passed to a persist callback after serialization has been queued. */
export interface NotebookSavePersistContext {
    readonly uri: string;
    readonly revision: number;
    readonly expectedVersion?: string;
}

/** One save request for a destination URI. */
export interface NotebookSaveRequest<T = unknown> {
    /** Destination URI identity; writes are serialized per distinct string. */
    readonly uri: string;
    /** Monotonic document content revision captured with the snapshot. */
    readonly revision: number;
    /** Document snapshot source (or pre-captured immutable snapshot). */
    readonly snapshot: T;
    /** Serialize and persist the immutable snapshot. */
    readonly persist: (snapshot: T, context: NotebookSavePersistContext) => Promise<void>;
    /** Optional snapshot clone callback; defaults to a structural deep clone. */
    readonly cloneSnapshot?: NotebookSnapshotClone<T>;
    /** Last known storage version; when it differs from currentVersion the save conflicts. */
    readonly expectedVersion?: string | (() => string | undefined);
    /** Current storage version as a literal value or lazy reader. */
    readonly currentVersion?: string | (() => string | undefined | Promise<string | undefined>);
    /** Alternate lazy current-version reader. */
    readonly readCurrentVersion?: () => string | undefined | Promise<string | undefined>;
    /** Live document revision reader used to ignore stale completions. */
    readonly getCurrentRevision?: () => number;
}

export type NotebookSaveStatus = 'saved' | 'conflict' | 'failed' | 'superseded';

export interface NotebookSaveResult {
    readonly status: NotebookSaveStatus;
    readonly error?: unknown;
}

export interface NotebookSaveCoordinatorOptions<T = unknown> {
    readonly cloneSnapshot?: NotebookSnapshotClone<T>;
    /**
     * Classifies persistence rejections that mean external modification rather
     * than a generic write failure. Defaults to the Theia filesystem
     * `FILE_MODIFIED_SINCE` numeric result (3) or an explicit `conflict` flag.
     */
    readonly isConflictError?: (error: unknown) => boolean;
}

interface DestinationState {
    tail: Promise<void>;
    latestSequence: number;
}

const FILE_MODIFIED_SINCE_RESULT = 3;

function defaultIsConflictError(error: unknown): boolean {
    if (!error || typeof error !== 'object') {
        return false;
    }
    const candidate = error as { fileOperationResult?: unknown; conflict?: unknown };
    return candidate.fileOperationResult === FILE_MODIFIED_SINCE_RESULT || candidate.conflict === true;
}

/**
 * Capture a deep clone of a snapshot value. Plain JSON-like structures, arrays,
 * typed arrays and buffers are cloned structurally; class instances with opaque
 * binary payloads can be handled by supplying the clone callback.
 */
export function captureNotebookSnapshot<T>(value: T, clone?: NotebookSnapshotClone<T>): T {
    if (clone) {
        return clone(value);
    }
    return cloneStructuralValue(value, new WeakMap<object, unknown>()) as T;
}

function cloneStructuralValue(value: unknown, seen: WeakMap<object, unknown>): unknown {
    if (value === null || typeof value !== 'object') {
        return value;
    }
    if (value instanceof Date) {
        return new Date(value.getTime());
    }
    if (value instanceof ArrayBuffer) {
        return value.slice(0);
    }
    if (ArrayBuffer.isView(value)) {
        if (value instanceof DataView) {
            const copy = new ArrayBuffer(value.byteLength);
            new Uint8Array(copy).set(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
            return new DataView(copy);
        }
        return new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
    }
    if (Array.isArray(value)) {
        const existing = seen.get(value);
        if (existing) {
            return existing;
        }
        const result: unknown[] = [];
        seen.set(value, result);
        for (const entry of value) {
            result.push(cloneStructuralValue(entry, seen));
        }
        return result;
    }
    const existing = seen.get(value);
    if (existing) {
        return existing;
    }
    const result: Record<string, unknown> = {};
    seen.set(value, result);
    for (const [key, entry] of Object.entries(value)) {
        result[key] = cloneStructuralValue(entry, seen);
    }
    return result;
}

async function resolveCurrentVersion<T>(request: NotebookSaveRequest<T>): Promise<string | undefined> {
    if (request.readCurrentVersion) {
        return request.readCurrentVersion();
    }
    const current = request.currentVersion;
    if (typeof current === 'function') {
        return current();
    }
    return current;
}

/**
 * Serializes save transactions per destination and reports a bounded result
 * instead of rejecting persistence failures. Dirty state is owned by callers.
 */
export class NotebookSaveCoordinator<T = unknown> {
    private readonly destinationStates = new Map<string, DestinationState>();
    private readonly cloneSnapshot?: NotebookSnapshotClone<T>;
    private readonly isConflictError: (error: unknown) => boolean;
    private sequence = 0;

    constructor(options?: NotebookSaveCoordinatorOptions<T>) {
        this.cloneSnapshot = options?.cloneSnapshot;
        this.isConflictError = options?.isConflictError ?? defaultIsConflictError;
    }

    /** True while a destination has queued or running writes. */
    isSaving(uri: string): boolean {
        return this.destinationStates.has(uri);
    }

    /** Await the current chain for one destination, or all destinations. */
    async waitForIdle(uri?: string): Promise<void> {
        if (uri !== undefined) {
            await (this.destinationStates.get(uri)?.tail ?? Promise.resolve());
            return;
        }
        await Promise.all(Array.from(this.destinationStates.values(), (state) => state.tail));
    }

    /**
     * Queue one save for its destination. Snapshots are captured synchronously
     * before waiting on the destination chain; writes never overlap for the
     * same destination.
     */
    async save(request: NotebookSaveRequest<T>): Promise<NotebookSaveResult> {
        const sequence = ++this.sequence;
        const uri = String(request.uri);
        let snapshot: T;
        try {
            snapshot = captureNotebookSnapshot(request.snapshot, request.cloneSnapshot ?? this.cloneSnapshot);
        } catch (error) {
            return { status: 'failed', error };
        }
        let state = this.destinationStates.get(uri);
        if (state) {
            state.latestSequence = sequence;
        } else {
            state = { tail: Promise.resolve(), latestSequence: sequence };
            this.destinationStates.set(uri, state);
        }
        const destination = state;
        const previous = destination.tail;
        const run = async (): Promise<NotebookSaveResult> => {
            let expectedVersion: string | undefined;
            try {
                expectedVersion = typeof request.expectedVersion === 'function' ? request.expectedVersion() : request.expectedVersion;
            } catch (error) {
                return { status: 'failed', error };
            }
            if (expectedVersion !== undefined) {
                let currentVersion: string | undefined;
                try {
                    currentVersion = await resolveCurrentVersion(request);
                } catch (error) {
                    return { status: 'failed', error };
                }
                if (currentVersion !== expectedVersion) {
                    return {
                        status: 'conflict',
                        error: new Error(
                            `Notebook save conflict for ${uri}: expected version ${expectedVersion}, found ${currentVersion ?? 'missing'}`
                        )
                    };
                }
            }
            try {
                await request.persist(snapshot, { uri, revision: request.revision, expectedVersion });
            } catch (error) {
                if (this.isConflictError(error)) {
                    return { status: 'conflict', error };
                }
                return { status: 'failed', error };
            }
            if (destination.latestSequence > sequence) {
                return { status: 'superseded' };
            }
            if (request.getCurrentRevision) {
                let liveRevision: number;
                try {
                    liveRevision = request.getCurrentRevision();
                } catch (error) {
                    return { status: 'failed', error };
                }
                if (typeof liveRevision === 'number' && liveRevision !== request.revision) {
                    return { status: 'superseded' };
                }
            }
            return { status: 'saved' };
        };
        const task = previous.then(run, run);
        const tail = task.then(
            () => undefined,
            () => undefined
        );
        destination.tail = tail;
        void tail.then(() => {
            if (this.destinationStates.get(uri) === destination && destination.tail === tail) {
                this.destinationStates.delete(uri);
            }
        });
        return task;
    }
}
