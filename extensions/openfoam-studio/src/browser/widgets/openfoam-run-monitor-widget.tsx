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
 * Dockable OpenFOAM run monitor.
 *
 * The widget owns attempt inventory, bounded history paging, active-run
 * polling, stale-request guards, and the Visualizer handoff. The monitor
 * component stays props-only. A narrow loader type keeps the RPC seam small
 * until `OpenFOAMFrontendService.readRunHistory` is registered.
 *
 * @module openfoam-studio/browser/widgets
 */

import * as React from '@theia/core/shared/react';
import { injectable, inject, postConstruct } from '@theia/core/shared/inversify';
import { ApplicationShell } from '@theia/core/lib/browser/shell/application-shell';
import { WidgetManager } from '@theia/core/lib/browser/widget-manager';
import { ReactWidget } from '@theia/core/lib/browser/widgets/react-widget';
import { Message } from '@theia/core/lib/browser/widgets/widget';
import { Command, CommandContribution, CommandRegistry } from '@theia/core/lib/common';
import { NukeEmptyState } from 'nuke-essentials/lib/theme/browser/components';
import { NativeFieldSeriesWidget } from 'nuke-visualizer/lib/browser/output-viewer/native-field-series-widget';
import type { FfnRunField, FfnRunFieldsResult, SavedFfnRun } from '../../common/openfoam-studio-protocol';
import {
    createHistoryParserContext,
    type OpenFOAMHistoryCoverage,
    type OpenFOAMHistoryParserContext,
    type OpenFOAMHistoryReadRequest,
    type OpenFOAMHistoryReadResult,
    type OpenFOAMHistorySeriesSamples
} from '../../common/openfoam-history';
import { OpenFOAMFrontendService } from '../openfoam-studio-frontend-service';
import { OpenFOAMStateManager } from '../openfoam-state-manager';
import { OpenFOAMCommands } from '../commands/openfoam-commands';
import { savedRunLabel } from './openfoam-results-model';
import { mergeHistoryCoverage, mergeHistorySeriesPages } from './openfoam-run-history-model';
import { buildHistoryWriteIndex, linkHistorySeriesWrites } from './openfoam-run-history-model';
import { createRunViewerSource, runViewerSelection } from './openfoam-run-viewer-source';
import {
    OpenFOAMRunMonitor,
    type OpenFOAMRunMonitorHistory,
    type OpenFOAMRunMonitorViewerCursor,
    type OpenFOAMRunMonitorWriteTarget
} from './openfoam-run-monitor';
import { openFOAMViewerCursor, type OpenFOAMTrackedViewerFrame } from './openfoam-run-monitor-cursor';
import './openfoam-run-monitor.css';

export const OPENFOAM_RUN_MONITOR_WIDGET_ID = 'openfoam-run-monitor';

/** Command that opens or reveals the dockable monitor. */
export const OPENFOAM_OPEN_RUN_MONITOR_COMMAND: Command = {
    id: 'nuke.openfoam.openRunMonitor',
    category: 'OpenFOAM/Results',
    label: 'Open OpenFOAM Run Monitor'
};

/** Coordinator command the monitor uses to reveal a saved attempt in Results. */
export const OPENFOAM_OPEN_RESULTS_COMMAND = 'nuke.openfoam.openResults';

/** Narrow RPC loader the coordinator binds to the history reader. */
export type OpenFOAMRunHistoryLoader = (request: OpenFOAMHistoryReadRequest) => Promise<OpenFOAMHistoryReadResult>;

interface AttemptHistoryState {
    runId: string;
    series: OpenFOAMHistorySeriesSamples[];
    coverage: OpenFOAMHistoryCoverage;
    nextOffset: number;
    context: OpenFOAMHistoryParserContext;
    done: boolean;
    busy: boolean;
    error?: string;
}

interface Notice {
    tone: 'info' | 'error';
    text: string;
}

interface TrackedViewerFrame extends OpenFOAMTrackedViewerFrame {
    widget: NativeFieldSeriesWidget;
    settings: { dispose(): void };
    disposed: { dispose(): void };
}

const PAGES_PER_TICK = 6;
const POLL_INTERVAL = 1000;

function emptyHistory(runId: string): AttemptHistoryState {
    return {
        runId,
        series: [],
        coverage: { state: 'incomplete', reason: 'more-available', bytesRead: 0 },
        nextOffset: 0,
        context: createHistoryParserContext('s'),
        done: false,
        busy: false
    };
}

function findingText(result: { findings: { message: string }[] }): string | undefined {
    const text = result.findings
        .map(({ message }) => message)
        .filter((message) => message.trim().length > 0)
        .join(' ');
    return text.length > 0 ? text : undefined;
}

function hasLocalFields(run: SavedFfnRun | undefined): run is SavedFfnRun {
    if (run === undefined || run.status === 'running') {
        return false;
    }
    if (run.templateId === 'custom') {
        return run.caseDirectory !== undefined;
    }
    return (
        run.status === 'succeeded' &&
        run.caseDirectory !== undefined &&
        ['2d-fftf', '3d-small-esfr', 'msr', 'htgr', 'generic-pwr', 'external'].includes(run.templateId ?? '')
    );
}

function historyField(quantity: string, fields: readonly FfnRunField[]): FfnRunField | undefined {
    const direct = fields.find((field) => field.name === quantity);
    if (direct !== undefined) {
        return direct;
    }
    const base = /^(.+?)[xyz]$/i.exec(quantity)?.[1];
    if (base !== undefined) {
        const vector = fields.find((field) => field.name === base);
        if (vector !== undefined) {
            return vector;
        }
    }
    if (quantity === 'h' || quantity === 'e' || quantity === 'T') {
        return fields.find((field) => field.name === 'T');
    }
    return undefined;
}

@injectable()
export class OpenFOAMRunMonitorWidget extends ReactWidget {
    static readonly ID = OPENFOAM_RUN_MONITOR_WIDGET_ID;
    static readonly LABEL = 'OpenFOAM Run Monitor';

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
    protected activeStreamRunId?: string;
    protected selectedRunId?: string;
    protected overlayRunId?: string;
    protected requestedRunId?: string;
    protected inventories: Record<string, FfnRunFieldsResult | undefined> = {};
    protected primary?: AttemptHistoryState;
    protected overlay?: AttemptHistoryState;
    protected notice?: Notice;
    protected viewerCursor?: OpenFOAMRunMonitorViewerCursor;
    protected viewerFrame?: TrackedViewerFrame;
    protected visible = false;
    protected refreshBusy = false;
    protected loadedProject?: string;
    protected pinnedCache?: string;
    private overlayTouched = false;
    private selectionTouched = false;
    private loadRevision = 0;
    private pollTimer?: number;

    constructor() {
        super();
        this.scrollOptions = undefined;
    }

    @postConstruct()
    protected init(): void {
        this.id = OpenFOAMRunMonitorWidget.ID;
        this.title.label = OpenFOAMRunMonitorWidget.LABEL;
        this.title.closable = true;
        this.title.iconClass = 'nuke-domain-icon-openfoam';
        this.node.classList.add('openfoam-run-monitor-widget');
        this.toDispose.push(
            this.stateManager.onProjectPathChange(() => {
                this.clearViewerFrame();
                this.overlayTouched = false;
                this.selectionTouched = false;
                this.requestedRunId = undefined;
                this.loadedProject = undefined;
                void this.refreshAll();
            })
        );
        this.toDispose.push(this.stateManager.onStateChange(() => this.syncPinnedReference()));
        this.toDispose.push(
            this.shell.onDidChangeActiveWidget(({ newValue }) => {
                if (newValue instanceof NativeFieldSeriesWidget) {
                    this.adoptActiveViewer(newValue);
                }
            })
        );
    }

    protected override onAfterShow(msg: Message): void {
        super.onAfterShow(msg);
        this.visible = true;
        void this.refreshAll();
    }

    protected override onBeforeHide(msg: Message): void {
        this.visible = false;
        this.stopPolling();
        super.onBeforeHide(msg);
    }

    protected override onAfterHide(msg: Message): void {
        this.visible = false;
        this.stopPolling();
        super.onAfterHide(msg);
    }

    public override dispose(): void {
        this.visible = false;
        this.stopPolling();
        this.clearViewerFrame();
        super.dispose();
    }

    /** Reveal one saved attempt after the command opens the widget. */
    public showRun(runId: string): void {
        this.requestedRunId = runId;
        if (this.selectedRunId === runId) {
            void this.refreshAll();
            return;
        }
        this.selectionTouched = true;
        this.selectRun(runId);
    }

    /** Mark the exact frame currently shown by the Visualizer, when known. */
    public setViewerCursor(cursor?: OpenFOAMRunMonitorViewerCursor): void {
        this.viewerCursor = cursor;
        this.refresh();
    }

    /** Follow the public frame-settings event of one saved-run viewer. */
    protected trackViewerFrame(widget: NativeFieldSeriesWidget, project: string, runId: string): void {
        if (this.viewerFrame?.widget === widget && this.viewerFrame.project === project && this.viewerFrame.runId === runId) {
            this.updateViewerCursor(widget, project, runId);
            return;
        }
        this.clearViewerFrame();
        const settings = widget.onDidChangeViewerSettings(() => this.updateViewerCursor(widget, project, runId));
        const disposed = widget.onDidDispose(() => {
            if (this.viewerFrame?.widget === widget) {
                this.clearViewerFrame();
            }
        });
        this.viewerFrame = { widget, project, runId, settings, disposed };
        this.updateViewerCursor(widget, project, runId);
    }

    /** Read the displayed time id from the viewer's public series view. */
    protected updateViewerCursor(widget: NativeFieldSeriesWidget, project: string, runId: string): void {
        if (this.viewerFrame?.widget !== widget || this.projectFile() !== project) {
            return;
        }
        const timeId = widget.getSeriesView()?.selection.timeId;
        const cursor = openFOAMViewerCursor(project, {
            project,
            runId,
            ...(timeId === undefined ? {} : { timeId })
        });
        if (this.viewerCursor?.runId === cursor?.runId && this.viewerCursor?.write === cursor?.write) {
            return;
        }
        this.setViewerCursor(cursor);
    }

    /** Stop following a viewer and drop its marker, for example on a project switch. */
    protected clearViewerFrame(): void {
        const frame = this.viewerFrame;
        this.viewerFrame = undefined;
        frame?.settings.dispose();
        frame?.disposed.dispose();
        if (this.viewerCursor !== undefined) {
            this.viewerCursor = undefined;
            this.refresh();
        }
    }

    /** Adopt a saved-run viewer the dashboard opened before this monitor. */
    protected adoptOpenViewer(): void {
        const project = this.projectFile();
        if (project === undefined) {
            return;
        }
        if (this.viewerFrame?.project === project && !this.viewerFrame.widget.isDisposed) {
            return;
        }
        for (const run of this.savedRuns) {
            const id = `${NativeFieldSeriesWidget.ID}:${project}:${run.id}`;
            const widget = this.shell.widgets.find((candidate) => candidate.id === id);
            if (widget instanceof NativeFieldSeriesWidget && !widget.isDisposed) {
                this.trackViewerFrame(widget, project, run.id);
                return;
            }
        }
    }

    /** Adopt a saved-run viewer when it becomes the active surface. */
    protected adoptActiveViewer(widget: NativeFieldSeriesWidget): void {
        const project = this.projectFile();
        const run =
            project === undefined
                ? undefined
                : this.savedRuns.find(({ id }) => `${NativeFieldSeriesWidget.ID}:${project}:${id}` === widget.id);
        if (project !== undefined && run !== undefined && !widget.isDisposed) {
            this.trackViewerFrame(widget, project, run.id);
        }
    }

    protected projectFile(): string | undefined {
        return this.stateManager.projectPath;
    }

    protected refresh(): void {
        if (!this.isDisposed) {
            this.update();
        }
    }

    protected selectedRun(): SavedFfnRun | undefined {
        return this.savedRuns.find((run) => run.id === this.selectedRunId);
    }

    protected overlayRun(): SavedFfnRun | undefined {
        return this.savedRuns.find((run) => run.id === this.overlayRunId);
    }

    protected pinnedReferenceId(): string | undefined {
        const state = this.stateManager.state;
        const preferences = state && 'results' in state ? state.results : undefined;
        const id = preferences?.referenceRunId;
        return id !== undefined && this.savedRuns.some((run) => run.id === id && run.templateId !== 'external') ? id : undefined;
    }

    protected syncPinnedReference(): void {
        const pinned = this.pinnedReferenceId();
        if (pinned === this.pinnedCache) {
            return;
        }
        this.pinnedCache = pinned;
        if (!this.overlayTouched) {
            const next = pinned !== undefined && pinned !== this.selectedRunId ? pinned : undefined;
            if (next !== this.overlayRunId) {
                this.overlayRunId = next;
                this.overlay = undefined;
                void this.refreshAll();
            }
        }
        this.refresh();
    }

    protected historyLoader(): OpenFOAMRunHistoryLoader | undefined {
        const service = this.frontendService as OpenFOAMFrontendService & { readRunHistory?: OpenFOAMRunHistoryLoader };
        return typeof service.readRunHistory === 'function' ? service.readRunHistory.bind(service) : undefined;
    }

    protected async refreshAll(): Promise<void> {
        const project = this.projectFile();
        const revision = ++this.loadRevision;
        this.stopPolling();
        if (project === undefined) {
            this.loadedProject = undefined;
            this.savedRuns = [];
            this.activeStreamRunId = undefined;
            this.selectedRunId = undefined;
            this.overlayRunId = undefined;
            this.inventories = {};
            this.primary = undefined;
            this.overlay = undefined;
            this.notice = undefined;
            this.refreshBusy = false;
            this.refresh();
            return;
        }
        this.refreshBusy = true;
        const projectChanged = this.loadedProject !== project;
        if (projectChanged) {
            this.clearViewerFrame();
            this.inventories = {};
            this.viewerCursor = undefined;
            this.savedRuns = [];
            this.activeStreamRunId = undefined;
            this.selectedRunId = undefined;
            this.overlayRunId = undefined;
            this.primary = undefined;
            this.overlay = undefined;
        }
        this.loadedProject = project;
        this.refresh();
        try {
            const result = await this.frontendService.listSavedRuns(project);
            if (revision !== this.loadRevision || project !== this.projectFile()) {
                return;
            }
            this.savedRuns = result.runs;
            this.activeStreamRunId = result.activeStream?.runId;
            this.loadedProject = project;
            this.notice = result.success ? undefined : { tone: 'error', text: findingText(result) ?? 'Could not read saved attempts.' };
            this.ensureSelection();
            this.adoptOpenViewer();
            this.primary = undefined;
            this.overlay = undefined;
            await this.reloadSelection(revision);
        } catch (error) {
            if (revision === this.loadRevision) {
                this.notice = { tone: 'error', text: `Could not read saved attempts: ${String(error)}` };
            }
        } finally {
            if (revision === this.loadRevision) {
                this.refreshBusy = false;
                this.refresh();
                this.schedulePolling();
            }
        }
    }

    protected ensureSelection(): void {
        if (this.requestedRunId !== undefined) {
            if (this.savedRuns.some((run) => run.id === this.requestedRunId)) {
                this.selectedRunId = this.requestedRunId;
                this.selectionTouched = true;
                this.requestedRunId = undefined;
            } else if (this.savedRuns.length === 0) {
                return;
            } else {
                this.requestedRunId = undefined;
            }
        }
        if (this.selectedRunId !== undefined && this.savedRuns.some((run) => run.id === this.selectedRunId)) {
            if (this.overlayRunId === this.selectedRunId) {
                this.overlayRunId = undefined;
            }
            if (this.overlayRunId !== undefined && !this.savedRuns.some((run) => run.id === this.overlayRunId)) {
                this.overlayRunId = undefined;
            }
            return;
        }
        const preferred =
            this.savedRuns.find((run) => run.id === this.activeStreamRunId) ??
            this.savedRuns.find((run) => run.id === this.pinnedReferenceId()) ??
            this.savedRuns[0];
        this.selectedRunId = preferred?.id;
        if (!this.selectionTouched) {
            this.selectionTouched = true;
        }
        if (!this.overlayTouched) {
            const pinned = this.pinnedReferenceId();
            this.overlayRunId = pinned !== undefined && pinned !== this.selectedRunId ? pinned : undefined;
        }
        if (this.overlayRunId === this.selectedRunId) {
            this.overlayRunId = undefined;
        }
    }

    protected async reloadSelection(revision = this.loadRevision): Promise<void> {
        const project = this.projectFile();
        if (project === undefined) {
            return;
        }
        const selected = this.selectedRunId;
        const overlay = this.overlayRunId;
        this.primary = selected === undefined ? undefined : this.primary?.runId === selected ? this.primary : emptyHistory(selected);
        this.overlay = overlay === undefined ? undefined : this.overlay?.runId === overlay ? this.overlay : emptyHistory(overlay);
        this.refresh();
        const tasks: Promise<void>[] = [];
        if (selected !== undefined) {
            tasks.push(this.prepareAttempt(selected, revision, 'primary'));
        }
        if (overlay !== undefined && overlay !== selected) {
            tasks.push(this.prepareAttempt(overlay, revision, 'overlay'));
        }
        await Promise.all(tasks);
        if (revision === this.loadRevision) {
            this.refresh();
            this.schedulePolling();
        }
    }

    protected async prepareAttempt(runId: string, revision: number, target: 'primary' | 'overlay'): Promise<void> {
        const run = this.savedRuns.find((entry) => entry.id === runId);
        if (run !== undefined && run.status !== 'running' && hasLocalFields(run)) {
            await this.loadInventory(runId, revision);
        }
        if (revision !== this.loadRevision) {
            return;
        }
        const state = target === 'primary' ? this.primary : this.overlay;
        if (state === undefined || state.runId !== runId || state.done) {
            return;
        }
        await this.pumpHistory(target, revision);
    }

    protected async loadInventory(runId: string, revision: number): Promise<void> {
        const project = this.projectFile();
        if (project === undefined || revision !== this.loadRevision) {
            return;
        }
        try {
            const inventory = await this.frontendService.listRunFields({ projectFile: project, runId });
            if (revision !== this.loadRevision || this.isDisposed || project !== this.projectFile()) {
                return;
            }
            this.inventories = { ...this.inventories, [runId]: inventory };
        } catch (error) {
            if (revision === this.loadRevision) {
                this.inventories = {
                    ...this.inventories,
                    [runId]: {
                        success: false,
                        regions: [],
                        findings: [{ severity: 'warning', code: 'openfoam.run-monitor-fields', message: String(error) }]
                    }
                };
            }
        }
        this.refresh();
    }

    protected async pumpHistory(target: 'primary' | 'overlay', revision: number): Promise<void> {
        const project = this.projectFile();
        const state = target === 'primary' ? this.primary : this.overlay;
        if (project === undefined || state === undefined || revision !== this.loadRevision) {
            return;
        }
        const loader = this.historyLoader();
        if (loader === undefined) {
            state.error = 'Run history requires a matching OpenFOAM Studio backend.';
            state.done = true;
            this.refresh();
            return;
        }
        state.busy = true;
        this.refresh();
        for (let page = 0; page < PAGES_PER_TICK; page++) {
            if (revision !== this.loadRevision || project !== this.projectFile()) {
                return;
            }
            const previousOffset = state.nextOffset;
            const inventory = this.inventories[state.runId];
            let result: OpenFOAMHistoryReadResult;
            try {
                result = await loader({
                    projectFile: project,
                    runId: state.runId,
                    offset: state.nextOffset,
                    ...(state.nextOffset === 0 && inventory?.timeUnit !== undefined ? { timeUnit: inventory.timeUnit } : {}),
                    ...(state.nextOffset === 0 ? {} : { context: state.context })
                });
            } catch (error) {
                if (revision === this.loadRevision) {
                    const currentRun = this.savedRuns.find((entry) => entry.id === state.runId);
                    state.error = `Could not read the attempt log: ${String(error)}`;
                    state.done = currentRun === undefined || currentRun.status !== 'running';
                    state.busy = false;
                    this.refresh();
                }
                return;
            }
            if (revision !== this.loadRevision || this.isDisposed || project !== this.projectFile()) {
                return;
            }
            const currentRun = this.savedRuns.find((entry) => entry.id === state.runId);
            if (!result.success) {
                state.error = findingText(result) ?? 'The attempt log is unavailable.';
                state.done = currentRun === undefined || currentRun.status !== 'running';
                break;
            }
            state.context = result.context;
            state.coverage = mergeHistoryCoverage(state.coverage, result.coverage);
            state.nextOffset = result.nextOffset;
            const terminal = currentRun === undefined || currentRun.status !== 'running';
            state.done = result.done && terminal;
            state.series = mergeHistorySeriesPages(state.series, result.series);
            state.error = undefined;
            if (result.done || result.nextOffset <= previousOffset) {
                break;
            }
        }
        state.busy = false;
        this.refresh();
        const run = this.savedRuns.find((entry) => entry.id === state.runId);
        if (run !== undefined && run.status !== 'running' && this.inventories[state.runId] === undefined && hasLocalFields(run)) {
            void this.loadInventory(state.runId, revision);
        }
        this.schedulePolling();
    }

    protected stopPolling(): void {
        if (this.pollTimer !== undefined) {
            window.clearTimeout(this.pollTimer);
            this.pollTimer = undefined;
        }
    }

    protected shouldPoll(): boolean {
        const running =
            this.selectedRun()?.status === 'running' ||
            this.overlayRun()?.status === 'running' ||
            (this.activeStreamRunId !== undefined &&
                (this.activeStreamRunId === this.selectedRunId || this.activeStreamRunId === this.overlayRunId));
        const unfinished = (this.primary !== undefined && !this.primary.done) || (this.overlay !== undefined && !this.overlay.done);
        return running || unfinished;
    }

    protected schedulePolling(delay = POLL_INTERVAL): void {
        this.stopPolling();
        if (!this.visible || this.isDisposed || !this.shouldPoll()) {
            return;
        }
        this.pollTimer = window.setTimeout(() => {
            this.pollTimer = undefined;
            void this.poll();
        }, delay);
    }

    protected async poll(): Promise<void> {
        if (!this.visible || this.isDisposed) {
            return;
        }
        const project = this.projectFile();
        const revision = this.loadRevision;
        if (project === undefined) {
            return;
        }
        try {
            const result = await this.frontendService.listSavedRuns(project);
            if (revision !== this.loadRevision || project !== this.projectFile()) {
                return;
            }
            this.savedRuns = result.runs;
            this.activeStreamRunId = result.activeStream?.runId;
            const previousSelected = this.selectedRunId;
            const previousOverlay = this.overlayRunId;
            this.ensureSelection();
            if (previousSelected !== this.selectedRunId || previousOverlay !== this.overlayRunId) {
                await this.reloadSelection(revision);
                this.schedulePolling();
                return;
            }
            if (revision !== this.loadRevision) {
                return;
            }
        } catch {
            // Keep the last inventory and retry on the next poll.
        }
        if (revision !== this.loadRevision) {
            this.schedulePolling();
            return;
        }
        for (const run of [this.selectedRun(), this.overlayRun()]) {
            if (run !== undefined && run.status !== 'running' && hasLocalFields(run) && this.inventories[run.id] === undefined) {
                void this.loadInventory(run.id, revision);
            }
        }
        if (this.primary !== undefined && !this.primary.done) {
            await this.pumpHistory('primary', revision);
        }
        if (revision !== this.loadRevision) {
            return;
        }
        if (this.overlay !== undefined && !this.overlay.done) {
            await this.pumpHistory('overlay', revision);
        }
        this.schedulePolling();
    }

    protected selectRun(runId: string): void {
        if (this.requestedRunId !== undefined && this.requestedRunId !== runId) {
            this.requestedRunId = undefined;
        }
        if (this.selectedRunId === runId) {
            return;
        }
        if (this.viewerFrame !== undefined && this.viewerFrame.runId !== runId) {
            this.clearViewerFrame();
        }
        this.loadRevision += 1;
        this.selectedRunId = runId;
        if (this.overlayRunId === runId) {
            this.overlayRunId = undefined;
        }
        this.primary = undefined;
        this.overlay = this.overlayRunId === undefined ? undefined : this.overlay;
        this.notice = undefined;
        this.refresh();
        void this.reloadSelection();
    }

    protected selectOverlay(runId: string | undefined): void {
        this.overlayTouched = true;
        if (this.overlayRunId === runId) {
            return;
        }
        this.loadRevision += 1;
        this.overlayRunId = runId === this.selectedRunId ? undefined : runId;
        this.overlay = undefined;
        this.notice = undefined;
        this.refresh();
        void this.reloadSelection();
    }

    protected async openResults(): Promise<void> {
        if (this.commands.getCommand(OPENFOAM_OPEN_RESULTS_COMMAND) !== undefined) {
            await this.commands.executeCommand(OPENFOAM_OPEN_RESULTS_COMMAND, this.selectedRunId, 'overview');
            return;
        }
        await this.commands.executeCommand(OpenFOAMCommands.OPEN_DASHBOARD.id);
    }

    protected async openOutline(): Promise<void> {
        const command = 'nuke.openfoam.openResultsOutline';
        if (this.commands.getCommand(command) !== undefined) {
            await this.commands.executeCommand(command, this.selectedRunId);
            return;
        }
        await this.commands.executeCommand(OpenFOAMCommands.OPEN_DASHBOARD.id);
    }

    protected async openWrite(target: OpenFOAMRunMonitorWriteTarget): Promise<void> {
        const project = this.projectFile();
        const run = this.savedRuns.find((entry) => entry.id === target.runId);
        const inventory = this.inventories[target.runId];
        if (project === undefined || run === undefined) {
            this.notice = { tone: 'error', text: 'The selected attempt is no longer available.' };
            this.refresh();
            return;
        }
        if (inventory === undefined || !inventory.success) {
            this.notice = {
                tone: 'error',
                text: `Read the attempt's written fields before opening a sample. ${inventory === undefined ? '' : (findingText(inventory) ?? '')}`.trim()
            };
            this.refresh();
            return;
        }
        const region =
            inventory.regions.find((entry) => entry.id === target.region) ??
            inventory.regions.find((entry) => entry.id === 'default') ??
            inventory.regions[0];
        const time = region?.times.find((entry) => entry.id === target.write);
        if (region === undefined || time === undefined) {
            this.notice = { tone: 'error', text: `The local write ${target.write} is no longer in this attempt.` };
            this.inventories = { ...this.inventories, [target.runId]: undefined };
            this.refresh();
            void this.loadInventory(target.runId, this.loadRevision);
            return;
        }
        const field = historyField(target.quantity, time.fields);
        if (field === undefined) {
            this.notice = { tone: 'error', text: `No compatible ${target.quantity} field exists at write ${target.write}.` };
            this.refresh();
            return;
        }
        this.notice = undefined;
        try {
            const widget = await this.widgetManager.getOrCreateWidget<NativeFieldSeriesWidget>(NativeFieldSeriesWidget.ID, {
                id: `${NativeFieldSeriesWidget.ID}:${project}:${run.id}`
            });
            this.trackViewerFrame(widget, project, run.id);
            widget.setPlacement(undefined);
            widget.setSource(
                createRunViewerSource(
                    project,
                    run.id,
                    `${savedRunLabel(run)} · ${field.name}`,
                    inventory.timeUnit ?? (run.templateId === 'generic-pwr' ? 'h' : 's'),
                    inventory.regions,
                    (selection) => this.frontendService.exportRunFrame(selection)
                ),
                runViewerSelection(field, time.id, region.id)
            );
            if (!widget.isAttached) {
                await this.shell.addWidget(widget, { area: 'main' });
            }
            await this.shell.activateWidget(widget.id);
        } catch (error) {
            this.notice = { tone: 'error', text: `Could not open the saved frame: ${String(error)}` };
            this.refresh();
        }
    }

    protected historyView(state: AttemptHistoryState | undefined): OpenFOAMRunMonitorHistory | undefined {
        if (state === undefined) {
            return undefined;
        }
        return {
            runId: state.runId,
            series: linkHistorySeriesWrites(state.series, buildHistoryWriteIndex(this.inventories[state.runId])),
            coverage: state.coverage,
            busy: state.busy || this.refreshBusy,
            ...(state.error === undefined ? {} : { error: state.error })
        };
    }

    protected render(): React.ReactNode {
        const project = this.projectFile();
        if (project === undefined || this.loadedProject !== project) {
            return (
                <div className="openfoam-run-monitor-widget-body">
                    <NukeEmptyState
                        icon="graph"
                        title="Open an OpenFOAM project"
                        message="The run monitor reads residual and Courant history from the active project's saved attempts."
                    />
                </div>
            );
        }
        return (
            <div className="openfoam-run-monitor-widget-body">
                {this.notice !== undefined && (
                    <p
                        className={`openfoam-hint${this.notice.tone === 'error' ? ' is-error' : ''}`}
                        role={this.notice.tone === 'error' ? 'alert' : 'status'}
                    >
                        {this.notice.text}
                    </p>
                )}
                <OpenFOAMRunMonitor
                    attempts={this.savedRuns}
                    selectedRunId={this.selectedRunId}
                    liveRunId={this.activeStreamRunId}
                    pinnedRunId={this.pinnedReferenceId()}
                    overlayRunId={this.overlayRunId}
                    history={this.historyView(this.primary)}
                    overlayHistory={this.historyView(this.overlay)}
                    inventories={this.inventories}
                    viewerCursor={this.viewerCursor}
                    busy={this.refreshBusy}
                    onSelectAttempt={(runId) => this.selectRun(runId)}
                    onSelectOverlay={(runId) => this.selectOverlay(runId)}
                    onRefresh={() => void this.refreshAll()}
                    onOpenResults={() => void this.openResults()}
                    onOpenOutline={() => void this.openOutline()}
                    onOpenWrite={(target) => void this.openWrite(target)}
                />
            </div>
        );
    }
}

/** Open the monitor in the right dock, or reveal the existing instance. */
export async function openOpenFOAMRunMonitor(
    widgetManager: WidgetManager,
    shell: ApplicationShell,
    runId?: string
): Promise<OpenFOAMRunMonitorWidget> {
    const widget = await widgetManager.getOrCreateWidget<OpenFOAMRunMonitorWidget>(OpenFOAMRunMonitorWidget.ID);
    if (runId !== undefined && widget instanceof OpenFOAMRunMonitorWidget) {
        widget.showRun(runId);
    }
    if (!widget.isAttached) {
        await shell.addWidget(widget, { area: 'right' });
    }
    await shell.activateWidget(widget.id);
    return widget;
}

/** Registers the dockable monitor command. */
@injectable()
export class OpenFOAMRunMonitorCommandContribution implements CommandContribution {
    @inject(WidgetManager)
    protected readonly widgetManager: WidgetManager;

    @inject(ApplicationShell)
    protected readonly shell: ApplicationShell;

    registerCommands(registry: CommandRegistry): void {
        registry.registerCommand(OPENFOAM_OPEN_RUN_MONITOR_COMMAND, {
            execute: async (...args: unknown[]) => {
                const runId = typeof args[0] === 'string' ? args[0] : undefined;
                await openOpenFOAMRunMonitor(this.widgetManager, this.shell, runId);
            }
        });
    }
}
