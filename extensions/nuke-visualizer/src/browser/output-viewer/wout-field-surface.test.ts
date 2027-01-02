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
    buildWoutFieldSurface,
    computeWoutFieldRange,
    normalizeWoutFieldMagnitude,
    sampleWoutFieldColor,
    woutFieldInteriorLevels,
    woutFieldLegendGradient
} from './wout-field-surface';
import type { WoutField } from '../../common/wout-field-protocol';
import { WOUT_FIELD_ANGLES_PER_PERIOD, WOUT_FIELD_THETA_COUNT } from '../../common/wout-field-protocol';
import type { WoutSnapshot } from '../../common/wout-protocol';
import { woutRzOffset } from '../../common/wout-protocol';

const NFP = 3;
const ANGLES = WOUT_FIELD_ANGLES_PER_PERIOD;
const THETA = WOUT_FIELD_THETA_COUNT;
const LEVELS = [
    { index: 1, s: 1 / 8 },
    { index: 2, s: 2 / 8 },
    { index: 4, s: 4 / 8 },
    { index: 8, s: 1 }
];

function snapshot(): WoutSnapshot {
    const rz = new Array(ANGLES * THETA * LEVELS.length * 2);
    for (let angle = 0; angle < ANGLES; angle++) {
        for (let theta = 0; theta < THETA; theta++) {
            for (let level = 0; level < LEVELS.length; level++) {
                const offset = woutRzOffset(THETA, LEVELS.length, angle, theta, level);
                rz[offset] = 5 + level + 0.01 * theta + 0.002 * angle;
                rz[offset + 1] = 1 + 0.02 * theta + 0.003 * angle - 0.1 * level;
            }
        }
    }
    return {
        version: 1,
        vtkPath: '/tmp/wout_' + 'a'.repeat(64) + '.vtp',
        nfp: NFP,
        ns: 9,
        periodDeg: 360 / NFP,
        ierFlag: 0,
        levels: LEVELS,
        anglesPerPeriod: ANGLES,
        thetaCount: THETA,
        rz,
        profiles: { s: [0, 1 / 8, 2 / 8, 3 / 8, 4 / 8, 5 / 8, 6 / 8, 7 / 8, 1] },
        warnings: []
    };
}

function field(rows = [1, 2, 4]): WoutField {
    return {
        version: 1,
        digest: 'b'.repeat(64),
        ns: 9,
        nfp: NFP,
        samples: { angles: ANGLES, theta: THETA },
        rows,
        interpolation: 'linear-half-grid',
        unit: 'T',
        magnitudes: Array.from({ length: ANGLES }, (_, angle) =>
            Array.from({ length: THETA }, (_, theta) => rows.map((_, row) => 1 + row + 0.001 * angle + 0.0001 * theta))
        )
    };
}

describe('WOUT field surface geometry', () => {
    it('replicates the matching interior R-Z level by period with wrapped seams', () => {
        const snap = snapshot();
        const data = field();
        const surface = buildWoutFieldSurface(snap, data, 2);
        expect(surface.fieldRowIndex).toBe(1);
        expect(surface.pointCount).toBe(NFP * ANGLES * THETA);
        expect(surface.indices.length).toBe(NFP * ANGLES * THETA * 6);
        expect(surface.triangleCount).toBe(NFP * ANGLES * THETA * 2);
        const levelArrayIndex = snap.levels.findIndex((level) => level.index === 2);
        const pointIndex = (period: number, angle: number, theta: number) => ((period * ANGLES + angle) * THETA + theta) * 3;
        const scalarIndex = (period: number, angle: number, theta: number) => (period * ANGLES + angle) * THETA + theta;
        for (const [period, angle, theta] of [
            [0, 0, 0],
            [0, 0, THETA - 1],
            [0, ANGLES - 1, 0],
            [0, ANGLES - 1, THETA - 1],
            [2, 0, 0],
            [2, ANGLES - 1, THETA - 1]
        ]) {
            const offset = woutRzOffset(THETA, LEVELS.length, angle, theta, levelArrayIndex);
            const r = snap.rz[offset];
            const z = snap.rz[offset + 1];
            const phi = (period * 2 * Math.PI) / NFP + (angle * 2 * Math.PI) / (ANGLES * NFP);
            const index = pointIndex(period, angle, theta);
            expect(surface.positions[index]).toBeCloseTo(r * Math.cos(phi), 5);
            expect(surface.positions[index + 1]).toBeCloseTo(r * Math.sin(phi), 5);
            expect(surface.positions[index + 2]).toBeCloseTo(z, 5);
            expect(surface.scalars[scalarIndex(period, angle, theta)]).toBeCloseTo(data.magnitudes[angle][theta][1], 6);
        }
        // Period copies share identical R-Z coordinates at the same local angle but rotated around Z.
        const p0 = pointIndex(0, 7, 9);
        const p1 = pointIndex(1, 7, 9);
        expect(surface.scalars[scalarIndex(0, 7, 9)]).toBe(surface.scalars[scalarIndex(1, 7, 9)]);
        expect(Math.hypot(surface.positions[p0], surface.positions[p0 + 1])).toBeCloseTo(
            Math.hypot(surface.positions[p1], surface.positions[p1 + 1]),
            5
        );
        expect(surface.positions[p0 + 2]).toBeCloseTo(surface.positions[p1 + 2], 5);
    });

    it('closes both seams in the index buffer and covers every quad once', () => {
        const snap = snapshot();
        const data = field();
        const surface = buildWoutFieldSurface(snap, data, 1);
        const rings = NFP * ANGLES;
        const a = 0;
        const b = THETA; // next ring, same theta
        const c = THETA + 1; // next ring, next theta
        const d = 1; // same ring, next theta
        expect(Array.from(surface.indices.slice(0, 6))).toEqual([a, b, c, a, c, d]);
        const lastRing = rings - 1;
        const lastStart = (lastRing * THETA + (THETA - 1)) * 6;
        const nextRingWrapped = 0;
        const nextThetaWrapped = 0;
        const expectedLast = [
            lastRing * THETA + (THETA - 1),
            nextRingWrapped * THETA + (THETA - 1),
            nextRingWrapped * THETA + nextThetaWrapped,
            lastRing * THETA + (THETA - 1),
            nextRingWrapped * THETA + nextThetaWrapped,
            lastRing * THETA + nextThetaWrapped
        ];
        expect(Array.from(surface.indices.slice(lastStart, lastStart + 6))).toEqual(expectedLast);
        for (const index of surface.indices) {
            expect(index).toBeLessThan(surface.pointCount);
        }
        // Every point participates in at least one triangle (closed torus).
        const seen = new Set<number>(surface.indices);
        expect(seen.size).toBe(surface.pointCount);
    });

    it('rejects boundary/axis surfaces, mismatched field rows and malformed magnitudes', () => {
        const snap = snapshot();
        const data = field();
        expect(() => buildWoutFieldSurface(snap, data, 8)).toThrow(/interior surfaces/);
        expect(() => buildWoutFieldSurface(snap, data, 0)).toThrow(/not one of the loaded/);
        const wrongRows = field([1, 2, 5]);
        expect(() => buildWoutFieldSurface(snap, wrongRows, 1)).toThrow(/interior surfaces/);
        const bad = field();
        const mutable = JSON.parse(JSON.stringify(bad)) as WoutField;
        (mutable.magnitudes[0][0] as number[])[0] = -1;
        expect(() => buildWoutFieldSurface(snap, mutable, 1)).toThrow();
        expect(woutFieldInteriorLevels(snap, data)).toEqual([1, 2, 4]);
    });

    it('computes a fixed global range and handles constant data explicitly', () => {
        const data = field();
        const range = computeWoutFieldRange(data);
        expect(range.constant).toBe(false);
        expect(range.minT).toBeCloseTo(1, 6);
        expect(range.maxT).toBeGreaterThan(2);
        expect(normalizeWoutFieldMagnitude(range.minT, range)).toBe(0);
        expect(normalizeWoutFieldMagnitude(range.maxT, range)).toBe(1);
        expect(normalizeWoutFieldMagnitude(0, range)).toBe(0);
        expect(normalizeWoutFieldMagnitude(100, range)).toBe(1);
        const constant = JSON.parse(JSON.stringify(data)) as WoutField;
        for (let angle = 0; angle < ANGLES; angle++) {
            for (let theta = 0; theta < THETA; theta++) {
                for (let row = 0; row < 3; row++) {
                    (constant.magnitudes[angle][theta] as number[])[row] = 2.5;
                }
            }
        }
        const constRange = computeWoutFieldRange(constant);
        expect(constRange).toEqual({ minT: 2.5, maxT: 2.5, constant: true });
        expect(normalizeWoutFieldMagnitude(1, constRange)).toBe(0.5);
        expect(sampleWoutFieldColor(2.5, constRange)).toEqual(sampleWoutFieldColor(9, constRange));
        const color = sampleWoutFieldColor(1.5, range);
        expect(color.every((channel) => Number.isFinite(channel) && channel >= 0 && channel <= 1)).toBe(true);
        expect(woutFieldLegendGradient()).toMatch(/^linear-gradient\(to right, rgb\(/);
    });
});
