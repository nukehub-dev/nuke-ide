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
 * Notebook Results dock widget: live passive previews, frozen in-memory pins
 * and explicit comparisons.
 *
 * The widget reads the results service without mutating notebooks or pins.
 * It renders bounded local SVG charts and preview tables, keeps all controls
 * keyboard/focus accessible, uses theme variables and cleans up observers and
 * model subscriptions on dispose.
 *
 * @module nuke-notebook/browser/results
 */

import * as React from '@theia/core/shared/react';
import { inject, injectable, optional, postConstruct } from '@theia/core/shared/inversify';
import { ReactWidget } from '@theia/core/lib/browser/widgets/react-widget';
import { AbstractViewContribution, ApplicationShell } from '@theia/core/lib/browser';
import { BinaryBuffer } from '@theia/core/lib/common/buffer';
import { DisposableCollection } from '@theia/core/lib/common/disposable';
import { MessageService } from '@theia/core/lib/common/message-service';
import { FileDialogService } from '@theia/filesystem/lib/browser/file-dialog';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import type { URI } from '@theia/core/lib/common/uri';
import { NotebookEditorWidget } from '@theia/notebook/lib/browser/notebook-editor-widget';
import { extractCellId } from '../notebook-document-identity';
import { WorkspaceTrustService } from '@theia/workspace/lib/browser/workspace-trust-service';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import { Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import { NotebookSessionService } from '../notebook-session-service';
import { resolveSelectedNotebookWidget } from '../ux/notebook-active-context';
import { serializeTableCsv, tableColumnKey } from './notebook-chart-table';
import type { ParsedChart, ParsedTable, TableColumn } from './notebook-chart-table';
import { NotebookChartPanel, NotebookChartSvg } from './notebook-chart-svg';
import { ReferencePanel, AppliedAnalysis } from './reference/reference-panel';
import { calculationOptionKey } from './reference/reference-setup';
import { ReferenceSessionController } from './reference/reference-session';
import type { ReferenceCalculationOption, ResolveCalculation } from './reference/reference-types';
import { NotebookTableView } from './notebook-table-view';
import { NotebookImageView } from './notebook-image-viewer';
import { NotebookAnimationView } from './notebook-animation-view';
import { NotebookMeshView } from './notebook-mesh-view';
import { NotebookPlotlyHost } from './notebook-plotly-host';
import { NotebookPassiveWidgetView } from './notebook-passive-widget-view';
import { NukeNotebookSceneRegistry } from 'nuke-core/lib/common/notebook-scene-protocol';
import type { PinnedResult } from './notebook-results-pins';
import type {
    ComparisonOptions,
    NotebookOutputRecord,
    ResultComparison,
    ResultComparisonRequest,
    ResultItemRef,
    ResultOutputProjection
} from './notebook-results-service';
import { NotebookResultsService, canonicalBundleFromData, outputLocation, resultRunLabel } from './notebook-results-service';
import { passiveProjectionKey, selectSafeOutputAlternative } from '../../common/notebook-trust-policy';
import type { SafeImageOutputProjection, SafeOutputProjection } from '../../common/notebook-trust-policy';
import type { CanonicalOutputBundle } from './notebook-results-service';
import type { ComparisonMappingSnapshot, NotebookResultsTab } from './notebook-results-widget-model';
import {
    EMPTY_COMPARISON_MAPPING,
    NOTEBOOK_RESULTS_WIDGET_ID,
    NOTEBOOK_RESULTS_WIDGET_LABEL,
    buildPinCsv,
    compareItemOptionLabel,
    comparisonSelectionDiverged,
    describeOutputForNotice,
    resultRowContent,
    resultSourceLabel,
    describePinForNotice,
    mirrorLiveWidgetOutputs,
    formatAxes,
    formatComparisonAppliedLabel,
    formatComparisonChartExportTitle,
    formatPinnedAt,
    formatPinSource,
    resultRefKey,
    serializePinJson,
    tableForProjectionExport,
    writeClipboardText
} from './notebook-results-widget-model';
import './notebook-results.css';

export interface PinnedPinView {
    readonly pin: PinnedResult;
    readonly projection: ResultOutputProjection;
}

export interface CompareItemView {
    readonly key: string;
    readonly ref: ResultItemRef;
    readonly label: string;
    readonly runLabel?: string;
    readonly sourceCellLabel?: string;
    readonly mime: string;
    readonly projection?: ResultOutputProjection;
}

function outputIdentityKey(output: NotebookOutputRecord): string {
    return `output:${output.documentKey}:${output.cellHandle}:${output.outputId}`;
}

function pinIdentityKey(pinId: string): string {
    return `pin:${pinId}`;
}

function compareItemProjectionLabel(projection: ResultOutputProjection | undefined): string {
    return projection ? resultRowContent(projection).title : 'No projection';
}

function buildOverlayChart(comparison: ResultComparison): ParsedChart | undefined {
    const baseline = comparison.baseline.series;
    const latest = comparison.latest.series;
    if (!baseline || !latest) {
        return undefined;
    }
    const x = comparison.aligned?.x ?? baseline.x;
    const toNullable = (values: readonly number[]): Array<number | null> =>
        values.map((value) => (typeof value === 'number' && Number.isFinite(value) ? value : null));
    const xTitle = baseline.axes?.x ?? latest.axes?.x;
    const yTitle = baseline.axes?.y ?? latest.axes?.y;
    return {
        kind: 'chart',
        traces: [
            {
                name: `${baseline.label} (baseline)`,
                type: 'scatter',
                mode: 'lines+markers',
                x: x.map((value) => value),
                y: toNullable(baseline.y),
                numericX: true
            },
            {
                name: `${latest.label} (latest)`,
                type: 'scatter',
                mode: 'lines+markers',
                x: x.map((value) => value),
                y: toNullable(latest.y),
                numericX: true
            }
        ],
        ...(xTitle ? { xTitle } : {}),
        ...(yTitle ? { yTitle } : {}),
        title: 'Overlay comparison',
        shortened: baseline.shortened === true || latest.shortened === true,
        warnings: []
    };
}

function buildDifferenceChart(comparison: ResultComparison, mode: 'signed' | 'relative'): ParsedChart | undefined {
    const aligned = comparison.aligned;
    const baseline = comparison.baseline.series;
    const latest = comparison.latest.series;
    if (!aligned || !baseline || !latest) {
        return undefined;
    }
    const values = mode === 'signed' ? aligned.signed : aligned.relative;
    const xTitle = baseline.axes?.x ?? latest.axes?.x;
    const units = baseline.units;
    const label = mode === 'signed' ? `Latest - baseline${units ? ` [${units}]` : ''}` : 'Relative change';
    return {
        kind: 'chart',
        traces: [
            {
                name: label,
                type: 'scatter',
                mode: 'lines+markers',
                x: aligned.x.map((value) => value),
                y: values.map((value) => (typeof value === 'number' && Number.isFinite(value) ? value : null)),
                numericX: true
            }
        ],
        ...(xTitle ? { xTitle } : {}),
        title: mode === 'signed' ? 'Signed difference' : 'Relative difference',
        shortened: baseline.shortened === true || latest.shortened === true,
        warnings: []
    };
}

function buildAlignedTable(comparison: ResultComparison): ParsedTable | undefined {
    const aligned = comparison.aligned;
    if (!aligned) {
        return undefined;
    }
    const limit = 200;
    const rows = aligned.x.slice(0, limit).map((x, index) => ({
        x,
        baseline: aligned.baseline[index] ?? null,
        latest: aligned.latest[index] ?? null,
        signed: aligned.signed[index] ?? null,
        relative: aligned.relative[index] ?? null
    }));
    return {
        kind: 'table',
        columns: [
            { name: 'x', type: 'number' },
            { name: 'baseline', type: 'number' },
            { name: 'latest', type: 'number' },
            { name: 'signed', type: 'number' },
            { name: 'relative', type: 'number' }
        ],
        rows,
        totalRows: aligned.x.length,
        previewRows: rows.length,
        truncated: aligned.x.length > rows.length,
        warnings: []
    };
}

function ImageProjectionPreview(props: {
    readonly projection: SafeImageOutputProjection;
    readonly identityKey: string;
    readonly bundle?: CanonicalOutputBundle;
    readonly workspaceTrusted?: boolean;
    readonly onNotice: (message: string, kind: 'info' | 'warning') => void;
}): React.ReactElement {
    const { projection, identityKey, bundle, workspaceTrusted } = props;
    const [current, setCurrent] = React.useState<SafeOutputProjection>(projection);
    const triedRef = React.useRef<Set<string>>(new Set());
    const revisionKey = `${identityKey}:${passiveProjectionKey(projection)}`;
    React.useEffect(() => {
        setCurrent(projection);
        triedRef.current = new Set();
    }, [revisionKey]);
    const handleDecodeError = React.useCallback(() => {
        triedRef.current.add(passiveProjectionKey(current));
        if (!bundle) {
            return;
        }
        const next = selectSafeOutputAlternative(
            { items: bundle.items, metadata: bundle.metadata, outputType: bundle.outputType },
            { workspaceTrusted: workspaceTrusted === true },
            triedRef.current
        );
        if (next) {
            setCurrent(next);
            props.onNotice(
                next.kind === 'image'
                    ? 'The first image could not be decoded; showing the next validated image alternative.'
                    : 'The image could not be decoded; showing its safe alternative instead.',
                'warning'
            );
        }
    }, [bundle, current, props, workspaceTrusted]);
    if (current.kind === 'image') {
        return (
            <NotebookImageView
                image={current}
                identityKey={revisionKey}
                label={`Notebook output image ${current.width} by ${current.height} pixels`}
                title="Result image"
                filenameBase="notebook-result-image"
                onNotice={props.onNotice}
                onDecodeError={handleDecodeError}
            />
        );
    }
    if (current.kind === 'text' || current.kind === 'markdown' || current.kind === 'json') {
        return (
            <div className="nuke-notebook-projection-text">
                <p className="nuke-notebook-status-note" role="status">
                    The image could not be decoded; showing the safe {current.kind} alternative. The saved output is unchanged.
                </p>
                <pre className="nuke-notebook-output-pre">{current.text}</pre>
            </div>
        );
    }
    return (
        <p className="nuke-notebook-projection-placeholder" role="note">
            {current.message}
        </p>
    );
}

function ProjectionPreview(props: {
    readonly projection: ResultOutputProjection;
    readonly identityKey: string;
    readonly viewMode: 'chart' | 'table';
    readonly onViewModeChange: (mode: 'chart' | 'table') => void;
    readonly bundle?: CanonicalOutputBundle;
    readonly workspaceTrusted?: boolean;
    readonly sceneRegistry?: NukeNotebookSceneRegistry;
    readonly sceneOwnerKey?: string;
    readonly onExportCsv?: (
        rows: readonly Record<string, unknown>[],
        columns: readonly TableColumn[],
        options: { spreadsheetSafe: boolean }
    ) => void | Promise<void>;
    readonly onNotice: (message: string, kind: 'info' | 'warning') => void;
}): React.ReactElement {
    const { projection, identityKey } = props;
    switch (projection.kind) {
        case 'chart':
            return (
                <NotebookChartPanel
                    chart={projection.chart}
                    identityKey={identityKey}
                    viewMode={props.viewMode}
                    onViewModeChange={props.onViewModeChange}
                    onExportCsv={props.onExportCsv}
                    onNotice={props.onNotice}
                />
            );
        case 'table':
            return (
                <NotebookTableView
                    table={projection.table}
                    identityKey={identityKey}
                    onExportCsv={props.onExportCsv}
                    onNotice={props.onNotice}
                />
            );
        case 'text':
        case 'markdown':
        case 'json':
            return (
                <div className="nuke-notebook-projection-text">
                    <pre className="nuke-notebook-output-pre">{projection.text}</pre>
                    {(projection.displayTruncated || projection.outputLimited) && (
                        <p className="nuke-notebook-status-note" role="status">
                            {projection.outputLimited
                                ? 'Output was shortened by the execution limit.'
                                : 'Preview truncated for display; the saved output is unchanged.'}
                        </p>
                    )}
                </div>
            );
        case 'image':
            return (
                <ImageProjectionPreview
                    projection={projection}
                    identityKey={identityKey}
                    bundle={props.bundle}
                    workspaceTrusted={props.workspaceTrusted}
                    onNotice={props.onNotice}
                />
            );
        case 'animation':
            return (
                <NotebookAnimationView
                    animation={projection.animation}
                    identityKey={identityKey}
                    title="Result animation"
                    filenameBase="notebook-result-animation"
                    onNotice={props.onNotice}
                />
            );
        case 'plotly':
            return (
                <NotebookPlotlyHost
                    figure={projection.figure}
                    identityKey={identityKey}
                    title={projection.figure.title ?? 'Result figure'}
                    filenameBase="notebook-result-figure"
                    fallback={projection.fallback}
                    height={320}
                    sceneRegistry={props.sceneRegistry}
                    sceneOwnerKey={props.sceneOwnerKey}
                    onShowInResults={undefined}
                    onNotice={(message, kind) => props.onNotice(message, kind ?? 'info')}
                />
            );
        case 'mesh':
            return (
                <NotebookMeshView
                    mesh={projection.mesh}
                    identityKey={identityKey}
                    title={projection.mesh.name ? `${projection.mesh.name} · 3D mesh` : 'Result 3D mesh'}
                    fallback={projection.fallback}
                    registry={props.sceneRegistry}
                    ownerKey={props.sceneOwnerKey ?? 'results'}
                    filenameBase="notebook-result-mesh"
                    onNotice={props.onNotice}
                />
            );
        case 'widget':
            return <NotebookPassiveWidgetView widget={projection.widget} identityKey={identityKey} onShowInResults={undefined} />;
        case 'placeholder':
            return (
                <p className="nuke-notebook-projection-placeholder" role="note">
                    {projection.message}
                </p>
            );
    }
}

function PinMetadata(props: { readonly pin: PinnedResult }): React.ReactElement {
    const { pin } = props;
    const axes = formatAxes(pin.axes);
    return (
        <dl className="nuke-notebook-pin-metadata">
            <div>
                <dt>Pinned</dt>
                <dd>{formatPinnedAt(pin.pinnedAt)}</dd>
            </div>
            <div>
                <dt>Target</dt>
                <dd>{pin.targetDisplayName ?? 'Not recorded'}</dd>
            </div>
            <div>
                <dt>Source identity</dt>
                <dd>{formatPinSource(pin)}</dd>
            </div>
            {pin.runLabel && (
                <div>
                    <dt>Run</dt>
                    <dd>{pin.runLabel}</dd>
                </div>
            )}
            {pin.field && (
                <div>
                    <dt>Field</dt>
                    <dd>{pin.field}</dd>
                </div>
            )}
            {axes && (
                <div>
                    <dt>Axes</dt>
                    <dd>{axes}</dd>
                </div>
            )}
            {pin.units && (
                <div>
                    <dt>Units</dt>
                    <dd>{pin.units}</dd>
                </div>
            )}
            {pin.quantity && (
                <div>
                    <dt>Quantity</dt>
                    <dd>{pin.quantity}</dd>
                </div>
            )}
            {pin.normalization && (
                <div>
                    <dt>Normalization</dt>
                    <dd>{pin.normalization}</dd>
                </div>
            )}
            {pin.score && (
                <div>
                    <dt>Score</dt>
                    <dd>{pin.score}</dd>
                </div>
            )}
            {pin.region && (
                <div>
                    <dt>Region</dt>
                    <dd>{pin.region}</dd>
                </div>
            )}
        </dl>
    );
}

function navigationIndex(key: string, index: number, count: number, vertical: boolean): number | undefined {
    if (key === 'Home') return 0;
    if (key === 'End') return count - 1;
    if (vertical) {
        if (key === 'ArrowUp') return Math.max(0, index - 1);
        if (key === 'ArrowDown') return Math.min(count - 1, index + 1);
    } else {
        if (key === 'ArrowLeft') return (index + count - 1) % count;
        if (key === 'ArrowRight') return (index + 1) % count;
    }
    return undefined;
}

interface ResultRow {
    key: string;
    projection: ResultOutputProjection;
    source: string;
    stamp: string;
    detached?: boolean;
}

function ResultList({
    rows,
    selected,
    onSelect,
    label
}: {
    rows: ResultRow[];
    selected: string;
    onSelect: (key: string) => void;
    label: string;
}): React.ReactElement {
    const list = React.useRef<HTMLDivElement>(null);
    React.useLayoutEffect(() => {
        const container = list.current;
        const current = container?.querySelector<HTMLElement>('[aria-pressed="true"]');
        if (!container || !current) return;
        const bounds = container.getBoundingClientRect();
        const row = current.getBoundingClientRect();
        if (row.top < bounds.top) container.scrollTop += row.top - bounds.top;
        else if (row.bottom > bounds.bottom) container.scrollTop += row.bottom - bounds.bottom;
    }, [selected]);

    return (
        <div className="nuke-notebook-output-list" ref={list} role="group" aria-label={label}>
            {rows.map(({ key, source, stamp, projection, detached }, index) => {
                const { icon, title, detail } = resultRowContent(projection);
                return (
                    <button
                        type="button"
                        key={key}
                        className="nuke-notebook-output-item"
                        aria-pressed={key === selected}
                        tabIndex={key === selected ? 0 : -1}
                        onClick={() => onSelect(key)}
                        onKeyDown={(event) => {
                            const next = navigationIndex(event.key, index, rows.length, true);
                            if (next === undefined) return;
                            event.preventDefault();
                            event.stopPropagation();
                            onSelect(rows[next].key);
                            (list.current?.children[next] as HTMLElement)?.focus({ preventScroll: true });
                        }}
                    >
                        <span aria-hidden="true" className={`nuke-result-type codicon codicon-${icon}`} data-kind={projection.kind} />
                        <span className="nuke-result-caption">
                            <strong>{title}</strong>
                            <span>{detail}</span>
                        </span>
                        <span className="nuke-result-origin">
                            <span>{source}</span>
                            <span>{detached ? 'Detached' : stamp}</span>
                        </span>
                    </button>
                );
            })}
        </div>
    );
}

function ResultAction({
    icon,
    label,
    onClick,
    disabled
}: {
    icon: string;
    label: string;
    onClick: () => void;
    disabled?: boolean;
}): React.ReactElement {
    return (
        <Tooltip content={label} position="bottom">
            <button type="button" className="nuke-result-action" aria-label={label} disabled={disabled} onClick={onClick}>
                <span className={`codicon codicon-${icon}`} aria-hidden="true" />
                <span className="nuke-result-action-text">{label}</span>
            </button>
        </Tooltip>
    );
}

export type ResultsCompareMode = 'outputs' | 'reference';

export interface ResultsModeRequest {
    readonly mode: ResultsCompareMode;
    readonly token: number;
}

interface NotebookResultsPanelProps {
    readonly activeNotebookLabel?: string;
    readonly focusedOutputKey?: string;
    readonly focusToken?: number;
    readonly modeRequest?: ResultsModeRequest;
    readonly outputs: readonly NotebookOutputRecord[];
    readonly pins: readonly PinnedPinView[];
    readonly compareItems: readonly CompareItemView[];
    readonly comparison?: ResultComparisonRequest;
    readonly workspaceTrusted: boolean;
    readonly referenceCalculationOptions?: readonly ReferenceCalculationOption[];
    readonly referenceController: ReferenceSessionController;
    readonly onExpandReference: () => void;
    readonly referenceHost?: 'browser' | 'electron';
    readonly sceneRegistry?: NukeNotebookSceneRegistry;
    readonly sceneOwnerKey?: string;
    readonly onPinOutput: (output: NotebookOutputRecord) => void;
    readonly onUnpin: (pinId: string) => void;
    readonly onCopyText: (ref: ResultItemRef) => void;
    readonly onFocusSource: (source: PinnedResult['source']) => void;
    readonly onExportPin: (pinId: string, format: 'json' | 'csv', spreadsheetSafe?: boolean) => void;
    readonly onExportCsv: (
        rows: readonly Record<string, unknown>[],
        columns: readonly TableColumn[],
        options: { spreadsheetSafe: boolean }
    ) => void | Promise<void>;
    readonly onCompare: (baseline: ResultItemRef, latest: ResultItemRef, options?: ComparisonOptions) => boolean | void;
    readonly onNotice: (message: string, kind: 'info' | 'warning') => void;
}

/** Pure-ish presentational results panel used by the dock widget. */
export function NotebookResultsPanel(props: NotebookResultsPanelProps): React.ReactElement {
    const [tab, setTab] = React.useState<NotebookResultsTab>('live');
    const [compareMode, setCompareMode] = React.useState<ResultsCompareMode>('outputs');
    const handledModeRequest = React.useRef<number | undefined>(undefined);
    const referenceController = props.referenceController;
    const [, bumpReferenceRender] = React.useReducer((value: number) => value + 1, 0);
    React.useEffect(() => {
        const unsubscribe = referenceController.subscribe(() => bumpReferenceRender());
        return () => unsubscribe();
    }, [referenceController]);
    const referenceCalculationOptions = props.referenceCalculationOptions ?? [];
    const referenceOptionsKey = referenceCalculationOptions.map((option) => calculationOptionKey(option)).join('|');
    React.useEffect(() => {
        referenceController.refreshAvailability();
    }, [referenceController, referenceOptionsKey]);
    const referenceSnapshot = referenceController.getSnapshot();
    const [selectedOutputKey, setSelectedOutputKey] = React.useState('');
    const [selectedPinId, setSelectedPinId] = React.useState('');
    const [displayModes, setDisplayModes] = React.useState<Record<string, 'chart' | 'table'>>({});
    const [differenceMode, setDifferenceMode] = React.useState<'signed' | 'relative'>('signed');
    const [listVisible, setListVisible] = React.useState(true);
    const [baselineKey, setBaselineKey] = React.useState('');
    const [latestKey, setLatestKey] = React.useState('');
    const [seriesMappings, setSeriesMappings] = React.useState<Record<string, { x: string; y: string }>>({});
    const pendingCompareRef = React.useRef<
        | {
              readonly pairKey: string;
              readonly previousRequest: ResultComparisonRequest | undefined;
              readonly mapping: ComparisonMappingSnapshot;
          }
        | undefined
    >(undefined);
    const [appliedMappingState, setAppliedMappingState] = React.useState<{
        readonly request?: ResultComparisonRequest;
        readonly mapping: ComparisonMappingSnapshot;
    }>({ mapping: EMPTY_COMPARISON_MAPPING });
    const handledFocus = React.useRef<number | undefined>(undefined);

    const selectedOutput = props.outputs.find((output) => outputIdentityKey(output) === selectedOutputKey) ?? props.outputs[0];
    const selectedPin = props.pins.find((entry) => entry.pin.pinId === selectedPinId) ?? props.pins[0];

    React.useEffect(() => {
        if (
            (props.focusToken !== undefined && handledFocus.current === props.focusToken) ||
            !props.focusedOutputKey ||
            !props.outputs.some((output) => outputIdentityKey(output) === props.focusedOutputKey)
        ) {
            return;
        }
        setTab('live');
        handledFocus.current = props.focusToken;
        setSelectedOutputKey(props.focusedOutputKey);
    }, [props.focusedOutputKey, props.focusToken, props.outputs]);
    const baselineItem = props.compareItems.find((item) => item.key === baselineKey);
    const latestItem = props.compareItems.find((item) => item.key === latestKey);
    const mappingFor = (key: string): { readonly x: string; readonly y: string } => seriesMappings[key] ?? { x: '', y: '' };
    const baselineMapping = mappingFor(baselineKey);
    const latestMapping = mappingFor(latestKey);
    const setMappingValue = (key: string, axis: 'x' | 'y', value: string): void => {
        if (!key) {
            return;
        }
        setSeriesMappings((previous) => {
            const current = previous[key] ?? { x: '', y: '' };
            return { ...previous, [key]: { ...current, [axis]: value } };
        });
    };
    const currentMapping: ComparisonMappingSnapshot = {
        baselineX: baselineMapping.x,
        baselineY: baselineMapping.y,
        latestX: latestMapping.x,
        latestY: latestMapping.y
    };
    const compareLabelCounts = new Map<string, number>();
    for (const item of props.compareItems) {
        const normalized = item.label.replace(/\s+/g, ' ').trim().toLowerCase();
        compareLabelCounts.set(normalized, (compareLabelCounts.get(normalized) ?? 0) + 1);
    }
    const compareOptionLabels = new Map<string, string>();
    for (const item of props.compareItems) {
        const normalized = item.label.replace(/\s+/g, ' ').trim().toLowerCase();
        compareOptionLabels.set(item.key, compareItemOptionLabel(item, { duplicateLabel: (compareLabelCounts.get(normalized) ?? 0) > 1 }));
    }

    React.useLayoutEffect(() => {
        if (props.comparison) {
            setTab('compare');
            setCompareMode('outputs');
            setBaselineKey(resultRefKey(props.comparison.baseline));
            setLatestKey(resultRefKey(props.comparison.latest));
        }
    }, [props.comparison]);

    // Applied after the comparison effect so an explicit Reference request wins
    // over an older applied Outputs comparison. The token selects the mode even
    // on repeated invocations while the session state lives above tab content.
    React.useLayoutEffect(() => {
        const request = props.modeRequest;
        if (!request || handledModeRequest.current === request.token) {
            return;
        }
        handledModeRequest.current = request.token;
        setTab('compare');
        setCompareMode(request.mode);
    }, [props.modeRequest]);

    React.useEffect(() => {
        if (props.pins.length > 0 && !props.pins.some((entry) => entry.pin.pinId === selectedPinId)) {
            setSelectedPinId(props.pins[0].pin.pinId);
        }
    }, [props.pins, selectedPinId]);

    const compareKeysSignature = props.compareItems.map((item) => item.key).join('|');
    React.useEffect(() => {
        if (props.compareItems.length === 0) {
            setBaselineKey('');
            setLatestKey('');
            return;
        }
        const keys = new Set(props.compareItems.map((item) => item.key));
        setBaselineKey((previous) => {
            if (props.comparison) {
                const fromComparison = resultRefKey(props.comparison.baseline);
                if (keys.has(fromComparison)) {
                    return fromComparison;
                }
            }
            if (previous && keys.has(previous)) {
                return previous;
            }
            return props.compareItems[0]?.key ?? '';
        });
        setLatestKey((previous) => {
            if (props.comparison) {
                const fromComparison = resultRefKey(props.comparison.latest);
                if (keys.has(fromComparison)) {
                    return fromComparison;
                }
            }
            if (previous && keys.has(previous)) {
                return previous;
            }
            return props.compareItems[1]?.key ?? props.compareItems[0]?.key ?? '';
        });
    }, [compareKeysSignature, props.comparison]);

    const appliedBaselineKey = props.comparison ? resultRefKey(props.comparison.baseline) : '';
    const appliedLatestKey = props.comparison ? resultRefKey(props.comparison.latest) : '';
    const comparisonPairKey = props.comparison ? `${appliedBaselineKey}|${appliedLatestKey}` : '';
    const pendingCompare = pendingCompareRef.current;
    const appliedMapping =
        props.comparison &&
        pendingCompare &&
        pendingCompare.previousRequest !== props.comparison &&
        pendingCompare.pairKey === comparisonPairKey
            ? pendingCompare.mapping
            : appliedMappingState.request === props.comparison
              ? appliedMappingState.mapping
              : EMPTY_COMPARISON_MAPPING;
    const selectionChanged =
        props.comparison !== undefined &&
        comparisonSelectionDiverged({
            appliedBaselineKey,
            appliedLatestKey,
            baselineKey,
            latestKey,
            appliedMapping,
            currentMapping
        });

    React.useLayoutEffect(() => {
        const comparison = props.comparison;
        if (!comparison) {
            pendingCompareRef.current = undefined;
            setAppliedMappingState((previous) =>
                previous.request === undefined && previous.mapping === EMPTY_COMPARISON_MAPPING
                    ? previous
                    : { mapping: EMPTY_COMPARISON_MAPPING }
            );
            return;
        }
        const pairKey = `${resultRefKey(comparison.baseline)}|${resultRefKey(comparison.latest)}`;
        const pending = pendingCompareRef.current;
        if (pending && pending.previousRequest !== comparison && pending.pairKey === pairKey) {
            pendingCompareRef.current = undefined;
            setAppliedMappingState((previous) =>
                previous.request === comparison && previous.mapping === pending.mapping
                    ? previous
                    : { request: comparison, mapping: pending.mapping }
            );
            return;
        }
        if (appliedMappingState.request !== comparison) {
            pendingCompareRef.current = undefined;
            setAppliedMappingState((previous) =>
                previous.request === comparison && previous.mapping === EMPTY_COMPARISON_MAPPING
                    ? previous
                    : { request: comparison, mapping: EMPTY_COMPARISON_MAPPING }
            );
        }
    }, [props.comparison, appliedMappingState.request]);

    const viewModeFor = (key: string): 'chart' | 'table' => displayModes[key] ?? 'chart';
    const setViewModeFor = (key: string, mode: 'chart' | 'table'): void => {
        setDisplayModes((previous) => ({ ...previous, [key]: mode }));
    };

    const selectedOutputRef: ResultItemRef | undefined = selectedOutput
        ? {
              kind: 'output',
              documentKey: selectedOutput.documentKey,
              cellHandle: selectedOutput.cellHandle,
              outputId: selectedOutput.outputId,
              identity: selectedOutput.identity
          }
        : undefined;
    const runCompare = (): void => {
        if (!baselineItem || !latestItem) {
            props.onNotice('Choose both a baseline and a latest result before comparing.', 'warning');
            return;
        }
        if (baselineItem.key === latestItem.key) {
            props.onNotice('Choose two different results to compare.', 'warning');
            return;
        }
        const options: { baselineSeries?: { xColumn: string; yColumn: string }; latestSeries?: { xColumn: string; yColumn: string } } = {};
        if (baselineItem.projection?.kind === 'table' && baselineMapping.x && baselineMapping.y) {
            options.baselineSeries = { xColumn: baselineMapping.x, yColumn: baselineMapping.y };
        }
        if (latestItem.projection?.kind === 'table' && latestMapping.x && latestMapping.y) {
            options.latestSeries = { xColumn: latestMapping.x, yColumn: latestMapping.y };
        }
        pendingCompareRef.current = {
            pairKey: `${baselineItem.key}|${latestItem.key}`,
            previousRequest: props.comparison,
            mapping: currentMapping
        };
        const accepted = props.onCompare(baselineItem.ref, latestItem.ref, Object.keys(options).length > 0 ? options : undefined);
        if (accepted === false) {
            pendingCompareRef.current = undefined;
        }
    };

    const comparison = props.comparison;
    const appliedPairLabel = comparison
        ? formatComparisonAppliedLabel(comparison.result.baseline.label, comparison.result.latest.label)
        : undefined;
    const compatible = comparison?.result.compatible === true;
    const differenceChart = comparison && compatible ? buildDifferenceChart(comparison.result, differenceMode) : undefined;
    const overlayChart = comparison && compatible ? buildOverlayChart(comparison.result) : undefined;
    const alignedTable = comparison && compatible ? buildAlignedTable(comparison.result) : undefined;
    const activeMasked =
        comparison && compatible
            ? differenceMode === 'relative'
                ? (comparison.result.aligned?.relativeMasked ?? [])
                : (comparison.result.aligned?.signedMasked ?? [])
            : [];
    const comparisonSeriesInfo =
        comparison && compatible
            ? [comparison.result.baseline.series, comparison.result.latest.series].filter(
                  (series): series is NonNullable<typeof series> => !!series
              )
            : [];

    const selectedPinTable = selectedPin ? tableForProjectionExport(selectedPin.projection) : undefined;
    const selectedPinKey = selectedPin ? pinIdentityKey(selectedPin.pin.pinId) : '';

    const tabId = (value: NotebookResultsTab): string => `nuke-results-tab-${value}`;

    const tabs = [
        { key: 'live', text: 'Live output' },
        { key: 'pins', text: 'Pinned' },
        { key: 'compare', text: 'Compare' }
    ] as const;
    const selectedLocation = selectedOutput && outputLocation(selectedOutput);
    const contextLabel =
        tab === 'pins'
            ? (resultSourceLabel(selectedPin?.pin.sourceLabel) ?? 'Pinned results')
            : props.activeNotebookLabel || 'No active notebook';
    const hasList = tab === 'live' ? props.outputs.length > 0 : tab === 'pins' && props.pins.length > 0;

    return (
        <div className="nuke-notebook-results">
            <header className="nuke-notebook-results-header">
                <div className="nuke-notebook-results-context">
                    <span aria-hidden="true" className="codicon codicon-notebook" />
                    <Tooltip content={contextLabel} position="bottom">
                        <span className="nuke-notebook-results-context-value">{contextLabel}</span>
                    </Tooltip>
                    {hasList && (
                        <ResultAction
                            icon={listVisible ? 'chevron-up' : 'chevron-down'}
                            label={listVisible ? 'Hide result list' : 'Show result list'}
                            onClick={() => setListVisible((value) => !value)}
                        />
                    )}
                </div>
                {!props.workspaceTrusted && <span className="nuke-notebook-badge">Untrusted workspace · rich previews limited</span>}
                <div className="nuke-notebook-results-tabs" role="tablist" aria-label="Notebook results sections">
                    {tabs.map(({ key, text }, index) => {
                        const count = key === 'live' ? props.outputs.length : key === 'pins' ? props.pins.length : undefined;
                        return (
                            <button
                                key={key}
                                type="button"
                                role="tab"
                                id={tabId(key)}
                                aria-selected={tab === key}
                                tabIndex={tab === key ? 0 : -1}
                                aria-controls={tab === key ? 'nuke-results-panel-' + key : undefined}
                                onClick={() => setTab(key)}
                                onKeyDown={(event) => {
                                    const next = navigationIndex(event.key, index, tabs.length, false);
                                    if (next === undefined) return;
                                    event.preventDefault();
                                    event.stopPropagation();
                                    setTab(tabs[next].key);
                                    (event.currentTarget.parentElement?.children[next] as HTMLElement)?.focus();
                                }}
                            >
                                {text}
                                {count !== undefined && <span className="nuke-result-count">{count}</span>}
                            </button>
                        );
                    })}
                </div>
            </header>

            {tab === 'live' && (
                <section
                    id="nuke-results-panel-live"
                    role="tabpanel"
                    aria-labelledby={tabId('live')}
                    className="nuke-notebook-results-panel"
                >
                    {props.outputs.length === 0 ? (
                        <p className="nuke-notebook-empty-state">
                            {props.activeNotebookLabel ? 'Run a cell to see its output here.' : 'Open a notebook to explore its outputs.'}
                        </p>
                    ) : (
                        <>
                            {listVisible && (
                                <ResultList
                                    label="Notebook cell outputs"
                                    selected={outputIdentityKey(selectedOutput)}
                                    onSelect={setSelectedOutputKey}
                                    rows={props.outputs.map((output) => ({
                                        key: outputIdentityKey(output),
                                        projection: output.projection,
                                        source: outputLocation(output),
                                        stamp: resultRunLabel(output)
                                    }))}
                                />
                            )}
                            {selectedOutput && (
                                <article className="nuke-notebook-output-card" aria-label={`Preview of ${selectedLocation}`}>
                                    <div className="nuke-notebook-card-header">
                                        <h3>
                                            {selectedLocation}
                                            <span>{resultRunLabel(selectedOutput)}</span>
                                        </h3>
                                        <div className="nuke-notebook-preview-actions">
                                            <ResultAction
                                                label="Go to source cell"
                                                icon="go-to-file"
                                                onClick={() => props.onFocusSource(selectedOutput.identity)}
                                            />
                                            <ResultAction label="Pin output" icon="pin" onClick={() => props.onPinOutput(selectedOutput)} />
                                            <ResultAction
                                                label="Copy text"
                                                icon="copy"
                                                onClick={() => selectedOutputRef && props.onCopyText(selectedOutputRef)}
                                            />
                                        </div>
                                    </div>
                                    {selectedOutput.bundle.metadata?.nukeNotebook !== undefined && (
                                        <p className="nuke-notebook-status-note" role="note">
                                            Saved output metadata is inert; it cannot trigger commands or artifact opening.
                                        </p>
                                    )}
                                    <ProjectionPreview
                                        projection={selectedOutput.projection}
                                        identityKey={outputIdentityKey(selectedOutput)}
                                        viewMode={viewModeFor(outputIdentityKey(selectedOutput))}
                                        onViewModeChange={(mode) => setViewModeFor(outputIdentityKey(selectedOutput), mode)}
                                        bundle={selectedOutput.bundle}
                                        workspaceTrusted={props.workspaceTrusted}
                                        sceneRegistry={props.sceneRegistry}
                                        sceneOwnerKey={props.sceneOwnerKey}
                                        onExportCsv={props.onExportCsv}
                                        onNotice={props.onNotice}
                                    />
                                    <details className="nuke-result-details">
                                        <summary>Output details</summary>
                                        <dl className="nuke-notebook-pin-metadata">
                                            <div>
                                                <dt>Formats</dt>
                                                <dd>{selectedOutput.mimeTypes.join(', ') || 'Unknown'}</dd>
                                            </div>
                                            <div>
                                                <dt>Cell handle</dt>
                                                <dd>{selectedOutput.cellHandle}</dd>
                                            </div>
                                            {selectedOutput.identity.cellId && (
                                                <div>
                                                    <dt>Cell ID</dt>
                                                    <dd>{selectedOutput.identity.cellId}</dd>
                                                </div>
                                            )}
                                            <div>
                                                <dt>Output ID</dt>
                                                <dd>{selectedOutput.outputId}</dd>
                                            </div>
                                        </dl>
                                    </details>
                                </article>
                            )}
                        </>
                    )}
                </section>
            )}

            {tab === 'pins' && (
                <section
                    id="nuke-results-panel-pins"
                    role="tabpanel"
                    aria-labelledby={tabId('pins')}
                    className="nuke-notebook-results-panel"
                >
                    {props.pins.length === 0 ? (
                        <p className="nuke-notebook-empty-state">
                            No pinned results. Use Pin output on a live result or the Pin Output command to freeze a snapshot in memory.
                            Pins never modify or dirty the notebook.
                        </p>
                    ) : (
                        <>
                            {listVisible && (
                                <ResultList
                                    label="Pinned results"
                                    selected={selectedPin.pin.pinId}
                                    onSelect={setSelectedPinId}
                                    rows={props.pins.map(({ pin, projection }) => ({
                                        key: pin.pinId,
                                        projection,
                                        source: pin.label,
                                        stamp: new Date(pin.pinnedAt).toLocaleTimeString(),
                                        detached: pin.detached
                                    }))}
                                />
                            )}
                            {selectedPin && (
                                <article className="nuke-notebook-pin-detail" aria-label={`Pinned result ${selectedPin.pin.label}`}>
                                    <div className="nuke-notebook-card-header">
                                        <h3>
                                            {selectedPin.pin.label}
                                            <span>Frozen snapshot</span>
                                        </h3>
                                        <div className="nuke-notebook-preview-actions">
                                            <ResultAction
                                                label="Go to source cell"
                                                icon="go-to-file"
                                                disabled={selectedPin.pin.detached}
                                                onClick={() => props.onFocusSource(selectedPin.pin.source)}
                                            />
                                            <ResultAction
                                                label="Unpin"
                                                icon="pinned"
                                                onClick={() => props.onUnpin(selectedPin.pin.pinId)}
                                            />
                                            <ResultAction
                                                label="Copy text"
                                                icon="copy"
                                                onClick={() => props.onCopyText({ kind: 'pin', pinId: selectedPin.pin.pinId })}
                                            />
                                        </div>
                                    </div>
                                    {selectedPin.pin.detached && (
                                        <p className="nuke-notebook-status-note" role="note">
                                            Detached: the source cell is no longer present, but the frozen result remains viewable.
                                        </p>
                                    )}
                                    <ProjectionPreview
                                        projection={selectedPin.projection}
                                        identityKey={selectedPinKey}
                                        viewMode={viewModeFor(selectedPinKey)}
                                        onViewModeChange={(mode) => setViewModeFor(selectedPinKey, mode)}
                                        bundle={canonicalBundleFromData(selectedPin.pin.data, selectedPin.pin.mime)}
                                        workspaceTrusted={props.workspaceTrusted}
                                        sceneRegistry={props.sceneRegistry}
                                        sceneOwnerKey={props.sceneOwnerKey}
                                        onExportCsv={props.onExportCsv}
                                        onNotice={props.onNotice}
                                    />
                                    <div className="nuke-notebook-preview-actions">
                                        {selectedPinTable && (
                                            <button
                                                type="button"
                                                className="nuke-notebook-link-button"
                                                onClick={() => props.onExportPin(selectedPin.pin.pinId, 'csv', false)}
                                            >
                                                Export CSV (raw numeric)
                                            </button>
                                        )}
                                        {selectedPinTable && (
                                            <button
                                                type="button"
                                                className="nuke-notebook-link-button"
                                                onClick={() => props.onExportPin(selectedPin.pin.pinId, 'csv', true)}
                                            >
                                                Export CSV (spreadsheet-safe)
                                            </button>
                                        )}
                                        <button
                                            type="button"
                                            className="nuke-notebook-link-button"
                                            onClick={() => props.onExportPin(selectedPin.pin.pinId, 'json')}
                                        >
                                            Export JSON
                                        </button>
                                    </div>
                                    <details className="nuke-result-details">
                                        <summary>Snapshot details</summary>
                                        <PinMetadata pin={selectedPin.pin} />
                                    </details>
                                </article>
                            )}
                        </>
                    )}
                </section>
            )}

            {tab === 'compare' && (
                <section
                    id="nuke-results-panel-compare"
                    role="tabpanel"
                    aria-labelledby={tabId('compare')}
                    className="nuke-notebook-results-panel"
                >
                    <div className="nuke-notebook-compare-mode-switch" role="tablist" aria-label="Compare mode">
                        <button
                            type="button"
                            role="tab"
                            aria-selected={compareMode === 'outputs'}
                            className={`nuke-notebook-tab${compareMode === 'outputs' ? ' active' : ''}`}
                            onClick={() => setCompareMode('outputs')}
                        >
                            Outputs
                        </button>
                        <button
                            type="button"
                            role="tab"
                            aria-selected={compareMode === 'reference'}
                            className={`nuke-notebook-tab${compareMode === 'reference' ? ' active' : ''}`}
                            onClick={() => setCompareMode('reference')}
                        >
                            Reference
                        </button>
                    </div>
                    {compareMode === 'reference' ? (
                        <div className="nuke-notebook-reference-panel" role="region" aria-label="Reference comparison">
                            <ReferencePanel
                                onExpand={props.onExpandReference}
                                controller={referenceController}
                                snapshot={referenceSnapshot}
                                calculationOptions={referenceCalculationOptions}
                                host={props.referenceHost}
                                onNotice={props.onNotice}
                            />
                        </div>
                    ) : props.compareItems.length < 2 ? (
                        <p className="nuke-notebook-empty-state">
                            Compare needs at least two pins or current outputs. Pin or display another result first.
                        </p>
                    ) : (
                        <>
                            <div className="nuke-notebook-compare-pickers">
                                <label>
                                    <span>Baseline</span>
                                    <select
                                        aria-label="Baseline result"
                                        value={baselineKey}
                                        onChange={(event) => setBaselineKey(event.target.value)}
                                    >
                                        {props.compareItems.map((item) => (
                                            <option key={item.key} value={item.key}>
                                                {item.ref.kind === 'pin' ? 'Pin' : 'Output'}:{' '}
                                                {compareOptionLabels.get(item.key) ?? item.label} ·{' '}
                                                {compareItemProjectionLabel(item.projection)}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                                <label>
                                    <span>Latest</span>
                                    <select
                                        aria-label="Latest result"
                                        value={latestKey}
                                        onChange={(event) => setLatestKey(event.target.value)}
                                    >
                                        {props.compareItems.map((item) => (
                                            <option key={item.key} value={item.key}>
                                                {item.ref.kind === 'pin' ? 'Pin' : 'Output'}:{' '}
                                                {compareOptionLabels.get(item.key) ?? item.label} ·{' '}
                                                {compareItemProjectionLabel(item.projection)}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                                <button type="button" className="nuke-notebook-primary-button" onClick={runCompare}>
                                    Compare selected
                                </button>
                            </div>
                            {baselineItem?.projection?.kind === 'table' && (
                                <div className="nuke-notebook-table-mapping" aria-label="Baseline table column mapping">
                                    <span>Baseline x column</span>
                                    <select
                                        aria-label="Baseline x column"
                                        value={baselineMapping.x}
                                        onChange={(event) => setMappingValue(baselineKey, 'x', event.target.value)}
                                    >
                                        <option value="">Choose x column</option>
                                        {baselineItem.projection.table.columns.map((column) => (
                                            <option key={tableColumnKey(column)} value={tableColumnKey(column)}>
                                                {column.name}
                                            </option>
                                        ))}
                                    </select>
                                    <span>Baseline y column</span>
                                    <select
                                        aria-label="Baseline y column"
                                        value={baselineMapping.y}
                                        onChange={(event) => setMappingValue(baselineKey, 'y', event.target.value)}
                                    >
                                        <option value="">Choose y column</option>
                                        {baselineItem.projection.table.columns.map((column) => (
                                            <option key={tableColumnKey(column)} value={tableColumnKey(column)}>
                                                {column.name}
                                            </option>
                                        ))}
                                    </select>
                                </div>
                            )}
                            {latestItem?.projection?.kind === 'table' && (
                                <div className="nuke-notebook-table-mapping" aria-label="Latest table column mapping">
                                    <span>Latest x column</span>
                                    <select
                                        aria-label="Latest x column"
                                        value={latestMapping.x}
                                        onChange={(event) => setMappingValue(latestKey, 'x', event.target.value)}
                                    >
                                        <option value="">Choose x column</option>
                                        {latestItem.projection.table.columns.map((column) => (
                                            <option key={tableColumnKey(column)} value={tableColumnKey(column)}>
                                                {column.name}
                                            </option>
                                        ))}
                                    </select>
                                    <span>Latest y column</span>
                                    <select
                                        aria-label="Latest y column"
                                        value={latestMapping.y}
                                        onChange={(event) => setMappingValue(latestKey, 'y', event.target.value)}
                                    >
                                        <option value="">Choose y column</option>
                                        {latestItem.projection.table.columns.map((column) => (
                                            <option key={tableColumnKey(column)} value={tableColumnKey(column)}>
                                                {column.name}
                                            </option>
                                        ))}
                                    </select>
                                </div>
                            )}
                            <p className="nuke-notebook-comparison-stale" role="status" aria-live="polite" aria-atomic="true">
                                {comparison && selectionChanged ? 'Selection changed. Compare selected to update.' : null}
                            </p>
                            {comparison && (
                                <div className="nuke-notebook-comparison" aria-label="Comparison result">
                                    {appliedPairLabel && <p className="nuke-notebook-comparison-applied">{appliedPairLabel}</p>}
                                    {comparison.result.compatible ? (
                                        <>
                                            <p className="nuke-notebook-comparison-note" role="note">
                                                Descriptive overlay only. No statistical significance is inferred; no units are converted
                                                and no grids are resampled.
                                            </p>
                                            {comparisonSeriesInfo.length > 0 && (
                                                <ul className="nuke-notebook-comparison-series" aria-label="Compared series">
                                                    {comparisonSeriesInfo.map((series, index) => (
                                                        <li key={index}>
                                                            {series.label}: {series.x.length} samples
                                                            {series.sampled ? ' · preview sampled' : ''}
                                                            {series.shortened ? ' · data shortened' : ''}
                                                            {series.units ? ` · ${series.units}` : ''}
                                                        </li>
                                                    ))}
                                                </ul>
                                            )}
                                            <div className="nuke-notebook-difference-toggle" role="group" aria-label="Difference display">
                                                <button
                                                    type="button"
                                                    className={`nuke-notebook-tab${differenceMode === 'signed' ? ' active' : ''}`}
                                                    aria-pressed={differenceMode === 'signed'}
                                                    onClick={() => setDifferenceMode('signed')}
                                                >
                                                    Signed difference
                                                </button>
                                                <button
                                                    type="button"
                                                    className={`nuke-notebook-tab${differenceMode === 'relative' ? ' active' : ''}`}
                                                    aria-pressed={differenceMode === 'relative'}
                                                    onClick={() => setDifferenceMode('relative')}
                                                >
                                                    Relative difference
                                                </button>
                                            </div>
                                            {overlayChart && (
                                                <div className="nuke-notebook-comparison-chart">
                                                    <h3>Overlay (line styles distinguish baseline and latest)</h3>
                                                    <NotebookChartSvg
                                                        chart={overlayChart}
                                                        hideTitle
                                                        exportTitle={formatComparisonChartExportTitle(
                                                            'Overlay comparison',
                                                            comparison.result.baseline.label,
                                                            comparison.result.latest.label
                                                        )}
                                                        onNotice={props.onNotice}
                                                    />
                                                </div>
                                            )}
                                            {differenceChart && (
                                                <div className="nuke-notebook-comparison-chart">
                                                    <h3>
                                                        {differenceMode === 'signed'
                                                            ? 'Signed difference (latest - baseline)'
                                                            : 'Relative difference (latest - baseline) / |baseline|'}
                                                    </h3>
                                                    <NotebookChartSvg
                                                        chart={differenceChart}
                                                        hideTitle
                                                        hideLegend
                                                        exportTitle={formatComparisonChartExportTitle(
                                                            differenceMode === 'signed' ? 'Signed difference' : 'Relative difference',
                                                            comparison.result.baseline.label,
                                                            comparison.result.latest.label
                                                        )}
                                                        onNotice={props.onNotice}
                                                    />
                                                    {differenceMode === 'relative' && (
                                                        <p className="nuke-notebook-status-note">
                                                            Relative denominator: absolute baseline value. Zero and non-finite baselines are
                                                            masked.
                                                        </p>
                                                    )}
                                                    {activeMasked.length > 0 && (
                                                        <div className="nuke-notebook-masked-list" role="status">
                                                            <span>Masked entries:</span>
                                                            <ul>
                                                                {activeMasked.slice(0, 8).map((entry) => (
                                                                    <li key={`${entry.index}-${entry.reason}`}>
                                                                        Sample {entry.index + 1}: {entry.reason}
                                                                    </li>
                                                                ))}
                                                            </ul>
                                                            {activeMasked.length > 8 && (
                                                                <span>and {activeMasked.length - 8} more masked entries.</span>
                                                            )}
                                                        </div>
                                                    )}
                                                </div>
                                            )}
                                            {alignedTable && (
                                                <details className="nuke-notebook-aligned-details">
                                                    <summary>Show aligned comparison data ({alignedTable.totalRows} samples)</summary>
                                                    <NotebookTableView
                                                        table={alignedTable}
                                                        identityKey="comparison-aligned"
                                                        caption="Aligned comparison data"
                                                        leadingColumnKey={differenceMode}
                                                        onNotice={props.onNotice}
                                                    />
                                                </details>
                                            )}
                                        </>
                                    ) : (
                                        <>
                                            <div className="nuke-notebook-incompatible" role="alert">
                                                <h3>Not directly comparable</h3>
                                                <ul>
                                                    {comparison.result.reasons.map((reason) => (
                                                        <li key={reason}>{reason}</li>
                                                    ))}
                                                </ul>
                                                <p>
                                                    Results are shown side by side without conversion, interpolation or significance claims.
                                                </p>
                                            </div>
                                            <div className="nuke-notebook-side-by-side">
                                                {[
                                                    { side: comparison.result.baseline, key: 'compare-baseline' },
                                                    { side: comparison.result.latest, key: 'compare-latest' }
                                                ].map(({ side, key }) => (
                                                    <article key={key} className="nuke-notebook-side-card">
                                                        <h3>
                                                            {key === 'compare-baseline' ? 'Baseline' : 'Latest'} · {side.label}
                                                        </h3>
                                                        <p className="nuke-notebook-side-mime">{side.seriesReason}</p>
                                                        <ProjectionPreview
                                                            projection={side.projection}
                                                            identityKey={`${key}:${side.label}`}
                                                            viewMode={viewModeFor(key)}
                                                            onViewModeChange={(mode) => setViewModeFor(key, mode)}
                                                            bundle={side.bundle}
                                                            workspaceTrusted={props.workspaceTrusted}
                                                            sceneRegistry={props.sceneRegistry}
                                                            sceneOwnerKey={props.sceneOwnerKey}
                                                            onExportCsv={props.onExportCsv}
                                                            onNotice={props.onNotice}
                                                        />
                                                    </article>
                                                ))}
                                            </div>
                                        </>
                                    )}
                                </div>
                            )}
                            {!comparison && (
                                <p className="nuke-notebook-empty-state">
                                    Choose baseline and latest results, pick table columns explicitly when needed, then select Compare
                                    selected.
                                </p>
                            )}
                        </>
                    )}
                </section>
            )}
        </div>
    );
}

@injectable()
export class NotebookResultsWidget extends ReactWidget {
    static readonly ID = NOTEBOOK_RESULTS_WIDGET_ID;
    static readonly LABEL = NOTEBOOK_RESULTS_WIDGET_LABEL;

    @inject(NotebookResultsService)
    protected readonly resultsService: NotebookResultsService;

    @inject(ApplicationShell)
    protected readonly shell: ApplicationShell;

    @inject(WorkspaceTrustService)
    protected readonly trustService: WorkspaceTrustService;

    @inject(WorkspaceService)
    @optional()
    protected readonly workspaceService?: WorkspaceService;

    @inject(FileDialogService)
    protected readonly fileDialogService: FileDialogService;

    @inject(FileService)
    protected readonly fileService: FileService;

    @inject(MessageService)
    protected readonly messageService: MessageService;

    @inject(NotebookSessionService)
    @optional()
    protected readonly sessionService?: NotebookSessionService;

    @inject(NukeNotebookSceneRegistry)
    @optional()
    protected readonly sceneRegistry?: NukeNotebookSceneRegistry;

    protected activeModel?: NotebookEditorWidget['model'];
    protected activeEditor?: NotebookEditorWidget;
    protected lastNotebookEditor?: NotebookEditorWidget;
    protected outputs: NotebookOutputRecord[] = [];
    protected workspaceTrusted = false;
    protected readonly modelDisposables = new DisposableCollection();
    protected readonly cellDisposables = new DisposableCollection();
    protected cellHandlesSignature = '';
    protected focusedOutputKey?: string;
    protected focusToken = 0;
    protected modeRequest?: ResultsModeRequest;
    protected modeRequestToken = 0;
    protected workspaceEpoch = 0;
    protected referenceController?: ReferenceSessionController;
    protected readonly pinProjectionCache = new Map<string, { pin: PinnedResult; trusted: boolean; projection: ResultOutputProjection }>();

    constructor() {
        super();
        this.scrollOptions = undefined;
        this.id = NotebookResultsWidget.ID;
        this.title.label = NotebookResultsWidget.LABEL;
        this.title.closable = true;
        this.title.iconClass = 'codicon codicon-nuke-notebook-results';
        this.addClass('nuke-notebook-results-widget');
    }

    @postConstruct()
    protected init(): void {
        this.toDispose.push(this.resultsService.onDidChange(() => this.handleExternalChange()));
        this.toDispose.push(this.resultsService.onDidChangeComparison(() => this.update()));
        if (this.sessionService?.onDidChangeLiveWidgets) {
            this.toDispose.push(this.sessionService.onDidChangeLiveWidgets(() => this.update()));
        }
        this.toDispose.push(
            this.resultsService.onDidRequestOutputFocus((identity) => {
                this.focusedOutputKey = `output:${identity.documentKey}:${identity.cellHandle}:${identity.outputId}`;
                this.focusToken += 1;
                this.refreshFromActiveNotebook();
                this.update();
            })
        );
        if (this.trustService?.onDidChangeWorkspaceTrust) {
            this.toDispose.push(
                this.trustService.onDidChangeWorkspaceTrust((trusted) => {
                    this.workspaceTrusted = trusted;
                    if (!trusted) {
                        this.referenceController?.invalidateTrust();
                    }
                    this.refreshFromActiveNotebook();
                    this.update();
                })
            );
        }
        if (typeof this.workspaceService?.onWorkspaceChanged === 'function') {
            this.toDispose.push(
                this.workspaceService.onWorkspaceChanged(() => {
                    this.workspaceEpoch += 1;
                    this.referenceController?.resetWorkspace();
                    this.refreshFromActiveNotebook();
                    this.update();
                })
            );
        }
        if (this.shell?.onDidChangeCurrentWidget) {
            this.toDispose.push(
                this.shell.onDidChangeCurrentWidget(() => {
                    this.refreshFromActiveNotebook();
                    this.update();
                })
            );
        }
        const currentTrust = this.trustService?.currentWorkspaceTrust;
        if (typeof currentTrust === 'boolean') {
            this.workspaceTrusted = currentTrust;
        } else {
            void this.resolveTrust();
        }
        this.refreshFromActiveNotebook();
        // Render the React root on first open; the dock may be shown before any
        // results-service event fires.
        this.update();
    }

    protected async resolveTrust(): Promise<void> {
        try {
            const trusted = (await this.trustService?.getWorkspaceTrust?.()) === true;
            if (trusted !== this.workspaceTrusted) {
                this.workspaceTrusted = trusted;
                if (!trusted) {
                    this.referenceController?.invalidateTrust();
                }
                this.refreshFromActiveNotebook();
                this.update();
            }
        } catch {
            // keep false
        }
    }

    /** Widget-owned Reference controller so trust/workspace events invalidate synchronously before render. */
    protected getReferenceController(): ReferenceSessionController {
        if (!this.referenceController) {
            this.referenceController = new ReferenceSessionController({
                isWorkspaceTrusted: () => this.workspaceTrusted === true,
                workspaceId: () => `workspace-${this.workspaceEpoch}`,
                resolveCalculation: (selected, mapping) => this.resolveReferenceCalculation(selected, mapping),
                onNotice: (message, kind) => this.notice(message, kind)
            });
        }
        return this.referenceController;
    }

    protected referenceHost(): 'browser' | 'electron' {
        try {
            return typeof navigator !== 'undefined' && /Electron/i.test(navigator.userAgent) ? 'electron' : 'browser';
        } catch {
            return 'browser';
        }
    }

    protected isUsableEditor(editor: NotebookEditorWidget | undefined): editor is NotebookEditorWidget {
        return !!editor && !editor.isDisposed && !!editor.model;
    }

    protected isModelLive(model: NotebookEditorWidget['model'] | undefined): boolean {
        if (!model) {
            return false;
        }
        const service = this.resultsService as unknown as { isModelLive?: (candidate: unknown) => boolean };
        try {
            if (typeof service.isModelLive === 'function') {
                return service.isModelLive(model) === true;
            }
        } catch {
            return false;
        }
        const candidate = model as unknown as { isDisposed?: unknown; cells?: unknown; uri?: unknown };
        return candidate.isDisposed !== true && Array.isArray(candidate.cells) && !!candidate.uri;
    }

    protected pruneStaleEditorReferences(): void {
        if (this.lastNotebookEditor && !this.isUsableEditor(this.lastNotebookEditor)) {
            this.lastNotebookEditor = undefined;
        }
        if (this.activeEditor && !this.isUsableEditor(this.activeEditor)) {
            this.activeEditor = undefined;
        }
    }

    protected handleExternalChange(): void {
        if (this.isDisposed) {
            return;
        }
        this.refreshFromActiveNotebook();
        this.update();
    }

    protected resolveActiveNotebook(): { model?: NotebookEditorWidget['model']; editor?: NotebookEditorWidget } {
        this.pruneStaleEditorReferences();
        const selected = resolveSelectedNotebookWidget(this.shell as Parameters<typeof resolveSelectedNotebookWidget>[0]);
        if (selected instanceof NotebookEditorWidget && this.isUsableEditor(selected) && this.isModelLive(selected.model)) {
            const editor = selected;
            this.lastNotebookEditor = editor;
            return { model: editor.model, editor };
        }
        // Retain the dock's displayed notebook only while that model remains live.
        if (this.activeModel && this.isModelLive(this.activeModel)) {
            const retainedEditor =
                this.activeEditor && this.isUsableEditor(this.activeEditor) && this.activeEditor.model === this.activeModel
                    ? this.activeEditor
                    : undefined;
            return { model: this.activeModel, ...(retainedEditor ? { editor: retainedEditor } : {}) };
        }
        if (this.isUsableEditor(this.lastNotebookEditor) && this.isModelLive(this.lastNotebookEditor.model)) {
            return { model: this.lastNotebookEditor.model, editor: this.lastNotebookEditor };
        }
        return {};
    }

    protected refreshFromActiveNotebook(): void {
        if (this.isDisposed) {
            return;
        }
        const { model, editor } = this.resolveActiveNotebook();
        if (model !== this.activeModel) {
            this.modelDisposables.dispose();
            this.cellDisposables.dispose();
            this.cellHandlesSignature = '';
            this.activeModel = model;
            this.activeEditor = editor;
            if (model) {
                this.attachModelListeners(model);
            }
        } else if (editor && editor !== this.activeEditor) {
            this.activeEditor = editor;
        } else if (!model) {
            this.activeEditor = undefined;
        }
        if (this.activeModel && this.isModelLive(this.activeModel)) {
            this.outputs = this.resultsService.listOutputs(this.activeModel as any, { workspaceTrusted: this.workspaceTrusted });
            this.attachCellListeners(this.activeModel);
        } else {
            this.outputs = [];
        }
    }

    protected attachModelListeners(model: NotebookEditorWidget['model']): void {
        if (!model) {
            return;
        }
        try {
            if (typeof model.onDidChangeContent === 'function') {
                this.modelDisposables.push(model.onDidChangeContent(() => this.handleExternalChange()));
            }
            if (typeof model.onContentChanged === 'function') {
                this.modelDisposables.push(model.onContentChanged(() => this.handleExternalChange()));
            }
            if (typeof model.onDidDispose === 'function') {
                this.modelDisposables.push(
                    model.onDidDispose(() => {
                        this.modelDisposables.dispose();
                        this.cellDisposables.dispose();
                        this.cellHandlesSignature = '';
                        if (this.activeModel === model) {
                            this.activeModel = undefined;
                        }
                        if (this.activeEditor && (this.activeEditor.model === model || this.activeEditor.isDisposed)) {
                            this.activeEditor = undefined;
                        }
                        if (this.lastNotebookEditor && (this.lastNotebookEditor.model === model || this.lastNotebookEditor.isDisposed)) {
                            this.lastNotebookEditor = undefined;
                        }
                        this.outputs = [];
                        this.focusedOutputKey = undefined;
                        if (!this.isDisposed) {
                            this.update();
                        }
                    })
                );
            }
        } catch {
            // model may be disposing
        }
    }

    protected attachCellListeners(model: NonNullable<NotebookEditorWidget['model']>): void {
        const cells = Array.isArray(model.cells) ? model.cells : [];
        const signature = cells.map((cell) => cell.handle).join(',');
        if (signature === this.cellHandlesSignature) {
            return;
        }
        this.cellDisposables.dispose();
        this.cellHandlesSignature = signature;
        for (const cell of cells) {
            const candidate = cell as unknown as {
                onDidChangeOutputs?: (listener: () => void) => { dispose(): void };
                onDidChangeOutputItems?: (listener: () => void) => { dispose(): void };
            };
            try {
                if (typeof candidate.onDidChangeOutputs === 'function') {
                    this.cellDisposables.push(candidate.onDidChangeOutputs(() => this.handleExternalChange()));
                }
                if (typeof candidate.onDidChangeOutputItems === 'function') {
                    this.cellDisposables.push(candidate.onDidChangeOutputItems(() => this.handleExternalChange()));
                }
            } catch {
                // cell may be disposing
            }
        }
    }

    /**
     * Select Compare → Reference with a fresh incrementing token so repeated
     * invocations re-trigger the mode even when already visible. No notebook,
     * output or pin is fabricated; trust/session gating lives in the panel.
     */
    requestReferenceComparison(): boolean {
        if (this.isDisposed) {
            return false;
        }
        this.modeRequestToken += 1;
        this.modeRequest = Object.freeze({ mode: 'reference' as const, token: this.modeRequestToken });
        this.update();
        return !this.isDisposed;
    }

    /** Select Compare → Outputs for a new ordinary comparison request. */
    requestOutputComparisonFocus(): boolean {
        if (this.isDisposed) {
            return false;
        }
        this.modeRequestToken += 1;
        this.modeRequest = Object.freeze({ mode: 'outputs' as const, token: this.modeRequestToken });
        this.update();
        return !this.isDisposed;
    }

    private analysis?: ReferenceAnalysisWidget;

    private async openAnalysis(): Promise<void> {
        const controller = this.referenceController;
        if (!controller?.getSnapshot().session.applied || this.isDisposed) {
            return;
        }
        let widget = this.analysis;
        try {
            if (!widget || widget.isDisposed) {
                widget = new ReferenceAnalysisWidget(
                    controller,
                    (message, kind) => this.notice(message, kind),
                    () => {
                        widget?.dispose();
                        this.requestReferenceComparison();
                        void this.shell.activateWidget(this.id).then(() => {
                            this.node.querySelector<HTMLElement>('.nuke-reference-expand')?.focus();
                        });
                    }
                );
                this.analysis = widget;
                widget.disposed.connect(() => {
                    if (this.analysis === widget) {
                        this.analysis = undefined;
                    }
                });
                await this.shell.addWidget(widget, { area: 'main' });
            }
            if (!widget.isDisposed && !this.isDisposed) {
                const area = this.shell.getAreaFor(this);
                const activation = this.shell.activateWidget(widget.id);
                if (this.isVisible && (area === 'right' || area === 'left' || area === 'bottom')) {
                    await this.shell.collapsePanel(area);
                }
                await activation;
            }
        } catch {
            widget?.dispose();
            this.notice('Could not open the analysis tab. The comparison is still available in Results.', 'warning');
        }
    }

    override dispose(): void {
        this.analysis?.dispose();
        this.modeRequest = undefined;
        this.referenceController?.dispose();
        this.referenceController = undefined;
        this.modelDisposables.dispose();
        this.cellDisposables.dispose();
        this.cellHandlesSignature = '';
        this.activeModel = undefined;
        this.activeEditor = undefined;
        this.lastNotebookEditor = undefined;
        this.outputs = [];
        this.focusedOutputKey = undefined;
        this.pinProjectionCache.clear();
        super.dispose();
    }

    protected documentKeyForModel(model: NotebookEditorWidget['model'] | undefined): string | undefined {
        if (!model) {
            return undefined;
        }
        try {
            const getDocumentKey = this.resultsService.getDocumentKey;
            return typeof getDocumentKey === 'function' ? getDocumentKey.call(this.resultsService, model as never) : undefined;
        } catch {
            return undefined;
        }
    }

    protected targetDisplayName(model: NotebookEditorWidget['model'] | undefined = this.activeModel): string | undefined {
        if (!model || !this.sessionService) {
            return undefined;
        }
        try {
            return this.sessionService.getSessionState?.(model.uri)?.target?.displayName;
        } catch {
            return undefined;
        }
    }

    protected notice(message: string, kind: 'info' | 'warning'): void {
        if (kind === 'warning') {
            void this.messageService?.warn?.(message);
        } else {
            void this.messageService?.info?.(message);
        }
    }

    protected pinOutput(output: NotebookOutputRecord): void {
        const model = this.activeModel && this.documentKeyForModel(this.activeModel) === output.documentKey ? this.activeModel : undefined;
        const targetDisplayName = this.targetDisplayName(model);
        const result = this.resultsService.pinOutput(output, targetDisplayName ? { targetDisplayName } : {}, {
            workspaceTrusted: this.workspaceTrusted
        });
        if (!result.ok) {
            this.notice(result.message, 'warning');
        } else {
            this.notice(`Pinned ${describeOutputForNotice(output)} in memory. The notebook was not modified.`, 'info');
        }
    }

    protected unpinOutput(pinId: string): void {
        const pin = this.resultsService.getPin(pinId);
        if (!pin) {
            this.notice('The selected pin is no longer available.', 'warning');
            return;
        }
        let description = 'pinned result';
        try {
            description = describePinForNotice(pin, this.resultsService.projectPin(pin));
        } catch {
            description = describePinForNotice(pin);
        }
        if (this.resultsService.unpinOutput(pinId)) {
            this.pinProjectionCache.delete(pinId);
            this.notice(`Unpinned ${description}. The notebook was not modified.`, 'info');
        } else {
            this.notice('The selected pin is no longer available.', 'warning');
        }
    }

    protected async copyText(ref: ResultItemRef): Promise<void> {
        if (ref.kind === 'pin') {
            if (!this.resultsService.getPin(ref.pinId)) {
                this.notice('The selected pin is no longer available.', 'warning');
                return;
            }
        } else {
            const resolveComparable = this.resultsService.resolveComparableItem;
            const resolved =
                typeof resolveComparable === 'function'
                    ? resolveComparable.call(this.resultsService, ref)
                    : this.resultsService.getCopyTextForRef(ref);
            if (!resolved) {
                this.notice('This output changed. Choose it again.', 'warning');
                return;
            }
        }
        const copy = this.resultsService.getCopyTextForRef(ref);
        if (!copy) {
            this.notice('This result has no safe plain-text preview to copy.', 'warning');
            return;
        }
        if (await writeClipboardText(copy.text)) {
            this.notice(
                copy.truncated
                    ? `Copied safe text preview for ${copy.mime} (shortened to the display limit).`
                    : `Copied output text (${copy.mime}) to the clipboard.`,
                'info'
            );
        } else {
            this.notice('The clipboard is unavailable; no text was copied.', 'warning');
        }
    }

    protected focusSourceCell(source: PinnedResult['source']): void {
        const selected = resolveSelectedNotebookWidget(this.shell as Parameters<typeof resolveSelectedNotebookWidget>[0]);
        const candidates: Array<NotebookEditorWidget | undefined> = [
            selected && selected instanceof NotebookEditorWidget ? selected : undefined,
            this.activeEditor,
            this.lastNotebookEditor
        ];
        const visited = new Set<NotebookEditorWidget>();
        for (const editor of candidates) {
            if (!editor || visited.has(editor)) {
                continue;
            }
            visited.add(editor);
            const model = editor.model;
            if (!this.isUsableEditor(editor) || !model || !this.isModelLive(model)) {
                continue;
            }
            const documentKey = this.documentKeyForModel(model);
            if (documentKey !== source.documentKey) {
                continue;
            }
            const handleMatches = model.cells.filter((candidate) => candidate.handle === source.cellHandle);
            const cell =
                source.cellId !== undefined
                    ? handleMatches.find((candidate) => extractCellId(candidate as never) === source.cellId)
                    : handleMatches[0];
            if (!cell) {
                this.notice(
                    handleMatches.length > 0
                        ? 'The source cell changed in this notebook.'
                        : 'The source cell is no longer present in this notebook.',
                    'warning'
                );
                return;
            }
            void this.shell.activateWidget(editor.id);
            try {
                editor.viewModel?.setSelectedCell?.(cell, true);
            } catch {
                // focus best effort
            }
            return;
        }
        this.notice('Open the source notebook to jump to this result.', 'warning');
    }

    protected async saveTextFile(title: string, inputValue: string, filters: Record<string, string[]>, content: string): Promise<void> {
        let target: URI | undefined;
        try {
            target = await this.fileDialogService.showSaveDialog({ title, inputValue, filters });
        } catch {
            this.notice('The export destination could not be selected.', 'warning');
            return;
        }
        if (!target) {
            return;
        }
        try {
            const fileService = this.fileService as unknown as {
                writeFile?: (uri: URI, buffer: BinaryBuffer) => Promise<unknown>;
                write?: (uri: URI, value: string) => Promise<unknown>;
            };
            if (typeof fileService.writeFile === 'function') {
                await fileService.writeFile(target, BinaryBuffer.fromString(content));
            } else if (typeof fileService.write === 'function') {
                await fileService.write(target, content);
            } else {
                throw new Error('file service unavailable');
            }
            this.notice(`Saved ${target.path?.base ?? 'export'}.`, 'info');
        } catch {
            this.notice('The export could not be saved.', 'warning');
        }
    }

    protected exportCsv(
        rows: readonly Record<string, unknown>[],
        columns: readonly TableColumn[],
        options: { spreadsheetSafe: boolean }
    ): void {
        const content = serializeTableCsv(
            rows,
            columns.map((column) => ({ key: column.name, label: column.name })),
            { spreadsheetSafe: options.spreadsheetSafe }
        );
        const base = this.activeModel?.uri.path.base?.replace(/\.ipynb$/i, '') ?? 'notebook';
        const suffix = options.spreadsheetSafe ? 'spreadsheet-safe' : 'raw';
        void this.saveTextFile('Export Notebook Table CSV', `${base}-table-${suffix}.csv`, { CSV: ['csv'] }, content);
    }

    protected exportPin(pinId: string, format: 'json' | 'csv', spreadsheetSafe = true): void {
        const pin = this.resultsService.getPin(pinId);
        if (!pin) {
            this.notice('The selected pin is no longer available.', 'warning');
            return;
        }
        const projection = this.resultsService.projectPin(pin, { workspaceTrusted: this.workspaceTrusted });
        const base = pin.label.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'notebook-pin';
        if (format === 'json') {
            const content = serializePinJson(pin, projection);
            void this.saveTextFile('Export Pinned Result JSON', `${base}.json`, { JSON: ['json'] }, content);
            return;
        }
        const content = buildPinCsv({ pin, projection }, { spreadsheetSafe });
        if (content === undefined) {
            this.notice('CSV export is not available for this pinned result.', 'warning');
            return;
        }
        void this.saveTextFile(
            'Export Pinned Result CSV',
            `${base}-${spreadsheetSafe ? 'spreadsheet-safe' : 'raw'}.csv`,
            { CSV: ['csv'] },
            content
        );
    }

    protected pinViews(): PinnedPinView[] {
        const pins = this.resultsService.listPins();
        const seen = new Set<string>();
        const views: PinnedPinView[] = [];
        for (const pin of pins) {
            seen.add(pin.pinId);
            let cached = this.pinProjectionCache.get(pin.pinId);
            if (!cached || cached.pin !== pin || cached.trusted !== this.workspaceTrusted) {
                const projection = this.resultsService.projectPin(pin, { workspaceTrusted: this.workspaceTrusted });
                cached = { pin, trusted: this.workspaceTrusted, projection };
                this.pinProjectionCache.set(pin.pinId, cached);
            }
            views.push({ pin, projection: cached.projection });
        }
        for (const pinId of [...this.pinProjectionCache.keys()]) {
            if (!seen.has(pinId)) {
                this.pinProjectionCache.delete(pinId);
            }
        }
        return views;
    }

    /**
     * Reference calculation options come only from visible pins plus live
     * outputs of the still-selected main notebook. With no selected notebook,
     * only CSV and frozen pins are offered; no active-document fallback.
     */
    protected referenceCalculationOptions(pins: readonly PinnedPinView[]): ReferenceCalculationOption[] {
        const options: ReferenceCalculationOption[] = [];
        for (const { pin, projection } of pins) {
            options.push({
                ref: { kind: 'pin', pinId: pin.pinId },
                label: pin.label,
                kind: 'pin',
                projection,
                ...(pin.runLabel ? { runLabel: pin.runLabel } : {}),
                ...(pin.sourceCellLabel ? { sourceCellLabel: pin.sourceCellLabel } : {})
            });
        }
        const selected = resolveSelectedNotebookWidget(this.shell as Parameters<typeof resolveSelectedNotebookWidget>[0]);
        const selectedModel =
            selected instanceof NotebookEditorWidget && this.isUsableEditor(selected) && this.isModelLive(selected.model)
                ? selected.model
                : undefined;
        if (selectedModel && selectedModel === this.activeModel) {
            for (const output of this.outputsForDisplay()) {
                const runLabel = resultRunLabel(output);
                options.push({
                    ref: {
                        kind: 'output',
                        documentKey: output.documentKey,
                        cellHandle: output.cellHandle,
                        outputId: output.outputId,
                        identity: output.identity
                    },
                    label: `${output.sourceLabel ? `${output.sourceLabel} · ` : ''}${outputLocation(output)} · ${runLabel}`,
                    kind: 'output',
                    projection: output.projection,
                    runLabel,
                    sourceCellLabel: output.cellLabel
                });
            }
        }
        return options;
    }

    protected resolveReferenceCalculation: ResolveCalculation = (selected, mapping) => {
        if (selected.kind === 'output') {
            const selectedWidget = resolveSelectedNotebookWidget(this.shell as Parameters<typeof resolveSelectedNotebookWidget>[0]);
            const selectedModel =
                selectedWidget instanceof NotebookEditorWidget &&
                this.isUsableEditor(selectedWidget) &&
                this.isModelLive(selectedWidget.model)
                    ? selectedWidget.model
                    : undefined;
            if (!selectedModel) {
                return {
                    ok: false,
                    issues: [
                        {
                            code: 'notebook-not-selected',
                            role: 'calculation',
                            message: 'Select the source notebook in the main area again, or choose another calculation source.'
                        }
                    ],
                    omitted: 0
                };
            }
            const documentKey = this.documentKeyForModel(selectedModel);
            if (documentKey !== selected.documentKey || documentKey !== selected.identity.documentKey) {
                return {
                    ok: false,
                    issues: [
                        {
                            code: 'stale-output',
                            role: 'calculation',
                            message:
                                'The selected notebook changed or this output belongs to another notebook. Choose the calculation source again.'
                        }
                    ],
                    omitted: 0
                };
            }
        }
        return this.resultsService.resolveReferenceCalculation(selected, mapping, { workspaceTrusted: this.workspaceTrusted });
    };

    protected compareItems(pins: readonly PinnedPinView[]): CompareItemView[] {
        const items: CompareItemView[] = [];
        for (const { pin } of pins) {
            const ref: ResultItemRef = { kind: 'pin', pinId: pin.pinId };
            items.push({
                key: resultRefKey(ref),
                ref,
                label: pin.label,
                ...(pin.runLabel ? { runLabel: pin.runLabel } : {}),
                ...(pin.sourceCellLabel ? { sourceCellLabel: pin.sourceCellLabel } : {}),
                mime: pin.mime,
                projection: this.resultsService.projectRef(ref, { workspaceTrusted: this.workspaceTrusted })
            });
        }
        for (const output of this.outputs) {
            const ref: ResultItemRef = {
                kind: 'output',
                documentKey: output.documentKey,
                cellHandle: output.cellHandle,
                outputId: output.outputId,
                identity: output.identity
            };
            items.push({
                key: resultRefKey(ref),
                ref,
                label: outputLocation(output) + ' · ' + resultRunLabel(output),
                mime: output.primaryMime,
                projection: output.projection
            });
        }
        return items;
    }

    /**
     * Results dock is a passive mirror: display current live widget values as
     * read-only summaries without offering controls or mutating saved outputs.
     */
    protected outputsForDisplay(): readonly NotebookOutputRecord[] {
        const model = this.activeModel;
        const sessionService = this.sessionService;
        if (!model || !sessionService || typeof sessionService.getLiveWidgetState !== 'function') {
            return this.outputs;
        }
        const live = sessionService.getLiveWidgetState(model.uri);
        if (!live.trusted || live.models.length === 0) {
            return this.outputs;
        }
        return mirrorLiveWidgetOutputs(this.outputs, live.models);
    }

    protected render(): React.ReactNode {
        if (!this.workspaceTrusted) {
            // Trust may resolve after the first render; the service still fails rich projections closed.
            const currentTrust = this.trustService?.currentWorkspaceTrust;
            if (typeof currentTrust === 'boolean') {
                this.workspaceTrusted = currentTrust;
            }
        }
        const pins = this.pinViews();
        const compareItems = this.compareItems(pins);
        const activeLabel = this.activeModel?.uri?.path?.base;
        return (
            <NotebookResultsPanel
                {...(activeLabel ? { activeNotebookLabel: activeLabel } : {})}
                {...(this.focusedOutputKey ? { focusedOutputKey: this.focusedOutputKey, focusToken: this.focusToken } : {})}
                {...(this.modeRequest ? { modeRequest: this.modeRequest } : {})}
                referenceCalculationOptions={this.referenceCalculationOptions(pins)}
                referenceController={this.getReferenceController()}
                onExpandReference={() => void this.openAnalysis()}
                referenceHost={this.referenceHost()}
                outputs={this.outputsForDisplay()}
                pins={pins}
                compareItems={compareItems}
                {...(this.resultsService.getCurrentComparison() ? { comparison: this.resultsService.getCurrentComparison() } : {})}
                workspaceTrusted={this.workspaceTrusted}
                sceneRegistry={this.sceneRegistry}
                sceneOwnerKey={this.documentKeyForModel(this.activeModel) ?? this.resultsService.getActiveDocumentKey() ?? 'results'}
                onPinOutput={(output) => this.pinOutput(output)}
                onUnpin={(pinId) => this.unpinOutput(pinId)}
                onCopyText={(ref) => void this.copyText(ref)}
                onFocusSource={(source) => this.focusSourceCell(source)}
                onExportPin={(pinId, format, spreadsheetSafe) => this.exportPin(pinId, format, spreadsheetSafe)}
                onExportCsv={(rows, columns, options) => this.exportCsv(rows, columns, options)}
                onCompare={(baseline, latest, options) => {
                    const result = this.resultsService.compareRefs(baseline, latest, options ?? {});
                    if (!result.ok) {
                        this.notice(result.message, 'warning');
                        return false;
                    }
                    return true;
                }}
                onNotice={(message, kind) => this.notice(message, kind)}
            />
        );
    }
}

/**
 * View contribution exposing open/toggle navigation for the results dock.
 *
 * `TOGGLE_RESULTS` is registered by `NotebookResultsCommandContribution`, so
 * this contribution intentionally registers no toggle command or menu entries
 * of its own. The coordinator may bind it with `bindViewContribution` when an
 * `AbstractViewContribution` is desired, or bind the WidgetFactory alone.
 */
@injectable()
export class NotebookResultsViewContribution extends AbstractViewContribution<NotebookResultsWidget> {
    constructor() {
        super({
            widgetId: NotebookResultsWidget.ID,
            widgetName: NotebookResultsWidget.LABEL,
            defaultWidgetOptions: { area: 'right' }
        });
    }

    override registerCommands(): void {
        // Command ids are owned by NotebookResultsCommandContribution.
    }

    override registerMenus(): void {
        // No permanent second toolbar or static menu contribution.
    }
}

/** Transient main-area view of the dock's frozen result. No live source selection or persistence. */
class ReferenceAnalysisWidget extends ReactWidget {
    constructor(
        private readonly controller: ReferenceSessionController,
        private readonly notifyResult: (message: string, kind: 'info' | 'warning') => void,
        private readonly returnToDock: () => void
    ) {
        super();
        this.id = 'nuke-notebook-reference-analysis';
        this.title.label = 'Reference analysis';
        this.title.closable = true;
        this.title.iconClass = 'codicon codicon-graph-line';
        this.scrollOptions = undefined;
        this.addClass('nuke-reference-analysis');
        this.node.tabIndex = -1;
        const unsubscribe = controller.subscribe(() => {
            const snapshot = controller.getSnapshot();
            if (!snapshot.trusted || snapshot.disposed || !snapshot.session.applied) {
                this.dispose();
            } else {
                this.update();
            }
        });
        this.toDispose.push({ dispose: unsubscribe });
        this.update();
    }

    protected override onActivateRequest(): void {
        this.node.focus({ preventScroll: true });
    }

    protected render(): React.ReactNode {
        return (
            <>
                <button type="button" className="theia-button secondary" onClick={this.returnToDock}>
                    Back to Results
                </button>
                <AppliedAnalysis controller={this.controller} snapshot={this.controller.getSnapshot()} onNotice={this.notifyResult} />
            </>
        );
    }
}
