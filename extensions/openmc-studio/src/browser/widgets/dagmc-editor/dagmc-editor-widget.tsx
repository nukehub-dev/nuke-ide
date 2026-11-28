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
 * DAGMC Editor Widget
 *
 * Visual editor for DAGMC faceted geometry files using pydagmc.
 * Features:
 * - View volumes with material assignments
 * - Reassign materials to volumes
 * - Group management (create/edit groups)
 * - Volume/surface properties inspection
 *
 * @module openmc-studio/browser
 */

import * as React from '@theia/core/shared/react';
import * as path from 'path';
import { injectable, inject, postConstruct } from '@theia/core/shared/inversify';
import { ReactWidget } from '@theia/core/lib/browser/widgets/react-widget';
import { CommandRegistry } from '@theia/core/lib/common/command';
import { MessageService } from '@theia/core/lib/common/message-service';
import { ConfirmDialog } from '@theia/core/lib/browser/dialogs';
import { FileDialogService, OpenFileDialogProps, SaveFileDialogProps } from '@theia/filesystem/lib/browser';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { OpenMCStateManager } from '../../openmc-state-manager';
import { OpenMCUiContextService } from '../../capabilities/openmc-ui-context-service';
import { OpenMCAiAskService } from '../../capabilities/openmc-ask-ai-service';
import { OPENMC_EXPLAIN_FINDING_PROMPT_ACTION, OPENMC_FIX_FINDING_PROMPT_ACTION } from '../../capabilities/openmc-prompt-actions';
import { OpenMCStudioService } from '../../openmc-studio-service';
import { OpenMCXMLGenerationService } from '../../xml-generator/xml-generation-service';
import { NukeCoreService, NukeCoreStatusBarVisibility, NukeCoreStatusBarVisibilityService } from 'nuke-core/lib/common';
import { NukeContextActionRegistry } from 'nuke-core/lib/common/nuke-context-action-protocol';
import {
    availableNukeActionDescriptors,
    NukeActionMenu,
    NukeAskAiMenu,
    Tooltip,
    NukeSelect,
    type NukeActionDescriptor,
    type NukeAskAiActionLike
} from 'nuke-essentials/lib/theme/browser/components';
import { PreferenceService } from '@theia/core/lib/common/preferences';
import { DAGMCInfo, DAGMCVolume } from '../../../common/openmc-state-schema';
import { OpenMCStudioBackendService, CADImportResult } from '../../../common/openmc-studio-protocol';

// Import from nuke-visualizer for 3D preview
import { VisualizerWidget } from 'nuke-visualizer/lib/browser/visualizer-widget';
import { OpenMCService } from 'nuke-visualizer/lib/browser/plugins/openmc/openmc-service';
import { WidgetManager, ApplicationShell } from '@theia/core/lib/browser';
import URI from '@theia/core/lib/common/uri';

// Internal types for DAGMC editor

/**
 * Extended DAGMC volume with optional computed properties.
 */
interface DAGMCVolumeExtended extends Omit<DAGMCVolume, 'material'> {
    /** Assigned material name. */
    material?: string;
    /** Number of triangles in the volume mesh. */
    numTriangles: number;
    /** Surface area in cm². */
    surfaceArea?: number;
    /** Volume in cm³. */
    volume?: number;
}

/**
 * DAGMC group definition for material or boundary grouping.
 */
interface DAGMCGroup {
    /** Group name. */
    name: string;
    /** Group classification type. */
    type: 'material' | 'boundary' | 'other';
    /** Number of volumes in the group. */
    volumeCount: number;
    /** Volume ids belonging to the group. */
    volumes: number[];
}

/**
 * Complete DAGMC model data loaded from a file.
 */
interface DAGMCModelData {
    /** Absolute file path. */
    filePath: string;
    /** File name without path. */
    fileName: string;
    /** Total volume count. */
    volumeCount: number;
    /** Total surface count. */
    surfaceCount: number;
    /** Total vertex/triangle count. */
    vertices: number;
    /** Materials mapped to their volume usage. */
    materials: Record<string, { volumeCount: number; volumes: number[] }>;
    /** Extended volume data. */
    volumes: DAGMCVolumeExtended[];
    /** Defined groups. */
    groups: DAGMCGroup[];
    /** Axis-aligned bounding box. */
    boundingBox: {
        /** Minimum corner coordinates. */
        min: [number, number, number];
        /** Maximum corner coordinates. */
        max: [number, number, number];
    };
}

/** Active tab in the DAGMC editor. */
type EditorTab = 'volumes' | 'materials' | 'groups' | 'properties' | 'faceting' | 'overrides';

/** User-facing labels published with the active DAGMC editor tab. */
const DAGMC_TAB_LABELS: Readonly<Record<EditorTab, string>> = Object.freeze({
    volumes: 'Volumes',
    materials: 'Materials',
    groups: 'Groups',
    overrides: 'Overrides',
    properties: 'Properties',
    faceting: 'Faceting'
});

/**
 * Visual editor for DAGMC faceted geometry files.
 *
 * Supports viewing volumes, reassigning materials, managing groups,
 * and launching 3D previews of the mesh geometry.
 *
 * @see {@link CSGBuilderWidget} for CSG geometry editing
 */
@injectable()
export class DAGMCEditorWidget extends ReactWidget {
    /** Unique widget identifier. */
    static readonly ID = 'openmc-dagmc-editor';
    /** Display label for the widget title. */
    static readonly LABEL = 'DAGMC Editor';

    @inject(MessageService)
    protected readonly messageService!: MessageService;

    @inject(OpenMCStateManager)
    protected readonly stateManager!: OpenMCStateManager;

    @inject(OpenMCStudioService)
    protected readonly studioService!: OpenMCStudioService;

    @inject(FileDialogService)
    protected readonly fileDialogService!: FileDialogService;

    @inject(FileService)
    protected readonly fileService!: FileService;

    @inject(PreferenceService)
    protected readonly preferences!: PreferenceService;

    @inject(NukeCoreService)
    protected readonly nukeCoreService!: NukeCoreService;

    @inject(OpenMCStudioBackendService)
    protected readonly backendService!: OpenMCStudioBackendService;

    @inject(OpenMCXMLGenerationService)
    protected readonly xmlService!: OpenMCXMLGenerationService;

    @inject(CommandRegistry)
    protected readonly commandRegistry!: CommandRegistry;

    @inject(NukeContextActionRegistry)
    protected readonly contextActions!: NukeContextActionRegistry;

    @inject(OpenMCService)
    protected readonly openmcService!: OpenMCService;

    @inject(WidgetManager)
    protected readonly widgetManager!: WidgetManager;

    @inject(ApplicationShell)
    protected readonly shell!: ApplicationShell;

    @inject(NukeCoreStatusBarVisibility)
    protected readonly statusBarVisibility!: NukeCoreStatusBarVisibilityService;

    @inject(OpenMCUiContextService)
    protected readonly uiContext!: OpenMCUiContextService;

    @inject(OpenMCAiAskService)
    protected readonly aiAskService!: OpenMCAiAskService;

    private activeTab: EditorTab = 'volumes';
    private overrideOldMaterial = '';
    private overrideNewMaterial = '';
    private isSyncingDepletion = false;
    private syncDepletionStatus = '';
    private visibilityHandle?: { dispose: () => void };
    private filterType: 'all' | 'assigned' | 'unassigned' | 'high-poly' = 'all';
    private modelData?: DAGMCModelData;
    private selectedVolumeId?: number;
    private isLoading = false;
    private error?: string;
    private searchQuery = '';

    // Editing state
    private editingMaterial: { volumeId: number; newMaterial: string } | null = null;
    private newGroupName = '';
    private showCreateGroup = false;

    // Faceting state
    private facetingParams: { facetingTolerance: number; totalTriangles: number; volumeCount: number; surfaceCount: number } | null = null;
    private facetingToleranceInput = 0.001;
    private estimatedTriangles: number | null = null;
    private sourceCadPath = '';
    private isRefaceting = false;
    private refacetError?: string;
    private imprintMode = false;

    // Graveyard detection state
    private graveyardStatus: 'unknown' | 'ok' | 'needs-create' | 'needs-tag' | 'creating' | 'tagging' = 'unknown';
    private graveyardCandidate?: { volumeId: number; material?: string };

    /**
     * Initialize widget id, title, and state change listeners.
     */
    @postConstruct()
    protected init(): void {
        this.id = DAGMCEditorWidget.ID;
        this.title.label = DAGMCEditorWidget.LABEL;
        this.title.caption = DAGMCEditorWidget.LABEL;
        this.title.closable = true;
        this.title.iconClass = 'codicon codicon-openmc-mesh';

        // Listen to state changes
        this.stateManager.onStateChange(() => {
            this.checkForDagmcFile();
            this.publishUiContext();
            this.update();
        });
        this.stateManager.onStateReload(() => {
            this.checkForDagmcFile();
            this.selectedVolumeId = undefined;
            this.publishUiContext();
            this.update();
        });
        this.toDispose.push(
            this.openmcService.onStatepointLoaded(() => {
                this.update();
            })
        );
        this.toDispose.push(
            this.aiAskService.onDidChangeAskAiActions(() => {
                if (!this.isDisposed) {
                    this.update();
                }
            })
        );
        void this.aiAskService.refreshAskAiActions();

        this.checkForDagmcFile();
        this.publishUiContext();
        this.update();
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

    /** Publish the active tab and the selected DAGMC volume. */
    protected publishUiContext(): void {
        this.uiContext.setActiveTab('dagmc-editor', { id: this.activeTab, label: DAGMC_TAB_LABELS[this.activeTab] });
        const volumeId = this.selectedVolumeId;
        if (volumeId === undefined) {
            this.uiContext.setActivePath('dagmc-editor', undefined);
            this.uiContext.setSelection('dagmc-editor', undefined);
            return;
        }
        const material = this.modelData?.volumes.find((volume) => volume.id === volumeId)?.material?.trim();
        this.uiContext.setActivePath('dagmc-editor', `openmc://dagmc/volume/${volumeId}`);
        this.uiContext.setSelection('dagmc-editor', [
            {
                kind: 'dagmc-volume',
                id: volumeId,
                label: `Volume #${volumeId}`,
                ...(material ? { metadata: { material } } : {})
            }
        ]);
    }

    /**
     * Intercept close request to cancel any running re-faceting operation.
     */
    protected async onCloseRequest(msg: any): Promise<void> {
        if (this.isRefaceting) {
            const confirmed = await new ConfirmDialog({
                title: 'Re-faceting in Progress',
                msg: 'A re-faceting operation is currently running. Closing the editor will cancel it.\n\nClose anyway?',
                ok: 'Close and Cancel',
                cancel: 'Keep Open'
            }).open();
            if (!confirmed) {
                return; // Don't close
            }
            // Kill the Python process
            try {
                await this.backendService.dagmcCancelRefacet();
            } catch {
                // ignore
            }
            this.isRefaceting = false;
        }
        super.onCloseRequest(msg);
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
     * Check the current state for a DAGMC file and build model data.
     */
    private checkForDagmcFile(): void {
        const state = this.stateManager.getState();
        if (state.settings.dagmcFile && state.settings.dagmcInfo) {
            // Convert dagmcInfo to modelData format
            const info = state.settings.dagmcInfo;
            this.modelData = {
                filePath: info.filePath,
                fileName: info.fileName,
                volumeCount: info.volumeCount,
                surfaceCount: info.surfaceCount,
                vertices: info.vertices,
                materials: this.buildMaterialsMap({ volumes: info.volumes }),
                volumes: info.volumes.map((v) => ({
                    ...v,
                    numTriangles: v.numTriangles || 0
                })),
                groups: this.extractGroups(info),
                boundingBox: info.boundingBox
            };
        }
    }

    /**
     * Build a materials map from volume assignments.
     * @param info - Object containing volume data.
     * @returns Record mapping material names to volume usage stats.
     */
    private buildMaterialsMap(info: {
        volumes: Array<{ id: number; material?: string; numTriangles?: number }>;
    }): Record<string, { volumeCount: number; volumes: number[] }> {
        const map: Record<string, { volumeCount: number; volumes: number[] }> = {};

        // Build materials map from volumes (not from original materials list)
        // This ensures we capture all materials including newly assigned ones
        for (const vol of info.volumes) {
            if (vol.material) {
                if (!map[vol.material]) {
                    map[vol.material] = {
                        volumeCount: 0,
                        volumes: []
                    };
                }
                map[vol.material].volumes.push(vol.id);
                map[vol.material].volumeCount++;
            }
        }

        return map;
    }

    /**
     * Extract material groups from DAGMC info.
     * @param info - Parsed DAGMC file information.
     * @returns Array of DAGMC groups.
     */
    private extractGroups(info: DAGMCInfo): DAGMCGroup[] {
        const groups: DAGMCGroup[] = [];

        // Material groups
        for (const [name, data] of Object.entries(info.materials)) {
            groups.push({
                name: `mat:${name}`,
                type: 'material',
                volumeCount: data.volumeCount,
                volumes: info.volumes.filter((v) => v.material === name).map((v) => v.id)
            });
        }

        return groups;
    }

    /**
     * Render the DAGMC editor main layout.
     * @returns The React element tree for the widget.
     */
    protected render(): React.ReactNode {
        const selectedVolume =
            this.selectedVolumeId && this.modelData ? this.modelData.volumes.find((v) => v.id === this.selectedVolumeId) : undefined;

        return (
            <div className="dagmc-editor">
                {this.renderHeader()}
                {this.renderGraveyardBanner()}
                {this.modelData && this.renderTabs()}
                {this.renderContent()}
                {selectedVolume && this.renderVolumeModal(selectedVolume)}
            </div>
        );
    }

    /**
     * Render a banner when the loaded DAGMC file lacks a graveyard.
     *
     * The primary action creates a new bounding-box graveyard volume.
     * When an enclosing candidate volume is detected, a secondary action
     * allows re-tagging that existing volume with a clear warning.
     * @returns Banner React node, or undefined if no action is needed.
     */
    private renderGraveyardBanner(): React.ReactNode {
        if (this.graveyardStatus === 'ok' || this.graveyardStatus === 'unknown') {
            return undefined;
        }

        const isBusy = this.graveyardStatus === 'creating' || this.graveyardStatus === 'tagging';

        let title = 'No graveyard detected';
        let message: React.ReactNode = (
            <span>No graveyard volume found. OpenMC needs a graveyard to kill particles that escape the model.</span>
        );
        let secondaryAction: React.ReactNode = undefined;

        if (this.graveyardStatus === 'needs-tag' && this.graveyardCandidate) {
            const { volumeId, material } = this.graveyardCandidate;
            title = 'No graveyard detected';
            message = (
                <span>
                    Volume {volumeId} encloses the model but is tagged &quot;{material || 'none'}&quot;. The safe choice is to create a new
                    bounding-box graveyard; re-tagging the existing volume will turn it into a particle sink.
                </span>
            );
            secondaryAction = (
                <button className="theia-button secondary graveyard-tag-existing" disabled={isBusy} onClick={() => this.tagGraveyard()}>
                    {isBusy ? <i className="codicon codicon-loading codicon-modifier-spin"></i> : <i className="codicon codicon-tag"></i>}
                    Tag existing volume {volumeId} instead
                </button>
            );
        }

        return (
            <div className="dagmc-graveyard-banner">
                <div className="graveyard-banner-content">
                    <i className="codicon codicon-warning"></i>
                    <div className="graveyard-banner-text">
                        <strong>{title}</strong>
                        {message}
                    </div>
                </div>
                <div className="graveyard-banner-actions">
                    <button
                        className="theia-button primary graveyard-create-box"
                        disabled={isBusy}
                        onClick={() => this.createGraveyardBox()}
                    >
                        {isBusy ? (
                            <i className="codicon codicon-loading codicon-modifier-spin"></i>
                        ) : (
                            <i className="codicon codicon-add"></i>
                        )}
                        {this.graveyardStatus === 'tagging' ? 'Tagging…' : 'Create Graveyard Box'}
                    </button>
                    {secondaryAction}
                </div>
            </div>
        );
    }

    /**
     * Map the neutral `visualizer.dagmc` actions to the shared menu. The
     * statepoint diagnosis row appears only after a statepoint has loaded;
     * commands missing from the build (NukeAI excluded) are dropped.
     */
    private nukeAiActions(): NukeActionDescriptor[] {
        const hasStatepoint = this.openmcService.getCurrentStatepoint() !== null;
        const actions = this.contextActions
            .getActions('visualizer.dagmc')
            .filter((action) => hasStatepoint || action.commandId !== 'nuke.ai.diagnoseStatepoint');
        return availableNukeActionDescriptors(actions, (commandId) => this.commandRegistry.getCommand(commandId) !== undefined);
    }

    /** Run the selected NukeAI command; its preflight owns missing prerequisites. */
    private executeNukeAiAction(action: NukeActionDescriptor): void {
        void this.commandRegistry.executeCommand(action.id);
    }

    /**
     * Resolved OpenMC prompt actions for the selected volume. Both actions stay
     * visible but disabled until a volume is selected, so the header never hides
     * the AI entry point while the model is loaded.
     */
    private askAiMenuActions(): readonly NukeAskAiActionLike[] {
        const actions = [OPENMC_EXPLAIN_FINDING_PROMPT_ACTION, OPENMC_FIX_FINDING_PROMPT_ACTION]
            .map((actionId) => this.aiAskService.findAction(actionId))
            .filter((action): action is NukeAskAiActionLike => action !== undefined);
        if (this.selectedVolumeId !== undefined) {
            return actions;
        }
        return actions.map((action) => ({ ...action, disabledReason: 'Select a DAGMC volume first.' }));
    }

    /** Execute one resolved prompt action; the neutral command opens the chat. */
    private async runAskAiAction(action: NukeAskAiActionLike): Promise<void> {
        const result = await this.aiAskService.executeAskAiAction(action.id);
        if (!result.ok) {
            await this.messageService.warn(result.message ?? 'NukeAI could not open the action.', { timeout: 6000 });
        }
    }

    /**
     * Render the header with file info and action buttons.
     * @returns Header React node.
     */
    private renderHeader(): React.ReactNode {
        const volumeCount = this.modelData?.volumeCount || 0;
        const surfaceCount = this.modelData?.surfaceCount || 0;
        const triangleCount = this.modelData?.vertices || 0;

        return (
            <div className="dagmc-editor-header">
                <div className="header-info">
                    <h2>
                        <i className="codicon codicon-openmc-mesh"></i>
                        DAGMC Editor
                    </h2>
                    <p className="header-description">
                        {this.modelData ? `Editing: ${this.modelData.fileName}` : 'Visual editor for DAGMC faceted geometry'}
                    </p>
                </div>

                {this.modelData && (
                    <div className="header-stats">
                        <div className="stat-item">
                            <span className="stat-value">{volumeCount}</span>
                            <span className="stat-label">Volumes</span>
                        </div>
                        <div className="stat-item">
                            <span className="stat-value">{surfaceCount}</span>
                            <span className="stat-label">Surfaces</span>
                        </div>
                        <div className="stat-item">
                            <span className="stat-value">{(triangleCount / 1000).toFixed(0)}k</span>
                            <span className="stat-label">Triangles</span>
                        </div>
                    </div>
                )}

                <div className="header-actions">
                    <NukeAskAiMenu
                        className="dagmc-editor-ask-ai-actions"
                        actions={this.askAiMenuActions()}
                        onExecute={(action) => void this.runAskAiAction(action)}
                        label={this.selectedVolumeId !== undefined ? 'Ask AI about this volume' : 'Ask AI: select a volume first'}
                        showLabel={false}
                    />
                    <NukeActionMenu
                        className="dagmc-editor-nuke-ai-actions"
                        actions={this.nukeAiActions()}
                        onExecute={(action) => this.executeNukeAiAction(action)}
                        label="NukeAI actions"
                        iconClass="codicon-hubot"
                        showLabel={false}
                    />
                    {this.modelData && (
                        <>
                            <Tooltip content="Save as new file" position="bottom">
                                <button className="theia-button secondary" onClick={() => this.saveAs()}>
                                    <i className="codicon codicon-save"></i>
                                    Save As
                                </button>
                            </Tooltip>
                            <Tooltip content="View 3D geometry" position="bottom">
                                <button className="theia-button secondary" onClick={() => this.preview3D()}>
                                    <i className="codicon codicon-globe"></i>
                                    3D View
                                </button>
                            </Tooltip>
                        </>
                    )}
                    <Tooltip content={this.modelData ? 'Open different DAGMC file' : 'Open DAGMC file'} position="bottom">
                        <button className="theia-button secondary" onClick={() => this.openFile()}>
                            <i className="codicon codicon-folder-opened"></i>
                            {this.modelData ? 'Open...' : 'Open File'}
                        </button>
                    </Tooltip>
                    <Tooltip content="Import CAD/DAGMC file (STEP/IGES/BREP/STL/H5M)" position="bottom">
                        <button className="theia-button secondary" onClick={() => this.importCADFile()}>
                            <i className="codicon codicon-openmc-mesh"></i>
                            Import CAD
                        </button>
                    </Tooltip>
                </div>
            </div>
        );
    }

    /**
     * Render the tab selector for Volumes, Materials, Groups, and Properties.
     * @returns Tabs React node.
     */
    private renderTabs(): React.ReactNode {
        const tabs: { id: EditorTab; label: string; icon: string; count?: number }[] = [
            { id: 'volumes', label: 'Volumes', icon: 'openmc-mesh', count: this.modelData?.volumeCount },
            { id: 'materials', label: 'Materials', icon: 'openmc-material', count: Object.keys(this.modelData?.materials || {}).length },
            { id: 'groups', label: 'Groups', icon: 'openmc-universe', count: this.modelData?.groups.length },
            { id: 'overrides', label: 'Overrides', icon: 'arrow-swap' },
            { id: 'properties', label: 'Properties', icon: 'info' },
            { id: 'faceting', label: 'Faceting', icon: 'settings-gear' }
        ];

        return (
            <div className="dagmc-editor-tabs">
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
                            {tab.count !== undefined && tab.count > 0 && <span className="count-badge">{tab.count}</span>}
                        </button>
                    </Tooltip>
                ))}
            </div>
        );
    }

    /**
     * Render the active tab content based on editor state.
     * @returns Content React node.
     */
    private renderContent(): React.ReactNode {
        if (this.isLoading) {
            return (
                <div className="dagmc-editor-content loading">
                    <i className="codicon codicon-loading codicon-modifier-spin"></i>
                    <h3>Loading DAGMC file...</h3>
                </div>
            );
        }

        if (this.error) {
            return (
                <div className="dagmc-editor-content error">
                    <i className="codicon codicon-error"></i>
                    <h3>Failed to Load File</h3>
                    <p className="hint">{this.error}</p>
                    <button
                        className="theia-button secondary"
                        onClick={() => {
                            this.error = undefined;
                            this.update();
                        }}
                    >
                        <i className="codicon codicon-close"></i> Dismiss
                    </button>
                </div>
            );
        }

        if (!this.modelData) {
            return (
                <div className="dagmc-editor-content empty">
                    <i className="codicon codicon-openmc-mesh"></i>
                    <h3>No DAGMC File Loaded</h3>
                    <p className="hint">
                        Open a DAGMC file to view and edit volumes, materials, and groups. You can also load a DAGMC file from the
                        Simulation Dashboard.
                    </p>
                    <button className="theia-button primary" onClick={() => this.openFile()}>
                        <i className="codicon codicon-folder-opened"></i> Open DAGMC File
                    </button>
                    <button className="theia-button secondary" onClick={() => this.importCADFile()}>
                        <i className="codicon codicon-file-add"></i> Import CAD/DAGMC File
                    </button>
                </div>
            );
        }

        return (
            <div className="dagmc-editor-content">
                <div className="dagmc-tab-content">
                    {this.activeTab === 'volumes' && this.renderVolumesTab()}
                    {this.activeTab === 'materials' && this.renderMaterialsTab()}
                    {this.activeTab === 'groups' && this.renderGroupsTab()}
                    {this.activeTab === 'overrides' && this.renderOverridesTab()}
                    {this.activeTab === 'properties' && this.renderPropertiesTab()}
                    {this.activeTab === 'faceting' && this.renderFacetingTab()}
                </div>
            </div>
        );
    }

    /**
     * Render the volumes tab with search, filters, and detail panel.
     * @returns Volumes tab React node.
     */
    private renderVolumesTab(): React.ReactNode {
        if (!this.modelData) return null;

        // Apply search and filters
        const filteredVolumes = this.modelData.volumes.filter((v) => {
            const matchesSearch =
                !this.searchQuery ||
                v.id.toString().includes(this.searchQuery) ||
                (v.material && v.material.toLowerCase().includes(this.searchQuery.toLowerCase()));

            if (!matchesSearch) return false;

            if (this.filterType === 'assigned') return !!v.material;
            if (this.filterType === 'unassigned') return !v.material;
            if (this.filterType === 'high-poly') return v.numTriangles > 5000;

            return true;
        });

        // Calculate max triangles for relative bar
        const maxTriangles = Math.max(...this.modelData.volumes.map((v) => v.numTriangles), 1);

        return (
            <div className="volumes-tab dagmc-tab-content">
                <div className="dagmc-tab-header">
                    <div className="tab-title-group">
                        <h3>
                            <i className="codicon codicon-openmc-mesh"></i> Volumes
                        </h3>
                        <div className="filter-pills">
                            <button
                                className={`pill ${this.filterType === 'all' ? 'active' : ''}`}
                                onClick={() => {
                                    this.filterType = 'all';
                                    this.update();
                                }}
                            >
                                All
                            </button>
                            <button
                                className={`pill ${this.filterType === 'assigned' ? 'active' : ''}`}
                                onClick={() => {
                                    this.filterType = 'assigned';
                                    this.update();
                                }}
                            >
                                Assigned
                            </button>
                            <button
                                className={`pill ${this.filterType === 'unassigned' ? 'active' : ''}`}
                                onClick={() => {
                                    this.filterType = 'unassigned';
                                    this.update();
                                }}
                            >
                                Unassigned
                            </button>
                            <button
                                className={`pill ${this.filterType === 'high-poly' ? 'active' : ''}`}
                                onClick={() => {
                                    this.filterType = 'high-poly';
                                    this.update();
                                }}
                            >
                                High-Poly
                            </button>
                        </div>
                    </div>
                    <div className="header-actions">
                        <div className="search-box">
                            <i className="codicon codicon-search"></i>
                            <input
                                type="text"
                                placeholder="Search volumes or materials..."
                                value={this.searchQuery}
                                onChange={(e) => {
                                    this.searchQuery = e.target.value;
                                    this.update();
                                }}
                            />
                        </div>
                        <span className="count-badge">
                            {filteredVolumes.length} / {this.modelData.volumes.length}
                        </span>
                    </div>
                </div>
                <div className="volumes-layout">
                    <div className="volumes-grid">
                        {filteredVolumes.length === 0 ? (
                            <div className="empty-state-mini">
                                <i className="codicon codicon-search-stop"></i>
                                <p>No volumes match your search/filter</p>
                                <button
                                    className="theia-button secondary small"
                                    onClick={() => {
                                        this.searchQuery = '';
                                        this.filterType = 'all';
                                        this.update();
                                    }}
                                >
                                    Reset Filters
                                </button>
                            </div>
                        ) : (
                            filteredVolumes.map((volume) => this.renderVolumeCard(volume, maxTriangles))
                        )}
                    </div>
                </div>
            </div>
        );
    }

    /**
     * Render a single volume card in the volumes grid.
     * @param volume - Volume data to render.
     * @param maxTriangles - Maximum triangle count for relative bar sizing.
     * @returns Volume card React node.
     */
    private renderVolumeCard(volume: DAGMCVolumeExtended, maxTriangles: number): React.ReactNode {
        const isSelected = this.selectedVolumeId === volume.id;
        const trianglePercent = (volume.numTriangles / maxTriangles) * 100;

        return (
            <div
                key={volume.id}
                className={`volume-card ${isSelected ? 'selected' : ''}`}
                onClick={() => {
                    this.selectedVolumeId = volume.id;
                    this.publishUiContext();
                    this.update();
                }}
            >
                <div className="volume-card-main">
                    <div className="volume-header">
                        <div className="volume-icon">
                            <i className="codicon codicon-openmc-mesh"></i>
                        </div>
                        <div className="volume-info">
                            <div className="volume-id">Volume #{volume.id}</div>
                            <div className="volume-triangles">
                                <i className="codicon codicon-triangle-up"></i>
                                {volume.numTriangles.toLocaleString()} TRIS
                            </div>
                        </div>
                    </div>

                    <div className="volume-material-chip">
                        <i className="codicon codicon-openmc-material"></i>
                        <span className={`material-name ${volume.material ? '' : 'unassigned'}`}>{volume.material || 'UNASSIGNED'}</span>
                    </div>
                </div>

                <div className="volume-card-footer">
                    <div className="quick-actions">
                        <Tooltip content="Edit Material" position="top">
                            <button
                                className="action-btn"
                                onClick={(e) => {
                                    e.stopPropagation();
                                    this.selectedVolumeId = volume.id;
                                    this.editingMaterial = { volumeId: volume.id, newMaterial: volume.material || '' };
                                    this.publishUiContext();
                                    this.update();
                                }}
                            >
                                <i className="codicon codicon-edit"></i>
                            </button>
                        </Tooltip>
                    </div>
                    <i className="codicon codicon-chevron-right selection-icon"></i>
                </div>

                {/* Triangle density bar */}
                <div className="triangle-bar-container">
                    <div className="triangle-bar-fill" style={{ width: `${Math.max(trianglePercent, 2)}%` }} />
                </div>
            </div>
        );
    }

    /**
     * Render the details panel for a selected volume.
     * @param volume - Selected volume data.
     * @returns Volume details React node.
     */
    private renderVolumeDetails(volume: DAGMCVolumeExtended): React.ReactNode {
        return (
            <div className="volume-details-panel">
                <div className="details-header">
                    <h4>
                        <i className="codicon codicon-openmc-mesh"></i> Volume #{volume.id}
                    </h4>
                    <button
                        className="close-btn"
                        onClick={() => {
                            this.selectedVolumeId = undefined;
                            this.publishUiContext();
                            this.update();
                        }}
                    >
                        <i className="codicon codicon-close"></i>
                    </button>
                </div>
                <div className="details-content">
                    <div className="inspector-section">
                        <div className="detail-row">
                            <label>Assigned Material</label>
                            {this.editingMaterial?.volumeId === volume.id ? (
                                <div className="material-editor-inline">
                                    <div className="editor-input-wrapper">
                                        <i className="codicon codicon-openmc-material"></i>
                                        <input
                                            type="text"
                                            value={this.editingMaterial.newMaterial}
                                            placeholder="Enter material name..."
                                            autoFocus
                                            onChange={(e) => {
                                                if (this.editingMaterial) {
                                                    this.editingMaterial.newMaterial = e.target.value;
                                                    this.update();
                                                }
                                            }}
                                            onKeyDown={(e) => {
                                                if (e.key === 'Enter') {
                                                    this.assignMaterial(volume.id, this.editingMaterial!.newMaterial);
                                                } else if (e.key === 'Escape') {
                                                    this.editingMaterial = null;
                                                    this.update();
                                                }
                                            }}
                                        />
                                    </div>
                                    <div className="editor-actions">
                                        <Tooltip content="Save (Enter)" position="top">
                                            <button
                                                className="action-btn confirm"
                                                onClick={() => this.assignMaterial(volume.id, this.editingMaterial!.newMaterial)}
                                            >
                                                <i className="codicon codicon-check"></i>
                                            </button>
                                        </Tooltip>
                                        <Tooltip content="Cancel (Esc)" position="top">
                                            <button
                                                className="action-btn cancel"
                                                onClick={() => {
                                                    this.editingMaterial = null;
                                                    this.update();
                                                }}
                                            >
                                                <i className="codicon codicon-close"></i>
                                            </button>
                                        </Tooltip>
                                    </div>
                                </div>
                            ) : (
                                <div className={`detail-material ${volume.material ? 'assigned' : 'unassigned'}`}>
                                    <i className="codicon codicon-openmc-material"></i>
                                    <span className="material-text">{volume.material || 'No material assigned'}</span>
                                    <Tooltip content="Edit Material" position="top">
                                        <button
                                            className="edit-btn"
                                            onClick={() => {
                                                this.editingMaterial = { volumeId: volume.id, newMaterial: volume.material || '' };
                                                this.update();
                                            }}
                                        >
                                            <i className="codicon codicon-edit"></i>
                                        </button>
                                    </Tooltip>
                                </div>
                            )}
                        </div>
                    </div>

                    <div className="inspector-section">
                        <div className="inspector-title">Geometry Stats</div>
                        <div className="stats-grid-mini">
                            <div className="stat-mini-item">
                                <span className="label">Triangles</span>
                                <span className="value">{volume.numTriangles.toLocaleString()}</span>
                            </div>
                            <div className="stat-mini-item">
                                <span className="label">Complexity</span>
                                <span className="value">
                                    {volume.numTriangles > 5000 ? 'High' : volume.numTriangles > 1000 ? 'Medium' : 'Low'}
                                </span>
                            </div>
                        </div>
                    </div>

                    <div className="inspector-section">
                        <div className="inspector-title">Spatial Extent (CM)</div>
                        <div className="detail-bbox">
                            <div className="bbox-coord">
                                <span className="label">MIN</span>
                                <span className="value">
                                    X: {volume.boundingBox.min[0].toFixed(2)}, Y: {volume.boundingBox.min[1].toFixed(2)}, Z:{' '}
                                    {volume.boundingBox.min[2].toFixed(2)}
                                </span>
                            </div>
                            <div className="bbox-coord">
                                <span className="label">MAX</span>
                                <span className="value">
                                    X: {volume.boundingBox.max[0].toFixed(2)}, Y: {volume.boundingBox.max[1].toFixed(2)}, Z:{' '}
                                    {volume.boundingBox.max[2].toFixed(2)}
                                </span>
                            </div>
                        </div>
                    </div>

                    <div className="inspector-actions">
                        <button className="theia-button primary full-width" onClick={() => this.preview3D(volume.id)}>
                            <i className="codicon codicon-globe"></i> View in 3D
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    /**
     * Render a modal popup for the selected volume details.
     * @param volume - Selected volume data.
     * @returns Modal overlay React node.
     */
    private renderVolumeModal(volume: DAGMCVolumeExtended): React.ReactNode {
        return (
            <div
                className="volume-modal-overlay"
                onClick={(e) => {
                    if (e.target === e.currentTarget) {
                        this.selectedVolumeId = undefined;
                        this.editingMaterial = null;
                        this.publishUiContext();
                        this.update();
                    }
                }}
            >
                <div className="volume-modal">{this.renderVolumeDetails(volume)}</div>
            </div>
        );
    }

    /**
     * Render the materials tab with coverage indicators.
     * @returns Materials tab React node.
     */
    private renderMaterialsTab(): React.ReactNode {
        if (!this.modelData) return null;

        const materials = Object.entries(this.modelData.materials);
        const totalTriangles = this.modelData.vertices || 1;

        return (
            <div className="materials-tab dagmc-tab-content">
                <div className="dagmc-tab-header">
                    <h3>
                        <i className="codicon codicon-openmc-material"></i> Materials
                    </h3>
                    <div className="header-actions">
                        <span className="count-badge">{materials.length} Materials</span>
                    </div>
                </div>
                <div className="materials-grid">
                    {materials.length === 0 ? (
                        <div className="empty-state-mini">
                            <i className="codicon codicon-openmc-material"></i>
                            <h3>No Materials Defined</h3>
                            <p className="hint">Assign materials to volumes to see them here.</p>
                        </div>
                    ) : (
                        materials.map(([name, data]) => {
                            // Calculate triangle coverage for this material
                            const matTriangles = data.volumes.reduce((sum, vid) => {
                                const vol = this.modelData?.volumes.find((v) => v.id === vid);
                                return sum + (vol?.numTriangles || 0);
                            }, 0);
                            const coverage = (matTriangles / totalTriangles) * 100;

                            return (
                                <div key={name} className="material-card">
                                    <div className="material-card-main">
                                        <div className="material-header">
                                            <div className="material-icon">
                                                <i className="codicon codicon-openmc-material"></i>
                                            </div>
                                            <div className="material-info">
                                                <div className="material-name">{name}</div>
                                                <div className="material-meta">
                                                    {data.volumeCount} VOLUMES • {coverage.toFixed(1)}% MESH
                                                </div>
                                            </div>
                                            <div className="material-count-big">{data.volumeCount}</div>
                                        </div>

                                        <div className="coverage-indicator">
                                            <div className="bar-track">
                                                <div className="bar-fill" style={{ width: `${Math.max(coverage, 2)}%` }}></div>
                                            </div>
                                        </div>
                                    </div>

                                    <div className="material-card-footer">
                                        <div className="material-volumes-preview">
                                            {data.volumes.slice(0, 5).map((vid) => (
                                                <span
                                                    key={vid}
                                                    className="volume-tag mini"
                                                    onClick={() => {
                                                        this.selectedVolumeId = vid;
                                                        this.activeTab = 'volumes';
                                                        this.publishUiContext();
                                                        this.update();
                                                    }}
                                                >
                                                    #{vid}
                                                </span>
                                            ))}
                                            {data.volumes.length > 5 && <span className="more-label">+{data.volumes.length - 5} more</span>}
                                        </div>
                                        <div className="material-actions">
                                            {data.volumes.length > 0 && (
                                                <Tooltip content={`View volume ${data.volumes[0]} in 3D`} position="top">
                                                    <button className="action-btn" onClick={() => this.preview3D(data.volumes[0])}>
                                                        <i className="codicon codicon-globe"></i>
                                                    </button>
                                                </Tooltip>
                                            )}
                                        </div>
                                    </div>
                                </div>
                            );
                        })
                    )}
                </div>
            </div>
        );
    }

    /**
     * Render the groups tab with creation and deletion controls.
     * @returns Groups tab React node.
     */
    private renderGroupsTab(): React.ReactNode {
        if (!this.modelData) return null;

        return (
            <div className="groups-tab dagmc-tab-content">
                <div className="dagmc-tab-header">
                    <div className="tab-title-group">
                        <h3>
                            <i className="codicon codicon-openmc-universe"></i> Groups
                        </h3>
                        <button
                            className={`theia-button ${this.showCreateGroup ? 'secondary' : 'primary'} small`}
                            onClick={() => {
                                this.showCreateGroup = !this.showCreateGroup;
                                this.update();
                            }}
                        >
                            <i className={`codicon codicon-${this.showCreateGroup ? 'close' : 'add'}`}></i>
                            {this.showCreateGroup ? 'Cancel' : 'New Group'}
                        </button>
                    </div>
                    <div className="header-actions">
                        <span className="count-badge">{this.modelData.groups.length} Groups</span>
                    </div>
                </div>

                {this.showCreateGroup && (
                    <div className="create-group">
                        <div className="form-content">
                            <div className="input-group">
                                <label>New Group Name</label>
                                <div className="input-wrapper">
                                    <i className="codicon codicon-openmc-universe"></i>
                                    <input
                                        type="text"
                                        placeholder="e.g., mat:fuel or boundary:vacuum"
                                        value={this.newGroupName}
                                        autoFocus
                                        onChange={(e) => {
                                            this.newGroupName = e.target.value;
                                            this.update();
                                        }}
                                        onKeyDown={(e) => {
                                            if (e.key === 'Enter' && this.newGroupName.trim()) {
                                                this.createGroup();
                                            }
                                        }}
                                    />
                                </div>
                            </div>
                            <div className="form-info">
                                <i className="codicon codicon-info"></i>
                                <span>
                                    Use <b>mat:</b> prefix for materials or <b>boundary:</b> for surfaces.
                                </span>
                            </div>
                            <button
                                className="theia-button primary"
                                onClick={() => this.createGroup()}
                                disabled={!this.newGroupName.trim()}
                            >
                                Create Group
                            </button>
                        </div>
                    </div>
                )}

                <div className="groups-grid">
                    {this.modelData.groups.length === 0 ? (
                        <div className="empty-state-mini">
                            <i className="codicon codicon-openmc-universe"></i>
                            <p>No groups defined in this model</p>
                        </div>
                    ) : (
                        this.modelData.groups.map((group) => (
                            <div key={group.name} className={`group-card ${group.type}`}>
                                <div className="group-card-main">
                                    <div className="group-header">
                                        <div className={`group-icon ${group.type}`}>
                                            <i className={`codicon codicon-${group.type === 'material' ? 'symbol-color' : 'folder'}`}></i>
                                        </div>
                                        <div className="group-info">
                                            <div className="group-name">{group.name}</div>
                                            <div className="group-type-label">{group.type.toUpperCase()}</div>
                                        </div>
                                        <div className="group-count-badge">{group.volumeCount}</div>
                                    </div>

                                    <div className="group-volumes-grid">
                                        {group.volumes.slice(0, 12).map((vid) => (
                                            <span
                                                key={vid}
                                                className="volume-tag mini"
                                                onClick={() => {
                                                    this.selectedVolumeId = vid;
                                                    this.activeTab = 'volumes';
                                                    this.publishUiContext();
                                                    this.update();
                                                }}
                                            >
                                                #{vid}
                                            </span>
                                        ))}
                                        {group.volumes.length > 12 && <span className="more-label">+{group.volumes.length - 12} more</span>}
                                    </div>
                                </div>

                                <div className="group-card-footer">
                                    <div className="group-actions">
                                        <Tooltip content="Delete Group" position="top">
                                            <button className="action-btn delete" onClick={() => this.deleteGroup(group.name)}>
                                                <i className="codicon codicon-trash"></i>
                                            </button>
                                        </Tooltip>
                                    </div>
                                </div>
                            </div>
                        ))
                    )}
                </div>
            </div>
        );
    }

    /**
     * Render the overrides tab: by-name material replacement, per-cell
     * overrides, auto-id toggles, and the sync-for-depletion action.
     * @returns Overrides tab React node.
     */
    private renderOverridesTab(): React.ReactNode {
        if (!this.modelData) return null;

        const state = this.stateManager.getState();
        const dagmcInfo = state.settings.dagmcInfo;
        const modelMaterialNames = Object.keys(this.modelData.materials);
        const projectMaterials = state.materials;

        return (
            <div className="overrides-tab openmc-widget">
                <div className="settings-section">
                    <h3>
                        <i className="codicon codicon-arrow-swap"></i> Replace Material by Name
                    </h3>
                    <div className="form-row">
                        <div className="form-group">
                            <label>From Material (in file)</label>
                            <NukeSelect
                                value={this.overrideOldMaterial}
                                options={[
                                    { value: '', label: 'Select...' },
                                    ...modelMaterialNames.map((name) => ({ value: name, label: name }))
                                ]}
                                onChange={(value: string) => {
                                    this.overrideOldMaterial = value;
                                    this.update();
                                }}
                                ariaLabel="From material (in file)"
                            />
                        </div>
                        <div className="form-group">
                            <label>To Material (project)</label>
                            <NukeSelect
                                value={this.overrideNewMaterial}
                                options={[
                                    { value: '', label: 'Select...' },
                                    ...projectMaterials.map((mat) => ({ value: mat.name, label: mat.name }))
                                ]}
                                onChange={(value: string) => {
                                    this.overrideNewMaterial = value;
                                    this.update();
                                }}
                                ariaLabel="To material (project)"
                            />
                        </div>
                        <div className="form-group">
                            <label>&nbsp;</label>
                            <button
                                className="theia-button primary"
                                disabled={!this.overrideOldMaterial || !this.overrideNewMaterial}
                                onClick={() => this.replaceMaterialByName()}
                            >
                                <i className="codicon codicon-arrow-swap"></i> Replace
                            </button>
                        </div>
                    </div>
                    <span className="form-hint">Reassigns all volumes with the selected material in the .h5m file</span>
                </div>

                <div className="settings-section">
                    <h3>
                        <i className="codicon codicon-symbol-numeric"></i> Per-Cell Overrides
                    </h3>
                    <div className="table-scroll">
                        <table className="override-table">
                            <thead>
                                <tr>
                                    <th>Volume</th>
                                    <th>Current Material</th>
                                    <th>Override With</th>
                                </tr>
                            </thead>
                            <tbody>
                                {this.modelData.volumes.map((volume) => (
                                    <tr key={volume.id}>
                                        <td>#{volume.id}</td>
                                        <td>{volume.material || <em>unassigned</em>}</td>
                                        <td>
                                            <NukeSelect
                                                value="__keep__"
                                                options={[
                                                    { value: '__keep__', label: 'Change...' },
                                                    ...projectMaterials.map((mat) => ({ value: mat.name, label: mat.name })),
                                                    { value: '', label: '(remove assignment)' }
                                                ]}
                                                onChange={(value: string) => {
                                                    if (value !== '__keep__') {
                                                        this.assignMaterial(volume.id, value);
                                                    }
                                                }}
                                                ariaLabel="Override material"
                                            />
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>

                <div className="settings-section">
                    <h3>
                        <i className="codicon codicon-symbol-key"></i> ID Conflict Resolution
                    </h3>
                    <div className="form-group checkbox">
                        <label>
                            <input
                                type="checkbox"
                                checked={dagmcInfo?.autoGeomIds ?? false}
                                disabled={!dagmcInfo}
                                onChange={(e) =>
                                    dagmcInfo &&
                                    this.stateManager.updateSettings({ dagmcInfo: { ...dagmcInfo, autoGeomIds: e.target.checked } })
                                }
                            />
                            Auto-resolve geometry ID conflicts (auto_geom_ids)
                        </label>
                    </div>
                    <div className="form-group checkbox">
                        <label>
                            <input
                                type="checkbox"
                                checked={dagmcInfo?.autoMatIds ?? false}
                                disabled={!dagmcInfo}
                                onChange={(e) =>
                                    dagmcInfo &&
                                    this.stateManager.updateSettings({ dagmcInfo: { ...dagmcInfo, autoMatIds: e.target.checked } })
                                }
                            />
                            Auto-resolve material ID conflicts (auto_mat_ids)
                        </label>
                    </div>
                    {!dagmcInfo && <span className="form-hint">Load DAGMC info (via the CSG Builder or dashboard) to enable these.</span>}
                    <span className="form-hint">Written as attributes on the dagmc_universe element in geometry.xml</span>
                </div>

                <div className="settings-section">
                    <h3>
                        <i className="codicon codicon-sync"></i> Sync for Depletion
                    </h3>
                    <p className="form-hint">
                        Runs OpenMC's init_lib → sync_dagmc_universes → finalize_lib sequence so every DAGMC cell gets an explicit material
                        assignment in geometry.xml (required for per-cell burnup tracking). Rewrites geometry.xml in the chosen working
                        directory — does NOT modify the .h5m file.
                    </p>
                    <button className="theia-button primary" disabled={this.isSyncingDepletion} onClick={() => this.syncForDepletion()}>
                        <i className="codicon codicon-sync"></i>
                        {this.isSyncingDepletion ? 'Synchronizing...' : 'Sync for Depletion'}
                    </button>
                    {this.syncDepletionStatus && <p className="form-hint">{this.syncDepletionStatus}</p>}
                </div>
            </div>
        );
    }

    /**
     * Replace a material by name across all volumes via the backend.
     */
    private async replaceMaterialByName(): Promise<void> {
        if (!this.modelData || !this.overrideOldMaterial || !this.overrideNewMaterial) return;

        const result = await this.backendService.dagmcReplaceMaterial(
            this.modelData.filePath,
            this.overrideOldMaterial,
            this.overrideNewMaterial
        );
        if (!result.success) {
            this.messageService.error(result.error || 'Material replacement failed');
            return;
        }

        this.messageService.info(result.message || 'Material replaced');

        // Update local model data
        for (const volume of this.modelData.volumes) {
            if ((volume.material || undefined) === (this.overrideOldMaterial || undefined)) {
                volume.material = this.overrideNewMaterial || undefined;
            }
        }
        this.modelData.materials = this.buildMaterialsMap({ volumes: this.modelData.volumes });
        this.update();
    }

    /**
     * Run the sync-for-depletion sequence in a chosen working directory.
     */
    private async syncForDepletion(): Promise<void> {
        const props: OpenFileDialogProps = {
            title: 'Select Working Directory for Sync (model XML will be generated there)',
            canSelectFiles: false,
            canSelectFolders: true
        };
        const uri = await this.fileDialogService.showOpenDialog(props);
        if (!uri) {
            return;
        }
        const workingDirectory = uri.path.toString();

        this.isSyncingDepletion = true;
        this.syncDepletionStatus = 'Generating model XML...';
        this.update();

        try {
            const state = this.stateManager.getState();
            const xmlResult = await this.xmlService.generateXML({
                state,
                outputDirectory: workingDirectory,
                files: {
                    materials: true,
                    settings: true,
                    geometry: true,
                    tallies: false,
                    plots: false
                }
            });
            if (!xmlResult.success) {
                this.messageService.error(`Failed to generate XML: ${xmlResult.error}`);
                this.syncDepletionStatus = `XML generation failed: ${xmlResult.error}`;
                return;
            }

            this.syncDepletionStatus = 'Running DAGMC sync (init_lib → sync_dagmc_universes → finalize_lib)...';
            this.update();

            const result = await this.backendService.dagmcSyncForDepletion(workingDirectory);
            if (result.success) {
                this.syncDepletionStatus = `Synced ${result.cellCount ?? 0} cell(s) across ${result.materialCount ?? 0} material(s); geometry.xml updated with cell overrides.`;
                this.messageService.info(this.syncDepletionStatus);
            } else {
                this.syncDepletionStatus = `Sync failed: ${result.error}`;
                this.messageService.error(result.error || 'DAGMC sync failed');
            }
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            this.syncDepletionStatus = `Error: ${msg}`;
            this.messageService.error(msg);
        } finally {
            this.isSyncingDepletion = false;
            this.update();
        }
    }

    /**
     * Render the properties tab with model overview and stats.
     * @returns Properties tab React node.
     */
    private renderPropertiesTab(): React.ReactNode {
        if (!this.modelData) return null;

        const { fileName, filePath, volumes, materials, volumeCount, surfaceCount, vertices } = this.modelData;

        // Calculate material distribution
        const volumesByMaterial = new Map<string, number>();
        volumes.forEach((v) => {
            const mat = v.material || 'unassigned';
            volumesByMaterial.set(mat, (volumesByMaterial.get(mat) || 0) + 1);
        });

        return (
            <div className="properties-tab dagmc-tab-content">
                <div className="dagmc-tab-header">
                    <h3>
                        <i className="codicon codicon-info"></i> Model Overview
                    </h3>
                </div>

                {/* Stats Cards */}
                <div className="properties-stats-grid">
                    <div className="stat-card">
                        <div className="stat-icon volumes">
                            <i className="codicon codicon-openmc-mesh"></i>
                        </div>
                        <div className="stat-info">
                            <div className="stat-value">{volumeCount}</div>
                            <div className="stat-label">Volumes</div>
                        </div>
                    </div>
                    <div className="stat-card">
                        <div className="stat-icon surfaces">
                            <i className="codicon codicon-openmc-surface"></i>
                        </div>
                        <div className="stat-info">
                            <div className="stat-value">{surfaceCount}</div>
                            <div className="stat-label">Surfaces</div>
                        </div>
                    </div>
                    <div className="stat-card">
                        <div className="stat-icon triangles">
                            <i className="codicon codicon-triangle-up"></i>
                        </div>
                        <div className="stat-info">
                            <div className="stat-value">{this.formatNumberCompact(vertices)}</div>
                            <div className="stat-label">Triangles</div>
                        </div>
                    </div>
                    <div className="stat-card">
                        <div className="stat-icon materials">
                            <i className="codicon codicon-openmc-material"></i>
                        </div>
                        <div className="stat-info">
                            <div className="stat-value">{Object.keys(materials).length}</div>
                            <div className="stat-label">Materials</div>
                        </div>
                    </div>
                </div>

                <div className="properties-layout-two-col">
                    {/* Left Column */}
                    <div className="properties-column">
                        {/* File Info */}
                        <div className="properties-section">
                            <div className="section-title">
                                <i className="codicon codicon-file"></i> File Information
                            </div>
                            <div className="file-info-grid">
                                <div className="file-info-item">
                                    <span className="label">Filename</span>
                                    <span className="value">{fileName}</span>
                                </div>
                                <div className="file-info-item full-width">
                                    <span className="label">Path</span>
                                    <span className="value path">{filePath}</span>
                                </div>
                            </div>
                        </div>

                        {/* Material Distribution */}
                        {volumesByMaterial.size > 0 && (
                            <div className="properties-section">
                                <div className="section-title">
                                    <i className="codicon codicon-chart-pie"></i> Material Distribution
                                </div>
                                <div className="material-bars">
                                    {Array.from(volumesByMaterial.entries())
                                        .sort((a, b) => b[1] - a[1])
                                        .map(([mat, count]) => {
                                            const percentage = (count / volumes.length) * 100;
                                            return (
                                                <div key={mat} className="material-bar-item">
                                                    <div className="bar-header">
                                                        <span className={`mat-name ${mat === 'unassigned' ? 'unassigned' : ''}`}>
                                                            {mat === 'unassigned' ? 'No Material' : mat}
                                                        </span>
                                                        <span className="mat-count">
                                                            {count} vol ({percentage.toFixed(1)}%)
                                                        </span>
                                                    </div>
                                                    <div className="bar-track">
                                                        <div
                                                            className={`bar-fill ${mat === 'unassigned' ? 'unassigned' : ''}`}
                                                            style={{ width: `${percentage}%` }}
                                                        />
                                                    </div>
                                                </div>
                                            );
                                        })}
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Right Column - Volumes Table */}
                    <div className="properties-column">
                        <div className="properties-section">
                            <div className="section-title">
                                <i className="codicon codicon-list-flat"></i>
                                All Volumes
                                <span className="count-badge">{volumes.length}</span>
                            </div>
                            <div className="volumes-table-wrapper">
                                <table className="volumes-data-table">
                                    <thead>
                                        <tr>
                                            <th>ID</th>
                                            <th>Material</th>
                                            <th className="numeric">Triangles</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {volumes.map((vol) => (
                                            <tr
                                                key={vol.id}
                                                className={this.selectedVolumeId === vol.id ? 'selected' : ''}
                                                onClick={() => {
                                                    this.selectedVolumeId = vol.id;
                                                    this.activeTab = 'volumes';
                                                    this.publishUiContext();
                                                    this.update();
                                                }}
                                            >
                                                <td>
                                                    <span className="vol-id">#{vol.id}</span>
                                                </td>
                                                <td>
                                                    {vol.material ? (
                                                        <span className="table-material">{vol.material}</span>
                                                    ) : (
                                                        <span className="table-material unassigned">—</span>
                                                    )}
                                                </td>
                                                <td className="numeric">{vol.numTriangles.toLocaleString()}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        );
    }

    /**
     * Render the faceting tab.
     * @returns Faceting tab React node.
     */
    private renderFacetingTab(): React.ReactNode {
        if (!this.modelData) return null;

        const currentTol = this.facetingParams?.facetingTolerance ?? 0.001;
        const currentTri = this.facetingParams?.totalTriangles ?? this.modelData.vertices;
        const estimatedTri = this.estimatedTriangles ?? currentTri;
        const canRefacet = !!this.sourceCadPath && !this.isRefaceting;
        const logVal = Math.log10(this.facetingToleranceInput);

        return (
            <div className="faceting-tab dagmc-tab-content">
                {/* Header */}
                <div className="dagmc-tab-header faceting-header">
                    <div>
                        <h3>
                            <i className="codicon codicon-settings-gear"></i> Refacet Geometry
                        </h3>
                        <p className="tab-subtitle">Regenerate mesh from source CAD with a new faceting tolerance</p>
                    </div>
                </div>

                <div className="faceting-workflow">
                    {/* Step 1: Current State */}
                    <div className="workflow-step">
                        <div className="step-badge">1</div>
                        <div className="step-content">
                            <div className="step-title">Current Model</div>
                            <div className="current-stats-bar">
                                <div className="stat-pill">
                                    <i className="codicon codicon-openmc-mesh"></i>
                                    <span>{this.modelData.fileName}</span>
                                </div>
                                <div className="stat-pill">
                                    <i className="codicon codicon-openmc-mesh"></i>
                                    <span>{this.modelData.volumeCount} vols</span>
                                </div>
                                <div className="stat-pill">
                                    <i className="codicon codicon-openmc-surface"></i>
                                    <span>{this.modelData.surfaceCount} surfs</span>
                                </div>
                                <div className="stat-pill">
                                    <i className="codicon codicon-triangle-up"></i>
                                    <span>{this.formatNumberCompact(currentTri)} tris</span>
                                </div>
                                <div className="stat-pill">
                                    <i className="codicon codicon-ruler"></i>
                                    <span>{currentTol.toFixed(3)} cm tol</span>
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* Step 2: Tolerance Selection */}
                    <div className="workflow-step">
                        <div className="step-badge">2</div>
                        <div className="step-content">
                            <div className="step-title">Choose Faceting Tolerance</div>
                            {this.renderTolerancePresets()}
                            <div className="tolerance-fine-tune">
                                <div className="slider-header">
                                    <span className="slider-end-label">Fine (more triangles)</span>
                                    <span className="slider-value">{this.facetingToleranceInput.toFixed(4)} cm</span>
                                    <span className="slider-end-label">Coarse (fewer triangles)</span>
                                </div>
                                <input
                                    type="range"
                                    className="tolerance-slider"
                                    min={-4}
                                    max={1}
                                    step={0.05}
                                    value={logVal}
                                    onChange={(e) => this.handleToleranceChange(Math.pow(10, parseFloat(e.target.value)))}
                                />
                                <div className="slider-scale">
                                    <span>0.0001 cm</span>
                                    <span>10 cm</span>
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* Step 3: Impact Preview */}
                    <div className="workflow-step">
                        <div className="step-badge">3</div>
                        <div className="step-content">
                            <div className="step-title">Mesh Impact Preview</div>
                            {this.renderEstimateGauge(currentTri, estimatedTri)}
                        </div>
                    </div>

                    {/* Step 4: Source CAD */}
                    <div className="workflow-step">
                        <div className="step-badge">4</div>
                        <div className="step-content">
                            <div className="step-title">Source CAD File</div>
                            {this.sourceCadPath ? (
                                <div className="source-cad-inline">
                                    <div className="cad-file-chip">
                                        <i className="codicon codicon-check"></i>
                                        <span className="cad-name">{this.sourceCadPath.split('/').pop()}</span>
                                        <span className="cad-path">{this.sourceCadPath}</span>
                                    </div>
                                    <button
                                        className="theia-button secondary small"
                                        onClick={() => {
                                            this.sourceCadPath = '';
                                            this.update();
                                        }}
                                    >
                                        <i className="codicon codicon-close"></i> Remove
                                    </button>
                                </div>
                            ) : (
                                <div className="source-cad-missing">
                                    <i className="codicon codicon-openmc-mesh"></i>
                                    <span>No source CAD selected</span>
                                    <button className="theia-button secondary" onClick={() => this.browseForSourceCad()}>
                                        <i className="codicon codicon-folder-opened"></i> Browse...
                                    </button>
                                    <Tooltip content="Auto-detect in same directory" position="top">
                                        <button className="theia-button secondary small" onClick={() => this.autoDetectSourceCad()}>
                                            <i className="codicon codicon-refresh"></i> Auto-detect
                                        </button>
                                    </Tooltip>
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Step 4.5: Imprint Option */}
                    <div className="workflow-step">
                        <div className="step-badge">
                            <i className="codicon codicon-merge"></i>
                        </div>
                        <div className="step-content">
                            <div className="step-title">Imprint & Merge</div>
                            <div className="form-group checkbox">
                                <label>
                                    <input
                                        type="checkbox"
                                        checked={this.imprintMode}
                                        onChange={(e) => {
                                            this.imprintMode = e.target.checked;
                                            this.update();
                                        }}
                                    />
                                    Imprint & merge shared surfaces (slower, better for particle transport)
                                </label>
                            </div>
                        </div>
                    </div>

                    {/* Step 5: Action */}
                    <div className="workflow-step action-step">
                        <div className="step-badge">5</div>
                        <div className="step-content">
                            <button
                                className="theia-button primary action-generate"
                                disabled={!canRefacet}
                                onClick={() => this.handleRefacet()}
                            >
                                {this.isRefaceting ? (
                                    <>
                                        <i className="codicon codicon-loading codicon-modifier-spin"></i>
                                        Generating...
                                    </>
                                ) : (
                                    <>
                                        <i className="codicon codicon-export"></i>
                                        Generate Re-faceted H5M
                                    </>
                                )}
                            </button>
                            {!this.sourceCadPath && <span className="action-hint">Select a source CAD file to enable generation</span>}
                            {this.refacetError && (
                                <div className="refacet-error">
                                    <i className="codicon codicon-error"></i> {this.refacetError}
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            </div>
        );
    }

    /**
     * Render tolerance preset buttons.
     * @returns Preset buttons React node.
     */
    private renderTolerancePresets(): React.ReactNode {
        const presets = [
            { label: 'Draft', value: 1.0, desc: 'Fast preview' },
            { label: 'Standard', value: 0.5, desc: 'Balanced quality' },
            { label: 'Fine', value: 0.1, desc: 'Production grade' },
            { label: 'Ultra', value: 0.01, desc: 'High fidelity' }
        ];

        // Determine active preset by proximity on log scale
        const logInput = Math.log10(this.facetingToleranceInput);
        let activeLabel = 'Custom';
        for (const p of presets) {
            if (Math.abs(Math.log10(p.value) - logInput) < 0.12) {
                activeLabel = p.label;
                break;
            }
        }

        return (
            <div className="tolerance-presets">
                {presets.map((p) => {
                    const isActive = activeLabel === p.label;
                    return (
                        <Tooltip key={p.label} content={p.desc} position="top">
                            <button
                                className={`tolerance-preset ${isActive ? 'active' : ''}`}
                                onClick={() => this.handleToleranceChange(p.value)}
                            >
                                <span className="preset-label">{p.label}</span>
                                <span className="preset-value">{p.value} cm</span>
                            </button>
                        </Tooltip>
                    );
                })}
            </div>
        );
    }

    /**
     * Render the triangle estimate gauge with delta visualization.
     * @param currentTri - Current triangle count.
     * @param estimatedTri - Estimated triangle count.
     * @returns Gauge React node.
     */
    private renderEstimateGauge(currentTri: number, estimatedTri: number): React.ReactNode {
        const delta = estimatedTri - currentTri;
        const deltaPct = currentTri > 0 ? (delta / currentTri) * 100 : 0;
        const isReduction = delta < 0;
        const absDeltaPct = Math.abs(deltaPct);

        let severity: 'good' | 'warning' | 'danger' = 'good';
        if (absDeltaPct > 300) severity = 'danger';
        else if (absDeltaPct > 50 && !isReduction) severity = 'warning';

        const maxVal = Math.max(currentTri, estimatedTri) * 1.15 || 1;
        const currentWidth = Math.max(2, Math.min(100, (currentTri / maxVal) * 100));
        const estimatedWidth = Math.max(2, Math.min(100, (estimatedTri / maxVal) * 100));

        return (
            <div className={`estimate-gauge severity-${severity}`}>
                <div className="gauge-numbers">
                    <div className="gauge-primary">
                        <span className="gauge-big">{this.formatNumberCompact(estimatedTri)}</span>
                        <span className="gauge-label">triangles</span>
                    </div>
                    <div className={`gauge-delta ${isReduction ? 'down' : 'up'}`}>
                        <i className={`codicon codicon-arrow-${isReduction ? 'down' : 'up'}`}></i>
                        <span className="delta-abs">{this.formatNumberCompact(Math.abs(delta))}</span>
                        <span className="delta-pct">({absDeltaPct.toFixed(0)}%)</span>
                    </div>
                </div>

                <div className="gauge-visual">
                    <div className="gauge-track-bg">
                        <div className="gauge-bar current" style={{ width: `${currentWidth}%` }} />
                        <div className={`gauge-bar estimated ${isReduction ? 'down' : 'up'}`} style={{ width: `${estimatedWidth}%` }} />
                    </div>
                    <div className="gauge-legend">
                        <span className="legend-item">
                            <span className="legend-dot current"></span>
                            Current ({this.formatNumberCompact(currentTri)})
                        </span>
                        <span className="legend-item">
                            <span className="legend-dot estimated"></span>
                            New ({this.formatNumberCompact(estimatedTri)})
                        </span>
                    </div>
                </div>

                {severity !== 'good' && (
                    <div className={`gauge-hint ${severity}`}>
                        <i className={`codicon codicon-${severity === 'danger' ? 'error' : 'warning'}`}></i>
                        <span>
                            {severity === 'danger'
                                ? 'Very fine mesh — generation may take significant time and memory.'
                                : 'Increased mesh density — generation time will be longer.'}
                        </span>
                    </div>
                )}
            </div>
        );
    }

    /**
     * Auto-detect a source CAD file with the same basename as the current H5M.
     */
    private async autoDetectSourceCad(): Promise<void> {
        if (!this.modelData) return;
        const baseName = this.modelData.fileName.replace(/\.h5m$/i, '');
        const dir = this.modelData.filePath.substring(0, this.modelData.filePath.lastIndexOf('/'));
        const cadExtensions = ['.stp', '.step', '.brep', '.iges', '.igs'];

        for (const ext of cadExtensions) {
            const candidate = `${dir}/${baseName}${ext}`;
            try {
                const exists = await this.fileService.exists(new URI(candidate));
                if (exists) {
                    this.sourceCadPath = candidate;
                    this.update();
                    return;
                }
            } catch {
                // Ignore errors
            }
        }
        // Also try common naming patterns (e.g., tokamak.h5m -> tokamak_with_divertor.step)
        // by listing files in the directory
        try {
            const dirUri = new URI(dir);
            const entries = await this.fileService.resolve(dirUri);
            if (entries.children) {
                for (const child of entries.children) {
                    const name = child.resource.path.base;
                    const lowerName = name.toLowerCase();
                    if (cadExtensions.some((ext) => lowerName.endsWith(ext))) {
                        // Check if the CAD file name contains the H5M basename
                        if (
                            lowerName.includes(baseName.toLowerCase()) ||
                            baseName.toLowerCase().includes(name.replace(/\.[^.]+$/, '').toLowerCase())
                        ) {
                            this.sourceCadPath = child.resource.path.toString();
                            this.update();
                            return;
                        }
                    }
                }
            }
        } catch {
            // Ignore errors
        }
    }

    /**
     * Load faceting parameters from the current DAGMC file.
     */
    /**
     * Compute a bounded triangle-count estimate using the same heuristic
     * as the Python backend.  Coarsening uses sub-quadratic scaling because
     * geometric feature sizes prevent extreme reductions.
     */
    private computeTriangleEstimate(
        currentTol: number,
        currentTri: number,
        newTol: number,
        numVolumes: number,
        numSurfaces: number
    ): number {
        const ratio = currentTol / newTol;
        let scale: number;
        if (ratio < 1) {
            // Coarsening (larger tolerance): square-root scaling, cap at 50x reduction
            scale = Math.max(Math.pow(ratio, 0.5), 0.02);
        } else {
            // Refinement (smaller tolerance): 1.5 power, cap at 100x increase
            scale = Math.min(Math.pow(ratio, 1.5), 100);
        }
        let estimated = Math.round(currentTri * scale);
        const minEstimate = Math.max(numVolumes * 200, numSurfaces * 20, 1000);
        estimated = Math.max(estimated, minEstimate);
        const maxEstimate = Math.max(currentTri * 100, 1000000);
        estimated = Math.min(estimated, maxEstimate);
        return estimated;
    }

    private async loadFacetingParams(): Promise<void> {
        if (!this.modelData?.filePath) return;
        try {
            const result = await this.backendService.dagmcGetFacetingParams(this.modelData.filePath);
            if (result.success && result.data) {
                this.facetingParams = result.data;
                // Default the new-tolerance input to a practical value.
                // For large models (>100K triangles) with very fine stored tolerance,
                // default to 1.0 cm to avoid suggesting an impossibly fine mesh.
                const storedTol = result.data.facetingTolerance;
                const isLargeModel = result.data.totalTriangles > 100000;
                const defaultTol = storedTol < 1.0 && isLargeModel ? 1.0 : storedTol;
                this.facetingToleranceInput = defaultTol;
                // Compute estimate for the defaulted tolerance
                this.estimatedTriangles = this.computeTriangleEstimate(
                    storedTol,
                    result.data.totalTriangles,
                    defaultTol,
                    result.data.volumeCount,
                    result.data.surfaceCount
                );
                this.update();
            }
        } catch (e) {
            console.error('Failed to load faceting params:', e);
        }
    }

    /**
     * Handle tolerance input change and update the estimate.
     * @param value - New tolerance value.
     */
    private handleToleranceChange(value: number): void {
        if (isNaN(value) || value <= 0) return;
        this.facetingToleranceInput = value;

        if (this.facetingParams) {
            const { facetingTolerance, totalTriangles, volumeCount, surfaceCount } = this.facetingParams;
            this.estimatedTriangles = this.computeTriangleEstimate(facetingTolerance, totalTriangles, value, volumeCount, surfaceCount);
        }
        this.update();
    }

    /**
     * Browse for a source CAD file.
     */
    private async browseForSourceCad(): Promise<void> {
        const props: OpenFileDialogProps = {
            title: 'Select Source CAD File',
            canSelectFiles: true,
            canSelectFolders: false,
            filters: {
                'CAD Files': ['stp', 'step', 'brep', 'iges', 'igs'],
                'All Files': ['*']
            }
        };

        const uri = await this.fileDialogService.showOpenDialog(props);
        if (uri) {
            this.sourceCadPath = uri.path.toString();
            this.update();
        }
    }

    /**
     * Trigger re-faceting with the current tolerance and source CAD.
     */
    private async handleRefacet(): Promise<void> {
        if (!this.modelData?.filePath || !this.sourceCadPath) return;

        this.isRefaceting = true;
        this.refacetError = undefined;
        this.update();

        try {
            const result = await this.backendService.dagmcRefacet(
                this.modelData.filePath,
                this.sourceCadPath,
                this.facetingToleranceInput,
                this.imprintMode
            );

            if (result.success && result.data) {
                this.messageService.info(`Re-faceted geometry saved to ${result.data.outputPath}`);
                // Optionally load the new file
                const loadNew = await new ConfirmDialog({
                    title: 'Re-faceting Complete',
                    msg: `New file created: ${result.data.outputPath}\n\nLoad the re-faceted file in the editor?`,
                    ok: 'Yes, Load It',
                    cancel: 'Keep Current'
                }).open();
                if (loadNew) {
                    await this.loadDagmcFile(result.data.outputPath);
                }
            } else {
                this.refacetError = result.error || 'Re-faceting failed';
            }
        } catch (e) {
            this.refacetError = String(e);
        } finally {
            this.isRefaceting = false;
            this.update();
        }
    }

    /**
     * Format a large number with compact suffix (k, M).
     * @param num - Number to format.
     * @returns Formatted string.
     */
    private formatNumberCompact(num: number): string {
        if (num >= 1000000) return (num / 1000000).toFixed(1) + 'M';
        if (num >= 1000) return (num / 1000).toFixed(1) + 'k';
        return num.toString();
    }

    // ============================================================================
    // Actions
    // ============================================================================

    /**
     * Open a file dialog to select a DAGMC file to load.
     */
    private async openFile(): Promise<void> {
        const props: OpenFileDialogProps = {
            title: 'Open DAGMC File',
            canSelectFiles: true,
            canSelectFolders: false,
            filters: {
                'DAGMC Files': ['h5m', 'h5'],
                'All Files': ['*']
            }
        };

        const uri = await this.fileDialogService.showOpenDialog(props);
        if (uri) {
            this.loadDagmcFile(uri.path.toString());
        }
    }

    /**
     * Save the current DAGMC file to a new location.
     */
    private async saveAs(): Promise<void> {
        if (!this.modelData?.filePath) {
            this.messageService.warn('No DAGMC file loaded to save');
            return;
        }

        const props: SaveFileDialogProps = {
            title: 'Save DAGMC File As',
            inputValue: this.modelData.fileName,
            filters: {
                'DAGMC Files': ['h5m'],
                'All Files': ['*']
            }
        };

        const uri = await this.fileDialogService.showSaveDialog(props);
        if (!uri) {
            return;
        }

        try {
            const sourceUri = new URI(this.modelData.filePath);
            await this.fileService.copy(sourceUri, uri);

            // Update model data to point to the new file
            this.modelData.filePath = uri.path.toString();
            this.modelData.fileName = uri.path.base;
            this.update();

            this.messageService.info(`Saved as ${this.modelData.fileName}`);
        } catch (error) {
            this.messageService.error(`Failed to save file: ${error}`);
        }
    }

    /**
     * Load a DAGMC file by path.
     * @param filePath - Absolute path to the DAGMC file.
     */
    async loadFile(filePath: string): Promise<void> {
        await this.loadDagmcFile(filePath);
    }

    /**
     * Import a CAD file (STEP/IGES/BREP/STL) and load the resulting DAGMC file.
     */
    private async importCADFile(): Promise<void> {
        const uri = await this.fileDialogService.showOpenDialog({
            title: 'Import CAD/DAGMC File (STEP/IGES/BREP/STL/H5M)',
            canSelectFiles: true,
            canSelectFolders: false,
            canSelectMany: false,
            filters: {
                'All Supported Files': ['step', 'stp', 'iges', 'igs', 'brep', 'stl', 'h5m', 'h5'],
                'STEP Files': ['step', 'stp'],
                'IGES Files': ['iges', 'igs'],
                'BREP Files': ['brep'],
                'STL Files': ['stl'],
                'DAGMC Files': ['h5m', 'h5']
            }
        });

        if (!uri) {
            return;
        }

        await this.importCADFileFromPath(uri.path.toString());
    }

    /** CAD extensions the Open dialog may hand over for conversion. */
    private static readonly CAD_EXTENSIONS = ['.step', '.stp', '.iges', '.igs', '.brep', '.stl'];

    /**
     * Convert a CAD file to DAGMC and load the result (shared by the Import
     * action and CAD files picked through the Open dialog).
     */
    private async importCADFileFromPath(filePath: string): Promise<void> {
        const support = await this.backendService.checkCADSupport();

        if (!support.available) {
            this.messageService.warn(
                'CAD import requires gmsh or OpenCASCADE. ' + 'Install with: conda install -c conda-forge python-gmsh (or pip install gmsh)'
            );
        }

        // Read user preferences for faceting tolerance
        const tolerance = this.preferences.get('openmcStudio.defaultFacetingTolerance', 0.001);
        const autoAdjust = this.preferences.get('openmcStudio.autoAdjustFacetingTolerance', true);

        // For CAD → DAGMC conversion, place the generated .h5m inside the project
        // directory when a project is saved; otherwise fall back to next to the
        // source file.
        const outputBaseDir = this.stateManager.projectPath ? path.dirname(this.stateManager.projectPath) : path.dirname(filePath);
        const dagmcOutput = path.join(outputBaseDir, path.basename(filePath, path.extname(filePath)) + '.h5m');

        this.isLoading = true;
        this.update();

        try {
            const result: CADImportResult = await this.backendService.importCAD({
                filePath: filePath,
                dagmcOutput: dagmcOutput,
                addGraveyard: true,
                options: {
                    tolerance: tolerance,
                    units: 'cm',
                    scale: 1.0,
                    autoAdjustTolerance: autoAdjust
                }
            });

            if (result.success) {
                this.messageService.info('CAD import complete');
                if (result.dagmcFile) {
                    await this.loadFile(result.dagmcFile);
                }
            } else {
                this.messageService.error(`CAD import failed: ${result.error}`);
            }
        } catch (error) {
            this.messageService.error(`Error importing CAD: ${error}`);
        } finally {
            this.isLoading = false;
            this.update();
        }
    }

    /**
     * Load and parse a DAGMC file via the backend service.
     * @param filePath - Absolute path to the DAGMC file.
     */
    private async loadDagmcFile(filePath: string): Promise<void> {
        // CAD files picked through the Open dialog convert first — parsing
        // them as DAGMC yields a silent empty model.
        const ext = filePath.slice(filePath.lastIndexOf('.')).toLowerCase();
        if (DAGMCEditorWidget.CAD_EXTENSIONS.includes(ext)) {
            await this.importCADFileFromPath(filePath);
            return;
        }
        this.isLoading = true;
        this.error = undefined;
        this.update();

        try {
            const result = await this.backendService.dagmcLoad(filePath);

            if (result.success && result.data) {
                this.modelData = {
                    filePath: result.data.filePath,
                    fileName: result.data.fileName,
                    volumeCount: result.data.volumeCount,
                    surfaceCount: result.data.surfaceCount,
                    vertices: result.data.vertices,
                    materials: result.data.materials,
                    volumes: result.data.volumes.map((v) => ({
                        id: v.id,
                        material: v.material,
                        numTriangles: v.numTriangles,
                        boundingBox: {
                            min: v.boundingBox.min as [number, number, number],
                            max: v.boundingBox.max as [number, number, number]
                        }
                    })),
                    groups: result.data.groups.map((g) => ({
                        name: g.name,
                        type: g.type as 'material' | 'boundary' | 'other',
                        volumeCount: g.volumeCount,
                        volumes: g.volumes
                    })),
                    boundingBox: {
                        min: result.data.boundingBox.min as [number, number, number],
                        max: result.data.boundingBox.max as [number, number, number]
                    }
                };
                this.selectedVolumeId = undefined;
                this.publishUiContext();
                this.messageService.info(`Loaded ${result.data.volumeCount} volumes from ${result.data.fileName}`);
                if (result.data.volumeCount === 0) {
                    this.messageService.warn(
                        ` '${result.data.fileName}' contains no volumes — the file may not be a DAGMC model. ` +
                            'Use Import CAD for STEP/IGES/BREP/STL sources.'
                    );
                }

                // Sync the loaded DAGMC metadata back to shared project state so the
                // CSG builder, simulation dashboard, and XML generator all see the
                // latest file reference and volume/material inventory. This is
                // essential after in-place edits like graveyard creation/tagging.
                const volumes = result.data.volumes.map((v) => ({
                    id: v.id,
                    material: v.material || 'void',
                    numTriangles: v.numTriangles,
                    boundingBox: {
                        min: v.boundingBox.min as [number, number, number],
                        max: v.boundingBox.max as [number, number, number]
                    }
                }));
                const materials: DAGMCInfo['materials'] = {};
                for (const [name, data] of Object.entries(result.data.materials)) {
                    materials[name] = {
                        volumeCount: data.volumeCount,
                        totalTriangles: data.volumes
                            .map((id) => volumes.find((v) => v.id === id)?.numTriangles || 0)
                            .reduce((sum, n) => sum + n, 0)
                    };
                }
                const dagmcInfo: DAGMCInfo = {
                    filePath,
                    fileName: result.data.fileName,
                    volumeCount: result.data.volumeCount,
                    surfaceCount: result.data.surfaceCount,
                    vertices: result.data.vertices,
                    materials,
                    volumes,
                    boundingBox: {
                        min: result.data.boundingBox.min as [number, number, number],
                        max: result.data.boundingBox.max as [number, number, number]
                    },
                    fileSizeMB: result.data.fileSizeMB
                };
                const currentDagmcFile = this.stateManager.getState().settings.dagmcFile;
                this.stateManager.updateSettings({ dagmcFile: filePath, dagmcInfo });
                if (filePath !== currentDagmcFile) {
                    this.messageService.info('Project DAGMC file reference updated.');
                }

                this.loadFacetingParams();
                this.autoDetectSourceCad();
                await this.checkGraveyardStatus(filePath);
            } else {
                // If we already have model data from state, show a warning instead
                // of blocking the entire UI with an error page.
                if (this.modelData) {
                    console.warn('[DAGMC Editor] Reload failed, keeping existing data:', result.error);
                    this.messageService.warn(`DAGMC reload warning: ${result.error || 'Unknown error'}`);
                } else {
                    this.error = result.error || 'Failed to load DAGMC file';
                }
            }

            this.isLoading = false;
            this.update();
        } catch (error) {
            this.isLoading = false;
            if (this.modelData) {
                console.warn('[DAGMC Editor] Reload failed, keeping existing data:', error);
                this.messageService.warn(`DAGMC reload error: ${error}`);
            } else {
                this.error = `Failed to load DAGMC file: ${error}`;
            }
            this.update();
        }
    }

    /**
     * Check whether the loaded DAGMC file has a properly tagged graveyard.
     * @param filePath - Path to the DAGMC file.
     */
    private async checkGraveyardStatus(filePath: string): Promise<void> {
        try {
            const result = await this.backendService.dagmcDetectGraveyard(filePath);
            if (!result.success) {
                this.graveyardStatus = 'unknown';
                this.graveyardCandidate = undefined;
                return;
            }
            if (result.canCreate) {
                if (result.needsTag && result.volumeId !== undefined) {
                    this.graveyardStatus = 'needs-tag';
                    this.graveyardCandidate = { volumeId: result.volumeId, material: result.material };
                } else {
                    this.graveyardStatus = 'needs-create';
                    this.graveyardCandidate = undefined;
                }
            } else {
                this.graveyardStatus = 'ok';
                this.graveyardCandidate = undefined;
            }
        } catch {
            this.graveyardStatus = 'unknown';
            this.graveyardCandidate = undefined;
        }
    }

    /**
     * Tag the candidate volume as the DAGMC graveyard and reload the model.
     */
    private async tagGraveyard(): Promise<void> {
        if (!this.modelData || !this.graveyardCandidate) return;

        this.graveyardStatus = 'tagging';
        this.update();

        try {
            const result = await this.backendService.dagmcTagGraveyard(this.modelData.filePath, this.graveyardCandidate.volumeId);

            if (result.success) {
                this.messageService.info(result.message || `Tagged volume ${result.volumeId} as graveyard`);
                await this.loadDagmcFile(this.modelData.filePath);
            } else {
                this.graveyardStatus = 'needs-tag';
                this.messageService.error(result.error || 'Failed to tag graveyard');
                this.update();
            }
        } catch (error) {
            this.graveyardStatus = 'needs-tag';
            this.messageService.error(`Failed to tag graveyard: ${error}`);
            this.update();
        }
    }

    /**
     * Create a new bounding-box graveyard volume and reload the model.
     */
    private async createGraveyardBox(): Promise<void> {
        if (!this.modelData) return;

        this.graveyardStatus = 'creating';
        this.update();

        try {
            const result = await this.backendService.dagmcCreateGraveyard(this.modelData.filePath);

            if (result.success) {
                this.messageService.info(result.message || `Created graveyard volume ${result.volumeId}`);
                await this.loadDagmcFile(this.modelData.filePath);
            } else {
                this.graveyardStatus = this.graveyardCandidate ? 'needs-tag' : 'needs-create';
                this.messageService.error(result.error || 'Failed to create graveyard box');
                this.update();
            }
        } catch (error) {
            this.graveyardStatus = this.graveyardCandidate ? 'needs-tag' : 'needs-create';
            this.messageService.error(`Failed to create graveyard box: ${error}`);
            this.update();
        }
    }

    /**
     * Assign a material name to a volume via the backend.
     * @param volumeId - Id of the volume to update.
     * @param materialName - New material name (empty to clear).
     */
    private async assignMaterial(volumeId: number, materialName: string): Promise<void> {
        if (!this.modelData) return;

        const result = await this.backendService.dagmcAssignMaterial(this.modelData.filePath, volumeId, materialName.trim());

        if (!result.success) {
            this.messageService.error(result.error || 'Failed to assign material');
            return;
        }

        const volume = this.modelData.volumes.find((v) => v.id === volumeId);
        if (volume) {
            const trimmedName = materialName.trim();
            volume.material = trimmedName || undefined;

            // Rebuild materials map from all volumes
            this.modelData.materials = this.buildMaterialsMap({
                volumes: this.modelData.volumes
            });

            this.editingMaterial = null;
            this.update();

            if (trimmedName) {
                this.messageService.info(`Assigned material "${trimmedName}" to Volume ${volumeId}`);
            } else {
                this.messageService.info(`Removed material from Volume ${volumeId}`);
            }
        }
    }

    /**
     * Create a new group in the DAGMC file via the backend.
     */
    private async createGroup(): Promise<void> {
        if (!this.modelData || !this.newGroupName.trim()) return;

        const name = this.newGroupName.trim();

        if (this.modelData.groups.some((g) => g.name === name)) {
            this.messageService.error(`Group "${name}" already exists`);
            return;
        }

        const result = await this.backendService.dagmcCreateGroup(this.modelData.filePath, name);

        if (!result.success) {
            this.messageService.error(result.error || 'Failed to create group');
            return;
        }

        const type = name.startsWith('mat:') ? 'material' : name.startsWith('boundary:') ? 'boundary' : 'other';

        this.modelData.groups.push({
            name,
            type,
            volumeCount: 0,
            volumes: []
        });

        this.newGroupName = '';
        this.showCreateGroup = false;
        this.update();

        this.messageService.info(`Created group "${name}"`);
    }

    /**
     * Delete a group from the DAGMC file after user confirmation.
     * @param groupName - Name of the group to delete.
     */
    private async deleteGroup(groupName: string): Promise<void> {
        if (!this.modelData) return;

        const confirmDialog = new ConfirmDialog({
            title: 'Delete Group',
            msg: `Delete group "${groupName}"?\n\nThis will not delete the volumes, only the group organization.`,
            ok: 'Delete',
            cancel: 'Cancel'
        });
        const confirmed = await confirmDialog.open();
        if (!confirmed) return;

        const result = await this.backendService.dagmcDeleteGroup(this.modelData.filePath, groupName);

        if (!result.success) {
            this.messageService.error(result.error || 'Failed to delete group');
            return;
        }

        // Remove from local state
        this.modelData.groups = this.modelData.groups.filter((g) => g.name !== groupName);
        this.update();

        this.messageService.info(`Deleted group "${groupName}"`);
    }

    /**
     * Open a 3D preview of the DAGMC geometry.
     * @param highlightVolumeId - Optional volume id to highlight.
     * @see {@link VisualizerWidget}
     */
    private async preview3D(highlightVolumeId?: number): Promise<void> {
        if (!this.modelData) return;

        try {
            const fileUri = new URI(this.modelData.filePath);

            // Open or create the Visualizer widget with optional volume highlighting
            // The widget factory will pass the volumeId to setUri
            const widget = await this.widgetManager.getOrCreateWidget<VisualizerWidget>(VisualizerWidget.ID, {
                uri: this.modelData.filePath,
                volumeId: highlightVolumeId
            });

            // Show widget
            if (!widget.isAttached) {
                await this.shell.addWidget(widget, { area: 'main' });
            }
            await this.shell.activateWidget(widget.id);

            // Load the file (VisualizerWidget handles H5M conversion with volume extraction)
            await widget.loadFile(fileUri, highlightVolumeId);
        } catch (error) {
            this.messageService.error(`3D view error: ${error}`);
        }
    }
}
