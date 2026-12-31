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
import { chartExportFillValue, pickSeriesColor, planChartExportLayout } from './notebook-chart-export';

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
        expect(layout.titleLines!.length).toBeGreaterThan(1);
        expect(layout.titleLines!.join(' ')).toBe(layout.titleText);
        expect(layout.titleBandHeight).toBeGreaterThan(30);
        expect(layout.totalHeight).toBeGreaterThan(230);
    });

    it('uses an explicit export label as the title band while keeping the filename title', () => {
        const layout = planChartExportLayout({
            title: 'Overlay comparison',
            exportLabel: 'Displaying Run 1 vs Run 2 · Overlay comparison',
            width: 560,
            height: 260,
            includeTitle: true,
            legend: [{ label: 'Run 1 (baseline)', seriesIndex: 0, marker: true }]
        });
        expect(layout.titleText).toBe('Displaying Run 1 vs Run 2 · Overlay comparison');
        expect(layout.titleBandHeight).toBe(30);
    });

    it('wraps a long applied pair instead of truncating it in a narrow comparison export', () => {
        const pair = 'Displaying Cell 1 · Run 1 · Baseline inventory vs Cell 2 · Run 2 · Updated inventory · Overlay comparison';
        const layout = planChartExportLayout({
            title: 'Overlay comparison',
            exportLabel: pair,
            width: 220,
            height: 260,
            includeTitle: true
        });
        expect(layout.titleText).toBe(pair);
        expect(layout.titleLines!.length).toBeGreaterThan(2);
        expect(layout.titleLines!.join(' ')).toBe(pair);
        expect(layout.titleBandHeight).toBeGreaterThan(30);
        expect(layout.totalHeight).toBeGreaterThan(260 + 30);
    });
});

describe('chart export mark paint scoping', () => {
    it('forces trace lines unfilled and keeps bar and marker series fills', () => {
        expect(
            chartExportFillValue(
                'polyline',
                ['nuke-notebook-chart-series', 'nuke-notebook-chart-series-1'],
                'rgb(209, 134, 22)',
                'rgb(209, 134, 22)'
            )
        ).toBe('none');
        expect(
            chartExportFillValue(
                'line',
                ['nuke-notebook-chart-series', 'nuke-notebook-chart-series-1'],
                'rgb(209, 134, 22)',
                'rgb(209, 134, 22)'
            )
        ).toBe('none');
        expect(
            chartExportFillValue(
                'rect',
                ['nuke-notebook-chart-series', 'nuke-notebook-chart-bar', 'nuke-notebook-chart-series-1'],
                'rgb(209, 134, 22)',
                'none'
            )
        ).toBe('rgb(209, 134, 22)');
        expect(
            chartExportFillValue('circle', ['nuke-notebook-chart-series', 'nuke-notebook-chart-series-2'], 'rgb(56, 138, 52)', 'none')
        ).toBe('rgb(56, 138, 52)');
        expect(chartExportFillValue('circle', ['nuke-notebook-chart-series'], 'none', 'rgb(56, 138, 52)')).toBe('rgb(56, 138, 52)');
        expect(chartExportFillValue('rect', ['nuke-notebook-chart-plot-bg'], 'transparent', 'none')).toBe('none');
    });

    it('picks legend swatch colors from the matching mark type instead of a line fill', () => {
        expect(pickSeriesColor([{ tagName: 'polyline', fill: 'rgb(209, 134, 22)', stroke: 'rgb(209, 134, 22)' }])).toBe(
            'rgb(209, 134, 22)'
        );
        expect(pickSeriesColor([{ tagName: 'polyline', fill: 'rgb(1, 2, 3)', stroke: 'rgb(209, 134, 22)' }])).toBe('rgb(209, 134, 22)');
        expect(
            pickSeriesColor([
                { tagName: 'rect', fill: 'rgb(209, 134, 22)', stroke: 'none' },
                { tagName: 'polyline', fill: 'rgb(1, 2, 3)', stroke: 'rgb(1, 2, 3)' }
            ])
        ).toBe('rgb(209, 134, 22)');
        expect(pickSeriesColor([{ tagName: 'circle', fill: 'rgb(56, 138, 52)', stroke: 'none' }])).toBe('rgb(56, 138, 52)');
        expect(pickSeriesColor([])).toBeUndefined();
    });
});
