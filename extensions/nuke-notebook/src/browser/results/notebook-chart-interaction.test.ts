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

import { describe, expect, it } from 'vitest';
import {
    chartExportFilename,
    findChartHover,
    formatChartHoverValue,
    isChartDomainZoomed,
    nextChartToolbarIndex,
    panChartDomain,
    zoomChartDomain
} from './notebook-chart-interaction';

const bounds = { xMin: 0, xMax: 20, yMin: 0, yMax: 100 };

describe('chart view-domain interaction helpers', () => {
    it('zooms around the focus point while clamping to full bounds', () => {
        const centered = zoomChartDomain(bounds, bounds, { factor: 2, focusX: 0.5, focusY: 0.5 });
        expect(centered).toEqual({ xMin: 5, xMax: 15, yMin: 25, yMax: 75 });
        expect(isChartDomainZoomed(centered, bounds)).toBe(true);
        const focused = zoomChartDomain(centered, bounds, { factor: 2, focusX: 0, focusY: 1 });
        expect(focused.xMin).toBeCloseTo(5, 6);
        expect(focused.xMax).toBeCloseTo(10, 6);
        expect(focused.yMax).toBeCloseTo(75, 6);
        const zoomedOut = zoomChartDomain(centered, bounds, { factor: 0.1, focusX: 0.5, focusY: 0.5 });
        expect(zoomedOut).toEqual(bounds);
        expect(isChartDomainZoomed(zoomedOut, bounds)).toBe(false);
    });

    it('zooms and pans log axes in log space', () => {
        const logBounds = { xMin: 1, xMax: 1000, yMin: 0.01, yMax: 100 };
        const zoomed = zoomChartDomain(logBounds, logBounds, {
            factor: 2,
            focusX: 0.5,
            focusY: 0.5,
            logX: true,
            logY: true
        });
        expect(zoomed.xMin).toBeCloseTo(Math.pow(10, 0.75), 4);
        expect(zoomed.xMax).toBeCloseTo(Math.pow(10, 2.25), 4);
        expect(zoomed.yMin).toBeCloseTo(Math.pow(10, -1), 4);
        expect(zoomed.yMax).toBeCloseTo(Math.pow(10, 1), 4);
        const panned = panChartDomain(zoomed, logBounds, { dxFraction: 0.5, dyFraction: -0.5, logX: true, logY: true });
        expect(panned.xMin).toBeGreaterThanOrEqual(logBounds.xMin);
        expect(panned.xMax).toBeLessThanOrEqual(logBounds.xMax);
        expect(panned.yMin).toBeGreaterThanOrEqual(logBounds.yMin);
        expect(panned.yMax).toBeLessThanOrEqual(logBounds.yMax);
    });

    it('pans within bounds and clamps at edges without changing span', () => {
        const zoomed = { xMin: 4, xMax: 8, yMin: 20, yMax: 60 };
        const panned = panChartDomain(zoomed, bounds, { dxFraction: 0.5, dyFraction: -0.25 });
        expect(panned).toEqual({ xMin: 6, xMax: 10, yMin: 10, yMax: 50 });
        const clamped = panChartDomain(zoomed, bounds, { dxFraction: -5, dyFraction: 5 });
        expect(clamped).toEqual({ xMin: 0, xMax: 4, yMin: 60, yMax: 100 });
        const edge = panChartDomain(zoomed, bounds, { dxFraction: 4, dyFraction: -0.5 });
        expect(edge.xMax).toBeCloseTo(bounds.xMax, 6);
        expect(edge.xMax - edge.xMin).toBeCloseTo(4, 6);
        expect(edge.yMin).toBeCloseTo(bounds.yMin, 6);
        expect(edge.yMax - edge.yMin).toBeCloseTo(40, 6);
    });
});

describe('chart hover and export helpers', () => {
    it('snaps hover to the nearest rendered x and reports each series', () => {
        const points = [
            { traceIndex: 0, traceName: 'Concrete', sampleIndex: 0, xValue: 0, yValue: 100, px: 10, py: 50 },
            { traceIndex: 0, traceName: 'Concrete', sampleIndex: 1, xValue: 10, yValue: 25, px: 110, py: 120 },
            { traceIndex: 0, traceName: 'Concrete', sampleIndex: 2, xValue: 20, yValue: 5, px: 210, py: 190 },
            { traceIndex: 1, traceName: 'Steel', sampleIndex: 0, xValue: 0, yValue: 100, px: 10, py: 50 },
            { traceIndex: 1, traceName: 'Steel', sampleIndex: 1, xValue: 10, yValue: 1, px: 110, py: 199 },
            { traceIndex: 1, traceName: 'Steel', sampleIndex: 2, xValue: 20, yValue: 0.01, px: 210, py: 230 }
        ];
        const hover = findChartHover(points, 118, 40);
        expect(hover?.xValue).toBe(10);
        expect(hover?.entries).toHaveLength(2);
        expect(hover?.entries[0]).toMatchObject({ traceName: 'Concrete', yValue: 25, sampleIndex: 1 });
        expect(hover?.entries[1]).toMatchObject({ traceName: 'Steel', yValue: 1, sampleIndex: 1 });
        expect(findChartHover(points, 1000, 20)).toBeUndefined();
        expect(findChartHover([], 10)).toBeUndefined();
    });

    it('moves the chart toolbar roving tab stop with wrap-around and Home/End', () => {
        expect(nextChartToolbarIndex(0, 'ArrowRight', 4)).toBe(1);
        expect(nextChartToolbarIndex(3, 'ArrowRight', 4)).toBe(0);
        expect(nextChartToolbarIndex(0, 'ArrowLeft', 4)).toBe(3);
        expect(nextChartToolbarIndex(2, 'ArrowLeft', 4)).toBe(1);
        expect(nextChartToolbarIndex(2, 'Home', 4)).toBe(0);
        expect(nextChartToolbarIndex(1, 'End', 4)).toBe(3);
        expect(nextChartToolbarIndex(1, 'Enter', 4)).toBeUndefined();
        expect(nextChartToolbarIndex(1, 'ArrowRight', 0)).toBeUndefined();
    });

    it('formats values and filenames safely', () => {
        expect(formatChartHoverValue(4.979)).toBe('4.979');
        expect(formatChartHoverValue(1 / 3)).toBe('0.333333');
        expect(formatChartHoverValue(0.0000012)).toBe('1.200e-6');
        expect(formatChartHoverValue('Concrete')).toBe('Concrete');
        expect(formatChartHoverValue(null)).toBe('∅');
        expect(chartExportFilename('Transmission (%) — 20 cm')).toBe('transmission-20-cm.png');
        expect(chartExportFilename('   ')).toBe('notebook-chart.png');
        expect(chartExportFilename('../../etc/passwd')).toBe('etc-passwd.png');
    });
});
