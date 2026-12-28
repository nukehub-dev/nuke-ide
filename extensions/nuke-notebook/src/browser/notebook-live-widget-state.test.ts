// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@theia/notebook/lib/browser/service/notebook-kernel-service', () => ({ NotebookKernelService: class NotebookKernelService {} }));
vi.mock('@theia/notebook/lib/browser/service/notebook-service', () => ({ NotebookService: class NotebookService {} }));
vi.mock('@theia/notebook/lib/browser/service/notebook-execution-state-service', () => ({
    NotebookExecutionStateService: class NotebookExecutionStateService {}
}));
vi.mock('@theia/workspace/lib/browser', () => ({ WorkspaceService: class WorkspaceService {} }));
vi.mock('@theia/workspace/lib/browser/workspace-trust-service', () => ({ WorkspaceTrustService: class WorkspaceTrustService {} }));
vi.mock('@theia/core/lib/common/message-service', () => ({ MessageService: class MessageService {} }));
vi.mock('@theia/core/lib/common/quick-pick-service', () => ({
    QuickPickService: Symbol('QuickPickService'),
    QuickInputService: Symbol('QuickInputService')
}));
vi.mock('nuke-core/lib/browser/services', () => ({ NukeCoreService: class NukeCoreService {} }));

import { Emitter, URI } from '@theia/core/lib/common';
import { CellKind } from '@theia/notebook/lib/common';
import type { PythonTargetRef } from 'nuke-core/lib/common/python-target-protocol';
import { NOTEBOOK_WIDGET_LIMITS, NOTEBOOK_WIDGET_PROTOCOL_VERSION, NUKE_NOTEBOOK_SCHEMA_VERSION } from '../common/nuke-notebook-protocol';
import type {
    ExecuteBatchRequest,
    ExecuteBatchResult,
    InspectVariablesRequest,
    InspectVariablesResult,
    LiveWidgetIntent,
    LiveWidgetIntentRequest,
    LiveWidgetIntentResult,
    LiveWidgetState,
    LiveWidgetsSnapshotResult,
    NotebookError,
    NotebookEventPayload,
    NotebookInputReplyRequest,
    NotebookServerEvent,
    NukeNotebookBackendServiceInterface,
    SessionActionRequest,
    SetLiveWidgetsEnabledRequest,
    StartSessionRequest,
    StartSessionResult,
    GetLiveWidgetsRequest
} from '../common/nuke-notebook-protocol';
import { NotebookRpcClient } from './notebook-rpc-client';
import { NotebookSessionService, validateLiveWidgetIntent, validateLiveWidgetState } from './notebook-session-service';

const TARGET: PythonTargetRef = {
    id: 'conda:nuke',
    kind: 'conda',
    displayName: 'nuke',
    displayPath: '/opt/conda/envs/nuke/bin/python',
    revision: 'rev-a'
};

class FakeCell {
    handle: number;
    source: string;
    language = 'python';
    cellKind = CellKind.Code;
    metadata: Record<string, unknown> = {};

    constructor(handle: number, source: string) {
        this.handle = handle;
        this.source = source;
    }
}

class FakeModel {
    readonly uri: URI;
    cells: FakeCell[];
    readonly onDidChangeContent = new Emitter<unknown[]>().event;
    readonly onContentChanged = new Emitter<void>().event;
    readonly onDidAddOrRemoveCell = new Emitter<unknown>().event;
    readonly onDidDispose = new Emitter<void>().event;
    readonly metadata: Record<string, unknown> = {};

    constructor(uri: URI, cells: FakeCell[]) {
        this.uri = uri;
        this.cells = cells;
    }

    getCellByHandle(handle: number): FakeCell | undefined {
        return this.cells.find((cell) => cell.handle === handle);
    }
}

class FakeNotebookService {
    readonly models = new Map<string, FakeModel>();
    readonly onDidRemoveNotebookDocument = new Emitter<FakeModel>().event;

    add(model: FakeModel): void {
        this.models.set(model.uri.toString(), model);
    }

    getNotebookEditorModel(uri: URI): FakeModel | undefined {
        return this.models.get(uri.toString());
    }
}

class FakeKernelService {
    readonly onDidChangeSelectedKernel = new Emitter<{ notebook: URI; oldKernel?: string; newKernel?: string }>().event;
    readonly selectKernelForNotebook = vi.fn();
}

class FakeTrustService {
    trust = true;
    private readonly emitter = new Emitter<boolean>();
    readonly onDidChangeWorkspaceTrust = this.emitter.event;

    getWorkspaceTrust = vi.fn(async () => this.trust);

    get currentWorkspaceTrust(): boolean {
        return this.trust;
    }

    setTrusted(value: boolean): void {
        this.trust = value;
        this.emitter.fire(value);
    }
}

class FakeBackend implements NukeNotebookBackendServiceInterface {
    private sessionCounter = 0;
    readonly startSession = vi.fn(async (request: StartSessionRequest): Promise<StartSessionResult> => {
        this.sessionCounter += 1;
        return { ok: true, session: { sessionId: `sess-${this.sessionCounter}`, generation: 1 }, target: request.target };
    });
    readonly executeBatch = vi.fn(async (request: ExecuteBatchRequest): Promise<ExecuteBatchResult> => ({
        ok: true,
        runId: request.runId
    }));
    readonly inputReply = vi.fn(async (_request: NotebookInputReplyRequest) => ({ ok: true }));
    readonly inspectVariables = vi.fn(async (_request: InspectVariablesRequest): Promise<InspectVariablesResult> => ({
        schemaVersion: 1,
        ok: true,
        variables: [],
        totalCount: 0,
        truncated: false,
        snapshotSequence: 1
    }));
    readonly getLiveWidgets = vi.fn(async (_request: GetLiveWidgetsRequest): Promise<LiveWidgetsSnapshotResult> => ({
        schemaVersion: NOTEBOOK_WIDGET_PROTOCOL_VERSION,
        ok: true,
        generation: 1,
        supported: true,
        enabled: false,
        models: []
    }));
    readonly setLiveWidgetsEnabled = vi.fn(async (request: SetLiveWidgetsEnabledRequest): Promise<LiveWidgetsSnapshotResult> => ({
        schemaVersion: NOTEBOOK_WIDGET_PROTOCOL_VERSION,
        ok: true,
        generation: request.generation,
        supported: true,
        enabled: request.enabled,
        models: []
    }));
    readonly updateLiveWidget = vi.fn(async (request: LiveWidgetIntentRequest): Promise<LiveWidgetIntentResult> => ({
        schemaVersion: NOTEBOOK_WIDGET_PROTOCOL_VERSION,
        ok: true,
        generation: request.generation,
        sequence: request.sequence,
        applied: true
    }));
    readonly interrupt = vi.fn(async (_request: SessionActionRequest): Promise<{ ok: boolean; error?: NotebookError }> => ({ ok: true }));
    readonly restart = vi.fn(async (_request: SessionActionRequest) => ({ ok: true, generation: 2 }));
    readonly shutdown = vi.fn(async (_request: SessionActionRequest) => ({ ok: true }));
    readonly createFileExclusive = vi.fn(async () => ({ ok: true }));
    readonly readFileVersion = vi.fn(async () => ({ ok: true, version: { token: 'v1' } }));
    readonly replaceFileConditional = vi.fn(async () => ({ ok: true }));
    readonly disposeOwner = vi.fn(async () => undefined);

    async getReadiness(): Promise<{ ready: boolean; message?: string }> {
        return { ready: true };
    }
}

function liveSlider(overrides: Partial<Extract<LiveWidgetState, { kind: 'slider' }>> = {}): Extract<LiveWidgetState, { kind: 'slider' }> {
    return {
        commId: 'comm-1',
        modelId: 'model-1',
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

function liveCheckbox(
    overrides: Partial<Extract<LiveWidgetState, { kind: 'checkbox' }>> = {}
): Extract<LiveWidgetState, { kind: 'checkbox' }> {
    return {
        commId: 'comm-cb',
        modelId: 'model-cb',
        module: '@jupyter-widgets/controls',
        modelName: 'CheckboxModel',
        moduleVersion: '2.0.0',
        description: 'Enable',
        disabled: false,
        revision: 1,
        origin: { runId: 'run-1', cellHandle: 1 },
        kind: 'checkbox',
        value: false,
        ...overrides
    };
}

interface Harness {
    service: NotebookSessionService;
    backend: FakeBackend;
    rpcClient: NotebookRpcClient;
    trustService: FakeTrustService;
    uri: URI;
    emit(payload: NotebookEventPayload, session?: { sessionId: string; generation: number }): void;
    lastSession(): { sessionId: string; generation: number };
    start(): Promise<void>;
}

function createHarness(): Harness {
    const uri = new URI('file:///workspace/demo.ipynb');
    const model = new FakeModel(uri, [new FakeCell(1, 'x = 1'), new FakeCell(2, 'y = 2')]);
    const notebookService = new FakeNotebookService();
    notebookService.add(model);
    const backend = new FakeBackend();
    const rpcClient = new NotebookRpcClient();
    rpcClient.setBackend(backend);
    const trustService = new FakeTrustService();
    const service = new NotebookSessionService();
    const internals = service as unknown as Record<string, unknown>;
    internals.notebookService = notebookService;
    internals.notebookKernelService = new FakeKernelService();
    internals.executionStateService = {
        getOrCreateCellExecution: vi.fn(),
        getCellExecution: vi.fn()
    };
    internals.backend = backend;
    internals.rpcClient = rpcClient;
    internals.nukeCore = {
        listPythonTargets: vi.fn(async () => ({ targets: [TARGET], selectedTargetId: TARGET.id })),
        probeNotebookReadiness: vi.fn(),
        prepareTargetedInstall: vi.fn()
    };
    internals.workspaceService = {
        tryGetRoots: () => [{ resource: new URI('file:///workspace') }],
        workspace: undefined
    };
    internals.workspaceTrustService = trustService;
    internals.messageService = {
        warn: vi.fn(async () => undefined),
        info: vi.fn(async () => undefined),
        error: vi.fn(async () => undefined)
    };
    internals.quickPickService = { show: vi.fn() };
    internals.quickInputService = { input: vi.fn(), hide: vi.fn() };
    (service as unknown as { init(): void }).init();

    const sequences = new Map<string, number>();
    const emit = (payload: NotebookEventPayload, session?: { sessionId: string; generation: number }): void => {
        const active = session ?? lastSession();
        const sequence = (sequences.get(active.sessionId) ?? 0) + 1;
        sequences.set(active.sessionId, sequence);
        const event = {
            schema: NUKE_NOTEBOOK_SCHEMA_VERSION,
            sequence,
            sessionId: active.sessionId,
            generation: active.generation,
            ...payload
        } as NotebookServerEvent;
        rpcClient.onEvent(event);
    };
    const lastSession = (): { sessionId: string; generation: number } => {
        const state = service.getSessionState(uri);
        return state?.session ?? { sessionId: `sess-${backend.startSession.mock.calls.length}`, generation: 1 };
    };
    return {
        service,
        backend,
        rpcClient,
        trustService,
        uri,
        emit,
        lastSession,
        async start(): Promise<void> {
            const result = await service.startSessionForNotebook(uri, TARGET);
            expect(result.ok).toBe(true);
        }
    };
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe('NotebookSessionService live widgets', () => {
    it('stores validated live state for the active trusted session and ignores stale or malformed frames', async () => {
        const harness = createHarness();
        let changes = 0;
        harness.service.onDidChangeLiveWidgets(() => {
            changes += 1;
        });
        expect(harness.service.getLiveWidgetState(harness.uri)).toMatchObject({
            trusted: true,
            supported: false,
            enabled: false,
            models: []
        });
        await harness.start();
        harness.emit({
            kind: 'liveWidgets',
            enabled: false,
            action: 'state',
            models: [
                liveSlider(),
                liveCheckbox(),
                { ...liveSlider({ commId: 'bad-module' }), module: 'user.custom' } as unknown as LiveWidgetState,
                { ...liveSlider({ commId: 'bad-bounds' }), value: 99 } as unknown as LiveWidgetState
            ]
        });
        const state = harness.service.getLiveWidgetState(harness.uri);
        expect(state.supported).toBe(true);
        expect(state.enabled).toBe(false);
        expect(state.generation).toBe(1);
        expect(state.models.map((model) => model.commId)).toEqual(['comm-1', 'comm-cb']);
        expect(changes).toBe(1);

        // Lower-generation events are stale and ignored.
        harness.emit(
            {
                kind: 'liveWidgets',
                enabled: true,
                action: 'state',
                models: [liveSlider({ value: 8 })]
            },
            { sessionId: harness.lastSession().sessionId, generation: 0 }
        );
        expect(harness.service.getLiveWidgetState(harness.uri).models[0]).toMatchObject({ value: 4 });

        // Removed models disappear without disturbing the rest.
        harness.emit({ kind: 'liveWidgets', enabled: false, action: 'removed', commIds: ['comm-cb'] });
        expect(harness.service.getLiveWidgetState(harness.uri).models.map((model) => model.commId)).toEqual(['comm-1']);
        harness.emit({ kind: 'liveWidgets', enabled: true, action: 'reset', models: [] });
        expect(harness.service.getLiveWidgetState(harness.uri)).toMatchObject({ enabled: true, models: [] });
    });

    it('bounds the retained live state size and fails closed over budget', async () => {
        const harness = createHarness();
        await harness.start();
        const options = Array.from({ length: NOTEBOOK_WIDGET_LIMITS.maxChoicesPerControl }, (_, index) => ({
            label: `${String(index).padStart(3, '0')}${'x'.repeat(NOTEBOOK_WIDGET_LIMITS.maxOptionLabelLength - 3)}`,
            value: index
        }));
        const largeDropdown: Extract<LiveWidgetState, { kind: 'dropdown' }> = {
            commId: 'large-0',
            modelId: 'large-0',
            module: '@jupyter-widgets/controls',
            modelName: 'DropdownModel',
            moduleVersion: '2.0.0',
            description: 'Large',
            disabled: false,
            revision: 1,
            origin: { runId: 'run-1', cellHandle: 1 },
            kind: 'dropdown',
            options,
            value: 0,
            selectedIndex: 0
        };
        const models = Array.from({ length: NOTEBOOK_WIDGET_LIMITS.maxModelsPerSession }, (_, index) => ({
            ...largeDropdown,
            commId: `large-${index}`,
            modelId: `large-${index}`
        }));
        harness.emit({ kind: 'liveWidgets', enabled: true, action: 'state', models });
        expect(harness.service.getLiveWidgetState(harness.uri).models).toEqual([]);
        expect(harness.service.getLiveWidgetState(harness.uri).enabled).toBe(false);
    });

    it('requires an explicit enable gesture, trusted workspace, idle session and matching generation', async () => {
        const harness = createHarness();
        expect(await harness.service.setLiveWidgetsEnabled(harness.uri, true)).toMatchObject({
            ok: false,
            error: { code: 'unavailableTarget' }
        });
        await harness.start();
        harness.backend.setLiveWidgetsEnabled.mockImplementationOnce(async (request) => ({
            schemaVersion: 1,
            ok: true,
            generation: request.generation,
            supported: true,
            enabled: true,
            models: [liveSlider()]
        }));
        const enabled = await harness.service.setLiveWidgetsEnabled(harness.uri, true);
        expect(enabled.ok).toBe(true);
        expect(harness.backend.setLiveWidgetsEnabled).toHaveBeenCalledWith(
            expect.objectContaining({
                schemaVersion: NOTEBOOK_WIDGET_PROTOCOL_VERSION,
                generation: 1,
                enabled: true,
                session: { sessionId: 'sess-1', generation: 1 },
                document: expect.objectContaining({ uri: harness.uri.toString(), revision: 1 })
            })
        );
        expect(harness.service.getLiveWidgetState(harness.uri)).toMatchObject({
            enabled: true,
            supported: true,
            models: [expect.objectContaining({ commId: 'comm-1' })]
        });

        harness.emit({ kind: 'sessionStatus', status: 'busy' });
        harness.backend.setLiveWidgetsEnabled.mockClear();
        expect(await harness.service.setLiveWidgetsEnabled(harness.uri, true)).toMatchObject({ ok: false, error: { code: 'busy' } });
        expect(harness.backend.setLiveWidgetsEnabled).not.toHaveBeenCalled();

        harness.trustService.trust = false;
        expect(await harness.service.setLiveWidgetsEnabled(harness.uri, true)).toMatchObject({ ok: false, error: { code: 'denied' } });
        harness.trustService.trust = true;
        harness.emit({ kind: 'sessionStatus', status: 'ready' });

        harness.backend.setLiveWidgetsEnabled.mockImplementationOnce(async (request) => ({
            schemaVersion: 1,
            ok: true,
            generation: request.generation + 1,
            supported: true,
            enabled: true,
            models: []
        }));
        expect(await harness.service.setLiveWidgetsEnabled(harness.uri, true)).toMatchObject({ ok: false, error: { code: 'unsupported' } });

        let resolveEnable: ((value: LiveWidgetsSnapshotResult) => void) | undefined;
        harness.backend.setLiveWidgetsEnabled.mockImplementationOnce(
            () =>
                new Promise<LiveWidgetsSnapshotResult>((resolve) => {
                    resolveEnable = resolve;
                })
        );
        const pending = harness.service.setLiveWidgetsEnabled(harness.uri, true);
        harness.emit({ kind: 'sessionStatus', status: 'ready' }, { sessionId: 'sess-1', generation: 2 });
        resolveEnable?.({ schemaVersion: 1, ok: true, generation: 1, supported: true, enabled: true, models: [] });
        expect(await pending).toMatchObject({ ok: false, error: { code: 'staleDocument' } });
    });

    it('validates update intents, sequence progression, busy state, rate limit and malformed backend results', async () => {
        const harness = createHarness();
        await harness.start();
        const slider = liveSlider();
        expect(await harness.service.updateLiveWidget(harness.uri, 'comm-1', 'model-1', { kind: 'set-number', value: 6 })).toMatchObject({
            ok: false,
            error: { code: 'unavailableTarget' }
        });
        harness.backend.setLiveWidgetsEnabled.mockResolvedValueOnce({
            schemaVersion: 1,
            ok: true,
            generation: 1,
            supported: true,
            enabled: true,
            models: [slider]
        });
        await harness.service.setLiveWidgetsEnabled(harness.uri, true);
        expect(harness.backend.updateLiveWidget).toHaveBeenCalledTimes(0);

        const now = 1_000;
        (harness.service as unknown as { now: () => number }).now = () => now;

        const first = await harness.service.updateLiveWidget(harness.uri, 'comm-1', 'model-1', { kind: 'set-number', value: 6 });
        expect(first).toMatchObject({ ok: true, generation: 1, sequence: 1, applied: true });
        expect(harness.service.getLiveWidgetState(harness.uri).busy).toBe(true);
        expect(await harness.service.updateLiveWidget(harness.uri, 'comm-1', 'model-1', { kind: 'set-number', value: 8 })).toMatchObject({
            ok: false,
            error: { code: 'busy' }
        });
        expect(harness.backend.updateLiveWidget).toHaveBeenCalledTimes(1);
        harness.emit({ kind: 'liveWidgets', enabled: true, action: 'state', busy: false, models: [slider] });
        expect(harness.service.getLiveWidgetState(harness.uri).busy).toBe(false);
        expect(harness.backend.updateLiveWidget).toHaveBeenCalledWith(
            expect.objectContaining({
                schemaVersion: 1,
                session: { sessionId: 'sess-1', generation: 1 },
                generation: 1,
                sequence: 1,
                commId: 'comm-1',
                modelId: 'model-1',
                intent: { kind: 'set-number', value: 6 }
            })
        );

        expect(await harness.service.updateLiveWidget(harness.uri, 'comm-1', 'model-1', { kind: 'set-number', value: 5 })).toMatchObject({
            ok: false,
            error: { code: 'unsupported' }
        });
        expect(await harness.service.updateLiveWidget(harness.uri, 'missing', 'model-1', { kind: 'set-number', value: 6 })).toMatchObject({
            ok: false,
            error: { code: 'staleDocument' }
        });
        expect(
            await harness.service.updateLiveWidget(harness.uri, 'comm-1', 'other-model', { kind: 'set-number', value: 6 })
        ).toMatchObject({
            ok: false,
            error: { code: 'staleDocument' }
        });

        // The backend is called with a reply matching sequence/generation.
        harness.backend.updateLiveWidget.mockResolvedValueOnce({
            schemaVersion: 1,
            ok: false,
            generation: 1,
            sequence: 2,
            applied: false,
            error: { code: 'busy', message: 'paused', retryable: true, terminal: false }
        });
        expect(await harness.service.updateLiveWidget(harness.uri, 'comm-1', 'model-1', { kind: 'set-number', value: 6 })).toMatchObject({
            ok: false,
            error: { code: 'busy', message: 'paused' }
        });

        harness.backend.updateLiveWidget.mockResolvedValueOnce({
            schemaVersion: 1,
            ok: true,
            generation: 1,
            sequence: 999,
            applied: true
        });
        expect(await harness.service.updateLiveWidget(harness.uri, 'comm-1', 'model-1', { kind: 'set-number', value: 6 })).toMatchObject({
            ok: false,
            error: { code: 'unsupported' }
        });

        harness.emit({ kind: 'sessionStatus', status: 'busy' });
        const callsBeforeBusy = harness.backend.updateLiveWidget.mock.calls.length;
        expect(await harness.service.updateLiveWidget(harness.uri, 'comm-1', 'model-1', { kind: 'set-number', value: 6 })).toMatchObject({
            ok: false,
            error: { code: 'busy' }
        });
        expect(harness.backend.updateLiveWidget.mock.calls.length).toBe(callsBeforeBusy);
        harness.emit({ kind: 'sessionStatus', status: 'ready' });

        // Fill the one-second rate window; the next update is rejected locally.
        const acceptedBeforeLimit = harness.service.getLiveWidgetState(harness.uri);
        expect(acceptedBeforeLimit.enabled).toBe(true);
        let attempts = 0;
        for (let index = 0; index < 20; index += 1) {
            const result = await harness.service.updateLiveWidget(harness.uri, 'comm-1', 'model-1', { kind: 'set-number', value: 6 });
            if (result.ok) {
                attempts += 1;
                harness.emit({ kind: 'liveWidgets', enabled: true, action: 'state', busy: false, models: [slider] });
            } else if (result.error?.code === 'busy' && result.error.message.includes('Too many')) {
                break;
            }
        }
        expect(attempts).toBeLessThan(NOTEBOOK_WIDGET_LIMITS.maxUpdatesPerSecond + 1);
        const callsAfterRate = harness.backend.updateLiveWidget.mock.calls.length;
        expect(await harness.service.updateLiveWidget(harness.uri, 'comm-1', 'model-1', { kind: 'set-number', value: 6 })).toMatchObject({
            ok: false,
            error: { code: 'busy' }
        });
        expect(harness.backend.updateLiveWidget.mock.calls.length).toBe(callsAfterRate);

        // Transport failures are normalized.
        (harness.service as unknown as { now: () => number }).now = () => now + 5_000;
        harness.backend.updateLiveWidget.mockRejectedValueOnce(new Error('socket closed'));
        const transportFailure = await harness.service.updateLiveWidget(harness.uri, 'comm-1', 'model-1', {
            kind: 'set-number',
            value: 6
        });
        expect(transportFailure).toMatchObject({ ok: false, error: { code: 'transportLost' } });
        expect(transportFailure.error?.message).toContain('socket closed');
    });

    it('blocks variable inspection while a live widget callback is busy', async () => {
        const harness = createHarness();
        await harness.start();
        harness.emit({ kind: 'liveWidgets', enabled: true, action: 'state', busy: true, models: [liveSlider()] });
        expect(harness.service.getLiveWidgetState(harness.uri).busy).toBe(true);
        await expect(harness.service.inspectVariables(harness.uri)).resolves.toMatchObject({
            ok: false,
            error: { code: 'busy' }
        });
        expect(harness.backend.inspectVariables).not.toHaveBeenCalled();

        harness.emit({ kind: 'liveWidgets', enabled: true, action: 'state', busy: false, models: [liveSlider()] });
        await expect(harness.service.inspectVariables(harness.uri)).resolves.toEqual({ ok: true });
        expect(harness.backend.inspectVariables).toHaveBeenCalledTimes(1);
    });

    it('clears live state on trust revocation, restart and reset events', async () => {
        const harness = createHarness();
        await harness.start();
        harness.backend.setLiveWidgetsEnabled.mockResolvedValueOnce({
            schemaVersion: 1,
            ok: true,
            generation: 1,
            supported: true,
            enabled: true,
            models: [liveSlider()]
        });
        await harness.service.setLiveWidgetsEnabled(harness.uri, true);
        let changes = 0;
        harness.service.onDidChangeLiveWidgets(() => {
            changes += 1;
        });
        harness.trustService.setTrusted(false);
        expect(harness.service.getLiveWidgetState(harness.uri)).toMatchObject({
            trusted: false,
            supported: false,
            enabled: false,
            models: []
        });
        expect(harness.backend.setLiveWidgetsEnabled).toHaveBeenLastCalledWith(
            expect.objectContaining({ enabled: false, revoke: true, generation: 1 })
        );
        expect(changes).toBeGreaterThan(0);

        harness.trustService.setTrusted(true);
        harness.emit({ kind: 'liveWidgets', enabled: true, action: 'state', models: [liveSlider()] });
        expect(harness.service.getLiveWidgetState(harness.uri).models).toHaveLength(1);
        harness.backend.restart.mockResolvedValueOnce({ ok: true, generation: 2 });
        const restarted = await harness.service.restartNotebook(harness.uri, true);
        expect(restarted.ok).toBe(true);
        expect(harness.service.getLiveWidgetState(harness.uri)).toMatchObject({ enabled: false, supported: false, models: [] });
    });

    it('rejects invalid widget state and intent payloads in exported validators', () => {
        expect(validateIntentForTest(liveSlider(), { kind: 'set-number', value: 6 })).toBe(true);
        expect(validateIntentForTest(liveSlider(), { kind: 'set-number', value: 5 })).toBe(false);
        expect(validateIntentForTest(liveSlider(), { kind: 'click' })).toBe(false);
        expect(validateIntentForTest(liveCheckbox(), { kind: 'set-boolean', value: true })).toBe(true);
    });
});

function validateIntentForTest(widget: LiveWidgetState, intent: LiveWidgetIntent): boolean {
    expect(validateLiveWidgetState(widget)).toBeDefined();
    return validateLiveWidgetIntent(widget, intent).ok;
}
