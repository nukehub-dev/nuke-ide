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
import { injectable, inject, postConstruct } from '@theia/core/shared/inversify';
import { ReactWidget } from '@theia/core/lib/browser/widgets/react-widget';
import { ApplicationShell } from '@theia/core/lib/browser/shell/application-shell';
import { WidgetManager } from '@theia/core/lib/browser/widget-manager';
import { FileUri } from '@theia/core/lib/common/file-uri';
import { NativeSurfaceSelectionWidget } from 'nuke-visualizer/lib/browser/output-viewer/native-surface-selection-widget';
import { NativeFieldSeriesWidget } from 'nuke-visualizer/lib/browser/output-viewer/native-field-series-widget';
import { alignSeriesComparison } from 'nuke-visualizer/lib/browser/output-viewer/native-field-series';
import type { NativeSeriesPlacementHit } from 'nuke-visualizer/lib/browser/output-viewer/native-field-series';
import { VisualizerComparisonContribution } from 'nuke-visualizer/lib/browser/contributions/visualizer-comparison-contribution';
import { ConfirmDialog, SingleTextInputDialog } from '@theia/core/lib/browser/dialogs';
import { OpenerService } from '@theia/core/lib/browser/opener-service';
import { PreferenceService } from '@theia/core/lib/common/preferences';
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
import { NukeCoreService, NukeCoreStatusBarVisibility, NukeCoreStatusBarVisibilityService, NukeEnvironment } from 'nuke-core/lib/common';
import type { NukeContextRunState } from 'nuke-core/lib/common/nuke-capability-protocol';
import {
    NukeAskAiButton,
    NukeAskAiMenu,
    NukeBadge,
    NukeCheckbox,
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
import { OPENFOAM_CREATE_PROJECT_PROMPT_ACTION } from '../capabilities/openfoam-prompt-actions';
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
    nuclearSourceCards,
    OPENFOAM_DASHBOARD_TABS,
    openfoamInstallCommand,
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
import {
    createRunStreamSnapshot,
    isTerminalStreamStatus,
    reduceRunEvents,
    streamLogText,
    streamResiduals,
    summaryFromRun
} from './openfoam-run-stream';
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
import { createRunViewerSource, runViewerQuantityId, runViewerSelection } from './openfoam-run-viewer-source';
import {
    OPENFOAM_RESULTS_VIEWS,
    filterSavedRuns,
    normalizeRunName,
    pinnedRun,
    preferredRun,
    runCanPin,
    runFieldCoverage,
    runOrigin,
    savedRunLabel
} from './openfoam-results-model';
import type { OpenFOAMResultsView } from './openfoam-results-model';
import type { OpenFOAMResultsPreferences } from '../../common/openfoam-results';
import { generateUuid } from '@theia/core/lib/common/uuid';
import { OpenFOAMPatchHistory } from './openfoam-patch-history';
import { OpenFOAMRunSampling } from './openfoam-run-sampling';
import { OpenFOAMRunPatchMeasurement } from './openfoam-run-measurements';
import { convertSampleVector, dominantAxisNormal, sampleTimes } from './openfoam-sampling-model';
import type { SampleDraft } from './openfoam-sampling-model';
import { OpenFOAMInterfaceHistory } from './openfoam-interface-history';
import { OpenFOAMRemoteJobs } from './openfoam-remote-jobs';
import type { OpenFOAMRemoteJobsHandle } from './openfoam-remote-jobs';
import { OpenFOAMModelMetricsSection } from './openfoam-model-metrics-section';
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

/** Inline status message shown under the header. */
interface StatusMessage {
    tone: 'info' | 'error';
    text: string;
}

/** Quick-pick item carrying one environment. */
interface EnvironmentPickItem extends QuickPickItem {
    environment: NukeEnvironment;
}

/** First defined, finite number in a fallback chain. */
function firstFinite(...values: readonly (number | undefined)[]): number | undefined {
    return values.find((value): value is number => typeof value === 'number' && Number.isFinite(value));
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

    @inject(ClipboardService)
    protected readonly clipboard: ClipboardService;

    @inject(CommandRegistry)
    protected readonly commands: CommandRegistry;

    @inject(PreferenceService)
    protected readonly preferences!: PreferenceService;

    @inject(QuickPickService)
    protected readonly quickPick: QuickPickService;

    @inject(NukeCoreService)
    protected readonly nukeCore: NukeCoreService;

    @inject(NukeCoreStatusBarVisibility)
    protected readonly statusBarVisibility: NukeCoreStatusBarVisibilityService;

    @inject(OpenFOAMToolchainStatusService)
    protected readonly toolchainStatus: OpenFOAMToolchainStatusService;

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
    protected runTimer?: number;
    protected runHistory: OpenFOAMRunHistoryEntry[] = [];
    protected selectedRunId?: string;

    /** Streamed run job state. */
    protected streamJobId?: string;
    protected streamActive = false;
    protected streamCancelling = false;
    protected streamPollTimer?: number;
    protected streamPollFailures = 0;
    protected streamNextSequence = 0;
    protected streamSnapshot: OpenFOAMRunStreamSnapshot = createRunStreamSnapshot();
    protected streamEntryId?: string;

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
    /** Viewer currently armed for placement. */
    private placementWidget?: NativeFieldSeriesWidget;
    /** Project, attempt, mode and field revision a placement callback may edit. */
    private placementScope?: { projectFile: string; runId: string; request: number; mode: 'point' | 'plane' };
    /** Per-attempt notes editor; reset when the selected attempt changes. */
    protected runNotesDraft?: { runId: string; value: string };
    protected runDisplayBusy = false;
    /** Attempt-list filter by display name, status, or solver. */
    protected attemptFilter = '';

    protected sweepParameter?: OpenFOAMSweepParameter;
    protected sweepValues = '';
    protected sweepDraft?: { parameter: OpenFOAMSweepParameter; values: number[] };
    protected savedSweeps: SavedFfnSweep[] = [];
    protected selectedSweepId?: string;
    protected sweepFindings: FfnFinding[] = [];
    protected sweepStorageFindings: FfnFinding[] = [];
    protected sweepError?: string;
    protected sweepBusy = false;
    protected sweepStopRequested = false;
    protected sweepSaving = false;
    protected sweepExporting = false;
    protected sweepCancelling = false;
    protected sweepRequest = 0;
    protected sweepOperation = 0;
    protected sweepRefreshTimer?: number;

    /** Short inline status shared by all actions. */
    protected statusMessage?: StatusMessage;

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
                this.refresh();
            })
        );
        this.toDispose.push(
            this.stateManager.onProjectPathChange(() => {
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
                this.runNotesDraft = undefined;
                this.resultsView = 'overview';
                this.savedRunsRequest++;
                this.savedRuns = [];
                this.savedRunFindings = [];
                this.selectedSavedRunId = undefined;
                if (this.activeTab === 'results') {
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
        this.toDispose.push(this.stateManager.onRecentProjectsChange(() => this.refresh()));
        this.toDispose.push(this.uiContext.onSessionReset(() => this.resetProjectScopedState()));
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
        this.clearBoundaryPreview();
        this.dashboardActive = false;
        this.uiContext.publish({ dashboardVisible: false });
        this.toolchainStatus.setDashboardVisible(false);
        this.statusBarVisibilityHandle?.dispose();
        this.statusBarVisibilityHandle = undefined;
        this.stopRunTimer();
        this.stopStreamPolling();
        this.resetSweeps();
        if (this.streamJobId !== undefined) {
            void this.frontendService.cancelRun({ jobId: this.streamJobId }).catch(() => undefined);
        }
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
        const activeJobId = this.streamJobId;
        if (activeJobId !== undefined) {
            void this.frontendService.cancelRun({ jobId: activeJobId }).catch(() => undefined);
        }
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
        this.externalInspection = undefined;
        this.handoffOpen = false;
        this.handoffPrefill = undefined;
        this.statusMessage = undefined;
        this.quickStartNotice = undefined;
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
        if (!this.stateManager.hasProject || this.customProject) {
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
        this.uiContext.publish({
            dashboardVisible: true,
            activeTab: { id: tab.id, label: tab.label },
            runState,
            validationSummary: {
                errors: validation.filter((finding) => finding.severity === 'error').length,
                warnings: validation.filter((finding) => finding.severity === 'warning').length,
                valid: !validation.some((finding) => finding.severity === 'error')
            },
            templateId: this.activeTemplateId,
            ...(this.projectFile() === undefined ? {} : { projectFile: this.projectFile() }),
            dirty: this.stateManager.dirty,
            environmentReady: this.activeEnvironment?.ready === true,
            environmentMissing: this.activeEnvironment?.missing ?? [],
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
                          custom.solver === 'buoyantPimpleFoam' &&
                          custom.mesh?.kind === 'block')
              )
            : OPENFOAM_DASHBOARD_TABS;
    }

    public showTab(tabId: OpenFOAMDashboardTabId): void {
        if (!this.availableTabs().some((tab) => tab.id === tabId)) {
            return;
        }
        this.activeTab = tabId;
        if (tabId === 'results') {
            void this.loadSavedRuns();
        }
        if (tabId === 'sweeps' && !this.sweepBusy) {
            void this.refreshSweeps();
        }
        this.refresh();
        window.requestAnimationFrame(() => this.tabContentRef.current?.scrollTo({ top: 0 }));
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

    /** Copy the source-install command for the selected environment. */
    protected async copyInstallCommand(): Promise<void> {
        try {
            await this.clipboard.writeText(openfoamInstallCommand(this.environment));
            this.statusMessage = { tone: 'info', text: 'Copied the foamForNuclear source-install commands.' };
        } catch (error) {
            this.statusMessage = { tone: 'error', text: `Could not copy the install command: ${this.errorMessage(error)}` };
        }
        this.refresh();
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
            start = undefined;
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
        const reason = start?.error ?? 'Streamed solver progress is unavailable.';
        await this.runBlockingFallback(request, entryId, reason);
    }

    protected async continueCustomRun(runId: string, timeId: string): Promise<void> {
        const start = Number(timeId);
        const end = await new SingleTextInputDialog({
            title: `Continue the run from ${timeId} s`,
            placeholder: 'New end time (s)',
            confirmButtonLabel: 'Run continuation',
            validate: (value) =>
                Number.isFinite(Number(value)) && Number(value) > start ? true : 'Enter a time later than the selected time.'
        }).open();
        if (end !== undefined) {
            this.showTab('run');
            await this.runGuidedCase({ runId, timeId, endTime: Number(end) });
        }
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
        this.stopStreamPolling();
        if (!this.streamActive) {
            return;
        }
        this.streamPollTimer = window.setTimeout(() => void this.pollRunStream(), 600);
    }

    /** Poll once and either reschedule or finish the run. */
    protected async pollRunStream(): Promise<void> {
        const jobId = this.streamJobId;
        if (jobId === undefined || !this.streamActive) {
            return;
        }
        let result: RunFfnStreamEventsResult;
        try {
            result = await this.frontendService.runCaseStreamEvents({ jobId, after: this.streamNextSequence });
        } catch (error) {
            if (this.streamJobId === jobId) {
                this.handleStreamPollFailure(error);
            }
            return;
        }
        if (this.streamJobId !== jobId) {
            return;
        }
        const hadFailures = this.streamPollFailures > 0;
        this.streamPollFailures = 0;
        this.applyStreamEvents(result.events);
        this.streamNextSequence = Math.max(this.streamNextSequence, result.nextSequence);
        if (hadFailures) {
            this.statusMessage = { tone: 'info', text: 'Live progress restored.' };
        }
        if (result.success && (result.hasMore || !isTerminalStreamStatus(result.status))) {
            this.scheduleStreamPoll();
            this.refresh();
            return;
        }
        this.finishRunStream(result, jobId);
    }

    /**
     * Retry transient poll failures, then stop and cancel the job.
     *
     * After the retry budget is exhausted the UI stops claiming live progress,
     * records the failure, and signals the backend so the solver does not keep
     * running unattended.
     */
    protected handleStreamPollFailure(error: unknown): void {
        this.streamPollFailures += 1;
        if (this.streamPollFailures < 3 && this.streamActive) {
            this.statusMessage = {
                tone: 'info',
                text: `Live progress is temporarily unavailable (${this.errorMessage(error)}); retrying…`
            };
            this.scheduleStreamPoll();
            this.refresh();
            return;
        }
        const jobId = this.streamJobId;
        const message = `Live progress is unavailable; the streamed run was stopped. ${this.errorMessage(error)}`;
        this.streamActive = false;
        this.streamCancelling = false;
        this.streamJobId = undefined;
        this.stopStreamPolling();
        this.stopRunTimer();
        this.runBusy = false;
        const failed: RunFfnCaseResult = {
            success: false,
            ...(this.streamSnapshot.keff === undefined ? {} : { keff: this.streamSnapshot.keff }),
            ...(this.streamSnapshot.power === undefined ? {} : { power: this.streamSnapshot.power }),
            logTail: streamLogText(this.streamSnapshot),
            artifacts: [],
            findings: [],
            error: message
        };
        this.runResult = failed;
        this.finishRunHistory('failed', failed, message);
        if (jobId !== undefined) {
            void this.frontendService.cancelRun({ jobId }).catch(() => undefined);
        }
        this.statusMessage = { tone: 'error', text: message };
        this.refresh();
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
        this.stopRunTimer();
        this.runTimer = window.setInterval(() => this.refresh(), 1000);
    }

    protected stopRunTimer(): void {
        if (this.runTimer !== undefined) {
            window.clearInterval(this.runTimer);
            this.runTimer = undefined;
        }
    }

    /** Stop the stream polling timer without changing the job state. */
    protected stopStreamPolling(): void {
        if (this.streamPollTimer !== undefined) {
            window.clearTimeout(this.streamPollTimer);
            this.streamPollTimer = undefined;
        }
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
        const request = this.fieldRequest;
        try {
            const widget = await this.widgetManager.getOrCreateWidget<NativeFieldSeriesWidget>(NativeFieldSeriesWidget.ID, {
                id: `${NativeFieldSeriesWidget.ID}:${projectFile}:${run.id}`
            });
            if (this.isDisposed || request !== this.fieldRequest || this.projectFile() !== projectFile) {
                return;
            }
            widget.setSource(this.savedRunViewerSource(projectFile, run, inventory), runViewerSelection(field, time.id, region.id));
            if (!widget.isAttached) {
                await this.shell.addWidget(widget, { area: 'main' });
            }
            await this.shell.activateWidget(widget.id);
            if (widget.getProps().warpEnabled) {
                widget.applyProps({ warpEnabled: false });
                this.statusMessage = {
                    tone: 'info',
                    text: 'Warp deformation is off while placing so picks use unwarped mesh coordinates.'
                };
            }
            this.placementWidget = widget;
            this.placementScope = { projectFile, runId: run.id, request, mode };
            widget.setPlacement({
                mode,
                regionId: region.id,
                onPick: (hit) => this.applyPlacement(hit)
            });
        } catch (error) {
            this.fieldExportFindings = [{ code: 'openfoam.placement-open-failed', severity: 'error', message: this.errorMessage(error) }];
            this.refresh();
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
        const field =
            time?.fields.find((candidate) => runViewerQuantityId(candidate) === hit.quantityId) ??
            time?.fields.find(({ name }) => name === this.fieldSelection?.name);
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
        const existing = this.placementDraft;
        const reusable =
            existing !== undefined &&
            existing.kind === scope.mode &&
            existing.region === region.id &&
            sameSampleQuantity(existing.field, field) &&
            (scope.mode !== 'plane' || hit.reason === 'offset' || existing.kind === 'plane');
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
                      normal:
                          reusable && hit.reason === 'offset'
                              ? (existing as Extract<OpenFOAMSample, { kind: 'plane' }>).normal
                              : dominantAxisNormal(hit.normal ?? [1, 0, 0])
                  }
                : { ...location, kind: 'point' };
        this.placementDraft = sample;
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
            const { runs, findings } = await this.frontendService.listSavedRuns(projectFile);
            if (request !== this.savedRunsRequest || this.isDisposed) {
                return;
            }
            this.savedRuns = runs;
            this.savedRunFindings = findings;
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
        if (!this.hasSavedFields(run) || projectFile === undefined) {
            this.resetSavedFields();
            return;
        }
        const sameRun = this.fieldRunId === run.id;
        if (sameRun && !force) {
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

    protected async openSavedRunViewer(run: SavedFfnRun): Promise<void> {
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
            const widget = await this.widgetManager.getOrCreateWidget<NativeFieldSeriesWidget>(NativeFieldSeriesWidget.ID, {
                id: `${NativeFieldSeriesWidget.ID}:${projectFile}:${run.id}`
            });
            if (this.isDisposed || request !== this.fieldRequest) {
                return;
            }
            widget.setPlacement(undefined);
            widget.setSource(this.savedRunViewerSource(projectFile, run, inventory), runViewerSelection(field, time.id, region.id));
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
        return (
            <>
                <OpenFOAMRunSampling
                    key={projectFile + ':' + run.id}
                    projectFile={projectFile}
                    runId={run.id}
                    runLabel={savedRunLabel(run)}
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
                {selection !== undefined && (
                    <OpenFOAMRunPatchMeasurement
                        key={projectFile + ':' + run.id + ':patch'}
                        projectFile={projectFile}
                        runId={run.id}
                        region={selection.region}
                        timeId={selection.timeId}
                        fieldName={selection.name}
                        service={this.frontendService}
                    />
                )}
            </>
        );
    }

    private async compareSavedRun(run: SavedFfnRun): Promise<void> {
        const projectFile = this.projectFile();
        const inventory = this.fieldInventory;
        if (!projectFile || !inventory?.success || !inventory.regions.some(({ times }) => times.length) || this.fieldComparisonBusy) {
            return;
        }
        const request = this.fieldRequest;
        const current = () => request === this.fieldRequest && !this.isDisposed;
        this.fieldComparisonBusy = true;
        this.fieldExportFindings = [];
        this.refresh();
        try {
            const pinned = this.pinnedReferenceRun();
            const candidates = this.comparisonCandidates(run);
            const ordered =
                pinned && pinned.id !== run.id && candidates.some(({ id }) => id === pinned.id)
                    ? [pinned, ...candidates.filter(({ id }) => id !== pinned.id)]
                    : candidates;
            const picked = await this.quickPick.show(
                ordered.map((candidate) => ({
                    label: savedRunLabel(candidate),
                    description: candidate.id,
                    detail: candidate.id === pinned?.id ? 'Pinned reference' : candidate.status,
                    run: candidate
                })),
                { title: 'Compare in Visualizer', placeholder: 'Choose the second saved attempt' }
            );
            const other = picked?.run;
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
            const initial = alignSeriesComparison(...sources);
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
                    initial?.[index] ?? { timeId: source.steps[source.steps.length - 1].id, quantityId: source.initialQuantityId }
                );
            }
            if (!left.isAttached) {
                await this.shell.addWidget(left, { area: 'main' });
            }
            if (current()) {
                await this.visualizerComparison.startComparison([left, right]);
                left.pairWith(right);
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
        this.statusMessage = { tone: 'info', text: `Created ${request.name} from ${card.name}.` };
        this.refresh();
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
                if (result.success && !this.boundaryPreview?.boundaryArtifact) {
                    this.boundaryPreview = result;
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
            <OpenFOAMCustomCaseEditor
                key={state.metadata.created}
                state={state}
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
        );
    }

    protected renderCustomRun(reason?: string): React.ReactNode {
        const projectFile = this.projectFile();
        const draft = this.customProject?.kind === 'custom' ? this.customProject : undefined;
        const local = customReadiness({ action: 'local', probe: this.customProbe, draft });
        const remote = customReadiness({ action: 'remote', probe: this.customProbe, draft });
        return (
            <div className="openfoam-tab-stack">
                <NukeSection title="Run custom case" icon="play" className="openfoam-section">
                    <OpenFOAMReadiness
                        action="local"
                        readiness={local}
                        actions={{
                            onChoosePython: () => this.chooseProjectPython(),
                            onReviewSource: () => this.reviewOpenFoamSource(),
                            onCheckAgain: () => this.recheckCustomRuntime()
                        }}
                    />
                    {reason && local.state === 'ready' && <p className="openfoam-hint">{reason}</p>}
                    <div className="openfoam-form-footer">
                        <button
                            type="button"
                            className="theia-button secondary"
                            disabled={this.customProbe.state === 'checking'}
                            onClick={() => void this.checkCustomTools()}
                        >
                            Check custom tools
                        </button>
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
                            <button
                                type="button"
                                className="theia-button primary"
                                disabled={!!reason}
                                onClick={() => void this.runGuidedCase()}
                            >
                                Run case
                            </button>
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
                                this.selectedSavedRunId = runId;
                                // A downloaded write invalidates the local field inventory even while Run is
                                // active; the next Results visit must re-read the attempt.
                                this.fieldRequest++;
                                this.fieldRunId = undefined;
                                this.fieldInventory = undefined;
                                this.fieldSelection = undefined;
                            }
                            await this.loadSavedRuns();
                            if (runId && this.activeTab === 'results' && this.projectFile() === projectFile) {
                                await this.loadSavedFields(true);
                            }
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
                    <pre className="openfoam-log">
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

    /** Open one entry from the recent-project list. */
    protected async openRecentProject(projectPath: string): Promise<void> {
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
                return 'Open the authored heated case.';
            }
            return customReadinessReason(
                customReadiness({
                    action: 'local',
                    probe: this.customProbe,
                    mesh: { kind: 'block' },
                    solver: 'buoyantPimpleFoam',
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
                            {this.renderStatusMessage()}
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
        const recent = this.stateManager.recentProjects;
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
                        <Tooltip content="Open a .nuke-openfoam project" position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary icon-only openfoam-header-action"
                                aria-label="Open project"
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
                    <details className="openfoam-recent">
                        <summary aria-label="Recent projects">
                            <i className="codicon codicon-history" aria-hidden="true" />
                        </summary>
                        {recent.length === 0 ? (
                            <p className="openfoam-hint">No recent projects.</p>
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
                    </details>
                    <NukeAskAiMenu
                        actions={this.askAiActions}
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
    protected renderEnvironmentCard(): React.ReactNode {
        const status = this.activeEnvironment;
        const rows = environmentChecklist(status, this.activeSolver);
        const tone = environmentTone(status);
        return (
            <NukeSection title="Environment" icon="pulse" className="openfoam-section">
                <div className="openfoam-section-head">
                    <p className="openfoam-hint">
                        <NukeBadge className={`openfoam-tone-${tone}`}>{environmentLabel(status)}</NukeBadge>{' '}
                        {environmentMissingSummary(status)}
                    </p>
                    <div className="openfoam-action-row">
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
                        <Tooltip content="Copy the foamForNuclear source-install commands." position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary openfoam-action-button"
                                aria-label="Copy install command"
                                onClick={() => void this.copyInstallCommand()}
                            >
                                <i className="codicon codicon-copy" aria-hidden="true" />
                                <span className="openfoam-action-label">Copy install command</span>
                            </button>
                        </Tooltip>
                        <Tooltip content="Open the guided installation page." position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary openfoam-action-button"
                                aria-label="Open installation docs"
                                onClick={() => void this.openInstallationDocs()}
                            >
                                <i className="codicon codicon-book" aria-hidden="true" />
                                <span className="openfoam-action-label">Open installation docs</span>
                            </button>
                        </Tooltip>
                    </div>
                </div>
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

    /** Inline status line shared by the landing page and the tab panel. */
    protected renderStatusMessage(): React.ReactNode {
        if (this.statusMessage === undefined) {
            return null;
        }
        return (
            <p
                className={`openfoam-status ${this.statusMessage.tone === 'error' ? 'is-error' : 'is-info'}`}
                role={this.statusMessage.tone === 'error' ? 'alert' : 'status'}
            >
                {this.statusMessage.text}
            </p>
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
                {this.renderStatusMessage()}
                {this.landingShowEnvironment && <div className="openfoam-landing-environment">{this.renderEnvironmentCard()}</div>}
                <NukeEmptyState
                    iconNode={<span className="nuke-domain-icon-openfoam openfoam-empty-logo" aria-hidden="true" />}
                    title="No OpenFOAM project"
                    message="Start a blank project, choose a template, or open an existing case."
                    hint="Templates open pre-filled with mesh, nuclear data, boundary conditions, and run settings. Review the toolchain from the header Environment status before the first build."
                >
                    <button type="button" className="theia-button primary" onClick={() => this.openNewProjectDialog('blank')}>
                        Blank project
                    </button>
                    <Tooltip content="Choose a buildable template and name the project." position="bottom">
                        <button type="button" className="theia-button secondary" onClick={() => this.openNewProjectDialog()}>
                            <i className="codicon codicon-library" aria-hidden="true" />
                            Browse templates
                        </button>
                    </Tooltip>
                    <Tooltip content="Open an existing .nuke-openfoam project." position="bottom">
                        <button type="button" className="theia-button secondary" onClick={() => void this.openProject()}>
                            <i className="codicon codicon-folder-opened" aria-hidden="true" />
                            Open project
                        </button>
                    </Tooltip>
                    <button type="button" className="theia-button secondary" onClick={() => void this.openExternalCase()}>
                        Open case folder
                    </button>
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
                        <div id="openfoam-form-findings">{this.renderFindings(validation, 'Parameter findings')}</div>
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
        return (
            <div className="openfoam-tab-stack">
                <NukeSection title="Next step" icon="debug-start" className="openfoam-section">
                    {this.renderRunNextStep(step)}
                </NukeSection>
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
                            <pre className="openfoam-log" tabIndex={0} aria-label="Live solver log">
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
        const matches = filterSavedRuns(this.savedRuns, this.attemptFilter);
        const optionRuns = saved !== undefined && !matches.some(({ id }) => id === saved.id) ? [saved, ...matches] : matches;
        return (
            <NukeSection title="Saved attempt" icon="history" className="openfoam-section openfoam-results-attempt">
                {this.savedRuns.length > 4 && (
                    <NukeFormRow label="Find attempt">
                        <NukeSearchInput
                            value={this.attemptFilter}
                            onChange={(value) => {
                                this.attemptFilter = value;
                                this.refresh();
                            }}
                            placeholder="Name, status, or solver"
                            ariaLabel="Search saved attempts"
                            disabled={busy}
                        />
                    </NukeFormRow>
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
                {this.attemptFilter.trim().length > 0 && matches.length === 0 && (
                    <p className="openfoam-hint" role="status">
                        No attempts match “{this.attemptFilter.trim()}”.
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
                    {logFile !== undefined && (
                        <button className="theia-button secondary" type="button" onClick={() => void this.openArtifact(logFile)}>
                            Open solver log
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
