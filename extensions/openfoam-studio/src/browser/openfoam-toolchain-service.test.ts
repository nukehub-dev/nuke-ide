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

import { describe, expect, it, vi } from 'vitest';
import type { NukeToolchainDescriptor } from 'nuke-core/lib/common';

vi.mock('./openfoam-state-manager', () => ({ OpenFOAMStateManager: Symbol('OpenFOAMStateManager') }));
import { OpenFOAMToolchainService } from './openfoam-toolchain-service';
import type { OpenFOAMStudioBackendService } from '../common/openfoam-studio-protocol';

const descriptor: NukeToolchainDescriptor = {
    version: 1,
    id: 'openfoam-v2606',
    provider: 'openfoam-studio',
    label: 'OpenFOAM v2606',
    kind: 'mixed',
    backend: 'local',
    platform: { os: 'linux', arch: 'x64' },
    versions: { openfoam: 'v2606' },
    root: '/opt/OpenFOAM-v2606',
    paths: { bashrc: '/opt/OpenFOAM-v2606/etc/bashrc' },
    env: {},
    license: { name: 'GPL-3.0-or-later', notice: 'GPL notice' },
    installedAt: '2026-12-09T00:00:00.000Z',
    health: 'unknown',
    payload: { pythonCommand: '/opt/env/bin/python' }
};

function service(options: {
    projectPath?: string;
    projectToolchainId?: string;
    preference?: string;
    resolution?: unknown;
}): OpenFOAMToolchainService {
    const backend = {
        resolveToolchain: vi.fn(
            async () =>
                options.resolution ?? {
                    success: true,
                    resolution: { descriptor, provenance: 'project', warnings: [] },
                    findings: []
                }
        )
    } as unknown as OpenFOAMStudioBackendService;
    const stateManager = {
        projectPath: options.projectPath,
        hasProject: options.projectPath !== undefined,
        getState: () => ({ kind: 'custom', toolchainId: options.projectToolchainId })
    };
    const preferences = { get: () => options.preference };
    const instance = new OpenFOAMToolchainService();
    (instance as unknown as { proxy: unknown }).proxy = backend;
    (instance as unknown as { stateManager: unknown }).stateManager = stateManager;
    (instance as unknown as { preferences: unknown }).preferences = preferences;
    return instance;
}

describe('OpenFOAMToolchainService', () => {
    it('maps a resolved project pin to the runtime bashrc and Python command', async () => {
        const result = await service({ projectPath: '/work/case.nuke-openfoam', projectToolchainId: 'openfoam-v2606' }).resolve(
            '/work/case.nuke-openfoam'
        );
        expect(result.runtime?.provenance).toBe('project');
        expect(result.runtime?.bashrc).toBe('/opt/OpenFOAM-v2606/etc/bashrc');
        expect(result.runtime?.pythonCommand).toBe('/opt/env/bin/python');
        expect(result.blockedReason).toBeUndefined();
    });

    it('reports a pinned-but-unregistered project toolchain as blocked', async () => {
        const result = await service({
            projectPath: '/work/case.nuke-openfoam',
            projectToolchainId: 'missing-toolchain',
            resolution: {
                success: false,
                findings: [{ severity: 'error', code: 'openfoam.toolchain-unresolved', message: 'The project toolchain is missing.' }]
            }
        }).resolve('/work/case.nuke-openfoam');
        expect(result.runtime).toBeUndefined();
        expect(result.blockedReason).toBe('The project toolchain is missing.');
    });

    it('uses the global preference when the project has no pin', async () => {
        const result = await service({
            projectPath: '/work/case.nuke-openfoam',
            preference: 'openfoam-v2606',
            resolution: { success: true, resolution: { descriptor, provenance: 'setting', warnings: ['review'] }, findings: [] }
        }).resolve('/work/case.nuke-openfoam');
        expect(result.runtime?.provenance).toBe('setting');
        expect(result.runtime?.warnings).toEqual(['review']);
    });
});
