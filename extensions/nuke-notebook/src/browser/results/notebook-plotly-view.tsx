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
 * Local lazy Plotly.js renderer for normalized notebook figures.
 *
 * The adapter imports `plotly.js-dist-min` only after mount, fixes host-owned
 * config, serializes Plotly react/purge calls, follows the Theia theme, and
 * purges on every disposal including late imports and failures. No Visualizer
 * internals, CDN, saved control panels, kernel config or global console
 * overrides are used.
 */

import * as React from '@theia/core/shared/react';
import './notebook-plotly-view.css';
import { plotlyFigureAriaLabel, safePlotlyConfig } from './notebook-plotly-model';
import type {
    NormalizedFont,
    NormalizedPlotlyAxis,
    NormalizedPlotlyColorBar,
    NormalizedPlotlyFigure,
    NormalizedPlotlyLayout,
    NormalizedPlotlyScene,
    NormalizedPlotlyTrace,
    NormalizedTemplateLayout,
    PlotlyConfig,
    PlotlyThemeName
} from './notebook-plotly-model';

export { describePlotlyFigure, plotlyExportFilename, plotlyFigureAriaLabel, safePlotlyConfig } from './notebook-plotly-model';

export type PlotlyViewStatus = 'loading' | 'ready' | 'failed' | 'unsupported';

export interface NotebookPlotlyViewApi {
    reset(): void;
    exportPng(): Promise<string | undefined>;
    purge(): void;
}

export interface NotebookPlotlyViewProps {
    readonly figure: NormalizedPlotlyFigure;
    readonly identityKey?: string;
    /** Optional host revision for frame playback; defaults to the figure content revision. */
    readonly contentRevision?: string;
    readonly theme?: PlotlyThemeName;
    readonly height?: number;
    /** Explicit interaction activation; ordinary wheel scrolling is never trapped unless true. */
    readonly interactionMode?: boolean;
    readonly onNotice?: (message: string, kind?: 'info' | 'warning') => void;
    readonly onReady?: (api: NotebookPlotlyViewApi) => void;
    readonly onStatus?: (status: PlotlyViewStatus, detail?: string) => void;
}

export interface NotebookPlotlyThemeColors {
    readonly foreground: string;
    readonly descriptionForeground: string;
    readonly panelBorder: string;
    readonly editorBackground: string;
    readonly editorWidgetBackground: string;
}

const FALLBACK_THEME_COLORS: Record<PlotlyThemeName, NotebookPlotlyThemeColors> = {
    dark: {
        foreground: '#d4d4d4',
        descriptionForeground: '#9e9e9e',
        panelBorder: '#3c3c3c',
        editorBackground: '#1e1e1e',
        editorWidgetBackground: '#252526'
    },
    light: {
        foreground: '#333333',
        descriptionForeground: '#666666',
        panelBorder: '#dddddd',
        editorBackground: '#ffffff',
        editorWidgetBackground: '#f3f3f3'
    }
};

const DEFAULT_FONT_FAMILY = 'var(--theia-ui-font-family), "Segoe UI", Tahoma, Geneva, Verdana, sans-serif';
const DEFAULT_COLORWAY = ['#636efa', '#EF553B', '#00cc96', '#ab63fa', '#FFA15A', '#19d3f3', '#FF6692', '#B6E880', '#FF97FF', '#FECB52'];
const MAX_EXPORT_DATA_URL_LENGTH = 32 * 1024 * 1024;

/** Dark unless the Theia body theme explicitly marks light/high-contrast-light. */
export function detectNotebookPlotlyTheme(): PlotlyThemeName {
    if (typeof document === 'undefined' || !document.body) {
        return 'dark';
    }
    const classes = document.body.classList;
    return classes.contains('theia-light') || classes.contains('theia-hcLight') ? 'light' : 'dark';
}

/** Follow Theia's body theme class without injecting a ThemeService dependency. */
export function useNotebookPlotlyTheme(): PlotlyThemeName {
    const [theme, setTheme] = React.useState<PlotlyThemeName>(detectNotebookPlotlyTheme);
    React.useEffect(() => {
        if (typeof document === 'undefined' || !document.body || typeof MutationObserver === 'undefined') {
            return undefined;
        }
        setTheme(detectNotebookPlotlyTheme());
        const observer = new MutationObserver(() => setTheme(detectNotebookPlotlyTheme()));
        observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
        return () => observer.disconnect();
    }, []);
    return theme;
}

function readCssVariable(name: string): string | undefined {
    if (typeof document === 'undefined' || !document.body || typeof getComputedStyle !== 'function') {
        return undefined;
    }
    const value = getComputedStyle(document.body).getPropertyValue(name).trim();
    return value.length > 0 ? value : undefined;
}

/** Resolve concrete theme colors from Theia CSS variables with stable fallbacks. */
export function resolveNotebookPlotlyThemeColors(theme: PlotlyThemeName): NotebookPlotlyThemeColors {
    const fallbacks = FALLBACK_THEME_COLORS[theme];
    return {
        foreground: readCssVariable('--theia-foreground') ?? fallbacks.foreground,
        descriptionForeground: readCssVariable('--theia-descriptionForeground') ?? fallbacks.descriptionForeground,
        panelBorder: readCssVariable('--theia-panel-border') ?? fallbacks.panelBorder,
        editorBackground: readCssVariable('--theia-editor-background') ?? fallbacks.editorBackground,
        editorWidgetBackground: readCssVariable('--theia-editorWidget-background') ?? fallbacks.editorWidgetBackground
    };
}

type Plain = Record<string, unknown>;

function clonePlain<T>(value: T): T {
    if (Array.isArray(value)) {
        return value.map((entry) => clonePlain(entry)) as unknown as T;
    }
    if (value && typeof value === 'object') {
        const source = value as Record<string, unknown>;
        const result: Record<string, unknown> = {};
        for (const key of Object.keys(source)) {
            result[key] = clonePlain(source[key]);
        }
        return result as T;
    }
    return value;
}

function themedFont(font: NormalizedFont | undefined, color: string, fallbackFamily?: string): Plain {
    const result: Plain = { color };
    if (font?.family) {
        result.family = font.family;
    } else if (fallbackFamily) {
        result.family = fallbackFamily;
    }
    if (font?.size !== undefined) {
        result.size = font.size;
    }
    return result;
}

function templateLayoutOf(layout: NormalizedPlotlyLayout): NormalizedTemplateLayout | undefined {
    return layout.template && typeof layout.template === 'object' ? layout.template.layout : undefined;
}

function layoutAxisKey(id: string): string {
    if (id === 'x') {
        return 'xaxis';
    }
    if (id === 'y') {
        return 'yaxis';
    }
    return `${id[0]}axis${id.slice(1)}`;
}

function buildAxisPayload(axis: NormalizedPlotlyAxis, colors: NotebookPlotlyThemeColors, scene: boolean): Plain {
    const payload = clonePlain(axis) as unknown as Plain;
    delete payload.id;
    if (axis.title) {
        const title: Plain = {
            text: axis.title.text,
            font: themedFont(axis.title.font, colors.foreground)
        };
        if (axis.title.standoff !== undefined) {
            title.standoff = axis.title.standoff;
        }
        payload.title = title;
    } else {
        delete payload.title;
    }
    payload.color = colors.panelBorder;
    payload.gridcolor = colors.panelBorder;
    payload.linecolor = colors.panelBorder;
    payload.zerolinecolor = colors.panelBorder;
    payload.tickcolor = colors.panelBorder;
    payload.tickfont = themedFont(axis.tickfont, colors.descriptionForeground);
    if (scene) {
        if (axis.showbackground === true) {
            payload.backgroundcolor = colors.editorBackground;
        } else {
            delete payload.backgroundcolor;
        }
        delete payload.automargin;
    } else {
        payload.automargin = axis.automargin ?? true;
    }
    return payload;
}

function buildColorBarPayload(colorbar: NormalizedPlotlyColorBar | undefined, colors: NotebookPlotlyThemeColors): Plain | undefined {
    if (!colorbar) {
        return undefined;
    }
    const payload = clonePlain(colorbar) as unknown as Plain;
    if (colorbar.title) {
        const title: Plain = {
            ...clonePlain(colorbar.title),
            font: themedFont(colorbar.title.font, colors.foreground)
        };
        payload.title = title;
    }
    payload.tickfont = themedFont(colorbar.tickfont, colors.descriptionForeground);
    payload.outlinecolor = colorbar.outlinecolor ?? colors.panelBorder;
    payload.bordercolor = colorbar.bordercolor ?? colors.panelBorder;
    if (colorbar.bgcolor === undefined) {
        payload.bgcolor = colors.editorWidgetBackground;
    }
    return payload;
}

function buildScenePayload(scene: NormalizedPlotlyScene, colors: NotebookPlotlyThemeColors): Plain {
    const payload = clonePlain(scene) as unknown as Plain;
    delete payload.id;
    for (const key of ['xaxis', 'yaxis', 'zaxis'] as const) {
        const axis = scene[key];
        if (axis) {
            payload[key] = buildAxisPayload(axis, colors, true);
        }
    }
    if (scene.projection) {
        payload.projection = { type: scene.projection };
    }
    payload.bgcolor = 'rgba(0,0,0,0)';
    payload.dragmode = scene.dragmode ?? 'orbit';
    return payload;
}

/** Build a fresh Plotly trace array from the normalized figure without mutating it. */
export function buildPlotlyData(figure: NormalizedPlotlyFigure, colors?: NotebookPlotlyThemeColors): Plain[] {
    return figure.data.map((trace: NormalizedPlotlyTrace) => {
        const payload = clonePlain(trace) as unknown as Plain;
        if (typeof payload.hovertemplate === 'string') {
            payload.hovertemplate = `${payload.hovertemplate.split('\n').join('<br>')}<extra></extra>`;
        }
        if (typeof payload.texttemplate === 'string') {
            payload.texttemplate = payload.texttemplate.split('\n').join('<br>');
        }
        if (colors && payload.colorbar && typeof payload.colorbar === 'object') {
            payload.colorbar = buildColorBarPayload(
                trace.type === 'heatmap' || trace.type === 'surface' || trace.type === 'mesh3d' ? trace.colorbar : undefined,
                colors
            );
        }
        if (colors && payload.marker && typeof payload.marker === 'object') {
            const marker = payload.marker as Plain;
            const traceMarker = trace.type === 'scatter' || trace.type === 'bar' || trace.type === 'scatter3d' ? trace.marker : undefined;
            if (traceMarker?.colorbar) {
                marker.colorbar = buildColorBarPayload(traceMarker.colorbar, colors);
            }
        }
        return payload;
    });
}

export interface BuildPlotlyLayoutOptions {
    readonly theme: PlotlyThemeName;
    readonly colors?: NotebookPlotlyThemeColors;
    readonly uirevision: string;
}

/** Build a fresh theme-owned Plotly layout from the normalized layout. */
export function buildPlotlyLayout(figure: NormalizedPlotlyFigure, options: BuildPlotlyLayoutOptions): Plain {
    const layout = figure.layout;
    const colors = options.colors ?? resolveNotebookPlotlyThemeColors(options.theme);
    const template = templateLayoutOf(layout);
    const templateFont = template?.font;
    const layoutResult: Plain = {
        autosize: true,
        uirevision: options.uirevision,
        paper_bgcolor: 'rgba(0,0,0,0)',
        plot_bgcolor: 'rgba(0,0,0,0)',
        font: {
            ...(layout.font?.family || templateFont?.family
                ? { family: layout.font?.family ?? templateFont?.family }
                : { family: DEFAULT_FONT_FAMILY }),
            ...((layout.font?.size ?? templateFont?.size) ? { size: layout.font?.size ?? templateFont?.size } : {}),
            color: colors.foreground
        },
        hoverlabel: {
            ...(layout.hoverlabel ? clonePlain(layout.hoverlabel) : {}),
            bgcolor: colors.editorWidgetBackground,
            bordercolor: colors.panelBorder,
            font: themedFont(layout.hoverlabel?.font, colors.foreground)
        },
        legend: {
            ...(layout.legend ? clonePlain(layout.legend) : {}),
            font: themedFont(layout.legend?.font, colors.foreground),
            bgcolor: colors.editorWidgetBackground,
            bordercolor: colors.panelBorder,
            borderwidth: layout.legend?.borderwidth ?? 1
        },
        margin: layout.margin
            ? { ...clonePlain(layout.margin), autoexpand: layout.margin.autoexpand ?? true }
            : { t: layout.title ? 52 : 24, r: 24, b: 52, l: 64, autoexpand: true }
    };
    if (layout.title) {
        layoutResult.title = {
            ...clonePlain(layout.title),
            font: themedFont(layout.title.font, colors.foreground)
        };
    }
    if (layout.showlegend !== undefined) {
        layoutResult.showlegend = layout.showlegend;
    }
    if (layout.legend?.title) {
        const legend = layoutResult.legend as Plain;
        legend.title = {
            ...clonePlain(layout.legend.title),
            font: themedFont(layout.legend.title.font, colors.foreground)
        };
    }
    if (layout.hovermode !== undefined) {
        layoutResult.hovermode = layout.hovermode;
    }
    if (layout.barmode !== undefined) {
        layoutResult.barmode = layout.barmode;
    }
    if (layout.barnorm !== undefined) {
        layoutResult.barnorm = layout.barnorm;
    }
    if (layout.bargap !== undefined) {
        layoutResult.bargap = layout.bargap;
    }
    if (layout.bargroupgap !== undefined) {
        layoutResult.bargroupgap = layout.bargroupgap;
    }
    const colorway =
        layout.colorway && layout.colorway.length > 0
            ? [...layout.colorway]
            : template?.colorway && template.colorway.length > 0
              ? [...template.colorway]
              : [...DEFAULT_COLORWAY];
    layoutResult.colorway = colorway;
    if (layout.separators !== undefined) {
        layoutResult.separators = layout.separators;
    }
    if (layout.dragmode !== undefined) {
        layoutResult.dragmode = layout.dragmode;
    }
    for (const [id, axis] of Object.entries(layout.axes)) {
        layoutResult[layoutAxisKey(id)] = buildAxisPayload(axis, colors, false);
    }
    for (const [id, scene] of Object.entries(layout.scenes)) {
        layoutResult[id] = buildScenePayload(scene, colors);
    }
    for (const [id, coloraxis] of Object.entries(layout.coloraxes)) {
        const payload = clonePlain(coloraxis) as unknown as Plain;
        delete payload.id;
        const colorbar = buildColorBarPayload(coloraxis.colorbar, colors);
        if (colorbar) {
            payload.colorbar = colorbar;
        }
        layoutResult[id] = payload;
    }
    if (layout.annotations.length > 0) {
        layoutResult.annotations = layout.annotations.map((annotation) => {
            const payload = clonePlain(annotation) as unknown as Plain;
            payload.font = themedFont(annotation.font, colors.foreground);
            return payload;
        });
    }
    if (layout.shapes.length > 0) {
        layoutResult.shapes = layout.shapes.map((shape) => clonePlain(shape));
    }
    return layoutResult;
}

export function buildPlotlyConfig(interactionMode?: boolean): PlotlyConfig {
    const base = safePlotlyConfig();
    return interactionMode === true ? { ...base, scrollZoom: true } : { ...base };
}

export interface PlotlyRuntime {
    react(root: HTMLElement, data: Plain[], layout: Plain, config: PlotlyConfig): Promise<unknown> | unknown;
    purge(root: HTMLElement): void;
    Plots?: { resize?(root: HTMLElement): void };
    toImage?(root: HTMLElement, options?: Plain): Promise<string> | string;
    Fx?: { unhover?(root: HTMLElement): void };
}

type PlotlyLoader = () => Promise<unknown>;

const defaultLoadPlotly = async (): Promise<unknown> => (await import('plotly.js-dist-min')) as unknown;

function resolvePlotlyRuntime(loaded: unknown): PlotlyRuntime {
    if (!loaded || typeof loaded !== 'object') {
        throw new Error('Plotly runtime unavailable');
    }
    const record = loaded as Record<string, unknown>;
    const candidate = (record.default && typeof record.default === 'object' ? record.default : record) as Record<string, unknown>;
    if (typeof candidate.react !== 'function' || typeof candidate.purge !== 'function') {
        throw new Error('Plotly runtime unavailable');
    }
    return candidate as unknown as PlotlyRuntime;
}

export interface NotebookPlotlyControllerUpdate {
    readonly figure?: NormalizedPlotlyFigure;
    readonly identityKey?: string;
    readonly contentRevision?: string;
    readonly theme?: PlotlyThemeName;
    readonly interactionMode?: boolean;
    readonly height?: number;
}

export interface NotebookPlotlyControllerOptions {
    readonly figure: NormalizedPlotlyFigure;
    readonly identityKey?: string;
    readonly contentRevision?: string;
    readonly theme: PlotlyThemeName;
    readonly interactionMode?: boolean;
    readonly height?: number;
    readonly loadPlotly?: PlotlyLoader;
    readonly onStatus?: (status: PlotlyViewStatus, detail?: string) => void;
    readonly onNotice?: (message: string, kind?: 'info' | 'warning') => void;
    readonly onReady?: (api: NotebookPlotlyViewApi) => void;
}

interface ControllerState {
    figure: NormalizedPlotlyFigure;
    identityKey?: string;
    contentRevision?: string;
    theme: PlotlyThemeName;
    interactionMode: boolean;
    height?: number;
}

/**
 * Imperative Plotly mount controller. Kept separate from React so lifecycle
 * serialization, late import cleanup and WebGL failures are deterministic and
 * directly testable without a browser DOM.
 */
export class NotebookPlotlyController {
    private readonly options: NotebookPlotlyControllerOptions;
    private readonly loader: PlotlyLoader;
    private state: ControllerState;
    private runtime?: PlotlyRuntime;
    private disposed = false;
    private mounted = false;
    private readyNotified = false;
    private status: PlotlyViewStatus = 'loading';
    private queue: Promise<void> = Promise.resolve();
    private lastAppliedKey: string | undefined;
    private lastUirevisionBase = '';
    private resetCounter = 0;
    private resizeScheduled = false;
    private resizeHandle: number | ReturnType<typeof setTimeout> | undefined;
    private resizeUsesRaf = false;
    private readonly api: NotebookPlotlyViewApi;

    constructor(
        private readonly container: HTMLElement,
        options: NotebookPlotlyControllerOptions
    ) {
        this.options = options;
        this.loader = options.loadPlotly ?? defaultLoadPlotly;
        this.state = {
            figure: options.figure,
            ...(options.identityKey !== undefined ? { identityKey: options.identityKey } : {}),
            ...(options.contentRevision !== undefined ? { contentRevision: options.contentRevision } : {}),
            theme: options.theme,
            interactionMode: options.interactionMode === true,
            ...(options.height !== undefined ? { height: options.height } : {})
        };
        this.api = {
            reset: () => {
                void this.reset();
            },
            exportPng: () => this.exportPng(),
            purge: () => {
                this.dispose();
            }
        };
    }

    getApi(): NotebookPlotlyViewApi {
        return this.api;
    }

    getStatus(): PlotlyViewStatus {
        return this.status;
    }

    mount(): Promise<void> {
        if (this.mounted) {
            return Promise.resolve();
        }
        this.mounted = true;
        return this.enqueue(() => this.performMount());
    }

    update(partial: NotebookPlotlyControllerUpdate): void {
        if (this.disposed) {
            return;
        }
        let changed = false;
        let figureChanged = false;
        if (partial.figure !== undefined && partial.figure !== this.state.figure) {
            this.state = { ...this.state, figure: partial.figure };
            changed = true;
            figureChanged = true;
        }
        if ('identityKey' in partial && partial.identityKey !== this.state.identityKey) {
            this.state = { ...this.state, identityKey: partial.identityKey };
            changed = true;
        }
        if ('contentRevision' in partial && partial.contentRevision !== this.state.contentRevision) {
            this.state = { ...this.state, contentRevision: partial.contentRevision };
            changed = true;
        }
        if (partial.theme !== undefined && partial.theme !== this.state.theme) {
            this.state = { ...this.state, theme: partial.theme };
            changed = true;
        }
        if (partial.interactionMode !== undefined && (partial.interactionMode === true) !== this.state.interactionMode) {
            this.state = { ...this.state, interactionMode: partial.interactionMode === true };
            changed = true;
        }
        if ('height' in partial && partial.height !== this.state.height) {
            this.state = { ...this.state, height: partial.height };
            changed = true;
        }
        if (!changed) {
            return;
        }
        if (!this.runtime || !this.mounted) {
            // Mount reads the latest state once the runtime import resolves.
            return;
        }
        if (this.status === 'failed' || this.status === 'unsupported') {
            return;
        }
        if (!figureChanged && this.reactKey() === this.lastAppliedKey) {
            this.resize();
            return;
        }
        void this.enqueue(() => this.performUpdate());
    }

    resize(): void {
        if (this.disposed || !this.runtime || this.resizeScheduled) {
            return;
        }
        this.resizeScheduled = true;
        const run = (): void => {
            this.resizeScheduled = false;
            this.resizeHandle = undefined;
            if (this.disposed) {
                return;
            }
            void this.enqueue(async () => {
                if (this.disposed) {
                    return;
                }
                const runtime = this.runtime;
                if (!runtime?.Plots?.resize) {
                    return;
                }
                try {
                    runtime.Plots.resize(this.container);
                    this.clearHover();
                } catch {
                    // Resize is best effort; the ResizeObserver will try again.
                }
            });
        };
        if (typeof requestAnimationFrame === 'function') {
            this.resizeUsesRaf = true;
            this.resizeHandle = requestAnimationFrame(run);
        } else {
            this.resizeUsesRaf = false;
            this.resizeHandle = setTimeout(run, 16);
        }
    }

    reset(): Promise<void> {
        if (this.disposed) {
            return Promise.resolve();
        }
        this.resetCounter += 1;
        if (!this.runtime || this.status === 'failed') {
            return Promise.resolve();
        }
        return this.enqueue(async () => {
            if (this.disposed) {
                return;
            }
            const runtime = this.runtime;
            if (!runtime) {
                return;
            }
            try {
                const applied = await this.reactNow(runtime);
                if (this.disposed) {
                    return;
                }
                this.lastAppliedKey = applied;
                this.clearHover();
            } catch {
                if (!this.disposed) {
                    this.safePurge(runtime);
                    this.fail('This figure could not be reset.');
                }
            }
        });
    }

    exportPng(): Promise<string | undefined> {
        return this.enqueue(async () => {
            if (this.disposed || !this.runtime || this.status !== 'ready') {
                return undefined;
            }
            const runtime = this.runtime;
            if (typeof runtime.toImage !== 'function') {
                return undefined;
            }
            const width = Math.max(
                1,
                Math.round(
                    (typeof this.container.clientWidth === 'number' && this.container.clientWidth > 0 ? this.container.clientWidth : 0) ||
                        this.state.figure.layout.width ||
                        800
                )
            );
            const height = Math.max(
                1,
                Math.round(
                    (typeof this.container.clientHeight === 'number' && this.container.clientHeight > 0
                        ? this.container.clientHeight
                        : 0) ||
                        this.state.height ||
                        this.state.figure.layout.height ||
                        450
                )
            );
            try {
                const result = await Promise.resolve(runtime.toImage(this.container, { format: 'png', width, height, scale: 2 }));
                if (
                    typeof result !== 'string' ||
                    !result.startsWith('data:image/png;base64,') ||
                    result.length > MAX_EXPORT_DATA_URL_LENGTH
                ) {
                    return undefined;
                }
                return result;
            } catch {
                return undefined;
            }
        });
    }

    handleWebGLContextLoss(): void {
        if (this.disposed || this.status === 'failed') {
            return;
        }
        this.cancelResize();
        this.fail('WebGL rendering is unavailable for this 3D figure.');
        const runtime = this.runtime;
        if (runtime) {
            void this.enqueue(() => {
                this.safePurge(runtime);
            });
        }
    }

    dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        this.cancelResize();
        const runtime = this.runtime;
        if (runtime) {
            void this.enqueue(() => {
                this.safePurge(runtime);
            });
        }
    }

    private enqueue<T>(task: () => Promise<T> | T): Promise<T> {
        const run = this.queue.then(task, task);
        this.queue = run.then(
            () => undefined,
            () => undefined
        );
        return run;
    }

    private uirevisionBase(): string {
        const revision = this.state.contentRevision ?? this.state.figure.revision;
        return `${this.state.identityKey ?? 'plotly'}:${revision}`;
    }

    private currentUirevision(): string {
        const base = this.uirevisionBase();
        if (base !== this.lastUirevisionBase) {
            this.lastUirevisionBase = base;
            this.resetCounter = 0;
        }
        return `${base}:r${this.resetCounter}`;
    }

    private reactKey(): string {
        const base = this.uirevisionBase();
        const counter = base === this.lastUirevisionBase ? this.resetCounter : 0;
        return `${base}:r${counter}|${this.state.theme}|${this.state.interactionMode ? 'interact' : 'passive'}`;
    }

    private async reactNow(runtime: PlotlyRuntime): Promise<string> {
        const uirevision = this.currentUirevision();
        const key = `${uirevision}|${this.state.theme}|${this.state.interactionMode ? 'interact' : 'passive'}`;
        const colors = resolveNotebookPlotlyThemeColors(this.state.theme);
        const data = buildPlotlyData(this.state.figure, colors);
        const layout = buildPlotlyLayout(this.state.figure, {
            theme: this.state.theme,
            colors,
            uirevision
        });
        const config = buildPlotlyConfig(this.state.interactionMode);
        await Promise.resolve(runtime.react(this.container, data, layout, config));
        return key;
    }

    private async performMount(): Promise<void> {
        if (this.disposed) {
            return;
        }
        this.status = 'loading';
        this.emitStatus('loading');
        let loaded: unknown;
        try {
            loaded = await this.loader();
        } catch {
            if (!this.disposed) {
                this.fail('Plotly runtime could not be loaded.');
            }
            return;
        }
        let runtime: PlotlyRuntime;
        try {
            runtime = resolvePlotlyRuntime(loaded);
        } catch {
            if (!this.disposed) {
                this.fail('Plotly runtime is unavailable.');
            }
            return;
        }
        if (this.disposed) {
            this.safePurge(runtime);
            return;
        }
        this.runtime = runtime;
        try {
            const applied = await this.reactNow(runtime);
            if (this.disposed) {
                this.safePurge(runtime);
                return;
            }
            if (this.isFailed()) {
                return;
            }
            this.lastAppliedKey = applied;
            this.status = 'ready';
            this.emitStatus('ready');
            if (!this.readyNotified) {
                this.readyNotified = true;
                try {
                    this.options.onReady?.(this.api);
                } catch {
                    // Host callback failures never corrupt the renderer.
                }
            }
        } catch {
            if (this.disposed) {
                this.safePurge(runtime);
                return;
            }
            this.safePurge(runtime);
            this.fail('This figure could not be rendered locally.');
        }
    }

    private async performUpdate(): Promise<void> {
        if (this.disposed) {
            return;
        }
        const runtime = this.runtime;
        if (!runtime) {
            return;
        }
        try {
            const applied = await this.reactNow(runtime);
            if (this.disposed) {
                return;
            }
            if (this.isFailed()) {
                return;
            }
            this.lastAppliedKey = applied;
            this.clearHover();
            if (this.status !== 'ready') {
                this.status = 'ready';
                this.emitStatus('ready');
                if (!this.readyNotified) {
                    this.readyNotified = true;
                    try {
                        this.options.onReady?.(this.api);
                    } catch {
                        // ignore host callback failure
                    }
                }
            }
        } catch {
            if (!this.disposed) {
                this.safePurge(runtime);
                this.fail('This figure could not be rendered locally.');
            }
        }
    }

    private isFailed(): boolean {
        return this.status === 'failed';
    }

    private fail(detail: string): void {
        if (this.disposed || this.status === 'failed') {
            return;
        }
        this.status = 'failed';
        this.emitStatus('failed', detail);
        try {
            this.options.onNotice?.(detail, 'warning');
        } catch {
            // ignore host callback failure
        }
    }

    private emitStatus(status: PlotlyViewStatus, detail?: string): void {
        try {
            this.options.onStatus?.(status, detail);
        } catch {
            // ignore host callback failure
        }
    }

    private safePurge(runtime: PlotlyRuntime): void {
        try {
            runtime.purge(this.container);
        } catch {
            // Purge is idempotent and failures during teardown are ignored.
        }
    }

    private clearHover(): void {
        const runtime = this.runtime;
        if (!runtime) {
            return;
        }
        try {
            runtime.Fx?.unhover?.(this.container);
        } catch {
            // ignore optional hover clearing failures
        }
        try {
            if (typeof Event !== 'undefined' && typeof this.container.dispatchEvent === 'function') {
                this.container.dispatchEvent(new Event('mouseleave'));
            }
        } catch {
            // ignore synthetic event failures in embedded hosts
        }
    }

    private cancelResize(): void {
        if (this.resizeHandle === undefined) {
            this.resizeScheduled = false;
            return;
        }
        if (this.resizeUsesRaf && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(this.resizeHandle as number);
        } else {
            clearTimeout(this.resizeHandle as ReturnType<typeof setTimeout>);
        }
        this.resizeHandle = undefined;
        this.resizeScheduled = false;
    }
}

/** Lazy local Plotly.js view with host-owned config and accessible status fallbacks. */
export function NotebookPlotlyView(props: NotebookPlotlyViewProps): React.ReactElement {
    const { figure, identityKey, contentRevision, theme, height, interactionMode = false, onNotice, onReady, onStatus } = props;
    const detectedTheme = useNotebookPlotlyTheme();
    const activeTheme = theme ?? detectedTheme;
    const resolvedHeight = Math.max(120, Math.min(2_000, typeof height === 'number' && Number.isFinite(height) ? height : 320));
    const [attempt, setAttempt] = React.useState(0);
    const [viewStatus, setViewStatus] = React.useState<PlotlyViewStatus>('loading');
    const [detail, setDetail] = React.useState<string | undefined>(undefined);
    const wrapperRef = React.useRef<HTMLDivElement | null>(null);
    const plotHostRef = React.useRef<HTMLDivElement | null>(null);
    const controllerRef = React.useRef<NotebookPlotlyController | null>(null);
    const callbacksRef = React.useRef({ onNotice, onReady, onStatus });
    callbacksRef.current = { onNotice, onReady, onStatus };

    React.useEffect(() => {
        const container = plotHostRef.current;
        if (!container) {
            return undefined;
        }
        if (figure.data.length === 0) {
            setViewStatus('unsupported');
            setDetail('This Plotly figure has no traces to draw.');
            callbacksRef.current.onStatus?.('unsupported', 'This Plotly figure has no traces to draw.');
            return undefined;
        }
        setViewStatus('loading');
        setDetail(undefined);
        const controller = new NotebookPlotlyController(container, {
            figure,
            ...(identityKey !== undefined ? { identityKey } : {}),
            ...(contentRevision !== undefined ? { contentRevision } : {}),
            theme: activeTheme,
            interactionMode,
            ...(height !== undefined ? { height } : {}),
            onStatus: (status, statusDetail) => {
                setViewStatus(status);
                setDetail(statusDetail);
                callbacksRef.current.onStatus?.(status, statusDetail);
            },
            onNotice: (message, kind) => callbacksRef.current.onNotice?.(message, kind),
            onReady: (api) => callbacksRef.current.onReady?.(api)
        });
        controllerRef.current = controller;
        void controller.mount();
        return () => {
            controllerRef.current = null;
            controller.dispose();
        };
        // Lifecycle is keyed by retry attempts; prop updates go through the update effect.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [attempt]);

    React.useEffect(() => {
        const controller = controllerRef.current;
        if (!controller) {
            return;
        }
        if (figure.data.length === 0) {
            controller.dispose();
            return;
        }
        controller.update({
            figure,
            identityKey,
            contentRevision,
            theme: activeTheme,
            interactionMode,
            height
        });
    }, [figure, identityKey, contentRevision, activeTheme, interactionMode, height, attempt]);

    React.useEffect(() => {
        const wrapper = wrapperRef.current;
        if (!wrapper) {
            return undefined;
        }
        let lastWidth = -1;
        let lastHeight = -1;
        const requestResize = (): void => {
            controllerRef.current?.resize();
        };
        if (typeof ResizeObserver !== 'undefined') {
            const observer = new ResizeObserver((entries) => {
                const rect = entries[0]?.contentRect;
                if (!rect) {
                    return;
                }
                const width = Math.round(rect.width);
                const measuredHeight = Math.round(rect.height);
                if (width <= 0 || measuredHeight <= 0) {
                    return;
                }
                if (Math.abs(width - lastWidth) < 1 && Math.abs(measuredHeight - lastHeight) < 1) {
                    return;
                }
                lastWidth = width;
                lastHeight = measuredHeight;
                requestResize();
            });
            observer.observe(wrapper);
            return () => observer.disconnect();
        }
        if (typeof window !== 'undefined') {
            window.addEventListener('resize', requestResize);
            return () => window.removeEventListener('resize', requestResize);
        }
        return undefined;
    }, []);

    React.useEffect(() => {
        const wrapper = wrapperRef.current;
        if (!wrapper) {
            return undefined;
        }
        const onContextLost = (event: Event): void => {
            if (event.cancelable) {
                event.preventDefault();
            }
            controllerRef.current?.handleWebGLContextLoss();
        };
        wrapper.addEventListener('webglcontextlost', onContextLost, true);
        wrapper.addEventListener('webglcontextcreationerror', onContextLost, true);
        return () => {
            wrapper.removeEventListener('webglcontextlost', onContextLost, true);
            wrapper.removeEventListener('webglcontextcreationerror', onContextLost, true);
        };
    }, []);

    return (
        <div className="nuke-notebook-plotly" ref={wrapperRef} style={{ height: `${resolvedHeight}px` }}>
            <div
                key={attempt}
                ref={plotHostRef}
                className="nuke-notebook-plotly-plot"
                // Cancel browser cell dragging without stopping Plotly's own mouse handlers.
                onMouseDownCapture={(event) => {
                    if (event.button === 0) {
                        event.preventDefault();
                        event.currentTarget.focus({ preventScroll: true });
                    }
                }}
                tabIndex={0}
                role="img"
                aria-label={plotlyFigureAriaLabel(figure)}
                data-plotly-theme={activeTheme}
                data-plotly-status={viewStatus}
                data-plotly-interaction={interactionMode ? 'active' : 'passive'}
            />
            {viewStatus === 'loading' && (
                <div className="nuke-notebook-plotly-status" role="status" aria-live="polite">
                    Loading figure…
                </div>
            )}
            {(viewStatus === 'failed' || viewStatus === 'unsupported') && (
                <div className="nuke-notebook-plotly-status nuke-notebook-plotly-error" role="alert">
                    <span>
                        {detail ??
                            (viewStatus === 'unsupported'
                                ? 'This Plotly figure is not supported.'
                                : 'This figure could not be rendered locally.')}
                    </span>
                    {viewStatus === 'failed' && (
                        <button
                            type="button"
                            className="nuke-notebook-plotly-retry"
                            onClick={() => {
                                setAttempt((value) => value + 1);
                            }}
                        >
                            Retry
                        </button>
                    )}
                </div>
            )}
            <p className="nuke-notebook-plotly-sr-summary">{figure.summaryLines.join('. ')}</p>
        </div>
    );
}
