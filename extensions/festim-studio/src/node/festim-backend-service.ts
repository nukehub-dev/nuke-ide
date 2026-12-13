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
 * Nuke FESTIM backend service.
 *
 * Spawns the Python FESTIM service in the active nuke-core Python environment
 * and parses its single stdout JSON result line. Progress and diagnostics are
 * the service's stderr stream.
 *
 * @module festim-studio/node
 */

import { injectable, inject } from '@theia/core/shared/inversify';
import { resolvePythonScript } from 'nuke-core/lib/node/utils/script-resolver';
import { NukeCoreBackendService, NukeCoreBackendServiceInterface } from 'nuke-core/lib/common';
import type { ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
    FestimBackendService,
    CancelJobRequest,
    FestimMpiConfig,
    FitCaseProgress,
    FitCaseProgressRequest,
    FitCaseRequest,
    FitCaseResult,
    GenerateModelPyRequest,
    GenerateModelPyResult,
    HealthCheckRequest,
    HealthCheckResult,
    HtmListRequest,
    HtmListResult,
    HtmMaterialCardRequest,
    HtmMaterialCardResult,
    HtmPropertiesRequest,
    HtmPropertiesResult,
    OpenMcHandoffApplyRequest,
    OpenMcHandoffApplyResult,
    OpenMcHandoffPreviewRequest,
    OpenMcHandoffPreviewResult,
    RunCaseRequest,
    RunCaseResult,
    SaveProjectRequest,
    SaveProjectResult,
    ValidateRequest,
    ValidateResult
} from '../common/festim-protocol';
import type {
    CfdCaseInspection,
    CfdFieldSummary,
    CfdHandoffApplyResult,
    CfdHandoffPreviewResult,
    CfdHandoffRequest,
    CfdPatch
} from '../common/festim-protocol';
import type { FestimLaunchCommand } from '../common/festim-run-command';
import { buildFestimRunCommand, checkParallelGuards, describeFestimParallelism, isMultiProcessMpi } from '../common/festim-run-command';
import type { FestimValidationIssue, FestimValidationResult } from '../common/festim-state-schema';
import { FESTIM_STATE_SCHEMA_VERSION, FESTIM_TROUBLESHOOTING } from '../common/festim-state-schema';

export { checkParallelGuards, isMultiProcessMpi };
export type { FestimParallelGuards } from '../common/festim-run-command';

/**
 * Maximum characters of a service's stdout/stderr kept in memory, mirroring
 * the openmc-studio runner. The Python services print their one small JSON
 * result line last, so keeping only the trailing 1 MB preserves the backwards
 * scan for that line while bounding memory for chatty services.
 */
export const MAX_CAPTURED_OUTPUT_CHARS = 1024 * 1024;

/**
 * Append a chunk to a captured-output buffer, keeping only the trailing
 * {@link MAX_CAPTURED_OUTPUT_CHARS} characters. Implemented locally so this
 * extension does not have to depend on another extension's published lib.
 */
export function appendOutputTail(buffer: string, chunk: string): string {
    const combined = buffer + chunk;
    return combined.length > MAX_CAPTURED_OUTPUT_CHARS ? combined.slice(combined.length - MAX_CAPTURED_OUTPUT_CHARS) : combined;
}

/**
 * Build the argument list for ``python/validate_festim_case.py --request``.
 *
 * The request payload travels through a temp JSON file; only the file path is
 * an argv entry. Exported for unit testing; callers should use
 * {@link FestimBackendServiceImpl.validate}.
 */
export function buildValidateArgs(scriptPath: string, requestPath: string): string[] {
    return [scriptPath, '--request', requestPath];
}

/**
 * Build the argument list for ``python/festim_service.py --request`` for
 * model generation.
 *
 * Exported for unit testing; callers should use
 * {@link FestimBackendServiceImpl.generateModelPy}.
 */
export function buildGenerateArgs(scriptPath: string, requestPath: string): string[] {
    return [scriptPath, '--request', requestPath];
}

/**
 * Build the argument list for ``python/openmc_handoff.py --request``.
 *
 * The request payload travels through a temp JSON file; only the file path is
 * an argv entry. Exported for unit testing; callers should use
 * {@link FestimBackendServiceImpl.previewOpenMcHandoff} /
 * {@link FestimBackendServiceImpl.applyOpenMcHandoff}.
 */
export function buildHandoffArgs(scriptPath: string, requestPath: string): string[] {
    return [scriptPath, '--request', requestPath];
}

/**
 * Build the argument list for ``python/cfd_handoff.py --request``.
 *
 * The request payload travels through a temp JSON file; only the file path is
 * an argv entry. Exported for unit testing; callers should use
 * {@link FestimBackendServiceImpl.previewCfdHandoff} /
 * {@link FestimBackendServiceImpl.applyCfdHandoff}.
 */
export function buildCfdHandoffArgs(scriptPath: string, requestPath: string): string[] {
    return [scriptPath, '--request', requestPath];
}

/**
 * Build the argument list for ``python/tds_fitting.py --request``.
 *
 * Exported for unit testing; callers should use
 * {@link FestimBackendServiceImpl.fitCase}.
 */
export function buildFitArgs(scriptPath: string, requestPath: string): string[] {
    return [scriptPath, '--request', requestPath];
}

/**
 * Build the argument list for ``python/htm_service.py --request``.
 *
 * Exported for unit testing; callers should use
 * {@link FestimBackendServiceImpl.listHtmMaterials} and its siblings.
 */
export function buildHtmArgs(scriptPath: string, requestPath: string): string[] {
    return [scriptPath, '--request', requestPath];
}

/** Read a problem-kind string tolerating camelCase and snake_case spellings. */
function problemKindText(record: Record<string, unknown>): string {
    const candidates: unknown[] = [
        record['problemKind'],
        record['problem_kind'],
        record['hydrogenProblemKind'],
        record['hydrogen_problem_kind'],
        record['problem'],
        record['hydrogenProblem']
    ];
    for (const candidate of candidates) {
        if (typeof candidate === 'string' && candidate.trim().length > 0) {
            return candidate.toLowerCase().replace(/[-_\s]/g, '');
        }
        if (typeof candidate === 'object' && candidate !== null) {
            const nested = candidate as Record<string, unknown>;
            for (const nestedKey of ['kind', 'type', 'class', 'name']) {
                const value = nested[nestedKey];
                if (typeof value === 'string' && value.trim().length > 0) {
                    return value.toLowerCase().replace(/[-_\s]/g, '');
                }
            }
        }
    }
    const settings = record['settings'];
    if (typeof settings === 'object' && settings !== null) {
        const settingsRecord = settings as Record<string, unknown>;
        for (const key of ['problemKind', 'problem_kind', 'hydrogenProblemKind']) {
            const value = settingsRecord[key];
            if (typeof value === 'string' && value.trim().length > 0) {
                return value.toLowerCase().replace(/[-_\s]/g, '');
            }
        }
    }
    return '';
}

/** Whether a subdomain list carries a codimensional (manifold) entry. */
function hasManifoldSubdomain(record: Record<string, unknown>): boolean {
    const subdomains = record['subdomains'];
    if (!Array.isArray(subdomains)) {
        return false;
    }
    for (const entry of subdomains) {
        if (typeof entry !== 'object' || entry === null) {
            continue;
        }
        const entryRecord = entry as Record<string, unknown>;
        const dim = entryRecord['dim'];
        if (typeof dim === 'number' && Number.isInteger(dim)) {
            return true;
        }
    }
    return false;
}

/** Normalized opening kind of one enclosure opening entry. */
function openingKindOf(entry: unknown): string {
    if (typeof entry !== 'object' || entry === null) {
        return '';
    }
    const record = entry as Record<string, unknown>;
    const raw = record['kind'] ?? record['type'] ?? record['class'] ?? '';
    return String(raw)
        .toLowerCase()
        .replace(/[-_\s]/g, '');
}

/**
 * Check the compound transient contract for heat and coupled cases.
 *
 * Both the heat and hydrogen problems must be transient with the same
 * final time. Returns a human-readable error when the contract is violated,
 * or `undefined` when the state satisfies it. Exported for unit testing;
 * callers should use {@link FestimBackendServiceImpl.generateModelPy}.
 * @param state - Project state (or a state-like record).
 * @returns An error message, or `undefined` when no compound check applies or passes.
 */
export function checkCompoundTransient(state: unknown): string | undefined {
    if (typeof state !== 'object' || state === null) {
        return undefined;
    }
    const record = state as Record<string, unknown>;
    const heatProblem = record['heatProblem'];
    const coupledProblem = record['coupledProblem'];
    const hasHeat = Array.isArray(heatProblem) && heatProblem.length > 0;
    const hasCoupled = Array.isArray(coupledProblem) && coupledProblem.length > 0;
    const species = record['species'];
    const speciesCount = Array.isArray(species) ? species.length : 0;
    const heatOnly = hasHeat && !hasCoupled && speciesCount === 0;
    const settings = record['settings'];
    const settingsRecord = typeof settings === 'object' && settings !== null ? (settings as Record<string, unknown>) : undefined;
    const transient = settingsRecord?.['transient'] === true;
    const kindText = problemKindText(record);
    if (kindText.includes('changevar')) {
        return 'HydrogenTransportProblemDiscontinuousChangeVar is not supported (deprecated upstream; use HydrogenTransportProblemDiscontinuous for discontinuities)';
    }
    const isDiscontinuous = kindText.includes('discontinuous');
    const enclosures = record['enclosures'];
    const interfaces = record['interfaces'];
    const hasEnclosures = Array.isArray(enclosures) && enclosures.length > 0;
    const hasInterfaces = Array.isArray(interfaces) && interfaces.length > 0;
    const hasManifolds = hasManifoldSubdomain(record);
    if (hasCoupled && isDiscontinuous) {
        return 'Coupled heat transfer - hydrogen transport simulations with HydrogenTransportProblemDiscontinuousChangeVar or HydrogenTransportProblemDiscontinuous not currently supported';
    }
    if (hasEnclosures && !isDiscontinuous) {
        return 'Gas enclosures are not supported by HydrogenTransportProblem. Use festim.HydrogenTransportProblemDiscontinuous instead, which solves a blocked system the enclosure pressures can be added to.';
    }
    if ((hasInterfaces || hasManifolds) && !isDiscontinuous) {
        return 'Interfaces and manifolds require HydrogenTransportProblemDiscontinuous. Use festim.HydrogenTransportProblemDiscontinuous instead, which solves per-subdomain spaces with species subdomains restriction.';
    }
    if (hasEnclosures && !transient) {
        const boundaryConditions = record['boundaryConditions'];
        let coupledToGas = false;
        if (Array.isArray(boundaryConditions)) {
            for (const entry of boundaryConditions) {
                if (typeof entry !== 'object' || entry === null) {
                    continue;
                }
                const entryRecord = entry as Record<string, unknown>;
                for (const key of ['pressure', 'gasPressure', 'gas_pressure', 'gasSpecies']) {
                    const value = entryRecord[key];
                    if (value === undefined || value === null) {
                        continue;
                    }
                    if (typeof value === 'object') {
                        const kindValue = (value as Record<string, unknown>)['kind'];
                        if (typeof kindValue === 'string' && kindValue.toLowerCase().includes('gas')) {
                            coupledToGas = true;
                        }
                    }
                }
            }
        }
        if (!coupledToGas && Array.isArray(enclosures)) {
            let allFlowOnly = enclosures.length > 0;
            for (const entry of enclosures) {
                if (typeof entry !== 'object' || entry === null) {
                    continue;
                }
                const entryRecord = entry as Record<string, unknown>;
                const openings = entryRecord['openings'];
                if (!Array.isArray(openings) || openings.length === 0) {
                    continue;
                }
                for (const opening of openings) {
                    const normalized = openingKindOf(opening);
                    if (
                        normalized === 'pump' ||
                        normalized === 'reservoir' ||
                        normalized === 'connection' ||
                        normalized.includes('connection')
                    ) {
                        allFlowOnly = false;
                        break;
                    }
                    if (!normalized.includes('prescribed') && !normalized.includes('flowrate') && normalized !== '') {
                        allFlowOnly = false;
                        break;
                    }
                }
                if (!allFlowOnly) {
                    break;
                }
            }
            if (allFlowOnly) {
                return 'The enclosure pressure is undetermined in steady state when only a PrescribedFlowRate is present; add a pressure-dependent opening or surface coupling, or run a transient simulation.';
            }
        }
    }
    if (!hasHeat && !hasCoupled) {
        return undefined;
    }
    // A standalone heat problem is a single problem: it may be steady, and it
    // has no hydrogen final time to agree with. This must not accept a hydrogen
    // case without species; `heatOnly` requires the heat problem.
    if (heatOnly) {
        return undefined;
    }
    const heatHandoff =
        Array.isArray(heatProblem) &&
        heatProblem.some((entry) => typeof entry === 'object' && entry !== null && (entry as Record<string, unknown>)['handoff'] === true);
    if (!transient && !heatHandoff) {
        return 'Both the heat and hydrogen problems must be set to transient';
    }
    const finalCandidates: number[] = [];
    const collectFinal = (value: unknown): void => {
        if (typeof value === 'number' && Number.isFinite(value)) {
            finalCandidates.push(value);
        }
    };
    collectFinal(settingsRecord?.['finalTime']);
    collectFinal(settingsRecord?.['final_time']);
    const pushEntryFinals = (entries: unknown): void => {
        if (!Array.isArray(entries)) {
            return;
        }
        for (const entry of entries) {
            if (typeof entry !== 'object' || entry === null) {
                continue;
            }
            const entryRecord = entry as Record<string, unknown>;
            collectFinal(entryRecord['finalTime']);
            collectFinal(entryRecord['final_time']);
            collectFinal(entryRecord['finaltime']);
            collectFinal(entryRecord['heatFinalTime']);
            collectFinal(entryRecord['hydrogenFinalTime']);
        }
    };
    pushEntryFinals(heatProblem);
    pushEntryFinals(coupledProblem);
    if (finalCandidates.length === 0) {
        return 'Final time values in the heat transfer and hydrogen transport model must be the same';
    }
    const first = finalCandidates[0];
    for (const candidate of finalCandidates) {
        if (candidate !== first) {
            return 'Final time values in the heat transfer and hydrogen transport model must be the same';
        }
    }
    return undefined;
}

/** A resolved process launch (executable plus argv). */
export type FestimRunLaunch = FestimLaunchCommand;

/**
 * Build the ``runCase`` launch via the shared run-command helper, which wraps
 * the generated script invocation in ``mpirun -np`` when MPI ranks are
 * requested. The RPC currently refuses multi-process launches (see
 * {@link FestimBackendServiceImpl.runCase}); this builder stays pure so the
 * full launch argv remains unit-testable. Exported for unit testing;
 * callers should use {@link FestimBackendServiceImpl.runCase}.
 */
export function buildRunCaseArgs(pythonCommand: string, script: string, mpi?: FestimMpiConfig, extraArgs?: string[]): FestimRunLaunch {
    return buildFestimRunCommand({ python: pythonCommand, script, mpi, extraArgs });
}

/**
 * Checkpoint / restart arguments for a ``runCase`` invocation.
 * Generated `model.py` scripts read checkpoint files through
 * `read_function_from_file` embedded in the script; these flags are forwarded
 * for scripts that accept them and ignored otherwise.
 */
export interface FestimRunCheckpointArgs {
    /** Checkpoint file to restart from (`.bp` or `.h5`). */
    checkpointFile?: string;
    /** Checkpoint timestamp. */
    checkpointTimestamp?: number;
    /** Checkpoint storage backend (`adios2` or `h5py`). */
    checkpointBackend?: string;
    /** DOLFINx log level (`INFO` or `DEBUG`). */
    logLevel?: 'INFO' | 'DEBUG';
}

/**
 * Build the checkpoint CLI arguments appended after the script for a
 * ``runCase`` launch. Pure and unit-testable.
 * @param options - Checkpoint file, timestamp, backend, and log level.
 * @returns CLI arguments (empty when no option is set).
 */
export function buildRunCaseCheckpointArgs(options: FestimRunCheckpointArgs): string[] {
    const args: string[] = [];
    if (options.checkpointFile !== undefined && options.checkpointFile.trim().length > 0) {
        args.push('--checkpoint-file', options.checkpointFile);
    }
    if (options.checkpointTimestamp !== undefined && Number.isFinite(options.checkpointTimestamp)) {
        args.push('--checkpoint-timestamp', String(options.checkpointTimestamp));
    }
    if (options.checkpointBackend !== undefined && options.checkpointBackend.trim().length > 0) {
        args.push('--checkpoint-backend', options.checkpointBackend);
    }
    if (options.logLevel !== undefined) {
        args.push('--log-level', options.logLevel);
    }
    return args;
}

/**
 * Build the full ``runCase`` launch with checkpoint/restart arguments. The
 * checkpoint arguments are appended to the caller's `extraArgs` before the
 * shared MPI wrapper runs, so they stay inside the `mpirun` launch.
 */
export function buildRunCaseArgsWithCheckpoint(
    pythonCommand: string,
    script: string,
    mpi?: FestimMpiConfig,
    extraArgs?: string[],
    checkpoint?: FestimRunCheckpointArgs
): FestimRunLaunch {
    const checkpointArgs = checkpoint !== undefined ? buildRunCaseCheckpointArgs(checkpoint) : [];
    const combined = [...(extraArgs ?? []), ...checkpointArgs];
    return buildFestimRunCommand({ python: pythonCommand, script, mpi, extraArgs: combined });
}

/** Result-file extensions collected after a model run (derived CSVs, field files, logs). */
const FESTIM_ARTIFACT_EXTENSIONS = new Set(['.csv', '.vtkhdf', '.vtx', '.xdmf', '.xmf', '.h5', '.bp', '.log', '.txt']);

/**
 * Return true when a directory or any file below it was modified at or after
 * `modifiedSince`. VTX `.bp` exports are directories, and writing new contents
 * does not always bump the directory mtime, so the directory's own stat is not
 * enough.
 */
function directoryHasRecentFile(directory: string, modifiedSince: number): boolean {
    let entries: fs.Dirent[];
    try {
        entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
        return false;
    }
    for (const entry of entries) {
        const entryPath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
            if (directoryHasRecentFile(entryPath, modifiedSince)) {
                return true;
            }
            continue;
        }
        try {
            if (fs.statSync(entryPath).mtimeMs >= modifiedSince) {
                return true;
            }
        } catch {
            // Missing or unreadable entries are not artifacts.
        }
    }
    return false;
}

/**
 * Collect result artifacts under a run directory (CSV, VTKHDF, VTX, XDMF, and logs).
 * Walks recursively; returns sorted absolute paths. VTX exports are ADIOS2
 * `.bp` directories, so they are collected as one artifact and not descended
 * into. Never throws: a missing directory yields an empty list.
 * @param cwd - Run working directory.
 * @param modifiedSince - Optional epoch milliseconds; keep only files modified at or after this time.
 * @returns Sorted absolute artifact paths.
 */
export function collectFestimRunArtifacts(cwd: string, modifiedSince?: number): string[] {
    const artifacts: string[] = [];
    const visit = (directory: string): void => {
        let entries: fs.Dirent[];
        try {
            entries = fs.readdirSync(directory, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            const entryPath = path.join(directory, entry.name);
            if (entry.isDirectory()) {
                if (entry.name.toLowerCase().endsWith('.bp')) {
                    if (modifiedSince !== undefined) {
                        try {
                            if (fs.statSync(entryPath).mtimeMs < modifiedSince && !directoryHasRecentFile(entryPath, modifiedSince)) {
                                continue;
                            }
                        } catch {
                            continue;
                        }
                    }
                    artifacts.push(path.resolve(entryPath));
                    continue;
                }
                visit(entryPath);
            } else if (entry.isFile() && FESTIM_ARTIFACT_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
                if (modifiedSince !== undefined) {
                    try {
                        if (fs.statSync(entryPath).mtimeMs < modifiedSince) {
                            continue;
                        }
                    } catch {
                        continue;
                    }
                }
                artifacts.push(path.resolve(entryPath));
            }
        }
    };
    visit(cwd);
    artifacts.sort();
    return artifacts;
}

/**
 * Fold one derived-CSV body that holds repeated copies of the same block
 * (header plus rows) down to the first copy. FESTIM writes every derived
 * filename from every MPI rank, so an `mpirun -np N` run leaves `N` copies
 * of the same rows; the `value` attribute itself stays correct.
 * @param text - Raw file text.
 * @returns The kept text and the number of removed lines.
 */
export function deduplicateCsvContent(text: string): { content: string; removedLines: number } {
    const trailingNewline = text.endsWith('\n');
    const lines = text.split('\n');
    while (lines.length > 0 && lines[lines.length - 1] === '') {
        lines.pop();
    }
    if (lines.length < 2) {
        return { content: text, removedLines: 0 };
    }
    const header = lines[0];
    const total = lines.length;
    for (let blockSize = 2; blockSize <= total / 2; blockSize += 1) {
        if (total % blockSize !== 0 || lines[blockSize] !== header) {
            continue;
        }
        const block = lines.slice(0, blockSize).join('\n');
        let allEqual = true;
        for (let offset = blockSize; offset < total; offset += blockSize) {
            if (lines.slice(offset, offset + blockSize).join('\n') !== block) {
                allEqual = false;
                break;
            }
        }
        if (allEqual) {
            const kept = lines.slice(0, blockSize).join('\n') + (trailingNewline ? '\n' : '');
            return { content: kept, removedLines: total - blockSize };
        }
    }
    return { content: text, removedLines: 0 };
}

/**
 * Fold per-rank duplicated derived CSVs under a run directory back to one
 * canonical file each (see {@link deduplicateCsvContent}). Best-effort:
 * unreadable files are left in place.
 * @param cwd - Run working directory.
 * @returns Sorted absolute paths of the files that were folded.
 */
export function foldDuplicatedDerivedCsvs(cwd: string, modifiedSince?: number): string[] {
    const folded: string[] = [];
    for (const artifact of collectFestimRunArtifacts(cwd, modifiedSince)) {
        const lower = artifact.toLowerCase();
        if (!lower.endsWith('.csv') && !lower.endsWith('.txt')) {
            continue;
        }
        try {
            const result = deduplicateCsvContent(fs.readFileSync(artifact, 'utf-8'));
            if (result.removedLines > 0) {
                fs.writeFileSync(artifact, result.content, 'utf-8');
                folded.push(artifact);
            }
        } catch {
            // Best-effort folding; the raw artifact stays in place.
        }
    }
    folded.sort();
    return folded;
}

/**
 * Map run output onto the troubleshooting playbook (`FESTIM_TROUBLESHOOTING`).
 * Matches the documented solver symptoms: SNES divergence (reduce the
 * timestep / refine the mesh) and a zero solution (loosen `atol`, starting
 * near `1e10`/`1e-10` for concentrations at the `1e10`–`1e20` atoms/m^3 scale).
 * @param output - Combined stdout/stderr tail of a failed run.
 * @returns The playbook guidance strings that matched.
 */
export function diagnoseRunFailure(output: string): string[] {
    const text = output.toLowerCase();
    const guidance: string[] = [];
    if (/diverg|snes.*not convergent|did not converge/.test(text)) {
        guidance.push(FESTIM_TROUBLESHOOTING['SNES diverge']);
    }
    if (/converged in 0|zero solution|solution is zero|solution.*zero everywhere/.test(text)) {
        guidance.push(FESTIM_TROUBLESHOOTING['zero solution']);
    }
    if (/has no attribute ['"]?interfacereaction|attributeerror.*interfacereaction/.test(text)) {
        guidance.push(FESTIM_TROUBLESHOOTING['missing API']);
    }
    return guidance;
}

/** A spawned Python service tracked for cancellation, timeout, and shutdown. */
export interface RunningFestimJob {
    child: ChildProcess;
    cancelled: boolean;
    timedOut: boolean;
    timer?: NodeJS.Timeout;
}

/** Options for {@link FestimBackendServiceImpl._spawnJsonService}. */
interface SpawnJobOptions {
    jobId?: string;
    timeoutSeconds?: number;
    /** Python interpreter path, prepended to PATH for sibling executables. */
    pythonCommand?: string;
    /** Environment overlay merged over the child environment. */
    env?: { [key: string]: string };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyRecord = Record<string, any>;

function isRecord(value: unknown): value is AnyRecord {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Normalize an h_transport_materials service result to its typed DTO. */
function toHtmResult<T>(raw: AnyRecord): T {
    return { ...raw, success: raw['success'] === true } as T;
}

function parseLastJsonLine(text: string): AnyRecord | undefined {
    const lines = text.trim().split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
        const candidate = lines[i].trim();
        if (!candidate.startsWith('{') || !candidate.endsWith('}')) {
            continue;
        }
        try {
            const parsed: unknown = JSON.parse(candidate);
            if (isRecord(parsed) && parsed['type'] !== 'fit-progress') {
                return parsed;
            }
        } catch {
            // Not JSON; keep scanning backwards.
        }
    }
    return undefined;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function jobIdOf(request: any): string | undefined {
    if (isRecord(request) && typeof request['jobId'] === 'string' && request['jobId'].length > 0) {
        return request['jobId'] as string;
    }
    return undefined;
}

/** Validation categories a Python finding may carry through to the schema issue. */
const FESTIM_VALIDATION_CATEGORIES: ReadonlySet<string> = new Set([
    'mesh',
    'subdomains',
    'materials',
    'species',
    'reactions',
    'sources',
    'initialConditions',
    'boundaryConditions',
    'temperature',
    'settings',
    'exports',
    'enclosures',
    'interfaces',
    'driftTerms',
    'heatProblem',
    'coupledProblem',
    'general'
]);

/** Map one Python validator finding to the schema validation issue shape. */
export function toValidationIssue(finding: unknown): FestimValidationIssue {
    const record = isRecord(finding) ? finding : {};
    const severityRaw = record['severity'];
    const severity: FestimValidationIssue['severity'] =
        severityRaw === 'error' || severityRaw === 'warning' || severityRaw === 'info' ? severityRaw : 'error';
    const categoryRaw = record['category'];
    const category: FestimValidationIssue['category'] =
        typeof categoryRaw === 'string' && FESTIM_VALIDATION_CATEGORIES.has(categoryRaw)
            ? (categoryRaw as FestimValidationIssue['category'])
            : 'general';
    const code = typeof record['code'] === 'string' ? record['code'] : typeof record['id'] === 'string' ? record['id'] : undefined;
    const suggestion =
        typeof record['suggestion'] === 'string' ? record['suggestion'] : typeof record['fix'] === 'string' ? record['fix'] : undefined;
    const message = typeof record['message'] === 'string' ? record['message'] : 'Validation finding.';
    const pathValue = typeof record['path'] === 'string' ? record['path'] : typeof record['id'] === 'string' ? record['id'] : undefined;
    return {
        severity,
        category,
        ...(code !== undefined ? { code } : {}),
        message,
        ...(pathValue !== undefined ? { path: pathValue } : {}),
        ...(suggestion !== undefined ? { suggestion } : {})
    };
}

/** Build a schema validation result from Python ``findings`` entries. */
export function toValidationResult(findings: unknown): FestimValidationResult {
    const list = Array.isArray(findings) ? findings : [];
    const issues = list.map(toValidationIssue);
    const errors = issues.filter((issue) => issue.severity === 'error').length;
    const warnings = issues.filter((issue) => issue.severity === 'warning').length;
    const info = issues.filter((issue) => issue.severity === 'info').length;
    return { valid: errors === 0, issues, summary: { errors, warnings, info } };
}

/** Normalize a Python handoff ``findings`` array into validation issues. */
export function toHandoffFindings(findings: unknown): FestimValidationIssue[] {
    return (Array.isArray(findings) ? findings : []).map(toValidationIssue);
}

/**
 * Normalize a raw ``openmc_handoff.py`` result into the preview result shape.
 * Exported for unit testing; callers should use {@link FestimBackendServiceImpl.previewOpenMcHandoff}.
 */
export function toHandoffPreviewResult(raw: AnyRecord): OpenMcHandoffPreviewResult {
    return {
        success: raw['success'] === true,
        ...(raw['mode'] === 'uniform' || raw['mode'] === 'spatial' ? { mode: raw['mode'] as OpenMcHandoffPreviewResult['mode'] } : {}),
        findings: toHandoffFindings(raw['findings']),
        modelPyPatch: typeof raw['modelPyPatch'] === 'string' ? (raw['modelPyPatch'] as string) : '',
        sourceDescriptors: Array.isArray(raw['sourceDescriptors'])
            ? (raw['sourceDescriptors'] as OpenMcHandoffPreviewResult['sourceDescriptors'])
            : undefined,
        meshTallies: Array.isArray(raw['meshTallies']) ? (raw['meshTallies'] as OpenMcHandoffPreviewResult['meshTallies']) : undefined,
        ...(isRecord(raw['spatial']) ? { spatial: raw['spatial'] as OpenMcHandoffPreviewResult['spatial'] } : {}),
        temperaturePatch: isRecord(raw['temperaturePatch']) === true ? (raw['temperaturePatch'] as Record<string, unknown>) : undefined,
        changedPaths: Array.isArray(raw['changedPaths']) ? (raw['changedPaths'] as string[]) : [],
        ...(typeof raw['error'] === 'string' ? { error: raw['error'] as string } : {})
    };
}

/**
 * Normalize a raw ``openmc_handoff.py`` result into the apply result shape.
 * Exported for unit testing; callers should use {@link FestimBackendServiceImpl.applyOpenMcHandoff}.
 */
export function toHandoffApplyResult(raw: AnyRecord): OpenMcHandoffApplyResult {
    return {
        success: raw['success'] === true,
        ...(raw['mode'] === 'uniform' || raw['mode'] === 'spatial' ? { mode: raw['mode'] as OpenMcHandoffApplyResult['mode'] } : {}),
        findings: toHandoffFindings(raw['findings']),
        modelPyPatch: typeof raw['modelPyPatch'] === 'string' ? (raw['modelPyPatch'] as string) : '',
        sourceDescriptors: Array.isArray(raw['sourceDescriptors'])
            ? (raw['sourceDescriptors'] as OpenMcHandoffApplyResult['sourceDescriptors'])
            : undefined,
        meshTallies: Array.isArray(raw['meshTallies']) ? (raw['meshTallies'] as OpenMcHandoffApplyResult['meshTallies']) : undefined,
        ...(isRecord(raw['spatial']) ? { spatial: raw['spatial'] as OpenMcHandoffApplyResult['spatial'] } : {}),
        ...(isRecord(raw['state']) ? { state: raw['state'] as unknown as OpenMcHandoffApplyResult['state'] } : {}),
        changedPaths: Array.isArray(raw['changedPaths']) ? (raw['changedPaths'] as string[]) : [],
        ...(typeof raw['error'] === 'string' ? { error: raw['error'] as string } : {})
    };
}

/**
 * Resolve the CFD handoff working directory: the explicit working directory,
 * else the project directory, else the system temp directory.
 */
export function cfdWorkingDirectory(request: CfdHandoffRequest): string {
    if (typeof request.workingDirectory === 'string' && request.workingDirectory.trim().length > 0) {
        return path.resolve(request.workingDirectory);
    }
    if (typeof request.projectPath === 'string' && request.projectPath.trim().length > 0) {
        return path.dirname(path.resolve(request.projectPath));
    }
    return os.tmpdir();
}

/**
 * Normalize a raw ``cfd_handoff.py`` result into the CFD preview shape.
 * Exported for unit testing; callers should use {@link FestimBackendServiceImpl.previewCfdHandoff}.
 */
export function toCfdPreviewResult(raw: AnyRecord): CfdHandoffPreviewResult {
    return {
        success: raw['success'] === true,
        ...(isRecord(raw['inspection']) ? { inspection: raw['inspection'] as unknown as CfdCaseInspection } : {}),
        fields: Array.isArray(raw['fields']) ? (raw['fields'] as CfdFieldSummary[]) : [],
        patches: Array.isArray(raw['patches']) ? (raw['patches'] as CfdPatch[]) : [],
        findings: toHandoffFindings(raw['findings']),
        changes: Array.isArray(raw['changes'])
            ? raw['changes']
                  .filter(isRecord)
                  .map((entry) => ({ path: String(entry['path'] ?? ''), description: String(entry['description'] ?? '') }))
            : [],
        ...(typeof raw['error'] === 'string' ? { error: raw['error'] as string } : {})
    };
}

/**
 * Normalize a raw ``cfd_handoff.py`` result into the CFD apply shape.
 * Exported for unit testing; callers should use {@link FestimBackendServiceImpl.applyCfdHandoff}.
 */
export function toCfdApplyResult(raw: AnyRecord): CfdHandoffApplyResult {
    return {
        success: raw['success'] === true,
        ...(isRecord(raw['state']) ? { state: raw['state'] as unknown as CfdHandoffApplyResult['state'] } : {}),
        ...(typeof raw['meshFile'] === 'string' ? { meshFile: raw['meshFile'] as string } : {}),
        ...(typeof raw['facetFile'] === 'string' ? { facetFile: raw['facetFile'] as string } : {}),
        ...(typeof raw['checkpointFile'] === 'string' ? { checkpointFile: raw['checkpointFile'] as string } : {}),
        fields: Array.isArray(raw['fields']) ? (raw['fields'] as CfdFieldSummary[]) : [],
        findings: toHandoffFindings(raw['findings']),
        changedPaths: Array.isArray(raw['changedPaths'])
            ? raw['changedPaths'].filter((entry): entry is string => typeof entry === 'string')
            : [],
        ...(typeof raw['error'] === 'string' ? { error: raw['error'] as string } : {})
    };
}

/**
 * Normalize a raw `tds_fitting.py` result into the protocol shape.
 * Exported for unit testing; callers should use {@link FestimBackendServiceImpl.fitCase}.
 */
export function toFitCaseResult(raw: AnyRecord): FitCaseResult {
    const status = raw['status'];
    const normalizedStatus: FitCaseResult['status'] =
        status === 'converged' || status === 'budget-exceeded' || status === 'cancelled' || status === 'stopped' || status === 'failed'
            ? status
            : undefined;
    const objective = raw['objective'];
    const mode = raw['mode'];
    return {
        success: raw['success'] === true,
        ...(normalizedStatus !== undefined ? { status: normalizedStatus } : {}),
        ...(typeof raw['message'] === 'string' ? { message: raw['message'] } : {}),
        ...(typeof raw['error'] === 'string' ? { error: raw['error'] } : {}),
        ...(typeof raw['limitation'] === 'string' ? { limitation: raw['limitation'] } : {}),
        parameters: Array.isArray(raw['parameters'])
            ? raw['parameters'].filter(isRecord).map((entry) => ({
                  path: String(entry['path'] ?? ''),
                  initial: Number(entry['initial'] ?? 0),
                  current: Number(entry['current'] ?? entry['initial'] ?? 0),
                  best: Number(entry['best'] ?? entry['initial'] ?? 0),
                  min: Number(entry['min'] ?? 0),
                  max: Number(entry['max'] ?? 0),
                  fit: entry['fit'] !== false
              }))
            : undefined,
        ...(typeof raw['initialObjective'] === 'number' ? { initialObjective: raw['initialObjective'] } : {}),
        ...(typeof raw['bestObjective'] === 'number' ? { bestObjective: raw['bestObjective'] } : {}),
        ...(objective === 'mae' || objective === 'rmse' ? { objective } : {}),
        ...(mode === 'time' || mode === 'temperature' ? { mode } : {}),
        ...(Array.isArray(raw['history']) ? { history: raw['history'] as FitCaseResult['history'] } : {}),
        ...(Array.isArray(raw['measuredCurve']) ? { measuredCurve: raw['measuredCurve'] as FitCaseResult['measuredCurve'] } : {}),
        ...(Array.isArray(raw['initialCurve']) ? { initialCurve: raw['initialCurve'] as FitCaseResult['initialCurve'] } : {}),
        ...(Array.isArray(raw['bestCurve']) ? { bestCurve: raw['bestCurve'] as FitCaseResult['bestCurve'] } : {}),
        ...(typeof raw['xLabel'] === 'string' ? { xLabel: raw['xLabel'] as string } : {}),
        ...(typeof raw['artifactDirectory'] === 'string' ? { artifactDirectory: raw['artifactDirectory'] as string } : {}),
        ...(isRecord(raw['artifacts']) ? { artifacts: raw['artifacts'] as FitCaseResult['artifacts'] } : {}),
        ...(typeof raw['report'] === 'string' ? { report: raw['report'] as string } : {}),
        ...(Array.isArray(raw['warnings']) ? { warnings: raw['warnings'] as string[] } : {}),
        ...(typeof raw['elapsedSeconds'] === 'number' ? { elapsedSeconds: raw['elapsedSeconds'] } : {}),
        ...(typeof raw['jobId'] === 'string' ? { jobId: raw['jobId'] as string } : {})
    };
}

/**
 * Convert one streamed progress line into the protocol progress shape.
 * Exported for unit testing; the RPC returns the latest stored record.
 */
export function toFitCaseProgress(jobId: string, raw: AnyRecord): FitCaseProgress {
    const statusRaw = raw['status'];
    const status: FitCaseProgress['status'] =
        statusRaw === 'starting' ||
        statusRaw === 'running' ||
        statusRaw === 'finished' ||
        statusRaw === 'cancelled' ||
        statusRaw === 'failed'
            ? statusRaw
            : 'running';
    return {
        jobId,
        status,
        evaluation: typeof raw['evaluation'] === 'number' ? raw['evaluation'] : 0,
        maxEvaluations: typeof raw['maxEvaluations'] === 'number' ? raw['maxEvaluations'] : 0,
        elapsedSeconds: typeof raw['elapsedSeconds'] === 'number' ? raw['elapsedSeconds'] : 0,
        ...(typeof raw['bestObjective'] === 'number' ? { bestObjective: raw['bestObjective'] } : {}),
        ...(isRecord(raw['bestParameters']) ? { bestParameters: raw['bestParameters'] as Record<string, number> } : {}),
        ...(isRecord(raw['latestHistory']) ? { latestHistory: raw['latestHistory'] as FitCaseProgress['latestHistory'] } : {}),
        ...(Array.isArray(raw['history']) ? { history: raw['history'] as FitCaseProgress['history'] } : {}),
        ...(typeof raw['error'] === 'string' ? { error: raw['error'] as string } : {})
    };
}

@injectable()
export class FestimBackendServiceImpl implements FestimBackendService {
    /** Default backend process timeout: one hour. */
    protected static readonly DEFAULT_TIMEOUT_SECONDS = 3600;
    /** Timeout for health probes (a hung interpreter must not pin the RPC). */
    protected static readonly HEALTH_TIMEOUT_SECONDS = 60;
    /** Timeout for optional material-catalog calls (lazy import + static read). */
    protected static readonly HTM_TIMEOUT_SECONDS = 120;
    /** Grace period before a cancelled POSIX process group is SIGKILLed. */
    protected static readonly KILL_ESCALATION_MS = 1000;

    /** Disambiguates temp request files from concurrent calls. */
    private static tempFileCounter = 0;
    private static jobCounter = 0;

    private readonly runningJobs = new Map<string, RunningFestimJob>();
    /** Latest fit progress per job id (bounded to the 20 most recent jobs). */
    private readonly fitProgress = new Map<string, FitCaseProgress>();

    @inject(NukeCoreBackendService)
    protected readonly nukeCoreService: NukeCoreBackendServiceInterface;

    /**
     * Validate a case by invoking ``python/validate_festim_case.py`` and
     * mapping Python findings to the schema validation result.
     */
    async validate(request: ValidateRequest): Promise<ValidateResult> {
        const scriptPath = resolvePythonScript({ packageName: 'festim-studio', scriptName: 'validate_festim_case.py' });
        if (!scriptPath) {
            return toValidationResult([{ severity: 'error', code: 'service-missing', message: 'Validation service script not found.' }]);
        }
        const pythonCommand = await this.nukeCoreService.getPythonCommand();
        if (!pythonCommand) {
            return toValidationResult([
                {
                    severity: 'error',
                    code: 'no-python',
                    message: 'No Python interpreter configured. Set a Python environment in Settings → Nuke Utils.'
                }
            ]);
        }
        const payload: Record<string, unknown> = { ...(request as unknown as Record<string, unknown>) };
        if (payload['operation'] === undefined) {
            payload['operation'] = 'validate';
        }
        const cwd = os.tmpdir();
        const raw = await this._runRequestFile<AnyRecord>(
            pythonCommand,
            buildValidateArgs(scriptPath, '<request-file>'),
            payload,
            cwd,
            undefined,
            FestimBackendServiceImpl.DEFAULT_TIMEOUT_SECONDS,
            'validate',
            pythonCommand
        );
        const findings = raw['findings'];
        if (Array.isArray(findings)) {
            return toValidationResult(findings);
        }
        if (raw['valid'] === true || raw['valid'] === false) {
            return raw as unknown as ValidateResult;
        }
        if (raw['success'] === true) {
            return toValidationResult([]);
        }
        const error = typeof raw['error'] === 'string' ? raw['error'] : 'Validation failed.';
        return toValidationResult([{ severity: 'error', code: 'validation-failed', message: error }]);
    }

    /** Alias for {@link validate} kept for callers using the older name. */
    async validateState(request: ValidateRequest): Promise<ValidateResult> {
        return this.validate(request);
    }

    /**
     * Persist a `.nuke-festim` project file on the backend filesystem.
     *
     * The dashboard uses this instead of a frontend `FileService.writeFile`
     * round-trip so Save & Run starts immediately after the file lands.
     */
    async saveProject(request: SaveProjectRequest): Promise<SaveProjectResult> {
        try {
            if (typeof request.projectPath !== 'string' || request.projectPath.trim().length === 0) {
                return { success: false, error: 'Project path is required.' };
            }
            if (typeof request.state !== 'object' || request.state === null) {
                return { success: false, error: 'Project state is required.' };
            }
            const projectPath = path.resolve(request.projectPath);
            fs.mkdirSync(path.dirname(projectPath), { recursive: true });
            fs.writeFileSync(
                projectPath,
                `${JSON.stringify({ version: FESTIM_STATE_SCHEMA_VERSION, state: request.state }, null, 2)}\n`,
                'utf-8'
            );
            return { success: true };
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return { success: false, error: `Could not write project file: ${message}` };
        }
    }

    /**
     * Generate the standalone model script via ``python/festim_service.py``
     * and materialize the returned source to the requested output path.
     */
    async generateModelPy(request: GenerateModelPyRequest): Promise<GenerateModelPyResult> {
        const scriptPath = resolvePythonScript({ packageName: 'festim-studio', scriptName: 'festim_service.py' });
        if (!scriptPath) {
            return { success: false, generatedFiles: [], error: 'FESTIM service script not found.' };
        }
        const pythonCommand = request.pythonCommand ?? (await this.nukeCoreService.getPythonCommand());
        if (!pythonCommand) {
            return {
                success: false,
                generatedFiles: [],
                error: 'No Python interpreter configured. Set a Python environment in Settings → Nuke Utils.'
            };
        }
        const compoundError = checkCompoundTransient(request.state);
        if (compoundError !== undefined) {
            return { success: false, generatedFiles: [], error: compoundError };
        }
        const payload: Record<string, unknown> = { ...(request as unknown as Record<string, unknown>) };
        if (payload['operation'] === undefined) {
            payload['operation'] = 'generateModelPy';
        }
        const cwd = request.outputDirectory ?? request.projectDirectory ?? os.tmpdir();
        const raw = await this._runRequestFile<AnyRecord>(
            pythonCommand,
            buildGenerateArgs(scriptPath, '<request-file>'),
            payload,
            cwd,
            undefined,
            FestimBackendServiceImpl.DEFAULT_TIMEOUT_SECONDS,
            'generate',
            pythonCommand
        );
        if (typeof raw['modelPy'] === 'string') {
            const filename = request.filename ?? 'model.py';
            const outputDir = request.outputDirectory ?? request.projectDirectory ?? os.tmpdir();
            const modelPyPath = path.resolve(path.join(outputDir, filename));
            const generatedFiles: string[] = [];
            try {
                fs.mkdirSync(outputDir, { recursive: true });
                fs.writeFileSync(modelPyPath, raw['modelPy'] as string, 'utf-8');
                generatedFiles.push(modelPyPath);
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                return { success: false, generatedFiles: [], error: `Could not write model script: ${message}` };
            }
            if (typeof raw['heatModelPy'] === 'string' && (raw['heatModelPy'] as string).length > 0) {
                const heatPath = path.resolve(path.join(outputDir, 'heat_model.py'));
                try {
                    fs.writeFileSync(heatPath, raw['heatModelPy'] as string, 'utf-8');
                    generatedFiles.push(heatPath);
                } catch (error) {
                    const message = error instanceof Error ? error.message : String(error);
                    return { success: false, generatedFiles, error: `Could not write heat model script: ${message}` };
                }
            }
            if (typeof raw['coupledModelPy'] === 'string' && (raw['coupledModelPy'] as string).length > 0) {
                const coupledPath = path.resolve(path.join(outputDir, 'coupled_model.py'));
                try {
                    fs.writeFileSync(coupledPath, raw['coupledModelPy'] as string, 'utf-8');
                    generatedFiles.push(coupledPath);
                } catch (error) {
                    const message = error instanceof Error ? error.message : String(error);
                    return { success: false, generatedFiles, error: `Could not write coupled model script: ${message}` };
                }
            }
            return {
                success: true,
                generatedFiles,
                modelPyPath,
                warnings: Array.isArray(raw['warnings']) ? (raw['warnings'] as string[]) : undefined
            };
        }
        if (Array.isArray(raw['generatedFiles'])) {
            return raw as unknown as GenerateModelPyResult;
        }
        const error = typeof raw['error'] === 'string' ? raw['error'] : 'Generation failed.';
        return { success: raw['success'] === true, generatedFiles: [], error };
    }

    /**
     * Run a generated case script directly (python + optional ``mpirun -np``)
     * in its working directory. The script is the standalone ``model.py``; no
     * JSON service is involved.
     *
     * Parallel launches run under ``mpirun -np N`` guarded by
     * {@link checkParallelGuards}: interior manifolds refuse the launch with
     * the documented explanation (boundary manifolds are unaffected),
     * ``Profile1D`` exports warn about silent per-rank truncation, and
     * per-rank derived CSVs are folded to one canonical file after the run.
     * When the caller passes no state, the guards defer to the solver, which
     * raises the same interior-manifold error at `initialise()`.
     *
     * Checkpoint/restart arguments (`checkpointFile`, `checkpointTimestamp`,
     * `checkpointBackend`, `logLevel`) are forwarded to the script when the
     * caller supplies them; durable project state (`.nuke-festim` JSON) is
     * serialized wholesale by the frontend, so no per-field DTO is needed.
     */
    async runCase(request: RunCaseRequest): Promise<RunCaseResult> {
        const raw = request as unknown as Record<string, unknown>;
        const guards = checkParallelGuards(raw['state'], request.mpi);
        if (guards.refused !== undefined) {
            return { success: false, error: guards.refused };
        }
        const pythonCommand = request.pythonCommand ?? (await this.nukeCoreService.getPythonCommand());
        if (!pythonCommand) {
            return {
                success: false,
                error: 'No Python interpreter configured. Set a Python environment in Settings → Nuke Utils.'
            };
        }
        const cwd = path.resolve(request.workingDirectory);
        fs.mkdirSync(cwd, { recursive: true });
        const script = request.scriptPath ?? path.join(cwd, 'model.py');
        const checkpoint: FestimRunCheckpointArgs = {};
        if (typeof raw['checkpointFile'] === 'string') {
            checkpoint.checkpointFile = raw['checkpointFile'] as string;
        }
        if (typeof raw['checkpointTimestamp'] === 'number') {
            checkpoint.checkpointTimestamp = raw['checkpointTimestamp'] as number;
        }
        if (typeof raw['checkpointBackend'] === 'string') {
            checkpoint.checkpointBackend = raw['checkpointBackend'] as string;
        }
        if (raw['logLevel'] === 'INFO' || raw['logLevel'] === 'DEBUG') {
            checkpoint.logLevel = raw['logLevel'] as 'INFO' | 'DEBUG';
        }
        const launch = buildRunCaseArgsWithCheckpoint(pythonCommand, script, request.mpi, request.extraArgs, checkpoint);
        const result = await this._spawnModelRun(launch.command, launch.args, cwd, {
            jobId: request.jobId,
            timeoutSeconds: request.processTimeoutSeconds ?? FestimBackendServiceImpl.DEFAULT_TIMEOUT_SECONDS,
            pythonCommand,
            env: request.env
        });
        (result as unknown as Record<string, unknown>).parallelism = describeFestimParallelism(request.mpi);
        if (guards.warnings.length > 0) {
            (result as unknown as Record<string, unknown>).warnings = guards.warnings;
        }
        return result;
    }

    /**
     * Run a bounded fit through ``python/tds_fitting.py``.
     *
     * The service streams JSON progress lines; the backend stores the latest
     * record for `fitCaseProgress` and resolves when the final result lands.
     * Cancellation goes through the shared `cancelJob` job table, so a fit is
     * killed between evaluations like any other backend job. Fits never use
     * MPI.
     */
    async fitCase(request: FitCaseRequest): Promise<FitCaseResult> {
        const scriptPath = resolvePythonScript({ packageName: 'festim-studio', scriptName: 'tds_fitting.py' });
        if (!scriptPath) {
            return { success: false, status: 'failed', error: 'Fitting service script not found.' };
        }
        const pythonCommand = request.pythonCommand ?? (await this.nukeCoreService.getPythonCommand());
        if (!pythonCommand) {
            return {
                success: false,
                status: 'failed',
                error: 'No Python interpreter configured. Set a Python environment in Settings → Nuke Utils.'
            };
        }
        if (typeof request.outputDirectory !== 'string' || request.outputDirectory.trim().length === 0) {
            return { success: false, status: 'failed', error: 'A fit output directory is required.' };
        }
        const jobId = request.jobId ?? `festim-fit-${Date.now()}-${FestimBackendServiceImpl.jobCounter++}`;
        this.rememberFitProgress({
            jobId,
            status: 'starting',
            evaluation: 0,
            maxEvaluations: request.maxEvaluations ?? 100,
            elapsedSeconds: 0
        });
        const payload: Record<string, unknown> = { ...(request as unknown as Record<string, unknown>), operation: 'fitCase', jobId };
        const cwd = request.outputDirectory;
        try {
            fs.mkdirSync(path.resolve(cwd), { recursive: true });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return { success: false, status: 'failed', jobId, error: `Could not create the fit directory: ${message}` };
        }
        const budgetSeconds = Number.isFinite(request.maxSeconds) ? Math.max(30, request.maxSeconds ?? 1800) : 1800;
        const raw = await this._runRequestFile<AnyRecord>(
            pythonCommand,
            buildFitArgs(scriptPath, '<request-file>'),
            payload,
            path.resolve(cwd),
            jobId,
            budgetSeconds + 120,
            'fit',
            pythonCommand
        );
        const result = toFitCaseResult(raw);
        result.jobId = jobId;
        if (raw['history'] === undefined) {
            const progress = this.fitProgress.get(jobId);
            if (progress?.history !== undefined) {
                result.history = progress.history;
            }
        }
        this.rememberFitProgress({
            jobId,
            status: result.success ? 'finished' : result.status === 'cancelled' ? 'cancelled' : 'failed',
            evaluation: result.history?.length ?? this.fitProgress.get(jobId)?.evaluation ?? 0,
            maxEvaluations: request.maxEvaluations ?? 100,
            elapsedSeconds: result.elapsedSeconds ?? this.fitProgress.get(jobId)?.elapsedSeconds ?? 0,
            ...(result.bestObjective !== undefined ? { bestObjective: result.bestObjective } : {}),
            ...(result.history !== undefined ? { history: result.history.slice(-50) } : {}),
            ...(result.error !== undefined ? { error: result.error } : {})
        });
        return result;
    }

    /** Latest streamed progress for one fit job. */
    async fitCaseProgress(request: FitCaseProgressRequest): Promise<FitCaseProgress> {
        const jobId = typeof request.jobId === 'string' ? request.jobId : '';
        const stored = jobId.length > 0 ? this.fitProgress.get(jobId) : undefined;
        return (
            stored ?? {
                jobId,
                status: 'unknown',
                evaluation: 0,
                maxEvaluations: 0,
                elapsedSeconds: 0
            }
        );
    }

    /** Store a progress record and keep only the 20 most recent jobs. */
    private rememberFitProgress(progress: FitCaseProgress): void {
        this.fitProgress.set(progress.jobId, progress);
        while (this.fitProgress.size > 20) {
            const oldest = this.fitProgress.keys().next().value;
            if (oldest === undefined) {
                break;
            }
            this.fitProgress.delete(oldest);
        }
    }

    /**
     * Probe the environment (FESTIM/DOLFINx availability) via the Python
     * service's health operation.
     */
    async healthCheck(request: HealthCheckRequest = {} as HealthCheckRequest): Promise<HealthCheckResult> {
        const scriptPath = resolvePythonScript({ packageName: 'festim-studio', scriptName: 'festim_service.py' });
        if (!scriptPath) {
            return { success: false, available: false, error: 'FESTIM service script not found.' };
        }
        const pythonCommand = request.pythonCommand ?? (await this.nukeCoreService.getPythonCommand());
        if (!pythonCommand) {
            return {
                success: false,
                available: false,
                error: 'No Python interpreter configured. Set a Python environment in Settings → Nuke Utils.'
            };
        }
        const payload: Record<string, unknown> = { ...(request as unknown as Record<string, unknown>) };
        if (payload['operation'] === undefined) {
            payload['operation'] = 'health';
        }
        const raw = await this._runRequestFile<AnyRecord>(
            pythonCommand,
            buildGenerateArgs(scriptPath, '<request-file>'),
            payload,
            os.tmpdir(),
            undefined,
            FestimBackendServiceImpl.HEALTH_TIMEOUT_SECONDS,
            'health',
            pythonCommand
        );
        const festimAvailable = raw['festim'] === true;
        const dolfinxAvailable = raw['dolfinx'] === true;
        const missingPackages: string[] = Array.isArray(raw['missingPackages'])
            ? (raw['missingPackages'] as string[])
            : [...(festimAvailable ? [] : ['festim']), ...(dolfinxAvailable ? [] : ['dolfinx'])];
        return {
            success: raw['success'] === true,
            available: raw['ready'] === true,
            pythonCommand,
            festimAvailable,
            dolfinxAvailable,
            missingPackages,
            festimVersion: typeof raw['festimVersion'] === 'string' ? (raw['festimVersion'] as string) : undefined,
            dolfinxVersion: typeof raw['dolfinxVersion'] === 'string' ? (raw['dolfinxVersion'] as string) : undefined,
            versions:
                typeof raw['versions'] === 'object' && raw['versions'] !== null ? (raw['versions'] as Record<string, string>) : undefined,
            output: typeof raw['output'] === 'string' ? (raw['output'] as string) : undefined,
            ...(typeof raw['error'] === 'string' ? { error: raw['error'] as string } : {})
        };
    }

    /**
     * List/search upstream materials from the optional
     * ``h_transport_materials`` database. A missing package or interpreter is
     * returned as a structured result, never thrown to the UI.
     */
    listHtmMaterials(request: HtmListRequest): Promise<HtmListResult> {
        return this._runHtmOperation<HtmListResult>(
            request,
            'list',
            { operation: 'list', query: request.query, limit: request.limit },
            'htm-list'
        );
    }

    /** List one material's diffusivity, solubility, and permeability entries. */
    listHtmProperties(request: HtmPropertiesRequest): Promise<HtmPropertiesResult> {
        return this._runHtmOperation<HtmPropertiesResult>(
            request,
            'properties',
            { operation: 'properties', material: request.material },
            'htm-properties'
        );
    }

    /** Build a material card from explicitly selected upstream entries. */
    getHtmMaterialCard(request: HtmMaterialCardRequest): Promise<HtmMaterialCardResult> {
        return this._runHtmOperation<HtmMaterialCardResult>(
            request,
            'card',
            {
                operation: 'card',
                material: request.material,
                diffusivityId: request.diffusivityId,
                solubilityId: request.solubilityId
            },
            'htm-card'
        );
    }

    /** Spawn ``python/htm_service.py`` with one operation payload. */
    private async _runHtmOperation<T extends { success: boolean }>(
        request: { pythonCommand?: string },
        operation: string,
        payload: Record<string, unknown>,
        tag: string
    ): Promise<T> {
        const scriptPath = resolvePythonScript({ packageName: 'festim-studio', scriptName: 'htm_service.py' });
        if (!scriptPath) {
            return { success: false, error: 'h_transport_materials service script not found.' } as unknown as T;
        }
        const pythonCommand = request.pythonCommand ?? (await this.nukeCoreService.getPythonCommand());
        if (!pythonCommand) {
            return {
                success: false,
                error: 'No Python interpreter configured. Set a Python environment in Settings → Nuke Utils.'
            } as unknown as T;
        }
        const raw = await this._runRequestFile<AnyRecord>(
            pythonCommand,
            buildHtmArgs(scriptPath, '<request-file>'),
            { ...payload, operation },
            os.tmpdir(),
            undefined,
            FestimBackendServiceImpl.HTM_TIMEOUT_SECONDS,
            tag,
            pythonCommand
        );
        return toHtmResult<T>(raw);
    }

    /**
     * Preview the OpenMC-to-source handoff via ``python/openmc_handoff.py``
     * (read-only; the driver writes no files).
     */
    async previewOpenMcHandoff(request: OpenMcHandoffPreviewRequest): Promise<OpenMcHandoffPreviewResult> {
        const scriptPath = resolvePythonScript({ packageName: 'festim-studio', scriptName: 'openmc_handoff.py' });
        if (!scriptPath) {
            return {
                success: false,
                findings: [],
                modelPyPatch: '',
                changedPaths: [],
                error: 'OpenMC handoff script not found.'
            };
        }
        const pythonCommand = await this.nukeCoreService.getPythonCommand();
        if (!pythonCommand) {
            return {
                success: false,
                findings: [],
                modelPyPatch: '',
                changedPaths: [],
                error: 'No Python interpreter configured. Set a Python environment in Settings → Nuke Utils.'
            };
        }
        const payload: Record<string, unknown> = { ...(request as unknown as Record<string, unknown>) };
        if (payload['operation'] === undefined) {
            payload['operation'] = 'previewOpenMcHandoff';
        }
        const cwd = request.workingDirectory ?? os.tmpdir();
        const raw = await this._runRequestFile<AnyRecord>(
            pythonCommand,
            buildHandoffArgs(scriptPath, '<request-file>'),
            payload,
            cwd,
            undefined,
            FestimBackendServiceImpl.DEFAULT_TIMEOUT_SECONDS,
            'handoff-preview',
            pythonCommand
        );
        return toHandoffPreviewResult(raw);
    }

    /**
     * Apply the OpenMC-to-source handoff via ``python/openmc_handoff.py``
     * (declare-only writes; the driver never executes FESTIM). Confirmation
     * gating lives in the capability layer; this RPC only performs the writes.
     */
    async applyOpenMcHandoff(request: OpenMcHandoffApplyRequest): Promise<OpenMcHandoffApplyResult> {
        const scriptPath = resolvePythonScript({ packageName: 'festim-studio', scriptName: 'openmc_handoff.py' });
        if (!scriptPath) {
            return {
                success: false,
                findings: [],
                modelPyPatch: '',
                changedPaths: [],
                error: 'OpenMC handoff script not found.'
            };
        }
        const pythonCommand = await this.nukeCoreService.getPythonCommand();
        if (!pythonCommand) {
            return {
                success: false,
                findings: [],
                modelPyPatch: '',
                changedPaths: [],
                error: 'No Python interpreter configured. Set a Python environment in Settings → Nuke Utils.'
            };
        }
        const payload: Record<string, unknown> = { ...(request as unknown as Record<string, unknown>) };
        if (payload['operation'] === undefined) {
            payload['operation'] = 'applyOpenMcHandoff';
        }
        const cwd = request.workingDirectory ?? os.tmpdir();
        fs.mkdirSync(cwd, { recursive: true });
        const raw = await this._runRequestFile<AnyRecord>(
            pythonCommand,
            buildHandoffArgs(scriptPath, '<request-file>'),
            payload,
            cwd,
            undefined,
            FestimBackendServiceImpl.DEFAULT_TIMEOUT_SECONDS,
            'handoff-apply',
            pythonCommand
        );
        return toHandoffApplyResult(raw);
    }

    /**
     * Preview the OpenFOAM CFD field handoff via ``python/cfd_handoff.py``
     * (read-only; the driver writes no files).
     */
    async previewCfdHandoff(request: CfdHandoffRequest & { pythonCommand?: string }): Promise<CfdHandoffPreviewResult> {
        const scriptPath = resolvePythonScript({ packageName: 'festim-studio', scriptName: 'cfd_handoff.py' });
        if (!scriptPath) {
            return {
                success: false,
                fields: [],
                patches: [],
                findings: [],
                changes: [],
                error: 'CFD handoff script not found.'
            };
        }
        const pythonCommand = request.pythonCommand ?? (await this.nukeCoreService.getPythonCommand());
        if (!pythonCommand) {
            return {
                success: false,
                fields: [],
                patches: [],
                findings: [],
                changes: [],
                error: 'No Python interpreter configured. Set a Python environment in Settings → Nuke Utils.'
            };
        }
        const payload: Record<string, unknown> = { ...(request as unknown as Record<string, unknown>) };
        delete payload['pythonCommand'];
        if (payload['operation'] === undefined) {
            payload['operation'] = 'previewCfdHandoff';
        }
        const cwd = cfdWorkingDirectory(request);
        const raw = await this._runRequestFile<AnyRecord>(
            pythonCommand,
            buildCfdHandoffArgs(scriptPath, '<request-file>'),
            payload,
            cwd,
            undefined,
            FestimBackendServiceImpl.DEFAULT_TIMEOUT_SECONDS,
            'cfd-preview',
            pythonCommand
        );
        return toCfdPreviewResult(raw);
    }

    /**
     * Apply the OpenFOAM CFD field handoff via ``python/cfd_handoff.py``.
     * The driver writes the XDMF mesh pair and the HDF5 checkpoint and returns
     * the patched state; it never runs FESTIM and never saves the project.
     */
    async applyCfdHandoff(request: CfdHandoffRequest & { pythonCommand?: string }): Promise<CfdHandoffApplyResult> {
        const scriptPath = resolvePythonScript({ packageName: 'festim-studio', scriptName: 'cfd_handoff.py' });
        if (!scriptPath) {
            return {
                success: false,
                fields: [],
                findings: [],
                changedPaths: [],
                error: 'CFD handoff script not found.'
            };
        }
        const pythonCommand = request.pythonCommand ?? (await this.nukeCoreService.getPythonCommand());
        if (!pythonCommand) {
            return {
                success: false,
                fields: [],
                findings: [],
                changedPaths: [],
                error: 'No Python interpreter configured. Set a Python environment in Settings → Nuke Utils.'
            };
        }
        const payload: Record<string, unknown> = { ...(request as unknown as Record<string, unknown>) };
        delete payload['pythonCommand'];
        if (payload['operation'] === undefined) {
            payload['operation'] = 'applyCfdHandoff';
        }
        const cwd = cfdWorkingDirectory(request);
        fs.mkdirSync(cwd, { recursive: true });
        const raw = await this._runRequestFile<AnyRecord>(
            pythonCommand,
            buildCfdHandoffArgs(scriptPath, '<request-file>'),
            payload,
            cwd,
            undefined,
            FestimBackendServiceImpl.DEFAULT_TIMEOUT_SECONDS,
            'cfd-apply',
            pythonCommand
        );
        return toCfdApplyResult(raw);
    }

    /**
     * Cancel a running job. Returns whether a job with that id was found.
     */
    async cancelJob(request: CancelJobRequest): Promise<boolean> {
        const jobId = jobIdOf(request);
        if (!jobId) {
            return false;
        }
        const job = this.runningJobs.get(jobId);
        if (!job) {
            return false;
        }
        job.cancelled = true;
        this.killJob(job);
        return true;
    }

    /** BackendApplicationContribution hook: kill any jobs still running on shutdown. */
    onStop(): void {
        for (const job of this.runningJobs.values()) {
            job.cancelled = true;
            this.killJob(job);
        }
        this.runningJobs.clear();
    }

    private _writeRequestFile(payload: Record<string, unknown>, tag: string): string {
        const requestPath = path.join(
            os.tmpdir(),
            `.nuke-festim-${tag}-request-${Date.now()}-${FestimBackendServiceImpl.tempFileCounter++}.json`
        );
        fs.writeFileSync(requestPath, JSON.stringify(payload), { encoding: 'utf-8', mode: 0o600 });
        return requestPath;
    }

    private _removeRequestFile(requestPath: string): void {
        try {
            fs.unlinkSync(requestPath);
        } catch {
            // Temporary request file cleanup is best-effort.
        }
    }

    /**
     * Spawn a Python service through a temp request file and return the
     * parsed result. The argv template entries of the form ``<request-file>``
     * are replaced with the actual temp-file path.
     */
    private async _runRequestFile<T>(
        command: string,
        argvTemplate: string[],
        payload: Record<string, unknown>,
        cwd: string,
        jobId: string | undefined,
        timeoutSeconds: number,
        tag: string,
        pythonCommand: string
    ): Promise<T> {
        const requestPath = this._writeRequestFile(payload, tag);
        const args = argvTemplate.map((entry) => (entry === '<request-file>' ? requestPath : entry));
        try {
            return await this._spawnJsonService<T>(command, args, cwd, { jobId, timeoutSeconds, pythonCommand });
        } finally {
            this._removeRequestFile(requestPath);
        }
    }

    /**
     * Spawn a Python service that emits one JSON object on stdout and return
     * the parsed object (the last stdout JSON line). Stderr is captured as
     * the result's ``output`` fallback. The child is tracked for cancellation
     * and is killed after ``options.timeoutSeconds`` (default one hour) and on
     * application stop. Stdout/stderr tails are capped at 1 MB.
     */
    private async _spawnJsonService<T>(command: string, args: string[], cwd: string, options: SpawnJobOptions = {}): Promise<T> {
        const { spawn } = await import('child_process');
        const jobId = options.jobId ?? `festim-job-${Date.now()}-${FestimBackendServiceImpl.jobCounter++}`;
        const timeoutSeconds = options.timeoutSeconds ?? FestimBackendServiceImpl.DEFAULT_TIMEOUT_SECONDS;

        return new Promise<T>((resolve) => {
            const child = spawn(command, args, {
                cwd,
                env: this.buildPythonEnvironment(options.pythonCommand ?? command, options.env),
                stdio: ['ignore', 'pipe', 'pipe'],
                // Own process group on POSIX so cancellation/timeout can kill
                // the whole tree (mpirun and solver wrappers fork workers).
                detached: process.platform !== 'win32'
            });

            let stdout = '';
            let stderr = '';
            let stdoutLineBuffer = '';
            /** Last parsed non-progress JSON line (single-result services). */
            let lastJson: AnyRecord | undefined;
            /** Final line of a streaming service (`{"type":"fit-result"}`). */
            let finalJson: AnyRecord | undefined;

            const consumeLine = (line: string): void => {
                const candidate = line.trim();
                if (!candidate.startsWith('{') || !candidate.endsWith('}')) {
                    return;
                }
                try {
                    const parsed: unknown = JSON.parse(candidate);
                    if (!isRecord(parsed)) {
                        return;
                    }
                    if (parsed['type'] === 'fit-progress') {
                        this.rememberFitProgress(toFitCaseProgress(jobId, parsed));
                        return;
                    }
                    if (parsed['type'] === 'fit-result' && isRecord(parsed['result'])) {
                        finalJson = parsed['result'];
                        return;
                    }
                    lastJson = parsed;
                } catch {
                    // Solver chatter or a partial line; the line buffer retries
                    // complete lines only.
                }
            };

            const job: RunningFestimJob = { child, cancelled: false, timedOut: false };

            const finish = (result: T): void => {
                if (job.timer) {
                    clearTimeout(job.timer);
                }
                this.runningJobs.delete(jobId);
                resolve(result);
            };

            job.timer = setTimeout(() => {
                job.timedOut = true;
                console.warn(`[NukeFestim] Job ${jobId} timed out after ${timeoutSeconds}s; killing process tree.`);
                this.killJob(job);
            }, timeoutSeconds * 1000);
            job.timer.unref?.();
            this.runningJobs.set(jobId, job);

            child.stdout?.on('data', (data: Buffer) => {
                const text = data.toString();
                stdout = appendOutputTail(stdout, text);
                stdoutLineBuffer += text;
                let newline = stdoutLineBuffer.indexOf('\n');
                while (newline >= 0) {
                    consumeLine(stdoutLineBuffer.slice(0, newline));
                    stdoutLineBuffer = stdoutLineBuffer.slice(newline + 1);
                    newline = stdoutLineBuffer.indexOf('\n');
                }
            });

            child.stderr?.on('data', (data: Buffer) => {
                stderr = appendOutputTail(stderr, data.toString());
            });

            child.on('error', (error) => {
                const result = {
                    success: false,
                    error: `Failed to start service: ${error.message}`,
                    output: stderr
                } as unknown as T;
                (result as unknown as Record<string, unknown>)['jobId'] = jobId;
                (result as unknown as Record<string, unknown>)['stdout'] = stdout;
                (result as unknown as Record<string, unknown>)['stderr'] = stderr;
                finish(result);
            });

            child.on('close', (code) => {
                if (stdoutLineBuffer.trim().length > 0) {
                    consumeLine(stdoutLineBuffer);
                    stdoutLineBuffer = '';
                }
                const lifecycleError = job.cancelled
                    ? 'Job cancelled.'
                    : job.timedOut
                      ? `Job timed out after ${timeoutSeconds} seconds.`
                      : undefined;
                const finalRecord = finalJson ?? lastJson ?? parseLastJsonLine(stdout);
                if (finalRecord !== undefined) {
                    const parsed: AnyRecord = finalRecord;
                    const success = lifecycleError ? false : code !== 0 && parsed['success'] !== false ? false : parsed['success'];
                    const result: T = {
                        ...parsed,
                        success,
                        error:
                            lifecycleError ??
                            (success === false ? (parsed['error'] ?? `Process exited with code ${code}`) : parsed['error']),
                        output: parsed['output'] ?? stderr
                    } as unknown as T;
                    (result as unknown as Record<string, unknown>)['jobId'] = jobId;
                    (result as unknown as Record<string, unknown>)['stdout'] = stdout;
                    (result as unknown as Record<string, unknown>)['stderr'] = stderr;
                    if (typeof code === 'number') {
                        (result as unknown as Record<string, unknown>)['exitCode'] = code;
                    }
                    finish(result);
                    return;
                }
                const detail = stderr.trim() || stdout.trim();
                const partial = this.fitProgress.get(jobId);
                const result = {
                    success: false,
                    ...(job.cancelled ? { status: 'cancelled' } : { status: 'failed' }),
                    error: lifecycleError ?? `Service exited with code ${code}${detail ? `: ${detail.slice(-500)}` : ''}`,
                    output: stderr,
                    stdout,
                    stderr,
                    exitCode: code,
                    ...(partial?.history !== undefined ? { history: partial.history } : {}),
                    ...(partial?.bestObjective !== undefined ? { bestObjective: partial.bestObjective } : {})
                } as unknown as T;
                (result as unknown as Record<string, unknown>)['jobId'] = jobId;
                finish(result);
            });
        });
    }

    /** Spawn a generated case script directly and capture its log tails. */
    private async _spawnModelRun(command: string, args: string[], cwd: string, options: SpawnJobOptions): Promise<RunCaseResult> {
        const { spawn } = await import('child_process');
        const jobId = options.jobId ?? `festim-job-${Date.now()}-${FestimBackendServiceImpl.jobCounter++}`;
        const timeoutSeconds = options.timeoutSeconds ?? FestimBackendServiceImpl.DEFAULT_TIMEOUT_SECONDS;

        return new Promise<RunCaseResult>((resolve) => {
            const startedAt = Date.now();
            // Coarse-mtime filesystems (NTFS/FAT mounts) can stamp a fresh file
            // just before the wall-clock start; keep a small tolerance.
            const artifactSince = startedAt - 2000;
            const child = spawn(command, args, {
                cwd,
                env: this.buildPythonEnvironment(options.pythonCommand ?? command, options.env),
                stdio: ['ignore', 'pipe', 'pipe'],
                detached: process.platform !== 'win32'
            });

            let stdout = '';
            let stderr = '';

            const job: RunningFestimJob = { child, cancelled: false, timedOut: false };

            const finish = (result: RunCaseResult): void => {
                if (job.timer) {
                    clearTimeout(job.timer);
                }
                this.runningJobs.delete(jobId);
                resolve({ ...result, jobId });
            };

            job.timer = setTimeout(() => {
                job.timedOut = true;
                console.warn(`[NukeFestim] Job ${jobId} timed out after ${timeoutSeconds}s; killing process tree.`);
                this.killJob(job);
            }, timeoutSeconds * 1000);
            job.timer.unref?.();
            this.runningJobs.set(jobId, job);

            child.stdout?.on('data', (data: Buffer) => {
                stdout = appendOutputTail(stdout, data.toString());
            });

            child.stderr?.on('data', (data: Buffer) => {
                stderr = appendOutputTail(stderr, data.toString());
            });

            child.on('error', (error) => {
                const missingExecutable = error.message.includes('ENOENT');
                finish({
                    success: false,
                    jobId,
                    error: missingExecutable
                        ? `Python interpreter not found: ${options.pythonCommand ?? command}. Select a valid Nuke Core environment and try again.`
                        : `Failed to start run: ${error.message}`,
                    stdout,
                    stderr,
                    outputFiles: collectFestimRunArtifacts(cwd, artifactSince)
                });
            });

            child.on('close', (code) => {
                const lifecycleError = job.cancelled
                    ? 'Job cancelled.'
                    : job.timedOut
                      ? `Job timed out after ${timeoutSeconds} seconds.`
                      : undefined;
                // Fold any per-rank duplicated derived CSVs back to one canonical file each.
                foldDuplicatedDerivedCsvs(cwd, artifactSince);
                const outputFiles = collectFestimRunArtifacts(cwd, artifactSince);
                const hints = code !== 0 && lifecycleError === undefined ? diagnoseRunFailure(`${stderr}\n${stdout}`) : [];
                const attach = (result: RunCaseResult): RunCaseResult => {
                    if (hints.length > 0) {
                        (result as unknown as Record<string, unknown>).troubleshooting = hints;
                    }
                    return result;
                };
                if (lifecycleError !== undefined) {
                    finish(
                        attach({
                            success: false,
                            jobId,
                            exitCode: code ?? undefined,
                            stdout,
                            stderr,
                            outputFiles,
                            error: lifecycleError
                        })
                    );
                    return;
                }
                finish(
                    attach({
                        success: code === 0,
                        jobId,
                        exitCode: code ?? undefined,
                        stdout,
                        stderr,
                        outputFiles,
                        ...(code === 0 ? {} : { error: `Process exited with code ${code}` })
                    })
                );
            });
        });
    }

    /**
     * Build the child environment with the Python interpreter's bin directory
     * prepended to PATH so the service can find its sibling executables.
     */
    private buildPythonEnvironment(pythonCommand: string, extraEnv?: { [key: string]: string }): NodeJS.ProcessEnv {
        const pythonBinDir = path.dirname(pythonCommand);
        const currentPath = process.env.PATH || '';
        const newPath = currentPath.includes(pythonBinDir) ? currentPath : `${pythonBinDir}${path.delimiter}${currentPath}`;
        return { ...process.env, PATH: newPath, ...(extraEnv ?? {}) };
    }

    /**
     * Kill a running job's whole process tree. On POSIX the child was spawned
     * detached and leads its own process group, so signal the group; on
     * Windows fall back to killing the direct child.
     */
    private killJob(job: RunningFestimJob): void {
        const child = job.child;
        const signalTree = (signal: NodeJS.Signals): void => {
            try {
                if (process.platform !== 'win32' && child.pid !== undefined) {
                    process.kill(-child.pid, signal);
                } else {
                    child.kill(signal);
                }
            } catch {
                // Process group already gone; best-effort direct kill.
                try {
                    child.kill(signal);
                } catch {
                    // Process already exited.
                }
            }
        };

        signalTree('SIGTERM');
        if (process.platform !== 'win32' && child.pid !== undefined) {
            // A solver wrapper may trap SIGTERM; escalate to SIGKILL so a
            // cancelled run can never linger in the background.
            const escalation = setTimeout(() => {
                if (child.exitCode === null && child.signalCode === null) {
                    signalTree('SIGKILL');
                }
            }, FestimBackendServiceImpl.KILL_ESCALATION_MS);
            escalation.unref?.();
        }
    }
}
