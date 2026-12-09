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

import { customProjectFindings, isCustomProject } from '../common/openfoam-custom-state';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { validateOpenFOAMState } from '../common/openfoam-state-schema';
import type { OpenFOAMCaseState } from '../common/openfoam-state-schema';
import type { FfnFinding, ListSavedFfnRunsResult, SavedFfnRun } from '../common/openfoam-studio-protocol';
import {
    isSweepParameter,
    nextSweepVariant,
    OPENFOAM_SWEEP_PARAMETERS,
    sweepBaseNeedsBuild,
    sweepValueFindings
} from '../common/openfoam-sweep';
import type {
    CreateFfnSweepRequest,
    FfnSweepExportRequest,
    FfnSweepExportResult,
    FfnSweepResult,
    FfnSweepRunLink,
    FfnSweepVariant,
    ListFfnSweepsResult,
    OpenFOAMSweepParameter,
    SavedFfnSweep,
    StartFfnSweepVariantRequest
} from '../common/openfoam-sweep';
import { ensureOwnedDirectory, prepareRunSnapshot, runsDirectory, savedProjectState } from './openfoam-run-store';
import type { PendingFfnRun } from './openfoam-run-store';

import type { OpenFOAMProjectState, Vector3 } from '../common/openfoam-custom-state';

interface SweepPlan {
    version: 1;
    parameter: OpenFOAMSweepParameter;
    values: number[];
    createdAt: string;
    base: OpenFOAMProjectState;
}

const sweepIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

function planRoot(projectFile: string): string {
    return path.join(runsDirectory(projectFile), '.sweeps');
}

function verifyDirectory(directory: string): void {
    if (!fs.lstatSync(directory).isDirectory()) {
        throw new Error('The sweep location must be a project directory.');
    }
}

function planDirectory(projectFile: string, id: string): string {
    if (typeof id !== 'string' || !sweepIdPattern.test(id)) {
        throw new Error('Invalid sweep ID.');
    }
    const root = planRoot(projectFile);
    verifyDirectory(path.dirname(root));
    verifyDirectory(root);
    const directory = path.join(root, id);
    verifyDirectory(directory);
    return directory;
}

function readPlan(directory: string): SweepPlan {
    const file = path.join(directory, 'plan.json');
    if (!fs.lstatSync(file).isFile()) {
        throw new Error('The sweep plan must be a regular file.');
    }
    const plan = JSON.parse(fs.readFileSync(file, 'utf8')) as SweepPlan;
    if (
        plan.version !== 1 ||
        !Number.isFinite(Date.parse(plan.createdAt)) ||
        !isSweepParameter(plan.parameter) ||
        !Array.isArray(plan.values) ||
        sweepValueFindings(plan.parameter, plan.values).length > 0 ||
        sweepBaseFindings(plan.base, plan.parameter, plan.values).length > 0
    ) {
        throw new Error('The sweep plan is invalid or has an unsupported version.');
    }
    return plan;
}

function sweepFinding(code: string, error: unknown, severity: 'error' | 'warning' = 'error'): FfnFinding {
    return { severity, code: 'openfoam.' + code, message: error instanceof Error ? error.message : String(error) };
}

function sweepBaseFindings(base: OpenFOAMProjectState, parameter: OpenFOAMSweepParameter, values: number[]): FfnFinding[] {
    const unavailable = () => [sweepFinding('sweep-parameter-unavailable', 'The sweep parameter is unavailable for this project.')];
    if (OPENFOAM_SWEEP_PARAMETERS[parameter].templateId === 'custom') {
        if (!isCustomProject(base) || base.kind !== 'custom' || base.solver !== 'buoyantPimpleFoam' || base.mesh?.kind !== 'block') {
            return [sweepFinding('sweep-custom-block', 'Convergence studies require a heated rectangular block case.')];
        }
        const findings = customProjectFindings(base, true);
        if (findings.length) {
            return findings;
        }
        if (
            base.patches?.filter((patch) => patch.role === 'inlet').length !== 1 ||
            base.patches?.filter((patch) => patch.role === 'outlet').length !== 1
        ) {
            return [sweepFinding('sweep-patches', 'Convergence studies require one inlet and one outlet.')];
        }
        const cellCount = base.mesh.cells!.reduce<number>((total, count) => total * count!, 1);
        const divisible = (duration: number, step: number) => {
            const steps = duration / step;
            return steps >= 1 && Math.abs(steps - Math.round(steps)) <= 1e-8;
        };
        if (parameter === 'meshRefinement' && values.some((factor) => cellCount * factor ** 3 > 2_000_000)) {
            return [sweepFinding('sweep-cell-limit', 'Keep every refined mesh within two million cells.')];
        }
        const steps = parameter === 'timeStep' ? values : [base.deltaT!];
        if (!divisible(base.endTime!, base.writeInterval!) || steps.some((step) => !divisible(base.writeInterval!, step))) {
            return [
                sweepFinding(
                    'sweep-common-time',
                    'Choose time steps that divide the write interval and a write interval that divides the end time.'
                )
            ];
        }
        return [];
    }
    return !isCustomProject(base) && base.templateId === OPENFOAM_SWEEP_PARAMETERS[parameter].templateId
        ? validateOpenFOAMState(base)
        : unavailable();
}

export function createSweep(request: CreateFfnSweepRequest): FfnSweepResult {
    try {
        const base = savedProjectState(request.projectFile);
        if (!isSweepParameter(request.parameter)) {
            throw new Error('Choose a supported sweep parameter.');
        }
        if (!Array.isArray(request.values)) {
            throw new Error('Sweep values must be a list of numbers.');
        }
        const findings = [
            ...sweepValueFindings(request.parameter, request.values),
            ...sweepBaseFindings(base, request.parameter, request.values)
        ];
        if (findings.length > 0) {
            return { success: false, findings };
        }
        if (!isCustomProject(base) && sweepBaseNeedsBuild(base)) {
            return { success: false, findings: [sweepFinding('sweep-base-needs-build', 'Build the FFTF case before saving a sweep.')] };
        }
        base.artifacts = {};
        const plan: SweepPlan = {
            version: 1,
            parameter: request.parameter,
            values: request.values,
            base,
            createdAt: new Date().toISOString()
        };
        const id = randomUUID();
        const root = planRoot(request.projectFile);
        ensureOwnedDirectory(path.dirname(root));
        ensureOwnedDirectory(root);
        const staging = fs.mkdtempSync(path.join(root, '.plan-'));
        try {
            fs.writeFileSync(path.join(staging, 'plan.json'), JSON.stringify(plan, undefined, 2), { mode: 0o600, flag: 'wx' });
            fs.renameSync(staging, path.join(root, id));
        } finally {
            fs.rmSync(staging, { recursive: true, force: true });
        }
        return { success: true, sweep: summarizeSweep(id, plan, []), findings: [] };
    } catch (error) {
        return { success: false, findings: [sweepFinding('sweep-create-failed', error)] };
    }
}

function attemptId(link: Pick<FfnSweepRunLink, 'sweepId' | 'index' | 'attempt'>): string {
    return [link.sweepId, link.index, link.attempt].join('-');
}

function sweepAttempts(runs: readonly SavedFfnRun[], id: string, index: number) {
    return runs
        .filter((run) => run.sweep?.sweepId === id && run.sweep.index === index && run.id === attemptId(run.sweep))
        .sort((a, b) => a.sweep!.attempt - b.sweep!.attempt)
        .map((run) => ({
            runId: run.id,
            jobId: run.status === 'running' ? run.sweep?.jobId : undefined,
            status: run.status,
            keff: run.result?.keff,
            power: run.result?.power,
            cfdMetrics: run.result?.cfdMetrics,
            error: run.result?.error ?? run.result?.findings.find((finding) => finding.severity === 'error')?.message
        }));
}

function summarizeSweep(id: string, plan: SweepPlan, runs: readonly SavedFfnRun[]): SavedFfnSweep {
    const variants: FfnSweepVariant[] = plan.values.map((value, position) => ({
        index: position + 1,
        value,
        attempts: sweepAttempts(runs, id, position + 1)
    }));
    const successful = variants.flatMap((variant) => {
        const attempt = variant.attempts.at(-1);
        return attempt?.status === 'succeeded' && attempt.keff !== undefined ? [{ variant, keff: attempt.keff }] : [];
    });
    const baseline = successful[0];
    if (baseline !== undefined) {
        for (const { variant, keff } of successful) {
            variant.deltaKeff = keff - baseline.keff;
        }
    }
    return {
        id,
        createdAt: plan.createdAt,
        parameter: plan.parameter,
        processes: isCustomProject(plan.base) ? (plan.base.kind === 'custom' ? (plan.base.processes ?? 1) : 1) : plan.base.run.processes,
        baseName: plan.base.metadata.name,
        variants,
        baselineIndex: baseline?.variant.index,
        baselineKeff: baseline?.keff
    };
}

export function listSweeps(projectFile: string, readRuns: () => ListSavedFfnRunsResult): ListFfnSweepsResult {
    try {
        const root = planRoot(projectFile);
        if (!fs.existsSync(root)) {
            return { success: true, sweeps: [], findings: [] };
        }
        verifyDirectory(path.dirname(root));
        verifyDirectory(root);
        const { runs, findings, success } = readRuns();
        const sweeps: SavedFfnSweep[] = [];
        for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
            if (!entry.isDirectory() || !sweepIdPattern.test(entry.name)) {
                continue;
            }
            try {
                const plan = readPlan(path.join(root, entry.name));
                sweeps.push(summarizeSweep(entry.name, plan, runs));
            } catch (error) {
                findings.push(sweepFinding('sweep-unreadable', 'Could not open sweep ' + entry.name + '. ' + String(error), 'warning'));
            }
        }
        sweeps.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
        return { success, sweeps, findings };
    } catch (error) {
        return { success: false, sweeps: [], findings: [sweepFinding('sweep-list-failed', error)] };
    }
}

function applyVariant(state: OpenFOAMProjectState, parameter: OpenFOAMSweepParameter, value: number): void {
    if (isCustomProject(state)) {
        if (state.kind !== 'custom' || state.mesh?.kind !== 'block' || !state.mesh.cells) {
            throw new Error('The saved convergence study requires a rectangular block.');
        }
        if (parameter === 'meshRefinement') {
            state.mesh.cells = state.mesh.cells.map((count) => count! * value) as Vector3;
        } else if (parameter === 'timeStep') {
            state.deltaT = value;
        }
        return;
    }
    switch (parameter) {
        case 'slabHeight':
            state.mesh.length = value;
            break;
        case 'endTime':
            state.run.endTime = value;
            break;
        case 'fuelFraction':
            state.nuclearData.zones[0].fuelFraction = value;
            break;
        case 'inletTemperature':
        case 'massFlowRate': {
            const metadata = state.metadata as OpenFOAMCaseState['metadata'] & { templateParameters?: Record<string, unknown> };
            metadata.templateParameters = { ...metadata.templateParameters, [parameter]: value };
            break;
        }
    }
}

export function prepareSweepAttempt(
    request: StartFfnSweepVariantRequest,
    jobId: string,
    readRuns: () => ListSavedFfnRunsResult
): PendingFfnRun {
    const { projectFile, sweepId, retryRunId } = request;
    const plan = readPlan(planDirectory(projectFile, sweepId));
    const { success, runs } = readRuns();
    if (!success) {
        throw new Error('Could not read the saved attempts for this sweep.');
    }
    const sweep = summarizeSweep(sweepId, plan, runs);
    const variant = nextSweepVariant(sweep);
    if (!variant || variant.index !== request.index) {
        throw new Error('The next sweep variant changed. Refresh the sweep and try again.');
    }
    const last = variant.attempts.at(-1);
    if (last?.status === 'running' || last?.runId !== retryRunId) {
        throw new Error('The variant is running or needs an explicit retry of its latest attempt.');
    }
    const link = { sweepId, index: variant.index, attempt: variant.attempts.length + 1, jobId };
    applyVariant(plan.base, sweep.parameter, variant.value);
    return prepareRunSnapshot(runsDirectory(projectFile), attemptId(link), plan.base, link);
}

export function exportSweep(request: FfnSweepExportRequest, readRuns: () => ListSavedFfnRunsResult): FfnSweepExportResult {
    try {
        const { projectFile, sweepId, format } = request;
        if (format !== 'csv' && format !== 'json') {
            throw new Error('Choose CSV or JSON for the sweep comparison.');
        }
        const directory = planDirectory(projectFile, sweepId);
        const plan = readPlan(directory);
        const { success, runs } = readRuns();
        if (!success) {
            throw new Error('Could not read the saved attempts for this sweep.');
        }
        const sweep = summarizeSweep(sweepId, plan, runs);
        const { label, unit } = OPENFOAM_SWEEP_PARAMETERS[sweep.parameter];
        const columns = [
            'index',
            'value',
            'status',
            'attempt',
            'runId',
            'keff',
            'power',
            'baselineIndex',
            'deltaKeff',
            'record',
            ...(isCustomProject(plan.base) ? (['time', 'pressureDrop', 'outletTemperature', 'peakTemperature'] as const) : [])
        ] as const;
        const rows = sweep.variants.flatMap<Partial<Record<(typeof columns)[number], string | number>>>((variant) => {
            const common = { index: variant.index, value: variant.value, baselineIndex: sweep.baselineIndex };
            if (variant.attempts.length === 0) {
                return [{ ...common, status: 'queued' }];
            }
            return variant.attempts.map(({ runId, status, keff, power, cfdMetrics }, idx) => ({
                ...common,
                status,
                attempt: idx + 1,
                runId,
                keff,
                power,
                ...cfdMetrics,
                deltaKeff: idx + 1 === variant.attempts.length ? variant.deltaKeff : undefined,
                record: '../../' + runId + '/run.json'
            }));
        });
        const content =
            format === 'json'
                ? JSON.stringify(
                      { version: 1, sweepId, parameter: sweep.parameter, label, unit, baselineIndex: sweep.baselineIndex, rows },
                      undefined,
                      2
                  ) + '\n'
                : [
                      ['parameter', 'unit', ...columns].join(','),
                      ...rows.map((row) => [sweep.parameter, unit, ...columns.map((column) => row[column] ?? '')].join(','))
                  ].join('\n') + '\n';
        const artifact = path.join(directory, 'comparison.' + format);
        const staging = path.join(directory, '.comparison-' + randomUUID());
        try {
            fs.writeFileSync(staging, content, { mode: 0o600, flag: 'wx' });
            fs.renameSync(staging, artifact);
        } finally {
            fs.rmSync(staging, { force: true });
        }
        return { success: true, artifact, findings: [] };
    } catch (error) {
        return { success: false, findings: [sweepFinding('sweep-export-failed', error)] };
    }
}
