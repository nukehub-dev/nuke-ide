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

import { PassThrough } from 'stream';
import { describe, expect, it } from 'vitest';
import {
    ContentLengthDecoder,
    encodeLanguageServerMessage,
    PythonLanguageServerClient,
    PythonLanguageServerClientError
} from './python-language-server-client';

const CONFIGURATION = {
    python: { pythonPath: '/workspace/.venv/bin/python' },
    basedpyright: { analysis: { diagnosticMode: 'openFilesOnly', typeCheckingMode: 'standard' } }
};
const FOLDERS = [{ uri: 'file:///workspace', name: 'workspace' }];

function createHarness(options: { maxPendingRequests?: number; defaultTimeoutMs?: number; maxMessageBytes?: number } = {}) {
    const input = new PassThrough();
    const output = new PassThrough();
    const clientToServer: unknown[] = [];
    const serverDecoder = new ContentLengthDecoder(16 * 1024 * 1024);
    const waiters: Array<{
        predicate: (message: Record<string, unknown>) => boolean;
        resolve: (message: Record<string, unknown>) => void;
    }> = [];
    const queued: Record<string, unknown>[] = [];
    input.on('data', (chunk: Buffer) => {
        for (const message of serverDecoder.push(chunk) as Record<string, unknown>[]) {
            clientToServer.push(message);
            const index = waiters.findIndex((waiter) => waiter.predicate(message));
            if (index >= 0) {
                waiters.splice(index, 1)[0].resolve(message);
            } else {
                queued.push(message);
            }
        }
    });
    const waitForMessage = (predicate: (message: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> => {
        const index = queued.findIndex(predicate);
        if (index >= 0) {
            return Promise.resolve(queued.splice(index, 1)[0]);
        }
        return new Promise((resolve) => {
            waiters.push({ predicate, resolve });
        });
    };
    const notifications: Array<{ method: string; params: unknown }> = [];
    const closeErrors: PythonLanguageServerClientError[] = [];
    const client = new PythonLanguageServerClient({
        input,
        output,
        maxPendingRequests: options.maxPendingRequests,
        defaultTimeoutMs: options.defaultTimeoutMs,
        maxMessageBytes: options.maxMessageBytes,
        configurationProvider: () => CONFIGURATION,
        workspaceFoldersProvider: () => FOLDERS,
        onNotification: (method, params) => notifications.push({ method, params }),
        onClose: (error) => closeErrors.push(error)
    });
    const sendFromServer = (message: unknown): void => {
        output.write(encodeLanguageServerMessage(message));
    };
    return { client, input, output, clientToServer, waitForMessage, sendFromServer, notifications, closeErrors };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
    const started = Date.now();
    while (!predicate()) {
        if (Date.now() - started > timeoutMs) {
            throw new Error('Timed out waiting for condition');
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
}

describe('Content-Length language server framing', () => {
    it('encodes and decodes coalesced, partial and multibyte messages', () => {
        const first = { jsonrpc: '2.0', id: 1, result: { text: 'héllo 😀' } };
        const second = { jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { extra: true } };
        const data = Buffer.concat([encodeLanguageServerMessage(first), encodeLanguageServerMessage(second)]);
        const decoder = new ContentLengthDecoder(1024 * 1024);
        const decoded: unknown[] = [];
        for (const byte of data) {
            decoded.push(...decoder.push(Buffer.from([byte])));
        }
        expect(decoded).toEqual([first, second]);
        expect(decoder.bufferedBytes).toBe(0);
    });

    it('accepts case-insensitive and extra headers while preserving JSON fields', () => {
        const payload = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 3, result: null, unknownField: 1 }), 'utf8');
        const frame = Buffer.concat([
            Buffer.from(`content-length: ${payload.length}\r\nContent-Type: application/vscode-jsonrpc; charset=utf-8\r\n\r\n`, 'ascii'),
            payload
        ]);
        const decoder = new ContentLengthDecoder();
        expect(decoder.push(frame)).toEqual([{ jsonrpc: '2.0', id: 3, result: null, unknownField: 1 }]);
    });

    it('rejects oversized, malformed, and non-object messages before allocating payloads', () => {
        const decoder = new ContentLengthDecoder(32, 64);
        expect(() => decoder.push(Buffer.from('Content-Length: 33\r\n\r\n', 'ascii'))).toThrow(/exceeds/i);
        expect(decoder.bufferedBytes).toBe(0);
        expect(() => decoder.push(Buffer.from('X'.repeat(65), 'ascii'))).toThrow(/header exceeds/i);
        expect(() => decoder.push(Buffer.from('X: 1\r\n\r\n', 'ascii'))).toThrow(/Content-Length/i);
        expect(() => decoder.push(Buffer.from('Content-Length: abc\r\n\r\n', 'ascii'))).toThrow(/Content-Length/i);
        expect(() => decoder.push(Buffer.from('Content-Length: 1\r\nContent-Length: 1\r\n\r\nx', 'ascii'))).toThrow(/Duplicate/i);
        const malformed = Buffer.concat([Buffer.from('Content-Length: 1\r\n\r\n', 'ascii'), Buffer.from('{', 'ascii')]);
        expect(() => decoder.push(malformed)).toThrow(/Malformed JSON/i);
        const arrayPayload = Buffer.from('[1,2]', 'utf8');
        const arrayFrame = Buffer.concat([Buffer.from(`Content-Length: ${arrayPayload.length}\r\n\r\n`, 'ascii'), arrayPayload]);
        expect(() => decoder.push(arrayFrame)).toThrow(/JSON object/i);
    });

    it('rejects oversized outbound messages', () => {
        expect(() => encodeLanguageServerMessage({ jsonrpc: '2.0', id: 1, result: 'x'.repeat(100) }, 20)).toThrow(/maximum size/i);
        expect(() => encodeLanguageServerMessage([], 100)).toThrow(/JSON object/i);
    });
});

describe('PythonLanguageServerClient', () => {
    it('resolves requests, drops stale responses, and maps RPC errors to bounded messages', async () => {
        const harness = createHarness();
        const pending = harness.client.sendRequest('test/echo', { value: 1 });
        const outgoing = await harness.waitForMessage((message) => message.method === 'test/echo');
        expect(outgoing).toMatchObject({ jsonrpc: '2.0', id: 1, method: 'test/echo', params: { value: 1 } });
        harness.sendFromServer({ jsonrpc: '2.0', id: 999, result: { stale: true } });
        harness.sendFromServer({ jsonrpc: '2.0', id: 1, result: { echoed: 1 } });
        await expect(pending).resolves.toEqual({ echoed: 1 });

        const failing = harness.client.sendRequest('test/fail');
        const failOutgoing = await harness.waitForMessage((message) => message.method === 'test/fail');
        harness.sendFromServer({
            jsonrpc: '2.0',
            id: failOutgoing.id,
            error: { code: -32000, message: 'Bad\u0000thing happened' }
        });
        await expect(failing).rejects.toMatchObject({ code: 'rpc', message: 'Bad thing happened' });
        harness.client.dispose();
    });

    it('times out, sends $/cancelRequest, and supports AbortSignal cancellation', async () => {
        const harness = createHarness({ defaultTimeoutMs: 1000 });
        const timedOut = harness.client.sendRequest('test/slow', undefined, { timeoutMs: 25 });
        const request = await harness.waitForMessage((message) => message.method === 'test/slow');
        await expect(timedOut).rejects.toMatchObject({ code: 'timeout' });
        const cancel = await harness.waitForMessage((message) => message.method === '$/cancelRequest');
        expect(cancel.params).toEqual({ id: request.id });
        harness.sendFromServer({ jsonrpc: '2.0', id: request.id, result: 'late' });

        const controller = new AbortController();
        const cancelled = harness.client.sendRequest('test/cancel', undefined, { signal: controller.signal });
        const cancelOutgoing = await harness.waitForMessage((message) => message.method === 'test/cancel');
        controller.abort();
        await expect(cancelled).rejects.toMatchObject({ code: 'cancelled' });
        const cancelNotice = await harness.waitForMessage(
            (message) => message.method === '$/cancelRequest' && (message.params as { id?: unknown })?.id === cancelOutgoing.id
        );
        expect(cancelNotice.params).toEqual({ id: cancelOutgoing.id });

        const preAborted = new AbortController();
        preAborted.abort();
        await expect(harness.client.sendRequest('test/never', undefined, { signal: preAborted.signal })).rejects.toMatchObject({
            code: 'cancelled'
        });
        harness.client.dispose();
    });

    it('bounds pending requests and rejects when full', async () => {
        const harness = createHarness({ maxPendingRequests: 2 });
        const first = harness.client.sendRequest('test/one');
        const second = harness.client.sendRequest('test/two');
        await expect(harness.client.sendRequest('test/three')).rejects.toMatchObject({ code: 'busy' });
        expect(harness.client.pendingRequestCount).toBe(2);
        const one = await harness.waitForMessage((message) => message.method === 'test/one');
        const two = await harness.waitForMessage((message) => message.method === 'test/two');
        harness.sendFromServer({ jsonrpc: '2.0', id: one.id, result: 1 });
        harness.sendFromServer({ jsonrpc: '2.0', id: two.id, result: 2 });
        await expect(first).resolves.toBe(1);
        await expect(second).resolves.toBe(2);
        harness.client.dispose();
    });

    it('fails pending requests and closes on protocol errors or stream loss', async () => {
        const harness = createHarness();
        const pending = harness.client.sendRequest('test/pending');
        await harness.waitForMessage((message) => message.method === 'test/pending');
        harness.output.write('Content-Length: 999999999\r\n\r\n');
        await expect(pending).rejects.toMatchObject({ code: 'protocol' });
        expect(harness.client.isClosed).toBe(true);
        expect(harness.closeErrors).toHaveLength(1);
        expect(harness.closeErrors[0].code).toBe('protocol');
        await expect(harness.client.sendRequest('test/after')).rejects.toMatchObject({ code: 'closed' });
        expect(harness.client.sendNotification('test/n', {})).toBe(false);

        const second = createHarness();
        const hanging = second.client.sendRequest('test/hang');
        await second.waitForMessage((message) => message.method === 'test/hang');
        second.output.end();
        await expect(hanging).rejects.toMatchObject({ code: 'closed' });
        expect(second.client.isClosed).toBe(true);
    });

    it('answers server configuration/folders/capability requests and refuses workspace edits', async () => {
        const harness = createHarness();
        const before = JSON.stringify(CONFIGURATION);

        harness.sendFromServer({
            jsonrpc: '2.0',
            id: 'cfg',
            method: 'workspace/configuration',
            params: {
                items: [
                    { section: 'python.pythonPath' },
                    { section: 'basedpyright.analysis' },
                    { section: 'unknown.section' },
                    { section: 5 },
                    {}
                ]
            }
        });
        const configResponse = await harness.waitForMessage((message) => message.id === 'cfg');
        expect(configResponse.result).toEqual([
            '/workspace/.venv/bin/python',
            { diagnosticMode: 'openFilesOnly', typeCheckingMode: 'standard' },
            null,
            null,
            CONFIGURATION
        ]);

        harness.sendFromServer({
            jsonrpc: '2.0',
            id: 'folders',
            method: 'workspace/workspaceFolders'
        });
        const folderResponse = await harness.waitForMessage((message) => message.id === 'folders');
        expect(folderResponse.result).toEqual(FOLDERS);

        for (const [index, method] of ['client/registerCapability', 'window/workDoneProgress/create'].entries()) {
            harness.sendFromServer({ jsonrpc: '2.0', id: `cap-${index}`, method, params: {} });
            const response = await harness.waitForMessage((message) => message.id === `cap-${index}`);
            expect(response.result).toBeNull();
        }

        harness.sendFromServer({
            jsonrpc: '2.0',
            id: 'edit',
            method: 'workspace/applyEdit',
            params: {
                edit: {
                    changes: {
                        'file:///workspace/a.py': [
                            { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, newText: 'x' }
                        ]
                    }
                }
            }
        });
        const editResponse = await harness.waitForMessage((message) => message.id === 'edit');
        expect(editResponse.result).toEqual({
            applied: false,
            failureReason: 'Nuke Python does not apply language server workspace edits.'
        });
        expect(JSON.stringify(CONFIGURATION)).toBe(before);

        harness.sendFromServer({ jsonrpc: '2.0', id: 'unknown', method: 'workspace/executeCommand', params: {} });
        const unknownResponse = await harness.waitForMessage((message) => message.id === 'unknown');
        expect(unknownResponse.error).toMatchObject({ code: -32601 });

        const tooManyItems = Array.from({ length: 257 }, () => ({ section: 'python' }));
        harness.sendFromServer({
            jsonrpc: '2.0',
            id: 'cfg-too-many',
            method: 'workspace/configuration',
            params: { items: tooManyItems }
        });
        const tooManyResponse = await harness.waitForMessage((message) => message.id === 'cfg-too-many');
        expect((tooManyResponse.error as { code: number }).code).toBe(-32603);
        harness.client.dispose();
    });

    it('forwards notifications and ignores notifications after dispose', async () => {
        const harness = createHarness();
        harness.sendFromServer({
            jsonrpc: '2.0',
            method: 'textDocument/publishDiagnostics',
            params: { uri: 'file:///workspace/a.py', diagnostics: [] }
        });
        await waitFor(() => harness.notifications.length === 1);
        expect(harness.notifications[0].method).toBe('textDocument/publishDiagnostics');
        expect(harness.client.isClosed).toBe(false);
        harness.client.dispose();
        harness.sendFromServer({ jsonrpc: '2.0', method: 'late/notification', params: {} });
        expect(harness.notifications).toHaveLength(1);
    });

    it('rejects invalid requests and notifies close listeners once', async () => {
        const harness = createHarness();
        await expect(harness.client.sendRequest('', undefined)).rejects.toMatchObject({ code: 'failed' });
        const pending = harness.client.sendRequest('test/pending');
        await harness.waitForMessage((message) => message.method === 'test/pending');
        harness.client.close();
        harness.client.close();
        await expect(pending).rejects.toMatchObject({ code: 'closed' });
        expect(harness.closeErrors).toHaveLength(1);
    });
});
