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
    OpenMcHandoffPreviewRequest,
    OpenMcHandoffPreviewResult
} from '../../../../common/festim-protocol';
import type { OpenMcHandoffCommandArgs } from '../../../../common/openmc-handoff-command';
import {
    buildHandoffPreviewRequest,
    createHandoffForm,
    createHandoffTallyRow,
    previewHasErrors,
    summarizeHandoffPreview,
    type OpenMcHandoffCheckpointBackend,
    type OpenMcHandoffForm,
    type OpenMcHandoffTallyRow
} from './openmc-handoff-model';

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
        <div className="festim-handoff-table-wrap">
            <table className="festim-handoff-table" aria-label="OpenMC handoff source descriptors">
                <thead>
                    <tr>
                        <th>Kind</th>
                        <th>Name</th>
                        <th>Volume</th>
                        <th>Species</th>
                        <th>Value</th>
                        <th>Unit</th>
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
                updateForm({ openmcProjectPath: picked });
            } else if (kind === 'openmcStatepoint') {
                updateForm({ openmcStatepointPath: picked });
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
                Maps OpenMC tallies onto uniform-per-volume <code>ParticleSource</code> / <code>HeatSource</code> descriptors and can plan a
                checkpoint temperature. It writes <code>model.py</code> and a patched project copy; it never runs OpenMC or FESTIM.
            </p>

            {props.workingDirectory === undefined && (
                <p className="festim-handoff-warning" role="status">
                    Save the FESTIM project before applying; the handoff needs the project directory for its writes. Preview stays
                    available.
                </p>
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
                            onChange={(event) => updateForm({ openmcProjectPath: event.target.value })}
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
                            onChange={(event) => updateForm({ openmcStatepointPath: event.target.value })}
                        />
                        {props.onBrowse !== undefined && (
                            <button type="button" className="theia-button secondary" onClick={() => void browse('openmcStatepoint')}>
                                Browse...
                            </button>
                        )}
                    </div>
                </NukeFormRow>
                <NukeCheckbox
                    checked={form.includeTritiumPreset}
                    onChange={(checked) => updateForm({ includeTritiumPreset: checked })}
                    ariaLabel="Include tritium generation preset"
                >
                    Add the tritium generation preset (1e18 atoms/m^3/s on the first volume)
                </NukeCheckbox>
            </div>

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
                    Leave the rows empty to map every tally in the project or statepoint. A row with a value adds a synthetic tally; score
                    <code>heating</code> becomes a heat source. A preselected tally row without a value still maps the source tallies.
                </p>
                {form.rows.length === 0 ? (
                    <p className="festim-handoff-empty">No explicit tally selectors; all tallies from the selected source are mapped.</p>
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
                    <h4>Source descriptors</h4>
                    <DescriptorTable preview={preview} />
                    {preview.temperaturePatch !== undefined && (
                        <React.Fragment>
                            <h4>Checkpoint temperature</h4>
                            <TemperatureSummary patch={preview.temperaturePatch} />
                        </React.Fragment>
                    )}
                    <h4>model.py patch</h4>
                    <pre className="festim-handoff-patch" aria-label="OpenMC handoff patch">
                        {preview.modelPyPatch}
                    </pre>
                </div>
            )}

            {confirming && preview !== undefined && (
                <div className="festim-handoff-confirm" role="alertdialog" aria-label="Confirm OpenMC handoff apply">
                    <h3>Apply the handoff?</h3>
                    <p>
                        This writes <code>model.py</code> and a patched project copy to <code>{props.workingDirectory}</code>, then adopts
                        the updated case ({summarizeHandoffPreview(preview)}). The patched copy records the same applied state for review.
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
