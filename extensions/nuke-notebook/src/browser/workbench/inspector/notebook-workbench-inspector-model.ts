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
 * Pure view model for the embedded Workbench inspector.
 *
 * Derives kernel/session presentation from real session state, selected-result
 * resolution and endpoint summaries from canonical chart projections, bounded
 * previews for other projections, run/elapsed context and pin comparison
 * selection. No DOM, React or Theia imports live here and nothing mutates a
 * notebook.
 *
 * @module nuke-notebook/browser/workbench/inspector
 */

import { restartDisabledReason } from '../../ux/notebook-restart';
import type { ParsedChart } from '../../results/notebook-chart-table';
import type { PinnedResult } from '../../results/notebook-results-pins';
import type { NotebookOutputRecord, ResultItemRef, ResultOutputProjection } from '../../results/notebook-results-service';
import { deriveCellStates, findCellWithState } from '../../ux/notebook-outline-navigation';
import type { NavigationCellLike } from '../../ux/notebook-outline-navigation';

export const INSPECTOR_COMMANDS = {
    selectKernel: 'notebook.selectKernel',
    chooseEnvironment: 'nuke.notebook.chooseEnvironment',
    restart: 'nuke.notebook.restart',
    shutdown: 'nuke.notebook.shutdown',
    interrupt: 'nuke.notebook.interrupt'
} as const;

export const INSPECTOR_LIMITS = {
    maxTextPreviewChars: 220,
    maxDetailChars: 180,
    maxErrorChars: 200,
    maxCompareLabelChars: 120,
    maxTableColumnNames: 6
} as const;

/** Relative tolerance for an explicit common last x across chart series. */
export const ENDPOINT_X_TOLERANCE = 1e-6;

const LOCAL_TARGET_KINDS = new Set(['system', 'conda', 'venv', 'virtualenv', 'pyenv', 'poetry']);
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/g;

function isPlainFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

function boundedText(value: unknown, maxLength: number): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const cleaned = value.replace(CONTROL_CHAR_PATTERN, ' ').replace(/\s+/g, ' ').trim();
    if (!cleaned) {
        return undefined;
    }
    return cleaned.length > maxLength ? `${cleaned.slice(0, Math.max(0, maxLength - 3))}...` : cleaned;
}

// -----------------------------------------------------------------------------
// Chart endpoint summary and projection summaries
// -----------------------------------------------------------------------------

/** Extract a trailing parenthesized or bracketed unit from a genuine axis title. */
export function extractTrailingUnit(title: string | undefined): string | undefined {
    if (typeof title !== 'string') {
        return undefined;
    }
    const trimmed = title.trim();
    if (!trimmed) {
        return undefined;
    }
    const parenthesized = /^(.*?)\s*\(([^()]{1,40})\)\s*$/.exec(trimmed);
    const bracketed = /^(.*?)\s*\[([^\[\]]{1,40})\]\s*$/.exec(trimmed);
    const match = parenthesized ?? bracketed;
    if (!match) {
        return undefined;
    }
    const unit = match[2]?.trim();
    if (!unit || CONTROL_CHAR_PATTERN.test(unit)) {
        return undefined;
    }
    return unit;
}

function formatCompactNumber(value: number): string {
    if (!Number.isFinite(value)) {
        return '—';
    }
    if (Object.is(value, -0) || value === 0) {
        return '0';
    }
    const magnitude = Math.abs(value);
    if (magnitude >= 1e-4 && magnitude < 1e9) {
        const fixed = Number(value.toPrecision(6));
        return String(fixed);
    }
    return value.toPrecision(6);
}

/** Format a chart endpoint value for display without multiplying percent values. */
export function formatEndpointNumber(value: number): string {
    if (!Number.isFinite(value)) {
        return '—';
    }
    if (value === 0) {
        return '0.000';
    }
    const magnitude = Math.abs(value);
    if (magnitude >= 0.001) {
        return value.toFixed(3);
    }
    return value.toPrecision(3);
}

export interface EndpointRow {
    readonly name: string;
    readonly value: number;
    readonly displayValue: string;
    readonly fullValue: string;
}

export interface EndpointSummary {
    readonly kind: 'endpoint';
    readonly heading: string;
    readonly xValue: number;
    readonly xDisplay: string;
    readonly xUnit?: string;
    readonly yUnit?: string;
    readonly rows: readonly EndpointRow[];
    readonly shortLabel: string;
    readonly fullLabel: string;
}

export interface SeriesFallbackRow {
    readonly name: string;
    readonly samples: number;
    readonly detail: string;
}

export interface SeriesFallbackSummary {
    readonly kind: 'series';
    readonly rows: readonly SeriesFallbackRow[];
    readonly shortLabel: string;
}

export type ChartSummary = EndpointSummary | SeriesFallbackSummary;

function fallbackChartSummary(chart: ParsedChart): SeriesFallbackSummary {
    const rows: SeriesFallbackRow[] = chart.traces.map((trace) => ({
        name: trace.name,
        samples: trace.x.length,
        detail: `${trace.x.length} sample${trace.x.length === 1 ? '' : 's'}`
    }));
    const shortLabel =
        rows.length > 0
            ? `Chart series: ${rows.map((row) => `${row.name} (${row.detail})`).join(', ')}`
            : chart.heatmap
              ? 'Heatmap projection'
              : 'Chart has no numeric series';
    return { kind: 'series', rows, shortLabel };
}

/**
 * Build an explicit common-endpoint summary only when every non-heatmap trace
 * has numeric x/y samples ending at the same last x within a tight tolerance.
 * Units come only from trailing axis-title parentheses/brackets and values are
 * formatted as-is (percent values are never multiplied again).
 */
export function summarizeChart(chart: ParsedChart): ChartSummary {
    if (chart.heatmap || chart.traces.length === 0) {
        return fallbackChartSummary(chart);
    }
    const lastPoints: Array<{ readonly name: string; readonly x: number; readonly y: number }> = [];
    for (const trace of chart.traces) {
        if (!trace.numericX || trace.x.length === 0 || trace.y.length !== trace.x.length) {
            return fallbackChartSummary(chart);
        }
        if (!trace.x.every((entry) => isPlainFiniteNumber(entry))) {
            return fallbackChartSummary(chart);
        }
        if (!trace.y.every((entry) => isPlainFiniteNumber(entry))) {
            return fallbackChartSummary(chart);
        }
        const lastX = trace.x[trace.x.length - 1];
        const lastY = trace.y[trace.y.length - 1];
        if (!isPlainFiniteNumber(lastX) || !isPlainFiniteNumber(lastY)) {
            return fallbackChartSummary(chart);
        }
        lastPoints.push({ name: trace.name, x: lastX, y: lastY });
    }
    if (lastPoints.length === 0) {
        return fallbackChartSummary(chart);
    }
    const commonX = lastPoints[0].x;
    const scale = Math.max(1, ...lastPoints.map((point) => Math.abs(point.x)));
    const tolerance = ENDPOINT_X_TOLERANCE * scale;
    if (lastPoints.some((point) => Math.abs(point.x - commonX) > tolerance)) {
        return fallbackChartSummary(chart);
    }
    const xUnit = extractTrailingUnit(chart.xTitle);
    const yUnit = extractTrailingUnit(chart.yTitle);
    const xDisplay = formatCompactNumber(commonX);
    const heading = `At ${xDisplay}${xUnit ? ` ${xUnit}` : ''}`;
    const rows: EndpointRow[] = lastPoints.map((point) => {
        const numeric = formatEndpointNumber(point.y);
        return {
            name: point.name,
            value: point.y,
            displayValue: `${numeric}${yUnit ?? ''}`,
            fullValue: `${String(point.y)}${yUnit ?? ''}`
        };
    });
    const shortLabel = `${heading}: ${rows.map((row) => `${row.name} ${row.displayValue}`).join(', ')}`;
    const fullLabel = `${heading}: ${rows.map((row) => `${row.name} ${row.fullValue}`).join(', ')}`;
    return {
        kind: 'endpoint',
        heading,
        xValue: commonX,
        xDisplay,
        ...(xUnit ? { xUnit } : {}),
        ...(yUnit ? { yUnit } : {}),
        rows,
        shortLabel,
        fullLabel
    };
}

export function describeProjectionKindShort(projection: ResultOutputProjection): string {
    switch (projection.kind) {
        case 'chart':
            return projection.chart.heatmap && projection.chart.traces.length === 0 ? 'Heatmap' : 'Chart';
        case 'table':
            return 'Table';
        case 'text':
            return 'Text';
        case 'markdown':
            return 'Markdown';
        case 'json':
            return 'JSON';
        case 'image':
            return 'Image';
        case 'animation':
            return 'Animation';
        case 'plotly':
            return projection.figure.is3d ? '3D figure' : 'Figure';
        case 'mesh':
            return '3D mesh';
        case 'widget':
            return 'Saved widget';
        case 'placeholder':
            return 'Output';
    }
}

export function describeOutputKind(projection: ResultOutputProjection): string {
    switch (projection.kind) {
        case 'chart': {
            const traces = projection.chart.traces.length;
            if (projection.chart.heatmap && traces === 0) {
                return 'Heatmap';
            }
            return `Chart · ${traces} series`;
        }
        case 'table':
            return `Table · ${projection.table.previewRows} of ${projection.table.totalRows} rows`;
        case 'text':
            return 'Text';
        case 'markdown':
            return 'Markdown (inert)';
        case 'json':
            return 'JSON';
        case 'image':
            return `Image · ${projection.width}×${projection.height}`;
        case 'animation':
            return `Animation · ${projection.animation.frameCount} frames`;
        case 'plotly':
            return `${projection.figure.is3d ? '3D figure' : projection.figure.hasFrames ? 'Animated figure' : 'Figure'} · ${projection.figure.traceCount} traces`;
        case 'mesh':
            return `3D mesh · ${projection.mesh.vertexCount} vertices`;
        case 'widget':
            return `Saved widget · disconnected (${projection.widget.modelName})`;
        case 'placeholder':
            return `Placeholder · ${projection.reason}`;
    }
}

export interface EndpointProjectionSummary {
    readonly kind: 'endpoint';
    readonly title: string;
    readonly endpoint: EndpointSummary;
    readonly compactLabel: string;
}

export interface SeriesProjectionSummary {
    readonly kind: 'series';
    readonly title: string;
    readonly rows: readonly SeriesFallbackRow[];
    readonly compactLabel: string;
}

export interface TextProjectionSummary {
    readonly kind: 'text';
    readonly title: string;
    readonly preview: string;
    readonly truncated: boolean;
    readonly detail: string;
    readonly compactLabel: string;
}

export interface ImageProjectionSummary {
    readonly kind: 'image';
    readonly title: string;
    readonly detail: string;
    readonly compactLabel: string;
}

export interface TableProjectionSummary {
    readonly kind: 'table';
    readonly title: string;
    readonly detail: string;
    readonly columns: readonly string[];
    readonly columnCount: number;
    readonly totalRows: number;
    readonly previewRows: number;
    readonly truncated: boolean;
    readonly compactLabel: string;
}

export interface PlaceholderProjectionSummary {
    readonly kind: 'placeholder';
    readonly title: string;
    readonly message: string;
    readonly reason: string;
    readonly compactLabel: string;
}

export type ProjectionSummary =
    | EndpointProjectionSummary
    | SeriesProjectionSummary
    | TextProjectionSummary
    | ImageProjectionSummary
    | TableProjectionSummary
    | PlaceholderProjectionSummary;

function projectionTitle(projection: ResultOutputProjection): string {
    if (projection.kind === 'chart') {
        return boundedText(projection.chart.title, 120) ?? 'Output';
    }
    return 'Output';
}

function previewText(text: string, maxChars: number): { preview: string; truncated: boolean } {
    const normalized = text.replace(/\r\n?/g, '\n').trim();
    if (normalized.length <= maxChars) {
        return { preview: normalized, truncated: false };
    }
    return { preview: `${normalized.slice(0, maxChars).trimEnd()}…`, truncated: true };
}

/** Summarize any passive projection with bounded facts for the inspector column. */
export function summarizeProjection(projection: ResultOutputProjection): ProjectionSummary {
    const title = projectionTitle(projection);
    switch (projection.kind) {
        case 'chart': {
            const summary = summarizeChart(projection.chart);
            if (summary.kind === 'endpoint') {
                return {
                    kind: 'endpoint',
                    title,
                    endpoint: summary,
                    compactLabel: summary.shortLabel
                };
            }
            return {
                kind: 'series',
                title,
                rows: summary.rows,
                compactLabel: summary.shortLabel
            };
        }
        case 'table': {
            const columns = projection.table.columns
                .slice(0, INSPECTOR_LIMITS.maxTableColumnNames)
                .map((column) => boundedText(column.name, 48) ?? column.name);
            const columnCount = projection.table.columns.length;
            const totalRows = projection.table.totalRows;
            const detail = `${columnCount} column${columnCount === 1 ? '' : 's'} · ${totalRows} row${totalRows === 1 ? '' : 's'}${
                projection.table.truncated ? ` · preview ${projection.table.previewRows}` : ''
            }`;
            return {
                kind: 'table',
                title,
                detail,
                columns,
                columnCount,
                totalRows,
                previewRows: projection.table.previewRows,
                truncated: projection.table.truncated,
                compactLabel: detail
            };
        }
        case 'text':
        case 'markdown':
        case 'json': {
            const preview = previewText(projection.text, INSPECTOR_LIMITS.maxTextPreviewChars);
            const truncated = preview.truncated || projection.displayTruncated;
            const detail = `${projection.kind === 'json' ? 'JSON' : projection.kind === 'markdown' ? 'Markdown' : 'Text'} · ${projection.byteLength} bytes${
                truncated ? ' · preview truncated' : ''
            }`;
            const compactText = previewText(projection.text, 140);
            return {
                kind: 'text',
                title,
                preview: preview.preview,
                truncated,
                detail,
                compactLabel: compactText.preview || 'Empty text output'
            };
        }
        case 'image':
            return {
                kind: 'image',
                title,
                detail: `${projection.width}×${projection.height} px · ${projection.mime}`,
                compactLabel: `${projection.width}×${projection.height} image`
            };
        case 'animation': {
            const detail = `${projection.animation.frameCount} frames · ${projection.animation.width}×${projection.animation.height} px · ${(projection.animation.totalDurationMs / 1000).toFixed(3)} s · opens paused`;
            return {
                kind: 'text',
                title,
                preview: detail,
                truncated: false,
                detail: 'Saved bounded animation',
                compactLabel: `${projection.animation.frameCount}-frame animation`
            };
        }
        case 'plotly': {
            const detail = `${projection.figure.is3d ? '3D' : projection.figure.hasFrames ? `${projection.figure.frameCount}-frame` : '2D'} Plotly figure · ${projection.figure.traceCount} traces · ${projection.figure.summaryLines.slice(0, 2).join(' · ')}`;
            return {
                kind: 'text',
                title,
                preview: detail,
                truncated: false,
                detail: projection.figure.is3d || projection.figure.hasFrames ? 'Explicit activation required' : 'Local Plotly view',
                compactLabel: `${projection.figure.traceCount}-trace ${projection.figure.is3d ? '3D figure' : 'figure'}`
            };
        }
        case 'mesh': {
            const detail = `${projection.mesh.vertexCount} vertices · ${projection.mesh.triangleCount} triangles · ${projection.mesh.fields.length} fields · activation required`;
            return {
                kind: 'text',
                title,
                preview: detail,
                truncated: false,
                detail: 'Portable inline mesh data',
                compactLabel: `${projection.mesh.vertexCount} vertices · ${projection.mesh.triangleCount} triangles`
            };
        }
        case 'widget': {
            const detail = `${projection.widget.modelName} · saved state only (disconnected)`;
            return {
                kind: 'text',
                title,
                preview: detail,
                truncated: false,
                detail: 'Saved widget · disconnected',
                compactLabel: `Saved widget · ${projection.widget.modelName}`
            };
        }
        case 'placeholder':
            return {
                kind: 'placeholder',
                title,
                message: boundedText(projection.message, INSPECTOR_LIMITS.maxTextPreviewChars) ?? 'Output unavailable.',
                reason: projection.reason,
                compactLabel: boundedText(projection.message, INSPECTOR_LIMITS.maxDetailChars) ?? 'Output unavailable.'
            };
    }
}

// -----------------------------------------------------------------------------
// Selected result resolution
// -----------------------------------------------------------------------------

export interface SelectedOutputRefLike {
    readonly documentKey: string;
    readonly cellHandle: number;
    readonly outputId: string;
}

export interface InspectedResult {
    readonly record: NotebookOutputRecord;
    readonly source: 'selected' | 'cell' | 'last-viewed' | 'latest';
    readonly label: string;
    readonly cellOutputs: readonly NotebookOutputRecord[];
    readonly showChooser: boolean;
}

export interface InspectedResultResolution {
    readonly result?: InspectedResult;
    readonly staleNotice?: string;
    readonly emptyMessage?: string;
}

export interface ResolveInspectedResultInput {
    readonly outputs: readonly NotebookOutputRecord[];
    readonly currentDocumentKey?: string;
    readonly selectedOutput?: SelectedOutputRefLike;
    readonly selectedCellHandle?: number;
    readonly selectedCellKind?: number;
    readonly lastViewed?: SelectedOutputRefLike;
}

const MARKDOWN_CELL_KIND = 1;

function findOutputRecord(
    outputs: readonly NotebookOutputRecord[],
    ref: SelectedOutputRefLike | undefined,
    currentDocumentKey: string | undefined
): NotebookOutputRecord | undefined {
    if (!ref) {
        return undefined;
    }
    if (currentDocumentKey !== undefined && ref.documentKey !== currentDocumentKey) {
        return undefined;
    }
    const match = outputs.find(
        (record) =>
            record.documentKey === ref.documentKey &&
            record.cellHandle === ref.cellHandle &&
            record.outputId === ref.outputId &&
            (currentDocumentKey === undefined || record.documentKey === currentDocumentKey)
    );
    return match;
}

/**
 * Prefer an explicitly selected output, then the selected cell's output, then
 * a clearly labelled last viewed output from the same notebook. Never silently
 * attributes a previous result to a selected heading.
 */
export function resolveInspectedResult(input: ResolveInspectedResultInput): InspectedResultResolution {
    const { outputs, currentDocumentKey, selectedOutput, selectedCellHandle, selectedCellKind, lastViewed } = input;
    let staleNotice: string | undefined;
    const explicit = findOutputRecord(outputs, selectedOutput, currentDocumentKey);
    if (explicit) {
        const cellOutputs = outputs.filter((record) => record.cellHandle === explicit.cellHandle);
        return {
            result: {
                record: explicit,
                source: 'selected',
                label: 'Selected result',
                cellOutputs,
                showChooser: cellOutputs.length > 1
            }
        };
    }
    if (selectedOutput && (currentDocumentKey === undefined || selectedOutput.documentKey === currentDocumentKey)) {
        staleNotice = 'The selected output changed or was cleared.';
    }

    if (selectedCellHandle !== undefined) {
        const cellOutputs = outputs.filter((record) => record.cellHandle === selectedCellHandle);
        if (cellOutputs.length > 0) {
            const preferred =
                (lastViewed &&
                    cellOutputs.find((record) => record.outputId === lastViewed.outputId && record.cellHandle === lastViewed.cellHandle)) ??
                cellOutputs[0];
            if (
                !staleNotice &&
                lastViewed &&
                lastViewed.cellHandle === selectedCellHandle &&
                (currentDocumentKey === undefined || lastViewed.documentKey === currentDocumentKey) &&
                !cellOutputs.some((record) => record.outputId === lastViewed.outputId)
            ) {
                staleNotice = 'The cell output changed since it was last viewed.';
            }
            return {
                ...(staleNotice ? { staleNotice } : {}),
                result: {
                    record: preferred,
                    source: 'cell',
                    label: 'Selected result',
                    cellOutputs,
                    showChooser: cellOutputs.length > 1
                }
            };
        }
        const viewed = findOutputRecord(outputs, lastViewed, currentDocumentKey);
        if (viewed) {
            const viewedCellOutputs = outputs.filter((record) => record.cellHandle === viewed.cellHandle);
            return {
                ...(staleNotice ? { staleNotice } : {}),
                result: {
                    record: viewed,
                    source: 'last-viewed',
                    label: 'Last viewed result',
                    cellOutputs: viewedCellOutputs,
                    showChooser: viewedCellOutputs.length > 1
                }
            };
        }
        if (lastViewed && (currentDocumentKey === undefined || lastViewed.documentKey === currentDocumentKey)) {
            staleNotice = staleNotice ?? 'The last viewed result is no longer current; its output changed or was cleared.';
        }
        if (
            selectedCellKind === MARKDOWN_CELL_KIND &&
            !staleNotice &&
            outputs.length > 0 &&
            (currentDocumentKey === undefined || outputs.every((record) => record.documentKey === currentDocumentKey))
        ) {
            const latest = outputs[outputs.length - 1];
            const latestCellOutputs = outputs.filter((record) => record.cellHandle === latest.cellHandle);
            return {
                result: {
                    record: latest,
                    source: 'latest',
                    label: 'Latest result',
                    cellOutputs: latestCellOutputs,
                    showChooser: false
                }
            };
        }
        const emptyMessage =
            selectedCellKind === MARKDOWN_CELL_KIND
                ? 'This heading has no output. Select a code cell or result to inspect.'
                : 'This cell has no output.';
        return {
            ...(staleNotice ? { staleNotice } : {}),
            emptyMessage
        };
    }

    const viewed = findOutputRecord(outputs, lastViewed, currentDocumentKey);
    if (viewed) {
        const viewedCellOutputs = outputs.filter((record) => record.cellHandle === viewed.cellHandle);
        return {
            ...(staleNotice ? { staleNotice } : {}),
            result: {
                record: viewed,
                source: 'last-viewed',
                label: 'Last viewed result',
                cellOutputs: viewedCellOutputs,
                showChooser: viewedCellOutputs.length > 1
            }
        };
    }
    if (lastViewed && (currentDocumentKey === undefined || lastViewed.documentKey === currentDocumentKey)) {
        staleNotice = staleNotice ?? 'The last viewed result is no longer current; its output changed or was cleared.';
    }
    if (
        !staleNotice &&
        outputs.length > 0 &&
        (currentDocumentKey === undefined || outputs.every((record) => record.documentKey === currentDocumentKey))
    ) {
        const latest = outputs[outputs.length - 1];
        const latestCellOutputs = outputs.filter((record) => record.cellHandle === latest.cellHandle);
        return {
            result: {
                record: latest,
                source: 'latest',
                label: 'Latest result',
                cellOutputs: latestCellOutputs,
                showChooser: false
            }
        };
    }
    return {
        ...(staleNotice ? { staleNotice } : {}),
        emptyMessage: outputs.length > 0 ? 'Select a cell or output to inspect.' : undefined
    };
}

export function describeOutputOption(record: NotebookOutputRecord, index: number): string {
    return `Output ${index + 1} · ${describeProjectionKindShort(record.projection)}`;
}

export function describeOutputOrigin(record: Pick<NotebookOutputRecord, 'cellLabel' | 'runLabel'>, liveSession: boolean): string {
    const state = liveSession ? (record.runLabel ? `${record.runLabel} · Live` : 'Live output') : 'Saved output';
    return `${record.cellLabel} · ${state}`;
}

// -----------------------------------------------------------------------------
// Kernel/session presentation and actions
// -----------------------------------------------------------------------------

export type KernelStatusTone = 'idle' | 'running' | 'starting' | 'failed' | 'disconnected' | 'none';

export interface InspectorSessionStateLike {
    readonly targetConfirmed?: boolean;
    readonly status?: string;
    readonly target?: {
        readonly displayName?: string;
        readonly pythonVersion?: string;
        readonly kind?: string;
    };
    readonly session?: unknown;
    readonly error?: { readonly message?: string };
    readonly startedAt?: number;
    readonly activeCellHandles?: readonly number[];
    readonly queuedCellHandles?: readonly number[];
}

export interface KernelPresentation {
    readonly targetName: string;
    readonly statusText: string;
    readonly statusTone: KernelStatusTone;
    readonly live: boolean;
    readonly detail?: string;
    readonly savedOutputsOnly: boolean;
    readonly errorMessage?: string;
    readonly startedAt?: number;
    readonly activeCellHandles: readonly number[];
    readonly queuedCellHandles: readonly number[];
    readonly hasTarget: boolean;
}

function sanitizeHandleList(value: readonly number[] | undefined): number[] {
    if (!Array.isArray(value)) {
        return [];
    }
    return value.filter((handle) => typeof handle === 'number' && Number.isFinite(handle));
}

function formatPythonVersion(value: string | undefined): string | undefined {
    const text = boundedText(value, 40);
    if (!text) {
        return undefined;
    }
    return /^python\b/i.test(text) ? text : `Python ${text}`;
}

/** Describe local/known target kinds only; never invent a target identity. */
export function describeTargetKind(kind: string | undefined): string | undefined {
    if (typeof kind !== 'string') {
        return undefined;
    }
    const normalized = kind.trim().toLowerCase();
    if (!normalized) {
        return undefined;
    }
    return LOCAL_TARGET_KINDS.has(normalized) ? 'Local kernel' : 'Notebook target';
}

export function buildKernelPresentation(input: {
    readonly sessionState?: InspectorSessionStateLike;
    readonly selectedKernelLabel?: string;
    readonly outputsExist?: boolean;
    readonly runningExecution?: boolean;
}): KernelPresentation {
    const state = input.sessionState;
    const targetName = boundedText(state?.target?.displayName, 80) ?? boundedText(input.selectedKernelLabel, 80) ?? 'No kernel selected';
    const hasTarget = !!boundedText(state?.target?.displayName, 80) || !!boundedText(input.selectedKernelLabel, 80);
    const version = formatPythonVersion(state?.target?.pythonVersion);
    const kindLabel = describeTargetKind(state?.target?.kind);
    const detailParts = [version, kindLabel].filter((part): part is string => !!part);
    const detail = detailParts.length > 0 ? detailParts.join(' · ') : undefined;
    const activeCellHandles = sanitizeHandleList(state?.activeCellHandles);
    const queuedCellHandles = sanitizeHandleList(state?.queuedCellHandles);
    const rawStatus = typeof state?.status === 'string' ? state.status.trim().toLowerCase() : '';
    const running = input.runningExecution === true || activeCellHandles.length > 0;

    let statusText: string;
    let statusTone: KernelStatusTone;
    let live = false;
    if (rawStatus === 'failed') {
        statusText = 'Failed';
        statusTone = 'failed';
    } else if (rawStatus === 'disconnected') {
        statusText = 'Disconnected';
        statusTone = 'disconnected';
    } else if (rawStatus === 'starting') {
        statusText = 'Starting';
        statusTone = 'starting';
        live = true;
    } else if (rawStatus === 'restarting') {
        statusText = 'Restarting';
        statusTone = 'starting';
        live = true;
    } else if (rawStatus === 'interrupting') {
        statusText = 'Interrupting';
        statusTone = 'running';
        live = true;
    } else if (rawStatus === 'shuttingdown' || rawStatus === 'shutting_down' || rawStatus === 'stopping') {
        statusText = 'Shutting down';
        statusTone = 'starting';
        live = true;
    } else if (rawStatus === 'busy' || rawStatus === 'running' || running) {
        statusText = 'Running';
        statusTone = 'running';
        live = true;
    } else if (rawStatus === 'ready') {
        statusText = 'Idle';
        statusTone = 'idle';
        live = true;
    } else if (state?.session !== undefined) {
        statusText = 'Idle';
        statusTone = 'idle';
        live = true;
    } else if (hasTarget) {
        statusText = 'Not connected';
        statusTone = 'disconnected';
    } else {
        statusText = 'No session';
        statusTone = 'none';
    }

    const errorRaw = state?.error?.message;
    const errorMessage = errorRaw ? boundedText(errorRaw, INSPECTOR_LIMITS.maxErrorChars) : undefined;
    return {
        targetName,
        statusText,
        statusTone,
        live,
        ...(detail ? { detail } : {}),
        savedOutputsOnly: !live && input.outputsExist === true,
        ...(errorMessage ? { errorMessage } : {}),
        ...(isPlainFiniteNumber(state?.startedAt) ? { startedAt: state.startedAt } : {}),
        activeCellHandles,
        queuedCellHandles,
        hasTarget
    };
}

export interface SelectKernelAction {
    readonly enabled: boolean;
    readonly commandId: string;
    readonly mode: 'choose-environment' | 'stock-kernel' | 'unavailable';
    readonly args: readonly unknown[];
    readonly reason?: string;
}

export function resolveSelectKernelAction(input: {
    readonly commandAvailable: (commandId: string) => boolean;
    readonly model?: unknown;
}): SelectKernelAction {
    if (input.commandAvailable(INSPECTOR_COMMANDS.chooseEnvironment)) {
        return {
            enabled: true,
            commandId: INSPECTOR_COMMANDS.chooseEnvironment,
            mode: 'choose-environment',
            args: []
        };
    }
    if (input.commandAvailable(INSPECTOR_COMMANDS.selectKernel)) {
        return {
            enabled: true,
            commandId: INSPECTOR_COMMANDS.selectKernel,
            mode: 'stock-kernel',
            args: input.model !== undefined ? [input.model] : []
        };
    }
    return {
        enabled: false,
        commandId: INSPECTOR_COMMANDS.selectKernel,
        mode: 'unavailable',
        args: [],
        reason: 'Select Kernel is unavailable in this build.'
    };
}

export interface InspectorMenuAction {
    readonly id: 'restart' | 'shutdown' | 'interrupt';
    readonly label: string;
    readonly commandId: string;
    readonly enabled: boolean;
    readonly reason?: string;
}

export function buildKernelLifecycleActions(input: {
    readonly kernel: KernelPresentation;
    readonly sessionState?: InspectorSessionStateLike;
    readonly commandAvailable: (commandId: string) => boolean;
}): readonly InspectorMenuAction[] {
    const { kernel, sessionState, commandAvailable } = input;
    const hasLiveSession =
        sessionState?.session !== undefined ||
        kernel.statusTone === 'starting' ||
        kernel.statusTone === 'running' ||
        (kernel.statusTone === 'idle' && kernel.live);
    const canRestart = commandAvailable(INSPECTOR_COMMANDS.restart) && !restartDisabledReason(sessionState);
    const canShutdown = commandAvailable(INSPECTOR_COMMANDS.shutdown) && hasLiveSession;
    const canInterrupt =
        commandAvailable(INSPECTOR_COMMANDS.interrupt) && (kernel.statusTone === 'running' || kernel.activeCellHandles.length > 0);

    const restartReason = !commandAvailable(INSPECTOR_COMMANDS.restart)
        ? 'Restart is unavailable in this build.'
        : canRestart
          ? undefined
          : restartDisabledReason(sessionState);
    const shutdownReason = !commandAvailable(INSPECTOR_COMMANDS.shutdown)
        ? 'Shutdown is unavailable in this build.'
        : canShutdown
          ? undefined
          : 'No active kernel session to shut down.';
    const interruptReason = !commandAvailable(INSPECTOR_COMMANDS.interrupt)
        ? 'Interrupt is unavailable in this build.'
        : canInterrupt
          ? undefined
          : 'The kernel is not running a cell.';

    return [
        {
            id: 'restart',
            label: 'Restart Kernel',
            commandId: INSPECTOR_COMMANDS.restart,
            enabled: canRestart,
            ...(restartReason ? { reason: restartReason } : {})
        },
        {
            id: 'interrupt',
            label: 'Interrupt Kernel',
            commandId: INSPECTOR_COMMANDS.interrupt,
            enabled: canInterrupt,
            ...(interruptReason ? { reason: interruptReason } : {})
        },
        {
            id: 'shutdown',
            label: 'Shutdown Kernel',
            commandId: INSPECTOR_COMMANDS.shutdown,
            enabled: canShutdown,
            ...(shutdownReason ? { reason: shutdownReason } : {})
        }
    ];
}

// -----------------------------------------------------------------------------
// Run context
// -----------------------------------------------------------------------------

export interface RunJumpAction {
    readonly handle: number;
    readonly label: 'Jump to Running' | 'Jump to Failure';
    readonly tone: 'running' | 'failed';
}

export interface RunPresentation {
    readonly kind: 'running' | 'failed' | 'completed';
    readonly cellHandle: number;
    readonly cellNumber: number;
    readonly statusLabel: string;
    readonly elapsedMs?: number;
    readonly elapsedLabel?: string;
    readonly actions: readonly RunJumpAction[];
    readonly runningHandle?: number;
    readonly failureHandle?: number;
}

/** Format a real elapsed duration; one decimal under a minute, compact above. */
export function formatRunElapsed(ms: number | undefined): string | undefined {
    if (!isPlainFiniteNumber(ms) || ms < 0) {
        return undefined;
    }
    if (ms < 60_000) {
        return `${(ms / 1000).toFixed(1)} s`;
    }
    const totalSeconds = Math.floor(ms / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    if (minutes < 60) {
        return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
    }
    const hours = Math.floor(minutes / 60);
    const remainingMinutes = minutes % 60;
    return remainingMinutes > 0 ? `${hours}h ${remainingMinutes}m` : `${hours}h`;
}

export function buildRunPresentation(input: {
    readonly cells: readonly NavigationCellLike[];
    readonly sessionState?: InspectorSessionStateLike;
    readonly selectedHandle?: number;
    readonly now?: number;
}): RunPresentation | undefined {
    const cells = input.cells;
    if (cells.length === 0) {
        return undefined;
    }
    const sessionStateForStates = input.sessionState
        ? {
              activeCellHandles: input.sessionState.activeCellHandles,
              queuedCellHandles: input.sessionState.queuedCellHandles
          }
        : undefined;
    const states = deriveCellStates(cells, sessionStateForStates);
    const selectedHandle = input.selectedHandle;
    const selectedState = selectedHandle !== undefined ? states.get(selectedHandle)?.state : undefined;
    const runningHandle = selectedState === 'running' ? selectedHandle : findCellWithState(cells, states, ['running'], undefined, 'next');
    const failureHandle = selectedState === 'failed' ? selectedHandle : findCellWithState(cells, states, ['failed'], undefined, 'next');
    const now = isPlainFiniteNumber(input.now) ? input.now : Date.now();
    const cellNumberFor = (handle: number): number | undefined => {
        const index = cells.findIndex((cell) => cell.handle === handle);
        return index >= 0 ? index + 1 : undefined;
    };
    const cellFor = (handle: number | undefined): NavigationCellLike | undefined =>
        handle === undefined ? undefined : cells.find((cell) => cell.handle === handle);
    const runningNumber = runningHandle !== undefined ? cellNumberFor(runningHandle) : undefined;
    const failureNumber = failureHandle !== undefined ? cellNumberFor(failureHandle) : undefined;
    const actions: RunJumpAction[] = [];
    if (runningHandle !== undefined) {
        actions.push({ handle: runningHandle, label: 'Jump to Running', tone: 'running' });
    }
    if (failureHandle !== undefined) {
        actions.push({ handle: failureHandle, label: 'Jump to Failure', tone: 'failed' });
    }

    if (runningHandle !== undefined && runningNumber !== undefined) {
        const cell = cellFor(runningHandle);
        const runStart = cell?.internalMetadata?.runStartTime;
        const startedAt = isPlainFiniteNumber(runStart) ? runStart : input.sessionState?.startedAt;
        const elapsedMs = isPlainFiniteNumber(startedAt) ? Math.max(0, now - startedAt) : undefined;
        const elapsedLabel = formatRunElapsed(elapsedMs);
        return {
            kind: 'running',
            cellHandle: runningHandle,
            cellNumber: runningNumber,
            statusLabel: 'Running',
            ...(elapsedMs !== undefined ? { elapsedMs } : {}),
            ...(elapsedLabel ? { elapsedLabel } : {}),
            actions,
            runningHandle,
            ...(failureHandle !== undefined ? { failureHandle } : {})
        };
    }

    if (failureHandle !== undefined && failureNumber !== undefined) {
        const cell = cellFor(failureHandle);
        const start = cell?.internalMetadata?.runStartTime;
        const end = cell?.internalMetadata?.runEndTime;
        const elapsedMs = isPlainFiniteNumber(start) && isPlainFiniteNumber(end) && end >= start ? end - start : undefined;
        const elapsedLabel = formatRunElapsed(elapsedMs);
        return {
            kind: 'failed',
            cellHandle: failureHandle,
            cellNumber: failureNumber,
            statusLabel: 'Failed',
            ...(elapsedMs !== undefined ? { elapsedMs } : {}),
            ...(elapsedLabel ? { elapsedLabel } : {}),
            actions,
            ...(runningHandle !== undefined ? { runningHandle } : {}),
            failureHandle
        };
    }

    if (selectedHandle === undefined) {
        return undefined;
    }
    const selectedCell = cellFor(selectedHandle);
    const selectedNumber = cellNumberFor(selectedHandle);
    const metadata = selectedCell?.internalMetadata;
    if (!selectedCell || selectedNumber === undefined || !metadata) {
        return undefined;
    }
    const hasObservedRun =
        typeof metadata.lastRunSuccess === 'boolean' ||
        isPlainFiniteNumber(metadata.runStartTime) ||
        isPlainFiniteNumber(metadata.runEndTime);
    if (!hasObservedRun) {
        return undefined;
    }
    const start = metadata.runStartTime;
    const end = metadata.runEndTime;
    const elapsedMs = isPlainFiniteNumber(start) && isPlainFiniteNumber(end) && end >= start ? end - start : undefined;
    const elapsedLabel = formatRunElapsed(elapsedMs);
    return {
        kind: 'completed',
        cellHandle: selectedHandle,
        cellNumber: selectedNumber,
        statusLabel: metadata.lastRunSuccess === true ? 'Last run succeeded' : 'Last run',
        ...(elapsedMs !== undefined ? { elapsedMs } : {}),
        ...(elapsedLabel ? { elapsedLabel } : {}),
        actions: []
    };
}

// -----------------------------------------------------------------------------
// Pins and comparison selection
// -----------------------------------------------------------------------------

export function resultRefKey(ref: ResultItemRef): string {
    return ref.kind === 'pin' ? `pin:${ref.pinId}` : `output:${ref.documentKey}:${ref.cellHandle}:${ref.outputId}`;
}

export interface CompareChoice {
    readonly key: string;
    readonly ref: ResultItemRef;
    readonly label: string;
    readonly group: 'pins' | 'outputs';
}

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Format a pin choice label with its captured run unless the label already names that run. */
export function formatComparePinLabel(pin: PinnedResult): string {
    const baseLabel = boundedText(pin.label, INSPECTOR_LIMITS.maxCompareLabelChars) ?? 'Pinned result';
    const runLabel = boundedText(pin.runLabel, 48);
    if (!runLabel) {
        return baseLabel;
    }
    const runPattern = new RegExp(`(?:^|\\b)${escapeRegExp(runLabel)}(?:\\b|$)`, 'i');
    if (runPattern.test(baseLabel)) {
        return baseLabel;
    }
    const suffix = ` · ${runLabel}`;
    const maxBaseLength = Math.max(12, INSPECTOR_LIMITS.maxCompareLabelChars - suffix.length);
    const base = boundedText(pin.label, maxBaseLength) ?? 'Pinned result';
    return `${base}${suffix}`;
}

export function buildCompareChoices(input: {
    readonly pins: readonly PinnedResult[];
    readonly outputs: readonly NotebookOutputRecord[];
}): readonly CompareChoice[] {
    const choices: CompareChoice[] = [];
    for (const pin of input.pins) {
        const ref: ResultItemRef = { kind: 'pin', pinId: pin.pinId };
        choices.push({
            key: resultRefKey(ref),
            ref,
            label: formatComparePinLabel(pin),
            group: 'pins'
        });
    }
    for (const output of input.outputs) {
        const ref: ResultItemRef = {
            kind: 'output',
            documentKey: output.documentKey,
            cellHandle: output.cellHandle,
            outputId: output.outputId,
            identity: output.identity
        };
        choices.push({
            key: resultRefKey(ref),
            ref,
            label:
                boundedText(`${output.cellLabel} · ${output.runLabel ?? 'Saved output'}`, INSPECTOR_LIMITS.maxCompareLabelChars) ??
                'Current output',
            group: 'outputs'
        });
    }
    return choices;
}

export interface CompareSelectionValidation {
    readonly ok: boolean;
    readonly reason?: string;
    readonly baseline?: CompareChoice;
    readonly latest?: CompareChoice;
}

export function validateCompareSelection(
    choices: readonly CompareChoice[],
    baselineKey: string | undefined,
    latestKey: string | undefined
): CompareSelectionValidation {
    const baseline = baselineKey ? choices.find((choice) => choice.key === baselineKey) : undefined;
    const latest = latestKey ? choices.find((choice) => choice.key === latestKey) : undefined;
    if (!baseline) {
        return { ok: false, reason: 'Choose a baseline result.' };
    }
    if (!latest) {
        return { ok: false, reason: 'Choose a latest result.' };
    }
    if (baseline.key === latest.key) {
        return { ok: false, reason: 'Choose two different results.' };
    }
    return { ok: true, baseline, latest };
}

export function formatPinTimestamp(timestamp: number): string {
    if (!isPlainFiniteNumber(timestamp)) {
        return 'unknown time';
    }
    try {
        const iso = new Date(timestamp).toISOString();
        return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
    } catch {
        return 'unknown time';
    }
}

export interface InspectorPinView {
    readonly key: string;
    readonly pin: PinnedResult;
    readonly projection: ResultOutputProjection;
    readonly title: string;
    readonly pinnedAtLabel: string;
    readonly scopeLabel?: string;
    readonly detached: boolean;
    readonly detachedLabel?: string;
    readonly summary: ProjectionSummary;
    readonly ref: ResultItemRef;
}

export function buildInspectorPinView(input: {
    readonly pin: PinnedResult;
    readonly projection: ResultOutputProjection;
    readonly sourceCellExists?: boolean;
}): InspectorPinView {
    const { pin, projection } = input;
    const ref: ResultItemRef = { kind: 'pin', pinId: pin.pinId };
    const sourceCell = boundedText(pin.sourceCellLabel, 96);
    const scopeParts = [sourceCell, pin.runLabel, pin.targetDisplayName].filter(
        (part): part is string => typeof part === 'string' && part.trim().length > 0
    );
    const detached = pin.detached || input.sourceCellExists === false;
    const detachedLabel = pin.detached ? 'Source detached' : input.sourceCellExists === false ? 'Source cell missing' : undefined;
    return {
        key: resultRefKey(ref),
        pin,
        projection,
        title: boundedText(pin.label, 140) ?? 'Pinned result',
        pinnedAtLabel: formatPinTimestamp(pin.pinnedAt),
        ...(scopeParts.length > 0 ? { scopeLabel: boundedText(scopeParts.join(' · '), 180) } : {}),
        detached,
        ...(detachedLabel ? { detachedLabel } : {}),
        summary: summarizeProjection(projection),
        ref
    };
}
