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
 * Local SVG chart rendering for bounded Plotly projections.
 *
 * No Plotly runtime, webview, CDN or saved HTML is used. Heatmaps and sample
 * series are bounded before drawing; line dash patterns and legend text carry
 * series identity in addition to color. A keyboard sample readout and the
 * chart -> table toggle keep plain data reachable.
 *
 * @module nuke-notebook/browser/results
 */

import * as React from '@theia/core/shared/react';
import { chartToTable } from './notebook-chart-table';
import type { ParsedChart, ParsedTable, TableColumn } from './notebook-chart-table';
import {
    buildChartViewData,
    collectChartSamples,
    computeLinearTicks,
    computeLogTicks,
    formatChartTick,
    formatSampleEntry,
    sampleIndices
} from './notebook-results-widget-model';
import type { ChartTraceView, ChartViewData } from './notebook-results-widget-model';
import { NotebookTableView } from './notebook-table-view';

export interface NotebookChartSvgProps {
    readonly chart: ParsedChart;
    readonly height?: number;
    readonly ariaLabel?: string;
    readonly initialWidth?: number;
    /** Omit the in-SVG title when the host card already shows it in a header. */
    readonly hideTitle?: boolean;
    /** Tighter margins for embedded cards; default dock geometry stays unchanged. */
    readonly compact?: boolean;
}

function seriesClass(index: number): string {
    return `nuke-notebook-chart-series nuke-notebook-chart-series-${index % 6}`;
}

function collectFiniteY(view: ChartViewData): number[] {
    const values: number[] = [];
    for (const trace of view.traces) {
        for (const value of trace.y) {
            if (typeof value === 'number' && Number.isFinite(value)) {
                values.push(value);
            }
        }
    }
    return values;
}

function collectXValues(view: ChartViewData): { numeric: boolean; numbers: number[]; categories: string[] } {
    const numbers: number[] = [];
    const categories: string[] = [];
    const seen = new Set<string>();
    const allNumeric = view.traces.length > 0 && view.traces.every((trace) => trace.numericX);
    for (const trace of view.traces) {
        for (const value of trace.x) {
            if (allNumeric && typeof value === 'number' && Number.isFinite(value)) {
                numbers.push(value);
            } else if (!allNumeric) {
                const label = value === null || value === undefined ? '∅' : String(value);
                if (!seen.has(label)) {
                    seen.add(label);
                    categories.push(label);
                }
            }
        }
    }
    return { numeric: allNumeric && numbers.length > 0, numbers, categories };
}

function traceSegments(
    trace: ChartTraceView,
    xAt: (value: number | string | null) => number | undefined,
    yAt: (value: number | null) => number | undefined
): Array<Array<{ x: number; y: number; index: number }>> {
    const segments: Array<Array<{ x: number; y: number; index: number }>> = [];
    let current: Array<{ x: number; y: number; index: number }> = [];
    for (let index = 0; index < trace.x.length; index += 1) {
        const x = xAt(trace.x[index]);
        const y = yAt(trace.y[index]);
        if (x === undefined || y === undefined) {
            if (current.length > 0) {
                segments.push(current);
                current = [];
            }
            continue;
        }
        current.push({ x, y, index });
    }
    if (current.length > 0) {
        segments.push(current);
    }
    return segments;
}

/** Pure local SVG renderer for parsed scatter, line, bar and bounded heatmap charts. */
export function NotebookChartSvg(props: NotebookChartSvgProps): React.ReactElement {
    const { chart, height = 260, initialWidth = 560, hideTitle = false, compact = false } = props;
    const view = React.useMemo(() => buildChartViewData(chart), [chart]);
    const samples = React.useMemo(() => collectChartSamples(view), [view]);
    const [width, setWidth] = React.useState(initialWidth);
    const [sampleIndex, setSampleIndex] = React.useState(0);
    const wrapperRef = React.useRef<HTMLDivElement | null>(null);

    React.useEffect(() => {
        setSampleIndex(0);
    }, [view]);

    React.useEffect(() => {
        if (samples.length === 0) {
            setSampleIndex(0);
        } else if (sampleIndex >= samples.length) {
            setSampleIndex(samples.length - 1);
        }
    }, [samples.length, sampleIndex]);

    React.useEffect(() => {
        const element = wrapperRef.current;
        if (!element || typeof ResizeObserver === 'undefined') {
            return undefined;
        }
        const observer = new ResizeObserver((entries) => {
            const entry = entries[0];
            const nextWidth = entry?.contentRect?.width;
            if (typeof nextWidth === 'number' && Number.isFinite(nextWidth) && nextWidth > 0) {
                const bounded = Math.max(220, Math.min(1_400, Math.floor(nextWidth)));
                setWidth((previous) => (Math.abs(previous - bounded) >= 2 ? bounded : previous));
            }
        });
        observer.observe(element);
        return () => observer.disconnect();
    }, []);

    const chartWidth = Math.max(220, width);
    const margins = compact
        ? { left: 58, right: 18, top: chart.yTitle ? 26 : 16, bottom: chart.xTitle ? 44 : 30 }
        : { left: 58, right: 18, top: 30, bottom: 46 };
    const plotWidth = Math.max(60, chartWidth - margins.left - margins.right);
    const plotHeight = Math.max(60, height - margins.top - margins.bottom);
    const left = margins.left;
    const top = margins.top;
    const right = left + plotWidth;
    const bottom = top + plotHeight;
    const xData = React.useMemo(() => collectXValues(view), [view]);
    const yValues = React.useMemo(() => collectFiniteY(view), [view]);
    const hasHeatmapOnly = !!view.heatmap && view.traces.length === 0;
    const heatValues = React.useMemo(() => {
        if (!view.heatmap) {
            return [] as number[];
        }
        const values: number[] = [];
        for (const row of view.heatmap.z) {
            for (const value of row) {
                if (typeof value === 'number' && Number.isFinite(value)) {
                    values.push(value);
                }
            }
        }
        return values;
    }, [view]);

    const logX = !!chart.logX && xData.numeric && xData.numbers.some((value) => value > 0);
    const logY = !!chart.logY && yValues.some((value) => value > 0);
    const xMinLinear = xData.numeric ? Math.min(...xData.numbers) : 0;
    const xMaxLinear = xData.numeric ? Math.max(...xData.numbers) : Math.max(1, xData.categories.length - 1);
    const positiveX = logX ? xData.numbers.filter((value) => value > 0) : [];
    const xMin = logX ? Math.min(...positiveX) : xMinLinear;
    const xMax = logX ? Math.max(...positiveX) : xMaxLinear;
    const numericY = yValues.filter((value) => (logY ? value > 0 : true));
    let yMin = numericY.length > 0 ? Math.min(...numericY) : 0;
    let yMax = numericY.length > 0 ? Math.max(...numericY) : 1;
    const hasBars = view.traces.some((trace) => trace.mode === 'bar');
    if (hasBars && !logY) {
        yMin = Math.min(yMin, 0);
        yMax = Math.max(yMax, 0);
    }
    if (yMin === yMax) {
        const delta = Math.abs(yMin) > 0 ? Math.abs(yMin) * 0.1 : 1;
        yMin -= delta;
        yMax += delta;
        if (logY && yMin <= 0) {
            yMin = yMax / 10;
        }
    }
    const xSpan = xMax - xMin || 1;
    const ySpan = yMax - yMin || 1;
    const categoryIndex = new Map<string, number>();
    xData.categories.forEach((label, index) => categoryIndex.set(label, index));

    const xAt = (value: number | string | null): number | undefined => {
        if (xData.numeric) {
            if (typeof value !== 'number' || !Number.isFinite(value)) {
                return undefined;
            }
            if (logX) {
                if (value <= 0) {
                    return undefined;
                }
                const min = Math.log10(xMin);
                const max = Math.log10(xMax);
                const span = max - min || 1;
                return left + ((Math.log10(value) - min) / span) * plotWidth;
            }
            return left + ((value - xMin) / xSpan) * plotWidth;
        }
        const label = value === null || value === undefined ? '∅' : String(value);
        const index = categoryIndex.get(label);
        if (index === undefined) {
            return undefined;
        }
        const span = Math.max(1, xData.categories.length);
        return left + ((index + 0.5) / span) * plotWidth;
    };
    const yAt = (value: number | null): number | undefined => {
        if (typeof value !== 'number' || !Number.isFinite(value)) {
            return undefined;
        }
        if (logY) {
            if (value <= 0) {
                return undefined;
            }
            const min = Math.log10(yMin);
            const max = Math.log10(yMax);
            const span = max - min || 1;
            return top + plotHeight - ((Math.log10(value) - min) / span) * plotHeight;
        }
        return top + plotHeight - ((value - yMin) / ySpan) * plotHeight;
    };

    const xTicks = React.useMemo(() => {
        if (!xData.numeric) {
            const count = Math.min(6, xData.categories.length);
            if (count === 0) {
                return [] as Array<{ position: number; label: string }>;
            }
            const indices = sampleIndices(xData.categories.length, count);
            const span = Math.max(1, xData.categories.length);
            return indices.map((index) => ({
                position: left + ((index + 0.5) / span) * plotWidth,
                label: xData.categories[index]
            }));
        }
        const ticks = logX ? computeLogTicks(xMin, xMax) : computeLinearTicks(xMin, xMax, 5);
        return ticks
            .map((value) => {
                const position = xAt(value);
                return position === undefined ? undefined : { position, label: formatChartTick(value) };
            })
            .filter((entry): entry is { position: number; label: string } => entry !== undefined);
    }, [xData, logX, xMin, xMax, left, plotWidth]);

    const yTicks = React.useMemo(() => {
        if (hasHeatmapOnly) {
            return [] as Array<{ position: number; label: string }>;
        }
        const ticks = logY ? computeLogTicks(yMin, yMax) : computeLinearTicks(yMin, yMax, 5);
        return ticks
            .map((value) => {
                const position = yAt(value);
                return position === undefined ? undefined : { position, label: formatChartTick(value) };
            })
            .filter((entry): entry is { position: number; label: string } => entry !== undefined);
    }, [hasHeatmapOnly, logY, yMin, yMax, top, plotHeight]);

    const barSlots = xData.numeric ? new Set(xData.numbers).size : Math.max(1, xData.categories.length);
    const barWidth = Math.max(1, Math.min(42, ((plotWidth / Math.max(1, barSlots)) * 0.68) / Math.max(1, view.traces.length)));
    const heatLegend = view.heatmap && heatValues.length > 0 ? { min: Math.min(...heatValues), max: Math.max(...heatValues) } : undefined;

    const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
        if (samples.length === 0) {
            return;
        }
        if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
            event.preventDefault();
            setSampleIndex((index) => Math.min(samples.length - 1, index + 1));
        } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
            event.preventDefault();
            setSampleIndex((index) => Math.max(0, index - 1));
        } else if (event.key === 'Home') {
            event.preventDefault();
            setSampleIndex(0);
        } else if (event.key === 'End') {
            event.preventDefault();
            setSampleIndex(samples.length - 1);
        }
    };

    const ariaLabel =
        props.ariaLabel ?? `${chart.title ? `${chart.title}: ` : ''}${view.summary}${view.sampled ? '. Drawing is sampled.' : ''}`;
    const sampledTotal = view.traces.reduce((total, trace) => total + trace.originalCount, 0);

    return (
        <figure className="nuke-notebook-chart">
            <div
                ref={wrapperRef}
                className="nuke-notebook-chart-viewport"
                tabIndex={0}
                role="group"
                aria-label="Chart sample inspection"
                onKeyDown={handleKeyDown}
            >
                <svg
                    className="nuke-notebook-chart-svg"
                    viewBox={`0 0 ${chartWidth} ${height}`}
                    role="img"
                    aria-label={ariaLabel}
                    focusable="false"
                >
                    {hasHeatmapOnly && view.heatmap && heatLegend ? (
                        <g className="nuke-notebook-chart-heatmap">
                            {view.heatmap.z.map((row, rowIndex) =>
                                row.map((value, columnIndex) => {
                                    const columns = Math.max(1, view.heatmap?.z[rowIndex]?.length ?? 0);
                                    const rowsCount = Math.max(1, view.heatmap?.z.length ?? 0);
                                    const cellWidth = plotWidth / columns;
                                    const cellHeight = plotHeight / rowsCount;
                                    const normalized =
                                        typeof value === 'number' && Number.isFinite(value) && heatLegend.max > heatLegend.min
                                            ? Math.max(0, Math.min(1, (value - heatLegend.min) / (heatLegend.max - heatLegend.min)))
                                            : 0;
                                    return (
                                        <rect
                                            key={`${rowIndex}:${columnIndex}`}
                                            x={left + columnIndex * cellWidth}
                                            y={top + rowIndex * cellHeight}
                                            width={Math.max(0.5, cellWidth)}
                                            height={Math.max(0.5, cellHeight)}
                                            className="nuke-notebook-chart-heat-cell"
                                            style={{ fillOpacity: 0.12 + normalized * 0.88 }}
                                        />
                                    );
                                })
                            )}
                            {view.heatmap.x.length > 0 && (
                                <text x={left} y={bottom + 16} className="nuke-notebook-chart-tick">
                                    {String(view.heatmap.x[0])}
                                </text>
                            )}
                            {view.heatmap.x.length > 1 && (
                                <text x={right} y={bottom + 16} textAnchor="end" className="nuke-notebook-chart-tick">
                                    {String(view.heatmap.x[view.heatmap.x.length - 1])}
                                </text>
                            )}
                            <text x={left - 8} y={top + 4} textAnchor="end" className="nuke-notebook-chart-tick">
                                {String(view.heatmap.y[0] ?? '')}
                            </text>
                            <text x={left - 8} y={bottom} textAnchor="end" className="nuke-notebook-chart-tick">
                                {String(view.heatmap.y[view.heatmap.y.length - 1] ?? '')}
                            </text>
                        </g>
                    ) : (
                        <g className="nuke-notebook-chart-plot">
                            <rect x={left} y={top} width={plotWidth} height={plotHeight} className="nuke-notebook-chart-plot-bg" />
                            {yTicks.map((tick) => (
                                <g key={`y-${tick.label}-${tick.position}`}>
                                    <line x1={left} x2={right} y1={tick.position} y2={tick.position} className="nuke-notebook-chart-grid" />
                                    <text x={left - 8} y={tick.position + 4} textAnchor="end" className="nuke-notebook-chart-tick">
                                        {tick.label}
                                    </text>
                                </g>
                            ))}
                            {xTicks.map((tick) => (
                                <g key={`x-${tick.label}-${tick.position}`}>
                                    <line x1={tick.position} x2={tick.position} y1={top} y2={bottom} className="nuke-notebook-chart-grid" />
                                    <text x={tick.position} y={bottom + 16} textAnchor="middle" className="nuke-notebook-chart-tick">
                                        {tick.label.length > 14 ? `${tick.label.slice(0, 11)}...` : tick.label}
                                    </text>
                                </g>
                            ))}
                            <line x1={left} x2={left} y1={top} y2={bottom} className="nuke-notebook-chart-axis" />
                            <line x1={left} x2={right} y1={bottom} y2={bottom} className="nuke-notebook-chart-axis" />
                            {view.traces.map((trace) =>
                                trace.mode === 'bar'
                                    ? trace.x.map((xValue, index) => {
                                          const x = xAt(xValue);
                                          const y = yAt(trace.y[index]);
                                          if (x === undefined || y === undefined) {
                                              return null;
                                          }
                                          const zeroY = yAt(0) ?? bottom;
                                          const barTop = Math.min(y, zeroY);
                                          const barHeight = Math.max(1, Math.abs(zeroY - y));
                                          const offset = (trace.traceIndex - (view.traces.length - 1) / 2) * barWidth;
                                          return (
                                              <rect
                                                  key={`bar-${trace.traceIndex}-${index}`}
                                                  x={x + offset - barWidth / 2}
                                                  y={barTop}
                                                  width={barWidth}
                                                  height={barHeight}
                                                  className={`${seriesClass(trace.traceIndex)} nuke-notebook-chart-bar`}
                                              />
                                          );
                                      })
                                    : null
                            )}
                            {view.traces.map((trace) => {
                                if (trace.mode === 'bar') {
                                    return null;
                                }
                                const segments = traceSegments(trace, xAt, yAt);
                                const showLines = trace.mode.includes('lines');
                                const showMarkers = trace.mode.includes('markers');
                                return (
                                    <g key={`trace-${trace.traceIndex}`}>
                                        {showLines &&
                                            segments.map((segment, segmentIndex) =>
                                                segment.length > 1 ? (
                                                    <polyline
                                                        key={`segment-${trace.traceIndex}-${segmentIndex}`}
                                                        points={segment.map((point) => `${point.x},${point.y}`).join(' ')}
                                                        fill="none"
                                                        strokeDasharray={trace.dash || undefined}
                                                        className={seriesClass(trace.traceIndex)}
                                                    />
                                                ) : null
                                            )}
                                        {(showMarkers || !showLines) &&
                                            segments.map((segment) =>
                                                segment.map((point) => (
                                                    <circle
                                                        key={`point-${trace.traceIndex}-${point.index}`}
                                                        cx={point.x}
                                                        cy={point.y}
                                                        r={3}
                                                        className={seriesClass(trace.traceIndex)}
                                                    />
                                                ))
                                            )}
                                    </g>
                                );
                            })}
                            {!hideTitle && chart.title && (
                                <text x={left} y={18} className="nuke-notebook-chart-title">
                                    {chart.title}
                                </text>
                            )}
                            {chart.yTitle && (
                                <text x={left} y={top - 10} className="nuke-notebook-chart-label">
                                    {chart.yTitle}
                                </text>
                            )}
                            {chart.xTitle && (
                                <text x={left + plotWidth / 2} y={height - 8} textAnchor="middle" className="nuke-notebook-chart-label">
                                    {chart.xTitle}
                                </text>
                            )}
                        </g>
                    )}
                </svg>
            </div>
            <figcaption className="nuke-notebook-chart-summary">
                {view.summary}
                {sampledTotal > 0 ? ` · ${sampledTotal} parsed samples` : ''}
            </figcaption>
            {view.traces.length > 0 && (
                <ul className="nuke-notebook-chart-legend" aria-label="Chart legend">
                    {view.traces.map((trace) => (
                        <li key={`legend-${trace.traceIndex}`} className="nuke-notebook-chart-legend-item">
                            <svg width="32" height="12" aria-hidden="true" className="nuke-notebook-chart-legend-swatch">
                                <line
                                    x1="1"
                                    y1="6"
                                    x2="31"
                                    y2="6"
                                    strokeDasharray={trace.dash || undefined}
                                    className={seriesClass(trace.traceIndex)}
                                />
                                {trace.mode.includes('markers') && (
                                    <circle cx="16" cy="6" r="3" className={seriesClass(trace.traceIndex)} />
                                )}
                            </svg>
                            <span className="nuke-notebook-chart-legend-label">{trace.name}</span>
                            {trace.sampled && <span className="nuke-notebook-chart-flag">sampled for drawing</span>}
                            {view.shortened && <span className="nuke-notebook-chart-flag">shortened</span>}
                        </li>
                    ))}
                </ul>
            )}
            {heatLegend && (
                <p className="nuke-notebook-chart-heat-legend">
                    Heatmap scale: {formatChartTick(heatLegend.min)} to {formatChartTick(heatLegend.max)}
                    {view.heatmap?.sampledRows || view.heatmap?.sampledColumns ? ' (sampled for drawing)' : ''}
                </p>
            )}
            <p className="nuke-notebook-chart-sample" aria-live="polite">
                {samples.length > 0
                    ? `${formatSampleEntry(samples[sampleIndex])} · sample ${Math.min(sampleIndex + 1, samples.length)} of ${samples.length}. Use Left/Right arrow keys to inspect.`
                    : 'No drawable numeric samples.'}
            </p>
            {view.warnings.length > 0 && (
                <ul className="nuke-notebook-chart-warnings" aria-label="Chart warnings">
                    {view.warnings.map((warning) => (
                        <li key={warning}>{warning}</li>
                    ))}
                </ul>
            )}
        </figure>
    );
}

export interface NotebookChartPanelProps {
    readonly chart: ParsedChart;
    readonly identityKey?: string;
    readonly viewMode?: 'chart' | 'table';
    readonly onViewModeChange?: (mode: 'chart' | 'table') => void;
    readonly onExportCsv?: (
        rows: readonly Record<string, unknown>[],
        columns: readonly TableColumn[],
        options: { spreadsheetSafe: boolean }
    ) => void | Promise<void>;
    readonly onNotice?: (message: string, kind: 'info' | 'warning') => void;
    readonly caption?: string;
}

/** Chart viewer with an explicit chart <-> table route for unambiguous numeric charts. */
export function NotebookChartPanel(props: NotebookChartPanelProps): React.ReactElement {
    const table = React.useMemo<ParsedTable | undefined>(() => chartToTable(props.chart), [props.chart]);
    const [internalMode, setInternalMode] = React.useState<'chart' | 'table'>('chart');
    const mode = props.viewMode ?? internalMode;
    const changeMode = (next: 'chart' | 'table'): void => {
        if (props.onViewModeChange) {
            props.onViewModeChange(next);
        }
        if (props.viewMode === undefined) {
            setInternalMode(next);
        }
    };
    return (
        <div className="nuke-notebook-chart-panel" data-identity={props.identityKey ?? ''}>
            {table && (
                <div className="nuke-notebook-preview-actions">
                    <button
                        type="button"
                        className="nuke-notebook-link-button"
                        aria-pressed={mode === 'table'}
                        onClick={() => changeMode(mode === 'table' ? 'chart' : 'table')}
                    >
                        {mode === 'table' ? 'Show chart' : 'Show data table'}
                    </button>
                </div>
            )}
            {mode === 'table' && table ? (
                <NotebookTableView
                    table={table}
                    identityKey={props.identityKey}
                    caption={props.caption ?? 'Chart data table'}
                    onExportCsv={props.onExportCsv}
                    onNotice={props.onNotice}
                />
            ) : (
                <NotebookChartSvg chart={props.chart} />
            )}
        </div>
    );
}
