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

vi.mock('@theia/core/lib/browser/context-key-service', () => ({ ContextKeyService: Symbol('ContextKeyService') }));

import type { NukePythonBackendServiceInterface } from '../common/nuke-python-protocol';
import { NUKE_PYTHON_TOOLS_ACTIVE_KEY, NukePythonFrontendService } from './nuke-python-frontend-service';

function createContextKeys() {
    const values = new Map<string, unknown>();
    const keys: { key: string; get: () => unknown; set: ReturnType<typeof vi.fn> }[] = [];
    const createKey = vi.fn((key: string, initial: unknown) => {
        values.set(key, initial);
        const record = {
            key,
            get: () => values.get(key),
            set: vi.fn((value: unknown) => {
                values.set(key, value);
            })
        };
        keys.push(record);
        return record;
    });
    return { createKey, keys, values };
}

function createBackend(overrides: Partial<NukePythonBackendServiceInterface> = {}): NukePythonBackendServiceInterface {
    return {
        getProfileInfo: vi.fn(async () => ({ profile: 'native', nukeToolsActive: true })),
        runFile: vi.fn(async () => ({ ok: true, runId: 'run-1' })),
        startRepl: vi.fn(async () => ({ ok: true, replId: 'repl-1' })),
        executeRepl: vi.fn(async () => ({ ok: true })),
        stop: vi.fn(async () => ({ ok: true, stopped: [] })),
        format: vi.fn(async () => ({ ok: true, changed: false })),
        lint: vi.fn(async () => ({ ok: true, diagnostics: [] })),
        discoverTests: vi.fn(async () => ({ ok: true, tests: [] })),
        runTests: vi.fn(async () => ({ ok: true, events: [] })),
        complete: vi.fn(async () => ({ ok: true, items: [] })),
        hover: vi.fn(async () => ({ ok: true, contents: [] })),
        definition: vi.fn(async () => ({ ok: true, locations: [] })),
        startLanguageServer: vi.fn(async () => ({ ok: true })),
        stopLanguageServer: vi.fn(async () => ({ ok: true, stopped: false })),
        getLanguageServerStatus: vi.fn(async () => ({ ok: true, status: { state: 'stopped' as const } })),
        updateLanguageServerDocument: vi.fn(async () => ({ ok: true })),
        closeLanguageServerDocument: vi.fn(async () => ({ ok: true })),
        languageServerHover: vi.fn(async () => ({ ok: true, contents: [] })),
        languageServerDefinition: vi.fn(async () => ({ ok: true, locations: [] })),
        languageServerReferences: vi.fn(async () => ({ ok: true, locations: [] })),
        languageServerRename: vi.fn(async () => ({ ok: true, applied: false as const, files: [], totalEdits: 0 })),
        getLanguageServerDiagnostics: vi.fn(async () => ({ ok: true, diagnostics: [] })),
        disposeOwner: vi.fn(async () => undefined),
        ...overrides
    };
}

describe('NukePythonFrontendService', () => {
    it('updates the nukePython.toolsActive context key from profile info', async () => {
        const service = new NukePythonFrontendService();
        const context = createContextKeys();
        (service as unknown as { contextKeyService: typeof context }).contextKeyService = context;
        const backend = createBackend();
        service.setBackend(backend);
        expect(await service.getProfileInfo()).toEqual({ profile: 'native', nukeToolsActive: true });
        expect(context.createKey).toHaveBeenCalledWith(NUKE_PYTHON_TOOLS_ACTIVE_KEY, true);
        expect(context.values.get(NUKE_PYTHON_TOOLS_ACTIVE_KEY)).toBe(true);

        (backend.getProfileInfo as ReturnType<typeof vi.fn>).mockResolvedValue({ profile: 'legacy', nukeToolsActive: false });
        expect(await service.refreshProfileContextKey()).toEqual({ profile: 'legacy', nukeToolsActive: false });
        expect(context.values.get(NUKE_PYTHON_TOOLS_ACTIVE_KEY)).toBe(false);
        expect(context.keys[0].set).toHaveBeenCalledWith(false);

        (backend.getProfileInfo as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('lost'));
        expect(await service.refreshProfileContextKey()).toBeUndefined();
        expect(context.values.get(NUKE_PYTHON_TOOLS_ACTIVE_KEY)).toBe(false);
    });

    it('forwards output/exit events and delegates RPC methods', async () => {
        const service = new NukePythonFrontendService();
        const context = createContextKeys();
        (service as unknown as { contextKeyService: typeof context }).contextKeyService = context;
        const backend = createBackend();
        service.setBackend(backend);
        const outputs: unknown[] = [];
        const exits: unknown[] = [];
        const outputDisposable = service.onOutput((event) => outputs.push(event));
        const exitDisposable = service.onExit((event) => exits.push(event));
        const outputEvent = { schema: 1, id: 'run-1', kind: 'file' as const, stream: 'stdout' as const, text: 'hi\n' };
        const exitEvent = { schema: 1, id: 'run-1', kind: 'file' as const, exitCode: 0 };
        service.handleOutput(outputEvent);
        service.handleExit(exitEvent);
        expect(outputs).toEqual([outputEvent]);
        expect(exits).toEqual([exitEvent]);

        const runRequest = { targetId: 't', targetRevision: 'r', scriptPath: '/a.py', args: [], cwd: '/w' };
        expect(await service.runFile(runRequest)).toEqual({ ok: true, runId: 'run-1' });
        expect(backend.runFile).toHaveBeenCalledWith(runRequest);
        expect(await service.startRepl({ targetId: 't', targetRevision: 'r', replId: 'repl-1', cwd: '/w' })).toEqual({
            ok: true,
            replId: 'repl-1'
        });
        expect(await service.executeRepl({ replId: 'repl-1', source: 'x' })).toEqual({ ok: true });
        expect(await service.stop({ id: 'run-1' })).toEqual({ ok: true, stopped: [] });
        expect(await service.stopAll()).toEqual({ ok: true, stopped: [] });
        expect(backend.stop).toHaveBeenLastCalledWith({});
        expect(await service.formatSource({ targetId: 't', targetRevision: 'r', source: 'x' })).toEqual({
            ok: true,
            changed: false
        });
        expect(await service.lintSource({ targetId: 't', targetRevision: 'r', source: 'x' })).toEqual({
            ok: true,
            diagnostics: []
        });
        const pytestRequest = {
            targetId: 't',
            targetRevision: 'r',
            workspaceRoot: '/w',
            cwd: '/w',
            targets: ['tests']
        };
        expect(await service.discoverTests(pytestRequest)).toEqual({ ok: true, tests: [] });
        expect(await service.runTests(pytestRequest)).toEqual({ ok: true, events: [] });
        const intelligenceRequest = {
            targetId: 't',
            targetRevision: 'r',
            source: 'x',
            line: 1,
            column: 1
        };
        expect(await service.complete(intelligenceRequest)).toEqual({ ok: true, items: [] });
        expect(backend.complete).toHaveBeenCalledWith(intelligenceRequest);
        expect(await service.hover(intelligenceRequest)).toEqual({ ok: true, contents: [] });
        expect(backend.hover).toHaveBeenCalledWith(intelligenceRequest);
        expect(await service.definition(intelligenceRequest)).toEqual({ ok: true, locations: [] });
        expect(backend.definition).toHaveBeenCalledWith(intelligenceRequest);

        outputDisposable.dispose();
        exitDisposable.dispose();
        service.handleOutput(outputEvent);
        expect(outputs).toHaveLength(1);
        expect(outputs).toEqual([outputEvent]);
    });

    it('forwards language server events and delegates language server RPCs', async () => {
        const service = new NukePythonFrontendService();
        const context = createContextKeys();
        (service as unknown as { contextKeyService: typeof context }).contextKeyService = context;
        const backend = createBackend();
        service.setBackend(backend);
        const events: unknown[] = [];
        const disposable = service.onLanguageServerEvent((event) => events.push(event));
        const diagnosticsEvent = {
            schema: 1 as const,
            kind: 'diagnostics' as const,
            sessionId: 'session-1',
            uri: 'file:///workspace/a.py',
            diagnostics: []
        };
        service.handleLanguageServerEvent(diagnosticsEvent);
        expect(events).toEqual([diagnosticsEvent]);
        disposable.dispose();

        const startRequest = {
            targetId: 't',
            targetRevision: 'r',
            workspaceRoot: '/workspace'
        };
        await service.startLanguageServer(startRequest);
        expect(backend.startLanguageServer).toHaveBeenCalledWith(startRequest);
        await service.stopLanguageServer({ sessionId: 'session-1' });
        expect(backend.stopLanguageServer).toHaveBeenCalledWith({ sessionId: 'session-1' });
        await service.getLanguageServerStatus({ sessionId: 'session-1' });
        expect(backend.getLanguageServerStatus).toHaveBeenCalledWith({ sessionId: 'session-1' });
        const update = { sessionId: 'session-1', uri: 'file:///workspace/a.py', version: 2, source: 'x = 1\n' };
        await service.updateLanguageServerDocument(update);
        expect(backend.updateLanguageServerDocument).toHaveBeenCalledWith(update);
        await service.closeLanguageServerDocument({ sessionId: 'session-1', uri: update.uri });
        expect(backend.closeLanguageServerDocument).toHaveBeenCalledWith({ sessionId: 'session-1', uri: update.uri });
        const position = { sessionId: 'session-1', uri: update.uri, line: 1, column: 2, documentVersion: 2 };
        await service.languageServerHover(position);
        expect(backend.languageServerHover).toHaveBeenCalledWith(position);
        await service.languageServerDefinition(position);
        expect(backend.languageServerDefinition).toHaveBeenCalledWith(position);
        await service.languageServerReferences(position);
        expect(backend.languageServerReferences).toHaveBeenCalledWith(position);
        const rename = { ...position, newName: 'renamed' };
        await service.languageServerRename(rename);
        expect(backend.languageServerRename).toHaveBeenCalledWith(rename);
        await service.getLanguageServerDiagnostics({ sessionId: 'session-1', uri: update.uri });
        expect(backend.getLanguageServerDiagnostics).toHaveBeenCalledWith({ sessionId: 'session-1', uri: update.uri });
        service.dispose();
    });

    it('rejects RPC calls before a backend is attached', async () => {
        const service = new NukePythonFrontendService();
        await expect(service.runFile({ targetId: 't', targetRevision: 'r', scriptPath: '/a.py', args: [], cwd: '/w' })).rejects.toThrow(
            /unavailable/
        );
        expect(await service.refreshProfileContextKey()).toBeUndefined();
        service.dispose();
    });

    it('tolerates missing context key support', async () => {
        const service = new NukePythonFrontendService();
        service.setBackend(createBackend());
        expect(await service.refreshProfileContextKey()).toEqual({ profile: 'native', nukeToolsActive: true });
    });
});
