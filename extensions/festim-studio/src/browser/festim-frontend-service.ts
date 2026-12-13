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
 * FESTIM Frontend Service (stub)
 *
 * UI-side wrapper around the {@link FestimBackendService} RPC proxy. The
 * service performs no physics logic itself: validation, codegen, run, cancel,
 * and health checks are pass-throughs to the backend, and environment changes
 * are forwarded from {@link NukeCoreService} for the interpreter selected in
 * Nuke Core. A lazy {@link getPythonCommand} is exposed for future script
 * preview work; nothing here resolves an interpreter directly.
 *
 * @module festim-studio/browser
 */

import { injectable, inject } from '@theia/core/shared/inversify';
import { Event } from '@theia/core/lib/common/event';
import type { NukeEnvironmentChangedEvent } from 'nuke-core/lib/common/nuke-core-protocol';
import { NukeCoreService } from 'nuke-core/lib/common';
import type {
    CancelJobRequest,
    CfdHandoffApplyResult,
    CfdHandoffPreviewResult,
    CfdHandoffRequest,
    FestimBackendService,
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
import { FestimBackendService as FestimBackendServiceToken } from '../common/festim-protocol';

@injectable()
export class FestimFrontendService implements FestimBackendService {
    @inject(FestimBackendServiceToken)
    protected readonly proxy: FestimBackendService;

    @inject(NukeCoreService)
    protected readonly nukeCoreService: NukeCoreService;

    /**
     * Environment change stream, forwarded from {@link NukeCoreService} so
     * widgets and status surfaces can refresh when the interpreter changes.
     */
    get onEnvironmentChanged(): Event<NukeEnvironmentChangedEvent> {
        return this.nukeCoreService.onEnvironmentChanged;
    }

    /**
     * Validate the current state via the backend.
     * @param request - Validation request carrying the state to check.
     * @returns Backend validation result.
     */
    validate(request: ValidateRequest): Promise<ValidateResult> {
        return this.proxy.validate(request);
    }

    /**
     * Alias of {@link validate} matching the state-manager naming.
     * @param request - Validation request carrying the state to check.
     * @returns Backend validation result.
     */
    validateState(request: ValidateRequest): Promise<ValidateResult> {
        return this.validate(request);
    }

    /**
     * Persist the project file through the backend.
     * @param request - Target path and complete state.
     * @returns Save result.
     */
    saveProject(request: SaveProjectRequest): Promise<SaveProjectResult> {
        return this.proxy.saveProject(request);
    }

    /**
     * Generate the standalone `model.py` from a state snapshot.
     * @param request - Codegen request carrying the state and output location.
     * @returns Codegen result with generated paths and a skipped-sections report.
     */
    generateModelPy(request: GenerateModelPyRequest): Promise<GenerateModelPyResult> {
        return this.proxy.generateModelPy(request);
    }

    /**
     * Run a generated case in the backend job layer.
     * @param request - Run request carrying the working directory and script.
     * @returns Run result with exit code, tails, and log path.
     */
    runCase(request: RunCaseRequest): Promise<RunCaseResult> {
        return this.proxy.runCase(request);
    }

    /**
     * Cancel an in-flight backend job.
     * @param request - Cancellation request carrying the job id.
     * @returns Whether the job was cancelled.
     */
    cancelJob(request: CancelJobRequest): Promise<boolean> {
        return this.proxy.cancelJob(request);
    }

    /**
     * Run a bounded derivative-free fit through the backend.
     * @param request - Fit parameters, measured CSV, target export, and budgets.
     * @returns Best parameters, history, curves, and artifact references.
     */
    fitCase(request: FitCaseRequest): Promise<FitCaseResult> {
        return this.proxy.fitCase(request);
    }

    /**
     * Read the latest streamed progress for a fit job.
     * @param request - Job id used for the fit request.
     * @returns Latest progress record (status `unknown` for an expired id).
     */
    fitCaseProgress(request: FitCaseProgressRequest): Promise<FitCaseProgress> {
        return this.proxy.fitCaseProgress(request);
    }

    /**
     * Probe the configured Python environment.
     * @param request - Optional health-check probe request.
     * @returns Environment health result.
     */
    healthCheck(request?: HealthCheckRequest): Promise<HealthCheckResult> {
        return this.proxy.healthCheck(request);
    }

    /**
     * List/search materials from the optional h_transport_materials database.
     * @param request - Optional name query and row limit.
     * @returns Material summaries or a structured missing-package result.
     */
    listHtmMaterials(request: HtmListRequest): Promise<HtmListResult> {
        return this.proxy.listHtmMaterials(request);
    }

    /**
     * List one upstream material's property entries.
     * @param request - Upstream material name.
     * @returns Every diffusivity/solubility/permeability entry with citations.
     */
    listHtmProperties(request: HtmPropertiesRequest): Promise<HtmPropertiesResult> {
        return this.proxy.listHtmProperties(request);
    }

    /**
     * Build a material card from explicitly selected upstream entries.
     * @param request - Material name plus selected diffusivity/solubility ids.
     * @returns A complete card, or an ambiguity error listing the candidates.
     */
    getHtmMaterialCard(request: HtmMaterialCardRequest): Promise<HtmMaterialCardResult> {
        return this.proxy.getHtmMaterialCard(request);
    }

    /**
     * Preview the OpenMC-to-source handoff via the backend (read-only).
     * @param request - Handoff preview request carrying the state and tally selection.
     * @returns Handoff preview result with findings and the model patch text.
     */
    previewOpenMcHandoff(request: OpenMcHandoffPreviewRequest): Promise<OpenMcHandoffPreviewResult> {
        return this.proxy.previewOpenMcHandoff(request);
    }

    /**
     * Apply the OpenMC-to-source handoff via the backend (declare-only writes).
     * @param request - Handoff apply request carrying the working directory.
     * @returns Handoff apply result with the written paths.
     */
    applyOpenMcHandoff(request: OpenMcHandoffApplyRequest): Promise<OpenMcHandoffApplyResult> {
        return this.proxy.applyOpenMcHandoff(request);
    }

    /**
     * Preview the same-mesh CFD field handoff via the backend (read-only).
     * @param request - CFD import request carrying the case, field mapping, and diffusivity options.
     * @returns Case inspection, mapped field ranges, findings, and planned changes.
     */
    previewCfdHandoff(request: CfdHandoffRequest): Promise<CfdHandoffPreviewResult> {
        return this.proxy.previewCfdHandoff(request);
    }

    /**
     * Apply the same-mesh CFD field handoff via the backend.
     * @param request - CFD import request carrying the working directory.
     * @returns The written paths and the updated case state.
     */
    applyCfdHandoff(request: CfdHandoffRequest): Promise<CfdHandoffApplyResult> {
        return this.proxy.applyCfdHandoff(request);
    }

    /**
     * Lazily resolve the selected interpreter through Nuke Core.
     *
     * Kept as a pass-through so future script preview work runs through the
     * shared environment detection instead of hard-coding an interpreter.
     * @returns The resolved Python command, or `undefined` when unconfigured.
     */
    getPythonCommand(): Promise<string | undefined> {
        return this.nukeCoreService.getPythonCommand();
    }
}
