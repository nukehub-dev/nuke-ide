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
 * Run setup, start, streaming, cancel, reconnect, and finish path for the
 * OpenFOAM dashboard.
 *
 * Owns run begin (`beginRun`), the stream start and its blocking fallback
 * (`startRunStream`, `runBlockingFallback`), the bounded poll loop, the
 * run-refresh interval, stream-event folding, cancellation
 * (`cancelRunStream`), saved-run reattach (`attachActiveStream`), and the
 * terminal-run projection that were inline in the dashboard widget.
 * Widget-owned state (snapshot, run result, history, busy flags, the
 * selected run, the transient status notification, and project/runtime
 * resolution) stays in the widget and is reached only through the injected
 * callbacks, so rendering remains a widget concern. The widget also keeps
 * the preflight that precedes a run (dirty-project save, custom readiness
 * probe, solver and run-gate resolution, restart origin) and builds the
 * run request; `runGuidedCase` delegates to `beginRun` + `startRunStream`.
 * Timer and clock functions default to the current globals at call time,
 * which keeps the controller testable without a DOM.
 *
 * Extracted alongside this controller: the results summary
 * (`openfoam-dashboard-summarize-controller.ts`), the sweeps cluster
 * (`openfoam-dashboard-sweeps-controller.ts`, including its refresh timer),
 * the toolchain actions (`openfoam-dashboard-toolchain-controller.ts`:
 * load, resolve, select, register, validate, pin, remove), the Run tab
 * Solver log render (`openfoam-dashboard-run-render.tsx`), the Environment
 * card render (`openfoam-dashboard-environment-render.tsx`), and the Case
 * parameter-form renders (`openfoam-dashboard-case-render.tsx`); the
 * widget (9744 lines at the time of writing) delegates to each controller
 * one line per method.
 *
 * Remaining widget clusters, not yet extracted (line ranges in
 * `openfoam-dashboard-widget.tsx`, 9744 lines at the time of writing):
 * - Per-tab renders: `render()` at line 5696 to end of file, including
 *   the custom renders (lines 4653, 5126, 5264), the toolchain
 *   panel/summary renders (lines 6360, 6456; 24 distinct widget members
 *   combined, so they stay until the host surface shrinks), the Case tab
 *   composition (line 6606; its parameter-form sections moved, the
 *   quick-start guide at line 6232 and built-case card at line 6736 stay),
 *   Materials (line 6814), the remaining Run tab sections (line 7026;
 *   only the Solver log section moved), Results (line 7923), and Sweeps
 *   (line 9464).
 * - Sweep attempt navigation: `openSweepAttempt`, line 5673 (a Results tab
 *   switch only, kept with the widget's navigation).
 *
 * @module openfoam-studio/browser/widgets
 */

import type {
    ActiveFfnStream,
    CancelFfnRunRequest,
    CancelFfnRunResult,
    FfnRunEvent,
    RunFfnCaseRequest,
    RunFfnCaseResult,
    RunFfnStreamEventsRequest,
    RunFfnStreamEventsResult,
    RunFfnStreamStartResult
} from '../../common/openfoam-studio-protocol';
import { appendRunHistory } from './openfoam-dashboard-tabs';
import type { OpenFOAMRunHistoryEntry } from './openfoam-dashboard-tabs';
import { createRunStreamSnapshot, isTerminalStreamStatus, reduceRunEvents, streamLogText } from './openfoam-run-stream';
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

/** Inputs for one streamed run start, built by the hosting widget. */
export interface OpenFOAMRunStreamStartOptions {
    /** Backend run request for the project being started. */
    request: RunFfnCaseRequest;
    /** Solver label used in the running status text. */
    solver: string | undefined;
    /** History-row id opened by `beginRun` for this start. */
    entryId: string;
    /** Project file captured when the start began; a change drops the result. */
    projectFile: string;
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
    /** Store the latest solver run result (undefined while a run starts). */
    setRunResult: (result: RunFfnCaseResult | undefined) => void;
    /** Start a streamed run through the backend. */
    startStreamRun: (request: RunFfnCaseRequest) => Promise<RunFfnStreamStartResult>;
    /** Run a case through the blocking bridge (the stream-start fallback). */
    runBlockingCase: (request: RunFfnCaseRequest) => Promise<RunFfnCaseResult>;
    /** Ask the backend to cancel a streamed job. */
    cancelStreamRun: (request: CancelFfnRunRequest) => Promise<CancelFfnRunResult>;
    /** Awaited saved-run reload after an aborted stream start (no latest selection). */
    reloadSavedRunsOnStartAbort: () => Promise<void>;
    /** Whether a streamed-job cancellation is already in flight. */
    isStreamCancelling: () => boolean;
    /** Whether a solver run is currently busy. */
    isRunBusy: () => boolean;
    /** Whether the hosting widget has been disposed. */
    isDisposed: () => boolean;
    /** Current project file, used to drop stale run-start results. */
    getProjectFile: () => string | undefined;
    /** Format an unknown thrown error for a status message. */
    errorMessage: (error: unknown) => string;
    /** Store the start time of the current run, in epoch milliseconds. */
    setRunStartedAt: (startedAt: number) => void;
    /** Store the selected run-history row id. */
    setSelectedRunId: (runId: string | undefined) => void;
    /** Report a run-gate reason through the widget's deduplicated notice. */
    notifyRunGate: (reason: string) => void;
    /** Clear the retained summary result and saved-run selection for a new run. */
    resetRunSelection: () => void;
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

    /**
     * Open the running history row and reset the stream state for a new run.
     *
     * The hosting widget runs its preflight (dirty save, custom probe, run
     * gate) and builds the request; this prepares the busy/stream state and
     * returns the history-row id the start is checked against.
     */
    public beginRun(solver: string | undefined): string {
        this.deps.setRunBusy(true);
        this.deps.notifyRunGate('Wait for the current operation.');
        this.deps.setRunResult(undefined);
        this.deps.resetRunSelection();
        this.deps.setSnapshot(createRunStreamSnapshot());
        this.deps.setNextSequence(0);
        this.deps.setPollFailures(0);
        this.deps.setStreamCancelling(false);
        this.deps.setActive(false);
        this.deps.setJobId(undefined);
        const startedAt = this.now();
        this.deps.setRunStartedAt(startedAt);
        this.startRunTimer();
        const entryId = `run-${startedAt}`;
        this.deps.setEntryId(entryId);
        this.deps.setRunHistory(
            appendRunHistory(this.deps.getRunHistory(), {
                id: entryId,
                status: 'running',
                startedAt: new Date(startedAt).toISOString(),
                logTail: '',
                artifacts: []
            })
        );
        this.deps.setSelectedRunId(entryId);
        this.deps.setStatusMessage({ tone: 'info', text: `Starting streamed ${solver} run…` });
        this.deps.refresh();
        return entryId;
    }

    /**
     * Start a solver run through the streaming RPC.
     *
     * The start request is followed by a bounded poll loop. A dropped
     * connection or an already-active stream aborts the start; any other
     * start failure falls back to the blocking bridge exactly once, so an
     * older backend or a transient streaming error still produces a result.
     */
    public async startRunStream(options: OpenFOAMRunStreamStartOptions): Promise<void> {
        const { request, solver, entryId, projectFile } = options;
        let start: RunFfnStreamStartResult | undefined;
        try {
            start = await this.deps.startStreamRun(request);
        } catch {
            // A disconnected start request may already have reached the backend.
            start = undefined;
        }
        if (this.deps.isDisposed() || this.deps.getProjectFile() !== projectFile || this.deps.getEntryId() !== entryId) {
            return;
        }
        if (start?.success === true && start.jobId !== undefined) {
            this.deps.setJobId(start.jobId);
            this.deps.setActive(true);
            this.applyStreamEvents(start.events);
            this.deps.setStatusMessage({
                tone: 'info',
                text: `${solver} is running. Live progress and the log update while it runs.`
            });
            this.schedulePoll();
            this.deps.refresh();
            return;
        }
        const reason = start?.error ?? 'OpenFOAM Studio lost the connection while starting the solver.';
        if (!start || start.findings.some(({ code }) => code === 'openfoam.active-stream')) {
            this.stopRunTimer();
            this.deps.setRunBusy(false);
            this.deps.setRunHistory(this.deps.getRunHistory().filter(({ id }) => id !== entryId));
            this.deps.setSelectedRunId(undefined);
            this.deps.setEntryId(undefined);
            this.deps.setStatusMessage({ tone: 'error', text: reason });
            await this.deps.reloadSavedRunsOnStartAbort();
            this.deps.refresh();
            return;
        }
        await this.runBlockingFallback(request, entryId, reason);
    }

    /** Blocking fallback used when the streaming start request fails. */
    public async runBlockingFallback(request: RunFfnCaseRequest, entryId: string, note: string): Promise<void> {
        this.deps.setActive(false);
        this.deps.setJobId(undefined);
        this.deps.setNextSequence(0);
        this.deps.setEntryId(entryId);
        this.deps.setStatusMessage({
            tone: 'info',
            text: `${note} Falling back to the blocking solver run; live progress is not available.`
        });
        this.deps.refresh();
        try {
            const result = await this.deps.runBlockingCase(request);
            if (this.deps.getEntryId() !== entryId) {
                return;
            }
            this.deps.setRunResult(result);
            this.finishRunHistory(result.success ? 'succeeded' : 'failed', result, result.error);
            this.deps.setStatusMessage(
                result.success
                    ? { tone: 'info', text: this.deps.solverCompletionMessage(result.keff) }
                    : { tone: 'error', text: result.error ?? 'The solver run did not complete.' }
            );
        } catch (error) {
            if (this.deps.getEntryId() !== entryId) {
                return;
            }
            const message = `Solver run failed: ${this.deps.errorMessage(error)}`;
            const failed: RunFfnCaseResult = {
                success: false,
                logTail: '',
                artifacts: [],
                findings: [],
                error: message
            };
            this.deps.setRunResult(failed);
            this.finishRunHistory('failed', failed, message);
            this.deps.setStatusMessage({ tone: 'error', text: message });
        } finally {
            if (
                this.deps.getProjectFile() === request.projectFile &&
                (this.deps.getEntryId() === undefined || this.deps.getEntryId() === entryId)
            ) {
                this.stopRunTimer();
                this.deps.setRunBusy(false);
                this.deps.reloadSavedRuns();
                this.deps.refresh();
            }
        }
    }

    /** Cancel the active streamed job; polling decides when it has stopped. */
    public async cancelRunStream(): Promise<void> {
        const jobId = this.deps.getJobId();
        if (jobId === undefined || this.deps.isStreamCancelling()) {
            return;
        }
        this.deps.setStreamCancelling(true);
        this.deps.setStatusMessage({ tone: 'info', text: 'Cancelling the solver run…' });
        this.deps.refresh();
        try {
            const result = await this.deps.cancelStreamRun({ jobId });
            if (!result.success) {
                this.deps.setStreamCancelling(false);
                this.deps.setStatusMessage({ tone: 'error', text: result.error ?? 'The solver run could not be cancelled.' });
            } else {
                this.deps.setStatusMessage({ tone: 'info', text: 'Cancel requested; waiting for the solver to stop.' });
            }
        } catch (error) {
            this.deps.setStreamCancelling(false);
            this.deps.setStatusMessage({ tone: 'error', text: `Cancel failed: ${this.deps.errorMessage(error)}` });
        }
        this.deps.refresh();
    }

    /**
     * Reattach live monitoring to a running saved job after a reload.
     *
     * Returns whether the stream was attached; the caller keeps owning the
     * saved-run list and the selection that follow the reattach.
     */
    public attachActiveStream(activeStream: ActiveFfnStream | undefined, projectFile: string): boolean {
        if (activeStream === undefined || this.deps.isRunBusy() || this.deps.isActive() || this.deps.getProjectFile() !== projectFile) {
            return false;
        }
        this.deps.setRunBusy(true);
        this.deps.setRunResult(undefined);
        this.deps.setJobId(activeStream.jobId);
        this.deps.setEntryId(activeStream.runId);
        this.deps.setSnapshot(createRunStreamSnapshot());
        this.deps.setNextSequence(0);
        this.deps.setPollFailures(0);
        this.deps.setActive(true);
        this.deps.setRunStartedAt(Date.parse(activeStream.startedAt));
        this.startRunTimer();
        this.deps.setRunHistory(
            appendRunHistory(this.deps.getRunHistory(), {
                id: activeStream.runId,
                startedAt: activeStream.startedAt,
                status: 'running',
                logTail: '',
                artifacts: []
            })
        );
        this.deps.setSelectedRunId(activeStream.runId);
        this.deps.setStatusMessage({ tone: 'info', text: 'Reconnected to the running OpenFOAM solver.' });
        this.schedulePoll();
        return true;
    }

    private now(): number {
        return this.deps.now !== undefined ? this.deps.now() : Date.now();
    }
}
