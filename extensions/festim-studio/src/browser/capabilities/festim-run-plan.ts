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
 * Pure FESTIM run-plan planning.
 *
 * A run plan is a reviewable description of one local run or a bounded scalar
 * sweep: process count, optional MPI hosts, an optional scalar sweep, and
 * whether the case is saved before launch. Previewing builds the same state
 * clones and guard checks the Results tab uses, but writes no state, creates
 * no files, and never starts a solver. Applying re-checks the plan and then
 * delegates to the Results queue; this module owns no process launch.
 *
 * @module festim-studio/browser/capabilities
 */

import * as path from 'path';
import type { NukeChange, NukeChangeSet } from 'nuke-core/lib/common/nuke-capability-protocol';
import { isWithinWorkspace } from 'nuke-core/lib/browser/capabilities/nuke-capability-registry';
import {
    FESTIM_MAX_MPI_PROCESSES,
    FestimState,
    normalizeFestimHosts,
    normalizeFestimRunConfig,
    validateFestimState
} from '../../common/festim-state-schema';
import { checkParallelGuards, describeFestimParallelism } from '../../common/festim-run-command';
import { computeReadinessFromChecklist, computeSetupChecklist } from '../../common/run-readiness';
import {
    FESTIM_MAX_SWEEP_RUNS,
    buildFestimSweepPlan,
    describeSweepPath,
    type FestimSweepPath,
    type FestimSweepPlan
} from '../widgets/festim-dashboard/tabs/sweep-plan';

/** Read-only capability id that previews a run or sweep plan. */
export const PREVIEW_FESTIM_RUN_PLAN = 'nuke.festim.previewRunPlan';

/** Confirmed execute capability id that starts a reviewed run plan. */
export const APPLY_FESTIM_RUN_PLAN = 'nuke.festim.applyRunPlan';

/** Stable command id that opens Results with a run plan (never starts it). */
export const FESTIM_RUN_PLAN_COMMAND = 'nuke.festim.runPlan';

/** Scalar sweep paths accepted by the run-plan contract. */
export type FestimRunPlanSweepPathId = 'finalTime' | 'atol' | 'rtol' | 'temperature' | 'bcValue';

/** Accepted scalar sweep path ids in stable order. */
export const FESTIM_RUN_PLAN_SWEEP_PATHS: readonly FestimRunPlanSweepPathId[] = ['finalTime', 'atol', 'rtol', 'temperature', 'bcValue'];

/** Longest accepted custom run label. */
export const FESTIM_RUN_PLAN_MAX_LABEL_LENGTH = 120;

/** Longest accepted MPI host entry. */
const FESTIM_RUN_PLAN_MAX_HOST_LENGTH = 253;

/** Maximum accepted MPI host entries in one plan. */
const FESTIM_RUN_PLAN_MAX_HOSTS = 64;

const RAW_FILE_KEYS = ['modelPy', 'script', 'scriptPath', 'shell', 'command', 'mpirun'] as const;

const RAW_FILE_MESSAGE =
    'Raw model.py, shell commands, and mpirun arguments cannot be planned; use the case settings and the Results queue.';

const CASE_EXTENSION = '.nuke-festim';

/** Minimal environment snapshot the planner reads; the service status matches it. */
export interface FestimRunPlanEnvironment {
    readonly ready: boolean;
    readonly checking?: boolean;
    readonly error?: string;
    readonly missingPackages: readonly string[];
    readonly environment?: {
        readonly name?: string;
        readonly type?: string;
        readonly version?: string;
    };
    readonly pythonCommand?: string;
}

/** One resolved scalar sweep request. */
export interface FestimRunPlanSweepRequest {
    /** Internal sweep path used by the Results planner. */
    readonly path: FestimSweepPath;
    /** Capability-facing path id. */
    readonly pathId: FestimRunPlanSweepPathId;
    /** Boundary-condition or constant-temperature target id when supplied. */
    readonly targetId?: number;
    /** Authored values in order. */
    readonly values: readonly number[];
    /** Optional run labels in value order. */
    readonly labels?: readonly string[];
}

/** Parsed run-plan request shared by preview, apply, and the UI command. */
export interface FestimRunPlanRequest {
    /** Explicit absolute case path; must be the loaded case. */
    readonly casePath?: string;
    /** Requested MPI process count. */
    readonly processes?: number;
    /** Requested MPI hosts; an empty list explicitly clears the saved hosts. */
    readonly hosts?: readonly string[];
    /** Whether the hosts field was supplied (an empty list is meaningful). */
    readonly hostsProvided: boolean;
    /** Optional scalar sweep. */
    readonly sweep?: FestimRunPlanSweepRequest;
    /** Whether to save the case before launch. */
    readonly save?: boolean;
}

/** Normalized plan passed to the dashboard bridge. */
export interface FestimRunPlanExecution {
    /** Effective MPI process count. */
    readonly processes: number;
    /** Effective MPI hosts; omitted to preserve the current list, empty to clear it. */
    readonly hosts?: readonly string[];
    /** Optional scalar sweep with effective labels. */
    readonly sweep?: {
        readonly path: FestimRunPlanSweepPathId;
        readonly values: readonly number[];
        readonly labels?: readonly string[];
        readonly targetId?: number;
        readonly name: string;
    };
    /** Queue and run-history label for a single run. */
    readonly label?: string;
    /** Whether the apply step saves the case before launch. */
    readonly save?: boolean;
}

/** Result reported by the Results bridge after it enqueues a plan. */
export interface FestimRunPlanExecutionResult {
    /** Whether the plan was accepted into the existing Results queue. */
    readonly started: boolean;
    /** First queue row id, when a row was created. */
    readonly runId?: string;
    /** Total queue rows after the enqueue. */
    readonly queueLength?: number;
    /** Sweep rows and their plan directory. */
    readonly sweep?: {
        readonly name: string;
        readonly runIds: readonly string[];
        readonly directory?: string;
    };
    /** Saved case path after an explicit save. */
    readonly casePath?: string;
    /** Refusal or failure detail. */
    readonly message?: string;
}

/** Dashboard surface the apply capability delegates to. */
export interface FestimRunPlanHost {
    /** Apply a reviewed plan through the existing Results queue. */
    applyRunPlan(plan: FestimRunPlanExecution): Promise<FestimRunPlanExecutionResult>;
}

/** True when a widget exposes the run-plan bridge. */
export function isFestimRunPlanHost(value: unknown): value is FestimRunPlanHost {
    return value !== null && typeof value === 'object' && typeof (value as { applyRunPlan?: unknown }).applyRunPlan === 'function';
}

/** Command input shown in Results; omitted fields keep the current run config. */
export interface FestimRunPlanDisplay {
    /** Optional process override. */
    readonly processes?: number;
    /** Optional MPI host override; an empty list clears the saved hosts. */
    readonly hosts?: readonly string[];
    /** Optional scalar sweep. */
    readonly sweep?: {
        readonly path: FestimRunPlanSweepPathId;
        readonly values: readonly number[];
        readonly labels?: readonly string[];
        readonly targetId?: number;
        readonly name?: string;
    };
    /** Optional queue label. */
    readonly label?: string;
}

/** One sweep row shown in a preview or change set. */
export interface FestimRunPlanSweepRunSummary {
    /** Effective run label. */
    readonly label: string;
    /** Applied scalar value. */
    readonly value: number;
    /** Deterministic per-run folder name. */
    readonly directoryName: string;
}

/** Case summary attached to the preview data. */
export interface FestimRunPlanCaseSummary {
    readonly projectName: string;
    readonly meshKind: string;
    readonly transient: boolean;
    readonly finalTime?: number;
    readonly counts: {
        readonly materials: number;
        readonly species: number;
        readonly sources: number;
        readonly initialConditions: number;
        readonly boundaryConditions: number;
        readonly temperature: number;
        readonly exports: number;
    };
    readonly validation: {
        readonly valid: boolean;
        readonly errors: number;
        readonly warnings: number;
    };
}

/** Effective sweep summary in the preview data and change set. */
export interface FestimRunPlanSweepSummary {
    readonly path: FestimRunPlanSweepPathId;
    readonly targetId?: number;
    readonly pathLabel: string;
    readonly name: string;
    readonly values: readonly number[];
    readonly labels: readonly string[];
    readonly runs: readonly FestimRunPlanSweepRunSummary[];
}

/** Truthful result of planning one run or sweep. */
export interface FestimRunPlanPreview {
    readonly request: FestimRunPlanRequest;
    readonly execution: FestimRunPlanExecution;
    /** Loaded case path, or null for an unsaved case. */
    readonly casePath: string | null;
    readonly artifactDirectory: string;
    readonly save: boolean;
    readonly saveRequired: boolean;
    readonly ready: boolean;
    readonly blockers: readonly string[];
    readonly warnings: readonly string[];
    readonly sweep?: FestimRunPlanSweepSummary;
    readonly caseSummary: FestimRunPlanCaseSummary;
    readonly changeSet?: NukeChangeSet;
}

/** Parse result for raw capability or command input. */
export type FestimRunPlanParseResult =
    { readonly ok: true; readonly request: FestimRunPlanRequest } | { readonly ok: false; readonly message: string };

/** Parse result for the UI command's display input. */
export type FestimRunPlanCommandParseResult =
    { readonly ok: true; readonly plan?: FestimRunPlanDisplay } | { readonly ok: false; readonly message: string };

function asRecord(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function isFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

function hasRawFileKey(record: Record<string, unknown>): boolean {
    return RAW_FILE_KEYS.some((key) => record[key] !== undefined);
}

/** Safe MPI host token: hostnames, IPv4, bracketed IPv6, and slot suffixes. */
function isSafeHost(value: string): boolean {
    return value.length <= FESTIM_RUN_PLAN_MAX_HOST_LENGTH && /^[A-Za-z0-9._:[\]-]+$/.test(value);
}

/** Convert a capability sweep path id into the internal Results path. */
export function toFestimSweepPath(pathId: FestimRunPlanSweepPathId, targetId?: number): FestimSweepPath | undefined {
    switch (pathId) {
        case 'finalTime':
            return { kind: 'settings-finalTime' };
        case 'atol':
            return { kind: 'settings-atol' };
        case 'rtol':
            return { kind: 'settings-rtol' };
        case 'temperature':
            return { kind: 'temperature-constant' };
        case 'bcValue':
            return targetId !== undefined && Number.isInteger(targetId) && targetId >= 1
                ? { kind: 'boundary-condition-value', boundaryConditionId: targetId }
                : undefined;
        default:
            return undefined;
    }
}

/** Read the optional boolean save flag. */
function readSave(value: unknown): { readonly ok: true; readonly save?: boolean } | { readonly ok: false; readonly message: string } {
    if (value === undefined) {
        return { ok: true };
    }
    if (typeof value !== 'boolean') {
        return { ok: false, message: 'save must be a boolean.' };
    }
    return { ok: true, save: value };
}

/** Read and validate the optional sweep object. */
function readSweep(
    value: unknown
): { readonly ok: true; readonly sweep?: FestimRunPlanSweepRequest } | { readonly ok: false; readonly message: string } {
    if (value === undefined) {
        return { ok: true };
    }
    const record = asRecord(value);
    const pathId = record['path'];
    if (typeof pathId !== 'string' || !(FESTIM_RUN_PLAN_SWEEP_PATHS as readonly string[]).includes(pathId)) {
        return {
            ok: false,
            message: `sweep.path must be one of: ${FESTIM_RUN_PLAN_SWEEP_PATHS.join(', ')}.`
        };
    }
    const values = record['values'];
    if (!Array.isArray(values) || values.length === 0) {
        return { ok: false, message: 'sweep.values must hold at least one finite number.' };
    }
    if (values.length > FESTIM_MAX_SWEEP_RUNS) {
        return { ok: false, message: `A sweep accepts at most ${FESTIM_MAX_SWEEP_RUNS} values.` };
    }
    const parsedValues: number[] = [];
    for (const entry of values) {
        if (!isFiniteNumber(entry)) {
            return { ok: false, message: 'sweep.values must hold finite numbers only.' };
        }
        parsedValues.push(entry);
    }
    const targetId = record['targetId'];
    let resolvedTarget: number | undefined;
    if (targetId !== undefined) {
        if (typeof targetId !== 'number' || !Number.isInteger(targetId) || targetId < 1) {
            return { ok: false, message: 'sweep.targetId must be a positive integer id.' };
        }
        resolvedTarget = targetId;
    }
    if (pathId === 'bcValue' && resolvedTarget === undefined) {
        return { ok: false, message: 'sweep.targetId is required for a boundary-condition value sweep.' };
    }
    if (pathId !== 'bcValue' && pathId !== 'temperature' && resolvedTarget !== undefined) {
        return { ok: false, message: 'sweep.targetId only applies to a boundary-condition or constant-temperature sweep.' };
    }
    const labels = record['labels'];
    let parsedLabels: string[] | undefined;
    if (labels !== undefined) {
        if (!Array.isArray(labels) || labels.length !== parsedValues.length) {
            return { ok: false, message: 'sweep.labels must list one label per value.' };
        }
        const unique = new Set<string>();
        parsedLabels = [];
        for (const entry of labels) {
            if (typeof entry !== 'string' || entry.trim().length === 0) {
                return { ok: false, message: 'sweep.labels entries must be non-empty strings.' };
            }
            const trimmed = entry.trim();
            if (trimmed.length > FESTIM_RUN_PLAN_MAX_LABEL_LENGTH) {
                return {
                    ok: false,
                    message: `sweep.labels entries must be at most ${FESTIM_RUN_PLAN_MAX_LABEL_LENGTH} characters.`
                };
            }
            if (unique.has(trimmed)) {
                return { ok: false, message: `sweep.labels must be unique; "${trimmed}" is repeated.` };
            }
            unique.add(trimmed);
            parsedLabels.push(trimmed);
        }
    }
    const mapped = toFestimSweepPath(pathId as FestimRunPlanSweepPathId, resolvedTarget);
    if (mapped === undefined) {
        return { ok: false, message: 'Pick a boundary condition to sweep.' };
    }
    return {
        ok: true,
        sweep: {
            path: mapped,
            pathId: pathId as FestimRunPlanSweepPathId,
            ...(resolvedTarget !== undefined ? { targetId: resolvedTarget } : {}),
            values: parsedValues,
            ...(parsedLabels !== undefined ? { labels: parsedLabels } : {})
        }
    };
}

/**
 * Parse raw capability input for preview and apply.
 *
 * Only finite numbers, bounded host names, the supported sweep paths, and
 * per-value labels are accepted. Raw solver scripts, shell text, and mpirun
 * arguments are refused before any planning.
 */
export function parseFestimRunPlanInput(input: unknown): FestimRunPlanParseResult {
    const record = asRecord(input);
    if (hasRawFileKey(record)) {
        return { ok: false, message: RAW_FILE_MESSAGE };
    }
    const casePath = record['casePath'];
    if (casePath !== undefined && (typeof casePath !== 'string' || casePath.trim().length === 0)) {
        return { ok: false, message: 'casePath must be a non-empty absolute path.' };
    }
    if (typeof casePath === 'string' && casePath.length > 1024) {
        return { ok: false, message: 'casePath must be at most 1024 characters.' };
    }
    const processes = record['processes'];
    if (processes !== undefined) {
        if (typeof processes !== 'number' || !Number.isInteger(processes) || processes < 1 || processes > FESTIM_MAX_MPI_PROCESSES) {
            return {
                ok: false,
                message: `processes must be an integer between 1 and ${FESTIM_MAX_MPI_PROCESSES}.`
            };
        }
    }
    const rawHosts = record['hosts'];
    let hosts: string[] | undefined;
    let hostsProvided = false;
    if (rawHosts !== undefined) {
        if (!Array.isArray(rawHosts)) {
            return { ok: false, message: 'hosts must be a list of host names.' };
        }
        hostsProvided = true;
        const normalized: string[] = [];
        for (const entry of rawHosts) {
            if (typeof entry !== 'string') {
                return { ok: false, message: 'hosts entries must be strings.' };
            }
            const trimmed = entry.trim();
            if (!isSafeHost(trimmed)) {
                return { ok: false, message: `"${entry}" is not a safe MPI host name.` };
            }
            if (!normalized.includes(trimmed)) {
                normalized.push(trimmed);
            }
        }
        if (normalized.length > FESTIM_RUN_PLAN_MAX_HOSTS) {
            return { ok: false, message: `A run plan accepts at most ${FESTIM_RUN_PLAN_MAX_HOSTS} hosts.` };
        }
        hosts = normalized;
    }
    const save = readSave(record['save']);
    if (!save.ok) {
        return save;
    }
    const sweep = readSweep(record['sweep']);
    if (!sweep.ok) {
        return sweep;
    }
    return {
        ok: true,
        request: {
            ...(casePath !== undefined ? { casePath: casePath.trim() } : {}),
            ...(typeof processes === 'number' ? { processes } : {}),
            ...(hosts !== undefined ? { hosts } : {}),
            hostsProvided,
            ...(sweep.sweep !== undefined ? { sweep: sweep.sweep } : {}),
            ...(save.save !== undefined ? { save: save.save } : {})
        }
    };
}

/**
 * Parse `nuke.festim.runPlan` command arguments into a display plan. The
 * command only opens Results; it never starts the solver.
 */
export function parseFestimRunPlanCommandArgs(input: unknown): FestimRunPlanCommandParseResult {
    const record = asRecord(input);
    const labelValue = record['label'];
    let label: string | undefined;
    if (labelValue !== undefined) {
        if (typeof labelValue !== 'string' || labelValue.trim().length === 0) {
            return { ok: false, message: 'label must be a non-empty string.' };
        }
        label = labelValue.trim();
        if (label.length > FESTIM_RUN_PLAN_MAX_LABEL_LENGTH) {
            return { ok: false, message: `label must be at most ${FESTIM_RUN_PLAN_MAX_LABEL_LENGTH} characters.` };
        }
    }
    const nameValue = record['sweep'] !== undefined ? asRecord(record['sweep'])['name'] : undefined;
    let sweepName: string | undefined;
    if (nameValue !== undefined) {
        if (typeof nameValue !== 'string' || nameValue.trim().length === 0) {
            return { ok: false, message: 'sweep.name must be a non-empty string.' };
        }
        sweepName = nameValue.trim();
        if (sweepName.length > FESTIM_RUN_PLAN_MAX_LABEL_LENGTH) {
            return { ok: false, message: `sweep.name must be at most ${FESTIM_RUN_PLAN_MAX_LABEL_LENGTH} characters.` };
        }
    }
    const parsed = parseFestimRunPlanInput({
        ...(record['processes'] !== undefined ? { processes: record['processes'] } : {}),
        ...(record['hosts'] !== undefined ? { hosts: record['hosts'] } : {}),
        ...(record['sweep'] !== undefined ? { sweep: { ...asRecord(record['sweep']), name: undefined } } : {})
    });
    if (!parsed.ok) {
        return parsed;
    }
    const request = parsed.request;
    if (request.processes === undefined && !request.hostsProvided && request.sweep === undefined && label === undefined) {
        return { ok: true };
    }
    return {
        ok: true,
        plan: {
            ...(request.processes !== undefined ? { processes: request.processes } : {}),
            ...(request.hostsProvided ? { hosts: request.hosts ?? [] } : {}),
            ...(request.sweep !== undefined
                ? {
                      sweep: {
                          path: request.sweep.pathId,
                          values: request.sweep.values,
                          ...(request.sweep.labels !== undefined ? { labels: request.sweep.labels } : {}),
                          ...(request.sweep.targetId !== undefined ? { targetId: request.sweep.targetId } : {}),
                          ...(sweepName !== undefined ? { name: sweepName } : {})
                      }
                  }
                : {}),
            ...(label !== undefined ? { label } : {})
        }
    };
}

function cloneState(state: FestimState): FestimState {
    return JSON.parse(JSON.stringify(state)) as FestimState;
}

/** Deterministic change-set id for one execution plan. */
function runPlanChangeSetId(execution: FestimRunPlanExecution): string {
    const serialized = JSON.stringify(execution);
    let hash = 0;
    for (let index = 0; index < serialized.length; index += 1) {
        hash = (hash * 31 + serialized.charCodeAt(index)) >>> 0;
    }
    return `festim-run-plan-${hash.toString(36)}`;
}

/** Build the case summary shown beside a plan. */
function caseSummary(state: FestimState): FestimRunPlanCaseSummary {
    const validation = validateFestimState(state);
    const errors = validation.issues.filter((issue) => issue.severity === 'error').length;
    const warnings = validation.issues.filter((issue) => issue.severity === 'warning').length;
    const finalTime = state.settings.finalTime;
    return {
        projectName: state.metadata?.name?.trim() || 'FESTIM case',
        meshKind: state.mesh[0]?.kind ?? 'none',
        transient: state.settings.transient === true,
        ...(isFiniteNumber(finalTime) ? { finalTime } : {}),
        counts: {
            materials: state.materials.length,
            species: state.species.length,
            sources: state.sources.length,
            initialConditions: state.initialConditions.length,
            boundaryConditions: state.boundaryConditions.length,
            temperature: state.temperature.length,
            exports: state.exports.length
        },
        validation: { valid: validation.valid, errors, warnings }
    };
}

/** Effective sweep summary with custom labels applied to the plan rows. */
function summarizeSweep(plan: FestimSweepPlan, request: FestimRunPlanSweepRequest): FestimRunPlanSweepSummary {
    const labels = request.labels ?? plan.runs.map((run) => run.label);
    return {
        path: request.pathId,
        ...(request.targetId !== undefined ? { targetId: request.targetId } : {}),
        pathLabel: plan.pathLabel,
        name: plan.name,
        values: request.values,
        labels,
        runs: plan.runs.map((run, index) => ({
            label: labels[index] ?? run.label,
            value: run.value,
            directoryName: run.directoryName
        }))
    };
}

/** Build the truthful change set for a ready plan. */
function buildChangeSet(
    preview: Omit<FestimRunPlanPreview, 'changeSet'>,
    currentProcesses: number,
    currentHosts: readonly string[],
    hostsChanged: boolean
): NukeChangeSet {
    const changes: NukeChange[] = [
        {
            path: 'run.processes',
            label: 'Processes',
            kind: 'update',
            before: currentProcesses,
            after: preview.execution.processes
        }
    ];
    if (hostsChanged) {
        changes.push({
            path: 'run.hosts',
            label: 'MPI hosts',
            kind: 'update',
            before: currentHosts,
            after: preview.execution.hosts ?? []
        });
    }
    if (preview.save) {
        changes.push({ path: 'run.save', label: 'Save before run', kind: 'update', before: false, after: true });
    }
    if (preview.sweep !== undefined) {
        changes.push({
            path: 'run.sweep',
            label: `${preview.sweep.pathLabel} sweep`,
            kind: 'add',
            after: {
                path: preview.sweep.path,
                ...(preview.sweep.targetId !== undefined ? { targetId: preview.sweep.targetId } : {}),
                values: preview.sweep.values,
                labels: preview.sweep.labels,
                runs: preview.sweep.runs
            }
        });
    }
    changes.push({
        path: 'run.artifactDirectory',
        label: 'Artifact directory',
        kind: 'add',
        after: preview.artifactDirectory
    });
    const mode = describeFestimParallelism({ processes: preview.execution.processes, hosts: [...(preview.execution.hosts ?? [])] });
    const sweepText = preview.sweep !== undefined ? ` Sweep ${preview.sweep.pathLabel} over ${preview.sweep.values.length} values.` : '';
    const saveText = preview.save && preview.saveRequired ? ' The unsaved case is saved before launch.' : '';
    return {
        id: runPlanChangeSetId(preview.execution),
        title: 'FESTIM run plan',
        summary: `Run "${preview.caseSummary.projectName}" (${mode}) in ${preview.artifactDirectory}.${sweepText}${saveText}`,
        changes,
        applyCapability: APPLY_FESTIM_RUN_PLAN
    };
}

/** Options for {@link buildFestimRunPlanPreview}. */
export interface BuildFestimRunPlanOptions {
    /** Current case state; the planner never mutates it. */
    readonly state: FestimState;
    /** Loaded project path, or undefined for an unsaved case. */
    readonly projectPath?: string;
    /** Open workspace roots. */
    readonly workspaceRoots: readonly string[];
    /** Current environment readiness snapshot. */
    readonly environment: FestimRunPlanEnvironment;
    /** Parsed request. */
    readonly request: FestimRunPlanRequest;
    /** Whether the loaded project has unsaved edits. */
    readonly dirty?: boolean;
}

/**
 * Plan one run or sweep from the current case.
 *
 * Every blocking condition the Results run path enforces is reported here:
 * an invalid case path, an unavailable environment, refused parallel guards,
 * an invalid sweep, a full/invalid configuration, and an unsaved case that
 * refuses the save. Advisory setup and validation findings stay warnings so a
 * preview never claims more authority than the UI run button.
 */
export function buildFestimRunPlanPreview(options: BuildFestimRunPlanOptions): FestimRunPlanPreview {
    const { state, projectPath, request, environment } = options;
    const blockers: string[] = [];
    const warnings: string[] = [];
    const currentConfig = normalizeFestimRunConfig(state.run);
    const currentProcesses = currentConfig.processes ?? 1;
    const currentHosts = currentConfig.hosts ?? [];
    const workspaceRoot = options.workspaceRoots[0];

    if (request.casePath !== undefined) {
        if (!path.isAbsolute(request.casePath)) {
            blockers.push('casePath must be an absolute .nuke-festim path.');
        } else if (!request.casePath.toLowerCase().endsWith(CASE_EXTENSION)) {
            blockers.push('casePath must name a .nuke-festim project.');
        } else if (!isWithinWorkspace(request.casePath, options.workspaceRoots)) {
            blockers.push('casePath must be inside the workspace.');
        } else if (projectPath === undefined) {
            blockers.push('casePath is not the loaded case; open the file to inspect it.');
        } else if (path.resolve(request.casePath) !== path.resolve(projectPath)) {
            blockers.push('casePath is not the loaded case; open the file to inspect it.');
        }
    }
    if (projectPath !== undefined && !isWithinWorkspace(projectPath, options.workspaceRoots)) {
        blockers.push('The active FESTIM case is outside the workspace; open a case inside the workspace to plan a run.');
    }

    if (environment.checking === true) {
        blockers.push('The FESTIM environment check is still running. Try again when it finishes.');
    } else if (!environment.ready) {
        const missing = environment.missingPackages.filter((entry) => entry.trim().length > 0);
        if (missing.length > 0) {
            blockers.push(`Missing required FESTIM packages: ${missing.join(', ')}.`);
        } else {
            blockers.push(environment.error ?? 'Select a Python environment with FESTIM and DOLFINx before running.');
        }
    } else if (environment.pythonCommand === undefined || environment.pythonCommand.trim().length === 0) {
        blockers.push('The selected environment has no Python interpreter; reselect it in Nuke Core.');
    }

    const processes = request.processes ?? currentProcesses;
    const hosts = request.hostsProvided ? normalizeFestimHosts(request.hosts) : currentHosts;
    const plannedRun = hosts.length > 0 ? { processes, hosts } : { processes };
    const plannedState = cloneState(state);
    plannedState.run = plannedRun;
    const guards = checkParallelGuards(plannedState, plannedRun);
    if (guards.refused !== undefined) {
        blockers.push(guards.refused);
    }
    warnings.push(...guards.warnings);
    if (hosts.length > 0 && processes <= 1) {
        warnings.push('MPI hosts are ignored for a serial run (processes: 1).');
    }

    let sweepPlan: FestimSweepPlan | undefined;
    let sweepSummary: FestimRunPlanSweepSummary | undefined;
    if (request.sweep !== undefined) {
        if (request.sweep.path.kind === 'temperature-constant' && request.sweep.targetId !== undefined) {
            const target = state.temperature.find((entry) => entry.id === request.sweep?.targetId);
            const selected = state.temperature.find((entry) => entry.kind === 'constant');
            if (target === undefined) {
                blockers.push(`Temperature definition #${request.sweep.targetId} was not found.`);
            } else if (target.kind !== 'constant' || target.value === undefined) {
                blockers.push(`Temperature definition #${request.sweep.targetId} is not a constant temperature.`);
            } else if (selected !== undefined && selected.id !== target.id) {
                blockers.push(
                    `The constant-temperature sweep targets the first constant definition (#${selected.id}); remove or reorder definitions to target #${target.id}.`
                );
            }
        } else if (request.sweep.path.kind === 'temperature-constant') {
            const constants = state.temperature.filter((entry) => entry.kind === 'constant');
            if (constants.length > 1) {
                warnings.push(`The sweep targets the first constant temperature definition (#${constants[0].id}).`);
            }
        }
        const planName = `${describeSweepPath(plannedState, request.sweep.path)} sweep`;
        sweepPlan = buildFestimSweepPlan(plannedState, {
            path: request.sweep.path,
            values: request.sweep.values,
            name: planName
        });
        blockers.push(...sweepPlan.errors);
        warnings.push(...sweepPlan.warnings);
        if (sweepPlan.errors.length === 0) {
            sweepSummary = summarizeSweep(sweepPlan, request.sweep);
        }
    }

    if (workspaceRoot === undefined) {
        blockers.push('Open a workspace folder before planning a run; artifacts need a workspace directory.');
    }
    const casePath = projectPath ?? null;
    const baseDirectory = projectPath !== undefined ? path.dirname(projectPath) : workspaceRoot;
    const artifactDirectory =
        baseDirectory !== undefined ? (sweepPlan !== undefined ? path.join(baseDirectory, 'sweep-runs') : baseDirectory) : '';
    const saveRequired = projectPath === undefined;
    const save = request.save ?? saveRequired;
    if (saveRequired && !save) {
        blockers.push('Save the project or set save to true before running; the run needs a project working directory.');
    }
    if (saveRequired && workspaceRoot !== undefined) {
        warnings.push('The unsaved case is saved into the workspace root with a timestamped name before launch.');
    } else if (!saveRequired && save) {
        warnings.push('The plan saves the active project before launch.');
    } else if (!saveRequired && options.dirty === true) {
        warnings.push('The project has unsaved edits; the run uses the in-memory case while the file keeps its last saved content.');
    }

    const checklist = computeSetupChecklist(plannedState);
    const readiness = computeReadinessFromChecklist(checklist);
    if (!readiness.ready) {
        warnings.push(`The setup checklist is incomplete (${readiness.missing.join(', ')}); the run may stop before the solver starts.`);
    }
    const summary = caseSummary(plannedState);
    if (summary.validation.errors > 0) {
        warnings.push(
            `The case has ${summary.validation.errors} schema error${summary.validation.errors === 1 ? '' : 's'}; validate and fix them before running.`
        );
    }

    const execution: FestimRunPlanExecution = {
        processes,
        ...(request.hostsProvided || hosts.length > 0 ? { hosts } : {}),
        ...(request.sweep !== undefined && sweepSummary !== undefined
            ? {
                  sweep: {
                      path: request.sweep.pathId,
                      values: request.sweep.values,
                      ...(request.sweep.labels !== undefined ? { labels: request.sweep.labels } : {}),
                      ...(request.sweep.targetId !== undefined ? { targetId: request.sweep.targetId } : {}),
                      name: sweepSummary.name
                  }
              }
            : {}),
        save
    };
    const hostsChanged =
        request.hostsProvided || currentHosts.length !== hosts.length || currentHosts.some((host, index) => hosts[index] !== host);
    const preview: FestimRunPlanPreview = {
        request,
        execution,
        casePath,
        artifactDirectory,
        save,
        saveRequired,
        ready: blockers.length === 0,
        blockers,
        warnings,
        ...(sweepSummary !== undefined ? { sweep: sweepSummary } : {}),
        caseSummary: summary
    };
    if (!preview.ready) {
        return preview;
    }
    return {
        ...preview,
        changeSet: buildChangeSet(preview, currentProcesses, currentHosts, hostsChanged)
    };
}
