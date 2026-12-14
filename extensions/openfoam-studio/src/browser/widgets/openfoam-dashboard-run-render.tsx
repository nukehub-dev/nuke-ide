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

/**
 * Solver-log render for the guided Run tab of the OpenFOAM dashboard.
 *
 * Pilot extraction for the dashboard renders: this owns only the Run
 * tab's Solver log section (run progress phases, live stream status and
 * metrics, the live log and latest residuals, and the blocking/selected
 * fallbacks) that was inline in `renderRunTab`. The rest of the Run tab
 * stays in the widget for now: `renderRunTab` plus its next-step card
 * read 38 distinct widget members, including the AI run plan, the run
 * review and its Ask-AI actions, the command registry, and readiness
 * navigation into the Case tab. Those cross-tab and service-backed
 * pieces need their own host shapes before they can move cleanly,
 * whereas the Solver log section reads only stream state, the selected
 * history entry, and two widget formatters (10 host members). The host
 * is callback-shaped because the widget members it reads are protected
 * widget state; the widget supplies them and keeps owning the state.
 *
 * @module openfoam-studio/browser/widgets
 */

import * as React from '@theia/core/shared/react';
import { NukeSection, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import { formatKeff, formatPower } from './openfoam-dashboard-model';
import type { OpenFOAMRunHistoryEntry } from './openfoam-dashboard-tabs';
import { streamLogText, streamResiduals } from './openfoam-run-stream';
import type { OpenFOAMRunStreamSnapshot } from './openfoam-run-stream';

/** Widget surface the Solver log section reads; state stays in the widget. */
export interface OpenFOAMDashboardRunRenderHost {
    /** Active solver label shown in the cancel tooltip and blocking fallback. */
    getActiveSolver: () => string;
    /** Whether a solver run is currently busy. */
    getRunBusy: () => boolean;
    /** Current folded stream snapshot. */
    getStreamSnapshot: () => OpenFOAMRunStreamSnapshot;
    /** Whether a streamed job is currently being monitored. */
    isStreamActive: () => boolean;
    /** Current consecutive stream poll-failure count. */
    getStreamPollFailures: () => number;
    /** Whether a streamed-job cancellation is in flight. */
    isStreamCancelling: () => boolean;
    /** Elapsed-time text for the running solver. */
    runElapsed: () => string;
    /** Selected in-session run-history entry, if any. */
    getSelectedRunEntry: () => OpenFOAMRunHistoryEntry | undefined;
    /** Completion text for a succeeded selected run. */
    solverCompletionMessage: (keff?: number) => string;
    /** Cancel the active streamed job. */
    cancelRun: () => Promise<void>;
}

/** Solver log section for the guided Run tab; all state is read through the host. */
export class OpenFOAMDashboardRunRenderController {
    constructor(private readonly host: OpenFOAMDashboardRunRenderHost) {}

    /** Run progress, the live stream status/log, and the selected-run fallback. */
    public renderSolverLogSection(): React.ReactNode {
        const snapshot = this.host.getStreamSnapshot();
        const selected = this.host.getSelectedRunEntry();
        const runBusy = this.host.getRunBusy();
        const residuals = streamResiduals(snapshot);
        return (
            <NukeSection title="Solver log" icon="output" className="openfoam-section">
                <div className="openfoam-run-progress" role="group" aria-label="Run progress">
                    <span className={`openfoam-phase${runBusy && snapshot.phase !== 'running' ? ' is-active' : ''}`}>Prepare</span>
                    <span className={`openfoam-phase${runBusy && snapshot.phase === 'running' ? ' is-active' : ''}`}>Solve</span>
                    <span className={`openfoam-phase${snapshot.phase === 'done' ? ' is-active' : ''}`}>Collect</span>
                    <span className="openfoam-run-elapsed">{runBusy ? `Elapsed ${this.host.runElapsed()}` : 'Idle'}</span>
                </div>
                {this.host.isStreamActive() ? (
                    <>
                        <div className="openfoam-stream-status" role="status">
                            {this.host.getStreamPollFailures() === 0 ? (
                                <div className="openfoam-stream-metrics">
                                    <span>
                                        <span className="openfoam-stream-label">Phase</span>
                                        {snapshot.phase ?? 'starting'}
                                    </span>
                                    {snapshot.time !== undefined && (
                                        <span>
                                            <span className="openfoam-stream-label">Time</span>
                                            {snapshot.time}
                                        </span>
                                    )}
                                    {snapshot.dt !== undefined && (
                                        <span>
                                            <span className="openfoam-stream-label">dt</span>
                                            {snapshot.dt}
                                        </span>
                                    )}
                                    {snapshot.keff !== undefined && (
                                        <span>
                                            <span className="openfoam-stream-label">k-eff</span>
                                            {formatKeff(snapshot.keff)}
                                        </span>
                                    )}
                                    {snapshot.power !== undefined && (
                                        <span>
                                            <span className="openfoam-stream-label">Power</span>
                                            {formatPower(snapshot.power)}
                                        </span>
                                    )}
                                </div>
                            ) : (
                                <p className="openfoam-hint">
                                    Live progress paused while reconnecting; the log below is the last captured output.
                                </p>
                            )}
                            <Tooltip
                                content={
                                    this.host.isStreamCancelling()
                                        ? 'Waiting for the solver process to stop.'
                                        : `Stop the running ${this.host.getActiveSolver()} process group.`
                                }
                                position="left"
                            >
                                <button
                                    type="button"
                                    className="theia-button secondary openfoam-action-button"
                                    aria-label="Cancel"
                                    aria-busy={this.host.isStreamCancelling()}
                                    disabled={this.host.isStreamCancelling()}
                                    onClick={() => void this.host.cancelRun()}
                                >
                                    <i className="codicon codicon-stop" aria-hidden="true" />
                                    <span className="openfoam-action-label">Cancel</span>
                                </button>
                            </Tooltip>
                        </div>
                        {this.host.getStreamPollFailures() > 0 && (
                            <p className="openfoam-gate-reason" role="status">
                                Live progress is temporarily unavailable; retrying.
                            </p>
                        )}
                        <pre className="openfoam-log" tabIndex={0} aria-label="Live solver log" data-openfoam-live-log>
                            {streamLogText(snapshot) || 'Waiting for solver output…'}
                        </pre>
                        {residuals.length > 0 && (
                            <ul className="openfoam-live-residuals" aria-label="Latest streamed residuals">
                                {residuals.slice(-3).map((residual) => (
                                    <li key={residual.label}>
                                        <span>{residual.label}</span>
                                        <code>{residual.value.toExponential(2)}</code>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </>
                ) : runBusy ? (
                    <p className="openfoam-hint" role="status">
                        <i className="codicon codicon-sync codicon-spin" aria-hidden="true" /> Running {this.host.getActiveSolver()} with
                        the blocking bridge; live progress is unavailable.
                    </p>
                ) : selected !== undefined ? (
                    <>
                        <p className="openfoam-hint">
                            {selected.status === 'succeeded'
                                ? this.host.solverCompletionMessage(selected.keff)
                                : selected.status === 'failed'
                                  ? (selected.error ?? 'The run did not complete.')
                                  : selected.status === 'cancelled'
                                    ? 'The run was cancelled.'
                                    : 'Run in progress.'}
                        </p>
                        {selected.logTail.trim().length > 0 ? (
                            <pre className="openfoam-log" tabIndex={0} aria-label="Solver log tail">
                                {selected.logTail}
                            </pre>
                        ) : (
                            <p className="openfoam-hint">No solver log output was captured for this run.</p>
                        )}
                    </>
                ) : (
                    <p className="openfoam-hint">No solver log in this session yet.</p>
                )}
            </NukeSection>
        );
    }
}
