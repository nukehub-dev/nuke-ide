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
 * Pure run-progress parsing for the Results monitor.
 *
 * FESTIM and DOLFINx stream progress through the run log only: the backend has
 * no status RPC. This module reads the last part of that log and extracts the
 * step, simulated time, timestep, Newton iteration, residual, nonlinear-solver
 * status, elapsed time, and an ETA when a progress fraction exists. Every field
 * is optional; malformed or partial lines leave fields undefined instead of
 * guessing a value, so the monitor stays honest when a solver changes its log
 * format.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

/** Progress of the current solver step. */
export interface FestimRunProgressStep {
    /** Current step number. */
    current: number;
    /** Total step count when the log states one. */
    total?: number;
}

/** Progress of the simulated time. */
export interface FestimRunProgressTime {
    /** Current simulated time (s). */
    current: number;
    /** Final time when the caller supplies one. */
    total?: number;
}

/** Nonlinear (Newton/SNES) iteration state. */
export interface FestimRunProgressNewton {
    /** Current nonlinear iteration. */
    iteration: number;
    /** Iteration cap when the log states one. */
    max?: number;
}

/** One parsed run-progress snapshot; absent data stays absent. */
export interface FestimRunProgress {
    /** Solver step. */
    step?: FestimRunProgressStep;
    /** Simulated time. */
    time?: FestimRunProgressTime;
    /** Current timestep (s). */
    dt?: number;
    /** Nonlinear iteration. */
    newton?: FestimRunProgressNewton;
    /** Last nonlinear residual norm. */
    residual?: number;
    /** Nonlinear-solver status inferred from the latest status or iteration line. */
    sns?: 'converged' | 'diverged' | 'running';
    /** Seconds elapsed since the caller's run start. */
    elapsedSeconds?: number;
    /** Estimated seconds remaining, when a progress fraction exists. */
    etaSeconds?: number;
}

/** Inputs for {@link parseRunProgress}. */
export interface ParseRunProgressOptions {
    /** Hydrogen-problem final time (s); supplies the time fraction when finite and positive. */
    finalTime?: number;
    /** Run start in epoch milliseconds; enables elapsed/ETA. */
    startedAt?: number;
    /** Current epoch milliseconds; defaults to the receiver's clock when `startedAt` is set. */
    now?: number;
}

/** Maximum log tail scanned for progress, so a very large log stays cheap. */
/** Display a generated script by file name; the project owns the absolute path. */
export function generatedModelLogName(modelPyPath: string | undefined): string {
    const trimmed = modelPyPath?.trim();
    if (trimmed === undefined || trimmed.length === 0) {
        return 'model.py';
    }
    const name = trimmed.replace(/\\/g, '/').split('/').pop();
    return name !== undefined && name.length > 0 ? name : 'model.py';
}

export const RUN_PROGRESS_SCAN_LIMIT = 20000;

/** Numeric token that refuses to consume a malformed exponent prefix. */
const NUMBER_PATTERN = '[-+]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][-+]?\\d+)?(?![\\d.eE])';

/** A numeric value plus its match offset in the scanned tail. */
interface NumericMatch {
    value: number;
    index: number;
}

/** A Newton iteration plus its optional cap and match offset. */
interface IterationMatch {
    iteration: number;
    max?: number;
    index: number;
}

/** Find the last match of a pattern in the text, leaving the caller's regex untouched. */
function lastMatch(text: string, pattern: RegExp): RegExpExecArray | undefined {
    const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
    const regex = new RegExp(pattern.source, flags);
    let last: RegExpExecArray | undefined;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
        last = match;
        if (match[0].length === 0) {
            regex.lastIndex += 1;
        }
    }
    return last;
}

/** Latest numeric capture across several labelled patterns. */
function latestNumericMatch(text: string, patterns: ReadonlyArray<{ pattern: RegExp; capture: number }>): NumericMatch | undefined {
    let latest: NumericMatch | undefined;
    for (const entry of patterns) {
        const match = lastMatch(text, entry.pattern);
        if (match === undefined) {
            continue;
        }
        const value = Number(match[entry.capture]);
        if (!Number.isFinite(value)) {
            continue;
        }
        if (latest === undefined || match.index > latest.index) {
            latest = { value, index: match.index };
        }
    }
    return latest;
}

/** Latest Newton iteration across several labelled patterns. */
function latestIterationMatch(text: string, patterns: ReadonlyArray<RegExp>): IterationMatch | undefined {
    let latest: IterationMatch | undefined;
    for (const pattern of patterns) {
        const match = lastMatch(text, pattern);
        if (match === undefined) {
            continue;
        }
        const iteration = Number(match[1]);
        if (!Number.isInteger(iteration) || iteration < 0) {
            continue;
        }
        const parsedMax = match[2] !== undefined ? Number(match[2]) : undefined;
        const max = parsedMax !== undefined && Number.isInteger(parsedMax) && parsedMax > 0 ? parsedMax : undefined;
        if (latest === undefined || match.index > latest.index) {
            latest = max !== undefined ? { iteration, max, index: match.index } : { iteration, index: match.index };
        }
    }
    return latest;
}

/** Parse `step N/M` or `step N` lines. */
function parseStep(tail: string): FestimRunProgressStep | undefined {
    const match = lastMatch(tail, /\bstep\s+(\d+)(?:\s*(?:\/|of)\s*(\d+))?/gi);
    if (match === undefined) {
        return undefined;
    }
    const current = Number(match[1]);
    if (!Number.isInteger(current) || current < 0) {
        return undefined;
    }
    const parsedTotal = match[2] !== undefined ? Number(match[2]) : undefined;
    const total = parsedTotal !== undefined && Number.isInteger(parsedTotal) && parsedTotal > 0 ? parsedTotal : undefined;
    return total !== undefined ? { current, total } : { current };
}

/** Parse `t = <value>` / `time = <value>` lines without treating `T =` as time. */
function parseTime(tail: string, finalTime: number | undefined): FestimRunProgressTime | undefined {
    const latest = latestNumericMatch(tail, [
        { pattern: new RegExp(`\\bt\\s*=\\s*(${NUMBER_PATTERN})`, 'g'), capture: 1 },
        { pattern: new RegExp(`\\btime\\s*=\\s*(${NUMBER_PATTERN})`, 'gi'), capture: 1 }
    ]);
    if (latest === undefined || latest.value < 0) {
        return undefined;
    }
    const total = finalTime !== undefined && Number.isFinite(finalTime) && finalTime > 0 ? finalTime : undefined;
    return total !== undefined ? { current: latest.value, total } : { current: latest.value };
}

/** Parse a positive timestep from `dt`, `timestep`, `time step`, or `step size` lines. */
function parseDt(tail: string): number | undefined {
    const latest = latestNumericMatch(tail, [
        { pattern: new RegExp(`\\bdt\\s*[=:]\\s*(${NUMBER_PATTERN})`, 'gi'), capture: 1 },
        { pattern: new RegExp(`\\b(?:timestep|time\\s+step|step\\s+size)\\s*[=:]\\s*(${NUMBER_PATTERN})`, 'gi'), capture: 1 }
    ]);
    return latest !== undefined && latest.value > 0 ? latest.value : undefined;
}

/** Parse the latest nonlinear iteration from Newton, SNES, or DOLFINx lines. */
function parseNewton(tail: string): FestimRunProgressNewton | undefined {
    const latest = latestIterationMatch(tail, [
        /\bnewton\s+(?:iteration|iter)\s*[=:]?\s*(\d+)(?:\s*(?:\/|of)\s*(\d+))?/gi,
        /\bnewton\s*[=:]\s*(\d+)(?:\s*(?:\/|of)\s*(\d+))?/gi,
        /\b(?:nonlinear|snes)\s+(?:iteration|iter)\s*[=:]?\s*(\d+)(?:\s*(?:\/|of)\s*(\d+))?/gi,
        new RegExp(`(?:^|\\n)[ \\t]*(\\d+)[ \\t]+SNES[ \\t]+Function[ \\t]+norm[ \\t]+${NUMBER_PATTERN}`, 'gi')
    ]);
    if (latest === undefined) {
        return undefined;
    }
    return latest.max !== undefined ? { iteration: latest.iteration, max: latest.max } : { iteration: latest.iteration };
}

/** Parse the latest non-negative residual norm. */
function parseResidual(tail: string): number | undefined {
    const latest = latestNumericMatch(tail, [
        { pattern: new RegExp(`\\bresidual(?:\\s+norm)?\\s*[=:]\\s*(${NUMBER_PATTERN})`, 'gi'), capture: 1 },
        { pattern: new RegExp(`\\bresidual\\s+norm\\s+(${NUMBER_PATTERN})`, 'gi'), capture: 1 },
        { pattern: new RegExp(`\\bresidual\\s+(${NUMBER_PATTERN})`, 'gi'), capture: 1 },
        { pattern: new RegExp(`SNES[ \\t]+Function[ \\t]+norm[ \\t]+(${NUMBER_PATTERN})`, 'gi'), capture: 1 }
    ]);
    return latest !== undefined && latest.value >= 0 ? latest.value : undefined;
}

const CONVERGED_LINE = /\b(?:snes|newton|nonlinear)\b[^\n]*\b(?:converged|convergence)\b|^\s*converged\b/i;
const DIVERGED_LINE = /\b(?:snes|newton|nonlinear)\b[^\n]*\b(?:diverged|divergence)\b|^\s*diverged\b/i;
const NEWTON_ACTIVITY_LINE =
    /\bnewton\s+(?:iteration|iter)\b|\b(?:snes|nonlinear)\s+(?:iteration|iter)\b|^\s*\d+\s+SNES\s+Function\s+norm\b|\biteration\s+\d+\b/i;

/** Infer the nonlinear-solver status from the latest status or iteration line. */
function parseSnsStatus(tail: string): FestimRunProgress['sns'] {
    const lines = tail.split('\n');
    for (let index = lines.length - 1; index >= 0; index -= 1) {
        const line = lines[index];
        if (DIVERGED_LINE.test(line)) {
            return 'diverged';
        }
        if (CONVERGED_LINE.test(line)) {
            return 'converged';
        }
        if (NEWTON_ACTIVITY_LINE.test(line)) {
            return 'running';
        }
    }
    return undefined;
}

/**
 * Best available progress fraction: the larger of the step and time fractions.
 * Missing totals leave the fraction undefined.
 */
export function bestRunProgressFraction(progress: FestimRunProgress): number | undefined {
    let fraction: number | undefined;
    if (progress.step !== undefined && progress.step.total !== undefined && progress.step.total > 0) {
        fraction = progress.step.current / progress.step.total;
    }
    if (progress.time !== undefined && progress.time.total !== undefined && progress.time.total > 0) {
        const timeFraction = progress.time.current / progress.time.total;
        if (fraction === undefined || timeFraction > fraction) {
            fraction = timeFraction;
        }
    }
    return fraction !== undefined && Number.isFinite(fraction) && fraction > 0 ? fraction : undefined;
}

/**
 * Parse the last part of a run log into a progress snapshot.
 *
 * @param logTail - Run log tail (the parser scans at most the last {@link RUN_PROGRESS_SCAN_LIMIT} characters).
 * @param options - Final time plus run-wall-clock bounds for elapsed/ETA.
 * @returns The parsed fields; every field is omitted when the log does not state it.
 */
export function parseRunProgress(logTail: string, options: ParseRunProgressOptions = {}): FestimRunProgress {
    const tail = logTail.length > RUN_PROGRESS_SCAN_LIMIT ? logTail.slice(-RUN_PROGRESS_SCAN_LIMIT) : logTail;
    const progress: FestimRunProgress = {};
    const step = parseStep(tail);
    if (step !== undefined) {
        progress.step = step;
    }
    const time = parseTime(tail, options.finalTime);
    if (time !== undefined) {
        progress.time = time;
    }
    const dt = parseDt(tail);
    if (dt !== undefined) {
        progress.dt = dt;
    }
    const newton = parseNewton(tail);
    if (newton !== undefined) {
        progress.newton = newton;
    }
    const residual = parseResidual(tail);
    if (residual !== undefined) {
        progress.residual = residual;
    }
    const sns = parseSnsStatus(tail);
    if (sns !== undefined) {
        progress.sns = sns;
    }
    if (options.startedAt !== undefined && Number.isFinite(options.startedAt)) {
        const now = options.now ?? Date.now();
        if (Number.isFinite(now) && now >= options.startedAt) {
            progress.elapsedSeconds = (now - options.startedAt) / 1000;
        }
    }
    const fraction = bestRunProgressFraction(progress);
    if (progress.elapsedSeconds !== undefined && fraction !== undefined) {
        const bounded = Math.min(1, fraction);
        progress.etaSeconds = Math.max(0, progress.elapsedSeconds / bounded - progress.elapsedSeconds);
    }
    return progress;
}

const ERROR_LINE = /\b(?:error|failed|failure|exception|traceback|fatal|aborted|segmentation fault|assertionerror|runtimeerror)\b/i;
const BENIGN_ERROR_SUMMARY = /\b(?:0|no)\s+errors?\b|\b0\s+(?:failed|failures?)\b/gi;

/** Whether a log line reports a failure rather than a benign "0 errors" summary. */
export function isRunLogErrorLine(line: string): boolean {
    return ERROR_LINE.test(line.replace(BENIGN_ERROR_SUMMARY, ''));
}

/**
 * Index of the first failure line in a run log, or undefined when the log has
 * no error/failure/exception/traceback line. Used by the log jump action; the
 * log itself remains the source of truth.
 */
export function findFirstErrorLineIndex(logText: string): number | undefined {
    const lines = logText.split('\n');
    for (let index = 0; index < lines.length; index += 1) {
        if (isRunLogErrorLine(lines[index])) {
            return index;
        }
    }
    return undefined;
}
