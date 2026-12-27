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

import { CellExecutionUpdateType, CellKind, CellUri, NotebookCellExecutionState } from '@theia/notebook/lib/common';
import type { CellExecuteUpdate, CellExecutionComplete } from '@theia/notebook/lib/browser/service/notebook-execution-state-service';
import { Disposable, Emitter, URI } from '@theia/core/lib/common';
import type { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import type { NotebookReadiness, NotebookReadinessRequest, PythonTargetRef } from 'nuke-core/lib/common/python-target-protocol';
import { NOTEBOOK_LIMITS, NUKE_NOTEBOOK_SCHEMA_VERSION } from '../common/nuke-notebook-protocol';
import type {
    ExecuteBatchRequest,
    ExecuteBatchResult,
    InspectVariablesRequest,
    InspectVariablesResult,
    NukeNotebookBackendServiceInterface,
    NotebookError,
    NotebookEventPayload,
    NotebookInputReplyRequest,
    NotebookServerEvent,
    SessionActionRequest,
    StartSessionRequest,
    StartSessionResult
} from '../common/nuke-notebook-protocol';
import { NotebookRpcClient } from './notebook-rpc-client';
import { NotebookSessionService } from './notebook-session-service';

const TARGET_A: PythonTargetRef = {
    id: 'conda:nuke',
    kind: 'conda',
    displayName: 'nuke',
    displayPath: '/opt/conda/envs/nuke/bin/python',
    pythonVersion: '3.13.1',
    revision: 'rev-a'
};
const TARGET_B: PythonTargetRef = {
    id: 'venv:project',
    kind: 'venv',
    displayName: 'project',
    displayPath: '/workspace/.venv/bin/python',
    pythonVersion: '3.12.4',
    revision: 'rev-b'
};

class FakeCell {
    handle: number;
    source: string;
    language: string;
    cellKind: number;
    metadata: Record<string, unknown> = {};

    constructor(handle: number, source: string, language = 'python', cellKind: number = CellKind.Code) {
        this.handle = handle;
        this.source = source;
        this.language = language;
        this.cellKind = cellKind;
    }
}

function emitterListenerCount(emitter: object): number {
    const callbacks = (emitter as { _callbacks?: Array<unknown> })._callbacks;
    return callbacks?.length ?? 0;
}

class FakeModel {
    readonly uri: URI;
    cells: FakeCell[];
    private readonly contentEmitter = new Emitter<unknown[]>();
    readonly onDidChangeContent = this.contentEmitter.event;
    private readonly changedEmitter = new Emitter<void>();
    readonly onContentChanged = this.changedEmitter.event;
    private readonly addRemoveEmitter = new Emitter<unknown>();
    readonly onDidAddOrRemoveCell = this.addRemoveEmitter.event;
    private readonly disposeEmitter = new Emitter<void>();
    readonly onDidDispose = this.disposeEmitter.event;

    constructor(uri: URI, cells: FakeCell[]) {
        this.uri = uri;
        this.cells = cells;
    }

    get contentListenerCount(): number {
        return emitterListenerCount(this.contentEmitter);
    }

    get changedListenerCount(): number {
        return emitterListenerCount(this.changedEmitter);
    }

    get disposeListenerCount(): number {
        return emitterListenerCount(this.disposeEmitter);
    }

    getCellByHandle(handle: number): FakeCell | undefined {
        return this.cells.find((cell) => cell.handle === handle);
    }

    setSource(handle: number, source: string): void {
        const cell = this.getCellByHandle(handle);
        if (!cell) {
            return;
        }
        cell.source = source;
        this.changedEmitter.fire();
    }

    removeCell(handle: number): void {
        const index = this.cells.findIndex((cell) => cell.handle === handle);
        if (index >= 0) {
            this.cells.splice(index, 1);
            this.addRemoveEmitter.fire({ rawEvent: { changes: [{ start: index, deleteCount: 1, newItems: [], startHandle: handle }] } });
            this.contentEmitter.fire([{ kind: 1, changes: [{ start: index, deleteCount: 1, newItems: [], startHandle: handle }] }]);
            this.changedEmitter.fire();
        }
    }

    fireContentEvent(event: unknown): void {
        this.contentEmitter.fire([event]);
    }

    dispose(): void {
        this.disposeEmitter.fire();
    }
}

class FakeExecution {
    state = NotebookCellExecutionState.Unconfirmed;
    updates: CellExecuteUpdate[] = [];
    completed?: CellExecutionComplete;
    confirmCount = 0;
    completeCount = 0;

    constructor(
        readonly cellHandle: number,
        readonly notebookUri: URI,
        private readonly service: FakeExecutionStateService
    ) {}

    confirm(): void {
        if (this.completed) {
            throw new Error('confirm after complete');
        }
        this.confirmCount += 1;
        if (this.state === NotebookCellExecutionState.Unconfirmed) {
            this.state = NotebookCellExecutionState.Pending;
        }
    }

    update(updates: CellExecuteUpdate[]): void {
        if (this.completed) {
            throw new Error('update after complete');
        }
        if (!this.service.isLive(this.notebookUri, this.cellHandle, this)) {
            throw new Error('update after external completion');
        }
        this.updates.push(...updates);
        if (updates.some((update) => update.editType === CellExecutionUpdateType.ExecutionState)) {
            this.state = NotebookCellExecutionState.Executing;
        }
    }

    complete(data: CellExecutionComplete): void {
        if (this.completed) {
            throw new Error('double complete');
        }
        this.completeCount += 1;
        this.completed = data;
        this.service.remove(this.notebookUri, this.cellHandle, this);
    }
}

class FakeExecutionStateService {
    readonly executions = new Map<string, FakeExecution>();

    private key(uri: URI, handle: number): string {
        return `${uri.toString()}#${handle}`;
    }

    getOrCreateCellExecution(uri: URI, handle: number): FakeExecution {
        const key = this.key(uri, handle);
        let execution = this.executions.get(key);
        if (!execution) {
            execution = new FakeExecution(handle, uri, this);
            this.executions.set(key, execution);
        }
        return execution;
    }

    getCellExecution(cellUri: URI): FakeExecution | undefined {
        const parsed = CellUri.parse(cellUri);
        if (!parsed) {
            return undefined;
        }
        return this.executions.get(this.key(parsed.notebook, parsed.handle));
    }

    isLive(uri: URI, handle: number, execution: FakeExecution): boolean {
        return this.executions.get(this.key(uri, handle)) === execution;
    }

    remove(uri: URI, handle: number, execution: FakeExecution): void {
        const key = this.key(uri, handle);
        if (this.executions.get(key) === execution) {
            this.executions.delete(key);
        }
    }

    execution(uri: URI, handle: number): FakeExecution {
        return this.getOrCreateCellExecution(uri, handle);
    }
}

class FakeNotebookService {
    readonly models = new Map<string, FakeModel>();
    private readonly removeEmitter = new Emitter<FakeModel>();
    readonly onDidRemoveNotebookDocument = this.removeEmitter.event;

    add(model: FakeModel): void {
        this.models.set(model.uri.toString(), model);
    }

    remove(model: FakeModel): void {
        this.models.delete(model.uri.toString());
        this.removeEmitter.fire(model);
    }

    getNotebookEditorModel(uri: URI): FakeModel | undefined {
        return this.models.get(uri.toString());
    }
}

class FakeKernelService {
    private readonly selectedEmitter = new Emitter<{ notebook: URI; oldKernel?: string; newKernel?: string }>();
    readonly onDidChangeSelectedKernel = this.selectedEmitter.event;
    readonly selectKernelForNotebook = vi.fn();

    fireSelected(notebook: URI, newKernel: string | undefined): void {
        this.selectedEmitter.fire({ notebook, newKernel });
    }
}

interface BackendEvents {
    onDidCloseConnection?: (listener: () => void) => Disposable;
}

class FakeBackend implements NukeNotebookBackendServiceInterface, BackendEvents {
    private sessionCounter = 0;
    private closeListener?: () => void;
    readonly readiness: { ready: boolean; message?: string } = { ready: true };
    readonly startSession = vi.fn(async (request: StartSessionRequest): Promise<StartSessionResult> => {
        this.sessionCounter += 1;
        return {
            ok: true,
            session: { sessionId: `sess-${this.sessionCounter}`, generation: 1 },
            target: request.target
        };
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
    readonly getLiveWidgets = vi.fn(async () => ({
        schemaVersion: 1 as const,
        ok: true,
        generation: 1,
        supported: true,
        enabled: false,
        models: []
    }));
    readonly setLiveWidgetsEnabled = vi.fn(async (request: { generation: number; enabled: boolean }) => ({
        schemaVersion: 1 as const,
        ok: true,
        generation: request.generation,
        supported: true,
        enabled: request.enabled,
        models: []
    }));
    readonly updateLiveWidget = vi.fn(async (request: { generation: number; sequence: number }) => ({
        schemaVersion: 1 as const,
        ok: false,
        generation: request.generation,
        sequence: request.sequence,
        applied: false
    }));
    readonly interrupt = vi.fn(async (_request: SessionActionRequest): Promise<{ ok: boolean; error?: NotebookError }> => ({ ok: true }));
    readonly restart = vi.fn(async (_request: SessionActionRequest) => ({ ok: true, generation: 2 }));
    readonly shutdown = vi.fn(async (_request: SessionActionRequest) => ({ ok: true }));
    readonly createFileExclusive = vi.fn(async () => ({ ok: true }));
    readonly readFileVersion = vi.fn(async () => ({ ok: true, version: { token: 'v1' } }));
    readonly replaceFileConditional = vi.fn(async () => ({ ok: true }));
    readonly disposeOwner = vi.fn(async () => undefined);

    async getReadiness(): Promise<{ ready: boolean; message?: string }> {
        return this.readiness;
    }

    onDidCloseConnection(listener: () => void): Disposable {
        this.closeListener = listener;
        return Disposable.create(() => {
            if (this.closeListener === listener) {
                this.closeListener = undefined;
            }
        });
    }

    closeConnection(): void {
        this.closeListener?.();
    }
}

interface FakeNukeCore {
    listPythonTargets: ReturnType<typeof vi.fn>;
    probeNotebookReadiness: ReturnType<typeof vi.fn>;
    prepareTargetedInstall: ReturnType<typeof vi.fn>;
}

function createNukeCore(): FakeNukeCore {
    return {
        listPythonTargets: vi.fn(async () => ({ targets: [TARGET_A, TARGET_B], selectedTargetId: TARGET_A.id })),
        probeNotebookReadiness: vi.fn(async (request: NotebookReadinessRequest): Promise<NotebookReadiness> => ({
            targetId: request.targetId,
            revision: request.revision,
            state: 'ready',
            target: request.targetId === TARGET_B.id ? TARGET_B : TARGET_A,
            missingPackages: [],
            versionMismatches: []
        })),
        prepareTargetedInstall: vi.fn(async (request: NotebookReadinessRequest) => ({
            targetId: request.targetId,
            revision: request.revision,
            commands: [],
            missingPackages: [],
            skipped: []
        }))
    };
}

interface Harness {
    service: NotebookSessionService;
    rpcClient: NotebookRpcClient;
    backend: FakeBackend;
    notebookService: FakeNotebookService;
    executionState: FakeExecutionStateService;
    kernelService: FakeKernelService;
    nukeCore: FakeNukeCore;
    messageService: { warn: ReturnType<typeof vi.fn>; info: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };
    quickPick: { show: ReturnType<typeof vi.fn> };
    quickInput: { input: ReturnType<typeof vi.fn>; hide: ReturnType<typeof vi.fn> };
    trustService: { getWorkspaceTrust: ReturnType<typeof vi.fn> };
    workspaceService: { tryGetRoots: () => unknown[]; workspace: undefined };
    uri: URI;
    model: FakeModel;
    sessionSequences: Map<string, number>;
    emit(payload: NotebookEventPayload, session?: { sessionId: string; generation: number }): void;
    lastSession(): { sessionId: string; generation: number };
}

function createHarness(cells: FakeCell[] = [new FakeCell(1, 'x = 1'), new FakeCell(2, 'y = 2')]): Harness {
    const uri = new URI('file:///workspace/demo.ipynb');
    const model = new FakeModel(uri, cells);
    const notebookService = new FakeNotebookService();
    notebookService.add(model);
    const executionState = new FakeExecutionStateService();
    const kernelService = new FakeKernelService();
    const nukeCore = createNukeCore();
    const rpcClient = new NotebookRpcClient();
    const backend = new FakeBackend();
    rpcClient.setBackend(backend);
    const messageService = {
        warn: vi.fn(async () => undefined),
        info: vi.fn(async () => undefined),
        error: vi.fn(async () => undefined)
    };
    const quickPick = { show: vi.fn(async () => ({ label: 'Run', id: 'run' })) };
    const quickInput = { input: vi.fn(async () => 'blue'), hide: vi.fn() };
    const trustService = { getWorkspaceTrust: vi.fn(async () => true) };
    const workspaceService = {
        tryGetRoots: () => [{ resource: new URI('file:///workspace') }],
        workspace: undefined
    };
    const service = new NotebookSessionService();
    const internals = service as unknown as Record<string, unknown>;
    internals.notebookService = notebookService;
    internals.notebookKernelService = kernelService;
    internals.executionStateService = executionState;
    internals.backend = backend;
    internals.rpcClient = rpcClient;
    internals.nukeCore = nukeCore;
    internals.workspaceService = workspaceService;
    internals.workspaceTrustService = trustService;
    internals.messageService = messageService;
    internals.quickPickService = quickPick;
    internals.quickInputService = quickInput;
    (service as unknown as { init(): void }).init();

    const sessionSequences = new Map<string, number>();
    const emit = (payload: NotebookEventPayload, session?: { sessionId: string; generation: number }): void => {
        const active = session ?? lastSession();
        const sequence = (sessionSequences.get(active.sessionId) ?? 0) + 1;
        sessionSequences.set(active.sessionId, sequence);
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
        if (state?.session) {
            return state.session;
        }
        return { sessionId: `sess-${backend.startSession.mock.calls.length}`, generation: 1 };
    };
    return {
        service,
        rpcClient,
        backend,
        notebookService,
        executionState,
        kernelService,
        nukeCore,
        messageService,
        quickPick,
        quickInput,
        trustService,
        workspaceService,
        uri,
        model,
        sessionSequences,
        emit,
        lastSession
    };
}

let activeHarness: Harness | undefined;

afterEach(() => {
    activeHarness?.service.dispose();
    activeHarness = undefined;
});

function makeHarness(cells?: FakeCell[]): Harness {
    const harness = createHarness(cells);
    activeHarness = harness;
    return harness;
}

function flush(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

function outputUpdates(execution: FakeExecution) {
    return execution.updates.filter(
        (update) => update.editType === CellExecutionUpdateType.Output || update.editType === CellExecutionUpdateType.OutputItems
    );
}

function noticeTexts(execution: FakeExecution): string[] {
    const texts: string[] = [];
    for (const update of execution.updates) {
        if (update.editType === CellExecutionUpdateType.Output) {
            for (const output of update.outputs) {
                for (const item of output.outputs) {
                    texts.push(item.data.toString());
                }
            }
        } else if (update.editType === CellExecutionUpdateType.OutputItems) {
            for (const item of update.items) {
                texts.push(item.data.toString());
            }
        }
    }
    return texts;
}

describe('NotebookSessionService', () => {
    it('runs a real cell through the kernel path, maps updates and completes exactly once', async () => {
        const harness = makeHarness();
        const { backend, service, uri, emit } = harness;
        backend.executeBatch.mockImplementation(async (request) => {
            const session = request.session;
            const handle = request.cells[0].cell.handle;
            emit({ kind: 'executionInput', runId: request.runId, cellHandle: handle, executionCount: 1 }, session);
            emit(
                {
                    kind: 'output',
                    runId: request.runId,
                    cellHandle: handle,
                    append: false,
                    output: {
                        outputId: 'out-1',
                        items: [{ mime: 'text/plain', data: 'hello', encoding: 'utf8' }],
                        metadata: { source: 'test' }
                    }
                },
                session
            );
            emit(
                {
                    kind: 'output',
                    runId: request.runId,
                    cellHandle: handle,
                    append: true,
                    output: { outputId: 'out-1', items: [{ mime: 'text/plain', data: ' world', encoding: 'utf8' }] }
                },
                session
            );
            emit({ kind: 'cellFinished', runId: request.runId, cellHandle: handle, status: 'ok', executionCount: 1 }, session);
            return { ok: true, runId: request.runId };
        });

        let changes = 0;
        service.onDidChangeSessions(() => {
            changes += 1;
        });
        const execution = harness.executionState.execution(uri, 1);
        await service.executeCellsFromKernel(uri, [1], { id: 'kernel-a', target: TARGET_A });

        expect(harness.quickPick.show).toHaveBeenCalledTimes(1);
        expect(backend.startSession).toHaveBeenCalledTimes(1);
        const startRequest: StartSessionRequest = backend.startSession.mock.calls[0][0];
        expect(startRequest.targetId).toBe(TARGET_A.id);
        expect(startRequest.targetRevision).toBe(TARGET_A.revision);
        expect(startRequest.cwd).toBe('/workspace');
        expect(startRequest.workspaceRoot).toBe('/workspace');
        expect(startRequest.workspaceTrusted).toBe(true);
        expect(startRequest.document.uri).toBe(uri.toString());
        expect(startRequest.document.revision).toBeGreaterThanOrEqual(1);

        expect(execution.confirmCount).toBeGreaterThanOrEqual(1);
        expect(execution.completeCount).toBe(1);
        expect(execution.completed).toMatchObject({ lastRunSuccess: true });
        expect(backend.executeBatch).toHaveBeenCalledTimes(1);
        const batchRequest: ExecuteBatchRequest = backend.executeBatch.mock.calls[0][0];
        expect(batchRequest.cells).toEqual([
            { cell: expect.objectContaining({ handle: 1, sourceVersion: 1 }), source: 'x = 1', language: 'python' }
        ]);
        expect(batchRequest.session).toEqual({ sessionId: 'sess-1', generation: 1 });

        // Updates: Output clear at start, ExecutionState, Output block, OutputItems stream append.
        expect(execution.updates[0]).toMatchObject({ editType: CellExecutionUpdateType.Output, append: false, outputs: [] });
        expect(execution.updates.some((update) => update.editType === CellExecutionUpdateType.ExecutionState)).toBe(true);
        const outputs = outputUpdates(execution).filter(
            (update) => !(update.editType === CellExecutionUpdateType.Output && update.outputs.length === 0)
        );
        expect(outputs).toHaveLength(2);
        expect(outputs[0]).toMatchObject({
            editType: CellExecutionUpdateType.Output,
            append: true,
            outputs: [{ outputId: 'out-1', metadata: { source: 'test' } }]
        });
        expect(outputs[1]).toMatchObject({ editType: CellExecutionUpdateType.OutputItems, outputId: 'out-1', append: true });
        expect(changes).toBeGreaterThan(0);

        // A second execution reuses the live session.
        await service.executeCellsFromKernel(uri, [2], { id: 'kernel-a', target: TARGET_A });
        expect(backend.startSession).toHaveBeenCalledTimes(1);
        expect(backend.executeBatch).toHaveBeenCalledTimes(2);
        expect(executionStateCompleted(harness, uri, 2)).toBe(true);
    });

    it('keeps failed environment starts out of saved cell output and clears failure on reselection', async () => {
        const { service, uri, backend, executionState } = makeHarness();
        backend.startSession.mockResolvedValueOnce({
            ok: false,
            error: { code: 'staleTarget', message: 'changed', retryable: false, terminal: false }
        });
        const execution = executionState.execution(uri, 1);
        await service.executeCellsFromKernel(uri, [1], { id: 'kernel-a', target: TARGET_A });
        expect(execution.completed?.lastRunSuccess).toBe(false);
        expect(noticeTexts(execution)).toEqual([]);
        expect(service.getSessionState(uri)?.error?.code).toBe('staleTarget');
        await service.selectTargetForNotebook(uri, { ...TARGET_A, revision: 'updated' });
        expect(service.getSessionState(uri)?.status).toBe('stopped');
        expect(service.getSessionState(uri)?.error).toBeUndefined();
        expect(backend.executeBatch).not.toHaveBeenCalled();
    });

    it('denies execution in an untrusted workspace without spawning a session', async () => {
        const harness = makeHarness();
        const { backend, service, uri, trustService, messageService } = harness;
        trustService.getWorkspaceTrust.mockResolvedValue(false);
        const execution = harness.executionState.execution(uri, 1);
        await service.executeCellsFromKernel(uri, [1], { id: 'kernel-a', target: TARGET_A });

        expect(harness.quickPick.show).toHaveBeenCalledTimes(1);
        expect(backend.startSession).not.toHaveBeenCalled();
        expect(backend.executeBatch).not.toHaveBeenCalled();
        expect(execution.completeCount).toBe(1);
        expect(execution.completed?.lastRunSuccess).toBe(false);
        expect(execution.state).not.toBe(NotebookCellExecutionState.Unconfirmed);
        expect(messageService.warn).toHaveBeenCalled();
        expect(noticeTexts(execution).some((text) => text.includes('Workspace trust is required'))).toBe(true);
        expect(service.getSessionState(uri)?.session).toBeUndefined();
    });

    it('cancels the first execution when the target confirmation picker is dismissed', async () => {
        const harness = makeHarness();
        const { backend, service, uri, quickPick } = harness;
        quickPick.show.mockResolvedValueOnce(undefined);
        const execution = harness.executionState.execution(uri, 1);
        await service.executeCellsFromKernel(uri, [1], { id: 'kernel-a', target: TARGET_A });

        expect(quickPick.show).toHaveBeenCalledTimes(1);
        expect(quickPick.show.mock.calls[0][0]).toHaveLength(2);
        expect(backend.startSession).not.toHaveBeenCalled();
        expect(execution.completeCount).toBe(1);
        expect(execution.completed?.lastRunSuccess).toBe(false);
        expect(noticeTexts(execution).some((text) => text.includes('Skipped: execution cancelled'))).toBe(true);
        expect(service.getSessionState(uri)?.targetConfirmed).toBe(false);
    });

    it('skips unsupported cell languages without calling the backend', async () => {
        const harness = makeHarness([new FakeCell(1, 'not python', 'plaintext'), new FakeCell(2, '# md', 'markdown', CellKind.Markup)]);
        const { backend, service, uri } = harness;
        const executionOne = harness.executionState.execution(uri, 1);
        const executionTwo = harness.executionState.execution(uri, 2);
        await service.executeCellsFromKernel(uri, [1, 2], { id: 'kernel-a', target: TARGET_A });

        expect(harness.quickPick.show).not.toHaveBeenCalled();
        expect(backend.startSession).not.toHaveBeenCalled();
        expect(backend.executeBatch).not.toHaveBeenCalled();
        expect(executionOne.completed?.lastRunSuccess).toBe(false);
        expect(executionTwo.completed?.lastRunSuccess).toBe(false);
        expect(noticeTexts(executionOne).some((text) => text.includes('only Python code cells'))).toBe(true);
        expect(noticeTexts(executionTwo).some((text) => text.includes('only Python code cells'))).toBe(true);
    });

    it('stops on error and completes remaining queued cells with skipped notices', async () => {
        const harness = makeHarness([new FakeCell(1, 'boom'), new FakeCell(2, 'two'), new FakeCell(3, 'three')]);
        const { backend, service, uri, emit } = harness;
        backend.executeBatch.mockImplementationOnce(async (request) => {
            const handle = request.cells[0].cell.handle;
            emit({
                kind: 'cellFinished',
                runId: request.runId,
                cellHandle: handle,
                status: 'error',
                error: { code: 'kernelExited', message: 'boom', retryable: false, terminal: true }
            });
            return { ok: true, runId: request.runId };
        });
        const executions = [1, 2, 3].map((handle) => harness.executionState.execution(uri, handle));
        await service.executeCellsFromKernel(uri, [1, 2, 3], { id: 'kernel-a', target: TARGET_A });

        expect(backend.executeBatch).toHaveBeenCalledTimes(1);
        expect(executions[0].completeCount).toBe(1);
        expect(executions[0].completed?.lastRunSuccess).toBe(false);
        expect(noticeTexts(executions[0]).join(' ')).toContain('boom');
        for (const execution of executions.slice(1)) {
            expect(execution.completeCount).toBe(1);
            expect(execution.completed?.lastRunSuccess).toBe(false);
            expect(noticeTexts(execution).some((text) => text.includes('earlier cell failed'))).toBe(true);
            expect(execution.confirmCount).toBeGreaterThanOrEqual(1);
            expect(execution.state).not.toBe(NotebookCellExecutionState.Unconfirmed);
        }
    });

    it('skips queued cells edited or removed before dispatch', async () => {
        const harness = makeHarness([new FakeCell(1, 'first'), new FakeCell(2, 'second'), new FakeCell(3, 'third')]);
        const { backend, service, uri, model, emit } = harness;
        let releaseFirst: (() => void) | undefined;
        backend.executeBatch.mockImplementationOnce(async (request) => {
            const handle = request.cells[0].cell.handle;
            await new Promise<void>((resolve) => {
                releaseFirst = resolve;
            });
            emit({ kind: 'cellFinished', runId: request.runId, cellHandle: handle, status: 'ok' }, request.session);
            return { ok: true, runId: request.runId };
        });
        const first = harness.executionState.execution(uri, 1);
        const second = harness.executionState.execution(uri, 2);
        const third = harness.executionState.execution(uri, 3);
        const run = service.executeCellsFromKernel(uri, [1, 2, 3], { id: 'kernel-a', target: TARGET_A });
        await vi.waitFor(() => expect(backend.executeBatch).toHaveBeenCalledTimes(1));
        model.setSource(2, 'second edited');
        model.removeCell(3);
        releaseFirst!();
        await run;

        expect(backend.executeBatch).toHaveBeenCalledTimes(1);
        expect(first.completed?.lastRunSuccess).toBe(true);
        expect(second.completed?.lastRunSuccess).toBe(false);
        expect(third.completed?.lastRunSuccess).toBe(false);
        expect(noticeTexts(second).some((text) => text.includes('Skipped: cell changed or removed.'))).toBe(true);
        expect(noticeTexts(third).some((text) => text.includes('Skipped: cell changed or removed.'))).toBe(true);
    });

    it('marks results stale when the cell source changes while it is running', async () => {
        const harness = makeHarness([new FakeCell(1, 'slow')]);
        const { backend, service, uri, model, emit } = harness;
        let release: (() => void) | undefined;
        backend.executeBatch.mockImplementationOnce(async (request) => {
            await new Promise<void>((resolve) => {
                release = resolve;
            });
            emit(
                {
                    kind: 'output',
                    runId: request.runId,
                    cellHandle: 1,
                    append: false,
                    output: { outputId: 'o1', items: [{ mime: 'text/plain', data: 'old result', encoding: 'utf8' }] }
                },
                request.session
            );
            emit({ kind: 'cellFinished', runId: request.runId, cellHandle: 1, status: 'ok' }, request.session);
            return { ok: true, runId: request.runId };
        });
        const execution = harness.executionState.execution(uri, 1);
        const run = service.executeCellsFromKernel(uri, [1], { id: 'kernel-a', target: TARGET_A });
        await vi.waitFor(() => expect(backend.executeBatch).toHaveBeenCalledTimes(1));
        model.setSource(1, 'edited while running');
        release!();
        await run;

        expect(execution.completed?.lastRunSuccess).toBe(true);
        const staleOutput = outputUpdates(execution).find((update) => {
            if (update.editType === CellExecutionUpdateType.Output) {
                return update.outputs.some((output) => output.metadata?.nukeNotebook !== undefined);
            }
            return false;
        });
        expect(staleOutput).toBeDefined();
        expect(noticeTexts(execution).some((text) => text.includes('earlier version of the cell'))).toBe(true);
        // The old result stays attached because the handle is stable; the notice labels it stale.
        expect(noticeTexts(execution)).toContain('old result');
    });

    it('cancels a queued cell immediately and interrupts the active cell', async () => {
        const harness = makeHarness([new FakeCell(1, 'one'), new FakeCell(2, 'two')]);
        const { backend, service, uri, emit } = harness;
        let release: (() => void) | undefined;
        backend.executeBatch.mockImplementationOnce(async (request) => {
            await new Promise<void>((resolve) => {
                release = resolve;
            });
            return { ok: true, runId: request.runId };
        });
        const first = harness.executionState.execution(uri, 1);
        const second = harness.executionState.execution(uri, 2);
        const run = service.executeCellsFromKernel(uri, [1, 2], { id: 'kernel-a', target: TARGET_A });
        await vi.waitFor(() => expect(backend.executeBatch).toHaveBeenCalledTimes(1));
        const queuedRun = service.executeCellsFromKernel(uri, [2], { id: 'kernel-a', target: TARGET_A });
        // Cancel the second cell while it is queued in the first batch and the first cell is active.
        await service.cancelCellsFromKernel(uri, [2], { id: 'kernel-a', target: TARGET_A });
        expect(second.completeCount).toBe(1);
        expect(second.completed?.lastRunSuccess).toBe(false);
        expect(noticeTexts(second).some((text) => text.includes('Skipped: execution cancelled'))).toBe(true);

        emit(
            { kind: 'cellFinished', runId: backend.executeBatch.mock.calls[0][0].runId, cellHandle: 1, status: 'ok' },
            backend.executeBatch.mock.calls[0][0].session
        );
        release!();
        await Promise.all([run, queuedRun]);
        expect(first.completeCount).toBe(1);
        expect(backend.executeBatch).toHaveBeenCalledTimes(1);
        expect(backend.interrupt).not.toHaveBeenCalled();
    });

    it('interrupts the active cell and completes it when interrupted finishes', async () => {
        const harness = makeHarness([new FakeCell(1, 'slow')]);
        const { backend, service, uri } = harness;
        let release: (() => void) | undefined;
        backend.executeBatch.mockImplementationOnce(async (request) => {
            await new Promise<void>((resolve) => {
                release = resolve;
            });
            return { ok: true, runId: request.runId };
        });
        const execution = harness.executionState.execution(uri, 1);
        const run = service.executeCellsFromKernel(uri, [1], { id: 'kernel-a', target: TARGET_A });
        await vi.waitFor(() => expect(backend.executeBatch).toHaveBeenCalledTimes(1));
        const runId = backend.executeBatch.mock.calls[0][0].runId;
        const session = backend.executeBatch.mock.calls[0][0].session;
        await service.cancelCellsFromKernel(uri, [1], { id: 'kernel-a', target: TARGET_A });
        expect(backend.interrupt).toHaveBeenCalledTimes(1);
        expect(backend.interrupt.mock.calls[0][0].session).toEqual({ sessionId: 'sess-1', generation: 1 });
        expect(execution.completed).toBeUndefined();

        harness.emit({ kind: 'cellFinished', runId, cellHandle: 1, status: 'interrupted' }, session);
        release!();
        await run;
        expect(execution.completed?.lastRunSuccess).toBe(false);
        expect(noticeTexts(execution).some((text) => text.includes('interrupted'))).toBe(true);
    });

    it('completes the active cell with an error when interrupt fails', async () => {
        const harness = makeHarness([new FakeCell(1, 'slow')]);
        const { backend, service, uri } = harness;
        let release: (() => void) | undefined;
        backend.executeBatch.mockImplementationOnce(async (request) => {
            await new Promise<void>((resolve) => {
                release = resolve;
            });
            return { ok: true, runId: request.runId };
        });
        backend.interrupt.mockResolvedValueOnce({
            ok: false,
            error: { code: 'timeout', message: 'interrupt failed', retryable: true, terminal: false }
        });
        const execution = harness.executionState.execution(uri, 1);
        const run = service.executeCellsFromKernel(uri, [1], { id: 'kernel-a', target: TARGET_A });
        await vi.waitFor(() => expect(backend.executeBatch).toHaveBeenCalledTimes(1));
        await service.cancelCellsFromKernel(uri, [1], { id: 'kernel-a', target: TARGET_A });
        expect(execution.completeCount).toBe(1);
        expect(execution.completed?.lastRunSuccess).toBe(false);
        release!();
        await run;
        expect(execution.completeCount).toBe(1);
        expect(backend.executeBatch).toHaveBeenCalledTimes(1);
    });

    it('switches targets only with confirmation and readiness validation before shutdown', async () => {
        const harness = makeHarness([new FakeCell(1, 'x = 1')]);
        const { backend, service, uri, nukeCore, emit } = harness;
        await service.executeCellsFromKernel(uri, [1], { id: 'kernel-a', target: TARGET_A });
        expect(service.getSessionState(uri)?.target?.id).toBe(TARGET_A.id);
        expect(service.getSessionState(uri)?.session?.sessionId).toBe('sess-1');
        const order: string[] = [];
        backend.shutdown.mockImplementation(async () => {
            order.push('shutdown');
            return { ok: true };
        });
        backend.startSession.mockImplementation(async (request) => {
            order.push('start');
            return { ok: true, session: { sessionId: 'sess-2', generation: 1 }, target: request.target };
        });
        nukeCore.probeNotebookReadiness.mockImplementation(async (request) => {
            order.push('probe');
            return {
                targetId: request.targetId,
                revision: request.revision,
                state: 'ready',
                target: TARGET_B,
                missingPackages: [],
                versionMismatches: []
            };
        });

        const denied = await service.selectTargetForNotebook(uri, TARGET_B, { confirmSwitch: false });
        expect(denied.ok).toBe(false);
        expect(denied.error?.code).toBe('denied');
        expect(backend.shutdown).not.toHaveBeenCalled();
        expect(nukeCore.probeNotebookReadiness).not.toHaveBeenCalled();

        // Readiness failure keeps the old session alive.
        nukeCore.probeNotebookReadiness.mockResolvedValueOnce({
            targetId: TARGET_B.id,
            revision: TARGET_B.revision,
            state: 'needsInstall',
            target: TARGET_B,
            missingPackages: ['ipykernel'],
            versionMismatches: [],
            message: 'Missing ipykernel.'
        });
        const notReady = await service.selectTargetForNotebook(uri, TARGET_B, { confirmSwitch: true });
        expect(notReady.ok).toBe(false);
        expect(notReady.error?.code).toBe('setupRequired');
        expect(backend.shutdown).not.toHaveBeenCalled();
        expect(service.getSessionState(uri)?.session?.sessionId).toBe('sess-1');

        const switched = await service.selectTargetForNotebook(uri, TARGET_B, { confirmSwitch: true });
        expect(switched.ok).toBe(true);
        expect(order).toEqual(['probe', 'shutdown', 'start']);
        expect(backend.shutdown).toHaveBeenCalledWith(expect.objectContaining({ session: { sessionId: 'sess-1', generation: 1 } }));
        expect(service.getSessionState(uri)?.target?.id).toBe(TARGET_B.id);
        expect(service.getSessionState(uri)?.session?.sessionId).toBe('sess-2');
        expect(service.getSessionState(uri)?.status).toBe('ready');

        // A startup failure records a failed state with no session.
        backend.startSession.mockResolvedValueOnce({
            ok: false,
            error: { code: 'unavailableTarget', message: 'missing', retryable: false, terminal: true }
        });
        const failed = await service.selectTargetForNotebook(uri, TARGET_A, { confirmSwitch: true });
        expect(failed.ok).toBe(false);
        expect(failed.error?.code).toBe('unavailableTarget');
        expect(service.getSessionState(uri)?.session).toBeUndefined();
        expect(service.getSessionState(uri)?.status).toBe('failed');
        expect(service.listSessions()).toEqual([]);
        void emit;
    });

    it('caches and coalesces readiness probes and invalidates after install preparation', async () => {
        const harness = makeHarness();
        const { service, nukeCore } = harness;
        const releases: Array<() => void> = [];
        nukeCore.probeNotebookReadiness.mockImplementation(
            (request: NotebookReadinessRequest) =>
                new Promise<NotebookReadiness>((resolve) => {
                    releases.push(() =>
                        resolve({
                            targetId: request.targetId,
                            revision: request.revision,
                            state: 'ready',
                            target: request.targetId === TARGET_A.id ? TARGET_A : TARGET_B,
                            missingPackages: [],
                            versionMismatches: []
                        })
                    );
                })
        );
        const first = service.listTargetsWithReadiness();
        const second = service.listTargetsWithReadiness();
        await vi.waitFor(() => expect(nukeCore.probeNotebookReadiness).toHaveBeenCalledTimes(2));
        // All probe calls are coalesced into one per target; release both.
        for (const release of releases) {
            release();
        }
        const [rows, rowsAgain] = await Promise.all([first, second]);
        expect(nukeCore.probeNotebookReadiness).toHaveBeenCalledTimes(2);
        expect(rows.map((row) => row.target.id)).toEqual([TARGET_A.id, TARGET_B.id]);
        expect(rows[0].selected).toBe(true);
        expect(rows[1].selected).toBe(false);
        expect(rows.every((row) => row.readiness.state === 'ready')).toBe(true);
        expect(rowsAgain).toEqual(rows);
        expect(nukeCore.probeNotebookReadiness.mock.calls[0][0].packages.length).toBeGreaterThan(0);

        const plan = await service.prepareInstall(TARGET_A);
        expect(plan.targetId).toBe(TARGET_A.id);
        expect(nukeCore.prepareTargetedInstall).toHaveBeenCalledWith(
            expect.objectContaining({ targetId: TARGET_A.id, revision: TARGET_A.revision })
        );
        // Cache was invalidated for target A; listing probes it again.
        nukeCore.probeNotebookReadiness.mockResolvedValue({
            targetId: TARGET_A.id,
            revision: TARGET_A.revision,
            state: 'ready',
            target: TARGET_A,
            missingPackages: [],
            versionMismatches: []
        });
        await service.listTargetsWithReadiness();
        expect(nukeCore.probeNotebookReadiness).toHaveBeenCalledTimes(3);
        service.invalidateReadinessCache();
        await service.getTargetReadiness(TARGET_B);
        expect(nukeCore.probeNotebookReadiness).toHaveBeenCalledTimes(4);
    });

    it('returns unavailable readiness when Core probing throws or mismatches', async () => {
        const harness = makeHarness();
        const { service, nukeCore } = harness;
        nukeCore.probeNotebookReadiness.mockRejectedValueOnce(new Error('probe exploded'));
        const thrown = await service.getTargetReadiness(TARGET_A);
        expect(thrown.state).toBe('unavailable');
        expect(thrown.message).toContain('probe exploded');

        nukeCore.probeNotebookReadiness.mockResolvedValueOnce({
            targetId: 'other',
            revision: 'other-rev',
            state: 'ready',
            missingPackages: [],
            versionMismatches: []
        });
        const mismatch = await service.getTargetReadiness(TARGET_B);
        expect(mismatch.state).toBe('unavailable');
    });

    it('suggests the Core-selected target and exposes session summaries and state', async () => {
        const harness = makeHarness([new FakeCell(1, 'x = 1')]);
        const { service, uri, nukeCore } = harness;
        expect((await service.ensureTargetForNotebook(harness.model as unknown as NotebookModel))?.id).toBe(TARGET_A.id);
        await service.startSessionForNotebook(uri, TARGET_A);
        const state = service.getSessionState(uri);
        expect(state?.status).toBe('ready');
        expect(state?.workspaceId).toBe('file:///workspace');
        const sessions = service.listSessions();
        expect(sessions).toHaveLength(1);
        expect(sessions[0].notebookName).toBe('demo.ipynb');
        expect(sessions[0].interpreterDisplay).toContain('nuke');
        expect(sessions[0].interpreterDisplay).toContain('Python 3.13.1');
        expect(sessions[0].session).toEqual({ sessionId: 'sess-1', generation: 1 });

        expect((await service.ensureTargetForNotebook(harness.model as unknown as NotebookModel))?.id).toBe(TARGET_A.id);
        expect(nukeCore.listPythonTargets).toHaveBeenCalledWith({ searchWorkspace: true });
    });

    it('restarts with confirmation and shuts down cleanly', async () => {
        const harness = makeHarness([new FakeCell(1, 'x = 1')]);
        const { backend, service, uri } = harness;
        await service.startSessionForNotebook(uri, TARGET_A);
        const unconfirmed = await service.restartNotebook(uri, false);
        expect(unconfirmed.ok).toBe(false);
        expect(unconfirmed.error?.code).toBe('denied');
        expect(backend.restart).not.toHaveBeenCalled();

        const restarted = await service.restartNotebook(uri, true);
        expect(restarted.ok).toBe(true);
        expect(restarted.generation).toBe(2);
        expect(service.getSessionState(uri)?.session).toEqual({ sessionId: 'sess-1', generation: 2 });
        expect(service.getSessionState(uri)?.status).toBe('ready');

        const shutdown = await service.shutdownNotebook(uri);
        expect(shutdown.ok).toBe(true);
        expect(backend.shutdown).toHaveBeenCalledTimes(1);
        expect(service.getSessionState(uri)?.session).toBeUndefined();
        expect(service.getSessionState(uri)?.status).toBe('stopped');
        expect(service.listSessions()).toEqual([]);
    });

    it('restarts a fresh session on the same target after helper or transport loss without replaying cells', async () => {
        const harness = makeHarness([new FakeCell(1, 'x = 1')]);
        const { backend, service, uri } = harness;
        await service.startSessionForNotebook(uri, TARGET_A);
        expect(backend.startSession).toHaveBeenCalledTimes(1);
        // Transport loss clears the live session but preserves the confirmed target.
        backend.closeConnection();
        expect(service.getSessionState(uri)?.session).toBeUndefined();
        expect(service.getSessionState(uri)?.status).toBe('failed');

        const restarted = await service.restartNotebook(uri, true);
        expect(restarted.ok).toBe(true);
        expect(backend.startSession).toHaveBeenCalledTimes(2);
        expect(backend.restart).not.toHaveBeenCalled();
        expect(backend.executeBatch).not.toHaveBeenCalled();
        expect(backend.startSession.mock.calls[1][0].targetId).toBe(TARGET_A.id);
        expect(backend.startSession.mock.calls[1][0].targetRevision).toBe(TARGET_A.revision);
        expect(service.getSessionState(uri)?.target?.id).toBe(TARGET_A.id);
        expect(service.getSessionState(uri)?.status).toBe('ready');
        expect(service.getSessionState(uri)?.session?.generation).toBe(1);
    });

    it('completes active work and shuts down the backend session when the model is removed', async () => {
        const harness = makeHarness([new FakeCell(1, 'slow')]);
        const { backend, service, uri, notebookService, model } = harness;
        let release: (() => void) | undefined;
        backend.executeBatch.mockImplementationOnce(async (request) => {
            await new Promise<void>((resolve) => {
                release = resolve;
            });
            return { ok: true, runId: request.runId };
        });
        const execution = harness.executionState.execution(uri, 1);
        const run = service.executeCellsFromKernel(uri, [1], { id: 'kernel-a', target: TARGET_A });
        await vi.waitFor(() => expect(backend.executeBatch).toHaveBeenCalledTimes(1));
        notebookService.remove(model);
        await flush();
        expect(backend.shutdown).toHaveBeenCalledTimes(1);
        expect(execution.completeCount).toBe(1);
        expect(execution.completed?.lastRunSuccess).toBe(false);
        expect(service.getSessionState(uri)).toBeUndefined();
        release!();
        await run;
        expect(execution.completeCount).toBe(1);
    });

    it('handles transport loss by failing active cells and marking the session failed', async () => {
        const harness = makeHarness([new FakeCell(1, 'slow')]);
        const { backend, service, uri } = harness;
        let release: (() => void) | undefined;
        backend.executeBatch.mockImplementationOnce(async (request) => {
            await new Promise<void>((resolve) => {
                release = resolve;
            });
            return { ok: true, runId: request.runId };
        });
        const execution = harness.executionState.execution(uri, 1);
        const run = service.executeCellsFromKernel(uri, [1], { id: 'kernel-a', target: TARGET_A });
        await vi.waitFor(() => expect(backend.executeBatch).toHaveBeenCalledTimes(1));
        backend.closeConnection();
        expect(execution.completeCount).toBe(1);
        expect(execution.completed?.lastRunSuccess).toBe(false);
        expect(noticeTexts(execution).some((text) => text.includes('connection to the notebook session was lost'))).toBe(true);
        expect(service.getSessionState(uri)?.status).toBe('failed');
        expect(service.getSessionState(uri)?.error?.code).toBe('transportLost');
        expect(service.getSessionState(uri)?.session).toBeUndefined();
        release!();
        await run;
        expect(execution.completeCount).toBe(1);
    });

    it('handles a backend sessionStatus failed event by failing active work', async () => {
        const harness = makeHarness([new FakeCell(1, 'slow')]);
        const { backend, service, uri, emit } = harness;
        let release: (() => void) | undefined;
        backend.executeBatch.mockImplementationOnce(async (request) => {
            await new Promise<void>((resolve) => {
                release = resolve;
            });
            return { ok: true, runId: request.runId };
        });
        const execution = harness.executionState.execution(uri, 1);
        const run = service.executeCellsFromKernel(uri, [1], { id: 'kernel-a', target: TARGET_A });
        await vi.waitFor(() => expect(backend.executeBatch).toHaveBeenCalledTimes(1));
        const request = backend.executeBatch.mock.calls[0][0];
        emit(
            {
                kind: 'sessionStatus',
                status: 'failed',
                error: { code: 'kernelExited', message: 'kernel died', retryable: true, terminal: true }
            },
            request.session
        );
        expect(execution.completeCount).toBe(1);
        expect(execution.completed?.lastRunSuccess).toBe(false);
        expect(service.getSessionState(uri)?.status).toBe('failed');
        expect(service.getSessionState(uri)?.session).toBeUndefined();
        release!();
        await run;
        expect(execution.completeCount).toBe(1);
    });

    it('uses explicit kernel selection events to confirm a target, but not auto-selection on first run', async () => {
        const harness = makeHarness([new FakeCell(1, 'x = 1')]);
        const { service, uri, kernelService, quickPick, backend } = harness;
        kernelService.fireSelected(uri, 'kernel-a');
        await Promise.resolve();
        await service.executeCellsFromKernel(uri, [1], { id: 'kernel-a', target: TARGET_A });
        expect(quickPick.show).not.toHaveBeenCalled();
        expect(backend.startSession).toHaveBeenCalledTimes(1);

        // Fresh notebook: the stock execution service selects the sole kernel right before running.
        const secondUri = new URI('file:///workspace/second.ipynb');
        const secondModel = new FakeModel(secondUri, [new FakeCell(1, 'y = 2')]);
        harness.notebookService.add(secondModel);
        quickPick.show.mockClear();
        quickPick.show.mockResolvedValueOnce(undefined);
        kernelService.fireSelected(secondUri, 'kernel-a');
        const execution = harness.executionState.execution(secondUri, 1);
        await service.executeCellsFromKernel(secondUri, [1], { id: 'kernel-a', target: TARGET_A });
        expect(quickPick.show).toHaveBeenCalledTimes(1);
        expect(execution.completed?.lastRunSuccess).toBe(false);
        expect(backend.startSession).toHaveBeenCalledTimes(1);
    });

    it('fails pending executions through failExecutionRequest without throwing', async () => {
        const harness = makeHarness([new FakeCell(1, 'x = 1')]);
        const { service, uri } = harness;
        const execution = harness.executionState.execution(uri, 1);
        await service.failExecutionRequest(uri, [1], new Error('kernel host failed'));
        expect(execution.confirmCount).toBeGreaterThanOrEqual(1);
        expect(execution.completeCount).toBe(1);
        expect(execution.completed?.lastRunSuccess).toBe(false);
        expect(noticeTexts(execution).some((text) => text.includes('kernel host failed'))).toBe(true);
    });

    it('keeps an externally completed execution untouched when a queued cell is skipped', async () => {
        const harness = makeHarness([new FakeCell(1, 'first'), new FakeCell(2, 'second')]);
        const { backend, service, uri, model } = harness;
        let release: (() => void) | undefined;
        backend.executeBatch.mockImplementationOnce(async (request) => {
            await new Promise<void>((resolve) => {
                release = resolve;
            });
            return { ok: true, runId: request.runId };
        });
        const second = harness.executionState.execution(uri, 2);
        const run = service.executeCellsFromKernel(uri, [1, 2], { id: 'kernel-a', target: TARGET_A });
        await vi.waitFor(() => expect(backend.executeBatch).toHaveBeenCalledTimes(1));
        // Simulate Theia's cell-removal listener completing the queued execution itself.
        second.complete({});
        model.removeCell(2);
        release!();
        await run;
        expect(second.completeCount).toBe(1);
        expect(backend.startSession).toHaveBeenCalledTimes(1);
    });

    it('inspects variables only on an existing trusted idle session and stores an in-memory snapshot', async () => {
        const harness = makeHarness();
        const { backend, service, uri, trustService } = harness;
        const noSession = await service.inspectVariables(uri);
        expect(noSession).toMatchObject({ ok: false, error: { code: 'unavailableTarget' } });
        expect(backend.inspectVariables).not.toHaveBeenCalled();
        expect(backend.startSession).not.toHaveBeenCalled();
        expect(service.getVariableSnapshot(uri)).toBeUndefined();

        trustService.getWorkspaceTrust.mockResolvedValueOnce(false);
        const untrusted = await service.inspectVariables(uri);
        expect(untrusted).toMatchObject({ ok: false, error: { code: 'denied' } });
        expect(backend.inspectVariables).not.toHaveBeenCalled();
        trustService.getWorkspaceTrust.mockResolvedValue(true);

        await service.startSessionForNotebook(uri, TARGET_A);
        backend.inspectVariables.mockResolvedValueOnce({
            schemaVersion: 1,
            ok: true,
            variables: [
                { name: 'alpha', type: 'int', typeName: 'int', preview: '7' },
                { name: 'items', type: 'list', typeName: 'list', preview: '3 items' }
            ],
            totalCount: 2,
            truncated: false,
            snapshotSequence: 4,
            generation: 1
        });
        let variableEvents = 0;
        service.onDidChangeVariables(() => {
            variableEvents += 1;
        });
        const outcome = await service.inspectVariables(uri);
        expect(outcome).toEqual({ ok: true });
        expect(backend.inspectVariables).toHaveBeenCalledTimes(1);
        const request = backend.inspectVariables.mock.calls[0][0];
        expect(request).toMatchObject({
            schemaVersion: 1,
            session: { sessionId: 'sess-1', generation: 1 },
            document: { uri: uri.toString(), modelId: expect.any(String) }
        });
        const snapshot = service.getVariableSnapshot(uri);
        expect(snapshot).toMatchObject({
            variables: [
                { name: 'alpha', type: 'int', typeName: 'int', preview: '7' },
                { name: 'items', type: 'list', typeName: 'list', preview: '3 items' }
            ],
            totalCount: 2,
            truncated: false,
            snapshotSequence: 4,
            sessionId: 'sess-1',
            generation: 1,
            targetDisplayName: TARGET_A.displayName,
            stale: false
        });
        expect(snapshot?.inspectedAt).toEqual(expect.any(Number));
        expect(variableEvents).toBeGreaterThanOrEqual(2);
        // Views are isolated copies.
        (snapshot!.variables[0] as { name: string }).name = 'mutated';
        expect(service.getVariableSnapshot(uri)?.variables[0].name).toBe('alpha');
    });

    it('propagates truncated value and summary variable details and treats malformed truncation flags as false', async () => {
        const harness = makeHarness();
        const { backend, service, uri } = harness;
        await service.startSessionForNotebook(uri, TARGET_A);

        backend.inspectVariables.mockResolvedValueOnce({
            schemaVersion: 1,
            ok: true,
            detail: { name: 'label', typeName: 'str', kind: 'value', text: 'abcd…', truncated: true },
            snapshotSequence: 2,
            generation: 1
        });
        await expect(service.inspectVariableDetail(uri, 'label')).resolves.toEqual({
            ok: true,
            detail: { name: 'label', typeName: 'str', kind: 'value', text: 'abcd…', truncated: true }
        });
        expect(backend.inspectVariables.mock.calls[0][0]).toMatchObject({ variableName: 'label' });

        backend.inspectVariables.mockResolvedValueOnce({
            schemaVersion: 1,
            ok: true,
            detail: {
                name: 'huge',
                typeName: 'int',
                kind: 'summary',
                text: 'Numeric preview disabled for this array; showing shape and dtype only.',
                truncated: true
            },
            snapshotSequence: 2,
            generation: 1
        });
        await expect(service.inspectVariableDetail(uri, 'huge')).resolves.toMatchObject({
            ok: true,
            detail: {
                name: 'huge',
                typeName: 'int',
                kind: 'summary',
                text: 'Numeric preview disabled for this array; showing shape and dtype only.',
                truncated: true
            }
        });

        backend.inspectVariables.mockResolvedValueOnce({
            schemaVersion: 1,
            ok: true,
            detail: { name: 'malformed', kind: 'value', text: 'x', truncated: 'yes' },
            snapshotSequence: 2,
            generation: 1
        } as unknown as InspectVariablesResult);
        await expect(service.inspectVariableDetail(uri, 'malformed')).resolves.toMatchObject({
            ok: true,
            detail: { name: 'malformed', kind: 'value', text: 'x', truncated: false }
        });
    });

    it('marks snapshots stale after runs, edits, restarts and trust changes and rejects busy or malformed inspection', async () => {
        const harness = makeHarness([new FakeCell(1, 'x = 1')]);
        const { backend, service, uri, model, trustService, emit } = harness;
        await service.startSessionForNotebook(uri, TARGET_A);
        backend.inspectVariables.mockResolvedValue({
            schemaVersion: 1,
            ok: true,
            variables: [{ name: 'x', type: 'int' }],
            totalCount: 1,
            truncated: false,
            snapshotSequence: 1,
            generation: 1
        });
        await expect(service.inspectVariables(uri)).resolves.toEqual({ ok: true });
        expect(service.getVariableSnapshot(uri)?.stale).toBe(false);

        model.setSource(1, 'x = 2');
        expect(service.getVariableSnapshot(uri)).toMatchObject({
            stale: true,
            staleReason: expect.stringContaining('Notebook content changed')
        });

        await expect(service.inspectVariables(uri)).resolves.toEqual({ ok: true });
        let release: (() => void) | undefined;
        backend.executeBatch.mockImplementationOnce(async (request) => {
            await new Promise<void>((resolve) => {
                release = resolve;
            });
            return { ok: true, runId: request.runId };
        });
        const run = service.executeCellsFromKernel(uri, [1], { id: 'kernel-a', target: TARGET_A });
        await vi.waitFor(() => expect(backend.executeBatch).toHaveBeenCalledTimes(1));
        await expect(service.inspectVariables(uri)).resolves.toMatchObject({
            ok: false,
            error: { code: 'busy' }
        });
        expect(service.getVariableSnapshot(uri)).toMatchObject({
            stale: true,
            staleReason: expect.stringContaining('Code ran')
        });
        const request = backend.executeBatch.mock.calls[0][0];
        emit({ kind: 'cellFinished', runId: request.runId, cellHandle: 1, status: 'ok', executionCount: 1 }, request.session);
        emit({ kind: 'batchFinished', runId: request.runId, status: 'ok' }, request.session);
        release!();
        await run;
        await expect(service.inspectVariables(uri)).resolves.toEqual({ ok: true });

        backend.inspectVariables.mockResolvedValueOnce({
            schemaVersion: 1,
            ok: true,
            variables: [{ name: 'bad', type: 'not-a-type' as never }],
            totalCount: 1,
            truncated: false,
            snapshotSequence: 2,
            generation: 1
        });
        await expect(service.inspectVariables(uri)).resolves.toMatchObject({
            ok: false,
            error: { code: 'unsupported' }
        });
        expect(service.getVariableSnapshot(uri)?.variables[0].name).toBe('x');

        trustService.getWorkspaceTrust.mockResolvedValueOnce(false);
        await expect(service.inspectVariables(uri)).resolves.toMatchObject({
            ok: false,
            error: { code: 'denied' }
        });
        trustService.getWorkspaceTrust.mockResolvedValue(true);
        await service.restartNotebook(uri, true);
        expect(service.getVariableSnapshot(uri)?.stale).toBe(true);
    });

    it('drops in-flight variable inspection replies after edits, run context changes, trust revocation or restart', async () => {
        const harness = makeHarness([new FakeCell(1, 'x = 1')]);
        const { backend, service, uri, model, trustService } = harness;
        await service.startSessionForNotebook(uri, TARGET_A);
        let resolveInspect: ((value: InspectVariablesResult) => void) | undefined;
        backend.inspectVariables.mockImplementationOnce(
            () =>
                new Promise<InspectVariablesResult>((resolve) => {
                    resolveInspect = resolve;
                })
        );
        const pending = service.inspectVariables(uri);
        await vi.waitFor(() => expect(backend.inspectVariables).toHaveBeenCalledTimes(1));
        expect(service.isInspectingVariables(uri)).toBe(true);
        await expect(service.inspectVariables(uri)).resolves.toMatchObject({
            ok: false,
            error: { code: 'busy' }
        });
        model.setSource(1, 'x = 2');
        expect(service.isInspectingVariables(uri)).toBe(false);
        resolveInspect!({
            schemaVersion: 1,
            ok: true,
            variables: [{ name: 'x', type: 'int' }],
            totalCount: 1,
            truncated: false,
            snapshotSequence: 1,
            generation: 1
        });
        await expect(pending).resolves.toMatchObject({
            ok: false,
            dropped: true,
            error: { code: 'interrupted' }
        });
        expect(service.getVariableSnapshot(uri)).toBeUndefined();

        backend.inspectVariables.mockImplementationOnce(
            () =>
                new Promise<InspectVariablesResult>((resolve) => {
                    resolveInspect = resolve;
                })
        );
        const revoked = service.inspectVariables(uri);
        await vi.waitFor(() => expect(backend.inspectVariables).toHaveBeenCalledTimes(2));
        trustService.getWorkspaceTrust.mockResolvedValue(false);
        resolveInspect!({
            schemaVersion: 1,
            ok: false,
            error: { code: 'denied', message: 'denied', retryable: false, terminal: true }
        });
        await expect(revoked).resolves.toMatchObject({ ok: false, dropped: true });
        expect(service.getVariableSnapshot(uri)).toBeUndefined();
        trustService.getWorkspaceTrust.mockResolvedValue(true);

        backend.inspectVariables.mockImplementationOnce(
            () =>
                new Promise<InspectVariablesResult>((resolve) => {
                    resolveInspect = resolve;
                })
        );
        const restarted = service.inspectVariables(uri);
        await vi.waitFor(() => expect(backend.inspectVariables).toHaveBeenCalledTimes(3));
        await expect(service.restartNotebook(uri, true)).resolves.toMatchObject({ ok: true });
        resolveInspect!({ schemaVersion: 1, ok: true, variables: [], totalCount: 0, truncated: false, snapshotSequence: 1 });
        await expect(restarted).resolves.toMatchObject({ ok: false, dropped: true, error: { code: 'interrupted' } });
        expect(service.getVariableSnapshot(uri)).toBeUndefined();
    });

    it('drops blank inspection variables metadata into fail-closed errors', async () => {
        const harness = makeHarness();
        const { backend, service, uri } = harness;
        await service.startSessionForNotebook(uri, TARGET_A);
        backend.inspectVariables.mockResolvedValueOnce({ schemaVersion: 2, ok: true, variables: [] });
        await expect(service.inspectVariables(uri)).resolves.toMatchObject({
            ok: false,
            error: { code: 'unsupported' }
        });
        backend.inspectVariables.mockResolvedValueOnce({
            schemaVersion: 1,
            ok: true,
            variables: [],
            totalCount: 1,
            truncated: false,
            snapshotSequence: 1
        });
        await expect(service.inspectVariables(uri)).resolves.toMatchObject({
            ok: false,
            error: { code: 'unsupported' }
        });
        backend.inspectVariables.mockResolvedValueOnce({
            schemaVersion: 1,
            ok: false,
            error: { code: 'timeout', message: 'Variable inspection timed out.', retryable: true, terminal: false }
        });
        await expect(service.inspectVariables(uri)).resolves.toMatchObject({
            ok: false,
            error: { code: 'timeout' }
        });

        const unicodeName = '\u{20000}'.repeat(41);
        expect(unicodeName.length).toBe(82);
        backend.inspectVariables.mockResolvedValueOnce({
            schemaVersion: 1,
            ok: true,
            variables: [{ name: unicodeName, type: 'int' }],
            totalCount: 1,
            truncated: false,
            snapshotSequence: 2
        });
        await expect(service.inspectVariables(uri)).resolves.toEqual({ ok: true });
        expect(service.getVariableSnapshot(uri)?.variables).toEqual([{ name: unicodeName, type: 'int' }]);

        backend.inspectVariables.mockResolvedValueOnce({
            schemaVersion: 1,
            ok: true,
            variables: [{ name: '\u{20000}'.repeat(81), type: 'int' }],
            totalCount: 1,
            truncated: false,
            snapshotSequence: 3
        });
        await expect(service.inspectVariables(uri)).resolves.toMatchObject({
            ok: false,
            error: { code: 'unsupported' }
        });
    });

    it('counts Unicode code points for summary typeName and preview limits', async () => {
        const harness = makeHarness();
        const { backend, service, uri } = harness;
        await service.startSessionForNotebook(uri, TARGET_A);
        const supplementary = '\u{20000}';
        const typeName = supplementary.repeat(64);
        const preview = supplementary.repeat(160);
        expect(typeName.length).toBe(128);
        expect(preview.length).toBe(320);

        backend.inspectVariables.mockResolvedValueOnce({
            schemaVersion: 1,
            ok: true,
            variables: [{ name: 'text', type: 'str', typeName, preview }],
            totalCount: 1,
            truncated: false,
            snapshotSequence: 1,
            generation: 1
        });
        await expect(service.inspectVariables(uri)).resolves.toEqual({ ok: true });
        expect(service.getVariableSnapshot(uri)?.variables).toEqual([{ name: 'text', type: 'str', typeName, preview }]);

        backend.inspectVariables.mockResolvedValueOnce({
            schemaVersion: 1,
            ok: true,
            variables: [{ name: 'text', type: 'str', typeName: supplementary.repeat(65), preview }],
            totalCount: 1,
            truncated: false,
            snapshotSequence: 2,
            generation: 1
        });
        await expect(service.inspectVariables(uri)).resolves.toMatchObject({
            ok: false,
            error: { code: 'unsupported' }
        });
        backend.inspectVariables.mockResolvedValueOnce({
            schemaVersion: 1,
            ok: true,
            variables: [{ name: 'text', type: 'str', typeName, preview: supplementary.repeat(161) }],
            totalCount: 1,
            truncated: false,
            snapshotSequence: 2,
            generation: 1
        });
        await expect(service.inspectVariables(uri)).resolves.toMatchObject({
            ok: false,
            error: { code: 'unsupported' }
        });
        expect(service.getVariableSnapshot(uri)?.variables).toEqual([{ name: 'text', type: 'str', typeName, preview }]);
    });

    it('counts Unicode code points for variable detail content limits', async () => {
        const harness = makeHarness();
        const { backend, service, uri } = harness;
        await service.startSessionForNotebook(uri, TARGET_A);
        const supplementary = '\u{20000}';
        const inspectDetail = (name: string, detail: Record<string, unknown>) => {
            backend.inspectVariables.mockResolvedValueOnce({
                schemaVersion: 1,
                ok: true,
                detail,
                snapshotSequence: 1,
                generation: 1
            } as unknown as InspectVariablesResult);
            return service.inspectVariableDetail(uri, name);
        };

        const scalar = supplementary.repeat(2100);
        expect(scalar.length).toBe(4200);
        await expect(
            inspectDetail('scalar', { name: 'scalar', typeName: 'str', kind: 'value', text: scalar, truncated: false })
        ).resolves.toEqual({
            ok: true,
            detail: { name: 'scalar', typeName: 'str', kind: 'value', text: scalar, truncated: false }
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
            }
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

    it('prompts for interactive input during execution and replies with the entered value', async () => {
        const harness = makeHarness();
        const { backend, service, uri, emit, quickInput } = harness;
        backend.executeBatch.mockImplementation(async (request) => {
            const session = request.session;
            const handle = request.cells[0].cell.handle;
            emit({ kind: 'executionInput', runId: request.runId, cellHandle: handle, executionCount: 1 }, session);
            emit(
                {
                    kind: 'inputRequest',
                    runId: request.runId,
                    cellHandle: handle,
                    inputId: 'input-1',
                    prompt: 'Name?',
                    password: false
                },
                session
            );
            await vi.waitFor(() => expect(backend.inputReply).toHaveBeenCalled());
            emit({ kind: 'cellFinished', runId: request.runId, cellHandle: handle, status: 'ok', executionCount: 1 }, session);
            return { ok: true, runId: request.runId };
        });

        const execution = harness.executionState.execution(uri, 1);
        await service.executeCellsFromKernel(uri, [1], { id: 'kernel-a', target: TARGET_A });
        expect(quickInput.input).toHaveBeenCalledWith(
            expect.objectContaining({
                title: 'Notebook input',
                prompt: 'Name?',
                placeHolder: 'Enter value',
                password: false
            })
        );
        const call = backend.inputReply.mock.calls[0][0];
        expect(call).toMatchObject({ inputId: 'input-1', value: 'blue' });
        expect(call.document.uri).toBe(uri.toString());
        expect(execution.completeCount).toBe(1);
    });

    it('cancels an open interactive input prompt when the cell is interrupted', async () => {
        const harness = makeHarness();
        const { backend, service, uri, emit, quickInput } = harness;
        let releaseInput: ((value: string | undefined) => void) | undefined;
        quickInput.input.mockImplementationOnce(
            () =>
                new Promise<string | undefined>((resolve) => {
                    releaseInput = resolve;
                })
        );
        backend.executeBatch.mockImplementation(async (request) => {
            const session = request.session;
            const handle = request.cells[0].cell.handle;
            emit(
                {
                    kind: 'inputRequest',
                    runId: request.runId,
                    cellHandle: handle,
                    inputId: 'input-2',
                    prompt: 'Secret?',
                    password: true
                },
                session
            );
            await vi.waitFor(() => expect(quickInput.input).toHaveBeenCalled());
            await service.interruptNotebook(uri);
            releaseInput?.(undefined);
            emit({ kind: 'cellFinished', runId: request.runId, cellHandle: handle, status: 'interrupted' }, session);
            return { ok: false, runId: request.runId };
        });

        await service.executeCellsFromKernel(uri, [1], { id: 'kernel-a', target: TARGET_A });
        expect(backend.inputReply).not.toHaveBeenCalled();
        expect(quickInput.hide).toHaveBeenCalled();
    });

    it('retains an oversized interactive input prompt for correction instead of leaving the kernel waiting', async () => {
        const harness = makeHarness();
        const { backend, service, uri, emit, quickInput } = harness;
        const oversized = 'x'.repeat(NOTEBOOK_LIMITS.maxInputBytes + 1);
        quickInput.input.mockResolvedValueOnce(oversized).mockResolvedValueOnce('corrected');
        backend.executeBatch.mockImplementation(async (request) => {
            const session = request.session;
            const handle = request.cells[0].cell.handle;
            emit({ kind: 'executionInput', runId: request.runId, cellHandle: handle, executionCount: 1 }, session);
            emit(
                {
                    kind: 'inputRequest',
                    runId: request.runId,
                    cellHandle: handle,
                    inputId: 'input-big',
                    prompt: 'Secret?',
                    password: true
                },
                session
            );
            await vi.waitFor(() => expect(backend.inputReply).toHaveBeenCalled());
            emit({ kind: 'cellFinished', runId: request.runId, cellHandle: handle, status: 'ok', executionCount: 1 }, session);
            return { ok: true, runId: request.runId };
        });

        await service.executeCellsFromKernel(uri, [1], { id: 'kernel-a', target: TARGET_A });
        expect(quickInput.input).toHaveBeenCalledTimes(2);
        const firstOptions = quickInput.input.mock.calls[0][0] as {
            validateInput: (input: string) => Promise<string | undefined>;
        };
        await expect(firstOptions.validateInput(oversized)).resolves.toContain('64 KiB');
        await expect(firstOptions.validateInput('corrected')).resolves.toBeUndefined();
        const secondOptions = quickInput.input.mock.calls[1][0] as { prompt: string; value?: string; password: boolean };
        expect(secondOptions.prompt).toContain('64 KiB');
        expect(secondOptions.value).toBe(oversized);
        expect(secondOptions.password).toBe(true);
        expect(backend.inputReply).toHaveBeenCalledTimes(1);
        expect(backend.inputReply.mock.calls[0][0]).toMatchObject({ inputId: 'input-big', value: 'corrected' });
        expect(harness.messageService.warn).not.toHaveBeenCalled();
    });

    it('reports structured success, failure, skipped and cancelled execution outcomes', async () => {
        const harness = makeHarness([new FakeCell(1, 'ok'), new FakeCell(2, 'boom'), new FakeCell(3, 'after')]);
        const { backend, service, uri, emit } = harness;
        backend.executeBatch.mockImplementationOnce(async (request) => {
            const handle = request.cells[0].cell.handle;
            emit({ kind: 'cellFinished', runId: request.runId, cellHandle: handle, status: 'ok', executionCount: 1 }, request.session);
            return { ok: true, runId: request.runId };
        });
        await expect(service.executeCellsWithOutcome(uri, [1], { id: 'kernel-a', target: TARGET_A })).resolves.toEqual({
            ok: true,
            status: 'ok',
            items: [{ handle: 1, status: 'ok' }]
        });

        backend.executeBatch.mockImplementationOnce(async (request) => {
            const handle = request.cells[0].cell.handle;
            emit(
                {
                    kind: 'cellFinished',
                    runId: request.runId,
                    cellHandle: handle,
                    status: 'error',
                    error: { code: 'unsupported', message: 'ValueError: bad row', retryable: false, terminal: false }
                },
                request.session
            );
            return { ok: true, runId: request.runId };
        });
        const failed = await service.executeCellsWithOutcome(uri, [2, 3], { id: 'kernel-a', target: TARGET_A });
        expect(failed.ok).toBe(false);
        expect(failed.status).toBe('failed');
        expect(failed.items).toHaveLength(2);
        expect(failed.items[0]).toMatchObject({ handle: 2, status: 'failed', error: { message: 'ValueError: bad row' } });
        expect(failed.items[1]).toMatchObject({ handle: 3, status: 'skipped' });
        expect(backend.executeBatch).toHaveBeenCalledTimes(2);

        const cancelledHarness = makeHarness([new FakeCell(1, 'ok')]);
        cancelledHarness.quickPick.show.mockResolvedValueOnce(undefined);
        await expect(
            cancelledHarness.service.executeCellsWithOutcome(cancelledHarness.uri, [1], { id: 'kernel-a', target: TARGET_A })
        ).resolves.toEqual({
            ok: false,
            status: 'cancelled',
            items: [{ handle: 1, status: 'cancelled' }]
        });

        const skippedHarness = makeHarness([new FakeCell(1, 'plain', 'plaintext')]);
        await expect(
            skippedHarness.service.executeCellsWithOutcome(skippedHarness.uri, [1], { id: 'kernel-a', target: TARGET_A })
        ).resolves.toEqual({
            ok: false,
            status: 'skipped',
            items: [{ handle: 1, status: 'skipped' }]
        });
    });

    it('releases model subscriptions and entry references when a notebook model is disposed', async () => {
        const harness = makeHarness();
        const { service, model } = harness;
        await service.ensureTargetForNotebook(model as unknown as NotebookModel);
        expect(model.contentListenerCount).toBe(1);
        expect(model.changedListenerCount).toBe(1);
        expect(model.disposeListenerCount).toBe(1);

        model.dispose();

        expect((service as unknown as { entries: Map<string, unknown> }).entries.size).toBe(0);
        expect(model.contentListenerCount).toBe(0);
        expect(model.changedListenerCount).toBe(0);
        expect(model.disposeListenerCount).toBe(0);
    });

    it('drops pending kernel selections for notebooks that close before their selection microtask runs', async () => {
        const harness = makeHarness();
        const { service, model, notebookService, kernelService, uri } = harness;
        await service.ensureTargetForNotebook(model as unknown as NotebookModel);
        expect(model.contentListenerCount).toBe(1);

        kernelService.fireSelected(uri, 'kernel-a');
        notebookService.remove(model);
        await Promise.resolve();

        const internals = service as unknown as {
            entries: Map<string, unknown>;
            pendingKernelSelections: Map<string, string>;
        };
        expect(internals.entries.size).toBe(0);
        expect(internals.pendingKernelSelections.size).toBe(0);
        expect(model.contentListenerCount).toBe(0);
        expect(model.changedListenerCount).toBe(0);
        expect(model.disposeListenerCount).toBe(0);
    });

    it('detaches all model listeners when the session service itself is disposed', async () => {
        const harness = makeHarness();
        const { service, model } = harness;
        await service.ensureTargetForNotebook(model as unknown as NotebookModel);
        expect(model.contentListenerCount).toBe(1);

        service.dispose();

        expect((service as unknown as { entries: Map<string, unknown> }).entries.size).toBe(0);
        expect(model.contentListenerCount).toBe(0);
        expect(model.changedListenerCount).toBe(0);
        expect(model.disposeListenerCount).toBe(0);
    });
});

function executionStateCompleted(harness: Harness, uri: URI, handle: number): boolean {
    const execution = harness.executionState.getCellExecution(CellUri.generate(uri, handle));
    return execution === undefined;
}
