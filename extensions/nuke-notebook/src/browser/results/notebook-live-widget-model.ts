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
 * Pure placement, conversion and interaction model for opt-in live ipywidgets.
 *
 * Placement fails closed: only the first output in the widget's originating
 * cell may host a live control, only while the workspace is trusted and the
 * active session generation is eligible. Other views keep passive mirrors.
 * Interactive changes are coalesced/rate-limited, wait for the kernel's state
 * echo and never replay on renders or retries.
 *
 * @module nuke-notebook/browser/results
 */

import { NOTEBOOK_WIDGET_LIMITS, NOTEBOOK_WIDGET_PROTOCOL_VERSION } from '../../common/nuke-notebook-protocol';
import type {
    LiveWidgetIntent,
    LiveWidgetIntentResult,
    LiveWidgetState,
    NotebookError,
    SessionRef,
    SessionStatus
} from '../../common/nuke-notebook-protocol';
import { parseWidgetViewReference, WIDGET_VIEW_MIME } from './notebook-passive-widget';
import type { PassiveWidgetSummary } from './notebook-passive-widget';

export const LIVE_WIDGET_BADGE = 'Live · changes can run Python';
export const LIVE_WIDGET_ENABLE_WARNING =
    'Changing live controls can run arbitrary Python callbacks registered by the notebook author, including code that changes files or kernel state.';
export const LIVE_WIDGET_STALE_NOTE = 'Changing a live control can run Python callbacks and make variable/result snapshots stale.';
export const LIVE_WIDGET_RATE_LIMIT_MS = Math.max(100, Math.ceil(1000 / NOTEBOOK_WIDGET_LIMITS.maxUpdatesPerSecond));

export interface LiveWidgetOutputIdentityView {
    readonly documentKey: string;
    readonly cellHandle: number;
    readonly outputId: string;
}

export interface LiveWidgetSnapshotLike {
    readonly trusted: boolean;
    readonly status: SessionStatus;
    readonly session?: SessionRef;
    readonly supported: boolean;
    readonly enabled: boolean;
    readonly busy?: boolean;
    readonly generation?: number;
    readonly models: readonly LiveWidgetState[];
}

export interface LiveWidgetSessionStateLike {
    readonly status: SessionStatus;
    readonly session?: SessionRef;
    readonly pendingInput?: unknown;
    readonly activeCellHandles?: readonly number[];
    readonly queuedCellHandles?: readonly number[];
}

export type LiveWidgetPlacementReason =
    | 'unsupported-projection'
    | 'model-mismatch'
    | 'untrusted'
    | 'not-live'
    | 'unsupported'
    | 'origin-mismatch'
    | 'kind-mismatch'
    | 'duplicate'
    | 'missing-output'
    | 'mirror'
    | 'session-inactive'
    | 'generation-mismatch'
    | 'status-inactive';

export type LiveWidgetPlacement =
    | { readonly mode: 'passive'; readonly reason: LiveWidgetPlacementReason; readonly widget?: LiveWidgetState }
    | { readonly mode: 'opt-in'; readonly reason: 'not-enabled'; readonly widget: LiveWidgetState }
    | {
          readonly mode: 'live';
          readonly widget: LiveWidgetState;
          readonly disabledReason?: string;
          readonly busy: boolean;
      };

export interface LiveWidgetPlacementOptions {
    /** Host-owned single-owner guard for split editors; false forces a passive mirror. */
    readonly allowLiveControl?: boolean;
    readonly context?: 'inline' | 'results' | 'pin' | 'compare' | 'mirror';
}

export interface LiveWidgetAvailability {
    readonly status: SessionStatus;
    readonly trusted: boolean;
    readonly enabled: boolean;
    readonly pendingInput?: boolean;
    readonly busyActivity?: boolean;
}

/** Human-readable reason a live control is disabled, or undefined when active. */
export function liveWidgetDisabledReason(
    widget: Pick<LiveWidgetState, 'disabled'>,
    availability: LiveWidgetAvailability
): string | undefined {
    if (!availability.trusted) {
        return 'Live controls require a trusted workspace.';
    }
    if (!availability.enabled) {
        return 'Live controls are off for this session.';
    }
    if (widget.disabled) {
        return 'This widget is disabled by the notebook author.';
    }
    if (availability.pendingInput) {
        return 'Kernel is waiting for input. Controls resume when the prompt is answered.';
    }
    switch (availability.status) {
        case 'busy':
            return 'Kernel is busy. Controls resume when idle.';
        case 'interrupting':
            return 'Kernel is interrupting. Controls resume when idle.';
        case 'starting':
            return 'Kernel is starting. Controls resume when ready.';
        case 'restarting':
            return 'Kernel is restarting. Controls resume when ready.';
        case 'shuttingDown':
            return 'Kernel is shutting down.';
        case 'stopped':
            return 'Kernel is stopped. Run a cell or start a kernel to use live controls.';
        case 'failed':
            return 'Kernel session failed. Live controls are unavailable.';
        case 'ready':
            break;
        default:
            return 'Kernel session is not ready.';
    }
    if (availability.busyActivity) {
        return 'Kernel is busy. Controls resume when idle.';
    }
    return undefined;
}

function liveWidgetKindMatchesSummary(widget: LiveWidgetState, summary: PassiveWidgetSummary): boolean {
    if (widget.kind !== summary.kind || widget.modelName !== summary.modelName) {
        return false;
    }
    if (widget.kind === 'slider' && summary.kind === 'slider') {
        return widget.numericKind === summary.numericKind;
    }
    return true;
}

function sameOutputIdentity(output: LiveWidgetOutputRecordLike, record: LiveWidgetOutputRecordLike): boolean {
    if (output.documentKey !== record.documentKey || output.cellHandle !== record.cellHandle || output.outputId !== record.outputId) {
        return false;
    }
    const outputRevision = output.identity?.payloadRevision;
    const recordRevision = record.identity?.payloadRevision;
    if (outputRevision !== undefined || recordRevision !== undefined) {
        return outputRevision === recordRevision;
    }
    return true;
}

/**
 * Resolve whether one output record may host the single live control for a
 * widget. Everything else (other cells, duplicate displays, results/pins/
 * compare mirrors, untrusted workspaces, stale generations, inactive status)
 * stays passive.
 */
export function resolveLiveWidgetPlacement(
    outputs: readonly (LiveWidgetOutputRecordLike | undefined)[],
    record: LiveWidgetOutputRecordLike,
    liveState: LiveWidgetSnapshotLike | undefined,
    sessionState: LiveWidgetSessionStateLike | undefined,
    modelId?: string,
    options: LiveWidgetPlacementOptions = {}
): LiveWidgetPlacement {
    if (options.allowLiveControl === false || (options.context !== undefined && options.context !== 'inline')) {
        return { mode: 'passive', reason: 'mirror' };
    }
    const projection = record.projection;
    const summary = projection && projection.kind === 'widget' ? projection.widget : undefined;
    const recordModelId = liveWidgetModelIdForRecord(record);
    if (!summary && !recordModelId) {
        return { mode: 'passive', reason: 'unsupported-projection' };
    }
    const effectiveModelId = modelId ?? recordModelId;
    if (!effectiveModelId || recordModelId !== effectiveModelId) {
        return { mode: 'passive', reason: 'model-mismatch' };
    }
    if (!record.workspaceTrusted) {
        return { mode: 'passive', reason: 'untrusted' };
    }
    if (!liveState) {
        return { mode: 'passive', reason: 'not-live' };
    }
    if (liveState.trusted !== true) {
        return { mode: 'passive', reason: 'untrusted' };
    }
    if (liveState.supported !== true) {
        return { mode: 'passive', reason: 'unsupported' };
    }
    const matching = liveState.models.filter((candidate) => candidate.modelId === effectiveModelId);
    if (matching.length === 0) {
        return { mode: 'passive', reason: 'not-live' };
    }
    const originMatches = matching.filter((candidate) => candidate.origin.cellHandle === record.cellHandle);
    if (originMatches.length === 0) {
        return { mode: 'passive', reason: 'origin-mismatch', widget: matching[0] };
    }
    const widget = originMatches.reduce(
        (latest, candidate) => (candidate.revision > latest.revision ? candidate : latest),
        originMatches[0]
    );
    if (summary && !liveWidgetKindMatchesSummary(widget, summary)) {
        return { mode: 'passive', reason: 'kind-mismatch', widget };
    }

    const matchesOutput = (output: LiveWidgetOutputRecordLike | undefined): boolean => {
        if (!output || output.documentKey !== record.documentKey) {
            return false;
        }
        if (output.cellHandle !== widget.origin.cellHandle) {
            return false;
        }
        const outputSummary = output.projection && output.projection.kind === 'widget' ? output.projection.widget : undefined;
        if (outputSummary && !liveWidgetKindMatchesSummary(widget, outputSummary)) {
            return false;
        }
        return liveWidgetModelIdForRecord(output) === effectiveModelId;
    };
    const currentOutputs = outputs ?? [];
    const firstMatching = currentOutputs.find(matchesOutput);
    if (!firstMatching) {
        // The originating output was cleared or replaced; stale records may not
        // keep live controls alive without a current matching output.
        return { mode: 'passive', reason: 'missing-output', widget };
    }
    const currentRecord = currentOutputs.find(
        (output): output is LiveWidgetOutputRecordLike => output !== undefined && sameOutputIdentity(output, record)
    );
    if (!currentRecord || !matchesOutput(currentRecord)) {
        return { mode: 'passive', reason: 'missing-output', widget };
    }
    if (!sameOutputIdentity(firstMatching, record)) {
        return { mode: 'passive', reason: 'duplicate', widget };
    }

    const liveSession = liveState.session;
    const activeSession = sessionState?.session;
    if (
        liveSession &&
        activeSession &&
        (liveSession.sessionId !== activeSession.sessionId || liveSession.generation !== activeSession.generation)
    ) {
        return { mode: 'passive', reason: 'generation-mismatch', widget };
    }
    if (liveState.generation !== undefined && activeSession && liveState.generation !== activeSession.generation) {
        return { mode: 'passive', reason: 'generation-mismatch', widget };
    }
    if (liveState.generation !== undefined && liveSession && liveState.generation !== liveSession.generation) {
        return { mode: 'passive', reason: 'generation-mismatch', widget };
    }
    const session = activeSession ?? liveSession;
    if (!session) {
        return { mode: 'passive', reason: 'session-inactive', widget };
    }
    if (liveSession && liveSession.generation !== session.generation) {
        return { mode: 'passive', reason: 'generation-mismatch', widget };
    }
    const status = sessionState?.status ?? liveState.status;
    if (status !== 'ready' && status !== 'busy' && status !== 'interrupting') {
        return { mode: 'passive', reason: 'status-inactive', widget };
    }
    if (liveState.enabled !== true) {
        return { mode: 'opt-in', reason: 'not-enabled', widget };
    }
    const busy =
        status === 'busy' ||
        status === 'interrupting' ||
        liveState.busy === true ||
        sessionState?.pendingInput !== undefined ||
        (sessionState?.activeCellHandles?.length ?? 0) > 0 ||
        (sessionState?.queuedCellHandles?.length ?? 0) > 0;
    const disabledReason =
        liveWidgetDisabledReason(widget, {
            status,
            trusted: true,
            enabled: true,
            pendingInput: sessionState?.pendingInput !== undefined,
            busyActivity:
                liveState.busy === true ||
                (sessionState?.activeCellHandles?.length ?? 0) > 0 ||
                (sessionState?.queuedCellHandles?.length ?? 0) > 0
        }) ?? undefined;
    return { mode: 'live', widget, ...(disabledReason ? { disabledReason } : {}), busy };
}

/** Convenience predicate: true for both opt-in prompts and active live controls. */
export function shouldRenderLiveControl(
    outputs: readonly (LiveWidgetOutputRecordLike | undefined)[],
    record: LiveWidgetOutputRecordLike,
    liveState: LiveWidgetSnapshotLike | undefined,
    sessionState: LiveWidgetSessionStateLike | undefined,
    modelId?: string,
    options: LiveWidgetPlacementOptions = {}
): boolean {
    return resolveLiveWidgetPlacement(outputs, record, liveState, sessionState, modelId, options).mode !== 'passive';
}

export interface LiveWidgetOutputRecordLike {
    readonly documentKey: string;
    readonly cellHandle: number;
    readonly outputId: string;
    readonly workspaceTrusted: boolean;
    readonly projection: { readonly kind: string; readonly widget?: PassiveWidgetSummary };
    /** Optional current notebook output identity revision; stale replaced records stay passive. */
    readonly identity?: { readonly payloadRevision?: string };
    /** Canonical bundle items, used to recognize a live widget-view reference without saved state. */
    readonly items?: readonly { readonly mime: string; readonly data: string; readonly encoding: string }[];
}

/**
 * Extract the widget view model id from a saved projection or, for freshly
 * executed outputs without saved metadata, from the canonical widget-view MIME
 * item. Returns undefined for non-widget outputs.
 */
export function liveWidgetModelIdForRecord(record: LiveWidgetOutputRecordLike | undefined): string | undefined {
    if (!record) {
        return undefined;
    }
    if (record.projection && record.projection.kind === 'widget' && record.projection.widget) {
        return record.projection.widget.modelId;
    }
    for (const item of record.items ?? []) {
        if (item.mime !== WIDGET_VIEW_MIME || item.encoding !== 'utf8') {
            continue;
        }
        const reference = parseWidgetViewReference(item.data);
        if (reference) {
            return reference.modelId;
        }
    }
    return undefined;
}

/** Convert live kernel state into the bounded passive summary used by mirrors. */
export function liveWidgetToPassiveSummary(widget: LiveWidgetState): PassiveWidgetSummary {
    const base = {
        modelId: widget.modelId,
        module: widget.module,
        modelName: widget.modelName,
        ...(widget.moduleVersion ? { moduleVersion: widget.moduleVersion } : {}),
        description: widget.kind === 'button' ? widget.description || 'Button' : widget.description,
        disabled: widget.disabled
    } as const;
    switch (widget.kind) {
        case 'slider':
            return {
                ...base,
                kind: 'slider',
                numericKind: widget.numericKind,
                value: widget.value,
                min: widget.min,
                max: widget.max,
                step: widget.step,
                valueOutOfRange: false
            };
        case 'checkbox':
            return { ...base, kind: 'checkbox', value: widget.value };
        case 'dropdown':
            return {
                ...base,
                kind: 'dropdown',
                options: widget.options.map((option) => ({ label: option.label, value: option.value })),
                ...(widget.value !== undefined ? { value: widget.value } : {}),
                selectedIndex: widget.selectedIndex
            };
        case 'button':
            return { ...base, kind: 'button' };
    }
}

function stepDecimals(step: number): number {
    if (!Number.isFinite(step) || step <= 0) {
        return 0;
    }
    const text = String(step).toLowerCase();
    const exponential = /^(\d+)(?:\.(\d+))?e([+-]?\d+)$/.exec(text);
    if (exponential) {
        const mantissaDecimals = exponential[2]?.length ?? 0;
        const exponent = Number.parseInt(exponential[3], 10);
        return Math.min(12, Math.max(0, mantissaDecimals - exponent));
    }
    const dot = text.indexOf('.');
    return dot >= 0 ? Math.min(12, text.length - dot - 1) : 0;
}

function roundToStepPrecision(value: number, step: number): number {
    const decimals = stepDecimals(step);
    if (decimals === 0) {
        return value;
    }
    const factor = 10 ** decimals;
    return Math.round(value * factor) / factor;
}

/** Normalize a slider value onto the model's bounded step grid. */
export function normalizeLiveSliderValue(widget: Extract<LiveWidgetState, { kind: 'slider' }>, raw: number): number | undefined {
    if (!Number.isFinite(raw)) {
        return undefined;
    }
    const clamped = Math.min(widget.max, Math.max(widget.min, raw));
    if (widget.numericKind === 'integer') {
        const steps = widget.step > 0 ? Math.round((clamped - widget.min) / widget.step) : 0;
        const snapped = widget.min + steps * widget.step;
        const bounded = Math.min(widget.max, Math.max(widget.min, snapped));
        return Number.isSafeInteger(bounded) ? bounded : Math.round(clamped);
    }
    if (widget.step > 0) {
        const steps = Math.round((clamped - widget.min) / widget.step);
        const snapped = roundToStepPrecision(widget.min + steps * widget.step, widget.step);
        return Math.min(widget.max, Math.max(widget.min, snapped));
    }
    return clamped;
}

function numbersMatch(left: number, right: number, integer: boolean): boolean {
    if (integer) {
        return left === right;
    }
    return Math.abs(left - right) <= Math.max(1e-9, Math.abs(left) * 1e-9);
}

/** Validate and build one numeric slider intent; invalid values return undefined. */
export function sliderIntentForValue(widget: LiveWidgetState, value: number): LiveWidgetIntent | undefined {
    if (widget.kind !== 'slider' || !Number.isFinite(value)) {
        return undefined;
    }
    const normalized = normalizeLiveSliderValue(widget, value);
    if (normalized === undefined) {
        return undefined;
    }
    if (widget.numericKind === 'integer' && !Number.isSafeInteger(normalized)) {
        return undefined;
    }
    return { kind: 'set-number', value: normalized };
}

export function checkboxIntentForValue(value: boolean): LiveWidgetIntent {
    return { kind: 'set-boolean', value };
}

export function dropdownIntentForIndex(index: number): LiveWidgetIntent {
    return { kind: 'select-option', index };
}

export function buttonClickIntent(): LiveWidgetIntent {
    return { kind: 'click' };
}

export function liveWidgetIntentMatchesState(widget: LiveWidgetState, intent: LiveWidgetIntent, state: LiveWidgetState): boolean {
    if (widget.kind !== state.kind || widget.modelName !== state.modelName) {
        return false;
    }
    switch (intent.kind) {
        case 'set-number':
            return (
                state.kind === 'slider' &&
                widget.kind === 'slider' &&
                numbersMatch(state.value, intent.value, widget.numericKind === 'integer')
            );
        case 'set-boolean':
            return state.kind === 'checkbox' && state.value === intent.value;
        case 'select-option':
            return state.kind === 'dropdown' && state.selectedIndex === intent.index;
        case 'click':
            return false;
    }
}

function pendingIntentValue(intent: LiveWidgetIntent): number | boolean | undefined {
    switch (intent.kind) {
        case 'set-number':
            return intent.value;
        case 'set-boolean':
            return intent.value;
        case 'select-option':
            return intent.index;
        case 'click':
            return undefined;
    }
}

function liveWidgetIntentKey(intent: LiveWidgetIntent): string {
    switch (intent.kind) {
        case 'set-number':
            return `number:${intent.value}`;
        case 'set-boolean':
            return `boolean:${intent.value}`;
        case 'select-option':
            return `option:${intent.index}`;
        case 'click':
            return 'click';
    }
}

/** Format one numeric live value without floating-point display noise. */
export function formatLiveWidgetNumber(value: number, numericKind: 'integer' | 'float', step?: number): string {
    if (numericKind === 'integer') {
        return String(Math.round(value));
    }
    if (step !== undefined && step > 0) {
        const decimals = stepDecimals(step);
        const fixed = value.toFixed(decimals);
        if (!fixed.includes('.')) {
            return fixed;
        }
        const trimmed = fixed.replace(/0+$/, '').replace(/\.$/, '');
        return trimmed === '-0' ? '0' : trimmed;
    }
    return String(value);
}

/** Human-readable current or pending value for status and accessible text. */
export function describeLiveWidgetValue(widget: LiveWidgetState, valueOverride?: number | boolean): string {
    switch (widget.kind) {
        case 'slider': {
            const value = typeof valueOverride === 'number' ? valueOverride : widget.value;
            return `${formatLiveWidgetNumber(value, widget.numericKind, widget.step)} (range ${widget.min}…${widget.max}, step ${widget.step})`;
        }
        case 'checkbox':
            return (typeof valueOverride === 'boolean' ? valueOverride : widget.value) ? 'checked' : 'unchecked';
        case 'dropdown': {
            const index = typeof valueOverride === 'number' ? valueOverride : widget.selectedIndex;
            const option = index >= 0 ? widget.options[index] : undefined;
            return option ? `option ${index + 1} of ${widget.options.length}: ${option.label}` : 'no selected option';
        }
        case 'button':
            return 'button';
    }
}

export function liveWidgetLabel(widget: LiveWidgetState): string {
    const description = widget.description.trim();
    return description || `${widget.modelName} ${widget.modelId}`;
}

export function liveWidgetControlLabel(widget: LiveWidgetState): string {
    return liveWidgetLabel(widget);
}

export function liveWidgetPendingValue(widget: LiveWidgetState, intent: LiveWidgetIntent): number | boolean | undefined {
    if (widget.kind === 'slider' && intent.kind === 'set-number') {
        return intent.value;
    }
    if (widget.kind === 'checkbox' && intent.kind === 'set-boolean') {
        return intent.value;
    }
    if (widget.kind === 'dropdown' && intent.kind === 'select-option') {
        return intent.index;
    }
    return undefined;
}

export interface LiveWidgetInteractionContext {
    readonly widget: LiveWidgetState;
    readonly enabled: boolean;
    readonly trusted: boolean;
    readonly sessionStatus: SessionStatus;
    readonly pendingInput?: boolean;
    readonly busyActivity?: boolean;
}

export type LiveWidgetPendingPhase = 'scheduled' | 'in-flight' | 'awaiting-state';

export interface LiveWidgetPendingView {
    readonly phase: LiveWidgetPendingPhase;
    readonly intent: LiveWidgetIntent;
    readonly displayValue?: number | boolean;
    readonly queuedValue?: number | boolean;
}

export type LiveWidgetStatusTone = 'info' | 'warning' | 'error';

export interface LiveWidgetControllerSnapshot {
    readonly widget: LiveWidgetState;
    readonly enabled: boolean;
    readonly trusted: boolean;
    readonly sessionStatus: SessionStatus;
    readonly pendingInput?: boolean;
    readonly busyActivity?: boolean;
    readonly displayValue: number | boolean | undefined;
    readonly pending?: LiveWidgetPendingView;
    readonly awaitingConfirmation: boolean;
    readonly busy: boolean;
    readonly baseDisabledReason?: string;
    readonly controlDisabledReason?: string;
    readonly statusMessage?: string;
    readonly statusTone: LiveWidgetStatusTone;
}

export interface LiveWidgetControllerOptions {
    readonly widget: LiveWidgetState;
    readonly enabled: boolean;
    readonly trusted: boolean;
    readonly sessionStatus: SessionStatus;
    readonly pendingInput?: boolean;
    readonly busyActivity?: boolean;
    readonly send: (intent: LiveWidgetIntent) => Promise<LiveWidgetIntentResult>;
    readonly minSendIntervalMs?: number;
    readonly now?: () => number;
    readonly schedule?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
    readonly cancelSchedule?: (handle: ReturnType<typeof setTimeout>) => void;
    readonly onNotice?: (message: string, kind: 'info' | 'warning') => void;
}

interface ActiveOperation {
    intent: LiveWidgetIntent;
    intentKey: string;
    phase: LiveWidgetPendingPhase;
    token: number;
    baseRevision: number;
    queued?: {
        intent: LiveWidgetIntent;
        intentKey: string;
        baseRevision: number;
    };
}

interface StoredStatus {
    message?: string;
    tone: LiveWidgetStatusTone;
}

function messageFromFailure(error: unknown): string {
    if (error && typeof error === 'object' && 'message' in error && typeof (error as { message?: unknown }).message === 'string') {
        const message = (error as { message: string }).message.trim();
        if (message) {
            return message.length > 240 ? `${message.slice(0, 239)}…` : message;
        }
    }
    if (error instanceof Error && error.message.trim()) {
        return error.message.trim().slice(0, 240);
    }
    return 'The kernel did not accept the change.';
}

/**
 * Pure interaction controller for one live widget. React owns only rendering
 * and pointer/keyboard wiring; every transition (pending, echo confirmation,
 * revert, server correction, rate limiting and button single-shot semantics)
 * is deterministic and testable without a DOM.
 */
export class LiveWidgetInteractionController {
    private context: LiveWidgetInteractionContext;
    private readonly send: (intent: LiveWidgetIntent) => Promise<LiveWidgetIntentResult>;
    private readonly minSendIntervalMs: number;
    private readonly now: () => number;
    private readonly schedule: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
    private readonly cancelSchedule: (handle: ReturnType<typeof setTimeout>) => void;
    private readonly onNotice: ((message: string, kind: 'info' | 'warning') => void) | undefined;
    private readonly listeners = new Set<() => void>();
    private active?: ActiveOperation;
    private draft?: number;
    private storedStatus: StoredStatus = { tone: 'info' };
    private lastSendAt = -Infinity;
    private timer?: ReturnType<typeof setTimeout>;
    private tokenCounter = 0;
    private disposed = false;
    private snapshot: LiveWidgetControllerSnapshot;

    constructor(options: LiveWidgetControllerOptions) {
        this.context = {
            widget: options.widget,
            enabled: options.enabled,
            trusted: options.trusted,
            sessionStatus: options.sessionStatus,
            ...(options.pendingInput ? { pendingInput: true } : {}),
            ...(options.busyActivity ? { busyActivity: true } : {})
        };
        this.send = options.send;
        this.minSendIntervalMs = options.minSendIntervalMs ?? LIVE_WIDGET_RATE_LIMIT_MS;
        this.now = options.now ?? (() => Date.now());
        this.schedule = options.schedule ?? ((callback, delayMs) => setTimeout(callback, delayMs));
        this.cancelSchedule = options.cancelSchedule ?? ((handle) => clearTimeout(handle));
        this.onNotice = options.onNotice;
        this.snapshot = this.buildSnapshot();
    }

    subscribe(listener: () => void): () => void {
        if (this.disposed) {
            return () => undefined;
        }
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    getSnapshot(): LiveWidgetControllerSnapshot {
        return this.snapshot;
    }

    updateContext(
        next: Partial<Pick<LiveWidgetInteractionContext, 'enabled' | 'trusted' | 'sessionStatus' | 'pendingInput' | 'busyActivity'>>
    ): void {
        if (this.disposed) {
            return;
        }
        const previous = this.context;
        const updated: LiveWidgetInteractionContext = {
            ...previous,
            ...(next.enabled !== undefined ? { enabled: next.enabled } : {}),
            ...(next.trusted !== undefined ? { trusted: next.trusted } : {}),
            ...(next.sessionStatus !== undefined ? { sessionStatus: next.sessionStatus } : {}),
            ...(next.pendingInput !== undefined ? { pendingInput: next.pendingInput } : {}),
            ...(next.busyActivity !== undefined ? { busyActivity: next.busyActivity } : {})
        };
        if (
            updated.enabled === previous.enabled &&
            updated.trusted === previous.trusted &&
            updated.sessionStatus === previous.sessionStatus &&
            updated.pendingInput === previous.pendingInput &&
            updated.busyActivity === previous.busyActivity
        ) {
            return;
        }
        this.context = updated;
        if (!updated.enabled || !updated.trusted || !this.isSessionLive(updated.sessionStatus)) {
            this.cancelPending();
            this.draft = undefined;
        } else if (this.baseDisabledReason() === undefined) {
            this.ensureScheduledFlush();
        }
        this.refresh();
    }

    updateWidget(next: LiveWidgetState): void {
        if (this.disposed) {
            return;
        }
        const current = this.context.widget;
        if (next === current) {
            return;
        }
        if (
            next.commId !== current.commId ||
            next.modelId !== current.modelId ||
            next.kind !== current.kind ||
            next.modelName !== current.modelName
        ) {
            return;
        }
        if (next.revision < current.revision) {
            return;
        }
        if (next.revision === current.revision && next === current) {
            return;
        }
        const previous = current;
        this.context = { ...this.context, widget: next };
        const active = this.active;
        if (!active) {
            if (this.draft !== undefined && next.kind === 'slider') {
                const draftMatchesPrevious =
                    previous.kind === 'slider' && numbersMatch(this.draft, previous.value, previous.numericKind === 'integer');
                if (draftMatchesPrevious) {
                    this.draft = normalizeLiveSliderValue(next, this.draft);
                    if (
                        this.draft === undefined ||
                        (next.kind === 'slider' && numbersMatch(this.draft, next.value, next.numericKind === 'integer'))
                    ) {
                        this.draft = undefined;
                    }
                }
            }
            if (next.disabled) {
                this.draft = undefined;
            }
            this.refresh();
            return;
        }
        if (active.intent.kind === 'click') {
            this.refresh();
            return;
        }
        if (
            next.revision === current.revision &&
            next.kind === current.kind &&
            liveWidgetIntentMatchesState(next, active.intent, current)
        ) {
            return;
        }
        const sameAsCurrent = this.statesEquivalent(current, next);
        if (next.revision === current.revision && sameAsCurrent) {
            return;
        }
        if (liveWidgetIntentMatchesState(next, active.intent, next)) {
            this.confirmActive(next, active);
            return;
        }
        if (next.revision > active.baseRevision || !sameAsCurrent) {
            this.applyServerCorrection(next);
        }
    }

    setSliderDraft(value: number): boolean {
        if (this.disposed || this.context.widget.kind !== 'slider' || this.baseDisabledReason() !== undefined) {
            return false;
        }
        const normalized = normalizeLiveSliderValue(this.context.widget, value);
        if (normalized === undefined) {
            return false;
        }
        if (this.draft === normalized) {
            return false;
        }
        this.draft = normalized;
        this.refresh();
        return true;
    }

    commitSliderDraft(): boolean {
        const widget = this.context.widget;
        if (this.disposed || widget.kind !== 'slider') {
            return false;
        }
        const draft = this.draft;
        this.draft = undefined;
        if (draft === undefined) {
            return false;
        }
        if (this.baseDisabledReason() !== undefined) {
            this.refresh();
            return false;
        }
        const intent = sliderIntentForValue(widget, draft);
        if (!intent) {
            this.refresh();
            return false;
        }
        return this.submitValueIntent(intent, true);
    }

    setCheckbox(value: boolean): boolean {
        const widget = this.context.widget;
        if (this.disposed || widget.kind !== 'checkbox' || this.baseDisabledReason() !== undefined || this.active) {
            return false;
        }
        if (widget.value === value) {
            return false;
        }
        return this.submitValueIntent(checkboxIntentForValue(value), false);
    }

    selectDropdown(index: number): boolean {
        const widget = this.context.widget;
        if (
            this.disposed ||
            widget.kind !== 'dropdown' ||
            this.baseDisabledReason() !== undefined ||
            this.active ||
            !Number.isInteger(index) ||
            index < 0 ||
            index >= widget.options.length
        ) {
            return false;
        }
        if (widget.selectedIndex === index) {
            return false;
        }
        return this.submitValueIntent(dropdownIntentForIndex(index), false);
    }

    clickButton(): boolean {
        const widget = this.context.widget;
        if (this.disposed || widget.kind !== 'button' || this.baseDisabledReason() !== undefined || this.active) {
            return false;
        }
        return this.submitValueIntent(buttonClickIntent(), false);
    }

    dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        this.cancelTimer();
        this.active = undefined;
        this.draft = undefined;
        this.listeners.clear();
    }

    private submitValueIntent(intent: LiveWidgetIntent, slider: boolean): boolean {
        const key = liveWidgetIntentKey(intent);
        const widget = this.context.widget;
        if (!slider && liveWidgetIntentMatchesState(widget, intent, widget)) {
            return false;
        }
        if (slider && widget.kind === 'slider' && intent.kind === 'set-number') {
            if (numbersMatch(widget.value, intent.value, widget.numericKind === 'integer')) {
                this.refresh();
                return false;
            }
        }
        const active = this.active;
        if (active) {
            if (active.intentKey === key) {
                return false;
            }
            if (active.phase === 'scheduled') {
                active.intent = intent;
                active.intentKey = key;
                this.refresh();
                return true;
            }
            if (!slider) {
                return false;
            }
            if (active.queued?.intentKey === key) {
                return false;
            }
            active.queued = { intent, intentKey: key, baseRevision: widget.revision };
            this.refresh();
            return true;
        }
        return this.startOrSchedule(intent, key, widget.revision);
    }

    private startOrSchedule(intent: LiveWidgetIntent, intentKey: string, baseRevision: number): boolean {
        const waitMs = Math.max(0, this.lastSendAt + this.minSendIntervalMs - this.now());
        const active: ActiveOperation = {
            intent,
            intentKey,
            phase: waitMs > 0 ? 'scheduled' : 'in-flight',
            token: 0,
            baseRevision
        };
        this.active = active;
        if (waitMs > 0) {
            this.scheduleTimer(waitMs);
            this.refresh();
            return true;
        }
        this.beginSend(active);
        return true;
    }

    private ensureScheduledFlush(): void {
        const active = this.active;
        if (!active || active.phase !== 'scheduled' || this.timer !== undefined) {
            return;
        }
        if (this.baseDisabledReason() !== undefined) {
            return;
        }
        const waitMs = Math.max(0, this.lastSendAt + this.minSendIntervalMs - this.now());
        if (waitMs > 0) {
            this.scheduleTimer(waitMs);
        } else {
            this.beginSend(active);
        }
    }

    private scheduleTimer(delayMs: number): void {
        this.cancelTimer();
        this.timer = this.schedule(
            () => {
                this.timer = undefined;
                if (this.disposed) {
                    return;
                }
                const active = this.active;
                if (!active || active.phase !== 'scheduled') {
                    return;
                }
                if (this.baseDisabledReason() !== undefined) {
                    return;
                }
                const waitMs = Math.max(0, this.lastSendAt + this.minSendIntervalMs - this.now());
                if (waitMs > 0) {
                    this.scheduleTimer(waitMs);
                    return;
                }
                this.beginSend(active);
            },
            Math.max(0, delayMs)
        );
    }

    private cancelTimer(): void {
        if (this.timer !== undefined) {
            this.cancelSchedule(this.timer);
            this.timer = undefined;
        }
    }

    private beginSend(active: ActiveOperation): void {
        if (this.disposed || this.active !== active) {
            return;
        }
        this.cancelTimer();
        const token = ++this.tokenCounter;
        active.token = token;
        active.phase = 'in-flight';
        this.lastSendAt = this.now();
        this.refresh();
        let request: Promise<LiveWidgetIntentResult>;
        try {
            request = Promise.resolve(this.send(active.intent));
        } catch (error) {
            request = Promise.reject(error);
        }
        request.then(
            (result) => this.handleResult(token, active.intent, result),
            (error) => this.handleFailure(token, active.intent, error)
        );
    }

    private handleResult(token: number, intent: LiveWidgetIntent, result: LiveWidgetIntentResult | undefined): void {
        if (this.disposed) {
            return;
        }
        const active = this.active;
        if (!active || active.token !== token) {
            return;
        }
        const applied =
            !!result && result.schemaVersion === NOTEBOOK_WIDGET_PROTOCOL_VERSION && result.ok === true && result.applied === true;
        if (!applied) {
            this.handleFailure(token, intent, result?.error ?? undefined);
            return;
        }
        if (intent.kind === 'click') {
            const label = liveWidgetLabel(this.context.widget);
            this.active = undefined;
            this.storedStatus = { message: `${label} clicked.`, tone: 'info' };
            this.refresh();
            this.notify();
            return;
        }
        active.phase = 'awaiting-state';
        this.refresh();
    }

    private handleFailure(token: number, intent: LiveWidgetIntent, error: unknown): void {
        if (this.disposed) {
            return;
        }
        const active = this.active;
        if (!active || active.token !== token) {
            return;
        }
        const widget = this.context.widget;
        const label = liveWidgetLabel(widget);
        const message = messageFromFailure(error);
        this.active = undefined;
        this.draft = undefined;
        this.storedStatus = {
            message: `Could not change ${label}: ${message} Reverted to ${describeLiveWidgetValue(widget)}.`,
            tone: 'error'
        };
        this.refresh();
        this.notify(message);
        void intent;
    }

    private confirmActive(next: LiveWidgetState, active: ActiveOperation): void {
        const label = liveWidgetLabel(next);
        this.context = { ...this.context, widget: next };
        this.draft = undefined;
        const queued = active.queued;
        if (queued && !liveWidgetIntentMatchesState(next, queued.intent, next)) {
            this.active = undefined;
            this.storedStatus = { message: `${label} set to ${describeLiveWidgetValue(next)}.`, tone: 'info' };
            const waitMs = Math.max(0, this.lastSendAt + this.minSendIntervalMs - this.now());
            const nextActive: ActiveOperation = {
                intent: queued.intent,
                intentKey: queued.intentKey,
                phase: waitMs > 0 ? 'scheduled' : 'in-flight',
                token: 0,
                baseRevision: Math.max(queued.baseRevision, next.revision)
            };
            this.active = nextActive;
            if (waitMs > 0) {
                this.scheduleTimer(waitMs);
                this.refresh();
            } else {
                this.beginSend(nextActive);
            }
            return;
        }
        this.active = undefined;
        this.storedStatus = { message: `${label} set to ${describeLiveWidgetValue(next)}.`, tone: 'info' };
        this.refresh();
    }

    private applyServerCorrection(next: LiveWidgetState): void {
        const label = liveWidgetLabel(next);
        this.active = undefined;
        this.draft = undefined;
        this.cancelTimer();
        this.context = { ...this.context, widget: next };
        this.storedStatus = {
            message: `Server updated ${label} to ${describeLiveWidgetValue(next)}. Pending change was dropped.`,
            tone: 'warning'
        };
        this.refresh();
        this.notify(this.storedStatus.message ?? '', 'warning');
    }

    private cancelPending(): void {
        this.cancelTimer();
        this.active = undefined;
        this.draft = undefined;
    }

    private isSessionLive(status: SessionStatus): boolean {
        return status === 'ready' || status === 'busy' || status === 'interrupting';
    }

    private statesEquivalent(left: LiveWidgetState, right: LiveWidgetState): boolean {
        return (
            liveWidgetToPassiveSummary(left).kind === liveWidgetToPassiveSummary(right).kind &&
            JSON.stringify(liveWidgetToPassiveSummary(left)) === JSON.stringify(liveWidgetToPassiveSummary(right))
        );
    }

    private baseDisabledReason(): string | undefined {
        return liveWidgetDisabledReason(this.context.widget, {
            status: this.context.sessionStatus,
            trusted: this.context.trusted,
            enabled: this.context.enabled,
            pendingInput: this.context.pendingInput === true,
            busyActivity: this.context.busyActivity === true
        });
    }

    private pendingView(): { active?: LiveWidgetPendingView; displayValue: number | boolean | undefined; awaiting: boolean } {
        const widget = this.context.widget;
        const active = this.active;
        let displayValue: number | boolean | undefined;
        switch (widget.kind) {
            case 'slider':
                displayValue = this.draft ?? widget.value;
                break;
            case 'checkbox':
                displayValue = widget.value;
                break;
            case 'dropdown':
                displayValue = widget.selectedIndex;
                break;
            case 'button':
                displayValue = undefined;
                break;
        }
        if (active) {
            const queued = active.queued;
            const queuedValue = queued ? liveWidgetPendingValue(widget, queued.intent) : undefined;
            const activeValue = liveWidgetPendingValue(widget, active.intent);
            if (queuedValue !== undefined) {
                displayValue = queuedValue;
            } else if (activeValue !== undefined) {
                displayValue = activeValue;
            }
            return {
                active: {
                    phase: active.phase,
                    intent: active.intent,
                    ...(activeValue !== undefined ? { displayValue: activeValue } : {}),
                    ...(queuedValue !== undefined ? { queuedValue } : {})
                },
                displayValue,
                awaiting: active.phase === 'awaiting-state'
            };
        }
        return { displayValue, awaiting: false };
    }

    private pendingMessage(active: ActiveOperation, widget: LiveWidgetState): string {
        const label = liveWidgetLabel(widget);
        if (active.intent.kind === 'click') {
            return active.phase === 'scheduled' ? `Queued click for ${label}.` : `Waiting for the kernel to accept the click on ${label}.`;
        }
        const queued = active.queued;
        const intent = queued?.intent ?? active.intent;
        const value = liveWidgetPendingValue(widget, intent);
        const described = value !== undefined ? describeLiveWidgetValue(widget, value) : liveWidgetLabel(widget);
        if (active.phase === 'scheduled') {
            return `Pending ${label}: ${described}. Waiting to send.`;
        }
        return `Pending ${label}: ${described}. Waiting for kernel confirmation.`;
    }

    private buildSnapshot(): LiveWidgetControllerSnapshot {
        const widget = this.context.widget;
        const pending = this.pendingView();
        const baseDisabledReason = this.baseDisabledReason();
        let controlDisabledReason = baseDisabledReason;
        if (!controlDisabledReason && this.active && widget.kind !== 'slider') {
            controlDisabledReason = 'Waiting for the kernel to confirm the last change.';
        }
        let statusMessage = this.storedStatus.message;
        let statusTone = this.storedStatus.tone;
        if (this.active) {
            statusMessage = this.pendingMessage(this.active, widget);
            statusTone = 'info';
        }
        return {
            widget,
            enabled: this.context.enabled,
            trusted: this.context.trusted,
            sessionStatus: this.context.sessionStatus,
            ...(this.context.pendingInput ? { pendingInput: true } : {}),
            ...(this.context.busyActivity ? { busyActivity: true } : {}),
            displayValue: pending.displayValue,
            ...(pending.active ? { pending: pending.active } : {}),
            awaitingConfirmation: pending.awaiting,
            busy: this.active !== undefined,
            ...(baseDisabledReason ? { baseDisabledReason } : {}),
            ...(controlDisabledReason ? { controlDisabledReason } : {}),
            ...(statusMessage ? { statusMessage } : {}),
            statusTone
        };
    }

    private refresh(): void {
        if (this.disposed) {
            return;
        }
        this.snapshot = this.buildSnapshot();
        for (const listener of [...this.listeners]) {
            try {
                listener();
            } catch {
                // Listener failures must not break controller state transitions.
            }
        }
    }

    private notify(message?: string, kind: 'info' | 'warning' = 'warning'): void {
        if (!this.onNotice || !message) {
            return;
        }
        try {
            this.onNotice(message, kind);
        } catch {
            // Host notification failures must not break controller state transitions.
        }
    }
}

/** Bounded error helper used when no session adapter is wired into the view. */
export function liveWidgetUnavailableIntentResult(): LiveWidgetIntentResult {
    return {
        schemaVersion: NOTEBOOK_WIDGET_PROTOCOL_VERSION,
        ok: false,
        generation: 0,
        sequence: 0,
        applied: false,
        error: liveWidgetError('unsupported', 'Live widget updates are unavailable in this view.')
    };
}

export function liveWidgetError(code: NotebookError['code'], message: string): NotebookError {
    return { code, message, retryable: false, terminal: false };
}

export function liveWidgetIntentDisplayValue(widget: LiveWidgetState, intent: LiveWidgetIntent): number | boolean | undefined {
    return liveWidgetPendingValue(widget, intent);
}

export function liveWidgetIntentValue(intent: LiveWidgetIntent): number | boolean | undefined {
    return pendingIntentValue(intent);
}
