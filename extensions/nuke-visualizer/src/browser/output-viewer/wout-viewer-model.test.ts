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
import { parseNativeVtk } from '../plugins/openmc/widgets/native-vtk/native-vtk-data';
import { woutRzOffset } from '../../common/wout-protocol';
import type { WoutSnapshot } from '../../common/wout-protocol';
import {
    WoutLoadTracker,
    buildWoutChartLayout,
    buildWoutMarkerIndices,
    buildWoutMarkerPositions,
    buildWoutProfilePlot,
    clampWoutStep,
    createWoutViewerState,
    formatWoutDegrees,
    getWoutProfileSeries,
    sampleWoutSection,
    setWoutSelectedLevel,
    setWoutSelectedStep,
    snapWoutStep,
    woutAngleDegrees,
    woutContourPath,
    woutFixedExtents,
    woutPhysicalAzimuthDegrees,
    woutSectionTableRows
} from './wout-viewer-model';

/** Distinct values on every axis so transposed offsets cannot pass. */
function syntheticSnapshot(overrides: Partial<WoutSnapshot> = {}): WoutSnapshot {
    const anglesPerPeriod = 3;
    const thetaCount = 4;
    const levels = [
        { index: 1, s: 0.25 },
        { index: 3, s: 1 }
    ];
    const rz: number[] = [];
    for (let angle = 0; angle < anglesPerPeriod; angle++) {
        for (let theta = 0; theta < thetaCount; theta++) {
            for (let level = 0; level < levels.length; level++) {
                // R/Z vary independently across angle, theta and level.
                rz.push(5 + angle * 0.4 + theta * 0.03 + level * 0.7, -0.5 + angle * 0.2 + theta * 0.011 + level * 0.13);
            }
        }
    }
    return {
        version: 1,
        vtkPath: '/private/nuke-visualizer/wout/derivative.vtp',
        nfp: 3,
        ns: 4,
        periodDeg: 120,
        ierFlag: 0,
        levels,
        anglesPerPeriod,
        thetaCount,
        rz,
        profiles: { s: [0, 1 / 3, 2 / 3, 1] },
        warnings: [],
        ...overrides
    };
}

describe('WOUT section sampling and geometry helpers', () => {
    it('samples each level with the documented angle/theta/level offset ordering', () => {
        const snapshot = syntheticSnapshot();
        const section = sampleWoutSection(snapshot, 1);
        expect(section.step).toBe(1);
        expect(section.angleIndex).toBe(1);
        expect(section.levels).toHaveLength(2);
        for (let level = 0; level < snapshot.levels.length; level++) {
            const expected = snapshot.levels[level];
            const levelSection = section.levels[level];
            expect(levelSection.level).toEqual(expected);
            expect(levelSection.levelIndex).toBe(expected.index);
            expect(levelSection.points).toHaveLength(snapshot.thetaCount);
            for (let theta = 0; theta < snapshot.thetaCount; theta++) {
                const offset = woutRzOffset(snapshot.thetaCount, snapshot.levels.length, 1, theta, level);
                expect(levelSection.points[theta]).toEqual({
                    r: snapshot.rz[offset],
                    z: snapshot.rz[offset + 1]
                });
            }
        }
        const values = new Set(section.levels.flatMap((level) => level.points.map((point) => `${point.r},${point.z}`)));
        expect(values.size).toBe(snapshot.thetaCount * snapshot.levels.length);
        // The end step samples the wrapped start angle while retaining the end azimuth.
        const end = sampleWoutSection(snapshot, snapshot.anglesPerPeriod);
        expect(end.step).toBe(snapshot.anglesPerPeriod);
        expect(end.angleIndex).toBe(0);
        expect(end.angleDegrees).toBe(120);
        expect(end.physicalAzimuthDegrees).toBe(120);
    });

    it('closes every contour path without duplicating the terminal vertex', () => {
        const snapshot = syntheticSnapshot();
        const section = sampleWoutSection(snapshot, 0);
        const extents = woutFixedExtents(snapshot);
        const layout = buildWoutChartLayout(extents);
        for (const level of section.levels) {
            const path = woutContourPath(level.points, layout);
            expect(path.trim().endsWith('Z')).toBe(true);
            expect(path.startsWith('M')).toBe(true);
            const numbers = (path.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
            // Same count as the unique theta samples: no repeated first point at the end.
            expect(numbers).toHaveLength(level.points.length * 2);
        }
    });

    it('computes fixed extents over every level and angle and keeps equal metre scaling', () => {
        const snapshot = syntheticSnapshot();
        let rMin = Infinity;
        let rMax = -Infinity;
        let zMin = Infinity;
        let zMax = -Infinity;
        for (let angle = 0; angle < snapshot.anglesPerPeriod; angle++) {
            for (let theta = 0; theta < snapshot.thetaCount; theta++) {
                for (let level = 0; level < snapshot.levels.length; level++) {
                    const offset = woutRzOffset(snapshot.thetaCount, snapshot.levels.length, angle, theta, level);
                    rMin = Math.min(rMin, snapshot.rz[offset]);
                    rMax = Math.max(rMax, snapshot.rz[offset]);
                    zMin = Math.min(zMin, snapshot.rz[offset + 1]);
                    zMax = Math.max(zMax, snapshot.rz[offset + 1]);
                }
            }
        }
        const extents = woutFixedExtents(snapshot);
        expect(extents).toEqual({ rMin, rMax, zMin, zMax });
        const layout = buildWoutChartLayout(extents);
        expect(layout.pxPerMetre).toBeGreaterThan(0);
        const rDelta = layout.xFor(extents.rMin + 0.5) - layout.xFor(extents.rMin);
        const zDelta = layout.yFor(extents.zMin) - layout.yFor(extents.zMin + 0.5);
        expect(rDelta).toBeCloseTo(layout.pxPerMetre * 0.5, 6);
        expect(zDelta).toBeCloseTo(layout.pxPerMetre * 0.5, 6);
        expect(rDelta).toBeCloseTo(zDelta, 6);
        expect(layout.xFor(extents.rMin)).toBeGreaterThanOrEqual(layout.plotLeft - 1e-6);
        expect(layout.xFor(extents.rMax)).toBeLessThanOrEqual(layout.plotLeft + layout.plotWidth + 1e-6);
        expect(layout.yFor(extents.zMin)).toBeGreaterThanOrEqual(layout.plotTop - 1e-6);
        expect(layout.yFor(extents.zMax)).toBeLessThanOrEqual(layout.plotTop + layout.plotHeight + 1e-6);
        // Fixed limits do not depend on the selected section step.
        const before = JSON.stringify(buildWoutChartLayout(woutFixedExtents(snapshot)).rTicks);
        sampleWoutSection(snapshot, 1);
        const after = JSON.stringify(buildWoutChartLayout(woutFixedExtents(snapshot)).rTicks);
        expect(after).toBe(before);
        expect(layout.rTicks.length).toBeGreaterThanOrEqual(2);
        expect(layout.zTicks.length).toBeGreaterThanOrEqual(2);
        expect(layout.rTicks.every((value) => Number.isFinite(value))).toBe(true);
        expect(layout.zTicks.every((value) => Number.isFinite(value))).toBe(true);
    });

    it('keeps the endpoint physical azimuth distinct while the R-Z shape repeats', () => {
        const snapshot = syntheticSnapshot();
        const start = buildWoutMarkerPositions(snapshot, 0);
        const end = buildWoutMarkerPositions(snapshot, snapshot.anglesPerPeriod);
        expect(start).toHaveLength(snapshot.thetaCount * 3);
        expect(end).toHaveLength(snapshot.thetaCount * 3);
        const phi = (120 * Math.PI) / 180;
        for (let theta = 0; theta < snapshot.thetaCount; theta++) {
            const offset = woutRzOffset(snapshot.thetaCount, snapshot.levels.length, 0, theta, snapshot.levels.length - 1);
            const r = snapshot.rz[offset];
            const z = snapshot.rz[offset + 1];
            expect(end[theta * 3]).toBeCloseTo(r * Math.cos(phi), 5);
            expect(end[theta * 3 + 1]).toBeCloseTo(r * Math.sin(phi), 5);
            expect(end[theta * 3 + 2]).toBeCloseTo(z, 6);
            // The R-Z shape repeats the start angle, while the physical ring moves.
            const startRadius = Math.hypot(start[theta * 3], start[theta * 3 + 1]);
            expect(startRadius).toBeCloseTo(r, 5);
            expect(start[theta * 3 + 2]).toBeCloseTo(z, 6);
        }
        expect(Math.hypot(end[0] - start[0], end[1] - start[1])).toBeGreaterThan(0.1);
        expect(woutPhysicalAzimuthDegrees(snapshot.anglesPerPeriod, snapshot.periodDeg, snapshot.anglesPerPeriod)).toBe(120);
        expect(woutAngleDegrees(snapshot.anglesPerPeriod, snapshot.periodDeg, snapshot.anglesPerPeriod)).toBe(120);

        const onePeriod = syntheticSnapshot({ nfp: 1, periodDeg: 360 });
        const closeStart = buildWoutMarkerPositions(onePeriod, 0);
        const closeEnd = buildWoutMarkerPositions(onePeriod, onePeriod.anglesPerPeriod);
        for (let index = 0; index < closeStart.length; index++) {
            expect(closeEnd[index]).toBeCloseTo(closeStart[index], 4);
        }
    });

    it('builds closed marker segment indices and bounded sampled coordinate rows', () => {
        const snapshot = syntheticSnapshot();
        const indices = buildWoutMarkerIndices(snapshot.thetaCount);
        expect(indices).toHaveLength(snapshot.thetaCount * 2);
        expect([...indices.slice(0, 2)]).toEqual([0, 1]);
        expect([...indices.slice(-2)]).toEqual([snapshot.thetaCount - 1, 0]);
        const rows = woutSectionTableRows(sampleWoutSection(snapshot, 1));
        expect(rows.slice(0, 4).map((row) => row.thetaDegrees)).toEqual([0, 90, 180, 270]);
        expect(rows.length).toBeLessThanOrEqual(16);
        expect(rows.length).toBeGreaterThanOrEqual(4);
        expect(rows[0]).toMatchObject({ levelIndex: snapshot.levels[0].index, s: snapshot.levels[0].s });
        expect(Number.isFinite(rows[0].r)).toBe(true);
        expect(Number.isFinite(rows[0].z)).toBe(true);
    });
});

describe('WOUT angle controls and state', () => {
    it('snaps steps within [0, anglesPerPeriod] without collapsing the end into the start', () => {
        expect(clampWoutStep(-2, 72)).toBe(0);
        expect(clampWoutStep(100, 72)).toBe(72);
        expect(clampWoutStep(72, 72)).toBe(72);
        expect(snapWoutStep(0, 120, 72)).toBe(0);
        expect(snapWoutStep(60, 120, 72)).toBe(36);
        expect(snapWoutStep(120, 120, 72)).toBe(72);
        expect(snapWoutStep(58, 120, 72)).toBe(35);
        expect(snapWoutStep(-15, 120, 72)).toBe(0);
        expect(snapWoutStep(240, 120, 72)).toBe(72);
        expect(snapWoutStep(Number.NaN, 120, 72)).toBeUndefined();
        expect(snapWoutStep(Number.POSITIVE_INFINITY, 120, 72)).toBeUndefined();
        expect(woutAngleDegrees(1, 120, 72)).toBeCloseTo(120 / 72, 12);
        expect(woutAngleDegrees(72, 120, 72)).toBe(120);
        expect(woutAngleDegrees(0, 120, 72)).toBe(0);
        expect(formatWoutDegrees(0)).toBe('0');
        expect(formatWoutDegrees(-0)).toBe('0');
        expect(formatWoutDegrees(60)).toBe('60');
        expect(formatWoutDegrees(120)).toBe('120');
        expect(formatWoutDegrees(120 / 72)).toBe('1.67');
        expect(formatWoutDegrees(10 / 3)).toBe('3.33');
        // All 72 steps have distinct display labels at two-decimal display precision.
        const labels = new Set(Array.from({ length: 73 }, (_value, step) => formatWoutDegrees(woutAngleDegrees(step, 120, 72))));
        expect(labels.size).toBe(73);
    });

    it('keeps independent per-editor state objects and clamps edits', () => {
        const first = createWoutViewerState();
        const second = createWoutViewerState();
        const moved = setWoutSelectedStep(first, 40, 72);
        expect(first).toEqual({ selectedStep: 0, selectedLevel: 0 });
        expect(moved).toEqual({ selectedStep: 40, selectedLevel: 0 });
        expect(second).toEqual({ selectedStep: 0, selectedLevel: 0 });
        expect(setWoutSelectedStep(moved, 90, 72).selectedStep).toBe(72);
        const leveled = setWoutSelectedLevel(moved, 3, 4);
        expect(leveled).toEqual({ selectedStep: 40, selectedLevel: 3 });
        expect(moved.selectedLevel).toBe(0);
        expect(setWoutSelectedLevel(moved, -1, 4).selectedLevel).toBe(0);
        expect(setWoutSelectedLevel(moved, 99, 4).selectedLevel).toBe(3);
    });
});

describe('WOUT profiles', () => {
    it('preserves full-grid values including small signed numbers and independent axes', () => {
        const snapshot = syntheticSnapshot({
            profiles: {
                s: [0, 0.25, 0.5, 1],
                iotaf: [-0.02, -0.001, 0.7, 0.8],
                presf: [100_000, 50_000.5, 12.25, -0.5]
            }
        });
        const iota = getWoutProfileSeries(snapshot, 'iotaf');
        expect(iota.available).toBe(true);
        expect(iota.label).toBe('Rotational transform');
        expect(iota.unit).toBe('dimensionless');
        expect(iota.values).toEqual([-0.02, -0.001, 0.7, 0.8]);
        expect(iota.s).toEqual([0, 0.25, 0.5, 1]);
        const pressure = getWoutProfileSeries(snapshot, 'presf');
        expect(pressure.available).toBe(true);
        expect(pressure.label).toBe('Pressure');
        expect(pressure.unit).toBe('Pa');
        expect(pressure.values).toEqual([100_000, 50_000.5, 12.25, -0.5]);
        const iotaPlot = buildWoutProfilePlot(iota)!;
        const pressurePlot = buildWoutProfilePlot(pressure)!;
        expect(iotaPlot.min).toBe(-0.02);
        expect(iotaPlot.max).toBe(0.8);
        expect(pressurePlot.min).toBe(-0.5);
        expect(pressurePlot.max).toBe(100_000);
        expect(iotaPlot.path).toBeTruthy();
        expect(pressurePlot.path).toBeTruthy();
        expect(iotaPlot.path!.trim().endsWith('Z')).toBe(false);
        expect(iotaPlot.yTicks.length).toBeGreaterThanOrEqual(2);
        expect(iotaPlot.xTicks).toEqual(expect.arrayContaining([0, 0.5, 1]));
    });

    it('keeps profile row inputs and plotted payloads stable across sweep steps', () => {
        const snapshot = syntheticSnapshot({
            profiles: {
                s: [0, 0.25, 0.5, 1],
                iotaf: [-0.02, -0.001, 0.7, 0.8],
                presf: [100_000, 50_000.5, 12.25, -0.5]
            }
        });
        const stepZero = sampleWoutSection(snapshot, 0);
        const stepMiddle = sampleWoutSection(snapshot, 2);
        const stepEnd = sampleWoutSection(snapshot, snapshot.anglesPerPeriod);
        const rows = (section: typeof stepZero): number[] => section.levels.map((level) => level.levelIndex);
        expect(rows(stepZero)).toEqual(rows(stepMiddle));
        expect(rows(stepZero)).toEqual(rows(stepEnd));
        for (const key of ['iotaf', 'presf'] as const) {
            const before = getWoutProfileSeries(snapshot, key);
            const after = getWoutProfileSeries(snapshot, key);
            expect(after).toEqual(before);
            expect(buildWoutProfilePlot(after)?.path).toBe(buildWoutProfilePlot(before)?.path);
        }
        // Profile chart props use the shared snapshot reference and selected-level row, never selectedStep.
        for (const section of [stepZero, stepMiddle, stepEnd]) {
            expect(section.levels[0].level).toBe(snapshot.levels[0]);
            expect(section.levels[1].level).toBe(snapshot.levels[1]);
        }
    });

    it('marks omitted or malformed profile arrays unavailable without fabricating curves', () => {
        const missing = syntheticSnapshot();
        for (const key of ['iotaf', 'presf'] as const) {
            const series = getWoutProfileSeries(missing, key);
            expect(series.available).toBe(false);
            expect(series.reason).toMatch(/unavailable/i);
            expect(series.values).toEqual([]);
            expect(buildWoutProfilePlot(series)).toBeUndefined();
        }
        const malformed = syntheticSnapshot({
            profiles: {
                s: [0, 0.5, 1],
                iotaf: [0.7, Number.NaN, 0.9],
                presf: [1, 2]
            }
        });
        for (const key of ['iotaf', 'presf'] as const) {
            const series = getWoutProfileSeries(malformed, key);
            expect(series.available).toBe(false);
            expect(series.reason).toMatch(/unavailable/i);
            expect(buildWoutProfilePlot(series)).toBeUndefined();
        }
        const partial = syntheticSnapshot({
            profiles: { s: [0, 0.5, 1], iotaf: [-0.1, 0.2, 0.3] }
        });
        expect(getWoutProfileSeries(partial, 'iotaf').available).toBe(true);
        expect(getWoutProfileSeries(partial, 'presf').available).toBe(false);
    });
});

describe('WOUT load generation and parser refusal', () => {
    it('invalidates earlier generations on supersession, source change and disposal', () => {
        const tracker = new WoutLoadTracker();
        tracker.setSource('/workspace/wout_one.nc');
        const first = tracker.start()!;
        expect(tracker.isCurrent(first)).toBe(true);
        const second = tracker.start()!;
        expect(tracker.isCurrent(first)).toBe(false);
        expect(tracker.isCurrent(second)).toBe(true);
        tracker.setSource('/workspace/wout_two.nc');
        expect(tracker.isCurrent(second)).toBe(false);
        const third = tracker.start()!;
        expect(tracker.isCurrent(third)).toBe(true);
        tracker.setSource('/workspace/wout_two.nc');
        expect(tracker.isCurrent(third)).toBe(false);
        const fourth = tracker.start()!;
        tracker.dispose();
        expect(tracker.isCurrent(fourth)).toBe(false);
        expect(tracker.start()).toBeUndefined();
    });

    it('refuses non-VTK derivative payloads before installation', async () => {
        await expect(parseNativeVtk('not a vtk dataset', '.vtp')).rejects.toThrow(/VTK/);
        await expect(parseNativeVtk('<VTKFile type="PolyData"><PolyData></VTKFile>', '.vtp')).rejects.toThrow();
    });
});
