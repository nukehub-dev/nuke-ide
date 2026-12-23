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
 * Shared Node-side helpers for target-aware Python process services.
 *
 * Kept free of Theia/inversify imports so vitest can exercise it directly.
 *
 * @module nuke-python/node
 */

import { spawn as nodeSpawn, ChildProcess, SpawnOptions } from 'child_process';
import { StringDecoder } from 'string_decoder';
import * as fs from 'fs';
import * as path from 'path';
import {
    NUKE_PYTHON_SCHEMA_VERSION,
    PYTHON_TOOL_LIMITS,
    PythonExitEvent,
    PythonOutputEvent,
    PythonToolError,
    PythonToolErrorCode
} from '../common/nuke-python-protocol';

/** Injectable spawn function type (matches Node's child_process.spawn). */
export type SpawnFunction = (command: string, args: string[], options: SpawnOptions) => ChildProcess;

/** Default spawn function used by backend services. */
export const defaultSpawn: SpawnFunction = nodeSpawn as unknown as SpawnFunction;

/** Event callback used by run, REPL and pytest services. */
export type PythonEventEmitter = (event: PythonOutputEvent | PythonExitEvent) => void;

const DEFAULT_ERROR_MESSAGES: Record<PythonToolErrorCode, string> = {
    unavailableTarget: 'Selected Python target is unavailable.',
    staleTarget: 'Selected Python target changed; refresh targets and try again.',
    unavailableServer: 'Python language server is unavailable.',
    staleSession: 'Python language server session is no longer active.',
    staleDocument: 'Python document changed; refresh and try again.',
    denied: 'The requested Python operation is not permitted.',
    busy: 'The Python tool is busy.',
    timeout: 'The Python operation timed out.',
    unsupported: 'The requested Python operation is not supported.',
    transportLost: 'Python process connection was lost.',
    notFound: 'The requested Python resource was not found.',
    failed: 'The Python operation failed.'
};

/** Collapse control characters and bound a message for wire/UI use. */
export function boundMessage(value: unknown, maxLength = 240, fallback = ''): string {
    let text: string;
    if (typeof value === 'string') {
        text = value;
    } else if (value === undefined || value === null) {
        text = '';
    } else {
        try {
            text = String(value);
        } catch {
            text = '';
        }
    }
    const compact = text
        .replace(/[\u0000-\u001f\u007f]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!compact) {
        return fallback;
    }
    if (compact.length <= maxLength) {
        return compact;
    }
    return `${compact.slice(0, Math.max(0, maxLength - 1))}…`;
}

/** Create a bounded protocol error with default wording. */
export function makePythonError(code: PythonToolErrorCode, message?: unknown): PythonToolError {
    const fallback = DEFAULT_ERROR_MESSAGES[code];
    const cleanMessage = boundMessage(message, 240, fallback);
    return { code, message: cleanMessage };
}

/** Check protocol error equality by code. */
export function isToolErrorCode(error: PythonToolError | undefined, code: PythonToolErrorCode): boolean {
    return Boolean(error && error.code === code);
}

/** Keep only string environment entries from a launch descriptor. */
export function sanitizeEnvironment(environment: unknown): Record<string, string> {
    const result: Record<string, string> = {};
    if (environment && typeof environment === 'object' && !Array.isArray(environment)) {
        for (const [key, value] of Object.entries(environment)) {
            if (typeof value === 'string' && key.length > 0) {
                result[key] = value;
            }
        }
    }
    return result;
}

/** True when `target` resolves to `root` or lies below it (both should be absolute). */
export function isPathInside(root: string, target: string, allowEqual = false): boolean {
    const relative = path.relative(root, target);
    if (relative === '') {
        return allowEqual;
    }
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || relative.startsWith('../')) {
        return false;
    }
    return !path.isAbsolute(relative);
}

/** Emit an event while isolating callback failures from process supervision. */
export function emitSafely(emit: PythonEventEmitter | undefined, event: PythonOutputEvent | PythonExitEvent): void {
    if (!emit) {
        return;
    }
    try {
        emit(event);
    } catch {
        // Client notification failures must not affect process supervision.
    }
}

/** Send a POSIX process-group signal for a detached child, with exact-child fallback. */
export function signalProcessTree(child: ChildProcess, signal: NodeJS.Signals, platform: NodeJS.Platform): void {
    if (!child) {
        return;
    }
    const pid = child.pid;
    if (platform !== 'win32' && typeof pid === 'number' && pid > 0) {
        try {
            process.kill(-pid, signal);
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

/** Tracks child termination via close/error without exposing raw process internals. */
export class ChildExitTracker {
    private exitedFlag = false;
    private resolvePromise!: () => void;
    readonly promise: Promise<void>;

    constructor(child: ChildProcess) {
        this.promise = new Promise<void>((resolve) => {
            this.resolvePromise = resolve;
        });
        const mark = (): void => this.markExited();
        child.once('close', mark);
        child.once('error', mark);
    }

    get exited(): boolean {
        return this.exitedFlag;
    }

    markExited(): void {
        if (!this.exitedFlag) {
            this.exitedFlag = true;
            this.resolvePromise();
        }
    }

    /** Wait for termination up to `timeoutMs`; resolves `true` when the child exited. */
    wait(timeoutMs: number): Promise<boolean> {
        if (this.exitedFlag) {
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
            this.promise.then(() => {
                if (!settled) {
                    settled = true;
                    clearTimeout(timer);
                    resolve(true);
                }
            });
        });
    }
}

/** Decode as many complete UTF-8 characters as fit in `maxBytes`. */
export function decodeUtf8Prefix(text: string, maxBytes: number): string {
    if (maxBytes <= 0) {
        return '';
    }
    const encoded = Buffer.from(text, 'utf8');
    if (encoded.length <= maxBytes) {
        return text;
    }
    const decoder = new TextDecoder('utf-8', { fatal: true });
    for (let end = maxBytes; end > 0; end -= 1) {
        try {
            return decoder.decode(encoded.subarray(0, end));
        } catch {
            // Cut in the middle of a multibyte sequence; back up.
        }
    }
    return '';
}

interface PendingOutput {
    stream: string;
    text: string;
}

/**
 * Bounded, coalescing output forwarder.
 *
 * Stdout/stderr chunks are decoded as UTF-8 (preserving split multibyte
 * characters), coalesced briefly per stream, and capped at `maxBytes` across
 * the run. Exceeding the cap emits one system truncation notice and drops
 * further output while the caller keeps draining the pipe.
 */
export class BoundedOutput {
    private readonly decoders = new Map<'stdout' | 'stderr', StringDecoder>();
    private pending: PendingOutput[] = [];
    private totalBytes = 0;
    private truncated = false;
    private scheduled = false;
    private finished = false;

    constructor(
        private readonly id: string,
        private readonly kind: 'file' | 'repl' | 'pytest',
        private readonly emit: PythonEventEmitter | undefined,
        private readonly maxBytes: number = PYTHON_TOOL_LIMITS.maxOutputBytes
    ) {}

    push(stream: 'stdout' | 'stderr', chunk: Buffer | string): void {
        if (this.finished) {
            return;
        }
        let text = '';
        if (typeof chunk === 'string') {
            const bytes = Buffer.byteLength(chunk, 'utf8');
            const remaining = this.maxBytes - this.totalBytes;
            if (remaining <= 0) {
                this.noteTruncated();
                return;
            }
            if (bytes > remaining) {
                text = decodeUtf8Prefix(chunk, remaining);
                this.totalBytes += Buffer.byteLength(text, 'utf8');
                this.noteTruncated();
            } else {
                text = chunk;
                this.totalBytes += bytes;
            }
        } else {
            const remaining = this.maxBytes - this.totalBytes;
            if (remaining <= 0) {
                this.noteTruncated();
                return;
            }
            let decoder = this.decoders.get(stream);
            if (!decoder) {
                decoder = new StringDecoder('utf8');
                this.decoders.set(stream, decoder);
            }
            if (chunk.length > remaining) {
                const allowed = chunk.subarray(0, remaining);
                text = decoder.write(allowed);
                this.totalBytes += allowed.length;
                this.decoders.delete(stream);
                this.noteTruncated();
            } else {
                text = decoder.write(chunk);
                this.totalBytes += chunk.length;
            }
        }
        if (text) {
            this.append(stream, text);
        }
    }

    end(stream: 'stdout' | 'stderr'): void {
        const decoder = this.decoders.get(stream);
        if (decoder) {
            this.decoders.delete(stream);
            const tail = decoder.end();
            if (tail) {
                this.append(stream, tail);
            }
        }
    }

    private append(stream: string, text: string): void {
        const last = this.pending[this.pending.length - 1];
        if (last && last.stream === stream) {
            last.text += text;
        } else {
            this.pending.push({ stream, text });
        }
        if (!this.scheduled) {
            this.scheduled = true;
            setImmediate(() => this.flush());
        }
    }

    private noteTruncated(): void {
        if (this.truncated) {
            return;
        }
        this.truncated = true;
        this.pending.push({
            stream: 'system',
            text: `\n[nuke-python] Output truncated after ${this.maxBytes} bytes.\n`
        });
        if (!this.scheduled) {
            this.scheduled = true;
            setImmediate(() => this.flush());
        }
    }

    flush(): void {
        this.scheduled = false;
        if (this.pending.length === 0) {
            return;
        }
        const pending = this.pending;
        this.pending = [];
        for (const item of pending) {
            if (!item.text) {
                continue;
            }
            const event: PythonOutputEvent = {
                schema: NUKE_PYTHON_SCHEMA_VERSION,
                id: this.id,
                kind: this.kind,
                stream: item.stream as PythonOutputEvent['stream'],
                text: item.text
            };
            emitSafely(this.emit, event);
        }
    }

    /** Flush decoder tails and pending chunks, then stop accepting output. */
    finish(): void {
        if (this.finished) {
            return;
        }
        this.end('stdout');
        this.end('stderr');
        this.flush();
        this.finished = true;
    }
}

/** Concatenate the stdout/stderr of a bounded non-streaming tool run. */
export class BoundedBuffer {
    private chunks: Buffer[] = [];
    private size = 0;
    private truncated = false;

    constructor(private readonly maxBytes: number = PYTHON_TOOL_LIMITS.maxOutputBytes) {}

    append(chunk: Buffer | string): void {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
        const remaining = this.maxBytes - this.size;
        if (remaining <= 0) {
            this.truncated = true;
            return;
        }
        if (buffer.length > remaining) {
            this.chunks.push(Buffer.from(buffer.subarray(0, remaining)));
            this.size += remaining;
            this.truncated = true;
            return;
        }
        this.chunks.push(Buffer.from(buffer));
        this.size += buffer.length;
    }

    get wasTruncated(): boolean {
        return this.truncated;
    }

    get byteLength(): number {
        return this.size;
    }

    toString(): string {
        return Buffer.concat(this.chunks, this.size).toString('utf8');
    }
}

/** Verify a path is an existing directory and return its realpath. */
export async function realpathDirectory(candidate: unknown): Promise<string | undefined> {
    if (typeof candidate !== 'string' || candidate.length === 0 || !path.isAbsolute(candidate)) {
        return undefined;
    }
    try {
        const real = await fs.promises.realpath(candidate);
        const stat = await fs.promises.stat(real);
        return stat.isDirectory() ? real : undefined;
    } catch {
        return undefined;
    }
}

/** Verify a path is an existing regular file and return its realpath. */
export async function realpathFile(candidate: unknown): Promise<string | undefined> {
    if (typeof candidate !== 'string' || candidate.length === 0 || !path.isAbsolute(candidate)) {
        return undefined;
    }
    try {
        const real = await fs.promises.realpath(candidate);
        const stat = await fs.promises.stat(real);
        return stat.isFile() ? real : undefined;
    } catch {
        return undefined;
    }
}

/** Bound a raw stderr/stdout tail for a tool error message. */
export function boundedErrorText(value: string, maxLength = 1000): string {
    const text = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim();
    if (!text) {
        return '';
    }
    if (text.length <= maxLength) {
        return text;
    }
    return `${text.slice(0, maxLength - 3)}...`;
}
