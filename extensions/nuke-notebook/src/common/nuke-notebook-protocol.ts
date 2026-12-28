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
 * Typed contracts between the native notebook frontend and backend.
 *
 * The frontend never submits an executable path or session owner. Owners are
 * derived from the RPC connection and sessions are addressed by opaque IDs
 * plus a monotonic generation. Every outbound event carries a schema version
 * and a monotonically increasing sequence number.
 *
 * @module nuke-notebook/common
 */

import type { PythonTargetRef } from 'nuke-core/lib/common/python-target-protocol';

export type { PythonTargetRef };

/** Backend JSON-RPC path for notebook sessions. */
export const NUKE_NOTEBOOK_BACKEND_PATH = '/services/nuke-notebook';

/** Inversify service identifier for the frontend RPC proxy. */
export const NukeNotebookBackendService = Symbol('NukeNotebookBackendService');

/** Schema version for all notebook wire messages. */
export const NUKE_NOTEBOOK_SCHEMA_VERSION = 1;

/** The standard VS Code/Theia notebook view type for .ipynb files. */
export const NOTEBOOK_VIEW_TYPE = 'jupyter-notebook';

/** Standard stream MIME types understood by the built-in renderer. */
export const STDOUT_MIME = 'application/vnd.code.notebook.stdout';
export const STDERR_MIME = 'application/vnd.code.notebook.stderr';
export const ERROR_MIME = 'application/vnd.code.notebook.error';

/** Bounded wire/display limits. */
export const NOTEBOOK_LIMITS = {
    maxFrameBytes: 16 * 1024 * 1024,
    maxRichItemBytes: 8 * 1024 * 1024,
    maxCellOutputBytes: 16 * 1024 * 1024,
    maxModelOutputBytes: 64 * 1024 * 1024,
    maxSourceBytes: 1024 * 1024,
    maxSessionsPerOwner: 4,
    maxSessionsTotal: 32,
    startupTimeoutMs: 30_000,
    interruptAckMs: 5_000,
    shutdownGraceMs: 5_000,
    maxInputBytes: 64 * 1024,
    maxInputPromptChars: 512
} as const;

/** Bounded contract for explicit fixed-request kernel variable summaries; no notebook history, though kernel execute hooks may run. */
export const NOTEBOOK_VARIABLE_LIMITS = {
    maxRows: 100,
    maxNameLength: 80,
    maxTypeLength: 24,
    maxTypeNameLength: 64,
    maxPreviewLength: 160,
    maxResponseBytes: 64 * 1024,
    maxDetailTextLength: 4_000,
    maxArrayValues: 256,
    maxArraySide: 32,
    maxTableRows: 12,
    maxTableColumns: 8,
    inspectTimeoutMs: 2_000
} as const;

export const NOTEBOOK_VARIABLE_TYPES = [
    'bool',
    'int',
    'float',
    'complex',
    'str',
    'bytes',
    'list',
    'tuple',
    'dict',
    'set',
    'frozenset',
    'NoneType',
    'object'
] as const;

export type NotebookVariableType = (typeof NOTEBOOK_VARIABLE_TYPES)[number];

/** Count Unicode code points (matching Python len) rather than UTF-16 code units. */
export function unicodeCodePointLength(text: string): number {
    let count = 0;
    for (const _character of text) {
        count += 1;
    }
    return count;
}

/** Version of the bounded opt-in live ipywidgets control transport. */
export const NOTEBOOK_WIDGET_PROTOCOL_VERSION = 1;

/** Bounded live widget transport limits (backend and helper enforce both sides). */
export const NOTEBOOK_WIDGET_LIMITS = {
    maxModelsPerSession: 32,
    maxMessageBytes: 64 * 1024,
    maxRetainedStateBytes: 512 * 1024,
    maxChoicesPerControl: 128,
    maxUpdatesPerSecond: 10,
    maxDescriptionLength: 200,
    maxOptionLabelLength: 120,
    maxStringLength: 512
} as const;

export type LiveWidgetModelName = 'IntSliderModel' | 'FloatSliderModel' | 'CheckboxModel' | 'DropdownModel' | 'ButtonModel';

export interface LiveWidgetOption {
    label: string;
    value: string | number | boolean;
}

export interface LiveWidgetOrigin {
    runId: string;
    cellHandle: number;
}

export interface LiveWidgetStateBase {
    commId: string;
    modelId: string;
    module: '@jupyter-widgets/controls';
    modelName: LiveWidgetModelName;
    moduleVersion?: string;
    description: string;
    disabled: boolean;
    /** Monotonic backend revision for this comm; stale browser echoes are rejected. */
    revision: number;
    origin: LiveWidgetOrigin;
}

export interface LiveWidgetSliderState extends LiveWidgetStateBase {
    kind: 'slider';
    numericKind: 'integer' | 'float';
    value: number;
    min: number;
    max: number;
    step: number;
}

export interface LiveWidgetCheckboxState extends LiveWidgetStateBase {
    kind: 'checkbox';
    value: boolean;
}

export interface LiveWidgetDropdownState extends LiveWidgetStateBase {
    kind: 'dropdown';
    options: LiveWidgetOption[];
    value?: string | number | boolean;
    selectedIndex: number;
}

export interface LiveWidgetButtonState extends LiveWidgetStateBase {
    kind: 'button';
}

export type LiveWidgetState = LiveWidgetSliderState | LiveWidgetCheckboxState | LiveWidgetDropdownState | LiveWidgetButtonState;

/** Browser-to-backend request binding one live widget operation to session/document/generation. */
export interface NotebookWidgetSessionRequest {
    schemaVersion: typeof NOTEBOOK_WIDGET_PROTOCOL_VERSION;
    session: SessionRef;
    document: DocumentRef;
    generation: number;
}

export interface GetLiveWidgetsRequest extends NotebookWidgetSessionRequest {}

export interface SetLiveWidgetsEnabledRequest extends NotebookWidgetSessionRequest {
    /** Explicit user gesture enabling or revoking live controls for this session generation. */
    enabled: boolean;
    /** Permanent trust-revocation marker for this session generation (blocks re-enable). */
    revoke?: boolean;
}

export interface LiveWidgetsSnapshotResult {
    schemaVersion: typeof NOTEBOOK_WIDGET_PROTOCOL_VERSION;
    ok: boolean;
    generation: number;
    supported: boolean;
    enabled: boolean;
    /** True while a dispatched widget callback is executing in the kernel. */
    busy?: boolean;
    models: LiveWidgetState[];
    error?: NotebookError;
}

export type LiveWidgetIntent =
    | { readonly kind: 'set-number'; readonly value: number }
    | { readonly kind: 'set-boolean'; readonly value: boolean }
    | { readonly kind: 'select-option'; readonly index: number }
    | { readonly kind: 'click' };

export interface LiveWidgetIntentRequest extends NotebookWidgetSessionRequest {
    /** Monotonic per-session intent sequence; stale or replayed sequences are rejected. */
    sequence: number;
    commId: string;
    modelId: string;
    intent: LiveWidgetIntent;
}

export interface LiveWidgetIntentResult {
    schemaVersion: typeof NOTEBOOK_WIDGET_PROTOCOL_VERSION;
    ok: boolean;
    generation: number;
    sequence: number;
    applied: boolean;
    error?: NotebookError;
}

/** Bounded error vocabulary shared by notebook operations. */
export type NotebookErrorCode =
    | 'unavailableTarget'
    | 'staleTarget'
    | 'setupRequired'
    | 'denied'
    | 'busy'
    | 'timeout'
    | 'interrupted'
    | 'kernelExited'
    | 'unsupported'
    | 'transportLost'
    | 'outputLimited'
    | 'staleDocument';

export interface NotebookError {
    code: NotebookErrorCode;
    message: string;
    retryable: boolean;
    terminal: boolean;
}

export interface DocumentRef {
    workspaceId: string;
    uri: string;
    /** Changes whenever a new model instance is created for the same URI. */
    modelId: string;
    revision: number;
}

export interface CellRef {
    /** Stable notebook cell id when present in the document. */
    cellId?: string;
    /** Live Theia cell handle; never persisted or used as a durable address. */
    handle: number;
    sourceVersion: number;
}

export interface SessionRef {
    sessionId: string;
    generation: number;
}

export interface StartSessionRequest {
    document: DocumentRef;
    targetId: string;
    targetRevision: string;
    cwd: string;
    workspaceTrusted: boolean;
    workspaceRoot?: string;
    target?: PythonTargetRef;
}

export interface StartSessionResult {
    ok: boolean;
    session?: SessionRef;
    target?: PythonTargetRef;
    error?: NotebookError;
}

export interface ExecuteCellRequest {
    cell: CellRef;
    source: string;
    language: string;
}

export interface ExecuteBatchRequest {
    session: SessionRef;
    document: DocumentRef;
    runId: string;
    cells: ExecuteCellRequest[];
    stopOnError: boolean;
}

export interface ExecuteBatchResult {
    ok: boolean;
    runId: string;
    error?: NotebookError;
}

export interface SessionActionRequest {
    session: SessionRef;
    document: DocumentRef;
}

export interface SessionActionResult {
    ok: boolean;
    error?: NotebookError;
}

export interface RestartSessionResult extends SessionActionResult {
    generation?: number;
}

export interface NotebookInputReplyRequest {
    session: SessionRef;
    document: DocumentRef;
    inputId: string;
    value?: string;
    cancelled?: boolean;
}

export interface NotebookOutputItem {
    mime: string;
    /** UTF-8 text for text MIME types, base64 for binary image MIME types. */
    data: string;
    encoding: 'utf8' | 'base64';
}

export interface CellOutputPayload {
    outputId: string;
    items: NotebookOutputItem[];
    metadata?: Record<string, unknown>;
}

export interface NukeNotebookClient {
    onEvent(event: NotebookServerEvent): void;
}

export type SessionStatus = 'starting' | 'ready' | 'busy' | 'interrupting' | 'restarting' | 'shuttingDown' | 'stopped' | 'failed';

export interface NotebookEventEnvelope {
    schema: number;
    sequence: number;
    sessionId: string;
    generation: number;
}

export type NotebookEventPayload =
    | {
          kind: 'sessionStatus';
          status: SessionStatus;
          target?: PythonTargetRef;
          error?: NotebookError;
      }
    | {
          kind: 'executionInput';
          runId: string;
          cellHandle: number;
          executionCount?: number;
      }
    | {
          kind: 'inputRequest';
          runId: string;
          cellHandle: number;
          inputId: string;
          prompt: string;
          password: boolean;
      }
    | {
          kind: 'output';
          runId: string;
          cellHandle: number;
          output: CellOutputPayload;
          append: boolean;
      }
    | {
          kind: 'outputUpdate';
          runId: string;
          cellHandle: number;
          outputId: string;
          items: NotebookOutputItem[];
          metadata?: Record<string, unknown>;
      }
    | {
          kind: 'outputClear';
          runId: string;
          cellHandle: number;
          wait?: boolean;
      }
    | {
          kind: 'cellFinished';
          runId: string;
          cellHandle: number;
          status: 'ok' | 'error' | 'interrupted' | 'skipped' | 'failed';
          executionCount?: number;
          error?: NotebookError;
      }
    | {
          kind: 'batchFinished';
          runId: string;
          status: 'ok' | 'error' | 'interrupted' | 'cancelled';
          error?: NotebookError;
      }
    | {
          /** Ephemeral live widget snapshot/update; never persisted in notebook outputs or pins. */
          kind: 'liveWidgets';
          enabled: boolean;
          action: 'state' | 'removed' | 'reset';
          /** True while a dispatched widget callback is executing in the kernel. */
          busy?: boolean;
          models?: LiveWidgetState[];
          commIds?: string[];
          reason?: string;
      };

export type NotebookServerEvent = NotebookEventEnvelope & NotebookEventPayload;

/** Backend runtime readiness for this connection. */
export interface NotebookRuntimeInfo {
    ready: boolean;
    message?: string;
}

/** Request to create a new notebook file without replacing an existing path. */
export interface NotebookFileCreateRequest {
    /** Local `file:` URI selected by the user. */
    uri: string;
    /** Complete serialized UTF-8 notebook contents. */
    content: string;
}

export type NotebookFileCreateErrorCode = 'exists' | 'invalid' | 'unsupportedScheme' | 'permission' | 'tooLarge' | 'unsupported' | 'failed';

export interface NotebookFileCreateResult {
    ok: boolean;
    code?: NotebookFileCreateErrorCode;
    message?: string;
}

/** Opaque backend-issued storage version bound to a normalized destination path. */
export interface NotebookFileVersion {
    token: string;
}

export interface NotebookFileVersionRequest {
    /** Local `file:` URI selected by the user. */
    uri: string;
}

export type NotebookFileVersionErrorCode = 'missing' | 'notRegular' | 'invalid' | 'unsupportedScheme' | 'permission' | 'failed';

export interface NotebookFileVersionResult {
    ok: boolean;
    version?: NotebookFileVersion;
    code?: NotebookFileVersionErrorCode;
    message?: string;
}

/** Request to replace an existing notebook only if its version is unchanged. */
export interface NotebookFileOverwriteRequest {
    /** Local `file:` URI selected by the user. */
    uri: string;
    /** Complete serialized UTF-8 notebook contents. */
    content: string;
    /** Version observed before prompting for overwrite consent. */
    expected: NotebookFileVersion;
}

export type NotebookFileOverwriteErrorCode =
    'modified' | 'invalid' | 'unsupportedScheme' | 'permission' | 'tooLarge' | 'unsupported' | 'failed';

export interface NotebookFileOverwriteResult {
    ok: boolean;
    code?: NotebookFileOverwriteErrorCode;
    message?: string;
    /** Discoverable sibling path retaining the displaced original when publication/restoration failed. */
    recoveryPath?: string;
}

/** One name, coarse type and bounded safe preview from a kernel variable snapshot. */
export interface InspectedVariable {
    name: string;
    type: NotebookVariableType;
    typeName?: string;
    preview?: string;
}

export type InspectedVariableDetailKind = 'value' | 'array' | 'table' | 'summary' | 'missing';

/** On-demand, bounded detail preview for one explicitly inspected variable. */
export interface InspectedVariableDetail {
    name: string;
    typeName?: string;
    kind: InspectedVariableDetailKind;
    text?: string;
    shape?: number[];
    dtype?: string;
    values?: Array<number | null>;
    grid?: Array<Array<number | null>>;
    columns?: string[];
    rows?: Array<Array<string | number | boolean | null>>;
    totalRows?: number;
    totalColumns?: number;
    truncated?: boolean;
}

/** Explicit, fixed-purpose request to summarize or inspect one idle native kernel variable. */
export interface InspectVariablesRequest {
    schemaVersion: number;
    session: SessionRef;
    document: DocumentRef;
    variableName?: string;
}

export interface InspectVariablesResult {
    schemaVersion: number;
    ok: boolean;
    variables?: InspectedVariable[];
    totalCount?: number;
    truncated?: boolean;
    snapshotSequence?: number;
    detail?: InspectedVariableDetail;
    generation?: number;
    error?: NotebookError;
}

/** Backend RPC methods exposed to the browser. */
export interface NukeNotebookBackendServiceInterface {
    getReadiness(): Promise<NotebookRuntimeInfo>;
    startSession(request: StartSessionRequest): Promise<StartSessionResult>;
    executeBatch(request: ExecuteBatchRequest): Promise<ExecuteBatchResult>;
    inputReply(request: NotebookInputReplyRequest): Promise<SessionActionResult>;
    inspectVariables(request: InspectVariablesRequest): Promise<InspectVariablesResult>;
    getLiveWidgets(request: GetLiveWidgetsRequest): Promise<LiveWidgetsSnapshotResult>;
    setLiveWidgetsEnabled(request: SetLiveWidgetsEnabledRequest): Promise<LiveWidgetsSnapshotResult>;
    updateLiveWidget(request: LiveWidgetIntentRequest): Promise<LiveWidgetIntentResult>;
    interrupt(request: SessionActionRequest): Promise<SessionActionResult>;
    restart(request: SessionActionRequest): Promise<RestartSessionResult>;
    shutdown(request: SessionActionRequest): Promise<SessionActionResult>;
    createFileExclusive(request: NotebookFileCreateRequest): Promise<NotebookFileCreateResult>;
    readFileVersion(request: NotebookFileVersionRequest): Promise<NotebookFileVersionResult>;
    replaceFileConditional(request: NotebookFileOverwriteRequest): Promise<NotebookFileOverwriteResult>;
    disposeOwner(): Promise<void>;
}
