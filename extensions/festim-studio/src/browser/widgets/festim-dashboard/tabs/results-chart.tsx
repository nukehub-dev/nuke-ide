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
 * Lightweight SVG line chart for Results. It renders one or more series on a
 * shared axis with a legend when a second series is present. The single-series
 * path keeps the original theme-colored stroke and point markers; derived
 * series carry stable palette colors keyed by their saved id so removing one
 * never reshuffles the others.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import * as React from '@theia/core/shared/react';

/** Stable palette for derived series; the primary series keeps the theme color. */
export const FESTIM_CHART_SERIES_COLORS = ['#e8893a', '#3fa97a', '#b86bd1', '#d05a6e'] as const;

/** One plotted line. */
export interface FestimChartSeries {
    /** Stable key for React rendering. */
    key: string;
    /** Legend label. */
    label: string;
    /** Explicit stroke color; the primary series omits it to use the theme accent. */
    color?: string;
    /** Points in plotting order. */
    points: ReadonlyArray<{ t: number; value: number }>;
}

/** Color for a saved derived series; stable across add/remove of other series. */
export function derivedSeriesChartColor(id: number): string {
    const safe = Number.isFinite(id) ? Math.max(1, Math.trunc(id)) : 1;
    return FESTIM_CHART_SERIES_COLORS[(safe - 1) % FESTIM_CHART_SERIES_COLORS.length];
}

/** Theme accent used when a series carries no explicit color. */
const PRIMARY_STROKE = 'var(--theia-focusBorder)';

export interface NativeCsvChartProps {
    /** Series to draw on the shared time/coordinate axis. */
    series: readonly FestimChartSeries[];
    /** X-axis title (`t (s)` or `x (m)`). */
    xLabel: string;
    /** Y-axis title. */
    yLabel: string;
}

/** Native SVG line chart with a legend for multi-series results. */
export function NativeCsvChart({ series, xLabel, yLabel }: NativeCsvChartProps): React.ReactElement {
    const plotted = series.filter((entry) => entry.points.length > 0);
    const width = 680;
    const height = 260;
    const left = 88;
    const right = 20;
    const top = 18;
    const bottom = 52;
    const plotWidth = width - left - right;
    const plotHeight = height - top - bottom;
    const xs = plotted.flatMap((entry) => entry.points.map((point) => point.t));
    const ys = plotted.flatMap((entry) => entry.points.map((point) => point.value));
    const xMin = xs.length > 0 ? Math.min(...xs) : 0;
    const xMax = xs.length > 0 ? Math.max(...xs) : 1;
    const yMin = ys.length > 0 ? Math.min(...ys) : 0;
    const yMax = ys.length > 0 ? Math.max(...ys) : 1;
    const xSpan = xMax - xMin || 1;
    const ySpan = yMax - yMin || 1;
    const xAt = (value: number): number => left + ((value - xMin) / xSpan) * plotWidth;
    const yAt = (value: number): number => top + plotHeight - ((value - yMin) / ySpan) * plotHeight;
    const formatTick = (value: number): string => {
        const magnitude = Math.abs(value);
        if (magnitude !== 0 && (magnitude >= 1e4 || magnitude < 1e-3)) {
            return value.toExponential(1);
        }
        return Number(value.toPrecision(3)).toString();
    };
    // A half-span increment can collapse into the endpoint at large magnitudes
    // (the gap falls below the double's ULP), so drop repeated tick values.
    const uniqueTicks = (values: number[]): number[] => [...new Set(values)];
    const xTicks = uniqueTicks([xMin, xMin + xSpan / 2, xMax]);
    const yTicks = uniqueTicks([yMin, yMin + ySpan / 2, yMax]);
    const totalPoints = plotted.reduce((total, entry) => total + entry.points.length, 0);
    const legend = plotted.map((entry) => ({
        ...entry,
        stroke: entry.color ?? PRIMARY_STROKE
    }));
    const accessibleLabel =
        plotted.length > 1
            ? `${plotted.length} series (${plotted.map((entry) => entry.label).join(', ')}) versus ${xLabel}`
            : `${yLabel} versus ${xLabel}`;
    return (
        <figure className="festim-chart">
            <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={accessibleLabel} className="festim-chart-svg">
                {xTicks.map((tick) => (
                    <line
                        key={`x-grid-${tick}`}
                        x1={xAt(tick)}
                        x2={xAt(tick)}
                        y1={top}
                        y2={top + plotHeight}
                        className="festim-chart-grid"
                    />
                ))}
                {yTicks.map((tick) => (
                    <line
                        key={`y-grid-${tick}`}
                        x1={left}
                        x2={left + plotWidth}
                        y1={yAt(tick)}
                        y2={yAt(tick)}
                        className="festim-chart-grid"
                    />
                ))}
                <line x1={left} x2={left} y1={top} y2={top + plotHeight} className="festim-chart-axis" />
                <line x1={left} x2={left + plotWidth} y1={top + plotHeight} y2={top + plotHeight} className="festim-chart-axis" />
                {legend.map((entry) => {
                    const points = entry.points.map((point) => `${xAt(point.t)},${yAt(point.value)}`);
                    return (
                        <g key={entry.key}>
                            <polyline
                                points={points.join(' ')}
                                fill="none"
                                strokeWidth="2"
                                className="festim-chart-line"
                                style={entry.color !== undefined ? { stroke: entry.color } : undefined}
                            />
                            {plotted.length === 1 &&
                                entry.points.length <= 24 &&
                                entry.points.map((point, index) => (
                                    <circle
                                        key={index}
                                        cx={xAt(point.t)}
                                        cy={yAt(point.value)}
                                        r="2"
                                        className="festim-chart-point"
                                        style={entry.color !== undefined ? { fill: entry.color } : undefined}
                                    />
                                ))}
                        </g>
                    );
                })}
                {xTicks.map((tick) => (
                    <text key={`x-label-${tick}`} x={xAt(tick)} y={top + plotHeight + 18} textAnchor="middle" className="festim-chart-tick">
                        {formatTick(tick)}
                    </text>
                ))}
                {yTicks.map((tick) => (
                    <text key={`y-label-${tick}`} x={left - 8} y={yAt(tick) + 4} textAnchor="end" className="festim-chart-tick">
                        {formatTick(tick)}
                    </text>
                ))}
                <text
                    x={16}
                    y={top + plotHeight / 2}
                    transform={`rotate(-90 16 ${top + plotHeight / 2})`}
                    textAnchor="middle"
                    className="festim-chart-axis-title"
                >
                    {yLabel.length > 52 ? `${yLabel.slice(0, 49)}…` : yLabel}
                </text>
                <text x={left + plotWidth / 2} y={height - 8} textAnchor="middle" className="festim-chart-axis-title">
                    {xLabel}
                </text>
            </svg>
            {legend.length > 1 && (
                <ul className="festim-chart-legend" aria-label="Chart series">
                    {legend.map((entry) => (
                        <li className="festim-chart-legend-item" key={`legend-${entry.key}`}>
                            <span className="festim-chart-legend-swatch" style={{ backgroundColor: entry.stroke }} aria-hidden="true" />
                            <span className="festim-chart-legend-label">{entry.label}</span>
                        </li>
                    ))}
                </ul>
            )}
            <figcaption className="festim-chart-caption">
                {plotted.length > 1 ? `${plotted.length} series · ${totalPoints} points` : `${yLabel} vs ${xLabel} (${totalPoints} rows)`}
            </figcaption>
        </figure>
    );
}
