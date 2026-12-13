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
import type { RunFfnCaseResult, SavedFfnRun, SummarizeFfnResultsResult } from '../../common/openfoam-studio-protocol';
import { OpenFOAMDashboardSummarizeController } from './openfoam-dashboard-summarize-controller';
import type { OpenFOAMDashboardSummarizeStatusMessage } from './openfoam-dashboard-summarize-controller';
import { createRunStreamSnapshot } from './openfoam-run-stream';
import type { OpenFOAMRunStreamSnapshot } from './openfoam-run-stream';

const CASE_DIRECTORY = '/cases/slab';
const PROJECT_FILE = 'project.nuke-openfoam';

function summaryResult(overrides: Partial<SummarizeFfnResultsResult> = {}): SummarizeFfnResultsResult {
    return {
        success: true,
        keff: 1.01,
        power: 120,
        residuals: [{ label: 'p', value: 0.001 }],
        artifacts: ['/cases/slab/log.GeN-Foam'],
        findings: [],
        ...overrides
    };
}

function caseResult(overrides: Partial<RunFfnCaseResult> = {}): RunFfnCaseResult {
    return {
        success: true,
        keff: 1.02,
        power: 90,
        logTail: 'run log',
        artifacts: ['/out/result'],
        findings: [],
        ...overrides
    };
}

function savedRun(overrides: Partial<SavedFfnRun> = {}): SavedFfnRun {
    return {
        id: 'run-1',
        startedAt: '2024-01-01T00:00:00.000Z',
        status: 'succeeded',
        snapshotFile: '/runs/run-1/run.json',
        caseDirectory: CASE_DIRECTORY,
        ...overrides
    };
}

interface HarnessState {
    summaryResult?: SummarizeFfnResultsResult;
    summarizeBusy: boolean;
    selectedSavedRun?: SavedFfnRun;
    runResult?: RunFfnCaseResult;
    streamActive: boolean;
    streamSnapshot: OpenFOAMRunStreamSnapshot;
    caseDirectory?: string;
    stateProjectPath?: string;
    customProject: boolean;
    activeTemplateBuilt: boolean;
    buildBusy: boolean;
    runBusy: boolean;
    sweepBusy: boolean;
    statusMessage?: OpenFOAMDashboardSummarizeStatusMessage;
}

function createHarness(summarizeImpl?: (request: { caseDirectory: string; projectFile?: string }) => Promise<SummarizeFfnResultsResult>) {
    const state: HarnessState = {
        summaryResult: undefined,
        summarizeBusy: false,
        selectedSavedRun: undefined,
        runResult: undefined,
        streamActive: false,
        streamSnapshot: createRunStreamSnapshot(),
        caseDirectory: CASE_DIRECTORY,
        stateProjectPath: PROJECT_FILE,
        customProject: false,
        activeTemplateBuilt: true,
        buildBusy: false,
        runBusy: false,
        sweepBusy: false,
        statusMessage: undefined
    };
    const summarizeResultsRpc = vi.fn(summarizeImpl ?? (() => Promise.resolve(summaryResult())));
    const setStatusMessage = vi.fn((message: OpenFOAMDashboardSummarizeStatusMessage | undefined) => {
        state.statusMessage = message;
    });
    const errorMessage = vi.fn((error: unknown) => (error instanceof Error ? error.message : String(error)));
    const showResultsTab = vi.fn();
    const refresh = vi.fn();
    const controller = new OpenFOAMDashboardSummarizeController({
        summarizeResultsRpc,
        getSummaryResult: () => state.summaryResult,
        setSummaryResult: (result) => {
            state.summaryResult = result;
        },
        getSummarizeBusy: () => state.summarizeBusy,
        setSummarizeBusy: (busy) => {
            state.summarizeBusy = busy;
        },
        getSelectedSavedRun: () => state.selectedSavedRun,
        getRunResult: () => state.runResult,
        isStreamActive: () => state.streamActive,
        getStreamSnapshot: () => state.streamSnapshot,
        getCaseDirectory: () => state.caseDirectory,
        getStateProjectPath: () => state.stateProjectPath,
        isCustomProject: () => state.customProject,
        isActiveTemplateBuilt: () => state.activeTemplateBuilt,
        isBuildBusy: () => state.buildBusy,
        isRunBusy: () => state.runBusy,
        isSweepBusy: () => state.sweepBusy,
        errorMessage,
        setStatusMessage,
        showResultsTab,
        refresh
    });
    return { state, controller, summarizeResultsRpc, setStatusMessage, errorMessage, showResultsTab, refresh };
}

describe('OpenFOAMDashboardSummarizeController', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('derives the summary case directory from the selected attempt, else the built case', () => {
        const harness = createHarness();
        expect(harness.controller.summaryCaseDirectory()).toBe(CASE_DIRECTORY);
        harness.state.selectedSavedRun = savedRun({ caseDirectory: '/cases/attempt-2' });
        expect(harness.controller.summaryCaseDirectory()).toBe('/cases/attempt-2');
        harness.state.selectedSavedRun = savedRun({ caseDirectory: undefined });
        expect(harness.controller.summaryCaseDirectory()).toBeUndefined();
        harness.state.selectedSavedRun = undefined;
        harness.state.caseDirectory = undefined;
        expect(harness.controller.summaryCaseDirectory()).toBeUndefined();
    });

    it('gates custom projects off without a reason and unbuilt templates with one', () => {
        const harness = createHarness();
        harness.state.customProject = true;
        expect(harness.controller.activeSummaryGate()).toEqual({ enabled: false });
        harness.state.customProject = false;
        harness.state.activeTemplateBuilt = false;
        expect(harness.controller.activeSummaryGate()).toEqual({
            enabled: false,
            reason: 'Build the selected template before summarizing results.'
        });
    });

    it('delegates the built-template gate to the summary gate', () => {
        const harness = createHarness();
        expect(harness.controller.activeSummaryGate()).toEqual({ enabled: true });
        harness.state.caseDirectory = undefined;
        expect(harness.controller.activeSummaryGate()).toEqual({
            enabled: false,
            reason: 'Build the guided case first; the summary reads the case directory.'
        });
        harness.state.caseDirectory = CASE_DIRECTORY;
        harness.state.summarizeBusy = true;
        expect(harness.controller.activeSummaryGate()).toEqual({ enabled: false, reason: 'A results summary is already running.' });
        harness.state.summarizeBusy = false;
        harness.state.runBusy = true;
        expect(harness.controller.activeSummaryGate()).toEqual({
            enabled: false,
            reason: 'Wait for the running case action to finish before summarizing results.'
        });
    });

    it('summarizes successfully, passing the state project path and clearing busy state', async () => {
        const result = summaryResult();
        let busyDuringCall: boolean | undefined;
        let summaryDuringCall: SummarizeFfnResultsResult | undefined | null;
        const harness = createHarness(() => {
            busyDuringCall = harness.state.summarizeBusy;
            summaryDuringCall = harness.state.summaryResult ?? null;
            return Promise.resolve(result);
        });
        harness.state.summaryResult = summaryResult({ keff: 9 });
        const ok = await harness.controller.summarizeResults();
        expect(ok).toBe(true);
        expect(harness.summarizeResultsRpc).toHaveBeenCalledWith({ caseDirectory: CASE_DIRECTORY, projectFile: PROJECT_FILE });
        expect(busyDuringCall).toBe(true);
        expect(summaryDuringCall).toBeNull();
        expect(harness.state.summaryResult).toBe(result);
        expect(harness.state.statusMessage).toEqual({ tone: 'info', text: 'Results summarized from the case directory.' });
        expect(harness.state.summarizeBusy).toBe(false);
        expect(harness.refresh).toHaveBeenCalledTimes(2);
        expect(harness.setStatusMessage.mock.calls.map(([message]) => message)).toEqual([
            undefined,
            { tone: 'info', text: 'Results summarized from the case directory.' }
        ]);
    });

    it('omits the project file from the request when the project is unsaved', async () => {
        const harness = createHarness();
        harness.state.stateProjectPath = undefined;
        await harness.controller.summarizeResults();
        expect(harness.summarizeResultsRpc).toHaveBeenCalledWith({ caseDirectory: CASE_DIRECTORY });
    });

    it('reads the case directory of the selected saved attempt', async () => {
        const harness = createHarness();
        harness.state.selectedSavedRun = savedRun({ caseDirectory: '/cases/attempt-9' });
        await harness.controller.summarizeResults();
        expect(harness.summarizeResultsRpc).toHaveBeenCalledWith({ caseDirectory: '/cases/attempt-9', projectFile: PROJECT_FILE });
    });

    it('retains a failed summary result and reports its error', async () => {
        const failed = summaryResult({ success: false, error: 'log unreadable' });
        const harness = createHarness(() => Promise.resolve(failed));
        const ok = await harness.controller.summarizeResults();
        expect(ok).toBe(false);
        expect(harness.state.summaryResult).toBe(failed);
        expect(harness.state.statusMessage).toEqual({ tone: 'error', text: 'log unreadable' });
        expect(harness.state.summarizeBusy).toBe(false);
    });

    it('falls back to the default message for a failed summary without an error', async () => {
        const harness = createHarness(() => Promise.resolve(summaryResult({ success: false, error: undefined })));
        await harness.controller.summarizeResults();
        expect(harness.state.statusMessage).toEqual({ tone: 'error', text: 'The results could not be summarized.' });
    });

    it('reports a thrown summary failure through the error formatter', async () => {
        const failure = new Error('bridge died');
        const harness = createHarness(() => Promise.reject(failure));
        const ok = await harness.controller.summarizeResults();
        expect(ok).toBe(false);
        expect(harness.errorMessage).toHaveBeenCalledWith(failure);
        expect(harness.state.statusMessage).toEqual({ tone: 'error', text: 'Results summary failed: bridge died' });
        expect(harness.state.summaryResult).toBeUndefined();
        expect(harness.state.summarizeBusy).toBe(false);
        expect(harness.refresh).toHaveBeenCalledTimes(2);
    });

    it('blocks on the gate without calling the backend or touching busy state', async () => {
        const unbuilt = createHarness();
        unbuilt.state.activeTemplateBuilt = false;
        expect(await unbuilt.controller.summarizeResults()).toBe(false);
        expect(unbuilt.summarizeResultsRpc).not.toHaveBeenCalled();
        expect(unbuilt.state.statusMessage).toEqual({
            tone: 'error',
            text: 'Build the selected template before summarizing results.'
        });
        expect(unbuilt.state.summarizeBusy).toBe(false);
        expect(unbuilt.refresh).toHaveBeenCalledTimes(1);

        const custom = createHarness();
        custom.state.customProject = true;
        expect(await custom.controller.summarizeResults()).toBe(false);
        expect(custom.summarizeResultsRpc).not.toHaveBeenCalled();
        expect(custom.state.statusMessage).toEqual({ tone: 'error', text: 'There is no case directory to summarize.' });
    });

    it('uses the no-case-directory message when the gate is enabled but no directory resolves', async () => {
        const harness = createHarness();
        harness.state.caseDirectory = undefined;
        harness.state.selectedSavedRun = savedRun({ caseDirectory: undefined });
        expect(await harness.controller.summarizeResults()).toBe(false);
        expect(harness.summarizeResultsRpc).not.toHaveBeenCalled();
        expect(harness.state.statusMessage).toEqual({
            tone: 'error',
            text: 'Build the guided case first; the summary reads the case directory.'
        });
    });

    it('drops a summary that resolves after the case directory changed (project switch)', async () => {
        const harness = createHarness(() => {
            harness.state.caseDirectory = '/cases/other-project';
            return Promise.resolve(summaryResult());
        });
        const ok = await harness.controller.summarizeResults();
        expect(ok).toBe(false);
        expect(harness.state.summaryResult).toBeUndefined();
        expect(harness.state.statusMessage).toBeUndefined();
        expect(harness.state.summarizeBusy).toBe(false);
        expect(harness.refresh).toHaveBeenCalledTimes(2);
    });

    it('drops a summary that resolves after the selected attempt changed', async () => {
        const harness = createHarness(() => {
            harness.state.selectedSavedRun = savedRun({ id: 'run-2', caseDirectory: '/cases/attempt-2' });
            return Promise.resolve(summaryResult());
        });
        harness.state.selectedSavedRun = savedRun({ caseDirectory: '/cases/attempt-1' });
        expect(await harness.controller.summarizeResults()).toBe(false);
        expect(harness.state.summaryResult).toBeUndefined();
        expect(harness.state.statusMessage).toBeUndefined();
    });

    it('projects the retained summary ahead of saved and session runs', () => {
        const harness = createHarness();
        const retained = summaryResult({ keff: 3 });
        harness.state.summaryResult = retained;
        harness.state.selectedSavedRun = savedRun({ result: caseResult() });
        harness.state.runResult = caseResult({ keff: 4 });
        expect(harness.controller.resultsSummary()).toBe(retained);
    });

    it('projects the selected saved run result without stream residuals', () => {
        const harness = createHarness();
        const run = caseResult({ residuals: [{ label: 'p', value: 0.5 }] });
        harness.state.selectedSavedRun = savedRun({ result: run });
        harness.state.runResult = caseResult({ keff: 4 });
        expect(harness.controller.resultsSummary()).toEqual({
            success: true,
            keff: 1.02,
            power: 90,
            residuals: [{ label: 'p', value: 0.5 }],
            artifacts: ['/out/result'],
            findings: []
        });
        harness.state.selectedSavedRun = savedRun({ result: undefined });
        expect(harness.controller.resultsSummary()).toBeUndefined();
    });

    it('projects the latest session run with the live stream residuals', () => {
        const harness = createHarness();
        harness.state.runResult = caseResult({ residuals: undefined });
        harness.state.streamSnapshot = { ...createRunStreamSnapshot(), residuals: { p: 0.25, T: 0.1 } };
        expect(harness.controller.resultsSummary()).toMatchObject({
            success: true,
            keff: 1.02,
            residuals: [
                { label: 'p', value: 0.25 },
                { label: 'T', value: 0.1 }
            ]
        });
    });

    it('projects the live stream while a run is active and nothing else is held', () => {
        const harness = createHarness();
        harness.state.streamActive = true;
        harness.state.streamSnapshot = {
            ...createRunStreamSnapshot(),
            keff: 0.99,
            power: 42,
            residuals: { p: 0.3 },
            logLines: ['step 1', 'step 2']
        };
        expect(harness.controller.resultsSummary()).toEqual({
            success: true,
            keff: 0.99,
            power: 42,
            residuals: [{ label: 'p', value: 0.3 }],
            artifacts: [],
            findings: []
        });
        harness.state.streamActive = false;
        expect(harness.controller.resultsSummary()).toBeUndefined();
    });

    it('shows the Results tab after a summarize that retains a summary', async () => {
        const harness = createHarness();
        await harness.controller.summarizeAndShowResults();
        expect(harness.showResultsTab).toHaveBeenCalledTimes(1);
    });

    it('shows the Results tab for a retained failed summary, matching the previous behaviour', async () => {
        const harness = createHarness(() => Promise.resolve(summaryResult({ success: false, error: 'nope' })));
        await harness.controller.summarizeAndShowResults();
        expect(harness.state.summaryResult).toBeDefined();
        expect(harness.showResultsTab).toHaveBeenCalledTimes(1);
    });

    it('does not show the Results tab when no summary is retained', async () => {
        const thrown = createHarness(() => Promise.reject(new Error('gone')));
        await thrown.controller.summarizeAndShowResults();
        expect(thrown.showResultsTab).not.toHaveBeenCalled();

        const blocked = createHarness();
        blocked.state.activeTemplateBuilt = false;
        await blocked.controller.summarizeAndShowResults();
        expect(blocked.showResultsTab).not.toHaveBeenCalled();
    });

    it('still shows the Results tab when a gate-blocked summarize keeps an older retained summary', async () => {
        const harness = createHarness();
        harness.state.summaryResult = summaryResult();
        harness.state.activeTemplateBuilt = false;
        await harness.controller.summarizeAndShowResults();
        expect(harness.summarizeResultsRpc).not.toHaveBeenCalled();
        expect(harness.showResultsTab).toHaveBeenCalledTimes(1);
    });
});
