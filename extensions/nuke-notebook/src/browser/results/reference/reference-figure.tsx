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
 * Props-only applied reference comparison result.
 *
 * The component reads only the frozen applied snapshot and active metric. It
 * never reads a draft, live notebook output, kernel or Theia service. Charts
 * are local SVG with shared domains, marker shapes, dashed calculation lines,
 * reference-only supplied uncertainty bars, keyboard row inspection and the
 * same aligned data available in the table and explicit exports.
 */

import * as React from '@theia/core/shared/react';
import { METRIC_OPTIONS } from './reference-types';
import type { Applied, AppliedGroup, PlotView, Scale } from './reference-types';
import type { Metric, ReferenceFigureProps, Source } from './reference-types';
import { REFERENCE_TEXT_LIMITS } from './reference-types';
import {
    applyReferenceGroupScaleChange,
    buildReferenceChartScene,
    defaultReferenceFigureView,
    describeReferenceGroupRow,
    describeReferenceRow,
    downloadReferenceCsv,
    downloadReferenceGroupCsv,
    evidenceLabel,
    exportReferencePng,
    formatCoordinateLabel,
    fullyMaskedMetricExplanation,
    maskReasonLabel,
    maskedRowReason,
    metricDefinition,
    metricHeading,
    metricLabel,
    nextReferenceRowIndex,
    normalizeReferenceGroupView,
    referenceExportAllowed,
    referenceExportButtonLabels,
    referenceGroupUncertaintyWording,
    referenceUncertaintyWording,
    resolveReferenceGroupModel,
    resolveReferenceUncertaintyDisplayState,
    resolveReferenceUncertaintySeriesState,
    rowCoordinateText,
    samplingLabel,
    sanitizeReferenceDisplayText,
    sourceKindLabel,
    spectralDeclarationLabel,
    summarizeReferenceGroupUncertaintyOverlap,
    summarizeReferenceMasks,
    uncertaintyTypeLabel,
    validateReferenceGroupScales
} from './reference-export';
import type { ReferenceChartScene, ReferenceScenePrimitive, ReferenceUncertaintySeriesState } from './reference-export';
import { ReferenceTable } from './reference-table';
import {
    applyPlotViewScaleChange,
    applyPlotViewUncertaintyIds,
    collectPlotViewSamples,
    hasSuppliedUncertainty,
    isolateUncertaintySelection,
    resetInvalidPlotViewScales,
    toggleUncertaintySelection,
    updateSymlogConstant
} from './reference-scale';
import type { ReferenceAxisName } from './reference-scale';
import './reference-figure.css';

const DEFAULT_CHART_WIDTH = 360;
const MIN_CHART_WIDTH = 120;
const MAX_CHART_WIDTH = 1_400;
const CSV_BUSY_RELEASE_MS = 160;

function shortDigest(source: Source): string | undefined {
    if (source.kind !== 'csv') {
        return undefined;
    }
    return source.digest.slice(0, REFERENCE_TEXT_LIMITS.shortDigestLength);
}

function sourceRun(source: Source): string | undefined {
    return source.kind === 'pin' || source.kind === 'output' ? source.run : undefined;
}

function firstSymlogConstant(view: PlotView | undefined): number | undefined {
    if (!view) {
        return undefined;
    }
    for (const scale of [view.x, view.overlay, view.derived]) {
        if (scale.kind === 'symlog' && Number.isFinite(scale.constant) && scale.constant > 0) {
            return scale.constant;
        }
    }
    return undefined;
}

function parsePositiveFiniteConstant(text: string): number | undefined {
    const trimmed = text.trim();
    if (!trimmed) {
        return undefined;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

export interface ReferenceSymlogConstantState {
    readonly accepted: number;
    readonly draft: string;
}

/** Accepted symlog constant represented by a view, or undefined when no axis uses symlog. */
export function referenceSymlogConstantFromView(view: PlotView | undefined): number | undefined {
    return firstSymlogConstant(view);
}

/** Initial accepted constant and editable draft derived from the controlled view, falling back to 1. */
export function createReferenceSymlogConstantState(view?: PlotView): ReferenceSymlogConstantState {
    const accepted = referenceSymlogConstantFromView(view) ?? 1;
    return { accepted, draft: String(accepted) };
}

/** Edit only the text draft; the accepted numeric constant changes after validation succeeds. */
export function editReferenceSymlogConstantDraft(state: ReferenceSymlogConstantState, text: string): ReferenceSymlogConstantState {
    return { ...state, draft: text };
}

/** Commit a validated positive constant; refused or invalid values never replace the accepted constant. */
export function acceptReferenceSymlogConstant(_state: ReferenceSymlogConstantState, parsed: number): ReferenceSymlogConstantState {
    return { accepted: parsed, draft: String(parsed) };
}

/** Sync the accepted constant and draft after an external controlled view change. */
export function syncReferenceSymlogConstantValue(
    state: ReferenceSymlogConstantState,
    value: number | undefined,
    forceDraft = false
): ReferenceSymlogConstantState {
    if (value === undefined || (!forceDraft && value === state.accepted)) {
        return state;
    }
    return { accepted: value, draft: String(value) };
}

function uncertaintyControlStateLabel(state: ReferenceUncertaintySeriesState): string {
    switch (state.state) {
        case 'on':
            return 'displayed';
        case 'zero':
            return 'supplied zero (no bars drawn)';
        case 'hidden':
            return 'series hidden; bars not drawn';
        case 'off':
            return 'hidden in chart';
        case 'unavailable':
        default:
            return 'unavailable: no supplied absolute standard uncertainty';
    }
}

const AXIS_OPTIONS: readonly { readonly axis: ReferenceAxisName; readonly id: 'x' | 'overlay' | 'derived'; readonly label: string }[] = [
    { axis: 'x', id: 'x', label: 'X' },
    { axis: 'overlay', id: 'overlay', label: 'Overlay Y' },
    { axis: 'derived', id: 'derived', label: 'Metric Y' }
];

function sourceCard(
    role: 'reference' | 'calculation',
    source: Source,
    options?: { readonly displayLabel?: string; readonly hidden?: boolean }
): React.ReactElement {
    const digest = shortDigest(source);
    const run = sourceRun(source);
    const label = options?.displayLabel ?? sanitizeReferenceDisplayText(source.label);
    return (
        <div
            className={`nuke-reference-source nuke-reference-source-${role}${options?.hidden ? ' nuke-reference-source-hidden' : ''}`}
            data-role={role}
        >
            <div className="nuke-reference-source-head">
                <span className="nuke-reference-source-role">{role === 'reference' ? 'Reference' : 'Calculation'}</span>
                <span className="nuke-reference-source-pill">{evidenceLabel(source.evidence)}</span>
                {options?.hidden && <span className="nuke-reference-source-pill">hidden</span>}
            </div>
            <span className="nuke-reference-source-label">{label}</span>
            {options?.displayLabel && options.displayLabel !== sanitizeReferenceDisplayText(source.label) && (
                <span className="nuke-reference-source-meta">Source label: {sanitizeReferenceDisplayText(source.label)}</span>
            )}
            <span className="nuke-reference-source-meta">Source kind: {sourceKindLabel(source.kind)}</span>
            {digest && <span className="nuke-reference-source-meta">Digest: {digest}...</span>}
            {run && <span className="nuke-reference-source-meta">Run: {sanitizeReferenceDisplayText(run)}</span>}
            {source.citation && (
                <span className="nuke-reference-source-meta">Citation: {sanitizeReferenceDisplayText(source.citation)}</span>
            )}
            {source.note && <span className="nuke-reference-source-meta">Note: {sanitizeReferenceDisplayText(source.note)}</span>}
        </div>
    );
}

function renderPrimitive(primitive: ReferenceScenePrimitive, key: string): React.ReactElement {
    if (primitive.kind === 'line') {
        return (
            <line
                key={key}
                x1={primitive.x1}
                y1={primitive.y1}
                x2={primitive.x2}
                y2={primitive.y2}
                className={primitive.className}
                strokeDasharray={primitive.dash}
                data-series={primitive.series}
                data-guide={primitive.guide}
            />
        );
    }
    if (primitive.kind === 'path') {
        return (
            <path
                key={key}
                d={primitive.d}
                className={primitive.className}
                fill="none"
                strokeDasharray={primitive.dash}
                data-series={primitive.series}
            />
        );
    }
    if (primitive.kind === 'marker') {
        if (primitive.shape === 'circle') {
            return (
                <circle
                    key={key}
                    cx={primitive.cx}
                    cy={primitive.cy}
                    r={primitive.size}
                    className={primitive.className}
                    data-series={primitive.role}
                    data-row-index={primitive.rowIndex}
                />
            );
        }
        if (primitive.shape === 'square') {
            return (
                <rect
                    key={key}
                    x={primitive.cx - primitive.size}
                    y={primitive.cy - primitive.size}
                    width={primitive.size * 2}
                    height={primitive.size * 2}
                    className={primitive.className}
                    data-series={primitive.role}
                    data-row-index={primitive.rowIndex}
                />
            );
        }
        if (primitive.shape === 'triangle') {
            const points = [
                `${primitive.cx},${primitive.cy - primitive.size}`,
                `${primitive.cx + primitive.size},${primitive.cy + primitive.size}`,
                `${primitive.cx - primitive.size},${primitive.cy + primitive.size}`
            ].join(' ');
            return (
                <polygon
                    key={key}
                    points={points}
                    className={primitive.className}
                    data-series={primitive.role}
                    data-row-index={primitive.rowIndex}
                />
            );
        }
        const half = primitive.size;
        const points = [
            `${primitive.cx},${primitive.cy - half}`,
            `${primitive.cx + half},${primitive.cy}`,
            `${primitive.cx},${primitive.cy + half}`,
            `${primitive.cx - half},${primitive.cy}`
        ].join(' ');
        return (
            <polygon
                key={key}
                points={points}
                className={primitive.className}
                data-series={primitive.role}
                data-row-index={primitive.rowIndex}
            />
        );
    }
    return (
        <text
            key={key}
            x={primitive.x}
            y={primitive.y}
            textAnchor={primitive.anchor}
            fontSize={primitive.fontSize}
            fontWeight={primitive.fontWeight}
            className={primitive.className}
        >
            {primitive.text}
        </text>
    );
}

function renderLegendSwatch(role: 'reference' | 'calculation'): React.ReactElement {
    return (
        <svg width="32" height="12" viewBox="0 0 32 12" aria-hidden="true" className="nuke-reference-legend-swatch">
            <line
                x1="1"
                y1="6"
                x2="31"
                y2="6"
                strokeDasharray={role === 'calculation' ? '6 3' : undefined}
                className={`nuke-reference-legend-line nuke-reference-series-${role}`}
            />
            {role === 'reference' ? (
                <circle cx="16" cy="6" r="3" className="nuke-reference-marker nuke-reference-marker-reference" />
            ) : (
                <rect x="13.5" y="3.5" width="5" height="5" className="nuke-reference-marker nuke-reference-marker-calculation" />
            )}
        </svg>
    );
}

function renderGroupLegendSwatch(
    shape: 'circle' | 'square' | 'diamond' | 'triangle',
    dash: string | undefined,
    ordinal: number
): React.ReactElement {
    const seriesClass =
        shape === 'circle'
            ? 'nuke-reference-series-reference'
            : ordinal > 1
              ? `nuke-reference-series-calculation nuke-reference-series-calculation-${ordinal}`
              : 'nuke-reference-series-calculation';
    const markerClass =
        shape === 'circle'
            ? 'nuke-reference-marker-reference'
            : ordinal > 1
              ? `nuke-reference-marker-calculation nuke-reference-marker-calculation-${ordinal}`
              : 'nuke-reference-marker-calculation';
    return (
        <svg width="32" height="12" viewBox="0 0 32 12" aria-hidden="true" className="nuke-reference-legend-swatch">
            <line x1="1" y1="6" x2="31" y2="6" strokeDasharray={dash} className={`nuke-reference-legend-line ${seriesClass}`} />
            {shape === 'circle' && <circle cx="16" cy="6" r="3" className={`nuke-reference-marker ${markerClass}`} />}
            {shape === 'square' && <rect x="13.5" y="3.5" width="5" height="5" className={`nuke-reference-marker ${markerClass}`} />}
            {shape === 'diamond' && <polygon points="16,2.5 19.5,6 16,9.5 12.5,6" className={`nuke-reference-marker ${markerClass}`} />}
            {shape === 'triangle' && <polygon points="16,2.5 19.5,9 12.5,9" className={`nuke-reference-marker ${markerClass}`} />}
        </svg>
    );
}

function activeFocusGroup(scene: ReferenceChartScene, activeRow: number): React.ReactElement | undefined {
    const row = scene.rows[Math.min(Math.max(0, activeRow), Math.max(0, scene.rows.length - 1))];
    if (!row || scene.rows.length === 0 || !row.xValid) {
        return undefined;
    }
    return (
        <g className="nuke-reference-focus" data-row-index={row.index} aria-hidden="true">
            {row.isBin && (
                <>
                    <rect
                        x={row.xLow}
                        y={scene.overlay.top}
                        width={Math.max(1, row.xHigh - row.xLow)}
                        height={scene.overlay.bottom - scene.overlay.top}
                        className="nuke-reference-focus-band"
                    />
                    <rect
                        x={row.xLow}
                        y={scene.metric.top}
                        width={Math.max(1, row.xHigh - row.xLow)}
                        height={scene.metric.bottom - scene.metric.top}
                        className="nuke-reference-focus-band"
                    />
                </>
            )}
            <line x1={row.xCenter} y1={scene.overlay.top} x2={row.xCenter} y2={scene.metric.bottom} className="nuke-reference-cursor" />
        </g>
    );
}

export function referenceFigureViewKey(view: PlotView): string {
    return JSON.stringify([view.metric, view.x, view.overlay, view.derived, view.activeId, view.visibleIds, view.uncertaintyIds]);
}

export interface ReferenceFigureExportSnapshot {
    readonly applied: Applied;
    readonly group?: AppliedGroup;
    readonly metric: Metric;
    readonly view: PlotView;
}

export function referenceFigureExportStateMatches(
    current: ReferenceFigureExportSnapshot,
    captured: ReferenceFigureExportSnapshot
): boolean {
    return (
        current.applied === captured.applied &&
        current.group === captured.group &&
        current.group?.revision === captured.group?.revision &&
        current.group?.draftFingerprint === captured.group?.draftFingerprint &&
        current.metric === captured.metric &&
        referenceFigureViewKey(current.view) === referenceFigureViewKey(captured.view)
    );
}

export function canStartReferenceFigureGroupExport(
    current: ReferenceFigureExportSnapshot,
    captured: ReferenceFigureExportSnapshot,
    busy: boolean,
    mounted: boolean,
    guard: (() => boolean) | undefined
): boolean {
    return !busy && mounted && referenceFigureExportStateMatches(current, captured) && referenceExportAllowed(guard, undefined, mounted);
}

export function canStartReferenceFigureExport(
    guard: (() => boolean) | undefined,
    mounted: boolean,
    busy: boolean,
    appliedCurrent: Applied,
    appliedAtStart: Applied
): boolean {
    return !busy && mounted && appliedCurrent === appliedAtStart && referenceExportAllowed(guard, undefined, mounted);
}

export function referenceScaleResetSignature(
    applied: Applied,
    group: AppliedGroup | undefined,
    metric: Metric,
    notes: readonly string[]
): string {
    const sourceIdentity = (source: Source): string => {
        if (source.kind === 'csv') {
            return [source.kind, source.label, source.digest].join('|');
        }
        return [source.kind, source.label, source.run].join('|');
    };
    const appliedIdentity = [
        applied.revision,
        applied.draftFingerprint,
        sourceIdentity(applied.reference.source),
        sourceIdentity(applied.calculation.source)
    ];
    const groupIdentity = group
        ? [
              group.revision,
              group.draftFingerprint,
              group.referenceMapping.join('\n'),
              group.members.map((member) => `${member.slotId}:${sourceIdentity(member.calculation.source)}`).join('|')
          ]
        : [];
    return JSON.stringify([appliedIdentity, groupIdentity, metric, notes]);
}

export interface ReferenceScaleResetDecision {
    readonly signature: string;
    readonly shouldAnnounce: boolean;
}

/** Decide whether scale normalization notes need a fresh view commit/announcement. */
export function referenceScaleResetDecision(
    lastSignature: string,
    applied: Applied,
    group: AppliedGroup | undefined,
    metric: Metric,
    notes: readonly string[]
): ReferenceScaleResetDecision {
    const signature = referenceScaleResetSignature(applied, group, metric, notes);
    return { signature, shouldAnnounce: notes.length > 0 && signature !== lastSignature };
}

export function ReferenceFigure(props: ReferenceFigureProps): React.ReactElement {
    const { applied, metric, onMetricChange, pendingChanges, onNotice, exportGuard } = props;
    const rowCount = applied.rows.length;
    const [activeRow, setActiveRow] = React.useState(0);
    const [measuredWidth, setMeasuredWidth] = React.useState<number | undefined>(undefined);
    const [pngBusy, setPngBusy] = React.useState(false);
    const [csvBusy, setCsvBusy] = React.useState(false);
    const [feedback, setFeedback] = React.useState<{ readonly kind: 'info' | 'warning'; readonly message: string } | undefined>(undefined);
    const [localView, setLocalView] = React.useState<PlotView>(() => defaultReferenceFigureView(applied, metric, props.group));
    const [symlogConstantState, setSymlogConstantState] = React.useState<ReferenceSymlogConstantState>(() =>
        createReferenceSymlogConstantState(props.view)
    );
    const symlogConstant = symlogConstantState.accepted;
    const symlogConstantText = symlogConstantState.draft;
    const lastResetSignatureRef = React.useRef('');
    const chartRef = React.useRef<HTMLDivElement | null>(null);
    const svgRef = React.useRef<SVGSVGElement | null>(null);
    const pngBusyRef = React.useRef(false);
    const csvBusyRef = React.useRef(false);
    const mountedRef = React.useRef(true);
    const activePngControllerRef = React.useRef<AbortController | undefined>(undefined);
    const pngRunIdRef = React.useRef(0);
    const currentAppliedRef = React.useRef<Applied>(applied);
    const currentContextRef = React.useRef<ReferenceFigureExportSnapshot>({
        applied,
        group: props.group,
        metric,
        view: props.view ?? localView
    });
    const exportGuardRef = React.useRef<(() => boolean) | undefined>(exportGuard);
    const csvReleaseTimer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const csvRunIdRef = React.useRef(0);
    const readoutId = `nuke-reference-readout-${React.useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
    currentAppliedRef.current = applied;
    exportGuardRef.current = exportGuard;

    const invalidateQueuedExports = React.useCallback((resetBusy: boolean, resetCsv = false): void => {
        pngRunIdRef.current += 1;
        csvRunIdRef.current += 1;
        const controller = activePngControllerRef.current;
        if (controller) {
            activePngControllerRef.current = undefined;
            try {
                controller.abort();
            } catch {
                // Abort is best effort after host invalidation.
            }
        }
        if (resetBusy && mountedRef.current && pngBusyRef.current) {
            pngBusyRef.current = false;
            setPngBusy(false);
        }
        if (resetCsv) {
            if (csvReleaseTimer.current !== undefined) {
                clearTimeout(csvReleaseTimer.current);
                csvReleaseTimer.current = undefined;
            }
            if (mountedRef.current && csvBusyRef.current) {
                csvBusyRef.current = false;
                setCsvBusy(false);
            }
        }
    }, []);

    React.useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            pngRunIdRef.current += 1;
            activePngControllerRef.current?.abort();
            activePngControllerRef.current = undefined;
            pngBusyRef.current = false;
            csvBusyRef.current = false;
            if (csvReleaseTimer.current !== undefined) {
                clearTimeout(csvReleaseTimer.current);
                csvReleaseTimer.current = undefined;
            }
        };
    }, []);

    React.useEffect(() => {
        invalidateQueuedExports(true, true);
    }, [applied, applied.revision, applied.draftFingerprint, invalidateQueuedExports]);

    React.useEffect(() => {
        if (!referenceExportAllowed(exportGuardRef.current, undefined, mountedRef.current)) {
            invalidateQueuedExports(true, true);
        }
    });

    React.useEffect(() => {
        setActiveRow((previous) => Math.min(Math.max(0, previous), Math.max(0, rowCount - 1)));
    }, [rowCount]);

    React.useEffect(() => {
        const element = chartRef.current;
        if (!element) {
            return undefined;
        }
        const applyWidth = (value: number): void => {
            if (!Number.isFinite(value) || value <= 0) {
                return;
            }
            const bounded = Math.floor(Math.min(MAX_CHART_WIDTH, Math.max(MIN_CHART_WIDTH, value)));
            setMeasuredWidth((previous) => (previous !== undefined && Math.abs(previous - bounded) < 1 ? previous : bounded));
        };
        applyWidth(element.getBoundingClientRect().width);
        if (typeof ResizeObserver === 'undefined') {
            return undefined;
        }
        const observer = new ResizeObserver((entries) => {
            const entry = entries[0];
            if (entry) {
                applyWidth(entry.contentRect.width);
            }
        });
        observer.observe(element);
        return () => observer.disconnect();
    }, []);

    const width = measuredWidth !== undefined && measuredWidth > 0 ? measuredWidth : DEFAULT_CHART_WIDTH;
    const group = props.group;
    const baseView = props.view ?? localView;
    const viewWithMetric = React.useMemo<PlotView>(() => ({ ...baseView, metric }), [baseView, metric]);
    const groupViewResult = React.useMemo(
        () => (group ? normalizeReferenceGroupView(viewWithMetric, applied, metric, group) : undefined),
        [group, viewWithMetric, applied, metric]
    );
    const singleScaleSamples = React.useMemo(
        () => (group ? undefined : collectPlotViewSamples(applied, metric, viewWithMetric)),
        [group, applied, metric, viewWithMetric]
    );
    const singleResetResult = React.useMemo(
        () => (group || !singleScaleSamples ? undefined : resetInvalidPlotViewScales(viewWithMetric, singleScaleSamples)),
        [group, singleScaleSamples, viewWithMetric]
    );
    const effectiveView = group && groupViewResult ? groupViewResult.view : singleResetResult ? singleResetResult.view : viewWithMetric;
    const viewNormalizationNotes = group && groupViewResult ? groupViewResult.notes : singleResetResult ? singleResetResult.notes : [];
    const viewSymlogConstant = referenceSymlogConstantFromView(effectiveView);
    const lastViewSymlogConstantRef = React.useRef<number | undefined>(firstSymlogConstant(props.view));
    React.useEffect(() => {
        const previous = lastViewSymlogConstantRef.current;
        lastViewSymlogConstantRef.current = viewSymlogConstant;
        if (previous === viewSymlogConstant) {
            return;
        }
        if (viewSymlogConstant === undefined) {
            setSymlogConstantState((previousState) => ({ ...previousState, draft: String(previousState.accepted) }));
            return;
        }
        setSymlogConstantState((previousState) => syncReferenceSymlogConstantValue(previousState, viewSymlogConstant, true));
    }, [viewSymlogConstant]);
    const groupModel = React.useMemo(
        () => resolveReferenceGroupModel(applied, effectiveView, group, metric),
        [applied, effectiveView, group, metric]
    );
    const activeApplied = groupModel.activeApplied;
    const scene = React.useMemo(
        () => buildReferenceChartScene(applied, metric, { width, view: effectiveView, ...(group ? { group } : {}) }),
        [applied, metric, width, effectiveView, group]
    );
    const readout = React.useMemo(
        () =>
            group
                ? describeReferenceGroupRow(applied, metric, activeRow, group, effectiveView)
                : describeReferenceRow(applied, metric, activeRow),
        [applied, metric, activeRow, group, effectiveView]
    );
    currentContextRef.current = { applied, group, metric, view: effectiveView };

    React.useEffect(() => {
        invalidateQueuedExports(true, true);
    }, [group, group?.revision, group?.draftFingerprint, metric, effectiveView, invalidateQueuedExports]);
    const labels = referenceExportButtonLabels(pendingChanges);
    const maskSummary = summarizeReferenceMasks(activeApplied);
    const activeMaskedCount = maskSummary.metrics[metric].masked;
    const completeMaskExplanation = fullyMaskedMetricExplanation(activeApplied, metric);
    const activeMaskedRows: { readonly index: number; readonly reason: string }[] = [];
    if (activeMaskedCount > 0) {
        for (let index = 0; index < activeApplied.rows.length; index += 1) {
            const reason = maskedRowReason(activeApplied.rows[index]?.[metric]);
            if (reason) {
                activeMaskedRows.push({ index, reason: maskReasonLabel(reason) });
            }
        }
    }

    const announce = (message: string, kind: 'info' | 'warning'): void => {
        if (!mountedRef.current) {
            return;
        }
        setFeedback({ kind, message });
        onNotice?.(message, kind);
    };

    const uncertaintyTargets = React.useMemo(() => {
        if (!group) {
            return [
                { id: 'reference', label: 'Reference', available: hasSuppliedUncertainty(applied.reference) },
                { id: 'calculation', label: 'Calculation', available: hasSuppliedUncertainty(applied.calculation) }
            ];
        }
        return [
            { id: 'reference', label: 'Reference', available: hasSuppliedUncertainty(groupModel.reference) },
            ...groupModel.members.map((member) => ({
                id: member.id,
                label: groupModel.multiMember ? member.displayLabel : 'Calculation',
                available: hasSuppliedUncertainty(member.calculation)
            }))
        ];
    }, [applied, group, groupModel]);
    const availableUncertaintyIds = React.useMemo(
        () => uncertaintyTargets.filter((target) => target.available).map((target) => target.id),
        [uncertaintyTargets]
    );
    const uncertaintyOverlap = React.useMemo(
        () => summarizeReferenceGroupUncertaintyOverlap(applied, group, effectiveView),
        [applied, group, effectiveView]
    );
    const uncertaintyStatesById = React.useMemo(() => {
        const states = new Map<string, ReferenceUncertaintySeriesState>();
        if (!group) {
            const displayState = resolveReferenceUncertaintyDisplayState(applied, effectiveView);
            states.set('reference', displayState.reference);
            states.set('calculation', displayState.calculation);
            return states;
        }
        states.set(
            'reference',
            resolveReferenceUncertaintySeriesState(groupModel.reference, {
                visible: groupModel.referenceVisible,
                selected: effectiveView.uncertaintyIds.includes('reference')
            })
        );
        for (const member of groupModel.members) {
            states.set(
                member.id,
                resolveReferenceUncertaintySeriesState(member.calculation, {
                    visible: member.visible,
                    selected: effectiveView.uncertaintyIds.includes(member.id)
                })
            );
        }
        return states;
    }, [applied, effectiveView, group, groupModel]);

    const commitView = (next: PlotView): void => {
        const normalized: PlotView = { ...next, metric };
        if (!props.view) {
            setLocalView(normalized);
        }
        props.onViewChange?.(normalized);
    };

    const handleScaleChange = (axis: ReferenceAxisName, kind: Scale['kind']): void => {
        const nextScale: Scale = kind === 'symlog' ? { kind: 'symlog', constant: symlogConstant } : { kind };
        const change = group
            ? applyReferenceGroupScaleChange(effectiveView, axis, nextScale, applied, metric, group)
            : applyPlotViewScaleChange(
                  { ...effectiveView, metric },
                  axis,
                  nextScale,
                  singleScaleSamples ?? { x: [], overlay: [], derived: [] }
              );
        if (!change.ok) {
            announce(change.refusal?.message ?? 'Scale change refused. Keep the previous view or choose linear or symlog.', 'warning');
            return;
        }
        setFeedback(undefined);
        commitView(change.view);
    };

    const handleSymlogConstantChange = (text: string): void => {
        setSymlogConstantState((previous) => editReferenceSymlogConstantDraft(previous, text));
        const parsed = parsePositiveFiniteConstant(text);
        if (parsed === undefined) {
            announce(
                'Symlog constant must be a positive finite number in axis units. Keep a positive constant or choose linear.',
                'warning'
            );
            return;
        }
        if (group) {
            const changed =
                (effectiveView.x.kind === 'symlog' && effectiveView.x.constant !== parsed) ||
                (effectiveView.overlay.kind === 'symlog' && effectiveView.overlay.constant !== parsed) ||
                (effectiveView.derived.kind === 'symlog' && effectiveView.derived.constant !== parsed);
            if (!changed) {
                setFeedback(undefined);
                setSymlogConstantState((previous) => acceptReferenceSymlogConstant(previous, parsed));
                return;
            }
            const proposed: PlotView = {
                ...effectiveView,
                x: effectiveView.x.kind === 'symlog' ? { kind: 'symlog', constant: parsed } : effectiveView.x,
                overlay: effectiveView.overlay.kind === 'symlog' ? { kind: 'symlog', constant: parsed } : effectiveView.overlay,
                derived: effectiveView.derived.kind === 'symlog' ? { kind: 'symlog', constant: parsed } : effectiveView.derived
            };
            const validation = validateReferenceGroupScales(proposed, applied, metric, group);
            if (!validation.ok) {
                announce(
                    validation.first?.message ??
                        'Symlog constant is not compatible with the visible data. Keep the previous view or choose linear.',
                    'warning'
                );
                return;
            }
            setFeedback(undefined);
            setSymlogConstantState((previous) => acceptReferenceSymlogConstant(previous, parsed));
            commitView(proposed);
            return;
        }
        const change = updateSymlogConstant(effectiveView, parsed, singleScaleSamples ?? { x: [], overlay: [], derived: [] });
        if (!change.ok) {
            announce(
                change.refusal?.message ??
                    'Symlog constant is not compatible with the visible data. Keep the previous view or choose linear.',
                'warning'
            );
            return;
        }
        setFeedback(undefined);
        setSymlogConstantState((previous) => acceptReferenceSymlogConstant(previous, parsed));
        const changed =
            (effectiveView.x.kind === 'symlog' && effectiveView.x.constant !== parsed) ||
            (effectiveView.overlay.kind === 'symlog' && effectiveView.overlay.constant !== parsed) ||
            (effectiveView.derived.kind === 'symlog' && effectiveView.derived.constant !== parsed);
        if (changed) {
            commitView(change.view);
        }
    };

    const commitUncertaintyView = (next: PlotView): void => {
        if (group) {
            const validation = validateReferenceGroupScales(next, applied, metric, group);
            if (!validation.ok) {
                announce(
                    validation.first?.message ??
                        'Uncertainty bar change refused for the current scale. Keep the previous view or choose linear or symlog.',
                    'warning'
                );
                return;
            }
            setFeedback(undefined);
            commitView(next);
            return;
        }
        const change = applyPlotViewUncertaintyIds(next, next.uncertaintyIds, applied, metric);
        if (!change.ok) {
            announce(
                change.refusal?.message ??
                    'Uncertainty bar change refused for the current scale. Keep the previous view or choose linear or symlog.',
                'warning'
            );
            return;
        }
        setFeedback(undefined);
        commitView(change.view);
    };

    const handleUncertaintyToggle = (id: string): void => {
        commitUncertaintyView(toggleUncertaintySelection(effectiveView, id, availableUncertaintyIds));
    };

    const handleUncertaintyIsolate = (id: string): void => {
        commitUncertaintyView(isolateUncertaintySelection(effectiveView, id, availableUncertaintyIds));
    };

    const handleFocusMember = (memberId: string): void => {
        if (!group) {
            return;
        }
        const visibleIds = effectiveView.visibleIds.includes(memberId) ? effectiveView.visibleIds : [...effectiveView.visibleIds, memberId];
        const proposed: PlotView = { ...effectiveView, activeId: memberId, visibleIds };
        const validation = validateReferenceGroupScales(proposed, applied, metric, group);
        if (!validation.ok) {
            announce(validation.first?.message ?? 'Cannot focus that calculation with the current scale.', 'warning');
            return;
        }
        setFeedback(undefined);
        commitView(proposed);
    };

    const handleToggleMemberVisibility = (memberId: string): void => {
        if (!group) {
            return;
        }
        const currentlyVisible = effectiveView.visibleIds.includes(memberId);
        let visibleIds: string[];
        if (currentlyVisible) {
            if (effectiveView.visibleIds.length <= 1) {
                announce('Keep at least one calculation visible.', 'warning');
                return;
            }
            visibleIds = effectiveView.visibleIds.filter((id) => id !== memberId);
        } else {
            visibleIds = [...effectiveView.visibleIds, memberId];
        }
        let activeId = effectiveView.activeId;
        if (!visibleIds.includes(activeId)) {
            activeId = visibleIds[0];
        }
        const proposed: PlotView = { ...effectiveView, activeId, visibleIds };
        const validation = validateReferenceGroupScales(proposed, applied, metric, group);
        if (!validation.ok) {
            announce(validation.first?.message ?? 'Cannot change visibility with the current scale.', 'warning');
            return;
        }
        setFeedback(undefined);
        commitView(proposed);
    };

    const scaleResetDecision = referenceScaleResetDecision(lastResetSignatureRef.current, applied, group, metric, viewNormalizationNotes);
    React.useEffect(() => {
        if (!scaleResetDecision.shouldAnnounce) {
            return;
        }
        lastResetSignatureRef.current = scaleResetDecision.signature;
        const next: PlotView = { ...effectiveView, metric };
        if (!props.view) {
            setLocalView(next);
        }
        props.onViewChange?.(next);
        if (mountedRef.current) {
            const message = viewNormalizationNotes.join(' ');
            setFeedback({ kind: 'warning', message });
            onNotice?.(message, 'warning');
        }
    }, [
        scaleResetDecision.signature,
        scaleResetDecision.shouldAnnounce,
        effectiveView,
        metric,
        props.view,
        props.onViewChange,
        onNotice,
        viewNormalizationNotes
    ]);

    const exportPng = async (): Promise<void> => {
        const captured: ReferenceFigureExportSnapshot = {
            applied,
            ...(group ? { group } : {}),
            metric,
            view: effectiveView
        };
        if (
            !canStartReferenceFigureGroupExport(
                currentContextRef.current,
                captured,
                pngBusyRef.current,
                mountedRef.current,
                exportGuardRef.current
            )
        ) {
            return;
        }
        const runId = pngRunIdRef.current + 1;
        pngRunIdRef.current = runId;
        const controller = new AbortController();
        activePngControllerRef.current = controller;
        pngBusyRef.current = true;
        setPngBusy(true);
        const isRunCurrent = (): boolean =>
            mountedRef.current &&
            pngRunIdRef.current === runId &&
            !controller.signal.aborted &&
            referenceFigureExportStateMatches(currentContextRef.current, captured) &&
            referenceExportAllowed(exportGuardRef.current, controller.signal, mountedRef.current);
        try {
            const result = await exportReferencePng(applied, metric, {
                signal: controller.signal,
                isStillValid: isRunCurrent,
                view: effectiveView,
                ...(group ? { group } : {})
            });
            if (!isRunCurrent()) {
                return;
            }
            announce(result.message, result.ok ? 'info' : 'warning');
        } catch {
            if (!isRunCurrent()) {
                return;
            }
            announce('Reference figure export failed; the applied result remains available in the panel.', 'warning');
        } finally {
            if (activePngControllerRef.current === controller) {
                activePngControllerRef.current = undefined;
            }
            if (mountedRef.current && pngRunIdRef.current === runId) {
                pngBusyRef.current = false;
                setPngBusy(false);
            }
        }
    };

    const exportCsv = (): void => {
        const captured: ReferenceFigureExportSnapshot = {
            applied,
            ...(group ? { group } : {}),
            metric,
            view: effectiveView
        };
        if (
            !canStartReferenceFigureGroupExport(
                currentContextRef.current,
                captured,
                csvBusyRef.current,
                mountedRef.current,
                exportGuardRef.current
            )
        ) {
            return;
        }
        const runId = csvRunIdRef.current + 1;
        csvRunIdRef.current = runId;
        csvBusyRef.current = true;
        setCsvBusy(true);
        try {
            if (
                csvRunIdRef.current !== runId ||
                !referenceFigureExportStateMatches(currentContextRef.current, captured) ||
                !referenceExportAllowed(exportGuardRef.current, undefined, mountedRef.current)
            ) {
                return;
            }
            const result = group ? downloadReferenceGroupCsv(group, effectiveView) : downloadReferenceCsv(applied, effectiveView);
            if (
                !mountedRef.current ||
                csvRunIdRef.current !== runId ||
                !referenceExportAllowed(exportGuardRef.current, undefined, mountedRef.current)
            ) {
                return;
            }
            announce(result.message, result.ok ? 'info' : 'warning');
        } catch {
            if (
                mountedRef.current &&
                csvRunIdRef.current === runId &&
                referenceExportAllowed(exportGuardRef.current, undefined, mountedRef.current)
            ) {
                announce('CSV export failed; the applied rows remain available in the panel.', 'warning');
            }
        } finally {
            const release = (): void => {
                if (csvRunIdRef.current !== runId) {
                    return;
                }
                csvBusyRef.current = false;
                if (mountedRef.current) {
                    setCsvBusy(false);
                }
            };
            if (typeof setTimeout === 'function') {
                if (csvReleaseTimer.current !== undefined) {
                    clearTimeout(csvReleaseTimer.current);
                }
                csvReleaseTimer.current = setTimeout(release, CSV_BUSY_RELEASE_MS);
            } else {
                release();
            }
        }
    };

    const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
        const next = nextReferenceRowIndex(activeRow, event.key, rowCount);
        if (next === undefined) {
            return;
        }
        event.preventDefault();
        setActiveRow(next);
    };

    const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
        const svg = svgRef.current;
        if (!svg || scene.rows.length === 0) {
            return;
        }
        const rect = svg.getBoundingClientRect();
        if (!(rect.width > 0) || !(rect.height > 0)) {
            return;
        }
        const svgX = ((event.clientX - rect.left) / rect.width) * scene.width;
        const svgY = ((event.clientY - rect.top) / rect.height) * scene.height;
        const inOverlay = svgY >= scene.overlay.top - 2 && svgY <= scene.overlay.bottom + 2;
        const inMetric = svgY >= scene.metric.top - 2 && svgY <= scene.metric.bottom + 2;
        if (svgX < scene.plotLeft - 2 || svgX > scene.plotRight + 2 || (!inOverlay && !inMetric)) {
            return;
        }
        let selected: number | undefined;
        for (const row of scene.rows) {
            if (row.isBin ? svgX >= row.xLow && svgX <= row.xHigh : Math.abs(svgX - row.xCenter) <= 12) {
                if (selected === undefined) {
                    selected = row.index;
                } else {
                    const previous = scene.rows[selected];
                    if (Math.abs(svgX - row.xCenter) < Math.abs(svgX - previous.xCenter)) {
                        selected = row.index;
                    }
                }
            }
        }
        if (selected === undefined) {
            let bestDistance = Number.POSITIVE_INFINITY;
            for (const row of scene.rows) {
                const distance = Math.abs(svgX - row.xCenter);
                if (distance < bestDistance) {
                    bestDistance = distance;
                    selected = row.index;
                }
            }
        }
        if (selected !== undefined && selected !== activeRow) {
            setActiveRow(selected);
        }
    };

    const overlayPrimitives = scene.primitives.filter((primitive) => primitive.panel === 'overlay');
    const metricPrimitives = scene.primitives.filter((primitive) => primitive.panel === 'metric');
    const uncertaintyNote = group
        ? referenceGroupUncertaintyWording(applied, group, effectiveView)
        : referenceUncertaintyWording(applied, effectiveView);
    const grid = applied.reference.grid;
    const left = grid.kind === 'points' ? grid.x[0] : grid.low[0];
    const right = grid.kind === 'points' ? grid.x[grid.x.length - 1] : grid.high[grid.high.length - 1];
    const meaning = applied.reference.meaning;
    const suggestLogX =
        meaning.spectral === 'spectral' && effectiveView.x.kind === 'linear' && left > 0 && Math.log10(right) - Math.log10(left) >= 3;
    const groupAllLabels = groupModel.members.map((member) => (groupModel.multiMember ? member.displayLabel : 'Calculation'));
    const titleCalculationLabels = group
        ? groupAllLabels.map((label) => sanitizeReferenceDisplayText(label)).join(', ')
        : sanitizeReferenceDisplayText(applied.calculation.source.label);

    return (
        <section className="nuke-reference-figure" aria-label="Reference comparison applied result">
            <header className="nuke-reference-summary">
                <h3 className="nuke-reference-pair-title">
                    {sanitizeReferenceDisplayText(meaning.quantity)}
                    {' \u00b7 '}
                    {sanitizeReferenceDisplayText(applied.reference.source.label)} vs {titleCalculationLabels}
                </h3>
                {props.onExpand && (
                    <button type="button" className="nuke-reference-export-button nuke-reference-expand" onClick={props.onExpand}>
                        Expand analysis
                    </button>
                )}
            </header>

            {pendingChanges && (
                <p className="nuke-reference-pending-note">
                    Selection changed. Exports use the frozen displayed result (
                    {sanitizeReferenceDisplayText(applied.reference.source.label)} vs {titleCalculationLabels}) and the currently displayed
                    metric ({metricLabel(activeApplied, metric)}). Pending edits are excluded.
                </p>
            )}
            <div className="nuke-reference-controls">
                <label className="nuke-reference-metric">
                    <span>Metric</span>
                    <select aria-label="Metric" value={metric} onChange={(event) => onMetricChange(event.target.value as Metric)}>
                        {METRIC_OPTIONS.map((option) => (
                            <option key={option} value={option}>
                                {metricLabel(applied, option)}
                            </option>
                        ))}
                    </select>
                </label>
                <div className="nuke-reference-export-actions" role="group" aria-label="Reference export actions">
                    <button
                        type="button"
                        className="nuke-reference-export-button"
                        disabled={pngBusy}
                        aria-busy={pngBusy ? 'true' : undefined}
                        onClick={() => void exportPng()}
                    >
                        {labels.png}
                    </button>
                    <button
                        type="button"
                        className="nuke-reference-export-button"
                        disabled={csvBusy}
                        aria-busy={csvBusy ? 'true' : undefined}
                        onClick={exportCsv}
                    >
                        {labels.csv}
                    </button>
                </div>
            </div>
            <div
                ref={chartRef}
                className="nuke-reference-chart"
                tabIndex={0}
                role="group"
                aria-label="Reference comparison chart inspection. Use Left, Right, Up and Down arrow keys, Home or End to inspect rows."
                aria-describedby={readoutId}
                data-active-row={scene.rows.length > 0 ? activeRow : undefined}
                onKeyDown={handleKeyDown}
                onPointerMove={handlePointerMove}
            >
                <svg
                    ref={svgRef}
                    className="nuke-reference-figure-svg"
                    viewBox={`0 0 ${scene.width} ${scene.height}`}
                    width={scene.width}
                    height={scene.height}
                    role="img"
                    aria-label={scene.ariaLabel}
                    focusable="false"
                >
                    <g className="nuke-reference-overlay">
                        {overlayPrimitives.map((primitive, index) => renderPrimitive(primitive, `overlay-${index}`))}
                    </g>
                    <g className="nuke-reference-metric-plot">
                        {metricPrimitives.map((primitive, index) => renderPrimitive(primitive, `metric-${index}`))}
                    </g>
                    {activeFocusGroup(scene, activeRow)}
                </svg>
            </div>
            {group ? (
                <div className="nuke-reference-group-legend" role="group" aria-label="Chart legend and displayed calculations">
                    <ul className="nuke-reference-legend" aria-label="Chart legend">
                        <li className="nuke-reference-legend-item">
                            {renderGroupLegendSwatch('circle', undefined, 0)}
                            <span>Reference</span>
                        </li>
                        {groupModel.members.map((member) => {
                            const label = groupModel.multiMember ? member.displayLabel : 'Calculation';
                            const lastVisible = member.visible && groupModel.visibleMembers.length <= 1;
                            return (
                                <li
                                    key={`legend-member-${member.id}`}
                                    className={`nuke-reference-legend-item nuke-reference-legend-member${
                                        member.visible ? '' : ' nuke-reference-legend-member-hidden'
                                    }${member.active ? ' nuke-reference-legend-member-active' : ''}`}
                                >
                                    {renderGroupLegendSwatch(member.markerShape, member.dash, member.ordinal)}
                                    <span className="nuke-reference-legend-name">{sanitizeReferenceDisplayText(label)}</span>
                                    {groupModel.multiMember && member.active && <span className="nuke-reference-legend-state">active</span>}
                                    {!member.visible && <span className="nuke-reference-legend-state">hidden</span>}
                                    {member.run && (
                                        <span className="nuke-reference-legend-context">
                                            Run: {sanitizeReferenceDisplayText(member.run)}
                                        </span>
                                    )}
                                    {!member.run && (
                                        <span className="nuke-reference-legend-context">
                                            {sourceKindLabel(member.calculation.source.kind)} ·{' '}
                                            {evidenceLabel(member.calculation.source.evidence)}
                                        </span>
                                    )}
                                    {groupModel.multiMember && (
                                        <>
                                            <button
                                                type="button"
                                                className="nuke-reference-link-button nuke-reference-legend-focus"
                                                aria-label={`Focus ${sanitizeReferenceDisplayText(label)}`}
                                                aria-pressed={member.active}
                                                onClick={() => handleFocusMember(member.id)}
                                            >
                                                Focus
                                            </button>
                                            <label className="nuke-reference-legend-visibility">
                                                <input
                                                    type="checkbox"
                                                    aria-label={`Show ${sanitizeReferenceDisplayText(label)}`}
                                                    checked={member.visible}
                                                    disabled={lastVisible}
                                                    onChange={() => handleToggleMemberVisibility(member.id)}
                                                />
                                                <span>{member.visible ? 'shown' : 'hidden'}</span>
                                            </label>
                                        </>
                                    )}
                                </li>
                            );
                        })}
                        {uncertaintyStatesById.get('reference')?.drawn && (
                            <li className="nuke-reference-legend-item">
                                <span
                                    className="nuke-reference-uncertainty-swatch nuke-reference-uncertainty-swatch-reference"
                                    aria-hidden="true"
                                />
                                <span>Reference uncertainty bars</span>
                            </li>
                        )}
                        {groupModel.visibleMembers
                            .filter((member) => uncertaintyStatesById.get(member.id)?.drawn)
                            .map((member) => (
                                <li key={`unc-legend-${member.id}`} className="nuke-reference-legend-item">
                                    <span
                                        className={`nuke-reference-uncertainty-swatch nuke-reference-uncertainty-swatch-calculation${
                                            member.ordinal > 1 ? ` nuke-reference-uncertainty-swatch-calculation-${member.ordinal}` : ''
                                        }`}
                                        aria-hidden="true"
                                    />
                                    <span>{groupModel.multiMember ? member.displayLabel : 'Calculation'} uncertainty bars</span>
                                </li>
                            ))}
                    </ul>
                    {groupModel.multiMember && (
                        <p className="nuke-reference-hidden-count" role="status">
                            Showing {groupModel.visibleMembers.length} of {groupModel.members.length} calculations; {groupModel.hiddenCount}{' '}
                            hidden.
                        </p>
                    )}
                </div>
            ) : (
                <ul className="nuke-reference-legend" aria-label="Chart legend">
                    <li className="nuke-reference-legend-item">
                        {renderLegendSwatch('reference')}
                        <span>Reference{!effectiveView.visibleIds.includes('reference') ? ' (hidden)' : ''}</span>
                    </li>
                    <li className="nuke-reference-legend-item">
                        {renderLegendSwatch('calculation')}
                        <span>Calculation{!effectiveView.visibleIds.includes('calculation') ? ' (hidden)' : ''}</span>
                    </li>
                    {uncertaintyStatesById.get('reference')?.drawn && (
                        <li className="nuke-reference-legend-item">
                            <span
                                className="nuke-reference-uncertainty-swatch nuke-reference-uncertainty-swatch-reference"
                                aria-hidden="true"
                            />
                            <span>Reference uncertainty bars</span>
                        </li>
                    )}
                    {uncertaintyStatesById.get('calculation')?.drawn && (
                        <li className="nuke-reference-legend-item">
                            <span
                                className="nuke-reference-uncertainty-swatch nuke-reference-uncertainty-swatch-calculation"
                                aria-hidden="true"
                            />
                            <span>Calculation uncertainty bars</span>
                        </li>
                    )}
                </ul>
            )}
            <p id={readoutId} className="nuke-reference-readout" role="status" aria-live="polite" aria-atomic="true">
                {readout.text}
            </p>
            <p className="nuke-reference-chart-hint">
                Use Left/Right/Up/Down arrows, Home or End to inspect rows. Masked values have no plotted point.
            </p>
            {suggestLogX && (
                <div className="nuke-reference-scale-suggestion">
                    <span>X spans several decades. Log10 X can separate the low values.</span>
                    <button className="nuke-reference-link-button" type="button" onClick={() => handleScaleChange('x', 'log10')}>
                        Use log10 X
                    </button>
                </div>
            )}
            <div className="nuke-reference-axes" role="group" aria-label="Axes">
                {AXIS_OPTIONS.map((option) => (
                    <label key={option.axis} className="nuke-reference-axis-control">
                        <span>{option.label} scale</span>
                        <select
                            aria-label={`${option.label} scale`}
                            value={effectiveView[option.axis].kind}
                            onChange={(event) => handleScaleChange(option.axis, event.target.value as Scale['kind'])}
                        >
                            <option value="linear">Linear</option>
                            <option value="log10">Log10</option>
                            <option value="symlog">Symlog</option>
                        </select>
                    </label>
                ))}
                <label className="nuke-reference-symlog-constant">
                    <span>Symlog constant (axis units)</span>
                    <input
                        aria-label="Symlog constant"
                        type="number"
                        min="0"
                        step="any"
                        value={symlogConstantText}
                        onChange={(event) => handleSymlogConstantChange(event.target.value)}
                    />
                </label>
            </div>
            {availableUncertaintyIds.length > 0 && (
                <div className="nuke-reference-uncertainty-controls" role="group" aria-label="Uncertainty">
                    <span className="nuke-reference-uncertainty-controls-label">Uncertainty bars</span>
                    {uncertaintyTargets.map((target) => {
                        const available = target.available;
                        const checked = available && effectiveView.uncertaintyIds.includes(target.id);
                        const label = target.label;
                        const state = uncertaintyStatesById.get(target.id);
                        return (
                            <div key={target.id} className="nuke-reference-uncertainty-option">
                                <label className="nuke-reference-uncertainty-toggle">
                                    <input
                                        type="checkbox"
                                        aria-label={`${label} uncertainty bars`}
                                        checked={checked}
                                        disabled={!available}
                                        onChange={() => handleUncertaintyToggle(target.id)}
                                    />
                                    <span>{label} supplied uncertainty</span>
                                </label>
                                <button
                                    type="button"
                                    className="nuke-reference-link-button nuke-reference-uncertainty-isolate"
                                    aria-label={`Isolate ${label.toLowerCase()} uncertainty bars`}
                                    disabled={!available}
                                    onClick={() => handleUncertaintyIsolate(target.id)}
                                >
                                    Isolate {label}
                                </button>
                                {available && state ? (
                                    <span className="nuke-reference-uncertainty-state">{uncertaintyControlStateLabel(state)}</span>
                                ) : (
                                    <span className="nuke-reference-uncertainty-unavailable">
                                        unavailable: no supplied absolute standard uncertainty
                                    </span>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}
            {uncertaintyOverlap.bothDisplayed && uncertaintyOverlap.overlappingRows > 0 && (
                <p className="nuke-reference-uncertainty-overlap" role="note">
                    {group && groupModel.multiMember
                        ? `Supplied uncertainty bars for ${uncertaintyOverlap.displayedIds.length} displayed series are shown; bars overlap at ${uncertaintyOverlap.overlappingRows} row(s) at the same x position with distinct line styles and caps.`
                        : `Reference and calculation supplied uncertainty bars are both displayed; bars overlap at ${uncertaintyOverlap.overlappingRows} row(s) at the same x position with distinct line styles and caps.`}
                </p>
            )}
            {viewNormalizationNotes.length > 0 && (
                <p className="nuke-reference-scale-reset" role="note">
                    {viewNormalizationNotes.join(' ')}
                </p>
            )}
            <p className="nuke-reference-metric-definition">{metricDefinition(activeApplied, metric)}</p>
            <p className="nuke-reference-export-feedback" aria-live="polite">
                {feedback?.message ?? ''}
            </p>

            {scene.notes.length > 0 && (
                <div className="nuke-reference-axis-notes">
                    {scene.notes.map((note) => (
                        <p key={note} className="nuke-reference-axis-note" role="note">
                            {note}
                        </p>
                    ))}
                </div>
            )}

            {(completeMaskExplanation || activeMaskedRows.length > 0) && (
                <div className="nuke-reference-mask-status" role="note" aria-label="Masked comparison values">
                    {completeMaskExplanation && <p className="nuke-reference-mask-complete">{completeMaskExplanation}</p>}
                    {activeMaskedRows.length > 0 && (
                        <ul
                            className="nuke-reference-mask-list"
                            aria-label={`Masked rows for ${metricHeading(activeApplied, metric)}${
                                group && groupModel.multiMember ? ` (active ${groupModel.activeMember.displayLabel})` : ''
                            }`}
                        >
                            {activeMaskedRows.map((entry) => (
                                <li key={`mask-${entry.index}`}>
                                    Masked row {entry.index + 1} ({rowCoordinateText(activeApplied, entry.index)}): {entry.reason}
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            )}

            <details className="nuke-reference-context">
                <summary>Sources and scientific metadata</summary>
                <div className="nuke-reference-context-body">
                    <p className="nuke-reference-pair-meta">
                        Reference: {evidenceLabel(applied.reference.source.evidence)}
                        {' \u00b7 '}
                        {group && groupModel.multiMember
                            ? `Calculations: ${groupModel.members
                                  .map(
                                      (member) =>
                                          `${sanitizeReferenceDisplayText(member.displayLabel)} (${evidenceLabel(member.calculation.source.evidence)})`
                                  )
                                  .join(', ')}`
                            : `Calculation: ${evidenceLabel(applied.calculation.source.evidence)}`}
                        {' \u00b7 '}
                        {samplingLabel(meaning.sampling)}
                        {' \u00b7 '}
                        {applied.reference.grid.kind === 'bins' ? 'Contiguous bins' : 'Point grid'}
                        {' \u00b7 '}
                        {activeApplied.rows.length} rows
                        {group && groupModel.hiddenCount > 0
                            ? ` \u00b7 ${groupModel.hiddenCount} hidden calculation${groupModel.hiddenCount === 1 ? '' : 's'}`
                            : ''}
                    </p>
                    <div className="nuke-reference-sources">
                        {sourceCard('reference', applied.reference.source)}
                        {group
                            ? groupModel.members.map((member) => (
                                  <React.Fragment key={`source-${member.id}`}>
                                      {sourceCard('calculation', member.calculation.source, {
                                          displayLabel: groupModel.multiMember
                                              ? member.displayLabel
                                              : sanitizeReferenceDisplayText(member.calculation.source.label),
                                          hidden: groupModel.multiMember && !member.visible
                                      })}
                                  </React.Fragment>
                              ))
                            : sourceCard('calculation', applied.calculation.source)}
                    </div>
                    <dl className="nuke-reference-provenance" aria-label="Applied scientific meaning and provenance">
                        <div className="nuke-reference-provenance-item">
                            <dt>Quantity and unit</dt>
                            <dd>
                                {sanitizeReferenceDisplayText(meaning.quantity)} ({sanitizeReferenceDisplayText(meaning.unit)})
                            </dd>
                        </div>
                        <div className="nuke-reference-provenance-item">
                            <dt>Coordinate</dt>
                            <dd>{formatCoordinateLabel(applied)}</dd>
                        </div>
                        <div className="nuke-reference-provenance-item">
                            <dt>Sampling</dt>
                            <dd>
                                {samplingLabel(meaning.sampling)} ({meaning.sampling})
                            </dd>
                        </div>
                        <div className="nuke-reference-provenance-item">
                            <dt>Normalization</dt>
                            <dd>{sanitizeReferenceDisplayText(meaning.normalization)}</dd>
                        </div>
                        <div className="nuke-reference-provenance-item">
                            <dt>Region</dt>
                            <dd>{sanitizeReferenceDisplayText(meaning.region)}</dd>
                        </div>
                        <div className="nuke-reference-provenance-item">
                            <dt>State</dt>
                            <dd>{sanitizeReferenceDisplayText(meaning.state)}</dd>
                        </div>
                        <div className="nuke-reference-provenance-item">
                            <dt>Data type</dt>
                            <dd>
                                Reference: {spectralDeclarationLabel(meaning.spectral)}
                                {group && groupModel.multiMember
                                    ? `; ${groupModel.members
                                          .map(
                                              (member) =>
                                                  `${member.displayLabel}: ${spectralDeclarationLabel(member.calculation.meaning.spectral)}`
                                          )
                                          .join('; ')}`
                                    : `; Calculation: ${spectralDeclarationLabel(applied.calculation.meaning.spectral)}`}
                            </dd>
                        </div>
                        {meaning.particle && (
                            <div className="nuke-reference-provenance-item">
                                <dt>Particle</dt>
                                <dd>{sanitizeReferenceDisplayText(meaning.particle)}</dd>
                            </div>
                        )}
                        {meaning.score && (
                            <div className="nuke-reference-provenance-item">
                                <dt>Score</dt>
                                <dd>{sanitizeReferenceDisplayText(meaning.score)}</dd>
                            </div>
                        )}
                        <div className="nuke-reference-provenance-item">
                            <dt>Reference transformations</dt>
                            <dd>
                                {sanitizeReferenceDisplayText(
                                    (group ? group.referenceTransformations : applied.transformations.reference) || 'None'
                                )}
                            </dd>
                        </div>
                        <div className="nuke-reference-provenance-item">
                            <dt>Calculation transformations</dt>
                            <dd>
                                {group && groupModel.multiMember
                                    ? groupModel.members
                                          .map(
                                              (member) =>
                                                  `${member.displayLabel}: ${sanitizeReferenceDisplayText(
                                                      (member.member?.transformations ?? member.applied.transformations.calculation) ||
                                                          'None'
                                                  )}`
                                          )
                                          .join('; ')
                                    : sanitizeReferenceDisplayText(applied.transformations.calculation || 'None')}
                            </dd>
                        </div>
                        <div className="nuke-reference-provenance-item">
                            <dt>Uncertainty type</dt>
                            <dd>
                                Reference: {uncertaintyTypeLabel(meaning.uncertaintyMeaning)}
                                {group && groupModel.multiMember
                                    ? `; ${groupModel.members
                                          .map(
                                              (member) =>
                                                  `${member.displayLabel}: ${uncertaintyTypeLabel(member.calculation.meaning.uncertaintyMeaning)}`
                                          )
                                          .join('; ')}`
                                    : `; Calculation: ${uncertaintyTypeLabel(applied.calculation.meaning.uncertaintyMeaning)}`}
                            </dd>
                        </div>
                        <div className="nuke-reference-provenance-item nuke-reference-provenance-mappings">
                            <dt>Applied mappings</dt>
                            <dd>
                                {group ? (
                                    <>
                                        {[
                                            ...group.referenceMapping,
                                            ...groupModel.members.flatMap((member) => member.member?.mapping ?? [])
                                        ].length > 0 ? (
                                            <ul className="nuke-reference-mapping-list">
                                                {group.referenceMapping.map((mapping, index) => (
                                                    <li key={`ref-mapping-${index}`}>{sanitizeReferenceDisplayText(mapping)}</li>
                                                ))}
                                                {groupModel.members.map((member) =>
                                                    (member.member?.mapping ?? []).map((mapping, index) => (
                                                        <li key={`member-mapping-${member.id}-${index}`}>
                                                            {groupModel.multiMember ? `${member.displayLabel}: ` : ''}
                                                            {sanitizeReferenceDisplayText(mapping)}
                                                        </li>
                                                    ))
                                                )}
                                            </ul>
                                        ) : (
                                            'None recorded'
                                        )}
                                    </>
                                ) : applied.mappingSummary.length > 0 ? (
                                    <ul className="nuke-reference-mapping-list">
                                        {applied.mappingSummary.map((mapping, index) => (
                                            <li key={`mapping-${index}`}>{sanitizeReferenceDisplayText(mapping)}</li>
                                        ))}
                                    </ul>
                                ) : (
                                    'None recorded'
                                )}
                            </dd>
                        </div>
                    </dl>

                    <p className="nuke-reference-descriptive-note">
                        <strong>Descriptive comparison.</strong> Supplied uncertainties are shown as provided; no propagation, fitting,
                        statistical significance, or paper replication is implied.
                    </p>

                    <p className="nuke-reference-axes-hint">
                        Scales change display coordinates only; raw values in the table and CSV are unchanged. Log10 requires positive
                        visible values and displayed endpoints; symlog accepts zero and signed values with a positive finite constant.
                        Refused changes keep the previous view and recommend linear or symlog; new data invalidating a scale resets the
                        affected axis to linear.
                    </p>
                    <p className="nuke-reference-uncertainty-note">{uncertaintyNote}</p>
                </div>
            </details>
            <ReferenceTable
                applied={applied}
                metric={metric}
                activeRow={activeRow}
                onRowSelect={setActiveRow}
                {...(group ? { group } : {})}
                {...(group ? { view: effectiveView } : {})}
            />
        </section>
    );
}
