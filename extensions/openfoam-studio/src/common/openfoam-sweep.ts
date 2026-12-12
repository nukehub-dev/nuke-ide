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

import type { FfnFinding, FfnProbeRequest, SavedFfnRun } from './openfoam-studio-protocol';
import type { OpenFOAMCaseState } from './openfoam-state-schema';

export const OPENFOAM_SWEEP_MAX_VARIANTS = 5;

/** Default per-variant run timeout in seconds when a sweep froze none (one hour). */
export const OPENFOAM_SWEEP_DEFAULT_TIMEOUT_SECONDS = 3600;

/** Maximum per-variant run timeout in seconds (seven days), matching the run timeout cap. */
export const OPENFOAM_SWEEP_MAX_TIMEOUT_SECONDS = 7 * 24 * 3600;

/** FFTF limits match the inlet temperature and mass flow descriptors in the case catalog. */
export const OPENFOAM_SWEEP_PARAMETERS = {
    slabHeight: { templateId: 'slab-1d-1g', label: 'Slab height', unit: 'm', minimum: Number.MIN_VALUE, maximum: Number.MAX_VALUE },
    fuelFraction: { templateId: 'slab-1d-1g', label: 'Fuel fraction', unit: '', minimum: 0, maximum: 1 },
    endTime: { templateId: 'slab-1d-1g', label: 'End time', unit: 's', minimum: Number.MIN_VALUE, maximum: Number.MAX_VALUE },
    inletTemperature: { templateId: '2d-fftf', label: 'Coolant inlet temperature', unit: 'K', minimum: 250, maximum: 1200 },
    massFlowRate: { templateId: '2d-fftf', label: 'Primary mass flow', unit: 'kg/s', minimum: 1, maximum: 1e6 },
    meshRefinement: { templateId: 'custom', label: 'Mesh refinement factor', unit: '', minimum: 1, maximum: 8 },
    timeStep: { templateId: 'custom', label: 'Time step', unit: 's', minimum: Number.MIN_VALUE, maximum: Number.MAX_VALUE }
} as const;

export type OpenFOAMSweepParameter = keyof typeof OPENFOAM_SWEEP_PARAMETERS;

export interface CreateFfnSweepRequest {
    projectFile: string;
    parameter: OpenFOAMSweepParameter;
    values: number[];
    /** Per-variant run timeout in seconds; frozen into the sweep plan at creation. */
    timeoutSeconds?: number;
}

export interface StartFfnSweepVariantRequest extends FfnProbeRequest {
    projectFile: string;
    sweepId: string;
    index: number;
    /** The last attempt the user elected to retry. Omit for an unstarted variant. */
    retryRunId?: string;
    /** Per-variant run timeout in seconds; omitted uses the sweep's frozen timeout. */
    timeoutSeconds?: number;
}

export interface FfnSweepExportRequest {
    projectFile: string;
    sweepId: string;
    format: 'csv' | 'json';
}

export const MAX_SWEEP_VERIFICATION_MEASUREMENTS = 5;

export interface SweepVerificationMetric {
    quantity: 'pressureDrop' | 'interfaceHeat' | 'point';
    point?: Extract<import('./openfoam-sampling').OpenFOAMSample, { kind: 'point' }>;
    /** Maximum absolute difference from the reference, in the measured units. */
    tolerance?: number;
}

export interface SweepVerification extends SweepVerificationMetric {
    timeId: string;
    additional?: SweepVerificationMetric[];
}

export interface SweepVerificationRequest extends FfnProbeRequest {
    projectFile: string;
    sweepId: string;
    action: 'save' | 'measure' | 'export';
    definition?: SweepVerification;
    /** Timeout in seconds for verification work; omitted uses the sweep's frozen timeout. */
    timeoutSeconds?: number;
}

export interface SweepVerificationRow {
    index: number;
    value: number;
    runId?: string;
    input?: string;
    timeId: string;
    unit?: string;
    values?: number[];
    /** Checked mesh and frozen settings for the exact measured attempt. */
    meshConvergence?: { cells?: number; geometry: string; settings: string; timeStep?: number };
    difference?: number[];
    verdict?: 'reference' | 'within' | 'outside' | 'missing' | 'incompatible';
    detail?: string;
}

export interface SweepMeasurementResult {
    metric: SweepVerificationMetric;
    method: string;
    rows: SweepVerificationRow[];
    referenceIndex?: number;
}

export interface SweepVerificationResult {
    success: boolean;
    findings: FfnFinding[];
    definition?: SweepVerification;
    measurements?: SweepMeasurementResult[];
    rows?: SweepVerificationRow[];
    referenceIndex?: number;
    artifact?: string;
}

export interface FfnSweepRunLink {
    sweepId: string;
    index: number;
    attempt: number;
    jobId: string;
}

export interface FfnSweepAttempt {
    runId: string;
    jobId?: string;
    status: SavedFfnRun['status'];
    keff?: number;
    power?: number;
    cfdMetrics?: import('./openfoam-studio-protocol').FfnCfdMetrics;
    error?: string;
}

export interface FfnSweepVariant {
    index: number;
    value: number;
    attempts: FfnSweepAttempt[];
    deltaKeff?: number;
}

export interface SavedFfnSweep {
    id: string;
    createdAt: string;
    parameter: OpenFOAMSweepParameter;
    /** Frozen per-variant timeout in seconds; older sweeps without one read as the default. */
    timeoutSeconds?: number;
    processes: number;
    baseName: string;
    variants: FfnSweepVariant[];
    baselineIndex?: number;
    baselineKeff?: number;
    customSolver?: import('./openfoam-custom-state').CustomSolver;
    targetTime?: number;
    /** Realized block cell count of the unrefined base plan, when the plan uses a block mesh. */
    baseCells?: number;
    verification?: SweepVerification;
}

export interface FfnSweepResult {
    success: boolean;
    findings: FfnFinding[];
    sweep?: SavedFfnSweep;
}

export interface ListFfnSweepsResult {
    success: boolean;
    findings: FfnFinding[];
    sweeps: SavedFfnSweep[];
}

export interface FfnSweepExportResult {
    success: boolean;
    findings: FfnFinding[];
    artifact?: string;
}

export function isSweepParameter(value: unknown): value is OpenFOAMSweepParameter {
    return typeof value === 'string' && Object.prototype.hasOwnProperty.call(OPENFOAM_SWEEP_PARAMETERS, value);
}

export function sweepValueFindings(parameter: OpenFOAMSweepParameter, values: readonly number[]): FfnFinding[] {
    const { label, minimum, maximum } = OPENFOAM_SWEEP_PARAMETERS[parameter];
    const finding = (suffix: string, message: string): FfnFinding => ({
        severity: 'error',
        code: 'openfoam.sweep-' + suffix,
        message,
        path: parameter
    });
    if (values.length === 0) {
        return [finding('empty', 'Enter at least one sweep value.')];
    }
    if (values.length > OPENFOAM_SWEEP_MAX_VARIANTS) {
        return [finding('too-many', 'A sweep is limited to ' + OPENFOAM_SWEEP_MAX_VARIANTS + ' values.')];
    }
    if (values.some((value) => !Number.isFinite(value))) {
        return [finding('invalid-value', 'Enter finite numbers for the sweep values.')];
    }
    if (values.some((value) => value < minimum || value > maximum)) {
        const range = minimum === Number.MIN_VALUE ? 'positive' : 'between ' + minimum + ' and ' + maximum;
        return [finding('out-of-range', label + ' must be ' + range + '.')];
    }
    if (parameter === 'meshRefinement' && values.some((value) => !Number.isInteger(value))) {
        return [finding('invalid-refinement', 'Enter whole-number mesh refinement factors.')];
    }
    if (new Set(values).size !== values.length) {
        return [finding('duplicate', 'Sweep values must be unique.')];
    }
    return [];
}

/**
 * Validate an optional sweep timeout supplied directly on a request. An
 * omitted timeout is valid; a present one must be a whole number of seconds
 * within the same bounds the backend enforces for a run timeout.
 */
export function sweepTimeoutFindings(timeoutSeconds: unknown): FfnFinding[] {
    if (timeoutSeconds === undefined) {
        return [];
    }
    if (
        typeof timeoutSeconds !== 'number' ||
        !Number.isInteger(timeoutSeconds) ||
        timeoutSeconds < 1 ||
        timeoutSeconds > OPENFOAM_SWEEP_MAX_TIMEOUT_SECONDS
    ) {
        return [
            {
                severity: 'error',
                code: 'openfoam.sweep-timeout-invalid',
                message:
                    'Enter a whole-number run timeout between 1 and ' +
                    OPENFOAM_SWEEP_MAX_TIMEOUT_SECONDS +
                    ' seconds (seven days), or omit it to use the default.',
                path: 'timeoutSeconds'
            }
        ];
    }
    return [];
}

/**
 * Resolve a stored or omitted sweep timeout with the backend's run-timeout
 * semantics: a positive finite number is floored and capped at seven days,
 * and anything else falls back to the one-hour default. Used when reading a
 * frozen plan so sweeps saved before the field existed keep a defined value.
 */
export function resolveSweepTimeoutSeconds(value: unknown): number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
        return OPENFOAM_SWEEP_DEFAULT_TIMEOUT_SECONDS;
    }
    return Math.min(Math.floor(value), OPENFOAM_SWEEP_MAX_TIMEOUT_SECONDS);
}

export function nextSweepVariant(sweep: SavedFfnSweep | undefined): FfnSweepVariant | undefined {
    return sweep?.variants.find((variant) => variant.attempts.at(-1)?.status !== 'succeeded');
}

export function sweepBaseNeedsBuild(state: OpenFOAMCaseState): boolean {
    return state.templateId === '2d-fftf' && !('geometry' in state.mesh && state.mesh.geometry === '2d-fftf-wedge');
}
