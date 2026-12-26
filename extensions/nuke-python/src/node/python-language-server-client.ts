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
 * Bounded Content-Length JSON-RPC stdio client for the Python language server.
 *
 * Implements the small LSP framing subset directly with Node streams instead of
 * importing a JSON-RPC dependency. Frames are size-checked before payload
 * buffering, pending requests and request queues are bounded, and server
 * requests that could mutate the workspace (`workspace/applyEdit`) are always
 * refused. No workspace edit or server-initiated command is applied here.
 *
 * @module nuke-python/node
 */

import { Readable, Writable } from 'stream';
import { PYTHON_LANGUAGE_SERVER_LIMITS } from '../common/nuke-python-language-server';

export type PythonLanguageServerClientErrorCode = 'closed' | 'timeout' | 'protocol' | 'busy' | 'cancelled' | 'rpc' | 'failed';

export class PythonLanguageServerClientError extends Error {
    constructor(
        readonly code: PythonLanguageServerClientErrorCode,
        message: string
    ) {
        super(message);
        this.name = 'PythonLanguageServerClientError';
    }
}

export function isJsonRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sanitizeText(value: unknown, maxLength = 240): string {
    if (typeof value !== 'string') {
        return '';
    }
    const cleaned = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
    if (cleaned.length <= maxLength) {
        return cleaned;
    }
    return `${cleaned.slice(0, Math.max(0, maxLength - 1))}…`;
}

/** Encode one JSON-RPC message using LSP `Content-Length` headers. */
export function encodeLanguageServerMessage(
    message: unknown,
    maxMessageBytes: number = PYTHON_LANGUAGE_SERVER_LIMITS.maxMessageBytes
): Buffer {
    if (!isJsonRecord(message)) {
        throw new Error('Language server message must be a JSON object.');
    }
    let json: string;
    try {
        json = JSON.stringify(message);
    } catch {
        throw new Error('Language server message is not serializable.');
    }
    if (typeof json !== 'string') {
        throw new Error('Language server message is not serializable.');
    }
    const payloadLength = Buffer.byteLength(json, 'utf8');
    if (payloadLength > maxMessageBytes) {
        throw new Error('Language server message exceeds the maximum size.');
    }
    const header = Buffer.from(`Content-Length: ${payloadLength}\r\n\r\n`, 'ascii');
    return Buffer.concat([header, Buffer.from(json, 'utf8')]);
}

/**
 * Incremental decoder for LSP `Content-Length` framed JSON-RPC messages.
 *
 * Checks declared lengths before allocating payload buffers and throws bounded
 * errors on oversized, malformed or non-object messages. The decoder does not
 * recover after an error; callers should tear down the connection.
 */
export class ContentLengthDecoder {
    private buffer: Buffer = Buffer.alloc(0);
    private readonly maxMessageBytes: number;
    private readonly maxHeaderBytes: number;

    constructor(
        maxMessageBytes: number = PYTHON_LANGUAGE_SERVER_LIMITS.maxMessageBytes,
        maxHeaderBytes: number = PYTHON_LANGUAGE_SERVER_LIMITS.maxHeaderBytes
    ) {
        if (!Number.isSafeInteger(maxMessageBytes) || maxMessageBytes <= 0) {
            throw new Error('Invalid language server message limit.');
        }
        if (!Number.isSafeInteger(maxHeaderBytes) || maxHeaderBytes <= 0) {
            throw new Error('Invalid language server header limit.');
        }
        this.maxMessageBytes = maxMessageBytes;
        this.maxHeaderBytes = maxHeaderBytes;
    }

    get bufferedBytes(): number {
        return this.buffer.length;
    }

    reset(): void {
        this.buffer = Buffer.alloc(0);
    }

    push(chunk: Buffer): unknown[] {
        if (!Buffer.isBuffer(chunk)) {
            throw new Error('Language server frame chunk must be a Buffer.');
        }
        if (chunk.length === 0) {
            return [];
        }
        this.buffer = this.buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.buffer, chunk]);
        const messages: unknown[] = [];
        let offset = 0;
        try {
            while (this.buffer.length - offset >= 4) {
                const headerEnd = this.buffer.indexOf('\r\n\r\n', offset);
                if (headerEnd === -1) {
                    if (this.buffer.length - offset > this.maxHeaderBytes) {
                        throw new Error('Language server header exceeds the maximum size.');
                    }
                    break;
                }
                const headerLength = headerEnd - offset;
                if (headerLength > this.maxHeaderBytes) {
                    throw new Error('Language server header exceeds the maximum size.');
                }
                const headerText = this.buffer.subarray(offset, headerEnd).toString('ascii');
                let contentLength: number | undefined;
                for (const line of headerText.split('\r\n')) {
                    if (!line) {
                        continue;
                    }
                    const separator = line.indexOf(':');
                    if (separator <= 0) {
                        throw new Error('Malformed language server header.');
                    }
                    const name = line.slice(0, separator).trim().toLowerCase();
                    const value = line.slice(separator + 1).trim();
                    if (name !== 'content-length') {
                        continue;
                    }
                    if (!/^[0-9]+$/.test(value)) {
                        throw new Error('Invalid language server Content-Length header.');
                    }
                    if (contentLength !== undefined) {
                        throw new Error('Duplicate language server Content-Length header.');
                    }
                    contentLength = Number(value);
                }
                if (contentLength === undefined) {
                    throw new Error('Missing language server Content-Length header.');
                }
                if (!Number.isSafeInteger(contentLength) || contentLength < 0) {
                    throw new Error('Invalid language server Content-Length header.');
                }
                if (contentLength > this.maxMessageBytes) {
                    throw new Error('Language server message exceeds the maximum size.');
                }
                const payloadStart = headerEnd + 4;
                if (this.buffer.length - payloadStart < contentLength) {
                    break;
                }
                const payload = this.buffer.subarray(payloadStart, payloadStart + contentLength);
                let parsed: unknown;
                try {
                    parsed = JSON.parse(payload.toString('utf8'));
                } catch {
                    throw new Error('Malformed JSON-RPC message from language server.');
                }
                if (!isJsonRecord(parsed)) {
                    throw new Error('Language server message must be a JSON object.');
                }
                messages.push(parsed);
                offset = payloadStart + contentLength;
            }
        } catch (error) {
            this.reset();
            throw error instanceof Error ? error : new Error('Malformed language server frame.');
        }
        if (offset > 0) {
            this.buffer = offset === this.buffer.length ? Buffer.alloc(0) : Buffer.from(this.buffer.subarray(offset));
        }
        return messages;
    }
}

export interface PythonLanguageServerConfigurationItem {
    section?: unknown;
}

export interface PythonLanguageServerClientOptions {
    input: Writable;
    output: Readable;
    maxMessageBytes?: number;
    maxHeaderBytes?: number;
    maxPendingRequests?: number;
    defaultTimeoutMs?: number;
    /** Settings returned to `workspace/configuration`, built from the exact target. */
    configurationProvider: () => Record<string, unknown>;
    /** Workspace folders returned to `workspace/workspaceFolders`. */
    workspaceFoldersProvider: () => Array<{ uri: string; name: string }> | null;
    onNotification?: (method: string, params: unknown) => void;
    onClose?: (error: PythonLanguageServerClientError) => void;
}

interface PendingRequest {
    method: string;
    resolve: (value: unknown) => void;
    reject: (error: PythonLanguageServerClientError) => void;
    timer: NodeJS.Timeout;
    signal?: AbortSignal;
    abortListener?: () => void;
}

function resolveConfigurationSection(configuration: Record<string, unknown>, section: unknown): unknown {
    if (section === undefined || section === null) {
        return configuration;
    }
    if (typeof section !== 'string') {
        return null;
    }
    if (!section) {
        return configuration;
    }
    let current: unknown = configuration;
    for (const key of section.split('.')) {
        if (!key || !isJsonRecord(current) || !Object.prototype.hasOwnProperty.call(current, key)) {
            return null;
        }
        current = current[key];
    }
    return current;
}

/**
 * Small bounded JSON-RPC 2.0 client over a stdio stream pair.
 */
export class PythonLanguageServerClient {
    private readonly input: Writable;
    private readonly output: Readable;
    private readonly maxMessageBytes: number;
    private readonly maxPendingRequests: number;
    private readonly defaultTimeoutMs: number;
    private readonly configurationProvider: () => Record<string, unknown>;
    private readonly workspaceFoldersProvider: () => Array<{ uri: string; name: string }> | null;
    private readonly onNotification: ((method: string, params: unknown) => void) | undefined;
    private readonly onClose: ((error: PythonLanguageServerClientError) => void) | undefined;
    private readonly decoder: ContentLengthDecoder;
    private readonly pending = new Map<string, PendingRequest>();
    private nextId = 1;
    private closed = false;
    private closeError: PythonLanguageServerClientError | undefined;

    private readonly handleData = (chunk: Buffer | string): void => {
        if (this.closed) {
            return;
        }
        try {
            const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
            for (const message of this.decoder.push(buffer)) {
                this.handleMessage(message);
            }
        } catch (error) {
            this.close(
                new PythonLanguageServerClientError(
                    'protocol',
                    error instanceof Error ? sanitizeText(error.message) : 'Invalid language server message.'
                )
            );
        }
    };

    private readonly handleOutputError = (): void => {
        this.close(new PythonLanguageServerClientError('closed', 'Python language server output stream failed.'));
    };

    private readonly handleOutputEnd = (): void => {
        this.close(new PythonLanguageServerClientError('closed', 'Python language server output closed.'));
    };

    private readonly handleInputError = (): void => {
        this.close(new PythonLanguageServerClientError('closed', 'Python language server input stream failed.'));
    };

    constructor(options: PythonLanguageServerClientOptions) {
        this.input = options.input;
        this.output = options.output;
        this.maxMessageBytes = options.maxMessageBytes ?? PYTHON_LANGUAGE_SERVER_LIMITS.maxMessageBytes;
        this.maxPendingRequests = Math.max(1, options.maxPendingRequests ?? PYTHON_LANGUAGE_SERVER_LIMITS.maxPendingRequests);
        this.defaultTimeoutMs = Math.max(1, options.defaultTimeoutMs ?? PYTHON_LANGUAGE_SERVER_LIMITS.requestTimeoutMs);
        this.decoder = new ContentLengthDecoder(this.maxMessageBytes, options.maxHeaderBytes);
        this.configurationProvider = options.configurationProvider;
        this.workspaceFoldersProvider = options.workspaceFoldersProvider;
        this.onNotification = options.onNotification;
        this.onClose = options.onClose;
        this.output.on('data', this.handleData);
        this.output.on('error', this.handleOutputError);
        this.output.on('end', this.handleOutputEnd);
        this.output.on('close', this.handleOutputEnd);
        this.input.on('error', this.handleInputError);
    }

    get isClosed(): boolean {
        return this.closed;
    }

    get pendingRequestCount(): number {
        return this.pending.size;
    }

    sendRequest(method: string, params?: unknown, options: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<unknown> {
        if (this.closed) {
            return Promise.reject(new PythonLanguageServerClientError('closed', 'Python language server connection is closed.'));
        }
        if (typeof method !== 'string' || method.length === 0 || method.length > 128) {
            return Promise.reject(new PythonLanguageServerClientError('failed', 'Language server request method is invalid.'));
        }
        if (this.pending.size >= this.maxPendingRequests) {
            return Promise.reject(new PythonLanguageServerClientError('busy', 'Python language server request queue is full.'));
        }
        if (options.signal?.aborted) {
            return Promise.reject(new PythonLanguageServerClientError('cancelled', 'Python language server request was cancelled.'));
        }
        const id = this.nextId;
        this.nextId += 1;
        const key = String(id);
        let frame: Buffer;
        try {
            frame = encodeLanguageServerMessage(
                {
                    jsonrpc: '2.0',
                    id,
                    method,
                    ...(params !== undefined ? { params } : {})
                },
                this.maxMessageBytes
            );
        } catch (error) {
            return Promise.reject(
                new PythonLanguageServerClientError(
                    'failed',
                    error instanceof Error ? sanitizeText(error.message) : 'Language server request could not be encoded.'
                )
            );
        }
        const timeoutMs = Math.max(1, options.timeoutMs ?? this.defaultTimeoutMs);
        return new Promise<unknown>((resolve, reject) => {
            const pending: PendingRequest = {
                method,
                resolve,
                reject,
                timer: setTimeout(() => {
                    this.settlePending(
                        key,
                        new PythonLanguageServerClientError('timeout', 'Python language server request timed out.'),
                        true
                    );
                }, timeoutMs)
            };
            if (options.signal) {
                pending.signal = options.signal;
                pending.abortListener = () => {
                    this.settlePending(
                        key,
                        new PythonLanguageServerClientError('cancelled', 'Python language server request was cancelled.'),
                        true
                    );
                };
                options.signal.addEventListener('abort', pending.abortListener, { once: true });
            }
            this.pending.set(key, pending);
            if (!this.writeFrame(frame)) {
                this.settlePending(
                    key,
                    new PythonLanguageServerClientError('closed', 'Python language server connection is closed.'),
                    false
                );
            }
        });
    }

    sendNotification(method: string, params?: unknown): boolean {
        if (this.closed || typeof method !== 'string' || method.length === 0 || method.length > 128) {
            return false;
        }
        try {
            const frame = encodeLanguageServerMessage(
                {
                    jsonrpc: '2.0',
                    method,
                    ...(params !== undefined ? { params } : {})
                },
                this.maxMessageBytes
            );
            return this.writeFrame(frame);
        } catch {
            return false;
        }
    }

    /** Send `$/cancelRequest` for a still-pending numeric request id, if any. */
    cancelRequest(id: number): boolean {
        const key = String(id);
        const pending = this.pending.get(key);
        if (!pending) {
            return false;
        }
        this.settlePending(key, new PythonLanguageServerClientError('cancelled', 'Python language server request was cancelled.'), true);
        return true;
    }

    close(error?: PythonLanguageServerClientError): void {
        if (this.closed) {
            return;
        }
        this.closed = true;
        const closeError = error ?? new PythonLanguageServerClientError('closed', 'Python language server connection closed.');
        this.closeError = closeError;
        this.output.removeListener('data', this.handleData);
        this.output.removeListener('error', this.handleOutputError);
        this.output.removeListener('end', this.handleOutputEnd);
        this.output.removeListener('close', this.handleOutputEnd);
        this.input.removeListener('error', this.handleInputError);
        for (const pending of [...this.pending.values()]) {
            clearTimeout(pending.timer);
            if (pending.signal && pending.abortListener) {
                pending.signal.removeEventListener('abort', pending.abortListener);
            }
            try {
                pending.reject(closeError);
            } catch {
                // Ignore consumer rejection handlers.
            }
        }
        this.pending.clear();
        this.decoder.reset();
        if (this.onClose) {
            try {
                this.onClose(closeError);
            } catch {
                // Close listeners must not throw into stream callbacks.
            }
        }
    }

    dispose(): void {
        this.close(new PythonLanguageServerClientError('closed', 'Python language server client was disposed.'));
    }

    getCloseError(): PythonLanguageServerClientError | undefined {
        return this.closeError;
    }

    private writeFrame(frame: Buffer): boolean {
        if (this.closed) {
            return false;
        }
        try {
            this.input.write(frame);
            return true;
        } catch {
            return false;
        }
    }

    private settlePending(key: string, error: PythonLanguageServerClientError, sendCancel: boolean): void {
        const pending = this.pending.get(key);
        if (!pending) {
            return;
        }
        this.pending.delete(key);
        clearTimeout(pending.timer);
        if (pending.signal && pending.abortListener) {
            pending.signal.removeEventListener('abort', pending.abortListener);
        }
        if (sendCancel && !this.closed) {
            this.sendNotification('$/cancelRequest', { id: Number(key) });
        }
        pending.reject(error);
    }

    private handleMessage(message: unknown): void {
        if (this.closed || !isJsonRecord(message)) {
            return;
        }
        const hasId = Object.prototype.hasOwnProperty.call(message, 'id');
        const hasMethod = typeof message.method === 'string' && message.method.length > 0;
        if (hasMethod && hasId) {
            void this.handleServerRequest(message);
            return;
        }
        if (hasMethod) {
            this.handleServerNotification(message);
            return;
        }
        if (hasId) {
            this.handleServerResponse(message);
        }
    }

    private handleServerResponse(message: Record<string, unknown>): void {
        const rawId = message.id;
        if (typeof rawId !== 'number' && typeof rawId !== 'string') {
            return;
        }
        const key = String(rawId);
        const pending = this.pending.get(key);
        if (!pending) {
            // Late or stale response after cancellation/timeout is dropped.
            return;
        }
        this.pending.delete(key);
        clearTimeout(pending.timer);
        if (pending.signal && pending.abortListener) {
            pending.signal.removeEventListener('abort', pending.abortListener);
        }
        if (isJsonRecord(message.error)) {
            const errorMessage = sanitizeText(message.error.message, 240) || 'Language server request failed.';
            pending.reject(new PythonLanguageServerClientError('rpc', errorMessage));
            return;
        }
        pending.resolve(message.result);
    }

    private handleServerNotification(message: Record<string, unknown>): void {
        const method = message.method as string;
        if (!this.onNotification) {
            return;
        }
        try {
            this.onNotification(method, message.params);
        } catch {
            // Notification consumer failures must not break the reader loop.
        }
    }

    private async handleServerRequest(message: Record<string, unknown>): Promise<void> {
        const rawId = message.id;
        if (typeof rawId !== 'number' && typeof rawId !== 'string') {
            return;
        }
        const method = message.method as string;
        const params = message.params;
        try {
            const result = await this.dispatchServerRequest(method, params);
            this.writeResponse({ jsonrpc: '2.0', id: rawId, result: result === undefined ? null : result });
        } catch (error) {
            if (error instanceof PythonLanguageServerMethodNotFound) {
                this.writeResponse({
                    jsonrpc: '2.0',
                    id: rawId,
                    error: { code: -32601, message: 'Method not found.' }
                });
            } else {
                this.writeResponse({
                    jsonrpc: '2.0',
                    id: rawId,
                    error: { code: -32603, message: sanitizeText(error instanceof Error ? error.message : '', 200) || 'Request failed.' }
                });
            }
        }
    }

    private async dispatchServerRequest(method: string, params: unknown): Promise<unknown> {
        switch (method) {
            case 'workspace/configuration': {
                if (!isJsonRecord(params) || !Array.isArray(params.items)) {
                    throw new Error('Invalid workspace/configuration parameters.');
                }
                if (params.items.length > 256) {
                    throw new Error('Too many workspace/configuration items.');
                }
                let configuration: Record<string, unknown> = {};
                try {
                    const provided = this.configurationProvider();
                    if (isJsonRecord(provided)) {
                        configuration = provided;
                    }
                } catch {
                    configuration = {};
                }
                return params.items.map((item) => (isJsonRecord(item) ? resolveConfigurationSection(configuration, item.section) : null));
            }
            case 'workspace/workspaceFolders': {
                try {
                    const folders = this.workspaceFoldersProvider();
                    if (!Array.isArray(folders)) {
                        return null;
                    }
                    return folders
                        .filter(
                            (folder): folder is { uri: string; name: string } =>
                                isJsonRecord(folder) && typeof folder.uri === 'string' && typeof folder.name === 'string'
                        )
                        .slice(0, 32)
                        .map((folder) => ({ uri: folder.uri, name: folder.name }));
                } catch {
                    return null;
                }
            }
            case 'client/registerCapability':
            case 'window/workDoneProgress/create':
            case 'workspace/codeLens/refresh':
            case 'workspace/semanticTokens/refresh':
            case 'workspace/inlayHint/refresh':
            case 'workspace/diagnostic/refresh':
            case 'window/showMessageRequest':
                return null;
            case 'workspace/applyEdit':
                return {
                    applied: false,
                    failureReason: 'Nuke Python does not apply language server workspace edits.'
                };
            default:
                throw new PythonLanguageServerMethodNotFound();
        }
    }

    private writeResponse(response: Record<string, unknown>): void {
        if (this.closed) {
            return;
        }
        try {
            this.input.write(encodeLanguageServerMessage(response, this.maxMessageBytes));
        } catch {
            this.close(new PythonLanguageServerClientError('closed', 'Python language server connection is closed.'));
        }
    }
}

class PythonLanguageServerMethodNotFound extends Error {}
