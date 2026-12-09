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
import type { NukeToolchainDescriptor, NukeToolchainHealthResult, NukeToolchainResolution } from 'nuke-core/lib/common';
import { createOpenFOAMToolchainDescriptor } from '../common/openfoam-toolchain';
import type { OpenFOAMFrontendService } from './openfoam-studio-frontend-service';
import { OpenFOAMToolchainProvider } from './openfoam-toolchain-provider';

vi.mock('./openfoam-studio-frontend-service', () => ({ OpenFOAMFrontendService: class {} }));

function descriptor(id = 'openfoam-v2606'): NukeToolchainDescriptor {
    return createOpenFOAMToolchainDescriptor({
        id,
        root: '/home/tester/openfoam/OpenFOAM-v2606',
        bashrc: '/home/tester/openfoam/OpenFOAM-v2606/etc/bashrc',
        platform: { os: 'linux', arch: 'x64' },
        installedAt: '2026-12-09T00:00:00.000Z'
    });
}

function health(state: NukeToolchainHealthResult['state'] = 'ready'): NukeToolchainHealthResult {
    return { state, findings: [], checkedAt: '2026-12-09T01:00:00.000Z' };
}

function providerWith(service: Partial<OpenFOAMFrontendService>): OpenFOAMToolchainProvider {
    const provider = new OpenFOAMToolchainProvider();
    (provider as unknown as { openfoam: OpenFOAMFrontendService }).openfoam = service as OpenFOAMFrontendService;
    return provider;
}

describe('OpenFOAMToolchainProvider', () => {
    it('lists descriptors from the frontend service', async () => {
        const listToolchains = vi.fn(async () => ({
            success: true,
            toolchains: [
                { descriptor: descriptor('openfoam-v2606'), registered: true, current: true },
                { descriptor: descriptor('openfoam-v2512'), registered: false, current: false }
            ],
            currentId: 'openfoam-v2606',
            findings: []
        }));
        const provider = providerWith({ listToolchains });

        expect((await provider.discover()).map((entry) => entry.id)).toEqual(['openfoam-v2606', 'openfoam-v2512']);
        expect(await provider.currentId()).toBe('openfoam-v2606');
    });

    it('degrades to an empty inventory when the backend lacks the capability', async () => {
        const provider = providerWith({
            listToolchains: async () => ({
                success: false,
                toolchains: [],
                findings: [{ severity: 'error', code: 'openfoam.unsupported-backend-capability', message: 'old backend' }]
            })
        });
        expect(await provider.discover()).toEqual([]);
        expect(await provider.currentId()).toBeUndefined();
    });

    it('returns the backend health result for a registered descriptor', async () => {
        const validateToolchain = vi.fn(async () => ({ success: true, health: health('incomplete'), findings: [] }));
        const provider = providerWith({ validateToolchain });
        expect(await provider.validate(descriptor())).toEqual(health('incomplete'));
        expect(validateToolchain).toHaveBeenCalledWith({ id: 'openfoam-v2606' });
    });

    it('reports a broken descriptor when the backend has no health result', async () => {
        const provider = providerWith({
            validateToolchain: async () => ({
                success: false,
                findings: [{ severity: 'error', code: 'openfoam.toolchain-missing', message: 'not registered' }]
            })
        });
        const result = await provider.validate(descriptor());
        expect(result.state).toBe('broken');
        expect(result.findings[0].code).toBe('openfoam.toolchain-missing');

        const unavailable = providerWith({ validateToolchain: async () => ({ success: false, findings: [] }) });
        const fallback = await unavailable.validate(descriptor());
        expect(fallback.state).toBe('broken');
        expect(fallback.findings[0].code).toBe('openfoam.toolchain-provider-unavailable');
    });

    it('forwards only the logical ids and returns the backend resolution', async () => {
        const resolution: NukeToolchainResolution = {
            descriptor: descriptor(),
            provenance: 'project',
            warnings: []
        };
        const resolveToolchain = vi.fn(async () => ({ success: true, resolution, findings: [] }));
        const provider = providerWith({ resolveToolchain });

        expect(await provider.resolve({ projectToolchainId: 'openfoam-v2606' })).toEqual(resolution);
        expect(resolveToolchain).toHaveBeenCalledWith({ projectToolchainId: 'openfoam-v2606' });

        const missing = providerWith({ resolveToolchain: async () => ({ success: false, findings: [] }) });
        expect(await missing.resolve({ explicitToolchainId: 'openfoam-missing' })).toBeUndefined();
    });

    it('forwards removal and its structured result', async () => {
        const removeToolchain = vi.fn(async () => ({ success: true, findings: [] }));
        const provider = providerWith({ removeToolchain });
        expect(await provider.remove('openfoam-v2606')).toEqual({ success: true, findings: [] });
        expect(removeToolchain).toHaveBeenCalledWith({ id: 'openfoam-v2606' });
    });
});
