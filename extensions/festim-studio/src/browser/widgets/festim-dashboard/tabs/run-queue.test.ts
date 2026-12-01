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

import { describe, expect, it } from 'vitest';
import { createDefaultFestimState } from '../../../../common/festim-state-schema';
import {
    FESTIM_MAX_QUEUED_RUNS,
    cancelPendingRuns,
    cancelQueuedRun,
    clearCompletedRuns,
    enqueueRun,
    enqueueRuns,
    hasPendingRuns,
    nextQueued,
    pendingRunCount,
    runningRun,
    updateRun,
    type QueuedRun
} from './run-queue';

function queuedRun(id: string, state: QueuedRun['state'] = 'queued', plan = 'Plan'): QueuedRun {
    return {
        id,
        label: `Run ${id}`,
        state,
        baseState: createDefaultFestimState(),
        directory: `/tmp/${id}`,
        plan,
        enqueuedAt: 1
    };
}

describe('enqueue helpers', () => {
    it('appends without mutating the input', () => {
        const first = queuedRun('one');
        const queue = [first];
        const next = enqueueRun(queue, queuedRun('two'));
        expect(next.map((entry) => entry.id)).toEqual(['one', 'two']);
        expect(queue.map((entry) => entry.id)).toEqual(['one']);
        expect(next[0]).toBe(first);
    });

    it('ignores duplicate ids and preserves insertion order', () => {
        const queue = [queuedRun('one'), queuedRun('two')];
        const next = enqueueRun(queue, queuedRun('two'));
        expect(next.map((entry) => entry.id)).toEqual(['one', 'two']);
        expect(next).not.toBe(queue);
    });

    it('caps pending runs but lets completed rows stay', () => {
        let queue: QueuedRun[] = [];
        for (let index = 0; index < FESTIM_MAX_QUEUED_RUNS; index += 1) {
            queue = enqueueRun(queue, queuedRun(`run-${index}`));
        }
        expect(pendingRunCount(queue)).toBe(FESTIM_MAX_QUEUED_RUNS);
        const rejected = enqueueRun(queue, queuedRun('overflow'));
        expect(rejected).toHaveLength(FESTIM_MAX_QUEUED_RUNS);
        expect(rejected.some((entry) => entry.id === 'overflow')).toBe(false);

        const withCompleted = queue.map((entry, index) => (index === 0 ? { ...entry, state: 'succeeded' as const } : entry));
        const accepted = enqueueRun(withCompleted, queuedRun('accepted'));
        expect(accepted).toHaveLength(FESTIM_MAX_QUEUED_RUNS + 1);
        expect(accepted[accepted.length - 1].id).toBe('accepted');
        expect(pendingRunCount(accepted)).toBe(FESTIM_MAX_QUEUED_RUNS);
    });

    it('enqueues a batch in order', () => {
        const next = enqueueRuns([queuedRun('one')], [queuedRun('two'), queuedRun('three')]);
        expect(next.map((entry) => entry.id)).toEqual(['one', 'two', 'three']);
    });
});

describe('queue lookup helpers', () => {
    it('returns the first queued entry and the running entry', () => {
        const queue = [queuedRun('done', 'succeeded'), queuedRun('run', 'running'), queuedRun('next')];
        expect(nextQueued(queue)?.id).toBe('next');
        expect(runningRun(queue)?.id).toBe('run');
        expect(nextQueued([queuedRun('done', 'failed')])).toBeUndefined();
        expect(runningRun([])).toBeUndefined();
        expect(hasPendingRuns(queue)).toBe(true);
        expect(hasPendingRuns([queuedRun('done', 'cancelled')])).toBe(false);
    });
});

describe('queue updates', () => {
    it('patches only the matching entry and never mutates the input', () => {
        const queue = [queuedRun('one'), queuedRun('two')];
        const next = updateRun(queue, 'two', {
            state: 'running',
            startedAt: 10,
            error: 'still starting'
        });
        expect(next[0]).toBe(queue[0]);
        expect(next[1]).toMatchObject({ id: 'two', state: 'running', startedAt: 10, error: 'still starting' });
        expect(queue[1].state).toBe('queued');
        expect(queue[1].startedAt).toBeUndefined();

        const cleared = updateRun(next, 'two', { error: null });
        expect(cleared[1].error).toBeUndefined();
    });

    it('keeps identity fields unchanged and tolerates a missing id', () => {
        const entry = queuedRun('one');
        const next = updateRun([entry], 'one', { state: 'succeeded', finishedAt: 20 });
        expect(next[0].id).toBe('one');
        expect(next[0].baseState).toBe(entry.baseState);
        expect(next[0].directory).toBe(entry.directory);
        expect(next[0].state).toBe('succeeded');
        expect(next[0].finishedAt).toBe(20);

        const missing = updateRun([entry], 'other', { state: 'failed' });
        expect(missing.map((item) => item.state)).toEqual(['queued']);
        expect(missing).not.toBe(next);
    });
});

describe('queue cancellation and cleanup', () => {
    it('cancels one pending entry and leaves finished entries alone', () => {
        const queue = [queuedRun('queued'), queuedRun('running', 'running'), queuedRun('done', 'succeeded')];
        const next = cancelQueuedRun(queue, 'running', { at: 50, error: 'Stopped by user.' });
        expect(next[1]).toMatchObject({ state: 'cancelled', finishedAt: 50, error: 'Stopped by user.' });
        expect(next[0].state).toBe('queued');
        expect(queue[1].state).toBe('running');

        const finished = cancelQueuedRun(queue, 'done', { at: 60 });
        expect(finished[2].state).toBe('succeeded');
        expect(finished[2].finishedAt).toBeUndefined();
    });

    it('cancels every pending entry while keeping completed rows', () => {
        const queue = [queuedRun('queued'), queuedRun('running', 'running'), queuedRun('done', 'failed')];
        const next = cancelPendingRuns(queue, { at: 70 });
        expect(next.map((entry) => entry.state)).toEqual(['cancelled', 'cancelled', 'failed']);
        expect(next[0].finishedAt).toBe(70);
        expect(next[2].finishedAt).toBeUndefined();
    });

    it('clears completed entries and keeps pending order', () => {
        const queue = [
            queuedRun('done', 'succeeded'),
            queuedRun('next'),
            queuedRun('failed', 'failed'),
            queuedRun('cancelled', 'cancelled'),
            queuedRun('running', 'running')
        ];
        expect(clearCompletedRuns(queue).map((entry) => entry.id)).toEqual(['next', 'running']);
    });
});
