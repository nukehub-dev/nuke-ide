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

import * as React from 'react';
import { injectable, inject, postConstruct } from '@theia/core/shared/inversify';
import { ReactWidget } from '@theia/core/lib/browser/widgets/react-widget';
import { codicon } from '@theia/core/lib/browser/widgets/widget';
import { Message } from '@lumino/messaging';
import './statepoint-viewer.css';
import { Emitter, Event, CommandRegistry } from '@theia/core';
import { EntropyConvergence } from './entropy-convergence';
import { FileDialogService } from '@theia/filesystem/lib/browser/file-dialog';
import { QuickInputService, WidgetManager, ApplicationShell } from '@theia/core/lib/browser';
import { OpenMCService } from '../../openmc-service';
import { OpenMCFileDiscovery } from '../../contributions/openmc-file-discovery';
import { derivedTalliesFromProjectDoc } from '../../contributions/openmc-file-discovery-model';
import {
    OpenMCStatepointFullInfo,
    OpenMCTallyInfo,
    OpenMCKGenerationData,
    OpenMCKineticsResult,
    OpenMCDerivedTallyDefinition,
    OpenMCDerivedTallyEvaluationError,
    OpenMCDerivedTallyResult,
    HDF5_FILE_FILTER,
    GEOMETRY_FILE_FILTER
} from '../../../../../common/openmc-protocol';
import { formatUncertainty, formatValue, hasIfpTallies, kineticsToCsv } from './kinetics-utils';
import { aggregateDerivedResult, buildDerivedChart, derivedBinRows, derivedTallyToCsv } from './derived-tally-model';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { seriesCandidatePaths } from './tally-series-model';
import { URI } from '@theia/core/lib/common/uri';
import { VisualizerUiContextService, type VisualizerUiSelection } from '../../../../services/visualizer-ui-context-service';
import { SimpleLoadingSpinner, LoadingAnimations } from 'nuke-essentials/lib/theme/browser/components/loading-spinner';
import {
    availableNukeActionDescriptors,
    NukeActionMenu,
    NukeEmptyState,
    Tooltip,
    type NukeActionDescriptor
} from 'nuke-essentials/lib/theme/browser/components';
import { NukeContextActionRegistry } from 'nuke-core/lib/common/nuke-context-action-protocol';
import { DomainStatepointIcon } from '../../../../widgets/domain-icons';
import { PlotlyComponent } from '../../../../plotly/plotly-component';
import type * as Plotly from 'plotly.js-dist-min';

export interface StatepointTallySelection {
    tallyId: number;
    action: 'view-3d' | 'overlay-geometry' | 'overlay-source' | 'heatmap' | 'spectrum' | 'spatial' | 'series';
    score?: string;
    nuclide?: string;
}

@injectable()
export class OpenMCStatepointViewerWidget extends ReactWidget {
    static readonly ID = 'openmc-statepoint-viewer-widget';
    static readonly LABEL = 'OpenMC Statepoint Viewer';

    @inject(OpenMCService)
    protected readonly openmcService!: OpenMCService;

    @inject(FileDialogService)
    protected readonly fileDialogService!: FileDialogService;

    @inject(OpenMCFileDiscovery)
    protected readonly fileDiscovery!: OpenMCFileDiscovery;

    @inject(QuickInputService)
    protected readonly quickInput!: QuickInputService;

    @inject(VisualizerUiContextService)
    protected readonly uiContext!: VisualizerUiContextService;

    @inject(WidgetManager)
    protected readonly widgetManager!: WidgetManager;

    @inject(ApplicationShell)
    protected readonly shell!: ApplicationShell;

    @inject(FileService)
    protected readonly fileService!: FileService;

    @inject(CommandRegistry)
    protected readonly commandRegistry!: CommandRegistry;

    @inject(NukeContextActionRegistry)
    protected readonly contextActions!: NukeContextActionRegistry;

    private statepointUri: URI | null = null;
    private statepointInfo: OpenMCStatepointFullInfo | null = null;
    private tallies: OpenMCTallyInfo[] = [];
    private kGenerationData: OpenMCKGenerationData | null = null;
    private kineticsData: OpenMCKineticsResult | null = null;
    private kineticsLoading: boolean = false;
    private kineticsError: string | null = null;
    private isLoading: boolean = false;
    private loadingMessage: string = 'Loading...';
    private activeTab: string = 'overview';

    // Derived tallies are analysis-only definitions stored in the sibling
    // `.nuke-openmc` project; the viewer evaluates them through OpenMC Studio's
    // shared script and never adds them to the simulation model.
    private derivedDefinitions: OpenMCDerivedTallyDefinition[] = [];
    private derivedResults: OpenMCDerivedTallyResult[] = [];
    private derivedErrors: OpenMCDerivedTallyEvaluationError[] = [];
    private derivedError: string | null = null;
    private derivedLoading = false;
    private derivedProjectPath: string | null = null;
    private derivedKey: string | null = null;
    private readonly expandedDerivedBins = new Set<number>();
    private readonly expandedDerivedPlots = new Set<number>();
    private readonly derivedComparisons = new Map<number, Array<{ label: string; value: number; stdDev: number; error?: string }>>();
    private readonly derivedComparisonLoading = new Set<number>();

    private readonly _onTallySelected = new Emitter<StatepointTallySelection>();
    readonly onTallySelected: Event<StatepointTallySelection> = this._onTallySelected.event;

    private readonly _onViewTallyTree = new Emitter<void>();
    readonly onViewTallyTree: Event<void> = this._onViewTallyTree.event;

    private readonly _onViewSource = new Emitter<void>();
    readonly onViewSource: Event<void> = this._onViewSource.event;

    private onTallySelectedHandler: ((selection: StatepointTallySelection) => void) | undefined;
    private onViewTallyTreeHandler: (() => void) | undefined;
    private onViewSourceHandler: (() => void) | undefined;

    setEventHandlers(
        onTallySelected: (selection: StatepointTallySelection) => void,
        onViewTallyTree: () => void,
        onViewSource: () => void
    ): void {
        this.onTallySelectedHandler = onTallySelected;
        this.onViewTallyTreeHandler = onViewTallyTree;
        this.onViewSourceHandler = onViewSource;
    }

    private fireTallySelected(selection: StatepointTallySelection): void {
        const entries: VisualizerUiSelection[] = [
            {
                kind: 'tally',
                id: selection.tallyId,
                label: selection.score === undefined ? `Tally ${selection.tallyId}` : `Tally ${selection.tallyId} (${selection.score})`
            }
        ];
        if (selection.score !== undefined) {
            entries.push({ kind: 'score', id: selection.score });
        }
        if (selection.nuclide !== undefined) {
            entries.push({ kind: 'nuclide', id: selection.nuclide });
        }
        this.uiContext.setSelection(entries);
        this._onTallySelected.fire(selection);
        if (this.onTallySelectedHandler) {
            this.onTallySelectedHandler(selection);
        }
    }

    private fireViewTallyTree(): void {
        this._onViewTallyTree.fire();
        if (this.onViewTallyTreeHandler) {
            this.onViewTallyTreeHandler();
        }
    }

    private fireViewSource(): void {
        this._onViewSource.fire();
        if (this.onViewSourceHandler) {
            this.onViewSourceHandler();
        }
    }

    /**
     * Resolve the geometry for a tally overlay: auto-detect first (well-known
     * names, parent walk, owning `.nuke-openmc` pin), falling back to the
     * manual file dialog only when detection finds nothing unambiguous.
     * Returns undefined when the user cancels the dialog.
     */
    protected async resolveOverlayGeometry(statepointUri: URI): Promise<URI | undefined> {
        const detected = await this.fileDiscovery.autoDetectGeometry(statepointUri.parent);
        if (detected) {
            console.log('[StatepointViewer] Auto-detected overlay geometry:', detected.toString());
            return detected;
        }
        const fileUri = await this.fileDialogService.showOpenDialog({
            title: 'Select Geometry File',
            openLabel: 'Select',
            canSelectFiles: true,
            canSelectFolders: false,
            canSelectMany: false,
            filters: GEOMETRY_FILE_FILTER
        });
        if (!fileUri) {
            return undefined;
        }
        const geometryUri = Array.isArray(fileUri) ? fileUri[0] : fileUri;
        if (!geometryUri || !geometryUri.path.toString() || geometryUri.path.toString() === '/') {
            console.error('[StatepointViewer] Invalid geometry URI:', geometryUri);
            return undefined;
        }
        return geometryUri;
    }

    getStatepointUri(): URI | null {
        return this.statepointUri;
    }

    private async getOrCreatePlotWidget(widgetId: string): Promise<any> {
        const existingWidget = this.shell.widgets.find((w) => w.id === widgetId);
        if (existingWidget) {
            return existingWidget;
        }
        const { OpenMCPlotWidget } = await import('../plotting/openmc-plot-widget.js');
        return this.widgetManager.getOrCreateWidget<any>(OpenMCPlotWidget.ID, { id: widgetId } as any);
    }

    private async getOrCreateHeatmapWidget(widgetId: string): Promise<any> {
        const existingWidget = this.shell.widgets.find((w) => w.id === widgetId);
        if (existingWidget) {
            return existingWidget;
        }
        const { OpenMCHeatmapWidget } = await import('../plotting/openmc-heatmap-widget.js');
        return this.widgetManager.getOrCreateWidget<any>(OpenMCHeatmapWidget.ID, { id: widgetId } as any);
    }

    private async getOrCreateTallyTreeWidget(): Promise<any> {
        const existingWidget = this.shell.widgets.find((w) => w.id === 'openmc-tally-tree-widget');
        if (existingWidget) {
            return existingWidget;
        }
        const { OpenMCTallyTreeWidget } = await import('./openmc-tally-tree.js');
        return this.widgetManager.getOrCreateWidget<any>(OpenMCTallyTreeWidget.ID);
    }

    private async openWidgetInMainArea(widget: any, widgetId: string): Promise<void> {
        if (!widget.isAttached) {
            await this.shell.addWidget(widget, { area: 'main' });
        }
        await this.shell.activateWidget(widgetId);
    }

    private async openWidgetInRightArea(widget: any, widgetId: string): Promise<void> {
        if (!widget.isAttached) {
            await this.shell.addWidget(widget, { area: 'right' });
        }
        await this.shell.activateWidget(widgetId);
    }

    setLoading(loading: boolean, message: string = 'Loading...'): void {
        this.isLoading = loading;
        this.loadingMessage = message;
        this.update();
    }

    @postConstruct()
    protected init(): void {
        this.id = OpenMCStatepointViewerWidget.ID;
        this.title.label = OpenMCStatepointViewerWidget.LABEL;
        this.title.caption = OpenMCStatepointViewerWidget.LABEL;
        this.title.iconClass = 'nuke-visualizer-icon nuke-visualizer-icon-statepoint';
        this.title.closable = true;

        this.node.tabIndex = 0;
        this.update();
    }

    focus(): void {
        this.node.focus();
    }

    setStatepoint(uri: URI, info: OpenMCStatepointFullInfo, tallies: OpenMCTallyInfo[], kData?: OpenMCKGenerationData): void {
        this.uiContext.clear(['selection']);
        this.statepointUri = uri;
        this.statepointInfo = info;
        this.tallies = tallies;
        this.kGenerationData = kData || null;
        this.kineticsData = null;
        this.kineticsError = null;
        this.kineticsLoading = false;
        this.update();
        void this.loadDerivedTallies(uri);
    }

    clearStatepoint(): void {
        this.uiContext.clear(['selection']);
        this.statepointUri = null;
        this.statepointInfo = null;
        this.tallies = [];
        this.kGenerationData = null;
        this.kineticsData = null;
        this.kineticsError = null;
        this.kineticsLoading = false;
        this.resetDerivedState();
        this.update();
    }

    private resetDerivedState(): void {
        this.derivedDefinitions = [];
        this.derivedResults = [];
        this.derivedErrors = [];
        this.derivedError = null;
        this.derivedLoading = false;
        this.derivedProjectPath = null;
        this.derivedKey = null;
        this.expandedDerivedBins.clear();
        this.expandedDerivedPlots.clear();
        this.derivedComparisons.clear();
        this.derivedComparisonLoading.clear();
    }

    /**
     * Discover the owning project, read its persisted definitions, and ask the
     * backend evaluator for results. Guarded by a key so repeated setStatepoint
     * calls (opener + contribution) do not launch duplicate Python jobs.
     */
    private async loadDerivedTallies(uri: URI): Promise<void> {
        const tallyIds = this.tallies.map((tally) => tally.id);
        const key = `${uri.toString()}|${tallyIds.join(',')}`;
        if (this.derivedKey === key) {
            return;
        }
        this.derivedKey = key;
        this.derivedDefinitions = [];
        this.derivedResults = [];
        this.derivedErrors = [];
        this.derivedError = null;
        this.derivedProjectPath = null;
        this.derivedLoading = true;
        this.expandedDerivedBins.clear();
        this.expandedDerivedPlots.clear();
        this.derivedComparisons.clear();
        this.derivedComparisonLoading.clear();
        this.update();

        try {
            const projectUri = await this.fileDiscovery.autoDetectProject(uri.parent, tallyIds);
            if (!projectUri) {
                return;
            }
            const content = await this.fileService.readFile(projectUri);
            const definitions = derivedTalliesFromProjectDoc(JSON.parse(content.value.toString()));
            if (definitions.length === 0) {
                return;
            }
            this.derivedDefinitions = definitions;
            this.derivedProjectPath = projectUri.path.toString();
            const { data, error } = await this.openmcService.getDerivedTallies(uri, definitions);
            if (error) {
                this.derivedError = error;
            } else if (data) {
                this.derivedResults = data.derivedTallies ?? [];
                this.derivedErrors = data.errors ?? [];
                this.derivedError = data.success ? null : (data.error ?? 'Derived-tally evaluation failed.');
            }
        } catch (error) {
            this.derivedError = `Could not evaluate derived tallies: ${error instanceof Error ? error.message : String(error)}`;
        } finally {
            this.derivedLoading = false;
            this.update();
        }
    }

    protected async handleBrowse(): Promise<void> {
        try {
            const fileUri = await this.fileDialogService.showOpenDialog({
                title: 'Select OpenMC Statepoint File',
                openLabel: 'Open',
                canSelectFiles: true,
                canSelectFolders: false,
                canSelectMany: false,
                filters: HDF5_FILE_FILTER
            });

            if (fileUri) {
                const uri = Array.isArray(fileUri) ? fileUri[0] : fileUri;

                const handlers = {
                    onTallySelected: async (selection: StatepointTallySelection) => {
                        const statepointUri = this.statepointUri;
                        if (!statepointUri) return;

                        const options = {
                            tallyId: selection.tallyId,
                            score: selection.score || 'total',
                            nuclide: selection.nuclide || 'total'
                        };

                        if (selection.action === 'view-3d') {
                            await this.openmcService.visualizeMeshTally(statepointUri, options);
                        } else if (selection.action === 'overlay-geometry') {
                            // Auto-detect first (project folder, owning
                            // .nuke-openmc); the file dialog is only the
                            // fallback for ambiguous layouts.
                            const geometryUri = await this.resolveOverlayGeometry(statepointUri);
                            if (!geometryUri) {
                                return;
                            }

                            // Use shared prompt for overlay options
                            const overlayOptions = await this.openmcService.promptOverlayOptions(geometryUri);
                            if (!overlayOptions) return;

                            const baseOptions: any = {
                                ...overlayOptions.options,
                                tallyId: selection.tallyId,
                                score: selection.score || 'total',
                                nuclide: selection.nuclide || 'total'
                            };

                            if (overlayOptions.mode === 'slice') {
                                await this.openmcService.visualizeTallySlice(
                                    geometryUri,
                                    statepointUri,
                                    baseOptions,
                                    overlayOptions.sliceOptions!
                                );
                            } else {
                                await this.openmcService.visualizeTallyOnGeometry(geometryUri, statepointUri, baseOptions);
                            }
                        } else if (selection.action === 'overlay-source') {
                            // Auto-detect first, same as overlay-geometry above.
                            const geometryUri = await this.resolveOverlayGeometry(statepointUri);
                            if (!geometryUri) {
                                return;
                            }

                            // Source overlay uses defaults directly, no prompts needed
                            const baseOptions: any = {
                                tallyId: selection.tallyId,
                                score: selection.score || 'total',
                                nuclide: selection.nuclide || 'total',
                                filterGraveyard: true
                            };

                            await this.openmcService.visualizeTallyAndSourceOnGeometry(geometryUri, statepointUri, baseOptions);
                        } else if (selection.action === 'heatmap') {
                            const tallyInfo = this.openmcService.getCurrentTallies().find((t) => t.id === selection.tallyId);
                            if (tallyInfo) {
                                let scoreIdx = 0;
                                let nuclideIdx = 0;
                                if (selection.score && tallyInfo.scores.includes(selection.score)) {
                                    scoreIdx = tallyInfo.scores.indexOf(selection.score);
                                }
                                if (selection.nuclide && tallyInfo.nuclides.includes(selection.nuclide)) {
                                    nuclideIdx = tallyInfo.nuclides.indexOf(selection.nuclide);
                                }
                                // Open widget immediately, then fetch data
                                const heatmapWidgetId = `${(await import('../plotting/openmc-heatmap-widget.js')).OpenMCHeatmapWidget.ID}:${selection.tallyId}:${selection.score || 'default'}`;
                                const heatmapWidget = await this.getOrCreateHeatmapWidget(heatmapWidgetId);
                                await this.openWidgetInMainArea(heatmapWidget, heatmapWidgetId);
                                const data = await this.openmcService.getHeatmapSlice(
                                    statepointUri,
                                    selection.tallyId,
                                    'xy',
                                    0,
                                    scoreIdx,
                                    nuclideIdx
                                );
                                heatmapWidget.setData(
                                    data,
                                    statepointUri,
                                    selection.tallyId,
                                    scoreIdx,
                                    nuclideIdx,
                                    selection.score || 'total',
                                    selection.nuclide || 'total',
                                    `Tally ${selection.tallyId} 2D Heatmap`
                                );
                            }
                        } else if (selection.action === 'spectrum') {
                            const tallyInfo = this.openmcService.getCurrentTallies().find((t) => t.id === selection.tallyId);
                            if (tallyInfo) {
                                let scoreIdx = 0;
                                let nuclideIdx = 0;
                                if (selection.score && tallyInfo.scores.includes(selection.score)) {
                                    scoreIdx = tallyInfo.scores.indexOf(selection.score);
                                }
                                if (selection.nuclide && tallyInfo.nuclides.includes(selection.nuclide)) {
                                    nuclideIdx = tallyInfo.nuclides.indexOf(selection.nuclide);
                                }
                                // Open widget immediately, then fetch data
                                const { OpenMCPlotWidget } = await import('../plotting/openmc-plot-widget.js');
                                const widgetId = `${OpenMCPlotWidget.ID}:${selection.tallyId}:spectrum`;
                                const plotWidget = await this.getOrCreatePlotWidget(widgetId);
                                await this.openWidgetInMainArea(plotWidget, widgetId);
                                const data = await this.openmcService.getEnergySpectrum(
                                    statepointUri,
                                    selection.tallyId,
                                    scoreIdx,
                                    nuclideIdx
                                );
                                (plotWidget as any).setData(data, 'spectrum', `Tally ${selection.tallyId} Energy Spectrum`);
                            }
                        } else if (selection.action === 'spatial') {
                            const tallyInfo = this.openmcService.getCurrentTallies().find((t) => t.id === selection.tallyId);
                            if (tallyInfo) {
                                let scoreIdx = 0;
                                let nuclideIdx = 0;
                                if (selection.score && tallyInfo.scores.includes(selection.score)) {
                                    scoreIdx = tallyInfo.scores.indexOf(selection.score);
                                }
                                if (selection.nuclide && tallyInfo.nuclides.includes(selection.nuclide)) {
                                    nuclideIdx = tallyInfo.nuclides.indexOf(selection.nuclide);
                                }
                                // Open widget immediately, then fetch data
                                const { OpenMCPlotWidget } = await import('../plotting/openmc-plot-widget.js');
                                const widgetId = `${OpenMCPlotWidget.ID}:${selection.tallyId}:spatial`;
                                const plotWidget = await this.getOrCreatePlotWidget(widgetId);
                                await this.openWidgetInMainArea(plotWidget, widgetId);
                                const data = await this.openmcService.getSpatialPlot(
                                    statepointUri,
                                    selection.tallyId,
                                    'z',
                                    scoreIdx,
                                    nuclideIdx
                                );
                                (plotWidget as any).setData(data, 'spatial', `Tally ${selection.tallyId} Spatial Plot (Z-axis)`);
                            }
                        }
                    },
                    onViewTallyTree: async () => {
                        // Fire event for external listeners
                        this._onViewTallyTree.fire();

                        // Also directly handle - get or create tally tree widget
                        const statepointUri = this.statepointUri;
                        if (!statepointUri) return;

                        // Load statepoint first (like tally-tree does)
                        await this.openmcService.loadStatepoint(statepointUri);
                        const info = this.openmcService.getCurrentStatepoint();
                        const tallies = this.openmcService.getCurrentTallies();
                        if (info && tallies.length > 0) {
                            const widget = await this.getOrCreateTallyTreeWidget();
                            widget.setStatepoint(statepointUri, info, tallies);
                            await this.openWidgetInRightArea(widget, 'openmc-tally-tree-widget');
                        }
                    },
                    onViewSource: async () => {
                        const statepointUri = this.statepointUri;
                        if (statepointUri) {
                            // Fire event for external listeners
                            this._onViewSource.fire();
                            await this.openmcService.visualizeStatepointSource(statepointUri);
                        }
                    }
                };

                await this.loadStatepoint(uri, handlers);
            }
        } catch (error) {
            console.error('[StatepointViewer] Error browsing for file:', error);
        }
    }

    protected async loadStatepoint(
        uri: URI,
        handlers?: {
            onTallySelected?: (selection: StatepointTallySelection) => void;
            onViewTallyTree?: () => void;
            onViewSource?: () => void;
        }
    ): Promise<void> {
        this.setLoading(true);

        if (handlers) {
            this.setEventHandlers(
                handlers.onTallySelected || (() => {}),
                handlers.onViewTallyTree || (() => {}),
                handlers.onViewSource || (() => {})
            );
        }

        try {
            await this.openmcService.loadStatepointFull(uri);
            const info = this.openmcService.getCurrentStatepointFull();
            const tallies = this.openmcService.getCurrentTallies();
            const kData = info?.runMode === 'eigenvalue' && info?.kCombined ? await this.openmcService.getKGenerationData(uri) : null;
            if (info) {
                this.setStatepoint(uri, info, tallies, kData);
            }
        } catch (error) {
            console.error('[StatepointViewer] Error loading statepoint:', error);
        } finally {
            this.setLoading(false);
        }
    }

    protected handleClose(): void {
        this.openmcService.clearStatepoint();
        this.clearStatepoint();
    }

    protected setActiveTab(tab: string): void {
        this.activeTab = tab;
        if (tab === 'ifp-kinetics' && !this.kineticsData && !this.kineticsLoading && !this.kineticsError) {
            this.loadKinetics();
        }
        this.update();
    }

    /** True when the loaded statepoint contains IFP tallies (β_eff / Λ_eff available). */
    protected hasKineticsTallies(): boolean {
        return hasIfpTallies(this.tallies);
    }

    /** Lazily fetch IFP kinetics parameters from the backend (`openmc.kinetics`). */
    protected async loadKinetics(): Promise<void> {
        const uri = this.statepointUri;
        if (!uri || this.kineticsLoading) {
            return;
        }
        this.kineticsLoading = true;
        this.kineticsError = null;
        this.update();
        const { data, error } = await this.openmcService.getKineticsParameters(uri);
        this.kineticsLoading = false;
        if (data) {
            this.kineticsData = data;
        } else {
            this.kineticsError = error || 'Failed to compute kinetics parameters';
        }
        this.update();
    }

    /** Export the loaded kinetics parameters as a CSV download. */
    protected exportKineticsCsv(): void {
        if (!this.kineticsData) {
            return;
        }
        const csv = kineticsToCsv(this.kineticsData);
        const blob = new Blob([csv], { type: 'text/csv' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = `${this.statepointUri?.path.base ?? 'statepoint'}.kinetics.csv`;
        anchor.click();
        URL.revokeObjectURL(url);
    }

    /** Command-backed actions for the loaded or empty statepoint surface. */
    private nukeAiActions(): NukeActionDescriptor[] {
        return availableNukeActionDescriptors(
            this.contextActions.getActions('visualizer.tally'),
            (commandId) => this.commandRegistry.getCommand(commandId) !== undefined
        );
    }

    /** Run the selected command; its own preflight explains missing state. */
    private executeNukeAiAction(action: NukeActionDescriptor): void {
        void this.commandRegistry.executeCommand(action.id);
    }

    protected render(): React.ReactNode {
        if (this.isLoading) {
            return (
                <div className="statepoint-viewer statepoint-viewer--empty">
                    <LoadingAnimations />
                    <SimpleLoadingSpinner message={this.loadingMessage} />
                </div>
            );
        }

        if (!this.statepointInfo) {
            return (
                <div className="statepoint-viewer statepoint-viewer--empty">
                    <NukeEmptyState
                        iconNode={<DomainStatepointIcon />}
                        title="No statepoint loaded"
                        message="Open a statepoint HDF5 file to inspect k-effective, tallies, and run performance."
                        hint="Statepoint files are written by OpenMC during and after a simulation run."
                    >
                        <div className="statepoint-empty-actions">
                            <button className="theia-button" onClick={() => this.handleBrowse()}>
                                <i className={codicon('folder-opened')}></i>
                                Browse Statepoint File
                            </button>
                            <NukeActionMenu
                                actions={this.nukeAiActions()}
                                onExecute={(action) => this.executeNukeAiAction(action)}
                                label="NukeAI actions"
                                iconClass="codicon-hubot"
                                showLabel={false}
                            />
                        </div>
                    </NukeEmptyState>
                </div>
            );
        }

        const fileName = this.statepointUri?.path.base || 'Unknown';
        const info = this.statepointInfo;

        return (
            <div className="statepoint-viewer">
                {/* Professional Header */}
                <div className="header">
                    <div className="header-main">
                        <div className="file-info">
                            <DomainStatepointIcon size={14} />
                            <div>
                                <div className="file-name">{fileName}</div>
                                <div className="file-path">{this.statepointUri?.path.toString()}</div>
                            </div>
                        </div>
                        <div className="header-actions">
                            <NukeActionMenu
                                className="statepoint-nuke-ai-actions"
                                actions={this.nukeAiActions()}
                                onExecute={(action) => this.executeNukeAiAction(action)}
                                label="NukeAI actions"
                                iconClass="codicon-hubot"
                                showLabel={false}
                            />
                            <span className={`run-mode run-mode-${info.runMode}`}>{info.runMode}</span>
                            <Tooltip content="Close" position="top">
                                <button className="close-btn" onClick={() => this.handleClose()}>
                                    <i className={codicon('close')}></i>
                                </button>
                            </Tooltip>
                        </div>
                    </div>

                    {/* Tab Navigation */}
                    <div className="tabs">
                        <button
                            className={`tab ${this.activeTab === 'overview' ? 'active' : ''}`}
                            onClick={() => this.setActiveTab('overview')}
                        >
                            <i className={codicon('dashboard')}></i>
                            Overview
                        </button>
                        <button
                            className={`tab ${this.activeTab === 'kinetics' ? 'active' : ''}`}
                            onClick={() => this.setActiveTab('kinetics')}
                        >
                            <i className={codicon('flame')}></i>
                            K-Effective
                        </button>
                        <button
                            className={`tab ${this.activeTab === 'entropy' ? 'active' : ''}`}
                            onClick={() => this.setActiveTab('entropy')}
                        >
                            <i className={codicon('pulse')}></i>
                            Entropy
                        </button>
                        {this.hasKineticsTallies() && (
                            <button
                                className={`tab ${this.activeTab === 'ifp-kinetics' ? 'active' : ''}`}
                                onClick={() => this.setActiveTab('ifp-kinetics')}
                            >
                                <i className={codicon('watch')}></i>
                                Kinetics (IFP)
                            </button>
                        )}
                        <button
                            className={`tab ${this.activeTab === 'tallies' ? 'active' : ''}`}
                            onClick={() => this.setActiveTab('tallies')}
                        >
                            <i className={codicon('graph')}></i>
                            Tallies ({this.tallies.length + this.derivedResults.length})
                        </button>
                        <button
                            className={`tab ${this.activeTab === 'performance' ? 'active' : ''}`}
                            onClick={() => this.setActiveTab('performance')}
                        >
                            <i className={codicon('pulse')}></i>
                            Performance
                        </button>
                    </div>
                </div>

                {/* Content Area */}
                <div className="content">
                    {this.activeTab === 'overview' && this.renderOverview()}
                    {this.activeTab === 'kinetics' && this.renderKinetics()}
                    {this.activeTab === 'entropy' && this.renderEntropy()}
                    {this.activeTab === 'ifp-kinetics' && this.hasKineticsTallies() && this.renderIfpKinetics()}
                    {this.activeTab === 'tallies' && this.renderTallies()}
                    {this.activeTab === 'performance' && this.renderPerformance()}
                </div>
            </div>
        );
    }

    private renderOverview(): React.ReactNode {
        const info = this.statepointInfo;
        if (!info) {
            return (
                <div className="tab-content">
                    <NukeEmptyState
                        iconNode={<DomainStatepointIcon />}
                        title="No statepoint loaded"
                        message="Open a statepoint file to view the simulation overview."
                        hint="k-effective, batch statistics, and run details appear here."
                    />
                </div>
            );
        }

        const activeBatches = info.nBatches - info.nInactive;
        const totalParticles = info.nParticles * activeBatches;

        return (
            <div className="tab-content">
                {/* Hero Section - k-effective highlight */}
                {info.kCombined && (
                    <div className="overview-hero">
                        <div className="hero-content">
                            <div className="hero-k">
                                <div className="hero-k-value">{info.kCombined[0].toFixed(5)}</div>
                                <div className="hero-k-uncertainty">± {info.kCombined[1].toFixed(5)}</div>
                            </div>
                            <div className="hero-label">Combined k-effective</div>
                            {this.kGenerationData && (
                                <div className="hero-stats">
                                    <div className="hero-stat">
                                        <span className="hero-stat-value">{this.kGenerationData.batches.length}</span>
                                        <span className="hero-stat-label">Generations</span>
                                    </div>
                                    <div className="hero-stat">
                                        <span className="hero-stat-value">
                                            {((info.kCombined[1] / info.kCombined[0]) * 100).toFixed(2)}%
                                        </span>
                                        <span className="hero-stat-label">Relative Error</span>
                                    </div>
                                </div>
                            )}
                        </div>
                        <div className="hero-actions">
                            <button className="hero-btn" onClick={() => this.setActiveTab('kinetics')}>
                                <i className={codicon('graph-line')}></i>
                                Convergence
                            </button>
                        </div>
                    </div>
                )}

                {/* Key Metrics - Modern Cards */}
                <div className="overview-metrics">
                    <div className="overview-metric-card">
                        <div className="overview-metric-header">
                            <div className="overview-metric-icon overview-metric-icon--batches">
                                <i className={codicon('layers')}></i>
                            </div>
                            <div className="overview-metric-badge">Batch Statistics</div>
                        </div>
                        <div className="overview-metric-body">
                            <div className="overview-metric-main-value">{info.nBatches}</div>
                            <div className="overview-metric-sub">total batches</div>
                        </div>
                        <div className="overview-metric-footer">
                            <div className="overview-metric-stat">
                                <span className="overview-metric-stat-label">Active</span>
                                <span className="overview-metric-stat-value">{activeBatches}</span>
                            </div>
                            <div className="overview-metric-stat">
                                <span className="overview-metric-stat-label">Inactive</span>
                                <span className="overview-metric-stat-value">{info.nInactive}</span>
                            </div>
                        </div>
                    </div>

                    <div className="overview-metric-card">
                        <div className="overview-metric-header">
                            <div className="overview-metric-icon overview-metric-icon--particles">
                                <i className={codicon('organization')}></i>
                            </div>
                            <div className="overview-metric-badge">Particle Statistics</div>
                        </div>
                        <div className="overview-metric-body">
                            <div className="overview-metric-main-value">{info.nParticles.toLocaleString()}</div>
                            <div className="overview-metric-sub">particles per batch</div>
                        </div>
                        <div className="overview-metric-footer">
                            <div className="overview-metric-stat">
                                <span className="overview-metric-stat-label">Total Simulated</span>
                                <span className="overview-metric-stat-value">{(totalParticles / 1e6).toFixed(2)}M</span>
                            </div>
                        </div>
                    </div>

                    <div className="overview-metric-card">
                        <div className="overview-metric-header">
                            <div className="overview-metric-icon overview-metric-icon--tallies">
                                <i className={codicon('graph')}></i>
                            </div>
                            <div className="overview-metric-badge">Tally Count</div>
                        </div>
                        <div className="overview-metric-body">
                            <div className="overview-metric-main-value">{this.tallies.length}</div>
                            <div className="overview-metric-sub">defined tallies</div>
                        </div>
                        <div className="overview-metric-footer">
                            <button className="overview-metric-link" onClick={() => this.fireViewTallyTree()}>
                                <i className={codicon('list-tree')}></i>
                                View Tally Tree
                            </button>
                        </div>
                    </div>

                    {info.hasSourceBank && (
                        <div className="overview-metric-card overview-metric-card--accent">
                            <div className="overview-metric-header">
                                <div className="overview-metric-icon overview-metric-icon--source">
                                    <i className={codicon('activate-breakpoints')}></i>
                                </div>
                                <div className="overview-metric-badge">Source Bank</div>
                            </div>
                            <div className="overview-metric-body">
                                <div className="overview-metric-main-value">{info.nSourceParticles.toLocaleString()}</div>
                                <div className="overview-metric-sub">source particles</div>
                            </div>
                            <div className="overview-metric-footer">
                                <button className="overview-metric-btn" onClick={() => this.fireViewSource()}>
                                    <i className={codicon('globe')}></i>
                                    Visualize 3D
                                </button>
                            </div>
                        </div>
                    )}
                </div>

                {/* Two Column Layout */}
                <div className="overview-grid">
                    {/* Simulation Configuration */}
                    <div className="overview-section">
                        <div className="overview-section-header">
                            <i className={codicon('settings')}></i>
                            <h3>Simulation Configuration</h3>
                        </div>
                        <div className="overview-config-grid">
                            <div className="config-item">
                                <div className="config-label">Run Mode</div>
                                <div className="config-value">
                                    <span className={`config-badge config-badge--${info.runMode.toLowerCase()}`}>{info.runMode}</span>
                                </div>
                            </div>
                            <div className="config-item">
                                <div className="config-label">Energy Mode</div>
                                <div className="config-value">{info.energyMode}</div>
                            </div>
                            <div className="config-item">
                                <div className="config-label">OpenMC Version</div>
                                <div className="config-value">{info.version || 'Unknown'}</div>
                            </div>
                            <div className="config-item">
                                <div className="config-label">Random Seed</div>
                                <div className="config-value config-value--mono">{info.seed}</div>
                            </div>
                            <div className="config-item">
                                <div className="config-label">Generations per Batch</div>
                                <div className="config-value">{info.generationsPerBatch}</div>
                            </div>
                            <div className="config-item">
                                <div className="config-label">Active Batches</div>
                                <div className="config-value">{info.nRealizations}</div>
                            </div>
                        </div>
                    </div>

                    {/* k-Estimators */}
                    {(info.kColAbs != null || info.kColTra != null || info.kAbsTra != null) && (
                        <div className="overview-section">
                            <div className="overview-section-header">
                                <i className={codicon('math-formula')}></i>
                                <h3>k-Estimators</h3>
                            </div>
                            <div className="overview-estimators">
                                {info.kColAbs != null && (
                                    <div className="overview-estimator-item">
                                        <span className="overview-estimator-name">Collision/Absorption</span>
                                        <span className="overview-estimator-value">{info.kColAbs.toFixed(5)}</span>
                                    </div>
                                )}
                                {info.kColTra != null && (
                                    <div className="overview-estimator-item">
                                        <span className="overview-estimator-name">Collision/Transport</span>
                                        <span className="overview-estimator-value">{info.kColTra.toFixed(5)}</span>
                                    </div>
                                )}
                                {info.kAbsTra != null && (
                                    <div className="overview-estimator-item">
                                        <span className="overview-estimator-name">Absorption/Transport</span>
                                        <span className="overview-estimator-value">{info.kAbsTra.toFixed(5)}</span>
                                    </div>
                                )}
                            </div>
                        </div>
                    )}
                </div>
            </div>
        );
    }

    private renderEntropy(): React.ReactNode {
        const info = this.statepointInfo!;
        return (
            <EntropyConvergence
                source={{
                    entropy: info.entropy,
                    cmfdEntropy: info.cmfdEntropy,
                    cmfdEntropyStartBatch: info.cmfdEntropyStartBatch,
                    nInactive: info.nInactive,
                    nBatches: info.nBatches
                }}
                onOpenSettings={
                    this.commandRegistry.getCommand('openmc.openSimulationDashboard') ? () => this.openSimulationDashboard() : undefined
                }
            />
        );
    }

    private async openSimulationDashboard(): Promise<void> {
        try {
            await this.commandRegistry.executeCommand('openmc.openSimulationDashboard');
        } catch (error) {
            console.error('[StatepointViewer] Could not open the Simulation Dashboard:', error);
        }
    }

    private renderKinetics(): React.ReactNode {
        const info = this.statepointInfo!;

        return (
            <div className="tab-content">
                {info.kCombined ? (
                    <>
                        {/* Hero Display */}
                        <div className="kinetics-hero">
                            <div className="kinetics-hero-content">
                                <div className="kinetics-k">
                                    <div className="kinetics-k-value">{info.kCombined[0].toFixed(5)}</div>
                                    <div className="kinetics-k-uncertainty">± {info.kCombined[1].toFixed(5)}</div>
                                </div>
                                <div className="kinetics-k-label">Combined k-effective</div>
                                {this.kGenerationData && (
                                    <div className="kinetics-stats">
                                        <div className="kinetics-stat">
                                            <span className="kinetics-stat-value">{this.kGenerationData.batches.length}</span>
                                            <span className="kinetics-stat-label">Generations</span>
                                        </div>
                                        <div className="kinetics-stat">
                                            <span className="kinetics-stat-value">
                                                {((info.kCombined[1] / info.kCombined[0]) * 100).toFixed(2)}%
                                            </span>
                                            <span className="kinetics-stat-label">Rel. Error</span>
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* Convergence Plot */}
                        {this.kGenerationData && (
                            <div className="kinetics-section">
                                <div className="kinetics-section-header">
                                    <i className={codicon('trending-up')}></i>
                                    <h3>Convergence History</h3>
                                </div>
                                <div className="kinetics-plot">
                                    <KGenerationPlot data={this.kGenerationData} />
                                </div>
                            </div>
                        )}

                        {/* k-Estimators */}
                        {(info.kColAbs != null || info.kColTra != null || info.kAbsTra != null) && (
                            <div className="kinetics-section">
                                <div className="kinetics-section-header">
                                    <i className={codicon('math-formula')}></i>
                                    <h3>k-Estimators</h3>
                                </div>
                                <div className="kinetics-estimators-grid">
                                    {info.kCombined && (
                                        <div className="kinetics-estimator-row">
                                            <span className="kinetics-estimator-label">k-combined</span>
                                            <span className="kinetics-estimator-value">{info.kCombined[0].toFixed(5)}</span>
                                        </div>
                                    )}
                                    {info.kColAbs && (
                                        <div className="kinetics-estimator-row">
                                            <span className="kinetics-estimator-label">Collision/Absorption</span>
                                            <span className="kinetics-estimator-value">{info.kColAbs.toFixed(5)}</span>
                                        </div>
                                    )}
                                    {info.kColTra && (
                                        <div className="kinetics-estimator-row">
                                            <span className="kinetics-estimator-label">Collision/Transport</span>
                                            <span className="kinetics-estimator-value">{info.kColTra.toFixed(5)}</span>
                                        </div>
                                    )}
                                    {info.kAbsTra && (
                                        <div className="kinetics-estimator-row">
                                            <span className="kinetics-estimator-label">Absorption/Transport</span>
                                            <span className="kinetics-estimator-value">{info.kAbsTra.toFixed(5)}</span>
                                        </div>
                                    )}
                                </div>
                            </div>
                        )}
                    </>
                ) : (
                    <div className="kinetics-empty">
                        <i className={codicon('info')}></i>
                        <p>No k-effective data available for this simulation.</p>
                    </div>
                )}
            </div>
        );
    }

    private renderIfpKinetics(): React.ReactNode {
        if (this.kineticsLoading) {
            return (
                <div className="tab-content">
                    <div className="kinetics-empty">
                        <SimpleLoadingSpinner message="Computing kinetics parameters…" />
                    </div>
                </div>
            );
        }

        if (this.kineticsError) {
            const noIfpData = this.kineticsError.includes('No IFP tallies');
            return (
                <div className="tab-content">
                    <div className="kinetics-empty">
                        <i className={codicon(noIfpData ? 'info' : 'error')}></i>
                        <p>{noIfpData ? 'No kinetics data in this statepoint (no IFP tallies found).' : this.kineticsError}</p>
                        {!noIfpData && (
                            <button className="theia-button secondary" onClick={() => this.loadKinetics()}>
                                Retry
                            </button>
                        )}
                    </div>
                </div>
            );
        }

        const data = this.kineticsData;
        if (!data || (!data.betaEffective && !data.generationTime)) {
            return (
                <div className="tab-content">
                    <div className="kinetics-empty">
                        <i className={codicon('info')}></i>
                        <p>No kinetics data in this statepoint.</p>
                    </div>
                </div>
            );
        }

        return (
            <div className="tab-content">
                {/* β_eff Hero */}
                {data.betaEffective && (
                    <div className="kinetics-hero">
                        <div className="kinetics-hero-content">
                            <div className="kinetics-k">
                                <div className="kinetics-k-value">{formatValue(data.betaEffective.mean)}</div>
                                <div className="kinetics-k-uncertainty">± {formatValue(data.betaEffective.stdDev, 2)}</div>
                            </div>
                            <div className="kinetics-k-label">Effective delayed neutron fraction β_eff</div>
                            <div className="kinetics-stats">
                                {data.generationTime && (
                                    <div className="kinetics-stat">
                                        <span className="kinetics-stat-value">{formatValue(data.generationTime.mean)} s</span>
                                        <span className="kinetics-stat-label">Λ_eff</span>
                                    </div>
                                )}
                                <div className="kinetics-stat">
                                    <span className="kinetics-stat-value">{data.method}</span>
                                    <span className="kinetics-stat-label">Computed via</span>
                                </div>
                            </div>
                        </div>
                    </div>
                )}

                {/* Parameters table */}
                <div className="kinetics-section">
                    <div className="kinetics-section-header">
                        <i className={codicon('table')}></i>
                        <h3>Kinetics Parameters</h3>
                        <button className="theia-button secondary kinetics-export-btn" onClick={() => this.exportKineticsCsv()}>
                            <i className={codicon('export')}></i>
                            Export CSV
                        </button>
                    </div>
                    <div className="kinetics-estimators-grid">
                        {data.betaEffective && (
                            <div className="kinetics-estimator-row">
                                <span className="kinetics-estimator-label">β_eff (total)</span>
                                <span className="kinetics-estimator-value">{formatUncertainty(data.betaEffective)}</span>
                            </div>
                        )}
                        {data.generationTime && (
                            <div className="kinetics-estimator-row">
                                <span className="kinetics-estimator-label">Λ_eff (generation time)</span>
                                <span className="kinetics-estimator-value">{formatUncertainty(data.generationTime)} s</span>
                            </div>
                        )}
                        {data.keff && (
                            <div className="kinetics-estimator-row">
                                <span className="kinetics-estimator-label">k_eff (reference)</span>
                                <span className="kinetics-estimator-value">{formatUncertainty(data.keff)}</span>
                            </div>
                        )}
                    </div>
                </div>

                {/* Per-group β_eff */}
                {data.betaEffectiveGroups && data.betaEffectiveGroups.length > 1 && (
                    <div className="kinetics-section">
                        <div className="kinetics-section-header">
                            <i className={codicon('list-ordered')}></i>
                            <h3>β_eff per Delayed Group</h3>
                        </div>
                        <div className="kinetics-estimators-grid">
                            {data.betaEffectiveGroups.map((group, index) => (
                                <div className="kinetics-estimator-row" key={index}>
                                    <span className="kinetics-estimator-label">Group {index + 1}</span>
                                    <span className="kinetics-estimator-value">{formatUncertainty(group)}</span>
                                </div>
                            ))}
                        </div>
                    </div>
                )}
            </div>
        );
    }

    private renderTallies(): React.ReactNode {
        return (
            <div className="tab-content">
                {this.renderDerivedSection()}
                <div className="tallies-header">
                    <div className="tallies-header-content">
                        <i className={codicon('graph')}></i>
                        <h3>User Tallies</h3>
                        <span className="tallies-count">{this.tallies.length}</span>
                    </div>
                    <Tooltip content="View tally tree structure" position="top">
                        <button className="tallies-action-btn" onClick={() => this.fireViewTallyTree()}>
                            <i className={codicon('list-tree')}></i>
                            View Tally Tree
                        </button>
                    </Tooltip>
                </div>

                <div className="tallies-grid">{this.tallies.map((tally) => this.renderTallyCard(tally))}</div>
            </div>
        );
    }

    private renderDerivedSection(): React.ReactNode {
        if (!this.derivedLoading && this.derivedDefinitions.length === 0 && !this.derivedError) {
            return null;
        }
        return (
            <section className="derived-results-section" aria-label="Derived tallies">
                <div className="tallies-header derived-results-header">
                    <div className="tallies-header-content">
                        <i className={codicon('symbol-operator')}></i>
                        <h3>Derived Tallies</h3>
                        <span className="tallies-count">{this.derivedResults.length + this.derivedErrors.length}</span>
                        <span className="derived-results-badge">POST-PROCESSING</span>
                    </div>
                    {this.derivedProjectPath && (
                        <Tooltip content={`Definitions loaded from ${this.derivedProjectPath}`} position="top">
                            <span className="derived-project-hint">{this.derivedProjectPath.split(/[\\/]/).pop()}</span>
                        </Tooltip>
                    )}
                </div>
                <p className="derived-independence-caveat">
                    <i className={codicon('info')}></i>
                    Uncertainty assumes independent tallies. Correlated tallies can under-predict the true uncertainty.
                </p>

                {this.derivedLoading && (
                    <div className="derived-results-loading">
                        <SimpleLoadingSpinner message="Evaluating derived tallies…" />
                    </div>
                )}
                {this.derivedError && (
                    <div className="derived-results-error" role="alert">
                        <i className={codicon('error')}></i>
                        <span>{this.derivedError}</span>
                    </div>
                )}
                {this.derivedErrors.length > 0 && (
                    <ul className="derived-results-errors">
                        {this.derivedErrors.map((entry) => (
                            <li key={`${entry.id ?? entry.name}`} className="derived-results-error">
                                <i className={codicon('error')}></i>
                                <span>
                                    <strong>{entry.name ?? `Derived ${entry.id ?? ''}`}:</strong> {entry.error}
                                </span>
                            </li>
                        ))}
                    </ul>
                )}
                {!this.derivedLoading && !this.derivedError && this.derivedResults.length === 0 && this.derivedErrors.length === 0 && (
                    <p className="derived-results-empty">No derived results were returned for this statepoint.</p>
                )}
                <div className="derived-results-grid">{this.derivedResults.map((result) => this.renderDerivedCard(result))}</div>
            </section>
        );
    }

    private renderDerivedCard(result: OpenMCDerivedTallyResult): React.ReactNode {
        const aggregate = aggregateDerivedResult(result);
        const rows = derivedBinRows(result);
        const showBins = this.expandedDerivedBins.has(result.id);
        const showPlot = this.expandedDerivedPlots.has(result.id);
        const comparison = this.derivedComparisons.get(result.id);
        const comparing = this.derivedComparisonLoading.has(result.id);
        const chart = buildDerivedChart(result);
        return (
            <div
                key={`derived-${result.id}`}
                className="tally-card derived-card-result"
                data-derived-tally-id={result.id}
                style={{ borderLeftColor: result.color || 'var(--theia-focusBorder)' }}
            >
                <div className="tally-card-header">
                    <div className="tally-card-id">
                        <span className="derived-result-badge">DERIVED</span>
                        <span className="derived-result-name">{result.name}</span>
                    </div>
                    <div className="tally-card-badges">
                        {result.filters.map((axis) => (
                            <span key={axis.type} className="tally-card-badge derived-filter-badge">
                                {axis.type}
                            </span>
                        ))}
                        {result.unit && <span className="tally-card-badge derived-unit-badge">{result.unit}</span>}
                    </div>
                </div>

                <code className="derived-result-formula">{result.formula}</code>
                {result.description && <p className="derived-result-description">{result.description}</p>}

                <div className="derived-result-metrics">
                    <div className="derived-result-metric">
                        <span className="derived-result-metric-value">{formatValue(aggregate.value)}</span>
                        <span className="derived-result-metric-label">{aggregate.bins === 1 ? 'Mean' : 'Sum of bins'}</span>
                    </div>
                    <div className="derived-result-metric">
                        <span className="derived-result-metric-value">± {formatValue(aggregate.stdDev)}</span>
                        <span className="derived-result-metric-label">Std. dev.</span>
                    </div>
                    <div className="derived-result-metric">
                        <span className="derived-result-metric-value">{result.totalBins}</span>
                        <span className="derived-result-metric-label">{result.totalBins === 1 ? 'Bin' : 'Bins'}</span>
                    </div>
                    <div className="derived-result-metric">
                        <span className="derived-result-metric-value">
                            {result.nuclides.length === 1 ? result.nuclides[0] : `${result.nuclides.length}`}
                        </span>
                        <span className="derived-result-metric-label">{result.nuclides.length === 1 ? 'Nuclide' : 'Nuclides'}</span>
                    </div>
                </div>

                {result.warnings && result.warnings.length > 0 && (
                    <ul className="derived-result-warnings">
                        {result.warnings.map((warning) => (
                            <li key={warning}>
                                <i className={codicon('warning')}></i> {warning}
                            </li>
                        ))}
                    </ul>
                )}

                <div className="tally-card-actions derived-result-actions">
                    <Tooltip content="Plot mean with standard-deviation error bars" position="top">
                        <button
                            className={`tally-card-btn ${showPlot ? 'tally-card-btn--primary' : ''}`}
                            aria-label={`Plot ${result.name}`}
                            onClick={() => {
                                if (showPlot) {
                                    this.expandedDerivedPlots.delete(result.id);
                                } else {
                                    this.expandedDerivedPlots.add(result.id);
                                }
                                this.update();
                            }}
                        >
                            <i className={codicon('graph-line')}></i>
                            Plot
                        </button>
                    </Tooltip>
                    <Tooltip content="Show the per-filter-bin table" position="top">
                        <button
                            className={`tally-card-btn ${showBins ? 'tally-card-btn--primary' : ''}`}
                            aria-label={`Show bins for ${result.name}`}
                            onClick={() => {
                                if (showBins) {
                                    this.expandedDerivedBins.delete(result.id);
                                } else {
                                    this.expandedDerivedBins.add(result.id);
                                }
                                this.update();
                            }}
                        >
                            <i className={codicon('table')}></i>
                            Bins
                        </button>
                    </Tooltip>
                    <Tooltip content="Evaluate this derived tally in every sibling statepoint" position="top">
                        <button
                            className="tally-card-btn tally-card-btn--series"
                            aria-label={`Compare ${result.name} across statepoints`}
                            onClick={() => void this.compareDerivedTally(result)}
                            disabled={comparing}
                        >
                            <i className={codicon('graph')}></i>
                            Compare
                        </button>
                    </Tooltip>
                    <Tooltip content="Export this derived tally as CSV" position="top">
                        <button
                            className="tally-card-btn"
                            aria-label={`Export ${result.name} as CSV`}
                            onClick={() => this.exportDerivedCsv(result)}
                        >
                            <i className={codicon('export')}></i>
                            CSV
                        </button>
                    </Tooltip>
                </div>

                {showPlot && (
                    <div className="derived-result-chart">
                        <PlotlyComponent
                            data={[
                                {
                                    x: chart.x,
                                    y: chart.y,
                                    type: 'bar',
                                    marker: { color: result.color || '#4a9eff' },
                                    error_y: { type: 'data', array: chart.errorY, visible: true },
                                    hovertemplate: '%{x}<br>%{y:.6g} ± %{error_y.array:.3g}<extra></extra>'
                                }
                            ]}
                            layout={{
                                xaxis: { title: { text: chart.xTitle } },
                                yaxis: { title: { text: chart.yTitle } },
                                margin: { t: 20, r: 20, b: 50, l: 60 },
                                showlegend: false
                            }}
                            config={{ displayModeBar: false }}
                            style={{ width: '100%', height: '280px' }}
                        />
                    </div>
                )}

                {showBins && (
                    <div className="derived-result-bins">
                        <table>
                            <thead>
                                <tr>
                                    <th>Bin</th>
                                    {result.filters.map((axis) => (
                                        <th key={axis.type}>{axis.type}</th>
                                    ))}
                                    <th>Nuclide</th>
                                    <th>Mean</th>
                                    <th>Std. dev.</th>
                                </tr>
                            </thead>
                            <tbody>
                                {rows.slice(0, 200).map((row) => (
                                    <tr key={row.index}>
                                        <td>{row.index + 1}</td>
                                        {row.filterLabels.map((label, index) => (
                                            <td key={`${row.index}-${index}`}>{label}</td>
                                        ))}
                                        <td>{row.nuclide}</td>
                                        <td>{formatValue(row.mean)}</td>
                                        <td>{formatValue(row.stdDev)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                        {rows.length > 200 && (
                            <p className="derived-bins-limit">
                                Showing the first 200 of {rows.length} bins — export the CSV for the full table.
                            </p>
                        )}
                    </div>
                )}

                {comparing && (
                    <div className="derived-comparison-loading">
                        <SimpleLoadingSpinner message="Comparing sibling statepoints…" />
                    </div>
                )}
                {comparison && comparison.length > 0 && (
                    <div className="derived-comparison">
                        <div className="derived-comparison-header">
                            <i className={codicon('graph')}></i>
                            <span>Across statepoints</span>
                        </div>
                        <PlotlyComponent
                            data={[
                                {
                                    x: comparison.map((entry) => entry.label),
                                    y: comparison.map((entry) => entry.value),
                                    type: 'bar',
                                    marker: { color: result.color || '#4a9eff' },
                                    error_y: {
                                        type: 'data',
                                        array: comparison.map((entry) => entry.stdDev),
                                        visible: true
                                    },
                                    hovertemplate: '%{x}<br>%{y:.6g}<extra></extra>'
                                }
                            ]}
                            layout={{
                                xaxis: { title: { text: 'Statepoint' } },
                                yaxis: { title: { text: result.unit ? `${result.name} [${result.unit}]` : result.name } },
                                margin: { t: 20, r: 20, b: 60, l: 60 },
                                showlegend: false
                            }}
                            config={{ displayModeBar: false }}
                            style={{ width: '100%', height: '260px' }}
                        />
                        {comparison.some((entry) => entry.error) && (
                            <ul className="derived-comparison-errors">
                                {comparison
                                    .filter((entry) => entry.error)
                                    .map((entry) => (
                                        <li key={entry.label}>
                                            <i className={codicon('warning')}></i> {entry.label}: {entry.error}
                                        </li>
                                    ))}
                            </ul>
                        )}
                    </div>
                )}
            </div>
        );
    }

    private exportDerivedCsv(result: OpenMCDerivedTallyResult): void {
        const csv = derivedTallyToCsv(result);
        const blob = new Blob([csv], { type: 'text/csv' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        const safeName = result.name.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || `derived-${result.id}`;
        anchor.href = url;
        anchor.download = `${safeName}.csv`;
        anchor.click();
        URL.revokeObjectURL(url);
    }

    private async compareDerivedTally(result: OpenMCDerivedTallyResult): Promise<void> {
        const uri = this.statepointUri;
        if (!uri || this.derivedComparisonLoading.has(result.id)) {
            return;
        }
        this.derivedComparisonLoading.add(result.id);
        this.update();
        try {
            const directory = await this.fileService.resolve(uri.parent);
            const siblings = (directory.children ?? [])
                .filter((child) => child.isFile && /^statepoint.*\.h5$|^openmc_simulation_n\d+\.h5$/i.test(child.name))
                .map((child) => ({ name: child.name, path: child.resource.path.toString() }));
            const files = seriesCandidatePaths(uri.path.toString(), siblings);
            const entries: Array<{ label: string; value: number; stdDev: number; error?: string }> = [];
            for (const path of files) {
                const fileUri = new URI(path);
                const { data, error } = await this.openmcService.getDerivedTallies(fileUri, this.derivedDefinitions);
                if (error) {
                    entries.push({ label: fileUri.path.base, value: 0, stdDev: 0, error });
                    continue;
                }
                const match =
                    data?.derivedTallies.find((candidate) => candidate.id === result.id) ??
                    data?.derivedTallies.find((candidate) => candidate.name === result.name);
                const evaluationError = data?.errors.find((candidate) => candidate.id === result.id || candidate.name === result.name);
                if (!match) {
                    entries.push({
                        label: fileUri.path.base,
                        value: 0,
                        stdDev: 0,
                        error: evaluationError?.error ?? 'Derived tally missing from this statepoint.'
                    });
                    continue;
                }
                const aggregate = aggregateDerivedResult(match);
                entries.push({ label: fileUri.path.base, value: aggregate.value, stdDev: aggregate.stdDev });
            }
            this.derivedComparisons.set(result.id, entries);
        } catch (error) {
            this.derivedComparisons.set(result.id, [
                { label: 'comparison', value: 0, stdDev: 0, error: error instanceof Error ? error.message : String(error) }
            ]);
        } finally {
            this.derivedComparisonLoading.delete(result.id);
            this.update();
        }
    }

    private renderTallyCard(tally: OpenMCTallyInfo): React.ReactNode {
        const meshFilter = tally.filters.find((f) => f.type === 'mesh');
        const energyFilter = tally.filters.find((f) => f.type === 'energy');
        const cellFilter = tally.filters.find((f) => f.type === 'cell');

        return (
            <div key={tally.id} className="tally-card">
                <div className="tally-card-header">
                    <div className="tally-card-id">Tally {tally.id}</div>
                    <div className="tally-card-badges">
                        {meshFilter && <span className="tally-card-badge tally-card-badge--mesh">Mesh</span>}
                        {cellFilter && <span className="tally-card-badge tally-card-badge--cell">Cell</span>}
                        {energyFilter && <span className="tally-card-badge tally-card-badge--energy">Energy</span>}
                    </div>
                </div>

                <div className="tally-card-name">{tally.name}</div>

                <div className="tally-card-details">
                    <div className="tally-card-row">
                        <span className="tally-card-label">Scores</span>
                        <span className="tally-card-value">{tally.scores.join(', ')}</span>
                    </div>
                    <div className="tally-card-row">
                        <span className="tally-card-label">Nuclides</span>
                        <span className="tally-card-value">
                            {tally.nuclides.length > 3
                                ? `${tally.nuclides.slice(0, 3).join(', ')} +${tally.nuclides.length - 3}`
                                : tally.nuclides.join(', ')}
                        </span>
                    </div>
                    {meshFilter?.meshDimensions && (
                        <div className="tally-card-row">
                            <span className="tally-card-label">Mesh</span>
                            <span className="tally-card-value">{meshFilter.meshDimensions.join(' × ')}</span>
                        </div>
                    )}
                </div>

                <div className="tally-card-actions">
                    {tally.hasMesh && (
                        <>
                            <Tooltip content="View tally in 3D visualization" position="top">
                                <button
                                    className="tally-card-btn tally-card-btn--primary"
                                    onClick={() =>
                                        this.fireTallySelected({
                                            tallyId: tally.id,
                                            action: 'view-3d',
                                            score: tally.scores[0]
                                        })
                                    }
                                >
                                    <i className={codicon('globe')}></i>
                                    3D
                                </button>
                            </Tooltip>
                            <Tooltip content="Overlay tally on geometry" position="top">
                                <button
                                    className="tally-card-btn"
                                    onClick={() =>
                                        this.fireTallySelected({
                                            tallyId: tally.id,
                                            action: 'overlay-geometry',
                                            score: tally.scores[0]
                                        })
                                    }
                                >
                                    <i className={codicon('layers')}></i>
                                </button>
                            </Tooltip>
                            {this.statepointInfo?.hasSourceBank && (
                                <Tooltip content="Overlay tally on geometry with source particles" position="top">
                                    <button
                                        className="tally-card-btn tally-card-btn--accent"
                                        onClick={() =>
                                            this.fireTallySelected({
                                                tallyId: tally.id,
                                                action: 'overlay-source',
                                                score: tally.scores[0]
                                            })
                                        }
                                    >
                                        <i className={codicon('activate-breakpoints')}></i>
                                    </button>
                                </Tooltip>
                            )}
                            <Tooltip content="View tally as 2D heatmap" position="top">
                                <button
                                    className="tally-card-btn"
                                    onClick={() =>
                                        this.fireTallySelected({
                                            tallyId: tally.id,
                                            action: 'heatmap',
                                            score: tally.scores[0]
                                        })
                                    }
                                >
                                    <i className={codicon('table')}></i>
                                </button>
                            </Tooltip>
                            <Tooltip content="View spatial distribution" position="top">
                                <button
                                    className="tally-card-btn"
                                    onClick={() =>
                                        this.fireTallySelected({
                                            tallyId: tally.id,
                                            action: 'spatial',
                                            score: tally.scores[0]
                                        })
                                    }
                                >
                                    <i className={codicon('map')}></i>
                                </button>
                            </Tooltip>
                        </>
                    )}
                    {energyFilter && (
                        <Tooltip content="View energy spectrum" position="top">
                            <button
                                className="tally-card-btn"
                                onClick={() =>
                                    this.fireTallySelected({
                                        tallyId: tally.id,
                                        action: 'spectrum',
                                        score: tally.scores[0]
                                    })
                                }
                            >
                                <i className={codicon('graph-line')}></i>
                            </button>
                        </Tooltip>
                    )}
                    <Tooltip content="Plot this score across statepoints" position="top">
                        <button
                            className="tally-card-btn tally-card-btn--series"
                            onClick={() =>
                                this.fireTallySelected({
                                    tallyId: tally.id,
                                    action: 'series',
                                    score: tally.scores[0]
                                })
                            }
                        >
                            <i className={codicon('graph-line')}></i>
                        </button>
                    </Tooltip>
                </div>
            </div>
        );
    }

    private renderPerformance(): React.ReactNode {
        const info = this.statepointInfo!;
        const runtime = info.runtime;

        if (!runtime || Object.keys(runtime).length === 0) {
            return (
                <div className="tab-content">
                    <div className="performance-empty">
                        <i className={codicon('info')}></i>
                        <p>No runtime data available.</p>
                    </div>
                </div>
            );
        }

        const runtimeData = [
            { name: 'Initialization', value: runtime.initialization || 0 },
            { name: 'Reading XS', value: runtime.readingCrossSections || 0 },
            { name: 'Inactive Batches', value: runtime.inactiveBatches || 0 },
            { name: 'Active Batches', value: runtime.activeBatches || 0 },
            { name: 'Simulation', value: runtime.simulation || 0 },
            { name: 'Transport', value: runtime.transport || 0 },
            { name: 'Fission Bank Sync', value: runtime.synchronizingFissionBank || 0 },
            { name: 'Source Sampling', value: runtime.samplingSourceSites || 0 },
            { name: 'Tally Accumulation', value: runtime.accumulatingTallies || 0 },
            { name: 'Statepoint Write', value: runtime.writingStatepoints || 0 }
        ].filter((item) => item.value > 0);

        let total = runtime.total;
        if (!total || total === 0) {
            total = runtimeData.length > 0 ? runtimeData.reduce((sum, item) => sum + item.value, 0) : 0;
        }

        if (runtimeData.length === 0 && total && total > 0) {
            runtimeData.push({ name: 'Total Runtime', value: total });
        }

        return (
            <div className="tab-content">
                {/* Total Runtime Hero */}
                <div className="performance-hero">
                    <div className="performance-hero-content">
                        <i className={codicon('clock')}></i>
                        <div className="performance-hero-main">
                            <div className="performance-hero-value">{this.formatTime(total)}</div>
                            <div className="performance-hero-label">Total Runtime</div>
                        </div>
                    </div>
                </div>

                {/* Runtime Breakdown */}
                <div className="performance-section">
                    <div className="performance-section-header">
                        <i className={codicon('chart-bar')}></i>
                        <h3>Runtime Breakdown</h3>
                    </div>
                    <div className="performance-plot">
                        <RuntimePlot data={runtimeData} />
                    </div>
                </div>

                {/* Quick Stats */}
                <div className="performance-stats">
                    <div className="performance-stat-card">
                        <i className={codicon('zap')}></i>
                        <div className="performance-stat-value">{runtimeData.length}</div>
                        <div className="performance-stat-label">Operations</div>
                    </div>
                    <div className="performance-stat-card">
                        <i className={codicon('clock')}></i>
                        <div className="performance-stat-value">{this.formatTime(total / 60)}</div>
                        <div className="performance-stat-label">Avg/Minute</div>
                    </div>
                </div>
            </div>
        );
    }

    private formatTime(seconds: number): string {
        if (seconds < 60) {
            return `${seconds.toFixed(1)}s`;
        } else if (seconds < 3600) {
            return `${(seconds / 60).toFixed(1)}m`;
        } else {
            return `${(seconds / 3600).toFixed(2)}h`;
        }
    }

    protected onActivateRequest(msg: Message): void {
        super.onActivateRequest(msg);
        this.node.focus();
    }
}

// Plotly Components

interface KGenerationPlotProps {
    data: OpenMCKGenerationData;
}

const KGenerationPlot: React.FC<KGenerationPlotProps> = ({ data }) => {
    const traces: Partial<Plotly.Data>[] = [
        {
            x: data.batches,
            y: data.kValues,
            mode: 'lines',
            name: 'k per batch',
            line: { color: '#f37524', width: 2 },
            hovertemplate: 'Batch: %{x}<br>k: %{y:.5f}<extra></extra>'
        },
        {
            x: data.batches,
            y: data.cumulativeMean,
            mode: 'lines',
            name: 'Cumulative mean',
            line: { color: '#4a9eff', width: 2, dash: 'dash' },
            hovertemplate: 'Batch: %{x}<br>Mean: %{y:.5f}<extra></extra>'
        },
        {
            x: [...data.batches, ...data.batches.slice().reverse()],
            y: [...data.upperBound, ...data.lowerBound.slice().reverse()],
            fill: 'toself',
            fillcolor: 'rgba(243, 117, 36, 0.15)',
            line: { color: 'transparent' },
            name: '±2σ',
            hoverinfo: 'skip',
            showlegend: true
        }
    ];

    const layout: Partial<Plotly.Layout> = {
        xaxis: { title: { text: 'Batch' } },
        yaxis: { title: { text: 'k-effective' } },
        hovermode: 'x unified'
    };

    const config: Partial<Plotly.Config> = {
        modeBarButtonsToRemove: ['lasso2d', 'select2d']
    };

    return <PlotlyComponent data={traces} layout={layout} config={config} style={{ width: '100%', height: '400px' }} />;
};

interface RuntimePlotProps {
    data: { name: string; value: number }[];
}

const RuntimePlot: React.FC<RuntimePlotProps> = ({ data }) => {
    const sortedData = [...data].sort((a, b) => b.value - a.value);

    const traces: Partial<Plotly.Data>[] = [
        {
            x: sortedData.map((d) => d.name),
            y: sortedData.map((d) => d.value),
            type: 'bar',
            marker: {
                color: sortedData.map((_, i) => {
                    const colors = ['#f37524', '#4a9eff', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899', '#06b6d4', '#84cc16'];
                    return colors[i % colors.length];
                })
            },
            text: sortedData.map((d) => {
                if (d.value < 60) return `${d.value.toFixed(1)}s`;
                if (d.value < 3600) return `${(d.value / 60).toFixed(1)}m`;
                return `${(d.value / 3600).toFixed(2)}h`;
            }),
            textposition: 'outside',
            hovertemplate: '%{x}: %{y:.2f}s<extra></extra>'
        }
    ];

    const barHeight = Math.max(350, sortedData.length * 40);

    const layout: Partial<Plotly.Layout> = {
        xaxis: {
            type: 'category',
            tickangle: -45
        },
        yaxis: {
            title: { text: 'Time (seconds)' },
            rangemode: 'tozero'
        },
        showlegend: false,
        margin: { t: 20, r: 20, b: Math.max(100, sortedData.length * 15), l: 60 }
    };

    const config: Partial<Plotly.Config> = {
        displayModeBar: false
    };

    return <PlotlyComponent data={traces} layout={layout} config={config} style={{ width: '100%', height: `${barHeight}px` }} />;
};
