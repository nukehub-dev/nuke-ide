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

/**
 * Run-stream polling and timer lifecycle for the OpenFOAM dashboard.
 *
 * Owns the bounded poll loop and the run-refresh interval that were inline in
 * the dashboard widget. Stream state (job id, activity, sequence cursor, poll
 * failures, snapshot) stays owned by the widget and is reached only through
 * the injected callbacks, so event folding, the terminal-run projection, and
 * rendering remain widget concerns. Timer functions default to the current
 * globals at call time, which keeps the controller testable without a DOM.
 *
 * @module openfoam-studio/browser/widgets
 */

import type { FfnRunEvent, RunFfnStreamEventsRequest, RunFfnStreamEventsResult } from '../../common/openfoam-studio-protocol';
import { isTerminalStreamStatus } from './openfoam-run-stream';

/** Delay before the next stream poll, in milliseconds. */
export const OPENFOAM_RUN_STREAM_POLL_INTERVAL_MS = 600;

/** Delay before the next stream poll after repeated failures, in milliseconds. */
export const OPENFOAM_RUN_STREAM_POLL_BACKOFF_MS = 3000;

/** Poll failures above this count switch the poll delay to the backoff value. */
export const OPENFOAM_RUN_STREAM_POLL_FAILURE_THRESHOLD = 2;

/** Interval of the run-refresh timer while a run is active, in milliseconds. */
export const OPENFOAM_RUN_TIMER_INTERVAL_MS = 1000;

/** Capabilities the controller needs from the hosting widget. */
export interface OpenFOAMRunStreamControllerDeps {
    /** Fetch the next bounded batch of stream events for one job. */
    fetchStreamEvents: (request: RunFfnStreamEventsRequest) => Promise<RunFfnStreamEventsResult>;
    /** Current streamed job id, or undefined when no job is attached. */
    getJobId: () => string | undefined;
    /** Whether a streamed job is currently being monitored. */
    isActive: () => boolean;
    /** Current event-sequence cursor passed as `after` to the next poll. */
    getNextSequence: () => number;
    /** Store the advanced event-sequence cursor. */
    setNextSequence: (sequence: number) => void;
    /** Current consecutive poll-failure count. */
    getPollFailures: () => number;
    /** Store the consecutive poll-failure count. */
    setPollFailures: (failures: number) => void;
    /** Fold one batch of events into the widget's stream snapshot. */
    applyStreamEvents: (events: readonly FfnRunEvent[] | undefined) => void;
    /** Report a failed poll so the widget can show the reconnecting status. */
    notifyPollFailure: (error: unknown) => void;
    /** Report that polling recovered after one or more failures. */
    notifyPollRecovered: () => void;
    /** Finish the run from a terminal poll result. */
    finishRunStream: (result: RunFfnStreamEventsResult, jobId: string) => void;
    /** Re-render the widget; also the run-timer tick. */
    refresh: () => void;
    /** Override for the poll timer; defaults to the global `setTimeout`. */
    setTimeoutFn?: (callback: () => void, milliseconds: number) => ReturnType<typeof setTimeout>;
    /** Override for clearing the poll timer; defaults to the global `clearTimeout`. */
    clearTimeoutFn?: (handle: ReturnType<typeof setTimeout> | undefined) => void;
    /** Override for the run timer; defaults to the global `setInterval`. */
    setIntervalFn?: (callback: () => void, milliseconds: number) => ReturnType<typeof setInterval>;
    /** Override for clearing the run timer; defaults to the global `clearInterval`. */
    clearIntervalFn?: (handle: ReturnType<typeof setInterval> | undefined) => void;
}

/**
 * Bounded poll loop plus run-refresh timer for one streamed solver run.
 *
 * A poll that succeeds while the job is live reschedules itself; a poll that
 * reaches a terminal status (or fails as a request) hands the result to the
 * widget's finish path instead. Results for a job that is no longer attached
 * are dropped, matching the previous inline widget behaviour.
 */
export class OpenFOAMDashboardRunStreamController {
    private runTimer?: ReturnType<typeof setInterval>;
    private pollTimer?: ReturnType<typeof setTimeout>;

    constructor(private readonly deps: OpenFOAMRunStreamControllerDeps) {}

    /** Start (or restart) the one-second run-refresh interval. */
    public startRunTimer(): void {
        this.stopRunTimer();
        const setIntervalFn =
            this.deps.setIntervalFn ?? ((callback: () => void, milliseconds: number) => globalThis.setInterval(callback, milliseconds));
        this.runTimer = setIntervalFn(() => this.deps.refresh(), OPENFOAM_RUN_TIMER_INTERVAL_MS);
    }

    /** Stop the run-refresh interval without changing the job state. */
    public stopRunTimer(): void {
        if (this.runTimer !== undefined) {
            const clearIntervalFn =
                this.deps.clearIntervalFn ?? ((handle: ReturnType<typeof setInterval> | undefined) => globalThis.clearInterval(handle));
            clearIntervalFn(this.runTimer);
            this.runTimer = undefined;
        }
    }

    /** Schedule the next bounded poll while the stream is active. */
    public schedulePoll(): void {
        this.stopPolling();
        if (!this.deps.isActive()) {
            return;
        }
        const delay =
            this.deps.getPollFailures() > OPENFOAM_RUN_STREAM_POLL_FAILURE_THRESHOLD
                ? OPENFOAM_RUN_STREAM_POLL_BACKOFF_MS
                : OPENFOAM_RUN_STREAM_POLL_INTERVAL_MS;
        const setTimeoutFn =
            this.deps.setTimeoutFn ?? ((callback: () => void, milliseconds: number) => globalThis.setTimeout(callback, milliseconds));
        this.pollTimer = setTimeoutFn(() => void this.pollOnce(), delay);
    }

    /** Stop the poll timer without changing the job state. */
    public stopPolling(): void {
        if (this.pollTimer !== undefined) {
            const clearTimeoutFn =
                this.deps.clearTimeoutFn ?? ((handle: ReturnType<typeof setTimeout> | undefined) => globalThis.clearTimeout(handle));
            clearTimeoutFn(this.pollTimer);
            this.pollTimer = undefined;
        }
    }

    /** Clear both timers; call on widget dispose. */
    public dispose(): void {
        this.stopRunTimer();
        this.stopPolling();
    }

    /** Poll once and either reschedule or finish the run. */
    public async pollOnce(): Promise<void> {
        const jobId = this.deps.getJobId();
        if (jobId === undefined || !this.deps.isActive()) {
            return;
        }
        let result: RunFfnStreamEventsResult;
        try {
            result = await this.deps.fetchStreamEvents({ jobId, after: this.deps.getNextSequence() });
        } catch (error) {
            if (this.deps.getJobId() === jobId) {
                this.handlePollFailure(error);
            }
            return;
        }
        if (this.deps.getJobId() !== jobId) {
            return;
        }
        const hadFailures = this.deps.getPollFailures() > 0;
        this.deps.setPollFailures(0);
        this.deps.applyStreamEvents(result.events);
        this.deps.setNextSequence(Math.max(this.deps.getNextSequence(), result.nextSequence));
        if (hadFailures) {
            this.deps.notifyPollRecovered();
        }
        if (result.success && (result.hasMore || !isTerminalStreamStatus(result.status))) {
            this.schedulePoll();
            this.deps.refresh();
            return;
        }
        this.deps.finishRunStream(result, jobId);
    }

    /** Keep the solver running while the dashboard reconnects. */
    public handlePollFailure(error: unknown): void {
        this.deps.setPollFailures(this.deps.getPollFailures() + 1);
        this.deps.notifyPollFailure(error);
        this.schedulePoll();
        this.deps.refresh();
    }
}
