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
import { planChartExportLayout } from './notebook-chart-export';

describe('chart PNG export layout', () => {
    it('adds the inline title and a series legend below the chart', () => {
        const layout = planChartExportLayout({
            title: 'Flux profile',
            width: 560,
            height: 260,
            includeTitle: true,
            legend: [
                { label: 'Baseline', seriesIndex: 0, marker: true },
                { label: 'Latest', seriesIndex: 1, dash: '7 4' }
            ]
        });
        expect(layout.titleText).toBe('Flux profile');
        expect(layout.titleBandHeight).toBe(30);
        expect(layout.totalHeight).toBeGreaterThan(260 + 60);
        expect(layout.legend).toHaveLength(2);
        expect(layout.legend.map((entry) => entry.label)).toEqual(['Baseline', 'Latest']);
        expect(layout.legend[0].rowTop).toBeGreaterThanOrEqual(30 + 260 + 10);
        expect(layout.legend[1].x).toBeGreaterThan(layout.legend[0].x);
        expect(layout.legend[0].textX).toBeGreaterThan(layout.legend[0].x);
    });

    it('keeps dock exports sized to the chart when no legend/title band is needed', () => {
        const layout = planChartExportLayout({ title: 'Flux profile', width: 560, height: 260 });
        expect(layout.titleText).toBeUndefined();
        expect(layout.titleBandHeight).toBe(0);
        expect(layout.legendBandHeight).toBe(0);
        expect(layout.totalHeight).toBe(260);
        expect(layout.legend).toEqual([]);
    });

    it('wraps legends at narrow widths and bounds long labels', () => {
        const labels = ['Very long series name that should be truncated for a standalone figure', 'Second series', 'Third series'];
        const layout = planChartExportLayout({
            width: 280,
            height: 200,
            includeTitle: true,
            title: 'A very long chart title that will not overflow the exported image width',
            legend: labels.map((label, index) => ({ label, seriesIndex: index }))
        });
        expect(layout.legend).toHaveLength(3);
        expect(new Set(layout.legend.map((entry) => entry.rowTop)).size).toBeGreaterThan(1);
        for (const entry of layout.legend) {
            expect(entry.label.length).toBeLessThanOrEqual(80);
            expect(entry.x).toBeGreaterThanOrEqual(16);
            expect(entry.textX + entry.label.length * 6).toBeLessThanOrEqual(280);
        }
        expect(layout.titleText!.length).toBeLessThanOrEqual(160);
        expect(layout.titleText!.endsWith('…')).toBe(true);
        expect(layout.totalHeight).toBeGreaterThan(230);
    });
});
