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
 * Pure form model for the OpenMC-to-FFN nuclear-data handoff dialog.
 *
 * The dialog edits strings; this module converts them into the backend
 * {@link FfnOpenMcHandoffRequest}, validates the group and zone selections,
 * and derives the preview/apply display values. Keeping the conversion here
 * makes the rules unit-testable without React or a Python environment.
 *
 * @module openfoam-studio/browser/widgets
 */

import * as path from 'path';
import type {
    DiscoverFfnOpenMcDomainsRequest,
    FfnOpenMcDomainCandidate,
    FfnOpenMcHandoffRequest,
    FfnOpenMcPreviewResult,
    FfnOpenMcRange
} from '../../common/openfoam-studio-protocol';
import type { OpenFOAMFinding } from '../../common/openfoam-state-schema';
import type { OpenFOAMActionGate } from './openfoam-dashboard-model';

/** Default nuclear-data state name written by the handoff. */
export const OPENMC_HANDOFF_DEFAULT_STATE_NAME = 'openmc';

/** Default energy group edges in eV (two edges, one group). */
export const OPENMC_HANDOFF_DEFAULT_ENERGY_GROUPS = '0, 0.625, 20e6';

/** Default delayed neutron group indices. */
export const OPENMC_HANDOFF_DEFAULT_DELAYED_GROUPS = '1,2,3,4,5,6';

/** Default scattering matrix order. */
export const OPENMC_HANDOFF_DEFAULT_SCATTERING_ORDER = '6';

/** Lowest and highest supported scattering matrix order. */
export const OPENMC_HANDOFF_MIN_SCATTERING_ORDER = 1;
export const OPENMC_HANDOFF_MAX_SCATTERING_ORDER = 6;

/** OpenMC domain kinds; an empty value resolves the name across all three. */
export type OpenMcHandoffDomainType = '' | 'cell' | 'material' | 'universe';

/** One repeatable OpenMC domain-to-zone row. Every value stays raw input text. */
export interface OpenMcHandoffZoneRow {
    /** Local React key; never sent to the backend. */
    key: string;
    /** OpenMC cell, material, or universe name. */
    domain: string;
    /** Domain kind, or an empty string to resolve across all kinds. */
    domainType: OpenMcHandoffDomainType;
    /** foamForNuclear nuclear-data zone name. */
    zone: string;
    /** Fuel volume fraction (0-1). */
    fuelFraction: string;
}

/** Every value the OpenMC handoff dialog collects. */
export interface OpenMcHandoffForm {
    /** `.nuke-openfoam` project that receives the nuclear data. */
    projectFile: string;
    /** OpenMC statepoint `.h5` carrying the multi-group tallies. */
    statepointPath: string;
    /** Directory with `model.xml` or the legacy OpenMC XML files. */
    modelDirectory: string;
    /** Comma- or space-separated energy group edges in eV. */
    energyGroupEdges: string;
    /** Comma- or space-separated delayed neutron group indices. */
    delayedGroups: string;
    /** Nuclear-data state name written to the project. */
    stateName: string;
    /** Scattering matrix order (1-6). */
    scatteringOrder: string;
    /** Use prompt nu-fission cross sections. */
    isPrompt: boolean;
    /** Domain-to-zone rows. */
    zones: OpenMcHandoffZoneRow[];
}

/** Result of parsing a number list; `invalid` marks a non-numeric token. */
export interface ParsedNumberSequence {
    values: number[];
    invalid: boolean;
}

/** Create one zone row with a stable local key. */
export function createOpenMcHandoffZoneRow(key: string, overrides: Partial<Omit<OpenMcHandoffZoneRow, 'key'>> = {}): OpenMcHandoffZoneRow {
    return {
        key,
        domain: '',
        domainType: '',
        zone: '',
        fuelFraction: '0',
        ...overrides
    };
}

/** Initial values carried by an OpenMC Studio sender payload. */
export interface OpenMcHandoffPrefill {
    /** OpenMC statepoint `.h5` path. */
    statepointPath?: string;
    /** OpenMC model directory. */
    modelDirectory?: string;
}

/** Normalize one candidate domain into a valid foamForNuclear zone name. */
export function discoveredOpenMcZoneName(domain: FfnOpenMcDomainCandidate, index: number): string {
    const suggested = domain.zone?.trim();
    if (suggested !== undefined && suggested.length > 0) {
        return suggested;
    }
    const normalized = domain.domain
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '');
    return normalized.length > 0 ? normalized : `zone_${index + 1}`;
}

/**
 * Convert discovered OpenMC domains into editable handoff rows.
 *
 * Rows replace the current selection; the domain kind and a suggested unique
 * zone name come from the backend, while a missing fuel fraction falls back to
 * the fissile flag.
 */
export function openMcZoneRowsFromDomains(domains: readonly FfnOpenMcDomainCandidate[], keyPrefix = 'detected'): OpenMcHandoffZoneRow[] {
    return domains.map((domain, index) =>
        createOpenMcHandoffZoneRow(`${keyPrefix}-${index + 1}`, {
            domain: domain.domain,
            domainType: domain.domainType,
            zone: discoveredOpenMcZoneName(domain, index),
            fuelFraction: String(
                typeof domain.fuelFraction === 'number' && Number.isFinite(domain.fuelFraction)
                    ? domain.fuelFraction
                    : domain.fissile === true
                      ? 1
                      : 0
            )
        })
    );
}

/** Request used by the handoff dialog's Auto-detect domains action. */
export function buildDiscoverDomainsRequest(form: OpenMcHandoffForm, workingDirectory?: string): DiscoverFfnOpenMcDomainsRequest {
    const modelDirectory = form.modelDirectory.trim();
    const statepointPath = form.statepointPath.trim();
    const workspace = workingDirectory?.trim();
    return {
        ...(modelDirectory.length === 0 ? {} : { modelDirectory }),
        ...(statepointPath.length === 0 ? {} : { statepointPath }),
        ...(workspace === undefined || workspace.length === 0 ? {} : { workingDirectory: workspace })
    };
}

/**
 * Create the default dialog form.
 *
 * The three default rows mirror the guided slab's fuel, cladding, and water
 * regions; only the fuel row carries a fuel fraction by default. Sender
 * prefill values overwrite only the matching source fields.
 */
export function createOpenMcHandoffForm(projectFile = '', prefill: OpenMcHandoffPrefill = {}): OpenMcHandoffForm {
    return {
        projectFile,
        statepointPath: prefill.statepointPath?.trim() ?? '',
        modelDirectory: prefill.modelDirectory?.trim() ?? '',
        energyGroupEdges: OPENMC_HANDOFF_DEFAULT_ENERGY_GROUPS,
        delayedGroups: OPENMC_HANDOFF_DEFAULT_DELAYED_GROUPS,
        stateName: OPENMC_HANDOFF_DEFAULT_STATE_NAME,
        scatteringOrder: OPENMC_HANDOFF_DEFAULT_SCATTERING_ORDER,
        isPrompt: false,
        zones: [
            createOpenMcHandoffZoneRow('zone-fuel', { domain: 'Fuel', zone: 'fuel', fuelFraction: '1' }),
            createOpenMcHandoffZoneRow('zone-cladding', { domain: 'Cladding', zone: 'cladding', fuelFraction: '0' }),
            createOpenMcHandoffZoneRow('zone-water', { domain: 'Water', zone: 'water', fuelFraction: '0' })
        ]
    };
}

/**
 * Split a comma- or whitespace-separated list into finite numbers.
 *
 * A blank list yields no values; any non-numeric or non-finite token marks the
 * whole sequence invalid so the caller can report one clear finding.
 */
export function parseNumberSequence(text: string): ParsedNumberSequence {
    const trimmed = text.trim();
    if (trimmed.length === 0) {
        return { values: [], invalid: false };
    }
    const tokens = trimmed.split(/[\s,;]+/).filter((token) => token.length > 0);
    const values: number[] = [];
    for (const token of tokens) {
        const value = Number(token);
        if (!Number.isFinite(value)) {
            return { values: [], invalid: true };
        }
        values.push(value);
    }
    return { values, invalid: false };
}

/** True when every edge is finite and strictly increasing. */
export function isStrictlyIncreasing(values: readonly number[]): boolean {
    return values.every((value, index) => index === 0 || value > values[index - 1]);
}

/** Push one handoff form finding. */
function pushFinding(findings: OpenFOAMFinding[], code: string, message: string, findingPath: string, suggestion?: string): void {
    findings.push({
        severity: 'error',
        code,
        message,
        ...(suggestion === undefined ? {} : { suggestion }),
        path: findingPath
    });
}

/** Map a numeric parse result to an error finding. */
function validateNumberList(
    text: string,
    code: string,
    label: string,
    findings: OpenFOAMFinding[],
    findingPath: string,
    suggestion: string
): number[] | undefined {
    const parsed = parseNumberSequence(text);
    if (parsed.invalid) {
        pushFinding(findings, code, `${label} must be comma- or space-separated numbers.`, findingPath, suggestion);
        return undefined;
    }
    return parsed.values;
}

/**
 * Validate the handoff form.
 *
 * Returns stable `openfoam.*` error findings whose `path` identifies the row
 * or field that owns the invalid input. An empty array means the form can be
 * previewed or applied.
 */
export function validateOpenMcHandoffForm(form: OpenMcHandoffForm): OpenFOAMFinding[] {
    const findings: OpenFOAMFinding[] = [];

    if (form.projectFile.trim().length === 0) {
        pushFinding(
            findings,
            'openfoam.missing-handoff-project',
            'A project file is required for the nuclear-data handoff.',
            'projectFile',
            'Build the guided case first, or point at an existing .nuke-openfoam file.'
        );
    }
    if (form.statepointPath.trim().length === 0) {
        pushFinding(
            findings,
            'openfoam.missing-handoff-statepoint',
            'An OpenMC statepoint file is required.',
            'statepointPath',
            'Point at the statepoint.h5 written by the OpenMC run.'
        );
    }
    if (form.modelDirectory.trim().length === 0) {
        pushFinding(
            findings,
            'openfoam.missing-handoff-model',
            'An OpenMC model directory is required.',
            'modelDirectory',
            'Point at model.xml or the directory holding the OpenMC XML files.'
        );
    }

    const energyEdges = validateNumberList(
        form.energyGroupEdges,
        'openfoam.invalid-energy-groups',
        'Energy group edges',
        findings,
        'energyGroupEdges',
        'Provide the OpenMC energy group structure in eV, for example 0, 0.625, 20e6.'
    );
    if (energyEdges !== undefined) {
        if (energyEdges.length < 2) {
            pushFinding(
                findings,
                'openfoam.invalid-energy-groups',
                'At least two energy group edges are required.',
                'energyGroupEdges',
                'A two-edge sequence defines one energy group.'
            );
        } else if (!isStrictlyIncreasing(energyEdges)) {
            pushFinding(
                findings,
                'openfoam.invalid-energy-groups',
                'Energy group edges must be finite and strictly increasing.',
                'energyGroupEdges'
            );
        }
    }

    const delayedGroups = validateNumberList(
        form.delayedGroups,
        'openfoam.invalid-delayed-groups',
        'Delayed neutron groups',
        findings,
        'delayedGroups',
        'Use the delayed group indices from the OpenMC tallies, for example 1,2,3,4,5,6.'
    );
    if (delayedGroups !== undefined) {
        if (delayedGroups.length === 0) {
            pushFinding(findings, 'openfoam.invalid-delayed-groups', 'At least one delayed neutron group is required.', 'delayedGroups');
        } else if (delayedGroups.some((group) => !Number.isInteger(group) || group <= 0)) {
            pushFinding(findings, 'openfoam.invalid-delayed-groups', 'Delayed neutron groups must be positive integers.', 'delayedGroups');
        } else {
            const duplicate = delayedGroups.find((group, index) => delayedGroups.indexOf(group) !== index);
            if (duplicate !== undefined) {
                pushFinding(
                    findings,
                    'openfoam.invalid-delayed-groups',
                    `Delayed neutron group ${duplicate} is selected more than once.`,
                    'delayedGroups'
                );
            }
        }
    }

    if (form.stateName.trim().length === 0) {
        pushFinding(
            findings,
            'openfoam.missing-handoff-state-name',
            'A nuclear-data state name is required.',
            'stateName',
            'Use the default openmc, or name the derived state for this case.'
        );
    }

    const scatteringOrder = Number(form.scatteringOrder.trim());
    if (
        form.scatteringOrder.trim().length === 0 ||
        !Number.isInteger(scatteringOrder) ||
        scatteringOrder < OPENMC_HANDOFF_MIN_SCATTERING_ORDER ||
        scatteringOrder > OPENMC_HANDOFF_MAX_SCATTERING_ORDER
    ) {
        pushFinding(
            findings,
            'openfoam.invalid-scattering-order',
            `Scattering matrix order must be an integer from ${OPENMC_HANDOFF_MIN_SCATTERING_ORDER} to ${OPENMC_HANDOFF_MAX_SCATTERING_ORDER}.`,
            'scatteringOrder'
        );
    }

    if (form.zones.length === 0) {
        pushFinding(
            findings,
            'openfoam.missing-handoff-zones',
            'At least one OpenMC domain selection is required.',
            'zones',
            'Select a cell, material, or universe for each foamForNuclear zone.'
        );
    }

    const domains = new Set<string>();
    const zoneNames = new Set<string>();
    form.zones.forEach((row, index) => {
        const domain = row.domain.trim();
        const zone = row.zone.trim();
        if (domain.length === 0) {
            pushFinding(findings, 'openfoam.missing-handoff-domain', 'An OpenMC domain name is required.', `zones[${index}].domain`);
        } else if (domains.has(domain)) {
            pushFinding(
                findings,
                'openfoam.duplicate-handoff-domain',
                `OpenMC domain '${domain}' is selected more than once.`,
                `zones[${index}].domain`
            );
        } else {
            domains.add(domain);
        }

        if (zone.length === 0) {
            pushFinding(findings, 'openfoam.missing-handoff-zone', 'A foamForNuclear zone name is required.', `zones[${index}].zone`);
        } else if (zoneNames.has(zone)) {
            pushFinding(
                findings,
                'openfoam.duplicate-handoff-zone',
                `foamForNuclear zone '${zone}' is selected more than once.`,
                `zones[${index}].zone`
            );
        } else {
            zoneNames.add(zone);
        }

        const fuelFraction = Number(row.fuelFraction.trim());
        if (row.fuelFraction.trim().length === 0 || !Number.isFinite(fuelFraction) || fuelFraction < 0 || fuelFraction > 1) {
            pushFinding(
                findings,
                'openfoam.invalid-handoff-fuel-fraction',
                'Fuel fraction must be between 0 and 1.',
                `zones[${index}].fuelFraction`
            );
        }
    });

    return findings;
}

/** True when the handoff form has no error findings. */
export function isOpenMcHandoffFormValid(form: OpenMcHandoffForm): boolean {
    return validateOpenMcHandoffForm(form).length === 0;
}

/** Result of mapping the form onto a backend handoff request. */
export interface OpenMcHandoffRequestResult {
    /** Present only when the form is valid. */
    request?: FfnOpenMcHandoffRequest;
    /** Form validation findings. */
    findings: OpenFOAMFinding[];
}

/** Request-building context. */
export interface OpenMcHandoffContext {
    /** Workspace root used to resolve relative request paths. */
    workingDirectory?: string;
}

/**
 * Build the preview/apply request from the dialog form.
 *
 * Validation runs first so an invalid form never produces a request with
 * `NaN` group edges or duplicate zones.
 */
export function buildOpenMcHandoffRequest(form: OpenMcHandoffForm, context: OpenMcHandoffContext = {}): OpenMcHandoffRequestResult {
    const findings = validateOpenMcHandoffForm(form);
    if (findings.length > 0) {
        return { findings };
    }
    const energyGroups = parseNumberSequence(form.energyGroupEdges).values;
    const delayedGroups = parseNumberSequence(form.delayedGroups).values;
    const workspace = context.workingDirectory?.trim();
    return {
        findings,
        request: {
            projectFile: form.projectFile.trim(),
            statepointPath: form.statepointPath.trim(),
            modelDirectory: form.modelDirectory.trim(),
            energyGroups,
            delayedGroups,
            zones: form.zones.map((row) => ({
                domain: row.domain.trim(),
                ...(row.domainType === '' ? {} : { domainType: row.domainType }),
                zone: row.zone.trim(),
                fuelFraction: Number(row.fuelFraction.trim())
            })),
            stateName: form.stateName.trim(),
            scatteringMatrixNumber: Number(form.scatteringOrder.trim()),
            isPrompt: form.isPrompt,
            ...(workspace === undefined || workspace.length === 0 ? {} : { workingDirectory: workspace })
        }
    };
}

/** Whether a preview carries an error finding (apply stays disabled). */
export function previewHasErrors(preview: FfnOpenMcPreviewResult | undefined): boolean {
    return preview !== undefined && preview.findings.some((finding) => finding.severity === 'error');
}

/** Inputs that gate the handoff apply action. */
export interface OpenMcHandoffApplyGateInput {
    preview?: FfnOpenMcPreviewResult;
    previewing: boolean;
    applying: boolean;
}

/**
 * Gate the apply action on a successful, error-free preview.
 *
 * Preview is read-only; apply may only follow a preview of the same form
 * values (the dialog clears its preview whenever an input changes).
 */
export function openMcHandoffApplyGate(input: OpenMcHandoffApplyGateInput): OpenFOAMActionGate {
    if (input.applying) {
        return { enabled: false, reason: 'The OpenMC handoff is already being applied.' };
    }
    if (input.previewing) {
        return { enabled: false, reason: 'Wait for the preview to finish.' };
    }
    if (input.preview === undefined) {
        return { enabled: false, reason: 'Preview the OpenMC handoff before applying it.' };
    }
    if (!input.preview.success) {
        return { enabled: false, reason: 'The preview did not complete; resolve its findings and preview again.' };
    }
    if (previewHasErrors(input.preview)) {
        return { enabled: false, reason: 'Resolve the preview errors before applying the handoff.' };
    }
    return { enabled: true };
}

/** Gate opening the handoff dialog on a known project target. */
export function openMcHandoffGate(input: { projectFile?: string; busy: boolean }): OpenFOAMActionGate {
    if (input.busy) {
        return { enabled: false, reason: 'A case build is already running.' };
    }
    if (input.projectFile === undefined || input.projectFile.trim().length === 0) {
        return { enabled: false, reason: 'Open a workspace folder and name the guided project first.' };
    }
    return { enabled: true };
}

/** Number of energy groups described by the preview's edges. */
export function previewEnergyGroupCount(preview: FfnOpenMcPreviewResult | undefined): number {
    const edges = preview?.energyGroups?.length ?? 0;
    return edges < 2 ? 0 : edges - 1;
}

/** One-line summary of the converted zones and group structure. */
export function summarizeOpenMcHandoff(preview: FfnOpenMcPreviewResult | undefined): string {
    if (preview === undefined) {
        return 'No preview yet.';
    }
    if (!preview.success) {
        return 'The preview did not complete.';
    }
    const zones = preview.zones.length;
    const energyGroups = previewEnergyGroupCount(preview);
    const delayedGroups = preview.precGroups?.length ?? 0;
    return `${zones} zone${zones === 1 ? '' : 's'} · ${energyGroups} energy group${energyGroups === 1 ? '' : 's'} · ${delayedGroups} delayed group${
        delayedGroups === 1 ? '' : 's'
    }`;
}

/** Format a preview range as `min / max / mean` with four significant digits. */
export function formatOpenMcRange(range: FfnOpenMcRange | undefined): string {
    if (range === undefined) {
        return '—';
    }
    const values = [range.min, range.max, range.mean];
    if (!values.every((value) => Number.isFinite(value))) {
        return '—';
    }
    return values.map((value) => value.toPrecision(4)).join(' / ');
}

/** Patched project copy written by an apply (`<stem>.openmc.nuke-openfoam`). */
export function patchedOpenMcProjectFile(projectFile: string): string {
    const normalized = projectFile.replace(/\\/g, '/');
    const separator = normalized.lastIndexOf('/');
    const directory = separator < 0 ? '' : normalized.slice(0, separator + 1);
    const name = separator < 0 ? normalized : normalized.slice(separator + 1);
    const suffix = '.nuke-openfoam';
    const stem = name.endsWith(suffix) ? name.slice(0, -suffix.length) : name;
    return path.posix.join(`${directory}${stem}.openmc${suffix}`);
}
