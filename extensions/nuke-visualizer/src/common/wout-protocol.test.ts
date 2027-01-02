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
    WOUT_ANGLES_PER_PERIOD,
    WOUT_MAX_JSON_BYTES,
    WOUT_THETA_COUNT,
    WoutProtocolError,
    decodeWoutSnapshot,
    parseWoutSnapshotJson,
    woutRzOffset
} from './wout-protocol';

function validSnapshot(): Record<string, any> {
    const ns = 3;
    const levels = [
        { index: 1, s: 0.5 },
        { index: 2, s: 1 }
    ];
    const rz = new Array(WOUT_ANGLES_PER_PERIOD * WOUT_THETA_COUNT * levels.length * 2).fill(0);
    return {
        version: 1,
        vtkPath: '/private/cache/wout_abc.vtp',
        nfp: 3,
        ns,
        periodDeg: 120,
        ierFlag: 0,
        levels,
        anglesPerPeriod: WOUT_ANGLES_PER_PERIOD,
        thetaCount: WOUT_THETA_COUNT,
        rz,
        profiles: { s: [0, 0.5, 1], iotaf: [0.8, 0.9, 1.0], presf: [100, 50, 0] },
        warnings: []
    };
}

describe('decodeWoutSnapshot', () => {
    it('accepts the v1 snapshot and returns only the defined fields', () => {
        const input = validSnapshot();
        const decoded = decodeWoutSnapshot(JSON.parse(JSON.stringify(input)));
        expect(decoded).toEqual(input);
        expect(Object.keys(decoded).sort()).toEqual(
            [
                'anglesPerPeriod',
                'ierFlag',
                'levels',
                'nfp',
                'ns',
                'periodDeg',
                'profiles',
                'rz',
                'thetaCount',
                'version',
                'vtkPath',
                'warnings'
            ].sort()
        );
    });

    it('accepts null status and omitted optional profiles', () => {
        const input = validSnapshot();
        input.ierFlag = null;
        input.profiles = { s: [0, 0.5, 1] };
        const decoded = decodeWoutSnapshot(input);
        expect(decoded.ierFlag).toBeNull();
        expect(decoded.profiles).toEqual({ s: [0, 0.5, 1] });
        expect('iotaf' in decoded.profiles).toBe(false);
        expect('presf' in decoded.profiles).toBe(false);
    });

    it('accepts small signed optional profile values and bounded warnings', () => {
        const input = validSnapshot();
        input.profiles.iotaf = [-0.001, 0.000001, 0];
        input.ierFlag = -2;
        input.warnings = ['diagnostic geometry'];
        const decoded = decodeWoutSnapshot(input);
        expect(decoded.profiles.iotaf).toEqual([-0.001, 0.000001, 0]);
        expect(decoded.ierFlag).toBe(-2);
        expect(decoded.warnings).toEqual(['diagnostic geometry']);
    });

    it('rejects non-objects and unknown fields', () => {
        expect(() => decodeWoutSnapshot(null)).toThrow(WoutProtocolError);
        expect(() => decodeWoutSnapshot([])).toThrow(WoutProtocolError);
        expect(() => decodeWoutSnapshot({ ...validSnapshot(), extra: 1 })).toThrow(/Unexpected field/);
        const badProfiles = validSnapshot();
        badProfiles.profiles.extra = [1, 2, 3];
        expect(() => decodeWoutSnapshot(badProfiles)).toThrow(/Unexpected field/);
    });

    it('rejects version, nfp, ns and period mismatches', () => {
        const badVersion = { ...validSnapshot(), version: 2 };
        expect(() => decodeWoutSnapshot(badVersion)).toThrow(/version/);
        for (const nfp of [0, 13, 1.5, '3', null]) {
            expect(() => decodeWoutSnapshot({ ...validSnapshot(), nfp, periodDeg: 360 / (nfp as number) })).toThrow(/nfp/);
        }
        for (const ns of [2, 4097, 3.5]) {
            expect(() => decodeWoutSnapshot({ ...validSnapshot(), ns })).toThrow(/ns/);
        }
        expect(() => decodeWoutSnapshot({ ...validSnapshot(), periodDeg: 121 })).toThrow(/periodDeg/);
        expect(() => decodeWoutSnapshot({ ...validSnapshot(), anglesPerPeriod: 71 })).toThrow(/anglesPerPeriod/);
        expect(() => decodeWoutSnapshot({ ...validSnapshot(), thetaCount: 121 })).toThrow(/thetaCount/);
    });

    it('rejects malformed levels and level ordering', () => {
        const base = validSnapshot();
        const mutations: Array<(value: any) => void> = [
            (value) => (value.levels = [{ index: 2, s: 1 }]),
            (value) => (value.levels = Array.from({ length: 5 }, (_, index) => ({ index: index + 1, s: (index + 1) / 5 }))),
            (value) => value.levels.reverse(),
            (value) => (value.levels[0].index = 0),
            (value) => (value.levels[1].index = 2.5),
            (value) => (value.levels[0].s = 0.25),
            (value) => (value.levels[1].index = 1),
            (value) => (value.levels[1].s = 0.9),
            (value) => (value.levels[0].index = 3)
        ];
        for (const mutate of mutations) {
            const candidate = structuredClone(base);
            mutate(candidate);
            expect(() => decodeWoutSnapshot(candidate)).toThrow(WoutProtocolError);
        }
    });

    it('requires the largest level to be the boundary row', () => {
        const input = validSnapshot();
        input.ns = 4;
        input.profiles = { s: [0, 0.25, 0.75, 1], iotaf: [1, 1, 1, 1], presf: [1, 1, 1, 1] };
        input.levels = [
            { index: 1, s: 0.25 },
            { index: 2, s: 0.75 }
        ];
        input.rz = new Array(WOUT_ANGLES_PER_PERIOD * WOUT_THETA_COUNT * 2 * 2).fill(0);
        expect(() => decodeWoutSnapshot(input)).toThrow(/boundary/);
    });

    it('rejects malformed rz and profile arrays', () => {
        const z = validSnapshot();
        z.rz.pop();
        expect(() => decodeWoutSnapshot(z)).toThrow(/rz/);
        const nan = validSnapshot();
        nan.rz[3] = Number.NaN;
        expect(() => decodeWoutSnapshot(nan)).toThrow(/rz/);
        const text = validSnapshot();
        text.rz[3] = '1';
        expect(() => decodeWoutSnapshot(text)).toThrow(/rz/);

        const profileCases: Array<(value: any) => void> = [
            (value) => (value.profiles.s = [0, 0.5]),
            (value) => (value.profiles.s = [0, 0.5, 0.9]),
            (value) => (value.profiles.s = [0, 0.5, 1.1]),
            (value) => (value.profiles.s = [0, 0.7, 0.6]),
            (value) => (value.profiles.s[0] = 0.1),
            (value) => (value.profiles.iotaf = [1, 2]),
            (value) => (value.profiles.presf = [1, Number.NaN, 0]),
            (value) => (value.profiles.presf = [1, 'x', 0]),
            (value) => (value.profiles.s = [0, 0.5, 1, 1])
        ];
        for (const mutate of profileCases) {
            const candidate = structuredClone(validSnapshot());
            mutate(candidate);
            expect(() => decodeWoutSnapshot(candidate)).toThrow(WoutProtocolError);
        }
    });

    it('rejects malformed status, vtk path and warnings', () => {
        for (const ierFlag of [1.5, '0', Number.NaN]) {
            expect(() => decodeWoutSnapshot({ ...validSnapshot(), ierFlag })).toThrow(/ierFlag/);
        }
        for (const vtkPath of ['', 'x'.repeat(4097), '/tmp/a\0b', 4]) {
            expect(() => decodeWoutSnapshot({ ...validSnapshot(), vtkPath })).toThrow(/vtkPath/);
        }
        expect(() => decodeWoutSnapshot({ ...validSnapshot(), warnings: 'x' })).toThrow(/warnings/);
        expect(() => decodeWoutSnapshot({ ...validSnapshot(), warnings: [1] })).toThrow(/warnings/);
        expect(() => decodeWoutSnapshot({ ...validSnapshot(), warnings: Array(17).fill('x') })).toThrow(/warnings/);
        expect(() => decodeWoutSnapshot({ ...validSnapshot(), warnings: ['x'.repeat(513)] })).toThrow(/warnings/);
    });

    it('enforces the JSON byte budget before parsing', () => {
        expect(() => parseWoutSnapshotJson('not json')).toThrow(WoutProtocolError);
        expect(() => parseWoutSnapshotJson(' '.repeat(WOUT_MAX_JSON_BYTES + 1))).toThrow(/budget|large/i);
        const text = JSON.stringify(validSnapshot());
        expect(parseWoutSnapshotJson(text)).toEqual(validSnapshot());
    });
});

describe('woutRzOffset', () => {
    it('uses [angle][theta][level][R,Z] ordering with distinct values on every axis', () => {
        const angles = 2;
        const theta = 2;
        const levels = 3;
        const rz = new Array(angles * theta * levels * 2);
        for (let a = 0; a < angles; a++) {
            for (let t = 0; t < theta; t++) {
                for (let l = 0; l < levels; l++) {
                    const offset = woutRzOffset(theta, levels, a, t, l);
                    rz[offset] = a * 100 + t * 10 + l;
                    rz[offset + 1] = -(a * 100 + t * 10 + l) - 0.5;
                }
            }
        }
        expect(woutRzOffset(2, 3, 0, 0, 0)).toBe(0);
        expect(woutRzOffset(2, 3, 0, 0, 2)).toBe(4);
        expect(woutRzOffset(2, 3, 0, 1, 0)).toBe(6);
        expect(woutRzOffset(2, 3, 1, 0, 0)).toBe(12);
        expect(rz.slice(12, 24)).toHaveLength(12);
        expect(rz[12]).toBe(100);
        expect(rz[13]).toBe(-100.5);
        expect(rz[22]).toBe(112);
        expect(rz[23]).toBe(-112.5);
        expect(new Set(rz).size).toBe(rz.length);
    });
});
