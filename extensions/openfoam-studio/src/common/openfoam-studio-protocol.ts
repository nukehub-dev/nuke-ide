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

import type { OpenFOAMCaseState, OpenFOAMFinding } from './openfoam-state-schema';
import { OPENFOAM_STATE_SCHEMA_VERSION } from './openfoam-state-schema';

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
    /** Whether `foamlib` imports. */
    foamlibAvailable?: boolean;
    /** Installed foamlib distribution version. */
    foamlibVersion?: string;
    /** Whether `mpirun` is on PATH. */
    mpiAvailable: boolean;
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
}

/** Guided-case parameter overrides. */
export interface FfnBuildParameters {
    /** Slab height in metres. */
    length?: number;
    /** Cross-section width and depth in metres. */
    crossSection?: [number, number];
    /** Axial cell count. */
    cells?: number;
    /** End time in seconds. */
    endTime?: number;
    /** Time step in seconds. */
    deltaT?: number;
    /** Write interval. */
    writeInterval?: number;
    /** Fuel fraction. */
    fuelFraction?: number;
    /** MPI process count. */
    processes?: number;
}

/** Request to build a guided case through the FFN Python API. */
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
    /** Absolute `.nuke-openfoam` path. */
    projectFile: string;
    /** Working directory for the bridge process. */
    workingDirectory?: string;
    /** MPI process count override. */
    processes?: number;
    /** Python interpreter path (resolved through nuke-core when omitted). */
    pythonCommand?: string;
}

/** Result of a solver run. */
export interface RunFfnCaseResult {
    /** Whether the solver completed and produced a finite k-eff. */
    success: boolean;
    /** Effective multiplication factor. */
    keff?: number;
    /** Reported thermal power when present. */
    power?: number;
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

/** Request to summarize an existing case directory. */
export interface SummarizeFfnResultsRequest {
    /** Absolute case directory. */
    caseDirectory: string;
    /** Explicit log path (defaults to `log.GeN-Foam`). */
    logFile?: string;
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
export interface OpenFOAMStudioBackendService {
    /** Probe foamForNuclear, OpenFOAM, GeN-Foam, foamlib, and MPI. */
    checkEnvironment(request?: FfnProbeRequest): Promise<FfnEnvironmentStatus>;

    /** List the fixed foamForNuclear solver catalog. */
    listSolvers(request?: FfnProbeRequest): Promise<ListFfnSolversResult>;

    /** List guided, reactor, and fuel template references. */
    listTutorials(request?: FfnProbeRequest): Promise<ListFfnTutorialsResult>;

    /** Build a guided case through the foamForNuclear Python API. */
    buildCase(request: BuildFfnCaseRequest): Promise<BuildFfnCaseResult>;

    /** Run an existing `.nuke-openfoam` project. */
    runCase(request: RunFfnCaseRequest): Promise<RunFfnCaseResult>;

    /** Summarize an existing case directory and solver log. */
    summarizeResults(request: SummarizeFfnResultsRequest): Promise<SummarizeFfnResultsResult>;

    /** Preview an OpenMC statepoint to FFN nuclear-data handoff without writing. */
    previewOpenMcNuclearData(request: FfnOpenMcHandoffRequest): Promise<FfnOpenMcPreviewResult>;

    /** Apply the handoff and write a patched `.nuke-openfoam` copy. */
    applyOpenMcNuclearData(request: FfnOpenMcHandoffRequest): Promise<FfnOpenMcApplyResult>;
}
