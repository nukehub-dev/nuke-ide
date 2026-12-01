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
import {
    RUN_PROGRESS_SCAN_LIMIT,
    bestRunProgressFraction,
    findFirstErrorLineIndex,
    generatedModelLogName,
    isRunLogErrorLine,
    parseRunProgress
} from './run-progress';

describe('generatedModelLogName', () => {
    it('shows only the generated script name', () => {
        expect(generatedModelLogName('/tmp/opencode/nukeide-demo/model.py')).toBe('model.py');
        expect(generatedModelLogName('C:\\workspace\\model.py')).toBe('model.py');
        expect(generatedModelLogName('model.py')).toBe('model.py');
        expect(generatedModelLogName(undefined)).toBe('model.py');
        expect(generatedModelLogName('  ')).toBe('model.py');
    });
});

describe('parseRunProgress step and time', () => {
    it('parses step and simulated time lines', () => {
        const progress = parseRunProgress('Starting solver\nStep 3/40\nt = 12.5 s\n');
        expect(progress.step).toEqual({ current: 3, total: 40 });
        expect(progress.time).toEqual({ current: 12.5 });
    });

    it('uses the caller final time as the time total', () => {
        const progress = parseRunProgress('step 7 of 10\nt = 1.5e3', { finalTime: 3600 });
        expect(progress.step).toEqual({ current: 7, total: 10 });
        expect(progress.time).toEqual({ current: 1500, total: 3600 });
    });

    it('keeps a partial step without inventing a total', () => {
        const progress = parseRunProgress('Step 7\ntime = 42');
        expect(progress.step).toEqual({ current: 7 });
        expect(progress.step?.total).toBeUndefined();
        expect(progress.time).toEqual({ current: 42 });
    });

    it('does not treat an uppercase temperature as simulated time', () => {
        const progress = parseRunProgress('T = 600 K\nstep 2/10');
        expect(progress.time).toBeUndefined();
        expect(progress.step).toEqual({ current: 2, total: 10 });
    });

    it('uses the latest line and rejects malformed values', () => {
        const progress = parseRunProgress('Step 2/10\nStep nope\nt = 5\nStep 4/10\nt = 1e');
        expect(progress.step).toEqual({ current: 4, total: 10 });
        expect(progress.time).toEqual({ current: 5 });
    });

    it('caps the scanned tail', () => {
        const oldProgress = `Step 1/100\nt = 1\n${'noise\n'.repeat(Math.ceil(RUN_PROGRESS_SCAN_LIMIT / 6) + 50)}`;
        const progress = parseRunProgress(oldProgress);
        expect(progress.step).toBeUndefined();
        expect(progress.time).toBeUndefined();

        const recent = `${'noise\n'.repeat(Math.ceil(RUN_PROGRESS_SCAN_LIMIT / 6) + 50)}Step 9/100`;
        expect(parseRunProgress(recent).step).toEqual({ current: 9, total: 100 });
    });
});

describe('parseRunProgress timestep and Newton data', () => {
    it('parses dt, Newton iteration, and residual from FESTIM-style lines', () => {
        const progress = parseRunProgress('Step 4/20\nt = 20\ndt = 0.5\nNewton iteration 3 / 12\nresidual = 1.25e-4');
        expect(progress.dt).toBe(0.5);
        expect(progress.newton).toEqual({ iteration: 3, max: 12 });
        expect(progress.residual).toBe(1.25e-4);
    });

    it('parses DOLFINx SNES Function norm lines', () => {
        const progress = parseRunProgress('  0 SNES Function norm 4.2e-01\n  2 SNES Function norm 3.5e-07');
        expect(progress.newton).toEqual({ iteration: 2 });
        expect(progress.residual).toBe(3.5e-7);
    });

    it('parses alternate Newton and timestep spellings', () => {
        expect(parseRunProgress('Newton: 5: residual 8e-9').newton).toEqual({ iteration: 5 });
        expect(parseRunProgress('Newton: 5: residual 8e-9').residual).toBe(8e-9);
        expect(parseRunProgress('timestep = 1e-3').dt).toBe(1e-3);
        expect(parseRunProgress('step size = 2.5').dt).toBe(2.5);
        expect(parseRunProgress('SNES iteration 6').newton).toEqual({ iteration: 6 });
        expect(parseRunProgress('Newton iteration 3 of 12').newton).toEqual({ iteration: 3, max: 12 });
    });

    it('takes the latest nonlinear values instead of the first', () => {
        const progress = parseRunProgress('Newton iteration 1\nresidual = 1e-2\nNewton iteration 4 / 20\nresidual = 2e-6');
        expect(progress.newton).toEqual({ iteration: 4, max: 20 });
        expect(progress.residual).toBe(2e-6);
    });

    it('never fabricates missing or invalid fields', () => {
        const progress = parseRunProgress('Step 1/10\ndt = -2\nNewton iteration nope\nresidual = nope');
        expect(progress.dt).toBeUndefined();
        expect(progress.newton).toBeUndefined();
        expect(progress.residual).toBeUndefined();
        expect(parseRunProgress('').step).toBeUndefined();
        expect(parseRunProgress('').time).toBeUndefined();
    });
});

describe('parseRunProgress nonlinear-solver status', () => {
    it('reports convergence and divergence from status lines', () => {
        expect(parseRunProgress('SNES solve converged due to CONVERGED_FNORM_RELATIVE').sns).toBe('converged');
        expect(parseRunProgress('SNES solve diverged due to DIVERGED_LINE_SEARCH').sns).toBe('diverged');
        expect(parseRunProgress('Newton solver converged in 4 iterations').sns).toBe('converged');
    });

    it('reports running while a new Newton iteration is active', () => {
        expect(parseRunProgress('Newton iteration 2\nresidual = 1e-3').sns).toBe('running');
        expect(parseRunProgress('SNES solve converged\nNewton iteration 0').sns).toBe('running');
    });

    it('leaves the status absent when the log has no solver status', () => {
        expect(parseRunProgress('Step 3/10\nt = 5').sns).toBeUndefined();
    });
});

describe('parseRunProgress elapsed and ETA', () => {
    it('computes elapsed from wall-clock bounds', () => {
        const progress = parseRunProgress('Step 5/10', { startedAt: 1_000, now: 11_000 });
        expect(progress.elapsedSeconds).toBe(10);
    });

    it('uses the best available fraction for the ETA', () => {
        const stepEta = parseRunProgress('Step 25/100', { startedAt: 1_000, now: 11_000 });
        expect(stepEta.etaSeconds).toBe(30);

        const timeEta = parseRunProgress('t = 50', { finalTime: 100, startedAt: 1_000, now: 11_000 });
        expect(timeEta.etaSeconds).toBe(10);

        const best = parseRunProgress('Step 10/100\nt = 60', { finalTime: 100, startedAt: 1_000, now: 11_000 });
        expect(best.etaSeconds).toBeCloseTo(10 / 0.6 - 10, 10);
    });

    it('omits the ETA without a fraction and clamps a finished run to zero', () => {
        expect(parseRunProgress('t = 50', { startedAt: 1_000, now: 2_000 }).etaSeconds).toBeUndefined();
        expect(parseRunProgress('Step 10/10', { startedAt: 1_000, now: 2_000 }).etaSeconds).toBe(0);
        expect(parseRunProgress('Step 12/10', { startedAt: 1_000, now: 2_000 }).etaSeconds).toBe(0);
    });

    it('omits elapsed when the start or clock is missing or inverted', () => {
        expect(parseRunProgress('Step 1/10', { now: 2_000 }).elapsedSeconds).toBeUndefined();
        expect(parseRunProgress('Step 1/10', { startedAt: 2_000, now: 1_000 }).elapsedSeconds).toBeUndefined();
    });
});

describe('run log error helpers', () => {
    it('finds the first real failure line and ignores benign zero-error summaries', () => {
        const log = ['Validation: 0 errors, 2 warnings', 'Step 1/10', 'Traceback (most recent call last):', 'RuntimeError: boom'].join(
            '\n'
        );
        expect(findFirstErrorLineIndex(log)).toBe(2);
        expect(findFirstErrorLineIndex('Validation: 0 errors')).toBeUndefined();
        expect(findFirstErrorLineIndex('Step 1/10')).toBeUndefined();
    });

    it('classifies failure and warning-adjacent lines', () => {
        expect(isRunLogErrorLine('RuntimeError: boom')).toBe(true);
        expect(isRunLogErrorLine('0 errors, 2 warnings')).toBe(false);
        expect(isRunLogErrorLine('no errors')).toBe(false);
        expect(isRunLogErrorLine('Normal step output')).toBe(false);
    });
});

describe('bestRunProgressFraction', () => {
    it('prefers the larger valid fraction and ignores missing totals', () => {
        expect(bestRunProgressFraction({ step: { current: 2, total: 4 }, time: { current: 30, total: 100 } })).toBe(0.5);
        expect(bestRunProgressFraction({ step: { current: 2 }, time: { current: 30, total: 100 } })).toBeCloseTo(0.3, 10);
        expect(bestRunProgressFraction({ step: { current: 2 } })).toBeUndefined();
        expect(bestRunProgressFraction({ step: { current: 0, total: 10 } })).toBeUndefined();
    });
});
