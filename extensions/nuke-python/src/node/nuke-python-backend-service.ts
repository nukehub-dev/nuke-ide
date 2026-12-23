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
 * RPC-facing Python tools connection service.
 *
 * One instance is constructed per frontend connection so runs, REPLs and
 * pytest jobs are owner-scoped to that connection. All methods catch
 * exceptions and return bounded errors without exposing executables,
 * environment variables or commands.
 *
 * @module nuke-python/node
 */

import { randomUUID } from 'crypto';
import { isNukePythonActionOwnerProfile, normalizePluginProfile } from 'nuke-core/lib/common/nuke-plugin-profile';
import {
    NukePythonBackendServiceInterface,
    NukePythonClient,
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
import { makePythonError, PythonEventEmitter } from './python-process-utils';
import { PythonIntelligenceService } from './python-intelligence-service';
import { PythonLanguageServerService } from './python-language-server-service';
import { PythonPytestService } from './python-pytest-service';
import { PythonReplService } from './python-repl-service';
import { PythonRuffService } from './python-ruff-service';
import { PythonRunService } from './python-run-service';
import { PythonTargetLookup } from './python-target-lookup';

/** Shared backend services instantiated once by the backend module. */
export interface NukePythonServices {
    runs: PythonRunService;
    repls: PythonReplService;
    ruff: PythonRuffService;
    pytest: PythonPytestService;
    intelligence: PythonIntelligenceService;
    languageServer?: PythonLanguageServerService;
}

export class NukePythonConnectionService implements NukePythonBackendServiceInterface {
    readonly ownerId: string;
    readonly lookup: PythonTargetLookup;
    private readonly emitEvent: PythonEventEmitter;
    private readonly emitLanguageServerEvent: (event: PythonLanguageServerEvent) => void;

    constructor(
        private readonly services: NukePythonServices,
        lookup: PythonTargetLookup,
        private readonly client: NukePythonClient,
        ownerId?: string
    ) {
        this.lookup = lookup;
        this.ownerId = ownerId && ownerId.length > 0 ? ownerId : randomUUID();
        this.emitEvent = (event: PythonOutputEvent | PythonExitEvent): void => {
            try {
                if ('stream' in event) {
                    this.client.onOutput(event);
                } else {
                    this.client.onExit(event);
                }
            } catch {
                // Client notification failures must not affect backend services.
            }
        };
        this.emitLanguageServerEvent = (event: PythonLanguageServerEvent): void => {
            try {
                if (typeof this.client.onLanguageServerEvent === 'function') {
                    this.client.onLanguageServerEvent(event);
                }
            } catch {
                // Client notification failures must not affect backend services.
            }
        };
    }

    async getProfileInfo(): Promise<PythonProfileInfo> {
        const raw = process.env.NUKE_PLUGIN_PROFILE;
        return {
            profile: normalizePluginProfile(raw),
            nukeToolsActive: isNukePythonActionOwnerProfile(raw)
        };
    }

    async runFile(request: PythonRunRequest): Promise<PythonRunStart> {
        try {
            return await this.services.runs.run(this.ownerId, request, this.emitEvent);
        } catch {
            return { ok: false, error: makePythonError('failed', 'Python execution failed.') };
        }
    }

    async startRepl(request: PythonReplStartRequest): Promise<PythonReplStartResult> {
        try {
            return await this.services.repls.start(this.ownerId, request, this.emitEvent);
        } catch {
            return { ok: false, error: makePythonError('failed', 'Python REPL could not be started.') };
        }
    }

    async executeRepl(request: PythonReplExecuteRequest): Promise<PythonReplExecuteResult> {
        try {
            return await this.services.repls.execute(this.ownerId, request, this.emitEvent);
        } catch {
            return { ok: false, error: makePythonError('failed', 'Python selection execution failed.') };
        }
    }

    async stop(request: PythonStopRequest): Promise<PythonStopResult> {
        const rawId = request && typeof request === 'object' ? request.id : undefined;
        if (rawId !== undefined && (typeof rawId !== 'string' || rawId.length === 0)) {
            return { ok: false, stopped: [] };
        }
        const id = rawId as string | undefined;
        const stopped = new Set<string>();
        let allOk = true;
        const stopTasks = [
            this.services.runs.stop(this.ownerId, id),
            this.services.repls.stop(this.ownerId, id),
            this.services.pytest.stop(this.ownerId, id)
        ];
        const stopResults = await Promise.all(
            stopTasks.map((task) =>
                task.catch(() => {
                    allOk = false;
                    return { ok: false, stopped: [] as string[] };
                })
            )
        );
        for (const result of stopResults) {
            if (!result.ok) {
                allOk = false;
            }
            for (const entry of result.stopped) {
                stopped.add(entry);
            }
        }
        const stoppedList = [...stopped];
        if (id !== undefined) {
            return { ok: stoppedList.length > 0, stopped: stoppedList };
        }
        return { ok: allOk, stopped: stoppedList };
    }

    async format(request: PythonFormatRequest): Promise<PythonFormatResult> {
        try {
            return await this.services.ruff.format(request);
        } catch {
            return { ok: false, changed: false, error: 'Python formatting failed.' };
        }
    }

    async lint(request: PythonLintRequest): Promise<PythonLintResult> {
        try {
            return await this.services.ruff.lint(request);
        } catch {
            return { ok: false, diagnostics: [], error: 'Python linting failed.' };
        }
    }

    async discoverTests(request: PytestRequest): Promise<PytestDiscoveryResult> {
        try {
            return await this.services.pytest.discover(this.ownerId, request, this.emitEvent);
        } catch {
            return { ok: false, tests: [], error: 'Python test discovery failed.' };
        }
    }

    async runTests(request: PytestRequest): Promise<PytestRunResult> {
        try {
            return await this.services.pytest.run(this.ownerId, request, this.emitEvent);
        } catch {
            return { ok: false, events: [], error: 'Python tests failed to run.' };
        }
    }

    async complete(request: PythonIntelligenceRequest): Promise<PythonCompletionResult> {
        try {
            return await this.services.intelligence.complete(request);
        } catch {
            return { ok: false, items: [], error: 'Python completion failed.' };
        }
    }

    async hover(request: PythonIntelligenceRequest): Promise<PythonHoverResult> {
        try {
            return await this.services.intelligence.hover(request);
        } catch {
            return { ok: false, contents: [], error: 'Python hover failed.' };
        }
    }

    async definition(request: PythonIntelligenceRequest): Promise<PythonDefinitionResult> {
        try {
            return await this.services.intelligence.definition(request);
        } catch {
            return { ok: false, locations: [], error: 'Python definition lookup failed.' };
        }
    }

    async startLanguageServer(request: PythonLanguageServerStartRequest): Promise<PythonLanguageServerStartResult> {
        if (!this.services.languageServer) {
            return {
                ok: false,
                error: makePythonError('unavailableServer', 'Python language server is unavailable.')
            };
        }
        try {
            return await this.services.languageServer.start(this.ownerId, request, this.emitLanguageServerEvent);
        } catch {
            return { ok: false, error: makePythonError('failed', 'Python language server could not be started.') };
        }
    }

    async stopLanguageServer(request: PythonLanguageServerStopRequest): Promise<PythonLanguageServerStopResult> {
        if (!this.services.languageServer) {
            return { ok: true, stopped: false };
        }
        try {
            return await this.services.languageServer.stop(this.ownerId, request);
        } catch {
            return { ok: false, stopped: false, error: makePythonError('failed', 'Python language server could not be stopped.') };
        }
    }

    async getLanguageServerStatus(request?: PythonLanguageServerStatusRequest): Promise<PythonLanguageServerStatusResult> {
        if (!this.services.languageServer) {
            return { ok: true, status: { state: 'stopped' } };
        }
        try {
            return await this.services.languageServer.status(this.ownerId, request);
        } catch {
            return {
                ok: false,
                status: { state: 'failed', lastError: 'Python language server status is unavailable.' },
                error: makePythonError('failed', 'Python language server status is unavailable.')
            };
        }
    }

    async updateLanguageServerDocument(request: PythonLanguageServerDocumentUpdateRequest): Promise<PythonLanguageServerDocumentResult> {
        if (!this.services.languageServer) {
            return { ok: false, error: makePythonError('unavailableServer', 'Python language server is unavailable.') };
        }
        try {
            return await this.services.languageServer.updateDocument(this.ownerId, request);
        } catch {
            return { ok: false, error: makePythonError('failed', 'Python language server document update failed.') };
        }
    }

    async closeLanguageServerDocument(request: PythonLanguageServerCloseDocumentRequest): Promise<PythonLanguageServerCloseDocumentResult> {
        if (!this.services.languageServer) {
            return { ok: false, error: makePythonError('unavailableServer', 'Python language server is unavailable.') };
        }
        try {
            return await this.services.languageServer.closeDocument(this.ownerId, request);
        } catch {
            return { ok: false, error: makePythonError('failed', 'Python language server document close failed.') };
        }
    }

    async languageServerHover(request: PythonLanguageServerPositionRequest): Promise<PythonLanguageServerHoverResult> {
        if (!this.services.languageServer) {
            return { ok: false, contents: [], error: makePythonError('unavailableServer', 'Python language server is unavailable.') };
        }
        try {
            return await this.services.languageServer.hover(this.ownerId, request);
        } catch {
            return { ok: false, contents: [], error: makePythonError('failed', 'Python language server hover failed.') };
        }
    }

    async languageServerDefinition(request: PythonLanguageServerPositionRequest): Promise<PythonLanguageServerDefinitionResult> {
        if (!this.services.languageServer) {
            return { ok: false, locations: [], error: makePythonError('unavailableServer', 'Python language server is unavailable.') };
        }
        try {
            return await this.services.languageServer.definition(this.ownerId, request);
        } catch {
            return { ok: false, locations: [], error: makePythonError('failed', 'Python language server definition lookup failed.') };
        }
    }

    async languageServerReferences(request: PythonLanguageServerPositionRequest): Promise<PythonLanguageServerReferencesResult> {
        if (!this.services.languageServer) {
            return { ok: false, locations: [], error: makePythonError('unavailableServer', 'Python language server is unavailable.') };
        }
        try {
            return await this.services.languageServer.references(this.ownerId, request);
        } catch {
            return { ok: false, locations: [], error: makePythonError('failed', 'Python language server references lookup failed.') };
        }
    }

    async languageServerRename(request: PythonLanguageServerRenameRequest): Promise<PythonLanguageServerRenameResult> {
        if (!this.services.languageServer) {
            return {
                ok: false,
                applied: false,
                files: [],
                totalEdits: 0,
                error: makePythonError('unavailableServer', 'Python language server is unavailable.')
            };
        }
        try {
            const result = await this.services.languageServer.rename(this.ownerId, request);
            return { ...result, applied: false };
        } catch {
            return {
                ok: false,
                applied: false,
                files: [],
                totalEdits: 0,
                error: makePythonError('failed', 'Python language server rename preview failed.')
            };
        }
    }

    async getLanguageServerDiagnostics(request: PythonLanguageServerDiagnosticsRequest): Promise<PythonLanguageServerDiagnosticsResult> {
        if (!this.services.languageServer) {
            return {
                ok: false,
                diagnostics: [],
                error: makePythonError('unavailableServer', 'Python language server is unavailable.')
            };
        }
        try {
            return await this.services.languageServer.diagnostics(this.ownerId, request);
        } catch {
            return {
                ok: false,
                diagnostics: [],
                error: makePythonError('failed', 'Python language server diagnostics lookup failed.')
            };
        }
    }

    async disposeOwner(): Promise<void> {
        const disposals = [
            this.services.runs.disposeOwner(this.ownerId),
            this.services.repls.disposeOwner(this.ownerId),
            this.services.pytest.disposeOwner(this.ownerId),
            ...(this.services.languageServer ? [this.services.languageServer.disposeOwner(this.ownerId)] : [])
        ];
        await Promise.all(disposals.map((task) => task.catch(() => undefined)));
    }
}

export function createNukePythonConnectionService(
    services: NukePythonServices,
    lookup: PythonTargetLookup,
    client: NukePythonClient
): { service: NukePythonConnectionService; dispose: () => Promise<void> } {
    const service = new NukePythonConnectionService(services, lookup, client);
    return {
        service,
        dispose: () => service.disposeOwner()
    };
}
