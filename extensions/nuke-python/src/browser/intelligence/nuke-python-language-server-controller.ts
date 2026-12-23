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
 * Frontend lifecycle and provider ownership for the experimental Python
 * language server.
 *
 * Nothing starts on workbench boot or folder open. An explicit command calls
 * {@link start}; only after backend initialization and initial document sync
 * succeed does the controller publish diagnostics under its own marker owner
 * and register LSP-backed hover, definition and reference providers. Jedi
 * remains the default path and continues to own completion. On stop, failure,
 * process death, trust loss, workspace change or target change all providers
 * and markers are withdrawn. Rename edits are never registered or applied.
 *
 * @module nuke-python/browser/intelligence
 */

import * as monaco from '@theia/monaco-editor-core';
import { inject, injectable } from '@theia/core/shared/inversify';
import { MessageService } from '@theia/core/lib/common/message-service';
import URI from '@theia/core/lib/common/uri';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { WorkspaceTrustService } from '@theia/workspace/lib/browser/workspace-trust-service';
import { ProblemManager } from '@theia/markers/lib/browser';
import { NukeCoreService } from 'nuke-core/lib/browser/services';
import {
    NUKE_PYTHON_LSP_MARKER_OWNER,
    PYTHON_LANGUAGE_SERVER_LIMITS,
    PythonLanguageServerDiagnostic,
    PythonLanguageServerDiagnosticsEvent,
    PythonLanguageServerEvent,
    PythonLanguageServerLocation,
    PythonLanguageServerSessionInfo,
    PythonLanguageServerStartResult,
    PythonLanguageServerStatusEvent,
    PythonLanguageServerStatusResult,
    PythonLanguageServerStopResult
} from '../../common/nuke-python-language-server';
import type { PythonToolError } from '../../common/nuke-python-protocol';
import { NukePythonFrontendService } from '../nuke-python-frontend-service';
import { NukePythonLanguageProvider } from './nuke-python-language-provider';
import { filePathFromUriString, isFilePathInsideWorkspaceRoot, NukePythonLanguageServerState } from './nuke-python-language-server-state';

const PYTHON_LANGUAGE_ID = 'python';
const DOCUMENT_SYNC_DEBOUNCE_MS = 200;

interface MonacoLocation {
    uri: monaco.Uri;
    range: monaco.Range;
}

export interface NukePythonLanguageServerStartOptions {
    targetId: string;
    targetRevision: string;
    workspaceRoot: string;
    activeUri?: string;
}

interface TrackedModel {
    model: monaco.editor.ITextModel;
    uri: string;
    lastSentVersion: number;
    openedOnSession: boolean;
    disposed: boolean;
    pendingSync: boolean;
    timer: ReturnType<typeof setTimeout> | undefined;
    syncPromise: Promise<boolean> | undefined;
    contentDisposable: { dispose(): void } | undefined;
}

interface PendingLanguageServerStart {
    readonly generation: number;
    readonly targetId: string;
    readonly targetRevision: string;
    readonly workspaceRoot: string;
    cancelled: boolean;
    cancelError?: PythonToolError;
}

function normalizePath(value: string): string {
    const normalized = value.replace(/\\/g, '/').replace(/\/+$/, '');
    if (normalized.length === 0) {
        return '/';
    }
    return /^[A-Za-z]:/.test(normalized) ? normalized.toLowerCase() : normalized;
}

function samePath(left: string | undefined, right: string | undefined): boolean {
    if (!left || !right) {
        return false;
    }
    return normalizePath(left) === normalizePath(right);
}

function workspaceErrorMessage(code: PythonToolError['code'], message: string): PythonToolError {
    return { code, message };
}

@injectable()
export class NukePythonLanguageServerController {
    @inject(NukePythonFrontendService)
    protected readonly frontend!: NukePythonFrontendService;

    @inject(NukeCoreService)
    protected readonly nukeCore!: NukeCoreService;

    @inject(WorkspaceService)
    protected readonly workspaceService!: WorkspaceService;

    @inject(WorkspaceTrustService)
    protected readonly workspaceTrustService!: WorkspaceTrustService;

    @inject(ProblemManager)
    protected readonly problemManager!: ProblemManager;

    @inject(MessageService)
    protected readonly messageService!: MessageService;

    @inject(NukePythonLanguageProvider)
    protected readonly languageProvider!: NukePythonLanguageProvider;

    @inject(NukePythonLanguageServerState)
    protected readonly languageServerState!: NukePythonLanguageServerState;

    private session: PythonLanguageServerSessionInfo | undefined;
    private readonly trackedModels = new Map<string, TrackedModel>();
    private readonly markerUris = new Set<string>();
    private providerDisposables: { dispose(): void }[] = [];
    private modelEventDisposables: { dispose(): void }[] = [];
    private readonly subscriptions: { dispose(): void }[] = [];
    private subscribed = false;
    private lastSyncError: PythonToolError | undefined;
    private lifecycleGeneration = 0;
    private pendingStart: PendingLanguageServerStart | undefined;

    /** Start a session for an explicit user action after backend initialization succeeds. */
    async start(options: NukePythonLanguageServerStartOptions): Promise<PythonLanguageServerStartResult> {
        this.ensureSubscriptions();
        if (
            !options ||
            typeof options.targetId !== 'string' ||
            typeof options.targetRevision !== 'string' ||
            typeof options.workspaceRoot !== 'string' ||
            options.targetId.length === 0 ||
            options.targetRevision.length === 0 ||
            options.workspaceRoot.length === 0
        ) {
            return { ok: false, error: workspaceErrorMessage('failed', 'Python language server start request is invalid.') };
        }
        const token = this.beginPendingStart(options);
        try {
            const existingSession = this.session;
            if (existingSession) {
                await this.stopOwnedSession(existingSession);
                if (!this.isPendingStartCurrent(token)) {
                    return { ok: false, error: this.pendingStartError(token) };
                }
            }
            let profile;
            try {
                profile = await this.frontend.getProfileInfo();
            } catch {
                return {
                    ok: false,
                    error: workspaceErrorMessage('failed', 'Could not read the Nuke Python plugin profile.')
                };
            }
            if (!this.isPendingStartCurrent(token)) {
                return { ok: false, error: this.pendingStartError(token) };
            }
            if (!profile?.nukeToolsActive) {
                return {
                    ok: false,
                    error: workspaceErrorMessage(
                        'denied',
                        'The Python language server requires the Nuke Python action-owner profile (bridge or native).'
                    )
                };
            }
            let result: PythonLanguageServerStartResult;
            try {
                result = await this.frontend.startLanguageServer({
                    targetId: options.targetId,
                    targetRevision: options.targetRevision,
                    workspaceRoot: options.workspaceRoot
                });
            } catch {
                return { ok: false, error: workspaceErrorMessage('failed', 'Python language server could not be started.') };
            }
            if (!this.isPendingStartCurrent(token)) {
                if (result?.ok && result.session) {
                    await this.safeStopBackend(result.session.sessionId);
                }
                return { ok: false, error: this.pendingStartError(token) };
            }
            if (!result?.ok || !result.session) {
                return result && !result.ok
                    ? result
                    : { ok: false, error: workspaceErrorMessage('failed', 'Python language server could not be started.') };
            }
            const contextError = await this.validateStartContext(token);
            if (contextError) {
                await this.safeStopBackend(result.session.sessionId);
                return { ok: false, error: contextError };
            }
            if (!this.isPendingStartCurrent(token)) {
                await this.safeStopBackend(result.session.sessionId);
                return { ok: false, error: this.pendingStartError(token) };
            }
            const session: PythonLanguageServerSessionInfo = {
                ...result.session,
                // Keep the editor-facing root spelling for model matching; the
                // backend independently resolves and enforces the real root.
                workspaceRoot: options.workspaceRoot
            };
            this.session = session;
            this.pendingStart = undefined;
            this.lastSyncError = undefined;
            try {
                await this.attachCurrentModels(options.activeUri);
            } catch {
                this.lastSyncError = workspaceErrorMessage('failed', 'Python language server documents could not be synchronized.');
            }
            if (!this.session || this.session.sessionId !== session.sessionId) {
                await this.deactivateLocal(session.sessionId, true);
                return {
                    ok: false,
                    error: workspaceErrorMessage('staleSession', 'Python language server session was interrupted.')
                };
            }
            if (this.lastSyncError) {
                const error = this.lastSyncError;
                await this.deactivateLocal(session.sessionId, true);
                return { ok: false, error };
            }
            try {
                this.languageServerState.setActive(session.sessionId, session.workspaceRoot);
                this.registerProviders(session.sessionId);
            } catch {
                await this.deactivateLocal(session.sessionId, true);
                return {
                    ok: false,
                    error: workspaceErrorMessage('failed', 'Python language server providers could not be registered.')
                };
            }
            return result;
        } finally {
            if (this.pendingStart === token) {
                this.pendingStart = undefined;
            }
        }
    }

    /** Stop the active session and withdraw all providers/markers. Idempotent. */
    async stop(): Promise<PythonLanguageServerStopResult> {
        const cancelledPending = this.cancelPendingStart(
            workspaceErrorMessage('staleSession', 'Python language server session was stopped before it finished starting.')
        );
        const session = this.session;
        if (!session) {
            if (!cancelledPending) {
                return { ok: true, stopped: false };
            }
            // Notify the backend immediately so a start still resolving its
            // target cannot spawn a process before the late start response.
            try {
                const result = await this.frontend.stopLanguageServer({});
                if (result && typeof result === 'object') {
                    if (result.ok === false) {
                        return result;
                    }
                    return { ...result, ok: true, stopped: true };
                }
                return { ok: true, stopped: true };
            } catch {
                return {
                    ok: false,
                    stopped: false,
                    error: workspaceErrorMessage('failed', 'Python language server could not be stopped.')
                };
            }
        }
        this.lifecycleGeneration += 1;
        return this.stopOwnedSession(session);
    }

    private async stopOwnedSession(session: PythonLanguageServerSessionInfo): Promise<PythonLanguageServerStopResult> {
        if (this.session?.sessionId === session.sessionId) {
            this.session = undefined;
        }
        this.detachModelTracking(false);
        this.clearProviders();
        this.clearMarkers();
        this.languageServerState.clear(session.sessionId);
        try {
            const result = await this.frontend.stopLanguageServer({ sessionId: session.sessionId });
            if (result && typeof result === 'object') {
                return result;
            }
            return { ok: true, stopped: true, sessionId: session.sessionId };
        } catch {
            return {
                ok: false,
                stopped: false,
                sessionId: session.sessionId,
                error: workspaceErrorMessage('failed', 'Python language server could not be stopped.')
            };
        }
    }

    private beginPendingStart(options: NukePythonLanguageServerStartOptions): PendingLanguageServerStart {
        if (this.pendingStart) {
            this.pendingStart.cancelled = true;
            this.pendingStart.cancelError =
                this.pendingStart.cancelError ??
                workspaceErrorMessage('staleSession', 'Python language server session was replaced before it finished starting.');
        }
        const token: PendingLanguageServerStart = {
            generation: this.lifecycleGeneration + 1,
            targetId: options.targetId,
            targetRevision: options.targetRevision,
            workspaceRoot: options.workspaceRoot,
            cancelled: false
        };
        this.lifecycleGeneration = token.generation;
        this.pendingStart = token;
        return token;
    }

    private cancelPendingStart(error: PythonToolError): boolean {
        const token = this.pendingStart;
        if (!token) {
            return false;
        }
        token.cancelled = true;
        token.cancelError = token.cancelError ?? error;
        this.pendingStart = undefined;
        this.lifecycleGeneration += 1;
        return true;
    }

    private isPendingStartCurrent(token: PendingLanguageServerStart): boolean {
        return this.pendingStart === token && token.generation === this.lifecycleGeneration && !token.cancelled;
    }

    private pendingStartError(token: PendingLanguageServerStart): PythonToolError {
        return (
            token.cancelError ??
            workspaceErrorMessage('staleSession', 'Python language server session was interrupted before it finished starting.')
        );
    }

    protected async validateStartContext(token: PendingLanguageServerStart): Promise<PythonToolError | undefined> {
        try {
            if (!this.workspaceTrustService || typeof this.workspaceTrustService.getWorkspaceTrust !== 'function') {
                return workspaceErrorMessage('denied', 'Python language server requires a trusted workspace.');
            }
            const trusted = await this.workspaceTrustService.getWorkspaceTrust();
            if (trusted !== true) {
                return workspaceErrorMessage('denied', 'Workspace is no longer trusted; Python language server stopped.');
            }
        } catch {
            return workspaceErrorMessage('denied', 'Python language server requires a trusted workspace.');
        }
        const roots = await this.getWorkspaceRoots();
        if (!roots.some((root) => samePath(root, token.workspaceRoot))) {
            return workspaceErrorMessage('staleSession', 'Workspace folder changed; Python language server stopped.');
        }
        try {
            const listed = await this.nukeCore.listPythonTargets({ searchWorkspace: true });
            const selectedId = listed?.selectedTargetId;
            const selected = Array.isArray(listed?.targets) ? listed.targets.find((target) => target.id === selectedId) : undefined;
            if (!selected || selected.id !== token.targetId || selected.revision !== token.targetRevision) {
                return workspaceErrorMessage('staleTarget', 'Selected Python environment changed; Python language server stopped.');
            }
        } catch {
            return workspaceErrorMessage(
                'staleSession',
                'Could not verify the selected Python environment; Python language server stopped.'
            );
        }
        return undefined;
    }

    /** Query backend status and reconcile local ownership if the session is gone. */
    async getStatus(): Promise<PythonLanguageServerStatusResult> {
        this.ensureSubscriptions();
        let result: PythonLanguageServerStatusResult;
        try {
            result = await this.frontend.getLanguageServerStatus();
        } catch {
            return {
                ok: false,
                status: { state: 'failed', lastError: 'Python language server status is unavailable.' },
                error: workspaceErrorMessage('failed', 'Python language server status is unavailable.')
            };
        }
        if (result?.ok && result.status && result.status.state !== 'running' && this.session) {
            const active = this.session;
            if (!result.status.sessionId || result.status.sessionId === active.sessionId) {
                await this.deactivateLocal(active.sessionId, false);
            }
        }
        return result;
    }

    handleLanguageServerEvent(event: PythonLanguageServerEvent): void {
        if (!event || typeof event !== 'object') {
            return;
        }
        if (event.kind === 'diagnostics') {
            this.handleDiagnosticsEvent(event);
            return;
        }
        if (event.kind === 'status') {
            this.handleStatusEvent(event);
        }
    }

    protected handleDiagnosticsEvent(event: PythonLanguageServerDiagnosticsEvent): void {
        if (!this.session || event.sessionId !== this.session.sessionId) {
            return;
        }
        this.applyDiagnostics(event.uri, event.diagnostics);
    }

    protected handleStatusEvent(event: PythonLanguageServerStatusEvent): void {
        if (!this.session) {
            return;
        }
        if (event.sessionId && event.sessionId !== this.session.sessionId) {
            return;
        }
        if (event.status.state !== 'running') {
            const sessionId = this.session.sessionId;
            const reason = event.status.lastError;
            void this.handleSessionInvalidated(sessionId, reason);
        }
    }

    protected async handleSessionInvalidated(sessionId: string, reason?: string): Promise<void> {
        const session = this.session;
        if (!session || session.sessionId !== sessionId) {
            return;
        }
        await this.deactivateLocal(sessionId, false);
        if (reason) {
            await this.warn(`Python language server stopped: ${reason}`);
        } else {
            await this.warn('Python language server stopped.');
        }
    }

    protected async deactivateLocal(sessionId: string, stopBackend: boolean): Promise<void> {
        const session = this.session;
        if (!session || session.sessionId !== sessionId) {
            if (stopBackend) {
                await this.safeStopBackend(sessionId);
            }
            return;
        }
        this.session = undefined;
        this.detachModelTracking(false);
        this.clearProviders();
        this.clearMarkers();
        this.languageServerState.clear(sessionId);
        if (stopBackend) {
            await this.safeStopBackend(sessionId);
        }
    }

    protected async safeStopBackend(sessionId: string): Promise<void> {
        try {
            await this.frontend.stopLanguageServer({ sessionId });
        } catch {
            // Local ownership is already withdrawn.
        }
    }

    protected async warn(message: string): Promise<void> {
        try {
            await this.messageService?.warn(message);
        } catch {
            // Message UI failures must not affect provider ownership.
        }
    }

    protected ensureSubscriptions(): void {
        if (this.subscribed) {
            return;
        }
        this.subscribed = true;
        const frontend = this.frontend as unknown as {
            onLanguageServerEvent?: (listener: (event: PythonLanguageServerEvent) => void) => { dispose(): void };
        };
        if (frontend && typeof frontend.onLanguageServerEvent === 'function') {
            try {
                const disposable = frontend.onLanguageServerEvent((event) => this.handleLanguageServerEvent(event));
                if (disposable && typeof disposable.dispose === 'function') {
                    this.subscriptions.push(disposable);
                }
            } catch {
                // Subscription is best effort.
            }
        }
        const trustService = this.workspaceTrustService as unknown as {
            onDidChangeWorkspaceTrust?: (listener: (trusted: boolean) => void) => { dispose(): void };
        };
        if (trustService && typeof trustService.onDidChangeWorkspaceTrust === 'function') {
            try {
                const disposable = trustService.onDidChangeWorkspaceTrust((trusted) => {
                    if (trusted !== true && (this.session || this.pendingStart)) {
                        void this.stopForEnvironmentChange('Workspace is no longer trusted; Python language server stopped.', 'denied');
                    }
                });
                if (disposable && typeof disposable.dispose === 'function') {
                    this.subscriptions.push(disposable);
                }
            } catch {
                // Subscription is best effort.
            }
        }
        const workspace = this.workspaceService as unknown as {
            onWorkspaceChanged?: (listener: () => void) => { dispose(): void };
        };
        if (workspace && typeof workspace.onWorkspaceChanged === 'function') {
            try {
                const disposable = workspace.onWorkspaceChanged(() => {
                    void this.verifyWorkspaceRoot();
                });
                if (disposable && typeof disposable.dispose === 'function') {
                    this.subscriptions.push(disposable);
                }
            } catch {
                // Subscription is best effort.
            }
        }
        const core = this.nukeCore as unknown as {
            onEnvironmentChanged?: (listener: () => void) => { dispose(): void };
        };
        if (core && typeof core.onEnvironmentChanged === 'function') {
            try {
                const disposable = core.onEnvironmentChanged(() => {
                    void this.verifySelectedTarget();
                });
                if (disposable && typeof disposable.dispose === 'function') {
                    this.subscriptions.push(disposable);
                }
            } catch {
                // Subscription is best effort.
            }
        }
    }

    protected async stopForEnvironmentChange(message: string, code: PythonToolError['code'] = 'staleSession'): Promise<void> {
        const cancelledPending = this.cancelPendingStart(workspaceErrorMessage(code, message));
        const session = this.session;
        if (session) {
            await this.stop();
        } else if (cancelledPending) {
            await this.safeStopPendingBackend();
        }
        if (session || cancelledPending) {
            await this.warn(message);
        }
    }

    protected async safeStopPendingBackend(): Promise<void> {
        try {
            await this.frontend.stopLanguageServer({});
        } catch {
            // Local ownership is already withdrawn.
        }
    }

    protected async verifyWorkspaceRoot(): Promise<void> {
        if (!this.session && !this.pendingStart) {
            return;
        }
        const roots = await this.getWorkspaceRoots();
        const pending = this.pendingStart;
        if (pending && !roots.some((root) => samePath(root, pending.workspaceRoot))) {
            const message = 'Workspace folder changed; Python language server stopped.';
            if (this.cancelPendingStart(workspaceErrorMessage('staleSession', message))) {
                await this.safeStopPendingBackend();
                await this.warn(message);
            }
        }
        const session = this.session;
        if (session && !roots.some((root) => samePath(root, session.workspaceRoot))) {
            await this.stopForEnvironmentChange('Workspace folder changed; Python language server stopped.');
        }
    }

    protected async verifySelectedTarget(): Promise<void> {
        if (!this.session && !this.pendingStart) {
            return;
        }
        let selected: { id: string; revision: string } | undefined;
        let verificationFailed = false;
        try {
            const listed = await this.nukeCore.listPythonTargets({ searchWorkspace: true });
            const selectedId = listed?.selectedTargetId;
            const match = Array.isArray(listed?.targets) ? listed.targets.find((target) => target.id === selectedId) : undefined;
            if (match) {
                selected = { id: match.id, revision: match.revision };
            }
        } catch {
            verificationFailed = true;
        }
        const pending = this.pendingStart;
        if (
            pending &&
            (verificationFailed || !selected || selected.id !== pending.targetId || selected.revision !== pending.targetRevision)
        ) {
            const message = verificationFailed
                ? 'Could not verify the selected Python environment; Python language server stopped.'
                : 'Selected Python environment changed; Python language server stopped.';
            if (this.cancelPendingStart(workspaceErrorMessage(verificationFailed ? 'staleSession' : 'staleTarget', message))) {
                await this.safeStopPendingBackend();
                await this.warn(message);
            }
        }
        const session = this.session;
        if (
            session &&
            (verificationFailed || !selected || selected.id !== session.targetId || selected.revision !== session.targetRevision)
        ) {
            const message = verificationFailed
                ? 'Could not verify the selected Python environment; Python language server stopped.'
                : 'Selected Python environment changed; Python language server stopped.';
            await this.stopForEnvironmentChange(message, verificationFailed ? 'staleSession' : 'staleTarget');
        }
    }

    protected async getWorkspaceRoots(): Promise<string[]> {
        const roots: string[] = [];
        try {
            const candidate = this.workspaceService?.roots;
            const resolved = candidate && typeof (candidate as PromiseLike<unknown>).then === 'function' ? await candidate : candidate;
            if (Array.isArray(resolved)) {
                for (const entry of resolved) {
                    try {
                        const resource = (entry as { resource?: { path?: { fsPath?: () => string } } }).resource;
                        const fsPath = resource?.path?.fsPath?.();
                        if (fsPath) {
                            roots.push(fsPath);
                        }
                    } catch {
                        // Skip malformed root entries.
                    }
                }
            }
        } catch {
            // Missing workspace roots are handled by the caller.
        }
        if (roots.length === 0) {
            try {
                const syncRoots = this.workspaceService?.tryGetRoots?.();
                if (Array.isArray(syncRoots)) {
                    for (const entry of syncRoots) {
                        const resource = (entry as { resource?: { path?: { fsPath?: () => string } } }).resource;
                        const fsPath = resource?.path?.fsPath?.();
                        if (fsPath) {
                            roots.push(fsPath);
                        }
                    }
                }
            } catch {
                // Ignore unavailable synchronous roots.
            }
        }
        return roots;
    }

    protected async attachCurrentModels(activeUri?: string): Promise<void> {
        this.attachMonacoModelEvents();
        const editor = (monaco as unknown as { editor?: { getModels?: () => monaco.editor.ITextModel[] } }).editor;
        let models: monaco.editor.ITextModel[] = [];
        try {
            if (editor && typeof editor.getModels === 'function') {
                models = editor.getModels();
            }
        } catch {
            models = [];
        }
        if (activeUri) {
            models = [...models].sort((left, right) => {
                const leftMatch = left.uri.toString() === activeUri ? 0 : 1;
                const rightMatch = right.uri.toString() === activeUri ? 0 : 1;
                return leftMatch - rightMatch;
            });
        }
        const tracked: TrackedModel[] = [];
        for (const model of models) {
            if (!model || !this.modelEligible(model)) {
                continue;
            }
            const entry = this.attachModel(model);
            if (entry) {
                tracked.push(entry);
            }
            if (tracked.length >= PYTHON_LANGUAGE_SERVER_LIMITS.maxOpenDocuments) {
                break;
            }
        }
        let activeFailure: PythonToolError | undefined;
        for (const entry of tracked) {
            this.lastSyncError = undefined;
            const ok = await this.syncModelNow(entry);
            if (!ok && activeUri && entry.uri === activeUri) {
                activeFailure = this.lastSyncError;
            }
        }
        this.lastSyncError = activeFailure;
    }

    protected attachMonacoModelEvents(): void {
        const editor = (
            monaco as unknown as {
                editor?: {
                    onDidCreateModel?: (listener: (model: monaco.editor.ITextModel) => void) => { dispose(): void };
                    onWillDisposeModel?: (listener: (model: monaco.editor.ITextModel) => void) => { dispose(): void };
                    onDidChangeModelLanguage?: (listener: (event: { model: monaco.editor.ITextModel }) => void) => {
                        dispose(): void;
                    };
                };
            }
        ).editor;
        if (!editor) {
            return;
        }
        const add = (disposable: { dispose(): void } | undefined): void => {
            if (disposable && typeof disposable.dispose === 'function') {
                this.modelEventDisposables.push(disposable);
            }
        };
        try {
            if (typeof editor.onDidCreateModel === 'function') {
                add(
                    editor.onDidCreateModel((model) => {
                        if (this.session && this.modelEligible(model)) {
                            const entry = this.attachModel(model);
                            if (entry) {
                                void this.syncModelNow(entry);
                            }
                        }
                    })
                );
            }
            if (typeof editor.onWillDisposeModel === 'function') {
                add(
                    editor.onWillDisposeModel((model) => {
                        this.detachModelByUri(model.uri.toString(), true);
                    })
                );
            }
            if (typeof editor.onDidChangeModelLanguage === 'function') {
                add(
                    editor.onDidChangeModelLanguage((event) => {
                        const uri = event.model.uri.toString();
                        if (this.session && event.model.getLanguageId() === PYTHON_LANGUAGE_ID && this.modelEligible(event.model)) {
                            const entry = this.attachModel(event.model);
                            if (entry) {
                                void this.syncModelNow(entry);
                            }
                        } else {
                            this.detachModelByUri(uri, true);
                        }
                    })
                );
            }
        } catch {
            // Global model hooks are best effort; current models are still tracked.
        }
    }

    protected modelEligible(model: monaco.editor.ITextModel): boolean {
        if (!this.session || !model) {
            return false;
        }
        try {
            if (model.getLanguageId() !== PYTHON_LANGUAGE_ID) {
                return false;
            }
            const uri = model.uri.toString();
            if (!uri.toLowerCase().startsWith('file:')) {
                return false;
            }
            const filePath = filePathFromUriString(uri);
            if (!filePath) {
                return false;
            }
            return isFilePathInsideWorkspaceRoot(filePath, this.session.workspaceRoot);
        } catch {
            return false;
        }
    }

    protected attachModel(model: monaco.editor.ITextModel): TrackedModel | undefined {
        if (!this.session || !this.modelEligible(model)) {
            return undefined;
        }
        const uri = model.uri.toString();
        const existing = this.trackedModels.get(uri);
        if (existing) {
            return existing;
        }
        const tracked: TrackedModel = {
            model,
            uri,
            lastSentVersion: 0,
            openedOnSession: false,
            disposed: false,
            pendingSync: false,
            timer: undefined,
            syncPromise: undefined,
            contentDisposable: undefined
        };
        try {
            if (typeof model.onDidChangeContent === 'function') {
                tracked.contentDisposable = model.onDidChangeContent(() => {
                    this.scheduleModelSync(tracked);
                });
            }
        } catch {
            tracked.contentDisposable = undefined;
        }
        this.trackedModels.set(uri, tracked);
        return tracked;
    }

    protected scheduleModelSync(tracked: TrackedModel): void {
        if (!this.session || tracked.disposed) {
            return;
        }
        tracked.pendingSync = true;
        if (tracked.timer) {
            clearTimeout(tracked.timer);
        }
        tracked.timer = setTimeout(() => {
            tracked.timer = undefined;
            void this.syncModelNow(tracked);
        }, DOCUMENT_SYNC_DEBOUNCE_MS);
    }

    protected async syncModelNow(tracked: TrackedModel): Promise<boolean> {
        if (!this.session || tracked.disposed) {
            return false;
        }
        if (tracked.timer) {
            clearTimeout(tracked.timer);
            tracked.timer = undefined;
        }
        if (tracked.syncPromise) {
            tracked.pendingSync = true;
            return tracked.syncPromise;
        }
        const sessionId = this.session.sessionId;
        const run = async (): Promise<boolean> => {
            while (this.session?.sessionId === sessionId && !tracked.disposed && !tracked.model.isDisposed()) {
                let version: number;
                let source: string;
                try {
                    version = tracked.model.getVersionId();
                    source = tracked.model.getValue();
                } catch {
                    return false;
                }
                if (tracked.openedOnSession && version === tracked.lastSentVersion) {
                    tracked.pendingSync = false;
                    return true;
                }
                let result;
                try {
                    result = await this.frontend.updateLanguageServerDocument({
                        sessionId,
                        uri: tracked.uri,
                        version,
                        source
                    });
                } catch {
                    result = undefined;
                }
                if (this.session?.sessionId !== sessionId || tracked.disposed) {
                    return false;
                }
                try {
                    if (tracked.model.isDisposed()) {
                        return false;
                    }
                } catch {
                    return false;
                }
                if (!result?.ok) {
                    this.lastSyncError = result?.error ?? workspaceErrorMessage('failed', 'Python language server document sync failed.');
                    const code = result?.error?.code;
                    if (code === 'staleSession' || code === 'transportLost') {
                        void this.handleSessionInvalidated(sessionId, result?.error?.message);
                    }
                    return false;
                }
                tracked.lastSentVersion = version;
                tracked.openedOnSession = true;
                let currentVersion: number;
                try {
                    currentVersion = tracked.model.getVersionId();
                } catch {
                    return false;
                }
                if (currentVersion === version) {
                    tracked.pendingSync = false;
                    return true;
                }
                tracked.pendingSync = false;
                if (tracked.timer) {
                    clearTimeout(tracked.timer);
                    tracked.timer = undefined;
                }
            }
            return false;
        };
        const promise = run();
        tracked.syncPromise = promise;
        const clear = (): void => {
            if (tracked.syncPromise === promise) {
                tracked.syncPromise = undefined;
            }
        };
        void promise.then(clear, clear);
        return promise;
    }

    protected async syncModelForRequest(model: monaco.editor.ITextModel): Promise<boolean> {
        if (!this.session || !this.modelEligible(model)) {
            return false;
        }
        const uri = model.uri.toString();
        let tracked = this.trackedModels.get(uri);
        if (!tracked) {
            tracked = this.attachModel(model);
        }
        if (!tracked) {
            return false;
        }
        this.lastSyncError = undefined;
        return this.syncModelNow(tracked);
    }

    protected detachModelByUri(uri: string, closeRemote: boolean): void {
        const tracked = this.trackedModels.get(uri);
        const sessionId = this.session?.sessionId;
        if (tracked) {
            tracked.disposed = true;
            if (tracked.timer) {
                clearTimeout(tracked.timer);
                tracked.timer = undefined;
            }
            try {
                tracked.contentDisposable?.dispose();
            } catch {
                // Ignore model listener disposal failures.
            }
            tracked.contentDisposable = undefined;
            this.trackedModels.delete(uri);
        }
        if (closeRemote && sessionId) {
            try {
                void this.frontend.closeLanguageServerDocument({ sessionId, uri }).catch(() => undefined);
            } catch {
                // Closing a disposed model is best effort.
            }
        }
        this.clearMarkerUri(uri);
    }

    protected detachModelTracking(closeRemote: boolean): void {
        for (const [uri, tracked] of [...this.trackedModels.entries()]) {
            this.detachModelByUri(uri, closeRemote);
            tracked.disposed = true;
        }
        this.trackedModels.clear();
        for (const disposable of this.modelEventDisposables.splice(0)) {
            try {
                disposable.dispose();
            } catch {
                // Ignore model listener disposal failures.
            }
        }
    }

    protected registerProviders(sessionId: string): void {
        this.clearProviders();
        const disposables: { dispose(): void }[] = [];
        const hover = monaco.languages.registerHoverProvider(PYTHON_LANGUAGE_ID, {
            provideHover: async (model, position, token) => {
                if (!this.isSessionCurrent(sessionId) || token.isCancellationRequested || !this.modelEligible(model)) {
                    return null;
                }
                if (!(await this.syncModelForRequest(model)) || token.isCancellationRequested) {
                    return null;
                }
                const version = model.getVersionId();
                let result;
                try {
                    result = await this.frontend.languageServerHover({
                        sessionId,
                        uri: model.uri.toString(),
                        line: position.lineNumber,
                        column: position.column,
                        documentVersion: version
                    });
                } catch {
                    result = undefined;
                }
                if (token.isCancellationRequested || !this.isSessionCurrent(sessionId)) {
                    return null;
                }
                if (result?.ok && result.contents.length > 0) {
                    return { contents: result.contents.map((value) => ({ value })) };
                }
                if (!result?.ok) {
                    await this.handleRequestFailure(sessionId, result?.error);
                    return this.languageProvider?.provideJediHover?.(model, position, token) ?? null;
                }
                return null;
            }
        });
        if (hover && typeof hover.dispose === 'function') {
            disposables.push(hover);
        }
        const definition = monaco.languages.registerDefinitionProvider(PYTHON_LANGUAGE_ID, {
            provideDefinition: async (model, position, token) => {
                if (!this.isSessionCurrent(sessionId) || token.isCancellationRequested || !this.modelEligible(model)) {
                    return null;
                }
                if (!(await this.syncModelForRequest(model)) || token.isCancellationRequested) {
                    return null;
                }
                const version = model.getVersionId();
                let result;
                try {
                    result = await this.frontend.languageServerDefinition({
                        sessionId,
                        uri: model.uri.toString(),
                        line: position.lineNumber,
                        column: position.column,
                        documentVersion: version
                    });
                } catch {
                    result = undefined;
                }
                if (token.isCancellationRequested || !this.isSessionCurrent(sessionId)) {
                    return null;
                }
                if (result?.ok) {
                    if (result.locations.length === 0) {
                        return null;
                    }
                    const locations = result.locations
                        .map((location) => this.toMonacoLocation(location))
                        .filter((location): location is MonacoLocation => Boolean(location));
                    return locations.length > 0 ? locations : null;
                }
                await this.handleRequestFailure(sessionId, result?.error);
                return this.languageProvider?.provideJediDefinition?.(model, position, token) ?? null;
            }
        });
        if (definition && typeof definition.dispose === 'function') {
            disposables.push(definition);
        }
        const references = monaco.languages.registerReferenceProvider(PYTHON_LANGUAGE_ID, {
            provideReferences: async (model, position, _context, token) => {
                if (!this.isSessionCurrent(sessionId) || token.isCancellationRequested || !this.modelEligible(model)) {
                    return [];
                }
                if (!(await this.syncModelForRequest(model)) || token.isCancellationRequested) {
                    return [];
                }
                const version = model.getVersionId();
                let result;
                try {
                    result = await this.frontend.languageServerReferences({
                        sessionId,
                        uri: model.uri.toString(),
                        line: position.lineNumber,
                        column: position.column,
                        documentVersion: version
                    });
                } catch {
                    result = undefined;
                }
                if (token.isCancellationRequested || !this.isSessionCurrent(sessionId) || !result?.ok) {
                    if (result && !result.ok) {
                        await this.handleRequestFailure(sessionId, result.error);
                    }
                    return [];
                }
                return result.locations
                    .map((location) => this.toMonacoLocation(location))
                    .filter((location): location is MonacoLocation => Boolean(location));
            }
        });
        if (references && typeof references.dispose === 'function') {
            disposables.push(references);
        }
        this.providerDisposables.push(...disposables);
    }

    protected async handleRequestFailure(sessionId: string, error: PythonToolError | undefined): Promise<void> {
        if (!error) {
            return;
        }
        if (error.code === 'staleSession' || error.code === 'transportLost') {
            await this.handleSessionInvalidated(sessionId, error.message);
        }
    }

    protected toMonacoLocation(location: PythonLanguageServerLocation): MonacoLocation | undefined {
        try {
            const uri = monaco.Uri.parse(location.uri);
            const range = new monaco.Range(
                location.range.start.line,
                location.range.start.column,
                location.range.end.line,
                location.range.end.column
            );
            return { uri, range };
        } catch {
            return undefined;
        }
    }

    protected isSessionCurrent(sessionId: string): boolean {
        return this.session?.sessionId === sessionId && this.languageServerState?.sessionId === sessionId;
    }

    protected clearProviders(): void {
        for (const disposable of this.providerDisposables.splice(0)) {
            try {
                disposable.dispose();
            } catch {
                // Ignore provider disposal failures.
            }
        }
    }

    protected applyDiagnostics(uri: string, diagnostics: PythonLanguageServerDiagnostic[]): void {
        try {
            const markers = (Array.isArray(diagnostics) ? diagnostics : [])
                .slice(0, PYTHON_LANGUAGE_SERVER_LIMITS.maxDiagnosticsPerDocument)
                .map((diagnostic) => {
                    const severity =
                        diagnostic.severity === 'warning' ? 2 : diagnostic.severity === 'info' ? 3 : diagnostic.severity === 'hint' ? 4 : 1;
                    const marker: {
                        range: {
                            start: { line: number; character: number };
                            end: { line: number; character: number };
                        };
                        severity: 1 | 2 | 3 | 4;
                        source: string;
                        message: string;
                        code?: string;
                    } = {
                        range: {
                            start: {
                                line: Math.max(0, Math.floor(diagnostic.range.start.line) - 1),
                                character: Math.max(0, Math.floor(diagnostic.range.start.column) - 1)
                            },
                            end: {
                                line: Math.max(0, Math.floor(diagnostic.range.end.line) - 1),
                                character: Math.max(0, Math.floor(diagnostic.range.end.column) - 1)
                            }
                        },
                        severity,
                        source: diagnostic.source ?? 'basedpyright',
                        message: diagnostic.message
                    };
                    if (typeof diagnostic.code === 'string' && diagnostic.code.length > 0) {
                        marker.code = diagnostic.code;
                    }
                    return marker;
                });
            this.problemManager.setMarkers(new URI(uri), NUKE_PYTHON_LSP_MARKER_OWNER, markers as never);
            if (markers.length > 0) {
                this.markerUris.add(uri);
            } else {
                this.markerUris.delete(uri);
            }
        } catch {
            // Marker publication failures must not break language server handling.
        }
    }

    protected clearMarkerUri(uri: string): void {
        try {
            this.problemManager.setMarkers(new URI(uri), NUKE_PYTHON_LSP_MARKER_OWNER, [] as never);
        } catch {
            // Ignore marker cleanup failures.
        }
        this.markerUris.delete(uri);
    }

    protected clearMarkers(): void {
        for (const uri of [...this.markerUris]) {
            this.clearMarkerUri(uri);
        }
        this.markerUris.clear();
    }
}
