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
 * Pure validation and normalization for Plotly JSON figures.
 *
 * Input arrives as untrusted notebook output. The normalizer copies a closed
 * allowlist into fresh plain structures and never forwards kernel-controlled
 * HTML, resource URLs, config, playback controls, callbacks or arbitrary
 * layout/trace fields. Limits mirror the notebook projection budgets and any
 * shortening is explicit in `shortened`, `stats`, `warnings` and accessible
 * summary lines.
 */

import type { ParsedChart } from './notebook-chart-table';

export const PLOTLY_LIMITS = {
    maxTraces: 16,
    maxSamples: 50_000,
    maxHeatmapCells: 100_000,
    maxFrames: 120,
    maxFrameSamples: 50_000,
    maxFrameHeatmapCells: 100_000,
    maxFrameBytes: 2_000_000,
    maxAxes: 64,
    maxScenes: 8,
    maxColorAxes: 8,
    maxAnnotations: 200,
    maxShapes: 200,
    maxColorStops: 64,
    maxFigureStringBytes: 4 * 1024 * 1024,
    maxNodes: 400_000,
    maxDepth: 32,
    maxBase64Length: 2_200_000,
    maxDecodedTypedBytes: 1_600_000,
    maxTypedArrayElements: 200_000,
    maxLabelLength: 512,
    maxTextEntryLength: 1_024,
    maxHovertemplateLength: 1_024,
    maxCustomDataColumns: 64,
    maxTickEntries: 1_000,
    maxColorway: 64
} as const;

export type PlotlyThemeName = 'light' | 'dark';
export type NormalizedAxisType = 'linear' | 'log' | 'date' | 'category';
export type PlotlyCoordinate = number | string | null;
export type PlotlyTraceKind = 'scatter' | 'bar' | 'heatmap' | 'scatter3d' | 'surface' | 'mesh3d';
export type FrameTraceKind = 'scatter' | 'bar' | 'heatmap';
export type CustomDatum = string | number | boolean | null;
export type NormalizedColorscale = string | ReadonlyArray<readonly [number, string]>;

export interface NormalizedFont {
    readonly family?: string;
    readonly size?: number;
    readonly color?: string;
}

export interface NormalizedPlotlyAxisTitle {
    readonly text: string;
    readonly font?: NormalizedFont;
    readonly standoff?: number;
}

export interface NormalizedPlotlyTitle {
    readonly text: string;
    readonly font?: NormalizedFont;
    readonly x?: number;
    readonly xanchor?: 'left' | 'center' | 'right' | 'auto';
    readonly y?: number;
    readonly yanchor?: 'top' | 'middle' | 'bottom' | 'auto';
    readonly xref?: 'container' | 'paper';
    readonly yref?: 'container' | 'paper';
    readonly pad?: Readonly<{ t?: number; r?: number; b?: number; l?: number }>;
    readonly standoff?: number;
}

export interface NormalizedPlotlyAxis {
    readonly id: string;
    readonly title?: NormalizedPlotlyAxisTitle;
    readonly type?: NormalizedAxisType;
    readonly range?: readonly [number | string, number | string];
    readonly autorange?: boolean | 'reversed' | 'min reversed' | 'max reversed';
    readonly showgrid?: boolean;
    readonly showline?: boolean;
    readonly showticklabels?: boolean;
    readonly zeroline?: boolean;
    readonly gridcolor?: string;
    readonly linecolor?: string;
    readonly zerolinecolor?: string;
    readonly tickcolor?: string;
    readonly gridwidth?: number;
    readonly linewidth?: number;
    readonly tickwidth?: number;
    readonly zerolinewidth?: number;
    readonly ticks?: string;
    readonly tick0?: number | string;
    readonly dtick?: number | string;
    readonly tickmode?: 'auto' | 'linear' | 'array';
    readonly ticktext?: readonly string[];
    readonly tickvals?: ReadonlyArray<number | string>;
    readonly tickformat?: string;
    readonly tickangle?: number | 'auto';
    readonly tickfont?: NormalizedFont;
    readonly tickprefix?: string;
    readonly ticksuffix?: string;
    readonly categoryorder?: string;
    readonly categoryarray?: ReadonlyArray<string | number>;
    readonly automargin?: boolean;
    readonly angle?: number;
    readonly side?: string;
    readonly overlaying?: string;
    readonly matches?: string;
    readonly scaleanchor?: string;
    readonly scaleratio?: number;
    readonly constrain?: 'domain' | 'range';
    readonly fixedrange?: boolean;
    readonly visible?: boolean;
    readonly exponentformat?: 'B' | 'none' | 'e' | 'E' | 'power' | 'SI' | 's';
    readonly separatethousands?: boolean;
    readonly mirror?: boolean | 'ticks' | 'all' | 'allticks';
    readonly hoverformat?: string;
    readonly backgroundcolor?: string;
    readonly showbackground?: boolean;
    readonly anchor?: string;
    readonly domain?: readonly [number, number];
}

export interface NormalizedPlotlyVec3 {
    readonly x: number;
    readonly y: number;
    readonly z: number;
}

export interface NormalizedPlotlyCamera {
    readonly eye?: NormalizedPlotlyVec3;
    readonly center?: NormalizedPlotlyVec3;
    readonly up?: NormalizedPlotlyVec3;
}

export interface NormalizedPlotlyScene {
    readonly id: string;
    readonly xaxis?: NormalizedPlotlyAxis;
    readonly yaxis?: NormalizedPlotlyAxis;
    readonly zaxis?: NormalizedPlotlyAxis;
    readonly aspectmode?: 'auto' | 'cube' | 'data' | 'manual';
    readonly aspectratio?: NormalizedPlotlyVec3;
    readonly camera?: NormalizedPlotlyCamera;
    readonly projection?: 'perspective' | 'orthographic';
    readonly dragmode?: 'orbit' | 'turntable' | 'zoom' | 'pan' | false;
    readonly bgcolor?: string;
    readonly domain?: Readonly<{ x?: readonly [number, number]; y?: readonly [number, number] }>;
}

export interface NormalizedPlotlyColorBar {
    readonly title?: Readonly<{ text: string; font?: NormalizedFont; side?: 'right' | 'top' | 'bottom' }>;
    readonly tickfont?: NormalizedFont;
    readonly thickness?: number;
    readonly len?: number;
    readonly x?: number;
    readonly y?: number;
    readonly orientation?: 'h' | 'v';
    readonly outlinewidth?: number;
    readonly outlinecolor?: string;
    readonly bgcolor?: string;
    readonly bordercolor?: string;
    readonly borderwidth?: number;
    readonly ticks?: string;
    readonly ticklen?: number;
    readonly tickcolor?: string;
    readonly tickformat?: string;
    readonly showticklabels?: boolean;
}

export interface NormalizedPlotlyColorAxis {
    readonly id: string;
    readonly colorscale?: NormalizedColorscale;
    readonly autocolorscale?: boolean;
    readonly cmin?: number;
    readonly cmax?: number;
    readonly cmid?: number;
    readonly reversescale?: boolean;
    readonly showscale?: boolean;
    readonly colorbar?: NormalizedPlotlyColorBar;
}

export interface NormalizedPlotlyLegend {
    readonly title?: Readonly<{ text: string; font?: NormalizedFont; side?: 'top' | 'left' | 'right' | 'bottom' }>;
    readonly font?: NormalizedFont;
    readonly bgcolor?: string;
    readonly bordercolor?: string;
    readonly borderwidth?: number;
    readonly orientation?: 'v' | 'h';
    readonly x?: number;
    readonly y?: number;
    readonly xanchor?: 'left' | 'center' | 'right' | 'auto';
    readonly yanchor?: 'top' | 'middle' | 'bottom' | 'auto';
    readonly tracegroupgap?: number;
    readonly itemsizing?: 'constant' | 'trace';
    readonly itemwidth?: number;
    readonly valign?: 'top' | 'middle' | 'bottom';
}

export interface NormalizedHoverLabel {
    readonly bgcolor?: string;
    readonly bordercolor?: string;
    readonly font?: NormalizedFont;
    readonly align?: 'left' | 'right' | 'auto';
}

export interface NormalizedPlotlyAnnotation {
    readonly text: string;
    readonly font?: NormalizedFont;
    readonly showarrow?: boolean;
    readonly x?: number | string;
    readonly y?: number | string;
    readonly xref?: string;
    readonly yref?: string;
    readonly xanchor?: 'auto' | 'left' | 'center' | 'right';
    readonly yanchor?: 'auto' | 'top' | 'middle' | 'bottom';
    readonly textangle?: number;
    readonly align?: 'left' | 'center' | 'right';
    readonly valign?: 'top' | 'middle' | 'bottom';
    readonly arrowcolor?: string;
    readonly arrowwidth?: number;
    readonly arrowhead?: number;
    readonly ax?: number;
    readonly ay?: number;
    readonly bgcolor?: string;
    readonly bordercolor?: string;
    readonly borderwidth?: number;
    readonly borderpad?: number;
    readonly opacity?: number;
}

export interface NormalizedPlotlyShape {
    readonly type: 'rect' | 'line' | 'circle';
    readonly x0?: number | string;
    readonly y0?: number | string;
    readonly x1?: number | string;
    readonly y1?: number | string;
    readonly xref?: string;
    readonly yref?: string;
    readonly line?: Readonly<{ color?: string; width?: number; dash?: string }>;
    readonly fillcolor?: string;
    readonly opacity?: number;
    readonly layer?: 'below' | 'above';
    readonly visible?: boolean;
}

export interface NormalizedTemplateAxisStyle {
    readonly gridcolor?: string;
    readonly linecolor?: string;
    readonly zerolinecolor?: string;
    readonly tickcolor?: string;
    readonly showgrid?: boolean;
    readonly showline?: boolean;
    readonly zeroline?: boolean;
    readonly gridwidth?: number;
    readonly linewidth?: number;
    readonly zerolinewidth?: number;
    readonly tickwidth?: number;
    readonly ticks?: string;
}

export interface NormalizedTemplateLayout {
    readonly colorway?: readonly string[];
    readonly font?: NormalizedFont;
    readonly paper_bgcolor?: string;
    readonly plot_bgcolor?: string;
    readonly hoverlabel?: NormalizedHoverLabel;
    readonly xaxis?: NormalizedTemplateAxisStyle;
    readonly yaxis?: NormalizedTemplateAxisStyle;
    readonly scene?: Readonly<{
        xaxis?: NormalizedTemplateAxisStyle;
        yaxis?: NormalizedTemplateAxisStyle;
        zaxis?: NormalizedTemplateAxisStyle;
    }>;
}

export type NormalizedPlotlyTemplate = 'plotly_white' | 'plotly_dark' | 'plotly' | Readonly<{ layout: NormalizedTemplateLayout }>;

export interface NormalizedPlotlyLayout {
    readonly title?: NormalizedPlotlyTitle;
    readonly font?: NormalizedFont;
    readonly width?: number;
    readonly height?: number;
    readonly autosize?: boolean;
    readonly showlegend?: boolean;
    readonly legend?: NormalizedPlotlyLegend;
    readonly margin?: Readonly<{ t?: number; r?: number; b?: number; l?: number; pad?: number; autoexpand?: boolean }>;
    readonly hovermode?: 'x' | 'y' | 'closest' | 'x unified' | 'y unified' | false;
    readonly hoverlabel?: NormalizedHoverLabel;
    readonly barmode?: 'stack' | 'group' | 'overlay' | 'relative';
    readonly barnorm?: 'fraction' | 'percent';
    readonly bargap?: number;
    readonly bargroupgap?: number;
    readonly colorway?: readonly string[];
    readonly plot_bgcolor?: string;
    readonly paper_bgcolor?: string;
    readonly separators?: string;
    readonly dragmode?: 'zoom' | 'pan' | 'orbit' | 'turntable' | false;
    readonly axes: Readonly<Record<string, NormalizedPlotlyAxis>>;
    readonly scenes: Readonly<Record<string, NormalizedPlotlyScene>>;
    readonly coloraxes: Readonly<Record<string, NormalizedPlotlyColorAxis>>;
    readonly annotations: readonly NormalizedPlotlyAnnotation[];
    readonly shapes: readonly NormalizedPlotlyShape[];
    readonly template?: NormalizedPlotlyTemplate;
}

export interface NormalizedErrorBar {
    readonly type: 'data' | 'percent' | 'constant' | 'sqrt';
    readonly symmetric: boolean;
    readonly array?: ReadonlyArray<number | null>;
    readonly arrayminus?: ReadonlyArray<number | null>;
    readonly value?: number;
    readonly valueminus?: number;
    readonly color?: string;
    readonly width?: number;
    readonly thickness?: number;
    readonly visible?: boolean;
}

export interface NormalizedMarker {
    readonly color?: string | ReadonlyArray<number> | ReadonlyArray<string>;
    readonly size?: number | ReadonlyArray<number>;
    readonly symbol?: string | number | ReadonlyArray<string | number>;
    readonly opacity?: number | ReadonlyArray<number>;
    readonly line?: Readonly<{ color?: string; width?: number }>;
    readonly sizemode?: 'diameter' | 'area';
    readonly sizeref?: number;
    readonly sizemin?: number;
    readonly angle?: number;
    readonly pattern?: Readonly<{ shape?: string }>;
    readonly coloraxis?: string;
    readonly colorscale?: NormalizedColorscale;
    readonly cmin?: number;
    readonly cmax?: number;
    readonly cmid?: number;
    readonly reversescale?: boolean;
    readonly autocolorscale?: boolean;
    readonly showscale?: boolean;
    readonly colorbar?: NormalizedPlotlyColorBar;
}

export interface NormalizedLine {
    readonly color?: string | ReadonlyArray<string>;
    readonly width?: number;
    readonly dash?: 'solid' | 'dot' | 'dash' | 'longdash' | 'dashdot' | 'longdashdot';
    readonly shape?: 'linear' | 'spline' | 'hv' | 'vh' | 'hvh' | 'vhv';
    readonly smoothing?: number;
}

export type NormalizedText = string | ReadonlyArray<string | null> | ReadonlyArray<ReadonlyArray<string | null>>;
export type PlotlyCustomData = ReadonlyArray<CustomDatum> | ReadonlyArray<ReadonlyArray<CustomDatum>>;

interface NormalizedTraceCommon {
    readonly name: string;
    readonly legendgroup?: string;
    readonly showlegend?: boolean;
    readonly visible?: boolean | 'legendonly';
    readonly opacity?: number;
    readonly hovertemplate?: string;
    readonly hoverinfo?: string;
    readonly ids?: ReadonlyArray<string | number | null>;
}

export interface NormalizedScatterTrace extends NormalizedTraceCommon {
    readonly type: 'scatter';
    readonly xaxis: string;
    readonly yaxis: string;
    readonly x: ReadonlyArray<PlotlyCoordinate>;
    readonly y: ReadonlyArray<PlotlyCoordinate>;
    readonly mode?: string;
    readonly orientation?: 'v' | 'h';
    readonly fill?: 'none' | 'tozeroy' | 'tonexty' | 'toself' | 'tonextx';
    readonly fillpattern?: Readonly<{ shape?: string }>;
    readonly stackgroup?: string;
    readonly connectgaps?: boolean;
    readonly marker?: NormalizedMarker;
    readonly line?: NormalizedLine;
    readonly error_x?: NormalizedErrorBar;
    readonly error_y?: NormalizedErrorBar;
    readonly text?: NormalizedText;
    readonly texttemplate?: string;
    readonly textposition?: string;
    readonly textfont?: NormalizedFont;
    readonly customdata?: PlotlyCustomData;
}

export interface NormalizedBarTrace extends NormalizedTraceCommon {
    readonly type: 'bar';
    readonly xaxis: string;
    readonly yaxis: string;
    readonly x: ReadonlyArray<PlotlyCoordinate>;
    readonly y: ReadonlyArray<PlotlyCoordinate>;
    readonly orientation: 'v' | 'h';
    readonly marker?: NormalizedMarker;
    readonly error_x?: NormalizedErrorBar;
    readonly error_y?: NormalizedErrorBar;
    readonly text?: NormalizedText;
    readonly texttemplate?: string;
    readonly textposition?: string;
    readonly textfont?: NormalizedFont;
    readonly customdata?: PlotlyCustomData;
    readonly width?: number | ReadonlyArray<number>;
    readonly base?: number | ReadonlyArray<PlotlyCoordinate>;
    readonly offsetgroup?: string;
    readonly alignmentgroup?: string;
}

export interface NormalizedHeatmapTrace extends NormalizedTraceCommon {
    readonly type: 'heatmap';
    readonly xaxis: string;
    readonly yaxis: string;
    readonly z: ReadonlyArray<ReadonlyArray<number | null>>;
    readonly x?: ReadonlyArray<number | string>;
    readonly y?: ReadonlyArray<number | string>;
    readonly coloraxis?: string;
    readonly colorscale?: NormalizedColorscale;
    readonly zmin?: number;
    readonly zmax?: number;
    readonly text?: ReadonlyArray<string | null> | ReadonlyArray<ReadonlyArray<string | null>>;
    readonly texttemplate?: string;
    readonly xgap?: number;
    readonly ygap?: number;
    readonly zsmooth?: boolean | 'fast' | 'best';
    readonly showscale?: boolean;
    readonly colorbar?: NormalizedPlotlyColorBar;
    readonly customdata?: PlotlyCustomData;
}

export interface NormalizedScatter3dTrace extends NormalizedTraceCommon {
    readonly type: 'scatter3d';
    readonly scene: string;
    readonly x: ReadonlyArray<PlotlyCoordinate>;
    readonly y: ReadonlyArray<PlotlyCoordinate>;
    readonly z: ReadonlyArray<PlotlyCoordinate>;
    readonly mode?: string;
    readonly marker?: NormalizedMarker;
    readonly line?: NormalizedLine;
    readonly text?: NormalizedText;
    readonly texttemplate?: string;
    readonly textfont?: NormalizedFont;
    readonly customdata?: PlotlyCustomData;
}

export interface NormalizedSurfaceTrace extends NormalizedTraceCommon {
    readonly type: 'surface';
    readonly scene: string;
    readonly x?: ReadonlyArray<number | string>;
    readonly y?: ReadonlyArray<number | string>;
    readonly z: ReadonlyArray<ReadonlyArray<number | null>>;
    readonly colorscale?: NormalizedColorscale;
    readonly cmin?: number;
    readonly cmax?: number;
    readonly cmid?: number;
    readonly showscale?: boolean;
    readonly colorbar?: NormalizedPlotlyColorBar;
    readonly customdata?: PlotlyCustomData;
}

export interface NormalizedMesh3dTrace extends NormalizedTraceCommon {
    readonly type: 'mesh3d';
    readonly scene: string;
    readonly x: ReadonlyArray<PlotlyCoordinate>;
    readonly y: ReadonlyArray<PlotlyCoordinate>;
    readonly z: ReadonlyArray<PlotlyCoordinate>;
    readonly i: readonly number[];
    readonly j: readonly number[];
    readonly k: readonly number[];
    readonly intensity?: readonly number[];
    readonly intensitymode?: 'vertex' | 'cell';
    readonly colorscale?: NormalizedColorscale;
    readonly cmin?: number;
    readonly cmax?: number;
    readonly cmid?: number;
    readonly showscale?: boolean;
    readonly colorbar?: NormalizedPlotlyColorBar;
    readonly flatshading?: boolean;
    readonly color?: string;
    readonly text?: NormalizedText;
    readonly customdata?: PlotlyCustomData;
}

export type NormalizedPlotlyTrace =
    | NormalizedScatterTrace
    | NormalizedBarTrace
    | NormalizedHeatmapTrace
    | NormalizedScatter3dTrace
    | NormalizedSurfaceTrace
    | NormalizedMesh3dTrace;

export type NormalizedScatterFrameUpdate = Partial<NormalizedScatterTrace> & { readonly type: 'scatter' };
export type NormalizedBarFrameUpdate = Partial<NormalizedBarTrace> & { readonly type: 'bar' };
export type NormalizedHeatmapFrameUpdate = Partial<NormalizedHeatmapTrace> & { readonly type: 'heatmap' };
export type NormalizedFrameTraceUpdate = NormalizedScatterFrameUpdate | NormalizedBarFrameUpdate | NormalizedHeatmapFrameUpdate;

export interface NormalizedPlotlyFrameUpdate {
    readonly traceIndex: number;
    readonly data: NormalizedFrameTraceUpdate;
}

export interface NormalizedPlotlyFrame {
    readonly name: string;
    readonly updates: readonly NormalizedPlotlyFrameUpdate[];
    readonly durationMs?: number;
    readonly sampleCount: number;
    readonly cellCount: number;
}

export interface PlotlyFigureStats {
    readonly traces: number;
    readonly samples: number;
    readonly originalSamples: number;
    readonly heatmapCells: number;
    readonly frameCount: number;
    readonly frameSamples: number;
    readonly frameHeatmapCells: number;
    readonly frameBytes: number;
    readonly nodes: number;
    readonly depth: number;
    readonly stringBytes: number;
}

export interface NormalizedPlotlyFigure {
    readonly kind: 'plotly';
    readonly data: readonly NormalizedPlotlyTrace[];
    readonly layout: NormalizedPlotlyLayout;
    readonly frames?: readonly NormalizedPlotlyFrame[];
    readonly is3d: boolean;
    readonly hasFrames: boolean;
    readonly frameCount: number;
    readonly traceCount: number;
    readonly traceKinds: readonly PlotlyTraceKind[];
    readonly sampleCount: number;
    readonly heatmapCells: number;
    readonly shortened: boolean;
    readonly warnings: readonly string[];
    readonly stats: PlotlyFigureStats;
    readonly summaryLines: readonly string[];
    readonly title?: string;
    readonly revision: string;
    readonly frameDurationsMs?: readonly number[];
    readonly frameDurationTotalMs?: number;
}

export type PlotlyNormalizeResult =
    { readonly ok: true; readonly figure: NormalizedPlotlyFigure } | { readonly ok: false; readonly reason: string };

export interface PlotlyNormalizeOptions {
    /** Allow declarative `frames` (default true). */
    readonly allowFrames?: boolean;
    /** Lower the frame cap for a specific host; cannot exceed the built-in cap. */
    readonly maxFrames?: number;
}

export type PlotlyConfig = Readonly<Record<string, boolean | string>>;

/**
 * Fixed host-owned Plotly config. Kernel `config` objects are never merged
 * into this; no cloud/upload, external toImage resources, MathJax loading,
 * editable mode or modebar controls are enabled.
 */
export function safePlotlyConfig(): PlotlyConfig {
    return Object.freeze({
        responsive: true,
        displayModeBar: false,
        displaylogo: false,
        scrollZoom: false,
        doubleClick: 'reset+autosize',
        editable: false,
        staticPlot: false
    });
}

// ---------------------------------------------------------------------------
// Validation primitives and budgets
// ---------------------------------------------------------------------------

type Fail = { readonly ok: false; readonly reason: string };
type Result<T> = { readonly ok: true; readonly value: T } | Fail;

function fail(reason: string): Fail {
    return { ok: false, reason };
}

function ok<T>(value: T): Result<T> {
    return { ok: true, value };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return false;
    }
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}

function own(value: Record<string, unknown>, key: string): boolean {
    return Object.prototype.hasOwnProperty.call(value, key);
}

function field(value: Record<string, unknown>, key: string): unknown {
    return own(value, key) ? value[key] : undefined;
}

function isForbiddenKey(key: string): boolean {
    return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

function utf8ByteLength(text: string): number {
    let bytes = 0;
    for (let i = 0; i < text.length; i += 1) {
        const code = text.charCodeAt(i);
        if (code < 0x80) {
            bytes += 1;
        } else if (code < 0x800) {
            bytes += 2;
        } else if (code >= 0xd800 && code <= 0xdbff) {
            const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
            if (next >= 0xdc00 && next <= 0xdfff) {
                bytes += 4;
                i += 1;
            } else {
                bytes += 3;
            }
        } else {
            bytes += 3;
        }
    }
    return bytes;
}

interface ScanStats {
    nodes: number;
    depth: number;
    stringBytes: number;
}

function scanInput(value: unknown, depth: number, stats: ScanStats): string | undefined {
    if (depth > PLOTLY_LIMITS.maxDepth) {
        return `Plotly payload exceeds maximum nesting depth of ${PLOTLY_LIMITS.maxDepth}`;
    }
    stats.nodes += 1;
    if (stats.nodes > PLOTLY_LIMITS.maxNodes) {
        return `Plotly payload exceeds maximum node count of ${PLOTLY_LIMITS.maxNodes}`;
    }
    if (depth > stats.depth) {
        stats.depth = depth;
    }
    if (typeof value === 'string') {
        stats.stringBytes += utf8ByteLength(value);
        if (stats.stringBytes > PLOTLY_LIMITS.maxFigureStringBytes) {
            return `Plotly payload exceeds string byte limit of ${PLOTLY_LIMITS.maxFigureStringBytes}`;
        }
        return undefined;
    }
    if (value === null || typeof value === 'boolean') {
        return undefined;
    }
    if (typeof value === 'number') {
        if (Number.isNaN(value)) {
            return undefined;
        }
        return Number.isFinite(value) ? undefined : 'non-finite number in Plotly payload';
    }
    if (typeof value === 'undefined' || typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {
        return `unsupported ${typeof value} value in Plotly payload`;
    }
    if (Array.isArray(value)) {
        for (const entry of value) {
            const hit = scanInput(entry, depth + 1, stats);
            if (hit) {
                return hit;
            }
        }
        return undefined;
    }
    if (!isPlainObject(value)) {
        return 'unsupported object value in Plotly payload';
    }
    for (const key of Object.keys(value)) {
        if (isForbiddenKey(key)) {
            return `forbidden prototype key "${key}" in Plotly payload`;
        }
        stats.stringBytes += utf8ByteLength(key);
        if (stats.stringBytes > PLOTLY_LIMITS.maxFigureStringBytes) {
            return `Plotly payload exceeds string byte limit of ${PLOTLY_LIMITS.maxFigureStringBytes}`;
        }
        const entry = value[key];
        if (entry === undefined) {
            continue;
        }
        const hit = scanInput(entry, depth + 1, stats);
        if (hit) {
            return hit;
        }
    }
    return undefined;
}

interface NormalizeContext {
    readonly flags: {
        htmlStripped: boolean;
        textTruncated: boolean;
        missingPreserved: boolean;
        templateSanitized: boolean;
        hoverSanitized: boolean;
    };
    readonly extraWarnings: string[];
    readonly noteWarnings: Set<string>;
}

function createContext(): NormalizeContext {
    return {
        flags: {
            htmlStripped: false,
            textTruncated: false,
            missingPreserved: false,
            templateSanitized: false,
            hoverSanitized: false
        },
        extraWarnings: [],
        noteWarnings: new Set()
    };
}

function addWarning(ctx: NormalizeContext, message: string): void {
    if (!ctx.noteWarnings.has(message)) {
        ctx.noteWarnings.add(message);
        ctx.extraWarnings.push(message);
    }
}

function rejectUnknownFields(raw: Record<string, unknown>, allowed: ReadonlySet<string>, context: string): string | undefined {
    for (const key of Object.keys(raw)) {
        if (allowed.has(key)) {
            continue;
        }
        if (key === 'updatemenus' || key === 'sliders' || key === 'buttons') {
            return `Plotly ${context} playback controls ("${key}") are not supported; host controls own playback`;
        }
        if (key === 'images') {
            return `Plotly ${context} images are not supported`;
        }
        if (key === 'geo' || key === 'mapbox' || key === 'map' || key === 'polar' || key === 'ternary') {
            return `Plotly ${context} map layers and non-cartesian domains ("${key}") are not supported`;
        }
        if (key === 'transforms') {
            return `Plotly ${context} transforms are not supported`;
        }
        if (key === 'script' || key === 'html' || key === 'src') {
            return `Plotly ${context} field "${key}" is not supported`;
        }
        return `unsupported Plotly ${context} field "${key}"`;
    }
    return undefined;
}

function sanitizePlainText(raw: string, maxLength: number, ctx: NormalizeContext): string {
    let changed = false;
    let text = raw.length > maxLength * 4 ? raw.slice(0, maxLength * 4) : raw;
    if (raw.length > text.length) {
        changed = true;
    }
    text = text.replace(/<!--[\s\S]*?-->/g, () => {
        changed = true;
        return '';
    });
    text = text.replace(/<!\[CDATA\[[\s\S]*?\]\]>|<!DOCTYPE[^>]*>/gi, () => {
        changed = true;
        return '';
    });
    text = text.replace(/<br\s*\/?>/gi, () => {
        changed = true;
        return ' ';
    });
    text = text.replace(/<\/?[a-zA-Z][^>]*>/g, () => {
        changed = true;
        return '';
    });
    text = text.replace(/javascript:/gi, () => {
        changed = true;
        return '';
    });
    text = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
    if (changed) {
        ctx.flags.htmlStripped = true;
    }
    if (text.length > maxLength) {
        text = `${text.slice(0, Math.max(0, maxLength - 1))}…`;
        ctx.flags.textTruncated = true;
    }
    return text;
}

function checkSafeNumber(
    raw: unknown,
    context: string,
    options: { min?: number; max?: number; nonNegative?: boolean; positive?: boolean } = {}
): Result<number> {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
        return fail(`${context} must be a finite number`);
    }
    if (Number.isInteger(raw) && !Number.isSafeInteger(raw)) {
        return fail(`unsafe integer in ${context}`);
    }
    if (options.nonNegative && raw < 0) {
        return fail(`${context} must not be negative`);
    }
    if (options.positive && raw <= 0) {
        return fail(`${context} must be positive`);
    }
    if (options.min !== undefined && raw < options.min) {
        return fail(`${context} is below its minimum value`);
    }
    if (options.max !== undefined && raw > options.max) {
        return fail(`${context} exceeds its maximum value`);
    }
    return ok(raw);
}

const NAMED_COLORS = new Set([
    'aliceblue',
    'antiquewhite',
    'aqua',
    'aquamarine',
    'azure',
    'beige',
    'bisque',
    'black',
    'blanchedalmond',
    'blue',
    'blueviolet',
    'brown',
    'burlywood',
    'cadetblue',
    'chartreuse',
    'chocolate',
    'coral',
    'cornflowerblue',
    'cornsilk',
    'crimson',
    'cyan',
    'darkblue',
    'darkcyan',
    'darkgoldenrod',
    'darkgray',
    'darkgreen',
    'darkgrey',
    'darkkhaki',
    'darkmagenta',
    'darkolivegreen',
    'darkorange',
    'darkorchid',
    'darkred',
    'darksalmon',
    'darkseagreen',
    'darkslateblue',
    'darkslategray',
    'darkslategrey',
    'darkturquoise',
    'darkviolet',
    'deeppink',
    'deepskyblue',
    'dimgray',
    'dimgrey',
    'dodgerblue',
    'firebrick',
    'floralwhite',
    'forestgreen',
    'fuchsia',
    'gainsboro',
    'ghostwhite',
    'gold',
    'goldenrod',
    'gray',
    'green',
    'greenyellow',
    'grey',
    'honeydew',
    'hotpink',
    'indianred',
    'indigo',
    'ivory',
    'khaki',
    'lavender',
    'lavenderblush',
    'lawngreen',
    'lemonchiffon',
    'lightblue',
    'lightcoral',
    'lightcyan',
    'lightgoldenrodyellow',
    'lightgray',
    'lightgreen',
    'lightgrey',
    'lightpink',
    'lightsalmon',
    'lightseagreen',
    'lightskyblue',
    'lightslategray',
    'lightslategrey',
    'lightsteelblue',
    'lightyellow',
    'lime',
    'limegreen',
    'linen',
    'magenta',
    'maroon',
    'mediumaquamarine',
    'mediumblue',
    'mediumorchid',
    'mediumpurple',
    'mediumseagreen',
    'mediumslateblue',
    'mediumspringgreen',
    'mediumturquoise',
    'mediumvioletred',
    'midnightblue',
    'mintcream',
    'mistyrose',
    'moccasin',
    'navajowhite',
    'navy',
    'oldlace',
    'olive',
    'olivedrab',
    'orange',
    'orangered',
    'orchid',
    'palegoldenrod',
    'palegreen',
    'paleturquoise',
    'palevioletred',
    'papayawhip',
    'peachpuff',
    'peru',
    'pink',
    'plum',
    'powderblue',
    'purple',
    'rebeccapurple',
    'red',
    'rosybrown',
    'royalblue',
    'saddlebrown',
    'salmon',
    'sandybrown',
    'seagreen',
    'seashell',
    'sienna',
    'silver',
    'skyblue',
    'slateblue',
    'slategray',
    'slategrey',
    'snow',
    'springgreen',
    'steelblue',
    'tan',
    'teal',
    'thistle',
    'tomato',
    'transparent',
    'turquoise',
    'violet',
    'wheat',
    'white',
    'whitesmoke',
    'yellow',
    'yellowgreen'
]);

function isValidColorValue(value: unknown): value is string {
    if (typeof value !== 'string') {
        return false;
    }
    const color = value.trim();
    if (color.length === 0 || color.length > 64) {
        return false;
    }
    if (/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(color)) {
        return true;
    }
    if (/^rgba?\(\s*[\d.]+%?\s*,\s*[\d.]+%?\s*,\s*[\d.]+%?\s*(?:,\s*[\d.]+%?\s*)?\)$/.test(color)) {
        return true;
    }
    if (/^hsla?\(\s*-?[\d.]+(?:deg)?\s*,\s*[\d.]+%\s*,\s*[\d.]+%\s*(?:,\s*[\d.]+%?\s*)?\)$/.test(color)) {
        return true;
    }
    return NAMED_COLORS.has(color.toLowerCase());
}

function normalizeColor(raw: unknown, context: string, ctx: NormalizeContext, lenient = false): Result<string | undefined> {
    if (raw === undefined) {
        return ok(undefined);
    }
    if (isValidColorValue(raw)) {
        return ok(raw.trim());
    }
    if (lenient) {
        ctx.flags.templateSanitized = true;
        return ok(undefined);
    }
    if (typeof raw === 'string' && /url\s*\(|https?:\/\//i.test(raw)) {
        return fail(`external resource URL in ${context} is not supported`);
    }
    return fail(`unsupported color value in ${context}`);
}

function normalizeFontFamily(raw: unknown, context: string, ctx: NormalizeContext, lenient = false): Result<string | undefined> {
    if (raw === undefined) {
        return ok(undefined);
    }
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > 128 || !/^[A-Za-z0-9 _\-,'".]+$/.test(raw)) {
        if (lenient) {
            ctx.flags.templateSanitized = true;
            return ok(undefined);
        }
        if (typeof raw === 'string' && /url\s*\(|https?:\/\/|@import/i.test(raw)) {
            return fail(`external font URL in ${context} is not supported`);
        }
        return fail(`unsupported font family in ${context}`);
    }
    return ok(raw);
}

function normalizeFont(raw: unknown, context: string, ctx: NormalizeContext, lenient = false): Result<NormalizedFont | undefined> {
    if (raw === undefined) {
        return ok(undefined);
    }
    if (!isPlainObject(raw)) {
        return lenient ? ((ctx.flags.templateSanitized = true), ok(undefined)) : fail(`${context} must be an object`);
    }
    const allowed = new Set(['family', 'size', 'color']);
    if (!lenient) {
        const unknown = rejectUnknownFields(raw, allowed, context);
        if (unknown) {
            return fail(unknown);
        }
    }
    const result: { family?: string; size?: number; color?: string } = {};
    if (own(raw, 'family')) {
        const family = normalizeFontFamily(raw.family, context, ctx, lenient);
        if (!family.ok) {
            return family;
        }
        if (family.value !== undefined) {
            result.family = family.value;
        }
    }
    if (own(raw, 'size')) {
        const size = checkSafeNumber(raw.size, `${context}.size`, { min: 1, max: 200 });
        if (!size.ok) {
            if (lenient) {
                ctx.flags.templateSanitized = true;
            } else {
                return size;
            }
        } else {
            result.size = size.value;
        }
    }
    if (own(raw, 'color')) {
        const color = normalizeColor(raw.color, `${context}.color`, ctx, lenient);
        if (!color.ok) {
            return color;
        }
        if (color.value !== undefined) {
            result.color = color.value;
        }
    }
    return ok(Object.keys(result).length > 0 ? result : undefined);
}

const NAMED_COLORSCALES = new Set([
    'algae',
    'amp',
    'balance',
    'bathymetry',
    'blackbody',
    'blues',
    'bluered',
    'cividis',
    'curl',
    'deep',
    'delta',
    'dense',
    'earth',
    'electric',
    'emrld',
    'gnbu',
    'greens',
    'greys',
    'haline',
    'hot',
    'ice',
    'inferno',
    'jet',
    'magma',
    'matter',
    'oxy',
    'picnic',
    'pinkyl',
    'plasma',
    'plotly3',
    'portland',
    'pubu',
    'pubugn',
    'purd',
    'purple',
    'purpor',
    'rainbow',
    'rainbow_r',
    'rdbu',
    'rdpu',
    'rdylbu',
    'rdylgn',
    'redor',
    'reds',
    'solar',
    'spectral',
    'speed',
    'sunset',
    'sunsetdark',
    'teal',
    'tealgrn',
    'thermal',
    'tropic',
    'turbid',
    'turbo',
    'viridis',
    'ylgn',
    'ylgnbu',
    'ylorbr',
    'ylorrd'
]);

function normalizeColorscale(
    raw: unknown,
    context: string,
    ctx: NormalizeContext,
    lenient = false
): Result<NormalizedColorscale | undefined> {
    if (raw === undefined) {
        return ok(undefined);
    }
    if (typeof raw === 'string') {
        const key = raw.toLowerCase();
        const base = key.endsWith('_r') ? key.slice(0, -2) : key;
        if (NAMED_COLORSCALES.has(key) || NAMED_COLORSCALES.has(base)) {
            return ok(raw);
        }
        if (lenient) {
            ctx.flags.templateSanitized = true;
            return ok(undefined);
        }
        if (/https?:\/\/|url\s*\(/i.test(raw)) {
            return fail(`external resource URL in ${context} is not supported`);
        }
        return fail(`unsupported Plotly colorscale "${raw.slice(0, 40)}"`);
    }
    if (!Array.isArray(raw)) {
        return lenient ? ((ctx.flags.templateSanitized = true), ok(undefined)) : fail(`${context} must be a named scale or color stops`);
    }
    if (raw.length === 0 || raw.length > PLOTLY_LIMITS.maxColorStops) {
        return fail(`${context} has an unsupported number of color stops`);
    }
    const stops: Array<readonly [number, string]> = [];
    let previous = -Infinity;
    for (const stop of raw) {
        if (!Array.isArray(stop) || stop.length !== 2) {
            if (lenient) {
                ctx.flags.templateSanitized = true;
                return ok(undefined);
            }
            return fail(`${context} color stops must be [position, color] pairs`);
        }
        const position = stop[0];
        if (typeof position !== 'number' || !Number.isFinite(position) || position < 0 || position > 1) {
            if (lenient) {
                ctx.flags.templateSanitized = true;
                return ok(undefined);
            }
            return fail(`${context} color stop positions must be within [0, 1]`);
        }
        if (position < previous) {
            return fail(`${context} color stop positions must be ascending`);
        }
        previous = position;
        if (!isValidColorValue(stop[1])) {
            if (lenient) {
                ctx.flags.templateSanitized = true;
                return ok(undefined);
            }
            return fail(`${context} color stop has an unsupported color`);
        }
        stops.push([position, stop[1].trim()]);
    }
    return ok(stops);
}

interface DecodedTypedArray {
    readonly values: Array<number | null>;
    readonly shape?: readonly number[];
    readonly byteLength: number;
}

function parseShape(raw: unknown, context: string): Result<readonly number[] | undefined> {
    if (raw === undefined) {
        return ok(undefined);
    }
    let tokens: unknown[];
    if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (!/^\d+(?:\s*,\s*\d+)*$/.test(trimmed)) {
            return fail(`invalid typed array shape in ${context}`);
        }
        tokens = trimmed.split(',').map((part) => Number(part.trim()));
    } else if (Array.isArray(raw)) {
        tokens = raw;
    } else {
        return fail(`invalid typed array shape in ${context}`);
    }
    if (tokens.length === 0 || tokens.length > 4) {
        return fail(`invalid typed array shape in ${context}`);
    }
    const shape: number[] = [];
    let product = 1;
    for (const token of tokens) {
        if (typeof token !== 'number' || !Number.isInteger(token) || token < 0) {
            return fail(`invalid typed array shape in ${context}`);
        }
        if (token > PLOTLY_LIMITS.maxTypedArrayElements) {
            return fail(`typed array shape in ${context} exceeds the sample limit`);
        }
        if (token > 0 && product > Math.floor(PLOTLY_LIMITS.maxTypedArrayElements / token)) {
            return fail(`typed array shape product overflows the sample limit in ${context}`);
        }
        product *= token;
        shape.push(token);
    }
    return ok(shape);
}

function decodeBase64Bytes(base64: string, context: string): Result<Uint8Array> {
    if (base64.length === 0) {
        return ok(new Uint8Array(0));
    }
    if (base64.length > PLOTLY_LIMITS.maxBase64Length) {
        return fail(`typed array data exceeds the base64 size limit in ${context}`);
    }
    if (base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) {
        return fail(`malformed base64 data in ${context}`);
    }
    let binary: string;
    try {
        binary = atob(base64);
    } catch {
        return fail(`malformed base64 data in ${context}`);
    }
    if (binary.length > PLOTLY_LIMITS.maxDecodedTypedBytes) {
        return fail(`typed array data exceeds the decoded byte limit in ${context}`);
    }
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
    }
    return ok(bytes);
}

type TypedDtype = { readonly kind: 'f'; readonly bytes: 4 | 8 } | { readonly kind: 'i' | 'u'; readonly bytes: 1 | 2 | 4 | 8 };

function parseDtype(dtype: string, context: string): Result<{ readonly dtype: TypedDtype; readonly bigEndian: boolean }> {
    const match = /^([<>])?([fiu])([1248])$/.exec(dtype);
    if (!match) {
        return fail(`unsupported typed array dtype "${dtype}" in ${context}`);
    }
    const prefix = match[1];
    const kind = match[2] as 'f' | 'i' | 'u';
    const bytes = Number(match[3]) as 1 | 2 | 4 | 8;
    if (kind === 'f' && bytes !== 4 && bytes !== 8) {
        return fail(`unsupported typed array dtype "${dtype}" in ${context}`);
    }
    return ok({ dtype: { kind, bytes } as TypedDtype, bigEndian: prefix === '>' });
}

function readIntBig(view: DataView, offset: number, bytes: number, signed: boolean, littleEndian: boolean): bigint {
    if (bytes === 8) {
        return signed ? view.getBigInt64(offset, littleEndian) : view.getBigUint64(offset, littleEndian);
    }
    if (bytes === 4) {
        return BigInt(signed ? view.getInt32(offset, littleEndian) : view.getUint32(offset, littleEndian));
    }
    if (bytes === 2) {
        return BigInt(signed ? view.getInt16(offset, littleEndian) : view.getUint16(offset, littleEndian));
    }
    return BigInt(signed ? view.getInt8(offset) : view.getUint8(offset));
}

function decodeTypedArray(raw: Record<string, unknown>, context: string, ctx: NormalizeContext): Result<DecodedTypedArray> {
    const unknown = rejectUnknownFields(raw, new Set(['dtype', 'bdata', 'shape']), `typed array in ${context}`);
    if (unknown) {
        return fail(unknown);
    }
    const dtypeRaw = field(raw, 'dtype');
    if (typeof dtypeRaw !== 'string') {
        return fail(`typed array is missing dtype in ${context}`);
    }
    const dtypeResult = parseDtype(dtypeRaw, context);
    if (!dtypeResult.ok) {
        return dtypeResult;
    }
    const { dtype, bigEndian } = dtypeResult.value;
    const shapeResult = parseShape(field(raw, 'shape'), context);
    if (!shapeResult.ok) {
        return shapeResult;
    }
    const shape = shapeResult.value;
    const bdata = field(raw, 'bdata');
    if (typeof bdata !== 'string' || bdata.length === 0) {
        return fail(`typed array is missing base64 data in ${context}`);
    }
    const bytesResult = decodeBase64Bytes(bdata, context);
    if (!bytesResult.ok) {
        return bytesResult;
    }
    const bytes = bytesResult.value;
    if (bytes.byteLength % dtype.bytes !== 0) {
        return fail(`typed array byte length does not match dtype in ${context}`);
    }
    const count = bytes.byteLength / dtype.bytes;
    if (count > PLOTLY_LIMITS.maxTypedArrayElements) {
        return fail(`typed array exceeds the sample limit in ${context}`);
    }
    if (shape !== undefined) {
        const product = shape.reduce((acc, dim) => acc * dim, 1);
        if (product !== count) {
            return fail(`typed array shape does not match its data length in ${context}`);
        }
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const littleEndian = !bigEndian;
    const values: Array<number | null> = new Array(count);
    const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);
    const minSafe = BigInt(Number.MIN_SAFE_INTEGER);
    for (let i = 0; i < count; i += 1) {
        const offset = i * dtype.bytes;
        if (dtype.kind === 'f') {
            const value = dtype.bytes === 8 ? view.getFloat64(offset, littleEndian) : view.getFloat32(offset, littleEndian);
            if (Number.isNaN(value)) {
                ctx.flags.missingPreserved = true;
                values[i] = null;
                continue;
            }
            if (!Number.isFinite(value)) {
                return fail(`non-finite number in ${context}`);
            }
            if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
                return fail(`unsafe integer value in ${context}`);
            }
            values[i] = value;
        } else {
            const big = readIntBig(view, offset, dtype.bytes, dtype.kind === 'i', littleEndian);
            if (big > maxSafe || big < minSafe) {
                return fail(`unsafe integer value in ${context}`);
            }
            values[i] = Number(big);
        }
    }
    return ok({ values, ...(shape ? { shape } : {}), byteLength: bytes.byteLength });
}

function isTypedArrayObject(value: unknown): value is Record<string, unknown> {
    return isPlainObject(value) && (own(value, 'dtype') || own(value, 'bdata') || own(value, 'shape'));
}

function readCoordinateArray(raw: unknown, context: string, ctx: NormalizeContext): Result<ReadonlyArray<PlotlyCoordinate>> {
    if (Array.isArray(raw)) {
        if (raw.length > PLOTLY_LIMITS.maxTypedArrayElements) {
            return fail(`array exceeds the sample limit in ${context}`);
        }
        const values: PlotlyCoordinate[] = [];
        for (const entry of raw) {
            if (entry === null) {
                values.push(null);
            } else if (typeof entry === 'number') {
                if (Number.isNaN(entry)) {
                    ctx.flags.missingPreserved = true;
                    values.push(null);
                } else if (!Number.isFinite(entry)) {
                    return fail(`non-finite number in ${context}`);
                } else if (Number.isInteger(entry) && !Number.isSafeInteger(entry)) {
                    return fail(`unsafe integer value in ${context}`);
                } else {
                    values.push(entry);
                }
            } else if (typeof entry === 'string') {
                values.push(sanitizePlainText(entry, PLOTLY_LIMITS.maxTextEntryLength, ctx));
            } else {
                return fail(`unsupported value in ${context}`);
            }
        }
        return ok(values);
    }
    if (isTypedArrayObject(raw)) {
        const decoded = decodeTypedArray(raw, context, ctx);
        if (!decoded.ok) {
            return decoded;
        }
        if (decoded.value.shape && decoded.value.shape.length !== 1) {
            return fail(`typed array shape must be one-dimensional in ${context}`);
        }
        return ok(decoded.value.values);
    }
    return fail(`${context} must be an array or typed array`);
}

interface NumericArrayOptions {
    readonly allowNull?: boolean;
    readonly nonNegative?: boolean;
    readonly integer?: boolean;
    readonly maxAbs?: number;
}

function readNumericArray(
    raw: unknown,
    context: string,
    ctx: NormalizeContext,
    options: NumericArrayOptions = {}
): Result<Array<number | null>> {
    const acceptNumber = (entry: number): Result<number | null> => {
        if (Number.isNaN(entry)) {
            if (options.allowNull) {
                ctx.flags.missingPreserved = true;
                return ok(null);
            }
            return fail(`non-finite number in ${context}`);
        }
        if (!Number.isFinite(entry)) {
            return fail(`non-finite number in ${context}`);
        }
        if (Number.isInteger(entry) && !Number.isSafeInteger(entry)) {
            return fail(`unsafe integer value in ${context}`);
        }
        if (options.integer && !Number.isInteger(entry)) {
            return fail(`non-integer value in ${context}`);
        }
        if (options.nonNegative && entry < 0) {
            return fail(`${context} must not contain negative values`);
        }
        if (options.maxAbs !== undefined && Math.abs(entry) > options.maxAbs) {
            return fail(`${context} exceeds its numeric bound`);
        }
        return ok(entry);
    };
    if (Array.isArray(raw)) {
        if (raw.length > PLOTLY_LIMITS.maxTypedArrayElements) {
            return fail(`array exceeds the sample limit in ${context}`);
        }
        const values: Array<number | null> = [];
        for (const entry of raw) {
            if (entry === null) {
                if (!options.allowNull) {
                    return fail(`missing value is not allowed in ${context}`);
                }
                values.push(null);
            } else if (typeof entry === 'number') {
                const accepted = acceptNumber(entry);
                if (!accepted.ok) {
                    return accepted;
                }
                values.push(accepted.value);
            } else {
                return fail(`${context} must contain numbers`);
            }
        }
        return ok(values);
    }
    if (isTypedArrayObject(raw)) {
        const decoded = decodeTypedArray(raw, context, ctx);
        if (!decoded.ok) {
            return decoded;
        }
        if (decoded.value.shape && decoded.value.shape.length !== 1) {
            return fail(`typed array shape must be one-dimensional in ${context}`);
        }
        for (const value of decoded.value.values) {
            if (value === null) {
                if (!options.allowNull) {
                    return fail(`missing value is not allowed in ${context}`);
                }
                continue;
            }
            const accepted = acceptNumber(value);
            if (!accepted.ok) {
                return accepted;
            }
            if (options.integer && !Number.isInteger(value)) {
                return fail(`non-integer value in ${context}`);
            }
        }
        return ok(decoded.value.values as Array<number | null>);
    }
    return fail(`${context} must be an array or typed array`);
}

function readStringOrNumberArray(
    raw: unknown,
    context: string,
    ctx: NormalizeContext,
    options: { maxEntries?: number; allowDateStrings?: boolean } = {}
): Result<Array<number | string>> {
    const maxEntries = options.maxEntries ?? PLOTLY_LIMITS.maxTickEntries;
    const acceptScalar = (entry: unknown): Result<number | string> => {
        if (typeof entry === 'number') {
            if (!Number.isFinite(entry)) {
                return fail(`non-finite number in ${context}`);
            }
            if (Number.isInteger(entry) && !Number.isSafeInteger(entry)) {
                return fail(`unsafe integer value in ${context}`);
            }
            return ok(entry);
        }
        if (typeof entry === 'string') {
            return ok(sanitizePlainText(entry, PLOTLY_LIMITS.maxTextEntryLength, ctx));
        }
        return fail(`unsupported value in ${context}`);
    };
    if (Array.isArray(raw)) {
        if (raw.length > maxEntries) {
            return fail(`${context} has too many entries`);
        }
        const values: Array<number | string> = [];
        for (const entry of raw) {
            if (entry === null) {
                return fail(`missing value is not allowed in ${context}`);
            }
            const accepted = acceptScalar(entry);
            if (!accepted.ok) {
                return accepted;
            }
            values.push(accepted.value);
        }
        return ok(values);
    }
    if (isTypedArrayObject(raw)) {
        const decoded = decodeTypedArray(raw, context, ctx);
        if (!decoded.ok) {
            return decoded;
        }
        if (decoded.value.shape && decoded.value.shape.length !== 1) {
            return fail(`typed array shape must be one-dimensional in ${context}`);
        }
        if (decoded.value.values.length > maxEntries) {
            return fail(`${context} has too many entries`);
        }
        const values: Array<number | string> = [];
        for (const entry of decoded.value.values) {
            if (entry === null) {
                return fail(`missing value is not allowed in ${context}`);
            }
            values.push(entry);
        }
        return ok(values);
    }
    return fail(`${context} must be an array`);
}

function readNumericMatrix(
    raw: unknown,
    context: string,
    ctx: NormalizeContext,
    maxCells: number,
    limitDescription: string
): Result<Array<Array<number | null>>> {
    if (Array.isArray(raw)) {
        if (raw.length === 0) {
            return fail(`${context} must not be empty`);
        }
        const rows: Array<Array<number | null>> = [];
        let columns = -1;
        for (let rowIndex = 0; rowIndex < raw.length; rowIndex += 1) {
            const row = raw[rowIndex];
            if (!Array.isArray(row)) {
                return fail(`${context} must be a rectangular two-dimensional matrix`);
            }
            if (columns === -1) {
                columns = row.length;
                if (columns === 0) {
                    return fail(`${context} must not have empty rows`);
                }
            } else if (row.length !== columns) {
                return fail(`ragged matrix in ${context}: row ${rowIndex + 1} has ${row.length} entries, expected ${columns}`);
            }
            if (!Number.isSafeInteger((rows.length + 1) * columns) || (rows.length + 1) * columns > maxCells) {
                return fail(`${context} ${limitDescription}`);
            }
            const cells: Array<number | null> = [];
            for (const cell of row) {
                if (cell === null) {
                    cells.push(null);
                } else if (typeof cell === 'number') {
                    if (Number.isNaN(cell)) {
                        ctx.flags.missingPreserved = true;
                        cells.push(null);
                    } else if (!Number.isFinite(cell)) {
                        return fail(`non-finite number in ${context}`);
                    } else if (Number.isInteger(cell) && !Number.isSafeInteger(cell)) {
                        return fail(`unsafe integer value in ${context}`);
                    } else {
                        cells.push(cell);
                    }
                } else {
                    return fail(`${context} cells must be numbers or null`);
                }
            }
            rows.push(cells);
        }
        return ok(rows);
    }
    if (isTypedArrayObject(raw)) {
        const decoded = decodeTypedArray(raw, context, ctx);
        if (!decoded.ok) {
            return decoded;
        }
        const shape = decoded.value.shape;
        if (!shape || shape.length !== 2) {
            return fail(`typed array ${context} requires a two-dimensional shape`);
        }
        const [rowCount, columnCount] = shape;
        if (rowCount <= 0 || columnCount <= 0) {
            return fail(`${context} must not be empty`);
        }
        if (!Number.isSafeInteger(rowCount * columnCount) || rowCount * columnCount > maxCells) {
            return fail(`${context} ${limitDescription}`);
        }
        if (decoded.value.values.length !== rowCount * columnCount) {
            return fail(`typed array shape does not match its data length in ${context}`);
        }
        const rows: Array<Array<number | null>> = [];
        for (let row = 0; row < rowCount; row += 1) {
            rows.push(decoded.value.values.slice(row * columnCount, (row + 1) * columnCount));
        }
        return ok(rows);
    }
    return fail(`${context} must be a two-dimensional array or shaped typed array`);
}

function normalizeStringArray(
    raw: unknown,
    context: string,
    ctx: NormalizeContext,
    maxEntries = PLOTLY_LIMITS.maxTickEntries
): Result<string[]> {
    if (!Array.isArray(raw)) {
        if (isTypedArrayObject(raw)) {
            return fail(`${context} must be an array of strings`);
        }
        return fail(`${context} must be an array of strings`);
    }
    if (raw.length > maxEntries) {
        return fail(`${context} has too many entries`);
    }
    const values: string[] = [];
    for (const entry of raw) {
        if (typeof entry !== 'string') {
            return fail(`${context} must contain strings`);
        }
        values.push(sanitizePlainText(entry, PLOTLY_LIMITS.maxLabelLength, ctx));
    }
    return ok(values);
}

// ---------------------------------------------------------------------------
// Hover/text templates
// ---------------------------------------------------------------------------

const HOVER_PLACEHOLDER_RE = /^%\{([a-zA-Z_][a-zA-Z0-9_.]*(?:\[\d+\])?)(?::([^{}<>]{0,32}))?\}$/;
const TEXT_PLACEHOLDER_RE = /^%\{([a-zA-Z_][a-zA-Z0-9_.]*(?:\[\d+\])?)(?::([^{}<>]{0,32}))?\}$/;

function validateTemplatePlaceholders(
    template: string,
    context: string,
    ctx: NormalizeContext,
    mode: 'hover' | 'text'
): Result<string | undefined> {
    if (template.length === 0) {
        return ok(undefined);
    }
    if (template.length > PLOTLY_LIMITS.maxHovertemplateLength) {
        ctx.flags.hoverSanitized = true;
        return ok(undefined);
    }
    if (/<[a-zA-Z/!]|javascript:|\son[a-z]+\s*=/i.test(template)) {
        ctx.flags.hoverSanitized = true;
        return ok(undefined);
    }
    let index = 0;
    const pieces: string[] = [];
    while (index < template.length) {
        const open = template.indexOf('%{', index);
        if (open === -1) {
            pieces.push(template.slice(index));
            break;
        }
        pieces.push(template.slice(index, open));
        const close = template.indexOf('}', open);
        if (close === -1) {
            ctx.flags.hoverSanitized = true;
            return ok(undefined);
        }
        const placeholder = template.slice(open, close + 1);
        const match = placeholder.match(mode === 'hover' ? HOVER_PLACEHOLDER_RE : TEXT_PLACEHOLDER_RE);
        if (!match) {
            ctx.flags.hoverSanitized = true;
            return ok(undefined);
        }
        const name = match[1];
        const format = match[2];
        const base = name.replace(/\[\d+\]$/, '');
        const simpleName = name.split('.')[0];
        const approvedHover =
            base === 'x' ||
            base === 'y' ||
            base === 'z' ||
            base === 'text' ||
            base === 'name' ||
            base === 'base' ||
            base === 'customdata' ||
            name === 'marker.size' ||
            name === 'marker.color';
        const approvedText = approvedHover || base === 'value' || base === 'label' || base === 'percent';
        if (mode === 'hover' ? !approvedHover : !approvedText) {
            ctx.flags.hoverSanitized = true;
            return ok(undefined);
        }
        if (simpleName === 'customdata' && name !== 'customdata' && !/^customdata\[\d+\]$/.test(name)) {
            ctx.flags.hoverSanitized = true;
            return ok(undefined);
        }
        if (format !== undefined && /[<>{};"'\\]/.test(format)) {
            ctx.flags.hoverSanitized = true;
            return ok(undefined);
        }
        pieces.push(placeholder);
        index = close + 1;
    }
    const text = pieces.join('').trim();
    return ok(text.length > 0 ? text : undefined);
}

function normalizeHovertemplate(raw: unknown, ctx: NormalizeContext): Result<string | undefined> {
    if (raw === undefined) {
        return ok(undefined);
    }
    if (typeof raw !== 'string') {
        return fail('Plotly hovertemplate must be a string');
    }
    if (raw.length > PLOTLY_LIMITS.maxHovertemplateLength * 4) {
        ctx.flags.hoverSanitized = true;
        return ok(undefined);
    }
    let text = raw;
    // Benign Express line breaks become plain newlines; the renderer rebuilds
    // them as safe Plotly <br> tokens. No kernel HTML is forwarded.
    text = text.replace(/<br\s*\/?>/gi, '\n');
    text = text.replace(/<extra>\s*<\/extra>/gi, '');
    text = text.replace(/<\/?[a-zA-Z][^>]*>/g, () => {
        ctx.flags.hoverSanitized = true;
        return '';
    });
    text = text.replace(/javascript:/gi, () => {
        ctx.flags.hoverSanitized = true;
        return '';
    });
    text = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
    if (text.length > PLOTLY_LIMITS.maxHovertemplateLength) {
        ctx.flags.hoverSanitized = true;
        return ok(undefined);
    }
    return validateTemplatePlaceholders(text, 'hovertemplate', ctx, 'hover');
}

function normalizeTexttemplate(raw: unknown, ctx: NormalizeContext): Result<string | undefined> {
    if (raw === undefined) {
        return ok(undefined);
    }
    if (typeof raw !== 'string') {
        return fail('Plotly texttemplate must be a string');
    }
    if (raw.length > PLOTLY_LIMITS.maxHovertemplateLength * 4) {
        ctx.flags.hoverSanitized = true;
        return ok(undefined);
    }
    const text = raw
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/?[a-zA-Z][^>]*>/g, () => {
            ctx.flags.hoverSanitized = true;
            return '';
        })
        .replace(/javascript:/gi, () => {
            ctx.flags.hoverSanitized = true;
            return '';
        })
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
    return validateTemplatePlaceholders(text, 'texttemplate', ctx, 'text');
}

const SAFE_FORMAT_RE = /^[%a-zA-Z0-9.,:/\-+ #|()[\]$^~]*$/;

function safeFormatString(raw: unknown, context: string): Result<string | undefined> {
    if (raw === undefined) {
        return ok(undefined);
    }
    if (typeof raw !== 'string' || raw.length > 64 || !SAFE_FORMAT_RE.test(raw)) {
        return fail(`unsupported format string in ${context}`);
    }
    return ok(raw);
}

function sanitizeCustomDatum(raw: unknown, context: string, ctx: NormalizeContext): Result<CustomDatum> {
    if (raw === null || typeof raw === 'boolean') {
        return ok(raw);
    }
    if (typeof raw === 'number') {
        if (!Number.isFinite(raw)) {
            return fail(`non-finite number in ${context}`);
        }
        if (Number.isInteger(raw) && !Number.isSafeInteger(raw)) {
            return fail(`unsafe integer value in ${context}`);
        }
        return ok(raw);
    }
    if (typeof raw === 'string') {
        return ok(sanitizePlainText(raw, PLOTLY_LIMITS.maxTextEntryLength, ctx));
    }
    return fail(`unsupported customdata value in ${context}`);
}

function normalizeCustomData(raw: unknown, context: string, ctx: NormalizeContext): Result<PlotlyCustomData | undefined> {
    if (raw === undefined) {
        return ok(undefined);
    }
    if (isTypedArrayObject(raw)) {
        const decoded = decodeTypedArray(raw, context, ctx);
        if (!decoded.ok) {
            return decoded;
        }
        const shape = decoded.value.shape;
        if (shape && shape.length === 2) {
            const [rows, cols] = shape;
            if (cols > PLOTLY_LIMITS.maxCustomDataColumns) {
                return fail(`${context} has too many columns`);
            }
            const out: Array<Array<CustomDatum>> = [];
            for (let row = 0; row < rows; row += 1) {
                out.push(decoded.value.values.slice(row * cols, (row + 1) * cols));
            }
            return ok(out);
        }
        if (shape && shape.length > 2) {
            return fail(`${context} must be one- or two-dimensional`);
        }
        return ok(decoded.value.values);
    }
    if (!Array.isArray(raw)) {
        return fail(`${context} must be an array`);
    }
    const hasNested = raw.some((entry) => Array.isArray(entry));
    const hasScalar = raw.some((entry) => !Array.isArray(entry));
    if (hasNested && hasScalar) {
        return fail(`${context} must not mix scalar and nested rows`);
    }
    if (hasNested) {
        const rows: Array<Array<CustomDatum>> = [];
        let columns = -1;
        for (const row of raw) {
            if (!Array.isArray(row)) {
                return fail(`${context} must be rectangular`);
            }
            if (columns === -1) {
                columns = row.length;
                if (columns > PLOTLY_LIMITS.maxCustomDataColumns) {
                    return fail(`${context} has too many columns`);
                }
            } else if (row.length !== columns) {
                return fail(`${context} must be rectangular`);
            }
            const cells: Array<CustomDatum> = [];
            for (const cell of row) {
                const datum = sanitizeCustomDatum(cell, context, ctx);
                if (!datum.ok) {
                    return datum;
                }
                cells.push(datum.value);
            }
            rows.push(cells);
        }
        return ok(rows);
    }
    const values: Array<CustomDatum> = [];
    for (const entry of raw) {
        if (entry === undefined) {
            return fail(`unsupported undefined value in ${context}`);
        }
        const datum = sanitizeCustomDatum(entry, context, ctx);
        if (!datum.ok) {
            return datum;
        }
        values.push(datum.value);
    }
    return ok(values);
}

function normalizeText(raw: unknown, context: string, ctx: NormalizeContext): Result<NormalizedText | undefined> {
    if (raw === undefined) {
        return ok(undefined);
    }
    const scalar = (entry: unknown): Result<string | null> => {
        if (entry === null) {
            return ok(null);
        }
        if (typeof entry === 'string') {
            return ok(sanitizePlainText(entry, PLOTLY_LIMITS.maxTextEntryLength, ctx));
        }
        if (typeof entry === 'number') {
            if (!Number.isFinite(entry)) {
                return fail(`non-finite number in ${context}`);
            }
            if (Number.isInteger(entry) && !Number.isSafeInteger(entry)) {
                return fail(`unsafe integer value in ${context}`);
            }
            return ok(String(entry));
        }
        return fail(`unsupported text value in ${context}`);
    };
    if (typeof raw === 'string') {
        return ok(sanitizePlainText(raw, PLOTLY_LIMITS.maxTextEntryLength, ctx));
    }
    if (isTypedArrayObject(raw)) {
        return fail(`${context} must contain strings`);
    }
    if (!Array.isArray(raw)) {
        return fail(`${context} must be a string or array`);
    }
    const nested = raw.some((entry) => Array.isArray(entry));
    const scalarPresent = raw.some((entry) => !Array.isArray(entry));
    if (nested && scalarPresent) {
        return fail(`${context} must not mix scalars and rows`);
    }
    if (nested) {
        const rows: Array<Array<string | null>> = [];
        let columns = -1;
        for (const row of raw) {
            if (!Array.isArray(row)) {
                return fail(`${context} must be rectangular`);
            }
            if (columns === -1) {
                columns = row.length;
            } else if (row.length !== columns) {
                return fail(`${context} must be rectangular`);
            }
            const parsedRow: Array<string | null> = [];
            for (const entry of row) {
                const parsed = scalar(entry);
                if (!parsed.ok) {
                    return parsed;
                }
                parsedRow.push(parsed.value);
            }
            rows.push(parsedRow);
        }
        return ok(rows);
    }
    const values: Array<string | null> = [];
    for (const entry of raw) {
        const parsed = scalar(entry);
        if (!parsed.ok) {
            return parsed;
        }
        values.push(parsed.value);
    }
    return ok(values);
}

// ---------------------------------------------------------------------------
// Axes, scenes, template, layout
// ---------------------------------------------------------------------------

const AXIS_ID_RE = /^([xy])([2-9]|[1-9][0-9])?$/;
const SCENE_ID_RE = /^scene([2-9]|[1-9][0-9])?$/;
const COLORAXIS_ID_RE = /^coloraxis([2-9]|[1-9][0-9])?$/;
const DATE_LIKE_RE = /^\d{4}(?:-\d{2}(?:-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?)?)?$/;

function axisKindOf(id: string): 'x' | 'y' {
    return id.startsWith('x') ? 'x' : 'y';
}

function isDateString(value: unknown): value is string {
    return typeof value === 'string' && value.length <= 40 && DATE_LIKE_RE.test(value);
}

function normalizeAxisTitle(raw: unknown, context: string, ctx: NormalizeContext): Result<NormalizedPlotlyAxisTitle | undefined> {
    if (raw === undefined) {
        return ok(undefined);
    }
    if (typeof raw === 'string') {
        const text = sanitizePlainText(raw, PLOTLY_LIMITS.maxLabelLength, ctx);
        return ok(text.length > 0 ? { text } : undefined);
    }
    if (!isPlainObject(raw)) {
        return fail(`${context} must be a string or title object`);
    }
    const unknown = rejectUnknownFields(raw, new Set(['text', 'font', 'standoff']), context);
    if (unknown) {
        return fail(unknown);
    }
    const textRaw = field(raw, 'text');
    const text =
        textRaw === undefined
            ? ''
            : typeof textRaw === 'string'
              ? sanitizePlainText(textRaw, PLOTLY_LIMITS.maxLabelLength, ctx)
              : undefined;
    if (text === undefined) {
        return fail(`${context}.text must be a string`);
    }
    let font: NormalizedFont | undefined;
    if (own(raw, 'font')) {
        const parsed = normalizeFont(raw.font, `${context}.font`, ctx);
        if (!parsed.ok) {
            return parsed;
        }
        font = parsed.value;
    }
    let standoff: number | undefined;
    if (own(raw, 'standoff')) {
        const parsed = checkSafeNumber(raw.standoff, `${context}.standoff`, { min: 0, max: 200 });
        if (!parsed.ok) {
            return parsed;
        }
        standoff = parsed.value;
    }
    if (text.length === 0 && !font && standoff === undefined) {
        return ok(undefined);
    }
    return ok({ text, ...(font ? { font } : {}), ...(standoff !== undefined ? { standoff } : {}) });
}

function normalizeTitle(raw: unknown, context: string, ctx: NormalizeContext): Result<NormalizedPlotlyTitle | undefined> {
    if (raw === undefined) {
        return ok(undefined);
    }
    if (typeof raw === 'string') {
        const text = sanitizePlainText(raw, PLOTLY_LIMITS.maxLabelLength, ctx);
        return ok(text.length > 0 ? { text } : undefined);
    }
    if (!isPlainObject(raw)) {
        return fail(`${context} must be a string or title object`);
    }
    const allowed = new Set(['text', 'font', 'x', 'xanchor', 'y', 'yanchor', 'xref', 'yref', 'pad', 'standoff']);
    const unknown = rejectUnknownFields(raw, allowed, context);
    if (unknown) {
        return fail(unknown);
    }
    const textRaw = field(raw, 'text');
    const text =
        textRaw === undefined
            ? ''
            : typeof textRaw === 'string'
              ? sanitizePlainText(textRaw, PLOTLY_LIMITS.maxLabelLength, ctx)
              : undefined;
    if (text === undefined) {
        return fail(`${context}.text must be a string`);
    }
    const result: {
        text: string;
        font?: NormalizedFont;
        x?: number;
        xanchor?: 'left' | 'center' | 'right' | 'auto';
        y?: number;
        yanchor?: 'top' | 'middle' | 'bottom' | 'auto';
        xref?: 'container' | 'paper';
        yref?: 'container' | 'paper';
        pad?: { t?: number; r?: number; b?: number; l?: number };
        standoff?: number;
    } = { text };
    if (own(raw, 'font')) {
        const font = normalizeFont(raw.font, `${context}.font`, ctx);
        if (!font.ok) {
            return font;
        }
        if (font.value) {
            result.font = font.value;
        }
    }
    for (const key of ['x', 'y'] as const) {
        if (own(raw, key)) {
            const value = checkSafeNumber(raw[key], `${context}.${key}`, { min: -10, max: 10 });
            if (!value.ok) {
                return value;
            }
            result[key] = value.value;
        }
    }
    if (own(raw, 'xanchor')) {
        if (raw.xanchor !== 'left' && raw.xanchor !== 'center' && raw.xanchor !== 'right' && raw.xanchor !== 'auto') {
            return fail(`unsupported ${context}.xanchor`);
        }
        result.xanchor = raw.xanchor;
    }
    if (own(raw, 'yanchor')) {
        if (raw.yanchor !== 'top' && raw.yanchor !== 'middle' && raw.yanchor !== 'bottom' && raw.yanchor !== 'auto') {
            return fail(`unsupported ${context}.yanchor`);
        }
        result.yanchor = raw.yanchor;
    }
    if (own(raw, 'xref')) {
        if (raw.xref !== 'container' && raw.xref !== 'paper') {
            return fail(`unsupported ${context}.xref`);
        }
        result.xref = raw.xref;
    }
    if (own(raw, 'yref')) {
        if (raw.yref !== 'container' && raw.yref !== 'paper') {
            return fail(`unsupported ${context}.yref`);
        }
        result.yref = raw.yref;
    }
    if (own(raw, 'pad')) {
        if (!isPlainObject(raw.pad)) {
            return fail(`${context}.pad must be an object`);
        }
        const unknownPad = rejectUnknownFields(raw.pad, new Set(['t', 'r', 'b', 'l']), `${context}.pad`);
        if (unknownPad) {
            return fail(unknownPad);
        }
        const pad: { t?: number; r?: number; b?: number; l?: number } = {};
        for (const key of ['t', 'r', 'b', 'l'] as const) {
            if (own(raw.pad, key)) {
                const value = checkSafeNumber(raw.pad[key], `${context}.pad.${key}`, { min: 0, max: 200 });
                if (!value.ok) {
                    return value;
                }
                pad[key] = value.value;
            }
        }
        result.pad = pad;
    }
    if (own(raw, 'standoff')) {
        const value = checkSafeNumber(raw.standoff, `${context}.standoff`, { min: 0, max: 200 });
        if (!value.ok) {
            return value;
        }
        result.standoff = value.value;
    }
    if (result.text.length === 0 && !result.font && Object.keys(result).length <= 1) {
        return ok(undefined);
    }
    return ok(result);
}

const CARTESIAN_AXIS_FIELDS = new Set([
    'title',
    'type',
    'range',
    'autorange',
    'showgrid',
    'showline',
    'showticklabels',
    'zeroline',
    'gridcolor',
    'linecolor',
    'zerolinecolor',
    'tickcolor',
    'gridwidth',
    'linewidth',
    'tickwidth',
    'zerolinewidth',
    'ticks',
    'tick0',
    'dtick',
    'tickmode',
    'ticktext',
    'tickvals',
    'tickformat',
    'tickangle',
    'tickfont',
    'tickprefix',
    'ticksuffix',
    'categoryorder',
    'categoryarray',
    'automargin',
    'angle',
    'side',
    'overlaying',
    'matches',
    'scaleanchor',
    'scaleratio',
    'constrain',
    'fixedrange',
    'visible',
    'exponentformat',
    'separatethousands',
    'mirror',
    'hoverformat',
    'anchor',
    'domain'
]);

const SCENE_AXIS_FIELDS = new Set([
    'title',
    'type',
    'range',
    'autorange',
    'showgrid',
    'showline',
    'showticklabels',
    'zeroline',
    'gridcolor',
    'linecolor',
    'zerolinecolor',
    'tickcolor',
    'gridwidth',
    'linewidth',
    'tickwidth',
    'zerolinewidth',
    'ticks',
    'tick0',
    'dtick',
    'tickmode',
    'ticktext',
    'tickvals',
    'tickformat',
    'tickangle',
    'tickfont',
    'tickprefix',
    'ticksuffix',
    'categoryorder',
    'categoryarray',
    'automargin',
    'fixedrange',
    'visible',
    'exponentformat',
    'separatethousands',
    'mirror',
    'hoverformat',
    'backgroundcolor',
    'showbackground'
]);

const AXIS_TYPES = new Set(['linear', 'log', 'date', 'category']);
const CATEGORY_ORDERS = new Set([
    'trace',
    'category ascending',
    'category descending',
    'array',
    'total ascending',
    'total descending',
    'min ascending',
    'min descending',
    'max ascending',
    'max descending',
    'sum ascending',
    'sum descending'
]);

function normalizeAxis(id: string, raw: unknown, ctx: NormalizeContext, scene: boolean): Result<NormalizedPlotlyAxis> {
    const context = scene ? `layout.scene.${id}` : `layout.${layoutAxisKey(id)}`;
    if (!isPlainObject(raw)) {
        return fail(`Plotly ${context} must be an object`);
    }
    const allowed = scene ? SCENE_AXIS_FIELDS : CARTESIAN_AXIS_FIELDS;
    const unknown = rejectUnknownFields(raw, allowed, context);
    if (unknown) {
        return fail(unknown);
    }
    const result: Record<string, unknown> = { id };
    if (own(raw, 'title')) {
        const title = normalizeAxisTitle(raw.title, `${context}.title`, ctx);
        if (!title.ok) {
            return title;
        }
        if (title.value) {
            result.title = title.value;
        }
    }
    let type: NormalizedAxisType | undefined;
    if (own(raw, 'type')) {
        if (raw.type === '-') {
            type = undefined;
        } else if (typeof raw.type === 'string' && AXIS_TYPES.has(raw.type)) {
            type = raw.type as NormalizedAxisType;
            result.type = type;
        } else {
            return fail(`unsupported Plotly ${context}.type "${String(raw.type)}"`);
        }
    }
    if (own(raw, 'range')) {
        if (!Array.isArray(raw.range) || raw.range.length !== 2) {
            return fail(`Plotly ${context}.range must have two entries`);
        }
        const parsed: Array<number | string> = [];
        for (const entry of raw.range) {
            if (typeof entry === 'number') {
                if (!Number.isFinite(entry)) {
                    return fail(`non-finite number in ${context}.range`);
                }
                if (Number.isInteger(entry) && !Number.isSafeInteger(entry)) {
                    return fail(`unsafe integer value in ${context}.range`);
                }
                if (type === 'log' && entry <= 0) {
                    return fail(`log axis range in ${context} must be positive`);
                }
                parsed.push(entry);
            } else if (isDateString(entry) && (type === 'date' || type === undefined)) {
                parsed.push(entry);
            } else {
                return fail(`unsupported range value in ${context}`);
            }
        }
        if (type === 'log' && parsed.some((entry) => typeof entry !== 'number')) {
            return fail(`log axis range in ${context} must be numeric`);
        }
        result.range = [parsed[0], parsed[1]] as const;
    }
    if (own(raw, 'autorange')) {
        if (raw.autorange === true || raw.autorange === false) {
            result.autorange = raw.autorange;
        } else if (raw.autorange === 'reversed' || raw.autorange === 'min reversed' || raw.autorange === 'max reversed') {
            result.autorange = raw.autorange;
        } else {
            return fail(`unsupported Plotly ${context}.autorange`);
        }
    }
    const booleanFields = [
        'showgrid',
        'showline',
        'showticklabels',
        'zeroline',
        'automargin',
        'fixedrange',
        'visible',
        'separatethousands',
        'showbackground'
    ] as const;
    for (const key of booleanFields) {
        if (own(raw, key)) {
            if (typeof raw[key] !== 'boolean') {
                return fail(`Plotly ${context}.${key} must be a boolean`);
            }
            result[key] = raw[key];
        }
    }
    const colorFields = ['gridcolor', 'linecolor', 'zerolinecolor', 'tickcolor', 'backgroundcolor'] as const;
    for (const key of colorFields) {
        if (own(raw, key)) {
            const color = normalizeColor(raw[key], `${context}.${key}`, ctx);
            if (!color.ok) {
                return color;
            }
            if (color.value !== undefined) {
                result[key] = color.value;
            }
        }
    }
    const widthFields = ['gridwidth', 'linewidth', 'tickwidth', 'zerolinewidth'] as const;
    for (const key of widthFields) {
        if (own(raw, key)) {
            const width = checkSafeNumber(raw[key], `${context}.${key}`, { min: 0, max: 100 });
            if (!width.ok) {
                return width;
            }
            result[key] = width.value;
        }
    }
    if (own(raw, 'ticks')) {
        if (typeof raw.ticks !== 'string' || !/^(|inside|outside)( (top|bottom|left|right))*$/.test(raw.ticks)) {
            return fail(`unsupported Plotly ${context}.ticks`);
        }
        result.ticks = raw.ticks;
    }
    if (own(raw, 'tick0')) {
        if (typeof raw.tick0 === 'number') {
            const parsed = checkSafeNumber(raw.tick0, `${context}.tick0`);
            if (!parsed.ok) {
                return parsed;
            }
            result.tick0 = parsed.value;
        } else if (isDateString(raw.tick0) && (type === 'date' || type === undefined)) {
            result.tick0 = raw.tick0;
        } else {
            return fail(`unsupported Plotly ${context}.tick0`);
        }
    }
    if (own(raw, 'dtick')) {
        if (typeof raw.dtick === 'number') {
            const parsed = checkSafeNumber(raw.dtick, `${context}.dtick`, { positive: true });
            if (!parsed.ok) {
                return parsed;
            }
            result.dtick = parsed.value;
        } else if (typeof raw.dtick === 'string' && /^[DML][0-9]{1,4}$/.test(raw.dtick)) {
            result.dtick = raw.dtick;
        } else {
            return fail(`unsupported Plotly ${context}.dtick`);
        }
    }
    if (own(raw, 'tickmode')) {
        if (raw.tickmode !== 'auto' && raw.tickmode !== 'linear' && raw.tickmode !== 'array') {
            return fail(`unsupported Plotly ${context}.tickmode`);
        }
        result.tickmode = raw.tickmode;
    }
    if (own(raw, 'ticktext')) {
        const parsed = normalizeStringArray(raw.ticktext, `${context}.ticktext`, ctx);
        if (!parsed.ok) {
            return parsed;
        }
        result.ticktext = parsed.value;
    }
    if (own(raw, 'tickvals')) {
        const parsed = readStringOrNumberArray(raw.tickvals, `${context}.tickvals`, ctx);
        if (!parsed.ok) {
            return parsed;
        }
        if (type === 'log' && parsed.value.some((entry) => typeof entry !== 'number' || entry <= 0)) {
            return fail(`log axis tickvals in ${context} must be positive numbers`);
        }
        result.tickvals = parsed.value;
    }
    if (result.ticktext !== undefined && result.tickvals !== undefined) {
        const ticktext = result.ticktext as readonly string[];
        const tickvals = result.tickvals as ReadonlyArray<number | string>;
        if (ticktext.length !== tickvals.length) {
            return fail(`paired axis tickvals and ticktext lengths differ in ${context}`);
        }
    }
    for (const key of ['tickformat', 'hoverformat'] as const) {
        if (own(raw, key)) {
            const parsed = safeFormatString(raw[key], `${context}.${key}`);
            if (!parsed.ok) {
                return parsed;
            }
            if (parsed.value !== undefined) {
                result[key] = parsed.value;
            }
        }
    }
    if (own(raw, 'tickangle')) {
        if (raw.tickangle === 'auto') {
            result.tickangle = 'auto';
        } else {
            const parsed = checkSafeNumber(raw.tickangle, `${context}.tickangle`, { min: -360, max: 360 });
            if (!parsed.ok) {
                return parsed;
            }
            result.tickangle = parsed.value;
        }
    }
    if (own(raw, 'tickfont')) {
        const font = normalizeFont(raw.tickfont, `${context}.tickfont`, ctx);
        if (!font.ok) {
            return font;
        }
        if (font.value) {
            result.tickfont = font.value;
        }
    }
    for (const key of ['tickprefix', 'ticksuffix'] as const) {
        if (own(raw, key)) {
            if (typeof raw[key] !== 'string') {
                return fail(`Plotly ${context}.${key} must be a string`);
            }
            result[key] = sanitizePlainText(raw[key], PLOTLY_LIMITS.maxLabelLength, ctx);
        }
    }
    if (own(raw, 'categoryorder')) {
        if (typeof raw.categoryorder !== 'string' || !CATEGORY_ORDERS.has(raw.categoryorder)) {
            return fail(`unsupported Plotly ${context}.categoryorder`);
        }
        result.categoryorder = raw.categoryorder;
    }
    if (own(raw, 'categoryarray')) {
        const parsed = readStringOrNumberArray(raw.categoryarray, `${context}.categoryarray`, ctx);
        if (!parsed.ok) {
            return parsed;
        }
        result.categoryarray = parsed.value;
    }
    if (own(raw, 'angle')) {
        const parsed = checkSafeNumber(raw.angle, `${context}.angle`, { min: -360, max: 360 });
        if (!parsed.ok) {
            return parsed;
        }
        result.angle = parsed.value;
    }
    if (own(raw, 'side')) {
        const axisKind = axisKindOf(id);
        const valid = axisKind === 'y' ? raw.side === 'left' || raw.side === 'right' : raw.side === 'top' || raw.side === 'bottom';
        if (!valid) {
            return fail(`unsupported Plotly ${context}.side`);
        }
        result.side = raw.side;
    }
    for (const key of ['anchor', 'overlaying', 'matches', 'scaleanchor'] as const) {
        if (own(raw, key)) {
            if (typeof raw[key] !== 'string' || !AXIS_ID_RE.test(raw[key] as string)) {
                return fail(`unsupported Plotly ${context}.${key} axis reference`);
            }
            result[key] = raw[key];
        }
    }
    if (own(raw, 'scaleratio')) {
        const parsed = checkSafeNumber(raw.scaleratio, `${context}.scaleratio`, { positive: true, max: 1_000_000 });
        if (!parsed.ok) {
            return parsed;
        }
        result.scaleratio = parsed.value;
    }
    if (own(raw, 'constrain')) {
        if (raw.constrain !== 'domain' && raw.constrain !== 'range') {
            return fail(`unsupported Plotly ${context}.constrain`);
        }
        result.constrain = raw.constrain;
    }
    if (own(raw, 'exponentformat')) {
        if (typeof raw.exponentformat !== 'string' || !['B', 'none', 'e', 'E', 'power', 'SI', 's'].includes(raw.exponentformat)) {
            return fail(`unsupported Plotly ${context}.exponentformat`);
        }
        result.exponentformat = raw.exponentformat;
    }
    if (own(raw, 'mirror')) {
        if (typeof raw.mirror === 'boolean' || raw.mirror === 'ticks' || raw.mirror === 'all' || raw.mirror === 'allticks') {
            result.mirror = raw.mirror;
        } else {
            return fail(`unsupported Plotly ${context}.mirror`);
        }
    }
    if (own(raw, 'domain')) {
        if (scene) {
            return fail(`unsupported Plotly ${context}.domain`);
        }
        if (!Array.isArray(raw.domain) || raw.domain.length !== 2) {
            return fail(`Plotly ${context}.domain must contain two numbers`);
        }
        const a = checkSafeNumber(raw.domain[0], `${context}.domain[0]`, { min: 0, max: 1 });
        const b = checkSafeNumber(raw.domain[1], `${context}.domain[1]`, { min: 0, max: 1 });
        if (!a.ok) {
            return a;
        }
        if (!b.ok) {
            return b;
        }
        if (a.value >= b.value) {
            return fail(`axis domain in ${context} must be ascending within [0, 1]`);
        }
        result.domain = [a.value, b.value] as const;
    }
    return ok(result as unknown as NormalizedPlotlyAxis);
}

function validateAxisDomains(axes: ReadonlyMap<string, NormalizedPlotlyAxis>): string | undefined {
    const exists = (id: string): boolean => id === 'x' || id === 'y' || axes.has(id);
    const sameOrientation = (id: string, reference: string): boolean => axisKindOf(id) === axisKindOf(reference);
    for (const [id, axis] of axes) {
        if (!AXIS_ID_RE.test(id)) {
            return `invalid axis id "${id}"`;
        }
        if (axis.anchor !== undefined) {
            const expected = axisKindOf(id) === 'x' ? 'y' : 'x';
            if (!exists(axis.anchor) || axisKindOf(axis.anchor) !== expected) {
                return `layout ${id} anchor references unknown ${expected} axis "${axis.anchor}"`;
            }
        }
        for (const key of ['overlaying', 'matches'] as const) {
            const reference = axis[key];
            if (reference === undefined) {
                continue;
            }
            if (reference === id) {
                return `layout ${id}.${key} cannot reference itself`;
            }
            if (!exists(reference) || !sameOrientation(id, reference)) {
                return `layout ${id}.${key} references unknown axis "${reference}"`;
            }
        }
        const scaleanchor = axis.scaleanchor;
        if (scaleanchor !== undefined) {
            if (scaleanchor === id || !exists(scaleanchor)) {
                return `layout ${id}.scaleanchor references unknown axis "${scaleanchor}"`;
            }
        }
        for (const key of ['matches', 'overlaying'] as const) {
            let current: string | undefined = id;
            const seen = new Set<string>();
            while (current !== undefined) {
                if (seen.has(current)) {
                    return `layout ${id}.${key} forms a cycle`;
                }
                seen.add(current);
                const nextAxis = axes.get(current);
                current = key === 'matches' ? nextAxis?.matches : nextAxis?.overlaying;
                if (current !== undefined && (current === id || !exists(current))) {
                    if (current === id) {
                        return `layout ${id}.${key} forms a cycle`;
                    }
                    return `layout ${id}.${key} references unknown axis "${current}"`;
                }
            }
        }
    }
    return undefined;
}

function normalizeVec3(raw: unknown, context: string): Result<NormalizedPlotlyVec3> {
    if (!isPlainObject(raw)) {
        return fail(`${context} must be an object`);
    }
    const unknown = rejectUnknownFields(raw, new Set(['x', 'y', 'z']), context);
    if (unknown) {
        return fail(unknown);
    }
    const x = checkSafeNumber(field(raw, 'x'), `${context}.x`, { min: -10_000, max: 10_000 });
    if (!x.ok) {
        return x;
    }
    const y = checkSafeNumber(field(raw, 'y'), `${context}.y`, { min: -10_000, max: 10_000 });
    if (!y.ok) {
        return y;
    }
    const z = checkSafeNumber(field(raw, 'z'), `${context}.z`, { min: -10_000, max: 10_000 });
    if (!z.ok) {
        return z;
    }
    return ok({ x: x.value, y: y.value, z: z.value });
}

function normalizeCamera(raw: unknown, context: string): Result<NormalizedPlotlyCamera | undefined> {
    if (raw === undefined) {
        return ok(undefined);
    }
    if (!isPlainObject(raw)) {
        return fail(`${context} must be an object`);
    }
    const unknown = rejectUnknownFields(raw, new Set(['eye', 'center', 'up']), context);
    if (unknown) {
        return fail(unknown);
    }
    const result: { eye?: NormalizedPlotlyVec3; center?: NormalizedPlotlyVec3; up?: NormalizedPlotlyVec3 } = {};
    for (const key of ['eye', 'center', 'up'] as const) {
        if (own(raw, key)) {
            const vec = normalizeVec3(raw[key], `${context}.${key}`);
            if (!vec.ok) {
                return vec;
            }
            result[key] = vec.value;
        }
    }
    return ok(Object.keys(result).length > 0 ? result : undefined);
}

function normalizeScene(id: string, raw: unknown, ctx: NormalizeContext): Result<NormalizedPlotlyScene> {
    const context = `scene${id === 'scene' ? '' : `.${id}`}`;
    if (!isPlainObject(raw)) {
        return fail(`Plotly layout.${context} must be an object`);
    }
    const allowed = new Set([
        'xaxis',
        'yaxis',
        'zaxis',
        'aspectmode',
        'aspectratio',
        'camera',
        'projection',
        'dragmode',
        'bgcolor',
        'domain'
    ]);
    const unknown = rejectUnknownFields(raw, allowed, `layout.${context}`);
    if (unknown) {
        return fail(unknown);
    }
    const result: {
        id: string;
        xaxis?: NormalizedPlotlyAxis;
        yaxis?: NormalizedPlotlyAxis;
        zaxis?: NormalizedPlotlyAxis;
        aspectmode?: 'auto' | 'cube' | 'data' | 'manual';
        aspectratio?: NormalizedPlotlyVec3;
        camera?: NormalizedPlotlyCamera;
        projection?: 'perspective' | 'orthographic';
        dragmode?: 'orbit' | 'turntable' | 'zoom' | 'pan' | false;
        bgcolor?: string;
        domain?: { x?: readonly [number, number]; y?: readonly [number, number] };
    } = { id };
    for (const key of ['xaxis', 'yaxis', 'zaxis'] as const) {
        if (own(raw, key)) {
            const axis = normalizeAxis(key, raw[key], ctx, true);
            if (!axis.ok) {
                return axis;
            }
            result[key] = { ...axis.value, id: key };
        }
    }
    if (own(raw, 'aspectmode')) {
        if (raw.aspectmode !== 'auto' && raw.aspectmode !== 'cube' && raw.aspectmode !== 'data' && raw.aspectmode !== 'manual') {
            return fail(`unsupported Plotly ${context}.aspectmode`);
        }
        result.aspectmode = raw.aspectmode;
    }
    if (own(raw, 'aspectratio')) {
        if (!isPlainObject(raw.aspectratio)) {
            return fail(`${context}.aspectratio must be an object`);
        }
        const unknownRatio = rejectUnknownFields(raw.aspectratio, new Set(['x', 'y', 'z']), `${context}.aspectratio`);
        if (unknownRatio) {
            return fail(unknownRatio);
        }
        const x = checkSafeNumber(field(raw.aspectratio, 'x'), `${context}.aspectratio.x`, { min: 0.01, max: 100 });
        if (!x.ok) {
            return x;
        }
        const y = checkSafeNumber(field(raw.aspectratio, 'y'), `${context}.aspectratio.y`, { min: 0.01, max: 100 });
        if (!y.ok) {
            return y;
        }
        const z = checkSafeNumber(field(raw.aspectratio, 'z'), `${context}.aspectratio.z`, { min: 0.01, max: 100 });
        if (!z.ok) {
            return z;
        }
        result.aspectratio = { x: x.value, y: y.value, z: z.value };
    }
    if (own(raw, 'camera')) {
        const camera = normalizeCamera(raw.camera, `${context}.camera`);
        if (!camera.ok) {
            return camera;
        }
        if (camera.value) {
            result.camera = camera.value;
        }
    }
    if (own(raw, 'projection')) {
        if (!isPlainObject(raw.projection)) {
            return fail(`${context}.projection must be an object`);
        }
        const unknownProjection = rejectUnknownFields(raw.projection, new Set(['type']), `${context}.projection`);
        if (unknownProjection) {
            return fail(unknownProjection);
        }
        if (raw.projection.type !== 'perspective' && raw.projection.type !== 'orthographic') {
            return fail(`unsupported Plotly ${context}.projection.type`);
        }
        result.projection = raw.projection.type;
    }
    if (own(raw, 'dragmode')) {
        if (
            raw.dragmode !== 'orbit' &&
            raw.dragmode !== 'turntable' &&
            raw.dragmode !== 'zoom' &&
            raw.dragmode !== 'pan' &&
            raw.dragmode !== false
        ) {
            return fail(`unsupported Plotly ${context}.dragmode`);
        }
        result.dragmode = raw.dragmode;
    }
    if (own(raw, 'bgcolor')) {
        const color = normalizeColor(raw.bgcolor, `${context}.bgcolor`, ctx);
        if (!color.ok) {
            return color;
        }
        if (color.value) {
            result.bgcolor = color.value;
        }
    }
    if (own(raw, 'domain')) {
        if (!isPlainObject(raw.domain)) {
            return fail(`${context}.domain must be an object`);
        }
        const unknownDomain = rejectUnknownFields(raw.domain, new Set(['x', 'y']), `${context}.domain`);
        if (unknownDomain) {
            return fail(unknownDomain);
        }
        const domain: { x?: readonly [number, number]; y?: readonly [number, number] } = {};
        for (const key of ['x', 'y'] as const) {
            if (own(raw.domain, key)) {
                const pair = raw.domain[key];
                if (!Array.isArray(pair) || pair.length !== 2) {
                    return fail(`${context}.domain.${key} must contain two numbers`);
                }
                const a = checkSafeNumber(pair[0], `${context}.domain.${key}[0]`, { min: 0, max: 1 });
                const b = checkSafeNumber(pair[1], `${context}.domain.${key}[1]`, { min: 0, max: 1 });
                if (!a.ok) {
                    return a;
                }
                if (!b.ok) {
                    return b;
                }
                if (a.value >= b.value) {
                    return fail(`scene domain ${key} in ${context} must be ascending within [0, 1]`);
                }
                domain[key] = [a.value, b.value] as const;
            }
        }
        result.domain = domain;
    }
    return ok(result as unknown as NormalizedPlotlyScene);
}

function normalizeColorBar(raw: unknown, context: string, ctx: NormalizeContext): Result<NormalizedPlotlyColorBar | undefined> {
    if (raw === undefined) {
        return ok(undefined);
    }
    if (!isPlainObject(raw)) {
        return fail(`${context} must be an object`);
    }
    const allowed = new Set([
        'title',
        'tickfont',
        'thickness',
        'len',
        'x',
        'y',
        'orientation',
        'outlinewidth',
        'outlinecolor',
        'bgcolor',
        'bordercolor',
        'borderwidth',
        'ticks',
        'ticklen',
        'tickcolor',
        'tickformat',
        'showticklabels'
    ]);
    const unknown = rejectUnknownFields(raw, allowed, context);
    if (unknown) {
        return fail(unknown);
    }
    const result: Record<string, unknown> = {};
    if (own(raw, 'title')) {
        if (typeof raw.title === 'string') {
            const text = sanitizePlainText(raw.title, PLOTLY_LIMITS.maxLabelLength, ctx);
            if (text.length > 0) {
                result.title = { text };
            }
        } else if (isPlainObject(raw.title)) {
            const unknownTitle = rejectUnknownFields(raw.title, new Set(['text', 'font', 'side']), `${context}.title`);
            if (unknownTitle) {
                return fail(unknownTitle);
            }
            const textRaw = field(raw.title, 'text');
            const text = typeof textRaw === 'string' ? sanitizePlainText(textRaw, PLOTLY_LIMITS.maxLabelLength, ctx) : '';
            const title: { text: string; font?: NormalizedFont; side?: 'right' | 'top' | 'bottom' } = { text };
            if (own(raw.title, 'font')) {
                const font = normalizeFont(raw.title.font, `${context}.title.font`, ctx);
                if (!font.ok) {
                    return font;
                }
                if (font.value) {
                    title.font = font.value;
                }
            }
            if (own(raw.title, 'side')) {
                if (raw.title.side !== 'right' && raw.title.side !== 'top' && raw.title.side !== 'bottom') {
                    return fail(`unsupported ${context}.title.side`);
                }
                title.side = raw.title.side;
            }
            if (title.text.length > 0 || title.font || title.side) {
                result.title = title;
            }
        } else {
            return fail(`${context}.title must be a string or object`);
        }
    }
    if (own(raw, 'tickfont')) {
        const font = normalizeFont(raw.tickfont, `${context}.tickfont`, ctx);
        if (!font.ok) {
            return font;
        }
        if (font.value) {
            result.tickfont = font.value;
        }
    }
    for (const key of ['thickness', 'len', 'x', 'y', 'outlinewidth', 'borderwidth', 'ticklen'] as const) {
        if (own(raw, key)) {
            const bounds =
                key === 'thickness'
                    ? { min: 1, max: 300 }
                    : key === 'len'
                      ? { min: 0, max: 1 }
                      : key === 'x' || key === 'y'
                        ? { min: -2, max: 3 }
                        : key === 'ticklen'
                          ? { min: 0, max: 50 }
                          : { min: 0, max: 50 };
            const parsed = checkSafeNumber(raw[key], `${context}.${key}`, bounds);
            if (!parsed.ok) {
                return parsed;
            }
            result[key] = parsed.value;
        }
    }
    if (own(raw, 'orientation')) {
        if (raw.orientation !== 'h' && raw.orientation !== 'v') {
            return fail(`unsupported ${context}.orientation`);
        }
        result.orientation = raw.orientation;
    }
    for (const key of ['outlinecolor', 'bgcolor', 'bordercolor', 'tickcolor'] as const) {
        if (own(raw, key)) {
            const color = normalizeColor(raw[key], `${context}.${key}`, ctx);
            if (!color.ok) {
                return color;
            }
            if (color.value) {
                result[key] = color.value;
            }
        }
    }
    if (own(raw, 'ticks')) {
        if (typeof raw.ticks !== 'string' || !/^(|inside|outside)( (top|bottom|left|right))*$/.test(raw.ticks)) {
            return fail(`unsupported ${context}.ticks`);
        }
        result.ticks = raw.ticks;
    }
    if (own(raw, 'tickformat')) {
        const format = safeFormatString(raw.tickformat, `${context}.tickformat`);
        if (!format.ok) {
            return format;
        }
        if (format.value !== undefined) {
            result.tickformat = format.value;
        }
    }
    if (own(raw, 'showticklabels')) {
        if (typeof raw.showticklabels !== 'boolean') {
            return fail(`${context}.showticklabels must be a boolean`);
        }
        result.showticklabels = raw.showticklabels;
    }
    return ok(Object.keys(result).length > 0 ? (result as unknown as NormalizedPlotlyColorBar) : undefined);
}

function normalizeColorAxis(id: string, raw: unknown, ctx: NormalizeContext): Result<NormalizedPlotlyColorAxis> {
    const context = `layout.${id}`;
    if (!isPlainObject(raw)) {
        return fail(`Plotly ${context} must be an object`);
    }
    const allowed = new Set(['colorscale', 'autocolorscale', 'cmin', 'cmax', 'cmid', 'reversescale', 'showscale', 'colorbar']);
    const unknown = rejectUnknownFields(raw, allowed, context);
    if (unknown) {
        return fail(unknown);
    }
    const result: {
        id: string;
        colorscale?: NormalizedColorscale;
        autocolorscale?: boolean;
        cmin?: number;
        cmax?: number;
        cmid?: number;
        reversescale?: boolean;
        showscale?: boolean;
        colorbar?: NormalizedPlotlyColorBar;
    } = { id };
    if (own(raw, 'colorscale')) {
        const colorscale = normalizeColorscale(raw.colorscale, `${context}.colorscale`, ctx);
        if (!colorscale.ok) {
            return colorscale;
        }
        if (colorscale.value !== undefined) {
            result.colorscale = colorscale.value;
        }
    }
    for (const key of ['autocolorscale', 'reversescale', 'showscale'] as const) {
        if (own(raw, key)) {
            if (typeof raw[key] !== 'boolean') {
                return fail(`${context}.${key} must be a boolean`);
            }
            result[key] = raw[key];
        }
    }
    for (const key of ['cmin', 'cmax', 'cmid'] as const) {
        if (own(raw, key)) {
            const parsed = checkSafeNumber(raw[key], `${context}.${key}`);
            if (!parsed.ok) {
                return parsed;
            }
            result[key] = parsed.value;
        }
    }
    if (result.cmin !== undefined && result.cmax !== undefined && result.cmin >= result.cmax) {
        return fail(`invalid coloraxis range in ${context}: cmin must be less than cmax`);
    }
    if (own(raw, 'colorbar')) {
        const colorbar = normalizeColorBar(raw.colorbar, `${context}.colorbar`, ctx);
        if (!colorbar.ok) {
            return colorbar;
        }
        if (colorbar.value) {
            result.colorbar = colorbar.value;
        }
    }
    return ok(result as unknown as NormalizedPlotlyColorAxis);
}

function normalizeLegend(raw: unknown, ctx: NormalizeContext): Result<NormalizedPlotlyLegend | undefined> {
    if (raw === undefined) {
        return ok(undefined);
    }
    if (!isPlainObject(raw)) {
        return fail('Plotly layout.legend must be an object');
    }
    const allowed = new Set([
        'title',
        'font',
        'bgcolor',
        'bordercolor',
        'borderwidth',
        'orientation',
        'x',
        'y',
        'xanchor',
        'yanchor',
        'tracegroupgap',
        'itemsizing',
        'itemwidth',
        'valign'
    ]);
    const unknown = rejectUnknownFields(raw, allowed, 'layout.legend');
    if (unknown) {
        return fail(unknown);
    }
    const result: Record<string, unknown> = {};
    if (own(raw, 'title')) {
        if (typeof raw.title === 'string') {
            const text = sanitizePlainText(raw.title, PLOTLY_LIMITS.maxLabelLength, ctx);
            if (text.length > 0) {
                result.title = { text };
            }
        } else if (isPlainObject(raw.title)) {
            const unknownTitle = rejectUnknownFields(raw.title, new Set(['text', 'font', 'side']), 'layout.legend.title');
            if (unknownTitle) {
                return fail(unknownTitle);
            }
            const textRaw = field(raw.title, 'text');
            const title: { text: string; font?: NormalizedFont; side?: 'top' | 'left' | 'right' | 'bottom' } = {
                text: typeof textRaw === 'string' ? sanitizePlainText(textRaw, PLOTLY_LIMITS.maxLabelLength, ctx) : ''
            };
            if (own(raw.title, 'font')) {
                const font = normalizeFont(raw.title.font, 'layout.legend.title.font', ctx);
                if (!font.ok) {
                    return font;
                }
                if (font.value) {
                    title.font = font.value;
                }
            }
            if (own(raw.title, 'side')) {
                if (raw.title.side !== 'top' && raw.title.side !== 'left' && raw.title.side !== 'right' && raw.title.side !== 'bottom') {
                    return fail('unsupported layout.legend.title.side');
                }
                title.side = raw.title.side;
            }
            if (title.text.length > 0 || title.font || title.side) {
                result.title = title;
            }
        } else {
            return fail('layout.legend.title must be a string or object');
        }
    }
    if (own(raw, 'font')) {
        const font = normalizeFont(raw.font, 'layout.legend.font', ctx);
        if (!font.ok) {
            return font;
        }
        if (font.value) {
            result.font = font.value;
        }
    }
    for (const key of ['bgcolor', 'bordercolor'] as const) {
        if (own(raw, key)) {
            const color = normalizeColor(raw[key], `layout.legend.${key}`, ctx);
            if (!color.ok) {
                return color;
            }
            if (color.value) {
                result[key] = color.value;
            }
        }
    }
    for (const key of ['borderwidth', 'tracegroupgap', 'itemwidth'] as const) {
        if (own(raw, key)) {
            const parsed = checkSafeNumber(raw[key], `layout.legend.${key}`, { min: 0, max: 1_000 });
            if (!parsed.ok) {
                return parsed;
            }
            result[key] = parsed.value;
        }
    }
    for (const key of ['x', 'y'] as const) {
        if (own(raw, key)) {
            const parsed = checkSafeNumber(raw[key], `layout.legend.${key}`, { min: -2, max: 3 });
            if (!parsed.ok) {
                return parsed;
            }
            result[key] = parsed.value;
        }
    }
    if (own(raw, 'orientation')) {
        if (raw.orientation !== 'v' && raw.orientation !== 'h') {
            return fail('unsupported layout.legend.orientation');
        }
        result.orientation = raw.orientation;
    }
    if (own(raw, 'xanchor')) {
        if (raw.xanchor !== 'left' && raw.xanchor !== 'center' && raw.xanchor !== 'right' && raw.xanchor !== 'auto') {
            return fail('unsupported layout.legend.xanchor');
        }
        result.xanchor = raw.xanchor;
    }
    if (own(raw, 'yanchor')) {
        if (raw.yanchor !== 'top' && raw.yanchor !== 'middle' && raw.yanchor !== 'bottom' && raw.yanchor !== 'auto') {
            return fail('unsupported layout.legend.yanchor');
        }
        result.yanchor = raw.yanchor;
    }
    if (own(raw, 'itemsizing')) {
        if (raw.itemsizing !== 'constant' && raw.itemsizing !== 'trace') {
            return fail('unsupported layout.legend.itemsizing');
        }
        result.itemsizing = raw.itemsizing;
    }
    if (own(raw, 'valign')) {
        if (raw.valign !== 'top' && raw.valign !== 'middle' && raw.valign !== 'bottom') {
            return fail('unsupported layout.legend.valign');
        }
        result.valign = raw.valign;
    }
    return ok(Object.keys(result).length > 0 ? (result as unknown as NormalizedPlotlyLegend) : undefined);
}

function normalizeHoverLabel(
    raw: unknown,
    context: string,
    ctx: NormalizeContext,
    lenient = false
): Result<NormalizedHoverLabel | undefined> {
    if (raw === undefined) {
        return ok(undefined);
    }
    if (!isPlainObject(raw)) {
        return lenient ? ((ctx.flags.templateSanitized = true), ok(undefined)) : fail(`${context} must be an object`);
    }
    if (!lenient) {
        const unknown = rejectUnknownFields(raw, new Set(['bgcolor', 'bordercolor', 'font', 'align']), context);
        if (unknown) {
            return fail(unknown);
        }
    }
    const result: { bgcolor?: string; bordercolor?: string; font?: NormalizedFont; align?: 'left' | 'right' | 'auto' } = {};
    for (const key of ['bgcolor', 'bordercolor'] as const) {
        if (own(raw, key)) {
            const color = normalizeColor(raw[key], `${context}.${key}`, ctx, lenient);
            if (!color.ok) {
                return color;
            }
            if (color.value) {
                result[key] = color.value;
            }
        }
    }
    if (own(raw, 'font')) {
        const font = normalizeFont(raw.font, `${context}.font`, ctx, lenient);
        if (!font.ok) {
            return font;
        }
        if (font.value) {
            result.font = font.value;
        }
    }
    if (own(raw, 'align')) {
        if (raw.align === 'left' || raw.align === 'right' || raw.align === 'auto') {
            result.align = raw.align;
        } else if (!lenient) {
            return fail(`unsupported ${context}.align`);
        } else {
            ctx.flags.templateSanitized = true;
        }
    }
    return ok(Object.keys(result).length > 0 ? result : undefined);
}

function containsTemplateResource(value: unknown, depth = 0): boolean {
    if (depth > 16) {
        return false;
    }
    if (typeof value === 'string') {
        return /https?:\/\/|url\s*\(|@import|javascript:|data:image|<\s*script/i.test(value);
    }
    if (Array.isArray(value)) {
        return value.some((entry) => containsTemplateResource(entry, depth + 1));
    }
    if (isPlainObject(value)) {
        for (const key of Object.keys(value)) {
            if (key === 'images' || key === 'source' || key === 'href') {
                return true;
            }
            if (containsTemplateResource(value[key], depth + 1)) {
                return true;
            }
        }
    }
    return false;
}

function normalizeTemplateAxisStyle(raw: unknown, context: string, ctx: NormalizeContext): NormalizedTemplateAxisStyle | undefined {
    if (!isPlainObject(raw)) {
        return undefined;
    }
    const result: Record<string, unknown> = {};
    for (const key of ['gridcolor', 'linecolor', 'zerolinecolor', 'tickcolor'] as const) {
        if (own(raw, key)) {
            const color = normalizeColor(raw[key], `${context}.${key}`, ctx, true);
            if (color.ok && color.value) {
                result[key] = color.value;
            }
        }
    }
    for (const key of ['showgrid', 'showline', 'zeroline'] as const) {
        if (own(raw, key) && typeof raw[key] === 'boolean') {
            result[key] = raw[key];
        }
    }
    for (const key of ['gridwidth', 'linewidth', 'zerolinewidth', 'tickwidth'] as const) {
        if (own(raw, key)) {
            const width = checkSafeNumber(raw[key], `${context}.${key}`, { min: 0, max: 100 });
            if (width.ok) {
                result[key] = width.value;
            }
        }
    }
    if (own(raw, 'ticks') && typeof raw.ticks === 'string' && /^(|inside|outside)( (top|bottom|left|right))*$/.test(raw.ticks)) {
        result.ticks = raw.ticks;
    }
    return Object.keys(result).length > 0 ? (result as unknown as NormalizedTemplateAxisStyle) : undefined;
}

function normalizeTemplate(raw: unknown, ctx: NormalizeContext): Result<NormalizedPlotlyTemplate | undefined> {
    if (raw === undefined) {
        return ok(undefined);
    }
    if (typeof raw === 'string') {
        const name = raw.trim().toLowerCase();
        if (name === 'none') {
            return ok(undefined);
        }
        if (name === 'plotly_white' || name === 'plotly_dark' || name === 'plotly') {
            return ok(name as NormalizedPlotlyTemplate);
        }
        return fail(`unsupported Plotly template "${raw.slice(0, 60)}"; external template URLs are not supported`);
    }
    if (!isPlainObject(raw)) {
        return fail('Plotly layout.template must be a template name or object');
    }
    const unknownTop = rejectUnknownFields(raw, new Set(['data', 'layout']), 'layout.template');
    if (unknownTop) {
        return fail(unknownTop);
    }
    if (containsTemplateResource(raw)) {
        ctx.flags.templateSanitized = true;
    }
    const rawLayout = field(raw, 'layout');
    if (rawLayout === undefined) {
        return ok({ layout: {} });
    }
    if (!isPlainObject(rawLayout)) {
        return fail('Plotly layout.template.layout must be an object');
    }
    const layout: {
        colorway?: readonly string[];
        font?: NormalizedFont;
        paper_bgcolor?: string;
        plot_bgcolor?: string;
        hoverlabel?: NormalizedHoverLabel;
        xaxis?: NormalizedTemplateAxisStyle;
        yaxis?: NormalizedTemplateAxisStyle;
        scene?: { xaxis?: NormalizedTemplateAxisStyle; yaxis?: NormalizedTemplateAxisStyle; zaxis?: NormalizedTemplateAxisStyle };
    } = {};
    if (own(rawLayout, 'colorway')) {
        if (Array.isArray(rawLayout.colorway) && rawLayout.colorway.length > 0 && rawLayout.colorway.length <= PLOTLY_LIMITS.maxColorway) {
            const colors: string[] = [];
            let valid = true;
            for (const entry of rawLayout.colorway) {
                if (!isValidColorValue(entry)) {
                    valid = false;
                    break;
                }
                colors.push(entry.trim());
            }
            if (valid) {
                layout.colorway = colors;
            } else {
                ctx.flags.templateSanitized = true;
            }
        } else {
            ctx.flags.templateSanitized = true;
        }
    }
    if (own(rawLayout, 'font')) {
        const font = normalizeFont(rawLayout.font, 'layout.template.layout.font', ctx, true);
        if (font.ok && font.value) {
            layout.font = font.value;
        }
    }
    for (const key of ['paper_bgcolor', 'plot_bgcolor'] as const) {
        if (own(rawLayout, key)) {
            const color = normalizeColor(rawLayout[key], `layout.template.layout.${key}`, ctx, true);
            if (color.ok && color.value) {
                layout[key] = color.value;
            }
        }
    }
    if (own(rawLayout, 'hoverlabel')) {
        const hover = normalizeHoverLabel(rawLayout.hoverlabel, 'layout.template.layout.hoverlabel', ctx, true);
        if (hover.ok && hover.value) {
            layout.hoverlabel = hover.value;
        }
    }
    for (const key of ['xaxis', 'yaxis'] as const) {
        if (own(rawLayout, key)) {
            const style = normalizeTemplateAxisStyle(rawLayout[key], `layout.template.layout.${key}`, ctx);
            if (style) {
                layout[key] = style;
            }
        }
    }
    if (own(rawLayout, 'scene') && isPlainObject(rawLayout.scene)) {
        const scene: { xaxis?: NormalizedTemplateAxisStyle; yaxis?: NormalizedTemplateAxisStyle; zaxis?: NormalizedTemplateAxisStyle } = {};
        for (const key of ['xaxis', 'yaxis', 'zaxis'] as const) {
            if (own(rawLayout.scene, key)) {
                const style = normalizeTemplateAxisStyle(rawLayout.scene[key], `layout.template.layout.scene.${key}`, ctx);
                if (style) {
                    scene[key] = style;
                }
            }
        }
        if (Object.keys(scene).length > 0) {
            layout.scene = scene;
        }
    }
    return ok({ layout });
}

const LAYOUT_FIELDS = new Set([
    'title',
    'font',
    'width',
    'height',
    'autosize',
    'showlegend',
    'legend',
    'margin',
    'hovermode',
    'hoverlabel',
    'barmode',
    'barnorm',
    'bargap',
    'bargroupgap',
    'colorway',
    'plot_bgcolor',
    'paper_bgcolor',
    'separators',
    'dragmode',
    'annotations',
    'shapes',
    'template'
]);

function normalizeAnnotations(raw: unknown, ctx: NormalizeContext): Result<NormalizedPlotlyAnnotation[]> {
    if (raw === undefined) {
        return ok([]);
    }
    if (!Array.isArray(raw)) {
        return fail('Plotly layout.annotations must be an array');
    }
    if (raw.length > PLOTLY_LIMITS.maxAnnotations) {
        return fail('Plotly layout has too many annotations');
    }
    const annotations: NormalizedPlotlyAnnotation[] = [];
    for (const entry of raw) {
        if (!isPlainObject(entry)) {
            return fail('Plotly annotation must be an object');
        }
        const allowed = new Set([
            'text',
            'font',
            'showarrow',
            'x',
            'y',
            'xref',
            'yref',
            'xanchor',
            'yanchor',
            'textangle',
            'align',
            'valign',
            'arrowcolor',
            'arrowwidth',
            'arrowhead',
            'ax',
            'ay',
            'bgcolor',
            'bordercolor',
            'borderwidth',
            'borderpad',
            'opacity'
        ]);
        const unknown = rejectUnknownFields(entry, allowed, 'layout.annotation');
        if (unknown) {
            return fail(unknown);
        }
        const textRaw = field(entry, 'text');
        if (textRaw !== undefined && typeof textRaw !== 'string') {
            return fail('Plotly annotation text must be a string');
        }
        const annotation: Record<string, unknown> = {
            text: typeof textRaw === 'string' ? sanitizePlainText(textRaw, PLOTLY_LIMITS.maxLabelLength, ctx) : ''
        };
        if (own(entry, 'font')) {
            const font = normalizeFont(entry.font, 'layout.annotation.font', ctx);
            if (!font.ok) {
                return font;
            }
            if (font.value) {
                annotation.font = font.value;
            }
        }
        if (own(entry, 'showarrow')) {
            if (typeof entry.showarrow !== 'boolean') {
                return fail('Plotly annotation showarrow must be a boolean');
            }
            annotation.showarrow = entry.showarrow;
        }
        for (const key of ['x', 'y'] as const) {
            if (own(entry, key)) {
                const value = entry[key];
                if (typeof value === 'number') {
                    const parsed = checkSafeNumber(value, `layout.annotation.${key}`, { min: -1e9, max: 1e9 });
                    if (!parsed.ok) {
                        return parsed;
                    }
                    annotation[key] = parsed.value;
                } else if (isDateString(value)) {
                    annotation[key] = value;
                } else {
                    return fail(`unsupported Plotly annotation ${key} coordinate`);
                }
            }
        }
        for (const key of ['xref', 'yref'] as const) {
            if (own(entry, key)) {
                if (typeof entry[key] !== 'string') {
                    return fail(`Plotly annotation ${key} must be a string`);
                }
                const ref = entry[key] as string;
                if (ref !== 'paper' && ref !== 'container' && !AXIS_ID_RE.test(ref)) {
                    return fail(`unsupported Plotly annotation ${key} "${ref}"`);
                }
                annotation[key] = ref;
            }
        }
        if (own(entry, 'xanchor')) {
            if (entry.xanchor !== 'auto' && entry.xanchor !== 'left' && entry.xanchor !== 'center' && entry.xanchor !== 'right') {
                return fail('unsupported Plotly annotation xanchor');
            }
            annotation.xanchor = entry.xanchor;
        }
        if (own(entry, 'yanchor')) {
            if (entry.yanchor !== 'auto' && entry.yanchor !== 'top' && entry.yanchor !== 'middle' && entry.yanchor !== 'bottom') {
                return fail('unsupported Plotly annotation yanchor');
            }
            annotation.yanchor = entry.yanchor;
        }
        if (own(entry, 'textangle')) {
            const parsed = checkSafeNumber(entry.textangle, 'layout.annotation.textangle', { min: -360, max: 360 });
            if (!parsed.ok) {
                return parsed;
            }
            annotation.textangle = parsed.value;
        }
        for (const key of ['align', 'valign'] as const) {
            if (own(entry, key)) {
                const valid =
                    key === 'align'
                        ? entry[key] === 'left' || entry[key] === 'center' || entry[key] === 'right'
                        : entry[key] === 'top' || entry[key] === 'middle' || entry[key] === 'bottom';
                if (!valid) {
                    return fail(`unsupported Plotly annotation ${key}`);
                }
                annotation[key] = entry[key];
            }
        }
        for (const key of ['arrowcolor', 'bgcolor', 'bordercolor'] as const) {
            if (own(entry, key)) {
                const color = normalizeColor(entry[key], `layout.annotation.${key}`, ctx);
                if (!color.ok) {
                    return color;
                }
                if (color.value) {
                    annotation[key] = color.value;
                }
            }
        }
        for (const key of ['arrowwidth', 'borderwidth', 'borderpad'] as const) {
            if (own(entry, key)) {
                const parsed = checkSafeNumber(entry[key], `layout.annotation.${key}`, { min: 0, max: 100 });
                if (!parsed.ok) {
                    return parsed;
                }
                annotation[key] = parsed.value;
            }
        }
        if (own(entry, 'arrowhead')) {
            const parsed = checkSafeNumber(entry.arrowhead, 'layout.annotation.arrowhead', { min: 0, max: 10 });
            if (!parsed.ok) {
                return parsed;
            }
            if (!Number.isInteger(parsed.value)) {
                return fail('Plotly annotation arrowhead must be an integer');
            }
            annotation.arrowhead = parsed.value;
        }
        for (const key of ['ax', 'ay'] as const) {
            if (own(entry, key)) {
                const parsed = checkSafeNumber(entry[key], `layout.annotation.${key}`, { min: -1e6, max: 1e6 });
                if (!parsed.ok) {
                    return parsed;
                }
                annotation[key] = parsed.value;
            }
        }
        if (own(entry, 'opacity')) {
            const parsed = checkSafeNumber(entry.opacity, 'layout.annotation.opacity', { min: 0, max: 1 });
            if (!parsed.ok) {
                return parsed;
            }
            annotation.opacity = parsed.value;
        }
        annotations.push(annotation as unknown as NormalizedPlotlyAnnotation);
    }
    return ok(annotations);
}

function normalizeShapes(raw: unknown, ctx: NormalizeContext): Result<NormalizedPlotlyShape[]> {
    if (raw === undefined) {
        return ok([]);
    }
    if (!Array.isArray(raw)) {
        return fail('Plotly layout.shapes must be an array');
    }
    if (raw.length > PLOTLY_LIMITS.maxShapes) {
        return fail('Plotly layout has too many shapes');
    }
    const shapes: NormalizedPlotlyShape[] = [];
    for (const entry of raw) {
        if (!isPlainObject(entry)) {
            return fail('Plotly shape must be an object');
        }
        if (own(entry, 'image') || entry.type === 'image') {
            return fail('Plotly image shapes are not supported');
        }
        const allowed = new Set(['type', 'x0', 'y0', 'x1', 'y1', 'xref', 'yref', 'line', 'fillcolor', 'opacity', 'layer', 'visible']);
        const unknown = rejectUnknownFields(entry, allowed, 'layout.shape');
        if (unknown) {
            return fail(unknown);
        }
        const type = field(entry, 'type');
        if (type !== 'rect' && type !== 'line' && type !== 'circle') {
            return fail(`unsupported Plotly shape type "${String(type)}"`);
        }
        const shape: Record<string, unknown> = { type };
        for (const key of ['x0', 'y0', 'x1', 'y1'] as const) {
            if (own(entry, key)) {
                const value = entry[key];
                if (typeof value === 'number') {
                    const parsed = checkSafeNumber(value, `layout.shape.${key}`, { min: -1e9, max: 1e9 });
                    if (!parsed.ok) {
                        return parsed;
                    }
                    shape[key] = parsed.value;
                } else if (isDateString(value)) {
                    shape[key] = value;
                } else {
                    return fail(`unsupported Plotly shape ${key} coordinate`);
                }
            }
        }
        for (const key of ['xref', 'yref'] as const) {
            if (own(entry, key)) {
                if (typeof entry[key] !== 'string') {
                    return fail(`Plotly shape ${key} must be a string`);
                }
                const ref = entry[key] as string;
                if (ref !== 'paper' && !AXIS_ID_RE.test(ref)) {
                    return fail(`unsupported Plotly shape ${key} "${ref}"`);
                }
                shape[key] = ref;
            }
        }
        if (own(entry, 'line')) {
            if (!isPlainObject(entry.line)) {
                return fail('Plotly shape line must be an object');
            }
            const unknownLine = rejectUnknownFields(entry.line, new Set(['color', 'width', 'dash']), 'layout.shape.line');
            if (unknownLine) {
                return fail(unknownLine);
            }
            const line: { color?: string; width?: number; dash?: string } = {};
            if (own(entry.line, 'color')) {
                const color = normalizeColor(entry.line.color, 'layout.shape.line.color', ctx);
                if (!color.ok) {
                    return color;
                }
                if (color.value) {
                    line.color = color.value;
                }
            }
            if (own(entry.line, 'width')) {
                const width = checkSafeNumber(entry.line.width, 'layout.shape.line.width', { min: 0, max: 100 });
                if (!width.ok) {
                    return width;
                }
                line.width = width.value;
            }
            if (own(entry.line, 'dash')) {
                if (!['solid', 'dot', 'dash', 'longdash', 'dashdot', 'longdashdot'].includes(String(entry.line.dash))) {
                    return fail('unsupported Plotly shape line dash');
                }
                line.dash = entry.line.dash as string;
            }
            if (Object.keys(line).length > 0) {
                shape.line = line;
            }
        }
        if (own(entry, 'fillcolor')) {
            const color = normalizeColor(entry.fillcolor, 'layout.shape.fillcolor', ctx);
            if (!color.ok) {
                return color;
            }
            if (color.value) {
                shape.fillcolor = color.value;
            }
        }
        if (own(entry, 'opacity')) {
            const parsed = checkSafeNumber(entry.opacity, 'layout.shape.opacity', { min: 0, max: 1 });
            if (!parsed.ok) {
                return parsed;
            }
            shape.opacity = parsed.value;
        }
        if (own(entry, 'layer')) {
            if (entry.layer !== 'below' && entry.layer !== 'above') {
                return fail('unsupported Plotly shape layer');
            }
            shape.layer = entry.layer;
        }
        if (own(entry, 'visible')) {
            if (typeof entry.visible !== 'boolean') {
                return fail('Plotly shape visible must be a boolean');
            }
            shape.visible = entry.visible;
        }
        shapes.push(shape as unknown as NormalizedPlotlyShape);
    }
    return ok(shapes);
}

interface LayoutResult {
    readonly layout: NormalizedPlotlyLayout;
    readonly axisIds: ReadonlySet<string>;
    readonly sceneIds: ReadonlySet<string>;
    readonly colorAxisIds: ReadonlySet<string>;
}

function layoutAxisKey(id: string): string {
    return id === 'x' || id === 'y' ? `${id}axis` : `${id[0]}axis${id.slice(1)}`;
}

function normalizeLayout(rawInput: unknown, ctx: NormalizeContext): Result<LayoutResult> {
    const raw: Record<string, unknown> = rawInput === undefined ? {} : isPlainObject(rawInput) ? rawInput : {};
    if (rawInput !== undefined && !isPlainObject(rawInput)) {
        return fail('Plotly layout must be an object');
    }
    const axes = new Map<string, NormalizedPlotlyAxis>();
    const scenes = new Map<string, NormalizedPlotlyScene>();
    const coloraxes = new Map<string, NormalizedPlotlyColorAxis>();
    const axisKeys: string[] = [];
    const sceneKeys: string[] = [];
    const colorAxisKeys: string[] = [];
    for (const key of Object.keys(raw)) {
        if (LAYOUT_FIELDS.has(key)) {
            continue;
        }
        const axisMatch = /^([xy])axis((?:[2-9]|[1-9][0-9]))?$/.exec(key);
        if (axisMatch) {
            axisKeys.push(key);
            continue;
        }
        const sceneMatch = /^scene((?:[2-9]|[1-9][0-9]))?$/.exec(key);
        if (sceneMatch) {
            sceneKeys.push(key);
            continue;
        }
        const colorMatch = /^coloraxis((?:[2-9]|[1-9][0-9]))?$/.exec(key);
        if (colorMatch) {
            colorAxisKeys.push(key);
            continue;
        }
        if (key === 'updatemenus' || key === 'sliders' || key === 'buttons') {
            return fail(`Plotly layout.${key} playback controls are not supported; host controls own playback`);
        }
        if (key === 'images') {
            return fail('Plotly layout.images are not supported');
        }
        if (key === 'geo' || key === 'mapbox' || key === 'map' || key === 'polar' || key === 'ternary') {
            return fail(`Plotly layout.${key} map layers and non-cartesian domains are not supported`);
        }
        if (key === 'transforms') {
            return fail('Plotly layout.transforms are not supported');
        }
        return fail(`unsupported Plotly layout field "${key}"`);
    }
    if (axisKeys.length > PLOTLY_LIMITS.maxAxes) {
        return fail('Plotly layout has too many axes');
    }
    if (sceneKeys.length > PLOTLY_LIMITS.maxScenes) {
        return fail('Plotly layout has too many 3D scenes');
    }
    if (colorAxisKeys.length > PLOTLY_LIMITS.maxColorAxes) {
        return fail('Plotly layout has too many color axes');
    }
    for (const key of axisKeys) {
        const match = /^([xy])axis((?:[2-9]|[1-9][0-9]))?$/.exec(key)!;
        const id = `${match[1]}${match[2] ?? ''}`;
        const axis = normalizeAxis(id, raw[key], ctx, false);
        if (!axis.ok) {
            return axis;
        }
        axes.set(id, axis.value);
    }
    for (const key of sceneKeys) {
        const match = /^scene((?:[2-9]|[1-9][0-9]))?$/.exec(key)!;
        const id = `scene${match[1] ?? ''}`;
        const scene = normalizeScene(id, raw[key], ctx);
        if (!scene.ok) {
            return scene;
        }
        scenes.set(id, scene.value);
    }
    for (const key of colorAxisKeys) {
        const coloraxis = normalizeColorAxis(key, raw[key], ctx);
        if (!coloraxis.ok) {
            return coloraxis;
        }
        coloraxes.set(key, coloraxis.value);
    }
    // Primary axes are implicit when referenced; include them for a coherent model.
    const needsPrimaryAxes = axes.size > 0 || own(raw, 'annotations') || own(raw, 'shapes');
    if (needsPrimaryAxes) {
        if (!axes.has('x')) {
            axes.set('x', { id: 'x' });
        }
        if (!axes.has('y')) {
            axes.set('y', { id: 'y' });
        }
    }
    const domainError = validateAxisDomains(axes);
    if (domainError) {
        return fail(domainError);
    }
    const layoutResult: {
        title?: NormalizedPlotlyTitle;
        font?: NormalizedFont;
        width?: number;
        height?: number;
        autosize?: boolean;
        showlegend?: boolean;
        legend?: NormalizedPlotlyLegend;
        margin?: { t?: number; r?: number; b?: number; l?: number; pad?: number; autoexpand?: boolean };
        hovermode?: 'x' | 'y' | 'closest' | 'x unified' | 'y unified' | false;
        hoverlabel?: NormalizedHoverLabel;
        barmode?: 'stack' | 'group' | 'overlay' | 'relative';
        barnorm?: 'fraction' | 'percent';
        bargap?: number;
        bargroupgap?: number;
        colorway?: readonly string[];
        plot_bgcolor?: string;
        paper_bgcolor?: string;
        separators?: string;
        dragmode?: 'zoom' | 'pan' | 'orbit' | 'turntable' | false;
        axes: Record<string, NormalizedPlotlyAxis>;
        scenes: Record<string, NormalizedPlotlyScene>;
        coloraxes: Record<string, NormalizedPlotlyColorAxis>;
        annotations: NormalizedPlotlyAnnotation[];
        shapes: NormalizedPlotlyShape[];
        template?: NormalizedPlotlyTemplate;
    } = {
        axes: Object.fromEntries(axes),
        scenes: Object.fromEntries(scenes),
        coloraxes: Object.fromEntries(coloraxes),
        annotations: [],
        shapes: []
    };
    if (own(raw, 'title')) {
        const title = normalizeTitle(raw.title, 'layout.title', ctx);
        if (!title.ok) {
            return title;
        }
        if (title.value) {
            layoutResult.title = title.value;
        }
    }
    if (own(raw, 'font')) {
        const font = normalizeFont(raw.font, 'layout.font', ctx);
        if (!font.ok) {
            return font;
        }
        if (font.value) {
            layoutResult.font = font.value;
        }
    }
    for (const key of ['width', 'height'] as const) {
        if (own(raw, key)) {
            const parsed = checkSafeNumber(raw[key], `layout.${key}`, { min: 1, max: 4_096 });
            if (!parsed.ok) {
                return parsed;
            }
            layoutResult[key] = parsed.value;
        }
    }
    for (const key of ['autosize', 'showlegend'] as const) {
        if (own(raw, key)) {
            if (typeof raw[key] !== 'boolean') {
                return fail(`Plotly layout.${key} must be a boolean`);
            }
            layoutResult[key] = raw[key];
        }
    }
    if (own(raw, 'legend')) {
        const legend = normalizeLegend(raw.legend, ctx);
        if (!legend.ok) {
            return legend;
        }
        if (legend.value) {
            layoutResult.legend = legend.value;
        }
    }
    if (own(raw, 'margin')) {
        if (!isPlainObject(raw.margin)) {
            return fail('Plotly layout.margin must be an object');
        }
        const unknownMargin = rejectUnknownFields(raw.margin, new Set(['t', 'r', 'b', 'l', 'pad', 'autoexpand']), 'layout.margin');
        if (unknownMargin) {
            return fail(unknownMargin);
        }
        const margin: { t?: number; r?: number; b?: number; l?: number; pad?: number; autoexpand?: boolean } = {};
        for (const key of ['t', 'r', 'b', 'l', 'pad'] as const) {
            if (own(raw.margin, key)) {
                const parsed = checkSafeNumber(raw.margin[key], `layout.margin.${key}`, { min: 0, max: 1_000 });
                if (!parsed.ok) {
                    return parsed;
                }
                margin[key] = parsed.value;
            }
        }
        if (own(raw.margin, 'autoexpand')) {
            if (typeof raw.margin.autoexpand !== 'boolean') {
                return fail('Plotly layout.margin.autoexpand must be a boolean');
            }
            margin.autoexpand = raw.margin.autoexpand;
        }
        layoutResult.margin = margin;
    }
    if (own(raw, 'hovermode')) {
        if (raw.hovermode === false) {
            layoutResult.hovermode = false;
        } else if (
            raw.hovermode === 'x' ||
            raw.hovermode === 'y' ||
            raw.hovermode === 'closest' ||
            raw.hovermode === 'x unified' ||
            raw.hovermode === 'y unified'
        ) {
            layoutResult.hovermode = raw.hovermode;
        } else {
            return fail('unsupported Plotly layout.hovermode');
        }
    }
    if (own(raw, 'hoverlabel')) {
        const hover = normalizeHoverLabel(raw.hoverlabel, 'layout.hoverlabel', ctx);
        if (!hover.ok) {
            return hover;
        }
        if (hover.value) {
            layoutResult.hoverlabel = hover.value;
        }
    }
    if (own(raw, 'barmode')) {
        if (raw.barmode !== 'stack' && raw.barmode !== 'group' && raw.barmode !== 'overlay' && raw.barmode !== 'relative') {
            return fail('unsupported Plotly layout.barmode');
        }
        layoutResult.barmode = raw.barmode;
    }
    if (own(raw, 'barnorm')) {
        if (raw.barnorm === 'fraction' || raw.barnorm === 'percent') {
            layoutResult.barnorm = raw.barnorm;
        } else if (raw.barnorm === '' || raw.barnorm === undefined) {
            // default
        } else {
            return fail('unsupported Plotly layout.barnorm');
        }
    }
    for (const key of ['bargap', 'bargroupgap'] as const) {
        if (own(raw, key)) {
            const parsed = checkSafeNumber(raw[key], `layout.${key}`, { min: 0, max: 1 });
            if (!parsed.ok) {
                return parsed;
            }
            layoutResult[key] = parsed.value;
        }
    }
    if (own(raw, 'colorway')) {
        if (!Array.isArray(raw.colorway) || raw.colorway.length > PLOTLY_LIMITS.maxColorway) {
            return fail('Plotly layout.colorway must be a bounded color array');
        }
        const colorway: string[] = [];
        for (const entry of raw.colorway) {
            if (!isValidColorValue(entry)) {
                return fail('unsupported color in Plotly layout.colorway');
            }
            colorway.push(entry.trim());
        }
        layoutResult.colorway = colorway;
    }
    for (const key of ['plot_bgcolor', 'paper_bgcolor'] as const) {
        if (own(raw, key)) {
            const color = normalizeColor(raw[key], `layout.${key}`, ctx);
            if (!color.ok) {
                return color;
            }
            if (color.value) {
                layoutResult[key] = color.value;
            }
        }
    }
    if (own(raw, 'separators')) {
        if (typeof raw.separators !== 'string' || !/^[.,]{2}$/.test(raw.separators)) {
            return fail('unsupported Plotly layout.separators');
        }
        layoutResult.separators = raw.separators;
    }
    if (own(raw, 'dragmode')) {
        if (
            raw.dragmode !== 'zoom' &&
            raw.dragmode !== 'pan' &&
            raw.dragmode !== 'orbit' &&
            raw.dragmode !== 'turntable' &&
            raw.dragmode !== false
        ) {
            return fail('unsupported Plotly layout.dragmode');
        }
        layoutResult.dragmode = raw.dragmode;
    }
    const annotations = normalizeAnnotations(raw.annotations, ctx);
    if (!annotations.ok) {
        return annotations;
    }
    layoutResult.annotations = annotations.value;
    const shapes = normalizeShapes(raw.shapes, ctx);
    if (!shapes.ok) {
        return shapes;
    }
    layoutResult.shapes = shapes.value;
    if (own(raw, 'template')) {
        const template = normalizeTemplate(raw.template, ctx);
        if (!template.ok) {
            return template;
        }
        if (template.value !== undefined) {
            layoutResult.template = template.value;
        }
    }
    const axisIds = new Set(axes.keys());
    const sceneIds = new Set(scenes.keys());
    const colorAxisIds = new Set(coloraxes.keys());
    return ok({ layout: layoutResult as unknown as NormalizedPlotlyLayout, axisIds, sceneIds, colorAxisIds });
}

function validateAnnotationAndShapeRefs(layout: NormalizedPlotlyLayout, axisIds: ReadonlySet<string>): string | undefined {
    const axisExists = (ref: string): boolean => ref === 'x' || ref === 'y' || axisIds.has(ref);
    for (const annotation of layout.annotations) {
        for (const key of ['xref', 'yref'] as const) {
            const ref = annotation[key];
            if (ref !== undefined && ref !== 'paper' && ref !== 'container') {
                if (!AXIS_ID_RE.test(ref) || !axisExists(ref)) {
                    return `annotation ${key} references unknown axis "${ref}"`;
                }
            }
        }
    }
    for (const shape of layout.shapes) {
        for (const key of ['xref', 'yref'] as const) {
            const ref = shape[key];
            if (ref !== undefined && ref !== 'paper') {
                if (!AXIS_ID_RE.test(ref) || !axisExists(ref)) {
                    return `shape ${key} references unknown axis "${ref}"`;
                }
            }
        }
    }
    return undefined;
}

// ---------------------------------------------------------------------------
// Traces
// ---------------------------------------------------------------------------

const SCATTER_MODE_TOKENS = ['lines', 'markers', 'text'] as const;
const SYMBOL_NAMES = new Set([
    'circle',
    'circle-open',
    'circle-dot',
    'circle-open-dot',
    'square',
    'square-open',
    'square-dot',
    'square-open-dot',
    'diamond',
    'diamond-open',
    'diamond-dot',
    'diamond-open-dot',
    'cross',
    'cross-open',
    'cross-dot',
    'cross-open-dot',
    'x',
    'x-open',
    'x-dot',
    'x-open-dot',
    'triangle-up',
    'triangle-up-open',
    'triangle-up-dot',
    'triangle-up-open-dot',
    'triangle-down',
    'triangle-down-open',
    'triangle-down-dot',
    'triangle-down-open-dot',
    'triangle-left',
    'triangle-left-open',
    'triangle-left-dot',
    'triangle-left-open-dot',
    'triangle-right',
    'triangle-right-open',
    'triangle-right-dot',
    'triangle-right-open-dot',
    'star',
    'star-open',
    'star-dot',
    'star-open-dot',
    'hexagon',
    'hexagon-open',
    'hexagon-dot',
    'hexagon-open-dot',
    'pentagon',
    'pentagon-open',
    'pentagon-dot',
    'pentagon-open-dot',
    'asterisk',
    'asterisk-open',
    'asterisk-dot',
    'asterisk-open-dot',
    'bowtie',
    'bowtie-open',
    'bowtie-dot',
    'bowtie-open-dot',
    'hourglass',
    'hourglass-open',
    'hourglass-dot',
    'hourglass-open-dot'
]);
const PATTERN_SHAPE_RE = /^[\\/x\-|+.]{0,2}$/;
const DASH_VALUES = new Set(['solid', 'dot', 'dash', 'longdash', 'dashdot', 'longdashdot']);
const SHAPE_VALUES = new Set(['linear', 'spline', 'hv', 'vh', 'hvh', 'vhv']);
const TEXTPOSITION_VALUES = new Set([
    'top left',
    'top center',
    'top right',
    'middle left',
    'middle center',
    'middle right',
    'bottom left',
    'bottom center',
    'bottom right',
    'none',
    'auto'
]);

function parseMode(raw: unknown, context: string): Result<string | undefined> {
    if (raw === undefined) {
        return ok(undefined);
    }
    if (typeof raw !== 'string' || raw.length === 0) {
        return fail(`unsupported Plotly ${context} mode`);
    }
    const tokens = raw.split('+');
    const seen = new Set<string>();
    for (const token of tokens) {
        if (!(SCATTER_MODE_TOKENS as readonly string[]).includes(token) || seen.has(token)) {
            return fail(`unsupported Plotly ${context} mode "${raw.slice(0, 40)}"`);
        }
        seen.add(token);
    }
    return ok(SCATTER_MODE_TOKENS.filter((token) => seen.has(token)).join('+'));
}

function normalizeMarkerSymbol(raw: unknown, context: string): Result<string | number> {
    if (typeof raw === 'number') {
        if (!Number.isFinite(raw) || !Number.isInteger(raw) || raw < 0 || raw > 300) {
            return fail(`unsupported marker symbol in ${context}`);
        }
        return ok(raw);
    }
    if (typeof raw === 'string' && SYMBOL_NAMES.has(raw)) {
        return ok(raw);
    }
    return fail(`unsupported marker symbol in ${context}`);
}

function normalizeMarker(
    raw: unknown,
    context: string,
    ctx: NormalizeContext,
    sampleLength?: number
): Result<NormalizedMarker | undefined> {
    if (raw === undefined) {
        return ok(undefined);
    }
    if (!isPlainObject(raw)) {
        return fail(`Plotly ${context} must be an object`);
    }
    const allowed = new Set([
        'color',
        'size',
        'symbol',
        'opacity',
        'line',
        'sizemode',
        'sizeref',
        'sizemin',
        'angle',
        'pattern',
        'coloraxis',
        'colorscale',
        'cmin',
        'cmax',
        'cmid',
        'reversescale',
        'autocolorscale',
        'showscale',
        'colorbar'
    ]);
    const unknown = rejectUnknownFields(raw, allowed, context);
    if (unknown) {
        return fail(unknown);
    }
    const result: Record<string, unknown> = {};
    if (own(raw, 'color')) {
        const rawColor = raw.color;
        if (typeof rawColor === 'string' || typeof rawColor === 'number') {
            if (typeof rawColor === 'string') {
                const color = normalizeColor(rawColor, `${context}.color`, ctx);
                if (!color.ok) {
                    return color;
                }
                if (color.value) {
                    result.color = color.value;
                }
            } else {
                return fail(`marker color in ${context} must be a color string or an array`);
            }
        } else if (Array.isArray(rawColor) || isTypedArrayObject(rawColor)) {
            if (isTypedArrayObject(rawColor)) {
                const numeric = readNumericArray(rawColor, `${context}.color`, ctx);
                if (!numeric.ok) {
                    return numeric;
                }
                if (sampleLength !== undefined && numeric.value.length !== sampleLength) {
                    return fail(`marker color array length does not match samples in ${context}`);
                }
                result.color = numeric.value;
            } else {
                const first = rawColor[0];
                if (typeof first === 'string') {
                    const colors: string[] = [];
                    for (const entry of rawColor) {
                        if (!isValidColorValue(entry)) {
                            return fail(`unsupported marker color in ${context}.color`);
                        }
                        colors.push(entry.trim());
                    }
                    if (sampleLength !== undefined && colors.length !== sampleLength) {
                        return fail(`marker color array length does not match samples in ${context}`);
                    }
                    result.color = colors;
                } else {
                    const numeric = readNumericArray(rawColor, `${context}.color`, ctx);
                    if (!numeric.ok) {
                        return numeric;
                    }
                    if (numeric.value.some((entry) => entry === null)) {
                        return fail(`marker color array must not contain missing values in ${context}`);
                    }
                    if (sampleLength !== undefined && numeric.value.length !== sampleLength) {
                        return fail(`marker color array length does not match samples in ${context}`);
                    }
                    result.color = numeric.value.map((entry) => entry as number);
                }
            }
        } else {
            return fail(`unsupported marker color in ${context}`);
        }
    }
    if (own(raw, 'size')) {
        if (typeof raw.size === 'number') {
            const size = checkSafeNumber(raw.size, `${context}.size`, { min: 0, max: 1_000 });
            if (!size.ok) {
                return size;
            }
            result.size = size.value;
        } else if (Array.isArray(raw.size) || isTypedArrayObject(raw.size)) {
            const sizes = readNumericArray(raw.size, `${context}.size`, ctx, { nonNegative: true, maxAbs: 1_000 });
            if (!sizes.ok) {
                return sizes;
            }
            if (sizes.value.some((entry) => entry === null)) {
                return fail(`marker size array must not contain missing values in ${context}`);
            }
            if (sampleLength !== undefined && sizes.value.length !== sampleLength) {
                return fail(`marker size array length does not match samples in ${context}`);
            }
            result.size = sizes.value.map((entry) => entry as number);
        } else {
            return fail(`marker size in ${context} must be a number or numeric array`);
        }
    }
    if (own(raw, 'symbol')) {
        if (Array.isArray(raw.symbol)) {
            const symbols: Array<string | number> = [];
            for (const entry of raw.symbol) {
                const symbol = normalizeMarkerSymbol(entry, `${context}.symbol`);
                if (!symbol.ok) {
                    return symbol;
                }
                symbols.push(symbol.value);
            }
            if (sampleLength !== undefined && symbols.length !== sampleLength) {
                return fail(`marker symbol array length does not match samples in ${context}`);
            }
            result.symbol = symbols;
        } else {
            const symbol = normalizeMarkerSymbol(raw.symbol, `${context}.symbol`);
            if (!symbol.ok) {
                return symbol;
            }
            result.symbol = symbol.value;
        }
    }
    if (own(raw, 'opacity')) {
        if (typeof raw.opacity === 'number') {
            const opacity = checkSafeNumber(raw.opacity, `${context}.opacity`, { min: 0, max: 1 });
            if (!opacity.ok) {
                return opacity;
            }
            result.opacity = opacity.value;
        } else if (Array.isArray(raw.opacity) || isTypedArrayObject(raw.opacity)) {
            const opacities = readNumericArray(raw.opacity, `${context}.opacity`, ctx, { nonNegative: true, maxAbs: 1 });
            if (!opacities.ok) {
                return opacities;
            }
            if (opacities.value.some((entry) => entry === null)) {
                return fail(`marker opacity array must not contain missing values in ${context}`);
            }
            if (sampleLength !== undefined && opacities.value.length !== sampleLength) {
                return fail(`marker opacity array length does not match samples in ${context}`);
            }
            result.opacity = opacities.value.map((entry) => entry as number);
        } else {
            return fail(`marker opacity in ${context} must be a number or numeric array`);
        }
    }
    if (own(raw, 'line')) {
        if (!isPlainObject(raw.line)) {
            return fail(`${context}.line must be an object`);
        }
        const unknownLine = rejectUnknownFields(raw.line, new Set(['color', 'width']), `${context}.line`);
        if (unknownLine) {
            return fail(unknownLine);
        }
        const line: { color?: string; width?: number } = {};
        if (own(raw.line, 'color')) {
            const color = normalizeColor(raw.line.color, `${context}.line.color`, ctx);
            if (!color.ok) {
                return color;
            }
            if (color.value) {
                line.color = color.value;
            }
        }
        if (own(raw.line, 'width')) {
            const width = checkSafeNumber(raw.line.width, `${context}.line.width`, { min: 0, max: 100 });
            if (!width.ok) {
                return width;
            }
            line.width = width.value;
        }
        if (Object.keys(line).length > 0) {
            result.line = line;
        }
    }
    if (own(raw, 'sizemode')) {
        if (raw.sizemode !== 'diameter' && raw.sizemode !== 'area') {
            return fail(`unsupported ${context}.sizemode`);
        }
        result.sizemode = raw.sizemode;
    }
    if (own(raw, 'sizeref')) {
        const parsed = checkSafeNumber(raw.sizeref, `${context}.sizeref`, { min: 1e-9, max: 1e9 });
        if (!parsed.ok) {
            return parsed;
        }
        result.sizeref = parsed.value;
    }
    if (own(raw, 'sizemin')) {
        const parsed = checkSafeNumber(raw.sizemin, `${context}.sizemin`, { min: 0, max: 1_000 });
        if (!parsed.ok) {
            return parsed;
        }
        result.sizemin = parsed.value;
    }
    if (own(raw, 'angle')) {
        const parsed = checkSafeNumber(raw.angle, `${context}.angle`, { min: -360, max: 360 });
        if (!parsed.ok) {
            return parsed;
        }
        result.angle = parsed.value;
    }
    if (own(raw, 'pattern')) {
        if (!isPlainObject(raw.pattern)) {
            return fail(`${context}.pattern must be an object`);
        }
        const unknownPattern = rejectUnknownFields(raw.pattern, new Set(['shape']), `${context}.pattern`);
        if (unknownPattern) {
            return fail(unknownPattern);
        }
        if (own(raw.pattern, 'shape')) {
            if (typeof raw.pattern.shape !== 'string' || !PATTERN_SHAPE_RE.test(raw.pattern.shape)) {
                return fail(`unsupported marker pattern in ${context}.pattern`);
            }
            if (raw.pattern.shape.length > 0) {
                result.pattern = { shape: raw.pattern.shape };
            }
        }
    }
    if (own(raw, 'coloraxis')) {
        if (typeof raw.coloraxis !== 'string' || !COLORAXIS_ID_RE.test(raw.coloraxis)) {
            return fail(`unsupported Plotly marker coloraxis reference in ${context}`);
        }
        result.coloraxis = raw.coloraxis;
    }
    if (own(raw, 'colorscale')) {
        const colorscale = normalizeColorscale(raw.colorscale, `${context}.colorscale`, ctx);
        if (!colorscale.ok) {
            return colorscale;
        }
        if (colorscale.value !== undefined) {
            result.colorscale = colorscale.value;
        }
    }
    for (const key of ['cmin', 'cmax', 'cmid'] as const) {
        if (own(raw, key)) {
            const parsed = checkSafeNumber(raw[key], `${context}.${key}`);
            if (!parsed.ok) {
                return parsed;
            }
            result[key] = parsed.value;
        }
    }
    if (typeof result.cmin === 'number' && typeof result.cmax === 'number' && result.cmin >= result.cmax) {
        return fail(`${context}.cmin must be less than cmax`);
    }
    for (const key of ['reversescale', 'autocolorscale', 'showscale'] as const) {
        if (own(raw, key)) {
            if (typeof raw[key] !== 'boolean') {
                return fail(`${context}.${key} must be a boolean`);
            }
            result[key] = raw[key];
        }
    }
    if (own(raw, 'colorbar')) {
        const colorbar = normalizeColorBar(raw.colorbar, `${context}.colorbar`, ctx);
        if (!colorbar.ok) {
            return colorbar;
        }
        if (colorbar.value) {
            result.colorbar = colorbar.value;
        }
    }
    return ok(Object.keys(result).length > 0 ? (result as unknown as NormalizedMarker) : undefined);
}

function validateMarkerColorAxis(marker: NormalizedMarker | undefined, layout: LayoutResult, context: string): string | undefined {
    const coloraxis = marker?.coloraxis;
    if (coloraxis !== undefined && coloraxis !== 'coloraxis' && !layout.colorAxisIds.has(coloraxis)) {
        return `${context} references coloraxis "${coloraxis}" which is not defined in layout`;
    }
    return undefined;
}

function normalizeLine(raw: unknown, context: string, ctx: NormalizeContext, sampleLength?: number): Result<NormalizedLine | undefined> {
    if (raw === undefined) {
        return ok(undefined);
    }
    if (!isPlainObject(raw)) {
        return fail(`Plotly ${context} must be an object`);
    }
    const unknown = rejectUnknownFields(raw, new Set(['color', 'width', 'dash', 'shape', 'smoothing']), context);
    if (unknown) {
        return fail(unknown);
    }
    const result: Record<string, unknown> = {};
    if (own(raw, 'color')) {
        if (typeof raw.color === 'string') {
            const color = normalizeColor(raw.color, `${context}.color`, ctx);
            if (!color.ok) {
                return color;
            }
            if (color.value) {
                result.color = color.value;
            }
        } else if (Array.isArray(raw.color)) {
            const colors: string[] = [];
            for (const entry of raw.color) {
                if (!isValidColorValue(entry)) {
                    return fail(`unsupported line color in ${context}.color`);
                }
                colors.push(entry.trim());
            }
            if (sampleLength !== undefined && colors.length !== sampleLength) {
                return fail(`line color array length does not match samples in ${context}`);
            }
            result.color = colors;
        } else {
            return fail(`unsupported line color in ${context}.color`);
        }
    }
    if (own(raw, 'width')) {
        const width = checkSafeNumber(raw.width, `${context}.width`, { min: 0, max: 100 });
        if (!width.ok) {
            return width;
        }
        result.width = width.value;
    }
    if (own(raw, 'dash')) {
        if (typeof raw.dash !== 'string' || !DASH_VALUES.has(raw.dash)) {
            return fail(`unsupported line dash in ${context}.dash`);
        }
        result.dash = raw.dash;
    }
    if (own(raw, 'shape')) {
        if (typeof raw.shape !== 'string' || !SHAPE_VALUES.has(raw.shape)) {
            return fail(`unsupported line shape in ${context}.shape`);
        }
        result.shape = raw.shape;
    }
    if (own(raw, 'smoothing')) {
        const parsed = checkSafeNumber(raw.smoothing, `${context}.smoothing`, { min: 0, max: 1.3 });
        if (!parsed.ok) {
            return parsed;
        }
        result.smoothing = parsed.value;
    }
    return ok(Object.keys(result).length > 0 ? (result as unknown as NormalizedLine) : undefined);
}

function normalizeErrorBar(
    raw: unknown,
    context: string,
    ctx: NormalizeContext,
    sampleLength: number
): Result<NormalizedErrorBar | undefined> {
    if (raw === undefined) {
        return ok(undefined);
    }
    if (!isPlainObject(raw)) {
        return fail(`Plotly ${context} must be an object`);
    }
    const allowed = new Set(['type', 'symmetric', 'array', 'arrayminus', 'value', 'valueminus', 'color', 'width', 'thickness', 'visible']);
    const unknown = rejectUnknownFields(raw, allowed, context);
    if (unknown) {
        return fail(unknown);
    }
    const typeRaw = field(raw, 'type');
    const type = typeRaw === undefined ? 'data' : typeRaw;
    if (type !== 'data' && type !== 'percent' && type !== 'constant' && type !== 'sqrt') {
        return fail(`unsupported error bar type in ${context}`);
    }
    let symmetric = true;
    if (own(raw, 'symmetric')) {
        if (typeof raw.symmetric !== 'boolean') {
            return fail(`${context}.symmetric must be a boolean`);
        }
        symmetric = raw.symmetric;
    }
    const result: {
        type: 'data' | 'percent' | 'constant' | 'sqrt';
        symmetric: boolean;
        array?: ReadonlyArray<number | null>;
        arrayminus?: ReadonlyArray<number | null>;
        value?: number;
        valueminus?: number;
        color?: string;
        width?: number;
        thickness?: number;
        visible?: boolean;
    } = { type, symmetric };
    if (type === 'data') {
        if (!own(raw, 'array')) {
            return fail(`${context} with type "data" requires an array`);
        }
        if (own(raw, 'value') || own(raw, 'valueminus')) {
            return fail(`${context} value/valueminus are not valid for type "data"`);
        }
        const array = readNumericArray(raw.array, `${context}.array`, ctx, { allowNull: true, nonNegative: true });
        if (!array.ok) {
            return array;
        }
        if (array.value.length !== sampleLength) {
            return fail(`${context}.array length must match the trace sample count`);
        }
        result.array = array.value;
        if (!symmetric) {
            if (!own(raw, 'arrayminus')) {
                return fail(`${context} with symmetric false requires arrayminus`);
            }
            const minus = readNumericArray(raw.arrayminus, `${context}.arrayminus`, ctx, { allowNull: true, nonNegative: true });
            if (!minus.ok) {
                return minus;
            }
            if (minus.value.length !== sampleLength) {
                return fail(`${context}.arrayminus length must match the trace sample count`);
            }
            result.arrayminus = minus.value;
        } else if (own(raw, 'arrayminus')) {
            return fail(`${context}.arrayminus requires symmetric false`);
        }
    } else {
        if (own(raw, 'array') || own(raw, 'arrayminus')) {
            return fail(`${context} array/arrayminus are only valid for type "data"`);
        }
        if (!own(raw, 'value')) {
            return fail(`${context} with type "${type}" requires value`);
        }
        const value = checkSafeNumber(raw.value, `${context}.value`, { nonNegative: true });
        if (!value.ok) {
            return value;
        }
        result.value = value.value;
        if (!symmetric) {
            if (!own(raw, 'valueminus')) {
                return fail(`${context} with symmetric false requires valueminus`);
            }
            const minus = checkSafeNumber(raw.valueminus, `${context}.valueminus`, { nonNegative: true });
            if (!minus.ok) {
                return minus;
            }
            result.valueminus = minus.value;
        } else if (own(raw, 'valueminus')) {
            return fail(`${context}.valueminus requires symmetric false`);
        }
    }
    if (own(raw, 'color')) {
        const color = normalizeColor(raw.color, `${context}.color`, ctx);
        if (!color.ok) {
            return color;
        }
        if (color.value) {
            result.color = color.value;
        }
    }
    for (const key of ['width', 'thickness'] as const) {
        if (own(raw, key)) {
            const parsed = checkSafeNumber(raw[key], `${context}.${key}`, { min: 0, max: 50 });
            if (!parsed.ok) {
                return parsed;
            }
            result[key] = parsed.value;
        }
    }
    if (own(raw, 'visible')) {
        if (typeof raw.visible !== 'boolean') {
            return fail(`${context}.visible must be a boolean`);
        }
        result.visible = raw.visible;
    }
    return ok(result);
}

function normalizeTextPosition(raw: unknown, context: string): Result<string | undefined> {
    if (raw === undefined) {
        return ok(undefined);
    }
    if (typeof raw !== 'string' || !TEXTPOSITION_VALUES.has(raw)) {
        return fail(`unsupported text position in ${context}`);
    }
    return ok(raw);
}

function normalizeIds(
    raw: unknown,
    context: string,
    ctx: NormalizeContext,
    sampleLength: number
): Result<Array<string | number | null> | undefined> {
    if (raw === undefined) {
        return ok(undefined);
    }
    if (!Array.isArray(raw)) {
        return fail(`${context} must be an array`);
    }
    if (raw.length !== sampleLength) {
        return fail(`${context} length must match the trace sample count`);
    }
    const ids: Array<string | number | null> = [];
    for (const entry of raw) {
        if (entry === null) {
            ids.push(null);
        } else if (typeof entry === 'number') {
            if (!Number.isFinite(entry)) {
                return fail(`non-finite number in ${context}`);
            }
            if (Number.isInteger(entry) && !Number.isSafeInteger(entry)) {
                return fail(`unsafe integer value in ${context}`);
            }
            ids.push(entry);
        } else if (typeof entry === 'string') {
            ids.push(sanitizePlainText(entry, PLOTLY_LIMITS.maxLabelLength, ctx));
        } else {
            return fail(`unsupported value in ${context}`);
        }
    }
    return ok(ids);
}

interface NormalizedTraceResult {
    readonly trace: NormalizedPlotlyTrace;
    readonly sampleCount: number;
    readonly heatmapCells: number;
    readonly fixedSamples: boolean;
}

function traceTypeKind(rawType: unknown): Result<PlotlyTraceKind> {
    if (rawType === undefined) {
        return ok('scatter');
    }
    if (
        rawType === 'scatter' ||
        rawType === 'bar' ||
        rawType === 'heatmap' ||
        rawType === 'scatter3d' ||
        rawType === 'surface' ||
        rawType === 'mesh3d'
    ) {
        return ok(rawType);
    }
    return fail(`unsupported Plotly trace type "${String(rawType)}"`);
}

function resolveCartesianAxes(raw: Record<string, unknown>, layout: LayoutResult): Result<{ xaxis: string; yaxis: string }> {
    const xaxisRaw = field(raw, 'xaxis');
    const yaxisRaw = field(raw, 'yaxis');
    const xaxis = xaxisRaw === undefined ? 'x' : xaxisRaw;
    const yaxis = yaxisRaw === undefined ? 'y' : yaxisRaw;
    if (typeof xaxis !== 'string' || !AXIS_ID_RE.test(xaxis) || axisKindOf(xaxis) !== 'x') {
        return fail(`unsupported Plotly trace xaxis "${String(xaxis)}"`);
    }
    if (typeof yaxis !== 'string' || !AXIS_ID_RE.test(yaxis) || axisKindOf(yaxis) !== 'y') {
        return fail(`unsupported Plotly trace yaxis "${String(yaxis)}"`);
    }
    const axisExists = (id: string): boolean => id === 'x' || id === 'y' || layout.axisIds.has(id);
    if (!axisExists(xaxis)) {
        return fail(`trace references xaxis "${xaxis}" which is not defined in layout`);
    }
    if (!axisExists(yaxis)) {
        return fail(`trace references yaxis "${yaxis}" which is not defined in layout`);
    }
    return ok({ xaxis, yaxis });
}

function resolveSceneId(raw: Record<string, unknown>, layout: LayoutResult): Result<string> {
    const sceneRaw = field(raw, 'scene');
    const scene = sceneRaw === undefined ? 'scene' : sceneRaw;
    if (typeof scene !== 'string' || !SCENE_ID_RE.test(scene)) {
        return fail(`unsupported Plotly trace scene "${String(scene)}"`);
    }
    if (scene !== 'scene' && !layout.sceneIds.has(scene)) {
        return fail(`trace references scene "${scene}" which is not defined in layout`);
    }
    return ok(scene);
}

function normalizeCommonTraceFields(
    raw: Record<string, unknown>,
    index: number,
    traceKind: PlotlyTraceKind,
    ctx: NormalizeContext,
    sampleLength: number | undefined
): Result<Record<string, unknown>> {
    const common: Record<string, unknown> = {};
    const rawName = field(raw, 'name');
    if (rawName === undefined) {
        common.name = `Trace ${index + 1}`;
    } else if (typeof rawName !== 'string') {
        return fail('Plotly trace name must be a string');
    } else {
        const sanitized = sanitizePlainText(rawName, PLOTLY_LIMITS.maxLabelLength, ctx);
        common.name = sanitized.length === 0 && rawName.length > 0 && ctx.flags.htmlStripped ? `Trace ${index + 1}` : sanitized;
    }
    if (own(raw, 'legendgroup')) {
        if (typeof raw.legendgroup !== 'string') {
            return fail('Plotly trace legendgroup must be a string');
        }
        common.legendgroup = sanitizePlainText(raw.legendgroup, PLOTLY_LIMITS.maxLabelLength, ctx);
    }
    if (own(raw, 'showlegend')) {
        if (typeof raw.showlegend !== 'boolean') {
            return fail('Plotly trace showlegend must be a boolean');
        }
        common.showlegend = raw.showlegend;
    }
    if (own(raw, 'visible')) {
        if (raw.visible !== true && raw.visible !== false && raw.visible !== 'legendonly') {
            return fail('Plotly trace visible must be true, false or "legendonly"');
        }
        common.visible = raw.visible;
    }
    if (own(raw, 'opacity')) {
        const opacity = checkSafeNumber(raw.opacity, 'trace opacity', { min: 0, max: 1 });
        if (!opacity.ok) {
            return opacity;
        }
        common.opacity = opacity.value;
    }
    if (own(raw, 'hovertemplate')) {
        const hover = normalizeHovertemplate(raw.hovertemplate, ctx);
        if (!hover.ok) {
            return hover;
        }
        if (hover.value !== undefined) {
            common.hovertemplate = hover.value;
        }
    }
    if (own(raw, 'hoverinfo')) {
        if (typeof raw.hoverinfo !== 'string') {
            return fail('Plotly trace hoverinfo must be a string');
        }
        const tokens =
            raw.hoverinfo === 'none' || raw.hoverinfo === 'all' || raw.hoverinfo === 'skip' ? [raw.hoverinfo] : raw.hoverinfo.split('+');
        const allowedTokens = new Set(['x', 'y', 'z', 'text', 'name', 'all', 'none', 'skip']);
        if (tokens.length === 0 || tokens.some((token) => !allowedTokens.has(token))) {
            return fail('unsupported Plotly trace hoverinfo');
        }
        common.hoverinfo = tokens.join('+');
    }
    if (own(raw, 'ids')) {
        if (sampleLength === undefined) {
            return fail('Plotly trace ids require point samples');
        }
        const ids = normalizeIds(raw.ids, 'trace ids', ctx, sampleLength);
        if (!ids.ok) {
            return ids;
        }
        if (ids.value) {
            common.ids = ids.value;
        }
    }
    void traceKind;
    return ok(common);
}

function validateCustomDataShape(
    customdata: PlotlyCustomData | undefined,
    expectedRows: number,
    expectedColumns: number | undefined,
    context: string
): string | undefined {
    if (!customdata) {
        return undefined;
    }
    const first = customdata[0];
    if (Array.isArray(first)) {
        const rows = customdata as ReadonlyArray<ReadonlyArray<CustomDatum>>;
        if (rows.length !== expectedRows) {
            return `${context} row count does not match the trace sample count`;
        }
        if (expectedColumns !== undefined && rows.some((row) => row.length !== expectedColumns)) {
            return `${context} column count does not match the trace matrix shape`;
        }
        return undefined;
    }
    const values = customdata as ReadonlyArray<CustomDatum>;
    if (expectedColumns !== undefined) {
        if (values.length !== expectedRows * expectedColumns) {
            return `${context} length does not match the trace matrix shape`;
        }
    } else if (values.length !== expectedRows) {
        return `${context} length does not match the trace sample count`;
    }
    return undefined;
}

function normalizeTrace(rawInput: unknown, index: number, layout: LayoutResult, ctx: NormalizeContext): Result<NormalizedTraceResult> {
    if (!isPlainObject(rawInput)) {
        return fail('Plotly trace must be an object');
    }
    const kindResult = traceTypeKind(field(rawInput, 'type'));
    if (!kindResult.ok) {
        return kindResult;
    }
    const kind = kindResult.value;
    const result = normalizeTraceByKind(rawInput, kind, index, layout, ctx);
    return result;
}

function normalizeTraceByKind(
    raw: Record<string, unknown>,
    kind: PlotlyTraceKind,
    index: number,
    layout: LayoutResult,
    ctx: NormalizeContext
): Result<NormalizedTraceResult> {
    const baseContext = `trace[${index}]`;
    if (kind === 'scatter') {
        return normalizeScatterTrace(raw, index, layout, ctx, false);
    }
    if (kind === 'bar') {
        return normalizeBarTrace(raw, index, layout, ctx);
    }
    if (kind === 'heatmap') {
        return normalizeHeatmapTrace(raw, index, layout, ctx, baseContext);
    }
    if (kind === 'scatter3d') {
        return normalizeScatter3dTrace(raw, index, layout, ctx);
    }
    if (kind === 'surface') {
        return normalizeSurfaceTrace(raw, index, layout, ctx);
    }
    return normalizeMesh3dTrace(raw, index, layout, ctx);
}

function normalizeScatterTrace(
    raw: Record<string, unknown>,
    index: number,
    layout: LayoutResult,
    ctx: NormalizeContext,
    _frame: boolean
): Result<NormalizedTraceResult> {
    const context = `trace[${index}]`;
    const allowed = new Set([
        'type',
        'name',
        'legendgroup',
        'showlegend',
        'visible',
        'opacity',
        'hovertemplate',
        'hoverinfo',
        'customdata',
        'ids',
        'xaxis',
        'yaxis',
        'x',
        'y',
        'mode',
        'orientation',
        'fill',
        'fillpattern',
        'stackgroup',
        'connectgaps',
        'marker',
        'line',
        'error_x',
        'error_y',
        'text',
        'texttemplate',
        'textposition',
        'textfont'
    ]);
    const unknown = rejectUnknownFields(raw, allowed, `trace[${index}]`);
    if (unknown) {
        return fail(unknown);
    }
    const axes = resolveCartesianAxes(raw, layout);
    if (!axes.ok) {
        return axes;
    }
    if (!own(raw, 'x') || !own(raw, 'y')) {
        return fail('Plotly scatter trace requires x and y arrays');
    }
    const x = readCoordinateArray(raw.x, 'x', ctx);
    if (!x.ok) {
        return x;
    }
    const y = readCoordinateArray(raw.y, 'y', ctx);
    if (!y.ok) {
        return y;
    }
    if (x.value.length !== y.value.length) {
        return fail('Plotly trace x and y lengths differ');
    }
    const sampleLength = x.value.length;
    const common = normalizeCommonTraceFields(raw, index, 'scatter', ctx, sampleLength);
    if (!common.ok) {
        return common;
    }
    const trace: Record<string, unknown> = {
        ...common.value,
        type: 'scatter',
        xaxis: axes.value.xaxis,
        yaxis: axes.value.yaxis,
        x: x.value,
        y: y.value
    };
    if (own(raw, 'mode')) {
        const mode = parseMode(raw.mode, 'scatter');
        if (!mode.ok) {
            return mode;
        }
        if (mode.value !== undefined) {
            trace.mode = mode.value;
        }
    }
    if (own(raw, 'orientation')) {
        if (raw.orientation !== 'v' && raw.orientation !== 'h') {
            return fail('unsupported Plotly scatter orientation');
        }
        trace.orientation = raw.orientation;
    }
    if (own(raw, 'fill')) {
        if (raw.fill !== 'none' && raw.fill !== 'tozeroy' && raw.fill !== 'tonexty' && raw.fill !== 'toself' && raw.fill !== 'tonextx') {
            return fail('unsupported Plotly scatter fill');
        }
        trace.fill = raw.fill;
    }
    if (own(raw, 'fillpattern')) {
        if (!isPlainObject(raw.fillpattern)) {
            return fail(`${context}.fillpattern must be an object`);
        }
        const unknownFillPattern = rejectUnknownFields(raw.fillpattern, new Set(['shape']), `${context}.fillpattern`);
        if (unknownFillPattern) {
            return fail(unknownFillPattern);
        }
        if (own(raw.fillpattern, 'shape')) {
            if (typeof raw.fillpattern.shape !== 'string' || !PATTERN_SHAPE_RE.test(raw.fillpattern.shape)) {
                return fail(`unsupported fill pattern in ${context}.fillpattern`);
            }
            if (raw.fillpattern.shape.length > 0) {
                trace.fillpattern = { shape: raw.fillpattern.shape };
            }
        }
    }
    if (own(raw, 'stackgroup')) {
        if (typeof raw.stackgroup !== 'string') {
            return fail(`Plotly ${context}.stackgroup must be a string`);
        }
        trace.stackgroup = sanitizePlainText(raw.stackgroup, PLOTLY_LIMITS.maxLabelLength, ctx);
    }
    if (own(raw, 'connectgaps')) {
        if (typeof raw.connectgaps !== 'boolean') {
            return fail('Plotly trace connectgaps must be a boolean');
        }
        trace.connectgaps = raw.connectgaps;
    }
    if (own(raw, 'marker')) {
        const marker = normalizeMarker(raw.marker, `${context}.marker`, ctx, sampleLength);
        if (!marker.ok) {
            return marker;
        }
        if (marker.value) {
            const markerError = validateMarkerColorAxis(marker.value, layout, `${context}.marker`);
            if (markerError) {
                return fail(markerError);
            }
            trace.marker = marker.value;
        }
    }
    if (own(raw, 'line')) {
        const line = normalizeLine(raw.line, `${context}.line`, ctx, sampleLength);
        if (!line.ok) {
            return line;
        }
        if (line.value) {
            trace.line = line.value;
        }
    }
    if (own(raw, 'error_x')) {
        const errorX = normalizeErrorBar(raw.error_x, `${context}.error_x`, ctx, sampleLength);
        if (!errorX.ok) {
            return errorX;
        }
        if (errorX.value) {
            trace.error_x = errorX.value;
        }
    }
    if (own(raw, 'error_y')) {
        const errorY = normalizeErrorBar(raw.error_y, `${context}.error_y`, ctx, sampleLength);
        if (!errorY.ok) {
            return errorY;
        }
        if (errorY.value) {
            trace.error_y = errorY.value;
        }
    }
    if (own(raw, 'text')) {
        const text = normalizeText(raw.text, `${context}.text`, ctx);
        if (!text.ok) {
            return text;
        }
        if (text.value !== undefined) {
            if (typeof text.value !== 'string') {
                if (text.value.length > 0 && Array.isArray(text.value[0])) {
                    return fail(`${context}.text must be one-dimensional`);
                }
                if (text.value.length !== sampleLength) {
                    return fail(`${context}.text length must match the trace sample count`);
                }
            }
            trace.text = text.value;
        }
    }
    if (own(raw, 'texttemplate')) {
        const template = normalizeTexttemplate(raw.texttemplate, ctx);
        if (!template.ok) {
            return template;
        }
        if (template.value !== undefined) {
            trace.texttemplate = template.value;
        }
    }
    if (own(raw, 'textposition')) {
        const position = normalizeTextPosition(raw.textposition, `${context}.textposition`);
        if (!position.ok) {
            return position;
        }
        if (position.value !== undefined) {
            trace.textposition = position.value;
        }
    }
    if (own(raw, 'textfont')) {
        const font = normalizeFont(raw.textfont, `${context}.textfont`, ctx);
        if (!font.ok) {
            return font;
        }
        if (font.value) {
            trace.textfont = font.value;
        }
    }
    if (own(raw, 'customdata')) {
        const customdata = normalizeCustomData(raw.customdata, `${context}.customdata`, ctx);
        if (!customdata.ok) {
            return customdata;
        }
        if (customdata.value) {
            const shapeError = validateCustomDataShape(customdata.value, sampleLength, undefined, `${context}.customdata`);
            if (shapeError) {
                return fail(shapeError);
            }
            trace.customdata = customdata.value;
        }
    }
    return ok({ trace: trace as unknown as NormalizedPlotlyTrace, sampleCount: sampleLength, heatmapCells: 0, fixedSamples: false });
}

function normalizeBarTrace(
    raw: Record<string, unknown>,
    index: number,
    layout: LayoutResult,
    ctx: NormalizeContext
): Result<NormalizedTraceResult> {
    const context = `trace[${index}]`;
    const allowed = new Set([
        'type',
        'name',
        'legendgroup',
        'showlegend',
        'visible',
        'opacity',
        'hovertemplate',
        'hoverinfo',
        'customdata',
        'ids',
        'xaxis',
        'yaxis',
        'x',
        'y',
        'base',
        'orientation',
        'marker',
        'error_x',
        'error_y',
        'text',
        'texttemplate',
        'textposition',
        'textfont',
        'width',
        'offsetgroup',
        'alignmentgroup'
    ]);
    const unknown = rejectUnknownFields(raw, allowed, `trace[${index}]`);
    if (unknown) {
        return fail(unknown);
    }
    const axes = resolveCartesianAxes(raw, layout);
    if (!axes.ok) {
        return axes;
    }
    if (!own(raw, 'x') || !own(raw, 'y')) {
        return fail('Plotly bar trace requires x and y arrays');
    }
    const x = readCoordinateArray(raw.x, 'x', ctx);
    if (!x.ok) {
        return x;
    }
    const y = readCoordinateArray(raw.y, 'y', ctx);
    if (!y.ok) {
        return y;
    }
    if (x.value.length !== y.value.length) {
        return fail('Plotly trace x and y lengths differ');
    }
    const sampleLength = x.value.length;
    const common = normalizeCommonTraceFields(raw, index, 'bar', ctx, sampleLength);
    if (!common.ok) {
        return common;
    }
    let orientation: 'v' | 'h' = 'v';
    if (own(raw, 'orientation')) {
        if (raw.orientation !== 'v' && raw.orientation !== 'h') {
            return fail('unsupported Plotly bar orientation');
        }
        orientation = raw.orientation;
    }
    const trace: Record<string, unknown> = {
        ...common.value,
        type: 'bar',
        xaxis: axes.value.xaxis,
        yaxis: axes.value.yaxis,
        x: x.value,
        y: y.value,
        orientation
    };
    if (own(raw, 'base')) {
        if (typeof raw.base === 'number') {
            const base = checkSafeNumber(raw.base, `${context}.base`);
            if (!base.ok) {
                return base;
            }
            trace.base = base.value;
        } else if (Array.isArray(raw.base) || isTypedArrayObject(raw.base)) {
            const base = readCoordinateArray(raw.base, `${context}.base`, ctx);
            if (!base.ok) {
                return base;
            }
            if (base.value.length !== sampleLength) {
                return fail(`${context}.base length must match the trace sample count`);
            }
            trace.base = base.value;
        } else {
            return fail(`${context}.base must be a number or coordinate array`);
        }
    }
    if (own(raw, 'marker')) {
        const marker = normalizeMarker(raw.marker, `${context}.marker`, ctx, sampleLength);
        if (!marker.ok) {
            return marker;
        }
        if (marker.value) {
            const markerError = validateMarkerColorAxis(marker.value, layout, `${context}.marker`);
            if (markerError) {
                return fail(markerError);
            }
            trace.marker = marker.value;
        }
    }
    if (own(raw, 'error_x')) {
        const errorX = normalizeErrorBar(raw.error_x, `${context}.error_x`, ctx, sampleLength);
        if (!errorX.ok) {
            return errorX;
        }
        if (errorX.value) {
            trace.error_x = errorX.value;
        }
    }
    if (own(raw, 'error_y')) {
        const errorY = normalizeErrorBar(raw.error_y, `${context}.error_y`, ctx, sampleLength);
        if (!errorY.ok) {
            return errorY;
        }
        if (errorY.value) {
            trace.error_y = errorY.value;
        }
    }
    if (own(raw, 'text')) {
        const text = normalizeText(raw.text, `${context}.text`, ctx);
        if (!text.ok) {
            return text;
        }
        if (text.value !== undefined) {
            if (typeof text.value !== 'string') {
                if (text.value.length > 0 && Array.isArray(text.value[0])) {
                    return fail(`${context}.text must be one-dimensional`);
                }
                if (text.value.length !== sampleLength) {
                    return fail(`${context}.text length must match the trace sample count`);
                }
            }
            trace.text = text.value;
        }
    }
    if (own(raw, 'texttemplate')) {
        const template = normalizeTexttemplate(raw.texttemplate, ctx);
        if (!template.ok) {
            return template;
        }
        if (template.value !== undefined) {
            trace.texttemplate = template.value;
        }
    }
    if (own(raw, 'textposition')) {
        const position = normalizeTextPosition(raw.textposition, `${context}.textposition`);
        if (!position.ok) {
            return position;
        }
        if (position.value !== undefined) {
            trace.textposition = position.value;
        }
    }
    if (own(raw, 'textfont')) {
        const font = normalizeFont(raw.textfont, `${context}.textfont`, ctx);
        if (!font.ok) {
            return font;
        }
        if (font.value) {
            trace.textfont = font.value;
        }
    }
    if (own(raw, 'customdata')) {
        const customdata = normalizeCustomData(raw.customdata, `${context}.customdata`, ctx);
        if (!customdata.ok) {
            return customdata;
        }
        if (customdata.value) {
            const shapeError = validateCustomDataShape(customdata.value, sampleLength, undefined, `${context}.customdata`);
            if (shapeError) {
                return fail(shapeError);
            }
            trace.customdata = customdata.value;
        }
    }
    if (own(raw, 'width')) {
        if (typeof raw.width === 'number') {
            const width = checkSafeNumber(raw.width, `${context}.width`, { positive: true, max: 1_000_000 });
            if (!width.ok) {
                return width;
            }
            trace.width = width.value;
        } else if (Array.isArray(raw.width) || isTypedArrayObject(raw.width)) {
            const widths = readNumericArray(raw.width, `${context}.width`, ctx, { nonNegative: true });
            if (!widths.ok) {
                return widths;
            }
            if (widths.value.some((entry) => entry === null)) {
                return fail(`${context}.width must not contain missing values`);
            }
            if (widths.value.length !== sampleLength) {
                return fail(`${context}.width length must match the trace sample count`);
            }
            trace.width = widths.value.map((entry) => entry as number);
        } else {
            return fail(`${context}.width must be a number or numeric array`);
        }
    }
    for (const key of ['offsetgroup', 'alignmentgroup'] as const) {
        if (own(raw, key)) {
            if (typeof raw[key] !== 'string') {
                return fail(`Plotly ${context}.${key} must be a string`);
            }
            trace[key] = sanitizePlainText(raw[key], PLOTLY_LIMITS.maxLabelLength, ctx);
        }
    }
    return ok({ trace: trace as unknown as NormalizedPlotlyTrace, sampleCount: sampleLength, heatmapCells: 0, fixedSamples: false });
}

function normalizeHeatmapTrace(
    raw: Record<string, unknown>,
    index: number,
    layout: LayoutResult,
    ctx: NormalizeContext,
    _context: string
): Result<NormalizedTraceResult> {
    const context = `trace[${index}]`;
    const allowed = new Set([
        'type',
        'name',
        'legendgroup',
        'showlegend',
        'visible',
        'opacity',
        'hovertemplate',
        'hoverinfo',
        'customdata',
        'xaxis',
        'yaxis',
        'x',
        'y',
        'z',
        'coloraxis',
        'colorscale',
        'zmin',
        'zmax',
        'text',
        'texttemplate',
        'xgap',
        'ygap',
        'zsmooth',
        'showscale',
        'colorbar'
    ]);
    const unknown = rejectUnknownFields(raw, allowed, `trace[${index}]`);
    if (unknown) {
        return fail(unknown);
    }
    const axes = resolveCartesianAxes(raw, layout);
    if (!axes.ok) {
        return axes;
    }
    if (!own(raw, 'z')) {
        return fail('Plotly heatmap trace requires z');
    }
    const z = readNumericMatrix(raw.z, 'heatmap z', ctx, PLOTLY_LIMITS.maxHeatmapCells, 'exceeds the heatmap cell limit');
    if (!z.ok) {
        return z;
    }
    const rows = z.value.length;
    const columns = z.value[0]?.length ?? 0;
    const cells = rows * columns;
    const common = normalizeCommonTraceFields(raw, index, 'heatmap', ctx, undefined);
    if (!common.ok) {
        return common;
    }
    const trace: Record<string, unknown> = {
        ...common.value,
        type: 'heatmap',
        xaxis: axes.value.xaxis,
        yaxis: axes.value.yaxis,
        z: z.value
    };
    if (own(raw, 'x')) {
        const x = readStringOrNumberArray(raw.x, `${context}.x`, ctx, { maxEntries: PLOTLY_LIMITS.maxHeatmapCells });
        if (!x.ok) {
            return x;
        }
        if (x.value.length !== columns) {
            return fail(`${context}.x length must match heatmap columns`);
        }
        trace.x = x.value;
    }
    if (own(raw, 'y')) {
        const y = readStringOrNumberArray(raw.y, `${context}.y`, ctx, { maxEntries: PLOTLY_LIMITS.maxHeatmapCells });
        if (!y.ok) {
            return y;
        }
        if (y.value.length !== rows) {
            return fail(`${context}.y length must match heatmap rows`);
        }
        trace.y = y.value;
    }
    if (own(raw, 'coloraxis')) {
        if (typeof raw.coloraxis !== 'string' || !COLORAXIS_ID_RE.test(raw.coloraxis)) {
            return fail(`unsupported Plotly heatmap coloraxis reference`);
        }
        if (raw.coloraxis !== 'coloraxis' && !layout.colorAxisIds.has(raw.coloraxis)) {
            return fail(`trace references coloraxis "${raw.coloraxis}" which is not defined in layout`);
        }
        trace.coloraxis = raw.coloraxis;
    }
    if (own(raw, 'colorscale')) {
        const colorscale = normalizeColorscale(raw.colorscale, `${context}.colorscale`, ctx);
        if (!colorscale.ok) {
            return colorscale;
        }
        if (colorscale.value !== undefined) {
            trace.colorscale = colorscale.value;
        }
    }
    for (const key of ['zmin', 'zmax'] as const) {
        if (own(raw, key)) {
            const parsed = checkSafeNumber(raw[key], `${context}.${key}`);
            if (!parsed.ok) {
                return parsed;
            }
            trace[key] = parsed.value;
        }
    }
    if (typeof trace.zmin === 'number' && typeof trace.zmax === 'number' && trace.zmin >= trace.zmax) {
        return fail(`${context}.zmin must be less than zmax`);
    }
    if (own(raw, 'text')) {
        const text = normalizeText(raw.text, `${context}.text`, ctx);
        if (!text.ok) {
            return text;
        }
        if (text.value !== undefined) {
            if (typeof text.value !== 'string') {
                const first = text.value[0];
                if (Array.isArray(first)) {
                    const textRows = text.value as ReadonlyArray<ReadonlyArray<string | null>>;
                    if (textRows.length !== rows || textRows.some((row) => row.length !== columns)) {
                        return fail(`${context}.text shape must match heatmap z`);
                    }
                } else if (text.value.length !== rows * columns) {
                    return fail(`${context}.text length must match heatmap cells`);
                }
            }
            trace.text = text.value;
        }
    }
    if (own(raw, 'texttemplate')) {
        const template = normalizeTexttemplate(raw.texttemplate, ctx);
        if (!template.ok) {
            return template;
        }
        if (template.value !== undefined) {
            trace.texttemplate = template.value;
        }
    }
    for (const key of ['xgap', 'ygap'] as const) {
        if (own(raw, key)) {
            const parsed = checkSafeNumber(raw[key], `${context}.${key}`, { min: 0, max: 50 });
            if (!parsed.ok) {
                return parsed;
            }
            trace[key] = parsed.value;
        }
    }
    if (own(raw, 'zsmooth')) {
        if (raw.zsmooth !== false && raw.zsmooth !== 'fast' && raw.zsmooth !== 'best') {
            return fail(`unsupported Plotly ${context}.zsmooth`);
        }
        trace.zsmooth = raw.zsmooth;
    }
    if (own(raw, 'showscale')) {
        if (typeof raw.showscale !== 'boolean') {
            return fail(`${context}.showscale must be a boolean`);
        }
        trace.showscale = raw.showscale;
    }
    if (own(raw, 'colorbar')) {
        const colorbar = normalizeColorBar(raw.colorbar, `${context}.colorbar`, ctx);
        if (!colorbar.ok) {
            return colorbar;
        }
        if (colorbar.value) {
            trace.colorbar = colorbar.value;
        }
    }
    if (own(raw, 'customdata')) {
        const customdata = normalizeCustomData(raw.customdata, `${context}.customdata`, ctx);
        if (!customdata.ok) {
            return customdata;
        }
        if (customdata.value) {
            const shapeError = validateCustomDataShape(customdata.value, rows, columns, `${context}.customdata`);
            if (shapeError) {
                return fail(shapeError);
            }
            trace.customdata = customdata.value;
        }
    }
    return ok({ trace: trace as unknown as NormalizedPlotlyTrace, sampleCount: cells, heatmapCells: cells, fixedSamples: true });
}

function normalizeScatter3dTrace(
    raw: Record<string, unknown>,
    index: number,
    layout: LayoutResult,
    ctx: NormalizeContext
): Result<NormalizedTraceResult> {
    const context = `trace[${index}]`;
    const allowed = new Set([
        'type',
        'name',
        'legendgroup',
        'showlegend',
        'visible',
        'opacity',
        'hovertemplate',
        'hoverinfo',
        'customdata',
        'ids',
        'scene',
        'x',
        'y',
        'z',
        'mode',
        'marker',
        'line',
        'text',
        'texttemplate',
        'textfont'
    ]);
    const unknown = rejectUnknownFields(raw, allowed, `trace[${index}]`);
    if (unknown) {
        return fail(unknown);
    }
    for (const key of ['xaxis', 'yaxis', 'zaxis']) {
        if (own(raw, key)) {
            return fail(`3D trace uses layout.scene axes, not ${key}`);
        }
    }
    const scene = resolveSceneId(raw, layout);
    if (!scene.ok) {
        return scene;
    }
    if (!own(raw, 'x') || !own(raw, 'y') || !own(raw, 'z')) {
        return fail('Plotly scatter3d trace requires x, y and z arrays');
    }
    const x = readCoordinateArray(raw.x, 'x', ctx);
    if (!x.ok) {
        return x;
    }
    const y = readCoordinateArray(raw.y, 'y', ctx);
    if (!y.ok) {
        return y;
    }
    const z = readCoordinateArray(raw.z, 'z', ctx);
    if (!z.ok) {
        return z;
    }
    if (x.value.length !== y.value.length || x.value.length !== z.value.length) {
        return fail('Plotly scatter3d x, y and z lengths differ');
    }
    const sampleLength = x.value.length;
    const common = normalizeCommonTraceFields(raw, index, 'scatter3d', ctx, sampleLength);
    if (!common.ok) {
        return common;
    }
    const trace: Record<string, unknown> = {
        ...common.value,
        type: 'scatter3d',
        scene: scene.value,
        x: x.value,
        y: y.value,
        z: z.value
    };
    if (own(raw, 'mode')) {
        const mode = parseMode(raw.mode, 'scatter3d');
        if (!mode.ok) {
            return mode;
        }
        if (mode.value !== undefined) {
            trace.mode = mode.value;
        }
    }
    if (own(raw, 'marker')) {
        const marker = normalizeMarker(raw.marker, `${context}.marker`, ctx, sampleLength);
        if (!marker.ok) {
            return marker;
        }
        if (marker.value) {
            const markerError = validateMarkerColorAxis(marker.value, layout, `${context}.marker`);
            if (markerError) {
                return fail(markerError);
            }
            trace.marker = marker.value;
        }
    }
    if (own(raw, 'line')) {
        const line = normalizeLine(raw.line, `${context}.line`, ctx, sampleLength);
        if (!line.ok) {
            return line;
        }
        if (line.value) {
            trace.line = line.value;
        }
    }
    if (own(raw, 'text')) {
        const text = normalizeText(raw.text, `${context}.text`, ctx);
        if (!text.ok) {
            return text;
        }
        if (text.value !== undefined) {
            if (typeof text.value !== 'string') {
                if (text.value.length > 0 && Array.isArray(text.value[0])) {
                    return fail(`${context}.text must be one-dimensional`);
                }
                if (text.value.length !== sampleLength) {
                    return fail(`${context}.text length must match the trace sample count`);
                }
            }
            trace.text = text.value;
        }
    }
    if (own(raw, 'texttemplate')) {
        const template = normalizeTexttemplate(raw.texttemplate, ctx);
        if (!template.ok) {
            return template;
        }
        if (template.value !== undefined) {
            trace.texttemplate = template.value;
        }
    }
    if (own(raw, 'textfont')) {
        const font = normalizeFont(raw.textfont, `${context}.textfont`, ctx);
        if (!font.ok) {
            return font;
        }
        if (font.value) {
            trace.textfont = font.value;
        }
    }
    if (own(raw, 'customdata')) {
        const customdata = normalizeCustomData(raw.customdata, `${context}.customdata`, ctx);
        if (!customdata.ok) {
            return customdata;
        }
        if (customdata.value) {
            const shapeError = validateCustomDataShape(customdata.value, sampleLength, undefined, `${context}.customdata`);
            if (shapeError) {
                return fail(shapeError);
            }
            trace.customdata = customdata.value;
        }
    }
    return ok({ trace: trace as unknown as NormalizedPlotlyTrace, sampleCount: sampleLength, heatmapCells: 0, fixedSamples: false });
}

function normalizeSurfaceTrace(
    raw: Record<string, unknown>,
    index: number,
    layout: LayoutResult,
    ctx: NormalizeContext
): Result<NormalizedTraceResult> {
    const context = `trace[${index}]`;
    const allowed = new Set([
        'type',
        'name',
        'legendgroup',
        'showlegend',
        'visible',
        'opacity',
        'hovertemplate',
        'hoverinfo',
        'customdata',
        'scene',
        'x',
        'y',
        'z',
        'colorscale',
        'cmin',
        'cmax',
        'cmid',
        'showscale',
        'colorbar'
    ]);
    const unknown = rejectUnknownFields(raw, allowed, `trace[${index}]`);
    if (unknown) {
        return fail(unknown);
    }
    for (const key of ['xaxis', 'yaxis', 'zaxis']) {
        if (own(raw, key)) {
            return fail(`3D trace uses layout.scene axes, not ${key}`);
        }
    }
    const scene = resolveSceneId(raw, layout);
    if (!scene.ok) {
        return scene;
    }
    if (!own(raw, 'z')) {
        return fail('Plotly surface trace requires z');
    }
    const z = readNumericMatrix(raw.z, 'surface z', ctx, PLOTLY_LIMITS.maxSamples, 'exceeds the plotted sample limit');
    if (!z.ok) {
        return z;
    }
    const rows = z.value.length;
    const columns = z.value[0]?.length ?? 0;
    let xValues: ReadonlyArray<number | string> | undefined;
    if (own(raw, 'x')) {
        const x = readStringOrNumberArray(raw.x, `${context}.x`, ctx, { maxEntries: PLOTLY_LIMITS.maxSamples });
        if (!x.ok) {
            return x;
        }
        if (x.value.length !== columns) {
            return fail(`${context}.x length must match surface z columns`);
        }
        xValues = x.value;
    }
    let yValues: ReadonlyArray<number | string> | undefined;
    if (own(raw, 'y')) {
        const y = readStringOrNumberArray(raw.y, `${context}.y`, ctx, { maxEntries: PLOTLY_LIMITS.maxSamples });
        if (!y.ok) {
            return y;
        }
        if (y.value.length !== rows) {
            return fail(`${context}.y length must match surface z rows`);
        }
        yValues = y.value;
    }
    const cells = rows * columns;
    const common = normalizeCommonTraceFields(raw, index, 'surface', ctx, undefined);
    if (!common.ok) {
        return common;
    }
    const trace: Record<string, unknown> = {
        ...common.value,
        type: 'surface',
        scene: scene.value,
        z: z.value
    };
    if (xValues !== undefined) {
        trace.x = xValues;
    }
    if (yValues !== undefined) {
        trace.y = yValues;
    }
    if (own(raw, 'colorscale')) {
        const colorscale = normalizeColorscale(raw.colorscale, `${context}.colorscale`, ctx);
        if (!colorscale.ok) {
            return colorscale;
        }
        if (colorscale.value !== undefined) {
            trace.colorscale = colorscale.value;
        }
    }
    for (const key of ['cmin', 'cmax', 'cmid'] as const) {
        if (own(raw, key)) {
            const parsed = checkSafeNumber(raw[key], `${context}.${key}`);
            if (!parsed.ok) {
                return parsed;
            }
            trace[key] = parsed.value;
        }
    }
    if (typeof trace.cmin === 'number' && typeof trace.cmax === 'number' && trace.cmin >= trace.cmax) {
        return fail(`${context}.cmin must be less than cmax`);
    }
    if (own(raw, 'showscale')) {
        if (typeof raw.showscale !== 'boolean') {
            return fail(`${context}.showscale must be a boolean`);
        }
        trace.showscale = raw.showscale;
    }
    if (own(raw, 'colorbar')) {
        const colorbar = normalizeColorBar(raw.colorbar, `${context}.colorbar`, ctx);
        if (!colorbar.ok) {
            return colorbar;
        }
        if (colorbar.value) {
            trace.colorbar = colorbar.value;
        }
    }
    if (own(raw, 'customdata')) {
        const customdata = normalizeCustomData(raw.customdata, `${context}.customdata`, ctx);
        if (!customdata.ok) {
            return customdata;
        }
        if (customdata.value) {
            const shapeError = validateCustomDataShape(customdata.value, rows, columns, `${context}.customdata`);
            if (shapeError) {
                return fail(shapeError);
            }
            trace.customdata = customdata.value;
        }
    }
    return ok({ trace: trace as unknown as NormalizedPlotlyTrace, sampleCount: cells, heatmapCells: 0, fixedSamples: true });
}

function normalizeMesh3dTrace(
    raw: Record<string, unknown>,
    index: number,
    layout: LayoutResult,
    ctx: NormalizeContext
): Result<NormalizedTraceResult> {
    const context = `trace[${index}]`;
    const allowed = new Set([
        'type',
        'name',
        'legendgroup',
        'showlegend',
        'visible',
        'opacity',
        'hovertemplate',
        'hoverinfo',
        'customdata',
        'scene',
        'x',
        'y',
        'z',
        'i',
        'j',
        'k',
        'intensity',
        'intensitymode',
        'colorscale',
        'cmin',
        'cmax',
        'cmid',
        'showscale',
        'colorbar',
        'flatshading',
        'color',
        'text'
    ]);
    const unknown = rejectUnknownFields(raw, allowed, `trace[${index}]`);
    if (unknown) {
        return fail(unknown);
    }
    for (const key of ['xaxis', 'yaxis', 'zaxis']) {
        if (own(raw, key)) {
            return fail(`3D trace uses layout.scene axes, not ${key}`);
        }
    }
    const scene = resolveSceneId(raw, layout);
    if (!scene.ok) {
        return scene;
    }
    if (!own(raw, 'x') || !own(raw, 'y') || !own(raw, 'z')) {
        return fail('Plotly mesh3d trace requires x, y and z arrays');
    }
    const x = readCoordinateArray(raw.x, 'x', ctx);
    if (!x.ok) {
        return x;
    }
    const y = readCoordinateArray(raw.y, 'y', ctx);
    if (!y.ok) {
        return y;
    }
    const z = readCoordinateArray(raw.z, 'z', ctx);
    if (!z.ok) {
        return z;
    }
    if (x.value.length !== y.value.length || x.value.length !== z.value.length) {
        return fail('Plotly mesh3d x, y and z lengths differ');
    }
    const vertexCount = x.value.length;
    if (
        x.value.some((entry) => typeof entry !== 'number') ||
        y.value.some((entry) => typeof entry !== 'number') ||
        z.value.some((entry) => typeof entry !== 'number')
    ) {
        return fail('Plotly mesh3d coordinates must be finite numbers');
    }
    if (!own(raw, 'i') || !own(raw, 'j') || !own(raw, 'k')) {
        return fail('Plotly mesh3d requires triangle indices i, j and k');
    }
    const i = readNumericArray(raw.i, `${context}.i`, ctx, { integer: true, nonNegative: true });
    if (!i.ok) {
        return i;
    }
    const j = readNumericArray(raw.j, `${context}.j`, ctx, { integer: true, nonNegative: true });
    if (!j.ok) {
        return j;
    }
    const k = readNumericArray(raw.k, `${context}.k`, ctx, { integer: true, nonNegative: true });
    if (!k.ok) {
        return k;
    }
    if (i.value.length !== j.value.length || i.value.length !== k.value.length) {
        return fail('Plotly mesh3d triangle index arrays i, j and k lengths differ');
    }
    if (
        i.value.some((entry) => entry === null || entry >= vertexCount) ||
        j.value.some((entry) => entry === null || entry >= vertexCount) ||
        k.value.some((entry) => entry === null || entry >= vertexCount)
    ) {
        return fail('Plotly mesh3d triangle index is out of bounds');
    }
    const triangleCount = i.value.length;
    const sampleCount = vertexCount + triangleCount;
    const common = normalizeCommonTraceFields(raw, index, 'mesh3d', ctx, undefined);
    if (!common.ok) {
        return common;
    }
    const trace: Record<string, unknown> = {
        ...common.value,
        type: 'mesh3d',
        scene: scene.value,
        x: x.value,
        y: y.value,
        z: z.value,
        i: i.value,
        j: j.value,
        k: k.value
    };
    let intensitymode: 'vertex' | 'cell' = 'vertex';
    if (own(raw, 'intensitymode')) {
        if (raw.intensitymode !== 'vertex' && raw.intensitymode !== 'cell') {
            return fail(`unsupported Plotly ${context}.intensitymode`);
        }
        intensitymode = raw.intensitymode;
        trace.intensitymode = intensitymode;
    }
    if (own(raw, 'intensity')) {
        const intensity = readNumericArray(raw.intensity, `${context}.intensity`, ctx);
        if (!intensity.ok) {
            return intensity;
        }
        if (intensity.value.some((entry) => entry === null)) {
            return fail(`${context}.intensity must not contain missing values`);
        }
        if (intensitymode === 'cell') {
            if (intensity.value.length !== triangleCount) {
                return fail(`${context}.intensity cell length must match triangle count`);
            }
        } else if (intensity.value.length !== vertexCount) {
            return fail(`${context}.intensity vertex length must match vertex count`);
        }
        trace.intensity = intensity.value.map((entry) => entry as number);
    }
    if (own(raw, 'colorscale')) {
        const colorscale = normalizeColorscale(raw.colorscale, `${context}.colorscale`, ctx);
        if (!colorscale.ok) {
            return colorscale;
        }
        if (colorscale.value !== undefined) {
            trace.colorscale = colorscale.value;
        }
    }
    for (const key of ['cmin', 'cmax', 'cmid'] as const) {
        if (own(raw, key)) {
            const parsed = checkSafeNumber(raw[key], `${context}.${key}`);
            if (!parsed.ok) {
                return parsed;
            }
            trace[key] = parsed.value;
        }
    }
    if (typeof trace.cmin === 'number' && typeof trace.cmax === 'number' && trace.cmin >= trace.cmax) {
        return fail(`${context}.cmin must be less than cmax`);
    }
    if (own(raw, 'showscale')) {
        if (typeof raw.showscale !== 'boolean') {
            return fail(`${context}.showscale must be a boolean`);
        }
        trace.showscale = raw.showscale;
    }
    if (own(raw, 'colorbar')) {
        const colorbar = normalizeColorBar(raw.colorbar, `${context}.colorbar`, ctx);
        if (!colorbar.ok) {
            return colorbar;
        }
        if (colorbar.value) {
            trace.colorbar = colorbar.value;
        }
    }
    if (own(raw, 'flatshading')) {
        if (typeof raw.flatshading !== 'boolean') {
            return fail(`${context}.flatshading must be a boolean`);
        }
        trace.flatshading = raw.flatshading;
    }
    if (own(raw, 'color')) {
        const color = normalizeColor(raw.color, `${context}.color`, ctx);
        if (!color.ok) {
            return color;
        }
        if (color.value) {
            trace.color = color.value;
        }
    }
    if (own(raw, 'text')) {
        const text = normalizeText(raw.text, `${context}.text`, ctx);
        if (!text.ok) {
            return text;
        }
        if (text.value !== undefined) {
            if (typeof text.value !== 'string') {
                if (text.value.length > 0 && Array.isArray(text.value[0])) {
                    return fail(`${context}.text must be one-dimensional`);
                }
                if (text.value.length !== vertexCount) {
                    return fail(`${context}.text length must match mesh vertices`);
                }
            }
            trace.text = text.value;
        }
    }
    if (own(raw, 'customdata')) {
        const customdata = normalizeCustomData(raw.customdata, `${context}.customdata`, ctx);
        if (!customdata.ok) {
            return customdata;
        }
        if (customdata.value) {
            const shapeError = validateCustomDataShape(customdata.value, vertexCount, undefined, `${context}.customdata`);
            if (shapeError) {
                return fail(shapeError);
            }
            trace.customdata = customdata.value;
        }
    }
    return ok({ trace: trace as unknown as NormalizedPlotlyTrace, sampleCount, heatmapCells: 0, fixedSamples: true });
}

// ---------------------------------------------------------------------------
// Declarative frames
// ---------------------------------------------------------------------------

interface FrameNormalizeState {
    samples: number;
    cells: number;
    bytes: number;
}

function estimateFrameBytes(value: unknown, depth = 0): number {
    if (depth > PLOTLY_LIMITS.maxDepth) {
        return Number.MAX_SAFE_INTEGER;
    }
    if (typeof value === 'number') {
        return 8;
    }
    if (typeof value === 'boolean') {
        return 1;
    }
    if (typeof value === 'string') {
        return utf8ByteLength(value);
    }
    if (value === null || value === undefined) {
        return 0;
    }
    if (Array.isArray(value)) {
        let total = 0;
        for (const entry of value) {
            total += estimateFrameBytes(entry, depth + 1);
            if (total > PLOTLY_LIMITS.maxFrameBytes) {
                return total;
            }
        }
        return total;
    }
    if (isPlainObject(value)) {
        let total = 0;
        for (const key of Object.keys(value)) {
            total += utf8ByteLength(key) + estimateFrameBytes(value[key], depth + 1);
            if (total > PLOTLY_LIMITS.maxFrameBytes) {
                return total;
            }
        }
        return total;
    }
    return 0;
}

function normalizeFrameUpdateForTrace(
    rawUpdate: unknown,
    baseTrace: NormalizedPlotlyTrace,
    traceIndex: number,
    ctx: NormalizeContext,
    frameState: FrameNormalizeState
): Result<{ update: NormalizedFrameTraceUpdate; sampleCount: number; cellCount: number }> {
    if (baseTrace.type !== 'scatter' && baseTrace.type !== 'bar' && baseTrace.type !== 'heatmap') {
        return fail(`Plotly frame updates for "${baseTrace.type}" traces are not supported`);
    }
    if (!isPlainObject(rawUpdate)) {
        return fail('Plotly frame data entry must be an object');
    }
    const expectedType = baseTrace.type;
    const updateRaw: Record<string, unknown> = { ...rawUpdate };
    if (own(updateRaw, 'type')) {
        if (updateRaw.type !== expectedType) {
            return fail(`frame update trace type "${String(updateRaw.type)}" does not match original trace type "${expectedType}"`);
        }
    } else {
        updateRaw.type = expectedType;
    }
    if (own(updateRaw, 'xaxis') && updateRaw.xaxis !== baseTrace.xaxis) {
        return fail('frame update cannot move a trace to a different x axis');
    }
    if (own(updateRaw, 'yaxis') && updateRaw.yaxis !== baseTrace.yaxis) {
        return fail('frame update cannot move a trace to a different y axis');
    }
    delete updateRaw.xaxis;
    delete updateRaw.yaxis;
    const commonForbidden = new Set(['scene']);
    for (const key of commonForbidden) {
        if (own(updateRaw, key)) {
            return fail(`frame update field "${key}" is not supported`);
        }
    }
    // Validate the update as a full trace in a fresh context, sharing the
    // parent context flags/budgets for string limits.
    let normalized: Result<NormalizedTraceResult>;
    const frameLayout: LayoutResult = {
        layout: { axes: {}, scenes: {}, coloraxes: {}, annotations: [], shapes: [] },
        axisIds: new Set([baseTrace.xaxis, baseTrace.yaxis]),
        sceneIds: new Set(['scene']),
        colorAxisIds: new Set(['coloraxis'])
    };
    if (expectedType === 'scatter') {
        // A frame update may be partial; fill missing x/y from the base trace
        // for validation, then only retain fields present in the update.
        const needsBaseX = !own(updateRaw, 'x');
        const needsBaseY = !own(updateRaw, 'y');
        const validationRaw: Record<string, unknown> = { ...updateRaw };
        if (needsBaseX) {
            validationRaw.x = baseTrace.x;
        }
        if (needsBaseY) {
            validationRaw.y = baseTrace.y;
        }
        normalized = normalizeScatterTrace(validationRaw, traceIndex, { ...frameLayout, axisIds: new Set(['x', 'y']) }, ctx, true);
        if (!normalized.ok) {
            return normalized;
        }
        const full = normalized.value.trace as NormalizedScatterTrace;
        const update: Record<string, unknown> = { type: 'scatter' };
        const keys: Array<keyof NormalizedScatterTrace> = [
            'name',
            'legendgroup',
            'showlegend',
            'visible',
            'opacity',
            'hovertemplate',
            'hoverinfo',
            'ids',
            'mode',
            'orientation',
            'fill',
            'fillpattern',
            'stackgroup',
            'connectgaps',
            'marker',
            'line',
            'error_x',
            'error_y',
            'text',
            'texttemplate',
            'textposition',
            'textfont',
            'customdata',
            'x',
            'y'
        ];
        for (const key of keys) {
            if (own(updateRaw, key)) {
                const value = (full as unknown as Record<string, unknown>)[key];
                if (value !== undefined) {
                    update[key] = value;
                }
            }
        }
        // Retain x/y when only one was supplied only if validation used base
        // arrays, so the partial update stays explicit.
        const sampleCount = full.x.length;
        frameState.samples += sampleCount;
        frameState.bytes += estimateFrameBytes(updateRaw);
        if (frameState.samples > PLOTLY_LIMITS.maxFrameSamples) {
            return fail('Plotly frames exceed the cumulative frame sample limit');
        }
        if (frameState.bytes > PLOTLY_LIMITS.maxFrameBytes) {
            return fail('Plotly frames exceed the cumulative frame byte limit');
        }
        return ok({ update: update as unknown as NormalizedScatterFrameUpdate, sampleCount, cellCount: 0 });
    }
    if (expectedType === 'bar') {
        const validationRaw: Record<string, unknown> = { ...updateRaw };
        if (!own(validationRaw, 'x')) {
            validationRaw.x = baseTrace.x;
        }
        if (!own(validationRaw, 'y')) {
            validationRaw.y = baseTrace.y;
        }
        normalized = normalizeBarTrace(validationRaw, traceIndex, { ...frameLayout, axisIds: new Set(['x', 'y']) }, ctx);
        if (!normalized.ok) {
            return normalized;
        }
        const full = normalized.value.trace as NormalizedBarTrace;
        const update: Record<string, unknown> = { type: 'bar' };
        const keys: Array<keyof NormalizedBarTrace> = [
            'name',
            'legendgroup',
            'showlegend',
            'visible',
            'opacity',
            'hovertemplate',
            'hoverinfo',
            'ids',
            'base',
            'orientation',
            'marker',
            'error_x',
            'error_y',
            'text',
            'texttemplate',
            'textposition',
            'textfont',
            'customdata',
            'width',
            'offsetgroup',
            'alignmentgroup',
            'x',
            'y'
        ];
        for (const key of keys) {
            if (own(updateRaw, key)) {
                const value = (full as unknown as Record<string, unknown>)[key];
                if (value !== undefined) {
                    update[key] = value;
                }
            }
        }
        const sampleCount = full.x.length;
        frameState.samples += sampleCount;
        frameState.bytes += estimateFrameBytes(updateRaw);
        if (frameState.samples > PLOTLY_LIMITS.maxFrameSamples) {
            return fail('Plotly frames exceed the cumulative frame sample limit');
        }
        if (frameState.bytes > PLOTLY_LIMITS.maxFrameBytes) {
            return fail('Plotly frames exceed the cumulative frame byte limit');
        }
        return ok({ update: update as unknown as NormalizedBarFrameUpdate, sampleCount, cellCount: 0 });
    }
    // heatmap frame update requires z and validates its own dimensions.
    if (!own(updateRaw, 'z')) {
        return fail('heatmap frame update requires z');
    }
    const heatmapLayout: LayoutResult = { ...frameLayout, axisIds: new Set(['x', 'y']) };
    normalized = normalizeHeatmapTrace(updateRaw, traceIndex, heatmapLayout, ctx, 'frame');
    if (!normalized.ok) {
        return normalized;
    }
    const full = normalized.value.trace as NormalizedHeatmapTrace;
    const update: Record<string, unknown> = { type: 'heatmap' };
    const keys: Array<keyof NormalizedHeatmapTrace> = [
        'name',
        'legendgroup',
        'showlegend',
        'visible',
        'opacity',
        'hovertemplate',
        'hoverinfo',
        'x',
        'y',
        'z',
        'coloraxis',
        'colorscale',
        'zmin',
        'zmax',
        'text',
        'texttemplate',
        'xgap',
        'ygap',
        'zsmooth',
        'showscale',
        'colorbar',
        'customdata'
    ];
    for (const key of keys) {
        if (own(updateRaw, key)) {
            const value = (full as unknown as Record<string, unknown>)[key];
            if (value !== undefined) {
                update[key] = value;
            }
        }
    }
    const cellCount = full.z.length * (full.z[0]?.length ?? 0);
    frameState.samples += cellCount;
    frameState.cells += cellCount;
    frameState.bytes += estimateFrameBytes(updateRaw);
    if (frameState.samples > PLOTLY_LIMITS.maxFrameSamples) {
        return fail('Plotly frames exceed the cumulative frame sample limit');
    }
    if (frameState.cells > PLOTLY_LIMITS.maxFrameHeatmapCells) {
        return fail('Plotly frames exceed the cumulative frame heatmap cell limit');
    }
    if (frameState.bytes > PLOTLY_LIMITS.maxFrameBytes) {
        return fail('Plotly frames exceed the cumulative frame byte limit');
    }
    return ok({ update: update as unknown as NormalizedHeatmapFrameUpdate, sampleCount: cellCount, cellCount });
}

function normalizeFrames(
    rawFrames: unknown,
    traces: readonly NormalizedPlotlyTrace[],
    ctx: NormalizeContext,
    options: PlotlyNormalizeOptions | undefined
): Result<{ frames?: readonly NormalizedPlotlyFrame[]; state: FrameNormalizeState }> {
    if (rawFrames === undefined) {
        return ok({ state: { samples: 0, cells: 0, bytes: 0 } });
    }
    if (options?.allowFrames === false) {
        return fail('Plotly animation frames are not supported in this view');
    }
    if (!Array.isArray(rawFrames)) {
        return fail('Plotly frames must be an array');
    }
    const maxFrames = Math.min(
        PLOTLY_LIMITS.maxFrames,
        options?.maxFrames !== undefined && Number.isFinite(options.maxFrames) && options.maxFrames > 0
            ? Math.floor(options.maxFrames)
            : PLOTLY_LIMITS.maxFrames
    );
    if (rawFrames.length > maxFrames) {
        return fail(`Plotly payload has too many frames (maximum ${maxFrames})`);
    }
    if (rawFrames.length === 0) {
        return ok({ state: { samples: 0, cells: 0, bytes: 0 } });
    }
    const frames: NormalizedPlotlyFrame[] = [];
    const state: FrameNormalizeState = { samples: 0, cells: 0, bytes: 0 };
    for (let frameIndex = 0; frameIndex < rawFrames.length; frameIndex += 1) {
        const rawFrame = rawFrames[frameIndex];
        if (!isPlainObject(rawFrame)) {
            return fail('Plotly frame must be an object');
        }
        const unknownFrame = rejectUnknownFields(rawFrame, new Set(['name', 'data', 'traces', 'duration']), `frame[${frameIndex}]`);
        if (unknownFrame) {
            return fail(unknownFrame);
        }
        const rawName = field(rawFrame, 'name');
        let name: string;
        if (rawName === undefined) {
            return fail(`Plotly frame[${frameIndex}] requires a name`);
        } else if (typeof rawName === 'string') {
            const sanitized = sanitizePlainText(rawName, PLOTLY_LIMITS.maxLabelLength, ctx);
            name = sanitized.length > 0 ? sanitized : `Frame ${frameIndex + 1}`;
        } else if (typeof rawName === 'number' && Number.isFinite(rawName)) {
            name = String(rawName);
        } else {
            return fail(`Plotly frame[${frameIndex}].name must be a string or number`);
        }
        if (!own(rawFrame, 'data')) {
            return fail(`Plotly frame[${frameIndex}] requires data`);
        }
        if (!Array.isArray(rawFrame.data)) {
            return fail(`Plotly frame[${frameIndex}].data must be an array`);
        }
        const rawData = rawFrame.data;
        if (rawData.length > traces.length) {
            return fail(`Plotly frame[${frameIndex}] updates more traces than exist`);
        }
        let traceIndices: number[];
        if (own(rawFrame, 'traces')) {
            if (!Array.isArray(rawFrame.traces) || rawFrame.traces.length !== rawData.length) {
                return fail(`Plotly frame[${frameIndex}].traces must match its data entries`);
            }
            traceIndices = [];
            const seen = new Set<number>();
            for (const entry of rawFrame.traces) {
                let resolved: number;
                if (typeof entry === 'number') {
                    if (!Number.isInteger(entry) || entry < 0 || entry >= traces.length) {
                        return fail(`Plotly frame[${frameIndex}].traces contains an invalid trace index`);
                    }
                    resolved = entry;
                } else if (typeof entry === 'string') {
                    const matches = traces.map((trace, index) => (trace.name === entry ? index : -1)).filter((index) => index >= 0);
                    if (matches.length !== 1) {
                        return fail(
                            `Plotly frame[${frameIndex}].traces reference "${entry.slice(0, 60)}" must resolve to exactly one trace`
                        );
                    }
                    resolved = matches[0];
                } else {
                    return fail(`Plotly frame[${frameIndex}].traces contains an invalid trace reference`);
                }
                if (seen.has(resolved)) {
                    return fail(`Plotly frame[${frameIndex}].traces contains duplicate trace indices`);
                }
                seen.add(resolved);
                traceIndices.push(resolved);
            }
        } else {
            traceIndices = rawData.map((_entry, localIndex) => localIndex);
        }
        let durationMs: number | undefined;
        if (own(rawFrame, 'duration')) {
            const parsed = checkSafeNumber(rawFrame.duration, `frame[${frameIndex}].duration`, { positive: true, max: 60_000 });
            if (!parsed.ok) {
                return parsed;
            }
            durationMs = parsed.value;
        }
        const updates: NormalizedPlotlyFrameUpdate[] = [];
        let frameSampleCount = 0;
        let frameCellCount = 0;
        for (let localIndex = 0; localIndex < rawData.length; localIndex += 1) {
            const traceIndex = traceIndices[localIndex];
            const baseTrace = traces[traceIndex];
            if (!baseTrace) {
                return fail(`Plotly frame[${frameIndex}] references a missing trace`);
            }
            const normalizedUpdate = normalizeFrameUpdateForTrace(rawData[localIndex], baseTrace, traceIndex, ctx, state);
            if (!normalizedUpdate.ok) {
                return normalizedUpdate;
            }
            updates.push({ traceIndex, data: normalizedUpdate.value.update });
            frameSampleCount += normalizedUpdate.value.sampleCount;
            frameCellCount += normalizedUpdate.value.cellCount;
        }
        frames.push({
            name,
            updates,
            ...(durationMs !== undefined ? { durationMs } : {}),
            sampleCount: frameSampleCount,
            cellCount: frameCellCount
        });
    }
    return ok({ frames, state });
}

// ---------------------------------------------------------------------------
// Figure summary, revision, orchestration
// ---------------------------------------------------------------------------

function formatSummaryNumber(value: number): string {
    if (!Number.isFinite(value)) {
        return String(value);
    }
    if (Number.isInteger(value) && Math.abs(value) < 1_000_000_000) {
        return String(value);
    }
    if (Math.abs(value) >= 1e6 || (Math.abs(value) > 0 && Math.abs(value) < 1e-4)) {
        return value.toExponential(3).replace(/\.?0+e/, 'e');
    }
    return String(Number(value.toPrecision(5)));
}

function numericRange(values: ReadonlyArray<PlotlyCoordinate>): { min: number; max: number; count: number; nulls: number } | undefined {
    let min = Infinity;
    let max = -Infinity;
    let count = 0;
    let nulls = 0;
    for (const value of values) {
        if (value === null) {
            nulls += 1;
            continue;
        }
        if (typeof value === 'number' && Number.isFinite(value)) {
            if (value < min) {
                min = value;
            }
            if (value > max) {
                max = value;
            }
            count += 1;
        } else if (typeof value === 'string') {
            return undefined;
        }
    }
    return count > 0 ? { min, max, count, nulls } : undefined;
}

function matrixNumericRange(
    rows: ReadonlyArray<ReadonlyArray<number | null>>
): { min: number; max: number; count: number; nulls: number } | undefined {
    let min = Infinity;
    let max = -Infinity;
    let count = 0;
    let nulls = 0;
    for (const row of rows) {
        for (const value of row) {
            if (value === null) {
                nulls += 1;
                continue;
            }
            if (value < min) {
                min = value;
            }
            if (value > max) {
                max = value;
            }
            count += 1;
        }
    }
    return count > 0 ? { min, max, count, nulls } : undefined;
}

function describeRange(range: { min: number; max: number; nulls: number } | undefined, what: string): string | undefined {
    if (!range) {
        return undefined;
    }
    if (range.min === range.max) {
        return `${what} ${formatSummaryNumber(range.min)}`;
    }
    return `${what} ${formatSummaryNumber(range.min)} to ${formatSummaryNumber(range.max)}`;
}

function axisLabel(layout: NormalizedPlotlyLayout, id: string): string {
    const axis = layout.axes[id];
    return axis?.title?.text ? `${id} "${axis.title.text}"` : id;
}

function buildSummaryLines(
    data: readonly NormalizedPlotlyTrace[],
    layout: NormalizedPlotlyLayout,
    frames: readonly NormalizedPlotlyFrame[] | undefined,
    is3d: boolean,
    stats: PlotlyFigureStats,
    shortened: boolean,
    warnings: readonly string[],
    title: string | undefined
): string[] {
    const lines: string[] = [];
    if (title) {
        lines.push(`Title: ${title}`);
    }
    const kinds = Array.from(new Set(data.map((trace) => trace.type)));
    const parts = [`Plotly figure with ${data.length} trace${data.length === 1 ? '' : 's'}`];
    if (kinds.length > 0) {
        parts.push(kinds.join(', '));
    }
    if (is3d) {
        parts.push('3D');
    }
    parts.push(`${stats.samples} plotted sample${stats.samples === 1 ? '' : 's'}`);
    if (stats.heatmapCells > 0) {
        parts.push(`${stats.heatmapCells} heatmap cell${stats.heatmapCells === 1 ? '' : 's'}`);
    }
    if (shortened) {
        parts.push(`shortened from ${stats.originalSamples}`);
    }
    if (frames && frames.length > 0) {
        parts.push(`${frames.length} frame${frames.length === 1 ? '' : 's'}`);
    }
    lines.push(parts.join(', '));
    data.forEach((trace, index) => {
        const traceParts: string[] = [`Trace ${index + 1} "${trace.name || `Trace ${index + 1}`}"`, trace.type];
        if (trace.type === 'scatter' || trace.type === 'scatter3d') {
            if (trace.mode) {
                traceParts.push(trace.mode);
            }
        }
        if (trace.type === 'scatter' || trace.type === 'bar') {
            traceParts.push(`${trace.x.length} point${trace.x.length === 1 ? '' : 's'}`);
            traceParts.push(`on ${axisLabel(layout, trace.xaxis)} and ${axisLabel(layout, trace.yaxis)}`);
            const xRange = numericRange(trace.x);
            const yRange = numericRange(trace.y);
            if (xRange) {
                traceParts.push(describeRange(xRange, 'x')!);
            } else if (trace.x.length > 0) {
                traceParts.push(`${new Set(trace.x.filter((entry) => entry !== null).map(String)).size} x categories`);
            }
            if (yRange) {
                traceParts.push(describeRange(yRange, 'y')!);
            }
            if (trace.x.includes(null) || trace.y.includes(null)) {
                traceParts.push(
                    `${trace.x.filter((entry) => entry === null).length + trace.y.filter((entry) => entry === null).length} missing values`
                );
            }
            if (trace.error_x || trace.error_y) {
                const bars = [trace.error_x ? 'x' : '', trace.error_y ? 'y' : ''].filter(Boolean).join('/');
                traceParts.push(`${bars} error bars`);
            }
            if (trace.marker) {
                const marker = trace.marker;
                if (Array.isArray(marker.color) || marker.coloraxis || marker.colorscale) {
                    traceParts.push('marker color field');
                    const colorbarTitle =
                        (marker.coloraxis ? layout.coloraxes[marker.coloraxis]?.colorbar?.title?.text : undefined) ??
                        marker.colorbar?.title?.text;
                    if (colorbarTitle) {
                        traceParts.push(`color scale "${colorbarTitle}"`);
                    }
                }
            }
            if (trace.type === 'scatter' && trace.stackgroup !== undefined) {
                traceParts.push(`stack group "${trace.stackgroup}"`);
            }
        } else if (trace.type === 'heatmap') {
            traceParts.push(`${trace.z.length}×${trace.z[0]?.length ?? 0} cells`);
            traceParts.push(`on ${axisLabel(layout, trace.xaxis)} and ${axisLabel(layout, trace.yaxis)}`);
            const range = matrixNumericRange(trace.z);
            if (range) {
                traceParts.push(describeRange(range, 'z')!);
            }
            if (trace.coloraxis) {
                traceParts.push(`color axis ${trace.coloraxis}`);
                const colorbarTitle = layout.coloraxes[trace.coloraxis]?.colorbar?.title?.text ?? trace.colorbar?.title?.text;
                if (colorbarTitle) {
                    traceParts.push(`color scale "${colorbarTitle}"`);
                }
            } else if (trace.colorbar?.title?.text) {
                traceParts.push(`color scale "${trace.colorbar.title.text}"`);
            }
        } else if (trace.type === 'scatter3d') {
            traceParts.push(`${trace.x.length} point${trace.x.length === 1 ? '' : 's'}`);
            traceParts.push(`in ${trace.scene}`);
            const xRange = numericRange(trace.x);
            const yRange = numericRange(trace.y);
            const zRange = numericRange(trace.z);
            for (const [label, range] of [
                ['x', xRange],
                ['y', yRange],
                ['z', zRange]
            ] as const) {
                if (range) {
                    traceParts.push(describeRange(range, label)!);
                }
            }
        } else if (trace.type === 'surface') {
            traceParts.push(`${trace.z.length}×${trace.z[0]?.length ?? 0} grid`);
            traceParts.push(`in ${trace.scene}`);
            const range = matrixNumericRange(trace.z);
            if (range) {
                traceParts.push(describeRange(range, 'z')!);
            }
        } else {
            traceParts.push(`${trace.x.length} vertices`);
            traceParts.push(`${trace.i.length} triangles`);
            traceParts.push(`in ${trace.scene}`);
            if (trace.intensity && trace.intensity.length > 0) {
                const min = Math.min(...trace.intensity);
                const max = Math.max(...trace.intensity);
                traceParts.push(`intensity ${formatSummaryNumber(min)} to ${formatSummaryNumber(max)}`);
            }
        }
        if (trace.opacity !== undefined && trace.opacity !== 1) {
            traceParts.push(`opacity ${formatSummaryNumber(trace.opacity)}`);
        }
        lines.push(traceParts.join(', '));
    });
    if (layout.legend?.title?.text) {
        lines.push(`Legend: "${layout.legend.title.text}"`);
    }
    for (const coloraxis of Object.values(layout.coloraxes)) {
        const colorParts = [`Color axis ${coloraxis.id}`];
        if (coloraxis.colorbar?.title?.text) {
            colorParts.push(`"${coloraxis.colorbar.title.text}"`);
        }
        if (coloraxis.colorbar?.title?.text) {
            lines.push(colorParts.join(', '));
        }
    }
    const axisEntries = Object.values(layout.axes);
    for (const axis of axisEntries) {
        const axisParts: string[] = [`Axis ${axis.id}`];
        if (axis.title?.text) {
            axisParts.push(`"${axis.title.text}"`);
        }
        if (axis.type) {
            axisParts.push(axis.type);
        }
        if (axis.range) {
            axisParts.push(`range ${String(axis.range[0])} to ${String(axis.range[1])}`);
        }
        if (axis.domain) {
            axisParts.push(`domain ${formatSummaryNumber(axis.domain[0])} to ${formatSummaryNumber(axis.domain[1])}`);
        }
        if (axis.overlaying) {
            axisParts.push(`overlaying ${axis.overlaying}`);
        }
        if (axis.matches) {
            axisParts.push(`matching ${axis.matches}`);
        }
        if (axis.categoryorder && axis.categoryorder !== 'trace') {
            axisParts.push(`category order ${axis.categoryorder}`);
        }
        if (axisParts.length > 1) {
            lines.push(axisParts.join(', '));
        }
    }
    const sceneEntries = Object.values(layout.scenes);
    for (const scene of sceneEntries) {
        const sceneParts: string[] = [`Scene ${scene.id}`];
        for (const key of ['xaxis', 'yaxis', 'zaxis'] as const) {
            const axis = scene[key];
            if (axis?.title?.text) {
                sceneParts.push(`${key} "${axis.title.text}"`);
            }
            if (axis?.range) {
                sceneParts.push(`${key} range ${String(axis.range[0])} to ${String(axis.range[1])}`);
            }
            if (axis?.type) {
                sceneParts.push(`${key} ${axis.type}`);
            }
        }
        if (scene.aspectmode) {
            sceneParts.push(`aspect ${scene.aspectmode}`);
        }
        if (scene.camera) {
            sceneParts.push('static camera');
        }
        if (sceneParts.length > 1) {
            lines.push(sceneParts.join(', '));
        }
    }
    if (frames && frames.length > 0) {
        const partsFrame = [
            `Frames: ${frames.length} declarative frame${frames.length === 1 ? '' : 's'}`,
            `${stats.frameSamples} update samples`
        ];
        if (stats.frameHeatmapCells > 0) {
            partsFrame.push(`${stats.frameHeatmapCells} heatmap cells`);
        }
        if (frames.every((frame) => frame.durationMs !== undefined)) {
            const total = frames.reduce((sum, frame) => sum + (frame.durationMs ?? 0), 0);
            partsFrame.push(`total duration ${formatSummaryNumber(total)} ms`);
        }
        lines.push(partsFrame.join(', '));
    }
    if (shortened) {
        lines.push(`Shortened: showing ${stats.samples} of ${stats.originalSamples} plotted samples.`);
    }
    for (const warning of warnings) {
        lines.push(`Warning: ${warning}`);
    }
    return lines.slice(0, 96);
}

export function describePlotlyFigure(figure: NormalizedPlotlyFigure): string {
    return figure.summaryLines.join('\n');
}

export function plotlyFigureAriaLabel(figure: NormalizedPlotlyFigure): string {
    const parts: string[] = [];
    if (figure.title) {
        parts.push(figure.title);
    }
    parts.push(`Plotly figure`);
    parts.push(`${figure.traceCount} trace${figure.traceCount === 1 ? '' : 's'}`);
    if (figure.is3d) {
        parts.push('3D');
    }
    if (figure.hasFrames) {
        parts.push(`${figure.frameCount} frames`);
    }
    parts.push(`${figure.sampleCount} plotted samples`);
    const axisTitles: string[] = [];
    for (const axis of Object.values(figure.layout.axes)) {
        if (axis.title?.text) {
            axisTitles.push(axis.title.text);
        }
    }
    if (axisTitles.length > 0) {
        parts.push(`axes ${axisTitles.join(' / ')}`);
    }
    if (figure.shortened) {
        parts.push(`shortened from ${figure.stats.originalSamples} samples`);
    }
    const label = parts.join(', ');
    return label.length > 500 ? `${label.slice(0, 499)}…` : label;
}

export function plotlyExportFilename(title: string | undefined, fallback = 'plotly-figure'): string {
    const base = (title ?? '')
        .replace(/[\u0000-\u001F\u007F]/g, ' ')
        .replace(/[^A-Za-z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 80);
    return `${base.length > 0 ? base : fallback}.png`;
}

function hashValue(value: unknown, seed: number, depth = 0): number {
    let hash = seed >>> 0;
    const mix = (input: string): void => {
        for (let i = 0; i < input.length; i += 1) {
            hash ^= input.charCodeAt(i);
            hash = Math.imul(hash, 16777619) >>> 0;
        }
        hash ^= 0xff;
        hash = Math.imul(hash, 16777619) >>> 0;
    };
    if (depth > 64) {
        mix('deep');
        return hash;
    }
    if (value === null) {
        mix('null');
    } else if (value === undefined) {
        mix('undefined');
    } else if (typeof value === 'number') {
        mix(`n:${String(value)}`);
    } else if (typeof value === 'boolean') {
        mix(value ? 'b:1' : 'b:0');
    } else if (typeof value === 'string') {
        mix(`s:${value.length}:${value}`);
    } else if (Array.isArray(value)) {
        mix(`a:${value.length}`);
        for (const entry of value) {
            hash = hashValue(entry, hash, depth + 1);
        }
    } else if (isPlainObject(value)) {
        const keys = Object.keys(value).sort();
        mix(`o:${keys.length}`);
        for (const key of keys) {
            mix(key);
            hash = hashValue(value[key], hash, depth + 1);
        }
    } else {
        mix(`?:${typeof value}`);
    }
    return hash >>> 0;
}

function computeRevision(
    data: readonly NormalizedPlotlyTrace[],
    layout: NormalizedPlotlyLayout,
    frames: readonly NormalizedPlotlyFrame[] | undefined
): string {
    const payload = { data, layout, frames };
    const first = hashValue(payload, 2166136261).toString(16).padStart(8, '0');
    const second = hashValue(payload, 3735928559).toString(16).padStart(8, '0');
    return `${first}${second}`;
}

function applySampleSubset(trace: NormalizedPlotlyTrace, indices: readonly number[]): NormalizedPlotlyTrace {
    const pick = <T>(values: readonly T[] | undefined): T[] | undefined => (values ? indices.map((index) => values[index]) : undefined);
    if (trace.type === 'scatter' || trace.type === 'bar') {
        const next: Record<string, unknown> = { ...trace };
        next.x = pick(trace.x) ?? [];
        next.y = pick(trace.y) ?? [];
        if (trace.ids) {
            next.ids = pick(trace.ids);
        }
        if (trace.text && Array.isArray(trace.text) && (trace.text.length === 0 || !Array.isArray(trace.text[0]))) {
            next.text = pick(trace.text as ReadonlyArray<string | null>);
        }
        if (trace.customdata) {
            const first = trace.customdata[0];
            if (Array.isArray(first)) {
                next.customdata = pick(trace.customdata as ReadonlyArray<ReadonlyArray<CustomDatum>>);
            } else {
                next.customdata = pick(trace.customdata as ReadonlyArray<CustomDatum>);
            }
        }
        const marker = trace.marker;
        if (marker) {
            const nextMarker: Record<string, unknown> = { ...marker };
            if (Array.isArray(marker.color)) {
                nextMarker.color = pick(marker.color as ReadonlyArray<string | number>);
            }
            if (Array.isArray(marker.size)) {
                nextMarker.size = pick(marker.size);
            }
            if (Array.isArray(marker.symbol)) {
                nextMarker.symbol = pick(marker.symbol);
            }
            if (Array.isArray(marker.opacity)) {
                nextMarker.opacity = pick(marker.opacity);
            }
            if (marker.pattern) {
                nextMarker.pattern = { ...marker.pattern };
            }
            if (marker.line) {
                nextMarker.line = { ...marker.line };
            }
            next.marker = nextMarker;
        }
        if (trace.type === 'scatter' && trace.line) {
            const line = trace.line;
            const nextLine: Record<string, unknown> = { ...line };
            if (Array.isArray(line.color)) {
                nextLine.color = pick(line.color as ReadonlyArray<string>);
            }
            next.line = nextLine;
        }
        for (const key of ['error_x', 'error_y'] as const) {
            const error = trace[key];
            if (error) {
                const nextError: Record<string, unknown> = { ...error };
                if (error.array) {
                    nextError.array = pick(error.array);
                }
                if (error.arrayminus) {
                    nextError.arrayminus = pick(error.arrayminus);
                }
                next[key] = nextError;
            }
        }
        if (trace.type === 'bar' && Array.isArray(trace.width)) {
            next.width = pick(trace.width);
        }
        return next as unknown as NormalizedPlotlyTrace;
    }
    if (trace.type === 'scatter3d') {
        const next: Record<string, unknown> = { ...trace };
        next.x = pick(trace.x) ?? [];
        next.y = pick(trace.y) ?? [];
        next.z = pick(trace.z) ?? [];
        if (trace.ids) {
            next.ids = pick(trace.ids);
        }
        if (trace.text && Array.isArray(trace.text) && (trace.text.length === 0 || !Array.isArray(trace.text[0]))) {
            next.text = pick(trace.text as ReadonlyArray<string | null>);
        }
        if (trace.customdata) {
            const first = trace.customdata[0];
            if (Array.isArray(first)) {
                next.customdata = pick(trace.customdata as ReadonlyArray<ReadonlyArray<CustomDatum>>);
            } else {
                next.customdata = pick(trace.customdata as ReadonlyArray<CustomDatum>);
            }
        }
        const marker = trace.marker;
        if (marker) {
            const nextMarker: Record<string, unknown> = { ...marker };
            if (Array.isArray(marker.color)) {
                nextMarker.color = pick(marker.color as ReadonlyArray<string | number>);
            }
            if (Array.isArray(marker.size)) {
                nextMarker.size = pick(marker.size);
            }
            if (Array.isArray(marker.symbol)) {
                nextMarker.symbol = pick(marker.symbol);
            }
            if (Array.isArray(marker.opacity)) {
                nextMarker.opacity = pick(marker.opacity);
            }
            next.marker = nextMarker;
        }
        if (trace.line) {
            const nextLine: Record<string, unknown> = { ...trace.line };
            if (Array.isArray(trace.line.color)) {
                nextLine.color = pick(trace.line.color as ReadonlyArray<string>);
            }
            next.line = nextLine;
        }
        return next as unknown as NormalizedPlotlyTrace;
    }
    return trace;
}

function subsampleIndices(length: number, keep: number): number[] {
    if (keep <= 0) {
        return [];
    }
    if (keep >= length) {
        return Array.from({ length }, (_value, index) => index);
    }
    if (keep === 1) {
        return [0];
    }
    const indices: number[] = [];
    const step = (length - 1) / (keep - 1);
    let previous = -1;
    for (let i = 0; i < keep; i += 1) {
        const index = Math.min(length - 1, Math.round(i * step));
        if (index !== previous) {
            indices.push(index);
            previous = index;
        }
    }
    return indices;
}

function traceSampleWeight(trace: NormalizedPlotlyTrace): number {
    if (trace.type === 'heatmap') {
        return 0;
    }
    if (trace.type === 'surface') {
        return trace.z.length * (trace.z[0]?.length ?? 0);
    }
    if (trace.type === 'mesh3d') {
        return trace.x.length + trace.i.length;
    }
    return trace.x.length;
}

function enforceSampleCap(data: readonly NormalizedPlotlyTrace[]): {
    data: NormalizedPlotlyTrace[];
    originalSamples: number;
    shortened: boolean;
} {
    const originalSamples = data.reduce((total, trace) => total + traceSampleWeight(trace), 0);
    if (originalSamples <= PLOTLY_LIMITS.maxSamples) {
        return { data: [...data], originalSamples, shortened: false };
    }
    let shortened = false;
    let fixedSamples = 0;
    const flexible: Array<{ index: number; length: number }> = [];
    for (let i = 0; i < data.length; i += 1) {
        const trace = data[i];
        if (trace.type === 'surface' || trace.type === 'mesh3d') {
            fixedSamples += traceSampleWeight(trace);
        } else if (trace.type !== 'heatmap') {
            flexible.push({ index: i, length: trace.x.length });
        }
    }
    if (fixedSamples > PLOTLY_LIMITS.maxSamples) {
        return { data: [...data], originalSamples, shortened: true };
    }
    const remaining = Math.max(0, PLOTLY_LIMITS.maxSamples - fixedSamples);
    const active = flexible.filter((entry) => entry.length > 0);
    const keptByIndex = new Map<number, number>();
    for (const entry of flexible) {
        keptByIndex.set(entry.index, 0);
    }
    if (remaining < active.length) {
        for (let i = 0; i < active.length; i += 1) {
            keptByIndex.set(active[i].index, i < remaining ? 1 : 0);
        }
    } else {
        for (const entry of active) {
            keptByIndex.set(entry.index, 1);
        }
        let extra = remaining - active.length;
        const capacity = new Map<number, number>();
        let totalCapacity = 0;
        for (const entry of active) {
            const cap = entry.length - 1;
            capacity.set(entry.index, cap);
            totalCapacity += cap;
        }
        if (extra >= totalCapacity) {
            for (const entry of active) {
                keptByIndex.set(entry.index, entry.length);
            }
        } else if (extra > 0 && totalCapacity > 0) {
            const shares = active.map((entry) => {
                const cap = capacity.get(entry.index) ?? 0;
                const raw = (extra * cap) / totalCapacity;
                const whole = Math.min(cap, Math.floor(raw));
                return { ...entry, cap, whole, fraction: raw - whole };
            });
            let allocated = 0;
            for (const share of shares) {
                keptByIndex.set(share.index, 1 + share.whole);
                allocated += share.whole;
            }
            let leftover = extra - allocated;
            const order = [...shares].sort((a, b) => b.fraction - a.fraction || a.index - b.index);
            let cursor = 0;
            while (leftover > 0 && order.length > 0) {
                const share = order[cursor % order.length];
                const kept = keptByIndex.get(share.index) ?? 0;
                const cap = capacity.get(share.index) ?? 0;
                if (kept - 1 < cap && kept < share.length) {
                    keptByIndex.set(share.index, kept + 1);
                    leftover -= 1;
                }
                cursor += 1;
                if (cursor > order.length * (extra + 1)) {
                    break;
                }
            }
        }
    }
    const next = [...data];
    for (const entry of flexible) {
        const kept = Math.min(entry.length, keptByIndex.get(entry.index) ?? 0);
        if (kept < entry.length) {
            shortened = true;
            const indices = subsampleIndices(entry.length, kept);
            next[entry.index] = applySampleSubset(next[entry.index], indices);
        }
    }
    return { data: next, originalSamples, shortened };
}

function finalizeWarnings(ctx: NormalizeContext, warnings: readonly string[]): string[] {
    const result: string[] = [];
    if (ctx.flags.htmlStripped) {
        result.push('HTML markup was removed from Plotly text.');
    }
    if (ctx.flags.textTruncated) {
        result.push('Some Plotly text was truncated to the configured length limits.');
    }
    if (ctx.flags.missingPreserved) {
        result.push('Missing numeric values (NaN) were preserved as gaps.');
    }
    if (ctx.flags.templateSanitized) {
        result.push('Unsupported resources or URLs in the Plotly template were stripped.');
    }
    if (ctx.flags.hoverSanitized) {
        result.push('Unsupported markup in Plotly hover or text templates was removed.');
    }
    for (const warning of warnings) {
        if (!result.includes(warning)) {
            result.push(warning);
        }
    }
    for (const warning of ctx.extraWarnings) {
        if (!result.includes(warning)) {
            result.push(warning);
        }
    }
    return result;
}

/** Validate and normalize an untrusted `application/vnd.plotly.v1+json` figure. */
export function normalizePlotlyFigure(input: unknown, options?: PlotlyNormalizeOptions): PlotlyNormalizeResult {
    if (!isPlainObject(input)) {
        return fail('Plotly payload must be an object');
    }
    const scanStats: ScanStats = { nodes: 0, depth: 0, stringBytes: 0 };
    const scanError = scanInput(input, 0, scanStats);
    if (scanError) {
        return fail(scanError);
    }
    for (const key of Object.keys(input)) {
        if (key !== 'data' && key !== 'layout' && key !== 'frames' && key !== 'config') {
            return fail(`unsupported top-level Plotly field "${key}"`);
        }
    }
    if (own(input, 'config')) {
        if (!isPlainObject(input.config)) {
            return fail('Plotly config must be an object');
        }
        // Kernel config is host-only and never retained.
    }
    const ctx = createContext();
    const layoutResult = normalizeLayout(input.layout, ctx);
    if (!layoutResult.ok) {
        return layoutResult;
    }
    const refError = validateAnnotationAndShapeRefs(layoutResult.value.layout, layoutResult.value.axisIds);
    if (refError) {
        return fail(refError);
    }
    if (!own(input, 'data') || !Array.isArray(input.data) || input.data.length === 0) {
        return fail('Plotly payload has no traces');
    }
    if (input.data.length > PLOTLY_LIMITS.maxTraces) {
        return fail(`Plotly payload has too many traces (maximum ${PLOTLY_LIMITS.maxTraces})`);
    }
    const layout = layoutResult.value;
    const traces: NormalizedPlotlyTrace[] = [];
    let heatmapCells = 0;
    let fixedSamples = 0;
    for (let index = 0; index < input.data.length; index += 1) {
        const normalized = normalizeTrace(input.data[index], index, layout, ctx);
        if (!normalized.ok) {
            return normalized;
        }
        const trace = normalized.value.trace;
        if (trace.type === 'heatmap') {
            heatmapCells += normalized.value.heatmapCells;
            if (heatmapCells > PLOTLY_LIMITS.maxHeatmapCells) {
                return fail(`Plotly heatmap traces exceed the ${PLOTLY_LIMITS.maxHeatmapCells} cell limit`);
            }
        }
        if (trace.type === 'surface' || trace.type === 'mesh3d') {
            fixedSamples += traceSampleWeight(trace);
            if (fixedSamples > PLOTLY_LIMITS.maxSamples) {
                return fail(`Plotly surface/mesh traces exceed the ${PLOTLY_LIMITS.maxSamples} plotted sample limit`);
            }
        }
        traces.push(trace);
        // Materialize implicit primary axes/scene references.
        if (trace.type === 'scatter' || trace.type === 'bar' || trace.type === 'heatmap') {
            const axes = layout.layout.axes as Record<string, NormalizedPlotlyAxis>;
            if (!axes[trace.xaxis]) {
                axes[trace.xaxis] = { id: trace.xaxis };
            }
            if (!axes[trace.yaxis]) {
                axes[trace.yaxis] = { id: trace.yaxis };
            }
        } else {
            const scenes = layout.layout.scenes as Record<string, NormalizedPlotlyScene>;
            if (!scenes[trace.scene]) {
                scenes[trace.scene] = { id: trace.scene };
            }
        }
    }
    // Rebuild mutable layout maps into fresh objects so no shared Map backing
    // leaks into the normalized result.
    const finalLayout: NormalizedPlotlyLayout = {
        ...layout.layout,
        axes: { ...layout.layout.axes },
        scenes: { ...layout.layout.scenes },
        coloraxes: { ...layout.layout.coloraxes }
    };
    let framesResult: Result<{ frames?: readonly NormalizedPlotlyFrame[]; state: FrameNormalizeState }>;
    try {
        framesResult = normalizeFrames(input.frames, traces, ctx, options);
    } catch (error) {
        return fail(error instanceof Error ? error.message : 'invalid Plotly frames');
    }
    if (!framesResult.ok) {
        return framesResult;
    }
    const frames = framesResult.value.frames;
    const frameState = framesResult.value.state;
    const capped = enforceSampleCap(traces);
    const finalTraces = capped.data;
    const stats: PlotlyFigureStats = {
        traces: finalTraces.length,
        samples: finalTraces.reduce((total, trace) => total + traceSampleWeight(trace), 0),
        originalSamples: capped.originalSamples,
        heatmapCells,
        frameCount: frames?.length ?? 0,
        frameSamples: frameState.samples,
        frameHeatmapCells: frameState.cells,
        frameBytes: frameState.bytes,
        nodes: scanStats.nodes,
        depth: scanStats.depth,
        stringBytes: scanStats.stringBytes
    };
    const shortened = capped.shortened;
    const warnings: string[] = [];
    // Log-axis semantics disclosure and validation.
    const checkAxis = (axisId: string, values: ReadonlyArray<PlotlyCoordinate>): void => {
        const axis = finalLayout.axes[axisId];
        if (axis?.type !== 'log') {
            return;
        }
        for (const value of values) {
            if (typeof value === 'number' && value <= 0) {
                addWarning(ctx, `Values at or below zero are not drawn on log axis "${axisId}".`);
                return;
            }
        }
    };
    for (const trace of finalTraces) {
        if (trace.type === 'scatter' || trace.type === 'bar') {
            checkAxis(trace.xaxis, trace.x);
            checkAxis(trace.yaxis, trace.y);
        } else if (trace.type === 'heatmap') {
            if (trace.x) {
                checkAxis(trace.xaxis, trace.x);
            }
            if (trace.y) {
                checkAxis(trace.yaxis, trace.y);
            }
        }
    }
    if (shortened) {
        warnings.push(`Showing ${stats.samples} of ${stats.originalSamples} plotted samples (limit ${PLOTLY_LIMITS.maxSamples}).`);
    }
    const allWarnings = finalizeWarnings(ctx, warnings);
    const is3d = finalTraces.some((trace) => trace.type === 'scatter3d' || trace.type === 'surface' || trace.type === 'mesh3d');
    const traceKinds = Array.from(new Set(finalTraces.map((trace) => trace.type)));
    const title = finalLayout.title?.text;
    const summaryLines = buildSummaryLines(
        finalTraces,
        finalLayout,
        frames,
        is3d,
        stats,
        shortened,
        allWarnings,
        title && title.length > 0 ? title : undefined
    );
    const frameDurations =
        frames && frames.length > 0 && frames.every((frame) => frame.durationMs !== undefined)
            ? frames.map((frame) => frame.durationMs as number)
            : undefined;
    const frameDurationTotalMs = frameDurations ? frameDurations.reduce((sum, value) => sum + value, 0) : undefined;
    const figure: NormalizedPlotlyFigure = {
        kind: 'plotly',
        data: finalTraces,
        layout: finalLayout,
        ...(frames && frames.length > 0 ? { frames } : {}),
        is3d,
        hasFrames: !!frames && frames.length > 0,
        frameCount: frames?.length ?? 0,
        traceCount: finalTraces.length,
        traceKinds,
        sampleCount: stats.samples,
        heatmapCells: stats.heatmapCells,
        shortened,
        warnings: allWarnings,
        stats,
        summaryLines,
        ...(title && title.length > 0 ? { title } : {}),
        revision: computeRevision(finalTraces, finalLayout, frames),
        ...(frameDurations ? { frameDurationsMs: frameDurations } : {}),
        ...(frameDurationTotalMs !== undefined ? { frameDurationTotalMs } : {})
    };
    return { ok: true, figure };
}

// ---------------------------------------------------------------------------
// Lightweight local SVG bridge
// ---------------------------------------------------------------------------

function emptyAxisForSimple(axis: NormalizedPlotlyAxis | undefined, expected: 'x' | 'y'): boolean {
    if (!axis) {
        return true;
    }
    if (axis.type !== undefined && axis.type !== 'linear' && axis.type !== 'log' && !(expected === 'x' && axis.type === 'category')) {
        return false;
    }
    if (axis.range !== undefined) {
        return false;
    }
    if (axis.autorange !== undefined && axis.autorange !== true) {
        return false;
    }
    if (axis.domain !== undefined && (axis.domain[0] !== 0 || axis.domain[1] !== 1)) {
        return false;
    }
    if (axis.overlaying !== undefined || axis.matches !== undefined || axis.scaleanchor !== undefined || axis.scaleratio !== undefined) {
        return false;
    }
    if (axis.constrain !== undefined) {
        return false;
    }
    if (axis.showgrid === false || axis.showline === false || axis.showticklabels === false || axis.visible === false) {
        return false;
    }
    if (
        axis.tick0 !== undefined ||
        axis.dtick !== undefined ||
        axis.tickmode !== undefined ||
        axis.ticktext !== undefined ||
        axis.tickvals !== undefined ||
        axis.tickformat !== undefined ||
        axis.tickprefix !== undefined ||
        axis.ticksuffix !== undefined ||
        axis.hoverformat !== undefined ||
        axis.exponentformat !== undefined ||
        axis.separatethousands !== undefined ||
        axis.tickangle !== undefined ||
        axis.angle !== undefined
    ) {
        return false;
    }
    if (axis.categoryorder !== undefined && axis.categoryorder !== 'trace') {
        return false;
    }
    if (axis.categoryarray !== undefined) {
        return false;
    }
    if (axis.side !== undefined && axis.side !== (expected === 'x' ? 'bottom' : 'left')) {
        return false;
    }
    if (axis.anchor !== undefined && axis.anchor !== (expected === 'x' ? 'y' : 'x')) {
        return false;
    }
    return true;
}

/**
 * Project a normalized figure onto the lightweight local SVG chart model only
 * when every visible semantic feature is representable. Anything with error
 * bars, multiple axes/subplots, frames, 3D, per-point color/size encodings,
 * explicit ranges/ticks, horizontal or stacked bars, shortened samples, text
 * annotations or a colorbar unit is left to the local Plotly renderer.
 */
function simpleHeatmapCoordinatesAreFaithful(
    coords: readonly (number | string)[] | undefined,
    expectedLength: number,
    explicitCategory: boolean
): boolean {
    if (!coords) {
        return true;
    }
    if (coords.length !== expectedLength) {
        return false;
    }
    if (coords.length <= 1) {
        return true;
    }
    if (new Set(coords).size !== coords.length) {
        return false;
    }
    const allStrings = coords.every((value): value is string => typeof value === 'string');
    if (explicitCategory) {
        // Explicit category mode is the only string case the SVG category
        // layout can faithfully mirror; numeric coordinates under a category
        // axis are left to Plotly's own category handling.
        return allStrings;
    }
    if (allStrings) {
        // Without an explicit category axis Plotly auto-detects numeric strings
        // and ISO dates as linear/date axes with nonuniform spacing, which the
        // equal-spaced SVG grid would misrepresent.
        return false;
    }
    if (!coords.every((value): value is number => typeof value === 'number' && Number.isFinite(value))) {
        return false;
    }
    const firstStep = coords[1] - coords[0];
    if (!Number.isFinite(firstStep) || firstStep === 0) {
        return false;
    }
    const tolerance = Math.abs(firstStep) * 1e-6;
    for (let index = 2; index < coords.length; index += 1) {
        if (Math.abs(coords[index] - coords[index - 1] - firstStep) > tolerance) {
            return false;
        }
    }
    return true;
}

function simpleHeatmapAxisOrientationIsFaithful(
    coords: readonly (number | string)[] | undefined,
    expectedLength: number,
    axis: 'x' | 'y',
    explicitCategory: boolean
): boolean {
    if (!coords) {
        // Default coordinates are ascending indices. SVG columns run left to
        // right, but SVG rows run top to bottom; only a single row is safe.
        return axis === 'x' || expectedLength <= 1;
    }
    if (coords.length <= 1) {
        return true;
    }
    if (coords.every((value): value is string => typeof value === 'string')) {
        // Plotly category X follows trace order left-to-right when category mode
        // is explicit, while category Y runs bottom-to-top and would be
        // vertically inverted by the SVG grid.
        return axis === 'x' && explicitCategory;
    }
    if (!coords.every((value): value is number => typeof value === 'number' && Number.isFinite(value))) {
        return false;
    }
    if (axis === 'x') {
        for (let index = 1; index < coords.length; index += 1) {
            if (coords[index] <= coords[index - 1]) {
                return false;
            }
        }
        return true;
    }
    // SVG row 0 is drawn at the top; Plotly places larger Y values at the top.
    for (let index = 1; index < coords.length; index += 1) {
        if (coords[index] >= coords[index - 1]) {
            return false;
        }
    }
    return true;
}

function simpleHoverTemplateIsFaithful(hovertemplate: string): boolean {
    for (const match of hovertemplate.matchAll(/%{([^}]*)}/g)) {
        const field = match[1].trim().split(/[:[|]/, 1)[0];
        if (field !== 'x' && field !== 'y') {
            return false;
        }
    }
    return true;
}

export function plotlyFigureToSimpleChart(figure: NormalizedPlotlyFigure): ParsedChart | undefined {
    if (figure.is3d || figure.hasFrames || figure.shortened || figure.data.length === 0) {
        return undefined;
    }
    const layout = figure.layout;
    if (layout.annotations.length > 0 || layout.shapes.length > 0) {
        return undefined;
    }
    const axesKeys = Object.keys(layout.axes).filter((key) => key !== 'x' && key !== 'y');
    if (axesKeys.length > 0) {
        return undefined;
    }
    if (!emptyAxisForSimple(layout.axes.x, 'x') || !emptyAxisForSimple(layout.axes.y, 'y')) {
        return undefined;
    }
    const xTitle = layout.axes.x?.title?.text;
    const yTitle = layout.axes.y?.title?.text;
    const logX = layout.axes.x?.type === 'log';
    const logY = layout.axes.y?.type === 'log';
    const warnings = [...figure.warnings];
    const title = figure.title;
    if (figure.data.length === 1 && figure.data[0].type === 'heatmap') {
        const trace = figure.data[0];
        if (logX || logY || layout.axes.x?.type === 'date' || layout.axes.y?.type === 'date') {
            return undefined;
        }
        if (trace.visible === false || trace.visible === 'legendonly') {
            return undefined;
        }
        const colorAxis = trace.coloraxis ? layout.coloraxes[trace.coloraxis] : undefined;
        if (colorAxis?.cmin !== undefined || colorAxis?.cmax !== undefined || trace.zmin !== undefined || trace.zmax !== undefined) {
            return undefined;
        }
        if (trace.colorscale !== undefined || colorAxis?.colorscale !== undefined) {
            return undefined;
        }
        if (colorAxis?.reversescale === true || colorAxis?.autocolorscale === false || colorAxis?.cmid !== undefined) {
            return undefined;
        }
        if (trace.zsmooth !== undefined && trace.zsmooth !== false) {
            return undefined;
        }
        if ((trace.xgap !== undefined && trace.xgap !== 0) || (trace.ygap !== undefined && trace.ygap !== 0)) {
            return undefined;
        }
        if (trace.text !== undefined || trace.texttemplate !== undefined) {
            return undefined;
        }
        if (colorAxis?.colorbar?.title?.text || trace.colorbar?.title?.text) {
            return undefined;
        }
        if (trace.opacity !== undefined && trace.opacity !== 1) {
            return undefined;
        }
        const rows = trace.z.length;
        const columns = trace.z[0]?.length ?? 0;
        if (columns === 0) {
            return undefined;
        }
        // Missing cells would look identical to the minimum color in the SVG renderer.
        if (trace.z.some((row) => row.length !== columns || row.some((value) => value === null || !Number.isFinite(value)))) {
            return undefined;
        }
        const heatX = trace.x ? [...trace.x] : Array.from({ length: columns }, (_value, index) => index);
        const heatY = trace.y ? [...trace.y] : Array.from({ length: rows }, (_value, index) => index);
        if (heatX.length !== columns || heatY.length !== rows) {
            return undefined;
        }
        const xCategory = layout.axes.x?.type === 'category';
        const yCategory = layout.axes.y?.type === 'category';
        if (
            !simpleHeatmapCoordinatesAreFaithful(trace.x, columns, xCategory) ||
            !simpleHeatmapCoordinatesAreFaithful(trace.y, rows, yCategory) ||
            !simpleHeatmapAxisOrientationIsFaithful(trace.x, columns, 'x', xCategory) ||
            !simpleHeatmapAxisOrientationIsFaithful(trace.y, rows, 'y', yCategory)
        ) {
            return undefined;
        }
        if (layout.coloraxes && Object.keys(layout.coloraxes).some((id) => id !== trace.coloraxis)) {
            return undefined;
        }
        return {
            kind: 'chart',
            traces: [],
            heatmap: {
                x: heatX,
                y: heatY,
                z: trace.z.map((row) => [...row])
            },
            ...(title ? { title } : {}),
            ...(xTitle ? { xTitle } : {}),
            ...(yTitle ? { yTitle } : {}),
            shortened: false,
            warnings
        };
    }
    if (Object.keys(layout.coloraxes).length > 0) {
        return undefined;
    }
    if (layout.scenes && Object.keys(layout.scenes).length > 0) {
        return undefined;
    }
    const hasBar = figure.data.some((trace) => trace.type === 'bar');
    if (hasBar && layout.barmode !== undefined && layout.barmode !== 'group') {
        return undefined;
    }
    if (hasBar && (layout.barnorm !== undefined || layout.bargap !== undefined || layout.bargroupgap !== undefined)) {
        return undefined;
    }
    const traces: ParsedChart['traces'] = [];
    for (const trace of figure.data) {
        if (trace.type !== 'scatter' && trace.type !== 'bar') {
            return undefined;
        }
        if (trace.xaxis !== 'x' || trace.yaxis !== 'y') {
            return undefined;
        }
        if (trace.error_x || trace.error_y) {
            return undefined;
        }
        if (trace.type === 'bar' && trace.base !== undefined) {
            return undefined;
        }
        if (trace.type === 'scatter' && (trace.stackgroup !== undefined || trace.fillpattern !== undefined)) {
            return undefined;
        }
        if (trace.visible === false || trace.visible === 'legendonly') {
            return undefined;
        }
        if (trace.opacity !== undefined && trace.opacity !== 1) {
            return undefined;
        }
        if (trace.text !== undefined || trace.texttemplate !== undefined) {
            return undefined;
        }
        // The simplified chart model only represents coordinate hover values, not custom data.
        if (
            trace.customdata !== undefined ||
            (trace.hovertemplate !== undefined && !simpleHoverTemplateIsFaithful(trace.hovertemplate)) ||
            (trace.hoverinfo !== undefined && trace.hoverinfo !== 'all')
        ) {
            return undefined;
        }
        if (trace.marker) {
            if (
                Array.isArray(trace.marker.color) ||
                Array.isArray(trace.marker.size) ||
                Array.isArray(trace.marker.symbol) ||
                Array.isArray(trace.marker.opacity) ||
                trace.marker.sizeref !== undefined ||
                trace.marker.sizemode !== undefined ||
                trace.marker.coloraxis !== undefined ||
                trace.marker.colorscale !== undefined ||
                trace.marker.cmin !== undefined ||
                trace.marker.cmax !== undefined ||
                trace.marker.cmid !== undefined ||
                trace.marker.reversescale !== undefined ||
                trace.marker.autocolorscale !== undefined ||
                trace.marker.showscale !== undefined ||
                trace.marker.colorbar !== undefined ||
                (trace.marker.pattern?.shape !== undefined && trace.marker.pattern.shape.length > 0)
            ) {
                return undefined;
            }
        }
        if (trace.type === 'scatter') {
            if ((trace.mode ?? '').includes('text')) {
                return undefined;
            }
            if (trace.fill !== undefined && trace.fill !== 'none') {
                return undefined;
            }
            if (trace.connectgaps === true) {
                return undefined;
            }
            if (trace.orientation === 'h') {
                return undefined;
            }
            if (trace.line) {
                if (Array.isArray(trace.line.color)) {
                    return undefined;
                }
                if (trace.line.shape !== undefined && trace.line.shape !== 'linear') {
                    return undefined;
                }
                if (trace.line.dash !== undefined && trace.line.dash !== 'solid') {
                    return undefined;
                }
            }
            if (!trace.x.every((value) => value === null || typeof value === 'number' || typeof value === 'string')) {
                return undefined;
            }
            if (!trace.y.every((value) => value === null || typeof value === 'number' || typeof value === 'string')) {
                return undefined;
            }
            if (trace.y.some((value) => typeof value === 'string')) {
                return undefined;
            }
            const effectiveMode = trace.mode ?? (trace.x.length < 20 ? 'lines+markers' : 'lines');
            if (!['lines', 'markers', 'lines+markers'].includes(effectiveMode)) {
                return undefined;
            }
            traces.push({
                name: trace.name,
                type: 'scatter',
                mode: effectiveMode,
                x: trace.x.map((value) => (value === null ? null : value)),
                y: trace.y.map((value) => (typeof value === 'number' && Number.isFinite(value) ? value : null)),
                numericX:
                    trace.x.every((value) => value === null || typeof value === 'number') &&
                    trace.x.some((value) => typeof value === 'number')
            });
        } else {
            if (trace.orientation !== 'v') {
                return undefined;
            }
            if (trace.width !== undefined) {
                return undefined;
            }
            if (trace.marker?.color !== undefined && Array.isArray(trace.marker.color)) {
                return undefined;
            }
            if (trace.x.some((value) => typeof value === 'string') && trace.x.some((value) => typeof value === 'number')) {
                return undefined;
            }
            if (trace.y.some((value) => typeof value !== 'number' && value !== null)) {
                return undefined;
            }
            traces.push({
                name: trace.name,
                type: 'bar',
                mode: 'bar',
                x: trace.x.map((value) => (value === null ? null : value)),
                y: trace.y.map((value) => (typeof value === 'number' && Number.isFinite(value) ? value : null)),
                numericX:
                    trace.x.every((value) => value === null || typeof value === 'number') &&
                    trace.x.some((value) => typeof value === 'number')
            });
        }
    }
    return {
        kind: 'chart',
        traces,
        ...(title ? { title } : {}),
        ...(xTitle ? { xTitle } : {}),
        ...(yTitle ? { yTitle } : {}),
        logX,
        logY,
        shortened: false,
        warnings
    };
}
