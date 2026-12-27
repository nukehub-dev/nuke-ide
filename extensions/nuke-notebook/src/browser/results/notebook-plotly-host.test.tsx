// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import * as React from '@theia/core/shared/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
vi.mock('nuke-essentials/lib/theme/browser/components', () => ({
    Tooltip: (props: { content?: string; children?: unknown }) =>
        React.createElement('span', { 'data-tooltip': props.content }, props.children as React.ReactNode),
    NukeDialog: (props: { children?: unknown }) => React.createElement('div', { role: 'dialog' }, props.children as React.ReactNode)
}));
import { normalizePlotlyFigure } from './notebook-plotly-model';
import type { NormalizedPlotlyFigure } from './notebook-plotly-model';
import { applyPlotlyFrames, NotebookPlotlyHost } from './notebook-plotly-host';

function figureOf(input: Record<string, unknown>): NormalizedPlotlyFigure {
    const result = normalizePlotlyFigure(input);
    if (!result.ok) {
        throw new Error(result.reason);
    }
    return result.figure;
}

const simple2d = figureOf({
    data: [{ type: 'scatter', mode: 'lines', x: [1, 2], y: [3, 4] }],
    layout: { title: 'Simple' }
});

const errorBars = figureOf({
    data: [
        {
            type: 'scatter',
            mode: 'lines+markers',
            x: [1, 2],
            y: [3, 4],
            error_y: { type: 'data', array: [0.1, 0.2], visible: true }
        }
    ],
    layout: { title: 'With error bars' }
});

const scatter3d = figureOf({
    data: [{ type: 'scatter3d', mode: 'markers', x: [1, 2], y: [1, 2], z: [1, 2] }],
    layout: { scene: { xaxis: { title: { text: 'X' } } } }
});

const frames = figureOf({
    data: [{ type: 'scatter', mode: 'lines', x: [1, 2], y: [0, 0] }],
    layout: { title: 'Animated' },
    frames: [
        { name: 'f1', data: [{ y: [1, 2] }], duration: 100 },
        { name: 'f2', data: [{ y: [3, 4] }], duration: 200 }
    ]
});

describe('NotebookPlotlyHost and frame projection', () => {
    it('applies frames cumulatively on copies without mutating the base figure', () => {
        const baseSnapshot = JSON.stringify(frames.data);
        const frame0 = applyPlotlyFrames(frames, 0);
        const frame1 = applyPlotlyFrames(frames, 1);
        expect((frame0.data[0] as { y?: number[] }).y).toEqual([1, 2]);
        expect((frame1.data[0] as { y?: number[] }).y).toEqual([3, 4]);
        expect(frame1.revision).not.toBe(frame0.revision);
        expect(JSON.stringify(frames.data)).toBe(baseSnapshot);
        expect(applyPlotlyFrames(frames, -1)).toBe(frames);
        expect((applyPlotlyFrames(frames, 99).data[0] as { y?: number[] }).y).toEqual([3, 4]);
    });

    it('renders 2D Plotly figures directly with a single host toolbar and details summary', () => {
        const html = renderToStaticMarkup(
            React.createElement(NotebookPlotlyHost, {
                figure: errorBars,
                title: 'Error bars',
                fallback: {
                    kind: 'text',
                    mime: 'text/plain',
                    text: 'fallback text',
                    byteLength: 13,
                    previewByteLength: 13,
                    displayTruncated: false,
                    outputLimited: false
                }
            })
        );
        expect(html).toContain('data-plotly-host-phase="active"');
        expect(html).toContain('nuke-notebook-plotly-plot');
        expect(html).toContain('Export PNG');
        expect(html).toContain('Reset view');
        expect(html).toContain('Figure details and non-pointer inspection');
        expect(html).toContain('Plotly figure with 1 trace');
        expect(html).not.toContain('Interact in 3D');
    });

    it('keeps 3D figures on the saved poster until explicit Interact in 3D activation', () => {
        const html = renderToStaticMarkup(
            React.createElement(NotebookPlotlyHost, {
                figure: scatter3d,
                title: '3D scatter',
                fallback: {
                    kind: 'text',
                    mime: 'text/plain',
                    text: 'saved 3D poster',
                    byteLength: 15,
                    previewByteLength: 15,
                    displayTruncated: false,
                    outputLimited: false
                }
            })
        );
        expect(html).toContain('data-plotly-host-phase="poster"');
        expect(html).toContain('Interact in 3D');
        expect(html).toContain('saved 3D poster');
        expect(html).not.toContain('nuke-notebook-plotly-plot');
    });

    it('opens frame figures paused with explicit activation and frame playback controls after activation', () => {
        const poster = renderToStaticMarkup(React.createElement(NotebookPlotlyHost, { figure: frames, title: 'Frames' }));
        expect(poster).toContain('data-plotly-host-phase="poster"');
        expect(poster).toContain('Interact');
        expect(poster).toContain('Plotly animation · 2 frames');
        expect(poster).toContain('This animated Plotly figure opens only when you choose Interact.');
        expect(poster).not.toContain('nuke-notebook-plotly-plot');
    });

    it('renders simple 2D figures without activation and keeps no native title tooltips', () => {
        const html = renderToStaticMarkup(React.createElement(NotebookPlotlyHost, { figure: simple2d, title: 'Simple' }));
        expect(html).toContain('nuke-notebook-plotly-plot');
        expect(html).not.toContain(' title="');
        expect(html).toContain('data-tooltip=');
    });
});
