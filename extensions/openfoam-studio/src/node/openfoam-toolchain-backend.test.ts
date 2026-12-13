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
import { afterEach, describe, expect, it } from 'vitest';
import type { FfnEnvironmentStatus } from '../common/openfoam-studio-protocol';
import { OpenFOAMBackendServiceImpl } from './openfoam-backend-service';
import { OpenFOAMToolchainStore } from './openfoam-toolchain-store';

const temporary: string[] = [];

afterEach(() => {
    for (const directory of temporary.splice(0)) {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

function sourceTree(): { root: string; bashrc: string; store: OpenFOAMToolchainStore; base: string } {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-toolchain-backend-'));
    temporary.push(base);
    const root = path.join(base, 'OpenFOAM-v2606');
    fs.mkdirSync(path.join(root, 'etc'), { recursive: true });
    const bashrc = path.join(root, 'etc', 'bashrc');
    fs.writeFileSync(bashrc, 'export WM_PROJECT_VERSION=v2606\n');
    const store = new OpenFOAMToolchainStore({
        root: path.join(base, 'store'),
        homeDirectory: path.join(base, 'home'),
        environment: {},
        platform: 'linux',
        arch: 'x64',
        optRoot: path.join(base, 'opt'),
        usrLibRoot: path.join(base, 'usr-lib')
    });
    return { root, bashrc, store, base };
}

function serviceWith(store: OpenFOAMToolchainStore): OpenFOAMBackendServiceImpl {
    const service = new OpenFOAMBackendServiceImpl();
    (service as unknown as { toolchainStore: OpenFOAMToolchainStore }).toolchainStore = store;
    return service;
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

describe('OpenFOAM backend toolchain methods', () => {
    it('lists, registers, validates, selects, resolves, and removes through the RPC surface', async () => {
        const space = sourceTree();
        const service = serviceWith(space.store);

        const empty = await service.listToolchains();
        expect(empty.success).toBe(true);
        expect(empty.toolchains).toEqual([]);

        const registered = await service.registerToolchain({
            bashrc: space.bashrc,
            pythonCommand: '/opt/envs/nuke/bin/python',
            label: 'Test OpenFOAM'
        });
        expect(registered.success).toBe(true);
        expect(registered.created).toBe(true);
        expect(registered.toolchain?.registered).toBe(true);
        expect(registered.toolchain?.current).toBe(false);
        const id = registered.toolchain!.descriptor.id;

        const current = await service.setCurrentToolchain({ id });
        expect(current).toEqual({ success: true, currentId: id, findings: [] });

        const listed = await service.listToolchains();
        expect(listed.currentId).toBe(id);
        expect(listed.toolchains).toHaveLength(1);
        expect(listed.toolchains[0].current).toBe(true);

        (service as unknown as { checkEnvironment: () => Promise<FfnEnvironmentStatus> }).checkEnvironment = async () => environment();
        const validated = await service.validateToolchain({ id });
        expect(validated.success).toBe(true);
        expect(validated.health?.state).toBe('ready');
        expect(validated.toolchain?.descriptor.versions).toEqual({ openfoam: 'v2606', ffn: 'v2512', foamlib: '2512.1' });
        expect(validated.toolchain?.current).toBe(true);

        const resolved = await service.resolveToolchain({ projectToolchainId: id });
        expect(resolved.success).toBe(true);
        expect(resolved.resolution?.descriptor.id).toBe(id);
        expect(resolved.resolution?.provenance).toBe('project');

        const unresolved = await service.resolveToolchain({ explicitToolchainId: 'openfoam-missing', projectToolchainId: id });
        expect(unresolved.success).toBe(false);
        expect(unresolved.resolution).toBeUndefined();
        expect(unresolved.findings[0].code).toBe('openfoam.toolchain-unresolved');

        const refused = await service.removeToolchain({ id });
        expect(refused.success).toBe(false);
        expect(refused.findings[0].code).toBe('openfoam.toolchain-current-in-use');
        await service.setCurrentToolchain({ id: null });
        expect((await service.removeToolchain({ id })).success).toBe(true);
        expect((await service.listToolchains()).toolchains).toEqual([]);
    });
});
