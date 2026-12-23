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
 * Frontend wrapper around the Nuke Python backend RPC proxy.
 *
 * The Theia connection client forwards output/exit events into
 * {@link handleOutput}/{@link handleExit}; commands and the output controller
 * subscribe to the exposed events. Profile info also drives the
 * `nukePython.toolsActive` context key used to gate visible editor actions.
 *
 * @module nuke-python/browser
 */

import { inject, injectable } from '@theia/core/shared/inversify';
import { ContextKeyService } from '@theia/core/lib/browser/context-key-service';
import { Emitter, Event } from '@theia/core/lib/common';
import {
    NukePythonBackendServiceInterface,
    PythonCompletionResult,
    PythonDefinitionResult,
    PythonExitEvent,
    PythonFormatRequest,
    PythonFormatResult,
    PythonHoverResult,
    PythonIntelligenceRequest,
    PythonLanguageServerCloseDocumentRequest,
    PythonLanguageServerCloseDocumentResult,
    PythonLanguageServerDefinitionResult,
    PythonLanguageServerDiagnosticsRequest,
    PythonLanguageServerDiagnosticsResult,
    PythonLanguageServerDocumentResult,
    PythonLanguageServerDocumentUpdateRequest,
    PythonLanguageServerEvent,
    PythonLanguageServerHoverResult,
    PythonLanguageServerPositionRequest,
    PythonLanguageServerReferencesResult,
    PythonLanguageServerRenameRequest,
    PythonLanguageServerRenameResult,
    PythonLanguageServerStartRequest,
    PythonLanguageServerStartResult,
    PythonLanguageServerStatusRequest,
    PythonLanguageServerStatusResult,
    PythonLanguageServerStopRequest,
    PythonLanguageServerStopResult,
    PythonLintRequest,
    PythonLintResult,
    PythonOutputEvent,
    PythonProfileInfo,
    PythonReplExecuteRequest,
    PythonReplExecuteResult,
    PythonReplStartRequest,
    PythonReplStartResult,
    PythonRunRequest,
    PythonRunStart,
    PythonStopRequest,
    PythonStopResult,
    PytestDiscoveryResult,
    PytestRequest,
    PytestRunResult
} from '../common/nuke-python-protocol';

/** Context key consumers use to gate visible Nuke Python editor actions. */
export const NUKE_PYTHON_TOOLS_ACTIVE_KEY = 'nukePython.toolsActive';

@injectable()
export class NukePythonFrontendService {
    @inject(ContextKeyService)
    protected readonly contextKeyService!: ContextKeyService;

    protected backend: NukePythonBackendServiceInterface | undefined;
    protected toolsActiveKey: ReturnType<ContextKeyService['createKey']> | undefined;

    private readonly outputEmitter = new Emitter<PythonOutputEvent>();
    /** Streamed output/exit events from the backend connection. */
    readonly onOutput: Event<PythonOutputEvent> = this.outputEmitter.event;

    private readonly exitEmitter = new Emitter<PythonExitEvent>();
    /** Process exit events from the backend connection. */
    readonly onExit: Event<PythonExitEvent> = this.exitEmitter.event;

    private readonly profileInfoEmitter = new Emitter<PythonProfileInfo>();
    /** Profile info after each successful backend profile query. */
    readonly onDidChangeProfileInfo: Event<PythonProfileInfo> = this.profileInfoEmitter.event;

    private readonly languageServerEventEmitter = new Emitter<PythonLanguageServerEvent>();
    /** Diagnostics and status events from the active language server session. */
    readonly onLanguageServerEvent: Event<PythonLanguageServerEvent> = this.languageServerEventEmitter.event;

    setBackend(backend: NukePythonBackendServiceInterface): void {
        this.backend = backend;
        void this.refreshProfileContextKey();
    }

    /** Forward a backend output event to frontend subscribers. */
    handleOutput(event: PythonOutputEvent): void {
        this.outputEmitter.fire(event);
    }

    /** Forward a backend exit event to frontend subscribers. */
    handleExit(event: PythonExitEvent): void {
        this.exitEmitter.fire(event);
    }

    /** Forward a backend language server event to frontend subscribers. */
    handleLanguageServerEvent(event: PythonLanguageServerEvent): void {
        this.languageServerEventEmitter.fire(event);
    }

    /** Read profile info and refresh the `nukePython.toolsActive` context key. */
    async getProfileInfo(): Promise<PythonProfileInfo> {
        try {
            const info = await this.requireBackend().getProfileInfo();
            this.setToolsActive(info.nukeToolsActive === true);
            this.profileInfoEmitter.fire(info);
            return info;
        } catch (error) {
            this.setToolsActive(false);
            throw error;
        }
    }

    /** Best-effort profile refresh used on connection setup. */
    async refreshProfileContextKey(): Promise<PythonProfileInfo | undefined> {
        try {
            return await this.getProfileInfo();
        } catch {
            return undefined;
        }
    }

    async runFile(request: PythonRunRequest): Promise<PythonRunStart> {
        return this.requireBackend().runFile(request);
    }

    async startRepl(request: PythonReplStartRequest): Promise<PythonReplStartResult> {
        return this.requireBackend().startRepl(request);
    }

    async executeRepl(request: PythonReplExecuteRequest): Promise<PythonReplExecuteResult> {
        return this.requireBackend().executeRepl(request);
    }

    async stop(request: PythonStopRequest): Promise<PythonStopResult> {
        return this.requireBackend().stop(request);
    }

    async stopAll(): Promise<PythonStopResult> {
        return this.stop({});
    }

    async formatSource(request: PythonFormatRequest): Promise<PythonFormatResult> {
        return this.requireBackend().format(request);
    }

    async lintSource(request: PythonLintRequest): Promise<PythonLintResult> {
        return this.requireBackend().lint(request);
    }

    async discoverTests(request: PytestRequest): Promise<PytestDiscoveryResult> {
        return this.requireBackend().discoverTests(request);
    }

    async runTests(request: PytestRequest): Promise<PytestRunResult> {
        return this.requireBackend().runTests(request);
    }

    async complete(request: PythonIntelligenceRequest): Promise<PythonCompletionResult> {
        return this.requireBackend().complete(request);
    }

    async hover(request: PythonIntelligenceRequest): Promise<PythonHoverResult> {
        return this.requireBackend().hover(request);
    }

    async definition(request: PythonIntelligenceRequest): Promise<PythonDefinitionResult> {
        return this.requireBackend().definition(request);
    }

    async startLanguageServer(request: PythonLanguageServerStartRequest): Promise<PythonLanguageServerStartResult> {
        return this.requireBackend().startLanguageServer(request);
    }

    async stopLanguageServer(request: PythonLanguageServerStopRequest): Promise<PythonLanguageServerStopResult> {
        return this.requireBackend().stopLanguageServer(request);
    }

    async getLanguageServerStatus(request?: PythonLanguageServerStatusRequest): Promise<PythonLanguageServerStatusResult> {
        return this.requireBackend().getLanguageServerStatus(request);
    }

    async updateLanguageServerDocument(request: PythonLanguageServerDocumentUpdateRequest): Promise<PythonLanguageServerDocumentResult> {
        return this.requireBackend().updateLanguageServerDocument(request);
    }

    async closeLanguageServerDocument(request: PythonLanguageServerCloseDocumentRequest): Promise<PythonLanguageServerCloseDocumentResult> {
        return this.requireBackend().closeLanguageServerDocument(request);
    }

    async languageServerHover(request: PythonLanguageServerPositionRequest): Promise<PythonLanguageServerHoverResult> {
        return this.requireBackend().languageServerHover(request);
    }

    async languageServerDefinition(request: PythonLanguageServerPositionRequest): Promise<PythonLanguageServerDefinitionResult> {
        return this.requireBackend().languageServerDefinition(request);
    }

    async languageServerReferences(request: PythonLanguageServerPositionRequest): Promise<PythonLanguageServerReferencesResult> {
        return this.requireBackend().languageServerReferences(request);
    }

    async languageServerRename(request: PythonLanguageServerRenameRequest): Promise<PythonLanguageServerRenameResult> {
        return this.requireBackend().languageServerRename(request);
    }

    async getLanguageServerDiagnostics(request: PythonLanguageServerDiagnosticsRequest): Promise<PythonLanguageServerDiagnosticsResult> {
        return this.requireBackend().getLanguageServerDiagnostics(request);
    }

    dispose(): void {
        this.outputEmitter.dispose();
        this.exitEmitter.dispose();
        this.profileInfoEmitter.dispose();
        this.languageServerEventEmitter.dispose();
    }

    protected setToolsActive(active: boolean): void {
        const service = this.contextKeyService;
        if (!service || typeof service.createKey !== 'function') {
            return;
        }
        try {
            if (!this.toolsActiveKey) {
                this.toolsActiveKey = service.createKey(NUKE_PYTHON_TOOLS_ACTIVE_KEY, active);
            } else {
                this.toolsActiveKey.set(active);
            }
        } catch {
            // Context key updates must never break Python RPC handling.
        }
    }

    protected requireBackend(): NukePythonBackendServiceInterface {
        if (!this.backend) {
            throw new Error('Python backend is unavailable.');
        }
        return this.backend;
    }
}
