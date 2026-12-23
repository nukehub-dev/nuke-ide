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

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
    const providers: Record<string, any> = {};
    const registrations: Record<string, number> = {};
    const models = new Map<string, any>();
    const modelCreateListeners: Array<(model: any) => void> = [];
    const modelDisposeListeners: Array<(model: any) => void> = [];
    const modelLanguageListeners: Array<(event: { model: any }) => void> = [];
    let nextProviderDispose: { dispose: ReturnType<typeof vi.fn> } | undefined;
    const register = (kind: string) =>
        vi.fn((_language: string, provider: any) => {
            providers[kind] = provider;
            registrations[kind] = (registrations[kind] ?? 0) + 1;
            const disposable = {
                dispose: vi.fn(() => {
                    if (providers[kind] === provider) {
                        delete providers[kind];
                    }
                })
            };
            nextProviderDispose = disposable;
            return disposable;
        });
    return {
        providers,
        registrations,
        models,
        modelCreateListeners,
        modelDisposeListeners,
        modelLanguageListeners,
        registerCompletionItemProvider: register('completion'),
        registerHoverProvider: register('hover'),
        registerDefinitionProvider: register('definition'),
        registerReferenceProvider: register('references'),
        registerRenameProvider: register('rename'),
        emitCreateModel(model: any) {
            mocks.models.set(model.uri.toString(), model);
            for (const listener of [...mocks.modelCreateListeners]) {
                listener(model);
            }
        },
        emitDisposeModel(model: any) {
            mocks.models.delete(model.uri.toString());
            for (const listener of [...mocks.modelDisposeListeners]) {
                listener(model);
            }
        },
        reset() {
            for (const key of Object.keys(providers)) {
                delete providers[key];
            }
            for (const key of Object.keys(registrations)) {
                delete registrations[key];
            }
            models.clear();
            modelCreateListeners.length = 0;
            modelDisposeListeners.length = 0;
            modelLanguageListeners.length = 0;
            nextProviderDispose = undefined;
        },
        get nextProviderDispose() {
            return nextProviderDispose;
        }
    };
});

vi.mock('@theia/monaco-editor-core', () => {
    class Range {
        constructor(
            readonly startLineNumber: number,
            readonly startColumn: number,
            readonly endLineNumber: number,
            readonly endColumn: number
        ) {}
    }
    class Uri {
        constructor(private readonly value: string) {}
        toString(): string {
            return this.value;
        }
        get scheme(): string {
            return this.value.split(':')[0];
        }
        static parse(value: string): Uri {
            return new Uri(value);
        }
        static file(filePath: string): Uri {
            return new Uri(`file://${filePath}`);
        }
    }
    return {
        Range,
        Uri,
        __mocks: mocks,
        languages: {
            registerCompletionItemProvider: mocks.registerCompletionItemProvider,
            registerHoverProvider: mocks.registerHoverProvider,
            registerDefinitionProvider: mocks.registerDefinitionProvider,
            registerReferenceProvider: mocks.registerReferenceProvider,
            registerRenameProvider: mocks.registerRenameProvider
        },
        editor: {
            getModels: () => [...mocks.models.values()],
            onDidCreateModel: vi.fn((listener: (model: any) => void) => {
                mocks.modelCreateListeners.push(listener);
                return { dispose: vi.fn() };
            }),
            onWillDisposeModel: vi.fn((listener: (model: any) => void) => {
                mocks.modelDisposeListeners.push(listener);
                return { dispose: vi.fn() };
            }),
            onDidChangeModelLanguage: vi.fn((listener: (event: { model: any }) => void) => {
                mocks.modelLanguageListeners.push(listener);
                return { dispose: vi.fn() };
            })
        }
    };
});
vi.mock('@theia/core/lib/common/message-service', () => ({ MessageService: class MessageService {} }));
vi.mock('@theia/core/lib/common/preferences', () => ({ PreferenceService: Symbol('PreferenceService') }));
vi.mock('@theia/core/lib/common/uri', () => ({
    default: class URI {
        constructor(private readonly value: string) {}
        toString(): string {
            return this.value;
        }
    }
}));
vi.mock('@theia/workspace/lib/browser/workspace-service', () => ({ WorkspaceService: class WorkspaceService {} }));
vi.mock('@theia/workspace/lib/browser/workspace-trust-service', () => ({
    WorkspaceTrustService: class WorkspaceTrustService {}
}));
vi.mock('@theia/markers/lib/browser', () => ({ ProblemManager: class ProblemManager {} }));
vi.mock('nuke-core/lib/browser/services', () => ({ NukeCoreService: class NukeCoreService {} }));
vi.mock('../nuke-python-frontend-service', () => ({ NukePythonFrontendService: class NukePythonFrontendService {} }));
vi.mock('./nuke-python-language-provider', () => ({ NukePythonLanguageProvider: class NukePythonLanguageProvider {} }));

import * as monaco from '@theia/monaco-editor-core';
import {
    NUKE_PYTHON_LSP_MARKER_OWNER,
    PythonLanguageServerDiagnosticsEvent,
    PythonLanguageServerEvent
} from '../../common/nuke-python-language-server';
import { NukePythonLanguageServerController } from './nuke-python-language-server-controller';
import { NukePythonLanguageServerState } from './nuke-python-language-server-state';

const SESSION = {
    sessionId: 'session-1',
    targetId: 'target-1',
    targetRevision: 'rev-1',
    workspaceRoot: '/workspace',
    serverName: 'basedpyright',
    serverVersion: '1.40.2'
};

function createModel(uri: string, languageId = 'python', source = 'x = 1\n', version = 1) {
    const listeners: Array<() => void> = [];
    const state = {
        source,
        version,
        languageId,
        disposed: false
    };
    const model = {
        uri: new (monaco as any).Uri(uri),
        getLanguageId: () => state.languageId,
        getVersionId: () => state.version,
        getValue: () => state.source,
        isDisposed: () => state.disposed,
        onDidChangeContent: vi.fn((listener: () => void) => {
            listeners.push(listener);
            return {
                dispose: vi.fn(() => {
                    const index = listeners.indexOf(listener);
                    if (index >= 0) {
                        listeners.splice(index, 1);
                    }
                })
            };
        }),
        __setSource(next: string, bump = true) {
            state.source = next;
            if (bump) {
                state.version += 1;
            }
            for (const listener of [...listeners]) {
                listener();
            }
        },
        __setLanguage(next: string) {
            state.languageId = next;
        },
        __listeners: listeners
    };
    mocks.models.set(uri, model);
    return model;
}

async function waitFor(condition: () => boolean, timeoutMs = 2000): Promise<void> {
    const started = Date.now();
    while (!condition()) {
        if (Date.now() - started > timeoutMs) {
            throw new Error('Timed out waiting for condition');
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
}

function createHarness(options: { profileActive?: boolean } = {}) {
    const eventListeners: Array<(event: PythonLanguageServerEvent) => void> = [];
    const trustListeners: Array<(trusted: boolean) => void> = [];
    const workspaceListeners: Array<() => void> = [];
    const environmentListeners: Array<() => void> = [];
    const frontend = {
        getProfileInfo: vi.fn(async () => ({ profile: 'native', nukeToolsActive: options.profileActive !== false })),
        startLanguageServer: vi.fn(async (request: any): Promise<any> => ({ ok: true, session: { ...SESSION, ...request } })),
        stopLanguageServer: vi.fn(async () => ({ ok: true, stopped: true, sessionId: SESSION.sessionId })),
        getLanguageServerStatus: vi.fn(async (): Promise<any> => ({
            ok: true,
            status: {
                state: 'running',
                sessionId: SESSION.sessionId,
                serverName: 'basedpyright',
                openDocuments: 1
            }
        })),
        updateLanguageServerDocument: vi.fn(async (request: any): Promise<any> => ({
            ok: true,
            uri: request.uri,
            version: request.version,
            opened: true
        })),
        closeLanguageServerDocument: vi.fn(async () => ({ ok: true })),
        languageServerHover: vi.fn(async (): Promise<any> => ({ ok: true, contents: ['hover text'] })),
        languageServerDefinition: vi.fn(async (): Promise<any> => ({
            ok: true,
            locations: [
                {
                    uri: 'file:///workspace/mod.py',
                    range: { start: { line: 2, column: 3 }, end: { line: 2, column: 5 } }
                }
            ]
        })),
        languageServerReferences: vi.fn(async (): Promise<any> => ({
            ok: true,
            locations: [
                {
                    uri: 'file:///workspace/a.py',
                    range: { start: { line: 1, column: 1 }, end: { line: 1, column: 2 } }
                }
            ]
        })),
        languageServerRename: vi.fn(async () => ({ ok: true, applied: false, files: [], totalEdits: 0 })),
        onLanguageServerEvent: vi.fn((listener: (event: PythonLanguageServerEvent) => void) => {
            eventListeners.push(listener);
            return {
                dispose: vi.fn(() => {
                    const index = eventListeners.indexOf(listener);
                    if (index >= 0) {
                        eventListeners.splice(index, 1);
                    }
                })
            };
        })
    };
    const nukeCore = {
        listPythonTargets: vi.fn(async () => ({
            targets: [{ id: 'target-1', kind: 'venv', displayName: 'Env', revision: 'rev-1' }],
            selectedTargetId: 'target-1'
        })),
        onEnvironmentChanged: vi.fn((listener: () => void) => {
            environmentListeners.push(listener);
            return { dispose: vi.fn() };
        })
    };
    const workspaceService = {
        roots: Promise.resolve([{ resource: { path: { fsPath: () => '/workspace' } } }]),
        tryGetRoots: () => [{ resource: { path: { fsPath: () => '/workspace' } } }],
        onWorkspaceChanged: vi.fn((listener: () => void) => {
            workspaceListeners.push(listener);
            return { dispose: vi.fn() };
        })
    };
    const workspaceTrustService = {
        getWorkspaceTrust: vi.fn(async () => true),
        onDidChangeWorkspaceTrust: vi.fn((listener: (trusted: boolean) => void) => {
            trustListeners.push(listener);
            return { dispose: vi.fn() };
        })
    };
    const problemManager = { setMarkers: vi.fn() };
    const preferenceService = {
        inspect: vi.fn()
    };
    const messageService = {
        info: vi.fn(async (_message: string) => undefined),
        warn: vi.fn(async (_message: string) => undefined),
        error: vi.fn(async (_message: string) => undefined)
    };
    const languageProvider = {
        provideJediHover: vi.fn(async () => ({ contents: [{ value: 'jedi hover' }] })),
        provideJediDefinition: vi.fn(async () => [
            {
                uri: { filePath: '/workspace/jedi.py' },
                range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 2 }
            }
        ])
    };
    const languageServerState = new NukePythonLanguageServerState();
    const controller = new NukePythonLanguageServerController();
    Object.assign(controller as unknown as Record<string, unknown>, {
        frontend,
        nukeCore,
        workspaceService,
        workspaceTrustService,
        problemManager,
        preferenceService,
        messageService,
        languageProvider,
        languageServerState
    });
    const emitEvent = (event: PythonLanguageServerEvent): void => {
        for (const listener of [...eventListeners]) {
            listener(event);
        }
    };
    const start = async (activeUri = 'file:///workspace/a.py') =>
        controller.start({
            targetId: 'target-1',
            targetRevision: 'rev-1',
            workspaceRoot: '/workspace',
            activeUri
        });
    return {
        controller,
        frontend,
        nukeCore,
        workspaceService,
        workspaceTrustService,
        problemManager,
        preferenceService,
        messageService,
        languageProvider,
        languageServerState,
        eventListeners,
        trustListeners,
        workspaceListeners,
        environmentListeners,
        emitEvent,
        start
    };
}

const position = { lineNumber: 2, column: 5 };
const token = { isCancellationRequested: false };

beforeEach(() => {
    mocks.reset();
    mocks.registerCompletionItemProvider.mockClear();
    mocks.registerHoverProvider.mockClear();
    mocks.registerDefinitionProvider.mockClear();
    mocks.registerReferenceProvider.mockClear();
    mocks.registerRenameProvider.mockClear();
});

describe('NukePythonLanguageServerController', () => {
    it('does not start anything on construction and denies non-action-owner profiles', async () => {
        const harness = createHarness({ profileActive: false });
        expect(harness.frontend.startLanguageServer).not.toHaveBeenCalled();
        const model = createModel('file:///workspace/a.py');
        await harness.start();
        expect(harness.frontend.getProfileInfo).toHaveBeenCalled();
        expect(harness.frontend.startLanguageServer).not.toHaveBeenCalled();
        expect(mocks.registerHoverProvider).not.toHaveBeenCalled();
        expect(harness.languageServerState.isActive).toBe(false);
        expect(model.__listeners).toHaveLength(0);
    });

    it('starts only explicitly, requests authorization from the backend, syncs docs, and registers LSP providers without completion/rename', async () => {
        const harness = createHarness();
        const active = createModel('file:///workspace/a.py', 'python', 'x = 1\n', 3);
        const other = createModel('file:///workspace/sub/b.py', 'python', 'y = 2\n', 1);
        createModel('untitled:Untitled-1', 'python', 'z = 1\n', 1);
        createModel('file:///outside/c.py', 'python', 'outside\n', 1);
        createModel('file:///workspace/readme.md', 'markdown', '# readme\n', 1);
        createModel('vscode-notebook-cell:/workspace/a.ipynb#cell', 'python', 'cell\n', 1);

        const result = await harness.start();
        expect(result.ok).toBe(true);
        expect(harness.frontend.startLanguageServer).toHaveBeenCalledWith({
            targetId: 'target-1',
            targetRevision: 'rev-1',
            workspaceRoot: '/workspace'
        });
        expect(harness.frontend.updateLanguageServerDocument).toHaveBeenCalledWith({
            sessionId: SESSION.sessionId,
            uri: 'file:///workspace/a.py',
            version: 3,
            source: 'x = 1\n'
        });
        expect(harness.frontend.updateLanguageServerDocument).toHaveBeenCalledWith({
            sessionId: SESSION.sessionId,
            uri: 'file:///workspace/sub/b.py',
            version: 1,
            source: 'y = 2\n'
        });
        expect(harness.frontend.updateLanguageServerDocument).toHaveBeenCalledTimes(2);
        expect(mocks.registerHoverProvider).toHaveBeenCalledWith('python', expect.any(Object));
        expect(mocks.registerDefinitionProvider).toHaveBeenCalledWith('python', expect.any(Object));
        expect(mocks.registerReferenceProvider).toHaveBeenCalledWith('python', expect.any(Object));
        expect(mocks.registerCompletionItemProvider).not.toHaveBeenCalled();
        expect(mocks.registerRenameProvider).not.toHaveBeenCalled();
        expect(harness.languageServerState.isActive).toBe(true);
        expect(harness.languageServerState.sessionId).toBe(SESSION.sessionId);

        const hover = mocks.providers.hover;
        const hoverResult = await hover.provideHover(active, position, token);
        expect(hoverResult).toEqual({ contents: [{ value: 'hover text' }] });
        expect(harness.frontend.languageServerHover).toHaveBeenCalledWith({
            sessionId: SESSION.sessionId,
            uri: 'file:///workspace/a.py',
            line: 2,
            column: 5,
            documentVersion: 3
        });

        active.__setSource('x = 2\n');
        const definition = mocks.providers.definition;
        const definitionResult = await definition.provideDefinition(active, position, token);
        expect(harness.frontend.updateLanguageServerDocument).toHaveBeenLastCalledWith({
            sessionId: SESSION.sessionId,
            uri: 'file:///workspace/a.py',
            version: 4,
            source: 'x = 2\n'
        });
        expect(definitionResult).toEqual([
            {
                uri: expect.objectContaining({ value: 'file:///workspace/mod.py' }),
                range: expect.objectContaining({
                    startLineNumber: 2,
                    startColumn: 3,
                    endLineNumber: 2,
                    endColumn: 5
                })
            }
        ]);
        expect(harness.frontend.languageServerDefinition).toHaveBeenCalledWith({
            sessionId: SESSION.sessionId,
            uri: 'file:///workspace/a.py',
            line: 2,
            column: 5,
            documentVersion: 4
        });

        const reference = mocks.providers.references;
        const referenceResult = await reference.provideReferences(active, position, {}, token);
        expect(referenceResult).toHaveLength(1);
        expect(referenceResult[0].uri.value).toBe('file:///workspace/a.py');
        expect(harness.frontend.languageServerReferences).toHaveBeenCalledWith({
            sessionId: SESSION.sessionId,
            uri: 'file:///workspace/a.py',
            line: 2,
            column: 5,
            documentVersion: 4
        });

        const cancelled = await hover.provideHover(active, position, { isCancellationRequested: true });
        expect(cancelled).toBeNull();
        expect(harness.frontend.languageServerHover).toHaveBeenCalledTimes(1);
        const outside = await hover.provideHover(
            [...mocks.models.values()].find((model) => model.uri.toString() === 'file:///outside/c.py'),
            position,
            token
        );
        expect(outside).toBeNull();
        expect(harness.frontend.languageServerHover).toHaveBeenCalledTimes(1);
        expect(other.__listeners).toHaveLength(1);
    });

    it('never forwards a server path or trust flag from the frontend', async () => {
        const harness = createHarness();
        createModel('file:///workspace/a.py');
        const result = await harness.start();
        expect(result.ok).toBe(true);
        expect(harness.frontend.startLanguageServer).toHaveBeenCalledWith({
            targetId: 'target-1',
            targetRevision: 'rev-1',
            workspaceRoot: '/workspace'
        });
        expect(harness.preferenceService.inspect).not.toHaveBeenCalled();
        const request = harness.frontend.startLanguageServer.mock.calls[0][0] as Record<string, unknown>;
        expect(request).not.toHaveProperty('serverPath');
        expect(request).not.toHaveProperty('trusted');
    });

    it('notifies the backend immediately when stop cancels a pending start', async () => {
        const harness = createHarness();
        createModel('file:///workspace/a.py');
        let resolveStart!: (value: any) => void;
        const pendingStart = new Promise<any>((resolve) => {
            resolveStart = resolve;
        });
        harness.frontend.startLanguageServer.mockImplementationOnce(() => pendingStart);
        const startPromise = harness.start();
        await waitFor(() => harness.frontend.startLanguageServer.mock.calls.length === 1);
        const stopPromise = harness.controller.stop();
        const stopResult = await stopPromise;
        expect(stopResult).toMatchObject({ ok: true, stopped: true });
        expect(harness.frontend.stopLanguageServer).toHaveBeenCalledTimes(1);
        expect(harness.frontend.stopLanguageServer).toHaveBeenCalledWith({});
        expect(harness.languageServerState.isActive).toBe(false);

        resolveStart({ ok: true, session: { ...SESSION } });
        const startResult = await startPromise;
        expect(startResult.ok).toBe(false);
        expect(startResult.error?.code).toBe('staleSession');
        expect(harness.frontend.stopLanguageServer).toHaveBeenCalledWith({ sessionId: SESSION.sessionId });
        expect(harness.languageServerState.isActive).toBe(false);
        expect(mocks.providers.hover).toBeUndefined();
    });

    it('cancels a replacement start when stop arrives while the existing session is shutting down', async () => {
        const harness = createHarness();
        createModel('file:///workspace/a.py');
        const initial = await harness.start();
        expect(initial.ok).toBe(true);
        expect(harness.frontend.startLanguageServer).toHaveBeenCalledTimes(1);
        let resolveOldStop!: (value: any) => void;
        const oldStop = new Promise<any>((resolve) => {
            resolveOldStop = resolve;
        });
        harness.frontend.stopLanguageServer.mockImplementationOnce(() => oldStop);
        const replacement = harness.start();
        await waitFor(() => harness.frontend.stopLanguageServer.mock.calls.length === 1);
        expect(harness.frontend.stopLanguageServer).toHaveBeenLastCalledWith({ sessionId: SESSION.sessionId });

        const stopResult = await harness.controller.stop();
        expect(stopResult).toMatchObject({ ok: true, stopped: true });
        expect(harness.frontend.stopLanguageServer).toHaveBeenCalledWith({});
        expect(harness.frontend.stopLanguageServer).toHaveBeenCalledTimes(2);
        expect(harness.languageServerState.isActive).toBe(false);

        resolveOldStop({ ok: true, stopped: true, sessionId: SESSION.sessionId });
        const replacementResult = await replacement;
        expect(replacementResult.ok).toBe(false);
        expect(replacementResult.error?.code).toBe('staleSession');
        expect(harness.frontend.startLanguageServer).toHaveBeenCalledTimes(1);
        expect(harness.languageServerState.isActive).toBe(false);
        expect(mocks.providers.hover).toBeUndefined();
    });

    it('cancels a pending start and stops the late backend session on trust loss or environment change', async () => {
        const deferred = () => {
            let resolve!: (value: any) => void;
            const promise = new Promise<any>((res) => {
                resolve = res;
            });
            return { promise, resolve };
        };
        const backendSession = { ok: true, session: { ...SESSION } };

        const trustHarness = createHarness();
        createModel('file:///workspace/a.py');
        const trustPending = deferred();
        trustHarness.frontend.startLanguageServer.mockImplementationOnce(() => trustPending.promise);
        const trustStart = trustHarness.start();
        await waitFor(() => trustHarness.frontend.startLanguageServer.mock.calls.length === 1);
        trustHarness.trustListeners[0](false);
        await waitFor(() => trustHarness.messageService.warn.mock.calls.length > 0);
        trustPending.resolve(backendSession);
        const trustResult = await trustStart;
        expect(trustResult.ok).toBe(false);
        expect(trustResult.error?.code).toBe('denied');
        expect(trustHarness.frontend.stopLanguageServer).toHaveBeenCalledWith({ sessionId: SESSION.sessionId });
        expect(trustHarness.languageServerState.isActive).toBe(false);
        expect(mocks.providers.hover).toBeUndefined();
        expect(mocks.providers.definition).toBeUndefined();
        expect(mocks.providers.references).toBeUndefined();

        const environmentHarness = createHarness();
        createModel('file:///workspace/a.py');
        const environmentPending = deferred();
        environmentHarness.frontend.startLanguageServer.mockImplementationOnce(() => environmentPending.promise);
        const environmentStart = environmentHarness.start();
        await waitFor(() => environmentHarness.frontend.startLanguageServer.mock.calls.length === 1);
        environmentHarness.nukeCore.listPythonTargets.mockResolvedValueOnce({
            targets: [{ id: 'target-1', kind: 'venv', displayName: 'Env', revision: 'rev-2' }],
            selectedTargetId: 'target-1'
        } as never);
        environmentHarness.environmentListeners[0]();
        await waitFor(() => environmentHarness.messageService.warn.mock.calls.length > 0);
        environmentPending.resolve({ ok: true, session: { ...SESSION } });
        const environmentResult = await environmentStart;
        expect(environmentResult.ok).toBe(false);
        expect(environmentResult.error?.code).toBe('staleTarget');
        expect(environmentHarness.frontend.stopLanguageServer).toHaveBeenCalledWith({ sessionId: SESSION.sessionId });
        expect(environmentHarness.languageServerState.isActive).toBe(false);
        expect(mocks.providers.hover).toBeUndefined();
    });

    it('withdraws ownership and reports errors when start or initialization sync fails', async () => {
        const harness = createHarness();
        harness.frontend.startLanguageServer.mockResolvedValueOnce({
            ok: false,
            error: { code: 'unavailableServer', message: 'Install basedpyright in the selected environment' }
        });
        const failed = await harness.start();
        expect(failed.ok).toBe(false);
        expect(failed.error?.message).toContain('Install basedpyright');
        expect(harness.languageServerState.isActive).toBe(false);
        expect(mocks.registerHoverProvider).not.toHaveBeenCalled();
        expect(harness.frontend.stopLanguageServer).not.toHaveBeenCalled();

        const syncFailure = createHarness();
        createModel('file:///workspace/a.py');
        syncFailure.frontend.updateLanguageServerDocument.mockResolvedValueOnce({
            ok: false,
            error: { code: 'denied', message: 'Python document is outside workspace' }
        });
        const syncResult = await syncFailure.start();
        expect(syncResult).toMatchObject({
            ok: false,
            error: { code: 'denied', message: 'Python document is outside workspace' }
        });
        expect(syncFailure.frontend.stopLanguageServer).toHaveBeenCalledWith({ sessionId: SESSION.sessionId });
        expect(syncFailure.languageServerState.isActive).toBe(false);
        expect(mocks.registerHoverProvider).not.toHaveBeenCalled();

        const registerFailure = createHarness();
        createModel('file:///workspace/a.py');
        mocks.registerHoverProvider.mockImplementationOnce(() => {
            throw new Error('monaco unavailable');
        });
        const registerResult = await registerFailure.start();
        expect(registerResult.ok).toBe(false);
        expect(registerResult.error?.message).toContain('providers could not be registered');
        expect(registerFailure.frontend.stopLanguageServer).toHaveBeenCalledWith({ sessionId: SESSION.sessionId });
        expect(registerFailure.languageServerState.isActive).toBe(false);
    });

    it('publishes session-scoped diagnostics to its own marker owner and clears them on stop/death', async () => {
        const harness = createHarness();
        createModel('file:///workspace/a.py');
        await harness.start();
        const diagnosticsEvent: PythonLanguageServerDiagnosticsEvent = {
            schema: 1,
            kind: 'diagnostics',
            sessionId: SESSION.sessionId,
            uri: 'file:///workspace/a.py',
            version: 1,
            diagnostics: [
                {
                    severity: 'warning',
                    code: 'reportAssignmentType',
                    source: 'basedpyright',
                    message: 'Type mismatch',
                    range: { start: { line: 2, column: 3 }, end: { line: 2, column: 8 } }
                }
            ]
        };
        harness.emitEvent(diagnosticsEvent);
        expect(harness.problemManager.setMarkers).toHaveBeenCalledTimes(1);
        const [uri, owner, markers] = harness.problemManager.setMarkers.mock.calls[0];
        expect(uri.toString()).toBe('file:///workspace/a.py');
        expect(owner).toBe(NUKE_PYTHON_LSP_MARKER_OWNER);
        expect(markers).toEqual([
            {
                range: {
                    start: { line: 1, character: 2 },
                    end: { line: 1, character: 7 }
                },
                severity: 2,
                source: 'basedpyright',
                message: 'Type mismatch',
                code: 'reportAssignmentType'
            }
        ]);

        harness.emitEvent({ ...diagnosticsEvent, sessionId: 'stale-session', diagnostics: [] });
        expect(harness.problemManager.setMarkers).toHaveBeenCalledTimes(1);
        harness.emitEvent({ ...diagnosticsEvent, diagnostics: [] });
        expect(harness.problemManager.setMarkers).toHaveBeenLastCalledWith(expect.anything(), NUKE_PYTHON_LSP_MARKER_OWNER, []);

        harness.emitEvent({ ...diagnosticsEvent, diagnostics: [{ ...diagnosticsEvent.diagnostics[0], severity: 'hint' }] });
        const statusEvent = {
            schema: 1 as const,
            kind: 'status' as const,
            sessionId: SESSION.sessionId,
            status: { state: 'failed' as const, lastError: 'server died' }
        };
        harness.emitEvent(statusEvent);
        await waitFor(() => harness.messageService.warn.mock.calls.length > 0);
        expect(harness.messageService.warn).toHaveBeenCalledWith('Python language server stopped: server died');
        expect(harness.languageServerState.isActive).toBe(false);
        expect(mocks.providers.hover).toBeUndefined();
        expect(harness.problemManager.setMarkers).toHaveBeenLastCalledWith(expect.anything(), NUKE_PYTHON_LSP_MARKER_OWNER, []);
    });

    it('falls back to Jedi on LSP failure and handles stale-session invalidation', async () => {
        const harness = createHarness();
        const model = createModel('file:///workspace/a.py');
        await harness.start();
        harness.frontend.languageServerHover.mockResolvedValueOnce({
            ok: false,
            contents: [],
            error: { code: 'failed', message: 'server error' }
        });
        const hover = mocks.providers.hover;
        const fallbackHover = await hover.provideHover(model, position, token);
        expect(fallbackHover).toEqual({ contents: [{ value: 'jedi hover' }] });
        expect(harness.languageProvider.provideJediHover).toHaveBeenCalledWith(model, position, token);

        harness.frontend.languageServerDefinition.mockResolvedValueOnce({
            ok: false,
            locations: [],
            error: { code: 'timeout', message: 'timed out' }
        });
        const definition = mocks.providers.definition;
        const fallbackDefinition = await definition.provideDefinition(model, position, token);
        expect(fallbackDefinition).toEqual([
            {
                uri: { filePath: '/workspace/jedi.py' },
                range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 2 }
            }
        ]);
        expect(harness.languageProvider.provideJediDefinition).toHaveBeenCalledWith(model, position, token);

        harness.frontend.languageServerHover.mockResolvedValueOnce({
            ok: false,
            contents: [],
            error: { code: 'staleSession', message: 'stale session' }
        });
        const stale = await hover.provideHover(model, position, token);
        expect(stale).toEqual({ contents: [{ value: 'jedi hover' }] });
        await waitFor(() => !harness.languageServerState.isActive);
        expect(mocks.providers.hover).toBeUndefined();
        expect(harness.messageService.warn).toHaveBeenCalledWith('Python language server stopped: stale session');
    });

    it('debounces document changes and closes disposed models', async () => {
        const harness = createHarness();
        const model = createModel('file:///workspace/a.py', 'python', 'x = 1\n', 1);
        await harness.start();
        expect(harness.frontend.updateLanguageServerDocument).toHaveBeenCalledTimes(1);
        model.__setSource('x = 2\n');
        expect(harness.frontend.updateLanguageServerDocument).toHaveBeenCalledTimes(1);
        model.__setSource('x = 3\n');
        await waitFor(() => harness.frontend.updateLanguageServerDocument.mock.calls.length >= 2, 1500);
        expect(harness.frontend.updateLanguageServerDocument).toHaveBeenCalledTimes(2);
        expect(harness.frontend.updateLanguageServerDocument).toHaveBeenLastCalledWith({
            sessionId: SESSION.sessionId,
            uri: 'file:///workspace/a.py',
            version: 3,
            source: 'x = 3\n'
        });
        mocks.emitDisposeModel(model);
        await waitFor(() => harness.frontend.closeLanguageServerDocument.mock.calls.length === 1);
        expect(harness.frontend.closeLanguageServerDocument).toHaveBeenCalledWith({
            sessionId: SESSION.sessionId,
            uri: 'file:///workspace/a.py'
        });
        model.__setSource('x = 4\n');
        await new Promise((resolve) => setTimeout(resolve, 260));
        expect(harness.frontend.updateLanguageServerDocument).toHaveBeenCalledTimes(2);
    });

    it('stops and withdraws on explicit stop, trust loss, workspace change, and target change', async () => {
        const harness = createHarness();
        createModel('file:///workspace/a.py');
        await harness.start();
        expect(harness.trustListeners).toHaveLength(1);
        expect(harness.workspaceListeners).toHaveLength(1);
        expect(harness.environmentListeners).toHaveLength(1);

        const stop = await harness.controller.stop();
        expect(stop).toMatchObject({ ok: true, stopped: true });
        expect(harness.frontend.stopLanguageServer).toHaveBeenCalledWith({ sessionId: SESSION.sessionId });
        expect(harness.languageServerState.isActive).toBe(false);
        expect(mocks.providers.hover).toBeUndefined();
        expect(mocks.providers.definition).toBeUndefined();
        expect(mocks.providers.references).toBeUndefined();
        expect((await harness.controller.stop()).stopped).toBe(false);

        await harness.start();
        harness.trustListeners[0](false);
        await waitFor(() => !harness.languageServerState.isActive && harness.frontend.stopLanguageServer.mock.calls.length === 2);
        await waitFor(() =>
            harness.messageService.warn.mock.calls.some(
                (call) => call[0] === 'Workspace is no longer trusted; Python language server stopped.'
            )
        );
        expect(harness.frontend.stopLanguageServer).toHaveBeenCalledTimes(2);

        await harness.start();
        harness.workspaceService.roots = Promise.resolve([]);
        harness.workspaceService.tryGetRoots = () => [];
        harness.workspaceListeners[0]();
        await waitFor(() => !harness.languageServerState.isActive && harness.frontend.stopLanguageServer.mock.calls.length === 3);
        await waitFor(() =>
            harness.messageService.warn.mock.calls.some((call) => call[0] === 'Workspace folder changed; Python language server stopped.')
        );
        expect(harness.frontend.stopLanguageServer).toHaveBeenCalledTimes(3);

        harness.workspaceService.roots = Promise.resolve([{ resource: { path: { fsPath: () => '/workspace' } } }]);
        await harness.start();
        harness.nukeCore.listPythonTargets.mockResolvedValueOnce({
            targets: [{ id: 'target-1', kind: 'venv', displayName: 'Env', revision: 'rev-2' }],
            selectedTargetId: 'target-1'
        } as never);
        harness.environmentListeners[0]();
        await waitFor(() => !harness.languageServerState.isActive && harness.frontend.stopLanguageServer.mock.calls.length === 4);
        await waitFor(() =>
            harness.messageService.warn.mock.calls.some(
                (call) => call[0] === 'Selected Python environment changed; Python language server stopped.'
            )
        );
        expect(harness.frontend.stopLanguageServer).toHaveBeenCalledTimes(4);
    });

    it('reconciles local ownership when backend status is no longer running', async () => {
        const harness = createHarness();
        createModel('file:///workspace/a.py');
        await harness.start();
        harness.frontend.getLanguageServerStatus.mockResolvedValueOnce({
            ok: true,
            status: { state: 'failed', sessionId: SESSION.sessionId, lastError: 'crashed' }
        });
        const status = await harness.controller.getStatus();
        expect(status.status).toMatchObject({ state: 'failed', lastError: 'crashed' });
        expect(harness.languageServerState.isActive).toBe(false);
        expect(mocks.providers.hover).toBeUndefined();
    });

    it('opens a newly created matching model and closes it when its language changes', async () => {
        const harness = createHarness();
        createModel('file:///workspace/a.py');
        await harness.start();
        const created = createModel('file:///workspace/new.py', 'python', 'new = 1\n', 1);
        mocks.models.delete('file:///workspace/new.py');
        mocks.emitCreateModel(created);
        await waitFor(() => harness.frontend.updateLanguageServerDocument.mock.calls.length === 2);
        expect(harness.frontend.updateLanguageServerDocument).toHaveBeenLastCalledWith({
            sessionId: SESSION.sessionId,
            uri: 'file:///workspace/new.py',
            version: 1,
            source: 'new = 1\n'
        });
        created.__setLanguage('plaintext');
        mocks.modelLanguageListeners.forEach((listener) => listener({ model: created }));
        await waitFor(() => harness.frontend.closeLanguageServerDocument.mock.calls.length === 1);
        expect(harness.frontend.closeLanguageServerDocument).toHaveBeenCalledWith({
            sessionId: SESSION.sessionId,
            uri: 'file:///workspace/new.py'
        });
    });
});
