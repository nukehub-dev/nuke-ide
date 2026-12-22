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

vi.mock('@theia/filesystem/lib/browser/file-service', () => ({ FileService: class FileService {} }));
vi.mock('@theia/workspace/lib/browser', () => ({ WorkspaceService: class WorkspaceService {} }));

import { URI } from '@theia/core/lib/common/uri';
import { NotebookArtifactService, artifactFingerprintFromStat } from './notebook-artifact-service';

interface FakeStat {
    isFile: boolean;
    isDirectory: boolean;
    isSymbolicLink?: boolean;
    size: number;
    mtime: number;
    etag: string;
    resource?: URI;
}

function statFile(overrides: Partial<FakeStat> = {}): FakeStat {
    return {
        isFile: true,
        isDirectory: false,
        isSymbolicLink: false,
        size: 120,
        mtime: 1_700_000_000_000,
        etag: 'etag-1',
        ...overrides
    };
}

function statDir(overrides: Partial<FakeStat> = {}): FakeStat {
    return {
        isFile: false,
        isDirectory: true,
        isSymbolicLink: false,
        size: 0,
        mtime: 1_700_000_000_000,
        etag: 'dir-etag',
        ...overrides
    };
}

function createHarness(
    options: {
        allowedCommands?: string[];
        ttlMs?: number;
        maxAuthorizations?: number;
        realpath?: (path: string) => Promise<string | undefined>;
    } = {}
) {
    const files = new Map<string, FakeStat>([
        ['/workspace', statDir()],
        ['/workspace/run', statDir()],
        ['/workspace/run/statepoint.h5', statFile({ resource: new URI('file:///workspace/run/statepoint.h5') })],
        ['/workspace/run/other.h5', statFile({ resource: new URI('file:///workspace/run/other.h5') })]
    ]);
    const calls: Array<{ commandId: string; args: unknown[] }> = [];
    const commandHandlers = new Map<string, (...args: unknown[]) => unknown>();
    commandHandlers.set('nuke.viz.openVerified', (...args) => {
        calls.push({ commandId: 'nuke.viz.openVerified', args });
        return { opened: true, uri: args[0] };
    });
    commandHandlers.set('nuke.other.allowed', (...args) => {
        calls.push({ commandId: 'nuke.other.allowed', args });
        return 'other';
    });
    commandHandlers.set('nuke.not.allowed', (...args) => {
        calls.push({ commandId: 'nuke.not.allowed', args });
        return 'unexpected';
    });
    const fileService = {
        resolve: vi.fn(async (resource: URI) => {
            const path = resource.path.toString();
            const stat = files.get(path);
            if (!stat) {
                throw new Error('not found');
            }
            return { ...stat, resource: stat.resource ?? resource };
        })
    };
    const workspaceService = {
        tryGetRoots: () => [{ resource: new URI('file:///workspace') }]
    };
    const commands = {
        getCommand: (id: string) => (commandHandlers.has(id) ? { id } : undefined),
        executeCommand: vi.fn(async (id: string, ...args: unknown[]) => {
            const handler = commandHandlers.get(id);
            if (!handler) {
                throw new Error('missing command');
            }
            return handler(...args);
        })
    };
    let now = 1_700_000_000_000;
    const service = new NotebookArtifactService(fileService as any, workspaceService as any, commands as any, {
        allowedCommands: options.allowedCommands ?? ['nuke.viz.openVerified'],
        authorizationTtlMs: options.ttlMs,
        maxAuthorizations: options.maxAuthorizations,
        now: () => now,
        realpath: options.realpath
    });
    return {
        service,
        files,
        fileService,
        workspaceService,
        commands,
        calls,
        advance: (ms: number) => {
            now += ms;
        }
    };
}

describe('NotebookArtifactService verification', () => {
    it('registerArtifactAction authorizes an exact file/command/args action and openArtifact executes exactly once with result', async () => {
        const harness = createHarness();
        const uri = 'file:///workspace/run/statepoint.h5';
        const registered = await harness.service.registerArtifactAction({
            uri,
            commandId: 'nuke.viz.openVerified',
            invokeArgs: [uri, { panel: 'tallies' }]
        });
        expect(registered.ok).toBe(true);
        if (!registered.ok) {
            return;
        }
        expect(registered.uri).toBe(uri);
        expect(registered.relativePath).toBe('run/statepoint.h5');
        expect(registered.fingerprint).toEqual({ size: 120, mtime: 1_700_000_000_000, etag: 'etag-1' });
        const opened = await harness.service.openArtifact({
            uri,
            commandId: 'nuke.viz.openVerified',
            invokeArgs: [uri, { panel: 'tallies' }],
            authorizationToken: registered.authorizationToken
        });
        expect(opened).toMatchObject({
            ok: true,
            uri,
            relativePath: 'run/statepoint.h5',
            commandId: 'nuke.viz.openVerified',
            result: { opened: true, uri }
        });
        expect(harness.commands.executeCommand).toHaveBeenCalledTimes(1);
        expect(harness.commands.executeCommand).toHaveBeenCalledWith('nuke.viz.openVerified', uri, { panel: 'tallies' });
        expect(harness.calls).toHaveLength(1);
        // Tokens are single-use and memory-only.
        const reused = await harness.service.openArtifact({
            uri,
            commandId: 'nuke.viz.openVerified',
            invokeArgs: [uri, { panel: 'tallies' }],
            authorizationToken: registered.authorizationToken
        });
        expect(reused).toMatchObject({ ok: false, reason: 'stale' });
        expect(harness.commands.executeCommand).toHaveBeenCalledTimes(1);
    });

    it('accepts absolute filesystem paths but rejects relative paths, traversal, non-file schemes and outside roots', async () => {
        const harness = createHarness();
        expect((await harness.service.validateArtifact('run/statepoint.h5')).ok).toBe(false);
        expect(await harness.service.validateArtifact('run/statepoint.h5')).toMatchObject({ ok: false, reason: 'invalidUri' });
        expect(await harness.service.validateArtifact('/workspace/../outside/file.h5')).toMatchObject({ ok: false, reason: 'invalidUri' });
        expect(await harness.service.validateArtifact('https://example.com/statepoint.h5')).toMatchObject({
            ok: false,
            reason: 'unsupportedScheme'
        });
        expect(await harness.service.validateArtifact('/outside/statepoint.h5')).toMatchObject({ ok: false, reason: 'outsideWorkspace' });
        expect(await harness.service.validateArtifact('/workspace/run/missing.h5')).toMatchObject({ ok: false, reason: 'missing' });
        expect(await harness.service.validateArtifact('/workspace/run')).toMatchObject({ ok: false, reason: 'notFile' });
        const absolute = await harness.service.validateArtifact('/workspace/run/statepoint.h5');
        expect(absolute).toMatchObject({
            ok: true,
            canonicalUri: 'file:///workspace/run/statepoint.h5',
            relativePath: 'run/statepoint.h5'
        });
        const registered = await harness.service.registerArtifactAction({
            uri: '/workspace/run/statepoint.h5',
            commandId: 'nuke.viz.openVerified',
            invokeArgs: []
        });
        expect(registered).toMatchObject({ ok: true, uri: 'file:///workspace/run/statepoint.h5' });
    });

    it('rejects symlink files, symlink parent segments and realpath escapes', async () => {
        const harness = createHarness();
        harness.files.set('/workspace/run/link.h5', statFile({ isSymbolicLink: true }));
        expect(await harness.service.validateArtifact('/workspace/run/link.h5')).toMatchObject({ ok: false, reason: 'symlink' });

        harness.files.set('/workspace/linked-dir', statDir({ isSymbolicLink: true }));
        harness.files.set('/workspace/linked-dir/file.h5', statFile());
        expect(await harness.service.validateArtifact('/workspace/linked-dir/file.h5')).toMatchObject({ ok: false, reason: 'symlink' });

        harness.files.set('/workspace/run/alias.h5', statFile({ resource: new URI('file:///outside/alias.h5') }));
        expect(await harness.service.validateArtifact('/workspace/run/alias.h5')).toMatchObject({ ok: false, reason: 'symlink' });

        const realpathHarness = createHarness({
            realpath: async (path) => (path === '/workspace/run/statepoint.h5' ? '/outside/statepoint.h5' : path)
        });
        expect(await realpathHarness.service.validateArtifact('/workspace/run/statepoint.h5')).toMatchObject({
            ok: false,
            reason: 'symlink'
        });
        const containedRealpath = createHarness({
            realpath: async (path) => path
        });
        expect((await containedRealpath.service.validateArtifact('/workspace/run/statepoint.h5')).ok).toBe(true);
    });

    it('rejects expired authorizations and changed artifact fingerprints before invoking any command', async () => {
        const harness = createHarness({ ttlMs: 2_000 });
        const registered = await harness.service.registerArtifactAction({
            uri: 'file:///workspace/run/statepoint.h5',
            commandId: 'nuke.viz.openVerified',
            invokeArgs: []
        });
        expect(registered.ok).toBe(true);
        if (!registered.ok) {
            return;
        }
        harness.advance(2_000);
        const expired = await harness.service.openArtifact({
            uri: 'file:///workspace/run/statepoint.h5',
            commandId: 'nuke.viz.openVerified',
            invokeArgs: [],
            authorizationToken: registered.authorizationToken
        });
        expect(expired).toMatchObject({ ok: false, reason: 'stale' });
        expect(harness.commands.executeCommand).not.toHaveBeenCalled();

        const second = await harness.service.registerArtifactAction({
            uri: 'file:///workspace/run/statepoint.h5',
            commandId: 'nuke.viz.openVerified',
            invokeArgs: []
        });
        expect(second.ok).toBe(true);
        if (!second.ok) {
            return;
        }
        harness.files.set(
            '/workspace/run/statepoint.h5',
            statFile({ size: 121, resource: new URI('file:///workspace/run/statepoint.h5') })
        );
        const changed = await harness.service.openArtifact({
            uri: 'file:///workspace/run/statepoint.h5',
            commandId: 'nuke.viz.openVerified',
            invokeArgs: [],
            authorizationToken: second.authorizationToken
        });
        expect(changed).toMatchObject({ ok: false, reason: 'fingerprintChanged' });
        expect(harness.commands.executeCommand).not.toHaveBeenCalled();
        // A token cannot be replayed after a changed fingerprint was detected.
        const replay = await harness.service.openArtifact({
            uri: 'file:///workspace/run/statepoint.h5',
            commandId: 'nuke.viz.openVerified',
            invokeArgs: [],
            authorizationToken: second.authorizationToken
        });
        expect(replay).toMatchObject({ ok: false, reason: 'stale' });
    });

    it('rejects forged commands, unallowlisted commands, forged arguments, wrong paths and missing tokens', async () => {
        const harness = createHarness({ allowedCommands: ['nuke.viz.openVerified', 'nuke.other.allowed'] });
        const uri = 'file:///workspace/run/statepoint.h5';
        const registered = await harness.service.registerArtifactAction({
            uri,
            commandId: 'nuke.viz.openVerified',
            invokeArgs: [uri]
        });
        expect(registered.ok).toBe(true);
        if (!registered.ok) {
            return;
        }
        const token = registered.authorizationToken;
        const wrongPath = await harness.service.openArtifact({
            uri: 'file:///workspace/run/other.h5',
            commandId: 'nuke.viz.openVerified',
            invokeArgs: [uri],
            authorizationToken: token
        });
        expect(wrongPath).toMatchObject({ ok: false, reason: 'unauthorized' });
        const argsRegistration = await harness.service.registerArtifactAction({
            uri,
            commandId: 'nuke.viz.openVerified',
            invokeArgs: [uri]
        });
        expect(argsRegistration.ok).toBe(true);
        if (!argsRegistration.ok) {
            return;
        }
        const wrongArgs = await harness.service.openArtifact({
            uri,
            commandId: 'nuke.viz.openVerified',
            invokeArgs: ['file:///workspace/run/other.h5'],
            authorizationToken: argsRegistration.authorizationToken
        });
        expect(wrongArgs).toMatchObject({ ok: false, reason: 'unauthorized' });
        const noToken = await harness.service.openArtifact({ uri, commandId: 'nuke.viz.openVerified', invokeArgs: [uri] });
        expect(noToken).toMatchObject({ ok: false, reason: 'unauthorized' });
        const notAllowlisted = await harness.service.registerArtifactAction({
            uri,
            commandId: 'nuke.not.allowed',
            invokeArgs: []
        });
        expect(notAllowlisted).toMatchObject({ ok: false, reason: 'commandNotAllowed' });
        const unknownCommand = await harness.service.registerArtifactAction({
            uri,
            commandId: 'nuke.missing.command',
            invokeArgs: []
        });
        expect(unknownCommand).toMatchObject({ ok: false, reason: 'commandNotAllowed' });
        harness.service.allowCommand('nuke.missing.command');
        expect(
            await harness.service.registerArtifactAction({
                uri,
                commandId: 'nuke.missing.command',
                invokeArgs: []
            })
        ).toMatchObject({ ok: false, reason: 'missingCommand' });
        const nonJsonArgs = await harness.service.registerArtifactAction({
            uri,
            commandId: 'nuke.viz.openVerified',
            invokeArgs: [() => undefined]
        });
        expect(nonJsonArgs).toMatchObject({ ok: false, reason: 'invalidRequest' });
        expect(harness.commands.executeCommand).not.toHaveBeenCalled();
    });

    it('never invokes commands for inert metadata or printed strings without an authorization', async () => {
        const harness = createHarness();
        const result = await harness.service.openArtifactRequest({
            uri: 'file:///workspace/run/statepoint.h5',
            commandId: 'nuke.viz.openVerified',
            invokeArgs: ['file:///workspace/run/statepoint.h5']
        });
        expect(result).toMatchObject({ ok: false, reason: 'unauthorized' });
        const metadataResult = await harness.service.openArtifactRequest({
            printed: 'file:///workspace/run/statepoint.h5',
            commandId: 'nuke.viz.openVerified'
        });
        expect(metadataResult).toMatchObject({ ok: false, reason: 'invalidRequest' });
        const registered = await harness.service.registerArtifactAction({
            uri: 'file:///workspace/run/statepoint.h5',
            commandId: 'nuke.viz.openVerified',
            invokeArgs: []
        });
        expect(registered.ok).toBe(true);
        if (registered.ok) {
            const forgedArgs = await harness.service.openArtifactRequest({
                uri: 'file:///workspace/run/statepoint.h5',
                commandId: 'nuke.viz.openVerified',
                invokeArgs: 'not-an-array',
                authorizationToken: registered.authorizationToken
            });
            expect(forgedArgs).toMatchObject({ ok: false, reason: 'invalidRequest' });
        }
        expect(harness.commands.executeCommand).not.toHaveBeenCalled();
    });

    it('bounds authorization capacity and TTL, and exposes no broad data access beyond the exact action', async () => {
        const harness = createHarness({ maxAuthorizations: 1, ttlMs: 60 * 60 * 1000 });
        const first = await harness.service.registerArtifactAction({
            uri: 'file:///workspace/run/statepoint.h5',
            commandId: 'nuke.viz.openVerified',
            invokeArgs: []
        });
        expect(first.ok).toBe(true);
        if (!first.ok) {
            return;
        }
        expect(first.expiresAt - 1_700_000_000_000).toBeLessThanOrEqual(10 * 60 * 1000);
        const second = await harness.service.registerArtifactAction({
            uri: 'file:///workspace/run/other.h5',
            commandId: 'nuke.viz.openVerified',
            invokeArgs: []
        });
        expect(second).toMatchObject({ ok: false, reason: 'capacity' });
        expect(harness.service.getAuthorizationSummaries()).toHaveLength(1);
        expect(artifactFingerprintFromStat(undefined)).toBeUndefined();
        expect(artifactFingerprintFromStat(statFile())).toEqual({ size: 120, mtime: 1_700_000_000_000, etag: 'etag-1' });
    });
});
