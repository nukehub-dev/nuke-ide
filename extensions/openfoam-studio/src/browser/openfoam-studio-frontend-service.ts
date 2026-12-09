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
 * pass-through to the Node backend, which spawns the foamForNuclear bridge.
 * The local project runtime and workspace preference supply spawn defaults.
 *
 * @module openfoam-studio/browser
 */

import { injectable, inject } from '@theia/core/shared/inversify';
import { PreferenceService } from '@theia/core/lib/common/preferences';
import type {
    BuildFfnCaseRequest,
    BuildFfnCaseResult,
    CancelFfnRunRequest,
    CancelFfnRunResult,
    DiscoverFfnOpenMcDomainsRequest,
    DiscoverFfnOpenMcDomainsResult,
    FfnEnvironmentStatus,
    FfnModelRunMetrics,
    FfnOpenMcApplyResult,
    FfnOpenMcHandoffRequest,
    FfnOpenMcPreviewResult,
    FfnProbeRequest,
    FfnRunFieldRequest,
    FfnRunFrameRequest,
    FfnRunFieldResult,
    FfnRunLineRequest,
    FfnRunLineResult,
    FfnRunPatchMeasurementRequest,
    FfnRunPatchMeasurementResult,
    FfnRunSampleRequest,
    FfnRunSampleResult,
    FfnRunFieldsResult,
    FfnRunDisplayResult,
    FfnRunTemperatureRequest,
    FfnRunTemperatureResult,
    FfnSavedRunRequest,
    ListFfnSolversResult,
    ListFfnTutorialsResult,
    ListSavedFfnRunsResult,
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
import { OpenFOAMStudioBackendService as OpenFOAMStudioBackendServiceToken } from '../common/openfoam-studio-protocol';
import type {
    CreateFfnSweepRequest,
    FfnSweepExportRequest,
    FfnSweepExportResult,
    FfnSweepResult,
    ListFfnSweepsResult,
    StartFfnSweepVariantRequest
} from '../common/openfoam-sweep';
import { OPENFOAM_BASHRC_PREFERENCE } from './openfoam-studio-preferences';
import { OpenFOAMStateManager } from './openfoam-state-manager';

/** Finding returned when a newer backend capability is unavailable. */
function unsupportedCapability(message: string): { severity: 'error'; code: string; message: string; suggestion: string } {
    return {
        severity: 'error',
        code: 'openfoam.unsupported-backend-capability',
        message,
        suggestion: 'Restart the IDE with a matching OpenFOAM Studio backend.'
    };
}

import type {
    OpenFOAMCaseOperation,
    OpenFOAMCaseOperationResult,
    OpenFOAMRemoteRequest,
    OpenFOAMRemoteResult
} from '../common/openfoam-studio-protocol';

@injectable()
export class OpenFOAMFrontendService implements OpenFOAMStudioBackendService {
    @inject(OpenFOAMStudioBackendServiceToken)
    protected readonly proxy: OpenFOAMStudioBackendService;

    @inject(PreferenceService)
    protected readonly preferences: PreferenceService;

    @inject(OpenFOAMStateManager)
    protected readonly stateManager: OpenFOAMStateManager;

    /** Resolve a spawn's explicit overrides, project runtime and workspace defaults. */
    protected async withRuntime<T extends FfnProbeRequest & { projectFile?: string }>(request?: T): Promise<T | undefined> {
        const runtime = await this.stateManager?.getProjectRuntime(request?.projectFile);
        const raw = this.preferences.get(OPENFOAM_BASHRC_PREFERENCE);
        const configured = typeof raw === 'string' ? raw.trim() : '';
        const bashrc = request?.bashrc ?? runtime?.bashrc ?? configured;
        const pythonCommand = request?.pythonCommand ?? runtime?.pythonPath;
        if (!bashrc && !pythonCommand) {
            return request;
        }
        return { ...request, ...(bashrc ? { bashrc } : {}), ...(pythonCommand ? { pythonCommand } : {}) } as T;
    }

    async remoteJob(request: OpenFOAMRemoteRequest): Promise<OpenFOAMRemoteResult> {
        return (
            (await this.proxy.remoteJob?.((await this.withRuntime(request))!)) ?? {
                success: false,
                findings: [unsupportedCapability('Remote jobs require a matching OpenFOAM backend.')]
            }
        );
    }

    async customCase(request: OpenFOAMCaseOperation): Promise<OpenFOAMCaseOperationResult> {
        return (
            (await this.proxy.customCase?.(request.operation === 'previewHeating' ? request : (await this.withRuntime(request))!)) ?? {
                success: false,
                findings: [unsupportedCapability('Custom OpenFOAM cases require an updated backend.')]
            }
        );
    }

    /**
     * Probe foamForNuclear, OpenFOAM, GeN-Foam, foamlib, and MPI.
     * @param request - Optional interpreter override; omitted to use nuke-core's selection.
     * @returns Environment status with structured findings.
     */
    async checkEnvironment(request?: FfnProbeRequest): Promise<FfnEnvironmentStatus> {
        return this.proxy.checkEnvironment(await this.withRuntime(request));
    }

    /**
     * List the fixed foamForNuclear solver catalog.
     * @param request - Optional interpreter override.
     * @returns Solver descriptors and findings.
     */
    async listSolvers(request?: FfnProbeRequest): Promise<ListFfnSolversResult> {
        return this.proxy.listSolvers(await this.withRuntime(request));
    }

    /**
     * List guided, reactor, and fuel template references.
     * @param request - Optional interpreter override.
     * @returns Template descriptors and findings.
     */
    async listTutorials(request?: FfnProbeRequest): Promise<ListFfnTutorialsResult> {
        return this.proxy.listTutorials(await this.withRuntime(request));
    }

    /**
     * Build a guided case through the foamForNuclear Python API.
     * @param request - Output directory, project name, template, and parameter overrides.
     * @returns Written files, the project state, and findings.
     */
    async buildCase(request: BuildFfnCaseRequest): Promise<BuildFfnCaseResult> {
        return this.proxy.buildCase((await this.withRuntime(request))!);
    }

    /**
     * Run an existing `.nuke-openfoam` project.
     * @param request - Project file, working directory, and optional process override.
     * @returns k-eff, power, log tail, artifacts, and findings.
     */
    async runCase(request: RunFfnCaseRequest): Promise<RunFfnCaseResult> {
        return this.proxy.runCase((await this.withRuntime(request))!);
    }

    listSavedRuns(projectFile: string): Promise<ListSavedFfnRunsResult> {
        return this.proxy.listSavedRuns?.(projectFile) ?? Promise.resolve({ success: true, runs: [], findings: [] });
    }

    async updateRunDisplay(request: UpdateFfnRunDisplayRequest): Promise<FfnRunDisplayResult> {
        return (
            (await this.proxy.updateRunDisplay?.(request)) ?? {
                success: false,
                findings: [unsupportedCapability('The backend does not support renaming saved runs.')]
            }
        );
    }

    createSweep(request: CreateFfnSweepRequest): Promise<FfnSweepResult> {
        return (
            this.proxy.createSweep?.(request) ??
            Promise.resolve({ success: false, findings: [unsupportedCapability('Cannot save sweeps.')] })
        );
    }

    listSweeps(projectFile: string): Promise<ListFfnSweepsResult> {
        return this.proxy.listSweeps?.(projectFile) ?? Promise.resolve({ success: true, sweeps: [], findings: [] });
    }

    async startSweepVariant(request: StartFfnSweepVariantRequest): Promise<RunFfnStreamStartResult> {
        const forwarded = (await this.withRuntime(request)) ?? request;
        return (
            this.proxy.startSweepVariant?.(forwarded) ??
            Promise.resolve({ success: false, events: [], findings: [unsupportedCapability('Cannot run sweeps.')] })
        );
    }

    exportSweep(request: FfnSweepExportRequest): Promise<FfnSweepExportResult> {
        return (
            this.proxy.exportSweep?.(request) ??
            Promise.resolve({ success: false, findings: [unsupportedCapability('Cannot export sweep comparisons.')] })
        );
    }

    async exportRunTemperature(request: FfnRunTemperatureRequest): Promise<FfnRunTemperatureResult> {
        return (
            this.proxy.exportRunTemperature?.((await this.withRuntime(request))!) ??
            Promise.resolve({ success: false, findings: [unsupportedCapability('The backend does not support OpenFOAM field export.')] })
        );
    }

    async listRunFields(request: FfnSavedRunRequest): Promise<FfnRunFieldsResult> {
        return (
            this.proxy.listRunFields?.((await this.withRuntime(request))!) ??
            Promise.resolve({ success: false, regions: [], findings: [unsupportedCapability('Cannot read saved fields.')] })
        );
    }

    async exportRunField(request: FfnRunFieldRequest): Promise<FfnRunFieldResult> {
        return (
            this.proxy.exportRunField?.((await this.withRuntime(request))!) ??
            Promise.resolve({ success: false, findings: [unsupportedCapability('Cannot export saved fields.')] })
        );
    }

    async exportRunFrame(request: FfnRunFrameRequest): Promise<FfnRunFieldResult> {
        return (
            this.proxy.exportRunFrame?.((await this.withRuntime(request))!) ??
            Promise.resolve({ success: false, findings: [unsupportedCapability('Cannot export saved run frames.')] })
        );
    }

    async sampleRun(request: FfnRunSampleRequest): Promise<FfnRunSampleResult> {
        return (
            this.proxy.sampleRun?.((await this.withRuntime(request))!) ??
            Promise.resolve({ success: false, rows: [], findings: [unsupportedCapability('Cannot sample written OpenFOAM fields.')] })
        );
    }

    async profileRun(request: FfnRunLineRequest): Promise<FfnRunLineResult> {
        return this.proxy.profileRun((await this.withRuntime(request))!);
    }

    async measureRunPatch(request: FfnRunPatchMeasurementRequest): Promise<FfnRunPatchMeasurementResult> {
        return this.proxy.measureRunPatch((await this.withRuntime(request))!);
    }

    async summarizeRunModel(request: FfnSavedRunRequest): Promise<FfnModelRunMetrics> {
        return (
            this.proxy.summarizeRunModel?.((await this.withRuntime(request))!) ??
            Promise.resolve({ success: false, metrics: {}, findings: [unsupportedCapability('Cannot read saved model metrics.')] })
        );
    }

    /**
     * Start a streamed solver run.
     * @param request - Same request as the blocking run path.
     * @returns A job id and immediate events, or a structured error.
     */
    async runCaseStream(request: RunFfnCaseRequest): Promise<RunFfnStreamStartResult> {
        if (this.proxy.runCaseStream === undefined) {
            const finding = unsupportedCapability('The backend does not support streamed solver runs.');
            return { success: false, events: [], findings: [finding], error: finding.message };
        }
        return this.proxy.runCaseStream((await this.withRuntime(request))!);
    }

    /**
     * Poll bounded events for one streamed run.
     * @param request - Job id and the last consumed sequence.
     * @returns Status, events, and the next cursor.
     */
    async runCaseStreamEvents(request: RunFfnStreamEventsRequest): Promise<RunFfnStreamEventsResult> {
        if (this.proxy.runCaseStreamEvents === undefined) {
            const finding = unsupportedCapability('The backend does not support streamed solver events.');
            return {
                success: false,
                jobId: request.jobId,
                status: 'unknown',
                events: [],
                nextSequence: request.after ?? 0,
                findings: [finding],
                error: finding.message
            };
        }
        return this.proxy.runCaseStreamEvents(request);
    }

    /**
     * Cancel a streamed solver run.
     * @param request - Job id as a string or `{ jobId }`.
     * @returns Whether the job was found and signalled.
     */
    async cancelRun(request: string | CancelFfnRunRequest): Promise<CancelFfnRunResult> {
        const jobId = typeof request === 'string' ? request : request.jobId;
        if (this.proxy.cancelRun === undefined) {
            const finding = unsupportedCapability('The backend does not support cancelling streamed runs.');
            return {
                success: false,
                jobId,
                found: false,
                cancelled: false,
                status: 'unknown',
                findings: [finding],
                error: finding.message
            };
        }
        return this.proxy.cancelRun(request);
    }

    /**
     * Discover OpenMC cell/material/universe candidates for the handoff dialog.
     * @param request - Model directory, statepoint, and workspace root.
     * @returns Candidate domains, the supplying file, and findings.
     */
    async discoverOpenMcDomains(request: DiscoverFfnOpenMcDomainsRequest): Promise<DiscoverFfnOpenMcDomainsResult> {
        if (this.proxy.discoverOpenMcDomains === undefined) {
            const finding = unsupportedCapability('The backend does not support OpenMC domain discovery.');
            return { success: false, domains: [], findings: [finding], error: finding.message };
        }
        return this.proxy.discoverOpenMcDomains((await this.withRuntime(request))!);
    }

    /**
     * Summarize an existing case directory and solver log.
     * @param request - Case directory and optional explicit log file.
     * @returns k-eff, power, residuals, artifacts, and findings.
     */
    async summarizeResults(request: SummarizeFfnResultsRequest): Promise<SummarizeFfnResultsResult> {
        return this.proxy.summarizeResults((await this.withRuntime(request))!);
    }

    /**
     * Preview an OpenMC statepoint to FFN nuclear-data handoff.
     * @param request - Project, statepoint, model, group vectors, and zone selections.
     * @returns Zone summaries, ranges, and findings; writes nothing.
     */
    async previewOpenMcNuclearData(request: FfnOpenMcHandoffRequest): Promise<FfnOpenMcPreviewResult> {
        return this.proxy.previewOpenMcNuclearData((await this.withRuntime(request))!);
    }

    /**
     * Apply the handoff to a patched `.nuke-openfoam` copy.
     * @param request - Same handoff request used for the preview.
     * @returns Updated state, patched project path, zone summaries, and findings.
     */
    async applyOpenMcNuclearData(request: FfnOpenMcHandoffRequest): Promise<FfnOpenMcApplyResult> {
        return this.proxy.applyOpenMcNuclearData((await this.withRuntime(request))!);
    }
}
