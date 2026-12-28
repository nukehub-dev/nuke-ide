// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { describe, expect, it, vi } from 'vitest';
import { NUKE_NOTEBOOK_SCHEMA_VERSION } from '../common/nuke-notebook-protocol';
import type {
    ExecuteBatchRequest,
    NotebookEventPayload,
    NotebookServerEvent,
    SessionActionRequest,
    StartSessionRequest
} from '../common/nuke-notebook-protocol';
import { NotebookEventGate, NotebookRpcClient } from './notebook-rpc-client';

function serverEvent(
    payload: NotebookEventPayload,
    overrides?: Partial<Pick<NotebookServerEvent, 'schema' | 'sequence' | 'sessionId' | 'generation'>>
): NotebookServerEvent {
    return {
        schema: NUKE_NOTEBOOK_SCHEMA_VERSION,
        sequence: 1,
        sessionId: 'session-1',
        generation: 1,
        ...payload,
        ...overrides
    } as NotebookServerEvent;
}

function readyStatus(sequence = 1, generation = 1, sessionId = 'session-1'): NotebookServerEvent {
    return serverEvent({ kind: 'sessionStatus', status: 'ready' }, { sequence, generation, sessionId });
}

function createFakeBackend() {
    let closeListener: (() => void) | undefined;
    let subscriptions = 0;
    const backend = {
        getReadiness: vi.fn(async () => ({ ready: true })),
        startSession: vi.fn(async (_request: StartSessionRequest) => ({ ok: true, session: { sessionId: 'session-1', generation: 1 } })),
        executeBatch: vi.fn(async (request: ExecuteBatchRequest) => ({ ok: true, runId: request.runId })),
        inputReply: vi.fn(async () => ({ ok: true })),
        inspectVariables: vi.fn(async () => ({
            schemaVersion: 1,
            ok: true,
            variables: [],
            totalCount: 0,
            truncated: false,
            snapshotSequence: 1
        })),
        getLiveWidgets: vi.fn(async () => ({
            schemaVersion: 1 as const,
            ok: true,
            generation: 1,
            supported: true,
            enabled: false,
            models: []
        })),
        setLiveWidgetsEnabled: vi.fn(async () => ({
            schemaVersion: 1 as const,
            ok: true,
            generation: 1,
            supported: true,
            enabled: false,
            models: []
        })),
        updateLiveWidget: vi.fn(async () => ({
            schemaVersion: 1 as const,
            ok: false,
            generation: 1,
            sequence: 0,
            applied: false
        })),
        interrupt: vi.fn(async (_request: SessionActionRequest) => ({ ok: true })),
        restart: vi.fn(async (_request: SessionActionRequest) => ({ ok: true, generation: 2 })),
        shutdown: vi.fn(async (_request: SessionActionRequest) => ({ ok: true })),
        createFileExclusive: vi.fn(async () => ({ ok: true })),
        readFileVersion: vi.fn(async () => ({ ok: true, version: { token: 'v1' } })),
        replaceFileConditional: vi.fn(async () => ({ ok: true })),
        disposeOwner: vi.fn(async () => undefined),
        onDidCloseConnection: (listener: () => void) => {
            subscriptions += 1;
            closeListener = listener;
            return {
                dispose: () => {
                    if (closeListener === listener) {
                        closeListener = undefined;
                    }
                }
            };
        },
        close: () => closeListener?.(),
        closeSubscriptions: () => subscriptions
    };
    return backend;
}

describe('NotebookEventGate', () => {
    it('rejects unknown schema versions and malformed envelopes', () => {
        const gate = new NotebookEventGate();
        expect(gate.accept(serverEvent({ kind: 'sessionStatus', status: 'ready' }, { schema: 2, sequence: 1 }))).toMatchObject({
            accepted: false,
            reason: 'schema'
        });
        expect(gate.accept(null)).toMatchObject({ accepted: false, reason: 'invalid' });
        expect(gate.accept({ schema: 1 })).toMatchObject({ accepted: false, reason: 'invalid' });
        expect(gate.accept(readyStatus(1, 1, ''))).toMatchObject({ accepted: false, reason: 'invalid' });
        expect(gate.evaluate(readyStatus(-1))).toMatchObject({ accepted: false, reason: 'invalid' });
        expect(gate.evaluate(readyStatus(1.5))).toMatchObject({ accepted: false, reason: 'invalid' });
        expect(gate.accept({ ...readyStatus(1), kind: undefined })).toMatchObject({ accepted: false, reason: 'invalid' });
        expect(gate.evaluate(readyStatus(1))).toEqual({ accepted: true });
    });

    it('enforces monotonic sequence numbers per session and independent streams', () => {
        const gate = new NotebookEventGate();
        expect(gate.accept(readyStatus(0))).toEqual({ accepted: true });
        expect(gate.accept(readyStatus(1))).toEqual({ accepted: true });
        expect(gate.accept(readyStatus(1))).toMatchObject({ accepted: false, reason: 'outOfOrder' });
        expect(gate.accept(readyStatus(0))).toMatchObject({ accepted: false, reason: 'outOfOrder' });
        expect(gate.accept(readyStatus(5))).toEqual({ accepted: true });
        expect(gate.accept(readyStatus(4))).toMatchObject({ accepted: false, reason: 'outOfOrder' });

        // Another session has its own sequence counter.
        expect(gate.accept(readyStatus(0, 1, 'session-2'))).toEqual({ accepted: true });
        expect(gate.accept(readyStatus(1, 1, 'session-1'))).toMatchObject({ accepted: false, reason: 'outOfOrder' });
    });

    it('accepts a fresh sequence baseline for a newer generation and rejects stale generations', () => {
        const gate = new NotebookEventGate();
        expect(gate.accept(readyStatus(10, 1, 's'))).toEqual({ accepted: true });
        // Restart moved to generation 2 with a reset sequence counter.
        expect(gate.accept(readyStatus(0, 2, 's'))).toEqual({ accepted: true });
        expect(gate.accept(readyStatus(1, 2, 's'))).toEqual({ accepted: true });
        expect(gate.accept(readyStatus(99, 1, 's'))).toMatchObject({ accepted: false, reason: 'staleGeneration' });
        expect(gate.accept(readyStatus(1, 2, 's'))).toMatchObject({ accepted: false, reason: 'outOfOrder' });
        expect(gate.accept(readyStatus(2, 3, 's'))).toEqual({ accepted: true });
    });

    it('forgets sessions and resets stream state', () => {
        const gate = new NotebookEventGate({ maxSessions: 2 });
        expect(gate.accept(readyStatus(5, 1, 'a'))).toEqual({ accepted: true });
        expect(gate.accept(readyStatus(5, 1, 'b'))).toEqual({ accepted: true });
        expect(gate.accept(readyStatus(0, 1, 'a'))).toMatchObject({ accepted: false, reason: 'outOfOrder' });

        gate.forgetSession('a');
        expect(gate.accept(readyStatus(0, 1, 'a'))).toEqual({ accepted: true });
        gate.reset();
        expect(gate.accept(readyStatus(0, 1, 'b'))).toEqual({ accepted: true });

        // The oldest session is evicted when the tracked-session cap is reached.
        expect(gate.accept(readyStatus(0, 1, 'c'))).toEqual({ accepted: true });
        expect(gate.accept(readyStatus(0, 1, 'a'))).toEqual({ accepted: true });
    });
});

describe('NotebookRpcClient', () => {
    it('validates reverse-RPC events, emits accepted ones and warns on rejected ones', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const client = new NotebookRpcClient();
        const received: NotebookServerEvent[] = [];
        const rejected: unknown[] = [];
        client.onDidReceiveEvent((evt) => received.push(evt));
        client.onDidRejectEvent((evt) => rejected.push(evt));

        const first = readyStatus(1);
        client.onEvent(first);
        client.onEvent(first); // duplicate sequence
        client.onEvent(readyStatus(2, 1, 'other-session'));
        client.onEvent(serverEvent({ kind: 'sessionStatus', status: 'stopped' }, { schema: 99, sequence: 3 }));

        expect(received).toHaveLength(2);
        expect(received[0].sequence).toBe(1);
        expect(received[1].sessionId).toBe('other-session');
        expect(rejected).toHaveLength(2);
        expect(rejected[0]).toMatchObject({ reason: 'outOfOrder' });
        expect(rejected[1]).toMatchObject({ reason: 'schema' });
        expect(warn).toHaveBeenCalledTimes(2);
        expect(warn.mock.calls[0][0]).toContain('Dropped server event');
        warn.mockRestore();
        client.dispose();
    });

    it('delegates backend requests and tracks active run correlation', async () => {
        const client = new NotebookRpcClient();
        const backend = createFakeBackend();
        client.setBackend(backend);

        expect(await client.getReadiness()).toEqual({ ready: true });
        const startRequest: StartSessionRequest = {
            document: { workspaceId: 'ws', uri: 'file:///a.ipynb', modelId: 'm1', revision: 1 },
            targetId: 't1',
            targetRevision: 'r1',
            cwd: '/workspace',
            workspaceTrusted: true
        };
        expect((await client.startSession(startRequest)).ok).toBe(true);
        expect(backend.startSession).toHaveBeenCalledWith(startRequest);

        let releaseRun: (() => void) | undefined;
        backend.executeBatch.mockImplementation(async (request: ExecuteBatchRequest) => {
            expect(client.isRunActive(request.runId)).toBe(true);
            await new Promise<void>((resolve) => {
                releaseRun = resolve;
            });
            return { ok: true, runId: request.runId };
        });
        const runId = client.createRunId('cell');
        const runPromise = client.executeBatch({
            session: { sessionId: 's', generation: 1 },
            document: startRequest.document,
            runId,
            cells: [],
            stopOnError: true
        });
        await Promise.resolve();
        expect(client.isRunActive(runId)).toBe(true);
        releaseRun!();
        expect(await runPromise).toEqual({ ok: true, runId });
        expect(client.isRunActive(runId)).toBe(false);

        const action = { session: { sessionId: 's', generation: 1 }, document: startRequest.document };
        expect((await client.inputReply({ ...action, inputId: 'input-1', value: 'blue' })).ok).toBe(true);
        expect(backend.inputReply).toHaveBeenCalledWith({ ...action, inputId: 'input-1', value: 'blue' });
        expect((await client.interrupt(action)).ok).toBe(true);
        expect((await client.restart(action)).generation).toBe(2);
        expect((await client.shutdown(action)).ok).toBe(true);
        await client.disposeOwner();
        expect(backend.interrupt).toHaveBeenCalledTimes(1);
        expect(backend.restart).toHaveBeenCalledTimes(1);
        expect(backend.shutdown).toHaveBeenCalledTimes(1);
        expect(backend.disposeOwner).toHaveBeenCalledTimes(1);
        client.dispose();
    });

    it('rejects executeBatch without a runId and fails closed with no backend', async () => {
        const client = new NotebookRpcClient();
        await expect(client.getReadiness()).rejects.toThrow('backend connection is not available');
        const backend = createFakeBackend();
        client.setBackend(backend);
        await expect(
            client.executeBatch({
                session: { sessionId: 's', generation: 1 },
                document: { workspaceId: 'ws', uri: 'file:///a.ipynb', modelId: 'm', revision: 1 },
                runId: '',
                cells: [],
                stopOnError: true
            })
        ).rejects.toThrow('runId');
        expect(backend.executeBatch).not.toHaveBeenCalled();
        client.dispose();
    });

    it('creates unique run ids and tracks registered runs', () => {
        const client = new NotebookRpcClient();
        const first = client.createRunId('my run!');
        const second = client.createRunId('my run!');
        expect(first).not.toBe(second);
        expect(first).toMatch(/^nuke-notebook-myrun-\d+$/);
        const release = client.registerRun('manual-run');
        expect(client.isRunActive('manual-run')).toBe(true);
        release.dispose();
        expect(client.isRunActive('manual-run')).toBe(false);
        expect(() => client.registerRun('')).toThrow('runId');
        client.dispose();
    });

    it('resets the event gate and notifies listeners when the backend connection closes', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const client = new NotebookRpcClient();
        const backend = createFakeBackend();
        let lost = 0;
        client.onDidLoseConnection(() => {
            lost += 1;
        });
        client.setBackend(backend);
        expect(backend.closeSubscriptions()).toBe(1);

        const received: number[] = [];
        client.onDidReceiveEvent((evt) => received.push(evt.sequence));
        client.onEvent(readyStatus(10));
        expect(received).toEqual([10]);
        expect(client.receiveEvent(readyStatus(5))).toBe(false);
        expect(received).toEqual([10]);

        backend.close();
        expect(lost).toBe(1);
        // Fresh connection: sequence baseline is reset.
        client.onEvent(readyStatus(1));
        expect(received).toEqual([10, 1]);

        client.dispose();
        expect(() => client.getBackend()).not.toThrow();
        expect(client.getBackend()).toBeUndefined();
        expect(backend.closeSubscriptions()).toBe(1);
        warn.mockRestore();
    });
});
