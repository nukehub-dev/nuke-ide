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

/**
 * Pure geometry, section, profile and load-generation helpers for the VMEC
 * equilibrium viewer. No React, three.js, DOM or Theia imports here so the
 * exact sampling and display state stay unit-testable in Node.
 *
 * All coordinates come from the bounded v1 snapshot `rz` buffer; profiles use
 * only the stored full-grid rows and are never interpolated or fabricated.
 *
 * @module nuke-visualizer/browser/output-viewer
 */

import { woutRzOffset } from '../../common/wout-protocol';
import type { WoutLevel, WoutSnapshot } from '../../common/wout-protocol';

export interface WoutPoint2D {
    readonly r: number;
    readonly z: number;
}

export interface WoutSectionLevel {
    /** Radial row index from the snapshot level (for example 1..ns-1). */
    readonly levelIndex: number;
    /** Zero-based position in the selected level list. */
    readonly arrayIndex: number;
    readonly level: WoutLevel;
    readonly points: readonly WoutPoint2D[];
}

export interface WoutSection {
    readonly step: number;
    readonly angleIndex: number;
    readonly angleDegrees: number;
    readonly physicalAzimuthDegrees: number;
    readonly levels: readonly WoutSectionLevel[];
}

export interface WoutExtents {
    readonly rMin: number;
    readonly rMax: number;
    readonly zMin: number;
    readonly zMax: number;
}

export interface WoutChartLayout {
    readonly width: number;
    readonly height: number;
    readonly plotLeft: number;
    readonly plotTop: number;
    readonly plotWidth: number;
    readonly plotHeight: number;
    readonly rMin: number;
    readonly rMax: number;
    readonly zMin: number;
    readonly zMax: number;
    readonly pxPerMetre: number;
    readonly rTicks: readonly number[];
    readonly zTicks: readonly number[];
    readonly rTickStep: number;
    readonly zTickStep: number;
    readonly xFor: (r: number) => number;
    readonly yFor: (z: number) => number;
}

export interface WoutViewerState {
    readonly selectedStep: number;
    readonly selectedLevel: number;
}

export interface WoutLoadToken {
    readonly sourcePath: string;
    readonly generation: number;
}

export type WoutProfileKey = 'iotaf' | 'presf';

export interface WoutProfileSeries {
    readonly key: WoutProfileKey;
    readonly label: 'Rotational transform' | 'Pressure';
    readonly symbol: 'ι' | 'p';
    readonly unit: 'dimensionless' | 'Pa';
    readonly available: boolean;
    readonly reason?: string;
    readonly s: readonly number[];
    readonly values: readonly number[];
}

export interface WoutProfilePlot {
    readonly width: number;
    readonly height: number;
    readonly plotLeft: number;
    readonly plotTop: number;
    readonly plotWidth: number;
    readonly plotHeight: number;
    readonly min: number;
    readonly max: number;
    readonly xTicks: readonly number[];
    readonly yTicks: readonly number[];
    readonly path: string;
    readonly points: readonly { readonly s: number; readonly value: number; readonly x: number; readonly y: number }[];
}

export interface WoutSectionTableRow {
    readonly levelIndex: number;
    readonly levelNumber: number;
    readonly s: number;
    readonly thetaDegrees: number;
    readonly r: number;
    readonly z: number;
}

export const WOUT_CHART_DIMENSIONS = {
    width: 348,
    height: 318,
    marginLeft: 54,
    marginRight: 20,
    marginTop: 12,
    marginBottom: 44
} as const;

/** Clamp a selected step to an integer in [0, anglesPerPeriod]. */
export function clampWoutStep(step: number, anglesPerPeriod: number): number {
    const max = Number.isFinite(anglesPerPeriod) && anglesPerPeriod > 0 ? Math.floor(anglesPerPeriod) : 0;
    if (!Number.isFinite(step)) {
        return step === Number.POSITIVE_INFINITY ? max : 0;
    }
    return Math.min(max, Math.max(0, Math.round(step)));
}

/** Actual degrees for one selected step (never rounded). */
export function woutAngleDegrees(step: number, periodDeg: number, anglesPerPeriod: number): number {
    if (!Number.isFinite(periodDeg) || !Number.isFinite(anglesPerPeriod) || anglesPerPeriod <= 0) {
        return 0;
    }
    const max = Math.floor(anglesPerPeriod);
    const clamped = Math.min(max, Math.max(0, step));
    return (clamped * periodDeg) / anglesPerPeriod;
}

/**
 * Physical azimuth of the section marker in degrees: the end step retains
 * the full period azimuth (for example 120° for nfp=3) instead of wrapping to
 * the start, so the ring stays on the physical end boundary.
 */
export function woutPhysicalAzimuthDegrees(step: number, periodDeg: number, anglesPerPeriod: number): number {
    return woutAngleDegrees(step, periodDeg, anglesPerPeriod);
}

/** Snap arbitrary degrees to the nearest discrete step, clamped to the full range. */
export function snapWoutStep(degrees: number, periodDeg: number, anglesPerPeriod: number): number | undefined {
    if (
        !Number.isFinite(degrees) ||
        !Number.isFinite(periodDeg) ||
        periodDeg <= 0 ||
        !Number.isFinite(anglesPerPeriod) ||
        anglesPerPeriod <= 0
    ) {
        return undefined;
    }
    const max = Math.floor(anglesPerPeriod);
    const stepDegrees = periodDeg / anglesPerPeriod;
    const clamped = Math.min(periodDeg, Math.max(0, degrees));
    return Math.min(max, Math.max(0, Math.round(clamped / stepDegrees)));
}

/**
 * Display-only angle rounding: two decimals with trimmed trailing zeros so all
 * 72 steps remain distinct while 0/60/120 render as `0`/`60`/`120`.
 */
export function formatWoutDegrees(value: number): string {
    if (!Number.isFinite(value)) {
        return '0';
    }
    const rounded = Number(value.toFixed(2));
    const normalized = Object.is(rounded, -0) ? 0 : rounded;
    return String(normalized);
}

/** Bounded display number preserving small signed values (4 decimals, trimmed). */
export function formatWoutNumber(value: number, decimals = 4): string {
    if (!Number.isFinite(value)) {
        return '—';
    }
    if (value !== 0 && (Math.abs(value) < 10 ** -decimals || Math.abs(value) >= 1e7)) {
        return value.toExponential(3);
    }
    const rounded = Number(value.toFixed(decimals));
    const normalized = Object.is(rounded, -0) ? 0 : rounded;
    return String(normalized);
}

/** Sample all selected levels for one step using the exact flat-buffer offsets. */
export function sampleWoutSection(snapshot: WoutSnapshot, step: number): WoutSection {
    const anglesPerPeriod = snapshot.anglesPerPeriod;
    const clampedStep = clampWoutStep(step, anglesPerPeriod);
    const angleIndex = anglesPerPeriod > 0 ? clampedStep % anglesPerPeriod : 0;
    const levelCount = snapshot.levels.length;
    const thetaCount = snapshot.thetaCount;
    const levels: WoutSectionLevel[] = snapshot.levels.map((level, arrayIndex) => {
        const points: WoutPoint2D[] = new Array(thetaCount);
        for (let theta = 0; theta < thetaCount; theta++) {
            const offset = woutRzOffset(thetaCount, levelCount, angleIndex, theta, arrayIndex);
            points[theta] = {
                r: snapshot.rz[offset] ?? 0,
                z: snapshot.rz[offset + 1] ?? 0
            };
        }
        return {
            levelIndex: level.index,
            arrayIndex,
            level,
            points
        };
    });
    return {
        step: clampedStep,
        angleIndex,
        angleDegrees: woutAngleDegrees(clampedStep, snapshot.periodDeg, anglesPerPeriod),
        physicalAzimuthDegrees: woutPhysicalAzimuthDegrees(clampedStep, snapshot.periodDeg, anglesPerPeriod),
        levels
    };
}

/** Fixed R/Z extents enclosing every angle, theta sample and selected level. */
export function woutFixedExtents(snapshot: WoutSnapshot): WoutExtents {
    let rMin = Number.POSITIVE_INFINITY;
    let rMax = Number.NEGATIVE_INFINITY;
    let zMin = Number.POSITIVE_INFINITY;
    let zMax = Number.NEGATIVE_INFINITY;
    for (let index = 0; index + 1 < snapshot.rz.length; index += 2) {
        const r = snapshot.rz[index];
        const z = snapshot.rz[index + 1];
        if (!Number.isFinite(r) || !Number.isFinite(z)) {
            continue;
        }
        if (r < rMin) rMin = r;
        if (r > rMax) rMax = r;
        if (z < zMin) zMin = z;
        if (z > zMax) zMax = z;
    }
    if (!Number.isFinite(rMin)) {
        return { rMin: 0, rMax: 1, zMin: 0, zMax: 1 };
    }
    return { rMin, rMax, zMin, zMax };
}

function niceTickStep(span: number, target: number): number {
    if (!Number.isFinite(span) || span <= 0) {
        return 1;
    }
    const raw = span / Math.max(1, target);
    const exponent = Math.floor(Math.log10(raw));
    const fraction = raw / Math.pow(10, exponent);
    const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10;
    return nice * Math.pow(10, exponent);
}

function buildTicks(min: number, max: number, target = 5): { ticks: number[]; step: number } {
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
        return { ticks: [0, 1], step: 1 };
    }
    if (min === max) {
        return { ticks: [min], step: 1 };
    }
    const step = niceTickStep(max - min, target);
    const start = Math.ceil(min / step - 1e-9) * step;
    const ticks: number[] = [];
    for (let value = start; value <= max + step * 1e-9 && ticks.length < 24; value += step) {
        const precision = Math.max(0, Math.min(12, -Math.floor(Math.log10(step)) + 2));
        ticks.push(Number(value.toFixed(precision)));
    }
    if (ticks.length === 0) {
        ticks.push(min, max);
    } else if (ticks.length === 1 && min !== max) {
        ticks.unshift(Number(min.toFixed(6)));
        ticks.push(Number(max.toFixed(6)));
    }
    return { ticks, step };
}

/** Fixed equal-scale chart mapping for the R–Z cross-section. */
export function buildWoutChartLayout(
    extents: WoutExtents,
    width: number = WOUT_CHART_DIMENSIONS.width,
    height: number = WOUT_CHART_DIMENSIONS.height
): WoutChartLayout {
    const marginLeft = WOUT_CHART_DIMENSIONS.marginLeft;
    const marginRight = WOUT_CHART_DIMENSIONS.marginRight;
    const marginTop = WOUT_CHART_DIMENSIONS.marginTop;
    const marginBottom = WOUT_CHART_DIMENSIONS.marginBottom;
    const availableWidth = Math.max(1, width - marginLeft - marginRight);
    const availableHeight = Math.max(1, height - marginTop - marginBottom);
    const rawRSpan = Math.max(1e-9, extents.rMax - extents.rMin);
    const rawZSpan = Math.max(1e-9, extents.zMax - extents.zMin);
    // Fixed 6% breathing room around the data so boundary strokes stay inside.
    const rSpan = rawRSpan * 1.06;
    const zSpan = rawZSpan * 1.06;
    const rCenter = (extents.rMin + extents.rMax) / 2;
    const zCenter = (extents.zMin + extents.zMax) / 2;
    const rMin = rCenter - rSpan / 2;
    const rMax = rCenter + rSpan / 2;
    const zMin = zCenter - zSpan / 2;
    const zMax = zCenter + zSpan / 2;
    const pxPerMetre = Math.min(availableWidth / rSpan, availableHeight / zSpan);
    const plotWidth = rSpan * pxPerMetre;
    const plotHeight = zSpan * pxPerMetre;
    const plotLeft = marginLeft + (availableWidth - plotWidth) / 2;
    const plotTop = marginTop + (availableHeight - plotHeight) / 2;
    const xFor = (r: number): number => plotLeft + ((r - rMin) / (rMax - rMin)) * plotWidth;
    const yFor = (z: number): number => plotTop + plotHeight - ((z - zMin) / (zMax - zMin)) * plotHeight;
    const rAxis = buildTicks(rMin, rMax, 5);
    const zAxis = buildTicks(zMin, zMax, 5);
    return {
        width,
        height,
        plotLeft,
        plotTop,
        plotWidth,
        plotHeight,
        rMin,
        rMax,
        zMin,
        zMax,
        pxPerMetre,
        rTicks: rAxis.ticks,
        zTicks: zAxis.ticks,
        rTickStep: rAxis.step,
        zTickStep: zAxis.step,
        xFor,
        yFor
    };
}

function pathNumber(value: number): string {
    if (!Number.isFinite(value)) {
        return '0';
    }
    const rounded = Number(value.toFixed(3));
    return String(Object.is(rounded, -0) ? 0 : rounded);
}

/** Closed contour path: one path command per unique theta sample plus `Z`. */
export function woutContourPath(points: readonly WoutPoint2D[], layout: WoutChartLayout): string {
    if (points.length === 0) {
        return '';
    }
    const commands = points.map((point, index) => {
        const command = index === 0 ? 'M' : 'L';
        return `${command}${pathNumber(layout.xFor(point.r))} ${pathNumber(layout.yFor(point.z))}`;
    });
    return `${commands.join(' ')} Z`;
}

/** Physical 3D boundary ring positions in metres for one selected step. */
export function buildWoutMarkerPositions(snapshot: WoutSnapshot, step: number): Float32Array {
    const thetaCount = snapshot.thetaCount;
    const levelCount = snapshot.levels.length;
    if (thetaCount <= 0 || levelCount <= 0) {
        return new Float32Array(0);
    }
    const anglesPerPeriod = snapshot.anglesPerPeriod;
    const clamped = clampWoutStep(step, anglesPerPeriod);
    const angleIndex = anglesPerPeriod > 0 ? clamped % anglesPerPeriod : 0;
    const physicalDegrees = woutPhysicalAzimuthDegrees(clamped, snapshot.periodDeg, anglesPerPeriod);
    const phi = (physicalDegrees * Math.PI) / 180;
    const cosPhi = Math.cos(phi);
    const sinPhi = Math.sin(phi);
    const boundaryArrayIndex = levelCount - 1;
    const positions = new Float32Array(thetaCount * 3);
    for (let theta = 0; theta < thetaCount; theta++) {
        const offset = woutRzOffset(thetaCount, levelCount, angleIndex, theta, boundaryArrayIndex);
        const r = snapshot.rz[offset] ?? 0;
        const z = snapshot.rz[offset + 1] ?? 0;
        positions[theta * 3] = r * cosPhi;
        positions[theta * 3 + 1] = r * sinPhi;
        positions[theta * 3 + 2] = z;
    }
    return positions;
}

/** Closed line-segment index pairs for the ring (last sample connects to first). */
export function buildWoutMarkerIndices(thetaCount: number): Uint32Array {
    if (thetaCount <= 0) {
        return new Uint32Array(0);
    }
    const indices = new Uint32Array(thetaCount * 2);
    for (let theta = 0; theta < thetaCount; theta++) {
        indices[theta * 2] = theta;
        indices[theta * 2 + 1] = (theta + 1) % thetaCount;
    }
    return indices;
}

function profileInfo(key: WoutProfileKey): Pick<WoutProfileSeries, 'label' | 'symbol' | 'unit'> {
    return key === 'iotaf'
        ? { label: 'Rotational transform', symbol: 'ι', unit: 'dimensionless' }
        : { label: 'Pressure', symbol: 'p', unit: 'Pa' };
}

/** Validate and expose one full-grid stored profile, or an explicit unavailable result. */
export function getWoutProfileSeries(snapshot: WoutSnapshot, key: WoutProfileKey): WoutProfileSeries {
    const info = profileInfo(key);
    const unavailable = (reason = 'Unavailable in this file'): WoutProfileSeries => ({
        key,
        ...info,
        available: false,
        reason,
        s: [],
        values: []
    });
    const s = snapshot.profiles?.s;
    const raw = snapshot.profiles?.[key];
    if (!Array.isArray(s) || s.length === 0 || !Array.isArray(raw)) {
        return unavailable();
    }
    if (raw.length !== s.length) {
        return unavailable('Unavailable in this file (profile length does not match the radius grid)');
    }
    if (!s.every((value) => Number.isFinite(value)) || !raw.every((value) => Number.isFinite(value))) {
        return unavailable('Unavailable in this file (profile values are not finite)');
    }
    if (s[0] !== 0 || s[s.length - 1] !== 1 || s.some((value, index) => index > 0 && !(value > s[index - 1]))) {
        return unavailable('Unavailable in this file (invalid radius grid)');
    }
    return {
        key,
        ...info,
        available: true,
        s: [...s],
        values: [...raw]
    };
}

/** Build one local profile chart with its own independent y-axis extent. */
export function buildWoutProfilePlot(series: WoutProfileSeries, width: number = 348, height: number = 126): WoutProfilePlot | undefined {
    if (!series.available || series.values.length === 0 || series.s.length !== series.values.length) {
        return undefined;
    }
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    for (const value of series.values) {
        if (!Number.isFinite(value)) {
            return undefined;
        }
        if (value < min) min = value;
        if (value > max) max = value;
    }
    if (min === max) {
        const pad = Math.max(1e-9, Math.abs(min) * 0.1);
        min -= pad;
        max += pad;
    }
    const plotLeft = 68;
    const plotTop = 12;
    const plotWidth = Math.max(1, width - plotLeft - 24);
    const plotHeight = Math.max(1, height - plotTop - 24);
    const xFor = (s: number): number => plotLeft + s * plotWidth;
    const yFor = (value: number): number => plotTop + plotHeight - ((value - min) / (max - min)) * plotHeight;
    const points = series.s.map((s, index) => {
        const value = series.values[index] ?? 0;
        return { s, value, x: xFor(s), y: yFor(value) };
    });
    const path =
        points.length === 0
            ? ''
            : points.map((point, index) => `${index === 0 ? 'M' : 'L'}${pathNumber(point.x)} ${pathNumber(point.y)}`).join(' ');
    const yAxis = buildTicks(min, max, 3);
    return {
        width,
        height,
        plotLeft,
        plotTop,
        plotWidth,
        plotHeight,
        min,
        max,
        xTicks: [0, 0.5, 1],
        yTicks: yAxis.ticks,
        path,
        points
    };
}

/** Bounded sampled coordinates for the accessible section table. */
export function woutSectionTableRows(section: WoutSection, maxThetaSamples = 4): WoutSectionTableRow[] {
    const thetaCount = section.levels[0]?.points.length ?? 0;
    if (thetaCount <= 0) {
        return [];
    }
    // Theta is periodic. Sample the four quadrants without duplicating the seam.
    const sampleCount = Math.max(1, Math.min(maxThetaSamples, thetaCount));
    const thetaIndices = Array.from({ length: sampleCount }, (_, index) => Math.floor((index * thetaCount) / sampleCount));
    const rows: WoutSectionTableRow[] = [];
    for (const level of section.levels) {
        for (const thetaIndex of thetaIndices) {
            const point = level.points[thetaIndex];
            if (!point) {
                continue;
            }
            rows.push({
                levelIndex: level.levelIndex,
                levelNumber: level.arrayIndex + 1,
                s: level.level.s,
                thetaDegrees: (thetaIndex * 360) / thetaCount,
                r: point.r,
                z: point.z
            });
        }
    }
    return rows;
}

/** Display-safe numeric tick label (no exponent notation that breaks numeric parsing). */
export function formatWoutTick(value: number, step: number): string {
    if (!Number.isFinite(value)) {
        return '0';
    }
    const decimals = Math.max(0, Math.min(8, -Math.floor(Math.log10(Math.abs(step) > 0 ? Math.abs(step) : 1))));
    const rounded = Number(value.toFixed(decimals));
    return String(Object.is(rounded, -0) ? 0 : rounded);
}

export function createWoutViewerState(): WoutViewerState {
    return { selectedStep: 0, selectedLevel: 0 };
}

export function setWoutSelectedStep(state: WoutViewerState, step: number, anglesPerPeriod: number): WoutViewerState {
    const selectedStep = clampWoutStep(step, anglesPerPeriod);
    return selectedStep === state.selectedStep ? state : { ...state, selectedStep };
}

export function setWoutSelectedLevel(state: WoutViewerState, level: number, levelCount: number): WoutViewerState {
    const max = Math.max(0, levelCount - 1);
    const selectedLevel = Number.isFinite(level) ? Math.min(max, Math.max(0, Math.round(level))) : 0;
    return selectedLevel === state.selectedLevel ? state : { ...state, selectedLevel };
}

/**
 * Monotonic async load guard: every source bind, reload, supersession and
 * disposal bumps the generation so late conversion/read/parse replies can
 * never install over a newer success.
 */
export class WoutLoadTracker {
    private sourcePath: string | undefined;
    private generation = 0;
    private disposed = false;

    get currentSourcePath(): string | undefined {
        return this.sourcePath;
    }

    /** Monotonic source/generation counter for export and stale-result guards. */
    get currentGeneration(): number {
        return this.generation;
    }

    setSource(sourcePath: string | undefined): void {
        this.sourcePath = sourcePath;
        this.generation++;
    }

    start(): WoutLoadToken | undefined {
        if (this.disposed || !this.sourcePath) {
            return undefined;
        }
        return { sourcePath: this.sourcePath, generation: ++this.generation };
    }

    isCurrent(token: WoutLoadToken | undefined): boolean {
        return !!token && !this.disposed && token.generation === this.generation && token.sourcePath === this.sourcePath;
    }

    invalidate(): void {
        this.generation++;
    }

    dispose(): void {
        this.disposed = true;
        this.generation++;
    }
}
