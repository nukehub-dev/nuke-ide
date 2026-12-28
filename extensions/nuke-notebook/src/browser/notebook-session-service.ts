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
 * Frontend notebook session service.
 *
 * Owns the connection-scoped kernel session per open notebook model, the
 * per-document execution queue, target readiness caching and event-to-Theia
 * execution updates. The service never submits executable paths: only opaque
 * target ids/revisions flow through Core and the backend.
 *
 * @module nuke-notebook/browser
 */

import { injectable, inject, optional, postConstruct } from '@theia/core/shared/inversify';
import { Disposable, DisposableCollection, Emitter, Event, URI } from '@theia/core/lib/common';
import { MessageService } from '@theia/core/lib/common/message-service';
import { QuickInputService, QuickPickService } from '@theia/core/lib/common/quick-pick-service';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import { WorkspaceTrustService } from '@theia/workspace/lib/browser/workspace-trust-service';
import { NotebookService } from '@theia/notebook/lib/browser/service/notebook-service';
import { NotebookKernelService } from '@theia/notebook/lib/browser/service/notebook-kernel-service';
import { NotebookExecutionStateService, CellExecution } from '@theia/notebook/lib/browser/service/notebook-execution-state-service';
import type { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import type { NotebookCellModel } from '@theia/notebook/lib/browser/view-model/notebook-cell-model';
import { CellKind, CellUri, NotebookCellExecutionState } from '@theia/notebook/lib/common';
import { NukeCoreService } from 'nuke-core/lib/browser/services';
import type {
    NotebookReadiness,
    NotebookReadinessRequest,
    NotebookTargetState,
    PythonTargetListResult,
    PythonTargetRef,
    TargetedInstallPlan
} from 'nuke-core/lib/common/python-target-protocol';

import { getNotebookRuntimePackages } from '../common/packages';
import { createNotebookError } from '../common/notebook-errors';
import {
    NukeNotebookBackendService,
    NOTEBOOK_LIMITS,
    NOTEBOOK_VARIABLE_LIMITS,
    NOTEBOOK_VARIABLE_TYPES,
    NOTEBOOK_WIDGET_LIMITS,
    NOTEBOOK_WIDGET_PROTOCOL_VERSION,
    NUKE_NOTEBOOK_SCHEMA_VERSION,
    unicodeCodePointLength
} from '../common/nuke-notebook-protocol';
import type {
    CellRef,
    DocumentRef,
    ExecuteBatchRequest,
    InspectVariablesResult,
    InspectedVariable,
    InspectedVariableDetail,
    LiveWidgetIntent,
    LiveWidgetIntentResult,
    LiveWidgetState,
    LiveWidgetsSnapshotResult,
    NukeNotebookBackendServiceInterface,
    NotebookError,
    NotebookErrorCode,
    NotebookServerEvent,
    NotebookVariableType,
    SessionRef,
    SessionStatus,
    StartSessionRequest,
    StartSessionResult
} from '../common/nuke-notebook-protocol';
import { NotebookDocumentIdentityTracker, readCellSource } from './notebook-document-identity';
import type { NotebookContentChangeLike, NotebookModelIdentityLike } from './notebook-document-identity';
import { NotebookOutputMapper, createClearOutputUpdate, createTextNoticeUpdate, mapCellFinishedStatus } from './notebook-output-mapper';
import type { CellFinishStatus } from './notebook-output-mapper';
import { NotebookRpcClient } from './notebook-rpc-client';

export type NotebookExecutionTarget = {
    readonly id?: string;
    readonly target?: PythonTargetRef;
};

export interface NotebookSessionState {
    readonly notebookUri: string;
    readonly notebookName: string;
    readonly workspaceId: string;
    readonly status: SessionStatus;
    readonly target?: PythonTargetRef;
    readonly targetConfirmed: boolean;
    readonly session?: SessionRef;
    readonly error?: NotebookError;
    readonly startedAt?: number;
    readonly activeCellHandles: number[];
    readonly queuedCellHandles: number[];
}

export interface NotebookSessionSummary {
    readonly notebookUri: string;
    readonly notebookName: string;
    readonly targetId?: string;
    readonly targetDisplayName?: string;
    readonly interpreterDisplay?: string;
    readonly status: SessionStatus;
    readonly startedAt?: number;
    readonly session?: SessionRef;
}

export interface NotebookTargetReadinessRow {
    readonly target: PythonTargetRef;
    readonly selected: boolean;
    readonly readiness: NotebookReadiness;
}

export interface SelectTargetOptions {
    readonly confirmSwitch?: boolean;
}

/** In-memory, explicit snapshot of visible kernel variable names and coarse types. */
export interface VariableSnapshotView {
    readonly variables: readonly InspectedVariable[];
    readonly totalCount: number;
    readonly truncated: boolean;
    readonly snapshotSequence: number;
    readonly sessionId: string;
    readonly generation: number;
    readonly targetDisplayName?: string;
    readonly inspectedAt: number;
    readonly stale: boolean;
    readonly staleReason?: string;
}

export interface InspectVariablesOutcome {
    readonly ok: boolean;
    readonly dropped?: boolean;
    readonly error?: NotebookError;
    readonly detail?: InspectedVariableDetail;
}

export type NotebookExecutionItemStatus = 'ok' | 'failed' | 'skipped' | 'cancelled';

export interface NotebookExecutionItemOutcome {
    readonly handle: number;
    readonly status: NotebookExecutionItemStatus;
    readonly error?: NotebookError;
}

export interface NotebookExecutionOutcome {
    readonly ok: boolean;
    readonly status: NotebookExecutionItemStatus;
    readonly items: readonly NotebookExecutionItemOutcome[];
}

/** Ephemeral live widget state for one open notebook; never persisted. */
export interface NotebookLiveWidgetState {
    readonly trusted: boolean;
    readonly status: SessionStatus;
    readonly session?: SessionRef;
    readonly supported: boolean;
    readonly enabled: boolean;
    /** True while a dispatched widget callback is executing in the kernel. */
    readonly busy: boolean;
    readonly generation?: number;
    readonly models: readonly LiveWidgetState[];
}

interface LiveWidgetEntryState {
    supported: boolean;
    enabled: boolean;
    busy: boolean;
    generation?: number;
    readonly models: Map<string, LiveWidgetState>;
    readonly commByModel: Map<string, string>;
    sequence: number;
    intentTimestamps: number[];
}

export type LiveWidgetEnableOutcome =
    { readonly ok: true; readonly state: NotebookLiveWidgetState } | { readonly ok: false; readonly error: NotebookError };

interface PendingNotebookInput {
    readonly inputId: string;
    readonly runId: string;
    readonly cellHandle: number;
    readonly sessionId: string;
    readonly generation: number;
}

interface PendingVariableInspection {
    readonly contextVersion: number;
    readonly sessionId: string;
    readonly generation: number;
    readonly targetId?: string;
    readonly targetRevision?: string;
    readonly model: NotebookModel;
    droppedReason?: string;
}

interface BatchItem {
    readonly handle: number;
    readonly ref: CellRef;
    readonly source: string;
    readonly language: string;
    execution?: CellExecution;
    state: 'queued' | 'dispatching' | 'running' | 'done';
    cancelReason?: string;
    outcome?: NotebookExecutionItemStatus;
    outcomeError?: NotebookError;
}

interface QueuedBatch {
    readonly id: string;
    readonly items: BatchItem[];
    readonly stopOnError: boolean;
    readonly epoch: number;
    readonly kernelId?: string;
    readonly requestedTarget?: PythonTargetRef;
    readonly kernel?: NotebookExecutionTarget;
}

interface ActiveCell {
    readonly entry: NotebookEntry;
    readonly item: BatchItem;
    readonly runId: string;
    readonly session: SessionRef;
    readonly execution: CellExecution;
    readonly mapper: NotebookOutputMapper;
    readonly finished: Promise<void>;
    resolveFinished: () => void;
    done: boolean;
    stale: boolean;
    staleNoticeAdded: boolean;
    receivedOutput: boolean;
    lastSuccess: boolean;
    finalStatus?: CellFinishStatus;
    finalError?: NotebookError;
    interruptTimer?: ReturnType<typeof setTimeout>;
}

interface NotebookEntry {
    readonly key: string;
    readonly uri: URI;
    readonly workspaceId: string;
    model?: NotebookModel;
    status: SessionStatus;
    target?: PythonTargetRef;
    targetConfirmed: boolean;
    pendingConfirmedKernelId?: string;
    session?: SessionRef;
    error?: NotebookError;
    startedAt?: number;
    epoch: number;
    document?: DocumentRef;
    queue: Promise<void>;
    readonly activeCells: Map<string, ActiveCell>;
    readonly activeByHandle: Map<number, ActiveCell>;
    readonly queuedBatches: QueuedBatch[];
    readonly modelDisposables: DisposableCollection;
    variableContextVersion: number;
    variableSnapshot?: VariableSnapshotView;
    pendingVariableInspection?: PendingVariableInspection;
    pendingInput?: PendingNotebookInput;
    liveWidgets?: LiveWidgetEntryState;
}

interface EnsureSessionOutcome {
    readonly session?: SessionRef;
    readonly error?: NotebookError;
    readonly cancelled?: boolean;
}

const PYTHON_LANGUAGES = new Set(['python', 'py', 'python3']);
const MAX_READINESS_CONCURRENCY = 4;

function normalizeLanguage(language: string | undefined): string {
    return (language ?? '').trim().toLowerCase();
}

function isPythonCell(cell: NotebookCellModel | undefined): boolean {
    if (!cell) {
        return false;
    }
    if (typeof cell.cellKind === 'number' && cell.cellKind !== CellKind.Code) {
        return false;
    }
    return PYTHON_LANGUAGES.has(normalizeLanguage(cell.language));
}

function formatTargetVersion(target: PythonTargetRef): string {
    if (!target.pythonVersion) {
        return '';
    }
    return /^python/i.test(target.pythonVersion) ? target.pythonVersion : `Python ${target.pythonVersion}`;
}

function formatInterpreterDisplay(target: PythonTargetRef | undefined): string | undefined {
    if (!target) {
        return undefined;
    }
    const version = formatTargetVersion(target);
    const base = version ? `${target.displayName} · ${version}` : target.displayName;
    return target.displayPath ? `${base} (${target.displayPath})` : base;
}

function errorDetail(error: unknown): string {
    if (error instanceof Error) {
        return error.message;
    }
    return typeof error === 'string' ? error : 'Unexpected notebook error.';
}

function toNotebookError(error: unknown, fallbackCode: NotebookErrorCode): NotebookError {
    const detail = errorDetail(error);
    return createNotebookError(fallbackCode, detail);
}

function cloneSession(session: SessionRef): SessionRef {
    return { sessionId: session.sessionId, generation: session.generation };
}

function cloneTarget(target: PythonTargetRef): PythonTargetRef {
    return { ...target };
}

function createDeferred(): { promise: Promise<void>; resolve: () => void } {
    let resolve!: () => void;
    const promise = new Promise<void>((res) => {
        resolve = res;
    });
    return { promise, resolve };
}

/**
 * Owns live notebook sessions, execution queues, target readiness and session
 * lifecycle. UI commands and the native kernel controller call this service.
 */
@injectable()
export class NotebookSessionService implements Disposable {
    @inject(NotebookService)
    protected readonly notebookService: NotebookService;

    @inject(NotebookKernelService)
    protected readonly notebookKernelService: NotebookKernelService;

    @inject(NotebookExecutionStateService)
    protected readonly executionStateService: NotebookExecutionStateService;

    @inject(NukeNotebookBackendService)
    protected readonly backend: NukeNotebookBackendServiceInterface;

    @inject(NotebookRpcClient)
    protected readonly rpcClient: NotebookRpcClient;

    @inject(NukeCoreService)
    protected readonly nukeCore: NukeCoreService;

    @inject(WorkspaceService)
    protected readonly workspaceService: WorkspaceService;

    @inject(WorkspaceTrustService)
    protected readonly workspaceTrustService: WorkspaceTrustService;

    @inject(MessageService)
    protected readonly messageService: MessageService;

    @inject(QuickPickService)
    protected readonly quickPickService: QuickPickService;

    @inject(QuickInputService)
    @optional()
    protected readonly quickInputService?: QuickInputService;

    protected readonly identity = new NotebookDocumentIdentityTracker();
    protected readonly entries = new Map<string, NotebookEntry>();
    protected readonly completedExecutions = new WeakSet<CellExecution>();
    protected readonly pendingExecutionUris = new Set<string>();
    protected readonly pendingKernelSelections = new Map<string, string>();
    protected readonly readinessCache = new Map<string, Promise<NotebookReadiness>>();
    protected readonly readinessKeysByTarget = new Map<string, Set<string>>();
    protected readonly listenerDisposables = new DisposableCollection();
    protected readonly sessionsChangedEmitter = new Emitter<void>();
    protected readonly variablesChangedEmitter = new Emitter<void>();
    readonly onDidChangeSessions: Event<void> = this.sessionsChangedEmitter.event;
    readonly onDidChangeVariables: Event<void> = this.variablesChangedEmitter.event;
    protected readonly liveWidgetsChangedEmitter = new Emitter<void>();
    readonly onDidChangeLiveWidgets: Event<void> = this.liveWidgetsChangedEmitter.event;

    protected batchCounter = 0;
    protected noticeCounter = 0;
    protected initialized = false;
    protected disposed = false;
    protected readonly now: () => number = () => Date.now();

    @postConstruct()
    protected init(): void {
        if (this.initialized || this.disposed) {
            return;
        }
        this.initialized = true;
        if (this.rpcClient?.onDidReceiveEvent) {
            this.listenerDisposables.push(this.rpcClient.onDidReceiveEvent((event) => this.handleServerEvent(event)));
        }
        if (this.rpcClient?.onDidLoseConnection) {
            this.listenerDisposables.push(this.rpcClient.onDidLoseConnection(() => this.handleTransportLost()));
        }
        if (this.notebookService?.onDidRemoveNotebookDocument) {
            this.listenerDisposables.push(
                this.notebookService.onDidRemoveNotebookDocument((model) => {
                    void this.handleNotebookDocumentRemoved(model);
                })
            );
        }
        if (this.workspaceTrustService?.onDidChangeWorkspaceTrust) {
            this.listenerDisposables.push(
                this.workspaceTrustService.onDidChangeWorkspaceTrust((trusted) => {
                    for (const entry of this.entries.values()) {
                        this.invalidateVariableSnapshot(
                            entry,
                            'Workspace trust changed; variable summaries may be stale.',
                            'Workspace trust changed while inspecting variables.'
                        );
                        if (trusted !== true && entry.liveWidgets) {
                            // Revoke both ends: clear locally immediately and tell the backend to stop routing comms.
                            const session = entry.session;
                            entry.liveWidgets = undefined;
                            this.emitLiveWidgetsChanged();
                            if (session && this.backend && typeof this.backend.setLiveWidgetsEnabled === 'function') {
                                const document = this.buildDocumentRef(entry);
                                if (document) {
                                    void Promise.resolve(
                                        this.backend.setLiveWidgetsEnabled({
                                            schemaVersion: NOTEBOOK_WIDGET_PROTOCOL_VERSION,
                                            session: cloneSession(session),
                                            document,
                                            generation: session.generation,
                                            enabled: false,
                                            revoke: true
                                        })
                                    ).catch(() => undefined);
                                }
                            }
                        }
                    }
                })
            );
        }
        if (this.notebookKernelService?.onDidChangeSelectedKernel) {
            this.listenerDisposables.push(
                this.notebookKernelService.onDidChangeSelectedKernel((event) => {
                    const key = event.notebook.toString();
                    queueMicrotask(() => {
                        if (this.disposed || this.pendingExecutionUris.has(key)) {
                            return;
                        }
                        if (!event.newKernel) {
                            this.pendingKernelSelections.delete(key);
                            const existing = this.entries.get(key);
                            if (existing) {
                                existing.pendingConfirmedKernelId = undefined;
                            }
                            return;
                        }
                        const entry = this.entries.get(key);
                        if (entry) {
                            entry.pendingConfirmedKernelId = event.newKernel;
                            if (entry.target) {
                                entry.targetConfirmed = true;
                            }
                        } else if (this.getModel(event.notebook)) {
                            this.pendingKernelSelections.set(key, event.newKernel);
                        }
                    });
                })
            );
        }
    }

    // -------------------------------------------------------------------------
    // Model identity and workspace context
    // -------------------------------------------------------------------------

    protected ensureEntry(uri: URI, model: NotebookModel): NotebookEntry {
        const key = uri.toString();
        const existing = this.entries.get(key);
        if (existing && existing.model === model) {
            return existing;
        }
        if (existing) {
            // A fresh model instance for the same URI invalidates all old work.
            this.removeEntry(existing, 'The notebook was reopened.');
        }
        const context = this.resolveWorkspaceContext(uri, model);
        const entry: NotebookEntry = {
            key,
            uri,
            workspaceId: context.workspaceId,
            model,
            status: 'stopped',
            targetConfirmed: false,
            pendingConfirmedKernelId: this.pendingKernelSelections.get(key),
            epoch: 0,
            queue: Promise.resolve(),
            activeCells: new Map(),
            activeByHandle: new Map(),
            queuedBatches: [],
            modelDisposables: new DisposableCollection(),
            variableContextVersion: 0
        };
        this.entries.set(key, entry);
        this.pendingKernelSelections.delete(key);
        const identityModel = model as unknown as NotebookModelIdentityLike;
        entry.document = this.identity.getDocumentRef(entry.workspaceId, identityModel);
        this.identity.syncModelSources(identityModel);
        this.attachModelListeners(entry, model);
        return entry;
    }

    protected attachModelListeners(entry: NotebookEntry, model: NotebookModel): void {
        const identityModel = model as unknown as NotebookModelIdentityLike;
        const contentSubscription = model.onDidChangeContent?.((events) => {
            this.identity.applyModelContentEvents(identityModel, events as unknown as readonly NotebookContentChangeLike[]);
            this.refreshActiveStale(entry);
            this.invalidateVariableSnapshot(
                entry,
                'Notebook content changed since this snapshot; refresh to confirm current variables.',
                'Notebook content changed while inspecting variables.'
            );
        });
        if (contentSubscription) {
            entry.modelDisposables.push(contentSubscription);
        }
        const changedSubscription = model.onContentChanged?.(() => {
            this.identity.syncModelSources(identityModel);
            this.refreshActiveStale(entry);
            this.invalidateVariableSnapshot(
                entry,
                'Notebook content changed since this snapshot; refresh to confirm current variables.',
                'Notebook content changed while inspecting variables.'
            );
        });
        if (changedSubscription) {
            entry.modelDisposables.push(changedSubscription);
        }
        const disposeSubscription = model.onDidDispose?.(() => {
            if (entry.model === model) {
                void this.handleNotebookDocumentRemoved(model);
            }
        });
        if (disposeSubscription) {
            entry.modelDisposables.push(disposeSubscription);
        }
    }

    protected refreshActiveStale(entry: NotebookEntry): void {
        if (entry.activeCells.size === 0) {
            return;
        }
        const model = this.liveModel(entry);
        if (!model) {
            for (const active of entry.activeCells.values()) {
                active.stale = true;
            }
            return;
        }
        const identityModel = model as unknown as NotebookModelIdentityLike;
        this.identity.syncModelSources(identityModel);
        for (const active of entry.activeCells.values()) {
            if (this.identity.isCellRefStale(identityModel, active.item.ref)) {
                active.stale = true;
            }
        }
    }

    protected liveModel(entry: NotebookEntry): NotebookModel | undefined {
        const model = entry.model;
        if (!model) {
            return undefined;
        }
        try {
            return this.notebookService.getNotebookEditorModel(entry.uri) === model ? model : undefined;
        } catch {
            return undefined;
        }
    }

    protected buildDocumentRef(entry: NotebookEntry): DocumentRef | undefined {
        const model = this.liveModel(entry);
        if (!model) {
            return undefined;
        }
        const identityModel = model as unknown as NotebookModelIdentityLike;
        this.identity.syncModelSources(identityModel);
        const document = this.identity.getDocumentRef(entry.workspaceId, identityModel);
        entry.document = document;
        return document;
    }

    protected currentDocument(entry: NotebookEntry): DocumentRef {
        const live = this.buildDocumentRef(entry);
        if (live) {
            return live;
        }
        return (
            entry.document ?? {
                workspaceId: entry.workspaceId,
                uri: entry.uri.toString(),
                modelId: `disposed-${entry.key}`,
                revision: 0
            }
        );
    }

    protected resolveWorkspaceContext(uri: URI, model: NotebookModel): { workspaceId: string; cwd: string; workspaceRoot?: string } {
        const roots = this.workspaceService?.tryGetRoots?.() ?? [];
        const uriPath = uri.path?.toString?.() ?? '';
        const parentPath = uri.parent?.path?.toString?.() ?? '';
        const documentDir = uriPath && parentPath && parentPath !== uriPath ? parentPath : undefined;
        let workspaceRootPath: string | undefined;
        let containingRoot: string | undefined;
        const rootUriStrings: string[] = [];
        for (const root of roots) {
            const resource = root.resource;
            if (!resource) {
                continue;
            }
            const rootPath = resource.path?.toString?.() ?? '';
            const rootUri = resource.toString();
            if (rootUri) {
                rootUriStrings.push(rootUri);
            }
            if (!rootPath) {
                continue;
            }
            if (!workspaceRootPath) {
                workspaceRootPath = rootPath;
            }
            const normalizedRoot = rootPath.endsWith('/') ? rootPath : `${rootPath}/`;
            if (!containingRoot && uriPath && (uriPath === rootPath || uriPath.startsWith(normalizedRoot))) {
                containingRoot = rootPath;
            }
        }
        const selectedRoot = containingRoot ?? workspaceRootPath;
        const workspaceUri = this.workspaceService?.workspace?.resource?.toString?.();
        const workspaceId = workspaceUri || rootUriStrings[0] || selectedRoot || 'untitled';
        const cwd = documentDir ?? selectedRoot ?? uriPath ?? '';
        return { workspaceId, cwd, workspaceRoot: selectedRoot };
    }

    protected findCell(model: NotebookModel, handle: number): NotebookCellModel | undefined {
        const byHandle = (model as unknown as { getCellByHandle?: (h: number) => NotebookCellModel | undefined }).getCellByHandle;
        if (typeof byHandle === 'function') {
            return byHandle.call(model, handle);
        }
        return model.cells.find((cell) => cell.handle === handle);
    }

    protected emitVariablesChanged(): void {
        if (!this.disposed) {
            this.variablesChangedEmitter.fire();
        }
    }

    protected invalidateVariableSnapshot(entry: NotebookEntry, staleReason: string, pendingReason: string = staleReason): void {
        entry.variableContextVersion += 1;
        let changed = false;
        if (entry.variableSnapshot && !entry.variableSnapshot.stale) {
            entry.variableSnapshot = { ...entry.variableSnapshot, stale: true, staleReason };
            changed = true;
        }
        if (entry.pendingVariableInspection) {
            entry.pendingVariableInspection.droppedReason = pendingReason;
            entry.pendingVariableInspection = undefined;
            changed = true;
        }
        if (changed) {
            this.emitVariablesChanged();
        }
    }

    protected isEntryCurrent(entry: NotebookEntry, model: NotebookModel): boolean {
        return !this.disposed && entry.model === model && this.entries.get(entry.key) === entry;
    }

    // -------------------------------------------------------------------------
    // Target discovery and readiness
    // -------------------------------------------------------------------------

    protected readinessCacheKey(target: Pick<PythonTargetRef, 'id' | 'revision'>): string {
        return `${target.id}\u0000${target.revision}`;
    }

    protected unavailableReadiness(target: PythonTargetRef, message: string): NotebookReadiness {
        return {
            targetId: target.id,
            revision: target.revision,
            state: 'unavailable',
            target,
            missingPackages: [],
            versionMismatches: [],
            message
        };
    }

    /** Probe (and cache/coalesce) notebook readiness for one exact target revision. */
    async getTargetReadiness(target: PythonTargetRef, options?: { force?: boolean }): Promise<NotebookReadiness> {
        const key = this.readinessCacheKey(target);
        if (options?.force) {
            this.readinessCache.delete(key);
        }
        const existing = this.readinessCache.get(key);
        if (existing) {
            return existing;
        }
        const request: NotebookReadinessRequest = {
            targetId: target.id,
            revision: target.revision,
            packages: getNotebookRuntimePackages()
        };
        const task = (async (): Promise<NotebookReadiness> => {
            try {
                if (!this.nukeCore || typeof this.nukeCore.probeNotebookReadiness !== 'function') {
                    return this.unavailableReadiness(target, 'Python environment readiness is unavailable.');
                }
                const result = await this.nukeCore.probeNotebookReadiness(request);
                if (!result || result.targetId !== target.id || result.revision !== target.revision) {
                    return this.unavailableReadiness(target, 'Environment readiness returned a mismatched target.');
                }
                return result;
            } catch (error) {
                this.readinessCache.delete(key);
                return this.unavailableReadiness(target, `Environment readiness check failed: ${errorDetail(error)}`);
            }
        })();
        this.readinessCache.set(key, task);
        let keys = this.readinessKeysByTarget.get(target.id);
        if (!keys) {
            keys = new Set();
            this.readinessKeysByTarget.set(target.id, keys);
        }
        keys.add(key);
        return task;
    }

    /** Drop cached readiness for one target (all revisions). */
    invalidateTargetReadiness(target: Pick<PythonTargetRef, 'id'>): void {
        const keys = this.readinessKeysByTarget.get(target.id);
        if (!keys) {
            return;
        }
        for (const key of keys) {
            this.readinessCache.delete(key);
        }
        this.readinessKeysByTarget.delete(target.id);
    }

    /** Drop all cached readiness results. */
    invalidateReadinessCache(): void {
        this.readinessCache.clear();
        this.readinessKeysByTarget.clear();
    }

    /** List targets with readiness, bounded parallel probes and cached results. */
    async listTargetsWithReadiness(options?: { searchWorkspace?: boolean; refresh?: boolean }): Promise<NotebookTargetReadinessRow[]> {
        if (options?.refresh) {
            this.invalidateReadinessCache();
        }
        let listed: PythonTargetListResult;
        try {
            listed = await this.nukeCore.listPythonTargets({ searchWorkspace: options?.searchWorkspace ?? true });
        } catch (error) {
            console.warn('[NukeNotebook] Unable to list Python targets:', errorDetail(error));
            return [];
        }
        const targets = Array.isArray(listed?.targets) ? listed.targets : [];
        const rows: NotebookTargetReadinessRow[] = new Array(targets.length);
        let cursor = 0;
        const workers = Math.min(MAX_READINESS_CONCURRENCY, Math.max(1, targets.length));
        const runWorker = async (): Promise<void> => {
            for (;;) {
                const index = cursor;
                cursor += 1;
                if (index >= targets.length) {
                    return;
                }
                const target = targets[index];
                const readiness = await this.getTargetReadiness(target);
                rows[index] = { target, selected: target.id === listed.selectedTargetId, readiness };
            }
        };
        await Promise.all(Array.from({ length: workers }, () => runWorker()));
        return rows;
    }

    /** Resolve the same environment before consent is used and after package changes. */
    async resolveInstallTarget(id: string): Promise<PythonTargetRef | undefined> {
        try {
            const result = await this.nukeCore.resolvePythonTarget(id);
            return !result.error && result.target?.id === id ? result.target : undefined;
        } catch {
            return undefined;
        }
    }

    /** Prepare install commands for the notebook runtime packages of one target revision. */
    async prepareInstall(target: PythonTargetRef): Promise<TargetedInstallPlan> {
        this.invalidateTargetReadiness(target);
        const request: NotebookReadinessRequest = {
            targetId: target.id,
            revision: target.revision,
            packages: getNotebookRuntimePackages()
        };
        return this.nukeCore.prepareTargetedInstall(request);
    }

    /** Suggest the Core-selected (or sole) Python target when no live session exists. */
    protected async suggestDefaultTarget(): Promise<PythonTargetRef | undefined> {
        try {
            const listed = await this.nukeCore.listPythonTargets({ searchWorkspace: true });
            const targets = listed?.targets ?? [];
            if (listed?.selectedTargetId) {
                const selected = targets.find((target) => target.id === listed.selectedTargetId);
                if (selected) {
                    return selected;
                }
            }
            return targets.length === 1 ? targets[0] : undefined;
        } catch {
            return undefined;
        }
    }

    /** Return the live target for a notebook, or the Core-suggested target. */
    async ensureTargetForNotebook(model: NotebookModel): Promise<PythonTargetRef | undefined> {
        const entry = this.ensureEntry(model.uri, model);
        if (entry.session && entry.target) {
            return entry.target;
        }
        if (entry.target && entry.targetConfirmed) {
            return entry.target;
        }
        return this.suggestDefaultTarget();
    }

    // -------------------------------------------------------------------------
    // Session lifecycle
    // -------------------------------------------------------------------------

    protected async isWorkspaceTrusted(): Promise<boolean> {
        if (!this.workspaceTrustService || typeof this.workspaceTrustService.getWorkspaceTrust !== 'function') {
            return false;
        }
        try {
            const trusted = await this.workspaceTrustService.getWorkspaceTrust();
            return trusted === true;
        } catch {
            return false;
        }
    }

    protected async startSessionInternal(entry: NotebookEntry, targetRef: PythonTargetRef): Promise<StartSessionResult> {
        const model = this.liveModel(entry);
        if (!model) {
            return { ok: false, error: createNotebookError('staleDocument', 'The notebook is no longer open.') };
        }
        const trusted = await this.isWorkspaceTrusted();
        if (trusted !== true) {
            return { ok: false, error: createNotebookError('denied', 'Workspace trust is required to run notebooks.') };
        }
        if (!this.backend || typeof this.backend.startSession !== 'function') {
            const error = createNotebookError('transportLost', 'Notebook backend is not available.');
            entry.error = error;
            entry.status = 'failed';
            this.emitSessionsChanged();
            return { ok: false, error };
        }
        const context = this.resolveWorkspaceContext(entry.uri, model);
        const document = this.buildDocumentRef(entry);
        if (!document) {
            return { ok: false, error: createNotebookError('staleDocument', 'The notebook document is no longer available.') };
        }
        const request: StartSessionRequest = {
            document,
            targetId: targetRef.id,
            targetRevision: targetRef.revision,
            cwd: context.cwd,
            workspaceTrusted: true,
            target: cloneTarget(targetRef)
        };
        if (context.workspaceRoot) {
            request.workspaceRoot = context.workspaceRoot;
        }
        this.invalidateVariableSnapshot(
            entry,
            'A new kernel session started; refresh to inspect current variables.',
            'Kernel session changed while inspecting variables.'
        );
        this.clearLiveWidgets(entry);
        entry.status = 'starting';
        entry.error = undefined;
        entry.session = undefined;
        entry.target = cloneTarget(targetRef);
        entry.startedAt = this.now();
        this.emitSessionsChanged();
        try {
            const result = await this.backend.startSession(request);
            if (result?.ok && result.session) {
                entry.session = cloneSession(result.session);
                if (result.target) {
                    entry.target = cloneTarget(result.target);
                }
                entry.status = 'ready';
                entry.error = undefined;
                entry.startedAt = this.now();
                this.emitSessionsChanged();
                return result;
            }
            const error = result?.error ?? createNotebookError('unavailableTarget', 'The notebook session could not be started.');
            entry.session = undefined;
            entry.status = 'failed';
            entry.error = error;
            entry.startedAt = undefined;
            this.emitSessionsChanged();
            return { ok: false, error };
        } catch (error) {
            const notebookError = toNotebookError(error, 'transportLost');
            entry.session = undefined;
            entry.status = 'failed';
            entry.error = notebookError;
            entry.startedAt = undefined;
            this.emitSessionsChanged();
            return { ok: false, error: notebookError };
        }
    }

    /** Start a backend session for a notebook on the exact target revision. */
    async startSessionForNotebook(uri: URI, targetRef: PythonTargetRef): Promise<StartSessionResult> {
        const model = this.getModel(uri);
        if (!model) {
            return { ok: false, error: createNotebookError('staleDocument', 'The notebook is no longer open.') };
        }
        const entry = this.ensureEntry(uri, model);
        entry.targetConfirmed = true;
        if (entry.session && entry.target && entry.target.id === targetRef.id && entry.target.revision === targetRef.revision) {
            return { ok: true, session: cloneSession(entry.session), target: cloneTarget(entry.target) };
        }
        if (entry.session) {
            await this.stopSessionInternal(entry, 'Switching Python environment.');
        }
        return this.startSessionInternal(entry, targetRef);
    }

    protected getModel(uri: URI): NotebookModel | undefined {
        try {
            return this.notebookService.getNotebookEditorModel(uri);
        } catch {
            return undefined;
        }
    }

    /**
     * Explicitly choose a target for a notebook. Switching an active session
     * requires `confirmSwitch: true`, probes readiness before shutdown and
     * starts the new session after the old one is stopped.
     */
    async selectTargetForNotebook(
        uri: URI,
        targetRef: PythonTargetRef,
        options?: SelectTargetOptions
    ): Promise<{ ok: boolean; error?: NotebookError }> {
        const model = this.getModel(uri);
        if (!model) {
            return { ok: false, error: createNotebookError('staleDocument', 'The notebook is no longer open.') };
        }
        const entry = this.ensureEntry(uri, model);
        const previous = entry.target;
        const sameTarget = !!previous && previous.id === targetRef.id && previous.revision === targetRef.revision;
        if (entry.session && !sameTarget) {
            if (options?.confirmSwitch !== true) {
                return { ok: false, error: createNotebookError('denied', 'Switching notebook environments requires confirmation.') };
            }
            const readiness = await this.getTargetReadiness(targetRef, { force: true });
            if (readiness.state !== 'ready') {
                const code = readinessToErrorCode(readiness.state);
                return { ok: false, error: createNotebookError(code, readiness.message ?? `Environment is ${readiness.state}.`) };
            }
            await this.stopSessionInternal(entry, 'Switching Python environment.');
            entry.target = cloneTarget(targetRef);
            entry.targetConfirmed = true;
            entry.pendingConfirmedKernelId = undefined;
            entry.error = undefined;
            entry.status = 'stopped';
            this.emitSessionsChanged();
            const started = await this.startSessionInternal(entry, targetRef);
            return started.ok ? { ok: true } : { ok: false, error: started.error ?? createNotebookError('unavailableTarget') };
        }
        entry.target = cloneTarget(targetRef);
        entry.targetConfirmed = true;
        entry.pendingConfirmedKernelId = undefined;
        entry.error = undefined;
        if (!entry.session && entry.status === 'failed') {
            entry.status = 'stopped';
        }
        this.emitSessionsChanged();
        return { ok: true };
    }

    protected async stopSessionInternal(entry: NotebookEntry, reason: string): Promise<{ ok: boolean; error?: NotebookError }> {
        const session = entry.session;
        this.clearLiveWidgets(entry);
        this.invalidateVariableSnapshot(
            entry,
            'The kernel session changed; refresh to inspect current variables.',
            'Kernel session stopped while inspecting variables.'
        );
        this.cancelWorkLocally(entry, reason, 'interrupted');
        if (!session) {
            entry.session = undefined;
            if (entry.status !== 'failed') {
                entry.status = 'stopped';
            }
            this.emitSessionsChanged();
            return { ok: true };
        }
        const document = this.currentDocument(entry);
        entry.status = 'shuttingDown';
        this.emitSessionsChanged();
        let result: { ok: boolean; error?: NotebookError } = { ok: true };
        try {
            if (this.backend && typeof this.backend.shutdown === 'function') {
                result = await this.backend.shutdown({ session: cloneSession(session), document });
            }
        } catch (error) {
            result = { ok: false, error: toNotebookError(error, 'transportLost') };
        }
        entry.session = undefined;
        entry.status = 'stopped';
        if (!result.ok && result.error) {
            entry.error = result.error;
        } else {
            entry.error = undefined;
        }
        if (this.rpcClient) {
            this.rpcClient.reset(session.sessionId);
        }
        this.emitSessionsChanged();
        return result;
    }

    /** Interrupt the active cell in a notebook session. */
    async interruptNotebook(uri: URI): Promise<{ ok: boolean; error?: NotebookError }> {
        const entry = this.entries.get(uri.toString());
        if (!entry || !entry.session) {
            return { ok: false, error: createNotebookError('unavailableTarget', 'No active notebook session to interrupt.') };
        }
        this.invalidateVariableSnapshot(
            entry,
            'Kernel execution was interrupted; refresh to inspect current variables.',
            'Kernel execution was interrupted while inspecting variables.'
        );
        this.clearPendingInput(entry);
        let document: DocumentRef;
        const live = this.buildDocumentRef(entry);
        if (live) {
            document = live;
        } else if (entry.document) {
            document = entry.document;
        } else {
            return { ok: false, error: createNotebookError('staleDocument', 'The notebook document is not available.') };
        }
        try {
            const result = await this.backend.interrupt({ session: cloneSession(entry.session), document });
            if (!result.ok && result.error) {
                entry.error = result.error;
                this.emitSessionsChanged();
            }
            return result;
        } catch (error) {
            const notebookError = toNotebookError(error, 'interrupted');
            entry.error = notebookError;
            this.emitSessionsChanged();
            return { ok: false, error: notebookError };
        }
    }

    /** Restart the notebook kernel after explicit confirmation. */
    async restartNotebook(uri: URI, confirmed: boolean): Promise<{ ok: boolean; error?: NotebookError; generation?: number }> {
        if (!confirmed) {
            return { ok: false, error: createNotebookError('denied', 'Restarting the Python kernel requires confirmation.') };
        }
        const entry = this.entries.get(uri.toString());
        if (!entry) {
            return { ok: false, error: createNotebookError('unavailableTarget', 'No active notebook session to restart.') };
        }
        this.invalidateVariableSnapshot(
            entry,
            'The kernel was restarted; refresh to inspect current variables.',
            'Kernel restarted while inspecting variables.'
        );
        if (!entry.session) {
            // Explicit Restart after a kernel/helper exit starts a fresh session
            // on the same confirmed target; it never replays previous cells.
            if (!entry.target) {
                return { ok: false, error: createNotebookError('unavailableTarget', 'No active notebook session to restart.') };
            }
            const model = this.getModel(uri);
            if (!model) {
                return { ok: false, error: createNotebookError('staleDocument', 'The notebook document is not available.') };
            }
            this.cancelWorkLocally(entry, 'Kernel restart.', 'kernelExited');
            const started = await this.startSessionInternal(entry, entry.target);
            if (started.ok && started.session) {
                return { ok: true, generation: started.session.generation };
            }
            return {
                ok: false,
                error: started.error ?? createNotebookError('kernelExited', 'The Python kernel could not be restarted.')
            };
        }
        const session = entry.session;
        let document: DocumentRef;
        const live = this.buildDocumentRef(entry);
        if (live) {
            document = live;
        } else if (entry.document) {
            document = entry.document;
        } else {
            return { ok: false, error: createNotebookError('staleDocument', 'The notebook document is not available.') };
        }
        this.cancelWorkLocally(entry, 'Kernel restart.', 'kernelExited');
        this.clearLiveWidgets(entry);
        entry.status = 'restarting';
        this.emitSessionsChanged();
        try {
            const result = await this.backend.restart({ session: cloneSession(session), document });
            if (result?.ok) {
                const generation =
                    typeof result.generation === 'number' && Number.isFinite(result.generation)
                        ? result.generation
                        : session.generation + 1;
                entry.session = { sessionId: session.sessionId, generation };
                entry.status = 'ready';
                entry.error = undefined;
                entry.startedAt = this.now();
                this.emitSessionsChanged();
                return { ok: true, generation };
            }
            const error = result?.error ?? createNotebookError('kernelExited', 'The Python kernel could not be restarted.');
            entry.session = undefined;
            entry.status = 'failed';
            entry.error = error;
            entry.startedAt = undefined;
            this.emitSessionsChanged();
            return { ok: false, error };
        } catch (error) {
            const notebookError = toNotebookError(error, 'kernelExited');
            entry.session = undefined;
            entry.status = 'failed';
            entry.error = notebookError;
            entry.startedAt = undefined;
            this.emitSessionsChanged();
            return { ok: false, error: notebookError };
        }
    }

    /** Shut down the notebook session and clear its target binding. */
    async shutdownNotebook(uri: URI): Promise<{ ok: boolean; error?: NotebookError }> {
        const entry = this.entries.get(uri.toString());
        if (!entry) {
            return { ok: true };
        }
        this.invalidateVariableSnapshot(
            entry,
            'The kernel session was shut down; refresh after starting a kernel.',
            'Kernel session shut down while inspecting variables.'
        );
        if (!entry.session) {
            entry.status = 'stopped';
            entry.error = undefined;
            this.emitSessionsChanged();
            return { ok: true };
        }
        return this.stopSessionInternal(entry, 'Notebook session shut down.');
    }

    /** Active sessions visible to the caller's connection. */
    listSessions(): NotebookSessionSummary[] {
        const sessions: NotebookSessionSummary[] = [];
        for (const entry of this.entries.values()) {
            if (!entry.session || entry.status === 'stopped' || entry.status === 'failed') {
                continue;
            }
            const summary: NotebookSessionSummary = {
                notebookUri: entry.uri.toString(),
                notebookName: entry.uri.path?.base || entry.uri.toString(),
                status: entry.status,
                session: cloneSession(entry.session)
            };
            if (entry.target) {
                const targetSummary = {
                    targetId: entry.target.id,
                    targetDisplayName: entry.target.displayName,
                    interpreterDisplay: formatInterpreterDisplay(entry.target)
                };
                Object.assign(summary, targetSummary);
            }
            if (entry.startedAt !== undefined) {
                Object.assign(summary, { startedAt: entry.startedAt });
            }
            sessions.push(summary);
        }
        return sessions;
    }

    /** Current in-memory state for one notebook URI. */
    getSessionState(uri: URI): NotebookSessionState | undefined {
        const entry = this.entries.get(uri.toString());
        if (!entry) {
            return undefined;
        }
        const queued = new Set<number>();
        for (const batch of entry.queuedBatches) {
            for (const item of batch.items) {
                if (item.state === 'queued' || item.state === 'dispatching') {
                    queued.add(item.handle);
                }
            }
        }
        const state: NotebookSessionState = {
            notebookUri: entry.uri.toString(),
            notebookName: entry.uri.path?.base || entry.uri.toString(),
            workspaceId: entry.workspaceId,
            status: entry.status,
            targetConfirmed: entry.targetConfirmed,
            activeCellHandles: Array.from(entry.activeByHandle.keys()),
            queuedCellHandles: Array.from(queued)
        };
        return Object.assign(state, {
            target: entry.target ? cloneTarget(entry.target) : undefined,
            session: entry.session ? cloneSession(entry.session) : undefined,
            error: entry.error,
            startedAt: entry.startedAt
        });
    }

    markTargetConfirmed(uri: URI): void {
        const entry = this.entries.get(uri.toString());
        if (entry) {
            entry.targetConfirmed = true;
        }
    }

    /** Snapshot of the last explicit variable summary for a notebook (in memory only). */
    getVariableSnapshot(uri: URI): VariableSnapshotView | undefined {
        const snapshot = this.entries.get(uri.toString())?.variableSnapshot;
        if (!snapshot) {
            return undefined;
        }
        return {
            ...snapshot,
            variables: snapshot.variables.map((variable) => ({ ...variable }))
        };
    }

    isInspectingVariables(uri: URI): boolean {
        return !!this.entries.get(uri.toString())?.pendingVariableInspection;
    }

    /**
     * Explicitly request one bounded variable summary from an already-running,
     * trusted, idle native session. Never starts a session or adds notebook
     * history/events, and drops late replies after any context change. The
     * fixed silent kernel execute request may still run registered kernel
     * execute hooks such as post_execute.
     */
    async inspectVariables(uri: URI, options?: { readonly variableName?: string }): Promise<InspectVariablesOutcome> {
        const model = this.getModel(uri);
        if (!model) {
            return { ok: false, error: createNotebookError('staleDocument', 'The notebook is no longer open.') };
        }
        const entry = this.ensureEntry(uri, model);
        if (!(await this.isWorkspaceTrusted())) {
            return {
                ok: false,
                error: createNotebookError('denied', 'Workspace trust is required to inspect kernel variables.')
            };
        }
        if (entry.pendingVariableInspection) {
            return {
                ok: false,
                error: createNotebookError('busy', 'Variable inspection is already in progress.', {
                    retryable: true,
                    terminal: false
                })
            };
        }
        if (!entry.session) {
            return {
                ok: false,
                error: createNotebookError('unavailableTarget', 'No live kernel session. Start or select a kernel first.')
            };
        }
        const state = this.getSessionState(uri);
        if (
            entry.status !== 'ready' ||
            !state ||
            state.status !== 'ready' ||
            state.activeCellHandles.length > 0 ||
            state.queuedCellHandles.length > 0 ||
            entry.queuedBatches.length > 0 ||
            entry.activeCells.size > 0 ||
            entry.liveWidgets?.busy === true
        ) {
            return {
                ok: false,
                error: createNotebookError('busy', 'The kernel is busy. Wait for it to become idle before refreshing variables.', {
                    retryable: true,
                    terminal: false
                })
            };
        }
        const liveModel = this.liveModel(entry);
        if (!liveModel || !this.isEntryCurrent(entry, liveModel)) {
            return { ok: false, error: createNotebookError('staleDocument', 'The notebook is no longer open.') };
        }
        const document = this.buildDocumentRef(entry);
        if (!document) {
            return { ok: false, error: createNotebookError('staleDocument', 'The notebook document is not available.') };
        }
        const session = cloneSession(entry.session);
        const target = entry.target ? cloneTarget(entry.target) : undefined;
        const contextVersion = entry.variableContextVersion;
        const pending: PendingVariableInspection = {
            contextVersion,
            sessionId: session.sessionId,
            generation: session.generation,
            ...(target ? { targetId: target.id, targetRevision: target.revision } : {}),
            model: liveModel
        };
        entry.pendingVariableInspection = pending;
        this.emitVariablesChanged();
        try {
            const result = await this.backend.inspectVariables({
                schemaVersion: NUKE_NOTEBOOK_SCHEMA_VERSION,
                session,
                document,
                ...(options?.variableName !== undefined ? { variableName: options.variableName } : {})
            });
            const currentTrust = await this.isWorkspaceTrusted();
            const stillCurrent =
                entry.pendingVariableInspection === pending &&
                entry.variableContextVersion === contextVersion &&
                this.isEntryCurrent(entry, liveModel) &&
                entry.session?.sessionId === session.sessionId &&
                entry.session?.generation === session.generation &&
                entry.target?.id === target?.id &&
                entry.target?.revision === target?.revision &&
                currentTrust === true &&
                entry.status === 'ready' &&
                entry.activeCells.size === 0 &&
                entry.queuedBatches.length === 0 &&
                !entry.liveWidgets?.busy;
            if (!stillCurrent) {
                if (entry.pendingVariableInspection === pending) {
                    entry.pendingVariableInspection = undefined;
                    this.emitVariablesChanged();
                }
                return {
                    ok: false,
                    dropped: true,
                    error: createNotebookError(
                        'interrupted',
                        pending.droppedReason ?? 'The notebook or kernel context changed while inspecting variables.'
                    )
                };
            }
            entry.pendingVariableInspection = undefined;
            if (!result || result.schemaVersion !== NUKE_NOTEBOOK_SCHEMA_VERSION || typeof result.ok !== 'boolean') {
                this.emitVariablesChanged();
                return {
                    ok: false,
                    error: createNotebookError('unsupported', 'Unsupported variable inspection response.')
                };
            }
            if (!result.ok) {
                this.emitVariablesChanged();
                return {
                    ok: false,
                    error: normalizeNotebookError(result.error ?? createNotebookError('unsupported', 'Variable inspection failed.'))
                };
            }
            if (result.generation !== undefined && result.generation !== session.generation) {
                this.emitVariablesChanged();
                return {
                    ok: false,
                    dropped: true,
                    error: createNotebookError('staleDocument', 'Variable inspection reply was for a stale kernel generation.')
                };
            }
            if (options?.variableName !== undefined) {
                const detail = validateVariableDetailResult(result.detail, options.variableName);
                if (!detail) {
                    this.emitVariablesChanged();
                    return {
                        ok: false,
                        error: createNotebookError('unsupported', 'Notebook kernel returned an invalid variable detail.')
                    };
                }
                this.emitVariablesChanged();
                return { ok: true, detail };
            }
            const validated = validateVariableInspectResult(result);
            if (!validated) {
                this.emitVariablesChanged();
                return {
                    ok: false,
                    error: createNotebookError('unsupported', 'Notebook kernel returned an invalid variable summary.')
                };
            }
            entry.variableSnapshot = {
                variables: validated.variables,
                totalCount: validated.totalCount,
                truncated: validated.truncated,
                snapshotSequence: validated.snapshotSequence,
                sessionId: session.sessionId,
                generation: session.generation,
                ...(target?.displayName ? { targetDisplayName: target.displayName } : {}),
                inspectedAt: this.now(),
                stale: false
            };
            this.emitVariablesChanged();
            return { ok: true };
        } catch (error) {
            if (entry.pendingVariableInspection === pending) {
                entry.pendingVariableInspection = undefined;
                this.emitVariablesChanged();
            }
            return { ok: false, error: toNotebookError(error, 'transportLost') };
        }
    }

    /** Explicitly inspect one variable from the current idle kernel snapshot. */
    async inspectVariableDetail(uri: URI, variableName: string): Promise<InspectVariablesOutcome> {
        return this.inspectVariables(uri, { variableName });
    }

    // -------------------------------------------------------------------------
    // Kernel execution entry points
    // -------------------------------------------------------------------------

    /**
     * Execute requested cell handles for one notebook. Snapshots queued cell
     * sources immediately, then queues one cell per backend batch on the
     * per-document queue so edits/removals before dispatch can be skipped.
     */
    executeCellsFromKernel(uri: URI, handles: number[], kernel?: NotebookExecutionTarget): Promise<void> {
        return this.executeCellsWithOutcome(uri, handles, kernel).then(() => undefined);
    }

    /**
     * Execute requested handles and return structured per-cell outcomes.
     * Callers that need to distinguish successful, failed, skipped and
     * cancelled runs (for example parameter sweeps) use this method.
     */
    executeCellsWithOutcome(uri: URI, handles: number[], kernel?: NotebookExecutionTarget): Promise<NotebookExecutionOutcome> {
        const key = uri.toString();
        this.pendingExecutionUris.add(key);
        queueMicrotask(() => {
            this.pendingExecutionUris.delete(key);
        });
        const model = this.getModel(uri);
        const uniqueHandles = uniqueNumbers(handles);
        if (!model) {
            const error = createNotebookError('staleDocument', 'The notebook is no longer open.');
            return Promise.resolve().then(async () => {
                await this.failExecutionRequest(uri, uniqueHandles, error);
                return {
                    ok: false,
                    status: 'failed',
                    items: uniqueHandles.map((handle) => ({ handle, status: 'failed', error }))
                } satisfies NotebookExecutionOutcome;
            });
        }
        const entry = this.ensureEntry(uri, model);
        this.invalidateVariableSnapshot(
            entry,
            'Code ran after this snapshot; refresh to see current variables.',
            'Code execution started while inspecting variables.'
        );
        const identityModel = model as unknown as NotebookModelIdentityLike;
        this.identity.syncModelSources(identityModel);
        const items: BatchItem[] = uniqueHandles.map((handle) => this.snapshotCell(entry, model, handle));
        if (items.length === 0) {
            return Promise.resolve({ ok: true, status: 'ok', items: [] });
        }
        const batch: QueuedBatch = {
            id: `batch-${++this.batchCounter}`,
            items,
            stopOnError: true,
            epoch: entry.epoch,
            kernelId: kernel?.id,
            requestedTarget: kernel?.target,
            kernel
        };
        entry.queuedBatches.push(batch);
        const run = entry.queue.then(
            () => this.runBatch(entry, batch),
            () => this.runBatch(entry, batch)
        );
        entry.queue = run.then(
            () => undefined,
            () => undefined
        );
        return run.catch((error) => {
            console.warn('[NukeNotebook] Execution batch failed unexpectedly:', error);
            this.failExecutionRequestSync(entry, batch, toNotebookError(error, 'transportLost'));
            return this.buildExecutionOutcome(batch);
        });
    }

    protected snapshotCell(entry: NotebookEntry, model: NotebookModel, handle: number): BatchItem {
        const cell = this.findCell(model, handle);
        const identityModel = model as unknown as NotebookModelIdentityLike;
        const ref = this.identity.createCellRefForHandle(identityModel, handle) ?? { handle, sourceVersion: 0 };
        let execution: CellExecution | undefined;
        if (cell) {
            try {
                execution = this.ensureExecution(entry.uri, handle);
            } catch {
                execution = undefined;
            }
        } else {
            execution = this.lookupExecution(entry.uri, handle);
        }
        return {
            handle,
            ref,
            source: cell ? readCellSource(cell) : '',
            language: cell?.language ?? '',
            execution,
            state: 'queued'
        };
    }

    /** Alias for controller callers that execute cells directly. */
    executeCells(uri: URI, handles: number[], kernel?: NotebookExecutionTarget): Promise<void> {
        return this.executeCellsFromKernel(uri, handles, kernel);
    }

    /** Alias for controller callers that cancel cells directly. */
    cancelCells(uri: URI, handles: number[], kernel?: NotebookExecutionTarget): Promise<void> {
        return this.cancelCellsFromKernel(uri, handles, kernel);
    }

    /** Cancel queued cells and interrupt the active cell for the given handles. */
    async cancelCellsFromKernel(uri: URI, handles: number[], _kernel?: NotebookExecutionTarget): Promise<void> {
        const entry = this.entries.get(uri.toString());
        if (!entry) {
            return;
        }
        this.invalidateVariableSnapshot(
            entry,
            'Kernel execution was cancelled; refresh to inspect current variables.',
            'Kernel execution was cancelled while inspecting variables.'
        );
        const handleSet = new Set(handles);
        for (const batch of entry.queuedBatches) {
            for (const item of batch.items) {
                if (handleSet.has(item.handle) && (item.state === 'queued' || item.state === 'dispatching')) {
                    this.skipItemSync(entry, item, 'Skipped: execution cancelled.', 'cancelled');
                }
            }
        }
        const activeToCancel: ActiveCell[] = [];
        for (const active of entry.activeByHandle.values()) {
            if (handleSet.has(active.item.handle)) {
                activeToCancel.push(active);
            }
        }
        if (activeToCancel.length === 0) {
            return;
        }
        if (!entry.session) {
            for (const active of activeToCancel) {
                this.completeActive(active, 'interrupted', createNotebookError('interrupted', 'Notebook session is unavailable.'));
            }
            return;
        }
        const document = this.buildDocumentRef(entry) ?? entry.document;
        if (!document) {
            for (const active of activeToCancel) {
                this.completeActive(
                    active,
                    'interrupted',
                    createNotebookError('staleDocument', 'The notebook document is no longer available.')
                );
            }
            return;
        }
        try {
            const result = await this.backend.interrupt({ session: cloneSession(entry.session), document });
            if (!result.ok) {
                const error = result.error ?? createNotebookError('interrupted', 'Interrupt request failed.');
                for (const active of activeToCancel) {
                    this.completeActive(active, 'failed', error);
                }
                return;
            }
            for (const active of activeToCancel) {
                if (!active.done) {
                    const timer = setTimeout(() => {
                        if (!active.done) {
                            this.completeActive(
                                active,
                                'interrupted',
                                createNotebookError('interrupted', 'Interrupt acknowledgement timed out.')
                            );
                        }
                    }, NOTEBOOK_LIMITS.interruptAckMs);
                    const maybeUnref = timer as unknown as { unref?: () => void };
                    if (typeof maybeUnref.unref === 'function') {
                        maybeUnref.unref();
                    }
                    active.interruptTimer = timer;
                }
            }
        } catch (error) {
            const notebookError = toNotebookError(error, 'interrupted');
            for (const active of activeToCancel) {
                this.completeActive(active, 'failed', notebookError);
            }
        }
    }

    /** Complete any pending executions for the given handles after a kernel failure. */
    async failExecutionRequest(uri: URI, handles: number[], error: unknown): Promise<void> {
        const notebookError =
            error instanceof Error || typeof error === 'string' ? toNotebookError(error, 'transportLost') : normalizeNotebookError(error);
        const entry = this.entries.get(uri.toString());
        if (entry) {
            for (const batch of entry.queuedBatches) {
                for (const item of batch.items) {
                    if (item.state === 'queued' || item.state === 'dispatching') {
                        if (handles.includes(item.handle)) {
                            this.skipItemSync(entry, item, `Execution failed: ${notebookError.message}`, 'failed', notebookError);
                        }
                    }
                }
            }
            for (const active of Array.from(entry.activeByHandle.values())) {
                if (handles.includes(active.item.handle)) {
                    this.completeActive(active, 'failed', notebookError);
                }
            }
        }
        // Complete any executions that exist but were never tracked by a batch.
        for (const handle of handles) {
            const execution = this.lookupExecution(uri, handle);
            if (execution && !this.completedExecutions.has(execution)) {
                this.finishExecution(uri, handle, execution, false, [{ text: `Execution failed: ${notebookError.message}` }]);
            }
        }
    }

    protected failExecutionRequestSync(entry: NotebookEntry, batch: QueuedBatch, error: NotebookError): void {
        for (const item of batch.items) {
            if (item.state === 'queued' || item.state === 'dispatching') {
                this.skipItemSync(entry, item, `Execution failed: ${error.message}`, 'failed', error);
            }
        }
        for (const active of Array.from(entry.activeByHandle.values())) {
            if (batch.items.includes(active.item)) {
                this.completeActive(active, 'failed', error);
            }
        }
    }

    protected async runBatch(entry: NotebookEntry, batch: QueuedBatch): Promise<NotebookExecutionOutcome> {
        let stop = false;
        try {
            for (const item of batch.items) {
                if (item.state === 'done') {
                    continue;
                }
                if (stop) {
                    this.skipItemSync(entry, item, entry.session ? 'Skipped: an earlier cell failed.' : undefined);
                    continue;
                }
                if (batch.epoch !== entry.epoch || entry.status === 'shuttingDown') {
                    this.skipItemSync(entry, item, 'Skipped: session changed.', 'cancelled');
                    stop = true;
                    continue;
                }
                const outcome = await this.runBatchItem(entry, batch, item);
                if (outcome === 'failed' || outcome === 'cancelled') {
                    if (batch.stopOnError || outcome === 'cancelled') {
                        stop = true;
                    }
                }
            }
        } catch (error) {
            console.warn('[NukeNotebook] Error while running notebook batch:', error);
            const notebookError = toNotebookError(error, 'transportLost');
            for (const item of batch.items) {
                if (item.state === 'queued' || item.state === 'dispatching') {
                    this.skipItemSync(entry, item, `Execution failed: ${notebookError.message}`, 'failed', notebookError);
                }
            }
            for (const active of Array.from(entry.activeByHandle.values())) {
                if (batch.items.includes(active.item)) {
                    this.completeActive(active, 'failed', notebookError);
                }
            }
        } finally {
            const index = entry.queuedBatches.indexOf(batch);
            if (index >= 0) {
                entry.queuedBatches.splice(index, 1);
            }
            for (const item of batch.items) {
                if (item.state !== 'done') {
                    this.skipItemSync(entry, item, 'Skipped: execution ended.');
                }
            }
        }
        return this.buildExecutionOutcome(batch);
    }

    protected buildExecutionOutcome(batch: QueuedBatch): NotebookExecutionOutcome {
        const items: NotebookExecutionItemOutcome[] = batch.items.map((item) => ({
            handle: item.handle,
            status: item.outcome ?? 'skipped',
            ...(item.outcomeError ? { error: item.outcomeError } : {})
        }));
        const status: NotebookExecutionItemStatus = items.some((item) => item.status === 'failed')
            ? 'failed'
            : items.some((item) => item.status === 'cancelled')
              ? 'cancelled'
              : items.some((item) => item.status === 'skipped')
                ? 'skipped'
                : 'ok';
        return { ok: status === 'ok', status, items };
    }

    protected async runBatchItem(entry: NotebookEntry, batch: QueuedBatch, item: BatchItem): Promise<NotebookExecutionItemStatus> {
        item.state = 'dispatching';
        const model = this.liveModel(entry);
        if (!model) {
            const error = createNotebookError('staleDocument', 'The notebook is no longer open.');
            this.skipItemSync(entry, item, 'Skipped: notebook closed.', 'failed', error);
            return 'failed';
        }
        const identityModel = model as unknown as NotebookModelIdentityLike;
        this.identity.syncModelSources(identityModel);
        const cell = this.findCell(model, item.handle);
        if (!cell) {
            this.skipItemSync(entry, item, 'Skipped: cell changed or removed.');
            return 'skipped';
        }
        const currentSource = readCellSource(cell);
        if (currentSource !== item.source || !this.identity.isCellRefCurrent(identityModel, item.ref)) {
            this.skipItemSync(entry, item, 'Skipped: cell changed or removed.');
            return 'skipped';
        }
        if (!isPythonCell(cell)) {
            this.skipItemSync(entry, item, 'Skipped: only Python code cells can run.');
            return 'skipped';
        }
        if (utf8Length(item.source) > NOTEBOOK_LIMITS.maxSourceBytes) {
            this.skipItemSync(entry, item, 'Skipped: cell source exceeds the size limit.');
            return 'skipped';
        }
        const ensured = await this.ensureSessionForExecution(entry, model, batch);
        if ((item.state as string) === 'done') {
            return item.outcome ?? 'skipped';
        }
        if (batch.epoch !== entry.epoch || entry.status === 'shuttingDown') {
            this.skipItemSync(entry, item, 'Skipped: session changed.', 'cancelled');
            return 'cancelled';
        }
        if (ensured.cancelled) {
            this.skipItemSync(entry, item, 'Skipped: execution cancelled.', 'cancelled');
            return 'cancelled';
        }
        if (!ensured.session || ensured.error) {
            const error = ensured.error ?? createNotebookError('unavailableTarget');
            this.notifySessionError(entry, error);
            // A startup failure belongs to the session. Preserve existing outputs and avoid
            // appending environment diagnostics to the notebook on every retry.
            const notice =
                error.code === 'staleTarget' || error.code === 'unavailableTarget' || error.code === 'setupRequired'
                    ? undefined
                    : `Execution failed: ${error.message}`;
            this.skipItemSync(entry, item, notice, 'failed', error);
            return 'failed';
        }
        const execution = item.execution ?? this.lookupExecution(entry.uri, item.handle) ?? this.ensureExecution(entry.uri, item.handle);
        if (!execution) {
            const error = createNotebookError('unsupported', 'Cell execution is unavailable.');
            this.skipItemSync(entry, item, 'Skipped: cell execution is unavailable.', 'failed', error);
            return 'failed';
        }
        item.execution = execution;
        const currentRef = this.identity.createCellRefForHandle(identityModel, item.handle);
        if (!currentRef) {
            this.skipItemSync(entry, item, 'Skipped: cell changed or removed.');
            return 'skipped';
        }
        if (!this.isExecutionLive(entry.uri, item.handle, execution)) {
            item.state = 'done';
            item.outcome = 'skipped';
            return 'skipped';
        }
        this.confirmExecutionIfNeeded(execution);
        const mapper = new NotebookOutputMapper({ now: this.now });
        execution.update([createClearOutputUpdate(item.handle)]);
        const runId = this.rpcClient ? this.rpcClient.createRunId('cell') : `nuke-notebook-cell-${++this.batchCounter}`;
        const deferred = createDeferred();
        const active: ActiveCell = {
            entry,
            item,
            runId,
            session: cloneSession(ensured.session),
            execution,
            mapper,
            finished: deferred.promise,
            resolveFinished: deferred.resolve,
            done: false,
            stale: false,
            staleNoticeAdded: false,
            receivedOutput: false,
            lastSuccess: false
        };
        item.state = 'running';
        entry.activeCells.set(`${runId}:${item.handle}`, active);
        entry.activeByHandle.set(item.handle, active);
        const document = this.buildDocumentRef(entry);
        if (!document) {
            this.completeActive(active, 'failed', createNotebookError('staleDocument', 'The notebook document is no longer available.'));
            await active.finished;
            return active.item.outcome ?? 'failed';
        }
        const request: ExecuteBatchRequest = {
            session: cloneSession(ensured.session),
            document,
            runId,
            cells: [
                {
                    cell: currentRef,
                    source: item.source,
                    language: cell.language || 'python'
                }
            ],
            stopOnError: true
        };
        try {
            const releaseRun = this.rpcClient ? this.rpcClient.registerRun(runId) : { dispose: () => undefined };
            let result;
            try {
                result = await this.backend.executeBatch(request);
            } finally {
                releaseRun.dispose();
            }
            if (!active.done) {
                if (result?.ok) {
                    this.completeActive(active, 'ok');
                } else {
                    const error = result?.error ?? createNotebookError('kernelExited', 'Cell execution failed.');
                    this.completeActive(active, error.code === 'interrupted' ? 'interrupted' : 'failed', error);
                }
            }
        } catch (error) {
            if (!active.done) {
                this.completeActive(active, 'failed', toNotebookError(error, 'transportLost'));
            }
        }
        await active.finished;
        return active.item.outcome ?? 'failed';
    }

    protected async ensureSessionForExecution(
        entry: NotebookEntry,
        model: NotebookModel,
        batch: QueuedBatch
    ): Promise<EnsureSessionOutcome> {
        void model;
        let candidate: PythonTargetRef | undefined = batch.requestedTarget;
        if (!candidate) {
            candidate = entry.target ?? (await this.suggestDefaultTarget());
        }
        if (!candidate) {
            return { error: createNotebookError('unavailableTarget', 'No Python environment is selected for this notebook.') };
        }
        const confirmationNeeded = batch.requestedTarget ? !this.isKernelTargetConfirmed(entry, batch) : !entry.targetConfirmed;
        if (confirmationNeeded) {
            const confirmed = await this.confirmTargetForExecution(entry, candidate, batch.kernelId);
            if (!confirmed) {
                return { cancelled: true };
            }
            entry.targetConfirmed = true;
            entry.pendingConfirmedKernelId = undefined;
        } else if (batch.kernelId && entry.pendingConfirmedKernelId === batch.kernelId) {
            entry.targetConfirmed = true;
            entry.pendingConfirmedKernelId = undefined;
        }
        const liveTarget = entry.target;
        if (entry.session && liveTarget && (liveTarget.id !== candidate.id || liveTarget.revision !== candidate.revision)) {
            const readiness = await this.getTargetReadiness(candidate, { force: true });
            if (readiness.state !== 'ready') {
                return {
                    error: createNotebookError(
                        readinessToErrorCode(readiness.state),
                        readiness.message ?? `Environment is ${readiness.state}.`
                    )
                };
            }
            const shutdown = await this.stopSessionInternal(entry, 'Switching Python environment.');
            if (!shutdown.ok && shutdown.error) {
                return { error: shutdown.error };
            }
            entry.target = cloneTarget(candidate);
            entry.targetConfirmed = true;
        } else if (!entry.target || entry.target.id !== candidate.id || entry.target.revision !== candidate.revision) {
            entry.target = cloneTarget(candidate);
        }
        if (entry.session) {
            return { session: entry.session };
        }
        const started = await this.startSessionInternal(entry, candidate);
        if (!started.ok || !started.session) {
            return { error: started.error ?? createNotebookError('unavailableTarget', 'The notebook session could not be started.') };
        }
        return { session: started.session };
    }

    protected isKernelTargetConfirmed(entry: NotebookEntry, batch: QueuedBatch): boolean {
        const target = batch.requestedTarget;
        if (!target) {
            return false;
        }
        if (batch.kernelId && entry.pendingConfirmedKernelId === batch.kernelId) {
            return true;
        }
        if (!entry.targetConfirmed) {
            return false;
        }
        return !!entry.target && entry.target.id === target.id && entry.target.revision === target.revision;
    }

    protected async confirmTargetForExecution(entry: NotebookEntry, target: PythonTargetRef, _kernelId?: string): Promise<boolean> {
        if (!this.quickPickService || typeof this.quickPickService.show !== 'function') {
            return false;
        }
        const display = formatInterpreterDisplay(target);
        const confirmed = await this.quickPickService.show(
            [
                { label: `Run with ${target.displayName}`, description: display, id: 'run' },
                { label: 'Cancel', id: 'cancel' }
            ],
            {
                placeholder: `Use ${display ?? target.displayName} for ${entry.uri.path?.base || 'this notebook'}?`
            }
        );
        return !!confirmed && confirmed.id === 'run';
    }

    protected notifySessionError(entry: NotebookEntry, error: NotebookError): void {
        if (entry.error && entry.error.code === error.code && entry.error.message === error.message) {
            return;
        }
        entry.error = error;
        if (this.messageService?.warn) {
            void this.messageService.warn(error.message);
        }
        this.emitSessionsChanged();
    }

    // -------------------------------------------------------------------------
    // Server event handling
    // -------------------------------------------------------------------------

    protected findEntryBySession(event: NotebookServerEvent): NotebookEntry | undefined {
        for (const entry of this.entries.values()) {
            if (entry.session?.sessionId === event.sessionId) {
                return entry;
            }
        }
        return undefined;
    }

    protected handleServerEvent(event: NotebookServerEvent): void {
        const entry = this.findEntryBySession(event);
        if (!entry || !entry.session) {
            return;
        }
        if (event.generation < entry.session.generation) {
            return;
        }
        if (event.generation > entry.session.generation) {
            this.clearLiveWidgets(entry, false);
            entry.session = { sessionId: entry.session.sessionId, generation: event.generation };
            this.emitSessionsChanged();
        }
        if (event.kind !== 'sessionStatus') {
            this.invalidateVariableSnapshot(
                entry,
                'Kernel activity may have changed variables; refresh to see current variables.',
                'Kernel activity started while inspecting variables.'
            );
        }
        switch (event.kind) {
            case 'sessionStatus':
                this.handleSessionStatus(entry, event);
                break;
            case 'inputRequest':
                void this.handleInputRequest(entry, event);
                break;
            case 'executionInput':
            case 'output':
            case 'outputUpdate':
            case 'outputClear':
            case 'cellFinished':
                this.handleCellEvent(entry, event);
                break;
            case 'batchFinished':
                this.handleBatchFinished(entry, event);
                break;
            case 'liveWidgets':
                this.handleLiveWidgetsEvent(entry, event);
                break;
        }
    }

    protected emitLiveWidgetsChanged(): void {
        if (!this.disposed) {
            this.liveWidgetsChangedEmitter.fire();
        }
    }

    protected clearLiveWidgets(entry: NotebookEntry, emit = true): void {
        if (!entry.liveWidgets) {
            return;
        }
        entry.liveWidgets = undefined;
        if (emit) {
            this.emitLiveWidgetsChanged();
        }
    }

    protected handleLiveWidgetsEvent(entry: NotebookEntry, event: Extract<NotebookServerEvent, { kind: 'liveWidgets' }>): void {
        if (!entry.session || event.generation !== entry.session.generation) {
            return;
        }
        if (this.workspaceTrustService?.currentWorkspaceTrust !== true) {
            this.clearLiveWidgets(entry);
            return;
        }
        const existing = entry.liveWidgets;
        const base: LiveWidgetEntryState =
            existing ??
            ({
                supported: true,
                enabled: false,
                busy: false,
                models: new Map(),
                commByModel: new Map(),
                sequence: 0,
                intentTimestamps: []
            } satisfies LiveWidgetEntryState);
        const previousModelsJson =
            event.action === 'state' && event.enabled === true ? JSON.stringify([...base.models.values()]) : undefined;
        base.supported = true;
        base.generation = event.generation;
        if (event.action === 'reset') {
            base.models.clear();
            base.commByModel.clear();
            base.enabled = event.enabled === true;
            base.busy = false;
        } else if (event.action === 'removed') {
            if (event.busy !== undefined) {
                base.busy = event.busy === true;
            }
            for (const commId of event.commIds ?? []) {
                const removed = base.models.get(commId);
                if (removed) {
                    base.models.delete(commId);
                    base.commByModel.delete(removed.modelId);
                }
            }
        } else if (event.action === 'state') {
            base.enabled = event.enabled === true;
            base.busy = event.busy === true;
            base.models.clear();
            base.commByModel.clear();
            for (const raw of event.models ?? []) {
                const validated = validateLiveWidgetState(raw);
                if (!validated) {
                    continue;
                }
                if (base.models.size >= NOTEBOOK_WIDGET_LIMITS.maxModelsPerSession) {
                    break;
                }
                base.models.set(validated.commId, validated);
                base.commByModel.set(validated.modelId, validated.commId);
            }
            // Retained live state is bounded; reject bursts that exceed the byte budget.
            const retained = JSON.stringify([...base.models.values()]);
            if (retained.length > NOTEBOOK_WIDGET_LIMITS.maxRetainedStateBytes) {
                base.models.clear();
                base.commByModel.clear();
                base.enabled = false;
            }
        }
        entry.liveWidgets = base;
        if (previousModelsJson !== undefined && JSON.stringify([...base.models.values()]) !== previousModelsJson) {
            this.invalidateVariableSnapshot(
                entry,
                'A live widget changed kernel state; refresh to inspect current variables.',
                'Live widget update may have changed kernel variables.'
            );
        }
        this.emitLiveWidgetsChanged();
    }

    getLiveWidgetState(uri: URI): NotebookLiveWidgetState {
        const entry = this.entries.get(uri.toString());
        const trusted = this.workspaceTrustService?.currentWorkspaceTrust === true;
        if (!entry || !entry.liveWidgets) {
            return {
                trusted,
                status: entry?.status ?? 'stopped',
                ...(entry?.session ? { session: cloneSession(entry.session) } : {}),
                supported: false,
                enabled: false,
                busy: false,
                models: []
            };
        }
        return {
            trusted,
            status: entry.status,
            ...(entry.session ? { session: cloneSession(entry.session) } : {}),
            supported: entry.liveWidgets.supported,
            enabled: entry.liveWidgets.enabled === true,
            busy: entry.liveWidgets.busy === true,
            ...(entry.liveWidgets.generation !== undefined ? { generation: entry.liveWidgets.generation } : {}),
            models: [...entry.liveWidgets.models.values()]
        };
    }

    async setLiveWidgetsEnabled(uri: URI, enabled: boolean): Promise<LiveWidgetEnableOutcome> {
        const model = this.getModel(uri);
        const entry = model ? this.entries.get(uri.toString()) : undefined;
        if (!entry || !entry.session) {
            return {
                ok: false,
                error: createNotebookError('unavailableTarget', 'Start the notebook kernel before enabling live widget controls.')
            };
        }
        if (this.workspaceTrustService?.currentWorkspaceTrust !== true) {
            return { ok: false, error: createNotebookError('denied', 'Live widget controls require a trusted workspace.') };
        }
        if (!this.backend || typeof this.backend.setLiveWidgetsEnabled !== 'function') {
            return { ok: false, error: createNotebookError('unsupported', 'Live widget controls are unavailable in this build.') };
        }
        if (enabled && entry.status !== 'ready') {
            return { ok: false, error: createNotebookError('busy', 'Wait for the kernel to become idle before enabling live controls.') };
        }
        const document = this.buildDocumentRef(entry);
        if (!document) {
            return { ok: false, error: createNotebookError('staleDocument', 'The notebook document is no longer available.') };
        }
        const generation = entry.session.generation;
        let snapshot: LiveWidgetsSnapshotResult;
        try {
            snapshot = await this.backend.setLiveWidgetsEnabled({
                schemaVersion: NOTEBOOK_WIDGET_PROTOCOL_VERSION,
                session: cloneSession(entry.session),
                document,
                generation,
                enabled
            });
        } catch (error) {
            return { ok: false, error: toNotebookError(error, 'transportLost') };
        }
        if (entry.session?.generation !== generation) {
            return {
                ok: false,
                error: createNotebookError('staleDocument', 'The notebook kernel changed while updating live widget controls.')
            };
        }
        if (!snapshot || snapshot.schemaVersion !== NOTEBOOK_WIDGET_PROTOCOL_VERSION || snapshot.generation !== generation) {
            return { ok: false, error: createNotebookError('unsupported', 'The notebook backend returned an invalid live widget state.') };
        }
        if (!snapshot.ok) {
            return { ok: false, error: snapshot.error ?? createNotebookError('unsupported', 'Live widget controls could not be updated.') };
        }
        const next: LiveWidgetEntryState = entry.liveWidgets ?? {
            supported: snapshot.supported === true,
            enabled: false,
            busy: false,
            models: new Map(),
            commByModel: new Map(),
            sequence: 0,
            intentTimestamps: []
        };
        next.supported = snapshot.supported === true;
        next.enabled = snapshot.enabled === true;
        next.busy = snapshot.busy === true;
        next.generation = generation;
        if (next.enabled || next.supported) {
            next.models.clear();
            next.commByModel.clear();
            for (const raw of snapshot.models ?? []) {
                const validated = validateLiveWidgetState(raw);
                if (!validated) {
                    continue;
                }
                if (next.models.size >= NOTEBOOK_WIDGET_LIMITS.maxModelsPerSession) {
                    break;
                }
                next.models.set(validated.commId, validated);
                next.commByModel.set(validated.modelId, validated.commId);
            }
        }
        entry.liveWidgets = next;
        this.emitLiveWidgetsChanged();
        return { ok: true, state: this.getLiveWidgetState(uri) };
    }

    async updateLiveWidget(uri: URI, commId: string, modelId: string, intent: LiveWidgetIntent): Promise<LiveWidgetIntentResult> {
        const entry = this.entries.get(uri.toString());
        const generation = entry?.session?.generation ?? -1;
        const reject = (code: NotebookErrorCode, message: string): LiveWidgetIntentResult => ({
            schemaVersion: NOTEBOOK_WIDGET_PROTOCOL_VERSION,
            ok: false,
            generation,
            sequence: entry?.liveWidgets?.sequence ?? 0,
            applied: false,
            error: createNotebookError(code, message)
        });
        if (!entry || !entry.session || !entry.liveWidgets) {
            return reject('unavailableTarget', 'Live widget controls are not active for this notebook.');
        }
        if (this.workspaceTrustService?.currentWorkspaceTrust !== true) {
            return reject('denied', 'Live widget controls require a trusted workspace.');
        }
        if (!entry.liveWidgets.enabled) {
            return reject('denied', 'Enable live controls for this session before sending changes.');
        }
        if (
            entry.status !== 'ready' ||
            entry.pendingInput ||
            entry.activeCells.size > 0 ||
            entry.queuedBatches.length > 0 ||
            entry.liveWidgets.busy
        ) {
            return reject('busy', 'Live widget controls are paused while the kernel is busy or waiting for input.');
        }
        if (!this.backend || typeof this.backend.updateLiveWidget !== 'function') {
            return reject('unsupported', 'Live widget updates are unavailable in this build.');
        }
        const state = entry.liveWidgets.models.get(commId);
        if (!state || state.modelId !== modelId) {
            return reject('staleDocument', 'This widget is no longer live in the current kernel session.');
        }
        const validation = validateLiveWidgetIntent(state, intent);
        if (!validation.ok) {
            return reject('unsupported', validation.reason);
        }
        const now = this.now();
        entry.liveWidgets.intentTimestamps = entry.liveWidgets.intentTimestamps.filter((time) => now - time < 1000);
        if (entry.liveWidgets.intentTimestamps.length >= NOTEBOOK_WIDGET_LIMITS.maxUpdatesPerSecond) {
            return reject('busy', 'Too many live widget updates; wait a moment and try again.');
        }
        const document = this.buildDocumentRef(entry);
        if (!document) {
            return reject('staleDocument', 'The notebook document is no longer available.');
        }
        entry.liveWidgets.sequence += 1;
        const sequence = entry.liveWidgets.sequence;
        entry.liveWidgets.intentTimestamps.push(now);
        entry.liveWidgets.busy = true;
        this.emitLiveWidgetsChanged();
        const clearBusy = (): void => {
            if (entry.liveWidgets?.busy) {
                entry.liveWidgets.busy = false;
                this.emitLiveWidgetsChanged();
            }
        };
        let result: LiveWidgetIntentResult;
        try {
            result = await this.backend.updateLiveWidget({
                schemaVersion: NOTEBOOK_WIDGET_PROTOCOL_VERSION,
                session: cloneSession(entry.session),
                document,
                generation,
                sequence,
                commId,
                modelId,
                intent
            });
        } catch (error) {
            clearBusy();
            const normalized = toNotebookError(error, 'transportLost');
            return {
                schemaVersion: NOTEBOOK_WIDGET_PROTOCOL_VERSION,
                ok: false,
                generation,
                sequence,
                applied: false,
                error: normalized
            };
        }
        if (
            !result ||
            result.schemaVersion !== NOTEBOOK_WIDGET_PROTOCOL_VERSION ||
            result.generation !== generation ||
            result.sequence !== sequence
        ) {
            clearBusy();
            return {
                schemaVersion: NOTEBOOK_WIDGET_PROTOCOL_VERSION,
                ok: false,
                generation,
                sequence,
                applied: false,
                error: createNotebookError('unsupported', 'The notebook backend returned an invalid live widget result.')
            };
        }
        if (!result.ok) {
            clearBusy();
        }
        return result;
    }

    protected clearPendingInput(entry: NotebookEntry, runId?: string, cellHandle?: number): void {
        const pending = entry.pendingInput;
        if (!pending) {
            return;
        }
        if (runId !== undefined && pending.runId !== runId) {
            return;
        }
        if (cellHandle !== undefined && pending.cellHandle !== cellHandle) {
            return;
        }
        entry.pendingInput = undefined;
        try {
            this.quickInputService?.hide?.();
        } catch {
            // Best-effort dismissal of our own quick input.
        }
    }

    protected async handleInputRequest(entry: NotebookEntry, event: Extract<NotebookServerEvent, { kind: 'inputRequest' }>): Promise<void> {
        const active = entry.activeCells.get(`${event.runId}:${event.cellHandle}`);
        if (!active || active.done || event.generation !== active.session.generation) {
            return;
        }
        if (entry.pendingInput) {
            return;
        }
        const document = this.buildDocumentRef(entry) ?? entry.document;
        if (!document || !entry.session) {
            return;
        }
        if (entry.session.sessionId !== active.session.sessionId || entry.session.generation !== active.session.generation) {
            return;
        }
        const pending: PendingNotebookInput = {
            inputId: event.inputId,
            runId: event.runId,
            cellHandle: event.cellHandle,
            sessionId: active.session.sessionId,
            generation: active.session.generation
        };
        entry.pendingInput = pending;
        const prompt =
            (typeof event.prompt === 'string'
                ? event.prompt.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ').trim()
                : '') || 'Enter a value for input():';
        const quickInput = this.quickInputService;
        const maxInputBytes = NOTEBOOK_LIMITS.maxInputBytes;
        const limitMessage = `Input exceeds the ${Math.floor(maxInputBytes / 1024)} KiB limit. Shorten it or press Escape to cancel.`;
        const validateInput = async (candidate: string): Promise<string | undefined> =>
            utf8Length(candidate) > maxInputBytes ? limitMessage : undefined;
        let validationMessage: string | undefined;
        let retainedValue: string | undefined;
        const sendReply = async (
            cancelled: boolean,
            replyValue?: string
        ): Promise<{ readonly retry: boolean; readonly message?: string } | undefined> => {
            const currentSession = entry.session;
            if (
                !currentSession ||
                currentSession.sessionId !== pending.sessionId ||
                currentSession.generation !== pending.generation ||
                !this.backend ||
                typeof this.backend.inputReply !== 'function'
            ) {
                return undefined;
            }
            try {
                const result = await this.backend.inputReply({
                    session: cloneSession(currentSession),
                    document,
                    inputId: pending.inputId,
                    ...(cancelled ? { cancelled: true } : { value: replyValue ?? '' })
                });
                if (!result?.ok && result?.error) {
                    const resultError = normalizeNotebookError(result.error);
                    if (resultError.code !== 'staleDocument') {
                        console.warn('[NukeNotebook] Interactive input reply failed:', resultError.message);
                        try {
                            if (entry.pendingInput === pending) {
                                void this.messageService?.warn(resultError.message);
                            }
                        } catch {
                            // Message service can be unavailable during disposal.
                        }
                    }
                    return {
                        retry: resultError.code === 'unsupported' && entry.pendingInput === pending,
                        ...(resultError.message ? { message: resultError.message } : {})
                    };
                }
                return { retry: false };
            } catch (error) {
                console.warn('[NukeNotebook] Interactive input reply failed:', errorDetail(error));
                try {
                    if (entry.pendingInput === pending) {
                        void this.messageService?.warn('Interactive input reply failed. The notebook was not modified.');
                    }
                } catch {
                    // Message service can be unavailable during disposal.
                }
                return { retry: false };
            }
        };
        try {
            while (entry.pendingInput === pending) {
                let value: string | undefined;
                if (quickInput && typeof quickInput.input === 'function') {
                    try {
                        value = await quickInput.input({
                            title: 'Notebook input',
                            prompt: validationMessage ? `${prompt} ${validationMessage}` : prompt,
                            placeHolder: event.password ? 'Enter password' : 'Enter value',
                            password: event.password === true,
                            ignoreFocusLost: true,
                            ...(retainedValue !== undefined ? { value: retainedValue } : {}),
                            validateInput
                        });
                    } catch {
                        value = undefined;
                    }
                }
                if (entry.pendingInput !== pending) {
                    return;
                }
                if (typeof value !== 'string') {
                    await sendReply(true);
                    break;
                }
                if (utf8Length(value) > maxInputBytes) {
                    retainedValue = value;
                    validationMessage = limitMessage;
                    continue;
                }
                const reply = await sendReply(false, value);
                if (reply?.retry) {
                    retainedValue = value;
                    validationMessage = reply.message ?? limitMessage;
                    continue;
                }
                break;
            }
        } finally {
            if (entry.pendingInput === pending) {
                entry.pendingInput = undefined;
            }
        }
    }

    protected handleSessionStatus(entry: NotebookEntry, event: Extract<NotebookServerEvent, { kind: 'sessionStatus' }>): void {
        const variableReason =
            event.status === 'busy' || event.status === 'interrupting'
                ? 'Kernel activity may have changed variables; refresh to see current variables.'
                : 'Kernel session changed; refresh to inspect current variables.';
        this.invalidateVariableSnapshot(entry, variableReason, 'Kernel session changed while inspecting variables.');
        if (
            event.status === 'starting' ||
            event.status === 'restarting' ||
            event.status === 'shuttingDown' ||
            event.status === 'failed' ||
            event.status === 'stopped'
        ) {
            this.clearLiveWidgets(entry);
        }
        entry.status = event.status;
        if (event.target) {
            entry.target = cloneTarget(event.target);
        }
        if (event.error) {
            entry.error = event.error;
        }
        if (event.status === 'failed' || event.status === 'stopped') {
            const reason = event.error?.message ?? (event.status === 'failed' ? 'Notebook kernel failed.' : 'Notebook kernel stopped.');
            this.cancelWorkLocally(entry, reason, event.status === 'failed' ? 'kernelExited' : 'interrupted');
            if (event.status === 'failed' && event.error) {
                entry.error = event.error;
            }
            if (event.status === 'stopped') {
                entry.status = 'stopped';
                entry.session = undefined;
                entry.error = undefined;
            } else {
                entry.session = undefined;
                entry.status = 'failed';
            }
        }
        this.emitSessionsChanged();
    }

    protected handleCellEvent(
        entry: NotebookEntry,
        event: Extract<NotebookServerEvent, { kind: 'executionInput' | 'output' | 'outputUpdate' | 'outputClear' | 'cellFinished' }>
    ): void {
        const active = entry.activeCells.get(`${event.runId}:${event.cellHandle}`);
        if (!active || active.done) {
            return;
        }
        if (event.generation !== active.session.generation) {
            return;
        }
        const mapped = active.mapper.map(event, { now: this.now() });
        if (!mapped) {
            return;
        }
        if (mapped.updates.length > 0) {
            if (mapped.kind === 'updates' && (event.kind === 'output' || event.kind === 'outputUpdate')) {
                active.receivedOutput = true;
            }
            this.applyUpdates(active, mapped.updates);
        }
        if (mapped.dropped.length > 0 && event.kind === 'output') {
            // Drop notices are already attached as safe plain-text items.
            console.warn(`[NukeNotebook] Sanitized ${mapped.dropped.length} output item(s) for cell ${event.cellHandle}.`);
        }
        if (mapped.kind === 'cellFinished') {
            this.clearPendingInput(entry, event.runId, event.cellHandle);
            this.completeActive(active, mapped.status ?? 'failed', mapped.error);
        }
    }

    protected handleBatchFinished(entry: NotebookEntry, event: Extract<NotebookServerEvent, { kind: 'batchFinished' }>): void {
        this.clearPendingInput(entry, event.runId);
        for (const active of Array.from(entry.activeCells.values())) {
            if (active.runId !== event.runId || active.done) {
                continue;
            }
            if (event.status === 'ok') {
                this.completeActive(active, 'ok');
            } else if (event.status === 'interrupted') {
                this.completeActive(active, 'interrupted', event.error);
            } else if (event.status === 'cancelled') {
                this.completeActive(active, 'skipped', event.error ?? createNotebookError('interrupted', 'Execution cancelled.'));
            } else {
                this.completeActive(active, 'failed', event.error);
            }
        }
    }

    protected applyUpdates(active: ActiveCell, updates: Parameters<CellExecution['update']>[0]): void {
        if (!this.isExecutionLive(active.entry.uri, active.item.handle, active.execution)) {
            return;
        }
        try {
            active.execution.update(updates);
        } catch (error) {
            console.warn('[NukeNotebook] Failed to apply cell execution update:', errorDetail(error));
        }
    }

    protected completeActive(active: ActiveCell, status: CellFinishStatus, error?: NotebookError): void {
        if (active.done) {
            return;
        }
        active.done = true;
        if (active.interruptTimer !== undefined) {
            clearTimeout(active.interruptTimer);
            active.interruptTimer = undefined;
        }
        const lastSuccess = mapCellFinishedStatus(status);
        active.lastSuccess = lastSuccess;
        active.finalStatus = status;
        active.finalError = error;
        active.item.outcome = status === 'ok' ? 'ok' : status === 'interrupted' ? 'cancelled' : status === 'skipped' ? 'skipped' : 'failed';
        active.item.outcomeError = status === 'ok' ? undefined : error;
        const notices: { text: string; metadata?: Record<string, unknown> }[] = [];
        const entry = active.entry;
        const model = this.liveModel(entry);
        if (model) {
            const identityModel = model as unknown as NotebookModelIdentityLike;
            this.identity.syncModelSources(identityModel);
            const stale = active.stale || this.identity.isCellRefStale(identityModel, active.item.ref);
            const cell = this.findCell(model, active.item.handle);
            if (stale && cell && !active.staleNoticeAdded) {
                active.staleNoticeAdded = true;
                const reason = this.identity.getCellStaleReason(identityModel, active.item.ref);
                notices.push({
                    text:
                        reason === 'removed'
                            ? '[Nuke Notebook] This result was produced for a cell that was removed.'
                            : '[Nuke Notebook] This result was produced for an earlier version of the cell. Re-run to refresh.',
                    metadata: { nukeNotebook: { stale: true } }
                });
            }
        }
        if (status !== 'ok' && !(status === 'error' && active.receivedOutput)) {
            const text =
                error?.message ??
                (status === 'interrupted' ? 'Execution interrupted.' : status === 'skipped' ? 'Execution skipped.' : 'Execution failed.');
            notices.push({ text });
        }
        this.finishExecution(entry.uri, active.item.handle, active.execution, lastSuccess, notices);
        entry.activeCells.delete(`${active.runId}:${active.item.handle}`);
        if (entry.activeByHandle.get(active.item.handle) === active) {
            entry.activeByHandle.delete(active.item.handle);
        }
        active.item.state = 'done';
        active.resolveFinished();
    }

    protected finishExecution(
        uri: URI,
        handle: number,
        execution: CellExecution,
        lastRunSuccess: boolean,
        notices: readonly { text: string; metadata?: Record<string, unknown> }[]
    ): void {
        if (this.completedExecutions.has(execution)) {
            return;
        }
        if (!this.isExecutionLive(uri, handle, execution)) {
            this.completedExecutions.add(execution);
            return;
        }
        try {
            if (execution.state === NotebookCellExecutionState.Unconfirmed) {
                execution.confirm();
            }
            for (const notice of notices) {
                const outputId = `nuke-notebook-notice-${++this.noticeCounter}`;
                execution.update([createTextNoticeUpdate(handle, outputId, notice.text, notice.metadata)]);
            }
            this.completedExecutions.add(execution);
            execution.complete({ lastRunSuccess, runEndTime: this.now() });
        } catch (error) {
            this.completedExecutions.add(execution);
            console.warn('[NukeNotebook] Failed to complete cell execution:', errorDetail(error));
        }
    }

    protected skipItemSync(
        entry: NotebookEntry,
        item: BatchItem,
        notice: string | undefined,
        status: NotebookExecutionItemStatus = 'skipped',
        error?: NotebookError
    ): void {
        if (item.state === 'done') {
            return;
        }
        item.state = 'done';
        item.outcome = status;
        item.outcomeError = error;
        const execution = item.execution ?? this.lookupExecution(entry.uri, item.handle);
        if (execution) {
            item.execution = execution;
            this.finishExecution(entry.uri, item.handle, execution, false, notice ? [{ text: notice }] : []);
        }
    }

    protected ensureExecution(uri: URI, handle: number): CellExecution | undefined {
        const existing = this.lookupExecution(uri, handle);
        if (existing) {
            return existing;
        }
        if (!this.executionStateService || typeof this.executionStateService.getOrCreateCellExecution !== 'function') {
            return undefined;
        }
        return this.executionStateService.getOrCreateCellExecution(uri, handle);
    }

    protected lookupExecution(uri: URI, handle: number): CellExecution | undefined {
        if (!this.executionStateService || typeof this.executionStateService.getCellExecution !== 'function') {
            return undefined;
        }
        try {
            return this.executionStateService.getCellExecution(CellUri.generate(uri, handle));
        } catch {
            return undefined;
        }
    }

    protected isExecutionLive(uri: URI, handle: number, execution: CellExecution): boolean {
        if (this.completedExecutions.has(execution)) {
            return false;
        }
        if (!this.executionStateService || typeof this.executionStateService.getCellExecution !== 'function') {
            return true;
        }
        try {
            const live = this.executionStateService.getCellExecution(CellUri.generate(uri, handle));
            return live === execution;
        } catch {
            return true;
        }
    }

    protected confirmExecutionIfNeeded(execution: CellExecution): void {
        if (execution.state === NotebookCellExecutionState.Unconfirmed) {
            execution.confirm();
        }
    }

    // -------------------------------------------------------------------------
    // Work cancellation, model removal and transport loss
    // -------------------------------------------------------------------------

    protected cancelWorkLocally(entry: NotebookEntry, reason: string, code: NotebookErrorCode): void {
        entry.epoch += 1;
        this.clearPendingInput(entry);
        const error = createNotebookError(code, reason);
        const itemStatus: NotebookExecutionItemStatus = code === 'interrupted' ? 'cancelled' : 'failed';
        for (const batch of entry.queuedBatches) {
            for (const item of batch.items) {
                if (item.state === 'queued' || item.state === 'dispatching') {
                    this.skipItemSync(entry, item, `Skipped: ${reason}`, itemStatus, error);
                }
            }
        }
        for (const active of Array.from(entry.activeCells.values())) {
            this.completeActive(active, 'failed', error);
        }
    }

    protected handleTransportLost(): void {
        for (const entry of this.entries.values()) {
            const hadSession = !!entry.session;
            this.clearLiveWidgets(entry);
            const error = createNotebookError('transportLost', 'The connection to the notebook session was lost.');
            this.invalidateVariableSnapshot(
                entry,
                'The connection to the notebook session was lost; refresh after reconnecting.',
                'Connection lost while inspecting variables.'
            );
            this.cancelWorkLocally(entry, error.message, 'transportLost');
            entry.session = undefined;
            if (hadSession || entry.status !== 'stopped') {
                entry.status = 'failed';
                entry.error = error;
                entry.startedAt = undefined;
            }
        }
        this.emitSessionsChanged();
    }

    protected async handleNotebookDocumentRemoved(model: NotebookModel): Promise<void> {
        for (const entry of Array.from(this.entries.values())) {
            if (entry.model === model) {
                this.removeEntry(entry, 'The notebook was closed.');
            }
        }
    }

    protected removeEntry(entry: NotebookEntry, reason: string): void {
        this.clearLiveWidgets(entry);
        this.invalidateVariableSnapshot(
            entry,
            'The notebook was closed; its variable summary is no longer current.',
            'Notebook closed while inspecting variables.'
        );
        if (this.entries.get(entry.key) === entry) {
            this.entries.delete(entry.key);
        }
        this.pendingKernelSelections.delete(entry.key);
        const session = entry.session ? cloneSession(entry.session) : undefined;
        const document = entry.document ?? {
            workspaceId: entry.workspaceId,
            uri: entry.uri.toString(),
            modelId: `disposed-${entry.key}`,
            revision: 0
        };
        entry.modelDisposables.dispose();
        entry.model = undefined;
        this.cancelWorkLocally(entry, reason, 'staleDocument');
        entry.session = undefined;
        entry.status = 'stopped';
        entry.error = undefined;
        entry.startedAt = undefined;
        entry.document = undefined;
        entry.variableSnapshot = undefined;
        entry.pendingVariableInspection = undefined;
        entry.pendingInput = undefined;
        entry.queuedBatches.length = 0;
        entry.activeCells.clear();
        entry.activeByHandle.clear();
        entry.queue = Promise.resolve();
        if (session && this.backend && typeof this.backend.shutdown === 'function') {
            void this.backend.shutdown({ session, document }).catch((error) => {
                console.warn('[NukeNotebook] Failed to shut down disposed notebook session:', errorDetail(error));
            });
        }
        this.emitSessionsChanged();
    }

    protected emitSessionsChanged(): void {
        if (!this.disposed) {
            this.sessionsChangedEmitter.fire();
        }
    }

    dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        this.listenerDisposables.dispose();
        for (const entry of Array.from(this.entries.values())) {
            const session = entry.session ? cloneSession(entry.session) : undefined;
            const document = entry.document ?? {
                workspaceId: entry.workspaceId,
                uri: entry.uri.toString(),
                modelId: `disposed-${entry.key}`,
                revision: 0
            };
            entry.modelDisposables.dispose();
            entry.model = undefined;
            this.clearLiveWidgets(entry, false);
            this.cancelWorkLocally(entry, 'Notebook service disposed.', 'staleDocument');
            entry.session = undefined;
            entry.document = undefined;
            entry.variableSnapshot = undefined;
            entry.pendingVariableInspection = undefined;
            entry.pendingInput = undefined;
            entry.queuedBatches.length = 0;
            entry.activeCells.clear();
            entry.activeByHandle.clear();
            entry.queue = Promise.resolve();
            if (session && this.backend && typeof this.backend.shutdown === 'function') {
                void this.backend.shutdown({ session, document }).catch(() => undefined);
            }
        }
        this.entries.clear();
        this.pendingKernelSelections.clear();
        this.pendingExecutionUris.clear();
        this.invalidateReadinessCache();
        this.sessionsChangedEmitter.dispose();
        this.variablesChangedEmitter.dispose();
        this.liveWidgetsChangedEmitter.dispose();
    }
}

const LIVE_WIDGET_MODULES = new Set(['@jupyter-widgets/controls']);
const LIVE_WIDGET_MODEL_NAMES = new Set(['IntSliderModel', 'FloatSliderModel', 'CheckboxModel', 'DropdownModel', 'ButtonModel']);
const LIVE_WIDGET_CONTROL_PATTERN = /[\u0000-\u001f\u007f]/;

function liveWidgetPlainObject(value: unknown): value is Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return false;
    }
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

function liveWidgetString(value: unknown, maxLength: number): string | undefined {
    if (typeof value !== 'string' || value.length === 0 || value.length > maxLength || LIVE_WIDGET_CONTROL_PATTERN.test(value)) {
        return undefined;
    }
    return value;
}

function liveWidgetFinite(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

/** Validate one backend-emitted live widget state record; unknown shapes fail closed. */
export function validateLiveWidgetState(raw: unknown): LiveWidgetState | undefined {
    if (!liveWidgetPlainObject(raw)) {
        return undefined;
    }
    const commId = liveWidgetString(raw.commId, NOTEBOOK_WIDGET_LIMITS.maxStringLength);
    const modelId = liveWidgetString(raw.modelId, NOTEBOOK_WIDGET_LIMITS.maxStringLength);
    const moduleName = raw.module;
    const modelName = raw.modelName;
    const description =
        typeof raw.description === 'string' ? raw.description.slice(0, NOTEBOOK_WIDGET_LIMITS.maxDescriptionLength) : undefined;
    const disabled = raw.disabled === true;
    const revision = raw.revision;
    const origin = liveWidgetPlainObject(raw.origin) ? raw.origin : undefined;
    const runId = origin ? liveWidgetString(origin.runId, 200) : undefined;
    const cellHandle = origin?.cellHandle;
    if (
        !commId ||
        !modelId ||
        typeof moduleName !== 'string' ||
        !LIVE_WIDGET_MODULES.has(moduleName) ||
        typeof modelName !== 'string' ||
        !LIVE_WIDGET_MODEL_NAMES.has(modelName) ||
        description === undefined ||
        !Number.isSafeInteger(revision) ||
        (revision as number) < 0 ||
        !origin ||
        !runId ||
        !Number.isSafeInteger(cellHandle) ||
        (cellHandle as number) < 0
    ) {
        return undefined;
    }
    const moduleVersion = raw.moduleVersion === undefined ? undefined : liveWidgetString(raw.moduleVersion, 40);
    if (raw.moduleVersion !== undefined && !moduleVersion) {
        return undefined;
    }
    const base = {
        commId,
        modelId,
        module: '@jupyter-widgets/controls' as const,
        modelName: modelName as LiveWidgetState['modelName'],
        ...(moduleVersion ? { moduleVersion } : {}),
        description,
        disabled,
        revision: revision as number,
        origin: { runId, cellHandle: cellHandle as number }
    };
    if (modelName === 'IntSliderModel' || modelName === 'FloatSliderModel') {
        const value = raw.value;
        const min = raw.min;
        const max = raw.max;
        const step = raw.step;
        if (!liveWidgetFinite(value) || !liveWidgetFinite(min) || !liveWidgetFinite(max) || !liveWidgetFinite(step)) {
            return undefined;
        }
        if (min > max || step <= 0) {
            return undefined;
        }
        if (
            modelName === 'IntSliderModel' &&
            (!Number.isSafeInteger(value) || !Number.isSafeInteger(min) || !Number.isSafeInteger(max) || !Number.isSafeInteger(step))
        ) {
            return undefined;
        }
        if (value < min || value > max) {
            return undefined;
        }
        return {
            ...base,
            kind: 'slider',
            numericKind: modelName === 'IntSliderModel' ? 'integer' : 'float',
            value,
            min,
            max,
            step
        };
    }
    if (modelName === 'CheckboxModel') {
        if (typeof raw.value !== 'boolean') {
            return undefined;
        }
        return { ...base, kind: 'checkbox', value: raw.value };
    }
    if (modelName === 'DropdownModel') {
        if (!Array.isArray(raw.options) || raw.options.length === 0 || raw.options.length > NOTEBOOK_WIDGET_LIMITS.maxChoicesPerControl) {
            return undefined;
        }
        const options: Array<{ label: string; value: string | number | boolean }> = [];
        for (const entry of raw.options) {
            if (!liveWidgetPlainObject(entry)) {
                return undefined;
            }
            const label = typeof entry.label === 'string' ? entry.label : undefined;
            const value = entry.value;
            const scalar = typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
            if (
                label === undefined ||
                label.length > NOTEBOOK_WIDGET_LIMITS.maxOptionLabelLength ||
                !scalar ||
                (typeof value === 'number' && !Number.isFinite(value)) ||
                (typeof value === 'string' && value.length > NOTEBOOK_WIDGET_LIMITS.maxStringLength)
            ) {
                return undefined;
            }
            options.push({ label, value: value as string | number | boolean });
        }
        const value = raw.value;
        const validValue =
            value === undefined
                ? undefined
                : typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
                  ? value
                  : null;
        if (validValue === null) {
            return undefined;
        }
        const selectedIndex = validValue === undefined ? -1 : options.findIndex((option) => Object.is(option.value, validValue));
        return {
            ...base,
            kind: 'dropdown',
            options,
            ...(validValue !== undefined ? { value: validValue } : {}),
            selectedIndex
        };
    }
    if (modelName === 'ButtonModel') {
        return { ...base, kind: 'button' };
    }
    return undefined;
}

/** Validate a controlled browser intent against the current live model state. */
export function validateLiveWidgetIntent(
    state: LiveWidgetState,
    intent: unknown
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
    if (!liveWidgetPlainObject(intent) || typeof intent.kind !== 'string') {
        return { ok: false, reason: 'widget change intent is malformed' };
    }
    if (state.kind === 'slider') {
        if (intent.kind !== 'set-number' || !liveWidgetFinite(intent.value)) {
            return { ok: false, reason: 'slider accepts only a finite numeric value' };
        }
        const value = intent.value;
        if (value < state.min || value > state.max) {
            return { ok: false, reason: 'slider value is outside the saved bounds' };
        }
        if (state.numericKind === 'integer' && !Number.isSafeInteger(value)) {
            return { ok: false, reason: 'integer slider value must be a safe integer' };
        }
        const step = state.step;
        if (step > 0) {
            const steps = (value - state.min) / step;
            const tolerance = state.numericKind === 'integer' ? 0 : 1e-6;
            if (Math.abs(steps - Math.round(steps)) > tolerance) {
                return { ok: false, reason: 'slider value does not match the step grid' };
            }
        }
        return { ok: true };
    }
    if (state.kind === 'checkbox') {
        if (intent.kind !== 'set-boolean' || typeof intent.value !== 'boolean') {
            return { ok: false, reason: 'checkbox accepts only a boolean value' };
        }
        return { ok: true };
    }
    if (state.kind === 'dropdown') {
        if (
            intent.kind !== 'select-option' ||
            typeof intent.index !== 'number' ||
            !Number.isInteger(intent.index) ||
            intent.index < 0 ||
            intent.index >= state.options.length
        ) {
            return { ok: false, reason: 'dropdown selection index is invalid' };
        }
        return { ok: true };
    }
    if (state.kind === 'button') {
        if (intent.kind !== 'click') {
            return { ok: false, reason: 'button accepts only an explicit click intent' };
        }
        return { ok: true };
    }
    return { ok: false, reason: 'unsupported widget model' };
}

const VARIABLE_TYPE_SET = new Set<string>(NOTEBOOK_VARIABLE_TYPES);
const VARIABLE_NAME_CONTROL_PATTERN = /[\u0000-\u001f\u007f]/;

function validateVariableDetailResult(raw: unknown, expectedName: string): InspectedVariableDetail | undefined {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return undefined;
    }
    const detail = raw as Partial<InspectedVariableDetail>;
    if (detail.name !== expectedName || !detail.kind || !['value', 'array', 'table', 'summary'].includes(detail.kind)) {
        return undefined;
    }
    if (detail.typeName !== undefined) {
        if (
            typeof detail.typeName !== 'string' ||
            !detail.typeName ||
            unicodeCodePointLength(detail.typeName) > NOTEBOOK_VARIABLE_LIMITS.maxTypeNameLength ||
            VARIABLE_NAME_CONTROL_PATTERN.test(detail.typeName)
        ) {
            return undefined;
        }
    }
    if (detail.kind === 'value' || detail.kind === 'summary') {
        if (typeof detail.text !== 'string' || unicodeCodePointLength(detail.text) > NOTEBOOK_VARIABLE_LIMITS.maxDetailTextLength) {
            return undefined;
        }
        return {
            name: detail.name,
            kind: detail.kind,
            ...(detail.typeName ? { typeName: detail.typeName } : {}),
            text: detail.text,
            truncated: detail.truncated === true
        };
    }
    if (detail.kind === 'array') {
        const shapeValid =
            Array.isArray(detail.shape) &&
            detail.shape.length > 0 &&
            detail.shape.length <= 8 &&
            detail.shape.every((dim) => typeof dim === 'number' && Number.isInteger(dim) && dim >= 0 && dim <= 1_000_000_000);
        const valuesValid =
            detail.values === undefined ||
            (Array.isArray(detail.values) &&
                detail.values.length <= NOTEBOOK_VARIABLE_LIMITS.maxArrayValues &&
                detail.values.every((value) => value === null || (typeof value === 'number' && Number.isFinite(value))));
        const gridValid =
            detail.grid === undefined ||
            (Array.isArray(detail.grid) &&
                detail.grid.length <= NOTEBOOK_VARIABLE_LIMITS.maxArraySide &&
                detail.grid.every(
                    (row) =>
                        Array.isArray(row) &&
                        row.length <= NOTEBOOK_VARIABLE_LIMITS.maxArraySide &&
                        row.every((value) => value === null || (typeof value === 'number' && Number.isFinite(value)))
                ));
        if (
            !shapeValid ||
            !valuesValid ||
            !gridValid ||
            (detail.dtype !== undefined && (typeof detail.dtype !== 'string' || unicodeCodePointLength(detail.dtype) > 64))
        ) {
            return undefined;
        }
        const result: InspectedVariableDetail = {
            name: detail.name,
            kind: 'array',
            ...(detail.typeName ? { typeName: detail.typeName } : {}),
            shape: detail.shape as number[],
            ...(detail.dtype ? { dtype: detail.dtype } : {}),
            ...(detail.values !== undefined ? { values: detail.values } : {}),
            ...(detail.grid !== undefined ? { grid: detail.grid } : {}),
            truncated: detail.truncated === true
        };
        return result;
    }
    if (detail.kind === 'table') {
        if (
            !Array.isArray(detail.columns) ||
            detail.columns.length > NOTEBOOK_VARIABLE_LIMITS.maxTableColumns * 2 ||
            !Array.isArray(detail.rows) ||
            detail.rows.length > NOTEBOOK_VARIABLE_LIMITS.maxTableRows * 2 ||
            detail.rows.some(
                (row) =>
                    !Array.isArray(row) ||
                    row.length > NOTEBOOK_VARIABLE_LIMITS.maxTableColumns * 2 ||
                    row.some(
                        (cell) =>
                            cell !== null &&
                            (typeof cell === 'string'
                                ? unicodeCodePointLength(cell) > 200
                                : typeof cell === 'number'
                                  ? !Number.isFinite(cell)
                                  : typeof cell !== 'boolean')
                    )
            ) ||
            typeof detail.totalRows !== 'number' ||
            !Number.isInteger(detail.totalRows) ||
            detail.totalRows < 0 ||
            typeof detail.totalColumns !== 'number' ||
            !Number.isInteger(detail.totalColumns) ||
            detail.totalColumns < 0
        ) {
            return undefined;
        }
        const columns: string[] = [];
        for (const column of detail.columns as unknown[]) {
            if (typeof column === 'string') {
                if (unicodeCodePointLength(column) > 120 || VARIABLE_NAME_CONTROL_PATTERN.test(column)) {
                    return undefined;
                }
                columns.push(column);
            } else if (typeof column === 'number' && Number.isInteger(column)) {
                const converted = String(column);
                if (unicodeCodePointLength(converted) > 120) {
                    return undefined;
                }
                columns.push(converted);
            } else {
                return undefined;
            }
        }
        return {
            name: detail.name,
            kind: 'table',
            ...(detail.typeName ? { typeName: detail.typeName } : {}),
            columns,
            rows: detail.rows as Array<Array<string | number | boolean | null>>,
            totalRows: detail.totalRows,
            totalColumns: detail.totalColumns,
            truncated: detail.truncated === true
        };
    }
    return undefined;
}

function validateVariableInspectResult(
    result: InspectVariablesResult
): { variables: InspectedVariable[]; totalCount: number; truncated: boolean; snapshotSequence: number } | undefined {
    if (
        !Array.isArray(result.variables) ||
        result.variables.length > NOTEBOOK_VARIABLE_LIMITS.maxRows ||
        typeof result.totalCount !== 'number' ||
        !Number.isSafeInteger(result.totalCount) ||
        result.totalCount < result.variables.length ||
        typeof result.truncated !== 'boolean' ||
        typeof result.snapshotSequence !== 'number' ||
        !Number.isSafeInteger(result.snapshotSequence) ||
        result.snapshotSequence < 1 ||
        (result.truncated !== true && result.totalCount !== result.variables.length)
    ) {
        return undefined;
    }
    const variables: InspectedVariable[] = [];
    for (const entry of result.variables) {
        const name = entry?.name;
        const type = entry?.type;
        if (
            typeof name !== 'string' ||
            name.length === 0 ||
            unicodeCodePointLength(name) > NOTEBOOK_VARIABLE_LIMITS.maxNameLength ||
            VARIABLE_NAME_CONTROL_PATTERN.test(name) ||
            typeof type !== 'string' ||
            unicodeCodePointLength(type) > NOTEBOOK_VARIABLE_LIMITS.maxTypeLength ||
            !VARIABLE_TYPE_SET.has(type)
        ) {
            return undefined;
        }
        const variable: InspectedVariable = { name, type: type as NotebookVariableType };
        if (entry.typeName !== undefined) {
            if (
                typeof entry.typeName !== 'string' ||
                entry.typeName.length === 0 ||
                unicodeCodePointLength(entry.typeName) > NOTEBOOK_VARIABLE_LIMITS.maxTypeNameLength ||
                VARIABLE_NAME_CONTROL_PATTERN.test(entry.typeName)
            ) {
                return undefined;
            }
            variable.typeName = entry.typeName;
        }
        if (entry.preview !== undefined) {
            if (
                typeof entry.preview !== 'string' ||
                unicodeCodePointLength(entry.preview) > NOTEBOOK_VARIABLE_LIMITS.maxPreviewLength ||
                VARIABLE_NAME_CONTROL_PATTERN.test(entry.preview)
            ) {
                return undefined;
            }
            variable.preview = entry.preview;
        }
        variables.push(variable);
    }
    return {
        variables,
        totalCount: result.totalCount,
        truncated: result.truncated,
        snapshotSequence: result.snapshotSequence
    };
}

function uniqueNumbers(values: readonly number[]): number[] {
    const seen = new Set<number>();
    const result: number[] = [];
    for (const value of values) {
        if (typeof value === 'number' && Number.isFinite(value) && !seen.has(value)) {
            seen.add(value);
            result.push(value);
        }
    }
    return result;
}

function utf8Length(text: string): number {
    let bytes = 0;
    for (let index = 0; index < text.length; index += 1) {
        const code = text.charCodeAt(index);
        if (code < 0x80) {
            bytes += 1;
        } else if (code < 0x800) {
            bytes += 2;
        } else if (code >= 0xd800 && code <= 0xdbff) {
            const next = index + 1 < text.length ? text.charCodeAt(index + 1) : 0;
            if (next >= 0xdc00 && next <= 0xdfff) {
                bytes += 4;
                index += 1;
            } else {
                // Unpaired surrogate encodes as U+FFFD (3 bytes), matching UTF-8 encoders.
                bytes += 3;
            }
        } else {
            bytes += 3;
        }
    }
    return bytes;
}

function readinessToErrorCode(state: NotebookTargetState): NotebookErrorCode {
    switch (state) {
        case 'needsInstall':
            return 'setupRequired';
        case 'unsupported':
            return 'unsupported';
        case 'unavailable':
        default:
            return 'unavailableTarget';
    }
}

function normalizeNotebookError(error: unknown): NotebookError {
    if (
        error &&
        typeof error === 'object' &&
        typeof (error as NotebookError).code === 'string' &&
        typeof (error as NotebookError).message === 'string'
    ) {
        const candidate = error as NotebookError;
        return {
            code: candidate.code,
            message: candidate.message,
            retryable: candidate.retryable ?? false,
            terminal: candidate.terminal ?? true
        };
    }
    return createNotebookError('transportLost', 'Unexpected notebook error.');
}
