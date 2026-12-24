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

import { describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { FileUri } from '@theia/core/lib/common/file-uri';
import { NotebookServerEvent, StartSessionRequest } from '../common/nuke-notebook-protocol';
import type { PythonTargetResolution } from 'nuke-core/lib/common/python-target-protocol';
import { NotebookSessionSupervisor } from './notebook-session-supervisor';
import { createNotebookConnectionService, NotebookConnectionService, PythonTargetLookup } from './nuke-notebook-backend-service';

const targetRef = {
    id: 'py-1',
    kind: 'venv' as const,
    displayName: 'Project venv',
    pythonVersion: '3.13.0',
    revision: 'rev-1'
};

const resolution: PythonTargetResolution = {
    target: targetRef,
    launch: {
        targetId: 'py-1',
        revision: 'rev-1',
        executable: '/secret/path/to/venv/bin/python',
        kind: 'venv',
        cwdPolicy: 'document',
        environment: { PATH: '/secret/bin', VIRTUAL_ENV: '/secret/venv' }
    }
};

function startRequest(overrides: Partial<StartSessionRequest> = {}): StartSessionRequest {
    return {
        document: {
            workspaceId: 'ws',
            uri: 'file:///workspace/a.ipynb',
            modelId: 'model-1',
            revision: 1
        },
        targetId: 'py-1',
        targetRevision: 'rev-1',
        cwd: '/workspace',
        workspaceTrusted: true,
        workspaceRoot: '/workspace',
        ...overrides
    };
}

function createStubSupervisor() {
    return {
        isHelperAvailable: vi.fn(() => true),
        startSession: vi.fn(),
        executeBatch: vi.fn(),
        interrupt: vi.fn(),
        restart: vi.fn(),
        shutdown: vi.fn(),
        disposeOwner: vi.fn(async () => undefined)
    };
}

describe('NotebookConnectionService', () => {
    it('reports readiness from the helper script without spawning', async () => {
        const supervisor = createStubSupervisor();
        const lookup: PythonTargetLookup = { resolveExactTarget: vi.fn() };
        const previousProfile = process.env.NUKE_PLUGIN_PROFILE;
        let lastService: NotebookConnectionService | undefined;
        try {
            const profiles: Array<[string | undefined, string, boolean]> = [
                [undefined, 'legacy', false],
                ['legacy', 'legacy', false],
                ['bridge', 'bridge', false],
                ['native', 'native', true],
                ['native-with-python', 'native-with-python', true],
                ['minimal', 'minimal', false]
            ];
            for (const [envValue, expectedProfile, nativeExecution] of profiles) {
                if (envValue === undefined) {
                    delete process.env.NUKE_PLUGIN_PROFILE;
                } else {
                    process.env.NUKE_PLUGIN_PROFILE = envValue;
                }
                // Each connection resolves its profile once at creation.
                const service = new NotebookConnectionService(
                    supervisor as unknown as NotebookSessionSupervisor,
                    lookup,
                    { onEvent: vi.fn() },
                    'owner-fixed'
                );
                lastService = service;
                expect(await service.getReadiness(), `profile ${String(envValue)}`).toEqual({
                    ready: nativeExecution,
                    message: nativeExecution
                        ? 'Local Python helper available'
                        : `Native notebook execution is off in the "${expectedProfile}" plugin profile.`,
                    profile: expectedProfile,
                    nativeExecution
                });
                if (nativeExecution) {
                    // A disabled connection must not allow execution even if
                    // the ambient environment changes later.
                    process.env.NUKE_PLUGIN_PROFILE = 'legacy';
                    expect((await service.getReadiness()).nativeExecution).toBe(true);
                } else {
                    process.env.NUKE_PLUGIN_PROFILE = 'native';
                    expect((await service.getReadiness()).nativeExecution).toBe(false);
                }
            }
        } finally {
            if (previousProfile === undefined) {
                delete process.env.NUKE_PLUGIN_PROFILE;
            } else {
                process.env.NUKE_PLUGIN_PROFILE = previousProfile;
            }
        }
        expect(lastService?.ownerId).toBe('owner-fixed');
        process.env.NUKE_PLUGIN_PROFILE = 'unknown';
        try {
            expect(
                () =>
                    new NotebookConnectionService(
                        supervisor as unknown as NotebookSessionSupervisor,
                        lookup,
                        { onEvent: vi.fn() },
                        'owner-fixed'
                    )
            ).toThrow(/Unknown plugin profile/);
        } finally {
            if (previousProfile === undefined) {
                delete process.env.NUKE_PLUGIN_PROFILE;
            } else {
                process.env.NUKE_PLUGIN_PROFILE = previousProfile;
            }
        }
        const unavailableService = new NotebookConnectionService(
            supervisor as unknown as NotebookSessionSupervisor,
            lookup,
            { onEvent: vi.fn() },
            'owner-fixed',
            { profile: 'native', nativeExecution: true }
        );
        supervisor.isHelperAvailable.mockReturnValue(false);
        const unavailable = await unavailableService.getReadiness();
        expect(unavailable.ready).toBe(false);
        expect(unavailable.nativeExecution).toBe(true);
        expect(unavailable.message).toBeTruthy();
        expect(supervisor.startSession).not.toHaveBeenCalled();
        expect(lookup.resolveExactTarget).not.toHaveBeenCalled();
    });

    it('resolves the exact target and forwards start request and events', async () => {
        const supervisor = createStubSupervisor();
        const session = { sessionId: 'session-1', generation: 1 };
        supervisor.startSession.mockResolvedValue({ ok: true, session, target: targetRef });
        const lookup: PythonTargetLookup = {
            resolveExactTarget: vi.fn(async () => resolution)
        };
        const client = { onEvent: vi.fn() };
        const service = new NotebookConnectionService(supervisor as unknown as NotebookSessionSupervisor, lookup, client, undefined, {
            profile: 'native',
            nativeExecution: true
        });
        expect(service.ownerId).toMatch(/^[0-9a-f-]{36}$/);
        const request = startRequest();
        const result = await service.startSession(request);
        expect(result).toEqual({ ok: true, session, target: targetRef });
        expect(lookup.resolveExactTarget).toHaveBeenCalledWith('py-1', 'rev-1');
        expect(supervisor.startSession).toHaveBeenCalledTimes(1);
        const [ownerId, forwarded, emit] = supervisor.startSession.mock.calls[0] as [
            string,
            Record<string, unknown>,
            (event: NotebookServerEvent) => void
        ];
        expect(ownerId).toBe(service.ownerId);
        expect(forwarded).toMatchObject({
            document: request.document,
            targetId: 'py-1',
            targetRevision: 'rev-1',
            cwd: '/workspace',
            workspaceTrusted: true,
            workspaceRoot: '/workspace',
            executable: '/secret/path/to/venv/bin/python',
            environment: { PATH: '/secret/bin', VIRTUAL_ENV: '/secret/venv' },
            target: targetRef
        });
        const event: NotebookServerEvent = {
            schema: 1,
            sequence: 1,
            sessionId: 'session-1',
            generation: 1,
            kind: 'sessionStatus',
            status: 'ready'
        };
        emit(event);
        expect(client.onEvent).toHaveBeenCalledWith(event);
        // A throwing client callback must not escape into the supervisor.
        client.onEvent.mockImplementation(() => {
            throw new Error('client disconnected');
        });
        expect(() => emit(event)).not.toThrow();
    });

    it('denies untrusted workspaces before target lookup', async () => {
        const supervisor = createStubSupervisor();
        const lookup: PythonTargetLookup = { resolveExactTarget: vi.fn() };
        const service = new NotebookConnectionService(
            supervisor as unknown as NotebookSessionSupervisor,
            lookup,
            { onEvent: vi.fn() },
            'owner',
            { profile: 'native', nativeExecution: true }
        );
        const result = await service.startSession(startRequest({ workspaceTrusted: false }));
        expect(result.ok).toBe(false);
        expect(result.error?.code).toBe('denied');
        expect(lookup.resolveExactTarget).not.toHaveBeenCalled();
        expect(supervisor.startSession).not.toHaveBeenCalled();
    });

    it('rejects stale, unavailable, malformed, and throwing target lookups without leaking details', async () => {
        const supervisor = createStubSupervisor();
        const serviceWith = (lookup: PythonTargetLookup): NotebookConnectionService =>
            new NotebookConnectionService(supervisor as unknown as NotebookSessionSupervisor, lookup, { onEvent: vi.fn() }, 'owner', {
                profile: 'native',
                nativeExecution: true
            });

        const stale = await serviceWith({
            resolveExactTarget: async () => ({ error: 'staleTarget', message: 'path /secret/executable moved' })
        }).startSession(startRequest());
        expect(stale.error?.code).toBe('staleTarget');
        expect(stale.error?.message).not.toContain('/secret');

        const missing = await serviceWith({
            resolveExactTarget: async () => ({ error: 'unavailableTarget', message: '/secret/path missing' })
        }).startSession(startRequest());
        expect(missing.error?.code).toBe('unavailableTarget');
        expect(missing.error?.message).not.toContain('/secret');

        const noLaunch = await serviceWith({
            resolveExactTarget: async () => ({ target: targetRef })
        }).startSession(startRequest());
        expect(noLaunch.error?.code).toBe('unavailableTarget');

        const emptyExecutable = await serviceWith({
            resolveExactTarget: async () => ({ ...resolution, launch: { ...resolution.launch!, executable: '   ' } })
        }).startSession(startRequest());
        expect(emptyExecutable.error?.code).toBe('unavailableTarget');

        const mismatch = await serviceWith({
            resolveExactTarget: async () => ({
                ...resolution,
                target: { ...targetRef, revision: 'rev-other' }
            })
        }).startSession(startRequest());
        expect(mismatch.error?.code).toBe('staleTarget');

        const thrown = await serviceWith({
            resolveExactTarget: async () => {
                throw new Error('/secret/executable exploded');
            }
        }).startSession(startRequest());
        expect(thrown.error?.code).toBe('unavailableTarget');
        expect(thrown.error?.message).not.toContain('/secret');

        const supervisorFailure = createStubSupervisor();
        supervisorFailure.startSession.mockRejectedValue(new Error('/secret/executable failed'));
        const failing = new NotebookConnectionService(
            supervisorFailure as unknown as NotebookSessionSupervisor,
            { resolveExactTarget: async () => resolution },
            { onEvent: vi.fn() },
            'owner',
            { profile: 'native', nativeExecution: true }
        );
        const failed = await failing.startSession(startRequest());
        expect(failed.error?.code).toBe('unavailableTarget');
        expect(failed.error?.message).not.toContain('/secret');
        expect(supervisor.startSession).not.toHaveBeenCalled();
    });

    it('forwards batch/action calls with the connection owner and disposes on close', async () => {
        const supervisor = createStubSupervisor();
        const session = { sessionId: 'session-1', generation: 1 };
        const document = startRequest().document;
        supervisor.executeBatch.mockResolvedValue({ ok: true, runId: 'run-1' });
        supervisor.interrupt.mockResolvedValue({ ok: true });
        supervisor.restart.mockResolvedValue({ ok: true, generation: 2 });
        supervisor.shutdown.mockResolvedValue({ ok: true });
        const client = { onEvent: vi.fn() };
        const service = new NotebookConnectionService(
            supervisor as unknown as NotebookSessionSupervisor,
            { resolveExactTarget: vi.fn() },
            client,
            'owner-7'
        );
        const executeRequest = {
            session,
            document,
            runId: 'run-1',
            cells: [{ cell: { handle: 1, sourceVersion: 1 }, source: '1', language: 'python' }],
            stopOnError: true
        };
        expect(await service.executeBatch(executeRequest)).toEqual({ ok: true, runId: 'run-1' });
        expect(supervisor.executeBatch).toHaveBeenCalledWith('owner-7', executeRequest);
        const action = { session, document };
        expect(await service.interrupt(action)).toEqual({ ok: true });
        expect(supervisor.interrupt).toHaveBeenCalledWith('owner-7', action);
        expect(await service.restart(action)).toEqual({ ok: true, generation: 2 });
        expect(supervisor.restart).toHaveBeenCalledWith('owner-7', action);
        expect(await service.shutdown(action)).toEqual({ ok: true });
        expect(supervisor.shutdown).toHaveBeenCalledWith('owner-7', action);
        await service.disposeOwner();
        expect(supervisor.disposeOwner).toHaveBeenCalledWith('owner-7');
        await service.onDidClose();
        expect(supervisor.disposeOwner).toHaveBeenCalledTimes(2);
        expect(client.onEvent).not.toHaveBeenCalled();

        const created = createNotebookConnectionService(
            supervisor as unknown as NotebookSessionSupervisor,
            { resolveExactTarget: vi.fn() },
            client
        );
        expect(created.service).toBeInstanceOf(NotebookConnectionService);
        await created.dispose();
        expect(supervisor.disposeOwner).toHaveBeenCalledWith(created.service.ownerId);
    });

    it('delegates conditional notebook file replacement to the file writer', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-notebook-service-writer-'));
        try {
            const target = path.join(dir, 'notebook.ipynb');
            const original = '{"cells":[],"metadata":{"version":1}}\n';
            const replacement = '{"cells":[{"cell_type":"markdown","source":["next"]}],"metadata":{"version":2}}\n';
            fs.writeFileSync(target, original);
            const service = new NotebookConnectionService(
                createStubSupervisor() as unknown as NotebookSessionSupervisor,
                { resolveExactTarget: vi.fn() },
                { onEvent: vi.fn() },
                'owner-files'
            );
            const version = await service.readFileVersion({ uri: FileUri.create(target).toString() });
            expect(version.ok).toBe(true);
            expect(version.version?.token).toMatch(/^[0-9a-f]{64}$/);
            const expected = version.version!;

            const result = await service.replaceFileConditional({
                uri: FileUri.create(target).toString(),
                content: replacement,
                expected
            });
            expect(result).toEqual({ ok: true });
            expect(fs.readFileSync(target, 'utf8')).toBe(replacement);

            const stale = await service.replaceFileConditional({
                uri: FileUri.create(target).toString(),
                content: original,
                expected
            });
            expect(stale).toMatchObject({ ok: false, code: 'modified' });
            expect(fs.readFileSync(target, 'utf8')).toBe(replacement);
            expect(fs.readdirSync(dir)).toEqual([path.basename(target)]);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
