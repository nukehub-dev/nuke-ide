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

import * as React from '@theia/core/shared/react';
import { injectable, inject, postConstruct } from '@theia/core/shared/inversify';
import { ReactWidget } from '@theia/core/lib/browser/widgets/react-widget';
import { MessageService } from '@theia/core/lib/common/message-service';
import { CommandRegistry } from '@theia/core/lib/common/command';
import { PreferenceService } from '@theia/core/lib/common/preferences';
import { WidgetManager, ApplicationShell } from '@theia/core/lib/browser';
import { FileDialogService, SaveFileDialogProps, OpenFileDialogProps } from '@theia/filesystem/lib/browser';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { FileStat } from '@theia/filesystem/lib/common/files';
import { OpenerService } from '@theia/core/lib/browser/opener-service';
import URI from '@theia/core/lib/common/uri';
import * as path from 'path';

import { OpenMCStateManager } from '../../openmc-state-manager';
import { OpenMCStudioService } from '../../openmc-studio-service';
import { OpenMCEnvironmentService } from '../../services/openmc-environment-service';
import { OpenMCHealthService } from '../../services/openmc-health-service';
import { OpenMCXMLGenerationService } from '../../xml-generator/xml-generation-service';
import { OpenMCSimulationRunner } from './simulation-runner';
import { NukeCoreService, NukeCoreStatusBarVisibility, NukeCoreStatusBarVisibilityService } from 'nuke-core/lib/common';
import { NukeContextActionRegistry } from 'nuke-core/lib/common/nuke-context-action-protocol';
import { NukeAskAiMenu, NukeEmptyState, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type { NukeAskAiActionLike } from 'nuke-essentials/lib/theme/browser/components';
import { OpenMCState, OpenMCSettings, OpenMCRunSettings } from '../../../common/openmc-state-schema';
import {
    SimulationProgress,
    SimulationRunResult,
    SimulationStatusEvent,
    ValidationIssue,
    XMLImportReport
} from '../../../common/openmc-studio-protocol';
import { buildProjectTemplate } from '../../../common/project-templates';
import { isParticleRestartFile, needsTrackFlagForRun } from '../../../common/particle-restart';
import { resolveCmfdRunConfig } from '../../../common/cmfd';
import { STUDIO_CORE_PACKAGES } from '../../../common/packages';
import { CSGBuilderWidget } from '../csg-builder/csg-builder-widget';
import { OptimizationWidget } from '../optimization/optimization-widget';
import { NewProjectDialog, NewProjectRequest } from '../new-project/new-project-dialog';
import { DashboardTabContribution, DashboardTabRegistry } from './tabs/tab-registry';
import {
    OpenMCUiContextService,
    runStateForSimulationStatus,
    summarizeValidationIssues
} from '../../capabilities/openmc-ui-context-service';
import { OpenMCAiAskService } from '../../capabilities/openmc-ask-ai-service';
import { OPENMC_CREATE_PROJECT_PROMPT_ACTION } from '../../capabilities/openmc-prompt-actions';
import { OpenMcHandoffContext, pickLatestStatepoint } from '../../contributions/openfoam-handoff';

/**
 * Active tab identifier for the Simulation Dashboard.
 */
export type DashboardTab = 'settings' | 'materials' | 'tallies' | 'depletion' | 'variance-reduction' | 'simulation';

/**
 * Central dashboard for configuring and running OpenMC simulations.
 *
 * Manages simulation settings, materials, tallies, depletion configuration,
 * variance reduction settings, and simulation execution with live output.
 *
 * @see {@link CSGBuilderWidget} for geometry editing
 * @see {@link OptimizationWidget} for parameter sweep studies
 * @see {@link SimulationComparisonWidget} for result comparison
 */
@injectable()
export class SimulationDashboardWidget extends ReactWidget {
    /** Unique widget identifier. */
    static readonly ID = 'openmc-simulation-dashboard';
    /** Display label for the widget title. */
    static readonly LABEL = 'OpenMC Simulation Dashboard';

    @inject(MessageService)
    public readonly messageService!: MessageService;

    @inject(OpenMCStateManager)
    public readonly stateManager!: OpenMCStateManager;

    @inject(OpenMCStudioService)
    public readonly studioService!: OpenMCStudioService;

    @inject(OpenMCHealthService)
    protected readonly healthService!: OpenMCHealthService;

    @inject(OpenMCEnvironmentService)
    public readonly environmentService!: OpenMCEnvironmentService;

    @inject(OpenMCXMLGenerationService)
    public readonly xmlService!: OpenMCXMLGenerationService;

    @inject(OpenMCSimulationRunner)
    protected readonly simulationRunner!: OpenMCSimulationRunner;

    @inject(FileDialogService)
    public readonly fileDialogService!: FileDialogService;

    @inject(FileService)
    protected readonly fileService!: FileService;

    @inject(OpenerService)
    protected readonly openerService!: OpenerService;

    @inject(WidgetManager)
    public readonly widgetManager!: WidgetManager;

    @inject(ApplicationShell)
    public readonly shell!: ApplicationShell;

    @inject(PreferenceService)
    protected readonly preferences!: PreferenceService;

    @inject(NukeCoreService)
    public readonly nukeCoreService!: NukeCoreService;

    @inject(CommandRegistry)
    protected readonly commands!: CommandRegistry;

    @inject(NukeCoreStatusBarVisibility)
    protected readonly statusBarVisibility!: NukeCoreStatusBarVisibilityService;

    @inject(DashboardTabRegistry)
    protected readonly tabRegistry!: DashboardTabRegistry;

    @inject(NukeContextActionRegistry)
    protected readonly contextActions!: NukeContextActionRegistry;

    @inject(OpenMCUiContextService)
    protected readonly uiContext!: OpenMCUiContextService;

    @inject(OpenMCAiAskService)
    protected readonly aiAskService!: OpenMCAiAskService;

    private activeTab: string = 'settings';
    private visibilityHandle?: { dispose: () => void };
    private contextActionsHandle?: { dispose: () => void };
    /** Last status pushed by the runner, kept to publish a terminal run state after the run ends. */
    private lastSimulationStatus?: SimulationStatusEvent['status'];
    /** True after the dashboard ran model validation, so a clean result publishes valid counts. */
    private validationRan = false;
    public isRunning = false;
    public simulationProgress?: SimulationProgress;
    public validationIssues: ValidationIssue[] = [];
    public consoleOutput: { type: 'info' | 'error' | 'warn'; message: string; timestamp: Date }[] = [];
    public consoleMaximized = false;
    public consoleContentRef = React.createRef<HTMLDivElement>();
    public consolePanelRef = React.createRef<HTMLDivElement>();
    /** tracks.h5 produced by the last completed run (surfaced as 'Open Tracks') */
    public producedTracksUri?: URI;
    /** weight_windows.h5 produced by the last completed run (surfaced as 'Open Weight Windows') */
    public producedWeightWindowsUri?: URI;
    /** Highest-batch statepoint written by the last completed run. */
    public producedStatepointPath?: string;
    /** Whether the current/last run is expected to write a tracks file */
    private expectTracksFile = false;

    // File-based log support
    private currentProcessId?: string;
    private logPollInterval?: number;
    public loadedLogContent = '';
    public filteredLogContent = '';
    public logFilter = '';

    /** Template picker visibility (New Project flow). */
    public showNewProjectDialog = false;
    /** Structured report from the last XML import. */
    public importReport?: XMLImportReport;

    // Track last working directory for simulations
    private lastSimulationDirectory?: string;

    /**
     * Initialize widget id, title, event listeners for simulation progress,
     * state changes, and console output.
     */
    @postConstruct()
    protected init(): void {
        this.id = SimulationDashboardWidget.ID;
        this.title.label = SimulationDashboardWidget.LABEL;
        this.title.caption = SimulationDashboardWidget.LABEL;
        this.title.closable = true;
        this.title.iconClass = 'openmc-brand openmc-brand-openmc';

        // Listen to state changes
        this.stateManager.onStateChange(() => this.update());
        this.stateManager.onStateReload(() => {
            this.lastSimulationStatus = undefined;
            this.validationRan = false;
            this.producedStatepointPath = undefined;
            this.uiContext.setValidationSummary('dashboard', undefined);
            this.updateTitle();
            this.publishUiContext();
            this.update();
        });
        this.toDispose.push(
            this.stateManager.onDirtyChange(() => {
                this.updateTitle();
                this.publishUiContext();
                this.update();
            })
        );
        this.toDispose.push(
            this.stateManager.onProjectPathChange(() => {
                this.updateTitle();
                this.publishUiContext();
                this.update();
            })
        );

        // Environment card: initialize Nuke Core detection and refresh on switches.
        void this.environmentService.initialize();
        this.environmentService.onEnvironmentChanged(() => this.update());

        // Listen to simulation progress
        this.simulationRunner.onProgress((progress) => {
            this.simulationProgress = progress;
            this.update();
        });

        this.simulationRunner.onStatusChange((event) => {
            const wasRunning = this.isRunning;
            this.isRunning = event.status === 'running' || event.status === 'starting';
            this.lastSimulationStatus = event.status;

            // Track processId for file-based logs
            if (event.processId) {
                this.currentProcessId = event.processId;
            }

            // Log state change for debugging
            console.log(
                `[Simulation] Status: ${event.status}, isRunning: ${this.isRunning} (was: ${wasRunning}), processId: ${this.currentProcessId}`
            );

            // Log status changes to console
            if (event.status === 'completed') {
                this.logToConsole('Simulation completed successfully');
                this.stopLogPolling();
                this.detectProducedTracks();
                this.detectProducedWeightWindows();
                void this.detectProducedStatepoint(event.result);
            } else if (event.status === 'failed') {
                const errorMsg = event.result?.error || `Exit code: ${event.result?.exitCode}`;
                this.logToConsole(`Simulation failed: ${errorMsg}`, 'error');
                this.stopLogPolling();
            } else if (event.status === 'cancelled') {
                this.logToConsole('Simulation cancelled');
                this.stopLogPolling();
            } else if (event.status === 'running') {
                // Start polling for logs when simulation is running
                this.startLogPolling();
            }

            if (event.status === 'completed' || event.status === 'failed' || event.status === 'cancelled') {
                this.simulationProgress = undefined;
                // Force a reset of running state for terminal states
                this.isRunning = false;
            }

            this.publishUiContext();
            // Force immediate re-render
            this.update();
        });

        // Listen to real-time simulation output from window event
        window.addEventListener('openmc-output', ((evt: CustomEvent) => {
            const { type, data } = evt.detail;
            // Split by lines and log each non-empty line
            const lines = data.split('\n');
            for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed) continue;
                // Skip logo/art lines (lines with only %, #, or common logo patterns)
                if (/^[\s%#|]+$/.test(trimmed)) continue;
                if (trimmed.match(/^%+$|^#+$/)) continue;
                if (trimmed.includes('%%%%%%%%') || trimmed.includes('############')) continue;
                this.logToConsole(line, type === 'stderr' ? 'error' : 'info');
            }
        }) as EventListener);

        // Listen to simulation status events from backend
        window.addEventListener('openmc-simulation-status', ((evt: CustomEvent) => {
            const event = evt.detail as SimulationStatusEvent;
            console.log('[Simulation] Status event:', event.status, 'processId:', event.processId);
            this.lastSimulationStatus = event.status;

            // Update running state based on status
            if (event.status === 'completed' || event.status === 'failed' || event.status === 'cancelled') {
                this.isRunning = false;
                this.simulationProgress = undefined;
                if (event.result) {
                    this.simulationRunner.onSimulationFinished(event.result);
                }

                // Log final status to console
                if (event.status === 'completed') {
                    this.logToConsole('Simulation completed successfully');
                    if (event.result?.timing) {
                        this.logToConsole(`Duration: ${event.result.timing.duration.toFixed(1)}s`);
                    }
                } else if (event.status === 'failed') {
                    this.logToConsole(`Simulation failed: ${event.result?.error || 'Unknown error'}`, 'error');
                } else if (event.status === 'cancelled') {
                    this.logToConsole('Simulation cancelled by user', 'warn');
                }
            } else if (event.status === 'running' || event.status === 'starting') {
                this.isRunning = true;
            }

            this.publishUiContext();
            this.update();
        }) as EventListener);

        this.contextActionsHandle = this.contextActions.onDidChange(() => this.update());

        this.toDispose.push(this.aiAskService.onDidChangeAskAiActions(() => this.update()));
        void this.aiAskService.refreshAskAiActions();

        this.publishUiContext();
        this.updateTitle();
        this.update();

        // Set up periodic state sync to prevent UI from getting stuck
        setInterval(() => {
            // If we think we're running but the runner doesn't, sync the state
            if (this.isRunning && !this.simulationRunner['_isRunning']) {
                console.log('[Simulation] State sync: resetting isRunning flag');
                this.isRunning = false;
                this.simulationProgress = undefined;
                this.update();
            }
        }, 2000); // Check every 2 seconds

        // Re-attach to any simulation already running in the backend. Status
        // events are one-shot pushes, so after a tab reload (or a project open
        // while a run is in flight) the UI would otherwise look idle and Stop
        // would not work. Attempt again when a project is (re)loaded.
        this.tryReattachToActiveSimulation();
        this.stateManager.onStateReload(() => this.tryReattachToActiveSimulation());
    }

    /**
     * Ask the simulation runner to re-attach to a backend run for this project.
     */
    private async tryReattachToActiveSimulation(): Promise<void> {
        const projectPath = this.stateManager.projectPath;
        if (!projectPath || this.isRunning) {
            return;
        }
        try {
            const attached = await this.simulationRunner.reattachToActiveSimulation(path.dirname(projectPath));
            if (attached) {
                this.logToConsole('Re-attached to a simulation already running in the backend', 'info');
            }
        } catch (error) {
            console.warn('[Simulation] Re-attach failed:', error);
        }
    }

    /**
     * Called when the widget is activated (becomes visible/focused).
     * Sync the running state with the simulation runner.
     */
    protected onActivateRequest(msg: any): void {
        super.onActivateRequest(msg);
        // Sync state with runner when widget becomes active
        const runnerState = (this.simulationRunner as any)['_isRunning'];
        if (this.isRunning !== runnerState) {
            console.log(`[Simulation] Sync on activate: widget=${this.isRunning}, runner=${runnerState}`);
            this.isRunning = runnerState;
            this.update();
        }
    }

    /**
     * Dispose the widget and clean up resources.
     */
    dispose(): void {
        this.stopLogPolling();
        this.visibilityHandle?.dispose();
        this.contextActionsHandle?.dispose();
        super.dispose();
    }

    /**
     * Called when the widget becomes visible.
     * Requests the nuke-core status bar to be visible.
     */
    protected onAfterShow(msg: any): void {
        super.onAfterShow(msg);
        this.visibilityHandle = this.statusBarVisibility.requestVisibility('openmc-studio');
        this.publishUiContext();
        void this.aiAskService.refreshAskAiActions();
    }

    /**
     * Called when the widget is hidden.
     * Releases the status bar visibility request.
     */
    protected onBeforeHide(msg: any): void {
        this.visibilityHandle?.dispose();
        this.visibilityHandle = undefined;
        super.onBeforeHide(msg);
    }

    /**
     * Update the widget title with dirty indicator and project name.
     */
    private updateTitle(): void {
        if (!this.stateManager.hasProject) {
            this.title.label = SimulationDashboardWidget.LABEL;
            return;
        }
        const state = this.stateManager.getState();
        const dirtyIndicator = this.stateManager.isDirty ? '● ' : '';
        this.title.label = `${dirtyIndicator}${state.metadata.name}`;
    }

    /**
     * Programmatically switch to a specific dashboard tab.
     * @param tabId - Tab id to activate.
     */
    public setActiveTab(tabId: string): void {
        this.activeTab = tabId;
        this.publishUiContext();
        this.update();
    }

    /** Publish the active dashboard tab, run lifecycle, and validation counts. */
    protected publishUiContext(): void {
        const tabs = this.stateManager.hasProject ? this.tabRegistry.getTabs(this.stateManager.getState()) : [];
        const active = tabs.find((tab) => tab.id === this.activeTab) ?? tabs[0];
        this.uiContext.setActiveTab('dashboard', active && { id: active.id, label: active.label });
        this.uiContext.setRunState('dashboard', runStateForSimulationStatus(this.lastSimulationStatus));
        if (this.validationRan) {
            this.uiContext.setValidationSummary('dashboard', summarizeValidationIssues(this.validationIssues));
        }
    }

    /** Execute one resolved prompt action; the neutral command opens the chat. */
    private async runAskAiAction(action: NukeAskAiActionLike): Promise<void> {
        const result = await this.aiAskService.executeAskAiAction(action.id);
        if (!result.ok) {
            await this.messageService.warn(result.message ?? 'NukeAI could not open the action.', { timeout: 6000 });
        }
    }

    /**
     * Render the dashboard main layout.
     * @returns The React element tree for the widget.
     */
    protected render(): React.ReactNode {
        const state = this.stateManager.getState();
        const hasProject = this.stateManager.hasProject;
        const tabs = hasProject ? this.tabRegistry.getTabs(state) : [];
        const activeTab = tabs.find((tab) => tab.id === this.activeTab) ?? tabs[0];

        return (
            <div className="simulation-dashboard">
                {this.renderHeader(state, hasProject)}
                {this.renderImportReport()}
                {hasProject ? (
                    <>
                        {this.renderTabs(tabs)}
                        <div className="dashboard-content">{activeTab?.render(this, state)}</div>
                    </>
                ) : (
                    this.renderProjectLanding()
                )}
                {this.showNewProjectDialog && (
                    <NewProjectDialog
                        onCancel={() => this.closeNewProjectDialog()}
                        onCreate={(request) => this.createProjectFromTemplate(request)}
                    />
                )}
            </div>
        );
    }

    private renderProjectLanding(): React.ReactNode {
        return (
            <div className="dashboard-content openmc-project-landing">
                <NukeEmptyState
                    iconNode={<span className="openmc-brand openmc-brand-openmc openmc-brand-color openmc-empty-logo" />}
                    title="No OpenMC project"
                    message="Start with a blank model or a runnable example for particle transport."
                >
                    <button type="button" className="theia-button primary" onClick={() => this.openNewProjectDialog()}>
                        <i className="codicon codicon-library" aria-hidden="true" />
                        Browse templates
                    </button>
                    <button type="button" className="theia-button secondary" onClick={() => void this.openProject()}>
                        <i className="codicon codicon-folder-opened" aria-hidden="true" />
                        Open project
                    </button>
                    <button type="button" className="theia-button secondary" onClick={() => void this.importXML()}>
                        <i className="codicon codicon-file-code" aria-hidden="true" />
                        Import XML
                    </button>
                </NukeEmptyState>
            </div>
        );
    }

    /**
     * Render the structured XML import report above the dashboard tabs.
     * @returns Report panel, or null when no import has run.
     */
    private renderImportReport(): React.ReactNode {
        const report = this.importReport;
        if (!report) {
            return null;
        }
        const counts = report.imported;
        const countText = [
            `${counts.materials} materials`,
            `${counts.surfaces} surfaces`,
            `${counts.cells} cells`,
            `${counts.universes} universes`,
            `${counts.lattices} lattices`,
            `${counts.tallies} tallies`,
            `${counts.meshes} meshes`,
            `${counts.plots} plots`,
            `${counts.sources} sources`
        ].join(' · ');
        const hasIssues = report.ignored.length > 0 || report.needsAttention.length > 0;
        return (
            <div className={`import-report ${hasIssues ? 'has-issues' : ''}`} role="status" aria-live="polite">
                <div className="import-report-head">
                    <div>
                        <strong>XML import report</strong>
                        <span className="import-report-files">
                            {report.files.length > 0 ? report.files.join(', ') : 'No XML files parsed'}
                        </span>
                    </div>
                    <Tooltip content="Dismiss report" position="left">
                        <button
                            className="theia-button secondary icon-only"
                            onClick={() => this.dismissImportReport()}
                            aria-label="Dismiss import report"
                        >
                            <i className="codicon codicon-close"></i>
                        </button>
                    </Tooltip>
                </div>
                <div className="import-report-counts">{countText}</div>
                {report.ignored.length > 0 && (
                    <div className="import-report-section">
                        <span className="import-report-label">Ignored</span>
                        <ul>
                            {report.ignored.map((message) => (
                                <li key={message}>{message}</li>
                            ))}
                        </ul>
                    </div>
                )}
                {report.needsAttention.length > 0 && (
                    <div className="import-report-section">
                        <span className="import-report-label">Needs attention</span>
                        <ul>
                            {report.needsAttention.map((message) => (
                                <li key={message}>{message}</li>
                            ))}
                        </ul>
                    </div>
                )}
                {!hasIssues && <div className="import-report-clean">Every parsed construct mapped to the project state.</div>}
            </div>
        );
    }

    private editingProjectName = false;
    private newProjectName = '';
    private newProjectDescription = '';

    /**
     * Render the dashboard header with project info and action buttons.
     * @param state - Current OpenMC simulation state.
     * @returns Header React node.
     */
    private renderHeader(state: OpenMCState, hasProject: boolean): React.ReactNode {
        const contextActions = this.contextActions
            .getActions('openmc.dashboard')
            .filter(({ commandId }) => this.commands.getCommand(commandId) !== undefined);
        const promptActions = this.aiAskService
            .getResolvedActions()
            .map((action) =>
                this.isRunning && action.id === OPENMC_CREATE_PROJECT_PROMPT_ACTION
                    ? { ...action, disabledReason: 'Stop the simulation before creating a project.' }
                    : action
            );
        const askAiActions = [
            ...contextActions.map(({ id, label, description }, order) => ({ id, title: label, description, group: 'Context', order })),
            ...promptActions
        ];
        return (
            <div className="dashboard-header">
                <div className="project-info">
                    <span className="dashboard-eyebrow">
                        <span
                            className="openmc-brand openmc-brand-openmc openmc-brand-color dashboard-eyebrow-icon"
                            aria-hidden="true"
                        ></span>
                        OpenMC Studio
                    </span>
                    {hasProject &&
                        (this.editingProjectName ? (
                            <div className="project-name-edit">
                                <input
                                    type="text"
                                    className="project-name-input"
                                    value={this.newProjectName}
                                    onChange={(e) => {
                                        this.newProjectName = e.target.value;
                                        this.update();
                                    }}
                                    placeholder="Project name"
                                    autoFocus
                                />
                                <input
                                    type="text"
                                    className="project-desc-input"
                                    value={this.newProjectDescription}
                                    onChange={(e) => {
                                        this.newProjectDescription = e.target.value;
                                        this.update();
                                    }}
                                    placeholder="Description (optional)"
                                />
                                <Tooltip content="Save" position="top">
                                    <button className="theia-button primary small" onClick={() => this.saveProjectName()}>
                                        <i className="codicon codicon-check"></i>
                                    </button>
                                </Tooltip>
                                <Tooltip content="Cancel" position="top">
                                    <button
                                        className="theia-button secondary small"
                                        onClick={() => {
                                            this.editingProjectName = false;
                                            this.update();
                                        }}
                                    >
                                        <i className="codicon codicon-close"></i>
                                    </button>
                                </Tooltip>
                            </div>
                        ) : (
                            <h2 onClick={() => this.startEditProjectName()}>
                                {state.metadata.name}
                                <Tooltip content="Rename project" position="right">
                                    <i className="codicon codicon-edit edit-icon"></i>
                                </Tooltip>
                            </h2>
                        ))}
                    {hasProject && state.metadata.description && !this.editingProjectName && (
                        <p className="project-description">{state.metadata.description}</p>
                    )}
                </div>
                <div className="project-actions" role="toolbar" aria-label="Project actions">
                    {hasProject && (
                        <>
                            <div className="project-actions-group">
                                <Tooltip content="New Project" position="bottom">
                                    <button className="theia-button secondary" aria-label="New project" onClick={() => this.newProject()}>
                                        <i className="codicon codicon-new-file"></i>
                                    </button>
                                </Tooltip>
                                <Tooltip content="Open Project" position="bottom">
                                    <button className="theia-button secondary" aria-label="Open project" onClick={() => this.openProject()}>
                                        <i className="codicon codicon-folder-opened"></i>
                                    </button>
                                </Tooltip>
                                <Tooltip content="Save Project" position="bottom">
                                    <button className="theia-button secondary" aria-label="Save project" onClick={() => this.saveProject()}>
                                        <i className="codicon codicon-save"></i>
                                    </button>
                                </Tooltip>
                            </div>
                            <span className="project-actions-divider" aria-hidden="true"></span>
                            <div className="project-actions-group">
                                <Tooltip content="Generate XML Files" position="bottom">
                                    <button
                                        className="theia-button secondary"
                                        aria-label="Generate XML files"
                                        onClick={() => this.generateXML()}
                                    >
                                        <i className="codicon codicon-file-code"></i>
                                    </button>
                                </Tooltip>
                            </div>
                        </>
                    )}
                    <NukeAskAiMenu
                        actions={askAiActions}
                        label="Ask AI about this project"
                        showLabel={false}
                        showChevron
                        onExecute={(action) => {
                            const contextAction = contextActions.find(({ id }) => id === action.id);
                            if (contextAction) {
                                void this.commands.executeCommand(contextAction.commandId);
                            } else {
                                void this.runAskAiAction(action);
                            }
                        }}
                    />
                </div>
            </div>
        );
    }

    /**
     * Render the tab selector for all dashboard sections.
     * @param tabs - Registered dashboard tabs to display.
     * @returns Tabs React node.
     */
    private renderTabs(tabs: DashboardTabContribution[]): React.ReactNode {
        return (
            <div className="dashboard-tabs">
                {tabs.map((tab) => (
                    <Tooltip key={tab.id} content={tab.label} position="bottom">
                        <button
                            className={`tab-button ${this.activeTab === tab.id ? 'active' : ''}`}
                            aria-label={tab.label}
                            onClick={() => {
                                this.activeTab = tab.id;
                                this.publishUiContext();
                                this.update();
                            }}
                        >
                            <i className={`codicon codicon-${tab.icon}`}></i>
                            <span className="tab-label">{tab.label}</span>
                        </button>
                    </Tooltip>
                ))}
            </div>
        );
    }

    // ============================================================================
    // Helper Methods
    // ============================================================================

    /**
     * Append a message to the simulation console output.
     * @param message - Message text to log.
     * @param type - Log severity level.
     */
    public logToConsole(message: string, type: 'info' | 'error' | 'warn' = 'info'): void {
        this.consoleOutput.push({
            type,
            message,
            timestamp: new Date()
        });
        // Keep only last 500 lines
        if (this.consoleOutput.length > 500) {
            this.consoleOutput = this.consoleOutput.slice(-500);
        }
        this.update();
        // Auto-scroll to bottom
        setTimeout(() => {
            const content = this.consoleContentRef.current;
            if (content) {
                content.scrollTop = content.scrollHeight;
            }
        }, 0);
    }

    // ============================================================================
    // File-based Log Polling (similar to optimization widget)
    // ============================================================================

    /**
     * Start polling the simulation runner for log file updates.
     */
    private startLogPolling(): void {
        if (this.logPollInterval) {
            window.clearInterval(this.logPollInterval);
        }

        // Poll for log updates every 2 seconds
        this.logPollInterval = window.setInterval(async () => {
            if (!this.currentProcessId) return;

            try {
                const result = await this.simulationRunner.getSimulationLog(this.currentProcessId);
                if (result.success && result.logContent) {
                    // Only update if content changed
                    if (result.logContent !== this.loadedLogContent) {
                        this.loadedLogContent = result.logContent;
                        this.applyLogFilter();
                        this.update();

                        // Auto-scroll to bottom
                        setTimeout(() => {
                            const content = this.consoleContentRef.current;
                            if (content) {
                                content.scrollTop = content.scrollHeight;
                            }
                        }, 0);
                    }
                }
            } catch (error) {
                // Silently fail on polling errors
            }
        }, 2000);
    }

    /**
     * Stop log polling and perform a final log load.
     */
    private stopLogPolling(): void {
        if (this.logPollInterval) {
            window.clearInterval(this.logPollInterval);
            this.logPollInterval = undefined;
        }
        // Final log load
        if (this.currentProcessId) {
            this.loadFinalLog();
        }
    }

    /**
     * Perform one final log load after polling stops.
     */
    private async loadFinalLog(): Promise<void> {
        if (!this.currentProcessId) return;

        try {
            const result = await this.simulationRunner.getSimulationLog(this.currentProcessId);
            if (result.success && result.logContent) {
                this.loadedLogContent = result.logContent;
                this.applyLogFilter();
                this.update();
            }
        } catch (error) {
            console.error('[SimulationDashboard] Error loading final log:', error);
        }
    }

    /**
     * Apply the current filter string to loaded log content.
     */
    private applyLogFilter(): void {
        if (!this.logFilter) {
            this.filteredLogContent = '';
            return;
        }

        const filterLower = this.logFilter.toLowerCase();
        const lines = this.loadedLogContent.split('\n');
        const filtered = lines.filter((line) => line.toLowerCase().includes(filterLower)).join('\n');
        this.filteredLogContent = filtered;
    }

    /**
     * Update the log filter and re-apply filtering.
     * @param filter - Search filter string.
     */
    public filterLogContent(filter: string): void {
        this.logFilter = filter;
        this.applyLogFilter();
        this.update();
    }

    // ============================================================================
    // Action Handlers
    // ============================================================================

    /**
     * Open the CSG Builder widget.
     * @see {@link CSGBuilderWidget}
     */
    public async openCSGBuilder(): Promise<void> {
        const widget = await this.widgetManager.getOrCreateWidget(CSGBuilderWidget.ID);
        await this.shell.addWidget(widget, { area: 'main' });
        await this.shell.activateWidget(widget.id);
    }

    /**
     * Open the DAGMC Editor for the loaded DAGMC file.
     * @see {@link DAGMCEditorWidget}
     */
    public async openDagmcEditor(): Promise<void> {
        const state = this.stateManager.getState();
        if (state.settings?.dagmcFile) {
            await this.commands.executeCommand('openmc.openDAGMCEditor', state.settings.dagmcFile);
        } else {
            this.messageService.warn('No DAGMC file loaded');
        }
    }

    /**
     * Open the Optimization Study widget.
     * @see {@link OptimizationWidget}
     */
    public async openOptimizationStudy(): Promise<void> {
        const widget = await this.widgetManager.getOrCreateWidget(OptimizationWidget.ID);
        await this.shell.addWidget(widget, { area: 'main' });
        await this.shell.activateWidget(widget.id);
    }

    /**
     * Open the MGXS Generator window (quick access from the Random Ray tab).
     * @see {@link MgxsGeneratorWidget}
     */
    public async openMgxsGeneratorWindow(): Promise<void> {
        await this.commands.executeCommand('openmc.openMgxsGenerator');
    }

    /**
     * Open the New Project template picker.
     */
    public openNewProjectDialog(): void {
        this.showNewProjectDialog = true;
        this.update();
    }

    /**
     * Close the New Project template picker without creating anything.
     */
    public closeNewProjectDialog(): void {
        this.showNewProjectDialog = false;
        this.update();
    }

    /**
     * Dismiss the last XML import report.
     */
    public dismissImportReport(): void {
        this.importReport = undefined;
        this.update();
    }

    /**
     * Create a project from the selected template and open the Simulation tab.
     * @param request - Template id, project name, and parameter values.
     */
    public createProjectFromTemplate(request: NewProjectRequest): void {
        const state: OpenMCState = buildProjectTemplate(request.templateId, request.parameters);
        state.metadata.name = request.name;
        this.stateManager.clearProjectPath();
        this.stateManager.setState(state);
        this.showNewProjectDialog = false;
        this.importReport = undefined;
        this.activeTab = 'simulation';
        this.validationRan = false;
        this.validationIssues = [];
        this.lastSimulationStatus = undefined;
        this.uiContext.setValidationSummary('dashboard', undefined);
        this.publishUiContext();
        this.update();
        this.messageService.info(`Created ${request.name} from the ${request.templateId} template`);
    }

    /**
     * Open the New Project template picker (toolbar action).
     */
    private async newProject(): Promise<void> {
        this.openNewProjectDialog();
    }

    /**
     * Enter project name editing mode.
     */
    private startEditProjectName(): void {
        this.editingProjectName = true;
        this.newProjectName = this.stateManager.getState().metadata.name;
        this.newProjectDescription = this.stateManager.getState().metadata.description || '';
        this.update();
    }

    /**
     * Save the edited project name and description to state.
     */
    private saveProjectName(): void {
        if (!this.newProjectName.trim()) {
            this.messageService.error('Project name cannot be empty');
            return;
        }

        this.stateManager.updateMetadata({
            name: this.newProjectName.trim(),
            description: this.newProjectDescription.trim() || undefined
        });

        this.editingProjectName = false;
        this.updateTitle();
        this.messageService.info('Project renamed');
    }

    /**
     * Open an existing OpenMC project file.
     */
    private async openProject(): Promise<void> {
        const props: OpenFileDialogProps = {
            title: 'Open OpenMC Project',
            canSelectFiles: true,
            canSelectFolders: false,
            filters: {
                'OpenMC Project': ['nuke-openmc', 'json'],
                'All Files': ['*']
            }
        };

        const uri = await this.fileDialogService.showOpenDialog(props);
        if (uri) {
            try {
                const result = await this.studioService.getBackendService().loadProject(uri.path.toString());
                if (result.success && result.project) {
                    this.stateManager.setState(result.project.state);
                    this.stateManager.setProjectPath(uri.path.toString());
                    this.stateManager.markClean();
                    this.messageService.info(`Opened project: ${result.project.state.metadata.name}`);
                    for (const warning of result.warnings ?? []) {
                        this.messageService.warn(warning);
                    }
                } else {
                    this.messageService.error(`Failed to open project: ${result.error}`);
                }
            } catch (error) {
                this.messageService.error(`Error opening project: ${error}`);
            }
        }
    }

    /**
     * Save the current project to its existing path, or prompt for one.
     */
    private async saveProject(): Promise<void> {
        if (this.stateManager.projectPath) {
            await this.doSave(this.stateManager.projectPath);
        } else {
            await this.saveProjectAs();
        }
    }

    /**
     * Prompt for a save location and save the project.
     */
    private async saveProjectAs(): Promise<void> {
        const props: SaveFileDialogProps = {
            title: 'Save OpenMC Project',
            inputValue: `${this.stateManager.getState().metadata.name}.nuke-openmc`
        };

        const uri = await this.fileDialogService.showSaveDialog(props);
        if (uri) {
            await this.doSave(uri.path.toString());
        }
    }

    /**
     * Perform the project save operation via the backend.
     * @param path - File path to save to.
     */
    private async doSave(path: string): Promise<void> {
        try {
            const result = await this.studioService.getBackendService().saveProject({
                projectPath: path,
                state: this.stateManager.getState()
            });
            if (result.success) {
                this.stateManager.setProjectPath(path);
                this.stateManager.markClean();
                this.messageService.info('Project saved successfully');
            } else {
                this.messageService.error(`Failed to save: ${result.error}`);
            }
        } catch (error) {
            this.messageService.error(`Error saving project: ${error}`);
        }
    }

    /**
     * Generate OpenMC XML input files in a selected directory.
     */
    private async generateXML(): Promise<void> {
        // Use last simulation directory as default (strip 'logs' if present)
        let defaultFolder: FileStat | undefined;
        if (this.lastSimulationDirectory) {
            const dir = this.lastSimulationDirectory.replace(/[\\/]logs$/, '');
            defaultFolder = FileStat.dir(new URI(dir));
        }

        const props: OpenFileDialogProps = {
            title: 'Select Output Directory for XML Files',
            canSelectFiles: false,
            canSelectFolders: true
        };

        const uri = await this.fileDialogService.showOpenDialog(props, defaultFolder);
        if (!uri) {
            return;
        }

        // Save the selected directory for next time
        this.lastSimulationDirectory = uri.path.toString();

        this.logToConsole(`Generating XML files in ${uri.path.toString()}...`);

        const state = this.stateManager.getState();
        const hasCSG = state.geometry.cells.length > 0;
        const hasDagmc = !!state.settings.dagmcFile;

        try {
            const result = await this.xmlService.generateXML({
                state,
                outputDirectory: uri.path.toString(),
                files: {
                    materials: true,
                    settings: true,
                    geometry: hasCSG || hasDagmc, // Generate for DAGMC too (needs dagmc_universe reference)
                    tallies: state.tallies.length > 0,
                    plots: false
                },
                crossSectionsPath: this.nukeCoreService.getCrossSectionsPath()
            });

            if (result.success) {
                this.messageService.info(`Generated XML files: ${result.generatedFiles.map((f) => f.split('/').pop()).join(', ')}`);
                this.logToConsole(`Generated: ${result.generatedFiles.map((f) => f.split('/').pop()).join(', ')}`);
            } else {
                this.messageService.error(`Failed to generate XML: ${result.error}`);
                this.logToConsole(`XML generation failed: ${result.error}`, 'error');
            }
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            this.messageService.error(`Error generating XML: ${msg}`);
            this.logToConsole(`XML generation error: ${msg}`, 'error');
        }
    }

    /**
     * Import OpenMC XML files from a directory into the current project.
     */
    async importXML(): Promise<void> {
        // Use last simulation directory as default (strip 'logs' if present)
        let defaultFolder: FileStat | undefined;
        if (this.lastSimulationDirectory) {
            const dir = this.lastSimulationDirectory.replace(/[\\/]logs$/, '');
            defaultFolder = FileStat.dir(new URI(dir));
        }

        const props: OpenFileDialogProps = {
            title: 'Select Directory with XML Files',
            canSelectFiles: false,
            canSelectFolders: true
        };

        const uri = await this.fileDialogService.showOpenDialog(props, defaultFolder);
        if (!uri) {
            return;
        }

        // Save the selected directory for next time
        this.lastSimulationDirectory = uri.path.toString();

        this.logToConsole(`Importing XML from ${uri.path.toString()}...`);

        try {
            const result = await this.studioService.getBackendService().importXML({
                directory: uri.path.toString(),
                options: {
                    mergeStrategy: 'replace',
                    validate: true
                }
            });

            if (result.success && result.state) {
                this.stateManager.setState(result.state);
                this.importReport = result.report;
                const matCount = result.state.materials?.length || 0;
                const cellCount = result.state.geometry?.cells?.length || 0;
                const surfCount = result.state.geometry?.surfaces?.length || 0;
                this.messageService.info(`Imported XML files with ${result.warnings?.length || 0} warnings`);
                this.logToConsole(`Imported ${matCount} materials, ${cellCount} cells, ${surfCount} surfaces`);

                // Debug: log first surface
                if (result.state.geometry?.surfaces?.length > 0) {
                    const firstSurf = result.state.geometry.surfaces[0];
                    console.log('[ImportXML] First surface:', firstSurf);
                }

                if (result.warnings && result.warnings.length > 0) {
                    console.warn('[OpenMC Studio] Import warnings:', result.warnings);
                    result.warnings.forEach((w) => this.logToConsole(`Warning: ${w}`, 'warn'));
                }
            } else {
                this.importReport = result.report;
                this.messageService.error(`Failed to import XML: ${result.errors.join(', ')}`);
                this.logToConsole(`Import failed: ${result.errors.join(', ')}`, 'error');
            }
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            this.messageService.error(`Error importing XML: ${msg}`);
            this.logToConsole(`Import error: ${msg}`, 'error');
        }
    }

    /** Pick a Nuke Core environment for OpenMC and refresh the Environment card. */
    public async changeEnvironment(): Promise<void> {
        await this.environmentService.selectEnvironment();
        this.update();
    }

    /** Install the required OpenMC packages in the selected environment. */
    public async installPackages(): Promise<void> {
        await this.environmentService.ensureOpenMC();
        this.update();
    }

    /**
     * Validate the model, generate XML, and start the OpenMC simulation.
     */
    public async runSimulation(): Promise<void> {
        // First validate
        const validation = await this.validateModel();
        if (!validation.valid) {
            const errors = validation.issues.filter((i) => i.severity === 'error').length;
            this.messageService.error(`Cannot run simulation: ${errors} validation errors. Check the Simulation tab for details.`);
            this.logToConsole(`Validation failed: ${errors} errors`, 'error');
            return;
        }

        // Check OpenMC availability (with fallback discovery across all envs)
        const openmcCheck = await this.nukeCoreService.detectPythonWithRequirements({
            requiredPackages: STUDIO_CORE_PACKAGES,
            searchWorkspaceVenvs: true
        });
        if (!openmcCheck.success || !openmcCheck.command) {
            this.messageService.error(openmcCheck.error || 'OpenMC is not available');
            this.logToConsole(openmcCheck.error || 'OpenMC is not available', 'error');
            return;
        }
        if (openmcCheck.warning) {
            this.messageService.warn(openmcCheck.warning);
            this.logToConsole(`Warning: ${openmcCheck.warning}`, 'warn');
        }

        // Select working directory
        // Use last simulation directory as default, but ensure we don't default to the 'logs' subfolder
        let defaultFolder: FileStat | undefined;
        if (this.lastSimulationDirectory) {
            // Make sure we're not pointing to a 'logs' folder
            if (!this.lastSimulationDirectory.endsWith('/logs') && !this.lastSimulationDirectory.endsWith('\\logs')) {
                defaultFolder = FileStat.dir(new URI(this.lastSimulationDirectory));
            } else {
                // Strip the 'logs' part and go to parent
                defaultFolder = FileStat.dir(new URI(this.lastSimulationDirectory.replace(/[\\/]logs$/, '')));
            }
        }

        const props: OpenFileDialogProps = {
            title: 'Select Working Directory for Simulation',
            canSelectFiles: false,
            canSelectFolders: true
        };

        const uri = await this.fileDialogService.showOpenDialog(props, defaultFolder);
        if (!uri) {
            return;
        }

        // Save the selected directory for next time
        this.lastSimulationDirectory = uri.path.toString();

        this.logToConsole(`Starting simulation in ${uri.path.toString()}...`);

        const simState = this.stateManager.getState();
        const simHasCSG = simState.geometry.cells.length > 0;
        const simHasDagmc = !!simState.settings.dagmcFile;

        try {
            // Generate XML first
            this.logToConsole('Generating XML files...');
            const xmlResult = await this.xmlService.generateXML({
                state: simState,
                outputDirectory: uri.path.toString(),
                files: {
                    materials: true,
                    settings: true,
                    geometry: simHasCSG || simHasDagmc, // Generate for DAGMC too (needs dagmc_universe reference)
                    tallies: simState.tallies.length > 0,
                    plots: false
                },
                crossSectionsPath: this.nukeCoreService.getCrossSectionsPath()
            });

            if (!xmlResult.success) {
                this.messageService.error(`Failed to generate XML: ${xmlResult.error}`);
                this.logToConsole(`XML generation failed: ${xmlResult.error}`, 'error');
                return;
            }

            this.logToConsole(`Generated XML files: ${xmlResult.generatedFiles?.join(', ')}`);

            // Check and log cross-sections path
            const xsPath = this.nukeCoreService.getCrossSectionsPath();
            if (xsPath) {
                this.logToConsole(`Using cross-sections: ${xsPath}`);
            } else {
                this.logToConsole('Warning: No cross-sections path configured. Set nuke.openmcCrossSections in preferences.', 'warn');
            }

            // Run simulation
            this.logToConsole('Starting OpenMC simulation...');
            // Auto-expand and focus the Simulation Output console
            this.consoleMaximized = true;
            this.update();
            // Scroll to Simulation Output panel after UI update
            setTimeout(() => {
                const panel = this.consolePanelRef.current;
                if (panel) {
                    panel.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }
            }, 100);
            // Set running state immediately for UI responsiveness
            this.isRunning = true;
            this.update();

            // Particle restart runs capture the restarted particle's track via
            // the CLI -t flag (particle-restart mode ignores the settings.xml
            // track elements — OpenMC src/particle_restart.cpp).
            const restartFile = simState.settings.restartFile;
            const captureEnabled = simState.settings.maxTracks !== undefined || (simState.settings.tracks?.length ?? 0) > 0;
            const args: string[] = [];
            if (needsTrackFlagForRun(restartFile, captureEnabled)) {
                args.push('-t');
            }
            this.expectTracksFile = captureEnabled && (args.length > 0 || !isParticleRestartFile(restartFile));
            this.producedTracksUri = undefined;
            this.producedWeightWindowsUri = undefined;
            this.producedStatepointPath = undefined;

            // Note: runSimulation returns immediately, completion handled by events
            this.simulationRunner.runSimulation({
                workingDirectory: uri.path.toString(),
                restartFile,
                threads: simState.settings.threads,
                mpi: simState.settings.mpi?.enabled
                    ? {
                          enabled: true,
                          processes: simState.settings.mpi.processes,
                          hosts: simState.settings.mpi.hosts
                      }
                    : undefined,
                args: args.length > 0 ? args : undefined,
                // CMFD is C-API-only: when enabled the backend routes to the
                // run_cmfd.py driver instead of the openmc binary. meshRef is
                // resolved to inline bounds here (the backend has no state).
                cmfd: resolveCmfdRunConfig(simState)
            });
            if (simState.settings.threads !== undefined || simState.settings.mpi?.enabled) {
                const mpiText = simState.settings.mpi?.enabled
                    ? `, ${simState.settings.mpi.processes ?? '?'} MPI rank(s)${simState.settings.mpi.hosts?.length ? ` on ${simState.settings.mpi.hosts.join(', ')}` : ''}`
                    : '';
                this.logToConsole(
                    `Parallelism: ${simState.settings.threads !== undefined ? `${simState.settings.threads} OpenMP thread(s)` : 'OpenMC default threads'}${mpiText}`
                );
            }
            if (simState.settings.cmfd?.enabled) {
                this.logToConsole('CMFD acceleration enabled — running via openmc.cmfd C API');
            }
            this.logToConsole('Simulation started (running in background)');
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            this.messageService.error(`Error running simulation: ${msg}`);
            this.logToConsole(`Error: ${msg}`, 'error');
            // Reset running state on error
            this.isRunning = false;
            this.update();
        }
    }

    /**
     * Stop the currently running simulation.
     */
    public async stopSimulation(): Promise<void> {
        this.logToConsole('Stopping simulation...');
        const success = await this.simulationRunner.stopSimulation();

        if (success) {
            this.messageService.info('Simulation stopped');
            this.logToConsole('Simulation stopped by user');
        } else {
            this.messageService.warn('Failed to stop simulation');
            this.logToConsole('Failed to stop simulation', 'warn');
        }

        // Force reset of running state regardless of success
        this.isRunning = false;
        this.simulationProgress = undefined;
        this.update();
    }

    /**
     * After a completed run, check the `tracks/` subfolder (and the tracks
     * subfolder under the configured OpenMC output path) for a track file
     * (`tracks.h5`, or `tracks_p0.h5` for MPI runs) and surface it as an
     * 'Open Tracks' action in the simulation tab.
     */
    protected async detectProducedTracks(): Promise<void> {
        if (!this.expectTracksFile || !this.lastSimulationDirectory) {
            return;
        }
        const outputPath = this.stateManager.getState().settings.output?.path;
        const candidates: string[] = [`${this.lastSimulationDirectory}/tracks`];
        if (outputPath) {
            const outputDir = path.isAbsolute(outputPath) ? outputPath : `${this.lastSimulationDirectory}/${outputPath}`;
            candidates.push(`${outputDir}/tracks`);
        }
        for (const dir of candidates) {
            for (const name of ['tracks.h5', 'tracks_p0.h5']) {
                const uri = new URI(`${dir}/${name}`);
                if (await this.fileService.exists(uri)) {
                    this.producedTracksUri = uri;
                    this.logToConsole(
                        `Track file written: ${path.relative(this.lastSimulationDirectory!, dir)}/${name} — use 'Open Tracks' to view it`
                    );
                    this.update();
                    return;
                }
            }
        }
    }

    /**
     * After a completed run, check the working directory for a weight windows
     * file (`weight_windows.h5`) and surface it as an 'Open Weight Windows'
     * action in the simulation tab.
     */
    protected async detectProducedWeightWindows(): Promise<void> {
        if (!this.lastSimulationDirectory) {
            return;
        }
        const uri = new URI(`${this.lastSimulationDirectory}/weight_windows.h5`);
        if (await this.fileService.exists(uri)) {
            this.producedWeightWindowsUri = uri;
            this.logToConsole('Weight windows file written: weight_windows.h5 — use Open Weight Windows to view it');
            this.update();
        }
    }

    /**
     * After a completed run, resolve the highest-batch statepoint from the
     * runner's output list, falling back to the run and configured output
     * directories. The statepoint surface uses it for the OpenFOAM handoff.
     * @param result - Completed simulation result with the detected output files.
     */
    protected async detectProducedStatepoint(result?: SimulationRunResult): Promise<void> {
        let statepointPath = pickLatestStatepoint(result?.outputFiles ?? []);
        if (statepointPath === undefined && this.lastSimulationDirectory !== undefined) {
            const directories = [this.lastSimulationDirectory];
            const outputPath = this.stateManager.getState().settings.output?.path;
            if (outputPath) {
                directories.push(path.isAbsolute(outputPath) ? outputPath : `${this.lastSimulationDirectory}/${outputPath}`);
            }
            const candidates: string[] = [];
            for (const directory of directories) {
                try {
                    const directoryStat = await this.fileService.resolve(new URI(directory));
                    for (const child of directoryStat.children ?? []) {
                        if (!child.isDirectory) {
                            candidates.push(child.resource.path.toString());
                        }
                    }
                } catch {
                    // Directory not readable; the other candidates still count.
                }
            }
            statepointPath = pickLatestStatepoint(candidates);
        }
        this.producedStatepointPath = statepointPath;
        if (statepointPath !== undefined) {
            const fileName = statepointPath.split(/[\\/]/).pop();
            this.logToConsole(`Statepoint written: ${fileName} — use 'Send to OpenFOAM Studio' to hand off this run`);
        }
        this.update();
    }

    /** Run and project context for the OpenFOAM Studio statepoint handoff. */
    public getOpenFoamHandoffContext(): OpenMcHandoffContext {
        return {
            statepointPath: this.producedStatepointPath,
            modelDirectory: this.lastSimulationDirectory,
            projectPath: this.stateManager.projectPath
        };
    }

    /**
     * Open a file through the standard opener service; registered output
     * viewers (e.g. nuke-visualizer's tracks / particle restart viewers)
     * claim their file kinds via the open-handler chain.
     * @param uri - File to open.
     */
    public async openFile(uri: URI): Promise<void> {
        try {
            const opener = await this.openerService.getOpener(uri);
            await opener.open(uri);
        } catch (error) {
            this.messageService.error(`Failed to open ${uri.path.base}: ${error instanceof Error ? error.message : error}`);
        }
    }

    /**
     * Preview a particle restart file in the registered particle restart viewer.
     * @param path - Absolute path to the restart file.
     */
    public async previewRestartFile(path: string): Promise<void> {
        return this.openFile(new URI(path));
    }

    /**
     * Whether a simulation is currently running.
     */
    public get isSimulationRunning(): boolean {
        return this.isRunning;
    }

    /**
     * Validate the current simulation model and display issues.
     * @returns Validation result with issues list.
     */
    public async validateModel(): Promise<{ valid: boolean; issues: ValidationIssue[] }> {
        this.logToConsole('Validating model...');
        const result = await this.stateManager.validate();
        this.validationIssues = result.issues;
        this.validationRan = true;
        this.activeTab = 'simulation';
        this.publishUiContext();

        const errorCount = result.issues.filter((i) => i.severity === 'error').length;
        const warnCount = result.issues.filter((i) => i.severity === 'warning').length;

        if (result.valid) {
            this.logToConsole('Validation passed');
        } else {
            this.logToConsole(`Validation failed: ${errorCount} errors, ${warnCount} warnings`, 'error');
        }

        result.issues.forEach((issue) => {
            if (issue.severity === 'error') {
                this.logToConsole(`[${issue.category}] ${issue.message}`, 'error');
            } else if (issue.severity === 'warning') {
                this.logToConsole(`[${issue.category}] ${issue.message}`, 'warn');
            }
        });

        this.update();
        return result;
    }

    // ============================================================================
    // Settings Updaters
    // ============================================================================

    /**
     * Update the simulation run mode and initialize default settings.
     * @param mode - New run mode (eigenvalue, fixed source, or volume).
     */
    public updateRunMode(mode: OpenMCRunSettings['mode']): void {
        const current = this.stateManager.getState().settings.run;
        let newRunSettings: OpenMCRunSettings;

        if (mode === 'eigenvalue') {
            newRunSettings = {
                mode: 'eigenvalue',
                particles: (current as any).particles || 1000,
                inactive: 10,
                batches: (current as any).batches || 100
            };
        } else if (mode === 'fixed source') {
            newRunSettings = {
                mode: 'fixed source',
                particles: (current as any).particles || 1000,
                batches: (current as any).batches || 10
            };
        } else {
            newRunSettings = {
                mode: 'volume',
                samples: 1000000
            };
        }

        this.updateSetting('run', newRunSettings);
    }

    /**
     * Update a single setting key in the current state.
     * @param key - Setting key to update.
     * @param value - New value for the setting.
     */
    public updateSetting<K extends keyof OpenMCSettings>(key: K, value: OpenMCSettings[K]): void {
        this.stateManager.updateSettings({
            ...this.stateManager.getState().settings,
            [key]: value
        });
    }
}
