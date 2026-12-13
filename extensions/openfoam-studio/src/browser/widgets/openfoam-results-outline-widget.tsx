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
 * Dockable Results outline widget.
 *
 * It loads the active project's saved attempts and field inventories, maps the
 * project's named samples and saved comparison into the outline, and hands
 * exact write/field selections to the shared Visualizer. Selection never
 * changes region visibility; the outline's eye control owns that separately.
 *
 * @module openfoam-studio/browser/widgets
 */

import * as React from '@theia/core/shared/react';
import { injectable, inject, postConstruct } from '@theia/core/shared/inversify';
import { ApplicationShell } from '@theia/core/lib/browser/shell/application-shell';
import { WidgetManager } from '@theia/core/lib/browser/widget-manager';
import { ReactWidget } from '@theia/core/lib/browser/widgets/react-widget';
import { Message } from '@theia/core/lib/browser/widgets/widget';
import { FileUri } from '@theia/core/lib/common/file-uri';
import { Command, CommandContribution, CommandRegistry } from '@theia/core/lib/common';
import { NukeEmptyState, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import { NativeSurfaceSelectionWidget } from 'nuke-visualizer/lib/browser/output-viewer/native-surface-selection-widget';
import type { FfnRunField, FfnRunFieldsResult, SavedFfnRun } from '../../common/openfoam-studio-protocol';
import { isCustomProject } from '../../common/openfoam-custom-state';
import { findOpenFOAMDerivedView, upsertOpenFOAMDerivedView, type OpenFOAMDerivedViewDescriptor } from '../../common/openfoam-derived-view';
import { openFOAMDerivedViews, withOpenFOAMDerivedViews } from '../../common/openfoam-results';
import { OpenFOAMDerivedViewWidget } from './openfoam-derived-view-widget';
import { OpenFOAMFrontendService } from '../openfoam-studio-frontend-service';
import { OpenFOAMStateManager } from '../openfoam-state-manager';
import { OpenFOAMCommands } from '../commands/openfoam-commands';
import { savedRunLabel } from './openfoam-results-model';
import { createRunViewerSource, runViewerSelection } from './openfoam-run-viewer-source';
import { OpenFOAMResultsOutline, type OpenFOAMResultsOutlineHandle } from './openfoam-results-outline';
import { attemptHasLocalFields, type OpenFOAMOutlineItem, type OpenFOAMOutlineSelection } from './openfoam-results-outline-model';
import './openfoam-results-outline.css';

export const OPENFOAM_RESULTS_OUTLINE_WIDGET_ID = 'openfoam-results-outline';

/** Commands the coordinator registers with the outline contribution. */
export namespace OpenFOAMResultsOutlineCommands {
    export const OPEN_RESULTS_OUTLINE: Command = {
        id: 'nuke.openfoam.openResultsOutline',
        category: 'OpenFOAM/Results',
        label: 'Open OpenFOAM Results Outline'
    };
    export const FOCUS_RESULTS_OUTLINE: Command = {
        id: 'nuke.openfoam.focusResultsOutline',
        category: 'OpenFOAM/Results',
        label: 'Focus OpenFOAM Results Outline'
    };
}

interface OutlineOpenTarget {
    runId: string;
    region?: string;
    write?: string;
    field?: string;
}

@injectable()
export class OpenFOAMResultsOutlineWidget extends ReactWidget {
    static readonly ID = OPENFOAM_RESULTS_OUTLINE_WIDGET_ID;
    static readonly LABEL = 'OpenFOAM Results Outline';

    @inject(OpenFOAMStateManager)
    protected readonly stateManager: OpenFOAMStateManager;

    @inject(OpenFOAMFrontendService)
    protected readonly frontendService: OpenFOAMFrontendService;

    @inject(WidgetManager)
    protected readonly widgetManager: WidgetManager;

    @inject(ApplicationShell)
    protected readonly shell: ApplicationShell;

    @inject(CommandRegistry)
    protected readonly commands: CommandRegistry;

    protected savedRuns: SavedFfnRun[] = [];
    protected inventories: Record<string, FfnRunFieldsResult | undefined> = {};
    protected selectedRunId?: string;
    protected selectedId?: string;
    protected visibleRegions: Record<string, string[]> = {};
    protected notice?: { tone: 'info' | 'error'; text: string };
    protected focusRequest?: { id: string; token: number };
    protected loading = false;
    protected visible = false;
    private loadRevision = 0;
    private focusToken = 0;
    private readonly outlineRef = React.createRef<OpenFOAMResultsOutlineHandle>();

    constructor() {
        super();
        this.scrollOptions = undefined;
    }

    @postConstruct()
    protected init(): void {
        this.id = OpenFOAMResultsOutlineWidget.ID;
        this.title.label = OpenFOAMResultsOutlineWidget.LABEL;
        this.title.closable = true;
        this.title.iconClass = 'nuke-domain-icon-openfoam';
        this.node.classList.add('openfoam-results-outline-widget');
        this.toDispose.push(
            this.stateManager.onProjectPathChange(() => {
                this.savedRuns = [];
                this.inventories = {};
                this.selectedRunId = undefined;
                this.selectedId = undefined;
                this.visibleRegions = {};
                this.notice = undefined;
                void this.loadData();
            })
        );
        this.toDispose.push(this.stateManager.onStateChange(() => this.refresh()));
    }

    protected override onAfterShow(msg: Message): void {
        super.onAfterShow(msg);
        this.visible = true;
        void this.loadData();
        this.requestFocus();
    }

    protected override onBeforeHide(msg: Message): void {
        this.visible = false;
        super.onBeforeHide(msg);
    }

    public override dispose(): void {
        this.visible = false;
        super.dispose();
    }

    /** Focus the selected row, or the first row when nothing is selected. */
    public focusSelection(): void {
        this.requestFocus();
    }

    /** Reveal one attempt by selecting its row. */
    public showRun(runId: string): void {
        this.selectedRunId = runId;
        this.selectedId = `attempt:${encodeURIComponent(runId)}`;
        this.requestFocus();
        void this.loadData();
    }

    protected requestFocus(): void {
        this.focusToken += 1;
        this.focusRequest = { id: this.selectedId ?? '', token: this.focusToken };
        this.refresh();
        window.requestAnimationFrame(() => this.outlineRef.current?.focus(this.selectedId));
    }

    protected projectFile(): string | undefined {
        return this.stateManager.projectPath;
    }

    protected refresh(): void {
        if (!this.isDisposed) {
            this.update();
        }
    }

    protected pinnedReferenceId(): string | undefined {
        const state = this.stateManager.state;
        const preferences = state && 'results' in state ? state.results : undefined;
        return preferences?.referenceRunId;
    }

    protected samples() {
        const state = this.stateManager.state;
        if (isCustomProject(state) && state.kind === 'external') {
            return [];
        }
        return state.sampling ?? [];
    }

    protected comparison() {
        const state = this.stateManager.state;
        return state && 'results' in state ? state.results?.comparison : undefined;
    }

    protected derivedViews(): readonly OpenFOAMDerivedViewDescriptor[] {
        const state = this.stateManager.state;
        return state && 'results' in state ? openFOAMDerivedViews(state.results) : [];
    }

    protected persistDerivedView(view: OpenFOAMDerivedViewDescriptor): void {
        const state = this.stateManager.state;
        if (!state || (isCustomProject(state) && state.kind === 'external')) {
            return;
        }
        const next = upsertOpenFOAMDerivedView(openFOAMDerivedViews(state.results), view);
        if (next === undefined) {
            this.notice = { tone: 'error', text: 'The derived view name is already used or the project is full.' };
            this.refresh();
            return;
        }
        this.stateManager.setState({ ...state, results: withOpenFOAMDerivedViews(state.results, next) });
        this.notice = { tone: 'info', text: `Saved derived view ${view.label}.` };
        this.refresh();
    }

    protected async loadData(): Promise<void> {
        const project = this.projectFile();
        const revision = ++this.loadRevision;
        if (project === undefined) {
            this.savedRuns = [];
            this.inventories = {};
            this.refresh();
            return;
        }
        this.loading = true;
        this.refresh();
        try {
            const result = await this.frontendService.listSavedRuns(project);
            if (revision !== this.loadRevision || project !== this.projectFile()) {
                return;
            }
            this.savedRuns = result.runs;
            this.notice = result.success ? undefined : { tone: 'error', text: 'Could not read saved attempts.' };
            if (this.selectedRunId === undefined || !this.savedRuns.some((run) => run.id === this.selectedRunId)) {
                this.selectedRunId =
                    this.savedRuns.find((run) => run.id === this.pinnedReferenceId())?.id ??
                    this.savedRuns.find((run) => run.status !== 'running')?.id ??
                    this.savedRuns[0]?.id;
                this.selectedId = this.selectedRunId === undefined ? undefined : `attempt:${encodeURIComponent(this.selectedRunId)}`;
            }
            const attempts = this.loadCandidates();
            await Promise.all(
                attempts.map(async (attempt) => {
                    await this.loadInventory(attempt.id, revision);
                })
            );
            if (revision === this.loadRevision) {
                this.syncVisibleRegions();
                this.refresh();
            }
        } catch (error) {
            if (revision === this.loadRevision) {
                this.notice = { tone: 'error', text: `Could not read the saved attempts: ${String(error)}` };
                this.refresh();
            }
        } finally {
            if (revision === this.loadRevision) {
                this.loading = false;
                this.refresh();
            }
        }
    }

    protected loadCandidates(): SavedFfnRun[] {
        const selected = this.savedRuns.find((run) => run.id === this.selectedRunId && attemptHasLocalFields(run));
        const pinned = this.savedRuns.find((run) => run.id === this.pinnedReferenceId() && attemptHasLocalFields(run));
        const first = this.savedRuns.filter(attemptHasLocalFields).slice(0, 8);
        const candidates = new Map<string, SavedFfnRun>();
        for (const run of [selected, pinned, ...first]) {
            if (run !== undefined) {
                candidates.set(run.id, run);
            }
        }
        return [...candidates.values()];
    }

    protected async loadInventory(runId: string, revision: number): Promise<void> {
        const project = this.projectFile();
        const run = this.savedRuns.find((entry) => entry.id === runId);
        if (project === undefined || run === undefined || !attemptHasLocalFields(run) || revision !== this.loadRevision) {
            return;
        }
        try {
            const inventory = await this.frontendService.listRunFields({ projectFile: project, runId });
            if (revision === this.loadRevision && project === this.projectFile()) {
                this.inventories = { ...this.inventories, [runId]: inventory };
            }
        } catch (error) {
            if (revision === this.loadRevision) {
                this.inventories = {
                    ...this.inventories,
                    [runId]: {
                        success: false,
                        regions: [],
                        findings: [{ severity: 'warning', code: 'openfoam.outline-fields', message: String(error) }]
                    }
                };
            }
        }
        if (revision === this.loadRevision) {
            this.syncVisibleRegions();
            this.refresh();
        }
    }

    protected syncVisibleRegions(): void {
        const runId = this.selectedRunId;
        const inventory = runId === undefined ? undefined : this.inventories[runId];
        if (runId === undefined || inventory?.success !== true) {
            return;
        }
        const regions = inventory.regions.map(({ id }) => id);
        const current = this.visibleRegions[runId];
        if (current === undefined) {
            this.visibleRegions = { ...this.visibleRegions, [runId]: regions };
            return;
        }
        const retained = current.filter((region) => regions.includes(region));
        this.visibleRegions = { ...this.visibleRegions, [runId]: retained.length === 0 ? regions : retained };
    }

    protected onSelect(selection: OpenFOAMOutlineSelection, item: OpenFOAMOutlineItem): void {
        this.selectedId = item.id;
        if ('runId' in selection) {
            this.selectedRunId = selection.runId;
            this.syncVisibleRegions();
            if (this.inventories[selection.runId] === undefined) {
                void this.loadInventory(selection.runId, this.loadRevision);
            }
        }
    }

    protected toggleVisibility(runId: string, region: string, visible: boolean): void {
        const project = this.projectFile();
        if (project === undefined) {
            return;
        }
        const widget = this.widgetManager.tryGetWidget<OpenFOAMDerivedViewWidget>(OpenFOAMDerivedViewWidget.ID, {
            id: OpenFOAMDerivedViewWidget.widgetId(project, runId)
        });
        const current =
            widget?.visibleRegionIds() ?? this.visibleRegions[runId] ?? this.inventories[runId]?.regions.map(({ id }) => id) ?? [];
        const next = visible ? [...new Set([...current, region])] : current.filter((entry) => entry !== region);
        if (next.length === 0) {
            this.notice = { tone: 'info', text: 'Keep at least one region visible in Visualizer.' };
            this.refresh();
            return;
        }
        widget?.setVisibleRegions(next);
        this.visibleRegions = { ...this.visibleRegions, [runId]: next };
        this.notice = undefined;
        this.refresh();
    }

    protected pickRegion(runId: string, selection?: OpenFOAMOutlineSelection): FfnRunFieldsResult['regions'][number] | undefined {
        const inventory = this.inventories[runId];
        if (inventory?.success !== true) {
            return undefined;
        }
        const wanted = selection !== undefined && 'region' in selection ? selection.region : undefined;
        return (
            inventory.regions.find((region) => region.id === wanted) ??
            inventory.regions.find((region) => region.times.length > 0) ??
            inventory.regions[0]
        );
    }

    protected pickField(region: FfnRunFieldsResult['regions'][number], selection?: OpenFOAMOutlineSelection): FfnRunField | undefined {
        const regionTimes = [...region.times].sort((left, right) => left.value - right.value || left.id.localeCompare(right.id));
        const wantedWrite = selection !== undefined && 'write' in selection ? selection.write : undefined;
        const time = wantedWrite === undefined ? regionTimes[regionTimes.length - 1] : regionTimes.find(({ id }) => id === wantedWrite);
        if (time === undefined) {
            return undefined;
        }
        const wantedField = selection !== undefined && 'field' in selection ? selection.field : undefined;
        if (wantedField !== undefined) {
            const exact = time.fields.find(({ name }) => name === wantedField);
            if (exact !== undefined) {
                return exact;
            }
        }
        return time.fields.find(({ name }) => name === 'T') ?? time.fields[0];
    }

    protected targetFor(selection: OpenFOAMOutlineSelection): OutlineOpenTarget | undefined {
        if (!('runId' in selection)) {
            return undefined;
        }
        const region = this.pickRegion(selection.runId, selection);
        if (region === undefined) {
            return undefined;
        }
        const field = this.pickField(region, selection);
        const times = [...region.times].sort((left, right) => left.value - right.value || left.id.localeCompare(right.id));
        const write = 'write' in selection ? selection.write : times[times.length - 1]?.id;
        return {
            runId: selection.runId,
            region: region.id,
            ...(write === undefined ? {} : { write }),
            ...(field === undefined ? {} : { field: field.name })
        };
    }

    protected async openFrame(target: OutlineOpenTarget | undefined): Promise<void> {
        const project = this.projectFile();
        const inventory = target === undefined ? undefined : this.inventories[target.runId];
        const run = target === undefined ? undefined : this.savedRuns.find(({ id }) => id === target.runId);
        if (project === undefined || target === undefined || run === undefined || inventory?.success !== true) {
            this.notice = { tone: 'error', text: 'The selected attempt has no locally available fields.' };
            this.refresh();
            return;
        }
        const region = inventory.regions.find(({ id }) => id === target.region);
        const time = region?.times.find(({ id }) => id === target.write);
        const field =
            target.field === undefined
                ? (time?.fields.find(({ name }) => name === 'T') ?? time?.fields[0])
                : time?.fields.find(({ name }) => name === target.field);
        if (region === undefined || time === undefined || field === undefined) {
            this.notice = { tone: 'error', text: 'The selected write or field is no longer available.' };
            this.refresh();
            return;
        }
        try {
            const widget = await this.widgetManager.getOrCreateWidget<OpenFOAMDerivedViewWidget>(OpenFOAMDerivedViewWidget.ID, {
                id: OpenFOAMDerivedViewWidget.widgetId(project, run.id)
            });
            widget.setPlacement(undefined);
            widget.setSource(
                createRunViewerSource(
                    project,
                    run.id,
                    `${savedRunLabel(run)} · ${field.name}`,
                    inventory.timeUnit ?? (run.templateId === 'generic-pwr' ? 'h' : 's'),
                    inventory.regions,
                    (request) => this.frontendService.exportRunFrame(request)
                ),
                {
                    ...runViewerSelection(field, time.id, region.id),
                    regionIds: this.visibleRegions[run.id] ?? inventory.regions.map(({ id }) => id)
                }
            );
            widget.configureDerivedViews({ projectFile: project, runId: run.id, inventory });
            widget.setSavedDerivedViews(this.derivedViews());
            widget.onDidSaveDerivedView((view) => this.persistDerivedView(view));
            if (!widget.isAttached) {
                await this.shell.addWidget(widget, { area: 'main' });
            }
            await this.shell.activateWidget(widget.id);
        } catch (error) {
            this.notice = { tone: 'error', text: `Could not open the saved frame: ${String(error)}` };
            this.refresh();
        }
    }

    protected async openDerivedView(derivedViewId: string): Promise<void> {
        const project = this.projectFile();
        const views = this.derivedViews();
        const view = findOpenFOAMDerivedView(views, derivedViewId);
        if (project === undefined || view === undefined) {
            this.notice = { tone: 'error', text: 'The saved derived view is no longer in this project.' };
            this.refresh();
            return;
        }
        await this.openFrame({
            runId: view.frame.runId,
            region: view.frame.regionId,
            write: view.selection.timeId,
            field: view.frame.field.name
        });
        const widget = this.widgetManager.tryGetWidget<OpenFOAMDerivedViewWidget>(OpenFOAMDerivedViewWidget.ID, {
            id: OpenFOAMDerivedViewWidget.widgetId(project, view.frame.runId)
        });
        if (widget !== undefined) {
            const restored = await widget.restoreDerivedView(view);
            if (!restored) {
                this.notice = { tone: 'error', text: 'The saved derived view could not be regenerated at its exact write.' };
                this.refresh();
            }
        }
    }

    protected async openSample(sampleId: string): Promise<void> {
        const runId = this.selectedRunId;
        if (this.commands.getCommand(OpenFOAMCommands.OPEN_RESULTS.id) !== undefined) {
            await this.commands.executeCommand(OpenFOAMCommands.OPEN_RESULTS.id, runId, 'sampling', sampleId);
            return;
        }
        await this.commands.executeCommand(OpenFOAMCommands.OPEN_DASHBOARD.id);
    }

    protected async isolatePatch(target: { runId: string; region: string; patch: string }): Promise<void> {
        const project = this.projectFile();
        const revision = this.loadRevision;
        const timeId = this.targetFor({ kind: 'region', runId: target.runId, region: target.region })?.write;
        if (project === undefined || timeId === undefined) {
            this.notice = { tone: 'error', text: 'This patch has no local written geometry to open.' };
            this.refresh();
            return;
        }
        const current = () => project === this.projectFile() && revision === this.loadRevision && !this.isDisposed;
        try {
            const result = await this.frontendService.customCase({
                operation: 'exportRunPatchSurface',
                projectFile: project,
                timeId,
                ...target
            });
            if (!current()) {
                return;
            }
            if (!result.success || result.artifact === undefined) {
                throw new Error(result.findings[0]?.message ?? 'The selected patch surface is unavailable.');
            }
            const label = `${target.region}/${target.patch} · ${timeId}`;
            const widget = await this.widgetManager.getOrCreateWidget<NativeSurfaceSelectionWidget>(NativeSurfaceSelectionWidget.ID, {
                id: JSON.stringify([project, target.runId, target.region, target.patch])
            });
            if (!current()) {
                return;
            }
            if (!widget.isAttached) {
                await this.shell.addWidget(widget, { area: 'main' });
            }
            if (current()) {
                await widget.setSource(
                    {
                        uri: FileUri.create(result.artifact),
                        label,
                        tagArray: 'boundaryId',
                        groups: [{ tag: 1, label: target.patch }],
                        onSelect: () => undefined
                    },
                    1
                );
                await this.shell.activateWidget(widget.id);
                this.notice = { tone: 'info', text: `Opened isolated patch ${label}.` };
            }
        } catch (error) {
            if (current()) {
                this.notice = { tone: 'error', text: `Could not isolate the saved patch: ${String(error)}` };
            }
        } finally {
            if (current()) {
                this.refresh();
            }
        }
    }

    protected async reopenComparison(): Promise<void> {
        if (this.commands.getCommand('nuke.openfoam.reopenComparison') !== undefined) {
            await this.commands.executeCommand('nuke.openfoam.reopenComparison');
            return;
        }
        await this.commands.executeCommand(OpenFOAMCommands.OPEN_DASHBOARD.id);
    }

    protected render(): React.ReactNode {
        const project = this.projectFile();
        if (project === undefined) {
            return (
                <div className="openfoam-results-outline-widget-body">
                    <NukeEmptyState
                        icon="list-tree"
                        title="Open an OpenFOAM project"
                        message="The outline reads saved attempts, regions, writes, samples, and named views from the active project."
                    />
                </div>
            );
        }
        if (!this.loading && this.savedRuns.length === 0) {
            return (
                <div className="openfoam-results-outline-widget-body">
                    <NukeEmptyState
                        icon="history"
                        title="No saved attempts yet"
                        message="Run the authored case, or open a project with saved attempts, to populate the Results outline."
                    >
                        <button type="button" className="theia-button secondary" onClick={() => void this.loadData()}>
                            Refresh
                        </button>
                    </NukeEmptyState>
                </div>
            );
        }
        return (
            <div className="openfoam-results-outline-widget-body">
                {this.notice !== undefined && (
                    <p
                        className={`openfoam-hint${this.notice.tone === 'error' ? ' is-error' : ''}`}
                        role={this.notice.tone === 'error' ? 'alert' : 'status'}
                    >
                        {this.notice.text}
                    </p>
                )}
                <div className="openfoam-action-row">
                    <button type="button" className="theia-button secondary" disabled={this.loading} onClick={() => void this.loadData()}>
                        <i className="codicon codicon-refresh" aria-hidden="true" /> {this.loading ? 'Reading…' : 'Refresh'}
                    </button>
                    <Tooltip content="Return focus to the selected outline row." position="bottom">
                        <button
                            type="button"
                            className="theia-button secondary"
                            aria-label="Focus selected outline row"
                            onClick={() => this.focusSelection()}
                        >
                            <i className="codicon codicon-target" aria-hidden="true" /> Focus
                        </button>
                    </Tooltip>
                </div>
                <OpenFOAMResultsOutline
                    ref={this.outlineRef}
                    attempts={this.savedRuns}
                    inventories={this.inventories}
                    samples={this.samples()}
                    derivedViews={this.derivedViews()}
                    comparison={this.comparison()}
                    pinnedRunId={this.pinnedReferenceId()}
                    visibleRegions={this.visibleRegions}
                    selectedId={this.selectedId}
                    focusRequest={this.focusRequest}
                    onSelect={(selection, item) => this.onSelect(selection, item)}
                    onToggleRegionVisibility={(runId, region, visible) => this.toggleVisibility(runId, region, visible)}
                    onOpenVisualizer={(selection) => void this.openFrame(this.targetFor(selection))}
                    onIsolatePatch={(target) => void this.isolatePatch(target)}
                    onOpenSample={(sampleId) => void this.openSample(sampleId)}
                    onOpenDerivedView={(derivedViewId) => void this.openDerivedView(derivedViewId)}
                    onReopenComparison={() => void this.reopenComparison()}
                />
            </div>
        );
    }
}

/** Open the outline in the right dock, or reveal the existing instance. */
export async function openOpenFOAMResultsOutline(
    widgetManager: WidgetManager,
    shell: ApplicationShell,
    runId?: string
): Promise<OpenFOAMResultsOutlineWidget> {
    const widget = await widgetManager.getOrCreateWidget<OpenFOAMResultsOutlineWidget>(OpenFOAMResultsOutlineWidget.ID);
    if (runId !== undefined && widget instanceof OpenFOAMResultsOutlineWidget) {
        widget.showRun(runId);
    }
    if (!widget.isAttached) {
        await shell.addWidget(widget, { area: 'right' });
    }
    await shell.activateWidget(widget.id);
    return widget;
}

/** Registers the outline and focus-return commands. */
@injectable()
export class OpenFOAMResultsOutlineCommandContribution implements CommandContribution {
    @inject(WidgetManager)
    protected readonly widgetManager: WidgetManager;

    @inject(ApplicationShell)
    protected readonly shell: ApplicationShell;

    registerCommands(registry: CommandRegistry): void {
        registry.registerCommand(OpenFOAMResultsOutlineCommands.OPEN_RESULTS_OUTLINE, {
            execute: async (...args: unknown[]) => {
                const runId = typeof args[0] === 'string' ? args[0] : undefined;
                await openOpenFOAMResultsOutline(this.widgetManager, this.shell, runId);
            }
        });
        registry.registerCommand(OpenFOAMResultsOutlineCommands.FOCUS_RESULTS_OUTLINE, {
            execute: async () => {
                const widget = await this.widgetManager.getOrCreateWidget<OpenFOAMResultsOutlineWidget>(OpenFOAMResultsOutlineWidget.ID);
                if (!widget.isAttached) {
                    await this.shell.addWidget(widget, { area: 'right' });
                }
                await this.shell.activateWidget(widget.id);
                if (widget instanceof OpenFOAMResultsOutlineWidget) {
                    widget.focusSelection();
                }
            }
        });
    }
}
