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
// POSSIBILITY OF SUCH DAMAGE. SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

/**
 * Pure chart view-domain and hover helpers for the local SVG chart renderer.
 *
 * Zoom and pan operate in the chart's visible data domain (optionally in
 * log10 space for log axes), are clamped to the full data bounds and never
 * modify the parsed data or notebook. Hover selection is deterministic: the
 * pointer snaps to the nearest rendered x sample and reports each series'
 * nearest value so tooltips stay consistent with the drawn chart.
 */

export interface ChartDomain {
    readonly xMin: number;
    readonly xMax: number;
    readonly yMin: number;
    readonly yMax: number;
}

export interface ChartZoomOptions {
    readonly factor: number;
    readonly focusX: number;
    readonly focusY: number;
    readonly logX?: boolean;
    readonly logY?: boolean;
}

export interface ChartPanOptions {
    readonly dxFraction: number;
    readonly dyFraction: number;
    readonly logX?: boolean;
    readonly logY?: boolean;
}

export interface ChartHoverPoint {
    readonly traceIndex: number;
    readonly traceName: string;
    readonly sampleIndex: number;
    readonly xValue: number | string | null;
    readonly yValue: number;
    readonly px: number;
    readonly py: number;
}

export interface ChartHoverEntry {
    readonly traceIndex: number;
    readonly traceName: string;
    readonly sampleIndex: number;
    readonly xValue: number | string | null;
    readonly yValue: number;
    readonly px: number;
    readonly py: number;
}

export interface ChartHoverReadout {
    readonly px: number;
    readonly xValue: number | string | null;
    readonly entries: readonly ChartHoverEntry[];
}

const MIN_SPAN_FACTOR = 1e-9;

function clamp(value: number, minimum: number, maximum: number): number {
    return Math.min(maximum, Math.max(minimum, value));
}

function axisToSpace(value: number, log: boolean): number {
    return log ? Math.log10(value) : value;
}

function axisFromSpace(value: number, log: boolean): number {
    return log ? Math.pow(10, value) : value;
}

function positiveInfinityFallback(value: number): number {
    return Number.isFinite(value) ? value : 0;
}

function clampAxisRange(min: number, max: number, boundMin: number, boundMax: number): readonly [number, number] {
    const fullSpan = boundMax - boundMin;
    if (!Number.isFinite(fullSpan) || fullSpan <= 0) {
        return [boundMin, boundMax];
    }
    let nextMin = positiveInfinityFallback(min);
    let nextMax = positiveInfinityFallback(max);
    if (!(nextMax > nextMin)) {
        const middle = (nextMin + nextMax) / 2;
        nextMin = middle - fullSpan / 2;
        nextMax = middle + fullSpan / 2;
    }
    let span = nextMax - nextMin;
    if (span >= fullSpan * (1 - MIN_SPAN_FACTOR)) {
        return [boundMin, boundMax];
    }
    const minSpan = Math.max(fullSpan * MIN_SPAN_FACTOR, 1e-12);
    if (span < minSpan) {
        const middle = clamp((nextMin + nextMax) / 2, boundMin, boundMax);
        nextMin = middle - minSpan / 2;
        nextMax = middle + minSpan / 2;
        span = nextMax - nextMin;
    }
    if (nextMin < boundMin) {
        nextMin = boundMin;
        nextMax = boundMin + span;
    }
    if (nextMax > boundMax) {
        nextMax = boundMax;
        nextMin = boundMax - span;
    }
    if (nextMin < boundMin) {
        nextMin = boundMin;
    }
    if (nextMax > boundMax) {
        nextMax = boundMax;
    }
    return [nextMin, nextMax];
}

function zoomAxis(
    min: number,
    max: number,
    boundMin: number,
    boundMax: number,
    focus: number,
    factor: number,
    log: boolean
): readonly [number, number] {
    const validLog = log && min > 0 && max > 0 && boundMin > 0 && boundMax > 0;
    const scaledMin = validLog ? axisToSpace(min, true) : min;
    const scaledMax = validLog ? axisToSpace(max, true) : max;
    const scaledBoundMin = validLog ? axisToSpace(boundMin, true) : boundMin;
    const scaledBoundMax = validLog ? axisToSpace(boundMax, true) : boundMax;
    const span = scaledMax - scaledMin;
    if (!Number.isFinite(span) || span <= 0) {
        return [boundMin, boundMax];
    }
    const safeFactor = Number.isFinite(factor) && factor > 0 ? clamp(factor, 0.05, 20) : 1;
    const safeFocus = clamp(Number.isFinite(focus) ? focus : 0.5, 0, 1);
    const focusValue = scaledMin + safeFocus * span;
    const nextSpan = span / safeFactor;
    const minSpace = focusValue - safeFocus * nextSpan;
    const maxSpace = minSpace + nextSpan;
    const [clampedMin, clampedMax] = clampAxisRange(minSpace, maxSpace, scaledBoundMin, scaledBoundMax);
    const backMin = validLog ? axisFromSpace(clampedMin, true) : clampedMin;
    const backMax = validLog ? axisFromSpace(clampedMax, true) : clampedMax;
    if (!Number.isFinite(backMin) || !Number.isFinite(backMax) || !(backMax > backMin)) {
        return [boundMin, boundMax];
    }
    return [backMin, backMax];
}

function panAxis(min: number, max: number, boundMin: number, boundMax: number, fraction: number, log: boolean): readonly [number, number] {
    const validLog = log && min > 0 && max > 0 && boundMin > 0 && boundMax > 0;
    const scaledMin = validLog ? axisToSpace(min, true) : min;
    const scaledMax = validLog ? axisToSpace(max, true) : max;
    const scaledBoundMin = validLog ? axisToSpace(boundMin, true) : boundMin;
    const scaledBoundMax = validLog ? axisToSpace(boundMax, true) : boundMax;
    const span = scaledMax - scaledMin;
    if (!Number.isFinite(span) || span <= 0) {
        return [boundMin, boundMax];
    }
    const safeFraction = Number.isFinite(fraction) ? fraction : 0;
    const shift = safeFraction * span;
    const [clampedMin, clampedMax] = clampAxisRange(scaledMin + shift, scaledMax + shift, scaledBoundMin, scaledBoundMax);
    const backMin = validLog ? axisFromSpace(clampedMin, true) : clampedMin;
    const backMax = validLog ? axisFromSpace(clampedMax, true) : clampedMax;
    if (!Number.isFinite(backMin) || !Number.isFinite(backMax) || !(backMax > backMin)) {
        return [boundMin, boundMax];
    }
    return [backMin, backMax];
}

/** Zoom a visible domain about a fractional focus point (0 = min, 1 = max). */
export function zoomChartDomain(domain: ChartDomain, bounds: ChartDomain, options: ChartZoomOptions): ChartDomain {
    const [xMin, xMax] = zoomAxis(
        domain.xMin,
        domain.xMax,
        bounds.xMin,
        bounds.xMax,
        options.focusX,
        options.factor,
        options.logX === true
    );
    const [yMin, yMax] = zoomAxis(
        domain.yMin,
        domain.yMax,
        bounds.yMin,
        bounds.yMax,
        options.focusY,
        options.factor,
        options.logY === true
    );
    return { xMin, xMax, yMin, yMax };
}

/** Pan the visible domain by fractions of its current span, clamped to the full bounds. */
export function panChartDomain(domain: ChartDomain, bounds: ChartDomain, options: ChartPanOptions): ChartDomain {
    const [xMin, xMax] = panAxis(domain.xMin, domain.xMax, bounds.xMin, bounds.xMax, options.dxFraction, options.logX === true);
    const [yMin, yMax] = panAxis(domain.yMin, domain.yMax, bounds.yMin, bounds.yMax, options.dyFraction, options.logY === true);
    return { xMin, xMax, yMin, yMax };
}

/** True when the visible domain differs from the full data bounds. */
export function isChartDomainZoomed(domain: ChartDomain, bounds: ChartDomain): boolean {
    const xSpan = bounds.xMax - bounds.xMin;
    const ySpan = bounds.yMax - bounds.yMin;
    const toleranceX = Math.max(Math.abs(xSpan) * 1e-6, 1e-12);
    const toleranceY = Math.max(Math.abs(ySpan) * 1e-6, 1e-12);
    return (
        Math.abs(domain.xMin - bounds.xMin) > toleranceX ||
        Math.abs(domain.xMax - bounds.xMax) > toleranceX ||
        Math.abs(domain.yMin - bounds.yMin) > toleranceY ||
        Math.abs(domain.yMax - bounds.yMax) > toleranceY
    );
}

/**
 * Next focus index for the chart toolbar's single roving tab stop.
 * Left/Right wrap through the controls; Home/End jump to the ends.
 */
export function nextChartToolbarIndex(currentIndex: number, key: string, count: number): number | undefined {
    if (!Number.isInteger(count) || count <= 0) {
        return undefined;
    }
    const safeCurrent = Number.isFinite(currentIndex) ? Math.min(count - 1, Math.max(0, Math.trunc(currentIndex))) : 0;
    switch (key) {
        case 'ArrowLeft':
            return (safeCurrent - 1 + count) % count;
        case 'ArrowRight':
            return (safeCurrent + 1) % count;
        case 'Home':
            return 0;
        case 'End':
            return count - 1;
        default:
            return undefined;
    }
}

/**
 * Snap a hover cursor to the nearest rendered sample x and collect the nearest
 * rendered point per trace for a readable multi-series tooltip.
 */
export function findChartHover(points: readonly ChartHoverPoint[], cursorX: number, tolerancePx = 28): ChartHoverReadout | undefined {
    if (points.length === 0 || !Number.isFinite(cursorX)) {
        return undefined;
    }
    let anchor = points[0];
    let anchorDistance = Math.abs(anchor.px - cursorX);
    for (let index = 1; index < points.length; index += 1) {
        const distance = Math.abs(points[index].px - cursorX);
        if (distance < anchorDistance) {
            anchor = points[index];
            anchorDistance = distance;
        }
    }
    if (anchorDistance > Math.max(1, tolerancePx)) {
        return undefined;
    }
    const byTrace = new Map<number, ChartHoverPoint>();
    for (const point of points) {
        if (Math.abs(point.px - anchor.px) > tolerancePx) {
            continue;
        }
        const existing = byTrace.get(point.traceIndex);
        if (!existing) {
            byTrace.set(point.traceIndex, point);
        } else {
            const currentDistance = Math.abs(point.px - anchor.px);
            const existingDistance = Math.abs(existing.px - anchor.px);
            if (currentDistance < existingDistance) {
                byTrace.set(point.traceIndex, point);
            }
        }
    }
    const entries = [...byTrace.values()]
        .sort((left, right) => left.traceIndex - right.traceIndex)
        .map((point) => ({
            traceIndex: point.traceIndex,
            traceName: point.traceName,
            sampleIndex: point.sampleIndex,
            xValue: point.xValue,
            yValue: point.yValue,
            px: point.px,
            py: point.py
        }));
    if (entries.length === 0) {
        return undefined;
    }
    return { px: anchor.px, xValue: anchor.xValue, entries };
}

/** Stable, bounded PNG filename for an exported chart. */
export function chartExportFilename(title?: string): string {
    const raw = typeof title === 'string' ? title.trim().toLowerCase() : '';
    const slug = raw
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 60)
        .replace(/-+$/g, '');
    return `${slug || 'notebook-chart'}.png`;
}

/** Render a chart hover value with bounded significant digits. */
export function formatChartHoverValue(value: number | string | null): string {
    if (value === null || value === undefined) {
        return '∅';
    }
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) {
            return '∅';
        }
        const absolute = Math.abs(value);
        if (absolute !== 0 && (absolute >= 10_000 || absolute < 0.001)) {
            return value.toExponential(3);
        }
        return String(Number(value.toPrecision(6)));
    }
    return String(value);
}
