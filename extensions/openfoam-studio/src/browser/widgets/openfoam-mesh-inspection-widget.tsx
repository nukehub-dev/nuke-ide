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
 * Dockable OpenFOAM mesh inspector.
 *
 * The widget owns project identity, retained-artifact loading, stale-response
 * guards, exact predicate counts, and the native VTK viewer handoff. The panel
 * stays props-only. Region changes and metric switches never reload the mesh:
 * the viewer keeps its camera and only updates the active array and threshold.
 *
 * @module openfoam-studio/browser/widgets
 */

import * as React from '@theia/core/shared/react';
import { injectable, inject, postConstruct } from '@theia/core/shared/inversify';
import { ApplicationShell } from '@theia/core/lib/browser/shell/application-shell';
import { WidgetManager } from '@theia/core/lib/browser/widget-manager';
import { ReactWidget } from '@theia/core/lib/browser/widgets/react-widget';
import { Message } from '@theia/core/lib/browser/widgets/widget';
import { OpenerService } from '@theia/core/lib/browser/opener-service';
import { Command, CommandContribution, CommandRegistry } from '@theia/core/lib/common';
import { FileUri } from '@theia/core/lib/common/file-uri';
import { URI } from '@theia/core/lib/common/uri';
import { NukeEmptyState, NukeSelect, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type { NukeAskAiActionLike } from 'nuke-essentials/lib/theme/browser/components';
import { NativeVtkViewerWidget } from 'nuke-visualizer/lib/browser/plugins/openmc/widgets/native-vtk-viewer-widget';
import { OpenFOAMEngineeringEvidenceActions } from './openfoam-engineering-evidence-actions';
import type {
    OpenFOAMMeshInspection,
    OpenFOAMMeshInspectionFailure,
    OpenFOAMMeshMetric,
    OpenFOAMMeshMetricId
} from '../../common/openfoam-mesh-inspection';
import {
    formatMeshCount,
    formatMeshMetricValue,
    meshInspectionMetric,
    meshInspectionRegion,
    meshInspectionRegionFingerprint,
    meshInspectionSet,
    meshSelectionKey,
    parseOpenFOAMMeshInspection
} from '../../common/openfoam-mesh-inspection';
import type { OpenFOAMCaseOperationResult } from '../../common/openfoam-studio-protocol';
import { OpenFOAMFrontendService } from '../openfoam-studio-frontend-service';
import { OpenFOAMStateManager } from '../openfoam-state-manager';
import type { OpenFOAMMeshInspectionView } from './openfoam-mesh-inspection-model';
import {
    clearMeshInspectionSelection,
    createMeshInspectionView,
    meshInspectionAnalyzedCells,
    meshInspectionBucketFraction,
    meshInspectionBucketLabel,
    meshInspectionMetricCountText,
    meshInspectionMetricOptions,
    meshInspectionMetricRange,
    meshInspectionRegionCheckLabel,
    meshInspectionRegionOptions,
    meshInspectionSelectedArtifact,
    meshInspectionSelectionCountText,
    meshInspectionSelectionLabel,
    meshInspectionSelectedBuckets,
    meshInspectionStatusLabel,
    meshInspectionSummary,
    meshInspectionUnavailableReasons,
    meshInspectionViewerProps,
    selectMeshInspectionBuckets,
    selectMeshInspectionMetric,
    selectMeshInspectionPredicate,
    selectMeshInspectionRegion,
    selectMeshInspectionSet,
    setMeshInspectionShown,
    withMeshInspectionSelectedCount
} from './openfoam-mesh-inspection-model';
import './openfoam-mesh-inspection.css';

export const OPENFOAM_MESH_INSPECTION_WIDGET_ID = 'openfoam-mesh-inspection';

/** Command that opens or reveals the dockable mesh inspector. */
export const OPENFOAM_OPEN_MESH_INSPECTION_COMMAND: Command = {
    id: 'nuke.openfoam.openMeshInspection',
    category: 'OpenFOAM/Mesh',
    label: 'Inspect OpenFOAM Mesh'
};

/** Everything the docked inspector needs to target one build. */
/** Selected mesh evidence handed to the optional AI action. */
export interface OpenFOAMMeshEngineeringEvidenceSelection {
    regionId: string;
    label: string;
    detail?: string;
    setId?: string;
    count?: number;
    logFile?: string;
    evidence: OpenFOAMMeshInspection;
    finding: { code: string; message: string };
}

export interface OpenFOAMMeshInspectionRequest {
    projectFile?: string;
    meshArtifact?: string;
    /** Build-preview evidence; when omitted the widget reads the retained artifact. */
    evidence?: OpenFOAMMeshInspection;
    /** Owned checkMesh log to keep reachable when inspection is unavailable. */
    logFile?: string;
    /** Structured build failure to keep visible when no mesh artifact exists. */
    failure?: OpenFOAMMeshInspectionFailure;
    /** Region targeted by a verified Run Review finding. */
    regionId?: string;
    /** Checker cell set targeted by a verified Run Review finding. */
    setId?: string;
    /** Verified membership count carried by the finding. */
    count?: number;
    /** Region mesh fingerprint the finding was captured against. */
    fingerprint?: string;
    /** Finding identity kept beside the opened region. */
    finding?: { code: string; message: string };
    /** Control to focus when the inspector closes. */
    origin?: HTMLElement;
    /** Optional NukeAI action for the selected finding or checker set. */
    engineeringEvidenceAction?: NukeAskAiActionLike;
    /** Host capture and dispatch for the selected mesh evidence. */
    onExplainEngineeringEvidence?(selection: OpenFOAMMeshEngineeringEvidenceSelection): void;
    /** Host revalidation and navigation for the selected mesh evidence. */
    onOpenEngineeringEvidence?(selection: OpenFOAMMeshEngineeringEvidenceSelection): void;
}

interface Notice {
    tone: 'info' | 'error';
    text: string;
}

function findingText(result: { findings: { message: string }[] }): string | undefined {
    const text = result.findings
        .map(({ message }) => message)
        .filter((message) => message.trim().length > 0)
        .join(' ');
    return text.length > 0 ? text : undefined;
}

function artifactSize(bytes: number | undefined): string | undefined {
    if (bytes === undefined) {
        return undefined;
    }
    if (bytes < 1024) {
        return `${bytes} B`;
    }
    if (bytes < 1024 * 1024) {
        return `${(bytes / 1024).toFixed(1)} KiB`;
    }
    return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

export interface OpenFOAMMeshInspectionPanelProps {
    evidence?: OpenFOAMMeshInspection;
    view?: OpenFOAMMeshInspectionView;
    logFile?: string;
    loading?: boolean;
    notice?: Notice;
    onSelectRegion: (regionId: string) => void;
    onSelectMetric: (metricId: OpenFOAMMeshMetricId) => void;
    onSelectBucket: (from: number, to: number) => void;
    onApplyRange: (lower: number, upper: number, lowerInclusive: boolean, upperInclusive: boolean) => void;
    onSelectSet: (setId: string) => void;
    onShowSelected: () => void;
    onFitSelection: () => void;
    onClearSelection: () => void;
    onOpenFile?: (file: string) => void;
    onRefresh?: () => void;
    evidenceAction?: NukeAskAiActionLike;
    onExplainEvidence?(selection: OpenFOAMMeshEngineeringEvidenceSelection): void;
    onOpenEvidence?(selection: OpenFOAMMeshEngineeringEvidenceSelection): void;
}

function Histogram({
    metric,
    selected,
    onSelectBucket
}: {
    metric: OpenFOAMMeshMetric;
    selected: ReadonlySet<number>;
    onSelectBucket: (from: number, to: number) => void;
}): React.ReactElement {
    const [anchor, setAnchor] = React.useState<number>();
    const bins = metric.histogram?.bins ?? [];
    return (
        <div className="openfoam-mesh-inspection-chart">
            <div
                className="openfoam-mesh-inspection-histogram"
                role="group"
                aria-label={`${metric.label} distribution`}
                data-openfoam-metric={metric.id}
            >
                {bins.map((bin, index) => {
                    const height = Math.max(3, Math.round(meshInspectionBucketFraction(metric, bin) * 100));
                    return (
                        <button
                            key={index}
                            type="button"
                            className={`openfoam-mesh-inspection-bar${selected.has(index) ? ' is-selected' : ''}`}
                            data-openfoam-bucket={index}
                            style={{ height: `${height}%` }}
                            aria-label={meshInspectionBucketLabel(metric, bin, index)}
                            aria-pressed={selected.has(index)}
                            onClick={(event) => {
                                if (event.shiftKey && anchor !== undefined) {
                                    onSelectBucket(Math.min(anchor, index), Math.max(anchor, index));
                                    return;
                                }
                                setAnchor(index);
                                onSelectBucket(index, index);
                            }}
                        />
                    );
                })}
            </div>
            <div className="openfoam-mesh-inspection-axis" aria-hidden="true">
                <span>{formatMeshMetricValue(bins[0]?.lower ?? 0, metric)}</span>
                <span>{formatMeshMetricValue(bins[bins.length - 1]?.upper ?? 0, metric)}</span>
            </div>
        </div>
    );
}

/** Props-only mesh inspection panel shared by the dock and future hosts. */
export function OpenFOAMMeshInspectionPanel(props: OpenFOAMMeshInspectionPanelProps): React.ReactElement {
    const { evidence, view, loading } = props;
    const region = evidence !== undefined && view !== undefined ? meshInspectionRegion(evidence, view.regionId) : undefined;
    const metric = region !== undefined && view?.metricId !== undefined ? meshInspectionMetric(region, view.metricId) : undefined;
    const [lower, setLower] = React.useState('');
    const [upper, setUpper] = React.useState('');
    const bounds = metric?.bounds;
    React.useEffect(() => {
        if (bounds !== undefined) {
            setLower(String(bounds.min));
            setUpper(String(bounds.max));
        }
    }, [metric?.id, bounds?.min, bounds?.max]);
    const selected = new Set(view === undefined ? [] : meshInspectionSelectedBuckets(view));
    const reasons = evidence === undefined ? [] : meshInspectionUnavailableReasons(evidence);
    const regionReasons = reasons.filter((reason) => reason.scope === 'region');
    const metricReasons = reasons.filter((reason) => reason.scope === 'metric' && reason.regionId === region?.id);
    const rangeValid =
        lower.trim().length > 0 &&
        upper.trim().length > 0 &&
        Number.isFinite(Number(lower)) &&
        Number.isFinite(Number(upper)) &&
        Number(lower) <= Number(upper);
    const selectedSetId = view?.selection?.kind === 'set' ? view.selection.setId : undefined;
    const selectedSet = selectedSetId === undefined ? undefined : region?.checkerSets?.find((set) => set.id === selectedSetId);
    const evidenceSelection: OpenFOAMMeshEngineeringEvidenceSelection | undefined =
        selectedSet !== undefined && region !== undefined && evidence !== undefined
            ? {
                  regionId: region.id,
                  label: selectedSet.label,
                  detail: `${formatMeshCount(selectedSet.count)} cells · ${region.label}`,
                  setId: selectedSet.id,
                  count: selectedSet.count,
                  ...(region.logFile === undefined ? {} : { logFile: region.logFile }),
                  evidence,
                  finding: {
                      code: 'openfoam.mesh-checker-set',
                      message: `checkMesh reported ${formatMeshCount(selectedSet.count)} ${selectedSet.label} cells in ${region.label}.`
                  }
              }
            : region !== undefined &&
                evidence !== undefined &&
                (region.checkerSetsUnavailable !== undefined || (region.checkErrors?.length ?? 0) > 0)
              ? {
                    regionId: region.id,
                    label: `${region.label} mesh check`,
                    detail: 'aggregate evidence',
                    ...(region.logFile === undefined ? {} : { logFile: region.logFile }),
                    evidence,
                    finding: {
                        code: 'openfoam.mesh-check',
                        message:
                            region.checkerSetsUnavailable?.message ??
                            `checkMesh reported ${region.checkErrors?.map((error) => `${error.label} (${error.count})`).join(', ') ?? 'aggregate findings'}.`
                    }
                }
              : undefined;
    if (evidence === undefined || view === undefined) {
        return (
            <div className="openfoam-mesh-inspection-panel" data-openfoam-mesh-inspection="empty">
                {loading ? (
                    <p className="openfoam-hint" role="status">
                        Reading retained mesh evidence…
                    </p>
                ) : (
                    <NukeEmptyState
                        icon="symbol-structure"
                        title="No checked mesh"
                        message="Build the mesh from Case, then inspect its quality distribution here."
                    >
                        {props.onRefresh !== undefined && (
                            <button type="button" className="theia-button secondary" onClick={props.onRefresh}>
                                Read retained build
                            </button>
                        )}
                        {props.logFile !== undefined && props.onOpenFile !== undefined && (
                            <button type="button" className="theia-button secondary" onClick={() => props.onOpenFile!(props.logFile!)}>
                                Open checkMesh log
                            </button>
                        )}
                    </NukeEmptyState>
                )}
                {props.notice !== undefined && (
                    <p
                        className={`openfoam-hint${props.notice.tone === 'error' ? ' is-error' : ''}`}
                        role={props.notice.tone === 'error' ? 'alert' : 'status'}
                    >
                        {props.notice.text}
                    </p>
                )}
            </div>
        );
    }
    return (
        <div className="openfoam-mesh-inspection-panel" data-openfoam-mesh-inspection="ready">
            <header className="openfoam-mesh-inspection-header">
                <div>
                    <h2>Mesh inspection</h2>
                    <p className="openfoam-hint" data-openfoam-inspection-identity>
                        {evidence.buildId} · revision {evidence.inputRevision.slice(0, 12)} · mesh {evidence.meshFingerprint.slice(0, 12)}
                    </p>
                </div>
                <span className={`openfoam-mesh-inspection-status is-${evidence.status}`} data-openfoam-inspection-status={evidence.status}>
                    {meshInspectionStatusLabel(evidence)}
                </span>
            </header>
            {evidence.failure !== undefined && (
                <p className="openfoam-mesh-inspection-failure" role="status">
                    {evidence.failure.message}
                </p>
            )}
            {props.notice !== undefined && (
                <p
                    className={`openfoam-hint${props.notice.tone === 'error' ? ' is-error' : ''}`}
                    role={props.notice.tone === 'error' ? 'alert' : 'status'}
                >
                    {props.notice!.text}
                </p>
            )}
            <div className="openfoam-mesh-inspection-selects">
                <div className="openfoam-mesh-inspection-field">
                    <span>Region</span>
                    <NukeSelect
                        ariaLabel="Inspection region"
                        value={view.regionId}
                        options={meshInspectionRegionOptions(evidence)}
                        onChange={props.onSelectRegion}
                    />
                </div>
                <div className="openfoam-mesh-inspection-field">
                    <span>Metric</span>
                    <NukeSelect
                        ariaLabel="Inspection metric"
                        value={view.metricId ?? ''}
                        options={region === undefined ? [] : meshInspectionMetricOptions(region)}
                        disabled={region === undefined}
                        onChange={(next) => {
                            if (next.length > 0) {
                                props.onSelectMetric(next as OpenFOAMMeshMetricId);
                            }
                        }}
                    />
                </div>
            </div>
            {region !== undefined && region.available && (region.checkStatus !== undefined || region.meshFingerprint !== undefined) && (
                <dl className="openfoam-mesh-inspection-counts" data-openfoam-region-metadata>
                    {region.checkStatus !== undefined && (
                        <div>
                            <dt>Check</dt>
                            <dd>{meshInspectionRegionCheckLabel(region)}</dd>
                        </div>
                    )}
                    {region.meshFingerprint !== undefined && (
                        <div>
                            <dt>Region mesh</dt>
                            <dd>
                                {region.meshFingerprint.slice(0, 12)}
                                {artifactSize(region.artifactBytes) === undefined ? '' : ` · ${artifactSize(region.artifactBytes)}`}
                            </dd>
                        </div>
                    )}
                    {region.checkErrors !== undefined && region.checkErrors.length > 0 && (
                        <div>
                            <dt>Failed checks</dt>
                            <dd>{region.checkErrors.map((entry) => `${entry.label} (${entry.count})`).join(', ')}</dd>
                        </div>
                    )}
                </dl>
            )}
            {region?.checkFailure !== undefined && (
                <p className="openfoam-mesh-inspection-failure" role="status">
                    {region.checkFailure.message}
                </p>
            )}
            {region?.logFile !== undefined && props.onOpenFile !== undefined && (
                <div className="openfoam-form-footer">
                    <button type="button" className="theia-button secondary" onClick={() => props.onOpenFile!(region.logFile!)}>
                        Open region checkMesh log
                    </button>
                </div>
            )}
            {regionReasons.length > 0 && (
                <ul className="openfoam-mesh-inspection-unavailable" aria-label="Unavailable regions">
                    {regionReasons.map((reason) => (
                        <li key={reason.regionId}>
                            <strong>{reason.label}</strong> — {reason.message}
                            {reason.logFile !== undefined && props.onOpenFile !== undefined && (
                                <button type="button" className="theia-button secondary" onClick={() => props.onOpenFile!(reason.logFile!)}>
                                    Open log
                                </button>
                            )}
                        </li>
                    ))}
                </ul>
            )}
            {metric === undefined || !metric.available ? (
                <p className="openfoam-hint" role="status">
                    {metric?.unavailable?.message ?? 'This region has no inspectable quality metric in the retained build.'}
                </p>
            ) : (
                <>
                    <dl className="openfoam-mesh-inspection-counts">
                        <div>
                            <dt>Analyzed cells</dt>
                            <dd>{formatMeshCount(meshInspectionAnalyzedCells(region!))}</dd>
                        </div>
                        <div>
                            <dt>Metric samples</dt>
                            <dd>{meshInspectionMetricCountText(metric)}</dd>
                        </div>
                        <div>
                            <dt>Unit</dt>
                            <dd>{metric.unit === '-' ? 'dimensionless' : metric.unit}</dd>
                        </div>
                        <div>
                            <dt>Bounds</dt>
                            <dd>{meshInspectionMetricRange(metric)}</dd>
                        </div>
                    </dl>
                    <div className="openfoam-mesh-inspection-distribution">
                        <div className="openfoam-mesh-inspection-distribution-title">
                            <span>Distribution</span>
                            <span>{formatMeshCount(metric.finiteCount)} finite cells</span>
                        </div>
                        <Histogram metric={metric} selected={selected} onSelectBucket={props.onSelectBucket} />
                        <p className="openfoam-hint">
                            Click a bar, or Shift-click a second bar, for an exact bucket range. Typed bounds are inclusive.
                        </p>
                    </div>
                    <div className="openfoam-mesh-inspection-range" role="group" aria-label="Custom metric range">
                        <label>
                            <span>Lower bound</span>
                            <input
                                className="theia-input"
                                type="number"
                                step="any"
                                value={lower}
                                onChange={(event) => setLower(event.currentTarget.value)}
                                aria-label="Lower bound"
                            />
                        </label>
                        <label>
                            <span>Upper bound</span>
                            <input
                                className="theia-input"
                                type="number"
                                step="any"
                                value={upper}
                                onChange={(event) => setUpper(event.currentTarget.value)}
                                aria-label="Upper bound"
                            />
                        </label>
                        <button
                            type="button"
                            className="theia-button secondary"
                            disabled={!rangeValid}
                            onClick={() => props.onApplyRange(Number(lower), Number(upper), true, true)}
                        >
                            Apply range
                        </button>
                    </div>
                    {region!.sets !== undefined && region!.sets.length > 0 && (
                        <div className="openfoam-mesh-inspection-sets" role="group" aria-label="Named Gmsh zones">
                            <span>Gmsh zones</span>
                            {region!.sets.map((set) => (
                                <Tooltip
                                    key={set.id}
                                    content={`Select the ${set.label} Gmsh cell zone (${formatMeshCount(set.count)} cells).`}
                                    position="bottom"
                                >
                                    <button type="button" className="theia-button secondary" onClick={() => props.onSelectSet(set.id)}>
                                        {set.label} · {formatMeshCount(set.count)}
                                    </button>
                                </Tooltip>
                            ))}
                        </div>
                    )}
                    {region!.checkerSets !== undefined && region!.checkerSets.length > 0 && (
                        <div className="openfoam-mesh-inspection-sets" role="group" aria-label="Checker cell sets">
                            <span>Checker cell sets</span>
                            {region!.checkerSets.map((set) => (
                                <Tooltip
                                    key={set.id}
                                    content={`Select the checkMesh ${set.label} cell set (${formatMeshCount(set.count)} cells).`}
                                    position="bottom"
                                >
                                    <button type="button" className="theia-button secondary" onClick={() => props.onSelectSet(set.id)}>
                                        {set.label} · {formatMeshCount(set.count)}
                                    </button>
                                </Tooltip>
                            ))}
                        </div>
                    )}
                    {region!.checkerSetsUnavailable !== undefined && (
                        <p className="openfoam-hint" role="status" data-openfoam-checker-unavailable>
                            {region!.checkerSetsUnavailable.message}
                        </p>
                    )}
                    {metricReasons.length > 0 && (
                        <details className="openfoam-mesh-inspection-unavailable">
                            <summary>
                                {metricReasons.length} unavailable metric{metricReasons.length === 1 ? '' : 's'}
                            </summary>
                            <ul>
                                {metricReasons.map((reason) => (
                                    <li key={reason.label}>
                                        <strong>{reason.label}</strong> — {reason.message}
                                    </li>
                                ))}
                            </ul>
                        </details>
                    )}
                    <div className="openfoam-mesh-inspection-selection" data-openfoam-selection>
                        <div className="openfoam-mesh-inspection-selection-summary">
                            <strong>{meshInspectionSelectionLabel(evidence, view)}</strong>
                            <span role="status" data-openfoam-selected-count>
                                {meshInspectionSelectionCountText(view)}
                            </span>
                        </div>
                        {(view.selection?.kind === 'predicate' || view.selection?.kind === 'buckets') && (
                            <p className="openfoam-hint">User-selected quality filter; not a checkMesh named cell set.</p>
                        )}
                        {view.selection?.kind === 'set' && view.selection.setId.startsWith('checker:') && (
                            <p className="openfoam-hint">checkMesh diagnostic cell set; membership is verified against this build.</p>
                        )}
                        <div className="openfoam-form-footer">
                            {view.selection !== undefined &&
                                meshInspectionSelectedArtifact(evidence, view) !== undefined &&
                                !view.showSelected && (
                                    <Tooltip
                                        content="Threshold the native viewer on the selected cells without opening a second mesh."
                                        position="bottom"
                                    >
                                        <span tabIndex={0}>
                                            <button
                                                type="button"
                                                className="theia-button secondary"
                                                disabled={loading || view.selectedCount === 0}
                                                onClick={props.onShowSelected}
                                            >
                                                Show selected cells
                                            </button>
                                        </span>
                                    </Tooltip>
                                )}
                            {view.showSelected && (
                                <Tooltip
                                    content="Frame the cells visible in the native viewer under the active threshold."
                                    position="bottom"
                                >
                                    <span tabIndex={0}>
                                        <button
                                            type="button"
                                            className="theia-button secondary"
                                            disabled={loading || view.selectedCount === 0}
                                            onClick={props.onFitSelection}
                                        >
                                            Fit selection
                                        </button>
                                    </span>
                                </Tooltip>
                            )}
                            {view.selection !== undefined && (
                                <button type="button" className="theia-button secondary" onClick={props.onClearSelection}>
                                    Clear selection
                                </button>
                            )}
                            {props.logFile !== undefined && props.onOpenFile !== undefined && (
                                <button type="button" className="theia-button secondary" onClick={() => props.onOpenFile!(props.logFile!)}>
                                    Open checkMesh log
                                </button>
                            )}
                        </div>
                        {view.selection !== undefined && meshInspectionSelectedArtifact(evidence, view) === undefined && (
                            <p className="openfoam-hint">
                                The retained mesh view is unavailable. The distribution and the owned log remain inspectable.
                            </p>
                        )}
                        {evidenceSelection !== undefined && props.onExplainEvidence !== undefined && (
                            <OpenFOAMEngineeringEvidenceActions
                                selection={{
                                    kind: 'mesh',
                                    label: evidenceSelection.label,
                                    ...(evidenceSelection.detail === undefined ? {} : { detail: evidenceSelection.detail })
                                }}
                                {...(props.evidenceAction === undefined ? {} : { action: props.evidenceAction })}
                                onExplain={() => props.onExplainEvidence!(evidenceSelection)}
                                {...(props.onOpenEvidence === undefined ? {} : { onOpen: () => props.onOpenEvidence!(evidenceSelection) })}
                            />
                        )}
                    </div>
                </>
            )}
            <footer className="openfoam-mesh-inspection-footer">
                <span>{meshInspectionSummary(evidence)}</span>
                {props.onRefresh !== undefined && (
                    <button type="button" className="theia-button secondary" onClick={props.onRefresh}>
                        Re-read evidence
                    </button>
                )}
            </footer>
        </div>
    );
}

@injectable()
export class OpenFOAMMeshInspectionWidget extends ReactWidget {
    static readonly ID = OPENFOAM_MESH_INSPECTION_WIDGET_ID;
    static readonly LABEL = 'Mesh Inspection';

    @inject(OpenFOAMStateManager)
    protected readonly stateManager: OpenFOAMStateManager;

    @inject(OpenFOAMFrontendService)
    protected readonly frontendService: OpenFOAMFrontendService;

    @inject(WidgetManager)
    protected readonly widgetManager: WidgetManager;

    @inject(ApplicationShell)
    protected readonly shell: ApplicationShell;

    @inject(OpenerService)
    protected readonly openerService: OpenerService;

    protected projectFile?: string;
    protected evidence?: OpenFOAMMeshInspection;
    protected view?: OpenFOAMMeshInspectionView;
    protected logFile?: string;
    protected requestedArtifact?: string;
    protected origin?: HTMLElement;
    protected engineeringEvidenceAction?: NukeAskAiActionLike;
    protected onExplainEngineeringEvidence?: (selection: OpenFOAMMeshEngineeringEvidenceSelection) => void;
    protected onOpenEngineeringEvidence?: (selection: OpenFOAMMeshEngineeringEvidenceSelection) => void;
    protected loading = false;
    protected viewerBusy = false;
    protected notice?: Notice;
    protected loadRevision = 0;
    protected selectionRevision = 0;
    protected viewerRevision = 0;
    protected pendingTarget?: { regionId?: string; setId?: string; count?: number; fingerprint?: string };
    protected loadedViewer?: { widget: NativeVtkViewerWidget; artifact: string };
    protected visible = false;

    constructor() {
        super();
        this.scrollOptions = undefined;
    }

    @postConstruct()
    protected init(): void {
        this.id = OpenFOAMMeshInspectionWidget.ID;
        this.title.label = OpenFOAMMeshInspectionWidget.LABEL;
        this.title.closable = true;
        this.title.iconClass = 'nuke-domain-icon-openfoam';
        this.node.classList.add('openfoam-mesh-inspection-widget');
        this.toDispose.push(this.stateManager.onProjectPathChange(() => this.projectChanged()));
    }

    protected refresh(): void {
        if (!this.isDisposed) {
            this.update();
        }
    }

    protected override onAfterShow(msg: Message): void {
        super.onAfterShow(msg);
        this.visible = true;
        if (this.evidence === undefined) {
            void this.loadRetained();
        }
    }

    protected override onBeforeHide(msg: Message): void {
        this.visible = false;
        super.onBeforeHide(msg);
    }

    public override dispose(): void {
        this.visible = false;
        const origin = this.origin;
        this.origin = undefined;
        super.dispose();
        this.focusOrigin(origin);
    }

    /** Close the dock and return keyboard focus to the control that opened it. */
    protected closeInspection(): void {
        const origin = this.origin;
        this.origin = undefined;
        this.close();
        // Let the shell finish moving focus off the closed dock, reactivate the
        // dashboard, then return focus to the Case action. The dashboard can
        // re-render that button while the dock opens, so fall back to the
        // stable attribute selector.
        void this.shell.activateWidget('openfoam-dashboard').finally(() =>
            window.setTimeout(() => {
                const target = origin?.isConnected === true ? origin : document.querySelector<HTMLElement>('[data-openfoam-inspect-mesh]');
                target?.focus({ preventScroll: true });
            }, 150)
        );
    }

    private focusOrigin(origin: HTMLElement | undefined): void {
        if (origin?.isConnected === true) {
            window.requestAnimationFrame(() => {
                if (origin.isConnected) {
                    origin.focus({ preventScroll: true });
                }
            });
        }
    }

    /** Open one build's inspection evidence, falling back to the retained artifact. */
    public showInspection(request: OpenFOAMMeshInspectionRequest = {}): void {
        const project = request.projectFile ?? this.stateManager.projectPath;
        this.projectFile = project;
        this.requestedArtifact = request.meshArtifact;
        this.logFile = request.logFile;
        this.origin = request.origin;
        this.engineeringEvidenceAction = request.engineeringEvidenceAction;
        this.onExplainEngineeringEvidence = request.onExplainEngineeringEvidence;
        this.onOpenEngineeringEvidence = request.onOpenEngineeringEvidence;
        this.pendingTarget =
            request.regionId === undefined &&
            request.setId === undefined &&
            request.count === undefined &&
            request.fingerprint === undefined
                ? undefined
                : {
                      ...(request.regionId === undefined ? {} : { regionId: request.regionId }),
                      ...(request.setId === undefined ? {} : { setId: request.setId }),
                      ...(request.count === undefined ? {} : { count: request.count }),
                      ...(request.fingerprint === undefined ? {} : { fingerprint: request.fingerprint })
                  };
        this.notice = undefined;
        this.loadRevision += 1;
        this.selectionRevision += 1;
        this.viewerRevision += 1;
        this.evidence = undefined;
        this.view = undefined;
        this.loading = false;
        if (request.failure !== undefined && request.meshArtifact === undefined && request.evidence === undefined) {
            this.notice = { tone: 'error', text: request.failure.message };
            this.refresh();
            return;
        }
        if (request.evidence !== undefined) {
            const parsed = parseOpenFOAMMeshInspection(request.evidence);
            if (parsed === undefined) {
                this.notice = { tone: 'error', text: 'The mesh inspection evidence is incomplete or from an unsupported version.' };
            } else {
                this.evidence = parsed;
                this.view = createMeshInspectionView(parsed, project ?? '');
                this.applyPendingTarget(parsed);
            }
            this.refresh();
            return;
        }
        this.refresh();
        if (project !== undefined) {
            void this.loadRetained();
        }
    }

    protected projectChanged(): void {
        const project = this.stateManager.projectPath;
        if (project === this.projectFile) {
            return;
        }
        this.projectFile = project;
        this.requestedArtifact = undefined;
        this.logFile = undefined;
        this.pendingTarget = undefined;
        this.evidence = undefined;
        this.view = undefined;
        this.notice = undefined;
        this.loadRevision += 1;
        this.selectionRevision += 1;
        this.viewerRevision += 1;
        this.loading = false;
        this.refresh();
        if (this.visible && project !== undefined) {
            void this.loadRetained();
        }
    }

    /** Apply a Run Review target only when the retained build still verifies. */
    protected applyPendingTarget(evidence: OpenFOAMMeshInspection): void {
        const target = this.pendingTarget;
        this.pendingTarget = undefined;
        if (target === undefined || this.view === undefined) {
            return;
        }
        const regionId = target.regionId ?? this.view.regionId;
        if (target.fingerprint !== undefined) {
            const actual = meshInspectionRegionFingerprint(evidence, regionId);
            if (actual !== target.fingerprint) {
                this.notice = {
                    tone: 'error',
                    text: 'The retained region mesh no longer matches this finding. Rebuild or reopen the matching build.'
                };
                return;
            }
        }
        if (target.regionId !== undefined) {
            const region = meshInspectionRegion(evidence, target.regionId);
            if (region === undefined) {
                this.notice = { tone: 'error', text: 'The retained build no longer contains the finding region.' };
                return;
            }
            if (!region.available) {
                this.notice = {
                    tone: 'error',
                    text: `${region.label} is unavailable: ${region.unavailable?.message ?? 'no readable mesh'}`
                };
                return;
            }
            this.view = selectMeshInspectionRegion(evidence, this.view, target.regionId);
        }
        if (target.setId !== undefined) {
            const region = meshInspectionRegion(evidence, this.view.regionId);
            const set = region === undefined ? undefined : meshInspectionSet(region, target.setId);
            if (set === undefined || (target.count !== undefined && target.count !== set.count)) {
                this.notice = { tone: 'error', text: "The finding's checker cell set is not verified for this mesh." };
                return;
            }
            const next = selectMeshInspectionSet(evidence, this.view, target.setId);
            if (next === this.view) {
                this.notice = { tone: 'error', text: "The finding's checker cell set is not verified for this mesh." };
                return;
            }
            this.view = next;
            this.selectionRevision += 1;
        }
    }

    protected async loadRetained(): Promise<void> {
        const project = this.projectFile;
        if (project === undefined) {
            return;
        }
        const revision = ++this.loadRevision;
        this.loading = true;
        this.notice = undefined;
        this.refresh();
        try {
            const result = await this.frontendService.customCase({
                operation: 'inspectMesh',
                projectFile: project,
                ...(this.requestedArtifact === undefined ? {} : { meshArtifact: this.requestedArtifact })
            });
            if (revision !== this.loadRevision || project !== this.projectFile) {
                return;
            }
            this.logFile = result.log ?? this.logFile;
            if (!result.success || result.meshInspection === undefined) {
                this.evidence = undefined;
                this.view = undefined;
                this.notice = { tone: 'error', text: findingText(result) ?? 'No checked mesh is retained for this project.' };
                return;
            }
            const parsed = parseOpenFOAMMeshInspection(result.meshInspection);
            if (parsed === undefined) {
                this.evidence = undefined;
                this.view = undefined;
                this.notice = { tone: 'error', text: 'The backend returned incomplete mesh inspection evidence.' };
                return;
            }
            this.evidence = parsed;
            this.view = createMeshInspectionView(parsed, project);
            this.applyPendingTarget(parsed);
            this.requestedArtifact = result.meshArtifact ?? this.requestedArtifact;
            if (result.inspectionWarning !== undefined) {
                this.notice = { tone: 'error', text: result.inspectionWarning };
            }
        } catch (error) {
            if (revision === this.loadRevision) {
                this.evidence = undefined;
                this.view = undefined;
                this.notice = { tone: 'error', text: `Could not read mesh inspection evidence: ${String(error)}` };
            }
        } finally {
            if (revision === this.loadRevision) {
                this.loading = false;
                this.refresh();
            }
        }
    }

    protected chooseRegion(regionId: string): void {
        if (this.evidence === undefined || this.view === undefined) {
            return;
        }
        const wasShown = this.view.showSelected;
        const next = selectMeshInspectionRegion(this.evidence, this.view, regionId);
        if (next === this.view) {
            return;
        }
        this.view = next;
        this.selectionRevision += 1;
        this.viewerRevision += 1;
        if (wasShown) {
            this.clearViewerThreshold();
        }
        const artifact = meshInspectionSelectedArtifact(this.evidence, next);
        if (artifact !== undefined && this.loadedViewer !== undefined && !this.loadedViewer.widget.isDisposed) {
            void this.loadViewerArtifact(artifact);
        }
        this.refresh();
    }

    protected chooseMetric(metricId: OpenFOAMMeshMetricId): void {
        if (this.evidence === undefined || this.view === undefined) {
            return;
        }
        const wasShown = this.view.showSelected;
        const next = selectMeshInspectionMetric(this.evidence, this.view, metricId);
        if (next === this.view) {
            return;
        }
        this.view = next;
        this.selectionRevision += 1;
        if (wasShown) {
            this.clearViewerThreshold();
        }
        this.refresh();
    }

    protected chooseBucket(from: number, to: number): void {
        if (this.evidence === undefined || this.view === undefined) {
            return;
        }
        const next = selectMeshInspectionBuckets(this.evidence, this.view, from, to);
        if (next === this.view) {
            return;
        }
        this.view = next;
        this.selectionRevision += 1;
        if (next.showSelected) {
            this.applySelectionToViewer();
        }
        this.refresh();
    }

    protected applyRange(lower: number, upper: number, lowerInclusive: boolean, upperInclusive: boolean): void {
        if (this.evidence === undefined || this.view === undefined) {
            return;
        }
        const next = selectMeshInspectionPredicate(this.evidence, this.view, lower, upper, lowerInclusive, upperInclusive);
        if (next === this.view) {
            this.notice = { tone: 'error', text: 'Enter finite bounds with the lower bound at or below the upper bound.' };
            this.refresh();
            return;
        }
        this.view = next;
        this.selectionRevision += 1;
        this.notice = undefined;
        if (next.showSelected) {
            this.applySelectionToViewer();
        }
        this.refresh();
        if (next.selectedCount === undefined && next.selection !== undefined) {
            void this.loadSelectionCount(next.selection);
        }
    }

    protected chooseSet(setId: string): void {
        if (this.evidence === undefined || this.view === undefined) {
            return;
        }
        const next = selectMeshInspectionSet(this.evidence, this.view, setId);
        if (next === this.view) {
            return;
        }
        this.view = next;
        this.selectionRevision += 1;
        if (next.showSelected) {
            this.applySelectionToViewer();
        }
        this.refresh();
    }

    protected async loadSelectionCount(selection: NonNullable<OpenFOAMMeshInspectionView['selection']>): Promise<void> {
        const project = this.projectFile;
        const evidence = this.evidence;
        const artifact =
            evidence === undefined || this.view === undefined ? undefined : meshInspectionSelectedArtifact(evidence, this.view);
        if (project === undefined || evidence === undefined || artifact === undefined) {
            return;
        }
        const revision = ++this.selectionRevision;
        const key = meshSelectionKey(selection);
        try {
            const result = await this.frontendService.customCase({
                operation: 'inspectMesh',
                projectFile: project,
                meshArtifact: artifact,
                selection
            });
            if (
                revision !== this.selectionRevision ||
                project !== this.projectFile ||
                evidence !== this.evidence ||
                this.view === undefined ||
                meshSelectionKey(this.view.selection) !== key
            ) {
                return;
            }
            if (result.success && Number.isInteger(result.selectedCount)) {
                this.view = withMeshInspectionSelectedCount(this.view, selection, result.selectedCount!);
                if (this.view.showSelected) {
                    this.applySelectionToViewer();
                }
                this.refresh();
            } else if (!result.success) {
                this.notice = { tone: 'error', text: findingText(result) ?? 'The selected range count is unavailable.' };
                this.refresh();
            }
        } catch (error) {
            if (revision === this.selectionRevision) {
                this.notice = { tone: 'error', text: `Could not count the selected cells: ${String(error)}` };
                this.refresh();
            }
        }
    }

    protected async showSelected(): Promise<void> {
        const evidence = this.evidence;
        const view = this.view;
        if (evidence === undefined || view?.selection === undefined || view.showSelected) {
            return;
        }
        const artifact = meshInspectionSelectedArtifact(evidence, view);
        if (artifact === undefined) {
            return;
        }
        const revision = ++this.viewerRevision;
        this.viewerBusy = true;
        this.refresh();
        try {
            const viewer = await this.viewerFor(artifact);
            if (
                revision !== this.viewerRevision ||
                this.evidence !== evidence ||
                this.view === undefined ||
                this.view.regionId !== view.regionId ||
                meshSelectionKey(this.view.selection) !== meshSelectionKey(view.selection)
            ) {
                return;
            }
            const props = meshInspectionViewerProps(evidence, { ...this.view, showSelected: true });
            if (props === undefined) {
                this.notice = { tone: 'error', text: 'The selected cells do not map to an array in this mesh.' };
                return;
            }
            viewer.applyProps({
                colorBy: props.colorBy,
                thresholdEnabled: props.thresholdEnabled,
                thresholdRange: props.thresholdRange
            });
            this.view = setMeshInspectionShown(this.view, true);
            this.notice = undefined;
        } catch (error) {
            this.notice = { tone: 'error', text: `Could not update the native mesh view: ${String(error)}` };
        } finally {
            this.viewerBusy = false;
            this.refresh();
        }
    }

    /** Reload the shared viewport for a region switch without opening another tab. */
    protected async loadViewerArtifact(artifact: string): Promise<void> {
        const evidence = this.evidence;
        if (evidence === undefined) {
            return;
        }
        const revision = ++this.viewerRevision;
        try {
            const viewer = await this.viewerFor(artifact);
            if (revision !== this.viewerRevision || this.evidence !== evidence) {
                return;
            }
            viewer.applyProps({ thresholdEnabled: false });
        } catch (error) {
            if (revision === this.viewerRevision) {
                this.notice = { tone: 'error', text: `Could not load the selected region mesh: ${String(error)}` };
                this.refresh();
            }
        }
    }

    protected applySelectionToViewer(): void {
        const evidence = this.evidence;
        const view = this.view;
        if (evidence === undefined || view === undefined || !view.showSelected) {
            return;
        }
        const props = meshInspectionViewerProps(evidence, view);
        const viewer = this.loadedViewer?.widget;
        if (viewer === undefined || viewer.isDisposed) {
            return;
        }
        if (props === undefined) {
            this.view = setMeshInspectionShown(view, false);
            this.clearViewerThreshold();
            return;
        }
        viewer.applyProps({
            colorBy: props.colorBy,
            thresholdEnabled: props.thresholdEnabled,
            thresholdRange: props.thresholdRange
        });
    }

    protected clearViewerThreshold(): void {
        const viewer = this.loadedViewer?.widget;
        if (viewer !== undefined && !viewer.isDisposed) {
            viewer.applyProps({ thresholdEnabled: false });
        }
    }

    protected fitSelection(): void {
        const viewer = this.loadedViewer?.widget;
        if (viewer !== undefined && !viewer.isDisposed) {
            if (!viewer.fitThresholdSelection()) {
                this.notice = { tone: 'info', text: 'No rendered cells match the selection.' };
                this.refresh();
            }
        }
    }

    protected clearSelection(): void {
        if (this.view === undefined) {
            return;
        }
        this.clearViewerThreshold();
        this.view = clearMeshInspectionSelection(this.view);
        this.selectionRevision += 1;
        this.refresh();
    }

    protected async viewerFor(artifact: string): Promise<NativeVtkViewerWidget> {
        const revision = this.viewerRevision;
        const id = `${NativeVtkViewerWidget.ID}:openfoam-mesh:${this.projectFile ?? 'workspace'}`;
        const viewer = await this.widgetManager.getOrCreateWidget<NativeVtkViewerWidget>(NativeVtkViewerWidget.ID, { id });
        if (!viewer.isAttached) {
            await this.shell.addWidget(viewer, { area: 'main' });
        }
        if (this.loadedViewer?.widget === viewer && this.loadedViewer.artifact === artifact) {
            await this.shell.activateWidget(viewer.id);
            return viewer;
        }
        if (revision !== this.viewerRevision) {
            return viewer;
        }
        await viewer.setVtkFile(FileUri.create(artifact), { retainVolumeCellFaces: true, keepNonFiniteThresholdValues: false });
        if (revision !== this.viewerRevision) {
            return viewer;
        }
        this.loadedViewer = { widget: viewer, artifact };
        await this.shell.activateWidget(viewer.id);
        return viewer;
    }

    protected async openFile(file: string): Promise<void> {
        try {
            const uri = new URI(file);
            const opener = await this.openerService.getOpener(uri);
            await opener.open(uri);
        } catch (error) {
            this.notice = { tone: 'error', text: `Could not open ${file}: ${String(error)}` };
            this.refresh();
        }
    }

    protected render(): React.ReactNode {
        const project = this.stateManager.projectPath;
        if (project === undefined) {
            return (
                <div className="openfoam-mesh-inspection-widget-body">
                    <NukeEmptyState
                        icon="symbol-structure"
                        title="Open an OpenFOAM project"
                        message="The mesh inspector reads the checked mesh retained by the active project."
                    />
                </div>
            );
        }
        return (
            <div className="openfoam-mesh-inspection-widget-body">
                <OpenFOAMMeshInspectionPanel
                    evidence={this.evidence}
                    view={this.view}
                    logFile={this.logFile}
                    loading={this.loading || this.viewerBusy}
                    notice={this.notice}
                    onSelectRegion={(regionId) => this.chooseRegion(regionId)}
                    onSelectMetric={(metricId) => this.chooseMetric(metricId)}
                    onSelectBucket={(from, to) => this.chooseBucket(from, to)}
                    onApplyRange={(lower, upper, lowerInclusive, upperInclusive) =>
                        this.applyRange(lower, upper, lowerInclusive, upperInclusive)
                    }
                    onSelectSet={(setId) => this.chooseSet(setId)}
                    onShowSelected={() => void this.showSelected()}
                    onFitSelection={() => this.fitSelection()}
                    onClearSelection={() => this.clearSelection()}
                    onOpenFile={(file) => void this.openFile(file)}
                    onRefresh={() => void this.loadRetained()}
                    {...(this.engineeringEvidenceAction === undefined ? {} : { evidenceAction: this.engineeringEvidenceAction })}
                    {...(this.onExplainEngineeringEvidence === undefined ? {} : { onExplainEvidence: this.onExplainEngineeringEvidence })}
                    {...(this.onOpenEngineeringEvidence === undefined ? {} : { onOpenEvidence: this.onOpenEngineeringEvidence })}
                />
                <div className="openfoam-mesh-inspection-footer">
                    <button
                        type="button"
                        className="theia-button secondary"
                        aria-label="Close mesh inspection"
                        onClick={() => this.closeInspection()}
                    >
                        Close
                    </button>
                </div>
            </div>
        );
    }
}

/** Resolve the build's evidence for wiring from the dashboard. */
export function meshInspectionFromBuild(build: OpenFOAMCaseOperationResult | undefined): OpenFOAMMeshInspection | undefined {
    return build?.meshInspection === undefined ? undefined : parseOpenFOAMMeshInspection(build.meshInspection);
}

/** Open the inspector in the right dock, or reveal the existing instance. */
export async function openOpenFOAMMeshInspection(
    widgetManager: WidgetManager,
    shell: ApplicationShell,
    request?: OpenFOAMMeshInspectionRequest
): Promise<OpenFOAMMeshInspectionWidget> {
    const widget = await widgetManager.getOrCreateWidget<OpenFOAMMeshInspectionWidget>(OpenFOAMMeshInspectionWidget.ID);
    if (!widget.isAttached) {
        await shell.addWidget(widget, { area: 'right' });
    }
    await shell.activateWidget(widget.id);
    if (request !== undefined && widget instanceof OpenFOAMMeshInspectionWidget) {
        widget.showInspection(request);
    }
    return widget;
}

/** Registers the dockable mesh-inspection command. */
@injectable()
export class OpenFOAMMeshInspectionCommandContribution implements CommandContribution {
    @inject(WidgetManager)
    protected readonly widgetManager: WidgetManager;

    @inject(ApplicationShell)
    protected readonly shell: ApplicationShell;

    registerCommands(registry: CommandRegistry): void {
        registry.registerCommand(OPENFOAM_OPEN_MESH_INSPECTION_COMMAND, {
            execute: async () => {
                await openOpenFOAMMeshInspection(this.widgetManager, this.shell);
            }
        });
    }
}
