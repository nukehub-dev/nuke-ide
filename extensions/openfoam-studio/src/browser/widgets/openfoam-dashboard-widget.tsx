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
 * A five-tab workbench over one project state: Case (with the inline
 * Environment card), Materials & Nuclear Data, Run, Results, and Sweeps. The
 * project lifecycle lives in {@link OpenFOAMStateManager}; this widget maps the
 * guided form onto that state and renders the current tab. All backend work
 * goes through {@link OpenFOAMFrontendService}; the widget never builds
 * dictionaries, resolves interpreters, or runs a shell command.
 *
 * @module openfoam-studio/browser/widgets
 */

import * as React from '@theia/core/shared/react';
import { injectable, inject, optional, postConstruct } from '@theia/core/shared/inversify';
import { ReactWidget } from '@theia/core/lib/browser/widgets/react-widget';
import { ApplicationShell } from '@theia/core/lib/browser/shell/application-shell';
import { WidgetManager } from '@theia/core/lib/browser/widget-manager';
import { FileUri } from '@theia/core/lib/common/file-uri';
import { OS } from '@theia/core/lib/common/os';
import { NativeSurfaceSelectionWidget } from 'nuke-visualizer/lib/browser/output-viewer/native-surface-selection-widget';
import { NativeFieldSeriesWidget } from 'nuke-visualizer/lib/browser/output-viewer/native-field-series-widget';
import { alignSeriesComparison } from 'nuke-visualizer/lib/browser/output-viewer/native-field-series';
import type { NativeSeriesPlacementHit } from 'nuke-visualizer/lib/browser/output-viewer/native-field-series';
import { VisualizerComparisonContribution } from 'nuke-visualizer/lib/browser/contributions/visualizer-comparison-contribution';
import { ConfirmDialog, SingleTextInputDialog } from '@theia/core/lib/browser/dialogs';
import { OpenerService } from '@theia/core/lib/browser/opener-service';
import { PreferenceScope, PreferenceService } from '@theia/core/lib/common/preferences';
import { QuickPickService } from '@theia/core/lib/browser/quick-input';
import { ClipboardService } from '@theia/core/lib/browser/clipboard-service';
import { CommandRegistry } from '@theia/core/lib/common/command';
import { MessageService } from '@theia/core/lib/common/message-service';
import { QuickPickItem } from '@theia/core/lib/common/quick-pick-service';
import { BinaryBuffer } from '@theia/core/lib/common/buffer';
import { URI } from '@theia/core/lib/common/uri';
import { FileDialogService, OpenFileDialogProps, SaveFileDialogProps } from '@theia/filesystem/lib/browser';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import {
    NukeCoreService,
    NukeCoreStatusBarVisibility,
    NukeCoreStatusBarVisibilityService,
    NukeEnvironment,
    NukeToolchainRegistry as NukeToolchainRegistryToken
} from 'nuke-core/lib/common';
import { EnvironmentActionsHelper } from 'nuke-core/lib/browser/services';
import type { NukeContextRunState } from 'nuke-core/lib/common/nuke-capability-protocol';
import {
    NukeAskAiButton,
    NukeAskAiMenu,
    NukeBadge,
    NukeCheckbox,
    NukeDialog,
    NukeEmptyState,
    NukeFormRow,
    NukeSearchInput,
    NukeSection,
    NukeSelect,
    Tooltip
} from 'nuke-essentials/lib/theme/browser/components';
import type { NukeAskAiActionLike, NukeSelectOption } from 'nuke-essentials/lib/theme/browser/components';
import type {
    BuildFfnCaseResult,
    FfnEnvironmentStatus,
    FfnFinding,
    FfnOpenMcApplyResult,
    FfnRunEvent,
    FfnRunField,
    FfnRunFieldsResult,
    FfnRunFieldRequest,
    FfnTemplateParameter,
    ListFfnTutorialsResult,
    RunFfnCaseResult,
    RunFfnStreamEventsResult,
    SavedFfnRun,
    SummarizeFfnResultsResult
} from '../../common/openfoam-studio-protocol';
import { createDefaultOpenFOAMState, OPENFOAM_PROJECT_SUFFIX } from '../../common/openfoam-state-schema';
import { sameSampleQuantity } from '../../common/openfoam-sampling';
import type { OpenFOAMSample } from '../../common/openfoam-sampling';
import { OpenFOAMFrontendService } from '../openfoam-studio-frontend-service';
import { environmentForSolver, OpenFOAMToolchainStatusService } from '../openfoam-toolchain-status';
import { OpenFOAMProjectOpenResult, OpenFOAMStateManager } from '../openfoam-state-manager';
import { OpenFOAMAiAskService } from '../capabilities/openfoam-ask-ai-service';
import {
    OPENFOAM_CREATE_PROJECT_PROMPT_ACTION,
    OPENFOAM_EDIT_TEMPLATE_PARAMETERS_PROMPT_ACTION,
    OPENFOAM_EXPLAIN_ENGINEERING_EVIDENCE_PROMPT_ACTION,
    OPENFOAM_EXPLAIN_FINDING_PROMPT_ACTION,
    OPENFOAM_EXPLAIN_STUDY_PROMPT_ACTION,
    OPENFOAM_EXPLAIN_SWEEP_PROMPT_ACTION,
    OPENFOAM_PREPARE_VIEW_PROMPT_ACTION,
    OPENFOAM_REVIEW_RUN_PROMPT_ACTION
} from '../capabilities/openfoam-prompt-actions';
import { meshEngineeringEvidenceInput, thermalEnergyEngineeringEvidenceInput } from '../capabilities/openfoam-engineering-evidence';
import type { OpenFOAMEngineeringEvidenceSelection } from '../capabilities/openfoam-engineering-evidence-actions-model';
import {
    openFOAMAttemptRevision,
    openFOAMProjectKey,
    openFOAMProjectRevision,
    openFOAMStudyRevision
} from '../capabilities/openfoam-evidence-context';
import { OpenFOAMCapabilities } from '../capabilities/openfoam-capabilities';
import type { OpenFOAMViewSelection } from '../capabilities/openfoam-evidence-context';
import type { OpenFOAMReviewFinding } from '../../common/openfoam-evidence';
import { OPENFOAM_UI_CONTEXT_MAX_LOG_TAIL, OpenFOAMUiContextService } from '../capabilities/openfoam-ui-context-service';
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
    formatFissionGasRelease,
    formatKeff,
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
    templateKindLabel,
    validateOpenFOAMForm
} from './openfoam-dashboard-model';
import type { OpenFOAMActionGate, OpenFOAMDashboardForm, OpenFOAMTemplateCard, ReadinessTone } from './openfoam-dashboard-model';
import {
    appendRunHistory,
    buildResultsReport,
    dashboardTab,
    dashboardTabDomId,
    dashboardTabPanelDomId,
    describeCaseSummary,
    environmentChecklist,
    environmentMissingSummary,
    fallbackGuidedTemplateCard,
    firstUnreadyEnvironmentRow,
    formatRunDuration,
    groupArtifacts,
    needsManagedToolchainInstall,
    nuclearSourceCards,
    OPENFOAM_DASHBOARD_TABS,
    openfoamInstallCommand,
    openfoamInstallTerminalArgs,
    provenanceRows,
    referenceCardReason,
    residualBars,
    runHistoryLabel
} from './openfoam-dashboard-tabs';
import type { EnvironmentChecklistRow, OpenFOAMDashboardTabId, OpenFOAMRunHistoryEntry } from './openfoam-dashboard-tabs';
import { formFromState, applyFormToState } from './openfoam-project-model';
import {
    compareRunHistory,
    compareRunsGate,
    describeQuickStartBuildStep,
    describeResultsEmptyState,
    describeRunNextStep,
    resultsReportTarget
} from './openfoam-guidance-model';
import type { CompareRunsGate, RunComparison, RunNextStepAction } from './openfoam-guidance-model';
import {
    applyTemplateValuesToState,
    buildTemplateCaseGate,
    buildTemplateCaseRequest,
    createTemplateParameterValues,
    groupTemplateParameters,
    invalidTemplateParameterFields,
    templateBuildParameters,
    templateParameterLabel,
    templateParameterValuesFromState,
    validateTemplateParameters,
    validateTemplateProjectFields
} from './openfoam-template-parameters';
import type { OpenFOAMTemplateParameterValues } from './openfoam-template-parameters';
import { createRunStreamSnapshot, reduceRunEvents, streamLogText, streamResiduals, summaryFromRun } from './openfoam-run-stream';
import { OpenFOAMDashboardRunStreamController } from './openfoam-dashboard-run-stream-controller';
import type { OpenFOAMRunStreamSnapshot } from './openfoam-run-stream';
import { defaultCaseNameForTemplate, fallbackBuildableTemplates, OpenFOAMNewProjectDialog } from './openfoam-new-project-dialog';
import { customProjectFindings, isCustomProject, newCustomCase } from '../../common/openfoam-custom-state';
import type { OpenFOAMCustomCase, OpenFOAMCustomState, OpenFOAMRestartPoint } from '../../common/openfoam-custom-state';
import type { OpenFOAMCaseOperationResult } from '../../common/openfoam-studio-protocol';
import { hasStoppedCustomCase } from '../../common/openfoam-studio-protocol';
import { OPENFOAM_BASHRC_PREFERENCE } from '../openfoam-studio-preferences';
import { OpenFOAMReadiness } from './openfoam-readiness';
import { boundaryGeometryKey, boundaryKey, boundaryLabel, reconcileGmshBoundaries } from './openfoam-boundary-model';
import { customReadiness, customReadinessReason, type ProbeState } from './openfoam-readiness-model';
import { conjugateDefaults, OpenFOAMCustomCaseEditor } from './openfoam-custom-case';
import { thermalBenchmarkPreset } from '../../common/openfoam-thermal-benchmark-preset';
import { openOpenFOAMCaseEditWidget } from './openfoam-case-edit-widget';
import {
    meshInspectionFromBuild,
    openOpenFOAMMeshInspection,
    OpenFOAMMeshInspectionWidget,
    type OpenFOAMMeshEngineeringEvidenceSelection
} from './openfoam-mesh-inspection-widget';
import { meshInspectionKey, meshInspectionRegion } from '../../common/openfoam-mesh-inspection';
import { createRunViewerSource, runViewerQuantityId, runViewerSelection } from './openfoam-run-viewer-source';
import {
    OPENFOAM_RESULTS_VIEWS,
    filterSavedRuns,
    type AttemptFilters,
    normalizeRunName,
    pinnedRun,
    preferredRun,
    runCanPin,
    runFieldCoverage,
    runOrigin,
    savedRunLabel
} from './openfoam-results-model';
import type { OpenFOAMResultsView } from './openfoam-results-model';
import {
    isOpenFOAMResultsPreferences,
    openFOAMDerivedViews,
    withOpenFOAMDerivedViews,
    type OpenFOAMResultsPreferences,
    type OpenFOAMSavedComparison
} from '../../common/openfoam-results';
import { upsertOpenFOAMDerivedView, type OpenFOAMDerivedViewDescriptor } from '../../common/openfoam-derived-view';
import { OpenFOAMDerivedViewWidget } from './openfoam-derived-view-widget';
import { OpenFOAMToolchainPanel } from './openfoam-toolchain-panel';
import { OpenFOAMGuide } from './openfoam-guide';
import { isManagedOpenFOAMToolchain, OPENFOAM_TOOLCHAIN_PROVIDER_ID } from '../../common/openfoam-toolchain';
import type { OpenFOAMToolchainListResult } from '../../common/openfoam-toolchain';
import type { NukeToolchainHealthResult, NukeToolchainInstallPlanResult, NukeToolchainRegistry } from 'nuke-core/lib/common';
import { OPENFOAM_TOOLCHAIN_AUTO, OPENFOAM_TOOLCHAIN_PREFERENCE } from '../openfoam-studio-preferences';
import { OpenFOAMToolchainService } from '../openfoam-toolchain-service';
import { normalizeViewerState } from 'nuke-visualizer/lib/browser/viewer-core/viewer-state';
import { generateUuid } from '@theia/core/lib/common/uuid';
import { OpenFOAMPatchHistory } from './openfoam-patch-history';
import { OpenFOAMSweepVerification } from './openfoam-sweep-verification';
import { OpenFOAMRunSampling } from './openfoam-run-sampling';
import { OpenFOAMRunPatchMeasurement } from './openfoam-run-measurements';
import { convertSampleVector, dominantAxisNormal, sampleTimes } from './openfoam-sampling-model';
import type { SampleDraft } from './openfoam-sampling-model';
import { OpenFOAMInterfaceHistory } from './openfoam-interface-history';
import { OpenFOAMRemoteJobs } from './openfoam-remote-jobs';
import type { OpenFOAMRemoteJobsHandle } from './openfoam-remote-jobs';
import { OpenFOAMModelMetricsSection } from './openfoam-model-metrics-section';
import { OpenFOAMRunReview } from './openfoam-run-review';
import { OpenFOAMRunOutcomes } from './openfoam-run-outcomes';
import { assembleRunReview, deriveRunAssessments } from './openfoam-run-review-model';
import {
    conservationEvidenceForAssessment,
    createOpenFOAMRunConservationLoader,
    type OpenFOAMRunConservationLoader
} from './openfoam-run-conservation';
import type { OpenFOAMReviewNextAction, OpenFOAMRunReview as OpenFOAMRunReviewValue } from '../../common/openfoam-review';
import { OpenFOAMBenchmarkCard } from './openfoam-benchmark';
import { OpenFOAMThermalBenchmarkCard, OpenFOAMThermalBudgetCard } from './openfoam-thermal-benchmark';
import { OpenFOAMEngineeringReportCard } from './openfoam-engineering-report-card';
import type { OpenFOAMEngineeringReportArtifacts } from './openfoam-engineering-report-card';
import { benchmarkReportEvidence, evaluateChannelBenchmark } from './openfoam-benchmark-model';
import { downsampleHistorySamples, historySeriesLabel, summarizeHistoryCoverage } from './openfoam-run-history-model';
import { buildEngineeringReport } from './openfoam-engineering-report';
import {
    OPENFOAM_CHANNEL_BENCHMARK,
    OPENFOAM_ENGINEERING_REPORT_VERSION,
    type OpenFOAMBenchmarkChannelMeasurement,
    type OpenFOAMBenchmarkEvaluation,
    type OpenFOAMEngineeringReportPayload,
    type OpenFOAMReportGap
} from '../../common/openfoam-benchmark';
import {
    OPENFOAM_THERMAL_BENCHMARK,
    evaluateThermalBenchmark,
    thermalBenchmarkReportEvidence,
    type OpenFOAMThermalBenchmarkEvaluation
} from '../../common/openfoam-thermal-benchmark';
import {
    thermalBudgetFromMeasurements,
    thermalBudgetReportEvidence,
    thermalBudgetRequestFromMeasurement,
    type OpenFOAMThermalBudget,
    type OpenFOAMThermalBudgetEvaluation,
    type OpenFOAMThermalBudgetMeasurement,
    type OpenFOAMThermalBudgetScope
} from '../../common/openfoam-thermal-budget';
import {
    thermalEnergyBudgetFromSeries,
    thermalEnergyBudgetReportEvidence,
    type OpenFOAMThermalEnergyBudget
} from '../../common/openfoam-thermal-integration';
import { OpenFOAMThermalEnergyBudgetPanel } from './openfoam-thermal-energy-budget';
import {
    defaultThermalEnergyWindow,
    thermalEnergyWindowState,
    type OpenFOAMThermalEnergyLinkTarget
} from './openfoam-thermal-energy-budget-model';
import type { OpenFOAMExactWrite } from '../../common/openfoam-evidence';
import {
    OPENFOAM_RUNTIME_HISTORY_UNAVAILABLE,
    compareOpenFOAMRuntime,
    toOpenFOAMRuntimeEvidence,
    type OpenFOAMRuntimeProposal,
    type OpenFOAMRuntimeSelectionProvenance,
    type OpenFOAMRuntimeToolchain
} from '../../common/openfoam-runtime-provenance';
import { OpenFOAMOpenMcHandoffDialog } from './openfoam-openmc-handoff-dialog';
import { openMcHandoffGate } from './openfoam-openmc-handoff-model';
import { parseOpenFoamHandoffPayload } from './openfoam-openmc-handoff-payload';
import type { OpenFOAMOpenMcHandoffPayload } from './openfoam-openmc-handoff-payload';
import { nextSweepVariant, OPENFOAM_SWEEP_PARAMETERS, sweepBaseNeedsBuild } from '../../common/openfoam-sweep';
import type { FfnSweepVariant, OpenFOAMSweepParameter, SavedFfnSweep } from '../../common/openfoam-sweep';
import {
    formatSweepDeltaKeff,
    formatSweepValue,
    parseSweepValues,
    sweepParameterOptions,
    sweepStatusLabel,
    sweepStatusTone
} from './openfoam-sweep-model';

/** Widget id registered with the Theia `WidgetManager`. */
export const OPENFOAM_DASHBOARD_WIDGET_ID = 'openfoam-dashboard';

/** Theia docs command that opens the guided installation page. */
const NUKE_DOCS_OPEN_COMMAND = 'nuke.docs.open';

/** Documentation route for the toolchain setup steps. */
const OPENFOAM_INSTALLATION_DOCS_PATH = '/openfoam-studio/user/getting-started.md';

/** Default maximum spacing for the integrated transient-energy budget, in seconds. */
const OPENFOAM_DEFAULT_ENERGY_CADENCE_S = 0.5;

/** Default basis recorded for the integrated-energy cadence. */
const OPENFOAM_DEFAULT_ENERGY_CADENCE_BASIS = 'Explicit 0.5 s maximum integration step';

/** Transient dashboard status notification. */
interface StatusMessage {
    tone: 'info' | 'error';
    text: string;
}

/** Quick-pick item carrying one environment. */
interface EnvironmentPickItem extends QuickPickItem {
    environment: NukeEnvironment;
}

/** First defined, finite number in a fallback chain. */
/** Join an owned directory and a validated relative artifact path. */
function joinOwnedPath(base: string, relative: string): string {
    return base.replace(/[\\/]+$/, '') + '/' + relative.replace(/^[\\/]+/, '');
}

function firstFinite(...values: readonly (number | undefined)[]): number | undefined {
    return values.find((value): value is number => typeof value === 'number' && Number.isFinite(value));
}

/** Bound a startup RPC so a disconnected proxy cannot leave the toolchain card spinning forever. */
function withToolchainTimeout<T>(promise: Promise<T>, milliseconds: number): Promise<T | undefined> {
    return Promise.race([promise, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), milliseconds))]);
}

/** Coherent single codicon per buildable template family. */
function starterTemplateIcon(kind: OpenFOAMTemplateCard['kind']): string {
    switch (kind) {
        case 'reactor':
            return 'circuit-board';
        case 'fuel':
            return 'flame';
        case 'guided':
        default:
            return 'graph-line';
    }
}

@injectable()
export class OpenFOAMDashboardWidget extends ReactWidget {
    static readonly ID = OPENFOAM_DASHBOARD_WIDGET_ID;
    static readonly LABEL = 'OpenFOAM Studio';

    @inject(OpenFOAMFrontendService)
    protected readonly frontendService: OpenFOAMFrontendService;

    @inject(OpenFOAMStateManager)
    protected readonly stateManager: OpenFOAMStateManager;

    @inject(ApplicationShell)
    protected readonly shell!: ApplicationShell;

    @inject(WidgetManager)
    protected readonly widgetManager!: WidgetManager;

    @inject(VisualizerComparisonContribution)
    protected readonly visualizerComparison: VisualizerComparisonContribution;

    @inject(OpenerService)
    protected readonly openerService: OpenerService;

    @inject(WorkspaceService)
    protected readonly workspaceService: WorkspaceService;

    @inject(FileService)
    protected readonly fileService: FileService;

    @inject(FileDialogService)
    protected readonly fileDialogService: FileDialogService;

    @inject(MessageService)
    protected readonly messageService: MessageService;

    @inject(EnvironmentActionsHelper)
    protected readonly environmentActions!: EnvironmentActionsHelper;

    @inject(ClipboardService)
    protected readonly clipboard: ClipboardService;

    @inject(CommandRegistry)
    protected readonly commands: CommandRegistry;

    @inject(PreferenceService)
    protected readonly preferences!: PreferenceService;

    @inject(OpenFOAMToolchainService)
    protected readonly toolchainService!: OpenFOAMToolchainService;

    @inject(QuickPickService)
    protected readonly quickPick: QuickPickService;

    @inject(NukeCoreService)
    protected readonly nukeCore: NukeCoreService;

    @inject(NukeCoreStatusBarVisibility)
    protected readonly statusBarVisibility: NukeCoreStatusBarVisibilityService;

    @inject(OpenFOAMToolchainStatusService)
    protected readonly toolchainStatus: OpenFOAMToolchainStatusService;

    // Injected here rather than into OpenFOAMFrontendService: the provider
    // depends on the frontend service, and the registry constructs its
    // contributions during initialization — injecting it there recurses.
    // This widget is created on demand, after the registry singleton exists.
    @inject(NukeToolchainRegistryToken)
    @optional()
    protected readonly toolchainRegistry?: NukeToolchainRegistry;

    @inject(OpenFOAMUiContextService)
    protected readonly uiContext: OpenFOAMUiContextService;

    @inject(OpenFOAMAiAskService)
    protected readonly askAi: OpenFOAMAiAskService;

    /** Whether the dashboard is currently shown; gates the published context. */
    protected dashboardActive = false;

    /** Active dashboard tab. */
    protected activeTab: OpenFOAMDashboardTabId = 'case';

    /** Resolved NukeAI prompt actions for the current bounded context. */
    protected askAiActions: readonly NukeAskAiActionLike[] = [];

    /** Signature of the last resolved action list, used to skip redundant renders. */
    protected askAiActionsKey = '';

    /** New-project template picker visibility. */
    protected newProjectOpen = false;

    /** Whether the inline Case-tab environment checklist is expanded. */
    protected environmentExpanded = true;

    /** Landing-page environment card, revealed from the header stat. */
    protected landingShowEnvironment = false;

    /** Incremented while a programmatic checklist open/close is settling. */
    protected environmentToggleLock = 0;

    /** Session-only dismissal of the Case-tab quick start guide. */
    protected quickStartDismissed = false;

    /** Inline result of the quick-start "Build and run" action. */
    protected quickStartNotice?: string;

    /** Whether the session run comparison is revealed in Results. */
    protected compareRunsOpen = false;

    /** Nuke Core status-bar visibility claim while the dashboard is shown. */
    private statusBarVisibilityHandle?: { dispose: () => void };

    /** Inline project-name/description editor in the header. */
    protected editingProjectName = false;
    protected projectNameDraft = '';
    protected projectDescriptionDraft = '';

    /** Editable guided-case form mapped onto the project state. */
    protected form: OpenFOAMDashboardForm = createDefaultOpenFOAMForm();

    /** Active buildable template id (guided by default). */
    protected activeTemplateId: string = OPENFOAM_GUIDED_TEMPLATE_ID;

    /** Template recorded by the active project/case, used by Run and Results. */
    protected builtTemplateId?: string;

    /** Editable values for the active descriptor-driven template. */
    protected templateValues: OpenFOAMTemplateParameterValues = {};

    /** Latest environment probe; undefined until the first successful check. */
    protected environment?: FfnEnvironmentStatus;
    protected environmentBusy = false;
    protected environmentError?: string;

    /** Template catalog used by the case gallery. */
    protected templates?: ListFfnTutorialsResult;
    protected templatesBusy = false;
    protected templatesRequested = false;

    /** Latest guided build. */
    protected buildResult?: BuildFfnCaseResult;
    protected buildBusy = false;
    protected caseFileCount?: number;

    /** OpenMC handoff dialog visibility. */
    protected handoffOpen = false;
    /** Source paths carried by the OpenMC Studio sender command. */
    protected handoffPrefill?: OpenFOAMOpenMcHandoffPayload;

    /** Latest solver run. */
    protected runResult?: RunFfnCaseResult;
    protected runBusy = false;
    protected runStartedAt?: number;
    /** Deduplicates an identical run-gate toast across tab and run-start checks. */
    private lastRunGateNotice?: { text: string; at: number };
    protected runHistory: OpenFOAMRunHistoryEntry[] = [];
    protected selectedRunId?: string;

    /** Streamed run job state. */
    protected streamJobId?: string;
    private recovery?: { runId: string; busy?: boolean; timeId?: string; detail?: string };
    protected streamActive = false;
    protected streamCancelling = false;
    protected streamPollFailures = 0;
    protected streamNextSequence = 0;
    protected streamSnapshot: OpenFOAMRunStreamSnapshot = createRunStreamSnapshot();
    protected streamEntryId?: string;

    /** Poll loop and run-refresh timers for the streamed run; state stays here. */
    private readonly runStreamController = new OpenFOAMDashboardRunStreamController({
        fetchStreamEvents: (request) => this.frontendService.runCaseStreamEvents(request),
        getJobId: () => this.streamJobId,
        isActive: () => this.streamActive,
        getNextSequence: () => this.streamNextSequence,
        setNextSequence: (sequence) => {
            this.streamNextSequence = sequence;
        },
        getPollFailures: () => this.streamPollFailures,
        setPollFailures: (failures) => {
            this.streamPollFailures = failures;
        },
        applyStreamEvents: (events) => this.applyStreamEvents(events),
        notifyPollFailure: (error) => {
            this.statusMessage = {
                tone: 'info',
                text: `Live progress is unavailable (${this.errorMessage(error)}). Reconnecting to the solver…`
            };
        },
        notifyPollRecovered: () => {
            this.statusMessage = { tone: 'info', text: 'Live progress restored.' };
        },
        finishRunStream: (result, jobId) => this.finishRunStream(result, jobId),
        refresh: () => this.refresh()
    });

    /** Latest results summary. */
    protected summaryResult?: SummarizeFfnResultsResult;
    protected savedRuns: SavedFfnRun[] = [];
    protected savedRunFindings: FfnFinding[] = [];
    protected selectedSavedRunId?: string;
    protected savedRunsRequest = 0;
    protected fieldExportBusy = false;
    private fieldComparisonBusy = false;
    protected fieldInventory?: FfnRunFieldsResult;
    protected fieldRunId?: string;
    protected fieldRequest = 0;
    protected fieldSelection?: Pick<FfnRunFieldRequest, 'region' | 'timeId' | 'name'>;
    protected fieldExportFindings: FfnFinding[] = [];
    protected summarizeBusy = false;
    protected reportBusy = false;

    /** Selected Results sub-view; independent of the top-level tab. */
    protected resultsView: OpenFOAMResultsView = 'overview';
    /** Unsaved sample placed on the mesh from Visualizer. */
    protected placementDraft?: OpenFOAMSample;
    /** Saved sample the outline asked Results to focus. */
    protected sampleFocus?: import('./openfoam-sampling-model').OpenFOAMSampleFocusRequest;
    private sampleFocusToken = 0;
    /** Lazily created conservation-evidence cache for saved attempts. */
    private runConservationLoader?: OpenFOAMRunConservationLoader;
    /** Viewer currently armed for placement. */
    private placementWidget?: NativeFieldSeriesWidget;
    /** Project, attempt, mode and field revision a placement callback may edit. */
    private placementScope?: { projectFile: string; runId: string; request: number; mode: 'point' | 'plane'; target?: SampleDraft };
    private placementRequest = 0;
    /** Per-attempt notes editor; reset when the selected attempt changes. */
    protected runNotesDraft?: { runId: string; value: string };
    protected runDisplayBusy = false;
    /** Attempt-list filter by display name, status, or solver. */
    protected attemptFilter = '';
    protected attemptFilters: AttemptFilters = {};
    private comparisonView?: { projectFile: string; runIds: [string, string]; widgets: [NativeFieldSeriesWidget, NativeFieldSeriesWidget] };
    private inputComparison?: { key: string; result?: import('../../common/openfoam-studio-protocol').FfnRunInputComparison };

    protected sweepParameter?: OpenFOAMSweepParameter;
    protected sweepValues = '';
    protected sweepDraft?: { parameter: OpenFOAMSweepParameter; values: number[] };
    protected savedSweeps: SavedFfnSweep[] = [];
    protected selectedSweepId?: string;
    protected sweepFindings: FfnFinding[] = [];
    protected sweepStorageFindings: FfnFinding[] = [];
    protected sweepError?: string;
    protected sweepBusy = false;
    private aiLinkRequest = 0;
    private recentProjects: string[] = [];
    private recentProjectsRevision = 0;
    private recentMenuDismiss?: {
        details: HTMLDetailsElement;
        pointer: (event: PointerEvent) => void;
        keydown: (event: KeyboardEvent) => void;
        focus: (event: FocusEvent) => void;
    };
    private aiRunPlan?: {
        project: string;
        revision: string;
        runId?: string;
        target: { label: string };
        changes: { label: string; before?: number; after: number; unit?: string }[];
        blockers: { message: string }[];
    };

    @inject(OpenFOAMCapabilities)
    protected readonly openfoamCapabilities!: OpenFOAMCapabilities;

    private benchmark?: { owner: string; busy: boolean; evaluation?: OpenFOAMBenchmarkEvaluation; error?: string };
    private derivedViewSubscriptions = new Set<string>();
    private toolchainList?: OpenFOAMToolchainListResult;
    private toolchainResolution?: { runtime?: import('../openfoam-toolchain-service').OpenFOAMToolchainRuntime; blockedReason?: string };
    private toolchainSelectedId?: string;
    private readonly toolchainHealth = new Map<string, NukeToolchainHealthResult>();
    private toolchainBusy = false;
    private toolchainError?: string;
    private toolchainNotice?: string;
    private toolchainLoadRevision = 0;
    private toolchainDialogOpen = false;
    private thermal?: {
        owner: string;
        busy: boolean;
        error?: string;
        evaluation?: OpenFOAMThermalBenchmarkEvaluation;
        budget?: OpenFOAMThermalBudget;
        budgetMeasurement?: OpenFOAMThermalBudgetMeasurement;
        regions: string[];
        writes: OpenFOAMExactWrite[];
        scope: OpenFOAMThermalBudgetScope;
        mode: 'instant' | 'window';
        writeId?: string;
        fromWriteId?: string;
        toWriteId?: string;
        energy?: OpenFOAMThermalEnergyBudget;
        energyBusy?: boolean;
        energyError?: string;
        energyFromWriteId?: string;
        energyToWriteId?: string;
        energyCadenceSeconds?: number;
        energyCadenceBasis?: string;
    };
    private thermalEvidenceSelection?: { owner: string; kind: 'term' | 'gap'; id: string };
    protected get activeBenchmark() {
        const saved = this.selectedSavedRun();
        return saved !== undefined && this.benchmark?.owner === this.attemptEvidenceKey(saved) ? this.benchmark : undefined;
    }
    protected get activeThermal() {
        const saved = this.selectedSavedRun();
        return saved !== undefined && this.thermal?.owner === this.attemptEvidenceKey(saved) ? this.thermal : undefined;
    }

    private attemptEvidenceKey(saved: SavedFfnRun): string {
        return JSON.stringify([this.projectFile(), openFOAMAttemptRevision(saved)]);
    }
    /** Latest mesh-convergence study offered to NukeAI. */
    protected meshStudyForAi?: import('./openfoam-mesh-convergence').MeshConvergenceStudyResult;
    protected engineeringReportArtifacts?: OpenFOAMEngineeringReportArtifacts;
    protected engineeringReportBusy = false;
    protected engineeringReportError?: string;
    /** Project and attempt revision the current report artifacts belong to. */
    protected engineeringReportOwner?: string;
    protected sweepStopRequested = false;
    protected sweepSaving = false;
    protected sweepExporting = false;
    protected sweepCancelling = false;
    protected sweepRequest = 0;
    protected sweepOperation = 0;
    protected sweepRefreshTimer?: number;

    /** Backing field for `statusMessage`; notifications are transient, so this stays undefined after a notify. */
    private statusMessageBacking?: StatusMessage;
    /** Last notified status, used to suppress repeated identical notifications. */
    private lastStatusMessage?: StatusMessage;

    protected get statusMessage(): StatusMessage | undefined {
        return this.statusMessageBacking;
    }

    protected set statusMessage(value: StatusMessage | undefined) {
        if (value === undefined) {
            this.statusMessageBacking = undefined;
            this.lastStatusMessage = undefined;
            return;
        }
        if (this.lastStatusMessage?.tone === value.tone && this.lastStatusMessage.text === value.text) {
            return;
        }
        this.lastStatusMessage = value;
        this.statusMessageBacking = undefined;
        if (value.tone === 'error') {
            void this.messageService.error(value.text, { timeout: 8000 });
        } else {
            void this.messageService.info(value.text, { timeout: 5000 });
        }
    }

    /** Suppresses the form reset while a local edit writes to the state manager. */
    protected formSyncSuppressed = false;

    /** One scroll container for the active tab. */
    protected readonly tabContentRef = React.createRef<HTMLDivElement>();

    /** Remote profile controls, reached from the readiness recovery row. */
    private readonly remoteJobsRef = React.createRef<OpenFOAMRemoteJobsHandle>();

    /** Build case action focused by the quick start and next-step cards. */
    protected readonly buildCaseButtonRef = React.createRef<HTMLButtonElement>();

    constructor() {
        super();
        this.scrollOptions = undefined;
    }

    @postConstruct()
    protected init(): void {
        this.id = OpenFOAMDashboardWidget.ID;
        this.title.label = OpenFOAMDashboardWidget.LABEL;
        this.title.closable = true;
        this.title.iconClass = 'nuke-domain-icon-openfoam';
        this.syncFormFromState();
        this.builtTemplateId = this.stateManager.hasProject ? this.stateManager.templateState?.templateId : undefined;
        this.toDispose.push(
            this.stateManager.onStateChange(() => {
                if (!this.formSyncSuppressed) {
                    this.syncFormFromState();
                }
                this.updateTitle();
                this.syncDerivedViewWidgets();
                void this.refreshToolchainResolution();
                this.refresh();
            })
        );
        this.toDispose.push(
            this.stateManager.onProjectPathChange(() => {
                this.toolchainSelectedId = undefined;
                this.toolchainHealth.clear();
                void this.loadToolchains();
                this.runConservationLoader?.clear();
                this.invalidateCustomRuntime();
                this.clearBoundaryPreview();
                queueMicrotask(() => {
                    if (this.customProject?.kind === 'custom' && !this.isDisposed) {
                        void this.checkCustomTools();
                    }
                });
                this.resetRunArtifacts();
                this.clearPlacement();
                this.attemptFilter = '';
                this.attemptFilters = {};
                this.inputComparison = undefined;
                this.comparisonView = undefined;
                this.caseFocus = undefined;
                this.runNotesDraft = undefined;
                this.resultsView = 'overview';
                this.savedRunsRequest++;
                this.savedRuns = [];
                this.savedRunFindings = [];
                this.selectedSavedRunId = undefined;
                if (this.stateManager.projectPath) {
                    void this.loadSavedRuns();
                }
                if (this.activeTab === 'sweeps') {
                    void this.refreshSweeps();
                }
                this.updateTitle();
                this.refresh();
            })
        );
        this.toDispose.push(
            this.stateManager.onDirtyChange(() => {
                this.updateTitle();
                this.refresh();
            })
        );
        let workspacePython = this.nukeCore.getStatus().environment?.pythonPath;
        this.toDispose.push(
            this.nukeCore.onStatusChanged(({ environment }) => {
                const python = environment?.pythonPath;
                if (python !== workspacePython) {
                    workspacePython = python;
                    this.refreshCustomRuntime();
                }
            })
        );
        this.toDispose.push(
            this.preferences.onPreferenceChanged(({ preferenceName }) => {
                if (preferenceName === OPENFOAM_BASHRC_PREFERENCE && this.customProject?.kind === 'custom') {
                    this.refreshCustomRuntime();
                }
            })
        );
        this.recentProjects = this.stateManager.recentProjects;
        this.toDispose.push(
            this.stateManager.onRecentProjectsChange(() => {
                this.recentProjects = this.stateManager.recentProjects;
                void this.refreshRecentProjects();
            })
        );
        this.toDispose.push(
            this.preferences.onPreferenceChanged((event) => {
                if (event.preferenceName === 'openfoamStudio.recentProjects') {
                    this.recentProjects = this.stateManager.recentProjects;
                    void this.refreshRecentProjects();
                }
            })
        );
        void this.refreshRecentProjects();
        this.toDispose.push(
            this.uiContext.onSessionReset((openCase) => {
                this.resetProjectScopedState();
                if (openCase) {
                    this.showTab('case');
                }
            })
        );
        this.toDispose.push(this.askAi.onDidChangeAskAiActions(() => void this.resolveAskAiActions()));
        this.toDispose.push(
            this.workspaceService.onWorkspaceChanged(() => {
                if (this.form.outputDirectory.trim().length === 0) {
                    this.form = { ...this.form, outputDirectory: defaultOutputDirectory(this.workspaceRoot()) };
                    this.refresh();
                }
            })
        );
        this.updateTitle();
    }

    protected onAfterShow(msg: any): void {
        super.onAfterShow(msg);
        // Publish before any async catalog load: NukeAI commands open the
        // dashboard and resolve their prompt actions immediately afterwards.
        this.dashboardActive = true;
        this.publishUiContext();
        void this.resolveAskAiActions();
        this.toolchainStatus.setDashboardVisible(true);
        void this.loadToolchains();
        this.statusBarVisibilityHandle?.dispose();
        this.statusBarVisibilityHandle = this.statusBarVisibility.requestVisibility('openfoam-studio');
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
        if (this.stateManager.projectPath && !this.runBusy) {
            void this.loadSavedRuns();
        }
        if (this.activeTab === 'sweeps' && !this.sweepBusy) {
            void this.refreshSweeps();
        }
    }

    protected onBeforeHide(msg: any): void {
        this.dashboardActive = false;
        this.uiContext.publish({ dashboardVisible: false });
        this.toolchainStatus.setDashboardVisible(false);
        this.statusBarVisibilityHandle?.dispose();
        this.statusBarVisibilityHandle = undefined;
        super.onBeforeHide(msg);
    }

    protected onAfterHide(msg: any): void {
        this.dashboardActive = false;
        this.uiContext.publish({ dashboardVisible: false });
        this.toolchainStatus.setDashboardVisible(false);
        this.statusBarVisibilityHandle?.dispose();
        this.statusBarVisibilityHandle = undefined;
        super.onAfterHide(msg);
    }

    public dispose(): void {
        this.clearPlacement();
        this.clearBoundaryPreview();
        this.dashboardActive = false;
        this.uiContext.publish({ dashboardVisible: false });
        this.toolchainStatus.setDashboardVisible(false);
        this.statusBarVisibilityHandle?.dispose();
        this.statusBarVisibilityHandle = undefined;
        this.stopRunTimer();
        this.stopStreamPolling();
        this.resetSweeps();
        this.detachRecentMenuDismiss();
        super.dispose();
    }

    /** Workspace root filesystem path, or undefined when no folder is open. */
    protected workspaceRoot(): string | undefined {
        const roots = this.workspaceService.tryGetRoots();
        return roots.length === 0 ? undefined : roots[0].resource.path.toString();
    }

    /** Active project file path: saved project, build output, or recorded artifact. */
    protected projectFile(): string | undefined {
        return this.stateManager.projectPath ?? this.buildResult?.projectFile ?? this.stateManager.state.artifacts.projectFile;
    }

    /** Case directory recorded by a build or the opened state. */
    protected caseDirectory(): string | undefined {
        return this.buildResult?.caseDirectory ?? this.stateManager.state.artifacts.caseDirectory;
    }

    protected get customProject(): OpenFOAMCustomState | undefined {
        const state = this.stateManager.state;
        return isCustomProject(state) ? state : undefined;
    }

    protected get legacyState() {
        const state = this.stateManager.templateState;
        if (state === undefined) {
            throw new Error('This action requires a template project.');
        }
        return state;
    }

    protected customProbe: ProbeState = { state: 'unchecked' };
    protected fieldProbe: ProbeState = { state: 'unchecked' };
    private customProbeRequest = 0;
    private customProbeTask?: Promise<void>;

    protected customBuild?: OpenFOAMCaseOperationResult;
    /** checkMesh output retained for the current custom build. */
    protected customCheckMeshLog?: string;
    private boundaryPreview?: OpenFOAMCaseOperationResult;
    private boundarySelection?: string;
    private boundaryViewer?: NativeSurfaceSelectionWidget;

    protected externalInspection?: OpenFOAMCaseOperationResult;
    protected customBusy = false;
    protected newProjectChoice?: string;

    /** State whose nuclear data is active in the Materials tab. */
    protected nuclearState() {
        return this.projectFile() === undefined ? undefined : this.stateManager.templateState;
    }

    /** File count reported by the latest build, or counted from an opened case. */
    protected builtFileCount(): number | undefined {
        return this.buildResult?.success === true ? this.buildResult.files.length : this.caseFileCount;
    }

    /** Count the top-level files of an opened case directory. */
    protected async updateCaseFileCount(): Promise<void> {
        const caseDirectory = this.caseDirectory();
        if (caseDirectory === undefined) {
            this.caseFileCount = undefined;
            return;
        }
        try {
            const stat = await this.fileService.resolve(new URI(caseDirectory));
            this.caseFileCount = stat.isDirectory ? (stat.children?.length ?? 0) : undefined;
        } catch {
            this.caseFileCount = undefined;
        }
        this.refresh();
    }

    /** Keep the tab title aligned with the project name. */
    protected updateTitle(): void {
        if (!this.stateManager.hasProject) {
            if (this.title.label !== OpenFOAMDashboardWidget.LABEL) {
                this.title.label = OpenFOAMDashboardWidget.LABEL;
            }
            return;
        }
        const name = this.stateManager.state.metadata.name.trim() || this.form.projectName.trim();
        const label = name.length > 0 ? `${this.stateManager.dirty ? '● ' : ''}${name}` : OpenFOAMDashboardWidget.LABEL;
        if (this.title.label !== label) {
            this.title.label = label;
        }
    }

    /** Re-derive the form after an external state replacement. */
    protected syncFormFromState(): void {
        const state = this.stateManager.getState();
        if (isCustomProject(state)) {
            this.form = { ...this.form, projectName: state.metadata.name };
            return;
        }
        this.form = formFromState(state, {
            ...(this.workspaceRoot() === undefined ? {} : { workspaceDirectory: this.workspaceRoot() }),
            ...(this.stateManager.projectPath === undefined ? {} : { projectPath: this.stateManager.projectPath }),
            ...(this.form.outputDirectory.trim().length === 0 ? {} : { fallbackOutputDirectory: this.form.outputDirectory })
        });
        this.activeTemplateId = state.templateId?.trim() || OPENFOAM_GUIDED_TEMPLATE_ID;
        this.templateValues = templateParameterValuesFromState(state, this.templateCard(this.activeTemplateId));
    }

    /** Find one buildable catalog card, with the guided fallback before the catalog loads. */
    protected templateCard(templateId = this.activeTemplateId): OpenFOAMTemplateCard | undefined {
        const card = partitionTemplates(this.templates?.templates).buildable.find((entry) => entry.id === templateId);
        if (card !== undefined) {
            return card;
        }
        return templateId === OPENFOAM_GUIDED_TEMPLATE_ID ? fallbackGuidedTemplateCard() : undefined;
    }

    /** Whether the active template uses the guided slab form. */
    protected isGuidedTemplate(): boolean {
        return this.activeTemplateId === OPENFOAM_GUIDED_TEMPLATE_ID;
    }

    /** Descriptor-driven card when the active template exposes a parameter surface. */
    protected activeDescriptorTemplate(): OpenFOAMTemplateCard | undefined {
        if (this.isGuidedTemplate()) {
            return undefined;
        }
        const card = this.templateCard();
        return card !== undefined && (card.parameters?.length ?? 0) > 0 ? card : undefined;
    }

    /** True when the active selection matches the recorded/built project template. */
    protected activeTemplateBuilt(): boolean {
        return this.projectFile() !== undefined && this.builtTemplateId === this.activeTemplateId;
    }

    protected get activeSolver() {
        return this.stateManager.templateState?.solver ?? 'GeN-Foam';
    }

    protected get activeEnvironment(): FfnEnvironmentStatus | undefined {
        return this.customProject ? undefined : environmentForSolver(this.environment, this.activeSolver);
    }

    /** Run gate for the active, built template. */
    protected activeRunGate(): OpenFOAMActionGate {
        const custom = this.customProject;
        if (custom) {
            const reason =
                custom.kind === 'external'
                    ? 'Run an authored project to create a new attempt.'
                    : this.runBusy || this.customBusy
                      ? 'Wait for the current operation.'
                      : customReadinessReason(customReadiness({ action: 'local', probe: this.customProbe, draft: custom }));
            return reason ? { enabled: false, reason } : { enabled: true };
        }
        if (!this.activeTemplateBuilt()) {
            return { enabled: false, reason: 'Build the selected template before running it.' };
        }
        return runCaseGate({
            projectFile: this.projectFile(),
            environment: this.activeEnvironment,
            processes: this.legacyState.run.processes,
            busy: this.runBusy,
            otherActionBusy: this.buildBusy || this.summarizeBusy || this.sweepBusy
        });
    }

    /** Report a blocked run gate once instead of pinning it inside the card. */
    protected noticeRunGate(reason: string | undefined): void {
        if (reason === undefined) {
            return;
        }
        const now = Date.now();
        if (this.lastRunGateNotice?.text === reason && now - this.lastRunGateNotice.at < 4000) {
            return;
        }
        this.lastRunGateNotice = { text: reason, at: now };
        void this.messageService.info(reason, { timeout: 5000 });
    }

    /** Results-summary gate for the active, built template. */
    protected activeSummaryGate(): OpenFOAMActionGate {
        if (this.customProject) {
            return { enabled: false };
        }
        if (!this.activeTemplateBuilt()) {
            return { enabled: false, reason: 'Build the selected template before summarizing results.' };
        }
        return summarizeGate({
            caseDirectory: this.summaryCaseDirectory(),
            busy: this.summarizeBusy,
            otherActionBusy: this.buildBusy || this.runBusy || this.sweepBusy
        });
    }

    /** Findings for the active template's editable surface. */
    protected activeValidation(): FfnFinding[] {
        if (this.customProject) {
            return customProjectFindings(this.customProject, true);
        }
        if (this.isGuidedTemplate()) {
            return validateOpenFOAMForm(this.form);
        }
        const card = this.activeDescriptorTemplate();
        return [
            ...validateTemplateProjectFields(this.form),
            ...validateTemplateParameters(card === undefined ? undefined : card, this.templateValues)
        ];
    }

    /** Build gate for the active template. */
    protected activeBuildGate(): OpenFOAMActionGate {
        if (this.customProject) {
            return { enabled: false };
        }
        if (this.isGuidedTemplate()) {
            return buildCaseGate({
                form: this.form,
                environment: this.environment,
                workspaceDirectory: this.workspaceRoot(),
                busy: this.buildBusy,
                otherActionBusy: this.runBusy || this.summarizeBusy || this.sweepBusy
            });
        }
        return buildTemplateCaseGate({
            template: { id: this.activeTemplateId, parameters: this.activeDescriptorTemplate()?.parameters },
            values: this.templateValues,
            form: this.form,
            environment: this.environment,
            workspaceDirectory: this.workspaceRoot(),
            busy: this.buildBusy,
            otherActionBusy: this.runBusy || this.summarizeBusy || this.sweepBusy
        });
    }

    /** Edit one descriptor value for the next build. */
    protected updateTemplateValue(key: string, value: string | boolean): void {
        const next = { ...this.templateValues, [key]: value };
        this.templateValues = next;
        const card = this.templateCard();
        if (card !== undefined) {
            this.formSyncSuppressed = true;
            try {
                this.stateManager.setState(applyTemplateValuesToState(this.legacyState, card, next), true);
            } finally {
                this.formSyncSuppressed = false;
            }
        }
        this.refresh();
    }

    /** Edit one form field and commit the mapped state. */
    protected updateForm(key: keyof OpenFOAMDashboardForm, value: string): void {
        const next = { ...this.form, [key]: value };
        this.form = next;
        this.formSyncSuppressed = true;
        try {
            this.stateManager.setState(applyFormToState(this.legacyState, next), true);
        } finally {
            this.formSyncSuppressed = false;
        }
        this.sweepDraft = undefined;
        this.updateTitle();
        this.refresh();
    }

    protected resetSweeps(): void {
        window.clearTimeout(this.sweepRefreshTimer);
        this.sweepRequest++;
        this.sweepOperation++;
        this.sweepDraft = undefined;
        this.savedSweeps = [];
        this.selectedSweepId = undefined;
        this.sweepParameter = undefined;
        this.sweepValues = '';
        this.sweepFindings = [];
        this.sweepStorageFindings = [];
        this.sweepError = undefined;
        this.sweepBusy = false;
        this.sweepStopRequested = false;
        this.sweepSaving = false;
        this.sweepExporting = false;
        this.sweepCancelling = false;
    }

    /** Clear run, log, results, and sweep state after a project switch or rebuild. */
    protected resetRunArtifacts(): void {
        this.recovery = undefined;
        this.stopRunTimer();
        this.stopStreamPolling();
        this.runResult = undefined;
        this.runBusy = false;
        this.runStartedAt = undefined;
        this.runHistory = [];
        this.selectedRunId = undefined;
        this.compareRunsOpen = false;
        this.streamJobId = undefined;
        this.streamActive = false;
        this.streamCancelling = false;
        this.streamPollFailures = 0;
        this.streamNextSequence = 0;
        this.streamSnapshot = createRunStreamSnapshot();
        this.streamEntryId = undefined;
        this.summaryResult = undefined;
        this.resetSavedFields();
        this.summarizeBusy = false;
        this.resetSweeps();
    }

    /** Reset every tab-local surface after a project switch. */
    public resetProjectScopedState(): void {
        this.invalidateCustomRuntime();
        this.clearBoundaryPreview();
        this.buildResult = undefined;
        this.builtTemplateId = undefined;
        this.caseFileCount = undefined;
        this.customBuild = undefined;
        this.customCheckMeshLog = undefined;
        this.externalInspection = undefined;
        this.handoffOpen = false;
        this.handoffPrefill = undefined;
        this.statusMessage = undefined;
        this.quickStartNotice = undefined;
        this.sampleFocus = undefined;
        this.runConservationLoader?.clear();
        this.benchmark = undefined;
        this.thermal = undefined;
        this.aiRunPlan = undefined;
        this.aiLinkRequest++;
        this.meshStudyForAi = undefined;
        this.engineeringReportArtifacts = undefined;
        this.engineeringReportOwner = undefined;
        this.engineeringReportError = undefined;
        this.resetRunArtifacts();
        this.refresh();
    }

    protected errorMessage(error: unknown): string {
        return error instanceof Error ? error.message : String(error);
    }

    /** Lifecycle of the active or latest run, as published to NukeAI. */
    protected runLifecycle(): NukeContextRunState {
        if (this.runBusy || this.streamActive) {
            return 'running';
        }
        return this.selectedRunEntry()?.status ?? 'idle';
    }

    /**
     * Publish the bounded dashboard snapshot for NukeAI prompt actions.
     *
     * Runs on every render refresh and synchronously from `onAfterShow`, before
     * the template catalog loads, so a command that opens the dashboard and
     * immediately resolves its prompt actions sees a visible dashboard. When
     * the dashboard is hidden the snapshot carries only `dashboardVisible:
     * false`, which makes the context contribution omit every OpenFOAM action.
     */
    protected publishUiContext(): void {
        if (!this.dashboardActive) {
            this.uiContext.publish({ dashboardVisible: false });
            return;
        }
        if (!this.stateManager.hasProject) {
            // The landing page has no case: keep the environment status for the
            // Create-project action, but omit the tab/case fields so read-only
            // NukeAI actions stay hidden until a project exists.
            this.uiContext.publish({
                dashboardVisible: true,
                runState: 'idle',
                environmentReady: this.activeEnvironment?.ready === true,
                environmentMissing: this.environment?.missing ?? []
            });
            return;
        }
        const tab = dashboardTab(this.activeTab);
        const validation = this.activeValidation();
        const selected = this.selectedRunEntry();
        const residuals = streamResiduals(this.streamSnapshot);
        const logText = streamLogText(this.streamSnapshot).trim();
        const logTail = logText.length > 0 ? logText : (this.runResult?.logTail ?? selected?.logTail ?? '').trim();
        const keff = firstFinite(this.streamSnapshot.keff, this.runResult?.keff, selected?.keff);
        const power = firstFinite(this.streamSnapshot.power, this.runResult?.power, selected?.power);
        const residualCount = residuals.length > 0 ? residuals.length : this.summaryResult?.residuals?.length;
        const startedAt = selected?.startedAt ?? (this.runStartedAt === undefined ? undefined : new Date(this.runStartedAt).toISOString());
        const runState = this.runLifecycle();
        const customCheck =
            this.customProject?.kind === 'custom' && this.customProbe.state === 'checked'
                ? customReadiness({ action: 'local', probe: this.customProbe, draft: this.customProject })
                : undefined;
        this.uiContext.publish({
            dashboardVisible: true,
            activeTab: { id: tab.id, label: tab.label },
            runState,
            validationSummary: {
                errors: validation.filter((finding) => finding.severity === 'error').length,
                warnings: validation.filter((finding) => finding.severity === 'warning').length,
                valid: !validation.some((finding) => finding.severity === 'error')
            },
            templateId: this.customProject?.kind ?? this.activeTemplateId,
            ...(this.projectFile() === undefined ? {} : { projectFile: this.projectFile() }),
            dirty: this.stateManager.dirty,
            environmentChecked: this.customProject ? !!customCheck : this.activeEnvironment !== undefined,
            environmentReady: this.customProject ? customCheck?.state === 'ready' : this.activeEnvironment?.ready === true,
            environmentMissing: this.customProject
                ? customCheck?.requirements.filter(({ available }) => !available).map(({ name }) => name)
                : (this.activeEnvironment?.missing ?? []),
            run: {
                status: runState,
                ...(this.streamSnapshot.phase === undefined ? {} : { phase: this.streamSnapshot.phase }),
                ...(keff === undefined ? {} : { keff }),
                ...(power === undefined ? {} : { power }),
                ...(residualCount === undefined ? {} : { residualCount }),
                ...(logTail.length === 0 ? {} : { logTail: logTail.slice(-OPENFOAM_UI_CONTEXT_MAX_LOG_TAIL) }),
                ...(startedAt === undefined ? {} : { startedAt })
            }
        });
    }

    /** Resolve the optional create-project prompt action; absent without NukeAI. */
    protected createWithAiAction(): NukeAskAiActionLike | undefined {
        return this.askAiActions.find((action) => action.id === OPENFOAM_CREATE_PROJECT_PROMPT_ACTION);
    }

    /**
     * Re-resolve the optional NukeAI prompt actions and refresh only when the
     * visible set changed. A failed resolve keeps the menu hidden.
     */
    protected async resolveAskAiActions(): Promise<void> {
        try {
            const actions = await this.askAi.getAskAiActions();
            const key = actions.map((action) => `${action.id}:${action.title}`).join('\u0000');
            if (key === this.askAiActionsKey) {
                return;
            }
            this.askAiActionsKey = key;
            this.askAiActions = actions;
            this.refresh();
        } catch {
            // NukeAI is optional; a failed resolve leaves the menu hidden.
        }
    }

    /** Execute one resolved prompt action; the neutral command opens the chat. */
    protected async runAskAiAction(action: NukeAskAiActionLike): Promise<void> {
        const result = await this.askAi.executeAskAiAction(action.id);
        if (!result.ok) {
            await this.messageService.warn(result.message ?? 'NukeAI could not open the action.', { timeout: 6000 });
        }
    }

    /** Capture the visible review and ask NukeAI about the review or one finding. */
    protected async askAboutReview(review: OpenFOAMRunReviewValue, finding?: OpenFOAMReviewFinding): Promise<void> {
        const project = openFOAMProjectKey(this.stateManager.projectPath, this.stateManager.getState());
        if (project === undefined) {
            await this.messageService.warn('Save the OpenFOAM project before asking NukeAI about its review.', { timeout: 6000 });
            return;
        }
        const revision = openFOAMProjectRevision(this.stateManager.getState());
        const findings = review.groups.flatMap((group) => group.findings);
        const evidenceId = this.uiContext.captureReviewEvidence(project, revision, {
            scope: 'draft',
            summary: review.summary.headline + (review.summary.detail === undefined ? '' : ` ${review.summary.detail}`),
            findings,
            plan: {
                solver: review.summary.solver,
                target: { kind: review.summary.target.kind, label: review.summary.target.label },
                processes: review.summary.ranks,
                ...(review.summary.time.endTime === undefined ? {} : { endTime: review.summary.time.endTime }),
                ...(review.summary.time.deltaT === undefined ? {} : { deltaT: review.summary.time.deltaT }),
                ...(review.summary.time.writeInterval === undefined ? {} : { writeInterval: review.summary.time.writeInterval }),
                timeUnit: review.summary.time.unit,
                ...(review.estimates.cells.state === 'available' ? { meshCells: review.estimates.cells.value } : {}),
                blockers: review.blockers.map((blocker) => blocker.message),
                controls: [
                    {
                        id: 'endTime',
                        label: 'End time',
                        ...(review.summary.time.endTime === undefined ? {} : { value: String(review.summary.time.endTime) }),
                        unit: review.summary.time.unit,
                        available: review.summary.time.endTime !== undefined
                    },
                    {
                        id: 'deltaT',
                        label: 'Time step',
                        ...(review.summary.time.deltaT === undefined ? {} : { value: String(review.summary.time.deltaT) }),
                        unit: review.summary.time.unit,
                        available: review.summary.time.deltaT !== undefined
                    },
                    {
                        id: 'writeInterval',
                        label: 'Write interval',
                        ...(review.summary.time.writeInterval === undefined ? {} : { value: String(review.summary.time.writeInterval) }),
                        unit: review.summary.time.unit,
                        available: review.summary.time.writeInterval !== undefined
                    },
                    {
                        id: 'processes',
                        label: 'MPI ranks',
                        value: String(review.summary.ranks),
                        available: review.summary.ranks > 1
                    }
                ]
            }
        });
        if (evidenceId === undefined) {
            await this.messageService.warn('The review could not be captured for NukeAI.', { timeout: 6000 });
            return;
        }
        if (finding === undefined) {
            const result = await this.askAi.executeAskAiAction(OPENFOAM_REVIEW_RUN_PROMPT_ACTION, { id: evidenceId, kind: 'review' });
            if (!result.ok) {
                await this.messageService.warn(result.message ?? 'NukeAI could not open the review.', { timeout: 6000 });
            }
            return;
        }
        const index = findings.indexOf(finding);
        const captured = this.uiContext.evidence.readReview(evidenceId, project);
        const findingId = index >= 0 ? captured?.findings[index]?.id : undefined;
        const result = await this.askAi.executeAskAiAction(OPENFOAM_EXPLAIN_FINDING_PROMPT_ACTION, {
            id: evidenceId,
            kind: 'review',
            ...(findingId === undefined ? {} : { findingId })
        });
        if (!result.ok) {
            await this.messageService.warn(result.message ?? 'NukeAI could not explain the finding.', { timeout: 6000 });
        }
    }

    /** Capture the current saved field selection and ask NukeAI for a view recipe. */
    protected async askAboutView(saved: SavedFfnRun | undefined): Promise<void> {
        const project = openFOAMProjectKey(this.stateManager.projectPath, this.stateManager.getState());
        const selection = this.fieldSelection;
        const inventory = this.fieldInventory;
        if (
            saved === undefined ||
            project === undefined ||
            selection === undefined ||
            inventory === undefined ||
            this.fieldRunId !== saved.id
        ) {
            await this.messageService.warn('Open a saved field selection before asking NukeAI to prepare a view.', { timeout: 6000 });
            return;
        }
        const unit = inventory.timeUnit ?? (saved.templateId === 'generic-pwr' ? 'h' : 's');
        const field = inventory.regions
            .find(({ id }) => id === selection.region)
            ?.times.find(({ id }) => id === selection.timeId)
            ?.fields.find(({ name }) => name === selection.name);
        const pinned = this.pinnedReferenceRun();
        const comparisons =
            pinned && this.comparisonCandidates(saved).some(({ id }) => id === pinned.id)
                ? await this.frontendService
                      .listRunFields({ projectFile: this.projectFile()!, runId: pinned.id })
                      .then((reference) => {
                          const times = reference.regions.find(({ id }) => id === selection.region)?.times ?? [];
                          return reference.success && (reference.timeUnit ?? unit) === unit
                              ? [
                                    {
                                        runId: pinned.id,
                                        label: savedRunLabel(pinned),
                                        writes: times.map(({ id, value }) => ({ id, value, unit }))
                                    }
                                ]
                              : [];
                      })
                      .catch(() => [])
                : [];
        if (
            project !== openFOAMProjectKey(this.stateManager.projectPath, this.stateManager.getState()) ||
            this.selectedSavedRun()?.id !== saved.id
        ) {
            return;
        }
        const supportsChart =
            this.customProject?.kind === 'custom' &&
            this.customProject.sampling?.some(
                ({ region, field: quantity }) => region === selection.region && quantity.name === selection.name
            );
        const writes = new Map<string, number>();
        for (const region of inventory.regions) {
            for (const time of region.times) {
                if (!writes.has(time.id)) {
                    writes.set(time.id, time.value);
                }
            }
        }
        const evidenceId = this.uiContext.captureViewRecipeEvidence(project, openFOAMAttemptRevision(saved), {
            runId: saved.id,
            attemptName: savedRunLabel(saved),
            attemptStatus: saved.status,
            inventory: {
                writes: [...writes.entries()].map(([id, value]) => ({ id, value, unit })),
                regions: inventory.regions.map((region) => ({
                    id: region.id,
                    label: region.label,
                    fields: region.times.flatMap((time) =>
                        time.fields.map((field) => ({
                            name: field.name,
                            label: field.label,
                            unit: field.unit,
                            components: field.components
                        }))
                    )
                })),
                comparisons,
                supports: { clip: true, chart: supportsChart === true }
            },
            selection: {
                write: selection.timeId,
                region: selection.region,
                field: selection.name,
                viewKind: 'field',
                ...(field?.components === 3 ? { component: 0 } : {})
            }
        });
        if (evidenceId === undefined) {
            await this.messageService.warn('The current field selection could not be captured for NukeAI.', { timeout: 6000 });
            return;
        }
        const result = await this.askAi.executeAskAiAction(OPENFOAM_PREPARE_VIEW_PROMPT_ACTION, { id: evidenceId, kind: 'view' });
        if (!result.ok) {
            await this.messageService.warn(result.message ?? 'NukeAI could not prepare the view.', { timeout: 6000 });
        }
    }

    /** Capture one benchmark evaluation and ask NukeAI to explain the study. */
    protected async askAboutBenchmark(): Promise<void> {
        const project = openFOAMProjectKey(this.stateManager.projectPath, this.stateManager.getState());
        const saved = this.selectedSavedRun();
        const evaluation = this.activeBenchmark?.evaluation;
        if (project === undefined || saved === undefined || evaluation === undefined) {
            await this.messageService.warn('Evaluate the channel benchmark before asking NukeAI to explain it.', { timeout: 6000 });
            return;
        }
        const runs = [{ runId: saved.id, revision: openFOAMAttemptRevision(saved) }];
        const detail = {
            benchmarkId: evaluation.benchmarkId,
            evidenceClass: evaluation.evidenceClass,
            referenceMethod: evaluation.reference.method,
            referenceEquation: evaluation.reference.equation,
            assumptions: evaluation.reference.assumptions,
            limitations: evaluation.reference.limitations,
            write: evaluation.write,
            window: evaluation.window,
            checks: evaluation.checks.map(({ label, state, detail: reason }) => ({ label, state, reason }))
        };
        const evidenceId = this.uiContext.captureStudyEvidence(project, openFOAMStudyRevision('benchmark', detail, runs), {
            studyKind: 'benchmark',
            title: evaluation.benchmarkTitle,
            definition: detail,
            rows: evaluation.rows.map((row) => ({
                id: row.quantity,
                label: row.label,
                measured: row.measured,
                reference: row.reference,
                difference: row.absoluteError,
                unit: row.unit,
                verdict: row.verdict === 'passed' ? 'within' : 'outside'
            })),
            ...(evaluation.write === undefined ? {} : { write: evaluation.write }),
            verdict: evaluation.verdict,
            verdictDetail: evaluation.checks
                .filter(({ state }) => state !== 'passed')
                .map(({ detail: reason }) => reason)
                .join(' '),
            criterion: `${evaluation.benchmarkTitle} documented profile, flow, and pressure-gradient tolerances`,
            method: evaluation.reference.method,
            runs
        });
        if (evidenceId === undefined) {
            await this.messageService.warn('The benchmark evidence could not be captured for NukeAI.', { timeout: 6000 });
            return;
        }
        const result = await this.askAi.executeAskAiAction(OPENFOAM_EXPLAIN_STUDY_PROMPT_ACTION, { id: evidenceId, kind: 'study' });
        if (!result.ok) {
            await this.messageService.warn(result.message ?? 'NukeAI could not explain the study.', { timeout: 6000 });
        }
    }

    /** Capture the latest GCI study and ask NukeAI to explain its deterministic verdict. */
    protected async askAboutMeshStudy(): Promise<void> {
        const project = openFOAMProjectKey(this.stateManager.projectPath, this.stateManager.getState());
        const study = this.meshStudyForAi;
        const sweep = this.selectedSweep();
        if (project === undefined || study === undefined || sweep === undefined || study.sweepId !== sweep.id) {
            await this.messageService.warn('Analyze a mesh-convergence study before asking NukeAI to explain it.', { timeout: 6000 });
            return;
        }
        const latest = sweep.variants.flatMap((variant) => variant.attempts.at(-1)?.runId ?? []);
        if (study.runIds.some((id) => !latest.includes(id))) {
            await this.messageService.warn('A measured variant changed. Analyze this study again.', { timeout: 6000 });
            return;
        }
        const runs = study.runIds.flatMap((runId) => {
            const saved = this.savedRuns.find(({ id }) => id === runId);
            return saved === undefined ? [] : [{ runId, revision: openFOAMAttemptRevision(saved) }];
        });
        const result = study.result;
        const detail = {
            parameter: study.parameter,
            quantity: study.quantity,
            classification: result?.classification ?? 'unavailable',
            reasons: study.reasons.map(({ message }) => message),
            observedOrder: result?.observedOrder,
            extrapolatedValue: result?.extrapolatedValue,
            gciFine: result?.gciFine,
            asymptoticRatio: result?.asymptoticRatio,
            asymptoticInRange: result?.asymptoticInRange,
            safetyFactor: result?.safetyFactor ?? 1.25
        };
        const evidenceId = this.uiContext.captureStudyEvidence(project, openFOAMStudyRevision('mesh-convergence', detail, runs), {
            studyKind: 'mesh-convergence',
            title: `${study.quantity} mesh convergence`,
            definition: detail,
            rows: study.levels.map((level, index) => ({
                id: `level-${index + 1}`,
                label: `${level.cells} cells`,
                measured: level.value,
                unit: level.unit,
                verdict: 'reference'
            })),
            ...(study.unit === undefined ? {} : { unit: study.unit }),
            write: { id: study.writeId, value: Number(study.writeId), unit: 's' },
            verdict: 'unavailable',
            verdictDetail:
                result?.asymptoticInRange === true
                    ? 'The paired mesh uncertainty estimates are in the asymptotic range.'
                    : result?.asymptoticInRange === false
                      ? 'The paired mesh uncertainty estimates are outside the asymptotic range.'
                      : (result?.reason ?? 'The asymptotic range could not be established.'),
            criterion: 'GCI estimates grid uncertainty. The paired-GCI check assesses the asymptotic range.',
            method: 'Three-grid GCI with a 1.25 safety factor',
            runs
        });
        if (evidenceId === undefined) {
            await this.messageService.warn('The mesh-convergence evidence could not be captured for NukeAI.', { timeout: 6000 });
            return;
        }
        const response = await this.askAi.executeAskAiAction(OPENFOAM_EXPLAIN_STUDY_PROMPT_ACTION, { id: evidenceId, kind: 'study' });
        if (!response.ok) {
            await this.messageService.warn(response.message ?? 'NukeAI could not explain the study.', { timeout: 6000 });
        }
    }

    /** Ask NukeAI to explain the saved sweep through the generic prompt action. */
    protected async askAboutSweep(): Promise<void> {
        const result = await this.askAi.executeAskAiAction(OPENFOAM_EXPLAIN_SWEEP_PROMPT_ACTION);
        if (!result.ok) {
            await this.messageService.warn(result.message ?? 'NukeAI could not explain the sweep.', { timeout: 6000 });
        }
    }

    private async askAboutResults(
        runId: string,
        measurement?: import('../capabilities/openfoam-ui-context-service').OpenFOAMMeasurementEvidence
    ): Promise<void> {
        const project = this.projectFile();
        if (!project || this.selectedSavedRun()?.id !== runId) {
            return;
        }
        const id = this.uiContext.captureEvidence(project, runId, measurement);
        const result = await this.askAi.executeAskAiAction(measurement ? 'nuke.openfoam.explainRun' : 'nuke.openfoam.diagnoseRun', {
            id,
            measurement: !!measurement
        });
        if (!result.ok) {
            await this.messageService.warn(result.message ?? 'NukeAI could not open the action.', { timeout: 6000 });
        }
    }

    /** Re-render unless a late response lands after the widget was closed. */
    protected refresh(): void {
        if (!this.isDisposed) {
            this.toolchainStatus.setDashboardVisible(this.dashboardActive && this.customProject === undefined);
            if (!this.customProject) {
                this.toolchainStatus.publish(this.environment, this.activeSolver);
            }
            this.publishUiContext();
            this.update();
        }
    }

    /** DOM id prefix for tab/panel wiring. */
    protected domIdPrefix(): string {
        return this.id;
    }

    /** DOM id of one tab button. */
    protected tabDomId(tabId: OpenFOAMDashboardTabId): string {
        return dashboardTabDomId(this.domIdPrefix(), tabId);
    }

    /** DOM id of the single tab panel. */
    protected tabPanelDomId(): string {
        return dashboardTabPanelDomId(this.domIdPrefix());
    }

    /** Activate one tab and reset its scroll container. */
    protected availableTabs() {
        const custom = this.customProject;
        return custom
            ? OPENFOAM_DASHBOARD_TABS.filter(
                  (tab) =>
                      tab.id === 'case' ||
                      tab.id === 'results' ||
                      (tab.id === 'run' && custom.kind === 'custom') ||
                      (tab.id === 'sweeps' &&
                          custom.kind === 'custom' &&
                          (custom.solver === 'buoyantPimpleFoam' || custom.solver === 'chtMultiRegionFoam') &&
                          custom.mesh?.kind === 'block')
              )
            : OPENFOAM_DASHBOARD_TABS;
    }

    public showTab(tabId: OpenFOAMDashboardTabId, scrollToTop = true): void {
        if (!this.availableTabs().some((tab) => tab.id === tabId)) {
            return;
        }
        this.activeTab = tabId;
        if (tabId === 'run') {
            this.noticeRunGate(this.activeRunGate().reason);
        }
        if (tabId !== 'case') {
            this.caseFocus = undefined;
        }
        if (tabId === 'results' || tabId === 'run') {
            void this.loadSavedRuns();
        }
        if (tabId === 'sweeps' && !this.sweepBusy) {
            void this.refreshSweeps();
        }
        this.refresh();
        if (scrollToTop) {
            window.requestAnimationFrame(() => this.tabContentRef.current?.scrollTo({ top: 0 }));
        }
    }

    /** Move focus onto a tab without activating it through the panel. */
    protected focusTab(tabId: OpenFOAMDashboardTabId): void {
        document.getElementById(this.tabDomId(tabId))?.focus();
    }

    /**
     * WAI-ARIA tablist keyboard support: Left/Right wrap, Home/End jump, and
     * Enter/Space activate the focused tab.
     */
    protected handleTabBarKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
        const tabs = this.availableTabs();
        const count = tabs.length;
        const currentIndex = Math.max(
            0,
            tabs.findIndex((tab) => tab.id === this.activeTab)
        );
        let nextIndex: number | undefined;
        switch (event.key) {
            case 'ArrowRight':
                nextIndex = (currentIndex + 1) % count;
                break;
            case 'ArrowLeft':
                nextIndex = (currentIndex - 1 + count) % count;
                break;
            case 'Home':
                nextIndex = 0;
                break;
            case 'End':
                nextIndex = count - 1;
                break;
            case 'Enter':
            case ' ':
                event.preventDefault();
                this.showTab(this.activeTab);
                this.focusTab(this.activeTab);
                return;
            default:
                return;
        }
        event.preventDefault();
        const next = tabs[nextIndex];
        if (next !== undefined) {
            this.showTab(next.id);
            this.focusTab(next.id);
        }
    }

    /** Probe the selected environment and refresh the template catalog. */
    protected async checkEnvironment(): Promise<void> {
        if (this.customProject) {
            if (this.customProject.kind === 'external') {
                await this.loadSavedFields(true);
            } else {
                await this.checkCustomTools();
            }
            return;
        }
        if (this.environmentBusy) {
            return;
        }
        this.environmentBusy = true;
        this.environmentError = undefined;
        this.refresh();
        try {
            const status = await this.frontendService.checkEnvironment();
            this.environment = status;
            const ready = this.activeEnvironment?.ready === true;
            this.setEnvironmentExpanded(!ready);
            this.statusMessage = status.success
                ? undefined
                : { tone: 'error', text: status.error ?? 'The toolchain check failed. See the environment findings.' };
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
            const card = this.templateCard();
            if (!this.customProject && card !== undefined && (card.parameters?.length ?? 0) > 0) {
                this.templateValues = templateParameterValuesFromState(this.legacyState, card);
            }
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

    /** Open the Nuke Core environment picker and re-check the selected Python. */
    protected async selectEnvironment(): Promise<void> {
        try {
            const environments = await this.nukeCore.listEnvironments(true);
            if (environments.length === 0) {
                this.messageService.warn('No Python environments found. Create one in Nuke Core, then try again.');
                return;
            }
            const current = await this.nukeCore.getSelectedEnvironment();
            const selected = await this.quickPick.show<EnvironmentPickItem>(
                environments.map((environment) => ({
                    label: environment.name,
                    description: [
                        environment.type,
                        environment.version,
                        current?.pythonPath === environment.pythonPath ? 'active' : undefined
                    ]
                        .filter((part) => part !== undefined)
                        .join(' · '),
                    detail: environment.pythonPath,
                    environment
                })),
                { placeholder: 'Select a Python environment for OpenFOAM Studio' }
            );
            if (selected === undefined) {
                return;
            }
            await this.nukeCore.switchToEnvironment(selected.environment);
            this.messageService.info(`OpenFOAM Studio environment: ${selected.environment.name}`);
            await this.checkEnvironment();
        } catch (error) {
            this.statusMessage = { tone: 'error', text: `Failed to switch environment: ${this.errorMessage(error)}` };
            this.refresh();
        }
    }

    protected async editProjectRuntime(direct?: 'pythonPath' | 'bashrc'): Promise<void> {
        const projectFile = this.projectFile() ?? (await this.saveProject());
        if (!projectFile) {
            return;
        }
        const profile = await this.stateManager.getProjectRuntime(projectFile);
        const selection =
            direct === undefined
                ? await this.quickPick.show(
                      [
                          {
                              label: 'Python environment',
                              description: profile?.pythonPath ?? 'Workspace default',
                              field: 'pythonPath' as const
                          },
                          {
                              label: 'OpenFOAM bashrc',
                              description: profile?.bashrc ?? 'Workspace default',
                              field: 'bashrc' as const
                          }
                      ],
                      { placeholder: 'Choose a project runtime setting' }
                  )
                : { field: direct };
        if (!selection) {
            return;
        }
        const { field } = selection;
        let value: string | undefined;
        if (field === 'pythonPath') {
            value = await this.pickProjectPython('Select the Python environment for this project', profile?.pythonPath);
        } else {
            value = await new SingleTextInputDialog({
                title: 'Project OpenFOAM bashrc',
                initialValue: profile?.bashrc,
                placeholder: 'Absolute path to etc/bashrc, or blank for workspace default',
                validate: (input) => (!input.trim() || input.trim().startsWith('/') ? true : 'Enter an absolute path.')
            }).open();
        }
        if (value === undefined || this.projectFile() !== projectFile) {
            return;
        }
        await this.stateManager.setProjectRuntime(projectFile, { ...profile, [field]: value.trim() || undefined });
        this.environment = undefined;
        if (this.customProject) {
            this.refreshCustomRuntime();
        } else {
            await this.checkEnvironment();
        }
    }

    protected chooseProjectPython(): void {
        void this.editProjectRuntime('pythonPath');
    }

    protected reviewOpenFoamSource(): void {
        void this.editProjectRuntime('bashrc');
    }

    protected recheckCustomRuntime(): void {
        this.invalidateCustomRuntime();
        void this.checkCustomTools();
        this.refresh();
    }

    protected recheckSavedFields(): void {
        void this.loadSavedFields(true);
    }

    protected async pickProjectPython(placeholder: string, current?: string): Promise<string | undefined> {
        const environments = await this.nukeCore.listEnvironments(true);
        const selected = await this.quickPick.show(
            [
                { label: 'Use default environment', entry: '' },
                ...environments.map((environment) => ({
                    label: environment.name,
                    description: environment.pythonPath === current ? 'Selected' : environment.type,
                    detail: environment.pythonPath,
                    entry: environment.pythonPath
                }))
            ],
            { placeholder }
        );
        return selected?.entry;
    }

    /** Open toolchain registration, validation, and pinning in one focused dialog. */
    protected openToolchainDialog(): void {
        this.toolchainDialogOpen = true;
        this.toolchainError = undefined;
        if (this.toolchainList === undefined) {
            void this.loadToolchains();
        }
        this.refresh();
    }

    /** Close the toolchain dialog without changing the active selection. */
    protected closeToolchainDialog(): void {
        this.toolchainDialogOpen = false;
        this.refresh();
    }

    /**
     * Ask the generic toolchain registry for the OpenFOAM install plan.
     *
     * Pure and fail-closed: executes nothing. When no registry is bound or the
     * provider has no plan, the result carries no plan so callers fall back to
     * the path-based installer lookup from `getToolchainInstaller()`.
     */
    protected async toolchainInstallPlan(): Promise<NukeToolchainInstallPlanResult> {
        const unavailable = (message: string): NukeToolchainInstallPlanResult => ({
            success: false,
            findings: [{ severity: 'error', code: 'openfoam.toolchain-install-plan-unavailable', message }]
        });
        const registry = this.toolchainRegistry;
        if (registry?.planToolchainInstall === undefined) {
            return unavailable('The OpenFOAM toolchain install plan is not available in this build.');
        }
        try {
            return (
                (await registry.planToolchainInstall(OPENFOAM_TOOLCHAIN_PROVIDER_ID)) ??
                unavailable('The OpenFOAM toolchain install plan is not available in this build.')
            );
        } catch {
            return unavailable('The OpenFOAM toolchain install plan could not be prepared in this build.');
        }
    }

    /** Copy the source-install command for the selected environment. */
    protected async copyInstallCommand(): Promise<void> {
        try {
            const installer = await this.frontendService.getToolchainInstaller();
            const planResult = await this.toolchainInstallPlan();
            await this.clipboard.writeText(
                openfoamInstallCommand(this.environment, installer, planResult.success ? planResult.plan : undefined)
            );
            await this.messageService.info('Copied the foamForNuclear source-install commands.', { timeout: 4000 });
        } catch (error) {
            await this.messageService.error(`Could not copy the install command: ${this.errorMessage(error)}`, { timeout: 6000 });
        }
    }

    /** Run the managed installer in a live terminal, matching the OpenMC install flow. */
    protected async installToolchainInTerminal(): Promise<void> {
        try {
            const installer = await this.frontendService.getToolchainInstaller();
            const planResult = await this.toolchainInstallPlan();
            const args = openfoamInstallTerminalArgs(planResult.success ? planResult.plan : undefined, {
                scriptPath: installer.scriptPath,
                pythonCommand: installer.pythonCommand,
                allowMacOS: OS.type() === OS.Type.OSX
            });
            if (args === undefined) {
                await this.messageService.error('The OpenFOAM installer script is not available in this build.');
                return;
            }
            const repair = this.toolchainRepairOffered();
            const action = repair ? 'Repair in terminal' : 'Install in terminal';
            this.closeToolchainDialog();
            const confirmed = await this.messageService.warn(
                `${repair ? 'Repair' : 'Install'} ESI OpenFOAM v2606 and foamForNuclear under ~/.nuke-ide/toolchains/openfoam-studio? The source build can take 30+ minutes and several GB.`,
                action
            );
            if (confirmed !== action) {
                return;
            }
            void this.environmentActions
                .runCommandInTerminal({
                    title: 'Install OpenFOAM Toolchain',
                    cwd: this.workspaceRoot() ?? '.',
                    args
                })
                .catch((error: unknown) =>
                    this.messageService.error(`Could not start the OpenFOAM installer: ${this.errorMessage(error)}`)
                );
            await this.messageService.info(
                'Installer started in a terminal. When it finishes, reopen Manage toolchains, select Refresh, then Validate.'
            );
        } catch (error) {
            await this.messageService.error(`Could not start the OpenFOAM installer: ${this.errorMessage(error)}`);
        }
    }

    /** Open the guided installation page in the in-IDE docs widget. */
    protected async openInstallationDocs(): Promise<void> {
        this.statusMessage = undefined;
        try {
            await this.commands.executeCommand(NUKE_DOCS_OPEN_COMMAND, OPENFOAM_INSTALLATION_DOCS_PATH);
        } catch {
            this.statusMessage = {
                tone: 'error',
                text: 'The documentation widget is not available in this build. Open the OpenFOAM Studio getting-started guide from the docs folder.'
            };
            this.refresh();
        }
    }

    /** Build the guided case; never runs the solver. */
    protected async buildActiveCase(): Promise<void> {
        const gate = this.activeBuildGate();
        if (!gate.enabled) {
            this.statusMessage = { tone: 'error', text: gate.reason ?? 'The case cannot be built yet.' };
            this.refresh();
            return;
        }
        const card = this.activeDescriptorTemplate();
        const requestResult = this.isGuidedTemplate()
            ? buildGuidedCaseRequest(this.form, { workspaceDirectory: this.workspaceRoot() })
            : buildTemplateCaseRequest(
                  {
                      id: this.activeTemplateId,
                      parameters: card?.parameters ?? this.templateCard()?.parameters
                  },
                  this.templateValues,
                  this.form,
                  { workspaceDirectory: this.workspaceRoot() }
              );
        const request = requestResult.request;
        if (request === undefined) {
            const message = requestResult.findings[0]?.message ?? 'The template parameters are invalid.';
            this.statusMessage = { tone: 'error', text: message };
            this.refresh();
            return;
        }
        this.buildBusy = true;
        this.buildResult = undefined;
        this.resetRunArtifacts();
        this.statusMessage = undefined;
        this.refresh();
        try {
            const result = await this.frontendService.buildCase(request);
            this.buildResult = result;
            if (result.success && result.state !== undefined && result.projectFile !== undefined) {
                this.stateManager.setState(result.state, false);
                this.stateManager.setProjectPath(result.projectFile);
                this.stateManager.markClean();
                await this.stateManager.addRecentProject(result.projectFile);
                this.syncFormFromState();
                this.builtTemplateId = result.state.templateId;
                this.quickStartNotice = undefined;
            }
            this.statusMessage = result.success
                ? { tone: 'info', text: `Case written to ${result.caseDirectory ?? request.outputDirectory}.` }
                : { tone: 'error', text: result.error ?? 'The case could not be built.' };
        } catch (error) {
            this.statusMessage = { tone: 'error', text: `Case build failed: ${this.errorMessage(error)}` };
        } finally {
            this.buildBusy = false;
            this.refresh();
        }
    }

    /**
     * Start a solver run through the streaming RPC.
     *
     * The start request is followed by a bounded poll loop. A start failure
     * falls back to the blocking bridge exactly once, so an older backend or a
     * transient streaming error still produces a run result.
     */
    protected async runGuidedCase(restart?: OpenFOAMRestartPoint): Promise<void> {
        const custom = this.customProject;
        if (!restart && custom?.kind === 'custom' && this.stateManager.dirty && !(await this.saveProject())) {
            return;
        }
        const projectFile = this.projectFile();
        if (custom?.kind === 'custom' && this.customProbe.state !== 'checked') {
            await this.checkCustomTools();
            if (projectFile !== this.projectFile()) {
                return;
            }
        }
        const solver = restart ? 'OpenFOAM continuation' : custom?.kind === 'custom' ? custom.solver : this.activeSolver;
        const origin = restart ? this.savedRuns.find(({ id }) => id === restart.runId) : undefined;
        const restartReason = restart ? this.continuationReason(origin) : undefined;
        const gate = restart ? { enabled: !restartReason, reason: restartReason } : this.activeRunGate();
        if (!gate.enabled || projectFile === undefined) {
            this.statusMessage = { tone: 'error', text: gate.reason ?? 'The case cannot be run yet.' };
            this.refresh();
            return;
        }
        this.runBusy = true;
        this.noticeRunGate('Wait for the current operation.');
        this.runResult = undefined;
        this.summaryResult = undefined;
        this.selectedSavedRunId = undefined;
        this.streamSnapshot = createRunStreamSnapshot();
        this.streamNextSequence = 0;
        this.streamPollFailures = 0;
        this.streamCancelling = false;
        this.streamActive = false;
        this.streamJobId = undefined;
        this.runStartedAt = Date.now();
        this.startRunTimer();
        const entryId = `run-${this.runStartedAt}`;
        this.streamEntryId = entryId;
        this.runHistory = appendRunHistory(this.runHistory, {
            id: entryId,
            status: 'running',
            startedAt: new Date(this.runStartedAt).toISOString(),
            logTail: '',
            artifacts: []
        });
        this.selectedRunId = entryId;
        this.statusMessage = { tone: 'info', text: `Starting streamed ${solver} run…` };
        this.refresh();
        const request = {
            projectFile,
            saveRun: true,
            restart,
            ...(this.workspaceRoot() === undefined ? {} : { workingDirectory: this.workspaceRoot() })
        };
        let start;
        try {
            start = await this.frontendService.runCaseStream(request);
        } catch {
            // A disconnected start request may already have reached the backend.
            start = undefined;
        }
        if (this.isDisposed || this.projectFile() !== projectFile || this.streamEntryId !== entryId) {
            return;
        }
        if (start?.success === true && start.jobId !== undefined) {
            this.streamJobId = start.jobId;
            this.streamActive = true;
            this.applyStreamEvents(start.events);
            this.statusMessage = {
                tone: 'info',
                text: `${solver} is running. Live progress and the log update while it runs.`
            };
            this.scheduleStreamPoll();
            this.refresh();
            return;
        }
        const reason = start?.error ?? 'OpenFOAM Studio lost the connection while starting the solver.';
        if (!start || start.findings.some(({ code }) => code === 'openfoam.active-stream')) {
            this.stopRunTimer();
            this.runBusy = false;
            this.runHistory = this.runHistory.filter(({ id }) => id !== entryId);
            this.selectedRunId = undefined;
            this.streamEntryId = undefined;
            this.statusMessage = { tone: 'error', text: reason };
            await this.loadSavedRuns();
            this.refresh();
            return;
        }
        await this.runBlockingFallback(request, entryId, reason);
    }

    /** Proposed launch runtime for the existing Continue confirmation. */
    protected proposedContinueRuntime(run: SavedFfnRun): OpenFOAMRuntimeProposal {
        const applied = this.toolchainResolution?.runtime;
        let toolchain: OpenFOAMRuntimeToolchain;
        if (applied !== undefined) {
            const provenance: OpenFOAMRuntimeSelectionProvenance =
                applied.provenance === 'request' ||
                applied.provenance === 'project' ||
                applied.provenance === 'setting' ||
                applied.provenance === 'managed'
                    ? applied.provenance
                    : 'managed';
            toolchain = { state: 'applied', provenance, toolchainId: applied.descriptor.id };
        } else {
            toolchain = { state: 'ambient' };
        }
        return {
            launch: {
                ...(run.solver === undefined ? {} : { solver: run.solver }),
                executionMode: run.remote?.mode ?? 'local',
                processes: (this.customProject?.kind === 'custom' ? this.customProject.processes : undefined) ?? run.processes ?? 1,
                toolchain
            }
        };
    }

    /** Bounded runtime difference text for the continuation review. */
    protected continuationRuntimeMessage(run: SavedFfnRun): string {
        const comparison = compareOpenFOAMRuntime(run.runtime, this.proposedContinueRuntime(run));
        if (!comparison.available) {
            return comparison.message;
        }
        const changed = comparison.fields.filter(({ state }) => state !== 'same');
        if (changed.length === 0) {
            return 'The proposed runtime matches the original attempt.';
        }
        return changed.map(({ label, original, proposed }) => `${label}: ${original} → ${proposed}`).join('\n');
    }

    protected async continueCustomRun(runId: string, timeId: string): Promise<void> {
        const projectFile = this.projectFile();
        const start = Number(timeId);
        const end = await new SingleTextInputDialog({
            title: `Continue the run from ${timeId} s`,
            placeholder: 'New end time (s)',
            confirmButtonLabel: 'Review continuation',
            validate: (value) =>
                Number.isFinite(Number(value)) && Number(value) > start ? true : 'Enter a time later than the selected time.'
        }).open();
        const origin = this.savedRuns.find(({ id }) => id === runId);
        if (
            end !== undefined &&
            (await new ConfirmDialog({
                title: 'Review OpenFOAM continuation',
                ok: 'Run continuation',
                msg: `Create a separate attempt from checkpoint ${timeId} s and run until ${Number(end)} s? The saved case supplies the solver, mesh, and boundary conditions. Time step and write interval are limited to the new run duration.\n\nRuntime comparison (historical evidence is not rewritten):\n${
                    origin === undefined ? OPENFOAM_RUNTIME_HISTORY_UNAVAILABLE : this.continuationRuntimeMessage(origin)
                }`
            }).open())
        ) {
            if (this.projectFile() === projectFile && this.savedRuns.some(({ id }) => id === runId)) {
                this.showTab('run');
                await this.runGuidedCase({ runId, timeId, endTime: Number(end) });
            }
        }
    }

    private async findLatestCheckpoint(run: SavedFfnRun): Promise<void> {
        const projectFile = this.projectFile();
        if (!projectFile) {
            return;
        }
        const request = { runId: run.id, busy: true };
        this.recovery = request;
        this.refresh();
        try {
            const result = await this.frontendService.listRunCheckpoints({ projectFile, runId: run.id });
            if (this.recovery === request) {
                this.recovery = {
                    runId: run.id,
                    timeId: result.times.at(-1),
                    detail: result.findings[0]?.message ?? (result.times.length ? undefined : 'No complete local checkpoint was found.')
                };
            }
        } catch (error) {
            if (this.recovery === request) {
                this.recovery = { runId: run.id, detail: this.errorMessage(error) };
            }
        }
        this.refresh();
    }

    /** Fold one batch of stream events into the live snapshot and history row. */
    protected applyStreamEvents(events: readonly FfnRunEvent[] | undefined): void {
        if (events === undefined || events.length === 0) {
            return;
        }
        this.streamSnapshot = reduceRunEvents(this.streamSnapshot, events);
        this.streamNextSequence = Math.max(this.streamNextSequence, this.streamSnapshot.lastSequence);
        this.syncRunningHistory();
    }

    /** Keep the running history row's values and bounded log current. */
    protected syncRunningHistory(): void {
        const entryId = this.streamEntryId;
        if (entryId === undefined) {
            return;
        }
        this.runHistory = appendRunHistory(this.runHistory, {
            id: entryId,
            status: 'running',
            startedAt: new Date(this.runStartedAt ?? Date.now()).toISOString(),
            ...(this.streamSnapshot.keff === undefined ? {} : { keff: this.streamSnapshot.keff }),
            ...(this.streamSnapshot.power === undefined ? {} : { power: this.streamSnapshot.power }),
            logTail: streamLogText(this.streamSnapshot),
            artifacts: []
        });
    }

    /** Schedule the next bounded poll while the stream is active. */
    protected scheduleStreamPoll(): void {
        this.runStreamController.schedulePoll();
    }

    /** Poll once and either reschedule or finish the run. */
    protected async pollRunStream(): Promise<void> {
        await this.runStreamController.pollOnce();
    }

    /** Keep the solver running while the dashboard reconnects. */
    protected handleStreamPollFailure(error: unknown): void {
        this.runStreamController.handlePollFailure(error);
    }

    /** Finish a streamed run from a terminal poll result. */
    protected finishRunStream(result: RunFfnStreamEventsResult, jobId: string): void {
        this.streamActive = false;
        this.streamCancelling = false;
        this.streamJobId = undefined;
        this.stopStreamPolling();
        this.stopRunTimer();
        this.runBusy = false;
        const terminal = result.result ?? this.syntheticRunResult(result, jobId);
        this.runResult = terminal;
        const status =
            result.status === 'done' ? (terminal.success ? 'succeeded' : 'failed') : result.status === 'cancelled' ? 'cancelled' : 'failed';
        this.finishRunHistory(status, terminal, terminal.error ?? result.error);
        this.statusMessage =
            status === 'succeeded'
                ? { tone: 'info', text: this.solverCompletionMessage(terminal.keff) }
                : status === 'cancelled'
                  ? { tone: 'info', text: 'The solver run was cancelled.' }
                  : { tone: 'error', text: terminal.error ?? result.error ?? 'The solver run did not complete.' };
        void this.loadSavedRuns(true);
        this.refresh();
    }

    protected solverCompletionMessage(keff?: number): string {
        if (this.customProject?.kind === 'custom') {
            return 'OpenFOAM run finished.';
        }
        return keff === undefined ? `${this.activeSolver} finished.` : `${this.activeSolver} finished with k-eff ${formatKeff(keff)}.`;
    }

    /** Build a terminal result from the folded stream when the backend omits one. */
    protected syntheticRunResult(result: RunFfnStreamEventsResult, jobId: string): RunFfnCaseResult {
        const success = result.status === 'done';
        const error =
            result.error ??
            (result.status === 'cancelled'
                ? 'The solver run was cancelled.'
                : result.status === 'unknown'
                  ? `The streamed job ${jobId} is no longer known.`
                  : success
                    ? undefined
                    : 'The streamed solver run did not complete.');
        return {
            success,
            ...(this.streamSnapshot.keff === undefined ? {} : { keff: this.streamSnapshot.keff }),
            ...(this.streamSnapshot.power === undefined ? {} : { power: this.streamSnapshot.power }),
            logTail: streamLogText(this.streamSnapshot),
            artifacts: result.result?.artifacts ?? [],
            findings: result.findings,
            ...(error === undefined ? {} : { error })
        };
    }

    /** Record the terminal run-history row. */
    protected finishRunHistory(status: OpenFOAMRunHistoryEntry['status'], result: RunFfnCaseResult, error?: string): void {
        const entryId = this.streamEntryId;
        if (entryId === undefined) {
            return;
        }
        this.runHistory = appendRunHistory(this.runHistory, {
            id: entryId,
            status,
            startedAt: new Date(this.runStartedAt ?? Date.now()).toISOString(),
            finishedAt: new Date().toISOString(),
            ...(result.keff === undefined ? {} : { keff: result.keff }),
            ...(result.power === undefined ? {} : { power: result.power }),
            logTail: result.logTail || streamLogText(this.streamSnapshot),
            artifacts: result.artifacts,
            ...(error === undefined ? {} : { error })
        });
        this.streamEntryId = undefined;
    }

    /** Blocking fallback used when the streaming start request fails. */
    protected async runBlockingFallback(
        request: { projectFile: string; workingDirectory?: string; saveRun?: boolean },
        entryId: string,
        note: string
    ): Promise<void> {
        this.streamActive = false;
        this.streamJobId = undefined;
        this.streamNextSequence = 0;
        this.streamEntryId = entryId;
        this.statusMessage = {
            tone: 'info',
            text: `${note} Falling back to the blocking solver run; live progress is not available.`
        };
        this.refresh();
        try {
            const result = await this.frontendService.runCase(request);
            if (this.streamEntryId !== entryId) {
                return;
            }
            this.runResult = result;
            this.finishRunHistory(result.success ? 'succeeded' : 'failed', result, result.error);
            this.statusMessage = result.success
                ? { tone: 'info', text: this.solverCompletionMessage(result.keff) }
                : { tone: 'error', text: result.error ?? 'The solver run did not complete.' };
        } catch (error) {
            if (this.streamEntryId !== entryId) {
                return;
            }
            const message = `Solver run failed: ${this.errorMessage(error)}`;
            const failed: RunFfnCaseResult = {
                success: false,
                logTail: '',
                artifacts: [],
                findings: [],
                error: message
            };
            this.runResult = failed;
            this.finishRunHistory('failed', failed, message);
            this.statusMessage = { tone: 'error', text: message };
        } finally {
            if (this.projectFile() === request.projectFile && (this.streamEntryId === undefined || this.streamEntryId === entryId)) {
                this.stopRunTimer();
                this.runBusy = false;
                void this.loadSavedRuns(true);
                this.refresh();
            }
        }
    }

    /** Cancel the active streamed job; polling decides when it has stopped. */
    protected async cancelRun(): Promise<void> {
        const jobId = this.streamJobId;
        if (jobId === undefined || this.streamCancelling) {
            return;
        }
        this.streamCancelling = true;
        this.statusMessage = { tone: 'info', text: 'Cancelling the solver run…' };
        this.refresh();
        try {
            const result = await this.frontendService.cancelRun({ jobId });
            if (!result.success) {
                this.streamCancelling = false;
                this.statusMessage = { tone: 'error', text: result.error ?? 'The solver run could not be cancelled.' };
            } else {
                this.statusMessage = { tone: 'info', text: 'Cancel requested; waiting for the solver to stop.' };
            }
        } catch (error) {
            this.streamCancelling = false;
            this.statusMessage = { tone: 'error', text: `Cancel failed: ${this.errorMessage(error)}` };
        }
        this.refresh();
    }

    protected startRunTimer(): void {
        this.runStreamController.startRunTimer();
    }

    protected stopRunTimer(): void {
        this.runStreamController.stopRunTimer();
    }

    /** Stop the stream polling timer without changing the job state. */
    protected stopStreamPolling(): void {
        this.runStreamController.stopPolling();
    }

    /** Read k-eff, power, residuals, and artifacts from the built case. */
    protected async summarizeResults(): Promise<boolean> {
        const caseDirectory = this.summaryCaseDirectory();
        const gate = this.activeSummaryGate();
        if (!gate.enabled || caseDirectory === undefined) {
            this.statusMessage = { tone: 'error', text: gate.reason ?? 'There is no case directory to summarize.' };
            this.refresh();
            return false;
        }
        this.summarizeBusy = true;
        this.summaryResult = undefined;
        this.statusMessage = undefined;
        this.refresh();
        try {
            const result = await this.frontendService.summarizeResults({ caseDirectory });
            if (this.summaryCaseDirectory() !== caseDirectory) {
                return false;
            }
            this.summaryResult = result;
            this.statusMessage = result.success
                ? { tone: 'info', text: 'Results summarized from the case directory.' }
                : { tone: 'error', text: result.error ?? 'The results could not be summarized.' };
            return result.success;
        } catch (error) {
            this.statusMessage = { tone: 'error', text: `Results summary failed: ${this.errorMessage(error)}` };
            return false;
        } finally {
            this.summarizeBusy = false;
            this.refresh();
        }
    }

    /** Results shown by the Results tab: a real summary or the latest run. */
    protected resultsSummary(): SummarizeFfnResultsResult | undefined {
        if (this.summaryResult !== undefined) {
            return this.summaryResult;
        }
        const saved = this.selectedSavedRun();
        if (saved !== undefined) {
            return saved.result === undefined ? undefined : summaryFromRun(saved.result, undefined);
        }
        if (this.runResult !== undefined) {
            return summaryFromRun(this.runResult, streamResiduals(this.streamSnapshot));
        }
        if (this.streamActive) {
            const live: RunFfnCaseResult = {
                success: true,
                ...(this.streamSnapshot.keff === undefined ? {} : { keff: this.streamSnapshot.keff }),
                ...(this.streamSnapshot.power === undefined ? {} : { power: this.streamSnapshot.power }),
                logTail: streamLogText(this.streamSnapshot),
                artifacts: [],
                findings: []
            };
            return summaryFromRun(live, streamResiduals(this.streamSnapshot));
        }
        return undefined;
    }

    protected selectedSavedRun(): SavedFfnRun | undefined {
        if (this.customProject?.kind === 'external' && this.externalInspection?.success && this.projectFile()) {
            return {
                id: 'external',
                templateId: 'external',
                startedAt: this.customProject.metadata.created,
                status: 'succeeded',
                caseDirectory: this.externalInspection.caseDirectory,
                snapshotFile: this.projectFile()!
            };
        }
        return this.savedRuns.find((run) => run.id === this.selectedSavedRunId);
    }

    protected summaryCaseDirectory(): string | undefined {
        const selected = this.selectedSavedRun();
        return selected === undefined ? this.caseDirectory() : selected.caseDirectory;
    }

    protected resultsPreferences(): OpenFOAMResultsPreferences | undefined {
        const current = this.stateManager.state;
        if (!current || (isCustomProject(current) && current.kind === 'external')) {
            return undefined;
        }
        return current.results;
    }

    protected pinnedReferenceId(): string | undefined {
        return this.resultsPreferences()?.referenceRunId;
    }

    protected pinnedReferenceRun(): SavedFfnRun | undefined {
        return pinnedRun(this.savedRuns, this.pinnedReferenceId());
    }

    protected activeResultsView(saved: SavedFfnRun | undefined): OpenFOAMResultsView {
        if (this.resultsView === 'sampling' && !this.hasSavedFields(saved)) {
            return 'overview';
        }
        if (this.resultsView === 'fields' && saved === undefined) {
            return 'overview';
        }
        return this.resultsView;
    }

    protected resultsViewTabDomId(view: OpenFOAMResultsView): string {
        return `${this.domIdPrefix()}-results-view-${view}`;
    }

    protected resultsViewPanelDomId(): string {
        return `${this.domIdPrefix()}-results-view-panel`;
    }

    protected handleResultsViewKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
        const saved = this.selectedSavedRun();
        const enabled = OPENFOAM_RESULTS_VIEWS.filter(
            (view) =>
                view.id === 'overview' ||
                (view.id === 'fields' && saved !== undefined) ||
                (view.id === 'sampling' && this.hasSavedFields(saved))
        );
        const current = this.activeResultsView(saved);
        const index = enabled.findIndex(({ id }) => id === current);
        const next =
            event.key === 'ArrowRight'
                ? (index + 1) % enabled.length
                : event.key === 'ArrowLeft'
                  ? (index - 1 + enabled.length) % enabled.length
                  : event.key === 'Home'
                    ? 0
                    : event.key === 'End'
                      ? enabled.length - 1
                      : undefined;
        if (next === undefined || index < 0) {
            return;
        }
        event.preventDefault();
        this.resultsView = enabled[next].id;
        if (this.resultsView === 'overview') {
            void this.loadSelectedRunConservation();
        }
        this.refresh();
        window.requestAnimationFrame(() => document.getElementById(this.resultsViewTabDomId(enabled[next].id))?.focus());
    }

    protected async togglePinnedReference(run: SavedFfnRun): Promise<void> {
        const projectFile = this.projectFile();
        const current = this.stateManager.state;
        if (
            !projectFile ||
            !current ||
            (isCustomProject(current) && current.kind === 'external') ||
            this.runDisplayBusy ||
            !runCanPin(run)
        ) {
            return;
        }
        const isPinned = this.pinnedReferenceId() === run.id;
        this.runDisplayBusy = true;
        this.statusMessage = undefined;
        try {
            const results: OpenFOAMResultsPreferences = { ...(current.results ?? {}) };
            if (isPinned) {
                delete results.referenceRunId;
            } else {
                results.referenceRunId = run.id;
            }
            this.stateManager.setState({ ...current, results }, true);
            if (!(await this.saveProject({ preserveContext: true }))) {
                this.stateManager.setState(current);
                this.statusMessage = { tone: 'error', text: 'Could not save the pinned reference.' };
            } else {
                this.statusMessage = {
                    tone: 'info',
                    text: isPinned ? 'Reference unpinned.' : `Pinned ${savedRunLabel(run)} as the project reference.`
                };
            }
        } finally {
            this.runDisplayBusy = false;
            this.refresh();
        }
    }

    protected async renameAttempt(run: SavedFfnRun): Promise<void> {
        const projectFile = this.projectFile();
        if (!projectFile || this.runDisplayBusy) {
            return;
        }
        const name = await new SingleTextInputDialog({
            title: 'Name saved attempt',
            initialValue: run.displayName ?? '',
            placeholder: 'e.g. Heated channel, baseline',
            validate: (input) =>
                input.trim() === '' || normalizeRunName(input) !== undefined
                    ? true
                    : 'Use 1-80 characters: letters, numbers, spaces, or . _ -'
        }).open();
        if (name === undefined || this.projectFile() !== projectFile) {
            return;
        }
        this.runDisplayBusy = true;
        try {
            const result = await this.frontendService.updateRunDisplay({ projectFile, runId: run.id, name });
            if (!result.success) {
                this.statusMessage = {
                    tone: 'error',
                    text: result.findings[0]?.message ?? 'Could not rename the saved attempt.'
                };
            } else {
                this.statusMessage = {
                    tone: 'info',
                    text: name.trim() ? `Renamed the attempt to ${name.trim()}.` : 'Attempt name reset to its timestamp.'
                };
                await this.loadSavedRuns();
            }
        } catch (error) {
            this.statusMessage = { tone: 'error', text: `Could not rename the saved attempt: ${this.errorMessage(error)}` };
        } finally {
            this.runDisplayBusy = false;
            this.refresh();
        }
    }

    protected updateRunNotes(run: SavedFfnRun, value: string): void {
        this.runNotesDraft = { runId: run.id, value };
        this.refresh();
    }

    protected async saveAttemptNotes(run: SavedFfnRun): Promise<void> {
        const projectFile = this.projectFile();
        if (!projectFile || this.runDisplayBusy) {
            return;
        }
        const notes = this.runNotesDraft?.runId === run.id ? this.runNotesDraft.value : (run.notes ?? '');
        this.runDisplayBusy = true;
        try {
            const result = await this.frontendService.updateRunDisplay({ projectFile, runId: run.id, notes });
            if (!result.success) {
                this.statusMessage = {
                    tone: 'error',
                    text: result.findings[0]?.message ?? 'Could not save the attempt notes.'
                };
            } else {
                this.runNotesDraft = undefined;
                this.statusMessage = { tone: 'info', text: notes.trim() ? 'Attempt notes saved.' : 'Attempt notes cleared.' };
                await this.loadSavedRuns();
            }
        } catch (error) {
            this.statusMessage = { tone: 'error', text: `Could not save the attempt notes: ${this.errorMessage(error)}` };
        } finally {
            this.runDisplayBusy = false;
            this.refresh();
        }
    }

    protected clearPlacement(): void {
        this.placementRequest++;
        this.placementWidget?.setPlacement(undefined);
        this.placementWidget = undefined;
        this.placementScope = undefined;
        this.placementDraft = undefined;
    }

    protected async openPlacement(run: SavedFfnRun, mode: 'point' | 'plane', target?: SampleDraft): Promise<void> {
        const projectFile = this.projectFile();
        const inventory = this.fieldInventory;
        const selection = this.fieldSelection;
        if (!projectFile || !inventory?.success || run.id !== this.fieldRunId) {
            this.statusMessage = {
                tone: 'error',
                text: 'Open the attempt in Fields and wait for its written fields before placing a sample.'
            };
            this.refresh();
            return;
        }
        const region = inventory.regions.find(({ id }) => id === (target?.region ?? selection?.region));
        const requested = target?.field;
        const time = requested
            ? (region?.times.find(
                  ({ id, fields }) =>
                      id === selection?.timeId &&
                      fields.some(
                          (field) =>
                              field.name === requested.name &&
                              field.unit === requested.unit &&
                              field.components === requested.components &&
                              field.dimensions.join(',') === requested.dimensions.join(',')
                      )
              ) ??
              [...(region?.times ?? [])]
                  .reverse()
                  .find(({ fields }) =>
                      fields.some(
                          (field) =>
                              field.name === requested.name &&
                              field.unit === requested.unit &&
                              field.components === requested.components &&
                              field.dimensions.join(',') === requested.dimensions.join(',')
                      )
                  ))
            : region?.times.find(({ id }) => id === selection?.timeId);
        const field = requested
            ? time?.fields.find(
                  (candidate) =>
                      candidate.name === requested.name &&
                      candidate.unit === requested.unit &&
                      candidate.components === requested.components &&
                      candidate.dimensions.join(',') === requested.dimensions.join(',')
              )
            : time?.fields.find(({ name }) => name === selection?.name);
        if (!region || !time || !field) {
            this.statusMessage = {
                tone: 'error',
                text: 'The selected sample region or field has no written data in this attempt.'
            };
            this.refresh();
            return;
        }
        this.fieldSelection = { region: region.id, timeId: time.id, name: field.name };
        this.clearPlacement();
        const placementRequest = this.placementRequest;
        const request = this.fieldRequest;
        const current = () =>
            !this.isDisposed &&
            placementRequest === this.placementRequest &&
            request === this.fieldRequest &&
            this.projectFile() === projectFile &&
            this.selectedSavedRun()?.id === run.id;
        try {
            const widget = await this.widgetManager.getOrCreateWidget<OpenFOAMDerivedViewWidget>(OpenFOAMDerivedViewWidget.ID, {
                id: OpenFOAMDerivedViewWidget.widgetId(projectFile, run.id)
            });
            if (!current()) {
                return;
            }
            widget.setSource(this.savedRunViewerSource(projectFile, run, inventory), runViewerSelection(field, time.id, region.id));
            this.configureDerivedViewWidget(widget, projectFile, run, inventory);
            if (!widget.isAttached) {
                await this.shell.addWidget(widget, { area: 'main' });
            }
            if (!current()) {
                return;
            }
            await this.shell.activateWidget(widget.id);
            if (!current()) {
                return;
            }
            if (widget.getProps().warpEnabled) {
                widget.applyProps({ warpEnabled: false });
                this.statusMessage = {
                    tone: 'info',
                    text: 'Warp deformation is off while placing so picks use unwarped mesh coordinates.'
                };
            }
            this.placementWidget = widget;
            this.placementScope = { projectFile, runId: run.id, request, mode, target };
            widget.setPlacement({
                mode,
                regionId: region.id,
                planeNormal: dominantAxisNormal,
                onPick: (hit) => {
                    if (current()) {
                        this.applyPlacement(hit);
                    }
                }
            });
        } catch (error) {
            if (current()) {
                this.fieldExportFindings = [
                    { code: 'openfoam.placement-open-failed', severity: 'error', message: this.errorMessage(error) }
                ];
                this.refresh();
            }
        }
    }

    protected applyPlacement(hit: NativeSeriesPlacementHit): void {
        const scope = this.placementScope;
        const inventory = this.fieldInventory;
        const projectFile = this.projectFile();
        const run = this.selectedSavedRun();
        if (
            !scope ||
            !inventory?.success ||
            !projectFile ||
            !run ||
            this.projectFile() !== scope.projectFile ||
            run.id !== scope.runId ||
            this.fieldRequest !== scope.request
        ) {
            return;
        }
        const region = inventory.regions.find(({ id }) => id === hit.regionId);
        const time = region?.times.find(({ id }) => id === hit.timeId);
        const field = time?.fields.find((candidate) => runViewerQuantityId(candidate) === hit.quantityId);
        if (!region || !time || !field) {
            this.fieldExportFindings = [
                {
                    code: 'openfoam.placement-unavailable',
                    severity: 'warning',
                    message: 'That written time or field is no longer available in the selected region.'
                }
            ];
            this.refresh();
            return;
        }
        const existing = this.placementDraft ?? scope.target;
        const reusable =
            existing !== undefined &&
            existing.kind === scope.mode &&
            existing.region === region.id &&
            existing.field !== undefined &&
            sameSampleQuantity(existing.field, field);
        const units = reusable ? existing.units : 'm';
        const position: [number, number, number] =
            units === 'm'
                ? [hit.position[0], hit.position[1], hit.position[2]]
                : convertSampleVector([hit.position[0], hit.position[1], hit.position[2]], 'm', units);
        const location = {
            id: reusable ? existing.id : generateUuid(),
            label: reusable ? existing.label : '',
            region: region.id,
            units,
            position,
            field: { name: field.name, unit: field.unit, components: field.components, dimensions: field.dimensions }
        };
        const sample: OpenFOAMSample =
            scope.mode === 'plane'
                ? {
                      ...location,
                      kind: 'plane',
                      normal: hit.normal ?? [1, 0, 0]
                  }
                : { ...location, kind: 'point' };
        this.placementDraft = sample;
        this.fieldSelection = { region: region.id, timeId: time.id, name: field.name };
        this.resultsView = 'sampling';
        this.statusMessage = {
            tone: 'info',
            text: `${reusable ? 'Placement updated' : 'Placement added'} in Sampling. Name the sample and save it in this project.`
        };
        this.refresh();
    }

    protected async loadSavedRuns(selectLatest = false): Promise<void> {
        const projectFile = this.projectFile();
        if (projectFile === undefined) {
            return;
        }
        const request = ++this.savedRunsRequest;
        if (this.customProject?.kind === 'external') {
            const result = await this.frontendService.customCase({ operation: 'inspectExternal', projectFile });
            if (request === this.savedRunsRequest && !this.isDisposed) {
                this.externalInspection = result;
                this.savedRunFindings = result.findings;
                void this.loadSavedFields(true);
                this.refresh();
            }
            return;
        }
        try {
            const { runs, findings, activeStream } = await this.frontendService.listSavedRuns(projectFile);
            if (request !== this.savedRunsRequest || this.isDisposed) {
                return;
            }
            this.savedRuns = runs;
            this.savedRunFindings = findings;
            if (activeStream && !this.runBusy && !this.streamActive && this.projectFile() === projectFile) {
                this.runBusy = true;
                this.runResult = undefined;
                this.streamJobId = activeStream.jobId;
                this.streamEntryId = activeStream.runId;
                this.streamSnapshot = createRunStreamSnapshot();
                this.streamNextSequence = 0;
                this.streamPollFailures = 0;
                this.streamActive = true;
                this.runStartedAt = Date.parse(activeStream.startedAt);
                this.startRunTimer();
                this.runHistory = appendRunHistory(this.runHistory, {
                    id: activeStream.runId,
                    startedAt: activeStream.startedAt,
                    status: 'running',
                    logTail: '',
                    artifacts: []
                });
                this.selectedRunId = activeStream.runId;
                this.statusMessage = { tone: 'info', text: 'Reconnected to the running OpenFOAM solver.' };
                this.scheduleStreamPoll();
            }
            if (
                !this.runBusy &&
                this.selectedSavedRunId !== '' &&
                (selectLatest || this.selectedSavedRunId === undefined || !runs.some((run) => run.id === this.selectedSavedRunId))
            ) {
                const previous = this.selectedSavedRunId;
                this.selectedSavedRunId = preferredRun(runs, this.pinnedReferenceId(), this.selectedSavedRunId)?.id;
                if (previous !== this.selectedSavedRunId) {
                    this.clearPlacement();
                    this.runNotesDraft = undefined;
                }
            }
            if (this.activeTab === 'results') {
                void this.loadSavedFields();
            }
            this.refresh();
        } catch (error) {
            if (request === this.savedRunsRequest && !this.isDisposed) {
                this.savedRunFindings = [
                    { severity: 'warning', code: 'openfoam.run-history-unreadable', message: this.errorMessage(error) }
                ];
                this.refresh();
            }
        }
    }

    protected hasSavedFields(run: SavedFfnRun | undefined): run is SavedFfnRun {
        return (
            hasStoppedCustomCase(run) ||
            (run?.status === 'succeeded' &&
                run.caseDirectory !== undefined &&
                ['2d-fftf', 'generic-pwr', 'external'].includes(run.templateId ?? ''))
        );
    }

    protected resetSavedFields(): void {
        this.clearPlacement();
        this.fieldRequest++;
        this.fieldProbe = { state: 'unchecked' };
        this.fieldRunId = undefined;
        this.fieldInventory = undefined;
        this.fieldSelection = undefined;
        this.fieldExportBusy = false;
        this.fieldComparisonBusy = false;
        this.fieldExportFindings = [];
    }

    protected async loadSavedFields(force = false): Promise<void> {
        const run = this.selectedSavedRun();
        const projectFile = this.projectFile();
        if (run !== undefined && projectFile !== undefined) {
            void this.loadSelectedRunConservation();
        }
        if (!this.hasSavedFields(run) || projectFile === undefined) {
            this.resetSavedFields();
            return;
        }
        const sameRun = this.fieldRunId === run.id;
        if (sameRun && this.fieldInventory && !force) {
            return;
        }
        const previous = sameRun ? this.fieldSelection : undefined;
        this.resetSavedFields();
        this.fieldRunId = run.id;
        const request = this.fieldRequest;
        if (this.customProject) {
            this.fieldProbe = { state: 'checking' };
            void this.probeRuntime('fieldEnvironment', projectFile).then((result) => {
                if (request === this.fieldRequest && !this.isDisposed) {
                    this.fieldProbe = { state: 'checked', result };
                    this.refresh();
                }
            });
        }
        this.refresh();
        try {
            const inventory = await this.frontendService.listRunFields({ projectFile, runId: run.id });
            if (request !== this.fieldRequest || this.isDisposed) {
                return;
            }
            this.fieldInventory = inventory;
            this.selectSavedField(previous?.region, previous?.timeId, previous?.name);
            const current = this.fieldSelection;
            if (
                previous &&
                (!current || current.region !== previous.region || current.timeId !== previous.timeId || current.name !== previous.name)
            ) {
                this.fieldExportFindings = [
                    {
                        code: 'openfoam.field-selection-unavailable',
                        severity: 'warning',
                        message: current
                            ? `The previous selection (${previous.region} · ${previous.timeId} · ${previous.name}) is unavailable. Showing ${current.region} · ${current.timeId} · ${current.name}.`
                            : `The previous selection (${previous.region} · ${previous.timeId} · ${previous.name}) is no longer available.`
                    }
                ];
            }
        } catch (error) {
            if (request === this.fieldRequest && !this.isDisposed) {
                this.fieldInventory = {
                    success: false,
                    regions: [],
                    findings: [{ code: 'openfoam.field-inventory-failed', severity: 'error', message: this.errorMessage(error) }]
                };
                this.refresh();
            }
        }
    }

    protected selectSavedField(regionId?: string, timeId?: string, fieldName?: string): void {
        const regions = this.fieldInventory?.regions ?? [];
        const region = regions.find((entry) => entry.id === regionId) ?? regions[0];
        const time = region?.times.find((entry) => entry.id === timeId) ?? region?.times[0];
        const field = time?.fields.find((entry) => entry.name === fieldName) ?? time?.fields[0];
        this.fieldSelection = region && time && field ? { region: region.id, timeId: time.id, name: field.name } : undefined;
        this.fieldExportFindings = [];
        this.refresh();
    }

    protected async openSavedRunViewer(run: SavedFfnRun, recipe?: OpenFOAMViewSelection): Promise<void> {
        const projectFile = this.projectFile();
        const inventory = this.fieldInventory;
        const selection = this.fieldSelection;
        const region = inventory?.regions.find(({ id }) => id === selection?.region);
        const time = region?.times.find(({ id }) => id === selection?.timeId);
        const field = time?.fields.find(({ name }) => name === selection?.name);
        if (
            !projectFile ||
            !inventory?.success ||
            !inventory.regions.some((entry) => entry.times.length) ||
            run.id !== this.fieldRunId ||
            run.templateId === 'external' ||
            !region ||
            !time ||
            !field
        ) {
            return;
        }
        const request = this.fieldRequest;
        try {
            const widget = await this.widgetManager.getOrCreateWidget<OpenFOAMDerivedViewWidget>(OpenFOAMDerivedViewWidget.ID, {
                id: OpenFOAMDerivedViewWidget.widgetId(projectFile, run.id)
            });
            if (this.isDisposed || request !== this.fieldRequest) {
                return;
            }
            widget.setPlacement(undefined);
            const clip = recipe?.clip;
            const axis = clip?.normal.findIndex((value) => Math.abs(value) > 1e-12);
            const clipSelection =
                clip && axis !== undefined && axis >= 0
                    ? { axis: (['X', 'Y', 'Z'] as const)[axis], coordinate: clip.origin[axis], invert: clip.normal[axis] < 0 }
                    : undefined;
            widget.setSource(this.savedRunViewerSource(projectFile, run, inventory), {
                ...runViewerSelection(field, time.id, region.id),
                component: recipe?.component,
                clip: clipSelection
            });
            this.configureDerivedViewWidget(widget, projectFile, run, inventory);
            if (!widget.isAttached) {
                await this.shell.addWidget(widget, { area: 'main' });
            }
            await this.shell.activateWidget(widget.id);
        } catch (error) {
            if (request === this.fieldRequest && !this.isDisposed) {
                this.fieldExportFindings = [{ code: 'openfoam.frame-export-failed', severity: 'error', message: this.errorMessage(error) }];
                this.refresh();
            }
        }
    }

    private async inspectVerificationWrite(
        metric: import('../../common/openfoam-sweep').SweepVerificationMetric,
        row: import('../../common/openfoam-sweep').SweepVerificationRow
    ): Promise<void> {
        const projectFile = this.projectFile();
        const runId = row.runId;
        if (!projectFile || !runId) {
            return;
        }
        const stillCurrent = () => !this.isDisposed && this.projectFile() === projectFile;
        try {
            const [attempts, inventory] = await Promise.all([
                this.frontendService.listSavedRuns(projectFile),
                this.frontendService.listRunFields({ projectFile, runId })
            ]);
            const run = attempts.runs.find(({ id }) => id === runId);
            const regionId = metric.point?.region ?? (run?.solver === 'chtMultiRegionFoam' ? 'fluid' : 'default');
            const field = inventory.regions
                .find(({ id }) => id === regionId)
                ?.times.find(({ id }) => id === row.timeId)
                ?.fields.find(({ name }) => name === (metric.point?.field.name ?? (metric.quantity === 'interfaceHeat' ? 'T' : 'p')));
            if (!stillCurrent()) {
                return;
            }
            if (!run || !field) {
                throw new Error('The verification field is no longer available at this written time.');
            }
            const widget = await this.widgetManager.getOrCreateWidget<NativeFieldSeriesWidget>(NativeFieldSeriesWidget.ID, {
                id: `${NativeFieldSeriesWidget.ID}:${projectFile}:${runId}`
            });
            if (!stillCurrent()) {
                return;
            }
            widget.setPlacement(undefined);
            widget.setSource(this.savedRunViewerSource(projectFile, run, inventory), runViewerSelection(field, row.timeId, regionId));
            if (!widget.isAttached) {
                await this.shell.addWidget(widget, { area: 'main' });
            }
            if (stillCurrent()) {
                await this.shell.activateWidget(widget.id);
            }
        } catch (error) {
            if (stillCurrent()) {
                this.sweepError = this.errorMessage(error);
                this.refresh();
            }
        }
    }

    /** Bind one viewer to the attempt and project-level saved derived views. */
    protected configureDerivedViewWidget(
        widget: OpenFOAMDerivedViewWidget,
        projectFile: string,
        run: SavedFfnRun,
        inventory: FfnRunFieldsResult
    ): void {
        widget.configureDerivedViews({ projectFile, runId: run.id, inventory });
        widget.setSavedDerivedViews(openFOAMDerivedViews(this.resultsPreferences()));
        if (!this.derivedViewSubscriptions.has(widget.id)) {
            this.derivedViewSubscriptions.add(widget.id);
            this.toDispose.push(widget.onDidSaveDerivedView((view) => this.persistDerivedView(view)));
        }
    }

    /** Refresh every open OpenFOAM viewer with the project's named derived views. */
    protected syncDerivedViewWidgets(): void {
        const views = openFOAMDerivedViews(this.resultsPreferences());
        for (const widget of this.shell.widgets) {
            if (widget instanceof OpenFOAMDerivedViewWidget) {
                widget.setSavedDerivedViews(views);
            }
        }
    }

    /** Persist a generated named view in Results preferences. */
    protected persistDerivedView(view: OpenFOAMDerivedViewDescriptor): void {
        const current = this.customProject;
        if (current?.kind !== 'custom') {
            this.statusMessage = { tone: 'error', text: 'Open a saved custom project before storing a derived view.' };
            this.refresh();
            return;
        }
        const preferences = current.results;
        const next = upsertOpenFOAMDerivedView(openFOAMDerivedViews(preferences), view);
        if (next === undefined) {
            this.statusMessage = {
                tone: 'error',
                text: 'Derived view names must be unique, and a project stores up to 50 named views.'
            };
            this.refresh();
            return;
        }
        this.stateManager.setState({ ...current, results: withOpenFOAMDerivedViews(preferences, next) });
        this.syncDerivedViewWidgets();
        this.statusMessage = { tone: 'info', text: `Saved derived view ${view.label}.` };
        this.refresh();
    }

    private savedRunViewerSource(
        projectFile: string,
        run: SavedFfnRun,
        inventory: FfnRunFieldsResult
    ): ReturnType<typeof createRunViewerSource> {
        return createRunViewerSource(
            projectFile,
            run.id,
            `${new URI(projectFile).path.name} · ${savedRunLabel(run)}`,
            run.templateId === 'generic-pwr' ? 'h' : 's',
            inventory.regions,
            (selection) => this.frontendService.exportRunFrame(selection)
        );
    }

    private comparisonCandidates(run: SavedFfnRun): SavedFfnRun[] {
        return this.savedRuns.filter((other) => other.id !== run.id && other.templateId !== 'external' && this.hasSavedFields(other));
    }

    private async openSavedPlane(
        projectFile: string,
        run: SavedFfnRun,
        inventory: FfnRunFieldsResult,
        sample: Extract<OpenFOAMSample, { kind: 'plane' }>,
        timeId: string
    ): Promise<void> {
        const region = inventory.regions.find(({ id }) => id === sample.region);
        if (!region) {
            return;
        }
        const times = sampleTimes(region, sample.field).map((time) => ({
            ...time,
            fields: time.fields.filter((field) => sameSampleQuantity(field, sample.field))
        }));
        if (!times.some(({ id }) => id === timeId)) {
            return;
        }
        const source = createRunViewerSource(
            projectFile,
            run.id,
            `${sample.label} · ${region.label} · ${savedRunLabel(run)}`,
            run.templateId === 'generic-pwr' ? 'h' : 's',
            [{ ...region, times }],
            (selection) => this.frontendService.sampleRun({ projectFile, runId: run.id, sample, mode: 'preview', timeId: selection.timeId })
        );
        const request = this.fieldRequest;
        const widget = await this.widgetManager.getOrCreateWidget<NativeFieldSeriesWidget>(NativeFieldSeriesWidget.ID, {
            id: `${NativeFieldSeriesWidget.ID}:plane:${projectFile}:${run.id}:${sample.id}`
        });
        if (this.isDisposed || request !== this.fieldRequest) {
            return;
        }
        widget.setSource(source, { timeId });
        if (!widget.isAttached) {
            await this.shell.addWidget(widget, { area: 'main' });
        }
        await this.shell.activateWidget(widget.id);
    }

    private renderRunSampling(run: SavedFfnRun | undefined): React.ReactNode {
        const projectFile = this.projectFile();
        const inventory = this.fieldInventory;
        const state = this.stateManager.state;
        if (
            !projectFile ||
            !run ||
            (isCustomProject(state) && state.kind === 'external') ||
            run.templateId === 'external' ||
            run.id !== this.fieldRunId ||
            !inventory?.success ||
            !inventory.regions.some(({ times }) => times.length) ||
            (this.customProject && customReadiness({ action: 'fields', probe: this.fieldProbe, inventory }).state !== 'ready')
        ) {
            return null;
        }
        const selection = this.fieldSelection;
        const measurementField = inventory.regions
            .find(({ id }) => id === selection?.region)
            ?.times.find(({ id }) => id === selection?.timeId)
            ?.fields.find(({ name }) => name === selection?.name);
        return (
            <>
                <OpenFOAMRunSampling
                    key={projectFile + ':' + run.id}
                    projectFile={projectFile}
                    runId={run.id}
                    runLabel={savedRunLabel(run)}
                    explain={
                        this.askAiActions.some(({ id }) => id === 'nuke.openfoam.explainRun')
                            ? (measurement) => void this.askAboutResults(run.id, measurement)
                            : undefined
                    }
                    definitions={state.sampling ?? []}
                    regions={inventory.regions}
                    candidates={this.comparisonCandidates(run)}
                    service={this.frontendService}
                    save={async (sampling) => {
                        const current = this.stateManager.state;
                        if (
                            this.projectFile() !== projectFile ||
                            (isCustomProject(current) && current.kind === 'external') ||
                            !this.canSaveForm()
                        ) {
                            return false;
                        }
                        this.stateManager.setState({ ...current, sampling }, true);
                        const saved = !!(await this.saveProject({ preserveContext: true }));
                        if (saved) {
                            this.clearPlacement();
                            this.refresh();
                        }
                        return saved;
                    }}
                    open={(file) => this.openArtifact(file)}
                    openPlane={(sample, time) => this.openSavedPlane(projectFile, run, inventory, sample, time)}
                    placement={this.placementDraft}
                    focusRequest={this.sampleFocus}
                    placementTimeId={selection?.timeId}
                    referenceId={this.pinnedReferenceId() === run.id ? undefined : this.pinnedReferenceId()}
                    place={(draft) => {
                        if (draft.kind === 'point' || draft.kind === 'plane') {
                            void this.openPlacement(run, draft.kind, draft);
                        }
                    }}
                    clearPlacement={() => {
                        this.clearPlacement();
                        this.refresh();
                    }}
                />
                {selection !== undefined && measurementField && (
                    <OpenFOAMRunPatchMeasurement
                        key={JSON.stringify([projectFile, run.id, selection.region, selection.timeId, selection.name])}
                        projectFile={projectFile}
                        runId={run.id}
                        region={selection.region}
                        timeId={selection.timeId}
                        field={measurementField}
                        explain={
                            this.askAiActions.some(({ id }) => id === 'nuke.openfoam.explainRun')
                                ? (measurement) => void this.askAboutResults(run.id, measurement)
                                : undefined
                        }
                        service={this.frontendService}
                        open={(file) => this.openArtifact(file)}
                    />
                )}
            </>
        );
    }

    private async compareSavedRun(run: SavedFfnRun, saved?: OpenFOAMSavedComparison, recipe?: OpenFOAMViewSelection): Promise<void> {
        const projectFile = this.projectFile();
        if (!projectFile || this.fieldComparisonBusy) {
            return;
        }
        const request = this.fieldRequest;
        const current = () => request === this.fieldRequest && !this.isDisposed;
        this.fieldComparisonBusy = true;
        this.fieldExportFindings = [];
        this.refresh();
        try {
            const inventory =
                run.id === this.fieldRunId && this.fieldInventory
                    ? this.fieldInventory
                    : await this.frontendService.listRunFields({ projectFile, runId: run.id });
            if (!inventory?.success || !inventory.regions.some(({ times }) => times.length)) {
                throw new Error(inventory?.findings[0]?.message ?? 'The first attempt has no locally available written fields.');
            }
            if (!current()) {
                return;
            }
            const pinned = this.pinnedReferenceRun();
            const candidates = this.comparisonCandidates(run);
            const ordered =
                pinned && pinned.id !== run.id && candidates.some(({ id }) => id === pinned.id)
                    ? [pinned, ...candidates.filter(({ id }) => id !== pinned.id)]
                    : candidates;
            const picked =
                saved || recipe
                    ? undefined
                    : await this.quickPick.show(
                          ordered.map((candidate) => ({
                              label: savedRunLabel(candidate),
                              description: candidate.id,
                              detail: candidate.id === pinned?.id ? 'Pinned reference' : candidate.status,
                              run: candidate
                          })),
                          { title: 'Compare in Visualizer', placeholder: 'Choose the second saved attempt' }
                      );
            const referenceId = saved?.panes[1].runId ?? recipe?.comparison?.runId;
            const other = referenceId === undefined ? picked?.run : ordered.find(({ id }) => id === referenceId);
            if ((saved || recipe) && !other) {
                throw new Error('The saved comparison reference is no longer available.');
            }
            if (!other || !current()) {
                return;
            }
            const otherInventory = await this.frontendService.listRunFields({ projectFile, runId: other.id });
            if (!current()) {
                return;
            }
            if (!otherInventory.success || !otherInventory.regions.some(({ times }) => times.length)) {
                throw new Error(otherInventory.findings[0]?.message ?? 'The selected attempt has no locally available written fields.');
            }
            const sources = [
                this.savedRunViewerSource(projectFile, run, inventory),
                this.savedRunViewerSource(projectFile, other, otherInventory)
            ] as const;
            const comparison = recipe?.comparison;
            const exact =
                recipe && comparison
                    ? [recipe.write.id, comparison.write.id].map((timeId, index) => {
                          const source = sources[index];
                          const steps = source.steps.find(({ id }) => id === timeId);
                          const field = [inventory, otherInventory][index].regions
                              .find(({ id }) => id === recipe.region)
                              ?.times.find(({ id }) => id === timeId)
                              ?.fields.find(
                                  ({ name, unit, components }) =>
                                      name === recipe.field && unit === recipe.unit && (recipe.component === undefined || components === 3)
                              );
                          if (!field || !steps) {
                              throw new Error('The proposed comparison field is unavailable at one of its exact writes.');
                          }
                          return { ...runViewerSelection(field, timeId, recipe.region), component: recipe.component };
                      })
                    : undefined;
            if (exact && exact[0].quantityId !== exact[1].quantityId) {
                throw new Error('The two saved fields have different quantities or dimensions.');
            }
            const initial = exact ?? saved?.panes.map(({ selection }) => selection) ?? alignSeriesComparison(...sources);
            const restored = saved?.panes.map(({ view }) => normalizeViewerState(view));
            if (
                saved &&
                sources.some((source, index) => {
                    const selection = saved.panes[index].selection;
                    return (
                        !restored?.[index] ||
                        !source.steps.some(({ id }) => id === selection.timeId) ||
                        !source.quantities.some(({ id }) => id === selection.quantityId) ||
                        !selection.regionIds?.every((id) => source.regions.some((region) => region.id === id))
                    );
                })
            ) {
                throw new Error('The saved comparison contains a view, write, field, or region that is no longer available.');
            }
            const pair = `${projectFile}:${run.id}:${other.id}`;
            const [left, right] = await Promise.all(
                ['left', 'right'].map((side) =>
                    this.widgetManager.getOrCreateWidget<NativeFieldSeriesWidget>(NativeFieldSeriesWidget.ID, {
                        id: `${NativeFieldSeriesWidget.ID}:compare:${pair}:${side}`
                    })
                )
            );
            if (!current()) {
                return;
            }
            for (const [index, widget] of [left, right].entries()) {
                widget.leaveComparison();
                const source = sources[index];
                widget.setSource(
                    source,
                    initial?.[index] ?? { timeId: source.steps[source.steps.length - 1].id, quantityId: source.initialQuantityId },
                    restored?.[index]
                );
            }
            if (!left.isAttached) {
                await this.shell.addWidget(left, { area: 'main' });
            }
            if (current()) {
                await this.visualizerComparison.startComparison(
                    [left, right],
                    saved
                        ? {
                              linkCameras: saved.linkCameras,
                              sharedRange: saved.sharedRange,
                              showLabels: saved.showLabels,
                              syncCamera: false
                          }
                        : undefined
                );
                left.pairWith(right);
                if (current()) {
                    this.comparisonView = { projectFile, runIds: [run.id, other.id], widgets: [left, right] };
                }
            }
        } catch (error) {
            if (current()) {
                this.fieldExportFindings = [
                    { code: 'openfoam.run-comparison-failed', severity: 'error', message: this.errorMessage(error) }
                ];
            }
        } finally {
            if (current()) {
                this.fieldComparisonBusy = false;
                this.refresh();
            }
        }
    }

    private async saveComparisonView(): Promise<void> {
        const pair = this.comparisonView;
        const projectFile = this.projectFile();
        const current = this.stateManager.state;
        if (!pair || pair.projectFile !== projectFile || this.runDisplayBusy || (isCustomProject(current) && current.kind === 'external')) {
            return;
        }
        const [left, right] = pair.widgets.map((widget) => (widget.isDisposed ? undefined : widget.getSeriesView()));
        const settings = pair.widgets[0].getViewerSettingsSnapshot()?.comparison;
        if (!left || !right || !settings || !pair.widgets[1].getViewerSettingsSnapshot()?.comparison) {
            this.statusMessage = { tone: 'error', text: 'Wait for both comparison panes to load. Hide the difference view before saving.' };
            this.refresh();
            return;
        }
        const results: OpenFOAMResultsPreferences = {
            ...current.results,
            comparison: {
                panes: [
                    { runId: pair.runIds[0], ...left },
                    { runId: pair.runIds[1], ...right }
                ],
                linkCameras: settings.linkCameras,
                sharedRange: settings.sharedRange,
                showLabels: settings.showLabels
            }
        };
        if (!isOpenFOAMResultsPreferences(results)) {
            this.statusMessage = { tone: 'error', text: 'This comparison exceeds the saved view limits.' };
            this.refresh();
            return;
        }
        const dirty = this.stateManager.dirty;
        this.runDisplayBusy = true;
        try {
            this.stateManager.setState({ ...current, results }, true);
            const saved = await this.saveProject({ preserveContext: true });
            if (this.projectFile() === projectFile) {
                if (!saved) {
                    this.stateManager.setState(current, dirty);
                    if (!dirty) {
                        this.stateManager.markClean();
                    }
                }
                this.statusMessage = saved
                    ? { tone: 'info', text: 'Comparison view saved with the project.' }
                    : { tone: 'error', text: 'Could not save the comparison view.' };
            }
        } finally {
            this.runDisplayBusy = false;
            this.refresh();
        }
    }

    private async reopenComparisonView(): Promise<void> {
        const comparison = this.resultsPreferences()?.comparison;
        const run = this.savedRuns.find(({ id }) => id === comparison?.panes[0].runId);
        if (comparison && run) {
            await this.compareSavedRun(run, comparison);
        } else {
            this.statusMessage = { tone: 'error', text: 'The first attempt of the saved comparison is unavailable.' };
            this.refresh();
        }
    }

    protected async openSavedField(run: SavedFfnRun): Promise<void> {
        const projectFile = this.projectFile();
        const selection = this.fieldSelection;
        if (projectFile === undefined || selection === undefined || this.fieldExportBusy || run.id !== this.fieldRunId) {
            return;
        }
        const request = this.fieldRequest;
        this.fieldExportBusy = true;
        this.fieldExportFindings = [];
        this.refresh();
        try {
            const result = await this.frontendService.exportRunField({ projectFile, runId: run.id, ...selection });
            if (request !== this.fieldRequest || this.isDisposed) {
                return;
            }
            this.fieldExportFindings = result.findings;
            if (result.artifact !== undefined) {
                await this.openArtifact(result.artifact);
            }
        } catch (error) {
            if (request === this.fieldRequest && !this.isDisposed) {
                this.fieldExportFindings = [{ code: 'openfoam.field-export-failed', severity: 'error', message: this.errorMessage(error) }];
            }
        } finally {
            if (request === this.fieldRequest && !this.isDisposed) {
                this.fieldExportBusy = false;
                this.refresh();
            }
        }
    }

    /** Summarize, then reveal the Results tab. */
    protected async summarizeAndShowResults(): Promise<void> {
        await this.summarizeResults();
        if (this.summaryResult !== undefined) {
            this.showTab('results');
        }
    }

    /** Write a portable Markdown report beside the saved project. */
    protected async exportResultsReport(): Promise<void> {
        const projectPath = this.projectFile();
        const summary = this.resultsSummary();
        const saved = this.selectedSavedRun();
        const run = saved === undefined ? this.runResult : saved.result;
        const target = resultsReportTarget(projectPath, this.workspaceRoot());
        if (target === undefined || summary === undefined || this.reportBusy) {
            return;
        }
        this.reportBusy = true;
        this.refresh();
        try {
            const savedForReport = this.selectedSavedRun();
            const pinnedForReport = this.pinnedReferenceRun();
            const content = buildResultsReport({
                state: this.legacyState,
                summary,
                ...(run === undefined ? {} : { run }),
                history: this.runHistory,
                generatedAt: new Date().toISOString(),
                ...(savedForReport === undefined || savedForReport.templateId === 'external'
                    ? {}
                    : { attempt: savedRunLabel(savedForReport) }),
                ...(pinnedForReport === undefined || pinnedForReport.id === savedForReport?.id
                    ? {}
                    : { reference: savedRunLabel(pinnedForReport) })
            });
            await this.fileService.writeFile(new URI(target.reportPath), BinaryBuffer.fromString(content));
            this.statusMessage = { tone: 'info', text: `Results report written to ${target.displayPath}.` };
        } catch (error) {
            this.statusMessage = { tone: 'error', text: `Could not write the results report: ${this.errorMessage(error)}` };
        } finally {
            this.reportBusy = false;
            this.refresh();
        }
    }

    /**
     * Open a run or result artifact through the standard Theia opener chain.
     *
     * XDMF, VTKHDF, and VTX field exports are claimed by the native
     * nuke-visualizer handlers; every other file opens in its default editor.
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

    /** Reveal the case directory in the Files explorer. */
    protected async revealCaseDirectory(caseDirectory = this.caseDirectory()): Promise<void> {
        if (caseDirectory === undefined) {
            return;
        }
        try {
            await this.commands.executeCommand('navigator.reveal', new URI(caseDirectory));
        } catch (error) {
            this.statusMessage = { tone: 'error', text: `Could not reveal the case folder: ${this.errorMessage(error)}` };
            this.refresh();
        }
    }

    /** Open the OpenMC nuclear-data handoff for the active project. */
    protected openHandoff(): void {
        this.handoffPrefill = undefined;
        if (this.projectFile() === undefined) {
            this.statusMessage = { tone: 'error', text: 'Build the case before importing OpenMC nuclear data.' };
            this.refresh();
            return;
        }
        this.handoffOpen = true;
        this.statusMessage = undefined;
        this.refresh();
    }

    /**
     * Handle the neutral OpenMC Studio sender payload.
     *
     * The command only reveals the Materials tab and opens the existing dialog
     * with source paths prefilled. Preview and Apply stay explicit; nothing is
     * converted or run here. A malformed payload reports an inline finding.
     */
    public openOpenMcHandoff(value: unknown): void {
        this.showTab('materials');
        const parsed = parseOpenFoamHandoffPayload(value);
        if (!parsed.ok) {
            this.statusMessage = { tone: 'error', text: parsed.message };
            this.refresh();
            return;
        }
        const target = parsed.payload.projectPath ?? this.projectFile();
        if (target === undefined) {
            this.statusMessage = {
                tone: 'error',
                text: 'Build or save the OpenFOAM project before importing OpenMC nuclear data.'
            };
            this.refresh();
            return;
        }
        this.handoffPrefill = parsed.payload;
        this.handoffOpen = true;
        this.statusMessage = {
            tone: 'info',
            text: 'OpenMC statepoint received. Preview the conversion, then apply the patched project copy.'
        };
        this.refresh();
    }

    /** Project the handoff writes its patched copy beside. */
    protected handoffTargetFile(): string | undefined {
        return this.handoffPrefill?.projectPath ?? this.projectFile();
    }

    /** Close the handoff without writing anything. */
    protected closeHandoff(): void {
        this.handoffOpen = false;
        this.handoffPrefill = undefined;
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
        this.handoffPrefill = undefined;
        this.buildResult = undefined;
        this.resetRunArtifacts();
        this.stateManager.setState(result.state, false);
        this.stateManager.setProjectPath(result.patchedProjectFile);
        this.stateManager.markClean();
        void this.stateManager.addRecentProject(result.patchedProjectFile);
        this.syncFormFromState();
        this.builtTemplateId = result.state.templateId;
        void this.updateCaseFileCount();
        this.statusMessage = { tone: 'info', text: `OpenMC nuclear data applied: ${result.patchedProjectFile}.` };
        this.refresh();
    }

    /** Validate the active template before a save so invalid values are never written. */
    protected canSaveForm(): boolean {
        const findings = this.customProject ? customProjectFindings(this.customProject) : this.activeValidation();
        if (findings.length > 0) {
            this.statusMessage = { tone: 'error', text: findings[0]?.message ?? 'Fix the parameter findings before saving.' };
            this.refresh();
            return false;
        }
        return true;
    }

    /** Persist an active descriptor-driven selection before an explicit save. */
    protected commitActiveTemplateForSave(): void {
        if (this.customProject) {
            return;
        }
        const card = this.activeDescriptorTemplate();
        if (card !== undefined) {
            this.stateManager.setState(applyTemplateValuesToState(this.legacyState, card, this.templateValues), true);
        }
    }

    /** Ask before discarding an unsaved project. */
    protected async confirmDiscard(action: string): Promise<boolean> {
        if (!this.stateManager.hasProject || !this.stateManager.dirty) {
            return true;
        }
        const confirmed = await new ConfirmDialog({
            title: 'Discard unsaved changes?',
            msg: `The current OpenFOAM Studio project has unsaved changes. Discard them and ${action}?`,
            ok: 'Discard',
            cancel: 'Cancel'
        }).open();
        return confirmed === true;
    }

    /** Open a project through the file dialog and adopt it. */
    public async openProject(): Promise<void> {
        const props: OpenFileDialogProps = {
            title: 'Open OpenFOAM Project or Case',
            canSelectFiles: true,
            canSelectFolders: true,
            canSelectMany: false,
            filters: {
                'OpenFOAM Studio Project or Case': ['nuke-openfoam', 'foam'],
                'All Files': ['*']
            }
        };
        const uri = await this.fileDialogService.showOpenDialog(props);
        if (uri === undefined) {
            return;
        }
        if (!(await this.confirmDiscard('open another project'))) {
            return;
        }
        if (uri.path.ext === OPENFOAM_PROJECT_SUFFIX) {
            await this.adoptOpenedProject(uri);
        } else {
            this.adoptExternalCase(uri);
        }
    }

    /** Adopt a project file selected by the dialog, a command, or the open handler. */
    public async adoptOpenedProject(uri: URI): Promise<OpenFOAMProjectOpenResult> {
        const result = await this.stateManager.openProject(uri);
        if (!result.ok) {
            this.statusMessage = { tone: 'error', text: result.error };
            await this.messageService.error(result.error, { timeout: 6000 });
            this.refresh();
            return result;
        }
        this.landingShowEnvironment = false;
        this.resetProjectScopedState();
        this.syncFormFromState();
        this.builtTemplateId = this.stateManager.templateState?.templateId;
        void this.updateCaseFileCount();
        this.showTab('case');
        if (this.customProject?.kind === 'custom') {
            void this.checkCustomTools();
        }
        for (const finding of result.findings) {
            if (finding.severity === 'warning') {
                await this.messageService.warn(finding.message, { timeout: 5000 });
            }
        }
        this.statusMessage = { tone: 'info', text: `Opened ${artifactDisplay(result.projectPath).name}.` };
        this.refresh();
        return result;
    }

    /** Open the New Project template picker. */
    public newProject(): void {
        this.openNewProjectDialog();
    }

    /** Open the New Project template picker from the header or Case tab. */
    public openNewProjectDialog(choice?: string): void {
        this.newProjectChoice = choice;
        this.newProjectOpen = true;
        this.refresh();
    }

    /** Create an unsaved project from a starter card with its default case name. */
    protected useTemplateDirect(templateId: string): void {
        const card =
            this.templateCard(templateId) ??
            partitionTemplates(this.templates?.templates).buildable.find((entry) => entry.id === templateId) ??
            fallbackBuildableTemplates().find((entry) => entry.id === templateId);
        if (card === undefined) {
            return;
        }
        void this.createProjectFromTemplate({ name: defaultCaseNameForTemplate(card.id), templateId: card.id });
    }

    /** Create an unsaved project from the selected template. */
    protected async createProjectFromTemplate(request: { name: string; templateId: string }): Promise<void> {
        if (!(await this.confirmDiscard('start a new project'))) {
            return;
        }
        if (request.templateId === 'blank') {
            this.adoptCustomProject(newCustomCase(request.name));
            void this.checkCustomTools();
            return;
        }
        const card =
            this.templateCard(request.templateId) ??
            partitionTemplates(this.templates?.templates).buildable.find((entry) => entry.id === request.templateId) ??
            fallbackBuildableTemplates().find((entry) => entry.id === request.templateId) ??
            fallbackBuildableTemplates()[0];
        const state = createDefaultOpenFOAMState(request.templateId);
        state.metadata.name = card.name;
        state.metadata.description = card.description;
        state.solver = request.templateId === 'generic-pwr' ? 'OFFBEAT' : 'GeN-Foam';
        if (card.parameters !== undefined) {
            const metadata = state.metadata as typeof state.metadata & { templateParameters?: Record<string, unknown> };
            metadata.templateParameters = templateBuildParameters(card, createTemplateParameterValues(card)) as Record<string, unknown>;
        }
        this.stateManager.startProject(state);
        this.activeTemplateId = request.templateId;
        this.templateValues = createTemplateParameterValues(card);
        this.builtTemplateId = undefined;
        this.resetProjectScopedState();
        this.syncFormFromState();
        this.form = {
            ...this.form,
            projectName: request.name,
            outputDirectory: this.form.outputDirectory || defaultOutputDirectory(this.workspaceRoot())
        };
        this.newProjectOpen = false;
        this.landingShowEnvironment = false;
        this.showTab('case');
        this.statusMessage = undefined;
        this.refresh();
        await this.messageService.info(`Created ${request.name} from ${card.name}.`, { timeout: 4000 });
    }

    protected adoptCustomProject(state: OpenFOAMCustomState): void {
        this.stateManager.startProject(state);
        this.resetProjectScopedState();
        this.newProjectOpen = false;
        this.landingShowEnvironment = false;
        this.showTab('case');
    }

    public async importRegionalMesh(payload: unknown): Promise<boolean> {
        if (!payload || typeof payload !== 'object') {
            return false;
        }
        const { file, source, units } = payload as { file?: unknown; source?: unknown; units?: unknown };
        if (
            typeof file !== 'string' ||
            !file.startsWith('/') ||
            !file.toLowerCase().endsWith('.msh') ||
            typeof source !== 'string' ||
            !source.startsWith('/') ||
            !source.toLowerCase().endsWith('.nuke-cad') ||
            (units !== 'm' && units !== 'cm' && units !== 'mm')
        ) {
            return false;
        }
        const meshFile = await this.fileService.resolve(FileUri.create(file));
        if (meshFile.isDirectory || !(await this.confirmDiscard('import the CAD mesh'))) {
            return false;
        }
        this.adoptCustomProject({
            ...newCustomCase(new URI(source).path.name),
            ...conjugateDefaults(),
            mesh: { kind: 'gmsh', file, units, origin: { source, units }, needsReview: true },
            patches: []
        });
        this.statusMessage = { tone: 'info', text: 'CAD mesh imported. Read named groups and review the fluid and solid properties.' };
        this.refresh();
        void this.checkCustomTools();
        return true;
    }

    protected async openExternalCase(): Promise<void> {
        const source = await this.fileDialogService.showOpenDialog({
            title: 'Open OpenFOAM Case',
            canSelectFiles: true,
            canSelectFolders: true,
            canSelectMany: false,
            filters: { 'OpenFOAM case marker': ['foam'], 'All files': ['*'] }
        });
        if (!source || !(await this.confirmDiscard('open another case'))) {
            return;
        }
        this.adoptExternalCase(source);
    }

    public async openCaseMarker(source: URI): Promise<void> {
        if (await this.confirmDiscard('open the OpenFOAM case')) {
            this.adoptExternalCase(source);
        }
    }

    protected adoptExternalCase(source: URI): void {
        const draft = newCustomCase(source.path.base.replace(/\.foam$/i, '') || 'OpenFOAM case');
        this.adoptCustomProject({ kind: 'external', metadata: draft.metadata, source: source.path.toString(), artifacts: {} });
    }

    private invalidateCustomRuntime(): void {
        this.customProbeRequest++;
        this.customProbeTask = undefined;
        this.customProbe = { state: 'unchecked' };
        this.customBuild = undefined;
        this.customCheckMeshLog = undefined;
    }

    private refreshCustomRuntime(): void {
        const current = this.customProject;
        if (!current || this.isDisposed) {
            return;
        }
        this.invalidateCustomRuntime();
        if (current.kind === 'custom') {
            void this.checkCustomTools();
        }
        if (this.activeTab === 'results') {
            void this.loadSavedFields(true);
        } else {
            this.resetSavedFields();
        }
        this.refresh();
    }

    private async probeRuntime(
        operation: 'customEnvironment' | 'fieldEnvironment',
        projectFile = this.projectFile()
    ): Promise<OpenFOAMCaseOperationResult> {
        try {
            const draft = this.customProject;
            const mesh = operation === 'customEnvironment' && draft?.kind === 'custom' ? draft.mesh : undefined;
            return await this.frontendService.customCase({
                operation,
                projectFile,
                ...(mesh?.kind === 'gmsh' && draft?.kind === 'custom'
                    ? {
                          gmshSource: mesh.file,
                          gmshUnits: mesh.units,
                          regionalGmsh: draft.solver === 'chtMultiRegionFoam',
                          mappedTetrahedra: draft.heating?.target === 'tetrahedral'
                      }
                    : {})
            });
        } catch (error) {
            return {
                success: false,
                findings: [{ severity: 'error', code: 'openfoam.runtime-check-failed', message: this.errorMessage(error) }]
            };
        }
    }

    protected checkCustomTools(): Promise<void> {
        if (this.customProbeTask) {
            return this.customProbeTask;
        }
        const request = ++this.customProbeRequest;
        this.customProbe = { state: 'checking' };
        this.refresh();
        this.customProbeTask = this.probeRuntime('customEnvironment').then((result) => {
            if (request === this.customProbeRequest && !this.isDisposed) {
                this.customProbe = { state: 'checked', result };
                this.customProbeTask = undefined;
                this.refresh();
            }
        });
        return this.customProbeTask;
    }

    private continuationReason(run: SavedFfnRun | undefined): string | undefined {
        if (!hasStoppedCustomCase(run)) {
            return 'Select a stopped custom attempt with local fields.';
        }
        if (this.runBusy || this.customBusy) {
            return 'Wait for the current operation.';
        }
        return customReadinessReason(
            customReadiness({ action: 'continuation', probe: this.customProbe, solver: run.solver, processes: run.processes })
        );
    }

    protected editCustomCase(changes: Partial<OpenFOAMCustomCase>): void {
        const state = this.customProject;
        if (state?.kind === 'custom') {
            this.customBuild = undefined;
            this.customCheckMeshLog = undefined;
            const draft = { ...state, ...changes };
            if (boundaryGeometryKey(state) !== boundaryGeometryKey(draft)) {
                this.clearBoundaryPreview();
            }
            this.stateManager.setState(draft);
            const meshContext = (input: OpenFOAMCustomCase): string =>
                input.mesh?.kind === 'gmsh' ? JSON.stringify([input.mesh.file, input.mesh.units, input.heating?.target, input.solver]) : '';
            if (meshContext(state) !== meshContext(draft)) {
                this.refreshCustomRuntime();
            }
        }
    }

    protected async browseCustomMesh(): Promise<void> {
        const file = await this.fileDialogService.showOpenDialog({
            title: 'Choose a Gmsh mesh',
            canSelectFiles: true,
            canSelectFolders: false,
            canSelectMany: false,
            filters: { 'Gmsh mesh': ['msh'] }
        });
        if (file) {
            const mesh = this.customProject?.kind === 'custom' ? this.customProject.mesh : undefined;
            if (mesh?.kind === 'gmsh' && mesh.file !== file.path.toString()) {
                this.editCustomCase({
                    mesh: { kind: 'gmsh', file: file.path.toString(), units: mesh.units, revision: mesh.revision, needsReview: true },
                    heating: undefined
                });
            }
        }
    }

    protected async customBuildAction(operation: 'buildCustomCase' | 'inspectGmsh'): Promise<void> {
        if (this.customBusy || this.runBusy) {
            return;
        }
        const projectFile = this.stateManager.dirty || !this.projectFile() ? await this.saveProject() : this.projectFile();
        if (!projectFile) {
            return;
        }
        if (operation === 'buildCustomCase') {
            if (this.customProbe.state !== 'checked') {
                await this.checkCustomTools();
            }
            const draft = this.customProject;
            if (
                this.projectFile() !== projectFile ||
                this.customBusy ||
                this.runBusy ||
                draft?.kind !== 'custom' ||
                customReadiness({ action: 'build', probe: this.customProbe, draft }).state !== 'ready'
            ) {
                return;
            }
        }
        const initial = this.stateManager.state;
        this.customBusy = true;
        this.refresh();
        try {
            const result = await this.frontendService.customCase({ operation, projectFile });
            if (initial !== this.stateManager.state) {
                return;
            }
            const draft = this.customProject;
            if (operation === 'inspectGmsh' && draft?.kind === 'custom' && draft.mesh?.kind === 'gmsh' && result.success) {
                this.clearBoundaryPreview();
                const mesh = draft.mesh;
                if (result.patches) {
                    this.editCustomCase({
                        mesh: { ...mesh, regionalGroups: result.regionalGroups, revision: result.meshRevision, needsReview: false },
                        patches: reconcileGmshBoundaries(
                            draft.patches ?? [],
                            result.boundaries?.filter(
                                ({ region, locked }) => !locked && region === (draft.solver === 'chtMultiRegionFoam' ? 'fluid' : 'default')
                            ) ?? result.patches,
                            mesh.revision !== undefined && mesh.revision !== result.meshRevision
                        )
                    });
                    this.boundaryPreview = result;
                } else if (result.regionalGroups) {
                    const { fluid, solid, interface: surface } = mesh.regional ?? {};
                    const { volumes, surfaces } = result.regionalGroups;
                    this.editCustomCase({
                        mesh: {
                            ...mesh,
                            regionalGroups: result.regionalGroups,
                            needsReview: true,
                            regional: {
                                fluid: fluid && volumes.includes(fluid) ? fluid : undefined,
                                solid: solid && solid !== fluid && volumes.includes(solid) ? solid : undefined,
                                interface: surface && surfaces.includes(surface) ? surface : undefined
                            }
                        }
                    });
                }
            } else if (operation === 'buildCustomCase') {
                this.customBuild = result;
                this.customCheckMeshLog = undefined;
                const inspector = this.shell.widgets.find((widget) => widget.id === OpenFOAMMeshInspectionWidget.ID);
                if (inspector instanceof OpenFOAMMeshInspectionWidget) {
                    inspector.showInspection({
                        projectFile: this.projectFile(),
                        meshArtifact: result.meshArtifact,
                        evidence: meshInspectionFromBuild(result),
                        logFile: result.log,
                        failure: result.meshInspection?.failure ?? result.failure
                    });
                }
                if (result.success && !this.boundaryPreview?.boundaryArtifact) {
                    this.boundaryPreview = result;
                }
                if (result.log !== undefined) {
                    const logFile = result.log;
                    void this.fileService
                        .read(FileUri.create(logFile))
                        .then((document) => {
                            if (this.customBuild === result) {
                                this.customCheckMeshLog = document.value;
                                this.refresh();
                            }
                        })
                        .catch(() => {
                            // The review falls back to the build findings when the checkMesh log is unavailable.
                        });
                }
            }
            this.statusMessage = result.success ? undefined : { tone: 'error', text: result.findings[0]?.message ?? 'Case setup failed.' };
        } catch (error) {
            this.statusMessage = { tone: 'error', text: this.errorMessage(error) };
        } finally {
            this.customBusy = false;
            this.refresh();
        }
    }

    private clearBoundaryPreview(): void {
        this.boundaryPreview = undefined;
        this.boundarySelection = undefined;
        this.boundaryViewer?.dispose();
        this.boundaryViewer = undefined;
    }

    private selectBoundary(key: string, reveal = false): void {
        const selected = this.boundaryPreview?.boundaries?.find((item) => boundaryKey(item) === key);
        if (!selected || this.boundarySelection === key) {
            return;
        }
        this.boundarySelection = key;
        if (this.boundaryViewer && !this.boundaryViewer.isDisposed) {
            this.boundaryViewer.selectGroup(selected.tag);
        }
        this.refresh();
        if (reveal) {
            const rows = this.node.querySelectorAll<HTMLElement>('[data-boundary-key]');
            Array.from(rows)
                .find((row) => row.dataset.boundaryKey === key)
                ?.scrollIntoView({ block: 'nearest' });
        }
    }

    private async openBoundaryViewer(): Promise<void> {
        const preview = this.boundaryPreview;
        const projectFile = this.projectFile();
        if (!projectFile || !preview?.boundaryArtifact || !preview.boundaries?.length) {
            return;
        }
        try {
            const widget = await this.widgetManager.getOrCreateWidget<NativeSurfaceSelectionWidget>(NativeSurfaceSelectionWidget.ID, {
                id: `${NativeSurfaceSelectionWidget.ID}:${projectFile}`
            });
            if (this.boundaryPreview !== preview || this.isDisposed) {
                return;
            }
            this.boundaryViewer = widget;
            const boundaries = preview.boundaries;
            if (!widget.isAttached) {
                await this.shell.addWidget(widget, { area: 'main', mode: 'split-right', ref: this });
            }
            if (this.boundaryPreview !== preview || this.isDisposed) {
                return;
            }
            await this.shell.activateWidget(widget.id);
            if (this.boundaryPreview !== preview || widget.isDisposed) {
                return;
            }
            await widget.setSource(
                {
                    uri: FileUri.create(preview.boundaryArtifact),
                    label: 'OpenFOAM boundary preview',
                    tagArray: 'boundaryId',
                    groups: boundaries.map((item) => ({ tag: item.tag, label: boundaryLabel(item) })),
                    onSelect: (tag) => {
                        if (this.boundaryPreview === preview && !this.isDisposed) {
                            const picked = boundaries.find((item) => item.tag === tag);
                            if (picked) {
                                this.selectBoundary(boundaryKey(picked), true);
                            }
                        }
                    }
                },
                boundaries.find((item) => boundaryKey(item) === this.boundarySelection)?.tag
            );
        } catch (error) {
            this.statusMessage = { tone: 'error', text: this.errorMessage(error) };
            this.refresh();
        }
    }

    private caseFocus?: { path: string };

    /** Reveal one saved attempt in Results at an optional view. */
    public async openSavedAttempt(runId: string, view?: string): Promise<void> {
        if (!this.savedRuns.some((entry) => entry.id === runId)) {
            await this.loadSavedRuns();
        }
        const run = this.savedRuns.find((entry) => entry.id === runId);
        if (run === undefined) {
            this.statusMessage = { tone: 'error', text: 'That saved attempt is not part of the active project.' };
            this.refresh();
            return;
        }
        this.selectedSavedRunId = runId;
        this.summaryResult = undefined;
        this.resultsView = OPENFOAM_RESULTS_VIEWS.some(({ id }) => id === view) ? (view as OpenFOAMResultsView) : 'overview';
        this.showTab('results');
        void this.loadSavedFields();
    }

    /** Reopen the saved Visualizer comparison from a monitor or outline action. */
    public reopenComparison(): void {
        void this.reopenComparisonView();
    }

    /** Reveal one saved attempt and optionally focus a saved sample. */
    public async showResults(runId: string, view?: string, sampleId?: string): Promise<void> {
        await this.openSavedAttempt(runId, sampleId === undefined ? view : 'sampling');
        if (sampleId !== undefined) {
            this.sampleFocus = { sampleId, token: ++this.sampleFocusToken };
            this.resultsView = 'sampling';
            this.refresh();
        }
    }

    /** Reveal one Results view for the current attempt. */
    public showResultsView(view: string): void {
        this.resultsView = OPENFOAM_RESULTS_VIEWS.some(({ id }) => id === view) ? (view as OpenFOAMResultsView) : 'overview';
        this.showTab('results');
        void this.loadSavedFields();
    }

    /** Revalidate and show a read-only run plan from its Studio link. */
    public async revealAiReview(token: string, query = ''): Promise<void> {
        const request = ++this.aiLinkRequest;
        this.aiRunPlan = undefined;
        const project = openFOAMProjectKey(this.stateManager.projectPath, this.stateManager.getState());
        const changes = Object.fromEntries(
            [...new URLSearchParams(query)].map(([name, value]) => [name, value.trim() ? Number(value) : NaN])
        );
        const response = await this.openfoamCapabilities.previewRunPlan({ evidenceId: token, changes });
        if (request !== this.aiLinkRequest || this.isDisposed) {
            return;
        }
        const data = response.data as Omit<NonNullable<OpenFOAMDashboardWidget['aiRunPlan']>, 'project'> | undefined;
        if (
            !response.ok ||
            !project ||
            !data ||
            this.aiPlanRevision(data.runId) !== data.revision ||
            openFOAMProjectKey(this.stateManager.projectPath, this.stateManager.getState()) !== project
        ) {
            this.statusMessage = {
                tone: 'error',
                text: response.ok
                    ? 'The active draft changed. Prepare a new run plan.'
                    : (response.message ?? 'The run plan is unavailable.')
            };
            this.refresh();
            return;
        }
        this.aiRunPlan = { project, ...data };
        this.statusMessage = undefined;
        this.showTab('run');
    }

    private aiPlanRevision(runId?: string): string | undefined {
        if (!runId) {
            return openFOAMProjectRevision(this.stateManager.getState());
        }
        const owner = this.savedRuns.find(({ id }) => id === runId);
        return owner ? openFOAMAttemptRevision(owner) : undefined;
    }

    private renderAiRunPlan(): React.ReactNode {
        const plan = this.aiRunPlan;
        if (
            !plan ||
            plan.project !== openFOAMProjectKey(this.stateManager.projectPath, this.stateManager.getState()) ||
            plan.revision !== this.aiPlanRevision(plan.runId)
        ) {
            return null;
        }
        return (
            <NukeSection title="NukeAI run proposal" icon="hubot" className="openfoam-section">
                <p className="openfoam-hint">
                    {plan.target.label}
                    {plan.runId ? ' · Saved attempt ' + plan.runId : ''}
                </p>
                {plan.changes.length ? (
                    <ul>
                        {plan.changes.map(({ label, before, after, unit }) => (
                            <li key={label}>
                                {label} · {before ?? 'unset'} → {after}
                                {unit ? ` ${unit}` : ''}
                            </li>
                        ))}
                    </ul>
                ) : (
                    <p className="openfoam-hint">The proposal keeps the current run settings.</p>
                )}
                {plan.blockers.length > 0 && (
                    <ul>
                        {plan.blockers.map(({ message }, index) => (
                            <li key={index}>{message}</li>
                        ))}
                    </ul>
                )}
                <p className="openfoam-hint">Review these values and make any desired edits in Case before running.</p>
            </NukeSection>
        );
    }

    /** Resolve a proposed view against the current attempt and its exact written inventory. */
    public async revealAiView(token: string, query = ''): Promise<void> {
        const request = ++this.aiLinkRequest;
        const projectFile = this.projectFile();
        const project = openFOAMProjectKey(this.stateManager.projectPath, this.stateManager.getState());
        const entry = project === undefined ? undefined : this.uiContext.evidence.readViewRecipe(token, project);
        try {
            if (!projectFile || !entry) {
                throw new Error('This NukeAI view belongs to another project or has expired. Prepare it again.');
            }
            const params = new URLSearchParams(query);
            const input = Object.fromEntries(
                ['write', 'region', 'field', 'view'].flatMap((name) => (params.has(name) ? [[name, params.get(name)]] : []))
            );
            const clip = params.get('clip');
            const chart = params.get('chart');
            const component = params.get('component');
            const [response, inventory] = await Promise.all([
                this.openfoamCapabilities.previewViewRecipe({
                    evidenceId: token,
                    ...input,
                    ...(component === null ? {} : { component: /^([012])$/.test(component) ? Number(component) : NaN }),
                    ...(params.has('compare') ? { comparisonRunId: params.get('compare') } : {}),
                    ...(clip === null ? {} : { clip: JSON.parse(clip) }),
                    ...(chart === null ? {} : { chart: { kind: chart, label: params.get('sample') ?? undefined } })
                }),
                this.frontendService.listRunFields({ projectFile, runId: entry.runId })
            ]);
            if (request !== this.aiLinkRequest || this.projectFile() !== projectFile || this.isDisposed) {
                return;
            }
            const selection = (response.data as { selection?: OpenFOAMViewSelection } | undefined)?.selection;
            if (!response.ok || !selection) {
                throw new Error(response.message);
            }
            const run = this.savedRuns.find(({ id }) => id === entry.runId);
            const field = inventory.regions
                .find(({ id }) => id === selection.region)
                ?.times.find(({ id }) => id === selection.write.id)
                ?.fields.find(({ name, unit }) => name === selection.field && unit === selection.unit);
            if (!run || !inventory.success || !field || (selection.component !== undefined && field.components !== 3)) {
                throw new Error('The exact written region, field, or component is no longer available.');
            }
            if (params.has('compareWrite') && params.get('compareWrite') !== selection.comparison?.write.id) {
                throw new Error('The exact reference write in the proposal is no longer available.');
            }
            if (selection.clip && selection.clip.normal.filter((value) => Math.abs(value) > 1e-12).length !== 1) {
                throw new Error('The native field viewer supports clipping along one world axis.');
            }
            this.resetSavedFields();
            this.selectedSavedRunId = run.id;
            this.fieldRunId = run.id;
            this.fieldInventory = inventory;
            this.fieldSelection = { region: selection.region, timeId: selection.write.id, name: selection.field };
            this.resultsView = selection.chart ? 'sampling' : 'fields';
            this.showTab('results', false);
            this.statusMessage = {
                tone: 'info',
                text: `NukeAI view · ${selection.regionLabel} · ${selection.fieldLabel}${selection.component === undefined ? '' : ` ${['X', 'Y', 'Z'][selection.component]}`} · ${selection.write.id} ${selection.write.unit}`
            };
            this.refresh();
            if (selection.comparison) {
                await this.compareSavedRun(run, undefined, selection);
            } else if (selection.chart) {
                const sample =
                    this.customProject?.kind === 'custom'
                        ? this.customProject.sampling?.find(
                              ({ label, region, field: quantity, kind }) =>
                                  label === selection.chart?.label &&
                                  region === selection.region &&
                                  quantity.name === selection.field &&
                                  (kind === 'point' ? 'probe' : kind === 'line' ? 'profile' : 'surface') === selection.chart.kind
                          )
                        : undefined;
                if (!sample) {
                    throw new Error('The saved sampling definition for this chart is unavailable.');
                }
                this.sampleFocus = { sampleId: sample.id, token: ++this.sampleFocusToken };
                this.refresh();
            } else {
                await this.openSavedRunViewer(run, selection);
            }
        } catch (error) {
            if (this.projectFile() === projectFile && !this.isDisposed) {
                this.statusMessage = { tone: 'error', text: this.errorMessage(error) };
                this.refresh();
            }
        }
    }

    /** Reveal a captured study at its owning attempt or sweep. */
    public async revealAiStudy(token: string): Promise<void> {
        const project = openFOAMProjectKey(this.stateManager.projectPath, this.stateManager.getState());
        const entry = project === undefined ? undefined : this.uiContext.evidence.readStudy(token, project);
        const response = await this.openfoamCapabilities.readStudy({ evidenceId: token });
        if (!entry || !response.ok || project !== openFOAMProjectKey(this.stateManager.projectPath, this.stateManager.getState())) {
            this.statusMessage = { tone: 'error', text: 'This NukeAI study is stale or unavailable. Open the study again from Studio.' };
            this.refresh();
            return;
        }
        if (entry.studyKind === 'benchmark' && entry.runs[0]) {
            await this.openSavedAttempt(entry.runs[0].runId, 'overview');
        } else {
            const sweepId = this.savedRuns.find(({ id }) => id === entry.runs[0]?.runId)?.sweep?.sweepId;
            if (sweepId) {
                this.selectedSweepId = sweepId;
            }
            this.showTab('sweeps');
        }
        this.statusMessage = { tone: 'info', text: `${entry.title} · ${entry.verdictDetail}` };
        this.refresh();
    }

    revealCustomFinding(token: string): void {
        const state = this.customProject;
        const path =
            state?.kind === 'custom' && this.stateManager.hasProject
                ? this.uiContext.readFieldLink(token, state.metadata.created, this.stateManager.projectPath)
                : undefined;
        if (!path) {
            this.statusMessage = {
                tone: 'error',
                text: 'This setup link belongs to an earlier case review. Validate the active case again.'
            };
            this.refresh();
            return;
        }
        this.caseFocus = { path };
        this.showTab('case', false);
    }

    protected renderCustomCaseTab(state: OpenFOAMCustomState): React.ReactNode {
        if (state.kind === 'external') {
            return (
                <NukeSection title="Existing OpenFOAM case" icon="folder-opened" className="openfoam-section">
                    <p className="openfoam-hint">{state.source}</p>
                    <p className="openfoam-hint">The project stores a reference to this case. Results reads its written fields and logs.</p>
                    <div className="openfoam-form-footer">
                        <button type="button" className="theia-button secondary" onClick={() => void this.openExternalCase()}>
                            Open another case
                        </button>
                        <button type="button" className="theia-button secondary" onClick={() => void this.editProjectRuntime()}>
                            Project runtime
                        </button>
                        <button
                            type="button"
                            className="theia-button secondary"
                            onClick={() => void openOpenFOAMCaseEditWidget(this.widgetManager, this.shell)}
                        >
                            {state.editableCopy === undefined ? 'Make editable copy' : 'Open editable copy'}
                        </button>
                        <button
                            type="button"
                            className="theia-button primary"
                            onClick={async () => {
                                if (this.projectFile() || (await this.saveProject())) {
                                    this.showTab('results');
                                }
                            }}
                        >
                            Inspect case
                        </button>
                    </div>
                </NukeSection>
            );
        }
        return (
            <div className="openfoam-tab-stack">
                {this.renderToolchainSummary()}
                <NukeSection title="Independent verification" icon="beaker" className="openfoam-section">
                    <p className="openfoam-hint">
                        The two-layer conduction fixture runs as a dedicated serial chtMultiRegionFoam case and is evaluated against a
                        closed-form series-resistance reference. It is separate from the flow benchmark below.
                    </p>
                    <div className="openfoam-action-row">
                        <button
                            type="button"
                            className="theia-button secondary"
                            onClick={() => this.editCustomCase(thermalBenchmarkPreset())}
                        >
                            Use thermal conduction benchmark
                        </button>
                        {state.thermalBenchmark !== undefined && (
                            <button
                                type="button"
                                className="theia-button secondary"
                                onClick={() => this.editCustomCase({ thermalBenchmark: undefined })}
                            >
                                Clear thermal benchmark
                            </button>
                        )}
                    </div>
                    {state.thermalBenchmark !== undefined && (
                        <p role="status">
                            Thermal benchmark selected · {state.thermalBenchmark.hotTemperature ?? 'hot'} K /{' '}
                            {state.thermalBenchmark.coldTemperature ?? 'cold'} K · build and run it, then evaluate it in Results.
                        </p>
                    )}
                </NukeSection>
                <OpenFOAMGuide
                    icon="symbol-structure"
                    title="How to build and check the case"
                    steps={[
                        'Check the selected Python and OpenFOAM toolchain; register or pin the tree in Environment.',
                        'Choose the solver and mesh, then assign every named patch role.',
                        'Set materials, boundary conditions, heating, and run controls.',
                        'Build case to write and check the case, then run it from the Run tab.'
                    ]}
                >
                    The case is the geometric and physics contract: solver, mesh, patches, materials, and boundary conditions must agree
                    before Build writes the case directory.
                </OpenFOAMGuide>
                <OpenFOAMCustomCaseEditor
                    key={state.metadata.created}
                    state={state}
                    focusRequest={this.caseFocus}
                    apply={(changes) => this.editCustomCase(changes)}
                    busy={this.customBusy || this.runBusy}
                    readiness={customReadiness({ action: 'build', probe: this.customProbe, draft: state })}
                    readinessActions={{
                        onChoosePython: () => this.chooseProjectPython(),
                        onReviewSource: () => this.reviewOpenFoamSource(),
                        onCheckAgain: () => this.recheckCustomRuntime()
                    }}
                    checking={this.customProbe.state === 'checking'}
                    build={this.customBuild}
                    inspection={meshInspectionFromBuild(this.customBuild)}
                    inspectMesh={(origin) =>
                        void openOpenFOAMMeshInspection(this.widgetManager, this.shell, {
                            projectFile: this.projectFile(),
                            meshArtifact: this.customBuild?.meshArtifact,
                            evidence: meshInspectionFromBuild(this.customBuild),
                            logFile: this.customBuild?.log,
                            failure: this.customBuild?.meshInspection?.failure ?? this.customBuild?.failure,
                            origin,
                            engineeringEvidenceAction: this.engineeringEvidenceAction(),
                            onExplainEngineeringEvidence: (selection) => void this.explainMeshEngineeringEvidence(selection),
                            onOpenEngineeringEvidence: (selection) => void this.openMeshEngineeringEvidence(selection)
                        })
                    }
                    boundaryPreview={this.boundaryPreview}
                    selectedBoundary={this.boundarySelection}
                    selectBoundary={(key) => this.selectBoundary(key, true)}
                    openBoundaryPreview={() => void this.openBoundaryViewer()}
                    projectFile={this.projectFile()}
                    browse={() => void this.browseCustomMesh()}
                    inspect={() => void this.customBuildAction('inspectGmsh')}
                    check={() => void this.checkCustomTools()}
                    chooseEnvironment={() => void this.editProjectRuntime()}
                    browseHeating={async () =>
                        (
                            await this.fileDialogService.showOpenDialog({
                                title: 'Choose an OpenMC heating statepoint',
                                canSelectFiles: true,
                                canSelectFolders: false,
                                canSelectMany: false,
                                filters: { 'OpenMC statepoint': ['h5'] }
                            })
                        )?.path.toString()
                    }
                    pickHeatingPython={(current) => this.pickProjectPython('Select a Python environment with OpenMC', current)}
                    previewHeating={(request) => this.frontendService.customCase({ ...request, operation: 'previewHeating' })}
                    save={() => void this.saveProject()}
                    buildCase={() => void this.customBuildAction('buildCustomCase')}
                    open={(file) => void this.openArtifact(file)}
                />
            </div>
        );
    }

    /** Lazy conservation-evidence cache shared by Results loads. */
    protected get runConservation(): OpenFOAMRunConservationLoader {
        return (this.runConservationLoader ??= createOpenFOAMRunConservationLoader(this.frontendService));
    }

    /** Read the signed conservation balance for the selected attempt, when supported. */
    protected async loadSelectedRunConservation(): Promise<void> {
        if (this.activeTab !== 'results' || this.resultsView !== 'overview') {
            return;
        }
        const projectFile = this.projectFile();
        const saved = this.selectedSavedRun();
        if (projectFile === undefined || saved === undefined) {
            return;
        }
        const owner = this.attemptEvidenceKey(saved);
        const isCurrent = () => {
            const selected = this.selectedSavedRun();
            return selected !== undefined && this.attemptEvidenceKey(selected) === owner;
        };
        const cached = this.runConservation.cached(projectFile, saved.id);
        if (cached !== undefined) {
            return;
        }
        const inputs =
            saved.solver === 'buoyantPimpleFoam'
                ? await this.frontendService.readRunEngineeringInputs({ projectFile, runId: saved.id }).catch(() => undefined)
                : undefined;
        if (!isCurrent()) {
            return;
        }
        const patches = inputs?.custom?.patches;
        const inlet = patches?.find((patch) => patch.role === 'inlet')?.name;
        const outlet = patches?.find((patch) => patch.role === 'outlet')?.name;
        await this.runConservation.load({ projectFile, saved, inlet, outlet, isCurrent });
        if (this.selectedSavedRun()?.id === saved.id && this.projectFile() === projectFile) {
            this.refresh();
        }
    }

    /** Derive the four saved-run assessments from the selected attempt and its local inventory. */
    protected savedRunAssessments(saved: SavedFfnRun, inventory = this.fieldRunId === saved.id ? this.fieldInventory : undefined) {
        const projectFile = this.projectFile();
        const coverage = inventory === undefined ? undefined : runFieldCoverage(inventory);
        const conservation =
            projectFile === undefined ? undefined : conservationEvidenceForAssessment(this.runConservation.cached(projectFile, saved.id));
        return deriveRunAssessments(saved, {
            ...(saved.evidence === undefined ? {} : { record: saved.evidence }),
            ...(coverage === undefined
                ? {}
                : {
                      fields: {
                          available: coverage.writes > 0,
                          writes: coverage.writes,
                          regions: coverage.regions,
                          ...(coverage.lastWrite === undefined ? {} : { lastWrite: coverage.lastWrite }),
                          source: 'saved field inventory'
                      }
                  }),
            ...(conservation === undefined ? {} : { conservation })
        });
    }

    /** Effective toolchain source shown in Run Review before launch. */
    protected runReviewToolchainLabel(): string {
        const applied = this.toolchainResolution?.runtime;
        if (applied !== undefined) {
            return `${applied.provenance} · ${applied.descriptor.id}`;
        }
        if (this.toolchainResolution?.blockedReason !== undefined) {
            return 'Pinned selection unavailable';
        }
        const bashrc = this.preferences.get(OPENFOAM_BASHRC_PREFERENCE);
        return typeof bashrc === 'string' && bashrc.trim().length > 0 ? 'Source-script preference' : 'Inherited environment';
    }

    /** Assemble the read-only review shown above the custom Run action. */
    protected customRunReview(): OpenFOAMRunReviewValue | undefined {
        const draft = this.customProject?.kind === 'custom' ? this.customProject : undefined;
        if (!draft) {
            return undefined;
        }
        const readiness = customReadiness({ action: 'local', probe: this.customProbe, draft });
        const projectFile = this.projectFile();
        const build = this.customBuild;
        return assembleRunReview(
            {
                project: { kind: projectFile === undefined ? 'draft' : 'custom', name: draft.metadata.name, solver: draft.solver },
                validation: this.activeValidation(),
                readiness: {
                    action: 'local',
                    state: readiness.state,
                    findings: readiness.findings,
                    ...(readiness.runtime === undefined ? {} : { runtime: readiness.runtime }),
                    tools: readiness.tools
                },
                ...(build === undefined
                    ? {}
                    : {
                          build: {
                              success: build.success,
                              current: true,
                              ...(build.cells === undefined ? {} : { cells: build.cells }),
                              ...(build.quality === undefined ? {} : { quality: build.quality }),
                              ...(this.customCheckMeshLog === undefined ? {} : { checkMeshLog: this.customCheckMeshLog }),
                              checkMeshLogName: build.log === undefined ? undefined : build.log.split(/[\\/]/).at(-1),
                              findings: [...(build.buildFindings ?? []), ...build.findings]
                          }
                      }),
                runtime: {
                    ...(readiness.runtime?.pythonCommand === undefined ? {} : { pythonCommand: readiness.runtime.pythonCommand }),
                    ...(readiness.runtime?.bashrc === undefined ? {} : { bashrc: readiness.runtime.bashrc }),
                    ...(readiness.runtime?.openfoamVersion === undefined ? {} : { openfoamVersion: readiness.runtime.openfoamVersion }),
                    ...(draft.processes === undefined ? {} : { processes: draft.processes }),
                    target: 'local',
                    toolchain: this.runReviewToolchainLabel()
                },
                settings: {
                    endTime: draft.endTime,
                    deltaT: draft.deltaT,
                    writeInterval: draft.writeInterval,
                    writeControl: 'runTime',
                    adjustTimeStep: false,
                    ...(draft.processes === undefined ? {} : { processes: draft.processes })
                },
                saved: {
                    ...(projectFile === undefined ? {} : { projectFile }),
                    dirty: this.stateManager.dirty,
                    revision: draft.metadata.modified
                },
                ...(this.streamActive
                    ? {
                          stream: {
                              running: true,
                              ...(this.streamJobId === undefined ? {} : { jobId: this.streamJobId }),
                              logText: streamLogText(this.streamSnapshot)
                          }
                      }
                    : {})
            },
            { inputRevision: draft.metadata.modified, runtimeRevision: String(this.customProbeRequest), action: 'local' }
        );
    }

    /** Assemble the read-only review shown above the guided Run action. */
    protected guidedRunReview(): OpenFOAMRunReviewValue | undefined {
        const state = this.stateManager.templateState;
        if (state === undefined) {
            return undefined;
        }
        const environment = this.activeEnvironment;
        const built = this.activeTemplateBuilt();
        return assembleRunReview(
            {
                project: { kind: 'template', name: state.metadata.name, templateId: state.templateId, solver: state.solver },
                validation: this.activeValidation(),
                readiness: {
                    action: 'local',
                    state: environment === undefined ? 'unchecked' : environment.ready ? 'ready' : 'blocked',
                    findings: environment?.findings ?? [],
                    runtime: {
                        ...(environment?.pythonCommand === undefined ? {} : { pythonCommand: environment.pythonCommand }),
                        ...(environment?.bashrc === undefined ? {} : { bashrc: environment.bashrc }),
                        ...(environment?.openfoamVersion === undefined ? {} : { openfoamVersion: environment.openfoamVersion })
                    },
                    tools: [
                        { name: 'foamForNuclear', available: environment?.ffnAvailable === true },
                        { name: 'OpenFOAM', available: environment?.openfoamAvailable === true },
                        { name: 'GeN-Foam', available: environment?.solverAvailable === true },
                        { name: 'foamlib', available: environment?.foamlibAvailable === true },
                        { name: 'MPI', available: environment?.mpiAvailable === true }
                    ]
                },
                ...(built && this.buildResult !== undefined
                    ? {
                          build: {
                              success: this.buildResult.success,
                              current: true,
                              findings: this.buildResult.findings
                          }
                      }
                    : {}),
                runtime: {
                    ...(environment?.pythonCommand === undefined ? {} : { pythonCommand: environment.pythonCommand }),
                    ...(environment?.bashrc === undefined ? {} : { bashrc: environment.bashrc }),
                    ...(environment?.openfoamVersion === undefined ? {} : { openfoamVersion: environment.openfoamVersion }),
                    ...(state.run.processes === undefined ? {} : { processes: state.run.processes }),
                    target: 'local',
                    toolchain: this.runReviewToolchainLabel()
                },
                settings: {
                    endTime: state.run.endTime,
                    deltaT: state.run.deltaT,
                    writeInterval: state.run.writeInterval,
                    writeControl: state.run.writeControl,
                    adjustTimeStep: state.run.adjustTimeStep,
                    ...(state.run.processes === undefined ? {} : { processes: state.run.processes })
                },
                saved: {
                    ...(this.projectFile() === undefined ? {} : { projectFile: this.projectFile() }),
                    dirty: this.stateManager.dirty,
                    revision: state.metadata.modified
                },
                ...(this.streamActive
                    ? {
                          stream: {
                              running: true,
                              ...(this.streamJobId === undefined ? {} : { jobId: this.streamJobId }),
                              logText: streamLogText(this.streamSnapshot)
                          }
                      }
                    : {})
            },
            { inputRevision: state.metadata.modified, runtimeRevision: String(this.customProbeRequest), action: 'local' }
        );
    }

    /** Map one review action onto an existing Studio control. */
    protected handleRunReviewAction(action: OpenFOAMReviewNextAction): void {
        switch (action.kind) {
            case 'run':
                void this.runGuidedCase();
                return;
            case 'focus-case-field':
                this.caseFocus = { path: action.path };
                this.showTab('case', false);
                if (this.customProject === undefined) {
                    window.requestAnimationFrame(() => {
                        const target =
                            this.node.querySelector<HTMLElement>('[aria-invalid="true"]') ??
                            this.node.querySelector<HTMLElement>('#openfoam-form-findings');
                        target?.focus({ preventScroll: false });
                    });
                }
                return;
            case 'choose-python':
                void this.chooseProjectPython();
                return;
            case 'review-source':
                void this.reviewOpenFoamSource();
                return;
            case 'edit-remote-profile':
                this.remoteJobsRef.current?.focusProfile();
                return;
            case 'test-connection':
                this.remoteJobsRef.current?.testConnection();
                return;
            case 'check-again':
                if (this.customProject !== undefined) {
                    void this.recheckCustomRuntime();
                } else {
                    void this.checkEnvironment();
                }
                return;
            case 'open-log':
                void this.openReviewLog(action.log, action.line);
                return;
            case 'open-live-log':
                this.node.querySelector<HTMLElement>('[data-openfoam-live-log]')?.focus();
                return;
            case 'open-artifact':
                if (action.role === 'mesh') {
                    void this.openReviewMeshArtifact(action.path);
                } else {
                    void this.openReviewArtifact(action.path);
                }
                return;
            case 'none':
                return;
        }
    }

    /** Open the retained build or attempt log at the reviewed line. */
    private async openReviewLog(log: string, line: number): Promise<void> {
        const buildLog = this.customBuild?.log;
        const saved = this.selectedSavedRun();
        const candidate =
            log.startsWith('case/') && saved !== undefined
                ? joinOwnedPath(saved.snapshotFile.replace(/[/\\][^/\\]+$/, ''), log)
                : buildLog?.split(/[\\/]/).at(-1) === log
                  ? buildLog
                  : saved?.caseDirectory
                    ? joinOwnedPath(saved.caseDirectory, log)
                    : undefined;
        if (candidate === undefined) {
            this.statusMessage = { tone: 'error', text: 'The reviewed log is no longer available. Check again from the Run tab.' };
            this.refresh();
            return;
        }
        try {
            const uri = FileUri.create(candidate);
            const opener = await this.openerService.getOpener(uri);
            await opener.open(uri, { selection: { start: { line: Math.max(0, line - 1), character: 0 } } });
        } catch (error) {
            this.statusMessage = { tone: 'error', text: this.errorMessage(error) };
            this.refresh();
        }
    }

    /** Open an attempt- or build-relative artifact named by a finding. */
    private async openReviewArtifact(path: string): Promise<void> {
        const base = this.selectedSavedRun()?.caseDirectory ?? this.customBuild?.caseDirectory;
        if (base === undefined) {
            this.statusMessage = { tone: 'error', text: 'This artifact belongs to an attempt that is no longer available.' };
            this.refresh();
            return;
        }
        await this.openArtifact(joinOwnedPath(base, path));
    }

    /** Keep a reviewed mesh-quality finding inside the docked inspector. */
    private async openReviewMeshArtifact(path: string): Promise<void> {
        const artifact = this.customBuild?.meshArtifact;
        const evidence = meshInspectionFromBuild(this.customBuild);
        const match = /(?:^|\/)mesh(?:\.(fluid|solid))?\.vtk$/.exec(path);
        if (evidence !== undefined && match !== null) {
            const regionId = match[1] ?? evidence.regions[0]?.id;
            const region = regionId === undefined ? undefined : meshInspectionRegion(evidence, regionId);
            await openOpenFOAMMeshInspection(this.widgetManager, this.shell, {
                projectFile: this.projectFile(),
                meshArtifact: region?.artifact ?? artifact,
                evidence,
                ...(regionId === undefined ? {} : { regionId }),
                logFile: region?.logFile ?? this.customBuild?.log,
                failure: this.customBuild?.meshInspection?.failure ?? this.customBuild?.failure,
                engineeringEvidenceAction: this.engineeringEvidenceAction(),
                onExplainEngineeringEvidence: (selection) => void this.explainMeshEngineeringEvidence(selection),
                onOpenEngineeringEvidence: (selection) => void this.openMeshEngineeringEvidence(selection)
            });
            return;
        }
        await this.openReviewArtifact(path);
    }

    protected renderCustomRun(reason?: string): React.ReactNode {
        const projectFile = this.projectFile();
        const draft = this.customProject?.kind === 'custom' ? this.customProject : undefined;
        const local = customReadiness({ action: 'local', probe: this.customProbe, draft });
        const remote = customReadiness({ action: 'remote', probe: this.customProbe, draft });
        const review = this.customRunReview();
        return (
            <div className="openfoam-tab-stack">
                {this.renderAiRunPlan()}
                {review !== undefined && (
                    <OpenFOAMRunReview
                        review={review}
                        onAction={(action) => this.handleRunReviewAction(action)}
                        {...(this.askAi.canAskNukeAi() ? { onAskFinding: (finding) => void this.askAboutReview(review, finding) } : {})}
                        {...(this.askAi.canAskNukeAi() ? { onAskReview: () => void this.askAboutReview(review) } : {})}
                    />
                )}
                <NukeSection title="Run custom case" icon="play" className="openfoam-section">
                    <OpenFOAMReadiness
                        action="local"
                        readiness={local}
                        actions={{
                            onChoosePython: () => this.chooseProjectPython(),
                            onReviewSource: () => this.reviewOpenFoamSource()
                        }}
                    />
                    <div className="openfoam-form-footer openfoam-run-footer">
                        <button
                            type="button"
                            className="theia-button secondary"
                            aria-label="Check again for Run locally"
                            disabled={this.customProbe.state === 'checking'}
                            onClick={() => void this.recheckCustomRuntime()}
                        >
                            Check again
                        </button>
                        <button
                            type="button"
                            className="theia-button secondary"
                            disabled={this.customProbe.state === 'checking'}
                            onClick={() => void this.checkCustomTools()}
                        >
                            Check custom tools
                        </button>
                        {this.commands.getCommand('nuke.openfoam.openRunMonitor') !== undefined && (
                            <button
                                type="button"
                                className="theia-button secondary"
                                onClick={() =>
                                    void this.commands.executeCommand('nuke.openfoam.openRunMonitor', this.selectedSavedRun()?.id)
                                }
                            >
                                Open run monitor
                            </button>
                        )}
                        {this.streamActive ? (
                            <button
                                type="button"
                                className="theia-button secondary"
                                disabled={this.streamCancelling}
                                onClick={() => void this.cancelRun()}
                            >
                                Cancel run
                            </button>
                        ) : (
                            <Tooltip content={reason ?? 'Run the case locally'} position="top">
                                <span className="openfoam-tooltip-target">
                                    <button
                                        type="button"
                                        className="theia-button primary"
                                        disabled={!!reason}
                                        onClick={() => void this.runGuidedCase()}
                                    >
                                        Run case
                                    </button>
                                </span>
                            </Tooltip>
                        )}
                    </div>
                </NukeSection>
                {projectFile && draft ? (
                    <OpenFOAMRemoteJobs
                        key={projectFile}
                        ref={this.remoteJobsRef}
                        projectFile={projectFile}
                        readiness={remote}
                        busy={this.customBusy || this.runBusy}
                        solver={draft.solver}
                        processes={draft.processes ?? 1}
                        runtimeRevision={this.customProbeRequest}
                        service={this.frontendService}
                        stateManager={this.stateManager}
                        runs={this.savedRuns}
                        onChoosePython={() => this.chooseProjectPython()}
                        onReviewSource={() => this.reviewOpenFoamSource()}
                        recheck={() => this.recheckCustomRuntime()}
                        save={() => this.saveProject()}
                        refresh={async (runId) => {
                            if (runId && this.projectFile() === projectFile) {
                                this.runConservationLoader?.invalidate(projectFile, runId);
                                if (this.selectedSavedRun()?.id === runId) {
                                    this.benchmark = undefined;
                                    this.thermal = undefined;
                                }
                                this.selectedSavedRunId = runId;
                                // A downloaded write invalidates the local field inventory even while Run is
                                // active; the next Results visit must re-read the attempt.
                                if (this.fieldRunId === runId) {
                                    this.clearPlacement();
                                    this.fieldRequest++;
                                    this.fieldInventory = undefined;
                                } else {
                                    this.resetSavedFields();
                                }
                            }
                            await this.loadSavedRuns();
                        }}
                    />
                ) : (
                    <NukeSection title="Remote runs" icon="remote" className="openfoam-section">
                        <p className="openfoam-hint">Save the authored case to configure a remote run.</p>
                    </NukeSection>
                )}
                <NukeSection title="Solver log" icon="terminal" className="openfoam-section">
                    {this.streamSnapshot.peakCourant !== undefined && (
                        <p className="openfoam-hint">
                            Peak Courant number {this.streamSnapshot.peakCourant.toPrecision(4)}
                            {this.streamSnapshot.peakCourant > 1 && ' · Above 1. Review the time step and mesh.'}
                        </p>
                    )}
                    <pre className="openfoam-log" tabIndex={0} data-openfoam-live-log>
                        {streamLogText(this.streamSnapshot) || this.runResult?.logTail || 'Solver output appears here after a run starts.'}
                    </pre>
                </NukeSection>
            </div>
        );
    }

    protected renderCustomResults(): React.ReactNode {
        const saved = this.selectedSavedRun();
        const projectFile = this.projectFile();
        const external = this.customProject?.kind === 'external';
        const activeView = this.activeResultsView(saved);
        return (
            <div className="openfoam-tab-stack">
                {external ? (
                    <>
                        <NukeSection title="Case files" icon="folder-opened" className="openfoam-section">
                            {!projectFile && <p className="openfoam-hint">Save the case reference to inspect its outputs.</p>}
                            {projectFile && !this.externalInspection && <p role="status">Reading the case…</p>}
                            {this.externalInspection?.caseDirectory && (
                                <p className="openfoam-hint">{this.externalInspection.caseDirectory}</p>
                            )}
                            {this.externalInspection?.logs?.map((log) => (
                                <button
                                    key={log}
                                    type="button"
                                    className="theia-button secondary"
                                    onClick={() => void this.openArtifact(log)}
                                >
                                    {artifactDisplay(log).name}
                                </button>
                            ))}
                            {this.renderFindings(this.savedRunFindings, 'External case findings')}
                        </NukeSection>
                        {this.renderSavedRunFields(saved)}
                        {this.renderRunSampling(saved)}
                    </>
                ) : (
                    <>
                        {this.renderResultsAttemptHeader(saved, this.runBusy)}
                        {this.renderResultsViewTabs(saved)}
                        <div
                            className="openfoam-results-view-panel"
                            id={this.resultsViewPanelDomId()}
                            role="tabpanel"
                            aria-labelledby={this.resultsViewTabDomId(activeView)}
                        >
                            {activeView === 'overview' && (
                                <>
                                    {saved !== undefined && saved.id !== 'external' && (
                                        <OpenFOAMRunOutcomes assessments={this.savedRunAssessments(saved)} />
                                    )}
                                    {this.renderEngineeringReportCard(saved)}
                                    {this.customProject?.kind === 'custom' && saved !== undefined && (
                                        <>
                                            <OpenFOAMBenchmarkCard
                                                definitions={[OPENFOAM_CHANNEL_BENCHMARK]}
                                                evaluation={this.activeBenchmark?.evaluation}
                                                busy={this.activeBenchmark?.busy ?? false}
                                                error={this.activeBenchmark?.error}
                                                disabledReason={this.benchmarkDisabledReason()}
                                                onEvaluate={() => void this.evaluateChannelBenchmarkNow()}
                                            />
                                            {this.activeBenchmark?.evaluation !== undefined && this.askAi.canAskNukeAi() && (
                                                <div className="openfoam-action-row">
                                                    <button
                                                        type="button"
                                                        className="theia-button secondary"
                                                        onClick={() => void this.askAboutBenchmark()}
                                                    >
                                                        Explain this benchmark with NukeAI
                                                    </button>
                                                </div>
                                            )}
                                        </>
                                    )}
                                    {saved?.solver === 'chtMultiRegionFoam' && (
                                        <OpenFOAMThermalBenchmarkCard
                                            definitions={[OPENFOAM_THERMAL_BENCHMARK]}
                                            evaluation={this.activeThermal?.evaluation}
                                            busy={this.activeThermal?.busy ?? false}
                                            error={this.activeThermal?.error}
                                            disabledReason={this.thermalDisabledReason('benchmark')}
                                            onEvaluate={() => void this.evaluateThermalNow('benchmark')}
                                        />
                                    )}
                                    {(saved?.solver === 'buoyantPimpleFoam' || saved?.solver === 'chtMultiRegionFoam') && (
                                        <OpenFOAMThermalBudgetCard
                                            budget={this.activeThermal?.budget}
                                            regions={this.activeThermal?.regions ?? []}
                                            scope={this.activeThermal?.scope ?? { kind: 'whole-case', regions: [] }}
                                            mode={this.activeThermal?.mode ?? 'instant'}
                                            writes={this.activeThermal?.writes ?? []}
                                            writeId={this.activeThermal?.writeId}
                                            fromWriteId={this.activeThermal?.fromWriteId}
                                            toWriteId={this.activeThermal?.toWriteId}
                                            busy={this.activeThermal?.busy ?? false}
                                            error={this.activeThermal?.error}
                                            disabledReason={this.thermalDisabledReason('budget')}
                                            onSelectScope={(scope) =>
                                                this.updateThermalBudget({
                                                    scope: { ...scope, regions: this.activeThermal?.regions ?? [] }
                                                })
                                            }
                                            onSelectMode={(mode) => this.updateThermalBudget({ mode })}
                                            onSelectWrite={(writeId) => this.updateThermalBudget({ writeId, toWriteId: writeId })}
                                            onSelectWindow={(fromWriteId, toWriteId) =>
                                                this.updateThermalBudget({ fromWriteId, toWriteId })
                                            }
                                            onEvaluate={() => void this.evaluateThermalNow('budget')}
                                        />
                                    )}
                                    {(saved?.solver === 'buoyantPimpleFoam' || saved?.solver === 'chtMultiRegionFoam') && (
                                        <OpenFOAMThermalEnergyBudgetPanel
                                            writes={this.activeThermal?.writes ?? []}
                                            fromWriteId={this.activeThermal?.energyFromWriteId}
                                            toWriteId={this.activeThermal?.energyToWriteId}
                                            cadenceSeconds={this.activeThermal?.energyCadenceSeconds ?? OPENFOAM_DEFAULT_ENERGY_CADENCE_S}
                                            cadenceBasis={this.activeThermal?.energyCadenceBasis ?? OPENFOAM_DEFAULT_ENERGY_CADENCE_BASIS}
                                            budget={this.activeThermal?.energy}
                                            busy={this.activeThermal?.energyBusy ?? false}
                                            error={this.activeThermal?.energyError}
                                            disabledReason={this.thermalDisabledReason('budget')}
                                            canLoadWrites
                                            onSelectWindow={(fromWriteId, toWriteId) =>
                                                this.updateThermalEnergy({ energyFromWriteId: fromWriteId, energyToWriteId: toWriteId })
                                            }
                                            onSelectCadence={(seconds, basis) =>
                                                this.updateThermalEnergy({ energyCadenceSeconds: seconds, energyCadenceBasis: basis })
                                            }
                                            onEvaluate={() => void this.evaluateThermalEnergyNow()}
                                            onOpenTerm={(target) => void this.openThermalEnergyTerm(target)}
                                            onOpenGap={(gapId) => this.focusThermalEnergyGap(gapId)}
                                            selectedEvidenceId={
                                                saved !== undefined &&
                                                this.thermalEvidenceSelection?.owner === this.attemptEvidenceKey(saved)
                                                    ? this.thermalEvidenceSelection.id
                                                    : undefined
                                            }
                                            {...(this.engineeringEvidenceAction() === undefined
                                                ? {}
                                                : {
                                                      onSelectEvidence: (kind: 'term' | 'gap', id: string) =>
                                                          this.selectThermalEngineeringEvidence(kind, id)
                                                  })}
                                            evidenceSelection={this.thermalEngineeringEvidenceSelection()}
                                            evidenceAction={this.engineeringEvidenceAction()}
                                            onExplainEvidence={() => void this.explainSelectedThermalEvidence()}
                                            onOpenEvidence={() => void this.openSelectedThermalEvidence()}
                                        />
                                    )}
                                    {saved !== undefined && this.renderAttemptNotes(saved)}
                                    {saved?.solver === 'chtMultiRegionFoam' && saved.status === 'succeeded' && projectFile && (
                                        <OpenFOAMInterfaceHistory
                                            key={projectFile + saved.id}
                                            projectFile={projectFile}
                                            runId={saved.id}
                                            service={this.frontendService}
                                        />
                                    )}
                                    {saved && projectFile && this.fieldSelection && saved.status === 'succeeded' && (
                                        <OpenFOAMPatchHistory
                                            key={projectFile + saved.id + this.fieldSelection.region}
                                            projectFile={projectFile}
                                            runId={saved.id}
                                            region={this.fieldSelection.region}
                                            service={this.frontendService}
                                            open={(file) => void this.openArtifact(file)}
                                        />
                                    )}
                                    {this.savedRuns.length === 0 && (
                                        <NukeEmptyState
                                            icon="graph"
                                            title="No saved attempts yet"
                                            message="Run the authored case to save its fields, log, and metrics beside this project."
                                            hint="Run locally or submit a remote attempt from the Run tab."
                                        >
                                            <button
                                                type="button"
                                                className="theia-button primary openfoam-action-button"
                                                onClick={() => this.showTab('run')}
                                            >
                                                Go to Run
                                            </button>
                                        </NukeEmptyState>
                                    )}
                                </>
                            )}
                            {activeView === 'fields' && (
                                <>
                                    {this.renderSavedRunFields(saved)}
                                    {saved !== undefined && !this.hasSavedFields(saved) && (
                                        <NukeSection title="No local fields" icon="layers" className="openfoam-section">
                                            <p className="openfoam-hint">
                                                This attempt has no locally available written fields. Check its status, log and case in
                                                Overview, or download a write from a remote attempt in Run.
                                            </p>
                                            <div className="openfoam-action-row">
                                                <button
                                                    type="button"
                                                    className="theia-button secondary"
                                                    onClick={() => this.showTab('run')}
                                                >
                                                    Open Run tab
                                                </button>
                                                <button
                                                    type="button"
                                                    className="theia-button secondary"
                                                    onClick={() => {
                                                        this.resultsView = 'overview';
                                                        this.refresh();
                                                    }}
                                                >
                                                    Review in Overview
                                                </button>
                                            </div>
                                        </NukeSection>
                                    )}
                                    {saved?.remote !== undefined && saved.caseDirectory === undefined && (
                                        <NukeSection title="View results" icon="layers" className="openfoam-section">
                                            <p className="openfoam-hint">
                                                {saved.status === 'running'
                                                    ? `Follow the running attempt on ${saved.remote.host} in Run.`
                                                    : `Download a written time from ${saved.remote.host} in Run to view its fields.`}
                                            </p>
                                            <button type="button" className="theia-button secondary" onClick={() => this.showTab('run')}>
                                                Open Run tab
                                            </button>
                                        </NukeSection>
                                    )}
                                </>
                            )}
                            {activeView === 'sampling' && this.renderRunSampling(saved)}
                        </div>
                    </>
                )}
            </div>
        );
    }

    /** Save to the current path, or prompt for one when the project is new. */
    public async saveProject(options?: { preserveContext?: boolean }): Promise<string | undefined> {
        if (!this.canSaveForm()) {
            return undefined;
        }
        if (this.stateManager.projectPath === undefined) {
            return this.saveProjectAs();
        }
        this.commitActiveTemplateForSave();
        const result = await this.stateManager.saveProject(undefined, options);
        if (!result.ok) {
            this.statusMessage = { tone: 'error', text: result.error };
            this.refresh();
            return undefined;
        }
        this.statusMessage = { tone: 'info', text: `Saved ${artifactDisplay(result.projectPath).name}.` };
        this.refresh();
        return result.projectPath;
    }

    /** Prompt for a project path and save the active state. */
    public async saveProjectAs(): Promise<string | undefined> {
        if (!this.canSaveForm()) {
            return undefined;
        }
        const current = this.stateManager.projectPath;
        const suggested =
            this.form.projectName.trim().length > 0
                ? `${this.form.projectName.trim()}${OPENFOAM_PROJECT_SUFFIX}`
                : current === undefined
                  ? `openfoam-case${OPENFOAM_PROJECT_SUFFIX}`
                  : artifactDisplay(current).name;
        const props: SaveFileDialogProps = {
            title: 'Save OpenFOAM Studio Project',
            inputValue: suggested
        };
        const uri = await this.fileDialogService.showSaveDialog(props);
        if (uri === undefined) {
            return undefined;
        }
        const projectUri =
            uri.path.ext === OPENFOAM_PROJECT_SUFFIX ? uri : uri.withPath(`${uri.path.toString()}${OPENFOAM_PROJECT_SUFFIX}`);
        this.commitActiveTemplateForSave();
        const result = await this.stateManager.saveProject(projectUri);
        if (!result.ok) {
            this.statusMessage = { tone: 'error', text: result.error };
            this.refresh();
            return undefined;
        }
        this.syncFormFromState();
        this.statusMessage = { tone: 'info', text: `Saved ${artifactDisplay(result.projectPath).name}.` };
        this.refresh();
        return result.projectPath;
    }

    /** Refresh the history menu and drop entries whose files were removed. */
    protected async refreshRecentProjects(): Promise<void> {
        const revision = ++this.recentProjectsRevision;
        const existing = await this.stateManager.pruneRecentProjects();
        if (this.isDisposed || revision !== this.recentProjectsRevision) {
            return;
        }
        this.recentProjects = existing;
        this.refresh();
    }

    /** Keep the history popover from staying open behind another header menu. */
    protected handleRecentMenuToggle(event: React.SyntheticEvent<HTMLDetailsElement>): void {
        const details = event.currentTarget;
        if (!details.open) {
            this.detachRecentMenuDismiss();
            return;
        }
        this.attachRecentMenuDismiss(details);
        void this.refreshRecentProjects();
    }

    protected attachRecentMenuDismiss(details: HTMLDetailsElement): void {
        this.detachRecentMenuDismiss();
        const pointer = (event: PointerEvent): void => {
            if (!details.contains(event.target as Node)) {
                details.open = false;
                this.detachRecentMenuDismiss();
            }
        };
        const keydown = (event: KeyboardEvent): void => {
            if (event.key === 'Escape') {
                details.open = false;
                this.detachRecentMenuDismiss();
                details.querySelector<HTMLElement>('summary')?.focus();
            }
        };
        const focus = (event: FocusEvent): void => {
            if (event.target instanceof Node && !details.contains(event.target)) {
                details.open = false;
                this.detachRecentMenuDismiss();
            }
        };
        document.addEventListener('pointerdown', pointer, true);
        document.addEventListener('keydown', keydown, true);
        document.addEventListener('focusin', focus, true);
        this.recentMenuDismiss = { details, pointer, keydown, focus };
    }

    protected detachRecentMenuDismiss(): void {
        if (this.recentMenuDismiss === undefined) {
            return;
        }
        document.removeEventListener('pointerdown', this.recentMenuDismiss.pointer, true);
        document.removeEventListener('keydown', this.recentMenuDismiss.keydown, true);
        document.removeEventListener('focusin', this.recentMenuDismiss.focus, true);
        this.recentMenuDismiss = undefined;
    }

    /** Close the history popover after picking an entry. */
    protected closeRecentMenu(): void {
        const details = this.recentMenuDismiss?.details;
        if (details !== undefined) {
            details.open = false;
        }
        this.detachRecentMenuDismiss();
    }

    /** Open one entry from the recent-project list. */
    protected async openRecentProject(projectPath: string): Promise<void> {
        this.closeRecentMenu();
        if (!(await this.confirmDiscard('open a recent project'))) {
            return;
        }
        await this.adoptOpenedProject(new URI(projectPath));
    }

    protected selectedSweep(): SavedFfnSweep | undefined {
        return this.savedSweeps.find((sweep) => sweep.id === this.selectedSweepId);
    }

    protected draftSweepParameter(): OpenFOAMSweepParameter | undefined {
        const options = sweepParameterOptions(this.customProject ? 'custom' : this.activeTemplateId);
        return options.find((option) => option === this.sweepParameter) ?? options[0];
    }

    protected planSweep(): void {
        const parameter = this.draftSweepParameter();
        if (parameter === undefined) {
            return;
        }
        const { values, findings } = parseSweepValues(parameter, this.sweepValues);
        this.sweepFindings = findings;
        this.sweepError = undefined;
        this.sweepDraft = findings.length === 0 ? { parameter, values } : undefined;
        this.refresh();
    }

    protected async readSweeps(projectFile: string): Promise<SavedFfnSweep[] | undefined> {
        const request = ++this.sweepRequest;
        const response = await this.frontendService.listSweeps(projectFile);
        if (this.isDisposed || request !== this.sweepRequest || this.stateManager.projectPath !== projectFile) {
            return undefined;
        }
        this.savedSweeps = response.sweeps;
        this.sweepStorageFindings = response.success ? response.findings : [];
        this.selectedSweepId ??= response.sweeps[0]?.id;
        this.refresh();
        if (!response.success) {
            throw new Error(response.findings[0]?.message ?? 'Could not read saved sweeps.');
        }
        return response.sweeps;
    }

    protected async refreshSweeps(): Promise<void> {
        window.clearTimeout(this.sweepRefreshTimer);
        const projectFile = this.stateManager.projectPath;
        if (projectFile === undefined || this.sweepBusy) {
            return;
        }
        try {
            await this.readSweeps(projectFile);
        } catch (error) {
            if (this.stateManager.projectPath === projectFile && !this.isDisposed) {
                this.sweepError = this.errorMessage(error);
                this.refresh();
            }
        }
        if (
            this.activeTab === 'sweeps' &&
            this.dashboardActive &&
            !this.isDisposed &&
            !this.sweepBusy &&
            this.sweepRunningAttempt()?.status === 'running'
        ) {
            this.sweepRefreshTimer = window.setTimeout(() => void this.refreshSweeps(), 1500);
        }
    }

    protected sweepRunningAttempt() {
        return nextSweepVariant(this.selectedSweep())?.attempts.at(-1);
    }

    protected async saveSweep(): Promise<void> {
        const projectFile = this.stateManager.projectPath;
        const draft = this.sweepDraft;
        if (projectFile === undefined || draft === undefined || this.stateManager.dirty || this.sweepSaving) {
            return;
        }
        const operation = this.sweepOperation;
        this.sweepSaving = true;
        this.sweepError = undefined;
        this.refresh();
        try {
            const response = await this.frontendService.createSweep({ projectFile, ...draft });
            if (this.sweepOperation !== operation || this.isDisposed) {
                return;
            }
            if (!response.sweep) {
                throw new Error(response.findings[0]?.message ?? 'Could not save the sweep.');
            }
            this.sweepRequest++;
            const saved = response.sweep;
            this.savedSweeps = [saved, ...this.savedSweeps.filter((sweep) => sweep.id !== saved.id)];
            this.selectedSweepId = response.sweep.id;
            this.sweepDraft = undefined;
        } catch (error) {
            if (this.sweepOperation === operation) {
                this.sweepError = this.errorMessage(error);
            }
        } finally {
            if (this.sweepOperation === operation) {
                this.sweepSaving = false;
                this.refresh();
            }
        }
    }

    protected sweepRunReason(sweep: SavedFfnSweep | undefined): string | undefined {
        if (sweep === undefined) {
            return this.sweepDraft ? 'Save the sweep before running it.' : 'Plan and save a sweep before running it.';
        }
        const variant = nextSweepVariant(sweep);
        if (variant === undefined) {
            return 'All sweep variants completed.';
        }
        if (OPENFOAM_SWEEP_PARAMETERS[sweep.parameter].templateId === 'custom') {
            if (this.runBusy || this.customBusy || this.sweepBusy || variant.attempts.at(-1)?.status === 'running') {
                return 'Wait for the current solver operation.';
            }
            const draft = this.customProject;
            if (draft?.kind !== 'custom') {
                return 'Open the authored heated or fluid–solid case.';
            }
            return customReadinessReason(
                customReadiness({
                    action: 'local',
                    probe: this.customProbe,
                    mesh: { kind: 'block' },
                    solver: sweep.customSolver ?? 'buoyantPimpleFoam',
                    processes: sweep.processes
                })
            );
        }
        return runSweepGate({
            hasPlan: true,
            environment: this.environment,
            processes: sweep.processes,
            projectFile: this.stateManager.projectPath,
            busy: this.sweepBusy || variant.attempts.at(-1)?.status === 'running',
            otherActionBusy: this.buildBusy || this.runBusy || this.summarizeBusy
        }).reason;
    }

    protected async runSweep(): Promise<void> {
        const projectFile = this.stateManager.projectPath;
        const active = this.selectedSweep();
        if (projectFile === undefined || active === undefined || this.sweepRunReason(active) !== undefined) {
            return;
        }
        const operation = ++this.sweepOperation;
        this.sweepBusy = true;
        this.sweepStopRequested = false;
        this.sweepError = undefined;
        window.clearTimeout(this.sweepRefreshTimer);
        this.refresh();
        const current = () => !this.isDisposed && operation === this.sweepOperation;
        try {
            let sweep: SavedFfnSweep | undefined = active;
            let variant = nextSweepVariant(sweep);
            let retryRunId = variant?.attempts.at(-1)?.runId;
            while (current() && variant !== undefined) {
                const { index, attempts } = variant;
                const response = await this.frontendService.startSweepVariant({ projectFile, sweepId: active.id, index, retryRunId });
                if (!response.success) {
                    throw new Error(response.error ?? response.findings[0]?.message ?? 'Could not start the sweep variant.');
                }
                retryRunId = undefined;
                while (current()) {
                    sweep = (await this.readSweeps(projectFile))?.find((entry) => entry.id === active.id);
                    if (!current()) {
                        return;
                    }
                    const last = sweep?.variants[index - 1]?.attempts[attempts.length];
                    if (last === undefined) {
                        throw new Error('The solver started but its saved attempt could not be read.');
                    }
                    if (last.status !== 'running') {
                        if (last.status !== 'succeeded') {
                            return;
                        }
                        break;
                    }
                    await new Promise<void>((resolve) => window.setTimeout(resolve, 1200));
                }
                variant = nextSweepVariant(sweep);
                if (this.sweepStopRequested || variant?.attempts.length) {
                    return;
                }
            }
        } catch (error) {
            if (current()) {
                this.sweepError = this.errorMessage(error);
            }
        } finally {
            if (current()) {
                this.sweepBusy = false;
                this.refresh();
                void this.refreshSweeps();
            }
        }
    }

    protected async cancelSweepVariant(jobId: string): Promise<void> {
        const operation = this.sweepOperation;
        this.sweepStopRequested = true;
        this.sweepCancelling = true;
        this.sweepError = undefined;
        this.refresh();
        try {
            const result = await this.frontendService.cancelRun({ jobId });
            if (!result.success) {
                throw new Error(result.error ?? result.findings[0]?.message ?? 'Could not cancel the sweep variant.');
            }
        } catch (error) {
            if (this.sweepOperation === operation) {
                this.sweepError = this.errorMessage(error);
            }
        } finally {
            if (this.sweepOperation === operation) {
                this.sweepCancelling = false;
                this.refresh();
                void this.refreshSweeps();
            }
        }
    }

    protected async exportSweepComparison(sweepId: string, format: 'csv' | 'json'): Promise<void> {
        const projectFile = this.stateManager.projectPath;
        if (projectFile === undefined) {
            return;
        }
        const operation = this.sweepOperation;
        this.sweepExporting = true;
        this.sweepError = undefined;
        this.refresh();
        try {
            const result = await this.frontendService.exportSweep({ projectFile, sweepId, format });
            if (this.sweepOperation !== operation || this.isDisposed) {
                return;
            }
            if (result.artifact === undefined) {
                throw new Error(result.findings[0]?.message ?? 'Could not export the sweep comparison.');
            }
            await this.openArtifact(result.artifact);
        } catch (error) {
            if (this.sweepOperation === operation) {
                this.sweepError = this.errorMessage(error);
            }
        } finally {
            if (this.sweepOperation === operation) {
                this.sweepExporting = false;
                this.refresh();
            }
        }
    }

    protected openSweepAttempt(runId: string): void {
        this.selectedSavedRunId = runId;
        this.summaryResult = undefined;
        this.showTab('results');
    }

    protected selectedRunEntry(): OpenFOAMRunHistoryEntry | undefined {
        return this.runHistory.find((entry) => entry.id === this.selectedRunId) ?? this.runHistory[0];
    }

    protected runElapsed(): string {
        if (this.runStartedAt === undefined) {
            return '—';
        }
        const seconds = Math.max(0, (Date.now() - this.runStartedAt) / 1000);
        return seconds < 60 ? `${seconds.toFixed(0)} s` : `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
    }

    protected render(): React.ReactNode {
        const environment = this.activeEnvironment;
        const tone = environmentTone(environment);
        const validation = this.activeValidation();
        const buildGate = this.activeBuildGate();
        const projectFile = this.projectFile();
        const handoffProjectFile = this.handoffTargetFile();
        const runGate = this.activeRunGate();
        const summaryGate = this.activeSummaryGate();
        const handoffGate = openMcHandoffGate({
            projectFile: handoffProjectFile,
            busy: this.buildBusy || this.runBusy || this.summarizeBusy || this.sweepBusy
        });
        return (
            <div className="openfoam-widget openfoam-dashboard">
                {this.renderHeader(tone, projectFile)}
                {this.stateManager.hasProject ? (
                    <>
                        {this.renderTabBar()}
                        <div
                            className="openfoam-tab-panel"
                            id={this.tabPanelDomId()}
                            role="tabpanel"
                            aria-labelledby={this.tabDomId(this.activeTab)}
                            ref={this.tabContentRef}
                        >
                            {this.activeTab === 'case' &&
                                (this.customProject
                                    ? this.renderCustomCaseTab(this.customProject)
                                    : this.renderCaseTab(validation, buildGate.reason))}
                            {this.activeTab === 'materials' && this.renderMaterialsTab(handoffGate)}
                            {this.activeTab === 'run' &&
                                (this.customProject ? this.renderCustomRun(runGate.reason) : this.renderRunTab(runGate.reason))}
                            {this.activeTab === 'results' &&
                                (this.customProject ? this.renderCustomResults() : this.renderResultsTab(summaryGate.reason))}
                            {this.activeTab === 'sweeps' && this.renderSweepsTab()}
                        </div>
                    </>
                ) : (
                    this.renderLandingPage()
                )}
                {this.newProjectOpen && (
                    <OpenFOAMNewProjectDialog
                        templates={this.templates?.templates}
                        initialTemplateId={this.newProjectChoice ?? (this.customProject ? 'blank' : this.activeTemplateId)}
                        onCancel={() => {
                            this.newProjectOpen = false;
                            this.refresh();
                        }}
                        onCreate={(request) => void this.createProjectFromTemplate(request)}
                    />
                )}
                {this.handoffOpen && handoffProjectFile !== undefined && (
                    <OpenFOAMOpenMcHandoffDialog
                        key={handoffProjectFile}
                        projectFile={handoffProjectFile}
                        workingDirectory={this.workspaceRoot()}
                        prefill={this.handoffPrefill}
                        onCancel={() => this.closeHandoff()}
                        onApplied={(result) => this.adoptHandoffResult(result)}
                        preview={(request) => this.frontendService.previewOpenMcNuclearData(request)}
                        apply={(request) => this.frontendService.applyOpenMcNuclearData(request)}
                        discoverDomains={(request) => this.frontendService.discoverOpenMcDomains(request)}
                    />
                )}
                {this.toolchainDialogOpen && (
                    <NukeDialog
                        title="OpenFOAM toolchains"
                        maxWidth={1080}
                        className="openfoam-toolchain-dialog"
                        onClose={() => this.closeToolchainDialog()}
                        footer={
                            <>
                                <button
                                    type="button"
                                    className="theia-button secondary"
                                    onClick={() => {
                                        this.closeToolchainDialog();
                                        void this.openInstallationDocs();
                                    }}
                                >
                                    Installation guide
                                </button>
                                <button type="button" className="theia-button secondary" onClick={() => void this.copyInstallCommand()}>
                                    Copy install command
                                </button>
                                {this.toolchainSetupOffered() && (
                                    <button
                                        type="button"
                                        className={`theia-button ${this.toolchainSetupEmphasized() ? 'primary' : 'secondary'}`}
                                        onClick={() => void this.installToolchainInTerminal()}
                                    >
                                        <i className="codicon codicon-cloud-download" aria-hidden="true" />{' '}
                                        {this.toolchainTerminalActionLabel()}
                                    </button>
                                )}
                                <button type="button" className="theia-button secondary" onClick={() => this.closeToolchainDialog()}>
                                    Close
                                </button>
                            </>
                        }
                    >
                        {this.renderToolchainPanel()}
                    </NukeDialog>
                )}
            </div>
        );
    }

    /**
     * Reveal the inline environment checklist at the top of the Case tab.
     *
     * With `focusMissing`, the checklist expands and moves focus to the first
     * non-ready required row, then any non-ready row, then the first row. The
     * header stat and run next-step card use this entry point.
     */
    public openEnvironmentSetup(focusMissing = false): void {
        if (!this.stateManager.hasProject) {
            this.landingShowEnvironment = true;
            this.refresh();
            if (focusMissing) {
                window.requestAnimationFrame(() => this.focusFirstUnreadyEnvironmentRow());
            }
            return;
        }
        this.setEnvironmentExpanded(true);
        this.showTab('case');
        if (this.customProject?.kind === 'custom') {
            void this.checkCustomTools();
        } else if (focusMissing && !this.customProject) {
            this.focusFirstUnreadyEnvironmentRow();
        } else {
            this.refresh();
        }
    }

    /**
     * Open or close the native checklist without losing to a queued `toggle`
     * event from the user's previous click. React does not rewrite the `open`
     * attribute when the prop value did not change, so the DOM is updated
     * directly while a short-lived lock ignores the stale event.
     */
    protected setEnvironmentExpanded(expanded: boolean): void {
        this.environmentExpanded = expanded;
        const token = ++this.environmentToggleLock;
        this.refresh();
        window.requestAnimationFrame(() => {
            const details = this.node.querySelector<HTMLDetailsElement>('.openfoam-environment-checklist');
            if (details !== null && details.open !== expanded) {
                details.open = expanded;
            }
            window.requestAnimationFrame(() => {
                if (this.environmentToggleLock === token) {
                    this.environmentToggleLock = 0;
                }
            });
        });
    }

    /** Open the toolchain dialog for register, validate, and pin actions. */
    public openToolchainPanel(): void {
        if (!this.stateManager.hasProject) {
            this.landingShowEnvironment = true;
        }
        this.openToolchainDialog();
    }

    /** Re-probe the selected environment from a command, status item, or card. */
    public checkEnvironmentNow(): Promise<void> {
        return this.checkEnvironment();
    }

    /** Focus the first checklist row that still needs attention. */
    public focusFirstUnreadyEnvironmentRow(): void {
        const row = firstUnreadyEnvironmentRow(environmentChecklist(this.activeEnvironment, this.activeSolver));
        if (row === undefined) {
            return;
        }
        this.setEnvironmentExpanded(true);
        window.requestAnimationFrame(() =>
            window.requestAnimationFrame(() => {
                const element = document.getElementById(this.environmentRowDomId(row.id));
                element?.scrollIntoView({ block: 'center' });
                element?.focus({ preventScroll: true });
            })
        );
    }

    /** Scroll to and focus the Build case action, or its visible gate reason. */
    protected focusBuildCase(): void {
        const button = this.buildCaseButtonRef.current;
        if (button !== null && !button.disabled) {
            button.scrollIntoView({ block: 'center' });
            button.focus({ preventScroll: true });
            return;
        }
        const gate = document.getElementById(this.buildGateDomId());
        gate?.scrollIntoView({ block: 'center' });
        gate?.focus({ preventScroll: true });
    }

    /** DOM id of one environment checklist row. */
    protected environmentRowDomId(rowId: EnvironmentChecklistRow['id']): string {
        return `${this.domIdPrefix()}-env-${rowId}`;
    }

    /** DOM id of the visible build gate reason. */
    protected buildGateDomId(): string {
        return `${this.domIdPrefix()}-build-gate`;
    }

    /** Header title, falling back to the case name before a project is built. */
    protected projectTitle(): string {
        if (!this.stateManager.hasProject) {
            return 'OpenFOAM Studio';
        }
        return this.stateManager.state.metadata.name?.trim() || this.form.projectName.trim() || 'OpenFOAM Studio';
    }

    /** Header description from the project or the product default. */
    protected projectDescription(): string {
        if (!this.stateManager.hasProject) {
            return 'FoamForNuclear nuclear multiphysics workbench';
        }
        return (
            this.stateManager.state.metadata.description?.trim() ||
            (this.customProject?.kind === 'custom'
                ? 'Structured OpenFOAM case'
                : this.customProject?.kind === 'external'
                  ? 'External OpenFOAM results'
                  : 'FoamForNuclear nuclear multiphysics workbench')
        );
    }

    /** Open the inline project-name/description editor. */
    protected startRenameProject(): void {
        if (!this.stateManager.hasProject) {
            return;
        }
        this.projectNameDraft = this.projectTitle();
        this.projectDescriptionDraft = this.stateManager.state.metadata.description ?? '';
        this.editingProjectName = true;
        this.refresh();
    }

    /** Persist the header project name and description without touching the case slug. */
    protected commitProjectName(): void {
        const name = this.projectNameDraft.trim();
        if (name.length === 0) {
            this.statusMessage = { tone: 'error', text: 'Project name is required.' };
            this.refresh();
            return;
        }
        const next = this.stateManager.getState();
        next.metadata.name = name;
        const description = this.projectDescriptionDraft.trim();
        if (description.length > 0) {
            next.metadata.description = description;
        } else {
            delete next.metadata.description;
        }
        this.stateManager.setState(next, true);
        this.editingProjectName = false;
        this.statusMessage = { tone: 'info', text: 'Project details updated.' };
        this.refresh();
    }

    /** Close the header editor without changing the project. */
    protected cancelRenameProject(): void {
        this.editingProjectName = false;
        this.refresh();
    }

    protected renderHeader(tone: ReadinessTone, projectFile: string | undefined): React.ReactNode {
        const recent = this.recentProjects;
        const caseLabel =
            this.customProject?.kind === 'external'
                ? 'External'
                : this.customProject
                  ? this.customBuild?.success
                      ? 'Checked'
                      : 'Draft'
                  : projectFile === undefined
                    ? 'Not built'
                    : 'Built';
        return (
            <header className="openfoam-header">
                <div className="openfoam-header-info">
                    <span className="openfoam-eyebrow">
                        <span className="openfoam-brand-color" aria-hidden="true" />
                        OpenFOAM Studio
                    </span>
                    {this.editingProjectName ? (
                        <div className="openfoam-project-edit">
                            <div className="openfoam-project-edit-row">
                                <input
                                    className="theia-input openfoam-project-name-input"
                                    autoFocus
                                    aria-label="Project name"
                                    value={this.projectNameDraft}
                                    onChange={(event) => {
                                        this.projectNameDraft = event.target.value;
                                        this.refresh();
                                    }}
                                    onKeyDown={(event) => {
                                        if (event.key === 'Enter') {
                                            event.preventDefault();
                                            this.commitProjectName();
                                        } else if (event.key === 'Escape') {
                                            event.preventDefault();
                                            this.cancelRenameProject();
                                        }
                                    }}
                                />
                                <Tooltip content="Save project details" position="bottom">
                                    <button
                                        type="button"
                                        className="theia-button primary icon-only"
                                        aria-label="Save project details"
                                        onClick={() => this.commitProjectName()}
                                    >
                                        <i className="codicon codicon-check" aria-hidden="true" />
                                    </button>
                                </Tooltip>
                                <Tooltip content="Cancel editing" position="bottom">
                                    <button
                                        type="button"
                                        className="theia-button secondary icon-only"
                                        aria-label="Cancel editing"
                                        onClick={() => this.cancelRenameProject()}
                                    >
                                        <i className="codicon codicon-close" aria-hidden="true" />
                                    </button>
                                </Tooltip>
                            </div>
                            <input
                                className="theia-input openfoam-project-description-input"
                                aria-label="Project description"
                                placeholder="Description (optional)"
                                value={this.projectDescriptionDraft}
                                onChange={(event) => {
                                    this.projectDescriptionDraft = event.target.value;
                                    this.refresh();
                                }}
                                onKeyDown={(event) => {
                                    if (event.key === 'Enter') {
                                        event.preventDefault();
                                        this.commitProjectName();
                                    } else if (event.key === 'Escape') {
                                        event.preventDefault();
                                        this.cancelRenameProject();
                                    }
                                }}
                            />
                        </div>
                    ) : (
                        <h2 className="openfoam-header-title" onClick={() => this.startRenameProject()}>
                            <span className="openfoam-header-title-text">{this.projectTitle()}</span>
                            <Tooltip content="Rename project" position="right">
                                <button
                                    type="button"
                                    className="theia-button secondary icon-only openfoam-rename-button"
                                    aria-label="Rename project"
                                    onClick={(event) => {
                                        event.stopPropagation();
                                        this.startRenameProject();
                                    }}
                                >
                                    <i className="codicon codicon-edit" aria-hidden="true" />
                                </button>
                            </Tooltip>
                            {this.stateManager.dirty && (
                                <Tooltip content="Unsaved changes" position="bottom">
                                    <span className="openfoam-dirty-dot" aria-label="Unsaved changes">
                                        ●
                                    </span>
                                </Tooltip>
                            )}
                        </h2>
                    )}
                    {!this.editingProjectName && <p className="openfoam-header-description">{this.projectDescription()}</p>}
                </div>
                <div className="openfoam-header-stats" aria-label="Case summary">
                    <div className="openfoam-stat">
                        <span className="openfoam-stat-value">
                            {this.customProject
                                ? this.customProject.kind === 'external'
                                    ? 'Existing case'
                                    : 'Custom'
                                : this.stateManager.hasProject
                                  ? this.activeTemplateId
                                  : 'None'}
                        </span>
                        <span className="openfoam-stat-label">{this.customProject ? 'Project type' : 'Template'}</span>
                    </div>
                    <div className="openfoam-stat">
                        <span className="openfoam-stat-value">{caseLabel}</span>
                        <span className="openfoam-stat-label">Case</span>
                    </div>
                    <Tooltip content="Review the environment setup checklist" position="bottom">
                        <button
                            type="button"
                            className="openfoam-stat openfoam-stat-button"
                            onClick={() => this.openEnvironmentSetup(true)}
                        >
                            <span className={`openfoam-stat-value openfoam-tone-${tone}`}>
                                {this.customProject ? 'Project runtime' : environmentLabel(this.activeEnvironment)}
                            </span>
                            <span className="openfoam-stat-label">{this.customProject ? 'Settings' : 'Environment'}</span>
                        </button>
                    </Tooltip>
                </div>
                <div className="openfoam-header-actions" role="toolbar" aria-label="Project actions">
                    <div className="openfoam-header-action-group">
                        <Tooltip content="Create a blank project or choose a template" position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary icon-only openfoam-header-action"
                                aria-label="New project"
                                onClick={() => this.newProject()}
                            >
                                <i className="codicon codicon-new-file" aria-hidden="true" />
                            </button>
                        </Tooltip>
                        <Tooltip content="Open a .nuke-openfoam project, .foam marker, or case folder" position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary icon-only openfoam-header-action"
                                aria-label="Open project or case"
                                onClick={() => void this.openProject()}
                            >
                                <i className="codicon codicon-folder-opened" aria-hidden="true" />
                            </button>
                        </Tooltip>
                        <Tooltip content="Save the active project" position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary icon-only openfoam-header-action"
                                aria-label="Save project"
                                disabled={this.stateManager.projectPath === undefined}
                                onClick={() => void this.saveProject()}
                            >
                                <i className="codicon codicon-save" aria-hidden="true" />
                            </button>
                        </Tooltip>
                        <Tooltip content="Save the active project under a new path" position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary icon-only openfoam-header-action"
                                aria-label="Save project as"
                                onClick={() => void this.saveProjectAs()}
                            >
                                <i className="codicon codicon-save-as" aria-hidden="true" />
                            </button>
                        </Tooltip>
                    </div>
                    <span className="openfoam-header-action-divider" aria-hidden="true" />
                    <details className="openfoam-recent" onToggle={(event) => this.handleRecentMenuToggle(event)}>
                        <summary aria-label="Recent projects">
                            <i className="codicon codicon-history" aria-hidden="true" />
                        </summary>
                        <div className="openfoam-recent-popup">
                            {recent.length === 0 ? (
                                <p className="openfoam-recent-empty">No recent projects.</p>
                            ) : (
                                <ul>
                                    {recent.map((path) => (
                                        <li key={path}>
                                            <Tooltip content={path} position="bottom">
                                                <button type="button" onClick={() => void this.openRecentProject(path)}>
                                                    <i className="codicon codicon-file" aria-hidden="true" />
                                                    <span>{artifactDisplay(path).name}</span>
                                                </button>
                                            </Tooltip>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>
                    </details>
                    <NukeAskAiMenu
                        actions={this.askAiActions.flatMap((action) => {
                            if (action.id !== OPENFOAM_EDIT_TEMPLATE_PARAMETERS_PROMPT_ACTION) {
                                return [action];
                            }
                            return this.customProject?.kind === 'external'
                                ? []
                                : this.customProject?.kind === 'custom'
                                  ? [{ ...action, title: 'Edit custom case parameters with AI' }]
                                  : [action];
                        })}
                        label="Ask AI about this case"
                        showLabel={false}
                        showChevron
                        onExecute={(action) => void this.runAskAiAction(action)}
                        className="openfoam-header-ai"
                    />
                </div>
            </header>
        );
    }

    protected renderTabBar(): React.ReactNode {
        return (
            <div
                className="openfoam-tab-bar"
                role="tablist"
                aria-label="OpenFOAM Studio tabs"
                aria-orientation="horizontal"
                onKeyDown={(event) => this.handleTabBarKeyDown(event)}
            >
                {this.availableTabs().map((tab) => (
                    <button
                        key={tab.id}
                        id={this.tabDomId(tab.id)}
                        type="button"
                        role="tab"
                        aria-selected={this.activeTab === tab.id}
                        aria-controls={this.tabPanelDomId()}
                        tabIndex={this.activeTab === tab.id ? 0 : -1}
                        className={`openfoam-tab tab-button${this.activeTab === tab.id ? ' is-active' : ''}`}
                        onClick={() => this.showTab(tab.id)}
                    >
                        {tab.id === 'case' ? (
                            <span className="nuke-domain-icon-openfoam" aria-hidden="true" />
                        ) : (
                            <i className={`codicon codicon-${tab.icon}`} aria-hidden="true" />
                        )}
                        <span className="openfoam-tab-label">{tab.label}</span>
                    </button>
                ))}
            </div>
        );
    }

    /** Dismissible first-run strip above the environment card. */
    protected renderQuickStartGuide(): React.ReactNode {
        if (this.quickStartDismissed) {
            return null;
        }
        return (
            <div className="openfoam-quick-start" role="note" aria-label="Quick start guide">
                <div className="openfoam-quick-start-head">
                    <i className="codicon codicon-book" aria-hidden="true" />
                    <div className="openfoam-quick-start-copy">
                        <strong>Quick start guide</strong>
                        <p>Check the toolchain, save your project, and build the case before running it.</p>
                    </div>
                    <Tooltip content="Hide the quick start guide" position="left">
                        <button
                            type="button"
                            className="theia-button secondary icon-only openfoam-guide-dismiss"
                            aria-label="Hide quick start guide"
                            onClick={() => {
                                this.quickStartDismissed = true;
                                this.quickStartNotice = undefined;
                                this.refresh();
                                window.requestAnimationFrame(() => this.focusTab('case'));
                            }}
                        >
                            <i className="codicon codicon-close" aria-hidden="true" />
                        </button>
                    </Tooltip>
                </div>
                <div className="openfoam-quick-start-actions">
                    <button type="button" className="openfoam-quick-start-card" onClick={() => this.openEnvironmentSetup(true)}>
                        <i className="codicon codicon-checklist" aria-hidden="true" />
                        <span className="openfoam-quick-start-card-copy">
                            <strong>Review environment</strong>
                            <span>Jump to the first toolchain check that needs attention.</span>
                        </span>
                    </button>
                    <button type="button" className="openfoam-quick-start-card" onClick={() => void this.saveProject()}>
                        <i className="codicon codicon-save" aria-hidden="true" />
                        <span className="openfoam-quick-start-card-copy">
                            <strong>Save project</strong>
                            <span>Saved runs appear in a folder beside the project file.</span>
                        </span>
                    </button>
                    <button type="button" className="openfoam-quick-start-card" onClick={() => this.handleQuickStartBuild()}>
                        <i className="codicon codicon-run-all" aria-hidden="true" />
                        <span className="openfoam-quick-start-card-copy">
                            <strong>Build and run</strong>
                            <span>Jump to Build case or open Run when the case is built.</span>
                        </span>
                    </button>
                </div>
                {this.quickStartNotice !== undefined && (
                    <p className="openfoam-hint openfoam-quick-start-status" role="status">
                        {this.quickStartNotice}
                    </p>
                )}
            </div>
        );
    }

    /** Route "Build and run" to Run or back to the Case build action. */
    protected handleQuickStartBuild(): void {
        const step = describeQuickStartBuildStep({
            ...(this.projectFile() === undefined ? {} : { projectFile: this.projectFile() }),
            ...(this.builtTemplateId === undefined ? {} : { builtTemplateId: this.builtTemplateId }),
            activeTemplateId: this.activeTemplateId
        });
        if (step.target === 'run') {
            this.quickStartNotice = undefined;
            this.showTab('run');
            return;
        }
        this.quickStartNotice = step.message;
        this.showTab('case');
        window.requestAnimationFrame(() => window.requestAnimationFrame(() => this.focusBuildCase()));
    }

    /** Inline environment checklist at the top of the Case tab. */
    /** Logical toolchain pin for the active project. */
    protected projectToolchainId(): string | undefined {
        if (!this.stateManager.hasProject) {
            return undefined;
        }
        const state = this.stateManager.getState();
        return state && 'toolchainId' in state ? state.toolchainId : undefined;
    }

    /** Read registered manifests and bounded discovered OpenFOAM trees. */
    protected async loadToolchains(): Promise<void> {
        if (this.isDisposed) {
            return;
        }
        const revision = ++this.toolchainLoadRevision;
        this.toolchainBusy = true;
        this.toolchainError = undefined;
        // Start resolution in parallel; both calls may wait for the initial RPC
        // connection after app startup.
        void this.refreshToolchainResolution();
        try {
            const list = await withToolchainTimeout(this.toolchainService.list(), 20000);
            if (this.isDisposed || revision !== this.toolchainLoadRevision) {
                return;
            }
            if (list === undefined) {
                this.toolchainError = 'Toolchain discovery is taking longer than expected. Select Refresh to retry.';
                return;
            }
            this.toolchainList = list;
            if (!list.success) {
                this.toolchainError =
                    list.findings.find(({ severity }) => severity === 'error')?.message ?? 'OpenFOAM toolchain discovery failed.';
            }
            if (this.toolchainSelectedId === undefined) {
                this.toolchainSelectedId = this.projectToolchainId() ?? list.currentId ?? list.toolchains[0]?.descriptor.id;
            }
            this.refresh();
            if (this.toolchainResolution === undefined) {
                void this.refreshToolchainResolution();
            }
        } catch (error) {
            if (revision === this.toolchainLoadRevision) {
                this.toolchainError = this.errorMessage(error);
            }
        } finally {
            if (revision === this.toolchainLoadRevision) {
                this.toolchainBusy = false;
                this.refresh();
            }
        }
    }

    /** Resolve the active runtime without probing or writing anything. */
    protected async refreshToolchainResolution(): Promise<void> {
        if (this.isDisposed) {
            return;
        }
        const revision = this.toolchainLoadRevision;
        try {
            const resolution = await withToolchainTimeout(this.toolchainService.resolve(this.projectFile()), 20000);
            if (this.isDisposed || revision !== this.toolchainLoadRevision) {
                return;
            }
            if (resolution === undefined) {
                this.toolchainResolution = undefined;
                this.toolchainError = 'Toolchain resolution is taking longer than expected. Select Refresh to retry.';
            } else {
                this.toolchainResolution = resolution;
                const listError =
                    this.toolchainList?.success === false
                        ? this.toolchainList.findings.find(({ severity }) => severity === 'error')?.message
                        : undefined;
                this.toolchainError = resolution.blockedReason ?? listError;
            }
        } catch (error) {
            this.toolchainError = this.errorMessage(error);
        }
        this.refresh();
    }

    /** Select a row for inspection without changing the project or global pin. */
    protected selectToolchain(id: string): void {
        this.toolchainSelectedId = id;
        this.toolchainNotice = undefined;
        this.refresh();
    }

    /** Register the selected detected tree or open the canonical bashrc picker. */
    protected async registerToolchain(): Promise<void> {
        const selected = this.toolchainSelectedId;
        const detected = this.toolchainList?.toolchains.find(
            (entry) => entry.descriptor.id === selected && !entry.registered && entry.descriptor.paths.bashrc !== undefined
        );
        const fromDetected = detected !== undefined;
        let bashrc = detected?.descriptor.paths.bashrc;
        if (bashrc === undefined) {
            const file = await this.fileDialogService.showOpenDialog({
                title: 'Register an existing OpenFOAM toolchain',
                canSelectFiles: true,
                canSelectFolders: false,
                canSelectMany: false,
                filters: {
                    'OpenFOAM source script': ['bashrc'],
                    'All files': ['*']
                }
            });
            bashrc = file?.path.toString();
        }
        if (bashrc === undefined || this.isDisposed) {
            return;
        }
        this.toolchainBusy = true;
        this.toolchainError = undefined;
        this.toolchainNotice = undefined;
        try {
            const result = await this.toolchainService.register({ bashrc });
            if (!result.success || result.toolchain === undefined) {
                throw new Error(
                    result.findings.find(({ severity }) => severity === 'error')?.message ?? 'The toolchain was not registered.'
                );
            }
            const registeredId = result.toolchain.descriptor.id;
            this.toolchainSelectedId = registeredId;
            this.toolchainNotice = `${result.created ? 'Registered' : 'Updated'} ${result.toolchain.descriptor.label}.`;
            await this.loadToolchains();
            // Detected rows become selectable only after a ready validation.
            // Validate in the same action so registration does not leave the
            // user with a registered row whose pin actions are still blocked.
            if (fromDetected) {
                await this.validateToolchain(registeredId);
                this.toolchainNotice = `Registered ${result.toolchain.descriptor.label}.`;
                this.refresh();
            }
        } catch (error) {
            this.toolchainError = this.errorMessage(error);
        } finally {
            this.toolchainBusy = false;
            this.refresh();
        }
    }

    /** Explicitly run the provider probe for one registered toolchain. */
    protected async validateToolchain(id = this.toolchainSelectedId): Promise<void> {
        if (id === undefined) {
            return;
        }
        this.toolchainBusy = true;
        this.toolchainError = undefined;
        this.toolchainNotice = undefined;
        try {
            const result = await this.toolchainService.validate(id);
            if (!result.success || result.health === undefined) {
                throw new Error(
                    result.findings.find(({ severity }) => severity === 'error')?.message ?? 'The toolchain was not validated.'
                );
            }
            this.toolchainHealth.set(id, result.health);
            if (result.toolchain && this.toolchainList) {
                this.toolchainList = {
                    ...this.toolchainList,
                    toolchains: this.toolchainList.toolchains.map((entry) =>
                        entry.descriptor.id === id ? { ...entry, descriptor: result.toolchain!.descriptor } : entry
                    )
                };
            }
            this.toolchainSelectedId = id;
            // The row already carries the health badge and findings; do not
            // restate a normal validation result in the green notice slot.
            this.toolchainNotice = undefined;
            await this.refreshToolchainResolution();
        } catch (error) {
            this.toolchainError = this.errorMessage(error);
        } finally {
            this.toolchainBusy = false;
            this.refresh();
        }
    }

    /** Pin one logical toolchain id to the active project. */
    protected useToolchainForProject(id: string): void {
        const state = this.stateManager.getState();
        if (isCustomProject(state) && state.kind === 'external') {
            return;
        }
        this.stateManager.setState({ ...state, toolchainId: id });
        this.toolchainSelectedId = id;
        this.toolchainNotice = `Pinned ${id} for this project.`;
        this.toolchainError = undefined;
        void this.refreshToolchainResolution();
        this.refresh();
    }

    /** Save one logical toolchain id as this IDE's global selection. */
    protected async useToolchainGlobally(id: string): Promise<void> {
        await this.preferences.set(OPENFOAM_TOOLCHAIN_PREFERENCE, id, PreferenceScope.User);
        this.toolchainSelectedId = id;
        this.toolchainNotice = `Using ${id} globally.`;
        this.toolchainError = undefined;
        await this.refreshToolchainResolution();
        this.refresh();
    }

    /** Remove one registered record after confirmation; never deletes the source tree. */
    protected async removeToolchain(id: string): Promise<void> {
        const clearsGlobal = this.toolchainService.preferenceToolchainId() === id;
        const confirmed = await new ConfirmDialog({
            title: 'Remove OpenFOAM toolchain record?',
            msg: `Remove the registered toolchain record ${id}? The OpenFOAM installation itself is not deleted.${
                clearsGlobal ? ' This IDE also selects it globally, so the global selection returns to Automatic.' : ''
            }`,
            ok: 'Remove record',
            cancel: 'Cancel'
        }).open();
        if (confirmed !== true) {
            return;
        }
        this.toolchainBusy = true;
        this.toolchainError = undefined;
        try {
            if (clearsGlobal) {
                await this.preferences.set(OPENFOAM_TOOLCHAIN_PREFERENCE, OPENFOAM_TOOLCHAIN_AUTO, PreferenceScope.User);
            }
            const result = await this.toolchainService.remove(id);
            if (!result.success) {
                throw new Error(
                    result.findings.find(({ severity }) => severity === 'error')?.message ?? 'The toolchain record was not removed.'
                );
            }
            this.toolchainHealth.delete(id);
            if (this.toolchainSelectedId === id) {
                this.toolchainSelectedId = undefined;
            }
            this.toolchainNotice = `Removed the toolchain record ${id}.`;
            await this.loadToolchains();
        } catch (error) {
            this.toolchainError = this.errorMessage(error);
        } finally {
            this.toolchainBusy = false;
            this.refresh();
        }
    }

    /** Toolchain panel rendered inside the management dialog. */
    protected renderToolchainPanel(): React.ReactNode {
        const selected = this.toolchainSelectedId ?? this.projectToolchainId() ?? this.toolchainResolution?.runtime?.descriptor.id;
        return (
            <OpenFOAMToolchainPanel
                toolchains={this.toolchainList?.toolchains.map(({ descriptor }) => descriptor) ?? []}
                currentId={this.toolchainResolution?.runtime?.descriptor.id}
                selectedId={selected}
                projectToolchainId={this.projectToolchainId()}
                health={selected === undefined ? undefined : this.toolchainHealth.get(selected)}
                environmentStatus={this.toolchainStatus.status}
                provenance={this.toolchainResolution?.runtime?.provenance}
                compactHeader
                busy={this.toolchainBusy}
                error={this.toolchainError}
                notice={this.toolchainNotice}
                onSelect={(id) => this.selectToolchain(id)}
                onRegister={() => void this.registerToolchain()}
                onValidate={(id) => void this.validateToolchain(id)}
                {...(this.stateManager.hasProject && this.customProject?.kind !== 'external'
                    ? { onUseForProject: (id: string) => this.useToolchainForProject(id) }
                    : {})}
                onUseGlobally={(id) => void this.useToolchainGlobally(id)}
                onRemove={(id) => void this.removeToolchain(id)}
                onRefresh={() => void this.loadToolchains()}
            />
        );
    }

    /** Whether no managed toolchain has been registered yet. */
    protected toolchainInstallOffered(): boolean {
        return needsManagedToolchainInstall(this.toolchainList);
    }

    /** A registered managed toolchain that exists but is not ready needs a rebuild. */
    protected toolchainRepairOffered(): boolean {
        const managed = this.toolchainList?.toolchains.filter((entry) => entry.registered && isManagedOpenFOAMToolchain(entry.descriptor));
        return (managed ?? []).some((entry) => {
            const health = this.toolchainHealth.get(entry.descriptor.id)?.state ?? entry.descriptor.health;
            return health !== 'ready';
        });
    }

    /** The managed setup action is available for a fresh install or a managed repair. */
    protected toolchainSetupOffered(): boolean {
        return this.toolchainInstallOffered() || this.toolchainRepairOffered();
    }

    /**
     * Whether the managed setup action deserves primary emphasis: a fresh
     * install always does, but a repair does not when the active toolchain
     * already probes ready (e.g. an older registered tree is in use).
     */
    protected toolchainSetupEmphasized(): boolean {
        if (!this.toolchainRepairOffered()) {
            return true;
        }
        const activeReady = this.toolchainStatus.status?.ready === true || this.toolchainResolution?.runtime?.descriptor.health === 'ready';
        return !activeReady;
    }

    /** Label the managed setup action for the current toolchain state. */
    protected toolchainSetupLabel(): string {
        return this.toolchainRepairOffered() ? 'Repair toolchain' : 'Install managed toolchain';
    }

    /** Label the terminal action for a fresh install or a managed repair. */
    protected toolchainTerminalActionLabel(): string {
        return this.toolchainRepairOffered() ? 'Repair in terminal' : 'Install in terminal';
    }

    /** Current toolchain health and provenance in one compact status line. */
    protected toolchainSummary(): { label: string; detail: string; tone: 'ok' | 'warning' | 'error' | 'muted' } {
        if (this.toolchainList === undefined) {
            return { label: 'Checking', detail: 'Looking for registered and detected installations…', tone: 'muted' };
        }
        const runtime = this.toolchainResolution?.runtime;
        if (runtime !== undefined) {
            return {
                label: 'In use',
                detail: `${runtime.descriptor.label} · ${runtime.provenance}`,
                tone: 'ok'
            };
        }
        if (this.toolchainResolution?.blockedReason !== undefined) {
            return { label: 'Needs attention', detail: this.toolchainResolution.blockedReason, tone: 'warning' };
        }
        if (this.toolchainList?.success === false) {
            return { label: 'Unavailable', detail: 'Toolchain discovery could not run.', tone: 'warning' };
        }
        if (this.toolchainList !== undefined && this.toolchainList.toolchains.length === 0) {
            return { label: 'None registered', detail: 'Register an existing ESI OpenFOAM installation.', tone: 'muted' };
        }
        return { label: 'Not selected', detail: 'Choose a registered or detected installation.', tone: 'muted' };
    }

    /** Enter the focused toolchain dialog from the Environment card. */
    protected renderToolchainSummary(): React.ReactNode {
        const summary = this.toolchainSummary();
        return (
            <div
                className="openfoam-toolchain-summary"
                data-openfoam-toolchain-summary="true"
                aria-busy={this.toolchainList === undefined || this.toolchainBusy}
            >
                <div className="openfoam-toolchain-summary-text">
                    <span className="openfoam-runtime-label">OpenFOAM toolchain</span>
                    <span className="openfoam-toolchain-summary-value">
                        <NukeBadge className={`openfoam-tone-${summary.tone}`}>{summary.label}</NukeBadge>
                        <span>{summary.detail}</span>
                    </span>
                </div>
                <div className="openfoam-toolchain-summary-actions">
                    {this.toolchainSetupOffered() && (
                        <Tooltip
                            content="Download, build, or repair the managed OpenFOAM and foamForNuclear tree in a terminal."
                            position="bottom"
                        >
                            <button
                                type="button"
                                className={`theia-button ${this.toolchainSetupEmphasized() ? 'primary' : 'secondary'} openfoam-action-button`}
                                aria-label={this.toolchainSetupLabel()}
                                onClick={() => void this.installToolchainInTerminal()}
                            >
                                <i className="codicon codicon-cloud-download" aria-hidden="true" />
                                <span className="openfoam-action-label">{this.toolchainSetupLabel()}</span>
                            </button>
                        </Tooltip>
                    )}
                    <button
                        type="button"
                        className="theia-button secondary openfoam-action-button"
                        aria-label="Manage toolchains"
                        onClick={() => this.openToolchainDialog()}
                    >
                        <i className="codicon codicon-tools" aria-hidden="true" />
                        <span className="openfoam-action-label">Manage toolchains</span>
                    </button>
                </div>
            </div>
        );
    }

    protected renderEnvironmentCard(): React.ReactNode {
        const status = this.activeEnvironment;
        const rows = environmentChecklist(status, this.activeSolver);
        const tone = environmentTone(status);
        return (
            <>
                <NukeSection title="Environment" icon="pulse" className="openfoam-section openfoam-environment-card">
                    <div className="openfoam-section-head">
                        <div className="openfoam-environment-status">
                            <NukeBadge className={`openfoam-tone-${tone}`}>{environmentLabel(status)}</NukeBadge>
                            <span className="openfoam-hint">
                                {status === undefined
                                    ? 'Run a check to detect the selected Python environment and OpenFOAM installation.'
                                    : environmentMissingSummary(status)}
                            </span>
                        </div>
                        <div className="openfoam-action-row openfoam-environment-actions">
                            <Tooltip content="Probe the selected Python environment again." position="bottom">
                                <button
                                    type="button"
                                    className="theia-button secondary openfoam-action-button"
                                    aria-label="Check again"
                                    aria-busy={this.environmentBusy}
                                    onClick={() => void this.checkEnvironment()}
                                >
                                    <i
                                        className={`codicon ${this.environmentBusy ? 'codicon-sync codicon-spin' : 'codicon-refresh'}`}
                                        aria-hidden="true"
                                    />
                                    <span className="openfoam-action-label">Check again</span>
                                </button>
                            </Tooltip>
                            <Tooltip content="Choose the Nuke Utils Python environment used by the probe." position="bottom">
                                <button
                                    type="button"
                                    className="theia-button secondary openfoam-action-button"
                                    aria-label="Select environment"
                                    onClick={() => void this.selectEnvironment()}
                                >
                                    <i className="codicon codicon-settings-gear" aria-hidden="true" />
                                    <span className="openfoam-action-label">Select environment</span>
                                </button>
                            </Tooltip>
                            <button
                                type="button"
                                className="theia-button secondary openfoam-action-button"
                                aria-label="Project runtime"
                                disabled={this.runBusy || this.buildBusy}
                                onClick={() => void this.editProjectRuntime()}
                            >
                                <i className="codicon codicon-settings-gear" aria-hidden="true" />
                                <span className="openfoam-action-label">Project runtime</span>
                            </button>
                        </div>
                    </div>
                    <div className="openfoam-runtime-facts" aria-label="Project runtime">
                        <div className="openfoam-runtime-fact">
                            <span className="openfoam-runtime-label">Project Python</span>
                            <code>{status?.pythonCommand ?? 'Not selected'}</code>
                        </div>
                        <div className="openfoam-runtime-fact">
                            <span className="openfoam-runtime-label">OpenFOAM source</span>
                            <code>{status?.bashrc ?? (status === undefined ? 'Not checked' : 'Inherited backend environment')}</code>
                        </div>
                        <div className="openfoam-runtime-fact">
                            <span className="openfoam-runtime-label">OpenFOAM version</span>
                            <span className="openfoam-runtime-value">{status?.openfoamVersion ?? 'Not detected'}</span>
                        </div>
                    </div>
                    {this.renderToolchainSummary()}
                    {this.environmentBusy && (
                        <p className="openfoam-hint" role="status">
                            Probing the selected Python environment…
                        </p>
                    )}
                    {this.environmentError !== undefined && (
                        <p className="openfoam-error" role="alert">
                            {this.environmentError}
                        </p>
                    )}
                    <details
                        className="openfoam-details openfoam-environment-checklist"
                        open={this.environmentExpanded}
                        onToggle={(event) => {
                            if (this.environmentToggleLock > 0) {
                                return;
                            }
                            this.environmentExpanded = event.currentTarget.open;
                        }}
                    >
                        <summary>Setup checklist</summary>
                        <ul className="openfoam-env-checklist" aria-label="foamForNuclear setup checklist">
                            {rows.map((row) => this.renderEnvironmentRow(row))}
                        </ul>
                        <details className="openfoam-details openfoam-environment-details">
                            <summary>Probe details and raw findings</summary>
                            {status === undefined ? (
                                <p className="openfoam-hint">Run the environment check to populate the raw findings.</p>
                            ) : (
                                <div className="openfoam-details-body">
                                    {status.pythonCommand !== undefined && status.pythonCommand.trim().length > 0 && (
                                        <p className="openfoam-hint openfoam-interpreter">
                                            Interpreter: <code>{status.pythonCommand}</code>
                                        </p>
                                    )}
                                    <dl className="openfoam-env-grid">
                                        {describeEnvironment(status).map((row) => (
                                            <div className="openfoam-env-item" key={row.id}>
                                                <dt>{row.label}</dt>
                                                <dd className={`openfoam-tone-${row.tone}`}>{row.value}</dd>
                                            </div>
                                        ))}
                                    </dl>
                                    {this.renderFindings(status.findings, 'Environment findings')}
                                    {status.error !== undefined && status.error.trim().length > 0 && (
                                        <p className="openfoam-error" role="alert">
                                            {status.error}
                                        </p>
                                    )}
                                </div>
                            )}
                        </details>
                    </details>
                </NukeSection>
            </>
        );
    }

    protected renderEnvironmentRow(row: EnvironmentChecklistRow): React.ReactNode {
        const icon =
            row.tone === 'ok' ? 'pass-filled' : row.tone === 'warning' ? 'warning' : row.tone === 'error' ? 'error' : 'circle-outline';
        return (
            <li
                key={row.id}
                id={this.environmentRowDomId(row.id)}
                className={`openfoam-env-row openfoam-tone-${row.tone}${row.blocking === 'optional' ? ' is-optional' : ' is-blocking'}`}
                tabIndex={-1}
                aria-label={`${row.label}: ${row.value}`}
            >
                <i className={`codicon codicon-${icon}`} aria-hidden="true" />
                <div className="openfoam-env-row-body">
                    <div className="openfoam-env-row-head">
                        <span className="openfoam-env-row-label">{row.label}</span>
                        <NukeBadge className={row.blocking === 'optional' ? 'openfoam-tone-muted' : `openfoam-tone-${row.tone}`}>
                            {row.blocking === 'optional' ? 'Optional' : row.blocking === 'build' ? 'Required to build' : 'Required to run'}
                        </NukeBadge>
                    </div>
                    <span className="openfoam-env-row-value">{row.value}</span>
                    <span className="openfoam-env-row-fix">{row.fix}</span>
                </div>
            </li>
        );
    }

    /** Buildable starters on the empty-project landing page. */
    protected renderStarterCards(): React.ReactNode {
        const catalogBuildable = partitionTemplates(this.templates?.templates).buildable;
        const starters = catalogBuildable.length > 0 ? catalogBuildable : fallbackBuildableTemplates();
        return (
            <div className="openfoam-starter-grid">
                {starters.map((card) => {
                    return (
                        <button
                            key={card.id}
                            type="button"
                            className="openfoam-starter-card"
                            onClick={() => this.useTemplateDirect(card.id)}
                        >
                            <span className="openfoam-starter-head">
                                <span className="openfoam-starter-icon" aria-hidden="true">
                                    <i className={`codicon codicon-${starterTemplateIcon(card.kind)}`} />
                                </span>
                                <span className="openfoam-template-badges">
                                    <NukeBadge>{card.kindLabel}</NukeBadge>
                                </span>
                            </span>
                            <span className="openfoam-starter-name">{card.name}</span>
                            <span className="openfoam-template-id">{card.id}</span>
                            <span className="openfoam-starter-description">{card.description}</span>
                            {card.parameterSummary !== undefined && (
                                <span className="openfoam-starter-parameters">{card.parameterSummary}</span>
                            )}
                            <span className="openfoam-starter-action">Use template</span>
                        </button>
                    );
                })}
            </div>
        );
    }

    /** Catalog error plus the collapsed read-only reference library. */
    protected renderReferenceLibrary(): React.ReactNode {
        const catalogError = this.templates?.success === false ? this.templates.error : undefined;
        const references = partitionTemplates(this.templates?.templates).references;
        return (
            <>
                {catalogError !== undefined && <p className="openfoam-hint">Template catalog unavailable: {catalogError}</p>}
                {references.length > 0 && (
                    <details className="openfoam-details openfoam-reference-library">
                        <summary>Reference templates ({references.length})</summary>
                        <div className="openfoam-details-body">
                            <p className="openfoam-hint">Read-only examples from the upstream foamForNuclear tutorials.</p>
                            <div className="openfoam-gallery-grid">{references.map((card) => this.renderReferenceCard(card))}</div>
                        </div>
                    </details>
                )}
            </>
        );
    }

    /** Empty-project landing page: onboarding card plus the starter gallery. */
    protected renderLandingPage(): React.ReactNode {
        return (
            <div className="openfoam-landing">
                {this.landingShowEnvironment && <div className="openfoam-landing-environment">{this.renderEnvironmentCard()}</div>}
                <NukeEmptyState
                    iconNode={<span className="nuke-domain-icon-openfoam openfoam-empty-logo" aria-hidden="true" />}
                    title="No OpenFOAM project"
                    message="Create a blank or templated project, or open an existing project or case."
                    hint="The New project picker includes a blank draft and the buildable templates. Templates open pre-filled with mesh, nuclear data, boundary conditions, and run settings. Review the toolchain from the header Environment status before the first build."
                >
                    <button type="button" className="theia-button primary" onClick={() => this.openNewProjectDialog('blank')}>
                        <i className="codicon codicon-add" aria-hidden="true" />
                        New project
                    </button>
                    <Tooltip content="Open a .nuke-openfoam project, a .foam marker, or an OpenFOAM case folder." position="bottom">
                        <button type="button" className="theia-button secondary" onClick={() => void this.openProject()}>
                            <i className="codicon codicon-folder-opened" aria-hidden="true" />
                            Open project or case
                        </button>
                    </Tooltip>
                    <NukeAskAiButton
                        action={this.createWithAiAction()}
                        label="Create with AI"
                        tooltip="Describe a buildable template and create it through NukeAI."
                        onExecute={(action) => void this.runAskAiAction(action)}
                    />
                </NukeEmptyState>
                <div className="openfoam-landing-gallery" aria-label="Starter templates">
                    <div className="openfoam-template-gallery-head">
                        <h3>Starter templates</h3>
                        <p>Each template opens pre-filled with its solver and parameter surface; every value stays editable.</p>
                    </div>
                    {this.renderStarterCards()}
                    {this.renderReferenceLibrary()}
                </div>
            </div>
        );
    }

    protected renderCaseTab(validation: readonly FfnFinding[], buildReason: string | undefined): React.ReactNode {
        const guidInvalid = invalidFormFields(validation);
        const templateInvalid = invalidTemplateParameterFields(validation);
        const activeTemplate = this.templateCard();
        const descriptorTemplate = this.activeDescriptorTemplate();
        const showGuidedForm = this.isGuidedTemplate() || descriptorTemplate === undefined;
        return (
            <div className="openfoam-tab-stack">
                {this.renderQuickStartGuide()}
                {this.renderEnvironmentCard()}
                <NukeSection
                    title={
                        this.isGuidedTemplate() ? 'Guided case parameters' : `${activeTemplate?.name ?? this.activeTemplateId} parameters`
                    }
                    icon="settings"
                    className="openfoam-section"
                >
                    {!this.isGuidedTemplate() && descriptorTemplate === undefined && (
                        <p className="openfoam-gate-reason" role="status">
                            The parameter catalog for {this.activeTemplateId} is unavailable. This build uses the backend template defaults;
                            open the environment and retry the catalog check to edit its parameters.
                        </p>
                    )}
                    {showGuidedForm
                        ? this.renderGuidedParameterFields(guidInvalid)
                        : this.renderDescriptorParameterFields(descriptorTemplate, templateInvalid)}
                    {this.renderOutputFields(showGuidedForm ? guidInvalid : templateInvalid)}
                    {this.renderTemplateAdvanced(descriptorTemplate)}
                    {validation.length > 0 && (
                        <div id="openfoam-form-findings" tabIndex={-1}>
                            {this.renderFindings(validation, 'Parameter findings')}
                        </div>
                    )}
                    <div className="openfoam-form-footer">
                        {buildReason !== undefined && (
                            <p className="openfoam-gate-reason" id={this.buildGateDomId()} tabIndex={-1} role="status">
                                Build unavailable: {buildReason}
                            </p>
                        )}
                        <Tooltip
                            content={buildReason ?? 'Write the case through the foamForNuclear Python API; the solver is not started.'}
                            position="top"
                        >
                            <button
                                type="button"
                                ref={this.buildCaseButtonRef}
                                className="theia-button primary openfoam-action-button"
                                aria-label="Build case"
                                aria-busy={this.buildBusy}
                                disabled={buildReason !== undefined}
                                onClick={() => void this.buildActiveCase()}
                            >
                                <i
                                    className={`codicon ${this.buildBusy ? 'codicon-sync codicon-spin' : 'codicon-tools'}`}
                                    aria-hidden="true"
                                />
                                <span className="openfoam-action-label">Build case</span>
                            </button>
                        </Tooltip>
                    </div>
                </NukeSection>

                <NukeSection title="Case summary" icon="list-unordered" className="openfoam-section">
                    <dl className="openfoam-summary-grid">
                        {describeCaseSummary(this.form, this.workspaceRoot(), activeTemplate, this.templateValues).rows.map((row) => (
                            <div className="openfoam-summary-row" key={row.label}>
                                <dt>{row.label}</dt>
                                <dd>{row.value}</dd>
                            </div>
                        ))}
                    </dl>
                </NukeSection>

                {this.renderBuiltCaseCard()}
            </div>
        );
    }

    /** Legacy Mesh/Time/Physics groups for the guided slab. */
    protected renderGuidedParameterFields(invalid: ReadonlySet<string>): React.ReactNode {
        return (
            <>
                <fieldset className="openfoam-fieldset">
                    <legend>Mesh</legend>
                    <div className="openfoam-form-grid">
                        {this.renderNumberField('slabHeight', 'Slab height (m)', invalid, 'One-group guided physics stays fixed.')}
                        {this.renderNumberField('axialCells', 'Axial cells', invalid, 'Positive integer block-mesh divisions.')}
                        {this.renderNumberField('crossSectionWidth', 'Cross-section width (m)', invalid)}
                        {this.renderNumberField('crossSectionDepth', 'Cross-section depth (m)', invalid)}
                    </div>
                </fieldset>
                <fieldset className="openfoam-fieldset">
                    <legend>Time</legend>
                    <div className="openfoam-form-grid">
                        {this.renderNumberField('endTime', 'End time (s)', invalid)}
                        {this.renderNumberField('timeStep', 'Time step (s)', invalid, 'The guided default is 1e-9 s.')}
                        {this.renderNumberField('writeInterval', 'Write interval', invalid)}
                    </div>
                </fieldset>
                <fieldset className="openfoam-fieldset">
                    <legend>Physics</legend>
                    <div className="openfoam-form-grid">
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
                </fieldset>
            </>
        );
    }

    /** Descriptor-driven Mesh/Time/Physics/Output groups for a ported template. */
    protected renderDescriptorParameterFields(template: OpenFOAMTemplateCard | undefined, invalid: ReadonlySet<string>): React.ReactNode {
        if (template === undefined) {
            return null;
        }
        return groupTemplateParameters(template.parameters).map((group) => (
            <fieldset className="openfoam-fieldset" key={group.group}>
                <legend>{group.group}</legend>
                <div className="openfoam-form-grid">
                    {group.parameters.map((parameter) => this.renderTemplateParameterField(parameter, invalid))}
                </div>
            </fieldset>
        ));
    }

    /** Render one descriptor-driven control. */
    protected renderTemplateParameterField(parameter: FfnTemplateParameter, invalid: ReadonlySet<string>): React.ReactNode {
        const value = this.templateValues[parameter.key];
        const label = templateParameterLabel(parameter);
        const hint = parameter.description;
        if (parameter.kind === 'boolean') {
            return (
                <NukeFormRow key={parameter.key} label={parameter.label} hint={hint}>
                    <NukeCheckbox
                        checked={value === true}
                        onChange={(checked) => this.updateTemplateValue(parameter.key, checked)}
                        ariaLabel={parameter.label}
                        disabled={this.buildBusy}
                    >
                        {parameter.label}
                    </NukeCheckbox>
                </NukeFormRow>
            );
        }
        if (parameter.kind === 'select') {
            const options = (parameter.options ?? []).map((option) => ({ value: option.value, label: option.label }));
            return (
                <NukeFormRow key={parameter.key} label={parameter.label} hint={hint}>
                    <NukeSelect
                        value={typeof value === 'string' ? value : ''}
                        onChange={(next) => this.updateTemplateValue(parameter.key, next)}
                        options={options}
                        ariaLabel={parameter.label}
                        disabled={this.buildBusy}
                    />
                </NukeFormRow>
            );
        }
        return (
            <NukeFormRow key={parameter.key} label={label} hint={hint}>
                <input
                    className="theia-input openfoam-number-input"
                    type="number"
                    step={parameter.kind === 'integer' ? 1 : (parameter.step ?? 'any')}
                    min={parameter.kind === 'integer' ? (parameter.min ?? 1) : parameter.min}
                    max={parameter.max}
                    value={typeof value === 'string' ? value : String(value ?? '')}
                    aria-label={label}
                    aria-invalid={invalid.has(parameter.key) ? true : undefined}
                    aria-describedby={invalid.has(parameter.key) ? 'openfoam-form-findings' : undefined}
                    onChange={(event) => this.updateTemplateValue(parameter.key, event.target.value)}
                    disabled={this.buildBusy}
                />
            </NukeFormRow>
        );
    }

    /** Project name and output directory shared by every template. */
    protected renderOutputFields(invalid: ReadonlySet<string>): React.ReactNode {
        return (
            <fieldset className="openfoam-fieldset">
                <legend>Output</legend>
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
                </div>
            </fieldset>
        );
    }

    /** Read-only solver/template details for the active case. */
    protected renderTemplateAdvanced(template: OpenFOAMTemplateCard | undefined): React.ReactNode {
        return (
            <details className="openfoam-details openfoam-advanced">
                <summary>Advanced</summary>
                <div className="openfoam-details-body">
                    <dl className="openfoam-env-grid">
                        <div className="openfoam-env-item">
                            <dt>Solver</dt>
                            <dd>{template?.solver ?? this.legacyState.solver}</dd>
                        </div>
                        <div className="openfoam-env-item">
                            <dt>Template</dt>
                            <dd>{template?.id ?? this.activeTemplateId}</dd>
                        </div>
                        {this.isGuidedTemplate() && (
                            <div className="openfoam-env-item">
                                <dt>Cross-section</dt>
                                <dd>{guidedCaseParameters(this.form).crossSection?.join(' m × ') + ' m'}</dd>
                            </div>
                        )}
                        {template?.reference !== undefined && (
                            <div className="openfoam-env-item">
                                <dt>Reference</dt>
                                <dd>{template.reference}</dd>
                            </div>
                        )}
                    </dl>
                    <p className="openfoam-hint">
                        {template?.parameterSummary ??
                            `Boundary conditions stay template-fixed: ${this.legacyState.boundaryConditions
                                .map((entry) => `${entry.patch} (${entry.kind})`)
                                .join(', ')}.`}
                    </p>
                </div>
            </details>
        );
    }

    /** Reference cards stay visible with no fake Build action. */
    protected renderReferenceCard(card: OpenFOAMTemplateCard): React.ReactNode {
        return (
            <div className="openfoam-reference-card" key={card.id}>
                <div className="openfoam-reference-card-head">
                    <span className="openfoam-reference-name">{card.name}</span>
                    <div className="openfoam-template-badges">
                        <NukeBadge>{templateKindLabel(card.kind)}</NukeBadge>
                        <Tooltip content={referenceCardReason(card)} position="bottom">
                            <span className="openfoam-reference-badge" tabIndex={0}>
                                <NukeBadge className="openfoam-tone-muted">Reference only</NukeBadge>
                            </span>
                        </Tooltip>
                    </div>
                </div>
                <span className="openfoam-template-id">{card.id}</span>
                <p className="openfoam-hint">{card.description}</p>
                <div className="openfoam-reference-meta">
                    <span>
                        Solver <strong>{card.solver}</strong>
                    </span>
                    {card.reference !== undefined && <span>{card.reference}</span>}
                </div>
            </div>
        );
    }

    protected renderBuiltCaseCard(): React.ReactNode {
        const projectFile = this.projectFile();
        const caseDirectory = this.caseDirectory();
        if (projectFile === undefined && caseDirectory === undefined) {
            return null;
        }
        const fileCount = this.builtFileCount();
        const builtTemplateId = this.builtTemplateId ?? this.stateManager.templateState?.templateId;
        return (
            <NukeSection title="Built case" icon="folder-opened" className="openfoam-section">
                <dl className="openfoam-summary-grid">
                    {projectFile !== undefined && (
                        <div className="openfoam-summary-row">
                            <dt>Project file</dt>
                            <dd className="openfoam-path-value" aria-label={projectFile}>
                                {artifactDisplay(projectFile).name}
                            </dd>
                        </div>
                    )}
                    {caseDirectory !== undefined && (
                        <div className="openfoam-summary-row">
                            <dt>Case directory</dt>
                            <dd className="openfoam-path-value" aria-label={caseDirectory}>
                                {artifactDisplay(caseDirectory).name}
                            </dd>
                        </div>
                    )}
                    <div className="openfoam-summary-row">
                        <dt>Template</dt>
                        <dd>
                            {builtTemplateId}
                            {this.templateCard(builtTemplateId)?.name !== undefined ? ` · ${this.templateCard(builtTemplateId)?.name}` : ''}
                        </dd>
                    </div>
                    {!this.activeTemplateBuilt() && (
                        <div className="openfoam-summary-row">
                            <dt>Selected template</dt>
                            <dd>{this.activeTemplateId} · build to update this case</dd>
                        </div>
                    )}
                    <div className="openfoam-summary-row">
                        <dt>File count</dt>
                        <dd>{fileCount === undefined ? 'Recorded by the backend build' : String(fileCount)}</dd>
                    </div>
                </dl>
                <div className="openfoam-action-row">
                    {projectFile !== undefined && (
                        <Tooltip content="Open the project file through the OpenFOAM Studio handler." position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary openfoam-action-button"
                                aria-label="Open project"
                                onClick={() => void this.openArtifact(projectFile)}
                            >
                                <i className="codicon codicon-go-to-file" aria-hidden="true" />
                                <span className="openfoam-action-label">Open project</span>
                            </button>
                        </Tooltip>
                    )}
                    {caseDirectory !== undefined && (
                        <Tooltip content="Reveal the generated case directory in the Files explorer." position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary openfoam-action-button"
                                aria-label="Reveal folder"
                                onClick={() => void this.revealCaseDirectory()}
                            >
                                <i className="codicon codicon-folder" aria-hidden="true" />
                                <span className="openfoam-action-label">Reveal folder</span>
                            </button>
                        </Tooltip>
                    )}
                </div>
            </NukeSection>
        );
    }

    /** Read-only materials and nuclear-data summary for the active project. */
    protected renderMaterialsTab(handoffGate: { enabled: boolean; reason?: string }): React.ReactNode {
        const state = this.nuclearState();
        const summary = summarizeNuclearData(state?.nuclearData);
        const projectFile = this.projectFile();
        const sourceCards = nuclearSourceCards(state);
        const provenance = state?.nuclearData.provenance;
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
            <div className="openfoam-tab-stack">
                <NukeSection title="Nuclear-data source" icon="database" className="openfoam-section">
                    <div className="openfoam-section-head">
                        <p className="openfoam-hint">
                            {summary === undefined
                                ? 'Build the guided case to seed nuclear data, or import an OpenMC statepoint into a patched project copy.'
                                : 'Read-only summary of the active project. Import OpenMC data to replace the nuclear-data state and zones.'}
                        </p>
                        {summary !== undefined && fromOpenMc}
                    </div>
                    <div className="openfoam-source-grid" role="group" aria-label="Nuclear-data sources">
                        {sourceCards.map((card) => (
                            <div className={`openfoam-source-card${card.active ? ' is-active' : ''}`} key={card.id}>
                                <div className="openfoam-source-card-head">
                                    <span className="openfoam-source-title">{card.title}</span>
                                    <NukeBadge className={card.active ? 'openfoam-tone-ok' : 'openfoam-tone-muted'}>
                                        {card.active ? 'Active' : 'Inactive'}
                                    </NukeBadge>
                                </div>
                                <p className="openfoam-hint">{card.description}</p>
                                <span className="openfoam-source-detail">{card.detail}</span>
                            </div>
                        ))}
                    </div>
                </NukeSection>

                {summary === undefined ? (
                    <NukeEmptyState
                        icon="database"
                        title="No active nuclear data yet"
                        message="Build a case or import OpenMC nuclear data, then review the zones here."
                        hint={
                            projectFile === undefined
                                ? 'Build the guided case first; the handoff writes a patched project copy.'
                                : undefined
                        }
                    >
                        <Tooltip content="Build the guided case to seed one nuclear-data zone." position="top">
                            <button
                                type="button"
                                className="theia-button secondary openfoam-action-button"
                                aria-label="Build case"
                                onClick={() => this.showTab('case')}
                            >
                                <i className="codicon codicon-tools" aria-hidden="true" />
                                Build case
                            </button>
                        </Tooltip>
                        {fromOpenMc}
                    </NukeEmptyState>
                ) : (
                    <NukeSection title="Materials & zone data" icon="symbol-structure" className="openfoam-section">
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
                            <p className="openfoam-hint">The active state has no nuclear-data zones.</p>
                        )}
                        {provenance !== undefined && (
                            <details className="openfoam-details">
                                <summary>View provenance</summary>
                                <dl className="openfoam-summary-grid">
                                    {provenanceRows(provenance).map((row) => (
                                        <div className="openfoam-summary-row" key={row.label}>
                                            <dt>{row.label}</dt>
                                            <dd className="openfoam-path-value">{row.value}</dd>
                                        </div>
                                    ))}
                                </dl>
                            </details>
                        )}
                    </NukeSection>
                )}
            </div>
        );
    }

    /** The single lead action for the Run tab. */
    protected renderRunNextStep(step: ReturnType<typeof describeRunNextStep>): React.ReactNode {
        return (
            <div className={`openfoam-run-next-step openfoam-run-next-${step.id}`} role="note" aria-label="Run next step">
                <div className="openfoam-run-next-copy">
                    <div className="openfoam-run-next-head">
                        <NukeBadge className={`openfoam-tone-${step.tone}`}>{step.title}</NukeBadge>
                    </div>
                    <p className="openfoam-hint">{step.message}</p>
                </div>
                <Tooltip content={step.disabledReason ?? step.message} position="left">
                    <button
                        type="button"
                        className="theia-button primary openfoam-action-button"
                        aria-label={step.actionLabel}
                        disabled={step.disabledReason !== undefined}
                        onClick={() => this.handleRunNextStep(step.action)}
                    >
                        <i className={`codicon codicon-${this.runNextStepIcon(step.action)}`} aria-hidden="true" />
                        <span className="openfoam-action-label">{step.actionLabel}</span>
                    </button>
                </Tooltip>
            </div>
        );
    }

    /** Route the Run next-step action onto the existing handlers. */
    protected handleRunNextStep(action: RunNextStepAction): void {
        switch (action) {
            case 'review-environment':
                this.openEnvironmentSetup(true);
                break;
            case 'build':
                this.showTab('case');
                window.requestAnimationFrame(() => window.requestAnimationFrame(() => this.focusBuildCase()));
                break;
            case 'run':
                void this.runGuidedCase();
                break;
            case 'cancel':
                void this.cancelRun();
                break;
        }
    }

    /** Codicon for one next-step action. */
    protected runNextStepIcon(action: RunNextStepAction): string {
        switch (action) {
            case 'review-environment':
                return 'pulse';
            case 'build':
                return 'tools';
            case 'run':
                return 'play';
            case 'cancel':
            default:
                return 'stop';
        }
    }

    /** Run readiness, the run control, the live-log shell, and run history. */
    protected renderRunTab(disabledReason: string | undefined): React.ReactNode {
        const step = describeRunNextStep({
            environment: this.activeEnvironment,
            solver: this.activeSolver,
            ...(this.projectFile() === undefined ? {} : { projectFile: this.projectFile() }),
            ...(this.builtTemplateId === undefined ? {} : { builtTemplateId: this.builtTemplateId }),
            activeTemplateId: this.activeTemplateId,
            running: this.runBusy || this.streamActive,
            cancellable: this.streamJobId !== undefined,
            ...(this.streamCancelling ? { cancelling: true } : {}),
            ...(disabledReason === undefined ? {} : { runGateReason: disabledReason })
        });
        const readinessGateReason = step.id === 'ready' ? disabledReason : undefined;
        const items = describeRunReadiness({
            environment: this.activeEnvironment,
            projectFile: this.activeTemplateBuilt() ? this.projectFile() : undefined,
            caseDirectory: this.activeTemplateBuilt() ? this.caseDirectory() : undefined,
            run: this.runResult
        });
        const selected = this.selectedRunEntry();
        const review = this.guidedRunReview();
        return (
            <div className="openfoam-tab-stack">
                <NukeSection title="Next step" icon="debug-start" className="openfoam-section">
                    {this.renderRunNextStep(step)}
                </NukeSection>
                {this.renderAiRunPlan()}
                {review !== undefined && (
                    <OpenFOAMRunReview
                        review={review}
                        onAction={(action) => this.handleRunReviewAction(action)}
                        {...(this.askAi.canAskNukeAi() ? { onAskFinding: (finding) => void this.askAboutReview(review, finding) } : {})}
                        {...(this.askAi.canAskNukeAi() ? { onAskReview: () => void this.askAboutReview(review) } : {})}
                    />
                )}
                <NukeSection title="Run readiness" icon="checklist" className="openfoam-section">
                    <ul className="openfoam-readiness-list is-stacked">
                        {items.map((item) => (
                            <li className={`openfoam-readiness-item openfoam-tone-${item.tone}`} key={item.id}>
                                <i className={`codicon codicon-${this.readinessIcon(item.tone)}`} aria-hidden="true" />
                                <span className="openfoam-readiness-label">{item.label}</span>
                                <span className="openfoam-readiness-detail">{item.detail}</span>
                                {(item.id === 'environment' || item.id === 'project' || item.id === 'case-directory') && (
                                    <button
                                        type="button"
                                        className="openfoam-link-button"
                                        onClick={() => (item.id === 'environment' ? this.openEnvironmentSetup(true) : this.showTab('case'))}
                                    >
                                        {item.id === 'environment' ? 'Review environment' : 'Go to Case'}
                                    </button>
                                )}
                            </li>
                        ))}
                        <li
                            className={`openfoam-readiness-item openfoam-tone-${this.runResult?.success ? 'ok' : this.environment?.ready ? 'warning' : 'muted'}`}
                        >
                            <i
                                className={`codicon codicon-${this.readinessIcon(
                                    this.runResult?.success ? 'ok' : this.environment?.ready ? 'warning' : 'muted'
                                )}`}
                                aria-hidden="true"
                            />
                            <span className="openfoam-readiness-label">Preprocessing</span>
                            <span className="openfoam-readiness-detail">
                                {this.runResult?.success
                                    ? 'Completed in the latest run'
                                    : this.environment?.ready
                                      ? 'Runs before the solver starts'
                                      : 'Waiting for the toolchain'}
                            </span>
                        </li>
                    </ul>
                    <div className="openfoam-run-actions">
                        {readinessGateReason !== undefined && (
                            <p className="openfoam-gate-reason" role="status">
                                Run unavailable: {readinessGateReason}
                            </p>
                        )}
                        <Tooltip
                            content={disabledReason ?? `Run preprocessing and ${this.activeSolver} on the active project.`}
                            position="top"
                        >
                            <button
                                type="button"
                                className="theia-button primary openfoam-action-button"
                                aria-label="Run case"
                                aria-busy={this.runBusy}
                                disabled={disabledReason !== undefined}
                                onClick={() => void this.runGuidedCase()}
                            >
                                <i
                                    className={`codicon ${this.runBusy ? 'codicon-sync codicon-spin' : 'codicon-play'}`}
                                    aria-hidden="true"
                                />
                                <span className="openfoam-action-label">Run case</span>
                            </button>
                        </Tooltip>
                        {this.commands.getCommand('nuke.openfoam.openRunMonitor') !== undefined && (
                            <button
                                type="button"
                                className="theia-button secondary"
                                onClick={() =>
                                    void this.commands.executeCommand('nuke.openfoam.openRunMonitor', this.selectedSavedRun()?.id)
                                }
                            >
                                Open run monitor
                            </button>
                        )}
                    </div>
                </NukeSection>

                <NukeSection title="Solver log" icon="output" className="openfoam-section">
                    <div className="openfoam-run-progress" role="group" aria-label="Run progress">
                        <span className={`openfoam-phase${this.runBusy && this.streamSnapshot.phase !== 'running' ? ' is-active' : ''}`}>
                            Prepare
                        </span>
                        <span className={`openfoam-phase${this.runBusy && this.streamSnapshot.phase === 'running' ? ' is-active' : ''}`}>
                            Solve
                        </span>
                        <span className={`openfoam-phase${this.streamSnapshot.phase === 'done' ? ' is-active' : ''}`}>Collect</span>
                        <span className="openfoam-run-elapsed">{this.runBusy ? `Elapsed ${this.runElapsed()}` : 'Idle'}</span>
                    </div>
                    {this.streamActive ? (
                        <>
                            <div className="openfoam-stream-status" role="status">
                                {this.streamPollFailures === 0 ? (
                                    <div className="openfoam-stream-metrics">
                                        <span>
                                            <span className="openfoam-stream-label">Phase</span>
                                            {this.streamSnapshot.phase ?? 'starting'}
                                        </span>
                                        {this.streamSnapshot.time !== undefined && (
                                            <span>
                                                <span className="openfoam-stream-label">Time</span>
                                                {this.streamSnapshot.time}
                                            </span>
                                        )}
                                        {this.streamSnapshot.dt !== undefined && (
                                            <span>
                                                <span className="openfoam-stream-label">dt</span>
                                                {this.streamSnapshot.dt}
                                            </span>
                                        )}
                                        {this.streamSnapshot.keff !== undefined && (
                                            <span>
                                                <span className="openfoam-stream-label">k-eff</span>
                                                {formatKeff(this.streamSnapshot.keff)}
                                            </span>
                                        )}
                                        {this.streamSnapshot.power !== undefined && (
                                            <span>
                                                <span className="openfoam-stream-label">Power</span>
                                                {formatPower(this.streamSnapshot.power)}
                                            </span>
                                        )}
                                    </div>
                                ) : (
                                    <p className="openfoam-hint">
                                        Live progress paused while reconnecting; the log below is the last captured output.
                                    </p>
                                )}
                                <Tooltip
                                    content={
                                        this.streamCancelling
                                            ? 'Waiting for the solver process to stop.'
                                            : `Stop the running ${this.activeSolver} process group.`
                                    }
                                    position="left"
                                >
                                    <button
                                        type="button"
                                        className="theia-button secondary openfoam-action-button"
                                        aria-label="Cancel"
                                        aria-busy={this.streamCancelling}
                                        disabled={this.streamCancelling}
                                        onClick={() => void this.cancelRun()}
                                    >
                                        <i className="codicon codicon-stop" aria-hidden="true" />
                                        <span className="openfoam-action-label">Cancel</span>
                                    </button>
                                </Tooltip>
                            </div>
                            {this.streamPollFailures > 0 && (
                                <p className="openfoam-gate-reason" role="status">
                                    Live progress is temporarily unavailable; retrying.
                                </p>
                            )}
                            <pre className="openfoam-log" tabIndex={0} aria-label="Live solver log" data-openfoam-live-log>
                                {streamLogText(this.streamSnapshot) || 'Waiting for solver output…'}
                            </pre>
                            {streamResiduals(this.streamSnapshot).length > 0 && (
                                <ul className="openfoam-live-residuals" aria-label="Latest streamed residuals">
                                    {streamResiduals(this.streamSnapshot)
                                        .slice(-3)
                                        .map((residual) => (
                                            <li key={residual.label}>
                                                <span>{residual.label}</span>
                                                <code>{residual.value.toExponential(2)}</code>
                                            </li>
                                        ))}
                                </ul>
                            )}
                        </>
                    ) : this.runBusy ? (
                        <p className="openfoam-hint" role="status">
                            <i className="codicon codicon-sync codicon-spin" aria-hidden="true" /> Running {this.activeSolver} with the
                            blocking bridge; live progress is unavailable.
                        </p>
                    ) : selected !== undefined ? (
                        <>
                            <p className="openfoam-hint">
                                {selected.status === 'succeeded'
                                    ? this.solverCompletionMessage(selected.keff)
                                    : selected.status === 'failed'
                                      ? (selected.error ?? 'The run did not complete.')
                                      : selected.status === 'cancelled'
                                        ? 'The run was cancelled.'
                                        : 'Run in progress.'}
                            </p>
                            {selected.logTail.trim().length > 0 ? (
                                <pre className="openfoam-log" tabIndex={0} aria-label="Solver log tail">
                                    {selected.logTail}
                                </pre>
                            ) : (
                                <p className="openfoam-hint">No solver log output was captured for this run.</p>
                            )}
                        </>
                    ) : (
                        <p className="openfoam-hint">No solver log in this session yet.</p>
                    )}
                </NukeSection>

                <NukeSection title="Run history" icon="history" className="openfoam-section">
                    <p className="openfoam-hint">
                        Select a row to inspect its captured log. Find earlier sessions under Attempt in Results.
                    </p>
                    {this.runHistory.length === 0 ? (
                        <p className="openfoam-hint">No runs in this session.</p>
                    ) : (
                        <div className="openfoam-table-scroll" tabIndex={0} aria-label="Session run history">
                            <table className="openfoam-table">
                                <caption className="openfoam-table-caption">Runs started in this session, newest first</caption>
                                <thead>
                                    <tr>
                                        <th scope="col">Run</th>
                                        <th scope="col">Status</th>
                                        <th scope="col">k-eff</th>
                                        <th scope="col">Power</th>
                                        <th scope="col">Started</th>
                                        <th scope="col">Duration</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {this.runHistory.map((entry, index) => (
                                        <tr key={entry.id} className={entry.id === this.selectedRunId ? 'is-selected' : ''}>
                                            <th scope="row">
                                                <button
                                                    type="button"
                                                    className="openfoam-link-button"
                                                    aria-pressed={entry.id === this.selectedRunId}
                                                    onClick={() => {
                                                        this.selectedRunId = entry.id;
                                                        this.refresh();
                                                    }}
                                                >
                                                    {runHistoryLabel(index, entry)}
                                                </button>
                                            </th>
                                            <td>
                                                <NukeBadge
                                                    className={`openfoam-tone-${entry.status === 'succeeded' ? 'ok' : entry.status === 'failed' ? 'error' : 'warning'}`}
                                                >
                                                    {entry.status}
                                                </NukeBadge>
                                            </td>
                                            <td>{formatKeff(entry.keff)}</td>
                                            <td>{formatPower(entry.power)}</td>
                                            <td>{entry.startedAt.replace('T', ' ').slice(0, 19)}</td>
                                            <td>{formatRunDuration(entry)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                    {this.runResult?.findings !== undefined && this.renderFindings(this.runResult.findings, 'Run findings')}
                </NukeSection>
            </div>
        );
    }

    private async compareReferenceInputs(projectFile: string, runId: string, referenceId: string): Promise<void> {
        const key = JSON.stringify([projectFile, runId, referenceId]);
        this.inputComparison = { key };
        this.refresh();
        try {
            const result = await this.frontendService.compareRunInputs({ projectFile, runId, referenceId });
            if (this.inputComparison?.key === key) {
                this.inputComparison = { key, result };
            }
        } catch (error) {
            if (this.inputComparison?.key === key) {
                this.inputComparison = {
                    key,
                    result: {
                        success: false,
                        changes: [],
                        findings: [{ code: 'openfoam.input-comparison', severity: 'error', message: this.errorMessage(error) }]
                    }
                };
            }
        }
        this.refresh();
    }

    protected renderResultsAttemptHeader(saved: SavedFfnRun | undefined, running: boolean): React.ReactNode {
        if (this.savedRuns.length === 0 && this.savedRunFindings.length === 0) {
            return null;
        }
        const logFile = saved?.result?.logFile;
        const pinned = this.pinnedReferenceRun();
        const pinnedHere = saved !== undefined && pinned?.id === saved.id;
        const coverage = runFieldCoverage(saved?.id === this.fieldRunId ? this.fieldInventory : undefined);
        const coverageKnown = saved !== undefined && saved.id === this.fieldRunId && this.fieldInventory !== undefined;
        const origin = saved === undefined ? undefined : runOrigin(saved);
        const busy = running || this.summarizeBusy || this.fieldExportBusy || this.fieldComparisonBusy || this.runDisplayBusy;
        const matches = filterSavedRuns(this.savedRuns, this.attemptFilter, this.attemptFilters);
        const solvers = [
            ...new Set(this.savedRuns.flatMap(({ solver, templateId }) => (solver || templateId ? [solver ?? templateId!] : [])))
        ].sort();
        const project = this.projectFile();
        const comparisonKey = JSON.stringify([project, saved?.id, pinned?.id]);
        const inputComparison = this.inputComparison?.key === comparisonKey ? this.inputComparison : undefined;
        const optionRuns = saved !== undefined && !matches.some(({ id }) => id === saved.id) ? [saved, ...matches] : matches;
        return (
            <NukeSection title="Saved attempt" icon="history" className="openfoam-section openfoam-results-attempt">
                {(this.comparisonView || this.resultsPreferences()?.comparison) && (
                    <div className="openfoam-action-row">
                        {this.comparisonView && (
                            <button
                                type="button"
                                className="theia-button secondary"
                                disabled={this.runDisplayBusy || this.fieldComparisonBusy}
                                onClick={() => void this.saveComparisonView()}
                            >
                                Save comparison view
                            </button>
                        )}
                        {this.resultsPreferences()?.comparison && (
                            <button
                                type="button"
                                className="theia-button secondary"
                                disabled={this.runDisplayBusy || this.fieldComparisonBusy}
                                onClick={() => void this.reopenComparisonView()}
                            >
                                Reopen saved comparison
                            </button>
                        )}
                    </div>
                )}

                {this.savedRuns.length > 1 && (
                    <details className="openfoam-details">
                        <summary>Find saved attempts</summary>
                        <div className="openfoam-form-grid">
                            <NukeFormRow label="Search">
                                <NukeSearchInput
                                    value={this.attemptFilter}
                                    onChange={(value) => {
                                        this.attemptFilter = value;
                                        this.refresh();
                                    }}
                                    placeholder="Name, note, or host"
                                    ariaLabel="Search saved attempts"
                                    disabled={busy}
                                />
                            </NukeFormRow>
                            <NukeFormRow label="Outcome">
                                <NukeSelect
                                    ariaLabel="Attempt outcome"
                                    value={this.attemptFilters.status ?? ''}
                                    options={[
                                        { value: '', label: 'Any outcome' },
                                        ...['succeeded', 'failed', 'cancelled', 'interrupted', 'running'].map((value) => ({
                                            value,
                                            label: value
                                        }))
                                    ]}
                                    disabled={busy}
                                    onChange={(value) => {
                                        this.attemptFilters.status = (value || undefined) as AttemptFilters['status'];
                                        this.refresh();
                                    }}
                                />
                            </NukeFormRow>
                            <NukeFormRow label="Solver">
                                <NukeSelect
                                    ariaLabel="Attempt solver"
                                    value={this.attemptFilters.solver ?? ''}
                                    options={[{ value: '', label: 'Any solver' }, ...solvers.map((value) => ({ value, label: value }))]}
                                    disabled={busy}
                                    onChange={(value) => {
                                        this.attemptFilters.solver = value || undefined;
                                        this.refresh();
                                    }}
                                />
                            </NukeFormRow>
                            <NukeFormRow label="Origin">
                                <NukeSelect
                                    ariaLabel="Attempt origin"
                                    value={this.attemptFilters.origin ?? ''}
                                    options={[
                                        { value: '', label: 'Any origin' },
                                        { value: 'local', label: 'Local' },
                                        { value: 'remote', label: 'Remote' }
                                    ]}
                                    disabled={busy}
                                    onChange={(value) => {
                                        this.attemptFilters.origin = value === 'local' || value === 'remote' ? value : undefined;
                                        this.refresh();
                                    }}
                                />
                            </NukeFormRow>
                        </div>
                        <p className="openfoam-hint" role="status">
                            {matches.length} of {this.savedRuns.length} saved attempts match.
                        </p>
                    </details>
                )}
                {this.savedRuns.length > 0 && (
                    <NukeFormRow label="Attempt">
                        <NukeSelect
                            value={saved?.id ?? ''}
                            onChange={(id) => {
                                this.clearPlacement();
                                this.runNotesDraft = undefined;
                                this.selectedSavedRunId = id;
                                this.summaryResult = undefined;
                                this.resultsView = this.hasSavedFields(this.savedRuns.find((run) => run.id === id))
                                    ? this.resultsView
                                    : 'overview';
                                void this.loadSavedFields();
                                this.refresh();
                            }}
                            ariaLabel="Saved attempt"
                            disabled={busy}
                            options={[
                                { value: '', label: 'Current case' },
                                ...optionRuns.map((run) => ({
                                    value: run.id,
                                    label: savedRunLabel(run) + (pinned?.id === run.id ? ' · Reference' : '')
                                }))
                            ]}
                        />
                    </NukeFormRow>
                )}
                {this.savedRuns.length > 0 && matches.length === 0 && (
                    <p className="openfoam-hint" role="status">
                        No other choices match the current filters.
                    </p>
                )}
                {saved !== undefined && (
                    <>
                        <p className={`openfoam-result-title ${saved.status === 'succeeded' ? '' : 'is-error'}`} role="status">
                            <NukeBadge
                                className={
                                    saved.status === 'succeeded'
                                        ? 'openfoam-tone-ok'
                                        : saved.status === 'running'
                                          ? 'openfoam-tone-muted'
                                          : 'openfoam-tone-warning'
                                }
                            >
                                {saved.status}
                            </NukeBadge>{' '}
                            {saved.solver ?? saved.templateId ?? 'Saved run'}
                            {origin && <> · {origin.label}</>}
                            {saved.processes !== undefined && saved.processes > 1 && <> · {saved.processes} MPI ranks</>}
                        </p>
                        <p className="openfoam-hint">
                            {!coverageKnown
                                ? 'Reading written fields…'
                                : coverage.writes > 0
                                  ? `${coverage.writes} written times across ${coverage.regions} regions · ${coverage.fields} fields`
                                  : 'No locally available written fields.'}
                            {coverageKnown && coverage.firstWrite !== undefined && coverage.lastWrite !== undefined && (
                                <>
                                    {' '}
                                    · {coverage.firstWrite}–{coverage.lastWrite} {coverage.timeUnit}
                                </>
                            )}
                        </p>
                    </>
                )}
                <div className="openfoam-action-row">
                    {saved !== undefined && (
                        <button
                            className="theia-button secondary"
                            type="button"
                            disabled={busy}
                            onClick={() => void this.renameAttempt(saved)}
                        >
                            <i className="codicon codicon-edit" aria-hidden="true" /> Rename
                        </button>
                    )}
                    {saved !== undefined && runCanPin(saved) && (
                        <button
                            className="theia-button secondary"
                            type="button"
                            disabled={busy}
                            aria-pressed={pinnedHere}
                            onClick={() => void this.togglePinnedReference(saved)}
                        >
                            <i className={`codicon codicon-${pinnedHere ? 'pinned' : 'pin'}`} aria-hidden="true" />
                            {pinnedHere ? 'Unpin reference' : 'Pin as reference'}
                        </button>
                    )}
                    {saved !== undefined && (
                        <button className="theia-button secondary" type="button" onClick={() => void this.openArtifact(saved.snapshotFile)}>
                            Open input snapshot
                        </button>
                    )}
                    {saved?.caseDirectory !== undefined && (
                        <button
                            className="theia-button secondary"
                            type="button"
                            onClick={() => void this.revealCaseDirectory(saved.caseDirectory!)}
                        >
                            Reveal run case
                        </button>
                    )}
                    {project && saved && pinned && !pinnedHere && (
                        <button
                            className="theia-button secondary"
                            type="button"
                            disabled={!!inputComparison && !inputComparison.result}
                            onClick={() => void this.compareReferenceInputs(project, saved.id, pinned.id)}
                        >
                            Compare inputs with reference
                        </button>
                    )}
                    {saved && saved.id !== 'external' && this.askAiActions.some(({ id }) => id === 'nuke.openfoam.diagnoseRun') && (
                        <button className="theia-button secondary" type="button" onClick={() => void this.askAboutResults(saved.id)}>
                            Diagnose this attempt
                        </button>
                    )}
                    {logFile !== undefined && (
                        <button className="theia-button secondary" type="button" onClick={() => void this.openArtifact(logFile)}>
                            Open solver log
                        </button>
                    )}
                    {this.commands.getCommand('nuke.openfoam.openRunMonitor') !== undefined && (
                        <button
                            className="theia-button secondary"
                            type="button"
                            onClick={() => void this.commands.executeCommand('nuke.openfoam.openRunMonitor', saved?.id)}
                        >
                            Open run monitor
                        </button>
                    )}
                    {this.commands.getCommand('nuke.openfoam.openResultsOutline') !== undefined && (
                        <button
                            className="theia-button secondary"
                            type="button"
                            onClick={() => void this.commands.executeCommand('nuke.openfoam.openResultsOutline', saved?.id)}
                        >
                            Results outline
                        </button>
                    )}
                </div>
                {pinned !== undefined && saved !== undefined && pinned.id !== saved.id && (
                    <p className="openfoam-hint">Pinned reference · {savedRunLabel(pinned)}</p>
                )}
                {pinnedHere && <p className="openfoam-hint">This attempt is the project reference. Comparisons default to it.</p>}
                {this.pinnedReferenceId() !== undefined && pinned === undefined && (
                    <p className="openfoam-hint" role="status">
                        The pinned reference {this.pinnedReferenceId()} is not in this project's saved attempts. Choose another attempt or
                        pin this one.
                    </p>
                )}
                {inputComparison && !inputComparison.result && (
                    <p className="openfoam-hint" role="status">
                        Reading input snapshots…
                    </p>
                )}
                {inputComparison?.result && (
                    <div role="region" aria-label="Changes from pinned reference" className="openfoam-note-card">
                        {this.renderFindings(inputComparison.result.findings, 'Input snapshot findings')}
                        {inputComparison.result.success &&
                            (inputComparison.result.changes.length === 0 ? (
                                <p className="openfoam-hint">The tracked settings match the pinned reference.</p>
                            ) : (
                                <div className="openfoam-table-scroll">
                                    <table className="openfoam-table">
                                        <caption>Changes from pinned reference</caption>
                                        <thead>
                                            <tr>
                                                <th>Setting</th>
                                                <th>Reference</th>
                                                <th>Selected attempt</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {inputComparison.result.changes.map(({ path, reference, current }, index) => (
                                                <tr key={index}>
                                                    <th scope="row">{path}</th>
                                                    <td>{reference}</td>
                                                    <td>{current}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            ))}
                        {inputComparison.result.truncated && <p className="openfoam-hint">Showing the first 60 changes.</p>}
                    </div>
                )}
                {this.renderFindings(this.savedRunFindings, 'Saved run findings')}
            </NukeSection>
        );
    }

    protected renderResultsViewTabs(saved: SavedFfnRun | undefined): React.ReactNode {
        const active = this.activeResultsView(saved);
        return (
            <div
                className="openfoam-results-views"
                role="tablist"
                aria-label="Results views"
                onKeyDown={(event) => this.handleResultsViewKeyDown(event)}
            >
                {OPENFOAM_RESULTS_VIEWS.map((view) => {
                    const disabled =
                        (view.id === 'fields' && saved === undefined) || (view.id === 'sampling' && !this.hasSavedFields(saved));
                    return (
                        <button
                            key={view.id}
                            type="button"
                            role="tab"
                            id={this.resultsViewTabDomId(view.id)}
                            aria-selected={active === view.id}
                            aria-controls={this.resultsViewPanelDomId()}
                            tabIndex={active === view.id ? 0 : -1}
                            className={`openfoam-results-view-tab${active === view.id ? ' is-active' : ''}`}
                            disabled={disabled}
                            onClick={() => {
                                this.resultsView = view.id;
                                if (view.id === 'overview') {
                                    void this.loadSelectedRunConservation();
                                }
                                this.refresh();
                            }}
                        >
                            <i className={`codicon codicon-${view.icon}`} aria-hidden="true" /> {view.label}
                        </button>
                    );
                })}
            </div>
        );
    }

    protected renderAttemptNotes(saved: SavedFfnRun): React.ReactNode {
        const notes = this.runNotesDraft?.runId === saved.id ? this.runNotesDraft.value : (saved.notes ?? '');
        const changed = notes !== (saved.notes ?? '');
        const runtime = toOpenFOAMRuntimeEvidence(saved.runtime);
        return (
            <NukeSection key={saved.id} title="Attempt notes" icon="note" className="openfoam-section">
                <details className="openfoam-attempt-notes-disclosure">
                    <summary>{notes.length > 0 ? 'Notes' : 'Add notes'}</summary>
                    <NukeFormRow label="Notes">
                        <textarea
                            className="theia-input openfoam-attempt-notes"
                            aria-label="Attempt notes"
                            rows={2}
                            maxLength={2000}
                            disabled={this.runDisplayBusy}
                            value={notes}
                            onChange={(event) => this.updateRunNotes(saved, event.target.value)}
                        />
                    </NukeFormRow>
                    <div className="openfoam-form-footer">
                        <button
                            type="button"
                            className="theia-button secondary"
                            disabled={this.runDisplayBusy || !changed}
                            onClick={() => void this.saveAttemptNotes(saved)}
                        >
                            Save notes
                        </button>
                        <span className="openfoam-hint">
                            Notes are display metadata. The attempt name, attempt ID, input snapshot, case and solver results stay
                            unchanged.
                        </span>
                    </div>
                </details>
                <dl className="openfoam-summary-grid">
                    <div className="openfoam-summary-row">
                        <dt>Attempt ID</dt>
                        <dd className="openfoam-path-value">{saved.id}</dd>
                    </div>
                    <div className="openfoam-summary-row">
                        <dt>Started</dt>
                        <dd>{new Date(saved.startedAt).toLocaleString()}</dd>
                    </div>
                    {saved.finishedAt !== undefined && (
                        <div className="openfoam-summary-row">
                            <dt>Finished</dt>
                            <dd>{new Date(saved.finishedAt).toLocaleString()}</dd>
                        </div>
                    )}
                    <div className="openfoam-summary-row">
                        <dt>Runtime</dt>
                        <dd>
                            {runtime.available
                                ? `${runtime.executionMode ?? 'unknown'} · ${runtime.processes ?? '—'} process(es)`
                                : OPENFOAM_RUNTIME_HISTORY_UNAVAILABLE}
                        </dd>
                    </div>
                    {runtime.available && (
                        <div className="openfoam-summary-row">
                            <dt>Toolchain</dt>
                            <dd>
                                {runtime.toolchainState === 'applied'
                                    ? `${runtime.toolchainProvenance ?? 'applied'}${runtime.toolchainId ? ` · ${runtime.toolchainId}` : ''}`
                                    : (runtime.toolchainState ?? 'unknown')}
                            </dd>
                        </div>
                    )}
                    {runtime.available && (
                        <div className="openfoam-summary-row">
                            <dt>Observed</dt>
                            <dd>
                                {[
                                    runtime.solverDistribution,
                                    runtime.solverVersion,
                                    runtime.pythonVersion ? `Python ${runtime.pythonVersion}` : undefined,
                                    runtime.ffnVersion ? `foamForNuclear ${runtime.ffnVersion}` : undefined
                                ]
                                    .filter((value): value is string => value !== undefined)
                                    .join(' · ') ||
                                    (runtime.unavailable.length > 0 ? `Unavailable: ${runtime.unavailable.join(', ')}` : 'Not reported')}
                            </dd>
                        </div>
                    )}
                    {saved.sweep !== undefined && (
                        <div className="openfoam-summary-row">
                            <dt>Lineage</dt>
                            <dd>Sweep {saved.sweep.sweepId}</dd>
                        </div>
                    )}
                    {saved.restart !== undefined && (
                        <div className="openfoam-summary-row">
                            <dt>Lineage</dt>
                            <dd>
                                Continued from {saved.restart.timeId} s in {saved.restart.runId}
                            </dd>
                        </div>
                    )}
                </dl>
            </NukeSection>
        );
    }

    protected async sendSnapshotToFestim(run: SavedFfnRun, selection: { region: string; timeId: string }): Promise<void> {
        const projectFile = this.projectFile();
        if (!projectFile || this.fieldExportBusy) {
            return;
        }
        const command = 'nuke.festim.importCfdFields';
        if (!this.commands.isEnabled(command)) {
            this.fieldExportFindings = [
                {
                    severity: 'warning',
                    code: 'openfoam.festim-project-required',
                    message: 'Open or create a FESTIM project before sending the snapshot.'
                }
            ];
            this.refresh();
            return;
        }
        this.fieldExportBusy = true;
        this.fieldExportFindings = [];
        this.refresh();
        const revision = this.fieldRequest;
        try {
            const result = await this.frontendService.customCase({
                operation: 'prepareFestim',
                projectFile,
                runId: run.id,
                region: selection.region,
                timeId: selection.timeId
            });
            if (revision !== this.fieldRequest) {
                return;
            }
            this.fieldExportFindings = result.findings;
            if (result.success && result.foamFile) {
                await this.commands.executeCommand(command, {
                    foamFile: result.foamFile,
                    sourceTime: Number(selection.timeId),
                    producer: result.producer
                });
            }
        } catch (error) {
            this.fieldExportFindings = [{ severity: 'error', code: 'openfoam.festim-handoff-failed', message: this.errorMessage(error) }];
        } finally {
            if (revision === this.fieldRequest) {
                this.fieldExportBusy = false;
                this.refresh();
            }
        }
    }

    protected renderSavedRunFields(run: SavedFfnRun | undefined): React.ReactNode {
        if (!this.hasSavedFields(run)) {
            return null;
        }
        const inventory = run.id === this.fieldRunId ? this.fieldInventory : undefined;
        const selection = this.fieldSelection;
        const region = inventory?.regions.find((entry) => entry.id === selection?.region);
        const time = region?.times.find((entry) => entry.id === selection?.timeId);
        const busy = this.fieldExportBusy || this.fieldComparisonBusy;
        const reader = this.customProject ? customReadiness({ action: 'fields', probe: this.fieldProbe, inventory }) : undefined;
        const fieldsBlocked = reader !== undefined && reader.state !== 'ready';
        const pinned = this.pinnedReferenceRun();
        const pinnedHere = pinned?.id === run.id;
        const canSend =
            region?.id === 'default' &&
            Number(time?.id) > 0 &&
            ['U', 'T', 'nut'].every((name) => time?.fields.some((field) => field.name === name)) &&
            this.commands.getCommand('nuke.festim.importCfdFields') !== undefined;
        const canContinue =
            run.templateId === 'custom' &&
            (run.solver === 'chtMultiRegionFoam' ? region?.id === 'fluid' : region?.id === 'default') &&
            !!time &&
            ['U', 'p'].every((name) => time.fields.some((field) => field.name === name));
        const restartReason = canContinue ? this.continuationReason(run) : undefined;
        return (
            <NukeSection title="Saved run fields" icon="layers" className="openfoam-section">
                {reader && (
                    <OpenFOAMReadiness
                        action="fields"
                        readiness={reader}
                        actions={{
                            onChoosePython: () => this.chooseProjectPython(),
                            onCheckAgain: () => this.recheckSavedFields()
                        }}
                    />
                )}
                <p className="openfoam-hint">
                    Choose the exact region, written time and field before opening playback. Visualizer starts at that selection; its own
                    time and region controls stay independent afterwards.
                </p>
                {pinnedHere && <p className="openfoam-hint">This attempt is the project reference.</p>}
                {pinned && !pinnedHere && <p className="openfoam-hint">Project reference · {savedRunLabel(pinned)}</p>}
                {run.restart && (
                    <p className="openfoam-hint">
                        Continued from {run.restart.timeId} s in attempt {run.restart.runId}.
                    </p>
                )}
                {inventory === undefined && (
                    <p className="openfoam-hint" role="status">
                        Reading saved fields…
                    </p>
                )}
                {inventory?.success && inventory.regions.length === 0 && (
                    <p className="openfoam-hint">This run has no supported fields at a written time after initialization.</p>
                )}
                {selection && region && time && inventory && (
                    <div className="openfoam-form-grid">
                        <NukeFormRow label="Region">
                            <NukeSelect
                                ariaLabel="Field region"
                                value={region.id}
                                options={inventory.regions.map((entry) => ({ value: entry.id, label: entry.label }))}
                                disabled={busy}
                                onChange={(id) => this.selectSavedField(id, undefined, selection.name)}
                            />
                        </NukeFormRow>
                        <NukeFormRow label="Time">
                            <NukeSelect
                                ariaLabel="Field time"
                                value={time.id}
                                options={region.times.map((entry) => ({
                                    value: entry.id,
                                    label: entry.id + (run.templateId === 'generic-pwr' ? ' h' : ' s')
                                }))}
                                disabled={busy}
                                onChange={(id) => this.selectSavedField(region.id, id, selection.name)}
                            />
                        </NukeFormRow>
                        <NukeFormRow label="Field">
                            <NukeSelect
                                ariaLabel="Field"
                                value={selection.name}
                                options={time.fields.map((field) => ({
                                    value: field.name,
                                    label:
                                        field.label === field.name
                                            ? field.name + ' (' + field.unit + ')'
                                            : field.label + ' (' + field.name + ', ' + field.unit + ')'
                                }))}
                                disabled={busy}
                                onChange={(name) => this.selectSavedField(region.id, time.id, name)}
                            />
                        </NukeFormRow>
                    </div>
                )}
                {inventory !== undefined && (
                    <div className="openfoam-form-footer">
                        <button
                            type="button"
                            className="theia-button secondary"
                            disabled={busy}
                            onClick={() => void this.loadSavedFields(true)}
                        >
                            Refresh fields
                        </button>
                        {fieldsBlocked && (
                            <button type="button" className="theia-button secondary" onClick={() => void this.editProjectRuntime()}>
                                Project runtime
                            </button>
                        )}
                        {canSend && selection && run.status === 'succeeded' && (
                            <button
                                type="button"
                                className="theia-button secondary"
                                disabled={busy}
                                onClick={() => void this.sendSnapshotToFestim(run, selection)}
                            >
                                Send to FESTIM
                            </button>
                        )}
                        {canContinue && time && (
                            <button
                                type="button"
                                className="theia-button secondary"
                                disabled={busy || !!restartReason}
                                onClick={() => void this.continueCustomRun(run.id, time.id)}
                            >
                                Continue from this time
                            </button>
                        )}
                        {region && time && run.templateId !== 'external' && (
                            <button
                                type="button"
                                className="theia-button primary"
                                disabled={busy || fieldsBlocked}
                                onClick={() => void this.openSavedRunViewer(run)}
                            >
                                Open run in Visualizer
                            </button>
                        )}
                        {region && time && run.templateId !== 'external' && this.askAi.canAskNukeAi() && (
                            <button
                                type="button"
                                className="theia-button secondary"
                                disabled={busy || fieldsBlocked}
                                onClick={() => void this.askAboutView(run)}
                            >
                                Prepare view with NukeAI
                            </button>
                        )}
                        {region && time && run.templateId !== 'external' && this.comparisonCandidates(run).length > 0 && (
                            <button
                                type="button"
                                className="theia-button secondary"
                                disabled={busy || fieldsBlocked}
                                aria-busy={this.fieldComparisonBusy}
                                onClick={() => void this.compareSavedRun(run)}
                            >
                                Compare with saved attempt
                            </button>
                        )}
                        {region && time && (
                            <button
                                type="button"
                                className={`theia-button ${run.templateId === 'external' ? 'primary' : 'secondary'}`}
                                disabled={busy || fieldsBlocked}
                                aria-busy={busy}
                                onClick={() => void this.openSavedField(run)}
                            >
                                {this.fieldExportBusy ? 'Preparing field…' : 'Open in viewer'}
                            </button>
                        )}
                    </div>
                )}
                {hasStoppedCustomCase(run) && (
                    <div className="openfoam-action-row">
                        <button
                            type="button"
                            className="theia-button secondary"
                            disabled={this.recovery?.busy && this.recovery.runId === run.id}
                            onClick={() => void this.findLatestCheckpoint(run)}
                        >
                            Find latest complete checkpoint
                        </button>
                        {this.recovery?.runId === run.id && this.recovery.timeId && (
                            <button
                                type="button"
                                className="theia-button secondary"
                                disabled={!!this.continuationReason(run)}
                                onClick={() => void this.continueCustomRun(run.id, this.recovery!.timeId!)}
                            >
                                Review continuation from {this.recovery.timeId} s
                            </button>
                        )}
                        {this.recovery?.runId === run.id && this.recovery.detail && <p role="status">{this.recovery.detail}</p>}
                    </div>
                )}
                {restartReason && <p className="openfoam-hint">{restartReason}</p>}
                {this.renderFindings(inventory?.findings ?? [], 'Field inventory findings')}
                {this.renderFindings(this.fieldExportFindings, 'Field export findings')}
            </NukeSection>
        );
    }

    protected renderResultsTab(disabledReason: string | undefined): React.ReactNode {
        const summary = this.resultsSummary();
        const saved = this.selectedSavedRun();
        const projectFile = this.projectFile();
        const caseDirectory = this.summaryCaseDirectory();
        const fromRun = saved === undefined && this.summaryResult === undefined && (this.runResult !== undefined || this.streamActive);
        const residuals = formatResidualRows(summary?.residuals);
        const bars = residualBars(summary?.residuals);
        const running = this.runBusy || this.streamActive;
        const activeView = this.activeResultsView(saved);
        const emptyState = describeResultsEmptyState({
            ...(this.projectFile() === undefined ? {} : { projectFile: this.projectFile() }),
            ...(this.builtTemplateId === undefined ? {} : { builtTemplateId: this.builtTemplateId }),
            activeTemplateId: this.activeTemplateId,
            ...(caseDirectory === undefined ? {} : { caseDirectory }),
            running,
            ...(disabledReason === undefined ? {} : { summarizeGateReason: disabledReason })
        });
        const reportTarget = resultsReportTarget(this.projectFile(), this.workspaceRoot());
        const compareGate = compareRunsGate(this.runHistory.length);
        const comparison = compareGate.enabled ? compareRunHistory(this.runHistory) : undefined;
        const comparisonId = `${this.domIdPrefix()}-run-comparison`;
        const reportDisabledReason = running
            ? 'Wait for the active run to finish before exporting a report.'
            : summary === undefined
              ? 'Summarize the case before exporting a report.'
              : this.projectFile() === undefined
                ? 'Save the project before exporting a report beside it.'
                : reportTarget === undefined
                  ? 'Build or save the project to name the report path.'
                  : undefined;
        return (
            <div className="openfoam-tab-stack">
                {this.renderResultsAttemptHeader(saved, running)}
                {this.renderResultsViewTabs(saved)}
                <div
                    className="openfoam-results-view-panel"
                    id={this.resultsViewPanelDomId()}
                    role="tabpanel"
                    aria-labelledby={this.resultsViewTabDomId(activeView)}
                >
                    {activeView === 'overview' && (
                        <>
                            {saved !== undefined && <OpenFOAMRunOutcomes assessments={this.savedRunAssessments(saved)} />}
                            {saved !== undefined && this.renderAttemptNotes(saved)}
                            {projectFile !== undefined && this.hasSavedFields(saved) && (
                                <OpenFOAMModelMetricsSection
                                    key={projectFile + ':' + saved.id}
                                    projectFile={projectFile}
                                    run={saved}
                                    runs={this.savedRuns}
                                    service={this.frontendService}
                                    referenceId={this.pinnedReferenceId()}
                                    renderFindings={(findings, label) => this.renderFindings(findings, label)}
                                />
                            )}
                            {saved?.templateId === '2d-fftf' && projectFile && this.fieldSelection?.region === 'fluidRegion' && (
                                <OpenFOAMPatchHistory
                                    key={projectFile + saved.id}
                                    projectFile={projectFile}
                                    runId={saved.id}
                                    region="fluidRegion"
                                    service={this.frontendService}
                                    open={(file) => void this.openArtifact(file)}
                                />
                            )}
                            {this.summarizeBusy && (
                                <p className="openfoam-hint" role="status">
                                    <i className="codicon codicon-sync codicon-spin" aria-hidden="true" /> Reading the case directory…
                                </p>
                            )}
                            {!this.summarizeBusy && summary === undefined && (
                                <NukeEmptyState
                                    icon="graph"
                                    title={emptyState.title}
                                    message={emptyState.message}
                                    hint="Results stay in this session until you export a Markdown report."
                                >
                                    {emptyState.action === 'summarize' ? (
                                        <>
                                            <Tooltip
                                                content={
                                                    emptyState.summarizeDisabledReason ?? 'Read k-eff, power, residuals, and artifacts.'
                                                }
                                                position="top"
                                            >
                                                <button
                                                    type="button"
                                                    className="theia-button primary openfoam-action-button"
                                                    aria-label="Summarize results"
                                                    disabled={!emptyState.summarizeEnabled}
                                                    onClick={() => void this.summarizeAndShowResults()}
                                                >
                                                    <i className="codicon codicon-graph" aria-hidden="true" />
                                                    {emptyState.actionLabel}
                                                </button>
                                            </Tooltip>
                                            <Tooltip
                                                content={`Open the Run tab to start preprocessing and ${this.activeSolver}.`}
                                                position="top"
                                            >
                                                <button
                                                    type="button"
                                                    className="theia-button secondary openfoam-action-button"
                                                    aria-label="Go to Run"
                                                    onClick={() => this.showTab('run')}
                                                >
                                                    <i className="codicon codicon-play" aria-hidden="true" />
                                                    Go to Run
                                                </button>
                                            </Tooltip>
                                        </>
                                    ) : (
                                        <>
                                            <Tooltip
                                                content={
                                                    emptyState.action === 'run-active'
                                                        ? 'Open the Run tab to watch or cancel the active run.'
                                                        : 'Open the Case tab and build the active template.'
                                                }
                                                position="top"
                                            >
                                                <button
                                                    type="button"
                                                    className="theia-button primary openfoam-action-button"
                                                    aria-label={emptyState.actionLabel}
                                                    onClick={() =>
                                                        emptyState.action === 'run-active' ? this.showTab('run') : this.showTab('case')
                                                    }
                                                >
                                                    <i
                                                        className={`codicon codicon-${emptyState.action === 'run-active' ? 'play' : 'tools'}`}
                                                        aria-hidden="true"
                                                    />
                                                    {emptyState.actionLabel}
                                                </button>
                                            </Tooltip>
                                            <Tooltip
                                                content={emptyState.summarizeDisabledReason ?? 'Summarize the built case.'}
                                                position="top"
                                            >
                                                <button
                                                    type="button"
                                                    className="theia-button secondary openfoam-action-button"
                                                    aria-label="Summarize results"
                                                    disabled={!emptyState.summarizeEnabled}
                                                    onClick={() => void this.summarizeAndShowResults()}
                                                >
                                                    <i className="codicon codicon-graph" aria-hidden="true" />
                                                    Summarize results
                                                </button>
                                            </Tooltip>
                                        </>
                                    )}
                                </NukeEmptyState>
                            )}
                            {summary !== undefined && (
                                <>
                                    <NukeSection
                                        title={saved === undefined ? 'Latest results' : 'Saved run results'}
                                        icon="graph"
                                        className="openfoam-section"
                                    >
                                        <p
                                            className={`openfoam-result-title ${summary.success ? '' : 'is-error'}`}
                                            role={summary.success ? 'status' : 'alert'}
                                        >
                                            <i
                                                className={`codicon codicon-${summary.success ? 'pass-filled' : 'error'}`}
                                                aria-hidden="true"
                                            />
                                            {summary.success
                                                ? saved !== undefined
                                                    ? 'Saved solver result.'
                                                    : fromRun
                                                      ? this.streamActive
                                                          ? 'Live streamed run.'
                                                          : 'Latest run result.'
                                                      : 'Results summarized.'
                                                : (summary.error ?? 'The results could not be summarized.')}
                                        </p>
                                        <div className="openfoam-metrics">
                                            {this.activeSolver === 'OFFBEAT' ? (
                                                <div className="openfoam-metric">
                                                    <span className="openfoam-metric-label">Fission gas released</span>
                                                    <span className="openfoam-metric-value">
                                                        {formatFissionGasRelease(summary.fissionGasReleasePercent)}
                                                    </span>
                                                </div>
                                            ) : (
                                                <>
                                                    <div className="openfoam-metric">
                                                        <span className="openfoam-metric-label">Latest k-eff</span>
                                                        <span className="openfoam-metric-value">{formatKeff(summary.keff)}</span>
                                                    </div>
                                                    <div className="openfoam-metric">
                                                        <span className="openfoam-metric-label">Latest power (reported)</span>
                                                        <span className="openfoam-metric-value">{formatPower(summary.power)}</span>
                                                    </div>
                                                </>
                                            )}
                                            <div className="openfoam-metric">
                                                <span className="openfoam-metric-label">Session runs</span>
                                                <span className="openfoam-metric-value">{String(this.runHistory.length)}</span>
                                            </div>
                                            <div className="openfoam-metric">
                                                <span className="openfoam-metric-label">Residual equations</span>
                                                <span className="openfoam-metric-value">{String(residuals.length)}</span>
                                            </div>
                                        </div>
                                        <div className="openfoam-results-actions">
                                            <Tooltip content={disabledReason ?? 'Read the case directory again.'} position="bottom">
                                                <button
                                                    type="button"
                                                    className="theia-button secondary openfoam-action-button"
                                                    aria-label="Summarize results"
                                                    disabled={disabledReason !== undefined}
                                                    onClick={() => void this.summarizeResults()}
                                                >
                                                    <i className="codicon codicon-refresh" aria-hidden="true" />
                                                    Summarize again
                                                </button>
                                            </Tooltip>
                                        </div>
                                    </NukeSection>

                                    <NukeSection title="Residuals" icon="pulse" className="openfoam-section">
                                        {bars.length > 0 ? (
                                            <>
                                                <p className="openfoam-hint">
                                                    Latest initial residual per equation, scaled to the largest value.
                                                </p>
                                                <ul className="openfoam-residual-chart" aria-label="Latest initial residual per equation">
                                                    {bars.map((bar) => (
                                                        <li key={bar.label}>
                                                            <span className="openfoam-residual-label">{bar.label}</span>
                                                            <span className="openfoam-residual-track" aria-hidden="true">
                                                                <span
                                                                    className="openfoam-residual-bar"
                                                                    style={{ width: `${Math.max(2, Math.round(bar.ratio * 100))}%` }}
                                                                />
                                                            </span>
                                                            <span className="openfoam-residual-value">{bar.value}</span>
                                                        </li>
                                                    ))}
                                                </ul>
                                            </>
                                        ) : (
                                            <p className="openfoam-hint">No residual lines were found in the solver log.</p>
                                        )}
                                    </NukeSection>

                                    <NukeSection title="Artifacts" icon="files" className="openfoam-section">
                                        {groupArtifacts(summary.artifacts).length === 0 ? (
                                            <p className="openfoam-hint">No artifact files were found.</p>
                                        ) : (
                                            groupArtifacts(summary.artifacts).map((group) => (
                                                <div className="openfoam-artifact-group" key={group.id}>
                                                    <h4 className="openfoam-artifact-group-title">{group.label}</h4>
                                                    {this.renderArtifacts(group.files, `${group.label} artifacts`)}
                                                </div>
                                            ))
                                        )}
                                        {this.renderFindings(summary.findings, 'Result findings')}
                                    </NukeSection>
                                </>
                            )}
                            {this.renderResultsHistory(compareGate, comparison, comparisonId)}
                            {this.renderResultsReportCard(reportTarget, reportDisabledReason)}
                            {this.renderEngineeringReportCard(saved)}
                        </>
                    )}
                    {activeView === 'fields' && (
                        <>
                            {this.renderSavedRunFields(saved)}
                            {saved !== undefined && !this.hasSavedFields(saved) && (
                                <NukeSection title="No local fields" icon="layers" className="openfoam-section">
                                    <p className="openfoam-hint">
                                        This attempt has no locally available written fields. Check its status, log and case in Overview, or
                                        download a write from a remote attempt in Run.
                                    </p>
                                    <div className="openfoam-action-row">
                                        <button type="button" className="theia-button secondary" onClick={() => this.showTab('run')}>
                                            Open Run tab
                                        </button>
                                        <button
                                            type="button"
                                            className="theia-button secondary"
                                            onClick={() => {
                                                this.resultsView = 'overview';
                                                this.refresh();
                                            }}
                                        >
                                            Review in Overview
                                        </button>
                                    </div>
                                </NukeSection>
                            )}
                            {saved?.remote !== undefined && saved.caseDirectory === undefined && (
                                <NukeSection title="View results" icon="layers" className="openfoam-section">
                                    <p className="openfoam-hint">
                                        {saved.status === 'running'
                                            ? `Follow the running attempt on ${saved.remote.host} in Run.`
                                            : `Download a written time from ${saved.remote.host} in Run to view its fields.`}
                                    </p>
                                    <button type="button" className="theia-button secondary" onClick={() => this.showTab('run')}>
                                        Open Run tab
                                    </button>
                                </NukeSection>
                            )}
                        </>
                    )}
                    {activeView === 'sampling' && this.renderRunSampling(saved)}
                </div>
            </div>
        );
    }

    /** Session k-eff history with the latest-versus-previous comparison. */
    protected renderResultsHistory(
        compareGate: CompareRunsGate,
        comparison: RunComparison | undefined,
        comparisonId: string
    ): React.ReactNode {
        return (
            <NukeSection title="Session k-eff history" icon="history" className="openfoam-section">
                <p className="openfoam-hint">Compare runs from this session.</p>
                <div className="openfoam-compare-actions">
                    <Tooltip
                        content={
                            compareGate.reason ??
                            'Compare the latest session run with the run before it. Nothing is written to the project.'
                        }
                        position="bottom"
                    >
                        <button
                            type="button"
                            className="theia-button secondary openfoam-action-button"
                            aria-label="Compare runs"
                            aria-expanded={this.compareRunsOpen && comparison !== undefined}
                            {...(comparison === undefined ? {} : { 'aria-controls': comparisonId })}
                            disabled={!compareGate.enabled}
                            onClick={() => {
                                this.compareRunsOpen = !this.compareRunsOpen;
                                this.refresh();
                            }}
                        >
                            <i className="codicon codicon-diff" aria-hidden="true" />
                            Compare runs
                        </button>
                    </Tooltip>
                    {!compareGate.enabled && (
                        <p className="openfoam-hint openfoam-compare-reason" role="status">
                            {compareGate.reason}
                        </p>
                    )}
                </div>
                {comparison !== undefined && (
                    <div
                        className="openfoam-note-card openfoam-run-comparison"
                        id={comparisonId}
                        role="region"
                        aria-label="Latest versus previous session run"
                        hidden={!this.compareRunsOpen}
                    >
                        <p className="openfoam-hint">Latest session run compared with the run before it.</p>
                        <div className="openfoam-table-scroll" tabIndex={0} aria-label="Latest versus previous run comparison">
                            <table className="openfoam-table openfoam-comparison-table">
                                <caption className="openfoam-table-caption">
                                    Latest versus previous session run; k-eff and power keep a signed delta
                                </caption>
                                <thead>
                                    <tr>
                                        <th scope="col">Metric</th>
                                        <th scope="col">Latest</th>
                                        <th scope="col">Previous</th>
                                        <th scope="col">Delta</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {comparison.rows.map((row) => (
                                        <tr key={row.metric}>
                                            <th scope="row">{row.metric}</th>
                                            <td>{row.latest}</td>
                                            <td>{row.previous}</td>
                                            <td>{row.delta ?? '—'}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>
                )}
                {this.runHistory.length === 0 ? (
                    <p className="openfoam-hint">No runs in this session yet. Run the case to seed the comparison.</p>
                ) : (
                    <div className="openfoam-table-scroll" tabIndex={0} aria-label="Session k-eff history">
                        <table className="openfoam-table">
                            <caption className="openfoam-table-caption">k-eff and power per session run</caption>
                            <thead>
                                <tr>
                                    <th scope="col">Run</th>
                                    <th scope="col">Status</th>
                                    <th scope="col">k-eff</th>
                                    <th scope="col">Power</th>
                                    <th scope="col">Duration</th>
                                </tr>
                            </thead>
                            <tbody>
                                {this.runHistory.map((entry, index) => (
                                    <tr key={entry.id}>
                                        <th scope="row">{runHistoryLabel(index, entry)}</th>
                                        <td>{entry.status}</td>
                                        <td>{formatKeff(entry.keff)}</td>
                                        <td>{formatPower(entry.power)}</td>
                                        <td>{formatRunDuration(entry)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </NukeSection>
        );
    }

    /** Report contents, project-relative path, and the export action. */
    protected renderResultsReportCard(target: ReturnType<typeof resultsReportTarget>, disabledReason: string | undefined): React.ReactNode {
        return (
            <NukeSection title="Report" icon="export" className="openfoam-section">
                <div className="openfoam-note-card openfoam-report-card" role="note" aria-label="Results report">
                    <p className="openfoam-hint">
                        The exported Markdown includes the latest k-eff, reported power, residuals per equation, artifact names by group,
                        and the session run history.
                    </p>
                    <dl className="openfoam-summary-grid">
                        <div className="openfoam-summary-row">
                            <dt>Output file</dt>
                            <dd className="openfoam-path-value">
                                {target === undefined ? 'Build or save the project to name the report.' : target.displayPath}
                            </dd>
                        </div>
                        <div className="openfoam-summary-row">
                            <dt>Written beside</dt>
                            <dd className="openfoam-path-value">
                                {target === undefined ? 'The project file' : `${target.stem}${OPENFOAM_PROJECT_SUFFIX}`}
                            </dd>
                        </div>
                    </dl>
                    <p className="openfoam-hint">
                        The report summarizes the selected results. Saved runs keep their cases and logs beside the project.
                    </p>
                    <div className="openfoam-report-actions">
                        <Tooltip content={disabledReason ?? 'Write a Markdown report beside the project.'} position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary openfoam-action-button"
                                aria-label="Export report"
                                aria-busy={this.reportBusy}
                                disabled={disabledReason !== undefined}
                                onClick={() => void this.exportResultsReport()}
                            >
                                <i
                                    className={`codicon ${this.reportBusy ? 'codicon-sync codicon-spin' : 'codicon-export'}`}
                                    aria-hidden="true"
                                />
                                Export report
                            </button>
                        </Tooltip>
                    </div>
                </div>
            </NukeSection>
        );
    }

    protected renderSweepDraft(): React.ReactNode {
        const parameter = this.draftSweepParameter();
        if (parameter === undefined) {
            return <p className="openfoam-hint">Sweeps are available for the guided slab and 2D FFTF core.</p>;
        }
        const options = sweepParameterOptions(this.customProject ? 'custom' : this.activeTemplateId).map((key) => ({
            value: key,
            label: OPENFOAM_SWEEP_PARAMETERS[key].label
        }));
        const { unit } = OPENFOAM_SWEEP_PARAMETERS[parameter];
        const needsBuild = !this.customProject && sweepBaseNeedsBuild(this.legacyState);
        const canSave = !needsBuild && this.stateManager.projectPath !== undefined && !this.stateManager.dirty;
        return (
            <>
                <div className="openfoam-sweep-grid">
                    <NukeFormRow label="Sweep parameter">
                        <NukeSelect
                            value={parameter}
                            onChange={(value) => {
                                this.sweepParameter = options.find((option) => option.value === value)?.value;
                                this.sweepDraft = undefined;
                                this.sweepFindings = [];
                                this.refresh();
                            }}
                            options={options}
                            ariaLabel="Sweep parameter"
                            disabled={this.sweepSaving}
                        />
                    </NukeFormRow>
                    <NukeFormRow label={unit ? 'Values (' + unit + ')' : 'Values'} hint="Comma-separated, up to five unique values.">
                        <input
                            className="theia-input"
                            type="text"
                            value={this.sweepValues}
                            aria-label="Sweep values"
                            disabled={this.sweepSaving}
                            onChange={(event) => {
                                this.sweepValues = event.target.value;
                                this.sweepDraft = undefined;
                                this.sweepFindings = [];
                                this.refresh();
                            }}
                        />
                    </NukeFormRow>
                </div>
                <div className="openfoam-sweep-actions">
                    <button type="button" className="theia-button secondary" disabled={this.sweepSaving} onClick={() => this.planSweep()}>
                        Plan sweep
                    </button>
                    <button
                        type="button"
                        className="theia-button primary"
                        disabled={!canSave || this.sweepDraft === undefined || this.sweepSaving}
                        aria-busy={this.sweepSaving}
                        onClick={() => void this.saveSweep()}
                    >
                        Save sweep
                    </button>
                </div>
                {!canSave && (
                    <p className="openfoam-hint">
                        {needsBuild ? 'Build the FFTF case before saving a sweep.' : 'Save the project changes before saving a sweep.'}
                    </p>
                )}
                {this.sweepFindings.length > 0 && this.renderFindings(this.sweepFindings, 'Sweep findings')}
                {this.sweepDraft && (
                    <p className="openfoam-hint openfoam-sweep-status" role="status">
                        Planned {this.sweepDraft.values.length} {OPENFOAM_SWEEP_PARAMETERS[parameter].label.toLowerCase()} variants.
                    </p>
                )}
            </>
        );
    }

    protected renderSavedSweepControls(sweep: SavedFfnSweep): React.ReactNode {
        const variant = nextSweepVariant(sweep);
        const latest = variant?.attempts.at(-1);
        const runningJob = latest?.jobId;
        const completed = sweep.variants.filter((row) => row.attempts.at(-1)?.status === 'succeeded').length;
        const runLabel = latest && latest.status !== 'running' ? 'Retry variant' : completed > 0 ? 'Resume sweep' : 'Run sweep';
        const reason = this.sweepRunReason(sweep);
        return (
            <>
                <p className="openfoam-hint openfoam-sweep-status" role="status">
                    {completed} of {sweep.variants.length} variants completed.
                </p>
                <div className="openfoam-sweep-actions">
                    {variant !== undefined && (
                        <Tooltip content={reason ?? 'Run the remaining variants in order.'} position="bottom">
                            <button
                                type="button"
                                className="theia-button primary"
                                aria-busy={this.sweepBusy}
                                disabled={reason !== undefined || this.sweepExporting}
                                onClick={() => void this.runSweep()}
                            >
                                {runLabel}
                            </button>
                        </Tooltip>
                    )}
                    {runningJob !== undefined && (
                        <button
                            type="button"
                            className="theia-button secondary"
                            disabled={this.sweepCancelling}
                            onClick={() => void this.cancelSweepVariant(runningJob)}
                        >
                            Cancel variant
                        </button>
                    )}
                    <button
                        type="button"
                        className="theia-button secondary"
                        disabled={this.sweepExporting || this.sweepBusy}
                        onClick={() => void this.exportSweepComparison(sweep.id, 'csv')}
                    >
                        Export CSV
                    </button>
                    <button
                        type="button"
                        className="theia-button secondary"
                        disabled={this.sweepExporting || this.sweepBusy}
                        onClick={() => void this.exportSweepComparison(sweep.id, 'json')}
                    >
                        Export JSON
                    </button>
                </div>
                {variant !== undefined && reason !== undefined && latest?.status !== 'running' && !this.sweepBusy && (
                    <p className="openfoam-hint">{reason}</p>
                )}
            </>
        );
    }

    /** Why the channel benchmark cannot evaluate the current selection. */
    protected benchmarkDisabledReason(): string | undefined {
        const saved = this.selectedSavedRun();
        if (saved?.templateId !== 'custom' || saved.solver !== 'icoFoam') {
            return 'The laminar channel benchmark applies to a saved custom icoFoam case.';
        }
        if (saved.caseDirectory === undefined || saved.status === 'running') {
            return 'Run or download the selected attempt locally before evaluating it.';
        }
        return undefined;
    }

    /** Why a thermal benchmark or heat-budget read is unavailable. */
    protected thermalDisabledReason(kind: 'benchmark' | 'budget'): string | undefined {
        const saved = this.selectedSavedRun();
        if (saved?.templateId !== 'custom') {
            return kind === 'benchmark'
                ? 'The thermal benchmark applies to a saved two-layer conduction attempt.'
                : 'The heat budget applies to a saved custom heated or fluid–solid attempt.';
        }
        if (kind === 'benchmark' && saved.solver !== 'chtMultiRegionFoam') {
            return 'The two-layer conduction benchmark requires a saved chtMultiRegionFoam attempt.';
        }
        if (kind === 'budget' && saved.solver !== 'buoyantPimpleFoam' && saved.solver !== 'chtMultiRegionFoam') {
            return 'The heat budget requires a saved buoyantPimpleFoam or chtMultiRegionFoam attempt.';
        }
        if (saved.caseDirectory === undefined || saved.status === 'running') {
            return 'Run or download the selected attempt locally before evaluating it.';
        }
        return undefined;
    }

    /** Exact temperature writes shared by every region in the attempt. */
    protected thermalWrites(inventory: FfnRunFieldsResult): OpenFOAMExactWrite[] {
        const byRegion = inventory.regions.map(
            ({ times }) =>
                new Map(
                    times
                        .filter(({ fields }) => fields.some(({ name, unit }) => name === 'T' && unit === 'K'))
                        .map((time) => [time.id, time.value])
                )
        );
        return [...(byRegion[0] ?? [])]
            .filter(([id, value]) => Number.isFinite(value) && byRegion.every((region) => region.get(id) === value))
            .map(([id, value]) => ({ id, value, unit: inventory.timeUnit ?? 's' }))
            .sort((left, right) => left.value - right.value || left.id.localeCompare(right.id));
    }

    protected selectedThermalEvaluation(
        thermal: NonNullable<OpenFOAMDashboardWidget['thermal']>
    ): OpenFOAMThermalBudgetEvaluation | undefined {
        const from = thermal.writes.find(({ id }) => id === thermal.fromWriteId);
        const to = thermal.writes.find(({ id }) => id === thermal.toWriteId);
        if (thermal.mode === 'window') {
            return from && to && from.value < to.value ? { mode: 'window', from, to } : undefined;
        }
        const write = thermal.writes.find(({ id }) => id === thermal.writeId);
        return write && { mode: 'instant', write };
    }

    /** Rebuild the result for a different scope only, using evidence at the measured write. */
    protected rebuildThermalBudget(thermal: NonNullable<OpenFOAMDashboardWidget['thermal']>): void {
        const measurement = thermal.budgetMeasurement;
        const evaluation = this.selectedThermalEvaluation(thermal);
        if (!measurement || !evaluation) {
            thermal.budget = undefined;
            return;
        }
        const regions = thermal.regions;
        const scope: OpenFOAMThermalBudgetScope =
            thermal.scope.kind === 'region' && thermal.scope.region !== undefined && regions.includes(thermal.scope.region)
                ? { kind: 'region', region: thermal.scope.region, regions }
                : { kind: 'whole-case', regions };
        thermal.scope = scope;
        thermal.budget = thermalBudgetFromMeasurements(
            thermalBudgetRequestFromMeasurement(
                measurement,
                scope,
                evaluation,
                { absoluteWatts: 1e-6 },
                'Saved boundary flux, source, and inventory evidence'
            )
        );
    }

    /** Read one saved attempt and evaluate the thermal benchmark and heat budget. */
    protected async evaluateThermalNow(kind: 'benchmark' | 'budget'): Promise<void> {
        const projectFile = this.projectFile();
        const saved = this.selectedSavedRun();
        if (projectFile === undefined || saved === undefined || this.thermalDisabledReason(kind) !== undefined) {
            return;
        }
        const previous = this.activeThermal;
        if (previous?.busy) {
            return;
        }
        const remeasure = kind === 'budget' && previous !== undefined && previous.writes.length > 0;
        const state: NonNullable<typeof this.thermal> = remeasure
            ? previous
            : {
                  owner: this.attemptEvidenceKey(saved),
                  busy: false,
                  regions: [],
                  writes: [],
                  scope: { kind: 'whole-case', regions: [] },
                  mode: 'instant'
              };
        this.thermal = state;
        state.busy = true;
        state.error = undefined;
        state.budget = undefined;
        state.budgetMeasurement = undefined;
        this.refresh();
        try {
            if (!remeasure) {
                const inventory = await this.frontendService.listRunFields({ projectFile, runId: saved.id });
                if (!inventory.success) {
                    throw new Error(inventory.findings[0]?.message ?? 'The saved field inventory is unavailable.');
                }
                const writes = this.thermalWrites(inventory);
                if (writes.length === 0) {
                    throw new Error('The selected attempt has no common exact temperature write.');
                }
                const selectedWrite = this.fieldRunId === saved.id ? this.fieldSelection?.timeId : undefined;
                const { from: lower, to: upper } = OPENFOAM_THERMAL_BENCHMARK.evaluation.window;
                const inWindow = kind === 'benchmark' ? writes.filter(({ value }) => value >= lower && value <= upper) : writes;
                const ordered = inWindow.length > 0 ? inWindow : writes;
                const to = ordered.find(({ id }) => id === selectedWrite) ?? ordered[ordered.length - 1];
                const from = [...ordered].reverse().find(({ value }) => value < to.value);
                state.regions = inventory.regions.map(({ id }) => id);
                state.writes = writes;
                state.writeId = to.id;
                state.toWriteId = to.id;
                state.fromWriteId = from?.id;
                state.mode = from === undefined ? 'instant' : 'window';
                state.scope = { kind: 'whole-case', regions: state.regions };
            }
            if (this.activeThermal !== state) {
                return;
            }
            const evaluation = this.selectedThermalEvaluation(state);
            if (!evaluation) {
                throw new Error('Select a written temperature, or a window with a later end write.');
            }
            const result = await this.frontendService.customCase({
                operation: kind === 'benchmark' ? 'measureThermalBenchmark' : 'measureHeatBudget',
                projectFile,
                runId: saved.id,
                timeId: evaluation.mode === 'window' ? evaluation.to.id : evaluation.write.id,
                ...(evaluation.mode === 'window' ? { fromTimeId: evaluation.from.id } : {})
            });
            if (!this.activeThermal || this.activeThermal !== state) {
                return;
            }
            if (!result.success) {
                throw new Error(result.findings[0]?.message ?? 'The thermal measurement failed.');
            }
            if (kind === 'benchmark') {
                if (result.thermalBenchmark === undefined) {
                    throw new Error('The saved attempt did not return a two-layer conduction measurement.');
                }
                state.evaluation = evaluateThermalBenchmark(OPENFOAM_THERMAL_BENCHMARK, result.thermalBenchmark);
                state.budgetMeasurement = result.thermalBudget;
            } else {
                if (result.thermalBudget === undefined) {
                    throw new Error('The saved attempt did not return a heat-budget measurement.');
                }
                state.budgetMeasurement = result.thermalBudget;
            }
            this.rebuildThermalBudget(state);
        } catch (error) {
            state.error = this.errorMessage(error);
        } finally {
            state.busy = false;
            if (this.activeThermal === state) {
                this.refresh();
            }
        }
    }

    /** Recompute the budget after a scope, mode, or write selection. */
    protected updateThermalBudget(changes: Partial<NonNullable<OpenFOAMDashboardWidget['thermal']>>): void {
        const current = this.activeThermal;
        if (current === undefined) {
            return;
        }
        const before = this.selectedThermalEvaluation(current);
        Object.assign(current, changes);
        const after = this.selectedThermalEvaluation(current);
        if (JSON.stringify(before) !== JSON.stringify(after)) {
            current.budgetMeasurement = undefined;
            current.error = undefined;
        }
        this.rebuildThermalBudget(current);
        this.refresh();
    }

    /** Default an integrated-energy window and its explicit cadence. */
    protected ensureThermalEnergySelection(thermal: NonNullable<OpenFOAMDashboardWidget['thermal']>): void {
        if (thermal.energyFromWriteId === undefined || thermal.energyToWriteId === undefined) {
            const preferred =
                thermal.energyToWriteId ??
                thermal.writeId ??
                (this.fieldRunId === this.selectedSavedRun()?.id ? this.fieldSelection?.timeId : undefined);
            const defaults = defaultThermalEnergyWindow(thermal.writes, preferred);
            thermal.energyFromWriteId = defaults.fromWriteId;
            thermal.energyToWriteId = defaults.toWriteId;
        }
        thermal.energyCadenceSeconds ??= OPENFOAM_DEFAULT_ENERGY_CADENCE_S;
        thermal.energyCadenceBasis ??= OPENFOAM_DEFAULT_ENERGY_CADENCE_BASIS;
    }

    /** Clear integrated evidence when its window or cadence changes. */
    protected updateThermalEnergy(changes: Partial<NonNullable<OpenFOAMDashboardWidget['thermal']>>): void {
        const current = this.activeThermal;
        if (current === undefined) {
            return;
        }
        Object.assign(current, changes);
        if (
            'energyFromWriteId' in changes ||
            'energyToWriteId' in changes ||
            'energyCadenceSeconds' in changes ||
            'energyCadenceBasis' in changes
        ) {
            current.energy = undefined;
            current.energyError = undefined;
        }
        this.refresh();
    }

    /** Evaluate the integrated joule budget from exact writes and solver histories. */
    protected async evaluateThermalEnergyNow(): Promise<void> {
        const projectFile = this.projectFile();
        const saved = this.selectedSavedRun();
        if (projectFile === undefined || saved === undefined || this.thermalDisabledReason('budget') !== undefined) {
            return;
        }
        const state: NonNullable<OpenFOAMDashboardWidget['thermal']> = this.activeThermal ?? {
            owner: this.attemptEvidenceKey(saved),
            busy: false,
            regions: [],
            writes: [],
            scope: { kind: 'whole-case', regions: [] },
            mode: 'instant'
        };
        this.thermal = state;
        if (state.energyBusy) {
            return;
        }
        state.energyBusy = true;
        state.energyError = undefined;
        this.refresh();
        try {
            if (state.writes.length === 0 || state.regions.length === 0) {
                const inventory = await this.frontendService.listRunFields({ projectFile, runId: saved.id });
                if (!inventory.success) {
                    throw new Error(inventory.findings[0]?.message ?? 'The saved field inventory is unavailable.');
                }
                state.regions = inventory.regions.map(({ id }) => id);
                state.writes = this.thermalWrites(inventory);
                state.scope = { kind: 'whole-case', regions: state.regions };
            }
            if (state.writes.length < 2) {
                throw new Error('The attempt needs at least two common exact temperature writes for an integrated budget.');
            }
            this.ensureThermalEnergySelection(state);
            const window = thermalEnergyWindowState(state.writes, state.energyFromWriteId, state.energyToWriteId);
            if (window.window === undefined) {
                throw new Error(window.reason ?? 'Choose a start and end exact write for the integrated interval.');
            }
            const cadence = {
                maxStepS: state.energyCadenceSeconds ?? OPENFOAM_DEFAULT_ENERGY_CADENCE_S,
                basis: state.energyCadenceBasis ?? OPENFOAM_DEFAULT_ENERGY_CADENCE_BASIS
            };
            if (!Number.isFinite(cadence.maxStepS) || cadence.maxStepS <= 0 || cadence.basis.trim().length === 0) {
                throw new Error('Choose a finite positive maximum integration step and document its basis.');
            }
            const result = await this.frontendService.customCase({
                operation: 'measureHeatBudget',
                projectFile,
                runId: saved.id,
                timeId: window.window.to.id,
                fromTimeId: window.window.from.id,
                includeHeatSeries: true,
                maxIntegrationStepS: cadence.maxStepS,
                integrationCadenceBasis: cadence.basis
            });
            if (this.activeThermal !== state) {
                return;
            }
            if (!result.success) {
                throw new Error(result.findings[0]?.message ?? 'The integrated heat budget could not be read.');
            }
            if (result.thermalSeries === undefined) {
                throw new Error('The saved attempt did not return per-term heat histories for an integrated budget.');
            }
            state.energy = thermalEnergyBudgetFromSeries(
                result.thermalSeries,
                { kind: 'whole-case', regions: state.regions },
                cadence,
                undefined,
                'Saved boundary, source, and inventory histories'
            );
        } catch (error) {
            state.energyError = this.errorMessage(error);
        } finally {
            state.energyBusy = false;
            if (this.activeThermal === state) {
                this.refresh();
            }
        }
    }

    /** Focus the exact write behind one integrated-energy term. */
    protected async openThermalEnergyTerm(target: OpenFOAMThermalEnergyLinkTarget): Promise<void> {
        const saved = this.selectedSavedRun();
        const projectFile = this.projectFile();
        if (saved === undefined || projectFile === undefined) {
            return;
        }
        if (this.fieldRunId !== saved.id || this.fieldInventory === undefined) {
            await this.loadSavedFields(true);
        }
        const region = target.region ?? this.fieldInventory?.regions[0]?.id;
        const time = target.to.id;
        this.showTab('results');
        this.selectSavedField(region, time, 'T');
        this.statusMessage = {
            tone: 'info',
            text: `${target.kind} ${target.termId}: ${target.from.id} → ${target.to.id}${target.region ? ` · ${target.region}` : ''}${
                target.patch ? ` · ${target.patch}` : ''
            }.`
        };
        this.refresh();
    }

    /** Focus one integrated-energy coverage gap in Results. */
    protected focusThermalEnergyGap(gapId: string): void {
        const gap = this.activeThermal?.energy?.gaps.find(({ id }) => id === gapId);
        this.showTab('results');
        this.statusMessage = {
            tone: gap === undefined ? 'error' : 'info',
            text: gap === undefined ? `The coverage gap ${gapId} is no longer retained for this attempt.` : `${gap.label}: ${gap.detail}`
        };
        this.refresh();
    }

    /** Optional contextual NukeAI action for the selected engineering evidence. */
    protected engineeringEvidenceAction(): NukeAskAiActionLike | undefined {
        return this.askAi.getContextualAction(OPENFOAM_EXPLAIN_ENGINEERING_EVIDENCE_PROMPT_ACTION);
    }

    /** Capture one mesh finding or checker set for the optional AI action. */
    protected captureMeshEngineeringEvidence(selection: OpenFOAMMeshEngineeringEvidenceSelection): string | undefined {
        const project = this.projectFile();
        const projectKey = openFOAMProjectKey(this.stateManager.projectPath, this.stateManager.getState());
        if (project === undefined || projectKey === undefined) {
            return undefined;
        }
        const input = meshEngineeringEvidenceInput({
            projectFile: project,
            evidence: selection.evidence,
            regionId: selection.regionId,
            finding: selection.finding,
            ...(selection.setId === undefined ? {} : { setId: selection.setId }),
            ...(selection.count === undefined ? {} : { count: selection.count }),
            ...(selection.logFile === undefined ? {} : { logFile: selection.logFile })
        });
        return input === undefined
            ? undefined
            : this.uiContext.captureEngineeringEvidence(projectKey, meshInspectionKey(selection.evidence), input);
    }

    /** Revalidate and reopen one selected mesh finding or checker set. */
    protected async openMeshEngineeringEvidence(selection: OpenFOAMMeshEngineeringEvidenceSelection): Promise<void> {
        const evidenceId = this.captureMeshEngineeringEvidence(selection);
        if (evidenceId === undefined) {
            await this.messageService.warn('The selected mesh evidence cannot be captured for this build. Reopen the retained build.', {
                timeout: 6000
            });
            return;
        }
        await this.openEngineeringEvidence(evidenceId);
    }

    /** Explain one bounded mesh finding or checker set with NukeAI. */
    protected async explainMeshEngineeringEvidence(selection: OpenFOAMMeshEngineeringEvidenceSelection): Promise<void> {
        const evidenceId = this.captureMeshEngineeringEvidence(selection);
        if (evidenceId === undefined) {
            await this.messageService.warn('The selected mesh evidence cannot be captured for this build. Reopen the retained build.', {
                timeout: 6000
            });
            return;
        }
        const result = await this.askAi.executeAskAiAction(OPENFOAM_EXPLAIN_ENGINEERING_EVIDENCE_PROMPT_ACTION, {
            id: evidenceId,
            kind: 'engineering'
        });
        if (!result.ok) {
            await this.messageService.warn(result.message ?? 'NukeAI could not explain the selected mesh evidence.', { timeout: 6000 });
            return;
        }
        this.statusMessage = { tone: 'info', text: 'NukeAI is explaining the selected mesh evidence.' };
        this.refresh();
    }

    /** Remember which thermal term or gap the AI action targets. */
    protected selectThermalEngineeringEvidence(kind: 'term' | 'gap', id: string): void {
        const saved = this.selectedSavedRun();
        if (saved === undefined) {
            return;
        }
        this.thermalEvidenceSelection = { owner: this.attemptEvidenceKey(saved), kind, id };
        this.refresh();
    }

    /** Selected thermal row as a bounded action label. */
    protected thermalEngineeringEvidenceSelection(): OpenFOAMEngineeringEvidenceSelection | undefined {
        const saved = this.selectedSavedRun();
        const budget = this.activeThermal?.energy;
        const selection = this.thermalEvidenceSelection;
        if (saved === undefined || budget === undefined || selection === undefined) {
            return undefined;
        }
        if (selection.owner !== this.attemptEvidenceKey(saved)) {
            return undefined;
        }
        if (selection.kind === 'term') {
            const term = budget.terms.find(({ id }) => id === selection.id);
            return term === undefined
                ? undefined
                : {
                      kind: 'thermal',
                      label: term.label,
                      detail: `${term.state}${term.valueJ === undefined ? '' : ` · ${term.valueJ} J`}`
                  };
        }
        const gap = budget.gaps.find(({ id }) => id === selection.id);
        return gap === undefined
            ? undefined
            : { kind: 'thermal', label: gap.label, detail: gap.blocksResidual ? 'blocks residual' : 'non-blocking gap' };
    }

    /** Capture the selected thermal term or gap for the optional AI action. */
    protected captureThermalEngineeringEvidence(): string | undefined {
        const saved = this.selectedSavedRun();
        const budget = this.activeThermal?.energy;
        const selection = this.thermalEvidenceSelection;
        const projectKey = openFOAMProjectKey(this.stateManager.projectPath, this.stateManager.getState());
        if (saved === undefined || budget === undefined || selection === undefined || projectKey === undefined) {
            return undefined;
        }
        if (selection.owner !== this.attemptEvidenceKey(saved)) {
            return undefined;
        }
        const input = thermalEnergyEngineeringEvidenceInput({
            runId: saved.id,
            budget,
            selection: selection.kind === 'term' ? { kind: 'term', termId: selection.id } : { kind: 'gap', gapId: selection.id },
            ...(saved.displayName === undefined ? {} : { attemptName: saved.displayName }),
            attemptStatus: saved.status
        });
        return input === undefined
            ? undefined
            : this.uiContext.captureEngineeringEvidence(projectKey, openFOAMAttemptRevision(saved), input);
    }

    /** Explain the selected thermal term or gap with NukeAI. */
    protected async explainSelectedThermalEvidence(): Promise<void> {
        const evidenceId = this.captureThermalEngineeringEvidence();
        if (evidenceId === undefined) {
            await this.messageService.warn('Select a retained thermal term or gap from the evaluated budget first.', { timeout: 6000 });
            return;
        }
        const result = await this.askAi.executeAskAiAction(OPENFOAM_EXPLAIN_ENGINEERING_EVIDENCE_PROMPT_ACTION, {
            id: evidenceId,
            kind: 'engineering'
        });
        if (!result.ok) {
            await this.messageService.warn(result.message ?? 'NukeAI could not explain the selected thermal evidence.', { timeout: 6000 });
            return;
        }
        this.statusMessage = { tone: 'info', text: 'NukeAI is explaining the selected thermal evidence.' };
        this.refresh();
    }

    /** Revalidate and open the exact evidence owned by the selected thermal row. */
    protected async openSelectedThermalEvidence(): Promise<void> {
        const evidenceId = this.captureThermalEngineeringEvidence();
        if (evidenceId === undefined) {
            await this.messageService.warn('Select a retained thermal term or gap from the evaluated budget first.', { timeout: 6000 });
            return;
        }
        await this.openEngineeringEvidence(evidenceId);
    }

    /** Revalidate one captured engineering id and open its exact Studio destination. */
    protected async openEngineeringEvidence(evidenceId: string): Promise<void> {
        const resolution = await this.openfoamCapabilities.resolveEngineeringEvidence(evidenceId);
        if (!resolution.ok) {
            await this.messageService.warn(resolution.message, { timeout: 6000 });
            return;
        }
        const destination = resolution.destination;
        if (destination === undefined) {
            await this.messageService.warn('No verified Studio destination is available for this evidence.', { timeout: 6000 });
            return;
        }
        if (destination.kind === 'mesh') {
            await openOpenFOAMMeshInspection(this.widgetManager, this.shell, destination);
            return;
        }
        await this.openSavedAttempt(destination.attempt.id, 'overview');
        if (destination.selection.kind === 'gap') {
            this.focusThermalEnergyGap(destination.selection.gapId);
            return;
        }
        const link = destination.selection.link;
        if (link.from !== undefined && link.to !== undefined) {
            await this.openThermalEnergyTerm({
                termId: link.termId,
                kind: link.kind,
                ...(link.region === undefined ? {} : { region: link.region }),
                ...(link.patch === undefined ? {} : { patch: link.patch }),
                from: link.from,
                to: link.to,
                source: link.source
            });
            return;
        }
        if (link.write !== undefined) {
            await this.loadSavedFields(true);
            this.selectSavedField(link.region, link.write.id, 'T');
            this.statusMessage = { tone: 'info', text: `Focused ${link.termId} at write ${link.write.id}.` };
            this.refresh();
        }
    }

    /** Measure one saved channel attempt and compare it with the analytic reference. */
    protected async evaluateChannelBenchmarkNow(): Promise<void> {
        const projectFile = this.projectFile();
        const saved = this.selectedSavedRun();
        if (projectFile === undefined || saved === undefined || this.benchmarkDisabledReason() !== undefined) {
            return;
        }
        const state: NonNullable<typeof this.benchmark> = { owner: this.attemptEvidenceKey(saved), busy: true };
        this.benchmark = state;
        this.refresh();
        try {
            const request = { projectFile, runId: saved.id };
            const [inputs, inventory] = await Promise.all([
                this.frontendService.readRunEngineeringInputs(request),
                this.frontendService.listRunFields(request)
            ]);
            if (!inputs.success) {
                throw new Error(inputs.findings[0]?.message ?? 'The saved inputs are unavailable.');
            }
            const draft = inputs.custom;
            const mesh = draft?.mesh;
            if (draft?.solver !== 'icoFoam' || mesh?.kind !== 'block') {
                throw new Error('The saved attempt must be a rectangular block channel solved with icoFoam.');
            }
            const [length, height, width] = mesh.size ?? [];
            const inlet = draft.patches?.find(({ role }) => role === 'inlet')?.name;
            const outlet = draft.patches?.find(({ role }) => role === 'outlet')?.name;
            const viscosity = draft.viscosity;
            const inletVelocity = draft.inletVelocity?.[0];
            if (length == null || height == null || width == null || !inlet || !outlet || viscosity == null || inletVelocity == null) {
                throw new Error('The saved inputs lack channel dimensions, patch roles, viscosity, or inlet velocity.');
            }
            const region = inventory.regions.find((entry) => entry.id === 'default') ?? inventory.regions[0];
            const { from, to, unit } = OPENFOAM_CHANNEL_BENCHMARK.evaluation.window;
            const velocity = (field: FfnRunField) => field.name === 'U' && field.components === 3 && field.unit === 'm/s';
            const pressure = (field: FfnRunField) => field.name === 'p' && field.components === 1 && field.unit === 'm²/s²';
            const writes = region?.times
                .filter(({ value, fields }) => value >= from && value <= to && fields.some(velocity))
                .sort((left, right) => right.value - left.value);
            const selectedWrite = this.fieldRunId === saved.id ? this.fieldSelection?.timeId : undefined;
            const time =
                writes?.find(({ id }) => id === selectedWrite) ?? writes?.find(({ fields }) => fields.some(pressure)) ?? writes?.[0];
            const velocityField = time?.fields.find(velocity);
            const pressureField = time?.fields.find(pressure);
            if (inventory.timeUnit !== unit || region === undefined || time === undefined || velocityField === undefined) {
                throw new Error('The saved attempt has no compatible velocity write inside the benchmark evaluation window.');
            }
            const x = length / 2;
            const z = width / 2;
            const [profile, flow, inletPressure, outletPressure] = await Promise.all([
                this.frontendService.profileRun({
                    projectFile,
                    runId: saved.id,
                    region: region.id,
                    timeId: time.id,
                    name: velocityField.name,
                    components: velocityField.components,
                    dimensions: velocityField.dimensions,
                    start: [x, 0, z],
                    end: [x, height, z],
                    stations: 9
                }),
                this.frontendService.measureRunPatch({
                    projectFile,
                    runId: saved.id,
                    region: region.id,
                    patch: outlet,
                    timeId: time.id,
                    name: velocityField.name
                }),
                pressureField === undefined
                    ? Promise.resolve(undefined)
                    : this.frontendService.measureRunPatch({
                          projectFile,
                          runId: saved.id,
                          region: region.id,
                          patch: inlet,
                          timeId: time.id,
                          name: pressureField.name
                      }),
                pressureField === undefined
                    ? Promise.resolve(undefined)
                    : this.frontendService.measureRunPatch({
                          projectFile,
                          runId: saved.id,
                          region: region.id,
                          patch: outlet,
                          timeId: time.id,
                          name: pressureField.name
                      })
            ]);
            const profileRows = profile.rows.filter((row) => row.status === 'sampled' && row.values !== undefined);
            if (profileRows.length < 3) {
                throw new Error(profile.findings[0]?.message ?? 'The velocity profile had too few sampled stations.');
            }
            const gradient =
                inletPressure?.unit === 'm²/s²' &&
                outletPressure?.unit === 'm²/s²' &&
                inletPressure.areaWeightedMean !== undefined &&
                outletPressure.areaWeightedMean !== undefined
                    ? (inletPressure.areaWeightedMean - outletPressure.areaWeightedMean) / length
                    : undefined;
            const measurement: OpenFOAMBenchmarkChannelMeasurement = {
                write: { id: time.id, value: time.value, unit: 's' },
                geometry: { length, height, width, unit: 'm' },
                ...(mesh.cells?.every((count) => typeof count === 'number') ? { cells: mesh.cells as [number, number, number] } : {}),
                viscosity: { value: viscosity, unit: 'm2/s' },
                inletVelocity: { value: inletVelocity, unit: 'm/s' },
                sampling: 'sample-position',
                profile: {
                    positions: profileRows.map((row) => row.distance),
                    values: profileRows.map((row) => row.values?.[0] ?? Number.NaN),
                    unit: 'm/s',
                    section: { value: x, unit: 'm' },
                    field: velocityField.name
                },
                ...(flow.flux === undefined || flow.fluxUnit !== 'm³/s'
                    ? {}
                    : { sectionFlow: { value: flow.flux, unit: 'm3/s', method: flow.fluxMethod } }),
                ...(gradient === undefined
                    ? {}
                    : {
                          pressureGradient: {
                              value: gradient,
                              unit: 'm/s2',
                              method: 'kinematic inlet-to-outlet patch pressure over channel length'
                          }
                      }),
                provenance: {
                    kind: 'saved-attempt',
                    runId: saved.id,
                    projectName: inputs.name,
                    fields: [velocityField.name, ...(pressureField === undefined ? [] : [pressureField.name])],
                    method: 'line profile + patch flux + kinematic pressure gradient'
                }
            };
            state.evaluation = evaluateChannelBenchmark(OPENFOAM_CHANNEL_BENCHMARK, measurement);
        } catch (error) {
            state.error = this.errorMessage(error);
        } finally {
            state.busy = false;
            if (this.activeBenchmark === state) {
                this.refresh();
            }
        }
    }

    /** Export the reviewed selected attempt as a self-contained engineering report. */
    protected async exportEngineeringReportNow(): Promise<void> {
        const projectFile = this.projectFile();
        const saved = this.selectedSavedRun();
        if (projectFile === undefined || saved === undefined) {
            this.engineeringReportError = 'Select a saved attempt before exporting a report.';
            this.refresh();
            return;
        }
        const owner = this.attemptEvidenceKey(saved);
        const current = () => {
            const attempt = this.selectedSavedRun();
            return attempt !== undefined && this.attemptEvidenceKey(attempt) === owner;
        };
        const benchmark = this.activeBenchmark?.evaluation;
        const thermal = this.activeThermal;
        this.engineeringReportBusy = true;
        this.engineeringReportError = undefined;
        this.refresh();
        try {
            const request = { projectFile, runId: saved.id };
            const [inputs, inventory, history] = await Promise.all([
                this.frontendService.readRunEngineeringInputs(request),
                this.frontendService.listRunFields(request),
                this.frontendService.readRunHistory(request).catch(() => undefined)
            ]);
            if (!current()) {
                return;
            }
            const assessments = this.savedRunAssessments(saved, inventory);
            const coverage = runFieldCoverage(inventory);
            const name = inputs.name ?? 'OpenFOAM case';
            const description = inputs.description;
            const solver = saved.solver ?? inputs.solver;
            const processes = inputs.processes;
            const { openfoamVersion, ffnVersion } = saved.result?.toolchain ?? {};
            const runtimeEvidence = toOpenFOAMRuntimeEvidence(inputs.runtime ?? saved.runtime);
            const mesh = inputs.mesh ?? { checks: [] };
            const gaps: OpenFOAMReportGap[] = [];
            if (!inputs.success) {
                gaps.push({ id: 'input', label: 'Input snapshot', detail: 'Saved engineering inputs could not be read.' });
            }
            if (mesh.checks.length === 0) {
                gaps.push({ id: 'mesh', label: 'Mesh checks', detail: 'No retained checkMesh log was available for this attempt.' });
            }
            if (benchmark === undefined && saved.solver === 'icoFoam') {
                gaps.push({
                    id: 'benchmark',
                    label: 'Benchmark',
                    detail: 'No channel benchmark evaluation was recorded for this attempt.'
                });
            }
            if (thermal?.evaluation === undefined && saved.solver === 'chtMultiRegionFoam') {
                gaps.push({
                    id: 'thermal-benchmark',
                    label: 'Thermal benchmark',
                    detail: 'No two-layer conduction evaluation was recorded for this attempt.'
                });
            }
            if (thermal?.budget === undefined && (saved.solver === 'buoyantPimpleFoam' || saved.solver === 'chtMultiRegionFoam')) {
                gaps.push({
                    id: 'thermal-budget',
                    label: 'Heat budget',
                    detail: 'No supported heat-budget measurement was recorded for this attempt.'
                });
            }
            if (thermal?.energy === undefined && (saved.solver === 'buoyantPimpleFoam' || saved.solver === 'chtMultiRegionFoam')) {
                gaps.push({
                    id: 'thermal-energy-budget',
                    label: 'Integrated energy budget',
                    detail: 'No integrated transient-energy evaluation was recorded for this attempt.'
                });
            }
            if (coverage.writes === 0) {
                gaps.push({ id: 'fields', label: 'Fields', detail: 'No local written fields were inspected for this attempt.' });
            }
            if (!runtimeEvidence.available) {
                gaps.push({
                    id: 'runtime',
                    label: 'Runtime history unavailable',
                    detail: 'This attempt predates attempt-owned runtime provenance; only legacy solver metadata is shown.'
                });
            }
            const historySeries =
                history?.series
                    .filter(
                        ({ series, samples }) =>
                            series.kind === 'residual' &&
                            series.basis === 'first-per-step' &&
                            samples.some(({ timeValue }) => timeValue !== undefined)
                    )
                    .slice(0, 8)
                    .map(({ series, samples }) => ({
                        name: historySeriesLabel(series),
                        points: downsampleHistorySamples(samples, 120).flatMap(({ timeValue, value }) =>
                            timeValue === undefined ? [] : [{ x: timeValue, y: value }]
                        )
                    })) ?? [];
            if (!history?.success || history.coverage.state !== 'complete' || historySeries.length === 0) {
                gaps.push({
                    id: 'history',
                    label: 'Residual history',
                    detail: history?.success ? summarizeHistoryCoverage(history.coverage) : 'The owned solver log was unavailable.'
                });
            }
            const writes = new Map<string, number>();
            for (const region of inventory.regions) {
                for (const { id, value } of region.times) {
                    writes.set(id, value);
                }
            }
            const payload: OpenFOAMEngineeringReportPayload = {
                version: OPENFOAM_ENGINEERING_REPORT_VERSION,
                exportedAt: new Date().toISOString(),
                title: `${name} engineering report`,
                case: {
                    name,
                    ...(description === undefined ? {} : { description }),
                    kind: saved.templateId,
                    ...(solver === undefined ? {} : { solver }),
                    regions: coverage.regions || undefined
                },
                runtime: {
                    openfoamVersion: runtimeEvidence.solverVersion ?? openfoamVersion,
                    ffnVersion: runtimeEvidence.ffnVersion ?? ffnVersion,
                    processes: runtimeEvidence.processes ?? processes,
                    runtimeSource: runtimeEvidence.available ? 'attempt' : 'legacy',
                    ...(runtimeEvidence.solver === undefined ? {} : { solver: runtimeEvidence.solver }),
                    ...(runtimeEvidence.solverDistribution === 'esi' || runtimeEvidence.solverDistribution === 'foundation'
                        ? { solverDistribution: runtimeEvidence.solverDistribution }
                        : {}),
                    ...(runtimeEvidence.executionMode === 'local' ||
                    runtimeEvidence.executionMode === 'ssh' ||
                    runtimeEvidence.executionMode === 'slurm'
                        ? { executionMode: runtimeEvidence.executionMode }
                        : {}),
                    ...(runtimeEvidence.toolchainState === 'applied' ||
                    runtimeEvidence.toolchainState === 'ambient' ||
                    runtimeEvidence.toolchainState === 'unknown'
                        ? { toolchainState: runtimeEvidence.toolchainState }
                        : {}),
                    ...(runtimeEvidence.toolchainProvenance === 'request' ||
                    runtimeEvidence.toolchainProvenance === 'project' ||
                    runtimeEvidence.toolchainProvenance === 'setting' ||
                    runtimeEvidence.toolchainProvenance === 'managed'
                        ? { toolchainProvenance: runtimeEvidence.toolchainProvenance }
                        : {}),
                    ...(runtimeEvidence.toolchainId === undefined ? {} : { toolchainId: runtimeEvidence.toolchainId }),
                    ...(runtimeEvidence.pythonVersion === undefined ? {} : { pythonVersion: runtimeEvidence.pythonVersion }),
                    ...(runtimeEvidence.unavailable.length === 0 ? {} : { unavailable: runtimeEvidence.unavailable })
                },
                mesh,
                assessments,
                writes: [...writes]
                    .sort((left, right) => left[1] - right[1])
                    .map(([id, value]) => ({ id, value, unit: coverage.timeUnit })),
                ...(historySeries.length
                    ? {
                          chart: {
                              title: 'Saved initial residuals',
                              xLabel: `Solver time (${history?.timeUnit ?? coverage.timeUnit})`,
                              yLabel: 'Initial residual',
                              series: historySeries,
                              caption:
                                  history?.coverage.state === 'complete'
                                      ? 'Solver log samples.'
                                      : 'Available samples from the first bounded log page.'
                          }
                      }
                    : {}),
                methods: [
                    { id: 'solver', label: 'Solver', detail: `${solver ?? 'OpenFOAM'} on the saved attempt` },
                    { id: 'fields', label: 'Field extraction', detail: 'Saved-run native field reader' }
                ],
                ...(benchmark === undefined ? {} : { benchmark: benchmarkReportEvidence(benchmark) }),
                ...(thermal?.evaluation === undefined ? {} : { thermalBenchmark: thermalBenchmarkReportEvidence(thermal.evaluation) }),
                ...(thermal?.budget === undefined ? {} : { thermalBudget: thermalBudgetReportEvidence(thermal.budget) }),
                ...(thermal?.energy === undefined ? {} : { thermalEnergyBudget: thermalEnergyBudgetReportEvidence(thermal.energy) }),
                evidence: [
                    { path: 'input.json', role: 'input' },
                    ...(saved.evidence?.references ?? []).filter(({ path }) => path !== 'input.json'),
                    ...mesh.checks.flatMap(({ source }) => (source ? [{ path: source, role: 'log' as const }] : []))
                ],
                gaps
            };
            const { html, json } = buildEngineeringReport(payload);
            const result = await this.frontendService.writeEngineeringReport({ projectFile, runId: saved.id, html, json });
            if (!result.success || result.htmlPath === undefined || result.jsonPath === undefined) {
                throw new Error(result.findings[0]?.message ?? 'The report could not be written.');
            }
            if (!current()) {
                return;
            }
            this.engineeringReportArtifacts = { html: result.htmlPath, json: result.jsonPath };
            this.engineeringReportOwner = owner;
        } catch (error) {
            if (current()) {
                this.engineeringReportError = this.errorMessage(error);
            }
        } finally {
            this.engineeringReportBusy = false;
            this.refresh();
        }
    }

    /** Portable HTML/JSON engineering report for the selected attempt. */
    protected renderEngineeringReportCard(saved: SavedFfnRun | undefined): React.ReactNode {
        if (saved === undefined || saved.id === 'external') {
            return null;
        }
        const coverage = runFieldCoverage(this.fieldRunId === saved.id ? this.fieldInventory : undefined);
        const gaps: OpenFOAMReportGap[] = [];
        if (saved.solver === 'icoFoam' && this.activeBenchmark?.evaluation === undefined) {
            gaps.push({ id: 'benchmark', label: 'Benchmark', detail: 'No channel benchmark evaluation is recorded for this attempt.' });
        }
        if (saved.solver === 'chtMultiRegionFoam' && this.activeThermal?.evaluation === undefined) {
            gaps.push({
                id: 'thermal-benchmark',
                label: 'Thermal benchmark',
                detail: 'Evaluate the two-layer conduction benchmark before exporting it.'
            });
        }
        if ((saved.solver === 'buoyantPimpleFoam' || saved.solver === 'chtMultiRegionFoam') && this.activeThermal?.budget === undefined) {
            gaps.push({
                id: 'thermal-budget',
                label: 'Heat budget',
                detail: 'Evaluate the heat budget before exporting it.'
            });
        }
        if (coverage.writes === 0) {
            gaps.push({ id: 'fields', label: 'Fields', detail: 'No local written fields were inspected for this attempt.' });
        }
        const artifacts = this.engineeringReportOwner === this.attemptEvidenceKey(saved) ? this.engineeringReportArtifacts : undefined;
        return (
            <OpenFOAMEngineeringReportCard
                summary={`Freeze the reviewed attempt, outcomes, mesh checks, and available benchmark evidence for ${savedRunLabel(saved)}.`}
                gaps={gaps}
                {...(artifacts === undefined ? {} : { artifacts })}
                busy={this.engineeringReportBusy}
                error={this.engineeringReportError}
                onExport={() => void this.exportEngineeringReportNow()}
                open={(file) => void this.openArtifact(file)}
            />
        );
    }

    protected renderSweepsTab(): React.ReactNode {
        const sweep = this.selectedSweep();
        const parameter = sweep?.parameter ?? this.sweepDraft?.parameter;
        const rows: FfnSweepVariant[] =
            sweep?.variants ?? this.sweepDraft?.values.map((value, position) => ({ index: position + 1, value, attempts: [] })) ?? [];
        return (
            <div className="openfoam-tab-stack">
                <NukeSection title="Sweep planner" icon="beaker" className="openfoam-section">
                    {this.savedSweeps.length > 0 && (
                        <NukeFormRow label="Sweep">
                            <NukeSelect
                                ariaLabel="Sweep"
                                value={sweep?.id ?? ''}
                                options={[
                                    { value: '', label: 'New sweep' },
                                    ...this.savedSweeps.map((saved) => ({
                                        value: saved.id,
                                        label:
                                            OPENFOAM_SWEEP_PARAMETERS[saved.parameter].label +
                                            ' · ' +
                                            new Date(saved.createdAt).toLocaleString()
                                    }))
                                ]}
                                disabled={this.sweepBusy || this.sweepSaving || this.sweepExporting}
                                onChange={(id) => {
                                    this.selectedSweepId = id;
                                    this.meshStudyForAi = undefined;
                                    this.sweepError = undefined;
                                    this.refresh();
                                    void this.refreshSweeps();
                                }}
                            />
                        </NukeFormRow>
                    )}
                    {sweep ? this.renderSavedSweepControls(sweep) : this.renderSweepDraft()}
                    {this.sweepStorageFindings.length > 0 && this.renderFindings(this.sweepStorageFindings, 'Saved sweep findings')}
                    {this.sweepError && (
                        <p className="openfoam-error" role="alert">
                            {this.sweepError}
                        </p>
                    )}
                </NukeSection>
                {parameter && rows.length > 0 && this.renderSweepComparison(parameter, rows, sweep)}
                {sweep?.customSolver && this.projectFile() && this.customProject?.kind === 'custom' && (
                    <OpenFOAMSweepVerification
                        key={`${this.projectFile()}:${sweep.id}`}
                        projectFile={this.projectFile()!}
                        sweep={sweep}
                        samples={this.customProject.sampling ?? []}
                        service={this.frontendService}
                        running={this.sweepBusy}
                        refresh={() => this.refreshSweeps()}
                        inspect={(metric, row) => this.inspectVerificationWrite(metric, row)}
                        open={(file) => this.openArtifact(file)}
                        onStudy={(study) => {
                            this.meshStudyForAi = study;
                            this.refresh();
                        }}
                    />
                )}
                {this.meshStudyForAi !== undefined && this.meshStudyForAi.sweepId === sweep?.id && this.askAi.canAskNukeAi() && (
                    <div className="openfoam-action-row">
                        <button type="button" className="theia-button secondary" onClick={() => void this.askAboutMeshStudy()}>
                            Explain this mesh study with NukeAI
                        </button>
                    </div>
                )}
                {sweep && this.askAiActions.some(({ id }) => id === OPENFOAM_EXPLAIN_SWEEP_PROMPT_ACTION) && (
                    <div className="openfoam-action-row">
                        <button type="button" className="theia-button secondary" onClick={() => void this.askAboutSweep()}>
                            Explain this sweep with NukeAI
                        </button>
                    </div>
                )}
            </div>
        );
    }

    protected renderSweepComparison(
        parameter: OpenFOAMSweepParameter,
        rows: readonly FfnSweepVariant[],
        sweep: SavedFfnSweep | undefined
    ): React.ReactNode {
        const { label, unit, templateId } = OPENFOAM_SWEEP_PARAMETERS[parameter];
        const cfd = templateId === 'custom';
        const cfdColumns = [
            { field: 'time', label: 'Sample time (s)' },
            { field: 'pressureDrop', label: 'Pressure drop (Pa)' },
            { field: 'outletTemperature', label: 'Outlet temperature (K)' },
            { field: 'peakTemperature', label: 'Peak temperature (K)' }
        ] as const;
        return (
            <NukeSection title="Sweep comparison" icon="table" className="openfoam-section">
                {sweep?.baselineIndex !== undefined && (
                    <p className="openfoam-hint">
                        Deltas compare against variant {sweep.baselineIndex}, the first successful variant with a reported k-eff.
                    </p>
                )}
                <div className="openfoam-table-scroll" tabIndex={0} aria-label="Sweep comparison">
                    <table className="openfoam-table openfoam-sweep-table">
                        <caption className="openfoam-table-caption">{label} sweep results</caption>
                        <thead>
                            <tr>
                                <th scope="col">Variant</th>
                                <th scope="col">{unit ? 'Value (' + unit + ')' : 'Value'}</th>
                                <th scope="col">Status</th>
                                {cfd ? (
                                    cfdColumns.map(({ field, label }) => (
                                        <th key={field} scope="col">
                                            {label}
                                        </th>
                                    ))
                                ) : (
                                    <>
                                        <th scope="col">k-eff</th>
                                        <th scope="col">Power (reported)</th>
                                        <th scope="col">Δk-eff</th>
                                    </>
                                )}
                                {sweep && <th scope="col">Attempts</th>}
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((row) => {
                                const attempt = row.attempts.at(-1);
                                const status = attempt?.status ?? 'queued';
                                return (
                                    <tr key={row.index}>
                                        <th scope="row">Variant {row.index}</th>
                                        <td>{formatSweepValue(row.value)}</td>
                                        <td>
                                            <NukeBadge className={'openfoam-tone-' + sweepStatusTone(status)}>
                                                {sweepStatusLabel(status)}
                                            </NukeBadge>
                                            {attempt?.error && <span className="openfoam-sweep-row-error">{attempt.error}</span>}
                                        </td>
                                        {cfd ? (
                                            cfdColumns.map(({ field }) => (
                                                <td key={field}>{attempt?.cfdMetrics?.[field]?.toPrecision(7) ?? '—'}</td>
                                            ))
                                        ) : (
                                            <>
                                                <td>{formatKeff(attempt?.keff)}</td>
                                                <td>{formatPower(attempt?.power)}</td>
                                                <td>{formatSweepDeltaKeff(row.deltaKeff)}</td>
                                            </>
                                        )}
                                        {sweep && (
                                            <td>
                                                <div className="openfoam-sweep-actions">
                                                    {row.attempts.map((entry, index) => (
                                                        <button
                                                            key={entry.runId}
                                                            type="button"
                                                            className="theia-button secondary"
                                                            onClick={() => this.openSweepAttempt(entry.runId)}
                                                        >
                                                            Attempt {index + 1} · {sweepStatusLabel(entry.status)}
                                                        </button>
                                                    ))}
                                                </div>
                                            </td>
                                        )}
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            </NukeSection>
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
            <div role={hasError ? 'alert' : 'status'}>
                <ul className={`openfoam-findings${hasError ? ' has-error' : ''}`} aria-label={label}>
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
            </div>
        );
    }
}
