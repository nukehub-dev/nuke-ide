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

// Keep the suite in the Node environment: the capability module pulls in
// dashboard/environment services that import browser-only Theia modules.
vi.mock('@theia/core/lib/browser', () => ({ ApplicationShell: class {}, WidgetManager: class {} }));
vi.mock('@theia/filesystem/lib/browser/file-service', () => ({ FileService: class FileService {} }));
vi.mock('@theia/core/lib/common/message-service', () => ({ MessageService: class {} }));
vi.mock('@theia/workspace/lib/browser/workspace-service', () => ({ WorkspaceService: class {} }));
vi.mock('../festim-environment-service', () => ({ FestimEnvironmentService: class FestimEnvironmentService {} }));
vi.mock('../festim-state-manager', () => ({ FestimStateManager: class FestimStateManager {} }));

import type { ApplicationShell, WidgetManager } from '@theia/core/lib/browser';
import type {
    NukeCapability,
    NukeCapabilityContext,
    NukeCapabilityRegistry,
    NukeCapabilityResult
} from 'nuke-core/lib/common/nuke-capability-protocol';
import { validateCapability } from 'nuke-core/lib/browser/capabilities/nuke-capability-registry';
import { createDefaultFestimState, type FestimState } from '../../common/festim-state-schema';
import type { FestimEnvironmentService, FestimEnvironmentStatus } from '../festim-environment-service';
import type { FestimStateManager } from '../festim-state-manager';
import {
    APPLY_FESTIM_RUN_PLAN,
    PREVIEW_FESTIM_RUN_PLAN,
    type FestimRunPlanExecution,
    type FestimRunPlanExecutionResult
} from './festim-run-plan';
import { FestimRunPlanCapabilities } from './festim-run-plan-capabilities';

const WORKSPACE = '/workspace';
const CASE_PATH = `${WORKSPACE}/cases/case.nuke-festim`;
const CONTEXT: NukeCapabilityContext = { workspaceRoots: [WORKSPACE] };

const READY_ENVIRONMENT: FestimEnvironmentStatus = {
    ready: true,
    missingPackages: [],
    environment: { name: 'nuke', type: 'conda', version: '2026.1', pythonPath: `${WORKSPACE}/envs/nuke/bin/python` },
    pythonCommand: `${WORKSPACE}/envs/nuke/bin/python`
};

function baseState(): FestimState {
    const state = createDefaultFestimState();
    state.metadata.name = 'Permeation case';
    state.mesh = [{ id: 1, kind: 'mesh1d', vertices: [0, 0.5, 1], coordinateSystem: 'cartesian' }];
    state.settings.transient = true;
    state.settings.finalTime = 100;
    state.settings.atol = 1e-8;
    state.settings.rtol = 1e-6;
    state.temperature = [{ id: 1, kind: 'constant', value: 573 }];
    state.boundaryConditions = [{ id: 1, kind: 'fixed-concentration', name: 'Front', subdomainId: 1, speciesId: 1, value: 1e20 }];
    state.exports = [{ id: 1, kind: 'TotalVolume', name: 'Inventory', filename: 'inventory.csv', volumeId: 1, speciesId: 1 }];
    return state;
}

function fakeStateManager(
    state: FestimState,
    projectPath?: string,
    dirty = false,
    hasProject = projectPath !== undefined
): FestimStateManager {
    let current = JSON.parse(JSON.stringify(state)) as FestimState;
    return {
        getState: () => JSON.parse(JSON.stringify(current)) as FestimState,
        setState: vi.fn((next: FestimState) => {
            current = JSON.parse(JSON.stringify(next)) as FestimState;
        }),
        hasProject,
        projectPath,
        isDirty: dirty
    } as unknown as FestimStateManager;
}

function fakeEnvironment(status: FestimEnvironmentStatus = READY_ENVIRONMENT): FestimEnvironmentService {
    return {
        initialize: vi.fn(async () => status),
        refresh: vi.fn(async () => status),
        getStatus: vi.fn(() => status),
        onStatusChange: () => ({ dispose: () => undefined })
    } as unknown as FestimEnvironmentService;
}

interface FakeHost {
    showTab: ReturnType<typeof vi.fn>;
    applyRunPlan: ReturnType<typeof vi.fn<(plan: FestimRunPlanExecution) => Promise<FestimRunPlanExecutionResult>>>;
}

function fakeHost(result: FestimRunPlanExecutionResult = { started: true, runId: 'queue-1', queueLength: 1 }): FakeHost {
    return {
        showTab: vi.fn(),
        applyRunPlan: vi.fn(async () => result)
    };
}

function fakeWidgetManager(host: FakeHost): WidgetManager {
    return {
        getOrCreateWidget: vi.fn(async () => host)
    } as unknown as WidgetManager;
}

function fakeShell(): ApplicationShell {
    return {
        addWidget: vi.fn(async () => undefined),
        activateWidget: vi.fn(async () => undefined)
    } as unknown as ApplicationShell;
}

function capabilities(
    stateManager: FestimStateManager | undefined,
    environmentService: FestimEnvironmentService | undefined,
    widgetManager?: WidgetManager,
    shell?: ApplicationShell
): FestimRunPlanCapabilities {
    return new FestimRunPlanCapabilities(stateManager, environmentService, widgetManager, shell);
}

function capabilitiesById(contribution: FestimRunPlanCapabilities): Map<string, NukeCapability> {
    const registered = new Map<string, NukeCapability>();
    contribution.registerCapabilities({
        register: (capability: NukeCapability) => registered.set(capability.id, capability)
    } as unknown as NukeCapabilityRegistry);
    return registered;
}

async function invoke(capability: NukeCapability, input: unknown): Promise<NukeCapabilityResult> {
    return capability.invoke(input, CONTEXT);
}

describe('FestimRunPlanCapabilities', () => {
    it('registers a read-only preview and a confirmed, non-undoable execute apply', () => {
        const registered = capabilitiesById(capabilities(undefined, undefined));
        expect([...registered.keys()]).toEqual([PREVIEW_FESTIM_RUN_PLAN, APPLY_FESTIM_RUN_PLAN]);
        for (const capability of registered.values()) {
            expect(validateCapability(capability), capability.id).toEqual([]);
        }
        expect(registered.get(PREVIEW_FESTIM_RUN_PLAN)).toMatchObject({
            risk: 'read',
            annotations: { readOnlyHint: true }
        });
        expect(registered.get(APPLY_FESTIM_RUN_PLAN)).toMatchObject({
            risk: 'execute',
            requiresConfirmation: true,
            undoable: false,
            annotations: { readOnlyHint: false }
        });
    });

    it('previews a valid serial plan without writing case state', async () => {
        const stateManager = fakeStateManager(baseState(), CASE_PATH);
        const environmentService = fakeEnvironment();
        const registered = capabilitiesById(capabilities(stateManager, environmentService));
        const result = await invoke(registered.get(PREVIEW_FESTIM_RUN_PLAN)!, { processes: 1 });

        expect(result.ok).toBe(true);
        expect(result.changeSet).toMatchObject({ applyCapability: APPLY_FESTIM_RUN_PLAN });
        expect(result.data).toMatchObject({
            casePath: CASE_PATH,
            processes: 1,
            ready: true,
            artifactDirectory: `${WORKSPACE}/cases`
        });
        expect(stateManager.setState).not.toHaveBeenCalled();
        expect(environmentService.refresh).not.toHaveBeenCalled();
    });

    it('returns the sweep labels and per-run folders in the preview data', async () => {
        const stateManager = fakeStateManager(baseState(), CASE_PATH);
        const registered = capabilitiesById(capabilities(stateManager, fakeEnvironment()));
        const result = await invoke(registered.get(PREVIEW_FESTIM_RUN_PLAN)!, {
            processes: 2,
            hosts: ['node1', 'node2'],
            sweep: { path: 'finalTime', values: [60, 120], labels: ['short', 'long'] }
        });

        expect(result.ok).toBe(true);
        const data = result.data as {
            sweep: { labels: string[]; runs: Array<{ label: string; directoryName: string }> };
        };
        expect(data.sweep.labels).toEqual(['short', 'long']);
        expect(data.sweep.runs.map((run) => run.label)).toEqual(['short', 'long']);
        expect(data.sweep.runs.every((run) => run.directoryName.startsWith('run-'))).toBe(true);
        expect(result.changeSet?.changes.find((change) => change.path === 'run.hosts')?.after).toEqual(['node1', 'node2']);
    });

    it('refuses a preview when the environment is not ready or a guard refuses', async () => {
        const blockedStateManager = fakeStateManager(baseState(), CASE_PATH);
        const blockedEnvironment = fakeEnvironment({
            ready: false,
            missingPackages: ['festim', 'dolfinx'],
            error: 'Missing packages'
        });
        const blocked = capabilitiesById(capabilities(blockedStateManager, blockedEnvironment));
        const envResult = await invoke(blocked.get(PREVIEW_FESTIM_RUN_PLAN)!, { processes: 1 });
        expect(envResult.ok).toBe(false);
        expect(envResult.message).toContain('Missing required FESTIM packages');
        expect(envResult.changeSet).toBeUndefined();

        const state = baseState();
        state.subdomains = [{ id: 3, name: 'interior manifold', dim: 1, placement: 'interior' }] as unknown as FestimState['subdomains'];
        const guardStateManager = fakeStateManager(state, CASE_PATH);
        const guard = capabilitiesById(capabilities(guardStateManager, fakeEnvironment()));
        const guardResult = await invoke(guard.get(PREVIEW_FESTIM_RUN_PLAN)!, { processes: 2 });
        expect(guardResult.ok).toBe(false);
        expect(guardResult.message).toContain('Interior manifolds cannot be used in parallel');
        expect(guardStateManager.setState).not.toHaveBeenCalled();
    });

    it('refuses a missing or out-of-workspace case path', async () => {
        const noCase = capabilitiesById(capabilities(fakeStateManager(baseState()), fakeEnvironment()));
        const missing = await invoke(noCase.get(PREVIEW_FESTIM_RUN_PLAN)!, {});
        expect(missing.ok).toBe(false);
        expect(missing.message).toBe('No FESTIM case loaded');

        const loaded = capabilitiesById(capabilities(fakeStateManager(baseState(), CASE_PATH), fakeEnvironment()));
        const outside = await invoke(loaded.get(PREVIEW_FESTIM_RUN_PLAN)!, { casePath: '/elsewhere/case.nuke-festim' });
        expect(outside.ok).toBe(false);
        expect(outside.message).toContain('casePath must be inside the workspace');
    });

    it('re-checks the environment, reveals Results, and delegates apply exactly once', async () => {
        const stateManager = fakeStateManager(baseState(), CASE_PATH);
        const environmentService = fakeEnvironment();
        const host = fakeHost();
        const widgetManager = fakeWidgetManager(host);
        const shell = fakeShell();
        const registered = capabilitiesById(capabilities(stateManager, environmentService, widgetManager, shell));

        const result = await invoke(registered.get(APPLY_FESTIM_RUN_PLAN)!, {
            processes: 2,
            hosts: ['node1']
        });

        expect(environmentService.refresh).toHaveBeenCalledWith(true);
        expect(widgetManager.getOrCreateWidget).toHaveBeenCalledTimes(1);
        expect(shell.addWidget).toHaveBeenCalledTimes(1);
        expect(shell.activateWidget).toHaveBeenCalledTimes(1);
        expect(host.showTab).toHaveBeenCalledWith('results');
        expect(host.applyRunPlan).toHaveBeenCalledTimes(1);
        expect(host.applyRunPlan.mock.calls[0][0]).toMatchObject({
            processes: 2,
            hosts: ['node1'],
            save: false
        });
        expect(result).toMatchObject({
            ok: true,
            data: { started: true, runId: 'queue-1', queueLength: 1 }
        });
        expect(result.undoToken).toBeUndefined();
        expect((result.data as { started: boolean }).started).toBe(true);
        expect(result.message).toContain('visible and cancellable');
        expect(stateManager.setState).not.toHaveBeenCalled();
    });

    it('never launches when the re-checked environment is not ready', async () => {
        const host = fakeHost();
        const widgetManager = fakeWidgetManager(host);
        const registered = capabilitiesById(
            capabilities(
                fakeStateManager(baseState(), CASE_PATH),
                fakeEnvironment({ ready: false, missingPackages: [], error: 'No environment selected' }),
                widgetManager,
                fakeShell()
            )
        );
        const result = await invoke(registered.get(APPLY_FESTIM_RUN_PLAN)!, { processes: 1 });

        expect(result.ok).toBe(false);
        expect(result.message).toContain('No environment selected');
        expect(widgetManager.getOrCreateWidget).not.toHaveBeenCalled();
        expect(host.applyRunPlan).not.toHaveBeenCalled();
    });

    it('keeps the unsaved-case save default when applying', async () => {
        const host = fakeHost();
        const registered = capabilitiesById(
            capabilities(fakeStateManager(baseState(), undefined, false, true), fakeEnvironment(), fakeWidgetManager(host), fakeShell())
        );
        const result = await invoke(registered.get(APPLY_FESTIM_RUN_PLAN)!, {});

        expect(result.ok).toBe(true);
        expect(host.applyRunPlan).toHaveBeenCalledTimes(1);
        expect(host.applyRunPlan.mock.calls[0][0]).toMatchObject({ processes: 1, save: true });
        expect((result.data as { casePath: string | null }).casePath).toBeNull();
    });

    it('reports a bridge refusal without claiming a start or an undo', async () => {
        const host = fakeHost({ started: false, message: 'The queue is full.' });
        const registered = capabilitiesById(
            capabilities(fakeStateManager(baseState(), CASE_PATH), fakeEnvironment(), fakeWidgetManager(host), fakeShell())
        );
        const result = await invoke(registered.get(APPLY_FESTIM_RUN_PLAN)!, { processes: 1 });

        expect(result.ok).toBe(false);
        expect(result.message).toBe('The queue is full.');
        expect(result.undoToken).toBeUndefined();
        expect(result.nextActions ?? []).toHaveLength(0);
        expect((result.data as { started: boolean }).started).toBe(false);
        expect(host.applyRunPlan).toHaveBeenCalledTimes(1);
    });

    it('refuses when the dashboard bridge is unavailable', async () => {
        const registered = capabilitiesById(capabilities(fakeStateManager(baseState(), CASE_PATH), fakeEnvironment()));
        const result = await invoke(registered.get(APPLY_FESTIM_RUN_PLAN)!, { processes: 1 });

        expect(result.ok).toBe(false);
        expect(result.message).toContain('dashboard is unavailable');
        expect(result.undoToken).toBeUndefined();
    });
});
