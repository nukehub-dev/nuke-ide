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
 * Frontend JSON-RPC client for notebook sessions.
 *
 * The client object is exposed as the reverse-RPC target so the backend can
 * deliver {@link NotebookServerEvent}s through {@link onEvent}. Accepted
 * events are gated by schema version, generation and per-session monotonic
 * sequence before being emitted to subscribers. Backend requests are thin
 * delegations with run-id correlation tracking.
 *
 * @module nuke-notebook/browser
 */

import { injectable } from '@theia/core/shared/inversify';
import { Disposable, DisposableCollection, Emitter, Event } from '@theia/core/lib/common';
import { NUKE_NOTEBOOK_SCHEMA_VERSION } from '../common/nuke-notebook-protocol';
import type {
    ExecuteBatchRequest,
    ExecuteBatchResult,
    GetLiveWidgetsRequest,
    LiveWidgetIntentRequest,
    LiveWidgetIntentResult,
    LiveWidgetsSnapshotResult,
    NukeNotebookBackendServiceInterface,
    NukeNotebookClient,
    NotebookEventEnvelope,
    NotebookInputReplyRequest,
    NotebookServerEvent,
    RestartSessionResult,
    SessionActionRequest,
    SessionActionResult,
    SetLiveWidgetsEnabledRequest,
    StartSessionRequest,
    StartSessionResult
} from '../common/nuke-notebook-protocol';

export type NotebookEventRejectionReason = 'schema' | 'invalid' | 'staleGeneration' | 'outOfOrder';

export interface NotebookEventGateDecision {
    readonly accepted: boolean;
    readonly reason?: NotebookEventRejectionReason;
    readonly message?: string;
}

export interface NotebookEventRejection {
    readonly event: unknown;
    readonly reason: NotebookEventRejectionReason;
    readonly message: string;
}

interface SessionStreamState {
    generation: number;
    lastSequence: number;
}

/**
 * Pure event gate: validates schema version, envelope fields, generation and
 * monotonic sequence per session. A newer generation accepts a fresh sequence
 * baseline; older generations and non-increasing sequences are rejected.
 */
export class NotebookEventGate {
    protected readonly schemaVersion: number;
    protected readonly maxSessions: number;
    protected readonly streams = new Map<string, SessionStreamState>();

    constructor(options?: { schemaVersion?: number; maxSessions?: number }) {
        this.schemaVersion = options?.schemaVersion ?? NUKE_NOTEBOOK_SCHEMA_VERSION;
        this.maxSessions = options?.maxSessions && options.maxSessions > 0 ? options.maxSessions : 256;
    }

    /** Check an event without advancing gate state. */
    evaluate(event: unknown): NotebookEventGateDecision {
        if (!event || typeof event !== 'object' || Array.isArray(event)) {
            return { accepted: false, reason: 'invalid', message: 'event is not an object' };
        }
        const candidate = event as Partial<NotebookEventEnvelope> & { kind?: unknown };
        if (candidate.schema !== this.schemaVersion) {
            return {
                accepted: false,
                reason: 'schema',
                message: `unsupported schema ${String(candidate.schema)} (expected ${this.schemaVersion})`
            };
        }
        if (typeof candidate.sessionId !== 'string' || candidate.sessionId.length === 0 || candidate.sessionId.length > 512) {
            return { accepted: false, reason: 'invalid', message: 'event has no valid session id' };
        }
        if (typeof candidate.sequence !== 'number' || !Number.isSafeInteger(candidate.sequence) || candidate.sequence < 0) {
            return { accepted: false, reason: 'invalid', message: 'event has no valid sequence number' };
        }
        if (typeof candidate.generation !== 'number' || !Number.isSafeInteger(candidate.generation) || candidate.generation < 0) {
            return { accepted: false, reason: 'invalid', message: 'event has no valid generation' };
        }
        if (typeof candidate.kind !== 'string' || candidate.kind.length === 0) {
            return { accepted: false, reason: 'invalid', message: 'event has no kind' };
        }
        const existing = this.streams.get(candidate.sessionId);
        if (!existing) {
            return { accepted: true };
        }
        if (candidate.generation < existing.generation) {
            return {
                accepted: false,
                reason: 'staleGeneration',
                message: `stale generation ${candidate.generation} for session ${candidate.sessionId} (current ${existing.generation})`
            };
        }
        if (candidate.generation === existing.generation && candidate.sequence <= existing.lastSequence) {
            return {
                accepted: false,
                reason: 'outOfOrder',
                message: `out-of-order sequence ${candidate.sequence} for session ${candidate.sessionId} (last ${existing.lastSequence})`
            };
        }
        return { accepted: true };
    }

    /** Validate and, when accepted, advance the stream state. */
    accept(event: unknown): NotebookEventGateDecision {
        const decision = this.evaluate(event);
        if (!decision.accepted) {
            return decision;
        }
        const accepted = event as NotebookServerEvent;
        const existing = this.streams.get(accepted.sessionId);
        if (!existing) {
            if (this.streams.size >= this.maxSessions) {
                const oldest = this.streams.keys().next();
                if (!oldest.done) {
                    this.streams.delete(oldest.value);
                }
            }
            this.streams.set(accepted.sessionId, { generation: accepted.generation, lastSequence: accepted.sequence });
        } else if (accepted.generation > existing.generation) {
            existing.generation = accepted.generation;
            existing.lastSequence = accepted.sequence;
        } else {
            existing.lastSequence = accepted.sequence;
        }
        return decision;
    }

    /** Forget one session stream (for example after it is shut down). */
    forgetSession(sessionId: string): void {
        this.streams.delete(sessionId);
    }

    /** Forget all session streams (for example after the backend connection closes). */
    reset(): void {
        this.streams.clear();
    }
}

interface BackendConnectionEvents {
    readonly onDidCloseConnection?: Event<void>;
    readonly onDidOpenConnection?: Event<void>;
}

type ConnectedBackend = NukeNotebookBackendServiceInterface & BackendConnectionEvents;

/**
 * Browser-side notebook RPC facade and reverse-RPC client target.
 *
 * Bind this class as a singleton and pass it as the reverse target to
 * `WebSocketConnectionProvider.createProxy(NUKE_NOTEBOOK_BACKEND_PATH, rpcClient)`.
 * Call {@link setBackend} with the returned proxy. Backend calls to
 * {@link onEvent} are validated before reaching {@link onDidReceiveEvent}.
 */
@injectable()
export class NotebookRpcClient implements NukeNotebookClient, Disposable {
    protected readonly gate = new NotebookEventGate();
    protected readonly eventEmitter = new Emitter<NotebookServerEvent>();
    /** Event fired for every accepted server event. */
    readonly onDidReceiveEvent: Event<NotebookServerEvent> = this.eventEmitter.event;

    protected readonly rejectionEmitter = new Emitter<NotebookEventRejection>();
    /** Event fired when a server event is rejected by the gate. */
    readonly onDidRejectEvent: Event<NotebookEventRejection> = this.rejectionEmitter.event;

    protected readonly disconnectEmitter = new Emitter<void>();
    /** Event fired when the backend RPC connection closes or is lost. */
    readonly onDidLoseConnection: Event<void> = this.disconnectEmitter.event;

    protected backendService?: NukeNotebookBackendServiceInterface;
    protected readonly connectionDisposables = new DisposableCollection();
    protected readonly activeRuns = new Set<string>();
    protected runCounter = 0;
    protected disposed = false;

    /** Reverse-RPC entry point invoked by the backend; validates then emits. */
    onEvent(event: NotebookServerEvent): void {
        this.receiveEvent(event);
    }

    /** Validate a raw backend event and emit it when accepted. */
    receiveEvent(event: unknown): boolean {
        const decision = this.gate.accept(event);
        if (!decision.accepted) {
            const rejection: NotebookEventRejection = {
                event,
                reason: decision.reason ?? 'invalid',
                message: decision.message ?? 'event rejected'
            };
            console.warn(`[NukeNotebook] Dropped server event (${rejection.reason}): ${rejection.message}`);
            this.rejectionEmitter.fire(rejection);
            return false;
        }
        this.eventEmitter.fire(event as NotebookServerEvent);
        return true;
    }

    /**
     * Attach or replace the backend proxy. When the proxy exposes Theia RPC
     * connection events, a closed connection resets the event gate and fires
     * {@link onDidLoseConnection} so callers can fail pending executions.
     */
    setBackend(backend: NukeNotebookBackendServiceInterface | undefined): void {
        this.connectionDisposables.dispose();
        this.backendService = backend;
        if (!backend || this.disposed) {
            return;
        }
        const connected = backend as ConnectedBackend;
        if (typeof connected.onDidCloseConnection === 'function') {
            this.connectionDisposables.push(connected.onDidCloseConnection(() => this.handleConnectionLost()));
        }
        if (typeof connected.onDidOpenConnection === 'function') {
            this.connectionDisposables.push(connected.onDidOpenConnection(() => this.gate.reset()));
        }
    }

    /** The attached backend proxy, if any. */
    getBackend(): NukeNotebookBackendServiceInterface | undefined {
        return this.backendService;
    }

    protected requireBackend(): NukeNotebookBackendServiceInterface {
        if (this.disposed) {
            throw new Error('Notebook RPC client has been disposed');
        }
        if (!this.backendService) {
            throw new Error('Notebook backend connection is not available');
        }
        return this.backendService;
    }

    protected handleConnectionLost(): void {
        this.gate.reset();
        this.activeRuns.clear();
        this.disconnectEmitter.fire();
    }

    /** Forget gate state (optionally for one session) without firing disconnect. */
    reset(sessionId?: string): void {
        if (sessionId !== undefined) {
            this.gate.forgetSession(sessionId);
        } else {
            this.gate.reset();
        }
    }

    /** Create a unique run id for request/event correlation. */
    createRunId(prefix = 'run'): string {
        this.runCounter += 1;
        const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'run';
        return `nuke-notebook-${safePrefix}-${this.runCounter}`;
    }

    /** Remember an active run id until the returned disposable is disposed. */
    registerRun(runId: string): Disposable {
        if (!runId) {
            throw new Error('runId is required');
        }
        this.activeRuns.add(runId);
        return Disposable.create(() => this.activeRuns.delete(runId));
    }

    isRunActive(runId: string): boolean {
        return this.activeRuns.has(runId);
    }

    async getReadiness(): Promise<{ ready: boolean; message?: string }> {
        return this.requireBackend().getReadiness();
    }

    async startSession(request: StartSessionRequest): Promise<StartSessionResult> {
        return this.requireBackend().startSession(request);
    }

    async executeBatch(request: ExecuteBatchRequest): Promise<ExecuteBatchResult> {
        if (!request.runId) {
            throw new Error('executeBatch requires a runId');
        }
        const backend = this.requireBackend();
        const release = this.registerRun(request.runId);
        try {
            return await backend.executeBatch(request);
        } finally {
            release.dispose();
        }
    }

    async inputReply(request: NotebookInputReplyRequest): Promise<SessionActionResult> {
        return this.requireBackend().inputReply(request);
    }

    async getLiveWidgets(request: GetLiveWidgetsRequest): Promise<LiveWidgetsSnapshotResult> {
        return this.requireBackend().getLiveWidgets(request);
    }

    async setLiveWidgetsEnabled(request: SetLiveWidgetsEnabledRequest): Promise<LiveWidgetsSnapshotResult> {
        return this.requireBackend().setLiveWidgetsEnabled(request);
    }

    async updateLiveWidget(request: LiveWidgetIntentRequest): Promise<LiveWidgetIntentResult> {
        return this.requireBackend().updateLiveWidget(request);
    }

    async interrupt(request: SessionActionRequest): Promise<SessionActionResult> {
        return this.requireBackend().interrupt(request);
    }

    async restart(request: SessionActionRequest): Promise<RestartSessionResult> {
        return this.requireBackend().restart(request);
    }

    async shutdown(request: SessionActionRequest): Promise<SessionActionResult> {
        return this.requireBackend().shutdown(request);
    }

    async disposeOwner(): Promise<void> {
        return this.requireBackend().disposeOwner();
    }

    dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        this.connectionDisposables.dispose();
        this.eventEmitter.dispose();
        this.rejectionEmitter.dispose();
        this.disconnectEmitter.dispose();
        this.gate.reset();
        this.activeRuns.clear();
        this.backendService = undefined;
    }
}
