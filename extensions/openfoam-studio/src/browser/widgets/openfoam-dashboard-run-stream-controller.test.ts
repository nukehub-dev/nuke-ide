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
// LIABLE FOR ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO,
// PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS;
// OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY,
// WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR
// OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF
// ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
    ActiveFfnStream,
    CancelFfnRunResult,
    RunFfnCaseResult,
    RunFfnStreamEventsResult,
    RunFfnStreamStartResult
} from '../../common/openfoam-studio-protocol';
import {
    OPENFOAM_RUN_STREAM_POLL_BACKOFF_MS,
    OPENFOAM_RUN_STREAM_POLL_INTERVAL_MS,
    OPENFOAM_RUN_TIMER_INTERVAL_MS,
    OpenFOAMDashboardRunStreamController
} from './openfoam-dashboard-run-stream-controller';
import type { OpenFOAMRunStreamStatusMessage } from './openfoam-dashboard-run-stream-controller';
import { createRunStreamSnapshot } from './openfoam-run-stream';
import type { OpenFOAMRunStreamSnapshot } from './openfoam-run-stream';
import type { OpenFOAMRunHistoryEntry } from './openfoam-dashboard-tabs';

const RUN_STARTED_AT = 1_700_000_000_000;
const RUN_NOW = RUN_STARTED_AT + 65_000;

function streamResult(overrides: Partial<RunFfnStreamEventsResult> = {}): RunFfnStreamEventsResult {
    return {
        success: true,
        jobId: 'job-1',
        status: 'running',
        events: [],
        nextSequence: 0,
        findings: [],
        ...overrides
    };
}

function streamStartResult(overrides: Partial<RunFfnStreamStartResult> = {}): RunFfnStreamStartResult {
    return {
        success: true,
        jobId: 'job-9',
        events: [],
        findings: [],
        ...overrides
    };
}

function cancelResult(overrides: Partial<CancelFfnRunResult> = {}): CancelFfnRunResult {
    return {
        success: true,
        jobId: 'job-1',
        found: true,
        cancelled: true,
        findings: [],
        ...overrides
    };
}

const ACTIVE_STREAM: ActiveFfnStream = { jobId: 'job-7', runId: 'run-7', startedAt: '2024-01-01T00:00:00.000Z' };
const PROJECT_FILE = 'project.nuke-openfoam';

function caseResult(overrides: Partial<RunFfnCaseResult> = {}): RunFfnCaseResult {
    return {
        success: true,
        logTail: '',
        artifacts: [],
        findings: [],
        ...overrides
    };
}

interface HarnessState {
    jobId?: string;
    active: boolean;
    streamCancelling: boolean;
    nextSequence: number;
    pollFailures: number;
    snapshot: OpenFOAMRunStreamSnapshot;
    runHistory: OpenFOAMRunHistoryEntry[];
    entryId?: string;
    runStartedAt?: number;
    runBusy: boolean;
    runResult?: RunFfnCaseResult;
    statusMessage?: OpenFOAMRunStreamStatusMessage;
    now: number;
    disposed: boolean;
    selectedRunId?: string;
    projectFile?: string;
}

function createHarness(fetchImpl?: (request: { jobId: string; after?: number }) => Promise<RunFfnStreamEventsResult>) {
    const state: HarnessState = {
        jobId: 'job-1',
        active: true,
        streamCancelling: false,
        nextSequence: 0,
        pollFailures: 0,
        snapshot: createRunStreamSnapshot(),
        runHistory: [],
        entryId: 'run-1',
        runStartedAt: RUN_STARTED_AT,
        runBusy: true,
        runResult: undefined,
        statusMessage: undefined,
        now: RUN_NOW,
        disposed: false,
        selectedRunId: undefined,
        projectFile: PROJECT_FILE
    };
    const fetchStreamEvents = vi.fn(fetchImpl ?? (() => Promise.resolve(streamResult())));
    const startStreamRun = vi.fn(() => Promise.resolve(streamStartResult()));
    const runBlockingCase = vi.fn(() => Promise.resolve(caseResult({ success: true })));
    const cancelStreamRun = vi.fn(() => Promise.resolve(cancelResult()));
    const reloadSavedRunsOnStartAbort = vi.fn(() => Promise.resolve());
    const notifyRunGate = vi.fn();
    const resetRunSelection = vi.fn();
    const errorMessage = vi.fn((error: unknown) => (error instanceof Error ? error.message : String(error)));
    const setSnapshot = vi.fn((snapshot: OpenFOAMRunStreamSnapshot) => {
        state.snapshot = snapshot;
    });
    const setStatusMessage = vi.fn((message: OpenFOAMRunStreamStatusMessage) => {
        state.statusMessage = message;
    });
    const solverCompletionMessage = vi.fn((keff?: number) =>
        keff === undefined ? 'solver finished.' : `solver finished with k-eff ${keff}.`
    );
    const notifyPollFailure = vi.fn();
    const notifyPollRecovered = vi.fn();
    const reloadSavedRuns = vi.fn();
    const refresh = vi.fn();
    const controller = new OpenFOAMDashboardRunStreamController({
        fetchStreamEvents,
        getJobId: () => state.jobId,
        setJobId: (jobId) => {
            state.jobId = jobId;
        },
        isActive: () => state.active,
        setActive: (active) => {
            state.active = active;
        },
        setStreamCancelling: (cancelling) => {
            state.streamCancelling = cancelling;
        },
        getNextSequence: () => state.nextSequence,
        setNextSequence: (sequence) => {
            state.nextSequence = sequence;
        },
        getPollFailures: () => state.pollFailures,
        setPollFailures: (failures) => {
            state.pollFailures = failures;
        },
        getSnapshot: () => state.snapshot,
        setSnapshot,
        getRunHistory: () => state.runHistory,
        setRunHistory: (history) => {
            state.runHistory = history;
        },
        getEntryId: () => state.entryId,
        setEntryId: (entryId) => {
            state.entryId = entryId;
        },
        getRunStartedAt: () => state.runStartedAt,
        setRunBusy: (busy) => {
            state.runBusy = busy;
        },
        setRunResult: (result) => {
            state.runResult = result;
        },
        startStreamRun,
        runBlockingCase,
        cancelStreamRun,
        reloadSavedRunsOnStartAbort,
        isStreamCancelling: () => state.streamCancelling,
        isRunBusy: () => state.runBusy,
        isDisposed: () => state.disposed,
        getProjectFile: () => state.projectFile,
        errorMessage,
        setRunStartedAt: (startedAt) => {
            state.runStartedAt = startedAt;
        },
        setSelectedRunId: (runId) => {
            state.selectedRunId = runId;
        },
        notifyRunGate,
        resetRunSelection,
        setStatusMessage,
        solverCompletionMessage,
        reloadSavedRuns,
        notifyPollFailure,
        notifyPollRecovered,
        refresh,
        now: () => state.now
    });
    return {
        state,
        controller,
        fetchStreamEvents,
        setSnapshot,
        setStatusMessage,
        solverCompletionMessage,
        notifyPollFailure,
        notifyPollRecovered,
        reloadSavedRuns,
        refresh,
        startStreamRun,
        runBlockingCase,
        cancelStreamRun,
        reloadSavedRunsOnStartAbort,
        notifyRunGate,
        resetRunSelection,
        errorMessage
    };
}

describe('OpenFOAMDashboardRunStreamController', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('polls after the interval with the current job and sequence cursor', async () => {
        const harness = createHarness(() =>
            Promise.resolve(streamResult({ nextSequence: 5, events: [{ type: 'progress', sequence: 5 }] }))
        );
        harness.state.nextSequence = 2;
        harness.controller.schedulePoll();
        await vi.advanceTimersByTimeAsync(OPENFOAM_RUN_STREAM_POLL_INTERVAL_MS - 1);
        expect(harness.fetchStreamEvents).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(harness.fetchStreamEvents).toHaveBeenCalledTimes(1);
        expect(harness.fetchStreamEvents).toHaveBeenCalledWith({ jobId: 'job-1', after: 2 });
        expect(harness.state.snapshot.lastSequence).toBe(5);
        expect(harness.state.nextSequence).toBe(5);
        expect(harness.refresh).toHaveBeenCalledTimes(1);
        expect(harness.state.runResult).toBeUndefined();
        expect(harness.reloadSavedRuns).not.toHaveBeenCalled();
    });

    it('never moves the sequence cursor backwards', async () => {
        const harness = createHarness(() => Promise.resolve(streamResult({ nextSequence: 3 })));
        harness.state.nextSequence = 7;
        await harness.controller.pollOnce();
        expect(harness.state.nextSequence).toBe(7);
    });

    it('reschedules only one pending poll when scheduled twice', async () => {
        const harness = createHarness();
        harness.controller.schedulePoll();
        harness.controller.schedulePoll();
        await vi.advanceTimersByTimeAsync(OPENFOAM_RUN_STREAM_POLL_INTERVAL_MS);
        expect(harness.fetchStreamEvents).toHaveBeenCalledTimes(1);
    });

    it('does not schedule a poll while the stream is inactive', async () => {
        const harness = createHarness();
        harness.state.active = false;
        harness.controller.schedulePoll();
        await vi.advanceTimersByTimeAsync(OPENFOAM_RUN_STREAM_POLL_BACKOFF_MS);
        expect(harness.fetchStreamEvents).not.toHaveBeenCalled();
    });

    it('backs off to the longer delay after repeated failures', async () => {
        const harness = createHarness();
        harness.state.pollFailures = 3;
        harness.controller.schedulePoll();
        await vi.advanceTimersByTimeAsync(OPENFOAM_RUN_STREAM_POLL_INTERVAL_MS);
        expect(harness.fetchStreamEvents).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(OPENFOAM_RUN_STREAM_POLL_BACKOFF_MS - OPENFOAM_RUN_STREAM_POLL_INTERVAL_MS);
        expect(harness.fetchStreamEvents).toHaveBeenCalledTimes(1);
    });

    it('polls at the short delay at the failure threshold', async () => {
        const harness = createHarness();
        harness.state.pollFailures = 2;
        harness.controller.schedulePoll();
        await vi.advanceTimersByTimeAsync(OPENFOAM_RUN_STREAM_POLL_INTERVAL_MS);
        expect(harness.fetchStreamEvents).toHaveBeenCalledTimes(1);
    });

    it('does nothing without a job or while inactive', async () => {
        const harness = createHarness();
        harness.state.jobId = undefined;
        await harness.controller.pollOnce();
        harness.state.jobId = 'job-1';
        harness.state.active = false;
        await harness.controller.pollOnce();
        expect(harness.fetchStreamEvents).not.toHaveBeenCalled();
        expect(harness.state.runResult).toBeUndefined();
        expect(harness.reloadSavedRuns).not.toHaveBeenCalled();
    });

    it('finishes instead of rescheduling on a terminal status', async () => {
        const done = streamResult({ status: 'done', nextSequence: 9 });
        const harness = createHarness(() => Promise.resolve(done));
        harness.state.streamCancelling = true;
        await harness.controller.pollOnce();
        expect(harness.state.active).toBe(false);
        expect(harness.state.streamCancelling).toBe(false);
        expect(harness.state.jobId).toBeUndefined();
        expect(harness.state.runBusy).toBe(false);
        expect(harness.state.runResult).toEqual({ success: true, logTail: '', artifacts: [], findings: [] });
        expect(harness.state.entryId).toBeUndefined();
        expect(harness.state.runHistory).toEqual([
            {
                id: 'run-1',
                status: 'succeeded',
                startedAt: new Date(RUN_STARTED_AT).toISOString(),
                finishedAt: new Date(RUN_NOW).toISOString(),
                logTail: '',
                artifacts: []
            }
        ]);
        expect(harness.state.statusMessage).toEqual({ tone: 'info', text: 'solver finished.' });
        expect(harness.solverCompletionMessage).toHaveBeenCalledWith(undefined);
        expect(harness.reloadSavedRuns).toHaveBeenCalledTimes(1);
        expect(harness.refresh).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(OPENFOAM_RUN_STREAM_POLL_BACKOFF_MS);
        expect(harness.fetchStreamEvents).toHaveBeenCalledTimes(1);
    });

    it('finishes instead of rescheduling on an unsuccessful poll', async () => {
        const failed = streamResult({ success: false, status: 'running' });
        const harness = createHarness(() => Promise.resolve(failed));
        await harness.controller.pollOnce();
        expect(harness.state.runResult).toEqual({
            success: false,
            logTail: '',
            artifacts: [],
            findings: [],
            error: 'The streamed solver run did not complete.'
        });
        expect(harness.state.runHistory[0]?.status).toBe('failed');
        expect(harness.state.runHistory[0]?.error).toBe('The streamed solver run did not complete.');
        expect(harness.state.statusMessage).toEqual({ tone: 'error', text: 'The streamed solver run did not complete.' });
        expect(harness.reloadSavedRuns).toHaveBeenCalledTimes(1);
    });

    it('folds terminal poll events before finishing the run', async () => {
        const terminal = caseResult({ success: true, keff: 1.1, logTail: 'done log', artifacts: ['/out'] });
        const harness = createHarness(() =>
            Promise.resolve(
                streamResult({
                    status: 'done',
                    nextSequence: 2,
                    events: [{ type: 'progress', sequence: 2, keff: 1.1, line: 'final step' }],
                    result: terminal
                })
            )
        );
        await harness.controller.pollOnce();
        expect(harness.state.snapshot.keff).toBe(1.1);
        expect(harness.state.snapshot.logLines).toEqual(['final step']);
        expect(harness.state.nextSequence).toBe(2);
        expect(harness.state.runResult).toBe(terminal);
        expect(harness.state.runHistory[0]).toMatchObject({ status: 'succeeded', logTail: 'done log', artifacts: ['/out'] });
        expect(harness.state.entryId).toBeUndefined();
    });

    it('resets failures and reports recovery after a successful poll', async () => {
        const harness = createHarness(() =>
            Promise.resolve(streamResult({ nextSequence: 4, events: [{ type: 'progress', sequence: 4 }] }))
        );
        harness.state.pollFailures = 2;
        await harness.controller.pollOnce();
        expect(harness.state.pollFailures).toBe(0);
        expect(harness.notifyPollRecovered).toHaveBeenCalledTimes(1);
        expect(harness.setSnapshot.mock.invocationCallOrder[0]).toBeLessThan(harness.notifyPollRecovered.mock.invocationCallOrder[0]);
    });

    it('increments failures, reports, reschedules, and refreshes on a failed poll', async () => {
        const error = new Error('backend gone');
        const harness = createHarness(() => Promise.reject(error));
        await harness.controller.pollOnce();
        expect(harness.state.pollFailures).toBe(1);
        expect(harness.notifyPollFailure).toHaveBeenCalledWith(error);
        expect(harness.refresh).toHaveBeenCalledTimes(1);
        expect(harness.state.runResult).toBeUndefined();
        expect(harness.reloadSavedRuns).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(OPENFOAM_RUN_STREAM_POLL_INTERVAL_MS);
        expect(harness.fetchStreamEvents).toHaveBeenCalledTimes(2);
        expect(harness.state.pollFailures).toBe(2);
    });

    it('ignores a failed poll for a job that is no longer attached', async () => {
        const harness = createHarness(() => {
            harness.state.jobId = 'job-2';
            return Promise.reject(new Error('stale'));
        });
        await harness.controller.pollOnce();
        expect(harness.state.pollFailures).toBe(0);
        expect(harness.notifyPollFailure).not.toHaveBeenCalled();
        expect(harness.refresh).not.toHaveBeenCalled();
        expect(harness.state.runResult).toBeUndefined();
    });

    it('ignores a successful poll for a job that is no longer attached', async () => {
        const harness = createHarness(() => {
            harness.state.jobId = 'job-2';
            return Promise.resolve(
                streamResult({
                    status: 'done',
                    events: [{ type: 'progress', sequence: 3, keff: 9, line: 'stale' }],
                    result: caseResult({ keff: 9 })
                })
            );
        });
        await harness.controller.pollOnce();
        expect(harness.state.jobId).toBe('job-2');
        expect(harness.state.active).toBe(true);
        expect(harness.state.runBusy).toBe(true);
        expect(harness.state.snapshot).toEqual(createRunStreamSnapshot());
        expect(harness.setSnapshot).not.toHaveBeenCalled();
        expect(harness.state.runHistory).toEqual([]);
        expect(harness.state.runResult).toBeUndefined();
        expect(harness.state.statusMessage).toBeUndefined();
        expect(harness.reloadSavedRuns).not.toHaveBeenCalled();
        expect(harness.refresh).not.toHaveBeenCalled();
    });

    it('ticks the run timer every second and stops cleanly', async () => {
        const harness = createHarness();
        harness.controller.startRunTimer();
        await vi.advanceTimersByTimeAsync(OPENFOAM_RUN_TIMER_INTERVAL_MS * 2);
        expect(harness.refresh).toHaveBeenCalledTimes(2);
        harness.controller.stopRunTimer();
        await vi.advanceTimersByTimeAsync(OPENFOAM_RUN_TIMER_INTERVAL_MS * 3);
        expect(harness.refresh).toHaveBeenCalledTimes(2);
    });

    it('replaces the run timer instead of stacking intervals', async () => {
        const harness = createHarness();
        harness.controller.startRunTimer();
        harness.controller.startRunTimer();
        await vi.advanceTimersByTimeAsync(OPENFOAM_RUN_TIMER_INTERVAL_MS);
        expect(harness.refresh).toHaveBeenCalledTimes(1);
    });

    it('clears both timers on dispose', async () => {
        const harness = createHarness();
        harness.controller.startRunTimer();
        harness.controller.schedulePoll();
        harness.controller.dispose();
        await vi.advanceTimersByTimeAsync(OPENFOAM_RUN_TIMER_INTERVAL_MS * 5);
        expect(harness.fetchStreamEvents).not.toHaveBeenCalled();
        expect(harness.refresh).not.toHaveBeenCalled();
    });

    it('stopping polling prevents the scheduled poll', async () => {
        const harness = createHarness();
        harness.controller.schedulePoll();
        harness.controller.stopPolling();
        await vi.advanceTimersByTimeAsync(OPENFOAM_RUN_STREAM_POLL_BACKOFF_MS);
        expect(harness.fetchStreamEvents).not.toHaveBeenCalled();
    });

    it('folds stream events into the snapshot and the running history row', () => {
        const harness = createHarness();
        harness.controller.applyStreamEvents([
            { type: 'progress', sequence: 3, keff: 1.02, power: 250, line: 'step 1' },
            { type: 'log', sequence: 4, line: 'step 2' }
        ]);
        expect(harness.state.snapshot.keff).toBe(1.02);
        expect(harness.state.snapshot.power).toBe(250);
        expect(harness.state.snapshot.lastSequence).toBe(4);
        expect(harness.state.snapshot.logLines).toEqual(['step 1', 'step 2']);
        expect(harness.state.nextSequence).toBe(4);
        expect(harness.state.runHistory).toEqual([
            {
                id: 'run-1',
                status: 'running',
                startedAt: new Date(RUN_STARTED_AT).toISOString(),
                keff: 1.02,
                power: 250,
                logTail: 'step 1\nstep 2',
                artifacts: []
            }
        ]);
        expect(harness.state.entryId).toBe('run-1');
    });

    it('does nothing for missing or empty event batches', () => {
        const harness = createHarness();
        const before = harness.state.snapshot;
        harness.controller.applyStreamEvents(undefined);
        harness.controller.applyStreamEvents([]);
        expect(harness.state.snapshot).toBe(before);
        expect(harness.setSnapshot).not.toHaveBeenCalled();
        expect(harness.state.runHistory).toEqual([]);
    });

    it('still folds events without a history row and never rewinds the cursor', () => {
        const harness = createHarness();
        harness.state.entryId = undefined;
        harness.state.nextSequence = 10;
        harness.controller.applyStreamEvents([{ type: 'progress', sequence: 2, keff: 1, line: 'tick' }]);
        expect(harness.state.snapshot.lastSequence).toBe(2);
        expect(harness.state.nextSequence).toBe(10);
        expect(harness.state.runHistory).toEqual([]);
    });

    it('syncs the running row from the snapshot, omitting absent values', () => {
        const harness = createHarness();
        harness.state.snapshot = { ...createRunStreamSnapshot(), power: 42, logLines: ['only power'] };
        harness.controller.syncRunningHistory();
        expect(harness.state.runHistory).toEqual([
            {
                id: 'run-1',
                status: 'running',
                startedAt: new Date(RUN_STARTED_AT).toISOString(),
                power: 42,
                logTail: 'only power',
                artifacts: []
            }
        ]);
        harness.state.entryId = undefined;
        harness.controller.syncRunningHistory();
        expect(harness.state.runHistory).toHaveLength(1);
    });

    it('falls back to the injected clock for the history start time', () => {
        const harness = createHarness();
        harness.state.runStartedAt = undefined;
        harness.controller.syncRunningHistory();
        expect(harness.state.runHistory[0]?.startedAt).toBe(new Date(RUN_NOW).toISOString());
    });

    it('builds a successful synthetic result from the folded snapshot', () => {
        const harness = createHarness();
        harness.state.snapshot = { ...createRunStreamSnapshot(), keff: 1.03, power: 99, logLines: ['a', 'b'] };
        const findings = [{ severity: 'info' as const, code: 'x', message: 'note' }];
        const synthetic = harness.controller.syntheticRunResult(streamResult({ status: 'done', findings }), 'job-1');
        expect(synthetic).toEqual({ success: true, keff: 1.03, power: 99, logTail: 'a\nb', artifacts: [], findings });
        expect('error' in synthetic).toBe(false);
    });

    it('builds synthetic results for cancelled, unknown, and failed jobs', () => {
        const harness = createHarness();
        harness.state.snapshot = { ...createRunStreamSnapshot(), keff: 1.01, logLines: ['partial'] };
        expect(harness.controller.syntheticRunResult(streamResult({ status: 'cancelled' }), 'job-1')).toMatchObject({
            success: false,
            keff: 1.01,
            logTail: 'partial',
            error: 'The solver run was cancelled.'
        });
        expect(harness.controller.syntheticRunResult(streamResult({ status: 'unknown', jobId: 'job-9' }), 'job-9')).toMatchObject({
            success: false,
            error: 'The streamed job job-9 is no longer known.'
        });
        expect(harness.controller.syntheticRunResult(streamResult({ status: 'error', error: 'boom' }), 'job-1')).toMatchObject({
            success: false,
            error: 'boom'
        });
        expect(harness.controller.syntheticRunResult(streamResult({ status: 'error' }), 'job-1')).toMatchObject({
            success: false,
            error: 'The streamed solver run did not complete.'
        });
    });

    it('keeps artifacts carried on an embedded result when synthesizing', () => {
        const harness = createHarness();
        const synthetic = harness.controller.syntheticRunResult(
            streamResult({ status: 'done', result: caseResult({ artifacts: ['/embedded'] }) }),
            'job-1'
        );
        expect(synthetic.artifacts).toEqual(['/embedded']);
    });

    it('records the terminal history row and clears the open entry', () => {
        const harness = createHarness();
        harness.controller.finishRunHistory('succeeded', caseResult({ keff: 1.01, power: 10, logTail: 'tail', artifacts: ['a'] }), 'eek');
        expect(harness.state.runHistory).toEqual([
            {
                id: 'run-1',
                status: 'succeeded',
                startedAt: new Date(RUN_STARTED_AT).toISOString(),
                finishedAt: new Date(RUN_NOW).toISOString(),
                keff: 1.01,
                power: 10,
                logTail: 'tail',
                artifacts: ['a'],
                error: 'eek'
            }
        ]);
        expect(harness.state.entryId).toBeUndefined();
    });

    it('falls back to the snapshot log and omits an absent error when finishing history', () => {
        const harness = createHarness();
        harness.state.runStartedAt = undefined;
        harness.state.snapshot = { ...createRunStreamSnapshot(), logLines: ['snap'] };
        harness.controller.finishRunHistory('failed', caseResult({ success: false, logTail: '' }));
        expect(harness.state.runHistory[0]).toEqual({
            id: 'run-1',
            status: 'failed',
            startedAt: new Date(RUN_NOW).toISOString(),
            finishedAt: new Date(RUN_NOW).toISOString(),
            logTail: 'snap',
            artifacts: []
        });
        expect('error' in (harness.state.runHistory[0] ?? {})).toBe(false);
    });

    it('does nothing when finishing history without an open entry', () => {
        const harness = createHarness();
        harness.state.entryId = undefined;
        harness.controller.finishRunHistory('failed', caseResult({ success: false, error: 'x' }), 'x');
        expect(harness.state.runHistory).toEqual([]);
        expect(harness.state.entryId).toBeUndefined();
    });

    it('finishes a successful run with the backend result and reloads saved runs', () => {
        const harness = createHarness();
        harness.state.streamCancelling = true;
        const terminal = caseResult({ success: true, keff: 1.05, power: 100, logTail: 'done log', artifacts: ['/out'] });
        harness.controller.finishRunStream(streamResult({ status: 'done', result: terminal }), 'job-1');
        expect(harness.state.runResult).toBe(terminal);
        expect(harness.solverCompletionMessage).toHaveBeenCalledWith(1.05);
        expect(harness.state.statusMessage).toEqual({ tone: 'info', text: 'solver finished with k-eff 1.05.' });
        expect(harness.state.runHistory[0]).toMatchObject({
            status: 'succeeded',
            keff: 1.05,
            power: 100,
            logTail: 'done log',
            artifacts: ['/out']
        });
        expect(harness.state.active).toBe(false);
        expect(harness.state.streamCancelling).toBe(false);
        expect(harness.state.jobId).toBeUndefined();
        expect(harness.state.runBusy).toBe(false);
        expect(harness.state.entryId).toBeUndefined();
        expect(harness.reloadSavedRuns).toHaveBeenCalledTimes(1);
        expect(harness.refresh).toHaveBeenCalledTimes(1);
        expect(harness.setStatusMessage.mock.invocationCallOrder[0]).toBeLessThan(harness.reloadSavedRuns.mock.invocationCallOrder[0]);
        expect(harness.reloadSavedRuns.mock.invocationCallOrder[0]).toBeLessThan(harness.refresh.mock.invocationCallOrder[0]);
    });

    it('marks a done run with an unsuccessful result as failed', () => {
        const harness = createHarness();
        const terminal = caseResult({ success: false, logTail: 'bad', error: 'solver blew up' });
        harness.controller.finishRunStream(streamResult({ status: 'done', result: terminal }), 'job-1');
        expect(harness.state.runHistory[0]?.status).toBe('failed');
        expect(harness.state.runHistory[0]?.error).toBe('solver blew up');
        expect(harness.state.statusMessage).toEqual({ tone: 'error', text: 'solver blew up' });
        expect(harness.solverCompletionMessage).not.toHaveBeenCalled();
    });

    it('falls back to the poll error when a failed terminal result has none', () => {
        const harness = createHarness();
        const terminal = caseResult({ success: false, logTail: 'bad' });
        harness.controller.finishRunStream(streamResult({ status: 'done', result: terminal, error: 'poll error' }), 'job-1');
        expect(harness.state.runHistory[0]?.error).toBe('poll error');
        expect(harness.state.statusMessage).toEqual({ tone: 'error', text: 'poll error' });
    });

    it('finishes a cancelled run as cancelled even with a successful embedded result', () => {
        const harness = createHarness();
        const terminal = caseResult({ success: true, keff: 1.02, logTail: 'partial' });
        harness.controller.finishRunStream(streamResult({ status: 'cancelled', result: terminal }), 'job-1');
        expect(harness.state.runResult).toBe(terminal);
        expect(harness.state.runHistory[0]?.status).toBe('cancelled');
        expect('error' in (harness.state.runHistory[0] ?? {})).toBe(false);
        expect(harness.state.statusMessage).toEqual({ tone: 'info', text: 'The solver run was cancelled.' });
        expect(harness.solverCompletionMessage).not.toHaveBeenCalled();
    });

    it('synthesizes a cancelled result when the backend omits one', () => {
        const harness = createHarness();
        harness.state.snapshot = { ...createRunStreamSnapshot(), keff: 0.99, power: 7, logLines: ['half'] };
        harness.controller.finishRunStream(streamResult({ status: 'cancelled' }), 'job-1');
        expect(harness.state.runResult).toEqual({
            success: false,
            keff: 0.99,
            power: 7,
            logTail: 'half',
            artifacts: [],
            findings: [],
            error: 'The solver run was cancelled.'
        });
        expect(harness.state.runHistory[0]).toMatchObject({ status: 'cancelled', error: 'The solver run was cancelled.' });
        expect(harness.state.statusMessage).toEqual({ tone: 'info', text: 'The solver run was cancelled.' });
    });

    it('reports the unknown-job and default failure messages on finish', () => {
        const unknown = createHarness();
        unknown.controller.finishRunStream(streamResult({ status: 'unknown' }), 'job-7');
        expect(unknown.state.runResult?.error).toBe('The streamed job job-7 is no longer known.');
        expect(unknown.state.runHistory[0]?.status).toBe('failed');
        expect(unknown.state.statusMessage).toEqual({ tone: 'error', text: 'The streamed job job-7 is no longer known.' });

        const errored = createHarness();
        errored.controller.finishRunStream(streamResult({ status: 'error' }), 'job-1');
        expect(errored.state.runResult?.error).toBe('The streamed solver run did not complete.');
        expect(errored.state.statusMessage).toEqual({ tone: 'error', text: 'The streamed solver run did not complete.' });
    });

    it('stops both timers when finishing a run', async () => {
        const harness = createHarness();
        harness.controller.startRunTimer();
        harness.controller.schedulePoll();
        harness.controller.finishRunStream(streamResult({ status: 'done', result: caseResult({}) }), 'job-1');
        await vi.advanceTimersByTimeAsync(OPENFOAM_RUN_TIMER_INTERVAL_MS * 5);
        expect(harness.fetchStreamEvents).not.toHaveBeenCalled();
        expect(harness.refresh).toHaveBeenCalledTimes(1);
    });

    it('still publishes the result and reloads saved runs without an open history entry', () => {
        const harness = createHarness();
        harness.state.entryId = undefined;
        const terminal = caseResult({ success: true, keff: 1.04 });
        harness.controller.finishRunStream(streamResult({ status: 'done', result: terminal }), 'job-1');
        expect(harness.state.runResult).toBe(terminal);
        expect(harness.state.runHistory).toEqual([]);
        expect(harness.state.statusMessage).toEqual({ tone: 'info', text: 'solver finished with k-eff 1.04.' });
        expect(harness.reloadSavedRuns).toHaveBeenCalledTimes(1);
        expect(harness.refresh).toHaveBeenCalledTimes(1);
    });

    it('begins a run by resetting stream state and opening the running history row', async () => {
        const harness = createHarness();
        harness.state.snapshot = { ...createRunStreamSnapshot(), keff: 9, logLines: ['stale'] };
        harness.state.nextSequence = 9;
        harness.state.pollFailures = 3;
        harness.state.streamCancelling = true;
        harness.state.runResult = caseResult({ keff: 1 });
        harness.state.entryId = 'run-old';
        harness.state.selectedRunId = 'run-old';
        harness.state.jobId = 'job-old';
        const entryId = harness.controller.beginRun('OpenFOAM');
        expect(entryId).toBe(`run-${RUN_NOW}`);
        expect(harness.state.runStartedAt).toBe(RUN_NOW);
        expect(harness.state.entryId).toBe(entryId);
        expect(harness.state.selectedRunId).toBe(entryId);
        expect(harness.state.runBusy).toBe(true);
        expect(harness.state.runResult).toBeUndefined();
        expect(harness.state.snapshot).toEqual(createRunStreamSnapshot());
        expect(harness.state.nextSequence).toBe(0);
        expect(harness.state.pollFailures).toBe(0);
        expect(harness.state.streamCancelling).toBe(false);
        expect(harness.state.active).toBe(false);
        expect(harness.state.jobId).toBeUndefined();
        expect(harness.state.runHistory).toEqual([
            { id: entryId, status: 'running', startedAt: new Date(RUN_NOW).toISOString(), logTail: '', artifacts: [] }
        ]);
        expect(harness.state.statusMessage).toEqual({ tone: 'info', text: 'Starting streamed OpenFOAM run…' });
        expect(harness.notifyRunGate).toHaveBeenCalledWith('Wait for the current operation.');
        expect(harness.resetRunSelection).toHaveBeenCalledTimes(1);
        expect(harness.notifyRunGate.mock.invocationCallOrder[0]).toBeLessThan(harness.resetRunSelection.mock.invocationCallOrder[0]);
        expect(harness.resetRunSelection.mock.invocationCallOrder[0]).toBeLessThan(harness.refresh.mock.invocationCallOrder[0]);
        expect(harness.refresh).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(OPENFOAM_RUN_TIMER_INTERVAL_MS);
        expect(harness.refresh).toHaveBeenCalledTimes(2);
    });

    it('attaches a successfully started stream job and schedules polling', async () => {
        const harness = createHarness();
        harness.state.jobId = undefined;
        harness.state.active = false;
        const request = { projectFile: PROJECT_FILE };
        harness.startStreamRun.mockResolvedValue(
            streamStartResult({ events: [{ type: 'progress', sequence: 1, keff: 1.0, line: 'started' }] })
        );
        await harness.controller.startRunStream({ request, solver: 'OpenFOAM', entryId: 'run-1', projectFile: PROJECT_FILE });
        expect(harness.startStreamRun).toHaveBeenCalledWith(request);
        expect(harness.state.jobId).toBe('job-9');
        expect(harness.state.active).toBe(true);
        expect(harness.state.snapshot.keff).toBe(1.0);
        expect(harness.state.snapshot.logLines).toEqual(['started']);
        expect(harness.state.nextSequence).toBe(1);
        expect(harness.state.runBusy).toBe(true);
        expect(harness.state.statusMessage).toEqual({
            tone: 'info',
            text: 'OpenFOAM is running. Live progress and the log update while it runs.'
        });
        expect(harness.runBlockingCase).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(OPENFOAM_RUN_STREAM_POLL_INTERVAL_MS);
        expect(harness.fetchStreamEvents).toHaveBeenCalledTimes(1);
        expect(harness.fetchStreamEvents).toHaveBeenCalledWith({ jobId: 'job-9', after: 1 });
    });

    it('aborts a thrown stream start with the lost-connection reason and an awaited reload', async () => {
        const harness = createHarness();
        harness.state.jobId = undefined;
        harness.state.active = false;
        harness.state.selectedRunId = 'run-1';
        harness.state.runHistory = [
            { id: 'run-1', status: 'running', startedAt: new Date(RUN_STARTED_AT).toISOString(), logTail: '', artifacts: [] }
        ];
        harness.startStreamRun.mockRejectedValue(new Error('socket closed'));
        harness.controller.startRunTimer();
        await harness.controller.startRunStream({
            request: { projectFile: PROJECT_FILE },
            solver: 'OpenFOAM',
            entryId: 'run-1',
            projectFile: PROJECT_FILE
        });
        expect(harness.state.runBusy).toBe(false);
        expect(harness.state.runHistory).toEqual([]);
        expect(harness.state.selectedRunId).toBeUndefined();
        expect(harness.state.entryId).toBeUndefined();
        expect(harness.state.jobId).toBeUndefined();
        expect(harness.state.statusMessage).toEqual({
            tone: 'error',
            text: 'OpenFOAM Studio lost the connection while starting the solver.'
        });
        expect(harness.runBlockingCase).not.toHaveBeenCalled();
        expect(harness.reloadSavedRunsOnStartAbort).toHaveBeenCalledTimes(1);
        expect(harness.reloadSavedRunsOnStartAbort.mock.invocationCallOrder[0]).toBeLessThan(harness.refresh.mock.invocationCallOrder[0]);
        expect(harness.refresh).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(OPENFOAM_RUN_TIMER_INTERVAL_MS * 3);
        expect(harness.refresh).toHaveBeenCalledTimes(1);
        expect(harness.fetchStreamEvents).not.toHaveBeenCalled();
    });

    it('aborts a stream start refused for an already-active stream', async () => {
        const harness = createHarness();
        harness.state.jobId = undefined;
        harness.state.active = false;
        harness.startStreamRun.mockResolvedValue(
            streamStartResult({
                success: false,
                jobId: undefined,
                error: 'Another run is already streaming.',
                findings: [{ severity: 'error', code: 'openfoam.active-stream', message: 'already streaming' }]
            })
        );
        await harness.controller.startRunStream({
            request: { projectFile: PROJECT_FILE },
            solver: 'OpenFOAM',
            entryId: 'run-1',
            projectFile: PROJECT_FILE
        });
        expect(harness.state.runBusy).toBe(false);
        expect(harness.state.entryId).toBeUndefined();
        expect(harness.state.statusMessage).toEqual({ tone: 'error', text: 'Another run is already streaming.' });
        expect(harness.runBlockingCase).not.toHaveBeenCalled();
        expect(harness.reloadSavedRunsOnStartAbort).toHaveBeenCalledTimes(1);
    });

    it('falls back to the blocking run after an ordinary stream-start failure', async () => {
        const harness = createHarness();
        harness.state.jobId = undefined;
        harness.state.active = false;
        const request = { projectFile: PROJECT_FILE };
        const blocking = caseResult({ success: true, keff: 1.07, logTail: 'blocking done', artifacts: ['/out'] });
        harness.startStreamRun.mockResolvedValue(
            streamStartResult({ success: false, jobId: undefined, error: 'Streaming unavailable.', findings: [] })
        );
        harness.runBlockingCase.mockResolvedValue(blocking);
        await harness.controller.startRunStream({ request, solver: 'OpenFOAM', entryId: 'run-1', projectFile: PROJECT_FILE });
        expect(harness.runBlockingCase).toHaveBeenCalledWith(request);
        expect(harness.setStatusMessage.mock.calls.map(([message]) => message.text)).toEqual([
            'Streaming unavailable. Falling back to the blocking solver run; live progress is not available.',
            'solver finished with k-eff 1.07.'
        ]);
        expect(harness.state.runResult).toBe(blocking);
        expect(harness.state.runHistory[0]).toMatchObject({ status: 'succeeded', logTail: 'blocking done', artifacts: ['/out'] });
        expect(harness.state.entryId).toBeUndefined();
        expect(harness.state.runBusy).toBe(false);
        expect(harness.state.active).toBe(false);
        expect(harness.reloadSavedRuns).toHaveBeenCalledTimes(1);
        expect(harness.reloadSavedRunsOnStartAbort).not.toHaveBeenCalled();
        expect(harness.refresh).toHaveBeenCalledTimes(2);
    });

    it('drops a stream start that resolves after dispose', async () => {
        const harness = createHarness();
        harness.state.jobId = undefined;
        harness.state.active = false;
        let resolveStart: (start: RunFfnStreamStartResult) => void = () => undefined;
        harness.startStreamRun.mockImplementation(
            () =>
                new Promise<RunFfnStreamStartResult>((resolve) => {
                    resolveStart = resolve;
                })
        );
        harness.controller.startRunTimer();
        const pending = harness.controller.startRunStream({
            request: { projectFile: PROJECT_FILE },
            solver: 'OpenFOAM',
            entryId: 'run-1',
            projectFile: PROJECT_FILE
        });
        harness.state.disposed = true;
        harness.controller.dispose();
        resolveStart(streamStartResult({ events: [{ type: 'progress', sequence: 1, keff: 5, line: 'late' }] }));
        await pending;
        expect(harness.state.jobId).toBeUndefined();
        expect(harness.state.active).toBe(false);
        expect(harness.state.snapshot).toEqual(createRunStreamSnapshot());
        expect(harness.state.runResult).toBeUndefined();
        expect(harness.state.statusMessage).toBeUndefined();
        expect(harness.runBlockingCase).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(OPENFOAM_RUN_TIMER_INTERVAL_MS * 3);
        expect(harness.fetchStreamEvents).not.toHaveBeenCalled();
        expect(harness.refresh).not.toHaveBeenCalled();
    });

    it('drops a stream start for a superseded history entry or a changed project', async () => {
        const superseded = createHarness();
        superseded.state.jobId = undefined;
        superseded.state.active = false;
        superseded.startStreamRun.mockImplementation(() => {
            superseded.state.entryId = 'run-2';
            return Promise.resolve(streamStartResult());
        });
        await superseded.controller.startRunStream({
            request: { projectFile: PROJECT_FILE },
            solver: 'OpenFOAM',
            entryId: 'run-1',
            projectFile: PROJECT_FILE
        });
        expect(superseded.state.jobId).toBeUndefined();
        expect(superseded.state.active).toBe(false);
        expect(superseded.state.statusMessage).toBeUndefined();
        expect(superseded.runBlockingCase).not.toHaveBeenCalled();
        expect(superseded.reloadSavedRunsOnStartAbort).not.toHaveBeenCalled();

        const changedProject = createHarness();
        changedProject.state.jobId = undefined;
        changedProject.state.active = false;
        changedProject.startStreamRun.mockImplementation(() => {
            changedProject.state.projectFile = 'other.nuke-openfoam';
            return Promise.resolve(streamStartResult());
        });
        await changedProject.controller.startRunStream({
            request: { projectFile: PROJECT_FILE },
            solver: 'OpenFOAM',
            entryId: 'run-1',
            projectFile: PROJECT_FILE
        });
        expect(changedProject.state.jobId).toBeUndefined();
        expect(changedProject.state.active).toBe(false);
        expect(changedProject.state.statusMessage).toBeUndefined();
    });

    it('records a failed result when the blocking fallback throws', async () => {
        const harness = createHarness();
        const failure = new Error('bridge died');
        harness.runBlockingCase.mockRejectedValue(failure);
        await harness.controller.runBlockingFallback({ projectFile: PROJECT_FILE }, 'run-1', 'Streaming unavailable.');
        expect(harness.errorMessage).toHaveBeenCalledWith(failure);
        expect(harness.state.runResult).toEqual({
            success: false,
            logTail: '',
            artifacts: [],
            findings: [],
            error: 'Solver run failed: bridge died'
        });
        expect(harness.state.runHistory[0]).toMatchObject({ status: 'failed', error: 'Solver run failed: bridge died' });
        expect(harness.state.statusMessage).toEqual({ tone: 'error', text: 'Solver run failed: bridge died' });
        expect(harness.state.entryId).toBeUndefined();
        expect(harness.state.runBusy).toBe(false);
        expect(harness.reloadSavedRuns).toHaveBeenCalledTimes(1);
    });

    it('drops a blocking result for a superseded entry and skips the finally cleanup', async () => {
        const harness = createHarness();
        harness.runBlockingCase.mockImplementation(() => {
            harness.state.entryId = 'run-2';
            return Promise.resolve(caseResult({ success: true }));
        });
        await harness.controller.runBlockingFallback({ projectFile: PROJECT_FILE }, 'run-1', 'Note.');
        expect(harness.state.runResult).toBeUndefined();
        expect(harness.state.runHistory).toEqual([]);
        expect(harness.state.statusMessage).toEqual({
            tone: 'info',
            text: 'Note. Falling back to the blocking solver run; live progress is not available.'
        });
        expect(harness.state.runBusy).toBe(true);
        expect(harness.reloadSavedRuns).not.toHaveBeenCalled();
        expect(harness.refresh).toHaveBeenCalledTimes(1);
    });

    it('applies a blocking result but skips cleanup when the project changed', async () => {
        const harness = createHarness();
        harness.runBlockingCase.mockImplementation(() => {
            harness.state.projectFile = 'other.nuke-openfoam';
            return Promise.resolve(caseResult({ success: true, keff: 1.02 }));
        });
        await harness.controller.runBlockingFallback({ projectFile: PROJECT_FILE }, 'run-1', 'Note.');
        expect(harness.state.runResult).toMatchObject({ success: true, keff: 1.02 });
        expect(harness.state.runHistory[0]?.status).toBe('succeeded');
        expect(harness.state.runBusy).toBe(true);
        expect(harness.reloadSavedRuns).not.toHaveBeenCalled();
    });

    it('does not cancel without a job or while a cancellation is already in flight', async () => {
        const harness = createHarness();
        harness.state.jobId = undefined;
        await harness.controller.cancelRunStream();
        expect(harness.cancelStreamRun).not.toHaveBeenCalled();
        expect(harness.state.statusMessage).toBeUndefined();
        expect(harness.refresh).not.toHaveBeenCalled();

        harness.state.jobId = 'job-1';
        harness.state.streamCancelling = true;
        await harness.controller.cancelRunStream();
        expect(harness.cancelStreamRun).not.toHaveBeenCalled();
        expect(harness.state.statusMessage).toBeUndefined();
        expect(harness.refresh).not.toHaveBeenCalled();
    });

    it('reports a requested cancellation and keeps cancelling until polling finishes', async () => {
        const harness = createHarness();
        await harness.controller.cancelRunStream();
        expect(harness.cancelStreamRun).toHaveBeenCalledWith({ jobId: 'job-1' });
        expect(harness.state.streamCancelling).toBe(true);
        expect(harness.setStatusMessage.mock.calls.map(([message]) => message.text)).toEqual([
            'Cancelling the solver run…',
            'Cancel requested; waiting for the solver to stop.'
        ]);
        expect(harness.state.statusMessage).toEqual({ tone: 'info', text: 'Cancel requested; waiting for the solver to stop.' });
        expect(harness.refresh).toHaveBeenCalledTimes(2);
    });

    it('clears cancelling and reports the backend error when cancellation is refused', async () => {
        const harness = createHarness();
        harness.cancelStreamRun.mockResolvedValue(
            cancelResult({ success: false, found: false, cancelled: false, error: 'Job job-1 is gone.' })
        );
        await harness.controller.cancelRunStream();
        expect(harness.state.streamCancelling).toBe(false);
        expect(harness.state.statusMessage).toEqual({ tone: 'error', text: 'Job job-1 is gone.' });
        expect(harness.refresh).toHaveBeenCalledTimes(2);

        const fallback = createHarness();
        fallback.cancelStreamRun.mockResolvedValue(cancelResult({ success: false, cancelled: false, error: undefined }));
        await fallback.controller.cancelRunStream();
        expect(fallback.state.streamCancelling).toBe(false);
        expect(fallback.state.statusMessage).toEqual({ tone: 'error', text: 'The solver run could not be cancelled.' });
    });

    it('clears cancelling and reports the formatted error when cancellation throws', async () => {
        const harness = createHarness();
        const failure = new Error('backend gone');
        harness.cancelStreamRun.mockRejectedValue(failure);
        await harness.controller.cancelRunStream();
        expect(harness.errorMessage).toHaveBeenCalledWith(failure);
        expect(harness.state.streamCancelling).toBe(false);
        expect(harness.state.statusMessage).toEqual({ tone: 'error', text: 'Cancel failed: backend gone' });
        expect(harness.refresh).toHaveBeenCalledTimes(2);
    });

    it('reattaches a running saved stream and schedules polling', async () => {
        const harness = createHarness();
        harness.state.jobId = undefined;
        harness.state.active = false;
        harness.state.runBusy = false;
        harness.state.entryId = undefined;
        harness.state.runResult = caseResult({ keff: 1 });
        harness.state.snapshot = { ...createRunStreamSnapshot(), keff: 9, logLines: ['stale'] };
        harness.state.nextSequence = 5;
        harness.state.pollFailures = 2;
        const attached = harness.controller.attachActiveStream(ACTIVE_STREAM, PROJECT_FILE);
        expect(attached).toBe(true);
        expect(harness.state.runBusy).toBe(true);
        expect(harness.state.runResult).toBeUndefined();
        expect(harness.state.jobId).toBe('job-7');
        expect(harness.state.entryId).toBe('run-7');
        expect(harness.state.snapshot).toEqual(createRunStreamSnapshot());
        expect(harness.state.nextSequence).toBe(0);
        expect(harness.state.pollFailures).toBe(0);
        expect(harness.state.active).toBe(true);
        expect(harness.state.runStartedAt).toBe(Date.parse(ACTIVE_STREAM.startedAt));
        expect(harness.state.runHistory).toEqual([
            { id: 'run-7', startedAt: ACTIVE_STREAM.startedAt, status: 'running', logTail: '', artifacts: [] }
        ]);
        expect(harness.state.selectedRunId).toBe('run-7');
        expect(harness.state.statusMessage).toEqual({ tone: 'info', text: 'Reconnected to the running OpenFOAM solver.' });
        await vi.advanceTimersByTimeAsync(OPENFOAM_RUN_STREAM_POLL_INTERVAL_MS);
        expect(harness.fetchStreamEvents).toHaveBeenCalledWith({ jobId: 'job-7', after: 0 });
    });

    it('does not attach a stream for a busy or active run, or a stale project', () => {
        const busy = createHarness();
        busy.state.jobId = undefined;
        busy.state.active = false;
        expect(busy.controller.attachActiveStream(ACTIVE_STREAM, PROJECT_FILE)).toBe(false);
        expect(busy.state.jobId).toBeUndefined();
        expect(busy.state.entryId).toBe('run-1');
        expect(busy.state.runHistory).toEqual([]);
        expect(busy.state.statusMessage).toBeUndefined();

        const active = createHarness();
        active.state.runBusy = false;
        expect(active.controller.attachActiveStream(ACTIVE_STREAM, PROJECT_FILE)).toBe(false);
        expect(active.state.jobId).toBe('job-1');
        expect(active.state.entryId).toBe('run-1');

        const staleProject = createHarness();
        staleProject.state.jobId = undefined;
        staleProject.state.active = false;
        staleProject.state.runBusy = false;
        staleProject.state.projectFile = 'other.nuke-openfoam';
        expect(staleProject.controller.attachActiveStream(ACTIVE_STREAM, PROJECT_FILE)).toBe(false);
        expect(staleProject.state.jobId).toBeUndefined();
        expect(staleProject.state.statusMessage).toBeUndefined();
        expect(staleProject.state.runHistory).toEqual([]);

        const absent = createHarness();
        absent.state.runBusy = false;
        absent.state.active = false;
        expect(absent.controller.attachActiveStream(undefined, PROJECT_FILE)).toBe(false);
        expect(absent.state.jobId).toBe('job-1');
        expect(absent.state.statusMessage).toBeUndefined();
    });
});
