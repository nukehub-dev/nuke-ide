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
import type { RunFfnStreamEventsResult } from '../../common/openfoam-studio-protocol';
import {
    OPENFOAM_RUN_STREAM_POLL_BACKOFF_MS,
    OPENFOAM_RUN_STREAM_POLL_INTERVAL_MS,
    OPENFOAM_RUN_TIMER_INTERVAL_MS,
    OpenFOAMDashboardRunStreamController
} from './openfoam-dashboard-run-stream-controller';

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

interface HarnessState {
    jobId?: string;
    active: boolean;
    nextSequence: number;
    pollFailures: number;
}

function createHarness(fetchImpl?: (request: { jobId: string; after?: number }) => Promise<RunFfnStreamEventsResult>) {
    const state: HarnessState = { jobId: 'job-1', active: true, nextSequence: 0, pollFailures: 0 };
    const fetchStreamEvents = vi.fn(fetchImpl ?? (() => Promise.resolve(streamResult())));
    const applyStreamEvents = vi.fn();
    const notifyPollFailure = vi.fn();
    const notifyPollRecovered = vi.fn();
    const finishRunStream = vi.fn();
    const refresh = vi.fn();
    const controller = new OpenFOAMDashboardRunStreamController({
        fetchStreamEvents,
        getJobId: () => state.jobId,
        isActive: () => state.active,
        getNextSequence: () => state.nextSequence,
        setNextSequence: (sequence) => {
            state.nextSequence = sequence;
        },
        getPollFailures: () => state.pollFailures,
        setPollFailures: (failures) => {
            state.pollFailures = failures;
        },
        applyStreamEvents,
        notifyPollFailure,
        notifyPollRecovered,
        finishRunStream,
        refresh
    });
    return { state, controller, fetchStreamEvents, applyStreamEvents, notifyPollFailure, notifyPollRecovered, finishRunStream, refresh };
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
        expect(harness.applyStreamEvents).toHaveBeenCalledWith([{ type: 'progress', sequence: 5 }]);
        expect(harness.state.nextSequence).toBe(5);
        expect(harness.refresh).toHaveBeenCalledTimes(1);
        expect(harness.finishRunStream).not.toHaveBeenCalled();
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
        expect(harness.finishRunStream).not.toHaveBeenCalled();
    });

    it('finishes instead of rescheduling on a terminal status', async () => {
        const done = streamResult({ status: 'done', nextSequence: 9 });
        const harness = createHarness(() => Promise.resolve(done));
        await harness.controller.pollOnce();
        expect(harness.finishRunStream).toHaveBeenCalledWith(done, 'job-1');
        await vi.advanceTimersByTimeAsync(OPENFOAM_RUN_STREAM_POLL_BACKOFF_MS);
        expect(harness.fetchStreamEvents).toHaveBeenCalledTimes(1);
    });

    it('finishes instead of rescheduling on an unsuccessful poll', async () => {
        const failed = streamResult({ success: false, status: 'running' });
        const harness = createHarness(() => Promise.resolve(failed));
        await harness.controller.pollOnce();
        expect(harness.finishRunStream).toHaveBeenCalledWith(failed, 'job-1');
    });

    it('resets failures and reports recovery after a successful poll', async () => {
        const harness = createHarness(() => Promise.resolve(streamResult({ nextSequence: 4 })));
        harness.state.pollFailures = 2;
        await harness.controller.pollOnce();
        expect(harness.state.pollFailures).toBe(0);
        expect(harness.notifyPollRecovered).toHaveBeenCalledTimes(1);
        expect(harness.applyStreamEvents.mock.invocationCallOrder[0]).toBeLessThan(harness.notifyPollRecovered.mock.invocationCallOrder[0]);
    });

    it('increments failures, reports, reschedules, and refreshes on a failed poll', async () => {
        const error = new Error('backend gone');
        const harness = createHarness(() => Promise.reject(error));
        await harness.controller.pollOnce();
        expect(harness.state.pollFailures).toBe(1);
        expect(harness.notifyPollFailure).toHaveBeenCalledWith(error);
        expect(harness.refresh).toHaveBeenCalledTimes(1);
        expect(harness.finishRunStream).not.toHaveBeenCalled();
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
    });

    it('ignores a successful poll for a job that is no longer attached', async () => {
        const harness = createHarness(() => {
            harness.state.jobId = 'job-2';
            return Promise.resolve(streamResult({ status: 'done' }));
        });
        await harness.controller.pollOnce();
        expect(harness.applyStreamEvents).not.toHaveBeenCalled();
        expect(harness.finishRunStream).not.toHaveBeenCalled();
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
});
