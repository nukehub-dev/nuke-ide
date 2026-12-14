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
 * OpenFOAM Studio JSON-RPC protocol.
 *
 * The frontend talks to the Node backend over `WebSocketConnectionProvider`;
 * the backend spawns `python/ffn_service.py` in the selected nuke-core Python
 * environment. One request file selects the operation, and the service prints
 * exactly one JSON result on stdout.
 *
 * @module openfoam-studio/common
 */

import type {
    CustomSolver,
    GmshUnits,
    OpenFOAMRemoteProfile,
    OpenFOAMRestartPoint,
    OpenMCHeatingMap,
    RegionalGmshGroups,
    Vector3
} from './openfoam-custom-state';
import type { OpenFOAMCaseState, OpenFOAMFinding } from './openfoam-state-schema';
import type { OpenFOAMMeshInspection, OpenFOAMMeshSelection } from './openfoam-mesh-inspection';
import type { OpenFOAMSample, SampleQuantity } from './openfoam-sampling';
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
} from './openfoam-case-copy';
import { OPENFOAM_STATE_SCHEMA_VERSION } from './openfoam-state-schema';
import type {
    CreateFfnSweepRequest,
    FfnSweepExportRequest,
    FfnSweepExportResult,
    FfnSweepResult,
    FfnSweepRunLink,
    ListFfnSweepsResult,
    StartFfnSweepVariantRequest
} from './openfoam-sweep';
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
} from './openfoam-toolchain';

export { OPENFOAM_STATE_SCHEMA_VERSION };
export type { OpenFOAMCaseState, OpenFOAMFinding };

/** Service identifier for dependency injection. */
export const OpenFOAMStudioBackendService = Symbol('OpenFOAMStudioBackendService');

/** JSON-RPC endpoint path for the OpenFOAM Studio backend service. */
export const OPENFOAM_STUDIO_BACKEND_PATH = '/services/openfoam-studio';

/** Alias for {@link OPENFOAM_STUDIO_BACKEND_PATH}. */
export const OpenFOAMStudioBackendServicePath = OPENFOAM_STUDIO_BACKEND_PATH;

/** Shared finding shape (alias of the schema validation finding). */
export type FfnFinding = OpenFOAMFinding;

/** Environment check result. */
export interface FfnEnvironmentStatus {
    /** Whether the check itself completed. */
    success: boolean;
    /** Whether the full guided-case toolchain is usable. */
    ready: boolean;
    /** Python interpreter that ran the probe. */
    pythonCommand?: string;
    /** Source script used for the probe when supplied. */
    bashrc?: string;
    /** Whether `foamForNuclear` imports. */
    ffnAvailable: boolean;
    /** Installed foamForNuclear distribution version. */
    ffnVersion?: string;
    /** Whether a compatible OpenFOAM environment is active. */
    openfoamAvailable: boolean;
    /** `WM_PROJECT_VERSION` value. */
    openfoamVersion?: string;
    /** Detected OpenFOAM flavour (`esi`, `foundation`, `unknown`). */
    openfoamFlavour?: string;
    /** Whether `GeN-Foam` is on PATH. */
    solverAvailable: boolean;
    /** Whether `offbeat` is on PATH. */
    offbeatAvailable?: boolean;
    /** Whether the shared toolchain and OFFBEAT are usable. */
    offbeatReady?: boolean;
    /** Whether `foamlib` imports. */
    foamlibAvailable?: boolean;
    /** Installed foamlib distribution version. */
    foamlibVersion?: string;
    /** Whether `mpirun` is on PATH. */
    mpiAvailable: boolean;
    blockMeshAvailable?: boolean;
    decomposeParAvailable?: boolean;
    /** Whether `openmc` imports (optional; never blocks a build or run). */
    openmcAvailable?: boolean;
    /** Installed OpenMC distribution version when it can be read. */
    openmcVersion?: string;
    /** Missing or unusable dependency labels. */
    missing: string[];
    /** Structured findings. */
    findings: FfnFinding[];
    /** Error message when the probe itself failed. */
    error?: string;
    /** Absolute path to the managed-toolchain installer shipped with the extension. */
    installerScriptPath?: string;
}

/** Installer details available without probing the Python environment. */
export interface OpenFOAMToolchainInstaller {
    /** Absolute path to the managed-toolchain installer shipped with the extension. */
    scriptPath?: string;
    /** Python interpreter selected in Nuke Utils. */
    pythonCommand?: string;
}

/** Solver catalog entry. */
export interface FfnSolverDescriptor {
    /** Stable solver id. */
    id: string;
    /** Display label. */
    label: string;
    /** Physics family. */
    kind: 'neutronics' | 'thermalHydraulics' | 'fuelPerformance';
    /** Short description. */
    description: string;
    /** Whether the solver is available in the active FFN install. */
    available: boolean;
}

/** One fixed template parameter accepted by the case builder. */
export interface FfnTemplateParameter {
    /** Stable parameter key used in `BuildFfnCaseRequest.parameters`. */
    key: string;
    /** Display label. */
    label: string;
    /** Input kind. */
    kind: 'number' | 'integer' | 'boolean' | 'select';
    /** Unit label for numeric inputs. */
    unit?: string;
    /** Default value. */
    defaultValue?: number | boolean | string;
    /** Minimum for numeric inputs. */
    min?: number;
    /** Maximum for numeric inputs. */
    max?: number;
    /** Numeric step. */
    step?: number;
    /** Short help text. */
    description?: string;
    /** Allowed values for select inputs. */
    options?: Array<{ value: string; label: string }>;
}

/** Template catalog entry. */
export interface FfnTemplateDescriptor {
    /** Stable template id. */
    id: string;
    /** Display name. */
    name: string;
    /** Template family. */
    kind: 'guided' | 'reactor' | 'fuel';
    /** Short description. */
    description: string;
    /** Whether the bridge can build the template through the API. */
    buildable: boolean;
    /** Solver label. */
    solver: string;
    /** Upstream reference label when the template mirrors a tutorial. */
    reference?: string;
    /** One-line parameter description. */
    parameterSummary?: string;
    /** Fixed parameter surface accepted by `buildCase`. */
    parameters?: FfnTemplateParameter[];
    /** Why a reference-only template is not buildable. */
    limitations?: string;
}

/** Fixed template parameter overrides. */
export interface FfnBuildParameters {
    /** Slab height in metres. */
    length?: number;
    /** Cross-section width and depth in metres. */
    crossSection?: [number, number];
    /** Axial cell count. */
    cells?: number;
    /** End time in seconds (hours for the fuel template). */
    endTime?: number;
    /** Time step in seconds. */
    deltaT?: number;
    /** Write interval. */
    writeInterval?: number;
    /** Fuel fraction. */
    fuelFraction?: number;
    /** MPI process count. */
    processes?: number;
    /** FFTF reactor power in watts. */
    power?: number;
    /** FFTF coolant inlet temperature in kelvin. */
    inletTemperature?: number;
    /** FFTF primary mass flow in kg/s. */
    massFlowRate?: number;
    /** FFTF steady-state or transient initialization. */
    transient?: boolean;
    /** PWR fuel card (`UO2` or `MOX`). */
    fuelMaterial?: 'UO2' | 'MOX';
    /** PWR cladding card (`Zircaloy` or `SiC`). */
    claddingMaterial?: 'Zircaloy' | 'SiC';
    /** PWR power history shape. */
    powerHistory?: 'ramp' | 'constant';
    /** PWR burnup model. */
    burnupModel?: 'lassmann' | 'fbr';
    /** PWR linear heat rate in kW/m. */
    linearHeatRate?: number;
    /** PWR initial temperature in kelvin. */
    initialTemperature?: number;
    /** PWR axial mesh slices. */
    axialSlices?: number;
}

/** Request to build a fixed template case through the FFN Python API. */
export interface BuildFfnCaseRequest {
    /** Directory that receives `<projectName>/` and `<projectName>.nuke-openfoam`. */
    outputDirectory: string;
    /** Project and case name. */
    projectName: string;
    /** Template id. */
    templateId: string;
    /** Physics-preserving parameter overrides. */
    parameters: FfnBuildParameters;
    /** Workspace root; the output directory must stay inside it when present. */
    workingDirectory?: string;
    /** Python interpreter path (resolved through nuke-core when omitted). */
    pythonCommand?: string;
    /** Fixed OpenFOAM `etc/bashrc` sourced before spawning Python. */
    bashrc?: string;
}

/** Result of a case build. */
export interface BuildFfnCaseResult {
    /** Whether the case was written. */
    success: boolean;
    /** Built project state. */
    state?: OpenFOAMCaseState;
    /** Absolute `.nuke-openfoam` path. */
    projectFile?: string;
    /** Absolute generated case directory. */
    caseDirectory?: string;
    /** Absolute files written into the case. */
    files: string[];
    /** Structured findings. */
    findings: FfnFinding[];
    /** Error message on failure. */
    error?: string;
}

/** Request to run an existing `.nuke-openfoam` project. */
export interface RunFfnCaseRequest {
    restart?: OpenFOAMRestartPoint;
    /** Absolute `.nuke-openfoam` path. */
    projectFile: string;
    /** Working directory for the bridge process. */
    workingDirectory?: string;
    /** MPI process count override. */
    processes?: number;
    /** Give this attempt a private case directory and save its outcome beside the project. */
    saveRun?: boolean;
    /** Python interpreter path (resolved through nuke-core when omitted). */
    pythonCommand?: string;
    /** Fixed OpenFOAM `etc/bashrc` sourced before spawning Python. */
    bashrc?: string;
    /** Maximum run duration in seconds; validated and capped by the backend (default 3600, maximum seven days). */
    timeoutSeconds?: number;
    /**
     * Effective toolchain selection supplied by the resolver for this launch.
     * Added by the browser resolver when it can name the applied selection.
     */
    runtimeToolchain?: import('./openfoam-runtime-provenance').OpenFOAMRuntimeToolchain;
}

/** One durable solver attempt. Paths are resolved by the backend for the active checkout. */
export interface SavedFfnRun {
    solver?: CustomSolver;
    processes?: number;
    remote?: OpenFOAMRemoteTarget;
    restart?: OpenFOAMRestartPoint;
    id: string;
    templateId?: string;
    startedAt: string;
    finishedAt?: string;
    status: 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted';
    snapshotFile: string;
    caseDirectory?: string;
    result?: RunFfnCaseResult;
    sweep?: FfnSweepRunLink;
    /** User-assigned attempt name stored beside the attempt. */
    displayName?: string;
    /** User notes stored beside the attempt. */
    notes?: string;
    /** Optional validated evidence persisted beside the attempt. */
    evidence?: import('./openfoam-evidence').OpenFOAMRunEvidence;
    /** Optional attempt-owned runtime provenance recorded before launch. */
    runtime?: import('./openfoam-runtime-provenance').OpenFOAMAttemptRuntime;
}

/** Written custom fields can be inspected after the solver process has stopped. */
export function hasStoppedCustomCase(run?: SavedFfnRun): run is SavedFfnRun & { caseDirectory: string } {
    return run?.templateId === 'custom' && run.status !== 'running' && !!run.caseDirectory;
}

/** Bounded engineering inputs from one owned, frozen attempt. */
export interface FfnRunEngineeringInputs {
    success: boolean;
    findings: FfnFinding[];
    name?: string;
    solver?: string;
    description?: string;
    processes?: number;
    mesh?: import('./openfoam-benchmark').OpenFOAMReportMesh;
    custom?: Pick<import('./openfoam-custom-state').OpenFOAMCustomCase, 'solver' | 'mesh' | 'viscosity' | 'inletVelocity' | 'patches'>;
    /** Attempt-owned runtime provenance, absent for older attempts. */
    runtime?: import('./openfoam-runtime-provenance').OpenFOAMAttemptRuntime;
}

export interface FfnRunInputComparison {
    success: boolean;
    findings: FfnFinding[];
    changes: { path: string; reference: string; current: string }[];
    truncated?: boolean;
}

export interface ActiveFfnStream {
    jobId: string;
    runId: string;
    startedAt: string;
}

export interface ListSavedFfnRunsResult {
    activeStream?: ActiveFfnStream;
    success: boolean;
    runs: SavedFfnRun[];
    findings: FfnFinding[];
}

/** Request to rename or annotate one saved attempt. */
export interface UpdateFfnRunDisplayRequest {
    projectFile: string;
    runId: string;
    /** Trimmed 1-80 character name; an empty string clears it. */
    name?: string;
    /** Trimmed notes of at most 2000 characters; an empty string clears them. */
    notes?: string;
}

/** Updated attempt-owned display metadata. Unset fields are omitted. */
export interface FfnRunDisplayResult {
    success: boolean;
    findings: FfnFinding[];
    displayName?: string;
    notes?: string;
}

export interface FfnSavedRunRequest extends FfnProbeRequest {
    projectFile: string;
    runId: string;
}

export type FfnRunTemperatureRequest = FfnSavedRunRequest;

export interface FfnRunTemperatureResult {
    success: boolean;
    artifact?: string;
    time?: number;
    findings: FfnFinding[];
}

export interface FfnRunField {
    name: string;
    label: string;
    unit: string;
    association: 'cell';
    dimensions: number[];
    components: 1 | 3;
}

export interface FfnRunFieldTime {
    /** Exact OpenFOAM time directory name. */
    id: string;
    value: number;
    fields: FfnRunField[];
}

export interface FfnRunFieldRegion {
    id: string;
    label: string;
    patches?: string[];
    times: FfnRunFieldTime[];
}

export interface FfnRunFieldsResult {
    success: boolean;
    regions: FfnRunFieldRegion[];
    findings: FfnFinding[];
    timeUnit?: 's' | 'h';
}

export interface FfnRunFieldRequest extends FfnSavedRunRequest {
    region: string;
    timeId: string;
    name: string;
}

export interface FfnRunFrameRequest extends FfnSavedRunRequest {
    regions: string[];
    timeId: string;
    name: string;
    components: FfnRunField['components'];
    dimensions: FfnRunField['dimensions'];
}

export interface FfnRunSampleRequest extends FfnSavedRunRequest {
    sample: OpenFOAMSample;
    mode: 'history' | 'preview' | 'section';
    timeId?: string;
}

export interface FfnSampleRow {
    timeId: string;
    time: number;
    status: 'sampled' | 'outside-region' | 'unavailable-field' | 'unavailable-write';
    values?: number[];
}

export interface FfnSampleMeasurements {
    area?: number;
    areaWeightedMean?: number;
    componentMeans?: number[];
    volumetricFlow?: number;
    flowMethod?: 'cell-velocity';
    fieldName?: string;
    unit?: string;
    normal?: [number, number, number];
    signConvention?: string;
}

export interface FfnRunSampleResult {
    success: boolean;
    findings: FfnFinding[];
    timeUnit?: 's' | 'h';
    rows: FfnSampleRow[];
    artifact?: string;
    csv?: string;
    cellCount?: number;
    measurements?: FfnSampleMeasurements;
}

export interface FfnRunLineRequest extends FfnSavedRunRequest {
    region: string;
    timeId: string;
    name: string;
    components: 1 | 3;
    dimensions: number[];
    start: [number, number, number];
    end: [number, number, number];
    stations: number;
}

export interface FfnRunLineRow {
    distance: number;
    position: [number, number, number];
    status: 'sampled' | 'outside-region' | 'unavailable-field';
    values?: number[];
}

export interface FfnRunLineResult {
    success: boolean;
    findings: FfnFinding[];
    timeUnit: 's' | 'h';
    timeId: string;
    time: number;
    unit: string;
    rows: FfnRunLineRow[];
    csv?: string;
}

export interface FfnRunPatchMeasurementRequest extends FfnSavedRunRequest {
    region: string;
    patch: string;
    timeId: string;
    name: string;
}

export interface FfnRunPatchMeasurementResult {
    success: boolean;
    findings: FfnFinding[];
    timeUnit: 's' | 'h';
    timeId: string;
    time: number;
    area?: number;
    areaWeightedMean?: number;
    componentMeans?: number[];
    flux?: number;
    fluxUnit?: 'm³/s' | 'kg/s';
    fluxMethod?: 'solver-face-flux' | 'velocity-estimate';
    signConvention?: string;
    unit?: string;
}

export interface FfnRunFieldResult {
    success: boolean;
    artifact?: string;
    orderedMeshId?: string;
    findings: FfnFinding[];
}

/** Field identity that supplies one derived geometry layer. */
export interface FfnDerivedViewFieldIdentity {
    name: string;
    association: 'cell';
    components: 1 | 3;
    dimensions: number[];
    unit: string;
}

export type FfnDerivedViewKind = 'temperature-isosurface' | 'velocity-streamlines';

/** One bounded derived-geometry request over an exact saved frame. */
export interface FfnDerivedViewRequest extends FfnSavedRunRequest {
    kind: FfnDerivedViewKind;
    region: string;
    timeId: string;
    source: FfnDerivedViewFieldIdentity;
    /** Temperature isosurface value; omit to probe the field range without an artifact. */
    isoValue?: number;
    seedPatch?: string;
    seedCount?: number;
    stepLength?: number;
    maxSteps?: number;
    maxLength?: number;
}

export interface FfnDerivedSeedSummary {
    requested: number;
    accepted: number;
    completed: number;
    skipped: number;
    patch: string;
    density: number;
    patchArea?: number;
    patchFaces?: number;
    skipReasons?: Record<string, number>;
    positions?: [number, number, number][];
    offsets?: number[];
}

export interface FfnDerivedIntegration {
    method: 'rk2-midpoint';
    sampling: 'containing-cell';
    stepLength: number;
    maxSteps: number;
    maxLength: number;
    pointBudget: number;
}

/** Bounded derived geometry and the measured inputs of its request. */
export interface FfnDerivedViewResult {
    success: boolean;
    findings: FfnFinding[];
    kind?: FfnDerivedViewKind;
    format?: 'vtp';
    algorithmVersion?: string;
    artifact?: string;
    artifactBytes?: number;
    arrays?: string[];
    units?: { field: string; derived: string };
    sourceFingerprint?: string;
    cacheKey?: string;
    isoValue?: number;
    fieldRange?: [number, number];
    pointCount?: number;
    cellCount?: number;
    bounds?: [number, number, number, number, number, number];
    interpolation?: 'cell-to-point-average';
    contour?: 'marching-cubes';
    maxSpeed?: number;
    speedRange?: [number, number];
    seeds?: FfnDerivedSeedSummary;
    integration?: FfnDerivedIntegration;
    terminations?: Record<string, number>;
    truncated?: boolean;
}

export interface FfnSurfaceHistoryRequest extends FfnSavedRunRequest {
    surface: Extract<OpenFOAMSample, { kind: 'plane' }> | { kind: 'patch'; patch: string; region: string; field: SampleQuantity };
}

export interface FfnSurfaceHistoryRow {
    timeId: string;
    time: number;
    status: 'measured' | 'unavailable';
    detail?: string;
    area?: number;
    areaWeightedMean?: number;
    componentMeans?: number[];
    flux?: number;
    fluxUnit?: 'm³/s' | 'kg/s';
    fluxMethod?: 'solver-face-flux' | 'velocity-estimate' | 'cell-velocity';
}

export interface FfnSurfaceHistoryResult {
    success: boolean;
    findings: FfnFinding[];
    timeUnit: 's' | 'h';
    unit: string;
    rows: FfnSurfaceHistoryRow[];
    csv?: string;
}

export const FFN_MODEL_METRIC_IDS = [
    'coolantInletTemperature',
    'coolantOutletTemperature',
    'coolantTemperatureRise',
    'fullCorePower',
    'wedgeTargetPower',
    'wedgeFuelPinPower',
    'peakFuelTemperature',
    'peakRodDisplacement',
    'peakPebbleFuelTemperature'
] as const;

export type FfnModelMetricId = (typeof FFN_MODEL_METRIC_IDS)[number];

export interface FfnModelRunMetrics {
    success: boolean;
    time?: { id: string; unit: 's' | 'h' };
    metrics: Partial<Record<FfnModelMetricId, number>>;
    findings: FfnFinding[];
}

/** Result of a solver run. */
export interface FfnCfdMetrics {
    time: number;
    pressureDrop?: number;
    outletTemperature?: number;
    peakTemperature?: number;
}

export interface RunFfnCaseResult {
    cfdMetrics?: FfnCfdMetrics;
    /** Whether the solver completed and wrote its log. */
    success: boolean;
    toolchain?: { ffnVersion?: string; openfoamVersion?: string };
    /** Effective multiplication factor. */
    keff?: number;
    /** Reported thermal power when present. */
    power?: number;
    /** Latest OFFBEAT fraction of produced fission gas released, in percent. */
    fissionGasReleasePercent?: number;
    /** Latest initial residual per equation label. */
    residuals?: FfnResidual[];
    /** Absolute solver log path. */
    logFile?: string;
    /** Trailing solver log lines. */
    logTail: string;
    /** Absolute artifact paths that exist. */
    artifacts: string[];
    /** Structured findings. */
    findings: FfnFinding[];
    /** Error message on failure. */
    error?: string;
    /** Observations reported by the process that actually launched the solver. */
    runtimeObservation?: import('./openfoam-runtime-provenance').OpenFOAMRuntimeObservationReport;
}

/** One bounded event from a streaming solver run. */
export interface FfnRunEvent {
    maxCourant?: number;
    /** Event kind. */
    type: 'start' | 'progress' | 'log' | 'done' | 'error';
    /** Monotonic sequence assigned by the Node backend. */
    sequence?: number;
    /** Lifecycle phase (`queued`, `environment`, `building`, `running`, `done`). */
    phase?: string;
    /** Solver time. */
    time?: number;
    /** Current time step. */
    dt?: number;
    /** Effective multiplication factor. */
    keff?: number;
    /** Reported thermal power. */
    power?: number;
    /** Latest initial residual. */
    residual?: FfnResidual;
    /** Bounded solver log line. */
    line?: string;
    /** Error or status message. */
    message?: string;
    /** Final run result on `done` and `error` events. */
    result?: RunFfnCaseResult;
}

/** Result of starting a streaming run. */
export interface RunFfnStreamStartResult {
    /** Whether the job was started. */
    success: boolean;
    /** Job id used for event polling and cancellation. */
    jobId?: string;
    /** Immediate events (the queued start event). */
    events: FfnRunEvent[];
    /** Structured findings. */
    findings: FfnFinding[];
    /** Error message on failure. */
    error?: string;
}

/** Request for streamed run events after a sequence cursor. */
export interface RunFfnStreamEventsRequest {
    /** Job id returned by `runCaseStream`. */
    jobId: string;
    /** Return events with a sequence greater than this value (default 0). */
    after?: number;
}

/** Streamed run events and job status. */
export interface RunFfnStreamEventsResult {
    /** Whether the job is known. */
    success: boolean;
    /** Job id. */
    jobId: string;
    /** Job lifecycle status. */
    status: 'unknown' | 'running' | 'done' | 'cancelled' | 'error';
    /** Events after the requested cursor (bounded). */
    events: FfnRunEvent[];
    /** Cursor to pass as `after` on the next poll. */
    nextSequence: number;
    /** Whether the retained event buffer has a subsequent page. */
    hasMore?: boolean;
    /** Final run result once the job finished. */
    result?: RunFfnCaseResult;
    /** Error message when the job failed or is unknown. */
    error?: string;
    /** Structured findings. */
    findings: FfnFinding[];
}

/** Cancel a running streamed job. */
export interface CancelFfnRunRequest {
    /** Job id returned by `runCaseStream`. */
    jobId: string;
}

/** Result of cancelling a streamed job. */
export interface CancelFfnRunResult {
    /** Whether the cancel reached a known job. */
    success: boolean;
    /** Job id. */
    jobId: string;
    /** Whether the job existed. */
    found: boolean;
    /** Whether a process was signalled. */
    cancelled: boolean;
    /** Job status after the cancel request. */
    status?: 'unknown' | 'running' | 'done' | 'cancelled' | 'error';
    /** Structured findings. */
    findings: FfnFinding[];
    /** Error message when the job is unknown. */
    error?: string;
}

/** Request to summarize an existing case directory. */
export interface SummarizeFfnResultsRequest {
    pythonCommand?: string;
    /** Owning `.nuke-openfoam` project; when given, the case directory must belong to one of its saved attempts. */
    projectFile?: string;
    /** Absolute case directory. */
    caseDirectory: string;
    /** Explicit log path (defaults to `log.GeN-Foam`). */
    logFile?: string;
    /** Fixed OpenFOAM `etc/bashrc` sourced before spawning Python. */
    bashrc?: string;
}

/** One residual line extracted from the solver log. */
export interface FfnResidual {
    /** Field or equation label. */
    label: string;
    /** Latest initial residual. */
    value: number;
}

/** Result of a results summary. */
export interface SummarizeFfnResultsResult {
    /** Whether the case directory could be read. */
    success: boolean;
    /** Effective multiplication factor. */
    keff?: number;
    /** Reported thermal power when present. */
    power?: number;
    /** Latest OFFBEAT fraction of produced fission gas released, in percent. */
    fissionGasReleasePercent?: number;
    /** Latest residual per label. */
    residuals?: FfnResidual[];
    /** Absolute artifact paths that exist. */
    artifacts: string[];
    /** Structured findings. */
    findings: FfnFinding[];
    /** Error message on failure. */
    error?: string;
}

/** Solver catalog result. */
export interface ListFfnSolversResult {
    /** Whether the catalog was read. */
    success: boolean;
    /** Solver entries. */
    solvers: FfnSolverDescriptor[];
    /** Structured findings. */
    findings: FfnFinding[];
    /** Error message on failure. */
    error?: string;
}

/** Template catalog result. */
export interface ListFfnTutorialsResult {
    /** Whether the catalog was read. */
    success: boolean;
    /** Template entries. */
    templates: FfnTemplateDescriptor[];
    /** Structured findings. */
    findings: FfnFinding[];
    /** Error message on failure. */
    error?: string;
}

/** Optional interpreter selection for read-only probes. */
export interface FfnProbeRequest {
    /** Python interpreter path (resolved through nuke-core when omitted). */
    pythonCommand?: string;
    /** Fixed OpenFOAM `etc/bashrc` sourced before spawning Python. */
    bashrc?: string;
}

/** One OpenMC domain mapped onto a foamForNuclear nuclear-data zone. */
export interface FfnOpenMcZoneSelection {
    /** OpenMC cell, material, or universe name. */
    domain: string;
    /** Domain kind; omitted to resolve the name across all three kinds. */
    domainType?: 'cell' | 'material' | 'universe';
    /** foamForNuclear zone name written to the project. */
    zone: string;
    /** Fuel volume fraction in the domain (0-1). */
    fuelFraction: number;
}

/** One OpenMC domain discovered from model XML or a summary file. */
export interface FfnOpenMcDomainCandidate {
    /** OpenMC cell, material, or universe name. */
    domain: string;
    /** Domain kind. */
    domainType: 'cell' | 'material' | 'universe';
    /** OpenMC id when present. */
    id?: string;
    /** Suggested unique foamForNuclear zone name. */
    zone?: string;
    /** Fuel volume fraction estimate (0-1). */
    fuelFraction?: number;
    /** Whether the domain contains a fissile nuclide in the model. */
    fissile?: boolean;
    /** Cell volume when the model XML records one. */
    volume?: number;
}

/** Request to discover candidate OpenMC domains for the handoff dialog. */
export interface DiscoverFfnOpenMcDomainsRequest {
    /** Directory with `model.xml` or the legacy XML files, or a single XML file. */
    modelDirectory?: string;
    /** Statepoint whose adjacent `summary.h5` may be read when no XML is given. */
    statepointPath?: string;
    /** Workspace root used to resolve relative paths. */
    workingDirectory?: string;
    /** Python interpreter path (resolved through nuke-core when omitted). */
    pythonCommand?: string;
    /** Fixed OpenFOAM `etc/bashrc` sourced before spawning Python. */
    bashrc?: string;
}

/** Discovered OpenMC domain candidates. */
export interface DiscoverFfnOpenMcDomainsResult {
    /** Whether the discovery itself completed. */
    success: boolean;
    /** Candidate domains. */
    domains: FfnOpenMcDomainCandidate[];
    /** XML or summary file that supplied the domains. */
    source?: string;
    /** Structured findings. */
    findings: FfnFinding[];
    /** Error message on failure. */
    error?: string;
}

/** Request to preview or apply the OpenMC to FFN nuclear-data handoff. */
export interface FfnOpenMcHandoffRequest {
    /** Absolute `.nuke-openfoam` path; the handoff never overwrites it. */
    projectFile: string;
    /** OpenMC statepoint `.h5` carrying the multi-group tallies. */
    statepointPath: string;
    /** Directory with `model.xml` or the legacy geometry/material/settings XML files. */
    modelDirectory: string;
    /** Energy group edges in eV, finite and strictly increasing (at least two). */
    energyGroups: number[];
    /** Delayed neutron group indices, positive and unique. */
    delayedGroups: number[];
    /** Domains to convert into nuclear-data zones. */
    zones: FfnOpenMcZoneSelection[];
    /** Nuclear-data state name (default `openmc`). */
    stateName?: string;
    /** Scattering matrix order to request (1-6, default 6). */
    scatteringMatrixNumber?: number;
    /** Use prompt nu-fission cross sections. */
    isPrompt?: boolean;
    /** Workspace root used to resolve relative request paths. */
    workingDirectory?: string;
    /** Python interpreter path (resolved through nuke-core when omitted). */
    pythonCommand?: string;
    /** Fixed OpenFOAM `etc/bashrc` sourced before spawning Python. */
    bashrc?: string;
}

/** Minimum, maximum, and mean of one per-group nuclear-data vector. */
export interface FfnOpenMcRange {
    /** Smallest finite value. */
    min: number;
    /** Largest finite value. */
    max: number;
    /** Arithmetic mean. */
    mean: number;
}

/** One converted zone reported by the handoff preview and apply. */
export interface FfnOpenMcZoneSummary {
    /** foamForNuclear zone name. */
    zone: string;
    /** Fuel volume fraction used for the zone. */
    fuelFraction: number;
    /** Number of energy groups. */
    energyGroups: number;
    /** Number of delayed neutron groups. */
    precGroups: number;
    /** Removal cross-section range per energy group. */
    removalXS?: FfnOpenMcRange;
    /** Nu-fission cross-section range per energy group. */
    nuFissionXS?: FfnOpenMcRange;
    /** Diffusion coefficient range per energy group. */
    diffusionCoefficient?: FfnOpenMcRange;
}

/** Read-only handoff preview result. */
export interface FfnOpenMcPreviewResult {
    /** Whether every selected domain was converted. */
    success: boolean;
    /** Nuclear-data state name that an apply would write. */
    stateName?: string;
    /** Requested energy group edges in eV. */
    energyGroups?: number[];
    /** Requested delayed group indices. */
    precGroups?: number[];
    /** Converted zone summaries and ranges. */
    zones: FfnOpenMcZoneSummary[];
    /** Structured findings. */
    findings: FfnFinding[];
    /** Error message on failure. */
    error?: string;
}

/** Handoff apply result; the original project is never overwritten. */
export interface FfnOpenMcApplyResult {
    /** Whether the patched project was written. */
    success: boolean;
    /** Updated project state (adopt it without re-reading the patched file). */
    state?: OpenFOAMCaseState;
    /** Original `.nuke-openfoam` path. */
    projectFile?: string;
    /** Patched `<stem>.openmc.nuke-openfoam` copy. */
    patchedProjectFile?: string;
    /** Converted zone summaries and ranges. */
    zones: FfnOpenMcZoneSummary[];
    /** Structured findings. */
    findings: FfnFinding[];
    /** Paths written by the apply. */
    changedPaths: string[];
    /** Error message on failure. */
    error?: string;
}

/**
 * OpenFOAM Studio backend service contract.
 */
export interface OpenFOAMPatchInfo {
    name: string;
    type: string;
    faces: number;
}

export interface OpenFOAMBoundaryInfo extends OpenFOAMPatchInfo {
    region: string;
    tag: number;
    locked: boolean;
    pair?: { region: string; name: string };
    signature?: string;
}

export interface OpenFOAMCaseOperation extends FfnProbeRequest {
    operation:
        | 'customEnvironment'
        | 'fieldEnvironment'
        | 'buildCustomCase'
        | 'inspectGmsh'
        | 'inspectMesh'
        | 'previewHeating'
        | 'inspectExternal'
        | 'sampleCase'
        | 'sampleInterface'
        | 'prepareFestim'
        | 'casePatches'
        | 'exportRunPatchSurface'
        | 'measureThermalBenchmark'
        | 'measureHeatBudget';
    projectFile?: string;
    gmshSource?: string;
    gmshUnits?: GmshUnits;
    regionalGmsh?: boolean;
    mappedTetrahedra?: boolean;
    runId?: string;
    region?: string;
    patch?: string;
    timeId?: string;
    /** Earlier exact write for a two-write inventory/storage comparison. */
    fromTimeId?: string;
    /** Later exact write for a two-write inventory/storage comparison. */
    toTimeId?: string;
    inlet?: string;
    outlet?: string;
    statepoint?: string;
    meshArtifact?: string;
    /** Exact metric predicate or named set applied to one inspected mesh. */
    selection?: OpenFOAMMeshSelection;
    tallyId?: number;
    score?: OpenMCHeatingMap['score'];
    sourceRate?: number;
    size?: Vector3;
    cells?: Vector3;
    /** Ask `measureHeatBudget` for the per-term signed power histories. */
    includeHeatSeries?: boolean;
    /** Largest accepted history spacing for the integrated energy evaluator, in seconds. */
    maxIntegrationStepS?: number;
    /** Human basis for the integration cadence. */
    integrationCadenceBasis?: string;
}

export interface OpenFOAMSnapshotProducer {
    project: string;
    runId: string;
    timeId: string;
    meshSha256: string;
    heating?: { statepoint: string; tallyId: number; score: string; sourceRate: number };
}

export interface OpenFOAMInterfaceSample {
    time: number;
    fluidWatts: number;
    solidWatts: number;
    imbalanceWatts: number;
}

export type OpenFOAMRemoteTarget = Pick<OpenFOAMRemoteProfile, 'host' | 'mode'>;

export type OpenFOAMRemoteState = 'missing' | 'staged' | 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown';

export interface OpenFOAMRemoteJob {
    state: OpenFOAMRemoteState;
    jobId?: string | null;
    times: string[];
    logTail: string;
    /** Bounded launch observation written by the worker that ran the job. */
    runtime?: import('./openfoam-runtime-provenance').OpenFOAMRuntimeObservationReport;
}

export interface OpenFOAMRemoteRequest extends FfnProbeRequest {
    projectFile: string;
    action: 'check' | 'submit' | 'status' | 'cancel' | 'fetch' | 'cleanup';
    solver?: CustomSolver;
    processes?: number;
    remoteProfile: OpenFOAMRemoteProfile;
    runId?: string;
    timeId?: string;
    /** Effective resolver selection for a submitted launch. */
    runtimeToolchain?: import('./openfoam-runtime-provenance').OpenFOAMRuntimeToolchain;
}

export interface OpenFOAMRemoteResult {
    success: boolean;
    findings: FfnFinding[];
    runId?: string;
    job?: OpenFOAMRemoteJob;
    /** Outcome of a cleanup action: the pre-removal state and whether the attempt directory was removed. */
    cleanup?: { state: OpenFOAMRemoteState; removed: boolean };
    connection?: { openfoamVersion?: string; tools: string[] };
    downloadedTime?: string;
    logFile?: string;
    logTail?: string;
    artifacts?: string[];
}

export interface OpenFOAMCheckpointInventory {
    success: boolean;
    findings: FfnFinding[];
    times: string[];
}

export interface OpenFOAMCaseOperationResult {
    runtime?: { pythonCommand?: string; bashrc?: string; openfoamVersion?: string };
    buildFindings?: FfnFinding[];
    interfaceSeries?: OpenFOAMInterfaceSample[];
    producer?: OpenFOAMSnapshotProducer;
    quality?: {
        maxAspectRatio?: number;
        maxNonOrthogonality?: number;
        maxSkewness?: number;
        minCellVolume?: number;
        maxCellVolume?: number;
    };
    heating?: OpenMCHeatingMap;
    heatMapping?: {
        sourceWatts: number;
        mappedWatts: number;
        unmappedWatts?: number;
        zoneWatts?: Record<string, number>;
        coverage: number;
        cells: number;
    };

    success: boolean;
    artifact?: string;
    findings: FfnFinding[];
    tools?: Record<string, boolean>;
    caseDirectory?: string;
    meshArtifact?: string;
    /** Bounded quality evidence for a successful or retained checked mesh. */
    meshInspection?: OpenFOAMMeshInspection;
    /** Exact finite-cell count for the inspection request's selection. */
    selectedCount?: number;
    inspectionWarning?: string;
    boundaryArtifact?: string;
    boundaries?: OpenFOAMBoundaryInfo[];
    boundarySourceUnits?: GmshUnits;
    boundaryWarning?: string;
    meshRevision?: string;
    regionalGroups?: RegionalGmshGroups;
    cells?: number;
    patches?: OpenFOAMPatchInfo[];
    log?: string;
    logs?: string[];
    /** Structured check failure retained with the owned log and quality evidence. */
    failure?: import('./openfoam-mesh-inspection').OpenFOAMMeshInspectionFailure;
    regions?: FfnRunFieldsResult['regions'];
    previewWarning?: string;
    csv?: string;
    series?: { time: number; values: Record<string, number> }[];
    solverFluxSamples?: number;
    foamFile?: string;
    /** Two-layer conduction measurement for the independent thermal evaluator. */
    thermalBenchmark?: import('./openfoam-thermal-benchmark').OpenFOAMThermalBenchmarkMeasurement;
    /** Raw heat-budget measurements from attempt-owned fields and heat reports. */
    thermalBudget?: import('./openfoam-thermal-budget').OpenFOAMThermalBudgetMeasurement;
    /** Per-term signed power histories for the integrated joule evaluator. */
    thermalSeries?: import('./openfoam-thermal-integration').OpenFOAMThermalEnergySeries;
}

export interface OpenFOAMStudioBackendService {
    remoteJob?(request: OpenFOAMRemoteRequest): Promise<OpenFOAMRemoteResult>;
    listRunCheckpoints?(request: FfnSavedRunRequest): Promise<OpenFOAMCheckpointInventory>;
    listRemoteCheckpoints?(request: FfnSavedRunRequest): Promise<OpenFOAMCheckpointInventory>;
    customCase?(request: OpenFOAMCaseOperation): Promise<OpenFOAMCaseOperationResult>;
    /** Probe foamForNuclear, OpenFOAM, GeN-Foam, foamlib, MPI, and OpenMC. */
    checkEnvironment(request?: FfnProbeRequest): Promise<FfnEnvironmentStatus>;
    /** Resolve the installer and selected interpreter without spawning Python. */
    getToolchainInstaller?(): Promise<OpenFOAMToolchainInstaller>;
    readRunEngineeringInputs?(request: FfnSavedRunRequest): Promise<FfnRunEngineeringInputs>;
    compareRunInputs?(request: FfnSavedRunRequest & { referenceId: string }): Promise<FfnRunInputComparison>;
    listSavedRuns?(projectFile: string): Promise<ListSavedFfnRunsResult>;
    /** Rename or annotate one saved attempt without touching its input or case. */
    updateRunDisplay(request: UpdateFfnRunDisplayRequest): Promise<FfnRunDisplayResult>;
    exportRunTemperature?(request: FfnRunTemperatureRequest): Promise<FfnRunTemperatureResult>;
    listRunFields?(request: FfnSavedRunRequest): Promise<FfnRunFieldsResult>;
    exportRunFrame?(request: FfnRunFrameRequest): Promise<FfnRunFieldResult>;
    /** Generate or reuse one bounded isosurface or inlet streamline artifact. */
    exportRunDerivedView?(request: FfnDerivedViewRequest): Promise<FfnDerivedViewResult>;
    sampleRun?(request: FfnRunSampleRequest): Promise<FfnRunSampleResult>;
    profileRun(request: FfnRunLineRequest): Promise<FfnRunLineResult>;
    measureRunPatch(request: FfnRunPatchMeasurementRequest): Promise<FfnRunPatchMeasurementResult>;
    measureSurfaceHistory(request: FfnSurfaceHistoryRequest): Promise<FfnSurfaceHistoryResult>;
    exportRunField?(request: FfnRunFieldRequest): Promise<FfnRunFieldResult>;
    summarizeRunModel?(request: FfnSavedRunRequest): Promise<FfnModelRunMetrics>;
    createSweep?(request: CreateFfnSweepRequest): Promise<FfnSweepResult>;
    listSweeps?(projectFile: string): Promise<ListFfnSweepsResult>;
    startSweepVariant?(request: StartFfnSweepVariantRequest): Promise<RunFfnStreamStartResult>;
    verifySweep?(request: import('./openfoam-sweep').SweepVerificationRequest): Promise<import('./openfoam-sweep').SweepVerificationResult>;
    exportSweep?(request: FfnSweepExportRequest): Promise<FfnSweepExportResult>;

    /** Write one engineering-report HTML/JSON pair beside an owned attempt or sweep. */
    writeEngineeringReport?(
        request: import('./openfoam-benchmark').OpenFOAMEngineeringReportWriteRequest
    ): Promise<import('./openfoam-benchmark').OpenFOAMEngineeringReportWriteResult>;

    /** Read one bounded page of residual and Courant history from an owned attempt log. */
    readRunHistory?(
        request: import('./openfoam-history').OpenFOAMHistoryReadRequest
    ): Promise<import('./openfoam-history').OpenFOAMHistoryReadResult>;

    /** List the fixed foamForNuclear solver catalog. */
    listSolvers(request?: FfnProbeRequest): Promise<ListFfnSolversResult>;

    /** List guided, buildable reactor/fuel templates, and reference-only entries. */
    listTutorials(request?: FfnProbeRequest): Promise<ListFfnTutorialsResult>;

    /** Build a fixed template case through the foamForNuclear Python API. */
    buildCase(request: BuildFfnCaseRequest): Promise<BuildFfnCaseResult>;

    /** Run an existing `.nuke-openfoam` project. */
    runCase(request: RunFfnCaseRequest): Promise<RunFfnCaseResult>;

    /** Summarize an existing case directory and solver log. */
    summarizeResults(request: SummarizeFfnResultsRequest): Promise<SummarizeFfnResultsResult>;

    /** Preview an OpenMC statepoint to FFN nuclear-data handoff without writing. */
    previewOpenMcNuclearData(request: FfnOpenMcHandoffRequest): Promise<FfnOpenMcPreviewResult>;

    /** Apply the handoff and write a patched `.nuke-openfoam` copy. */
    applyOpenMcNuclearData(request: FfnOpenMcHandoffRequest): Promise<FfnOpenMcApplyResult>;

    /**
     * Start a streaming run and return a job id.
     *
     * Optional so existing frontend proxies keep compiling; the Node service
     * always implements it. Poll {@link OpenFOAMStudioBackendService.runCaseStreamEvents}
     * and call {@link OpenFOAMStudioBackendService.cancelRun} to stop it.
     */
    runCaseStream?(request: RunFfnCaseRequest): Promise<RunFfnStreamStartResult>;

    /** Return bounded events after a sequence cursor for one streaming job. */
    runCaseStreamEvents?(request: RunFfnStreamEventsRequest): Promise<RunFfnStreamEventsResult>;

    /** Kill a running job's process group. Accepts a job id or `{ jobId }`. */
    cancelRun?(request: string | CancelFfnRunRequest): Promise<CancelFfnRunResult>;

    /** List OpenMC cells, materials, and universes for the handoff dialog. */
    discoverOpenMcDomains?(request: DiscoverFfnOpenMcDomainsRequest): Promise<DiscoverFfnOpenMcDomainsResult>;

    /** Preview a managed copy of an imported external case without writing. */
    previewCaseCopy?(request: OpenFOAMCaseCopyPreviewRequest): Promise<OpenFOAMCaseCopyPreviewResult>;

    /** Create the previewed managed copy in a new destination. */
    createCaseCopy?(request: OpenFOAMCaseCopyRequest): Promise<OpenFOAMCaseCopyResult>;

    /** Preview one reversible controlDict edit in an owned copy. */
    previewCaseEdit?(request: OpenFOAMCaseEditPreviewRequest): Promise<OpenFOAMCaseEditPreviewResult>;

    /** Apply the previewed edit after rechecking the copy revision and hash. */
    applyCaseEdit?(request: OpenFOAMCaseEditApplyRequest): Promise<OpenFOAMCaseEditApplyResult>;

    /** Restore the one recoverable previous controlDict revision. */
    restoreCaseEdit?(request: OpenFOAMCaseEditRestoreRequest): Promise<OpenFOAMCaseEditRestoreResult>;

    /** List registered manifests and bounded detected OpenFOAM trees. */
    listToolchains?(): Promise<OpenFOAMToolchainListResult>;

    /** Register an existing canonical `etc/bashrc`; never builds or runs it. */
    registerToolchain?(request: OpenFOAMToolchainRegisterRequest): Promise<OpenFOAMToolchainRegisterResult>;

    /** Probe one registered toolchain and persist versions, health, and time. */
    validateToolchain?(request: OpenFOAMToolchainIdRequest): Promise<OpenFOAMToolchainValidateResult>;

    /** Remove one registered manifest that is not current. */
    removeToolchain?(request: OpenFOAMToolchainIdRequest): Promise<OpenFOAMToolchainOperationResult>;

    /** Set or clear the provider current pointer. */
    setCurrentToolchain?(request: OpenFOAMToolchainCurrentRequest): Promise<OpenFOAMToolchainCurrentResult>;

    /** Resolve explicit, project, preference, then current by opaque id. */
    resolveToolchain?(request: OpenFOAMToolchainResolveOptions): Promise<OpenFOAMToolchainResolveResult>;
}
