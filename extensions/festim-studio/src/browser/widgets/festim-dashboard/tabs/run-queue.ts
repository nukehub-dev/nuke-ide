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
 * Pure sequential-run queue for the Results tab.
 *
 * A queue is an ordered, immutable list of case snapshots. Results runs one
 * `queued` entry at a time through the existing `runCase` path, updates its
 * state, and stops when no queued entry remains. Helpers never mutate their
 * input: every call returns a new list, and ids are caller-owned so the queue
 * stays deterministic and testable. There is no persistence across reloads.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import type { FestimState } from '../../../../common/festim-state-schema';

/** Lifecycle of one queued run. */
export type QueuedRunState = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

/** One case snapshot waiting for, or owning, the single local solver slot. */
export interface QueuedRun {
    /** Caller-chosen unique id (stable for the queue's lifetime). */
    id: string;
    /** Display label, also recorded as the run-history label. */
    label: string;
    /** Current queue state. */
    state: QueuedRunState;
    /** Case snapshot captured when the run was queued. */
    baseState: FestimState;
    /** Working directory for this run (its own folder for sweeps). */
    directory: string;
    /** Optional plan name shown in the Queue panel. */
    plan?: string;
    /** Enqueue time in epoch milliseconds. */
    enqueuedAt?: number;
    /** Start time in epoch milliseconds. */
    startedAt?: number;
    /** Finish time in epoch milliseconds. */
    finishedAt?: number;
    /** Failure or cancellation message. */
    error?: string;
}

/** Fields a caller may patch after a run starts or finishes. */
export interface QueuedRunPatch {
    /** New lifecycle state. */
    state?: QueuedRunState;
    /** New display/history label. */
    label?: string;
    /** New plan name. */
    plan?: string;
    /** Start time in epoch milliseconds. */
    startedAt?: number;
    /** Finish time in epoch milliseconds. */
    finishedAt?: number;
    /** Failure message; `null` clears a previous error. */
    error?: string | null;
}

/** Options for {@link cancelQueuedRun}. */
export interface CancelQueuedRunOptions {
    /** Finish time in epoch milliseconds. */
    at?: number;
    /** Cancellation message. */
    error?: string;
}

/** Maximum pending runs (queued plus running) accepted by one queue. */
export const FESTIM_MAX_QUEUED_RUNS = 8;

/** Whether a run still occupies the queue. */
export function isPendingQueuedRun(run: Pick<QueuedRun, 'state'>): boolean {
    return run.state === 'queued' || run.state === 'running';
}

/** Number of queued plus running entries. */
export function pendingRunCount(queue: readonly QueuedRun[]): number {
    return queue.filter(isPendingQueuedRun).length;
}

/** Whether the queue still has pending work. */
export function hasPendingRuns(queue: readonly QueuedRun[]): boolean {
    return pendingRunCount(queue) > 0;
}

/**
 * Append one run when its id is unique and the pending cap allows it. Completed
 * entries do not count against the cap. The input list and entry are untouched.
 */
export function enqueueRun(queue: readonly QueuedRun[], run: QueuedRun): QueuedRun[] {
    if (queue.some((entry) => entry.id === run.id)) {
        return queue.slice();
    }
    if (pendingRunCount(queue) >= FESTIM_MAX_QUEUED_RUNS) {
        return queue.slice();
    }
    return [...queue, run];
}

/** Append several runs in order, applying the same id/cap rules per entry. */
export function enqueueRuns(queue: readonly QueuedRun[], runs: readonly QueuedRun[]): QueuedRun[] {
    let next = queue.slice();
    for (const run of runs) {
        next = enqueueRun(next, run);
    }
    return next;
}

/** First entry that is still waiting, in insertion order. */
export function nextQueued(queue: readonly QueuedRun[]): QueuedRun | undefined {
    return queue.find((entry) => entry.state === 'queued');
}

/** Entry currently running, if any. */
export function runningRun(queue: readonly QueuedRun[]): QueuedRun | undefined {
    return queue.find((entry) => entry.state === 'running');
}

/**
 * Patch one entry by id. Reserved identity fields (`id`, `baseState`,
 * `directory`) stay unchanged; a missing id returns a shallow copy of the list.
 */
export function updateRun(queue: readonly QueuedRun[], id: string, patch: QueuedRunPatch): QueuedRun[] {
    return queue.map((entry) => {
        if (entry.id !== id) {
            return entry;
        }
        const next: QueuedRun = { ...entry };
        if (patch.state !== undefined) {
            next.state = patch.state;
        }
        if (patch.label !== undefined) {
            next.label = patch.label;
        }
        if (patch.plan !== undefined) {
            next.plan = patch.plan;
        }
        if (patch.startedAt !== undefined) {
            next.startedAt = patch.startedAt;
        }
        if (patch.finishedAt !== undefined) {
            next.finishedAt = patch.finishedAt;
        }
        if (patch.error !== undefined) {
            if (patch.error === null) {
                delete next.error;
            } else {
                next.error = patch.error;
            }
        }
        return next;
    });
}

/** Cancel one queued/running entry; finished entries are left unchanged. */
export function cancelQueuedRun(queue: readonly QueuedRun[], id: string, options: CancelQueuedRunOptions = {}): QueuedRun[] {
    return queue.map((entry): QueuedRun => {
        if (entry.id !== id || !isPendingQueuedRun(entry)) {
            return entry;
        }
        const next: QueuedRun = { ...entry, state: 'cancelled' };
        if (options.at !== undefined) {
            next.finishedAt = options.at;
        }
        if (options.error !== undefined) {
            next.error = options.error;
        }
        return next;
    });
}

/** Cancel every queued/running entry, leaving completed entries in place. */
export function cancelPendingRuns(queue: readonly QueuedRun[], options: CancelQueuedRunOptions = {}): QueuedRun[] {
    return queue.map((entry): QueuedRun => {
        if (!isPendingQueuedRun(entry)) {
            return entry;
        }
        const next: QueuedRun = { ...entry, state: 'cancelled' };
        if (options.at !== undefined) {
            next.finishedAt = options.at;
        }
        if (options.error !== undefined) {
            next.error = options.error;
        }
        return next;
    });
}

/** Remove succeeded, failed, and cancelled entries; pending rows keep their order. */
export function clearCompletedRuns(queue: readonly QueuedRun[]): QueuedRun[] {
    return queue.filter(isPendingQueuedRun);
}
