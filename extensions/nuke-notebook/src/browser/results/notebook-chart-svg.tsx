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
import { Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import {
    findChartHover,
    formatChartHoverValue,
    isChartDomainZoomed,
    nextChartToolbarIndex,
    panChartDomain,
    zoomChartDomain
} from './notebook-chart-interaction';
import type { ChartDomain, ChartHoverPoint } from './notebook-chart-interaction';
import { exportChartSvgAsPng } from './notebook-chart-export';

export interface NotebookChartSvgProps {
    readonly chart: ParsedChart;
    readonly height?: number;
    readonly ariaLabel?: string;
    readonly initialWidth?: number;
    /** Omit the in-SVG title when the host card already shows it in a header. */
    readonly hideTitle?: boolean;
    /** Omit the legend when a single-series comparison heading already names the metric. */
    readonly hideLegend?: boolean;
    /** Explicit title-band label for exported figures (for example the applied comparison pair). */
    readonly exportTitle?: string;
    /** Tighter margins for embedded cards; default dock geometry stays unchanged. */
    readonly compact?: boolean;
    readonly onNotice?: (message: string, kind: 'info' | 'warning') => void;
}

/** Extra clip-bound padding so edge point markers stay fully visible. */
const MARKER_CLIP_PADDING = 8;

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
    const { chart, height = 260, initialWidth = 560, hideTitle = false, hideLegend = false, compact = false, onNotice } = props;
    const view = React.useMemo(() => buildChartViewData(chart), [chart]);
    const samples = React.useMemo(() => collectChartSamples(view), [view]);
    const [width, setWidth] = React.useState(initialWidth);
    const [sampleIndex, setSampleIndex] = React.useState(0);
    const [domain, setDomain] = React.useState<ChartDomain | undefined>(undefined);
    const [hoverCursor, setHoverCursor] = React.useState<{ readonly x: number; readonly y: number } | undefined>(undefined);
    const [heatHover, setHeatHover] = React.useState<{ readonly px: number; readonly py: number; readonly text: string } | undefined>(
        undefined
    );
    const [dragging, setDragging] = React.useState(false);
    const [activeControlIndex, setActiveControlIndex] = React.useState(0);
    const wrapperRef = React.useRef<HTMLDivElement | null>(null);
    const svgRef = React.useRef<SVGSVGElement | null>(null);
    const zoomInRef = React.useRef<HTMLButtonElement | null>(null);
    const zoomOutRef = React.useRef<HTMLButtonElement | null>(null);
    const resetRef = React.useRef<HTMLButtonElement | null>(null);
    const exportRef = React.useRef<HTMLButtonElement | null>(null);
    const dragRef = React.useRef<
        { readonly pointerId: number; readonly startX: number; readonly startY: number; readonly domain: ChartDomain } | undefined
    >(undefined);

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
        setDomain(undefined);
        setHoverCursor(undefined);
        setHeatHover(undefined);
        dragRef.current = undefined;
        setDragging(false);
    }, [view]);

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
    const showTitle = !hideTitle && Boolean(chart.title);
    const titleY = 18;
    const yTitleY = showTitle ? titleY + 20 : compact ? 18 : 22;
    const margins = compact
        ? {
              left: 62,
              right: 18,
              top: chart.yTitle ? (showTitle ? yTitleY + 16 : 30) : showTitle ? 30 : 18,
              bottom: chart.xTitle ? 46 : 32
          }
        : {
              left: 62,
              right: 18,
              top: chart.yTitle ? (showTitle ? yTitleY + 16 : 34) : showTitle ? 28 : 24,
              bottom: chart.xTitle ? 50 : 34
          };
    const plotWidth = Math.max(60, chartWidth - margins.left - margins.right);
    const plotHeight = Math.max(60, height - margins.top - margins.bottom);
    const left = margins.left;
    const top = margins.top;
    const right = left + plotWidth;
    const bottom = top + plotHeight;
    const xData = React.useMemo(() => collectXValues(view), [view]);
    const yValues = React.useMemo(() => collectFiniteY(view), [view]);
    const hasHeatmapOnly = !!view.heatmap && view.traces.length === 0;
    const hasBars = view.traces.some((trace) => trace.mode === 'bar');
    const barSlots = xData.numeric ? new Set(xData.numbers).size : Math.max(1, xData.categories.length);
    const barWidth = Math.max(1, Math.min(42, ((plotWidth / Math.max(1, barSlots)) * 0.68) / Math.max(1, view.traces.length)));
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
    const positiveX = logX ? xData.numbers.filter((value) => value > 0) : [];
    let xMinBound = 0;
    let xMaxBound = 1;
    if (xData.numeric) {
        const values = logX ? positiveX : xData.numbers.filter((value) => Number.isFinite(value));
        if (values.length > 0) {
            xMinBound = Math.min(...values);
            xMaxBound = Math.max(...values);
        }
    } else {
        xMinBound = 0;
        xMaxBound = Math.max(1, xData.categories.length);
    }
    if (xMaxBound === xMinBound) {
        const delta = Math.abs(xMinBound) > 0 ? Math.abs(xMinBound) * 0.1 : 1;
        xMinBound -= delta;
        xMaxBound += delta;
        if (logX && xMinBound <= 0) {
            xMinBound = xMaxBound / 10;
        }
    }
    if (hasBars && xData.numeric) {
        // Grouped bars extend by half the group width on both sides of each x
        // value. Pad the numeric domain by the exact fraction needed so the
        // outermost groups stay fully inside the plot clip instead of being
        // silently hidden at the left/right edges.
        const halfGroupPx = (barWidth * Math.max(1, view.traces.length)) / 2;
        const ratio = Math.min(0.45, halfGroupPx / Math.max(1, plotWidth));
        if (ratio > 0) {
            if (logX && xMinBound > 0 && xMaxBound > 0) {
                const minLog = Math.log10(xMinBound);
                const maxLog = Math.log10(xMaxBound);
                const padLog = ((maxLog - minLog) * ratio) / Math.max(0.05, 1 - 2 * ratio);
                xMinBound = Math.pow(10, minLog - padLog);
                xMaxBound = Math.pow(10, maxLog + padLog);
            } else {
                const pad = ((xMaxBound - xMinBound) * ratio) / Math.max(0.05, 1 - 2 * ratio);
                xMinBound -= pad;
                xMaxBound += pad;
            }
        }
    }
    const numericY = yValues.filter((value) => (logY ? value > 0 : true));
    let yMinBound = numericY.length > 0 ? Math.min(...numericY) : 0;
    let yMaxBound = numericY.length > 0 ? Math.max(...numericY) : 1;
    if (hasBars && !logY) {
        yMinBound = Math.min(yMinBound, 0);
        yMaxBound = Math.max(yMaxBound, 0);
    }
    if (yMinBound === yMaxBound) {
        const delta = Math.abs(yMinBound) > 0 ? Math.abs(yMinBound) * 0.1 : 1;
        yMinBound -= delta;
        yMaxBound += delta;
        if (logY && yMinBound <= 0) {
            yMinBound = yMaxBound / 10;
        }
    }
    const bounds: ChartDomain = { xMin: xMinBound, xMax: xMaxBound, yMin: yMinBound, yMax: yMaxBound };
    const activeDomain = domain ?? bounds;
    const { xMin, xMax, yMin, yMax } = activeDomain;
    const zoomed = isChartDomainZoomed(activeDomain, bounds);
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
                if (value <= 0 || xMin <= 0 || xMax <= 0) {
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
        return left + ((index + 0.5 - xMin) / xSpan) * plotWidth;
    };
    const yAt = (value: number | null): number | undefined => {
        if (typeof value !== 'number' || !Number.isFinite(value)) {
            return undefined;
        }
        if (logY) {
            if (value <= 0 || yMin <= 0 || yMax <= 0) {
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
            const visible: Array<{ readonly index: number; readonly label: string }> = [];
            for (let index = 0; index < xData.categories.length; index += 1) {
                const coordinate = index + 0.5;
                if (coordinate < xMin || coordinate > xMax) {
                    continue;
                }
                visible.push({ index, label: xData.categories[index] });
            }
            const count = Math.min(6, visible.length);
            if (count === 0) {
                return [] as Array<{ readonly position: number; readonly label: string }>;
            }
            return sampleIndices(visible.length, count).map((positionIndex) => {
                const item = visible[positionIndex];
                return {
                    position: left + ((item.index + 0.5 - xMin) / xSpan) * plotWidth,
                    label: item.label
                };
            });
        }
        const ticks = logX ? computeLogTicks(xMin, xMax) : computeLinearTicks(xMin, xMax, 5);
        return ticks
            .map((value) => {
                const position = xAt(value);
                return position === undefined ? undefined : { position, label: formatChartTick(value) };
            })
            .filter((entry): entry is { readonly position: number; readonly label: string } => entry !== undefined);
    }, [xData, logX, xMin, xMax, xSpan, left, plotWidth]);

    const yTicks = React.useMemo(() => {
        if (hasHeatmapOnly) {
            return [] as Array<{ readonly position: number; readonly label: string }>;
        }
        const ticks = logY ? computeLogTicks(yMin, yMax) : computeLinearTicks(yMin, yMax, 5);
        return ticks
            .map((value) => {
                const position = yAt(value);
                return position === undefined ? undefined : { position, label: formatChartTick(value) };
            })
            .filter((entry): entry is { readonly position: number; readonly label: string } => entry !== undefined);
    }, [hasHeatmapOnly, logY, yMin, yMax, top, plotHeight]);

    const heatLegend = view.heatmap && heatValues.length > 0 ? { min: Math.min(...heatValues), max: Math.max(...heatValues) } : undefined;

    const drawPoints: ChartHoverPoint[] = [];
    if (!hasHeatmapOnly) {
        for (const trace of view.traces) {
            for (let index = 0; index < trace.x.length; index += 1) {
                const y = trace.y[index];
                if (typeof y !== 'number' || !Number.isFinite(y)) {
                    continue;
                }
                const px = xAt(trace.x[index]);
                const py = yAt(y);
                if (px === undefined || py === undefined || px < left - 0.5 || px > right + 0.5 || py < top - 0.5 || py > bottom + 0.5) {
                    continue;
                }
                drawPoints.push({
                    traceIndex: trace.traceIndex,
                    traceName: trace.name,
                    sampleIndex: index,
                    xValue: trace.x[index] ?? null,
                    yValue: y,
                    px,
                    py
                });
            }
        }
    }
    const hoverReadout =
        hoverCursor && !dragging && !hasHeatmapOnly ? findChartHover(drawPoints, hoverCursor.x, Math.max(plotWidth, 100)) : undefined;
    const hoverHasCommonX = hoverReadout ? hoverReadout.entries.every((entry) => entry.xValue === hoverReadout.xValue) : false;
    let hoverTooltipStyle: React.CSSProperties | undefined;
    if (hoverReadout) {
        const minPy = Math.min(...hoverReadout.entries.map((entry) => entry.py));
        const tooltipWidth = Math.min(200, Math.max(112, chartWidth - 16));
        const placeLeft = hoverReadout.px > chartWidth * 0.62;
        const leftPx = placeLeft
            ? Math.max(8, hoverReadout.px - tooltipWidth - 10)
            : Math.min(Math.max(8, hoverReadout.px + 12), Math.max(8, chartWidth - tooltipWidth - 8));
        const topPx = Math.max(6, Math.min(height - 70, minPy - 12));
        hoverTooltipStyle = { left: `${leftPx}px`, top: `${topPx}px`, maxWidth: `${tooltipWidth}px` };
    }

    const resetView = (): void => {
        setDomain(undefined);
        setHoverCursor(undefined);
        setHeatHover(undefined);
    };
    const zoomBy = (factor: number): void => {
        if (hasHeatmapOnly) {
            return;
        }
        setDomain((previous) => zoomChartDomain(previous ?? bounds, bounds, { factor, focusX: 0.5, focusY: 0.5, logX, logY }));
        setHoverCursor(undefined);
    };
    const handleExport = (): void => {
        const svg = svgRef.current;
        if (!svg) {
            onNotice?.('Chart image export is unavailable until the chart finishes rendering.', 'warning');
            return;
        }
        const legend = view.traces.map((trace) => ({
            label: trace.name,
            seriesIndex: trace.traceIndex,
            ...(trace.dash ? { dash: trace.dash } : {}),
            marker: trace.mode.includes('markers'),
            bar: trace.mode === 'bar'
        }));
        void exportChartSvgAsPng(svg, {
            title: chart.title,
            ...(props.exportTitle ? { exportLabel: props.exportTitle } : {}),
            width: chartWidth,
            height,
            includeTitle: hideTitle || props.exportTitle !== undefined,
            ...(legend.length > 0 ? { legend } : {})
        }).then((result) => {
            if (result.ok) {
                onNotice?.(result.message, 'info');
            } else {
                onNotice?.(result.message, 'warning');
            }
        });
    };

    React.useEffect(() => {
        const element = wrapperRef.current;
        if (!element || hasHeatmapOnly) {
            return undefined;
        }
        const onWheel = (event: WheelEvent): void => {
            if (!event.ctrlKey && !event.metaKey) {
                return;
            }
            const rect = element.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) {
                return;
            }
            const svgX = ((event.clientX - rect.left) / rect.width) * chartWidth;
            const svgY = ((event.clientY - rect.top) / rect.height) * height;
            if (svgX < left || svgX > right || svgY < top || svgY > bottom) {
                return;
            }
            event.preventDefault();
            const focusX = (svgX - left) / plotWidth;
            const focusY = 1 - (svgY - top) / plotHeight;
            const factor = event.deltaY < 0 ? 1.25 : 1 / 1.25;
            setDomain((previous) => zoomChartDomain(previous ?? bounds, bounds, { factor, focusX, focusY, logX, logY }));
            setHoverCursor(undefined);
        };
        element.addEventListener('wheel', onWheel, { passive: false });
        return () => element.removeEventListener('wheel', onWheel);
    }, [
        chartWidth,
        height,
        left,
        right,
        top,
        bottom,
        plotWidth,
        plotHeight,
        logX,
        logY,
        hasHeatmapOnly,
        xMinBound,
        xMaxBound,
        yMinBound,
        yMaxBound
    ]);

    const svgPoint = (event: React.PointerEvent<SVGSVGElement>): { readonly x: number; readonly y: number } | undefined => {
        const rect = event.currentTarget.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) {
            return undefined;
        }
        return {
            x: ((event.clientX - rect.left) / rect.width) * chartWidth,
            y: ((event.clientY - rect.top) / rect.height) * height
        };
    };
    const insidePlot = (point: { readonly x: number; readonly y: number }): boolean =>
        point.x >= left && point.x <= right && point.y >= top && point.y <= bottom;
    const onPointerMove = (event: React.PointerEvent<SVGSVGElement>): void => {
        const drag = dragRef.current;
        const point = svgPoint(event);
        if (drag && event.pointerId === drag.pointerId) {
            if (!point) {
                return;
            }
            const dx = (point.x - drag.startX) / plotWidth;
            const dy = (point.y - drag.startY) / plotHeight;
            setDomain(panChartDomain(drag.domain, bounds, { dxFraction: -dx, dyFraction: dy, logX, logY }));
            return;
        }
        if (hasHeatmapOnly) {
            return;
        }
        if (!point || !insidePlot(point)) {
            if (hoverCursor) {
                setHoverCursor(undefined);
            }
            return;
        }
        setHoverCursor({ x: point.x, y: point.y });
    };
    const onPointerDown = (event: React.PointerEvent<SVGSVGElement>): void => {
        if (hasHeatmapOnly || (event.button !== undefined && event.button !== 0)) {
            return;
        }
        const point = svgPoint(event);
        if (!point || !insidePlot(point) || !zoomed) {
            return;
        }
        event.preventDefault();
        dragRef.current = { pointerId: event.pointerId, startX: point.x, startY: point.y, domain: activeDomain };
        setDragging(true);
        setHoverCursor(undefined);
        try {
            event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
            // Pointer capture is best effort in embedded or synthetic environments.
        }
    };
    const finishDrag = (event: React.PointerEvent<SVGSVGElement>): void => {
        const drag = dragRef.current;
        if (!drag || event.pointerId !== drag.pointerId) {
            return;
        }
        dragRef.current = undefined;
        setDragging(false);
        try {
            event.currentTarget.releasePointerCapture(event.pointerId);
        } catch {
            // ignore release failures after capture loss
        }
    };
    const onPointerLeave = (): void => {
        if (!dragRef.current && hoverCursor) {
            setHoverCursor(undefined);
        }
    };

    const handleToolbarKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
        const controls = [zoomInRef.current, zoomOutRef.current, resetRef.current, exportRef.current];
        const targetIndex = controls.findIndex((control) => control === event.target);
        const currentIndex = targetIndex >= 0 ? targetIndex : activeControlIndex;
        const nextIndex = nextChartToolbarIndex(currentIndex, event.key, controls.length);
        if (nextIndex === undefined) {
            return;
        }
        event.preventDefault();
        setActiveControlIndex(nextIndex);
        controls[nextIndex]?.focus();
    };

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
        } else if (event.key === '0' && zoomed) {
            event.preventDefault();
            resetView();
        }
    };

    const ariaLabel =
        props.ariaLabel ?? `${chart.title ? `${chart.title}: ` : ''}${view.summary}${view.sampled ? '. Drawing is sampled.' : ''}`;
    const sampledTotal = view.traces.reduce((total, trace) => total + trace.originalCount, 0);
    const clipId = `nuke-chart-clip-${React.useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const xTitle = chart.xTitle ?? 'x';

    return (
        <figure className="nuke-notebook-chart">
            <div
                className="nuke-notebook-chart-toolbar"
                role="toolbar"
                aria-label="Chart controls"
                aria-orientation="horizontal"
                onKeyDown={handleToolbarKeyDown}
            >
                <span className="nuke-notebook-chart-toolbar-note">
                    {hasHeatmapOnly
                        ? 'Hover cells for values'
                        : zoomed
                          ? 'Drag to pan · Ctrl+scroll to zoom'
                          : 'Hover for values · Ctrl+scroll to zoom'}
                </span>
                <div className="nuke-notebook-chart-toolbar-actions">
                    <Tooltip content="Zoom in" position="top">
                        <button
                            ref={zoomInRef}
                            type="button"
                            className="nuke-notebook-chart-control"
                            aria-label="Zoom in"
                            aria-disabled={hasHeatmapOnly ? 'true' : undefined}
                            tabIndex={activeControlIndex === 0 ? 0 : -1}
                            onFocus={() => setActiveControlIndex(0)}
                            onClick={() => {
                                if (!hasHeatmapOnly) {
                                    zoomBy(1.5);
                                }
                            }}
                        >
                            <span className="codicon codicon-zoom-in" aria-hidden="true" />
                        </button>
                    </Tooltip>
                    <Tooltip content="Zoom out" position="top">
                        <button
                            ref={zoomOutRef}
                            type="button"
                            className="nuke-notebook-chart-control"
                            aria-label="Zoom out"
                            aria-disabled={hasHeatmapOnly ? 'true' : undefined}
                            tabIndex={activeControlIndex === 1 ? 0 : -1}
                            onFocus={() => setActiveControlIndex(1)}
                            onClick={() => {
                                if (!hasHeatmapOnly) {
                                    zoomBy(1 / 1.5);
                                }
                            }}
                        >
                            <span className="codicon codicon-zoom-out" aria-hidden="true" />
                        </button>
                    </Tooltip>
                    <Tooltip content="Reset zoom" position="top">
                        <button
                            ref={resetRef}
                            type="button"
                            className="nuke-notebook-chart-control"
                            aria-label="Reset zoom"
                            aria-disabled={!zoomed ? 'true' : undefined}
                            tabIndex={activeControlIndex === 2 ? 0 : -1}
                            onFocus={() => setActiveControlIndex(2)}
                            onClick={() => {
                                if (zoomed) {
                                    resetView();
                                }
                            }}
                        >
                            <span className="codicon codicon-screen-full" aria-hidden="true" />
                        </button>
                    </Tooltip>
                    <Tooltip content="Export chart as PNG" position="top">
                        <button
                            ref={exportRef}
                            type="button"
                            className="nuke-notebook-chart-control nuke-notebook-chart-control-export"
                            aria-label="Export PNG"
                            tabIndex={activeControlIndex === 3 ? 0 : -1}
                            onFocus={() => setActiveControlIndex(3)}
                            onClick={handleExport}
                        >
                            <span className="codicon codicon-save" aria-hidden="true" />
                            <span>PNG</span>
                        </button>
                    </Tooltip>
                </div>
            </div>
            <div
                ref={wrapperRef}
                className="nuke-notebook-chart-viewport"
                tabIndex={0}
                role="group"
                aria-label="Chart sample inspection"
                aria-description="Hover for values, use the controls to zoom or export, and drag to pan while zoomed."
                data-chart-zoomed={zoomed ? 'true' : 'false'}
                data-chart-dragging={dragging ? 'true' : 'false'}
                onKeyDown={handleKeyDown}
                onDoubleClick={(event) => {
                    if (zoomed) {
                        event.preventDefault();
                        resetView();
                    }
                }}
            >
                <svg
                    ref={svgRef}
                    className="nuke-notebook-chart-svg"
                    viewBox={`0 0 ${chartWidth} ${height}`}
                    role="img"
                    aria-label={ariaLabel}
                    focusable="false"
                    onPointerMove={onPointerMove}
                    onPointerDown={onPointerDown}
                    onPointerUp={finishDrag}
                    onPointerCancel={finishDrag}
                    onPointerLeave={onPointerLeave}
                >
                    <defs>
                        <clipPath id={clipId}>
                            <rect
                                x={left - MARKER_CLIP_PADDING}
                                y={top - MARKER_CLIP_PADDING}
                                width={plotWidth + MARKER_CLIP_PADDING * 2}
                                height={plotHeight + MARKER_CLIP_PADDING * 2}
                            />
                        </clipPath>
                    </defs>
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
                                            onPointerEnter={() => {
                                                setHeatHover({
                                                    px: left + columnIndex * cellWidth + cellWidth / 2,
                                                    py: top + rowIndex * cellHeight + cellHeight / 2,
                                                    text: `${String(view.heatmap?.y[rowIndex] ?? '')}, ${String(view.heatmap?.x[columnIndex] ?? '')}: ${formatChartHoverValue(value)}`
                                                });
                                            }}
                                            onPointerLeave={() => setHeatHover(undefined)}
                                        />
                                    );
                                })
                            )}
                            {view.heatmap.x.length > 0 && (
                                <text x={left} y={bottom + 17} className="nuke-notebook-chart-tick">
                                    {String(view.heatmap.x[0])}
                                </text>
                            )}
                            {view.heatmap.x.length > 1 && (
                                <text x={right} y={bottom + 17} textAnchor="end" className="nuke-notebook-chart-tick">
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
                                    <text x={tick.position} y={bottom + 17} textAnchor="middle" className="nuke-notebook-chart-tick">
                                        {tick.label.length > 14 ? `${tick.label.slice(0, 11)}...` : tick.label}
                                    </text>
                                </g>
                            ))}
                            <line x1={left} x2={left} y1={top} y2={bottom} className="nuke-notebook-chart-axis" />
                            <line x1={left} x2={right} y1={bottom} y2={bottom} className="nuke-notebook-chart-axis" />
                            <g clipPath={`url(#${clipId})`}>
                                {view.traces.map((trace) =>
                                    trace.mode === 'bar'
                                        ? trace.x.map((xValue, index) => {
                                              const x = xAt(xValue);
                                              const y = yAt(trace.y[index]);
                                              if (x === undefined || y === undefined) {
                                                  return null;
                                              }
                                              const zeroY = yAt(0) ?? yAt(yMin <= 0 && yMax >= 0 ? 0 : yMin) ?? bottom;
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
                                {hoverReadout && (
                                    <g data-chart-export-exclude="true" className="nuke-notebook-chart-hover">
                                        <line
                                            x1={hoverReadout.px}
                                            x2={hoverReadout.px}
                                            y1={top}
                                            y2={bottom}
                                            className="nuke-notebook-chart-hover-line"
                                        />
                                        {hoverReadout.entries.map((entry) => (
                                            <circle
                                                key={`hover-${entry.traceIndex}`}
                                                cx={entry.px}
                                                cy={entry.py}
                                                r={5}
                                                className={`nuke-notebook-chart-hover-point ${seriesClass(entry.traceIndex)}`}
                                            />
                                        ))}
                                    </g>
                                )}
                            </g>
                            {showTitle && (
                                <text x={left} y={titleY} className="nuke-notebook-chart-title">
                                    {chart.title}
                                </text>
                            )}
                            {chart.yTitle && (
                                <text x={left} y={yTitleY} className="nuke-notebook-chart-label">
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
                {hoverReadout && hoverTooltipStyle && (
                    <div className="nuke-notebook-chart-tooltip" style={hoverTooltipStyle} role="status" aria-live="off">
                        <div className="nuke-notebook-chart-tooltip-x">
                            {hoverHasCommonX ? `${xTitle}: ${formatChartHoverValue(hoverReadout.xValue)}` : 'Nearest samples'}
                        </div>
                        <ul className="nuke-notebook-chart-tooltip-list">
                            {hoverReadout.entries.map((entry) => (
                                <li key={`tooltip-${entry.traceIndex}`} className="nuke-notebook-chart-tooltip-row">
                                    <span
                                        className={`nuke-notebook-chart-tooltip-swatch ${seriesClass(entry.traceIndex)}`}
                                        aria-hidden="true"
                                    />
                                    <span className="nuke-notebook-chart-tooltip-series">
                                        {entry.traceName}
                                        {!hoverHasCommonX ? ` (${xTitle} ${formatChartHoverValue(entry.xValue)})` : ''}
                                    </span>
                                    <span className="nuke-notebook-chart-tooltip-value">{formatChartHoverValue(entry.yValue)}</span>
                                </li>
                            ))}
                        </ul>
                    </div>
                )}
                {heatHover && (
                    <div
                        className="nuke-notebook-chart-tooltip"
                        style={{
                            left: `${Math.max(8, Math.min(chartWidth - 140, heatHover.px + 10))}px`,
                            top: `${Math.max(6, heatHover.py - 12)}px`
                        }}
                        role="status"
                        aria-live="off"
                    >
                        <div className="nuke-notebook-chart-tooltip-x">{heatHover.text}</div>
                    </div>
                )}
            </div>
            <figcaption className="nuke-notebook-chart-summary">
                {view.summary}
                {sampledTotal > 0 ? ` · ${sampledTotal} parsed samples` : ''}
            </figcaption>
            {!hideLegend && view.traces.length > 0 && (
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
                <NotebookChartSvg chart={props.chart} {...(props.onNotice ? { onNotice: props.onNotice } : {})} />
            )}
        </div>
    );
}
