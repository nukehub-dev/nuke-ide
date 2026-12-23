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

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    NukePythonClient,
    PythonExitEvent,
    PythonOutputEvent,
    PythonReplExecuteRequest,
    PythonReplStartRequest,
    PythonRunRequest,
    PytestRequest
} from '../common/nuke-python-protocol';
import { createNukePythonConnectionService, NukePythonConnectionService, NukePythonServices } from './nuke-python-backend-service';
import { PythonEventEmitter } from './python-process-utils';
import { PythonTargetLookup } from './python-target-lookup';

function createFakes() {
    const emitters: { ownerId: string; emit: PythonEventEmitter }[] = [];
    const makeEmitter = (ownerId: string) => (emit: PythonEventEmitter) => {
        emitters.push({ ownerId, emit });
        return emit;
    };
    const runs = {
        run: vi.fn(async (ownerId: string, _request: PythonRunRequest, emit: PythonEventEmitter) => {
            emitters.push({ ownerId, emit });
            return { ok: true, runId: 'run-1' };
        }),
        stop: vi.fn(async () => ({ ok: true, stopped: [] as string[] })),
        disposeOwner: vi.fn(async () => undefined)
    };
    const repls = {
        start: vi.fn(async (ownerId: string, _request: PythonReplStartRequest, emit?: PythonEventEmitter) => {
            if (emit) {
                emitters.push({ ownerId, emit });
            }
            return { ok: true, replId: 'repl-1' };
        }),
        execute: vi.fn(async (ownerId: string, _request: PythonReplExecuteRequest, emit?: PythonEventEmitter) => {
            if (emit) {
                emitters.push({ ownerId, emit });
            }
            return { ok: true };
        }),
        stop: vi.fn(async () => ({ ok: true, stopped: [] as string[] })),
        disposeOwner: vi.fn(async () => undefined)
    };
    const ruff = {
        format: vi.fn(async () => ({ ok: true, changed: false, source: 'x = 1\n' })),
        lint: vi.fn(async () => ({ ok: true, diagnostics: [] }))
    };
    const pytest = {
        discover: vi.fn(async (ownerId: string, _request: PytestRequest, emit: PythonEventEmitter) => {
            emitters.push({ ownerId, emit });
            return { ok: true, tests: [] };
        }),
        run: vi.fn(async (ownerId: string, _request: PytestRequest, emit: PythonEventEmitter) => {
            emitters.push({ ownerId, emit });
            return { ok: true, events: [], exitCode: 0 };
        }),
        stop: vi.fn(async () => ({ ok: true, stopped: [] as string[] })),
        disposeOwner: vi.fn(async () => undefined)
    };
    const intelligence = {
        complete: vi.fn(async () => ({ ok: true, items: [{ label: 'print' }] })),
        hover: vi.fn(async () => ({ ok: true, contents: ['def sqrt'] })),
        definition: vi.fn(async () => ({ ok: true, locations: [] }))
    };
    const languageServer = {
        start: vi.fn(async (ownerId: string, request: unknown, emit: (event: unknown) => void) => {
            emitters.push({ ownerId, emit: emit as never });
            return { ok: true, session: { sessionId: 'session-1', targetId: 't', targetRevision: 'r', workspaceRoot: '/w' } };
        }),
        stop: vi.fn(async () => ({ ok: true, stopped: true, sessionId: 'session-1' })),
        status: vi.fn(async () => ({ ok: true, status: { state: 'running', sessionId: 'session-1' } })),
        updateDocument: vi.fn(async () => ({ ok: true })),
        closeDocument: vi.fn(async () => ({ ok: true })),
        hover: vi.fn(async () => ({ ok: true, contents: ['def f()'] })),
        definition: vi.fn(async () => ({ ok: true, locations: [] })),
        references: vi.fn(async () => ({ ok: true, locations: [] })),
        rename: vi.fn(async () => ({ ok: true, applied: false, files: [], totalEdits: 0 })),
        diagnostics: vi.fn(async () => ({ ok: true, diagnostics: [] })),
        disposeOwner: vi.fn(async () => undefined)
    };
    const services = { runs, repls, ruff, pytest, intelligence, languageServer } as unknown as NukePythonServices;
    const lookup: PythonTargetLookup = { resolveExactTarget: vi.fn() };
    return { services, lookup, runs, repls, ruff, pytest, intelligence, languageServer, emitters, makeEmitter };
}

const savedProfile = process.env.NUKE_PLUGIN_PROFILE;

afterEach(() => {
    if (savedProfile === undefined) {
        delete process.env.NUKE_PLUGIN_PROFILE;
    } else {
        process.env.NUKE_PLUGIN_PROFILE = savedProfile;
    }
});

describe('NukePythonConnectionService', () => {
    it('derives owner identity per connection and reports profile info', async () => {
        const fakes = createFakes();
        const client: NukePythonClient = { onOutput: vi.fn(), onExit: vi.fn() };
        const generated = new NukePythonConnectionService(fakes.services, fakes.lookup, client);
        expect(generated.ownerId).toMatch(/^[0-9a-f-]{36}$/);
        const fixed = new NukePythonConnectionService(fakes.services, fakes.lookup, client, 'owner-fixed');
        expect(fixed.ownerId).toBe('owner-fixed');

        process.env.NUKE_PLUGIN_PROFILE = 'native';
        expect(await fixed.getProfileInfo()).toEqual({ profile: 'native', nukeToolsActive: true });
        process.env.NUKE_PLUGIN_PROFILE = 'bridge';
        expect(await fixed.getProfileInfo()).toEqual({ profile: 'bridge', nukeToolsActive: true });
        process.env.NUKE_PLUGIN_PROFILE = 'legacy';
        expect(await fixed.getProfileInfo()).toEqual({ profile: 'legacy', nukeToolsActive: false });
        process.env.NUKE_PLUGIN_PROFILE = 'native-with-python';
        expect(await fixed.getProfileInfo()).toEqual({ profile: 'native-with-python', nukeToolsActive: false });
        process.env.NUKE_PLUGIN_PROFILE = 'minimal';
        expect(await fixed.getProfileInfo()).toEqual({ profile: 'minimal', nukeToolsActive: false });
        delete process.env.NUKE_PLUGIN_PROFILE;
        expect(await fixed.getProfileInfo()).toEqual({ profile: 'legacy', nukeToolsActive: false });
        process.env.NUKE_PLUGIN_PROFILE = 'unexpected';
        expect(await fixed.getProfileInfo()).toEqual({ profile: 'legacy', nukeToolsActive: false });
    });

    it('delegates run, REPL, Ruff and pytest methods with owner scoping and client event routing', async () => {
        const fakes = createFakes();
        const outputEvents: PythonOutputEvent[] = [];
        const exitEvents: PythonExitEvent[] = [];
        const client: NukePythonClient = {
            onOutput: vi.fn((event: PythonOutputEvent) => outputEvents.push(event)),
            onExit: vi.fn((event: PythonExitEvent) => exitEvents.push(event))
        };
        const service = new NukePythonConnectionService(fakes.services, fakes.lookup, client, 'owner-1');
        const runRequest: PythonRunRequest = {
            targetId: 't',
            targetRevision: 'r',
            scriptPath: '/workspace/a.py',
            args: [],
            cwd: '/workspace'
        };
        expect(await service.runFile(runRequest)).toEqual({ ok: true, runId: 'run-1' });
        expect(fakes.runs.run).toHaveBeenCalledWith('owner-1', runRequest, expect.any(Function));

        const startRequest: PythonReplStartRequest = {
            targetId: 't',
            targetRevision: 'r',
            replId: 'repl-1',
            cwd: '/workspace'
        };
        expect(await service.startRepl(startRequest)).toEqual({ ok: true, replId: 'repl-1' });
        expect(fakes.repls.start).toHaveBeenCalledWith('owner-1', startRequest, expect.any(Function));
        const executeRequest: PythonReplExecuteRequest = { replId: 'repl-1', source: 'print(1)' };
        expect(await service.executeRepl(executeRequest)).toEqual({ ok: true });
        expect(fakes.repls.execute).toHaveBeenCalledWith('owner-1', executeRequest, expect.any(Function));

        const formatRequest = { targetId: 't', targetRevision: 'r', source: 'x = 1\n' };
        expect(await service.format(formatRequest)).toEqual({ ok: true, changed: false, source: 'x = 1\n' });
        expect(fakes.ruff.format).toHaveBeenCalledWith(formatRequest);
        const lintRequest = { targetId: 't', targetRevision: 'r', source: 'x = 1\n' };
        expect(await service.lint(lintRequest)).toEqual({ ok: true, diagnostics: [] });
        expect(fakes.ruff.lint).toHaveBeenCalledWith(lintRequest);

        const pytestRequest: PytestRequest = {
            targetId: 't',
            targetRevision: 'r',
            workspaceRoot: '/workspace',
            cwd: '/workspace',
            targets: ['tests']
        };
        expect(await service.discoverTests(pytestRequest)).toEqual({ ok: true, tests: [] });
        expect(await service.runTests(pytestRequest)).toEqual({ ok: true, events: [], exitCode: 0 });
        expect(fakes.pytest.discover).toHaveBeenCalledWith('owner-1', pytestRequest, expect.any(Function));
        expect(fakes.pytest.run).toHaveBeenCalledWith('owner-1', pytestRequest, expect.any(Function));

        const intelligenceRequest = { targetId: 't', targetRevision: 'r', source: 'pri', line: 1, column: 4 };
        expect(await service.complete(intelligenceRequest)).toEqual({ ok: true, items: [{ label: 'print' }] });
        expect(fakes.intelligence.complete).toHaveBeenCalledWith(intelligenceRequest);
        expect(await service.hover(intelligenceRequest)).toEqual({ ok: true, contents: ['def sqrt'] });
        expect(fakes.intelligence.hover).toHaveBeenCalledWith(intelligenceRequest);
        expect(await service.definition(intelligenceRequest)).toEqual({ ok: true, locations: [] });
        expect(fakes.intelligence.definition).toHaveBeenCalledWith(intelligenceRequest);

        const emit = fakes.emitters[0].emit;
        const output: PythonOutputEvent = {
            schema: 1,
            id: 'run-1',
            kind: 'file',
            stream: 'stdout',
            text: 'hello\n'
        };
        const exit: PythonExitEvent = { schema: 1, id: 'run-1', kind: 'file', exitCode: 0 };
        emit(output);
        emit(exit);
        expect(outputEvents).toEqual([output]);
        expect(exitEvents).toEqual([exit]);

        client.onOutput = () => {
            throw new Error('client disconnected');
        };
        expect(() => emit(output)).not.toThrow();
    });

    it('aggregates stop results and catches service failures', async () => {
        const fakes = createFakes();
        const client: NukePythonClient = { onOutput: vi.fn(), onExit: vi.fn() };
        const service = new NukePythonConnectionService(fakes.services, fakes.lookup, client, 'owner-1');
        fakes.runs.stop.mockResolvedValue({ ok: true, stopped: ['run-1'] });
        fakes.repls.stop.mockResolvedValue({ ok: true, stopped: ['repl-1'] });
        fakes.pytest.stop.mockResolvedValue({ ok: true, stopped: [] });
        expect(await service.stop({})).toEqual({ ok: true, stopped: ['run-1', 'repl-1'] });
        expect(fakes.runs.stop).toHaveBeenCalledWith('owner-1', undefined);
        expect(fakes.repls.stop).toHaveBeenCalledWith('owner-1', undefined);
        expect(fakes.pytest.stop).toHaveBeenCalledWith('owner-1', undefined);

        fakes.runs.stop.mockResolvedValue({ ok: false, stopped: [] });
        fakes.repls.stop.mockResolvedValue({ ok: true, stopped: [] });
        fakes.pytest.stop.mockResolvedValue({ ok: true, stopped: [] });
        expect(await service.stop({ id: 'missing' })).toEqual({ ok: false, stopped: [] });

        fakes.repls.stop.mockRejectedValue(new Error('secret path'));
        fakes.runs.stop.mockResolvedValue({ ok: true, stopped: ['r'] });
        expect(await service.stop({ id: 'r' })).toEqual({ ok: true, stopped: ['r'] });
        expect(await service.stop({ id: '' })).toEqual({ ok: false, stopped: [] });
    });

    it('returns bounded errors without leaking secrets when services throw', async () => {
        const fakes = createFakes();
        const client: NukePythonClient = { onOutput: vi.fn(), onExit: vi.fn() };
        const service = new NukePythonConnectionService(fakes.services, fakes.lookup, client, 'owner-1');
        const secretError = new Error('secret TOKEN=abc /opt/secret/python');
        fakes.runs.run.mockRejectedValue(secretError);
        fakes.repls.start.mockRejectedValue(secretError);
        fakes.repls.execute.mockRejectedValue(secretError);
        fakes.ruff.format.mockRejectedValue(secretError);
        fakes.ruff.lint.mockRejectedValue(secretError);
        fakes.pytest.discover.mockRejectedValue(secretError);
        fakes.pytest.run.mockRejectedValue(secretError);

        const run = await service.runFile({
            targetId: 't',
            targetRevision: 'r',
            scriptPath: '/workspace/a.py',
            args: [],
            cwd: '/workspace'
        });
        expect(run.ok).toBe(false);
        expect(run.error?.code).toBe('failed');
        expect(run.error?.message).not.toContain('secret');

        const replStart = await service.startRepl({
            targetId: 't',
            targetRevision: 'r',
            replId: 'repl-1',
            cwd: '/workspace'
        });
        expect(replStart.ok).toBe(false);
        expect(replStart.error?.message).not.toContain('secret');

        const replExecute = await service.executeRepl({ replId: 'repl-1', source: 'x' });
        expect(replExecute.ok).toBe(false);
        expect(replExecute.error?.message).not.toContain('secret');

        const format = await service.format({ targetId: 't', targetRevision: 'r', source: 'x' });
        expect(format).toMatchObject({ ok: false, changed: false });
        expect(format.error).not.toContain('secret');
        const lint = await service.lint({ targetId: 't', targetRevision: 'r', source: 'x' });
        expect(lint).toMatchObject({ ok: false, diagnostics: [] });
        expect(lint.error).not.toContain('secret');

        const request: PytestRequest = {
            targetId: 't',
            targetRevision: 'r',
            workspaceRoot: '/workspace',
            cwd: '/workspace',
            targets: ['tests']
        };
        const discover = await service.discoverTests(request);
        expect(discover).toMatchObject({ ok: false, tests: [] });
        expect(discover.error).not.toContain('secret');
        const runTests = await service.runTests(request);
        expect(runTests).toMatchObject({ ok: false, events: [] });
        expect(runTests.error).not.toContain('secret');
    });

    it('disposes all services for the owner and exposes a convenience factory', async () => {
        const fakes = createFakes();
        const client: NukePythonClient = { onOutput: vi.fn(), onExit: vi.fn() };
        const { service, dispose } = createNukePythonConnectionService(fakes.services, fakes.lookup, client);
        expect(service.ownerId).toMatch(/^[0-9a-f-]{36}$/);
        fakes.pytest.disposeOwner.mockRejectedValue(new Error('already stopped'));
        await dispose();
        expect(fakes.runs.disposeOwner).toHaveBeenCalledWith(service.ownerId);
        expect(fakes.repls.disposeOwner).toHaveBeenCalledWith(service.ownerId);
        expect(fakes.pytest.disposeOwner).toHaveBeenCalledWith(service.ownerId);
        expect(fakes.languageServer.disposeOwner).toHaveBeenCalledWith(service.ownerId);
    });

    it('delegates language server methods with owner scoping and forwards language server events', async () => {
        const fakes = createFakes();
        const languageServerEvents: unknown[] = [];
        const client: NukePythonClient = {
            onOutput: vi.fn(),
            onExit: vi.fn(),
            onLanguageServerEvent: vi.fn((event) => languageServerEvents.push(event))
        };
        const service = new NukePythonConnectionService(fakes.services, fakes.lookup, client, 'owner-1');
        const startRequest = {
            targetId: 't',
            targetRevision: 'r',
            workspaceRoot: '/workspace'
        };
        expect(await service.startLanguageServer(startRequest)).toMatchObject({ ok: true, session: { sessionId: 'session-1' } });
        expect(fakes.languageServer.start).toHaveBeenCalledWith('owner-1', startRequest, expect.any(Function));
        const emit = fakes.emitters[0].emit;
        const diagnostics = {
            schema: 1,
            kind: 'diagnostics',
            sessionId: 'session-1',
            uri: 'file:///workspace/a.py',
            diagnostics: []
        } as const;
        emit(diagnostics as never);
        expect(languageServerEvents).toEqual([diagnostics]);
        expect(await service.stopLanguageServer({ sessionId: 'session-1' })).toEqual({
            ok: true,
            stopped: true,
            sessionId: 'session-1'
        });
        expect(fakes.languageServer.stop).toHaveBeenCalledWith('owner-1', { sessionId: 'session-1' });
        expect(await service.getLanguageServerStatus({ sessionId: 'session-1' })).toMatchObject({ ok: true });
        expect(fakes.languageServer.status).toHaveBeenCalledWith('owner-1', { sessionId: 'session-1' });
        const update = { sessionId: 'session-1', uri: 'file:///workspace/a.py', version: 1, source: 'x' };
        expect(await service.updateLanguageServerDocument(update)).toEqual({ ok: true });
        expect(fakes.languageServer.updateDocument).toHaveBeenCalledWith('owner-1', update);
        expect(await service.closeLanguageServerDocument({ sessionId: 'session-1', uri: update.uri })).toEqual({ ok: true });
        expect(fakes.languageServer.closeDocument).toHaveBeenCalledWith('owner-1', {
            sessionId: 'session-1',
            uri: update.uri
        });
        const position = { sessionId: 'session-1', uri: update.uri, line: 1, column: 1 };
        expect(await service.languageServerHover(position)).toEqual({ ok: true, contents: ['def f()'] });
        expect(fakes.languageServer.hover).toHaveBeenCalledWith('owner-1', position);
        expect(await service.languageServerDefinition(position)).toEqual({ ok: true, locations: [] });
        expect(fakes.languageServer.definition).toHaveBeenCalledWith('owner-1', position);
        expect(await service.languageServerReferences(position)).toEqual({ ok: true, locations: [] });
        expect(fakes.languageServer.references).toHaveBeenCalledWith('owner-1', position);
        expect(await service.languageServerRename({ ...position, newName: 'name' })).toMatchObject({
            ok: true,
            applied: false
        });
        expect(fakes.languageServer.rename).toHaveBeenCalledWith('owner-1', { ...position, newName: 'name' });
        expect(await service.getLanguageServerDiagnostics({ sessionId: 'session-1', uri: update.uri })).toEqual({
            ok: true,
            diagnostics: []
        });
        expect(fakes.languageServer.diagnostics).toHaveBeenCalledWith('owner-1', {
            sessionId: 'session-1',
            uri: update.uri
        });

        fakes.languageServer.start.mockRejectedValueOnce(new Error('secret TOKEN=abc'));
        expect(await service.startLanguageServer(startRequest)).toMatchObject({ ok: false, error: { code: 'failed' } });
        fakes.languageServer.hover.mockRejectedValueOnce(new Error('secret TOKEN=abc'));
        expect(await service.languageServerHover(position)).toMatchObject({
            ok: false,
            contents: [],
            error: { code: 'failed' }
        });
        fakes.languageServer.rename.mockRejectedValueOnce(new Error('secret TOKEN=abc'));
        const renameFailure = await service.languageServerRename({ ...position, newName: 'name' });
        expect(renameFailure).toMatchObject({ ok: false, applied: false, files: [], totalEdits: 0 });
        expect(renameFailure.error?.message).not.toContain('secret');
    });
});
