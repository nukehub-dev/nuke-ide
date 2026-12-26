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
 * Contracts for the experimental, explicitly enabled Python language server.
 *
 * Sessions are scoped to one backend connection owner, a trusted workspace
 * root and an exact Core target id + revision. Positions and ranges on the
 * wire are 1-based lines and 1-based UTF-16 columns (matching the existing
 * Python intelligence DTOs and Monaco); the backend converts to and from
 * LSP's 0-based positions. No edit returned by the server is ever applied by
 * Nuke Python.
 *
 * @module nuke-python/common
 */

import type { PythonToolError } from './nuke-python-protocol';

export const PYTHON_LANGUAGE_SERVER_SCHEMA_VERSION = 1;

/** Marker owner used for language server diagnostics in the Problems panel. */
export const NUKE_PYTHON_LSP_MARKER_OWNER = 'nuke-python-basedpyright';

export const PYTHON_LANGUAGE_SERVER_UNAVAILABLE_MESSAGE =
    'Python language server is unavailable. Install basedpyright in the selected environment or configure the IDE language server.';

export const PYTHON_LANGUAGE_SERVER_LIMITS = {
    maxSourceBytes: 1024 * 1024,
    maxMessageBytes: 8 * 1024 * 1024,
    maxHeaderBytes: 8 * 1024,
    maxOpenDocuments: 64,
    maxDiagnosticsPerDocument: 500,
    maxDiagnosticMessageChars: 2000,
    maxReferences: 200,
    maxDefinitions: 20,
    maxHoverEntries: 8,
    maxHoverChars: 8192,
    maxRenameFiles: 64,
    maxRenameEditsPerFile: 200,
    maxRenameTotalEdits: 1000,
    maxNewNameLength: 128,
    maxUriLength: 4096,
    initializeTimeoutMs: 20_000,
    requestTimeoutMs: 8_000,
    shutdownGraceMs: 2_000,
    maxPendingRequests: 64
} as const;

/** Settings returned to `workspace/configuration` for the exact target. */
export function buildPythonLanguageServerSettings(pythonPath: string): Record<string, unknown> {
    return {
        python: { pythonPath },
        basedpyright: {
            analysis: {
                diagnosticMode: 'openFilesOnly',
                typeCheckingMode: 'standard'
            }
        }
    };
}

export interface PythonLanguageServerStartRequest {
    targetId: string;
    targetRevision: string;
    /** Absolute workspace root; the backend independently revalidates trust and containment. */
    workspaceRoot: string;
}

export interface PythonLanguageServerSessionInfo {
    sessionId: string;
    targetId: string;
    targetRevision: string;
    workspaceRoot: string;
    serverName?: string;
    serverVersion?: string;
}

export type PythonLanguageServerState = 'stopped' | 'starting' | 'running' | 'failed';

export interface PythonLanguageServerStatus {
    state: PythonLanguageServerState;
    sessionId?: string;
    targetId?: string;
    targetRevision?: string;
    workspaceRoot?: string;
    serverName?: string;
    serverVersion?: string;
    openDocuments?: number;
    lastError?: string;
}

export interface PythonLanguageServerStartResult {
    ok: boolean;
    session?: PythonLanguageServerSessionInfo;
    error?: PythonToolError;
}

export interface PythonLanguageServerStopRequest {
    /** When provided, must match the active session generation. */
    sessionId?: string;
}

export interface PythonLanguageServerStopResult {
    ok: boolean;
    stopped: boolean;
    sessionId?: string;
    error?: PythonToolError;
}

export interface PythonLanguageServerStatusRequest {
    /** Optional generation token; stale tokens do not inspect another session. */
    sessionId?: string;
}

export interface PythonLanguageServerStatusResult {
    ok: boolean;
    status: PythonLanguageServerStatus;
    error?: PythonToolError;
}

export interface PythonLanguageServerDocumentUpdateRequest {
    sessionId: string;
    uri: string;
    version: number;
    source: string;
}

export interface PythonLanguageServerDocumentResult {
    ok: boolean;
    uri?: string;
    version?: number;
    opened?: boolean;
    error?: PythonToolError;
}

export interface PythonLanguageServerCloseDocumentRequest {
    sessionId: string;
    uri: string;
}

export interface PythonLanguageServerCloseDocumentResult {
    ok: boolean;
    error?: PythonToolError;
}

export interface PythonLanguageServerPositionRequest {
    sessionId: string;
    uri: string;
    /** 1-based line. */
    line: number;
    /** 1-based UTF-16 column. */
    column: number;
    /** When present, must match the server's open document version. */
    documentVersion?: number;
}

export interface PythonLanguageServerHoverResult {
    ok: boolean;
    contents: string[];
    error?: PythonToolError;
}

/** 1-based line and UTF-16 column range. */
export interface PythonLanguageServerRange {
    start: { line: number; column: number };
    end: { line: number; column: number };
}

export interface PythonLanguageServerLocation {
    uri: string;
    range: PythonLanguageServerRange;
}

export interface PythonLanguageServerDefinitionResult {
    ok: boolean;
    locations: PythonLanguageServerLocation[];
    error?: PythonToolError;
}

export interface PythonLanguageServerReferencesResult {
    ok: boolean;
    locations: PythonLanguageServerLocation[];
    error?: PythonToolError;
}

export interface PythonLanguageServerRenameRequest extends PythonLanguageServerPositionRequest {
    newName: string;
}

export interface PythonLanguageServerTextEdit {
    range: PythonLanguageServerRange;
    newText: string;
}

export interface PythonLanguageServerFileEdit {
    uri: string;
    /** Version of the open editor model, when the file is open. */
    documentVersion?: number;
    open: boolean;
    edits: PythonLanguageServerTextEdit[];
}

export interface PythonLanguageServerRenameResult {
    ok: boolean;
    /** Rename edits are preview data only; Nuke Python never applies them. */
    applied: false;
    blockedReason?: string;
    files: PythonLanguageServerFileEdit[];
    totalEdits: number;
    error?: PythonToolError;
}

export interface PythonLanguageServerDiagnostic {
    severity: 'error' | 'warning' | 'info' | 'hint';
    code?: string;
    message: string;
    range: PythonLanguageServerRange;
    source?: string;
}

export interface PythonLanguageServerDiagnosticsRequest {
    sessionId: string;
    uri: string;
}

export interface PythonLanguageServerDiagnosticsResult {
    ok: boolean;
    sessionId?: string;
    uri?: string;
    version?: number;
    diagnostics: PythonLanguageServerDiagnostic[];
    error?: PythonToolError;
}

export interface PythonLanguageServerDiagnosticsEvent {
    schema: typeof PYTHON_LANGUAGE_SERVER_SCHEMA_VERSION;
    kind: 'diagnostics';
    sessionId: string;
    uri: string;
    version?: number;
    diagnostics: PythonLanguageServerDiagnostic[];
}

export interface PythonLanguageServerStatusEvent {
    schema: typeof PYTHON_LANGUAGE_SERVER_SCHEMA_VERSION;
    kind: 'status';
    sessionId?: string;
    status: PythonLanguageServerStatus;
}

export type PythonLanguageServerEvent = PythonLanguageServerDiagnosticsEvent | PythonLanguageServerStatusEvent;
