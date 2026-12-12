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
 * Same-mesh OpenFOAM field handoff dialog.
 *
 * A one-shot import, not a model editor: pick a `.foam` case, read the case
 * metadata through the read-only preview, map velocity/temperature/turbulent
 * viscosity and one optional scalar source, choose the CFD-derived
 * diffusivity options, review the preview, and apply once. Apply writes the
 * XDMF mesh and HDF5 checkpoint beside the project and adopts the returned
 * state; it never runs OpenFOAM or FESTIM and never saves the project.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import * as React from '@theia/core/shared/react';
import { NukeCheckbox, NukeDialog, NukeFormRow, NukeSection, NukeSelect, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type { FestimState, FestimValidationIssue } from '../../../../common/festim-state-schema';
import type {
    CfdCaseInspection,
    CfdFieldSummary,
    CfdHandoffApplyResult,
    CfdHandoffPreviewResult,
    CfdHandoffRequest,
    CfdPatch
} from '../../../../common/festim-protocol';
import {
    buildCfdApplyRequest,
    buildCfdExplainEvidence,
    buildCfdPreviewRequest,
    cfdApplyBlockedReason,
    cfdFieldOptions,
    CFD_DIFFUSIVITY_ACTION,
    createCfdHandoffForm,
    eligibleCfdMaterials,
    eligibleCfdSpecies,
    hasEligibleCfdDiffusivityTarget,
    previewHasErrors,
    summarizeCfdInspection,
    summarizeCfdPreview,
    validateCfdHandoffForm,
    type CfdFieldRole,
    type FestimCfdExplainEvidence,
    type CfdHandoffForm,
    type CfdSourceKind
} from './cfd-handoff-model';
import type { FestimCfdProducer } from '../../../../common/festim-state-schema';
import './cfd-handoff.css';

/** Snapshot selected by OpenFOAM Studio. */
export interface CfdHandoffPrefill {
    foamFile: string;
    sourceTime: number;
    producer?: FestimCfdProducer;
}

/** Props for {@link CfdHandoffDialog}. */
export interface CfdHandoffDialogProps {
    /** Active case state; the import target. */
    state: FestimState;
    /** Working directory that receives the XDMF mesh and HDF5 checkpoint. */
    workingDirectory?: string;
    /** Active project file path; resolves the default working directory. */
    projectPath?: string;
    prefill?: CfdHandoffPrefill;
    /** Close without writing anything. */
    onCancel(): void;
    /** Adopt a successful apply result (updated state and written paths). */
    onApplied(result: CfdHandoffApplyResult): void;
    /** Read-only preview through the backend (also returns the case inspection). */
    preview(request: CfdHandoffRequest): Promise<CfdHandoffPreviewResult>;
    /** Apply through the backend (writes the mesh/checkpoint and returns the state). */
    apply(request: CfdHandoffRequest): Promise<CfdHandoffApplyResult>;
    /** Optional native file picker for the `.foam` case file. */
    onBrowse?(): Promise<string | undefined>;
    /** Open the Materials tab (no missing-Arrhenius action writes state). */
    onOpenMaterials?(): void;
    /** Install the optional OpenFOAM reader stack through the Nuke Core installer. */
    onInstallDependencies?(): Promise<boolean>;
    /**
     * Explain the current preview with NukeAI. The host publishes the bounded
     * evidence (see `buildCfdExplainEvidence`) for the read-only
     * `nuke.festim.explainCfdImport` capability and dispatches the matching
     * prompt action; the button hides when the host does not wire this.
     */
    onExplainWithAi?(evidence: FestimCfdExplainEvidence): void | Promise<void>;
}

/** Severity order for grouped preview findings. */
const SEVERITIES: ReadonlyArray<FestimValidationIssue['severity']> = ['error', 'warning', 'info'];

/** Human labels for preview field roles. */
const ROLE_LABELS: Record<CfdFieldSummary['role'], string> = {
    velocity: 'Velocity (m/s)',
    temperature: 'Temperature (K)',
    turbulentViscosity: 'Turbulent viscosity (m^2/s)',
    source: 'Source',
    diffusivity: 'D_eff (m^2/s)'
};

/** Display basename for a case path. */
function caseBasename(casePath: string): string {
    const parts = casePath.split(/[\\/]/);
    return parts[parts.length - 1] || casePath;
}

/** Format a range value without float noise. */
function formatRange(value: number | null | undefined): string {
    if (value === null || value === undefined || !Number.isFinite(value)) {
        return '—';
    }
    return value.toExponential(3);
}

/** Render severity-coded validation or preview findings. */
function IssueList(props: { issues: readonly FestimValidationIssue[]; label: string }): React.ReactElement | undefined {
    if (props.issues.length === 0) {
        return undefined;
    }
    return (
        <ul className="festim-cfd-issues" aria-label={props.label}>
            {props.issues.map((issue, index) => (
                <li className={`festim-cfd-issue severity-${issue.severity}`} key={`${issue.code ?? 'issue'}-${index}`}>
                    <div className="festim-handoff-finding-head">
                        <span className={`festim-handoff-severity severity-${issue.severity}`}>{issue.severity}</span>
                        {issue.code !== undefined && <span className="festim-handoff-code">{issue.code}</span>}
                        <span>{issue.message}</span>
                    </div>
                    {issue.suggestion !== undefined && <p className="festim-cfd-issue-fix">{issue.suggestion}</p>}
                </li>
            ))}
        </ul>
    );
}

/** Render the mapped field ranges. */
function RangeTable(props: { fields: readonly CfdFieldSummary[] }): React.ReactElement {
    if (props.fields.length === 0) {
        return <p className="festim-hint">The preview mapped no fields.</p>;
    }
    return (
        <div className="festim-handoff-table-wrap" tabIndex={0}>
            <table className="festim-handoff-table" aria-label="CFD field ranges">
                <thead>
                    <tr>
                        <th>Role</th>
                        <th>Field</th>
                        <th>Unit</th>
                        <th>Min</th>
                        <th>Max</th>
                        <th>Mean</th>
                    </tr>
                </thead>
                <tbody>
                    {props.fields.map((field) => (
                        <tr key={`${field.role}-${field.name}`}>
                            <td>{ROLE_LABELS[field.role] ?? field.role}</td>
                            <td>{field.name}</td>
                            <td>{field.unit || '—'}</td>
                            <td>{formatRange(field.min)}</td>
                            <td>{formatRange(field.max)}</td>
                            <td>{formatRange(field.mean)}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

/** Render the read-only boundary patch table. */
function PatchTable(props: { patches: readonly CfdPatch[] }): React.ReactElement {
    if (props.patches.length === 0) {
        return <p className="festim-hint">No boundary patches were read from the case yet.</p>;
    }
    return (
        <div className="festim-handoff-table-wrap" tabIndex={0}>
            <table className="festim-handoff-table" aria-label="OpenFOAM boundary patches">
                <thead>
                    <tr>
                        <th>Patch</th>
                        <th>Type</th>
                        <th>Tag</th>
                    </tr>
                </thead>
                <tbody>
                    {props.patches.map((patch) => (
                        <tr key={`${patch.tag}-${patch.name}`}>
                            <td>{patch.name}</td>
                            <td>{patch.type}</td>
                            <td>{patch.tag}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

/** Options for a field select, keeping the current value visible when the case lacks it. */
function fieldSelectOptions(options: readonly string[], current: string): Array<{ value: string; label: string }> {
    const values = [...options];
    if (current.trim().length > 0 && !values.includes(current)) {
        values.unshift(current);
    }
    return values.map((value) => ({ value, label: value }));
}

/** Options for the optional source select. */
function sourceSelectOptions(inspection: CfdCaseInspection | undefined, current: string): Array<{ value: string; label: string }> {
    const options = fieldSelectOptions(cfdFieldOptions(inspection, 'source'), current);
    return [{ value: '', label: 'None' }, ...options];
}

/** Field options for a required role. */
function requiredFieldOptions(inspection: CfdCaseInspection | undefined, role: CfdFieldRole, current: string) {
    return fieldSelectOptions(cfdFieldOptions(inspection, role), current);
}

/** Render the read-only preview: summary, findings, ranges, patches, and planned changes. */
export function CfdHandoffPreviewDetails(props: { preview: CfdHandoffPreviewResult }): React.ReactElement {
    const preview = props.preview;
    const groupedFindings = SEVERITIES.map((severity) => ({
        severity,
        findings: preview.findings.filter((finding) => finding.severity === severity)
    })).filter((group) => group.findings.length > 0);
    return (
        <React.Fragment>
            <p className="festim-hint">
                {preview.success && !previewHasErrors(preview)
                    ? `${summarizeCfdPreview(preview)}. Applying writes the XDMF mesh and HDF5 checkpoint; preview writes nothing.`
                    : 'The preview reported error findings; fix the inputs and preview again.'}
            </p>
            {preview.error !== undefined && (
                <p className="festim-handoff-error" role="alert">
                    {preview.error}
                </p>
            )}
            {groupedFindings.length > 0 && (
                <div className="festim-handoff-findings">
                    {groupedFindings.map((group) => (
                        <div className="festim-handoff-finding-group" key={group.severity}>
                            <h4>
                                {group.severity} ({group.findings.length})
                            </h4>
                            <IssueList issues={group.findings} label={`CFD ${group.severity} findings`} />
                        </div>
                    ))}
                </div>
            )}
            <h4>Field ranges</h4>
            <RangeTable fields={preview.fields} />
            <h4>Patches</h4>
            <PatchTable patches={preview.patches} />
            <h4>Planned changes</h4>
            {preview.changes.length === 0 ? (
                <p className="festim-hint">The preview planned no state changes.</p>
            ) : (
                <ul className="festim-handoff-paths">
                    {preview.changes.map((change) => (
                        <li key={`${change.path}-${change.description}`}>
                            <code>{change.path}</code> — {change.description}
                        </li>
                    ))}
                </ul>
            )}
        </React.Fragment>
    );
}

/**
 * Render the one-shot OpenFOAM field handoff dialog.
 */
export function CfdHandoffDialog(props: CfdHandoffDialogProps): React.ReactElement {
    const [form, setForm] = React.useState<CfdHandoffForm>(() => {
        const form = createCfdHandoffForm(props.state);
        return props.prefill
            ? {
                  ...form,
                  casePath: props.prefill.foamFile,
                  sourceTime: String(props.prefill.sourceTime),
                  region: '',
                  velocityField: 'U',
                  temperatureField: 'T',
                  turbulentViscosityField: 'nut',
                  sourceEnabled: false,
                  sourceField: ''
              }
            : form;
    });
    const [inspection, setInspection] = React.useState<CfdCaseInspection | undefined>();
    const [preview, setPreview] = React.useState<CfdHandoffPreviewResult | undefined>();
    const [previewConfirmed, setPreviewConfirmed] = React.useState(false);
    const [previewedState, setPreviewedState] = React.useState<string | undefined>();
    const [previewedRequest, setPreviewedRequest] = React.useState<CfdHandoffRequest | undefined>();
    const [busy, setBusy] = React.useState<'inspect' | 'preview' | 'apply' | 'install' | undefined>();
    const [error, setError] = React.useState<string | undefined>();
    const [applyResult, setApplyResult] = React.useState<CfdHandoffApplyResult | undefined>();
    const lastInspectedPath = React.useRef<string | undefined>(undefined);
    const requestInFlight = React.useRef(false);

    const resetPreview = (): void => {
        setPreview(undefined);
        setPreviewConfirmed(false);
        setPreviewedState(undefined);
        setPreviewedRequest(undefined);
        setApplyResult(undefined);
        setError(undefined);
    };

    const updateForm = (updates: Partial<CfdHandoffForm>, clearInspection = false): void => {
        setForm((current) => ({ ...current, ...updates }));
        if (clearInspection) {
            setInspection(undefined);
            lastInspectedPath.current = undefined;
        }
        resetPreview();
    };

    const mergeInspection = (next: CfdCaseInspection): void => {
        const fields = next.fields ?? [];
        const pick = (current: string, fallback: string): string => {
            if (fields.includes(current)) {
                return current;
            }
            if (fields.includes(fallback)) {
                return fallback;
            }
            return fields[0] ?? current;
        };
        setForm((current) => ({
            ...current,
            velocityField: pick(current.velocityField, 'U'),
            temperatureField: pick(current.temperatureField, 'T'),
            turbulentViscosityField: pick(current.turbulentViscosityField, 'nut'),
            region:
                next.regions.length === 0
                    ? current.region
                    : current.region.trim().length > 0 && next.regions.includes(current.region)
                      ? current.region
                      : next.regions.includes('default')
                        ? 'default'
                        : next.regions[0]
        }));
    };

    const runRequest = async (mode: 'inspect' | 'preview', formToUse: CfdHandoffForm): Promise<void> => {
        if (formToUse.casePath.trim().length === 0) {
            setError('Select an OpenFOAM .foam case file.');
            return;
        }
        if (requestInFlight.current) {
            return;
        }
        requestInFlight.current = true;
        setBusy(mode);
        setError(undefined);
        setApplyResult(undefined);
        try {
            const request = buildCfdPreviewRequest(props.state, formToUse, props.workingDirectory, props.projectPath);
            const result = await props.preview(request);
            setPreview(result);
            setPreviewConfirmed(mode === 'preview' && result.success && !previewHasErrors(result));
            setPreviewedState(JSON.stringify(props.state));
            setPreviewedRequest(request);
            if (result.inspection !== undefined) {
                setInspection(result.inspection);
                if (mode === 'inspect') {
                    mergeInspection(result.inspection);
                }
            }
            lastInspectedPath.current = formToUse.casePath.trim();
            if (result.error !== undefined) {
                setError(result.error);
            }
        } catch (previewError) {
            setPreview(undefined);
            setPreviewConfirmed(false);
            setPreviewedRequest(undefined);
            setError(previewError instanceof Error ? previewError.message : String(previewError));
        } finally {
            requestInFlight.current = false;
            setBusy(undefined);
        }
    };

    const browse = async (): Promise<void> => {
        if (props.onBrowse === undefined) {
            return;
        }
        try {
            const picked = await props.onBrowse();
            if (picked === undefined || picked.trim().length === 0) {
                return;
            }
            const next = { ...form, casePath: picked };
            setForm(next);
            setInspection(undefined);
            resetPreview();
            await runRequest('inspect', next);
        } catch (browseError) {
            setError(browseError instanceof Error ? browseError.message : String(browseError));
        }
    };

    const installDependencies = async (): Promise<void> => {
        if (props.onInstallDependencies === undefined || busy !== undefined) {
            return;
        }
        setBusy('install');
        setError(undefined);
        try {
            const installed = await props.onInstallDependencies();
            if (installed) {
                await runRequest('inspect', form);
            } else {
                setError(
                    'The CFD reader stack is still missing. Install foam2dolfinx in the selected environment, then read the case again.'
                );
            }
        } catch (installError) {
            setError(installError instanceof Error ? installError.message : String(installError));
        } finally {
            setBusy(undefined);
        }
    };

    const runApply = async (): Promise<void> => {
        if (previewedRequest === undefined || preview === undefined || !previewConfirmed) {
            setError('Preview the import before applying it.');
            return;
        }
        if (requestInFlight.current) {
            return;
        }
        if (props.workingDirectory === undefined) {
            setError('Save the FESTIM project first; the CFD import writes its files next to the project file.');
            return;
        }
        if (previewedState !== undefined && JSON.stringify(props.state) !== previewedState) {
            resetPreview();
            setError('The case changed since the preview; preview the import again.');
            return;
        }
        const request = buildCfdApplyRequest(props.state, form, props.workingDirectory, props.projectPath);
        if (JSON.stringify(request) !== JSON.stringify(previewedRequest)) {
            resetPreview();
            setError('The import settings changed since the preview; preview the import again.');
            return;
        }
        requestInFlight.current = true;
        setBusy('apply');
        setError(undefined);
        try {
            const result = await props.apply(request);
            setApplyResult(result);
            if (result.success) {
                const producer = props.prefill?.producer;
                const entry = result.state?.cfd?.[0];
                if (
                    producer &&
                    entry &&
                    form.casePath === props.prefill?.foamFile &&
                    Number(form.sourceTime) === props.prefill?.sourceTime
                ) {
                    entry.producer = producer;
                }
                props.onApplied(result);
            } else {
                setError(result.error ?? 'The CFD import apply failed.');
            }
        } catch (applyError) {
            setError(applyError instanceof Error ? applyError.message : String(applyError));
        } finally {
            requestInFlight.current = false;
            setBusy(undefined);
        }
    };

    const explainWithAi = async (): Promise<void> => {
        if (preview === undefined || props.onExplainWithAi === undefined) {
            return;
        }
        try {
            await props.onExplainWithAi(buildCfdExplainEvidence(preview, form, props.state));
        } catch (explainError) {
            setError(explainError instanceof Error ? explainError.message : String(explainError));
        }
    };

    const localIssues = validateCfdHandoffForm(props.state, form, {
        requireWorkingDirectory: true,
        workingDirectory: props.workingDirectory
    });
    const meshIssues = localIssues.filter((issue) => issue.path === 'mesh' || issue.path === 'mesh.0');
    const caseIssues = localIssues.filter((issue) => issue.path?.startsWith('cfd.casePath') || issue.path?.startsWith('cfd.sourceTime'));
    const fieldIssues = localIssues.filter(
        (issue) =>
            issue.path?.startsWith('cfd.velocity') ||
            issue.path?.startsWith('cfd.temperature') ||
            issue.path?.startsWith('cfd.turbulentViscosity')
    );
    const sourceIssues = localIssues.filter((issue) => issue.path?.startsWith('cfd.source.'));
    const diffusivityIssues = localIssues.filter(
        (issue) =>
            issue.path?.startsWith('cfd.materialId') ||
            issue.path?.startsWith('cfd.speciesId') ||
            issue.path?.startsWith('cfd.turbulentSchmidtNumber') ||
            issue.path?.startsWith('cfd.stabilizationDelta')
    );
    const blockedReason = cfdApplyBlockedReason(props.state, form, preview, props.workingDirectory, previewConfirmed);
    const canPreview = busy === undefined && form.casePath.trim().length > 0;
    const canApply = busy === undefined && applyResult?.success !== true && blockedReason === undefined;
    const hasDiffusivityTarget = hasEligibleCfdDiffusivityTarget(props.state);
    const materialOptions = eligibleCfdMaterials(props.state).map((material) => ({
        value: String(material.id),
        label: `${material.name} (#${material.id})`
    }));
    const selectedMaterialId = Number(form.materialId);
    if (
        form.materialId.trim().length > 0 &&
        !materialOptions.some((option) => option.value === form.materialId) &&
        props.state.materials.some((material) => material.id === selectedMaterialId)
    ) {
        const material = props.state.materials.find((entry) => entry.id === selectedMaterialId);
        materialOptions.unshift({
            value: form.materialId,
            label: `${material?.name ?? 'Material'} (#${form.materialId}; missing D_0/E_D)`
        });
    }
    const speciesOptions = eligibleCfdSpecies(props.state, selectedMaterialId).map((species) => ({
        value: String(species.id),
        label: `${species.name} (#${species.id})`
    }));
    const selectedSpeciesId = Number(form.speciesId);
    if (
        form.speciesId.trim().length > 0 &&
        !speciesOptions.some((option) => option.value === form.speciesId) &&
        props.state.species.some((species) => species.id === selectedSpeciesId)
    ) {
        const species = props.state.species.find((entry) => entry.id === selectedSpeciesId);
        speciesOptions.unshift({
            value: form.speciesId,
            label: `${species?.name ?? 'Species'} (#${form.speciesId}; no D_0/E_D)`
        });
    }
    const mobileSpeciesOptions = props.state.species
        .filter((species) => species.mobile === true)
        .map((species) => ({ value: String(species.id), label: `${species.name} (#${species.id})` }));
    const volumeOptions = props.state.subdomains
        .filter((entry) => entry.kind === 'volume')
        .map((volume) => ({ value: String(volume.id), label: `Volume ${volume.id}` }));
    const regionOptions = (inspection?.regions ?? []).map((region) => ({ value: region, label: region }));
    const regionVisible = regionOptions.length > 1;
    const timeOptions = [
        { value: '', label: 'Latest' },
        ...(inspection?.times ?? []).map((time) => ({ value: String(time), label: `${time} s` }))
    ];
    if (form.sourceTime.trim().length > 0 && !timeOptions.some((option) => option.value === form.sourceTime)) {
        timeOptions.push({ value: form.sourceTime, label: `${form.sourceTime} s` });
    }
    const caseLabel = form.casePath.trim().length > 0 ? caseBasename(form.casePath) : 'No case selected';
    const timeLabel = form.sourceTime.trim().length > 0 ? `t = ${form.sourceTime.trim()} s` : 'latest time';
    const missingDependency = preview?.findings.some((finding) => finding.code === 'cfd.missing-dependency') ?? false;
    const statusSummary =
        busy === 'inspect'
            ? 'Reading case...'
            : busy === 'preview'
              ? 'Previewing...'
              : busy === 'apply'
                ? 'Applying...'
                : busy === 'install'
                  ? 'Installing foam2dolfinx...'
                  : applyResult?.success === true
                    ? `Imported ${applyResult.checkpointFile !== undefined ? caseBasename(applyResult.checkpointFile) : 'the CFD fields'}`
                    : preview !== undefined
                      ? summarizeCfdPreview(preview)
                      : summarizeCfdInspection(inspection);
    const footerStatus = `${caseLabel} · ${timeLabel} · ${statusSummary}`;
    const patches = preview?.patches ?? inspection?.patches ?? [];
    const meshCellType = inspection?.cellType;
    const meshDimension = props.state.mesh[0]?.meshDimension ?? 3;
    const mixedCells = inspection?.success === true && inspection.cellType === null;

    const footer = (
        <React.Fragment>
            <div className="festim-cfd-footer-status" role="status" aria-live="polite">
                {footerStatus}
            </div>
            <button type="button" className="theia-button secondary" onClick={props.onCancel} disabled={busy === 'apply'}>
                Cancel
            </button>
            <button
                type="button"
                className="theia-button secondary"
                onClick={() => void runRequest('preview', form)}
                disabled={!canPreview}
            >
                {busy === 'preview' ? 'Previewing...' : 'Preview'}
            </button>
            <Tooltip content={blockedReason ?? 'Write the XDMF mesh and HDF5 checkpoint, then adopt the updated case.'} position="top">
                <button type="button" className="theia-button primary" onClick={() => void runApply()} disabled={!canApply}>
                    {busy === 'apply' ? 'Applying...' : 'Apply'}
                </button>
            </Tooltip>
        </React.Fragment>
    );

    return (
        <NukeDialog
            title="Import OpenFOAM fields"
            onClose={props.onCancel}
            footer={footer}
            maxWidth={760}
            className="festim-cfd-handoff-dialog"
            bodyClassName="festim-handoff-body"
        >
            <p className="festim-hint">Same-mesh velocity, temperature, turbulent viscosity, and source fields</p>
            <p className="festim-hint">
                Reads a <code>.foam</code> case into the FESTIM mesh and maps velocity, temperature, turbulent viscosity, and an optional
                source field. The import writes an XDMF mesh and one HDF5 checkpoint; it never runs OpenFOAM or FESTIM and never saves the
                project.
            </p>

            {props.workingDirectory === undefined && (
                <p className="festim-handoff-warning" role="status">
                    Save the FESTIM project before applying; the import needs the project directory for its XDMF and HDF5 writes. Read case
                    and Preview stay available.
                </p>
            )}

            <div className="festim-cfd-sections">
                <NukeSection title="Case" icon="file">
                    <NukeFormRow label="OpenFOAM case (.foam)" hint="Pick the .foam marker file; the case directory beside it is read.">
                        <div className="festim-cfd-case-row">
                            <input
                                className="theia-input festim-text-input"
                                type="text"
                                aria-label="OpenFOAM case path"
                                placeholder="channel.foam"
                                value={form.casePath}
                                onChange={(event) => updateForm({ casePath: event.target.value }, true)}
                                onBlur={() => {
                                    const candidate = form.casePath.trim();
                                    if (busy === undefined && candidate.length > 0 && candidate !== lastInspectedPath.current) {
                                        void runRequest('inspect', form);
                                    }
                                }}
                            />
                            {props.onBrowse !== undefined && (
                                <button
                                    type="button"
                                    className="theia-button secondary"
                                    onClick={() => void browse()}
                                    disabled={busy !== undefined}
                                >
                                    Browse…
                                </button>
                            )}
                            <button
                                type="button"
                                className="theia-button secondary"
                                onClick={() => void runRequest('inspect', form)}
                                disabled={!canPreview || busy === 'inspect'}
                            >
                                {busy === 'inspect' ? 'Reading...' : 'Read case'}
                            </button>
                        </div>
                    </NukeFormRow>
                    <div className="festim-cfd-grid two-column">
                        <NukeFormRow label="Time" hint="Blank selects the latest field snapshot.">
                            <NukeSelect
                                ariaLabel="CFD source time"
                                value={form.sourceTime}
                                options={timeOptions}
                                onChange={(value) => updateForm({ sourceTime: value })}
                            />
                        </NukeFormRow>
                        {regionVisible ? (
                            <NukeFormRow label="Region" hint="OpenFOAM region read from the case.">
                                <NukeSelect
                                    ariaLabel="CFD region"
                                    value={form.region}
                                    options={regionOptions}
                                    onChange={(value) => updateForm({ region: value })}
                                />
                            </NukeFormRow>
                        ) : (
                            <NukeFormRow label="Region" hint="The case exposes a single region.">
                                <span>{inspection?.regions[0] ?? (form.region || 'default')}</span>
                            </NukeFormRow>
                        )}
                    </div>
                    {inspection === undefined && <p className="festim-hint">Read the case to populate times, regions, and fields.</p>}
                    {inspection !== undefined && !inspection.success && (
                        <p className="festim-handoff-error" role="alert">
                            {inspection.error ?? 'The case could not be inspected.'}
                        </p>
                    )}
                    <IssueList issues={caseIssues} label="CFD case issues" />
                </NukeSection>

                <NukeSection title="Mesh" icon="festim-mesh">
                    {inspection === undefined ? (
                        <p className="festim-hint">Read the case to inspect its cell type and count.</p>
                    ) : inspection.success ? (
                        <p className="festim-hint">
                            {meshCellType ?? 'mixed'} · {inspection.cellCount} cells · {meshDimension}D
                        </p>
                    ) : (
                        <p className="festim-handoff-error" role="alert">
                            {inspection.error ?? 'The case mesh could not be read.'}
                        </p>
                    )}
                    {mixedCells && (
                        <p className="festim-handoff-error" role="alert">
                            This case mixes cell types; only a single hexahedron or tetrahedron mesh is supported. Apply stays disabled.
                        </p>
                    )}
                    {props.state.mesh.length === 0 ? (
                        <p className="festim-hint">The CFD mesh will be attached as the FESTIM mesh.</p>
                    ) : meshIssues.length === 0 ? (
                        <p className="festim-hint">The existing CFD mesh is reused; only fields are updated.</p>
                    ) : (
                        <p className="festim-handoff-error" role="alert">
                            A different existing mesh blocks the import. Create a new FESTIM project for this CFD case; the import never
                            replaces a mesh.
                        </p>
                    )}
                    <IssueList issues={meshIssues} label="CFD target mesh issues" />
                </NukeSection>

                <NukeSection title="Fields" icon="symbol-field">
                    <div className="festim-cfd-grid">
                        <NukeFormRow label="Velocity field" hint="Required; read as a vector checkpoint.">
                            <NukeSelect
                                ariaLabel="CFD velocity field"
                                value={form.velocityField}
                                options={requiredFieldOptions(inspection, 'velocity', form.velocityField)}
                                onChange={(value) => updateForm({ velocityField: value })}
                            />
                        </NukeFormRow>
                        <NukeFormRow label="Temperature field" hint="Required for the D_eff calculation.">
                            <NukeSelect
                                ariaLabel="CFD temperature field"
                                value={form.temperatureField}
                                options={requiredFieldOptions(inspection, 'temperature', form.temperatureField)}
                                onChange={(value) => updateForm({ temperatureField: value })}
                            />
                        </NukeFormRow>
                        <NukeFormRow label="Turbulent viscosity field" hint="Required; `nut` feeds D_eff and is not a material value.">
                            <NukeSelect
                                ariaLabel="CFD turbulent viscosity field"
                                value={form.turbulentViscosityField}
                                options={requiredFieldOptions(inspection, 'turbulentViscosity', form.turbulentViscosityField)}
                                onChange={(value) => updateForm({ turbulentViscosityField: value })}
                            />
                        </NukeFormRow>
                    </div>
                    <NukeFormRow label="Source field" hint="Optional scalar field imported as a particle or heat source checkpoint.">
                        <NukeSelect
                            ariaLabel="CFD source field"
                            value={form.sourceEnabled ? form.sourceField : ''}
                            options={sourceSelectOptions(inspection, form.sourceField)}
                            onChange={(value) => {
                                if (value.trim().length === 0) {
                                    updateForm({ sourceEnabled: false, sourceField: '' });
                                    return;
                                }
                                updateForm({
                                    sourceEnabled: true,
                                    sourceField: value,
                                    sourceName: form.sourceName.trim().length > 0 ? form.sourceName : value
                                });
                            }}
                        />
                    </NukeFormRow>
                    {form.sourceEnabled && (
                        <React.Fragment>
                            <div className="festim-cfd-grid">
                                <NukeFormRow label="Source kind">
                                    <NukeSelect
                                        ariaLabel="CFD source kind"
                                        value={form.sourceKind}
                                        options={[
                                            { value: 'particle', label: 'Particle source' },
                                            { value: 'heat', label: 'Heat source' }
                                        ]}
                                        onChange={(value) => {
                                            const kind = value as CfdSourceKind;
                                            const defaultUnit = kind === 'heat' ? 'W/m^3' : '1/m^3/s';
                                            const otherUnit = kind === 'heat' ? '1/m^3/s' : 'W/m^3';
                                            updateForm({
                                                sourceKind: kind,
                                                sourceUnit: form.sourceUnit === otherUnit ? defaultUnit : form.sourceUnit
                                            });
                                        }}
                                    />
                                </NukeFormRow>
                                <NukeFormRow label="Source name" hint="Stored checkpoint function name for the source field.">
                                    <input
                                        className="theia-input festim-text-input"
                                        type="text"
                                        aria-label="CFD source checkpoint name"
                                        value={form.sourceName}
                                        onChange={(event) => updateForm({ sourceName: event.target.value })}
                                    />
                                </NukeFormRow>
                                <NukeFormRow label="Unit">
                                    <input
                                        className="theia-input festim-text-input"
                                        type="text"
                                        aria-label="CFD source unit"
                                        value={form.sourceUnit}
                                        onChange={(event) => updateForm({ sourceUnit: event.target.value })}
                                    />
                                </NukeFormRow>
                                <NukeFormRow label="Scale" hint="Positive multiplier from the case field to the target unit.">
                                    <input
                                        className="theia-input festim-number-input"
                                        type="text"
                                        inputMode="decimal"
                                        aria-label="CFD source scale"
                                        value={form.sourceScale}
                                        onChange={(event) => updateForm({ sourceScale: event.target.value })}
                                    />
                                </NukeFormRow>
                                {form.sourceKind === 'particle' && (
                                    <NukeFormRow label="Target species">
                                        <NukeSelect
                                            ariaLabel="CFD source species"
                                            value={form.sourceSpeciesId}
                                            options={mobileSpeciesOptions}
                                            placeholder="Select a mobile species"
                                            onChange={(value) => updateForm({ sourceSpeciesId: value })}
                                        />
                                    </NukeFormRow>
                                )}
                                <NukeFormRow label="Target volume">
                                    <NukeSelect
                                        ariaLabel="CFD source volume"
                                        value={form.sourceVolumeId}
                                        options={volumeOptions}
                                        placeholder="Select a volume"
                                        onChange={(value) => updateForm({ sourceVolumeId: value })}
                                    />
                                </NukeFormRow>
                            </div>
                            <IssueList issues={sourceIssues} label="CFD source issues" />
                        </React.Fragment>
                    )}
                    <IssueList issues={fieldIssues} label="CFD field issues" />
                </NukeSection>

                <NukeSection title="Diffusivity" icon="symbol-operator">
                    {!hasDiffusivityTarget ? (
                        <p className="festim-cfd-action-note" role="status">
                            {CFD_DIFFUSIVITY_ACTION}
                        </p>
                    ) : (
                        <React.Fragment>
                            <div className="festim-cfd-grid two-column">
                                <NukeFormRow label="Material" hint="Materials with D_0/E_D for a mobile species.">
                                    <NukeSelect
                                        ariaLabel="CFD diffusivity material"
                                        value={form.materialId}
                                        options={materialOptions}
                                        placeholder="Select a material"
                                        onChange={(value) => {
                                            const species = eligibleCfdSpecies(props.state, Number(value))[0];
                                            updateForm({
                                                materialId: value,
                                                speciesId: species !== undefined ? String(species.id) : ''
                                            });
                                        }}
                                    />
                                </NukeFormRow>
                                <NukeFormRow label="Species" hint="The mobile species the material diffuses.">
                                    <NukeSelect
                                        ariaLabel="CFD diffusivity species"
                                        value={form.speciesId}
                                        options={speciesOptions}
                                        placeholder="Select a mobile species"
                                        onChange={(value) => updateForm({ speciesId: value })}
                                    />
                                </NukeFormRow>
                                <NukeFormRow label="Turbulent Schmidt number" hint="Sc_t; must be greater than 0.">
                                    <input
                                        className="theia-input festim-number-input"
                                        type="text"
                                        inputMode="decimal"
                                        aria-label="Turbulent Schmidt number"
                                        value={form.turbulentSchmidtNumber}
                                        onChange={(event) => updateForm({ turbulentSchmidtNumber: event.target.value })}
                                    />
                                </NukeFormRow>
                                <NukeFormRow label="Stabilization delta" hint="delta; must be greater than or equal to 0.">
                                    <input
                                        className="theia-input festim-number-input"
                                        type="text"
                                        inputMode="decimal"
                                        aria-label="Stabilization delta"
                                        value={form.stabilizationDelta}
                                        onChange={(event) => updateForm({ stabilizationDelta: event.target.value })}
                                    />
                                </NukeFormRow>
                            </div>
                            <NukeCheckbox
                                checked={form.includeStabilization}
                                onChange={(checked) => updateForm({ includeStabilization: checked })}
                                ariaLabel="Include the delta h velocity stabilization term in D_eff"
                            >
                                Include the delta · h · |U| stabilization term
                            </NukeCheckbox>
                            <p className="festim-cfd-diffusivity-formula">
                                D_eff = D_fickian(T) + nut/Sc_t {form.includeStabilization ? '+ delta · h · |U|' : ''}
                            </p>
                            <p className="festim-hint">
                                D_fickian uses the selected material D_0/E_D. D_eff is written as an HDF5 checkpoint and read by the
                                material (`F.Material(D=D_eff)`); the Arrhenius pair stays in the case for the calculation and provenance.
                            </p>
                            {props.onOpenMaterials !== undefined && diffusivityIssues.length > 0 && (
                                <button type="button" className="theia-button secondary" onClick={() => props.onOpenMaterials?.()}>
                                    Open Materials
                                </button>
                            )}
                        </React.Fragment>
                    )}
                    <IssueList issues={diffusivityIssues} label="CFD diffusivity issues" />
                </NukeSection>

                <NukeSection title="Patches" icon="location">
                    <p className="festim-hint">
                        Patches are written as surface tags. Map inlet/outlet/wall in Boundary Conditions after import.
                    </p>
                    <PatchTable patches={patches} />
                </NukeSection>

                <NukeSection title="Preview" icon="preview">
                    {preview === undefined ? (
                        <p className="festim-hint">Preview the import to see field ranges, patches, findings, and the planned changes.</p>
                    ) : (
                        <CfdHandoffPreviewDetails preview={preview} />
                    )}
                    {preview !== undefined && props.onExplainWithAi !== undefined && (
                        <div className="festim-inline-controls festim-cfd-explain">
                            <button
                                type="button"
                                className="theia-button secondary"
                                onClick={() => void explainWithAi()}
                                disabled={busy !== undefined}
                            >
                                Explain CFD import
                            </button>
                            <span className="festim-hint">
                                Ask NukeAI to explain this preview from its field ranges, D_eff inputs, patch mapping, and findings.
                            </span>
                        </div>
                    )}
                    {missingDependency && props.onInstallDependencies !== undefined && (
                        <div className="festim-inline-controls festim-cfd-install">
                            <button
                                type="button"
                                className="theia-button secondary"
                                onClick={() => void installDependencies()}
                                disabled={busy !== undefined}
                            >
                                {busy === 'install' ? 'Installing...' : 'Install foam2dolfinx'}
                            </button>
                            <span className="festim-hint">
                                Opens the Nuke Core installer in a terminal; read the case again when it finishes.
                            </span>
                        </div>
                    )}
                </NukeSection>
            </div>

            {error !== undefined && (
                <p className="festim-handoff-error" role="alert">
                    {error}
                </p>
            )}
        </NukeDialog>
    );
}
