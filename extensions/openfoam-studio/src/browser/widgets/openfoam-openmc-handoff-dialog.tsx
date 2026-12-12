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
 * OpenMC-to-FFN nuclear-data handoff dialog.
 *
 * A one-shot import, not a nuclear-data editor: point at an OpenMC statepoint
 * and model, choose the energy/delayed group structure and domain-to-zone
 * rows, preview the conversion, then apply to a patched `.nuke-openfoam`
 * copy. Apply never overwrites the original project and never runs a solver.
 *
 * @module openfoam-studio/browser/widgets
 */

import * as React from '@theia/core/shared/react';
import { NukeCheckbox, NukeDialog, NukeFormRow, NukeSection, NukeSelect, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type {
    DiscoverFfnOpenMcDomainsResult,
    FfnOpenMcApplyResult,
    FfnOpenMcHandoffRequest,
    FfnOpenMcPreviewResult
} from '../../common/openfoam-studio-protocol';
import type { OpenFOAMFinding } from '../../common/openfoam-state-schema';
import { artifactDisplay } from './openfoam-dashboard-model';
import {
    buildDiscoverDomainsRequest,
    buildOpenMcHandoffRequest,
    createOpenMcHandoffForm,
    createOpenMcHandoffZoneRow,
    formatOpenMcRange,
    openMcHandoffApplyGate,
    openMcZoneRowsFromDomains,
    OPENMC_HANDOFF_MAX_SCATTERING_ORDER,
    OPENMC_HANDOFF_MIN_SCATTERING_ORDER,
    patchedOpenMcProjectFile,
    previewHasErrors,
    summarizeOpenMcHandoff,
    validateOpenMcHandoffForm
} from './openfoam-openmc-handoff-model';
import type {
    OpenMcHandoffDomainType,
    OpenMcHandoffForm,
    OpenMcHandoffPrefill,
    OpenMcHandoffZoneRow
} from './openfoam-openmc-handoff-model';

/** Props for {@link OpenFOAMOpenMcHandoffDialog}. */
export interface OpenFOAMOpenMcHandoffDialogProps {
    /** Active project file; the handoff source. */
    projectFile: string;
    /** Workspace root used to resolve relative paths. */
    workingDirectory?: string;
    /** Optional source paths supplied by the OpenMC Studio sender. */
    prefill?: OpenMcHandoffPrefill;
    /** Close without writing anything. */
    onCancel(): void;
    /** Adopt a successful apply result and close. */
    onApplied(result: FfnOpenMcApplyResult): void;
    /** Read-only preview through the backend. */
    preview(request: FfnOpenMcHandoffRequest): Promise<FfnOpenMcPreviewResult>;
    /** Apply the handoff and write the patched copy. */
    apply(request: FfnOpenMcHandoffRequest): Promise<FfnOpenMcApplyResult>;
    /** Discover OpenMC domains for the entered model/statepoint. */
    discoverDomains(request: {
        modelDirectory?: string;
        statepointPath?: string;
        workingDirectory?: string;
    }): Promise<DiscoverFfnOpenMcDomainsResult>;
}

/** Domain-kind options for one zone row. */
const DOMAIN_TYPE_OPTIONS = [
    { value: '', label: 'Auto-detect' },
    { value: 'cell', label: 'Cell' },
    { value: 'material', label: 'Material' },
    { value: 'universe', label: 'Universe' }
];

/** Scattering matrix order options. */
const SCATTERING_ORDER_OPTIONS = Array.from(
    { length: OPENMC_HANDOFF_MAX_SCATTERING_ORDER - OPENMC_HANDOFF_MIN_SCATTERING_ORDER + 1 },
    (_, index) => {
        const order = OPENMC_HANDOFF_MIN_SCATTERING_ORDER + index;
        return { value: String(order), label: `P${order}` };
    }
);

/** Render one backend finding with its code and suggested fix. */
function FindingRow(props: { finding: OpenFOAMFinding }): React.ReactElement {
    const finding = props.finding;
    return (
        <li className={`openfoam-finding severity-${finding.severity}`}>
            <div className="openfoam-finding-head">
                <span className={`nuke-badge openfoam-severity severity-${finding.severity}`}>{finding.severity}</span>
                <code className="openfoam-finding-code">{finding.code}</code>
            </div>
            <span className="openfoam-finding-message">{finding.message}</span>
            {finding.suggestion !== undefined && <span className="openfoam-finding-suggestion">{finding.suggestion}</span>}
            {finding.path !== undefined && <span className="openfoam-finding-path">{finding.path}</span>}
        </li>
    );
}

/** Render a finding list with the shared tone and live-region contract. */
function FindingList(props: { findings: readonly OpenFOAMFinding[]; label: string }): React.ReactElement | undefined {
    if (props.findings.length === 0) {
        return undefined;
    }
    const hasError = props.findings.some((finding) => finding.severity === 'error');
    return (
        <div role={hasError ? 'alert' : 'status'}>
            <ul className={`openfoam-findings${hasError ? ' has-error' : ''}`} aria-label={props.label}>
                {props.findings.map((finding, index) => (
                    <FindingRow key={`${finding.code}-${index}`} finding={finding} />
                ))}
            </ul>
        </div>
    );
}

/** Render the converted zone table with group counts and value ranges. */
function PreviewZoneTable(props: { preview: FfnOpenMcPreviewResult }): React.ReactElement {
    if (props.preview.zones.length === 0) {
        return <p className="openfoam-hint">The preview converted no zones.</p>;
    }
    return (
        <div className="openfoam-table-scroll" tabIndex={0} aria-label="OpenMC handoff zone preview">
            <table className="openfoam-table openfoam-openmc-table">
                <caption className="openfoam-table-caption">Converted zones with group counts and min / max / mean ranges</caption>
                <thead>
                    <tr>
                        <th scope="col">Zone</th>
                        <th scope="col">Fuel fraction</th>
                        <th scope="col">Energy groups</th>
                        <th scope="col">Delayed groups</th>
                        <th scope="col">Removal Σ (min / max / mean)</th>
                        <th scope="col">ν-fission Σ (min / max / mean)</th>
                        <th scope="col">Diffusion D (min / max / mean)</th>
                    </tr>
                </thead>
                <tbody>
                    {props.preview.zones.map((zone) => (
                        <tr key={zone.zone}>
                            <th scope="row">{zone.zone}</th>
                            <td>{Number(zone.fuelFraction.toPrecision(3)).toString()}</td>
                            <td>{zone.energyGroups}</td>
                            <td>{zone.precGroups}</td>
                            <td>{formatOpenMcRange(zone.removalXS)}</td>
                            <td>{formatOpenMcRange(zone.nuFissionXS)}</td>
                            <td>{formatOpenMcRange(zone.diffusionCoefficient)}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

/**
 * Render the OpenMC nuclear-data handoff dialog.
 */
export function OpenFOAMOpenMcHandoffDialog(props: OpenFOAMOpenMcHandoffDialogProps): React.ReactElement {
    const [form, setForm] = React.useState<OpenMcHandoffForm>(() => createOpenMcHandoffForm(props.projectFile, props.prefill));
    const [preview, setPreview] = React.useState<FfnOpenMcPreviewResult | undefined>();
    const [previewing, setPreviewing] = React.useState(false);
    const [applying, setApplying] = React.useState(false);
    const [discovering, setDiscovering] = React.useState(false);
    const [discovery, setDiscovery] = React.useState<DiscoverFfnOpenMcDomainsResult | undefined>();
    const [discoveryError, setDiscoveryError] = React.useState<string | undefined>();
    const [error, setError] = React.useState<string | undefined>();
    const nextRowKey = React.useRef(1);

    const validation = validateOpenMcHandoffForm(form);
    const invalid = new Set(
        validation.filter((finding) => finding.severity === 'error' && finding.path !== undefined).map((finding) => finding.path as string)
    );

    const updateForm = (updates: Partial<OpenMcHandoffForm>): void => {
        setForm((current) => ({ ...current, ...updates }));
        setPreview(undefined);
        setError(undefined);
    };

    const updateZone = (key: string, updates: Partial<Omit<OpenMcHandoffZoneRow, 'key'>>): void => {
        updateForm({ zones: form.zones.map((row) => (row.key === key ? { ...row, ...updates } : row)) });
    };

    const addZone = (): void => {
        nextRowKey.current += 1;
        updateForm({ zones: [...form.zones, createOpenMcHandoffZoneRow(`zone-row-${nextRowKey.current}`)] });
    };

    const removeZone = (key: string): void => {
        updateForm({ zones: form.zones.filter((row) => row.key !== key) });
    };

    /** Discover OpenMC domains and replace the zone rows with candidates. */
    const runDiscovery = async (): Promise<void> => {
        setDiscovering(true);
        setDiscovery(undefined);
        setDiscoveryError(undefined);
        try {
            const result = await props.discoverDomains(buildDiscoverDomainsRequest(form, props.workingDirectory));
            setDiscovery(result);
            if (result.success && result.domains.length > 0) {
                nextRowKey.current = result.domains.length;
                setForm((current) => ({ ...current, zones: openMcZoneRowsFromDomains(result.domains) }));
                setPreview(undefined);
                setError(undefined);
            } else if (result.error !== undefined) {
                setDiscoveryError(result.error);
            }
        } catch (discoveryFailure) {
            setDiscoveryError(discoveryFailure instanceof Error ? discoveryFailure.message : String(discoveryFailure));
        } finally {
            setDiscovering(false);
        }
    };

    const runPreview = async (): Promise<void> => {
        setPreviewing(true);
        setError(undefined);
        setPreview(undefined);
        try {
            const { request, findings } = buildOpenMcHandoffRequest(form, { workingDirectory: props.workingDirectory });
            if (request === undefined) {
                setPreview({ success: false, zones: [], findings });
                setError(findings[0]?.message ?? 'Fix the handoff inputs before previewing.');
                return;
            }
            const result = await props.preview(request);
            setPreview(result);
            if (result.error !== undefined) {
                setError(result.error);
            }
        } catch (previewError) {
            setPreview(undefined);
            setError(previewError instanceof Error ? previewError.message : String(previewError));
        } finally {
            setPreviewing(false);
        }
    };

    const runApply = async (): Promise<void> => {
        const { request } = buildOpenMcHandoffRequest(form, { workingDirectory: props.workingDirectory });
        if (request === undefined) {
            setError('Fix the handoff inputs before applying.');
            return;
        }
        setApplying(true);
        setError(undefined);
        try {
            const result = await props.apply(request);
            if (result.success) {
                props.onApplied(result);
            } else {
                setError(result.error ?? 'The OpenMC handoff could not be applied.');
                setPreview((current) =>
                    current === undefined ? undefined : { ...current, success: false, findings: [...current.findings, ...result.findings] }
                );
            }
        } catch (applyError) {
            setError(applyError instanceof Error ? applyError.message : String(applyError));
        } finally {
            setApplying(false);
        }
    };

    const applyGate = openMcHandoffApplyGate({ preview, previewing, applying });
    const previewReady = preview !== undefined && preview.success && !previewHasErrors(preview);
    const patchedProject = patchedOpenMcProjectFile(form.projectFile.trim());
    const patchedDisplay = artifactDisplay(patchedProject);
    const footer = (
        <React.Fragment>
            <button type="button" className="theia-button secondary" onClick={props.onCancel} disabled={applying}>
                Cancel
            </button>
            <button type="button" className="theia-button secondary" onClick={() => void runPreview()} disabled={previewing || applying}>
                {previewing ? 'Previewing…' : 'Preview'}
            </button>
            <Tooltip content={applyGate.reason ?? 'Write the patched project copy with the converted nuclear data.'} position="top">
                <button type="button" className="theia-button primary" onClick={() => void runApply()} disabled={!applyGate.enabled}>
                    {applying ? 'Applying…' : 'Apply'}
                </button>
            </Tooltip>
        </React.Fragment>
    );

    return (
        <NukeDialog
            title="Import OpenMC nuclear data"
            onClose={props.onCancel}
            footer={footer}
            maxWidth={760}
            className="openfoam-openmc-dialog"
            bodyClassName="openfoam-openmc-body"
        >
            <p className="openfoam-openmc-subtitle">
                Convert an OpenMC statepoint into foamForNuclear nuclear data for the active project. Preview reads the statepoint only;
                Apply writes a patched <code>.nuke-openfoam</code> copy and never overwrites the original or starts the solver.
            </p>

            <NukeSection title="OpenMC source" icon="file" className="openfoam-section">
                <div className="openfoam-openmc-grid">
                    <NukeFormRow label="Project file" hint="The patched copy is written beside this file; the original stays untouched.">
                        <input
                            className="theia-input openfoam-openmc-input"
                            type="text"
                            aria-label="OpenMC project file"
                            aria-invalid={invalid.has('projectFile') ? true : undefined}
                            value={form.projectFile}
                            onChange={(event) => updateForm({ projectFile: event.target.value })}
                        />
                    </NukeFormRow>
                    <NukeFormRow label="Statepoint file (.h5)" hint="Multi-group tallies from the OpenMC run.">
                        <input
                            className="theia-input openfoam-openmc-input"
                            type="text"
                            aria-label="OpenMC statepoint file"
                            placeholder="statepoint.100.h5"
                            aria-invalid={invalid.has('statepointPath') ? true : undefined}
                            value={form.statepointPath}
                            onChange={(event) => updateForm({ statepointPath: event.target.value })}
                        />
                    </NukeFormRow>
                    <NukeFormRow label="Model directory" hint="A directory with model.xml, or the legacy OpenMC XML set.">
                        <input
                            className="theia-input openfoam-openmc-input"
                            type="text"
                            aria-label="OpenMC model directory"
                            placeholder="openmc-model"
                            aria-invalid={invalid.has('modelDirectory') ? true : undefined}
                            value={form.modelDirectory}
                            onChange={(event) => updateForm({ modelDirectory: event.target.value })}
                        />
                    </NukeFormRow>
                    <NukeFormRow label="State name" hint="Name of the derived nuclear-data state.">
                        <input
                            className="theia-input openfoam-openmc-input"
                            type="text"
                            aria-label="Nuclear-data state name"
                            aria-invalid={invalid.has('stateName') ? true : undefined}
                            value={form.stateName}
                            onChange={(event) => updateForm({ stateName: event.target.value })}
                        />
                    </NukeFormRow>
                </div>
            </NukeSection>

            <NukeSection title="Groups" icon="list-ordered" className="openfoam-section">
                <div className="openfoam-openmc-grid">
                    <NukeFormRow label="Energy group edges (eV)" hint="Comma- or space-separated, finite and strictly increasing.">
                        <input
                            className="theia-input openfoam-openmc-input"
                            type="text"
                            aria-label="Energy group edges"
                            aria-invalid={invalid.has('energyGroupEdges') ? true : undefined}
                            value={form.energyGroupEdges}
                            onChange={(event) => updateForm({ energyGroupEdges: event.target.value })}
                        />
                    </NukeFormRow>
                    <NukeFormRow label="Delayed neutron groups" hint="Positive unique indices, for example 1,2,3,4,5,6.">
                        <input
                            className="theia-input openfoam-openmc-input"
                            type="text"
                            aria-label="Delayed neutron groups"
                            aria-invalid={invalid.has('delayedGroups') ? true : undefined}
                            value={form.delayedGroups}
                            onChange={(event) => updateForm({ delayedGroups: event.target.value })}
                        />
                    </NukeFormRow>
                    <NukeFormRow label="Scattering matrix order" hint="Requested Pn scattering matrix order.">
                        <NukeSelect
                            ariaLabel="Scattering matrix order"
                            value={form.scatteringOrder}
                            options={SCATTERING_ORDER_OPTIONS}
                            onChange={(value) => updateForm({ scatteringOrder: value })}
                        />
                    </NukeFormRow>
                    <NukeFormRow label="Prompt fission" hint="Use prompt nu-fission cross sections.">
                        <NukeCheckbox
                            checked={form.isPrompt}
                            onChange={(checked) => updateForm({ isPrompt: checked })}
                            ariaLabel="Use prompt nu-fission cross sections"
                        >
                            Use prompt nu-fission
                        </NukeCheckbox>
                    </NukeFormRow>
                </div>
            </NukeSection>

            <NukeSection title="Zones" icon="symbol-structure" className="openfoam-section">
                <div className="openfoam-openmc-block-head">
                    <p className="openfoam-hint">
                        Map each OpenMC cell, material, or universe onto a foamForNuclear zone. Auto-detect resolves the name across all
                        three domain kinds.
                    </p>
                    <div className="openfoam-openmc-actions">
                        <Tooltip
                            content="Read the model XML or statepoint summary and replace the zone rows with its cells, materials, and universes."
                            position="bottom"
                        >
                            <button
                                type="button"
                                className="theia-button secondary"
                                aria-label="Auto-detect domains"
                                aria-busy={discovering}
                                disabled={discovering || previewing || applying}
                                onClick={() => void runDiscovery()}
                            >
                                <i
                                    className={`codicon ${discovering ? 'codicon-sync codicon-spin' : 'codicon-search'}`}
                                    aria-hidden="true"
                                />
                                Auto-detect domains
                            </button>
                        </Tooltip>
                        <button type="button" className="theia-button secondary" onClick={addZone} disabled={previewing || applying}>
                            <i className="codicon codicon-add" aria-hidden="true" />
                            Add zone row
                        </button>
                    </div>
                </div>
                {discovering && (
                    <p className="openfoam-hint" role="status">
                        Reading OpenMC domains…
                    </p>
                )}
                {discoveryError !== undefined && (
                    <p className="openfoam-error" role="alert">
                        {discoveryError}
                    </p>
                )}
                {discovery !== undefined && discovery.success && discovery.domains.length === 0 && discoveryError === undefined && (
                    <p className="openfoam-hint" role="status">
                        No OpenMC domains were discovered.
                    </p>
                )}
                {discovery !== undefined && discovery.domains.length > 0 && (
                    <p className="openfoam-hint">
                        Replaced the zone rows with {discovery.domains.length} discovered domain
                        {discovery.domains.length === 1 ? '' : 's'}
                        {discovery.source !== undefined ? ` from ${discovery.source}` : ''}.
                    </p>
                )}
                {discovery !== undefined && <FindingList findings={discovery.findings} label="OpenMC domain discovery findings" />}
                {form.zones.length === 0 ? (
                    <p className="openfoam-error" role="alert">
                        At least one OpenMC domain selection is required.
                    </p>
                ) : (
                    <div className="openfoam-openmc-zone-list">
                        {form.zones.map((row, index) => (
                            <div className="openfoam-openmc-zone-row" key={row.key}>
                                <NukeFormRow label="Domain">
                                    <input
                                        className="theia-input openfoam-openmc-input"
                                        type="text"
                                        aria-label={`Zone row ${index + 1} domain`}
                                        placeholder="fuel"
                                        aria-invalid={invalid.has(`zones[${index}].domain`) ? true : undefined}
                                        value={row.domain}
                                        onChange={(event) => updateZone(row.key, { domain: event.target.value })}
                                    />
                                </NukeFormRow>
                                <NukeFormRow label="Domain type">
                                    <NukeSelect
                                        ariaLabel={`Zone row ${index + 1} domain type`}
                                        value={row.domainType}
                                        options={DOMAIN_TYPE_OPTIONS}
                                        onChange={(value) => updateZone(row.key, { domainType: value as OpenMcHandoffDomainType })}
                                    />
                                </NukeFormRow>
                                <NukeFormRow label="Zone">
                                    <input
                                        className="theia-input openfoam-openmc-input"
                                        type="text"
                                        aria-label={`Zone row ${index + 1} zone name`}
                                        placeholder="Fuel"
                                        aria-invalid={invalid.has(`zones[${index}].zone`) ? true : undefined}
                                        value={row.zone}
                                        onChange={(event) => updateZone(row.key, { zone: event.target.value })}
                                    />
                                </NukeFormRow>
                                <NukeFormRow label="Fuel fraction">
                                    <input
                                        className="theia-input openfoam-openmc-input"
                                        type="number"
                                        step="any"
                                        min="0"
                                        max="1"
                                        aria-label={`Zone row ${index + 1} fuel fraction`}
                                        aria-invalid={invalid.has(`zones[${index}].fuelFraction`) ? true : undefined}
                                        value={row.fuelFraction}
                                        onChange={(event) => updateZone(row.key, { fuelFraction: event.target.value })}
                                    />
                                </NukeFormRow>
                                <Tooltip content={`Remove zone row ${index + 1}.`} position="left">
                                    <button
                                        type="button"
                                        className="theia-button secondary openfoam-openmc-remove"
                                        aria-label={`Remove zone row ${index + 1}`}
                                        onClick={() => removeZone(row.key)}
                                        disabled={previewing || applying}
                                    >
                                        <i className="codicon codicon-trashcan" aria-hidden="true" />
                                    </button>
                                </Tooltip>
                            </div>
                        ))}
                    </div>
                )}
                <FindingList findings={validation} label="OpenMC handoff input findings" />
            </NukeSection>

            <NukeSection title="Preview" icon="preview" className="openfoam-section">
                {error !== undefined && (
                    <p className="openfoam-error" role="alert">
                        {error}
                    </p>
                )}
                {preview === undefined ? (
                    <p className="openfoam-hint" role="status">
                        Preview the statepoint to review the converted zones, group structure, and findings. Preview writes nothing.
                    </p>
                ) : (
                    <div className="openfoam-openmc-preview" aria-label="OpenMC nuclear-data preview">
                        <p className={`openfoam-result-title ${previewReady ? '' : 'is-error'}`} role={previewReady ? 'status' : 'alert'}>
                            <i className={`codicon codicon-${previewReady ? 'pass-filled' : 'error'}`} aria-hidden="true" />
                            {previewReady
                                ? `${summarizeOpenMcHandoff(preview)} ready to apply.`
                                : (preview.error ?? 'The preview reported error findings; fix the inputs and preview again.')}
                        </p>
                        <PreviewZoneTable preview={preview} />
                        <FindingList findings={preview.findings} label="OpenMC handoff preview findings" />
                        <div className="openfoam-openmc-planned">
                            <h4>Planned changes</h4>
                            <ul>
                                <li>
                                    Replace the project's nuclear data with state <code>{preview.stateName ?? form.stateName}</code> and{' '}
                                    {preview.zones.length} zone{preview.zones.length === 1 ? '' : 's'}.
                                </li>
                                <li>
                                    Write <code>{patchedDisplay.name}</code> beside the original project; the original file is not
                                    overwritten.
                                </li>
                                <li>Switch the dashboard to the patched project. No solver run is started.</li>
                            </ul>
                        </div>
                    </div>
                )}
            </NukeSection>
        </NukeDialog>
    );
}
