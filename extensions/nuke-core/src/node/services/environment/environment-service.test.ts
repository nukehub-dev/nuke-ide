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
import type { NukeEnvironment, PackageDependency } from '../../../common/nuke-core-protocol';
import { EnvironmentService } from './environment-service';

vi.mock('./utils/python-info', () => ({
    getPythonInfo: vi.fn(async (pythonPath: string) => ({
        name: 'test-env',
        pythonPath,
        type: 'conda'
    }))
}));

function environment(pythonPath: string, name: string): NukeEnvironment {
    return { name, pythonPath, type: 'conda' };
}

describe('EnvironmentService detection cache invalidation', () => {
    it('returns metadata for the requested path when a different Python is selected during discovery', async () => {
        const service = new EnvironmentService();
        service.setConfig({ pythonPath: '/first/python' });
        const pending = service.detectPython();
        service.setConfig({ pythonPath: '/second/python' });
        expect(await pending).toMatchObject({ command: '/first/python', environment: { pythonPath: '/first/python' } });
        expect(await service.getPythonCommand()).toBe('/second/python');
    });

    it('does not cache an environment list started under the old configuration', async () => {
        const service = new EnvironmentService();
        const providers = ['condaProvider', 'systemProvider', 'poetryProvider', 'pyenvProvider'] as const;
        for (const provider of providers) {
            vi.spyOn(service[provider], 'listEnvironments').mockResolvedValue([]);
        }
        service.setConfig({ pythonPath: '/first/python' });
        const pending = service.listEnvironments();
        service.setConfig({ pythonPath: '/second/python' });
        expect((await pending).selected?.pythonPath).toBe('/first/python');
        expect((await service.listEnvironments()).selected?.pythonPath).toBe('/second/python');
    });

    it('keeps the path and package result together when switching during a dependency check', async () => {
        const service = new EnvironmentService();
        service.setConfig({ pythonPath: '/first/python' });
        vi.spyOn(service, 'checkPackages').mockImplementation(async () => {
            service.setConfig({ pythonPath: '/second/python' });
            return { available: true, missing: [], versions: {}, versionMismatches: [], versionWarnings: [] };
        });
        const result = await service.detectPythonWithRequirements({});
        expect(result.command).toBe('/first/python');
        expect(result.environment?.pythonPath).toBe(result.command);
        expect(await service.getPythonCommand()).toBe('/second/python');
    });

    it('keeps a configured interpreter when an in-flight auto-detection finishes after setConfig', async () => {
        const service = new EnvironmentService();
        const condaProvider = {
            findPython: vi.fn(async (envName: string) => (envName === 'nuke' ? '/conda/nuke/bin/python' : undefined)),
            listEnvironments: vi.fn(async () => []),
            clearCache: vi.fn()
        };
        (service as unknown as { condaProvider: typeof condaProvider }).condaProvider = condaProvider;

        let releaseAutoDetection!: (environments: NukeEnvironment[]) => void;
        const autoDetectionGate = new Promise<NukeEnvironment[]>((resolve) => {
            releaseAutoDetection = resolve;
        });
        let autoDetectionStarted!: () => void;
        const started = new Promise<void>((resolve) => {
            autoDetectionStarted = resolve;
        });
        const checkPackages = vi.fn(async () => ({
            available: false,
            missing: ['openmc'],
            versionMismatches: [],
            versionWarnings: [],
            versions: {}
        }));
        const findEnvironmentsWithPackages = vi.fn(() => {
            autoDetectionStarted();
            return autoDetectionGate;
        });
        const internal = service as unknown as {
            checkPackages: typeof checkPackages;
            findEnvironmentsWithPackages: typeof findEnvironmentsWithPackages;
        };
        internal.checkPackages = checkPackages;
        internal.findEnvironmentsWithPackages = findEnvironmentsWithPackages;

        const requiredPackages: PackageDependency[] = [{ name: 'openmc', required: true }];
        const pending = service.detectPythonWithRequirements({ requiredPackages });
        await started;
        // Background package detection started under the empty initial config;
        // the user then selects the configured conda environment.
        service.setConfig({ condaEnv: 'nuke' });
        releaseAutoDetection([environment('/conda/festim/bin/python', 'festim-test')]);
        const detected = await pending;
        expect(detected.command).toBe('/conda/festim/bin/python');

        // The stale auto-detection must not poison the cache for later callers.
        expect(await service.getPythonCommand()).toBe('/conda/nuke/bin/python');
    });
});
