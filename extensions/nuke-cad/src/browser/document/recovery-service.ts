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
 * Workspace-scoped local recovery service for unsaved CAD work.
 *
 * Captures committed document JSON and optional stable sketch envelopes at
 * meaningful, debounced safe points; serializes writes per draft; applies
 * capacity/retention policy without silently evicting live/unreviewed work;
 * clears only matching revisions on accepted save/close/replacement
 * boundaries; and restores validated/migrated copies as fresh dirty documents
 * with no backing URI or history and with the source path kept separately.
 *
 * This service never writes the original `.nuke-cad` file and never stores
 * recovery content in preferences, recent-model lists, logs, or script files.
 *
 * @module nuke-cad/browser/document
 */

import type { NukeCadDocument, SketchDef, ValidationIssue } from '../../common/cad-document';
import {
    canonicalRecoverySourceUri,
    decodeRecoveryRecord,
    describeRecoveryDraft,
    describeRecoveryDrafts,
    makeRecoveryRecord,
    normalizeRecoveryWorkspaceId,
    parseRecoveryDocumentJson,
    parseRecoveryRecordKey,
    planRecoveryCapacity,
    planRecoveryRetention,
    recoveryDraftToken,
    recoveryDraftTokenMatches,
    recoveryRecordBytes,
    recoveryRecordKey,
    resolveRecoveryPolicy,
    shouldClearRecoveryOnBoundary,
    shouldClearRecoveryOnSave,
    suggestedRecoveryCopyName,
    validateRecoverySketchEnvelope,
    type DecodedRecoveryRecord,
    type RecoveryDecodeFailureReason,
    type RecoveryDescriptorOptions,
    type RecoveryDraftDescriptor,
    type RecoveryDraftToken,
    type RecoveryPolicy,
    type RecoveryRecord,
    type RecoverySketchEnvelope,
    type RecoverySketchMode,
    type RecoverySourceStatus
} from './recovery-model';
import {
    IndexedDbRecoveryStorage,
    type RecoveryStorageAdapter,
    type RecoveryStorageEntry,
    type RecoveryStorageProbe,
    type RecoveryStorageStatus
} from './recovery-storage';

/** Document-store surface observed by the recovery service. */
export interface RecoveryDocumentStore {
    readonly document: NukeCadDocument | undefined;
    readonly documentEpoch: number;
    readonly revision: number;
    readonly uri: string | undefined;
    readonly dirty: boolean;
    toJson(): string | undefined;
    onChange(listener: () => void): () => void;
}

/** Normalized workspace scope for recovery storage. */
export interface RecoveryWorkspace {
    /** Stable workspace identity (for example the workspace root URI). */
    readonly id: string;
    /** Human-readable workspace label shown in descriptors. */
    readonly label?: string;
    /** Optional filesystem root used for relative-asset diagnostics. */
    readonly rootPath?: string;
}

/** Stable sketch source signal compatible with SketchModeController. */
export interface RecoveryStableSketchEvent {
    readonly sequence: number;
    readonly sketch: SketchDef;
}

/** Narrow read-only sketch source interface the coordinator can adapt from SketchModeController. */
export interface RecoverySketchSource {
    getStableSketch(): SketchDef | undefined;
    getStableSketchSequence(): number;
    onStableSketch?(listener: (event: RecoveryStableSketchEvent) => void): () => void;
}

/** Optional registration describing the active sketch session. */
export interface RecoverySketchRegistration {
    readonly mode: RecoverySketchMode;
    readonly sketchId: string;
    readonly datumId: string;
    readonly baselineRevision: number;
    readonly baselineSequence?: number;
    readonly source: RecoverySketchSource;
}

/** Options for constructing a {@link RecoveryService}. */
export interface RecoveryServiceOptions {
    readonly store?: RecoveryDocumentStore;
    /** Storage adapter; defaults to the browser profile IndexedDB adapter. */
    readonly storage?: RecoveryStorageAdapter;
    readonly workspace?: RecoveryWorkspace;
    readonly clock?: () => number;
    readonly policy?: Partial<RecoveryPolicy>;
    /** Stable per-window/session writer id; generated when omitted. */
    readonly writerId?: string;
    /** Preference gate (`nukeCad.keepLocalRecovery`), default opt-in off. */
    readonly enabled?: boolean;
    /** Persistent draft-id generator (injectable for deterministic tests). */
    readonly createId?: () => string;
    /** Optional saved-source version/identity provider for source-changed warnings. */
    readonly sourceVersionProvider?: (sourceUri: string) => string | undefined;
    readonly sourceIdentityProvider?: (sourceUri: string) => string | undefined;
    readonly writerLabels?: Readonly<Record<string, string>>;
    readonly workspaceLabel?: string;
}

/** Recovery service status snapshot exposed to UI/integration. */
export interface RecoveryServiceStatus {
    readonly started: boolean;
    readonly enabled: boolean;
    readonly workspaceId?: string;
    readonly workspaceLabel?: string;
    readonly storage: RecoveryStorageProbe;
    readonly lastError?: string;
    readonly lastWriteAt?: number;
    readonly pendingCapture: boolean;
    readonly draftCount: number;
    readonly invalidCount: number;
    readonly overCapacity: boolean;
    readonly requiresPurgeDecision: boolean;
    readonly activeDraftId?: string;
}

/** Invalid/corrupted stored entry discovered while listing (kept for explicit cleanup). */
export interface RecoveryInvalidDraft {
    readonly key: string;
    readonly reason: RecoveryDecodeFailureReason | 'key-mismatch';
    readonly error: string;
}

/** Result of listing/recovering drafts for one workspace. */
export interface RecoveryListResult {
    readonly ok: boolean;
    readonly status: RecoveryStorageStatus;
    readonly drafts: readonly RecoveryDraftDescriptor[];
    readonly invalid: readonly RecoveryInvalidDraft[];
    readonly warnings: readonly string[];
    readonly error?: string;
    readonly workspaceId?: string;
}

/** Selector for a draft row action; token fields imply stale-list protection. */
export interface RecoveryDraftSelector {
    readonly draftId: string;
    readonly writerId?: string;
    readonly sequence?: number;
    readonly updatedAt?: number;
}

/** Failure result for discard/cleanup-style actions. */
export interface RecoveryActionFailure {
    readonly ok: false;
    readonly reason:
        'not-found' | 'ambiguous' | 'stale' | 'invalid' | 'unsupported-version' | 'storage-unavailable' | 'no-workspace' | 'failed';
    readonly error: string;
    readonly issues?: readonly ValidationIssue[];
    readonly current?: RecoveryDraftDescriptor;
    readonly storageStatus?: RecoveryStorageStatus;
}

/** Result of explicit discard or workspace cleanup. */
export type RecoveryActionResult =
    { readonly ok: true; readonly deleted: number; readonly status: RecoveryStorageStatus } | RecoveryActionFailure;

/** Result of enabling/disabling the preference gate. */
export interface RecoveryEnabledChange {
    readonly enabled: boolean;
    readonly storedDraftCount: number;
    readonly purged: number;
    readonly requiresPurgeDecision: boolean;
    readonly status: RecoveryStorageStatus;
    readonly error?: string;
}

/** Stable sketch restoration hint returned by a successful restore. */
export interface RecoverySketchRestoreHint {
    readonly mode: RecoverySketchMode;
    readonly sketchId: string;
    readonly datumId: string;
    readonly baselineRevision: number;
    readonly baselineSequence: number;
    readonly sketch: SketchDef;
}

/** Restored recovery result; always a fresh dirty document with no backing URI. */
export interface RecoveryRestoreSuccess {
    readonly ok: true;
    readonly document: NukeCadDocument;
    readonly documentJson: string;
    readonly dirty: true;
    readonly displayName: string;
    readonly suggestedCopyName: string;
    /** Source file kept separate from the restored document's (absent) backing URI. */
    readonly sourceUri?: string;
    readonly sourceStatus: RecoverySourceStatus;
    readonly sourceChanged: boolean | undefined;
    readonly sourceWarning?: string;
    readonly migratedFrom?: number;
    readonly sketchHint?: RecoverySketchRestoreHint;
    readonly warnings: readonly string[];
    readonly draftId: string;
    readonly writerId: string;
    readonly token: RecoveryDraftToken;
    /** Caller must require an explicit destination before rebuild/save. */
    readonly requiresExplicitDestination: true;
}

export type RecoveryRestoreResult = RecoveryRestoreSuccess | RecoveryActionFailure;

interface StoreStateSnapshot {
    readonly hasDocument: boolean;
    readonly epoch: number;
    readonly revision: number;
    readonly uri?: string;
    readonly dirty: boolean;
    readonly documentJson?: string;
    readonly documentName?: string;
}

interface CaptureCandidate {
    readonly workspaceId: string;
    readonly documentJson: string;
    readonly displayName: string;
    readonly sourceUri?: string;
    readonly sourceVersion?: string;
    readonly sourceIdentity?: string;
    readonly revision: number;
    readonly documentEpoch: number;
    readonly dirty: boolean;
    readonly stableSketchSequence: number;
    readonly documentVersion: number;
    readonly sketch?: RecoverySketchEnvelope;
    readonly signature: string;
}

interface StableSketchSnapshot {
    readonly sequence: number;
    readonly sketch: SketchDef;
}

interface SketchRegistrationState {
    readonly registration: RecoverySketchRegistration;
    unsubscribe?: () => void;
    /** Latest completed/stable snapshot captured at event time, not at write time. */
    latestStable?: StableSketchSnapshot;
}

function defaultRandomId(prefix: string): string {
    const cryptoValue = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
    if (cryptoValue?.randomUUID !== undefined) {
        return cryptoValue.randomUUID();
    }
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function canonicalSketchJson(value: unknown): string {
    if (Array.isArray(value)) {
        return `[${value.map((item) => canonicalSketchJson(item)).join(',')}]`;
    }
    if (typeof value === 'object' && value !== null) {
        const record = value as Record<string, unknown>;
        return `{${Object.keys(record)
            .sort()
            .map((key) => `${JSON.stringify(key)}:${canonicalSketchJson(record[key])}`)
            .join(',')}}`;
    }
    return JSON.stringify(value);
}

function sameSketch(left: SketchDef, right: SketchDef): boolean {
    return canonicalSketchJson(left) === canonicalSketchJson(right);
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function statusProbeFrom(status: RecoveryStorageStatus, error?: string): RecoveryStorageProbe {
    return {
        available: status !== 'unavailable' && status !== 'blocked',
        status,
        ...(error !== undefined ? { reason: error } : {})
    };
}

/**
 * Recovery draft capture/listing/restore service.
 *
 * Singleton-ready: construct once per window with the singleton document store,
 * workspace identity, preference gate, and storage adapter; call `start()` and
 * `dispose()`. The service is deliberately independent of Theia widgets so it
 * can be exercised with fake clocks and in-memory storage in tests.
 */
export class RecoveryService {
    protected readonly store?: RecoveryDocumentStore;
    protected readonly storage: RecoveryStorageAdapter;
    protected readonly clock: () => number;
    protected readonly policy: RecoveryPolicy;
    protected readonly writerIdValue: string;
    protected readonly createId: () => string;
    protected readonly sourceVersionProvider?: (sourceUri: string) => string | undefined;
    protected readonly sourceIdentityProvider?: (sourceUri: string) => string | undefined;
    protected readonly writerLabels?: Readonly<Record<string, string>>;
    protected readonly workspaceLabelOverride?: string;
    protected enabledValue: boolean;
    protected startedValue = false;
    protected workspaceValue?: RecoveryWorkspace;
    protected previousStoreState?: StoreStateSnapshot;
    protected storeUnsubscribe?: () => void;
    protected sketchRegistration?: SketchRegistrationState;
    protected captureTimer?: ReturnType<typeof setTimeout>;
    protected dirtySince?: number;
    protected scheduledSignature?: string;
    protected lastPersistedSignature?: string;
    protected inFlightSignature?: string;
    protected suppressedSignature?: string;
    protected activeDraftIdValue?: string;
    protected activeDraftSequence = 0;
    protected activeDraftCreatedAt?: number;
    protected captureEpoch = 0;
    protected operationChain: Promise<void> = Promise.resolve();
    protected maintenanceChain: Promise<void> = Promise.resolve();
    protected readonly knownSourceVersions = new Map<string, string>();
    protected statusProbe: RecoveryStorageProbe = { available: true, status: 'available' };
    protected lastError?: string;
    protected lastWriteAt?: number;
    protected cachedDecoded: DecodedRecoveryRecord[] = [];
    protected cachedDrafts: RecoveryDraftDescriptor[] = [];
    protected cachedInvalid: RecoveryInvalidDraft[] = [];
    protected overCapacity = false;
    protected requiresPurgeDecisionValue = false;
    protected readonly listeners = new Set<() => void>();

    constructor(options: RecoveryServiceOptions = {}) {
        this.store = options.store;
        this.storage = options.storage ?? new IndexedDbRecoveryStorage();
        this.clock = options.clock ?? (() => Date.now());
        this.policy = resolveRecoveryPolicy(options.policy);
        this.writerIdValue = options.writerId ?? defaultRandomId('writer');
        this.enabledValue = options.enabled ?? false;
        this.createId = options.createId ?? (() => defaultRandomId('draft'));
        this.sourceVersionProvider = options.sourceVersionProvider;
        this.sourceIdentityProvider = options.sourceIdentityProvider;
        this.writerLabels = options.writerLabels;
        this.workspaceLabelOverride = options.workspaceLabel;
        if (options.workspace !== undefined) {
            const id = normalizeRecoveryWorkspaceId(options.workspace.id);
            if (id === undefined) {
                throw new Error('Recovery workspace id must be a non-empty identity string.');
            }
            this.workspaceValue = { ...options.workspace, id };
        }
    }

    /** Stable writer id for this service window/session. */
    get writerId(): string {
        return this.writerIdValue;
    }

    /** Current preference-gate value. */
    get enabled(): boolean {
        return this.enabledValue;
    }

    /** Resolved recovery policy. */
    get policyValue(): RecoveryPolicy {
        return this.policy;
    }

    /** Remember the last observed source-file version for change warnings. */
    rememberSourceVersion(sourceUri: string, version: string | undefined): void {
        const key = canonicalRecoverySourceUri(sourceUri) ?? sourceUri;
        if (version !== undefined && version.length > 0) {
            this.knownSourceVersions.set(key, version);
        } else {
            this.knownSourceVersions.delete(key);
        }
    }

    /** Current workspace scope. */
    get workspace(): RecoveryWorkspace | undefined {
        return this.workspaceValue;
    }

    /** Current status snapshot. */
    getStatus(): RecoveryServiceStatus {
        const workspaceLabel = this.workspaceDisplayLabel();
        return {
            started: this.startedValue,
            enabled: this.enabledValue,
            ...(this.workspaceValue !== undefined ? { workspaceId: this.workspaceValue.id } : {}),
            ...(workspaceLabel !== undefined ? { workspaceLabel } : {}),
            storage: this.statusProbe,
            ...(this.lastError !== undefined ? { lastError: this.lastError } : {}),
            ...(this.lastWriteAt !== undefined ? { lastWriteAt: this.lastWriteAt } : {}),
            pendingCapture: this.captureTimer !== undefined || this.dirtySince !== undefined,
            draftCount: this.cachedDrafts.length,
            invalidCount: this.cachedInvalid.length,
            overCapacity: this.overCapacity,
            requiresPurgeDecision: this.requiresPurgeDecisionValue,
            ...(this.activeDraftIdValue !== undefined ? { activeDraftId: this.activeDraftIdValue } : {})
        };
    }

    /** Subscribe to status/list changes (not selection/UI noise). */
    onChange(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    /** Start storage probing, store subscription, and workspace hydration. */
    async start(): Promise<RecoveryServiceStatus> {
        if (this.startedValue) {
            return this.getStatus();
        }
        this.startedValue = true;
        if (this.store !== undefined) {
            this.previousStoreState = this.readStoreSnapshot();
            this.storeUnsubscribe = this.store.onChange(() => this.handleStoreChange());
        }
        this.attachSketchSubscription();
        this.statusProbe = await this.storage.probe();
        if (this.workspaceValue !== undefined) {
            await this.refreshDraftsInternal(true, this.clock());
        }
        if (this.enabledValue) {
            this.scheduleCaptureFromCurrent();
        }
        this.emitChange();
        return this.getStatus();
    }

    /**
     * Adopt a restored draft as this writer's active draft so subsequent
     * captures update the same record (and a matching save can clear it).
     */
    adoptRestoredDraft(draftId: string, sequence: number, createdAt: number): void {
        this.activeDraftIdValue = draftId;
        this.activeDraftSequence = sequence;
        this.activeDraftCreatedAt = createdAt;
        this.lastPersistedSignature = undefined;
        this.suppressedSignature = undefined;
    }

    /** Stop timers and subscriptions, waiting for in-flight operations. */
    async stop(): Promise<void> {
        if (!this.startedValue) {
            return;
        }
        this.startedValue = false;
        this.cancelScheduledCapture();
        this.storeUnsubscribe?.();
        this.storeUnsubscribe = undefined;
        this.detachSketchSubscription();
        await Promise.all([this.operationChain, this.maintenanceChain]);
        this.emitChange();
    }

    /** Stop, dispose storage resources, and clear listeners; idempotent. */
    async dispose(): Promise<void> {
        await this.stop();
        this.storage.dispose();
        this.listeners.clear();
        this.sketchRegistration?.unsubscribe?.();
        this.sketchRegistration = undefined;
    }

    /**
     * Update the preference gate (`nukeCad.keepLocalRecovery`).
     *
     * Enabling starts capture on the next meaningful change. Disabling always
     * stops scheduling. Existing drafts are preserved unless `purgeExisting`
     * is explicitly true; omitting that choice marks `requiresPurgeDecision`
     * when drafts exist so the caller can ask the user instead of silently
     * deleting copies. Passing `purgeExisting: false` explicitly acknowledges
     * keeping them.
     */
    async setEnabled(enabled: boolean, options: { readonly purgeExisting?: boolean } = {}): Promise<RecoveryEnabledChange> {
        if (enabled) {
            this.enabledValue = true;
            this.requiresPurgeDecisionValue = false;
            if (this.startedValue) {
                this.scheduleCaptureFromCurrent();
            }
            this.emitChange();
            return {
                enabled: true,
                storedDraftCount: this.cachedDrafts.length + this.cachedInvalid.length,
                purged: 0,
                requiresPurgeDecision: false,
                status: this.statusProbe.status
            };
        }
        this.enabledValue = false;
        this.cancelScheduledCapture();
        this.suppressedSignature = undefined;
        this.captureEpoch += 1;
        let storedDraftCount = this.cachedDrafts.length + this.cachedInvalid.length;
        let status = this.statusProbe.status;
        let error: string | undefined;
        if (this.startedValue && this.workspaceValue !== undefined) {
            const listed = await this.storage.list(this.workspaceValue.id);
            status = listed.status;
            if (listed.ok) {
                storedDraftCount = listed.entries.length;
            } else {
                error = listed.error;
            }
        }
        let purged = 0;
        if (options.purgeExisting === true) {
            if (this.workspaceValue !== undefined) {
                const result = await this.clearWorkspaceDrafts();
                if (result.ok) {
                    purged = result.deleted;
                } else {
                    error = result.error;
                }
                status = this.statusProbe.status;
            }
            this.requiresPurgeDecisionValue = false;
        } else if (options.purgeExisting === false) {
            this.requiresPurgeDecisionValue = false;
        } else {
            this.requiresPurgeDecisionValue = storedDraftCount > 0;
        }
        this.emitChange();
        return {
            enabled: false,
            storedDraftCount,
            purged,
            requiresPurgeDecision: this.requiresPurgeDecisionValue,
            status,
            ...(error !== undefined ? { error } : {})
        };
    }

    /**
     * Change the workspace scope. In-flight operations for the old scope are
     * ignored for cache state; new captures target the new workspace partition.
     */
    async setWorkspace(workspace: RecoveryWorkspace | undefined): Promise<void> {
        if (workspace === undefined) {
            if (this.workspaceValue === undefined) {
                return;
            }
            this.cancelScheduledCapture();
            this.detachSketchSubscription();
            this.sketchRegistration = undefined;
            this.captureEpoch += 1;
            this.resetActiveDraftTracking();
            this.workspaceValue = undefined;
            this.cachedDecoded = [];
            this.cachedDrafts = [];
            this.cachedInvalid = [];
            this.overCapacity = false;
            this.emitChange();
            return;
        }
        const id = normalizeRecoveryWorkspaceId(workspace.id);
        if (id === undefined) {
            throw new Error('Recovery workspace id must be a non-empty identity string.');
        }
        const next: RecoveryWorkspace = { ...workspace, id };
        if (this.workspaceValue?.id === id) {
            this.workspaceValue = next;
            this.emitChange();
            return;
        }
        this.cancelScheduledCapture();
        this.detachSketchSubscription();
        this.sketchRegistration = undefined;
        this.captureEpoch += 1;
        this.resetActiveDraftTracking();
        this.workspaceValue = next;
        this.cachedDecoded = [];
        this.cachedDrafts = [];
        this.cachedInvalid = [];
        this.overCapacity = false;
        this.previousStoreState = this.readStoreSnapshot();
        this.emitChange();
        if (this.startedValue) {
            await this.refreshDraftsInternal(true, this.clock());
            if (this.enabledValue) {
                this.scheduleCaptureFromCurrent();
            }
        }
    }

    /**
     * Register the active sketch session source for stable-envelope capture.
     *
     * The coordinator adapts SketchModeController (`getStableSketchSnapshot`,
     * `getStableSketchSequence`, `onStableSketch`) to `RecoverySketchSource`
     * and supplies the new/edit marker, stable id, datum, baseline revision
     * and baseline sequence. Returns an unregister callback.
     */
    registerSketchSource(registration: RecoverySketchRegistration | undefined): () => void {
        this.detachSketchSubscription();
        let state: SketchRegistrationState | undefined;
        if (registration !== undefined) {
            state = { registration };
            this.seedLatestStableSketch(state);
        }
        this.sketchRegistration = state;
        this.attachSketchSubscription();
        if (this.startedValue && this.enabledValue) {
            this.scheduleCaptureFromCurrent();
        }
        return () => {
            if (this.sketchRegistration?.registration === registration) {
                this.unregisterSketchSource();
            }
        };
    }

    private unregisterSketchSource(): void {
        this.detachSketchSubscription();
        this.sketchRegistration = undefined;
        if (this.startedValue && this.enabledValue) {
            this.scheduleCaptureFromCurrent();
        }
    }

    private seedLatestStableSketch(state: SketchRegistrationState): void {
        try {
            const sketch = state.registration.source.getStableSketch();
            const sequence = state.registration.source.getStableSketchSequence();
            if (sketch !== undefined && Number.isFinite(sequence) && sequence >= 0) {
                state.latestStable = {
                    sequence: Math.floor(sequence),
                    sketch: JSON.parse(JSON.stringify(sketch)) as SketchDef
                };
            }
        } catch {
            // A failing seed leaves the first stable event to populate the cache.
        }
    }

    private recordStableSketch(state: SketchRegistrationState, event: RecoveryStableSketchEvent | undefined): void {
        if (event === undefined || event.sketch === undefined) {
            return;
        }
        if (!Number.isFinite(event.sequence) || event.sequence < 0) {
            return;
        }
        try {
            state.latestStable = {
                sequence: Math.floor(event.sequence),
                sketch: JSON.parse(JSON.stringify(event.sketch)) as SketchDef
            };
        } catch {
            // Ignore non-serializable sketch events; the previous stable snapshot stays valid.
        }
    }

    private attachSketchSubscription(): void {
        const state = this.sketchRegistration;
        if (state === undefined || state.unsubscribe !== undefined) {
            return;
        }
        const subscribe = state.registration.source.onStableSketch;
        if (subscribe === undefined) {
            return;
        }
        try {
            state.unsubscribe = subscribe.call(state.registration.source, (event) => {
                if (this.sketchRegistration !== state) {
                    return;
                }
                // Pin the exact completed snapshot now; the live sketch may be in
                // the middle of a new gesture by the time the debounced write runs.
                this.recordStableSketch(state, event);
                if (this.startedValue && this.enabledValue) {
                    this.scheduleCaptureFromCurrent();
                }
            });
        } catch (error) {
            this.lastError = `Sketch recovery subscription failed: ${errorMessage(error)}`;
        }
    }

    private detachSketchSubscription(): void {
        const state = this.sketchRegistration;
        if (state?.unsubscribe !== undefined) {
            try {
                state.unsubscribe();
            } catch {
                // Listener release is best effort.
            }
            state.unsubscribe = undefined;
        }
    }

    /** List drafts for the current workspace, validate records, and apply retention cleanup. */
    async listDrafts(options: { readonly now?: number } = {}): Promise<RecoveryListResult> {
        return this.enqueueMaintenance(() => this.refreshDraftsInternal(true, options.now ?? this.clock()));
    }

    /** Alias for {@link listDrafts}. */
    refreshDrafts(options: { readonly now?: number } = {}): Promise<RecoveryListResult> {
        return this.listDrafts(options);
    }

    /** Cached descriptors from the last list/capture refresh (newest first). */
    getCachedDrafts(): readonly RecoveryDraftDescriptor[] {
        return [...this.cachedDrafts];
    }

    /** Latest non-expired cached draft descriptor, if any. */
    getLatestRecoverableDraft(): RecoveryDraftDescriptor | undefined {
        return this.cachedDrafts.find((descriptor) => !descriptor.expired);
    }

    /** Force any pending meaningful capture now and wait for all queued operations. */
    async flush(): Promise<RecoveryServiceStatus> {
        this.cancelScheduledCapture();
        if (this.startedValue && this.enabledValue && this.workspaceValue !== undefined && this.store !== undefined) {
            await this.enqueueCapture();
        }
        await Promise.all([this.operationChain, this.maintenanceChain]);
        return this.getStatus();
    }

    /** Wait for queued operations without forcing a new capture. */
    async whenIdle(): Promise<void> {
        await Promise.all([this.operationChain, this.maintenanceChain]);
    }

    /**
     * Explicitly discard one draft.
     *
     * Selector token fields or `options.expected` protect against stale list
     * actions: if the stored sequence/timestamp changed, the action is refused
     * and the newer record stays intact.
     */
    async discardDraft(
        selector: RecoveryDraftSelector,
        options: { readonly expected?: RecoveryDraftToken; readonly now?: number } = {}
    ): Promise<RecoveryActionResult> {
        return this.enqueueMaintenance(async () => {
            const workspaceId = this.workspaceValue?.id;
            if (workspaceId === undefined) {
                return { ok: false, reason: 'no-workspace', error: 'No workspace is active for recovery drafts.' };
            }
            const listed = await this.storage.list(workspaceId);
            if (!listed.ok) {
                this.statusProbe = statusProbeFrom(listed.status, listed.error);
                this.emitChange();
                return {
                    ok: false,
                    reason: listed.status === 'unavailable' || listed.status === 'blocked' ? 'storage-unavailable' : 'failed',
                    error: listed.error ?? 'Recovery storage is unavailable.',
                    storageStatus: listed.status
                };
            }
            const now = options.now ?? this.clock();
            const expected = this.expectedToken(selector, options.expected);
            const matched = this.matchStoredRecords(listed.entries, workspaceId, selector, expected);
            if (!matched.ok) {
                return matched;
            }
            const { entry, decoded } = matched;
            if (decoded === undefined) {
                const failure = decodeRecoveryRecord(entry.value);
                return {
                    ok: false,
                    reason: 'invalid',
                    error: failure.ok ? 'Recovery record could not be selected.' : failure.error,
                    ...(failure.ok ? {} : { issues: failure.issues })
                };
            }
            if (expected !== undefined && !recoveryDraftTokenMatches(decoded.record, expected)) {
                const current = describeRecoveryDraft(decoded, this.descriptorOptions(now, [decoded.record]));
                return { ok: false, reason: 'stale', error: 'The recovery draft changed since it was listed.', current };
            }
            const recordKey = recoveryRecordKey(decoded.record);
            const activeKey = this.currentActiveDraftKey();
            const isActive =
                this.workspaceValue?.id === workspaceId &&
                (activeKey === recordKey ||
                    (this.activeDraftIdValue !== undefined &&
                        decoded.record.draftId === this.activeDraftIdValue &&
                        decoded.record.writerId === this.writerIdValue));
            const suppressed = isActive ? this.buildCaptureCandidate(now)?.signature : undefined;
            if (isActive) {
                this.cancelScheduledCapture();
                // Invalidate any in-flight capture write before deleting so its
                // delayed completion is compensated by the storage tombstone.
                this.captureEpoch += 1;
            }
            const deleted = await this.storage.deleteIf(workspaceId, entry.key, this.recordDeleteMatcher(decoded.record, entry.key));
            if (!deleted.ok) {
                this.statusProbe = statusProbeFrom(deleted.status, deleted.error);
                this.lastError = deleted.error;
                this.emitChange();
                return {
                    ok: false,
                    reason: deleted.status === 'unavailable' || deleted.status === 'blocked' ? 'storage-unavailable' : 'failed',
                    error: deleted.error ?? 'Failed to delete the recovery draft.',
                    storageStatus: deleted.status
                };
            }
            if (!deleted.deleted) {
                if (isActive && this.startedValue && this.enabledValue && this.workspaceValue?.id === workspaceId) {
                    this.scheduleCaptureFromCurrent();
                }
                await this.refreshDraftsInternal(false, now);
                const current = this.cachedDrafts.find(
                    (draft) =>
                        draft.key === entry.key ||
                        (draft.draftId === decoded.record.draftId &&
                            (expected?.writerId ?? selector.writerId) !== undefined &&
                            draft.writerId === (expected?.writerId ?? selector.writerId))
                );
                return {
                    ok: false,
                    reason: 'stale',
                    error: 'The recovery draft changed since it was listed.',
                    ...(current !== undefined ? { current } : {})
                };
            }
            this.statusProbe = { available: true, status: 'available' };
            this.lastError = undefined;
            if (isActive) {
                this.suppressedSignature = suppressed;
                this.resetActiveDraftTracking();
            }
            await this.refreshDraftsInternal(false, now);
            return { ok: true, deleted: 1, status: 'available' };
        });
    }

    /**
     * Explicitly purge every recovery record (including corrupted entries) in
     * the current workspace partition. Never touches source files.
     */
    async clearWorkspaceDrafts(): Promise<RecoveryActionResult> {
        return this.enqueueMaintenance(async () => {
            const workspaceId = this.workspaceValue?.id;
            if (workspaceId === undefined) {
                return { ok: false, reason: 'no-workspace', error: 'No workspace is active for recovery drafts.' };
            }
            const listed = await this.storage.list(workspaceId);
            if (!listed.ok) {
                this.statusProbe = statusProbeFrom(listed.status, listed.error);
                this.emitChange();
                return {
                    ok: false,
                    reason: listed.status === 'unavailable' || listed.status === 'blocked' ? 'storage-unavailable' : 'failed',
                    error: listed.error ?? 'Recovery storage is unavailable.',
                    storageStatus: listed.status
                };
            }
            this.cancelScheduledCapture();
            const suppressed = this.enabledValue ? this.buildCaptureCandidate(this.clock())?.signature : undefined;
            // Invalidate any in-flight capture write before clearing so its
            // delayed completion cannot resurrect a cleared workspace record.
            this.captureEpoch += 1;
            const cleared = await this.storage.clearWorkspace(workspaceId);
            if (!cleared.ok) {
                this.statusProbe = statusProbeFrom(cleared.status, cleared.error);
                this.lastError = cleared.error;
                this.emitChange();
                return {
                    ok: false,
                    reason: cleared.status === 'unavailable' || cleared.status === 'blocked' ? 'storage-unavailable' : 'failed',
                    error: cleared.error ?? 'Failed to clear recovery drafts.',
                    storageStatus: cleared.status
                };
            }
            this.statusProbe = { available: true, status: 'available' };
            this.lastError = undefined;
            this.suppressedSignature = suppressed;
            this.resetActiveDraftTracking();
            this.cachedDecoded = [];
            this.cachedDrafts = [];
            this.cachedInvalid = [];
            this.overCapacity = false;
            this.requiresPurgeDecisionValue = false;
            this.emitChange();
            return { ok: true, deleted: listed.entries.length, status: 'available' };
        });
    }

    /**
     * Validate/migrate a stored draft and return a fresh dirty document copy.
     *
     * The draft is never deleted by restore; it stays until an explicit discard
     * or a later matching save boundary. The original source URI is returned
     * separately and is never installed as the restored document's URI.
     */
    async restoreDraft(
        selector: RecoveryDraftSelector,
        options: { readonly expected?: RecoveryDraftToken; readonly now?: number; readonly currentSourceVersion?: string } = {}
    ): Promise<RecoveryRestoreResult> {
        return this.enqueueMaintenance(async () => {
            const workspaceId = this.workspaceValue?.id;
            if (workspaceId === undefined) {
                return { ok: false, reason: 'no-workspace', error: 'No workspace is active for recovery drafts.' };
            }
            const listed = await this.storage.list(workspaceId);
            if (!listed.ok) {
                this.statusProbe = statusProbeFrom(listed.status, listed.error);
                this.emitChange();
                return {
                    ok: false,
                    reason: listed.status === 'unavailable' || listed.status === 'blocked' ? 'storage-unavailable' : 'failed',
                    error: listed.error ?? 'Recovery storage is unavailable.',
                    storageStatus: listed.status
                };
            }
            const now = options.now ?? this.clock();
            const expected = this.expectedToken(selector, options.expected);
            const matched = this.matchStoredRecords(listed.entries, workspaceId, selector, expected);
            if (!matched.ok) {
                return matched;
            }
            const { entry, decoded } = matched;
            if (decoded === undefined) {
                const failure = decodeRecoveryRecord(entry.value);
                if (failure.ok) {
                    return { ok: false, reason: 'invalid', error: 'Recovery record could not be decoded.' };
                }
                const reason: RecoveryActionFailure['reason'] =
                    failure.reason === 'unsupported-version'
                        ? 'unsupported-version'
                        : failure.reason === 'invalid-document'
                          ? 'invalid'
                          : 'invalid';
                return { ok: false, reason, error: failure.error, issues: failure.issues };
            }
            if (expected !== undefined && !recoveryDraftTokenMatches(decoded.record, expected)) {
                const current = describeRecoveryDraft(decoded, this.descriptorOptions(now, [decoded.record]));
                return { ok: false, reason: 'stale', error: 'The recovery draft changed since it was listed.', current };
            }
            // Validate the document again at restore time so even a direct
            // storage injection is migrated/validated before returning.
            const validated = parseRecoveryDocumentJson(decoded.record.documentJson);
            if (!validated.ok) {
                return { ok: false, reason: 'invalid', error: validated.error, issues: validated.issues };
            }
            const document = JSON.parse(JSON.stringify(validated.document)) as NukeCadDocument;
            const record = decoded.record;
            const sourceUri = record.sourceUri;
            const currentSourceVersion =
                options.currentSourceVersion ?? (sourceUri !== undefined ? this.providerVersion(sourceUri) : undefined);
            const descriptor = describeRecoveryDraft(decoded, this.descriptorOptions(now, [record], currentSourceVersion));
            const warnings = [...descriptor.warnings];
            const sketch = decoded.sketch;
            const sketchHint: RecoverySketchRestoreHint | undefined =
                sketch !== undefined
                    ? {
                          mode: sketch.mode,
                          sketchId: sketch.sketchId,
                          datumId: sketch.datumId,
                          baselineRevision: sketch.baselineRevision,
                          baselineSequence: sketch.baselineSequence,
                          sketch: JSON.parse(JSON.stringify(sketch.sketch)) as SketchDef
                      }
                    : undefined;
            return {
                ok: true,
                document,
                documentJson: JSON.stringify(document, null, 2),
                dirty: true,
                displayName: record.displayName,
                suggestedCopyName: suggestedRecoveryCopyName(record.displayName),
                ...(sourceUri !== undefined ? { sourceUri } : {}),
                sourceStatus: descriptor.sourceStatus,
                sourceChanged: descriptor.sourceChanged,
                ...(descriptor.sourceWarning !== undefined ? { sourceWarning: descriptor.sourceWarning } : {}),
                ...(validated.migratedFrom !== undefined ? { migratedFrom: validated.migratedFrom } : {}),
                ...(sketchHint !== undefined ? { sketchHint } : {}),
                warnings,
                draftId: record.draftId,
                writerId: record.writerId,
                token: recoveryDraftToken(record),
                requiresExplicitDestination: true
            };
        });
    }

    protected enqueueOperation<T>(task: () => Promise<T>): Promise<T> {
        const run = this.operationChain.then(task, task);
        this.operationChain = run.then(
            () => undefined,
            (error) => {
                this.lastError = errorMessage(error);
                this.emitChange();
                return undefined;
            }
        );
        return run;
    }

    protected enqueueMaintenance<T>(task: () => Promise<T>): Promise<T> {
        const run = this.maintenanceChain.then(task, task);
        this.maintenanceChain = run.then(
            () => undefined,
            (error) => {
                this.lastError = errorMessage(error);
                this.emitChange();
                return undefined;
            }
        );
        return run;
    }

    protected emitChange(): void {
        for (const listener of [...this.listeners]) {
            try {
                listener();
            } catch (error) {
                // Never let a UI listener break persistence.
                console.error('[RecoveryService] listener failed:', error);
            }
        }
    }

    protected readStoreSnapshot(): StoreStateSnapshot {
        const store = this.store;
        if (store === undefined) {
            return { hasDocument: false, epoch: 0, revision: 0, dirty: false };
        }
        const document = store.document;
        if (document === undefined) {
            return {
                hasDocument: false,
                epoch: store.documentEpoch,
                revision: store.revision,
                ...(store.uri !== undefined ? { uri: store.uri } : {}),
                dirty: false
            };
        }
        let json: string | undefined;
        try {
            json = store.toJson();
        } catch {
            json = undefined;
        }
        return {
            hasDocument: true,
            epoch: store.documentEpoch,
            revision: store.revision,
            ...(store.uri !== undefined ? { uri: store.uri } : {}),
            dirty: store.dirty,
            documentJson: json ?? JSON.stringify(document, null, 2),
            documentName: document.name
        };
    }

    protected handleStoreChange(): void {
        const previous = this.previousStoreState;
        const current = this.readStoreSnapshot();
        this.previousStoreState = current;
        if (!this.startedValue) {
            return;
        }
        try {
            if (
                previous?.hasDocument === true &&
                current.hasDocument &&
                previous.epoch === current.epoch &&
                previous.revision === current.revision &&
                previous.dirty &&
                !current.dirty &&
                current.uri !== undefined &&
                current.documentJson !== undefined
            ) {
                // Accepted save boundary.
                if (this.hasDirtySketchNow()) {
                    if (this.workspaceValue !== undefined) {
                        this.scheduleCaptureFromCurrent();
                    }
                    return;
                }
                this.cancelScheduledCapture();
                this.suppressedSignature = undefined;
                this.resetActiveDraftTracking();
                this.enqueueBoundaryCleanup('save', current.documentJson, current.revision);
                this.emitChange();
                return;
            }
            if (previous?.hasDocument === true && !current.hasDocument) {
                // Accepted close boundary (closeDocument / entering another authoring mode).
                this.cancelScheduledCapture();
                this.resetActiveDraftTracking();
                if (previous.documentJson !== undefined) {
                    this.enqueueBoundaryCleanup('close', previous.documentJson, previous.revision);
                }
                this.emitChange();
                return;
            }
            if (previous?.hasDocument === true && current.hasDocument && previous.epoch !== current.epoch) {
                // Accepted replacement / document installation boundary.
                this.cancelScheduledCapture();
                this.resetActiveDraftTracking();
                if (previous.documentJson !== undefined) {
                    this.enqueueBoundaryCleanup('replacement', previous.documentJson, previous.revision);
                }
                this.emitChange();
                if (this.enabledValue) {
                    this.scheduleCaptureFromCurrent();
                }
                return;
            }
            this.scheduleCaptureFromCurrent();
        } catch (error) {
            this.lastError = errorMessage(error);
            this.emitChange();
        }
    }

    protected enqueueBoundaryCleanup(kind: 'save' | 'close' | 'replacement', documentJson: string, revision: number): void {
        const workspaceId = this.workspaceValue?.id;
        const writerId = this.writerIdValue;
        if (workspaceId === undefined) {
            return;
        }
        const snapshot = { workspaceId, writerId, revision, documentJson };
        void this.enqueueMaintenance(async () => {
            const listed = await this.storage.list(workspaceId);
            if (!listed.ok) {
                this.statusProbe = statusProbeFrom(listed.status, listed.error);
                return;
            }
            let deleted = 0;
            let stale = false;
            for (const entry of listed.entries) {
                const decoded = decodeRecoveryRecord(entry.value);
                if (!decoded.ok) {
                    continue;
                }
                if (recoveryRecordKey(decoded.record) !== entry.key) {
                    continue;
                }
                if (
                    this.activeDraftIdValue !== undefined &&
                    decoded.record.draftId === this.activeDraftIdValue &&
                    decoded.record.writerId === this.writerIdValue
                ) {
                    continue;
                }
                const matches =
                    kind === 'save' ? shouldClearRecoveryOnSave(decoded, snapshot) : shouldClearRecoveryOnBoundary(decoded, snapshot);
                if (!matches) {
                    continue;
                }
                const result = await this.storage.deleteIf(workspaceId, entry.key, this.recordDeleteMatcher(decoded.record, entry.key));
                if (result.ok && result.deleted) {
                    deleted += 1;
                } else if (result.ok && result.stale === true) {
                    stale = true;
                }
            }
            if ((deleted > 0 || stale) && this.workspaceValue?.id === workspaceId) {
                await this.refreshDraftsInternal(false, this.clock());
            }
        });
    }

    protected hasDirtySketchNow(): boolean {
        const document = this.store?.document;
        if (document === undefined) {
            return false;
        }
        return this.buildSketchEnvelope(document) !== undefined;
    }

    protected buildSketchEnvelope(document: NukeCadDocument): RecoverySketchEnvelope | undefined {
        const state = this.sketchRegistration;
        if (state === undefined) {
            return undefined;
        }
        const stable = state.latestStable?.sketch;
        if (stable === undefined) {
            return undefined;
        }
        const existing = document.sketches.find((sketch) => sketch.id === stable!.id);
        if (existing !== undefined && sameSketch(existing, stable)) {
            return undefined;
        }
        const envelope: RecoverySketchEnvelope = {
            version: 1,
            mode: state.registration.mode,
            sketchId: stable.id ?? state.registration.sketchId,
            datumId: stable.datumId ?? state.registration.datumId,
            baselineRevision: state.registration.baselineRevision,
            baselineSequence: state.registration.baselineSequence ?? 0,
            sketch: JSON.parse(JSON.stringify(stable)) as SketchDef
        };
        const validated = validateRecoverySketchEnvelope(envelope, document);
        return validated.ok ? validated.envelope : undefined;
    }

    protected safeSketchSequence(): number {
        const state = this.sketchRegistration;
        if (state === undefined) {
            return 0;
        }
        if (state.latestStable !== undefined) {
            return state.latestStable.sequence;
        }
        try {
            const value = state.registration.source.getStableSketchSequence();
            return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
        } catch {
            return 0;
        }
    }

    protected providerVersion(sourceUri: string): string | undefined {
        try {
            const value = this.sourceVersionProvider?.(sourceUri);
            if (typeof value === 'string' && value.length > 0) {
                return value;
            }
        } catch {
            // Fall through to the remembered version cache.
        }
        const key = canonicalRecoverySourceUri(sourceUri) ?? sourceUri;
        return this.knownSourceVersions.get(key);
    }

    protected providerIdentity(sourceUri: string): string | undefined {
        try {
            const value = this.sourceIdentityProvider?.(sourceUri);
            return typeof value === 'string' && value.length > 0 ? value : undefined;
        } catch {
            return undefined;
        }
    }

    protected buildCaptureCandidate(now: number): CaptureCandidate | undefined {
        const store = this.store;
        const workspace = this.workspaceValue;
        if (store === undefined || workspace === undefined) {
            return undefined;
        }
        const document = store.document;
        if (document === undefined) {
            return undefined;
        }
        const snapshot = this.readStoreSnapshot();
        if (!snapshot.hasDocument) {
            return undefined;
        }
        const sketch = this.buildSketchEnvelope(document);
        const dirty = store.dirty;
        if (!dirty && sketch === undefined) {
            return undefined;
        }
        const documentJson = snapshot.documentJson ?? JSON.stringify(document, null, 2);
        const sourceUri = store.uri !== undefined ? canonicalRecoverySourceUri(store.uri) : undefined;
        const sourceVersion = sourceUri !== undefined ? this.providerVersion(sourceUri) : undefined;
        const sourceIdentity = sourceUri !== undefined ? this.providerIdentity(sourceUri) : undefined;
        const stableSketchSequence = this.safeSketchSequence();
        const displayName = document.name.trim().length > 0 ? document.name : 'Untitled';
        const documentVersion = document.version;
        const signature = JSON.stringify([
            workspace.id,
            this.writerIdValue,
            documentJson,
            sketch !== undefined ? canonicalSketchJson(sketch) : null,
            sourceUri ?? null,
            sourceVersion ?? null,
            sourceIdentity ?? null,
            displayName,
            snapshot.revision,
            snapshot.epoch,
            store.dirty,
            stableSketchSequence,
            documentVersion
        ]);
        return {
            workspaceId: workspace.id,
            documentJson,
            displayName,
            ...(sourceUri !== undefined ? { sourceUri } : {}),
            ...(sourceVersion !== undefined ? { sourceVersion } : {}),
            ...(sourceIdentity !== undefined ? { sourceIdentity } : {}),
            revision: snapshot.revision,
            documentEpoch: snapshot.epoch,
            dirty: store.dirty,
            stableSketchSequence,
            documentVersion,
            ...(sketch !== undefined ? { sketch } : {}),
            signature
        };
    }

    protected cancelScheduledCapture(): void {
        if (this.captureTimer !== undefined) {
            clearTimeout(this.captureTimer);
            this.captureTimer = undefined;
        }
        this.dirtySince = undefined;
        this.scheduledSignature = undefined;
    }

    protected resetActiveDraftTracking(): void {
        this.captureEpoch += 1;
        this.activeDraftIdValue = undefined;
        this.activeDraftSequence = 0;
        this.activeDraftCreatedAt = undefined;
        this.lastPersistedSignature = undefined;
    }

    protected scheduleCaptureFromCurrent(): void {
        if (!this.startedValue || !this.enabledValue || this.workspaceValue === undefined || this.store === undefined) {
            return;
        }
        const now = this.clock();
        const candidate = this.buildCaptureCandidate(now);
        if (candidate === undefined) {
            this.cancelScheduledCapture();
            return;
        }
        if (
            candidate.signature === this.lastPersistedSignature ||
            candidate.signature === this.inFlightSignature ||
            candidate.signature === this.suppressedSignature
        ) {
            if (this.captureTimer !== undefined && this.scheduledSignature !== candidate.signature) {
                this.cancelScheduledCapture();
            }
            return;
        }
        if (this.captureTimer !== undefined && this.scheduledSignature === candidate.signature) {
            return;
        }
        if (this.dirtySince === undefined) {
            this.dirtySince = now;
        }
        const idleDeadline = now + this.policy.idleDelayMs;
        const maxDeadline = this.dirtySince + this.policy.maxDirtyIntervalMs;
        const target = Math.min(idleDeadline, maxDeadline);
        if (this.captureTimer !== undefined) {
            clearTimeout(this.captureTimer);
        }
        this.scheduledSignature = candidate.signature;
        const delay = Math.max(0, target - now);
        this.captureTimer = setTimeout(() => {
            this.captureTimer = undefined;
            this.scheduledSignature = undefined;
            this.dirtySince = undefined;
            void this.enqueueCapture().catch((error) => {
                this.lastError = errorMessage(error);
                this.emitChange();
            });
        }, delay);
    }

    protected enqueueCapture(): Promise<void> {
        return this.enqueueOperation(async () => {
            if (!this.startedValue || !this.enabledValue || this.workspaceValue === undefined || this.store === undefined) {
                return;
            }
            const startEpoch = this.captureEpoch;
            const now = this.clock();
            const candidate = this.buildCaptureCandidate(now);
            if (candidate === undefined) {
                return;
            }
            if (candidate.signature === this.lastPersistedSignature || candidate.signature === this.suppressedSignature) {
                return;
            }
            const workspaceId = candidate.workspaceId;
            const draftId = this.activeDraftIdValue ?? this.createId();
            const sequence = this.activeDraftIdValue === undefined ? 1 : this.activeDraftSequence + 1;
            const createdAt = this.activeDraftIdValue === undefined ? now : (this.activeDraftCreatedAt ?? now);
            const record = makeRecoveryRecord({
                workspaceId,
                draftId,
                writerId: this.writerIdValue,
                ...(candidate.sourceUri !== undefined ? { sourceUri: candidate.sourceUri } : {}),
                ...(candidate.sourceVersion !== undefined ? { sourceVersion: candidate.sourceVersion } : {}),
                ...(candidate.sourceIdentity !== undefined ? { sourceIdentity: candidate.sourceIdentity } : {}),
                displayName: candidate.displayName,
                createdAt,
                updatedAt: now,
                sequence,
                documentEpoch: candidate.documentEpoch,
                revision: candidate.revision,
                dirty: candidate.dirty,
                stableSketchSequence: candidate.stableSketchSequence,
                documentVersion: candidate.documentVersion,
                documentJson: candidate.documentJson,
                ...(candidate.sketch !== undefined ? { sketch: candidate.sketch } : {}),
                leaseExpiresAt: now + this.policy.writerLeaseMs
            });
            const key = recoveryRecordKey(record);
            const bytes = recoveryRecordBytes(record);
            if (bytes > this.policy.maxRecordBytes) {
                this.lastError = `Recovery draft is ${bytes} bytes, over the ${this.policy.maxRecordBytes}-byte per-record limit; it was not written.`;
                this.overCapacity = true;
                this.emitChange();
                return;
            }
            const listed = await this.storage.list(workspaceId);
            if (!listed.ok) {
                this.statusProbe = statusProbeFrom(listed.status, listed.error);
                this.lastError = listed.error ?? 'Recovery storage is unavailable.';
                this.emitChange();
                return;
            }
            this.statusProbe = { available: true, status: 'available' };
            const existing: DecodedRecoveryRecord[] = [];
            for (const entry of listed.entries) {
                if (entry.key === key) {
                    continue;
                }
                const decoded = decodeRecoveryRecord(entry.value);
                if (decoded.ok && recoveryRecordKey(decoded.record) === entry.key && decoded.record.workspaceId === workspaceId) {
                    existing.push(decoded);
                }
            }
            const existingRecords = existing.map((decoded) => decoded.record);
            const activeKey = recoveryRecordKey({ workspaceId, draftId: this.activeDraftIdValue ?? draftId, writerId: this.writerIdValue });
            const protectedKeys = new Set<string>([activeKey]);
            const retention = planRecoveryRetention(existingRecords, this.policy, now, protectedKeys);
            const retentionKeys = new Set(retention.delete.map((expired) => recoveryRecordKey(expired)));
            const remainingAfterExpiry = existingRecords.filter((record) => !retentionKeys.has(recoveryRecordKey(record)));
            const capacity = planRecoveryCapacity({
                existing: remainingAfterExpiry,
                incoming: record,
                policy: this.policy,
                now,
                protectedKeys
            });
            if (!capacity.accepted) {
                this.lastError = capacity.warnings[0] ?? 'Recovery draft exceeded the per-record size limit.';
                this.overCapacity = true;
                this.emitChange();
                return;
            }
            if (startEpoch !== this.captureEpoch) {
                return;
            }
            this.inFlightSignature = candidate.signature;
            let written;
            try {
                written = await this.storage.put(workspaceId, key, record);
            } finally {
                if (this.inFlightSignature === candidate.signature) {
                    this.inFlightSignature = undefined;
                }
            }
            if (!written.ok) {
                this.statusProbe = statusProbeFrom(written.status, written.error);
                this.lastError =
                    written.error ??
                    (written.stale === true ? 'Recovery write was superseded by a delete.' : 'Failed to write recovery draft.');
                this.emitChange();
                return;
            }
            if (startEpoch !== this.captureEpoch || this.workspaceValue?.id !== workspaceId) {
                // A boundary/discard/workspace change happened while the write
                // was in flight; remove only our exact stale write and leave
                // newer checkpoint values untouched.
                await this.storage.deleteIf(workspaceId, key, this.recordDeleteMatcher(record, key));
                return;
            }
            for (const expired of retention.delete) {
                const expiredKey = recoveryRecordKey(expired);
                await this.storage.deleteIf(workspaceId, expiredKey, this.recordDeleteMatcher(expired, expiredKey));
            }
            for (const evicted of capacity.evictions) {
                const evictedKey = recoveryRecordKey(evicted);
                await this.storage.deleteIf(workspaceId, evictedKey, this.recordDeleteMatcher(evicted, evictedKey));
            }
            this.statusProbe = { available: true, status: 'available' };
            this.lastError = undefined;
            this.activeDraftIdValue = draftId;
            this.activeDraftSequence = sequence;
            this.activeDraftCreatedAt = createdAt;
            this.lastPersistedSignature = candidate.signature;
            this.overCapacity = capacity.reason === 'capacity-retained-over-limit' || retention.warnings.length > 0;
            this.lastWriteAt = now;
            await this.populateCacheFromStorage(workspaceId, now);
            this.emitChange();
            if (this.startedValue && this.enabledValue) {
                this.scheduleCaptureFromCurrent();
            }
        });
    }

    protected async refreshDraftsInternal(cleanupExpired: boolean, now: number): Promise<RecoveryListResult> {
        const workspaceId = this.workspaceValue?.id;
        if (workspaceId === undefined) {
            return {
                ok: false,
                status: this.statusProbe.status,
                drafts: [],
                invalid: [],
                warnings: ['No workspace is active for recovery drafts.'],
                error: 'No workspace is active for recovery drafts.'
            };
        }
        const listed = await this.storage.list(workspaceId);
        if (!listed.ok) {
            this.statusProbe = statusProbeFrom(listed.status, listed.error);
            this.lastError = listed.error ?? 'Recovery storage is unavailable.';
            this.cachedDecoded = [];
            this.cachedDrafts = [];
            this.cachedInvalid = [];
            this.emitChange();
            return {
                ok: false,
                status: listed.status,
                drafts: [],
                invalid: [],
                warnings: [listed.error ?? 'Recovery storage is unavailable.'],
                error: listed.error ?? 'Recovery storage is unavailable.',
                workspaceId
            };
        }
        this.statusProbe = { available: true, status: 'available' };
        const decodedList: DecodedRecoveryRecord[] = [];
        const invalid: RecoveryInvalidDraft[] = [];
        for (const entry of [...listed.entries].sort((a, b) => a.key.localeCompare(b.key))) {
            const decoded = decodeRecoveryRecord(entry.value);
            if (!decoded.ok) {
                invalid.push({ key: entry.key, reason: decoded.reason, error: decoded.error });
                continue;
            }
            if (recoveryRecordKey(decoded.record) !== entry.key || decoded.record.workspaceId !== workspaceId) {
                invalid.push({ key: entry.key, reason: 'key-mismatch', error: 'Recovery record identity does not match its storage key.' });
                continue;
            }
            decodedList.push(decoded);
        }
        let valid = decodedList;
        const warnings: string[] = [];
        if (cleanupExpired) {
            const protectedKeys = new Set<string>();
            const activeKey = this.currentActiveDraftKey();
            if (activeKey !== undefined) {
                protectedKeys.add(activeKey);
            }
            const retention = planRecoveryRetention(
                valid.map((decoded) => decoded.record),
                this.policy,
                now,
                protectedKeys
            );
            warnings.push(...retention.warnings);
            const deleteRecords = new Map(retention.delete.map((record) => [recoveryRecordKey(record), record]));
            if (deleteRecords.size > 0) {
                const removedKeys = new Set<string>();
                const replacements = new Map<string, DecodedRecoveryRecord>();
                for (const [key, record] of deleteRecords) {
                    const result = await this.storage.deleteIf(workspaceId, key, this.recordDeleteMatcher(record, key));
                    if (result.ok && result.deleted) {
                        removedKeys.add(key);
                    } else if (result.ok && result.stale === true) {
                        const fresh = await this.storage.get(workspaceId, key);
                        if (fresh.ok) {
                            if (fresh.value === undefined) {
                                removedKeys.add(key);
                            } else {
                                const decodedFresh = decodeRecoveryRecord(fresh.value);
                                if (
                                    decodedFresh.ok &&
                                    recoveryRecordKey(decodedFresh.record) === key &&
                                    decodedFresh.record.workspaceId === workspaceId
                                ) {
                                    replacements.set(key, decodedFresh);
                                }
                            }
                        }
                    }
                }
                valid = valid.flatMap((decoded) => {
                    const key = recoveryRecordKey(decoded.record);
                    if (removedKeys.has(key)) {
                        return [];
                    }
                    const replacement = replacements.get(key);
                    return replacement !== undefined ? [replacement] : [decoded];
                });
            }
        }
        this.cachedDecoded = valid;
        this.cachedInvalid = invalid;
        const descriptors = describeRecoveryDrafts(
            valid,
            this.descriptorOptions(
                now,
                valid.map((decoded) => decoded.record)
            )
        );
        this.cachedDrafts = descriptors;
        const totalBytes = valid.reduce((sum, decoded) => sum + recoveryRecordBytes(decoded.record), 0);
        this.overCapacity =
            totalBytes > this.policy.maxWorkspaceBytes ||
            descriptors.length > this.policy.maxDraftsPerWorkspace ||
            descriptors.some((descriptor) => descriptor.expired);
        this.emitChange();
        return {
            ok: true,
            status: 'available',
            drafts: descriptors,
            invalid,
            warnings,
            workspaceId
        };
    }

    protected async populateCacheFromStorage(workspaceId: string, now: number): Promise<void> {
        if (this.workspaceValue?.id !== workspaceId) {
            return;
        }
        const listed = await this.storage.list(workspaceId);
        if (!listed.ok) {
            return;
        }
        const valid: DecodedRecoveryRecord[] = [];
        const invalid: RecoveryInvalidDraft[] = [];
        for (const entry of [...listed.entries].sort((a, b) => a.key.localeCompare(b.key))) {
            const decoded = decodeRecoveryRecord(entry.value);
            if (!decoded.ok) {
                invalid.push({ key: entry.key, reason: decoded.reason, error: decoded.error });
            } else if (recoveryRecordKey(decoded.record) !== entry.key || decoded.record.workspaceId !== workspaceId) {
                invalid.push({ key: entry.key, reason: 'key-mismatch', error: 'Recovery record identity does not match its storage key.' });
            } else {
                valid.push(decoded);
            }
        }
        this.cachedDecoded = valid;
        this.cachedInvalid = invalid;
        this.cachedDrafts = describeRecoveryDrafts(
            valid,
            this.descriptorOptions(
                now,
                valid.map((decoded) => decoded.record)
            )
        );
    }

    protected workspaceDisplayLabel(): string | undefined {
        if (this.workspaceValue === undefined) {
            return undefined;
        }
        const label = this.workspaceLabelOverride ?? this.workspaceValue.label;
        return label !== undefined && label.trim().length > 0 ? label : this.workspaceValue.id;
    }

    protected descriptorOptions(
        now: number,
        records: readonly RecoveryRecord[],
        overrideSourceVersion?: string
    ): RecoveryDescriptorOptions {
        const currentSourceVersions: Record<string, string> = {};
        for (const record of records) {
            if (record.sourceUri === undefined) {
                continue;
            }
            const version = this.providerVersion(record.sourceUri);
            if (version !== undefined) {
                currentSourceVersions[record.sourceUri] = version;
            }
        }
        if (overrideSourceVersion !== undefined) {
            const sourceUri = records.find((record) => record.sourceUri !== undefined)?.sourceUri;
            if (sourceUri !== undefined) {
                currentSourceVersions[sourceUri] = overrideSourceVersion;
            }
        }
        return {
            now,
            policy: this.policy,
            workspaceLabel: this.workspaceDisplayLabel(),
            currentSourceVersions,
            writerLabels: this.writerLabels,
            activeWriterId: this.writerIdValue
        };
    }

    protected currentActiveDraftKey(): string | undefined {
        if (this.activeDraftIdValue === undefined || this.workspaceValue === undefined) {
            return undefined;
        }
        return recoveryRecordKey({
            workspaceId: this.workspaceValue.id,
            draftId: this.activeDraftIdValue,
            writerId: this.writerIdValue
        });
    }

    protected recordDeleteMatcher(record: RecoveryRecord, key?: string): (value: unknown) => boolean {
        const expected = recoveryDraftToken(record);
        return (value: unknown): boolean => {
            const decoded = decodeRecoveryRecord(value);
            if (!decoded.ok) {
                return false;
            }
            const current = decoded.record;
            return (
                current.workspaceId === record.workspaceId &&
                recoveryDraftTokenMatches(current, expected) &&
                (key === undefined || recoveryRecordKey(current) === key) &&
                current.revision === record.revision &&
                current.dirty === record.dirty &&
                current.documentEpoch === record.documentEpoch &&
                current.stableSketchSequence === record.stableSketchSequence &&
                current.documentJson === record.documentJson &&
                current.displayName === record.displayName &&
                current.sourceUri === record.sourceUri &&
                current.sourceVersion === record.sourceVersion &&
                current.sourceIdentity === record.sourceIdentity &&
                JSON.stringify(current.sketch) === JSON.stringify(record.sketch)
            );
        };
    }

    protected expectedToken(selector: RecoveryDraftSelector, explicit?: RecoveryDraftToken): RecoveryDraftToken | undefined {
        if (explicit !== undefined) {
            return explicit;
        }
        if (selector.sequence !== undefined && selector.updatedAt !== undefined && selector.writerId !== undefined) {
            return {
                draftId: selector.draftId,
                writerId: selector.writerId,
                sequence: selector.sequence,
                updatedAt: selector.updatedAt
            };
        }
        return undefined;
    }

    protected matchStoredRecords(
        entries: readonly RecoveryStorageEntry[],
        workspaceId: string,
        selector: RecoveryDraftSelector,
        expected?: RecoveryDraftToken
    ): { readonly ok: true; readonly entry: RecoveryStorageEntry; readonly decoded?: DecodedRecoveryRecord } | RecoveryActionFailure {
        const desiredWriterId = expected?.writerId ?? selector.writerId;
        const matched: Array<{ entry: RecoveryStorageEntry; keyIdentity: { workspaceId: string; draftId: string; writerId: string } }> = [];
        for (const entry of entries) {
            const identity = parseRecoveryRecordKey(entry.key);
            if (identity === undefined || identity.workspaceId !== workspaceId || identity.draftId !== selector.draftId) {
                continue;
            }
            if (desiredWriterId !== undefined && identity.writerId !== desiredWriterId) {
                continue;
            }
            if (entry.workspaceId !== workspaceId) {
                continue;
            }
            matched.push({ entry, keyIdentity: identity });
        }
        if (matched.length === 0) {
            return { ok: false, reason: 'not-found', error: `Recovery draft '${selector.draftId}' was not found in this workspace.` };
        }
        if (matched.length > 1) {
            return {
                ok: false,
                reason: 'ambiguous',
                error: 'Multiple recovery copies match this draft id; select a specific writer copy.'
            };
        }
        const selected = matched[0];
        const decoded = decodeRecoveryRecord(selected.entry.value);
        if (!decoded.ok) {
            return {
                ok: true,
                entry: selected.entry,
                // Leave decode failure details to the caller's action path.
                decoded: undefined
            };
        }
        if (recoveryRecordKey(decoded.record) !== selected.entry.key) {
            return {
                ok: false,
                reason: 'invalid',
                error: 'Recovery record identity does not match its storage key.'
            };
        }
        if (selector.sequence !== undefined && selector.sequence !== decoded.record.sequence) {
            const currentDescriptor = describeRecoveryDraft(decoded, this.descriptorOptions(this.clock(), [decoded.record]));
            return { ok: false, reason: 'stale', error: 'The recovery draft changed since it was listed.', current: currentDescriptor };
        }
        if (selector.updatedAt !== undefined && selector.updatedAt !== decoded.record.updatedAt) {
            const currentDescriptor = describeRecoveryDraft(decoded, this.descriptorOptions(this.clock(), [decoded.record]));
            return { ok: false, reason: 'stale', error: 'The recovery draft changed since it was listed.', current: currentDescriptor };
        }
        return { ok: true, entry: selected.entry, decoded };
    }
}
