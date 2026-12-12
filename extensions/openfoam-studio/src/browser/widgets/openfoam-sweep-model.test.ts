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
import { OPENFOAM_SWEEP_MAX_VARIANTS } from '../../common/openfoam-sweep';
import {
    formatSweepDeltaKeff,
    formatSweepValue,
    parseSweepValues,
    sweepParameterOptions,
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

describe('sweep parameters', () => {
    it('offers the parameters of the active template', () => {
        expect(sweepParameterOptions('slab-1d-1g')).toEqual(['slabHeight', 'fuelFraction', 'endTime']);
        expect(sweepParameterOptions('2d-fftf')).toEqual(['inletTemperature', 'massFlowRate']);
        expect(sweepParameterOptions('generic-pwr')).toEqual([]);
    });

    it('checks FFTF values against the inlet temperature and mass flow limits', () => {
        expect(parseSweepValues('inletTemperature', '250, 633.15, 1200').values).toEqual([250, 633.15, 1200]);
        expect(codes(parseSweepValues('inletTemperature', '1201'))).toEqual(['openfoam.sweep-out-of-range']);
        expect(parseSweepValues('massFlowRate', '1, 4800, 1e6').values).toEqual([1, 4800, 1e6]);
        expect(codes(parseSweepValues('massFlowRate', '0.5'))).toEqual(['openfoam.sweep-out-of-range']);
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
});
