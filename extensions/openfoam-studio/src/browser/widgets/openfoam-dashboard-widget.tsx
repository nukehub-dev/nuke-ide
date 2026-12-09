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
 * OpenFOAM Studio dashboard.
 *
 * One scrollable surface: the foamForNuclear environment, the guided
 * one-group slab form with read-only reactor and fuel references, the built
 * materials and nuclear-data summary, the solver run, and the results
 * summary. All backend work goes through {@link OpenFOAMFrontendService}; the
 * widget never builds dictionaries, resolves interpreters, or runs a shell
 * command. Run and result artifacts open through the Theia opener chain.
 *
 * @module openfoam-studio/browser/widgets
 */

import * as React from '@theia/core/shared/react';
import { injectable, inject, postConstruct } from '@theia/core/shared/inversify';
import { ReactWidget } from '@theia/core/lib/browser/widgets/react-widget';
import { OpenerService } from '@theia/core/lib/browser/opener-service';
import { URI } from '@theia/core/lib/common/uri';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import {
    NukeBadge,
    NukeEmptyState,
    NukeFormRow,
    NukePanel,
    NukeSection,
    NukeSelect,
    Tooltip
} from 'nuke-essentials/lib/theme/browser/components';
import type { NukeSelectOption } from 'nuke-essentials/lib/theme/browser/components';
import type {
    BuildFfnCaseResult,
    FfnEnvironmentStatus,
    FfnFinding,
    FfnOpenMcApplyResult,
    ListFfnTutorialsResult,
    OpenFOAMCaseState,
    RunFfnCaseResult,
    SummarizeFfnResultsResult
} from '../../common/openfoam-studio-protocol';
import { OpenFOAMFrontendService } from '../openfoam-studio-frontend-service';
import {
    artifactDisplay,
    artifactOpenLabel,
    buildCaseGate,
    buildGuidedCaseRequest,
    createDefaultOpenFOAMForm,
    defaultOutputDirectory,
    describeEnvironment,
    describeRunReadiness,
    environmentLabel,
    environmentTone,
    formatKeff,
    formatMissingLabels,
    formatPower,
    formatResidualRows,
    guidedCaseParameters,
    invalidFormFields,
    OPENFOAM_GUIDED_TEMPLATE_ID,
    partitionTemplates,
    runCaseGate,
    runSweepGate,
    summarizeGate,
    summarizeNuclearData,
    targetProjectFile,
    validateOpenFOAMForm
} from './openfoam-dashboard-model';
import type { OpenFOAMDashboardForm, ReadinessTone } from './openfoam-dashboard-model';
import { OpenFOAMOpenMcHandoffDialog } from './openfoam-openmc-handoff-dialog';
import { openMcHandoffGate } from './openfoam-openmc-handoff-model';
import {
    buildSweepPlan,
    compareSweepRuns,
    formatSweepDeltaKeff,
    formatSweepValue,
    OPENFOAM_SWEEP_PARAMETER_OPTIONS,
    sweepBuildRequest,
    sweepStatusLabel,
    sweepStatusTone
} from './openfoam-sweep-model';
import type { OpenFOAMSweepOutcome, OpenFOAMSweepParameter, OpenFOAMSweepPlan } from './openfoam-sweep-model';

/** Widget id registered with the Theia `WidgetManager`. */
export const OPENFOAM_DASHBOARD_WIDGET_ID = 'openfoam-dashboard';

/** Action-gate shape shared by the header buttons. */
interface HeaderAction {
    label: string;
    icon: string;
    primary?: boolean;
    busy: boolean;
    enabled: boolean;
    reason?: string;
    run: () => Promise<void>;
}

/** Inline status message shown under the header. */
interface StatusMessage {
    tone: 'info' | 'error';
    text: string;
}

@injectable()
export class OpenFOAMDashboardWidget extends ReactWidget {
    static readonly ID = OPENFOAM_DASHBOARD_WIDGET_ID;
    static readonly LABEL = 'OpenFOAM Studio';

    @inject(OpenFOAMFrontendService)
    protected readonly frontendService: OpenFOAMFrontendService;

    @inject(OpenerService)
    protected readonly openerService: OpenerService;

    @inject(WorkspaceService)
    protected readonly workspaceService: WorkspaceService;

    /** Editable guided-case form. */
    protected form: OpenFOAMDashboardForm = createDefaultOpenFOAMForm();

    /** Latest environment probe; undefined until the first successful check. */
    protected environment?: FfnEnvironmentStatus;
    protected environmentBusy = false;
    protected environmentError?: string;

    /** Template catalog used for the guided card header. */
    protected templates?: ListFfnTutorialsResult;
    protected templatesBusy = false;
    protected templatesRequested = false;

    /** Latest guided build. */
    protected buildResult?: BuildFfnCaseResult;
    protected buildBusy = false;

    /** Active project file: the build target or the patched OpenMC copy. */
    protected activeProjectFile?: string;
    /** State adopted from the latest build or OpenMC handoff apply. */
    protected adoptedState?: OpenFOAMCaseState;

    /** OpenMC handoff dialog visibility. */
    protected handoffOpen = false;

    /** Latest solver run. */
    protected runResult?: RunFfnCaseResult;
    protected runBusy = false;

    /** Latest results summary. */
    protected summaryResult?: SummarizeFfnResultsResult;
    protected summarizeBusy = false;

    /** Session sweep: one guided parameter over at most five planned values. */
    protected sweepParameter: OpenFOAMSweepParameter = 'slabHeight';
    protected sweepValues = '';
    protected sweepPlan?: OpenFOAMSweepPlan;
    protected sweepFindings: FfnFinding[] = [];
    protected sweepOutcomes: OpenFOAMSweepOutcome[] = [];
    protected sweepSummary?: string;
    protected sweepError?: string;
    protected sweepBusy = false;

    /** Short inline status shared by all four actions. */
    protected statusMessage?: StatusMessage;

    constructor() {
        super();
        this.scrollOptions = undefined;
    }

    @postConstruct()
    protected init(): void {
        this.id = OpenFOAMDashboardWidget.ID;
        this.title.label = OpenFOAMDashboardWidget.LABEL;
        this.title.closable = true;
        this.title.iconClass = 'codicon codicon-flame';
        this.form = createDefaultOpenFOAMForm(this.workspaceRoot());
        this.toDispose.push(
            this.workspaceService.onWorkspaceChanged(() => {
                if (this.form.outputDirectory.trim().length === 0) {
                    const outputDirectory = defaultOutputDirectory(this.workspaceRoot());
                    if (outputDirectory.length > 0) {
                        this.form = { ...this.form, outputDirectory };
                        this.refresh();
                    }
                }
            })
        );
    }

    protected onAfterShow(msg: any): void {
        super.onAfterShow(msg);
        if (this.form.outputDirectory.trim().length === 0) {
            const outputDirectory = defaultOutputDirectory(this.workspaceRoot());
            if (outputDirectory.length > 0) {
                this.form = { ...this.form, outputDirectory };
                this.refresh();
            }
        }
        if (!this.templatesRequested) {
            void this.loadTemplates();
        }
    }

    /** Workspace root filesystem path, or undefined when no folder is open. */
    protected workspaceRoot(): string | undefined {
        const roots = this.workspaceService.tryGetRoots();
        return roots.length === 0 ? undefined : roots[0].resource.path.toString();
    }

    /** Active project file written by a build or adopted from a handoff apply. */
    protected projectFile(): string | undefined {
        return this.activeProjectFile;
    }

    /** Project file the OpenMC handoff writes to: the active file or the build target. */
    protected handoffProjectFile(): string | undefined {
        return this.activeProjectFile ?? targetProjectFile(this.form, this.workspaceRoot());
    }

    /** State shown by the materials and nuclear-data summary. */
    protected nuclearState(): OpenFOAMCaseState | undefined {
        if (this.adoptedState !== undefined) {
            return this.adoptedState;
        }
        return this.buildResult?.success === true ? this.buildResult.state : undefined;
    }

    /** Case directory written by a successful build. */
    protected caseDirectory(): string | undefined {
        return this.buildResult?.caseDirectory ?? this.buildResult?.state?.artifacts.caseDirectory;
    }

    protected updateForm(key: keyof OpenFOAMDashboardForm, value: string): void {
        this.form = { ...this.form, [key]: value };
        this.resetSweep();
        this.refresh();
    }

    /** Drop the session plan and outcomes when the guided form changes. */
    protected resetSweep(): void {
        this.sweepPlan = undefined;
        this.sweepFindings = [];
        this.sweepOutcomes = [];
        this.sweepSummary = undefined;
        this.sweepError = undefined;
    }

    /** Select the single parameter a sweep varies. */
    protected updateSweepParameter(value: string): void {
        const option = OPENFOAM_SWEEP_PARAMETER_OPTIONS.find((entry) => entry.value === value);
        if (option === undefined) {
            return;
        }
        this.sweepParameter = option.value;
        this.resetSweep();
        this.refresh();
    }

    /** Edit the comma-separated sweep values. */
    protected updateSweepValues(value: string): void {
        this.sweepValues = value;
        this.resetSweep();
        this.refresh();
    }

    /** Validate the values and derive one variant per value. */
    protected planSweep(): void {
        const { plan, findings } = buildSweepPlan(this.form, this.sweepParameter, this.sweepValues);
        this.sweepFindings = findings;
        this.sweepOutcomes = [];
        this.sweepError = undefined;
        if (plan === undefined) {
            this.sweepPlan = undefined;
            this.sweepSummary = undefined;
            this.statusMessage = { tone: 'error', text: findings[0]?.message ?? 'The sweep could not be planned.' };
            this.refresh();
            return;
        }
        this.sweepPlan = plan;
        this.sweepSummary = `Planned ${plan.variants.length} ${plan.parameterLabel.toLowerCase()} variant${plan.variants.length === 1 ? '' : 's'}.`;
        this.statusMessage = { tone: 'info', text: this.sweepSummary };
        this.refresh();
    }

    /**
     * Build and run every planned variant in order through the existing
     * backend methods. The first failed build or run stops the sweep; rows
     * that already completed keep their results.
     */
    protected async runSweep(): Promise<void> {
        const plan = this.sweepPlan;
        const gate = runSweepGate({
            hasPlan: plan !== undefined,
            environment: this.environment,
            workspaceDirectory: this.workspaceRoot(),
            busy: this.sweepBusy,
            otherActionBusy: this.buildBusy || this.runBusy || this.summarizeBusy
        });
        if (!gate.enabled || plan === undefined) {
            this.statusMessage = { tone: 'error', text: gate.reason ?? 'The sweep cannot be run yet.' };
            this.refresh();
            return;
        }
        const formFindings = validateOpenFOAMForm(this.form);
        if (formFindings.length > 0) {
            this.statusMessage = {
                tone: 'error',
                text: formFindings[0]?.message ?? 'Fix the guided-case findings before running a sweep.'
            };
            this.refresh();
            return;
        }
        this.sweepBusy = true;
        this.sweepOutcomes = [];
        this.sweepError = undefined;
        this.sweepSummary = `Running 0 of ${plan.variants.length} variants…`;
        this.statusMessage = { tone: 'info', text: this.sweepSummary };
        this.refresh();
        const sweepForm = { ...this.form };
        const workspaceDirectory = this.workspaceRoot();
        let current: OpenFOAMSweepPlan['variants'][number] | undefined;
        let stopped = false;
        try {
            for (const variant of plan.variants) {
                current = variant;
                this.setSweepOutcome({ index: variant.index, status: 'running' });
                this.sweepSummary = `Variant ${variant.index} of ${plan.variants.length}: building ${variant.projectName}…`;
                this.refresh();
                const request = sweepBuildRequest(sweepForm, variant, workspaceDirectory);
                if (request === undefined) {
                    this.stopSweep(variant.index, 'The output directory is empty; name the guided output directory first.');
                    stopped = true;
                    break;
                }
                const built = await this.frontendService.buildCase(request);
                if (!built.success) {
                    this.stopSweep(variant.index, built.error ?? 'The sweep variant could not be built.');
                    stopped = true;
                    break;
                }
                const projectFile = built.projectFile;
                if (projectFile === undefined || projectFile.trim().length === 0) {
                    this.stopSweep(variant.index, 'The build did not report a project file.');
                    stopped = true;
                    break;
                }
                this.sweepSummary = `Variant ${variant.index} of ${plan.variants.length}: running ${variant.label}…`;
                this.refresh();
                const ran = await this.frontendService.runCase({
                    projectFile,
                    ...(workspaceDirectory === undefined ? {} : { workingDirectory: workspaceDirectory })
                });
                if (!ran.success) {
                    this.stopSweep(variant.index, ran.error ?? 'The sweep variant did not finish.');
                    stopped = true;
                    break;
                }
                this.setSweepOutcome({ index: variant.index, status: 'succeeded', keff: ran.keff, power: ran.power });
            }
        } catch (error) {
            const message = `Sweep variant failed: ${this.errorMessage(error)}`;
            if (current !== undefined) {
                this.stopSweep(current.index, message);
            } else {
                this.sweepError = message;
                this.sweepSummary = message;
                this.statusMessage = { tone: 'error', text: message };
            }
            stopped = true;
        } finally {
            this.sweepBusy = false;
            if (!stopped) {
                const comparison = compareSweepRuns(plan.variants, this.sweepOutcomes);
                this.sweepSummary = `Sweep finished: ${comparison.succeeded} of ${plan.variants.length} variants ran.`;
                this.statusMessage = { tone: 'info', text: this.sweepSummary };
            }
            this.refresh();
        }
    }

    /** Replace one variant outcome and keep the rows in plan order. */
    protected setSweepOutcome(outcome: OpenFOAMSweepOutcome): void {
        this.sweepOutcomes = [...this.sweepOutcomes.filter((entry) => entry.index !== outcome.index), outcome].sort(
            (left, right) => left.index - right.index
        );
    }

    /** Record a build or run failure and surface it in the sweep section. */
    protected stopSweep(index: number, message: string): void {
        this.setSweepOutcome({ index, status: 'failed', error: message });
        this.sweepError = message;
        this.sweepSummary = `Sweep stopped at variant ${index}: ${message}`;
        this.statusMessage = { tone: 'error', text: this.sweepSummary };
    }

    protected errorMessage(error: unknown): string {
        return error instanceof Error ? error.message : String(error);
    }

    /** Re-render unless a late response lands after the widget was closed. */
    protected refresh(): void {
        if (!this.isDisposed) {
            this.update();
        }
    }

    /** Probe the selected environment and refresh the template catalog. */
    protected async checkEnvironment(): Promise<void> {
        if (this.environmentBusy) {
            return;
        }
        this.environmentBusy = true;
        this.environmentError = undefined;
        this.refresh();
        try {
            const status = await this.frontendService.checkEnvironment();
            this.environment = status;
            this.statusMessage = status.ready
                ? { tone: 'info', text: 'foamForNuclear toolchain ready.' }
                : { tone: 'error', text: 'The foamForNuclear toolchain is not ready. Review the environment findings.' };
            this.templatesRequested = false;
            await this.loadTemplates();
        } catch (error) {
            this.environment = undefined;
            this.environmentError = `Environment check failed: ${this.errorMessage(error)}`;
            this.statusMessage = { tone: 'error', text: this.environmentError };
        } finally {
            this.environmentBusy = false;
            this.refresh();
        }
    }

    /** Read the fixed template catalog; failures stay inline and quiet. */
    protected async loadTemplates(): Promise<void> {
        if (this.templatesBusy) {
            return;
        }
        this.templatesBusy = true;
        this.templatesRequested = true;
        this.refresh();
        try {
            this.templates = await this.frontendService.listTutorials();
        } catch (error) {
            this.templates = {
                success: false,
                templates: [],
                findings: [],
                error: this.errorMessage(error)
            };
        } finally {
            this.templatesBusy = false;
            this.refresh();
        }
    }

    /** Build the guided case; never runs the solver. */
    protected async buildGuidedCase(): Promise<void> {
        const gate = buildCaseGate({
            form: this.form,
            environment: this.environment,
            workspaceDirectory: this.workspaceRoot(),
            busy: this.buildBusy
        });
        if (!gate.enabled) {
            this.statusMessage = { tone: 'error', text: gate.reason ?? 'The case cannot be built yet.' };
            this.refresh();
            return;
        }
        const { request, findings } = buildGuidedCaseRequest(this.form, { workspaceDirectory: this.workspaceRoot() });
        if (request === undefined) {
            const message = findings[0]?.message ?? 'The guided-case parameters are invalid.';
            this.statusMessage = { tone: 'error', text: message };
            this.refresh();
            return;
        }
        this.buildBusy = true;
        this.buildResult = undefined;
        this.activeProjectFile = undefined;
        this.adoptedState = undefined;
        this.runResult = undefined;
        this.summaryResult = undefined;
        this.statusMessage = undefined;
        this.refresh();
        try {
            const result = await this.frontendService.buildCase(request);
            this.buildResult = result;
            if (result.success) {
                this.activeProjectFile = result.projectFile;
                this.adoptedState = result.state;
            }
            this.statusMessage = result.success
                ? { tone: 'info', text: `Guided case written to ${result.caseDirectory ?? request.outputDirectory}.` }
                : { tone: 'error', text: result.error ?? 'The guided case could not be built.' };
        } catch (error) {
            this.statusMessage = { tone: 'error', text: `Case build failed: ${this.errorMessage(error)}` };
        } finally {
            this.buildBusy = false;
            this.refresh();
        }
    }

    /** Run the built project through the bridge. */
    protected async runGuidedCase(): Promise<void> {
        const projectFile = this.projectFile();
        const gate = runCaseGate({ projectFile, environment: this.environment, busy: this.runBusy });
        if (!gate.enabled || projectFile === undefined) {
            this.statusMessage = { tone: 'error', text: gate.reason ?? 'The case cannot be run yet.' };
            this.refresh();
            return;
        }
        this.runBusy = true;
        this.runResult = undefined;
        this.summaryResult = undefined;
        this.statusMessage = { tone: 'info', text: 'Running GeN-Foam; the solver log appears when the run returns.' };
        this.refresh();
        try {
            const result = await this.frontendService.runCase({
                projectFile,
                ...(this.workspaceRoot() === undefined ? {} : { workingDirectory: this.workspaceRoot() })
            });
            this.runResult = result;
            this.statusMessage = result.success
                ? { tone: 'info', text: `GeN-Foam finished with k-eff ${formatKeff(result.keff)}.` }
                : { tone: 'error', text: result.error ?? 'The solver run did not complete.' };
        } catch (error) {
            this.statusMessage = { tone: 'error', text: `Solver run failed: ${this.errorMessage(error)}` };
        } finally {
            this.runBusy = false;
            this.refresh();
        }
    }

    /** Read k-eff, power, residuals, and artifacts from the built case. */
    protected async summarizeResults(): Promise<void> {
        const caseDirectory = this.caseDirectory();
        const gate = summarizeGate({ caseDirectory, busy: this.summarizeBusy });
        if (!gate.enabled || caseDirectory === undefined) {
            this.statusMessage = { tone: 'error', text: gate.reason ?? 'There is no case directory to summarize.' };
            this.refresh();
            return;
        }
        this.summarizeBusy = true;
        this.summaryResult = undefined;
        this.statusMessage = undefined;
        this.refresh();
        try {
            const result = await this.frontendService.summarizeResults({ caseDirectory });
            this.summaryResult = result;
            this.statusMessage = result.success
                ? { tone: 'info', text: 'Results summarized from the case directory.' }
                : { tone: 'error', text: result.error ?? 'The results could not be summarized.' };
        } catch (error) {
            this.statusMessage = { tone: 'error', text: `Results summary failed: ${this.errorMessage(error)}` };
        } finally {
            this.summarizeBusy = false;
            this.refresh();
        }
    }

    /** Open the OpenMC nuclear-data handoff for the active project target. */
    protected openHandoff(): void {
        if (this.handoffProjectFile() === undefined) {
            this.statusMessage = { tone: 'error', text: 'Name the guided project before importing OpenMC nuclear data.' };
            this.refresh();
            return;
        }
        this.handoffOpen = true;
        this.statusMessage = undefined;
        this.refresh();
    }

    /** Close the handoff without writing anything. */
    protected closeHandoff(): void {
        this.handoffOpen = false;
        this.refresh();
    }

    /**
     * Adopt a successful handoff apply.
     *
     * The patched copy becomes the active project and its state replaces the
     * nuclear-data summary. The case directory is kept so the patched project
     * can be run or summarized; the solver is never started here.
     */
    protected adoptHandoffResult(result: FfnOpenMcApplyResult): void {
        if (!result.success || result.state === undefined || result.patchedProjectFile === undefined) {
            this.statusMessage = { tone: 'error', text: result.error ?? 'The OpenMC nuclear data could not be applied.' };
            this.refresh();
            return;
        }
        this.handoffOpen = false;
        this.activeProjectFile = result.patchedProjectFile;
        this.adoptedState = result.state;
        this.runResult = undefined;
        this.summaryResult = undefined;
        this.statusMessage = { tone: 'info', text: `OpenMC nuclear data applied: ${result.patchedProjectFile}.` };
        this.refresh();
    }

    /**
     * Open a run or result artifact through the standard Theia opener chain.
     *
     * XDMF, VTKHDF, and VTX field exports are claimed by the native
     * nuke-visualizer handlers; every other file opens in its default editor.
     * Failures stay inline so the dashboard remains usable without FFN.
     */
    public async openArtifact(file: string): Promise<void> {
        const display = artifactDisplay(file);
        try {
            const uri = new URI(file);
            const opener = await this.openerService.getOpener(uri);
            await opener.open(uri);
            this.statusMessage = { tone: 'info', text: `Opened ${display.name}.` };
            this.refresh();
        } catch (error) {
            this.statusMessage = {
                tone: 'error',
                text: `Failed to open ${display.name}: ${this.errorMessage(error)}`
            };
            this.refresh();
        }
    }

    protected render(): React.ReactNode {
        const environment = this.environment;
        const tone = environmentTone(environment);
        const validation = validateOpenFOAMForm(this.form);
        const buildGate = buildCaseGate({
            form: this.form,
            environment,
            workspaceDirectory: this.workspaceRoot(),
            busy: this.buildBusy
        });
        const runGate = runCaseGate({ projectFile: this.projectFile(), environment, busy: this.runBusy });
        const summaryGate = summarizeGate({ caseDirectory: this.caseDirectory(), busy: this.summarizeBusy });
        const sweepGate = runSweepGate({
            hasPlan: this.sweepPlan !== undefined,
            environment,
            workspaceDirectory: this.workspaceRoot(),
            busy: this.sweepBusy,
            otherActionBusy: this.buildBusy || this.runBusy || this.summarizeBusy
        });
        const handoffGate = openMcHandoffGate({
            projectFile: this.handoffProjectFile(),
            busy: this.buildBusy || this.runBusy || this.summarizeBusy
        });
        const handoffProjectFile = this.handoffProjectFile();
        const actions: HeaderAction[] = [
            {
                label: 'Check environment',
                icon: 'pulse',
                busy: this.environmentBusy,
                ...this.gateForEnvironmentCheck(),
                run: () => this.checkEnvironment()
            },
            {
                label: 'Build guided case',
                icon: 'tools',
                busy: this.buildBusy,
                enabled: buildGate.enabled,
                reason: buildGate.reason,
                run: () => this.buildGuidedCase()
            },
            {
                label: 'Run case',
                icon: 'play',
                primary: true,
                busy: this.runBusy,
                enabled: runGate.enabled,
                reason: runGate.reason,
                run: () => this.runGuidedCase()
            },
            {
                label: 'Summarize results',
                icon: 'graph',
                busy: this.summarizeBusy,
                enabled: summaryGate.enabled,
                reason: summaryGate.reason,
                run: () => this.summarizeResults()
            }
        ];
        return (
            <div className="openfoam-widget openfoam-dashboard">
                <div className="openfoam-header">
                    <div className="openfoam-header-info">
                        <span className="openfoam-eyebrow">
                            <i className="codicon codicon-flame" aria-hidden="true" />
                            Nuclear multiphysics
                        </span>
                        <h2 className="openfoam-header-title">OpenFOAM Studio</h2>
                        <p className="openfoam-header-subtitle">foamForNuclear reactor multiphysics</p>
                    </div>
                    <div className="openfoam-header-stats" aria-label="Workspace summary">
                        <div className="openfoam-stat">
                            <NukeBadge className={`openfoam-tone-${tone}`}>{environmentLabel(environment)}</NukeBadge>
                            <span className="openfoam-stat-label">Environment</span>
                        </div>
                        <div className="openfoam-stat">
                            <span className="openfoam-stat-value">{OPENFOAM_GUIDED_TEMPLATE_ID}</span>
                            <span className="openfoam-stat-label">Template</span>
                        </div>
                        <div className="openfoam-stat">
                            <span className="openfoam-stat-value">{this.form.projectName.trim() || '—'}</span>
                            <span className="openfoam-stat-label">Project</span>
                        </div>
                    </div>
                    <div className="openfoam-header-actions" aria-label="OpenFOAM Studio actions">
                        {actions.map((action) => this.renderHeaderAction(action))}
                    </div>
                </div>
                {this.statusMessage !== undefined && (
                    <p
                        className={`openfoam-status ${this.statusMessage.tone === 'error' ? 'is-error' : 'is-info'}`}
                        role={this.statusMessage.tone === 'error' ? 'alert' : 'status'}
                    >
                        {this.statusMessage.text}
                    </p>
                )}
                <div className="openfoam-content">
                    <NukePanel title="Case workbench" className="openfoam-workbench" bodyClassName="openfoam-workbench-body">
                        {this.renderEnvironmentSection()}
                        {this.renderGuidedCaseSection(validation, buildGate.reason)}
                        {this.renderNuclearDataSection(handoffGate)}
                        {this.renderRunReadiness()}
                        {this.renderRunSection(runGate.reason)}
                        {this.renderResultsSection(summaryGate.reason)}
                        {this.renderSweepSection(sweepGate.reason)}
                    </NukePanel>
                </div>
                {this.handoffOpen && handoffProjectFile !== undefined && (
                    <OpenFOAMOpenMcHandoffDialog
                        key={handoffProjectFile}
                        projectFile={handoffProjectFile}
                        workingDirectory={this.workspaceRoot()}
                        onCancel={() => this.closeHandoff()}
                        onApplied={(result) => this.adoptHandoffResult(result)}
                        preview={(request) => this.frontendService.previewOpenMcNuclearData(request)}
                        apply={(request) => this.frontendService.applyOpenMcNuclearData(request)}
                    />
                )}
            </div>
        );
    }

    /** The environment check is always available; only a running probe disables it. */
    protected gateForEnvironmentCheck(): { enabled: boolean; reason?: string } {
        return this.environmentBusy ? { enabled: false, reason: 'The environment check is already running.' } : { enabled: true };
    }

    protected renderHeaderAction(action: HeaderAction): React.ReactNode {
        const iconClass = action.busy ? 'codicon-sync codicon-spin' : `codicon-${action.icon}`;
        const button = (
            <button
                type="button"
                className={`theia-button ${action.primary === true ? 'primary' : 'secondary'} openfoam-action-button`}
                disabled={!action.enabled}
                aria-label={action.label}
                aria-busy={action.busy}
                onClick={() => void action.run()}
            >
                <i className={`codicon ${iconClass}`} aria-hidden="true" />
                <span className="openfoam-action-label">{action.label}</span>
            </button>
        );
        return (
            <Tooltip key={action.label} content={action.reason ?? action.label} position="bottom">
                {button}
            </Tooltip>
        );
    }

    protected renderEnvironmentSection(): React.ReactNode {
        const status = this.environment;
        const rows = describeEnvironment(status);
        return (
            <NukeSection title="Environment" icon="pulse" className="openfoam-section">
                {this.environmentBusy && (
                    <p className="openfoam-hint" role="status">
                        Probing the selected Python environment…
                    </p>
                )}
                {status === undefined ? (
                    <>
                        {this.environmentError !== undefined ? (
                            <p className="openfoam-error" role="alert">
                                {this.environmentError}
                            </p>
                        ) : (
                            !this.environmentBusy && (
                                <NukeEmptyState
                                    icon="pulse"
                                    title="Environment not checked"
                                    message="Select a Python environment in Settings → Nuke Utils, then probe it here."
                                    hint="The probe reports foamForNuclear v2512, ESI OpenFOAM v2606, GeN-Foam, foamlib, and MPI."
                                />
                            )
                        )}
                    </>
                ) : (
                    <>
                        {status.pythonCommand !== undefined && status.pythonCommand.trim().length > 0 && (
                            <p className="openfoam-hint openfoam-interpreter">
                                Interpreter: <code>{status.pythonCommand}</code>
                            </p>
                        )}
                        <dl className="openfoam-env-grid">
                            {rows.map((row) => (
                                <div className="openfoam-env-item" key={row.id}>
                                    <dt>{row.label}</dt>
                                    <dd className={`openfoam-tone-${row.tone}`}>{row.value}</dd>
                                </div>
                            ))}
                        </dl>
                        <p className="openfoam-hint">
                            Missing:{' '}
                            <span className={status.missing.length === 0 ? 'openfoam-tone-ok' : 'openfoam-tone-error'}>
                                {formatMissingLabels(status.missing)}
                            </span>
                        </p>
                        {!status.ready && (
                            <p className="openfoam-install-hint">
                                Source ESI OpenFOAM v2606, then install the foamForNuclear v2512 Python API from its source tree with{' '}
                                <code>pip install ./pythonapi</code>. Build GeN-Foam so the executable is on <code>PATH</code>.
                            </p>
                        )}
                        {this.renderFindings(status.findings, 'Environment findings')}
                        {status.error !== undefined && status.error.trim().length > 0 && (
                            <p className="openfoam-error" role="alert">
                                {status.error}
                            </p>
                        )}
                    </>
                )}
            </NukeSection>
        );
    }

    protected renderGuidedCaseSection(validation: readonly FfnFinding[], buildReason: string | undefined): React.ReactNode {
        const template = this.templates?.templates.find((entry) => entry.id === OPENFOAM_GUIDED_TEMPLATE_ID);
        const invalid = invalidFormFields(validation);
        const catalogError = this.templates?.success === false ? this.templates.error : undefined;
        const parameters = guidedCaseParameters(this.form);
        return (
            <NukeSection title="Guided case" icon="flame" className="openfoam-section">
                <div className="openfoam-template-card">
                    <div className="openfoam-template-head">
                        <div className="openfoam-template-title">
                            <span className="openfoam-template-name">{template?.name ?? 'Guided 1D reactor slab'}</span>
                            <span className="openfoam-template-id">{OPENFOAM_GUIDED_TEMPLATE_ID}</span>
                        </div>
                        <div className="openfoam-template-badges">
                            <NukeBadge>{template?.solver ?? 'GeN-Foam'}</NukeBadge>
                            <NukeBadge>one energy group</NukeBadge>
                        </div>
                    </div>
                    <p className="openfoam-hint">
                        {template?.description ??
                            'One-group neutron diffusion in a 1D slab built through the foamForNuclear Python API. The solver is not started by a build.'}
                    </p>
                    {catalogError !== undefined && <p className="openfoam-hint">Template catalog unavailable: {catalogError}</p>}
                </div>

                <div className="openfoam-form-grid">
                    <NukeFormRow label="Project name" hint="Writes <name>.nuke-openfoam and <name>/ in the output directory.">
                        <input
                            className="theia-input"
                            type="text"
                            value={this.form.projectName}
                            aria-label="Project name"
                            aria-invalid={invalid.has('projectName') ? true : undefined}
                            aria-describedby={invalid.has('projectName') ? 'openfoam-form-findings' : undefined}
                            onChange={(event) => this.updateForm('projectName', event.target.value)}
                        />
                    </NukeFormRow>
                    <NukeFormRow label="Output directory" hint="Defaults to the workspace openfoam-cases folder.">
                        <input
                            className="theia-input"
                            type="text"
                            value={this.form.outputDirectory}
                            aria-label="Output directory"
                            aria-invalid={invalid.has('outputDirectory') ? true : undefined}
                            aria-describedby={invalid.has('outputDirectory') ? 'openfoam-form-findings' : undefined}
                            onChange={(event) => this.updateForm('outputDirectory', event.target.value)}
                        />
                    </NukeFormRow>
                    {this.renderNumberField('slabHeight', 'Slab height (m)', invalid, 'One-group guided physics stays fixed.')}
                    {this.renderNumberField('axialCells', 'Axial cells', invalid, 'Positive integer block-mesh divisions.')}
                    {this.renderNumberField('crossSectionWidth', 'Cross-section width (m)', invalid)}
                    {this.renderNumberField('crossSectionDepth', 'Cross-section depth (m)', invalid)}
                    {this.renderNumberField('endTime', 'End time (s)', invalid)}
                    {this.renderNumberField('timeStep', 'Time step (s)', invalid, 'The guided default is 1e-9 s.')}
                    {this.renderNumberField('writeInterval', 'Write interval', invalid)}
                    {this.renderNumberField('fuelFraction', 'Fuel fraction', invalid, 'Between 0 and 1.')}
                    <NukeFormRow label="MPI processes" hint={this.mpiHint()}>
                        <NukeSelect
                            value={this.form.processes}
                            onChange={(value) => this.updateForm('processes', value)}
                            options={this.processOptions()}
                            ariaLabel="MPI processes"
                            disabled={this.buildBusy}
                        />
                    </NukeFormRow>
                </div>

                {validation.length > 0 && <div id="openfoam-form-findings">{this.renderFindings(validation, 'Parameter findings')}</div>}
                {buildReason !== undefined && (
                    <p className="openfoam-hint" role="status">
                        Build unavailable: {buildReason}
                    </p>
                )}
                <p className="openfoam-hint">
                    Boundary conditions and nuclear data follow the guided template: {parameters.cells} axial cells,{' '}
                    {parameters.crossSection?.[0]} m × {parameters.crossSection?.[1]} m cross-section.
                </p>
                {this.renderBuildResult()}
                {this.renderReferenceCards()}
            </NukeSection>
        );
    }

    /**
     * Read-only reactor and fuel references from the tutorial catalog.
     *
     * The catalog's non-buildable entries stay visible with no build action:
     * the API-built guided case above is the only runnable template.
     */
    protected renderReferenceCards(): React.ReactNode {
        const { references } = partitionTemplates(this.templates?.templates);
        if (references.length === 0) {
            return null;
        }
        return (
            <div className="openfoam-reference-block">
                <h4 className="openfoam-reference-title">Reactor &amp; fuel references</h4>
                <p className="openfoam-hint">
                    The API-built guided case above is the only runnable template in this release. These reactor and fuel entries are
                    reference material and cannot be built here.
                </p>
                <div className="openfoam-reference-grid" role="group" aria-label="Reactor and fuel references">
                    {references.map((reference) => (
                        <div className="openfoam-reference-card" key={reference.id}>
                            <div className="openfoam-reference-card-head">
                                <span className="openfoam-reference-name">{reference.name}</span>
                                <div className="openfoam-template-badges">
                                    <NukeBadge>{reference.kindLabel}</NukeBadge>
                                    <NukeBadge>Reference only</NukeBadge>
                                </div>
                            </div>
                            <span className="openfoam-template-id">{reference.id}</span>
                            <p className="openfoam-hint">{reference.description}</p>
                            <div className="openfoam-reference-meta">
                                <span>
                                    Solver <strong>{reference.solver}</strong>
                                </span>
                                {reference.reference !== undefined && <span>{reference.reference}</span>}
                            </div>
                        </div>
                    ))}
                </div>
            </div>
        );
    }

    /** Read-only materials and nuclear-data summary for the active project. */
    protected renderNuclearDataSection(handoffGate: { enabled: boolean; reason?: string }): React.ReactNode {
        const state = this.nuclearState();
        const summary = summarizeNuclearData(state?.nuclearData);
        const activeProject = this.projectFile();
        const handoffBase = this.handoffProjectFile();
        const fromOpenMc = (
            <Tooltip
                content={
                    handoffGate.reason ??
                    'Import OpenMC nuclear data into a patched copy of the active project. The solver is never started.'
                }
                position="left"
            >
                <button
                    type="button"
                    className="theia-button secondary openfoam-nuclear-action"
                    aria-label="From OpenMC…"
                    disabled={!handoffGate.enabled}
                    onClick={() => this.openHandoff()}
                >
                    <i className="codicon codicon-arrow-down" aria-hidden="true" />
                    From OpenMC…
                </button>
            </Tooltip>
        );
        return (
            <NukeSection title="Materials & nuclear data" icon="database" className="openfoam-section">
                <div className="openfoam-nuclear-head">
                    <p className="openfoam-hint">
                        {summary === undefined
                            ? 'Build the guided case to seed nuclear data, or import an OpenMC statepoint into a patched project copy.'
                            : 'Read-only summary of the active project. Import OpenMC data to replace the nuclear-data state and zones.'}
                    </p>
                    {fromOpenMc}
                </div>
                {summary === undefined ? (
                    <NukeEmptyState
                        icon="database"
                        title="No nuclear data yet"
                        message="The guided build supplies one nuclear-data zone; the OpenMC handoff converts a statepoint into foamForNuclear zones."
                        hint={
                            handoffBase === undefined
                                ? 'Open a workspace folder and name the guided project first.'
                                : `Handoff target: ${artifactDisplay(handoffBase).name}`
                        }
                    />
                ) : (
                    <div className="openfoam-nuclear-summary">
                        {activeProject !== undefined &&
                            this.buildResult?.success === true &&
                            activeProject !== this.buildResult.projectFile && (
                                <p className="openfoam-hint openfoam-nuclear-source">
                                    Nuclear data from <code>{artifactDisplay(activeProject).name}</code>; the original project is unchanged.
                                </p>
                            )}
                        <dl className="openfoam-env-grid">
                            <div className="openfoam-env-item">
                                <dt>State</dt>
                                <dd>{summary.stateName}</dd>
                            </div>
                            <div className="openfoam-env-item">
                                <dt>Zones</dt>
                                <dd>{summary.zoneNames}</dd>
                            </div>
                            <div className="openfoam-env-item">
                                <dt>Energy groups</dt>
                                <dd>{summary.energyGroups}</dd>
                            </div>
                            <div className="openfoam-env-item">
                                <dt>Delayed groups</dt>
                                <dd>{summary.delayedGroups}</dd>
                            </div>
                        </dl>
                        {summary.rows.length > 0 ? (
                            <div className="openfoam-table-scroll" tabIndex={0} aria-label="Nuclear-data zone summary">
                                <table className="openfoam-table openfoam-nuclear-table">
                                    <caption className="openfoam-table-caption">
                                        Zone nuclear data with min / max / mean per energy-group vector
                                    </caption>
                                    <thead>
                                        <tr>
                                            <th scope="col">Zone</th>
                                            <th scope="col">Fuel fraction</th>
                                            <th scope="col">Energy groups</th>
                                            <th scope="col">Delayed groups</th>
                                            <th scope="col">Removal Σ (min / max / mean)</th>
                                            <th scope="col">ν-fission Σ (min / max / mean)</th>
                                            <th scope="col">Diffusion D (min / max / mean)</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {summary.rows.map((row) => (
                                            <tr key={row.zone}>
                                                <th scope="row">{row.zone}</th>
                                                <td>{row.fuelFraction}</td>
                                                <td>{row.energyGroups}</td>
                                                <td>{row.delayedGroups}</td>
                                                <td>{row.removal}</td>
                                                <td>{row.nuFission}</td>
                                                <td>{row.diffusion}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        ) : (
                            <p className="openfoam-hint">The built state has no nuclear-data zones.</p>
                        )}
                    </div>
                )}
            </NukeSection>
        );
    }

    /** Compact readiness checklist shown above the Run section. */
    protected renderRunReadiness(): React.ReactNode {
        const items = describeRunReadiness({
            environment: this.environment,
            projectFile: this.projectFile(),
            caseDirectory: this.caseDirectory(),
            run: this.runResult
        });
        return (
            <div className="openfoam-readiness" role="group" aria-label="Run readiness">
                <span className="openfoam-readiness-title">Run readiness</span>
                <ul className="openfoam-readiness-list">
                    {items.map((item) => (
                        <li className={`openfoam-readiness-item openfoam-tone-${item.tone}`} key={item.id}>
                            <i className={`codicon codicon-${this.readinessIcon(item.tone)}`} aria-hidden="true" />
                            <span className="openfoam-readiness-label">{item.label}</span>
                            <span className="openfoam-readiness-detail">{item.detail}</span>
                        </li>
                    ))}
                </ul>
            </div>
        );
    }

    /** Codicon used by one readiness tone. */
    protected readinessIcon(tone: ReadinessTone): string {
        switch (tone) {
            case 'ok':
                return 'pass-filled';
            case 'warning':
                return 'warning';
            case 'error':
                return 'error';
            case 'muted':
            default:
                return 'circle-outline';
        }
    }

    protected mpiHint(): string {
        return this.environment?.mpiAvailable === true
            ? 'MPI is available. Parallel guided runs are supported.'
            : 'MPI was not detected; guided runs stay serial until it is installed.';
    }

    protected processOptions(): NukeSelectOption[] {
        const mpiAvailable = this.environment?.mpiAvailable === true;
        const counts = [1, 2, 4, 8];
        const current = Number(this.form.processes);
        if (Number.isInteger(current) && current > 0 && !counts.includes(current)) {
            counts.push(current);
            counts.sort((left, right) => left - right);
        }
        return counts.map((count) => ({
            value: String(count),
            label: `${count} process${count === 1 ? '' : 'es'}`,
            disabled: count > 1 && !mpiAvailable
        }));
    }

    protected renderNumberField(
        key: keyof OpenFOAMDashboardForm,
        label: string,
        invalid: ReadonlySet<string>,
        hint?: string
    ): React.ReactNode {
        return (
            <NukeFormRow label={label} hint={hint}>
                <input
                    className="theia-input openfoam-number-input"
                    type="number"
                    step="any"
                    min="0"
                    value={this.form[key]}
                    aria-label={label}
                    aria-invalid={invalid.has(key) ? true : undefined}
                    aria-describedby={invalid.has(key) ? 'openfoam-form-findings' : undefined}
                    onChange={(event) => this.updateForm(key, event.target.value)}
                />
            </NukeFormRow>
        );
    }

    protected renderBuildResult(): React.ReactNode {
        const result = this.buildResult;
        if (result === undefined) {
            return null;
        }
        if (!result.success) {
            return (
                <div className="openfoam-result-block">
                    <p className="openfoam-error" role="alert">
                        {result.error ?? 'The guided case could not be built.'}
                    </p>
                    {this.renderFindings(result.findings, 'Build findings')}
                </div>
            );
        }
        const project = result.projectFile !== undefined ? artifactDisplay(result.projectFile) : undefined;
        const caseDirectory = result.caseDirectory !== undefined ? artifactDisplay(result.caseDirectory) : undefined;
        return (
            <div className="openfoam-result-block" role="status">
                <p className="openfoam-result-title">
                    <i className="codicon codicon-check" aria-hidden="true" /> Case built; the solver has not been run.
                </p>
                <dl className="openfoam-env-grid">
                    {project !== undefined && (
                        <div className="openfoam-env-item">
                            <dt>Project file</dt>
                            <dd className="openfoam-path-value" aria-label={result.projectFile}>
                                {project.name}
                            </dd>
                        </div>
                    )}
                    {caseDirectory !== undefined && (
                        <div className="openfoam-env-item">
                            <dt>Case directory</dt>
                            <dd className="openfoam-path-value" aria-label={result.caseDirectory}>
                                {caseDirectory.name}
                            </dd>
                        </div>
                    )}
                </dl>
                {result.files.length > 0 && (
                    <>
                        <p className="openfoam-hint">Written files ({result.files.length})</p>
                        <ul className="openfoam-file-list" aria-label="Written case files">
                            {result.files.map((file) => {
                                const display = artifactDisplay(file);
                                return (
                                    <li key={file}>
                                        <code>{display.name}</code>
                                        {display.directory.length > 0 && <span className="openfoam-file-dir">{display.directory}</span>}
                                    </li>
                                );
                            })}
                        </ul>
                    </>
                )}
                {this.renderFindings(result.findings, 'Build findings')}
            </div>
        );
    }

    protected renderRunSection(disabledReason: string | undefined): React.ReactNode {
        const run = this.runResult;
        return (
            <NukeSection title="Run" icon="play" className="openfoam-section">
                {this.runBusy && (
                    <p className="openfoam-hint" role="status">
                        <i className="codicon codicon-sync codicon-spin" aria-hidden="true" /> Running GeN-Foam…
                    </p>
                )}
                {!this.runBusy && run === undefined && (
                    <NukeEmptyState
                        icon="play"
                        title="No run yet"
                        message={disabledReason ?? 'Build the guided case, then run it from the header.'}
                        hint="A run rebuilds the case from the project file, runs preprocessing, and launches GeN-Foam."
                    />
                )}
                {run !== undefined && (
                    <div className="openfoam-result-block">
                        <p className={`openfoam-result-title ${run.success ? '' : 'is-error'}`} role={run.success ? 'status' : 'alert'}>
                            <i className={`codicon codicon-${run.success ? 'pass-filled' : 'error'}`} aria-hidden="true" />
                            {run.success ? 'Solver finished.' : (run.error ?? 'The solver run did not complete.')}
                        </p>
                        <div className="openfoam-metrics">
                            <div className="openfoam-metric">
                                <span className="openfoam-metric-label">k-eff</span>
                                <span className="openfoam-metric-value">{formatKeff(run.keff)}</span>
                            </div>
                            <div className="openfoam-metric">
                                <span className="openfoam-metric-label">Power (reported)</span>
                                <span className="openfoam-metric-value">{formatPower(run.power)}</span>
                            </div>
                        </div>
                        {run.logTail.trim().length > 0 ? (
                            <>
                                <p className="openfoam-hint">Solver log tail</p>
                                <pre className="openfoam-log" tabIndex={0} aria-label="Solver log tail">
                                    {run.logTail}
                                </pre>
                            </>
                        ) : (
                            <p className="openfoam-hint">No solver log output was captured.</p>
                        )}
                        {this.renderArtifacts(run.artifacts, 'Run artifacts')}
                        {this.renderFindings(run.findings, 'Run findings')}
                    </div>
                )}
            </NukeSection>
        );
    }

    protected renderResultsSection(disabledReason: string | undefined): React.ReactNode {
        const summary = this.summaryResult;
        const residuals = formatResidualRows(summary?.residuals);
        return (
            <NukeSection title="Results" icon="graph" className="openfoam-section">
                {this.summarizeBusy && (
                    <p className="openfoam-hint" role="status">
                        <i className="codicon codicon-sync codicon-spin" aria-hidden="true" /> Reading the case directory…
                    </p>
                )}
                {!this.summarizeBusy && summary === undefined && (
                    <NukeEmptyState
                        icon="graph"
                        title="No results summary"
                        message={disabledReason ?? 'Summarize the built case to read k-eff, power, and residuals.'}
                        hint="The summary reads the case directory and its solver log; it never reruns the case."
                    />
                )}
                {summary !== undefined && (
                    <div className="openfoam-result-block">
                        <p
                            className={`openfoam-result-title ${summary.success ? '' : 'is-error'}`}
                            role={summary.success ? 'status' : 'alert'}
                        >
                            <i className={`codicon codicon-${summary.success ? 'pass-filled' : 'error'}`} aria-hidden="true" />
                            {summary.success ? 'Results summarized.' : (summary.error ?? 'The results could not be summarized.')}
                        </p>
                        <div className="openfoam-metrics">
                            <div className="openfoam-metric">
                                <span className="openfoam-metric-label">Latest k-eff</span>
                                <span className="openfoam-metric-value">{formatKeff(summary.keff)}</span>
                            </div>
                            <div className="openfoam-metric">
                                <span className="openfoam-metric-label">Latest power (reported)</span>
                                <span className="openfoam-metric-value">{formatPower(summary.power)}</span>
                            </div>
                        </div>
                        {residuals.length > 0 ? (
                            <div className="openfoam-table-scroll" tabIndex={0} aria-label="Latest residuals">
                                <table className="openfoam-table">
                                    <caption className="openfoam-table-caption">Latest initial residual per equation</caption>
                                    <thead>
                                        <tr>
                                            <th scope="col">Equation</th>
                                            <th scope="col">Residual</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {residuals.map((row) => (
                                            <tr key={row.label}>
                                                <th scope="row">{row.label}</th>
                                                <td>{row.value}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        ) : (
                            <p className="openfoam-hint">No residual lines were found in the solver log.</p>
                        )}
                        {this.renderArtifacts(summary.artifacts, 'Result artifacts')}
                        {this.renderFindings(summary.findings, 'Result findings')}
                    </div>
                )}
            </NukeSection>
        );
    }

    /**
     * Bounded session sweep over one guided parameter.
     *
     * Planning is pure; **Run sweep** builds and runs each variant sequentially
     * through the existing backend methods. The comparison stays in this
     * session and no run-history file is written.
     */
    protected renderSweepSection(disabledReason: string | undefined): React.ReactNode {
        const plan = this.sweepPlan;
        const comparison = compareSweepRuns(plan?.variants, this.sweepOutcomes);
        const options = OPENFOAM_SWEEP_PARAMETER_OPTIONS.map((option) => ({ value: option.value, label: option.label }));
        return (
            <NukeSection title="Sweeps & comparison" icon="beaker" className="openfoam-section">
                <p className="openfoam-hint">
                    Plan up to five values for one guided parameter. Each variant reuses the guided form's output directory and physics,
                    writes <code>&lt;project&gt;-sweep-N</code>, and runs in order. Comparisons stay in this session.
                </p>
                <div className="openfoam-sweep-grid">
                    <NukeFormRow label="Sweep parameter" hint="One parameter per sweep; the rest of the guided form stays fixed.">
                        <NukeSelect
                            value={this.sweepParameter}
                            onChange={(value) => this.updateSweepParameter(value)}
                            options={options}
                            ariaLabel="Sweep parameter"
                            disabled={this.sweepBusy}
                        />
                    </NukeFormRow>
                    <NukeFormRow label="Values" hint="Comma-separated, up to five unique values.">
                        <input
                            className="theia-input"
                            type="text"
                            value={this.sweepValues}
                            placeholder="1, 1.25, 1.5"
                            aria-label="Sweep values"
                            disabled={this.sweepBusy}
                            onChange={(event) => this.updateSweepValues(event.target.value)}
                        />
                    </NukeFormRow>
                </div>
                <div className="openfoam-sweep-actions">
                    <Tooltip
                        content="Validate the values and derive one project per variant. Planning never builds or runs a case."
                        position="bottom"
                    >
                        <button
                            type="button"
                            className="theia-button secondary"
                            aria-label="Plan sweep"
                            disabled={this.sweepBusy}
                            onClick={() => this.planSweep()}
                        >
                            <i className="codicon codicon-list-unordered" aria-hidden="true" />
                            Plan sweep
                        </button>
                    </Tooltip>
                    <Tooltip
                        content={disabledReason ?? 'Build and run every planned variant in order. The sweep stops at the first failure.'}
                        position="bottom"
                    >
                        <button
                            type="button"
                            className="theia-button primary"
                            aria-label="Run sweep"
                            aria-busy={this.sweepBusy}
                            disabled={disabledReason !== undefined}
                            onClick={() => void this.runSweep()}
                        >
                            <i
                                className={`codicon ${this.sweepBusy ? 'codicon-sync codicon-spin' : 'codicon-run-all'}`}
                                aria-hidden="true"
                            />
                            Run sweep
                        </button>
                    </Tooltip>
                </div>
                {this.sweepFindings.length > 0 && this.renderFindings(this.sweepFindings, 'Sweep findings')}
                <p className="openfoam-hint openfoam-sweep-status" role="status">
                    {this.sweepBusy && <i className="codicon codicon-sync codicon-spin" aria-hidden="true" />}
                    {this.sweepSummary ?? 'No sweep planned for this session.'}
                </p>
                {plan !== undefined && (
                    <div className="openfoam-sweep-results">
                        <h4 className="openfoam-sweep-title">Session comparison</h4>
                        <p className="openfoam-hint">
                            Deltas compare k-eff against the first successful variant. Results are kept for this session only; no
                            run-history file is written.
                        </p>
                        <div className="openfoam-table-scroll" tabIndex={0} aria-label="Session comparison">
                            <table className="openfoam-table openfoam-sweep-table">
                                <caption className="openfoam-table-caption">
                                    Planned {plan.parameterLabel.toLowerCase()} variants with session k-eff, power, and delta versus the
                                    first successful run
                                </caption>
                                <thead>
                                    <tr>
                                        <th scope="col">Variant</th>
                                        <th scope="col">Value</th>
                                        <th scope="col">Project</th>
                                        <th scope="col">Status</th>
                                        <th scope="col">k-eff</th>
                                        <th scope="col">Power (reported)</th>
                                        <th scope="col">Δk-eff vs first success</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {comparison.rows.map((row) => (
                                        <tr key={row.index}>
                                            <th scope="row">
                                                <span className="openfoam-sweep-variant">{row.label}</span>
                                                {row.error !== undefined && <span className="openfoam-sweep-row-error">{row.error}</span>}
                                            </th>
                                            <td>{formatSweepValue(row.value)}</td>
                                            <td>{row.projectName}</td>
                                            <td>
                                                <NukeBadge className={`openfoam-tone-${sweepStatusTone(row.status)}`}>
                                                    {sweepStatusLabel(row.status)}
                                                </NukeBadge>
                                            </td>
                                            <td>{formatKeff(row.keff)}</td>
                                            <td>{formatPower(row.power)}</td>
                                            <td>{formatSweepDeltaKeff(row.deltaKeff)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                        {this.sweepError !== undefined && (
                            <p className="openfoam-error" role="alert">
                                {this.sweepError}
                            </p>
                        )}
                    </div>
                )}
            </NukeSection>
        );
    }

    /**
     * Artifact rows rendered as opener buttons.
     *
     * Each row keeps its visible path text (file name plus directory) and
     * opens through {@link openArtifact}; the shared tooltip carries the full
     * absolute path.
     */
    protected renderArtifacts(artifacts: readonly string[], label: string): React.ReactNode {
        if (artifacts.length === 0) {
            return <p className="openfoam-hint">No artifact files were found.</p>;
        }
        return (
            <>
                <p className="openfoam-hint">Artifacts ({artifacts.length})</p>
                <ul className="openfoam-artifact-list" aria-label={label}>
                    {artifacts.map((artifact) => {
                        const display = artifactDisplay(artifact);
                        return (
                            <li key={artifact}>
                                <Tooltip content={artifact} position="bottom">
                                    <button
                                        type="button"
                                        className="openfoam-artifact-button"
                                        aria-label={artifactOpenLabel(artifact)}
                                        onClick={() => void this.openArtifact(artifact)}
                                    >
                                        <i className="codicon codicon-file" aria-hidden="true" />
                                        <code>{display.name}</code>
                                        {display.directory.length > 0 && <span className="openfoam-artifact-dir">{display.directory}</span>}
                                    </button>
                                </Tooltip>
                            </li>
                        );
                    })}
                </ul>
            </>
        );
    }

    protected renderFindings(findings: readonly FfnFinding[], label: string): React.ReactNode {
        if (findings.length === 0) {
            return null;
        }
        const hasError = findings.some((finding) => finding.severity === 'error');
        return (
            <ul className={`openfoam-findings${hasError ? ' has-error' : ''}`} role={hasError ? 'alert' : 'status'} aria-label={label}>
                {findings.map((finding, index) => (
                    <li className={`openfoam-finding severity-${finding.severity}`} key={`${finding.code}-${index}`}>
                        <div className="openfoam-finding-head">
                            <NukeBadge className={`openfoam-severity severity-${finding.severity}`}>{finding.severity}</NukeBadge>
                            <code className="openfoam-finding-code">{finding.code}</code>
                        </div>
                        <span className="openfoam-finding-message">{finding.message}</span>
                        {finding.suggestion !== undefined && <span className="openfoam-finding-suggestion">{finding.suggestion}</span>}
                        {finding.path !== undefined && <span className="openfoam-finding-path">{finding.path}</span>}
                    </li>
                ))}
            </ul>
        );
    }
}
