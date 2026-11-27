// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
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
import type { FieldProbeResult } from '../../common/base-visualizer-protocol';
import {
    FIELD_PROBE_DEFAULT_SAMPLES,
    FIELD_PROBE_MAX_SAMPLES,
    clampFieldProbeSamples,
    fieldProbeCsv,
    fieldProbeExportFileName,
    pointsAlongLine
} from './field-probe-model';

function probeResult(): FieldProbeResult {
    return {
        sourceFile: '/tmp/field.xdmf',
        points: [
            [1, 0, 0],
            [2, 0, 0]
        ],
        arrays: ['H', 'T'],
        findings: [],
        steps: [
            { time: 0.5, values: { H: [0.2, null], T: [310, 320] } },
            { time: 1, values: { H: [0.4, 0.5], T: [360, 370] } }
        ]
    };
}

describe('field probe model', () => {
    it('clamps the line sample count into the backend point budget', () => {
        expect(clampFieldProbeSamples(Number.NaN)).toBe(FIELD_PROBE_DEFAULT_SAMPLES);
        expect(clampFieldProbeSamples(1)).toBe(2);
        expect(clampFieldProbeSamples(10_000)).toBe(FIELD_PROBE_MAX_SAMPLES);
        expect(clampFieldProbeSamples(20.9)).toBe(20);
    });

    it('generates inclusive line samples', () => {
        const points = pointsAlongLine([0, 0, 0], [2, 4, 0], 3);
        expect(points).toEqual([
            [0, 0, 0],
            [1, 2, 0],
            [2, 4, 0]
        ]);
    });

    it('keeps the default sample count and rejects non-finite endpoints', () => {
        expect(pointsAlongLine([0, 0, 0], [1, 1, 1], FIELD_PROBE_DEFAULT_SAMPLES)).toHaveLength(FIELD_PROBE_DEFAULT_SAMPLES);
        expect(pointsAlongLine([0, 0, 0], [Number.NaN, 1, 1], 20)).toEqual([]);
    });

    it('exports every array and step with blank missing values', () => {
        const csv = fieldProbeCsv(probeResult());
        const lines = csv.trimEnd().split('\n');
        expect(lines[0]).toBe('point,x,y,z,time,array,value');
        expect(lines).toContain('1,1,0,0,0.5,H,0.2');
        expect(lines).toContain('2,2,0,0,0.5,H,');
        expect(lines).toContain('2,2,0,0,1,T,370');
        expect(lines).toHaveLength(1 + 2 * 2 * 2);
        expect(csv.endsWith('\n')).toBe(true);
    });

    it('quotes array names that need CSV escaping', () => {
        const result = probeResult();
        result.arrays = ['H,fast'];
        result.steps = [{ time: 1, values: { 'H,fast': [0.5, 0.6] } }];

        expect(fieldProbeCsv(result)).toContain('1,1,0,0,1,"H,fast",0.5');
    });

    it('builds the probe_<file>.csv download name', () => {
        expect(fieldProbeExportFileName('field-series.xdmf')).toBe('probe_field-series.csv');
        expect(fieldProbeExportFileName('out.bp')).toBe('probe_out.csv');
        expect(fieldProbeExportFileName('no-extension')).toBe('probe_no-extension.csv');
    });
});
