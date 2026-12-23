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

import { ChildProcess, spawn as nodeSpawn, SpawnOptions } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PythonTargetResolution } from 'nuke-core/lib/common/python-target-protocol';
import {
    PythonLanguageServerEvent,
    PythonLanguageServerDiagnosticsEvent,
    PythonLanguageServerStatusEvent
} from '../common/nuke-python-language-server';
import { PythonLanguageServerService, PythonLanguageServerServiceOptions } from './python-language-server-service';
import type { PythonLanguageServerUserPreferences } from './python-language-server-authorization';
import { SpawnFunction } from './python-process-utils';
import { PythonTargetLookup } from './python-target-lookup';

const FAKE_SERVER = path.resolve(__dirname, '../../tests/fixtures/fake-python-language-server.cjs');
const tempDirs: string[] = [];

function makeTempDir(prefix = 'nuke-python-lsp-service-'): string {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    tempDirs.push(dir);
    return dir;
}

function makeWorkspace(): { root: string; workspace: string; file: string; uri: string } {
    const root = makeTempDir();
    const workspace = path.join(root, 'workspace');
    fs.mkdirSync(workspace, { recursive: true });
    const file = path.join(workspace, 'a.py');
    fs.writeFileSync(file, '# on disk\n', 'utf8');
    return { root, workspace, file, uri: pathToFileURL(file).href };
}

function createEvents() {
    const events: PythonLanguageServerEvent[] = [];
    return {
        events,
        emit: (event: PythonLanguageServerEvent) => {
            events.push(event);
        }
    };
}

interface LookupState {
    targetId: string;
    revision: string;
    executable: string;
    envPath?: string;
    environment: Record<string, string>;
    error?: 'staleTarget' | 'unavailableTarget';
}

function createLookup(initial: Partial<LookupState> = {}) {
    const state: LookupState = {
        targetId: 'target-lsp',
        revision: 'rev-1',
        executable: '/venv/bin/python',
        environment: { PATH: process.env.PATH ?? '' },
        ...initial
    };
    const resolveExactTarget = vi.fn(async (targetId: string, revision: string): Promise<PythonTargetResolution> => {
        if (state.error) {
            return { error: state.error, message: `lookup ${state.error}` };
        }
        if (targetId !== state.targetId || revision !== state.revision) {
            return { error: 'staleTarget', message: 'revision changed' };
        }
        return {
            target: { id: state.targetId, kind: 'venv', displayName: 'Project venv', revision: state.revision },
            launch: {
                targetId: state.targetId,
                revision: state.revision,
                executable: state.executable,
                kind: 'venv',
                ...(state.envPath ? { envPath: state.envPath } : {}),
                cwdPolicy: 'document',
                environment: state.environment
            }
        };
    });
    const lookup: PythonTargetLookup = { resolveExactTarget };
    return {
        lookup,
        state,
        set(update: Partial<LookupState>) {
            Object.assign(state, update);
        },
        reset(update: Partial<LookupState> = {}) {
            state.targetId = 'target-lsp';
            state.revision = 'rev-1';
            state.executable = '/venv/bin/python';
            delete state.envPath;
            state.environment = { PATH: process.env.PATH ?? '' };
            delete state.error;
            Object.assign(state, update);
        }
    };
}

function createUserPreferences(initial: Record<string, unknown> = {}) {
    let values: Record<string, unknown> = { ...initial };
    return {
        ready: Promise.resolve(),
        getPreferences: () => ({ ...values }),
        set(next: Record<string, unknown>) {
            values = { ...next };
        }
    };
}

function createService(
    lookup: PythonTargetLookup,
    options: Partial<PythonLanguageServerServiceOptions> & {
        serverPath?: string;
        userPreferences?: PythonLanguageServerUserPreferences;
    } = {}
) {
    const calls: Array<{ command: string; args: string[]; options: SpawnOptions }> = [];
    const children: ChildProcess[] = [];
    const spawn: SpawnFunction =
        options.spawn ??
        ((command, args, spawnOptions) => {
            calls.push({ command, args, options: spawnOptions });
            const child = nodeSpawn(command, args, spawnOptions);
            children.push(child);
            return child;
        });
    const service = new PythonLanguageServerService({
        lookup,
        spawn,
        platform: options.platform ?? process.platform,
        env: options.env ?? {},
        serverPath: 'serverPath' in options ? options.serverPath : FAKE_SERVER,
        userPreferences: 'userPreferences' in options ? options.userPreferences : createUserPreferences(),
        trustEnabledDefault: options.trustEnabledDefault,
        initializeTimeoutMs: options.initializeTimeoutMs ?? 4000,
        requestTimeoutMs: options.requestTimeoutMs ?? 1000,
        shutdownGraceMs: options.shutdownGraceMs ?? 300,
        processExecPath: options.processExecPath
    });
    return { service, calls, children };
}

function startRequest(workspaceRoot: string, revision = 'rev-1', extra: Record<string, unknown> = {}) {
    return {
        targetId: 'target-lsp',
        targetRevision: revision,
        workspaceRoot,
        ...extra
    };
}

async function waitFor(condition: () => boolean, timeoutMs = 5000): Promise<void> {
    const started = Date.now();
    while (!condition()) {
        if (Date.now() - started > timeoutMs) {
            throw new Error('Timed out waiting for condition');
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
}

function findDiagnosticsEvent(
    events: PythonLanguageServerEvent[],
    predicate: (event: PythonLanguageServerDiagnosticsEvent) => boolean
): PythonLanguageServerDiagnosticsEvent | undefined {
    return events.find((event): event is PythonLanguageServerDiagnosticsEvent => event.kind === 'diagnostics' && predicate(event));
}

async function waitForDiagnostics(
    events: PythonLanguageServerEvent[],
    predicate: (event: PythonLanguageServerDiagnosticsEvent) => boolean
): Promise<PythonLanguageServerDiagnosticsEvent> {
    await waitFor(() => Boolean(findDiagnosticsEvent(events, predicate)));
    return findDiagnosticsEvent(events, predicate) as PythonLanguageServerDiagnosticsEvent;
}

function findStatusEvent(
    events: PythonLanguageServerEvent[],
    predicate: (event: PythonLanguageServerStatusEvent) => boolean
): PythonLanguageServerStatusEvent | undefined {
    return events.find((event): event is PythonLanguageServerStatusEvent => event.kind === 'status' && predicate(event));
}

async function waitForStatus(
    events: PythonLanguageServerEvent[],
    predicate: (event: PythonLanguageServerStatusEvent) => boolean
): Promise<PythonLanguageServerStatusEvent> {
    await waitFor(() => Boolean(findStatusEvent(events, predicate)));
    return findStatusEvent(events, predicate) as PythonLanguageServerStatusEvent;
}

async function waitForExit(children: ChildProcess[], timeoutMs = 3000): Promise<void> {
    await waitFor(() => children.every((child) => child.exitCode !== null || child.signalCode !== null), timeoutMs);
}

afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
        try {
            fs.chmodSync(path.join(dir, 'workspace', 'a.py'), 0o644);
        } catch {
            // File may not exist.
        }
        try {
            fs.chmodSync(path.join(dir, 'a.py'), 0o644);
        } catch {
            // File may not exist.
        }
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

describe('PythonLanguageServerService lifecycle', () => {
    it('denies untrusted/invalid starts and reports unavailable servers without spawning', async () => {
        const workspace = makeWorkspace();
        const lookup = createLookup();
        const events = createEvents();
        const serviceHarness = createService(lookup.lookup);
        const { service, calls } = serviceHarness;
        const untrusted = createService(lookup.lookup, {
            userPreferences: createUserPreferences({
                'security.workspace.trust.enabled': true,
                'security.workspace.trust.trustedFolders': []
            })
        });
        expect((await untrusted.service.start('owner-1', startRequest(workspace.workspace) as never, events.emit)).error?.code).toBe(
            'denied'
        );
        expect(untrusted.calls).toHaveLength(0);
        expect((await service.start('owner-1', startRequest('relative/workspace'), events.emit)).error?.code).toBe('denied');
        lookup.set({ error: 'staleTarget' });
        expect((await service.start('owner-1', startRequest(workspace.workspace), events.emit)).error?.code).toBe('staleTarget');
        lookup.set({ error: 'unavailableTarget' });
        expect((await service.start('owner-1', startRequest(workspace.workspace), events.emit)).error?.code).toBe('unavailableTarget');
        lookup.reset();
        expect(calls).toHaveLength(0);

        const noServer = createService(lookup.lookup, { serverPath: '' });
        const missing = await noServer.service.start('owner-1', startRequest(workspace.workspace), events.emit);
        expect(missing.ok).toBe(false);
        expect(missing.error?.code).toBe('unavailableServer');
        expect(missing.error?.message).toContain('Install basedpyright in the selected environment');
        expect(missing.error?.message).toContain('configure the IDE language server');
        expect(noServer.calls).toHaveLength(0);

        const relative = createService(lookup.lookup, { serverPath: 'relative/server' });
        expect((await relative.service.start('owner-1', startRequest(workspace.workspace), events.emit)).error?.code).toBe(
            'unavailableServer'
        );
        expect(relative.calls).toHaveLength(0);

        const envConfigured = createService(lookup.lookup, {
            serverPath: '',
            env: { NUKE_PYTHON_BASEDPYRIGHT_SERVER: '/nonexistent/server' }
        });
        expect((await envConfigured.service.start('owner-1', startRequest(workspace.workspace), events.emit)).error?.code).toBe(
            'unavailableServer'
        );
        expect(envConfigured.calls).toHaveLength(0);

        const requestPath = createService(lookup.lookup, { serverPath: '' });
        const invalidRequest = await requestPath.service.start(
            'owner-1',
            startRequest(workspace.workspace, 'rev-1', { serverPath: '/nonexistent/server' }),
            events.emit
        );
        expect(invalidRequest.error?.code).toBe('unavailableServer');
        expect(requestPath.calls).toHaveLength(0);

        // A broken explicit path must fail instead of silently falling back to a target-installed server.
        const venvBin = path.join(workspace.root, 'venv', 'bin');
        fs.mkdirSync(venvBin, { recursive: true });
        fs.copyFileSync(FAKE_SERVER, path.join(venvBin, 'basedpyright-langserver'));
        fs.chmodSync(path.join(venvBin, 'basedpyright-langserver'), 0o755);
        lookup.set({ executable: path.join(venvBin, 'python') });
        const brokenExplicit = createService(lookup.lookup, { serverPath: '/nonexistent/server' });
        expect((await brokenExplicit.service.start('owner-1', startRequest(workspace.workspace), events.emit)).error?.code).toBe(
            'unavailableServer'
        );
        expect(brokenExplicit.calls).toHaveLength(0);
    });

    it('independently authorizes trust and accepts server paths only from backend user preferences', async () => {
        const workspace = makeWorkspace();
        const lookup = createLookup({ environment: { PATH: process.env.PATH ?? '' } });
        const events = createEvents();
        const trustedPrefs = createUserPreferences({
            'security.workspace.trust.enabled': true,
            'security.workspace.trust.trustedFolders': [pathToFileURL(workspace.workspace).href],
            'nuke.python.basedPyright.serverPath': FAKE_SERVER
        });
        const harness = createService(lookup.lookup, { serverPath: '', userPreferences: trustedPrefs });
        const started = await harness.service.start(
            'owner-1',
            startRequest(workspace.workspace, 'rev-1', { trusted: true, serverPath: '/nonexistent/frontend-server' }) as never,
            events.emit
        );
        expect(started.ok).toBe(true);
        expect(harness.calls).toHaveLength(1);
        expect(harness.calls[0].command).toBe(process.execPath);
        expect(harness.calls[0].args).toEqual([fs.realpathSync(FAKE_SERVER), '--stdio']);
        await harness.service.stop('owner-1', { sessionId: started.session!.sessionId });
        await waitForExit(harness.children);

        // A parent trusted folder also authorizes nested workspace roots.
        const parentPrefs = createUserPreferences({
            'security.workspace.trust.enabled': true,
            'security.workspace.trust.trustedFolders': [pathToFileURL(workspace.root).href],
            'nuke.python.basedPyright.serverPath': FAKE_SERVER
        });
        const parentHarness = createService(lookup.lookup, { serverPath: '', userPreferences: parentPrefs });
        const parentStarted = await parentHarness.service.start('owner-1', startRequest(workspace.workspace), events.emit);
        expect(parentStarted.ok).toBe(true);
        await parentHarness.service.stop('owner-1', { sessionId: parentStarted.session!.sessionId });
        await waitForExit(parentHarness.children);

        // Backend authorization wins over a forged frontend trust claim.
        const untrustedPrefs = createUserPreferences({
            'security.workspace.trust.enabled': true,
            'security.workspace.trust.trustedFolders': [pathToFileURL(path.join(workspace.root, 'other')).href]
        });
        fs.mkdirSync(path.join(workspace.root, 'other'), { recursive: true });
        const untrustedHarness = createService(lookup.lookup, { serverPath: '', userPreferences: untrustedPrefs });
        const denied = await untrustedHarness.service.start(
            'owner-1',
            startRequest(workspace.workspace, 'rev-1', { trusted: true, serverPath: FAKE_SERVER }) as never,
            events.emit
        );
        expect(denied.ok).toBe(false);
        expect(denied.error?.code).toBe('denied');
        expect(untrustedHarness.calls).toHaveLength(0);

        // An invalid configured user preference fails closed without falling back to a target server.
        const venvBin = path.join(workspace.root, 'venv', 'bin');
        fs.mkdirSync(venvBin, { recursive: true });
        fs.copyFileSync(FAKE_SERVER, path.join(venvBin, 'basedpyright-langserver'));
        fs.chmodSync(path.join(venvBin, 'basedpyright-langserver'), 0o755);
        lookup.set({ executable: path.join(venvBin, 'python'), envPath: path.join(workspace.root, 'venv') });
        // A forged frontend path is ignored in favor of the target-installed server.
        const targetOnlyPrefs = createUserPreferences({ 'security.workspace.trust.enabled': false });
        const targetOnlyHarness = createService(lookup.lookup, { serverPath: '', userPreferences: targetOnlyPrefs });
        const targetOnlyStarted = await targetOnlyHarness.service.start(
            'owner-1',
            startRequest(workspace.workspace, 'rev-1', { serverPath: '/nonexistent/frontend-server' }) as never,
            events.emit
        );
        expect(targetOnlyStarted.ok).toBe(true);
        expect(targetOnlyHarness.calls).toHaveLength(1);
        expect(targetOnlyHarness.calls[0].command).toBe(fs.realpathSync(path.join(venvBin, 'basedpyright-langserver')));
        await targetOnlyHarness.service.stop('owner-1', { sessionId: targetOnlyStarted.session!.sessionId });
        await waitForExit(targetOnlyHarness.children);

        const brokenPrefs = createUserPreferences({
            'security.workspace.trust.enabled': false,
            'nuke.python.basedPyright.serverPath': '/nonexistent/user-server'
        });
        const brokenHarness = createService(lookup.lookup, { serverPath: '', userPreferences: brokenPrefs });
        const broken = await brokenHarness.service.start('owner-1', startRequest(workspace.workspace), events.emit);
        expect(broken.ok).toBe(false);
        expect(broken.error?.code).toBe('unavailableServer');
        expect(brokenHarness.calls).toHaveLength(0);
    });

    it('cancels an in-flight start when its owner is disposed or stopped during target resolution', async () => {
        const workspace = makeWorkspace();
        const targetResolution: PythonTargetResolution = {
            target: { id: 'target-lsp', kind: 'venv', displayName: 'Project venv', revision: 'rev-1' },
            launch: {
                targetId: 'target-lsp',
                revision: 'rev-1',
                executable: '/venv/bin/python',
                kind: 'venv',
                cwdPolicy: 'document',
                environment: { PATH: process.env.PATH ?? '' }
            }
        };
        const events = createEvents();
        let resolveDisposed!: (value: PythonTargetResolution) => void;
        const disposedResolution = new Promise<PythonTargetResolution>((resolve) => {
            resolveDisposed = resolve;
        });
        const disposedLookup = vi.fn(async () => disposedResolution);
        const disposedHarness = createService(
            { resolveExactTarget: disposedLookup },
            {
                serverPath: '',
                userPreferences: createUserPreferences({ 'nuke.python.basedPyright.serverPath': FAKE_SERVER })
            }
        );
        const disposedStart = disposedHarness.service.start('owner-disposed', startRequest(workspace.workspace), events.emit);
        await waitFor(() => disposedLookup.mock.calls.length === 1);
        await disposedHarness.service.disposeOwner('owner-disposed');
        resolveDisposed(targetResolution);
        const disposedResult = await disposedStart;
        expect(disposedResult.ok).toBe(false);
        expect(disposedResult.error?.code).toBe('staleSession');
        expect(disposedHarness.calls).toHaveLength(0);
        expect(disposedHarness.children).toHaveLength(0);
        expect((await disposedHarness.service.status('owner-disposed')).status.state).toBe('stopped');

        let resolveStopped!: (value: PythonTargetResolution) => void;
        const stoppedResolution = new Promise<PythonTargetResolution>((resolve) => {
            resolveStopped = resolve;
        });
        const stoppedLookup = vi.fn(async () => stoppedResolution);
        const stoppedHarness = createService(
            { resolveExactTarget: stoppedLookup },
            {
                serverPath: '',
                userPreferences: createUserPreferences({ 'nuke.python.basedPyright.serverPath': FAKE_SERVER })
            }
        );
        const stoppedStart = stoppedHarness.service.start('owner-stopped', startRequest(workspace.workspace), events.emit);
        await waitFor(() => stoppedLookup.mock.calls.length === 1);
        await stoppedHarness.service.stop('owner-stopped');
        resolveStopped(targetResolution);
        const stoppedResult = await stoppedStart;
        expect(stoppedResult.ok).toBe(false);
        expect(stoppedResult.error?.code).toBe('staleSession');
        expect(stoppedHarness.calls).toHaveLength(0);
        expect(stoppedHarness.children).toHaveLength(0);
    });

    it('lets a newer start supersede an older delayed start without clobbering the newer session', async () => {
        const workspace = makeWorkspace();
        let releaseOld!: (value: PythonTargetResolution) => void;
        let oldLookupStarted = false;
        const oldResolution = new Promise<PythonTargetResolution>((resolve) => {
            releaseOld = resolve;
        });
        const targetResolution = (revision: string, environment: Record<string, string> = {}): PythonTargetResolution => ({
            target: { id: 'target-lsp', kind: 'venv', displayName: 'Project venv', revision },
            launch: {
                targetId: 'target-lsp',
                revision,
                executable: '/venv/bin/python',
                kind: 'venv',
                cwdPolicy: 'document',
                environment: { PATH: process.env.PATH ?? '', ...environment }
            }
        });
        const lookup: PythonTargetLookup = {
            resolveExactTarget: vi.fn(async (_targetId: string, revision: string) => {
                if (revision === 'rev-old') {
                    oldLookupStarted = true;
                    return oldResolution;
                }
                return targetResolution(revision);
            })
        };
        const preferences = createUserPreferences({ 'nuke.python.basedPyright.serverPath': FAKE_SERVER });
        const harness = createService(lookup, { serverPath: '', userPreferences: preferences });
        const events = createEvents();

        const olderStart = harness.service.start('owner-race', startRequest(workspace.workspace, 'rev-old'), events.emit);
        await waitFor(() => oldLookupStarted);
        const newerStart = harness.service.start('owner-race', startRequest(workspace.workspace, 'rev-new'), events.emit);
        const newer = await newerStart;
        expect(newer.ok).toBe(true);
        const newerSessionId = newer.session!.sessionId;
        releaseOld(targetResolution('rev-old'));
        const older = await olderStart;
        expect(older.ok).toBe(false);
        expect(older.error?.code).toBe('staleSession');
        expect(harness.calls).toHaveLength(1);
        expect(harness.children).toHaveLength(1);
        expect(harness.children[0].exitCode).toBeNull();
        const status = await harness.service.status('owner-race', { sessionId: newerSessionId });
        expect(status).toMatchObject({
            ok: true,
            status: { state: 'running', sessionId: newerSessionId, targetRevision: 'rev-new' }
        });
        expect(
            (
                await harness.service.updateDocument('owner-race', {
                    sessionId: newerSessionId,
                    uri: workspace.uri,
                    version: 1,
                    source: 'x = 1\n'
                })
            ).ok
        ).toBe(true);
        await harness.service.stop('owner-race', { sessionId: newerSessionId });
        await waitForExit(harness.children);
    });

    it('does not let an older initializing start stop or overwrite a newer successful session', async () => {
        const workspace = makeWorkspace();
        const targetResolution = (revision: string, environment: Record<string, string> = {}): PythonTargetResolution => ({
            target: { id: 'target-lsp', kind: 'venv', displayName: 'Project venv', revision },
            launch: {
                targetId: 'target-lsp',
                revision,
                executable: '/venv/bin/python',
                kind: 'venv',
                cwdPolicy: 'document',
                environment: { PATH: process.env.PATH ?? '', ...environment }
            }
        });
        const lookup: PythonTargetLookup = {
            resolveExactTarget: vi.fn(async (_targetId: string, revision: string) =>
                targetResolution(revision, revision === 'rev-old' ? { NUKE_FAKE_LSP_INIT_DELAY_MS: '300' } : {})
            )
        };
        const preferences = createUserPreferences({ 'nuke.python.basedPyright.serverPath': FAKE_SERVER });
        const harness = createService(lookup, { serverPath: '', userPreferences: preferences });
        const events = createEvents();

        const olderStart = harness.service.start('owner-race', startRequest(workspace.workspace, 'rev-old'), events.emit);
        await waitFor(() => harness.calls.length === 1);
        const newer = await harness.service.start('owner-race', startRequest(workspace.workspace, 'rev-new'), events.emit);
        expect(newer.ok).toBe(true);
        const newerSessionId = newer.session!.sessionId;
        const older = await olderStart;
        expect(older.ok).toBe(false);
        expect(older.error?.code).toBe('staleSession');
        expect(harness.calls).toHaveLength(2);
        expect(harness.children[0].exitCode !== null || harness.children[0].signalCode !== null).toBe(true);
        expect(harness.children[1].exitCode).toBeNull();
        expect(harness.children[1].signalCode).toBeNull();
        const status = await harness.service.status('owner-race', { sessionId: newerSessionId });
        expect(status).toMatchObject({
            ok: true,
            status: { state: 'running', sessionId: newerSessionId, targetRevision: 'rev-new' }
        });
        await harness.service.stop('owner-race', { sessionId: newerSessionId });
        await waitForExit(harness.children);
    });

    it('scopes session-specific stops to that session while owner stops cancel pending starts', async () => {
        const workspace = makeWorkspace();
        const targetResolution = (revision: string): PythonTargetResolution => ({
            target: { id: 'target-lsp', kind: 'venv', displayName: 'Project venv', revision },
            launch: {
                targetId: 'target-lsp',
                revision,
                executable: '/venv/bin/python',
                kind: 'venv',
                cwdPolicy: 'document',
                environment: { PATH: process.env.PATH ?? '' }
            }
        });
        let releaseNewer!: (value: PythonTargetResolution) => void;
        let newerReleased = false;
        let newerLookupStarted = false;
        const lookup: PythonTargetLookup = {
            resolveExactTarget: vi.fn(async (_targetId: string, revision: string) => {
                if (revision === 'rev-new') {
                    newerLookupStarted = true;
                    if (newerReleased) {
                        return targetResolution(revision);
                    }
                    return new Promise<PythonTargetResolution>((resolve) => {
                        releaseNewer = (value) => {
                            newerReleased = true;
                            resolve(value);
                        };
                    });
                }
                return targetResolution(revision);
            })
        };
        const preferences = createUserPreferences({ 'nuke.python.basedPyright.serverPath': FAKE_SERVER });
        const harness = createService(lookup, { serverPath: '', userPreferences: preferences });
        const events = createEvents();

        const existing = await harness.service.start('owner-stop-scope', startRequest(workspace.workspace, 'rev-old'), events.emit);
        expect(existing.ok).toBe(true);
        const oldSessionId = existing.session!.sessionId;
        const newerStart = harness.service.start('owner-stop-scope', startRequest(workspace.workspace, 'rev-new'), events.emit);
        await waitFor(() => newerLookupStarted);
        const oldStop = await harness.service.stop('owner-stop-scope', { sessionId: oldSessionId });
        expect(oldStop).toEqual({ ok: true, stopped: true, sessionId: oldSessionId });
        releaseNewer(targetResolution('rev-new'));
        const newer = await newerStart;
        expect(newer.ok).toBe(true);
        const newerSessionId = newer.session!.sessionId;
        expect(harness.calls).toHaveLength(2);
        const status = await harness.service.status('owner-stop-scope', { sessionId: newerSessionId });
        expect(status).toMatchObject({
            ok: true,
            status: { state: 'running', sessionId: newerSessionId, targetRevision: 'rev-new' }
        });
        await harness.service.stop('owner-stop-scope', { sessionId: newerSessionId });
        await waitForExit(harness.children);

        let releaseCancelled!: (value: PythonTargetResolution) => void;
        let cancelledReleased = false;
        let cancelledLookupStarted = false;
        const ownerLookup: PythonTargetLookup = {
            resolveExactTarget: vi.fn(async (_targetId: string, revision: string) => {
                if (revision === 'rev-new') {
                    cancelledLookupStarted = true;
                    if (cancelledReleased) {
                        return targetResolution(revision);
                    }
                    return new Promise<PythonTargetResolution>((resolve) => {
                        releaseCancelled = (value) => {
                            cancelledReleased = true;
                            resolve(value);
                        };
                    });
                }
                return targetResolution(revision);
            })
        };
        const ownerHarness = createService(ownerLookup, {
            serverPath: '',
            userPreferences: createUserPreferences({ 'nuke.python.basedPyright.serverPath': FAKE_SERVER })
        });
        const existingOwner = await ownerHarness.service.start(
            'owner-cancel-all',
            startRequest(workspace.workspace, 'rev-old'),
            events.emit
        );
        expect(existingOwner.ok).toBe(true);
        const pendingStart = ownerHarness.service.start('owner-cancel-all', startRequest(workspace.workspace, 'rev-new'), events.emit);
        await waitFor(() => cancelledLookupStarted);
        const ownerStop = await ownerHarness.service.stop('owner-cancel-all');
        expect(ownerStop).toEqual({
            ok: true,
            stopped: true,
            sessionId: existingOwner.session!.sessionId
        });
        releaseCancelled(targetResolution('rev-new'));
        const cancelled = await pendingStart;
        expect(cancelled.ok).toBe(false);
        expect(cancelled.error?.code).toBe('staleSession');
        expect(ownerHarness.calls).toHaveLength(1);
        await waitForExit(ownerHarness.children);
    });

    it('revalidates trust and target during initialization and on later requests', async () => {
        const workspace = makeWorkspace();
        const events = createEvents();
        const lookup = createLookup({
            environment: { PATH: process.env.PATH ?? '', NUKE_FAKE_LSP_INIT_DELAY_MS: '200' }
        });
        const prefs = createUserPreferences({
            'security.workspace.trust.enabled': false,
            'nuke.python.basedPyright.serverPath': FAKE_SERVER
        });
        const harness = createService(lookup.lookup, { serverPath: '', userPreferences: prefs });
        const startPromise = harness.service.start('owner-1', startRequest(workspace.workspace), events.emit);
        await waitFor(() => harness.calls.length === 1);
        prefs.set({
            'security.workspace.trust.enabled': true,
            'security.workspace.trust.trustedFolders': [],
            'nuke.python.basedPyright.serverPath': FAKE_SERVER
        });
        const trustRevoked = await startPromise;
        expect(trustRevoked.ok).toBe(false);
        expect(trustRevoked.error?.code).toBe('denied');
        await waitForExit(harness.children);
        expect((await harness.service.status('owner-1')).status.state).not.toBe('running');

        const targetLookup = createLookup({
            environment: { PATH: process.env.PATH ?? '', NUKE_FAKE_LSP_INIT_DELAY_MS: '200' }
        });
        const targetPrefs = createUserPreferences({
            'security.workspace.trust.enabled': false,
            'nuke.python.basedPyright.serverPath': FAKE_SERVER
        });
        const targetHarness = createService(targetLookup.lookup, { serverPath: '', userPreferences: targetPrefs });
        const targetPromise = targetHarness.service.start('owner-1', startRequest(workspace.workspace, 'rev-1'), events.emit);
        await waitFor(() => targetHarness.calls.length === 1);
        targetLookup.set({ revision: 'rev-2' });
        const targetChanged = await targetPromise;
        expect(targetChanged.ok).toBe(false);
        expect(targetChanged.error?.code).toBe('staleTarget');
        await waitForExit(targetHarness.children);

        // A running session also fails closed when trust is revoked without a frontend stop.
        const runningLookup = createLookup({ environment: { PATH: process.env.PATH ?? '' } });
        const runningPrefs = createUserPreferences({
            'security.workspace.trust.enabled': true,
            'security.workspace.trust.trustedFolders': [pathToFileURL(workspace.workspace).href],
            'nuke.python.basedPyright.serverPath': FAKE_SERVER
        });
        const runningHarness = createService(runningLookup.lookup, { serverPath: '', userPreferences: runningPrefs });
        const running = await runningHarness.service.start('owner-1', startRequest(workspace.workspace), events.emit);
        expect(running.ok).toBe(true);
        const sessionId = running.session!.sessionId;
        expect(
            (
                await runningHarness.service.updateDocument('owner-1', {
                    sessionId,
                    uri: workspace.uri,
                    version: 1,
                    source: 'x = 1\n'
                })
            ).ok
        ).toBe(true);
        runningPrefs.set({
            'security.workspace.trust.enabled': true,
            'security.workspace.trust.trustedFolders': [],
            'nuke.python.basedPyright.serverPath': FAKE_SERVER
        });
        const revokedHover = await runningHarness.service.hover('owner-1', {
            sessionId,
            uri: workspace.uri,
            line: 1,
            column: 1,
            documentVersion: 1
        });
        expect(revokedHover.ok).toBe(false);
        expect(revokedHover.error?.code).toBe('denied');
        await waitForExit(runningHarness.children);
        expect((await runningHarness.service.status('owner-1')).status.state).not.toBe('running');
    });

    it('refuses workspace config that would override the selected Python target', async () => {
        const workspace = makeWorkspace();
        const lookup = createLookup();
        const harness = createService(lookup.lookup);
        const events = createEvents();
        const pyrightConfig = path.join(workspace.workspace, 'pyrightconfig.json');
        fs.writeFileSync(pyrightConfig, '{"venvPath": "..", "venv": "other-env"}\n', 'utf8');
        const rootConflict = await harness.service.start('owner-1', startRequest(workspace.workspace), events.emit);
        expect(rootConflict.ok).toBe(false);
        expect(rootConflict.error?.code).toBe('unsupported');
        expect(rootConflict.error?.message).toContain('overrides the selected Python target');
        expect(harness.calls).toHaveLength(0);
        fs.rmSync(pyrightConfig);

        const pyproject = path.join(workspace.workspace, 'pyproject.toml');
        fs.writeFileSync(pyproject, '[tool.basedpyright]\nvenvPath = "."\nvenv = "other-env"\n', 'utf8');
        const tomlConflict = await harness.service.start('owner-1', startRequest(workspace.workspace), events.emit);
        expect(tomlConflict.ok).toBe(false);
        expect(tomlConflict.error?.code).toBe('unsupported');
        expect(tomlConflict.error?.message).toContain('pyproject.toml');
        expect(harness.calls).toHaveLength(0);

        fs.writeFileSync(pyproject, '[tool.ruff]\nline-length = 100\n[tool.basedpyright]\nreportMissingImports = "none"\n', 'utf8');
        const started = await harness.service.start('owner-1', startRequest(workspace.workspace), events.emit);
        expect(started.ok).toBe(true);
        const sessionId = started.session!.sessionId;

        const nestedDir = path.join(workspace.workspace, 'packages', 'sub');
        fs.mkdirSync(nestedDir, { recursive: true });
        const nestedFile = path.join(nestedDir, 'nested.py');
        fs.writeFileSync(nestedFile, 'x = 1\n', 'utf8');
        fs.writeFileSync(path.join(nestedDir, 'pyrightconfig.json'), '{"venvPath": "..", "venv": "nested-env"}\n', 'utf8');
        const nestedUpdate = await harness.service.updateDocument('owner-1', {
            sessionId,
            uri: pathToFileURL(nestedFile).href,
            version: 1,
            source: 'x = 1\n'
        });
        expect(nestedUpdate.ok).toBe(false);
        expect(nestedUpdate.error?.code).toBe('unsupported');
        expect(nestedUpdate.error?.message).toContain('overrides the selected Python target');

        expect(
            (
                await harness.service.updateDocument('owner-1', {
                    sessionId,
                    uri: workspace.uri,
                    version: 1,
                    source: 'x = 1\n'
                })
            ).ok
        ).toBe(true);
        const rootHover = await harness.service.hover('owner-1', {
            sessionId,
            uri: workspace.uri,
            line: 1,
            column: 1,
            documentVersion: 1
        });
        expect(rootHover.ok).toBe(true);

        fs.writeFileSync(pyrightConfig, '{"venv": "late-env"}\n', 'utf8');
        const lateHover = await harness.service.hover('owner-1', {
            sessionId,
            uri: workspace.uri,
            line: 1,
            column: 1,
            documentVersion: 1
        });
        expect(lateHover.ok).toBe(false);
        expect(lateHover.error?.code).toBe('unsupported');
        expect(lateHover.error?.message).toContain('overrides the selected Python target');
        const failed = await waitForStatus(events.events, (event) => event.sessionId === sessionId && event.status.state === 'failed');
        expect(failed.status.lastError).toContain('overrides the selected Python target');
        expect(
            findDiagnosticsEvent(
                events.events,
                (event) => event.sessionId === sessionId && event.uri === workspace.uri && event.diagnostics.length === 0
            )
        ).toBeDefined();
        expect((await harness.service.status('owner-1')).status.state).toBe('failed');
        await waitForExit(harness.children);
    });

    it('resolves a target-installed server with containment and spawns shell-free with filtered env', async () => {
        const workspace = makeWorkspace();
        const venv = path.join(workspace.root, 'venv');
        const bin = path.join(venv, 'bin');
        fs.mkdirSync(bin, { recursive: true });
        const python = path.join(bin, 'python');
        fs.writeFileSync(python, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
        const server = path.join(bin, 'basedpyright-langserver');
        fs.copyFileSync(FAKE_SERVER, server);
        fs.chmodSync(server, 0o755);
        const pathValue = `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ''}`;
        const lookup = createLookup({
            executable: python,
            envPath: venv,
            environment: { PATH: pathValue, TARGET_ONLY: 'present', NUKE_FAKE_LSP_MARKER: 'alpha' }
        });
        const harness = createService(lookup.lookup, { serverPath: '' });
        const events = createEvents();
        const started = await harness.service.start('owner-1', startRequest(workspace.workspace), events.emit);
        expect(started.ok).toBe(true);
        expect(started.session).toMatchObject({
            targetId: 'target-lsp',
            targetRevision: 'rev-1',
            workspaceRoot: fs.realpathSync(workspace.workspace),
            serverName: 'fake-basedpyright'
        });
        expect(harness.calls).toHaveLength(1);
        expect(harness.calls[0].command).toBe(fs.realpathSync(server));
        expect(harness.calls[0].args).toEqual(['--stdio']);
        expect(harness.calls[0].options).toMatchObject({
            cwd: fs.realpathSync(workspace.workspace),
            shell: false,
            detached: process.platform !== 'win32',
            windowsHide: true
        });
        expect(harness.calls[0].options.env).toEqual({ PATH: pathValue, TARGET_ONLY: 'present', NUKE_FAKE_LSP_MARKER: 'alpha' });
        await expect(harness.service.stop('owner-1', { sessionId: started.session!.sessionId })).resolves.toMatchObject({
            ok: true,
            stopped: true
        });
        await waitForExit(harness.children);

        const outside = path.join(workspace.root, 'outside-langserver');
        fs.copyFileSync(FAKE_SERVER, outside);
        fs.chmodSync(outside, 0o755);
        const venv2 = path.join(workspace.root, 'venv2');
        const bin2 = path.join(venv2, 'bin');
        fs.mkdirSync(bin2, { recursive: true });
        const python2 = path.join(bin2, 'python');
        fs.writeFileSync(python2, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
        fs.symlinkSync(outside, path.join(bin2, 'basedpyright-langserver'));
        lookup.reset({
            executable: python2,
            envPath: venv2,
            environment: { PATH: pathValue }
        });
        const escapeHarness = createService(lookup.lookup, { serverPath: '' });
        const escaped = await escapeHarness.service.start('owner-1', startRequest(workspace.workspace), events.emit);
        expect(escaped.ok).toBe(false);
        expect(escaped.error?.code).toBe('unavailableServer');
        expect(escapeHarness.calls).toHaveLength(0);
    });

    it('serves configuration to the server, refuses server edits, and bounds diagnostics/documents', async () => {
        const workspace = makeWorkspace();
        const lookup = createLookup({
            executable: '/venv/bin/python',
            environment: {
                PATH: process.env.PATH ?? '',
                NUKE_FAKE_LSP_MARKER: 'alpha',
                NUKE_FAKE_LSP_EXPECT_PYTHON_PATH: '/venv/bin/python',
                NUKE_FAKE_LSP_PROBE_APPLY_EDIT: '1'
            }
        });
        const harness = createService(lookup.lookup);
        const events = createEvents();
        const started = await harness.service.start('owner-1', startRequest(workspace.workspace), events.emit);
        expect(started.ok).toBe(true);
        expect(started.session?.serverVersion).toContain('config-ok');
        expect(started.session?.serverVersion).toContain('apply-edit-refused');
        const sessionId = started.session!.sessionId;
        expect(fs.existsSync(path.join(workspace.workspace, 'must-not-be-edited.py'))).toBe(false);

        const unicodeSource = '# 😀 FAKE_ERROR\nx = 1\n';
        const opened = await harness.service.updateDocument('owner-1', {
            sessionId,
            uri: workspace.uri,
            version: 1,
            source: unicodeSource
        });
        expect(opened).toMatchObject({ ok: true, opened: true, version: 1, uri: workspace.uri });
        const diagnosticsEvent = await waitForDiagnostics(
            events.events,
            (event) => event.sessionId === sessionId && event.uri === workspace.uri && event.diagnostics.length > 0
        );
        expect(diagnosticsEvent.version).toBe(1);
        expect(diagnosticsEvent.diagnostics).toEqual([
            {
                severity: 'error',
                code: 'fakeError',
                source: 'fake-lsp',
                message: 'Fake error alpha version 1',
                range: {
                    start: { line: 1, column: 6 },
                    end: { line: 1, column: 16 }
                }
            }
        ]);
        const pulled = await harness.service.diagnostics('owner-1', { sessionId, uri: workspace.uri });
        expect(pulled).toMatchObject({ ok: true, sessionId, uri: workspace.uri, version: 1 });
        expect(pulled.diagnostics).toEqual(diagnosticsEvent.diagnostics);

        const changed = await harness.service.updateDocument('owner-1', {
            sessionId,
            uri: workspace.uri,
            version: 2,
            source: 'FAKE_WARNING\n'
        });
        expect(changed.ok).toBe(true);
        const warningEvent = await waitForDiagnostics(
            events.events,
            (event) =>
                event.sessionId === sessionId &&
                event.uri === workspace.uri &&
                event.version === 2 &&
                event.diagnostics.some((diagnostic) => diagnostic.code === 'fakeWarning')
        );
        expect(warningEvent.diagnostics[0]).toMatchObject({
            severity: 'warning',
            code: 'fakeWarning',
            range: { start: { line: 1, column: 1 }, end: { line: 1, column: 13 } }
        });

        expect(
            (
                await harness.service.updateDocument('owner-1', {
                    sessionId,
                    uri: workspace.uri,
                    version: 2,
                    source: 'again'
                })
            ).error?.code
        ).toBe('staleDocument');
        expect(
            (
                await harness.service.updateDocument('owner-1', {
                    sessionId,
                    uri: workspace.uri,
                    version: 1,
                    source: 'backwards'
                })
            ).error?.code
        ).toBe('staleDocument');

        expect(
            (await harness.service.updateDocument('owner-1', { sessionId, uri: 'untitled:Untitled-1', version: 1, source: '' })).error?.code
        ).toBe('unsupported');
        const textFile = path.join(workspace.workspace, 'notes.txt');
        fs.writeFileSync(textFile, 'notes\n', 'utf8');
        expect(
            (
                await harness.service.updateDocument('owner-1', {
                    sessionId,
                    uri: pathToFileURL(textFile).href,
                    version: 1,
                    source: 'notes'
                })
            ).error?.code
        ).toBe('unsupported');
        const outside = path.join(workspace.root, 'outside.py');
        fs.writeFileSync(outside, 'x = 1\n', 'utf8');
        expect(
            (
                await harness.service.updateDocument('owner-1', {
                    sessionId,
                    uri: pathToFileURL(outside).href,
                    version: 1,
                    source: 'x = 1\n'
                })
            ).error?.code
        ).toBe('denied');
        const symlink = path.join(workspace.workspace, 'link.py');
        fs.symlinkSync(outside, symlink);
        expect(
            (
                await harness.service.updateDocument('owner-1', {
                    sessionId,
                    uri: pathToFileURL(symlink).href,
                    version: 1,
                    source: 'x = 1\n'
                })
            ).error?.code
        ).toBe('denied');
        expect(
            (
                await harness.service.updateDocument('owner-1', {
                    sessionId,
                    uri: pathToFileURL(path.join(workspace.workspace, 'missing.py')).href,
                    version: 1,
                    source: 'x = 1\n'
                })
            ).error?.code
        ).toBe('notFound');
        expect(
            (
                await harness.service.updateDocument('owner-1', {
                    sessionId,
                    uri: workspace.uri,
                    version: 3,
                    source: 'x'.repeat(1024 * 1024 + 1)
                })
            ).error?.code
        ).toBe('failed');
        expect(
            (
                await harness.service.updateDocument('owner-1', {
                    sessionId,
                    uri: workspace.uri,
                    version: 0,
                    source: 'x'
                })
            ).error?.code
        ).toBe('failed');
        expect(
            (await harness.service.updateDocument('owner-1', { sessionId: 'stale', uri: workspace.uri, version: 3, source: 'x' })).error
                ?.code
        ).toBe('staleSession');

        expect(await harness.service.closeDocument('owner-1', { sessionId, uri: workspace.uri })).toEqual({ ok: true });
        await waitForDiagnostics(
            events.events,
            (event) => event.sessionId === sessionId && event.uri === workspace.uri && event.version === 2 && event.diagnostics.length === 0
        );
        expect((await harness.service.diagnostics('owner-1', { sessionId, uri: workspace.uri })).error?.code).toBe('notFound');
        expect(await harness.service.closeDocument('owner-1', { sessionId, uri: workspace.uri })).toEqual({ ok: true });

        const reopened = await harness.service.updateDocument('owner-1', {
            sessionId,
            uri: workspace.uri,
            version: 1,
            source: 'FAKE_ERROR\n'
        });
        expect(reopened.ok).toBe(true);
        const stopped = await harness.service.stop('owner-1', { sessionId });
        expect(stopped).toEqual({ ok: true, stopped: true, sessionId });
        await waitForStatus(events.events, (event) => event.sessionId === sessionId && event.status.state === 'stopped');
        expect(
            findDiagnosticsEvent(
                events.events,
                (event) => event.sessionId === sessionId && event.uri === workspace.uri && event.diagnostics.length === 0
            )
        ).toBeDefined();
        expect((await harness.service.status('owner-1')).status.state).toBe('stopped');
        expect((await harness.service.status('owner-1', { sessionId })).error?.code).toBe('staleSession');
        expect(
            (await harness.service.updateDocument('owner-1', { sessionId, uri: workspace.uri, version: 2, source: 'x' })).error?.code
        ).toBe('staleSession');
        await waitForExit(harness.children);
    });

    it('returns hover, definition, references and handles stale documents and target removal', async () => {
        const workspace = makeWorkspace();
        const lookup = createLookup({ environment: { PATH: process.env.PATH ?? '', NUKE_FAKE_LSP_MARKER: 'alpha' } });
        const harness = createService(lookup.lookup);
        const events = createEvents();
        const started = await harness.service.start('owner-1', startRequest(workspace.workspace), events.emit);
        const sessionId = started.session!.sessionId;
        const source = 'import labmarker\nmade = labmarker.make()\n';
        await harness.service.updateDocument('owner-1', { sessionId, uri: workspace.uri, version: 1, source });
        const hover = await harness.service.hover('owner-1', {
            sessionId,
            uri: workspace.uri,
            line: 2,
            column: 19,
            documentVersion: 1
        });
        expect(hover.ok).toBe(true);
        expect(hover.contents).toEqual(['fake hover alpha version=1 word=make']);
        const definition = await harness.service.definition('owner-1', {
            sessionId,
            uri: workspace.uri,
            line: 2,
            column: 19,
            documentVersion: 1
        });
        expect(definition).toEqual({
            ok: true,
            locations: [
                {
                    uri: workspace.uri,
                    range: {
                        start: { line: 1, column: 1 },
                        end: { line: 1, column: 3 }
                    }
                }
            ]
        });
        const references = await harness.service.references('owner-1', {
            sessionId,
            uri: workspace.uri,
            line: 2,
            column: 19,
            documentVersion: 1
        });
        expect(references.ok).toBe(true);
        expect(references.locations).toHaveLength(2);
        expect(references.locations[0]).toEqual({
            uri: workspace.uri,
            range: { start: { line: 1, column: 1 }, end: { line: 1, column: 2 } }
        });
        expect(references.locations[1].range.start).toEqual({ line: 2, column: 1 });
        expect(
            (
                await harness.service.hover('owner-1', {
                    sessionId: 'wrong',
                    uri: workspace.uri,
                    line: 2,
                    column: 19
                })
            ).error?.code
        ).toBe('staleSession');
        expect(
            (
                await harness.service.hover('owner-1', {
                    sessionId,
                    uri: workspace.uri,
                    line: 2,
                    column: 19,
                    documentVersion: 9
                })
            ).error?.code
        ).toBe('staleDocument');

        lookup.set({ error: 'unavailableTarget' });
        const removed = await harness.service.hover('owner-1', {
            sessionId,
            uri: workspace.uri,
            line: 2,
            column: 19
        });
        expect(removed.ok).toBe(false);
        expect(removed.error?.code).toBe('unavailableTarget');
        const failedStatus = await waitForStatus(
            events.events,
            (event) => event.sessionId === sessionId && event.status.state === 'failed'
        );
        expect(failedStatus.status.lastError).toContain('unavailable');
        expect(
            findDiagnosticsEvent(
                events.events,
                (event) => event.sessionId === sessionId && event.uri === workspace.uri && event.diagnostics.length === 0
            )
        ).toBeDefined();
        expect((await harness.service.status('owner-1')).status.state).toBe('failed');
        expect(
            (await harness.service.updateDocument('owner-1', { sessionId, uri: workspace.uri, version: 2, source: 'x' })).error?.code
        ).toBe('staleSession');
        await waitForExit(harness.children);

        const lookup2 = createLookup({ environment: { PATH: process.env.PATH ?? '', NUKE_FAKE_LSP_HOVER_ERROR: '1' } });
        const harness2 = createService(lookup2.lookup);
        const events2 = createEvents();
        const started2 = await harness2.service.start('owner-1', startRequest(workspace.workspace), events2.emit);
        const sessionId2 = started2.session!.sessionId;
        await harness2.service.updateDocument('owner-1', { sessionId: sessionId2, uri: workspace.uri, version: 1, source });
        const hoverError = await harness2.service.hover('owner-1', {
            sessionId: sessionId2,
            uri: workspace.uri,
            line: 2,
            column: 19
        });
        expect(hoverError.ok).toBe(false);
        expect(hoverError.error).toMatchObject({ code: 'failed', message: 'fake hover failed' });
        lookup2.set({ executable: '/other/venv/bin/python' });
        const changed = await harness2.service.references('owner-1', {
            sessionId: sessionId2,
            uri: workspace.uri,
            line: 2,
            column: 19
        });
        expect(changed.error?.code).toBe('staleTarget');
        await harness2.service.stop('owner-1');
        await waitForExit(harness2.children);
    });

    it('restarts with a new session generation and drops stale replies and events', async () => {
        const workspace = makeWorkspace();
        const lookup = createLookup({
            environment: {
                PATH: process.env.PATH ?? '',
                NUKE_FAKE_LSP_MARKER: 'alpha',
                NUKE_FAKE_LSP_HOVER_DELAY_MS: '300',
                NUKE_FAKE_LSP_DIAG_DELAY_MS: '80'
            }
        });
        const harness = createService(lookup.lookup);
        const events = createEvents();
        const alpha = await harness.service.start('owner-1', startRequest(workspace.workspace), events.emit);
        expect(alpha.ok).toBe(true);
        const alphaId = alpha.session!.sessionId;
        const source = 'import labmarker\nmade = labmarker.make()\nFAKE_ERROR\n';
        await harness.service.updateDocument('owner-1', { sessionId: alphaId, uri: workspace.uri, version: 1, source });
        const delayedHover = harness.service.hover('owner-1', {
            sessionId: alphaId,
            uri: workspace.uri,
            line: 2,
            column: 19,
            documentVersion: 1
        });
        await new Promise((resolve) => setTimeout(resolve, 30));
        lookup.set({
            revision: 'rev-2',
            executable: '/venv2/bin/python',
            environment: {
                PATH: process.env.PATH ?? '',
                NUKE_FAKE_LSP_MARKER: 'beta',
                NUKE_FAKE_LSP_DEFINITION_LINK: '1'
            }
        });
        const beta = await harness.service.start('owner-1', startRequest(workspace.workspace, 'rev-2'), events.emit);
        expect(beta.ok).toBe(true);
        const betaId = beta.session!.sessionId;
        expect(betaId).not.toBe(alphaId);
        expect(beta.session?.targetRevision).toBe('rev-2');
        const oldHover = await delayedHover;
        expect(oldHover.ok).toBe(false);
        expect(['staleSession', 'transportLost']).toContain(oldHover.error?.code);
        expect(
            (
                await harness.service.updateDocument('owner-1', {
                    sessionId: alphaId,
                    uri: workspace.uri,
                    version: 2,
                    source
                })
            ).error?.code
        ).toBe('staleSession');
        await harness.service.updateDocument('owner-1', { sessionId: betaId, uri: workspace.uri, version: 1, source });
        const betaDiagnostics = await waitForDiagnostics(
            events.events,
            (event) =>
                event.sessionId === betaId &&
                event.uri === workspace.uri &&
                event.diagnostics.some((diagnostic) => diagnostic.message.includes('beta'))
        );
        expect(betaDiagnostics.diagnostics[0].message).toContain('beta');
        expect(
            events.events.some(
                (event) =>
                    event.kind === 'diagnostics' &&
                    event.sessionId === betaId &&
                    event.diagnostics.some((diagnostic) => diagnostic.message.includes('alpha'))
            )
        ).toBe(false);
        const betaHover = await harness.service.hover('owner-1', {
            sessionId: betaId,
            uri: workspace.uri,
            line: 2,
            column: 19,
            documentVersion: 1
        });
        expect(betaHover.contents).toEqual(['fake hover beta version=1 word=make']);
        const betaDefinition = await harness.service.definition('owner-1', {
            sessionId: betaId,
            uri: workspace.uri,
            line: 2,
            column: 19,
            documentVersion: 1
        });
        expect(betaDefinition.locations[0].range).toEqual({
            start: { line: 1, column: 3 },
            end: { line: 1, column: 5 }
        });
        await harness.service.stop('owner-1');
        await waitForExit(harness.children);
    });

    it('handles initialization timeout/crash/invalid response and interrupted initialization', async () => {
        const workspace = makeWorkspace();
        const events = createEvents();
        const timeoutLookup = createLookup({
            environment: { PATH: process.env.PATH ?? '', NUKE_FAKE_LSP_HANG_INIT: '1' }
        });
        const timeoutHarness = createService(timeoutLookup.lookup, { initializeTimeoutMs: 150, shutdownGraceMs: 100 });
        const timedOut = await timeoutHarness.service.start('owner-1', startRequest(workspace.workspace), events.emit);
        expect(timedOut.ok).toBe(false);
        expect(timedOut.error?.code).toBe('timeout');
        expect(timedOut.error?.message).toContain('timed out');
        await waitForExit(timeoutHarness.children);
        expect((await timeoutHarness.service.status('owner-1')).status.state).toBe('failed');

        for (const [flag, expectedCode] of [
            ['NUKE_FAKE_LSP_CRASH_INIT', 'failed'],
            ['NUKE_FAKE_LSP_INVALID_INIT', 'failed']
        ] as const) {
            const lookup = createLookup({ environment: { PATH: process.env.PATH ?? '', [flag]: '1' } });
            const harness = createService(lookup.lookup, { shutdownGraceMs: 100 });
            const result = await harness.service.start('owner-1', startRequest(workspace.workspace), events.emit);
            expect(result.ok).toBe(false);
            expect(result.error?.code).toBe(expectedCode);
            await waitForExit(harness.children);
            expect((await harness.service.status('owner-1')).status.state).toBe('failed');
        }

        const interruptLookup = createLookup({
            environment: { PATH: process.env.PATH ?? '', NUKE_FAKE_LSP_HANG_INIT: '1' }
        });
        const interruptHarness = createService(interruptLookup.lookup, { initializeTimeoutMs: 5000, shutdownGraceMs: 100 });
        const starting = interruptHarness.service.start('owner-1', startRequest(workspace.workspace), events.emit);
        await waitFor(() => interruptHarness.calls.length === 1);
        await new Promise((resolve) => setTimeout(resolve, 30));
        const stopResult = await interruptHarness.service.stop('owner-1');
        expect(stopResult).toMatchObject({ ok: true, stopped: true });
        const interrupted = await starting;
        expect(interrupted.ok).toBe(false);
        expect(interrupted.error?.code).toBe('staleSession');
        await waitForExit(interruptHarness.children);
        expect((await interruptHarness.service.status('owner-1')).status.state).toBe('stopped');
    });

    it('handles process death, force-kill shutdown, and session-token stop isolation', async () => {
        const workspace = makeWorkspace();
        const lookup = createLookup({
            environment: { PATH: process.env.PATH ?? '', NUKE_FAKE_LSP_EXIT_ON_HOVER: '1' }
        });
        const harness = createService(lookup.lookup, { shutdownGraceMs: 100 });
        const events = createEvents();
        const started = await harness.service.start('owner-1', startRequest(workspace.workspace), events.emit);
        const sessionId = started.session!.sessionId;
        await harness.service.updateDocument('owner-1', {
            sessionId,
            uri: workspace.uri,
            version: 1,
            source: 'FAKE_ERROR\n'
        });
        const hover = await harness.service.hover('owner-1', {
            sessionId,
            uri: workspace.uri,
            line: 1,
            column: 1,
            documentVersion: 1
        });
        expect(hover.ok).toBe(false);
        expect(hover.error?.code).toBe('transportLost');
        const failed = await waitForStatus(events.events, (event) => event.sessionId === sessionId && event.status.state === 'failed');
        expect(failed.status.lastError).toContain('lost');
        expect((await harness.service.status('owner-1')).status.state).toBe('failed');
        expect(
            findDiagnosticsEvent(
                events.events,
                (event) => event.sessionId === sessionId && event.uri === workspace.uri && event.diagnostics.length === 0
            )
        ).toBeDefined();
        await waitForExit(harness.children);

        const forceLookup = createLookup({
            environment: {
                PATH: process.env.PATH ?? '',
                NUKE_FAKE_LSP_IGNORE_SHUTDOWN: '1',
                NUKE_FAKE_LSP_IGNORE_SIGTERM: '1'
            }
        });
        const forceHarness = createService(forceLookup.lookup, { shutdownGraceMs: 80 });
        const forceEvents = createEvents();
        const forceStarted = await forceHarness.service.start('owner-1', startRequest(workspace.workspace), forceEvents.emit);
        const forceId = forceStarted.session!.sessionId;
        await forceHarness.service.updateDocument('owner-1', {
            sessionId: forceId,
            uri: workspace.uri,
            version: 1,
            source: 'FAKE_ERROR\n'
        });
        expect((await forceHarness.service.stop('owner-1', { sessionId: 'wrong-token' })).error?.code).toBe('staleSession');
        expect((await forceHarness.service.status('owner-1')).status.state).toBe('running');
        const forceStop = await forceHarness.service.stop('owner-1', { sessionId: forceId });
        expect(forceStop).toEqual({ ok: true, stopped: true, sessionId: forceId });
        await waitForExit(forceHarness.children);
        expect(forceHarness.children[0].signalCode === 'SIGKILL' || forceHarness.children[0].exitCode !== null).toBe(true);
        const stoppedEvent = await waitForStatus(
            forceEvents.events,
            (event) => event.sessionId === forceId && event.status.state === 'stopped'
        );
        expect(stoppedEvent.status.state).toBe('stopped');
        expect(
            findDiagnosticsEvent(
                forceEvents.events,
                (event) => event.sessionId === forceId && event.uri === workspace.uri && event.diagnostics.length === 0
            )
        ).toBeDefined();
        expect(await forceHarness.service.stop('owner-1')).toEqual({ ok: true, stopped: false });
        expect((await forceHarness.service.stop('owner-1', { sessionId: forceId })).error?.code).toBe('staleSession');
    });

    it('previews rename edits without writing files and rejects unsafe edits', async () => {
        const workspace = makeWorkspace();
        const lookup = createLookup();
        const harness = createService(lookup.lookup, { shutdownGraceMs: 100 });
        const events = createEvents();
        const started = await harness.service.start('owner-1', startRequest(workspace.workspace), events.emit);
        const sessionId = started.session!.sessionId;
        const source = 'x = 1\ny = 2\n';
        await harness.service.updateDocument('owner-1', {
            sessionId,
            uri: workspace.uri,
            version: 7,
            source
        });
        const preview = await harness.service.rename('owner-1', {
            sessionId,
            uri: workspace.uri,
            line: 1,
            column: 1,
            documentVersion: 7,
            newName: 'rescaled'
        });
        expect(preview.ok).toBe(true);
        expect(preview.applied).toBe(false);
        expect(preview.blockedReason).toContain('Rename preview only');
        expect(preview.totalEdits).toBe(2);
        expect(preview.files).toEqual([
            {
                uri: workspace.uri,
                documentVersion: 7,
                open: true,
                edits: [
                    {
                        range: { start: { line: 1, column: 1 }, end: { line: 1, column: 2 } },
                        newText: 'rescaled'
                    },
                    {
                        range: { start: { line: 2, column: 1 }, end: { line: 2, column: 2 } },
                        newText: 'rescaled'
                    }
                ]
            }
        ]);
        expect(fs.readFileSync(workspace.file, 'utf8')).toBe('# on disk\n');
        expect(
            (
                await harness.service.rename('owner-1', {
                    sessionId,
                    uri: workspace.uri,
                    line: 1,
                    column: 1,
                    documentVersion: 6,
                    newName: 'rescaled'
                })
            ).error?.code
        ).toBe('staleDocument');
        expect(
            (
                await harness.service.rename('owner-1', {
                    sessionId,
                    uri: workspace.uri,
                    line: 1,
                    column: 1,
                    documentVersion: 7,
                    newName: 'bad name'
                })
            ).error?.code
        ).toBe('failed');
        await harness.service.stop('owner-1');
        await waitForExit(harness.children);

        const restartWithRenameMode = async (mode: string) => {
            lookup.set({
                environment: {
                    PATH: process.env.PATH ?? '',
                    NUKE_FAKE_LSP_RENAME_MODE: mode
                }
            });
            const harnessMode = createService(lookup.lookup, { shutdownGraceMs: 100 });
            const eventsMode = createEvents();
            const startedMode = await harnessMode.service.start('owner-1', startRequest(workspace.workspace), eventsMode.emit);
            expect(startedMode.ok).toBe(true);
            const id = startedMode.session!.sessionId;
            await harnessMode.service.updateDocument('owner-1', {
                sessionId: id,
                uri: workspace.uri,
                version: 3,
                source
            });
            return { harnessMode, id };
        };

        const documentChanges = await restartWithRenameMode('documentChanges');
        const documentChangePreview = await documentChanges.harnessMode.service.rename('owner-1', {
            sessionId: documentChanges.id,
            uri: workspace.uri,
            line: 1,
            column: 1,
            documentVersion: 3,
            newName: 'doc_changed'
        });
        expect(documentChangePreview.ok).toBe(true);
        expect(documentChangePreview.files[0].documentVersion).toBe(3);
        expect(documentChangePreview.applied).toBe(false);
        await documentChanges.harnessMode.service.stop('owner-1');
        await waitForExit(documentChanges.harnessMode.children);

        const stale = await restartWithRenameMode('stale');
        const stalePreview = await stale.harnessMode.service.rename('owner-1', {
            sessionId: stale.id,
            uri: workspace.uri,
            line: 1,
            column: 1,
            documentVersion: 3,
            newName: 'stale_name'
        });
        expect(stalePreview.ok).toBe(false);
        expect(stalePreview.error?.code).toBe('staleDocument');
        await stale.harnessMode.service.stop('owner-1');
        await waitForExit(stale.harnessMode.children);

        const outsideFile = path.join(workspace.root, 'outside.py');
        fs.writeFileSync(outsideFile, 'x = 1\n', 'utf8');
        const outside = await restartWithRenameMode('outside');
        const outsidePreview = await outside.harnessMode.service.rename('owner-1', {
            sessionId: outside.id,
            uri: workspace.uri,
            line: 1,
            column: 1,
            documentVersion: 3,
            newName: 'outside_name'
        });
        expect(outsidePreview.ok).toBe(false);
        expect(outsidePreview.error?.code).toBe('denied');
        expect(fs.readFileSync(outsideFile, 'utf8')).toBe('x = 1\n');
        await outside.harnessMode.service.stop('owner-1');
        await waitForExit(outside.harnessMode.children);

        const fileOperation = await restartWithRenameMode('fileOperation');
        const operationPreview = await fileOperation.harnessMode.service.rename('owner-1', {
            sessionId: fileOperation.id,
            uri: workspace.uri,
            line: 1,
            column: 1,
            documentVersion: 3,
            newName: 'file_op'
        });
        expect(operationPreview.ok).toBe(false);
        expect(operationPreview.error?.code).toBe('unsupported');
        await fileOperation.harnessMode.service.stop('owner-1');
        await waitForExit(fileOperation.harnessMode.children);

        const nullEdit = await restartWithRenameMode('null');
        const nullPreview = await nullEdit.harnessMode.service.rename('owner-1', {
            sessionId: nullEdit.id,
            uri: workspace.uri,
            line: 1,
            column: 1,
            documentVersion: 3,
            newName: 'null_name'
        });
        expect(nullPreview).toMatchObject({ ok: true, applied: false, files: [], totalEdits: 0 });
        await nullEdit.harnessMode.service.stop('owner-1');
        await waitForExit(nullEdit.harnessMode.children);

        fs.chmodSync(workspace.file, 0o444);
        const readOnly = await restartWithRenameMode('changes');
        const readOnlyPreview = await readOnly.harnessMode.service.rename('owner-1', {
            sessionId: readOnly.id,
            uri: workspace.uri,
            line: 1,
            column: 1,
            documentVersion: 3,
            newName: 'read_only_name'
        });
        expect(readOnlyPreview.ok).toBe(false);
        expect(readOnlyPreview.error?.code).toBe('denied');
        expect(readOnlyPreview.error?.message).toContain('read-only');
        expect(fs.readFileSync(workspace.file, 'utf8')).toBe('# on disk\n');
        fs.chmodSync(workspace.file, 0o644);
        await readOnly.harnessMode.service.stop('owner-1');
        await waitForExit(readOnly.harnessMode.children);
    });

    it('isolates sessions by owner and stops only owned processes', async () => {
        const workspace = makeWorkspace();
        const lookup = createLookup();
        const harness = createService(lookup.lookup, { shutdownGraceMs: 100 });
        const eventsA = createEvents();
        const eventsB = createEvents();
        const startedA = await harness.service.start('owner-a', startRequest(workspace.workspace), eventsA.emit);
        const startedB = await harness.service.start('owner-b', startRequest(workspace.workspace), eventsB.emit);
        expect(startedA.ok && startedB.ok).toBe(true);
        await harness.service.updateDocument('owner-a', {
            sessionId: startedA.session!.sessionId,
            uri: workspace.uri,
            version: 1,
            source: 'x = 1\n'
        });
        await harness.service.updateDocument('owner-b', {
            sessionId: startedB.session!.sessionId,
            uri: workspace.uri,
            version: 1,
            source: 'y = 2\n'
        });
        expect((await harness.service.stop('owner-a')).stopped).toBe(true);
        await waitForExit(harness.children.slice(0, 1));
        expect(harness.children[1].exitCode === null && harness.children[1].signalCode === null).toBe(true);
        expect((await harness.service.status('owner-b')).status.state).toBe('running');
        const hoverB = await harness.service.hover('owner-b', {
            sessionId: startedB.session!.sessionId,
            uri: workspace.uri,
            line: 1,
            column: 1
        });
        expect(hoverB.ok).toBe(true);
        await harness.service.disposeOwner('owner-b');
        await waitForExit(harness.children);
        expect((await harness.service.status('owner-b')).status.state).toBe('stopped');
    });
});
