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
import type { FfnRunEvent, RunFfnCaseResult } from '../../common/openfoam-studio-protocol';
import {
    createRunStreamSnapshot,
    isTerminalStreamStatus,
    OPENFOAM_STREAM_LOG_LIMIT,
    reduceRunEvents,
    streamLogText,
    streamResiduals,
    summaryFromRun
} from './openfoam-run-stream';

function run(overrides: Partial<RunFfnCaseResult> = {}): RunFfnCaseResult {
    return {
        success: true,
        keff: 1.02,
        power: 1e6,
        logTail: 'Time = 1',
        artifacts: ['/workspace/case/fields.vtkhdf'],
        findings: [],
        ...overrides
    };
}

describe('reduceRunEvents', () => {
    it('folds progress, log, and residual events', () => {
        const events: FfnRunEvent[] = [
            { type: 'start', sequence: 1, phase: 'queued' },
            { type: 'progress', sequence: 2, phase: 'running', time: 0.5, dt: 1e-9, keff: 1.012, power: 5e5 },
            { type: 'log', sequence: 3, line: 'Time = 0.5' },
            { type: 'log', sequence: 4, line: '   ' },
            { type: 'progress', sequence: 5, residual: { label: 'U', value: 1e-8 } },
            { type: 'error', sequence: 6, message: 'solver warning' }
        ];
        const snapshot = reduceRunEvents(createRunStreamSnapshot(), events);
        expect(snapshot.phase).toBe('running');
        expect(snapshot.time).toBe(0.5);
        expect(snapshot.dt).toBe(1e-9);
        expect(snapshot.keff).toBe(1.012);
        expect(snapshot.power).toBe(5e5);
        expect(snapshot.residuals).toEqual({ U: 1e-8 });
        expect(snapshot.logLines).toEqual(['Time = 0.5', 'solver warning']);
        expect(snapshot.lastSequence).toBe(6);
    });

    it('keeps the newest bounded log lines', () => {
        const events: FfnRunEvent[] = Array.from({ length: OPENFOAM_STREAM_LOG_LIMIT + 20 }, (_, index) => ({
            type: 'log' as const,
            sequence: index + 1,
            line: `line ${index + 1}`
        }));
        const snapshot = reduceRunEvents(createRunStreamSnapshot(), events);
        expect(snapshot.logLines).toHaveLength(OPENFOAM_STREAM_LOG_LIMIT);
        expect(snapshot.logLines[0]).toBe('line 21');
        expect(snapshot.logLines[snapshot.logLines.length - 1]).toBe(`line ${OPENFOAM_STREAM_LOG_LIMIT + 20}`);
    });

    it('honors a smaller explicit log limit', () => {
        const events: FfnRunEvent[] = [
            { type: 'log', line: 'one' },
            { type: 'log', line: 'two' },
            { type: 'log', line: 'three' }
        ];
        expect(reduceRunEvents(createRunStreamSnapshot(), events, 2).logLines).toEqual(['two', 'three']);
    });

    it('ignores non-finite values and empty batches', () => {
        const initial = createRunStreamSnapshot();
        expect(reduceRunEvents(initial, undefined)).toEqual(initial);
        const snapshot = reduceRunEvents(initial, [
            { type: 'progress', time: Number.NaN, dt: Number.POSITIVE_INFINITY, keff: Number.NaN, power: Number.NaN },
            { type: 'progress', residual: { label: 'bad', value: Number.NaN } }
        ]);
        expect(snapshot.time).toBeUndefined();
        expect(snapshot.residuals).toEqual({});
    });
});

describe('stream helpers', () => {
    it('keeps the tail of a long log text', () => {
        const snapshot = reduceRunEvents(createRunStreamSnapshot(), [
            { type: 'log', line: 'a'.repeat(20) },
            { type: 'log', line: 'b'.repeat(20) }
        ]);
        expect(streamLogText(snapshot, 25)).toBe(`${'a'.repeat(20)}\n${'b'.repeat(20)}`.slice(-25));
    });

    it('sorts residual rows by label', () => {
        const snapshot = reduceRunEvents(createRunStreamSnapshot(), [
            { type: 'progress', residual: { label: 'U', value: 1e-8 } },
            { type: 'progress', residual: { label: 'T', value: 2e-9 } }
        ]);
        expect(streamResiduals(snapshot).map((row) => row.label)).toEqual(['T', 'U']);
    });

    it('projects a terminal run into a summary', () => {
        const summary = summaryFromRun(run({ success: false, error: 'stopped' }), [{ label: 'U', value: 1e-8 }]);
        expect(summary).toMatchObject({
            success: false,
            keff: 1.02,
            power: 1e6,
            residuals: [{ label: 'U', value: 1e-8 }],
            artifacts: ['/workspace/case/fields.vtkhdf'],
            error: 'stopped'
        });
    });

    it('recognizes terminal stream statuses', () => {
        expect(isTerminalStreamStatus('running')).toBe(false);
        expect(isTerminalStreamStatus('done')).toBe(true);
        expect(isTerminalStreamStatus('cancelled')).toBe(true);
        expect(isTerminalStreamStatus('error')).toBe(true);
        expect(isTerminalStreamStatus('unknown')).toBe(true);
    });
});
