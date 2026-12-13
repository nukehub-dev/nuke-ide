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
import type { RunFfnCaseResult, RunFfnStreamEventsResult } from '../../common/openfoam-studio-protocol';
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
        now: RUN_NOW
    };
    const fetchStreamEvents = vi.fn(fetchImpl ?? (() => Promise.resolve(streamResult())));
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
        refresh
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
});
