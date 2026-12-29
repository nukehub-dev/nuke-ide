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
    PLOTLY_LIMITS,
    describePlotlyFigure,
    normalizePlotlyFigure,
    plotlyExportFilename,
    plotlyFigureAriaLabel,
    plotlyFigureToSimpleChart,
    safePlotlyConfig
} from './notebook-plotly-model';
import type { NormalizedPlotlyFigure } from './notebook-plotly-model';
import { cadQueryMesh } from './notebook-cadquery-mesh';

function typedArrayBase64(values: number[], dtype: 'f8' | 'f4' | 'i1' | 'i2' | 'i4' | 'u1' | 'u2' | 'u4', bigEndian = false): string {
    const sizes: Record<string, number> = { f8: 8, f4: 4, i1: 1, i2: 2, i4: 4, u1: 1, u2: 2, u4: 4 };
    const little = !bigEndian;
    const buffer = new ArrayBuffer(values.length * sizes[dtype]);
    const view = new DataView(buffer);
    values.forEach((value, index) => {
        const offset = index * sizes[dtype];
        if (dtype === 'f8') {
            view.setFloat64(offset, value, little);
        } else if (dtype === 'f4') {
            view.setFloat32(offset, value, little);
        } else if (dtype === 'i1') {
            view.setInt8(offset, value);
        } else if (dtype === 'i2') {
            view.setInt16(offset, value, little);
        } else if (dtype === 'i4') {
            view.setInt32(offset, value, little);
        } else if (dtype === 'u1') {
            view.setUint8(offset, value);
        } else if (dtype === 'u2') {
            view.setUint16(offset, value, little);
        } else {
            view.setUint32(offset, value, little);
        }
    });
    const bytes = new Uint8Array(buffer);
    let binary = '';
    bytes.forEach((byte) => {
        binary += String.fromCharCode(byte);
    });
    return btoa(binary);
}

function expectOk(input: unknown, options?: Parameters<typeof normalizePlotlyFigure>[1]): NormalizedPlotlyFigure {
    const result = normalizePlotlyFigure(input, options);
    if (!result.ok) {
        throw new Error(`expected ok, got: ${result.reason}`);
    }
    return result.figure;
}

function expectFail(input: unknown, reasonPart?: string | RegExp): void {
    const result = normalizePlotlyFigure(input);
    expect(result.ok).toBe(false);
    if (!result.ok && reasonPart) {
        if (typeof reasonPart === 'string') {
            expect(result.reason).toContain(reasonPart);
        } else {
            expect(result.reason).toMatch(reasonPart);
        }
    }
}

// Captured style subset of the default Plotly 7.3.0 template; includes the
// non-style template domains that must be stripped.
const CAPTURED_TEMPLATE = {
    data: {
        bar: [{ error_x: { color: '#2a3f5f' }, marker: { pattern: { fillmode: 'overlay', size: 10, solidity: 0.2 } }, type: 'bar' }],
        scatter: [{ fillpattern: { fillmode: 'overlay' }, type: 'scatter' }],
        surface: [
            {
                colorbar: { outlinewidth: 0, ticks: '' },
                colorscale: [
                    [0, '#0d0887'],
                    [1, '#f0f921']
                ],
                type: 'surface'
            }
        ]
    },
    layout: {
        annotationdefaults: { arrowcolor: '#2a3f5f' },
        autotypenumbers: 'strict',
        coloraxis: { colorbar: { outlinewidth: 0, ticks: '' } },
        colorscale: {
            sequential: [
                [0, '#0d0887'],
                [1, '#f0f921']
            ]
        },
        colorway: ['#636efa', '#EF553B', '#00cc96', '#ab63fa', '#FFA15A', '#19d3f3', '#FF6692', '#B6E880', '#FF97FF', '#FECB52'],
        font: { color: '#2a3f5f' },
        geo: { bgcolor: '#E5ECF6', showland: true },
        hoverlabel: { align: 'left' },
        hovermode: 'closest',
        map: { style: 'light' },
        paper_bgcolor: 'white',
        plot_bgcolor: '#E5ECF6',
        polar: { bgcolor: '#E5ECF6' },
        scene: {
            xaxis: {
                backgroundcolor: '#E5ECF6',
                gridcolor: 'white',
                linecolor: 'white',
                showbackground: true,
                ticks: '',
                zerolinecolor: 'white',
                gridwidth: 2
            },
            yaxis: {
                backgroundcolor: '#E5ECF6',
                gridcolor: 'white',
                linecolor: 'white',
                showbackground: true,
                ticks: '',
                zerolinecolor: 'white',
                gridwidth: 2
            },
            zaxis: {
                backgroundcolor: '#E5ECF6',
                gridcolor: 'white',
                linecolor: 'white',
                showbackground: true,
                ticks: '',
                zerolinecolor: 'white',
                gridwidth: 2
            }
        },
        ternary: { bgcolor: '#E5ECF6' },
        title: { x: 0.05 },
        xaxis: {
            automargin: true,
            gridcolor: 'white',
            linecolor: 'white',
            ticks: '',
            title: { standoff: 15 },
            zerolinecolor: 'white',
            zerolinewidth: 2
        },
        yaxis: {
            automargin: true,
            gridcolor: 'white',
            linecolor: 'white',
            ticks: '',
            title: { standoff: 15 },
            zerolinecolor: 'white',
            zerolinewidth: 2
        }
    }
};

// Captured Plotly 7.3.0 `px.line` output with numpy typed arrays.
const EXPRESS_LINE = {
    data: [
        {
            hovertemplate: 'Time [s]=%{x}<br>Flux=%{y}<extra></extra>',
            legendgroup: '',
            line: { color: '#636efa', dash: 'solid' },
            marker: { symbol: 'circle' },
            mode: 'lines',
            name: '',
            orientation: 'v',
            showlegend: false,
            type: 'scatter',
            x: { bdata: 'AQIDBA==', dtype: 'i1' },
            xaxis: 'x',
            y: { bdata: 'AAAAAAAAJEAAAAAAAAA0QAAAAAAAAC5AAAAAAAAAOUA=', dtype: 'f8' },
            yaxis: 'y'
        }
    ],
    layout: {
        legend: { tracegroupgap: 0 },
        margin: { t: 60 },
        template: CAPTURED_TEMPLATE,
        title: { text: 'Line numpy' },
        xaxis: { anchor: 'y', domain: [0.0, 1.0], title: { text: 'Time [s]' } },
        yaxis: { anchor: 'x', domain: [0.0, 1.0], title: { text: 'Flux' } }
    }
};

// Captured Plotly 7.3.0 `px.scatter` with categorical color/symbol/legend.
const EXPRESS_SCATTER_CATEGORICAL = {
    data: [
        {
            customdata: [['alpha'], ['alpha']],
            hovertemplate: 'group=%{customdata[0]}<br>x=%{x}<br>y=%{y}<br>size=%{marker.size}<extra></extra>',
            legendgroup: 'alpha',
            marker: { color: '#636efa', size: { bdata: 'BAg=', dtype: 'i1' }, sizemode: 'area', sizeref: 0.025, symbol: 'circle' },
            mode: 'markers',
            name: 'alpha',
            orientation: 'v',
            showlegend: true,
            type: 'scatter',
            x: { bdata: 'AQI=', dtype: 'i1' },
            xaxis: 'x',
            y: { bdata: 'AAAAAAAABEBmZmZmZmYQQA==', dtype: 'f8' },
            yaxis: 'y'
        },
        {
            customdata: [['beta'], ['beta']],
            hovertemplate: 'group=%{customdata[0]}<br>x=%{x}<br>y=%{y}<br>size=%{marker.size}<extra></extra>',
            legendgroup: 'beta',
            marker: { color: '#EF553B', size: { bdata: 'Bgo=', dtype: 'i1' }, sizemode: 'area', sizeref: 0.025, symbol: 'diamond' },
            mode: 'markers',
            name: 'beta',
            orientation: 'v',
            showlegend: true,
            type: 'scatter',
            x: { bdata: 'AwQ=', dtype: 'i1' },
            xaxis: 'x',
            y: { bdata: 'ZmZmZmZmCkAAAAAAAAAUQA==', dtype: 'f8' },
            yaxis: 'y'
        }
    ],
    layout: {
        legend: { itemsizing: 'constant', title: { text: 'group' }, tracegroupgap: 0 },
        margin: { t: 60 },
        template: CAPTURED_TEMPLATE,
        title: { text: 'Categorical scatter' },
        xaxis: { anchor: 'y', domain: [0.0, 1.0], title: { text: 'x' } },
        yaxis: { anchor: 'x', domain: [0.0, 1.0], title: { text: 'y' } }
    }
};

function capturedBarStack() {
    return {
        data: [
            {
                hovertemplate: 'group=%{x}<br>y=%{y}<extra></extra>',
                legendgroup: 'alpha',
                marker: { color: '#636efa', pattern: { shape: '' } },
                name: 'alpha',
                orientation: 'v',
                showlegend: true,
                textposition: 'auto',
                texttemplate: '%{y}',
                type: 'bar',
                x: ['alpha', 'alpha'],
                xaxis: 'x',
                y: { bdata: 'AAAAAAAABEBmZmZmZmYQQA==', dtype: 'f8' },
                yaxis: 'y'
            },
            {
                hovertemplate: 'group=%{x}<br>y=%{y}<extra></extra>',
                legendgroup: 'beta',
                marker: { color: '#EF553B', pattern: { shape: '' } },
                name: 'beta',
                orientation: 'v',
                showlegend: true,
                textposition: 'auto',
                texttemplate: '%{y}',
                type: 'bar',
                x: ['beta', 'beta'],
                xaxis: 'x',
                y: { bdata: 'ZmZmZmZmCkAAAAAAAAAUQA==', dtype: 'f8' },
                yaxis: 'y'
            }
        ],
        layout: {
            barmode: 'stack',
            legend: { title: { text: 'group' }, tracegroupgap: 0 },
            margin: { t: 60 },
            template: CAPTURED_TEMPLATE,
            xaxis: {
                anchor: 'y',
                categoryarray: ['alpha', 'beta'],
                categoryorder: 'array',
                domain: [0.0, 1.0],
                title: { text: 'group' }
            },
            yaxis: { anchor: 'x', domain: [0.0, 1.0], title: { text: 'y' } }
        }
    };
}

function capturedBarGroup() {
    const base = capturedBarStack();
    const layout: Record<string, unknown> = { ...base.layout, barmode: 'group' };
    const { categoryarray: _a, categoryorder: _o, ...xaxis } = base.layout.xaxis;
    void _a;
    void _o;
    layout.xaxis = { ...xaxis, title: { text: 'x' } };
    const data = base.data.map((trace, index) => {
        const entry: Record<string, unknown> = {
            ...trace,
            alignmentgroup: 'True',
            offsetgroup: index === 0 ? 'alpha' : 'beta',
            x: index === 0 ? [1, 2] : [3, 4]
        };
        delete entry.texttemplate;
        return entry;
    });
    return { data, layout };
}

function capturedHeatmap() {
    return {
        data: [
            {
                coloraxis: 'coloraxis',
                hovertemplate: 'Mode: %{x}<br>Row: %{y}<br>Count: %{z}<extra></extra>',
                name: '0',
                texttemplate: '%{z}',
                type: 'heatmap',
                x: ['a', 'b', 'c'],
                xaxis: 'x',
                y: ['r1', 'r2'],
                yaxis: 'y',
                z: { bdata: 'AAAAAAAAAAAAAAAAAADwPwAAAAAAAABAAAAAAAAACEAAAAAAAAAQQAAAAAAAABRA', dtype: 'f8', shape: '2, 3' }
            }
        ],
        layout: {
            coloraxis: {
                autocolorscale: false,
                colorbar: { title: { text: 'Count' } },
                colorscale: [
                    [0.0, '#440154'],
                    [0.1111111111111111, '#482878'],
                    [0.2222222222222222, '#3e4989'],
                    [0.3333333333333333, '#31688e'],
                    [0.4444444444444444, '#26828e'],
                    [0.5555555555555556, '#1f9e89'],
                    [0.6666666666666666, '#35b779'],
                    [0.7777777777777778, '#6ece58'],
                    [0.8888888888888888, '#b5de2b'],
                    [1.0, '#fde725']
                ]
            },
            margin: { t: 60 },
            template: CAPTURED_TEMPLATE,
            xaxis: {
                anchor: 'y',
                constrain: 'domain',
                domain: [0.0, 1.0],
                scaleanchor: 'y',
                title: { text: 'Mode' }
            },
            yaxis: {
                anchor: 'x',
                autorange: 'reversed',
                constrain: 'domain',
                domain: [0.0, 1.0],
                title: { text: 'Row' }
            }
        }
    };
}

function capturedTwoScaleSubplots() {
    return {
        data: [
            { name: 'left', type: 'scatter', x: [1, 2, 3], xaxis: 'x', y: [1, 2, 3], yaxis: 'y' },
            { name: 'right', type: 'scatter', x: [1, 2, 3], xaxis: 'x', y: [300, 200, 100], yaxis: 'y2' },
            { name: 'bars', type: 'bar', x: ['p', 'q'], xaxis: 'x2', y: [4, 5], yaxis: 'y3' }
        ],
        layout: {
            annotations: [
                {
                    font: { size: 16 },
                    showarrow: false,
                    text: 'A',
                    x: 0.185,
                    xanchor: 'center',
                    xref: 'paper',
                    y: 1.0,
                    yanchor: 'bottom',
                    yref: 'paper'
                },
                {
                    font: { size: 16 },
                    showarrow: false,
                    text: 'B',
                    x: 0.755,
                    xanchor: 'center',
                    xref: 'paper',
                    y: 1.0,
                    yanchor: 'bottom',
                    yref: 'paper'
                }
            ],
            hovermode: 'x unified',
            template: CAPTURED_TEMPLATE,
            title: { text: 'Two scales and columns' },
            xaxis: { anchor: 'y', domain: [0.0, 0.37] },
            xaxis2: { anchor: 'y3', domain: [0.57, 0.94] },
            yaxis: { anchor: 'x', domain: [0.0, 1.0], title: { text: 'left' } },
            yaxis2: { anchor: 'x', overlaying: 'y', side: 'right', title: { text: 'right' } },
            yaxis3: { anchor: 'x2', domain: [0.0, 1.0] }
        }
    };
}

function capturedFacets() {
    return {
        data: [
            {
                hovertemplate: 'region=north<br>cat=A<br>x=%{x}<br>y=%{y}<extra></extra>',
                type: 'scatter',
                mode: 'lines+markers',
                x: [1, 2],
                y: [1, 4],
                xaxis: 'x',
                yaxis: 'y'
            },
            {
                hovertemplate: 'region=north<br>cat=B<br>x=%{x}<br>y=%{y}<extra></extra>',
                type: 'scatter',
                mode: 'lines+markers',
                x: [2, 3],
                y: [4, 2],
                xaxis: 'x2',
                yaxis: 'y2'
            },
            {
                hovertemplate: 'region=south<br>cat=A<br>x=%{x}<br>y=%{y}<extra></extra>',
                type: 'scatter',
                mode: 'lines+markers',
                x: [3, 4],
                y: [3, 1],
                xaxis: 'x3',
                yaxis: 'y3'
            },
            {
                hovertemplate: 'region=south<br>cat=B<br>x=%{x}<br>y=%{y}<extra></extra>',
                type: 'scatter',
                mode: 'lines+markers',
                x: [1, 2],
                y: [2, 5],
                xaxis: 'x4',
                yaxis: 'y4'
            }
        ],
        layout: {
            annotations: [
                {
                    font: {},
                    showarrow: false,
                    text: 'cat=A',
                    x: 0.115,
                    xanchor: 'center',
                    xref: 'paper',
                    y: 1.0,
                    yanchor: 'bottom',
                    yref: 'paper'
                },
                {
                    font: {},
                    showarrow: false,
                    text: 'cat=B',
                    x: 0.365,
                    xanchor: 'center',
                    xref: 'paper',
                    y: 1.0,
                    yanchor: 'bottom',
                    yref: 'paper'
                }
            ],
            legend: { tracegroupgap: 0 },
            margin: { t: 60 },
            template: CAPTURED_TEMPLATE,
            xaxis: { anchor: 'y', domain: [0, 0.23], title: { text: 'x' } },
            xaxis2: { anchor: 'y2', domain: [0.25, 0.48], matches: 'x', title: { text: 'x' } },
            xaxis3: { anchor: 'y3', domain: [0.5, 0.73], matches: 'x', showticklabels: false },
            xaxis4: { anchor: 'y4', domain: [0.75, 0.98], matches: 'x', showticklabels: false },
            yaxis: { anchor: 'x', domain: [0, 0.485], title: { text: 'y' } },
            yaxis2: { anchor: 'x2', domain: [0, 0.485], matches: 'y', showticklabels: false },
            yaxis3: { anchor: 'x3', domain: [0.515, 1], matches: 'y', showticklabels: false },
            yaxis4: { anchor: 'x4', domain: [0.515, 1], matches: 'y', showticklabels: false }
        }
    };
}

function capturedUnequalGrid() {
    return {
        data: [
            { name: 'top', type: 'scatter', x: [1, 2], y: [1, 2], xaxis: 'x', yaxis: 'y' },
            { name: 'bl', type: 'bar', x: ['a', 'b'], y: [2, 1], xaxis: 'x2', yaxis: 'y2' },
            { name: 'br', type: 'scatter', x: [1, 2], y: [3, 4], xaxis: 'x3', yaxis: 'y3' }
        ],
        layout: {
            template: CAPTURED_TEMPLATE,
            title: { text: 'Unequal grid' },
            xaxis: { anchor: 'y', domain: [0, 1] },
            xaxis2: { anchor: 'y2', domain: [0, 0.45] },
            xaxis3: { anchor: 'y3', domain: [0.55, 1] },
            yaxis: { anchor: 'x', domain: [0.575, 1] },
            yaxis2: { anchor: 'x2', domain: [0, 0.425] },
            yaxis3: { anchor: 'x3', domain: [0, 0.425] }
        }
    };
}

function capturedSurface() {
    return {
        data: [
            {
                colorscale: [
                    [0.0, '#440154'],
                    [0.5, '#21918c'],
                    [1.0, '#fde725']
                ],
                type: 'surface',
                x: { bdata: typedArrayBase64([0, 0.5, 1], 'f8'), dtype: 'f8' },
                y: { bdata: typedArrayBase64([0, 1], 'f8'), dtype: 'f8' },
                z: { bdata: typedArrayBase64([0, 0.5, 1, 1, 0.5, 0], 'f8'), dtype: 'f8', shape: '2, 3' }
            }
        ],
        layout: {
            scene: {
                xaxis: { title: { text: 'X' } },
                yaxis: { title: { text: 'Y' } },
                zaxis: { title: { text: 'Z' } }
            },
            template: CAPTURED_TEMPLATE,
            title: { text: 'Surface' }
        }
    };
}

describe('Plotly normalization: real Express and graph_objects shapes', () => {
    it('normalizes a real Plotly Express line payload with numpy typed arrays', () => {
        const before = JSON.stringify(EXPRESS_LINE);
        const figure = expectOk(EXPRESS_LINE);
        expect(JSON.stringify(EXPRESS_LINE)).toBe(before);
        expect(figure.traceCount).toBe(1);
        const trace = figure.data[0];
        expect(trace.type).toBe('scatter');
        if (trace.type !== 'scatter') {
            return;
        }
        expect(trace.x).toEqual([1, 2, 3, 4]);
        expect(trace.y).toEqual([10, 20, 15, 25]);
        expect(trace.mode).toBe('lines');
        expect(trace.xaxis).toBe('x');
        expect(trace.yaxis).toBe('y');
        expect(trace.hovertemplate).toBe('Time [s]=%{x}\nFlux=%{y}');
        expect(figure.layout.title?.text).toBe('Line numpy');
        expect(figure.layout.axes.x?.anchor).toBe('y');
        expect(figure.layout.axes.x?.domain).toEqual([0, 1]);
        expect(figure.layout.axes.x?.title?.text).toBe('Time [s]');
        expect(figure.layout.axes.y?.title?.text).toBe('Flux');
        // Template reduced to explicit safe style subset.
        expect(figure.layout.template).toEqual({
            layout: {
                colorway: CAPTURED_TEMPLATE.layout.colorway,
                font: { color: '#2a3f5f' },
                paper_bgcolor: 'white',
                plot_bgcolor: '#E5ECF6',
                hoverlabel: { align: 'left' },
                xaxis: { gridcolor: 'white', linecolor: 'white', zerolinecolor: 'white', zerolinewidth: 2, ticks: '' },
                yaxis: { gridcolor: 'white', linecolor: 'white', zerolinecolor: 'white', zerolinewidth: 2, ticks: '' },
                scene: {
                    xaxis: { gridcolor: 'white', linecolor: 'white', zerolinecolor: 'white', ticks: '', gridwidth: 2 },
                    yaxis: { gridcolor: 'white', linecolor: 'white', zerolinecolor: 'white', ticks: '', gridwidth: 2 },
                    zaxis: { gridcolor: 'white', linecolor: 'white', zerolinecolor: 'white', ticks: '', gridwidth: 2 }
                }
            }
        });
        expect(JSON.stringify(figure.layout.template)).not.toContain('geo');
        expect(JSON.stringify(figure.layout.template)).not.toContain('map');
        expect(figure.summaryLines.join('\n')).toContain('Line numpy');
        expect(figure.summaryLines.join('\n')).toContain('Time [s]');
        expect(figure.summaryLines.join('\n')).toContain('Flux');
        expect(plotlyFigureAriaLabel(figure)).toContain('Line numpy');
        expect(describePlotlyFigure(figure)).toContain('4 plotted samples');
    });

    it('preserves categorical legend, marker sizes/symbols and customdata', () => {
        const figure = expectOk(EXPRESS_SCATTER_CATEGORICAL);
        expect(figure.traceCount).toBe(2);
        const first = figure.data[0];
        expect(first.type).toBe('scatter');
        if (first.type !== 'scatter') {
            return;
        }
        expect(first.name).toBe('alpha');
        expect(first.legendgroup).toBe('alpha');
        expect(first.marker?.color).toBe('#636efa');
        expect(first.marker?.size).toEqual([4, 8]);
        expect(first.marker?.symbol).toBe('circle');
        expect(first.marker?.sizemode).toBe('area');
        expect(first.customdata).toEqual([['alpha'], ['alpha']]);
        expect(figure.layout.legend?.title?.text).toBe('group');
        expect(figure.layout.legend?.itemsizing).toBe('constant');
        expect(figure.summaryLines.join('\n')).toContain('group');
    });

    it('normalizes grouped and stacked bars with category ordering and text templates', () => {
        const stacked = expectOk(capturedBarStack());
        expect(stacked.layout.barmode).toBe('stack');
        expect(stacked.layout.axes.x?.categoryorder).toBe('array');
        expect(stacked.layout.axes.x?.categoryarray).toEqual(['alpha', 'beta']);
        const bar = stacked.data[0];
        if (bar.type !== 'bar') {
            throw new Error('expected bar');
        }
        expect(bar.orientation).toBe('v');
        expect(bar.texttemplate).toBe('%{y}');
        expect(bar.textposition).toBe('auto');
        expect(bar.marker?.pattern).toBeUndefined();

        const grouped = expectOk(capturedBarGroup());
        expect(grouped.layout.barmode).toBe('group');
        const groupedBar = grouped.data[0];
        if (groupedBar.type !== 'bar') {
            throw new Error('expected bar');
        }
        expect(groupedBar.offsetgroup).toBe('alpha');
        expect(groupedBar.alignmentgroup).toBe('True');
    });

    it('normalizes numeric outer-point bars and rejects malformed bar data', () => {
        const figure = expectOk({
            data: [
                { type: 'bar', x: { bdata: 'ZA==', dtype: 'i1' }, y: { bdata: 'BQ==', dtype: 'i1' } },
                { type: 'bar', x: { bdata: 'yAA=', dtype: 'i2' }, y: { bdata: 'CA==', dtype: 'i1' } }
            ],
            layout: { barmode: 'relative', legend: { title: { text: 'color' }, tracegroupgap: 0 } }
        });
        expect(figure.data.map((trace) => (trace.type === 'bar' ? trace.x : []))).toEqual([[100], [200]]);
        expect(figure.layout.barmode).toBe('relative');
        expectFail({ data: [{ type: 'bar', x: [1, 2], y: [1] }] }, 'lengths differ');
        expectFail({ data: [{ type: 'bar', x: [1], y: [1], orientation: 'diagonal' }] }, 'orientation');
    });

    it('normalizes log axes and preserves log semantics with a warning for non-positive values', () => {
        const figure = expectOk({
            data: [{ type: 'scatter', mode: 'lines+markers', x: [1, 10, 100, 1000], y: [0.1, 1, 10, 100] }],
            layout: {
                template: CAPTURED_TEMPLATE,
                xaxis: { type: 'log', title: { text: 'Energy [eV]' } },
                yaxis: { type: 'log', title: { text: 'Cross section [barn]' } }
            }
        });
        expect(figure.layout.axes.x?.type).toBe('log');
        expect(figure.layout.axes.y?.type).toBe('log');
        expect(figure.summaryLines.join('\n')).toContain('log');
        expect(plotlyFigureToSimpleChart(figure)).toMatchObject({ logX: true, logY: true, xTitle: 'Energy [eV]' });

        const withNonPositive = expectOk({
            data: [{ type: 'scatter', x: [-1, 1, 10], y: [1, 2, 3] }],
            layout: { xaxis: { type: 'log' } }
        });
        expect(withNonPositive.warnings.join(' ')).toContain('log axis "x"');
        expectFail({ data: [{ type: 'scatter', x: [1], y: [1] }], layout: { xaxis: { type: 'log', range: [-1, 2] } } }, 'positive');
    });

    it('normalizes a real heatmap with shaped typed array, coloraxis and reversed axis', () => {
        const figure = expectOk(capturedHeatmap());
        const trace = figure.data[0];
        if (trace.type !== 'heatmap') {
            throw new Error('expected heatmap');
        }
        expect(trace.z).toEqual([
            [0, 1, 2],
            [3, 4, 5]
        ]);
        expect(trace.x).toEqual(['a', 'b', 'c']);
        expect(trace.y).toEqual(['r1', 'r2']);
        expect(trace.coloraxis).toBe('coloraxis');
        expect(trace.texttemplate).toBe('%{z}');
        expect(figure.layout.axes.y?.autorange).toBe('reversed');
        expect(figure.layout.axes.x?.scaleanchor).toBe('y');
        expect(figure.layout.coloraxes.coloraxis?.colorbar?.title?.text).toBe('Count');
        expect(figure.layout.coloraxes.coloraxis?.colorscale).toHaveLength(10);
        expect(figure.heatmapCells).toBe(6);
        expect(figure.stats.samples).toBe(0);
        expect(figure.summaryLines.join('\n')).toContain('2×3 cells');
        expect(figure.summaryLines.join('\n')).toContain('z 0 to 5');
        // Colorbar title carries units that the simple SVG renderer lacks.
        expect(plotlyFigureToSimpleChart(figure)).toBeUndefined();
    });

    it('normalizes continuous marker color fields, area stacks and bar bases', () => {
        const continuous = expectOk({
            data: [
                {
                    hovertemplate: 'x=%{x}<br>y=%{y}<br>val=%{marker.color}<extra></extra>',
                    legendgroup: '',
                    marker: {
                        color: { bdata: typedArrayBase64([10, 20, 30, 40], 'f8'), dtype: 'f8' },
                        coloraxis: 'coloraxis',
                        symbol: 'circle'
                    },
                    mode: 'markers',
                    name: '',
                    orientation: 'v',
                    showlegend: false,
                    type: 'scatter',
                    x: { bdata: 'AQIDBA==', dtype: 'i1' },
                    xaxis: 'x',
                    y: { bdata: 'AgMEBQ==', dtype: 'i1' },
                    yaxis: 'y'
                }
            ],
            layout: {
                coloraxis: { colorbar: { title: { text: 'val' } }, colorscale: 'Viridis' },
                legend: { tracegroupgap: 0 },
                margin: { t: 60 },
                template: CAPTURED_TEMPLATE
            }
        });
        const trace = continuous.data[0];
        if (trace.type !== 'scatter') {
            throw new Error('expected scatter');
        }
        expect(trace.marker?.color).toEqual([10, 20, 30, 40]);
        expect(trace.marker?.coloraxis).toBe('coloraxis');
        expect(continuous.layout.coloraxes.coloraxis?.colorbar?.title?.text).toBe('val');
        expect(continuous.summaryLines.join('\n')).toContain('marker color field');
        expect(continuous.summaryLines.join('\n')).toContain('color scale "val"');
        expect(plotlyFigureToSimpleChart(continuous)).toBeUndefined();

        const area = expectOk({
            data: [
                {
                    fillpattern: { shape: '' },
                    hovertemplate: 'x=%{x}<br>y=%{y}<extra></extra>',
                    legendgroup: '',
                    line: { color: '#636efa' },
                    marker: { symbol: 'circle' },
                    mode: 'lines',
                    name: '',
                    orientation: 'v',
                    showlegend: false,
                    stackgroup: '1',
                    x: { bdata: 'AQIDBA==', dtype: 'i1' },
                    xaxis: 'x',
                    y: { bdata: 'AgMEBQ==', dtype: 'i1' },
                    yaxis: 'y',
                    type: 'scatter'
                }
            ],
            layout: {}
        });
        const areaTrace = area.data[0];
        if (areaTrace.type !== 'scatter') {
            throw new Error('expected scatter');
        }
        expect(areaTrace.stackgroup).toBe('1');
        expect(areaTrace.fillpattern).toBeUndefined();
        expect(area.summaryLines.join('\n')).toContain('stack group "1"');
        expect(plotlyFigureToSimpleChart(area)).toBeUndefined();

        const base = expectOk({
            data: [
                {
                    base: [10, 20, 30],
                    hovertemplate: 'base=%{base}<br>x=%{x}<br>y=%{y}<extra></extra>',
                    marker: { color: '#636efa', pattern: { shape: '' } },
                    name: '',
                    orientation: 'v',
                    showlegend: false,
                    textposition: 'auto',
                    type: 'bar',
                    x: ['a', 'b', 'c'],
                    xaxis: 'x',
                    y: [2, 3, 4],
                    yaxis: 'y'
                }
            ],
            layout: { barmode: 'relative' }
        });
        const baseTrace = base.data[0];
        if (baseTrace.type !== 'bar') {
            throw new Error('expected bar');
        }
        expect(baseTrace.base).toEqual([10, 20, 30]);
        expect(baseTrace.hovertemplate).toBe('base=%{base}\nx=%{x}\ny=%{y}');
        expect(plotlyFigureToSimpleChart(base)).toBeUndefined();
        expectFail({ data: [{ type: 'bar', x: [1, 2], y: [1, 2], base: [0] }] }, 'base length');
        expectFail(
            {
                data: [{ type: 'scatter', x: [1], y: [1], marker: { color: [1], coloraxis: 'coloraxis9' } }],
                layout: { coloraxis: {} }
            },
            'not defined'
        );
    });

    it('preserves safe layout shapes without images or script fields', () => {
        const figure = expectOk({
            data: [{ type: 'scatter', x: [1, 2], y: [3, 4] }],
            layout: {
                shapes: [
                    {
                        type: 'line',
                        x0: 1,
                        x1: 2,
                        y0: 3,
                        y1: 4,
                        line: { color: 'gray', width: 1, dash: 'dash' }
                    },
                    {
                        type: 'rect',
                        x0: 0,
                        x1: 1,
                        y0: 0,
                        y1: 1,
                        xref: 'paper',
                        yref: 'paper',
                        fillcolor: 'rgba(0,0,0,0)',
                        layer: 'below'
                    }
                ]
            }
        });
        expect(figure.layout.shapes).toHaveLength(2);
        expect(figure.layout.shapes[0]).toMatchObject({ type: 'line', x0: 1, x1: 2, line: { color: 'gray', dash: 'dash' } });
        expect(plotlyFigureToSimpleChart(figure)).toBeUndefined();
        expectFail({ data: [{ type: 'scatter', x: [1], y: [1] }], layout: { shapes: [{ type: 'path', path: 'M0,0' }] } }, 'shape');
    });

    it('preserves make_subplots two-y-scale bindings without flattening multi-axis data', () => {
        const figure = expectOk(capturedTwoScaleSubplots());
        expect(figure.traceCount).toBe(3);
        expect(figure.data[1].type === 'scatter' && figure.data[1].yaxis).toBe('y2');
        expect(figure.data[2].type === 'bar' && figure.data[2].yaxis).toBe('y3');
        expect(figure.layout.axes.y2?.overlaying).toBe('y');
        expect(figure.layout.axes.y2?.side).toBe('right');
        expect(figure.layout.axes.y2?.title?.text).toBe('right');
        expect(figure.layout.axes.x2?.domain).toEqual([0.57, 0.94]);
        expect(figure.layout.axes.y3?.domain).toEqual([0, 1]);
        expect(figure.layout.annotations).toHaveLength(2);
        expect(plotlyFigureToSimpleChart(figure)).toBeUndefined();
        expect(figure.summaryLines.join('\n')).toContain('overlaying y');
        expect(figure.summaryLines.join('\n')).toContain('domain 0.57 to 0.94');
    });

    it('preserves facets and matches references and unequal grids', () => {
        const facets = expectOk(capturedFacets());
        expect(facets.traceCount).toBe(4);
        expect(facets.layout.axes.x2?.matches).toBe('x');
        expect(facets.layout.axes.y3?.matches).toBe('y');
        expect(facets.layout.axes.x3?.showticklabels).toBe(false);
        expect(facets.layout.annotations.map((annotation) => annotation.text)).toEqual(['cat=A', 'cat=B']);
        const unequal = expectOk(capturedUnequalGrid());
        expect(unequal.layout.axes.x2?.domain).toEqual([0, 0.45]);
        expect(unequal.layout.axes.x3?.domain).toEqual([0.55, 1]);
        expect(unequal.layout.axes.y?.domain).toEqual([0.575, 1]);
        expect(unequal.layout.axes.y2?.domain).toEqual([0, 0.425]);
    });

    it('normalizes asymmetric error bars and refuses mismatched/unsafe variants', () => {
        const figure = expectOk({
            data: [
                {
                    type: 'scatter',
                    mode: 'markers',
                    x: [1, 2, 3],
                    y: [10, 20, 30],
                    error_y: {
                        array: [2, 3, 4],
                        arrayminus: [1, 1.5, 2],
                        color: '#333',
                        symmetric: false,
                        thickness: 1.5,
                        type: 'data',
                        width: 2
                    }
                }
            ],
            layout: { title: { text: 'Asymmetric error bars' } }
        });
        const trace = figure.data[0];
        if (trace.type !== 'scatter') {
            throw new Error('expected scatter');
        }
        expect(trace.error_y).toEqual({
            array: [2, 3, 4],
            arrayminus: [1, 1.5, 2],
            color: '#333',
            symmetric: false,
            thickness: 1.5,
            type: 'data',
            width: 2
        });
        expect(plotlyFigureToSimpleChart(figure)).toBeUndefined();
        expectFail({ data: [{ type: 'scatter', x: [1, 2], y: [1, 2], error_y: { type: 'data', array: [1] } }] }, 'length');
        expectFail(
            { data: [{ type: 'scatter', x: [1, 2], y: [1, 2], error_y: { type: 'data', symmetric: false, array: [1, 2] } }] },
            'arrayminus'
        );
        expectFail({ data: [{ type: 'scatter', x: [1], y: [1], error_y: { type: 'data', array: [-1] } }] }, 'negative');
        expectFail({ data: [{ type: 'scatter', x: [1], y: [1], error_y: { type: 'percent', value: 5, array: [1] } }] }, 'only valid');
    });

    it('joins validated CadQuery parts with local index offsets and sRGB colors only for native solid meshes', () => {
        const red = {
            type: 'mesh3d',
            name: 'Part 1',
            color: '#ff0000',
            x: [0, 1, 0],
            y: [0, 0, 1],
            z: [0, 0, 0],
            i: [0],
            j: [1],
            k: [2]
        };
        const blue = { ...red, name: 'Part 2', color: '#0000ff', z: [2, 2, 2] };
        const layout = { title: { text: 'CadQuery' }, scene: { aspectmode: 'data' } };
        const mesh = cadQueryMesh(expectOk({ data: [red, blue], layout }));
        expect(mesh?.indices).toEqual(Uint32Array.of(0, 1, 2, 3, 4, 5));
        expect(mesh?.bounds.max).toEqual([1, 1, 2]);
        expect(mesh?.vertexColors).toEqual(Uint8Array.of(255, 0, 0, 255, 0, 0, 255, 0, 0, 0, 0, 255, 0, 0, 255, 0, 0, 255));
        expect(cadQueryMesh(expectOk({ data: [red] }))).toBeUndefined();
        for (const other of [{ visible: false }, { opacity: 0.2 }, { color: 'green' }, { intensity: [1, 2, 3] }]) {
            expect(cadQueryMesh(expectOk({ data: [red, { ...blue, ...other }], layout }))).toBeUndefined();
        }
    });

    it('normalizes 3D scatter, surface and mesh3d with static bounded scenes', () => {
        const scatter3d = expectOk({
            data: [
                {
                    hovertemplate: 'color=r<br>x=%{x}<br>y=%{y}<br>z=%{z}<br>size=%{marker.size}<extra></extra>',
                    legendgroup: 'r',
                    marker: { color: '#636efa', size: { bdata: 'AQ==', dtype: 'i1' }, sizemode: 'area', sizeref: 0.0075, symbol: 'circle' },
                    mode: 'markers',
                    name: 'r',
                    scene: 'scene',
                    showlegend: true,
                    type: 'scatter3d',
                    x: { bdata: 'AQ==', dtype: 'i1' },
                    y: { bdata: 'Ag==', dtype: 'i1' },
                    z: { bdata: 'AA==', dtype: 'i1' }
                }
            ],
            layout: {
                legend: { itemsizing: 'constant', title: { text: 'color' }, tracegroupgap: 0 },
                margin: { t: 60 },
                scene: {
                    aspectmode: 'data',
                    camera: { eye: { x: 1.25, y: 1.25, z: 1.25 }, up: { x: 0, y: 0, z: 1 } },
                    domain: { x: [0, 1], y: [0, 1] },
                    xaxis: { title: { text: 'x' } },
                    yaxis: { title: { text: 'y' } },
                    zaxis: { title: { text: 'z' } }
                },
                template: CAPTURED_TEMPLATE
            }
        });
        expect(scatter3d.is3d).toBe(true);
        expect(scatter3d.traceKinds).toEqual(['scatter3d']);
        expect(scatter3d.layout.scenes.scene?.camera?.eye).toEqual({ x: 1.25, y: 1.25, z: 1.25 });
        expect(scatter3d.summaryLines.join('\n')).toContain('3D');
        expect(scatter3d.summaryLines.join('\n')).toContain('static camera');
        expect(plotlyFigureToSimpleChart(scatter3d)).toBeUndefined();

        const minimalSurface = expectOk({
            data: [
                {
                    type: 'surface',
                    z: [
                        [1, 2],
                        [3, 4]
                    ]
                }
            ]
        });
        const minimalSurfaceTrace = minimalSurface.data[0];
        if (minimalSurfaceTrace.type !== 'surface') {
            throw new Error('expected surface');
        }
        expect(minimalSurfaceTrace.x).toBeUndefined();
        expect(minimalSurfaceTrace.y).toBeUndefined();
        expect(minimalSurface.sampleCount).toBe(4);

        const surface = expectOk(capturedSurface());
        expect(surface.is3d).toBe(true);
        const surfaceTrace = surface.data[0];
        if (surfaceTrace.type !== 'surface') {
            throw new Error('expected surface');
        }
        expect(surfaceTrace.z).toEqual([
            [0, 0.5, 1],
            [1, 0.5, 0]
        ]);
        expect(surfaceTrace.x).toEqual([0, 0.5, 1]);
        expect(surfaceTrace.y).toEqual([0, 1]);
        expect(surface.summaryLines.join('\n')).toContain('2×3 grid');
        expect(surface.summaryLines.join('\n')).toContain('z 0 to 1');

        const mesh = expectOk({
            data: [
                {
                    colorscale: [
                        [0, '#00224e'],
                        [1, '#fde725']
                    ],
                    i: [0, 0, 0, 1],
                    intensity: [0, 1, 2, 3],
                    j: [1, 2, 3, 2],
                    k: [2, 3, 1, 3],
                    name: 'tet',
                    opacity: 0.8,
                    type: 'mesh3d',
                    x: [0, 1, 0, 0],
                    y: [0, 0, 1, 0],
                    z: [0, 0, 0, 1]
                }
            ],
            layout: { template: CAPTURED_TEMPLATE }
        });
        const meshTrace = mesh.data[0];
        if (meshTrace.type !== 'mesh3d') {
            throw new Error('expected mesh3d');
        }
        expect(meshTrace.i).toEqual([0, 0, 0, 1]);
        expect(meshTrace.intensity).toEqual([0, 1, 2, 3]);
        expect(mesh.sampleCount).toBe(8);
        expect(mesh.summaryLines.join('\n')).toContain('4 vertices');
        expect(mesh.summaryLines.join('\n')).toContain('4 triangles');
        expect(mesh.summaryLines.join('\n')).toContain('intensity 0 to 3');
        expectFail({ data: [{ type: 'mesh3d', x: [0], y: [0], z: [0], i: [0], j: [0], k: [1] }] }, 'out of bounds');
        expectFail({ data: [{ type: 'mesh3d', x: [0], y: [0], z: [0], i: [0], j: [0], k: [0], intensity: [1, 2] }] }, 'length');
        expectFail({ data: [{ type: 'scatter3d', x: [1], y: [1], z: [1], scene: 'scene2' }] }, 'not defined');
        expectFail({ data: [{ type: 'scatter3d', x: [1], y: [2], z: [3] }], layout: { scene: { camera: { eye: 'orbit' } } } }, 'camera');
        expectFail({ data: [{ type: 'scatter3d', x: [1], y: [2], z: [3] }], layout: { scene: { aspectmode: 'stretch' } } }, 'aspectmode');
    });

    it('preserves missing rows as null with disclosure instead of silently dropping them', () => {
        const figure = expectOk({
            data: [
                {
                    hovertemplate: 'x=%{x}<br>y=%{y}<extra></extra>',
                    line: { color: '#636efa', dash: 'solid' },
                    marker: { symbol: 'circle' },
                    mode: 'lines+markers',
                    name: '',
                    type: 'scatter',
                    x: { bdata: 'AQIDBA==', dtype: 'i1' },
                    xaxis: 'x',
                    y: { bdata: 'AAAAAAAA8D8AAAAAAAD4fwAAAAAAAAhAAAAAAAAAEkA=', dtype: 'f8' },
                    yaxis: 'y'
                }
            ]
        });
        const trace = figure.data[0];
        if (trace.type !== 'scatter') {
            throw new Error('expected scatter');
        }
        expect(trace.y).toEqual([1, null, 3, 4.5]);
        expect(figure.warnings.join(' ')).toContain('preserved as gaps');
    });

    it('handles little and big endian typed arrays, lossless string integers and rejects unsafe integers', () => {
        const little = expectOk({
            data: [
                {
                    type: 'scatter',
                    x: { dtype: '<f8', bdata: typedArrayBase64([1.5, 2.5], 'f8', false) },
                    y: { dtype: '>f8', bdata: typedArrayBase64([10.25, 20.5], 'f8', true) }
                }
            ]
        });
        if (little.data[0].type !== 'scatter') {
            throw new Error('expected scatter');
        }
        expect(little.data[0].x).toEqual([1.5, 2.5]);
        expect(little.data[0].y).toEqual([10.25, 20.5]);

        const lossless = expectOk({ data: [{ type: 'scatter', x: ['9007199254740993', '9007199254740994'], y: [1, 2] }] });
        if (lossless.data[0].type !== 'scatter') {
            throw new Error('expected scatter');
        }
        expect(lossless.data[0].x).toEqual(['9007199254740993', '9007199254740994']);
        expectFail({ data: [{ type: 'scatter', x: [9007199254740993], y: [1] }] }, 'unsafe integer');
        // i8/u8 values beyond Number.MAX_SAFE_INTEGER cannot round-trip.
        const unsafeBig = btoa(String.fromCharCode(0, 0, 0, 0, 0, 0, 0x20, 0));
        expectFail({ data: [{ type: 'scatter', x: { dtype: 'i8', bdata: unsafeBig }, y: [1] }] }, 'unsafe integer');
        expectFail({ data: [{ type: 'scatter', x: { dtype: 'f2', bdata: 'AAAAAA==' }, y: [1] }] }, 'dtype');
        expectFail({ data: [{ type: 'scatter', x: { dtype: 'f8', bdata: 'not base64!' }, y: [1] }] }, 'base64');
        expectFail(
            { data: [{ type: 'scatter', x: { dtype: 'f8', bdata: typedArrayBase64([1, 2], 'f8'), shape: '2, 2' }, y: [1] }] },
            'shape'
        );
        expectFail(
            {
                data: [
                    { type: 'scatter', x: [1, 2], y: [1, 2] },
                    { type: 'heatmap', z: { dtype: 'f8', bdata: typedArrayBase64([1, 2, 3], 'f8') } }
                ]
            },
            'shape'
        );
        expectFail(
            { data: [{ type: 'heatmap', z: { dtype: 'f8', bdata: typedArrayBase64([1, 2, 3, 4], 'f8'), shape: '2, 2, 1' } }] },
            'two-dimensional'
        );
    });

    it('accepts declarative frames and rejects playback controls and invalid frame updates', () => {
        const frames = [
            {
                name: '1',
                data: [
                    {
                        hovertemplate: 'frame=1<br>x=%{x}<br>y=%{y}<extra></extra>',
                        ids: ['a'],
                        mode: 'markers',
                        type: 'scatter',
                        x: { bdata: 'AQ==', dtype: 'i1' },
                        y: { bdata: 'AQ==', dtype: 'i1' }
                    }
                ]
            },
            {
                name: '2',
                data: [{ type: 'scatter', x: [2], y: [2] }],
                traces: [0],
                duration: 500
            },
            {
                name: '3',
                data: [{ type: 'scatter', x: [3], y: [4] }],
                traces: [0],
                duration: 750
            }
        ];
        const figure = expectOk({
            data: [{ type: 'scatter', mode: 'markers', x: [1], y: [1], ids: ['a'] }],
            layout: { xaxis: { range: [0, 4] }, yaxis: { range: [0, 4] } },
            frames
        });
        expect(figure.hasFrames).toBe(true);
        expect(figure.frameCount).toBe(3);
        expect(figure.stats.frameSamples).toBe(3);
        expect(figure.frames?.map((frame) => frame.name)).toEqual(['1', '2', '3']);
        expect(figure.frames?.[1].updates[0].traceIndex).toBe(0);
        expect(figure.frames?.[1].updates[0].data).toMatchObject({ type: 'scatter', x: [2], y: [2] });
        expect(figure.frameDurationsMs).toBeUndefined();
        expect(figure.summaryLines.join('\n')).toContain('3 declarative frames');
        expect(plotlyFigureToSimpleChart(figure)).toBeUndefined();

        const timed = expectOk({
            data: [{ type: 'scatter', name: 'signal', x: [0, 1], y: [0, 1] }],
            frames: [
                { name: 'a', duration: 200, data: [{ type: 'scatter', y: [1, 2] }], traces: ['signal'] },
                { name: 'b', duration: 300, data: [{ type: 'scatter', y: [2, 3] }], traces: ['signal'] }
            ]
        });
        expect(timed.frameDurationsMs).toEqual([200, 300]);
        expect(timed.frameDurationTotalMs).toBe(500);
        expect(timed.frames?.[0].updates[0].traceIndex).toBe(0);
        expectFail(
            {
                data: [{ type: 'scatter', name: 'signal', x: [0, 1], y: [0, 1] }],
                frames: [{ name: 'a', data: [{ type: 'scatter', y: [1, 2] }], traces: ['missing'] }]
            },
            'resolve'
        );

        const pxControls = { data: [{ type: 'scatter', x: [1], y: [1] }], layout: { updatemenus: [{}] }, frames };
        expectFail(pxControls, 'playback controls');
        expectFail({ data: [{ type: 'scatter', x: [1], y: [1] }], layout: { sliders: [{}] } }, 'playback controls');
        expectFail(
            { data: [{ type: 'scatter', x: [1], y: [1] }], frames: [{ name: 'x', data: [{ type: 'bar', x: [1], y: [1] }] }] },
            'does not match'
        );
        expectFail(
            {
                data: [{ type: 'scatter', x: [1], y: [1] }],
                frames: [{ name: 'x', data: [{ type: 'scatter', x: [1], y: [1] }], traces: [3] }]
            },
            'invalid trace'
        );
        expectFail(
            {
                data: [{ type: 'scatter', x: [1], y: [1] }],
                frames: [{ name: 'x', data: [{ type: 'scatter', x: [1], y: [1] }], layout: {} }]
            },
            'layout'
        );
        expectFail(
            {
                data: [{ type: 'scatter', x: [1], y: [1] }],
                frames: [{ name: 'x', data: [{ type: 'scatter', x: [1], y: [1] }], updatemenus: [] }]
            },
            'updatemenus'
        );
        expectFail(
            {
                data: [{ type: 'scatter3d', x: [1], y: [1], z: [1] }],
                frames: [{ name: 'x', data: [{ type: 'scatter3d', x: [1], y: [1], z: [1] }] }]
            },
            'not supported'
        );

        const overFrames = {
            data: [{ type: 'scatter', x: [1], y: [1] }],
            frames: Array.from({ length: PLOTLY_LIMITS.maxFrames + 1 }, (_value, index) => ({
                name: String(index),
                data: [{ type: 'scatter', x: [1], y: [1] }]
            }))
        };
        expectFail(overFrames, 'too many frames');

        const largeFrame = Array.from({ length: 30_001 }, (_value, index) => index);
        const overBudget = {
            data: [{ type: 'scatter', x: [1], y: [1] }],
            frames: [
                { name: 'a', data: [{ type: 'scatter', x: largeFrame, y: largeFrame }] },
                { name: 'b', data: [{ type: 'scatter', x: largeFrame, y: largeFrame }] }
            ]
        };
        expectFail(overBudget, 'cumulative frame sample limit');
        expect(normalizePlotlyFigure({ data: [{ type: 'scatter', x: [1], y: [1] }] }, { allowFrames: false })).toMatchObject({ ok: true });
        expect(normalizePlotlyFigure({ data: [{ type: 'scatter', x: [1], y: [1] }], frames }, { allowFrames: false })).toMatchObject({
            ok: false
        });
    });

    it('strips template resource URLs and unsafe font/color values', () => {
        const figure = expectOk({
            data: [{ type: 'scatter', x: [1, 2], y: [3, 4] }],
            layout: {
                template: {
                    data: { scatter: [{ marker: { color: 'url(https://evil.example/a.png)' } }] },
                    layout: {
                        images: [{ source: 'https://evil.example/template.png' }],
                        font: { family: 'url(https://evil.example/font.woff)' },
                        colorway: ['#636efa', 'url(https://evil.example/c)'],
                        paper_bgcolor: 'url(https://evil.example/bg)',
                        xaxis: { gridcolor: 'rgb(1,2,3)', linecolor: 'https://evil.example/line' }
                    }
                }
            }
        });
        expect(figure.warnings.join(' ')).toContain('template');
        expect(JSON.stringify(figure.layout.template ?? null)).not.toContain('http');
        expect(JSON.stringify(figure.layout.template ?? null)).not.toContain('url(');
        expect(JSON.stringify(figure.layout.template ?? null)).not.toContain('evil');
        expect(expectOk({ data: [{ type: 'scatter', x: [1], y: [1] }], layout: { template: 'plotly_white' } }).layout.template).toBe(
            'plotly_white'
        );
        expect(expectOk({ data: [{ type: 'scatter', x: [1], y: [1] }], layout: { template: 'none' } }).layout.template).toBeUndefined();
        expectFail({ data: [{ type: 'scatter', x: [1], y: [1] }], layout: { template: 'https://evil.example/template.json' } }, 'template');
        expectFail({ data: [{ type: 'scatter', x: [1], y: [1], marker: { color: 'url(https://evil.example)' } }] }, 'URL');
        expectFail(
            { data: [{ type: 'scatter', x: [1], y: [1] }], layout: { font: { family: 'url(https://evil.example/font)' } } },
            'font URL'
        );
        expectFail({ data: [{ type: 'scatter', x: [1], y: [1], marker: { color: ['#fff', 'url(https://e)'] } }] }, 'marker color');
    });

    it('keeps customdata and HTML injection attempts inert plain text', () => {
        const figure = expectOk({
            data: [
                {
                    type: 'scatter',
                    name: '<img src=x onerror=alert(1)>Flux',
                    mode: 'markers',
                    x: [1, 2],
                    y: [3, 4],
                    customdata: [
                        ['<script>alert(1)</script>', '<b>bold</b>'],
                        ['plain', 5]
                    ],
                    hovertemplate: '<img src=x onerror=alert(1)>x=%{x}<br>y=%{y}<br>c=%{customdata[0]}%{bogus}<extra></extra>',
                    marker: { color: '#636efa' }
                }
            ],
            layout: {
                title: { text: '<a href="javascript:alert(1)">Flux</a>' },
                xaxis: { title: { text: '<b>Energy</b> < 1 MeV' } },
                annotations: [{ text: '<a href="https://evil.example">note</a>', xref: 'paper', yref: 'paper', x: 0.5, y: 0.5 }]
            }
        });
        const trace = figure.data[0];
        if (trace.type !== 'scatter') {
            throw new Error('expected scatter');
        }
        expect(trace.name).toBe('Flux');
        expect(trace.hovertemplate).toBeUndefined();
        expect(trace.customdata).toEqual([
            ['alert(1)', 'bold'],
            ['plain', 5]
        ]);
        expect(figure.layout.title?.text).toBe('Flux');
        expect(figure.layout.axes.x?.title?.text).toBe('Energy < 1 MeV');
        expect(figure.layout.annotations[0].text).toBe('note');
        expect(figure.warnings.join(' ')).toContain('HTML');
        const serialized = JSON.stringify(figure);
        expect(serialized).not.toContain('<script');
        expect(serialized).not.toContain('<img');
        expect(serialized).not.toContain('onerror');
        expect(serialized).not.toContain('javascript:');
        expect(serialized).not.toContain('href=');

        const inlineHtml = expectOk({
            data: [
                {
                    type: 'scatter',
                    x: [1],
                    y: [1],
                    name: '<b>bold</b>',
                    hovertemplate: '<b>x=%{x}</b><extra></extra>',
                    text: '<i>point</i>'
                }
            ]
        });
        const inlineTrace = inlineHtml.data[0];
        if (inlineTrace.type !== 'scatter') {
            throw new Error('expected scatter');
        }
        expect(inlineTrace.name).toBe('bold');
        expect(inlineTrace.hovertemplate).toBe('x=%{x}');
        expect(inlineTrace.text).toBe('point');
    });

    it('strips kernel config fields and exposes a fixed safe config', () => {
        const figure = expectOk({
            data: [{ type: 'scatter', x: [1, 2], y: [3, 4] }],
            layout: {},
            config: {
                displayModeBar: true,
                displaylogo: true,
                scrollZoom: true,
                editable: true,
                locale: 'fr',
                toImageButtonOptions: { filename: 'https://evil.example/upload', format: 'svg' },
                modeBarButtonsToAdd: ['sendDataToCloud'],
                responsive: false
            }
        });
        expect('config' in figure).toBe(false);
        const serialized = JSON.stringify(figure);
        expect(serialized).not.toContain('sendDataToCloud');
        expect(serialized).not.toContain('toImageButtonOptions');
        expect(serialized).not.toContain('evil.example');
        expect(safePlotlyConfig()).toEqual({
            responsive: true,
            displayModeBar: false,
            displaylogo: false,
            scrollZoom: false,
            doubleClick: 'reset+autosize',
            editable: false,
            staticPlot: false
        });
        expect(Object.isFrozen(safePlotlyConfig())).toBe(true);
        expectFail({ data: [{ type: 'scatter', x: [1], y: [1] }], config: ['bad'] }, 'config');
    });
});

describe('Plotly normalization: bounds and malformed input', () => {
    it('rejects prototype keys, unsupported fields and unsupported trace/layout kinds with concrete reasons', () => {
        expectFail(null, 'object');
        expectFail({ data: [] }, 'no traces');
        expectFail(JSON.parse('{"data":[{"type":"scatter","x":[1],"y":[1],"__proto__":{"polluted":true}}]}'), 'prototype');
        expectFail(JSON.parse('{"data":[{"type":"scatter","x":[1],"y":[1],"constructor":{"prototype":{"x":1}}}]}'), 'prototype');
        expectFail({ data: [{ type: 'scatter', x: [1], y: [1] }], extra: true }, 'top-level');
        expectFail({ data: [{ type: 'sankey' }] }, 'sankey');
        expectFail({ data: [{ type: 'scatter', x: [1], y: [1], transforms: [{ type: 'filter' }] }] }, 'transforms');
        expectFail({ data: [{ type: 'scatter', x: [1], y: [1], unknown: 1 }] }, 'unknown');
        expectFail({ data: [{ type: 'scatter', x: [1], y: [1] }], layout: { unknown: 1 } }, 'unknown');
        expectFail({ data: [{ type: 'scatter', x: [1], y: [1] }], layout: { images: [{ source: 'x' }] } }, 'images');
        expectFail({ data: [{ type: 'scatter', x: [1], y: [1] }], layout: { geo: {} } }, 'map layers');
        expectFail({ data: [{ type: 'scatter', x: [1], y: [1] }], layout: { updatemenus: [] } }, 'playback');
        expectFail({ data: [{ type: 'scatter', x: [1], y: [1] }], layout: { shapes: [{ type: 'image', x: 0, y: 0 }] } }, 'image shapes');
        expectFail({ data: [{ type: 'scatter', x: [1], y: [1], marker: { pattern: { shape: '<script>' } } }] }, 'pattern');
        expectFail({ data: [{ type: 'scatter', x: [1], y: [1], marker: { gradient: {} } }] }, 'gradient');
        expectFail({ data: [{ type: 'scatter', x: [1], y: [1] }], layout: { uirevision: 'kernel' } }, 'uirevision');
        expectFail(
            { data: new Array(PLOTLY_LIMITS.maxTraces + 1).fill(0).map(() => ({ type: 'scatter', x: [1], y: [1] })) },
            'too many traces'
        );
        const cyclic: Record<string, unknown> = { data: [{ type: 'scatter', x: [1], y: [1] }] };
        cyclic.layout = { title: cyclic };
        expectFail(cyclic, 'depth');
        expectFail({ data: [{ type: 'scatter', x: [1], y: [1] }], layout: { width: Number.NaN } }, 'layout.width');
        expectFail({ data: [{ type: 'scatter', x: [1, 2], y: [1, Infinity] }] }, 'non-finite');
        expectFail({ data: [{ type: 'scatter', x: [1], y: [1], marker: { size: Number.NaN } }] }, 'size');
        expectFail({ data: [{ type: 'scatter', x: [1], y: [1], text: new Date() }] }, 'unsupported object');
        expectFail({ data: [{ type: 'scatter', x: [1], y: [1], marker: { color: () => '#fff' } }] }, 'function');
        expectFail({ data: [{ type: 'scatter', x: [1], y: [1] }], layout: { width: new Array(PLOTLY_LIMITS.maxNodes).fill(0) } }, 'node');
        expectFail(
            {
                data: [{ type: 'scatter', x: [1], y: [1] }],
                layout: { title: { text: 'a'.repeat(PLOTLY_LIMITS.maxFigureStringBytes + 1) } }
            },
            'string byte'
        );
    });

    it('validates axis ids, anchors, domains, references and paired ticks', () => {
        expectFail(
            {
                data: [{ type: 'scatter', x: [1], y: [1], xaxis: 'x2' }],
                layout: {}
            },
            'not defined'
        );
        expectFail(
            {
                data: [{ type: 'scatter', x: [1], y: [1] }],
                layout: { xaxis2: { anchor: 'y9' } }
            },
            'anchor references'
        );
        expectFail(
            {
                data: [{ type: 'scatter', x: [1], y: [1] }],
                layout: { xaxis: { domain: [0.6, 0.4] } }
            },
            'domain'
        );
        expectFail(
            {
                data: [{ type: 'scatter', x: [1], y: [1] }],
                layout: { xaxis: { domain: [-0.1, 0.5] } }
            },
            'domain'
        );
        expectFail(
            {
                data: [{ type: 'scatter', x: [1], y: [1] }],
                layout: { yaxis2: { overlaying: 'y9' } }
            },
            'unknown axis'
        );
        expectFail(
            {
                data: [{ type: 'scatter', x: [1], y: [1] }],
                layout: { xaxis2: { matches: 'x2' } }
            },
            'itself'
        );
        expectFail(
            {
                data: [{ type: 'scatter', x: [1], y: [1] }],
                layout: { xaxis2: { matches: 'x3' }, xaxis3: { matches: 'x2' } }
            },
            'cycle'
        );
        expectFail(
            {
                data: [{ type: 'scatter', x: [1], y: [1] }],
                layout: { xaxis: { tickvals: [1, 2], ticktext: ['only one'] } }
            },
            'tickvals'
        );
        expectFail({ data: [{ type: 'scatter', x: [1], y: [1] }], layout: { xaxis: { type: 'polar' } } }, 'type');
        expectFail({ data: [{ type: 'scatter', x: [1], y: [1] }], layout: { xaxis: { categoryorder: 'random' } } }, 'categoryorder');
        expectFail({ data: [{ type: 'scatter', x: [1], y: [1] }], layout: { annotations: [{ text: 'x', xref: 'x9' }] } }, 'unknown axis');
        expectFail(
            { data: [{ type: 'scatter', x: [1], y: [1] }], layout: { shapes: [{ type: 'rect', xref: 'x9', x0: 0, x1: 1 }] } },
            'unknown axis'
        );
        const validTicks = expectOk({
            data: [{ type: 'scatter', x: [1, 2], y: [3, 4] }],
            layout: { xaxis: { tickvals: [1, 2], ticktext: ['one', 'two'], tickmode: 'array', tickangle: -30 } }
        });
        expect(validTicks.layout.axes.x?.ticktext).toEqual(['one', 'two']);
        expect(validTicks.layout.axes.x?.tickangle).toBe(-30);
    });

    it('enforces matrix, heatmap and sample caps with explicit shortening disclosure', () => {
        expectFail({ data: [{ type: 'heatmap', z: [[1, 2], [3]] }] }, 'ragged matrix');
        expectFail({ data: [{ type: 'heatmap', z: [['a', 1]] }] }, 'cells must be numbers');
        const rows = Array.from({ length: 317 }, () => new Array<number>(316).fill(1));
        expectFail({ data: [{ type: 'heatmap', z: rows }] }, 'heatmap cell limit');
        expectFail({ data: [{ type: 'surface', x: [0, 1], y: [0], z: [[1]] }] }, 'columns');
        expectFail(
            {
                data: [
                    {
                        type: 'surface',
                        x: [0],
                        y: [0, 1],
                        z: [
                            [1, 2],
                            [3, 4]
                        ]
                    }
                ]
            },
            'columns'
        );

        const count = PLOTLY_LIMITS.maxSamples + 5_000;
        const x = Array.from({ length: count }, (_value, index) => index);
        const y = x.map((value) => value * 2);
        const shortened = expectOk({ data: [{ type: 'scatter', mode: 'lines', x, y }] });
        expect(shortened.shortened).toBe(true);
        expect(shortened.sampleCount).toBe(PLOTLY_LIMITS.maxSamples);
        expect(shortened.stats.originalSamples).toBe(count);
        const trace = shortened.data[0];
        if (trace.type !== 'scatter') {
            throw new Error('expected scatter');
        }
        expect(trace.x).toHaveLength(PLOTLY_LIMITS.maxSamples);
        expect(trace.x[0]).toBe(0);
        expect(trace.x[trace.x.length - 1]).toBe(count - 1);
        expect(shortened.warnings.join(' ')).toContain(`Showing ${PLOTLY_LIMITS.maxSamples} of ${count} plotted samples`);
        expect(shortened.summaryLines.join('\n')).toContain('Shortened');
        expect(plotlyFigureToSimpleChart(shortened)).toBeUndefined();

        const twoTraces = expectOk({
            data: [
                { type: 'scatter', x: Array.from({ length: 40_000 }, (_v, i) => i), y: Array.from({ length: 40_000 }, (_v, i) => i) },
                { type: 'scatter', x: Array.from({ length: 40_000 }, (_v, i) => i), y: Array.from({ length: 40_000 }, (_v, i) => i) }
            ]
        });
        expect(twoTraces.shortened).toBe(true);
        expect(twoTraces.sampleCount).toBe(PLOTLY_LIMITS.maxSamples);
        const lengths = twoTraces.data.map((entry) => (entry.type === 'scatter' ? entry.x.length : 0));
        expect(lengths[0] + lengths[1]).toBeLessThanOrEqual(PLOTLY_LIMITS.maxSamples);
        expect(lengths[0]).toBeGreaterThan(0);
        expect(lengths[1]).toBeGreaterThan(0);
        expect(lengths[0]).toBe(lengths[1]);
    });

    it('counts nodes, depth, string bytes and rejects shape overflow', () => {
        const figure = expectOk({
            data: [{ type: 'scatter', x: [1, 2], y: [3, 4], customdata: [['row'], ['row']] }],
            layout: { title: { text: 'T' } }
        });
        expect(figure.stats.nodes).toBeGreaterThan(5);
        expect(figure.stats.depth).toBeGreaterThan(2);
        expect(figure.stats.stringBytes).toBeGreaterThan(0);
        expectFail(
            {
                data: [
                    {
                        type: 'heatmap',
                        z: { dtype: 'f8', bdata: typedArrayBase64([1], 'f8'), shape: '500, 500' }
                    }
                ]
            },
            'limit'
        );
        expectFail(
            {
                data: [
                    {
                        type: 'heatmap',
                        z: { dtype: 'f8', bdata: typedArrayBase64([1], 'f8'), shape: '1000000, 1000000' }
                    }
                ]
            },
            'limit'
        );
        expectFail({ data: [{ type: 'scatter', x: [1], y: [1], customdata: [['a', 'b'], ['c']] }] }, 'rectangular');
        expectFail({ data: [{ type: 'scatter', x: [1], y: [1], ids: ['a', 'b'] }] }, 'ids');
    });
});

describe('plotlyFigureToSimpleChart fidelity gate', () => {
    it('keeps simple cartesian scatter/bar and a plain heatmap on the local SVG path', () => {
        const scatter = expectOk({
            data: [
                { type: 'scatter', mode: 'lines+markers', name: 'Baseline', x: [1, 2, 3], y: [10, 20, 30] },
                { type: 'bar', name: 'Counts', x: [1, 2, 3], y: [2, 4, 6] }
            ],
            layout: { title: { text: 'Simple chart' }, xaxis: { title: { text: 'Distance [cm]' } }, yaxis: { title: { text: 'Flux' } } }
        });
        const simple = plotlyFigureToSimpleChart(scatter);
        expect(simple).toBeDefined();
        expect(simple?.traces).toEqual([
            { name: 'Baseline', type: 'scatter', mode: 'lines+markers', x: [1, 2, 3], y: [10, 20, 30], numericX: true },
            { name: 'Counts', type: 'bar', mode: 'bar', x: [1, 2, 3], y: [2, 4, 6], numericX: true }
        ]);
        expect(simple).toMatchObject({ title: 'Simple chart', xTitle: 'Distance [cm]', yTitle: 'Flux', shortened: false });

        const expressLine = expectOk(EXPRESS_LINE);
        const simpleLine = plotlyFigureToSimpleChart(expressLine);
        expect(simpleLine?.traces[0]).toMatchObject({
            name: '',
            type: 'scatter',
            mode: 'lines',
            x: [1, 2, 3, 4],
            y: [10, 20, 15, 25],
            numericX: true
        });
        expect(simpleLine?.title).toBe('Line numpy');

        const heatmap = expectOk({
            data: [
                {
                    type: 'heatmap',
                    x: ['a', 'b'],
                    y: [1, 0],
                    z: [
                        [1, 2],
                        [3, 6]
                    ]
                }
            ],
            layout: { xaxis: { type: 'category' } }
        });
        const simpleHeatmap = plotlyFigureToSimpleChart(heatmap);
        expect(simpleHeatmap?.heatmap).toEqual({
            x: ['a', 'b'],
            y: [1, 0],
            z: [
                [1, 2],
                [3, 6]
            ]
        });
        expect(simpleHeatmap?.traces).toEqual([]);

        const shortScatter = expectOk({ data: [{ type: 'scatter', x: [1, 2], y: [3, 4] }] });
        expect(plotlyFigureToSimpleChart(shortScatter)?.traces[0].mode).toBe('lines+markers');
    });

    it('refuses figures whose semantic features the SVG renderer cannot represent faithfully', () => {
        const simple = (data: unknown[], layout: unknown = {}) => plotlyFigureToSimpleChart(expectOk({ data, layout }));

        expect(simple([{ type: 'scatter', x: [1], y: [2], error_y: { type: 'data', array: [0.5] } }])).toBeUndefined();
        expect(simple([{ type: 'scatter', x: [1, 2], y: [1, 2], marker: { color: [1, 2] } }])).toBeUndefined();
        expect(simple([{ type: 'scatter', x: [1, 2], y: [1, 2], marker: { size: [2, 4] } }])).toBeUndefined();
        expect(simple([{ type: 'scatter', x: [1, 2], y: [1, 2], texttemplate: '%{y}' }])).toBeUndefined();
        expect(simple([{ type: 'scatter', x: [1, 2], y: [1, 2], fill: 'tozeroy' }])).toBeUndefined();
        expect(simple([{ type: 'scatter', x: [1, 2], y: [1, 2], line: { shape: 'spline' } }])).toBeUndefined();
        expect(simple([{ type: 'scatter', x: [1, 2], y: [1, 2], line: { dash: 'dash' } }])).toBeUndefined();
        expect(simple([{ type: 'scatter', x: [1, 2], y: [1, 2], mode: 'lines+text' }])).toBeUndefined();
        expect(simple([{ type: 'bar', x: ['a'], y: [1], orientation: 'h' }])).toBeUndefined();
        expect(
            simple(
                [
                    { type: 'bar', x: [1], y: [2] },
                    { type: 'bar', x: [1], y: [3] }
                ],
                { barmode: 'stack' }
            )
        ).toBeUndefined();
        expect(simple([{ type: 'scatter', x: [1], y: [2] }], { annotations: [{ text: 'x' }] })).toBeUndefined();
        expect(simple([{ type: 'scatter', x: [1], y: [2] }], { yaxis: { autorange: 'reversed' } })).toBeUndefined();
        expect(simple([{ type: 'scatter', x: [1], y: [2] }], { xaxis: { range: [0, 3] } })).toBeUndefined();
        expect(simple([{ type: 'scatter', x: [1], y: [2] }], { xaxis: { type: 'date' } })).toBeUndefined();
        expect(simple([{ type: 'scatter', x: [1], y: [2] }], { xaxis: { tickvals: [1], ticktext: ['a'] } })).toBeUndefined();
        expect(
            simple(
                [
                    { type: 'scatter', x: [1], y: [2], xaxis: 'x', yaxis: 'y' },
                    { type: 'scatter', x: [1], y: [2], xaxis: 'x2', yaxis: 'y2' }
                ],
                { xaxis2: { anchor: 'y2', domain: [0, 0.5] }, yaxis2: { anchor: 'x2', domain: [0, 1] } }
            )
        ).toBeUndefined();
        expect(simple([{ type: 'heatmap', z: [[1, 2]] }])).toBeDefined();
        expect(simple([{ type: 'heatmap', z: [[1, 2]], texttemplate: '%{z}' }])).toBeUndefined();
        expect(simple([{ type: 'heatmap', z: [[1, 2]], visible: false }])).toBeUndefined();
        expect(simple([{ type: 'heatmap', z: [[1, 2]], visible: 'legendonly' }])).toBeUndefined();
        expect(simple([{ type: 'heatmap', x: [1, 2, 100], y: [1], z: [[1, 2, 3]] }])).toBeUndefined();
        expect(simple([{ type: 'heatmap', x: [0, 1e-12, 9e-10], y: [1], z: [[1, 2, 3]] }])).toBeUndefined();
        expect(simple([{ type: 'heatmap', x: [0, 1e-12, 1e-12], y: [1], z: [[1, 2, 3]] }])).toBeUndefined();
        expect(
            simple([
                {
                    type: 'heatmap',
                    x: [0, 1, 2],
                    y: [0, 1],
                    z: [
                        [1, 2, 3],
                        [4, 5, 6]
                    ]
                }
            ])
        ).toBeUndefined();
        expect(
            simple([
                {
                    type: 'heatmap',
                    x: [0, 1, 2],
                    y: [1, 0],
                    z: [
                        [1, 2, 3],
                        [4, 5, 6]
                    ]
                }
            ])
        ).toBeDefined();
        expect(
            simple([
                {
                    type: 'heatmap',
                    x: [2, 1, 0],
                    y: [1, 0],
                    z: [
                        [1, 2, 3],
                        [4, 5, 6]
                    ]
                }
            ])
        ).toBeUndefined();
        expect(
            simple([
                {
                    type: 'heatmap',
                    x: ['a', 'b'],
                    y: ['r1', 'r2'],
                    z: [
                        [1, 2],
                        [3, 4]
                    ]
                }
            ])
        ).toBeUndefined();
        expect(
            simple([
                {
                    type: 'heatmap',
                    x: ['a', 'b'],
                    y: [1, 0],
                    z: [
                        [1, 2],
                        [3, 4]
                    ]
                }
            ])
        ).toBeUndefined();
        expect(
            simple(
                [
                    {
                        type: 'heatmap',
                        x: ['a', 'b'],
                        y: [1, 0],
                        z: [
                            [1, 2],
                            [3, 4]
                        ]
                    }
                ],
                { xaxis: { type: 'category' } }
            )
        ).toBeDefined();
        expect(
            simple([
                {
                    type: 'heatmap',
                    x: ['100', '2', '1'],
                    y: [1],
                    z: [[1, 2, 3]]
                }
            ])
        ).toBeUndefined();
        expect(
            simple([
                {
                    type: 'heatmap',
                    x: ['2024-01-01', '2024-01-03', '2024-01-10'],
                    y: [1],
                    z: [[1, 2, 3]]
                }
            ])
        ).toBeUndefined();
        expect(
            simple(
                [
                    {
                        type: 'heatmap',
                        x: ['100', '2', '1'],
                        y: [1],
                        z: [[1, 2, 3]]
                    }
                ],
                { xaxis: { type: 'category' } }
            )
        ).toBeDefined();
        expect(
            simple(
                [
                    {
                        type: 'heatmap',
                        x: ['a', 'b'],
                        y: ['r1', 'r2'],
                        z: [
                            [1, 2],
                            [3, 4]
                        ]
                    }
                ],
                { xaxis: { type: 'category' }, yaxis: { type: 'category' } }
            )
        ).toBeUndefined();
        expect(
            simple([
                {
                    type: 'heatmap',
                    z: [
                        [1, 2],
                        [3, 4]
                    ]
                }
            ])
        ).toBeUndefined();
        expect(
            simple([{ type: 'heatmap', z: [[1, 2]], coloraxis: 'coloraxis' }], {
                coloraxis: {
                    colorscale: [
                        [0, '#000000'],
                        [1, '#ffffff']
                    ]
                }
            })
        ).toBeUndefined();
        expect(
            simple([
                {
                    type: 'heatmap',
                    z: [
                        [1, null],
                        [3, 4]
                    ]
                }
            ])
        ).toBeUndefined();
        expect(
            simple([{ type: 'heatmap', z: [[1, 2]], coloraxis: 'coloraxis' }], {
                coloraxis: { colorbar: { title: { text: 'Flux [a.u.]' } } }
            })
        ).toBeUndefined();
        expect(
            simple([
                { type: 'heatmap', z: [[1, 2]] },
                { type: 'scatter', x: [1, 2], y: [1, 2] }
            ])
        ).toBeUndefined();
        expect(simple([{ type: 'scatter3d', x: [1], y: [1], z: [1] }])).toBeUndefined();
    });
});

describe('plotlyExportFilename', () => {
    it('sanitizes titles into bounded PNG filenames', () => {
        expect(plotlyExportFilename('Flux: Energy < 1 MeV / run #4')).toBe('Flux-Energy-1-MeV-run-4.png');
        expect(plotlyExportFilename('../../etc/passwd')).toBe('..-..-etc-passwd.png');
        expect(plotlyExportFilename(undefined)).toBe('plotly-figure.png');
        expect(plotlyExportFilename('a'.repeat(200)).length).toBeLessThanOrEqual(84);
    });
});
