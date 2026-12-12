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
// 3. Neither the name of the copyright holder nor the names of its contributors
//    may be used to endorse or promote products derived from this software
//    without specific prior written permission.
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

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isValidNukeToolchainDescriptor } from 'nuke-core/lib/common';
import type { FfnEnvironmentStatus } from '../common/openfoam-studio-protocol';
import { createOpenFOAMToolchainDescriptor, OPENFOAM_TOOLCHAIN_PROVIDER_ID } from '../common/openfoam-toolchain';
import {
    OpenFOAMToolchainStore,
    OPENFOAM_TOOLCHAIN_CURRENT_FILE,
    OPENFOAM_TOOLCHAIN_MANIFEST_FILE,
    OPENFOAM_TOOLCHAIN_MANIFEST_MAX_BYTES,
    resolveOpenFOAMToolchainRoot
} from './openfoam-toolchain-store';

const temporary: string[] = [];

afterEach(() => {
    for (const directory of temporary.splice(0)) {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

interface Fixture {
    base: string;
    root: string;
    home: string;
    opt: string;
    usr: string;
    store: OpenFOAMToolchainStore;
}

function fixture(environment: NodeJS.ProcessEnv = {}): Fixture {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-toolchain-'));
    temporary.push(base);
    const root = path.join(base, 'store');
    const home = path.join(base, 'home');
    const opt = path.join(base, 'opt');
    const usr = path.join(base, 'usr-lib');
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(opt, { recursive: true });
    fs.mkdirSync(usr, { recursive: true });
    const store = new OpenFOAMToolchainStore({
        root,
        homeDirectory: home,
        environment,
        platform: 'linux',
        arch: 'x64',
        optRoot: opt,
        usrLibRoot: usr
    });
    return { base, root, home, opt, usr, store };
}

interface Tree {
    root: string;
    bashrc: string;
}

function tree(parent: string, name = 'OpenFOAM-v2606', contents = 'export WM_PROJECT_VERSION=v2606\n'): Tree {
    const root = path.join(parent, name);
    fs.mkdirSync(path.join(root, 'etc'), { recursive: true });
    const bashrc = path.join(root, 'etc', 'bashrc');
    fs.writeFileSync(bashrc, contents);
    return { root, bashrc };
}

function environment(overrides: Partial<FfnEnvironmentStatus> = {}): FfnEnvironmentStatus {
    return {
        success: true,
        ready: true,
        ffnAvailable: true,
        ffnVersion: 'v2512',
        openfoamAvailable: true,
        openfoamVersion: 'v2606',
        solverAvailable: true,
        foamlibAvailable: true,
        foamlibVersion: '2512.1',
        mpiAvailable: true,
        missing: [],
        findings: [],
        ...overrides
    };
}

function manifestOf(fixture: Fixture, id: string): Record<string, unknown> {
    return JSON.parse(fs.readFileSync(path.join(fixture.root, id, OPENFOAM_TOOLCHAIN_MANIFEST_FILE), 'utf8'));
}

describe('OpenFOAM toolchain root', () => {
    it('honors NUKE_OPENFOAM_TOOLCHAIN_ROOT and defaults below the home directory', () => {
        expect(resolveOpenFOAMToolchainRoot({ NUKE_OPENFOAM_TOOLCHAIN_ROOT: '/tmp/custom-toolchains' }, '/home/tester')).toBe(
            '/tmp/custom-toolchains'
        );
        expect(resolveOpenFOAMToolchainRoot({}, '/home/tester')).toBe('/home/tester/.nuke-ide/toolchains/openfoam-studio');
    });
});

describe('OpenFOAM toolchain registration', () => {
    it('writes a private, valid version-1 manifest without running a probe', () => {
        const space = fixture();
        const source = tree(space.base);
        const result = space.store.registerExisting({
            bashrc: source.bashrc,
            pythonCommand: '/opt/envs/nuke/bin/python',
            label: 'My OpenFOAM'
        });

        expect(result.created).toBe(true);
        expect(result.findings).toEqual([]);
        expect(result.descriptor).toBeDefined();
        const descriptor = result.descriptor!;
        expect(isValidNukeToolchainDescriptor(descriptor)).toBe(true);
        expect(descriptor.id).toBe('openfoam-v2606');
        expect(descriptor.provider).toBe(OPENFOAM_TOOLCHAIN_PROVIDER_ID);
        expect(descriptor.kind).toBe('mixed');
        expect(descriptor.backend).toBe('local');
        expect(descriptor.platform).toEqual({ os: 'linux', arch: 'x64' });
        expect(descriptor.root).toBe(source.root);
        expect(descriptor.paths.bashrc).toBe(source.bashrc);
        expect(descriptor.label).toBe('My OpenFOAM');
        expect(descriptor.health).toBe('unknown');
        expect(descriptor.validatedAt).toBeUndefined();
        expect(descriptor.license.spdx).toBe('GPL-3.0-or-later');
        expect(descriptor.payload).toEqual({ openfoamRoot: source.root, pythonCommand: '/opt/envs/nuke/bin/python' });
        expect(manifestOf(space, descriptor.id)).toEqual(descriptor);

        const file = path.join(space.root, descriptor.id, OPENFOAM_TOOLCHAIN_MANIFEST_FILE);
        expect(fs.statSync(file).mode & 0o777).toBe(0o600);
        expect(fs.statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
    });

    it('treats the same canonical bashrc as one stable, idempotent registration', () => {
        const space = fixture();
        const source = tree(space.base);
        const first = space.store.registerExisting({ bashrc: source.bashrc });
        const second = space.store.registerExisting({ bashrc: path.join(source.root, 'etc', '..', 'etc', 'bashrc'), label: 'Renamed' });

        expect(second.created).toBe(false);
        expect(second.descriptor!.id).toBe(first.descriptor!.id);
        expect(second.descriptor!.label).toBe('Renamed');
        expect(second.findings[0].code).toBe('openfoam.toolchain-already-registered');
        expect(fs.readdirSync(space.root).filter((name) => name !== OPENFOAM_TOOLCHAIN_CURRENT_FILE)).toHaveLength(1);
    });

    it('keeps same-version trees distinct with a short hash suffix', () => {
        const space = fixture();
        const first = tree(path.join(space.base, 'one'));
        const second = tree(path.join(space.base, 'two'));
        const one = space.store.registerExisting({ bashrc: first.bashrc });
        const two = space.store.registerExisting({ bashrc: second.bashrc });

        expect(one.descriptor!.id).toBe('openfoam-v2606');
        expect(two.descriptor!.id).toMatch(/^openfoam-v2606-[0-9a-f]{8}$/);
        expect(isValidNukeToolchainDescriptor(two.descriptor!)).toBe(true);
        expect(fs.existsSync(path.join(space.root, one.descriptor!.id, OPENFOAM_TOOLCHAIN_MANIFEST_FILE))).toBe(true);
        expect(fs.existsSync(path.join(space.root, two.descriptor!.id, OPENFOAM_TOOLCHAIN_MANIFEST_FILE))).toBe(true);
    });

    it('does not overwrite an occupied id directory even when its manifest is malformed', () => {
        const space = fixture();
        fs.mkdirSync(path.join(space.root, 'openfoam-v2606'), { recursive: true });
        fs.writeFileSync(path.join(space.root, 'openfoam-v2606', OPENFOAM_TOOLCHAIN_MANIFEST_FILE), '{"broken":true}');
        const source = tree(space.base);
        const result = space.store.registerExisting({ bashrc: source.bashrc });

        expect(result.descriptor!.id).toMatch(/^openfoam-v2606-[0-9a-f]{8}$/);
        expect(fs.readFileSync(path.join(space.root, 'openfoam-v2606', OPENFOAM_TOOLCHAIN_MANIFEST_FILE), 'utf8')).toBe('{"broken":true}');
    });

    it('rejects missing, empty, and non-canonical bashrc selections', () => {
        const space = fixture();
        const missing = space.store.registerExisting({ bashrc: path.join(space.base, 'missing', 'etc', 'bashrc') });
        expect(missing.created).toBe(false);
        expect(missing.findings[0].code).toBe('openfoam.toolchain-invalid-bashrc');

        const empty = tree(space.base, 'OpenFOAM-empty', '');
        expect(space.store.registerExisting({ bashrc: empty.bashrc }).findings[0].code).toBe('openfoam.toolchain-invalid-bashrc');

        const directory = path.join(space.base, 'OpenFOAM-directory');
        fs.mkdirSync(path.join(directory, 'etc', 'bashrc'), { recursive: true });
        expect(space.store.registerExisting({ bashrc: path.join(directory, 'etc', 'bashrc') }).findings[0].code).toBe(
            'openfoam.toolchain-invalid-bashrc'
        );

        const flat = path.join(space.base, 'OpenFOAM-flat');
        fs.mkdirSync(flat, { recursive: true });
        fs.writeFileSync(path.join(flat, 'bashrc'), 'export WM_PROJECT_VERSION=v2606\n');
        expect(space.store.registerExisting({ bashrc: path.join(flat, 'bashrc') }).findings[0].code).toBe(
            'openfoam.toolchain-invalid-bashrc'
        );
        expect(fs.existsSync(space.root)).toBe(false);
    });

    it('rejects unsafe ids for read, resolve, current, and remove', () => {
        const space = fixture();
        const source = tree(space.base);
        const registered = space.store.registerExisting({ bashrc: source.bashrc });
        const escaped = path.join(space.base, 'escape');

        expect(space.store.get('../../escape').findings[0].code).toBe('openfoam.toolchain-invalid-id');
        expect(space.store.remove('../escape').findings[0].code).toBe('openfoam.toolchain-invalid-id');
        expect(space.store.setCurrent('../escape').success).toBe(false);
        expect(space.store.resolve({ explicitToolchainId: '../escape' }).findings[0].code).toBe('openfoam.toolchain-invalid-id');
        expect(space.store.resolve({ projectToolchainId: '../../escape' }).success).toBe(false);
        expect(fs.existsSync(escaped)).toBe(false);
        expect(fs.existsSync(path.join(space.root, OPENFOAM_TOOLCHAIN_CURRENT_FILE))).toBe(false);
        expect(space.store.get(registered.descriptor!.id).descriptor?.id).toBe(registered.descriptor!.id);
    });
});

describe('OpenFOAM toolchain validation', () => {
    it('probes the canonical bashrc and persists ready health, versions, and time', async () => {
        const space = fixture();
        const source = tree(space.base);
        const registered = space.store.registerExisting({ bashrc: source.bashrc, pythonCommand: '/opt/envs/nuke/bin/python' });
        const probe = vi.fn(async () => environment());

        const outcome = await space.store.validate(registered.descriptor!.id, probe);
        expect(probe).toHaveBeenCalledWith({ bashrc: source.bashrc, pythonCommand: '/opt/envs/nuke/bin/python' });
        expect(outcome.health?.state).toBe('ready');
        expect(outcome.descriptor?.health).toBe('ready');
        expect(outcome.descriptor?.versions).toEqual({ openfoam: 'v2606', ffn: 'v2512', foamlib: '2512.1' });
        expect(outcome.descriptor?.validatedAt).toBe(outcome.health?.checkedAt);
        expect(manifestOf(space, registered.descriptor!.id)).toEqual(outcome.descriptor);
    });

    it('persists incomplete, incompatible, and broken probe outcomes', async () => {
        const space = fixture();
        const source = tree(space.base);
        const registered = space.store.registerExisting({ bashrc: source.bashrc });
        const id = registered.descriptor!.id;

        const incomplete = await space.store.validate(id, async () =>
            environment({
                ready: false,
                missing: ['GeN-Foam'],
                findings: [{ severity: 'error', code: 'openfoam.missing-solver', message: 'GeN-Foam is missing.' }]
            })
        );
        expect(incomplete.health?.state).toBe('incomplete');
        expect(manifestOf(space, id).health).toBe('incomplete');

        const incompatible = await space.store.validate(id, async () =>
            environment({
                ready: false,
                findings: [{ severity: 'error', code: 'openfoam.mismatch-ffn', message: 'FFN is old.' }]
            })
        );
        expect(incompatible.health?.state).toBe('incompatible');
        expect(manifestOf(space, id).health).toBe('incompatible');

        const broken = await space.store.validate(id, async () => {
            throw new Error('probe crashed');
        });
        expect(broken.health?.state).toBe('broken');
        expect(broken.health?.findings[0].code).toBe('openfoam.toolchain-probe-failed');
        expect(manifestOf(space, id).health).toBe('broken');
        expect(manifestOf(space, id).validatedAt).toBeDefined();
    });

    it('does not validate unknown or unsafe ids', async () => {
        const space = fixture();
        const probe = vi.fn(async () => environment());
        expect((await space.store.validate('openfoam-missing', probe)).descriptor).toBeUndefined();
        expect((await space.store.validate('../../escape', probe)).findings[0].code).toBe('openfoam.toolchain-invalid-id');
        expect(probe).not.toHaveBeenCalled();
    });
});

describe('OpenFOAM toolchain current pointer', () => {
    it('sets, reports, and clears a private current pointer', () => {
        const space = fixture();
        const source = tree(space.base);
        const registered = space.store.registerExisting({ bashrc: source.bashrc });
        const id = registered.descriptor!.id;

        expect(space.store.setCurrent(id).success).toBe(true);
        const file = path.join(space.root, OPENFOAM_TOOLCHAIN_CURRENT_FILE);
        expect(fs.readFileSync(file, 'utf8')).toBe(`${id}\n`);
        expect(fs.statSync(file).mode & 0o777).toBe(0o600);
        expect(space.store.currentId()).toBe(id);
        const discovered = space.store.discover();
        expect(discovered.candidates.find((candidate) => candidate.descriptor.id === id)?.current).toBe(true);

        expect(space.store.setCurrent(null).success).toBe(true);
        expect(fs.existsSync(file)).toBe(false);
        expect(space.store.currentId()).toBeUndefined();
        expect(space.store.setCurrent('').success).toBe(true);
        expect(fs.existsSync(file)).toBe(false);
    });

    it('rejects an unknown current id and refuses to remove the current toolchain', () => {
        const space = fixture();
        const source = tree(space.base);
        const registered = space.store.registerExisting({ bashrc: source.bashrc });
        const id = registered.descriptor!.id;

        const unknown = space.store.setCurrent('openfoam-missing');
        expect(unknown.success).toBe(false);
        expect(unknown.findings[0].code).toBe('openfoam.toolchain-missing');
        expect(fs.existsSync(path.join(space.root, OPENFOAM_TOOLCHAIN_CURRENT_FILE))).toBe(false);

        expect(space.store.setCurrent(id).success).toBe(true);
        const removed = space.store.remove(id);
        expect(removed.success).toBe(false);
        expect(removed.findings[0].code).toBe('openfoam.toolchain-current-in-use');
        expect(fs.existsSync(path.join(space.root, id))).toBe(true);

        expect(space.store.setCurrent(id).success).toBe(true);
        expect(space.store.setCurrent(null).success).toBe(true);
        expect(space.store.remove(id).success).toBe(true);
        expect(fs.existsSync(path.join(space.root, id))).toBe(false);
    });

    it('reports a dangling pointer without resolving it', () => {
        const space = fixture();
        fs.mkdirSync(space.root, { recursive: true });
        fs.writeFileSync(path.join(space.root, OPENFOAM_TOOLCHAIN_CURRENT_FILE), 'openfoam-gone\n');

        const discovered = space.store.discover();
        expect(discovered.findings.some((finding) => finding.code === 'openfoam.toolchain-current-missing')).toBe(true);
        expect(space.store.currentId()).toBeUndefined();
        const resolved = space.store.resolve();
        expect(resolved.success).toBe(false);
        expect(resolved.findings[0].code).toBe('openfoam.toolchain-current-missing');
    });

    it('keeps removed pins unresolved when a different tree has the same version', () => {
        const space = fixture();
        const first = space.store.registerExisting({ bashrc: tree(path.join(space.base, 'first')).bashrc }).descriptor!;
        expect(space.store.remove(first.id).success).toBe(true);
        const second = space.store.registerExisting({ bashrc: tree(path.join(space.base, 'second')).bashrc }).descriptor!;
        expect(second.id).not.toBe(first.id);
        expect(space.store.resolve({ projectToolchainId: first.id }).success).toBe(false);
        expect(space.store.resolve({ projectToolchainId: second.id }).resolution?.descriptor.paths.bashrc).toBe(second.paths.bashrc);
        const discovered = space.store.discover();
        expect(discovered.candidates.filter(({ registered }) => registered).map(({ descriptor }) => descriptor.id)).toEqual([second.id]);
        expect(discovered.findings.some(({ code }) => code === 'openfoam.toolchain-manifest-invalid')).toBe(false);
    });

    it('detects a managed OpenFOAM tree under the toolchain src root', () => {
        const space = fixture();
        const managed = tree(path.join(space.root, 'src'), 'OpenFOAM-v2606');
        const discovered = space.store.discover();
        const candidate = discovered.candidates.find(({ descriptor }) => descriptor.paths.bashrc === managed.bashrc);
        expect(candidate?.registered).toBe(false);
        expect(candidate?.descriptor.payload?.openfoamDetected).toBe(true);
        expect(candidate?.descriptor.payload?.openfoamManaged).toBe(true);
    });

    it('marks a registered tree under the managed root without marking an external tree', () => {
        const space = fixture();
        const managed = tree(path.join(space.root, 'src'), 'OpenFOAM-v2606');
        const external = tree(space.base, 'OpenFOAM-v2406');
        const registered = space.store.registerExisting({ bashrc: managed.bashrc }).descriptor!;
        const other = space.store.registerExisting({ bashrc: external.bashrc }).descriptor!;
        expect(registered.payload?.openfoamManaged).toBe(true);
        expect(other.payload?.openfoamManaged).toBeUndefined();
    });

    it('does not recreate a registration removed during validation', async () => {
        const space = fixture();
        const id = space.store.registerExisting({ bashrc: tree(space.base).bashrc }).descriptor!.id;
        const validation = await space.store.validate(id, async () => {
            expect(space.store.remove(id).success).toBe(true);
            return environment();
        });
        expect(validation.descriptor).toBeUndefined();
        expect(space.store.resolve({ projectToolchainId: id }).success).toBe(false);
    });
});

describe('OpenFOAM toolchain discovery', () => {
    it('finds explicit, NUKE_DIR, home, opt, and /usr/lib candidates without recursing home', () => {
        const base = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-discovery-'));
        temporary.push(base);
        const wm = tree(path.join(base, 'wm'), 'OpenFOAM-v2606');
        const nukeContainer = path.join(base, 'nuke');
        const nuke = tree(nukeContainer, 'OpenFOAM-v2512');
        const home = path.join(base, 'home');
        const homeFooam = tree(path.join(home, 'openfoam'), 'OpenFOAM-v2406');
        const homeUpper = tree(path.join(home, 'OpenFOAM'), 'OpenFOAM-v2306');
        const opt = path.join(base, 'opt');
        const optTree = tree(opt, 'openfoam-10');
        const usr = path.join(base, 'usr-lib');
        const usrTree = tree(usr, 'openfoam-9');
        const unreachable = tree(path.join(home, 'Projects'), 'OpenFOAM-v1');
        const store = new OpenFOAMToolchainStore({
            root: path.join(base, 'store'),
            homeDirectory: home,
            environment: { WM_PROJECT_DIR: wm.root, NUKE_DIR: nukeContainer },
            platform: 'linux',
            arch: 'x64',
            optRoot: opt,
            usrLibRoot: usr
        });

        const discovered = store.discover();
        expect(discovered.success).toBe(true);
        const bashrcs = discovered.candidates.map((candidate) => candidate.descriptor.paths.bashrc);
        expect(bashrcs).toEqual(
            [wm.bashrc, nuke.bashrc, homeFooam.bashrc, homeUpper.bashrc, optTree.bashrc, usrTree.bashrc].sort((left, right) =>
                left.localeCompare(right)
            )
        );
        expect(bashrcs).not.toContain(unreachable.bashrc);
        expect(discovered.candidates.every((candidate) => !candidate.registered && !candidate.current)).toBe(true);
        expect(discovered.candidates.every((candidate) => candidate.descriptor.payload?.openfoamDetected === true)).toBe(true);
        expect(discovered.candidates.every((candidate) => isValidNukeToolchainDescriptor(candidate.descriptor))).toBe(true);
    });

    it('lists registered manifests first and never duplicates a detected realpath', () => {
        const space = fixture();
        const source = tree(space.home, 'OpenFOAM-v2606');
        const registered = space.store.registerExisting({ bashrc: source.bashrc });
        space.store.setCurrent(registered.descriptor!.id);

        const discovered = space.store.discover();
        const entry = discovered.candidates.find((candidate) => candidate.descriptor.id === registered.descriptor!.id);
        expect(entry?.registered).toBe(true);
        expect(entry?.current).toBe(true);
        expect(discovered.candidates.filter((candidate) => candidate.descriptor.paths.bashrc === source.bashrc)).toHaveLength(1);
    });

    it('deduplicates symlinked source trees by realpath', () => {
        if (process.platform === 'win32') {
            return;
        }
        const space = fixture();
        const source = tree(path.join(space.home, 'openfoam'), 'OpenFOAM-v2606');
        fs.mkdirSync(path.join(space.home, 'OpenFOAM'), { recursive: true });
        fs.symlinkSync(source.root, path.join(space.home, 'OpenFOAM', 'OpenFOAM-v2606'));
        const discovered = space.store.discover();
        expect(
            discovered.candidates.filter((candidate) => candidate.descriptor.paths.bashrc.endsWith('OpenFOAM-v2606/etc/bashrc'))
        ).toHaveLength(1);
    });

    it('gives a detected same-version tree a distinct id when the base id is registered', () => {
        const space = fixture();
        const registeredTree = tree(path.join(space.base, 'external'));
        const registered = space.store.registerExisting({ bashrc: registeredTree.bashrc });
        tree(path.join(space.home, 'openfoam'), 'OpenFOAM-v2606');

        const discovered = space.store.discover();
        const detected = discovered.candidates.find((candidate) => !candidate.registered);
        expect(registered.descriptor!.id).toBe('openfoam-v2606');
        expect(detected).toBeDefined();
        expect(detected!.descriptor.id).toMatch(/^openfoam-v2606-[0-9a-f]{8}$/);
        expect(new Set(discovered.candidates.map((candidate) => candidate.descriptor.id)).size).toBe(discovered.candidates.length);
    });

    it('reports malformed, oversized, foreign, and mismatched manifests as warnings', () => {
        const space = fixture();
        const write = (id: string, contents: string): void => {
            fs.mkdirSync(path.join(space.root, id), { recursive: true });
            fs.writeFileSync(path.join(space.root, id, OPENFOAM_TOOLCHAIN_MANIFEST_FILE), contents);
        };
        write('broken-json', '{not json');
        write('oversized', JSON.stringify({ padding: 'x'.repeat(OPENFOAM_TOOLCHAIN_MANIFEST_MAX_BYTES + 1024) }));
        write(
            'foreign',
            JSON.stringify({
                ...createOpenFOAMToolchainDescriptor({ id: 'foreign', root: '/x', bashrc: '/x/etc/bashrc' }),
                provider: 'other'
            })
        );
        write('mismatch', JSON.stringify(createOpenFOAMToolchainDescriptor({ id: 'some-other-id', root: '/x', bashrc: '/x/etc/bashrc' })));

        const discovered = space.store.discover();
        expect(discovered.success).toBe(true);
        expect(discovered.candidates).toEqual([]);
        const codes = discovered.findings.map((finding) => finding.code);
        expect(codes.filter((code) => code === 'openfoam.toolchain-manifest-invalid')).toHaveLength(4);
        expect(discovered.findings.every((finding) => finding.severity === 'warning')).toBe(true);
        expect(space.store.get('broken-json').findings[0].code).toBe('openfoam.toolchain-manifest-invalid');
    });

    it('resolves explicit, project, preference, then current without silent substitution', () => {
        const space = fixture();
        const one = space.store.registerExisting({ bashrc: tree(path.join(space.base, 'one')).bashrc });
        const two = space.store.registerExisting({ bashrc: tree(path.join(space.base, 'two')).bashrc });
        space.store.setCurrent(two.descriptor!.id);

        expect(space.store.resolve({ explicitToolchainId: one.descriptor!.id }).resolution?.descriptor.id).toBe(one.descriptor!.id);
        expect(space.store.resolve({ projectToolchainId: one.descriptor!.id }).resolution?.descriptor.id).toBe(one.descriptor!.id);
        expect(space.store.resolve({ preferenceToolchainId: one.descriptor!.id }).resolution?.descriptor.id).toBe(one.descriptor!.id);
        expect(space.store.resolve().resolution?.provenance).toBe('managed');
        expect(space.store.resolve().resolution?.descriptor.id).toBe(two.descriptor!.id);

        const missing = space.store.resolve({ explicitToolchainId: 'openfoam-missing', projectToolchainId: one.descriptor!.id });
        expect(missing.success).toBe(false);
        expect(missing.resolution).toBeUndefined();
        expect(missing.findings[0].code).toBe('openfoam.toolchain-unresolved');
    });
});
