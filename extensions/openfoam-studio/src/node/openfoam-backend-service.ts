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
 * OpenFOAM Studio backend service.
 *
 * Spawns `python/ffn_service.py` in the active nuke-core Python environment
 * and parses its single stdout JSON result. Progress and diagnostics are the
 * service's stderr stream.
 *
 * @module openfoam-studio/node
 */

import { stableStringify } from '../common/openfoam-benchmark';
import type { SavedFfnSweep, SweepMeasurementResult, SweepVerificationMetric, SweepVerificationRow } from '../common/openfoam-sweep';
import { injectable, inject } from '@theia/core/shared/inversify';
import { resolvePythonScript } from 'nuke-core/lib/node/utils/script-resolver';
import { NukeCoreBackendService, NukeCoreBackendServiceInterface } from 'nuke-core/lib/common';
import type { OpenFOAMCustomCase } from '../common/openfoam-custom-state';
import type { ChildProcess } from 'child_process';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
    SavedFfnRun,
    BuildFfnCaseRequest,
    BuildFfnCaseResult,
    CancelFfnRunRequest,
    CancelFfnRunResult,
    DiscoverFfnOpenMcDomainsRequest,
    DiscoverFfnOpenMcDomainsResult,
    FfnEnvironmentStatus,
    FfnFinding,
    FfnModelRunMetrics,
    FfnOpenMcApplyResult,
    FfnOpenMcDomainCandidate,
    FfnOpenMcHandoffRequest,
    FfnOpenMcPreviewResult,
    FfnOpenMcRange,
    FfnOpenMcZoneSummary,
    FfnProbeRequest,
    FfnResidual,
    FfnRunEvent,
    FfnDerivedIntegration,
    FfnDerivedSeedSummary,
    FfnDerivedViewRequest,
    FfnDerivedViewResult,
    FfnRunFieldRequest,
    FfnRunFrameRequest,
    FfnRunFieldResult,
    FfnRunDisplayResult,
    FfnRunLineRequest,
    FfnRunLineResult,
    FfnRunLineRow,
    FfnRunPatchMeasurementRequest,
    FfnRunPatchMeasurementResult,
    FfnSurfaceHistoryRequest,
    FfnSurfaceHistoryResult,
    FfnSurfaceHistoryRow,
    FfnRunSampleRequest,
    FfnRunSampleResult,
    FfnSampleMeasurements,
    FfnRunFieldsResult,
    FfnRunTemperatureRequest,
    FfnRunTemperatureResult,
    FfnSavedRunRequest,
    FfnSolverDescriptor,
    FfnTemplateDescriptor,
    FfnTemplateParameter,
    FFN_MODEL_METRIC_IDS,
    ListFfnSolversResult,
    ListFfnTutorialsResult,
    OpenFOAMStudioBackendService,
    RunFfnCaseRequest,
    RunFfnCaseResult,
    RunFfnStreamEventsRequest,
    RunFfnStreamEventsResult,
    RunFfnStreamStartResult,
    SummarizeFfnResultsRequest,
    SummarizeFfnResultsResult,
    UpdateFfnRunDisplayRequest
} from '../common/openfoam-studio-protocol';
import type {
    OpenFOAMCaseOperation,
    OpenFOAMCaseOperationResult,
    OpenFOAMRemoteRequest,
    OpenFOAMRemoteResult,
    OpenFOAMCheckpointInventory,
    OpenFOAMToolchainInstaller
} from '../common/openfoam-studio-protocol';
import type {
    OpenFOAMCaseCopyPreviewRequest,
    OpenFOAMCaseCopyPreviewResult,
    OpenFOAMCaseCopyRequest,
    OpenFOAMCaseCopyResult,
    OpenFOAMCaseEditApplyRequest,
    OpenFOAMCaseEditApplyResult,
    OpenFOAMCaseEditPreviewRequest,
    OpenFOAMCaseEditPreviewResult,
    OpenFOAMCaseEditRestoreRequest,
    OpenFOAMCaseEditRestoreResult
} from '../common/openfoam-case-copy';
import { createOpenFOAMCaseCopy, previewOpenFOAMCaseCopy } from './openfoam-case-copy';
import { applyOpenFOAMCaseEdit, previewOpenFOAMCaseEdit, restoreOpenFOAMCaseEdit } from './openfoam-case-edit';
import { hasStoppedCustomCase } from '../common/openfoam-studio-protocol';
import { customProjectFindings, isCustomProject, remoteProfileProblem } from '../common/openfoam-custom-state';
import type { OpenFOAMProjectState } from '../common/openfoam-custom-state';
import { isOpenFOAMSample } from '../common/openfoam-sampling';
import type { OpenFOAMCaseState } from '../common/openfoam-state-schema';
import { OPENFOAM_RUN_EVIDENCE_VERSION } from '../common/openfoam-evidence';
import { deriveRunAssessments } from '../common/openfoam-review';
import {
    compareRunInputs,
    readSavedRunEngineeringInputs,
    readSavedRunInput,
    readSavedRunMesh,
    finishSavedRun,
    freezeAttemptRuntime,
    listSavedRuns,
    prepareRestartRun,
    prepareSavedRun,
    readPendingRunState,
    readRemoteAttempt,
    recordAttemptRuntimeObservation,
    runsDirectory,
    savedProjectState,
    updateRunDisplay as updateSavedRunDisplay
} from './openfoam-run-store';
import type { PendingFfnRun } from './openfoam-run-store';
import type {
    OpenFOAMRuntimeExecutionMode,
    OpenFOAMRuntimeLaunch,
    OpenFOAMRuntimeSelectionProvenance,
    OpenFOAMRuntimeToolchain
} from '../common/openfoam-runtime-provenance';
import { parseOpenFOAMRuntimeObservationReport, parseOpenFOAMRuntimeToolchain } from '../common/openfoam-runtime-provenance';
import { ensureRunEvidence, readRunEvidence } from './openfoam-run-evidence-store';
import {
    compareSweepVerification,
    sweepVerificationPlan,
    writeSweepVerification,
    createSweep,
    exportSweep,
    listSweeps,
    prepareSweepAttempt
} from './openfoam-sweep-store';
import type { CreateFfnSweepRequest, FfnSweepExportRequest, StartFfnSweepVariantRequest } from '../common/openfoam-sweep';
import { OPENFOAM_SWEEP_PARAMETERS } from '../common/openfoam-sweep';
import type { OpenFOAMEngineeringReportWriteRequest, OpenFOAMEngineeringReportWriteResult } from '../common/openfoam-benchmark';
import { writeEngineeringReport } from './openfoam-report-writer';
import { readRunHistory as readSavedRunHistory } from './openfoam-run-history-store';
import type { OpenFOAMHistoryReadRequest, OpenFOAMHistoryReadResult } from '../common/openfoam-history';
import { OpenFOAMToolchainStore } from './openfoam-toolchain-store';
import type {
    OpenFOAMToolchainCurrentRequest,
    OpenFOAMToolchainCurrentResult,
    OpenFOAMToolchainIdRequest,
    OpenFOAMToolchainListResult,
    OpenFOAMToolchainOperationResult,
    OpenFOAMToolchainRegisterRequest,
    OpenFOAMToolchainRegisterResult,
    OpenFOAMToolchainResolveOptions,
    OpenFOAMToolchainResolveResult,
    OpenFOAMToolchainValidateResult
} from '../common/openfoam-toolchain';

/** Maximum characters of captured stdout/stderr kept in memory. */
export const MAX_CAPTURED_OUTPUT_CHARS = 1024 * 1024;

/** Maximum streamed events retained per job. */
export const MAX_STREAM_EVENTS = 2000;

/** Maximum events returned by one poll. */
export const MAX_STREAM_EVENTS_PER_POLL = 500;

/** Maximum streamed log line characters kept in memory. */
export const MAX_STREAM_LOG_CHARS = 500;

/** Maximum finished jobs retained for polling. */
export const MAX_STREAM_JOBS = 16;

/** Native viewer mesh-artifact budget shared with the Python export check. */
export const OPENFOAM_MESH_ARTIFACT_MAX_BYTES = 256 * 1024 * 1024;

/**
 * True when an artifact is one `mesh.vtk` directly inside a case directory of
 * this project's owned `.builds` root.
 */
export function ownsOpenFOAMMeshArtifact(
    projectFile: unknown,
    artifact: unknown,
    maximumBytes = OPENFOAM_MESH_ARTIFACT_MAX_BYTES
): boolean {
    if (
        typeof projectFile !== 'string' ||
        typeof artifact !== 'string' ||
        !projectFile.endsWith('.nuke-openfoam') ||
        path.basename(artifact) !== 'mesh.vtk'
    ) {
        return false;
    }
    const root = projectFile.slice(0, -'.nuke-openfoam'.length) + '.builds';
    const folder = path.dirname(artifact);
    if (path.dirname(folder) !== root) {
        return false;
    }
    try {
        const file = fs.lstatSync(artifact);
        const caseDirectory = fs.lstatSync(folder);
        const builds = fs.lstatSync(root);
        return (
            file.isFile() &&
            !file.isSymbolicLink() &&
            file.size > 0 &&
            file.size <= maximumBytes &&
            caseDirectory.isDirectory() &&
            !caseDirectory.isSymbolicLink() &&
            builds.isDirectory() &&
            !builds.isSymbolicLink()
        );
    } catch {
        return false;
    }
}

type AnyRecord = Record<string, unknown>;

interface RunningJob {
    child: ChildProcess;
    cancelled: boolean;
    timedOut: boolean;
    timer?: NodeJS.Timeout;
}

type StreamJobStatus = 'running' | 'done' | 'cancelled' | 'error';

interface RunningStreamJob {
    id: string;
    projectFile?: string;
    child: ChildProcess;
    requestPath: string;
    timeoutSeconds: number;
    collector: FfnStreamCollector;
    status: StreamJobStatus;
    result?: RunFfnCaseResult;
    error?: string;
    cancelled: boolean;
    timedOut: boolean;
    stdoutLineBuffer: string;
    stderrTail: string;
    timer?: NodeJS.Timeout;
    finishedAt?: number;
    savedRun?: PendingFfnRun;
}

/** Append a chunk while keeping only the trailing capture window. */
export function appendOutputTail(buffer: string, chunk: string): string {
    const combined = buffer + chunk;
    return combined.length > MAX_CAPTURED_OUTPUT_CHARS ? combined.slice(combined.length - MAX_CAPTURED_OUTPUT_CHARS) : combined;
}

/**
 * Build the argument list for `python/ffn_service.py --request`.
 *
 * The request payload travels through a temp JSON file; only the path is an
 * argv entry.
 */
export function buildFfnArgs(scriptPath: string, requestPath: string): string[] {
    return [scriptPath, '--request', requestPath];
}

/** Build the argument list for a streaming run (`--stream` NDJSON mode). */
export function buildFfnStreamArgs(scriptPath: string, requestPath: string): string[] {
    return [scriptPath, '--request', requestPath, '--stream'];
}

/** Resolved spawn command and argv after optional source-script wrapping. */
export interface ShellInvocation {
    command: string;
    args: string[];
}

/** Validation of the fixed OpenFOAM `etc/bashrc` preference. */
export interface BashrcValidation {
    /** Resolved absolute path, reported in every error. */
    path: string;
    /** Validation error; undefined when the script can be sourced. */
    error?: string;
}

/**
 * Validate the fixed OpenFOAM source script.
 *
 * The path must resolve to the canonical `etc/bashrc` of an OpenFOAM tree: an
 * existing, non-empty regular file named `bashrc` inside an `etc` directory.
 * Resolved toolchain source scripts already use that layout. The wrapper
 * passes it as argv data, so spaces and shell metacharacters are safe.
 */
export function validateBashrcPath(bashrc: string): BashrcValidation {
    const resolved = path.resolve(bashrc);
    if (process.platform === 'win32') {
        return {
            path: resolved,
            error: 'The OpenFOAM source script is only supported on Linux and macOS. Clear openfoamStudio.bashrc to inherit the IDE environment.'
        };
    }
    try {
        const stat = fs.statSync(resolved);
        if (!stat.isFile()) {
            return { path: resolved, error: `OpenFOAM source script is not a regular file: ${resolved}` };
        }
        if (stat.size === 0) {
            return { path: resolved, error: `OpenFOAM source script is empty: ${resolved}` };
        }
    } catch {
        return { path: resolved, error: `OpenFOAM source script does not exist: ${resolved}` };
    }
    if (path.basename(resolved) !== 'bashrc' || path.basename(path.dirname(resolved)) !== 'etc') {
        return { path: resolved, error: `Select the canonical OpenFOAM etc/bashrc file: ${resolved}` };
    }
    return { path: resolved };
}

/** Basenames accepted as Python interpreters for bridge spawns. */
const PYTHON_INTERPRETER_BASENAME = /^python(?:3(?:\.\d+)?)?(?:\.exe)?$/i;

/**
 * Validate a Python command before a bridge spawn (defense in depth for RPC
 * callers): the basename must look like a Python interpreter, and a command
 * given as a path must resolve to an existing regular file. Bare names pass
 * on pattern alone and resolve through PATH at spawn.
 */
export function validatePythonCommand(command: string): string | undefined {
    const trimmed = typeof command === 'string' ? command.trim() : '';
    if (!trimmed) {
        return 'No Python interpreter configured. Set a Python environment in Settings → Nuke Utils.';
    }
    if (!PYTHON_INTERPRETER_BASENAME.test(path.basename(trimmed))) {
        return `Python interpreter must be named python, python3, or python3.x: ${trimmed}`;
    }
    if (trimmed.includes('/') || trimmed.includes('\\') || path.isAbsolute(trimmed)) {
        try {
            if (!fs.statSync(trimmed).isFile()) {
                return `Python interpreter is not a regular file: ${trimmed}`;
            }
        } catch {
            return `Python interpreter does not exist: ${trimmed}`;
        }
    }
    return undefined;
}

/** Maximum validated run timeout in seconds (seven days). */
export const OPENFOAM_MAX_RUN_TIMEOUT_SECONDS = 7 * 24 * 3600;

/** Default run timeout in seconds when no valid timeout is supplied. */
export const OPENFOAM_DEFAULT_RUN_TIMEOUT_SECONDS = 3600;

/**
 * Resolve a requested run timeout: a positive finite number is floored and
 * capped at seven days; anything else falls back to the one-hour default.
 */
export function resolveRunTimeoutSeconds(value: unknown): number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
        return OPENFOAM_DEFAULT_RUN_TIMEOUT_SECONDS;
    }
    return Math.min(Math.floor(value), OPENFOAM_MAX_RUN_TIMEOUT_SECONDS);
}

/** Exit code used when the pinned OpenFOAM source script fails. */
export const OPENFOAM_SOURCE_FAILURE_EXIT_CODE = 97;

/** Marker printed on stderr when the pinned source script fails. */
export const OPENFOAM_SOURCE_FAILURE_MARKER = 'nuke-openfoam-source-failed';

/** Bash wrapper that sources the pinned tree or fails before the bridge starts. */
const OPENFOAM_SOURCE_WRAPPER =
    'bashrc="$1"; shift; bridge=("$@"); set --; source "$bashrc" || { printf "%s\\n" "' +
    OPENFOAM_SOURCE_FAILURE_MARKER +
    '" >&2; exit ' +
    OPENFOAM_SOURCE_FAILURE_EXIT_CODE +
    '; }; exec "${bridge[@]}"';

/**
 * Build the command and argv used to spawn the Python bridge.
 *
 * With a source script, `/bin/bash -lc` sources it first and then `exec`s the
 * interpreter. The script path and bridge argv stay separate arguments, so no
 * path is interpolated into shell source. A failed source exits with a fixed
 * code and marker; the bridge must never continue against ambient OpenFOAM and
 * make the attempt look like the pinned tree ran. Returns `undefined` when the
 * configured script fails validation.
 */
export function buildShellInvocation(command: string, args: string[], bashrc?: string): ShellInvocation | undefined {
    const trimmed = bashrc?.trim();
    if (!trimmed) {
        return { command, args };
    }
    const validation = validateBashrcPath(trimmed);
    if (validation.error !== undefined) {
        return undefined;
    }
    return {
        command: '/bin/bash',
        args: ['-lc', OPENFOAM_SOURCE_WRAPPER, 'openfoam-studio', validation.path, command, ...args]
    };
}

/** Suggestion attached to invalid source-script findings. */
const INVALID_BASHRC_SUGGESTION =
    'Set openfoamStudio.bashrc to the ESI OpenFOAM etc/bashrc file, or clear it to inherit the IDE environment.';

/** Build one error finding, with source-script guidance when applicable. */
function failureFinding(error: string, code: string): FfnFinding {
    return {
        severity: 'error',
        code,
        message: error,
        ...(code === 'openfoam.invalid-bashrc' || code === 'openfoam.source-script-failed' ? { suggestion: INVALID_BASHRC_SUGGESTION } : {})
    };
}

/** True for a plain record. */
function isRecord(value: unknown): value is AnyRecord {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Normalize a string array. */
function stringArray(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
}

/** Normalize a finite number. */
function finiteNumber(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Normalize a bounded list of safe array names. */
function boundedStringArray(value: unknown, maximum: number): string[] | undefined {
    if (
        !Array.isArray(value) ||
        value.length === 0 ||
        value.length > maximum ||
        !value.every((entry) => typeof entry === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,99}$/.test(entry))
    ) {
        return undefined;
    }
    return value;
}

/** Normalize six finite bounds ordered as min/max per axis. */
function finiteBounds(value: unknown): [number, number, number, number, number, number] | undefined {
    if (!Array.isArray(value) || value.length !== 6) {
        return undefined;
    }
    const items = value.map(finiteNumber);
    if (!items.every((item): item is number => item !== undefined)) {
        return undefined;
    }
    return items[0] <= items[1] && items[2] <= items[3] && items[4] <= items[5]
        ? (items as [number, number, number, number, number, number])
        : undefined;
}

/** Normalize a finite two-value range. */
function finiteRange(value: unknown): [number, number] | undefined {
    if (!Array.isArray(value) || value.length !== 2) {
        return undefined;
    }
    const items = value.map(finiteNumber);
    return items.every((item): item is number => item !== undefined) ? [items[0], items[1]] : undefined;
}

/** True for a non-negative safe integer count. */
function safeCount(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** Normalize bounded termination counts. */
function boundedCountRecord(value: AnyRecord): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const [key, entry] of Object.entries(value).slice(0, 16)) {
        if (key.length <= 64 && safeCount(entry)) {
            counts[key] = entry;
        }
    }
    return counts;
}

/** Validate the seed accounting of a streamline result. */
function normalizeDerivedSeeds(value: unknown): FfnDerivedSeedSummary | undefined {
    if (!isRecord(value)) {
        return undefined;
    }
    const { requested, accepted, completed, skipped, patch } = value;
    const density = finiteNumber(value.density);
    if (
        !safeCount(requested) ||
        !safeCount(accepted) ||
        !safeCount(completed) ||
        !safeCount(skipped) ||
        requested < 1 ||
        requested > 64 ||
        accepted > requested ||
        completed > accepted ||
        skipped !== requested - accepted ||
        typeof patch !== 'string' ||
        !SAMPLE_IDENTIFIER.test(patch) ||
        density === undefined
    ) {
        return undefined;
    }
    const positions = Array.isArray(value.positions) ? value.positions.map(finiteVector) : [];
    if (positions.length > accepted || positions.some((entry) => entry === undefined)) {
        return undefined;
    }
    const offsets = Array.isArray(value.offsets) ? value.offsets.map(finiteNumber) : [];
    if (offsets.length > accepted || offsets.some((entry) => entry === undefined || entry < 0)) {
        return undefined;
    }
    const skipReasons = isRecord(value.skipReasons) ? boundedCountRecord(value.skipReasons) : undefined;
    const patchArea = finiteNumber(value.patchArea);
    const patchFaces = safeCount(value.patchFaces) ? value.patchFaces : undefined;
    return {
        requested,
        accepted,
        completed,
        skipped,
        patch,
        density,
        ...(patchArea !== undefined ? { patchArea } : {}),
        ...(patchFaces !== undefined ? { patchFaces } : {}),
        ...(skipReasons ? { skipReasons } : {}),
        ...(positions.length > 0 ? { positions: positions as [number, number, number][] } : {}),
        ...(offsets.length > 0 ? { offsets: offsets as number[] } : {})
    };
}

/** Validate the integration summary of a streamline result. */
function normalizeDerivedIntegration(value: unknown): FfnDerivedIntegration | undefined {
    if (!isRecord(value) || value.method !== 'rk2-midpoint' || value.sampling !== 'containing-cell') {
        return undefined;
    }
    const stepLength = finiteNumber(value.stepLength);
    const maxSteps = safeCount(value.maxSteps) ? value.maxSteps : undefined;
    const maxLength = finiteNumber(value.maxLength);
    const pointBudget = safeCount(value.pointBudget) ? value.pointBudget : undefined;
    if (
        stepLength === undefined ||
        stepLength <= 0 ||
        maxSteps === undefined ||
        maxSteps < 2 ||
        maxSteps > 2000 ||
        maxLength === undefined ||
        maxLength <= 0 ||
        pointBudget === undefined ||
        pointBudget < 2
    ) {
        return undefined;
    }
    return {
        method: 'rk2-midpoint',
        sampling: 'containing-cell',
        stepLength,
        maxSteps,
        maxLength,
        pointBudget
    };
}

/** Normalize a finite three-component vector. */
function finiteVector(value: unknown): [number, number, number] | undefined {
    if (!Array.isArray(value) || value.length !== 3) {
        return undefined;
    }
    const items = value.map(finiteNumber);
    return items.every((item): item is number => item !== undefined) ? (items as [number, number, number]) : undefined;
}

const SAMPLE_IDENTIFIER = /^[A-Za-z][A-Za-z0-9_.-]{0,99}$/;

/** Normalize one finding. */
function toFinding(value: unknown): FfnFinding | undefined {
    if (!isRecord(value) || typeof value.code !== 'string' || typeof value.message !== 'string') {
        return undefined;
    }
    const severity: FfnFinding['severity'] = value.severity === 'warning' || value.severity === 'info' ? value.severity : 'error';
    return {
        severity,
        code: value.code,
        message: value.message,
        ...(typeof value.suggestion === 'string' ? { suggestion: value.suggestion } : {}),
        ...(typeof value.path === 'string' ? { path: value.path } : {})
    };
}

/** Normalize a finding list. */
export function toFindings(value: unknown): FfnFinding[] {
    if (!Array.isArray(value)) {
        return [];
    }
    return value.map(toFinding).filter((finding): finding is FfnFinding => finding !== undefined);
}

/** Normalize the environment probe result. */
export function toFfnEnvironmentStatus(raw: unknown): FfnEnvironmentStatus {
    const record = isRecord(raw) ? raw : {};
    return {
        success: record.success === true,
        ready: record.ready === true,
        ...(typeof record.pythonCommand === 'string' ? { pythonCommand: record.pythonCommand } : {}),
        ffnAvailable: record.ffnAvailable === true,
        ...(typeof record.ffnVersion === 'string' ? { ffnVersion: record.ffnVersion } : {}),
        openfoamAvailable: record.openfoamAvailable === true,
        ...(typeof record.openfoamVersion === 'string' ? { openfoamVersion: record.openfoamVersion } : {}),
        ...(typeof record.openfoamFlavour === 'string' ? { openfoamFlavour: record.openfoamFlavour } : {}),
        solverAvailable: record.solverAvailable === true,
        ...(typeof record.offbeatAvailable === 'boolean' ? { offbeatAvailable: record.offbeatAvailable } : {}),
        ...(typeof record.offbeatReady === 'boolean' ? { offbeatReady: record.offbeatReady } : {}),
        ...(typeof record.foamlibAvailable === 'boolean' ? { foamlibAvailable: record.foamlibAvailable } : {}),
        ...(typeof record.foamlibVersion === 'string' ? { foamlibVersion: record.foamlibVersion } : {}),
        mpiAvailable: record.mpiAvailable === true,
        ...(typeof record.blockMeshAvailable === 'boolean' ? { blockMeshAvailable: record.blockMeshAvailable } : {}),
        ...(typeof record.decomposeParAvailable === 'boolean' ? { decomposeParAvailable: record.decomposeParAvailable } : {}),
        ...(typeof record.openmcAvailable === 'boolean' ? { openmcAvailable: record.openmcAvailable } : {}),
        ...(typeof record.openmcVersion === 'string' ? { openmcVersion: record.openmcVersion } : {}),
        missing: stringArray(record.missing),
        findings: toFindings(record.findings),
        ...(typeof record.error === 'string' ? { error: record.error } : {})
    };
}

/** Normalize a case build result. */
export function toFfnBuildResult(raw: unknown): BuildFfnCaseResult {
    const record = isRecord(raw) ? raw : {};
    const state = isRecord(record.state) ? (record.state as unknown as OpenFOAMCaseState) : undefined;
    return {
        success: record.success === true,
        ...(state === undefined ? {} : { state }),
        ...(typeof record.projectFile === 'string' ? { projectFile: record.projectFile } : {}),
        ...(typeof record.caseDirectory === 'string' ? { caseDirectory: record.caseDirectory } : {}),
        files: stringArray(record.files),
        findings: toFindings(record.findings),
        ...(typeof record.error === 'string' ? { error: record.error } : {})
    };
}

/** Normalize a solver run result. */
export function toFfnRunResult(raw: unknown): RunFfnCaseResult {
    const record = isRecord(raw) ? raw : {};
    const toolchain = isRecord(record.toolchain) ? record.toolchain : undefined;
    const metrics = isRecord(record.cfdMetrics) ? record.cfdMetrics : {};
    const time = finiteNumber(metrics.time);
    const runtimeObservation = parseOpenFOAMRuntimeObservationReport(record.runtimeObservation);
    return {
        ...toFfnSummaryResult(record),
        ...(time === undefined
            ? {}
            : {
                  cfdMetrics: {
                      time,
                      pressureDrop: finiteNumber(metrics.pressureDrop),
                      outletTemperature: finiteNumber(metrics.outletTemperature),
                      peakTemperature: finiteNumber(metrics.peakTemperature)
                  }
              }),
        ...(toolchain === undefined
            ? {}
            : {
                  toolchain: {
                      ...(typeof toolchain.ffnVersion === 'string' ? { ffnVersion: toolchain.ffnVersion } : {}),
                      ...(typeof toolchain.openfoamVersion === 'string' ? { openfoamVersion: toolchain.openfoamVersion } : {})
                  }
              }),
        ...(typeof record.logFile === 'string' ? { logFile: record.logFile } : {}),
        logTail: typeof record.logTail === 'string' ? record.logTail : '',
        ...(runtimeObservation === undefined ? {} : { runtimeObservation })
    };
}

/** Normalize one streamed run event. */
export function toFfnRunEvent(raw: unknown, sequence: number): FfnRunEvent | undefined {
    if (!isRecord(raw)) {
        return undefined;
    }
    const type = raw.type;
    if (type !== 'start' && type !== 'progress' && type !== 'log' && type !== 'done' && type !== 'error') {
        return undefined;
    }
    const residualRecord = isRecord(raw.residual) ? raw.residual : undefined;
    const residualValue = residualRecord === undefined ? undefined : finiteNumber(residualRecord.value);
    const residualLabel = residualRecord !== undefined && typeof residualRecord.label === 'string' ? residualRecord.label : undefined;
    const time = finiteNumber(raw.time);
    const dt = finiteNumber(raw.dt);
    const maxCourant = finiteNumber(raw.maxCourant);
    const keff = finiteNumber(raw.keff);
    const power = finiteNumber(raw.power);
    const line = typeof raw.line === 'string' ? raw.line.slice(0, MAX_STREAM_LOG_CHARS) : undefined;
    const message = typeof raw.message === 'string' ? raw.message.slice(0, 2000) : undefined;
    return {
        type,
        sequence,
        ...(typeof raw.phase === 'string' ? { phase: raw.phase } : {}),
        ...(time === undefined ? {} : { time }),
        ...(dt === undefined ? {} : { dt }),
        ...(maxCourant === undefined ? {} : { maxCourant }),
        ...(keff === undefined ? {} : { keff }),
        ...(power === undefined ? {} : { power }),
        ...(residualLabel === undefined || residualValue === undefined ? {} : { residual: { label: residualLabel, value: residualValue } }),
        ...(line === undefined ? {} : { line }),
        ...(message === undefined ? {} : { message }),
        ...(isRecord(raw.result) ? { result: toFfnRunResult(raw.result) } : {})
    };
}

/** Bounded sequence-assigning event buffer for one streaming job. */
export class FfnStreamCollector {
    private readonly events: FfnRunEvent[] = [];
    private nextSequence = 1;
    private terminal = false;

    constructor(private readonly maxEvents: number = MAX_STREAM_EVENTS) {}

    /** Assign a sequence to one raw event and retain it. */
    push(raw: unknown): FfnRunEvent | undefined {
        const event = toFfnRunEvent(raw, this.nextSequence);
        if (event === undefined) {
            return undefined;
        }
        this.nextSequence += 1;
        this.events.push(event);
        if (event.type === 'done' || event.type === 'error') {
            this.terminal = true;
        }
        if (this.events.length > this.maxEvents) {
            this.events.splice(0, this.events.length - this.maxEvents);
        }
        return event;
    }

    /** Return events after a cursor. */
    after(cursor: number): FfnRunEvent[] {
        return this.events.filter((event) => (event.sequence ?? 0) > cursor);
    }

    /** Latest assigned sequence. */
    get lastSequence(): number {
        return this.nextSequence - 1;
    }

    /** Whether a done/error event was observed. */
    get finished(): boolean {
        return this.terminal;
    }

    /** Latest terminal event result. */
    get result(): RunFfnCaseResult | undefined {
        for (let index = this.events.length - 1; index >= 0; index--) {
            const event = this.events[index];
            if ((event.type === 'done' || event.type === 'error') && event.result !== undefined) {
                return event.result;
            }
        }
        return undefined;
    }
}

/** Extract one JSON object from a streamed stdout line. */
export function parseFfnStreamLine(line: string): AnyRecord | undefined {
    const candidate = line.trim();
    if (!candidate.startsWith('{') || !candidate.endsWith('}')) {
        return undefined;
    }
    try {
        const parsed: unknown = JSON.parse(candidate);
        return isRecord(parsed) ? parsed : undefined;
    } catch {
        return undefined;
    }
}

/** Normalize the streaming start result. */
export function toFfnStreamStartResult(raw: unknown): RunFfnStreamStartResult {
    const record = isRecord(raw) ? raw : {};
    const events = Array.isArray(record.events)
        ? record.events.map((event, index) => toFfnRunEvent(event, index + 1)).filter((event): event is FfnRunEvent => event !== undefined)
        : [];
    return {
        success: record.success === true,
        ...(typeof record.jobId === 'string' ? { jobId: record.jobId } : {}),
        events,
        findings: toFindings(record.findings),
        ...(typeof record.error === 'string' ? { error: record.error } : {})
    };
}

/** Normalize one streamed events poll result. */
export function toFfnStreamEventsResult(raw: unknown): RunFfnStreamEventsResult {
    const record = isRecord(raw) ? raw : {};
    const status = record.status;
    const events = Array.isArray(record.events)
        ? record.events
              .map((event, index) => toFfnRunEvent(event, finiteNumber(isRecord(event) ? event.sequence : undefined) ?? index + 1))
              .filter((event): event is FfnRunEvent => event !== undefined)
        : [];
    return {
        success: record.success === true,
        jobId: typeof record.jobId === 'string' ? record.jobId : '',
        status: status === 'running' || status === 'done' || status === 'cancelled' || status === 'error' ? status : 'unknown',
        events,
        nextSequence: finiteNumber(record.nextSequence) ?? events.reduce((latest, event) => Math.max(latest, event.sequence ?? 0), 0),
        ...(record.hasMore === true ? { hasMore: true } : {}),
        ...(isRecord(record.result) ? { result: toFfnRunResult(record.result) } : {}),
        ...(typeof record.error === 'string' ? { error: record.error } : {}),
        findings: toFindings(record.findings)
    };
}

/** Normalize a cancel result. */
export function toFfnCancelRunResult(raw: unknown): CancelFfnRunResult {
    const record = isRecord(raw) ? raw : {};
    const status = record.status;
    return {
        success: record.success === true,
        jobId: typeof record.jobId === 'string' ? record.jobId : '',
        found: record.found === true,
        cancelled: record.cancelled === true,
        ...(status === 'running' || status === 'done' || status === 'cancelled' || status === 'error' ? { status } : {}),
        ...(typeof record.error === 'string' ? { error: record.error } : {}),
        findings: toFindings(record.findings)
    };
}

/** Normalize a results summary. */
export function toFfnSummaryResult(raw: unknown): SummarizeFfnResultsResult {
    const record = isRecord(raw) ? raw : {};
    const keff = finiteNumber(record.keff);
    const power = finiteNumber(record.power);
    const fissionGasReleasePercent = finiteNumber(record.fissionGasReleasePercent);
    const residuals: FfnResidual[] = [];
    if (Array.isArray(record.residuals)) {
        for (const entry of record.residuals) {
            if (isRecord(entry) && typeof entry.label === 'string') {
                const value = finiteNumber(entry.value);
                if (value !== undefined) {
                    residuals.push({ label: entry.label, value });
                }
            }
        }
    }
    return {
        success: record.success === true,
        ...(keff === undefined ? {} : { keff }),
        ...(power === undefined ? {} : { power }),
        ...(fissionGasReleasePercent === undefined ? {} : { fissionGasReleasePercent }),
        ...(residuals.length === 0 ? {} : { residuals }),
        artifacts: stringArray(record.artifacts),
        findings: toFindings(record.findings),
        ...(typeof record.error === 'string' ? { error: record.error } : {})
    };
}

/**
 * Normalize a remote-job result so every return path carries a findings
 * array, including spawn-failure shapes that only carry an error string.
 */
export function toOpenFOAMRemoteResult(raw: unknown): OpenFOAMRemoteResult {
    const record = isRecord(raw) ? raw : {};
    return {
        ...(record as unknown as OpenFOAMRemoteResult),
        success: record.success === true,
        findings: toFindings(record.findings)
    };
}

/** Normalize one solver descriptor. */
function toSolverDescriptor(value: unknown): FfnSolverDescriptor | undefined {
    if (!isRecord(value) || typeof value.id !== 'string' || typeof value.label !== 'string') {
        return undefined;
    }
    const kind = value.kind;
    if (kind !== 'neutronics' && kind !== 'thermalHydraulics' && kind !== 'fuelPerformance') {
        return undefined;
    }
    return {
        id: value.id,
        label: value.label,
        kind,
        description: typeof value.description === 'string' ? value.description : '',
        available: value.available === true
    };
}

/** Normalize the solver catalog result. */
export function toFfnSolverCatalogResult(raw: unknown): ListFfnSolversResult {
    const record = isRecord(raw) ? raw : {};
    const solvers = Array.isArray(record.solvers)
        ? record.solvers.map(toSolverDescriptor).filter((solver): solver is FfnSolverDescriptor => solver !== undefined)
        : [];
    return {
        success: record.success === true,
        solvers,
        findings: toFindings(record.findings),
        ...(typeof record.error === 'string' ? { error: record.error } : {})
    };
}

/** Normalize one template parameter descriptor. */
function toTemplateParameter(value: unknown): FfnTemplateParameter | undefined {
    if (!isRecord(value) || typeof value.key !== 'string' || typeof value.label !== 'string') {
        return undefined;
    }
    const kind = value.kind;
    if (kind !== 'number' && kind !== 'integer' && kind !== 'boolean' && kind !== 'select') {
        return undefined;
    }
    const options = Array.isArray(value.options)
        ? value.options
              .filter(
                  (option): option is { value: string; label: string } =>
                      isRecord(option) && typeof option.value === 'string' && typeof option.label === 'string'
              )
              .map((option) => ({ value: option.value, label: option.label }))
        : [];
    return {
        key: value.key,
        label: value.label,
        kind,
        ...(typeof value.unit === 'string' ? { unit: value.unit } : {}),
        ...(typeof value.defaultValue === 'number' || typeof value.defaultValue === 'boolean' || typeof value.defaultValue === 'string'
            ? { defaultValue: value.defaultValue }
            : {}),
        ...(finiteNumber(value.min) === undefined ? {} : { min: finiteNumber(value.min) }),
        ...(finiteNumber(value.max) === undefined ? {} : { max: finiteNumber(value.max) }),
        ...(finiteNumber(value.step) === undefined ? {} : { step: finiteNumber(value.step) }),
        ...(typeof value.description === 'string' ? { description: value.description } : {}),
        ...(options.length === 0 ? {} : { options })
    };
}

/** Normalize one template descriptor. */
function toTemplateDescriptor(value: unknown): FfnTemplateDescriptor | undefined {
    if (!isRecord(value) || typeof value.id !== 'string' || typeof value.name !== 'string') {
        return undefined;
    }
    const kind = value.kind;
    if (kind !== 'guided' && kind !== 'reactor' && kind !== 'fuel') {
        return undefined;
    }
    const parameters = Array.isArray(value.parameters)
        ? value.parameters.map(toTemplateParameter).filter((parameter): parameter is FfnTemplateParameter => parameter !== undefined)
        : [];
    return {
        id: value.id,
        name: value.name,
        kind,
        description: typeof value.description === 'string' ? value.description : '',
        buildable: value.buildable === true,
        solver: typeof value.solver === 'string' ? value.solver : '',
        ...(typeof value.reference === 'string' ? { reference: value.reference } : {}),
        ...(typeof value.parameterSummary === 'string' ? { parameterSummary: value.parameterSummary } : {}),
        ...(parameters.length === 0 ? {} : { parameters }),
        ...(typeof value.limitations === 'string' ? { limitations: value.limitations } : {})
    };
}

/** Normalize the template catalog result. */
export function toFfnTemplateCatalogResult(raw: unknown): ListFfnTutorialsResult {
    const record = isRecord(raw) ? raw : {};
    const templates = Array.isArray(record.templates)
        ? record.templates.map(toTemplateDescriptor).filter((template): template is FfnTemplateDescriptor => template !== undefined)
        : [];
    return {
        success: record.success === true,
        templates,
        findings: toFindings(record.findings),
        ...(typeof record.error === 'string' ? { error: record.error } : {})
    };
}

/** Normalize a finite-number array. */
function finiteNumberArray(value: unknown): number[] | undefined {
    if (!Array.isArray(value)) {
        return undefined;
    }
    const numbers = value.filter((entry): entry is number => typeof entry === 'number' && Number.isFinite(entry));
    return numbers.length === value.length ? numbers : undefined;
}

/** Normalize one min/max/mean range. */
function toOpenMcRange(value: unknown): FfnOpenMcRange | undefined {
    if (!isRecord(value)) {
        return undefined;
    }
    const min = finiteNumber(value.min);
    const max = finiteNumber(value.max);
    const mean = finiteNumber(value.mean);
    return min === undefined || max === undefined || mean === undefined ? undefined : { min, max, mean };
}

/** Normalize one converted-zone summary. */
function toOpenMcZoneSummary(value: unknown): FfnOpenMcZoneSummary | undefined {
    if (!isRecord(value) || typeof value.zone !== 'string' || value.zone.trim().length === 0) {
        return undefined;
    }
    const fuelFraction = finiteNumber(value.fuelFraction);
    const energyGroups = finiteNumber(value.energyGroups);
    const precGroups = finiteNumber(value.precGroups);
    if (fuelFraction === undefined || energyGroups === undefined || precGroups === undefined) {
        return undefined;
    }
    const removalXS = toOpenMcRange(value.removalXS);
    const nuFissionXS = toOpenMcRange(value.nuFissionXS);
    const diffusionCoefficient = toOpenMcRange(value.diffusionCoefficient);
    return {
        zone: value.zone,
        fuelFraction,
        energyGroups,
        precGroups,
        ...(removalXS === undefined ? {} : { removalXS }),
        ...(nuFissionXS === undefined ? {} : { nuFissionXS }),
        ...(diffusionCoefficient === undefined ? {} : { diffusionCoefficient })
    };
}

/** Normalize zone summaries in order, dropping malformed entries. */
function toOpenMcZoneSummaries(value: unknown): FfnOpenMcZoneSummary[] {
    if (!Array.isArray(value)) {
        return [];
    }
    return value.map(toOpenMcZoneSummary).filter((zone): zone is FfnOpenMcZoneSummary => zone !== undefined);
}

/** Normalize the handoff preview result. */
export function toFfnOpenMcPreviewResult(raw: unknown): FfnOpenMcPreviewResult {
    const record = isRecord(raw) ? raw : {};
    const energyGroups = finiteNumberArray(record.energyGroups);
    const precGroups = finiteNumberArray(record.precGroups);
    return {
        success: record.success === true,
        ...(typeof record.stateName === 'string' ? { stateName: record.stateName } : {}),
        ...(energyGroups === undefined ? {} : { energyGroups }),
        ...(precGroups === undefined ? {} : { precGroups }),
        zones: toOpenMcZoneSummaries(record.zones),
        findings: toFindings(record.findings),
        ...(typeof record.error === 'string' ? { error: record.error } : {})
    };
}

/** Normalize the handoff apply result. */
export function toFfnOpenMcApplyResult(raw: unknown): FfnOpenMcApplyResult {
    const record = isRecord(raw) ? raw : {};
    const state = isRecord(record.state) ? (record.state as unknown as OpenFOAMCaseState) : undefined;
    return {
        success: record.success === true,
        ...(state === undefined ? {} : { state }),
        ...(typeof record.projectFile === 'string' ? { projectFile: record.projectFile } : {}),
        ...(typeof record.patchedProjectFile === 'string' ? { patchedProjectFile: record.patchedProjectFile } : {}),
        zones: toOpenMcZoneSummaries(record.zones),
        findings: toFindings(record.findings),
        changedPaths: stringArray(record.changedPaths),
        ...(typeof record.error === 'string' ? { error: record.error } : {})
    };
}

/** Normalize one discovered OpenMC domain. */
function toOpenMcDomainCandidate(value: unknown): FfnOpenMcDomainCandidate | undefined {
    if (!isRecord(value) || typeof value.domain !== 'string' || value.domain.trim().length === 0) {
        return undefined;
    }
    const domainType = value.domainType;
    if (domainType !== 'cell' && domainType !== 'material' && domainType !== 'universe') {
        return undefined;
    }
    const fuelFraction = finiteNumber(value.fuelFraction);
    const volume = finiteNumber(value.volume);
    return {
        domain: value.domain,
        domainType,
        ...(typeof value.id === 'string' ? { id: value.id } : {}),
        ...(typeof value.zone === 'string' ? { zone: value.zone } : {}),
        ...(fuelFraction === undefined ? {} : { fuelFraction }),
        ...(typeof value.fissile === 'boolean' ? { fissile: value.fissile } : {}),
        ...(volume === undefined ? {} : { volume })
    };
}

/** Normalize the OpenMC domain discovery result. */
export function toFfnOpenMcDomainsResult(raw: unknown): DiscoverFfnOpenMcDomainsResult {
    const record = isRecord(raw) ? raw : {};
    const domains = Array.isArray(record.domains)
        ? record.domains.map(toOpenMcDomainCandidate).filter((domain): domain is FfnOpenMcDomainCandidate => domain !== undefined)
        : [];
    return {
        success: record.success === true,
        domains,
        ...(typeof record.source === 'string' ? { source: record.source } : {}),
        findings: toFindings(record.findings),
        ...(typeof record.error === 'string' ? { error: record.error } : {})
    };
}

/** Environment status for a missing script or interpreter. */
function environmentFailure(error: string, code: string): FfnEnvironmentStatus {
    return {
        success: false,
        ready: false,
        ffnAvailable: false,
        openfoamAvailable: false,
        solverAvailable: false,
        mpiAvailable: false,
        missing: [code === 'openfoam.missing-python' ? 'Python interpreter' : 'OpenFOAM bridge'],
        findings: [failureFinding(error, code)],
        error
    };
}

/** Environment status for an unusable OpenFOAM source script. */
function invalidBashrcEnvironmentFailure(error: string): FfnEnvironmentStatus {
    return {
        success: false,
        ready: false,
        ffnAvailable: false,
        openfoamAvailable: false,
        solverAvailable: false,
        mpiAvailable: false,
        missing: ['OpenFOAM source script'],
        findings: [failureFinding(error, 'openfoam.invalid-bashrc')],
        error
    };
}

/** Error text for a source script that fails before the bridge starts. */
const OPENFOAM_SOURCE_FAILURE_MESSAGE =
    'The pinned OpenFOAM source script failed; the launch was not started. Fix or clear the source script.';

/** Build the structured failure for a source script that could not be sourced. */
function sourceScriptFailure(): { success: false; error: string; findings: FfnFinding[] } {
    return {
        success: false,
        error: OPENFOAM_SOURCE_FAILURE_MESSAGE,
        findings: [failureFinding(OPENFOAM_SOURCE_FAILURE_MESSAGE, 'openfoam.source-script-failed')]
    };
}

/** Build result for a missing script or interpreter. */
function buildFailure(error: string, code: string): BuildFfnCaseResult {
    return { success: false, files: [], findings: [failureFinding(error, code)], error };
}

/** Run result for a missing script or interpreter. */
function runFailure(error: string, code: string): RunFfnCaseResult {
    return { success: false, logTail: '', artifacts: [], findings: [failureFinding(error, code)], error };
}

/** Summary result for a missing script or interpreter. */
function summaryFailure(error: string, code: string): SummarizeFfnResultsResult {
    return { success: false, artifacts: [], findings: [failureFinding(error, code)], error };
}

/** Solver catalog failure. */
function solverCatalogFailure(error: string, code: string): ListFfnSolversResult {
    return { success: false, solvers: [], findings: [failureFinding(error, code)], error };
}

/** Template catalog failure. */
function templateCatalogFailure(error: string, code: string): ListFfnTutorialsResult {
    return { success: false, templates: [], findings: [failureFinding(error, code)], error };
}

/** Handoff preview failure. */
function openMcPreviewFailure(error: string, code: string): FfnOpenMcPreviewResult {
    return { success: false, zones: [], findings: [failureFinding(error, code)], error };
}

/** Handoff apply failure. */
function openMcApplyFailure(error: string, code: string): FfnOpenMcApplyResult {
    return { success: false, zones: [], findings: [failureFinding(error, code)], changedPaths: [], error };
}

/** Domain discovery failure. */
function openMcDiscoveryFailure(error: string, code: string): DiscoverFfnOpenMcDomainsResult {
    return { success: false, domains: [], findings: [failureFinding(error, code)], error };
}

/** Streaming start failure. */
function streamStartFailure(error: string, code: string): RunFfnStreamStartResult {
    return { success: false, events: [], findings: [failureFinding(error, code)], error };
}

/** Streaming poll failure for an unknown job. */
function streamEventsFailure(jobId: string, error: string, code: string): RunFfnStreamEventsResult {
    return {
        success: false,
        jobId,
        status: 'unknown',
        events: [],
        nextSequence: 0,
        findings: [{ severity: 'error', code, message: error }],
        error
    };
}

/** Cancel failure for an unknown job. */
function cancelRunFailure(jobId: string, error: string, code: string): CancelFfnRunResult {
    return {
        success: false,
        jobId,
        found: false,
        cancelled: false,
        status: 'unknown',
        findings: [{ severity: 'error', code, message: error }],
        error
    };
}

/** Find the last complete JSON object line in a stdout buffer. */
function parseLastJsonLine(stdout: string): AnyRecord | undefined {
    const lines = stdout.split(/\r?\n/);
    for (let index = lines.length - 1; index >= 0; index--) {
        const candidate = lines[index].trim();
        if (!candidate.startsWith('{') || !candidate.endsWith('}')) {
            continue;
        }
        try {
            const parsed: unknown = JSON.parse(candidate);
            if (isRecord(parsed)) {
                return parsed;
            }
        } catch {
            // Keep scanning; solver chatter may contain brace characters.
        }
    }
    return undefined;
}

/** Normalize optional cut-plane measurements. */
export function toFfnSampleMeasurements(raw: unknown): FfnSampleMeasurements | undefined {
    if (!isRecord(raw)) {
        return undefined;
    }
    const area = finiteNumber(raw.area);
    const areaWeightedMean = finiteNumber(raw.areaWeightedMean);
    const componentMeans = finiteNumberArray(raw.componentMeans);
    const volumetricFlow = finiteNumber(raw.volumetricFlow);
    const normal = finiteVector(raw.normal);
    const fieldName = typeof raw.fieldName === 'string' && raw.fieldName.length > 0 ? raw.fieldName : undefined;
    const unit = typeof raw.unit === 'string' ? raw.unit : undefined;
    const signConvention = typeof raw.signConvention === 'string' ? raw.signConvention : undefined;
    const flowMethod = raw.flowMethod === 'cell-velocity' ? ('cell-velocity' as const) : undefined;
    const measurements: FfnSampleMeasurements = {
        ...(area !== undefined ? { area } : {}),
        ...(areaWeightedMean !== undefined ? { areaWeightedMean } : {}),
        ...(componentMeans !== undefined ? { componentMeans } : {}),
        ...(volumetricFlow !== undefined ? { volumetricFlow } : {}),
        ...(flowMethod !== undefined ? { flowMethod } : {}),
        ...(fieldName !== undefined ? { fieldName } : {}),
        ...(unit !== undefined ? { unit } : {}),
        ...(normal !== undefined ? { normal } : {}),
        ...(signConvention !== undefined ? { signConvention } : {})
    };
    return Object.keys(measurements).length > 0 ? measurements : undefined;
}

/** Normalize a line profile result and drop malformed station rows. */
export function toFfnLineResult(raw: unknown, request: FfnRunLineRequest): FfnRunLineResult {
    const record = isRecord(raw) ? raw : {};
    const rows: FfnRunLineRow[] = [];
    for (const value of Array.isArray(record.rows) ? record.rows.slice(0, 500) : []) {
        if (!isRecord(value)) {
            continue;
        }
        const distance = finiteNumber(value.distance);
        const position = finiteVector(value.position);
        const status = value.status;
        if (
            distance === undefined ||
            distance < 0 ||
            !position ||
            (status !== 'sampled' && status !== 'outside-region' && status !== 'unavailable-field')
        ) {
            continue;
        }
        const values = finiteNumberArray(value.values);
        const sampled = status === 'sampled' && values?.length === request.components;
        rows.push({
            distance,
            position,
            status: sampled ? 'sampled' : status === 'sampled' ? 'unavailable-field' : status,
            ...(sampled && values ? { values } : {})
        });
    }
    return {
        success: record.success === true,
        findings: toFindings(record.findings),
        timeUnit: record.timeUnit === 'h' ? 'h' : 's',
        timeId: typeof record.timeId === 'string' ? record.timeId : request.timeId,
        time: finiteNumber(record.time) ?? 0,
        unit: typeof record.unit === 'string' ? record.unit : '',
        rows,
        ...(typeof record.csv === 'string' ? { csv: record.csv } : {})
    };
}

/** Normalize a named patch measurement result. */
export function toFfnPatchMeasurementResult(raw: unknown, request: FfnRunPatchMeasurementRequest): FfnRunPatchMeasurementResult {
    const record = isRecord(raw) ? raw : {};
    const area = finiteNumber(record.area);
    const areaWeightedMean = finiteNumber(record.areaWeightedMean);
    const componentMeans = finiteNumberArray(record.componentMeans);
    const flux = finiteNumber(record.flux);
    const fluxUnit = record.fluxUnit === 'm³/s' || record.fluxUnit === 'kg/s' ? record.fluxUnit : undefined;
    const fluxMethod =
        record.fluxMethod === 'solver-face-flux' || record.fluxMethod === 'velocity-estimate' ? record.fluxMethod : undefined;
    const signConvention = typeof record.signConvention === 'string' ? record.signConvention : undefined;
    const unit = typeof record.unit === 'string' ? record.unit : undefined;
    return {
        success: record.success === true,
        findings: toFindings(record.findings),
        timeUnit: record.timeUnit === 'h' ? 'h' : 's',
        timeId: typeof record.timeId === 'string' ? record.timeId : request.timeId,
        time: finiteNumber(record.time) ?? 0,
        ...(area !== undefined ? { area } : {}),
        ...(areaWeightedMean !== undefined ? { areaWeightedMean } : {}),
        ...(componentMeans !== undefined ? { componentMeans } : {}),
        ...(flux !== undefined ? { flux } : {}),
        ...(fluxUnit !== undefined ? { fluxUnit } : {}),
        ...(fluxMethod !== undefined ? { fluxMethod } : {}),
        ...(signConvention !== undefined ? { signConvention } : {}),
        ...(unit !== undefined ? { unit } : {})
    };
}

function ownedSampleCsv(file: unknown, directory: string): file is string {
    return (
        typeof file === 'string' &&
        path.dirname(file) === directory &&
        /^sample-[0-9a-f]{24}\.csv$/.test(path.basename(file)) &&
        fs.lstatSync(directory).isDirectory() &&
        fs.lstatSync(file).isFile()
    );
}

/**
 * Backend implementation for the OpenFOAM Studio contract.
 */
@injectable()
export class OpenFOAMBackendServiceImpl implements OpenFOAMStudioBackendService {
    /** Default backend process timeout: one hour. */
    protected static readonly DEFAULT_TIMEOUT_SECONDS = OPENFOAM_DEFAULT_RUN_TIMEOUT_SECONDS;
    /** Maximum validated run timeout: seven days. */
    protected static readonly MAX_TIMEOUT_SECONDS = OPENFOAM_MAX_RUN_TIMEOUT_SECONDS;
    /** Grace period before a cancelled process group is SIGKILLed. */
    protected static readonly KILL_ESCALATION_MS = 1000;

    private static jobCounter = 0;

    private readonly runningJobs = new Map<string, RunningJob>();
    private readonly streamingJobs = new Map<string, RunningStreamJob>();

    @inject(NukeCoreBackendService)
    protected readonly nukeCoreService: NukeCoreBackendServiceInterface;

    /** Machine-local register-existing manifest store. */
    protected readonly toolchainStore = new OpenFOAMToolchainStore();

    /** Resolve the bundled Python service; overridable for tests. */
    protected resolveScript(): string | undefined {
        return resolvePythonScript({ packageName: 'openfoam-studio', scriptName: 'ffn_service.py' });
    }

    /** Resolve the managed-toolchain installer shipped with this extension. */
    protected resolveInstallerScript(): string | undefined {
        const bundled = resolvePythonScript({ packageName: 'openfoam-studio', scriptName: 'install_openfoam_toolchain.sh' });
        if (bundled !== undefined) {
            return bundled;
        }
        // The browser app's backend is bundled at applications/browser/lib/backend,
        // so resolve the source checkout from the Theia app project root first.
        const appProjectPath = process.env.THEIA_APP_PROJECT_PATH || process.cwd();
        const devRoot = path.resolve(appProjectPath, '..', '..');
        const candidates = [
            path.resolve(appProjectPath, 'extensions', 'openfoam-studio', 'python', 'install_openfoam_toolchain.sh'),
            path.resolve(appProjectPath, 'node_modules', 'openfoam-studio', 'python', 'install_openfoam_toolchain.sh'),
            path.resolve(devRoot, 'extensions', 'openfoam-studio', 'python', 'install_openfoam_toolchain.sh')
        ];
        return candidates.find((candidate) => fs.existsSync(candidate));
    }

    /** Validate the fixed source script for one spawn request. */
    protected bashrcError(request: { bashrc?: string } | undefined): string | undefined {
        const bashrc = request?.bashrc?.trim();
        return bashrc ? validateBashrcPath(bashrc).error : undefined;
    }

    /** Resolve the installer and selected interpreter without spawning Python. */
    async getToolchainInstaller(): Promise<OpenFOAMToolchainInstaller> {
        const scriptPath = this.resolveInstallerScript();
        let pythonCommand: string | undefined;
        try {
            pythonCommand = await this.nukeCoreService.getPythonCommand();
        } catch {
            // The installer can still run against its default interpreter.
        }
        return {
            ...(scriptPath !== undefined ? { scriptPath } : {}),
            ...(pythonCommand ? { pythonCommand } : {})
        };
    }

    /** Probe the complete FFN toolchain. */
    async checkEnvironment(request: FfnProbeRequest = {}): Promise<FfnEnvironmentStatus> {
        const installerScriptPath = this.resolveInstallerScript();
        const withInstaller = (status: FfnEnvironmentStatus): FfnEnvironmentStatus =>
            installerScriptPath === undefined ? status : { ...status, installerScriptPath };
        const scriptPath = this.resolveScript();
        if (!scriptPath) {
            return withInstaller(environmentFailure('OpenFOAM service script not found.', 'openfoam.missing-service'));
        }
        const pythonCommand = request?.pythonCommand ?? (await this.nukeCoreService.getPythonCommand());
        if (!pythonCommand) {
            return withInstaller(
                environmentFailure(
                    'No Python interpreter configured. Set a Python environment in Settings → Nuke Utils.',
                    'openfoam.missing-python'
                )
            );
        }
        const bashrcError = this.bashrcError(request);
        if (bashrcError !== undefined) {
            return withInstaller({ ...invalidBashrcEnvironmentFailure(bashrcError), pythonCommand, bashrc: request.bashrc });
        }
        const payload = this.buildPayload(request, 'checkEnvironment');
        const raw = await this.runRequestFile<unknown>(
            pythonCommand,
            buildFfnArgs(scriptPath, '<request-file>'),
            payload,
            os.tmpdir(),
            'check',
            request.bashrc
        );
        const status = toFfnEnvironmentStatus(raw);
        return withInstaller({
            ...status,
            pythonCommand: status.pythonCommand ?? pythonCommand,
            ...(request.bashrc ? { bashrc: request.bashrc } : {})
        });
    }

    /** List registered manifests and bounded detected OpenFOAM trees. */
    async listToolchains(): Promise<OpenFOAMToolchainListResult> {
        const discovery = this.toolchainStore.discover();
        const currentId = this.toolchainStore.currentId();
        return {
            success: discovery.success,
            toolchains: discovery.candidates,
            ...(currentId === undefined ? {} : { currentId }),
            findings: discovery.findings,
            ...(discovery.success ? {} : { error: 'The OpenFOAM toolchain root cannot be listed.' })
        };
    }

    /** Register one existing canonical `etc/bashrc`; nothing is built or run. */
    async registerToolchain(request: OpenFOAMToolchainRegisterRequest): Promise<OpenFOAMToolchainRegisterResult> {
        const outcome = this.toolchainStore.registerExisting(request);
        if (outcome.descriptor === undefined) {
            return {
                success: false,
                created: false,
                findings: outcome.findings,
                error: outcome.findings.find((entry) => entry.severity === 'error')?.message ?? 'The OpenFOAM toolchain was not registered.'
            };
        }
        return {
            success: true,
            created: outcome.created,
            toolchain: {
                descriptor: outcome.descriptor,
                registered: true,
                current: this.toolchainStore.currentId() === outcome.descriptor.id
            },
            findings: outcome.findings
        };
    }

    /** Probe one registered tree and persist its versions, health, and time. */
    async validateToolchain(request: OpenFOAMToolchainIdRequest): Promise<OpenFOAMToolchainValidateResult> {
        const outcome = await this.toolchainStore.validate(request?.id, (probe) => this.checkEnvironment(probe));
        if (outcome.descriptor === undefined || outcome.health === undefined) {
            return {
                success: false,
                findings: outcome.findings,
                error: outcome.findings.find((entry) => entry.severity === 'error')?.message ?? 'The OpenFOAM toolchain was not validated.'
            };
        }
        return {
            success: true,
            toolchain: {
                descriptor: outcome.descriptor,
                registered: true,
                current: this.toolchainStore.currentId() === outcome.descriptor.id
            },
            health: outcome.health,
            findings: outcome.findings
        };
    }

    /** Remove one registered manifest that the current pointer does not reference. */
    async removeToolchain(request: OpenFOAMToolchainIdRequest): Promise<OpenFOAMToolchainOperationResult> {
        return this.toolchainStore.remove(request?.id);
    }

    /** Set or clear the provider current pointer. */
    async setCurrentToolchain(request: OpenFOAMToolchainCurrentRequest): Promise<OpenFOAMToolchainCurrentResult> {
        return this.toolchainStore.setCurrent(request?.id);
    }

    /** Resolve explicit, project, preference, then current by opaque id. */
    async resolveToolchain(request: OpenFOAMToolchainResolveOptions): Promise<OpenFOAMToolchainResolveResult> {
        return this.toolchainStore.resolve(request ?? {});
    }

    /** List the fixed foamForNuclear solver catalog. */
    async listSolvers(request: FfnProbeRequest = {}): Promise<ListFfnSolversResult> {
        const scriptPath = this.resolveScript();
        if (!scriptPath) {
            return solverCatalogFailure('OpenFOAM service script not found.', 'openfoam.missing-service');
        }
        const pythonCommand = request?.pythonCommand ?? (await this.nukeCoreService.getPythonCommand());
        if (!pythonCommand) {
            return solverCatalogFailure(
                'No Python interpreter configured. Set a Python environment in Settings → Nuke Utils.',
                'openfoam.missing-python'
            );
        }
        const bashrcError = this.bashrcError(request);
        if (bashrcError !== undefined) {
            return solverCatalogFailure(bashrcError, 'openfoam.invalid-bashrc');
        }
        const payload = this.buildPayload(request, 'listSolvers');
        const raw = await this.runRequestFile<unknown>(
            pythonCommand,
            buildFfnArgs(scriptPath, '<request-file>'),
            payload,
            os.tmpdir(),
            'solvers',
            request.bashrc
        );
        return toFfnSolverCatalogResult(raw);
    }

    /** List guided, buildable reactor/fuel, and reference-only templates. */
    async listTutorials(request: FfnProbeRequest = {}): Promise<ListFfnTutorialsResult> {
        const scriptPath = this.resolveScript();
        if (!scriptPath) {
            return templateCatalogFailure('OpenFOAM service script not found.', 'openfoam.missing-service');
        }
        const pythonCommand = request?.pythonCommand ?? (await this.nukeCoreService.getPythonCommand());
        if (!pythonCommand) {
            return templateCatalogFailure(
                'No Python interpreter configured. Set a Python environment in Settings → Nuke Utils.',
                'openfoam.missing-python'
            );
        }
        const bashrcError = this.bashrcError(request);
        if (bashrcError !== undefined) {
            return templateCatalogFailure(bashrcError, 'openfoam.invalid-bashrc');
        }
        const payload = this.buildPayload(request, 'listTutorials');
        const raw = await this.runRequestFile<unknown>(
            pythonCommand,
            buildFfnArgs(scriptPath, '<request-file>'),
            payload,
            os.tmpdir(),
            'tutorials',
            request.bashrc
        );
        return toFfnTemplateCatalogResult(raw);
    }

    /** Build a fixed template case through the foamForNuclear Python API. */
    async buildCase(request: BuildFfnCaseRequest): Promise<BuildFfnCaseResult> {
        const scriptPath = this.resolveScript();
        if (!scriptPath) {
            return buildFailure('OpenFOAM service script not found.', 'openfoam.missing-service');
        }
        const pythonCommand = request?.pythonCommand ?? (await this.nukeCoreService.getPythonCommand());
        if (!pythonCommand) {
            return buildFailure(
                'No Python interpreter configured. Set a Python environment in Settings → Nuke Utils.',
                'openfoam.missing-python'
            );
        }
        const bashrcError = this.bashrcError(request);
        if (bashrcError !== undefined) {
            return buildFailure(bashrcError, 'openfoam.invalid-bashrc');
        }
        const payload = this.buildPayload(request, 'buildCase');
        const raw = await this.runRequestFile<unknown>(
            pythonCommand,
            buildFfnArgs(scriptPath, '<request-file>'),
            payload,
            this.existingDirectory(request.workingDirectory),
            'build',
            request.bashrc
        );
        return toFfnBuildResult(raw);
    }

    /** Run an existing `.nuke-openfoam` project. */
    async runCase(request: RunFfnCaseRequest): Promise<RunFfnCaseResult> {
        const scriptPath = this.resolveScript();
        if (!scriptPath) {
            return runFailure('OpenFOAM service script not found.', 'openfoam.missing-service');
        }
        const pythonCommand = request?.pythonCommand ?? (await this.nukeCoreService.getPythonCommand());
        if (!pythonCommand) {
            return runFailure(
                'No Python interpreter configured. Set a Python environment in Settings → Nuke Utils.',
                'openfoam.missing-python'
            );
        }
        const bashrcError = this.bashrcError(request);
        if (bashrcError !== undefined) {
            return runFailure(bashrcError, 'openfoam.invalid-bashrc');
        }
        let saved: PendingFfnRun | undefined;
        let result: RunFfnCaseResult;
        try {
            saved = this.prepareRun(request);
            if (saved !== undefined) {
                this.freezeRunRuntime(request, saved);
            }
            const payload = this.buildPayload({ ...request, projectFile: saved?.snapshotFile ?? request.projectFile }, 'runCase');
            const raw = await this.runRequestFile<unknown>(
                pythonCommand,
                buildFfnArgs(scriptPath, '<request-file>'),
                payload,
                this.existingDirectory(request.workingDirectory),
                'run',
                request.bashrc,
                request.timeoutSeconds
            );
            result = toFfnRunResult(raw);
        } catch (error) {
            result = runFailure(String(error), 'openfoam.run-failed');
        }
        if (saved === undefined) {
            return result;
        }
        const finished = finishSavedRun(saved, result);
        this.captureRunEvidence(request.projectFile, saved.directory);
        return finished;
    }

    private projectStream(projectFile: string): RunningStreamJob | undefined {
        return [...this.streamingJobs.values()].find(
            ({ projectFile: owner, finishedAt }) => owner === projectFile && finishedAt === undefined
        );
    }

    /**
     * Persist optional completion evidence beside one finished attempt.
     *
     * Saved outcome evidence is additive: a missing, unwritable, or invalid
     * file never affects the run result, and older attempts stay readable.
     * Field availability is added by Results when a local inventory exists.
     */
    private captureRunEvidence(projectFile: string, directory: string): void {
        ensureRunEvidence(projectFile, path.basename(directory), (attempt) => {
            if (attempt.status === 'running') {
                return undefined;
            }
            const run: SavedFfnRun = {
                id: attempt.runId,
                startedAt: attempt.startedAt,
                status: attempt.status,
                snapshotFile: path.join(attempt.directory, 'input.json'),
                ...(attempt.finishedAt === undefined ? {} : { finishedAt: attempt.finishedAt }),
                ...(attempt.result === undefined ? {} : { result: attempt.result })
            };
            const assessments = deriveRunAssessments(run).filter(({ id }) => id !== 'fields');
            return {
                version: OPENFOAM_RUN_EVIDENCE_VERSION,
                runId: attempt.runId,
                generatedAt: new Date().toISOString(),
                status: attempt.status,
                assessments
            };
        });
    }

    async listSavedRuns(projectFile: string): Promise<import('../common/openfoam-studio-protocol').ListSavedFfnRunsResult> {
        const result = listSavedRuns(projectFile, toFfnRunResult);
        if (!result.success) {
            return result;
        }
        try {
            const root = runsDirectory(projectFile);
            result.runs = result.runs.map((run) => {
                const evidence = readRunEvidence(path.join(root, run.id));
                return evidence === undefined || evidence.runId !== run.id ? run : { ...run, evidence };
            });
        } catch {
            // Optional evidence must never make an attempt inventory unreadable.
        }
        try {
            const job = this.projectStream(fs.realpathSync(projectFile));
            if (job?.savedRun && !job.savedRun.record.sweep) {
                const runId = path.basename(job.savedRun.directory);
                return { ...result, activeStream: { jobId: job.id, runId, startedAt: job.savedRun.record.startedAt } };
            }
        } catch {
            // A project may have been moved between reading its inventory and checking the live job.
        }
        return result;
    }

    async readRunEngineeringInputs(
        request: FfnSavedRunRequest
    ): Promise<import('../common/openfoam-studio-protocol').FfnRunEngineeringInputs> {
        try {
            const run = listSavedRuns(request.projectFile, toFfnRunResult).runs.find(({ id }) => id === request.runId);
            if (!run) {
                throw new Error('Select a saved attempt from this project.');
            }
            return readSavedRunEngineeringInputs(run);
        } catch (error) {
            return { success: false, findings: [failureFinding(String(error), 'openfoam.saved-engineering-inputs')] };
        }
    }

    async compareRunInputs(
        request: FfnSavedRunRequest & { referenceId: string }
    ): Promise<import('../common/openfoam-studio-protocol').FfnRunInputComparison> {
        try {
            const runs = listSavedRuns(request.projectFile, toFfnRunResult).runs;
            const current = runs.find(({ id }) => id === request.runId);
            const reference = runs.find(({ id }) => id === request.referenceId);
            if (!current || !reference || current === reference) {
                throw new Error('Select two saved attempts from this project.');
            }
            return compareRunInputs(current, reference);
        } catch (error) {
            return { success: false, changes: [], findings: [failureFinding(String(error), 'openfoam.input-comparison')] };
        }
    }

    async updateRunDisplay(request: UpdateFfnRunDisplayRequest): Promise<FfnRunDisplayResult> {
        return updateSavedRunDisplay(request);
    }

    async createSweep(request: CreateFfnSweepRequest) {
        return createSweep(request);
    }

    async listSweeps(projectFile: string) {
        return listSweeps(projectFile, () => listSavedRuns(projectFile, toFfnRunResult));
    }

    async exportSweep(request: FfnSweepExportRequest) {
        return exportSweep(request, () => listSavedRuns(request.projectFile, toFfnRunResult));
    }

    async writeEngineeringReport(request: OpenFOAMEngineeringReportWriteRequest): Promise<OpenFOAMEngineeringReportWriteResult> {
        return writeEngineeringReport(request);
    }

    async readRunHistory(request: OpenFOAMHistoryReadRequest): Promise<OpenFOAMHistoryReadResult> {
        return readSavedRunHistory(request);
    }

    async verifySweep(
        request: import('../common/openfoam-sweep').SweepVerificationRequest
    ): Promise<import('../common/openfoam-sweep').SweepVerificationResult> {
        try {
            const { projectFile, sweepId, action, pythonCommand } = request;
            const runs = listSavedRuns(projectFile, toFfnRunResult).runs;
            const { directory, sweep, base, definition } = sweepVerificationPlan(
                projectFile,
                sweepId,
                runs,
                action === 'save' ? request.definition : undefined
            );
            if (!definition || !['save', 'measure', 'export'].includes(action)) {
                throw new Error('Save a verification measurement first.');
            }
            if (action === 'save') {
                if (!request.definition) {
                    throw new Error('Choose a verification measurement.');
                }
                writeSweepVerification(directory, 'verification.json', definition);
                return { success: true, findings: [], definition };
            }
            const { timeId, additional, ...first } = definition;
            const measurements: SweepMeasurementResult[] = [];
            for (const metric of [first, ...(additional ?? [])]) {
                measurements.push(await this.measureSweep(projectFile, directory, sweep, base, runs, timeId, metric, pythonCommand));
            }
            const { method, referenceIndex, rows } = measurements[0];
            const artifact =
                action === 'export'
                    ? writeSweepVerification(directory, 'verification-report.json', {
                          version: 2,
                          sweepId,
                          parameter: sweep.parameter,
                          parameterUnit: OPENFOAM_SWEEP_PARAMETERS[sweep.parameter].unit,
                          definition,
                          timeUnit: 's',
                          method,
                          referenceIndex,
                          rows,
                          measurements
                      })
                    : undefined;
            return { success: true, findings: [], definition, measurements, rows, referenceIndex, artifact };
        } catch (error) {
            return { success: false, findings: [failureFinding(String(error), 'openfoam.sweep-verification')] };
        }
    }

    private async measureSweep(
        projectFile: string,
        directory: string,
        sweep: SavedFfnSweep,
        base: OpenFOAMCustomCase,
        runs: SavedFfnRun[],
        timeId: string,
        metric: SweepVerificationMetric,
        pythonCommand?: string
    ): Promise<SweepMeasurementResult> {
        const { quantity, point, tolerance } = metric;
        const rows: SweepVerificationRow[] = [];
        const regional = base.solver === 'chtMultiRegionFoam';
        for (const variant of sweep.variants) {
            const attempt = variant.attempts.at(-1);
            const row: SweepVerificationRow = {
                index: variant.index,
                value: variant.value,
                timeId,
                runId: attempt?.runId
            };
            rows.push(row);
            if (attempt?.status !== 'succeeded') {
                row.detail = 'Complete this variant before measuring it.';
                continue;
            }
            const args = { projectFile, runId: attempt.runId, pythonCommand };
            const run = runs.find(({ id }) => id === attempt.runId)!;
            row.input = path.relative(directory, run.snapshotFile).split(path.sep).join('/');
            if (sweep.parameter === 'meshRefinement') {
                try {
                    const state = readSavedRunInput(run) as unknown as OpenFOAMProjectState;
                    if (isCustomProject(state) && state.kind === 'custom' && state.mesh?.kind === 'block') {
                        const { metadata, artifacts, sampling, results, mesh, solidLayer, ...settings } = state;
                        const { cells, ...geometry } = mesh;
                        const { cells: solidCells, ...solid } = solidLayer ?? {};
                        const realized = readSavedRunMesh(run).cells;
                        const expected = (cells?.[0] ?? 0) * (cells?.[1] ?? 0) * ((cells?.[2] ?? 0) + (solidCells ?? 0));
                        const factor = variant.value;
                        const uniformlyRefined =
                            base.mesh?.kind === 'block' &&
                            base.mesh.cells?.every((count, axis) => count != null && cells?.[axis] === count * factor) &&
                            (base.solver !== 'chtMultiRegionFoam' ||
                                (base.solidLayer?.cells != null && solidCells === base.solidLayer.cells * factor));
                        row.meshConvergence = {
                            ...(uniformlyRefined && expected > 0 && realized === expected ? { cells: realized } : {}),
                            geometry: JSON.stringify({ geometry, thickness: solid.thickness }),
                            settings: createHash('sha256')
                                .update(stableStringify({ settings, solid, toolchain: run.result?.toolchain }))
                                .digest('hex'),
                            timeStep: state.deltaT
                        };
                    }
                } catch {
                    // A missing size or settings record excludes GCI without discarding the scalar measurement.
                }
            }
            try {
                if (quantity === 'point' && point) {
                    const result = await this.sampleRun({ ...args, mode: 'history', sample: point, timeId });
                    const write = result.rows.find((entry) => entry.timeId === timeId && entry.status === 'sampled');
                    row.unit = point.field.unit;
                    row.values = write?.values;
                    row.detail = result.findings[0]?.message;
                } else if (quantity === 'interfaceHeat') {
                    const fields = await this.listRunFields(args);
                    const wrote = ['fluid', 'solid'].every((id) =>
                        fields.regions.find((region) => region.id === id)?.times.some((time) => time.id === timeId)
                    );
                    if (wrote) {
                        const history = await this.customCase({ ...args, operation: 'sampleInterface' });
                        const heat = history.interfaceSeries?.find(({ time }) => time === Number(timeId));
                        row.values = heat && [heat.fluidWatts];
                        row.unit = 'W';
                        row.detail = history.findings[0]?.message;
                    }
                } else {
                    const inlet = base.patches?.find(({ role }) => role === 'inlet')?.name;
                    const outlet = base.patches?.find(({ role }) => role === 'outlet')?.name;
                    if (!inlet || !outlet) {
                        throw new Error('The sweep needs named inlet and outlet patches.');
                    }
                    const measure = (patch: string) =>
                        this.measureRunPatch({ ...args, region: regional ? 'fluid' : 'default', patch, name: 'p', timeId });
                    const [before, after] = await Promise.all([measure(inlet), measure(outlet)]);
                    if (
                        before.success &&
                        after.success &&
                        before.unit === after.unit &&
                        before.areaWeightedMean !== undefined &&
                        after.areaWeightedMean !== undefined
                    ) {
                        row.values = [before.areaWeightedMean - after.areaWeightedMean];
                        row.unit = before.unit;
                    }
                    row.detail = (before.success ? after.findings : before.findings).find(({ severity }) => severity === 'error')?.message;
                }
                if (!row.values) {
                    row.detail ??= 'The required fields or measurement are unavailable at this exact write.';
                }
            } catch (error) {
                row.detail = error instanceof Error ? error.message : String(error);
            }
        }
        const referenceIndex = compareSweepVerification(sweep.parameter, rows, tolerance);
        const method =
            quantity === 'point'
                ? 'Containing-cell value'
                : quantity === 'interfaceHeat'
                  ? 'Signed solver-reported heat flux on the fluid side'
                  : 'Area-weighted inlet pressure minus area-weighted outlet pressure';
        return { metric, method, rows, referenceIndex };
    }

    async startSweepVariant(request: StartFfnSweepVariantRequest): Promise<RunFfnStreamStartResult> {
        const { projectFile, pythonCommand, bashrc } = request;
        return this.startRunStream({ projectFile, pythonCommand, bashrc, timeoutSeconds: request.timeoutSeconds }, (jobId) =>
            prepareSweepAttempt(request, jobId, () => listSavedRuns(projectFile, toFfnRunResult))
        );
    }

    async exportRunTemperature(request: FfnRunTemperatureRequest): Promise<FfnRunTemperatureResult> {
        const fail = (message: string, code = 'openfoam.field-export-failed'): FfnRunTemperatureResult => ({
            success: false,
            findings: [{ severity: 'error', code, message }]
        });
        const run = (await this.listSavedRuns(request.projectFile)).runs.find((entry) => entry.id === request.runId);
        if (run?.status !== 'succeeded' || run.templateId !== '2d-fftf' || !run.caseDirectory) {
            return fail('Select a completed 2D FFTF run with a saved case directory.');
        }
        const script = this.resolveScript();
        const python = request.pythonCommand ?? (await this.nukeCoreService.getPythonCommand());
        if (!script || !python) {
            return fail('Select a Python environment with the foamForNuclear field reader.');
        }
        const bashrcError = this.bashrcError(request);
        if (bashrcError !== undefined) {
            return fail(bashrcError, 'openfoam.invalid-bashrc');
        }
        const artifact = path.join(path.dirname(run.snapshotFile), 'coolant-temperature.vtp');
        try {
            const raw = await this.runRequestFile<unknown>(
                python,
                buildFfnArgs(script, '<request-file>'),
                { operation: 'exportRunTemperature', caseDirectory: run.caseDirectory, artifact },
                run.caseDirectory,
                'temperature',
                request.bashrc
            );
            const record = isRecord(raw) ? raw : {};
            return {
                success: record.success === true,
                ...(record.success === true ? { artifact, time: finiteNumber(record.time) } : {}),
                findings: toFindings(record.findings)
            };
        } catch (error) {
            return fail(String(error));
        }
    }

    previewCaseCopy(request: OpenFOAMCaseCopyPreviewRequest): Promise<OpenFOAMCaseCopyPreviewResult> {
        return Promise.resolve(previewOpenFOAMCaseCopy(request));
    }

    createCaseCopy(request: OpenFOAMCaseCopyRequest): Promise<OpenFOAMCaseCopyResult> {
        return Promise.resolve(createOpenFOAMCaseCopy(request));
    }

    previewCaseEdit(request: OpenFOAMCaseEditPreviewRequest): Promise<OpenFOAMCaseEditPreviewResult> {
        return Promise.resolve(previewOpenFOAMCaseEdit(request));
    }

    applyCaseEdit(request: OpenFOAMCaseEditApplyRequest): Promise<OpenFOAMCaseEditApplyResult> {
        return Promise.resolve(applyOpenFOAMCaseEdit(request));
    }

    restoreCaseEdit(request: OpenFOAMCaseEditRestoreRequest): Promise<OpenFOAMCaseEditRestoreResult> {
        return Promise.resolve(restoreOpenFOAMCaseEdit(request));
    }

    private externalCaseSource(projectFile: string): string {
        const state = savedProjectState(projectFile);
        if (!isCustomProject(state) || state.kind !== 'external' || !state.source?.trim()) {
            throw new Error('Select a saved external OpenFOAM case reference.');
        }
        const source = fs.realpathSync(path.resolve(path.dirname(projectFile), state.source));
        const stat = fs.statSync(source);
        if (stat.isDirectory()) {
            return source;
        }
        if (stat.isFile() && path.extname(source).toLowerCase() === '.foam') {
            return path.dirname(source);
        }
        throw new Error('Choose an OpenFOAM case folder or a .foam marker.');
    }

    async listRunCheckpoints(request: FfnSavedRunRequest): Promise<OpenFOAMCheckpointInventory> {
        return this.checkpointInventory(request, false);
    }

    async listRemoteCheckpoints(request: FfnSavedRunRequest): Promise<OpenFOAMCheckpointInventory> {
        return this.checkpointInventory(request, true);
    }

    private async checkpointInventory(request: FfnSavedRunRequest, remoteOnly: boolean): Promise<OpenFOAMCheckpointInventory> {
        try {
            const attempt = listSavedRuns(request.projectFile, toFfnRunResult).runs.find(({ id }) => id === request.runId);
            if (remoteOnly ? !attempt?.remote : !hasStoppedCustomCase(attempt)) {
                throw new Error(remoteOnly ? 'Select a saved remote attempt.' : 'Select a stopped custom attempt with a local case.');
            }
            const snapshotFile = remoteOnly
                ? readRemoteAttempt(request.projectFile, request.runId, attempt!.remote!).snapshotFile
                : attempt!.snapshotFile;
            const script = this.resolveScript();
            const python = request.pythonCommand ?? (await this.nukeCoreService.getPythonCommand());
            if (!script || !python) {
                throw new Error('Select a Python environment to read local checkpoints.');
            }
            const result = await this.runRequestFile<OpenFOAMCheckpointInventory>(
                python,
                buildFfnArgs(script, '<request-file>'),
                { operation: 'listRemoteCheckpoints', projectFile: snapshotFile, includeDecomposed: !remoteOnly },
                path.dirname(snapshotFile),
                'checkpoint-inventory'
            );
            return {
                success: result.success === true,
                times: Array.isArray(result.times) ? result.times.filter((time) => typeof time === 'string') : [],
                findings: toFindings(result.findings)
            };
        } catch (error) {
            return {
                success: false,
                times: [],
                findings: [{ severity: 'error', code: 'openfoam.checkpoint-inventory', message: String(error) }]
            };
        }
    }

    async remoteJob(request: OpenFOAMRemoteRequest): Promise<OpenFOAMRemoteResult> {
        let run: PendingFfnRun | undefined;
        // A submission counts as launched only once the bridge reports a job
        // identity or a live/terminal job state; a failed submit must finish
        // its saved attempt instead of leaving it running forever.
        let launched = false;
        let attemptFinished = false;
        const finishSubmitFailure = (findings: FfnFinding[]): FfnFinding[] => {
            if (run === undefined || attemptFinished || run.record.status !== 'running') {
                return findings;
            }
            const stored = finishSavedRun(run, { success: false, logTail: '', artifacts: [], findings });
            attemptFinished = true;
            try {
                this.captureRunEvidence(request.projectFile, run.directory);
            } catch {
                // Evidence capture is additive and must not mask the failure.
            }
            return stored.findings;
        };
        try {
            const script = this.resolveScript();
            const python = request.pythonCommand ?? (await this.nukeCoreService.getPythonCommand());
            if (!script || !python) {
                throw new Error('Select a Python environment for OpenFOAM Studio.');
            }
            if (!['check', 'submit', 'status', 'cancel', 'fetch', 'cleanup'].includes(request.action)) {
                throw new Error('Choose an available remote action.');
            }
            const problem = remoteProfileProblem(request.remoteProfile);
            if (problem) {
                throw new Error(problem);
            }
            if (request.action === 'check') {
                return toOpenFOAMRemoteResult(
                    await this.runRequestFile<unknown>(
                        python,
                        buildFfnArgs(script, '<request-file>'),
                        {
                            operation: 'remoteJob',
                            action: 'check',
                            remoteProfile: request.remoteProfile,
                            solver: request.solver,
                            processes: request.processes
                        },
                        os.tmpdir(),
                        'remote-check'
                    )
                );
            }
            const target = { host: request.remoteProfile.host, mode: request.remoteProfile.mode };
            if (request.action === 'submit') {
                const bashrcError = this.bashrcError(request);
                if (bashrcError) {
                    throw new Error(bashrcError);
                }
                const state = savedProjectState(request.projectFile);
                if (!isCustomProject(state) || state.kind !== 'custom') {
                    throw new Error('Save an authored custom case before submitting it.');
                }
                const findings = customProjectFindings(state, true);
                if (findings.length) {
                    return toOpenFOAMRemoteResult({ success: false, findings });
                }
                run = prepareSavedRun(request.projectFile, undefined, target);
            } else {
                run = readRemoteAttempt(request.projectFile, request.runId, target);
            }
            this.freezeRunRuntime(request, run);
            const result = toOpenFOAMRemoteResult(
                await this.runRequestFile<unknown>(
                    python,
                    buildFfnArgs(script, '<request-file>'),
                    {
                        operation: 'remoteJob',
                        action: request.action,
                        projectFile: run.snapshotFile,
                        remoteProfile: request.remoteProfile,
                        timeId: request.timeId
                    },
                    os.tmpdir(),
                    'remote-job',
                    request.action === 'submit' ? request.bashrc : undefined
                )
            );
            const jobState = result.job?.state;
            if (
                result.job !== undefined &&
                (Boolean(result.job.jobId) ||
                    jobState === 'staged' ||
                    jobState === 'queued' ||
                    jobState === 'running' ||
                    jobState === 'succeeded' ||
                    jobState === 'failed' ||
                    jobState === 'cancelled')
            ) {
                launched = true;
            }
            if (result.job?.runtime !== undefined) {
                recordAttemptRuntimeObservation(run, result.job.runtime);
            }
            const state = result.job?.state;
            if (state === 'succeeded' || state === 'failed' || state === 'cancelled') {
                const latest = readRemoteAttempt(request.projectFile, path.basename(run.directory), target);
                if (result.downloadedTime || latest.record.status === 'running') {
                    const stored = finishSavedRun(
                        latest,
                        {
                            success: state === 'succeeded',
                            logFile: result.logFile,
                            logTail: result.logTail ?? result.job!.logTail,
                            artifacts: result.artifacts ?? [],
                            findings: result.findings
                        },
                        state === 'cancelled',
                        !!result.downloadedTime
                    );
                    attemptFinished = true;
                    this.captureRunEvidence(request.projectFile, latest.directory);
                    result.findings = stored.findings;
                }
            }
            if (request.action === 'submit' && !result.success && !launched) {
                const message =
                    result.findings[0]?.message ??
                    (typeof (result as unknown as { error?: unknown }).error === 'string'
                        ? (result as unknown as { error: string }).error
                        : 'The remote submission failed before a job was launched.');
                result.findings = finishSubmitFailure(
                    result.findings.length > 0 ? result.findings : [{ severity: 'error', code: 'openfoam.remote-job', message }]
                );
            }
            return { ...result, runId: path.basename(run.directory) };
        } catch (error) {
            const findings: FfnFinding[] = [{ severity: 'error', code: 'openfoam.remote-job', message: String(error) }];
            if (request.action === 'submit' && run !== undefined && !launched) {
                try {
                    return {
                        success: false,
                        runId: path.basename(run.directory),
                        findings: finishSubmitFailure(findings)
                    };
                } catch {
                    // Fall through to the unstructured failure below.
                }
            }
            return {
                success: false,
                runId: run && path.basename(run.directory),
                findings
            };
        }
    }

    async customCase(request: OpenFOAMCaseOperation): Promise<OpenFOAMCaseOperationResult> {
        const isProbe = request.operation === 'customEnvironment' || request.operation === 'fieldEnvironment';
        let runtime: OpenFOAMCaseOperationResult['runtime'] = isProbe
            ? { pythonCommand: request.pythonCommand, bashrc: request.operation === 'customEnvironment' ? request.bashrc : undefined }
            : undefined;
        try {
            if (
                ![
                    'customEnvironment',
                    'fieldEnvironment',
                    'buildCustomCase',
                    'inspectGmsh',
                    'inspectMesh',
                    'previewHeating',
                    'inspectExternal',
                    'casePatches',
                    'exportRunPatchSurface',
                    'sampleCase',
                    'sampleInterface',
                    'prepareFestim',
                    'measureThermalBenchmark',
                    'measureHeatBudget'
                ].includes(request.operation)
            ) {
                throw new Error('Choose a supported OpenFOAM case operation.');
            }
            const script = this.resolveScript();
            const python = request.pythonCommand ?? (await this.nukeCoreService.getPythonCommand());
            if (runtime) {
                runtime = { ...runtime, pythonCommand: python };
            }
            if (!script || !python) {
                throw new Error('Select a Python environment to work with OpenFOAM cases.');
            }
            const usesTools = ['customEnvironment', 'buildCustomCase', 'inspectGmsh'].includes(request.operation);
            const bashrc = usesTools ? request.bashrc : undefined;
            const bashrcError = usesTools ? this.bashrcError(request) : undefined;
            if (bashrcError !== undefined) {
                throw new Error(bashrcError);
            }
            const payload: Record<string, unknown> = { operation: request.operation };
            if (request.operation === 'previewHeating') {
                if (request.meshArtifact) {
                    if (!request.projectFile?.endsWith('.nuke-openfoam')) {
                        throw new Error('Save and build the Gmsh case before previewing heating.');
                    }
                    const file = fs.realpathSync(request.meshArtifact);
                    const projectFile = fs.realpathSync(request.projectFile);
                    const previews = projectFile.slice(0, -'.nuke-openfoam'.length) + '.builds';
                    if (
                        path.basename(file) !== 'mesh.vtk' ||
                        path.dirname(path.dirname(file)) !== previews ||
                        !fs.lstatSync(file).isFile() ||
                        !fs.lstatSync(previews).isDirectory()
                    ) {
                        throw new Error('Select the checked mesh exported by this project.');
                    }
                    payload.meshArtifact = file;
                }
                Object.assign(payload, {
                    statepoint: request.statepoint,
                    tallyId: request.tallyId,
                    score: request.score,
                    sourceRate: request.sourceRate,
                    size: request.size,
                    cells: request.cells
                });
            } else if (request.operation === 'customEnvironment') {
                if (request.gmshSource) {
                    const base = request.projectFile ? path.dirname(request.projectFile) : undefined;
                    if (path.isAbsolute(request.gmshSource) || base) {
                        payload.gmshSource = base ? path.resolve(base, request.gmshSource) : request.gmshSource;
                        payload.gmshUnits = request.gmshUnits ?? 'm';
                        payload.regionalGmsh = request.regionalGmsh === true;
                    }
                }
                payload.mappedTetrahedra = request.mappedTetrahedra === true;
            } else if (!isProbe) {
                if (!request.projectFile?.endsWith('.nuke-openfoam')) {
                    throw new Error('Save the OpenFOAM project first.');
                }
                const projectFile = fs.realpathSync(request.projectFile);
                payload.projectFile = projectFile;
                if (request.operation === 'inspectMesh') {
                    if (request.meshArtifact !== undefined) {
                        const file = fs.realpathSync(request.meshArtifact);
                        if (!ownsOpenFOAMRegionalMeshArtifact(projectFile, file)) {
                            throw new Error('Select the checked mesh exported by this project.');
                        }
                        payload.meshArtifact = file;
                    }
                    if (request.selection !== undefined) {
                        payload.selection = request.selection;
                    }
                } else if (request.operation !== 'buildCustomCase' && request.operation !== 'inspectGmsh') {
                    const run =
                        request.runId && request.runId !== 'external'
                            ? (await this.listSavedRuns(projectFile)).runs.find((entry) => entry.id === request.runId)
                            : undefined;
                    if (request.runId && request.runId !== 'external' && (run?.status !== 'succeeded' || !run.caseDirectory)) {
                        throw new Error('Select a completed saved run first.');
                    }
                    payload.caseDirectory = run?.caseDirectory ?? this.externalCaseSource(projectFile);
                    payload.fieldOutputDirectory = run?.caseDirectory
                        ? path.join(path.dirname(run.caseDirectory), 'fields')
                        : projectFile.slice(0, -'.nuke-openfoam'.length) + '.fields';
                    if (request.operation === 'exportRunPatchSurface') {
                        if (
                            !run?.caseDirectory ||
                            !request.patch ||
                            !request.timeId ||
                            !/^[a-zA-Z][\w.-]*$/.test(request.patch) ||
                            !/^[a-zA-Z][\w.-]*$/.test(request.region ?? 'default')
                        ) {
                            throw new Error('Choose an owned saved patch and written time.');
                        }
                        payload.patch = request.patch;
                        payload.processes = run.processes;
                    }
                    payload.region = request.operation === 'measureHeatBudget' ? request.region : (request.region ?? 'default');
                    payload.timeId = request.timeId;
                    if (request.operation === 'measureThermalBenchmark' || request.operation === 'measureHeatBudget') {
                        payload.fromTimeId = request.fromTimeId;
                        payload.toTimeId = request.toTimeId;
                    }
                    if (request.operation === 'measureHeatBudget') {
                        payload.includeHeatSeries = request.includeHeatSeries === true;
                        payload.maxIntegrationStepS = request.maxIntegrationStepS;
                        payload.integrationCadenceBasis = request.integrationCadenceBasis;
                    }
                    payload.inlet = request.inlet;
                    payload.outlet = request.outlet;
                    if (request.operation === 'prepareFestim' && run?.caseDirectory) {
                        const state = JSON.parse(fs.readFileSync(run.snapshotFile, 'utf8')).state as OpenFOAMProjectState;
                        const heating = isCustomProject(state) && state.kind === 'custom' ? state.heating : undefined;
                        payload.producer = {
                            project: path.basename(projectFile),
                            runId: run.id,
                            timeId: request.timeId,
                            ...(heating
                                ? {
                                      heating: {
                                          statepoint: path.basename(heating.statepoint),
                                          tallyId: heating.tallyId,
                                          score: heating.score,
                                          sourceRate: heating.sourceRate
                                      }
                                  }
                                : {})
                        };
                    }
                    if ((request.operation === 'sampleCase' || request.operation === 'measureHeatBudget') && run?.templateId === 'custom') {
                        const state = JSON.parse(fs.readFileSync(run.snapshotFile, 'utf8')).state as OpenFOAMProjectState;
                        if (!isCustomProject(state) || state.kind !== 'custom') {
                            throw new Error('The saved run is missing its custom input snapshot.');
                        }
                        if (request.operation === 'measureHeatBudget') {
                            payload.referenceTemperature = state.thermal?.inletTemperature;
                        } else if (state.solver === 'buoyantPimpleFoam' && state.thermal) {
                            const watts = state.heating?.watts;
                            payload.thermalBalance = {
                                ...state.thermal,
                                heatedWalls:
                                    Array.isArray(state.patches) && state.patches.some((patch) => patch?.role === 'wall' && patch.thermal),
                                mappedPower:
                                    state.heating?.target !== 'tetrahedral' && Array.isArray(watts)
                                        ? watts.reduce((sum, value) => sum + value, 0)
                                        : undefined,
                                needsNativeHeating: state.heating?.target === 'tetrahedral'
                            };
                        }
                    }
                }
            }
            const result = await this.runRequestFile<OpenFOAMCaseOperationResult>(
                python,
                buildFfnArgs(script, '<request-file>'),
                payload,
                os.tmpdir(),
                'custom-case',
                bashrc
            );
            if (request.operation === 'exportRunPatchSurface' && result.artifact) {
                const folder = String(payload.fieldOutputDirectory);
                if (
                    path.dirname(result.artifact) !== folder ||
                    !/^patch-[0-9a-f]{20}\.vtk$/.test(path.basename(result.artifact)) ||
                    !fs.lstatSync(folder).isDirectory() ||
                    !fs.lstatSync(result.artifact).isFile()
                ) {
                    throw new Error('The patch export did not return an owned surface artifact.');
                }
            }
            if (result.boundaryArtifact && !this.ownsBoundaryPreview(payload.projectFile, result.boundaryArtifact)) {
                result.boundaryArtifact = undefined;
                result.boundaryWarning = 'The boundary reader did not return a project-owned surface preview.';
            }
            if (result.meshArtifact && !ownsOpenFOAMRegionalMeshArtifact(payload.projectFile, result.meshArtifact)) {
                result.meshArtifact = undefined;
                result.meshInspection = undefined;
                result.inspectionWarning = 'The mesh inspector did not return a project-owned mesh artifact.';
            }
            if (result.meshInspection) {
                const artifact = result.meshInspection.artifact;
                const declaredBytes = result.meshInspection.artifactBytes ?? 0;
                const regions = Array.isArray(result.meshInspection.regions) ? result.meshInspection.regions : [];
                const regionArtifacts = regions.map((region) => region.artifact).filter((entry): entry is string => entry !== undefined);
                const allowed = new Set([artifact, ...regionArtifacts].filter((entry): entry is string => entry !== undefined));
                const foreignRegion = regions.some(
                    (region) =>
                        (region.artifact !== undefined &&
                            (!ownsOpenFOAMRegionalMeshArtifact(payload.projectFile, region.artifact) ||
                                (region.artifactBytes ?? 0) > OPENFOAM_MESH_ARTIFACT_MAX_BYTES)) ||
                        (region.artifact !== undefined &&
                            region.logFile !== undefined &&
                            (path.dirname(region.logFile) !== path.dirname(region.artifact) ||
                                !path.basename(region.logFile).startsWith('log.checkMesh')))
                );
                if (
                    (artifact !== undefined && !ownsOpenFOAMRegionalMeshArtifact(payload.projectFile, artifact)) ||
                    declaredBytes > OPENFOAM_MESH_ARTIFACT_MAX_BYTES ||
                    (result.meshArtifact !== undefined && !allowed.has(result.meshArtifact)) ||
                    foreignRegion
                ) {
                    result.meshInspection = undefined;
                    result.inspectionWarning = 'The mesh inspector did not return a project-owned mesh artifact.';
                }
            }
            return runtime ? { ...result, runtime: { ...runtime, ...result.runtime } } : result;
        } catch (error) {
            return {
                success: false,
                runtime,
                findings: [{ severity: 'error', code: 'openfoam.custom-case-failed', message: String(error) }]
            };
        }
    }

    private ownsBoundaryPreview(projectFile: unknown, artifact: string): boolean {
        if (typeof projectFile !== 'string' || typeof artifact !== 'string' || path.basename(artifact) !== 'boundaries.vtk') {
            return false;
        }
        const root = projectFile.slice(0, -'.nuke-openfoam'.length) + '.builds';
        const folder = path.dirname(artifact);
        if (path.dirname(folder) !== root) {
            return false;
        }
        try {
            return fs.lstatSync(root).isDirectory() && fs.lstatSync(folder).isDirectory() && fs.lstatSync(artifact).isFile();
        } catch {
            return false;
        }
    }

    async listRunFields(request: FfnSavedRunRequest): Promise<FfnRunFieldsResult> {
        try {
            const { result } = await this.runSavedFieldOperation<FfnRunFieldsResult>(request, 'listRunFields');
            return {
                success: result.success === true,
                regions: Array.isArray(result.regions) ? result.regions : [],
                timeUnit: result.timeUnit === 'h' ? 'h' : 's',
                findings: toFindings(result.findings)
            };
        } catch (error) {
            return {
                success: false,
                regions: [],
                findings: [{ code: 'openfoam.field-inventory-failed', severity: 'error', message: String(error) }]
            };
        }
    }

    async exportRunField(request: FfnRunFieldRequest): Promise<FfnRunFieldResult> {
        const { region, timeId, name } = request;
        return this.exportSavedVtk(request, 'exportRunField', { region, timeId, name });
    }

    async exportRunFrame(request: FfnRunFrameRequest): Promise<FfnRunFieldResult> {
        const { regions, timeId, name, components, dimensions } = request;
        return this.exportSavedVtk(request, 'exportRunFrame', { regions, timeId, name, components, dimensions });
    }

    async exportRunDerivedView(request: FfnDerivedViewRequest): Promise<FfnDerivedViewResult> {
        const failed = (message: string): FfnDerivedViewResult => ({
            success: false,
            findings: [{ code: 'openfoam.derived-view-failed', severity: 'error', message }]
        });
        try {
            if (!request || typeof request !== 'object') {
                return failed('Select a saved attempt and a derived-view kind.');
            }
            const { kind, region, timeId, source, isoValue, seedPatch, seedCount, stepLength, maxSteps, maxLength } = request;
            if (
                (kind !== 'temperature-isosurface' && kind !== 'velocity-streamlines') ||
                typeof region !== 'string' ||
                !SAMPLE_IDENTIFIER.test(region) ||
                typeof timeId !== 'string' ||
                timeId.length === 0 ||
                timeId.length > 64 ||
                !isRecord(source) ||
                typeof source.name !== 'string' ||
                !SAMPLE_IDENTIFIER.test(source.name) ||
                source.association !== 'cell' ||
                (source.components !== 1 && source.components !== 3) ||
                !Array.isArray(source.dimensions) ||
                source.dimensions.length !== 7 ||
                !source.dimensions.every(Number.isSafeInteger) ||
                typeof source.unit !== 'string' ||
                source.unit.length === 0 ||
                source.unit.length > 64
            ) {
                return failed('Select a listed region, exact write, and derived-view field.');
            }
            if (kind === 'temperature-isosurface') {
                if (isoValue !== undefined && !finiteNumber(isoValue)) {
                    return failed('Enter a finite isosurface value.');
                }
            } else if (
                typeof seedPatch !== 'string' ||
                !SAMPLE_IDENTIFIER.test(seedPatch) ||
                (seedCount !== undefined && (!Number.isSafeInteger(seedCount) || seedCount < 1 || seedCount > 64)) ||
                (stepLength !== undefined && !(finiteNumber(stepLength) && stepLength > 0)) ||
                (maxSteps !== undefined && (!Number.isSafeInteger(maxSteps) || maxSteps < 2 || maxSteps > 2000)) ||
                (maxLength !== undefined && !(finiteNumber(maxLength) && maxLength > 0))
            ) {
                return failed('Choose a named inlet patch and between 1 and 64 seeds.');
            }
            const { result, outputDirectory } = await this.runSavedFieldOperation<unknown>(request, 'exportRunDerivedView', {
                kind,
                region,
                timeId,
                source,
                ...(isoValue !== undefined ? { isoValue } : {}),
                ...(seedPatch !== undefined ? { seedPatch } : {}),
                ...(seedCount !== undefined ? { seedCount } : {}),
                ...(stepLength !== undefined ? { stepLength } : {}),
                ...(maxSteps !== undefined ? { maxSteps } : {}),
                ...(maxLength !== undefined ? { maxLength } : {})
            });
            return this.normalizeDerivedViewResult(result, outputDirectory, request);
        } catch (error) {
            return failed(error instanceof Error ? error.message : String(error));
        }
    }

    /** Reject geometry outside the attempt-owned derived directory and its budgets. */
    private normalizeDerivedViewResult(result: unknown, outputDirectory: string, request: FfnDerivedViewRequest): FfnDerivedViewResult {
        const record = isRecord(result) ? result : {};
        const findings = toFindings(record.findings);
        if (record.success !== true) {
            return { success: false, findings };
        }
        const cacheKey = record.cacheKey;
        const sourceFingerprint = record.sourceFingerprint;
        const algorithmVersion = record.algorithmVersion;
        if (
            typeof cacheKey !== 'string' ||
            cacheKey.length === 0 ||
            cacheKey.length > 256 ||
            /[\u0000-\u001f\u007f]/.test(cacheKey) ||
            typeof sourceFingerprint !== 'string' ||
            !/^[0-9a-f]{8,64}$/.test(sourceFingerprint) ||
            typeof algorithmVersion !== 'string' ||
            algorithmVersion.length === 0 ||
            algorithmVersion.length > 32
        ) {
            throw new Error('The derived reader returned an invalid cache identity.');
        }
        const bounds = finiteBounds(record.bounds);
        const arrays = boundedStringArray(record.arrays, 8);
        const units =
            isRecord(record.units) && typeof record.units.field === 'string' && typeof record.units.derived === 'string'
                ? { field: record.units.field.slice(0, 64), derived: record.units.derived.slice(0, 64) }
                : undefined;
        const fieldRange = finiteRange(record.fieldRange);
        if (!bounds || !arrays || !units) {
            throw new Error('The derived reader returned incomplete geometry metadata.');
        }
        const base: FfnDerivedViewResult = {
            success: true,
            findings,
            kind: request.kind,
            algorithmVersion,
            arrays,
            units,
            sourceFingerprint,
            cacheKey,
            bounds,
            ...(fieldRange ? { fieldRange } : {})
        };
        if (record.artifact === undefined) {
            if (request.kind !== 'temperature-isosurface' || request.isoValue !== undefined || !fieldRange) {
                throw new Error('The derived reader returned no artifact for a geometry request.');
            }
            return { ...base, format: 'vtp' };
        }
        const artifact = record.artifact;
        if (
            typeof artifact !== 'string' ||
            path.dirname(artifact) !== outputDirectory ||
            path.extname(artifact) !== '.vtp' ||
            !fs.lstatSync(outputDirectory).isDirectory()
        ) {
            throw new Error('The derived reader returned an artifact outside the saved run derived directory.');
        }
        const stat = fs.lstatSync(artifact);
        if (!stat.isFile() || stat.size <= 0 || stat.size > 64 * 1024 * 1024) {
            throw new Error('The derived artifact is missing or outside the 64 MiB preview budget.');
        }
        const fd = fs.openSync(artifact, 'r');
        try {
            const head = Buffer.alloc(512);
            const read = fs.readSync(fd, head, 0, head.length, 0);
            if (!/<VTKFile[^>]*type="PolyData"/.test(head.subarray(0, read).toString('utf8'))) {
                throw new Error('The derived artifact is not a PolyData VTP file.');
            }
        } finally {
            fs.closeSync(fd);
        }
        const pointCount = safeCount(record.pointCount) ? record.pointCount : undefined;
        const cellCount = safeCount(record.cellCount) ? record.cellCount : undefined;
        if (pointCount === undefined || cellCount === undefined || pointCount > 250_000 || cellCount > 250_000) {
            throw new Error('The derived artifact exceeds the preview geometry budget.');
        }
        const isoValue = finiteNumber(record.isoValue);
        const rawMaxSpeed = finiteNumber(record.maxSpeed);
        const maxSpeed = rawMaxSpeed !== undefined && rawMaxSpeed >= 0 ? rawMaxSpeed : undefined;
        const speedRange = finiteRange(record.speedRange);
        const seeds = request.kind === 'velocity-streamlines' ? normalizeDerivedSeeds(record.seeds) : undefined;
        const integration = request.kind === 'velocity-streamlines' ? normalizeDerivedIntegration(record.integration) : undefined;
        if (request.kind === 'temperature-isosurface' && (isoValue === undefined || !fieldRange)) {
            throw new Error('The isosurface result is missing its value or field range.');
        }
        if (request.kind === 'velocity-streamlines' && (!seeds || !integration || maxSpeed === undefined || !speedRange)) {
            throw new Error('The streamline result is missing its seed, integration, or speed summary.');
        }
        return {
            ...base,
            format: 'vtp',
            artifact,
            artifactBytes: stat.size,
            pointCount,
            cellCount,
            ...(isoValue !== undefined ? { isoValue } : {}),
            ...(record.interpolation === 'cell-to-point-average' ? { interpolation: 'cell-to-point-average' as const } : {}),
            ...(record.contour === 'marching-cubes' ? { contour: 'marching-cubes' as const } : {}),
            ...(maxSpeed !== undefined ? { maxSpeed } : {}),
            ...(speedRange ? { speedRange } : {}),
            ...(seeds ? { seeds } : {}),
            ...(integration ? { integration } : {}),
            ...(isRecord(record.terminations) ? { terminations: boundedCountRecord(record.terminations) } : {}),
            ...(typeof record.truncated === 'boolean' ? { truncated: record.truncated } : {})
        };
    }

    async sampleRun(request: FfnRunSampleRequest): Promise<FfnRunSampleResult> {
        const failed = (message: string): FfnRunSampleResult => ({
            success: false,
            rows: [],
            findings: [{ severity: 'error', code: 'openfoam.sampling-failed', message }]
        });
        try {
            const { sample, mode, timeId } = request;
            if (
                !isOpenFOAMSample(sample) ||
                !['history', 'preview', 'section'].includes(mode) ||
                ((mode !== 'history' || timeId !== undefined) && (typeof timeId !== 'string' || timeId.length > 64))
            ) {
                return failed('Select a valid point or plane and an exact written time for a preview.');
            }
            const { result, outputDirectory } = await this.runSavedFieldOperation<FfnRunSampleResult>(request, 'sampleRun', {
                sample,
                mode,
                timeId
            });
            if (!result.success) {
                return { success: false, rows: [], findings: toFindings(result.findings) };
            }
            const owned = (file: unknown, ext: 'vtk' | 'csv'): file is string =>
                typeof file === 'string' &&
                path.dirname(file) === outputDirectory &&
                new RegExp(`^sample-[0-9a-f]{24}\\.${ext}$`).test(path.basename(file)) &&
                fs.lstatSync(outputDirectory).isDirectory() &&
                fs.lstatSync(file).isFile();
            if ((mode !== 'history' && !owned(result.artifact, 'vtk')) || (mode !== 'preview' && !owned(result.csv, 'csv'))) {
                return failed('The sampler did not return an export owned by this saved attempt.');
            }
            const measurements = mode === 'history' ? undefined : toFfnSampleMeasurements(result.measurements);
            return {
                success: true,
                rows: Array.isArray(result.rows) ? result.rows.slice(0, 200) : [],
                findings: toFindings(result.findings),
                timeUnit: result.timeUnit === 'h' ? 'h' : 's',
                artifact: mode === 'history' ? undefined : result.artifact,
                csv: mode === 'preview' ? undefined : result.csv,
                cellCount: finiteNumber(result.cellCount),
                ...(measurements ? { measurements } : {})
            };
        } catch (error) {
            return failed(error instanceof Error ? error.message : String(error));
        }
    }

    async profileRun(request: FfnRunLineRequest): Promise<FfnRunLineResult> {
        const failed = (message: string): FfnRunLineResult => ({
            success: false,
            findings: [{ severity: 'error', code: 'openfoam.sampling-failed', message }],
            timeUnit: 's',
            timeId: typeof request?.timeId === 'string' ? request.timeId : '',
            time: 0,
            unit: '',
            rows: []
        });
        try {
            if (!request || typeof request !== 'object') {
                return failed('Select a saved run and a line definition.');
            }
            const { region, timeId, name, components, dimensions, start, end } = request;
            const stations = request.stations ?? 50;
            if (
                typeof region !== 'string' ||
                !SAMPLE_IDENTIFIER.test(region) ||
                typeof timeId !== 'string' ||
                timeId.length === 0 ||
                timeId.length > 64 ||
                typeof name !== 'string' ||
                !SAMPLE_IDENTIFIER.test(name) ||
                (components !== 1 && components !== 3) ||
                !Array.isArray(dimensions) ||
                dimensions.length !== 7 ||
                !dimensions.every(Number.isSafeInteger)
            ) {
                return failed('Select a saved cell field and an exact written time for the line profile.');
            }
            if (
                !finiteVector(start) ||
                !finiteVector(end) ||
                start.length !== 3 ||
                end.length !== 3 ||
                start.some((value) => Math.abs(value) > 1e9) ||
                end.some((value) => Math.abs(value) > 1e9) ||
                (start[0] === end[0] && start[1] === end[1] && start[2] === end[2]) ||
                !Number.isInteger(stations) ||
                stations < 2 ||
                stations > 500
            ) {
                return failed('Enter distinct finite line endpoints and between 2 and 500 stations.');
            }
            const { result, outputDirectory } = await this.runSavedFieldOperation<unknown>(request, 'profileRun', {
                region,
                timeId,
                name,
                components,
                dimensions,
                start,
                end,
                stations
            });
            const normalized = toFfnLineResult(result, { ...request, stations });
            if (!normalized.success) {
                return normalized;
            }
            const csv = normalized.csv;
            if (!ownedSampleCsv(csv, outputDirectory)) {
                return failed('The sampler did not return a CSV owned by this saved attempt.');
            }
            return normalized;
        } catch (error) {
            return failed(error instanceof Error ? error.message : String(error));
        }
    }

    async measureRunPatch(request: FfnRunPatchMeasurementRequest): Promise<FfnRunPatchMeasurementResult> {
        const failed = (message: string): FfnRunPatchMeasurementResult => ({
            success: false,
            findings: [{ severity: 'error', code: 'openfoam.patch-measurement-failed', message }],
            timeUnit: 's',
            timeId: typeof request?.timeId === 'string' ? request.timeId : '',
            time: 0
        });
        try {
            if (!request || typeof request !== 'object') {
                return failed('Select a saved run and a named patch.');
            }
            const { region, patch, timeId, name } = request;
            if (
                typeof region !== 'string' ||
                !SAMPLE_IDENTIFIER.test(region) ||
                typeof patch !== 'string' ||
                !SAMPLE_IDENTIFIER.test(patch) ||
                typeof timeId !== 'string' ||
                timeId.length === 0 ||
                timeId.length > 64 ||
                typeof name !== 'string' ||
                !SAMPLE_IDENTIFIER.test(name)
            ) {
                return failed('Select a named patch, a cell field, and an exact written time.');
            }
            const { result } = await this.runSavedFieldOperation<unknown>(request, 'measureRunPatch', {
                region,
                patch,
                timeId,
                name
            });
            return toFfnPatchMeasurementResult(result, request);
        } catch (error) {
            return failed(error instanceof Error ? error.message : String(error));
        }
    }

    async measureSurfaceHistory(request: FfnSurfaceHistoryRequest): Promise<FfnSurfaceHistoryResult> {
        const failed = (message: string): FfnSurfaceHistoryResult => ({
            success: false,
            findings: [{ severity: 'error', code: 'openfoam.surface-history', message }],
            timeUnit: 's',
            rows: [],
            unit: ''
        });
        try {
            const surface = request?.surface;
            const valid =
                surface?.kind === 'plane'
                    ? isOpenFOAMSample(surface)
                    : surface?.kind === 'patch' &&
                      typeof surface.patch === 'string' &&
                      SAMPLE_IDENTIFIER.test(surface.patch) &&
                      isOpenFOAMSample({ ...surface, kind: 'point', id: 'patch', label: 'Patch', units: 'm', position: [0, 0, 0] });
            if (!valid) {
                return failed('Choose a cut plane or named patch with a supported cell field.');
            }
            const { result, outputDirectory } = await this.runSavedFieldOperation<FfnSurfaceHistoryResult>(
                request,
                'measureSurfaceHistory',
                { surface }
            );
            const findings = toFindings(result.findings);
            if (!result.success) {
                return { ...failed('The surface history is unavailable.'), findings };
            }
            if (!ownedSampleCsv(result.csv, outputDirectory)) {
                return failed('The surface reader did not return a CSV owned by this saved attempt.');
            }
            const rows: FfnSurfaceHistoryRow[] = [];
            for (const row of Array.isArray(result.rows) ? result.rows.slice(0, 200) : []) {
                const time = finiteNumber(row.time);
                if (time === undefined || typeof row.timeId !== 'string' || !['measured', 'unavailable'].includes(row.status)) {
                    continue;
                }
                rows.push({
                    timeId: row.timeId,
                    time,
                    status: row.status,
                    detail: typeof row.detail === 'string' ? row.detail : undefined,
                    area: finiteNumber(row.area),
                    areaWeightedMean: finiteNumber(row.areaWeightedMean),
                    componentMeans: finiteNumberArray(row.componentMeans),
                    flux: finiteNumber(row.flux),
                    fluxUnit: row.fluxUnit === 'm³/s' || row.fluxUnit === 'kg/s' ? row.fluxUnit : undefined,
                    fluxMethod:
                        row.fluxMethod === 'solver-face-flux' ||
                        row.fluxMethod === 'velocity-estimate' ||
                        row.fluxMethod === 'cell-velocity'
                            ? row.fluxMethod
                            : undefined
                });
            }
            return {
                success: true,
                rows,
                findings,
                timeUnit: result.timeUnit === 'h' ? 'h' : 's',
                unit: surface.field.unit,
                csv: result.csv
            };
        } catch (error) {
            return failed(error instanceof Error ? error.message : String(error));
        }
    }

    private async exportSavedVtk(
        request: FfnSavedRunRequest,
        operation: 'exportRunField' | 'exportRunFrame',
        selection: Pick<FfnRunFieldRequest, 'region' | 'timeId' | 'name'> | Omit<FfnRunFrameRequest, keyof FfnSavedRunRequest>
    ): Promise<FfnRunFieldResult> {
        try {
            const { result, outputDirectory } = await this.runSavedFieldOperation<FfnRunFieldResult>(request, operation, selection);
            if (!result.success) {
                return { success: false, findings: toFindings(result.findings) };
            }
            const { artifact } = result;
            if (
                typeof artifact !== 'string' ||
                path.dirname(artifact) !== outputDirectory ||
                path.extname(artifact) !== '.vtk' ||
                !fs.lstatSync(outputDirectory).isDirectory() ||
                !fs.lstatSync(artifact).isFile()
            ) {
                throw new Error('The field reader returned an artifact outside the saved run field directory.');
            }
            const orderedMeshId = result.orderedMeshId;
            return {
                success: true,
                artifact,
                ...(operation === 'exportRunFrame' && typeof orderedMeshId === 'string' && /^[0-9a-f]{64}$/.test(orderedMeshId)
                    ? { orderedMeshId }
                    : {}),
                findings: toFindings(result.findings)
            };
        } catch (error) {
            return { success: false, findings: [{ code: 'openfoam.field-export-failed', severity: 'error', message: String(error) }] };
        }
    }

    async summarizeRunModel(request: FfnSavedRunRequest): Promise<FfnModelRunMetrics> {
        try {
            const { result } = await this.runSavedFieldOperation<unknown>(request, 'summarizeRunModel');
            const record = isRecord(result) ? result : {};
            const values = isRecord(record.metrics) ? record.metrics : {};
            const metrics: FfnModelRunMetrics['metrics'] = {};
            for (const id of FFN_MODEL_METRIC_IDS) {
                const value = finiteNumber(values[id]);
                if (value !== undefined) {
                    metrics[id] = value;
                }
            }
            const time = isRecord(record.time) ? record.time : {};
            return {
                success: record.success === true && Object.keys(metrics).length > 0,
                ...(typeof time.id === 'string' && (time.unit === 's' || time.unit === 'h')
                    ? { time: { id: time.id, unit: time.unit } }
                    : {}),
                metrics,
                findings: toFindings(record.findings)
            };
        } catch (error) {
            return {
                success: false,
                metrics: {},
                findings: [{ code: 'openfoam.model-metrics-failed', severity: 'error', message: String(error) }]
            };
        }
    }

    private async runSavedFieldOperation<T>(
        request: FfnSavedRunRequest,
        operation:
            | 'listRunFields'
            | 'exportRunField'
            | 'exportRunFrame'
            | 'exportRunDerivedView'
            | 'summarizeRunModel'
            | 'sampleRun'
            | 'profileRun'
            | 'measureRunPatch'
            | 'measureSurfaceHistory',
        selection?:
            | Pick<FfnRunFieldRequest, 'region' | 'timeId' | 'name'>
            | Omit<FfnRunFrameRequest, keyof FfnSavedRunRequest>
            | Omit<FfnDerivedViewRequest, keyof FfnSavedRunRequest>
            | Omit<FfnRunSampleRequest, keyof FfnSavedRunRequest>
            | Omit<FfnRunLineRequest, keyof FfnSavedRunRequest>
            | Omit<FfnRunPatchMeasurementRequest, keyof FfnSavedRunRequest>
            | Omit<FfnSurfaceHistoryRequest, keyof FfnSavedRunRequest>
    ): Promise<{ result: T; outputDirectory: string }> {
        const external = request.runId === 'external';
        if (
            external &&
            (operation === 'exportRunFrame' ||
                operation === 'exportRunDerivedView' ||
                operation === 'sampleRun' ||
                operation === 'profileRun' ||
                operation === 'measureSurfaceHistory')
        ) {
            throw new Error('Select an owned saved attempt.');
        }
        const run = external ? undefined : (await this.listSavedRuns(request.projectFile)).runs.find((entry) => entry.id === request.runId);
        if (
            !external &&
            !hasStoppedCustomCase(run) &&
            (run?.status !== 'succeeded' ||
                !run.caseDirectory ||
                !['2d-fftf', '3d-small-esfr', 'msr', 'htgr', 'generic-pwr', 'custom', 'slab-1d-1g'].includes(run.templateId ?? ''))
        ) {
            throw new Error('Select a saved run with readable case output.');
        }
        const caseDirectory = external ? this.externalCaseSource(request.projectFile) : run!.caseDirectory!;
        const outputDirectory = external
            ? fs.realpathSync(request.projectFile).slice(0, -'.nuke-openfoam'.length) + '.fields'
            : path.join(
                  path.dirname(caseDirectory),
                  operation === 'sampleRun' || operation === 'profileRun' || operation === 'measureSurfaceHistory'
                      ? 'samples'
                      : operation === 'exportRunFrame'
                        ? 'frames'
                        : operation === 'exportRunDerivedView'
                          ? 'derived'
                          : 'fields'
              );
        const templateId = external ? 'external' : run?.templateId;
        const script = this.resolveScript();
        const python = request.pythonCommand ?? (await this.nukeCoreService.getPythonCommand());
        if (!script || !python) {
            throw new Error('Select a Python environment to read saved OpenFOAM fields.');
        }
        const state = run ? JSON.parse(fs.readFileSync(run.snapshotFile, 'utf8')).state : undefined;
        const result = await this.runRequestFile<T>(
            python,
            buildFfnArgs(script, '<request-file>'),
            {
                operation,
                caseDirectory,
                templateId,
                ...(external ? { fieldOutputDirectory: outputDirectory } : {}),
                processes:
                    operation === 'sampleRun' ||
                    operation === 'profileRun' ||
                    operation === 'measureRunPatch' ||
                    operation === 'measureSurfaceHistory' ||
                    operation === 'exportRunDerivedView'
                        ? (run?.processes ?? state?.run?.processes)
                        : state?.run?.processes,
                ...(operation === 'sampleRun' || operation === 'profileRun' || operation === 'measureSurfaceHistory'
                    ? { runId: run?.id }
                    : {}),
                ...(operation === 'summarizeRunModel' &&
                (templateId === '2d-fftf' || templateId === '3d-small-esfr' || templateId === 'msr' || templateId === 'htgr')
                    ? { wedgeAngle: state?.mesh?.wedgeAngle, fullCorePower: state?.metadata?.templateParameters?.power }
                    : {}),
                ...selection
            },
            caseDirectory,
            'saved-field'
        );
        return { result, outputDirectory };
    }

    /** Canonical `etc/bashrc` of one registered or discovered descriptor. */
    private toolchainBashrc(descriptor: { root: string; paths: { bashrc?: unknown } }): string | undefined {
        const value = descriptor.paths.bashrc;
        if (typeof value !== 'string' || value.trim().length === 0) {
            return undefined;
        }
        return path.isAbsolute(value) ? path.resolve(value) : path.resolve(descriptor.root, value);
    }

    /** Match a resolved provider descriptor against the launch's effective source script. */
    private resolvedToolchain(
        appliedBashrc: string | undefined,
        options?: OpenFOAMToolchainResolveOptions
    ): { id: string; provenance: OpenFOAMRuntimeSelectionProvenance } | undefined {
        const resolution = this.toolchainStore.resolve(options ?? {});
        const descriptor = resolution.success ? resolution.resolution?.descriptor : undefined;
        const provenance = resolution.resolution?.provenance;
        if (descriptor === undefined || provenance === undefined) {
            return undefined;
        }
        if (appliedBashrc !== undefined && this.toolchainBashrc(descriptor) !== appliedBashrc) {
            return undefined;
        }
        const mapped: OpenFOAMRuntimeSelectionProvenance =
            provenance === 'managed' || provenance === 'project' || provenance === 'setting' ? provenance : 'request';
        return { id: descriptor.id, provenance: mapped };
    }

    /**
     * Derive the effective toolchain selection for one launch.
     *
     * The browser resolver may send an explicit selection. Otherwise the frozen
     * project pin, the provider's current pointer, then a registered source
     * script matching the effective bashrc are checked. An unregistered explicit
     * source script is still recorded as a request override; its logical id stays
     * absent rather than guessed.
     */
    private resolveRuntimeToolchain(
        request: { bashrc?: string; runtimeToolchain?: OpenFOAMRuntimeToolchain },
        state: OpenFOAMProjectState
    ): OpenFOAMRuntimeToolchain {
        const appliedBashrc = request.bashrc?.trim() ? path.resolve(request.bashrc) : undefined;
        const explicit = request.runtimeToolchain === undefined ? undefined : parseOpenFOAMRuntimeToolchain(request.runtimeToolchain);
        if (explicit !== undefined && !(explicit.state === 'ambient' && appliedBashrc !== undefined)) {
            return explicit;
        }
        const projectPin = !isCustomProject(state) || state.kind === 'custom' ? state.toolchainId?.trim() || undefined : undefined;
        if (appliedBashrc === undefined) {
            return { state: 'ambient' };
        }
        if (projectPin !== undefined) {
            const match = this.resolvedToolchain(appliedBashrc, { projectToolchainId: projectPin });
            if (match !== undefined) {
                return { state: 'applied', toolchainId: match.id, provenance: 'project' };
            }
        }
        const current = this.resolvedToolchain(appliedBashrc);
        if (current !== undefined) {
            return { state: 'applied', toolchainId: current.id, provenance: current.provenance };
        }
        const registered = this.toolchainStore
            .discover()
            .candidates.find((candidate) => candidate.registered && this.toolchainBashrc(candidate.descriptor) === appliedBashrc);
        return registered === undefined
            ? { state: 'applied', provenance: 'request' }
            : { state: 'applied', toolchainId: registered.descriptor.id, provenance: 'request' };
    }

    /**
     * Freeze runtime provenance before spawning a solver.
     *
     * This is intentionally best-effort: an attempt store that cannot write the
     * optional record must not block a validated solver launch. A later listing
     * then reads "Runtime history unavailable".
     */
    private freezeRunRuntime(request: { bashrc?: string; runtimeToolchain?: OpenFOAMRuntimeToolchain }, run: PendingFfnRun): void {
        try {
            const state = readPendingRunState(run);
            const executionMode: OpenFOAMRuntimeExecutionMode = run.record.remote?.mode ?? 'local';
            const stateProcesses = !isCustomProject(state) ? state.run?.processes : state.kind === 'custom' ? state.processes : undefined;
            const processes =
                run.record.processes ?? (Number.isInteger(stateProcesses) && (stateProcesses ?? 0) > 0 ? (stateProcesses as number) : 1);
            const solver = isCustomProject(state) ? (state.kind === 'custom' ? state.solver : undefined) : state.solver;
            const launch: OpenFOAMRuntimeLaunch = {
                ...(solver === undefined ? {} : { solver }),
                executionMode,
                processes,
                toolchain: this.resolveRuntimeToolchain(request, state)
            };
            freezeAttemptRuntime(run, launch);
        } catch {
            // Runtime provenance is optional and must never block a solver launch.
        }
    }

    private prepareRun(request: RunFfnCaseRequest): PendingFfnRun | undefined {
        if (request.saveRun !== true) {
            if (request.restart) {
                throw new Error('A continuation requires a private saved attempt.');
            }
            return undefined;
        }
        const projectFile = path.resolve(this.existingDirectory(request.workingDirectory), request.projectFile);
        const point = request.restart;
        if (point) {
            const original = listSavedRuns(projectFile, toFfnRunResult).runs.find((entry) => entry.id === point.runId);
            return prepareRestartRun(projectFile, point, original);
        }
        return prepareSavedRun(projectFile, request.processes);
    }

    /**
     * Reject a summary case directory that is not owned by this project.
     *
     * The owning project is the supplied project file or the project implied
     * by a `<stem>.runs/<runId>/case` layout; the saved-run inventory decides
     * ownership read-only. A freshly built template case owns nothing yet: it
     * sits beside its project file, which records it in
     * `state.artifacts.caseDirectory`, so that sibling record is accepted too
     * (only when no project file was supplied explicitly).
     */
    /** Whether a project file records `caseDirectory` as its built case directory. */
    protected projectRecordsCaseDirectory(candidateProject: string, resolved: string): boolean {
        try {
            const stat = fs.statSync(candidateProject);
            if (!stat.isFile() || stat.size > 16 * 1024 * 1024) {
                return false;
            }
            const parsed = JSON.parse(fs.readFileSync(candidateProject, 'utf8')) as {
                state?: { artifacts?: { caseDirectory?: unknown } };
            };
            const recorded = parsed.state?.artifacts?.caseDirectory;
            return typeof recorded === 'string' && fs.realpathSync(path.resolve(recorded)) === resolved;
        } catch {
            return false;
        }
    }

    protected unownedSummaryCaseError(caseDirectory: unknown, projectFile?: string): string | undefined {
        const reject = 'Summarize requires a case directory owned by a saved run or recorded by this project.';
        if (typeof caseDirectory !== 'string' || !caseDirectory.trim()) {
            return reject;
        }
        let resolved: string;
        try {
            resolved = fs.realpathSync(path.resolve(caseDirectory));
            if (!fs.statSync(resolved).isDirectory()) {
                return reject;
            }
        } catch {
            return reject;
        }
        const candidates: string[] = [];
        if (typeof projectFile === 'string' && projectFile.trim()) {
            candidates.push(path.resolve(projectFile));
        } else {
            const parts = resolved.split(path.sep);
            for (let index = 1; index + 2 < parts.length; index++) {
                if (parts[index].endsWith('.runs') && parts[index + 2] === 'case') {
                    const stem = parts[index].slice(0, -'.runs'.length);
                    const runsDirectoryPath = parts.slice(0, index + 1).join(path.sep) || path.sep;
                    candidates.push(path.join(path.dirname(runsDirectoryPath), `${stem}.nuke-openfoam`));
                    break;
                }
            }
        }
        for (const candidate of candidates) {
            try {
                const { runs } = listSavedRuns(candidate, toFfnRunResult);
                const owned = runs.some(
                    (run) =>
                        run.caseDirectory !== undefined &&
                        (resolved === run.caseDirectory || resolved.startsWith(run.caseDirectory + path.sep))
                );
                if (owned) {
                    return undefined;
                }
            } catch {
                // An unreadable candidate simply does not own the directory.
            }
            if (this.projectRecordsCaseDirectory(candidate, resolved)) {
                return undefined;
            }
        }
        if (typeof projectFile !== 'string' || !projectFile.trim()) {
            const siblingProject = path.join(path.dirname(resolved), `${path.basename(resolved)}.nuke-openfoam`);
            if (this.projectRecordsCaseDirectory(siblingProject, resolved)) {
                return undefined;
            }
        }
        return reject;
    }

    /** Summarize an existing case directory and solver log. */
    async summarizeResults(request: SummarizeFfnResultsRequest): Promise<SummarizeFfnResultsResult> {
        const scriptPath = this.resolveScript();
        if (!scriptPath) {
            return summaryFailure('OpenFOAM service script not found.', 'openfoam.missing-service');
        }
        const pythonCommand = request.pythonCommand ?? (await this.nukeCoreService.getPythonCommand());
        if (!pythonCommand) {
            return summaryFailure(
                'No Python interpreter configured. Set a Python environment in Settings → Nuke Utils.',
                'openfoam.missing-python'
            );
        }
        const bashrcError = this.bashrcError(request);
        if (bashrcError !== undefined) {
            return summaryFailure(bashrcError, 'openfoam.invalid-bashrc');
        }
        const ownedError = this.unownedSummaryCaseError(request.caseDirectory, request.projectFile);
        if (ownedError !== undefined) {
            return summaryFailure(ownedError, 'openfoam.unowned-case-directory');
        }
        const payload = this.buildPayload(request, 'summarizeResults');
        const raw = await this.runRequestFile<unknown>(
            pythonCommand,
            buildFfnArgs(scriptPath, '<request-file>'),
            payload,
            this.existingDirectory(),
            'summarize',
            request.bashrc
        );
        return toFfnSummaryResult(raw);
    }

    /** Preview the OpenMC statepoint to FFN nuclear-data handoff without writing. */
    async previewOpenMcNuclearData(request: FfnOpenMcHandoffRequest): Promise<FfnOpenMcPreviewResult> {
        const scriptPath = this.resolveScript();
        if (!scriptPath) {
            return openMcPreviewFailure('OpenFOAM service script not found.', 'openfoam.missing-service');
        }
        const pythonCommand = request?.pythonCommand ?? (await this.nukeCoreService.getPythonCommand());
        if (!pythonCommand) {
            return openMcPreviewFailure(
                'No Python interpreter configured. Set a Python environment in Settings → Nuke Utils.',
                'openfoam.missing-python'
            );
        }
        const bashrcError = this.bashrcError(request);
        if (bashrcError !== undefined) {
            return openMcPreviewFailure(bashrcError, 'openfoam.invalid-bashrc');
        }
        const payload = this.buildPayload(request, 'previewOpenMcNuclearData');
        const raw = await this.runRequestFile<unknown>(
            pythonCommand,
            buildFfnArgs(scriptPath, '<request-file>'),
            payload,
            this.existingDirectory(request.workingDirectory, request.modelDirectory),
            'openmc-preview',
            request.bashrc
        );
        return toFfnOpenMcPreviewResult(raw);
    }

    /** Apply the handoff and write a patched `.nuke-openfoam` copy. */
    async applyOpenMcNuclearData(request: FfnOpenMcHandoffRequest): Promise<FfnOpenMcApplyResult> {
        const scriptPath = this.resolveScript();
        if (!scriptPath) {
            return openMcApplyFailure('OpenFOAM service script not found.', 'openfoam.missing-service');
        }
        const pythonCommand = request?.pythonCommand ?? (await this.nukeCoreService.getPythonCommand());
        if (!pythonCommand) {
            return openMcApplyFailure(
                'No Python interpreter configured. Set a Python environment in Settings → Nuke Utils.',
                'openfoam.missing-python'
            );
        }
        const bashrcError = this.bashrcError(request);
        if (bashrcError !== undefined) {
            return openMcApplyFailure(bashrcError, 'openfoam.invalid-bashrc');
        }
        const payload = this.buildPayload(request, 'applyOpenMcNuclearData');
        const raw = await this.runRequestFile<unknown>(
            pythonCommand,
            buildFfnArgs(scriptPath, '<request-file>'),
            payload,
            this.existingDirectory(request.workingDirectory, request.modelDirectory),
            'openmc-apply',
            request.bashrc
        );
        return toFfnOpenMcApplyResult(raw);
    }

    /** List OpenMC cells, materials, and universes for the handoff dialog. */
    async discoverOpenMcDomains(request: DiscoverFfnOpenMcDomainsRequest): Promise<DiscoverFfnOpenMcDomainsResult> {
        const scriptPath = this.resolveScript();
        if (!scriptPath) {
            return openMcDiscoveryFailure('OpenFOAM service script not found.', 'openfoam.missing-service');
        }
        const pythonCommand = request?.pythonCommand ?? (await this.nukeCoreService.getPythonCommand());
        if (!pythonCommand) {
            return openMcDiscoveryFailure(
                'No Python interpreter configured. Set a Python environment in Settings → Nuke Utils.',
                'openfoam.missing-python'
            );
        }
        const bashrcError = this.bashrcError(request);
        if (bashrcError !== undefined) {
            return openMcDiscoveryFailure(bashrcError, 'openfoam.invalid-bashrc');
        }
        const payload = this.buildPayload(request, 'discoverOpenMcDomains');
        const raw = await this.runRequestFile<unknown>(
            pythonCommand,
            buildFfnArgs(scriptPath, '<request-file>'),
            payload,
            this.existingDirectory(request.workingDirectory, request.modelDirectory),
            'openmc-domains',
            request.bashrc
        );
        return toFfnOpenMcDomainsResult(raw);
    }

    /** Start a streaming run and return a job id for polling and cancellation. */
    async runCaseStream(request: RunFfnCaseRequest): Promise<RunFfnStreamStartResult> {
        return this.startRunStream(request);
    }

    protected async startRunStream(
        request: RunFfnCaseRequest,
        prepare?: (jobId: string) => PendingFfnRun
    ): Promise<RunFfnStreamStartResult> {
        const scriptPath = this.resolveScript();
        if (!scriptPath) {
            return streamStartFailure('OpenFOAM service script not found.', 'openfoam.missing-service');
        }
        const pythonCommand = request?.pythonCommand ?? (await this.nukeCoreService.getPythonCommand());
        if (!pythonCommand) {
            return streamStartFailure(
                'No Python interpreter configured. Set a Python environment in Settings → Nuke Utils.',
                'openfoam.missing-python'
            );
        }
        const bashrcError = this.bashrcError(request);
        if (bashrcError !== undefined) {
            return streamStartFailure(bashrcError, 'openfoam.invalid-bashrc');
        }
        const pythonError = validatePythonCommand(pythonCommand);
        if (pythonError !== undefined) {
            return streamStartFailure(pythonError, 'openfoam.invalid-python');
        }
        const timeoutSeconds = resolveRunTimeoutSeconds(request.timeoutSeconds);

        const jobId = `openfoam-stream-${Date.now()}-${OpenFOAMBackendServiceImpl.jobCounter++}`;
        const { spawn } = await import('child_process');
        let savedRun: PendingFfnRun | undefined;
        let requestPath: string | undefined;
        try {
            const projectFile =
                request.saveRun || prepare
                    ? fs.realpathSync(path.resolve(this.existingDirectory(request.workingDirectory), request.projectFile))
                    : undefined;
            const active = projectFile ? this.projectStream(projectFile) : undefined;
            if (active) {
                return streamStartFailure(
                    'A solver is already running for this project. Reopen Run to monitor it.',
                    'openfoam.active-stream'
                );
            }
            savedRun = prepare === undefined ? this.prepareRun(request) : prepare(jobId);
            if (savedRun !== undefined) {
                this.freezeRunRuntime(request, savedRun);
            }
            const payload = this.buildPayload({ ...request, projectFile: savedRun?.snapshotFile ?? request.projectFile }, 'runCaseStream');
            requestPath = this.writeRequestFile(payload, 'run-stream');
            const invocation = buildShellInvocation(pythonCommand, buildFfnStreamArgs(scriptPath, requestPath), request.bashrc);
            if (invocation === undefined) {
                throw new Error('The OpenFOAM source script became unavailable.');
            }
            const child = spawn(invocation.command, invocation.args, {
                cwd: this.existingDirectory(request.workingDirectory),
                env: this.buildPythonEnvironment(pythonCommand),
                stdio: ['ignore', 'pipe', 'pipe'],
                detached: process.platform !== 'win32'
            });
            const job: RunningStreamJob = {
                id: jobId,
                projectFile,
                child,
                requestPath,
                timeoutSeconds,
                savedRun,
                collector: new FfnStreamCollector(),
                status: 'running',
                cancelled: false,
                timedOut: false,
                stdoutLineBuffer: '',
                stderrTail: ''
            };
            this.streamingJobs.set(jobId, job);
            this.attachStreamHandlers(job);
            job.timer = setTimeout(() => {
                job.timedOut = true;
                this.killStreamJob(job);
            }, timeoutSeconds * 1000);
            job.timer.unref?.();
            this.pruneStreamJobs();
            return { success: true, jobId, events: [], findings: [] };
        } catch (error) {
            if (requestPath !== undefined) {
                this.removeRequestFile(requestPath);
            }
            const message = error instanceof Error ? error.message : String(error);
            if (savedRun !== undefined) {
                finishSavedRun(savedRun, runFailure(message, 'openfoam.stream-start-failed'));
            }
            return streamStartFailure(`Failed to start OpenFOAM stream: ${message}`, 'openfoam.stream-start-failed');
        }
    }

    /** Return bounded events after a cursor for one streaming job. */
    async runCaseStreamEvents(request: RunFfnStreamEventsRequest): Promise<RunFfnStreamEventsResult> {
        const jobId = typeof request?.jobId === 'string' ? request.jobId : '';
        const job = this.streamingJobs.get(jobId);
        if (!job) {
            return streamEventsFailure(jobId, `Unknown OpenFOAM run job: ${jobId || '(missing id)'}.`, 'openfoam.unknown-job');
        }
        const after = finiteNumber(request?.after) ?? 0;
        const pending = job.collector.after(after);
        const events = pending.slice(0, MAX_STREAM_EVENTS_PER_POLL);
        const nextSequence = events.length > 0 ? (events[events.length - 1].sequence ?? after) : after;
        const result = job.result ?? job.collector.result;
        return {
            success: true,
            jobId,
            status: job.finishedAt === undefined ? 'running' : job.status,
            events,
            nextSequence,
            ...(pending.length > events.length ? { hasMore: true } : {}),
            ...(result === undefined ? {} : { result }),
            ...(job.error === undefined ? {} : { error: job.error }),
            findings: []
        };
    }

    /** Cancel one streaming job and kill its process group. */
    async cancelRun(request: string | CancelFfnRunRequest): Promise<CancelFfnRunResult> {
        const jobId = typeof request === 'string' ? request : typeof request?.jobId === 'string' ? request.jobId : '';
        const job = this.streamingJobs.get(jobId);
        if (!job) {
            return cancelRunFailure(jobId, `Unknown OpenFOAM run job: ${jobId || '(missing id)'}.`, 'openfoam.unknown-job');
        }
        if (job.status !== 'running') {
            return {
                success: true,
                jobId,
                found: true,
                cancelled: false,
                status: job.status,
                findings: []
            };
        }
        job.cancelled = true;
        job.status = 'cancelled';
        this.killStreamJob(job);
        return {
            success: true,
            jobId,
            found: true,
            cancelled: true,
            status: 'cancelled',
            findings: []
        };
    }

    /** BackendApplicationContribution hook: kill jobs still running on shutdown. */
    onStop(): void {
        for (const job of this.runningJobs.values()) {
            job.cancelled = true;
            this.killJob(job);
        }
        this.runningJobs.clear();
        for (const job of this.streamingJobs.values()) {
            job.cancelled = true;
            if (job.timer) {
                clearTimeout(job.timer);
            }
            this.removeRequestFile(job.requestPath);
            this.killStreamJob(job);
        }
        this.streamingJobs.clear();
    }

    /** Wire child-process output to the bounded event collector. */
    private attachStreamHandlers(job: RunningStreamJob): void {
        job.child.stdout?.on('data', (data: Buffer) => {
            job.stdoutLineBuffer += data.toString();
            let newline = job.stdoutLineBuffer.indexOf('\n');
            while (newline >= 0) {
                const line = job.stdoutLineBuffer.slice(0, newline);
                job.stdoutLineBuffer = job.stdoutLineBuffer.slice(newline + 1);
                this.consumeStreamLine(job, line);
                newline = job.stdoutLineBuffer.indexOf('\n');
            }
            if (job.stdoutLineBuffer.length > MAX_CAPTURED_OUTPUT_CHARS) {
                job.stdoutLineBuffer = job.stdoutLineBuffer.slice(-MAX_STREAM_LOG_CHARS);
            }
        });
        job.child.stderr?.on('data', (data: Buffer) => {
            job.stderrTail = appendOutputTail(job.stderrTail, data.toString());
        });
        job.child.on('error', (error) => {
            if (job.status === 'running') {
                this.pushStreamTerminal(job, 'error', `Failed to start OpenFOAM stream: ${error.message}`, 'openfoam.stream-start-failed');
            }
            this.finishStreamJob(job, undefined);
        });
        job.child.on('close', (code) => this.finishStreamJob(job, code));
    }

    /** Parse one streamed stdout line into the job collector. */
    private consumeStreamLine(job: RunningStreamJob, line: string): void {
        const parsed = parseFfnStreamLine(line);
        if (parsed === undefined) {
            if (line.trim().length > 0) {
                job.collector.push({ type: 'log', line });
            }
            return;
        }
        if ((job.cancelled || job.timedOut) && (parsed.type === 'done' || parsed.type === 'error')) {
            return;
        }
        const event = job.collector.push(parsed);
        if (event === undefined) {
            return;
        }
        if (event.type === 'done') {
            job.status = job.cancelled ? 'cancelled' : 'done';
            const result = event.result ?? runFailure('Streamed run finished without a result.', 'openfoam.stream-result');
            event.result = result;
            job.result = result;
        } else if (event.type === 'error') {
            job.status = 'error';
            const result = event.result ?? runFailure(event.message ?? 'The streamed run failed.', 'openfoam.run-failed');
            event.result = result;
            job.error = event.message ?? result.error ?? 'The streamed run failed.';
            job.result = result;
        }
    }

    /** Push one synthesized terminal event. */
    private pushStreamTerminal(job: RunningStreamJob, type: 'done' | 'error', message: string, code: string): void {
        if (job.collector.finished) {
            return;
        }
        const result = runFailure(message, code);
        job.result = result;
        job.error = type === 'error' ? message : undefined;
        job.collector.push({ type, message, result });
    }

    /** Finalize a streaming job and keep it available for polling. */
    private finishStreamJob(job: RunningStreamJob, code: number | null | undefined): void {
        if (job.finishedAt !== undefined) {
            return;
        }
        if (job.timer) {
            clearTimeout(job.timer);
        }
        this.removeRequestFile(job.requestPath);
        if (job.stdoutLineBuffer.trim().length > 0) {
            this.consumeStreamLine(job, job.stdoutLineBuffer);
            job.stdoutLineBuffer = '';
        }
        if (job.cancelled) {
            job.status = 'cancelled';
            this.pushStreamTerminal(job, 'error', 'Job cancelled.', 'openfoam.run-cancelled');
        } else if (job.status === 'running') {
            if (job.timedOut) {
                job.status = 'error';
                this.pushStreamTerminal(
                    job,
                    'error',
                    `OpenFOAM run timed out after ${job.timeoutSeconds} seconds.`,
                    'openfoam.run-timeout'
                );
            } else if (code === OPENFOAM_SOURCE_FAILURE_EXIT_CODE && job.stderrTail.includes(OPENFOAM_SOURCE_FAILURE_MARKER)) {
                job.status = 'error';
                this.pushStreamTerminal(job, 'error', OPENFOAM_SOURCE_FAILURE_MESSAGE, 'openfoam.source-script-failed');
            } else if (code === 0) {
                job.status = 'error';
                this.pushStreamTerminal(job, 'error', 'OpenFOAM stream ended without a result.', 'openfoam.stream-result');
            } else {
                const detail = job.stderrTail.trim();
                const message = `OpenFOAM service exited with code ${code}${detail ? `: ${detail.slice(-500)}` : ''}`;
                job.status = 'error';
                this.pushStreamTerminal(job, 'error', message, 'openfoam.run-failed');
            }
        }
        job.result = job.result ?? job.collector.result;
        if (job.savedRun !== undefined && job.result !== undefined) {
            job.result = finishSavedRun(job.savedRun, job.result, job.status === 'cancelled');
            if (job.projectFile !== undefined) {
                this.captureRunEvidence(job.projectFile, job.savedRun.directory);
            }
        }
        job.finishedAt = Date.now();
        this.pruneStreamJobs();
    }

    /** Drop the oldest finished jobs while keeping active ones. */
    private pruneStreamJobs(): void {
        if (this.streamingJobs.size <= MAX_STREAM_JOBS) {
            return;
        }
        for (const [id, candidate] of this.streamingJobs) {
            if (candidate.finishedAt !== undefined) {
                this.streamingJobs.delete(id);
                if (this.streamingJobs.size <= MAX_STREAM_JOBS) {
                    return;
                }
            }
        }
    }

    /** Terminate a streaming job's process group, escalating to SIGKILL. */
    private killStreamJob(job: RunningStreamJob): void {
        this.killChildProcess(job.child);
    }

    /** Return the first existing directory, or the temp directory. */
    private existingDirectory(...candidates: Array<string | undefined>): string {
        for (const candidate of candidates) {
            if (typeof candidate !== 'string' || candidate.trim().length === 0) {
                continue;
            }
            const resolved = path.resolve(candidate);
            try {
                if (fs.statSync(resolved).isDirectory()) {
                    return resolved;
                }
            } catch {
                // Fall through to the next candidate.
            }
        }
        return os.tmpdir();
    }

    /** Copy a request, strip transport-only fields, and set the operation. */
    private buildPayload(request: object | undefined, operation: string): AnyRecord {
        const payload: AnyRecord = request === undefined ? {} : { ...(request as AnyRecord) };
        delete payload['pythonCommand'];
        delete payload['bashrc'];
        delete payload['timeoutSeconds'];
        if (payload['operation'] === undefined) {
            payload['operation'] = operation;
        }
        return payload;
    }

    private writeRequestFile(payload: AnyRecord, tag: string): string {
        const requestPath = path.join(os.tmpdir(), `.nuke-openfoam-${tag}-request-${randomUUID()}.json`);
        const fd = fs.openSync(requestPath, 'wx', 0o600);
        try {
            fs.writeFileSync(fd, JSON.stringify(payload), { encoding: 'utf8' });
        } finally {
            fs.closeSync(fd);
        }
        return requestPath;
    }

    private removeRequestFile(requestPath: string): void {
        try {
            fs.unlinkSync(requestPath);
        } catch {
            // Temporary request file cleanup is best-effort.
        }
    }

    private async runRequestFile<T>(
        command: string,
        argvTemplate: string[],
        payload: AnyRecord,
        cwd: string,
        tag: string,
        bashrc?: string,
        timeoutSeconds?: number
    ): Promise<T> {
        const requestPath = this.writeRequestFile(payload, tag);
        const args = argvTemplate.map((entry) => (entry === '<request-file>' ? requestPath : entry));
        try {
            return await this.spawnJsonService<T>(command, args, cwd, bashrc, timeoutSeconds);
        } finally {
            this.removeRequestFile(requestPath);
        }
    }

    /** Spawn a one-result Python service and return the parsed JSON line. */
    private async spawnJsonService<T>(command: string, args: string[], cwd: string, bashrc?: string, timeoutSeconds?: number): Promise<T> {
        const pythonError = validatePythonCommand(command);
        if (pythonError !== undefined) {
            return {
                success: false,
                error: pythonError,
                findings: [failureFinding(pythonError, 'openfoam.invalid-python')]
            } as unknown as T;
        }
        const invocation = buildShellInvocation(command, args, bashrc);
        if (invocation === undefined) {
            return {
                success: false,
                error: 'Invalid OpenFOAM source script.',
                findings: [failureFinding('Invalid OpenFOAM source script.', 'openfoam.invalid-bashrc')]
            } as unknown as T;
        }
        const { spawn } = await import('child_process');
        const jobId = `openfoam-job-${Date.now()}-${OpenFOAMBackendServiceImpl.jobCounter++}`;
        const resolvedTimeoutSeconds = resolveRunTimeoutSeconds(timeoutSeconds);

        return new Promise<T>((resolve) => {
            const child = spawn(invocation.command, invocation.args, {
                cwd,
                env: this.buildPythonEnvironment(command),
                stdio: ['ignore', 'pipe', 'pipe'],
                detached: process.platform !== 'win32'
            });

            let stdout = '';
            let stderr = '';
            let stdoutLineBuffer = '';
            let lastJson: AnyRecord | undefined;
            let settled = false;

            const job: RunningJob = { child, cancelled: false, timedOut: false };

            const finish = (result: T): void => {
                if (settled) {
                    return;
                }
                settled = true;
                if (job.timer) {
                    clearTimeout(job.timer);
                }
                this.runningJobs.delete(jobId);
                resolve(result);
            };

            const consumeLine = (line: string): void => {
                const candidate = line.trim();
                if (!candidate.startsWith('{') || !candidate.endsWith('}')) {
                    return;
                }
                try {
                    const parsed: unknown = JSON.parse(candidate);
                    if (isRecord(parsed)) {
                        lastJson = parsed;
                    }
                } catch {
                    // Ignore partial or non-JSON lines.
                }
            };

            job.timer = setTimeout(() => {
                job.timedOut = true;
                this.killJob(job);
                finish({
                    success: false,
                    error: `OpenFOAM service timed out after ${resolvedTimeoutSeconds} seconds.`,
                    output: stderr,
                    stdout,
                    stderr
                } as unknown as T);
            }, resolvedTimeoutSeconds * 1000);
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
                finish({
                    success: false,
                    error: `Failed to start OpenFOAM service: ${error.message}`,
                    output: stderr
                } as unknown as T);
            });

            child.on('close', (code) => {
                if (stdoutLineBuffer.trim().length > 0) {
                    consumeLine(stdoutLineBuffer);
                    stdoutLineBuffer = '';
                }
                if (code === OPENFOAM_SOURCE_FAILURE_EXIT_CODE && stderr.includes(OPENFOAM_SOURCE_FAILURE_MARKER)) {
                    finish({
                        ...sourceScriptFailure(),
                        output: stderr,
                        stdout,
                        stderr,
                        exitCode: code
                    } as unknown as T);
                    return;
                }
                const lifecycleError = job.cancelled
                    ? 'Job cancelled.'
                    : job.timedOut
                      ? `OpenFOAM service timed out after ${resolvedTimeoutSeconds} seconds.`
                      : undefined;
                const parsed = lastJson ?? parseLastJsonLine(stdout);
                if (parsed !== undefined) {
                    const success = lifecycleError === undefined && code === 0 && parsed['success'] === true;
                    finish({
                        ...parsed,
                        success,
                        error:
                            lifecycleError ??
                            (typeof parsed['error'] === 'string'
                                ? parsed['error']
                                : success
                                  ? undefined
                                  : `OpenFOAM service exited with code ${code}`),
                        output: parsed['output'] ?? stderr,
                        stdout,
                        stderr,
                        exitCode: code
                    } as unknown as T);
                    return;
                }
                const detail = stderr.trim() || stdout.trim();
                finish({
                    success: false,
                    error: lifecycleError ?? `OpenFOAM service exited with code ${code}${detail ? `: ${detail.slice(-500)}` : ''}`,
                    output: stderr,
                    stdout,
                    stderr,
                    exitCode: code
                } as unknown as T);
            });
        });
    }

    /** Put the selected interpreter's directory first on PATH. */
    private buildPythonEnvironment(command: string): NodeJS.ProcessEnv {
        const environment: NodeJS.ProcessEnv = { ...process.env, PYTHONUNBUFFERED: '1' };
        const directory = path.dirname(command);
        if (directory && directory !== '.') {
            environment.PATH = `${directory}${path.delimiter}${environment.PATH ?? ''}`;
        }
        return environment;
    }

    /** Terminate a job's process group, escalating to SIGKILL. */
    private killJob(job: RunningJob): void {
        this.killChildProcess(job.child);
    }

    /** Signal a child process group, escalating to SIGKILL. */
    private killChildProcess(child: ChildProcess): void {
        const signal = (name: NodeJS.Signals): void => {
            try {
                if (process.platform !== 'win32' && child.pid !== undefined) {
                    process.kill(-child.pid, name);
                } else {
                    child.kill(name);
                }
            } catch {
                // The process may already be gone.
            }
        };
        signal('SIGTERM');
        const timer = setTimeout(() => signal('SIGKILL'), OpenFOAMBackendServiceImpl.KILL_ESCALATION_MS);
        timer.unref?.();
    }
}

const OPENFOAM_REGIONAL_MESH_ARTIFACT = /^mesh(?:\.(?:fluid|solid))?\.vtk$/;

/**
 * True when an artifact is `mesh.vtk` or `mesh.<region>.vtk` directly inside a
 * case directory of this project's owned `.builds` root.
 */
export function ownsOpenFOAMRegionalMeshArtifact(
    projectFile: unknown,
    artifact: unknown,
    maximumBytes = OPENFOAM_MESH_ARTIFACT_MAX_BYTES
): boolean {
    if (
        typeof projectFile !== 'string' ||
        typeof artifact !== 'string' ||
        !projectFile.endsWith('.nuke-openfoam') ||
        OPENFOAM_REGIONAL_MESH_ARTIFACT.test(path.basename(artifact)) === false
    ) {
        return false;
    }
    const root = projectFile.slice(0, -'.nuke-openfoam'.length) + '.builds';
    const folder = path.dirname(artifact);
    if (path.dirname(folder) !== root) {
        return false;
    }
    try {
        const file = fs.lstatSync(artifact);
        const caseDirectory = fs.lstatSync(folder);
        const builds = fs.lstatSync(root);
        return (
            file.isFile() &&
            !file.isSymbolicLink() &&
            file.size > 0 &&
            file.size <= maximumBytes &&
            caseDirectory.isDirectory() &&
            !caseDirectory.isSymbolicLink() &&
            builds.isDirectory() &&
            !builds.isSymbolicLink()
        );
    } catch {
        return false;
    }
}
