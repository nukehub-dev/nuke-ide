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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
    CancelFfnRunResult,
    FfnEnvironmentStatus,
    OpenFOAMCaseOperationResult,
    RunFfnStreamStartResult
} from '../../common/openfoam-studio-protocol';
import type { OpenFOAMCustomState } from '../../common/openfoam-custom-state';
import type {
    FfnSweepAttempt,
    FfnSweepExportResult,
    FfnSweepResult,
    FfnSweepVariant,
    ListFfnSweepsResult,
    OpenFOAMSweepParameter,
    SavedFfnSweep
} from '../../common/openfoam-sweep';
import {
    OPENFOAM_SWEEP_REFRESH_INTERVAL_MS,
    OPENFOAM_SWEEP_VARIANT_POLL_INTERVAL_MS,
    OpenFOAMDashboardSweepsController
} from './openfoam-dashboard-sweeps-controller';
import type { OpenFOAMDashboardSweepDraft } from './openfoam-dashboard-sweeps-controller';
import type { ProbeState } from './openfoam-readiness-model';

const PROJECT_FILE = 'project.nuke-openfoam';

function attempt(runId: string, status: FfnSweepAttempt['status'], jobId?: string): FfnSweepAttempt {
    return { runId, status, ...(jobId === undefined ? {} : { jobId }) };
}

function variant(index: number, value: number, attempts: FfnSweepAttempt[] = []): FfnSweepVariant {
    return { index, value, attempts };
}

function savedSweep(overrides: Partial<SavedFfnSweep> = {}): SavedFfnSweep {
    return {
        id: 'sweep-1',
        createdAt: '2024-01-01T00:00:00.000Z',
        parameter: 'slabHeight',
        processes: 1,
        baseName: 'slab',
        variants: [variant(1, 0.1), variant(2, 0.2)],
        ...overrides
    };
}

function listResult(sweeps: SavedFfnSweep[], overrides: Partial<ListFfnSweepsResult> = {}): ListFfnSweepsResult {
    return { success: true, sweeps, findings: [], ...overrides };
}

function startResult(overrides: Partial<RunFfnStreamStartResult> = {}): RunFfnStreamStartResult {
    return { success: true, jobId: 'job-1', events: [], findings: [], ...overrides };
}

function cancelResult(overrides: Partial<CancelFfnRunResult> = {}): CancelFfnRunResult {
    return { success: true, jobId: 'job-1', found: true, cancelled: true, findings: [], ...overrides };
}

function readyEnvironment(overrides: Partial<FfnEnvironmentStatus> = {}): FfnEnvironmentStatus {
    return {
        success: true,
        ready: true,
        ffnAvailable: true,
        openfoamAvailable: true,
        solverAvailable: true,
        mpiAvailable: true,
        missing: [],
        findings: [],
        ...overrides
    };
}

const CUSTOM_PROJECT = { kind: 'custom' } as unknown as OpenFOAMCustomState;

const READY_PROBE: ProbeState = {
    state: 'checked',
    result: {
        success: true,
        findings: [],
        tools: { blockMesh: true, checkMesh: true, buoyantPimpleFoam: true }
    } as unknown as OpenFOAMCaseOperationResult
};

interface HarnessState {
    sweepStopRequested: boolean;
    sweepSaving: boolean;
    sweepExporting: boolean;
    sweepCancelling: boolean;
    sweepRequest: number;
    sweepOperation: number;
    sweepDraft?: OpenFOAMDashboardSweepDraft;
    savedSweeps: SavedFfnSweep[];
    selectedSweepId?: string;
    sweepParameter?: OpenFOAMSweepParameter;
    sweepValues: string;
    sweepFindings: ListFfnSweepsResult['findings'];
    sweepStorageFindings: ListFfnSweepsResult['findings'];
    sweepError?: string;
    sweepBusy: boolean;
    projectFile?: string;
    projectDirty: boolean;
    disposed: boolean;
    dashboardActive: boolean;
    sweepsTabActive: boolean;
    sweepTemplateId: string;
    customProject?: OpenFOAMCustomState;
    customProbe: ProbeState;
    runBusy: boolean;
    customBusy: boolean;
    buildBusy: boolean;
    summarizeBusy: boolean;
    environment?: FfnEnvironmentStatus;
}

function createHarness() {
    const state: HarnessState = {
        sweepStopRequested: false,
        sweepSaving: false,
        sweepExporting: false,
        sweepCancelling: false,
        sweepRequest: 0,
        sweepOperation: 0,
        sweepDraft: undefined,
        savedSweeps: [],
        selectedSweepId: undefined,
        sweepParameter: undefined,
        sweepValues: '',
        sweepFindings: [],
        sweepStorageFindings: [],
        sweepError: undefined,
        sweepBusy: false,
        projectFile: PROJECT_FILE,
        projectDirty: false,
        disposed: false,
        dashboardActive: true,
        sweepsTabActive: true,
        sweepTemplateId: 'slab-1d-1g',
        customProject: undefined,
        customProbe: { state: 'unchecked' },
        runBusy: false,
        customBusy: false,
        buildBusy: false,
        summarizeBusy: false,
        environment: readyEnvironment()
    };
    const listSweeps = vi.fn(() => Promise.resolve(listResult([])));
    const createSweep = vi.fn((): Promise<FfnSweepResult> => Promise.resolve({ success: true, findings: [], sweep: savedSweep() }));
    const startSweepVariant = vi.fn(() => Promise.resolve(startResult()));
    const cancelRun = vi.fn(() => Promise.resolve(cancelResult()));
    const exportSweep = vi.fn((): Promise<FfnSweepExportResult> =>
        Promise.resolve({
            success: true,
            findings: [],
            artifact: '/runs/sweep-1/comparison.csv'
        })
    );
    const openArtifact = vi.fn(() => Promise.resolve());
    const errorMessage = vi.fn((error: unknown) => (error instanceof Error ? error.message : String(error)));
    const refresh = vi.fn();
    const controller = new OpenFOAMDashboardSweepsController({
        listSweeps,
        createSweep,
        startSweepVariant,
        cancelRun,
        exportSweep,
        openArtifact,
        getSweepStopRequested: () => state.sweepStopRequested,
        setSweepStopRequested: (requested) => {
            state.sweepStopRequested = requested;
        },
        getSweepSaving: () => state.sweepSaving,
        setSweepSaving: (saving) => {
            state.sweepSaving = saving;
        },
        getSweepExporting: () => state.sweepExporting,
        setSweepExporting: (exporting) => {
            state.sweepExporting = exporting;
        },
        getSweepCancelling: () => state.sweepCancelling,
        setSweepCancelling: (cancelling) => {
            state.sweepCancelling = cancelling;
        },
        getSweepRequest: () => state.sweepRequest,
        setSweepRequest: (request) => {
            state.sweepRequest = request;
        },
        getSweepOperation: () => state.sweepOperation,
        setSweepOperation: (operation) => {
            state.sweepOperation = operation;
        },
        getSweepDraft: () => state.sweepDraft,
        setSweepDraft: (draft) => {
            state.sweepDraft = draft;
        },
        getSavedSweeps: () => state.savedSweeps,
        setSavedSweeps: (sweeps) => {
            state.savedSweeps = sweeps;
        },
        getSelectedSweepId: () => state.selectedSweepId,
        setSelectedSweepId: (sweepId) => {
            state.selectedSweepId = sweepId;
        },
        getSweepParameter: () => state.sweepParameter,
        setSweepParameter: (parameter) => {
            state.sweepParameter = parameter;
        },
        getSweepValues: () => state.sweepValues,
        setSweepValues: (values) => {
            state.sweepValues = values;
        },
        setSweepFindings: (findings) => {
            state.sweepFindings = findings;
        },
        setSweepStorageFindings: (findings) => {
            state.sweepStorageFindings = findings;
        },
        getSweepError: () => state.sweepError,
        setSweepError: (error) => {
            state.sweepError = error;
        },
        getSweepBusy: () => state.sweepBusy,
        setSweepBusy: (busy) => {
            state.sweepBusy = busy;
        },
        getProjectFile: () => state.projectFile,
        isProjectDirty: () => state.projectDirty,
        isDisposed: () => state.disposed,
        isDashboardActive: () => state.dashboardActive,
        isSweepsTabActive: () => state.sweepsTabActive,
        getSweepTemplateId: () => state.sweepTemplateId,
        getCustomProject: () => state.customProject,
        getCustomProbe: () => state.customProbe,
        isRunBusy: () => state.runBusy,
        isCustomBusy: () => state.customBusy,
        isBuildBusy: () => state.buildBusy,
        isSummarizeBusy: () => state.summarizeBusy,
        getEnvironment: () => state.environment,
        errorMessage,
        refresh
    });
    return { state, controller, listSweeps, createSweep, startSweepVariant, cancelRun, exportSweep, openArtifact, errorMessage, refresh };
}

async function flushPromises(rounds = 25): Promise<void> {
    for (let index = 0; index < rounds; index++) {
        await Promise.resolve();
    }
}

function queueReads(harness: ReturnType<typeof createHarness>, reads: SavedFfnSweep[][]): void {
    const pending = [...reads];
    harness.listSweeps.mockImplementation(() => Promise.resolve(listResult(pending.shift() ?? [])));
}

describe('OpenFOAMDashboardSweepsController', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('selects the saved sweep by id and falls back to the first draft parameter', () => {
        const harness = createHarness();
        const first = savedSweep({ id: 'sweep-1' });
        const second = savedSweep({ id: 'sweep-2' });
        harness.state.savedSweeps = [first, second];
        harness.state.selectedSweepId = 'sweep-2';
        expect(harness.controller.selectedSweep()).toBe(second);
        harness.state.selectedSweepId = 'missing';
        expect(harness.controller.selectedSweep()).toBeUndefined();
        expect(harness.controller.draftSweepParameter()).toBe('slabHeight');
        harness.state.sweepParameter = 'fuelFraction';
        expect(harness.controller.draftSweepParameter()).toBe('fuelFraction');
        harness.state.sweepTemplateId = 'custom';
        expect(harness.controller.draftSweepParameter()).toBe('meshRefinement');
        harness.state.sweepTemplateId = 'unknown-template';
        expect(harness.controller.draftSweepParameter()).toBeUndefined();
    });

    it('plans a valid draft and clears the previous error', () => {
        const harness = createHarness();
        harness.state.sweepValues = '0.1, 0.2';
        harness.state.sweepError = 'old error';
        harness.controller.planSweep();
        expect(harness.state.sweepDraft).toEqual({ parameter: 'slabHeight', values: [0.1, 0.2] });
        expect(harness.state.sweepFindings).toEqual([]);
        expect(harness.state.sweepError).toBeUndefined();
        expect(harness.refresh).toHaveBeenCalledTimes(1);
    });

    it('keeps the chosen parameter and surfaces parse findings without a draft', () => {
        const harness = createHarness();
        harness.state.sweepParameter = 'fuelFraction';
        harness.state.sweepValues = '0.5';
        harness.controller.planSweep();
        expect(harness.state.sweepDraft).toEqual({ parameter: 'fuelFraction', values: [0.5] });

        harness.state.sweepValues = '0.5, 0.5';
        harness.controller.planSweep();
        expect(harness.state.sweepDraft).toBeUndefined();
        expect(harness.state.sweepFindings).toEqual([expect.objectContaining({ code: 'openfoam.sweep-duplicate', severity: 'error' })]);
    });

    it('does nothing when no draft parameter is available', () => {
        const harness = createHarness();
        harness.state.sweepTemplateId = 'unknown-template';
        harness.state.sweepFindings = [{ severity: 'info', code: 'keep', message: 'keep me' }];
        harness.controller.planSweep();
        expect(harness.state.sweepDraft).toBeUndefined();
        expect(harness.state.sweepFindings).toHaveLength(1);
        expect(harness.refresh).not.toHaveBeenCalled();
    });

    it('reads saved sweeps, stores findings, and selects the first sweep', async () => {
        const harness = createHarness();
        const sweeps = [savedSweep({ id: 'sweep-1' }), savedSweep({ id: 'sweep-2' })];
        const findings = [{ severity: 'warning' as const, code: 'note', message: 'stored' }];
        harness.listSweeps.mockResolvedValue(listResult(sweeps, { findings }));
        const result = await harness.controller.readSweeps(PROJECT_FILE);
        expect(result).toEqual(sweeps);
        expect(harness.listSweeps).toHaveBeenCalledWith(PROJECT_FILE);
        expect(harness.state.savedSweeps).toEqual(sweeps);
        expect(harness.state.sweepStorageFindings).toEqual(findings);
        expect(harness.state.selectedSweepId).toBe('sweep-1');
        expect(harness.state.sweepRequest).toBe(1);
        expect(harness.refresh).toHaveBeenCalledTimes(1);
    });

    it('keeps an existing sweep selection across reads', async () => {
        const harness = createHarness();
        harness.state.selectedSweepId = 'sweep-2';
        harness.listSweeps.mockResolvedValue(listResult([savedSweep({ id: 'sweep-1' }), savedSweep({ id: 'sweep-2' })]));
        await harness.controller.readSweeps(PROJECT_FILE);
        expect(harness.state.selectedSweepId).toBe('sweep-2');
    });

    it('stores an empty sweep list and throws the first finding message on a failed read', async () => {
        const harness = createHarness();
        harness.listSweeps.mockResolvedValue(
            listResult([], { success: false, findings: [{ severity: 'error', code: 'x', message: 'storage broken' }] })
        );
        await expect(harness.controller.readSweeps(PROJECT_FILE)).rejects.toThrow('storage broken');
        expect(harness.state.savedSweeps).toEqual([]);
        expect(harness.state.sweepStorageFindings).toEqual([]);
        expect(harness.state.selectedSweepId).toBeUndefined();
        expect(harness.refresh).toHaveBeenCalledTimes(1);
    });

    it('drops a read that resolves after the project changed or the widget was disposed', async () => {
        const switched = createHarness();
        switched.listSweeps.mockImplementation(() => {
            switched.state.projectFile = 'other.nuke-openfoam';
            return Promise.resolve(listResult([savedSweep()]));
        });
        expect(await switched.controller.readSweeps(PROJECT_FILE)).toBeUndefined();
        expect(switched.state.savedSweeps).toEqual([]);
        expect(switched.refresh).not.toHaveBeenCalled();

        const disposed = createHarness();
        disposed.listSweeps.mockImplementation(() => {
            disposed.state.disposed = true;
            return Promise.resolve(listResult([savedSweep()]));
        });
        expect(await disposed.controller.readSweeps(PROJECT_FILE)).toBeUndefined();
        expect(disposed.state.savedSweeps).toEqual([]);
    });

    it('refreshes without a project or while a sweep is busy', async () => {
        const harness = createHarness();
        harness.state.projectFile = undefined;
        await harness.controller.refreshSweeps();
        harness.state.projectFile = PROJECT_FILE;
        harness.state.sweepBusy = true;
        await harness.controller.refreshSweeps();
        expect(harness.listSweeps).not.toHaveBeenCalled();
    });

    it('surfaces a failed refresh read as the sweep error', async () => {
        const harness = createHarness();
        harness.listSweeps.mockResolvedValue(
            listResult([], { success: false, findings: [{ severity: 'error', code: 'x', message: 'read failed' }] })
        );
        await harness.controller.refreshSweeps();
        expect(harness.state.sweepError).toBe('read failed');
        expect(harness.refresh).toHaveBeenCalledTimes(2);
    });

    it('does not surface a refresh failure after the project switched', async () => {
        const harness = createHarness();
        harness.listSweeps.mockImplementation(() => {
            harness.state.projectFile = 'other.nuke-openfoam';
            return Promise.resolve(
                listResult([], { success: false, findings: [{ severity: 'error', code: 'x', message: 'read failed' }] })
            );
        });
        await harness.controller.refreshSweeps();
        expect(harness.state.sweepError).toBeUndefined();
    });

    it('keeps refreshing every 1500 ms while a variant runs, and stops on dispose', async () => {
        const harness = createHarness();
        const running = savedSweep({ variants: [variant(1, 0.1, [attempt('run-1', 'running', 'job-1')])] });
        harness.listSweeps.mockResolvedValue(listResult([running]));
        await harness.controller.refreshSweeps();
        expect(harness.listSweeps).toHaveBeenCalledTimes(1);
        expect(harness.controller.sweepRunningAttempt()?.status).toBe('running');
        await vi.advanceTimersByTimeAsync(OPENFOAM_SWEEP_REFRESH_INTERVAL_MS - 1);
        expect(harness.listSweeps).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(harness.listSweeps).toHaveBeenCalledTimes(2);
        harness.controller.dispose();
        await vi.advanceTimersByTimeAsync(OPENFOAM_SWEEP_REFRESH_INTERVAL_MS * 3);
        expect(harness.listSweeps).toHaveBeenCalledTimes(2);
    });

    it('does not schedule the refresh timer off the sweeps tab or without a running attempt', async () => {
        const offTab = createHarness();
        offTab.state.sweepsTabActive = false;
        const running = savedSweep({ variants: [variant(1, 0.1, [attempt('run-1', 'running', 'job-1')])] });
        offTab.listSweeps.mockResolvedValue(listResult([running]));
        await offTab.controller.refreshSweeps();
        await vi.advanceTimersByTimeAsync(OPENFOAM_SWEEP_REFRESH_INTERVAL_MS * 2);
        expect(offTab.listSweeps).toHaveBeenCalledTimes(1);

        const settled = createHarness();
        const done = savedSweep({ variants: [variant(1, 0.1, [attempt('run-1', 'succeeded')])] });
        settled.listSweeps.mockResolvedValue(listResult([done]));
        await settled.controller.refreshSweeps();
        await vi.advanceTimersByTimeAsync(OPENFOAM_SWEEP_REFRESH_INTERVAL_MS * 2);
        expect(settled.listSweeps).toHaveBeenCalledTimes(1);
        expect(settled.controller.sweepRunningAttempt()).toBeUndefined();
    });

    it('saves a planned sweep, prepends it, selects it, and invalidates pending reads', async () => {
        const harness = createHarness();
        const saved = savedSweep({ id: 'sweep-new' });
        const existing = savedSweep({ id: 'sweep-old' });
        harness.state.savedSweeps = [existing, savedSweep({ id: 'sweep-new', parameter: 'fuelFraction' })];
        harness.state.sweepDraft = { parameter: 'slabHeight', values: [0.1, 0.2] };
        harness.createSweep.mockResolvedValue({ success: true, findings: [], sweep: saved });
        await harness.controller.saveSweep();
        expect(harness.createSweep).toHaveBeenCalledWith({ projectFile: PROJECT_FILE, parameter: 'slabHeight', values: [0.1, 0.2] });
        expect(harness.state.savedSweeps).toEqual([saved, existing]);
        expect(harness.state.selectedSweepId).toBe('sweep-new');
        expect(harness.state.sweepDraft).toBeUndefined();
        expect(harness.state.sweepSaving).toBe(false);
        expect(harness.state.sweepRequest).toBe(1);
        expect(harness.refresh).toHaveBeenCalledTimes(2);
    });

    it('does not save while dirty, without a draft, without a project, or already saving', async () => {
        const harness = createHarness();
        harness.state.sweepDraft = { parameter: 'slabHeight', values: [0.1] };
        harness.state.projectDirty = true;
        await harness.controller.saveSweep();
        harness.state.projectDirty = false;
        harness.state.sweepDraft = undefined;
        await harness.controller.saveSweep();
        harness.state.sweepDraft = { parameter: 'slabHeight', values: [0.1] };
        harness.state.projectFile = undefined;
        await harness.controller.saveSweep();
        harness.state.projectFile = PROJECT_FILE;
        harness.state.sweepSaving = true;
        await harness.controller.saveSweep();
        expect(harness.createSweep).not.toHaveBeenCalled();
        expect(harness.refresh).not.toHaveBeenCalled();
    });

    it('surfaces a save response without a sweep and keeps the draft', async () => {
        const harness = createHarness();
        const draft = { parameter: 'slabHeight' as const, values: [0.1] };
        harness.state.sweepDraft = draft;
        harness.createSweep.mockResolvedValue({
            success: false,
            findings: [{ severity: 'error', code: 'x', message: 'cannot save' }]
        });
        await harness.controller.saveSweep();
        expect(harness.state.sweepError).toBe('cannot save');
        expect(harness.state.sweepDraft).toEqual(draft);
        expect(harness.state.sweepSaving).toBe(false);
    });

    it('surfaces a thrown save failure through the error formatter', async () => {
        const harness = createHarness();
        harness.state.sweepDraft = { parameter: 'slabHeight', values: [0.1] };
        const failure = new Error('backend gone');
        harness.createSweep.mockRejectedValue(failure);
        await harness.controller.saveSweep();
        expect(harness.errorMessage).toHaveBeenCalledWith(failure);
        expect(harness.state.sweepError).toBe('backend gone');
        expect(harness.state.sweepSaving).toBe(false);
    });

    it('drops a save that completes after the operation token moved on', async () => {
        const harness = createHarness();
        harness.state.sweepDraft = { parameter: 'slabHeight', values: [0.1] };
        harness.createSweep.mockImplementation(() => {
            harness.state.sweepOperation++;
            return Promise.resolve({ success: true, findings: [], sweep: savedSweep({ id: 'late' }) });
        });
        await harness.controller.saveSweep();
        expect(harness.state.savedSweeps).toEqual([]);
        expect(harness.state.selectedSweepId).toBeUndefined();
        expect(harness.state.sweepDraft).toEqual({ parameter: 'slabHeight', values: [0.1] });
        expect(harness.state.sweepError).toBeUndefined();
    });

    it('reason-gates an unplanned, unsaved, and completed sweep', () => {
        const harness = createHarness();
        expect(harness.controller.sweepRunReason(undefined)).toBe('Plan and save a sweep before running it.');
        harness.state.sweepDraft = { parameter: 'slabHeight', values: [0.1] };
        expect(harness.controller.sweepRunReason(undefined)).toBe('Save the sweep before running it.');
        const done = savedSweep({ variants: [variant(1, 0.1, [attempt('run-1', 'succeeded')])] });
        expect(harness.controller.sweepRunReason(done)).toBe('All sweep variants completed.');
    });

    it('reason-gates a template sweep through the shared run gate', () => {
        const harness = createHarness();
        const sweep = savedSweep();
        harness.state.environment = undefined;
        expect(harness.controller.sweepRunReason(sweep)).toBe('Check the environment before running a sweep.');
        harness.state.environment = readyEnvironment();
        expect(harness.controller.sweepRunReason(sweep)).toBeUndefined();
        harness.state.buildBusy = true;
        expect(harness.controller.sweepRunReason(sweep)).toBe('Wait for the running case action to finish before starting a sweep.');
        harness.state.buildBusy = false;
        harness.state.sweepBusy = true;
        expect(harness.controller.sweepRunReason(sweep)).toBe('A sweep is already running.');
        harness.state.sweepBusy = false;
        const running = savedSweep({ variants: [variant(1, 0.1, [attempt('run-1', 'running', 'job-1')])] });
        expect(harness.controller.sweepRunReason(running)).toBe('A sweep is already running.');
    });

    it('reason-gates a custom sweep on busy state, case kind, and readiness', () => {
        const harness = createHarness();
        const sweep = savedSweep({ parameter: 'meshRefinement', customSolver: 'buoyantPimpleFoam' });
        harness.state.runBusy = true;
        expect(harness.controller.sweepRunReason(sweep)).toBe('Wait for the current solver operation.');
        harness.state.runBusy = false;
        expect(harness.controller.sweepRunReason(sweep)).toBe('Open the authored heated or fluid–solid case.');
        harness.state.customProject = CUSTOM_PROJECT;
        expect(harness.controller.sweepRunReason(sweep)).toBe('Check the selected runtime.');
        harness.state.customProbe = READY_PROBE;
        expect(harness.controller.sweepRunReason(sweep)).toBeUndefined();
    });

    it('does not start a sweep without a project, a selection, or a passing gate', async () => {
        const harness = createHarness();
        harness.state.savedSweeps = [savedSweep()];
        harness.state.selectedSweepId = 'sweep-1';
        harness.state.environment = undefined;
        await harness.controller.runSweep();
        harness.state.environment = readyEnvironment();
        harness.state.projectFile = undefined;
        await harness.controller.runSweep();
        harness.state.projectFile = PROJECT_FILE;
        harness.state.selectedSweepId = undefined;
        await harness.controller.runSweep();
        expect(harness.startSweepVariant).not.toHaveBeenCalled();
        expect(harness.state.sweepBusy).toBe(false);
        expect(harness.state.sweepOperation).toBe(0);
    });

    it('runs every remaining variant in order and reloads sweeps afterwards', async () => {
        const harness = createHarness();
        const initial = savedSweep();
        harness.state.savedSweeps = [initial];
        harness.state.selectedSweepId = 'sweep-1';
        const afterFirst = savedSweep({
            variants: [variant(1, 0.1, [attempt('run-1', 'succeeded')]), variant(2, 0.2)]
        });
        const afterSecond = savedSweep({
            variants: [variant(1, 0.1, [attempt('run-1', 'succeeded')]), variant(2, 0.2, [attempt('run-2', 'succeeded')])]
        });
        queueReads(harness, [[afterFirst], [afterSecond], [afterSecond]]);
        await harness.controller.runSweep();
        await flushPromises();
        expect(harness.startSweepVariant).toHaveBeenCalledTimes(2);
        expect(harness.startSweepVariant).toHaveBeenNthCalledWith(1, {
            projectFile: PROJECT_FILE,
            sweepId: 'sweep-1',
            index: 1,
            retryRunId: undefined
        });
        expect(harness.startSweepVariant).toHaveBeenNthCalledWith(2, {
            projectFile: PROJECT_FILE,
            sweepId: 'sweep-1',
            index: 2,
            retryRunId: undefined
        });
        expect(harness.state.sweepBusy).toBe(false);
        expect(harness.state.sweepError).toBeUndefined();
        expect(harness.state.savedSweeps).toEqual([afterSecond]);
    });

    it('retries the last failed attempt first by passing its run id', async () => {
        const harness = createHarness();
        const initial = savedSweep({ variants: [variant(1, 0.1, [attempt('run-old', 'failed', 'job-old')])] });
        harness.state.savedSweeps = [initial];
        harness.state.selectedSweepId = 'sweep-1';
        const retried = savedSweep({
            variants: [variant(1, 0.1, [attempt('run-old', 'failed'), attempt('run-new', 'succeeded')])]
        });
        queueReads(harness, [[retried], [retried]]);
        await harness.controller.runSweep();
        await flushPromises();
        expect(harness.startSweepVariant).toHaveBeenCalledWith({
            projectFile: PROJECT_FILE,
            sweepId: 'sweep-1',
            index: 1,
            retryRunId: 'run-old'
        });
        expect(harness.state.sweepBusy).toBe(false);
    });

    it('polls the saved attempt every 1200 ms while the variant is running', async () => {
        const harness = createHarness();
        const initial = savedSweep({ variants: [variant(1, 0.1)] });
        harness.state.savedSweeps = [initial];
        harness.state.selectedSweepId = 'sweep-1';
        const running = savedSweep({ variants: [variant(1, 0.1, [attempt('run-1', 'running', 'job-1')])] });
        const succeeded = savedSweep({ variants: [variant(1, 0.1, [attempt('run-1', 'succeeded')])] });
        queueReads(harness, [[running], [succeeded], [succeeded]]);
        const pending = harness.controller.runSweep();
        await flushPromises();
        expect(harness.startSweepVariant).toHaveBeenCalledTimes(1);
        expect(harness.listSweeps).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(OPENFOAM_SWEEP_VARIANT_POLL_INTERVAL_MS - 1);
        await flushPromises();
        expect(harness.listSweeps).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        await flushPromises();
        // The succeeded read ends the loop, whose finally reloads the sweep list once more.
        expect(harness.listSweeps).toHaveBeenCalledTimes(3);
        await pending;
        await flushPromises();
        expect(harness.state.sweepBusy).toBe(false);
        expect(harness.state.savedSweeps).toEqual([succeeded]);
    });

    it('stops after a failed attempt without starting the next variant', async () => {
        const harness = createHarness();
        harness.state.savedSweeps = [savedSweep()];
        harness.state.selectedSweepId = 'sweep-1';
        const failed = savedSweep({
            variants: [variant(1, 0.1, [attempt('run-1', 'failed')]), variant(2, 0.2)]
        });
        queueReads(harness, [[failed], [failed]]);
        await harness.controller.runSweep();
        await flushPromises();
        expect(harness.startSweepVariant).toHaveBeenCalledTimes(1);
        expect(harness.state.sweepBusy).toBe(false);
        expect(harness.state.sweepError).toBeUndefined();
    });

    it('honours a stop request made while a variant is running', async () => {
        const harness = createHarness();
        harness.state.savedSweeps = [savedSweep()];
        harness.state.selectedSweepId = 'sweep-1';
        const running = savedSweep({
            variants: [variant(1, 0.1, [attempt('run-1', 'running', 'job-1')]), variant(2, 0.2)]
        });
        const succeeded = savedSweep({
            variants: [variant(1, 0.1, [attempt('run-1', 'succeeded')]), variant(2, 0.2)]
        });
        queueReads(harness, [[running], [succeeded], [succeeded]]);
        const pending = harness.controller.runSweep();
        await flushPromises();
        expect(harness.listSweeps).toHaveBeenCalledTimes(1);
        await harness.controller.cancelSweepVariant('job-1');
        expect(harness.state.sweepStopRequested).toBe(true);
        expect(harness.state.sweepCancelling).toBe(false);
        await vi.advanceTimersByTimeAsync(OPENFOAM_SWEEP_VARIANT_POLL_INTERVAL_MS);
        await flushPromises();
        await pending;
        await flushPromises();
        expect(harness.startSweepVariant).toHaveBeenCalledTimes(1);
        expect(harness.state.sweepBusy).toBe(false);
    });

    it('surfaces a refused variant start and clears busy state', async () => {
        const harness = createHarness();
        harness.state.savedSweeps = [savedSweep()];
        harness.state.selectedSweepId = 'sweep-1';
        harness.startSweepVariant.mockResolvedValue(startResult({ success: false, jobId: undefined, error: 'start refused' }));
        await harness.controller.runSweep();
        await flushPromises();
        expect(harness.state.sweepError).toBe('start refused');
        expect(harness.state.sweepBusy).toBe(false);
        expect(harness.listSweeps).toHaveBeenCalledTimes(1);
    });

    it('surfaces a thrown variant start through the error formatter', async () => {
        const harness = createHarness();
        harness.state.savedSweeps = [savedSweep()];
        harness.state.selectedSweepId = 'sweep-1';
        const failure = new Error('bridge died');
        harness.startSweepVariant.mockRejectedValue(failure);
        await harness.controller.runSweep();
        await flushPromises();
        expect(harness.errorMessage).toHaveBeenCalledWith(failure);
        expect(harness.state.sweepError).toBe('bridge died');
        expect(harness.state.sweepBusy).toBe(false);
    });

    it('fails when the started variant attempt cannot be read back', async () => {
        const harness = createHarness();
        harness.state.savedSweeps = [savedSweep()];
        harness.state.selectedSweepId = 'sweep-1';
        queueReads(harness, [[savedSweep({ variants: [variant(1, 0.1)] })], [savedSweep()]]);
        await harness.controller.runSweep();
        await flushPromises();
        expect(harness.state.sweepError).toBe('The solver started but its saved attempt could not be read.');
        expect(harness.state.sweepBusy).toBe(false);
    });

    it('cancels a variant job, requests the stop, and reloads sweeps', async () => {
        const harness = createHarness();
        await harness.controller.cancelSweepVariant('job-9');
        await flushPromises();
        expect(harness.cancelRun).toHaveBeenCalledWith({ jobId: 'job-9' });
        expect(harness.state.sweepStopRequested).toBe(true);
        expect(harness.state.sweepCancelling).toBe(false);
        expect(harness.state.sweepError).toBeUndefined();
        expect(harness.listSweeps).toHaveBeenCalledWith(PROJECT_FILE);
        // Start refresh, finally refresh, and the reload's own read refresh.
        expect(harness.refresh).toHaveBeenCalledTimes(3);
    });

    it('surfaces a refused cancellation and still reloads sweeps', async () => {
        const harness = createHarness();
        harness.cancelRun.mockResolvedValue(cancelResult({ success: false, found: false, cancelled: false, error: 'job gone' }));
        await harness.controller.cancelSweepVariant('job-9');
        await flushPromises();
        expect(harness.state.sweepError).toBe('job gone');
        expect(harness.state.sweepCancelling).toBe(false);
        expect(harness.listSweeps).toHaveBeenCalledTimes(1);
    });

    it('surfaces a thrown cancellation through the error formatter', async () => {
        const harness = createHarness();
        const failure = new Error('backend gone');
        harness.cancelRun.mockRejectedValue(failure);
        await harness.controller.cancelSweepVariant('job-9');
        await flushPromises();
        expect(harness.errorMessage).toHaveBeenCalledWith(failure);
        expect(harness.state.sweepError).toBe('backend gone');
        expect(harness.state.sweepCancelling).toBe(false);
    });

    it('drops a cancellation that completes after the operation token moved on', async () => {
        const harness = createHarness();
        harness.cancelRun.mockImplementation(() => {
            harness.state.sweepOperation++;
            return Promise.resolve(cancelResult({ success: false, cancelled: false, error: 'late failure' }));
        });
        await harness.controller.cancelSweepVariant('job-9');
        await flushPromises();
        expect(harness.state.sweepStopRequested).toBe(true);
        expect(harness.state.sweepCancelling).toBe(true);
        expect(harness.state.sweepError).toBeUndefined();
        expect(harness.listSweeps).not.toHaveBeenCalled();
    });

    it('exports a comparison and opens the artifact for both formats', async () => {
        const harness = createHarness();
        await harness.controller.exportSweepComparison('sweep-1', 'csv');
        expect(harness.exportSweep).toHaveBeenCalledWith({ projectFile: PROJECT_FILE, sweepId: 'sweep-1', format: 'csv' });
        expect(harness.openArtifact).toHaveBeenCalledWith('/runs/sweep-1/comparison.csv');
        expect(harness.state.sweepExporting).toBe(false);
        expect(harness.state.sweepError).toBeUndefined();
        await harness.controller.exportSweepComparison('sweep-1', 'json');
        expect(harness.exportSweep).toHaveBeenLastCalledWith({ projectFile: PROJECT_FILE, sweepId: 'sweep-1', format: 'json' });
        expect(harness.openArtifact).toHaveBeenCalledTimes(2);
    });

    it('does not export without a project file', async () => {
        const harness = createHarness();
        harness.state.projectFile = undefined;
        await harness.controller.exportSweepComparison('sweep-1', 'csv');
        expect(harness.exportSweep).not.toHaveBeenCalled();
        expect(harness.state.sweepExporting).toBe(false);
    });

    it('surfaces an export without an artifact and never opens one', async () => {
        const harness = createHarness();
        harness.exportSweep.mockResolvedValue({
            success: false,
            findings: [{ severity: 'error', code: 'x', message: 'nothing to export' }],
            artifact: undefined
        });
        await harness.controller.exportSweepComparison('sweep-1', 'csv');
        expect(harness.state.sweepError).toBe('nothing to export');
        expect(harness.openArtifact).not.toHaveBeenCalled();
        expect(harness.state.sweepExporting).toBe(false);
    });

    it('surfaces a thrown export failure through the error formatter', async () => {
        const harness = createHarness();
        const failure = new Error('disk gone');
        harness.exportSweep.mockRejectedValue(failure);
        await harness.controller.exportSweepComparison('sweep-1', 'json');
        expect(harness.errorMessage).toHaveBeenCalledWith(failure);
        expect(harness.state.sweepError).toBe('disk gone');
        expect(harness.state.sweepExporting).toBe(false);
        expect(harness.openArtifact).not.toHaveBeenCalled();
    });

    it('does not open an artifact when the widget is disposed during export', async () => {
        const harness = createHarness();
        harness.exportSweep.mockImplementation(() => {
            harness.state.disposed = true;
            return Promise.resolve({ success: true, findings: [], artifact: '/late.csv' });
        });
        await harness.controller.exportSweepComparison('sweep-1', 'csv');
        expect(harness.openArtifact).not.toHaveBeenCalled();
        expect(harness.state.sweepExporting).toBe(false);
    });

    it('resets every sweep field, bumps both tokens, and clears the refresh timer', async () => {
        const harness = createHarness();
        const running = savedSweep({ variants: [variant(1, 0.1, [attempt('run-1', 'running', 'job-1')])] });
        harness.listSweeps.mockResolvedValue(listResult([running]));
        await harness.controller.refreshSweeps();
        harness.state.sweepDraft = { parameter: 'slabHeight', values: [0.1] };
        harness.state.selectedSweepId = 'sweep-1';
        harness.state.sweepParameter = 'fuelFraction';
        harness.state.sweepValues = '0.5';
        harness.state.sweepFindings = [{ severity: 'info', code: 'x', message: 'note' }];
        harness.state.sweepStorageFindings = [{ severity: 'info', code: 'y', message: 'note' }];
        harness.state.sweepError = 'broken';
        harness.state.sweepBusy = true;
        harness.state.sweepStopRequested = true;
        harness.state.sweepSaving = true;
        harness.state.sweepExporting = true;
        harness.state.sweepCancelling = true;
        const requestBefore = harness.state.sweepRequest;
        const operationBefore = harness.state.sweepOperation;
        harness.controller.resetSweeps();
        expect(harness.state.sweepRequest).toBe(requestBefore + 1);
        expect(harness.state.sweepOperation).toBe(operationBefore + 1);
        expect(harness.state.sweepDraft).toBeUndefined();
        expect(harness.state.savedSweeps).toEqual([]);
        expect(harness.state.selectedSweepId).toBeUndefined();
        expect(harness.state.sweepParameter).toBeUndefined();
        expect(harness.state.sweepValues).toBe('');
        expect(harness.state.sweepFindings).toEqual([]);
        expect(harness.state.sweepStorageFindings).toEqual([]);
        expect(harness.state.sweepError).toBeUndefined();
        expect(harness.state.sweepBusy).toBe(false);
        expect(harness.state.sweepStopRequested).toBe(false);
        expect(harness.state.sweepSaving).toBe(false);
        expect(harness.state.sweepExporting).toBe(false);
        expect(harness.state.sweepCancelling).toBe(false);
        await vi.advanceTimersByTimeAsync(OPENFOAM_SWEEP_REFRESH_INTERVAL_MS * 2);
        expect(harness.listSweeps).toHaveBeenCalledTimes(1);
    });
});
