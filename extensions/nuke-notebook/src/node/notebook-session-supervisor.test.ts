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

import { ChildProcess, spawn as realSpawn, SpawnOptions } from 'child_process';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PassThrough } from 'stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExecuteBatchRequest, NOTEBOOK_LIMITS, NotebookServerEvent, PythonTargetRef, SessionRef } from '../common/nuke-notebook-protocol';
import { encodeFrame, FrameDecoder } from './framed-transport';
import {
    createNotebookError,
    NotebookSessionStartRequest,
    NotebookSessionSupervisor,
    NotebookSessionSupervisorOptions
} from './notebook-session-supervisor';

const activeChildren: FakeChild[] = [];
const tempDirs: string[] = [];
let killCalls: { pid: number; signal?: string | number }[] = [];
let nextPid = 430_000;

class FakeChild extends EventEmitter {
    readonly pid: number;
    readonly stdout = new PassThrough();
    readonly stderr = new PassThrough();
    readonly stdin = new PassThrough();
    readonly receivedFrames: Record<string, unknown>[] = [];
    readonly killSignals: (NodeJS.Signals | number | undefined)[] = [];
    exited = false;
    autoExitOnShutdown = false;
    private readonly decoder = new FrameDecoder();
    private readonly rawInput: Buffer[] = [];

    constructor(pid: number) {
        super();
        this.pid = pid;
        this.stdin.on('data', (chunk: Buffer) => {
            this.rawInput.push(Buffer.from(chunk));
            try {
                const frames = this.decoder.push(chunk);
                for (const frame of frames) {
                    if (frame && typeof frame === 'object' && !Array.isArray(frame)) {
                        const record = frame as Record<string, unknown>;
                        this.receivedFrames.push(record);
                        if (record.type === 'shutdown' && this.autoExitOnShutdown) {
                            setImmediate(() => this.exit(0, null));
                        }
                    }
                }
            } catch {
                // Ignore malformed test input; tests inspect receivedFrames.
            }
        });
    }

    send(frame: unknown): void {
        this.stdout.write(encodeFrame(frame));
    }

    sendRaw(buffer: Buffer): void {
        this.stdout.write(buffer);
    }

    kill(signal?: NodeJS.Signals | number): boolean {
        this.killSignals.push(signal);
        return true;
    }

    exit(code: number | null = 0, signal: NodeJS.Signals | null = null): void {
        if (this.exited) {
            return;
        }
        this.exited = true;
        this.emit('exit', code, signal);
        this.emit('close', code, signal);
    }
}

async function waitFor(predicate: () => boolean, timeoutMs = 1500, label = 'condition'): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (predicate()) {
            return;
        }
        await new Promise((resolve) => setTimeout(resolve, 3));
    }
    throw new Error(`Timed out waiting for ${label}`);
}

interface Harness {
    supervisor: NotebookSessionSupervisor;
    base: string;
    cwd: string;
    runtimeRoot: string;
    helperPath: string;
    spawnMock: ReturnType<typeof vi.fn>;
    children: FakeChild[];
    spawnOptions: SpawnOptions[];
    request(overrides?: Partial<NotebookSessionStartRequest>): NotebookSessionStartRequest;
    privateDirCount(): number;
}

function createHarness(config: Partial<NotebookSessionSupervisorOptions> = {}, mockKills = true): Harness {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-notebook-test-'));
    tempDirs.push(base);
    const cwd = path.join(base, 'cwd');
    fs.mkdirSync(cwd, { recursive: true });
    const runtimeRoot = path.join(base, 'runtime');
    const helperPath = path.join(base, 'notebook_helper.py');
    fs.writeFileSync(helperPath, '# fake helper\n');
    const children: FakeChild[] = [];
    const spawnOptions: SpawnOptions[] = [];
    const spawnMock = vi.fn((_executable: string, _args: string[], options: SpawnOptions) => {
        const child = new FakeChild(nextPid++);
        children.push(child);
        activeChildren.push(child);
        spawnOptions.push(options);
        return child as unknown as ChildProcess;
    });
    if (mockKills) {
        vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
            killCalls.push({ pid, signal });
            const child = activeChildren.find((candidate) => candidate.pid === Math.abs(pid));
            if (child && (signal === 'SIGKILL' || signal === 9)) {
                setImmediate(() => child.exit(null, 'SIGKILL'));
            }
            return true;
        }) as typeof process.kill);
    }
    const supervisor = new NotebookSessionSupervisor();
    supervisor.configure({
        helperPath,
        spawn: spawnMock as unknown as typeof realSpawn,
        runtimeRoot,
        startupTimeoutMs: 120,
        interruptAckMs: 80,
        shutdownGraceMs: 50,
        env: { HARNESS_ENV: 'harness-value' },
        ...config
    });
    const baseDocument = {
        workspaceId: 'ws',
        uri: 'file:///workspace/a.ipynb',
        modelId: 'model-1',
        revision: 1
    };
    return {
        supervisor,
        base,
        cwd,
        runtimeRoot,
        helperPath,
        spawnMock,
        children,
        spawnOptions,
        privateDirCount(): number {
            try {
                return fs.readdirSync(runtimeRoot).length;
            } catch {
                return 0;
            }
        },
        request(overrides: Partial<NotebookSessionStartRequest> = {}): NotebookSessionStartRequest {
            const targetId = overrides.targetId ?? 'py-1';
            const targetRevision = overrides.targetRevision ?? 'rev-1';
            const target: PythonTargetRef =
                overrides.target ??
                ({
                    id: targetId,
                    kind: 'venv',
                    displayName: 'Test Env',
                    pythonVersion: '3.13.0',
                    revision: targetRevision
                } as PythonTargetRef);
            return {
                document: baseDocument,
                targetId,
                targetRevision,
                cwd,
                workspaceTrusted: true,
                workspaceRoot: base,
                target,
                executable: '/opt/targets/py-1/bin/python',
                environment: { TARGET_ONLY: 'target-value', SHARED_NAME: 'target' },
                ...overrides
            };
        }
    };
}

function documentWith(uri: string, modelId: string): NotebookSessionStartRequest['document'] {
    return { workspaceId: 'ws', uri, modelId, revision: 1 };
}

async function startReady(
    harness: Harness,
    events: NotebookServerEvent[],
    options: {
        overrides?: Partial<NotebookSessionStartRequest>;
        ownerId?: string;
        autoExitOnShutdown?: boolean;
        emit?: (event: NotebookServerEvent) => void;
    } = {}
): Promise<{
    result: Awaited<ReturnType<NotebookSessionSupervisor['startSession']>>;
    request: NotebookSessionStartRequest;
    child: FakeChild;
    emit: (event: NotebookServerEvent) => void;
}> {
    const emit = options.emit ?? ((event: NotebookServerEvent) => events.push(event));
    const request = harness.request(options.overrides);
    const promise = harness.supervisor.startSession(options.ownerId ?? 'owner-1', request, emit);
    const child = harness.children[harness.children.length - 1];
    await waitFor(() => child.receivedFrames.some((frame) => frame.type === 'start'), 1500, 'start frame');
    if (options.autoExitOnShutdown) {
        child.autoExitOnShutdown = true;
    }
    child.send({ type: 'ready', protocol: 1, pythonVersion: '3.13.0', generation: 1 });
    const result = await promise;
    return { result, request, child, emit };
}

function batchRequest(
    session: SessionRef,
    document: ExecuteBatchRequest['document'],
    overrides: Partial<ExecuteBatchRequest> = {}
): ExecuteBatchRequest {
    return {
        session,
        document,
        runId: 'run-1',
        cells: [
            {
                cell: { cellId: 'cell-a', handle: 1, sourceVersion: 1 },
                source: 'print("hello")',
                language: 'python'
            }
        ],
        stopOnError: true,
        ...overrides
    };
}

function eventKinds(events: NotebookServerEvent[]): string[] {
    return events.map((event) => (event as { kind: string }).kind);
}

beforeEach(() => {
    activeChildren.length = 0;
    killCalls = [];
});

afterEach(() => {
    vi.restoreAllMocks();
    for (const dir of tempDirs.splice(0)) {
        try {
            fs.rmSync(dir, { recursive: true, force: true });
        } catch {
            // Ignore temp cleanup.
        }
    }
});

describe('NotebookSessionSupervisor startSession', () => {
    it('spawns an isolated helper with target env only and emits starting/ready', async () => {
        const harness = createHarness();
        const events: NotebookServerEvent[] = [];
        const request = harness.request();
        const promise = harness.supervisor.startSession('owner-1', request, (event) => events.push(event));
        const child = harness.children[0];
        await waitFor(() => child.receivedFrames.some((frame) => frame.type === 'start'));
        const spawnCall = harness.spawnMock.mock.calls[0];
        const args = spawnCall[1] as string[];
        const options = harness.spawnOptions[0];
        const runtimeRoot = args[args.indexOf('--runtime-root') + 1];
        expect(spawnCall[0]).toBe('/opt/targets/py-1/bin/python');
        expect(args[0]).toBe('-I');
        expect(args[1]).toBe(harness.helperPath);
        expect(args.slice(2)).toEqual(['--cwd', harness.cwd, '--runtime-root', runtimeRoot]);
        expect(runtimeRoot.startsWith(harness.runtimeRoot)).toBe(true);
        const stat = fs.statSync(runtimeRoot);
        if (process.platform !== 'win32') {
            expect(stat.mode & 0o777).toBe(0o700);
        }
        expect(options.shell).toBe(false);
        expect(options.env).toEqual({ HARNESS_ENV: 'harness-value', TARGET_ONLY: 'target-value', SHARED_NAME: 'target' });
        expect(options.env?.PATH).toBeUndefined();
        const startFrame = child.receivedFrames.find((frame) => frame.type === 'start');
        expect(startFrame).toMatchObject({
            type: 'start',
            cwd: harness.cwd,
            targetId: 'py-1',
            targetRevision: 'rev-1',
            generation: 1
        });
        expect(events[0]).toMatchObject({
            kind: 'sessionStatus',
            status: 'starting',
            schema: 1,
            sequence: 1,
            generation: 1
        });
        child.send({ type: 'ready', protocol: 1, pythonVersion: '3.13.0', generation: 1 });
        const result = await promise;
        expect(result.ok).toBe(true);
        expect(result.session?.generation).toBe(1);
        expect(result.session?.sessionId).toBe(events[0].sessionId);
        expect(result.target).toEqual(request.target);
        expect(events[1]).toMatchObject({
            kind: 'sessionStatus',
            status: 'ready',
            schema: 1,
            sequence: 2,
            generation: 1
        });
        expect(JSON.stringify(result)).not.toContain('/opt/targets');
    });

    it('does not leak process.env credentials into the helper environment', async () => {
        const harness = createHarness();
        const previous = process.env.NUKE_TEST_PROCESS_SECRET;
        process.env.NUKE_TEST_PROCESS_SECRET = 'must-not-leak';
        try {
            const events: NotebookServerEvent[] = [];
            await startReady(harness, events);
            const env = harness.spawnOptions[0].env ?? {};
            expect(env.NUKE_TEST_PROCESS_SECRET).toBeUndefined();
            expect(env.TARGET_ONLY).toBe('target-value');
        } finally {
            if (previous === undefined) {
                delete process.env.NUKE_TEST_PROCESS_SECRET;
            } else {
                process.env.NUKE_TEST_PROCESS_SECRET = previous;
            }
        }
    });

    it('uses executableSelection when a resolved target is supplied', async () => {
        const harness = createHarness({
            executableSelection: (resolution) => `/selected/${resolution.target?.id ?? 'none'}/python`
        });
        const events: NotebookServerEvent[] = [];
        const target: PythonTargetRef = { id: 'py-1', kind: 'conda', displayName: 'Env', revision: 'rev-1' };
        const request = harness.request({
            resolution: {
                target,
                launch: {
                    targetId: 'py-1',
                    revision: 'rev-1',
                    executable: '/launch/python',
                    kind: 'conda',
                    cwdPolicy: 'document',
                    environment: { LAUNCH: 'env' }
                }
            }
        });
        const promise = harness.supervisor.startSession('owner-1', request, (event) => events.push(event));
        const child = harness.children[0];
        await waitFor(() => child.receivedFrames.some((frame) => frame.type === 'start'));
        expect(harness.spawnMock.mock.calls[0][0]).toBe('/selected/py-1/python');
        child.send({ type: 'ready', protocol: 1, pythonVersion: '3.13.0', generation: 1 });
        expect((await promise).ok).toBe(true);
    });

    it('denies untrusted workspaces and outside cwd without spawning', async () => {
        const harness = createHarness();
        const events: NotebookServerEvent[] = [];
        const untrusted = await harness.supervisor.startSession('owner-1', harness.request({ workspaceTrusted: false }), (event) =>
            events.push(event)
        );
        expect(untrusted).toMatchObject({ ok: false, error: { code: 'denied' } });
        const outsideCwd = path.join(os.tmpdir(), 'outside-workspace-cwd');
        const outside = await harness.supervisor.startSession(
            'owner-1',
            harness.request({ workspaceRoot: harness.base, cwd: outsideCwd }),
            (event) => events.push(event)
        );
        expect(outside).toMatchObject({ ok: false, error: { code: 'denied' } });
        const missing = await harness.supervisor.startSession(
            'owner-1',
            harness.request({ cwd: path.join(harness.base, 'missing-cwd') }),
            (event) => events.push(event)
        );
        expect(missing).toMatchObject({ ok: false, error: { code: 'unsupported' } });
        expect(harness.spawnMock).not.toHaveBeenCalled();
        expect(events).toEqual([]);
    });

    it('reuses one live session per document for split editors and rejects different targets', async () => {
        const harness = createHarness();
        const events: NotebookServerEvent[] = [];
        const first = await startReady(harness, events);
        expect(first.result.ok).toBe(true);
        const secondEvents: NotebookServerEvent[] = [];
        const second = await harness.supervisor.startSession('owner-1', first.request, (event) => secondEvents.push(event));
        expect(second).toEqual({ ok: true, session: first.result.session, target: first.request.target });
        expect(harness.spawnMock).toHaveBeenCalledTimes(1);
        const conflictingTarget: PythonTargetRef = { id: 'py-2', kind: 'venv', displayName: 'Other', revision: 'rev-2' };
        const conflict = await harness.supervisor.startSession(
            'owner-1',
            harness.request({ targetId: 'py-2', targetRevision: 'rev-2', target: conflictingTarget }),
            (event) => secondEvents.push(event)
        );
        expect(conflict.ok).toBe(false);
        expect(conflict.error?.code).toBe('busy');
        expect(conflict.error?.message).toContain(first.result.session!.sessionId);
        expect(conflict.error?.message.length).toBeLessThanOrEqual(240);
        expect(harness.spawnMock).toHaveBeenCalledTimes(1);
    });

    it('enforces per-owner and total caps with busy errors and no eviction', async () => {
        const harness = createHarness({ maxSessionsPerOwner: 1, maxSessionsTotal: 2 });
        const events: NotebookServerEvent[] = [];
        const first = await startReady(harness, events, { ownerId: 'owner-1' });
        const ownerLimit = await harness.supervisor.startSession(
            'owner-1',
            harness.request({
                document: documentWith('file:///workspace/b.ipynb', 'model-b')
            }),
            (event) => events.push(event)
        );
        expect(ownerLimit.error?.code).toBe('busy');
        expect(ownerLimit.error?.message).toContain(first.result.session!.sessionId);
        expect(harness.spawnMock).toHaveBeenCalledTimes(1);
        first.child.autoExitOnShutdown = true;
        await harness.supervisor.shutdown('owner-1', { session: first.result.session!, document: first.request.document });

        const totalFirst = await startReady(harness, events, { ownerId: 'owner-1' });
        const totalSecond = await startReady(harness, events, {
            ownerId: 'owner-2',
            overrides: { document: documentWith('file:///workspace/c.ipynb', 'model-c') }
        });
        const totalLimit = await harness.supervisor.startSession(
            'owner-3',
            harness.request({ document: documentWith('file:///workspace/d.ipynb', 'model-d') }),
            (event) => events.push(event)
        );
        expect(totalLimit.error?.code).toBe('busy');
        expect(totalLimit.error?.message).toContain(totalFirst.result.session!.sessionId);
        expect(harness.spawnMock).toHaveBeenCalledTimes(3);
        expect(totalSecond.result.ok).toBe(true);
        totalFirst.child.autoExitOnShutdown = true;
        totalSecond.child.autoExitOnShutdown = true;
        await harness.supervisor.shutdownAll();
    });

    it('maps helper setupRequired error to a structured failure and cleans up', async () => {
        const harness = createHarness();
        const events: NotebookServerEvent[] = [];
        const promise = harness.supervisor.startSession('owner-1', harness.request(), (event) => events.push(event));
        const child = harness.children[0];
        await waitFor(() => child.receivedFrames.some((frame) => frame.type === 'start'));
        child.send({
            type: 'error',
            error: { code: 'setupRequired', message: 'Missing packages\nwith details ' + 'x'.repeat(400) }
        });
        const result = await promise;
        expect(result.ok).toBe(false);
        expect(result.error?.code).toBe('setupRequired');
        expect(result.error?.message.length).toBeLessThanOrEqual(240);
        expect(result.error?.message).not.toContain('\n');
        expect(events.map((event) => (event as { status?: string }).status)).toEqual(['starting', 'failed']);
        expect(harness.privateDirCount()).toBe(0);
        expect((result as { session?: unknown }).session).toBeUndefined();
    });

    it('times out startup, terminates the helper, and removes the private runtime dir', async () => {
        const harness = createHarness({ startupTimeoutMs: 25, shutdownGraceMs: 25 });
        const events: NotebookServerEvent[] = [];
        const promise = harness.supervisor.startSession('owner-1', harness.request(), (event) => events.push(event));
        const child = harness.children[0];
        await waitFor(() => child.receivedFrames.some((frame) => frame.type === 'start'));
        expect(harness.privateDirCount()).toBe(1);
        const result = await promise;
        expect(result.ok).toBe(false);
        expect(result.error?.code).toBe('timeout');
        expect(events[events.length - 1]).toMatchObject({ kind: 'sessionStatus', status: 'failed', error: { code: 'timeout' } });
        expect(harness.privateDirCount()).toBe(0);
        expect(killCalls.length).toBeGreaterThanOrEqual(2);
        expect(killCalls[0].signal).toBe('SIGTERM');
        expect(killCalls.some((call) => call.signal === 'SIGKILL')).toBe(true);
    });

    it('reports spawn errors as unavailableTarget without throwing', async () => {
        const harness = createHarness({ shutdownGraceMs: 20 });
        const events: NotebookServerEvent[] = [];
        const promise = harness.supervisor.startSession('owner-1', harness.request(), (event) => events.push(event));
        const child = harness.children[0];
        child.emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }));
        const result = await promise;
        expect(result.ok).toBe(false);
        expect(result.error?.code).toBe('unavailableTarget');
        expect(harness.privateDirCount()).toBe(0);
        expect(events[events.length - 1]).toMatchObject({ kind: 'sessionStatus', status: 'failed', error: { code: 'unavailableTarget' } });
    });
});

describe('NotebookSessionSupervisor executeBatch', () => {
    it('serializes batches, forwards events with monotonic envelopes, and returns batch result', async () => {
        const harness = createHarness();
        const events: NotebookServerEvent[] = [];
        const { result: started, request, child } = await startReady(harness, events);
        expect(started.ok).toBe(true);
        const session = started.session!;
        const batch = batchRequest(session, request.document, {
            cells: [
                { cell: { cellId: 'cell-a', handle: 1, sourceVersion: 1 }, source: 'print(1)', language: 'py' },
                { cell: { cellId: 'cell-b', handle: 2, sourceVersion: 1 }, source: '2 + 2', language: 'python' }
            ]
        });
        const batchPromise = harness.supervisor.executeBatch('owner-1', batch);
        await waitFor(() => child.receivedFrames.some((frame) => frame.type === 'executeBatch'));
        const frame = child.receivedFrames.find((item) => item.type === 'executeBatch')!;
        expect(frame).toMatchObject({
            type: 'executeBatch',
            runId: 'run-1',
            generation: 1,
            stopOnError: true
        });
        expect(frame.cells).toEqual([
            { cellHandle: 1, cellId: 'cell-a', sourceVersion: 1, source: 'print(1)', language: 'python' },
            { cellHandle: 2, cellId: 'cell-b', sourceVersion: 1, source: '2 + 2', language: 'python' }
        ]);
        child.send({ type: 'executionInput', generation: 1, runId: 'run-1', cellHandle: 1, executionCount: 1 });
        child.send({
            type: 'output',
            generation: 1,
            runId: 'run-1',
            cellHandle: 1,
            output: {
                outputId: 'stream-1',
                items: [{ mime: 'application/vnd.code.notebook.stdout', data: 'hi\n', encoding: 'utf8' }]
            },
            append: true
        });
        child.send({
            type: 'output',
            generation: 1,
            runId: 'run-1',
            cellHandle: 1,
            output: {
                outputId: 'stream-1',
                items: [{ mime: 'application/vnd.code.notebook.stdout', data: 'again\n', encoding: 'utf8' }]
            },
            append: true
        });
        child.send({
            type: 'output',
            generation: 1,
            runId: 'run-1',
            cellHandle: 1,
            output: {
                outputId: 'result-1',
                items: [{ mime: 'text/plain', data: '42', encoding: 'utf8' }],
                metadata: { note: 'ok' }
            },
            append: false
        });
        child.send({ type: 'cellFinished', generation: 1, runId: 'run-1', cellHandle: 1, status: 'ok', executionCount: 1 });
        child.send({ type: 'executionInput', generation: 1, runId: 'run-1', cellHandle: 2, executionCount: 2 });
        child.send({ type: 'cellFinished', generation: 1, runId: 'run-1', cellHandle: 2, status: 'ok', executionCount: 2 });
        child.send({ type: 'batchFinished', generation: 1, runId: 'run-1', status: 'ok' });
        const result = await batchPromise;
        expect(result).toEqual({ ok: true, runId: 'run-1' });

        expect(eventKinds(events)).toEqual([
            'sessionStatus',
            'sessionStatus',
            'sessionStatus',
            'executionInput',
            'output',
            'output',
            'output',
            'cellFinished',
            'executionInput',
            'cellFinished',
            'batchFinished',
            'sessionStatus'
        ]);
        expect(events.map((event) => event.sequence)).toEqual(events.map((_, index) => index + 1));
        expect(events.every((event) => event.schema === 1 && event.sessionId === session.sessionId)).toBe(true);
        const outputEvents = events.filter((event) => event.kind === 'output') as Extract<NotebookServerEvent, { kind: 'output' }>[];
        expect(outputEvents.map((event) => event.output.outputId)).toEqual(['stream-1', 'stream-1', 'result-1']);
        expect(outputEvents.map((event) => event.append)).toEqual([true, true, false]);
        expect(outputEvents[0].output.items[0].data).toBe('hi\n');
        expect(outputEvents[2].output.metadata).toEqual({ note: 'ok' });
        const statusEvents = events.filter((event) => event.kind === 'sessionStatus') as Extract<
            NotebookServerEvent,
            { kind: 'sessionStatus' }
        >[];
        expect(statusEvents.map((event) => event.status)).toEqual(['starting', 'ready', 'busy', 'ready']);
    });

    it('returns a structured failure for an error batch without a helper error payload', async () => {
        const harness = createHarness();
        const events: NotebookServerEvent[] = [];
        const { result: started, request, child } = await startReady(harness, events);
        const batchPromise = harness.supervisor.executeBatch('owner-1', batchRequest(started.session!, request.document));
        await waitFor(() => child.receivedFrames.some((frame) => frame.type === 'executeBatch'));
        child.send({ type: 'cellFinished', generation: 1, runId: 'run-1', cellHandle: 1, status: 'error', executionCount: 1 });
        child.send({ type: 'batchFinished', generation: 1, runId: 'run-1', status: 'error' });
        const result = await batchPromise;
        expect(result).toMatchObject({
            ok: false,
            runId: 'run-1',
            error: { code: 'unsupported', message: 'Notebook execution failed.' }
        });
        expect(events.some((event) => event.kind === 'batchFinished' && event.status === 'error')).toBe(true);
    });

    it('verifies ownership, document/generation agreement, language, and source size', async () => {
        const harness = createHarness();
        const events: NotebookServerEvent[] = [];
        const { result: started, request, child } = await startReady(harness, events);
        const session = started.session!;
        const denied = await harness.supervisor.executeBatch('owner-2', batchRequest(session, request.document));
        expect(denied.error?.code).toBe('denied');
        const staleModel = await harness.supervisor.executeBatch(
            'owner-1',
            batchRequest(session, { ...request.document, modelId: 'other-model' })
        );
        expect(staleModel.error?.code).toBe('staleDocument');
        const staleRevision = await harness.supervisor.executeBatch('owner-1', batchRequest(session, { ...request.document, revision: 0 }));
        expect(staleRevision.error?.code).toBe('staleDocument');
        const staleGeneration = await harness.supervisor.executeBatch(
            'owner-1',
            batchRequest({ ...session, generation: 2 }, request.document)
        );
        expect(staleGeneration.error?.code).toBe('staleDocument');
        const badLanguage = await harness.supervisor.executeBatch(
            'owner-1',
            batchRequest(session, request.document, {
                cells: [{ cell: { handle: 1, sourceVersion: 1 }, source: '1', language: 'r' }]
            })
        );
        expect(badLanguage.error?.code).toBe('unsupported');
        const tooLarge = await harness.supervisor.executeBatch(
            'owner-1',
            batchRequest(session, request.document, {
                cells: [
                    { cell: { handle: 1, sourceVersion: 1 }, source: 'x'.repeat(NOTEBOOK_LIMITS.maxSourceBytes + 1), language: 'python' }
                ]
            })
        );
        expect(tooLarge.error?.code).toBe('unsupported');
        expect(child.receivedFrames.filter((frame) => frame.type === 'executeBatch')).toHaveLength(0);
        expect(events.filter((event) => event.kind === 'sessionStatus').map((event) => event.kind)).toHaveLength(2);
    });

    it('queues concurrent batches behind the active batch', async () => {
        const harness = createHarness();
        const events: NotebookServerEvent[] = [];
        const { result: started, request, child } = await startReady(harness, events);
        const session = started.session!;
        const first = harness.supervisor.executeBatch('owner-1', batchRequest(session, request.document, { runId: 'run-1' }));
        await waitFor(() => child.receivedFrames.filter((frame) => frame.type === 'executeBatch').length === 1);
        const second = harness.supervisor.executeBatch('owner-1', batchRequest(session, request.document, { runId: 'run-2' }));
        await new Promise((resolve) => setTimeout(resolve, 10));
        let executeFrames = child.receivedFrames.filter((frame) => frame.type === 'executeBatch');
        expect(executeFrames.map((frame) => frame.runId)).toEqual(['run-1']);
        child.send({ type: 'batchFinished', generation: 1, runId: 'run-1', status: 'ok' });
        expect(await first).toEqual({ ok: true, runId: 'run-1' });
        await waitFor(() => child.receivedFrames.filter((frame) => frame.type === 'executeBatch').length === 2);
        executeFrames = child.receivedFrames.filter((frame) => frame.type === 'executeBatch');
        expect(executeFrames.map((frame) => frame.runId)).toEqual(['run-1', 'run-2']);
        child.send({ type: 'batchFinished', generation: 1, runId: 'run-2', status: 'ok' });
        expect(await second).toEqual({ ok: true, runId: 'run-2' });
        const statusEvents = events.filter((event) => event.kind === 'sessionStatus') as Extract<
            NotebookServerEvent,
            { kind: 'sessionStatus' }
        >[];
        expect(statusEvents.map((event) => event.status)).toEqual(['starting', 'ready', 'busy', 'ready']);
    });

    it('drops oversized helper output, emits one truncation notice, and still finishes status', async () => {
        const harness = createHarness();
        const events: NotebookServerEvent[] = [];
        const { result: started, request, child } = await startReady(harness, events);
        const batchPromise = harness.supervisor.executeBatch('owner-1', batchRequest(started.session!, request.document));
        await waitFor(() => child.receivedFrames.some((frame) => frame.type === 'executeBatch'));
        const huge = 'a'.repeat(NOTEBOOK_LIMITS.maxRichItemBytes + 1);
        child.send({
            type: 'output',
            generation: 1,
            runId: 'run-1',
            cellHandle: 1,
            output: { outputId: 'huge', items: [{ mime: 'text/plain', data: huge, encoding: 'utf8' }] },
            append: false
        });
        child.send({
            type: 'output',
            generation: 1,
            runId: 'run-1',
            cellHandle: 1,
            output: { outputId: 'later', items: [{ mime: 'text/plain', data: 'small', encoding: 'utf8' }] },
            append: false
        });
        child.send({
            type: 'output',
            generation: 1,
            runId: 'run-1',
            cellHandle: 1,
            output: { outputId: 'huge-2', items: [{ mime: 'text/plain', data: huge, encoding: 'utf8' }] },
            append: false
        });
        child.send({ type: 'cellFinished', generation: 1, runId: 'run-1', cellHandle: 1, status: 'ok', executionCount: 1 });
        child.send({ type: 'batchFinished', generation: 1, runId: 'run-1', status: 'ok' });
        expect(await batchPromise).toEqual({ ok: true, runId: 'run-1' });
        const outputEvents = events.filter((event) => event.kind === 'output') as Extract<NotebookServerEvent, { kind: 'output' }>[];
        expect(outputEvents).toHaveLength(1);
        expect(outputEvents[0].output).toMatchObject({
            outputId: 'truncated:run-1:1',
            items: [{ mime: 'text/plain', encoding: 'utf8' }]
        });
        expect(outputEvents[0].output.items[0].data).toContain('truncated');
        expect(outputEvents[0].append).toBe(false);
        expect(eventKinds(events)).toContain('cellFinished');
        expect(eventKinds(events)).toContain('batchFinished');
    });

    it('drops late/stale-run and malformed helper events without breaking the session', async () => {
        const harness = createHarness();
        const events: NotebookServerEvent[] = [];
        const { result: started, request, child } = await startReady(harness, events);
        const batchPromise = harness.supervisor.executeBatch('owner-1', batchRequest(started.session!, request.document));
        await waitFor(() => child.receivedFrames.some((frame) => frame.type === 'executeBatch'));
        child.send({ type: 'executionInput', generation: 1, runId: 'stale-run', cellHandle: 1, executionCount: 9 });
        child.send({ type: 'output', generation: 1, runId: 'run-1', cellHandle: 1, output: { outputId: 'bad' }, append: 'yes' });
        child.send({ type: 'cellFinished', generation: 1, runId: 'run-1', cellHandle: 1, status: 'nonsense' });
        child.send({ type: 'cellFinished', generation: 1, runId: 'run-1', cellHandle: 1, status: 'ok', executionCount: 1 });
        child.send({ type: 'batchFinished', generation: 1, runId: 'run-1', status: 'ok' });
        expect(await batchPromise).toEqual({ ok: true, runId: 'run-1' });
        expect(events.filter((event) => event.kind === 'executionInput')).toHaveLength(0);
        expect(events.filter((event) => event.kind === 'output')).toHaveLength(0);
        expect(events.filter((event) => event.kind === 'cellFinished')).toHaveLength(1);
    });
});

describe('NotebookSessionSupervisor inspectVariables', () => {
    it('sends one fixed schema request and returns a validated bounded summary', async () => {
        const harness = createHarness();
        const events: NotebookServerEvent[] = [];
        const { result: started, request, child } = await startReady(harness, events);
        const session = started.session!;
        const promise = harness.supervisor.inspectVariables('owner-1', {
            schemaVersion: 1,
            session,
            document: request.document
        });
        await waitFor(() => child.receivedFrames.some((frame) => frame.type === 'inspectVariables'));
        const frame = child.receivedFrames.find((item) => item.type === 'inspectVariables')!;
        expect(frame).toEqual({
            type: 'inspectVariables',
            requestId: expect.any(String),
            generation: 1,
            schemaVersion: 1
        });
        expect(Object.keys(frame).sort()).toEqual(['generation', 'requestId', 'schemaVersion', 'type']);
        child.send({
            type: 'result',
            command: 'inspectVariables',
            requestId: frame.requestId,
            schemaVersion: 1,
            generation: 1,
            ok: true,
            variables: [
                { name: 'alpha', type: 'int' },
                { name: 'beta', type: 'list' }
            ],
            totalCount: 2,
            truncated: false,
            snapshotSequence: 3
        });
        await expect(promise).resolves.toEqual({
            schemaVersion: 1,
            ok: true,
            variables: [
                { name: 'alpha', type: 'int' },
                { name: 'beta', type: 'list' }
            ],
            totalCount: 2,
            truncated: false,
            snapshotSequence: 3,
            generation: 1
        });
        expect(events.filter((event) => event.kind !== 'sessionStatus')).toHaveLength(0);
    });

    it('propagates truncated value and summary details and treats malformed truncation flags as false', async () => {
        const harness = createHarness();
        const events: NotebookServerEvent[] = [];
        const { result: started, request, child } = await startReady(harness, events);
        const session = started.session!;
        const base = { schemaVersion: 1, session, document: request.document };
        const inspectDetail = async (variableName: string, detail: Record<string, unknown>) => {
            const promise = harness.supervisor.inspectVariables('owner-1', { ...base, variableName });
            await waitFor(() =>
                child.receivedFrames.some((frame) => frame.type === 'inspectVariables' && frame.variableName === variableName)
            );
            const frame = child.receivedFrames.find((item) => item.type === 'inspectVariables' && item.variableName === variableName)!;
            child.send({
                type: 'result',
                command: 'inspectVariables',
                requestId: frame.requestId,
                schemaVersion: 1,
                generation: 1,
                ok: true,
                detail,
                snapshotSequence: 1
            });
            return promise;
        };

        await expect(
            inspectDetail('label', { name: 'label', typeName: 'str', kind: 'value', text: 'abcd…', truncated: true })
        ).resolves.toEqual({
            schemaVersion: 1,
            ok: true,
            detail: { name: 'label', typeName: 'str', kind: 'value', text: 'abcd…', truncated: true },
            snapshotSequence: 1,
            generation: 1
        });
        await expect(
            inspectDetail('huge', {
                name: 'huge',
                typeName: 'int',
                kind: 'summary',
                text: 'Numeric preview disabled.',
                truncated: true
            })
        ).resolves.toMatchObject({
            ok: true,
            detail: { name: 'huge', typeName: 'int', kind: 'summary', text: 'Numeric preview disabled.', truncated: true }
        });
        await expect(inspectDetail('malformed', { name: 'malformed', kind: 'value', text: 'x', truncated: 'yes' })).resolves.toMatchObject({
            ok: true,
            detail: { name: 'malformed', kind: 'value', text: 'x', truncated: false }
        });
    });

    it('counts Unicode code points for variable name length limits', async () => {
        const harness = createHarness();
        const events: NotebookServerEvent[] = [];
        const { result: started, request, child } = await startReady(harness, events);
        const session = started.session!;
        const base = { schemaVersion: 1, session, document: request.document };
        const unicodeName = '\u{20000}'.repeat(41);
        expect(unicodeName.length).toBe(82);
        expect([...unicodeName].length).toBe(41);

        const accepted = harness.supervisor.inspectVariables('owner-1', base);
        await waitFor(() => child.receivedFrames.filter((frame) => frame.type === 'inspectVariables').length === 1);
        let frame = child.receivedFrames.filter((item) => item.type === 'inspectVariables')[0];
        child.send({
            type: 'result',
            command: 'inspectVariables',
            requestId: frame.requestId,
            schemaVersion: 1,
            generation: 1,
            ok: true,
            variables: [{ name: unicodeName, type: 'int' }],
            totalCount: 1,
            truncated: false,
            snapshotSequence: 1
        });
        await expect(accepted).resolves.toMatchObject({
            ok: true,
            variables: [{ name: unicodeName, type: 'int' }],
            totalCount: 1,
            truncated: false
        });

        const rejected = harness.supervisor.inspectVariables('owner-1', base);
        await waitFor(() => child.receivedFrames.filter((frame) => frame.type === 'inspectVariables').length === 2);
        frame = child.receivedFrames.filter((item) => item.type === 'inspectVariables')[1];
        child.send({
            type: 'result',
            command: 'inspectVariables',
            requestId: frame.requestId,
            schemaVersion: 1,
            generation: 1,
            ok: true,
            variables: [{ name: '\u{20000}'.repeat(81), type: 'int' }],
            totalCount: 1,
            truncated: false,
            snapshotSequence: 2
        });
        await expect(rejected).resolves.toMatchObject({ ok: false, error: { code: 'unsupported' } });
    });

    it('counts Unicode code points for summary typeName and preview limits', async () => {
        const harness = createHarness();
        const events: NotebookServerEvent[] = [];
        const { result: started, request, child } = await startReady(harness, events);
        const session = started.session!;
        const base = { schemaVersion: 1, session, document: request.document };
        const supplementary = '\u{20000}';
        const typeName = supplementary.repeat(64);
        const preview = supplementary.repeat(160);
        expect(typeName.length).toBe(128);
        expect(preview.length).toBe(320);
        let requestIndex = 0;
        const inspectSummary = async (variables: Record<string, unknown>[]) => {
            const promise = harness.supervisor.inspectVariables('owner-1', base);
            await waitFor(() => child.receivedFrames.filter((frame) => frame.type === 'inspectVariables').length === requestIndex + 1);
            const frame = child.receivedFrames.filter((item) => item.type === 'inspectVariables')[requestIndex];
            requestIndex += 1;
            child.send({
                type: 'result',
                command: 'inspectVariables',
                requestId: frame.requestId,
                schemaVersion: 1,
                generation: 1,
                ok: true,
                variables,
                totalCount: variables.length,
                truncated: false,
                snapshotSequence: requestIndex
            });
            return promise;
        };

        await expect(inspectSummary([{ name: 'text', type: 'str', typeName, preview }])).resolves.toMatchObject({
            ok: true,
            variables: [{ name: 'text', type: 'str', typeName, preview }]
        });
        await expect(inspectSummary([{ name: 'text', type: 'str', typeName: supplementary.repeat(65), preview }])).resolves.toMatchObject({
            ok: false,
            error: { code: 'unsupported' }
        });
        await expect(inspectSummary([{ name: 'text', type: 'str', typeName, preview: supplementary.repeat(161) }])).resolves.toMatchObject({
            ok: false,
            error: { code: 'unsupported' }
        });
    });

    it('counts Unicode code points for variable detail content limits', async () => {
        const harness = createHarness();
        const events: NotebookServerEvent[] = [];
        const { result: started, request, child } = await startReady(harness, events);
        const session = started.session!;
        const base = { schemaVersion: 1, session, document: request.document };
        const supplementary = '\u{20000}';
        let requestIndex = 0;
        const inspectDetail = async (variableName: string, detail: Record<string, unknown>) => {
            const promise = harness.supervisor.inspectVariables('owner-1', { ...base, variableName });
            await waitFor(() => child.receivedFrames.filter((frame) => frame.type === 'inspectVariables').length === requestIndex + 1);
            const frame = child.receivedFrames.filter((item) => item.type === 'inspectVariables')[requestIndex];
            requestIndex += 1;
            child.send({
                type: 'result',
                command: 'inspectVariables',
                requestId: frame.requestId,
                schemaVersion: 1,
                generation: 1,
                ok: true,
                detail,
                snapshotSequence: requestIndex
            });
            return promise;
        };

        const scalar = supplementary.repeat(2100);
        expect(scalar.length).toBe(4200);
        await expect(
            inspectDetail('scalar', { name: 'scalar', typeName: 'str', kind: 'value', text: scalar, truncated: false })
        ).resolves.toEqual({
            schemaVersion: 1,
            ok: true,
            detail: { name: 'scalar', typeName: 'str', kind: 'value', text: scalar, truncated: false },
            snapshotSequence: 1,
            generation: 1
        });
        await expect(
            inspectDetail('scalar', { name: 'scalar', kind: 'value', text: supplementary.repeat(4001), truncated: true })
        ).resolves.toMatchObject({ ok: false, error: { code: 'unsupported' } });

        const cell = supplementary.repeat(101);
        const column = supplementary.repeat(61);
        expect(cell.length).toBe(202);
        expect(column.length).toBe(122);
        await expect(
            inspectDetail('frame', {
                name: 'frame',
                typeName: 'DataFrame',
                kind: 'table',
                columns: [column, 7],
                rows: [[cell, null]],
                totalRows: 1,
                totalColumns: 2,
                truncated: false
            })
        ).resolves.toEqual({
            schemaVersion: 1,
            ok: true,
            detail: {
                name: 'frame',
                typeName: 'DataFrame',
                kind: 'table',
                columns: [column, '7'],
                rows: [[cell, null]],
                totalRows: 1,
                totalColumns: 2,
                truncated: false
            },
            snapshotSequence: 3,
            generation: 1
        });
        await expect(
            inspectDetail('frame', {
                name: 'frame',
                kind: 'table',
                columns: ['c'],
                rows: [[supplementary.repeat(201)]],
                totalRows: 1,
                totalColumns: 1
            })
        ).resolves.toMatchObject({ ok: false, error: { code: 'unsupported' } });
        await expect(
            inspectDetail('frame', {
                name: 'frame',
                kind: 'table',
                columns: [supplementary.repeat(121)],
                rows: [['x']],
                totalRows: 1,
                totalColumns: 1
            })
        ).resolves.toMatchObject({ ok: false, error: { code: 'unsupported' } });

        const dtype = supplementary.repeat(64);
        await expect(
            inspectDetail('arr', { name: 'arr', typeName: 'ndarray', kind: 'array', shape: [1], dtype, truncated: false })
        ).resolves.toMatchObject({
            ok: true,
            detail: { name: 'arr', typeName: 'ndarray', kind: 'array', shape: [1], dtype, truncated: false }
        });
        await expect(
            inspectDetail('arr', { name: 'arr', kind: 'array', shape: [1], dtype: supplementary.repeat(65), truncated: false })
        ).resolves.toMatchObject({ ok: false, error: { code: 'unsupported' } });

        const unicodeTypeName = supplementary.repeat(64);
        await expect(
            inspectDetail('typed', { name: 'typed', typeName: unicodeTypeName, kind: 'value', text: 'x', truncated: false })
        ).resolves.toMatchObject({ ok: true, detail: { name: 'typed', typeName: unicodeTypeName, kind: 'value', text: 'x' } });
        await expect(
            inspectDetail('typed', {
                name: 'typed',
                typeName: supplementary.repeat(65),
                kind: 'value',
                text: 'x',
                truncated: false
            })
        ).resolves.toMatchObject({ ok: false, error: { code: 'unsupported' } });
    });

    it('enforces protocol, ownership, generation, document, idle state and single-flight limits', async () => {
        const harness = createHarness();
        const events: NotebookServerEvent[] = [];
        const { result: started, request, child } = await startReady(harness, events);
        const session = started.session!;
        const base = { schemaVersion: 1, session, document: request.document };
        await expect(harness.supervisor.inspectVariables('owner-1', { ...base, schemaVersion: 2 })).resolves.toMatchObject({
            ok: false,
            error: { code: 'unsupported' }
        });
        await expect(harness.supervisor.inspectVariables('owner-2', base)).resolves.toMatchObject({
            ok: false,
            error: { code: 'denied' }
        });
        await expect(
            harness.supervisor.inspectVariables('owner-1', { ...base, session: { ...session, generation: 2 } })
        ).resolves.toMatchObject({ ok: false, error: { code: 'staleDocument' } });
        await expect(
            harness.supervisor.inspectVariables('owner-1', { ...base, document: { ...request.document, revision: 0 } })
        ).resolves.toMatchObject({ ok: false, error: { code: 'staleDocument' } });
        expect(child.receivedFrames.filter((frame) => frame.type === 'inspectVariables')).toHaveLength(0);

        const batch = harness.supervisor.executeBatch('owner-1', batchRequest(session, request.document));
        await waitFor(() => child.receivedFrames.some((frame) => frame.type === 'executeBatch'));
        await expect(harness.supervisor.inspectVariables('owner-1', base)).resolves.toMatchObject({
            ok: false,
            error: { code: 'busy' }
        });
        child.send({ type: 'batchFinished', generation: 1, runId: 'run-1', status: 'ok' });
        expect(await batch).toEqual({ ok: true, runId: 'run-1' });

        const first = harness.supervisor.inspectVariables('owner-1', base);
        await waitFor(() => child.receivedFrames.filter((frame) => frame.type === 'inspectVariables').length === 1);
        const frame = child.receivedFrames.find((item) => item.type === 'inspectVariables')!;
        await expect(harness.supervisor.inspectVariables('owner-1', base)).resolves.toMatchObject({
            ok: false,
            error: { code: 'busy' }
        });
        await expect(
            harness.supervisor.executeBatch('owner-1', batchRequest(session, request.document, { runId: 'run-during-inspect' }))
        ).resolves.toMatchObject({ ok: false, error: { code: 'busy' } });
        expect(child.receivedFrames.filter((item) => item.type === 'executeBatch')).toHaveLength(1);
        child.send({
            type: 'result',
            command: 'inspectVariables',
            requestId: frame.requestId,
            schemaVersion: 1,
            generation: 1,
            ok: true,
            variables: [],
            totalCount: 0,
            truncated: false,
            snapshotSequence: 1
        });
        expect(await first).toMatchObject({ ok: true, snapshotSequence: 1 });
    });

    it('fails closed on malformed helper summaries, timeouts and pending restart race', async () => {
        const harness = createHarness({ variableInspectTimeoutMs: 25 });
        const events: NotebookServerEvent[] = [];
        const { result: started, request, child } = await startReady(harness, events);
        const session = started.session!;
        const base = { schemaVersion: 1, session, document: request.document };

        const malformed = harness.supervisor.inspectVariables('owner-1', base);
        await waitFor(() => child.receivedFrames.filter((frame) => frame.type === 'inspectVariables').length === 1);
        let frame = child.receivedFrames.filter((item) => item.type === 'inspectVariables')[0];
        child.send({
            type: 'result',
            command: 'inspectVariables',
            requestId: frame.requestId,
            schemaVersion: 1,
            generation: 1,
            ok: true,
            variables: [{ name: 'x', type: 'not-a-type' }],
            totalCount: 1,
            truncated: false,
            snapshotSequence: 1
        });
        await expect(malformed).resolves.toMatchObject({ ok: false, error: { code: 'unsupported' } });

        const timedOut = harness.supervisor.inspectVariables('owner-1', base);
        await waitFor(() => child.receivedFrames.filter((frame) => frame.type === 'inspectVariables').length === 2);
        frame = child.receivedFrames.filter((item) => item.type === 'inspectVariables')[1];
        await expect(timedOut).resolves.toMatchObject({ ok: false, error: { code: 'timeout' } });
        child.send({
            type: 'result',
            command: 'inspectVariables',
            requestId: frame.requestId,
            schemaVersion: 1,
            generation: 1,
            ok: true,
            variables: [],
            totalCount: 0,
            truncated: false,
            snapshotSequence: 99
        });

        const pending = harness.supervisor.inspectVariables('owner-1', base);
        await waitFor(() => child.receivedFrames.filter((frame) => frame.type === 'inspectVariables').length === 3);
        const restart = harness.supervisor.restart('owner-1', { session, document: request.document });
        await expect(pending).resolves.toMatchObject({ ok: false, error: { code: 'interrupted' } });
        await waitFor(() => child.receivedFrames.some((frame) => frame.type === 'restart'));
        const restartFrame = child.receivedFrames.find((item) => item.type === 'restart')!;
        child.send({ type: 'ready', protocol: 1, pythonVersion: '3.13.0', generation: 2 });
        child.send({ type: 'result', command: 'restart', requestId: restartFrame.requestId, ok: true, generation: 2 });
        await expect(restart).resolves.toEqual({ ok: true, generation: 2 });
    });
});

describe('NotebookSessionSupervisor actions and failure cleanup', () => {
    it('interrupts with an acknowledgement and stops the batch as interrupted', async () => {
        const harness = createHarness();
        const events: NotebookServerEvent[] = [];
        const { result: started, request, child } = await startReady(harness, events);
        const batchPromise = harness.supervisor.executeBatch('owner-1', batchRequest(started.session!, request.document));
        await waitFor(() => child.receivedFrames.some((frame) => frame.type === 'executeBatch'));
        const interruptPromise = harness.supervisor.interrupt('owner-1', {
            session: started.session!,
            document: request.document
        });
        await waitFor(() => child.receivedFrames.some((frame) => frame.type === 'interrupt'));
        const frame = child.receivedFrames.find((item) => item.type === 'interrupt')!;
        expect(typeof frame.requestId).toBe('string');
        expect(frame.generation).toBe(1);
        expect(events.some((event) => event.kind === 'sessionStatus' && event.status === 'interrupting')).toBe(true);
        child.send({ type: 'result', command: 'interrupt', requestId: frame.requestId, ok: true, generation: 1 });
        expect(await interruptPromise).toEqual({ ok: true });
        child.send({ type: 'cellFinished', generation: 1, runId: 'run-1', cellHandle: 1, status: 'interrupted', executionCount: 1 });
        child.send({ type: 'batchFinished', generation: 1, runId: 'run-1', status: 'interrupted' });
        const result = await batchPromise;
        expect(result.ok).toBe(false);
        expect(result.error?.code).toBe('interrupted');
        const statusEvents = events.filter((event) => event.kind === 'sessionStatus') as Extract<
            NotebookServerEvent,
            { kind: 'sessionStatus' }
        >[];
        expect(statusEvents.map((event) => event.status)).toEqual(['starting', 'ready', 'busy', 'interrupting', 'ready']);
    });

    it('returns timeout when interrupt is not acknowledged and ignores the late result', async () => {
        const harness = createHarness({ interruptAckMs: 20 });
        const events: NotebookServerEvent[] = [];
        const { result: started, request, child } = await startReady(harness, events);
        const batchPromise = harness.supervisor.executeBatch('owner-1', batchRequest(started.session!, request.document));
        await waitFor(() => child.receivedFrames.some((frame) => frame.type === 'executeBatch'));
        const interruptPromise = harness.supervisor.interrupt('owner-1', {
            session: started.session!,
            document: request.document
        });
        await waitFor(() => child.receivedFrames.some((frame) => frame.type === 'interrupt'));
        const frame = child.receivedFrames.find((item) => item.type === 'interrupt')!;
        const result = await interruptPromise;
        expect(result.ok).toBe(false);
        expect(result.error?.code).toBe('timeout');
        child.send({ type: 'result', command: 'interrupt', requestId: frame.requestId, ok: true, generation: 1 });
        child.send({ type: 'batchFinished', generation: 1, runId: 'run-1', status: 'interrupted' });
        expect((await batchPromise).ok).toBe(false);
    });

    it('restarts into a new generation, cancels the active batch, and rejects old-generation frames', async () => {
        const harness = createHarness();
        const events: NotebookServerEvent[] = [];
        const { result: started, request, child } = await startReady(harness, events);
        const oldSession = started.session!;
        const batchPromise = harness.supervisor.executeBatch('owner-1', batchRequest(oldSession, request.document));
        await waitFor(() => child.receivedFrames.some((frame) => frame.type === 'executeBatch'));
        child.send({ type: 'executionInput', generation: 1, runId: 'run-1', cellHandle: 1, executionCount: 1 });
        await waitFor(() => events.some((event) => event.kind === 'executionInput'));
        const restartPromise = harness.supervisor.restart('owner-1', { session: oldSession, document: request.document });
        const batchResult = await batchPromise;
        expect(batchResult.ok).toBe(false);
        expect(batchResult.error?.code).toBe('interrupted');
        await waitFor(() => child.receivedFrames.some((frame) => frame.type === 'restart'));
        const restartFrame = child.receivedFrames.find((item) => item.type === 'restart')!;
        expect(restartFrame.generation).toBe(2);
        expect(eventKinds(events)).toEqual([
            'sessionStatus',
            'sessionStatus',
            'sessionStatus',
            'executionInput',
            'cellFinished',
            'batchFinished',
            'sessionStatus'
        ]);
        const restarting = events[events.length - 1] as Extract<NotebookServerEvent, { kind: 'sessionStatus' }>;
        expect(restarting).toMatchObject({ kind: 'sessionStatus', status: 'restarting', generation: 2 });
        expect(events[4] as Extract<NotebookServerEvent, { kind: 'cellFinished' }>).toMatchObject({ status: 'interrupted', generation: 1 });
        expect(events[5] as Extract<NotebookServerEvent, { kind: 'batchFinished' }>).toMatchObject({ status: 'cancelled', generation: 1 });

        child.send({
            type: 'output',
            generation: 1,
            runId: 'run-1',
            cellHandle: 1,
            output: { outputId: 'late', items: [{ mime: 'text/plain', data: 'late', encoding: 'utf8' }] },
            append: false
        });
        child.send({ type: 'executionInput', generation: 1, runId: 'run-1', cellHandle: 1, executionCount: 1 });
        child.send({ type: 'ready', protocol: 1, pythonVersion: '3.13.0', generation: 2 });
        child.send({ type: 'result', command: 'restart', requestId: restartFrame.requestId, ok: true, generation: 2 });
        expect(await restartPromise).toEqual({ ok: true, generation: 2 });
        expect(events.filter((event) => event.kind === 'output')).toHaveLength(0);
        expect(events.filter((event) => event.kind === 'executionInput')).toHaveLength(1);
        const readyEvent = events[events.length - 1] as Extract<NotebookServerEvent, { kind: 'sessionStatus' }>;
        expect(readyEvent).toMatchObject({ kind: 'sessionStatus', status: 'ready', generation: 2 });

        const newSession: SessionRef = { sessionId: oldSession.sessionId, generation: 2 };
        const nextBatch = harness.supervisor.executeBatch('owner-1', batchRequest(newSession, request.document, { runId: 'run-2' }));
        await waitFor(() => child.receivedFrames.filter((frame) => frame.type === 'executeBatch').length === 2);
        const nextFrame = child.receivedFrames.filter((frame) => frame.type === 'executeBatch')[1];
        expect(nextFrame.generation).toBe(2);
        child.send({ type: 'batchFinished', generation: 2, runId: 'run-2', status: 'ok' });
        expect(await nextBatch).toEqual({ ok: true, runId: 'run-2' });

        const stale = await harness.supervisor.executeBatch('owner-1', batchRequest(oldSession, request.document, { runId: 'run-3' }));
        expect(stale.error?.code).toBe('staleDocument');
        expect(events.map((event) => event.sequence)).toEqual(events.map((_, index) => index + 1));
    });

    it('fails the session when restart times out', async () => {
        const harness = createHarness({ startupTimeoutMs: 25, shutdownGraceMs: 20 });
        const events: NotebookServerEvent[] = [];
        const { result: started, request, child } = await startReady(harness, events);
        const restartPromise = harness.supervisor.restart('owner-1', {
            session: started.session!,
            document: request.document
        });
        await waitFor(() => child.receivedFrames.some((frame) => frame.type === 'restart'));
        const result = await restartPromise;
        expect(result.ok).toBe(false);
        expect(result.error?.code).toBe('timeout');
        expect(events[events.length - 1]).toMatchObject({ kind: 'sessionStatus', status: 'failed', error: { code: 'timeout' } });
        expect(harness.privateDirCount()).toBe(0);
    });

    it('shuts down gracefully, cancels active batches, and removes runtime residue', async () => {
        const harness = createHarness();
        const events: NotebookServerEvent[] = [];
        const { result: started, request, child } = await startReady(harness, events, { autoExitOnShutdown: true });
        const batchPromise = harness.supervisor.executeBatch('owner-1', batchRequest(started.session!, request.document));
        await waitFor(() => child.receivedFrames.some((frame) => frame.type === 'executeBatch'));
        const shutdownPromise = harness.supervisor.shutdown('owner-1', {
            session: started.session!,
            document: request.document
        });
        await waitFor(() => child.receivedFrames.some((frame) => frame.type === 'shutdown'));
        const shutdownResult = await shutdownPromise;
        expect(shutdownResult).toEqual({ ok: true });
        const batchResult = await batchPromise;
        expect(batchResult.ok).toBe(false);
        expect(batchResult.error?.code).toBe('interrupted');
        expect(harness.privateDirCount()).toBe(0);
        const statuses = (
            events.filter((event) => event.kind === 'sessionStatus') as Extract<NotebookServerEvent, { kind: 'sessionStatus' }>[]
        ).map((event) => event.status);
        expect(statuses).toEqual(['starting', 'ready', 'busy', 'shuttingDown', 'stopped']);
        const after = await harness.supervisor.executeBatch('owner-1', batchRequest(started.session!, request.document));
        expect(after.error?.code).toBe('staleDocument');
    });

    it('escalates shutdown from SIGTERM to SIGKILL for an unresponsive helper', async () => {
        const harness = createHarness({ shutdownGraceMs: 30 });
        const events: NotebookServerEvent[] = [];
        const { result: started, request, child } = await startReady(harness, events);
        const result = await harness.supervisor.shutdown('owner-1', { session: started.session!, document: request.document });
        expect(result).toEqual({ ok: true });
        expect(harness.privateDirCount()).toBe(0);
        if (process.platform !== 'win32') {
            expect(killCalls.some((call) => call.pid === -child.pid && call.signal === 'SIGTERM')).toBe(true);
            expect(killCalls.some((call) => call.pid === -child.pid && call.signal === 'SIGKILL')).toBe(true);
        }
        expect(events[events.length - 1]).toMatchObject({ kind: 'sessionStatus', status: 'stopped' });
    });

    it('reports kernel exit on an active batch and cleans up without replaying work', async () => {
        const harness = createHarness();
        const events: NotebookServerEvent[] = [];
        const { result: started, request, child } = await startReady(harness, events);
        const batchPromise = harness.supervisor.executeBatch('owner-1', batchRequest(started.session!, request.document));
        await waitFor(() => child.receivedFrames.some((frame) => frame.type === 'executeBatch'));
        child.send({ type: 'executionInput', generation: 1, runId: 'run-1', cellHandle: 1, executionCount: 1 });
        await waitFor(() => events.some((event) => event.kind === 'executionInput'));
        child.exit(1, null);
        const result = await batchPromise;
        expect(result.ok).toBe(false);
        expect(result.error?.code).toBe('kernelExited');
        await waitFor(() => events.some((event) => event.kind === 'sessionStatus' && event.status === 'failed'));
        const cellFinished = events.find((event) => event.kind === 'cellFinished') as Extract<
            NotebookServerEvent,
            { kind: 'cellFinished' }
        >;
        expect(cellFinished).toMatchObject({ status: 'failed', error: { code: 'kernelExited' } });
        const batchFinished = events.find((event) => event.kind === 'batchFinished') as Extract<
            NotebookServerEvent,
            { kind: 'batchFinished' }
        >;
        expect(batchFinished).toMatchObject({ status: 'error', error: { code: 'kernelExited' } });
        const failed = events.find((event) => event.kind === 'sessionStatus' && event.status === 'failed') as Extract<
            NotebookServerEvent,
            { kind: 'sessionStatus' }
        >;
        expect(failed.error?.code).toBe('kernelExited');
        expect(harness.privateDirCount()).toBe(0);
        expect(events.filter((event) => event.kind === 'executionInput')).toHaveLength(1);
        const stale = await harness.supervisor.executeBatch('owner-1', batchRequest(started.session!, request.document));
        expect(stale.error?.code).toBe('staleDocument');
        expect(child.receivedFrames.filter((frame) => frame.type === 'executeBatch')).toHaveLength(1);
    });

    it('reports transportLost on malformed helper frames, kills the helper, and rejects late messages', async () => {
        const harness = createHarness({ shutdownGraceMs: 25 });
        const events: NotebookServerEvent[] = [];
        const { result: started, request, child } = await startReady(harness, events);
        const batchPromise = harness.supervisor.executeBatch('owner-1', batchRequest(started.session!, request.document));
        await waitFor(() => child.receivedFrames.some((frame) => frame.type === 'executeBatch'));
        child.send({ type: 'executionInput', generation: 1, runId: 'run-1', cellHandle: 1, executionCount: 1 });
        await waitFor(() => events.some((event) => event.kind === 'executionInput'));
        child.sendRaw(Buffer.from('garbage-bytes'));
        const result = await batchPromise;
        expect(result.ok).toBe(false);
        expect(result.error?.code).toBe('transportLost');
        await waitFor(() => events.some((event) => event.kind === 'sessionStatus' && event.status === 'failed'));
        const failed = events.find((event) => event.kind === 'sessionStatus' && event.status === 'failed') as Extract<
            NotebookServerEvent,
            { kind: 'sessionStatus' }
        >;
        expect(failed.error?.code).toBe('transportLost');
        expect(harness.privateDirCount()).toBe(0);
        expect(killCalls.some((call) => call.signal === 'SIGKILL')).toBe(true);
        const countBefore = events.length;
        child.send({
            type: 'output',
            generation: 1,
            runId: 'run-1',
            cellHandle: 1,
            output: { outputId: 'late', items: [] },
            append: false
        });
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(events.length).toBe(countBefore);
    });

    it('treats a helper fatal frame as kernelExited and cleans up', async () => {
        const harness = createHarness({ shutdownGraceMs: 25 });
        const events: NotebookServerEvent[] = [];
        const { child } = await startReady(harness, events);
        child.send({ type: 'fatal', generation: 1, error: createNotebookError('kernelExited') });
        await waitFor(() => events.some((event) => event.kind === 'sessionStatus' && event.status === 'failed'));
        const failed = events.find((event) => event.kind === 'sessionStatus' && event.status === 'failed') as Extract<
            NotebookServerEvent,
            { kind: 'sessionStatus' }
        >;
        expect(failed.error?.code).toBe('kernelExited');
        expect(harness.privateDirCount()).toBe(0);
    });

    it('disposeOwner stops only that owner and shutdownAll stops the rest', async () => {
        const harness = createHarness();
        const events: NotebookServerEvent[] = [];
        const first = await startReady(harness, events, {
            ownerId: 'owner-1',
            autoExitOnShutdown: true,
            overrides: { document: documentWith('file:///workspace/a.ipynb', 'model-a') }
        });
        const second = await startReady(harness, events, {
            ownerId: 'owner-1',
            autoExitOnShutdown: true,
            overrides: { document: documentWith('file:///workspace/b.ipynb', 'model-b') }
        });
        const third = await startReady(harness, events, {
            ownerId: 'owner-2',
            autoExitOnShutdown: true,
            overrides: { document: documentWith('file:///workspace/c.ipynb', 'model-c') }
        });
        expect(first.result.ok && second.result.ok && third.result.ok).toBe(true);
        await harness.supervisor.disposeOwner('owner-1');
        expect(first.child.exited).toBe(true);
        expect(second.child.exited).toBe(true);
        const thirdBatch = harness.supervisor.executeBatch(
            'owner-2',
            batchRequest(third.result.session!, third.request.document, { runId: 'still-alive' })
        );
        await waitFor(() => third.child.receivedFrames.some((frame) => frame.type === 'executeBatch'));
        third.child.send({ type: 'batchFinished', generation: 1, runId: 'still-alive', status: 'ok' });
        expect(await thirdBatch).toEqual({ ok: true, runId: 'still-alive' });
        await harness.supervisor.shutdownAll();
        expect(third.child.exited).toBe(true);
        expect(harness.privateDirCount()).toBe(0);
        const stoppedCount = events.filter((event) => event.kind === 'sessionStatus' && event.status === 'stopped').length;
        expect(stoppedCount).toBe(3);
    });

    it('kills the helper process group and its children with no runtime residue', async () => {
        const base = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-notebook-real-'));
        tempDirs.push(base);
        const runtimeRoot = path.join(base, 'runtime');
        const helperPath = path.join(base, 'fake-helper.js');
        const pidFile = path.join(base, 'orphan.pid');
        const helperPids: number[] = [];
        fs.writeFileSync(
            helperPath,
            `
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
process.on('SIGTERM', () => {});
const child = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"], { stdio: 'ignore' });
fs.writeFileSync(process.env.ORPHAN_PID_FILE, String(child.pid));
let buffer = Buffer.alloc(0);
process.stdin.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
        const length = buffer.readUInt32BE(0);
        if (buffer.length < 4 + length) break;
        const msg = JSON.parse(buffer.subarray(4, 4 + length).toString('utf8'));
        buffer = buffer.subarray(4 + length);
        if (msg.type === 'start') {
            const payload = Buffer.from(JSON.stringify({ type: 'ready', protocol: 1, pythonVersion: '3.13.0', generation: 1 }));
            const header = Buffer.alloc(4);
            header.writeUInt32BE(payload.length, 0);
            process.stdout.write(Buffer.concat([header, payload]));
        }
    }
});
setInterval(() => {}, 1000);
`
        );
        const supervisor = new NotebookSessionSupervisor();
        supervisor.configure({
            helperPath,
            runtimeRoot,
            startupTimeoutMs: 5000,
            shutdownGraceMs: 60,
            env: { ORPHAN_PID_FILE: pidFile },
            spawn: ((_executable: string, args: string[], options: SpawnOptions) => {
                const child = realSpawn(process.execPath, [args[1], ...args.slice(2)], options);
                if (typeof child.pid === 'number') {
                    helperPids.push(child.pid);
                }
                return child;
            }) as unknown as typeof realSpawn
        });
        let orphanPid: number | undefined;
        try {
            const events: NotebookServerEvent[] = [];
            const request: NotebookSessionStartRequest = {
                document: { workspaceId: 'ws', uri: 'file:///workspace/real.ipynb', modelId: 'model-real', revision: 1 },
                targetId: 'py-real',
                targetRevision: 'rev-real',
                cwd: base,
                workspaceTrusted: true,
                workspaceRoot: base,
                target: { id: 'py-real', kind: 'system', displayName: 'Real', revision: 'rev-real' },
                executable: 'fake-python',
                environment: {}
            };
            const started = await supervisor.startSession('owner-real', request, (event) => events.push(event));
            expect(started.ok).toBe(true);
            await waitFor(() => fs.existsSync(pidFile), 2000, 'orphan pid file');
            orphanPid = Number(fs.readFileSync(pidFile, 'utf8'));
            expect(Number.isInteger(orphanPid) && orphanPid > 0).toBe(true);
            expect(harnessDirCount(runtimeRoot)).toBe(1);
            if (process.platform !== 'win32') {
                const privateDir = path.join(runtimeRoot, fs.readdirSync(runtimeRoot)[0]);
                expect(fs.statSync(privateDir).mode & 0o777).toBe(0o700);
            }
            const shutdown = await supervisor.shutdown('owner-real', { session: started.session!, document: request.document });
            expect(shutdown).toEqual({ ok: true });
            expect(harnessDirCount(runtimeRoot)).toBe(0);
            const helperPid = helperPids[0];
            await waitFor(() => !isPidAlive(helperPid) && orphanPid !== undefined && !isPidAlive(orphanPid), 2000, 'process group exit');
        } finally {
            for (const pid of [...helperPids, ...(orphanPid ? [orphanPid] : [])]) {
                try {
                    process.kill(pid, 'SIGKILL');
                } catch {
                    // Already gone.
                }
                try {
                    process.kill(-pid, 'SIGKILL');
                } catch {
                    // Not a group leader.
                }
            }
        }
    });
});

function harnessDirCount(dir: string): number {
    try {
        return fs.readdirSync(dir).length;
    } catch {
        return 0;
    }
}

function isPidAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}
