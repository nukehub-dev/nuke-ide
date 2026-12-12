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
 * Pure dashboard model for OpenFOAM Studio.
 *
 * The guided-case form, its validation, the build request, the action gates,
 * and the display formatters live here so the dashboard widget stays a thin
 * renderer and the rules are testable without a DOM or a backend.
 *
 * @module openfoam-studio/browser/widgets
 */

import * as path from 'path';
import type {
    BuildFfnCaseRequest,
    FfnBuildParameters,
    FfnEnvironmentStatus,
    FfnResidual,
    FfnTemplateDescriptor,
    FfnTemplateParameter,
    RunFfnCaseResult
} from '../../common/openfoam-studio-protocol';
import type { OpenFOAMFinding, OpenFOAMNuclearDataState, OpenFOAMNuclearDataZone } from '../../common/openfoam-state-schema';
import {
    createDefaultOpenFOAMState,
    OPENFOAM_MAX_MESH_CELLS,
    OPENFOAM_MAX_PROCESSES,
    OPENFOAM_PROJECT_SUFFIX
} from '../../common/openfoam-state-schema';

/** Template id of the one-group guided slab. */
export const OPENFOAM_GUIDED_TEMPLATE_ID = 'slab-1d-1g';

/** Default project and case name used by the guided build form. */
export const OPENFOAM_DEFAULT_PROJECT_NAME = 'ffn-guided-slab';

/** Workspace folder that receives guided cases by default. */
export const OPENFOAM_CASES_DIRECTORY = 'openfoam-cases';

/** Editable guided-case form. Every numeric field stays a string until validation. */
export interface OpenFOAMDashboardForm {
    /** Slab height in metres. */
    slabHeight: string;
    /** Axial cell count. */
    axialCells: string;
    /** Cross-section width in metres. */
    crossSectionWidth: string;
    /** Cross-section depth in metres. */
    crossSectionDepth: string;
    /** End time in seconds. */
    endTime: string;
    /** Initial time step in seconds. */
    timeStep: string;
    /** Write interval. */
    writeInterval: string;
    /** Fuel fraction (0-1). */
    fuelFraction: string;
    /** MPI process count. */
    processes: string;
    /** Project and case name. */
    projectName: string;
    /** Directory that receives the project file and case directory. */
    outputDirectory: string;
}

/** Default output directory below the workspace root. */
export function defaultOutputDirectory(workspaceDirectory?: string): string {
    const workspace = workspaceDirectory?.trim();
    return workspace === undefined || workspace.length === 0 ? '' : path.join(workspace, OPENFOAM_CASES_DIRECTORY);
}

/**
 * Project file the guided form targets.
 *
 * Returns the path a build writes so the OpenMC handoff can be prepared
 * before a build exists; relative output directories resolve against the
 * workspace when one is open.
 */
export function targetProjectFile(form: OpenFOAMDashboardForm, workspaceDirectory?: string): string | undefined {
    const directory = form.outputDirectory.trim();
    const projectName = form.projectName.trim();
    if (directory.length === 0 || projectName.length === 0) {
        return undefined;
    }
    const workspace = workspaceDirectory?.trim();
    const base =
        path.isAbsolute(directory) || workspace === undefined || workspace.length === 0 ? directory : path.join(workspace, directory);
    return path.join(base, `${projectName}${OPENFOAM_PROJECT_SUFFIX}`);
}

/**
 * Create the guided-case form from the schema default state so the dashboard
 * and the bridge share one set of guided physics defaults.
 */
export function createDefaultOpenFOAMForm(workspaceDirectory?: string): OpenFOAMDashboardForm {
    const state = createDefaultOpenFOAMState(OPENFOAM_GUIDED_TEMPLATE_ID);
    const zone = state.nuclearData.zones[0];
    return {
        slabHeight: String(state.mesh.length),
        axialCells: String(state.mesh.cells),
        crossSectionWidth: String(state.mesh.crossSection[0]),
        crossSectionDepth: String(state.mesh.crossSection[1]),
        endTime: String(state.run.endTime),
        timeStep: String(state.run.deltaT),
        writeInterval: String(state.run.writeInterval),
        fuelFraction: String(zone?.fuelFraction ?? 0.4),
        processes: String(state.run.processes),
        projectName: OPENFOAM_DEFAULT_PROJECT_NAME,
        outputDirectory: defaultOutputDirectory(workspaceDirectory)
    };
}

/** Parse a form value, rejecting blanks and partial numbers such as `1.5 m`. */
function parseNumber(value: string): number | undefined {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
        return undefined;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : undefined;
}

/** Push one form finding. */
function pushFinding(
    findings: OpenFOAMFinding[],
    code: string,
    message: string,
    findingPath: keyof OpenFOAMDashboardForm,
    suggestion?: string
): void {
    findings.push({
        severity: 'error',
        code,
        message,
        ...(suggestion === undefined ? {} : { suggestion }),
        path: findingPath
    });
}

/** Validate one positive-finite numeric field. */
function validatePositive(
    form: OpenFOAMDashboardForm,
    key: keyof OpenFOAMDashboardForm,
    code: string,
    label: string,
    findings: OpenFOAMFinding[]
): void {
    const value = parseNumber(form[key]);
    if (value === undefined || value <= 0) {
        pushFinding(findings, code, `${label} must be a positive number.`, key);
    }
}

/**
 * Validate the guided-case form.
 *
 * Returns stable `openfoam.*` error findings whose `path` is the form field
 * that owns the invalid input. An empty array means the form can be sent to
 * the builder.
 */
export function validateOpenFOAMForm(form: OpenFOAMDashboardForm): OpenFOAMFinding[] {
    const findings: OpenFOAMFinding[] = [];
    validatePositive(form, 'slabHeight', 'openfoam.invalid-slab-height', 'Slab height', findings);

    const cells = parseNumber(form.axialCells);
    if (cells === undefined || !Number.isInteger(cells) || cells <= 0 || cells > OPENFOAM_MAX_MESH_CELLS) {
        pushFinding(
            findings,
            'openfoam.invalid-axial-cells',
            `Axial cells must be a positive integer up to ${OPENFOAM_MAX_MESH_CELLS}.`,
            'axialCells'
        );
    }

    validatePositive(form, 'crossSectionWidth', 'openfoam.invalid-cross-section', 'Cross-section width', findings);
    validatePositive(form, 'crossSectionDepth', 'openfoam.invalid-cross-section', 'Cross-section depth', findings);
    validatePositive(form, 'endTime', 'openfoam.invalid-end-time', 'End time', findings);
    validatePositive(form, 'timeStep', 'openfoam.invalid-time-step', 'Time step', findings);
    validatePositive(form, 'writeInterval', 'openfoam.invalid-write-interval', 'Write interval', findings);

    const fuelFraction = parseNumber(form.fuelFraction);
    if (fuelFraction === undefined || fuelFraction < 0 || fuelFraction > 1) {
        pushFinding(findings, 'openfoam.invalid-fuel-fraction', 'Fuel fraction must be between 0 and 1.', 'fuelFraction');
    }

    const processes = parseNumber(form.processes);
    if (processes === undefined || !Number.isInteger(processes) || processes <= 0 || processes > OPENFOAM_MAX_PROCESSES) {
        pushFinding(
            findings,
            'openfoam.invalid-processes',
            `MPI processes must be an integer between 1 and ${OPENFOAM_MAX_PROCESSES}.`,
            'processes'
        );
    }

    const projectName = form.projectName.trim();
    if (projectName.length === 0) {
        pushFinding(findings, 'openfoam.missing-project-name', 'A project name is required.', 'projectName');
    } else if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(projectName)) {
        pushFinding(
            findings,
            'openfoam.invalid-project-name',
            'Project name must use letters, digits, dots, underscores, or dashes.',
            'projectName',
            'Rename the case, for example ffn-guided-slab.'
        );
    }

    if (form.outputDirectory.trim().length === 0) {
        pushFinding(
            findings,
            'openfoam.missing-output-directory',
            'An output directory is required.',
            'outputDirectory',
            'Open a workspace folder to use its openfoam-cases directory.'
        );
    }

    return findings;
}

/** True when the form has no error findings. */
export function isOpenFOAMFormValid(form: OpenFOAMDashboardForm): boolean {
    return validateOpenFOAMForm(form).length === 0;
}

/**
 * Convert a validated form into guided-case parameter overrides.
 *
 * Falls back to the schema defaults for any missing value so an invalid form
 * can still be previewed without producing `NaN`; callers gate on
 * {@link validateOpenFOAMForm} before building.
 */
export function guidedCaseParameters(form: OpenFOAMDashboardForm): FfnBuildParameters {
    const defaults = createDefaultOpenFOAMForm();
    const value = (input: string, fallback: string): number => parseNumber(input) ?? (parseNumber(fallback) as number);
    return {
        length: value(form.slabHeight, defaults.slabHeight),
        cells: value(form.axialCells, defaults.axialCells),
        crossSection: [
            value(form.crossSectionWidth, defaults.crossSectionWidth),
            value(form.crossSectionDepth, defaults.crossSectionDepth)
        ],
        endTime: value(form.endTime, defaults.endTime),
        deltaT: value(form.timeStep, defaults.timeStep),
        writeInterval: value(form.writeInterval, defaults.writeInterval),
        fuelFraction: value(form.fuelFraction, defaults.fuelFraction),
        processes: value(form.processes, defaults.processes)
    };
}

/** Request-building context. */
export interface GuidedBuildContext {
    /** Workspace root; the backend keeps the output directory inside it. */
    workspaceDirectory?: string;
}

/** Result of mapping the form onto a backend request. */
export interface GuidedBuildRequestResult {
    /** Present only when the form is valid. */
    request?: BuildFfnCaseRequest;
    /** Form validation findings. */
    findings: OpenFOAMFinding[];
}

/**
 * Build the `buildCase` request from the form.
 *
 * The output directory keeps the user's absolute or workspace-relative text;
 * the backend resolves it against `workingDirectory`.
 */
export function buildGuidedCaseRequest(form: OpenFOAMDashboardForm, context: GuidedBuildContext = {}): GuidedBuildRequestResult {
    const findings = validateOpenFOAMForm(form);
    if (findings.length > 0) {
        return { findings };
    }
    const workspace = context.workspaceDirectory?.trim();
    return {
        findings,
        request: {
            outputDirectory: form.outputDirectory.trim(),
            projectName: form.projectName.trim(),
            templateId: OPENFOAM_GUIDED_TEMPLATE_ID,
            parameters: guidedCaseParameters(form),
            ...(workspace === undefined || workspace.length === 0 ? {} : { workingDirectory: workspace })
        }
    };
}

/** Gate shared by the header actions. */
export interface OpenFOAMActionGate {
    /** Whether the action can run now. */
    enabled: boolean;
    /** Why the action is disabled. */
    reason?: string;
}

/** Inputs that gate a guided build. */
export interface BuildCaseGateInput {
    form: OpenFOAMDashboardForm;
    environment?: FfnEnvironmentStatus;
    workspaceDirectory?: string;
    busy: boolean;
    /** Whether a run, summary, or sweep is already running. */
    otherActionBusy?: boolean;
}

/**
 * Gate the guided build.
 *
 * A build writes the case through the foamForNuclear Python API only, so it
 * needs foamForNuclear but not the OpenFOAM runtime or GeN-Foam executable.
 */
export function buildCaseGate(input: BuildCaseGateInput): OpenFOAMActionGate {
    if (input.busy) {
        return { enabled: false, reason: 'A case build is already running.' };
    }
    if (input.otherActionBusy === true) {
        return { enabled: false, reason: 'Wait for the running case action to finish before building.' };
    }
    const workspace = input.workspaceDirectory?.trim();
    if (workspace === undefined || workspace.length === 0) {
        return { enabled: false, reason: 'Open a workspace folder before building a case.' };
    }
    if (input.environment === undefined) {
        return { enabled: false, reason: 'Check the environment before building a case.' };
    }
    if (!input.environment.success) {
        return { enabled: false, reason: 'The environment check did not complete. Review the findings and retry.' };
    }
    if (!input.environment.ffnAvailable) {
        return {
            enabled: false,
            reason: 'Install foamForNuclear v2512 in the selected Python environment before building a case.'
        };
    }
    if (!isOpenFOAMFormValid(input.form)) {
        return { enabled: false, reason: 'Fix the parameter findings before building a case.' };
    }
    return { enabled: true };
}

/** Inputs that gate a solver run. */
export interface RunCaseGateInput {
    /** Project file written by a successful build. */
    projectFile?: string;
    environment?: FfnEnvironmentStatus;
    processes?: number;
    busy: boolean;
    /** Whether a build, summary, or sweep is already running. */
    otherActionBusy?: boolean;
}

/** Gate the solver run on a built project and a ready toolchain. */
export function runCaseGate(input: RunCaseGateInput): OpenFOAMActionGate {
    if (input.busy) {
        return { enabled: false, reason: 'A case run is already in progress.' };
    }
    if (input.otherActionBusy === true) {
        return { enabled: false, reason: 'Wait for the running case action to finish before starting a run.' };
    }
    if (input.projectFile === undefined || input.projectFile.trim().length === 0) {
        return { enabled: false, reason: 'Build the guided case first; the run needs a project file.' };
    }
    if (input.environment === undefined) {
        return { enabled: false, reason: 'Check the environment before running the case.' };
    }
    if (!input.environment.ready) {
        return { enabled: false, reason: 'The foamForNuclear toolchain is not ready. Resolve the environment findings first.' };
    }
    return mpiRunGate(input.environment, input.processes);
}

function mpiRunGate(environment: FfnEnvironmentStatus, processes = 1): OpenFOAMActionGate {
    if (processes > 1 && !environment.mpiAvailable) {
        return { enabled: false, reason: 'MPI is not available. Set MPI processes to 1 or install an MPI runtime.' };
    }
    if (processes > 1 && environment.decomposeParAvailable === false) {
        return { enabled: false, reason: 'OpenFOAM decomposePar is missing. Set MPI processes to 1 or build decomposePar.' };
    }
    return { enabled: true };
}

/** Inputs that gate a sweep run. */
export interface RunSweepGateInput {
    /** Whether the dashboard holds a planned sweep. */
    hasPlan: boolean;
    environment?: FfnEnvironmentStatus;
    processes?: number;
    /** Whether a sweep is already running. */
    busy: boolean;
    projectFile?: string;
    /** Whether a build, run, or summary is already running. */
    otherActionBusy?: boolean;
}

/**
 * Gate a saved sweep.
 *
 * A sweep builds and runs every variant, so it needs a saved project and
 * the full ready toolchain; it also stays serial with the single-case actions.
 */
export function runSweepGate(input: RunSweepGateInput): OpenFOAMActionGate {
    if (input.busy) {
        return { enabled: false, reason: 'A sweep is already running.' };
    }
    if (!input.hasPlan) {
        return { enabled: false, reason: 'Plan a sweep before running it.' };
    }
    if (!input.projectFile?.trim()) {
        return { enabled: false, reason: 'Save the project before running a sweep.' };
    }
    if (input.otherActionBusy === true) {
        return { enabled: false, reason: 'Wait for the running case action to finish before starting a sweep.' };
    }
    if (input.environment === undefined) {
        return { enabled: false, reason: 'Check the environment before running a sweep.' };
    }
    if (!input.environment.ready) {
        return { enabled: false, reason: 'The foamForNuclear toolchain is not ready. Resolve the environment findings first.' };
    }
    return mpiRunGate(input.environment, input.processes);
}

/** Inputs that gate a results summary. */
export interface SummarizeGateInput {
    /** Case directory written by a successful build. */
    caseDirectory?: string;
    busy: boolean;
    /** Whether a build, run, or sweep is already running. */
    otherActionBusy?: boolean;
}

/** Gate the results summary on an existing case directory. */
export function summarizeGate(input: SummarizeGateInput): OpenFOAMActionGate {
    if (input.busy) {
        return { enabled: false, reason: 'A results summary is already running.' };
    }
    if (input.otherActionBusy === true) {
        return { enabled: false, reason: 'Wait for the running case action to finish before summarizing results.' };
    }
    if (input.caseDirectory === undefined || input.caseDirectory.trim().length === 0) {
        return { enabled: false, reason: 'Build the guided case first; the summary reads the case directory.' };
    }
    return { enabled: true };
}

/** Readiness tone of the environment section. */
export type EnvironmentTone = 'ok' | 'warning' | 'error' | 'muted';

/** One environment detail row. */
export interface EnvironmentEntry {
    /** Stable row id. */
    id: string;
    /** Row label. */
    label: string;
    /** Formatted value. */
    value: string;
    /** Value tone. */
    tone: EnvironmentTone;
}

/** Version label for foamForNuclear. */
export function formatFfnVersion(status: FfnEnvironmentStatus | undefined): string {
    if (status === undefined) {
        return 'Not checked';
    }
    if (!status.ffnAvailable) {
        return 'Not detected';
    }
    return status.ffnVersion?.trim() ? status.ffnVersion : 'Installed (version unknown)';
}

/** Version label for the active ESI OpenFOAM environment. */
export function formatOpenfoamVersion(status: FfnEnvironmentStatus | undefined): string {
    if (status === undefined) {
        return 'Not checked';
    }
    if (!status.openfoamAvailable) {
        return 'Not detected';
    }
    const version = status.openfoamVersion?.trim() ? status.openfoamVersion : 'Environment active (version unknown)';
    const flavour = status.openfoamFlavour?.trim();
    return flavour === undefined || flavour.length === 0 ? version : `${version} (${flavour})`;
}

/** Version label for foamlib. */
export function formatFoamlibVersion(status: FfnEnvironmentStatus | undefined): string {
    if (status === undefined) {
        return 'Not checked';
    }
    if (status.foamlibAvailable !== true) {
        return 'Not detected';
    }
    return status.foamlibVersion?.trim() ? status.foamlibVersion : 'Installed (version unknown)';
}

/** Availability label for GeN-Foam. */
export function formatSolverAvailability(status: FfnEnvironmentStatus | undefined): string {
    if (status === undefined) {
        return 'Not checked';
    }
    return status.solverAvailable ? 'Available on PATH' : 'Not found on PATH';
}

/** Availability label for MPI. */
export function formatMpiAvailability(status: FfnEnvironmentStatus | undefined): string {
    if (status === undefined) {
        return 'Not checked';
    }
    if (!status.mpiAvailable) {
        return 'mpirun missing · serial runs only';
    }
    return status.decomposeParAvailable === false ? 'decomposePar missing · serial runs only' : 'Available on PATH';
}

/** Join the missing dependency labels. */
export function formatMissingLabels(missing: readonly string[] | undefined): string {
    const labels = (missing ?? []).map((entry) => entry.trim()).filter((entry) => entry.length > 0);
    return labels.length === 0 ? 'None' : labels.join(', ');
}

/** Build the environment detail rows shown by the dashboard. */
export function describeEnvironment(status: FfnEnvironmentStatus | undefined): EnvironmentEntry[] {
    const tone = (available: boolean): EnvironmentTone => (status === undefined ? 'muted' : available ? 'ok' : 'error');
    return [
        { id: 'ffn', label: 'foamForNuclear', value: formatFfnVersion(status), tone: tone(status?.ffnAvailable === true) },
        {
            id: 'openfoam',
            label: 'ESI OpenFOAM',
            value: formatOpenfoamVersion(status),
            tone: tone(status?.openfoamAvailable === true)
        },
        {
            id: 'solver',
            label: 'GeN-Foam',
            value: formatSolverAvailability(status),
            tone: tone(status?.solverAvailable === true)
        },
        {
            id: 'foamlib',
            label: 'foamlib',
            value: formatFoamlibVersion(status),
            tone:
                status === undefined
                    ? 'muted'
                    : status.foamlibAvailable === true
                      ? 'ok'
                      : status.foamlibAvailable === false
                        ? 'warning'
                        : 'muted'
        },
        {
            id: 'mpi',
            label: 'MPI',
            value: formatMpiAvailability(status),
            tone: status === undefined ? 'muted' : status.mpiAvailable ? 'ok' : 'warning'
        }
    ];
}

/** Overall environment tone for the header chip. */
export function environmentTone(status: FfnEnvironmentStatus | undefined): EnvironmentTone {
    if (status === undefined) {
        return 'muted';
    }
    if (!status.success) {
        return 'error';
    }
    return status.ready ? 'ok' : 'warning';
}

/** Short readiness label for the header chip. */
export function environmentLabel(status: FfnEnvironmentStatus | undefined): string {
    if (status === undefined) {
        return 'Not checked';
    }
    if (!status.success) {
        return 'Check failed';
    }
    return status.ready ? 'Ready' : 'Incomplete';
}

/** Format k-eff with a fixed number of decimals. */
export function formatKeff(value: number | undefined): string {
    return value === undefined || !Number.isFinite(value) ? '—' : value.toFixed(5);
}

/** Format a solver-reported power value without inventing a unit. */
export function formatPower(value: number | undefined): string {
    return value === undefined || !Number.isFinite(value) ? '—' : value.toPrecision(6);
}

/** Format the percentage reported by the OFFBEAT fission gas release model. */
export function formatFissionGasRelease(value: number | undefined): string {
    return value === undefined || !Number.isFinite(value) ? '—' : `${value.toPrecision(4)}%`;
}

/** One formatted residual row. */
export interface ResidualRow {
    label: string;
    value: string;
}

/** Format the latest residual per equation. */
export function formatResidualRows(residuals: readonly FfnResidual[] | undefined): ResidualRow[] {
    return (residuals ?? []).map((residual) => ({
        label: residual.label,
        value: Number.isFinite(residual.value) ? residual.value.toExponential(2) : '—'
    }));
}

/** Split an artifact path into its display name and directory. */
export function artifactDisplay(artifact: string): { name: string; directory: string } {
    const normalized = artifact.replace(/\\/g, '/');
    const separator = normalized.lastIndexOf('/');
    if (separator < 0) {
        return { name: normalized, directory: '' };
    }
    return { name: normalized.slice(separator + 1), directory: normalized.slice(0, separator) };
}

/** Accessible label of an artifact opener button. */
export function artifactOpenLabel(artifact: string): string {
    return `Open ${artifact}`;
}

/** Display label for a template family. */
export type TemplateKindLabel = 'Guided' | 'Reactor' | 'Fuel';

/** One template card rendered by the dashboard. */
export interface OpenFOAMTemplateCard {
    /** Stable template id. */
    id: string;
    /** Display name. */
    name: string;
    /** Template family. */
    kind: FfnTemplateDescriptor['kind'];
    /** Family badge label. */
    kindLabel: TemplateKindLabel;
    /** Short description. */
    description: string;
    /** Solver label. */
    solver: string;
    /** Upstream reference label when present. */
    reference?: string;
    /** One-line parameter summary when the catalog provides one. */
    parameterSummary?: string;
    /** Fixed parameter surface accepted by the builder. */
    parameters?: FfnTemplateParameter[];
    /** Why a reference-only template is not buildable. */
    limitations?: string;
    /** Whether the bridge can build the template. */
    buildable: boolean;
}

/** Template cards split into buildable cards and read-only references. */
export interface OpenFOAMTemplateCards {
    /** Buildable guided template; absent when the catalog does not offer it. */
    guided?: OpenFOAMTemplateCard;
    /** Every buildable template in catalog order. */
    buildable: OpenFOAMTemplateCard[];
    /** Non-buildable reactor and fuel references, in catalog order. */
    references: OpenFOAMTemplateCard[];
}

/** Map a template family to its card badge label. */
export function templateKindLabel(kind: FfnTemplateDescriptor['kind']): TemplateKindLabel {
    switch (kind) {
        case 'reactor':
            return 'Reactor';
        case 'fuel':
            return 'Fuel';
        case 'guided':
        default:
            return 'Guided';
    }
}

/** Convert one catalog entry into a display card. */
function templateCard(template: FfnTemplateDescriptor): OpenFOAMTemplateCard {
    return {
        id: template.id,
        name: template.name,
        kind: template.kind,
        kindLabel: templateKindLabel(template.kind),
        description: template.description,
        solver: template.solver,
        ...(template.reference === undefined ? {} : { reference: template.reference }),
        ...(template.parameterSummary === undefined ? {} : { parameterSummary: template.parameterSummary }),
        ...(template.parameters === undefined ? {} : { parameters: template.parameters }),
        ...(template.limitations === undefined ? {} : { limitations: template.limitations }),
        buildable: template.buildable
    };
}

/**
 * Split the tutorial catalog into buildable templates and read-only references.
 *
 * Any catalog entry marked buildable is offered in the gallery; non-buildable
 * entries become reference cards with no build action.
 */
export function partitionTemplates(templates: readonly FfnTemplateDescriptor[] | undefined): OpenFOAMTemplateCards {
    const cards = (templates ?? []).map(templateCard);
    const buildable = cards.filter((card) => card.buildable);
    const guided = buildable.find((card) => card.id === OPENFOAM_GUIDED_TEMPLATE_ID);
    return {
        ...(guided === undefined ? {} : { guided }),
        buildable,
        references: cards.filter((card) => !card.buildable)
    };
}

/** Compact min/max/mean of one finite-value vector. */
export interface VectorStatistics {
    min: number;
    max: number;
    mean: number;
}

/** Summarize finite values; undefined when the vector has no usable value. */
export function vectorStatistics(values: readonly number[] | undefined): VectorStatistics | undefined {
    const finite = (values ?? []).filter((value) => Number.isFinite(value));
    if (finite.length === 0) {
        return undefined;
    }
    const sum = finite.reduce((total, value) => total + value, 0);
    return { min: Math.min(...finite), max: Math.max(...finite), mean: sum / finite.length };
}

/** Format one cross-section value with four significant digits. */
export function formatCrossSection(value: number): string {
    return Number.isFinite(value) ? value.toPrecision(4) : '—';
}

/** Format one vector statistic as `min / max / mean`. */
export function formatVectorStatistics(stats: VectorStatistics | undefined): string {
    if (stats === undefined) {
        return '—';
    }
    return `${formatCrossSection(stats.min)} / ${formatCrossSection(stats.max)} / ${formatCrossSection(stats.mean)}`;
}

/** One zone row in the read-only nuclear-data summary. */
export interface NuclearDataZoneRow {
    zone: string;
    fuelFraction: string;
    energyGroups: string;
    delayedGroups: string;
    removal: string;
    nuFission: string;
    diffusion: string;
}

/** Read-only nuclear-data summary shown after a build. */
export interface NuclearDataSummary {
    stateName: string;
    zoneNames: string;
    energyGroups: string;
    delayedGroups: string;
    rows: NuclearDataZoneRow[];
}

/** Join distinct group counts for the header. */
function groupCountLabel(counts: readonly number[]): string {
    const unique = [...new Set(counts)].sort((left, right) => left - right);
    return unique.length === 0 ? '—' : unique.join(' / ');
}

/** Format a 0-1 fraction with three significant digits and no trailing zeros. */
function formatFraction(value: number): string {
    return Number.isFinite(value) ? Number(value.toPrecision(3)).toString() : '—';
}

/** Per-energy-group vector length of one zone. */
function energyGroupCount(zone: OpenFOAMNuclearDataZone): number {
    return Array.isArray(zone.removalXS) ? zone.removalXS.length : 0;
}

/** Delayed-group vector length of one zone. */
function delayedGroupCount(zone: OpenFOAMNuclearDataZone): number {
    return Array.isArray(zone.decayConstant) ? zone.decayConstant.length : 0;
}

/**
 * Summarize the built nuclear data for the read-only materials section.
 *
 * Returns the state name, zone names, per-zone fuel fraction and group counts,
 * and compact removal, nu-fission, and diffusion statistics. Full cross-section
 * vectors and raw dictionary text never leave this helper.
 */
export function summarizeNuclearData(nuclearData: OpenFOAMNuclearDataState | undefined): NuclearDataSummary | undefined {
    if (nuclearData === undefined) {
        return undefined;
    }
    const zones = nuclearData.zones ?? [];
    return {
        stateName: nuclearData.stateName.trim() || '—',
        zoneNames: zones.map((zone) => zone.name).join(', ') || '—',
        energyGroups: groupCountLabel(zones.map(energyGroupCount)),
        delayedGroups: groupCountLabel(zones.map(delayedGroupCount)),
        rows: zones.map((zone) => ({
            zone: zone.name,
            fuelFraction: formatFraction(zone.fuelFraction),
            energyGroups: String(energyGroupCount(zone)),
            delayedGroups: String(delayedGroupCount(zone)),
            removal: formatVectorStatistics(vectorStatistics(zone.removalXS)),
            nuFission: formatVectorStatistics(vectorStatistics(zone.nuFissionXS)),
            diffusion: formatVectorStatistics(vectorStatistics(zone.diffusionCoefficient))
        }))
    };
}

/** Tone of one run-readiness checklist item. */
export type ReadinessTone = 'ok' | 'warning' | 'error' | 'muted';

/** One run-readiness checklist row. */
export interface RunReadinessItem {
    id: 'environment' | 'project' | 'case-directory' | 'log-artifacts';
    label: string;
    detail: string;
    tone: ReadinessTone;
}

/** Inputs for the run-readiness strip. */
export interface RunReadinessInput {
    environment?: FfnEnvironmentStatus;
    projectFile?: string;
    caseDirectory?: string;
    run?: RunFfnCaseResult;
}

/** Environment readiness detail, without rerunning the environment probe. */
function readinessEnvironment(environment: FfnEnvironmentStatus | undefined): RunReadinessItem {
    if (environment === undefined) {
        return { id: 'environment', label: 'Environment', detail: 'Not checked', tone: 'muted' };
    }
    if (!environment.success) {
        return { id: 'environment', label: 'Environment', detail: 'Check failed', tone: 'error' };
    }
    if (environment.ready) {
        return { id: 'environment', label: 'Environment', detail: 'Toolchain ready', tone: 'ok' };
    }
    const missing = formatMissingLabels(environment.missing);
    return {
        id: 'environment',
        label: 'Environment',
        detail: missing === 'None' ? 'Incomplete' : `Incomplete: ${missing}`,
        tone: 'warning'
    };
}

/** Log and artifact readiness from the latest run, when one exists. */
function readinessLogAndArtifacts(run: RunFfnCaseResult | undefined): RunReadinessItem {
    if (run === undefined) {
        return { id: 'log-artifacts', label: 'Log & artifacts', detail: 'Expected after a run', tone: 'muted' };
    }
    if (!run.success) {
        return { id: 'log-artifacts', label: 'Log & artifacts', detail: 'Run did not complete', tone: 'warning' };
    }
    const hasLog = run.logFile !== undefined && run.logFile.trim().length > 0;
    const count = run.artifacts.length;
    const files = `${count} artifact${count === 1 ? '' : 's'}`;
    if (!hasLog && count === 0) {
        return { id: 'log-artifacts', label: 'Log & artifacts', detail: 'No log or artifacts reported', tone: 'warning' };
    }
    if (!hasLog) {
        return { id: 'log-artifacts', label: 'Log & artifacts', detail: files, tone: 'ok' };
    }
    return { id: 'log-artifacts', label: 'Log & artifacts', detail: count === 0 ? 'Log captured' : `Log + ${files}`, tone: 'ok' };
}

/**
 * Describe the four run-readiness checks shown above the Run section.
 *
 * The strip mirrors the displayed state only; action gating stays in
 * {@link runCaseGate}, so no validation reason is duplicated or re-derived.
 */
export function describeRunReadiness(input: RunReadinessInput): RunReadinessItem[] {
    const project = input.projectFile?.trim();
    const caseDirectory = input.caseDirectory?.trim();
    return [
        readinessEnvironment(input.environment),
        project === undefined || project.length === 0
            ? { id: 'project', label: 'Project', detail: 'Not built yet', tone: 'muted' }
            : { id: 'project', label: 'Project', detail: artifactDisplay(project).name, tone: 'ok' },
        caseDirectory === undefined || caseDirectory.length === 0
            ? { id: 'case-directory', label: 'Case directory', detail: 'Not built yet', tone: 'muted' }
            : { id: 'case-directory', label: 'Case directory', detail: artifactDisplay(caseDirectory).name, tone: 'ok' },
        readinessLogAndArtifacts(input.run)
    ];
}

/** Form fields referenced by error findings, used for `aria-invalid`. */
export function invalidFormFields(findings: readonly OpenFOAMFinding[]): Set<string> {
    return new Set(
        findings.filter((finding) => finding.severity === 'error' && finding.path !== undefined).map((finding) => finding.path as string)
    );
}
