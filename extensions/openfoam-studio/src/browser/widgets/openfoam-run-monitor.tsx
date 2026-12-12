// *****************************************************************************
// Copyright (C) 2024 NukeHub and others.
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
 * Props-only OpenFOAM run monitor.
 *
 * The component receives one primary attempt history and an optional pinned
 * overlay, merges them only on compatible axes and units, and reports an exact
 * `{ runId, write, quantity, region }` target for a written sample. The host
 * widget owns data loading, polling, and opening the Visualizer; this surface
 * owns chart presentation, zoom, series selection, and accessibility.
 *
 * @module openfoam-studio/browser/widgets
 */

import * as React from '@theia/core/shared/react';
import { NukeBadge, NukeEmptyState, NukeFormRow, NukeSection, NukeSelect, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type { FfnRunFieldsResult, SavedFfnRun } from '../../common/openfoam-studio-protocol';
import type {
    OpenFOAMHistoryAxis,
    OpenFOAMHistoryCoverage,
    OpenFOAMHistorySeries,
    OpenFOAMHistorySeriesSamples,
    OpenFOAMHistorySample,
    OpenFOAMHistoryTimeUnit
} from '../../common/openfoam-history';
import { savedRunLabel } from './openfoam-results-model';
import {
    buildHistoryWriteIndex,
    downsampleHistorySamples,
    formatHistoryAxisValue,
    formatHistorySampleTime,
    formatHistoryValue,
    hasHistorySamples,
    historyAxes,
    historySampleAxisValue,
    historySeriesCompatible,
    historySeriesGaps,
    historySeriesIdentity,
    historySeriesLabel,
    historySeriesSegments,
    mergeHistorySeriesPages,
    resolveHistoryWrite,
    summarizeHistoryCoverage,
    type OpenFOAMHistoryWriteIndex,
    type OpenFOAMHistoryWriteResolution
} from './openfoam-run-history-model';

/** One attempt's loaded history and coverage. */
export interface OpenFOAMRunMonitorHistory {
    runId: string;
    series: readonly OpenFOAMHistorySeriesSamples[];
    coverage: OpenFOAMHistoryCoverage;
    busy: boolean;
    error?: string;
}

/** Exact viewer target reported by a written sample. */
export interface OpenFOAMRunMonitorWriteTarget {
    runId: string;
    write: string;
    quantity: string;
    region?: string;
}

/** Current Visualizer frame, used to mark a matching plotted sample. */
export interface OpenFOAMRunMonitorViewerCursor {
    runId: string;
    write: string;
}

/** Props for the dockable monitor surface. */
export interface OpenFOAMRunMonitorProps {
    attempts: readonly SavedFfnRun[];
    selectedRunId?: string;
    liveRunId?: string;
    pinnedRunId?: string;
    overlayRunId?: string;
    history?: OpenFOAMRunMonitorHistory;
    overlayHistory?: OpenFOAMRunMonitorHistory;
    inventories: Readonly<Record<string, FfnRunFieldsResult | undefined>>;
    /** Exact frame shown by the Visualizer, when one is known. */
    viewerCursor?: OpenFOAMRunMonitorViewerCursor;
    defaultAxis?: OpenFOAMHistoryAxis;
    busy?: boolean;
    onSelectAttempt(runId: string): void;
    onSelectOverlay(runId: string | undefined): void;
    onRefresh?(): void;
    onOpenResults?(): void;
    onOpenOutline?(): void;
    onOpenWrite(target: OpenFOAMRunMonitorWriteTarget): void;
}

interface LegendEntry {
    key: string;
    series: OpenFOAMHistorySeries;
    attemptLabel: string;
    overlay: boolean;
    colorIndex: number;
}

interface ChartSeries extends LegendEntry {
    samples: OpenFOAMHistorySample[];
    dashed: boolean;
}

interface SelectedSample {
    key: string;
    series: OpenFOAMHistorySeries;
    sample: OpenFOAMHistorySample;
    overlay: boolean;
}

interface Domain {
    minimum: number;
    maximum: number;
}

const COLOR_COUNT = 6;
const CHART_WIDTH = 640;
const CHART_HEIGHT = 224;
const CHART_LEFT = 58;
const CHART_RIGHT = 14;
const CHART_TOP = 14;
const CHART_BOTTOM = 34;
const DISPLAY_POINTS = 240;

function monitorSeriesKey(series: OpenFOAMHistorySeries): string {
    return series.runId + '|' + historySeriesIdentity(series);
}

function attemptLabel(attempts: readonly SavedFfnRun[], runId: string | undefined): string {
    const attempt = runId === undefined ? undefined : attempts.find((entry) => entry.id === runId);
    return attempt === undefined ? (runId ?? 'Attempt') : savedRunLabel(attempt);
}

function isFinalResidual(series: OpenFOAMHistorySeries): boolean {
    return series.kind === 'residual' && series.basis === 'final-per-step';
}

function seriesColor(series: OpenFOAMHistorySeries): number {
    let hash = 0;
    const key = historySeriesIdentity(series);
    for (let index = 0; index < key.length; index++) {
        hash = (hash * 31 + key.charCodeAt(index)) >>> 0;
    }
    return hash % COLOR_COUNT;
}

function collectDomain(series: readonly ChartSeries[], axis: OpenFOAMHistoryAxis): Domain | undefined {
    let minimum = Number.POSITIVE_INFINITY;
    let maximum = Number.NEGATIVE_INFINITY;
    for (const entry of series) {
        for (const sample of entry.samples) {
            const value = historySampleAxisValue(sample, axis);
            if (value === undefined) {
                continue;
            }
            minimum = Math.min(minimum, value);
            maximum = Math.max(maximum, value);
        }
    }
    if (!Number.isFinite(minimum) || !Number.isFinite(maximum)) {
        return undefined;
    }
    if (minimum === maximum) {
        const pad = Math.max(Math.abs(minimum) * 0.05, 0.5);
        return { minimum: minimum - pad, maximum: maximum + pad };
    }
    return { minimum, maximum };
}

function clampWindow(window: Domain, domain: Domain): Domain | undefined {
    const minimum = Math.max(domain.minimum, window.minimum);
    const maximum = Math.min(domain.maximum, window.maximum);
    return maximum > minimum ? { minimum, maximum } : undefined;
}

function zoomWindow(window: Domain | undefined, domain: Domain, factor: number): Domain {
    const source = window ?? domain;
    const center = (source.minimum + source.maximum) / 2;
    const half = Math.max((source.maximum - source.minimum) / 2, Number.EPSILON) * factor;
    return { minimum: center - half, maximum: center + half };
}

function xTicks(domain: Domain, count = 5): number[] {
    const ticks: number[] = [];
    for (let index = 0; index < count; index++) {
        ticks.push(domain.minimum + ((domain.maximum - domain.minimum) * index) / (count - 1));
    }
    return ticks;
}

function logTicks(domain: Domain): number[] {
    const minimum = Math.floor(Math.log10(Math.max(domain.minimum, Number.MIN_VALUE)));
    const maximum = Math.ceil(Math.log10(Math.max(domain.maximum, Number.MIN_VALUE)));
    const ticks: number[] = [];
    for (let exponent = minimum; exponent <= maximum; exponent++) {
        if (ticks.length >= 9) {
            break;
        }
        ticks.push(10 ** exponent);
    }
    return ticks;
}

function linearTicks(domain: Domain): number[] {
    const ticks: number[] = [];
    for (let index = 0; index < 5; index++) {
        ticks.push(domain.minimum + ((domain.maximum - domain.minimum) * index) / 4);
    }
    return ticks;
}

function tickLabel(value: number, axis: OpenFOAMHistoryAxis, timeUnit?: OpenFOAMHistoryTimeUnit): string {
    if (axis === 'time') {
        return formatHistoryAxisValue(value, axis, timeUnit);
    }
    return formatHistoryAxisValue(value, axis);
}

function seriesValueDomain(series: readonly ChartSeries[], scale: 'log' | 'linear'): Domain | undefined {
    let minimum = Number.POSITIVE_INFINITY;
    let maximum = Number.NEGATIVE_INFINITY;
    for (const entry of series) {
        for (const sample of entry.samples) {
            if (!Number.isFinite(sample.value) || (scale === 'log' && sample.value <= 0)) {
                continue;
            }
            minimum = Math.min(minimum, sample.value);
            maximum = Math.max(maximum, sample.value);
        }
    }
    if (!Number.isFinite(minimum) || !Number.isFinite(maximum)) {
        return undefined;
    }
    if (scale === 'log') {
        const low = Math.floor(Math.log10(minimum));
        const high = Math.ceil(Math.log10(maximum));
        return { minimum: 10 ** low, maximum: 10 ** Math.max(high, low + 1) };
    }
    if (minimum === maximum) {
        const pad = Math.abs(minimum) * 0.1 || 1;
        return { minimum: minimum - pad, maximum: maximum + pad };
    }
    return { minimum, maximum };
}

function chartPoints(
    entry: ChartSeries,
    axis: OpenFOAMHistoryAxis,
    xDomain: Domain,
    yDomain: Domain,
    scale: 'log' | 'linear'
): { segments: string[][]; points: { sample: OpenFOAMHistorySample; x: number; y: number }[] } {
    const plotWidth = CHART_WIDTH - CHART_LEFT - CHART_RIGHT;
    const plotHeight = CHART_HEIGHT - CHART_TOP - CHART_BOTTOM;
    const x = (value: number) =>
        CHART_LEFT + ((value - xDomain.minimum) / Math.max(xDomain.maximum - xDomain.minimum, Number.EPSILON)) * plotWidth;
    const y = (value: number) => {
        const ratio =
            scale === 'log'
                ? (Math.log10(Math.max(value, Number.MIN_VALUE)) - Math.log10(Math.max(yDomain.minimum, Number.MIN_VALUE))) /
                  Math.max(Math.log10(yDomain.maximum) - Math.log10(Math.max(yDomain.minimum, Number.MIN_VALUE)), Number.EPSILON)
                : (value - yDomain.minimum) / Math.max(yDomain.maximum - yDomain.minimum, Number.EPSILON);
        return CHART_TOP + plotHeight - ratio * plotHeight;
    };
    const samples = entry.samples;
    const fullSegments = historySeriesSegments(samples, axis);
    const perSegment = Math.max(8, Math.floor(DISPLAY_POINTS / Math.max(1, fullSegments.length)));
    const segments: string[][] = [];
    const points: { sample: OpenFOAMHistorySample; x: number; y: number }[] = [];
    for (const fullSegment of fullSegments) {
        const segment = downsampleHistorySamples(fullSegment, perSegment);
        const line: string[] = [];
        for (const sample of segment) {
            const xValue = historySampleAxisValue(sample, axis);
            if (
                xValue === undefined ||
                xValue < xDomain.minimum ||
                xValue > xDomain.maximum ||
                !Number.isFinite(sample.value) ||
                (scale === 'log' && sample.value <= 0)
            ) {
                continue;
            }
            const px = x(xValue);
            const py = y(sample.value);
            line.push(`${px.toFixed(1)},${py.toFixed(1)}`);
            points.push({ sample, x: px, y: py });
        }
        if (line.length > 0) {
            segments.push(line);
        }
    }
    return { segments, points };
}

interface HistoryChartProps {
    title: string;
    ariaLabel: string;
    axis: OpenFOAMHistoryAxis;
    timeUnit?: OpenFOAMHistoryTimeUnit;
    scale: 'log' | 'linear';
    series: readonly ChartSeries[];
    window?: Domain;
    written: ReadonlyMap<string, OpenFOAMHistoryWriteResolution>;
    selected?: SelectedSample;
    viewerCursor?: OpenFOAMRunMonitorViewerCursor;
    onSelectSample(entry: ChartSeries, sample: OpenFOAMHistorySample, resolution: OpenFOAMHistoryWriteResolution): void;
}

function HistoryChart({
    title,
    ariaLabel,
    axis,
    timeUnit,
    scale,
    series,
    window,
    written,
    selected,
    viewerCursor,
    onSelectSample
}: HistoryChartProps): React.ReactElement {
    const xDomain = React.useMemo(() => collectDomain(series, axis), [series, axis]);
    const yDomain = React.useMemo(() => seriesValueDomain(series, scale), [series, scale]);
    if (xDomain === undefined || yDomain === undefined) {
        return (
            <p className="openfoam-hint" role="status">
                No finite samples are available on the {axis === 'time' ? 'solver-time' : 'iteration'} axis.
            </p>
        );
    }
    const visible = window === undefined ? xDomain : (clampWindow(window, xDomain) ?? xDomain);
    const plotWidth = CHART_WIDTH - CHART_LEFT - CHART_RIGHT;
    const plotHeight = CHART_HEIGHT - CHART_TOP - CHART_BOTTOM;
    const yFor = (value: number) => {
        const ratio =
            scale === 'log'
                ? (Math.log10(Math.max(value, Number.MIN_VALUE)) - Math.log10(Math.max(yDomain.minimum, Number.MIN_VALUE))) /
                  Math.max(Math.log10(yDomain.maximum) - Math.log10(Math.max(yDomain.minimum, Number.MIN_VALUE)), Number.EPSILON)
                : (value - yDomain.minimum) / Math.max(yDomain.maximum - yDomain.minimum, Number.EPSILON);
        return CHART_TOP + plotHeight - ratio * plotHeight;
    };
    const yTicks = scale === 'log' ? logTicks(yDomain) : linearTicks(yDomain);
    const xTickValues = xTicks(visible);
    const margin = 8;
    return (
        <figure className="openfoam-run-monitor-chart">
            <figcaption>
                <span className="openfoam-run-monitor-chart-title">{title}</span>
                <span className="openfoam-hint">
                    {axis === 'time' ? `Solver time${timeUnit === undefined ? '' : ` (${timeUnit})`}` : 'Iteration'}
                    {scale === 'log' ? ' · log scale' : ''}
                </span>
            </figcaption>
            <svg
                viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
                role="img"
                aria-label={ariaLabel + (scale === 'log' ? ', logarithmic vertical scale' : ', linear vertical scale')}
                className="openfoam-run-monitor-svg"
            >
                <line
                    x1={CHART_LEFT}
                    y1={CHART_TOP + plotHeight}
                    x2={CHART_LEFT + plotWidth}
                    y2={CHART_TOP + plotHeight}
                    className="openfoam-run-monitor-axis"
                />
                <line x1={CHART_LEFT} y1={CHART_TOP} x2={CHART_LEFT} y2={CHART_TOP + plotHeight} className="openfoam-run-monitor-axis" />
                {yTicks.map((tick) => {
                    const y = yFor(tick);
                    return (
                        <g key={`y-${tick}`}>
                            <line x1={CHART_LEFT} y1={y} x2={CHART_LEFT + plotWidth} y2={y} className="openfoam-run-monitor-grid" />
                            <text x={CHART_LEFT - 6} y={y + 3} textAnchor="end" className="openfoam-run-monitor-tick">
                                {scale === 'log' ? formatHistoryValue(tick) : formatHistoryValue(tick)}
                            </text>
                        </g>
                    );
                })}
                {xTickValues.map((tick, index) => {
                    const x =
                        CHART_LEFT + ((tick - visible.minimum) / Math.max(visible.maximum - visible.minimum, Number.EPSILON)) * plotWidth;
                    return (
                        <g key={`x-${index}`}>
                            <line
                                x1={x}
                                y1={CHART_TOP + plotHeight}
                                x2={x}
                                y2={CHART_TOP + plotHeight + 4}
                                className="openfoam-run-monitor-axis"
                            />
                            <text
                                x={x}
                                y={CHART_TOP + plotHeight + 18}
                                textAnchor={index === 0 ? 'start' : index === xTickValues.length - 1 ? 'end' : 'middle'}
                                className="openfoam-run-monitor-tick"
                            >
                                {tickLabel(tick, axis, timeUnit)}
                            </text>
                        </g>
                    );
                })}
                {series.map((entry) => {
                    const drawn = chartPoints(entry, axis, visible, yDomain, scale);
                    return (
                        <g key={entry.key} className={`openfoam-run-monitor-series-${entry.colorIndex}`}>
                            {drawn.segments.map((points, index) => (
                                <polyline
                                    key={`${entry.key}-${index}`}
                                    points={points.join(' ')}
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth={2}
                                    strokeDasharray={entry.dashed ? '6 4' : undefined}
                                    vectorEffect="non-scaling-stroke"
                                />
                            ))}
                        </g>
                    );
                })}
                {series.map((entry) =>
                    historySeriesGaps(entry.samples, axis).map((gap, index) => {
                        const value = historySampleAxisValue(gap.to, axis);
                        if (value === undefined || value < visible.minimum || value > visible.maximum) {
                            return null;
                        }
                        const x =
                            CHART_LEFT +
                            ((value - visible.minimum) / Math.max(visible.maximum - visible.minimum, Number.EPSILON)) * plotWidth;
                        return (
                            <line
                                key={`gap-${entry.key}-${index}`}
                                x1={x}
                                y1={CHART_TOP}
                                x2={x}
                                y2={CHART_TOP + plotHeight}
                                className="openfoam-run-monitor-gap"
                            />
                        );
                    })
                )}
                {series.map((entry) => {
                    const drawn = chartPoints(entry, axis, visible, yDomain, scale);
                    return drawn.points
                        .filter(({ sample }) => {
                            const key = `${entry.key}:${sample.cursor}:${sample.corrector ?? 0}`;
                            const resolution = written.get(key);
                            return resolution !== undefined;
                        })
                        .map(({ sample, x, y }) => {
                            const key = `${entry.key}:${sample.cursor}:${sample.corrector ?? 0}`;
                            const resolution = written.get(key)!;
                            const isSelected =
                                selected !== undefined &&
                                selected.key === entry.key &&
                                selected.sample.cursor === sample.cursor &&
                                (selected.sample.corrector ?? 0) === (sample.corrector ?? 0);
                            const linked = resolution.status === 'linked';
                            const isCursor =
                                viewerCursor !== undefined &&
                                linked &&
                                entry.series.runId === viewerCursor.runId &&
                                resolution.write?.id === viewerCursor.write;
                            return (
                                <g key={`point-${key}`}>
                                    <circle
                                        cx={x}
                                        cy={y}
                                        r={isSelected ? 6 : linked ? 4 : 3}
                                        className={
                                            linked
                                                ? `openfoam-run-monitor-point is-written openfoam-run-monitor-series-${entry.colorIndex}`
                                                : 'openfoam-run-monitor-point is-unwritten'
                                        }
                                        onClick={() => onSelectSample(entry, sample, resolution)}
                                    />
                                    {isCursor && (
                                        <circle
                                            cx={x}
                                            cy={y}
                                            r={8}
                                            fill="none"
                                            stroke="currentColor"
                                            strokeWidth={1.5}
                                            strokeDasharray="3 2"
                                            vectorEffect="non-scaling-stroke"
                                            className="openfoam-run-monitor-point-cursor"
                                        />
                                    )}
                                    {isSelected && (
                                        <circle
                                            cx={x}
                                            cy={y}
                                            r={9}
                                            fill="none"
                                            stroke="currentColor"
                                            strokeWidth={1.5}
                                            vectorEffect="non-scaling-stroke"
                                            className="openfoam-run-monitor-point-ring"
                                        />
                                    )}
                                </g>
                            );
                        });
                })}
                <text x={CHART_LEFT} y={CHART_TOP - 3} className="openfoam-run-monitor-tick">
                    value
                </text>
                <text x={CHART_LEFT + plotWidth} y={CHART_HEIGHT - margin} textAnchor="end" className="openfoam-run-monitor-tick">
                    {axis === 'time' ? `solver time${timeUnit === undefined ? '' : ` (${timeUnit})`}` : 'iteration'}
                </text>
            </svg>
        </figure>
    );
}

function sampleRowKey(entry: LegendEntry, sample: OpenFOAMHistorySample): string {
    return `${entry.key}:${sample.cursor}:${sample.corrector ?? 0}`;
}

function collectWritten(
    entries: readonly ChartSeries[],
    indexes: Readonly<Record<string, OpenFOAMHistoryWriteIndex>>
): {
    resolutions: Map<string, OpenFOAMHistoryWriteResolution>;
    targets: { entry: ChartSeries; sample: OpenFOAMHistorySample; resolution: OpenFOAMHistoryWriteResolution }[];
    unwritten: { entry: ChartSeries; sample: OpenFOAMHistorySample; resolution: OpenFOAMHistoryWriteResolution }[];
    missing: number;
} {
    const resolutions = new Map<string, OpenFOAMHistoryWriteResolution>();
    const targets: { entry: ChartSeries; sample: OpenFOAMHistorySample; resolution: OpenFOAMHistoryWriteResolution }[] = [];
    const unwritten: { entry: ChartSeries; sample: OpenFOAMHistorySample; resolution: OpenFOAMHistoryWriteResolution }[] = [];
    let missing = 0;
    for (const entry of entries) {
        const index = indexes[entry.series.runId] ?? buildHistoryWriteIndex(undefined);
        for (const sample of entry.samples) {
            const resolution = resolveHistoryWrite(entry.series, sample, index);
            resolutions.set(sampleRowKey(entry, sample), resolution);
            if (resolution.status === 'linked') {
                targets.push({ entry, sample, resolution });
            } else {
                missing += 1;
                if (unwritten.length < 50) {
                    unwritten.push({ entry, sample, resolution });
                }
            }
        }
    }
    targets.sort((left, right) => left.sample.cursor - right.sample.cursor);
    return { resolutions, targets, unwritten, missing };
}

/** Render the dockable run monitor. */
export function OpenFOAMRunMonitor(props: OpenFOAMRunMonitorProps): React.ReactElement {
    const {
        attempts,
        selectedRunId,
        liveRunId,
        pinnedRunId,
        overlayRunId,
        history,
        overlayHistory,
        inventories,
        viewerCursor,
        busy,
        onSelectAttempt,
        onSelectOverlay,
        onRefresh,
        onOpenResults,
        onOpenOutline,
        onOpenWrite
    } = props;
    const [axis, setAxis] = React.useState<OpenFOAMHistoryAxis>(props.defaultAxis ?? 'time');
    const [hidden, setHidden] = React.useState<Record<string, boolean>>({});
    const [zoom, setZoom] = React.useState<Domain>();
    const [selected, setSelected] = React.useState<SelectedSample>();
    const selectedRun = selectedRunId === undefined ? undefined : attempts.find((entry) => entry.id === selectedRunId);
    const primaryLabel = attemptLabel(attempts, selectedRunId);
    const overlayLabel = attemptLabel(attempts, overlayRunId);
    const attemptRunning = selectedRun?.status === 'running';

    React.useEffect(() => {
        setZoom(undefined);
        setSelected(undefined);
    }, [selectedRunId, overlayRunId]);

    const indexes = React.useMemo(() => {
        const result: Record<string, OpenFOAMHistoryWriteIndex> = {};
        for (const attempt of attempts) {
            result[attempt.id] = buildHistoryWriteIndex(inventories[attempt.id]);
        }
        return result;
    }, [attempts, inventories]);

    const primarySeries = history?.series ?? [];
    const overlaySeries = overlayHistory?.series ?? [];

    const overlayPairs = React.useMemo(() => {
        const map = new Map<string, OpenFOAMHistorySeries>();
        for (const entry of primarySeries) {
            const match = overlaySeries.find((candidate) => historySeriesCompatible(entry.series, candidate.series).compatible);
            if (match !== undefined) {
                map.set(historySeriesIdentity(entry.series), match.series);
            }
        }
        return map;
    }, [primarySeries, overlaySeries]);

    const legend = React.useMemo((): LegendEntry[] => {
        const entries: LegendEntry[] = [];
        for (const entry of primarySeries) {
            entries.push({
                key: 'p|' + monitorSeriesKey(entry.series),
                series: entry.series,
                attemptLabel: primaryLabel,
                overlay: false,
                colorIndex: seriesColor(entry.series)
            });
        }
        for (const entry of primarySeries) {
            const match = overlayPairs.get(historySeriesIdentity(entry.series));
            if (match === undefined) {
                continue;
            }
            entries.push({
                key: 'o|' + monitorSeriesKey(match),
                series: match,
                attemptLabel: overlayLabel,
                overlay: true,
                colorIndex: seriesColor(entry.series)
            });
        }
        return entries;
    }, [primarySeries, overlayPairs, primaryLabel, overlayLabel]);

    const visible = React.useMemo(
        () =>
            legend.map((entry) => ({
                ...entry,
                samples:
                    (entry.overlay
                        ? overlaySeries.find((candidate) => historySeriesIdentity(candidate.series) === historySeriesIdentity(entry.series))
                        : primarySeries.find((candidate) => historySeriesIdentity(candidate.series) === historySeriesIdentity(entry.series))
                    )?.samples ?? [],
                dashed: entry.overlay
            })),
        [legend, primarySeries, overlaySeries]
    );

    const shown = visible.filter((entry) => {
        const hiddenValue = hidden[entry.key];
        return hiddenValue === undefined ? !isFinalResidual(entry.series) : !hiddenValue;
    });
    const availableAxes = historyAxes([
        ...primarySeries.filter((entry) =>
            shown.some(
                (visibleEntry) =>
                    !visibleEntry.overlay && historySeriesIdentity(visibleEntry.series) === historySeriesIdentity(entry.series)
            )
        ),
        ...overlaySeries.filter((entry) =>
            shown.some(
                (visibleEntry) => visibleEntry.overlay && historySeriesIdentity(visibleEntry.series) === historySeriesIdentity(entry.series)
            )
        )
    ]);
    const activeAxis: OpenFOAMHistoryAxis = availableAxes.includes(axis) ? axis : (availableAxes[0] ?? axis);
    const residualEntries = shown.filter((entry) => entry.series.kind === 'residual');
    const courantEntries = shown.filter((entry) => entry.series.kind === 'courant');
    const timeUnit = primarySeries[0]?.series.timeUnit ?? overlaySeries[0]?.series.timeUnit;
    const xDomain = React.useMemo(() => collectDomain(shown, activeAxis), [shown, activeAxis]);
    const effectiveZoom = zoom !== undefined && xDomain !== undefined ? clampWindow(zoom, xDomain) : undefined;
    const written = React.useMemo(() => collectWritten(shown, indexes), [shown, indexes]);
    const totalSamples = shown.reduce((total, entry) => total + entry.samples.length, 0);
    const selectedResolution =
        selected === undefined
            ? undefined
            : resolveHistoryWrite(selected.series, selected.sample, indexes[selected.series.runId] ?? buildHistoryWriteIndex(undefined));

    const toggleSeries = (key: string) => {
        setHidden((current) => {
            const entry = legend.find((candidate) => candidate.key === key);
            const currentlyHidden = current[key] === undefined ? !!entry && isFinalResidual(entry.series) : current[key];
            return { ...current, [key]: !currentlyHidden };
        });
    };

    const selectAxis = (next: OpenFOAMHistoryAxis) => {
        setAxis(next);
        setZoom(undefined);
    };

    const selectSample = (entry: ChartSeries, sample: OpenFOAMHistorySample, resolution: OpenFOAMHistoryWriteResolution) => {
        setSelected({ key: entry.key, series: entry.series, sample, overlay: entry.overlay });
        if (resolution.status === 'linked' && resolution.write !== undefined && entry.series.kind === 'residual') {
            onOpenWrite({
                runId: entry.series.runId,
                write: resolution.write.id,
                quantity: entry.series.quantity,
                ...(entry.series.region === undefined ? {} : { region: entry.series.region })
            });
        }
    };

    const openSelected = () => {
        if (
            selectedResolution?.status !== 'linked' ||
            selectedResolution.write === undefined ||
            selected === undefined ||
            selected.series.kind !== 'residual'
        ) {
            return;
        }
        onOpenWrite({
            runId: selected.series.runId,
            write: selectedResolution.write.id,
            quantity: selected.series.quantity,
            ...(selected.series.region === undefined ? {} : { region: selected.series.region })
        });
    };

    const overlayIncompatible =
        overlayRunId !== undefined &&
        overlayHistory !== undefined &&
        overlayPairs.size === 0 &&
        primarySeries.length > 0 &&
        !overlayHistory.busy;
    const coverageText = summarizeHistoryCoverage(history?.coverage);
    const overlayCoverage = overlayHistory === undefined ? undefined : summarizeHistoryCoverage(overlayHistory.coverage);

    return (
        <div className="openfoam-run-monitor">
            <NukeSection title="Attempts and series" icon="graph-line" className="openfoam-section">
                {attempts.length === 0 ? (
                    <p className="openfoam-hint" role="status">
                        No saved attempts exist for this project yet.
                    </p>
                ) : (
                    <div className="openfoam-form-grid openfoam-run-monitor-pickers">
                        <NukeFormRow label="Attempt">
                            <NukeSelect
                                ariaLabel="Monitored attempt"
                                value={selectedRunId ?? ''}
                                options={attempts.map((attempt) => ({
                                    value: attempt.id,
                                    label:
                                        savedRunLabel(attempt) +
                                        (attempt.id === liveRunId || attempt.status === 'running' ? ' · live' : '') +
                                        (attempt.id === pinnedRunId ? ' · reference' : '')
                                }))}
                                disabled={busy}
                                onChange={onSelectAttempt}
                            />
                        </NukeFormRow>
                        <NukeFormRow label="Comparison overlay">
                            <NukeSelect
                                ariaLabel="Comparison overlay attempt"
                                value={overlayRunId ?? ''}
                                options={[
                                    { value: '', label: 'No overlay' },
                                    ...attempts
                                        .filter((attempt) => attempt.id !== selectedRunId)
                                        .map((attempt) => ({ value: attempt.id, label: savedRunLabel(attempt) }))
                                ]}
                                disabled={busy || attempts.length < 2}
                                onChange={(value) => onSelectOverlay(value === '' ? undefined : value)}
                            />
                        </NukeFormRow>
                    </div>
                )}
                <div className="openfoam-action-row">
                    <div className="openfoam-run-monitor-axis" role="group" aria-label="Chart axis">
                        <button
                            type="button"
                            className={`theia-button ${activeAxis === 'time' ? 'primary' : 'secondary'}`}
                            aria-pressed={activeAxis === 'time'}
                            disabled={!availableAxes.includes('time')}
                            onClick={() => selectAxis('time')}
                        >
                            Solver time
                        </button>
                        <button
                            type="button"
                            className={`theia-button ${activeAxis === 'iteration' ? 'primary' : 'secondary'}`}
                            aria-pressed={activeAxis === 'iteration'}
                            disabled={!availableAxes.includes('iteration')}
                            onClick={() => selectAxis('iteration')}
                        >
                            Iteration
                        </button>
                    </div>
                    {onRefresh !== undefined && (
                        <Tooltip content="Reload the attempt list and continue reading its log." position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary openfoam-action-button"
                                aria-label="Refresh run monitor"
                                disabled={busy}
                                onClick={onRefresh}
                            >
                                <i className="codicon codicon-refresh" aria-hidden="true" />
                                Refresh
                            </button>
                        </Tooltip>
                    )}
                    {onOpenResults !== undefined && (
                        <button type="button" className="theia-button secondary" onClick={onOpenResults}>
                            Open Results
                        </button>
                    )}
                    {onOpenOutline !== undefined && (
                        <button type="button" className="theia-button secondary" onClick={onOpenOutline}>
                            Open outline
                        </button>
                    )}
                </div>
                <p
                    className={`openfoam-hint${history?.error !== undefined ? ' is-error' : ''}`}
                    role={history?.error !== undefined ? 'alert' : 'status'}
                >
                    {history?.error !== undefined ? (
                        <>
                            <i className="codicon codicon-error" aria-hidden="true" /> {history.error}
                        </>
                    ) : history?.busy ? (
                        <>
                            <i className="codicon codicon-sync codicon-spin" aria-hidden="true" /> Reading {primaryLabel} · {coverageText}
                        </>
                    ) : (
                        <>
                            <i className="codicon codicon-history" aria-hidden="true" /> {primaryLabel} · {coverageText}
                        </>
                    )}
                    {overlayHistory !== undefined && (
                        <>
                            {' '}
                            · Overlay {overlayLabel}: {overlayCoverage}
                        </>
                    )}
                </p>
                {!history && selectedRun === undefined && (
                    <p className="openfoam-hint">Select a saved attempt to read its residual and Courant history.</p>
                )}
                {history !== undefined && !hasHistorySamples(primarySeries) && !history.busy && history.error === undefined && (
                    <p className="openfoam-hint">This attempt's log has no residual or Courant rows in the supported format.</p>
                )}
                {overlayIncompatible && (
                    <p className="openfoam-hint" role="status">
                        The overlay attempt has no compatible quantity, unit, region, and basis for a shared axis.
                    </p>
                )}
                {legend.length > 0 && (
                    <div className="openfoam-run-monitor-legend" role="group" aria-label="Chart series">
                        {legend.map((entry) => {
                            const isShown = hidden[entry.key] === undefined ? !isFinalResidual(entry.series) : !hidden[entry.key];
                            return (
                                <button
                                    key={entry.key}
                                    type="button"
                                    className={`openfoam-run-monitor-legend-item${isShown ? ' is-visible' : ''}`}
                                    aria-pressed={isShown}
                                    onClick={() => toggleSeries(entry.key)}
                                >
                                    <span
                                        className={`openfoam-run-monitor-swatch openfoam-run-monitor-series-${entry.colorIndex}${
                                            entry.overlay ? ' is-dashed' : ''
                                        }`}
                                        aria-hidden="true"
                                    />
                                    <span className="openfoam-run-monitor-legend-text">
                                        <span>{historySeriesLabel(entry.series)}</span>
                                        <span className="openfoam-hint">
                                            {entry.attemptLabel} · unit {entry.series.unit || 'dimensionless'} · {entry.series.timeUnit}
                                        </span>
                                    </span>
                                    {entry.series.axes.length > 1 && <NukeBadge>2 axes</NukeBadge>}
                                </button>
                            );
                        })}
                    </div>
                )}
            </NukeSection>
            {attempts.length === 0 ? (
                <NukeEmptyState
                    icon="graph"
                    title="No saved attempt"
                    message="Run a case first, then reopen this monitor to follow residuals and Courant number."
                />
            ) : (
                <>
                    <NukeSection title="Residuals" icon="pulse" className="openfoam-section">
                        <div className="openfoam-action-row openfoam-run-monitor-zoom" role="group" aria-label="Chart zoom">
                            <button
                                type="button"
                                className="theia-button secondary"
                                disabled={xDomain === undefined}
                                onClick={() => xDomain !== undefined && setZoom(zoomWindow(effectiveZoom, xDomain, 0.6))}
                            >
                                Zoom in
                            </button>
                            <button
                                type="button"
                                className="theia-button secondary"
                                disabled={effectiveZoom === undefined}
                                onClick={() => xDomain !== undefined && setZoom(zoomWindow(effectiveZoom, xDomain, 1.7))}
                            >
                                Zoom out
                            </button>
                            <button
                                type="button"
                                className="theia-button secondary"
                                disabled={effectiveZoom === undefined}
                                onClick={() => setZoom(undefined)}
                            >
                                Reset zoom
                            </button>
                            <span className="openfoam-hint" role="status">
                                {totalSamples} visible samples · {written.missing} without a local write
                            </span>
                        </div>
                        {residualEntries.length === 0 ? (
                            <p className="openfoam-hint">Select at least one residual series in the legend.</p>
                        ) : (
                            <HistoryChart
                                title="Initial and final residuals"
                                ariaLabel={`Residual histories for ${primaryLabel}${overlayRunId === undefined ? '' : ` overlaid with ${overlayLabel}`}`}
                                axis={activeAxis}
                                timeUnit={timeUnit}
                                scale="log"
                                series={residualEntries}
                                window={effectiveZoom}
                                written={written.resolutions}
                                selected={selected}
                                viewerCursor={viewerCursor}
                                onSelectSample={selectSample}
                            />
                        )}
                        {selected !== undefined && (
                            <div className="openfoam-run-monitor-selection" role="status">
                                <p className="openfoam-hint">
                                    {selected.series.runId === overlayRunId ? overlayLabel : primaryLabel} ·{' '}
                                    {historySeriesLabel(selected.series)} · {formatHistorySampleTime(selected.sample)} · value{' '}
                                    {formatHistoryValue(selected.sample.value)}
                                </p>
                                {selectedResolution?.status === 'linked' && selectedResolution.write !== undefined ? (
                                    selected.series.kind === 'residual' ? (
                                        <div className="openfoam-action-row">
                                            <button type="button" className="theia-button primary" onClick={openSelected}>
                                                Open write {selectedResolution.write.id} in Visualizer
                                            </button>
                                            <span className="openfoam-hint">{selectedResolution.detail}</span>
                                        </div>
                                    ) : (
                                        <p className="openfoam-hint">
                                            Courant samples mark the written time. Select a residual sample at the same time to open its
                                            field.
                                        </p>
                                    )
                                ) : (
                                    <div className="openfoam-action-row">
                                        <span className="openfoam-hint openfoam-tone-warning">
                                            No local write for this sample.{' '}
                                            {selectedResolution?.detail ?? 'Choose another attempt or time.'}
                                        </span>
                                        {onOpenResults !== undefined && (
                                            <button type="button" className="theia-button secondary" onClick={onOpenResults}>
                                                Review Results
                                            </button>
                                        )}
                                    </div>
                                )}
                            </div>
                        )}
                    </NukeSection>
                    <NukeSection title="Courant number" icon="dashboard" className="openfoam-section">
                        <p className="openfoam-hint">
                            Courant max and mean use one sample per written step; the maximum keeps the step spike.
                        </p>
                        {courantEntries.length === 0 ? (
                            <p className="openfoam-hint">This log has no Courant-number rows.</p>
                        ) : (
                            <HistoryChart
                                title="Courant number"
                                ariaLabel={`Courant-number histories for ${primaryLabel}`}
                                axis={activeAxis}
                                timeUnit={timeUnit}
                                scale="linear"
                                series={courantEntries}
                                window={effectiveZoom}
                                written={written.resolutions}
                                selected={selected}
                                viewerCursor={viewerCursor}
                                onSelectSample={selectSample}
                            />
                        )}
                    </NukeSection>
                    <NukeSection title="Written samples" icon="layers" className="openfoam-section">
                        <p className="openfoam-hint">
                            Exact log-time matches to this attempt's saved write directories. Selecting a row opens that attempt, write,
                            field and region in the Visualizer.
                        </p>
                        {attemptRunning && (
                            <p className="openfoam-hint" role="status">
                                Written-field links appear after the attempt finishes and its local fields are read.
                            </p>
                        )}
                        {written.targets.length === 0 ? (
                            <p className="openfoam-hint" role="status">
                                No plotted sample matches a local write. Read the attempt's fields or check its log coverage.
                            </p>
                        ) : (
                            <ul className="openfoam-run-monitor-writes">
                                {written.targets.slice(0, 200).map(({ entry, sample, resolution }) => (
                                    <li key={`${entry.key}:${sampleRowKey(entry, sample)}`}>
                                        <button
                                            type="button"
                                            className="openfoam-run-monitor-write"
                                            onClick={() => selectSample(entry, sample, resolution)}
                                            aria-label={`${entry.series.kind === 'residual' ? 'Open' : 'Select'} ${
                                                resolution.write?.id ?? 'write'
                                            } ${entry.series.quantity}${
                                                entry.series.region === undefined ? '' : ` in ${entry.series.region}`
                                            } at ${formatHistorySampleTime(sample)}`}
                                        >
                                            <span>{formatHistorySampleTime(sample)}</span>
                                            <span>{entry.series.quantity}</span>
                                            {entry.series.region !== undefined && (
                                                <span className="openfoam-hint">{entry.series.region}</span>
                                            )}
                                            <span className="openfoam-hint">write {resolution.write?.id}</span>
                                            <span className="openfoam-hint">{entry.attemptLabel}</span>
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        )}
                        {written.targets.length > 200 && <p className="openfoam-hint">Showing the first 200 written samples.</p>}
                        {written.unwritten.length > 0 && (
                            <details className="openfoam-details">
                                <summary>Missing local writes ({written.missing})</summary>
                                <ul className="openfoam-run-monitor-writes">
                                    {written.unwritten.map(({ entry, sample, resolution }) => (
                                        <li key={`missing-${entry.key}:${sampleRowKey(entry, sample)}`}>
                                            <button
                                                type="button"
                                                className="openfoam-run-monitor-write is-missing"
                                                onClick={() => selectSample(entry, sample, resolution)}
                                                aria-label={`Select ${entry.series.quantity}${
                                                    entry.series.region === undefined ? '' : ` in ${entry.series.region}`
                                                } at ${formatHistorySampleTime(sample)}; no local write`}
                                            >
                                                <span>{formatHistorySampleTime(sample)}</span>
                                                <span>{entry.series.quantity}</span>
                                                {entry.series.region !== undefined && (
                                                    <span className="openfoam-hint">{entry.series.region}</span>
                                                )}
                                                <span className="openfoam-hint">{resolution.status}</span>
                                                <span className="openfoam-hint">{entry.attemptLabel}</span>
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                                {written.missing > written.unwritten.length && (
                                    <p className="openfoam-hint">
                                        Showing the first {written.unwritten.length} of {written.missing} unlinked samples.
                                    </p>
                                )}
                            </details>
                        )}
                        {written.missing > 0 && (
                            <p className="openfoam-hint" role="status">
                                {written.missing} samples have no exact local write. They stay visible on the chart but do not open the
                                viewer.
                            </p>
                        )}
                    </NukeSection>
                </>
            )}
        </div>
    );
}

/** Merge pages for a widget without duplicating the rules in the component. */
export function mergeMonitorHistory(
    existing: readonly OpenFOAMHistorySeriesSamples[],
    incoming: readonly OpenFOAMHistorySeriesSamples[]
): OpenFOAMHistorySeriesSamples[] {
    return mergeHistorySeriesPages(existing, incoming);
}
