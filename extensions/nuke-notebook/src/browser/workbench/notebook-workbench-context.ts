// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
//
// Redistribution and use in source and binary forms, with or without
// modification, are permitted provided that the following conditions are met:
//
// 1. Redistributions of source code must retain the above copyright notice,
//    this list of conditions and the following disclaimer.
//
// 2. Redistributions in binary form must reproduce the above copyright notice
//    in the documentation and/or other materials provided with the distribution.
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
 * Per-editor Workbench context shared by the embedded shell, toolbar, cells
 * and panes. Bound inside the notebook editor child container so each open
 * notebook owns independent layout, selection and output state.
 *
 * It is read-only with respect to notebook documents: output records are
 * passive projections from {@link NotebookResultsService}, pins stay in memory
 * and all model mutations route through existing Theia commands.
 *
 * @module nuke-notebook/browser/workbench
 */

import { CommandRegistry, Disposable, DisposableCollection, Emitter, Event } from '@theia/core/lib/common';
import { inject, injectable, optional } from '@theia/core/shared/inversify';
import { ApplicationShell, WidgetManager } from '@theia/core/lib/browser';
import { MessageService } from '@theia/core/lib/common/message-service';
import { WorkspaceTrustService } from '@theia/workspace/lib/browser/workspace-trust-service';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import { NotebookEditorWidget } from '@theia/notebook/lib/browser/notebook-editor-widget';
import { NotebookEditorWidgetService } from '@theia/notebook/lib/browser/service/notebook-editor-widget-service';
import { NotebookExecutionStateService } from '@theia/notebook/lib/browser/service/notebook-execution-state-service';
import { NotebookKernelService } from '@theia/notebook/lib/browser/service/notebook-kernel-service';
import { NotebookCellsChangeType } from '@theia/notebook/lib/common';
import type { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import type { NotebookCellModel } from '@theia/notebook/lib/browser/view-model/notebook-cell-model';
import { NotebookViewModel } from '@theia/notebook/lib/browser/view-model/notebook-view-model';
import { NotebookSessionService } from '../notebook-session-service';
import { NotebookResultsService } from '../results/notebook-results-service';
import { NotebookArtifactService } from '../results/notebook-artifact-service';
import { NukeNotebookSceneRegistry } from 'nuke-core/lib/common/notebook-scene-protocol';
import type { NotebookOutputRecord, PinOutputOverrides, ResultItemRef } from '../results/notebook-results-service';
import type { PinResult } from '../results/notebook-results-pins';
import { NOTEBOOK_RESULTS_WIDGET_ID } from '../results/notebook-results-widget-model';
import { NOTEBOOK_COMMANDS } from '../../common/notebook-commands';
import { WorkbenchLayoutController } from './layout/notebook-workbench-layout-controller';
import type { WorkbenchInspectorTab, WorkbenchPaneId } from './layout/notebook-workbench-layout-model';
import { NotebookWorkbenchRegistry } from './notebook-workbench-registry';
import {
    NotebookDocumentIdentityTracker,
    type NotebookModelIdentityLike,
    type SourceVersionSnapshotResult
} from '../notebook-document-identity';
import { NotebookParameterSweepController } from './inspector/notebook-workbench-parameter-sweep';
import {
    canOpenNotebookArtifactInVisualizer,
    openNotebookArtifactInVisualizer,
    type VerifiedArtifactServiceLike
} from './notebook-workbench-artifact-handoff';

export interface SelectedWorkbenchOutput {
    readonly documentKey: string;
    readonly cellHandle: number;
    readonly outputId: string;
}

const CODE_WRAPPING_STORAGE_KEY = 'nuke.notebook.workbench.codeWrapping.v1';
const EMPTY_OUTPUTS: readonly NotebookOutputRecord[] = [];

function readPersistedCodeWrapping(): boolean {
    try {
        return typeof localStorage !== 'undefined' && localStorage.getItem(CODE_WRAPPING_STORAGE_KEY) === 'true';
    } catch {
        return false;
    }
}

function persistCodeWrapping(enabled: boolean): void {
    try {
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem(CODE_WRAPPING_STORAGE_KEY, enabled ? 'true' : 'false');
        }
    } catch {
        // Private mode or storage unavailable: keep the in-memory view state.
    }
}

interface DisposableLike {
    dispose?(): void;
}

function pushDisposable(collection: DisposableCollection, value: unknown): void {
    if (!value) {
        return;
    }
    if (typeof (value as DisposableLike).dispose === 'function') {
        collection.push(value as Disposable);
    } else if (typeof value === 'function') {
        collection.push({ dispose: value as () => void });
    }
}

@injectable()
export class NotebookWorkbenchContext {
    @inject(NotebookViewModel)
    readonly viewModel: NotebookViewModel;

    @inject(NotebookResultsService)
    readonly resultsService: NotebookResultsService;

    @inject(CommandRegistry)
    readonly commandRegistry: CommandRegistry;

    @inject(NotebookSessionService)
    @optional()
    readonly sessionService?: NotebookSessionService;

    @inject(WorkspaceTrustService)
    @optional()
    readonly trustService?: WorkspaceTrustService;

    @inject(WorkspaceService)
    @optional()
    readonly workspaceService?: WorkspaceService;

    @inject(NotebookArtifactService)
    @optional()
    readonly artifactService?: NotebookArtifactService;

    @inject(NukeNotebookSceneRegistry)
    @optional()
    readonly sceneRegistry?: NukeNotebookSceneRegistry;

    @inject(NotebookExecutionStateService)
    @optional()
    readonly executionStateService?: NotebookExecutionStateService;

    @inject(NotebookKernelService)
    @optional()
    readonly kernelService?: NotebookKernelService;

    @inject(NotebookEditorWidgetService)
    @optional()
    readonly editorWidgetService?: NotebookEditorWidgetService;

    @inject(ApplicationShell)
    @optional()
    readonly shell?: ApplicationShell;

    @inject(WidgetManager)
    @optional()
    readonly widgetManager?: WidgetManager;

    @inject(MessageService)
    @optional()
    readonly messageService?: MessageService;

    @inject(NotebookWorkbenchRegistry)
    @optional()
    readonly registry?: NotebookWorkbenchRegistry;

    readonly layout = new WorkbenchLayoutController();

    private modelRef?: NotebookModel;
    private editorNodeRef?: HTMLElement;
    private unregisterRegistry?: () => void;
    private modelDisposables = new DisposableCollection();
    private viewModelDisposables = new DisposableCollection();
    private cellDisposables = new DisposableCollection();
    private cellSignature = '';
    private outputsCache?: readonly NotebookOutputRecord[];
    private outputsByCellCache?: Map<number, NotebookOutputRecord[]>;
    private outputsDirty = true;
    private dirtyOutputHandles = new Set<number>();
    private selected?: SelectedWorkbenchOutput;
    private selectedCellHandle?: number;
    private disposed = false;

    private readonly outputsChangedEmitter = new Emitter<void>();
    private readonly selectionChangedEmitter = new Emitter<void>();
    private readonly viewStateChangedEmitter = new Emitter<void>();
    private readonly cellOutputsChangedEmitters = new Map<number, Emitter<void>>();
    private readonly cellSelectionChangedEmitters = new Map<number, Emitter<void>>();
    private readonly cellViewStateChangedEmitters = new Map<number, Emitter<void>>();
    private readonly documentIdentity = new NotebookDocumentIdentityTracker();
    private codeWrappingEnabled = readPersistedCodeWrapping();

    readonly onDidChangeOutputs: Event<void> = this.outputsChangedEmitter.event;
    readonly onDidChangeSelection: Event<void> = this.selectionChangedEmitter.event;
    readonly onDidChangeViewState: Event<void> = this.viewStateChangedEmitter.event;

    /** Persistent per-editor sweep owner; survives inspector tab switches. */
    readonly parameterSweep = new NotebookParameterSweepController({
        getModel: () => this.modelRef,
        getSessionService: () => this.sessionService,
        isWorkspaceTrusted: () => this.isWorkspaceTrusted(),
        getDocumentKey: () => this.getDocumentKey(),
        captureSourceVersions: (model, handles) => this.captureSourceVersions(model, handles),
        listOutputs: (model, options) => this.resultsService.listOutputs(model as never, options),
        pinOutput: (record, overrides) => this.pinOutput(record, overrides)
    });

    /** Subscribe to output changes for one cell only; streaming a cell notifies only its handle. */
    onDidChangeOutputsForCell(cellHandle: number, listener: () => void): Disposable {
        return this.getCellEmitter(this.cellOutputsChangedEmitters, cellHandle).event(listener);
    }

    /** Subscribe to selection changes that affect one cell or its outputs. */
    onDidChangeSelectionForCell(cellHandle: number, listener: () => void): Disposable {
        return this.getCellEmitter(this.cellSelectionChangedEmitters, cellHandle).event(listener);
    }

    /** Subscribe to view-state changes that affect one cell. */
    onDidChangeViewStateForCell(cellHandle: number, listener: () => void): Disposable {
        return this.getCellEmitter(this.cellViewStateChangedEmitters, cellHandle).event(listener);
    }

    private getCellEmitter(map: Map<number, Emitter<void>>, cellHandle: number): Emitter<void> {
        let emitter = map.get(cellHandle);
        if (!emitter) {
            emitter = new Emitter<void>();
            map.set(cellHandle, emitter);
        }
        return emitter;
    }

    private emitOutputsChanged(cellHandle?: number): void {
        this.outputsChangedEmitter.fire();
        if (cellHandle !== undefined) {
            this.cellOutputsChangedEmitters.get(cellHandle)?.fire();
            return;
        }
        for (const emitter of this.cellOutputsChangedEmitters.values()) {
            emitter.fire();
        }
    }

    private emitSelectionChanged(affectedHandles: readonly (number | undefined)[] = []): void {
        this.selectionChangedEmitter.fire();
        const notified = new Set<number>();
        for (const handle of affectedHandles) {
            if (typeof handle !== 'number' || notified.has(handle)) {
                continue;
            }
            notified.add(handle);
            this.cellSelectionChangedEmitters.get(handle)?.fire();
        }
    }

    get model(): NotebookModel | undefined {
        return this.modelRef;
    }

    get editorNode(): HTMLElement | undefined {
        return this.editorNodeRef;
    }

    get selectedOutput(): SelectedWorkbenchOutput | undefined {
        return this.selected;
    }

    /** View-only code wrapping preference; never stored in the notebook. */
    get codeWrapping(): boolean {
        return this.codeWrappingEnabled;
    }

    setCodeWrapping(enabled: boolean): void {
        const next = enabled === true;
        if (next === this.codeWrappingEnabled) {
            return;
        }
        this.codeWrappingEnabled = next;
        persistCodeWrapping(next);
        this.viewStateChangedEmitter.fire();
        for (const emitter of this.cellViewStateChangedEmitters.values()) {
            emitter.fire();
        }
    }

    toggleCodeWrapping(): boolean {
        this.setCodeWrapping(!this.codeWrappingEnabled);
        return this.codeWrappingEnabled;
    }

    /** Whether a verified workspace artifact can be routed to Nuke Visualizer. */
    canOpenNotebookArtifact(): boolean {
        return canOpenNotebookArtifactInVisualizer(
            this.artifactService as unknown as VerifiedArtifactServiceLike | undefined,
            this.commandRegistry
        );
    }

    /** Explicitly verify and open one provenance-declared relative artifact in Visualizer. */
    async openNotebookArtifact(path: string): Promise<{ readonly ok: boolean; readonly message: string }> {
        let notebookUri: string | undefined;
        try {
            notebookUri = this.modelRef?.uri?.toString?.();
        } catch {
            notebookUri = undefined;
        }
        return openNotebookArtifactInVisualizer({
            path,
            ...(notebookUri ? { notebookUri } : {}),
            ...(this.artifactService ? { artifactService: this.artifactService as unknown as VerifiedArtifactServiceLike } : {}),
            ...(this.workspaceService ? { workspaceService: this.workspaceService } : {}),
            commandRegistry: this.commandRegistry
        });
    }

    /** Attach the live model and editor node for this editor instance. */
    attach(model: NotebookModel, editorNode: HTMLElement): void {
        if (this.disposed) {
            return;
        }
        if (this.modelRef === model && this.editorNodeRef === editorNode) {
            return;
        }
        this.detachModel();
        this.modelRef = model;
        this.editorNodeRef = editorNode;
        this.documentIdentity.syncModelSources(model as unknown as NotebookModelIdentityLike);
        this.parameterSweep.resetForModelChange();
        this.selected = undefined;
        this.outputsCache = undefined;
        this.outputsByCellCache = undefined;
        this.outputsDirty = true;
        this.dirtyOutputHandles.clear();
        this.selectedCellHandle = this.viewModel.selectedCell?.handle;
        this.cellSignature = '';
        this.layout.notifyNotebookChanged();

        this.unregisterRegistry = this.registry?.register(model, { controller: this.layout });

        pushDisposable(
            this.modelDisposables,
            model.onDidChangeContent((events) => this.handleModelContent(events))
        );
        if (typeof model.onContentChanged === 'function') {
            pushDisposable(
                this.modelDisposables,
                model.onContentChanged(() => {
                    if (this.modelRef === model) {
                        this.documentIdentity.syncModelSources(model as unknown as NotebookModelIdentityLike);
                    }
                })
            );
        }
        pushDisposable(
            this.modelDisposables,
            model.onDidDispose(() => this.handleModelDisposed(model))
        );
        pushDisposable(
            this.modelDisposables,
            model.onDidChangeReadOnly(() => this.invalidateOutputs())
        );
        pushDisposable(
            this.viewModelDisposables,
            this.viewModel.onDidChangeSelectedCell(() => {
                const nextHandle = this.viewModel.selectedCell?.handle;
                const previousHandle = this.selectedCellHandle;
                this.selectedCellHandle = nextHandle;
                this.emitSelectionChanged([previousHandle, nextHandle]);
            })
        );
        if (this.trustService?.onDidChangeWorkspaceTrust) {
            pushDisposable(
                this.modelDisposables,
                this.trustService.onDidChangeWorkspaceTrust(() => {
                    this.invalidateOutputs();
                })
            );
        }
        this.refreshCellListeners(model);
        this.invalidateOutputs();
    }

    private detachModel(): void {
        this.modelDisposables.dispose();
        this.modelDisposables = new DisposableCollection();
        this.viewModelDisposables.dispose();
        this.viewModelDisposables = new DisposableCollection();
        this.cellDisposables.dispose();
        this.cellDisposables = new DisposableCollection();
        this.unregisterRegistry?.();
        this.unregisterRegistry = undefined;
        this.modelRef = undefined;
        this.editorNodeRef = undefined;
        this.cellSignature = '';
        this.outputsCache = undefined;
        this.outputsByCellCache = undefined;
        this.outputsDirty = true;
        this.dirtyOutputHandles.clear();
        this.selected = undefined;
        this.selectedCellHandle = undefined;
        if (!this.disposed) {
            this.parameterSweep.resetForModelChange();
        }
    }

    private handleModelDisposed(model: NotebookModel): void {
        if (this.modelRef === model) {
            const previousOutputHandle = this.selected?.cellHandle;
            const previousCellHandle = this.selectedCellHandle;
            this.detachModel();
            this.emitOutputsChanged();
            this.emitSelectionChanged([previousOutputHandle, previousCellHandle]);
        }
    }

    private handleModelContent(events: readonly { readonly kind?: number; readonly index?: number }[]): void {
        const model = this.modelRef;
        if (!model) {
            return;
        }
        const contentEvents = events.filter(
            (event): event is { readonly kind: number; readonly index?: number } => typeof event.kind === 'number'
        );
        this.documentIdentity.applyModelContentEvents(model as unknown as NotebookModelIdentityLike, contentEvents);
        let refreshListeners = false;
        let invalidateAll = false;
        const affectedHandles = new Set<number>();
        for (const event of events) {
            if (typeof event.kind !== 'number') {
                continue;
            }
            if (event.kind === NotebookCellsChangeType.ModelChange || event.kind === NotebookCellsChangeType.Move) {
                refreshListeners = true;
                invalidateAll = true;
            } else if (
                event.kind === NotebookCellsChangeType.ChangeCellLanguage ||
                event.kind === NotebookCellsChangeType.ChangeCellMetadata
            ) {
                const cell = typeof event.index === 'number' ? model.cells[event.index] : undefined;
                if (cell) {
                    affectedHandles.add(cell.handle);
                } else {
                    invalidateAll = true;
                }
            }
            // Output and OutputItem changes are surfaced by the per-cell listeners in refreshCellListeners.
        }
        if (refreshListeners) {
            this.refreshCellListeners(model);
        }
        if (invalidateAll) {
            this.invalidateOutputs();
        } else {
            for (const handle of affectedHandles) {
                this.invalidateOutputs(handle);
            }
        }
    }

    private refreshCellListeners(model: NotebookModel): void {
        const cells = Array.isArray(model.cells) ? (model.cells as readonly NotebookCellModel[]) : [];
        const signature = cells.map((cell) => cell.handle).join(',');
        if (signature === this.cellSignature) {
            return;
        }
        this.cellDisposables.dispose();
        this.cellDisposables = new DisposableCollection();
        this.cellSignature = signature;
        for (const cell of cells) {
            const cellHandle = cell.handle;
            const candidate = cell as unknown as {
                onDidChangeOutputs?: (listener: () => void) => unknown;
                onDidChangeOutputItems?: (listener: () => void) => unknown;
                onDidChangeInternalMetadata?: (listener: () => void) => unknown;
                onDidChangeOutputVisibility?: (listener: () => void) => unknown;
            };
            try {
                if (typeof candidate.onDidChangeOutputs === 'function') {
                    pushDisposable(
                        this.cellDisposables,
                        candidate.onDidChangeOutputs(() => this.invalidateOutputs(cellHandle))
                    );
                }
                if (typeof candidate.onDidChangeOutputItems === 'function') {
                    pushDisposable(
                        this.cellDisposables,
                        candidate.onDidChangeOutputItems(() => this.invalidateOutputs(cellHandle))
                    );
                }
                if (typeof candidate.onDidChangeInternalMetadata === 'function') {
                    pushDisposable(
                        this.cellDisposables,
                        candidate.onDidChangeInternalMetadata(() => this.invalidateOutputs(cellHandle))
                    );
                }
                if (typeof candidate.onDidChangeOutputVisibility === 'function') {
                    pushDisposable(
                        this.cellDisposables,
                        candidate.onDidChangeOutputVisibility(() => this.emitOutputsChanged(cellHandle))
                    );
                }
            } catch {
                // Cell may be disposing while listeners attach.
            }
        }
    }

    private invalidateOutputs(cellHandle?: number): void {
        if (this.disposed) {
            return;
        }
        if (cellHandle !== undefined && this.outputsByCellCache) {
            this.dirtyOutputHandles.add(cellHandle);
            this.outputsCache = undefined;
            this.outputsDirty = true;
        } else {
            this.outputsDirty = true;
            this.outputsCache = undefined;
            this.outputsByCellCache = undefined;
            this.dirtyOutputHandles.clear();
        }
        if (cellHandle === undefined || !this.selected || this.selected.cellHandle === cellHandle) {
            this.validateSelectedOutput();
        }
        this.emitOutputsChanged(cellHandle);
    }

    private validateSelectedOutput(): void {
        if (!this.selected) {
            return;
        }
        const outputs = this.getOutputs();
        const exists = outputs.some(
            (record) =>
                record.cellHandle === this.selected?.cellHandle &&
                record.outputId === this.selected?.outputId &&
                record.documentKey === this.selected?.documentKey
        );
        if (!exists) {
            const previous = this.selected;
            this.selected = undefined;
            this.emitSelectionChanged([previous?.cellHandle]);
        }
    }

    /** Current workspace trust, conservatively false when unresolved. */
    isWorkspaceTrusted(): boolean {
        return this.trustService?.currentWorkspaceTrust === true;
    }

    private buildOutputsByCellCache(
        model: NotebookModel | undefined,
        records: readonly NotebookOutputRecord[]
    ): Map<number, NotebookOutputRecord[]> {
        const byCell = new Map<number, NotebookOutputRecord[]>();
        const cells = model && Array.isArray(model.cells) ? (model.cells as readonly NotebookCellModel[]) : [];
        for (const cell of cells) {
            byCell.set(cell.handle, []);
        }
        for (const record of records) {
            let list = byCell.get(record.cellHandle);
            if (!list) {
                list = [];
                byCell.set(record.cellHandle, list);
            }
            list.push(record);
        }
        return byCell;
    }

    private preserveCleanCellOutputs(
        fresh: Map<number, NotebookOutputRecord[]>,
        previous: Map<number, NotebookOutputRecord[]> | undefined,
        dirtyHandles: ReadonlySet<number>
    ): Map<number, NotebookOutputRecord[]> {
        if (!previous || dirtyHandles.size === 0) {
            return fresh;
        }
        for (const [handle, list] of previous) {
            if (dirtyHandles.has(handle)) {
                continue;
            }
            const nextList = fresh.get(handle);
            if (!nextList || nextList.length !== list.length) {
                continue;
            }
            let unchanged = true;
            for (let index = 0; index < list.length; index += 1) {
                const before = list[index];
                const after = nextList[index];
                if (
                    before.documentKey !== after.documentKey ||
                    before.cellHandle !== after.cellHandle ||
                    before.outputId !== after.outputId ||
                    before.primaryMime !== after.primaryMime ||
                    before.identity.revision !== after.identity.revision ||
                    before.identity.runId !== after.identity.runId ||
                    before.identity.executionGeneration !== after.identity.executionGeneration
                ) {
                    unchanged = false;
                    break;
                }
            }
            if (unchanged) {
                fresh.set(handle, list);
            }
        }
        return fresh;
    }

    /** Read the passive output records for this model, cached until an output changes. */
    getOutputs(): readonly NotebookOutputRecord[] {
        const model = this.modelRef;
        if (!model) {
            return EMPTY_OUTPUTS;
        }
        if (!this.outputsDirty && this.outputsCache) {
            if (!this.outputsByCellCache) {
                this.outputsByCellCache = this.buildOutputsByCellCache(model, this.outputsCache);
            }
            return this.outputsCache;
        }
        const previousByCell = this.outputsByCellCache;
        const dirtyHandles = new Set(this.dirtyOutputHandles);
        let records: NotebookOutputRecord[] = [];
        try {
            records = this.resultsService.listOutputs(model as never, { workspaceTrusted: this.isWorkspaceTrusted() });
        } catch {
            records = [];
        }
        this.outputsCache = records;
        this.outputsByCellCache = this.preserveCleanCellOutputs(this.buildOutputsByCellCache(model, records), previousByCell, dirtyHandles);
        this.dirtyOutputHandles.clear();
        this.outputsDirty = false;
        return records;
    }

    getOutputsForCell(cellHandle: number): readonly NotebookOutputRecord[] {
        const model = this.modelRef;
        if (!model) {
            return EMPTY_OUTPUTS;
        }
        const partialCacheUsable = this.outputsDirty && this.outputsByCellCache !== undefined && !this.dirtyOutputHandles.has(cellHandle);
        if (!partialCacheUsable) {
            if (this.outputsDirty || !this.outputsCache) {
                this.getOutputs();
            } else if (!this.outputsByCellCache) {
                this.outputsByCellCache = this.buildOutputsByCellCache(model, this.outputsCache);
            }
        }
        return this.outputsByCellCache?.get(cellHandle) ?? EMPTY_OUTPUTS;
    }

    getDocumentKey(): string | undefined {
        if (!this.modelRef) {
            return undefined;
        }
        try {
            return this.resultsService.getDocumentKey(this.modelRef as never);
        } catch {
            return undefined;
        }
    }

    getDocumentRevision(model: NotebookModel): number {
        return this.documentIdentity.getDocumentRevision(model as unknown as NotebookModelIdentityLike);
    }

    getCellSourceVersion(model: NotebookModel, handle: number): number {
        return this.documentIdentity.getCellSourceVersion(model as unknown as NotebookModelIdentityLike, handle);
    }

    /** Capture one detached per-model source-version view for the persistent sweep host. */
    captureSourceVersions(model: NotebookModel, handles: readonly number[]): SourceVersionSnapshotResult {
        if (this.disposed || this.modelRef !== model) {
            return Object.freeze({ ok: false, reason: 'disposed-handle' as const });
        }
        return this.documentIdentity.captureSourceVersions(model as unknown as NotebookModelIdentityLike, handles);
    }

    getEditorWidget(): NotebookEditorWidget | undefined {
        const model = this.modelRef;
        if (!model) {
            return undefined;
        }
        try {
            const editors = this.editorWidgetService?.getNotebookEditors?.() ?? [];
            const match = editors.find((editor) => editor.model === model && !editor.isDisposed);
            if (match) {
                return match;
            }
        } catch {
            // ignore lookup failures
        }
        return undefined;
    }

    getTargetDisplayName(): string | undefined {
        const model = this.modelRef;
        if (!model || !this.sessionService) {
            return undefined;
        }
        try {
            return this.sessionService.getSessionState(model.uri)?.target?.displayName;
        } catch {
            return undefined;
        }
    }

    selectOutput(cellHandle: number, outputId: string): void {
        const documentKey = this.getDocumentKey();
        if (!documentKey) {
            return;
        }
        if (
            this.selected &&
            this.selected.cellHandle === cellHandle &&
            this.selected.outputId === outputId &&
            this.selected.documentKey === documentKey
        ) {
            return;
        }
        const previous = this.selected;
        this.selected = { documentKey, cellHandle, outputId };
        this.emitSelectionChanged([previous?.cellHandle, cellHandle]);
    }

    selectCell(handle: number): void {
        const model = this.modelRef;
        if (!model) {
            return;
        }
        const cell = model.cells.find((candidate) => candidate.handle === handle);
        if (!cell) {
            return;
        }
        try {
            this.viewModel.setSelectedCell(cell, true);
        } catch {
            // ignore view model failure
        }
    }

    /** Reveal the cell in the notebook editor and activate the editor widget. */
    revealCell(handle: number): boolean {
        const model = this.modelRef;
        const cell = model?.cells.find((candidate) => candidate.handle === handle);
        if (!model || !cell) {
            return false;
        }
        try {
            this.viewModel.setSelectedCell(cell, true);
        } catch {
            return false;
        }
        const editor = this.getEditorWidget();
        if (editor && this.shell) {
            try {
                void this.shell.activateWidget(editor.id);
            } catch {
                // activation is best effort
            }
        }
        return true;
    }

    /** Select an output and reveal the inspector's selected-result view. */
    inspectOutput(cellHandle: number, outputId: string): void {
        this.selectOutput(cellHandle, outputId);
        this.layout.openInspectorTab('session');
    }

    /** Activate this notebook's editor after a view that inspects its kernel. */
    focusNotebook(): boolean {
        const editor = this.getEditorWidget();
        if (!editor || !this.shell) {
            return false;
        }
        try {
            void this.shell.activateWidget(editor.id);
            return true;
        } catch {
            return false;
        }
    }

    pinOutput(record: NotebookOutputRecord, overrides: PinOutputOverrides = {}): PinResult {
        const targetDisplayName = overrides.targetDisplayName ?? this.getTargetDisplayName();
        return this.resultsService.pinOutput(
            record,
            {
                ...overrides,
                ...(targetDisplayName ? { targetDisplayName } : {})
            },
            { workspaceTrusted: this.isWorkspaceTrusted() }
        );
    }

    unpinOutput(pinId: string): boolean {
        return this.resultsService.unpinOutput(pinId);
    }

    setActiveInspectorTab(tab: WorkbenchInspectorTab): void {
        this.layout.setActiveInspectorTab(tab);
    }

    togglePane(pane: WorkbenchPaneId): void {
        this.layout.togglePane(pane);
    }

    notify(message: string, kind: 'info' | 'warning' = 'info'): void {
        if (!this.messageService) {
            return;
        }
        try {
            if (kind === 'warning') {
                void this.messageService.warn(message);
            } else {
                void this.messageService.info(message);
            }
        } catch {
            // message service unavailable
        }
    }

    /** Open (or focus) the full Results dock for the current notebook. */
    async openResultsDock(): Promise<void> {
        try {
            if (this.modelRef) {
                const outputs = this.resultsService.setActiveNotebook(this.modelRef as never, {
                    workspaceTrusted: this.isWorkspaceTrusted()
                });
                this.outputsCache = outputs;
                this.outputsByCellCache = undefined;
                this.outputsDirty = false;
            }
        } catch {
            // fall through to widget creation
        }
        if (!this.widgetManager || !this.shell) {
            await this.commandRegistry.executeCommand(NOTEBOOK_COMMANDS.TOGGLE_RESULTS).catch(() => undefined);
            return;
        }
        try {
            const existing = this.widgetManager.tryGetWidget(NOTEBOOK_RESULTS_WIDGET_ID) as { isAttached?: boolean } | undefined;
            const widget =
                existing ??
                ((await this.widgetManager.getOrCreateWidget(NOTEBOOK_RESULTS_WIDGET_ID)) as unknown as { isAttached?: boolean });
            if (widget.isAttached !== true) {
                await this.shell.addWidget(widget as never, { area: 'right' });
            }
            if ('id' in widget && typeof (widget as { id?: unknown }).id === 'string') {
                await this.shell.activateWidget((widget as { id: string }).id);
            }
        } catch {
            await this.commandRegistry.executeCommand(NOTEBOOK_COMMANDS.TOGGLE_RESULTS).catch(() => undefined);
        }
    }

    /** Compare two refs and open the larger Results surface on the comparison. */
    async openComparison(baseline: ResultItemRef, latest: ResultItemRef): Promise<boolean> {
        const result = this.resultsService.compareRefs(baseline, latest);
        if (!result.ok) {
            this.notify(result.message, 'warning');
            return false;
        }
        await this.openResultsDock();
        return true;
    }

    dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        this.detachModel();
        this.parameterSweep.dispose();
        this.layout.dispose();
        this.outputsChangedEmitter.dispose();
        this.selectionChangedEmitter.dispose();
        this.viewStateChangedEmitter.dispose();
        for (const emitter of this.cellOutputsChangedEmitters.values()) {
            emitter.dispose();
        }
        for (const emitter of this.cellSelectionChangedEmitters.values()) {
            emitter.dispose();
        }
        for (const emitter of this.cellViewStateChangedEmitters.values()) {
            emitter.dispose();
        }
        this.cellOutputsChangedEmitters.clear();
        this.cellSelectionChangedEmitters.clear();
        this.cellViewStateChangedEmitters.clear();
    }
}
