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
 * FESTIM dashboard widget.
 *
 * Single dashboard for full-physics cases: Mesh, Materials, Species &
 * Reactions, Sources & ICs, Boundary Conditions, Temperature & Heat,
 * Enclosures, Interfaces, Manifolds, Settings, Exports, and Results tabs
 * over the shared state manager. The widget never solves physics; generation
 * and runs go through the frontend service, and every edit commits a state
 * copy through the state manager.
 *
 * @module festim-studio/browser/widgets/festim-dashboard
 */

import type { CfdHandoffPrefill } from './tabs/cfd-handoff-dialog';
import * as React from '@theia/core/shared/react';
import * as path from 'path';
import { injectable, inject, optional, postConstruct } from '@theia/core/shared/inversify';
import { ReactWidget } from '@theia/core/lib/browser/widgets/react-widget';
import { ApplicationShell, WidgetManager } from '@theia/core/lib/browser';
import { OpenerService } from '@theia/core/lib/browser/opener-service';
import { MessageService } from '@theia/core/lib/common/message-service';
import { CommandRegistry } from '@theia/core/lib/common/command';
import { URI } from '@theia/core/lib/common/uri';
import { FileUri } from '@theia/core/lib/common/file-uri';
import { FileDialogService, OpenFileDialogProps, SaveFileDialogProps } from '@theia/filesystem/lib/browser';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { NukeCoreStatusBarVisibility, NukeCoreStatusBarVisibilityService } from 'nuke-core/lib/common';
import { NUKE_CAD_MESH_FOR_FESTIM_COMMAND, isNukeCadMeshHandoff, type NukeCadMeshHandoff } from 'nuke-core/lib/common';
import { NukeContextActionRegistry } from 'nuke-core/lib/common/nuke-context-action-protocol';
import { NukeUndoService } from 'nuke-core/lib/browser/capabilities/nuke-undo-service';
import { NukeAskAiButton, NukeEmptyState, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type { NukeAskAiActionLike } from 'nuke-essentials/lib/theme/browser/components';
import { FestimProjectFile, FestimState, FestimValidationResult, validateFestimState } from '../../../common/festim-state-schema';
import type {
    CfdHandoffApplyResult,
    CfdHandoffPreviewResult,
    CfdHandoffRequest,
    OpenMcHandoffApplyRequest,
    OpenMcHandoffApplyResult,
    OpenMcHandoffPreviewRequest,
    OpenMcHandoffPreviewResult
} from '../../../common/festim-protocol';
import { migrateProjectFile } from '../../../common/festim-state-migration';
import {
    FESTIM_PROJECT_TEMPLATE_DEFINITIONS,
    FestimProjectTemplateType,
    templateRequiresBundledMesh
} from '../../../common/project-templates';
import { buildFestimCadMeshProject } from '../../../common/cad-mesh-import';
import { adoptUnsavedFestimProject, materializeBundledFestimMesh, rewriteBundledMeshPaths } from '../../festim-project-support';
import { FestimActiveCase } from '../../capabilities/festim-capabilities';
import { FestimAiReviewService } from '../../capabilities/festim-ai-review-service';
import type { FestimRunPlanDisplay, FestimRunPlanExecution, FestimRunPlanExecutionResult } from '../../capabilities/festim-run-plan';
import {
    FESTIM_CREATE_PROJECT_PROMPT_ACTION,
    FESTIM_EXPLAIN_CAD_IMPORT_PROMPT_ACTION,
    FESTIM_EXPLAIN_CFD_IMPORT_PROMPT_ACTION
} from '../../capabilities/festim-prompt-actions';
import { FestimCfdExplainContextService } from '../../capabilities/festim-cfd-explain-context';
import { FestimCadExplainContextService } from '../../capabilities/festim-cad-explain-context';
import { buildCadExplainEvidence } from '../../capabilities/festim-cad-explain-model';
import { FestimUiContextService } from '../../capabilities/festim-ui-context-service';
import { FestimStateManager } from '../../festim-state-manager';
import { FestimEnvironmentService } from '../../festim-environment-service';
import { FestimFrontendService } from '../../festim-frontend-service';
import { FESTIM_DASHBOARD_TABS, FestimDashboardTabId } from './tabs/tab-registry';
import { FestimFindingTarget, FestimTabBadgeCount, badgeCounts } from './tabs/validation-navigation';
import { MeshTab } from './tabs/mesh-tab';
import { MaterialsTab } from './tabs/materials-tab';
import { SpeciesReactionsTab } from './tabs/species-reactions-tab';
import { SourcesIcsTab } from './tabs/sources-ics-tab';
import { BoundaryConditionsTab } from './tabs/boundary-conditions-tab';
import { DriftTab } from './tabs/drift-tab';
import { TemperatureHeatTab } from './tabs/temperature-heat-tab';
import { EnclosuresTab } from './tabs/enclosures-tab';
import { InterfacesTab } from './tabs/interfaces-tab';
import { ManifoldsTab } from './tabs/manifolds-tab';
import { SettingsTab } from './tabs/settings-tab';
import { ExportsTab } from './tabs/exports-tab';
import { ResultsTab, ResultsTabHandle } from './tabs/results-tab';
import { NewProjectDialog, NewProjectRequest, buildNewProjectState } from '../new-project/new-project-dialog';
import { FESTIM_DASHBOARD_WIDGET_ID } from './dashboard-widget-id';
import type { OpenMcHandoffCommandArgs } from '../../../common/openmc-handoff-command';
import { OpenMcHandoffDialog, type OpenMcHandoffFileKind } from './tabs/openmc-handoff-dialog';
import { CfdHandoffDialog } from './tabs/cfd-handoff-dialog';
import { removeCfdImport as buildCfdImportRemoval } from './tabs/cfd-handoff-model';
import '../../icons/festim-icon-classes.css';
import '../shared/festim-widget.css';
import './festim-dashboard.css';
import '../new-project/new-project.css';

/** Compact badge text; very large counts stay inside the reserved pill width. */
function formatTabBadgeCount(count: number): string {
    return count > 99 ? '99+' : String(count);
}

/** Internal nuke-cad command id (string only: FESTIM never imports nuke-cad). */
const NUKE_CAD_SELECT_REGIONS_COMMAND = 'nuke.cad.selectRegions';

/** Result shape of the internal nuke-cad selection command. */
interface FestimCadSelectRegionsResult {
    success: boolean;
    selected?: number[];
    error?: string;
}

/** File URI for a persisted CAD source path (also accepts an explicit file/scheme URI). */
function cadSourceUri(source: string): URI {
    return /^file:/i.test(source) || /^[a-z][a-z0-9+.-]*:\/\//i.test(source) ? new URI(source) : FileUri.create(source);
}

/** Accessible tab name that keeps the visible label and appends the finding counts. */
function tabFindingSummary(counts: FestimTabBadgeCount): string {
    const parts: string[] = [];
    if (counts.errors > 0) {
        parts.push(`${counts.errors} error${counts.errors === 1 ? '' : 's'}`);
    }
    if (counts.warnings > 0) {
        parts.push(`${counts.warnings} warning${counts.warnings === 1 ? '' : 's'}`);
    }
    return parts.join(', ');
}

function tabAccessibleLabel(label: string, counts: FestimTabBadgeCount): string {
    const summary = tabFindingSummary(counts);
    return summary.length > 0 ? `${label}, ${summary}` : label;
}

/** Tooltip text that explains why the tab is badged. */
function tabBadgeTooltip(label: string, counts: FestimTabBadgeCount): string {
    const summary = tabFindingSummary(counts);
    return summary.length > 0 ? `${label} — ${summary}` : label;
}

/** Unique id prefix per dashboard instance so tab/tabpanel ids never collide. */
let dashboardDomIdCounter = 0;
function nextDashboardDomIdPrefix(): string {
    dashboardDomIdCounter += 1;
    return `festim-dashboard-${dashboardDomIdCounter}`;
}

@injectable()
export class FestimDashboardWidget extends ReactWidget {
    static readonly ID = FESTIM_DASHBOARD_WIDGET_ID;
    static readonly LABEL = 'FESTIM Studio';

    @inject(MessageService)
    protected readonly messageService: MessageService;

    @inject(WidgetManager)
    protected readonly widgetManager: WidgetManager;

    @inject(ApplicationShell)
    protected readonly shell: ApplicationShell;

    @inject(FestimActiveCase)
    protected readonly activeCase: FestimActiveCase;

    @inject(FestimStateManager)
    protected readonly stateManager: FestimStateManager;

    @inject(FestimAiReviewService)
    protected readonly aiReviewService: FestimAiReviewService;

    @inject(FestimCfdExplainContextService)
    @optional()
    protected readonly cfdExplainContext?: FestimCfdExplainContextService;

    @inject(FestimCadExplainContextService)
    @optional()
    protected readonly cadExplainContext?: FestimCadExplainContextService;

    @inject(FestimUiContextService)
    protected readonly uiContext: FestimUiContextService;

    @inject(FestimFrontendService)
    protected readonly frontendService: FestimFrontendService;

    @inject(FestimEnvironmentService)
    protected readonly environmentService: FestimEnvironmentService;

    @inject(NukeContextActionRegistry)
    protected readonly contextActions: NukeContextActionRegistry;

    @inject(CommandRegistry)
    protected readonly commands: CommandRegistry;

    @inject(FileService)
    protected readonly fileService: FileService;

    @inject(OpenerService)
    protected readonly openerService!: OpenerService;

    @inject(FileDialogService)
    protected readonly fileDialogService: FileDialogService;

    @inject(WorkspaceService)
    protected readonly workspaceService: WorkspaceService;

    @inject(NukeCoreStatusBarVisibility)
    protected readonly statusBarVisibility: NukeCoreStatusBarVisibilityService;

    @inject(NukeUndoService)
    @optional()
    protected readonly undoService?: NukeUndoService;

    /** Environment status-bar claim held while the dashboard is visible. */
    private statusBarVisibilityHandle?: { dispose: () => void };

    private activeTab: FestimDashboardTabId = 'mesh';
    /** New-project template picker visibility. */
    private showNewProjectDialog = false;
    /** OpenMC handoff dialog arguments; undefined when the dialog is closed. */
    private openMcHandoffDialog?: OpenMcHandoffCommandArgs;
    /** Whether the same-mesh CFD field handoff dialog is open. */
    private cfdHandoffOpen = false;
    private cfdHandoffPrefill?: CfdHandoffPrefill;
    private cfdDialogRevision = 0;
    /** Whether the quick-start guide was dismissed for this session. */
    private quickStartDismissed = false;
    /** Inline project-name editing state. */
    private editingProjectName = false;
    private projectNameDraft = '';
    private projectDescriptionDraft = '';
    /** Resolved FESTIM prompt actions available in the current context. */
    private askAiActions: readonly NukeAskAiActionLike[] = [];
    /** Signature of the last resolved action list, used to skip redundant renders. */
    private askAiActionsKey = '';
    /** Whether a FESTIM job is running; header actions sync to it. */
    private runActive = false;
    /** Whether Results owns an in-memory queue; keeps the tab mounted across switches. */
    private queueActive = false;
    /** Signature of the validation findings the user dismissed; a different signature re-shows the banner. */
    private dismissedFindingsSignature?: string;
    /** Scroll container for tab content; switching tabs resets it to the top. */
    private readonly tabContentRef = React.createRef<HTMLDivElement>();
    /** Unique DOM id prefix for the WAI-ARIA tablist/tabpanel wiring. */
    private readonly domIdPrefix = nextDashboardDomIdPrefix();
    /** Results tab handle used by the tab-bar toolbar commands. */
    private readonly resultsRef = React.createRef<ResultsTabHandle>();
    /** Focus request attached when the Results preview commits. */
    private modelPreviewRef?: React.RefCallback<HTMLPreElement>;
    /** Finding target applied after the next render; cleared once focus lands. */
    private pendingFindingFocus?: FestimFindingTarget;
    /** Cached CAD-source existence check; keyed by the persisted source string. */
    private cadSourceCheck?: { source: string; exists: boolean };
    /** Source currently being probed (deduplicates edits while the probe runs). */
    private cadSourcePending?: string;
    /** Invalidate late file probes when the source or project changes. */
    private cadSourceCheckGeneration = 0;

    constructor() {
        super();
        this.scrollOptions = undefined;
    }

    @postConstruct()
    protected init(): void {
        this.id = FestimDashboardWidget.ID;
        this.title.label = FestimDashboardWidget.LABEL;
        this.title.closable = true;
        this.title.iconClass = 'nuke-domain-icon-festim';
        void this.environmentService.initialize();
        this.toDispose.push(
            this.activeCase.onDidChange(() => {
                this.updateTitle();
                this.update();
            })
        );
        this.toDispose.push(
            this.stateManager.onStateChange(() => {
                this.updateTitle();
                this.update();
            })
        );
        this.toDispose.push(
            this.stateManager.onStateReload((reloaded) => {
                // CAD import evidence describes one imported case; drop it when a
                // reload carries a different case identity (open/create/adopt).
                const cadEvidence = this.cadExplainContext?.getEvidence();
                if (
                    cadEvidence !== undefined &&
                    cadEvidence.caseCreated !== undefined &&
                    reloaded.metadata.created !== cadEvidence.caseCreated
                ) {
                    this.cadExplainContext?.clear();
                }
                this.updateTitle();
                this.update();
            })
        );
        this.toDispose.push(
            this.stateManager.onProjectPathChange(() => {
                this.updateTitle();
                this.update();
            })
        );
        this.toDispose.push(
            this.stateManager.onDirtyChange(() => {
                this.updateTitle();
                this.update();
            })
        );
        this.updateTitle();
        this.activateTab(this.activeTab);
        this.toDispose.push(this.aiReviewService.onDidChangeAskAiActions(() => void this.refreshAskAiActions()));
        void this.refreshAskAiActions();
        this.update();
    }

    /**
     * Activate one dashboard tab and publish its label as the neutral active
     * tab. Leaving Results clears the finding path/selection it published.
     */
    private activateTab(tabId: FestimDashboardTabId): void {
        this.modelPreviewRef = undefined;
        this.activeTab = tabId;
        const tab = FESTIM_DASHBOARD_TABS.find((entry) => entry.id === tabId);
        this.uiContext.setActiveTab({ id: tabId, ...(tab !== undefined ? { label: tab.label } : {}) });
        if (tabId !== 'results') {
            this.uiContext.setActivePath(undefined);
            this.uiContext.setSelection(undefined);
        }
    }

    /** Re-resolve the optional FESTIM prompt actions after a context change. */
    private async refreshAskAiActions(): Promise<void> {
        try {
            const actions = await this.aiReviewService.getAskAiActions();
            const key = actions.map((action) => `${action.id}:${action.title}`).join('\u0000');
            if (key === this.askAiActionsKey) {
                return;
            }
            this.askAiActionsKey = key;
            this.askAiActions = actions;
            if (!this.isDisposed) {
                this.update();
            }
        } catch {
            // NukeAI is optional; a failed resolve simply keeps the controls hidden.
        }
    }

    /** Resolved create-with-AI action, when the command and capability are present. */
    private createWithAiAction(): NukeAskAiActionLike | undefined {
        return this.askAiActions.find((action) => action.id === FESTIM_CREATE_PROJECT_PROMPT_ACTION);
    }

    /** Execute one resolved prompt action; the neutral command opens the chat. */
    private async runAskAiAction(action: NukeAskAiActionLike): Promise<void> {
        const result = await this.aiReviewService.executeAskAiAction(action.id);
        if (!result.ok) {
            await this.messageService.warn(result.message ?? 'NukeAI could not open the action.', { timeout: 6000 });
        }
    }

    /** Mirror the project name and dirty state into the Theia tab title. */
    private updateTitle(): void {
        const activeCasePath = this.stateManager.projectPath ?? this.activeCase.activeCasePath;
        const label =
            !this.stateManager.hasProject && activeCasePath === undefined
                ? FestimDashboardWidget.LABEL
                : `${this.stateManager.isDirty ? '● ' : ''}${
                      this.stateManager.getState().metadata.name?.trim() || 'Untitled FESTIM Project'
                  }`;
        if (this.title.label !== label) {
            this.title.label = label;
        }
        this.ensureCadSourceChecked(this.stateManager.getState().cadSource);
    }

    /**
     * Probe the persisted CAD source once per source string. A missing file
     * disables Show in CAD instead of letting a stale path reach the CAD open
     * handler; a late probe after a project switch is discarded.
     */
    private ensureCadSourceChecked(source: string | undefined): void {
        const normalized = source?.trim();
        if (normalized === undefined || normalized.length === 0) {
            this.cadSourceCheckGeneration += 1;
            this.cadSourceCheck = undefined;
            this.cadSourcePending = undefined;
            return;
        }
        if (this.cadSourceCheck?.source === normalized || this.cadSourcePending === normalized) {
            return;
        }
        const generation = ++this.cadSourceCheckGeneration;
        this.cadSourceCheck = undefined;
        this.cadSourcePending = normalized;
        const settle = (exists: boolean): void => {
            if (generation !== this.cadSourceCheckGeneration || this.isDisposed) {
                return;
            }
            this.cadSourcePending = undefined;
            this.cadSourceCheck = { source: normalized, exists };
            this.update();
        };
        void this.fileService.exists(cadSourceUri(normalized)).then(settle, () => settle(false));
    }

    /** Whether the persisted CAD source exists (`undefined` while the probe runs). */
    private cadSourceExists(source: string | undefined): boolean | undefined {
        const normalized = source?.trim();
        if (normalized === undefined || normalized.length === 0) {
            return false;
        }
        return this.cadSourceCheck?.source === normalized ? this.cadSourceCheck.exists : undefined;
    }

    /**
     * Select the mapped CAD bodies for a coverage row. The command lives in
     * nuke-cad; FESTIM only knows its id and arguments, so the action degrades
     * cleanly when CAD is excluded from the build.
     */
    public async showCadSelection(selectors: readonly string[]): Promise<void> {
        const source = this.stateManager.getState().cadSource?.trim();
        if (source === undefined || source.length === 0) {
            await this.messageService.warn('Open the source CAD document to enable Show in CAD.', { timeout: 5000 });
            return;
        }
        if (this.commands.getCommand(NUKE_CAD_SELECT_REGIONS_COMMAND) === undefined) {
            await this.messageService.warn('CAD is not part of this build.', { timeout: 5000 });
            return;
        }
        try {
            const result = await this.commands.executeCommand<FestimCadSelectRegionsResult | undefined>(NUKE_CAD_SELECT_REGIONS_COMMAND, {
                selectors: [...selectors],
                uri: source
            });
            if (result === undefined) {
                await this.messageService.warn('The CAD selection command did not respond.', { timeout: 5000 });
                return;
            }
            if (result.success !== true) {
                await this.messageService.warn(`Could not show the region in CAD: ${result.error ?? 'unknown reason'}.`, { timeout: 6000 });
                return;
            }
            if (result.selected !== undefined && result.selected.length > 0) {
                const name = source.split(/[\\/]/).pop() ?? source;
                await this.messageService.info(
                    `Selected ${result.selected.length} CAD solid${result.selected.length === 1 ? '' : 's'} in ${name}.`,
                    { timeout: 4000 }
                );
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            await this.messageService.error(`Could not show the region in CAD: ${message}`, { timeout: 6000 });
        }
    }

    /**
     * Keep the Nuke Core environment status bar visible while the dashboard is
     * on screen. In the default `auto` mode it hides once Python is configured,
     * so a FESTIM user would otherwise lose the click-to-switch environment
     * affordance.
     */
    protected onAfterShow(msg: any): void {
        super.onAfterShow(msg);
        this.statusBarVisibilityHandle?.dispose();
        this.statusBarVisibilityHandle = this.statusBarVisibility.requestVisibility('festim-studio');
        this.activateTab(this.activeTab);
        void this.refreshAskAiActions();
    }

    /** Release the status-bar claim when the dashboard is hidden. */
    protected onBeforeHide(msg: any): void {
        this.statusBarVisibilityHandle?.dispose();
        this.statusBarVisibilityHandle = undefined;
        super.onBeforeHide(msg);
    }

    /** Release the status-bar claim if the widget is disposed while visible. */
    dispose(): void {
        this.statusBarVisibilityHandle?.dispose();
        this.statusBarVisibilityHandle = undefined;
        super.dispose();
    }

    /** Open the New Project template picker. */
    public openNewProjectDialog(): void {
        this.showNewProjectDialog = true;
        this.update();
    }

    /** Close the New Project template picker without creating anything. */
    public closeNewProjectDialog(): void {
        this.showNewProjectDialog = false;
        this.update();
    }

    /**
     * Open the OpenMC handoff dialog on the Sources & ICs tab.
     * @param args - Optional statepoint/tally preselection from the palette or OpenMC Studio.
     */
    public openOpenMcHandoffDialog(args: OpenMcHandoffCommandArgs = {}): void {
        this.openMcHandoffDialog = args;
        this.activateTab('sources-ics');
        this.update();
        window.requestAnimationFrame(() => this.tabContentRef.current?.scrollTo({ top: 0 }));
    }

    /** Close the OpenMC handoff dialog without writing anything. */
    public closeOpenMcHandoffDialog(): void {
        this.openMcHandoffDialog = undefined;
        this.update();
    }

    /** Open the same-mesh CFD field handoff dialog on the Mesh tab. */
    public openCfdHandoffDialog(prefill?: CfdHandoffPrefill): void {
        this.cfdHandoffOpen = true;
        this.cfdHandoffPrefill = prefill;
        this.cfdDialogRevision++;
        this.activateTab('mesh');
        this.update();
        window.requestAnimationFrame(() => this.tabContentRef.current?.scrollTo({ top: 0 }));
    }

    /** Close the CFD handoff dialog without writing anything. */
    public closeCfdHandoffDialog(): void {
        this.cfdHandoffOpen = false;
        this.cfdHandoffPrefill = undefined;
        this.update();
    }

    /** Working directory for handoff writes; undefined until the project is saved. */
    private handoffWorkingDirectory(): string | undefined {
        const projectPath = this.stateManager.projectPath;
        return projectPath !== undefined ? path.dirname(projectPath) : undefined;
    }

    /** Native picker for the handoff project, statepoint, or checkpoint file. */
    private async browseHandoffFile(kind: OpenMcHandoffFileKind): Promise<string | undefined> {
        const filters: Record<string, string[]> =
            kind === 'openmcProject'
                ? { 'OpenMC Project': ['nuke-openmc'], 'All Files': ['*'] }
                : kind === 'openmcStatepoint'
                  ? { 'OpenMC Statepoint': ['h5'], 'All Files': ['*'] }
                  : { 'FESTIM Checkpoint': ['bp', 'h5'], 'All Files': ['*'] };
        const title =
            kind === 'openmcProject'
                ? 'Select OpenMC Project'
                : kind === 'openmcStatepoint'
                  ? 'Select OpenMC Statepoint'
                  : 'Select FESTIM Checkpoint';
        const uri = await this.fileDialogService.showOpenDialog({
            title,
            canSelectFiles: true,
            canSelectFolders: false,
            canSelectMany: false,
            filters
        });
        return uri?.path.toString();
    }

    /** Native picker for the OpenFOAM `.foam` case marker. */
    private async browseCfdCaseFile(): Promise<string | undefined> {
        const uri = await this.fileDialogService.showOpenDialog({
            title: 'Select OpenFOAM Case',
            canSelectFiles: true,
            canSelectFolders: false,
            canSelectMany: false,
            filters: {
                'OpenFOAM Case': ['foam'],
                'All Files': ['*']
            }
        });
        return uri?.path.toString();
    }

    /** Native picker for a temperature/IC/source checkpoint import. */
    private async browseCheckpointFile(): Promise<string | undefined> {
        const uri = await this.fileDialogService.showOpenDialog({
            title: 'Select FESTIM Checkpoint',
            canSelectFiles: true,
            canSelectFolders: false,
            canSelectMany: false,
            filters: {
                'FESTIM Checkpoint': ['bp', 'h5'],
                'All Files': ['*']
            }
        });
        return uri?.path.toString();
    }

    /** Native picker for a measured TDS CSV used by the Results fit dialog. */
    private async browseMeasuredCsv(): Promise<string | undefined> {
        const uri = await this.fileDialogService.showOpenDialog({
            title: 'Select Measured TDS CSV',
            canSelectFiles: true,
            canSelectFolders: false,
            canSelectMany: false,
            filters: {
                'CSV Files': ['csv', 'txt'],
                'All Files': ['*']
            }
        });
        return uri?.path.toString();
    }

    /**
     * Adopt a best-fit parameter copy as a new unsaved case. The original
     * project and its file are untouched, and nothing runs automatically.
     */
    private startFitCopy(state: FestimState): void {
        this.activeCase.clear();
        this.stateManager.startProject(state);
        this.activateTab('results');
        this.quickStartDismissed = false;
        this.update();
        window.requestAnimationFrame(() => this.tabContentRef.current?.scrollTo({ top: 0 }));
        void this.messageService.info(
            'Opened a new unsaved copy with the fitted parameters. The original project is unchanged; review the values, then run from Results.',
            { timeout: 6000 }
        );
    }

    /** Preview the handoff through the backend (read-only). */
    private previewHandoff(request: OpenMcHandoffPreviewRequest): Promise<OpenMcHandoffPreviewResult> {
        return this.frontendService.previewOpenMcHandoff(request);
    }

    /** Apply the handoff through the backend (declare-only writes). */
    private applyHandoff(request: OpenMcHandoffApplyRequest): Promise<OpenMcHandoffApplyResult> {
        return this.frontendService.applyOpenMcHandoff(request);
    }

    /** Preview the CFD field handoff through the backend (read-only). */
    private previewCfdHandoff(request: CfdHandoffRequest): Promise<CfdHandoffPreviewResult> {
        return this.frontendService.previewCfdHandoff(request);
    }

    /** Apply the CFD field handoff through the backend (writes the mesh and checkpoint). */
    private applyCfdHandoff(request: CfdHandoffRequest): Promise<CfdHandoffApplyResult> {
        return this.frontendService.applyCfdHandoff(request);
    }

    /**
     * Adopt a successful handoff: the driver returns the same state written to
     * the patched copy, so the dashboard never re-parses the file here.
     */
    private adoptHandoffResult(result: OpenMcHandoffApplyResult): void {
        if (!result.success) {
            return;
        }
        this.activateTab('sources-ics');
        if (result.state !== undefined) {
            this.stateManager.setState(result.state);
            const patched = result.changedPaths.find((entry) => entry.endsWith('.patched.nuke-festim'));
            void this.messageService.info(
                `Applied the OpenMC handoff: ${result.sourceDescriptors?.length ?? 0} source descriptor(s).` +
                    (patched !== undefined ? ` Patched copy: ${path.basename(patched)}.` : ''),
                { timeout: 6000 }
            );
        } else {
            void this.messageService.warn(
                'The OpenMC handoff wrote its files but did not return the updated case. Open the patched copy to review the result.',
                { timeout: 7000 }
            );
        }
        this.update();
    }

    /**
     * Adopt a successful CFD field import exactly once: commit the returned
     * state through the state manager (dirty + scoped undo), close the dialog,
     * activate Mesh, and toast the checkpoint and the next step. The written
     * XDMF/HDF5 files stay on disk, so undo restores state only.
     */
    private adoptCfdResult(result: CfdHandoffApplyResult): void {
        if (!result.success) {
            return;
        }
        this.cfdHandoffOpen = false;
        this.cfdHandoffPrefill = undefined;
        this.activateTab('mesh');
        if (result.state !== undefined) {
            const previousState = this.stateManager.getState();
            this.stateManager.setState(result.state);
            if (this.undoService !== undefined) {
                this.undoService.register({
                    title: 'Undo CFD field import',
                    undo: async () => {
                        this.stateManager.setState(previousState);
                        return {
                            ok: true,
                            message: 'Restored the FESTIM case before the CFD import. The written files remain on disk.'
                        };
                    }
                });
            }
            const checkpoint =
                result.checkpointFile !== undefined && result.checkpointFile.length > 0
                    ? path.basename(result.checkpointFile)
                    : 'CFD checkpoint';
            void this.messageService.info(`Imported CFD fields: ${checkpoint}. Map patches in Boundary Conditions.`, { timeout: 7000 });
        } else {
            void this.messageService.warn(
                'The CFD import wrote its files but did not return the updated case. Re-read the project to review the result.',
                { timeout: 7000 }
            );
        }
        this.update();
    }

    /** Remove one CFD import from the case; the written files stay on disk. */
    private removeCfdFieldsImport(importId: number): void {
        const next = buildCfdImportRemoval(this.stateManager.getState(), importId);
        this.stateManager.setState(next);
        this.update();
        void this.messageService.info('Removed the CFD import. The mesh, subdomains, and the XDMF/HDF5 files remain on disk.', {
            timeout: 6000
        });
    }

    /** Activate one dashboard tab. */
    public showTab(tabId: FestimDashboardTabId): void {
        this.pendingFindingFocus = undefined;
        this.activateTab(tabId);
        this.update();
        window.requestAnimationFrame(() => this.tabContentRef.current?.scrollTo({ top: 0 }));
    }

    /** Reveal Results and focus the generated script after it renders. */
    public showModelPyPreview(): void {
        this.pendingFindingFocus = undefined;
        this.activateTab('results');
        this.modelPreviewRef = (preview) => {
            if (preview !== null) {
                this.modelPreviewRef = undefined;
                preview.focus();
            }
        };
        this.update();
    }

    /** DOM id of one tab button. */
    private tabDomId(tabId: FestimDashboardTabId): string {
        return `${this.domIdPrefix}-tab-${tabId}`;
    }

    /** DOM id of the single panel that renders the active tab. */
    private tabPanelDomId(): string {
        return `${this.domIdPrefix}-tabpanel`;
    }

    /** Move keyboard focus onto a tab without touching the panel. */
    private focusTab(tabId: FestimDashboardTabId): void {
        document.getElementById(this.tabDomId(tabId))?.focus();
    }

    /**
     * WAI-ARIA tablist keyboard support: Left/Right wrap, Home/End jump, and
     * Enter/Space activate the focused tab. Activation keeps focus on the tab.
     */
    private handleTabBarKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
        const count: number = FESTIM_DASHBOARD_TABS.length;
        if (count === 0) {
            return;
        }
        const currentIndex = Math.max(
            0,
            FESTIM_DASHBOARD_TABS.findIndex((tab) => tab.id === this.activeTab)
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
        const next = nextIndex !== undefined ? FESTIM_DASHBOARD_TABS[nextIndex] : undefined;
        if (next !== undefined) {
            this.showTab(next.id);
            this.focusTab(next.id);
        }
    }

    /**
     * Activate the owning tab, scroll to the finding's card, and focus its first
     * editable control. Missing anchors fall back to the top of the tab content;
     * navigation never throws on stale validation paths.
     * @param target - Tab and optional `data-festim-path` anchor from the navigation model.
     */
    public focusFinding(target: FestimFindingTarget): void {
        this.activateTab(target.tabId);
        this.pendingFindingFocus = target;
        this.update();
        window.requestAnimationFrame(() => this.applyPendingFindingFocus());
    }

    /** Apply the queued finding focus after React has rendered the target tab. */
    private applyPendingFindingFocus(): void {
        const pending = this.pendingFindingFocus;
        this.pendingFindingFocus = undefined;
        if (pending === undefined || this.isDisposed) {
            return;
        }
        const root = this.node;
        const focusPath = pending.focusPath?.trim();
        let anchor: HTMLElement | null = null;
        if (focusPath !== undefined && focusPath.length > 0) {
            anchor = this.findPathAnchor(root, focusPath);
        }
        if (anchor !== null) {
            anchor.scrollIntoView({ block: 'center' });
            // Prefer a real editable control; card headers often start with a
            // destructive icon button, which must not receive Enter first.
            const control = anchor.querySelector<HTMLElement>('input, textarea, select') ?? anchor.querySelector<HTMLElement>('button');
            if (control !== null) {
                control.focus({ preventScroll: true });
            }
            return;
        }
        this.tabContentRef.current?.scrollTo({ top: 0 });
    }

    /** Find the element carrying an exact `data-festim-path` value. */
    private findPathAnchor(root: HTMLElement, focusPath: string): HTMLElement | null {
        try {
            return root.querySelector<HTMLElement>(`[data-festim-path="${this.escapeSelectorValue(focusPath)}"]`);
        } catch {
            return null;
        }
    }

    /** Escape a data-attribute value for use inside a CSS attribute selector. */
    private escapeSelectorValue(value: string): string {
        const css = globalThis.CSS;
        if (css !== undefined && typeof css.escape === 'function') {
            return css.escape(value);
        }
        return value.replace(/["\\]/g, '\\$&');
    }

    /**
     * Adopt a checkpoint restart as a new unsaved case. The current project
     * file is not written; the cloned state replaces the in-memory case and
     * opens Sources & ICs so the imported fields can be reviewed before a run.
     */
    private startCheckpointRestart(state: FestimState): void {
        this.activeCase.clear();
        this.stateManager.startProject(state);
        this.activateTab('sources-ics');
        this.quickStartDismissed = false;
        this.update();
        window.requestAnimationFrame(() => this.tabContentRef.current?.scrollTo({ top: 0 }));
        void this.messageService.info(
            'Opened a restart case from the checkpoint. Review the imported initial conditions, then run from Results when ready.',
            { timeout: 6000 }
        );
    }

    /** Whether a FESTIM job is active; drives tab-bar toolbar enablement. */
    get isSimulationRunning(): boolean {
        return this.runActive;
    }

    /** Start the active case from the tab-bar toolbar. */
    public runSimulation(): Promise<void> {
        return this.invokeResultsAction('run');
    }

    /** Stop the active case from the tab-bar toolbar. */
    public stopSimulation(): Promise<void> {
        return this.invokeResultsAction('stop');
    }

    /** Validate the active case from the tab-bar toolbar. */
    public validateModel(): Promise<void> {
        return this.invokeResultsAction('validate');
    }

    /** Reveal Results with a plan's run configuration and optional sweep; never starts it. */
    public async showRunPlan(plan: FestimRunPlanDisplay): Promise<void> {
        if (this.activeTab !== 'results') {
            this.showTab('results');
        }
        if (this.resultsRef.current == null) {
            await this.waitForResultsHandle();
        }
        const handle = this.resultsRef.current;
        if (handle == null) {
            await this.messageService.warn('Open the FESTIM dashboard before opening a run plan.', { timeout: 4000 });
            return;
        }
        handle.showRunPlan(plan);
    }

    /**
     * Apply a reviewed run or sweep plan through the Results queue. The
     * capability owns confirmation and re-checks; this method only reveals
     * Results and forwards the plan to the existing run path.
     */
    public async applyRunPlan(plan: FestimRunPlanExecution): Promise<FestimRunPlanExecutionResult> {
        if (this.activeTab !== 'results') {
            this.showTab('results');
        }
        if (this.resultsRef.current == null) {
            await this.waitForResultsHandle();
        }
        const handle = this.resultsRef.current;
        if (handle == null) {
            return { started: false, message: 'The Results tab is not available; nothing was started.' };
        }
        return handle.applyRunPlan(plan);
    }

    /**
     * Reveal Results when needed, then call the matching Results-tab action.
     * The handle is registered by the forwardRef Results tab after its first
     * render, so a toolbar click from an authoring tab waits one frame.
     */
    private async invokeResultsAction(action: 'run' | 'stop' | 'validate'): Promise<void> {
        if (this.activeTab !== 'results') {
            this.showTab('results');
        }
        if (this.resultsRef.current == null) {
            await this.waitForResultsHandle();
        }
        const handle = this.resultsRef.current;
        if (handle == null) {
            await this.messageService.warn('Open the FESTIM dashboard before running a case.', { timeout: 4000 });
            return;
        }
        if (action === 'run') {
            void handle.saveAndRun().catch((error: unknown) => {
                const message = error instanceof Error ? error.message : String(error);
                void this.messageService.error(`Could not start the FESTIM run: ${message}`);
            });
        } else if (action === 'stop') {
            await handle.stop();
        } else {
            await handle.validate();
        }
    }

    /** Wait for the Results tab to register its imperative handle. */
    private waitForResultsHandle(): Promise<void> {
        return new Promise<void>((resolve) => {
            let attempts = 0;
            const poll = (): void => {
                if (this.resultsRef.current != null || attempts >= 10) {
                    resolve();
                    return;
                }
                attempts += 1;
                window.requestAnimationFrame(poll);
            };
            window.requestAnimationFrame(poll);
        });
    }

    /** Start inline project name and description editing. */
    private startRenameProject(): void {
        if (!this.stateManager.hasProject) {
            return;
        }
        const metadata = this.stateManager.getState().metadata;
        this.projectNameDraft = metadata.name;
        this.projectDescriptionDraft = metadata.description ?? '';
        this.editingProjectName = true;
        this.update();
    }

    /** Commit the edited project name and description. */
    private commitProjectName(): void {
        if (!this.editingProjectName) {
            return;
        }
        const name = this.projectNameDraft.trim();
        if (name.length > 0) {
            const description = this.projectDescriptionDraft.trim();
            this.stateManager.updateMetadata({
                name,
                description: description.length > 0 ? description : undefined
            });
        }
        this.editingProjectName = false;
        this.update();
    }

    /** Cancel inline project editing. */
    private cancelRenameProject(): void {
        this.editingProjectName = false;
        this.projectNameDraft = '';
        this.projectDescriptionDraft = '';
        this.update();
    }

    /** Create the picked template, reveal the dashboard, and start on a useful tab. */
    public async createProjectFromTemplate(request: NewProjectRequest): Promise<void> {
        let state: FestimState;
        if (templateRequiresBundledMesh(request.templateId)) {
            const roots = this.workspaceService.tryGetRoots();
            if (roots.length === 0) {
                await this.messageService.error(
                    'Open a workspace folder before creating a template with a bundled mesh; the mesh is copied there.',
                    { timeout: 6000 }
                );
                return;
            }
            const materialized = await materializeBundledFestimMesh(this.fileService, roots[0].resource, request.templateId);
            if (!materialized.ok) {
                await this.messageService.error(materialized.message, { timeout: 6000 });
                return;
            }
            state = buildNewProjectState(request);
            rewriteBundledMeshPaths(state, materialized.mesh);
        } else {
            state = buildNewProjectState(request);
        }
        this.activeCase.clear();
        this.stateManager.startProject(state);
        this.activateTab(request.templateId === 'blank' ? 'mesh' : 'results');
        this.showNewProjectDialog = false;
        this.update();
        window.requestAnimationFrame(() => this.tabContentRef.current?.scrollTo({ top: 0 }));
        void this.messageService.info(`Created ${request.name} from the ${request.templateId} template`, { timeout: 3000 });
    }

    /**
     * Open a new FESTIM project scaffold from a CAD mesh handoff.
     *
     * The payload comes from nuke-cad's "Mesh for FESTIM" action or from a
     * `<stem>.festim-mesh.json` manifest opened with "Import CAD Mesh...".
     * Returns non-fatal caveats for the caller to surface.
     */
    public async importCadMesh(handoff: NukeCadMeshHandoff): Promise<readonly string[] | undefined> {
        if (this.stateManager.hasProject && this.stateManager.isDirty) {
            if (this.stateManager.projectPath === undefined) {
                if (!window.confirm('The current unsaved FESTIM project will be replaced by the CAD mesh project. Continue?')) {
                    return undefined;
                }
            } else if ((await this.saveProject()) === undefined) {
                return undefined;
            }
        }
        const { state, warnings } = buildFestimCadMeshProject(handoff);
        adoptUnsavedFestimProject(this.stateManager, this.activeCase, state);
        // Publish the bounded import evidence for the read-only explain
        // capability (after adoption, so the reload above cannot clear it).
        this.cadExplainContext?.setEvidence(buildCadExplainEvidence(handoff, { state, warnings }));
        this.activateTab('mesh');
        this.showNewProjectDialog = false;
        this.quickStartDismissed = false;
        this.update();
        window.requestAnimationFrame(() => this.tabContentRef.current?.scrollTo({ top: 0 }));
        const volumeName = handoff.volumeFile.split(/[\\/]/).pop() ?? handoff.volumeFile;
        void this.messageService.info(
            `Opened a FESTIM project from ${volumeName}. Review the imported materials and assign boundary conditions.`,
            {
                timeout: 5000
            }
        );
        for (const warning of warnings) {
            void this.messageService.warn(warning, { timeout: 6000 });
        }
        return warnings;
    }

    /** Pick and import a `<stem>.festim-mesh.json` manifest written by nuke-cad. */
    public async importCadMeshFile(): Promise<void> {
        const uri = await this.fileDialogService.showOpenDialog({
            title: 'Import CAD Mesh Handoff',
            canSelectFiles: true,
            canSelectFolders: false,
            canSelectMany: false,
            filters: {
                'FESTIM Mesh Handoff': ['json'],
                'All Files': ['*']
            }
        });
        if (uri === undefined) {
            return;
        }
        try {
            const content = await this.fileService.readFile(uri);
            const parsed: unknown = JSON.parse(content.value.toString());
            if (!isNukeCadMeshHandoff(parsed)) {
                await this.messageService.error(
                    `${uri.path.base} is not a FESTIM mesh handoff manifest. Use "Mesh for FESTIM" in nuke-cad first.`,
                    { timeout: 6000 }
                );
                return;
            }
            await this.importCadMesh(parsed);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            await this.messageService.error(`Failed to import the CAD mesh handoff: ${message}`, { timeout: 6000 });
        }
    }

    /** Run nuke-cad's "Mesh for FESTIM" action on the active CAD document. */
    public async meshActiveCadDocument(): Promise<void> {
        try {
            await this.commands.executeCommand(NUKE_CAD_MESH_FOR_FESTIM_COMMAND);
        } catch {
            await this.messageService.warn('Open a CAD document in nuke-cad first; the CAD extension provides "Mesh for FESTIM (XDMF)".', {
                timeout: 6000
            });
        }
    }

    /** Open a `.nuke-festim` project through a file dialog. */
    public async openProject(): Promise<void> {
        const props: OpenFileDialogProps = {
            title: 'Open FESTIM Project',
            canSelectFiles: true,
            canSelectFolders: false,
            canSelectMany: false,
            filters: {
                'FESTIM Project': ['nuke-festim'],
                'All Files': ['*']
            }
        };
        const uri = await this.fileDialogService.showOpenDialog(props);
        if (uri === undefined) {
            return;
        }
        try {
            const content = await this.fileService.readFile(uri);
            const parsed = JSON.parse(content.value.toString()) as FestimProjectFile;
            const migrated = migrateProjectFile(parsed);
            this.stateManager.setState(migrated.project.state, false);
            this.stateManager.setProjectPath(uri.path.toString());
            this.stateManager.markClean();
            this.activeCase.setActiveCasePath(uri.path.toString());
            this.update();
            this.showTab('mesh');
            for (const warning of migrated.warnings ?? []) {
                await this.messageService.warn(warning, { timeout: 5000 });
            }
            await this.messageService.info(`Opened FESTIM project: ${migrated.project.state.metadata?.name ?? 'Untitled'}`, {
                timeout: 3000
            });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            await this.messageService.error(`Failed to open FESTIM project: ${message}`, { timeout: 5000 });
        }
    }

    /** Save to the current project path, or prompt for one when unsaved. */
    public async saveProject(): Promise<string | undefined> {
        const projectPath = this.stateManager.projectPath;
        if (projectPath === undefined) {
            return this.saveProjectAs();
        }
        return this.writeProject(new URI(projectPath));
    }

    /**
     * Save an unsaved project into the workspace root for a one-click Save & Run.
     * Explicit Save/Save As still prompt; this path exists so the runner never
     * waits on a file dialog after the user already asked to run.
     */
    public async saveProjectForRun(): Promise<string | undefined> {
        const projectPath = this.stateManager.projectPath;
        if (projectPath !== undefined) {
            return this.writeProject(new URI(projectPath));
        }
        const roots = this.workspaceService.tryGetRoots();
        if (roots.length === 0) {
            await this.messageService.warn('Open a workspace folder before running; the project needs a save location.', {
                timeout: 5000
            });
            return undefined;
        }
        const rawName = this.stateManager.getState().metadata.name || 'festim-project';
        const base =
            rawName
                .replace(/[^a-zA-Z0-9-_. ]+/g, '-')
                .trim()
                .replace(/\s+/g, '-')
                .replace(/^-+|-+$/g, '') || 'festim-project';
        // Do not probe the filesystem first: `FileService.exists` can wait on a
        // cold workspace provider, while `writeFile` is the operation we need.
        // Save & Run is for a new unsaved case, so use a short timestamp suffix
        // to avoid replacing an existing project with the same display name.
        const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
        const uri = roots[0].resource.resolve(`${base}-${stamp}.nuke-festim`);
        return this.writeProject(uri);
    }

    /** Prompt for a project path and save. */
    public async saveProjectAs(): Promise<string | undefined> {
        const name = this.stateManager.getState().metadata.name || 'Untitled FESTIM Project';
        const inputValue = name.toLowerCase().endsWith('.nuke-festim') ? name : `${name}.nuke-festim`;
        const props: SaveFileDialogProps = {
            title: 'Save FESTIM Project',
            inputValue
        };
        const uri = await this.fileDialogService.showSaveDialog(props);
        if (uri === undefined) {
            return undefined;
        }
        const projectUri = uri.path.ext === '.nuke-festim' ? uri : uri.withPath(`${uri.path.toString()}.nuke-festim`);
        return this.writeProject(projectUri);
    }

    /**
     * Open a run artifact through the standard opener chain. Field files
     * (`.xdmf`/`.xmf`/`.vtkhdf`/`.bp`) are claimed by the native VTK viewer;
     * everything else opens in its default editor.
     */
    public async openArtifact(file: string): Promise<void> {
        try {
            const uri = new URI(file);
            const opener = await this.openerService.getOpener(uri);
            await opener.open(uri);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            await this.messageService.error(`Failed to open ${path.basename(file)}: ${message}`, { timeout: 5000 });
        }
    }

    /** Serialize the current state to a `.nuke-festim` file via the backend. */
    private async writeProject(uri: URI): Promise<string | undefined> {
        try {
            const result = await this.frontendService.saveProject({
                projectPath: uri.path.toString(),
                state: this.stateManager.getState()
            });
            if (!result.success) {
                throw new Error(result.error ?? 'Project could not be written.');
            }
            this.stateManager.setProjectPath(uri.path.toString());
            this.stateManager.markClean();
            this.activeCase.setActiveCasePath(uri.path.toString());
            this.update();
            // Notify without blocking Save & Run: the run starts as soon as the
            // file is written, not after the toast resolves.
            void this.messageService.info(`Saved FESTIM project: ${this.stateManager.getState().metadata.name}`, {
                timeout: 3000
            });
            return uri.path.toString();
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            await this.messageService.error(`Failed to save FESTIM project: ${message}`, { timeout: 5000 });
            return undefined;
        }
    }

    /** Signature identifying the current validation findings for the banner. */
    private findingsSignature(result: FestimValidationResult): string {
        return `${result.summary.errors}:${result.summary.warnings}:${result.summary.info}:${result.issues
            .map((issue) => `${issue.code ?? ''}|${issue.message}`)
            .join(';')}`;
    }

    /** Dismiss the validation banner until the findings change. */
    private dismissFindings(result: FestimValidationResult): void {
        this.dismissedFindingsSignature = this.findingsSignature(result);
        this.update();
    }

    private commitState(next: Parameters<FestimStateManager['setState']>[0]): void {
        // `setState` fires `onStateReload`, which schedules the dashboard update.
        this.stateManager.setState(next);
    }

    protected render(): React.ReactNode {
        const activeCasePath = this.stateManager.projectPath ?? this.activeCase.activeCasePath;
        const hasProject = this.stateManager.hasProject || activeCasePath !== undefined;
        const state = this.stateManager.getState();
        const validation = hasProject ? validateFestimState(state) : undefined;
        const tabBadges = badgeCounts(validation?.issues ?? []);
        const projectDirectory = this.stateManager.projectPath !== undefined ? path.dirname(this.stateManager.projectPath) : undefined;
        const createWithAi = this.createWithAiAction();

        return (
            <div className="festim-widget festim-dashboard">
                <div className="festim-header openmc-header">
                    <div className="header-info">
                        {hasProject && (
                            <span className="festim-eyebrow">
                                <span className="festim-brand-color" aria-hidden="true" />
                                FESTIM Studio
                            </span>
                        )}
                        <div className="festim-project-title-row">
                            {this.editingProjectName ? (
                                <div className="festim-project-edit">
                                    <div className="festim-project-edit-row">
                                        <input
                                            className="theia-input festim-project-name-input"
                                            autoFocus
                                            aria-label="Project name"
                                            value={this.projectNameDraft}
                                            onChange={(event) => {
                                                this.projectNameDraft = event.target.value;
                                                this.update();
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
                                        className="theia-input festim-project-description-input"
                                        aria-label="Project description"
                                        placeholder="Description (optional)"
                                        value={this.projectDescriptionDraft}
                                        onChange={(event) => {
                                            this.projectDescriptionDraft = event.target.value;
                                            this.update();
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
                                <h2 className="festim-header-title" onClick={() => this.startRenameProject()}>
                                    {!hasProject && <span className="festim-brand-color" aria-hidden="true" />}
                                    <span className="festim-project-name-text">{hasProject ? state.metadata.name : 'FESTIM Studio'}</span>
                                    {hasProject && (
                                        <Tooltip content="Rename project" position="right">
                                            <button
                                                type="button"
                                                className="theia-button secondary icon-only festim-rename-button"
                                                aria-label="Rename project"
                                                onClick={(event) => {
                                                    event.stopPropagation();
                                                    this.startRenameProject();
                                                }}
                                            >
                                                <i className="codicon codicon-edit" aria-hidden="true" />
                                            </button>
                                        </Tooltip>
                                    )}
                                    {this.stateManager.isDirty && (
                                        <Tooltip content="Unsaved changes" position="bottom">
                                            <span className="dirty-dot" aria-label="Unsaved changes">
                                                ●
                                            </span>
                                        </Tooltip>
                                    )}
                                </h2>
                            )}
                        </div>
                        {!this.editingProjectName && (
                            <p className="header-description festim-header-description">
                                {hasProject && state.metadata.description?.trim()
                                    ? state.metadata.description
                                    : 'Finite-element hydrogen and tritium transport workbench'}
                            </p>
                        )}
                    </div>
                    <div className="header-stats" aria-label="Case summary">
                        <div className="stat-item">
                            <span className="stat-value">{FestimDashboardWidget.meshClassLabel(state)}</span>
                            <span className="stat-label">Mesh</span>
                        </div>
                        <div className="stat-item">
                            <span className="stat-value">{state.materials.length}</span>
                            <span className="stat-label">Materials</span>
                        </div>
                        <div className="stat-item">
                            <span className="stat-value">{state.species.length}</span>
                            <span className="stat-label">Species</span>
                        </div>
                    </div>
                    <div className="festim-header-actions header-actions">
                        {this.runActive && (
                            <span className="festim-header-run-chip" role="status">
                                <i className="codicon codicon-sync codicon-spin" aria-hidden="true" />
                                Running
                            </span>
                        )}
                        <Tooltip content="Save the project" position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary icon-only festim-action-button"
                                aria-label="Save project"
                                disabled={!hasProject || this.runActive}
                                onClick={() => void this.saveProject()}
                            >
                                <i className="codicon codicon-save" aria-hidden="true" />
                            </button>
                        </Tooltip>
                        <Tooltip content="Open a project" position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary icon-only festim-action-button"
                                aria-label="Open project"
                                disabled={this.runActive}
                                onClick={() => void this.openProject()}
                            >
                                <i className="codicon codicon-folder-opened" aria-hidden="true" />
                            </button>
                        </Tooltip>
                        <Tooltip content="Start a new project from a template or a blank model." position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary icon-only festim-action-button"
                                aria-label="New project"
                                disabled={this.runActive}
                                onClick={() => this.openNewProjectDialog()}
                            >
                                <i className="codicon codicon-add" aria-hidden="true" />
                            </button>
                        </Tooltip>
                        {createWithAi !== undefined && (
                            <NukeAskAiButton
                                action={createWithAi}
                                label="Create with AI"
                                variant="icon"
                                tooltip="Describe a new FESTIM project and create it through NukeAI."
                                className="festim-action-button"
                                disabled={this.runActive}
                                onExecute={(action) => void this.runAskAiAction(action)}
                            />
                        )}
                    </div>
                </div>
                {!hasProject ? (
                    <div className="festim-content">
                        <NukeEmptyState
                            iconNode={<span className="festim-brand-color festim-empty-logo" aria-hidden="true" />}
                            title="No FESTIM project"
                            message="Start from a runnable template or build a hydrogen transport case tab by tab."
                            hint="Templates open already validated and pre-fill the mesh, materials, species, boundary conditions, and run settings."
                        >
                            <>
                                <Tooltip content="Browse the starter templates with editable parameters." position="bottom">
                                    <button
                                        type="button"
                                        className="theia-button primary festim-action-button"
                                        aria-label="Browse templates"
                                        onClick={() => this.openNewProjectDialog()}
                                    >
                                        <i className="codicon codicon-library" aria-hidden="true" />
                                        <span className="festim-action-label">Browse templates</span>
                                    </button>
                                </Tooltip>
                                <Tooltip content="Open an existing .nuke-festim project." position="bottom">
                                    <button
                                        type="button"
                                        className="theia-button secondary festim-action-button"
                                        aria-label="Open project"
                                        onClick={() => void this.openProject()}
                                    >
                                        <i className="codicon codicon-folder-opened" aria-hidden="true" />
                                        <span className="festim-action-label">Open project</span>
                                    </button>
                                </Tooltip>
                                {createWithAi !== undefined && (
                                    <NukeAskAiButton
                                        action={createWithAi}
                                        label="Create with AI"
                                        tooltip="Describe a blank, template, or 3D benchmark project and create it through NukeAI."
                                        className="festim-action-button"
                                        onExecute={(action) => void this.runAskAiAction(action)}
                                    />
                                )}
                            </>
                        </NukeEmptyState>
                        <div className="festim-template-gallery" aria-label="Starter templates">
                            <div className="festim-template-gallery-head">
                                <h3>Starter templates</h3>
                                <p>Each template opens already validated; every value stays editable in the dashboard.</p>
                            </div>
                            <div className="festim-template-grid">
                                {FESTIM_PROJECT_TEMPLATE_DEFINITIONS.map((template) => (
                                    <button
                                        key={template.id}
                                        type="button"
                                        className="festim-template-card"
                                        onClick={() => this.createTemplateDirect(template.id)}
                                    >
                                        <i className={template.icon} aria-hidden="true" />
                                        <span className="festim-template-card-name">{template.name}</span>
                                        <span className="festim-template-card-description">{template.description}</span>
                                        <span className="festim-template-card-action">Use template</span>
                                    </button>
                                ))}
                            </div>
                        </div>
                    </div>
                ) : (
                    <React.Fragment>
                        <div
                            className="festim-tab-bar"
                            role="tablist"
                            aria-label="FESTIM dashboard tabs"
                            aria-orientation="horizontal"
                            onKeyDown={(event) => this.handleTabBarKeyDown(event)}
                        >
                            {FESTIM_DASHBOARD_TABS.map((tab) => {
                                const counts = tabBadges[tab.id];
                                const badgeCount = counts.errors > 0 ? counts.errors : counts.warnings;
                                return (
                                    <Tooltip key={tab.id} content={tabBadgeTooltip(tab.label, counts)} position="bottom">
                                        <button
                                            type="button"
                                            id={this.tabDomId(tab.id)}
                                            role="tab"
                                            aria-selected={this.activeTab === tab.id}
                                            aria-controls={this.tabPanelDomId()}
                                            aria-label={tabAccessibleLabel(tab.label, counts)}
                                            tabIndex={this.activeTab === tab.id ? 0 : -1}
                                            className={`festim-tab tab-button${this.activeTab === tab.id ? ' is-active' : ''}`}
                                            onClick={() => this.showTab(tab.id)}
                                        >
                                            <i className={`codicon codicon-${tab.icon}`} aria-hidden="true" />
                                            <span className="festim-tab-label tab-label">{tab.label}</span>
                                            {badgeCount > 0 && (
                                                <span
                                                    className={`festim-tab-badge${counts.errors > 0 ? ' error' : ' warning'}`}
                                                    aria-hidden="true"
                                                >
                                                    {formatTabBadgeCount(badgeCount)}
                                                </span>
                                            )}
                                        </button>
                                    </Tooltip>
                                );
                            })}
                        </div>
                        <div
                            className="festim-content festim-tab-content"
                            id={this.tabPanelDomId()}
                            role="tabpanel"
                            aria-labelledby={this.tabDomId(this.activeTab)}
                            key={state.metadata.created ?? state.metadata.name}
                            ref={this.tabContentRef}
                        >
                            {this.renderQuickStartGuide()}
                            {validation !== undefined && this.renderFindingsBanner(validation)}
                            {this.activeTab === 'mesh' && (
                                <MeshTab
                                    state={state}
                                    onChange={(next) => this.commitState(next)}
                                    onMeshActiveCad={() => void this.meshActiveCadDocument()}
                                    onImportCadMesh={() => void this.importCadMeshFile()}
                                    onExplainCadImport={() =>
                                        void this.aiReviewService.executeAskAiAction(FESTIM_EXPLAIN_CAD_IMPORT_PROMPT_ACTION)
                                    }
                                    cadExplainAvailable={this.cadExplainContext?.hasEvidence() ?? false}
                                    onImportCfdFields={() => this.openCfdHandoffDialog()}
                                    onReimportCfd={() => this.openCfdHandoffDialog()}
                                    onRemoveCfdImport={(importId) => this.removeCfdFieldsImport(importId)}
                                    onNavigateToFinding={(target) => this.focusFinding(target)}
                                    onShowInCad={(selectors) => void this.showCadSelection(selectors)}
                                    cadSelectRegionsAvailable={this.commands.getCommand(NUKE_CAD_SELECT_REGIONS_COMMAND) !== undefined}
                                    cadSourceExists={this.cadSourceExists(state.cadSource)}
                                />
                            )}
                            {this.activeTab === 'materials' && (
                                <MaterialsTab state={state} onChange={(next) => this.commitState(next)} htmClient={this.frontendService} />
                            )}
                            {this.activeTab === 'species-reactions' && (
                                <SpeciesReactionsTab state={state} onChange={(next) => this.commitState(next)} />
                            )}
                            {this.activeTab === 'sources-ics' && (
                                <SourcesIcsTab
                                    state={state}
                                    onChange={(next) => this.commitState(next)}
                                    onOpenMcHandoff={() => this.openOpenMcHandoffDialog()}
                                    onBrowseCheckpoint={() => this.browseCheckpointFile()}
                                />
                            )}
                            {this.activeTab === 'boundary-conditions' && (
                                <BoundaryConditionsTab state={state} onChange={(next) => this.commitState(next)} />
                            )}
                            {this.activeTab === 'drift' && <DriftTab state={state} onChange={(next) => this.commitState(next)} />}
                            {this.activeTab === 'temperature-heat' && (
                                <TemperatureHeatTab
                                    state={state}
                                    onChange={(next) => this.commitState(next)}
                                    onBrowseCheckpoint={() => this.browseCheckpointFile()}
                                />
                            )}
                            {this.activeTab === 'enclosures' && <EnclosuresTab state={state} onChange={(next) => this.commitState(next)} />}
                            {this.activeTab === 'interfaces' && <InterfacesTab state={state} onChange={(next) => this.commitState(next)} />}
                            {this.activeTab === 'manifolds' && <ManifoldsTab state={state} onChange={(next) => this.commitState(next)} />}
                            {this.activeTab === 'settings' && <SettingsTab state={state} onChange={(next) => this.commitState(next)} />}
                            {this.activeTab === 'exports' && <ExportsTab state={state} onChange={(next) => this.commitState(next)} />}
                            {this.activeTab === 'results' || this.runActive || this.queueActive ? (
                                <div
                                    className={`festim-results-slot${this.activeTab === 'results' ? '' : ' is-hidden'}`}
                                    aria-hidden={this.activeTab !== 'results'}
                                >
                                    <ResultsTab
                                        ref={this.resultsRef}
                                        modelPreviewRef={this.modelPreviewRef}
                                        state={state}
                                        projectDirectory={projectDirectory}
                                        onChange={(next) => this.commitState(next)}
                                        onJumpToTab={(tabId) => {
                                            this.showTab(tabId as FestimDashboardTabId);
                                        }}
                                        onNavigateToFinding={(target) => this.focusFinding(target)}
                                        onSaveProject={() => this.saveProject()}
                                        onSaveProjectForRun={() => this.saveProjectForRun()}
                                        environmentService={this.environmentService}
                                        contextActions={this.contextActions}
                                        commands={this.commands}
                                        aiReviewService={this.aiReviewService}
                                        uiContext={this.uiContext}
                                        onRunningChange={(running) => {
                                            this.runActive = running;
                                            this.update();
                                        }}
                                        onQueueActiveChange={(active) => {
                                            if (this.queueActive !== active) {
                                                this.queueActive = active;
                                                this.update();
                                            }
                                        }}
                                        onOpenArtifact={(file) => void this.openArtifact(file)}
                                        onBrowseCheckpoint={() => this.browseCheckpointFile()}
                                        onBrowseMeasuredCsv={() => this.browseMeasuredCsv()}
                                        onStartRestartProject={(next) => this.startCheckpointRestart(next)}
                                        onStartFitCopy={(next) => this.startFitCopy(next)}
                                        frontendService={this.frontendService}
                                        fileService={this.fileService}
                                        messageService={this.messageService}
                                    />
                                </div>
                            ) : null}
                        </div>
                    </React.Fragment>
                )}
                {this.showNewProjectDialog && (
                    <NewProjectDialog
                        onCancel={() => this.closeNewProjectDialog()}
                        onCreate={(request) => void this.createProjectFromTemplate(request)}
                    />
                )}
                {this.openMcHandoffDialog !== undefined && (
                    <OpenMcHandoffDialog
                        key={`${this.openMcHandoffDialog.statepointPath ?? ''}:${this.openMcHandoffDialog.tallyId ?? ''}:${
                            this.openMcHandoffDialog.score ?? ''
                        }`}
                        state={state}
                        workingDirectory={this.handoffWorkingDirectory()}
                        projectPath={this.stateManager.projectPath}
                        initialArgs={this.openMcHandoffDialog}
                        onCancel={() => this.closeOpenMcHandoffDialog()}
                        onApplied={(result) => this.adoptHandoffResult(result)}
                        preview={(request) => this.previewHandoff(request)}
                        apply={(request) => this.applyHandoff(request)}
                        onBrowse={(kind) => this.browseHandoffFile(kind)}
                    />
                )}
                {this.cfdHandoffOpen && (
                    <CfdHandoffDialog
                        key={this.cfdDialogRevision}
                        state={state}
                        prefill={this.cfdHandoffPrefill}
                        workingDirectory={this.handoffWorkingDirectory()}
                        projectPath={this.stateManager.projectPath}
                        onCancel={() => this.closeCfdHandoffDialog()}
                        onApplied={(result) => this.adoptCfdResult(result)}
                        preview={(request) => this.previewCfdHandoff(request)}
                        apply={(request) => this.applyCfdHandoff(request)}
                        onBrowse={() => this.browseCfdCaseFile()}
                        onInstallDependencies={() => this.environmentService.ensureCfdPackages()}
                        onOpenMaterials={() => {
                            this.closeCfdHandoffDialog();
                            this.showTab('materials');
                        }}
                        onExplainWithAi={(evidence) => {
                            this.cfdExplainContext?.setEvidence(evidence);
                            void this.aiReviewService.executeAskAiAction(FESTIM_EXPLAIN_CFD_IMPORT_PROMPT_ACTION);
                        }}
                    />
                )}
            </div>
        );
    }

    /** Create a shipped template with its default parameters. */
    private createTemplateDirect(templateId: FestimProjectTemplateType): void {
        const template = FESTIM_PROJECT_TEMPLATE_DEFINITIONS.find((entry) => entry.id === templateId);
        if (template === undefined) {
            return;
        }
        const parameters: Record<string, number> = {};
        for (const parameter of template.parameters) {
            parameters[parameter.key] = parameter.default;
        }
        void this.createProjectFromTemplate({ templateId, name: template.name, parameters });
    }

    /** Dismissible onboarding strip with the three highest-value first steps. */
    private renderQuickStartGuide(): React.ReactNode {
        if (this.quickStartDismissed || this.activeTab === 'results') {
            return null;
        }
        return (
            <div className="festim-quick-start" role="note" aria-label="Quick start guide">
                <div className="festim-quick-start-head">
                    <i className="codicon codicon-book" aria-hidden="true" />
                    <div>
                        <strong>Quick start guide</strong>
                        <p>New to FESTIM? Start from a template, work through the checklist, then generate and run the model.</p>
                    </div>
                    <div className="festim-quick-start-close">
                        <Tooltip content="Hide the quick start guide" position="left">
                            <button
                                type="button"
                                className="theia-button secondary icon-only"
                                aria-label="Hide the quick start guide"
                                onClick={() => {
                                    this.quickStartDismissed = true;
                                    this.update();
                                }}
                            >
                                <i className="codicon codicon-close" aria-hidden="true" />
                            </button>
                        </Tooltip>
                    </div>
                </div>
                <div className="festim-quick-start-cards">
                    <button type="button" className="festim-quick-start-card" onClick={() => this.openNewProjectDialog()}>
                        <i className="codicon codicon-library" aria-hidden="true" />
                        <span>
                            <strong>Start from a template</strong>
                            <em>
                                1D TDS, permeation barrier, ARC blanket, simple permeation, heat transfer, pumped interspace,
                                advection-diffusion, microstructure 2D, 3D layered component, 3D monoblock, or the first-wall benchmark —
                                each opens validated.
                            </em>
                        </span>
                    </button>
                    <button type="button" className="festim-quick-start-card" onClick={() => this.showTab('results')}>
                        <i className="codicon codicon-checklist" aria-hidden="true" />
                        <span>
                            <strong>Complete the Setup Checklist</strong>
                            <em>Results lists every missing section with a Fix button that jumps to the right tab.</em>
                        </span>
                    </button>
                    <button type="button" className="festim-quick-start-card" onClick={() => void this.saveProject()}>
                        <i className="codicon codicon-save" aria-hidden="true" />
                        <span>
                            <strong>Save before running</strong>
                            <em>The working directory follows the project file; save early so results land beside it.</em>
                        </span>
                    </button>
                </div>
            </div>
        );
    }

    /** Human-readable mesh class for the header stats. */
    private static meshClassLabel(state: FestimState): string {
        const kind = state.mesh[0]?.kind;
        if (kind === 'mesh1d') {
            return 'Mesh1D';
        }
        if (kind === 'xdmf') {
            return 'XDMF';
        }
        if (kind === 'dolfinx') {
            return 'DOLFINx';
        }
        return 'No mesh';
    }

    /** Validation banner: error/warning counts with the first findings and a dismiss control. */
    private renderFindingsBanner(result: FestimValidationResult): React.ReactNode {
        if (result.issues.length === 0 || this.dismissedFindingsSignature === this.findingsSignature(result)) {
            return null;
        }
        const errors = result.issues.filter((issue) => issue.severity === 'error');
        const warnings = result.issues.filter((issue) => issue.severity === 'warning');
        return (
            <div className={`import-report${errors.length > 0 ? ' has-issues' : ''}`} role="status" aria-live="polite">
                <div className="import-report-head">
                    <div>
                        <strong>Validation findings</strong>
                        <span className="import-report-files">Checked against the current project state.</span>
                    </div>
                    <Tooltip content="Dismiss findings" position="left">
                        <button
                            type="button"
                            className="theia-button secondary icon-only"
                            onClick={() => this.dismissFindings(result)}
                            aria-label="Dismiss validation findings"
                        >
                            <i className="codicon codicon-close"></i>
                        </button>
                    </Tooltip>
                </div>
                <div className="import-report-counts">
                    {`${result.summary.errors} errors · ${result.summary.warnings} warnings · ${result.summary.info} info`}
                </div>
                {errors.length > 0 && (
                    <div className="import-report-section">
                        <span className="import-report-label">Errors</span>
                        <ul>
                            {errors.slice(0, 5).map((issue, index) => (
                                <li key={`error-${index}`}>
                                    {issue.message}
                                    {issue.suggestion !== undefined && ` ${issue.suggestion}`}
                                </li>
                            ))}
                        </ul>
                    </div>
                )}
                {warnings.length > 0 && (
                    <div className="import-report-section">
                        <span className="import-report-label">Warnings</span>
                        <ul>
                            {warnings.slice(0, 5).map((issue, index) => (
                                <li key={`warning-${index}`}>
                                    {issue.message}
                                    {issue.suggestion !== undefined && ` ${issue.suggestion}`}
                                </li>
                            ))}
                        </ul>
                    </div>
                )}
                {errors.length === 0 && warnings.length === 0 && (
                    <div className="import-report-clean">No errors or warnings; informational findings only.</div>
                )}
            </div>
        );
    }
}
