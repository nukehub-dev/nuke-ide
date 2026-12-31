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
 * Pure runtime presentation model and view-scoped execution provenance tracker
 * for the Nuke Notebook Workbench status banner.
 *
 * This module has no React or Theia imports. It derives every visible runtime
 * state from the live notebook model, the session service state, execution and
 * kernel events and the command registry so states stay honest and unit
 * testable. It never mutates notebook metadata or output.
 *
 * @module nuke-notebook/browser/workbench
 */

import {
    parseStructuredError,
    stripTerminalFormatting,
    structuredFromUnknown,
    type RawStructuredError
} from '../../common/notebook-output-text';

/** Command ids used by the runtime banner. */
export const RUNTIME_COMMANDS = {
    selectKernel: 'notebook.selectKernel',
    executeCell: 'notebook.cell.execute-cell',
    chooseEnvironment: 'nuke.notebook.chooseEnvironment',
    installSupport: 'nuke.notebook.installSupport',
    restart: 'nuke.notebook.restart',
    shutdown: 'nuke.notebook.shutdown',
    interrupt: 'nuke.notebook.interrupt',
    jumpToFailure: 'nuke.notebook.jumpToFailure',
    jumpToRunning: 'nuke.notebook.jumpToRunning',
    manageWorkspaceTrust: 'workspace:manageTrust'
} as const;

export const RUNTIME_LIMITS = {
    maxTitleChars: 140,
    maxErrorChars: 240,
    maxExceptionNameChars: 80,
    maxExceptionMessageChars: 200,
    maxTracebackChars: 4000,
    maxTracebackLines: 60,
    maxOutputDecodeChars: 256 * 1024
} as const;

/** Theia's `NotebookCellExecutionState.Executing` numeric value. */
export const RUNTIME_EXECUTION_STATE_EXECUTING = 3;

export type RuntimeProviderState = 'ready' | 'checking' | 'unavailable' | 'error';

export type WorkspaceTrustState = 'trusted' | 'untrusted' | 'unknown';

export type RuntimeStateKind =
    | 'hidden'
    | 'provider-checking'
    | 'provider-unavailable'
    | 'provider-error'
    | 'no-target'
    | 'starting'
    | 'queued'
    | 'running'
    | 'interrupting'
    | 'restarting'
    | 'shutting-down'
    | 'idle'
    | 'failed-cell'
    | 'session-error'
    | 'stale-output'
    | 'stopped'
    | 'blocked';

export type RuntimeTone = 'neutral' | 'info' | 'progress' | 'warning' | 'error' | 'restriction';

export interface RuntimeUriLike {
    toString(): string;
}

export interface RuntimeTargetLike {
    readonly id?: string;
    readonly revision?: string;
    readonly displayName?: string;
    readonly displayPath?: string;
    readonly pythonVersion?: string;
}

export interface RuntimeSessionRefLike {
    readonly sessionId?: string;
    readonly generation?: number;
}

export interface RuntimeErrorLike {
    readonly code?: string;
    readonly message?: string;
    readonly retryable?: boolean;
    readonly terminal?: boolean;
}

export interface RuntimeKernelLike {
    readonly label?: string;
    readonly description?: string;
    readonly detail?: string;
    readonly extensionId?: string;
    readonly connectionState?: unknown;
    readonly implementsInterrupt?: boolean;
}

export interface RuntimeSessionStateLike {
    readonly notebookUri?: string;
    readonly notebookName?: string;
    readonly workspaceId?: string;
    readonly status?: string;
    readonly target?: RuntimeTargetLike;
    readonly targetConfirmed?: boolean;
    readonly session?: RuntimeSessionRefLike;
    readonly error?: RuntimeErrorLike;
    readonly startedAt?: number;
    readonly activeCellHandles?: readonly number[];
    readonly queuedCellHandles?: readonly number[];
}

export interface RuntimeCellInternalMetadataLike {
    readonly lastRunSuccess?: boolean;
    readonly executionOrder?: number;
    readonly runStartTime?: number;
    readonly runEndTime?: number;
    readonly executionId?: string;
}

export interface RuntimeCellLike {
    readonly handle: number;
    readonly cellKind?: number;
    readonly language?: string;
    readonly source?: string;
    readonly text?: string;
    readonly outputs?: readonly unknown[];
    readonly internalMetadata?: RuntimeCellInternalMetadataLike;
    readonly uri?: unknown;
}

export interface RuntimeNotebookModelLike {
    readonly uri: RuntimeUriLike;
    readonly cells: readonly RuntimeCellLike[];
    readonly readOnly?: unknown;
    readonly onDidChangeContent?: RuntimeEventLike;
    readonly onContentChanged?: RuntimeEventLike;
    readonly onDidDispose?: RuntimeEventLike;
    readonly onDidChangeReadOnly?: RuntimeEventLike;
}

export interface RuntimeActionDescriptor {
    readonly id: string;
    readonly label: string;
    readonly tooltip: string;
    readonly commandId?: string;
    readonly localAction?: 'refresh-provider' | 'toggle-traceback' | 'copy-traceback' | 'stop-sweep';
    readonly targetHandle?: number;
    readonly variant?: 'primary' | 'default';
}

export interface RuntimeActivityPresentation {
    readonly status: 'starting' | 'queued' | 'running' | 'interrupting' | 'restarting' | 'shutting-down';
    readonly activeHandle?: number;
    readonly activeCellNumber?: number;
    readonly activeCount: number;
    readonly queuedCount: number;
    readonly progressText?: string;
    readonly determinate: boolean;
}

export interface RuntimeFailurePresentation {
    readonly cellHandle: number;
    readonly cellNumber: number;
    readonly count: number;
    readonly exceptionName?: string;
    readonly exceptionMessage?: string;
    readonly traceback?: string;
    readonly provenance: 'observed' | 'saved';
    readonly skippedCount?: number;
}

export interface RuntimeSessionErrorPresentation {
    readonly code: string;
    readonly message: string;
    readonly retryable: boolean;
    readonly terminal: boolean;
    readonly targetName?: string;
}

export interface RuntimeStalePresentation {
    readonly handles: readonly number[];
    readonly firstHandle: number;
    readonly firstCellNumber?: number;
    readonly count: number;
    readonly text: string;
}

export interface RuntimeRestrictionPresentation {
    readonly kind: 'read-only' | 'untrusted' | 'denied';
    readonly title: string;
    readonly detail: string;
}

export interface RuntimeIdlePresentation {
    readonly lastRunCellNumber?: number;
    readonly lastRunSuccess?: boolean;
    readonly lastRunProvenance?: 'observed' | 'saved';
    readonly lastRunSummary?: string;
    readonly savedOutputPresent: boolean;
}

export interface RuntimeTargetPresentation {
    readonly selected: boolean;
    readonly bound: boolean;
    readonly liveSession: boolean;
    readonly name?: string;
    readonly suggestedKernelIgnored: boolean;
}

export interface RuntimeAnnouncementDescriptor {
    readonly key: string;
    readonly text: string;
}

export interface RuntimeSweepStateLike {
    readonly running?: boolean;
    readonly stopRequested?: boolean;
    readonly parameterLabel?: string;
    readonly parameterName?: string;
    readonly unit?: string;
    readonly currentRun?: number;
    readonly totalRuns?: number;
    readonly currentValue?: string;
}

export interface RuntimeSweepPresentation {
    readonly running: boolean;
    readonly stopRequested: boolean;
    readonly progressText?: string;
}

export interface RuntimePresentation {
    readonly state: RuntimeStateKind;
    readonly visible: boolean;
    readonly tone: RuntimeTone;
    readonly title: string;
    readonly detail?: string;
    readonly actions: readonly RuntimeActionDescriptor[];
    readonly icon: string;
    readonly provider: RuntimeProviderState;
    readonly target: RuntimeTargetPresentation;
    readonly sessionStatus?: string;
    readonly activity?: RuntimeActivityPresentation;
    readonly failure?: RuntimeFailurePresentation;
    readonly sessionError?: RuntimeSessionErrorPresentation;
    readonly stale?: RuntimeStalePresentation;
    readonly skippedCount?: number;
    readonly restriction?: RuntimeRestrictionPresentation;
    readonly idle?: RuntimeIdlePresentation;
    readonly sweep?: RuntimeSweepPresentation;
    readonly announcement?: RuntimeAnnouncementDescriptor;
}

export interface RuntimePresentationInput {
    readonly uri: string;
    readonly cells: readonly RuntimeCellLike[];
    readonly readOnly?: boolean;
    readonly workspaceTrust?: WorkspaceTrustState;
    readonly providerState?: RuntimeProviderState;
    readonly selectedKernel?: RuntimeKernelLike;
    readonly suggestedKernel?: RuntimeKernelLike;
    readonly sessionState?: RuntimeSessionStateLike;
    readonly executingCellHandles?: readonly number[];
    readonly pendingCellHandles?: readonly number[];
    readonly queueSnapshot?: readonly number[];
    readonly staleCellHandles?: readonly number[];
    readonly skippedCellCount?: number;
    readonly canRefreshProvider?: boolean;
    readonly tracebackExpanded?: boolean;
    readonly sweep?: RuntimeSweepStateLike;
    readonly isCommandAvailable?: (commandId: string) => boolean;
}

// -----------------------------------------------------------------------------
// Small pure helpers
// -----------------------------------------------------------------------------

function boundText(value: string, limit: number): string {
    if (value.length <= limit) {
        return value;
    }
    if (limit <= 3) {
        return value.slice(0, Math.max(0, limit));
    }
    return `${value.slice(0, limit - 3)}...`;
}

function normalizedSingleLine(value: string): string {
    return value.replace(/\s+/g, ' ').trim();
}

function stripAnsiAndControl(value: string, preserveNewlines: boolean): string {
    let result = stripTerminalFormatting(value);
    if (preserveNewlines) {
        result = result.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001b\u007f]/g, '');
    } else {
        result = result.replace(/[\u0000-\u001f\u007f]/g, ' ');
    }
    return result;
}

const INTERPRETER_PATH_PATTERNS: readonly RegExp[] = [
    /(?:\/[^\s"'`()<>]+)+\/bin\/python(?:\d+(?:\.\d+)*)?/gi,
    /\b[A-Za-z]:\\(?:[^\\\s"'`()<>]+\\)*python(?:\d+(?:\.\d+)*)?\.exe\b/gi,
    /(?:\/[^\s"'`()<>]+)+\/lib\/python\d+(?:\.\d+)*(?:\/[^\s"'`()<>]*)?/gi,
    /\b[A-Za-z]:\\(?:[^\\\s"'`()<>]+\\)*Lib\\python\d+(?:\.\d+)*(?:\\[^\s"'`()<>]*)?/gi,
    /(?:\/[^\s"'`()<>]+)+\/(?:envs?|\.venv|venv|conda|miniconda\d*|anaconda\d*|site-packages)(?:\/[^\s"'`()<>]*)?/gi,
    /\b[A-Za-z]:\\(?:[^\\\s"'`()<>]+\\)*(?:envs?|\.venv|venv|conda|miniconda\d*|anaconda\d*|site-packages|Scripts)\\[^\s"'`()<>]*/gi
];

/** Replace interpreter/environment paths in user-facing error text. */
export function redactInterpreterPaths(text: string): string {
    let result = text;
    for (const pattern of INTERPRETER_PATH_PATTERNS) {
        result = result.replace(pattern, '<path>');
    }
    return result;
}

/** Bound and sanitize a single-line error or status message without leaking interpreter paths. */
export function sanitizeRuntimeErrorText(value: unknown, maxLength: number = RUNTIME_LIMITS.maxErrorChars): string {
    const raw = value instanceof Error ? value.message : typeof value === 'string' ? value : '';
    if (!raw) {
        return '';
    }
    const cleaned = normalizedSingleLine(redactInterpreterPaths(stripAnsiAndControl(raw, false)));
    return boundText(cleaned, maxLength);
}

/** Sanitize a plain-text traceback for passive, bounded `<pre>` display/copy. */
export function sanitizeTracebackText(value: unknown): string | undefined {
    let raw: string;
    if (typeof value === 'string') {
        raw = value;
    } else if (Array.isArray(value)) {
        raw = value.filter((entry): entry is string => typeof entry === 'string').join('\n');
    } else {
        return undefined;
    }
    let text = redactInterpreterPaths(stripAnsiAndControl(raw, true))
        .replace(/[ \t]+$/gm, '')
        .trim();
    if (!text) {
        return undefined;
    }
    const lines = text.split('\n');
    if (lines.length > RUNTIME_LIMITS.maxTracebackLines) {
        text = `...\n${lines.slice(lines.length - RUNTIME_LIMITS.maxTracebackLines).join('\n')}`;
    }
    if (text.length > RUNTIME_LIMITS.maxTracebackChars) {
        const marker = '...\n';
        text = `${marker}${text.slice(text.length - (RUNTIME_LIMITS.maxTracebackChars - marker.length))}`;
    }
    return text.trim().length > 0 ? text : undefined;
}

/** Format the compact sweep progress line shown in the persistent run strip. */
export function formatRuntimeSweepProgress(sweep: RuntimeSweepStateLike | undefined): string | undefined {
    if (!sweep || sweep.running !== true) {
        return undefined;
    }
    const currentRun = asFiniteNumber(sweep.currentRun);
    const totalRuns = asFiniteNumber(sweep.totalRuns);
    if (currentRun === undefined || totalRuns === undefined || currentRun < 1 || totalRuns < 1 || currentRun > totalRuns) {
        return undefined;
    }
    const rawLabel =
        typeof sweep.parameterLabel === 'string' && sweep.parameterLabel.trim().length > 0
            ? sweep.parameterLabel
            : typeof sweep.parameterName === 'string' && sweep.parameterName.trim().length > 0
              ? sweep.parameterName
              : 'parameter';
    const label = boundText(normalizedSingleLine(stripAnsiAndControl(rawLabel, false)), 80) || 'parameter';
    const rawValue = typeof sweep.currentValue === 'string' ? sweep.currentValue.trim() : '';
    const unit = typeof sweep.unit === 'string' ? sweep.unit.trim() : '';
    const valuePart = rawValue ? `${rawValue}${unit ? ` ${unit}` : ''}` : '';
    return boundText(`Sweep ${Math.trunc(currentRun)} of ${Math.trunc(totalRuns)} · ${label}${valuePart ? ` ${valuePart}` : ''}`, 180);
}

export function readRuntimeCellSource(cell: RuntimeCellLike): string {
    if (typeof cell.source === 'string') {
        return cell.source;
    }
    if (typeof cell.text === 'string') {
        return cell.text;
    }
    return '';
}

export function findRuntimeCell(cells: readonly RuntimeCellLike[], handle: number): RuntimeCellLike | undefined {
    for (const cell of cells) {
        if (cell && cell.handle === handle) {
            return cell;
        }
    }
    return undefined;
}

export function runtimeCellNumber(cells: readonly RuntimeCellLike[], handle: number): number | undefined {
    for (let index = 0; index < cells.length; index++) {
        if (cells[index]?.handle === handle) {
            return index + 1;
        }
    }
    return undefined;
}

function asFiniteNumber(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function uniqueFiniteNumbers(values: readonly unknown[] | undefined): number[] {
    const result: number[] = [];
    if (!Array.isArray(values)) {
        return result;
    }
    for (const value of values) {
        const number = asFiniteNumber(value);
        if (number !== undefined && !result.includes(number)) {
            result.push(number);
        }
    }
    return result;
}

/** True when a cell carries any output block/items. */
export function cellHasOutputs(cell: RuntimeCellLike): boolean {
    if (!Array.isArray(cell.outputs) || cell.outputs.length === 0) {
        return false;
    }
    return cell.outputs.some((output) => {
        if (!output || typeof output !== 'object') {
            return false;
        }
        const candidate = output as { outputs?: unknown };
        if (Array.isArray(candidate.outputs)) {
            return candidate.outputs.length > 0;
        }
        return true;
    });
}

function hasSavedOutput(cells: readonly RuntimeCellLike[]): boolean {
    return cells.some((cell) => cellHasOutputs(cell));
}

/** Resolve provider availability from the kernel controller surface. */
export function resolveRuntimeProviderState(input: {
    readonly hasController?: boolean;
    readonly readinessState?: string;
}): RuntimeProviderState {
    if (!input.hasController) {
        return 'ready';
    }
    const readiness = typeof input.readinessState === 'string' ? input.readinessState.trim().toLowerCase() : undefined;
    if (readiness === 'pending' || readiness === 'unknown') {
        return 'checking';
    }
    if (readiness === 'enabled') {
        return 'ready';
    }
    if (readiness === 'helper-unavailable') {
        return 'unavailable';
    }
    if (readiness === 'error') {
        return 'error';
    }
    return 'ready';
}

/** Read workspace trust from the Theia context key without resolving it here. */
export function readWorkspaceTrustFromContext(matcher: { match(expression: string): boolean } | undefined): WorkspaceTrustState {
    if (!matcher || typeof matcher.match !== 'function') {
        return 'unknown';
    }
    try {
        if (matcher.match('isWorkspaceTrusted == true')) {
            return 'trusted';
        }
        if (matcher.match('isWorkspaceTrusted == false')) {
            return 'untrusted';
        }
    } catch {
        // Context service unavailable: keep trust state unknown.
    }
    return 'unknown';
}

export function isRuntimeSessionApplicable(sessionState: RuntimeSessionStateLike | undefined, uri: string, modelMatches = true): boolean {
    if (!sessionState || !modelMatches) {
        return false;
    }
    if (typeof sessionState.notebookUri === 'string') {
        return sessionState.notebookUri === uri;
    }
    return false;
}

// -----------------------------------------------------------------------------
// Output failure extraction (passive, plain text only)
// -----------------------------------------------------------------------------

interface DecodedOutputText {
    readonly mime: string;
    readonly text: string;
}

function readOutputItemText(data: unknown): string | undefined {
    const limit = RUNTIME_LIMITS.maxOutputDecodeChars;
    if (typeof data === 'string') {
        return data.length > limit ? data.slice(0, limit) : data;
    }
    if (!data || typeof data !== 'object') {
        return undefined;
    }
    const candidate = data as { slice?: unknown; toString?: unknown; buffer?: unknown; byteLength?: unknown };
    try {
        if (typeof candidate.toString === 'function' && candidate.toString !== Object.prototype.toString) {
            const text = String(candidate);
            if (text !== '[object Object]') {
                return text.length > limit ? text.slice(0, limit) : text;
            }
        }
    } catch {
        // Fall through to Uint8Array decoding.
    }
    try {
        if (typeof candidate.slice === 'function') {
            const sliced = (candidate.slice as (start: number, end: number) => unknown)(0, limit);
            if (typeof sliced === 'string') {
                return sliced;
            }
            if (sliced && typeof (sliced as { toString?: unknown }).toString === 'function') {
                const text = String(sliced);
                if (text !== '[object Object]') {
                    return text.length > limit ? text.slice(0, limit) : text;
                }
            }
        }
        if (typeof TextDecoder !== 'undefined' && candidate.buffer instanceof Uint8Array) {
            const length = Math.min(candidate.buffer.byteLength, limit);
            return new TextDecoder().decode(candidate.buffer.subarray(0, length));
        }
    } catch {
        return undefined;
    }
    return undefined;
}

function decodeMimeOutputItem(item: unknown): DecodedOutputText | undefined {
    if (!item || typeof item !== 'object') {
        return undefined;
    }
    const candidate = item as { mime?: unknown; data?: unknown };
    if (typeof candidate.mime !== 'string') {
        return undefined;
    }
    const mime = candidate.mime.split(';', 1)[0].trim().toLowerCase();
    const text = readOutputItemText(candidate.data);
    if (text === undefined) {
        return undefined;
    }
    return { mime, text };
}

function isHardErrorMime(mime: string): boolean {
    return mime === 'application/vnd.code.notebook.error' || mime === 'application/vnd.jupyter.error' || mime.endsWith('.error');
}

function isTextLikeMime(mime: string): boolean {
    return (
        mime === 'text/plain' ||
        mime === 'application/vnd.code.notebook.stdout' ||
        mime === 'application/vnd.code.notebook.stderr' ||
        mime === 'application/vnd.jupyter.stdout' ||
        mime === 'application/vnd.jupyter.stderr' ||
        mime.startsWith('text/')
    );
}

function structuredFromErrorText(text: string): RawStructuredError | undefined {
    const trimmed = text.trim();
    if (!trimmed) {
        return undefined;
    }
    const structured = parseStructuredError(trimmed);
    if (structured) {
        return structured;
    }
    const derived = exceptionFromPlainText(trimmed);
    return {
        ...(derived.name ? { name: derived.name } : {}),
        ...(derived.message ? { message: derived.message } : {}),
        traceback: trimmed
    };
}

const EXCEPTION_LINE_PATTERN = /^\s*([A-Za-z_][A-Za-z0-9_.]*(?:Error|Exception|Interrupt|Exit|Iteration))(?::\s*(.*))?\s*$/;

function exceptionFromPlainText(text: string): { name?: string; message?: string } {
    const lines = text.split(/\r?\n/);
    for (let index = lines.length - 1; index >= 0; index--) {
        const line = lines[index].trim();
        if (!line) {
            continue;
        }
        const match = EXCEPTION_LINE_PATTERN.exec(line);
        if (match) {
            return {
                name: match[1],
                ...(match[2] !== undefined && match[2].trim().length > 0 ? { message: match[2].trim() } : {})
            };
        }
        // Stop at the first non-empty line from the end: only the final line is a reliable exception summary.
        break;
    }
    return {};
}

export function extractCellFailure(cell: RuntimeCellLike, cellNumber: number): RuntimeFailurePresentation | undefined {
    if (!cell) {
        return undefined;
    }
    const lastRunSuccess = cell.internalMetadata?.lastRunSuccess;
    const structuredErrors: RawStructuredError[] = [];
    const plainTexts: string[] = [];
    let explicitError = false;
    if (Array.isArray(cell.outputs)) {
        for (const output of cell.outputs) {
            if (!output || typeof output !== 'object') {
                continue;
            }
            const record = output as Record<string, unknown>;
            if (record.output_type === 'error' || typeof record.ename === 'string' || typeof record.evalue === 'string') {
                explicitError = true;
                const structured = structuredFromUnknown(record);
                if (structured) {
                    structuredErrors.push(structured);
                }
            }
            const nestedItems = Array.isArray(record.outputs) ? record.outputs : [record];
            for (const nested of nestedItems) {
                const decoded = decodeMimeOutputItem(nested);
                if (!decoded) {
                    continue;
                }
                if (isHardErrorMime(decoded.mime)) {
                    explicitError = true;
                    const structured = structuredFromErrorText(decoded.text);
                    if (structured && (structured.name || structured.message || structured.traceback !== undefined)) {
                        structuredErrors.push(structured);
                    }
                } else if (isTextLikeMime(decoded.mime)) {
                    const text = decoded.text.trim();
                    if (text.length > 0) {
                        plainTexts.push(text);
                    }
                }
            }
        }
    }
    const failed = lastRunSuccess === false || explicitError;
    if (!failed) {
        return undefined;
    }
    let exceptionName: string | undefined;
    let exceptionMessage: string | undefined;
    let traceback: string | undefined;
    if (structuredErrors.length > 0) {
        const chosen = structuredErrors[structuredErrors.length - 1];
        const rawName = chosen.name;
        const rawMessage = chosen.message;
        if (rawName) {
            const normalized = normalizedSingleLine(stripAnsiAndControl(rawName, false));
            exceptionName = normalized ? boundText(normalized, RUNTIME_LIMITS.maxExceptionNameChars) : undefined;
        }
        if (rawMessage) {
            const sanitized = sanitizeRuntimeErrorText(rawMessage, RUNTIME_LIMITS.maxExceptionMessageChars);
            exceptionMessage = sanitized || undefined;
        }
        if (chosen.traceback !== undefined) {
            traceback = sanitizeTracebackText(chosen.traceback);
        }
        if (!exceptionName && !exceptionMessage && traceback) {
            const derived = exceptionFromPlainText(traceback);
            if (derived.name) {
                exceptionName = boundText(normalizedSingleLine(derived.name), RUNTIME_LIMITS.maxExceptionNameChars);
            }
            if (derived.message) {
                exceptionMessage = sanitizeRuntimeErrorText(derived.message, RUNTIME_LIMITS.maxExceptionMessageChars) || undefined;
            }
        }
    }
    if ((!exceptionName || !exceptionMessage || !traceback) && plainTexts.length > 0 && lastRunSuccess === false) {
        const combined = plainTexts.join('\n');
        const derived = exceptionFromPlainText(combined);
        if (!exceptionName && derived.name) {
            exceptionName = boundText(normalizedSingleLine(derived.name), RUNTIME_LIMITS.maxExceptionNameChars);
        }
        if (!exceptionMessage && derived.message) {
            exceptionMessage = sanitizeRuntimeErrorText(derived.message, RUNTIME_LIMITS.maxExceptionMessageChars) || undefined;
        }
        if (!traceback && (combined.includes('Traceback (most recent call last)') || derived.name)) {
            traceback = sanitizeTracebackText(combined);
        }
    }
    const provenance: 'observed' | 'saved' = lastRunSuccess === false ? 'observed' : 'saved';
    return {
        cellHandle: cell.handle,
        cellNumber,
        count: 1,
        ...(exceptionName ? { exceptionName } : {}),
        ...(exceptionMessage ? { exceptionMessage } : {}),
        ...(traceback ? { traceback } : {}),
        provenance
    };
}

// -----------------------------------------------------------------------------
// Presentation builder
// -----------------------------------------------------------------------------

function commandAvailable(input: RuntimePresentationInput, commandId: string): boolean {
    if (!input.isCommandAvailable) {
        return true;
    }
    try {
        return input.isCommandAvailable(commandId) === true;
    } catch {
        return false;
    }
}

function action(
    id: string,
    label: string,
    tooltip: string,
    extra?: Partial<Pick<RuntimeActionDescriptor, 'commandId' | 'localAction' | 'targetHandle' | 'variant'>>
): RuntimeActionDescriptor {
    return { id, label, tooltip, ...(extra ?? {}) };
}

function makeCommandAction(
    input: RuntimePresentationInput,
    id: string,
    commandId: string,
    label: string,
    tooltip = label,
    extra?: Partial<Pick<RuntimeActionDescriptor, 'targetHandle' | 'variant'>>
): RuntimeActionDescriptor | undefined {
    if (!commandAvailable(input, commandId)) {
        return undefined;
    }
    return action(id, label, tooltip, { commandId, ...(extra ?? {}) });
}

function compactActions(actions: ReadonlyArray<RuntimeActionDescriptor | undefined>): RuntimeActionDescriptor[] {
    return actions.filter((entry): entry is RuntimeActionDescriptor => !!entry);
}

function withVariant(
    descriptor: RuntimeActionDescriptor | undefined,
    variant: 'primary' | 'default' | undefined
): RuntimeActionDescriptor | undefined {
    if (!descriptor || !variant || descriptor.variant === variant) {
        return descriptor;
    }
    return { ...descriptor, variant };
}

function selectKernelAction(input: RuntimePresentationInput, variant?: 'primary' | 'default'): RuntimeActionDescriptor | undefined {
    return makeCommandAction(
        input,
        'select-kernel',
        RUNTIME_COMMANDS.selectKernel,
        'Select Kernel',
        'Select Kernel',
        variant ? { variant } : undefined
    );
}

function chooseEnvironmentAction(input: RuntimePresentationInput, variant?: 'primary' | 'default'): RuntimeActionDescriptor | undefined {
    return makeCommandAction(
        input,
        'choose-environment',
        RUNTIME_COMMANDS.chooseEnvironment,
        'Choose Environment',
        'Choose Notebook Environment',
        variant ? { variant } : undefined
    );
}

function restartAction(input: RuntimePresentationInput): RuntimeActionDescriptor | undefined {
    return makeCommandAction(input, 'restart-kernel', RUNTIME_COMMANDS.restart, 'Restart Notebook Kernel', 'Restart Notebook Kernel');
}

function shutdownAction(input: RuntimePresentationInput): RuntimeActionDescriptor | undefined {
    return makeCommandAction(input, 'shutdown-kernel', RUNTIME_COMMANDS.shutdown, 'Shutdown Notebook Session', 'Shutdown Notebook Session');
}

function refreshProviderAction(input: RuntimePresentationInput, label: string): RuntimeActionDescriptor | undefined {
    if (input.canRefreshProvider !== true) {
        return undefined;
    }
    return action('refresh-provider', label, label, { localAction: 'refresh-provider' });
}

function manageTrustAction(input: RuntimePresentationInput): RuntimeActionDescriptor | undefined {
    return makeCommandAction(
        input,
        'manage-workspace-trust',
        RUNTIME_COMMANDS.manageWorkspaceTrust,
        'Manage Workspace Trust',
        'Manage Workspace Trust',
        { variant: 'primary' }
    );
}

function buildFailure(
    input: RuntimePresentationInput,
    cells: readonly RuntimeCellLike[],
    skippedCount?: number
): RuntimeFailurePresentation | undefined {
    const failures: RuntimeFailurePresentation[] = [];
    cells.forEach((cell, index) => {
        if (!cell) {
            return;
        }
        const extracted = extractCellFailure(cell, index + 1);
        if (extracted) {
            failures.push(extracted);
        }
    });
    if (failures.length === 0) {
        return undefined;
    }
    const chosen = failures[0];
    const traceback = chosen.traceback;
    return {
        ...chosen,
        count: failures.length,
        ...(skippedCount && skippedCount > 0 ? { skippedCount } : {}),
        ...(traceback ? { traceback } : {})
    };
}

function failureSummary(failure: RuntimeFailurePresentation): string | undefined {
    if (failure.exceptionName && failure.exceptionMessage) {
        return `${failure.exceptionName}: ${failure.exceptionMessage}`;
    }
    return failure.exceptionName ?? failure.exceptionMessage;
}

function buildRestriction(input: RuntimePresentationInput): RuntimeRestrictionPresentation | undefined {
    if (input.workspaceTrust === 'untrusted') {
        return {
            kind: 'untrusted',
            title: 'Workspace is untrusted.',
            detail: input.readOnly
                ? 'Running notebooks requires a trusted workspace. This notebook is read-only; saved outputs remain readable.'
                : 'Running notebooks requires a trusted workspace. Saved outputs remain readable.'
        };
    }
    if (input.readOnly === true) {
        return {
            kind: 'read-only',
            title: 'This notebook is read-only.',
            detail: 'Editing is disabled and saved outputs remain readable.'
        };
    }
    return undefined;
}

function buildSessionError(
    sessionState: RuntimeSessionStateLike | undefined,
    selectedKernel?: RuntimeKernelLike
): RuntimeSessionErrorPresentation | undefined {
    const rawStatus = typeof sessionState?.status === 'string' ? sessionState.status.trim().toLowerCase() : '';
    const explicit = sessionState?.error;
    const disconnectedKernel = isDisconnectedConnectionState(selectedKernel?.connectionState);
    if (!explicit && rawStatus !== 'failed' && rawStatus !== 'disconnected' && !disconnectedKernel) {
        return undefined;
    }
    const code =
        explicit && typeof explicit.code === 'string' && explicit.code.length > 0
            ? explicit.code
            : rawStatus === 'disconnected' || disconnectedKernel
              ? 'disconnected'
              : 'kernelExited';
    const fallbackMessage =
        code === 'disconnected'
            ? 'The notebook kernel disconnected.'
            : code === 'transportLost'
              ? 'The connection to the notebook session was lost.'
              : code === 'kernelExited'
                ? 'The Python kernel exited unexpectedly.'
                : 'The notebook session failed.';
    const rawMessage =
        explicit && typeof explicit.message === 'string' && explicit.message.trim().length > 0 ? explicit.message : fallbackMessage;
    const message = boundText(sanitizeRuntimeErrorText(rawMessage) || fallbackMessage, RUNTIME_LIMITS.maxErrorChars);
    const targetName = targetDisplayName(sessionState?.target);
    return {
        code,
        message,
        retryable: explicit?.retryable === true,
        terminal: explicit?.terminal === true,
        ...(targetName ? { targetName } : {})
    };
}

function isDisconnectedConnectionState(connectionState: unknown): boolean {
    if (typeof connectionState === 'string') {
        return connectionState.trim().toLowerCase() === 'disconnected';
    }
    // Theia's ProxyKernelState.Disconnected === 1.
    return typeof connectionState === 'number' && connectionState === 1;
}

function targetDisplayName(target: RuntimeTargetLike | undefined): string | undefined {
    if (!target || typeof target.displayName !== 'string') {
        return undefined;
    }
    const name = boundText(normalizedSingleLine(stripAnsiAndControl(target.displayName, false)), 100);
    return name || undefined;
}

function buildIdle(cells: readonly RuntimeCellLike[]): RuntimeIdlePresentation {
    let observedCell: RuntimeCellLike | undefined;
    let observedCellNumber: number | undefined;
    let observedEnd = -Infinity;
    cells.forEach((cell, index) => {
        const end = asFiniteNumber(cell?.internalMetadata?.runEndTime);
        if (end !== undefined && end > observedEnd) {
            observedEnd = end;
            observedCell = cell;
            observedCellNumber = index + 1;
        }
    });
    if (!observedCell) {
        // Fall back to a saved cell metadata success flag when no observed end time exists.
        for (let index = cells.length - 1; index >= 0; index--) {
            const cell = cells[index];
            if (cell?.internalMetadata?.lastRunSuccess !== undefined) {
                observedCell = cell;
                observedCellNumber = index + 1;
                break;
            }
        }
    }
    const savedOutputPresent = hasSavedOutput(cells);
    if (!observedCell) {
        return { savedOutputPresent };
    }
    const success = observedCell.internalMetadata?.lastRunSuccess;
    const provenance: 'observed' | 'saved' = observedCell.internalMetadata?.runEndTime !== undefined ? 'observed' : 'saved';
    const resultWord = success === true ? 'succeeded' : success === false ? 'failed' : 'finished';
    const summary = observedCellNumber
        ? `Last run: Cell ${observedCellNumber} ${resultWord}${provenance === 'saved' ? ' (saved)' : ''}`
        : `Last run ${resultWord}${provenance === 'saved' ? ' (saved)' : ''}`;
    return {
        ...(observedCellNumber !== undefined ? { lastRunCellNumber: observedCellNumber } : {}),
        ...(success !== undefined ? { lastRunSuccess: success } : {}),
        lastRunProvenance: provenance,
        lastRunSummary: summary,
        savedOutputPresent
    };
}

function buildActivity(
    sessionState: RuntimeSessionStateLike | undefined,
    cells: readonly RuntimeCellLike[],
    activeHandles: readonly number[],
    queuedHandles: readonly number[],
    queueSnapshot: readonly number[] | undefined
): RuntimeActivityPresentation | undefined {
    if (!sessionState && activeHandles.length === 0 && queuedHandles.length === 0) {
        return undefined;
    }
    const status = typeof sessionState?.status === 'string' ? sessionState.status.trim().toLowerCase() : '';
    const activeCount = activeHandles.length;
    const queuedCount = queuedHandles.length;
    const singleActive = activeCount === 1 ? activeHandles[0] : undefined;
    const activeCellNumber = singleActive !== undefined ? runtimeCellNumber(cells, singleActive) : undefined;
    const snapshot = Array.isArray(queueSnapshot) ? uniqueFiniteNumbers(queueSnapshot) : [];
    const snapshotUsable =
        singleActive !== undefined &&
        snapshot.length > 0 &&
        snapshot.includes(singleActive) &&
        activeHandles.every((handle) => snapshot.includes(handle)) &&
        queuedHandles.every((handle) => snapshot.includes(handle));
    const queuePosition = snapshotUsable ? snapshot.indexOf(singleActive as number) + 1 : undefined;
    const progressText =
        queuePosition !== undefined && snapshot.length > 0
            ? `Cell ${queuePosition} of ${snapshot.length}`
            : activeCount > 1
              ? `${activeCount} cells running`
              : undefined;
    if (status === 'starting' && activeCount === 0) {
        return { status: 'starting', activeCount, queuedCount, determinate: false };
    }
    if (status === 'interrupting') {
        return {
            status: 'interrupting',
            ...(singleActive !== undefined ? { activeHandle: singleActive } : {}),
            ...(activeCellNumber !== undefined ? { activeCellNumber } : {}),
            activeCount,
            queuedCount,
            ...(progressText ? { progressText } : {}),
            determinate: progressText !== undefined
        };
    }
    if (status === 'restarting') {
        return { status: 'restarting', activeCount, queuedCount, determinate: false };
    }
    if (status === 'shuttingdown' || status === 'shutting_down' || status === 'stopping') {
        return { status: 'shutting-down', activeCount, queuedCount, determinate: false };
    }
    if (activeCount > 0 || status === 'busy' || status === 'running') {
        return {
            status: 'running',
            ...(singleActive !== undefined ? { activeHandle: singleActive } : {}),
            ...(activeCellNumber !== undefined ? { activeCellNumber } : {}),
            activeCount,
            queuedCount,
            ...(progressText ? { progressText } : {}),
            determinate: progressText !== undefined
        };
    }
    if (queuedCount > 0 || status === 'queued') {
        return {
            status: 'queued',
            activeCount,
            queuedCount,
            determinate: queuedCount > 0,
            ...(queuedCount > 1 ? { progressText: `${queuedCount} cells queued` } : {})
        };
    }
    if (status === 'starting') {
        return { status: 'starting', activeCount, queuedCount, determinate: false };
    }
    return undefined;
}

type RuntimePresentationBase = Omit<RuntimePresentation, 'state' | 'visible' | 'tone' | 'title' | 'detail' | 'actions' | 'icon'>;

function buildSweepPresentation(sweep: RuntimeSweepStateLike | undefined): RuntimeSweepPresentation | undefined {
    if (!sweep || sweep.running !== true) {
        return undefined;
    }
    const progressText = formatRuntimeSweepProgress(sweep);
    return {
        running: true,
        stopRequested: sweep.stopRequested === true,
        ...(progressText ? { progressText } : {})
    };
}

/** Build the complete runtime presentation from live, identity-checked inputs. Pure. */
export function buildRuntimePresentation(input: RuntimePresentationInput): RuntimePresentation {
    const provider = input.providerState ?? 'ready';
    const cells = input.cells;
    const sessionApplicable = isRuntimeSessionApplicable(input.sessionState, input.uri);
    const sessionState = sessionApplicable ? input.sessionState : undefined;
    const selectedKernel = input.selectedKernel;
    const suggestedKernel = input.suggestedKernel;
    const selectedLabel =
        selectedKernel && typeof selectedKernel.label === 'string' && selectedKernel.label.trim().length > 0
            ? boundText(normalizedSingleLine(stripAnsiAndControl(selectedKernel.label, false)), 100)
            : undefined;
    const boundTarget = sessionState?.target;
    const boundTargetName = targetDisplayName(boundTarget);
    const targetName = selectedLabel ?? boundTargetName;
    const liveSession = !!sessionState?.session;
    const selected = !!selectedKernel;
    const bound = selected || !!boundTarget;
    const suggestedIgnored = !selected && !!suggestedKernel;
    const target: RuntimeTargetPresentation = {
        selected,
        bound,
        liveSession,
        ...(targetName ? { name: targetName } : {}),
        suggestedKernelIgnored: suggestedIgnored
    };

    const sessionActive = uniqueFiniteNumbers(sessionState?.activeCellHandles);
    const sessionQueued = uniqueFiniteNumbers(sessionState?.queuedCellHandles);
    const executing = uniqueFiniteNumbers(input.executingCellHandles);
    const pending = uniqueFiniteNumbers(input.pendingCellHandles);
    const activeHandles: number[] = [];
    for (const handle of [...sessionActive, ...executing]) {
        if (!activeHandles.includes(handle)) {
            activeHandles.push(handle);
        }
    }
    const queuedHandles: number[] = [];
    for (const handle of [...sessionQueued, ...pending]) {
        if (!activeHandles.includes(handle) && !queuedHandles.includes(handle)) {
            queuedHandles.push(handle);
        }
    }

    const restriction = buildRestriction(input);
    const sessionError = buildSessionError(sessionState, selectedKernel);
    const failure = buildFailure(input, cells, input.skippedCellCount);
    const staleHandles = Array.isArray(input.staleCellHandles)
        ? input.staleCellHandles.filter((handle): handle is number => {
              if (typeof handle !== 'number' || !Number.isFinite(handle)) {
                  return false;
              }
              if (activeHandles.includes(handle) || queuedHandles.includes(handle)) {
                  return false;
              }
              const cell = findRuntimeCell(cells, handle);
              return !!cell && cellHasOutputs(cell);
          })
        : [];
    const orderedStaleHandles = cells.filter((cell) => staleHandles.includes(cell.handle)).map((cell) => cell.handle);
    const stale: RuntimeStalePresentation | undefined =
        orderedStaleHandles.length > 0
            ? {
                  handles: orderedStaleHandles,
                  firstHandle: orderedStaleHandles[0],
                  ...(runtimeCellNumber(cells, orderedStaleHandles[0]) !== undefined
                      ? { firstCellNumber: runtimeCellNumber(cells, orderedStaleHandles[0]) }
                      : {}),
                  count: orderedStaleHandles.length,
                  text: 'Code changed since this output was produced.'
              }
            : undefined;
    const activity = buildActivity(sessionState, cells, activeHandles, queuedHandles, input.queueSnapshot);
    const idle = buildIdle(cells);
    const skippedCount =
        input.skippedCellCount ??
        (sessionState?.error || sessionState?.status === 'failed'
            ? uniqueFiniteNumbers(sessionState?.queuedCellHandles).length || undefined
            : undefined);
    const sessionStatus = typeof sessionState?.status === 'string' ? sessionState.status.trim().toLowerCase() : undefined;

    const effectiveFailure: RuntimeFailurePresentation | undefined = failure
        ? skippedCount && skippedCount > 0
            ? { ...failure, skippedCount }
            : failure
        : undefined;
    const sweep = buildSweepPresentation(input.sweep);
    const base: RuntimePresentationBase = {
        provider,
        target,
        ...(sessionStatus ? { sessionStatus } : {}),
        ...(activity ? { activity } : {}),
        ...(effectiveFailure ? { failure: effectiveFailure } : {}),
        ...(sessionError ? { sessionError } : {}),
        ...(stale ? { stale } : {}),
        ...(skippedCount && skippedCount > 0 ? { skippedCount } : {}),
        ...(restriction ? { restriction } : {}),
        ...(sweep ? { sweep } : {}),
        idle
    };

    const hidden = (icon: string, announcement?: RuntimeAnnouncementDescriptor): RuntimePresentation => ({
        ...base,
        state: 'hidden',
        visible: false,
        tone: 'neutral',
        title: '',
        actions: [],
        icon,
        ...(announcement ? { announcement } : {})
    });

    if (restriction) {
        const actions =
            restriction.kind === 'untrusted'
                ? compactActions([manageTrustAction(input)])
                : restriction.kind === 'denied'
                  ? compactActions([input.workspaceTrust === 'untrusted' ? manageTrustAction(input) : undefined])
                  : [];
        return {
            ...base,
            state: 'blocked',
            visible: true,
            tone: 'restriction',
            title: restriction.title,
            detail: restriction.detail,
            actions,
            icon: restriction.kind === 'read-only' ? 'codicon-lock' : 'codicon-shield'
        };
    }

    if (sessionError && sessionError.code === 'denied') {
        const deniedRestriction: RuntimeRestrictionPresentation = {
            kind: 'denied',
            title: 'Notebook execution is blocked.',
            detail: sessionError.message
        };
        return {
            ...base,
            restriction: deniedRestriction,
            state: 'blocked',
            visible: true,
            tone: 'restriction',
            title: deniedRestriction.title,
            detail: deniedRestriction.detail,
            actions: compactActions([input.workspaceTrust === 'untrusted' ? manageTrustAction(input) : undefined]),
            icon: 'codicon-shield'
        };
    }

    if (provider === 'checking') {
        return {
            ...base,
            state: 'provider-checking',
            visible: true,
            tone: 'progress',
            title: 'Checking notebook support',
            detail: 'Waiting for notebook runtime readiness.',
            actions: compactActions([refreshProviderAction(input, 'Retry')]),
            icon: 'codicon-loading'
        };
    }

    if (provider === 'unavailable') {
        return {
            ...base,
            state: 'provider-unavailable',
            visible: true,
            tone: 'warning',
            title: 'Notebook runtime is unavailable',
            detail: 'The local Python notebook helper is unavailable.',
            actions: compactActions([refreshProviderAction(input, 'Retry')]),
            icon: 'codicon-warning'
        };
    }

    if (provider === 'error') {
        return {
            ...base,
            state: 'provider-error',
            visible: true,
            tone: 'warning',
            title: 'Could not check notebook support',
            detail: 'The notebook backend readiness request failed.',
            actions: compactActions([refreshProviderAction(input, 'Retry')]),
            icon: 'codicon-warning'
        };
    }

    if (sessionError) {
        return buildSessionErrorPresentation(input, base, sessionError, liveSession, targetName);
    }

    if (activity) {
        for (const kind of ['starting', 'restarting', 'shutting-down', 'interrupting', 'running', 'queued'] as const) {
            if (activity.status !== kind) {
                continue;
            }
            switch (kind) {
                case 'starting':
                    // Healthy startup progress is represented by the kernel selector;
                    // the banner stays out of the way while the live region announces it once.
                    return {
                        ...base,
                        state: 'starting',
                        visible: false,
                        tone: 'progress',
                        title: targetName ? `Starting ${targetName}` : 'Starting notebook kernel',
                        detail: 'Starting the Python kernel for this notebook.',
                        actions: [],
                        icon: 'codicon-loading',
                        announcement: {
                            key: 'kernel-starting',
                            text: targetName ? `Starting ${targetName}.` : 'Starting notebook kernel.'
                        }
                    };
                case 'restarting':
                    return {
                        ...base,
                        state: 'restarting',
                        visible: false,
                        tone: 'progress',
                        title: 'Restarting notebook kernel',
                        detail: 'Variables in the kernel will be cleared.',
                        actions: [],
                        icon: 'codicon-debug-restart',
                        announcement: { key: 'kernel-restarting', text: 'Restarting notebook kernel.' }
                    };
                case 'shutting-down':
                    return {
                        ...base,
                        state: 'shutting-down',
                        visible: false,
                        tone: 'progress',
                        title: 'Shutting down notebook session',
                        detail: 'Stopping the Python kernel and removing runtime files.',
                        actions: [],
                        icon: 'codicon-debug-disconnect',
                        announcement: { key: 'kernel-shutting-down', text: 'Shutting down notebook session.' }
                    };
                case 'interrupting': {
                    const cellText = activity.activeCellNumber ? ` Cell ${activity.activeCellNumber}` : '';
                    return {
                        ...base,
                        state: 'interrupting',
                        visible: true,
                        tone: 'progress',
                        title: `Stopping${cellText}`,
                        detail: 'Waiting for the kernel to acknowledge the interrupt.',
                        actions: [],
                        icon: 'codicon-debug-stop'
                    };
                }
                case 'running':
                    return buildRunningPresentation(input, base, activity, liveSession);
                case 'queued':
                    return {
                        ...base,
                        state: 'queued',
                        visible: false,
                        tone: 'progress',
                        title: 'Queued',
                        detail:
                            activity.queuedCount > 0
                                ? `${activity.queuedCount} cell${activity.queuedCount === 1 ? '' : 's'} queued to run.`
                                : 'Waiting for the kernel to start the next cell.',
                        actions: [],
                        icon: 'codicon-clock'
                    };
            }
        }
    }

    if (base.sweep) {
        return buildSweepOnlyPresentation(base);
    }

    if (effectiveFailure) {
        return buildFailedCellPresentation(input, base, effectiveFailure);
    }

    if (stale) {
        const detail = stale.firstCellNumber
            ? stale.count > 1
                ? `Cell ${stale.firstCellNumber} · ${stale.count} cells affected`
                : `Cell ${stale.firstCellNumber}`
            : stale.count > 1
              ? `${stale.count} cells affected`
              : undefined;
        return {
            ...base,
            state: 'stale-output',
            visible: true,
            tone: 'warning',
            title: stale.text,
            ...(detail ? { detail } : {}),
            actions: compactActions([
                makeCommandAction(input, 'run-stale-cell', RUNTIME_COMMANDS.executeCell, 'Run Cell', 'Run Cell', {
                    targetHandle: stale.firstHandle,
                    variant: 'primary'
                })
            ]),
            icon: 'codicon-warning'
        };
    }

    if (!bound && !liveSession) {
        // The toolbar already exposes the canonical Select Kernel control; the
        // model reports the state and guidance without adding a persistent banner.
        const actions = compactActions([selectKernelAction(input, 'primary') ?? chooseEnvironmentAction(input, 'primary')]);
        return {
            ...base,
            state: 'no-target',
            visible: false,
            tone: 'neutral',
            title: 'No kernel selected',
            detail: idle.savedOutputPresent
                ? 'Saved output · Choose a Python environment to run this notebook.'
                : 'Choose a Python environment to run this notebook.',
            actions,
            icon: 'codicon-server-environment'
        };
    }

    if (sessionStatus === 'stopped') {
        return {
            ...base,
            state: 'idle',
            visible: false,
            tone: 'neutral',
            title: 'Notebook session stopped',
            actions: [],
            icon: 'codicon-debug-disconnect'
        };
    }

    return hidden('codicon-server-environment');
}

function buildFailedCellPresentation(
    input: RuntimePresentationInput,
    base: RuntimePresentationBase,
    failure: RuntimeFailurePresentation
): RuntimePresentation {
    const actions = compactActions([
        makeCommandAction(input, 'jump-to-failure', RUNTIME_COMMANDS.jumpToFailure, 'Jump to Failure', 'Jump to Failure', {
            variant: 'primary'
        }),
        failure.traceback
            ? action(
                  'toggle-traceback',
                  input.tracebackExpanded ? 'Hide Traceback' : 'Show Traceback',
                  input.tracebackExpanded ? 'Hide Traceback' : 'Show Traceback',
                  { localAction: 'toggle-traceback' }
              )
            : undefined,
        failure.traceback ? action('copy-traceback', 'Copy Traceback', 'Copy Traceback', { localAction: 'copy-traceback' }) : undefined
    ]);
    const detailParts: string[] = [];
    if (failure.provenance === 'saved') {
        detailParts.push('Saved output');
    }
    const summary = failureSummary(failure);
    if (summary) {
        detailParts.push(summary);
    }
    if (failure.count > 1) {
        detailParts.push(`${failure.count} cells failed`);
    }
    if (failure.skippedCount && failure.skippedCount > 0) {
        detailParts.push(`Stopped after failure; ${failure.skippedCount} queued cell${failure.skippedCount === 1 ? '' : 's'} not run.`);
    }
    const announcement: RuntimeAnnouncementDescriptor = {
        key: `failed:${failure.cellHandle}:${failure.provenance}:${failure.exceptionName ?? ''}:${failure.exceptionMessage ?? ''}`,
        text: `Cell ${failure.cellNumber} failed${failure.exceptionName ? `: ${failure.exceptionName}` : ''}.`
    };
    return {
        ...base,
        state: 'failed-cell',
        visible: true,
        tone: 'error',
        title: `Cell ${failure.cellNumber} failed`,
        ...(detailParts.length > 0 ? { detail: boundText(detailParts.join(' · '), 320) } : {}),
        actions,
        icon: 'codicon-error',
        announcement
    };
}

function interruptCommandAction(input: RuntimePresentationInput): RuntimeActionDescriptor | undefined {
    if (input.selectedKernel && input.selectedKernel.implementsInterrupt === false) {
        return undefined;
    }
    return makeCommandAction(input, 'interrupt', RUNTIME_COMMANDS.interrupt, 'Interrupt', 'Interrupt Notebook', { variant: 'primary' });
}

function sweepStopAction(): RuntimeActionDescriptor {
    return action('stop-sweep', 'Stop after current run', 'Stop after current run', { localAction: 'stop-sweep' });
}

function buildSweepOnlyPresentation(base: RuntimePresentationBase): RuntimePresentation {
    const sweep = base.sweep!;
    const stopRequested = sweep.stopRequested;
    const progressText = sweep.progressText;
    const actions = stopRequested ? [] : [sweepStopAction()];
    return {
        ...base,
        state: 'running',
        visible: true,
        tone: 'progress',
        title: progressText ?? 'Running sweep',
        ...(stopRequested ? { detail: 'Stopping after the current run…' } : {}),
        actions,
        icon: 'codicon-play',
        ...(stopRequested ? { announcement: { key: 'sweep-stopping', text: 'Stopping after the current run…' } } : {})
    };
}

function buildRunningPresentation(
    input: RuntimePresentationInput,
    base: RuntimePresentationBase,
    activity: RuntimeActivityPresentation,
    liveSession: boolean
): RuntimePresentation {
    const cellNumber = activity.activeCellNumber;
    const progress = activity.progressText;
    let title = 'Running';
    let detail: string | undefined;
    if (activity.activeCount > 1) {
        title = `Running ${activity.activeCount} cells`;
        detail = progress;
    } else if (cellNumber !== undefined && progress) {
        if (progress === `Cell ${cellNumber} of ${progress.split(' ')[3]}`) {
            title = `Running ${progress}`;
        } else {
            title = `Running Cell ${cellNumber}`;
            detail = progress;
        }
    } else if (cellNumber !== undefined) {
        title = `Running Cell ${cellNumber}`;
    } else if (progress) {
        title = `Running ${progress}`;
    }
    const runningDetail = detail;
    const sweep = base.sweep;
    if (sweep) {
        const detailParts: string[] = [];
        const cellDetail =
            cellNumber !== undefined
                ? `Running Cell ${cellNumber}`
                : activity.activeCount > 1
                  ? `Running ${activity.activeCount} cells`
                  : runningDetail;
        if (cellDetail) {
            detailParts.push(cellDetail);
        }
        if (progress && cellDetail !== progress && !cellDetail?.includes(progress) && progress !== sweep.progressText) {
            detailParts.push(progress);
        }
        if (sweep.stopRequested) {
            detailParts.push('Stopping after the current run…');
        }
        if (sweep.progressText) {
            title = sweep.progressText;
        }
        detail = detailParts.length > 0 ? detailParts.join(' · ') : runningDetail;
    }
    const canInterrupt =
        liveSession &&
        activity.activeCount > 0 &&
        (activity.activeHandle !== undefined || activity.activeCellNumber !== undefined) &&
        !(input.selectedKernel && input.selectedKernel.implementsInterrupt === false);
    const actions = compactActions([
        activity.activeHandle !== undefined
            ? makeCommandAction(input, 'jump-to-running', RUNTIME_COMMANDS.jumpToRunning, 'Jump to Running', 'Jump to Running')
            : undefined,
        sweep && !sweep.stopRequested ? sweepStopAction() : undefined,
        canInterrupt ? interruptCommandAction(input) : undefined
    ]);
    const defaultAnnouncement: RuntimeAnnouncementDescriptor | undefined =
        activity.activeCount === 1 && activity.activeHandle !== undefined
            ? {
                  key: `started:${activity.activeHandle}`,
                  text: activity.activeCellNumber ? `Started Cell ${activity.activeCellNumber}.` : 'Started executing a cell.'
              }
            : undefined;
    const announcement: RuntimeAnnouncementDescriptor | undefined =
        sweep && sweep.stopRequested ? { key: 'sweep-stopping', text: 'Stopping after the current run…' } : defaultAnnouncement;
    // A bare "Running" row with no cell, progress or Jump action duplicates the
    // selector and adds noise; hide it while keeping the state/activity model.
    const usefulRunning =
        actions.length > 0 ||
        !!sweep ||
        cellNumber !== undefined ||
        (progress !== undefined && progress.length > 0) ||
        activity.activeCount > 1;
    return {
        ...base,
        state: 'running',
        visible: usefulRunning,
        tone: 'progress',
        title,
        ...(detail ? { detail } : {}),
        actions,
        icon: 'codicon-play',
        ...(announcement ? { announcement } : {})
    };
}

function buildSessionErrorPresentation(
    input: RuntimePresentationInput,
    base: Omit<RuntimePresentation, 'state' | 'visible' | 'tone' | 'title' | 'detail' | 'actions' | 'icon'>,
    error: RuntimeSessionErrorPresentation,
    liveSession: boolean,
    targetName: string | undefined
): RuntimePresentation {
    const recoveryActions = (options: {
        readonly includeSelect?: boolean;
        readonly includeChoose?: boolean;
        readonly includeInstall?: boolean;
        readonly includeRestart?: boolean;
        readonly includeShutdown?: boolean;
        readonly includeRefresh?: boolean;
        readonly primary?: 'select' | 'choose' | 'install' | 'restart';
    }): RuntimeActionDescriptor[] => {
        const candidates: Array<{
            readonly key: 'select' | 'choose' | 'install' | 'restart' | 'shutdown' | 'refresh';
            readonly descriptor?: RuntimeActionDescriptor;
        }> = [
            {
                key: 'select',
                descriptor:
                    options.includeSelect !== false
                        ? selectKernelAction(input, options.primary === 'select' ? 'primary' : undefined)
                        : undefined
            },
            {
                key: 'choose',
                descriptor:
                    options.includeChoose === true
                        ? chooseEnvironmentAction(input, options.primary === 'choose' ? 'primary' : undefined)
                        : undefined
            },
            {
                key: 'install',
                descriptor:
                    options.includeInstall === true
                        ? makeCommandAction(
                              input,
                              'install-support',
                              RUNTIME_COMMANDS.installSupport,
                              'Install Notebook Support',
                              'Install Notebook Support',
                              { variant: options.primary === 'install' ? 'primary' : undefined }
                          )
                        : undefined
            },
            {
                key: 'restart',
                descriptor:
                    options.includeRestart === true
                        ? withVariant(restartAction(input), options.primary === 'restart' ? 'primary' : undefined)
                        : undefined
            },
            {
                key: 'shutdown',
                descriptor: options.includeShutdown === true ? shutdownAction(input) : undefined
            },
            {
                key: 'refresh',
                descriptor: options.includeRefresh === true ? refreshProviderAction(input, 'Refresh') : undefined
            }
        ];
        const primary = candidates.find((candidate) => candidate.key === options.primary && candidate.descriptor)?.descriptor;
        const ordered: Array<RuntimeActionDescriptor | undefined> = [
            primary,
            ...candidates.filter((candidate) => candidate.key !== options.primary).map((candidate) => candidate.descriptor)
        ];
        const seen = new Set<string>();
        const result: RuntimeActionDescriptor[] = [];
        for (const descriptor of ordered) {
            if (!descriptor || seen.has(descriptor.id)) {
                continue;
            }
            seen.add(descriptor.id);
            result.push(descriptor);
        }
        return result;
    };
    switch (error.code) {
        case 'kernelExited':
        case 'transportLost':
        case 'disconnected': {
            const title =
                error.code === 'transportLost'
                    ? 'Notebook session disconnected'
                    : error.code === 'disconnected'
                      ? 'Notebook kernel disconnected'
                      : 'Notebook kernel exited';
            const detail = `${error.message} Last output is preserved; code is not replayed automatically.`;
            const announcement: RuntimeAnnouncementDescriptor = {
                key: `crashed:${error.code}:${error.message}`,
                text: `${title}.`
            };
            return {
                ...base,
                state: 'session-error',
                visible: true,
                tone: 'error',
                title,
                detail: boundText(detail, 320),
                actions: recoveryActions({
                    includeSelect: true,
                    includeChoose: true,
                    includeRestart: true,
                    includeShutdown: liveSession,
                    primary: selectKernelAction(input) ? 'select' : 'choose'
                }),
                icon: 'codicon-error',
                announcement
            };
        }
        case 'setupRequired': {
            const label = error.targetName ? ` for ${error.targetName}` : '';
            return {
                ...base,
                state: 'session-error',
                visible: true,
                tone: 'error',
                title: 'Notebook support is missing',
                detail: boundText(`${error.message} Install notebook support${label} and recheck.`, 320),
                actions: recoveryActions({
                    includeSelect: false,
                    includeChoose: true,
                    includeInstall: true,
                    primary: 'install'
                }),
                icon: 'codicon-error'
            };
        }
        case 'unsupported': {
            return {
                ...base,
                state: 'session-error',
                visible: true,
                tone: 'warning',
                title: 'Notebook environment is not supported',
                detail: error.message,
                actions: recoveryActions({
                    includeSelect: chooseEnvironmentAction(input) ? false : true,
                    includeChoose: true,
                    includeRefresh: false,
                    primary: 'choose'
                }),
                icon: 'codicon-warning'
            };
        }
        case 'staleTarget':
        case 'unavailableTarget': {
            const title = error.code === 'staleTarget' ? 'This environment changed' : 'No compatible Python environment';
            const detail =
                error.code === 'staleTarget'
                    ? 'Choose the updated environment, then run the cell again. Your existing outputs are preserved.'
                    : boundText(error.message, 320);
            return {
                ...base,
                state: 'session-error',
                visible: true,
                tone: 'warning',
                title,
                detail,
                actions: recoveryActions({
                    includeSelect: chooseEnvironmentAction(input) ? false : true,
                    includeChoose: true,
                    includeRefresh: true,
                    primary: 'choose'
                }),
                icon: 'codicon-warning'
            };
        }
        case 'interrupted': {
            return {
                ...base,
                state: 'session-error',
                visible: true,
                tone: 'warning',
                title: 'Execution interrupted',
                detail: error.message,
                actions: recoveryActions({
                    includeSelect: false,
                    includeRestart: liveSession,
                    includeShutdown: liveSession
                }),
                icon: 'codicon-debug-stop',
                announcement: { key: `stopped:interrupted:${error.message}`, text: 'Notebook execution stopped.' }
            };
        }
        default: {
            const title =
                error.code === 'busy'
                    ? 'Notebook session is busy'
                    : error.code === 'timeout'
                      ? 'Notebook operation timed out'
                      : 'Notebook session error';
            const detail = targetName ? `${error.message}` : error.message;
            return {
                ...base,
                state: 'session-error',
                visible: true,
                tone: 'error',
                title,
                detail: boundText(detail, 320),
                actions: recoveryActions({
                    includeSelect: true,
                    includeChoose: !selectKernelAction(input),
                    includeRestart: liveSession,
                    includeShutdown: liveSession,
                    primary: 'select'
                }),
                icon: 'codicon-error'
            };
        }
    }
}

// -----------------------------------------------------------------------------
// Action invocation helpers
// -----------------------------------------------------------------------------

/**
 * Resolve command arguments for a runtime banner action. The host resolves the
 * model/cell objects; no execution happens unless the command itself runs.
 */
export function resolveRuntimeActionArgs(
    actionDescriptor: RuntimeActionDescriptor,
    context: { readonly model: unknown; getCellByHandle(handle: number): unknown }
): unknown[] {
    if (actionDescriptor.commandId === RUNTIME_COMMANDS.selectKernel) {
        return [context.model];
    }
    if (actionDescriptor.commandId === RUNTIME_COMMANDS.executeCell) {
        if (actionDescriptor.targetHandle === undefined) {
            return [];
        }
        const cell = context.getCellByHandle(actionDescriptor.targetHandle);
        if (!cell) {
            return [];
        }
        return [context.model, cell];
    }
    return [];
}

// -----------------------------------------------------------------------------
// View-scoped source-provenance and queue tracker
// -----------------------------------------------------------------------------

interface InternalExecutionRun {
    readonly token: number;
    readonly handle: number;
    readonly execution: object;
    readonly source: string;
    reachedExecuting: boolean;
}

export interface RuntimeSkippedAfterFailure {
    readonly count: number;
    readonly failedHandle: number;
}

function sessionTargetKey(state: RuntimeSessionStateLike | undefined): string {
    if (state?.target && typeof state.target.id === 'string' && state.target.id.length > 0) {
        return `${state.target.id}@${typeof state.target.revision === 'string' ? state.target.revision : ''}`;
    }
    return 'no-target';
}

function sessionTokenValue(state: RuntimeSessionStateLike | undefined): string | undefined {
    if (state?.session && typeof state.session.sessionId === 'string' && state.session.sessionId.length > 0) {
        return `${state.session.sessionId}#${typeof state.session.generation === 'number' ? state.session.generation : 0}`;
    }
    return undefined;
}

/**
 * In-memory, view-scoped tracker.
 *
 * Captures cell source versions at observed execution transitions and compares
 * them with the current source only after an execution completes. All state is
 * keyed by the live model instance and execution object; stale/delayed events
 * from a previous run, generation, target switch or reopened model are ignored.
 */
export class NotebookRuntimeTracker {
    private model?: RuntimeNotebookModelLike;
    private uri?: string;
    private targetKey = '';
    private sessionToken?: string;
    private epoch = 0;
    private nextToken = 0;
    private disposed = false;
    private readonly activeRunsByHandle = new Map<number, InternalExecutionRun>();
    private readonly activeRunsByToken = new Map<number, InternalExecutionRun>();
    private readonly outputSources = new Map<number, string>();
    private queueSnapshot?: { readonly targetKey: string; readonly handles: readonly number[] };
    private skipped?: RuntimeSkippedAfterFailure;

    isDisposed(): boolean {
        return this.disposed;
    }

    /** Create a fresh tracker for a new component/effect lifetime. */
    reset(): void {
        this.model = undefined;
        this.uri = undefined;
        this.targetKey = '';
        this.sessionToken = undefined;
        this.epoch += 1;
        this.activeRunsByHandle.clear();
        this.activeRunsByToken.clear();
        this.outputSources.clear();
        this.queueSnapshot = undefined;
        this.skipped = undefined;
    }

    dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        this.reset();
    }

    setModel(model: RuntimeNotebookModelLike, uri?: string): void {
        if (this.disposed || !model) {
            return;
        }
        const nextUri = uri ?? (model.uri ? model.uri.toString() : '');
        if (this.model === model && this.uri === nextUri) {
            return;
        }
        this.reset();
        this.disposed = false;
        this.model = model;
        this.uri = nextUri;
    }

    private isCurrentModel(model: RuntimeNotebookModelLike, uri?: string): boolean {
        if (this.disposed || !this.model || this.model !== model) {
            return false;
        }
        if (uri !== undefined && this.uri !== undefined && uri !== this.uri) {
            return false;
        }
        return true;
    }

    /** Observe identity-checked session state, session identity and queue handles. */
    observeSession(
        model: RuntimeNotebookModelLike,
        sessionState: RuntimeSessionStateLike | undefined,
        options?: { readonly hasPendingExecutions?: boolean }
    ): void {
        if (!this.isCurrentModel(model)) {
            return;
        }
        if (sessionState && typeof sessionState.notebookUri === 'string' && sessionState.notebookUri !== this.uri) {
            return;
        }
        const nextTargetKey = sessionTargetKey(sessionState);
        const nextToken = sessionTokenValue(sessionState);
        const targetChanged = nextTargetKey !== this.targetKey;
        // Assigning the first bound target to a notebook that had none keeps
        // queued work observed before the request was dispatched; switching
        // away from an existing target clears it.
        const targetAssignmentFromNone =
            (this.targetKey === '' || this.targetKey === 'no-target') &&
            nextTargetKey !== 'no-target' &&
            this.sessionToken === undefined &&
            nextToken === undefined;
        // A first session binding for the same target (no prior token) keeps
        // queued/active work observed while the session was starting; a token
        // change (restart) or disappearance (crash/shutdown) starts fresh.
        const sessionChanged = this.sessionToken !== undefined && this.sessionToken !== nextToken;
        if ((targetChanged && !targetAssignmentFromNone) || sessionChanged) {
            this.epoch += 1;
            this.activeRunsByHandle.clear();
            this.activeRunsByToken.clear();
            this.queueSnapshot = undefined;
            this.skipped = undefined;
        }
        this.targetKey = nextTargetKey;
        this.sessionToken = nextToken;
        const active = uniqueFiniteNumbers(sessionState?.activeCellHandles);
        const queued = uniqueFiniteNumbers(sessionState?.queuedCellHandles).filter((handle) => !active.includes(handle));
        // A new run clears any previous stale marker for the active cell when
        // the execution clears/replaces its outputs.
        for (const handle of active) {
            this.outputSources.delete(handle);
        }
        const observed: number[] = [];
        for (const handle of [...active, ...queued]) {
            if (!observed.includes(handle)) {
                observed.push(handle);
            }
        }
        if (observed.length === 0) {
            if (options?.hasPendingExecutions !== true) {
                this.queueSnapshot = undefined;
            }
            return;
        }
        const modelHandles = new Set(model.cells.map((cell) => cell.handle));
        const snapshot = this.queueSnapshot;
        const snapshotValid =
            !!snapshot &&
            (snapshot.targetKey === nextTargetKey || (targetAssignmentFromNone && snapshot.targetKey === 'no-target')) &&
            snapshot.handles.every((handle) => modelHandles.has(handle));
        if (!snapshot || !snapshotValid) {
            this.queueSnapshot = { targetKey: nextTargetKey, handles: observed };
            return;
        }
        const missing = observed.filter((handle) => !snapshot.handles.includes(handle));
        if (missing.length > 0) {
            const overlaps = observed.some((handle) => snapshot.handles.includes(handle));
            this.queueSnapshot = overlaps
                ? { targetKey: nextTargetKey, handles: [...snapshot.handles, ...missing] }
                : { targetKey: nextTargetKey, handles: observed };
        }
    }

    /** Observe a live CellExecution object and capture source at first sight. */
    observeExecution(model: RuntimeNotebookModelLike, handle: number, source: string, execution: unknown, state?: number): void {
        if (!this.isCurrentModel(model) || !execution || typeof execution !== 'object' || !Number.isFinite(handle)) {
            return;
        }
        const executionObject = execution as object;
        const existing = this.activeRunsByHandle.get(handle);
        if (existing && existing.execution === executionObject) {
            if (state === RUNTIME_EXECUTION_STATE_EXECUTING) {
                existing.reachedExecuting = true;
            }
            return;
        }
        if (existing) {
            this.activeRunsByToken.delete(existing.token);
        }
        // A new execution object is an explicit rerun: clear prior stale state
        // and any skipped-work note from a previous failure.
        this.outputSources.delete(handle);
        this.skipped = undefined;
        const run: InternalExecutionRun = {
            token: ++this.nextToken,
            handle,
            execution: executionObject,
            source,
            reachedExecuting: state === RUNTIME_EXECUTION_STATE_EXECUTING
        };
        this.activeRunsByHandle.set(handle, run);
        this.activeRunsByToken.set(run.token, run);
    }

    /**
     * Complete the exact observed execution object. A completion for a stale
     * execution object or from a previous session epoch is ignored.
     */
    completeExecution(
        model: RuntimeNotebookModelLike,
        handle: number,
        execution: unknown,
        sourceNow: string,
        options?: {
            readonly lastRunSuccess?: boolean;
            readonly queuedHandlesAtCompletion?: readonly number[];
        }
    ): void {
        if (!this.isCurrentModel(model) || !execution || typeof execution !== 'object') {
            return;
        }
        const executionObject = execution as object;
        const run = this.activeRunsByHandle.get(handle);
        if (!run || run.execution !== executionObject) {
            return;
        }
        this.activeRunsByHandle.delete(handle);
        this.activeRunsByToken.delete(run.token);
        if (run.reachedExecuting) {
            this.outputSources.set(handle, run.source);
        }
        if (options?.lastRunSuccess === false) {
            const queued = uniqueFiniteNumbers(options.queuedHandlesAtCompletion).filter((candidate) => candidate !== handle);
            if (queued.length > 0) {
                this.skipped = { count: queued.length, failedHandle: handle };
            }
        }
        // `sourceNow` is intentionally not stored: provenance is the source
        // snapshot captured when the execution ran; stale is derived by
        // comparing it with the live source later.
        void sourceNow;
    }

    getActiveExecution(model: RuntimeNotebookModelLike, handle: number): object | undefined {
        if (!this.isCurrentModel(model)) {
            return undefined;
        }
        return this.activeRunsByHandle.get(handle)?.execution;
    }

    getQueueSnapshot(): readonly number[] | undefined {
        return this.queueSnapshot?.handles;
    }

    getOutputSource(model: RuntimeNotebookModelLike, handle: number): string | undefined {
        if (!this.isCurrentModel(model)) {
            return undefined;
        }
        return this.outputSources.get(handle);
    }

    getSkippedAfterFailure(): RuntimeSkippedAfterFailure | undefined {
        return this.skipped;
    }

    getStaleHandles(model: RuntimeNotebookModelLike): number[] {
        if (!this.isCurrentModel(model)) {
            return [];
        }
        const result: number[] = [];
        for (const cell of model.cells) {
            const source = this.outputSources.get(cell.handle);
            if (source === undefined) {
                continue;
            }
            if (readRuntimeCellSource(cell) !== source && cellHasOutputs(cell)) {
                result.push(cell.handle);
            }
        }
        return result;
    }

    hasActiveRuns(): boolean {
        return this.activeRunsByHandle.size > 0;
    }
}

// -----------------------------------------------------------------------------
// Accessibility announcements
// -----------------------------------------------------------------------------

const ACTIVE_STATES: ReadonlySet<RuntimeStateKind> = new Set([
    'starting',
    'queued',
    'running',
    'interrupting',
    'restarting',
    'shutting-down'
]);

/**
 * Emits one announcement per meaningful transition. Stream updates and
 * re-renders with the same state never produce a duplicate announcement.
 */
export class RuntimeAnnouncementTracker {
    private lastKey = '';
    private wasActive = false;

    reset(): void {
        this.lastKey = '';
        this.wasActive = false;
    }

    next(presentation: RuntimePresentation): string | undefined {
        const isActive = ACTIVE_STATES.has(presentation.state);
        const wasActive = this.wasActive;
        this.wasActive = isActive;

        let key = '';
        let text = '';
        if (presentation.announcement) {
            key = presentation.announcement.key;
            text = presentation.announcement.text;
        } else if (!isActive && wasActive && presentation.sessionStatus === 'stopped') {
            key = 'session-stopped';
            text = 'Notebook session stopped.';
        }
        if (!key || key === this.lastKey) {
            return undefined;
        }
        this.lastKey = key;
        return boundText(text, 240);
    }
}

// -----------------------------------------------------------------------------
// Event subscription coordinator
// -----------------------------------------------------------------------------

export interface RuntimeDisposableLike {
    dispose(): void;
}

export interface RuntimeEventLike {
    (listener: (...args: any[]) => void): unknown;
}

export interface RuntimeCellExecutionLike {
    readonly state?: number;
    readonly cellHandle?: number;
    readonly onDidComplete?: RuntimeEventLike;
}

export interface RuntimeExecutionServiceLike {
    readonly onDidChangeExecution?: RuntimeEventLike;
    getCellExecution?(cellUri: unknown): RuntimeCellExecutionLike | undefined;
}

export interface RuntimeSessionServiceLike {
    readonly onDidChangeSessions?: RuntimeEventLike;
    getSessionState(uri: RuntimeUriLike): RuntimeSessionStateLike | undefined;
}

export interface RuntimeKernelServiceLike {
    readonly onDidChangeSelectedKernel?: RuntimeEventLike;
    readonly onDidAddKernel?: RuntimeEventLike;
    readonly onDidRemoveKernel?: RuntimeEventLike;
    readonly onDidChangeNotebookAffinity?: RuntimeEventLike;
    readonly onDidChangeAffinity?: RuntimeEventLike;
    getSelectedNotebookKernel?(notebook: unknown): RuntimeKernelLike | undefined;
    getSelectedOrSuggestedKernel?(notebook: unknown): RuntimeKernelLike | undefined;
}

export interface RuntimeContextServiceLike {
    readonly onDidChange?: RuntimeEventLike;
}

export interface RuntimeEventAttachmentOptions {
    readonly model: RuntimeNotebookModelLike;
    readonly tracker: NotebookRuntimeTracker;
    readonly schedule: () => void;
    readonly readSessionState: () => RuntimeSessionStateLike | undefined;
    readonly sessionService?: RuntimeSessionServiceLike;
    readonly executionStateService?: RuntimeExecutionServiceLike;
    readonly kernelService?: RuntimeKernelServiceLike;
    readonly contextKeyService?: RuntimeContextServiceLike;
    readonly kernelController?: {
        readonly onDidChangeReadiness?: RuntimeEventLike;
    };
    readonly onModelDisposed?: () => void;
}

export interface RuntimeEventAttachment {
    dispose(): void;
    syncNow(): void;
}

function toDisposer(result: unknown): (() => void) | undefined {
    if (!result) {
        return undefined;
    }
    if (typeof result === 'object' && typeof (result as { dispose?: unknown }).dispose === 'function') {
        const disposable = result as RuntimeDisposableLike;
        return () => {
            try {
                disposable.dispose();
            } catch {
                // Ignore disposal failures from already-disposed services.
            }
        };
    }
    if (typeof result === 'function') {
        return () => {
            try {
                (result as () => void)();
            } catch {
                // Ignore disposal failures from already-disposed services.
            }
        };
    }
    return undefined;
}

function listen(eventLike: unknown, listener: (...args: any[]) => void, disposers: Array<() => void>): void {
    if (typeof eventLike !== 'function') {
        return;
    }
    try {
        const result = (eventLike as RuntimeEventLike)(listener);
        const dispose = toDisposer(result);
        if (dispose) {
            disposers.push(dispose);
        }
    } catch {
        // Optional event unavailable in this host.
    }
}

function executionEventAppliesToNotebook(event: unknown, uri: string): boolean {
    if (!event || typeof event !== 'object') {
        return false;
    }
    const candidate = event as {
        notebook?: { toString?: () => string };
        affectsNotebook?: (notebook: string) => boolean;
    };
    if (candidate.notebook && typeof candidate.notebook.toString === 'function') {
        try {
            return candidate.notebook.toString() === uri;
        } catch {
            return false;
        }
    }
    if (typeof candidate.affectsNotebook === 'function') {
        try {
            return candidate.affectsNotebook(uri) === true;
        } catch {
            return false;
        }
    }
    return false;
}

/**
 * Attach all runtime status subscriptions for one notebook editor. The
 * returned attachment disposes every service listener, execution listener,
 * timer-free watcher and model subscription; late events are ignored.
 */
export function attachRuntimeEvents(options: RuntimeEventAttachmentOptions): RuntimeEventAttachment {
    const { model, tracker } = options;
    const uri = model.uri.toString();
    tracker.setModel(model, uri);
    let disposed = false;
    const disposers: Array<() => void> = [];

    const cellUriFor = (cell: RuntimeCellLike): unknown => (cell as { uri?: unknown }).uri;

    const scanPendingExecutions = (): boolean => {
        let found = false;
        const service = options.executionStateService;
        if (!service || typeof service.getCellExecution !== 'function') {
            return tracker.hasActiveRuns();
        }
        for (const cell of model.cells) {
            const cellUri = cellUriFor(cell);
            if (!cellUri) {
                continue;
            }
            try {
                if (service.getCellExecution(cellUri)) {
                    found = true;
                    break;
                }
            } catch {
                // Ignore cells that are not valid execution targets.
            }
        }
        return found || tracker.hasActiveRuns();
    };

    const syncNow = (): void => {
        if (disposed) {
            return;
        }
        const sessionState = options.readSessionState();
        tracker.observeSession(model, sessionState, { hasPendingExecutions: scanPendingExecutions() });
    };

    const completeExecution = (handle: number, execution: unknown): void => {
        if (disposed) {
            return;
        }
        const cell = findRuntimeCell(model.cells, handle);
        if (!cell) {
            return;
        }
        const sessionState = options.readSessionState();
        const queued = Array.isArray(sessionState?.queuedCellHandles) ? sessionState.queuedCellHandles : [];
        const lastRunSuccess = cell.internalMetadata?.lastRunSuccess;
        tracker.completeExecution(model, handle, execution, readRuntimeCellSource(cell), {
            ...(lastRunSuccess !== undefined ? { lastRunSuccess } : {}),
            queuedHandlesAtCompletion: queued
        });
    };

    const observeExecution = (handle: number, execution: RuntimeCellExecutionLike): void => {
        const cell = findRuntimeCell(model.cells, handle);
        if (!cell) {
            return;
        }
        const state = typeof execution.state === 'number' ? execution.state : undefined;
        tracker.observeExecution(model, handle, readRuntimeCellSource(cell), execution, state);
    };

    const isExecutionStillLive = (cell: RuntimeCellLike, execution: object): boolean => {
        const service = options.executionStateService;
        const cellUri = cellUriFor(cell);
        if (!service || typeof service.getCellExecution !== 'function' || !cellUri) {
            return false;
        }
        try {
            return service.getCellExecution(cellUri) === execution;
        } catch {
            return false;
        }
    };

    const isReportedExecutionCurrent = (cell: RuntimeCellLike, execution: object): boolean => {
        const service = options.executionStateService;
        const cellUri = cellUriFor(cell);
        if (!service || typeof service.getCellExecution !== 'function' || !cellUri) {
            return true;
        }
        try {
            return service.getCellExecution(cellUri) === execution;
        } catch {
            return false;
        }
    };

    const scanExistingExecutions = (): void => {
        const service = options.executionStateService;
        if (!service || typeof service.getCellExecution !== 'function') {
            return;
        }
        for (const cell of model.cells) {
            const cellUri = cellUriFor(cell);
            if (!cellUri) {
                continue;
            }
            try {
                const execution = service.getCellExecution(cellUri);
                if (execution) {
                    observeExecution(cell.handle, execution);
                }
            } catch {
                // Ignore cells that are not valid execution targets.
            }
        }
    };

    // Model events: content changes schedule coalesced renders; metadata is never mutated here.
    listen(model.onDidChangeContent, () => options.schedule(), disposers);
    listen(model.onContentChanged, () => options.schedule(), disposers);
    listen(model.onDidChangeReadOnly, () => options.schedule(), disposers);
    listen(
        model.onDidDispose,
        () => {
            options.onModelDisposed?.();
            syncNow();
            options.schedule();
        },
        disposers
    );
    listen(
        options.sessionService?.onDidChangeSessions,
        () => {
            syncNow();
            options.schedule();
        },
        disposers
    );
    listen(
        options.executionStateService?.onDidChangeExecution,
        (event: unknown) => {
            if (disposed) {
                return;
            }
            if (!executionEventAppliesToNotebook(event, uri)) {
                return;
            }
            const candidate = event as { cellHandle?: unknown; changed?: unknown };
            const handle = asFiniteNumber(candidate.cellHandle);
            if (handle === undefined) {
                options.schedule();
                return;
            }
            const cell = findRuntimeCell(model.cells, handle);
            if (!cell) {
                // A late event for a removed/replaced cell must never attach to another cell.
                syncNow();
                options.schedule();
                return;
            }
            syncNow();
            const changed = candidate.changed as RuntimeCellExecutionLike | undefined;
            if (changed && typeof changed === 'object') {
                if (!isReportedExecutionCurrent(cell, changed)) {
                    // A delayed event for an execution object that is no
                    // longer the live execution for this cell must not attach
                    // to a replacement run or reopened model.
                    options.schedule();
                    return;
                }
                observeExecution(handle, changed);
            } else {
                // Completion event: only complete the execution object we
                // observed if the service no longer reports it as live. A
                // delayed completion for an older run cannot attach to a newer
                // execution object for the same handle.
                const activeExecution = tracker.getActiveExecution(model, handle);
                if (activeExecution && !isExecutionStillLive(cell, activeExecution)) {
                    completeExecution(handle, activeExecution);
                }
            }
            options.schedule();
        },
        disposers
    );
    listen(options.kernelService?.onDidChangeSelectedKernel, () => options.schedule(), disposers);
    listen(options.kernelService?.onDidAddKernel, () => options.schedule(), disposers);
    listen(options.kernelService?.onDidRemoveKernel, () => options.schedule(), disposers);
    listen(
        options.kernelService?.onDidChangeNotebookAffinity ?? options.kernelService?.onDidChangeAffinity,
        () => options.schedule(),
        disposers
    );
    listen(options.contextKeyService?.onDidChange, () => options.schedule(), disposers);
    listen(options.kernelController?.onDidChangeReadiness, () => options.schedule(), disposers);

    scanExistingExecutions();
    syncNow();
    options.schedule();

    return {
        syncNow,
        dispose(): void {
            if (disposed) {
                return;
            }
            disposed = true;
            for (const dispose of disposers.splice(0)) {
                try {
                    dispose();
                } catch {
                    // Ignore disposal failures from already-disposed services.
                }
            }
        }
    };
}
