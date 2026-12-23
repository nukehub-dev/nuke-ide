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
 * Typed contracts for target-aware Python development workflows.
 *
 * Python file execution, selection REPLs, Ruff formatting/linting and pytest
 * stay usable when nuke-notebook is excluded. All target resolution stays in
 * Core; this RPC accepts only opaque target ids plus revisions.
 */

import type { PythonTargetRef } from 'nuke-core/lib/common/python-target-protocol';
import type {
    PythonCompletionResult,
    PythonDefinitionResult,
    PythonHoverResult,
    PythonIntelligenceRequest
} from './nuke-python-intelligence';
import type {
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
    PythonLanguageServerStopResult
} from './nuke-python-language-server';

export type { PythonTargetRef };
export type {
    PythonCompletionResult,
    PythonDefinitionResult,
    PythonHoverResult,
    PythonIntelligenceRequest
} from './nuke-python-intelligence';
export type {
    PythonLanguageServerCloseDocumentRequest,
    PythonLanguageServerCloseDocumentResult,
    PythonLanguageServerDefinitionResult,
    PythonLanguageServerDiagnostic,
    PythonLanguageServerDiagnosticsEvent,
    PythonLanguageServerDiagnosticsRequest,
    PythonLanguageServerDiagnosticsResult,
    PythonLanguageServerDocumentResult,
    PythonLanguageServerDocumentUpdateRequest,
    PythonLanguageServerEvent,
    PythonLanguageServerFileEdit,
    PythonLanguageServerHoverResult,
    PythonLanguageServerLocation,
    PythonLanguageServerPositionRequest,
    PythonLanguageServerRange,
    PythonLanguageServerReferencesResult,
    PythonLanguageServerRenameRequest,
    PythonLanguageServerRenameResult,
    PythonLanguageServerSessionInfo,
    PythonLanguageServerStartRequest,
    PythonLanguageServerStartResult,
    PythonLanguageServerState,
    PythonLanguageServerStatus,
    PythonLanguageServerStatusEvent,
    PythonLanguageServerStatusRequest,
    PythonLanguageServerStatusResult,
    PythonLanguageServerStopRequest,
    PythonLanguageServerStopResult,
    PythonLanguageServerTextEdit
} from './nuke-python-language-server';

export const NUKE_PYTHON_BACKEND_PATH = '/services/nuke-python';
export const NukePythonBackendService = Symbol('NukePythonBackendService');
export const NUKE_PYTHON_SCHEMA_VERSION = 1;

export const PYTHON_TOOL_LIMITS = {
    maxOutputBytes: 8 * 1024 * 1024,
    maxSourceBytes: 1024 * 1024,
    shutdownGraceMs: 5_000
} as const;

export type PythonToolErrorCode =
    | 'unavailableTarget'
    | 'staleTarget'
    | 'unavailableServer'
    | 'staleSession'
    | 'staleDocument'
    | 'denied'
    | 'busy'
    | 'timeout'
    | 'unsupported'
    | 'transportLost'
    | 'notFound'
    | 'failed';

export interface PythonToolError {
    code: PythonToolErrorCode;
    message: string;
}

export interface PythonRunRequest {
    targetId: string;
    targetRevision: string;
    scriptPath: string;
    args: string[];
    cwd: string;
    workspaceRoot?: string;
}

export interface PythonRunStart {
    ok: boolean;
    runId?: string;
    error?: PythonToolError;
}

export interface PythonReplStartRequest {
    targetId: string;
    targetRevision: string;
    replId: string;
    cwd: string;
    workspaceRoot?: string;
}

export interface PythonReplStartResult {
    ok: boolean;
    replId?: string;
    target?: PythonTargetRef;
    error?: PythonToolError;
}

export interface PythonReplExecuteRequest {
    replId: string;
    source: string;
}

export interface PythonReplExecuteResult {
    ok: boolean;
    error?: PythonToolError;
}

export interface PythonStopRequest {
    /** Run or REPL id; omitted stops all owned work. */
    id?: string;
}

export interface PythonStopResult {
    ok: boolean;
    stopped: string[];
}

export interface PythonFormatRequest {
    targetId: string;
    targetRevision: string;
    source: string;
    filePath?: string;
    cwd?: string;
}

export interface PythonFormatResult {
    ok: boolean;
    changed: boolean;
    source?: string;
    error?: string;
}

export interface PythonLintRequest {
    targetId: string;
    targetRevision: string;
    source: string;
    filePath?: string;
    cwd?: string;
}

export interface PythonLintDiagnostic {
    line: number;
    column: number;
    endLine: number;
    endColumn: number;
    severity: 'error' | 'warning' | 'info';
    code?: string;
    message: string;
}

export interface PythonLintResult {
    ok: boolean;
    diagnostics: PythonLintDiagnostic[];
    error?: string;
}

export interface PytestRequest {
    targetId: string;
    targetRevision: string;
    workspaceRoot: string;
    cwd: string;
    /** Explicit pytest targets (files or directories); never discovered on folder open. */
    targets: string[];
}

export interface PytestTestInfo {
    nodeId: string;
    file: string;
    name: string;
    line?: number;
}

export interface PytestDiscoveryResult {
    ok: boolean;
    tests: PytestTestInfo[];
    error?: string;
}

export interface PytestEvent {
    type: 'collected' | 'started' | 'passed' | 'failed' | 'skipped' | 'xfailed' | 'xpassed' | 'error';
    nodeId?: string;
    outcome?: string;
    duration?: number;
    message?: string;
    line?: number;
}

export interface PytestRunResult {
    ok: boolean;
    exitCode?: number;
    events: PytestEvent[];
    error?: string;
}

export interface PythonProfileInfo {
    profile: string;
    /** True when Nuke Python owns visible editor actions in the active profile (`bridge` and `native`). */
    nukeToolsActive: boolean;
}

export interface PythonOutputEvent {
    schema: number;
    id: string;
    kind: 'file' | 'repl' | 'pytest';
    stream: 'stdout' | 'stderr' | 'system';
    text: string;
}

export interface PythonExitEvent {
    schema: number;
    id: string;
    kind: 'file' | 'repl' | 'pytest';
    exitCode?: number;
    signal?: string;
    error?: PythonToolError;
}

export interface NukePythonClient {
    onOutput(event: PythonOutputEvent): void;
    onExit(event: PythonExitEvent): void;
    onLanguageServerEvent?(event: PythonLanguageServerEvent): void;
}

export interface NukePythonBackendServiceInterface {
    getProfileInfo(): Promise<PythonProfileInfo>;
    runFile(request: PythonRunRequest): Promise<PythonRunStart>;
    startRepl(request: PythonReplStartRequest): Promise<PythonReplStartResult>;
    executeRepl(request: PythonReplExecuteRequest): Promise<PythonReplExecuteResult>;
    stop(request: PythonStopRequest): Promise<PythonStopResult>;
    format(request: PythonFormatRequest): Promise<PythonFormatResult>;
    lint(request: PythonLintRequest): Promise<PythonLintResult>;
    discoverTests(request: PytestRequest): Promise<PytestDiscoveryResult>;
    runTests(request: PytestRequest): Promise<PytestRunResult>;
    complete(request: PythonIntelligenceRequest): Promise<PythonCompletionResult>;
    hover(request: PythonIntelligenceRequest): Promise<PythonHoverResult>;
    definition(request: PythonIntelligenceRequest): Promise<PythonDefinitionResult>;
    startLanguageServer(request: PythonLanguageServerStartRequest): Promise<PythonLanguageServerStartResult>;
    stopLanguageServer(request: PythonLanguageServerStopRequest): Promise<PythonLanguageServerStopResult>;
    getLanguageServerStatus(request?: PythonLanguageServerStatusRequest): Promise<PythonLanguageServerStatusResult>;
    updateLanguageServerDocument(request: PythonLanguageServerDocumentUpdateRequest): Promise<PythonLanguageServerDocumentResult>;
    closeLanguageServerDocument(request: PythonLanguageServerCloseDocumentRequest): Promise<PythonLanguageServerCloseDocumentResult>;
    languageServerHover(request: PythonLanguageServerPositionRequest): Promise<PythonLanguageServerHoverResult>;
    languageServerDefinition(request: PythonLanguageServerPositionRequest): Promise<PythonLanguageServerDefinitionResult>;
    languageServerReferences(request: PythonLanguageServerPositionRequest): Promise<PythonLanguageServerReferencesResult>;
    languageServerRename(request: PythonLanguageServerRenameRequest): Promise<PythonLanguageServerRenameResult>;
    getLanguageServerDiagnostics(request: PythonLanguageServerDiagnosticsRequest): Promise<PythonLanguageServerDiagnosticsResult>;
    disposeOwner(): Promise<void>;
}
