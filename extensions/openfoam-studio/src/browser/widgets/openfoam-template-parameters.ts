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
 * Pure descriptor-driven template parameter model.
 *
 * The builder accepts a fixed parameter surface per template. This module
 * converts the catalog descriptors into editable values, validates them
 * against the declared kinds/ranges/options, and builds the `buildCase`
 * request. It never authors raw dictionaries or shell commands.
 *
 * @module openfoam-studio/browser/widgets
 */

import type {
    BuildFfnCaseRequest,
    FfnBuildParameters,
    FfnEnvironmentStatus,
    FfnTemplateParameter
} from '../../common/openfoam-studio-protocol';
import type { OpenFOAMCaseState, OpenFOAMFinding } from '../../common/openfoam-state-schema';
import type { OpenFOAMActionGate, OpenFOAMDashboardForm, OpenFOAMTemplateCard } from './openfoam-dashboard-model';

/** Editable value of one template parameter. */
export type OpenFOAMTemplateParameterValue = string | boolean;

/** Editable values keyed by template parameter key. */
export type OpenFOAMTemplateParameterValues = Record<string, OpenFOAMTemplateParameterValue>;

/** One grouped section of a descriptor-driven form. */
export type OpenFOAMTemplateParameterGroup = 'Mesh' | 'Time' | 'Physics' | 'Output';

/** One group with its parameters in descriptor order. */
export interface OpenFOAMTemplateParameterGroupEntry {
    group: OpenFOAMTemplateParameterGroup;
    parameters: FfnTemplateParameter[];
}

/** Fixed display order of the descriptor-driven groups. */
export const OPENFOAM_TEMPLATE_PARAMETER_GROUPS: readonly OpenFOAMTemplateParameterGroup[] = ['Mesh', 'Time', 'Physics', 'Output'];

/** Stable group mapping by parameter key; unknown keys fall back to Physics. */
const PARAMETER_GROUPS: Readonly<Record<string, OpenFOAMTemplateParameterGroup>> = {
    cells: 'Mesh',
    axialSlices: 'Mesh',
    endTime: 'Time',
    deltaT: 'Time',
    transient: 'Time',
    powerHistory: 'Time',
    processes: 'Output'
};

/** Group label for one descriptor. */
export function templateParameterGroup(parameter: FfnTemplateParameter): OpenFOAMTemplateParameterGroup {
    return PARAMETER_GROUPS[parameter.key] ?? 'Physics';
}

/** Split descriptor parameters into the fixed display groups. */
export function groupTemplateParameters(parameters: readonly FfnTemplateParameter[] | undefined): OpenFOAMTemplateParameterGroupEntry[] {
    const groups = new Map<OpenFOAMTemplateParameterGroup, FfnTemplateParameter[]>();
    for (const parameter of parameters ?? []) {
        const group = templateParameterGroup(parameter);
        groups.set(group, [...(groups.get(group) ?? []), parameter]);
    }
    return OPENFOAM_TEMPLATE_PARAMETER_GROUPS.filter((group) => (groups.get(group) ?? []).length > 0).map((group) => ({
        group,
        parameters: groups.get(group) ?? []
    }));
}

/** Display label of one parameter including its unit. */
export function templateParameterLabel(parameter: FfnTemplateParameter): string {
    return parameter.unit === undefined || parameter.unit.trim().length === 0 ? parameter.label : `${parameter.label} (${parameter.unit})`;
}

/** Initial editable value of one descriptor. */
function initialParameterValue(parameter: FfnTemplateParameter): OpenFOAMTemplateParameterValue {
    const value = parameter.defaultValue;
    if (parameter.kind === 'boolean') {
        return typeof value === 'boolean' ? value : false;
    }
    if (value === undefined) {
        return '';
    }
    return String(value);
}

/** Create the default editable values for a template. */
export function createTemplateParameterValues(template: OpenFOAMTemplateCard | undefined): OpenFOAMTemplateParameterValues {
    const values: OpenFOAMTemplateParameterValues = {};
    for (const parameter of template?.parameters ?? []) {
        values[parameter.key] = initialParameterValue(parameter);
    }
    return values;
}

/** Raw template parameters recorded on the project metadata by the builder. */
function recordedTemplateParameters(state: OpenFOAMCaseState): Record<string, unknown> | undefined {
    const metadata = state.metadata as OpenFOAMCaseState['metadata'] & { templateParameters?: unknown };
    return typeof metadata.templateParameters === 'object' && metadata.templateParameters !== null
        ? (metadata.templateParameters as Record<string, unknown>)
        : undefined;
}

/**
 * Rebuild editable values from a saved project.
 *
 * The builder records `metadata.templateParameters`; a project opened before
 * the catalog loads keeps descriptor defaults until the catalog is available.
 */
export function templateParameterValuesFromState(
    state: OpenFOAMCaseState,
    template: OpenFOAMTemplateCard | undefined
): OpenFOAMTemplateParameterValues {
    const values = createTemplateParameterValues(template);
    const recorded = recordedTemplateParameters(state);
    if (recorded === undefined || template?.parameters === undefined) {
        return values;
    }
    for (const parameter of template.parameters) {
        const raw = recorded[parameter.key];
        if (raw === undefined) {
            continue;
        }
        if (parameter.kind === 'boolean') {
            values[parameter.key] = typeof raw === 'boolean' ? raw : (values[parameter.key] ?? false);
            continue;
        }
        if (parameter.kind === 'select') {
            values[parameter.key] = typeof raw === 'string' ? raw : (values[parameter.key] ?? '');
            continue;
        }
        values[parameter.key] = typeof raw === 'number' && Number.isFinite(raw) ? String(raw) : (values[parameter.key] ?? '');
    }
    return values;
}

/** Parse one numeric descriptor value. */
function numericParameterValue(parameter: FfnTemplateParameter, raw: OpenFOAMTemplateParameterValue | undefined): number | undefined {
    if (typeof raw === 'boolean') {
        return undefined;
    }
    const trimmed = (raw ?? '').trim();
    if (trimmed.length === 0) {
        return undefined;
    }
    const value = Number(trimmed);
    return Number.isFinite(value) ? value : undefined;
}

/** Convert editable values into the typed builder parameters. */
export function templateBuildParameters(
    template: Pick<OpenFOAMTemplateCard, 'parameters'> | undefined,
    values: OpenFOAMTemplateParameterValues
): FfnBuildParameters {
    const parameters: Record<string, unknown> = {};
    for (const parameter of template?.parameters ?? []) {
        const raw = values[parameter.key];
        switch (parameter.kind) {
            case 'boolean':
                parameters[parameter.key] = raw === true;
                break;
            case 'select':
                if (typeof raw === 'string' && raw.trim().length > 0) {
                    parameters[parameter.key] = raw.trim();
                }
                break;
            case 'integer': {
                const value = numericParameterValue(parameter, raw);
                if (value !== undefined && Number.isInteger(value)) {
                    parameters[parameter.key] = value;
                }
                break;
            }
            case 'number': {
                const value = numericParameterValue(parameter, raw);
                if (value !== undefined) {
                    parameters[parameter.key] = value;
                }
                break;
            }
        }
    }
    return parameters as FfnBuildParameters;
}

/** Validation findings for every descriptor-driven parameter. */
export function validateTemplateParameters(
    template: Pick<OpenFOAMTemplateCard, 'parameters' | 'id'> | undefined,
    values: OpenFOAMTemplateParameterValues
): OpenFOAMFinding[] {
    const findings: OpenFOAMFinding[] = [];
    for (const parameter of template?.parameters ?? []) {
        const raw = values[parameter.key];
        const path = parameter.key;
        switch (parameter.kind) {
            case 'boolean':
                if (typeof raw !== 'boolean') {
                    findings.push({
                        severity: 'error',
                        code: 'openfoam.invalid-template-parameter',
                        message: `${parameter.label} must be true or false.`,
                        path
                    });
                }
                break;
            case 'select': {
                const text = typeof raw === 'string' ? raw.trim() : '';
                const options = parameter.options ?? [];
                if (text.length === 0) {
                    findings.push({
                        severity: 'error',
                        code: 'openfoam.invalid-template-parameter',
                        message: `${parameter.label} is required.`,
                        path
                    });
                } else if (options.length > 0 && !options.some((option) => option.value === text)) {
                    findings.push({
                        severity: 'error',
                        code: 'openfoam.invalid-template-parameter',
                        message: `${parameter.label} must be one of: ${options.map((option) => option.label).join(', ')}.`,
                        path
                    });
                }
                break;
            }
            case 'integer':
            case 'number': {
                const value = numericParameterValue(parameter, raw);
                if (value === undefined) {
                    findings.push({
                        severity: 'error',
                        code: 'openfoam.invalid-template-parameter',
                        message: `${parameter.label} must be a ${parameter.kind === 'integer' ? 'whole ' : ''}number.`,
                        path
                    });
                    break;
                }
                if (parameter.kind === 'integer' && !Number.isInteger(value)) {
                    findings.push({
                        severity: 'error',
                        code: 'openfoam.invalid-template-parameter',
                        message: `${parameter.label} must be a positive whole number.`,
                        path
                    });
                    break;
                }
                if (parameter.min !== undefined && value < parameter.min) {
                    findings.push({
                        severity: 'error',
                        code: 'openfoam.invalid-template-parameter',
                        message: `${parameter.label} must be at least ${parameter.min}.`,
                        path
                    });
                } else if (parameter.max !== undefined && value > parameter.max) {
                    findings.push({
                        severity: 'error',
                        code: 'openfoam.invalid-template-parameter',
                        message: `${parameter.label} must be at most ${parameter.max}.`,
                        path
                    });
                }
                break;
            }
        }
    }
    return findings;
}

/** Parameter keys that currently have error findings. */
export function invalidTemplateParameterFields(findings: readonly OpenFOAMFinding[]): Set<string> {
    return new Set(
        findings.filter((finding) => finding.severity === 'error' && finding.path !== undefined).map((finding) => finding.path as string)
    );
}

/** Validate the project name and output directory shared by every template. */
export function validateTemplateProjectFields(form: OpenFOAMDashboardForm): OpenFOAMFinding[] {
    const findings: OpenFOAMFinding[] = [];
    const projectName = form.projectName.trim();
    if (projectName.length === 0) {
        findings.push({
            severity: 'error',
            code: 'openfoam.missing-project-name',
            message: 'A project name is required.',
            path: 'projectName'
        });
    } else if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(projectName)) {
        findings.push({
            severity: 'error',
            code: 'openfoam.invalid-project-name',
            message: 'Project name must use letters, digits, dots, underscores, or dashes.',
            suggestion: 'Rename the case, for example fftf-core.',
            path: 'projectName'
        });
    }
    if (form.outputDirectory.trim().length === 0) {
        findings.push({
            severity: 'error',
            code: 'openfoam.missing-output-directory',
            message: 'An output directory is required.',
            suggestion: 'Open a workspace folder to use its openfoam-cases directory.',
            path: 'outputDirectory'
        });
    }
    return findings;
}

/** Result of mapping a descriptor-driven form onto a build request. */
export interface TemplateBuildRequestResult {
    request?: BuildFfnCaseRequest;
    findings: OpenFOAMFinding[];
}

/** Build the `buildCase` request for the active template and values. */
export function buildTemplateCaseRequest(
    template: Pick<OpenFOAMTemplateCard, 'id' | 'parameters'>,
    values: OpenFOAMTemplateParameterValues,
    form: OpenFOAMDashboardForm,
    context: { workspaceDirectory?: string } = {}
): TemplateBuildRequestResult {
    const findings = [...validateTemplateProjectFields(form), ...validateTemplateParameters(template, values)];
    if (findings.length > 0) {
        return { findings };
    }
    const workspace = context.workspaceDirectory?.trim();
    return {
        findings,
        request: {
            outputDirectory: form.outputDirectory.trim(),
            projectName: form.projectName.trim(),
            templateId: template.id,
            parameters: templateBuildParameters(template, values),
            ...(workspace === undefined || workspace.length === 0 ? {} : { workingDirectory: workspace })
        }
    };
}

/** Inputs that gate a descriptor-driven build. */
export interface BuildTemplateGateInput {
    template: Pick<OpenFOAMTemplateCard, 'id' | 'parameters'>;
    values: OpenFOAMTemplateParameterValues;
    form: OpenFOAMDashboardForm;
    environment?: FfnEnvironmentStatus;
    workspaceDirectory?: string;
    busy: boolean;
    otherActionBusy?: boolean;
}

/**
 * Gate a descriptor-driven build.
 *
 * The guided and descriptor builds require the foamForNuclear Python API.
 */
export function buildTemplateCaseGate(input: BuildTemplateGateInput): OpenFOAMActionGate {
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
    const findings = [...validateTemplateProjectFields(input.form), ...validateTemplateParameters(input.template, input.values)];
    if (findings.length > 0) {
        return { enabled: false, reason: findings[0]?.message ?? 'Fix the parameter findings before building a case.' };
    }
    return { enabled: true };
}

/** Persist editable descriptor values on the project metadata. */
export function applyTemplateValuesToState(
    state: OpenFOAMCaseState,
    template: Pick<OpenFOAMTemplateCard, 'id' | 'parameters'>,
    values: OpenFOAMTemplateParameterValues
): OpenFOAMCaseState {
    const next = JSON.parse(JSON.stringify(state)) as OpenFOAMCaseState;
    const metadata = next.metadata as OpenFOAMCaseState['metadata'] & { templateParameters?: Record<string, unknown> };
    const parameters = templateBuildParameters(template, values) as Record<string, unknown>;
    metadata.templateParameters = parameters;
    metadata.modified = new Date().toISOString();
    next.templateId = template.id;
    if (template.id === '2d-fftf' || template.id === '3d-small-esfr' || template.id === 'msr' || template.id === 'htgr') {
        const { endTime, deltaT, processes, transient } = parameters;
        if (typeof endTime === 'number' && typeof deltaT === 'number' && (endTime !== next.run.endTime || deltaT !== next.run.deltaT)) {
            Object.assign(next.run, { endTime, deltaT, writeInterval: Math.max(endTime / 10, deltaT) });
        }
        if (typeof processes === 'number') {
            next.run.processes = processes;
        }
        if (typeof transient === 'boolean') {
            Object.assign(next.run, { transient, adjustTimeStep: transient });
        }
    }
    return next;
}
