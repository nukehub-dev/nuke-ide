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
import {
    decodeWoutField,
    parseWoutFieldJson,
    validateWoutFieldForSnapshot,
    WOUT_FIELD_ANGLES_PER_PERIOD,
    WOUT_FIELD_MAX_JSON_BYTES,
    WOUT_FIELD_THETA_COUNT,
    WoutField
} from './wout-field-protocol';
import type { WoutSnapshot } from './wout-protocol';
import { WOUT_ANGLES_PER_PERIOD, WOUT_THETA_COUNT } from './wout-protocol';

function validField(rows = [1, 2, 4]): WoutField {
    const magnitudes = Array.from({ length: WOUT_FIELD_ANGLES_PER_PERIOD }, () =>
        Array.from({ length: WOUT_FIELD_THETA_COUNT }, () => rows.map((_, index) => 1.25 + index * 0.1))
    );
    return {
        version: 1,
        digest: 'a'.repeat(64),
        ns: 9,
        nfp: 3,
        samples: { angles: WOUT_FIELD_ANGLES_PER_PERIOD, theta: WOUT_FIELD_THETA_COUNT },
        rows,
        interpolation: 'linear-half-grid',
        unit: 'T',
        magnitudes
    };
}

function snapshot(): WoutSnapshot {
    const levels = [
        { index: 1, s: 1 / 8 },
        { index: 2, s: 2 / 8 },
        { index: 4, s: 4 / 8 },
        { index: 8, s: 1 }
    ];
    return {
        version: 1,
        vtkPath: '/tmp/nuke-visualizer/wout/wout_' + 'b'.repeat(64) + '.vtp',
        nfp: 3,
        ns: 9,
        periodDeg: 120,
        ierFlag: 0,
        levels,
        anglesPerPeriod: WOUT_ANGLES_PER_PERIOD,
        thetaCount: WOUT_THETA_COUNT,
        rz: new Array(WOUT_ANGLES_PER_PERIOD * WOUT_THETA_COUNT * levels.length * 2).fill(0.25),
        profiles: { s: [0, 1 / 8, 2 / 8, 3 / 8, 4 / 8, 5 / 8, 6 / 8, 7 / 8, 1] },
        warnings: []
    };
}

describe('WOUT field protocol', () => {
    it('decodes and round-trips a valid v1 field payload', () => {
        const field = validField();
        const text = JSON.stringify(field);
        const decoded = parseWoutFieldJson(text);
        expect(decoded).toEqual(field);
        expect(decoded.rows).toEqual([1, 2, 4]);
        expect(decoded.magnitudes).toHaveLength(72);
        expect(decoded.magnitudes[0][0]).toHaveLength(3);
    });

    it('matches the loaded geometry sampling and interior rows', () => {
        const field = validField();
        const snap = snapshot();
        expect(validateWoutFieldForSnapshot(field, snap)).toBeUndefined();
        expect(validateWoutFieldForSnapshot({ ...field, rows: [1, 2, 5] }, snap)).toMatch(/interior surfaces/);
        expect(validateWoutFieldForSnapshot({ ...field, nfp: 5 }, snap)).toMatch(/dimensions/);
        expect(validateWoutFieldForSnapshot({ ...field, samples: { angles: 36, theta: 120 } }, snap)).toMatch(/sampling/);
    });

    it('rejects unknown keys, bad versions, digest, layout, rows and magnitudes', () => {
        const mutations: Array<(field: any) => void> = [
            (field) => (field.extra = true),
            (field) => (field.version = 2),
            (field) => (field.digest = 'A'.repeat(64)),
            (field) => (field.digest = 'short'),
            (field) => (field.ns = 2),
            (field) => (field.nfp = 13),
            (field) => (field.samples.extra = 1),
            (field) => (field.samples.angles = 36),
            (field) => (field.samples.theta = 60),
            (field) => (field.interpolation = 'cubic'),
            (field) => (field.unit = 'mT'),
            (field) => (field.rows = []),
            (field) => (field.rows = [2, 1]),
            (field) => (field.rows = [0]),
            (field) => (field.rows = [8]),
            (field) => (field.rows = [1, 2, 4, 5]),
            (field) => (field.magnitudes = field.magnitudes.slice(0, 71)),
            (field) => (field.magnitudes[0] = field.magnitudes[0].slice(0, 119)),
            (field) => (field.magnitudes[0][0] = [1, 2]),
            (field) => (field.magnitudes[0][0][1] = -0.1),
            (field) => (field.magnitudes[0][0][1] = null),
            (field) => (field.magnitudes[0][0][1] = '1')
        ];
        for (const mutate of mutations) {
            const field = JSON.parse(JSON.stringify(validField()));
            mutate(field);
            expect(() => decodeWoutField(field)).toThrow();
        }
        expect(() => decodeWoutField(null)).toThrow();
        expect(() => decodeWoutField([])).toThrow();
    });

    it('rejects malformed JSON, NaN tokens and oversized payloads', () => {
        expect(() => parseWoutFieldJson('{bad')).toThrow(/Invalid Wout field JSON/);
        expect(() => parseWoutFieldJson('{"version":NaN}')).toThrow(/Invalid Wout field JSON/);
        expect(() => parseWoutFieldJson('x'.repeat(WOUT_FIELD_MAX_JSON_BYTES + 1))).toThrow(/byte budget/);
        expect(() => parseWoutFieldJson(JSON.stringify(validField()) + ' ')).not.toThrow();
    });
});
