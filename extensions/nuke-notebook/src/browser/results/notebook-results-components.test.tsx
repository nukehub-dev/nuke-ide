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

import * as React from '@theia/core/shared/react';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
vi.mock('nuke-essentials/lib/theme/browser/components', () => ({
    Tooltip: (props: { children?: unknown }) => props.children
}));
import type { ParsedChart, ParsedTable } from './notebook-chart-table';
import { NotebookChartPanel, NotebookChartSvg } from './notebook-chart-svg';
import { NotebookTableView } from './notebook-table-view';

function chart(): ParsedChart {
    return {
        kind: 'chart',
        traces: [
            { name: 'Baseline', type: 'scatter', mode: 'lines+markers', x: [1, 2, 3], y: [10, 20, 30], numericX: true },
            { name: 'Latest', type: 'scatter', mode: 'lines', x: [1, 2, 3], y: [11, 18, 33], numericX: true }
        ],
        title: 'Flux profile',
        xTitle: 'Distance [cm]',
        yTitle: 'Flux [n/cm2-s]',
        shortened: false,
        warnings: ['non-numeric y values were masked']
    };
}

function truncatedTable(): ParsedTable {
    return {
        kind: 'table',
        columns: [
            { name: 'name', type: 'string' },
            { name: 'value', type: 'number' }
        ],
        rows: [
            { name: 'alpha', value: 1.25 },
            { name: 'beta', value: null }
        ],
        totalRows: 250,
        previewRows: 2,
        truncated: true,
        warnings: []
    };
}

describe('NotebookChartSvg', () => {
    it('renders accessible local SVG axes, legend with dash styles, sample readout and warnings', () => {
        const html = renderToStaticMarkup(React.createElement(NotebookChartSvg, { chart: chart() }));
        expect(html).toContain('class="nuke-notebook-chart-svg"');
        expect(html).toContain('role="img"');
        expect(html).toContain('viewBox="0 0 560 260"');
        expect(html).toContain('Flux profile');
        expect(html).toContain('Distance [cm]');
        expect(html).toContain('Flux [n/cm2-s]');
        expect(html).toContain('Baseline');
        expect(html).toContain('Latest');
        expect(html).toContain('stroke-dasharray="7 4"');
        expect(html).toContain('Chart sample inspection');
        expect(html).toContain('Use Left/Right arrow keys to inspect.');
        expect(html).toContain('non-numeric y values were masked');
        expect(html).toContain('2 series');
        expect(html).toContain('Chart legend');
        expect(html).toContain('aria-label="Chart controls"');
        expect(html).toContain('aria-orientation="horizontal"');
        expect(html).toContain('aria-label="Zoom in"');
        expect(html).toContain('aria-label="Zoom out"');
        expect(html).toContain('aria-label="Reset zoom"');
        expect(html).toContain('aria-label="Export PNG"');
        expect(html).toContain('data-chart-zoomed="false"');
        expect(html).not.toContain('<script');

        const controls = html.match(/<button[^>]*class="nuke-notebook-chart-control[^"]*"[^>]*>/g) ?? [];
        expect(controls).toHaveLength(4);
        expect(controls.filter((tag) => tag.includes('tabindex="0"'))).toHaveLength(1);
        expect(controls.filter((tag) => tag.includes('tabindex="-1"'))).toHaveLength(3);
        expect(controls[0]).toContain('tabindex="0"');
        const resetControl = controls.find((tag) => tag.includes('aria-label="Reset zoom"')) ?? '';
        expect(resetControl).toContain('aria-disabled="true"');
        expect(resetControl).not.toContain('disabled=""');
        const zoomInControl = controls.find((tag) => tag.includes('aria-label="Zoom in"')) ?? '';
        expect(zoomInControl).not.toContain('aria-disabled');
    });

    it('stacks the chart title above the y-axis label without overlapping the plot', () => {
        const html = renderToStaticMarkup(React.createElement(NotebookChartSvg, { chart: chart() }));
        const titleTag = html.match(/<text[^>]*class="nuke-notebook-chart-title"[^>]*>/)?.[0] ?? '';
        const yLabelTag = html.match(/<text[^>]*class="nuke-notebook-chart-label"[^>]*>/)?.[0] ?? '';
        const plotGridTag = html.match(/<line[^>]*class="nuke-notebook-chart-grid"[^>]*>/)?.[0] ?? '';
        const titleY = Number(/\by="([^"]+)"/.exec(titleTag)?.[1]);
        const yLabelY = Number(/\by="([^"]+)"/.exec(yLabelTag)?.[1]);
        const plotTop = Number(/\by1="([^"]+)"/.exec(plotGridTag)?.[1]);
        expect(Number.isFinite(titleY)).toBe(true);
        expect(Number.isFinite(yLabelY)).toBe(true);
        expect(Number.isFinite(plotTop)).toBe(true);
        expect(yLabelY - titleY).toBeGreaterThanOrEqual(18);
        expect(plotTop - yLabelY).toBeGreaterThanOrEqual(12);
    });

    it('keeps every numeric grouped bar inside the plot area', () => {
        const grouped: ParsedChart = {
            kind: 'chart',
            traces: [
                { name: 'Baseline', type: 'bar', mode: 'bar', x: [100, 200, 300], y: [10, 20, 30], numericX: true },
                { name: 'Latest', type: 'bar', mode: 'bar', x: [100, 200, 300], y: [5, 15, 25], numericX: true }
            ],
            title: 'Grouped bars',
            shortened: false,
            warnings: []
        };
        const html = renderToStaticMarkup(React.createElement(NotebookChartSvg, { chart: grouped }));
        const tags = html.match(/<rect[^>]*nuke-notebook-chart-bar[^>]*>/g) ?? [];
        const bars = tags.map((tag) => ({
            x: Number(/\bx="([^"]+)"/.exec(tag)?.[1]),
            width: Number(/\bwidth="([^"]+)"/.exec(tag)?.[1])
        }));
        expect(bars).toHaveLength(6);
        const plotLeft = 62;
        const plotRight = 560 - 18;
        for (const bar of bars) {
            expect(Number.isFinite(bar.x)).toBe(true);
            expect(bar.width).toBeGreaterThan(0.5);
            expect(bar.x).toBeGreaterThanOrEqual(plotLeft - 1e-6);
            expect(bar.x + bar.width).toBeLessThanOrEqual(plotRight + 1e-6);
        }
    });

    it('pads the chart clip rectangle so edge markers stay visible', () => {
        const html = renderToStaticMarkup(React.createElement(NotebookChartSvg, { chart: chart() }));
        const clipRect = /<clipPath[^>]*>\s*<rect([^>]*)>/.exec(html)?.[1] ?? '';
        const clipX = Number(/\bx="([^"]+)"/.exec(clipRect)?.[1]);
        const clipY = Number(/\by="([^"]+)"/.exec(clipRect)?.[1]);
        const clipWidth = Number(/\bwidth="([^"]+)"/.exec(clipRect)?.[1]);
        const clipHeight = Number(/\bheight="([^"]+)"/.exec(clipRect)?.[1]);
        const plotRect = /<rect[^>]*nuke-notebook-chart-plot-bg[^>]*>/.exec(html)?.[0] ?? '';
        const plotX = Number(/\bx="([^"]+)"/.exec(plotRect)?.[1]);
        const plotY = Number(/\by="([^"]+)"/.exec(plotRect)?.[1]);
        const plotWidth = Number(/\bwidth="([^"]+)"/.exec(plotRect)?.[1]);
        const plotHeight = Number(/\bheight="([^"]+)"/.exec(plotRect)?.[1]);
        expect(clipX).toBeLessThan(plotX);
        expect(clipY).toBeLessThan(plotY);
        expect(clipX + clipWidth).toBeGreaterThan(plotX + plotWidth);
        expect(clipY + clipHeight).toBeGreaterThan(plotY + plotHeight);
        const circles = html.match(/<circle[^>]*nuke-notebook-chart-series[^>]*>/g) ?? [];
        const plotCircles = circles.filter((circle) => {
            const cx = Number(/\bcx="([^"]+)"/.exec(circle)?.[1]);
            const cy = Number(/\bcy="([^"]+)"/.exec(circle)?.[1]);
            return cx >= plotX - 8 && cx <= plotX + plotWidth + 8 && cy >= plotY - 8 && cy <= plotY + plotHeight + 8;
        });
        expect(plotCircles.length).toBeGreaterThan(0);
        for (const circle of plotCircles) {
            const cx = Number(/\bcx="([^"]+)"/.exec(circle)?.[1]);
            const cy = Number(/\bcy="([^"]+)"/.exec(circle)?.[1]);
            const radius = Number(/\br="([^"]+)"/.exec(circle)?.[1]);
            expect(cx - radius).toBeGreaterThanOrEqual(clipX);
            expect(cx + radius).toBeLessThanOrEqual(clipX + clipWidth);
            expect(cy - radius).toBeGreaterThanOrEqual(clipY);
            expect(cy + radius).toBeLessThanOrEqual(clipY + clipHeight);
        }
    });

    it('can omit redundant comparison titles and legends while keeping accessible labels', () => {
        const html = renderToStaticMarkup(React.createElement(NotebookChartSvg, { chart: chart(), hideTitle: true, hideLegend: true }));
        expect(html).not.toContain('class="nuke-notebook-chart-title"');
        expect(html).not.toContain('Chart legend');
        expect(html).toContain('role="img"');
        expect(html).toContain('aria-label="Flux profile:');
        expect(html).toContain('Flux profile');
    });

    it('keeps tick labels on logarithmic axes for a data range between powers of ten', () => {
        const logChart: ParsedChart = {
            kind: 'chart',
            traces: [{ name: 'Decay', type: 'scatter', mode: 'lines', x: [2, 4, 8], y: [2, 4, 8], numericX: true }],
            logX: true,
            logY: true,
            shortened: false,
            warnings: []
        };
        const html = renderToStaticMarkup(React.createElement(NotebookChartSvg, { chart: logChart }));
        const tickCount = (html.match(/class="nuke-notebook-chart-tick"/g) ?? []).length;
        expect(tickCount).toBeGreaterThanOrEqual(4);
        expect(html).toContain('>2</text>');
        expect(html).toContain('>8</text>');
    });

    it('renders a bounded heatmap with scale text and a toggleable data table route when available', () => {
        const heatmap: ParsedChart = {
            kind: 'chart',
            traces: [],
            heatmap: {
                x: ['a', 'b'],
                y: ['r1', 'r2'],
                z: [
                    [1, 2],
                    [3, 4]
                ]
            },
            shortened: false,
            warnings: []
        };
        const heatmapHtml = renderToStaticMarkup(React.createElement(NotebookChartSvg, { chart: heatmap }));
        expect(heatmapHtml).toContain('nuke-notebook-chart-heatmap');
        expect(heatmapHtml).toContain('Heatmap scale: 1 to 4');
        expect(heatmapHtml).toContain('Heatmap');
        const heatmapControls = heatmapHtml.match(/<button[^>]*class="nuke-notebook-chart-control[^"]*"[^>]*>/g) ?? [];
        expect(heatmapControls).toHaveLength(4);
        expect(heatmapControls.filter((tag) => tag.includes('aria-disabled="true"'))).toHaveLength(3);
        expect(heatmapControls.find((tag) => tag.includes('aria-label="Export PNG"'))).not.toContain('aria-disabled');

        const numeric = chart();
        const chartHtml = renderToStaticMarkup(
            React.createElement(NotebookChartPanel, {
                chart: numeric,
                identityKey: 'output:doc:1:out',
                viewMode: 'chart',
                onViewModeChange: vi.fn()
            })
        );
        expect(chartHtml).toContain('data-identity="output:doc:1:out"');
        expect(chartHtml).toContain('Show data table');
        expect(chartHtml).toContain('aria-pressed="false"');

        const tableHtml = renderToStaticMarkup(
            React.createElement(NotebookChartPanel, {
                chart: numeric,
                identityKey: 'output:doc:1:out',
                viewMode: 'table',
                onViewModeChange: vi.fn(),
                onExportCsv: vi.fn()
            })
        );
        expect(tableHtml).toContain('data-identity="output:doc:1:out"');
        expect(tableHtml).toContain('Show chart');
        expect(tableHtml).toContain('role="grid"');
        expect(tableHtml).toContain('Baseline');

        const heatmapPanel = renderToStaticMarkup(React.createElement(NotebookChartPanel, { chart: heatmap }));
        expect(heatmapPanel).not.toContain('Show data table');
    });
});

describe('chart paint CSS contract', () => {
    it('scopes series paint by mark type so lines stay unfilled while bars and markers use their series color', () => {
        const css = fs.readFileSync(path.resolve(__dirname, 'notebook-results.css'), 'utf8');
        for (let index = 0; index < 6; index += 1) {
            const block = new RegExp(`\\.nuke-notebook-chart-series-${index}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
            expect(block).toContain('--nuke-wb-series:');
            expect(block).not.toMatch(/\bfill\s*:/);
            expect(block).not.toMatch(/\bstroke\s*:/);
        }
        expect(css).toMatch(/\.nuke-notebook-chart-series\s*\{[^}]*fill:\s*none/);
        expect(css).toMatch(/polyline\.nuke-notebook-chart-series[^{]*\{[^}]*fill:\s*none/);
        expect(css).toMatch(/circle\.nuke-notebook-chart-series[^{]*\{[^}]*fill:\s*var\(--nuke-wb-series/);
        expect(css).toMatch(/\.nuke-notebook-chart-bar\s*\{[^}]*fill:\s*var\(--nuke-wb-series/);
        expect(css).toMatch(/\.nuke-notebook-chart-hover-point[^{]*\{[^}]*fill:\s*var\(--nuke-wb-series/);
        expect(css).toMatch(/\.nuke-notebook-chart-tooltip-swatch\s*\{[^}]*background:\s*var\(--nuke-wb-series/);
    });
});

describe('NotebookTableView', () => {
    it('renders accessible preview table controls, scope messaging, nulls and explicit CSV options', () => {
        const html = renderToStaticMarkup(
            React.createElement(NotebookTableView, {
                table: truncatedTable(),
                identityKey: 'table-1',
                caption: 'Preview table',
                onExportCsv: vi.fn(),
                onNotice: vi.fn()
            })
        );
        expect(html).toContain('data-identity="table-1"');
        expect(html).toContain('role="grid"');
        expect(html).toContain('aria-label="Preview table"');
        expect(html).toContain('Search preview rows');
        expect(html).toContain('Showing the first 2 of 250 rows. Search and sort cover the preview rows only.');
        expect(html).toContain('Nulls sort last.');
        expect(html).toContain('aria-sort="none"');
        expect(html).toContain('Sort by name');
        expect(html).toContain('aria-label="null"');
        expect(html).toContain('Export CSV (raw numeric)');
        expect(html).toContain('Export CSV (spreadsheet-safe)');
        expect(html).toContain('Copy selection');
        expect(html).toContain('alpha');
        expect(html).toContain('Arrow keys move the selection');
        expect(html).not.toContain('<script');
    });

    it('renders complete-data scope wording and disables export when no callback is provided', () => {
        const complete: ParsedTable = {
            kind: 'table',
            columns: [{ name: 'x' }],
            rows: [{ x: 1 }],
            totalRows: 1,
            previewRows: 1,
            truncated: false,
            warnings: []
        };
        const html = renderToStaticMarkup(React.createElement(NotebookTableView, { table: complete }));
        expect(html).toContain('Search and sort cover all 1 row.');
        expect(html).not.toContain('Export CSV');
    });
});
