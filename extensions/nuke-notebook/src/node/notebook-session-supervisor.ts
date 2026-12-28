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
 * Node-side notebook session supervisor.
 *
 * Owns the lifecycle of local Python helper processes: spawns one isolated
 * helper per notebook document/target, enforces trust, ownership and session
 * limits, serializes kernel batches, validates helper frames and output
 * limits, and guarantees process-group/temp-directory cleanup on every exit
 * path. The helper talks a private length-prefixed JSON protocol over stdio;
 * this supervisor translates it into the typed {@link NotebookServerEvent}
 * stream of the frontend contract.
 *
 * Stream chunks from the helper arrive as `output` events with a stable
 * `outputId` per cell/stream and `append: true`; new outputIds create output
 * blocks while repeated outputIds append items to that block.
 *
 * @module nuke-notebook/node
 */

import { injectable } from '@theia/core/shared/inversify';
import { spawn as nodeSpawn, ChildProcess, SpawnOptions } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
    CellOutputPayload,
    DocumentRef,
    ExecuteBatchRequest,
    ExecuteBatchResult,
    ExecuteCellRequest,
    GetLiveWidgetsRequest,
    InspectVariablesRequest,
    LiveWidgetIntent,
    LiveWidgetIntentRequest,
    LiveWidgetIntentResult,
    LiveWidgetState,
    LiveWidgetsSnapshotResult,
    NotebookInputReplyRequest,
    InspectVariablesResult,
    InspectedVariable,
    NOTEBOOK_LIMITS,
    NOTEBOOK_VARIABLE_LIMITS,
    NOTEBOOK_VARIABLE_TYPES,
    NOTEBOOK_WIDGET_LIMITS,
    NOTEBOOK_WIDGET_PROTOCOL_VERSION,
    NUKE_NOTEBOOK_SCHEMA_VERSION,
    SetLiveWidgetsEnabledRequest,
    unicodeCodePointLength,
    NotebookError,
    NotebookErrorCode,
    NotebookEventPayload,
    NotebookOutputItem,
    NotebookServerEvent,
    InspectedVariableDetail,
    NotebookVariableType,
    PythonTargetRef,
    RestartSessionResult,
    SessionActionRequest,
    SessionActionResult,
    SessionStatus,
    StartSessionRequest,
    StartSessionResult
} from '../common/nuke-notebook-protocol';
import type { PythonTargetResolution } from 'nuke-core/lib/common/python-target-protocol';
import { resolvePythonScript } from 'nuke-core/lib/node/utils/script-resolver';
import { encodeFrame, FrameDecoder } from './framed-transport';

export type NotebookSessionStartRequest = StartSessionRequest & {
    /** Launch executable from the resolved target record (never accepted from the browser). */
    executable: string;
    /** Deliberately captured target environment (never process.env secrets). */
    environment: Record<string, string>;
    workspaceRoot?: string;
    /** Resolution that produced the executable; used for validation/selection. */
    resolution?: PythonTargetResolution;
};

export interface NotebookSessionSupervisorOptions {
    helperPath: string;
    spawn: typeof nodeSpawn;
    executableSelection: (target: PythonTargetResolution) => string;
    maxSessionsTotal: number;
    maxSessionsPerOwner: number;
    startupTimeoutMs: number;
    interruptAckMs: number;
    shutdownGraceMs: number;
    variableInspectTimeoutMs: number;
    runtimeRoot?: string;
    env: NodeJS.ProcessEnv;
}

export type NotebookEventEmitter = (event: NotebookServerEvent) => void;

const ERROR_CODES: readonly NotebookErrorCode[] = [
    'unavailableTarget',
    'staleTarget',
    'setupRequired',
    'denied',
    'busy',
    'timeout',
    'interrupted',
    'kernelExited',
    'unsupported',
    'transportLost',
    'outputLimited',
    'staleDocument'
];
const ERROR_CODE_SET = new Set<string>(ERROR_CODES);

const ERROR_DEFAULTS: Record<NotebookErrorCode, { retryable: boolean; terminal: boolean }> = {
    unavailableTarget: { retryable: true, terminal: false },
    staleTarget: { retryable: false, terminal: false },
    setupRequired: { retryable: false, terminal: true },
    denied: { retryable: false, terminal: true },
    busy: { retryable: true, terminal: false },
    timeout: { retryable: true, terminal: false },
    interrupted: { retryable: true, terminal: false },
    kernelExited: { retryable: false, terminal: true },
    unsupported: { retryable: false, terminal: false },
    transportLost: { retryable: true, terminal: true },
    outputLimited: { retryable: true, terminal: false },
    staleDocument: { retryable: false, terminal: false }
};

const DEFAULT_MESSAGES: Record<NotebookErrorCode, string> = {
    unavailableTarget: 'Selected Python target is unavailable.',
    staleTarget: 'Selected Python target changed; refresh targets and try again.',
    setupRequired: 'Notebook runtime support is required in the selected Python environment.',
    denied: 'The requested notebook operation is not permitted.',
    busy: 'The notebook session is busy.',
    timeout: 'The notebook operation timed out.',
    interrupted: 'The notebook operation was interrupted.',
    kernelExited: 'Notebook kernel exited unexpectedly.',
    unsupported: 'The requested notebook operation is not supported.',
    transportLost: 'Notebook helper connection was lost.',
    outputLimited: 'Notebook output exceeded the display limit.',
    staleDocument: 'Notebook document or session generation is stale.'
};

function sanitizeMessage(message: string, fallback: string): string {
    const compact = String(message ?? '')
        .replace(/[\u0000-\u001f\u007f]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!compact) {
        return fallback;
    }
    return compact.length > 240 ? `${compact.slice(0, 239)}…` : compact;
}

/** Create a bounded protocol error with stable retry/terminal defaults. */
export function createNotebookError(
    code: NotebookErrorCode,
    message?: string,
    overrides?: Partial<Pick<NotebookError, 'retryable' | 'terminal'>>
): NotebookError {
    const defaults = ERROR_DEFAULTS[code];
    return {
        code,
        message: sanitizeMessage(message ?? DEFAULT_MESSAGES[code], DEFAULT_MESSAGES[code]),
        retryable: overrides?.retryable ?? defaults.retryable,
        terminal: overrides?.terminal ?? defaults.terminal
    };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isString(value: unknown, maxLength = 1024): value is string {
    return typeof value === 'string' && value.length > 0 && value.length <= maxLength;
}

function asString(value: unknown, maxLength = 1024): string | undefined {
    return isString(value, maxLength) ? value : undefined;
}

function asInteger(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER ? value : undefined;
}

function isDocumentRef(value: unknown): value is DocumentRef {
    return (
        isRecord(value) &&
        typeof value.workspaceId === 'string' &&
        typeof value.uri === 'string' &&
        typeof value.modelId === 'string' &&
        typeof value.revision === 'number' &&
        Number.isFinite(value.revision)
    );
}

function sanitizeTargetRef(target: PythonTargetRef): PythonTargetRef {
    const kinds = ['system', 'conda', 'venv', 'virtualenv', 'pyenv', 'poetry'];
    const kind = kinds.includes(target.kind) ? target.kind : 'system';
    const safe: PythonTargetRef = {
        id: String(target.id),
        kind: kind as PythonTargetRef['kind'],
        displayName: String(target.displayName),
        revision: String(target.revision)
    };
    if (typeof target.displayPath === 'string') {
        safe.displayPath = target.displayPath;
    }
    if (typeof target.pythonVersion === 'string') {
        safe.pythonVersion = target.pythonVersion;
    }
    return safe;
}

function outputItemBytes(item: NotebookOutputItem): number {
    if (item.encoding === 'base64') {
        const padding = item.data.endsWith('==') ? 2 : item.data.endsWith('=') ? 1 : 0;
        return Math.max(0, Math.floor((item.data.length * 3) / 4) - padding);
    }
    return Buffer.byteLength(item.data, 'utf8');
}

const VARIABLE_TYPE_SET = new Set<string>(NOTEBOOK_VARIABLE_TYPES);
const VARIABLE_NAME_CONTROL_PATTERN = /[\u0000-\u001f\u007f]/;

function parseInspectVariablesHelperResult(
    raw: Record<string, unknown>
): { ok: true; data: Omit<PendingCommandResult, 'ok'> } | { ok: false; error: NotebookError } {
    const invalid = (): { ok: false; error: NotebookError } => ({
        ok: false,
        error: createNotebookError('unsupported', 'Notebook kernel returned an invalid variable summary.')
    });
    if (raw.schemaVersion !== NUKE_NOTEBOOK_SCHEMA_VERSION) {
        return {
            ok: false,
            error: createNotebookError('unsupported', 'Unsupported variable inspection protocol version.')
        };
    }
    if (!Array.isArray(raw.variables) || raw.variables.length > NOTEBOOK_VARIABLE_LIMITS.maxRows) {
        return invalid();
    }
    const variables: InspectedVariable[] = [];
    for (const entry of raw.variables) {
        if (!isRecord(entry)) {
            return invalid();
        }
        const name = entry.name;
        const type = entry.type;
        if (
            typeof name !== 'string' ||
            name.length === 0 ||
            unicodeCodePointLength(name) > NOTEBOOK_VARIABLE_LIMITS.maxNameLength ||
            VARIABLE_NAME_CONTROL_PATTERN.test(name) ||
            typeof type !== 'string' ||
            unicodeCodePointLength(type) > NOTEBOOK_VARIABLE_LIMITS.maxTypeLength ||
            !VARIABLE_TYPE_SET.has(type)
        ) {
            return invalid();
        }
        const variable: InspectedVariable = { name, type: type as NotebookVariableType };
        if (entry.typeName !== undefined) {
            if (
                typeof entry.typeName !== 'string' ||
                entry.typeName.length === 0 ||
                unicodeCodePointLength(entry.typeName) > NOTEBOOK_VARIABLE_LIMITS.maxTypeNameLength ||
                VARIABLE_NAME_CONTROL_PATTERN.test(entry.typeName)
            ) {
                return invalid();
            }
            variable.typeName = entry.typeName;
        }
        if (entry.preview !== undefined) {
            if (
                typeof entry.preview !== 'string' ||
                unicodeCodePointLength(entry.preview) > NOTEBOOK_VARIABLE_LIMITS.maxPreviewLength ||
                VARIABLE_NAME_CONTROL_PATTERN.test(entry.preview)
            ) {
                return invalid();
            }
            variable.preview = entry.preview;
        }
        variables.push(variable);
    }
    if (
        typeof raw.totalCount !== 'number' ||
        !Number.isSafeInteger(raw.totalCount) ||
        raw.totalCount < variables.length ||
        typeof raw.truncated !== 'boolean' ||
        typeof raw.snapshotSequence !== 'number' ||
        !Number.isSafeInteger(raw.snapshotSequence) ||
        raw.snapshotSequence < 1
    ) {
        return invalid();
    }
    if (raw.truncated !== true && raw.totalCount !== variables.length) {
        return invalid();
    }
    if (Buffer.byteLength(JSON.stringify(variables), 'utf8') > NOTEBOOK_VARIABLE_LIMITS.maxResponseBytes) {
        return invalid();
    }
    return {
        ok: true,
        data: {
            variables,
            totalCount: raw.totalCount,
            truncated: raw.truncated,
            snapshotSequence: raw.snapshotSequence
        }
    };
}

function finiteNumberOrNull(value: unknown): value is number | null {
    return value === null || (typeof value === 'number' && Number.isFinite(value));
}

function parseInspectVariableDetail(raw: unknown): InspectedVariableDetail | undefined {
    if (!isRecord(raw)) {
        return undefined;
    }
    const name = raw.name;
    const kind = raw.kind;
    if (
        typeof name !== 'string' ||
        name.length === 0 ||
        unicodeCodePointLength(name) > NOTEBOOK_VARIABLE_LIMITS.maxNameLength ||
        VARIABLE_NAME_CONTROL_PATTERN.test(name) ||
        (kind !== 'value' && kind !== 'array' && kind !== 'table' && kind !== 'summary' && kind !== 'missing')
    ) {
        return undefined;
    }
    if (kind === 'missing') {
        return { name, kind };
    }
    const detail: InspectedVariableDetail = { name, kind };
    if (raw.typeName !== undefined) {
        if (
            typeof raw.typeName !== 'string' ||
            raw.typeName.length === 0 ||
            unicodeCodePointLength(raw.typeName) > NOTEBOOK_VARIABLE_LIMITS.maxTypeNameLength ||
            VARIABLE_NAME_CONTROL_PATTERN.test(raw.typeName)
        ) {
            return undefined;
        }
        detail.typeName = raw.typeName;
    }
    if (kind === 'value' || kind === 'summary') {
        if (typeof raw.text !== 'string' || unicodeCodePointLength(raw.text) > NOTEBOOK_VARIABLE_LIMITS.maxDetailTextLength) {
            return undefined;
        }
        detail.text = raw.text;
        detail.truncated = raw.truncated === true;
        return detail;
    }
    if (kind === 'array') {
        if (
            !Array.isArray(raw.shape) ||
            raw.shape.length === 0 ||
            raw.shape.length > 8 ||
            raw.shape.some((dim) => !asInteger(dim) && dim !== 0) ||
            raw.shape.some((dim) => typeof dim !== 'number' || !Number.isInteger(dim) || dim < 0 || dim > 1_000_000_000)
        ) {
            return undefined;
        }
        detail.shape = raw.shape as number[];
        if (raw.dtype !== undefined) {
            if (typeof raw.dtype !== 'string' || raw.dtype.length === 0 || unicodeCodePointLength(raw.dtype) > 64) {
                return undefined;
            }
            detail.dtype = raw.dtype;
        }
        if (raw.values !== undefined) {
            if (
                !Array.isArray(raw.values) ||
                raw.values.length > NOTEBOOK_VARIABLE_LIMITS.maxArrayValues ||
                !raw.values.every(finiteNumberOrNull)
            ) {
                return undefined;
            }
            detail.values = raw.values as Array<number | null>;
        }
        if (raw.grid !== undefined) {
            if (
                !Array.isArray(raw.grid) ||
                raw.grid.length > NOTEBOOK_VARIABLE_LIMITS.maxArraySide ||
                !raw.grid.every(
                    (row) => Array.isArray(row) && row.length <= NOTEBOOK_VARIABLE_LIMITS.maxArraySide && row.every(finiteNumberOrNull)
                )
            ) {
                return undefined;
            }
            detail.grid = raw.grid as Array<Array<number | null>>;
        }
        detail.truncated = raw.truncated === true;
        return detail;
    }
    if (kind === 'table') {
        if (
            !Array.isArray(raw.columns) ||
            raw.columns.length > NOTEBOOK_VARIABLE_LIMITS.maxTableColumns * 2 ||
            !Array.isArray(raw.rows) ||
            raw.rows.length > NOTEBOOK_VARIABLE_LIMITS.maxTableRows * 2 ||
            raw.rows.some(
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
            !asInteger(raw.totalRows) ||
            !asInteger(raw.totalColumns) ||
            (raw.totalRows as number) > 1_000_000_000 ||
            (raw.totalColumns as number) > 1_000_000
        ) {
            return undefined;
        }
        const columns: string[] = [];
        for (const column of raw.columns) {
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
        detail.columns = columns;
        detail.rows = raw.rows as Array<Array<string | number | boolean | null>>;
        detail.totalRows = raw.totalRows as number;
        detail.totalColumns = raw.totalColumns as number;
        detail.truncated = raw.truncated === true;
        return detail;
    }
    return undefined;
}

interface PendingStart {
    resolve: (outcome: { ok: true } | { ok: false; error: NotebookError }) => void;
    timer: NodeJS.Timeout;
}

interface PendingCommandResult {
    ok: boolean;
    error?: NotebookError;
    variables?: InspectedVariable[];
    totalCount?: number;
    truncated?: boolean;
    snapshotSequence?: number;
    detail?: InspectedVariableDetail;
}

interface PendingCommand {
    command: 'interrupt' | 'restart' | 'shutdown' | 'inspectVariables' | 'widgetUpdate';
    expectedGeneration: number;
    timer: NodeJS.Timeout;
    resolve: (result: PendingCommandResult) => void;
}

interface ActiveBatch {
    runId: string;
    generation: number;
    cells: ExecuteCellRequest[];
    stopOnError: boolean;
    currentCellHandle?: number;
    finishedCells: Set<number>;
    cellBytes: Map<number, number>;
    truncationNotified: Set<number>;
    resolve: (result: ExecuteBatchResult) => void;
    settled: boolean;
}

interface RestartState {
    nextGeneration: number;
    readySeen: boolean;
    requestId?: string;
}

interface SessionRecord {
    sessionId: string;
    ownerId: string;
    document: DocumentRef;
    target: PythonTargetRef;
    targetId: string;
    targetRevision: string;
    cwd: string;
    workspaceRoot?: string;
    generation: number;
    status: SessionStatus;
    sequence: number;
    listeners: Set<NotebookEventEmitter>;
    child?: ChildProcess;
    runtimeRoot: string;
    runtimeCleaned: boolean;
    decoder: FrameDecoder;
    ready: boolean;
    exited: boolean;
    exitPromise: Promise<void>;
    resolveExit: () => void;
    finalizing: boolean;
    shuttingDown: boolean;
    restarting?: RestartState;
    pendingStart?: PendingStart;
    pendingCommands: Map<string, PendingCommand>;
    pendingInputs: Map<string, { runId: string; cellHandle: number }>;
    activeBatch?: ActiveBatch;
    batchChain: Promise<void>;
    queuedBatches: number;
    shutdownPromise?: Promise<SessionActionResult>;
    pythonVersion?: string;
    terminalError?: NotebookError;
    stderrTail: string;
    trusted: boolean;
    widgetSupported: boolean;
    widgetsEnabled: boolean;
    widgetsRevoked: boolean;
    widgets: Map<string, LiveWidgetState>;
    widgetSequence: number;
    widgetRate: number[];
    widgetBusy: boolean;
}

const SUPERVISOR_WIDGET_MODELS = new Set(['IntSliderModel', 'FloatSliderModel', 'CheckboxModel', 'DropdownModel', 'ButtonModel']);
const SUPERVISOR_WIDGET_CONTROL_PATTERN = /[\u0000-\u001f\u007f]/;

function supervisorWidgetText(value: unknown, maxLength: number): string | undefined {
    if (typeof value !== 'string' || value.length === 0 || value.length > maxLength || SUPERVISOR_WIDGET_CONTROL_PATTERN.test(value)) {
        return undefined;
    }
    return value;
}

function parseSupervisorLiveWidgetState(raw: unknown): LiveWidgetState | undefined {
    if (!isRecord(raw)) {
        return undefined;
    }
    const commId = supervisorWidgetText(raw.commId, NOTEBOOK_WIDGET_LIMITS.maxStringLength);
    const modelId = supervisorWidgetText(raw.modelId, NOTEBOOK_WIDGET_LIMITS.maxStringLength);
    const moduleName = raw.module;
    const modelName = raw.modelName;
    const description =
        typeof raw.description === 'string' ? raw.description.slice(0, NOTEBOOK_WIDGET_LIMITS.maxDescriptionLength) : undefined;
    const disabled = raw.disabled === true;
    const revision = raw.revision;
    const origin = isRecord(raw.origin) ? raw.origin : undefined;
    const runId = origin ? supervisorWidgetText(origin.runId, 200) : undefined;
    const cellHandle = origin?.cellHandle;
    if (
        !commId ||
        !modelId ||
        moduleName !== '@jupyter-widgets/controls' ||
        typeof modelName !== 'string' ||
        !SUPERVISOR_WIDGET_MODELS.has(modelName) ||
        description === undefined ||
        typeof revision !== 'number' ||
        !Number.isSafeInteger(revision) ||
        revision < 0 ||
        !origin ||
        !runId ||
        typeof cellHandle !== 'number' ||
        !Number.isSafeInteger(cellHandle) ||
        cellHandle < 0
    ) {
        return undefined;
    }
    const moduleVersion = raw.moduleVersion === undefined ? undefined : supervisorWidgetText(raw.moduleVersion, 40);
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
        revision,
        origin: { runId, cellHandle }
    };
    if (modelName === 'IntSliderModel' || modelName === 'FloatSliderModel') {
        const value = raw.value;
        const min = raw.min;
        const max = raw.max;
        const step = raw.step;
        if (
            typeof value !== 'number' ||
            typeof min !== 'number' ||
            typeof max !== 'number' ||
            typeof step !== 'number' ||
            !Number.isFinite(value) ||
            !Number.isFinite(min) ||
            !Number.isFinite(max) ||
            !Number.isFinite(step) ||
            min > max ||
            step <= 0 ||
            value < min ||
            value > max
        ) {
            return undefined;
        }
        if (
            modelName === 'IntSliderModel' &&
            (!Number.isSafeInteger(value) || !Number.isSafeInteger(min) || !Number.isSafeInteger(max) || !Number.isSafeInteger(step))
        ) {
            return undefined;
        }
        return { ...base, kind: 'slider', numericKind: modelName === 'IntSliderModel' ? 'integer' : 'float', value, min, max, step };
    }
    if (modelName === 'CheckboxModel') {
        return typeof raw.value === 'boolean' ? { ...base, kind: 'checkbox', value: raw.value } : undefined;
    }
    if (modelName === 'DropdownModel') {
        if (!Array.isArray(raw.options) || raw.options.length === 0 || raw.options.length > NOTEBOOK_WIDGET_LIMITS.maxChoicesPerControl) {
            return undefined;
        }
        const options: Array<{ label: string; value: string | number | boolean }> = [];
        for (const option of raw.options) {
            if (
                !isRecord(option) ||
                typeof option.label !== 'string' ||
                option.label.length > NOTEBOOK_WIDGET_LIMITS.maxOptionLabelLength
            ) {
                return undefined;
            }
            const value = option.value;
            if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
                return undefined;
            }
            if (
                (typeof value === 'number' && !Number.isFinite(value)) ||
                (typeof value === 'string' && value.length > NOTEBOOK_WIDGET_LIMITS.maxStringLength)
            ) {
                return undefined;
            }
            options.push({ label: option.label, value });
        }
        const value = raw.value;
        if (raw.value !== undefined && typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
            return undefined;
        }
        const selectedIndex = raw.selectedIndex;
        if (
            typeof selectedIndex !== 'number' ||
            !Number.isInteger(selectedIndex) ||
            selectedIndex < -1 ||
            selectedIndex >= options.length
        ) {
            return undefined;
        }
        return {
            ...base,
            kind: 'dropdown',
            options,
            ...(value !== undefined ? { value: value as string | number | boolean } : {}),
            selectedIndex
        };
    }
    if (modelName === 'ButtonModel') {
        return { ...base, kind: 'button' };
    }
    return undefined;
}

function validateSupervisorWidgetIntent(
    state: LiveWidgetState,
    intent: LiveWidgetIntent | unknown
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
    if (!isRecord(intent) || typeof intent.kind !== 'string') {
        return { ok: false, reason: 'Widget change intent is malformed.' };
    }
    if (state.kind === 'slider') {
        if (intent.kind !== 'set-number' || typeof intent.value !== 'number' || !Number.isFinite(intent.value)) {
            return { ok: false, reason: 'Slider accepts only a finite numeric value.' };
        }
        const value = intent.value;
        if (value < state.min || value > state.max) {
            return { ok: false, reason: 'Slider value is outside the current bounds.' };
        }
        if (state.numericKind === 'integer' && !Number.isSafeInteger(value)) {
            return { ok: false, reason: 'Integer slider value must be a safe integer.' };
        }
        const steps = (value - state.min) / state.step;
        const tolerance = state.numericKind === 'integer' ? 0 : 1e-6;
        if (Math.abs(steps - Math.round(steps)) > tolerance) {
            return { ok: false, reason: 'Slider value does not match the step grid.' };
        }
        return { ok: true };
    }
    if (state.kind === 'checkbox') {
        return intent.kind === 'set-boolean' && typeof intent.value === 'boolean'
            ? { ok: true }
            : { ok: false, reason: 'Checkbox accepts only a boolean value.' };
    }
    if (state.kind === 'dropdown') {
        return intent.kind === 'select-option' &&
            typeof intent.index === 'number' &&
            Number.isInteger(intent.index) &&
            intent.index >= 0 &&
            intent.index < state.options.length
            ? { ok: true }
            : { ok: false, reason: 'Dropdown selection index is invalid.' };
    }
    if (state.kind === 'button') {
        return intent.kind === 'click' ? { ok: true } : { ok: false, reason: 'Button accepts only an explicit click intent.' };
    }
    return { ok: false, reason: 'Unsupported widget model.' };
}

@injectable()
export class NotebookSessionSupervisor {
    private readonly options: NotebookSessionSupervisorOptions;
    private readonly sessions = new Map<string, SessionRecord>();
    private readonly documentSessions = new Map<string, string>();

    constructor() {
        this.options = {
            helperPath:
                resolvePythonScript({ packageName: 'nuke-notebook', scriptName: 'notebook_helper.py' }) ??
                path.resolve(__dirname, '../../python/notebook_helper.py'),
            spawn: nodeSpawn,
            executableSelection: (target: PythonTargetResolution) => target.launch?.executable ?? '',
            maxSessionsTotal: NOTEBOOK_LIMITS.maxSessionsTotal,
            maxSessionsPerOwner: NOTEBOOK_LIMITS.maxSessionsPerOwner,
            startupTimeoutMs: NOTEBOOK_LIMITS.startupTimeoutMs,
            interruptAckMs: NOTEBOOK_LIMITS.interruptAckMs,
            shutdownGraceMs: NOTEBOOK_LIMITS.shutdownGraceMs,
            variableInspectTimeoutMs: NOTEBOOK_VARIABLE_LIMITS.inspectTimeoutMs + 500,
            env: {}
        };
    }

    /** Apply partial configuration; intended for wiring/testing before sessions start. */
    configure(options: Partial<NotebookSessionSupervisorOptions>): void {
        for (const key of Object.keys(options) as (keyof NotebookSessionSupervisorOptions)[]) {
            const value = options[key];
            if (value !== undefined) {
                (this.options as unknown as Record<string, unknown>)[key] = value;
            }
        }
    }

    /** Whether the configured helper script exists on disk (no process is spawned). */
    isHelperAvailable(): boolean {
        try {
            return fs.statSync(this.options.helperPath).isFile();
        } catch {
            return false;
        }
    }

    /** Configured helper script path. */
    getHelperPath(): string {
        return this.options.helperPath;
    }

    async startSession(ownerId: string, request: NotebookSessionStartRequest, emit: NotebookEventEmitter): Promise<StartSessionResult> {
        if (typeof ownerId !== 'string' || !ownerId) {
            return { ok: false, error: createNotebookError('denied', 'Notebook session owner is missing.') };
        }
        if (!request || request.workspaceTrusted !== true) {
            return { ok: false, error: createNotebookError('denied', 'Notebook execution requires a trusted workspace.') };
        }
        if (request.resolution?.error === 'staleTarget' || request.resolution?.error === 'unavailableTarget') {
            return {
                ok: false,
                error: createNotebookError(request.resolution.error, DEFAULT_MESSAGES[request.resolution.error])
            };
        }
        if (!isDocumentRef(request.document)) {
            return { ok: false, error: createNotebookError('staleDocument', 'Notebook document reference is invalid.') };
        }
        if (!isString(request.targetId, 512) || !isString(request.targetRevision, 512)) {
            return { ok: false, error: createNotebookError('staleTarget') };
        }
        const targetSource = request.target ?? request.resolution?.target;
        if (targetSource && (targetSource.id !== request.targetId || targetSource.revision !== request.targetRevision)) {
            return { ok: false, error: createNotebookError('staleTarget') };
        }
        const target: PythonTargetRef = targetSource
            ? sanitizeTargetRef(targetSource)
            : {
                  id: request.targetId,
                  kind: 'system',
                  displayName: 'Python',
                  revision: request.targetRevision
              };
        const executable = this.resolveExecutable(request);
        if (!executable) {
            return { ok: false, error: createNotebookError('unavailableTarget') };
        }
        if (typeof request.cwd !== 'string' || !request.cwd || !path.isAbsolute(request.cwd)) {
            return { ok: false, error: createNotebookError('denied', 'Notebook working directory must be an absolute path.') };
        }
        const cwd = path.resolve(request.cwd);
        if (request.workspaceRoot) {
            const root = path.resolve(request.workspaceRoot);
            const relative = path.relative(root, cwd);
            if (path.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${path.sep}`)) {
                return { ok: false, error: createNotebookError('denied', 'Notebook working directory is outside the trusted workspace.') };
            }
        }
        if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
            return { ok: false, error: createNotebookError('unsupported', 'Notebook working directory is unavailable.') };
        }

        const document: DocumentRef = {
            workspaceId: request.document.workspaceId,
            uri: request.document.uri,
            modelId: request.document.modelId,
            revision: request.document.revision
        };
        const docKey = this.documentKey(ownerId, document);
        const existingId = this.documentSessions.get(docKey);
        if (existingId) {
            const existing = this.sessions.get(existingId);
            if (existing && !existing.finalizing && !existing.shuttingDown) {
                if (
                    existing.targetId === request.targetId &&
                    existing.targetRevision === request.targetRevision &&
                    existing.cwd === cwd &&
                    existing.document.revision === document.revision
                ) {
                    existing.listeners.add(emit);
                    return {
                        ok: true,
                        session: { sessionId: existing.sessionId, generation: existing.generation },
                        target: sanitizeTargetRef(existing.target)
                    };
                }
                return {
                    ok: false,
                    error: createNotebookError(
                        'busy',
                        `Notebook session ${existing.sessionId} is already running for this document with different parameters.`,
                        { retryable: true, terminal: false }
                    )
                };
            }
            if (!existing) {
                this.documentSessions.delete(docKey);
            }
        }

        const ownerSessions = [...this.sessions.values()].filter((record) => record.ownerId === ownerId);
        if (ownerSessions.length >= this.options.maxSessionsPerOwner) {
            const active = ownerSessions
                .slice(0, 2)
                .map((record) => record.sessionId)
                .join(', ');
            return {
                ok: false,
                error: createNotebookError(
                    'busy',
                    `Notebook session limit reached for this client (${this.options.maxSessionsPerOwner} active sessions; active: ${active}); shut down an existing session first.`,
                    { retryable: true, terminal: false }
                )
            };
        }
        if (this.sessions.size >= this.options.maxSessionsTotal) {
            const active = [...this.sessions.values()]
                .slice(0, 2)
                .map((record) => record.sessionId)
                .join(', ');
            return {
                ok: false,
                error: createNotebookError(
                    'busy',
                    `Notebook server session limit reached (${this.options.maxSessionsTotal} active sessions; active: ${active}); try again later.`,
                    { retryable: true, terminal: false }
                )
            };
        }

        let runtimeRoot: string;
        try {
            runtimeRoot = this.createRuntimeDir();
        } catch {
            return {
                ok: false,
                error: createNotebookError('setupRequired', 'Notebook runtime directory could not be created.', {
                    retryable: true,
                    terminal: false
                })
            };
        }

        let resolveExit!: () => void;
        const exitPromise = new Promise<void>((resolve) => {
            resolveExit = resolve;
        });
        const sessionId = randomUUID();
        const record: SessionRecord = {
            sessionId,
            ownerId,
            document,
            target,
            targetId: request.targetId,
            targetRevision: request.targetRevision,
            cwd,
            workspaceRoot: request.workspaceRoot,
            generation: 1,
            status: 'starting',
            sequence: 0,
            listeners: new Set([emit]),
            runtimeRoot,
            runtimeCleaned: false,
            decoder: new FrameDecoder(),
            ready: false,
            exited: false,
            exitPromise,
            resolveExit,
            finalizing: false,
            shuttingDown: false,
            pendingCommands: new Map(),
            pendingInputs: new Map(),
            batchChain: Promise.resolve(),
            queuedBatches: 0,
            stderrTail: '',
            trusted: request.workspaceTrusted === true,
            widgetSupported: false,
            widgetsEnabled: false,
            widgetsRevoked: false,
            widgets: new Map(),
            widgetSequence: 0,
            widgetRate: [],
            widgetBusy: false
        };
        this.sessions.set(sessionId, record);
        this.documentSessions.set(docKey, sessionId);
        this.emitStatus(record, 'starting');

        const env = this.buildEnvironment(request.environment);
        const args = ['-I', this.options.helperPath, '--cwd', cwd, '--runtime-root', runtimeRoot];
        const spawnOptions: SpawnOptions = {
            cwd,
            env,
            shell: false,
            detached: process.platform !== 'win32',
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true
        };
        let child: ChildProcess;
        try {
            child = this.options.spawn(executable, args, spawnOptions);
        } catch {
            const error = createNotebookError('unavailableTarget', 'Python target could not be started.');
            await this.finishStartupFailure(record, error);
            return { ok: false, error };
        }
        this.attachChild(record, child);

        const outcome = await new Promise<{ ok: true } | { ok: false; error: NotebookError }>((resolve) => {
            const timer = setTimeout(
                () => {
                    const error = createNotebookError('timeout', 'Notebook helper did not become ready in time.', {
                        retryable: true,
                        terminal: true
                    });
                    this.resolvePendingStart(record, { ok: false, error });
                },
                Math.max(1, this.options.startupTimeoutMs)
            );
            record.pendingStart = { resolve, timer };
            const startFrame = {
                type: 'start',
                cwd,
                targetId: request.targetId,
                targetRevision: request.targetRevision,
                generation: 1
            };
            if (!this.sendFrame(record, startFrame)) {
                const error = createNotebookError('unavailableTarget', 'Python target could not be started.');
                this.resolvePendingStart(record, { ok: false, error });
            }
        });
        if (!outcome.ok) {
            await this.finishStartupFailure(record, outcome.error);
            return { ok: false, error: outcome.error };
        }
        return {
            ok: true,
            session: { sessionId, generation: record.generation },
            target: sanitizeTargetRef(record.target)
        };
    }

    async executeBatch(ownerId: string, request: ExecuteBatchRequest): Promise<ExecuteBatchResult> {
        const runId = typeof request?.runId === 'string' ? request.runId : '';
        const record = request?.session ? this.sessions.get(request.session.sessionId) : undefined;
        if (!record) {
            return { ok: false, runId, error: createNotebookError('staleDocument', 'Notebook session is no longer active.') };
        }
        if (record.ownerId !== ownerId) {
            return { ok: false, runId, error: createNotebookError('denied', 'Notebook session is not owned by this client.') };
        }
        if (!this.acceptDocumentRevision(record, request.document) || request.session.generation !== record.generation) {
            return { ok: false, runId, error: createNotebookError('staleDocument', 'Notebook document or session generation is stale.') };
        }
        if (record.finalizing || record.shuttingDown || record.status === 'stopped' || record.status === 'failed') {
            return { ok: false, runId, error: createNotebookError('staleDocument', 'Notebook session is no longer active.') };
        }
        if (
            record.status === 'starting' ||
            record.status === 'restarting' ||
            record.status === 'interrupting' ||
            record.status === 'shuttingDown'
        ) {
            return {
                ok: false,
                runId,
                error: createNotebookError('busy', 'Notebook session is not ready for execution.', { retryable: true, terminal: false })
            };
        }
        if (!isString(runId, 200)) {
            return { ok: false, runId, error: createNotebookError('unsupported', 'Notebook batch is missing a valid run id.') };
        }
        const validation = this.validateCells(request.cells);
        if (validation.error) {
            return { ok: false, runId, error: validation.error };
        }
        if (this.pendingInspection(record)) {
            return {
                ok: false,
                runId,
                error: createNotebookError('busy', 'Notebook kernel is inspecting variables.', {
                    retryable: true,
                    terminal: false
                })
            };
        }
        const stopOnError = request.stopOnError !== false;
        const expectedGeneration = record.generation;
        const sanitizedRequest: ExecuteBatchRequest = {
            session: { sessionId: request.session.sessionId, generation: request.session.generation },
            document: { ...record.document },
            runId,
            cells: validation.cells,
            stopOnError
        };
        record.queuedBatches += 1;
        const task = record.batchChain.then(() => this.runBatch(record, ownerId, sanitizedRequest, expectedGeneration));
        record.batchChain = task.then(
            () => undefined,
            () => undefined
        );
        return task;
    }

    async inputReply(ownerId: string, request: NotebookInputReplyRequest): Promise<SessionActionResult> {
        const resolved = this.resolveActionSession(ownerId, request);
        if (resolved.error) {
            return { ok: false, error: resolved.error };
        }
        const record = resolved.record;
        if (record.finalizing || record.shuttingDown || record.status === 'stopped' || record.status === 'failed') {
            return { ok: false, error: createNotebookError('staleDocument', 'Notebook session is no longer active.') };
        }
        const inputId = typeof request?.inputId === 'string' ? request.inputId : '';
        if (!isString(inputId, 200)) {
            return { ok: false, error: createNotebookError('unsupported', 'Notebook input reply is missing a valid request id.') };
        }
        if (!record.pendingInputs.has(inputId)) {
            return { ok: false, error: createNotebookError('staleDocument', 'Interactive input request is no longer active.') };
        }
        const cancelled = request.cancelled === true;
        const value = request.value;
        if (!cancelled) {
            if (typeof value !== 'string') {
                return { ok: false, error: createNotebookError('unsupported', 'Notebook input reply requires a text value.') };
            }
            if (Buffer.byteLength(value, 'utf8') > NOTEBOOK_LIMITS.maxInputBytes) {
                return { ok: false, error: createNotebookError('unsupported', 'Notebook input exceeds the 64 KiB limit.') };
            }
        }
        const sent = this.sendFrame(record, {
            type: 'inputReply',
            inputId,
            value: cancelled ? '' : value,
            cancelled,
            generation: record.generation
        });
        if (!sent) {
            return {
                ok: false,
                error: record.terminalError ?? createNotebookError('transportLost', 'Notebook helper connection is lost.')
            };
        }
        record.pendingInputs.delete(inputId);
        return { ok: true };
    }

    async inspectVariables(ownerId: string, request: InspectVariablesRequest): Promise<InspectVariablesResult> {
        const schemaVersion = request && typeof request.schemaVersion === 'number' ? request.schemaVersion : NUKE_NOTEBOOK_SCHEMA_VERSION;
        const failure = (error: NotebookError, generation?: number): InspectVariablesResult => ({
            schemaVersion,
            ok: false,
            ...(generation !== undefined ? { generation } : {}),
            error
        });
        if (!request || request.schemaVersion !== NUKE_NOTEBOOK_SCHEMA_VERSION) {
            return failure(createNotebookError('unsupported', 'Unsupported variable inspection protocol version.'));
        }
        const record = request.session ? this.sessions.get(request.session.sessionId) : undefined;
        if (!record) {
            return failure(createNotebookError('staleDocument', 'Notebook session is no longer active.'));
        }
        if (record.ownerId !== ownerId) {
            return failure(createNotebookError('denied', 'Notebook session is not owned by this client.'), record.generation);
        }
        if (
            !isRecord(request.document) ||
            !request.session ||
            request.session.generation !== record.generation ||
            !this.acceptDocumentRevision(record, request.document)
        ) {
            return failure(createNotebookError('staleDocument', 'Notebook document or session generation is stale.'), record.generation);
        }
        if (record.finalizing || record.shuttingDown || record.status === 'stopped' || record.status === 'failed') {
            return failure(createNotebookError('staleDocument', 'Notebook session is no longer active.'), record.generation);
        }
        if (!record.ready || record.status !== 'ready' || record.activeBatch || record.queuedBatches > 0 || record.widgetBusy) {
            return failure(
                createNotebookError('busy', 'Notebook kernel is not idle.', { retryable: true, terminal: false }),
                record.generation
            );
        }
        if (this.pendingInspection(record)) {
            return failure(
                createNotebookError('busy', 'Variable inspection is already in progress.', {
                    retryable: true,
                    terminal: false
                }),
                record.generation
            );
        }
        const variableName = request.variableName;
        if (
            variableName !== undefined &&
            (typeof variableName !== 'string' ||
                variableName.length === 0 ||
                unicodeCodePointLength(variableName) > NOTEBOOK_VARIABLE_LIMITS.maxNameLength ||
                VARIABLE_NAME_CONTROL_PATTERN.test(variableName))
        ) {
            return failure(createNotebookError('unsupported', 'Notebook variable detail request is invalid.'), record.generation);
        }
        const expectedGeneration = record.generation;
        const outcome = await this.awaitCommand(
            record,
            'inspectVariables',
            expectedGeneration,
            this.options.variableInspectTimeoutMs,
            randomUUID(),
            variableName !== undefined ? { variableName } : undefined
        );
        if (!outcome.ok) {
            return failure(outcome.error ?? createNotebookError('timeout', 'Variable inspection failed.'), expectedGeneration);
        }
        if (variableName !== undefined) {
            if (outcome.detail === undefined || outcome.snapshotSequence === undefined) {
                return failure(
                    createNotebookError('unsupported', 'Notebook kernel returned an invalid variable detail.'),
                    expectedGeneration
                );
            }
            if (outcome.detail.kind === 'missing') {
                return failure(
                    createNotebookError('staleDocument', 'The selected variable is no longer available. Refresh the snapshot.'),
                    expectedGeneration
                );
            }
            if (outcome.detail.name !== variableName) {
                return failure(
                    createNotebookError('staleDocument', 'Variable detail did not match the selected variable.'),
                    expectedGeneration
                );
            }
            return {
                schemaVersion: NUKE_NOTEBOOK_SCHEMA_VERSION,
                ok: true,
                detail: outcome.detail,
                snapshotSequence: outcome.snapshotSequence,
                generation: expectedGeneration
            };
        }
        if (
            outcome.variables === undefined ||
            outcome.totalCount === undefined ||
            outcome.truncated === undefined ||
            outcome.snapshotSequence === undefined
        ) {
            return failure(createNotebookError('unsupported', 'Notebook kernel returned an invalid variable summary.'), expectedGeneration);
        }
        return {
            schemaVersion: NUKE_NOTEBOOK_SCHEMA_VERSION,
            ok: true,
            variables: outcome.variables,
            totalCount: outcome.totalCount,
            truncated: outcome.truncated,
            snapshotSequence: outcome.snapshotSequence,
            generation: expectedGeneration
        };
    }

    async interrupt(ownerId: string, request: SessionActionRequest): Promise<SessionActionResult> {
        const resolved = this.resolveActionSession(ownerId, request);
        if (resolved.error) {
            return { ok: false, error: resolved.error };
        }
        const record = resolved.record;
        if (record.finalizing || record.shuttingDown || record.status === 'stopped' || record.status === 'failed') {
            return { ok: false, error: createNotebookError('staleDocument', 'Notebook session is no longer active.') };
        }
        if (record.status === 'starting' || record.status === 'restarting' || record.status === 'shuttingDown') {
            return {
                ok: false,
                error: createNotebookError('busy', 'Notebook session is not ready.', { retryable: true, terminal: false })
            };
        }
        const wasBusy = Boolean(record.activeBatch);
        if (wasBusy && record.status !== 'interrupting') {
            this.setStatusAndEmit(record, 'interrupting');
        }
        const result = await this.awaitCommand(record, 'interrupt', record.generation, this.options.interruptAckMs);
        if (!result.ok) {
            return {
                ok: false,
                error: result.error ?? createNotebookError('timeout', 'Notebook kernel interrupt was not acknowledged in time.')
            };
        }
        return { ok: true };
    }

    async restart(ownerId: string, request: SessionActionRequest): Promise<RestartSessionResult> {
        const resolved = this.resolveActionSession(ownerId, request);
        if (resolved.error) {
            return { ok: false, error: resolved.error };
        }
        const record = resolved.record;
        if (record.finalizing || record.shuttingDown || record.status === 'stopped' || record.status === 'failed') {
            return { ok: false, error: createNotebookError('staleDocument', 'Notebook session is no longer active.') };
        }
        if (record.status === 'starting') {
            return {
                ok: false,
                error: createNotebookError('busy', 'Notebook session is still starting.', { retryable: true, terminal: false })
            };
        }
        if (record.restarting) {
            return {
                ok: false,
                error: createNotebookError('busy', 'Notebook session is already restarting.', { retryable: true, terminal: false })
            };
        }
        const cancelError = createNotebookError('interrupted', 'Notebook session was restarted.', {
            retryable: true,
            terminal: false
        });
        const pendingInspection = this.pendingInspection(record);
        if (pendingInspection) {
            this.resolvePendingCommand(record, pendingInspection, { ok: false, error: cancelError }, record.generation);
        }
        this.failActiveBatch(record, cancelError, { cellStatus: 'interrupted', batchStatus: 'cancelled' });
        const nextGeneration = record.generation + 1;
        const requestId = randomUUID();
        record.generation = nextGeneration;
        record.widgets.clear();
        record.widgetsEnabled = false;
        record.widgetSupported = false;
        record.widgetSequence = 0;
        record.widgetRate = [];
        record.widgetBusy = false;
        record.restarting = { nextGeneration, readySeen: false, requestId };
        this.setStatusAndEmit(record, 'restarting');
        const result = await this.awaitCommand(record, 'restart', nextGeneration, this.options.startupTimeoutMs, requestId);
        record.restarting = undefined;
        if (!result.ok) {
            const error =
                result.error ??
                createNotebookError('timeout', 'Notebook kernel did not restart in time.', { retryable: true, terminal: true });
            await this.handleUnexpectedSessionFailure(record, error, true);
            return { ok: false, error };
        }
        if (record.finalizing) {
            return { ok: false, error: record.terminalError ?? createNotebookError('transportLost') };
        }
        this.setStatusAndEmit(record, 'ready');
        return { ok: true, generation: nextGeneration };
    }

    async shutdown(ownerId: string, request: SessionActionRequest): Promise<SessionActionResult> {
        const resolved = this.resolveActionSession(ownerId, request);
        if (resolved.error) {
            return { ok: false, error: resolved.error };
        }
        const record = resolved.record;
        if (record.shutdownPromise) {
            return record.shutdownPromise;
        }
        if (record.finalizing) {
            return { ok: false, error: createNotebookError('staleDocument', 'Notebook session is no longer active.') };
        }
        return this.shutdownRecord(record);
    }

    async disposeOwner(ownerId: string): Promise<void> {
        const records = [...this.sessions.values()].filter((record) => record.ownerId === ownerId);
        await Promise.all(records.map((record) => this.shutdownRecord(record)));
    }

    async shutdownAll(): Promise<void> {
        const records = [...this.sessions.values()];
        await Promise.all(records.map((record) => this.shutdownRecord(record)));
    }

    // ------------------------------------------------------------------
    // Session lifecycle / child plumbing
    // ------------------------------------------------------------------

    private resolveExecutable(request: NotebookSessionStartRequest): string | undefined {
        if (request.resolution) {
            const selected = this.options.executableSelection(request.resolution);
            if (typeof selected === 'string' && selected.trim()) {
                return selected;
            }
        }
        if (typeof request.executable === 'string' && request.executable.trim()) {
            return request.executable;
        }
        return undefined;
    }

    private createRuntimeDir(): string {
        let dir: string;
        if (this.options.runtimeRoot) {
            fs.mkdirSync(this.options.runtimeRoot, { recursive: true, mode: 0o700 });
            dir = fs.mkdtempSync(path.join(this.options.runtimeRoot, 'nb-'));
        } else {
            dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-notebook-'));
        }
        fs.chmodSync(dir, 0o700);
        return dir;
    }

    private buildEnvironment(targetEnvironment: Record<string, string>): NodeJS.ProcessEnv {
        const env: NodeJS.ProcessEnv = {};
        for (const [key, value] of Object.entries(this.options.env)) {
            if (typeof value === 'string') {
                env[key] = value;
            }
        }
        if (targetEnvironment && typeof targetEnvironment === 'object') {
            for (const [key, value] of Object.entries(targetEnvironment)) {
                if (typeof value === 'string') {
                    env[key] = value;
                }
            }
        }
        return env;
    }

    private attachChild(record: SessionRecord, child: ChildProcess): void {
        record.child = child;
        child.stdout?.on('data', (chunk: Buffer | string) => {
            this.onHelperStdout(record, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        child.stdout?.on('error', () => {
            this.handleTransportLoss(record, createNotebookError('transportLost', 'Notebook helper output was lost.'));
        });
        child.stderr?.on('data', (chunk: Buffer | string) => {
            const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
            record.stderrTail = (record.stderrTail + text).slice(-2048);
        });
        child.stdin?.on('error', () => {
            this.handleTransportLoss(record, createNotebookError('transportLost', 'Notebook helper connection was lost.'));
        });
        child.once('error', () => {
            if (record.exited) {
                return;
            }
            record.exited = true;
            record.resolveExit();
            if (record.finalizing || record.shuttingDown) {
                return;
            }
            if (record.pendingStart) {
                this.resolvePendingStart(record, {
                    ok: false,
                    error: createNotebookError('unavailableTarget', 'Python target could not be started.')
                });
                return;
            }
            if (!record.ready) {
                return;
            }
            void this.handleUnexpectedSessionFailure(
                record,
                createNotebookError('kernelExited', 'Notebook helper exited unexpectedly.'),
                false
            );
        });
        child.once('exit', () => {
            if (record.exited) {
                return;
            }
            record.exited = true;
            record.resolveExit();
            if (record.finalizing || record.shuttingDown) {
                return;
            }
            if (record.pendingStart) {
                this.resolvePendingStart(record, {
                    ok: false,
                    error: createNotebookError('unavailableTarget', 'Python target exited before the notebook helper became ready.')
                });
                return;
            }
            if (!record.ready) {
                return;
            }
            void this.handleUnexpectedSessionFailure(
                record,
                createNotebookError('kernelExited', 'Notebook kernel exited unexpectedly.'),
                false
            );
        });
    }

    private onHelperStdout(record: SessionRecord, chunk: Buffer): void {
        if (record.finalizing || record.shuttingDown) {
            return;
        }
        let frames: unknown[];
        try {
            frames = record.decoder.push(chunk);
        } catch {
            this.handleTransportLoss(record, createNotebookError('transportLost', 'Notebook helper sent invalid protocol data.'));
            return;
        }
        for (const frame of frames) {
            if (record.finalizing || record.shuttingDown) {
                break;
            }
            this.handleHelperFrame(record, frame);
        }
    }

    private handleTransportLoss(record: SessionRecord, error: NotebookError): void {
        if (record.finalizing || record.shuttingDown) {
            return;
        }
        if (record.pendingStart) {
            this.resolvePendingStart(record, { ok: false, error });
            return;
        }
        if (!record.ready) {
            return;
        }
        void this.handleUnexpectedSessionFailure(record, error, true);
    }

    private async handleUnexpectedSessionFailure(record: SessionRecord, error: NotebookError, terminate: boolean): Promise<void> {
        if (record.finalizing || record.shuttingDown) {
            return;
        }
        record.finalizing = true;
        record.terminalError = error;
        record.decoder.reset();
        this.failActiveBatch(record, error, { cellStatus: 'failed', batchStatus: 'error' });
        this.rejectPendingCommands(record, error);
        if (record.pendingStart) {
            this.resolvePendingStart(record, { ok: false, error });
        }
        if (terminate && !record.exited) {
            await this.terminateHelperProcess(record, Math.min(this.options.shutdownGraceMs, 1000));
        }
        this.cleanupRuntime(record);
        this.removeSession(record);
        this.emitStatus(record, 'failed', error);
    }

    private async finishStartupFailure(record: SessionRecord, error: NotebookError): Promise<void> {
        if (record.finalizing) {
            return;
        }
        record.finalizing = true;
        record.terminalError = error;
        record.decoder.reset();
        if (record.pendingStart) {
            clearTimeout(record.pendingStart.timer);
            record.pendingStart = undefined;
        }
        this.rejectPendingCommands(record, error);
        if (!record.exited && record.child) {
            await this.terminateHelperProcess(record, Math.min(this.options.shutdownGraceMs, 1000));
        }
        this.cleanupRuntime(record);
        this.removeSession(record);
        this.emitStatus(record, 'failed', error);
    }

    private async shutdownRecord(record: SessionRecord): Promise<SessionActionResult> {
        if (record.shutdownPromise) {
            return record.shutdownPromise;
        }
        record.shutdownPromise = this.performShutdown(record);
        return record.shutdownPromise;
    }

    private async performShutdown(record: SessionRecord): Promise<SessionActionResult> {
        record.shuttingDown = true;
        if (record.pendingStart) {
            const error = createNotebookError('interrupted', 'Notebook session was shut down.', {
                retryable: false,
                terminal: true
            });
            this.resolvePendingStart(record, { ok: false, error });
        }
        const cancelError = createNotebookError('interrupted', 'Notebook session was shut down.', {
            retryable: true,
            terminal: false
        });
        this.failActiveBatch(record, cancelError, { cellStatus: 'interrupted', batchStatus: 'cancelled' });
        this.rejectPendingCommands(
            record,
            createNotebookError('interrupted', 'Notebook session is shutting down.', { retryable: false, terminal: true })
        );
        if (record.status !== 'shuttingDown') {
            this.setStatusAndEmit(record, 'shuttingDown');
        }
        if (!record.exited && record.child) {
            this.sendFrame(record, { type: 'shutdown', requestId: randomUUID(), generation: record.generation });
        }
        record.finalizing = true;
        record.decoder.reset();
        let exited = record.exited;
        if (!exited && record.child) {
            exited = await this.waitForExit(record, this.options.shutdownGraceMs);
            if (!exited) {
                this.killProcessGroup(record, 'SIGTERM');
                const termWait = Math.max(50, Math.min(1000, Math.floor(this.options.shutdownGraceMs / 2)));
                exited = await this.waitForExit(record, termWait);
                if (!exited) {
                    this.killProcessGroup(record, 'SIGKILL');
                    await this.waitForExit(record, 1000);
                }
            }
        }
        this.cleanupRuntime(record);
        this.removeSession(record);
        this.emitStatus(record, 'stopped');
        return { ok: true };
    }

    private async terminateHelperProcess(record: SessionRecord, graceMs: number): Promise<void> {
        if (!record.child || record.exited) {
            return;
        }
        this.killProcessGroup(record, 'SIGTERM');
        const exited = await this.waitForExit(record, Math.max(1, graceMs));
        if (exited) {
            return;
        }
        this.killProcessGroup(record, 'SIGKILL');
        await this.waitForExit(record, 500);
    }

    private killProcessGroup(record: SessionRecord, signal: NodeJS.Signals): void {
        const child = record.child;
        if (!child || record.exited) {
            return;
        }
        if (process.platform !== 'win32' && typeof child.pid === 'number' && child.pid > 0) {
            try {
                process.kill(-child.pid, signal);
                return;
            } catch {
                // Fall back to signalling only the exact child process.
            }
        }
        try {
            child.kill(signal);
        } catch {
            // Process already gone.
        }
    }

    private waitForExit(record: SessionRecord, timeoutMs: number): Promise<boolean> {
        if (record.exited) {
            return Promise.resolve(true);
        }
        return new Promise<boolean>((resolve) => {
            let settled = false;
            const timer = setTimeout(
                () => {
                    if (!settled) {
                        settled = true;
                        resolve(false);
                    }
                },
                Math.max(1, timeoutMs)
            );
            record.exitPromise.then(() => {
                if (!settled) {
                    settled = true;
                    clearTimeout(timer);
                    resolve(true);
                }
            });
        });
    }

    private rejectPendingCommands(record: SessionRecord, error: NotebookError): void {
        const pending = [...record.pendingCommands.values()];
        record.pendingCommands.clear();
        for (const command of pending) {
            clearTimeout(command.timer);
            command.resolve({ ok: false, error });
        }
    }

    private resolvePendingStart(record: SessionRecord, outcome: { ok: true } | { ok: false; error: NotebookError }): void {
        const pending = record.pendingStart;
        if (!pending) {
            return;
        }
        record.pendingStart = undefined;
        clearTimeout(pending.timer);
        pending.resolve(outcome);
    }

    private cleanupRuntime(record: SessionRecord): void {
        if (record.runtimeCleaned) {
            return;
        }
        record.runtimeCleaned = true;
        try {
            fs.rmSync(record.runtimeRoot, { recursive: true, force: true });
        } catch {
            // Best effort cleanup; permissions/ownership were validated at creation.
        }
    }

    private removeSession(record: SessionRecord): void {
        if (this.sessions.get(record.sessionId) === record) {
            this.sessions.delete(record.sessionId);
        }
        const key = this.documentKey(record.ownerId, record.document);
        if (this.documentSessions.get(key) === record.sessionId) {
            this.documentSessions.delete(key);
        }
    }

    private documentKey(ownerId: string, document: DocumentRef): string {
        return `${ownerId}\u0000${document.workspaceId}\u0000${document.uri}\u0000${document.modelId}`;
    }

    private matchesDocument(record: SessionRecord, document: DocumentRef): boolean {
        return (
            isRecord(document) &&
            record.document.workspaceId === document.workspaceId &&
            record.document.uri === document.uri &&
            record.document.modelId === document.modelId
        );
    }

    /**
     * Validate document identity and reject out-of-order revisions while
     * allowing normal content edits to advance the document revision for the
     * same live model instance (a reopened file gets a fresh model id).
     */
    private acceptDocumentRevision(record: SessionRecord, document: DocumentRef): boolean {
        if (!this.matchesDocument(record, document)) {
            return false;
        }
        if (typeof document.revision !== 'number' || !Number.isFinite(document.revision) || document.revision < 0) {
            return false;
        }
        if (document.revision < record.document.revision) {
            return false;
        }
        if (document.revision > record.document.revision) {
            record.document = { ...record.document, revision: document.revision };
        }
        return true;
    }

    private resolveActionSession(
        ownerId: string,
        request: SessionActionRequest
    ): { record: SessionRecord; error?: undefined } | { record?: undefined; error: NotebookError } {
        const record = request?.session ? this.sessions.get(request.session.sessionId) : undefined;
        if (!record) {
            return { error: createNotebookError('staleDocument', 'Notebook session is no longer active.') };
        }
        if (record.ownerId !== ownerId) {
            return { error: createNotebookError('denied', 'Notebook session is not owned by this client.') };
        }
        if (!this.acceptDocumentRevision(record, request.document) || request.session.generation !== record.generation) {
            return { error: createNotebookError('staleDocument', 'Notebook document or session generation is stale.') };
        }
        return { record };
    }

    // ------------------------------------------------------------------
    // Batch execution
    // ------------------------------------------------------------------

    private validateCells(
        rawCells: unknown
    ): { cells: ExecuteCellRequest[]; error?: undefined } | { cells?: undefined; error: NotebookError } {
        if (!Array.isArray(rawCells)) {
            return { error: createNotebookError('unsupported', 'Notebook batch cells are invalid.') };
        }
        const cells: ExecuteCellRequest[] = [];
        for (const raw of rawCells) {
            if (!isRecord(raw) || !isRecord(raw.cell)) {
                return { error: createNotebookError('unsupported', 'Notebook cell reference is invalid.') };
            }
            const handle = raw.cell.handle;
            const sourceVersion = raw.cell.sourceVersion;
            const cellId = raw.cell.cellId;
            if (
                typeof handle !== 'number' ||
                !Number.isInteger(handle) ||
                handle < 0 ||
                typeof sourceVersion !== 'number' ||
                !Number.isFinite(sourceVersion) ||
                (cellId !== undefined && typeof cellId !== 'string')
            ) {
                return { error: createNotebookError('unsupported', 'Notebook cell reference is invalid.') };
            }
            if (typeof raw.source !== 'string') {
                return { error: createNotebookError('unsupported', 'Notebook cell source is invalid.') };
            }
            if (Buffer.byteLength(raw.source, 'utf8') > NOTEBOOK_LIMITS.maxSourceBytes) {
                return { error: createNotebookError('unsupported', 'Cell source exceeds the notebook source limit.') };
            }
            const language = typeof raw.language === 'string' ? raw.language.trim().toLowerCase() : '';
            if (language !== 'python' && language !== 'py' && language !== 'python3') {
                return { error: createNotebookError('unsupported', 'Only Python notebook cells can run.') };
            }
            const cell: ExecuteCellRequest = {
                cell: {
                    handle,
                    sourceVersion,
                    ...(typeof cellId === 'string' ? { cellId } : {})
                },
                source: raw.source,
                language: 'python'
            };
            cells.push(cell);
        }
        return { cells };
    }

    private async runBatch(
        record: SessionRecord,
        ownerId: string,
        request: ExecuteBatchRequest,
        expectedGeneration: number
    ): Promise<ExecuteBatchResult> {
        try {
            if (!this.sessions.has(record.sessionId) || record.ownerId !== ownerId) {
                return {
                    ok: false,
                    runId: request.runId,
                    error: createNotebookError('staleDocument', 'Notebook session is no longer active.')
                };
            }
            if (record.finalizing || record.shuttingDown || record.status === 'stopped' || record.status === 'failed') {
                return {
                    ok: false,
                    runId: request.runId,
                    error: createNotebookError('staleDocument', 'Notebook session is no longer active.')
                };
            }
            if (record.generation !== expectedGeneration || !this.matchesDocument(record, request.document)) {
                return {
                    ok: false,
                    runId: request.runId,
                    error: createNotebookError('staleDocument', 'Notebook session generation is stale.')
                };
            }
            if (record.activeBatch) {
                return {
                    ok: false,
                    runId: request.runId,
                    error: createNotebookError('busy', 'Notebook session is busy.', { retryable: true, terminal: false })
                };
            }
            if (record.status !== 'busy') {
                this.setStatusAndEmit(record, 'busy');
            }
            const frame = {
                type: 'executeBatch',
                runId: request.runId,
                generation: expectedGeneration,
                cells: request.cells.map((cell) => ({
                    cellHandle: cell.cell.handle,
                    ...(cell.cell.cellId !== undefined ? { cellId: cell.cell.cellId } : {}),
                    sourceVersion: cell.cell.sourceVersion,
                    source: cell.source,
                    language: 'python'
                })),
                stopOnError: request.stopOnError
            };
            let encoded: Buffer;
            try {
                encoded = encodeFrame(frame);
            } catch {
                return {
                    ok: false,
                    runId: request.runId,
                    error: createNotebookError('unsupported', 'Notebook batch exceeds the maximum frame size.')
                };
            }
            return await new Promise<ExecuteBatchResult>((resolve) => {
                const active: ActiveBatch = {
                    runId: request.runId,
                    generation: expectedGeneration,
                    cells: request.cells,
                    stopOnError: request.stopOnError,
                    finishedCells: new Set(),
                    cellBytes: new Map(),
                    truncationNotified: new Set(),
                    resolve,
                    settled: false
                };
                record.activeBatch = active;
                if (!this.writeEncoded(record, encoded) && record.activeBatch === active) {
                    record.activeBatch = undefined;
                    active.settled = true;
                    resolve({
                        ok: false,
                        runId: request.runId,
                        error: record.terminalError ?? createNotebookError('transportLost', 'Notebook helper connection was lost.')
                    });
                }
            });
        } finally {
            record.queuedBatches = Math.max(0, record.queuedBatches - 1);
            if (
                record.queuedBatches === 0 &&
                (record.status === 'busy' || record.status === 'interrupting') &&
                !record.finalizing &&
                !record.shuttingDown &&
                this.sessions.has(record.sessionId)
            ) {
                this.setStatusAndEmit(record, 'ready');
            }
        }
    }

    private failActiveBatch(
        record: SessionRecord,
        error: NotebookError,
        options: { cellStatus: 'failed' | 'interrupted'; batchStatus: 'error' | 'interrupted' | 'cancelled'; includeError?: boolean }
    ): void {
        const active = record.activeBatch;
        if (!active || active.settled) {
            return;
        }
        active.settled = true;
        record.activeBatch = undefined;
        record.pendingInputs.clear();
        if (active.currentCellHandle !== undefined && !active.finishedCells.has(active.currentCellHandle)) {
            const cellPayload: NotebookEventPayload = {
                kind: 'cellFinished',
                runId: active.runId,
                cellHandle: active.currentCellHandle,
                status: options.cellStatus,
                ...(options.cellStatus === 'failed' ? { error } : {})
            };
            this.emitPayload(record, cellPayload);
            active.finishedCells.add(active.currentCellHandle);
        }
        const batchPayload: NotebookEventPayload = {
            kind: 'batchFinished',
            runId: active.runId,
            status: options.batchStatus,
            ...(options.batchStatus === 'error' || options.includeError ? { error } : {})
        };
        this.emitPayload(record, batchPayload);
        const resultError: NotebookError =
            options.batchStatus === 'cancelled' && error.code !== 'interrupted'
                ? createNotebookError('interrupted', error.message, { retryable: true, terminal: false })
                : error;
        active.resolve({ ok: false, runId: active.runId, error: resultError });
    }

    // ------------------------------------------------------------------
    // Helper protocol
    // ------------------------------------------------------------------

    private sendFrame(record: SessionRecord, value: Record<string, unknown>): boolean {
        let frame: Buffer;
        try {
            frame = encodeFrame(value);
        } catch {
            return false;
        }
        return this.writeEncoded(record, frame);
    }

    private writeEncoded(record: SessionRecord, frame: Buffer): boolean {
        if (record.finalizing || record.exited) {
            return false;
        }
        const stdin = record.child?.stdin;
        if (!stdin || stdin.destroyed) {
            this.handleTransportLoss(record, createNotebookError('transportLost', 'Notebook helper connection is lost.'));
            return false;
        }
        try {
            stdin.write(frame);
            return true;
        } catch {
            this.handleTransportLoss(record, createNotebookError('transportLost', 'Notebook helper connection is lost.'));
            return false;
        }
    }

    private pendingInspection(record: SessionRecord): string | undefined {
        for (const [requestId, pending] of record.pendingCommands) {
            if (pending.command === 'inspectVariables') {
                return requestId;
            }
        }
        return undefined;
    }

    private awaitCommand(
        record: SessionRecord,
        command: PendingCommand['command'],
        expectedGeneration: number,
        timeoutMs: number,
        requestId: string = randomUUID(),
        extra?: Record<string, unknown>
    ): Promise<PendingCommandResult> {
        return new Promise((resolve) => {
            const timer = setTimeout(
                () => {
                    const pending = record.pendingCommands.get(requestId);
                    if (!pending) {
                        return;
                    }
                    record.pendingCommands.delete(requestId);
                    const message =
                        command === 'restart'
                            ? 'Notebook kernel restart timed out.'
                            : command === 'interrupt'
                              ? 'Notebook kernel interrupt was not acknowledged in time.'
                              : command === 'inspectVariables'
                                ? 'Notebook variable inspection timed out.'
                                : command === 'widgetUpdate'
                                  ? 'Live widget update timed out.'
                                  : 'Notebook helper command timed out.';
                    resolve({ ok: false, error: createNotebookError('timeout', message, { retryable: true, terminal: false }) });
                },
                Math.max(1, timeoutMs)
            );
            record.pendingCommands.set(requestId, {
                command,
                expectedGeneration,
                timer,
                resolve
            });
            const sent = this.sendFrame(record, {
                type: command,
                requestId,
                generation: expectedGeneration,
                ...(command === 'inspectVariables' ? { schemaVersion: NUKE_NOTEBOOK_SCHEMA_VERSION } : {}),
                ...(extra ?? {})
            });
            if (!sent) {
                const pending = record.pendingCommands.get(requestId);
                if (pending) {
                    clearTimeout(pending.timer);
                    record.pendingCommands.delete(requestId);
                    resolve({
                        ok: false,
                        error: record.terminalError ?? createNotebookError('transportLost', 'Notebook helper connection was lost.')
                    });
                }
            }
        });
    }

    private handleHelperFrame(record: SessionRecord, raw: unknown): void {
        if (!isRecord(raw) || typeof raw.type !== 'string') {
            return;
        }
        if (!record.ready && !record.pendingStart && !record.restarting) {
            return;
        }
        const type = raw.type;
        const generation = typeof raw.generation === 'number' && Number.isFinite(raw.generation) ? raw.generation : undefined;
        if (type === 'ready') {
            if (generation !== undefined && generation !== record.generation) {
                return;
            }
            record.widgetSupported = raw.widgetProtocol === NOTEBOOK_WIDGET_PROTOCOL_VERSION;
            if (record.pendingStart) {
                record.ready = true;
                if (typeof raw.pythonVersion === 'string') {
                    record.pythonVersion = raw.pythonVersion.slice(0, 80);
                }
                this.setStatusAndEmit(record, 'ready');
                this.resolvePendingStart(record, { ok: true });
            } else if (record.restarting && generation === record.generation) {
                record.restarting.readySeen = true;
                if (typeof raw.pythonVersion === 'string') {
                    record.pythonVersion = raw.pythonVersion.slice(0, 80);
                }
                if (record.restarting.requestId) {
                    this.resolvePendingCommand(record, record.restarting.requestId, { ok: true }, generation);
                }
            }
            return;
        }
        if (type === 'error') {
            const error = this.parseHelperError(raw.error, 'setupRequired');
            const requestId = asString(raw.requestId, 200);
            if (requestId && record.pendingCommands.has(requestId)) {
                this.resolvePendingCommand(record, requestId, { ok: false, error }, generation);
                return;
            }
            if (record.pendingStart) {
                this.resolvePendingStart(record, { ok: false, error });
            }
            return;
        }
        if (type === 'result') {
            const requestId = asString(raw.requestId, 200);
            if (!requestId) {
                return;
            }
            const pending = record.pendingCommands.get(requestId);
            const ok = raw.ok === true;
            if (ok && pending?.command === 'inspectVariables' && raw.detail !== undefined) {
                const detail = parseInspectVariableDetail(raw.detail);
                const snapshotSequence = asInteger(raw.snapshotSequence);
                this.resolvePendingCommand(
                    record,
                    requestId,
                    detail && snapshotSequence !== undefined && snapshotSequence >= 1
                        ? { ok: true, detail, snapshotSequence }
                        : { ok: false, error: createNotebookError('unsupported', 'Notebook kernel returned an invalid variable detail.') },
                    generation
                );
                return;
            }
            if (ok && pending?.command === 'inspectVariables') {
                const parsed = parseInspectVariablesHelperResult(raw);
                this.resolvePendingCommand(
                    record,
                    requestId,
                    parsed.ok ? { ok: true, ...parsed.data } : { ok: false, error: parsed.error },
                    generation
                );
                return;
            }
            const error = ok ? undefined : this.parseHelperError(raw.error, pending?.command === 'restart' ? 'setupRequired' : 'timeout');
            this.resolvePendingCommand(record, requestId, { ok, error }, generation);
            return;
        }
        if (type === 'fatal') {
            if (generation !== undefined && generation !== record.generation) {
                return;
            }
            const error = this.parseHelperError(raw.error, 'kernelExited');
            if (record.pendingStart) {
                this.resolvePendingStart(record, { ok: false, error });
                return;
            }
            if (record.ready) {
                void this.handleUnexpectedSessionFailure(record, error, true);
            }
            return;
        }
        if (!this.eventGenerationMatches(record, raw)) {
            return;
        }
        switch (type) {
            case 'executionInput':
                this.handleExecutionInput(record, raw);
                break;
            case 'inputRequest':
                this.handleInputRequest(record, raw);
                break;
            case 'output':
                this.handleOutput(record, raw);
                break;
            case 'outputUpdate':
                this.handleOutputUpdate(record, raw);
                break;
            case 'outputClear':
                this.handleOutputClear(record, raw);
                break;
            case 'cellFinished':
                this.handleCellFinished(record, raw);
                break;
            case 'batchFinished':
                this.handleBatchFinished(record, raw);
                break;
            case 'widgetEvent':
                this.handleWidgetEvent(record, raw);
                break;
            case 'widgetActivity':
                this.handleWidgetActivity(record, raw);
                break;
            default:
                break;
        }
    }

    private handleWidgetEvent(record: SessionRecord, raw: Record<string, unknown>): void {
        if (!record.trusted || record.widgetsRevoked || !record.widgetSupported || record.finalizing || record.shuttingDown) {
            return;
        }
        const action = raw.action;
        if (action === 'closed') {
            const commId = asString(raw.commId, NOTEBOOK_WIDGET_LIMITS.maxStringLength);
            if (!commId || !record.widgets.has(commId)) {
                return;
            }
            record.widgets.delete(commId);
            this.emitPayload(record, {
                kind: 'liveWidgets',
                enabled: record.widgetsEnabled,
                action: 'removed',
                busy: record.widgetBusy,
                commIds: [commId]
            });
            return;
        }
        if (action !== 'state') {
            return;
        }
        const state = parseSupervisorLiveWidgetState(raw.model);
        if (!state) {
            return;
        }
        if (!record.widgets.has(state.commId) && record.widgets.size >= NOTEBOOK_WIDGET_LIMITS.maxModelsPerSession) {
            return;
        }
        const existing = record.widgets.get(state.commId);
        if (existing && state.revision <= existing.revision) {
            return;
        }
        const candidate = new Map(record.widgets);
        candidate.set(state.commId, state);
        const retained = JSON.stringify([...candidate.values()]);
        if (Buffer.byteLength(retained, 'utf8') > NOTEBOOK_WIDGET_LIMITS.maxRetainedStateBytes) {
            return;
        }
        record.widgets = candidate;
        this.emitWidgetState(record);
    }

    private emitWidgetState(record: SessionRecord): void {
        this.emitPayload(record, {
            kind: 'liveWidgets',
            enabled: record.widgetsEnabled,
            action: 'state',
            busy: record.widgetBusy,
            models: [...record.widgets.values()]
        });
    }

    private handleWidgetActivity(record: SessionRecord, raw: Record<string, unknown>): void {
        if (!record.trusted || record.widgetsRevoked || !record.widgetSupported || record.finalizing || record.shuttingDown) {
            return;
        }
        const busy = raw.busy === true;
        if (record.widgetBusy === busy) {
            return;
        }
        record.widgetBusy = busy;
        this.emitWidgetState(record);
    }

    async getLiveWidgets(ownerId: string, request: GetLiveWidgetsRequest): Promise<LiveWidgetsSnapshotResult> {
        const generation = request?.generation ?? 0;
        const fail = (error: NotebookError, gen = generation): LiveWidgetsSnapshotResult => ({
            schemaVersion: NOTEBOOK_WIDGET_PROTOCOL_VERSION,
            ok: false,
            generation: gen,
            supported: false,
            enabled: false,
            models: [],
            error
        });
        if (request?.schemaVersion !== NOTEBOOK_WIDGET_PROTOCOL_VERSION) {
            return fail(createNotebookError('unsupported', 'Unsupported live widget protocol version.'));
        }
        const resolved = this.resolveWidgetSession(ownerId, request);
        if (resolved.error) {
            return fail(resolved.error);
        }
        const record = resolved.record;
        if (request.generation !== record.generation) {
            return fail(createNotebookError('staleDocument', 'Notebook session generation is stale.'), record.generation);
        }
        return {
            schemaVersion: NOTEBOOK_WIDGET_PROTOCOL_VERSION,
            ok: true,
            generation: record.generation,
            supported: record.widgetSupported && record.trusted && !record.widgetsRevoked,
            enabled: record.widgetsEnabled && !record.widgetsRevoked,
            busy: record.widgetBusy,
            models: record.widgetsRevoked ? [] : [...record.widgets.values()]
        };
    }

    async setLiveWidgetsEnabled(ownerId: string, request: SetLiveWidgetsEnabledRequest): Promise<LiveWidgetsSnapshotResult> {
        const generation = request?.generation ?? 0;
        const fail = (error: NotebookError, gen = generation): LiveWidgetsSnapshotResult => ({
            schemaVersion: NOTEBOOK_WIDGET_PROTOCOL_VERSION,
            ok: false,
            generation: gen,
            supported: false,
            enabled: false,
            models: [],
            error
        });
        if (request?.schemaVersion !== NOTEBOOK_WIDGET_PROTOCOL_VERSION) {
            return fail(createNotebookError('unsupported', 'Unsupported live widget protocol version.'));
        }
        const resolved = this.resolveWidgetSession(ownerId, request);
        if (resolved.error) {
            return fail(resolved.error);
        }
        const record = resolved.record;
        if (request.generation !== record.generation) {
            return fail(createNotebookError('staleDocument', 'Notebook session generation is stale.'), record.generation);
        }
        if (!record.trusted) {
            record.widgetsRevoked = true;
            record.widgetsEnabled = false;
            record.widgets.clear();
            record.widgetBusy = false;
            return fail(createNotebookError('denied', 'Live widget controls require a trusted workspace.'), record.generation);
        }
        if (request.revoke === true) {
            record.widgetsRevoked = true;
            record.widgetsEnabled = false;
            record.widgets.clear();
            record.widgetBusy = false;
            this.emitPayload(record, { kind: 'liveWidgets', enabled: false, action: 'reset', busy: false, models: [] });
            return {
                schemaVersion: NOTEBOOK_WIDGET_PROTOCOL_VERSION,
                ok: true,
                generation: record.generation,
                supported: record.widgetSupported,
                enabled: false,
                models: []
            };
        }
        if (!record.widgetSupported) {
            return fail(createNotebookError('unsupported', 'Live widget controls are unavailable in this kernel.'), record.generation);
        }
        if (record.widgetsRevoked) {
            return fail(createNotebookError('denied', 'Live widget controls were revoked for this session.'), record.generation);
        }
        if (
            request.enabled === true &&
            (record.status !== 'ready' ||
                record.activeBatch ||
                record.queuedBatches > 0 ||
                record.widgetBusy ||
                this.pendingInspection(record))
        ) {
            return fail(
                createNotebookError('busy', 'Wait for the kernel to become idle before enabling live controls.', {
                    retryable: true,
                    terminal: false
                }),
                record.generation
            );
        }
        record.widgetsEnabled = request.enabled === true;
        this.emitWidgetState(record);
        return {
            schemaVersion: NOTEBOOK_WIDGET_PROTOCOL_VERSION,
            ok: true,
            generation: record.generation,
            supported: true,
            enabled: record.widgetsEnabled,
            busy: record.widgetBusy,
            models: [...record.widgets.values()]
        };
    }

    async updateLiveWidget(ownerId: string, request: LiveWidgetIntentRequest): Promise<LiveWidgetIntentResult> {
        const generation = request?.generation ?? 0;
        const sequence = typeof request?.sequence === 'number' ? request.sequence : 0;
        const fail = (code: NotebookErrorCode, message: string, applied = false): LiveWidgetIntentResult => ({
            schemaVersion: NOTEBOOK_WIDGET_PROTOCOL_VERSION,
            ok: false,
            generation,
            sequence,
            applied,
            error: createNotebookError(code, message, { retryable: code === 'busy', terminal: false })
        });
        if (request?.schemaVersion !== NOTEBOOK_WIDGET_PROTOCOL_VERSION) {
            return fail('unsupported', 'Unsupported live widget protocol version.');
        }
        const resolved = this.resolveWidgetSession(ownerId, request);
        if (resolved.error) {
            return { ...fail(resolved.error.code, resolved.error.message), generation };
        }
        const record = resolved.record;
        if (request.generation !== record.generation) {
            return fail('staleDocument', 'Notebook session generation is stale.');
        }
        if (!record.trusted || record.widgetsRevoked) {
            return fail('denied', 'Live widget controls are disabled for this session.');
        }
        if (!record.widgetsEnabled || !record.widgetSupported) {
            return fail('denied', 'Enable live controls for this session before sending changes.');
        }
        if (
            !record.ready ||
            record.status !== 'ready' ||
            record.activeBatch ||
            record.queuedBatches > 0 ||
            record.pendingInputs.size > 0 ||
            record.widgetBusy ||
            this.pendingInspection(record)
        ) {
            return fail('busy', 'Live widget controls are paused while the kernel is busy or waiting for input.');
        }
        if (!Number.isSafeInteger(request.sequence) || request.sequence <= record.widgetSequence) {
            return fail('staleDocument', 'Stale or replayed live widget update sequence.');
        }
        const commId = asString(request.commId, NOTEBOOK_WIDGET_LIMITS.maxStringLength);
        const modelId = asString(request.modelId, NOTEBOOK_WIDGET_LIMITS.maxStringLength);
        if (!commId || !modelId) {
            return fail('unsupported', 'Live widget update target is invalid.');
        }
        const widget = record.widgets.get(commId);
        if (!widget || widget.modelId !== modelId) {
            return fail('staleDocument', 'This widget is no longer live in the current kernel session.');
        }
        const intentValidation = validateSupervisorWidgetIntent(widget, request.intent);
        if (!intentValidation.ok) {
            return fail('unsupported', intentValidation.reason);
        }
        const now = Date.now();
        record.widgetRate = record.widgetRate.filter((stamp) => now - stamp < 1000);
        if (record.widgetRate.length >= NOTEBOOK_WIDGET_LIMITS.maxUpdatesPerSecond) {
            return fail('busy', 'Too many live widget updates; wait a moment and try again.');
        }
        const expectedGeneration = record.generation;
        record.widgetSequence = request.sequence;
        record.widgetRate.push(now);
        record.widgetBusy = true;
        this.emitWidgetState(record);
        const outcome = await this.awaitCommand(record, 'widgetUpdate', expectedGeneration, 2500, randomUUID(), {
            schemaVersion: NOTEBOOK_WIDGET_PROTOCOL_VERSION,
            commId,
            modelId,
            intent: request.intent
        });
        if (!outcome.ok) {
            if (record.widgetBusy) {
                record.widgetBusy = false;
                this.emitWidgetState(record);
            }
            return {
                schemaVersion: NOTEBOOK_WIDGET_PROTOCOL_VERSION,
                ok: false,
                generation: expectedGeneration,
                sequence: request.sequence,
                applied: false,
                error: outcome.error ?? createNotebookError('timeout', 'Live widget update failed.')
            };
        }
        return {
            schemaVersion: NOTEBOOK_WIDGET_PROTOCOL_VERSION,
            ok: true,
            generation: expectedGeneration,
            sequence: request.sequence,
            applied: true
        };
    }

    private resolveWidgetSession(
        ownerId: string,
        request: { session?: { sessionId?: unknown; generation?: unknown } | null; document?: unknown } | null | undefined
    ): { record: SessionRecord; error?: undefined } | { record?: undefined; error: NotebookError } {
        const session = request && typeof request === 'object' ? request.session : undefined;
        const sessionId = session && typeof session.sessionId === 'string' ? session.sessionId : undefined;
        const record = sessionId ? this.sessions.get(sessionId) : undefined;
        if (!record) {
            return { error: createNotebookError('staleDocument', 'Notebook session is no longer active.') };
        }
        if (record.ownerId !== ownerId) {
            return { error: createNotebookError('denied', 'Notebook session is not owned by this client.') };
        }
        if (
            !session ||
            session.generation !== record.generation ||
            !isRecord(request?.document) ||
            !this.acceptDocumentRevision(record, request.document as unknown as DocumentRef)
        ) {
            return { error: createNotebookError('staleDocument', 'Notebook document or session generation is stale.') };
        }
        if (record.finalizing || record.shuttingDown || record.status === 'stopped' || record.status === 'failed') {
            return { error: createNotebookError('staleDocument', 'Notebook session is no longer active.') };
        }
        return { record };
    }

    private parseHelperError(raw: unknown, fallbackCode: NotebookErrorCode): NotebookError {
        if (!isRecord(raw)) {
            return createNotebookError(fallbackCode);
        }
        const rawCode = typeof raw.code === 'string' && ERROR_CODE_SET.has(raw.code) ? (raw.code as NotebookErrorCode) : fallbackCode;
        const message = typeof raw.message === 'string' ? raw.message : undefined;
        return createNotebookError(rawCode, message, {
            retryable: typeof raw.retryable === 'boolean' ? raw.retryable : undefined,
            terminal: typeof raw.terminal === 'boolean' ? raw.terminal : undefined
        });
    }

    private resolvePendingCommand(
        record: SessionRecord,
        requestId: string,
        result: PendingCommandResult,
        generation: number | undefined
    ): void {
        const pending = record.pendingCommands.get(requestId);
        if (!pending) {
            return;
        }
        if (generation !== undefined && generation !== pending.expectedGeneration) {
            return;
        }
        clearTimeout(pending.timer);
        record.pendingCommands.delete(requestId);
        pending.resolve(result);
    }

    private eventGenerationMatches(record: SessionRecord, raw: Record<string, unknown>): boolean {
        return raw.generation === undefined || raw.generation === record.generation;
    }

    private activeForRun(record: SessionRecord, raw: Record<string, unknown>): { active: ActiveBatch; runId: string } | undefined {
        const active = record.activeBatch;
        if (!active || active.settled) {
            return undefined;
        }
        const runId = asString(raw.runId, 200);
        if (!runId || runId !== active.runId) {
            return undefined;
        }
        return { active, runId };
    }

    private activeForEvent(
        record: SessionRecord,
        raw: Record<string, unknown>
    ): { active: ActiveBatch; runId: string; cellHandle: number } | undefined {
        const context = this.activeForRun(record, raw);
        if (!context) {
            return undefined;
        }
        const cellHandle = asInteger(raw.cellHandle);
        if (cellHandle === undefined) {
            return undefined;
        }
        return { ...context, cellHandle };
    }

    private emitPayload(record: SessionRecord, payload: NotebookEventPayload): void {
        const event: NotebookServerEvent = {
            schema: NUKE_NOTEBOOK_SCHEMA_VERSION,
            sequence: record.sequence + 1,
            sessionId: record.sessionId,
            generation: record.generation,
            ...payload
        } as NotebookServerEvent;
        record.sequence += 1;
        for (const listener of [...record.listeners]) {
            try {
                listener(event);
            } catch {
                // Listener failures must not break helper transport handling.
            }
        }
    }

    private emitStatus(record: SessionRecord, status: SessionStatus, error?: NotebookError): void {
        record.status = status;
        const payload: NotebookEventPayload = {
            kind: 'sessionStatus',
            status,
            target: sanitizeTargetRef(record.target),
            ...(error ? { error } : {})
        };
        this.emitPayload(record, payload);
    }

    private setStatusAndEmit(record: SessionRecord, status: SessionStatus): void {
        this.emitStatus(record, status);
    }

    private handleExecutionInput(record: SessionRecord, raw: Record<string, unknown>): void {
        const context = this.activeForEvent(record, raw);
        if (!context) {
            return;
        }
        const { active, runId, cellHandle } = context;
        if (!active.cells.some((cell) => cell.cell.handle === cellHandle)) {
            return;
        }
        const executionCount = raw.executionCount === undefined ? undefined : asInteger(raw.executionCount);
        if (raw.executionCount !== undefined && executionCount === undefined) {
            return;
        }
        active.currentCellHandle = cellHandle;
        const payload: NotebookEventPayload = { kind: 'executionInput', runId, cellHandle };
        if (executionCount !== undefined) {
            payload.executionCount = executionCount;
        }
        this.emitPayload(record, payload);
    }

    private parseOutputItem(raw: unknown): NotebookOutputItem | undefined {
        if (!isRecord(raw)) {
            return undefined;
        }
        const mime = asString(raw.mime, 200);
        if (!mime) {
            return undefined;
        }
        if (typeof raw.data !== 'string') {
            return undefined;
        }
        if (raw.encoding !== 'utf8' && raw.encoding !== 'base64') {
            return undefined;
        }
        return { mime, data: raw.data, encoding: raw.encoding };
    }

    private validateOutputItems(
        rawItems: unknown,
        active: ActiveBatch,
        cellHandle: number
    ): { items: NotebookOutputItem[]; limited: boolean } {
        if (!Array.isArray(rawItems)) {
            return { items: [], limited: true };
        }
        const items: NotebookOutputItem[] = [];
        let limited = rawItems.length > 256;
        let used = active.cellBytes.get(cellHandle) ?? 0;
        for (const raw of rawItems.slice(0, 256)) {
            const item = this.parseOutputItem(raw);
            if (!item) {
                continue;
            }
            const size = outputItemBytes(item);
            if (size > NOTEBOOK_LIMITS.maxRichItemBytes || used + size > NOTEBOOK_LIMITS.maxCellOutputBytes) {
                limited = true;
                continue;
            }
            used += size;
            items.push(item);
        }
        active.cellBytes.set(cellHandle, used);
        return { items, limited };
    }

    private validateUpdateItems(rawItems: unknown): { items: NotebookOutputItem[]; limited: boolean } {
        if (!Array.isArray(rawItems)) {
            return { items: [], limited: true };
        }
        const items: NotebookOutputItem[] = [];
        let limited = rawItems.length > 256;
        let used = 0;
        for (const raw of rawItems.slice(0, 256)) {
            const item = this.parseOutputItem(raw);
            if (!item) {
                continue;
            }
            const size = outputItemBytes(item);
            if (size > NOTEBOOK_LIMITS.maxRichItemBytes || used + size > NOTEBOOK_LIMITS.maxCellOutputBytes) {
                limited = true;
                continue;
            }
            used += size;
            items.push(item);
        }
        return { items, limited };
    }

    private parseMetadata(raw: unknown): Record<string, unknown> | undefined {
        if (!isRecord(raw)) {
            return undefined;
        }
        try {
            const encoded = JSON.stringify(raw);
            if (typeof encoded !== 'string' || Buffer.byteLength(encoded, 'utf8') > 64 * 1024) {
                return undefined;
            }
        } catch {
            return undefined;
        }
        return raw;
    }

    private emitTruncationNotice(record: SessionRecord, active: ActiveBatch, runId: string, cellHandle: number): void {
        if (active.truncationNotified.has(cellHandle)) {
            return;
        }
        active.truncationNotified.add(cellHandle);
        const notice: CellOutputPayload = {
            outputId: `truncated:${runId}:${cellHandle}`,
            items: [{ mime: 'text/plain', data: '[Output truncated: display limit reached]\n', encoding: 'utf8' }]
        };
        this.emitPayload(record, {
            kind: 'output',
            runId,
            cellHandle,
            output: notice,
            append: false
        });
    }

    private handleInputRequest(record: SessionRecord, raw: Record<string, unknown>): void {
        const context = this.activeForEvent(record, raw);
        if (!context) {
            return;
        }
        const { active, runId, cellHandle } = context;
        if (!active.cells.some((cell) => cell.cell.handle === cellHandle)) {
            return;
        }
        const inputId = asString(raw.inputId, 200);
        if (!inputId || record.pendingInputs.has(inputId)) {
            return;
        }
        const rawPrompt = typeof raw.prompt === 'string' ? raw.prompt : '';
        const prompt = rawPrompt
            .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ')
            .slice(0, NOTEBOOK_LIMITS.maxInputPromptChars);
        const password = raw.password === true;
        record.pendingInputs.set(inputId, { runId, cellHandle });
        this.emitPayload(record, {
            kind: 'inputRequest',
            runId,
            cellHandle,
            inputId,
            prompt,
            password
        });
    }

    private handleOutput(record: SessionRecord, raw: Record<string, unknown>): void {
        const context = this.activeForEvent(record, raw);
        if (!context) {
            return;
        }
        const { active, runId, cellHandle } = context;
        if (!active.cells.some((cell) => cell.cell.handle === cellHandle)) {
            return;
        }
        if (active.truncationNotified.has(cellHandle)) {
            return;
        }
        if (!isRecord(raw.output) || typeof raw.append !== 'boolean') {
            return;
        }
        const outputId = asString(raw.output.outputId, 512);
        if (!outputId) {
            return;
        }
        const { items, limited } = this.validateOutputItems(raw.output.items, active, cellHandle);
        if (items.length > 0) {
            const output: CellOutputPayload = { outputId, items };
            const metadata = this.parseMetadata(raw.output.metadata);
            if (metadata) {
                output.metadata = metadata;
            }
            this.emitPayload(record, {
                kind: 'output',
                runId,
                cellHandle,
                output,
                append: raw.append
            });
        }
        if (limited) {
            this.emitTruncationNotice(record, active, runId, cellHandle);
        }
    }

    private handleOutputUpdate(record: SessionRecord, raw: Record<string, unknown>): void {
        const context = this.activeForEvent(record, raw);
        if (!context) {
            return;
        }
        const { active, runId, cellHandle } = context;
        if (active.truncationNotified.has(cellHandle)) {
            return;
        }
        const outputId = asString(raw.outputId, 512);
        if (!outputId) {
            return;
        }
        const { items, limited } = this.validateUpdateItems(raw.items);
        if (items.length > 0) {
            const payload: NotebookEventPayload = {
                kind: 'outputUpdate',
                runId,
                cellHandle,
                outputId,
                items
            };
            const metadata = this.parseMetadata(raw.metadata);
            if (metadata) {
                payload.metadata = metadata;
            }
            this.emitPayload(record, payload);
        }
        if (limited) {
            this.emitTruncationNotice(record, active, runId, active.currentCellHandle ?? cellHandle);
        }
    }

    private handleOutputClear(record: SessionRecord, raw: Record<string, unknown>): void {
        const context = this.activeForEvent(record, raw);
        if (!context) {
            return;
        }
        const { active, runId, cellHandle } = context;
        if (!active.cells.some((cell) => cell.cell.handle === cellHandle)) {
            return;
        }
        const payload: NotebookEventPayload = { kind: 'outputClear', runId, cellHandle };
        if (typeof raw.wait === 'boolean') {
            payload.wait = raw.wait;
        }
        this.emitPayload(record, payload);
    }

    private handleCellFinished(record: SessionRecord, raw: Record<string, unknown>): void {
        const context = this.activeForEvent(record, raw);
        if (!context) {
            return;
        }
        const { active, runId, cellHandle } = context;
        if (!active.cells.some((cell) => cell.cell.handle === cellHandle)) {
            return;
        }
        const status = raw.status;
        if (status !== 'ok' && status !== 'error' && status !== 'interrupted' && status !== 'skipped' && status !== 'failed') {
            return;
        }
        const executionCount = raw.executionCount === undefined ? undefined : asInteger(raw.executionCount);
        if (raw.executionCount !== undefined && executionCount === undefined) {
            return;
        }
        const error = raw.error === undefined ? undefined : this.parseHelperError(raw.error, 'kernelExited');
        const payload: NotebookEventPayload = {
            kind: 'cellFinished',
            runId,
            cellHandle,
            status
        };
        if (executionCount !== undefined) {
            payload.executionCount = executionCount;
        }
        if (error) {
            payload.error = error;
        }
        active.finishedCells.add(cellHandle);
        if (active.currentCellHandle === cellHandle) {
            active.currentCellHandle = undefined;
        }
        for (const [inputId, pending] of record.pendingInputs) {
            if (pending.runId === runId && pending.cellHandle === cellHandle) {
                record.pendingInputs.delete(inputId);
            }
        }
        this.emitPayload(record, payload);
    }

    private handleBatchFinished(record: SessionRecord, raw: Record<string, unknown>): void {
        const context = this.activeForRun(record, raw);
        if (!context) {
            return;
        }
        const { active, runId } = context;
        const status = raw.status;
        if (status !== 'ok' && status !== 'error' && status !== 'interrupted' && status !== 'cancelled') {
            return;
        }
        const error =
            raw.error === undefined ? undefined : this.parseHelperError(raw.error, status === 'error' ? 'kernelExited' : 'interrupted');
        const payload: NotebookEventPayload = {
            kind: 'batchFinished',
            runId,
            status
        };
        if (error) {
            payload.error = error;
        }
        this.emitPayload(record, payload);
        active.settled = true;
        record.activeBatch = undefined;
        record.pendingInputs.clear();
        let result: ExecuteBatchResult;
        if (status === 'ok') {
            result = { ok: true, runId };
        } else if (status === 'error') {
            result = {
                ok: false,
                runId,
                error: error ?? createNotebookError('unsupported', 'Notebook execution failed.')
            };
        } else if (status === 'interrupted') {
            result = {
                ok: false,
                runId,
                error:
                    error ?? createNotebookError('interrupted', 'Notebook execution was interrupted.', { retryable: true, terminal: false })
            };
        } else {
            result = {
                ok: false,
                runId,
                error:
                    error ?? createNotebookError('interrupted', 'Notebook execution was cancelled.', { retryable: true, terminal: false })
            };
        }
        active.resolve(result);
    }
}
