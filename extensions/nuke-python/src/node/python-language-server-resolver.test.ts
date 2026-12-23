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

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolvePythonLanguageServerCommand } from './python-language-server-resolver';

const tempDirs: string[] = [];

function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-python-lsp-resolver-'));
    tempDirs.push(dir);
    return dir;
}

afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

describe('resolvePythonLanguageServerCommand', () => {
    it('validates configured paths without falling back or accepting relative/control paths', async () => {
        const dir = makeTempDir();
        const script = path.join(dir, 'server.js');
        fs.writeFileSync(script, '#!/usr/bin/env node\n', 'utf8');
        await expect(
            resolvePythonLanguageServerCommand({ configuredPath: 'server.js', targetExecutable: '/venv/bin/python' })
        ).resolves.toEqual({ ok: false, reason: 'configuredPathInvalid' });
        await expect(
            resolvePythonLanguageServerCommand({
                configuredPath: path.join(dir, 'missing'),
                targetExecutable: '/venv/bin/python'
            })
        ).resolves.toEqual({ ok: false, reason: 'configuredPathInvalid' });
        await expect(
            resolvePythonLanguageServerCommand({
                configuredPath: path.join(dir, 'bad\u0000path'),
                targetExecutable: '/venv/bin/python'
            })
        ).resolves.toEqual({ ok: false, reason: 'configuredPathInvalid' });
        await expect(resolvePythonLanguageServerCommand({ configuredPath: dir, targetExecutable: '/venv/bin/python' })).resolves.toEqual({
            ok: false,
            reason: 'configuredPathInvalid'
        });
        const resolved = await resolvePythonLanguageServerCommand({
            configuredPath: script,
            targetExecutable: '/venv/bin/python',
            processExecPath: '/opt/node/bin/node'
        });
        expect(resolved).toEqual({
            ok: true,
            spec: {
                command: '/opt/node/bin/node',
                args: [fs.realpathSync(script), '--stdio'],
                nodeMode: true,
                source: 'configured'
            }
        });
        const cmd = path.join(dir, 'server.cmd');
        fs.writeFileSync(cmd, '@echo off\r\n', 'utf8');
        await expect(
            resolvePythonLanguageServerCommand({
                configuredPath: cmd,
                targetExecutable: '/venv/bin/python',
                platform: 'win32'
            })
        ).resolves.toEqual({ ok: false, reason: 'unsupportedLauncher' });
    });

    it('requires executable files for non-Node configured scripts on POSIX', async () => {
        if (process.platform === 'win32') {
            return;
        }
        const dir = makeTempDir();
        const script = path.join(dir, 'basedpyright-langserver');
        fs.writeFileSync(script, '#!/bin/sh\nexit 0\n', { encoding: 'utf8', mode: 0o644 });
        await expect(resolvePythonLanguageServerCommand({ configuredPath: script, targetExecutable: '/venv/bin/python' })).resolves.toEqual(
            { ok: false, reason: 'configuredPathInvalid' }
        );
        fs.chmodSync(script, 0o755);
        const resolved = await resolvePythonLanguageServerCommand({
            configuredPath: script,
            targetExecutable: '/venv/bin/python'
        });
        expect(resolved).toEqual({
            ok: true,
            spec: {
                command: fs.realpathSync(script),
                args: ['--stdio'],
                nodeMode: false,
                source: 'configured'
            }
        });
    });

    it('resolves target-installed basedpyright-langserver and rejects symlink escapes', async () => {
        const dir = makeTempDir();
        const venv = path.join(dir, 'venv');
        const bin = path.join(venv, 'bin');
        fs.mkdirSync(bin, { recursive: true });
        const executable = path.join(bin, 'python');
        fs.writeFileSync(executable, '#!/bin/sh\nexit 0\n', { encoding: 'utf8', mode: 0o755 });
        const server = path.join(bin, 'basedpyright-langserver');
        fs.writeFileSync(server, '#!/bin/sh\nexit 0\n', { encoding: 'utf8', mode: 0o755 });
        const resolved = await resolvePythonLanguageServerCommand({
            targetExecutable: executable,
            targetEnvPath: venv
        });
        expect(resolved).toEqual({
            ok: true,
            spec: {
                command: fs.realpathSync(server),
                args: ['--stdio'],
                nodeMode: false,
                source: 'target'
            }
        });

        const outside = path.join(dir, 'outside-langserver');
        fs.writeFileSync(outside, '#!/bin/sh\nexit 0\n', { encoding: 'utf8', mode: 0o755 });
        fs.rmSync(server);
        fs.symlinkSync(outside, server);
        await expect(resolvePythonLanguageServerCommand({ targetExecutable: executable, targetEnvPath: venv })).resolves.toEqual({
            ok: false,
            reason: 'outsideTarget'
        });

        fs.rmSync(server);
        fs.writeFileSync(server, '#!/bin/sh\nexit 0\n', { encoding: 'utf8', mode: 0o644 });
        await expect(resolvePythonLanguageServerCommand({ targetExecutable: executable, targetEnvPath: venv })).resolves.toEqual({
            ok: false,
            reason: 'notExecutable'
        });
    });

    it('reports missing servers and relative target executables', async () => {
        const dir = makeTempDir();
        await expect(resolvePythonLanguageServerCommand({ targetExecutable: path.join(dir, 'python') })).resolves.toEqual({
            ok: false,
            reason: 'notFound'
        });
        await expect(resolvePythonLanguageServerCommand({ targetExecutable: 'python' })).resolves.toEqual({
            ok: false,
            reason: 'targetNotAbsolute'
        });
    });
});
