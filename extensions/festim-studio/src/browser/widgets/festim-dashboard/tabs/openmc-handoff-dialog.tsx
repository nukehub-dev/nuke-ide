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
 * OpenMC-to-FESTIM handoff dialog.
 *
 * A one-shot import, not a second model editor: select a `.nuke-openmc`
 * project or an OpenMC statepoint, optionally add synthetic tally rows and a
 * checkpoint temperature, preview the uniform-per-volume descriptors and the
 * `model.py` patch, then apply to the active case. Apply writes `model.py`
 * and a `<stem>.patched.nuke-festim` copy and adopts the returned state.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import * as React from '@theia/core/shared/react';
import { NukeCheckbox, NukeDialog, NukeFormRow, NukeSelect, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type { FestimState, FestimValidationIssue } from '../../../../common/festim-state-schema';
import type {
    OpenMcHandoffApplyRequest,
    OpenMcHandoffApplyResult,
    OpenMcHandoffMeshTally,
    OpenMcHandoffPreviewRequest,
    OpenMcHandoffPreviewResult
} from '../../../../common/festim-protocol';
import type { OpenMcHandoffCommandArgs } from '../../../../common/openmc-handoff-command';
import {
    buildHandoffPreviewRequest,
    caseMeshSupportsSpatial,
    createHandoffForm,
    createHandoffTallyRow,
    defaultSpatialUnit,
    previewHasErrors,
    spatialModeAvailable,
    summarizeHandoffPreview,
    type OpenMcHandoffCheckpointBackend,
    type OpenMcHandoffForm,
    type OpenMcHandoffTallyRow
} from './openmc-handoff-model';
import './openmc-handoff.css';

/** File kinds the dialog can browse for. */
export type OpenMcHandoffFileKind = 'openmcProject' | 'openmcStatepoint' | 'checkpoint';

/** Props for {@link OpenMcHandoffDialog}. */
export interface OpenMcHandoffDialogProps {
    /** Active case state; the handoff target. */
    state: FestimState;
    /** Working directory that receives `model.py` and the patched project copy. */
    workingDirectory?: string;
    /** Active project file path; names the patched copy after its stem. */
    projectPath?: string;
    /** Optional command arguments (statepoint, tally id, score). */
    initialArgs?: OpenMcHandoffCommandArgs;
    /** Close without writing anything. */
    onCancel(): void;
    /** Adopt a successful apply result (updated state and written paths). */
    onApplied(result: OpenMcHandoffApplyResult): void;
    /** Read-only preview through the backend. */
    preview(request: OpenMcHandoffPreviewRequest): Promise<OpenMcHandoffPreviewResult>;
    /** Declare-only apply through the backend. */
    apply(request: OpenMcHandoffApplyRequest): Promise<OpenMcHandoffApplyResult>;
    /** Optional native file picker for the project, statepoint, or checkpoint. */
    onBrowse?(kind: OpenMcHandoffFileKind): Promise<string | undefined>;
}

/** Severity order for the findings list. */
const SEVERITIES: ReadonlyArray<FestimValidationIssue['severity']> = ['error', 'warning', 'info'];

/** Format a descriptor value without exposing float noise. */
function descriptorValue(value: number | null | undefined): string {
    if (value === null || value === undefined) {
        return '—';
    }
    return Number.isFinite(value) ? value.toExponential(4) : String(value);
}

/** Render one finding row with its fix. */
function FindingRow(props: { finding: FestimValidationIssue }): React.ReactElement {
    const finding = props.finding;
    return (
        <li className={`festim-handoff-finding severity-${finding.severity}`}>
            <div className="festim-handoff-finding-head">
                <span className={`festim-handoff-severity severity-${finding.severity}`}>{finding.severity}</span>
                {finding.code !== undefined && <span className="festim-handoff-code">{finding.code}</span>}
                <span>{finding.message}</span>
            </div>
            {finding.suggestion !== undefined && <p className="festim-handoff-fix">{finding.suggestion}</p>}
        </li>
    );
}

/** Render the mapped source descriptor table. */
function DescriptorTable(props: { preview: OpenMcHandoffPreviewResult }): React.ReactElement {
    const descriptors = props.preview.sourceDescriptors ?? [];
    if (descriptors.length === 0) {
        return <p className="festim-hint">The preview mapped no source descriptors.</p>;
    }
    return (
        <div className="festim-handoff-table-wrap" tabIndex={0}>
            <table className="festim-handoff-table" aria-label="OpenMC handoff source descriptors">
                <thead>
                    <tr>
                        <th>Kind</th>
                        <th>Name</th>
                        <th>Volume</th>
                        <th>Species</th>
                        <th>Value</th>
                        <th>Unit</th>
                        <th>Checkpoint</th>
                        <th>Provenance</th>
                    </tr>
                </thead>
                <tbody>
                    {descriptors.map((descriptor) => (
                        <tr key={descriptor.id}>
                            <td>{descriptor.kind}</td>
                            <td>{descriptor.name ?? '—'}</td>
                            <td>{descriptor.volumeId ?? '—'}</td>
                            <td>{descriptor.speciesId ?? '—'}</td>
                            <td>{descriptorValue(descriptor.value)}</td>
                            <td>{descriptor.unit ?? '—'}</td>
                            <td>{descriptor.checkpoint?.filename ?? '—'}</td>
                            <td>
                                {descriptor.source === 'tritium-preset'
                                    ? 'Tritium preset'
                                    : `Tally ${descriptor.tallyId ?? '—'}${descriptor.score !== null && descriptor.score !== undefined ? ` (${descriptor.score})` : ''}`}
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

/** Render the planned checkpoint temperature summary. */
function TemperatureSummary(props: { patch: Record<string, unknown> }): React.ReactElement {
    const patch = props.patch;
    const rows: Array<[string, string]> = [
        ['File', String(patch['filename'] ?? '—')],
        ['Function', String(patch['name'] ?? 'f')],
        ['Timestamp', String(patch['timestamp'] ?? 0)],
        ['Backend', patch['backend'] !== undefined ? String(patch['backend']) : 'inferred'],
        ['Mesh id', patch['meshId'] !== undefined ? String(patch['meshId']) : '—']
    ];
    return (
        <dl className="festim-handoff-summary">
            {rows.map(([label, value]) => (
                <React.Fragment key={label}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                </React.Fragment>
            ))}
        </dl>
    );
}

/** Render the same-mesh status, normalization, and field preview. */
function SpatialSummary(props: { preview: OpenMcHandoffPreviewResult }): React.ReactElement | undefined {
    const spatial = props.preview.spatial;
    if (spatial === undefined) {
        return undefined;
    }
    const match = spatial.meshMatch;
    const field = spatial.field;
    return (
        <div className="festim-handoff-spatial" aria-label="Spatial handoff details">
            <h4>Same-mesh import</h4>
            <p className={spatial.applied ? 'festim-handoff-spatial-ok' : 'festim-handoff-spatial-fallback'}>
                {spatial.applied
                    ? `Spatial field ready: ${field?.elementCount ?? 0} case-mesh cells mapped without interpolation.`
                    : `Uniform fallback: ${spatial.reason ?? 'the same-mesh rule could not be proven.'}`}
            </p>
            {match !== undefined && (
                <dl className="festim-handoff-summary">
                    {spatial.tally !== undefined && (
                        <>
                            <dt>Tally / score</dt>
                            <dd>
                                {spatial.tally.id ?? '—'} / {spatial.tally.score ?? '—'}
                            </dd>
                        </>
                    )}
                    <dt>Mesh match</dt>
                    <dd>{match.status}</dd>
                    <dt>Tally mesh</dt>
                    <dd>
                        {match.tallyMeshType ?? '—'} ({match.tallyElementCount ?? '—'} elements)
                    </dd>
                    <dt>Case mesh</dt>
                    <dd>
                        {match.caseMeshKind ?? '—'} ({match.caseElementCount ?? '—'} elements)
                    </dd>
                    {match.tallyVertexCount !== undefined && (
                        <>
                            <dt>Vertices</dt>
                            <dd>
                                {match.tallyVertexCount} tally / {match.caseVertexCount ?? '—'} case
                            </dd>
                        </>
                    )}
                    <dt>Max centroid delta</dt>
                    <dd>
                        {match.maxCentroidDistance !== undefined
                            ? `${match.maxCentroidDistance.toExponential(3)} m (relative ${match.relativeMaxDistance?.toExponential(3) ?? '—'}, tolerance ${match.tolerance?.toExponential(3) ?? '—'})`
                            : '—'}
                    </dd>
                    {match.reason !== undefined && (
                        <>
                            <dt>Reason</dt>
                            <dd>{match.reason}</dd>
                        </>
                    )}
                </dl>
            )}
            {spatial.normalization !== undefined && (
                <>
                    <h4>Normalization</h4>
                    <p className="festim-hint">{spatial.normalization.formula}</p>
                </>
            )}
            {field !== undefined && spatial.applied && (
                <>
                    <h4>Field preview</h4>
                    <dl className="festim-handoff-summary">
                        <dt>Elements</dt>
                        <dd>{field.elementCount}</dd>
                        <dt>Min / max</dt>
                        <dd>
                            {field.min !== null && field.min !== undefined ? field.min.toExponential(4) : '—'} /{' '}
                            {field.max !== null && field.max !== undefined ? field.max.toExponential(4) : '—'} {field.unit ?? ''}
                        </dd>
                        <dt>Mean / sum</dt>
                        <dd>
                            {field.mean !== null && field.mean !== undefined ? field.mean.toExponential(4) : '—'} /{' '}
                            {field.sum !== null && field.sum !== undefined ? field.sum.toExponential(4) : '—'} {field.unit ?? ''}
                        </dd>
                    </dl>
                    {(field.preview?.length ?? 0) > 0 && (
                        <div className="festim-handoff-table-wrap" tabIndex={0}>
                            <table className="festim-handoff-table" aria-label="Spatial field preview rows">
                                <thead>
                                    <tr>
                                        <th>Cell</th>
                                        <th>Centroid (m)</th>
                                        <th>Value</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {field.preview?.map((row) => (
                                        <tr key={row.element}>
                                            <td>{row.element}</td>
                                            <td>{row.centroid.map((value) => value.toPrecision(4)).join(', ')}</td>
                                            <td>{row.value.toExponential(4)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </>
            )}
            {spatial.checkpoint !== undefined && spatial.applied && (
                <>
                    <h4>Source checkpoint</h4>
                    <dl className="festim-handoff-summary">
                        <dt>File</dt>
                        <dd>{spatial.checkpoint.filename}</dd>
                        <dt>Function</dt>
                        <dd>{spatial.checkpoint.name ?? '—'}</dd>
                        <dt>Space</dt>
                        <dd>
                            {spatial.checkpoint.family ?? 'DG'}
                            {spatial.checkpoint.order ?? 0}
                        </dd>
                        <dt>Timestamp</dt>
                        <dd>{spatial.checkpoint.timestamp ?? 0}</dd>
                        <dt>Backend</dt>
                        <dd>{spatial.checkpoint.backend ?? 'inferred'}</dd>
                    </dl>
                </>
            )}
        </div>
    );
}

/**
 * Render the one-shot OpenMC handoff dialog.
 */
export function OpenMcHandoffDialog(props: OpenMcHandoffDialogProps): React.ReactElement {
    const [form, setForm] = React.useState<OpenMcHandoffForm>(() => createHandoffForm(props.state, props.initialArgs));
    const [previewing, setPreviewing] = React.useState(false);
    const [applying, setApplying] = React.useState(false);
    const [preview, setPreview] = React.useState<OpenMcHandoffPreviewResult | undefined>();
    const [previewedState, setPreviewedState] = React.useState<string | undefined>();
    const [previewedRequest, setPreviewedRequest] = React.useState<OpenMcHandoffPreviewRequest | undefined>();
    const [detectedMeshTallies, setDetectedMeshTallies] = React.useState<OpenMcHandoffMeshTally[]>([]);
    const [confirming, setConfirming] = React.useState(false);
    const [applyResult, setApplyResult] = React.useState<OpenMcHandoffApplyResult | undefined>();
    const [error, setError] = React.useState<string | undefined>();
    const nextRowKey = React.useRef(1);

    const updateForm = (updates: Partial<OpenMcHandoffForm>): void => {
        setForm((current) => ({ ...current, ...updates }));
        setPreview(undefined);
        setPreviewedState(undefined);
        setPreviewedRequest(undefined);
        setConfirming(false);
        setApplyResult(undefined);
        setError(undefined);
    };

    const updateSource = (updates: Partial<OpenMcHandoffForm>): void => {
        setDetectedMeshTallies([]);
        updateForm({
            ...updates,
            ...(form.mode === 'spatial' ? { mode: 'uniform', includeTritiumPreset: true } : {})
        });
    };

    const supportedMeshTallies = detectedMeshTallies.filter((tally) => tally.supported);
    const spatialAvailable = spatialModeAvailable(props.state, props.workingDirectory, detectedMeshTallies);
    const selectedMeshTally = supportedMeshTallies.find((tally) => String(tally.id ?? '') === form.spatialTallyId.trim());
    const switchMode = (mode: OpenMcHandoffForm['mode']): void => {
        if (mode === 'spatial' && !spatialAvailable) {
            return;
        }
        updateForm({
            mode,
            ...(mode === 'spatial' ? { includeTritiumPreset: false } : { includeTritiumPreset: true })
        });
    };

    const updateRow = (key: string, updates: Partial<OpenMcHandoffTallyRow>): void => {
        updateForm({ rows: form.rows.map((row) => (row.key === key ? { ...row, ...updates } : row)) });
    };

    const addRow = (): void => {
        nextRowKey.current += 1;
        updateForm({ rows: [...form.rows, createHandoffTallyRow(`handoff-row-${nextRowKey.current}`)] });
    };

    const removeRow = (key: string): void => {
        updateForm({ rows: form.rows.filter((row) => row.key !== key) });
    };

    const browse = async (kind: OpenMcHandoffFileKind): Promise<void> => {
        if (props.onBrowse === undefined) {
            return;
        }
        try {
            const picked = await props.onBrowse(kind);
            if (picked === undefined) {
                return;
            }
            if (kind === 'openmcProject') {
                updateSource({ openmcProjectPath: picked });
            } else if (kind === 'openmcStatepoint') {
                updateSource({ openmcStatepointPath: picked });
            } else {
                updateForm({ checkpointFilename: picked, checkpointEnabled: true });
            }
        } catch (browseError) {
            setError(browseError instanceof Error ? browseError.message : String(browseError));
        }
    };

    const runPreview = async (): Promise<void> => {
        setPreviewing(true);
        setError(undefined);
        setConfirming(false);
        setApplyResult(undefined);
        try {
            const request = buildHandoffPreviewRequest(props.state, form, props.workingDirectory, props.projectPath);
            const result = await props.preview(request);
            setPreview(result);
            setPreviewedState(JSON.stringify(props.state));
            setPreviewedRequest(request);
            if (result.meshTallies !== undefined) {
                setDetectedMeshTallies(result.meshTallies);
                const supported = result.meshTallies.filter((tally) => tally.supported);
                if (supported.length > 0) {
                    setForm((current) => {
                        const currentId = current.spatialTallyId.trim();
                        const chosen = supported.find((tally) => String(tally.id ?? '') === currentId) ?? supported[0];
                        const score = chosen.scores.includes(current.spatialScore) ? current.spatialScore : (chosen.scores[0] ?? '');
                        return {
                            ...current,
                            spatialTallyId: String(chosen.id ?? ''),
                            spatialScore: score,
                            spatialUnit: defaultSpatialUnit(score)
                        };
                    });
                }
            }
            if (result.error !== undefined) {
                setError(result.error);
            }
        } catch (previewError) {
            setPreview(undefined);
            setPreviewedState(undefined);
            setPreviewedRequest(undefined);
            setError(previewError instanceof Error ? previewError.message : String(previewError));
        } finally {
            setPreviewing(false);
        }
    };

    const runApply = async (): Promise<void> => {
        if (previewedRequest === undefined || preview === undefined) {
            setError('Preview the handoff before applying it.');
            return;
        }
        if (props.workingDirectory === undefined) {
            setError('Save the FESTIM project first; the handoff writes model.py next to the project file.');
            return;
        }
        if (previewedState !== undefined && JSON.stringify(props.state) !== previewedState) {
            setPreview(undefined);
            setPreviewedRequest(undefined);
            setConfirming(false);
            setError('The case changed since the preview; preview the handoff again.');
            return;
        }
        setApplying(true);
        setConfirming(false);
        setError(undefined);
        try {
            const result = await props.apply({
                ...previewedRequest,
                workingDirectory: props.workingDirectory,
                overwrite: true
            });
            setApplyResult(result);
            if (result.success) {
                props.onApplied(result);
            } else {
                setError(result.error ?? 'The OpenMC handoff apply failed.');
            }
        } catch (applyError) {
            setError(applyError instanceof Error ? applyError.message : String(applyError));
        } finally {
            setApplying(false);
        }
    };

    const hasErrors = previewHasErrors(preview);
    const canPreview = !previewing && !applying;
    const canApply =
        preview !== undefined &&
        preview.success &&
        !hasErrors &&
        previewedRequest !== undefined &&
        props.workingDirectory !== undefined &&
        !previewing &&
        !applying;
    const groupedFindings =
        preview === undefined
            ? []
            : SEVERITIES.map((severity) => ({
                  severity,
                  findings: preview.findings.filter((finding) => finding.severity === severity)
              })).filter((group) => group.findings.length > 0);

    const footer = applyResult?.success ? (
        <button type="button" className="theia-button primary" onClick={props.onCancel}>
            Close
        </button>
    ) : (
        <React.Fragment>
            <button type="button" className="theia-button secondary" onClick={props.onCancel} disabled={applying}>
                Cancel
            </button>
            <button type="button" className="theia-button secondary" onClick={() => void runPreview()} disabled={!canPreview}>
                {previewing ? 'Previewing...' : 'Preview'}
            </button>
            <Tooltip
                content={
                    canApply
                        ? 'Review the confirmation below before writing the patched files.'
                        : 'Preview a valid handoff with no error findings first.'
                }
                position="top"
            >
                <button
                    type="button"
                    className="theia-button primary"
                    onClick={() => setConfirming(true)}
                    disabled={!canApply || confirming}
                >
                    Apply to case...
                </button>
            </Tooltip>
        </React.Fragment>
    );

    return (
        <NukeDialog
            title="Import OpenMC results"
            onClose={props.onCancel}
            footer={footer}
            maxWidth={760}
            className="festim-handoff-dialog"
            bodyClassName="festim-handoff-body"
        >
            <p className="festim-hint">
                Maps OpenMC tallies onto uniform-per-volume <code>ParticleSource</code> / <code>HeatSource</code> descriptors, or — when an
                unstructured mesh tally matches the case XDMF mesh — a same-mesh DG0 checkpoint source field with explicit normalization. It
                can also plan a checkpoint temperature. It writes <code>model.py</code>, the spatial checkpoint, and a patched project copy;
                it never runs OpenMC or FESTIM.
            </p>

            {props.workingDirectory === undefined && (
                <p className="festim-handoff-warning" role="status">
                    Save the FESTIM project before applying; the handoff needs the project directory for its writes. Preview stays
                    available.
                </p>
            )}

            <div className="festim-handoff-block festim-handoff-mode">
                <h3>Import mode</h3>
                <div className="festim-handoff-mode-options" role="radiogroup" aria-label="OpenMC handoff import mode">
                    <button
                        type="button"
                        role="radio"
                        aria-checked={form.mode === 'uniform'}
                        className={`festim-handoff-mode-option${form.mode === 'uniform' ? ' is-active' : ''}`}
                        onClick={() => switchMode('uniform')}
                    >
                        Uniform per volume
                    </button>
                    <button
                        type="button"
                        role="radio"
                        aria-checked={form.mode === 'spatial'}
                        className={`festim-handoff-mode-option${form.mode === 'spatial' ? ' is-active' : ''}`}
                        disabled={!spatialAvailable && form.mode !== 'spatial'}
                        onClick={() => switchMode('spatial')}
                    >
                        Spatial (same mesh)
                    </button>
                </div>
                <p className="festim-hint">
                    {form.mode === 'uniform'
                        ? 'Uniform maps each tally mean onto a ParticleSource/HeatSource value. Spatial imports one unstructured mesh-filter tally as a DG0 field on the case mesh and never interpolates.'
                        : 'Spatial requires an unstructured tally mesh whose cell centroids match the case XDMF mesh. A mismatch, a structured mesh, or a missing dolfinx environment falls back to uniform with a finding.'}
                </p>
                {form.mode === 'uniform' &&
                    caseMeshSupportsSpatial(props.state) &&
                    props.workingDirectory !== undefined &&
                    detectedMeshTallies.length === 0 && (
                        <p className="festim-hint">
                            Preview once to detect mesh-filter tallies. Spatial enables when a supported unstructured mesh tally is present.
                        </p>
                    )}
                {form.mode === 'uniform' && supportedMeshTallies.length > 0 && (
                    <p className="festim-hint">
                        {supportedMeshTallies.length} unstructured mesh tally(ies) detected; switch to Spatial (same mesh) to import the
                        per-element field.
                    </p>
                )}
                {!caseMeshSupportsSpatial(props.state) && (
                    <p className="festim-handoff-warning" role="status">
                        Spatial mode needs a materialized <code>MeshFromXDMF</code> case mesh with dolfinx available; Mesh1D and external
                        DOLFINx meshes stay uniform.
                    </p>
                )}
                {caseMeshSupportsSpatial(props.state) && props.workingDirectory === undefined && (
                    <p className="festim-handoff-warning" role="status">
                        Save the project before spatial apply; the checkpoint is written next to the <code>.nuke-festim</code> file.
                    </p>
                )}
            </div>

            {form.mode === 'spatial' && (
                <div className="festim-handoff-block">
                    <h3>Spatial mesh tally</h3>
                    {supportedMeshTallies.length === 0 ? (
                        <p className="festim-handoff-empty">
                            No supported unstructured mesh tally is detected yet. Preview the selected project or statepoint first.
                        </p>
                    ) : (
                        <React.Fragment>
                            <div className="festim-handoff-grid festim-handoff-spatial-grid">
                                <NukeFormRow label="Mesh tally">
                                    <NukeSelect
                                        ariaLabel="Spatial mesh tally"
                                        value={form.spatialTallyId}
                                        options={supportedMeshTallies.map((tally) => ({
                                            value: String(tally.id ?? ''),
                                            label: `${tally.name ?? `Tally ${tally.id ?? '—'}`} (${tally.elementCount ?? '?'} elements)`
                                        }))}
                                        onChange={(value) => {
                                            const tally = supportedMeshTallies.find((entry) => String(entry.id ?? '') === value);
                                            const score = tally?.scores[0] ?? '';
                                            updateForm({
                                                spatialTallyId: value,
                                                spatialScore: score,
                                                spatialUnit: defaultSpatialUnit(score)
                                            });
                                        }}
                                    />
                                </NukeFormRow>
                                <NukeFormRow label="Score">
                                    <NukeSelect
                                        ariaLabel="Spatial tally score"
                                        value={form.spatialScore}
                                        options={(selectedMeshTally?.scores ?? []).map((score) => ({ value: score, label: score }))}
                                        onChange={(value) => updateForm({ spatialScore: value, spatialUnit: defaultSpatialUnit(value) })}
                                    />
                                </NukeFormRow>
                                <NukeFormRow label="Source rate (1/s)" hint="OpenMC source particles per second.">
                                    <input
                                        className="theia-input festim-number-input"
                                        type="text"
                                        inputMode="decimal"
                                        aria-label="OpenMC source rate"
                                        value={form.spatialSourceRate}
                                        onChange={(event) => updateForm({ spatialSourceRate: event.target.value })}
                                    />
                                </NukeFormRow>
                                <NukeFormRow label="Scale" hint="Explicit tally-unit to field-unit multiplier.">
                                    <input
                                        className="theia-input festim-number-input"
                                        type="text"
                                        inputMode="decimal"
                                        aria-label="Spatial scale"
                                        value={form.spatialScale}
                                        onChange={(event) => updateForm({ spatialScale: event.target.value })}
                                    />
                                </NukeFormRow>
                                <NukeFormRow label="Result unit" hint="Shown in the preview and stored on the descriptor.">
                                    <input
                                        className="theia-input festim-text-input"
                                        type="text"
                                        aria-label="Spatial result unit"
                                        value={form.spatialUnit}
                                        onChange={(event) => updateForm({ spatialUnit: event.target.value })}
                                    />
                                </NukeFormRow>
                                <NukeFormRow label="Mesh tolerance" hint="Relative centroid tolerance, default 1e-6.">
                                    <input
                                        className="theia-input festim-number-input"
                                        type="text"
                                        inputMode="decimal"
                                        aria-label="Spatial mesh tolerance"
                                        value={form.spatialMeshTolerance}
                                        onChange={(event) => updateForm({ spatialMeshTolerance: event.target.value })}
                                    />
                                </NukeFormRow>
                                <NukeFormRow label="Species id" hint="Blank uses the first species.">
                                    <input
                                        className="theia-input festim-number-input"
                                        type="text"
                                        inputMode="numeric"
                                        aria-label="Spatial species id"
                                        value={form.spatialSpeciesId}
                                        onChange={(event) => updateForm({ spatialSpeciesId: event.target.value })}
                                    />
                                </NukeFormRow>
                                <NukeFormRow label="Volume id" hint="Blank uses the first volume.">
                                    <input
                                        className="theia-input festim-number-input"
                                        type="text"
                                        inputMode="numeric"
                                        aria-label="Spatial volume id"
                                        value={form.spatialVolumeId}
                                        onChange={(event) => updateForm({ spatialVolumeId: event.target.value })}
                                    />
                                </NukeFormRow>
                                <NukeFormRow label="Volume normalization">
                                    <NukeCheckbox
                                        checked={form.spatialPerVolume}
                                        onChange={(checked) => updateForm({ spatialPerVolume: checked })}
                                        ariaLabel="Divide the spatial tally by mesh element volume"
                                    >
                                        Divide by element volume
                                    </NukeCheckbox>
                                </NukeFormRow>
                            </div>
                            <p className="festim-hint">
                                value = tally mean × source rate × scale{form.spatialPerVolume ? ' ÷ element volume (cm³ → m³)' : ''}.
                                OpenMC mesh coordinates are converted from cm to m before the centroid match. The tritium preset is not
                                added in spatial mode.
                            </p>
                        </React.Fragment>
                    )}
                </div>
            )}

            <div className="festim-handoff-block">
                <h3>OpenMC results</h3>
                <NukeFormRow label="OpenMC project (.nuke-openmc)" hint="Optional. Reads the tally definitions from the project file.">
                    <div className="festim-handoff-path-row">
                        <input
                            className="theia-input festim-text-input"
                            type="text"
                            aria-label="OpenMC project path"
                            placeholder="blanket.nuke-openmc"
                            value={form.openmcProjectPath}
                            onChange={(event) => updateSource({ openmcProjectPath: event.target.value })}
                        />
                        {props.onBrowse !== undefined && (
                            <button type="button" className="theia-button secondary" onClick={() => void browse('openmcProject')}>
                                Browse...
                            </button>
                        )}
                    </div>
                </NukeFormRow>
                <NukeFormRow label="OpenMC statepoint (.h5)" hint="Optional. Reading a statepoint requires the openmc package.">
                    <div className="festim-handoff-path-row">
                        <input
                            className="theia-input festim-text-input"
                            type="text"
                            aria-label="OpenMC statepoint path"
                            placeholder="statepoint.100.h5"
                            value={form.openmcStatepointPath}
                            onChange={(event) => updateSource({ openmcStatepointPath: event.target.value })}
                        />
                        {props.onBrowse !== undefined && (
                            <button type="button" className="theia-button secondary" onClick={() => void browse('openmcStatepoint')}>
                                Browse...
                            </button>
                        )}
                    </div>
                </NukeFormRow>
                {form.mode === 'uniform' && (
                    <NukeCheckbox
                        checked={form.includeTritiumPreset}
                        onChange={(checked) => updateForm({ includeTritiumPreset: checked })}
                        ariaLabel="Include tritium generation preset"
                    >
                        Add the tritium generation preset (1e18 atoms/m^3/s on the first volume)
                    </NukeCheckbox>
                )}
            </div>

            {form.mode === 'uniform' && (
                <div className="festim-handoff-block">
                    <div className="festim-handoff-block-head">
                        <h3>Tally selections</h3>
                        <Tooltip content="Add a synthetic tally selector or an explicit per-volume value." position="top">
                            <button type="button" className="theia-button secondary" onClick={addRow}>
                                <i className="codicon codicon-add" aria-hidden="true" />
                                Add tally row
                            </button>
                        </Tooltip>
                    </div>
                    <p className="festim-hint">
                        Leave the rows empty to map every tally in the project or statepoint. A row with a value adds a synthetic tally;
                        score
                        <code>heating</code> becomes a heat source. A preselected tally row without a value still maps the source tallies.
                    </p>
                    {form.rows.length === 0 ? (
                        <p className="festim-handoff-empty">
                            No explicit tally selectors; all tallies from the selected source are mapped.
                        </p>
                    ) : (
                        <div className="festim-handoff-rows">
                            {form.rows.map((row, index) => (
                                <div className="festim-handoff-row" key={row.key}>
                                    <NukeFormRow label="Tally id">
                                        <input
                                            className="theia-input festim-number-input"
                                            type="text"
                                            inputMode="numeric"
                                            aria-label={`Tally row ${index + 1} id`}
                                            value={row.tallyId}
                                            onChange={(event) => updateRow(row.key, { tallyId: event.target.value })}
                                        />
                                    </NukeFormRow>
                                    <NukeFormRow label="Score">
                                        <input
                                            className="theia-input festim-text-input"
                                            type="text"
                                            aria-label={`Tally row ${index + 1} score`}
                                            value={row.score}
                                            onChange={(event) => updateRow(row.key, { score: event.target.value })}
                                        />
                                    </NukeFormRow>
                                    <NukeFormRow label="Value">
                                        <input
                                            className="theia-input festim-number-input"
                                            type="text"
                                            inputMode="decimal"
                                            aria-label={`Tally row ${index + 1} value`}
                                            placeholder="2.5e13"
                                            value={row.value}
                                            onChange={(event) => updateRow(row.key, { value: event.target.value })}
                                        />
                                    </NukeFormRow>
                                    <NukeFormRow label="Volume id">
                                        <input
                                            className="theia-input festim-number-input"
                                            type="text"
                                            inputMode="numeric"
                                            aria-label={`Tally row ${index + 1} volume`}
                                            value={row.volumeId}
                                            onChange={(event) => updateRow(row.key, { volumeId: event.target.value })}
                                        />
                                    </NukeFormRow>
                                    <NukeFormRow label="Species id">
                                        <input
                                            className="theia-input festim-number-input"
                                            type="text"
                                            inputMode="numeric"
                                            aria-label={`Tally row ${index + 1} species`}
                                            value={row.speciesId}
                                            onChange={(event) => updateRow(row.key, { speciesId: event.target.value })}
                                        />
                                    </NukeFormRow>
                                    <NukeFormRow label="Name">
                                        <input
                                            className="theia-input festim-text-input"
                                            type="text"
                                            aria-label={`Tally row ${index + 1} name`}
                                            value={row.name}
                                            onChange={(event) => updateRow(row.key, { name: event.target.value })}
                                        />
                                    </NukeFormRow>
                                    <Tooltip content="Remove this tally row." position="left">
                                        <button
                                            type="button"
                                            className="theia-button secondary festim-icon-button"
                                            aria-label={`Remove tally row ${index + 1}`}
                                            onClick={() => removeRow(row.key)}
                                        >
                                            <i className="codicon codicon-trashcan" aria-hidden="true" />
                                        </button>
                                    </Tooltip>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            )}

            <div className="festim-handoff-block">
                <h3>Checkpoint temperature</h3>
                <NukeCheckbox
                    checked={form.checkpointEnabled}
                    onChange={(checked) => updateForm({ checkpointEnabled: checked })}
                    ariaLabel="Import a checkpoint temperature"
                >
                    Import a checkpoint temperature into model.temperature
                </NukeCheckbox>
                {form.checkpointEnabled && (
                    <React.Fragment>
                        <p className="festim-hint">
                            The checkpoint reuses the case mesh. A different mesh needs an explicit interpolation path; the preview reports
                            a mismatch instead of guessing.
                        </p>
                        <NukeFormRow
                            label="Checkpoint file"
                            hint="Project-relative FESTIM checkpoint (.bp or .h5); visualisation files are refused."
                        >
                            <div className="festim-handoff-path-row">
                                <input
                                    className="theia-input festim-text-input"
                                    type="text"
                                    aria-label="Checkpoint file"
                                    placeholder="temperature.bp"
                                    value={form.checkpointFilename}
                                    onChange={(event) => updateForm({ checkpointFilename: event.target.value })}
                                />
                                {props.onBrowse !== undefined && (
                                    <button type="button" className="theia-button secondary" onClick={() => void browse('checkpoint')}>
                                        Browse...
                                    </button>
                                )}
                            </div>
                        </NukeFormRow>
                        <div className="festim-handoff-grid">
                            <NukeFormRow label="Function name">
                                <input
                                    className="theia-input festim-text-input"
                                    type="text"
                                    aria-label="Checkpoint function name"
                                    value={form.checkpointName}
                                    onChange={(event) => updateForm({ checkpointName: event.target.value })}
                                />
                            </NukeFormRow>
                            <NukeFormRow label="Timestamp">
                                <input
                                    className="theia-input festim-number-input"
                                    type="text"
                                    inputMode="decimal"
                                    aria-label="Checkpoint timestamp"
                                    value={form.checkpointTimestamp}
                                    onChange={(event) => updateForm({ checkpointTimestamp: event.target.value })}
                                />
                            </NukeFormRow>
                            <NukeFormRow label="Backend">
                                <NukeSelect
                                    ariaLabel="Checkpoint backend"
                                    value={form.checkpointBackend}
                                    options={[
                                        { value: '', label: 'Infer from the file' },
                                        { value: 'h5py', label: 'h5py (.h5)' },
                                        { value: 'adios2', label: 'ADIOS2 (.bp)' }
                                    ]}
                                    onChange={(value) => updateForm({ checkpointBackend: value as OpenMcHandoffCheckpointBackend })}
                                />
                            </NukeFormRow>
                            <NukeFormRow label="Family">
                                <input
                                    className="theia-input festim-text-input"
                                    type="text"
                                    aria-label="Checkpoint family"
                                    placeholder="P"
                                    value={form.checkpointFamily}
                                    onChange={(event) => updateForm({ checkpointFamily: event.target.value })}
                                />
                            </NukeFormRow>
                            <NukeFormRow label="Order">
                                <input
                                    className="theia-input festim-number-input"
                                    type="text"
                                    inputMode="numeric"
                                    aria-label="Checkpoint order"
                                    value={form.checkpointOrder}
                                    onChange={(event) => updateForm({ checkpointOrder: event.target.value })}
                                />
                            </NukeFormRow>
                            <NukeFormRow label="Mesh id" hint="Must equal the case mesh id for the same-mesh rule.">
                                <input
                                    className="theia-input festim-number-input"
                                    type="text"
                                    inputMode="numeric"
                                    aria-label="Checkpoint mesh id"
                                    value={form.checkpointMeshId}
                                    onChange={(event) => updateForm({ checkpointMeshId: event.target.value })}
                                />
                            </NukeFormRow>
                        </div>
                    </React.Fragment>
                )}
            </div>

            {error !== undefined && (
                <p className="festim-handoff-error" role="alert">
                    {error}
                </p>
            )}

            {preview !== undefined && applyResult?.success !== true && (
                <div className="festim-handoff-block festim-handoff-preview" aria-label="OpenMC handoff preview">
                    <h3>Preview</h3>
                    <p className="festim-hint">
                        {preview.success && !hasErrors
                            ? `${summarizeHandoffPreview(preview)} ready to apply.`
                            : 'The preview reported error findings; fix the inputs and preview again.'}
                    </p>
                    {groupedFindings.length > 0 && (
                        <div className="festim-handoff-findings">
                            {groupedFindings.map((group) => (
                                <div className="festim-handoff-finding-group" key={group.severity}>
                                    <h4>
                                        {group.severity} ({group.findings.length})
                                    </h4>
                                    <ul>
                                        {group.findings.map((finding, index) => (
                                            <FindingRow key={`${finding.code ?? 'finding'}-${index}`} finding={finding} />
                                        ))}
                                    </ul>
                                </div>
                            ))}
                        </div>
                    )}
                    <SpatialSummary preview={preview} />
                    <h4>Source descriptors</h4>
                    <DescriptorTable preview={preview} />
                    {preview.temperaturePatch !== undefined && (
                        <React.Fragment>
                            <h4>Checkpoint temperature</h4>
                            <TemperatureSummary patch={preview.temperaturePatch} />
                        </React.Fragment>
                    )}
                    <h4>model.py patch</h4>
                    <pre className="festim-handoff-patch" aria-label="OpenMC handoff patch" tabIndex={0}>
                        {preview.modelPyPatch}
                    </pre>
                </div>
            )}

            {confirming && preview !== undefined && (
                <div className="festim-handoff-confirm" role="alertdialog" aria-label="Confirm OpenMC handoff apply">
                    <h3>Apply the handoff?</h3>
                    <p>
                        This writes <code>model.py</code>
                        {preview.spatial?.applied && preview.spatial.checkpoint !== undefined ? (
                            <>
                                {' '}
                                and the spatial checkpoint <code>{preview.spatial.checkpoint.filename}</code>
                            </>
                        ) : null}{' '}
                        plus a patched project copy to <code>{props.workingDirectory}</code>, then adopts the updated case (
                        {summarizeHandoffPreview(preview)}). The patched copy records the same applied state for review.
                    </p>
                    <div className="festim-inline-controls">
                        <button type="button" className="theia-button secondary" onClick={() => setConfirming(false)} disabled={applying}>
                            Back
                        </button>
                        <button type="button" className="theia-button primary" onClick={() => void runApply()} disabled={applying}>
                            {applying ? 'Applying...' : 'Confirm apply'}
                        </button>
                    </div>
                </div>
            )}

            {applyResult?.success === true && (
                <div className="festim-handoff-applied" role="status">
                    <h3>Handoff applied</h3>
                    <p>
                        The active case now carries{' '}
                        {summarizeHandoffPreview(preview ?? { success: true, findings: [], modelPyPatch: '', changedPaths: [] })}. Review
                        the Sources & ICs and Temperature & Heat tabs, then validate.
                    </p>
                    <h4>Written files</h4>
                    <ul className="festim-handoff-paths">
                        {applyResult.changedPaths.map((changedPath) => (
                            <li key={changedPath}>{changedPath}</li>
                        ))}
                    </ul>
                    <p className="festim-hint">
                        The <code>*.patched.nuke-festim</code> copy holds the same state as the dashboard and records what the apply wrote;
                        it does not restore the pre-apply case.
                    </p>
                </div>
            )}
        </NukeDialog>
    );
}
