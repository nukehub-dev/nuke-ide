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
import type { NukeToolchainDescriptor, NukeToolchainHealthResult } from 'nuke-core/lib/common';
import { createOpenFOAMToolchainDescriptor } from '../../common/openfoam-toolchain';
import type {
    OpenFOAMToolchainCandidate,
    OpenFOAMToolchainListResult,
    OpenFOAMToolchainOperationResult,
    OpenFOAMToolchainRegisterRequest,
    OpenFOAMToolchainRegisterResult,
    OpenFOAMToolchainValidateResult
} from '../../common/openfoam-toolchain';
import { OpenFOAMDashboardToolchainController, OPENFOAM_TOOLCHAIN_RPC_TIMEOUT_MS } from './openfoam-dashboard-toolchain-controller';
import type { OpenFOAMDashboardToolchainResolution } from './openfoam-dashboard-toolchain-controller';
import type { OpenFOAMToolchainResolution } from '../openfoam-toolchain-service';

const TOOLCHAIN_ID = 'openfoam-v2606';
const PROJECT_FILE = '/work/case.nuke-openfoam';

function descriptor(id = TOOLCHAIN_ID, label = 'OpenFOAM v2606'): NukeToolchainDescriptor {
    return createOpenFOAMToolchainDescriptor({ id, root: `/opt/${id}`, bashrc: `/opt/${id}/etc/bashrc`, label });
}

function candidate(id = TOOLCHAIN_ID, registered = true, label?: string): OpenFOAMToolchainCandidate {
    return { descriptor: descriptor(id, label), registered, current: false };
}

function listResult(
    toolchains: OpenFOAMToolchainCandidate[],
    overrides: Partial<OpenFOAMToolchainListResult> = {}
): OpenFOAMToolchainListResult {
    return { success: true, toolchains, findings: [], ...overrides };
}

function healthResult(state: NukeToolchainHealthResult['state'] = 'ready'): NukeToolchainHealthResult {
    return { state, findings: [], checkedAt: '2026-01-01T00:00:00.000Z' };
}

function errorFinding(message: string) {
    return { severity: 'error' as const, code: 'openfoam.toolchain-test', message };
}

interface HarnessState {
    list?: OpenFOAMToolchainListResult;
    resolution?: OpenFOAMDashboardToolchainResolution;
    selectedId?: string;
    health: Map<string, NukeToolchainHealthResult>;
    busy: boolean;
    error?: string;
    notice?: string;
    loadRevision: number;
    disposed: boolean;
    projectFile?: string;
    projectToolchainId?: string;
    preferenceId?: string;
    pinAllowed: boolean;
}

interface HarnessImpls {
    list?: () => Promise<OpenFOAMToolchainListResult>;
    resolve?: (projectFile: string | undefined) => Promise<OpenFOAMToolchainResolution>;
    register?: (request: OpenFOAMToolchainRegisterRequest) => Promise<OpenFOAMToolchainRegisterResult>;
    validate?: (id: string) => Promise<OpenFOAMToolchainValidateResult>;
    remove?: (id: string) => Promise<OpenFOAMToolchainOperationResult>;
    pickBashrcPath?: () => Promise<string | undefined>;
    confirmRemove?: (id: string, clearsGlobal: boolean) => Promise<boolean>;
    withTimeout?: <T>(promise: Promise<T>, milliseconds: number) => Promise<T | undefined>;
}

function createHarness(impls: HarnessImpls = {}) {
    const state: HarnessState = {
        list: undefined,
        resolution: undefined,
        selectedId: undefined,
        health: new Map(),
        busy: false,
        error: undefined,
        notice: undefined,
        loadRevision: 0,
        disposed: false,
        projectFile: PROJECT_FILE,
        projectToolchainId: undefined,
        preferenceId: undefined,
        pinAllowed: true
    };
    const listToolchains = vi.fn(impls.list ?? (() => Promise.resolve(listResult([candidate()]))));
    const resolveToolchain = vi.fn(impls.resolve ?? (() => Promise.resolve({ findings: [] })));
    const registerToolchainRpc = vi.fn(
        impls.register ??
            (() =>
                Promise.resolve({
                    success: true,
                    created: true,
                    toolchain: candidate(),
                    findings: []
                } satisfies OpenFOAMToolchainRegisterResult))
    );
    const validateToolchainRpc = vi.fn(
        impls.validate ??
            (() =>
                Promise.resolve({
                    success: true,
                    health: healthResult(),
                    toolchain: candidate(),
                    findings: []
                } satisfies OpenFOAMToolchainValidateResult))
    );
    const removeToolchainRpc = vi.fn(
        impls.remove ?? ((id: string) => Promise.resolve({ success: true, findings: [] } satisfies OpenFOAMToolchainOperationResult))
    );
    const setToolchainPreference = vi.fn((_id: string) => Promise.resolve());
    const pickBashrcPath = vi.fn(impls.pickBashrcPath ?? (() => Promise.resolve('/picked/OpenFOAM/etc/bashrc')));
    const confirmRemoveToolchain = vi.fn(impls.confirmRemove ?? (() => Promise.resolve(true)));
    const pinToolchainForProject = vi.fn((_id: string) => state.pinAllowed);
    const errorMessage = vi.fn((error: unknown) => (error instanceof Error ? error.message : String(error)));
    const refresh = vi.fn();
    const passThroughTimeout = <T>(promise: Promise<T>, _milliseconds: number): Promise<T | undefined> => promise;
    const withTimeoutImpl = impls.withTimeout ?? passThroughTimeout;
    const withTimeoutCalls: number[] = [];
    const withTimeout = <T>(promise: Promise<T>, milliseconds: number): Promise<T | undefined> => {
        withTimeoutCalls.push(milliseconds);
        return withTimeoutImpl(promise, milliseconds);
    };
    const controller = new OpenFOAMDashboardToolchainController({
        listToolchains,
        resolveToolchain,
        registerToolchainRpc,
        validateToolchainRpc,
        removeToolchainRpc,
        preferenceToolchainId: () => state.preferenceId,
        setToolchainPreference,
        pickBashrcPath,
        confirmRemoveToolchain,
        pinToolchainForProject,
        getProjectToolchainId: () => state.projectToolchainId,
        getProjectFile: () => state.projectFile,
        isDisposed: () => state.disposed,
        getToolchainList: () => state.list,
        setToolchainList: (list) => {
            state.list = list;
        },
        getToolchainResolution: () => state.resolution,
        setToolchainResolution: (resolution) => {
            state.resolution = resolution;
        },
        getToolchainSelectedId: () => state.selectedId,
        setToolchainSelectedId: (id) => {
            state.selectedId = id;
        },
        getToolchainHealth: () => state.health,
        getToolchainBusy: () => state.busy,
        setToolchainBusy: (busy) => {
            state.busy = busy;
        },
        getToolchainError: () => state.error,
        setToolchainError: (error) => {
            state.error = error;
        },
        getToolchainNotice: () => state.notice,
        setToolchainNotice: (notice) => {
            state.notice = notice;
        },
        getToolchainLoadRevision: () => state.loadRevision,
        setToolchainLoadRevision: (revision) => {
            state.loadRevision = revision;
        },
        errorMessage,
        refresh,
        withTimeout
    });
    return {
        state,
        controller,
        listToolchains,
        resolveToolchain,
        registerToolchainRpc,
        validateToolchainRpc,
        removeToolchainRpc,
        setToolchainPreference,
        pickBashrcPath,
        confirmRemoveToolchain,
        pinToolchainForProject,
        errorMessage,
        refresh,
        withTimeoutCalls
    };
}

describe('OpenFOAMDashboardToolchainController loadToolchains', () => {
    it('loads the list, defaults the selection from the current id, and clears busy state', async () => {
        let busyDuringList: boolean | undefined;
        const harness = createHarness({
            list: () => {
                busyDuringList = harness.state.busy;
                return Promise.resolve(listResult([candidate('openfoam-v2412'), candidate()], { currentId: TOOLCHAIN_ID }));
            }
        });
        await harness.controller.loadToolchains();
        expect(busyDuringList).toBe(true);
        expect(harness.withTimeoutCalls).toContain(OPENFOAM_TOOLCHAIN_RPC_TIMEOUT_MS);
        expect(harness.state.list?.toolchains.map(({ descriptor: entry }) => entry.id)).toEqual(['openfoam-v2412', TOOLCHAIN_ID]);
        expect(harness.state.selectedId).toBe(TOOLCHAIN_ID);
        expect(harness.state.busy).toBe(false);
        expect(harness.state.error).toBeUndefined();
        expect(harness.state.loadRevision).toBe(1);
        expect(harness.resolveToolchain).toHaveBeenCalledWith(PROJECT_FILE);
    });

    it('prefers the project pin over the current id for the default selection', async () => {
        const harness = createHarness({
            list: () => Promise.resolve(listResult([candidate()], { currentId: TOOLCHAIN_ID }))
        });
        harness.state.projectToolchainId = 'openfoam-v2412';
        await harness.controller.loadToolchains();
        expect(harness.state.selectedId).toBe('openfoam-v2412');
    });

    it('keeps an existing selection instead of applying the defaults', async () => {
        const harness = createHarness();
        harness.state.selectedId = 'openfoam-v2412';
        await harness.controller.loadToolchains();
        expect(harness.state.selectedId).toBe('openfoam-v2412');
    });

    it('does nothing when the widget is disposed', async () => {
        const harness = createHarness();
        harness.state.disposed = true;
        await harness.controller.loadToolchains();
        expect(harness.listToolchains).not.toHaveBeenCalled();
        expect(harness.state.loadRevision).toBe(0);
        expect(harness.state.busy).toBe(false);
        expect(harness.refresh).not.toHaveBeenCalled();
    });

    it('reports the timeout text when discovery does not answer in time', async () => {
        const harness = createHarness({ withTimeout: () => Promise.resolve(undefined) });
        await harness.controller.loadToolchains();
        expect(harness.state.list).toBeUndefined();
        expect(harness.state.error).toBe('Toolchain discovery is taking longer than expected. Select Refresh to retry.');
        expect(harness.state.busy).toBe(false);
    });

    it('surfaces the first error finding of a failed list, with the generic fallback', async () => {
        const withFinding = createHarness({
            list: () =>
                Promise.resolve(
                    listResult([], {
                        success: false,
                        findings: [{ severity: 'warning', code: 'w', message: 'warn' }, errorFinding('manifest unreadable')]
                    })
                )
        });
        await withFinding.controller.loadToolchains();
        expect(withFinding.state.error).toBe('manifest unreadable');
        expect(withFinding.state.busy).toBe(false);

        const withoutFinding = createHarness({
            list: () => Promise.resolve(listResult([], { success: false, findings: [{ severity: 'warning', code: 'w', message: 'warn' }] }))
        });
        await withoutFinding.controller.loadToolchains();
        expect(withoutFinding.state.error).toBe('OpenFOAM toolchain discovery failed.');
    });

    it('reports a thrown list failure through the error formatter and clears busy state', async () => {
        const failure = new Error('proxy gone');
        const harness = createHarness({ list: () => Promise.reject(failure) });
        await harness.controller.loadToolchains();
        expect(harness.errorMessage).toHaveBeenCalledWith(failure);
        expect(harness.state.error).toBe('proxy gone');
        expect(harness.state.busy).toBe(false);
    });

    it('drops a load that resolves after a newer load superseded it', async () => {
        let resolveFirst: ((list: OpenFOAMToolchainListResult) => void) | undefined;
        const harness = createHarness();
        harness.listToolchains
            .mockImplementationOnce(() => new Promise<OpenFOAMToolchainListResult>((resolve) => (resolveFirst = resolve)))
            .mockResolvedValue(listResult([candidate(TOOLCHAIN_ID, true, 'Newer')]));
        const first = harness.controller.loadToolchains();
        const second = harness.controller.loadToolchains();
        await second;
        expect(harness.state.list?.toolchains[0]?.descriptor.label).toBe('Newer');
        resolveFirst?.(listResult([candidate(TOOLCHAIN_ID, true, 'Stale')]));
        await first;
        expect(harness.state.list?.toolchains[0]?.descriptor.label).toBe('Newer');
        expect(harness.state.busy).toBe(false);
        expect(harness.state.loadRevision).toBe(2);
    });
});

describe('OpenFOAMDashboardToolchainController refreshToolchainResolution', () => {
    it('stores the resolution and reports its blocked reason', async () => {
        const harness = createHarness({
            resolve: () => Promise.resolve({ blockedReason: 'The pinned toolchain is unavailable.', findings: [] })
        });
        await harness.controller.refreshToolchainResolution();
        expect(harness.resolveToolchain).toHaveBeenCalledWith(PROJECT_FILE);
        expect(harness.state.resolution).toEqual({ blockedReason: 'The pinned toolchain is unavailable.', findings: [] });
        expect(harness.state.error).toBe('The pinned toolchain is unavailable.');
        expect(harness.refresh).toHaveBeenCalledTimes(1);
    });

    it('falls back to the failed list error when the resolution is not blocked', async () => {
        const harness = createHarness();
        harness.state.list = listResult([], { success: false, findings: [errorFinding('discovery failed')] });
        await harness.controller.refreshToolchainResolution();
        expect(harness.state.error).toBe('discovery failed');
    });

    it('reports the timeout text and clears the stored resolution on a timeout', async () => {
        const harness = createHarness({ withTimeout: () => Promise.resolve(undefined) });
        harness.state.resolution = { blockedReason: 'previous' };
        await harness.controller.refreshToolchainResolution();
        expect(harness.state.resolution).toBeUndefined();
        expect(harness.state.error).toBe('Toolchain resolution is taking longer than expected. Select Refresh to retry.');
    });

    it('drops a resolution that lands after the load revision moved on, without refreshing', async () => {
        const harness = createHarness({
            resolve: () => {
                harness.state.loadRevision += 1;
                return Promise.resolve({ blockedReason: 'stale block', findings: [] });
            }
        });
        harness.state.resolution = { blockedReason: 'previous' };
        harness.state.error = 'previous error';
        await harness.controller.refreshToolchainResolution();
        expect(harness.state.resolution).toEqual({ blockedReason: 'previous' });
        expect(harness.state.error).toBe('previous error');
        expect(harness.refresh).not.toHaveBeenCalled();
    });

    it('drops a resolution that lands after dispose, without refreshing', async () => {
        const harness = createHarness({
            resolve: () => {
                harness.state.disposed = true;
                return Promise.resolve({ blockedReason: 'late block', findings: [] });
            }
        });
        harness.state.resolution = { blockedReason: 'previous' };
        await harness.controller.refreshToolchainResolution();
        expect(harness.state.resolution).toEqual({ blockedReason: 'previous' });
        expect(harness.refresh).not.toHaveBeenCalled();
    });

    it('reports a thrown resolution failure and still refreshes', async () => {
        const failure = new Error('resolve died');
        const harness = createHarness({ resolve: () => Promise.reject(failure) });
        await harness.controller.refreshToolchainResolution();
        expect(harness.errorMessage).toHaveBeenCalledWith(failure);
        expect(harness.state.error).toBe('resolve died');
        expect(harness.refresh).toHaveBeenCalledTimes(1);
    });
});

describe('OpenFOAMDashboardToolchainController selectToolchain', () => {
    it('selects the row, clears the notice, and refreshes without any RPC', () => {
        const harness = createHarness();
        harness.state.notice = 'Removed the toolchain record x.';
        harness.controller.selectToolchain(TOOLCHAIN_ID);
        expect(harness.state.selectedId).toBe(TOOLCHAIN_ID);
        expect(harness.state.notice).toBeUndefined();
        expect(harness.refresh).toHaveBeenCalledTimes(1);
        expect(harness.listToolchains).not.toHaveBeenCalled();
    });
});

describe('OpenFOAMDashboardToolchainController registerToolchain', () => {
    it('registers a detected tree in place, then validates it and restates the notice', async () => {
        const detected = candidate('openfoam-v2412', false);
        let busyDuringRegister: boolean | undefined;
        const harness = createHarness({
            list: () => Promise.resolve(listResult([{ ...detected, registered: harness.registerToolchainRpc.mock.calls.length > 0 }])),
            register: () => {
                busyDuringRegister = harness.state.busy;
                return Promise.resolve({
                    success: true,
                    created: false,
                    toolchain: candidate('openfoam-v2412', true),
                    findings: []
                });
            },
            validate: (id) => Promise.resolve({ success: true, health: healthResult(), toolchain: candidate(id, true), findings: [] })
        });
        harness.state.selectedId = 'openfoam-v2412';
        harness.state.list = listResult([detected]);
        await harness.controller.registerToolchain();
        expect(harness.pickBashrcPath).not.toHaveBeenCalled();
        expect(harness.registerToolchainRpc).toHaveBeenCalledWith({ bashrc: '/opt/openfoam-v2412/etc/bashrc' });
        expect(busyDuringRegister).toBe(true);
        expect(harness.validateToolchainRpc).toHaveBeenCalledWith('openfoam-v2412');
        expect(harness.state.health.get('openfoam-v2412')?.state).toBe('ready');
        expect(harness.state.selectedId).toBe('openfoam-v2412');
        expect(harness.state.notice).toBe('Registered OpenFOAM v2606.');
        expect(harness.state.busy).toBe(false);
    });

    it('registers a picked bashrc without validating, with the created/updated notice', async () => {
        const harness = createHarness({
            register: () =>
                Promise.resolve({ success: true, created: false, toolchain: candidate(TOOLCHAIN_ID, true, 'Picked'), findings: [] })
        });
        await harness.controller.registerToolchain();
        expect(harness.pickBashrcPath).toHaveBeenCalledTimes(1);
        expect(harness.registerToolchainRpc).toHaveBeenCalledWith({ bashrc: '/picked/OpenFOAM/etc/bashrc' });
        expect(harness.validateToolchainRpc).not.toHaveBeenCalled();
        expect(harness.state.notice).toBe('Updated Picked.');
        expect(harness.state.selectedId).toBe(TOOLCHAIN_ID);
        expect(harness.state.busy).toBe(false);
    });

    it('stops without touching busy state when the picker is cancelled', async () => {
        const harness = createHarness({ pickBashrcPath: () => Promise.resolve(undefined) });
        harness.state.notice = 'previous notice';
        await harness.controller.registerToolchain();
        expect(harness.registerToolchainRpc).not.toHaveBeenCalled();
        expect(harness.state.busy).toBe(false);
        expect(harness.state.notice).toBe('previous notice');
    });

    it('surfaces a failed registration finding and clears the notice and busy state', async () => {
        const harness = createHarness({
            register: () => Promise.resolve({ success: false, created: false, findings: [errorFinding('not a canonical bashrc')] })
        });
        harness.state.notice = 'previous notice';
        await harness.controller.registerToolchain();
        expect(harness.state.error).toBe('not a canonical bashrc');
        expect(harness.state.notice).toBeUndefined();
        expect(harness.state.busy).toBe(false);
        expect(harness.state.selectedId).toBeUndefined();
    });

    it('falls back to the generic message when a failed registration has no error finding', async () => {
        const harness = createHarness({
            register: () => Promise.resolve({ success: false, created: false, findings: [] })
        });
        await harness.controller.registerToolchain();
        expect(harness.state.error).toBe('The toolchain was not registered.');
    });
});

describe('OpenFOAMDashboardToolchainController validateToolchain', () => {
    it('does nothing without a toolchain id', async () => {
        const harness = createHarness();
        await harness.controller.validateToolchain(undefined);
        expect(harness.validateToolchainRpc).not.toHaveBeenCalled();
        expect(harness.state.busy).toBe(false);
        expect(harness.refresh).not.toHaveBeenCalled();
    });

    it('stores health, replaces the list descriptor, selects the row, and clears the notice', async () => {
        const harness = createHarness({
            validate: () =>
                Promise.resolve({
                    success: true,
                    health: healthResult('incomplete'),
                    toolchain: candidate(TOOLCHAIN_ID, true, 'Validated'),
                    findings: []
                })
        });
        harness.state.list = listResult([candidate()]);
        harness.state.notice = 'previous notice';
        await harness.controller.validateToolchain(TOOLCHAIN_ID);
        expect(harness.state.health.get(TOOLCHAIN_ID)?.state).toBe('incomplete');
        expect(harness.state.list?.toolchains[0]?.descriptor.label).toBe('Validated');
        expect(harness.state.selectedId).toBe(TOOLCHAIN_ID);
        expect(harness.state.notice).toBeUndefined();
        expect(harness.state.busy).toBe(false);
        expect(harness.resolveToolchain).toHaveBeenCalled();
    });

    it('surfaces a failed validation finding without storing health', async () => {
        const harness = createHarness({
            validate: () => Promise.resolve({ success: false, findings: [errorFinding('probe failed')] })
        });
        await harness.controller.validateToolchain(TOOLCHAIN_ID);
        expect(harness.state.error).toBe('probe failed');
        expect(harness.state.health.has(TOOLCHAIN_ID)).toBe(false);
        expect(harness.state.busy).toBe(false);
    });

    it('reports a thrown validation failure through the error formatter', async () => {
        const failure = new Error('validate died');
        const harness = createHarness({ validate: () => Promise.reject(failure) });
        await harness.controller.validateToolchain(TOOLCHAIN_ID);
        expect(harness.errorMessage).toHaveBeenCalledWith(failure);
        expect(harness.state.error).toBe('validate died');
        expect(harness.state.busy).toBe(false);
    });
});

describe('OpenFOAMDashboardToolchainController pinning', () => {
    it('pins for the project, selects the row, and sets the notice', () => {
        const harness = createHarness();
        harness.state.error = 'previous error';
        harness.controller.useToolchainForProject(TOOLCHAIN_ID);
        expect(harness.pinToolchainForProject).toHaveBeenCalledWith(TOOLCHAIN_ID);
        expect(harness.state.selectedId).toBe(TOOLCHAIN_ID);
        expect(harness.state.notice).toBe(`Pinned ${TOOLCHAIN_ID} for this project.`);
        expect(harness.state.error).toBeUndefined();
        expect(harness.refresh).toHaveBeenCalledTimes(1);
    });

    it('leaves every field untouched when the project pin is refused (external project)', () => {
        const harness = createHarness();
        harness.state.pinAllowed = false;
        harness.state.selectedId = 'openfoam-v2412';
        harness.state.notice = 'previous notice';
        harness.state.error = 'previous error';
        harness.controller.useToolchainForProject(TOOLCHAIN_ID);
        expect(harness.state.selectedId).toBe('openfoam-v2412');
        expect(harness.state.notice).toBe('previous notice');
        expect(harness.state.error).toBe('previous error');
        expect(harness.refresh).not.toHaveBeenCalled();
    });

    it('saves the global preference before selecting and resolving', async () => {
        const harness = createHarness();
        harness.state.error = 'previous error';
        await harness.controller.useToolchainGlobally(TOOLCHAIN_ID);
        expect(harness.setToolchainPreference).toHaveBeenCalledWith(TOOLCHAIN_ID);
        expect(harness.setToolchainPreference.mock.invocationCallOrder[0]).toBeLessThan(
            harness.resolveToolchain.mock.invocationCallOrder[0]!
        );
        expect(harness.state.selectedId).toBe(TOOLCHAIN_ID);
        expect(harness.state.notice).toBe(`Using ${TOOLCHAIN_ID} globally.`);
        expect(harness.state.error).toBeUndefined();
        expect(harness.state.busy).toBe(false);
    });
});

describe('OpenFOAMDashboardToolchainController removeToolchain', () => {
    it('stops when the confirmation is declined', async () => {
        const harness = createHarness({ confirmRemove: () => Promise.resolve(false) });
        harness.state.notice = 'previous notice';
        harness.state.preferenceId = TOOLCHAIN_ID;
        await harness.controller.removeToolchain(TOOLCHAIN_ID);
        expect(harness.confirmRemoveToolchain).toHaveBeenCalledWith(TOOLCHAIN_ID, true);
        expect(harness.removeToolchainRpc).not.toHaveBeenCalled();
        expect(harness.setToolchainPreference).not.toHaveBeenCalled();
        expect(harness.state.busy).toBe(false);
        expect(harness.state.notice).toBe('previous notice');
    });

    it('clears the global selection first when the removed record is the global one, then reloads', async () => {
        const harness = createHarness();
        harness.state.preferenceId = TOOLCHAIN_ID;
        harness.state.selectedId = TOOLCHAIN_ID;
        harness.state.health.set(TOOLCHAIN_ID, healthResult());
        await harness.controller.removeToolchain(TOOLCHAIN_ID);
        expect(harness.confirmRemoveToolchain).toHaveBeenCalledWith(TOOLCHAIN_ID, true);
        expect(harness.setToolchainPreference).toHaveBeenCalledWith('auto');
        expect(harness.setToolchainPreference.mock.invocationCallOrder[0]).toBeLessThan(
            harness.removeToolchainRpc.mock.invocationCallOrder[0]!
        );
        expect(harness.removeToolchainRpc).toHaveBeenCalledWith(TOOLCHAIN_ID);
        expect(harness.state.health.has(TOOLCHAIN_ID)).toBe(false);
        expect(harness.state.notice).toBe(`Removed the toolchain record ${TOOLCHAIN_ID}.`);
        expect(harness.listToolchains).toHaveBeenCalled();
        expect(harness.state.busy).toBe(false);
    });

    it('does not write the preference when the removed record is not the global one', async () => {
        const harness = createHarness();
        harness.state.preferenceId = 'openfoam-v2412';
        harness.state.selectedId = 'openfoam-v2412';
        await harness.controller.removeToolchain(TOOLCHAIN_ID);
        expect(harness.confirmRemoveToolchain).toHaveBeenCalledWith(TOOLCHAIN_ID, false);
        expect(harness.setToolchainPreference).not.toHaveBeenCalled();
        expect(harness.state.selectedId).toBe('openfoam-v2412');
        expect(harness.state.notice).toBe(`Removed the toolchain record ${TOOLCHAIN_ID}.`);
    });

    it('surfaces a failed removal and keeps the health entry and notice', async () => {
        const harness = createHarness({
            remove: () => Promise.resolve({ success: false, findings: [errorFinding('record is current')] })
        });
        harness.state.health.set(TOOLCHAIN_ID, healthResult());
        harness.state.notice = 'previous notice';
        await harness.controller.removeToolchain(TOOLCHAIN_ID);
        expect(harness.state.error).toBe('record is current');
        expect(harness.state.health.has(TOOLCHAIN_ID)).toBe(true);
        expect(harness.state.notice).toBe('previous notice');
        expect(harness.state.busy).toBe(false);
        expect(harness.listToolchains).not.toHaveBeenCalled();
    });
});
