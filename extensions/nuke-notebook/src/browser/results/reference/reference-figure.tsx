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
import type { Applied } from './reference-types';
import type { Metric, ReferenceFigureProps, Source } from './reference-types';
import { REFERENCE_TEXT_LIMITS } from './reference-types';
import {
    buildReferenceChartScene,
    describeReferenceRow,
    downloadReferenceCsv,
    evidenceLabel,
    exportReferencePng,
    formatCoordinateLabel,
    formatMaskSummary,
    fullyMaskedMetricExplanation,
    maskReasonLabel,
    maskedRowReason,
    metricDefinition,
    metricHeading,
    metricLabel,
    nextReferenceRowIndex,
    referenceExportAllowed,
    referenceExportButtonLabels,
    rowCoordinateText,
    samplingLabel,
    sanitizeReferenceDisplayText,
    sourceKindLabel,
    spectralDeclarationLabel,
    summarizeReferenceMasks,
    uncertaintyTypeLabel
} from './reference-export';
import type { ReferenceChartScene, ReferenceScenePrimitive } from './reference-export';
import { ReferenceTable } from './reference-table';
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

function sourceCard(role: 'reference' | 'calculation', source: Source): React.ReactElement {
    const digest = shortDigest(source);
    const run = sourceRun(source);
    return (
        <div className={`nuke-reference-source nuke-reference-source-${role}`} data-role={role}>
            <div className="nuke-reference-source-head">
                <span className="nuke-reference-source-role">{role === 'reference' ? 'Reference' : 'Calculation'}</span>
                <span className="nuke-reference-source-pill">{evidenceLabel(source.evidence)}</span>
            </div>
            <span className="nuke-reference-source-label">{sanitizeReferenceDisplayText(source.label)}</span>
            <span className="nuke-reference-source-meta">Source ID: {sanitizeReferenceDisplayText(source.id)}</span>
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

export function canStartReferenceFigureExport(
    guard: (() => boolean) | undefined,
    mounted: boolean,
    busy: boolean,
    appliedCurrent: Applied,
    appliedAtStart: Applied
): boolean {
    return !busy && mounted && appliedCurrent === appliedAtStart && referenceExportAllowed(guard, undefined, mounted);
}

export function ReferenceFigure(props: ReferenceFigureProps): React.ReactElement {
    const { applied, metric, onMetricChange, pendingChanges, onNotice, exportGuard } = props;
    const rowCount = applied.rows.length;
    const [activeRow, setActiveRow] = React.useState(0);
    const [measuredWidth, setMeasuredWidth] = React.useState<number | undefined>(undefined);
    const [pngBusy, setPngBusy] = React.useState(false);
    const [csvBusy, setCsvBusy] = React.useState(false);
    const [feedback, setFeedback] = React.useState<{ readonly kind: 'info' | 'warning'; readonly message: string } | undefined>(undefined);
    const chartRef = React.useRef<HTMLDivElement | null>(null);
    const svgRef = React.useRef<SVGSVGElement | null>(null);
    const pngBusyRef = React.useRef(false);
    const csvBusyRef = React.useRef(false);
    const mountedRef = React.useRef(true);
    const activePngControllerRef = React.useRef<AbortController | undefined>(undefined);
    const pngRunIdRef = React.useRef(0);
    const currentAppliedRef = React.useRef<Applied>(applied);
    const exportGuardRef = React.useRef<(() => boolean) | undefined>(exportGuard);
    const csvReleaseTimer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const readoutId = `nuke-reference-readout-${React.useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
    currentAppliedRef.current = applied;
    exportGuardRef.current = exportGuard;

    const invalidateQueuedExports = React.useCallback((resetBusy: boolean): void => {
        pngRunIdRef.current += 1;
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
        invalidateQueuedExports(true);
    }, [applied, applied.revision, applied.draftFingerprint, invalidateQueuedExports]);

    React.useEffect(() => {
        if (!referenceExportAllowed(exportGuardRef.current, undefined, mountedRef.current)) {
            invalidateQueuedExports(true);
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
    const scene = React.useMemo(() => buildReferenceChartScene(applied, metric, { width }), [applied, metric, width]);
    const readout = React.useMemo(() => describeReferenceRow(applied, metric, activeRow), [applied, metric, activeRow]);
    const labels = referenceExportButtonLabels(pendingChanges);
    const maskSummary = summarizeReferenceMasks(applied);
    const activeMaskedCount = maskSummary.metrics[metric].masked;
    const completeMaskExplanation = fullyMaskedMetricExplanation(applied, metric);
    const activeMaskedRows: { readonly index: number; readonly reason: string }[] = [];
    if (activeMaskedCount > 0) {
        for (let index = 0; index < applied.rows.length; index += 1) {
            const reason = maskedRowReason(applied.rows[index]?.[metric]);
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

    const exportPng = async (): Promise<void> => {
        if (
            !canStartReferenceFigureExport(
                exportGuardRef.current,
                mountedRef.current,
                pngBusyRef.current,
                currentAppliedRef.current,
                applied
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
            currentAppliedRef.current === applied &&
            referenceExportAllowed(exportGuardRef.current, controller.signal, mountedRef.current);
        try {
            const result = await exportReferencePng(applied, metric, {
                signal: controller.signal,
                isStillValid: isRunCurrent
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
        if (
            !canStartReferenceFigureExport(
                exportGuardRef.current,
                mountedRef.current,
                csvBusyRef.current,
                currentAppliedRef.current,
                applied
            )
        ) {
            return;
        }
        csvBusyRef.current = true;
        setCsvBusy(true);
        try {
            const result = downloadReferenceCsv(applied);
            if (!mountedRef.current || !referenceExportAllowed(exportGuardRef.current, undefined, mountedRef.current)) {
                return;
            }
            announce(result.message, result.ok ? 'info' : 'warning');
        } catch {
            if (mountedRef.current && referenceExportAllowed(exportGuardRef.current, undefined, mountedRef.current)) {
                announce('CSV export failed; the applied rows remain available in the panel.', 'warning');
            }
        } finally {
            const release = (): void => {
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
    const uncertaintyNote = Array.isArray(applied.reference.absoluteStandardUncertainty)
        ? `Supplied uncertainty: reference absolute standard uncertainty y \u00b1 u bars are drawn on the source overlay only as provided; no propagation.${
              Array.isArray(applied.calculation.absoluteStandardUncertainty)
                  ? ' Calculation supplied uncertainty values appear in the table and CSV only.'
                  : ''
          }`
        : `Supplied uncertainty: none supplied for the reference.${
              Array.isArray(applied.calculation.absoluteStandardUncertainty)
                  ? ' Calculation supplied uncertainty values appear in the table and CSV only.'
                  : ''
          }`;
    const meaning = applied.reference.meaning;

    return (
        <section className="nuke-reference-figure" aria-label="Reference comparison applied result">
            <header className="nuke-reference-summary">
                <h3 className="nuke-reference-pair-title">
                    {sanitizeReferenceDisplayText(meaning.quantity)}
                    {' \u00b7 '}
                    {sanitizeReferenceDisplayText(applied.reference.source.label)} vs{' '}
                    {sanitizeReferenceDisplayText(applied.calculation.source.label)}
                </h3>
                <p className="nuke-reference-pair-meta">
                    Reference: {evidenceLabel(applied.reference.source.evidence)}
                    {' \u00b7 '}Calculation: {evidenceLabel(applied.calculation.source.evidence)}
                    {' \u00b7 '}
                    {samplingLabel(meaning.sampling)}
                    {' \u00b7 '}
                    {applied.reference.grid.kind === 'bins' ? 'Contiguous bins' : 'Point grid'}
                    {' \u00b7 '}
                    {rowCount} rows
                </p>
                <div className="nuke-reference-sources">
                    {sourceCard('reference', applied.reference.source)}
                    {sourceCard('calculation', applied.calculation.source)}
                </div>
            </header>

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
                        Reference: {spectralDeclarationLabel(meaning.spectral)}; Calculation:{' '}
                        {spectralDeclarationLabel(applied.calculation.meaning.spectral)}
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
                    <dd>{sanitizeReferenceDisplayText(applied.transformations.reference || 'None')}</dd>
                </div>
                <div className="nuke-reference-provenance-item">
                    <dt>Calculation transformations</dt>
                    <dd>{sanitizeReferenceDisplayText(applied.transformations.calculation || 'None')}</dd>
                </div>
                <div className="nuke-reference-provenance-item">
                    <dt>Uncertainty type</dt>
                    <dd>
                        Reference: {uncertaintyTypeLabel(meaning.uncertaintyMeaning)}; Calculation:{' '}
                        {uncertaintyTypeLabel(applied.calculation.meaning.uncertaintyMeaning)}
                    </dd>
                </div>
                <div className="nuke-reference-provenance-item nuke-reference-provenance-mappings">
                    <dt>Applied mappings</dt>
                    <dd>
                        {applied.mappingSummary.length > 0 ? (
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
                <strong>Descriptive comparison.</strong> Supplied uncertainties are shown as provided; no propagation, fitting, statistical
                significance, or paper replication is implied.
            </p>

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
            <p className="nuke-reference-metric-definition">{metricDefinition(applied, metric)}</p>
            {pendingChanges && (
                <p className="nuke-reference-pending-note">
                    Selection changed. Exports use the frozen displayed result (
                    {sanitizeReferenceDisplayText(applied.reference.source.label)} vs{' '}
                    {sanitizeReferenceDisplayText(applied.calculation.source.label)}) and the currently displayed metric (
                    {metricLabel(applied, metric)}); pending edits are not included.
                </p>
            )}
            <p className="nuke-reference-export-feedback" aria-live="polite">
                {feedback?.message ?? ''}
            </p>

            <ul className="nuke-reference-legend" aria-label="Chart legend">
                <li className="nuke-reference-legend-item">
                    {renderLegendSwatch('reference')}
                    <span>Reference</span>
                </li>
                <li className="nuke-reference-legend-item">
                    {renderLegendSwatch('calculation')}
                    <span>Calculation</span>
                </li>
            </ul>
            <p className="nuke-reference-uncertainty-note">{uncertaintyNote}</p>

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
            <p id={readoutId} className="nuke-reference-readout" role="status" aria-live="polite" aria-atomic="true">
                {readout.text}
            </p>
            <p className="nuke-reference-chart-hint">
                Use Left/Right/Up/Down arrows, Home or End to inspect rows. Masked values have no plotted point.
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

            <div className="nuke-reference-mask-status" role="note" aria-label="Masked comparison values">
                {completeMaskExplanation && <p className="nuke-reference-mask-complete">{completeMaskExplanation}</p>}
                {activeMaskedRows.length > 0 && (
                    <ul className="nuke-reference-mask-list" aria-label={`Masked rows for ${metricHeading(applied, metric)}`}>
                        {activeMaskedRows.map((entry) => (
                            <li key={`mask-${entry.index}`}>
                                Masked row {entry.index + 1} ({rowCoordinateText(applied, entry.index)}): {entry.reason}
                            </li>
                        ))}
                    </ul>
                )}
                <p className="nuke-reference-mask-counts">{formatMaskSummary(applied)}.</p>
            </div>

            <ReferenceTable applied={applied} metric={metric} activeRow={activeRow} onRowSelect={setActiveRow} />
        </section>
    );
}
