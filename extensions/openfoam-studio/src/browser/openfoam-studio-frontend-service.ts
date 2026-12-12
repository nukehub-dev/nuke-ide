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
    FfnDerivedViewRequest,
    FfnDerivedViewResult,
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
    FfnSurfaceHistoryRequest,
    FfnSurfaceHistoryResult,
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
import type { OpenFOAMToolchainInstaller } from '../common/openfoam-studio-protocol';
import type {
    CreateFfnSweepRequest,
    FfnSweepExportRequest,
    FfnSweepExportResult,
    FfnSweepResult,
    ListFfnSweepsResult,
    StartFfnSweepVariantRequest
} from '../common/openfoam-sweep';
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
import {
    OPENFOAM_BASHRC_PREFERENCE,
    OPENFOAM_MAX_RUN_TIMEOUT_SECONDS,
    OPENFOAM_RUN_TIMEOUT_PREFERENCE
} from './openfoam-studio-preferences';
import { OpenFOAMStateManager } from './openfoam-state-manager';
import { OpenFOAMToolchainService } from './openfoam-toolchain-service';
import { createHistoryParserContext } from '../common/openfoam-history';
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
import type { NukeToolchainFinding } from 'nuke-core/lib/common';

/** Finding returned when a newer backend capability is unavailable. */
function unsupportedCapability(message: string): { severity: 'error'; code: string; message: string; suggestion: string } {
    return {
        severity: 'error',
        code: 'openfoam.unsupported-backend-capability',
        message,
        suggestion: 'Restart the IDE with a matching OpenFOAM Studio backend.'
    };
}

/** Toolchain finding for an older backend without the provider methods. */
function unsupportedToolchainCapability(message: string): NukeToolchainFinding {
    return { severity: 'error', code: 'openfoam.unsupported-backend-capability', message };
}

import type {
    OpenFOAMCaseOperation,
    OpenFOAMCaseOperationResult,
    OpenFOAMRemoteRequest,
    OpenFOAMRemoteResult,
    OpenFOAMCheckpointInventory
} from '../common/openfoam-studio-protocol';

@injectable()
export class OpenFOAMFrontendService implements OpenFOAMStudioBackendService {
    @inject(OpenFOAMStudioBackendServiceToken)
    protected readonly proxy: OpenFOAMStudioBackendService;

    @inject(PreferenceService)
    protected readonly preferences: PreferenceService;

    @inject(OpenFOAMStateManager)
    protected readonly stateManager: OpenFOAMStateManager;

    @inject(OpenFOAMToolchainService)
    protected readonly toolchainService?: OpenFOAMToolchainService;

    // NOTE: the generic toolchain registry is deliberately NOT injected here.
    // The OpenFOAM provider depends on this service, and the registry builds
    // contributions (including that provider) during its own initialization;
    // injecting the registry here recurses at app startup. The dashboard
    // widget, constructed on demand, injects it instead.

    /**
     * Resolve a spawn's explicit overrides, project runtime, project toolchain
     * pin, global bashrc, then the managed current toolchain.
     *
     * An unresolved project pin must not fall through to another toolchain.
     */
    protected async withRuntime<T extends FfnProbeRequest & { projectFile?: string }>(request?: T): Promise<T | undefined> {
        const runtime = await this.stateManager?.getProjectRuntime(request?.projectFile);
        // A failed resolution must fail the spawn; inheriting the ambient
        // OpenFOAM after a lost pin would silently substitute another install.
        const resolution = await this.toolchainService?.resolve(request?.projectFile);
        const resolvedToolchain = resolution?.runtime;
        let bashrc = request?.bashrc ?? runtime?.bashrc;
        let pythonCommand = request?.pythonCommand ?? runtime?.pythonPath;
        const explicitRuntime = bashrc !== undefined || pythonCommand !== undefined;
        if (!explicitRuntime && resolution?.blockedReason !== undefined) {
            throw new Error(resolution.blockedReason);
        }
        if (!explicitRuntime && resolvedToolchain?.provenance === 'project') {
            bashrc = resolvedToolchain.bashrc;
            pythonCommand = resolvedToolchain.pythonCommand;
        }
        if (!bashrc && !pythonCommand) {
            const raw = this.preferences.get(OPENFOAM_BASHRC_PREFERENCE);
            const configured = typeof raw === 'string' ? raw.trim() : '';
            if (configured) {
                // The legacy source-script preference is one explicit override;
                // never mix it with an interpreter from a different toolchain.
                bashrc = configured;
            } else {
                bashrc = resolvedToolchain?.bashrc;
                pythonCommand = resolvedToolchain?.pythonCommand;
            }
        }
        // Run requests (a project file without a saved-attempt id) inherit the
        // configured run timeout unless the caller supplied one; the backend
        // revalidates and caps the value.
        const preferenceTimeout = this.runTimeoutPreferenceSeconds();
        const timeoutSeconds =
            request !== undefined &&
            'projectFile' in request &&
            !('runId' in request) &&
            (request as { timeoutSeconds?: unknown }).timeoutSeconds === undefined
                ? preferenceTimeout
                : undefined;
        if (!bashrc && !pythonCommand && timeoutSeconds === undefined) {
            return request;
        }
        return {
            ...request,
            ...(bashrc ? { bashrc } : {}),
            ...(pythonCommand ? { pythonCommand } : {}),
            ...(timeoutSeconds === undefined ? {} : { timeoutSeconds })
        } as T;
    }

    async listRunCheckpoints(request: FfnSavedRunRequest): Promise<OpenFOAMCheckpointInventory> {
        return (
            (await this.proxy.listRunCheckpoints?.((await this.withRuntime(request))!)) ?? {
                success: false,
                times: [],
                findings: [unsupportedCapability('Local checkpoint inventory requires an updated backend.')]
            }
        );
    }

    async listRemoteCheckpoints(request: FfnSavedRunRequest): Promise<OpenFOAMCheckpointInventory> {
        return (
            (await this.proxy.listRemoteCheckpoints?.((await this.withRuntime(request))!)) ?? {
                success: false,
                times: [],
                findings: [unsupportedCapability('Local checkpoint inventory requires an updated backend.')]
            }
        );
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

    async previewCaseCopy(request: OpenFOAMCaseCopyPreviewRequest): Promise<OpenFOAMCaseCopyPreviewResult> {
        const result = await this.proxy.previewCaseCopy?.(request);
        if (result !== undefined) {
            return result;
        }
        return {
            success: false,
            findings: [unsupportedCapability('Editable copies require an updated backend.')],
            error: 'Editable copies require an updated backend.',
            destination: '',
            projectFile: '',
            caseRoot: 'case',
            sourceName: '',
            inputs: [],
            skipped: [],
            copiedBytes: 0,
            sourceDigest: '',
            manifestDigest: ''
        };
    }

    async createCaseCopy(request: OpenFOAMCaseCopyRequest): Promise<OpenFOAMCaseCopyResult> {
        return (
            (await this.proxy.createCaseCopy?.(request)) ?? {
                success: false,
                findings: [unsupportedCapability('Editable copies require an updated backend.')]
            }
        );
    }

    async previewCaseEdit(request: OpenFOAMCaseEditPreviewRequest): Promise<OpenFOAMCaseEditPreviewResult> {
        return (
            (await this.proxy.previewCaseEdit?.(request)) ?? {
                success: false,
                findings: [unsupportedCapability('Reversible dictionary edits require an updated backend.')]
            }
        );
    }

    async applyCaseEdit(request: OpenFOAMCaseEditApplyRequest): Promise<OpenFOAMCaseEditApplyResult> {
        return (
            (await this.proxy.applyCaseEdit?.(request)) ?? {
                success: false,
                findings: [unsupportedCapability('Reversible dictionary edits require an updated backend.')]
            }
        );
    }

    async restoreCaseEdit(request: OpenFOAMCaseEditRestoreRequest): Promise<OpenFOAMCaseEditRestoreResult> {
        return (
            (await this.proxy.restoreCaseEdit?.(request)) ?? {
                success: false,
                findings: [unsupportedCapability('Reversible dictionary edits require an updated backend.')]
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

    /** Resolve the installer without requiring a successful environment probe. */
    async getToolchainInstaller(): Promise<OpenFOAMToolchainInstaller> {
        try {
            return (await this.proxy.getToolchainInstaller?.()) ?? {};
        } catch {
            return {};
        }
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

    async readRunEngineeringInputs(
        request: FfnSavedRunRequest
    ): Promise<import('../common/openfoam-studio-protocol').FfnRunEngineeringInputs> {
        return (
            (await this.proxy.readRunEngineeringInputs?.(request)) ?? {
                success: false,
                findings: [unsupportedCapability('Saved engineering inputs require an updated backend.')]
            }
        );
    }

    async compareRunInputs(
        request: FfnSavedRunRequest & { referenceId: string }
    ): Promise<import('../common/openfoam-studio-protocol').FfnRunInputComparison> {
        return (
            (await this.proxy.compareRunInputs?.(request)) ?? {
                success: false,
                changes: [],
                findings: [unsupportedCapability('Input comparison requires an updated backend.')]
            }
        );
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

    /** The configured run timeout, validated the same way `withRuntime` uses it. */
    protected runTimeoutPreferenceSeconds(): number | undefined {
        const timeoutPreference = this.preferences.get(OPENFOAM_RUN_TIMEOUT_PREFERENCE);
        return typeof timeoutPreference === 'number' && Number.isFinite(timeoutPreference) && timeoutPreference >= 1
            ? Math.min(Math.floor(timeoutPreference), OPENFOAM_MAX_RUN_TIMEOUT_SECONDS)
            : undefined;
    }

    async createSweep(request: CreateFfnSweepRequest): Promise<FfnSweepResult> {
        // Only the configured run timeout is injected, so the backend freezes
        // it into the sweep plan at creation time. Creation itself spawns
        // nothing, so it must not resolve (or fail on) the project toolchain.
        const timeoutSeconds = request.timeoutSeconds ?? this.runTimeoutPreferenceSeconds();
        const forwarded = timeoutSeconds === undefined ? request : { ...request, timeoutSeconds };
        return (
            (await this.proxy.createSweep?.(forwarded)) ??
            Promise.resolve({ success: false, findings: [unsupportedCapability('Cannot save sweeps.')] })
        );
    }

    listSweeps(projectFile: string): Promise<ListFfnSweepsResult> {
        return this.proxy.listSweeps?.(projectFile) ?? Promise.resolve({ success: true, sweeps: [], findings: [] });
    }

    async startSweepVariant(request: StartFfnSweepVariantRequest): Promise<RunFfnStreamStartResult> {
        // An omitted timeout uses the sweep's frozen timeout rather than the
        // current preference; only when the frozen value cannot be read does
        // withRuntime fall back to injecting the configured preference.
        let effective = request;
        if (request.timeoutSeconds === undefined) {
            try {
                const listed = await this.proxy.listSweeps?.(request.projectFile);
                const frozen = listed?.sweeps.find((sweep) => sweep.id === request.sweepId)?.timeoutSeconds;
                if (frozen !== undefined) {
                    effective = { ...request, timeoutSeconds: frozen };
                }
            } catch {
                effective = request;
            }
        }
        const forwarded = (await this.withRuntime(effective)) ?? effective;
        return (
            this.proxy.startSweepVariant?.(forwarded) ??
            Promise.resolve({ success: false, events: [], findings: [unsupportedCapability('Cannot run sweeps.')] })
        );
    }

    async verifySweep(
        request: import('../common/openfoam-sweep').SweepVerificationRequest
    ): Promise<import('../common/openfoam-sweep').SweepVerificationResult> {
        return (
            (await this.proxy.verifySweep?.((await this.withRuntime(request))!)) ?? {
                success: false,
                findings: [unsupportedCapability('Verification studies require an updated backend.')]
            }
        );
    }

    exportSweep(request: FfnSweepExportRequest): Promise<FfnSweepExportResult> {
        return (
            this.proxy.exportSweep?.(request) ??
            Promise.resolve({ success: false, findings: [unsupportedCapability('Cannot export sweep comparisons.')] })
        );
    }

    writeEngineeringReport(
        request: import('../common/openfoam-benchmark').OpenFOAMEngineeringReportWriteRequest
    ): Promise<import('../common/openfoam-benchmark').OpenFOAMEngineeringReportWriteResult> {
        return (
            this.proxy.writeEngineeringReport?.(request) ??
            Promise.resolve({ success: false, findings: [unsupportedCapability('Engineering reports require an updated backend.')] })
        );
    }

    readRunHistory(
        request: import('../common/openfoam-history').OpenFOAMHistoryReadRequest
    ): Promise<import('../common/openfoam-history').OpenFOAMHistoryReadResult> {
        return (
            this.proxy.readRunHistory?.(request) ??
            Promise.resolve({
                success: false,
                runId: request.runId,
                timeUnit: request.timeUnit ?? 's',
                series: [],
                coverage: {
                    state: 'incomplete',
                    reason: 'log-unreadable',
                    detail: 'The backend does not support run history.',
                    bytesRead: 0
                },
                nextOffset: request.offset ?? 0,
                size: 0,
                done: true,
                context: request.context ?? createHistoryParserContext(request.timeUnit ?? 's'),
                findings: []
            })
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

    async exportRunDerivedView(request: FfnDerivedViewRequest): Promise<FfnDerivedViewResult> {
        return (
            this.proxy.exportRunDerivedView?.((await this.withRuntime(request))!) ??
            Promise.resolve({ success: false, findings: [unsupportedCapability('Cannot generate derived OpenFOAM views.')] })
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

    async measureSurfaceHistory(request: FfnSurfaceHistoryRequest): Promise<FfnSurfaceHistoryResult> {
        return this.proxy.measureSurfaceHistory((await this.withRuntime(request))!);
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

    /**
     * List registered manifests and bounded detected OpenFOAM trees.
     * @returns Descriptors with registered/current flags and structured findings.
     */
    async listToolchains(): Promise<OpenFOAMToolchainListResult> {
        return (
            (await this.proxy.listToolchains?.()) ?? {
                success: false,
                toolchains: [],
                findings: [unsupportedToolchainCapability('OpenFOAM toolchain discovery requires an updated backend.')]
            }
        );
    }

    /**
     * Register one existing OpenFOAM tree by its canonical `etc/bashrc`.
     * @param request - Absolute bashrc selected by the user and optional detail.
     * @returns The stored descriptor; nothing is built or run.
     */
    async registerToolchain(request: OpenFOAMToolchainRegisterRequest): Promise<OpenFOAMToolchainRegisterResult> {
        return (
            (await this.proxy.registerToolchain?.(request)) ?? {
                success: false,
                created: false,
                findings: [unsupportedToolchainCapability('OpenFOAM toolchain registration requires an updated backend.')]
            }
        );
    }

    /**
     * Validate one registered toolchain through the existing environment probe.
     * @param request - Opaque registered id.
     * @returns Health, updated versions, and structured findings.
     */
    async validateToolchain(request: OpenFOAMToolchainIdRequest): Promise<OpenFOAMToolchainValidateResult> {
        return (
            (await this.proxy.validateToolchain?.(request)) ?? {
                success: false,
                findings: [unsupportedToolchainCapability('OpenFOAM toolchain validation requires an updated backend.')]
            }
        );
    }

    /**
     * Remove one registered toolchain that is not current.
     * @param request - Opaque registered id.
     * @returns Whether the manifest was removed.
     */
    async removeToolchain(request: OpenFOAMToolchainIdRequest): Promise<OpenFOAMToolchainOperationResult> {
        return (
            (await this.proxy.removeToolchain?.(request)) ?? {
                success: false,
                findings: [unsupportedToolchainCapability('OpenFOAM toolchain removal requires an updated backend.')]
            }
        );
    }

    /**
     * Set or clear the provider current pointer.
     * @param request - Opaque registered id, or null/empty to clear.
     * @returns The new current id, if any.
     */
    async setCurrentToolchain(request: OpenFOAMToolchainCurrentRequest): Promise<OpenFOAMToolchainCurrentResult> {
        return (
            (await this.proxy.setCurrentToolchain?.(request)) ?? {
                success: false,
                findings: [unsupportedToolchainCapability('Selecting a current OpenFOAM toolchain requires an updated backend.')]
            }
        );
    }

    /**
     * Resolve explicit, project, preference, then current by opaque id.
     * @param request - Logical ids only; never a path.
     * @returns The selected descriptor and provenance.
     */
    async resolveToolchain(request: OpenFOAMToolchainResolveOptions): Promise<OpenFOAMToolchainResolveResult> {
        return (
            (await this.proxy.resolveToolchain?.(request)) ?? {
                success: false,
                findings: [unsupportedToolchainCapability('Resolving an OpenFOAM toolchain requires an updated backend.')]
            }
        );
    }
}
