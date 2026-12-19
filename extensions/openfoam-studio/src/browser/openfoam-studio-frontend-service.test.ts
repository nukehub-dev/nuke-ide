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
import type { PreferenceService } from '@theia/core/lib/common/preferences';
import type { NukeToolchainDescriptor } from 'nuke-core/lib/common';
import type { OpenFOAMStudioBackendService } from '../common/openfoam-studio-protocol';
import { OpenFOAMFrontendService } from './openfoam-studio-frontend-service';
import { OPENFOAM_RUN_TIMEOUT_PREFERENCE } from './openfoam-studio-preferences';
import type { OpenFOAMToolchainResolution, OpenFOAMToolchainService } from './openfoam-toolchain-service';

vi.mock('./openfoam-state-manager', () => ({ OpenFOAMStateManager: class {} }));

type PreferenceReader = Pick<PreferenceService, 'get'>;

function serviceWith(
    proxy: Partial<OpenFOAMStudioBackendService>,
    preferences: PreferenceReader = { get: (() => undefined) as unknown as PreferenceReader['get'] }
): OpenFOAMFrontendService {
    const service = new OpenFOAMFrontendService();
    (service as unknown as { proxy: OpenFOAMStudioBackendService }).proxy = proxy as OpenFOAMStudioBackendService;
    (service as unknown as { preferences: PreferenceService }).preferences = preferences as PreferenceService;
    return service;
}

function preferencesWith(value: unknown): PreferenceReader {
    return { get: (() => value) as unknown as PreferenceReader['get'] };
}

function preferencesByKey(values: Record<string, unknown>): PreferenceReader {
    return { get: ((id: string) => values[id]) as PreferenceReader['get'] };
}

const RUN_REQUEST = { projectFile: '/workspace/case.nuke-openfoam', workingDirectory: '/workspace' };

describe('OpenFOAMFrontendService streaming pass-throughs', () => {
    it('passes the run start request through unchanged', async () => {
        const runCaseStream = vi.fn(async () => ({ success: true, jobId: 'job-1', events: [], findings: [] }));
        const service = serviceWith({ runCaseStream });
        const result = await service.runCaseStream(RUN_REQUEST);
        expect(runCaseStream).toHaveBeenCalledWith(RUN_REQUEST);
        expect(result.jobId).toBe('job-1');
    });

    it('passes the event cursor through unchanged', async () => {
        const runCaseStreamEvents = vi.fn(async () => ({
            success: true,
            jobId: 'job-1',
            status: 'running' as const,
            events: [],
            nextSequence: 7,
            findings: []
        }));
        const service = serviceWith({ runCaseStreamEvents });
        const request = { jobId: 'job-1', after: 3 };
        const result = await service.runCaseStreamEvents(request);
        expect(runCaseStreamEvents).toHaveBeenCalledWith(request);
        expect(result.nextSequence).toBe(7);
    });

    it('accepts a bare job id or an object for cancel', async () => {
        const cancelRun = vi.fn(async (request: string | { jobId: string }) => ({
            success: true,
            jobId: typeof request === 'string' ? request : request.jobId,
            found: true,
            cancelled: true,
            findings: []
        }));
        const service = serviceWith({ cancelRun });
        await service.cancelRun('job-1');
        await service.cancelRun({ jobId: 'job-2' });
        expect(cancelRun).toHaveBeenNthCalledWith(1, 'job-1');
        expect(cancelRun).toHaveBeenNthCalledWith(2, { jobId: 'job-2' });
    });

    it('passes the domain discovery request through unchanged', async () => {
        const discoverOpenMcDomains = vi.fn(async () => ({ success: true, domains: [], findings: [] }));
        const service = serviceWith({ discoverOpenMcDomains });
        const request = { modelDirectory: '/workspace/model', statepointPath: '/workspace/statepoint.h5' };
        await service.discoverOpenMcDomains(request);
        expect(discoverOpenMcDomains).toHaveBeenCalledWith(request);
    });
});

describe('OpenFOAMFrontendService installer lookup', () => {
    it('forwards the probe-free installer lookup', async () => {
        const getToolchainInstaller = vi.fn(async () => ({
            scriptPath: '/opt/nuke/install_openfoam_toolchain.sh',
            pythonCommand: '/env/bin/python'
        }));
        const service = serviceWith({ getToolchainInstaller });
        await expect(service.getToolchainInstaller()).resolves.toEqual({
            scriptPath: '/opt/nuke/install_openfoam_toolchain.sh',
            pythonCommand: '/env/bin/python'
        });
    });

    it('returns an empty lookup for an older backend or a failed call', async () => {
        await expect(serviceWith({}).getToolchainInstaller()).resolves.toEqual({});
        const failing = serviceWith({
            getToolchainInstaller: vi.fn(async () => {
                throw new Error('unavailable');
            })
        });
        await expect(failing.getToolchainInstaller()).resolves.toEqual({});
    });
});

describe('OpenFOAMFrontendService capability fallback', () => {
    it('returns structured errors when the proxy lacks streaming', async () => {
        const service = serviceWith({});
        const start = await service.runCaseStream(RUN_REQUEST);
        expect(start.success).toBe(false);
        expect(start.findings[0].code).toBe('openfoam.unsupported-backend-capability');

        const events = await service.runCaseStreamEvents({ jobId: 'job-1', after: 2 });
        expect(events.success).toBe(false);
        expect(events.status).toBe('unknown');
        expect(events.nextSequence).toBe(2);

        const cancel = await service.cancelRun({ jobId: 'job-1' });
        expect(cancel.cancelled).toBe(false);
        expect(cancel.jobId).toBe('job-1');

        const discovery = await service.discoverOpenMcDomains({ modelDirectory: '/workspace/model' });
        expect(discovery.success).toBe(false);
        expect(discovery.domains).toEqual([]);
    });
});

describe('OpenFOAMFrontendService source-script forwarding', () => {
    it('uses a local project profile and lets a heat preview use a separate interpreter', async () => {
        const runCaseStream = vi.fn(async () => ({ success: true, jobId: 'job-1', events: [], findings: [] }));
        const customCase = vi.fn(async () => ({ success: true, findings: [] }));
        const service = serviceWith({ runCaseStream, customCase }, preferencesWith('/workspace/bashrc'));
        const getProjectRuntime = vi.fn(async () => ({ pythonPath: '/project/python', bashrc: '/project/bashrc' }));
        Object.assign(service, { stateManager: { getProjectRuntime } });
        await service.runCaseStream(RUN_REQUEST);
        expect(getProjectRuntime).toHaveBeenCalledWith(RUN_REQUEST.projectFile);
        expect(runCaseStream).toHaveBeenCalledWith({ ...RUN_REQUEST, pythonCommand: '/project/python', bashrc: '/project/bashrc' });
        const heating = { operation: 'previewHeating', pythonCommand: '/openmc/python' } as const;
        await service.customCase(heating);
        expect(customCase).toHaveBeenCalledWith(heating);
    });
    const BUILD_REQUEST = {
        outputDirectory: '/workspace',
        projectName: 'guided',
        templateId: 'slab-1d-1g',
        parameters: {}
    };
    const HANDOFF_REQUEST = {
        projectFile: '/workspace/case.nuke-openfoam',
        statepointPath: '/workspace/statepoint.h5',
        modelDirectory: '/workspace/model',
        energyGroups: [0, 20e6],
        delayedGroups: [1],
        zones: [{ domain: 'Fuel', zone: 'fuel', fuelFraction: 1 }]
    };

    function forwardingProxy(): Partial<OpenFOAMStudioBackendService> {
        return {
            checkEnvironment: vi.fn(async () => ({
                success: true,
                ready: true,
                ffnAvailable: true,
                openfoamAvailable: true,
                solverAvailable: true,
                mpiAvailable: true,
                missing: [],
                findings: []
            })),
            listSolvers: vi.fn(async () => ({ success: true, solvers: [], findings: [] })),
            listTutorials: vi.fn(async () => ({ success: true, templates: [], findings: [] })),
            buildCase: vi.fn(async () => ({ success: true, files: [], findings: [] })),
            runCase: vi.fn(async () => ({ success: true, logTail: '', artifacts: [], findings: [] })),
            runCaseStream: vi.fn(async () => ({ success: true, events: [], findings: [] })),
            summarizeResults: vi.fn(async () => ({ success: true, artifacts: [], findings: [] })),
            discoverOpenMcDomains: vi.fn(async () => ({ success: true, domains: [], findings: [] })),
            previewOpenMcNuclearData: vi.fn(async () => ({ success: true, zones: [], findings: [] })),
            applyOpenMcNuclearData: vi.fn(async () => ({ success: true, zones: [], findings: [], changedPaths: [] }))
        };
    }

    it('merges the trimmed preference into every spawn request', async () => {
        const proxy = forwardingProxy();
        const service = serviceWith(proxy, preferencesWith('  /opt/openfoam/etc/bashrc  '));
        const bashrc = '/opt/openfoam/etc/bashrc';

        await service.checkEnvironment();
        await service.listSolvers();
        await service.listTutorials();
        await service.buildCase(BUILD_REQUEST);
        await service.runCase(RUN_REQUEST);
        await service.runCaseStream(RUN_REQUEST);
        await service.summarizeResults({ caseDirectory: '/workspace/case' });
        await service.discoverOpenMcDomains({ modelDirectory: '/workspace/model' });
        await service.previewOpenMcNuclearData(HANDOFF_REQUEST);
        await service.applyOpenMcNuclearData(HANDOFF_REQUEST);

        expect(proxy.checkEnvironment).toHaveBeenCalledWith({ bashrc });
        expect(proxy.listSolvers).toHaveBeenCalledWith({ bashrc });
        expect(proxy.listTutorials).toHaveBeenCalledWith({ bashrc });
        expect(proxy.buildCase).toHaveBeenCalledWith({ ...BUILD_REQUEST, bashrc });
        expect(proxy.runCase).toHaveBeenCalledWith({ ...RUN_REQUEST, bashrc });
        expect(proxy.runCaseStream).toHaveBeenCalledWith({ ...RUN_REQUEST, bashrc });
        expect(proxy.summarizeResults).toHaveBeenCalledWith({ caseDirectory: '/workspace/case', bashrc });
        expect(proxy.discoverOpenMcDomains).toHaveBeenCalledWith({ modelDirectory: '/workspace/model', bashrc });
        expect(proxy.previewOpenMcNuclearData).toHaveBeenCalledWith({ ...HANDOFF_REQUEST, bashrc });
        expect(proxy.applyOpenMcNuclearData).toHaveBeenCalledWith({ ...HANDOFF_REQUEST, bashrc });
    });

    it('keeps a caller-provided script and ignores a blank preference', async () => {
        const proxy = forwardingProxy();
        const service = serviceWith(proxy, preferencesWith('   '));
        const withScript = { ...RUN_REQUEST, bashrc: '/custom/openfoam/etc/bashrc' };

        await service.runCase(withScript);
        expect(proxy.runCase).toHaveBeenCalledWith(withScript);

        await service.runCase(RUN_REQUEST);
        expect(proxy.runCase).toHaveBeenLastCalledWith(RUN_REQUEST);
    });
});

describe('OpenFOAMFrontendService toolchain resolution', () => {
    const DESCRIPTOR = { id: 'openfoam-v2606' } as NukeToolchainDescriptor;

    function withToolchain(
        proxy: Partial<OpenFOAMStudioBackendService>,
        resolution: OpenFOAMToolchainResolution | Error,
        preference: unknown = undefined
    ): { service: OpenFOAMFrontendService; resolve: ReturnType<typeof vi.fn> } {
        const service = serviceWith(proxy, preferencesWith(preference));
        const resolve = vi.fn(async () => {
            if (resolution instanceof Error) {
                throw resolution;
            }
            return resolution;
        });
        Object.assign(service, { toolchainService: { resolve } as unknown as OpenFOAMToolchainService });
        return { service, resolve };
    }

    it('applies a project-pinned runtime to every spawn', async () => {
        const runCase = vi.fn(async () => ({ success: true, logTail: '', artifacts: [], findings: [] }));
        const { service, resolve } = withToolchain(
            { runCase },
            {
                runtime: {
                    descriptor: DESCRIPTOR,
                    bashrc: '/opt/openfoam-v2606/etc/bashrc',
                    pythonCommand: '/opt/ffn/bin/python',
                    provenance: 'project',
                    warnings: []
                },
                findings: []
            }
        );

        await service.runCase(RUN_REQUEST);

        expect(resolve).toHaveBeenCalledWith(RUN_REQUEST.projectFile);
        expect(runCase).toHaveBeenCalledWith({
            ...RUN_REQUEST,
            bashrc: '/opt/openfoam-v2606/etc/bashrc',
            pythonCommand: '/opt/ffn/bin/python'
        });
    });

    it('throws instead of substituting another toolchain for an unresolved pin', async () => {
        const runCase = vi.fn(async () => ({ success: true, logTail: '', artifacts: [], findings: [] }));
        const { service } = withToolchain(
            { runCase },
            { blockedReason: 'The pinned OpenFOAM toolchain openfoam-v2606 is unavailable on this machine.', findings: [] }
        );

        await expect(service.runCase(RUN_REQUEST)).rejects.toThrow('openfoam-v2606');
        expect(runCase).not.toHaveBeenCalled();
    });

    it('fails a spawn instead of inheriting the environment when resolution errors', async () => {
        const runCase = vi.fn(async () => ({ success: true, logTail: '', artifacts: [], findings: [] }));
        const { service } = withToolchain({ runCase }, new Error('Toolchain messaging is unavailable.'));

        await expect(service.runCase(RUN_REQUEST)).rejects.toThrow('Toolchain messaging is unavailable.');
        expect(runCase).not.toHaveBeenCalled();
    });

    it('keeps an explicit project runtime usable when the pin is unresolved', async () => {
        const runCase = vi.fn(async () => ({ success: true, logTail: '', artifacts: [], findings: [] }));
        const { service } = withToolchain({ runCase }, { blockedReason: 'The pinned toolchain is unavailable.', findings: [] });
        Object.assign(service, { stateManager: { getProjectRuntime: async () => ({ bashrc: '/project/bashrc' }) } });

        await service.runCase(RUN_REQUEST);

        expect(runCase).toHaveBeenCalledWith({ ...RUN_REQUEST, bashrc: '/project/bashrc' });
    });

    it('keeps the legacy source-script preference from mixing with a resolved interpreter', async () => {
        const runCase = vi.fn(async () => ({ success: true, logTail: '', artifacts: [], findings: [] }));
        const { service } = withToolchain(
            { runCase },
            {
                runtime: {
                    descriptor: DESCRIPTOR,
                    bashrc: '/managed/etc/bashrc',
                    pythonCommand: '/managed/bin/python',
                    provenance: 'setting',
                    warnings: []
                },
                findings: []
            },
            '/legacy/etc/bashrc'
        );

        await service.runCase(RUN_REQUEST);

        expect(runCase).toHaveBeenCalledWith({ ...RUN_REQUEST, bashrc: '/legacy/etc/bashrc' });
    });

    it('uses the managed current runtime when no source script is configured', async () => {
        const runCase = vi.fn(async () => ({ success: true, logTail: '', artifacts: [], findings: [] }));
        const { service } = withToolchain(
            { runCase },
            {
                runtime: {
                    descriptor: DESCRIPTOR,
                    bashrc: '/managed/etc/bashrc',
                    pythonCommand: '/managed/bin/python',
                    provenance: 'managed',
                    warnings: []
                },
                findings: []
            },
            '   '
        );

        await service.runCase(RUN_REQUEST);

        expect(runCase).toHaveBeenCalledWith({
            ...RUN_REQUEST,
            bashrc: '/managed/etc/bashrc',
            pythonCommand: '/managed/bin/python'
        });
    });
});

describe('OpenFOAMFrontendService run timeout preference', () => {
    it('injects the configured timeout into run requests only', async () => {
        const runCase = vi.fn(async () => ({ success: true, logTail: '', artifacts: [], findings: [] }));
        const listRunFields = vi.fn(async () => ({ success: true, regions: [], findings: [] }));
        const service = serviceWith({ runCase, listRunFields }, preferencesByKey({ [OPENFOAM_RUN_TIMEOUT_PREFERENCE]: 7200 }));

        await service.runCase(RUN_REQUEST);
        expect(runCase).toHaveBeenCalledWith({ ...RUN_REQUEST, timeoutSeconds: 7200 });

        await service.runCase({ ...RUN_REQUEST, timeoutSeconds: 60 });
        expect(runCase).toHaveBeenLastCalledWith({ ...RUN_REQUEST, timeoutSeconds: 60 });

        await service.listRunFields({ projectFile: RUN_REQUEST.projectFile, runId: 'run-1' });
        expect(listRunFields).toHaveBeenCalledWith({ projectFile: RUN_REQUEST.projectFile, runId: 'run-1' });
    });

    it('ignores an invalid timeout preference', async () => {
        const runCase = vi.fn(async () => ({ success: true, logTail: '', artifacts: [], findings: [] }));
        const service = serviceWith({ runCase }, preferencesByKey({ [OPENFOAM_RUN_TIMEOUT_PREFERENCE]: 'soon' }));

        await service.runCase(RUN_REQUEST);

        expect(runCase).toHaveBeenCalledWith(RUN_REQUEST);
    });
});

describe('OpenFOAMFrontendService sweep timeout plumbing', () => {
    const SWEEP_REQUEST = { projectFile: RUN_REQUEST.projectFile, parameter: 'meshRefinement' as const, values: [1, 2, 4] };
    const VARIANT_REQUEST = { projectFile: RUN_REQUEST.projectFile, sweepId: 'sweep-1', index: 1 };

    it('injects the configured timeout into sweep creation and keeps an explicit one', async () => {
        const createSweep = vi.fn(async () => ({ success: true, findings: [] }));
        const service = serviceWith({ createSweep }, preferencesByKey({ [OPENFOAM_RUN_TIMEOUT_PREFERENCE]: 7200 }));

        await service.createSweep(SWEEP_REQUEST);
        expect(createSweep).toHaveBeenCalledWith({ ...SWEEP_REQUEST, timeoutSeconds: 7200 });

        await service.createSweep({ ...SWEEP_REQUEST, timeoutSeconds: 60 });
        expect(createSweep).toHaveBeenLastCalledWith({ ...SWEEP_REQUEST, timeoutSeconds: 60 });
    });

    it('starts a variant with the frozen timeout ahead of the current preference', async () => {
        const startSweepVariant = vi.fn(async () => ({ success: true, events: [], findings: [] }));
        const listSweeps = vi.fn(async () => ({
            success: true,
            findings: [],
            sweeps: [
                {
                    id: 'sweep-1',
                    createdAt: '2026-01-01T00:00:00.000Z',
                    parameter: 'meshRefinement' as const,
                    timeoutSeconds: 1234,
                    processes: 1,
                    baseName: 'case',
                    variants: []
                }
            ]
        }));
        const service = serviceWith({ startSweepVariant, listSweeps }, preferencesByKey({ [OPENFOAM_RUN_TIMEOUT_PREFERENCE]: 7200 }));

        await service.startSweepVariant(VARIANT_REQUEST);

        expect(listSweeps).toHaveBeenCalledWith(RUN_REQUEST.projectFile);
        expect(startSweepVariant).toHaveBeenCalledWith({ ...VARIANT_REQUEST, timeoutSeconds: 1234 });
    });

    it('falls back to the configured timeout when the frozen timeout cannot be read', async () => {
        const startSweepVariant = vi.fn(async () => ({ success: true, events: [], findings: [] }));
        const service = serviceWith({ startSweepVariant }, preferencesByKey({ [OPENFOAM_RUN_TIMEOUT_PREFERENCE]: 7200 }));

        await service.startSweepVariant(VARIANT_REQUEST);

        expect(startSweepVariant).toHaveBeenCalledWith({ ...VARIANT_REQUEST, timeoutSeconds: 7200 });
    });

    it('keeps an explicit variant timeout without consulting the frozen one', async () => {
        const startSweepVariant = vi.fn(async () => ({ success: true, events: [], findings: [] }));
        const listSweeps = vi.fn(async () => ({ success: true, findings: [], sweeps: [] }));
        const service = serviceWith({ startSweepVariant, listSweeps }, preferencesByKey({ [OPENFOAM_RUN_TIMEOUT_PREFERENCE]: 7200 }));

        await service.startSweepVariant({ ...VARIANT_REQUEST, timeoutSeconds: 60 });

        expect(listSweeps).not.toHaveBeenCalled();
        expect(startSweepVariant).toHaveBeenCalledWith({ ...VARIANT_REQUEST, timeoutSeconds: 60 });
    });

    it('carries the configured timeout into verification requests', async () => {
        const verifySweep = vi.fn(async () => ({ success: true, findings: [] }));
        const service = serviceWith({ verifySweep }, preferencesByKey({ [OPENFOAM_RUN_TIMEOUT_PREFERENCE]: 7200 }));
        const request = { projectFile: RUN_REQUEST.projectFile, sweepId: 'sweep-1', action: 'measure' as const };

        await service.verifySweep(request);

        expect(verifySweep).toHaveBeenCalledWith({ ...request, timeoutSeconds: 7200 });
    });
});
