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
 * FESTIM Protocol
 *
 * Defines the JSON-RPC protocol for communication between the frontend
 * (TypeScript) and backend (Node.js/Python) of the festim-studio extension.
 * Implemented by the backend service over `WebSocketConnectionProvider`.
 *
 * @module festim-studio/common
 */

import type { FestimState, FestimValidationIssue, FestimValidationResult } from './festim-state-schema';
import { FESTIM_STATE_SCHEMA_VERSION } from './festim-state-schema';

export { FESTIM_STATE_SCHEMA_VERSION };

// ============================================================================
// Service Symbols
// ============================================================================

/** Service identifier for dependency injection. */
export const FestimBackendService = Symbol('FestimBackendService');

/** JSON-RPC endpoint path for the FESTIM backend service. */
export const FESTIM_BACKEND_PATH = '/services/festim-studio';

/** Alias for {@link FESTIM_BACKEND_PATH} (nuke-cad naming). */
export const FestimBackendServicePath = FESTIM_BACKEND_PATH;

// ============================================================================
// Validation
// ============================================================================

/** Validation request */
export interface ValidateRequest {
    /** State to validate. */
    state: FestimState;
    /** Validation level: 'basic', 'standard', 'strict'. */
    level?: 'basic' | 'standard' | 'strict';
    /** Specific checks to run. */
    checks?: {
        mesh?: boolean;
        subdomains?: boolean;
        materials?: boolean;
        species?: boolean;
        settings?: boolean;
    };
}

/** Validation result */
export type ValidateResult = FestimValidationResult;

// ============================================================================
// Project File Save
// ============================================================================

/** Request to persist the `.nuke-festim` project file. */
export interface SaveProjectRequest {
    /** Absolute target path. */
    projectPath: string;
    /** Complete simulation state. */
    state: FestimState;
}

/** Result of a project save. */
export interface SaveProjectResult {
    /** Whether the file was written. */
    success: boolean;
    /** Error message when writing failed. */
    error?: string;
}

// ============================================================================
// Model Codegen
// ============================================================================

/** Request to generate the standalone `model.py` from state. */
export interface GenerateModelPyRequest {
    /** Complete simulation state. */
    state: FestimState;
    /** Output directory path. */
    outputDirectory: string;
    /** Project directory (relative asset paths resolve against this directory). */
    projectDirectory?: string;
    /** Python interpreter path (resolved through nuke-core when omitted). */
    pythonCommand?: string;
    /** Output filename (default `model.py`). */
    filename?: string;
    /** Include comments in generated code. */
    includeComments?: boolean;
    /** Include shebang line. */
    includeShebang?: boolean;
    /** Whether to overwrite existing files. */
    overwrite?: boolean;
}

/** Codegen report: what was generated, what is not yet fully generated, and why. */
export interface FestimCodegenReport {
    /** Files that were present and generated. */
    files: string[];
    /** Sections recognized but not yet fully generated, with the reason. */
    skipped: string[];
    /** Non-fatal generation warnings. */
    warnings: string[];
}

/** Result of `model.py` generation. */
export interface GenerateModelPyResult {
    /** Whether generation was successful. */
    success: boolean;
    /** Paths to generated files. */
    generatedFiles: string[];
    /** Absolute path to the generated `model.py`. */
    modelPyPath?: string;
    /** Warnings during generation. */
    warnings?: string[];
    /** Codegen report of generated/skipped sections. */
    report?: FestimCodegenReport;
    /** Error message if failed. */
    error?: string;
}

// ============================================================================
// Run and Cancel
// ============================================================================

/** MPI launch controls. */
export interface FestimMpiConfig {
    /** MPI process count (`mpirun -np N` when greater than 1). */
    processes?: number;
    /** MPI host list. */
    hosts?: string[];
}

/** Request to run a generated case. */
export interface RunCaseRequest {
    /** Working directory (created if missing). */
    workingDirectory: string;
    /** Script to run (default `model.py` in the working directory). */
    scriptPath?: string;
    /** Python interpreter path (resolved through nuke-core when omitted). */
    pythonCommand?: string;
    /** MPI launch controls. */
    mpi?: FestimMpiConfig;
    /** Project state for the backend parallel guards (absent defers to the solver). */
    state?: FestimState;
    /** Additional CLI arguments. */
    extraArgs?: string[];
    /** Environment variables. */
    env?: { [key: string]: string };
    /** Optional caller-chosen job id for cancellation via `cancelJob`. */
    jobId?: string;
    /** Backend process timeout in seconds (kills the process tree); the backend default applies when omitted. */
    processTimeoutSeconds?: number;
}

/** Result of a run request. */
export interface RunCaseResult {
    /** Whether the run was successful. */
    success: boolean;
    /** Job id under which the backend ran this request. */
    jobId?: string;
    /** Exit code. */
    exitCode?: number;
    /** Standard output (capped tail). */
    stdout?: string;
    /** Standard error (capped tail). */
    stderr?: string;
    /** Output files generated. */
    outputFiles?: string[];
    /** Path to the log file. */
    logPath?: string;
    /** Error message if failed. */
    error?: string;
    /** Human-readable launch summary (for example `4 MPI processes`). */
    parallelism?: string;
    /** Non-fatal parallel-launch warnings (Profile1D truncation, per-rank CSV folding). */
    warnings?: string[];
}

/** Request to cancel a running job. */
export interface CancelJobRequest {
    /** Job id returned by `runCase`. */
    jobId: string;
}

// ============================================================================
// Health Check
// ============================================================================

/** Request to health-check the configured Python environment. */
export interface HealthCheckRequest {
    /** Python interpreter path to probe (resolved through nuke-core when omitted). */
    pythonCommand?: string;
}

/** Result of a health check. */
export interface HealthCheckResult {
    /** Whether the check itself ran successfully. */
    success: boolean;
    /** Whether a runnable FESTIM environment was found. */
    available: boolean;
    /** Resolved Python interpreter path. */
    pythonCommand?: string;
    /** Whether `festim` imports in the probed environment. */
    festimAvailable?: boolean;
    /** Whether `dolfinx` imports in the probed environment. */
    dolfinxAvailable?: boolean;
    /** Probed FESTIM version (import-probed, never version-parsed in TS). */
    festimVersion?: string;
    /** Probed DOLFINx version (import-probed, never version-parsed in TS). */
    dolfinxVersion?: string;
    /** Missing packages by import name. */
    missingPackages?: string[];
    /** Probed package versions by import name. */
    versions?: Record<string, string>;
    /** Captured script output (progress lines). */
    output?: string;
    /** Error message if the check failed. */
    error?: string;
}

// ============================================================================
// OpenMC Handoff (orchestration, declare-only)
// ============================================================================

/** One tally-selection entry for the OpenMC handoff preview. */
export interface OpenMcHandoffTallyFilter {
    /** Tally id to map (synthetic when only `value` is given). */
    tallyId?: number;
    /** Tally score to map (default `flux` for particle sources). */
    score?: string;
    /** Tally value to map (per-volume mean when the tally is not read from a statepoint). */
    value?: number;
    /** Target volume subdomain id (defaults to the first volume). */
    volumeId?: number;
    /** Target species id for particle sources (defaults to the first species). */
    speciesId?: number;
    /** Human-readable tally name. */
    name?: string;
}

/** Handoff resolution: uniform per-volume means or a same-mesh spatial field. */
export type OpenMcHandoffMode = 'uniform' | 'spatial';

/**
 * Explicit normalization for a same-mesh spatial import. The driver never
 * infers a source rate or unit: `unit` is required and `scale` is the
 * user-supplied multiplier from the tally score to the target field unit.
 */
export interface OpenMcHandoffSpatialOptions {
    /** Mesh-filter tally id (defaults to the only detected mesh tally). */
    tallyId?: number;
    /** Tally score to map (defaults to the only score on the tally). */
    score?: string;
    /** Target species id for particle sources (defaults to the first species). */
    speciesId?: number;
    /** Target volume subdomain id (defaults to the first volume). */
    volumeId?: number;
    /** OpenMC source rate in source particles per second (default 1). */
    sourceRate?: number;
    /** Explicit multiplier from tally-score units to the target field unit (default 1). */
    scale?: number;
    /** Divide the tally score by each mesh element volume (OpenMC cm^3 -> m^3). */
    perVolume?: boolean;
    /** Resulting FESTIM source unit; required so the preview can show it. */
    unit?: string;
    /** Relative centroid tolerance for the same-mesh proof (default 1e-6). */
    meshTolerance?: number;
    /** Project-relative checkpoint file name (default `openmc_source_<tally>_<score>.h5`). */
    checkpointFilename?: string;
    /** Stored DG0 function name (default `openmc_source_<tally>`). */
    checkpointName?: string;
    /** Stored checkpoint timestamp (default 0). */
    checkpointTimestamp?: number;
    /** io4dolfinx checkpoint backend (inferred from the filename when omitted). */
    backend?: 'adios2' | 'h5py';
}

/** One mesh-filter tally detected in the selected source. */
export interface OpenMcHandoffMeshTally {
    /** Tally id (null when a synthetic entry carries no id). */
    id: number | null;
    /** Human-readable tally name. */
    name?: string;
    /** Tally scores. */
    scores: string[];
    /** Mesh type (`unstructured`, `regular`, ...). */
    meshType: string;
    /** Mesh element count when the source carries it. */
    elementCount?: number;
    /** Whether the tally can back a same-mesh spatial import. */
    supported: boolean;
    /** Why the tally is not spatially importable. */
    reason?: string;
}

/** Same-mesh proof between an OpenMC tally mesh and the FESTIM case mesh. */
export interface OpenMcHandoffMeshMatch {
    /** `match` proves every tally cell into the case mesh. */
    status: 'match' | 'mismatch' | 'unsupported';
    /** Convenience flag for `status === 'match'`. */
    matched?: boolean;
    /** Tally mesh type (`unstructured`, `regular`, ...). */
    tallyMeshType?: string;
    /** Case mesh kind (`xdmf` when materialized). */
    caseMeshKind?: string | null;
    /** Tally mesh element count. */
    tallyElementCount?: number;
    /** FESTIM case mesh element count. */
    caseElementCount?: number;
    /** Relative centroid tolerance used for the proof. */
    tolerance?: number;
    /** Largest tally-centroid to case-centroid distance in metres. */
    maxCentroidDistance?: number;
    /** Largest distance relative to the case mesh extent. */
    relativeMaxDistance?: number;
    /** Used tally-mesh vertex count when the source carries connectivity. */
    tallyVertexCount?: number;
    /** Used case-mesh vertex count when the tally carries connectivity. */
    caseVertexCount?: number;
    /** Tally mesh bounds in metres (OpenMC coordinates converted from cm). */
    tallyBounds?: number[][];
    /** Case mesh bounds in metres. */
    caseBounds?: number[][];
    /** Mismatch/unsupported reason. */
    reason?: string;
}

/** One preview row of a mapped spatial field. */
export interface OpenMcHandoffFieldRow {
    /** Case mesh cell index. */
    element: number;
    /** Case cell centroid in metres. */
    centroid: number[];
    /** Mapped source value. */
    value: number;
}

/** Field statistics for a spatial import. */
export interface OpenMcHandoffFieldStats {
    /** Number of mapped mesh elements. */
    elementCount: number;
    /** Minimum mapped value. */
    min?: number | null;
    /** Maximum mapped value. */
    max?: number | null;
    /** Mean mapped value. */
    mean?: number | null;
    /** Sum of mapped values. */
    sum?: number | null;
    /** Resulting source unit. */
    unit?: string;
    /** First mapped rows for the dialog preview. */
    preview?: OpenMcHandoffFieldRow[];
}

/** Explicit spatial normalization shown by the preview. */
export interface OpenMcHandoffNormalization {
    /** Source particles per second. */
    sourceRate: number;
    /** User-supplied tally-to-field multiplier. */
    scale: number;
    /** Whether the tally score is divided by mesh-element volume. */
    perVolume: boolean;
    /** Resulting field unit. */
    unit: string;
    /** Human-readable conversion formula. */
    formula?: string;
}

/** Outcome of a requested spatial handoff. */
export interface OpenMcHandoffSpatialResult {
    /** Whether spatial mode was requested. */
    requested: boolean;
    /** Whether the same-mesh field was proven and planned. */
    applied: boolean;
    /** Fallback reason when `applied` is false. */
    reason?: string;
    /** Selected tally and score. */
    tally?: {
        id?: number | null;
        name?: string;
        score?: string | null;
        scores?: string[];
    };
    /** Same-mesh proof. */
    meshMatch?: OpenMcHandoffMeshMatch;
    /** Explicit normalization. */
    normalization?: OpenMcHandoffNormalization;
    /** Field statistics and preview rows. */
    field?: OpenMcHandoffFieldStats;
    /** Written checkpoint descriptor (same shape as the source checkpoint field). */
    checkpoint?: OpenMcHandoffCheckpoint;
}

/** Checkpoint import used to plan `model.temperature` in the handoff preview. */
export interface OpenMcHandoffCheckpoint {
    /** Checkpoint file (project-relative `.bp` or `.h5`). */
    filename: string;
    /** Stored function name (`f` for the heat solution). */
    name?: string;
    /** Stored timestamp. */
    timestamp?: number;
    /** Storage backend (`adios2` or `h5py`). */
    backend?: 'adios2' | 'h5py';
    /** Function-space family (must match the written space). */
    family?: string;
    /** Function-space order (must match the written space). */
    order?: number;
    /** Checkpoint mesh id; the same-mesh rule requires it to equal the case mesh id. */
    meshId?: number;
}

/** Request to preview the OpenMC-to-source handoff (read-only, no files written). */
export interface OpenMcHandoffPreviewRequest {
    /** Complete simulation state (the handoff target). */
    state: FestimState;
    /** Project file path (alternative to `state`; used only for resolution). */
    projectPath?: string;
    /** Path to a `.nuke-openmc`-style project file carrying tally definitions. */
    openmcProjectPath?: string;
    /** Path to an OpenMC statepoint `.h5` to read tallies from (requires OpenMC). */
    openmcStatepointPath?: string;
    /** Tally data or selectors to map when no statepoint/project is read. */
    tallyFilter?: OpenMcHandoffTallyFilter | OpenMcHandoffTallyFilter[];
    /** Explicit tally result entries (`{id, name, scores, mean, filters}`) to map. */
    tallies?: Array<Record<string, unknown>>;
    /** Checkpoint import planned into `model.temperature` (same-mesh rule applies). */
    checkpoint?: OpenMcHandoffCheckpoint;
    /** Handoff resolution (`uniform` default; `spatial` requires the same-mesh proof). */
    mode?: OpenMcHandoffMode;
    /** Explicit normalization for spatial mode. */
    spatial?: OpenMcHandoffSpatialOptions;
    /** Whether to add the tritium generation-rate preset (defaults to `true`; never added in spatial mode). */
    includeTritiumPreset?: boolean;
    /** Working directory for apply (preview accepts it for path planning only). */
    workingDirectory?: string;
}

/** One source value descriptor mapped from an OpenMC tally (uniform or checkpoint field). */
export interface OpenMcHandoffSourceDescriptor {
    /** Descriptor id (sequential within one preview, starting at 1). */
    id: number;
    /** `particle` maps to `F.ParticleSource`, `heat` to `F.HeatSource`. */
    kind: 'particle' | 'heat';
    /** Human-readable name (tally name or the tritium preset). */
    name?: string;
    /** Target volume subdomain id. */
    volumeId?: number;
    /** Target species id (particle sources only). */
    speciesId?: number;
    /** Mapped value (per-volume mean; `null` for a checkpoint field or a tally without a value). */
    value?: number | null;
    /** Value unit (`atoms/m^3/s` for particle, `W/m^3` for heat). */
    unit?: string;
    /** Source tally id (when the descriptor came from a tally). */
    tallyId?: number | null;
    /** Source tally score (when the descriptor came from a tally). */
    score?: string | null;
    /** Spatial resolution (`uniform-per-volume` or `checkpoint-field`). */
    spatial?: string;
    /** DG0 checkpoint source field (spatial descriptors only). */
    checkpoint?: OpenMcHandoffCheckpoint;
    /** Provenance (`openmc-tally` or `tritium-preset`). */
    source?: string;
}

/** Result of the OpenMC handoff preview. */
export interface OpenMcHandoffPreviewResult {
    /** Whether the preview resolved without error findings. */
    success: boolean;
    /** Actual resolution used (`uniform` after a spatial fallback). */
    mode?: OpenMcHandoffMode;
    /** Preview findings (tally mapping, same-mesh rule, preset). */
    findings: FestimValidationIssue[];
    /** Standalone patch text: `F.ParticleSource` / `F.HeatSource` / temperature lines. */
    modelPyPatch: string;
    /** Mapped value descriptors (tally sources plus the tritium preset). */
    sourceDescriptors?: OpenMcHandoffSourceDescriptor[];
    /** Every mesh-filter tally detected in the selected source. */
    meshTallies?: OpenMcHandoffMeshTally[];
    /** Spatial outcome (present when spatial mode was requested). */
    spatial?: OpenMcHandoffSpatialResult;
    /** Planned checkpoint temperature import (when a checkpoint was requested). */
    temperaturePatch?: Record<string, unknown>;
    /** Paths the preview would write (always empty: preview is read-only). */
    changedPaths: string[];
    /** Error message if the preview failed. */
    error?: string;
}

/** Request to apply the OpenMC handoff (declare-only writes, never solver execution). */
export interface OpenMcHandoffApplyRequest extends OpenMcHandoffPreviewRequest {
    /** Working directory (owns `model.py` and the `*.patched.nuke-festim` copy). */
    workingDirectory: string;
    /** Whether an existing `model.py` may be overwritten (default `true`). */
    overwrite?: boolean;
}

/** Result of applying the OpenMC handoff. */
export interface OpenMcHandoffApplyResult {
    /** Whether the apply wrote its files. */
    success: boolean;
    /** Actual resolution used (`uniform` after a spatial fallback). */
    mode?: OpenMcHandoffMode;
    /** Preview findings carried into the apply. */
    findings: FestimValidationIssue[];
    /** Applied patch text (identical to the preview patch). */
    modelPyPatch: string;
    /** Mapped value descriptors written into the patched project state. */
    sourceDescriptors?: OpenMcHandoffSourceDescriptor[];
    /** Every mesh-filter tally detected in the selected source. */
    meshTallies?: OpenMcHandoffMeshTally[];
    /** Spatial outcome (present when spatial mode was requested). */
    spatial?: OpenMcHandoffSpatialResult;
    /** Updated case state written to the patched project copy (adopt it without re-reading the file). */
    state?: FestimState;
    /** Paths written (`model.py`, a spatial checkpoint when present, and `*.patched.nuke-festim`). */
    changedPaths: string[];
    /** Error message if the apply failed. */
    error?: string;
}

// ============================================================================
// State Change Events
// ============================================================================

/** State change event */
export interface StateChangeEvent {
    /** Path to changed element. */
    path: string;
    /** Change type. */
    type: 'add' | 'update' | 'delete';
    /** New value. */
    value?: unknown;
    /** Old value. */
    oldValue?: unknown;
}

// ============================================================================
// Backend Service Interface
// ============================================================================

/**
 * Main backend service interface for festim-studio.
 * Defines the JSON-RPC contract between frontend and backend.
 */
export interface FestimBackendService {
    /** Validate simulation state. */
    validate(request: ValidateRequest): Promise<ValidateResult>;

    /** Persist the `.nuke-festim` project file. */
    saveProject(request: SaveProjectRequest): Promise<SaveProjectResult>;

    /** Generate a standalone `model.py` from state. */
    generateModelPy(request: GenerateModelPyRequest): Promise<GenerateModelPyResult>;

    /** Run a generated case (blocking; returns when complete). */
    runCase(request: RunCaseRequest): Promise<RunCaseResult>;

    /** Cancel a running job. */
    cancelJob(request: CancelJobRequest): Promise<boolean>;

    /** Check the configured Python environment. */
    healthCheck(request?: HealthCheckRequest): Promise<HealthCheckResult>;

    /** Preview the OpenMC-to-source handoff (read-only; never writes files). */
    previewOpenMcHandoff(request: OpenMcHandoffPreviewRequest): Promise<OpenMcHandoffPreviewResult>;

    /** Apply the OpenMC handoff (declare-only writes; never executes FESTIM). */
    applyOpenMcHandoff(request: OpenMcHandoffApplyRequest): Promise<OpenMcHandoffApplyResult>;
}
