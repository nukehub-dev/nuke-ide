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

/**
 * Tests for target identity, revision fingerprints, launch environment
 * filtering, collision display paths and exact-revision resolution.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { NukeEnvironment } from '../../common/nuke-core-protocol';
import type { PythonTargetRef } from '../../common/python-target-protocol';
import {
    PythonTargetResolver,
    buildLaunchEnvironment,
    buildTargetRevision,
    computePythonTargetId,
    computePythonTargetRevision
} from './python-target-resolver';

function makeVenv(root: string, name: string, executableContent = '#!/bin/sh\necho python\n'): { envPath: string; pythonPath: string } {
    const envPath = path.join(root, name);
    const binDir = path.join(envPath, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const pythonPath = path.join(binDir, 'python');
    fs.writeFileSync(pythonPath, executableContent);
    fs.writeFileSync(path.join(envPath, 'pyvenv.cfg'), 'home = /usr/bin\nversion = 3.12.0\n');
    return { envPath, pythonPath };
}

function makeConda(root: string, name: string): { envPath: string; pythonPath: string } {
    const envPath = path.join(root, name);
    const binDir = path.join(envPath, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(path.join(envPath, 'conda-meta'), { recursive: true });
    const pythonPath = path.join(binDir, 'python');
    fs.writeFileSync(pythonPath, '#!/bin/sh\necho python\n');
    fs.writeFileSync(path.join(envPath, 'conda-meta', 'history'), '==> 2026-01-01 <==\n# cmd: conda create\n');
    return { envPath, pythonPath };
}

function envFor(prefix: { envPath: string; pythonPath: string }, overrides: Partial<NukeEnvironment> = {}): NukeEnvironment {
    return {
        name: overrides.name ?? path.basename(prefix.envPath),
        pythonPath: prefix.pythonPath,
        type: 'venv',
        version: '3.12.0',
        envPath: prefix.envPath,
        ...overrides
    };
}

function targetRef(kind: PythonTargetRef['kind']): PythonTargetRef {
    return { id: 'target-id', kind, displayName: 'target', revision: 'rev-1' };
}

describe('python target identity and revisions', () => {
    let tmpDir: string;

    beforeEach(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-target-'));
    });

    afterEach(() => {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('keeps two venv symlinks to the same base executable distinct', async () => {
        const basePython = path.join(tmpDir, 'base', 'python');
        fs.mkdirSync(path.dirname(basePython), { recursive: true });
        fs.writeFileSync(basePython, '#!/bin/sh\necho base\n');

        const venvA = path.join(tmpDir, 'venv-a');
        const venvB = path.join(tmpDir, 'venv-b');
        for (const [venvPath, home] of [
            [venvA, '/opt/a'],
            [venvB, '/opt/b']
        ] as const) {
            fs.mkdirSync(path.join(venvPath, 'bin'), { recursive: true });
            fs.symlinkSync(basePython, path.join(venvPath, 'bin', 'python'));
            fs.writeFileSync(path.join(venvPath, 'pyvenv.cfg'), `home = ${home}\n`);
        }

        const pythonA = path.join(venvA, 'bin', 'python');
        const pythonB = path.join(venvB, 'bin', 'python');
        expect(fs.realpathSync(pythonA)).toBe(fs.realpathSync(pythonB));

        const idA = computePythonTargetId('venv', pythonA, venvA);
        const idB = computePythonTargetId('venv', pythonB, venvB);
        expect(idA).not.toBe(idB);
        expect(idA).toMatch(/^[a-f0-9]+$/);
        expect(computePythonTargetId('venv', pythonA, venvA)).toBe(idA);

        const resolver = new PythonTargetResolver();
        const environments = [
            envFor({ envPath: venvA, pythonPath: pythonA }, { name: 'env-a' }),
            envFor({ envPath: venvB, pythonPath: pythonB }, { name: 'env-b' })
        ];
        const listed = await resolver.listTargets(environments);
        expect(listed.targets.map((target) => target.id)).toEqual([idA, idB]);

        const resolvedA = await resolver.resolve(idA, environments);
        const resolvedB = await resolver.resolve(idB, environments);
        expect(resolvedA.error).toBeUndefined();
        expect(resolvedB.error).toBeUndefined();
        expect(resolvedA.launch?.executable).toBe(pythonA);
        expect(resolvedB.launch?.executable).toBe(pythonB);
        expect(resolvedA.launch?.envPath).toBe(venvA);
        expect(resolvedB.launch?.envPath).toBe(venvB);
        expect(resolvedA.launch?.environment.VIRTUAL_ENV).toBe(venvA);
        expect(resolvedB.launch?.environment.VIRTUAL_ENV).toBe(venvB);
    });

    it('changes revision when the environment metadata or executable is rebuilt at the same path', async () => {
        const venv = makeVenv(tmpDir, 'rebuild');
        const before = await computePythonTargetRevision(venv.pythonPath, venv.envPath);
        expect(before.exists).toBe(true);
        expect(await buildTargetRevision(venv.pythonPath, venv.envPath)).toBe(before.revision);

        const stable = await computePythonTargetRevision(venv.pythonPath, venv.envPath);
        expect(stable.revision).toBe(before.revision);

        fs.writeFileSync(path.join(venv.envPath, 'pyvenv.cfg'), 'home = /usr/bin\nversion = 3.12.1\n');
        const afterMetadata = await computePythonTargetRevision(venv.pythonPath, venv.envPath);
        expect(afterMetadata.exists).toBe(true);
        expect(afterMetadata.revision).not.toBe(before.revision);

        fs.rmSync(venv.pythonPath);
        fs.writeFileSync(venv.pythonPath, '#!/bin/sh\necho rebuilt-executable\n');
        const afterReplace = await computePythonTargetRevision(venv.pythonPath, venv.envPath);
        expect(afterReplace.exists).toBe(true);
        expect(afterReplace.revision).not.toBe(afterMetadata.revision);
    });

    it('reports missing executables without throwing', async () => {
        const missingPath = path.join(tmpDir, 'missing', 'bin', 'python');
        await expect(computePythonTargetRevision(missingPath, path.join(tmpDir, 'missing'))).resolves.toEqual({
            revision: 'missing',
            exists: false
        });
        await expect(buildTargetRevision(missingPath)).resolves.toBe('missing');

        const resolver = new PythonTargetResolver();
        const env: NukeEnvironment = {
            name: 'missing',
            pythonPath: missingPath,
            type: 'venv',
            envPath: path.join(tmpDir, 'missing')
        };
        const listed = await resolver.listTargets([env]);
        expect(listed.targets[0].revision).toBe('missing');
        const id = computePythonTargetId('venv', missingPath, env.envPath);

        const resolved = await resolver.resolve(id, [env]);
        expect(resolved.error).toBe('unavailableTarget');
        expect(resolved.launch).toBeUndefined();
        expect(resolved.target?.revision).toBe('missing');
        const exact = await resolver.resolveExact(id, 'rev-anything', [env]);
        expect(exact.error).toBe('unavailableTarget');
        expect(exact.launch).toBeUndefined();
    });

    it('handles spaces, non-ASCII paths and path normalization', async () => {
        const spaceRoot = path.join(tmpDir, 'folder with space', 'café');
        fs.mkdirSync(spaceRoot, { recursive: true });
        const venv = makeVenv(spaceRoot, 'vénv one');
        const info = await computePythonTargetRevision(venv.pythonPath, venv.envPath);
        expect(info.exists).toBe(true);

        const id = computePythonTargetId('venv', venv.pythonPath, venv.envPath);
        expect(computePythonTargetId('venv', path.join(venv.envPath, 'bin', '..', 'bin', 'python'), `${venv.envPath}${path.sep}`)).toBe(id);

        const resolver = new PythonTargetResolver();
        const env = envFor(venv);
        const resolved = await resolver.resolve(id, [env]);
        expect(resolved.error).toBeUndefined();
        expect(resolved.launch?.environment.VIRTUAL_ENV).toBe(venv.envPath);
        expect(resolved.launch?.environment.PATH.split(path.delimiter)[0]).toBe(path.join(venv.envPath, 'bin'));

        const upper = computePythonTargetId('venv', '/tmp/Env/bin/python', '/tmp/Env');
        const lower = computePythonTargetId('venv', '/tmp/env/bin/python', '/tmp/env');
        if (process.platform === 'win32') {
            expect(upper).toBe(lower);
        } else {
            expect(upper).not.toBe(lower);
        }
    });

    it('filters credentials and IDE internals from launch environments while activating the target', () => {
        const envPath = path.join(tmpDir, 'env with space', 'café-venv');
        const baseEnv: NodeJS.ProcessEnv = {
            PATH: '/usr/local/bin:/usr/bin:/bin',
            HOME: '/home/tester',
            LANG: 'en_US.UTF-8',
            NORMAL_VAR: 'keep',
            OPENMC_CROSS_SECTIONS: '/data/cross_sections.xml',
            OPENMC_CHAIN_FILE: '/data/chain.xml',
            NUKE_DIR: '/opt/nuke',
            THEIA_TOKEN: 'theia-secret',
            theia_mode: 'dev',
            VSCODE_IPC_HOOK: '/tmp/vscode.sock',
            GITHUB_TOKEN: 'ghp-secret',
            GH_TOKEN: 'gh-secret',
            SSH_AUTH_SOCK: '/tmp/agent.sock',
            MY_SECRET: 'secret',
            DB_PASSWORD: 'password',
            SERVICE_API_KEY: 'key',
            AUTH_COOKIE: 'cookie',
            GOOGLE_APPLICATION_CREDENTIALS: '/tmp/creds.json',
            VIRTUAL_ENV: '/old/venv',
            CONDA_PREFIX: '/old/conda',
            CONDA_DEFAULT_ENV: 'old'
        };

        const venvEnv = buildLaunchEnvironment(baseEnv, targetRef('venv'), envPath);
        expect(venvEnv.VIRTUAL_ENV).toBe(envPath);
        expect(venvEnv.CONDA_PREFIX).toBeUndefined();
        expect(venvEnv.CONDA_DEFAULT_ENV).toBeUndefined();
        expect(venvEnv.PATH).toBe([path.join(envPath, 'bin'), '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter));
        expect(venvEnv.HOME).toBe('/home/tester');
        expect(venvEnv.LANG).toBe('en_US.UTF-8');
        expect(venvEnv.NORMAL_VAR).toBe('keep');
        expect(venvEnv.OPENMC_CROSS_SECTIONS).toBe('/data/cross_sections.xml');
        expect(venvEnv.OPENMC_CHAIN_FILE).toBe('/data/chain.xml');
        expect(venvEnv.NUKE_DIR).toBe('/opt/nuke');
        for (const blocked of [
            'THEIA_TOKEN',
            'theia_mode',
            'VSCODE_IPC_HOOK',
            'GITHUB_TOKEN',
            'GH_TOKEN',
            'SSH_AUTH_SOCK',
            'MY_SECRET',
            'DB_PASSWORD',
            'SERVICE_API_KEY',
            'AUTH_COOKIE',
            'GOOGLE_APPLICATION_CREDENTIALS'
        ]) {
            expect(venvEnv).not.toHaveProperty(blocked);
        }

        const condaEnv = buildLaunchEnvironment(baseEnv, targetRef('conda'), '/opt/conda/envs/project');
        expect(condaEnv.CONDA_PREFIX).toBe('/opt/conda/envs/project');
        expect(condaEnv.VIRTUAL_ENV).toBeUndefined();
        expect(condaEnv.PATH.split(path.delimiter)[0]).toBe(path.join('/opt/conda/envs/project', 'bin'));

        const systemEnv = buildLaunchEnvironment(baseEnv, targetRef('system'));
        expect(systemEnv.VIRTUAL_ENV).toBeUndefined();
        expect(systemEnv.CONDA_PREFIX).toBeUndefined();
        expect(systemEnv.PATH).toBe(baseEnv.PATH);

        const relativeEnv = buildLaunchEnvironment(baseEnv, targetRef('venv'), 'local venv', '/workspace/project');
        expect(relativeEnv.VIRTUAL_ENV).toBe(path.join('/workspace/project', 'local venv'));
        expect(relativeEnv.PATH.split(path.delimiter)[0]).toBe(path.join('/workspace/project', 'local venv', 'bin'));
    });

    it('adds display paths only for colliding names and dedupes targets', async () => {
        const first = makeConda(tmpDir, 'envs/first');
        const second = makeConda(tmpDir, 'envs/second');
        const third = makeConda(tmpDir, 'envs/third');
        const firstEnv = envFor(first, { name: 'base', type: 'conda', envPath: first.envPath });
        const secondEnv = envFor(second, { name: 'base', type: 'conda', envPath: second.envPath });
        const thirdEnv = envFor(third, { name: 'unique', type: 'conda', envPath: third.envPath });
        const resolver = new PythonTargetResolver();

        const listed = await resolver.listTargets([firstEnv, secondEnv, thirdEnv], secondEnv, ['scan warning']);
        expect(listed.targets).toHaveLength(3);
        const firstTarget = listed.targets.find((target) => target.displayPath === first.envPath);
        const secondTarget = listed.targets.find((target) => target.displayPath === second.envPath);
        const thirdTarget = listed.targets.find((target) => target.displayName === 'unique');
        expect(firstTarget?.displayName).toBe('base');
        expect(secondTarget?.displayName).toBe('base');
        expect(thirdTarget?.displayPath).toBeUndefined();
        expect(listed.selectedTargetId).toBe(secondTarget?.id);
        expect(listed.warnings).toEqual(['scan warning']);

        const deduped = await resolver.listTargets([firstEnv, { ...firstEnv }, thirdEnv]);
        expect(deduped.targets).toHaveLength(2);
        expect(
            deduped.targets.find((target) => target.id === computePythonTargetId('conda', first.pythonPath, first.envPath))?.displayPath
        ).toBeUndefined();

        const aliasEnv = envFor(first, { name: 'alias', type: 'conda', envPath: path.join(tmpDir, 'alias-prefix') });
        const withAlias = await resolver.listTargets([firstEnv, aliasEnv]);
        expect(withAlias.targets).toHaveLength(2);
    });

    it('detects stale revisions and returns current targets on exact resolution', async () => {
        const venv = makeVenv(tmpDir, 'stale');
        const env = envFor(venv);
        const resolver = new PythonTargetResolver();
        const listed = await resolver.listTargets([env]);
        const target = listed.targets[0];

        const resolved = await resolver.resolveExact(target.id, target.revision, [env]);
        expect(resolved.error).toBeUndefined();
        expect(resolved.launch?.targetId).toBe(target.id);
        expect(resolved.launch?.revision).toBe(target.revision);
        expect(resolved.launch?.cwdPolicy).toBe('document');

        fs.writeFileSync(path.join(venv.envPath, 'pyvenv.cfg'), 'home = /usr/bin\nversion = 3.13.0\n');
        const stale = await resolver.resolveExact(target.id, target.revision, [env]);
        expect(stale.error).toBe('staleTarget');
        expect(stale.launch).toBeUndefined();
        expect(stale.target?.revision).not.toBe(target.revision);
        expect(stale.message).toBeTruthy();

        const current = await resolver.resolve(target.id, [env]);
        expect(current.error).toBeUndefined();
        expect(current.target?.revision).toBe(stale.target?.revision);
        const revalidated = await resolver.resolveExact(target.id, current.target!.revision, [env]);
        expect(revalidated.error).toBeUndefined();
        expect(revalidated.launch?.revision).toBe(current.target?.revision);

        const unknown = await resolver.resolveExact('nonexistent-target', target.revision, [env]);
        expect(unknown.error).toBe('unavailableTarget');
        expect(unknown.target).toBeUndefined();
    });
});
