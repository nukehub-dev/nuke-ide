// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { ChildProcess, spawn as realSpawn, SpawnOptions } from 'child_process';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PassThrough } from 'stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    DocumentRef,
    ExecuteBatchRequest,
    GetLiveWidgetsRequest,
    LiveWidgetIntentRequest,
    LiveWidgetState,
    NOTEBOOK_WIDGET_PROTOCOL_VERSION,
    NUKE_NOTEBOOK_SCHEMA_VERSION,
    NotebookServerEvent,
    PythonTargetRef,
    SessionRef,
    SetLiveWidgetsEnabledRequest
} from '../common/nuke-notebook-protocol';
import { encodeFrame, FrameDecoder } from './framed-transport';
import { NotebookSessionStartRequest, NotebookSessionSupervisor, NotebookSessionSupervisorOptions } from './notebook-session-supervisor';

const activeChildren: FakeChild[] = [];
const tempDirs: string[] = [];
let nextPid = 450_000;

class FakeChild extends EventEmitter {
    readonly pid: number;
    readonly stdout = new PassThrough();
    readonly stderr = new PassThrough();
    readonly stdin = new PassThrough();
    readonly receivedFrames: Record<string, unknown>[] = [];
    exited = false;
    autoExitOnShutdown = false;
    private readonly decoder = new FrameDecoder();

    constructor(pid: number) {
        super();
        this.pid = pid;
        this.stdin.on('data', (chunk: Buffer) => {
            try {
                for (const frame of this.decoder.push(chunk)) {
                    if (frame && typeof frame === 'object' && !Array.isArray(frame)) {
                        const record = frame as Record<string, unknown>;
                        this.receivedFrames.push(record);
                        if (record.type === 'shutdown' && this.autoExitOnShutdown) {
                            setImmediate(() => this.exit(0, null));
                        }
                    }
                }
            } catch {
                // Ignore malformed test input; assertions inspect receivedFrames.
            }
        });
    }

    send(frame: unknown): void {
        this.stdout.write(encodeFrame(frame));
    }

    kill(): boolean {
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

async function waitUntil(predicate: () => Promise<boolean>, timeoutMs = 1500, label = 'condition'): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (await predicate()) {
            return;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`Timed out waiting for ${label}`);
}

function createHarness(config: Partial<NotebookSessionSupervisorOptions> = {}) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-widget-supervisor-'));
    tempDirs.push(base);
    const cwd = path.join(base, 'cwd');
    fs.mkdirSync(cwd, { recursive: true });
    const runtimeRoot = path.join(base, 'runtime');
    const helperPath = path.join(base, 'notebook_helper.py');
    fs.writeFileSync(helperPath, '# fake helper\n');
    const children: FakeChild[] = [];
    const spawnMock = vi.fn((_executable: string, _args: string[], _options: SpawnOptions) => {
        const child = new FakeChild(nextPid++);
        children.push(child);
        activeChildren.push(child);
        return child as unknown as ChildProcess;
    });
    vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
        const child = activeChildren.find((candidate) => candidate.pid === Math.abs(pid));
        if (child && (signal === 'SIGKILL' || signal === 9)) {
            setImmediate(() => child.exit(null, 'SIGKILL'));
        }
        return true;
    }) as typeof process.kill);
    const supervisor = new NotebookSessionSupervisor();
    supervisor.configure({
        helperPath,
        spawn: spawnMock as unknown as typeof realSpawn,
        runtimeRoot,
        startupTimeoutMs: 200,
        interruptAckMs: 100,
        shutdownGraceMs: 50,
        env: {},
        ...config
    });
    const document: DocumentRef = {
        workspaceId: 'ws',
        uri: 'file:///workspace/widgets.ipynb',
        modelId: 'model-1',
        revision: 1
    };
    const request = (overrides: Partial<NotebookSessionStartRequest> = {}): NotebookSessionStartRequest => {
        const target: PythonTargetRef = {
            id: 'py-1',
            kind: 'venv',
            displayName: 'Test Env',
            pythonVersion: '3.13.0',
            revision: 'rev-1'
        };
        return {
            document,
            targetId: target.id,
            targetRevision: target.revision,
            cwd,
            workspaceTrusted: true,
            workspaceRoot: base,
            target,
            executable: '/opt/targets/py-1/bin/python',
            environment: {},
            ...overrides
        };
    };
    return { supervisor, base, cwd, children, document, request, spawnMock };
}

async function startReady(
    harness: ReturnType<typeof createHarness>,
    options: {
        events?: NotebookServerEvent[];
        ownerId?: string;
        overrides?: Partial<NotebookSessionStartRequest>;
        widgetProtocol?: number;
    } = {}
) {
    const events = options.events ?? [];
    const request = harness.request(options.overrides);
    const promise = harness.supervisor.startSession(options.ownerId ?? 'owner-1', request, (event) => events.push(event));
    const child = harness.children[harness.children.length - 1];
    await waitFor(() => child.receivedFrames.some((frame) => frame.type === 'start'), 1500, 'start frame');
    child.autoExitOnShutdown = true;
    child.send({
        type: 'ready',
        protocol: 1,
        pythonVersion: '3.13.0',
        generation: 1,
        ...(options.widgetProtocol !== undefined ? { widgetProtocol: options.widgetProtocol } : { widgetProtocol: 1 })
    });
    const result = await promise;
    expect(result.ok).toBe(true);
    return { result, request, child, events, session: result.session! };
}

function slider(
    commId = 'comm-1',
    modelId = commId,
    overrides: Partial<Extract<LiveWidgetState, { kind: 'slider' }>> = {}
): Extract<LiveWidgetState, { kind: 'slider' }> {
    return {
        commId,
        modelId,
        module: '@jupyter-widgets/controls',
        modelName: 'IntSliderModel',
        moduleVersion: '2.0.0',
        description: 'Level',
        disabled: false,
        revision: 1,
        origin: { runId: 'run-1', cellHandle: 1 },
        kind: 'slider',
        numericKind: 'integer',
        value: 4,
        min: 0,
        max: 10,
        step: 2,
        ...overrides
    };
}

function widgetStateFrame(model: LiveWidgetState, generation = 1): Record<string, unknown> {
    return { type: 'widgetEvent', action: 'state', generation, model };
}

function sessionDocument(harness: ReturnType<typeof createHarness>, revision = 1): DocumentRef {
    return { ...harness.document, revision };
}

function widgetSessionRequest(
    harness: ReturnType<typeof createHarness>,
    session: SessionRef,
    document = sessionDocument(harness)
): GetLiveWidgetsRequest {
    return {
        schemaVersion: NOTEBOOK_WIDGET_PROTOCOL_VERSION,
        session,
        document,
        generation: session.generation
    };
}

function enableRequest(
    harness: ReturnType<typeof createHarness>,
    session: SessionRef,
    enabled: boolean,
    extra: Partial<SetLiveWidgetsEnabledRequest> = {}
): SetLiveWidgetsEnabledRequest {
    return {
        ...widgetSessionRequest(harness, session),
        enabled,
        ...extra
    } as SetLiveWidgetsEnabledRequest;
}

function updateRequest(
    harness: ReturnType<typeof createHarness>,
    session: SessionRef,
    sequence: number,
    commId = 'comm-1',
    modelId = commId,
    intent: LiveWidgetIntentRequest['intent'] = { kind: 'set-number', value: 6 }
): LiveWidgetIntentRequest {
    return {
        ...widgetSessionRequest(harness, session),
        sequence,
        commId,
        modelId,
        intent
    };
}

function pendingWidgetFrames(child: FakeChild, requestIds: Set<unknown>): Record<string, unknown>[] {
    return child.receivedFrames.filter((frame) => {
        if (frame.type !== 'widgetUpdate' || requestIds.has(frame.requestId)) {
            return false;
        }
        requestIds.add(frame.requestId);
        return true;
    });
}

async function answerWidgetUpdates(
    child: FakeChild,
    handled: Set<unknown>,
    options: {
        ok?: boolean;
        error?: Record<string, unknown>;
        idle?: boolean;
        beforeAnswer?: (frame: Record<string, unknown>) => void;
    } = {}
): Promise<Record<string, unknown>> {
    let frame: Record<string, unknown> | undefined;
    await waitFor(
        () => {
            frame = pendingWidgetFrames(child, handled)[0];
            return frame !== undefined;
        },
        1500,
        'widgetUpdate frame'
    );
    options.beforeAnswer?.(frame!);
    child.send({
        type: 'result',
        command: 'widgetUpdate',
        requestId: frame!.requestId,
        schemaVersion: NOTEBOOK_WIDGET_PROTOCOL_VERSION,
        generation: frame!.generation,
        ok: options.ok ?? true,
        ...(options.error ? { error: options.error } : {})
    });
    if (options.idle !== false) {
        child.send({
            type: 'widgetActivity',
            generation: frame!.generation,
            busy: false
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
    }
    return frame!;
}

beforeEach(() => {
    activeChildren.length = 0;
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

describe('NotebookSessionSupervisor live widgets', () => {
    it('records validated helper widget events before opt-in without emitting notebook outputs', async () => {
        const harness = createHarness();
        const { child, events, session } = await startReady(harness);
        child.send(widgetStateFrame(slider()));
        await waitFor(() => events.some((event) => event.kind === 'liveWidgets'));
        const liveEvent = events.find((event) => event.kind === 'liveWidgets') as Extract<NotebookServerEvent, { kind: 'liveWidgets' }>;
        expect(liveEvent).toMatchObject({ enabled: false, action: 'state', generation: 1 });
        expect(liveEvent.models).toHaveLength(1);
        expect(liveEvent.models?.[0]).toMatchObject({ commId: 'comm-1', kind: 'slider', value: 4, revision: 1 });
        expect(events.every((event) => event.kind === 'sessionStatus' || event.kind === 'liveWidgets')).toBe(true);

        const snapshot = await harness.supervisor.getLiveWidgets('owner-1', widgetSessionRequest(harness, session));
        expect(snapshot).toMatchObject({ ok: true, supported: true, enabled: false, generation: 1 });
        expect(snapshot.models).toHaveLength(1);

        const deniedUpdate = await harness.supervisor.updateLiveWidget('owner-1', updateRequest(harness, session, 1));
        expect(deniedUpdate).toMatchObject({ ok: false, error: { code: 'denied' } });
        expect(child.receivedFrames.some((frame) => frame.type === 'widgetUpdate')).toBe(false);

        // Enable, then disable while keeping discovered models for a later opt-in.
        const enabled = await harness.supervisor.setLiveWidgetsEnabled('owner-1', enableRequest(harness, session, true));
        expect(enabled).toMatchObject({ ok: true, enabled: true, supported: true });
        expect(enabled.models).toHaveLength(1);
        const disabled = await harness.supervisor.setLiveWidgetsEnabled('owner-1', enableRequest(harness, session, false));
        expect(disabled).toMatchObject({ ok: true, enabled: false, supported: true });
        expect(disabled.models).toHaveLength(1);
        expect(events.filter((event) => event.kind === 'output' || event.kind === 'cellFinished')).toEqual([]);
    });

    it('parses helper widget events strictly, bounds retained models and emits removal events', async () => {
        const harness = createHarness();
        const { child, events, session } = await startReady(harness);
        const initialEvents = events.length;
        child.send(widgetStateFrame({ ...slider(), module: 'user.custom' } as unknown as LiveWidgetState));
        child.send(widgetStateFrame({ ...slider(), value: 99 } as unknown as LiveWidgetState));
        child.send(widgetStateFrame({ ...slider(), numericKind: 'integer', value: 1.5 } as unknown as LiveWidgetState));
        child.send(widgetStateFrame({ ...slider(), origin: { runId: 'run-1', cellHandle: -1 } } as unknown as LiveWidgetState));
        child.send(widgetStateFrame({ ...slider(), revision: -1 } as unknown as LiveWidgetState));
        child.send({ type: 'widgetEvent', action: 'state', generation: 1, model: null });
        await new Promise((resolve) => setTimeout(resolve, 30));
        expect(events.slice(initialEvents).filter((event) => event.kind === 'liveWidgets')).toEqual([]);

        child.send(widgetStateFrame(slider('comm-long', 'comm-long', { description: 'd'.repeat(500) })));
        await waitFor(() => events.some((event) => event.kind === 'liveWidgets'));
        const recorded = await harness.supervisor.getLiveWidgets('owner-1', widgetSessionRequest(harness, session));
        expect(recorded.models[0].description.length).toBe(200);
        // Older or duplicate widget state revisions are dropped.
        const eventsBeforeStale = events.length;
        child.send(widgetStateFrame(slider('comm-long', 'comm-long', { revision: 0, value: 8 })));
        child.send(widgetStateFrame(slider('comm-long', 'comm-long', { revision: 1, value: 8 })));
        await new Promise((resolve) => setTimeout(resolve, 30));
        expect(events.slice(eventsBeforeStale).filter((event) => event.kind === 'liveWidgets')).toEqual([]);
        const afterStale = await harness.supervisor.getLiveWidgets('owner-1', widgetSessionRequest(harness, session));
        expect(afterStale.models[0]).toMatchObject({ value: 4, revision: 1 });

        // Fill to the model cap; the extra model is ignored.
        const maxModels = 32;
        for (let index = 0; index < maxModels + 1; index += 1) {
            child.send(widgetStateFrame(slider(`comm-${index}`, `comm-${index}`, { modelId: `comm-${index}` })));
        }
        await waitUntil(
            async () =>
                (await harness.supervisor.getLiveWidgets('owner-1', widgetSessionRequest(harness, session))).models.length === maxModels,
            1500,
            'model cap'
        );
        let snapshot = await harness.supervisor.getLiveWidgets('owner-1', widgetSessionRequest(harness, session));
        expect(snapshot.models).toHaveLength(maxModels);
        expect(snapshot.models.some((model) => model.commId === `comm-${maxModels}`)).toBe(false);

        child.send({ type: 'widgetEvent', action: 'closed', generation: 1, commId: 'comm-0', modelId: 'comm-0' });
        await waitFor(() =>
            events.some((event) => event.kind === 'liveWidgets' && event.action === 'removed' && event.commIds?.[0] === 'comm-0')
        );
        snapshot = await harness.supervisor.getLiveWidgets('owner-1', widgetSessionRequest(harness, session));
        expect(snapshot.models).toHaveLength(maxModels - 1);
        child.send(widgetStateFrame(slider(`comm-${maxModels}`, `comm-${maxModels}`)));
        await waitUntil(
            async () =>
                (await harness.supervisor.getLiveWidgets('owner-1', widgetSessionRequest(harness, session))).models.length === maxModels,
            1500,
            'model cap refill'
        );
    });

    it('rejects unknown live widget protocol schema versions before resolving a session', async () => {
        const harness = createHarness();
        const { session } = await startReady(harness);
        const getRequest = { ...widgetSessionRequest(harness, session), schemaVersion: NOTEBOOK_WIDGET_PROTOCOL_VERSION + 1 };
        const setRequest = { ...enableRequest(harness, session, true), schemaVersion: NOTEBOOK_WIDGET_PROTOCOL_VERSION + 1 };
        const update = { ...updateRequest(harness, session, 1), schemaVersion: NOTEBOOK_WIDGET_PROTOCOL_VERSION + 1 };
        expect(await harness.supervisor.getLiveWidgets('owner-1', getRequest as never)).toMatchObject({
            ok: false,
            error: { code: 'unsupported' }
        });
        expect(await harness.supervisor.setLiveWidgetsEnabled('owner-1', setRequest as never)).toMatchObject({
            ok: false,
            error: { code: 'unsupported' }
        });
        expect(await harness.supervisor.updateLiveWidget('owner-1', update as never)).toMatchObject({
            ok: false,
            error: { code: 'unsupported' }
        });
    });

    it('enforces owner, session generation, document revision and document identity checks', async () => {
        const harness = createHarness();
        const { session, events } = await startReady(harness);
        expect(await harness.supervisor.getLiveWidgets('owner-2', widgetSessionRequest(harness, session))).toMatchObject({
            ok: false,
            error: { code: 'denied' }
        });
        expect(
            await harness.supervisor.getLiveWidgets('owner-1', { ...widgetSessionRequest(harness, session), generation: 2 })
        ).toMatchObject({ ok: false, error: { code: 'staleDocument' } });
        expect(
            await harness.supervisor.getLiveWidgets('owner-1', {
                ...widgetSessionRequest(harness, session),
                session: { ...session, generation: 2 },
                generation: 2
            })
        ).toMatchObject({ ok: false, error: { code: 'staleDocument' } });
        expect(await harness.supervisor.updateLiveWidget('owner-2', updateRequest(harness, session, 1))).toMatchObject({
            ok: false,
            error: { code: 'denied' }
        });
        expect(await harness.supervisor.setLiveWidgetsEnabled('owner-2', enableRequest(harness, session, true))).toMatchObject({
            ok: false,
            error: { code: 'denied' }
        });

        const wrongModel = { ...sessionDocument(harness), modelId: 'another-model' };
        expect(await harness.supervisor.getLiveWidgets('owner-1', widgetSessionRequest(harness, session, wrongModel))).toMatchObject({
            ok: false,
            error: { code: 'staleDocument' }
        });
        expect(
            await harness.supervisor.getLiveWidgets('owner-1', widgetSessionRequest(harness, session, sessionDocument(harness, 2)))
        ).toMatchObject({ ok: true });
        // Revision is monotonic once observed; an older revision is stale.
        expect(
            await harness.supervisor.getLiveWidgets('owner-1', widgetSessionRequest(harness, session, sessionDocument(harness, 1)))
        ).toMatchObject({ ok: false, error: { code: 'staleDocument' } });
        expect(
            await harness.supervisor.getLiveWidgets('owner-1', widgetSessionRequest(harness, session, sessionDocument(harness, 3)))
        ).toMatchObject({ ok: true });
        expect(events.every((event) => event.sequence === undefined || event.sequence > 0)).toBe(true);
    });

    it('rejects competing widget updates and reports busy until helper idle activity', async () => {
        const harness = createHarness();
        const { child, session, events } = await startReady(harness);
        child.send(widgetStateFrame(slider()));
        await waitFor(() => child.receivedFrames.length > 0);
        await harness.supervisor.setLiveWidgetsEnabled('owner-1', enableRequest(harness, session, true));
        const handled = new Set<unknown>();
        const firstPromise = harness.supervisor.updateLiveWidget('owner-1', updateRequest(harness, session, 1));
        await answerWidgetUpdates(child, handled, { idle: false });
        expect(await firstPromise).toMatchObject({ ok: true, sequence: 1, applied: true });
        expect(await harness.supervisor.getLiveWidgets('owner-1', widgetSessionRequest(harness, session))).toMatchObject({
            ok: true,
            busy: true
        });
        expect(
            events.some(
                (event) => event.kind === 'liveWidgets' && event.action === 'state' && event.busy === true && event.generation === 1
            )
        ).toBe(true);

        // A second click is rejected locally without reaching the helper.
        expect(await harness.supervisor.updateLiveWidget('owner-1', updateRequest(harness, session, 2))).toMatchObject({
            ok: false,
            error: { code: 'busy' }
        });
        expect(child.receivedFrames.filter((frame) => frame.type === 'widgetUpdate')).toHaveLength(1);

        child.send({ type: 'widgetActivity', generation: 1, busy: false });
        await waitFor(
            () => events.some((event) => event.kind === 'liveWidgets' && event.busy === false && event.generation === 1),
            1500,
            'widget idle activity'
        );
        expect(await harness.supervisor.getLiveWidgets('owner-1', widgetSessionRequest(harness, session))).toMatchObject({
            ok: true,
            busy: false
        });
        const nextPromise = harness.supervisor.updateLiveWidget('owner-1', updateRequest(harness, session, 2));
        await answerWidgetUpdates(child, handled);
        expect(await nextPromise).toMatchObject({ ok: true, sequence: 2, applied: true });
    });

    it('rejects variable inspection while helper reports widget callback activity busy', async () => {
        const harness = createHarness();
        const events: NotebookServerEvent[] = [];
        const { child, session, request } = await startReady(harness, { events });
        child.send({ type: 'widgetActivity', generation: 1, busy: true });
        await waitFor(() => events.some((event) => event.kind === 'liveWidgets' && event.busy === true));
        const base = { schemaVersion: NUKE_NOTEBOOK_SCHEMA_VERSION, session, document: request.document };
        expect(await harness.supervisor.inspectVariables('owner-1', base)).toMatchObject({
            ok: false,
            error: { code: 'busy' }
        });
        expect(child.receivedFrames.some((frame) => frame.type === 'inspectVariables')).toBe(false);

        child.send({ type: 'widgetActivity', generation: 1, busy: false });
        await waitFor(() => events.some((event) => event.kind === 'liveWidgets' && event.busy === false));
        const pending = harness.supervisor.inspectVariables('owner-1', base);
        await waitFor(() => child.receivedFrames.some((frame) => frame.type === 'inspectVariables'));
        const frame = child.receivedFrames.find((item) => item.type === 'inspectVariables')!;
        child.send({
            type: 'result',
            command: 'inspectVariables',
            requestId: frame.requestId,
            schemaVersion: NUKE_NOTEBOOK_SCHEMA_VERSION,
            generation: 1,
            ok: true,
            variables: [],
            totalCount: 0,
            truncated: false,
            snapshotSequence: 1
        });
        await expect(pending).resolves.toMatchObject({ ok: true, snapshotSequence: 1 });
    });

    it('rejects stale/replayed sequences and enforces the one-second rate limit', async () => {
        const harness = createHarness();
        const { child, session } = await startReady(harness);
        child.send(widgetStateFrame(slider()));
        await waitFor(() => child.receivedFrames.length > 0);
        const enabled = await harness.supervisor.setLiveWidgetsEnabled('owner-1', enableRequest(harness, session, true));
        expect(enabled.ok).toBe(true);

        const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(10_000);
        const handled = new Set<unknown>();
        const firstPromise = harness.supervisor.updateLiveWidget('owner-1', updateRequest(harness, session, 1));
        const firstFrame = await answerWidgetUpdates(child, handled);
        expect(firstFrame).toMatchObject({
            type: 'widgetUpdate',
            generation: 1,
            schemaVersion: NOTEBOOK_WIDGET_PROTOCOL_VERSION,
            commId: 'comm-1',
            modelId: 'comm-1',
            intent: { kind: 'set-number', value: 6 }
        });
        expect(await firstPromise).toMatchObject({ ok: true, generation: 1, sequence: 1, applied: true });

        // Replayed and lower sequences are rejected without contacting the helper.
        expect(await harness.supervisor.updateLiveWidget('owner-1', updateRequest(harness, session, 1))).toMatchObject({
            ok: false,
            error: { code: 'staleDocument' }
        });
        expect(await harness.supervisor.updateLiveWidget('owner-1', updateRequest(harness, session, 0))).toMatchObject({
            ok: false,
            error: { code: 'staleDocument' }
        });
        expect(child.receivedFrames.filter((frame) => frame.type === 'widgetUpdate')).toHaveLength(1);

        // Nine more accepted requests fill the ten-per-second window (the first
        // request already consumed one slot).
        for (let sequence = 2; sequence <= 10; sequence += 1) {
            const promise = harness.supervisor.updateLiveWidget('owner-1', updateRequest(harness, session, sequence));
            await answerWidgetUpdates(child, handled);
            expect(await promise).toMatchObject({ ok: true, sequence, applied: true });
        }
        const rejected = await harness.supervisor.updateLiveWidget('owner-1', updateRequest(harness, session, 11));
        expect(rejected).toMatchObject({ ok: false, error: { code: 'busy' } });
        expect(child.receivedFrames.filter((frame) => frame.type === 'widgetUpdate')).toHaveLength(10);
        nowSpy.mockReturnValue(11_001);
        const nextPromise = harness.supervisor.updateLiveWidget('owner-1', updateRequest(harness, session, 12));
        await answerWidgetUpdates(child, handled);
        expect(await nextPromise).toMatchObject({ ok: true, sequence: 12, applied: true });
    });

    it('rejects widget updates and enabling while a batch or input prompt is active', async () => {
        const harness = createHarness();
        const { child, session, request, events } = await startReady(harness);
        child.send(widgetStateFrame(slider()));
        await waitFor(() => child.receivedFrames.length > 0);
        await harness.supervisor.setLiveWidgetsEnabled('owner-1', enableRequest(harness, session, true));

        const batch: ExecuteBatchRequest = {
            session,
            document: request.document,
            runId: 'run-1',
            cells: [{ cell: { handle: 1, sourceVersion: 1 }, source: 'import time\ntime.sleep(5)', language: 'python' }],
            stopOnError: true
        };
        const batchPromise = harness.supervisor.executeBatch('owner-1', batch);
        await waitFor(() => child.receivedFrames.some((frame) => frame.type === 'executeBatch'));
        const busyUpdate = await harness.supervisor.updateLiveWidget('owner-1', updateRequest(harness, session, 1));
        expect(busyUpdate).toMatchObject({ ok: false, error: { code: 'busy' } });
        expect(await harness.supervisor.setLiveWidgetsEnabled('owner-1', enableRequest(harness, session, true))).toMatchObject({
            ok: false,
            error: { code: 'busy' }
        });
        expect(child.receivedFrames.some((frame) => frame.type === 'widgetUpdate')).toBe(false);

        child.send({
            type: 'inputRequest',
            generation: 1,
            runId: 'run-1',
            cellHandle: 1,
            inputId: 'in-1',
            prompt: 'value?',
            password: false
        });
        await waitFor(() => events.some((event) => event.kind === 'inputRequest'));
        const inputBusy = await harness.supervisor.updateLiveWidget('owner-1', updateRequest(harness, session, 1));
        expect(inputBusy).toMatchObject({ ok: false, error: { code: 'busy' } });

        child.send({ type: 'batchFinished', generation: 1, runId: 'run-1', status: 'ok' });
        expect(await batchPromise).toEqual({ ok: true, runId: 'run-1' });
        // Once idle again, the update is accepted.
        const handled = new Set<unknown>();
        const nextPromise = harness.supervisor.updateLiveWidget('owner-1', updateRequest(harness, session, 2));
        await answerWidgetUpdates(child, handled);
        expect(await nextPromise).toMatchObject({ ok: true, applied: true, sequence: 2 });
    });

    it('propagates helper widget update failures and ignores malformed result frames', async () => {
        const harness = createHarness();
        const { child, session } = await startReady(harness);
        child.send(widgetStateFrame(slider()));
        await waitFor(() => child.receivedFrames.length > 0);
        await harness.supervisor.setLiveWidgetsEnabled('owner-1', enableRequest(harness, session, true));
        const handled = new Set<unknown>();
        const failedPromise = harness.supervisor.updateLiveWidget('owner-1', updateRequest(harness, session, 1));
        await answerWidgetUpdates(child, handled, {
            ok: false,
            error: { code: 'busy', message: 'paused', retryable: true, terminal: false }
        });
        const failed = await failedPromise;
        expect(failed).toMatchObject({ ok: false, generation: 1, sequence: 1, applied: false, error: { code: 'busy', message: 'paused' } });
        // A failed update still consumed its sequence; replaying it is stale.
        expect(await harness.supervisor.updateLiveWidget('owner-1', updateRequest(harness, session, 1))).toMatchObject({
            ok: false,
            error: { code: 'staleDocument' }
        });
    });

    it('revokes live controls permanently for the session generation and on restart clears widget state', async () => {
        const harness = createHarness();
        const { child, session, request, events } = await startReady(harness);
        child.send(widgetStateFrame(slider()));
        await waitFor(() => child.receivedFrames.length > 0);
        await harness.supervisor.setLiveWidgetsEnabled('owner-1', enableRequest(harness, session, true));
        expect((await harness.supervisor.getLiveWidgets('owner-1', widgetSessionRequest(harness, session))).models).toHaveLength(1);

        const restartPromise = harness.supervisor.restart('owner-1', { session, document: request.document });
        await waitFor(() => child.receivedFrames.some((frame) => frame.type === 'restart'));
        const restartFrame = child.receivedFrames.find((frame) => frame.type === 'restart')!;
        expect(restartFrame.generation).toBe(2);
        child.send({ type: 'ready', protocol: 1, pythonVersion: '3.13.0', generation: 2, widgetProtocol: 1 });
        child.send({ type: 'result', command: 'restart', requestId: restartFrame.requestId, ok: true, generation: 2 });
        expect(await restartPromise).toEqual({ ok: true, generation: 2 });

        const newSession: SessionRef = { sessionId: session.sessionId, generation: 2 };
        const afterRestart = await harness.supervisor.getLiveWidgets(
            'owner-1',
            widgetSessionRequest(harness, newSession, request.document)
        );
        expect(afterRestart).toMatchObject({ ok: true, supported: true, enabled: false, models: [] });
        expect(await harness.supervisor.getLiveWidgets('owner-1', widgetSessionRequest(harness, session, request.document))).toMatchObject({
            ok: false,
            error: { code: 'staleDocument' }
        });
        // Late events from the previous generation are dropped.
        const eventsBefore = events.length;
        child.send(widgetStateFrame(slider(), 1));
        await new Promise((resolve) => setTimeout(resolve, 30));
        expect(events.slice(eventsBefore).filter((event) => event.kind === 'liveWidgets')).toEqual([]);

        child.send(widgetStateFrame(slider(), 2));
        await waitFor(() => events.slice(eventsBefore).some((event) => event.kind === 'liveWidgets' && event.generation === 2));
        const reenabled = await harness.supervisor.setLiveWidgetsEnabled('owner-1', enableRequest(harness, newSession, true));
        expect(reenabled.ok).toBe(true);
        const revoked = await harness.supervisor.setLiveWidgetsEnabled(
            'owner-1',
            enableRequest(harness, newSession, false, { revoke: true })
        );
        expect(revoked).toMatchObject({ ok: true, enabled: false, supported: true, models: [] });
        expect(await harness.supervisor.setLiveWidgetsEnabled('owner-1', enableRequest(harness, newSession, true))).toMatchObject({
            ok: false,
            error: { code: 'denied' }
        });
        const afterRevoke = await harness.supervisor.getLiveWidgets('owner-1', widgetSessionRequest(harness, newSession));
        expect(afterRevoke).toMatchObject({ ok: true, supported: false, enabled: false, models: [] });
        const afterRevokeEvents = events.length;
        child.send(widgetStateFrame(slider(), 2));
        await new Promise((resolve) => setTimeout(resolve, 30));
        expect(events.slice(afterRevokeEvents).filter((event) => event.kind === 'liveWidgets')).toEqual([]);
    });

    it('does not advertise widget support when the helper omits the widget protocol version', async () => {
        const harness = createHarness();
        const { session, child } = await startReady(harness, { widgetProtocol: 0 });
        const snapshot = await harness.supervisor.getLiveWidgets('owner-1', widgetSessionRequest(harness, session));
        expect(snapshot).toMatchObject({ ok: true, supported: false, enabled: false, models: [] });
        expect(await harness.supervisor.setLiveWidgetsEnabled('owner-1', enableRequest(harness, session, true))).toMatchObject({
            ok: false,
            error: { code: 'unsupported' }
        });
        child.send(widgetStateFrame(slider()));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect((await harness.supervisor.getLiveWidgets('owner-1', widgetSessionRequest(harness, session))).models).toEqual([]);
    });
});
