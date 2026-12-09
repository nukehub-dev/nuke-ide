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
import { guidedCaseParameters, createDefaultOpenFOAMForm } from './openfoam-dashboard-model';
import {
    buildSweepPlan,
    compareSweepRuns,
    formatSweepDeltaKeff,
    formatSweepValue,
    OPENFOAM_SWEEP_MAX_VARIANTS,
    parseSweepValues,
    sweepBuildRequest,
    sweepParameterOption,
    sweepStatusLabel,
    sweepStatusTone
} from './openfoam-sweep-model';

function codes(input: ReturnType<typeof parseSweepValues>): string[] {
    return input.findings.map((finding) => finding.code);
}

describe('parseSweepValues', () => {
    it('parses comma-separated values in input order', () => {
        expect(parseSweepValues('slabHeight', '1, 1.25,1.5')).toEqual({ values: [1, 1.25, 1.5], findings: [] });
        expect(parseSweepValues('endTime', ' 2 ').values).toEqual([2]);
        expect(parseSweepValues('fuelFraction', '0, 0.5, 1').values).toEqual([0, 0.5, 1]);
    });

    it('ignores empty tokens and rejects an empty list', () => {
        expect(parseSweepValues('endTime', '1,,2,').values).toEqual([1, 2]);
        const empty = parseSweepValues('endTime', ' , ');
        expect(empty.values).toEqual([]);
        expect(codes(empty)).toEqual(['openfoam.sweep-empty']);
    });

    it('caps a sweep at five values', () => {
        const result = parseSweepValues('endTime', '1,2,3,4,5,6');
        expect(result.values).toEqual([]);
        expect(codes(result)).toEqual(['openfoam.sweep-too-many']);
        expect(OPENFOAM_SWEEP_MAX_VARIANTS).toBe(5);
    });

    it('rejects non-finite values and duplicate values', () => {
        expect(codes(parseSweepValues('slabHeight', '1, nope'))).toEqual(['openfoam.sweep-invalid-value']);
        expect(codes(parseSweepValues('slabHeight', 'Infinity'))).toEqual(['openfoam.sweep-invalid-value']);
        const duplicate = parseSweepValues('endTime', '1, 1.0, 2');
        expect(codes(duplicate)).toEqual(['openfoam.sweep-duplicate']);
        expect(duplicate.values).toEqual([]);
    });

    it('bounds dimensions and time to positive values and the fuel fraction to 0-1', () => {
        expect(codes(parseSweepValues('slabHeight', '0, 1'))).toEqual(['openfoam.sweep-out-of-range']);
        expect(codes(parseSweepValues('endTime', '-1'))).toEqual(['openfoam.sweep-out-of-range']);
        expect(codes(parseSweepValues('fuelFraction', '-0.1'))).toEqual(['openfoam.sweep-out-of-range']);
        expect(codes(parseSweepValues('fuelFraction', '1.1'))).toEqual(['openfoam.sweep-out-of-range']);
        expect(parseSweepValues('fuelFraction', '0').findings).toEqual([]);
        expect(parseSweepValues('fuelFraction', '1').findings).toEqual([]);
    });
});

describe('buildSweepPlan', () => {
    it('derives project names and overrides from the guided form', () => {
        const form = createDefaultOpenFOAMForm('/work/nuke');
        form.slabHeight = '2';
        form.fuelFraction = '0.35';
        form.endTime = '3';
        const { plan, findings } = buildSweepPlan(form, 'slabHeight', '1.5, 2.5');
        expect(findings).toEqual([]);
        expect(plan).toMatchObject({
            parameter: 'slabHeight',
            parameterLabel: 'Slab height',
            values: [1.5, 2.5],
            baseProjectName: 'ffn-guided-slab'
        });
        expect(plan?.variants.map((variant) => variant.projectName)).toEqual(['ffn-guided-slab-sweep-1', 'ffn-guided-slab-sweep-2']);
        expect(plan?.variants.map((variant) => variant.label)).toEqual(['Slab height 1.5 m', 'Slab height 2.5 m']);
        const base = guidedCaseParameters(form);
        expect(plan?.variants[0].parameters).toEqual({ ...base, length: 1.5 });
        expect(plan?.variants[1].parameters).toEqual({ ...base, length: 2.5 });
    });

    it('overrides only fuel fraction or end time for those parameters', () => {
        const form = createDefaultOpenFOAMForm('/work/nuke');
        const base = guidedCaseParameters(form);
        const fuel = buildSweepPlan(form, 'fuelFraction', '0.2, 0.6').plan;
        expect(fuel?.variants.map((variant) => variant.label)).toEqual(['Fuel fraction 0.2', 'Fuel fraction 0.6']);
        expect(fuel?.variants[1].parameters).toEqual({ ...base, fuelFraction: 0.6 });
        const endTime = buildSweepPlan(form, 'endTime', '2, 4').plan;
        expect(endTime?.variants.map((variant) => variant.label)).toEqual(['End time 2 s', 'End time 4 s']);
        expect(endTime?.variants[0].parameters).toEqual({ ...base, endTime: 2 });
    });

    it('falls back to the guided default name and strips a project suffix', () => {
        const form = createDefaultOpenFOAMForm('/work/nuke');
        form.projectName = '   ';
        expect(buildSweepPlan(form, 'endTime', '1').plan?.baseProjectName).toBe('ffn-guided-slab');
        form.projectName = '  my-case.nuke-openfoam  ';
        const plan = buildSweepPlan(form, 'endTime', '1, 2').plan;
        expect(plan?.baseProjectName).toBe('my-case');
        expect(plan?.variants.map((variant) => variant.projectName)).toEqual(['my-case-sweep-1', 'my-case-sweep-2']);
    });

    it('returns the parsing findings without a plan', () => {
        const form = createDefaultOpenFOAMForm('/work/nuke');
        const result = buildSweepPlan(form, 'endTime', '1, nope');
        expect(result.plan).toBeUndefined();
        expect(result.findings.map((finding) => finding.code)).toEqual(['openfoam.sweep-invalid-value']);
        expect(result.findings[0].path).toBe('endTime');
    });

    it('builds a request per variant from the guided output directory', () => {
        const form = createDefaultOpenFOAMForm('/work/nuke');
        const variant = buildSweepPlan(form, 'endTime', '2').plan?.variants[0];
        expect(variant).toBeDefined();
        expect(sweepBuildRequest(form, variant!, '/work/nuke')).toEqual({
            outputDirectory: '/work/nuke/openfoam-cases',
            projectName: 'ffn-guided-slab-sweep-1',
            templateId: 'slab-1d-1g',
            parameters: variant!.parameters,
            workingDirectory: '/work/nuke'
        });
        form.outputDirectory = '   ';
        expect(sweepBuildRequest(form, variant!)).toBeUndefined();
    });
});

describe('compareSweepRuns', () => {
    function plan() {
        const form = createDefaultOpenFOAMForm('/work/nuke');
        return buildSweepPlan(form, 'slabHeight', '1, 1.5, 2').plan!;
    }

    it('keeps queued rows before any run', () => {
        const comparison = compareSweepRuns(plan().variants, []);
        expect(comparison.rows.map((row) => row.status)).toEqual(['queued', 'queued', 'queued']);
        expect(comparison.rows.every((row) => row.deltaKeff === undefined)).toBe(true);
        expect(comparison.rows.every((row) => row.keff === undefined)).toBe(true);
        expect(comparison.baselineIndex).toBeUndefined();
        expect(comparison.succeeded).toBe(0);
        expect(comparison.failed).toBe(0);
    });

    it('uses the first successful row as the delta baseline', () => {
        const comparison = compareSweepRuns(plan().variants, [
            { index: 1, status: 'failed', error: 'solver diverged' },
            { index: 2, status: 'succeeded', keff: 1.02, power: 1e8 },
            { index: 3, status: 'succeeded', keff: 1.03, power: 1.1e8 }
        ]);
        expect(comparison.baselineIndex).toBe(2);
        expect(comparison.baselineKeff).toBe(1.02);
        expect(comparison.rows[0].deltaKeff).toBeUndefined();
        expect(comparison.rows[1].deltaKeff).toBe(0);
        expect(comparison.rows[2].deltaKeff).toBeCloseTo(0.01, 10);
        expect(comparison.rows[0]).toMatchObject({ status: 'failed', error: 'solver diverged' });
        expect(comparison.rows[1]).toMatchObject({ status: 'succeeded', keff: 1.02, power: 1e8 });
        expect(comparison.succeeded).toBe(2);
        expect(comparison.failed).toBe(1);
    });

    it('keeps a running row and a failed row without deltas', () => {
        const comparison = compareSweepRuns(plan().variants, [
            { index: 1, status: 'succeeded', keff: 1.01 },
            { index: 2, status: 'failed', error: 'build failed' },
            { index: 3, status: 'running' }
        ]);
        expect(comparison.rows.map((row) => row.status)).toEqual(['succeeded', 'failed', 'running']);
        expect(comparison.rows[2].deltaKeff).toBeUndefined();
        expect(comparison.rows[1].error).toBe('build failed');
        expect(comparison.rows[0].deltaKeff).toBe(0);
    });

    it('does not pick a succeeded row without a finite k-eff as the baseline', () => {
        const comparison = compareSweepRuns(plan().variants, [
            { index: 1, status: 'succeeded' },
            { index: 2, status: 'succeeded', keff: Number.NaN },
            { index: 3, status: 'succeeded', keff: 1.04 }
        ]);
        expect(comparison.baselineIndex).toBe(3);
        expect(comparison.rows.map((row) => row.deltaKeff)).toEqual([undefined, undefined, 0]);
    });

    it('tolerates a missing plan', () => {
        expect(compareSweepRuns(undefined, undefined)).toEqual({ rows: [], succeeded: 0, failed: 0 });
    });
});

describe('sweep formatting', () => {
    it('formats values compactly and deltas with a sign', () => {
        expect(formatSweepValue(1.5)).toBe('1.5');
        expect(formatSweepValue(0.123456789)).toBe('0.123457');
        expect(formatSweepValue(0.0000001)).toBe('1e-7');
        expect(formatSweepValue(Number.NaN)).toBe('—');
        expect(formatSweepDeltaKeff(0)).toBe('0.00000');
        expect(formatSweepDeltaKeff(0.00001)).toBe('+0.00001');
        expect(formatSweepDeltaKeff(-0.00002)).toBe('-0.00002');
        expect(formatSweepDeltaKeff(1e-9)).toBe('0.00000');
        expect(formatSweepDeltaKeff(undefined)).toBe('—');
    });

    it('labels statuses and tones', () => {
        expect(sweepStatusLabel('queued')).toBe('Queued');
        expect(sweepStatusLabel('running')).toBe('Running');
        expect(sweepStatusLabel('succeeded')).toBe('Succeeded');
        expect(sweepStatusLabel('failed')).toBe('Failed');
        expect(sweepStatusTone('queued')).toBe('muted');
        expect(sweepStatusTone('running')).toBe('warning');
        expect(sweepStatusTone('succeeded')).toBe('ok');
        expect(sweepStatusTone('failed')).toBe('error');
    });

    it('resolves parameter options', () => {
        expect(sweepParameterOption('slabHeight')).toMatchObject({ label: 'Slab height', unit: 'm' });
        expect(sweepParameterOption('fuelFraction').unit).toBeUndefined();
        expect(sweepParameterOption('endTime')).toMatchObject({ label: 'End time', unit: 's' });
    });
});
