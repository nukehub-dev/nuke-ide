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
import { WorkspaceTrustService } from '@theia/workspace/lib/browser/workspace-trust-service';
import { NotebookSessionService } from '../notebook-session-service';
import { serializeTableCsv, tableColumnKey } from './notebook-chart-table';
import type { ParsedChart, ParsedTable, TableColumn } from './notebook-chart-table';
import { NotebookChartPanel, NotebookChartSvg } from './notebook-chart-svg';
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
import { NotebookResultsService, canonicalBundleFromData } from './notebook-results-service';
import { passiveProjectionKey, selectSafeOutputAlternative } from '../../common/notebook-trust-policy';
import type { SafeImageOutputProjection, SafeOutputProjection } from '../../common/notebook-trust-policy';
import type { CanonicalOutputBundle } from './notebook-results-service';
import type { NotebookResultsTab } from './notebook-results-widget-model';
import {
    NOTEBOOK_RESULTS_WIDGET_ID,
    NOTEBOOK_RESULTS_WIDGET_LABEL,
    buildPinCsv,
    describeOutputForNotice,
    describeOutputKind,
    describeOutputRecord,
    describePinForNotice,
    mirrorLiveWidgetOutputs,
    formatAxes,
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
    return projection ? describeOutputKind(projection) : 'No projection';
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
    const label =
        mode === 'signed'
            ? `Signed difference (latest - baseline)${units ? ` [${units}]` : ''}`
            : 'Relative difference (latest - baseline) / |baseline|';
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
        yTitle: mode === 'signed' ? 'Signed difference' : 'Relative difference',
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
                <dt>Source</dt>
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

interface NotebookResultsPanelProps {
    readonly activeNotebookLabel?: string;
    readonly focusedOutputKey?: string;
    readonly focusToken?: number;
    readonly outputs: readonly NotebookOutputRecord[];
    readonly pins: readonly PinnedPinView[];
    readonly compareItems: readonly CompareItemView[];
    readonly comparison?: ResultComparisonRequest;
    readonly workspaceTrusted: boolean;
    readonly sceneRegistry?: NukeNotebookSceneRegistry;
    readonly sceneOwnerKey?: string;
    readonly onPinOutput: (output: NotebookOutputRecord) => void;
    readonly onUnpin: (pinId: string) => void;
    readonly onCopyText: (ref: ResultItemRef) => void;
    readonly onFocusSource: (pin: PinnedResult) => void;
    readonly onExportPin: (pinId: string, format: 'json' | 'csv', spreadsheetSafe?: boolean) => void;
    readonly onExportCsv: (
        rows: readonly Record<string, unknown>[],
        columns: readonly TableColumn[],
        options: { spreadsheetSafe: boolean }
    ) => void | Promise<void>;
    readonly onCompare: (baseline: ResultItemRef, latest: ResultItemRef, options?: ComparisonOptions) => void;
    readonly onNotice: (message: string, kind: 'info' | 'warning') => void;
}

/** Pure-ish presentational results panel used by the dock widget. */
export function NotebookResultsPanel(props: NotebookResultsPanelProps): React.ReactElement {
    const [tab, setTab] = React.useState<NotebookResultsTab>('live');
    const [selectedOutputKey, setSelectedOutputKey] = React.useState('');
    const [selectedPinId, setSelectedPinId] = React.useState('');
    const [displayModes, setDisplayModes] = React.useState<Record<string, 'chart' | 'table'>>({});
    const [differenceMode, setDifferenceMode] = React.useState<'signed' | 'relative'>('signed');
    const [menuOpen, setMenuOpen] = React.useState(false);
    const [baselineKey, setBaselineKey] = React.useState('');
    const [latestKey, setLatestKey] = React.useState('');
    const [baselineX, setBaselineX] = React.useState('');
    const [baselineY, setBaselineY] = React.useState('');
    const [latestX, setLatestX] = React.useState('');
    const [latestY, setLatestY] = React.useState('');
    const menuRef = React.useRef<HTMLDivElement | null>(null);

    const selectedOutput = props.outputs.find((output) => outputIdentityKey(output) === selectedOutputKey) ?? props.outputs[0];
    const selectedPin = props.pins.find((entry) => entry.pin.pinId === selectedPinId) ?? props.pins[0];

    React.useEffect(() => {
        if (!props.focusedOutputKey || !props.outputs.some((output) => outputIdentityKey(output) === props.focusedOutputKey)) {
            return;
        }
        setTab('live');
        setSelectedOutputKey(props.focusedOutputKey);
    }, [props.focusedOutputKey, props.focusToken, props.outputs]);
    const baselineItem = props.compareItems.find((item) => item.key === baselineKey);
    const latestItem = props.compareItems.find((item) => item.key === latestKey);

    React.useEffect(() => {
        if (props.comparison) {
            setTab('compare');
            setBaselineKey(resultRefKey(props.comparison.baseline));
            setLatestKey(resultRefKey(props.comparison.latest));
        }
    }, [props.comparison]);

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

    React.useEffect(() => {
        setBaselineX('');
        setBaselineY('');
        setLatestX('');
        setLatestY('');
    }, [baselineKey, latestKey]);

    const viewModeFor = (key: string): 'chart' | 'table' => displayModes[key] ?? 'chart';
    const setViewModeFor = (key: string, mode: 'chart' | 'table'): void => {
        setDisplayModes((previous) => ({ ...previous, [key]: mode }));
    };

    const selectedOutputRef: ResultItemRef | undefined = selectedOutput
        ? {
              kind: 'output',
              documentKey: selectedOutput.documentKey,
              cellHandle: selectedOutput.cellHandle,
              outputId: selectedOutput.outputId
          }
        : undefined;
    const selectedPinRef: ResultItemRef | undefined = selectedPin ? { kind: 'pin', pinId: selectedPin.pin.pinId } : undefined;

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
        if (baselineItem.projection?.kind === 'table' && baselineX && baselineY) {
            options.baselineSeries = { xColumn: baselineX, yColumn: baselineY };
        }
        if (latestItem.projection?.kind === 'table' && latestX && latestY) {
            options.latestSeries = { xColumn: latestX, yColumn: latestY };
        }
        props.onCompare(baselineItem.ref, latestItem.ref, Object.keys(options).length > 0 ? options : undefined);
    };

    const exportSelectedPinJson = (): void => {
        if (selectedPin) {
            props.onExportPin(selectedPin.pin.pinId, 'json');
        }
    };

    const copySelectedOutput = (): void => {
        if (selectedOutputRef) {
            props.onCopyText(selectedOutputRef);
        } else if (selectedPinRef) {
            props.onCopyText(selectedPinRef);
        } else {
            props.onNotice('No result is selected to copy.', 'warning');
        }
        setMenuOpen(false);
    };

    const closeMenu = (): void => setMenuOpen(false);

    const comparison = props.comparison;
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
    const menuId = React.useId();
    const tabId = (value: NotebookResultsTab): string => `nuke-results-tab-${value}`;

    return (
        <div className="nuke-notebook-results">
            <header className="nuke-notebook-results-header">
                <div className="nuke-notebook-results-context">
                    <span className="nuke-notebook-results-context-label">Notebook Results</span>
                    <span className="nuke-notebook-results-context-value">
                        {props.activeNotebookLabel ? `Active: ${props.activeNotebookLabel}` : 'No active notebook'}
                    </span>
                    {!props.workspaceTrusted && <span className="nuke-notebook-badge">Untrusted workspace · rich previews limited</span>}
                </div>
                <div className="nuke-notebook-results-tabs" role="tablist" aria-label="Notebook results sections">
                    <button
                        type="button"
                        role="tab"
                        id={tabId('live')}
                        aria-selected={tab === 'live'}
                        aria-controls="nuke-results-panel-live"
                        className={`nuke-notebook-tab${tab === 'live' ? ' active' : ''}`}
                        onClick={() => setTab('live')}
                    >
                        Live output
                    </button>
                    <button
                        type="button"
                        role="tab"
                        id={tabId('pins')}
                        aria-selected={tab === 'pins'}
                        aria-controls="nuke-results-panel-pins"
                        className={`nuke-notebook-tab${tab === 'pins' ? ' active' : ''}`}
                        onClick={() => setTab('pins')}
                    >
                        Pinned ({props.pins.length})
                    </button>
                    <button
                        type="button"
                        role="tab"
                        id={tabId('compare')}
                        aria-selected={tab === 'compare'}
                        aria-controls="nuke-results-panel-compare"
                        className={`nuke-notebook-tab${tab === 'compare' ? ' active' : ''}`}
                        onClick={() => setTab('compare')}
                    >
                        Compare
                    </button>
                </div>
                <div className="nuke-notebook-results-overflow" ref={menuRef}>
                    <button
                        type="button"
                        className="nuke-notebook-icon-button"
                        aria-haspopup="menu"
                        aria-expanded={menuOpen}
                        aria-controls={menuId}
                        aria-label="More notebook result actions"
                        onClick={() => setMenuOpen((open) => !open)}
                        onKeyDown={(event) => {
                            if (event.key === 'Escape') {
                                setMenuOpen(false);
                            }
                        }}
                    >
                        ⋯
                    </button>
                    {menuOpen && (
                        <div
                            id={menuId}
                            className="nuke-notebook-overflow-menu"
                            role="menu"
                            aria-label="More notebook result actions"
                            onKeyDown={(event) => {
                                if (event.key === 'Escape') {
                                    event.preventDefault();
                                    setMenuOpen(false);
                                }
                            }}
                        >
                            <button
                                type="button"
                                role="menuitem"
                                className="nuke-notebook-menu-item"
                                onClick={copySelectedOutput}
                                disabled={!selectedOutputRef && !selectedPinRef}
                            >
                                Copy selected result text
                            </button>
                            <button
                                type="button"
                                role="menuitem"
                                className="nuke-notebook-menu-item"
                                disabled={!selectedPin}
                                onClick={() => {
                                    if (selectedPin) {
                                        props.onUnpin(selectedPin.pin.pinId);
                                    }
                                    closeMenu();
                                }}
                            >
                                Unpin selected pin
                            </button>
                            <button
                                type="button"
                                role="menuitem"
                                className="nuke-notebook-menu-item"
                                disabled={!selectedPin}
                                onClick={() => {
                                    exportSelectedPinJson();
                                    closeMenu();
                                }}
                            >
                                Export selected pin JSON
                            </button>
                        </div>
                    )}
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
                            No cell outputs are available. Run a cell to inspect its output here; unknown output types stay preserved and
                            inert in the notebook.
                        </p>
                    ) : (
                        <>
                            <div className="nuke-notebook-output-list" role="list" aria-label="Notebook cell outputs">
                                {props.outputs.map((output) => {
                                    const key = outputIdentityKey(output);
                                    const selected = selectedOutput ? outputIdentityKey(selectedOutput) === key : false;
                                    return (
                                        <button
                                            key={key}
                                            type="button"
                                            className={`nuke-notebook-output-item${selected ? ' selected' : ''}`}
                                            aria-pressed={selected}
                                            onClick={() => setSelectedOutputKey(key)}
                                        >
                                            <span className="nuke-notebook-output-item-label">
                                                {output.cellLabel} · {output.runLabel ?? 'Saved output'}
                                            </span>
                                            <span className="nuke-notebook-output-item-kind">
                                                {describeOutputKind(output.projection)} · {output.primaryMime}
                                            </span>
                                        </button>
                                    );
                                })}
                            </div>
                            {selectedOutput && (
                                <article
                                    className="nuke-notebook-output-card"
                                    aria-label={`Preview of ${describeOutputRecord(selectedOutput)}`}
                                >
                                    <div className="nuke-notebook-card-header">
                                        <div className="nuke-notebook-card-heading">
                                            <h3>{selectedOutput.cellLabel}</h3>
                                            <p>
                                                {selectedOutput.runLabel ?? 'Saved output'} · cell handle {selectedOutput.cellHandle} ·
                                                output {selectedOutput.outputId} · {selectedOutput.primaryMime}
                                            </p>
                                        </div>
                                        <div className="nuke-notebook-preview-actions">
                                            <button
                                                type="button"
                                                className="nuke-notebook-link-button"
                                                onClick={() => props.onPinOutput(selectedOutput)}
                                            >
                                                Pin output
                                            </button>
                                            <button
                                                type="button"
                                                className="nuke-notebook-link-button"
                                                onClick={() => selectedOutputRef && props.onCopyText(selectedOutputRef)}
                                            >
                                                Copy text
                                            </button>
                                        </div>
                                    </div>
                                    {outputIdentityKey(selectedOutput) && selectedOutput.bundle.metadata?.nukeNotebook !== undefined && (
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
                            <ul className="nuke-notebook-pin-list" aria-label="Pinned results">
                                {props.pins.map(({ pin, projection }) => {
                                    const selected = selectedPin?.pin.pinId === pin.pinId;
                                    return (
                                        <li key={pin.pinId} className={`nuke-notebook-pin-list-item${selected ? ' selected' : ''}`}>
                                            <button
                                                type="button"
                                                className="nuke-notebook-pin-summary"
                                                aria-pressed={selected}
                                                onClick={() => setSelectedPinId(pin.pinId)}
                                            >
                                                <span className="nuke-notebook-pin-label">{pin.label}</span>
                                                <span className="nuke-notebook-pin-subline">
                                                    {formatPinnedAt(pin.pinnedAt)} · {describeOutputKind(projection)}
                                                </span>
                                                <span className="nuke-notebook-pin-subline">
                                                    {pin.targetDisplayName ?? 'No target recorded'}
                                                    {pin.field ? ` · field ${pin.field}` : ''}
                                                    {pin.units ? ` · ${pin.units}` : ''}
                                                </span>
                                                {pin.detached && (
                                                    <span className="nuke-notebook-badge">
                                                        Detached · source cell removed or notebook closed
                                                    </span>
                                                )}
                                            </button>
                                            <div className="nuke-notebook-pin-quick-actions">
                                                <button
                                                    type="button"
                                                    className="nuke-notebook-link-button"
                                                    disabled={pin.detached}
                                                    onClick={() => props.onFocusSource(pin)}
                                                >
                                                    Go to source cell
                                                </button>
                                                <button
                                                    type="button"
                                                    className="nuke-notebook-link-button"
                                                    onClick={() => props.onUnpin(pin.pinId)}
                                                >
                                                    Unpin
                                                </button>
                                            </div>
                                        </li>
                                    );
                                })}
                            </ul>
                            {selectedPin && (
                                <article className="nuke-notebook-pin-detail" aria-label={`Pinned result ${selectedPin.pin.label}`}>
                                    <div className="nuke-notebook-card-header">
                                        <div className="nuke-notebook-card-heading">
                                            <h3>{selectedPin.pin.label}</h3>
                                            <p>Frozen snapshot · updates to the notebook never mutate this pin.</p>
                                        </div>
                                    </div>
                                    {selectedPin.pin.detached && (
                                        <p className="nuke-notebook-status-note" role="note">
                                            Detached: the source cell is no longer present, but the frozen result remains viewable.
                                        </p>
                                    )}
                                    <PinMetadata pin={selectedPin.pin} />
                                    <div className="nuke-notebook-preview-actions">
                                        <button
                                            type="button"
                                            className="nuke-notebook-link-button"
                                            disabled={!selectedPinTable}
                                            onClick={() => props.onExportPin(selectedPin.pin.pinId, 'csv', false)}
                                        >
                                            Export CSV (raw numeric)
                                        </button>
                                        <button
                                            type="button"
                                            className="nuke-notebook-link-button"
                                            disabled={!selectedPinTable}
                                            onClick={() => props.onExportPin(selectedPin.pin.pinId, 'csv', true)}
                                        >
                                            Export CSV (spreadsheet-safe)
                                        </button>
                                        <button
                                            type="button"
                                            className="nuke-notebook-link-button"
                                            onClick={() => props.onExportPin(selectedPin.pin.pinId, 'json')}
                                        >
                                            Export JSON
                                        </button>
                                        <button
                                            type="button"
                                            className="nuke-notebook-link-button"
                                            onClick={() => props.onCopyText({ kind: 'pin', pinId: selectedPin.pin.pinId })}
                                        >
                                            Copy text
                                        </button>
                                    </div>
                                    {!selectedPinTable && (
                                        <p className="nuke-notebook-status-note">
                                            CSV export is available for chart and table pins; JSON keeps the frozen canonical data.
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
                    {props.compareItems.length < 2 ? (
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
                                                {item.ref.kind === 'pin' ? 'Pin' : 'Output'}: {item.label} ·{' '}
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
                                                {item.ref.kind === 'pin' ? 'Pin' : 'Output'}: {item.label} ·{' '}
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
                                        value={baselineX}
                                        onChange={(event) => setBaselineX(event.target.value)}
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
                                        value={baselineY}
                                        onChange={(event) => setBaselineY(event.target.value)}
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
                                        value={latestX}
                                        onChange={(event) => setLatestX(event.target.value)}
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
                                        value={latestY}
                                        onChange={(event) => setLatestY(event.target.value)}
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
                            {comparison && (
                                <div className="nuke-notebook-comparison" aria-label="Comparison result">
                                    {comparison.result.compatible ? (
                                        <>
                                            <p className="nuke-notebook-comparison-note" role="note">
                                                Descriptive overlay only. No statistical significance is inferred; no units are converted
                                                and no grids are resampled.
                                            </p>
                                            {comparisonSeriesInfo.length > 0 && (
                                                <ul className="nuke-notebook-comparison-series" aria-label="Compared series">
                                                    {comparisonSeriesInfo.map((series) => (
                                                        <li key={series.label}>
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
                                                    <NotebookChartSvg chart={overlayChart} onNotice={props.onNotice} />
                                                </div>
                                            )}
                                            {differenceChart && (
                                                <div className="nuke-notebook-comparison-chart">
                                                    <h3>
                                                        {differenceMode === 'signed'
                                                            ? 'Signed difference (latest - baseline)'
                                                            : 'Relative difference (latest - baseline) / |baseline|'}
                                                    </h3>
                                                    <NotebookChartSvg chart={differenceChart} onNotice={props.onNotice} />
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
                                                        <h3>{side.label}</h3>
                                                        <p className="nuke-notebook-side-mime">
                                                            {side.mime}
                                                            {side.seriesReason ? ` · ${side.seriesReason}` : ''}
                                                        </p>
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
    protected readonly pinProjectionCache = new Map<string, { pin: PinnedResult; trusted: boolean; projection: ResultOutputProjection }>();

    constructor() {
        super();
        this.scrollOptions = undefined;
        this.id = NotebookResultsWidget.ID;
        this.title.label = NotebookResultsWidget.LABEL;
        this.title.closable = true;
        this.title.iconClass = 'codicon codicon-graph-line';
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
                    this.refreshFromActiveNotebook();
                    this.update();
                })
            );
        }
        if (this.shell?.onDidChangeCurrentWidget) {
            this.toDispose.push(
                this.shell.onDidChangeCurrentWidget(() => {
                    const widget = this.shell.currentWidget;
                    if (widget instanceof NotebookEditorWidget && this.isUsableEditor(widget)) {
                        this.lastNotebookEditor = widget;
                        this.refreshFromActiveNotebook();
                        this.update();
                    } else {
                        this.pruneStaleEditorReferences();
                        if (this.activeEditor === undefined && this.activeModel === undefined) {
                            this.refreshFromActiveNotebook();
                            this.update();
                        }
                    }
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
    }

    protected async resolveTrust(): Promise<void> {
        try {
            const trusted = (await this.trustService?.getWorkspaceTrust?.()) === true;
            if (trusted !== this.workspaceTrusted) {
                this.workspaceTrusted = trusted;
                this.refreshFromActiveNotebook();
                this.update();
            }
        } catch {
            // keep false
        }
    }

    protected isUsableEditor(editor: NotebookEditorWidget | undefined): editor is NotebookEditorWidget {
        return !!editor && !editor.isDisposed && !!editor.model;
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
        const current = this.shell?.currentWidget;
        if (current instanceof NotebookEditorWidget && this.isUsableEditor(current)) {
            this.lastNotebookEditor = current;
            return { model: current.model, editor: current };
        }
        const serviceModel = this.resultsService.getActiveNotebookModel?.() as NotebookEditorWidget['model'] | undefined;
        if (serviceModel) {
            return { model: serviceModel, editor: this.lastNotebookEditor };
        }
        if (this.isUsableEditor(this.lastNotebookEditor)) {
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
        } else if (editor) {
            this.activeEditor = editor;
        }
        if (this.activeModel) {
            this.outputs = this.resultsService.listOutputs(this.activeModel as any, { workspaceTrusted: this.workspaceTrusted });
            this.attachCellListeners(this.activeModel);
        } else {
            this.outputs = this.resultsService.getActiveOutputs({ workspaceTrusted: this.workspaceTrusted });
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

    override dispose(): void {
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

    protected targetDisplayName(): string | undefined {
        if (!this.activeModel || !this.sessionService) {
            return undefined;
        }
        try {
            return this.sessionService.getSessionState?.(this.activeModel.uri)?.target?.displayName;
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
        const targetDisplayName = this.targetDisplayName();
        const result = this.resultsService.pinOutput(output, targetDisplayName ? { targetDisplayName } : {});
        if (!result.ok) {
            this.notice(result.message, 'warning');
        } else {
            this.notice(`Pinned ${describeOutputForNotice(output)} in memory. The notebook was not modified.`, 'info');
        }
    }

    protected unpinOutput(pinId: string): void {
        const pin = this.resultsService.getPin(pinId);
        let description = 'pinned result';
        if (pin) {
            try {
                description = describePinForNotice(pin, this.resultsService.projectPin(pin));
            } catch {
                description = describePinForNotice(pin);
            }
        }
        if (this.resultsService.unpinOutput(pinId)) {
            this.pinProjectionCache.delete(pinId);
            this.notice(`Unpinned ${description}. The notebook was not modified.`, 'info');
        }
    }

    protected async copyText(ref: ResultItemRef): Promise<void> {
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

    protected focusSourceCell(pin: PinnedResult): void {
        if (pin.detached) {
            this.notice('The source cell is detached because its notebook or cell was removed.', 'warning');
            return;
        }
        const candidates: Array<NotebookEditorWidget | undefined> = [this.activeEditor, this.lastNotebookEditor];
        for (const editor of candidates) {
            const model = editor?.model;
            if (!editor || !model) {
                continue;
            }
            let documentKey: string | undefined;
            try {
                documentKey = this.resultsService.getDocumentKey(model as any);
            } catch {
                documentKey = undefined;
            }
            if (documentKey !== pin.source.documentKey) {
                continue;
            }
            const cell = model.cells.find((candidate) => candidate.handle === pin.source.cellHandle);
            if (!cell) {
                this.notice('The source cell is no longer present in this notebook.', 'warning');
                return;
            }
            void this.shell.activateWidget(editor.id);
            try {
                const selected = editor.viewModel?.setSelectedCell?.(cell, true);
                void selected;
            } catch {
                // focus best effort
            }
            return;
        }
        this.notice('Open the source notebook to jump to this pinned result.', 'warning');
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

    protected compareItems(pins: readonly PinnedPinView[]): CompareItemView[] {
        const items: CompareItemView[] = [];
        for (const { pin } of pins) {
            const ref: ResultItemRef = { kind: 'pin', pinId: pin.pinId };
            items.push({
                key: resultRefKey(ref),
                ref,
                label: pin.label,
                mime: pin.mime,
                projection: this.resultsService.projectRef(ref, { workspaceTrusted: this.workspaceTrusted })
            });
        }
        for (const output of this.outputs) {
            const ref: ResultItemRef = {
                kind: 'output',
                documentKey: output.documentKey,
                cellHandle: output.cellHandle,
                outputId: output.outputId
            };
            items.push({
                key: resultRefKey(ref),
                ref,
                label: describeOutputRecord(output),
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
                outputs={this.outputsForDisplay()}
                pins={pins}
                compareItems={compareItems}
                {...(this.resultsService.getCurrentComparison() ? { comparison: this.resultsService.getCurrentComparison() } : {})}
                workspaceTrusted={this.workspaceTrusted}
                sceneRegistry={this.sceneRegistry}
                sceneOwnerKey={this.resultsService.getActiveDocumentKey() ?? 'results'}
                onPinOutput={(output) => this.pinOutput(output)}
                onUnpin={(pinId) => this.unpinOutput(pinId)}
                onCopyText={(ref) => void this.copyText(ref)}
                onFocusSource={(pin) => this.focusSourceCell(pin)}
                onExportPin={(pinId, format, spreadsheetSafe) => this.exportPin(pinId, format, spreadsheetSafe)}
                onExportCsv={(rows, columns, options) => this.exportCsv(rows, columns, options)}
                onCompare={(baseline, latest, options) => {
                    const result = this.resultsService.compareRefs(baseline, latest, options ?? {});
                    if (!result.ok) {
                        this.notice(result.message, 'warning');
                    }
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
