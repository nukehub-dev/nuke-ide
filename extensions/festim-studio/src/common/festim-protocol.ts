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
// Fitting (inverse parameters)
// ============================================================================

/** Measurement axis for a fit. */
export type FitCaseMode = 'time' | 'temperature';

/** Error norm minimized by the fit. */
export type FitObjective = 'mae' | 'rmse';

/** One selected parameter with its initial value and search bounds. */
export interface FitParameterRequest {
    /** Allow-listed state path (`<collection>.<id>.<field>`). */
    path: string;
    /** Initial (and current) value. */
    initial: number;
    /** Lower bound (finite, within the parameter domain). */
    min: number;
    /** Upper bound (finite, within the parameter domain). */
    max: number;
    /** Whether the optimizer may vary this parameter; false keeps the current value. */
    fit: boolean;
}

/** Optional fit window; time in seconds or temperature in kelvin depending on `mode`. */
export interface FitWindow {
    /** Inclusive lower bound. */
    min: number;
    /** Inclusive upper bound. */
    max: number;
}

/** Request to fit case parameters to a measured CSV. */
export interface FitCaseRequest {
    /** Complete simulation state to fit (never mutated). */
    state: FestimState;
    /** Directory that owns the generated `fits/<timestamp>/` artifacts. */
    outputDirectory: string;
    /** Target export CSV file name (for example `left_flux.csv`). */
    targetFilename: string;
    /** Optional CSV column name when the export has more than one value column. */
    targetColumn?: string;
    /** Measured CSV text (`x,value` or `x,value,weight`, comma or semicolon). */
    measuredCsv: string;
    /** Measurement axis (`time` compares by t; `temperature` compares flux vs model T(t)). */
    mode: FitCaseMode;
    /** Error norm (default `rmse`). */
    objective?: FitObjective;
    /** Selected parameters and bounds. */
    parameters: FitParameterRequest[];
    /** Optional window over the measurement axis. */
    window?: FitWindow;
    /** Maximum forward evaluations (2-500; default 100). */
    maxEvaluations?: number;
    /** Absolute objective tolerance (defaults to 1e-6 of the initial objective). */
    fatol?: number;
    /** Normalized simplex tolerance (default 1e-3). */
    xatol?: number;
    /** Wall-clock budget in seconds (default 1800). */
    maxSeconds?: number;
    /** Python interpreter path (resolved through nuke-core when omitted). */
    pythonCommand?: string;
    /** Optional caller-chosen job id for progress polling and cancellation. */
    jobId?: string;
}

/** One parameter row in a fit result. */
export interface FitParameterResult {
    /** Allow-listed state path. */
    path: string;
    /** Value before the fit. */
    initial: number;
    /** Current value when the fit started. */
    current: number;
    /** Best value (the current value for non-fitted rows). */
    best: number;
    /** Lower bound. */
    min: number;
    /** Upper bound. */
    max: number;
    /** Whether the parameter was fitted. */
    fit: boolean;
}

/** One objective-history row. */
export interface FitHistoryPoint {
    /** 1-based evaluation number. */
    iteration: number;
    /** Objective value (large penalty for invalid vectors). */
    objective: number;
    /** Physical parameter values at this evaluation. */
    parameters: Record<string, number>;
}

/** One plotted curve point (x is time or temperature depending on mode). */
export interface FitCurvePoint {
    /** Time (s) or temperature (K). */
    x: number;
    /** Export value. */
    value: number;
}

/** Reference to the written fit artifacts. */
export interface FitArtifacts {
    /** Best predicted curve CSV. */
    bestCsv?: string;
    /** Best predicted curve CSV (alias of `bestCsv`). */
    predictedCsv?: string;
    /** Initial predicted curve CSV. */
    initialCsv?: string;
    /** Full/partial history JSON. */
    historyJson?: string;
    /** Portable Markdown report. */
    report?: string;
}

/** Result of a bounded fit. */
export interface FitCaseResult {
    /** Whether a best-so-far result is available. */
    success: boolean;
    /** `converged`, `budget-exceeded`, `cancelled`, `stopped`, or `failed`. */
    status?: 'converged' | 'budget-exceeded' | 'cancelled' | 'stopped' | 'failed';
    /** Human-readable status/error message. */
    message?: string;
    /** Error message when the fit failed. */
    error?: string;
    /** Structured limitation (`missing-scipy`, `heat-handoff-temperature`, `cancelled`, ...). */
    limitation?: string;
    /** Parameter rows with best values. */
    parameters?: FitParameterResult[];
    /** Objective at the initial values. */
    initialObjective?: number;
    /** Best objective reached. */
    bestObjective?: number;
    /** Error norm used. */
    objective?: FitObjective;
    /** Measurement axis used. */
    mode?: FitCaseMode;
    /** Objective history (including penalty rows). */
    history?: FitHistoryPoint[];
    /** Measured curve used for the objective. */
    measuredCurve?: FitCurvePoint[];
    /** Model prediction at the initial parameters. */
    initialCurve?: FitCurvePoint[];
    /** Model prediction at the best parameters. */
    bestCurve?: FitCurvePoint[];
    /** X-axis label (`t (s)` or `T (K)`). */
    xLabel?: string;
    /** Artifact directory (machine path; display basenames in reports). */
    artifactDirectory?: string;
    /** Written artifact paths. */
    artifacts?: FitArtifacts;
    /** Portable report with basenames only. */
    report?: string;
    /** Non-fatal warnings (failed evaluations, budgets). */
    warnings?: string[];
    /** Wall-clock duration in seconds. */
    elapsedSeconds?: number;
    /** Backend job id used for progress and cancellation. */
    jobId?: string;
}

/** Request the latest progress record for one fit job. */
export interface FitCaseProgressRequest {
    /** Job id from `FitCaseRequest.jobId` or the running result. */
    jobId: string;
}

/** Latest streamed progress for a fit job. */
export interface FitCaseProgress {
    /** Backend job id. */
    jobId: string;
    /** `starting`, `running`, `finished`, `cancelled`, `failed`, or `unknown`. */
    status: 'starting' | 'running' | 'finished' | 'cancelled' | 'failed' | 'unknown';
    /** Completed forward evaluations. */
    evaluation: number;
    /** Evaluation budget. */
    maxEvaluations: number;
    /** Wall-clock seconds since the fit started. */
    elapsedSeconds: number;
    /** Best objective so far. */
    bestObjective?: number;
    /** Best physical parameter values so far. */
    bestParameters?: Record<string, number>;
    /** Latest objective-history row. */
    latestHistory?: FitHistoryPoint;
    /** Recent history rows (bounded). */
    history?: FitHistoryPoint[];
    /** Error message when the backend stopped the job. */
    error?: string;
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
// CFD Field Handoff (same-mesh OpenFOAM import)
// ============================================================================

/**
 * One boundary patch read from the CFD case. Tags become surface subdomains
 * so boundary conditions map onto the named patches after the import.
 */
export interface CfdPatch {
    /** Patch name as it appears in the case. */
    name: string;
    /** Patch type as it appears in the case (`patch`, `wall`, ...). */
    type: string;
    /** Positive integer surface tag the patch is written under. */
    tag: number;
}

/** Field mapping for a CFD import. */
export interface CfdHandoffFieldSelection {
    /** Velocity field name; required. */
    velocity: string;
    /** Temperature field name; required for the diffusivity. */
    temperature: string;
    /** Turbulent viscosity field name; required for the diffusivity. */
    turbulentViscosity: string;
    /** Optional scalar source field. */
    source?: {
        /** Scalar field name read from the case. */
        field: string;
        /** FESTIM source class the field drives. */
        kind: 'particle' | 'heat';
        /** Checkpoint function name written for the source. */
        name: string;
        /** Source unit shown in the preview and stored in the state. */
        unit: string;
        /** Multiplier from the case field to the target unit; must be positive. */
        scale: number;
        /** Target mobile species id (particle sources only). */
        speciesId?: number;
        /** Target volume subdomain id (both source kinds). */
        volumeId?: number;
    };
}

/** CFD-derived diffusivity selection. */
export interface CfdHandoffDiffusivitySelection {
    /** Target material id. */
    materialId: number;
    /** Target mobile species id. */
    speciesId: number;
    /** Turbulent Schmidt number; > 0. */
    turbulentSchmidtNumber: number;
    /** Artificial-diffusion delta; >= 0. */
    stabilizationDelta: number;
    /** Include `delta * h * |U|` in `D_eff`. */
    includeStabilization: boolean;
}

/** Read-only inspection of one CFD case. */
export interface CfdCaseInspection {
    /** Whether the case could be inspected. */
    success: boolean;
    /** Source times available in the case. */
    times: number[];
    /** Regions available in the case. */
    regions: string[];
    /** Single cell type, or `null` when the mesh mixes types. */
    cellType: 'hexahedron' | 'tetrahedron' | null;
    /** Mesh cell count. */
    cellCount: number;
    /** Field names available at the selected time. */
    fields: string[];
    /** Boundary patches read from the case. */
    patches: CfdPatch[];
    /** Non-fatal inspection findings. */
    warnings: FestimValidationIssue[];
    /** Error message when the inspection failed. */
    error?: string;
}

/** One mapped field with its computed range. */
export interface CfdFieldSummary {
    /** Role the field plays in the handoff. */
    role: 'velocity' | 'temperature' | 'turbulentViscosity' | 'source' | 'diffusivity';
    /** Field or checkpoint name. */
    name: string;
    /** Physical unit of the mapped field. */
    unit: string;
    /** Minimum mapped value (`null` when unavailable). */
    min: number | null;
    /** Maximum mapped value (`null` when unavailable). */
    max: number | null;
    /** Mean mapped value (`null` when unavailable). */
    mean: number | null;
}

/** CFD import preview/apply request. */
export interface CfdHandoffRequest {
    /** Active case state (the import target). */
    state: FestimState;
    /** Project file path; resolves relative outputs and the working directory. */
    projectPath?: string;
    /** Working directory for writes; defaults to the project directory. */
    workingDirectory?: string;
    /** `.foam` file path. */
    foamFile: string;
    /** Source time; undefined selects the latest available time. */
    sourceTime?: number;
    /** OpenFOAM region; undefined selects the default region. */
    region?: string;
    /** Field mapping. */
    fields: CfdHandoffFieldSelection;
    /** CFD-derived diffusivity options. */
    diffusivity: CfdHandoffDiffusivitySelection;
}

/** Result of the read-only CFD handoff preview. */
export interface CfdHandoffPreviewResult {
    /** Whether the preview resolved without error findings. */
    success: boolean;
    /** Inspected case metadata. */
    inspection?: CfdCaseInspection;
    /** Mapped field ranges and units. */
    fields: CfdFieldSummary[];
    /** Boundary patches that become surface subdomains. */
    patches: CfdPatch[];
    /** Preview findings (fields, target mesh, material/species, patches). */
    findings: FestimValidationIssue[];
    /** Planned state paths and one-line descriptions. */
    changes: Array<{ path: string; description: string }>;
    /** Error message when the preview failed. */
    error?: string;
}

/** Result of applying the CFD handoff. */
export interface CfdHandoffApplyResult {
    /** Whether the import wrote its files and returned the updated state. */
    success: boolean;
    /** Updated case state (adopt it through the state manager). */
    state?: FestimState;
    /** Written XDMF volume file (project-relative). */
    meshFile?: string;
    /** Written XDMF facet file (project-relative). */
    facetFile?: string;
    /** Written HDF5 checkpoint file (project-relative). */
    checkpointFile?: string;
    /** Written field ranges and units. */
    fields: CfdFieldSummary[];
    /** Apply findings (mirror of the preview). */
    findings: FestimValidationIssue[];
    /** State paths the apply changed. */
    changedPaths: string[];
    /** Error message when the apply failed. */
    error?: string;
}

// ============================================================================
// h_transport_materials Material Library (optional)
// ============================================================================

/** Property kind exposed by the optional h_transport_materials database. */
export type HtmPropertyKind = 'diffusivity' | 'solubility' | 'permeability';

/**
 * One upstream Arrhenius property entry normalized to app units.
 *
 * `preExp`/`actEnergy` always carry canonical values (`m^2/s`, `eV`,
 * `m^-3 Pa^-0.5`/`m^-3 Pa^-1`, `m^-1 s^-1 Pa^-0.5`/`m^-1 s^-1 Pa^-1`);
 * the upstream unit strings stay alongside for traceability.
 */
export interface HtmPropertyEntry {
    /** Stable entry id within the installed database (`<kind>:<index>`). */
    id: string;
    /** Property kind. */
    property: HtmPropertyKind;
    /** Upstream material name (lower-case, as published). */
    material: string;
    /** Upstream citation key. */
    source: string;
    /** First-author key from the database. */
    author?: string;
    /** Publication year. */
    year?: number | null;
    /** Measured isotope (`H`, `D`, `T`) when the entry declares one. */
    isotope?: string;
    /** Solubility/permeability law inferred from the upstream units. */
    law?: 'sievert' | 'henry' | null;
    /** Pre-exponential factor in canonical app units. */
    preExp?: number | null;
    /** Activation energy in eV. */
    actEnergy?: number | null;
    /** Canonical app unit labels. */
    units?: { preExp: string; actEnergy: string };
    /** Original upstream unit strings. */
    upstreamUnits?: { preExp: string; actEnergy: string };
    /** Human-readable citation (authors, year, title, journal, DOI). */
    citation: string;
    /** DOI when the upstream bibliography carries one. */
    doi?: string | null;
    /** Measured temperature interval in kelvin, when published. */
    temperatureRange?: number[] | null;
}

/** One material row in the browse list. */
export interface HtmMaterialSummary {
    /** Upstream material name. */
    name: string;
    /** Diffusivity entry count. */
    diffusivities: number;
    /** Solubility entry count. */
    solubilities: number;
    /** Permeability entry count. */
    permeabilities: number;
    /** Whether diffusivity and solubility entries exist for a complete material card. */
    cardable: boolean;
}

/** Request to list/search upstream material names. */
export interface HtmListRequest {
    /** Case-insensitive name filter (`eurofer`, `tung`, ...). */
    query?: string;
    /** Maximum material rows (1-200; backend default 200). */
    limit?: number;
    /** Python interpreter path (resolved through nuke-core when omitted). */
    pythonCommand?: string;
}

/** Result of listing upstream materials. */
export interface HtmListResult {
    /** Whether the catalog was read. */
    success: boolean;
    /** Upstream h_transport_materials version. */
    version?: string;
    /** Number of materials matching the query (before `limit`). */
    total?: number;
    /** Bounded material rows. */
    materials?: HtmMaterialSummary[];
    /** Whether more materials matched than were returned. */
    truncated?: boolean;
    /** Set when the optional package is not installed in the selected environment. */
    missingPackage?: string;
    /** Suggested install command when the package is missing. */
    installHint?: string;
    /** Structured error or missing-package message. */
    error?: string;
}

/** Request to list one material's property entries. */
export interface HtmPropertiesRequest {
    /** Material name (`tungsten`, `eurofer_97`, ...; case/separator tolerant). */
    material: string;
    /** Python interpreter path (resolved through nuke-core when omitted). */
    pythonCommand?: string;
}

/** Result of listing one material's property entries. */
export interface HtmPropertiesResult {
    /** Whether the material was found. */
    success: boolean;
    /** Upstream h_transport_materials version. */
    version?: string;
    /** Resolved upstream material name. */
    material?: string;
    /** Diffusivity entries (all measured values, never averaged). */
    diffusivities?: HtmPropertyEntry[];
    /** Solubility entries (all measured values, never averaged). */
    solubilities?: HtmPropertyEntry[];
    /** Permeability entries (informational; no app material field). */
    permeabilities?: HtmPropertyEntry[];
    /** Whether diffusivity and solubility entries exist for a complete card. */
    cardReady?: boolean;
    /** Set when the optional package is not installed in the selected environment. */
    missingPackage?: string;
    /** Suggested install command when the package is missing. */
    installHint?: string;
    /** Structured error or missing-package message. */
    error?: string;
}

/**
 * Material card ready to apply to a `FestimMaterial`.
 *
 * The card preserves the upstream material name and citations. A card is only
 * built after explicit diffusivity/solubility selection when multiple entries
 * exist; measured ranges are never averaged.
 */
export interface HtmMaterialCard {
    /** Upstream material name (kept verbatim for traceability). */
    name: string;
    /** Diffusion pre-exponential `D_0` (m^2/s). */
    d0: number;
    /** Diffusion activation energy `E_D` (eV). */
    eD: number;
    /** Solubility pre-exponential `K_S_0` (m^-3 Pa^-0.5 or m^-3 Pa^-1). */
    kS0: number;
    /** Solubility activation energy `E_K_S` (eV). */
    eKS: number;
    /** Thermal conductivity (W/m/K) when the database carries a scalar value. */
    thermalConductivity?: number;
    /** Solubility law inferred from the upstream units. */
    solubilityLaw: 'sievert' | 'henry';
    /** Citations for the selected diffusivity and solubility entries. */
    citations: string[];
    /** Source marker (`h_transport_materials <version>`). */
    source: string;
    /** Upstream h_transport_materials version. */
    htmVersion?: string;
    /** Selected upstream entries (provenance preview). */
    entries?: {
        diffusivity: HtmPropertyEntry;
        solubility: HtmPropertyEntry;
    };
    /** Non-fatal notes (isotope mismatch, law reminder). */
    warnings?: string[];
}

/** Request to build a card from explicitly selected upstream entries. */
export interface HtmMaterialCardRequest {
    /** Material name. */
    material: string;
    /** Diffusivity entry id; required when more than one entry exists. */
    diffusivityId?: string;
    /** Solubility entry id; required when more than one entry exists. */
    solubilityId?: string;
    /** Python interpreter path (resolved through nuke-core when omitted). */
    pythonCommand?: string;
}

/** Result of building a material card. */
export interface HtmMaterialCardResult {
    /** Whether a complete card was built. */
    success: boolean;
    /** Upstream h_transport_materials version. */
    version?: string;
    /** Complete card ready for `FestimMaterial`. */
    card?: HtmMaterialCard;
    /** Non-fatal notes carried from the card. */
    warnings?: string[];
    /** Structured failure code (`ambiguous`, `invalid-request`). */
    code?: 'ambiguous' | 'invalid-request';
    /** Property kind that needs a choice (`ambiguous` only). */
    property?: HtmPropertyKind;
    /** Candidate entries the caller must choose from (`ambiguous` only). */
    candidates?: HtmPropertyEntry[];
    /** Set when the optional package is not installed in the selected environment. */
    missingPackage?: string;
    /** Suggested install command when the package is missing. */
    installHint?: string;
    /** Structured error or missing-package message. */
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

    /** Run a bounded derivative-free fit in the selected Python environment. */
    fitCase(request: FitCaseRequest): Promise<FitCaseResult>;

    /** Latest progress record for an in-flight or finished fit job. */
    fitCaseProgress(request: FitCaseProgressRequest): Promise<FitCaseProgress>;

    /** Check the configured Python environment. */
    healthCheck(request?: HealthCheckRequest): Promise<HealthCheckResult>;

    /** List/search materials from the optional h_transport_materials database. */
    listHtmMaterials(request: HtmListRequest): Promise<HtmListResult>;

    /** List one material's diffusivity/solubility/permeability entries. */
    listHtmProperties(request: HtmPropertiesRequest): Promise<HtmPropertiesResult>;

    /** Build a material card from explicitly selected upstream entries. */
    getHtmMaterialCard(request: HtmMaterialCardRequest): Promise<HtmMaterialCardResult>;

    /** Preview the OpenMC-to-source handoff (read-only; never writes files). */
    previewOpenMcHandoff(request: OpenMcHandoffPreviewRequest): Promise<OpenMcHandoffPreviewResult>;

    /** Apply the OpenMC handoff (declare-only writes; never executes FESTIM). */
    applyOpenMcHandoff(request: OpenMcHandoffApplyRequest): Promise<OpenMcHandoffApplyResult>;

    /** Preview the same-mesh CFD field handoff (read-only; never writes files). */
    previewCfdHandoff(request: CfdHandoffRequest): Promise<CfdHandoffPreviewResult>;

    /** Apply the CFD field handoff (writes the mesh/checkpoints and returns the updated state). */
    applyCfdHandoff(request: CfdHandoffRequest): Promise<CfdHandoffApplyResult>;
}
