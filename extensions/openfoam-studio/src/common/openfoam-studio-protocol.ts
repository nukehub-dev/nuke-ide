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
import type { OpenFOAMSample } from './openfoam-sampling';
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
}

/** Written custom fields can be inspected after the solver process has stopped. */
export function hasStoppedCustomCase(run?: SavedFfnRun): run is SavedFfnRun & { caseDirectory: string } {
    return run?.templateId === 'custom' && run.status !== 'running' && !!run.caseDirectory;
}

export interface ListSavedFfnRunsResult {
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
    times: FfnRunFieldTime[];
}

export interface FfnRunFieldsResult {
    success: boolean;
    regions: FfnRunFieldRegion[];
    findings: FfnFinding[];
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

export const FFN_MODEL_METRIC_IDS = [
    'coolantInletTemperature',
    'coolantOutletTemperature',
    'coolantTemperatureRise',
    'fullCorePower',
    'wedgeTargetPower',
    'wedgeFuelPinPower',
    'peakFuelTemperature',
    'peakRodDisplacement'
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
        | 'previewHeating'
        | 'inspectExternal'
        | 'sampleCase'
        | 'sampleInterface'
        | 'prepareFestim'
        | 'casePatches';
    projectFile?: string;
    gmshSource?: string;
    gmshUnits?: GmshUnits;
    regionalGmsh?: boolean;
    mappedTetrahedra?: boolean;
    runId?: string;
    region?: string;
    timeId?: string;
    inlet?: string;
    outlet?: string;
    statepoint?: string;
    meshArtifact?: string;
    tallyId?: number;
    score?: OpenMCHeatingMap['score'];
    sourceRate?: number;
    size?: Vector3;
    cells?: Vector3;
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
}

export interface OpenFOAMRemoteRequest extends FfnProbeRequest {
    projectFile: string;
    action: 'check' | 'submit' | 'status' | 'cancel' | 'fetch';
    solver?: CustomSolver;
    processes?: number;
    remoteProfile: OpenFOAMRemoteProfile;
    runId?: string;
    timeId?: string;
}

export interface OpenFOAMRemoteResult {
    success: boolean;
    findings: FfnFinding[];
    runId?: string;
    job?: OpenFOAMRemoteJob;
    connection?: { openfoamVersion?: string; tools: string[] };
    downloadedTime?: string;
    logFile?: string;
    logTail?: string;
    artifacts?: string[];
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
    findings: FfnFinding[];
    tools?: Record<string, boolean>;
    caseDirectory?: string;
    meshArtifact?: string;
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
    regions?: FfnRunFieldsResult['regions'];
    previewWarning?: string;
    csv?: string;
    series?: { time: number; values: Record<string, number> }[];
    solverFluxSamples?: number;
    foamFile?: string;
}

export interface OpenFOAMStudioBackendService {
    remoteJob?(request: OpenFOAMRemoteRequest): Promise<OpenFOAMRemoteResult>;
    customCase?(request: OpenFOAMCaseOperation): Promise<OpenFOAMCaseOperationResult>;
    /** Probe foamForNuclear, OpenFOAM, GeN-Foam, foamlib, MPI, and OpenMC. */
    checkEnvironment(request?: FfnProbeRequest): Promise<FfnEnvironmentStatus>;
    listSavedRuns?(projectFile: string): Promise<ListSavedFfnRunsResult>;
    /** Rename or annotate one saved attempt without touching its input or case. */
    updateRunDisplay(request: UpdateFfnRunDisplayRequest): Promise<FfnRunDisplayResult>;
    exportRunTemperature?(request: FfnRunTemperatureRequest): Promise<FfnRunTemperatureResult>;
    listRunFields?(request: FfnSavedRunRequest): Promise<FfnRunFieldsResult>;
    exportRunFrame?(request: FfnRunFrameRequest): Promise<FfnRunFieldResult>;
    sampleRun?(request: FfnRunSampleRequest): Promise<FfnRunSampleResult>;
    profileRun(request: FfnRunLineRequest): Promise<FfnRunLineResult>;
    measureRunPatch(request: FfnRunPatchMeasurementRequest): Promise<FfnRunPatchMeasurementResult>;
    exportRunField?(request: FfnRunFieldRequest): Promise<FfnRunFieldResult>;
    summarizeRunModel?(request: FfnSavedRunRequest): Promise<FfnModelRunMetrics>;
    createSweep?(request: CreateFfnSweepRequest): Promise<FfnSweepResult>;
    listSweeps?(projectFile: string): Promise<ListFfnSweepsResult>;
    startSweepVariant?(request: StartFfnSweepVariantRequest): Promise<RunFfnStreamStartResult>;
    exportSweep?(request: FfnSweepExportRequest): Promise<FfnSweepExportResult>;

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
}
