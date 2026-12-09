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
 * OpenFOAM Studio frontend service.
 *
 * UI-side wrapper around the {@link OpenFOAMStudioBackendService} RPC proxy.
 * The service performs no physics or case-building logic: every method is a
 * pass-through to the Node backend, which resolves the interpreter through
 * nuke-core and spawns the foamForNuclear bridge.
 *
 * @module openfoam-studio/browser
 */

import { injectable, inject } from '@theia/core/shared/inversify';
import type {
    BuildFfnCaseRequest,
    BuildFfnCaseResult,
    FfnEnvironmentStatus,
    FfnOpenMcApplyResult,
    FfnOpenMcHandoffRequest,
    FfnOpenMcPreviewResult,
    FfnProbeRequest,
    ListFfnSolversResult,
    ListFfnTutorialsResult,
    OpenFOAMStudioBackendService,
    RunFfnCaseRequest,
    RunFfnCaseResult,
    SummarizeFfnResultsRequest,
    SummarizeFfnResultsResult
} from '../common/openfoam-studio-protocol';
import { OpenFOAMStudioBackendService as OpenFOAMStudioBackendServiceToken } from '../common/openfoam-studio-protocol';

@injectable()
export class OpenFOAMFrontendService implements OpenFOAMStudioBackendService {
    @inject(OpenFOAMStudioBackendServiceToken)
    protected readonly proxy: OpenFOAMStudioBackendService;

    /**
     * Probe foamForNuclear, OpenFOAM, GeN-Foam, foamlib, and MPI.
     * @param request - Optional interpreter override; omitted to use nuke-core's selection.
     * @returns Environment status with structured findings.
     */
    checkEnvironment(request?: FfnProbeRequest): Promise<FfnEnvironmentStatus> {
        return this.proxy.checkEnvironment(request);
    }

    /**
     * List the fixed foamForNuclear solver catalog.
     * @param request - Optional interpreter override.
     * @returns Solver descriptors and findings.
     */
    listSolvers(request?: FfnProbeRequest): Promise<ListFfnSolversResult> {
        return this.proxy.listSolvers(request);
    }

    /**
     * List guided, reactor, and fuel template references.
     * @param request - Optional interpreter override.
     * @returns Template descriptors and findings.
     */
    listTutorials(request?: FfnProbeRequest): Promise<ListFfnTutorialsResult> {
        return this.proxy.listTutorials(request);
    }

    /**
     * Build a guided case through the foamForNuclear Python API.
     * @param request - Output directory, project name, template, and parameter overrides.
     * @returns Written files, the project state, and findings.
     */
    buildCase(request: BuildFfnCaseRequest): Promise<BuildFfnCaseResult> {
        return this.proxy.buildCase(request);
    }

    /**
     * Run an existing `.nuke-openfoam` project.
     * @param request - Project file, working directory, and optional process override.
     * @returns k-eff, power, log tail, artifacts, and findings.
     */
    runCase(request: RunFfnCaseRequest): Promise<RunFfnCaseResult> {
        return this.proxy.runCase(request);
    }

    /**
     * Summarize an existing case directory and solver log.
     * @param request - Case directory and optional explicit log file.
     * @returns k-eff, power, residuals, artifacts, and findings.
     */
    summarizeResults(request: SummarizeFfnResultsRequest): Promise<SummarizeFfnResultsResult> {
        return this.proxy.summarizeResults(request);
    }

    /**
     * Preview an OpenMC statepoint to FFN nuclear-data handoff.
     * @param request - Project, statepoint, model, group vectors, and zone selections.
     * @returns Zone summaries, ranges, and findings; writes nothing.
     */
    previewOpenMcNuclearData(request: FfnOpenMcHandoffRequest): Promise<FfnOpenMcPreviewResult> {
        return this.proxy.previewOpenMcNuclearData(request);
    }

    /**
     * Apply the handoff to a patched `.nuke-openfoam` copy.
     * @param request - Same handoff request used for the preview.
     * @returns Updated state, patched project path, zone summaries, and findings.
     */
    applyOpenMcNuclearData(request: FfnOpenMcHandoffRequest): Promise<FfnOpenMcApplyResult> {
        return this.proxy.applyOpenMcNuclearData(request);
    }
}
