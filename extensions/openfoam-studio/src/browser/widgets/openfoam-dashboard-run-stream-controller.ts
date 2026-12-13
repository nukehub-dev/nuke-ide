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
 * Run-stream polling, timer, and finish path for the OpenFOAM dashboard.
 *
 * Owns the bounded poll loop, the run-refresh interval, stream-event folding,
 * and the terminal-run projection that were inline in the dashboard widget.
 * Widget-owned state (snapshot, run result, history, busy flags, and the
 * transient status notification) stays in the widget and is reached only
 * through the injected callbacks, so rendering remains a widget concern.
 * Timer and clock functions default to the current globals at call time,
 * which keeps the controller testable without a DOM.
 *
 * @module openfoam-studio/browser/widgets
 */

import type {
    FfnRunEvent,
    RunFfnCaseResult,
    RunFfnStreamEventsRequest,
    RunFfnStreamEventsResult
} from '../../common/openfoam-studio-protocol';
import { appendRunHistory } from './openfoam-dashboard-tabs';
import type { OpenFOAMRunHistoryEntry } from './openfoam-dashboard-tabs';
import { isTerminalStreamStatus, reduceRunEvents, streamLogText } from './openfoam-run-stream';
import type { OpenFOAMRunStreamSnapshot } from './openfoam-run-stream';

/** Delay before the next stream poll, in milliseconds. */
export const OPENFOAM_RUN_STREAM_POLL_INTERVAL_MS = 600;

/** Delay before the next stream poll after repeated failures, in milliseconds. */
export const OPENFOAM_RUN_STREAM_POLL_BACKOFF_MS = 3000;

/** Poll failures above this count switch the poll delay to the backoff value. */
export const OPENFOAM_RUN_STREAM_POLL_FAILURE_THRESHOLD = 2;

/** Interval of the run-refresh timer while a run is active, in milliseconds. */
export const OPENFOAM_RUN_TIMER_INTERVAL_MS = 1000;

/** Transient status notification handed to the widget's status setter. */
export interface OpenFOAMRunStreamStatusMessage {
    tone: 'info' | 'error';
    text: string;
}

/** Capabilities the controller needs from the hosting widget. */
export interface OpenFOAMRunStreamControllerDeps {
    /** Fetch the next bounded batch of stream events for one job. */
    fetchStreamEvents: (request: RunFfnStreamEventsRequest) => Promise<RunFfnStreamEventsResult>;
    /** Current streamed job id, or undefined when no job is attached. */
    getJobId: () => string | undefined;
    /** Store the streamed job id (undefined once the run finishes). */
    setJobId: (jobId: string | undefined) => void;
    /** Whether a streamed job is currently being monitored. */
    isActive: () => boolean;
    /** Store whether a streamed job is being monitored. */
    setActive: (active: boolean) => void;
    /** Store whether a cancellation of the streamed job is in flight. */
    setStreamCancelling: (cancelling: boolean) => void;
    /** Current event-sequence cursor passed as `after` to the next poll. */
    getNextSequence: () => number;
    /** Store the advanced event-sequence cursor. */
    setNextSequence: (sequence: number) => void;
    /** Current consecutive poll-failure count. */
    getPollFailures: () => number;
    /** Store the consecutive poll-failure count. */
    setPollFailures: (failures: number) => void;
    /** Current folded stream snapshot. */
    getSnapshot: () => OpenFOAMRunStreamSnapshot;
    /** Store the folded stream snapshot. */
    setSnapshot: (snapshot: OpenFOAMRunStreamSnapshot) => void;
    /** Current in-session run-history rows. */
    getRunHistory: () => readonly OpenFOAMRunHistoryEntry[];
    /** Store the in-session run-history rows. */
    setRunHistory: (history: OpenFOAMRunHistoryEntry[]) => void;
    /** History-row id of the streamed run, or undefined when none is open. */
    getEntryId: () => string | undefined;
    /** Store the history-row id of the streamed run. */
    setEntryId: (entryId: string | undefined) => void;
    /** Start time of the streamed run, in epoch milliseconds. */
    getRunStartedAt: () => number | undefined;
    /** Store whether a solver run is busy. */
    setRunBusy: (busy: boolean) => void;
    /** Store the latest solver run result. */
    setRunResult: (result: RunFfnCaseResult) => void;
    /** Report a status notification through the widget's status setter. */
    setStatusMessage: (message: OpenFOAMRunStreamStatusMessage) => void;
    /** Completion text for a succeeded run, formatted by the widget. */
    solverCompletionMessage: (keff?: number) => string;
    /** Reload the saved runs (the widget selects the latest attempt). */
    reloadSavedRuns: () => void;
    /** Report a failed poll so the widget can show the reconnecting status. */
    notifyPollFailure: (error: unknown) => void;
    /** Report that polling recovered after one or more failures. */
    notifyPollRecovered: () => void;
    /** Re-render the widget; also the run-timer tick. */
    refresh: () => void;
    /** Override for the current time; defaults to `Date.now`. */
    now?: () => number;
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
 * Bounded poll loop, run-refresh timer, and finish path for one streamed run.
 *
 * A poll that succeeds while the job is live reschedules itself; a poll that
 * reaches a terminal status (or fails as a request) finishes the run here.
 * Results for a job that is no longer attached are dropped, matching the
 * previous inline widget behaviour.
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
        this.applyStreamEvents(result.events);
        this.deps.setNextSequence(Math.max(this.deps.getNextSequence(), result.nextSequence));
        if (hadFailures) {
            this.deps.notifyPollRecovered();
        }
        if (result.success && (result.hasMore || !isTerminalStreamStatus(result.status))) {
            this.schedulePoll();
            this.deps.refresh();
            return;
        }
        this.finishRunStream(result, jobId);
    }

    /** Keep the solver running while the dashboard reconnects. */
    public handlePollFailure(error: unknown): void {
        this.deps.setPollFailures(this.deps.getPollFailures() + 1);
        this.deps.notifyPollFailure(error);
        this.schedulePoll();
        this.deps.refresh();
    }

    /** Fold one batch of stream events into the live snapshot and history row. */
    public applyStreamEvents(events: readonly FfnRunEvent[] | undefined): void {
        if (events === undefined || events.length === 0) {
            return;
        }
        const snapshot = reduceRunEvents(this.deps.getSnapshot(), events);
        this.deps.setSnapshot(snapshot);
        this.deps.setNextSequence(Math.max(this.deps.getNextSequence(), snapshot.lastSequence));
        this.syncRunningHistory();
    }

    /** Keep the running history row's values and bounded log current. */
    public syncRunningHistory(): void {
        const entryId = this.deps.getEntryId();
        if (entryId === undefined) {
            return;
        }
        const snapshot = this.deps.getSnapshot();
        this.deps.setRunHistory(
            appendRunHistory(this.deps.getRunHistory(), {
                id: entryId,
                status: 'running',
                startedAt: new Date(this.deps.getRunStartedAt() ?? this.now()).toISOString(),
                ...(snapshot.keff === undefined ? {} : { keff: snapshot.keff }),
                ...(snapshot.power === undefined ? {} : { power: snapshot.power }),
                logTail: streamLogText(snapshot),
                artifacts: []
            })
        );
    }

    /** Finish a streamed run from a terminal poll result. */
    public finishRunStream(result: RunFfnStreamEventsResult, jobId: string): void {
        this.deps.setActive(false);
        this.deps.setStreamCancelling(false);
        this.deps.setJobId(undefined);
        this.stopPolling();
        this.stopRunTimer();
        this.deps.setRunBusy(false);
        const terminal = result.result ?? this.syntheticRunResult(result, jobId);
        this.deps.setRunResult(terminal);
        const status =
            result.status === 'done' ? (terminal.success ? 'succeeded' : 'failed') : result.status === 'cancelled' ? 'cancelled' : 'failed';
        this.finishRunHistory(status, terminal, terminal.error ?? result.error);
        this.deps.setStatusMessage(
            status === 'succeeded'
                ? { tone: 'info', text: this.deps.solverCompletionMessage(terminal.keff) }
                : status === 'cancelled'
                  ? { tone: 'info', text: 'The solver run was cancelled.' }
                  : { tone: 'error', text: terminal.error ?? result.error ?? 'The solver run did not complete.' }
        );
        this.deps.reloadSavedRuns();
        this.deps.refresh();
    }

    /** Build a terminal result from the folded stream when the backend omits one. */
    public syntheticRunResult(result: RunFfnStreamEventsResult, jobId: string): RunFfnCaseResult {
        const snapshot = this.deps.getSnapshot();
        const success = result.status === 'done';
        const error =
            result.error ??
            (result.status === 'cancelled'
                ? 'The solver run was cancelled.'
                : result.status === 'unknown'
                  ? `The streamed job ${jobId} is no longer known.`
                  : success
                    ? undefined
                    : 'The streamed solver run did not complete.');
        return {
            success,
            ...(snapshot.keff === undefined ? {} : { keff: snapshot.keff }),
            ...(snapshot.power === undefined ? {} : { power: snapshot.power }),
            logTail: streamLogText(snapshot),
            artifacts: result.result?.artifacts ?? [],
            findings: result.findings,
            ...(error === undefined ? {} : { error })
        };
    }

    /** Record the terminal run-history row. */
    public finishRunHistory(status: OpenFOAMRunHistoryEntry['status'], result: RunFfnCaseResult, error?: string): void {
        const entryId = this.deps.getEntryId();
        if (entryId === undefined) {
            return;
        }
        this.deps.setRunHistory(
            appendRunHistory(this.deps.getRunHistory(), {
                id: entryId,
                status,
                startedAt: new Date(this.deps.getRunStartedAt() ?? this.now()).toISOString(),
                finishedAt: new Date(this.now()).toISOString(),
                ...(result.keff === undefined ? {} : { keff: result.keff }),
                ...(result.power === undefined ? {} : { power: result.power }),
                logTail: result.logTail || streamLogText(this.deps.getSnapshot()),
                artifacts: result.artifacts,
                ...(error === undefined ? {} : { error })
            })
        );
        this.deps.setEntryId(undefined);
    }

    private now(): number {
        return this.deps.now !== undefined ? this.deps.now() : Date.now();
    }
}
