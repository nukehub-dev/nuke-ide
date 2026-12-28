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
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizePlotlyFigure, safePlotlyConfig } from './notebook-plotly-model';
import type { NormalizedPlotlyFigure } from './notebook-plotly-model';
import {
    NotebookPlotlyController,
    NotebookPlotlyView,
    buildPlotlyConfig,
    buildPlotlyData,
    buildPlotlyLayout,
    detectNotebookPlotlyTheme,
    resolveNotebookPlotlyThemeColors
} from './notebook-plotly-view';
import type { NotebookPlotlyViewApi, PlotlyRuntime, PlotlyViewStatus } from './notebook-plotly-view';

interface ReactCall {
    root: HTMLElement;
    data: Array<Record<string, unknown>>;
    layout: Record<string, unknown>;
    config: Record<string, unknown>;
}

const mockState = vi.hoisted(() => ({
    importCount: 0,
    reactCalls: [] as ReactCall[],
    purgeCalls: [] as HTMLElement[],
    resizeCalls: [] as HTMLElement[],
    unhoverCalls: [] as HTMLElement[],
    toImageCalls: [] as Array<{ root: HTMLElement; options: Record<string, unknown> }>,
    reactError: undefined as unknown,
    toImageResult: 'data:image/png;base64,AAAA',
    reactGate: undefined as Promise<void> | undefined
}));

vi.mock('plotly.js-dist-min', () => {
    mockState.importCount += 1;
    const runtime = {
        react: async (
            root: HTMLElement,
            data: Array<Record<string, unknown>>,
            layout: Record<string, unknown>,
            config: Record<string, unknown>
        ) => {
            mockState.reactCalls.push({ root, data, layout, config });
            if (mockState.reactGate) {
                await mockState.reactGate;
            }
            if (mockState.reactError !== undefined) {
                throw mockState.reactError;
            }
        },
        purge: (root: HTMLElement) => {
            mockState.purgeCalls.push(root);
        },
        Plots: {
            resize: (root: HTMLElement) => {
                mockState.resizeCalls.push(root);
            }
        },
        toImage: async (root: HTMLElement, options: Record<string, unknown> = {}) => {
            mockState.toImageCalls.push({ root, options });
            return mockState.toImageResult;
        },
        Fx: {
            unhover: (root: HTMLElement) => {
                mockState.unhoverCalls.push(root);
            }
        }
    };
    return { default: runtime };
});

function fakeContainer(): HTMLElement {
    return {
        clientWidth: 640,
        clientHeight: 360,
        dispatchEvent: vi.fn(() => true)
    } as unknown as HTMLElement;
}

function simpleFigure(title = 'Probe'): NormalizedPlotlyFigure {
    const result = normalizePlotlyFigure({
        data: [
            {
                type: 'scatter',
                mode: 'lines+markers',
                name: 'Signal',
                x: [1, 2, 3],
                y: [3, 5, 4],
                hovertemplate: 'x=%{x}<br>y=%{y}<extra></extra>'
            }
        ],
        layout: {
            title: { text: title },
            xaxis: { title: { text: 'Time [s]' } },
            yaxis: { title: { text: 'Flux' } }
        }
    });
    if (!result.ok) {
        throw new Error(result.reason);
    }
    return result.figure;
}

function resourceTemplateFigure(): NormalizedPlotlyFigure {
    const result = normalizePlotlyFigure({
        data: [{ type: 'scatter', x: [1, 2], y: [2, 3], hovertemplate: 'x=%{x}<br>y=%{y}<extra></extra>' }],
        layout: {
            title: { text: 'Resource probe' },
            template: {
                layout: {
                    images: [{ source: 'https://evil.example/template.png' }],
                    font: { family: 'url(https://evil.example/font.woff)' },
                    xaxis: { gridcolor: 'url(https://evil.example/grid)' }
                }
            }
        }
    });
    if (!result.ok) {
        throw new Error(result.reason);
    }
    return result.figure;
}

function createRuntime(): {
    runtime: PlotlyRuntime;
    calls: {
        react: Array<{
            root: HTMLElement;
            data: Array<Record<string, unknown>>;
            layout: Record<string, unknown>;
            config: Record<string, unknown>;
        }>;
        purge: HTMLElement[];
        resize: HTMLElement[];
        unhover: HTMLElement[];
        toImage: Array<{ root: HTMLElement; options?: Record<string, unknown> }>;
    };
} {
    const calls = {
        react: [] as Array<{
            root: HTMLElement;
            data: Array<Record<string, unknown>>;
            layout: Record<string, unknown>;
            config: Record<string, unknown>;
        }>,
        purge: [] as HTMLElement[],
        resize: [] as HTMLElement[],
        unhover: [] as HTMLElement[],
        toImage: [] as Array<{ root: HTMLElement; options?: Record<string, unknown> }>
    };
    const runtime: PlotlyRuntime = {
        react: (root, data, layout, config) => {
            calls.react.push({ root, data, layout, config });
            return Promise.resolve();
        },
        purge: (root) => {
            calls.purge.push(root);
        },
        Plots: {
            resize: (root) => {
                calls.resize.push(root);
            }
        },
        toImage: async (root, options) => {
            calls.toImage.push({ root, ...(options ? { options } : {}) });
            return 'data:image/png;base64,AAAA';
        },
        Fx: {
            unhover: (root) => {
                calls.unhover.push(root);
            }
        }
    };
    return { runtime, calls };
}

const flush = async (): Promise<void> => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

beforeEach(() => {
    mockState.reactCalls.length = 0;
    mockState.purgeCalls.length = 0;
    mockState.resizeCalls.length = 0;
    mockState.unhoverCalls.length = 0;
    mockState.toImageCalls.length = 0;
    mockState.reactError = undefined;
    mockState.toImageResult = 'data:image/png;base64,AAAA';
    mockState.reactGate = undefined;
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('NotebookPlotlyController', () => {
    it('lazy imports plotly.js-dist-min on mount and reacts with safe host config', async () => {
        expect(mockState.importCount).toBe(0);
        const originalError = console.error;
        const originalWarn = console.warn;
        const figure = resourceTemplateFigure();
        const container = fakeContainer();
        const statuses: Array<{ status: PlotlyViewStatus; detail?: string }> = [];
        const onReady = vi.fn<(api: NotebookPlotlyViewApi) => void>();
        const onNotice = vi.fn();
        const controller = new NotebookPlotlyController(container, {
            figure,
            identityKey: 'output:doc:1:0',
            theme: 'dark',
            onStatus: (status, detail) => statuses.push({ status, ...(detail !== undefined ? { detail } : {}) }),
            onReady,
            onNotice
        });
        expect(mockState.importCount).toBe(0);
        const mountPromise = controller.mount();
        await mountPromise;
        expect(mockState.importCount).toBe(1);
        expect(mockState.reactCalls).toHaveLength(1);
        const call = mockState.reactCalls[0];
        expect(call.root).toBe(container);
        expect(call.config).toEqual(safePlotlyConfig());
        expect(call.config.displayModeBar).toBe(false);
        expect(call.config.scrollZoom).toBe(false);
        expect(call.config.doubleClick).toBe('reset+autosize');
        expect(call.layout.uirevision).toBe(`output:doc:1:0:${figure.revision}:r0`);
        expect(call.layout.template).toBeUndefined();
        expect(JSON.stringify(call.layout)).not.toContain('http');
        expect(JSON.stringify(call.layout)).not.toContain('url(');
        expect(JSON.stringify(call.data)).not.toContain('http');
        expect(call.data[0].hovertemplate).toBe('x=%{x}<br>y=%{y}<extra></extra>');
        expect(statuses.map((entry) => entry.status)).toEqual(['loading', 'ready']);
        expect(onReady).toHaveBeenCalledTimes(1);
        expect(onReady.mock.calls[0][0].reset).toBeTypeOf('function');
        expect(onReady.mock.calls[0][0].exportPng).toBeTypeOf('function');
        expect(onReady.mock.calls[0][0].purge).toBeTypeOf('function');
        expect(onNotice).not.toHaveBeenCalled();
        expect(console.error).toBe(originalError);
        expect(console.warn).toBe(originalWarn);
        controller.dispose();
        await flush();
        expect(mockState.purgeCalls).toContain(container);
        expect(console.error).toBe(originalError);
        expect(console.warn).toBe(originalWarn);
    });

    it('preserves uirevision across theme changes and resets on identity or data replacement', async () => {
        const figure = simpleFigure();
        const figure2 = normalizePlotlyFigure({
            data: [{ type: 'scatter', mode: 'lines', name: 'Signal', x: [1, 2, 3], y: [9, 9, 9] }],
            layout: { title: { text: 'Probe' } }
        });
        if (!figure2.ok) {
            throw new Error(figure2.reason);
        }
        const container = fakeContainer();
        const statuses: PlotlyViewStatus[] = [];
        const onReady = vi.fn();
        const controller = new NotebookPlotlyController(container, {
            figure,
            identityKey: 'cell-1',
            theme: 'dark',
            onStatus: (status) => statuses.push(status),
            onReady
        });
        await controller.mount();
        expect(mockState.reactCalls).toHaveLength(1);
        const initial = mockState.reactCalls[0];
        const initialFont = initial.layout.font as Record<string, unknown>;
        expect(initialFont.color).toBe('#d4d4d4');
        expect(initial.layout.legend).toMatchObject({ bgcolor: '#252526', bordercolor: '#3c3c3c' });

        controller.update({ theme: 'light' });
        await flush();
        expect(mockState.reactCalls).toHaveLength(2);
        const themed = mockState.reactCalls[1];
        expect(themed.layout.uirevision).toBe(initial.layout.uirevision);
        expect((themed.layout.font as Record<string, unknown>).color).toBe('#333333');
        expect(mockState.unhoverCalls.length).toBeGreaterThan(0);
        expect(themed.config).toEqual(safePlotlyConfig());

        controller.update({ identityKey: 'cell-2' });
        await flush();
        expect(mockState.reactCalls).toHaveLength(3);
        const identityChanged = mockState.reactCalls[2];
        expect(identityChanged.layout.uirevision).not.toBe(themed.layout.uirevision);
        expect(String(identityChanged.layout.uirevision)).toContain('cell-2');

        controller.update({ figure: figure2.figure });
        await flush();
        expect(mockState.reactCalls).toHaveLength(4);
        const figureChanged = mockState.reactCalls[3];
        expect(figureChanged.layout.uirevision).not.toBe(identityChanged.layout.uirevision);
        expect(String(figureChanged.layout.uirevision)).toContain(figure2.figure.revision);

        controller.update({ contentRevision: 'frame-host-rev' });
        await flush();
        expect(mockState.reactCalls).toHaveLength(5);
        const revisionChanged = mockState.reactCalls[4];
        expect(revisionChanged.layout.uirevision).not.toBe(figureChanged.layout.uirevision);
        expect(String(revisionChanged.layout.uirevision)).toContain('frame-host-rev');

        controller.update({ interactionMode: true });
        await flush();
        expect(mockState.reactCalls).toHaveLength(6);
        const active = mockState.reactCalls[5];
        expect(active.layout.uirevision).toBe(revisionChanged.layout.uirevision);
        expect(active.config.scrollZoom).toBe(true);
        expect(active.config.displayModeBar).toBe(false);
        expect(onReady).toHaveBeenCalledTimes(1);
        expect(statuses.filter((status) => status === 'ready')).toHaveLength(1);

        const frameFigure = normalizePlotlyFigure({
            data: [{ type: 'scatter', mode: 'lines', name: 'Signal', x: [1, 2, 3], y: [7, 7, 7] }],
            layout: { title: { text: 'Probe' } }
        });
        if (!frameFigure.ok) {
            throw new Error(frameFigure.reason);
        }
        controller.update({ figure: frameFigure.figure });
        await flush();
        expect(mockState.reactCalls).toHaveLength(7);
        const frameCall = mockState.reactCalls[6];
        expect(frameCall.layout.uirevision).toBe(active.layout.uirevision);
        expect((frameCall.data[0].y as number[])[0]).toBe(7);
        controller.dispose();
        await flush();
    });

    it('ignores and purges a late runtime import after disposal', async () => {
        let resolveLoad!: (value: unknown) => void;
        const loadPromise = new Promise<unknown>((resolve) => {
            resolveLoad = resolve;
        });
        const { runtime, calls } = createRuntime();
        const container = fakeContainer();
        const statuses: PlotlyViewStatus[] = [];
        const loader = vi.fn(() => loadPromise);
        const controller = new NotebookPlotlyController(container, {
            figure: simpleFigure(),
            theme: 'dark',
            loadPlotly: loader,
            onStatus: (status) => statuses.push(status)
        });
        const mountPromise = controller.mount();
        await Promise.resolve();
        expect(loader).toHaveBeenCalledTimes(1);
        controller.dispose();
        resolveLoad({ default: runtime });
        await mountPromise;
        expect(calls.react).toHaveLength(0);
        expect(calls.purge).toEqual([container]);
        expect(statuses).not.toContain('ready');
    });

    it('purges on render failure, reports failed, and handles WebGL context loss', async () => {
        const { runtime, calls } = createRuntime();
        runtime.react = (root, data, layout, config) => {
            calls.react.push({ root, data, layout, config });
            return Promise.reject(new Error('render failure'));
        };
        const container = fakeContainer();
        const statuses: Array<{ status: PlotlyViewStatus; detail?: string }> = [];
        const notices: Array<{ message: string; kind?: string }> = [];
        const controller = new NotebookPlotlyController(container, {
            figure: simpleFigure(),
            theme: 'dark',
            loadPlotly: () => Promise.resolve({ default: runtime }),
            onStatus: (status, detail) => statuses.push({ status, ...(detail !== undefined ? { detail } : {}) }),
            onNotice: (message, kind) => notices.push({ message, kind })
        });
        await controller.mount();
        expect(statuses).toContainEqual({ status: 'failed', detail: 'This figure could not be rendered locally.' });
        expect(calls.react).toHaveLength(1);
        expect(calls.purge).toContain(container);
        expect(notices).toContainEqual({ message: 'This figure could not be rendered locally.', kind: 'warning' });
        expect(controller.getStatus()).toBe('failed');
        controller.update({ theme: 'light' });
        await flush();
        expect(calls.react).toHaveLength(1);
        controller.dispose();
        await flush();
        expect(calls.purge.length).toBeGreaterThanOrEqual(1);

        const healthy = createRuntime();
        const container2 = fakeContainer();
        const statuses2: Array<{ status: PlotlyViewStatus; detail?: string }> = [];
        const controller2 = new NotebookPlotlyController(container2, {
            figure: simpleFigure(),
            theme: 'dark',
            loadPlotly: () => Promise.resolve({ default: healthy.runtime }),
            onStatus: (status, detail) => statuses2.push({ status, ...(detail !== undefined ? { detail } : {}) })
        });
        await controller2.mount();
        controller2.handleWebGLContextLoss();
        await flush();
        expect(statuses2).toContainEqual({ status: 'failed', detail: 'WebGL rendering is unavailable for this 3D figure.' });
        expect(healthy.calls.purge).toContain(container2);
        controller2.handleWebGLContextLoss();
        expect(statuses2.filter((entry) => entry.status === 'failed')).toHaveLength(1);
        controller2.dispose();
        await flush();
    });

    it('serializes pending Plotly react operations with disposal purge', async () => {
        const events: string[] = [];
        let releaseReact!: () => void;
        let reactStarted!: () => void;
        const gate = new Promise<void>((resolve) => {
            releaseReact = resolve;
        });
        const started = new Promise<void>((resolve) => {
            reactStarted = resolve;
        });
        const runtime: PlotlyRuntime = {
            react: async () => {
                events.push('react:start');
                reactStarted();
                await gate;
                events.push('react:end');
            },
            purge: () => {
                events.push('purge');
            }
        };
        const controller = new NotebookPlotlyController(fakeContainer(), {
            figure: simpleFigure(),
            theme: 'dark',
            loadPlotly: () => Promise.resolve({ default: runtime })
        });
        const mountPromise = controller.mount();
        await started;
        controller.dispose();
        releaseReact();
        await mountPromise;
        await flush();
        expect(events[0]).toBe('react:start');
        expect(events[1]).toBe('react:end');
        expect(events).toContain('purge');
        expect(events.lastIndexOf('purge')).toBeGreaterThan(1);
    });

    it('coalesces resize requests and clears stale hover', async () => {
        const rafCallbacks: FrameRequestCallback[] = [];
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
            rafCallbacks.push(callback);
            return rafCallbacks.length;
        });
        vi.stubGlobal('cancelAnimationFrame', vi.fn());
        const { runtime, calls } = createRuntime();
        const container = fakeContainer();
        const controller = new NotebookPlotlyController(container, {
            figure: simpleFigure(),
            theme: 'dark',
            loadPlotly: () => Promise.resolve({ default: runtime })
        });
        await controller.mount();
        controller.resize();
        controller.resize();
        controller.resize();
        expect(rafCallbacks).toHaveLength(1);
        expect(calls.resize).toHaveLength(0);
        rafCallbacks[0](0);
        await flush();
        expect(calls.resize).toEqual([container]);
        expect(calls.unhover.length).toBeGreaterThan(0);
        controller.dispose();
        await flush();
    });

    it('resets uirevision, exports PNG with placeholders, and rejects unsafe export data', async () => {
        const container = fakeContainer();
        const controller = new NotebookPlotlyController(container, {
            figure: simpleFigure('Export probe'),
            identityKey: 'export-cell',
            theme: 'dark'
        });
        await controller.mount();
        const initial = mockState.reactCalls[0];
        const api = controller.getApi();
        await controller.reset();
        expect(mockState.reactCalls).toHaveLength(2);
        const resetCall = mockState.reactCalls[1];
        expect(resetCall.layout.uirevision).not.toBe(initial.layout.uirevision);
        expect(String(resetCall.layout.uirevision)).toContain('r1');
        expect(mockState.unhoverCalls.length).toBeGreaterThan(0);

        api.reset();
        await flush();
        expect(mockState.reactCalls).toHaveLength(3);
        expect(String(mockState.reactCalls[2].layout.uirevision)).toContain('r2');

        const dataUrl = await api.exportPng();
        expect(dataUrl).toBe('data:image/png;base64,AAAA');
        expect(mockState.toImageCalls).toHaveLength(1);
        expect(mockState.toImageCalls[0].root).toBe(container);
        expect(mockState.toImageCalls[0].options).toMatchObject({ format: 'png', width: 640, height: 360, scale: 2 });

        mockState.toImageResult = 'https://evil.example/plot.png';
        expect(await api.exportPng()).toBeUndefined();
        mockState.toImageResult = 'data:image/png;base64,AAAA';
        api.purge();
        await flush();
        expect(mockState.purgeCalls).toContain(container);
        expect(await api.exportPng()).toBeUndefined();
    });
});

describe('Plotly view layout and data builders', () => {
    it('builds fresh safe data/layout snapshots without mutating the normalized figure', () => {
        const figure = resourceTemplateFigure();
        const before = JSON.stringify(figure);
        const colors = resolveNotebookPlotlyThemeColors('dark');
        expect(detectNotebookPlotlyTheme()).toBe('dark');
        expect(colors.foreground).toBe('#d4d4d4');
        const data = buildPlotlyData(figure, colors);
        data[0].name = 'mutated';
        (data[0].x as number[]).push(99);
        expect(JSON.stringify(figure)).toBe(before);

        const layout = buildPlotlyLayout(figure, {
            theme: 'dark',
            colors,
            uirevision: 'identity:revision:r0'
        });
        expect(layout.uirevision).toBe('identity:revision:r0');
        expect(layout.template).toBeUndefined();
        expect(JSON.stringify(layout)).not.toContain('http');
        expect(JSON.stringify(layout)).not.toContain('url(');
        expect(layout.autosize).toBe(true);
        expect(layout.paper_bgcolor).toBe('rgba(0,0,0,0)');
        expect(layout.plot_bgcolor).toBe('rgba(0,0,0,0)');
        const axes = layout.xaxis as Record<string, unknown>;
        expect(axes.automargin).toBe(true);
        expect(axes.color).toBe('#3c3c3c');
        expect(axes.gridcolor).toBe('#3c3c3c');
        expect((layout.legend as Record<string, unknown>).font).toMatchObject({ color: '#d4d4d4' });
        expect((layout.legend as Record<string, unknown>).bgcolor).toBe('#252526');
        expect((layout.title as Record<string, unknown>).font).toMatchObject({ color: '#d4d4d4' });
        expect(buildPlotlyConfig()).toEqual(safePlotlyConfig());
        expect(buildPlotlyConfig(true)).toEqual({ ...safePlotlyConfig(), scrollZoom: true });
        expect((layout as Record<string, unknown>).xaxis2).toBeUndefined();
    });

    it('themes 3D scenes, colorbars and annotations from the normalized model', () => {
        const result = normalizePlotlyFigure({
            data: [
                {
                    type: 'heatmap',
                    z: [
                        [1, 2],
                        [3, 4]
                    ],
                    coloraxis: 'coloraxis'
                },
                {
                    type: 'scatter3d',
                    x: [1, 2],
                    y: [2, 3],
                    z: [3, 4],
                    mode: 'markers'
                }
            ],
            layout: {
                annotations: [{ text: 'Region A', xref: 'paper', yref: 'paper', x: 0.5, y: 0.9 }],
                coloraxis: { colorbar: { title: { text: 'Flux' } }, colorscale: 'Viridis' },
                scene: {
                    camera: { eye: { x: 1, y: 2, z: 3 }, up: { x: 0, y: 0, z: 1 } },
                    projection: { type: 'orthographic' },
                    xaxis: { showbackground: true, title: { text: 'X [cm]' } },
                    yaxis: { title: { text: 'Y' } },
                    zaxis: { title: { text: 'Z' } }
                }
            }
        });
        if (!result.ok) {
            throw new Error(result.reason);
        }
        const layout = buildPlotlyLayout(result.figure, {
            theme: 'light',
            colors: resolveNotebookPlotlyThemeColors('light'),
            uirevision: 'u'
        });
        const scene = layout.scene as Record<string, unknown>;
        expect(scene.dragmode).toBe('orbit');
        expect(scene.projection).toEqual({ type: 'orthographic' });
        expect(scene.camera).toEqual({ eye: { x: 1, y: 2, z: 3 }, up: { x: 0, y: 0, z: 1 } });
        const sceneX = scene.xaxis as Record<string, unknown>;
        expect(sceneX.showbackground).toBe(true);
        expect(sceneX.backgroundcolor).toBe('#ffffff');
        expect(sceneX.gridcolor).toBe('#dddddd');
        const coloraxis = layout.coloraxis as Record<string, unknown>;
        expect(coloraxis.colorbar).toMatchObject({
            title: { text: 'Flux', font: { color: '#333333' } },
            tickfont: { color: '#666666' },
            bordercolor: '#dddddd'
        });
        const annotations = layout.annotations as Array<Record<string, unknown>>;
        expect(annotations[0].text).toBe('Region A');
        expect(annotations[0].font).toMatchObject({ color: '#333333' });
        const data = buildPlotlyData(result.figure, resolveNotebookPlotlyThemeColors('light'));
        expect(data[0].colorbar).toBeUndefined();
        expect(data.some((entry) => entry.type === 'scatter3d')).toBe(true);
    });
});

describe('NotebookPlotlyView markup', () => {
    it('renders an accessible focusable plot host with a loading status and no scripts', () => {
        const figure = simpleFigure('Rendered probe');
        const html = renderToStaticMarkup(
            React.createElement(NotebookPlotlyView, {
                figure,
                identityKey: 'output:doc:1:0',
                height: 280
            })
        );
        expect(html).toContain('class="nuke-notebook-plotly"');
        expect(html).toContain('height:280px');
        expect(html).toContain('class="nuke-notebook-plotly-plot"');
        expect(html).toContain('role="img"');
        expect(html).toContain('tabindex="0"');
        expect(html).toContain('aria-label="Rendered probe, Plotly figure, 1 trace, 3 plotted samples, axes Time [s] / Flux"');
        expect(html).toContain('Loading figure');
        expect(html).toContain('data-plotly-theme="dark"');
        expect(html).toContain('data-plotly-status="loading"');
        expect(html).toContain('data-plotly-interaction="passive"');
        expect(html).toContain('nuke-notebook-plotly-sr-summary');
        expect(html).not.toContain('<script');
        expect(html).not.toContain('modebar');
    });

    it('clamps out-of-range height props and exposes active interaction state', () => {
        const html = renderToStaticMarkup(
            React.createElement(NotebookPlotlyView, {
                figure: simpleFigure(),
                height: 50,
                theme: 'light',
                interactionMode: true
            })
        );
        expect(html).toContain('height:120px');
        expect(html).toContain('data-plotly-theme="light"');
        expect(html).toContain('data-plotly-interaction="active"');
    });
});
