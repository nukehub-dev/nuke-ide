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
 * Pure bounded-sweep model for the guided OpenFOAM case.
 *
 * A sweep varies one guided parameter over at most five values, derives one
 * `buildCase` request per variant from the dashboard form, and compares the
 * session's k-eff and power results against the first successful variant. The
 * model never runs a solver, writes a project, or persists a run history; the
 * dashboard executes the existing `buildCase`/`runCase` methods in order.
 *
 * @module openfoam-studio/browser/widgets
 */

import type { BuildFfnCaseRequest, FfnBuildParameters } from '../../common/openfoam-studio-protocol';
import type { OpenFOAMFinding } from '../../common/openfoam-state-schema';
import { OPENFOAM_PROJECT_SUFFIX } from '../../common/openfoam-state-schema';
import { guidedCaseParameters, OPENFOAM_DEFAULT_PROJECT_NAME, OPENFOAM_GUIDED_TEMPLATE_ID } from './openfoam-dashboard-model';
import type { OpenFOAMDashboardForm, ReadinessTone } from './openfoam-dashboard-model';

/** Guided parameter that one sweep can vary. */
export type OpenFOAMSweepParameter = 'slabHeight' | 'fuelFraction' | 'endTime';

/** One sweepable parameter with its dashboard label and unit. */
export interface OpenFOAMSweepParameterOption {
    /** Parameter key used by the model and the select. */
    value: OpenFOAMSweepParameter;
    /** Human-readable label. */
    label: string;
    /** Display unit; omitted for dimensionless parameters. */
    unit?: string;
}

/** Parameters offered by the sweep section, in display order. */
export const OPENFOAM_SWEEP_PARAMETER_OPTIONS: readonly OpenFOAMSweepParameterOption[] = [
    { value: 'slabHeight', label: 'Slab height', unit: 'm' },
    { value: 'fuelFraction', label: 'Fuel fraction' },
    { value: 'endTime', label: 'End time', unit: 's' }
];

/** Maximum variants in one bounded sweep. */
export const OPENFOAM_SWEEP_MAX_VARIANTS = 5;

/** One planned variant derived from the guided form. */
export interface OpenFOAMSweepVariant {
    /** One-based position in the plan. */
    index: number;
    /** Display label with the value and unit. */
    label: string;
    /** Overridden parameter value. */
    value: number;
    /** `<base>-sweep-<n>` project name. */
    projectName: string;
    /** Guided build parameters with the override applied. */
    parameters: FfnBuildParameters;
}

/** A validated sweep plan. */
export interface OpenFOAMSweepPlan {
    /** Parameter varied by the plan. */
    parameter: OpenFOAMSweepParameter;
    /** Display label of the parameter. */
    parameterLabel: string;
    /** Overridden values in plan order. */
    values: number[];
    /** Project name the variants extend. */
    baseProjectName: string;
    /** One variant per value. */
    variants: OpenFOAMSweepVariant[];
}

/** Result of parsing the comma-separated values input. */
export interface OpenFOAMSweepParseResult {
    /** Parsed values; empty when a finding rejected the input. */
    values: number[];
    /** Stable `openfoam.sweep-*` findings. */
    findings: OpenFOAMFinding[];
}

/** Result of planning a sweep from the dashboard form. */
export interface OpenFOAMSweepPlanResult {
    /** Present only when the values input is valid. */
    plan?: OpenFOAMSweepPlan;
    /** Value parsing findings. */
    findings: OpenFOAMFinding[];
}

/** Session status of one variant. */
export type OpenFOAMSweepStatus = 'queued' | 'running' | 'succeeded' | 'failed';

/** Session outcome recorded by the dashboard for one variant. */
export interface OpenFOAMSweepOutcome {
    /** One-based variant index. */
    index: number;
    /** Status after the latest action. */
    status: Exclude<OpenFOAMSweepStatus, 'queued'>;
    /** Effective multiplication factor when the run succeeded. */
    keff?: number;
    /** Reported power when the run succeeded. */
    power?: number;
    /** Build or run error that stopped the sweep. */
    error?: string;
}

/** One comparison row. */
export interface OpenFOAMSweepRow {
    /** One-based variant index. */
    index: number;
    /** Display label with the value and unit. */
    label: string;
    /** Overridden parameter value. */
    value: number;
    /** `<base>-sweep-<n>` project name. */
    projectName: string;
    /** Session status. */
    status: OpenFOAMSweepStatus;
    /** Effective multiplication factor when available. */
    keff?: number;
    /** Reported power when available. */
    power?: number;
    /** k-eff difference against the first successful variant. */
    deltaKeff?: number;
    /** Build or run error for a failed variant. */
    error?: string;
}

/** Session comparison of the planned variants. */
export interface OpenFOAMSweepComparison {
    /** One row per planned variant, in plan order. */
    rows: OpenFOAMSweepRow[];
    /** Index of the first successful row; the delta baseline. */
    baselineIndex?: number;
    /** Baseline k-eff when a successful row exists. */
    baselineKeff?: number;
    /** Number of variants that succeeded. */
    succeeded: number;
    /** Number of variants that failed. */
    failed: number;
}

/** Find one parameter option. */
export function sweepParameterOption(parameter: OpenFOAMSweepParameter): OpenFOAMSweepParameterOption {
    return OPENFOAM_SWEEP_PARAMETER_OPTIONS.find((option) => option.value === parameter) ?? OPENFOAM_SWEEP_PARAMETER_OPTIONS[0];
}

/** Compact, stable display of one sweep value. */
export function formatSweepValue(value: number): string {
    return Number.isFinite(value) ? Number(value.toPrecision(6)).toString() : '—';
}

/** Signed k-eff delta with five decimals; `—` when no baseline value exists. */
export function formatSweepDeltaKeff(value: number | undefined): string {
    if (value === undefined || !Number.isFinite(value)) {
        return '—';
    }
    if (Math.abs(value) < 5e-6) {
        return '0.00000';
    }
    return `${value > 0 ? '+' : ''}${value.toFixed(5)}`;
}

/** Stable status label. */
export function sweepStatusLabel(status: OpenFOAMSweepStatus): string {
    switch (status) {
        case 'running':
            return 'Running';
        case 'succeeded':
            return 'Succeeded';
        case 'failed':
            return 'Failed';
        case 'queued':
        default:
            return 'Queued';
    }
}

/** Tone used by the shared badge and text classes. */
export function sweepStatusTone(status: OpenFOAMSweepStatus): ReadinessTone {
    switch (status) {
        case 'running':
            return 'warning';
        case 'succeeded':
            return 'ok';
        case 'failed':
            return 'error';
        case 'queued':
        default:
            return 'muted';
    }
}

/** Push one sweep finding. */
function pushSweepFinding(
    findings: OpenFOAMFinding[],
    code: string,
    message: string,
    parameter: OpenFOAMSweepParameter,
    suggestion?: string
): void {
    findings.push({
        severity: 'error',
        code,
        message,
        ...(suggestion === undefined ? {} : { suggestion }),
        path: parameter
    });
}

/**
 * Parse the comma-separated sweep values.
 *
 * Values must be finite, unique, and within the parameter's range; the input
 * is capped at {@link OPENFOAM_SWEEP_MAX_VARIANTS}. Empty tokens are ignored so
 * a trailing comma does not fail the plan.
 */
export function parseSweepValues(parameter: OpenFOAMSweepParameter, input: string): OpenFOAMSweepParseResult {
    const findings: OpenFOAMFinding[] = [];
    const tokens = input
        .split(',')
        .map((token) => token.trim())
        .filter((token) => token.length > 0);
    if (tokens.length === 0) {
        pushSweepFinding(findings, 'openfoam.sweep-empty', 'Enter at least one sweep value.', parameter);
        return { values: [], findings };
    }
    if (tokens.length > OPENFOAM_SWEEP_MAX_VARIANTS) {
        pushSweepFinding(
            findings,
            'openfoam.sweep-too-many',
            `A sweep is limited to ${OPENFOAM_SWEEP_MAX_VARIANTS} values.`,
            parameter,
            'Remove values until the sweep has at most five variants.'
        );
        return { values: [], findings };
    }

    const values: number[] = [];
    for (const token of tokens) {
        const parsed = Number(token);
        if (!Number.isFinite(parsed)) {
            pushSweepFinding(findings, 'openfoam.sweep-invalid-value', `'${token}' is not a finite number.`, parameter);
            continue;
        }
        if (parameter === 'fuelFraction') {
            if (parsed < 0 || parsed > 1) {
                pushSweepFinding(
                    findings,
                    'openfoam.sweep-out-of-range',
                    `Fuel fraction ${formatSweepValue(parsed)} must be between 0 and 1.`,
                    parameter
                );
                continue;
            }
        } else if (parsed <= 0) {
            pushSweepFinding(
                findings,
                'openfoam.sweep-out-of-range',
                `${sweepParameterOption(parameter).label} ${formatSweepValue(parsed)} must be positive.`,
                parameter
            );
            continue;
        }
        if (values.includes(parsed)) {
            pushSweepFinding(
                findings,
                'openfoam.sweep-duplicate',
                `Sweep values must be unique; ${formatSweepValue(parsed)} appears more than once.`,
                parameter
            );
            continue;
        }
        values.push(parsed);
    }
    return findings.length === 0 ? { values, findings } : { values: [], findings };
}

/** Strip the project suffix and fall back to the guided default name. */
function sweepBaseProjectName(form: OpenFOAMDashboardForm): string {
    const trimmed = form.projectName.trim();
    const withoutSuffix = trimmed.endsWith(OPENFOAM_PROJECT_SUFFIX) ? trimmed.slice(0, -OPENFOAM_PROJECT_SUFFIX.length) : trimmed;
    return withoutSuffix.length === 0 ? OPENFOAM_DEFAULT_PROJECT_NAME : withoutSuffix;
}

/** Apply one sweep parameter override to the guided build parameters. */
function overrideParameters(base: FfnBuildParameters, parameter: OpenFOAMSweepParameter, value: number): FfnBuildParameters {
    switch (parameter) {
        case 'slabHeight':
            return { ...base, length: value };
        case 'fuelFraction':
            return { ...base, fuelFraction: value };
        case 'endTime':
            return { ...base, endTime: value };
        default:
            return { ...base };
    }
}

/**
 * Build a sweep plan from the guided form and the values input.
 *
 * The base project name comes from the form (or the guided default) and each
 * variant appends `-sweep-<n>`. The guided physics stays fixed; only the
 * selected parameter changes.
 */
export function buildSweepPlan(
    form: OpenFOAMDashboardForm,
    parameter: OpenFOAMSweepParameter,
    valuesInput: string
): OpenFOAMSweepPlanResult {
    const parsed = parseSweepValues(parameter, valuesInput);
    if (parsed.findings.length > 0) {
        return { findings: parsed.findings };
    }
    const option = sweepParameterOption(parameter);
    const baseParameters = guidedCaseParameters(form);
    const baseProjectName = sweepBaseProjectName(form);
    const unit = option.unit === undefined ? '' : ` ${option.unit}`;
    return {
        findings: [],
        plan: {
            parameter,
            parameterLabel: option.label,
            values: parsed.values,
            baseProjectName,
            variants: parsed.values.map((value, index) => ({
                index: index + 1,
                label: `${option.label} ${formatSweepValue(value)}${unit}`,
                value,
                projectName: `${baseProjectName}-sweep-${index + 1}`,
                parameters: overrideParameters(baseParameters, parameter, value)
            }))
        }
    };
}

/**
 * Build the `buildCase` request for one planned variant.
 *
 * Returns `undefined` when the guided form has no output directory, because
 * the bridge requires one; the dashboard reports that before starting a sweep.
 */
export function sweepBuildRequest(
    form: OpenFOAMDashboardForm,
    variant: OpenFOAMSweepVariant,
    workspaceDirectory?: string
): BuildFfnCaseRequest | undefined {
    const outputDirectory = form.outputDirectory.trim();
    if (outputDirectory.length === 0) {
        return undefined;
    }
    const workspace = workspaceDirectory?.trim();
    return {
        outputDirectory,
        projectName: variant.projectName,
        templateId: OPENFOAM_GUIDED_TEMPLATE_ID,
        parameters: variant.parameters,
        ...(workspace === undefined || workspace.length === 0 ? {} : { workingDirectory: workspace })
    };
}

/**
 * Compare the planned variants with the outcomes recorded this session.
 *
 * The first succeeded row with a finite k-eff is the baseline; every other
 * succeeded row carries `keff - baselineKeff`. Queued and failed rows keep
 * their status and error text instead of inventing values.
 */
export function compareSweepRuns(
    variants: readonly OpenFOAMSweepVariant[] | undefined,
    outcomes: readonly OpenFOAMSweepOutcome[] | undefined
): OpenFOAMSweepComparison {
    const byIndex = new Map<number, OpenFOAMSweepOutcome>();
    for (const outcome of outcomes ?? []) {
        byIndex.set(outcome.index, outcome);
    }
    const rows: OpenFOAMSweepRow[] = (variants ?? []).map((variant) => {
        const outcome = byIndex.get(variant.index);
        return {
            index: variant.index,
            label: variant.label,
            value: variant.value,
            projectName: variant.projectName,
            status: outcome?.status ?? 'queued',
            ...(outcome?.keff === undefined ? {} : { keff: outcome.keff }),
            ...(outcome?.power === undefined ? {} : { power: outcome.power }),
            ...(outcome?.error === undefined ? {} : { error: outcome.error })
        };
    });
    const baseline = rows.find((row) => row.status === 'succeeded' && row.keff !== undefined && Number.isFinite(row.keff));
    const baselineKeff = baseline?.keff;
    for (const row of rows) {
        if (baselineKeff !== undefined && row.status === 'succeeded' && row.keff !== undefined && Number.isFinite(row.keff)) {
            row.deltaKeff = row.keff - baselineKeff;
        }
    }
    return {
        rows,
        ...(baseline === undefined ? {} : { baselineIndex: baseline.index, baselineKeff }),
        succeeded: rows.filter((row) => row.status === 'succeeded').length,
        failed: rows.filter((row) => row.status === 'failed').length
    };
}
