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
 * Pure translation from notebook server events to Theia cell execution
 * updates and inert, bounded output items.
 *
 * Output rendering is passive: script-bearing MIME types are rejected with a
 * plain-text fallback, malformed or oversized values fail closed, and
 * unknown MIME types are preserved as raw bytes without interpretation.
 *
 * @module nuke-notebook/browser
 */

import { BinaryBuffer } from '@theia/core/lib/common/buffer';
import { CellExecutionUpdateType } from '@theia/notebook/lib/common';
import type { CellExecuteOutputEdit, CellOutput, CellOutputItem } from '@theia/notebook/lib/common';
import type { CellExecuteUpdate, CellExecutionStateUpdate } from '@theia/notebook/lib/browser/service/notebook-execution-state-service';
import { ERROR_MIME, NOTEBOOK_LIMITS, STDERR_MIME, STDOUT_MIME } from '../common/nuke-notebook-protocol';
import type { CellOutputPayload, NotebookError, NotebookOutputItem, NotebookServerEvent } from '../common/nuke-notebook-protocol';

export type CellFinishStatus = 'ok' | 'error' | 'interrupted' | 'skipped' | 'failed';

export type OutputDropReason = 'invalid' | 'unsupported' | 'oversized' | 'unsafeMime';

export interface OutputDrop {
    readonly reason: OutputDropReason;
    readonly mime?: string;
    readonly detail: string;
}

export interface SanitizeOutputOptions {
    readonly maxItemBytes?: number;
}

export interface SanitizeOutputResult {
    readonly items: CellOutputItem[];
    readonly dropped: OutputDrop[];
    readonly byteLength: number;
}

export interface NotebookOutputMapperOptions extends SanitizeOutputOptions {
    readonly maxCellOutputBytes?: number;
    readonly includeDropNotices?: boolean;
    readonly now?: () => number;
}

export interface MappedNotebookCellEvent {
    readonly kind: 'updates' | 'cellFinished';
    readonly runId: string;
    readonly cellHandle: number;
    readonly updates: CellExecuteUpdate[];
    readonly dropped: OutputDrop[];
    readonly status?: CellFinishStatus;
    readonly lastRunSuccess?: boolean;
    readonly error?: NotebookError;
}

const MIME_PATTERN = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/;

const MIME_ALIASES: Record<string, string> = {
    'application/vnd.jupyter.stdout': STDOUT_MIME,
    'application/vnd.jupyter.stderr': STDERR_MIME,
    'application/vnd.jupyter.error': ERROR_MIME
};

/**
 * MIME types that can execute scripts when handed to a webview or browser.
 * Rejected before rendering. Supply a notice only if no plain fallback survives.
 */
const UNSAFE_ACTIVE_MIME_TYPES = new Set([
    'text/html',
    'application/xhtml+xml',
    'image/svg+xml',
    'application/javascript',
    'text/javascript',
    'application/ecmascript',
    'text/ecmascript',
    'application/x-javascript',
    'text/vbscript',
    'application/x-shockwave-flash'
]);

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_LOOKUP = (() => {
    const table = new Int16Array(128).fill(-1);
    for (let index = 0; index < BASE64_ALPHABET.length; index += 1) {
        table[BASE64_ALPHABET.charCodeAt(index)] = index;
    }
    return table;
})();

/** Map a notebook cell finish status to Theia's `lastRunSuccess` boolean. */
export function mapCellFinishedStatus(status: CellFinishStatus): boolean {
    return status === 'ok';
}

/** Normalize a protocol MIME type; returns an error drop for malformed or active MIME types. */
export function normalizeOutputMime(mime: unknown): { mime: string } | { drop: OutputDrop } {
    if (typeof mime !== 'string') {
        return { drop: { reason: 'invalid', detail: 'output item has no MIME type' } };
    }
    const trimmed = mime.trim();
    const base = trimmed.split(';', 1)[0].trim().toLowerCase();
    if (!base || base.length > 255 || !MIME_PATTERN.test(base)) {
        return { drop: { reason: 'invalid', mime: base.slice(0, 80), detail: 'output item has an invalid MIME type' } };
    }
    const normalized = MIME_ALIASES[base] ?? base;
    if (UNSAFE_ACTIVE_MIME_TYPES.has(normalized)) {
        return { drop: { reason: 'unsafeMime', mime: normalized, detail: `active MIME type omitted: ${normalized}` } };
    }
    return { mime: normalized };
}

/** Strict standard base64 decoder that works in browsers and Node without Buffer/atob. */
export function decodeBase64(data: string): Uint8Array | undefined {
    if (typeof data !== 'string') {
        return undefined;
    }
    if (data.length === 0) {
        return new Uint8Array(0);
    }
    if (data.length % 4 !== 0) {
        return undefined;
    }
    let padding = 0;
    if (data.endsWith('==')) {
        padding = 2;
    } else if (data.endsWith('=')) {
        padding = 1;
    }
    const contentLength = data.length - padding;
    for (let index = 0; index < data.length; index += 1) {
        const code = data.charCodeAt(index);
        if (code === 61) {
            if (index < contentLength) {
                return undefined;
            }
            continue;
        }
        if (code >= 128 || BASE64_LOOKUP[code] < 0) {
            return undefined;
        }
    }
    if (contentLength % 4 === 1) {
        return undefined;
    }
    const byteLength = Math.floor((contentLength * 6) / 8);
    const bytes = new Uint8Array(byteLength);
    let accumulator = 0;
    let bits = 0;
    let offset = 0;
    for (let index = 0; index < contentLength; index += 1) {
        accumulator = (accumulator << 6) | BASE64_LOOKUP[data.charCodeAt(index)];
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            bytes[offset++] = (accumulator >> bits) & 0xff;
        }
    }
    return bytes;
}

/** UTF-8 byte length without allocating an encoded buffer. */
export function utf8ByteLength(text: string): number {
    let bytes = 0;
    for (let index = 0; index < text.length; index += 1) {
        const code = text.charCodeAt(index);
        if (code < 0x80) {
            bytes += 1;
        } else if (code < 0x800) {
            bytes += 2;
        } else if (code >= 0xd800 && code <= 0xdbff) {
            const next = index + 1 < text.length ? text.charCodeAt(index + 1) : 0;
            if (next >= 0xdc00 && next <= 0xdfff) {
                bytes += 4;
                index += 1;
            } else {
                bytes += 3;
            }
        } else {
            bytes += 3;
        }
    }
    return bytes;
}

function normalizeErrorPayload(text: string): string {
    try {
        const parsed: unknown = JSON.parse(text);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return text;
        }
    } catch {
        // Fall through and wrap plain error text in the structured error shape.
    }
    const bounded = text.length > 8192 ? `${text.slice(0, 8192)}...` : text;
    return JSON.stringify({ ename: 'Error', evalue: bounded, traceback: [bounded] });
}

function resolveMaxItemBytes(options?: SanitizeOutputOptions): number {
    const candidate = options?.maxItemBytes;
    return typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0 ? candidate : NOTEBOOK_LIMITS.maxRichItemBytes;
}

function dropNoticeText(dropped: readonly OutputDrop[]): string {
    const parts = dropped.map((item) => item.detail);
    const joined = parts.join('; ');
    const bounded = joined.length > 500 ? `${joined.slice(0, 497)}...` : joined;
    return `[Nuke Notebook] Output omitted: ${bounded}`;
}

/** Create a plain-text notice item that is safe to render in any output renderer. */
export function createTextOutputItem(text: string): CellOutputItem {
    const bounded = text.length > 2048 ? `${text.slice(0, 2045)}...` : text;
    return { mime: 'text/plain', data: BinaryBuffer.fromString(bounded) };
}

/** Create a notice item for output values that were dropped during sanitization. */
export function createDropNoticeItem(dropped: readonly OutputDrop[]): CellOutputItem {
    return createTextOutputItem(dropNoticeText(dropped));
}

function convertSingleItem(item: NotebookOutputItem, maxItemBytes: number): { item?: CellOutputItem; drop?: OutputDrop } {
    if (!item || typeof item !== 'object') {
        return { drop: { reason: 'invalid', detail: 'malformed output item' } };
    }
    const mimeResult = normalizeOutputMime((item as Partial<NotebookOutputItem>).mime);
    if ('drop' in mimeResult) {
        return { drop: mimeResult.drop };
    }
    const mime = mimeResult.mime;
    if (item.encoding !== 'utf8' && item.encoding !== 'base64') {
        return { drop: { reason: 'invalid', mime, detail: 'output item has an unsupported encoding' } };
    }
    if (typeof item.data !== 'string') {
        return { drop: { reason: 'invalid', mime, detail: 'output item has non-string data' } };
    }
    if (item.encoding === 'utf8') {
        let text = item.data;
        if (mime === ERROR_MIME) {
            text = normalizeErrorPayload(text);
        }
        const bytes = utf8ByteLength(text);
        if (bytes > maxItemBytes) {
            return { drop: { reason: 'oversized', mime, detail: `output item exceeded ${maxItemBytes} bytes` } };
        }
        return { item: { mime, data: BinaryBuffer.fromString(text) } };
    }
    // Base64: reject oversized payloads before allocating decoded bytes.
    const estimatedBytes = Math.floor((item.data.length * 3) / 4);
    if (estimatedBytes > maxItemBytes + 3) {
        return { drop: { reason: 'oversized', mime, detail: `output item exceeded ${maxItemBytes} bytes` } };
    }
    const decoded = decodeBase64(item.data);
    if (!decoded) {
        return { drop: { reason: 'invalid', mime, detail: 'output item has invalid base64 data' } };
    }
    if (mime === ERROR_MIME) {
        let text = BinaryBuffer.wrap(decoded).toString();
        text = normalizeErrorPayload(text);
        if (utf8ByteLength(text) > maxItemBytes) {
            return { drop: { reason: 'oversized', mime, detail: `output item exceeded ${maxItemBytes} bytes` } };
        }
        return { item: { mime, data: BinaryBuffer.fromString(text) } };
    }
    if (decoded.byteLength > maxItemBytes) {
        return { drop: { reason: 'oversized', mime, detail: `output item exceeded ${maxItemBytes} bytes` } };
    }
    return { item: { mime, data: BinaryBuffer.wrap(decoded) } };
}

/**
 * Convert protocol output items to Theia output items, dropping invalid,
 * script-bearing or oversized values. Unknown MIME types stay preserved as
 * inert bytes.
 */
export function sanitizeOutputItems(items: readonly NotebookOutputItem[], options?: SanitizeOutputOptions): SanitizeOutputResult {
    const maxItemBytes = resolveMaxItemBytes(options);
    const converted: CellOutputItem[] = [];
    const dropped: OutputDrop[] = [];
    let byteLength = 0;
    if (Array.isArray(items)) {
        for (const item of items) {
            const result = convertSingleItem(item, maxItemBytes);
            if (result.item) {
                converted.push(result.item);
                byteLength += result.item.data.byteLength;
            } else if (result.drop) {
                dropped.push(result.drop);
            }
        }
    } else {
        dropped.push({ reason: 'invalid', detail: 'output items list is not an array' });
    }
    return { items: converted, dropped, byteLength };
}

/** Build a Theia `Output` update that appends one complete output block. */
export function createOutputUpdate(cellHandle: number, output: CellOutput): CellExecuteOutputEdit {
    return {
        editType: CellExecutionUpdateType.Output,
        cellHandle,
        append: true,
        outputs: [output]
    };
}

/** Build a Theia `Output` update that clears or replaces all cell outputs. */
export function createClearOutputUpdate(cellHandle: number): CellExecuteOutputEdit {
    return {
        editType: CellExecutionUpdateType.Output,
        cellHandle,
        append: false,
        outputs: []
    };
}

/** Build a Theia `Output` update that appends one plain-text notice block. */
export function createTextNoticeUpdate(
    cellHandle: number,
    outputId: string,
    text: string,
    metadata?: Record<string, unknown>
): CellExecuteOutputEdit {
    const output: CellOutput = {
        outputId,
        outputs: [createTextOutputItem(text)]
    };
    if (metadata) {
        output.metadata = metadata;
    }
    return createOutputUpdate(cellHandle, output);
}

/** Build an `ExecutionState` update for one cell. */
export function createExecutionStateUpdate(executionOrder?: number, runStartTime?: number): CellExecutionStateUpdate {
    const update: CellExecutionStateUpdate = { editType: CellExecutionUpdateType.ExecutionState };
    if (typeof executionOrder === 'number' && Number.isFinite(executionOrder)) {
        update.executionOrder = executionOrder;
    }
    if (typeof runStartTime === 'number' && Number.isFinite(runStartTime)) {
        update.runStartTime = runStartTime;
    }
    return update;
}

interface TrackedCellState {
    waitClear: boolean;
    readonly outputs: Map<string, CellOutput>;
    readonly outputBytes: Map<string, number>;
    emittedBytes: number;
}

/**
 * Stateful event-to-update mapper.
 *
 * State is limited to output-block identity per cell, pending `clear_output(wait=True)`
 * markers and the first run-start timestamp per run/cell pair.
 */
export class NotebookOutputMapper {
    protected readonly maxItemBytes: number;
    protected readonly maxCellOutputBytes: number;
    protected readonly includeDropNotices: boolean;
    protected readonly now: () => number;
    protected readonly cells = new Map<number, TrackedCellState>();
    protected readonly runStarts = new Map<string, number>();

    constructor(options?: NotebookOutputMapperOptions) {
        this.maxItemBytes = resolveMaxItemBytes(options);
        const maxCell = options?.maxCellOutputBytes;
        this.maxCellOutputBytes =
            typeof maxCell === 'number' && Number.isFinite(maxCell) && maxCell > 0 ? maxCell : NOTEBOOK_LIMITS.maxCellOutputBytes;
        this.includeDropNotices = options?.includeDropNotices ?? true;
        this.now = options?.now ?? (() => Date.now());
    }

    /** Forget all cell output state and run start timestamps. */
    reset(): void {
        this.cells.clear();
        this.runStarts.clear();
    }

    /** Forget tracked output blocks and pending wait-clear state for one cell. */
    resetCell(cellHandle: number): void {
        this.cells.delete(cellHandle);
    }

    /** Map one server event into Theia execution updates or a finish descriptor. */
    map(event: NotebookServerEvent, options?: { now?: number }): MappedNotebookCellEvent | undefined {
        switch (event.kind) {
            case 'executionInput':
                return this.mapExecutionInput(event);
            case 'output':
                return this.mapOutput(event);
            case 'outputUpdate':
                return this.mapOutputUpdate(event);
            case 'outputClear':
                return this.mapOutputClear(event);
            case 'cellFinished':
                return this.mapCellFinished(event, options?.now);
            default:
                return undefined;
        }
    }

    protected getCellState(cellHandle: number): TrackedCellState {
        let state = this.cells.get(cellHandle);
        if (!state) {
            state = { waitClear: false, outputs: new Map(), outputBytes: new Map(), emittedBytes: 0 };
            this.cells.set(cellHandle, state);
        }
        return state;
    }

    protected resolveRunStart(runId: string, cellHandle: number, now: number): { runStartTime: number; first: boolean } {
        const key = `${runId}:${cellHandle}`;
        const existing = this.runStarts.get(key);
        if (existing !== undefined) {
            return { runStartTime: existing, first: false };
        }
        this.runStarts.set(key, now);
        return { runStartTime: now, first: true };
    }

    protected applyCellBudget(
        cellHandle: number,
        state: TrackedCellState,
        items: readonly CellOutputItem[],
        dropped: OutputDrop[]
    ): CellOutputItem[] {
        const kept: CellOutputItem[] = [];
        for (const item of items) {
            if (state.emittedBytes + item.data.byteLength > this.maxCellOutputBytes) {
                dropped.push({
                    reason: 'oversized',
                    mime: item.mime,
                    detail: `cell output exceeded ${this.maxCellOutputBytes} bytes (cell ${cellHandle})`
                });
                continue;
            }
            state.emittedBytes += item.data.byteLength;
            kept.push(item);
        }
        return kept;
    }

    protected attachDropNotices(items: CellOutputItem[], dropped: OutputDrop[]): CellOutputItem[] {
        // nbformat keys a bundle by MIME. A second text/plain item overwrites
        // the kernel's fallback on save, including non-executable frame hints.
        if (!this.includeDropNotices || dropped.length === 0 || items.some((item) => item.mime === 'text/plain')) {
            return items;
        }
        return [...items, createDropNoticeItem(dropped)];
    }

    protected mapExecutionInput(event: Extract<NotebookServerEvent, { kind: 'executionInput' }>): MappedNotebookCellEvent {
        const now = this.now();
        const start = this.resolveRunStart(event.runId, event.cellHandle, now);
        const executionOrder = typeof event.executionCount === 'number' ? event.executionCount : undefined;
        const update = createExecutionStateUpdate(executionOrder, start.first ? start.runStartTime : undefined);
        const updates: CellExecuteUpdate[] = [update];
        return {
            kind: 'updates',
            runId: event.runId,
            cellHandle: event.cellHandle,
            updates,
            dropped: []
        };
    }

    protected mapOutput(event: Extract<NotebookServerEvent, { kind: 'output' }>): MappedNotebookCellEvent {
        const cellHandle = event.cellHandle;
        const state = this.getCellState(cellHandle);
        const updates: CellExecuteUpdate[] = [];
        const dropped: OutputDrop[] = [];
        const payload = validateOutputPayload(event.output);
        if (!payload) {
            dropped.push({ reason: 'invalid', detail: 'output event has an invalid payload' });
            return { kind: 'updates', runId: event.runId, cellHandle, updates, dropped };
        }
        if (state.waitClear) {
            state.waitClear = false;
            state.outputs.clear();
            state.outputBytes.clear();
            state.emittedBytes = 0;
            updates.push(createClearOutputUpdate(cellHandle));
        }
        const sanitized = sanitizeOutputItems(payload.items, { maxItemBytes: this.maxItemBytes });
        dropped.push(...sanitized.dropped);
        // Budget is computed after the optional wait-clear reset above.
        const kept = this.applyCellBudget(cellHandle, state, sanitized.items, dropped);
        const keptBytes = kept.reduce((total, item) => total + item.data.byteLength, 0);
        const items = this.attachDropNotices(kept, dropped);

        if (event.append && state.outputs.has(payload.outputId)) {
            if (items.length > 0) {
                const existing = state.outputs.get(payload.outputId)!;
                const existingBytes = state.outputBytes.get(payload.outputId) ?? 0;
                const updatedOutput: CellOutput = {
                    outputId: existing.outputId,
                    outputs: [...existing.outputs, ...items],
                    metadata: existing.metadata
                };
                state.outputs.set(payload.outputId, updatedOutput);
                state.outputBytes.set(payload.outputId, existingBytes + keptBytes);
                updates.push({
                    editType: CellExecutionUpdateType.OutputItems,
                    outputId: payload.outputId,
                    items,
                    append: true
                });
            }
        } else if (items.length > 0) {
            const output: CellOutput = { outputId: payload.outputId, outputs: items };
            const metadata = sanitizeMetadata(payload.metadata);
            if (metadata) {
                output.metadata = metadata;
            }
            state.outputs.set(payload.outputId, output);
            state.outputBytes.set(payload.outputId, keptBytes);
            updates.push(createOutputUpdate(cellHandle, output));
        }
        return { kind: 'updates', runId: event.runId, cellHandle, updates, dropped };
    }

    protected mapOutputUpdate(event: Extract<NotebookServerEvent, { kind: 'outputUpdate' }>): MappedNotebookCellEvent {
        const cellHandle = event.cellHandle;
        const updates: CellExecuteUpdate[] = [];
        const dropped: OutputDrop[] = [];
        if (typeof event.outputId !== 'string' || event.outputId.length === 0) {
            dropped.push({ reason: 'invalid', detail: 'output update has no output id' });
            return { kind: 'updates', runId: event.runId, cellHandle, updates, dropped };
        }
        const state = this.getCellState(cellHandle);
        const sanitized = sanitizeOutputItems(event.items, { maxItemBytes: this.maxItemBytes });
        dropped.push(...sanitized.dropped);
        const previousBytes = state.outputBytes.get(event.outputId) ?? 0;
        state.emittedBytes = Math.max(0, state.emittedBytes - previousBytes);
        const items = this.applyCellBudget(cellHandle, state, sanitized.items, dropped);
        const keptBytes = items.reduce((total, item) => total + item.data.byteLength, 0);
        const finalItems = this.attachDropNotices(items, dropped);
        state.outputBytes.set(event.outputId, keptBytes);
        const existing = state.outputs.get(event.outputId);
        const metadata = event.metadata !== undefined ? sanitizeMetadata(event.metadata) : existing?.metadata;
        const output: CellOutput = { outputId: event.outputId, outputs: finalItems };
        if (metadata) {
            output.metadata = metadata;
        }
        state.outputs.set(event.outputId, output);
        updates.push({
            editType: CellExecutionUpdateType.OutputItems,
            outputId: event.outputId,
            items: finalItems,
            append: false
        });
        return { kind: 'updates', runId: event.runId, cellHandle, updates, dropped };
    }

    protected mapOutputClear(event: Extract<NotebookServerEvent, { kind: 'outputClear' }>): MappedNotebookCellEvent {
        const cellHandle = event.cellHandle;
        const state = this.getCellState(cellHandle);
        const updates: CellExecuteUpdate[] = [];
        if (event.wait === true) {
            state.waitClear = true;
            return { kind: 'updates', runId: event.runId, cellHandle, updates, dropped: [] };
        }
        state.waitClear = false;
        state.outputs.clear();
        state.outputBytes.clear();
        state.emittedBytes = 0;
        updates.push(createClearOutputUpdate(cellHandle));
        return { kind: 'updates', runId: event.runId, cellHandle, updates, dropped: [] };
    }

    protected mapCellFinished(event: Extract<NotebookServerEvent, { kind: 'cellFinished' }>, nowOption?: number): MappedNotebookCellEvent {
        const cellHandle = event.cellHandle;
        const state = this.getCellState(cellHandle);
        // A pending wait-clear never discards output when no new output arrives.
        state.waitClear = false;
        const updates: CellExecuteUpdate[] = [];
        if (typeof event.executionCount === 'number' && Number.isFinite(event.executionCount)) {
            const now = nowOption ?? this.now();
            const start = this.resolveRunStart(event.runId, cellHandle, now);
            updates.push(createExecutionStateUpdate(event.executionCount, start.first ? start.runStartTime : undefined));
        }
        const allowed: readonly CellFinishStatus[] = ['ok', 'error', 'interrupted', 'skipped', 'failed'];
        const status: CellFinishStatus = allowed.includes(event.status) ? event.status : 'failed';
        return {
            kind: 'cellFinished',
            runId: event.runId,
            cellHandle,
            updates,
            dropped: [],
            status,
            lastRunSuccess: mapCellFinishedStatus(status),
            error: event.error
        };
    }
}

function validateOutputPayload(output: CellOutputPayload): CellOutputPayload | undefined {
    if (!output || typeof output !== 'object') {
        return undefined;
    }
    if (typeof output.outputId !== 'string' || output.outputId.length === 0 || !Array.isArray(output.items)) {
        return undefined;
    }
    return output;
}

function sanitizeMetadata(metadata: unknown): Record<string, unknown> | undefined {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
        return undefined;
    }
    const copy: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(metadata)) {
        if (typeof key === 'string' && key.length > 0 && key.length <= 256) {
            copy[key] = value;
        }
    }
    return copy;
}
