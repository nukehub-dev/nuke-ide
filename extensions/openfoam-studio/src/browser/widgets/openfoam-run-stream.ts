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
 * Pure streamed-run reducer for OpenFOAM Studio.
 *
 * The Node backend emits bounded events; this module folds them into a small
 * snapshot for the Run and Results surfaces. Log lines and residual rows stay
 * bounded, and a final run result can be projected into the existing
 * summarization shape without pretending a new solver request ran.
 *
 * @module openfoam-studio/browser/widgets
 */

import type { FfnResidual, FfnRunEvent, RunFfnCaseResult, SummarizeFfnResultsResult } from '../../common/openfoam-studio-protocol';

/** Maximum log lines kept from a streamed run. */
export const OPENFOAM_STREAM_LOG_LIMIT = 400;

/** Maximum characters exposed by {@link streamLogText}. */
export const OPENFOAM_STREAM_LOG_CHAR_LIMIT = 64 * 1024;

/** Folded streamed-run snapshot. */
export interface OpenFOAMRunStreamSnapshot {
    /** Lifecycle phase reported by the newest event. */
    phase?: string;
    /** Solver time. */
    time?: number;
    /** Current time step. */
    dt?: number;
    /** Highest maximum Courant number observed during the run. */
    peakCourant?: number;
    /** Latest k-eff. */
    keff?: number;
    /** Latest reported power. */
    power?: number;
    /** Latest residual per equation. */
    residuals: Record<string, number>;
    /** Bounded solver log lines. */
    logLines: string[];
    /** Highest event sequence consumed. */
    lastSequence: number;
}

/** Empty stream snapshot. */
export function createRunStreamSnapshot(): OpenFOAMRunStreamSnapshot {
    return { residuals: {}, logLines: [], lastSequence: 0 };
}

/** Fold one event into the snapshot. */
function applyEvent(snapshot: OpenFOAMRunStreamSnapshot, event: FfnRunEvent): OpenFOAMRunStreamSnapshot {
    const next: OpenFOAMRunStreamSnapshot = {
        ...snapshot,
        residuals: { ...snapshot.residuals },
        logLines: [...snapshot.logLines]
    };
    if (event.sequence !== undefined && Number.isFinite(event.sequence)) {
        next.lastSequence = Math.max(next.lastSequence, event.sequence);
    }
    if (event.phase !== undefined && event.phase.trim().length > 0) {
        next.phase = event.phase.trim();
    }
    if (event.time !== undefined && Number.isFinite(event.time)) {
        next.time = event.time;
    }
    if (event.dt !== undefined && Number.isFinite(event.dt)) {
        next.dt = event.dt;
    }
    if (event.maxCourant !== undefined && Number.isFinite(event.maxCourant)) {
        next.peakCourant = Math.max(next.peakCourant ?? 0, event.maxCourant);
    }
    if (event.keff !== undefined && Number.isFinite(event.keff)) {
        next.keff = event.keff;
    }
    if (event.power !== undefined && Number.isFinite(event.power)) {
        next.power = event.power;
    }
    if (event.residual !== undefined && Number.isFinite(event.residual.value)) {
        next.residuals[event.residual.label] = event.residual.value;
    }
    if (event.line !== undefined && event.line.trim().length > 0) {
        next.logLines.push(event.line);
        if (next.logLines.length > OPENFOAM_STREAM_LOG_LIMIT) {
            next.logLines = next.logLines.slice(next.logLines.length - OPENFOAM_STREAM_LOG_LIMIT);
        }
    }
    if (event.type === 'error' && event.message !== undefined && event.message.trim().length > 0) {
        next.logLines.push(event.message);
        if (next.logLines.length > OPENFOAM_STREAM_LOG_LIMIT) {
            next.logLines = next.logLines.slice(next.logLines.length - OPENFOAM_STREAM_LOG_LIMIT);
        }
    }
    return next;
}

/**
 * Fold a batch of events into a snapshot.
 *
 * Events are applied in the order received; log lines beyond the cap keep the
 * newest lines only.
 */
export function reduceRunEvents(
    snapshot: OpenFOAMRunStreamSnapshot,
    events: readonly FfnRunEvent[] | undefined,
    logLimit = OPENFOAM_STREAM_LOG_LIMIT
): OpenFOAMRunStreamSnapshot {
    let next = snapshot;
    for (const event of events ?? []) {
        next = applyEvent(next, event);
        if (next.logLines.length > logLimit) {
            next.logLines = next.logLines.slice(next.logLines.length - Math.max(0, logLimit));
        }
    }
    return next;
}

/** Bounded log text for a `<pre>` and the run-history row. */
export function streamLogText(snapshot: OpenFOAMRunStreamSnapshot, charLimit = OPENFOAM_STREAM_LOG_CHAR_LIMIT): string {
    const text = snapshot.logLines.join('\n');
    return text.length > charLimit ? text.slice(text.length - charLimit) : text;
}

/** Latest residual rows in stable label order. */
export function streamResiduals(snapshot: OpenFOAMRunStreamSnapshot): FfnResidual[] {
    return Object.entries(snapshot.residuals)
        .map(([label, value]) => ({ label, value }))
        .sort((left, right) => left.label.localeCompare(right.label));
}

/** Project a terminal run result into the existing Results summary shape. */
export function summaryFromRun(run: RunFfnCaseResult, residuals: readonly FfnResidual[] | undefined): SummarizeFfnResultsResult {
    return {
        success: run.success,
        ...(run.keff === undefined ? {} : { keff: run.keff }),
        ...(run.power === undefined ? {} : { power: run.power }),
        ...(run.fissionGasReleasePercent === undefined ? {} : { fissionGasReleasePercent: run.fissionGasReleasePercent }),
        residuals: [...(run.residuals ?? residuals ?? [])],
        artifacts: [...run.artifacts],
        findings: [...run.findings],
        ...(run.error === undefined ? {} : { error: run.error })
    };
}

/** True when a streamed job has reached a terminal status. */
export function isTerminalStreamStatus(status: string): boolean {
    return status === 'done' || status === 'cancelled' || status === 'error' || status === 'unknown';
}
