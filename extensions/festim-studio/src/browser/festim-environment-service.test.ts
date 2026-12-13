// *****************************************************************************
// Copyright (C) 2024 NukeHub and others.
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
import type { NukeEnvironment } from 'nuke-core/lib/common';

vi.mock('@theia/core/lib/browser/quick-input', () => ({ QuickPickService: class QuickPickService {} }));
vi.mock('nuke-core/lib/browser/services', () => ({ EnvironmentActionsHelper: class EnvironmentActionsHelper {} }));
vi.mock('./festim-frontend-service', () => ({ FestimFrontendService: class FestimFrontendService {} }));

import { FestimEnvironmentService } from './festim-environment-service';

const ENVIRONMENT: NukeEnvironment = {
    name: 'festim-test',
    pythonPath: '/home/user/.conda/envs/festim-test/bin/python',
    type: 'conda',
    version: '3.13.0',
    isActive: false
};

/** Build a service with just enough fakes for the environment contract. */
function createService(options: {
    configured: boolean;
    environment?: NukeEnvironment;
    health?: { available: boolean; missingPackages?: string[]; versions?: Record<string, string>; error?: string };
    environments?: NukeEnvironment[];
}) {
    const service = new FestimEnvironmentService();
    const nukeCore = {
        getStatus: vi.fn(() => ({
            configured: options.configured,
            ready: options.environment !== undefined,
            environment: options.environment,
            message: '',
            visibilityRequested: false
        })),
        onEnvironmentChanged: vi.fn(),
        onStatusChanged: vi.fn(),
        listEnvironments: vi.fn(async () => options.environments ?? [ENVIRONMENT]),
        getSelectedEnvironment: vi.fn(async () => options.environment),
        switchToEnvironment: vi.fn(async () => undefined)
    };
    const frontendService = {
        healthCheck: vi.fn(async () => ({
            success: true,
            available: options.health?.available ?? true,
            missingPackages: options.health?.missingPackages ?? [],
            versions: options.health?.versions ?? { festim: '2.2.0', dolfinx: '0.11.0' },
            error: options.health?.error
        }))
    };
    const environmentActions = { ensurePackages: vi.fn(async () => ({ success: true })) };
    const quickPick = { show: vi.fn(async () => ({ label: ENVIRONMENT.name, environment: ENVIRONMENT })) };
    const messageService = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    Object.assign(service, { nukeCore, frontendService, environmentActions, quickPick, messageService });
    return { service, nukeCore, frontendService, environmentActions, quickPick, messageService };
}

describe('FestimEnvironmentService', () => {
    it('reports no environment without performing a health check', async () => {
        const { service, frontendService } = createService({ configured: false });
        const status = await service.refresh();
        expect(status.ready).toBe(false);
        expect(status.error).toContain('No Python environment');
        expect(frontendService.healthCheck).not.toHaveBeenCalled();
    });

    it('checks the configured interpreter in one health call', async () => {
        const { service, frontendService } = createService({ configured: true, environment: ENVIRONMENT });
        const status = await service.refresh();
        expect(status.ready).toBe(true);
        expect(status.environment?.name).toBe('festim-test');
        expect(frontendService.healthCheck).toHaveBeenCalledWith({ pythonCommand: ENVIRONMENT.pythonPath });
        expect(status.versions?.festim).toBe('2.2.0');
    });

    it('reports missing packages from the health probe', async () => {
        const { service } = createService({
            configured: true,
            environment: ENVIRONMENT,
            health: { available: false, missingPackages: ['festim', 'io4dolfinx'], error: 'Missing required packages' }
        });
        const status = await service.refresh();
        expect(status.ready).toBe(false);
        expect(status.missingPackages).toEqual(['festim', 'io4dolfinx']);
        expect(status.error).toBe('Missing required packages');
    });

    it('switches to the picked environment and refreshes its status', async () => {
        const { service, nukeCore, frontendService } = createService({
            configured: true,
            environment: ENVIRONMENT,
            environments: [ENVIRONMENT]
        });
        const switched = await service.selectEnvironment();
        expect(switched).toBe(true);
        expect(nukeCore.switchToEnvironment).toHaveBeenCalledWith(ENVIRONMENT);
        expect(frontendService.healthCheck).toHaveBeenCalled();
    });

    it('reuses a recent check instead of re-spawning the probe', async () => {
        const { service, frontendService } = createService({ configured: true, environment: ENVIRONMENT });
        await service.refresh();
        await service.refresh();
        expect(frontendService.healthCheck).toHaveBeenCalledTimes(1);
    });

    it('re-checks the new interpreter when Nuke Core switches environments', async () => {
        const second: NukeEnvironment = {
            ...ENVIRONMENT,
            name: 'festim-other',
            pythonPath: '/home/user/.conda/envs/festim-other/bin/python'
        };
        const options: { configured: boolean; environment?: NukeEnvironment } = {
            configured: true,
            environment: ENVIRONMENT
        };
        const { service, frontendService, nukeCore } = createService(options);
        await service.initialize();
        expect(frontendService.healthCheck).toHaveBeenLastCalledWith({ pythonCommand: ENVIRONMENT.pythonPath });

        options.environment = second;
        const onEnvironmentChanged = nukeCore.onEnvironmentChanged.mock.calls[0][0] as () => void;
        onEnvironmentChanged();

        await vi.waitFor(() => expect(frontendService.healthCheck).toHaveBeenCalledTimes(2));
        expect(frontendService.healthCheck).toHaveBeenLastCalledWith({ pythonCommand: second.pythonPath });
        expect(service.getStatus().pythonCommand).toBe(second.pythonPath);
        expect(service.getStatus().environment?.name).toBe('festim-other');
    });

    it('promotes the optional CFD reader to an install target', async () => {
        const { service, environmentActions } = createService({ configured: true, environment: ENVIRONMENT });

        const installed = await service.ensureCfdPackages();

        expect(installed).toBe(true);
        expect(environmentActions.ensurePackages).toHaveBeenCalledWith({
            requiredPackages: [
                expect.objectContaining({ name: 'pyvista', required: true, condaSpec: 'pyvista' }),
                expect.objectContaining({
                    name: 'foam2dolfinx',
                    required: true,
                    pipSpec: 'foam2dolfinx>=1.1,<1.2',
                    pipArgs: ['--no-deps']
                })
            ],
            title: 'Install foam2dolfinx'
        });
    });

    it('force refresh bypasses the recent-check window', async () => {
        const { service, frontendService } = createService({ configured: true, environment: ENVIRONMENT });
        await service.refresh();
        await service.refresh(true);
        expect(frontendService.healthCheck).toHaveBeenCalledTimes(2);
    });
});
