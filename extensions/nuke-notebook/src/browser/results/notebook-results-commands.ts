// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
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
 * Commands and widget toggling for notebook results, pins, comparisons,
 * safe text copy and verified workspace artifact routing.
 *
 * Commands never execute notebook cells and never mutate notebook content or
 * metadata. Pin/comparison state lives in memory; artifact opening goes
 * through {@link NotebookArtifactService} with an explicit allowlist and
 * preview-issued authorization.
 *
 * @module nuke-notebook/browser/results
 */

import { inject, injectable, optional } from '@theia/core/shared/inversify';
import { Command, CommandContribution, CommandRegistry } from '@theia/core/lib/common/command';
import { MessageService } from '@theia/core/lib/common/message-service';
import { QuickPickItem, QuickPickService } from '@theia/core/lib/common/quick-pick-service';
import { ApplicationShell, WidgetManager } from '@theia/core/lib/browser';
import { NotebookEditorWidget } from '@theia/notebook/lib/browser/notebook-editor-widget';
import { NotebookService } from '@theia/notebook/lib/browser/service/notebook-service';
import { WorkspaceTrustService } from '@theia/workspace/lib/browser/workspace-trust-service';
import { NOTEBOOK_COMMANDS } from '../../common/notebook-commands';
import { NotebookSessionService } from '../notebook-session-service';
import type { PinnedResult } from './notebook-results-pins';
import type { CopyTextResult, NotebookOutputRecord, ResultItemRef, ResultOutputIdentity } from './notebook-results-service';
import { resultRefKey } from './notebook-results-widget-model';
import { NotebookResultsService } from './notebook-results-service';
import { NotebookArtifactService } from './notebook-artifact-service';
import type { OpenArtifactResult } from './notebook-artifact-service';
import { writeClipboardText } from './notebook-results-widget-model';
import type { ResultPickerEntry } from './notebook-results-widget-model';
import {
    NOTEBOOK_RESULTS_WIDGET_ID,
    describeOutputForNotice,
    describeOutputPickerEntry,
    describePinForNotice,
    describePinPickerEntry
} from './notebook-results-widget-model';
import { resolveNotebookContextFromWidget, resolveSelectedNotebookWidget } from '../ux/notebook-active-context';

export namespace NotebookResultsCommands {
    export const TOGGLE_RESULTS: Command = {
        id: NOTEBOOK_COMMANDS.TOGGLE_RESULTS,
        label: 'Toggle Notebook Results',
        category: 'Notebook'
    };
    export const SHOW_OUTPUT_IN_RESULTS: Command = {
        id: NOTEBOOK_COMMANDS.SHOW_OUTPUT_IN_RESULTS,
        label: 'Show Output in Results',
        category: 'Notebook'
    };
    export const PIN_OUTPUT: Command = {
        id: NOTEBOOK_COMMANDS.PIN_OUTPUT,
        label: 'Pin Output',
        category: 'Notebook'
    };
    export const UNPIN_OUTPUT: Command = {
        id: NOTEBOOK_COMMANDS.UNPIN_OUTPUT,
        label: 'Unpin Output',
        category: 'Notebook'
    };
    export const COMPARE_OUTPUTS: Command = {
        id: NOTEBOOK_COMMANDS.COMPARE_OUTPUTS,
        label: 'Compare Outputs',
        category: 'Notebook'
    };
    export const COMPARE_REFERENCE_DATA: Command = {
        id: NOTEBOOK_COMMANDS.COMPARE_REFERENCE_DATA,
        label: 'Compare Reference Data',
        category: 'Notebook'
    };
    export const COPY_OUTPUT_TEXT: Command = {
        id: NOTEBOOK_COMMANDS.COPY_OUTPUT_TEXT,
        label: 'Copy Output Text',
        category: 'Notebook'
    };
    export const OPEN_ARTIFACT: Command = {
        id: NOTEBOOK_COMMANDS.OPEN_ARTIFACT,
        label: 'Open Verified Workspace Artifact',
        category: 'Notebook'
    };
}

/** Injectable guarded clipboard abstraction for Copy Output Text. */
@injectable()
export class NotebookResultsClipboard {
    async writeText(text: string): Promise<boolean> {
        return writeClipboardText(text);
    }
}

interface ValueQuickPickItem<T> extends QuickPickItem {
    readonly value: T;
}

interface ResultsWidgetLike {
    readonly id: string;
    readonly isAttached?: boolean;
    readonly isVisible?: boolean;
    /** Switch the Results dock to Compare → Reference with a fresh request token. */
    requestReferenceComparison?(): boolean;
    /** Switch a fresh ordinary comparison back to Compare → Outputs. */
    requestOutputComparisonFocus?(): boolean;
}

type ResultsModel = Parameters<NotebookResultsService['listOutputs']>[0];

interface LiveNotebookSelection {
    readonly widget: NotebookEditorWidget;
    readonly model: ResultsModel;
    readonly documentKey: string;
}

interface LiveNotebookState {
    readonly selection: LiveNotebookSelection;
    readonly outputs: NotebookOutputRecord[];
    readonly workspaceTrusted: boolean;
}

const STALE_OUTPUT_MESSAGE = 'This output changed. Choose it again.';
const REMOVED_PIN_MESSAGE = 'The selected pin is no longer available.';

function captureInvoker(): { focus?: (options?: { preventScroll?: boolean }) => void; isConnected?: boolean } | undefined {
    if (typeof document === 'undefined' || !document) {
        return undefined;
    }
    const active = (document as { activeElement?: unknown }).activeElement;
    if (!active || typeof active !== 'object' || typeof (active as { focus?: unknown }).focus !== 'function') {
        return undefined;
    }
    return active as { focus?: (options?: { preventScroll?: boolean }) => void; isConnected?: boolean };
}

function restoreInvoker(invoker: ReturnType<typeof captureInvoker>): void {
    if (!invoker || invoker.isConnected === false || typeof invoker.focus !== 'function') {
        return;
    }
    try {
        invoker.focus({ preventScroll: true });
    } catch {
        // Focus restoration is best effort.
    }
}

function pickerItem<T>(entry: ResultPickerEntry, value: T): ValueQuickPickItem<T> {
    return {
        label: entry.label,
        description: entry.description,
        detail: entry.preview ? `${entry.preview} · ${entry.detail}` : entry.detail,
        value
    };
}

function outputRefForRecord(record: NotebookOutputRecord): ResultItemRef {
    return {
        kind: 'output',
        documentKey: record.documentKey,
        cellHandle: record.cellHandle,
        outputId: record.outputId,
        identity: record.identity
    };
}

function readOptionalString(value: unknown): string | undefined {
    return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function readOptionalNumber(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Read a full identity-like command input; optional fields preserve field presence. */
function readFullIdentityInput(input: Record<string, unknown>): ResultOutputIdentity | undefined {
    const documentKey = typeof input.documentKey === 'string' && input.documentKey.length > 0 ? input.documentKey : undefined;
    const cellHandle = typeof input.cellHandle === 'number' && Number.isFinite(input.cellHandle) ? input.cellHandle : undefined;
    const outputId = typeof input.outputId === 'string' && input.outputId.length > 0 ? input.outputId : undefined;
    if (documentKey === undefined || cellHandle === undefined || outputId === undefined) {
        return undefined;
    }
    const cellId = readOptionalString(input.cellId);
    const runId = readOptionalString(input.runId);
    const executionGeneration = readOptionalNumber(input.executionGeneration);
    const revision = readOptionalNumber(input.revision);
    const payloadRevision = readOptionalString(input.payloadRevision);
    return {
        documentKey,
        cellHandle,
        outputId,
        ...(cellId !== undefined ? { cellId } : {}),
        ...(runId !== undefined ? { runId } : {}),
        ...(executionGeneration !== undefined ? { executionGeneration } : {}),
        ...(revision !== undefined ? { revision } : {}),
        ...(payloadRevision !== undefined ? { payloadRevision } : {})
    };
}

/** Inspect the shell's selected main widget for a live notebook editor and model. */
export function getActiveNotebookEditor(shell: Pick<ApplicationShell, 'currentWidget'> | undefined): NotebookEditorWidget | undefined {
    const widget = resolveSelectedNotebookWidget(shell as Parameters<typeof resolveSelectedNotebookWidget>[0]);
    if (widget instanceof NotebookEditorWidget && widget.isDisposed !== true && !!widget.model && Array.isArray(widget.model.cells)) {
        return widget;
    }
    return undefined;
}

const MAX_PIN_MESSAGE = 240;

function boundMessage(message: string): string {
    const singleLine = message.replace(/\s+/g, ' ').trim();
    return singleLine.length > MAX_PIN_MESSAGE ? `${singleLine.slice(0, MAX_PIN_MESSAGE - 3)}...` : singleLine;
}

@injectable()
export class NotebookResultsCommandContribution implements CommandContribution {
    @inject(NotebookResultsService)
    protected readonly resultsService: NotebookResultsService;

    @inject(ApplicationShell)
    protected readonly shell: ApplicationShell;

    @inject(WidgetManager)
    protected readonly widgetManager: WidgetManager;

    @inject(QuickPickService)
    protected readonly quickPickService: QuickPickService;

    @inject(MessageService)
    protected readonly messageService: MessageService;

    @inject(WorkspaceTrustService)
    protected readonly trustService: WorkspaceTrustService;

    @inject(NotebookArtifactService)
    protected readonly artifactService: NotebookArtifactService;

    @inject(NotebookSessionService)
    @optional()
    protected readonly sessionService?: NotebookSessionService;

    @inject(NotebookResultsClipboard)
    @optional()
    protected readonly clipboard?: NotebookResultsClipboard;

    @inject(NotebookService)
    @optional()
    protected readonly notebookService?: NotebookService;

    protected pendingResultsWidget?: Promise<ResultsWidgetLike>;
    protected pendingActivation?: { readonly id: string; readonly promise: Promise<void> };

    registerCommands(commands: CommandRegistry): void {
        commands.registerCommand(NotebookResultsCommands.TOGGLE_RESULTS, {
            execute: () => this.toggleResults()
        });
        commands.registerCommand(NotebookResultsCommands.SHOW_OUTPUT_IN_RESULTS, {
            execute: (input?: unknown) => this.showOutputInResults(input)
        });
        commands.registerCommand(NotebookResultsCommands.PIN_OUTPUT, {
            execute: () => this.pinOutput()
        });
        commands.registerCommand(NotebookResultsCommands.UNPIN_OUTPUT, {
            execute: () => this.unpinOutput()
        });
        commands.registerCommand(NotebookResultsCommands.COMPARE_OUTPUTS, {
            execute: () => this.compareOutputs()
        });
        commands.registerCommand(NotebookResultsCommands.COMPARE_REFERENCE_DATA, {
            execute: () => this.compareReferenceData()
        });
        commands.registerCommand(NotebookResultsCommands.COPY_OUTPUT_TEXT, {
            execute: () => this.copyOutputText()
        });
        commands.registerCommand(NotebookResultsCommands.OPEN_ARTIFACT, {
            execute: (input?: unknown) => this.openArtifact(input)
        });
    }

    protected async isWorkspaceTrusted(): Promise<boolean> {
        try {
            const resolved = await this.trustService?.getWorkspaceTrust?.();
            if (typeof resolved === 'boolean') {
                return resolved;
            }
        } catch {
            // fall through to the synchronously cached state
        }
        return this.trustService?.currentWorkspaceTrust === true;
    }

    protected async resolveSelectedNotebookSelection(): Promise<LiveNotebookSelection | undefined> {
        const widget = resolveSelectedNotebookWidget(this.shell as Parameters<typeof resolveSelectedNotebookWidget>[0]);
        if (!widget || !(widget instanceof NotebookEditorWidget) || widget.isDisposed === true) {
            return undefined;
        }
        let context: Awaited<ReturnType<typeof resolveNotebookContextFromWidget>>;
        try {
            context = await resolveNotebookContextFromWidget(widget, this.notebookService as never);
        } catch {
            return undefined;
        }
        if (!context) {
            return undefined;
        }
        // Re-resolve after a pending ready promise; a switch or close must fail safely.
        if (
            resolveSelectedNotebookWidget(this.shell as Parameters<typeof resolveSelectedNotebookWidget>[0]) !== widget ||
            (widget as { isDisposed?: boolean }).isDisposed === true
        ) {
            return undefined;
        }
        const model = context.model as unknown as ResultsModel;
        if (!this.resultsService.isModelLive(model)) {
            return undefined;
        }
        const widgetModel = (widget as unknown as { model?: unknown }).model;
        if (widgetModel !== undefined && widgetModel !== model) {
            return undefined;
        }
        let documentKey: string;
        try {
            documentKey = this.resultsService.getDocumentKey(model as never);
        } catch {
            return undefined;
        }
        return { widget, model, documentKey };
    }

    protected sameSelection(left: LiveNotebookSelection | undefined, right: LiveNotebookSelection | undefined): boolean {
        return !!left && !!right && left.widget === right.widget && left.model === right.model && left.documentKey === right.documentKey;
    }

    protected async revalidateSelection(selection: LiveNotebookSelection): Promise<LiveNotebookState | undefined> {
        const first = await this.resolveSelectedNotebookSelection();
        if (!this.sameSelection(first, selection)) {
            return undefined;
        }
        const workspaceTrusted = await this.isWorkspaceTrusted();
        const second = await this.resolveSelectedNotebookSelection();
        if (!this.sameSelection(second, selection) || !second || !this.resultsService.isModelLive(second.model)) {
            return undefined;
        }
        let outputs: NotebookOutputRecord[];
        try {
            outputs = this.resultsService.listOutputs(second.model as never, { workspaceTrusted });
        } catch {
            return undefined;
        }
        return { selection: second, outputs, workspaceTrusted };
    }

    protected async refreshLiveNotebookState(): Promise<LiveNotebookState | undefined> {
        const selection = await this.resolveSelectedNotebookSelection();
        if (!selection) {
            return undefined;
        }
        const workspaceTrusted = await this.isWorkspaceTrusted();
        const current = await this.resolveSelectedNotebookSelection();
        if (!this.sameSelection(current, selection) || !current || !this.resultsService.isModelLive(current.model)) {
            return undefined;
        }
        let outputs: NotebookOutputRecord[];
        try {
            outputs = this.resultsService.setActiveNotebook(current.model as never, { workspaceTrusted });
        } catch {
            return undefined;
        }
        return { selection: current, outputs, workspaceTrusted };
    }

    protected async validateSelectedIdentity(
        selection: LiveNotebookSelection,
        identity: ResultOutputIdentity
    ): Promise<{ selection: LiveNotebookSelection; record: NotebookOutputRecord; workspaceTrusted: boolean } | undefined> {
        const revalidated = await this.revalidateSelection(selection);
        if (!revalidated) {
            return undefined;
        }
        const record = this.resultsService.resolveOutputForModel(revalidated.selection.model as never, identity, {
            workspaceTrusted: revalidated.workspaceTrusted
        });
        if (!record) {
            return undefined;
        }
        return { selection: revalidated.selection, record, workspaceTrusted: revalidated.workspaceTrusted };
    }

    protected targetDisplayName(model: unknown): string | undefined {
        const uri = (model as { uri?: unknown } | undefined)?.uri;
        if (!uri) {
            return undefined;
        }
        try {
            return this.sessionService?.getSessionState(uri as never)?.target?.displayName;
        } catch {
            return undefined;
        }
    }

    protected ensureResultsWidgetAttached(): Promise<ResultsWidgetLike> {
        if (this.pendingResultsWidget) {
            return this.pendingResultsWidget;
        }
        let promise: Promise<ResultsWidgetLike>;
        promise = (async () => {
            const existing = this.widgetManager.tryGetWidget(NOTEBOOK_RESULTS_WIDGET_ID) as ResultsWidgetLike | undefined;
            const widget =
                existing ?? ((await this.widgetManager.getOrCreateWidget(NOTEBOOK_RESULTS_WIDGET_ID)) as unknown as ResultsWidgetLike);
            if (widget.isAttached !== true) {
                await this.shell.addWidget(widget as never, { area: 'right' });
            }
            return widget;
        })().finally(() => {
            if (this.pendingResultsWidget === promise) {
                this.pendingResultsWidget = undefined;
            }
        });
        this.pendingResultsWidget = promise;
        return promise;
    }

    protected async activateResultsWidget(widget: ResultsWidgetLike): Promise<void> {
        const active = (this.shell as unknown as { activeWidget?: { id?: string } }).activeWidget;
        if (active?.id === widget.id) {
            return;
        }
        if (this.pendingActivation && this.pendingActivation.id === widget.id) {
            await this.pendingActivation.promise;
            return;
        }
        let promise: Promise<void>;
        promise = Promise.resolve(this.shell.activateWidget(widget.id))
            .then(() => undefined)
            .finally(() => {
                if (this.pendingActivation?.promise === promise) {
                    this.pendingActivation = undefined;
                }
            });
        this.pendingActivation = { id: widget.id, promise };
        await promise;
    }

    protected async ensureResultsWidget(activate: boolean): Promise<ResultsWidgetLike> {
        const widget = await this.ensureResultsWidgetAttached();
        if (activate) {
            await this.activateResultsWidget(widget);
        }
        return widget;
    }

    /** Open, reveal or hide the Notebook Results widget for the selected main notebook. */
    async toggleResults(): Promise<boolean> {
        const existing = this.widgetManager.tryGetWidget(NOTEBOOK_RESULTS_WIDGET_ID) as ResultsWidgetLike | undefined;
        if (existing && existing.isAttached === true && existing.isVisible !== false) {
            const area = this.shell.getAreaFor?.(existing as never);
            const expanded = area === undefined || this.shell.isExpanded?.(area) !== false;
            if (expanded) {
                await this.shell.closeWidget(existing.id);
                return true;
            }
        }
        const state = await this.refreshLiveNotebookState();
        if (!state) {
            await this.messageService.info('Open a notebook in the main area to view its results.');
            return false;
        }
        try {
            await this.ensureResultsWidget(true);
        } catch {
            await this.messageService.warn('Notebook Results could not be opened. Try again.');
            return false;
        }
        return true;
    }

    /**
     * Open the results dock focused on one current output. Accepts an optional
     * full identity/cell input from inline actions, revalidates after every
     * async wait and never substitutes a new value reusing an output id.
     */
    async showOutputInResults(input?: unknown): Promise<boolean> {
        const invoker = captureInvoker();
        const state = await this.refreshLiveNotebookState();
        if (!state) {
            await this.messageService.info('Open a notebook in the main area to view its results.');
            restoreInvoker(invoker);
            return false;
        }
        let selection = state.selection;
        const outputs = state.outputs;
        let targetIdentity: ResultOutputIdentity | undefined;
        let cellFilter: number | undefined;
        let staleInput = false;
        if (input && typeof input === 'object' && !Array.isArray(input)) {
            const candidate = input as Record<string, unknown>;
            if (typeof candidate.cellHandle === 'number' && Number.isFinite(candidate.cellHandle)) {
                if (typeof candidate.outputId === 'string' && candidate.outputId.length > 0) {
                    if (typeof candidate.documentKey === 'string' && candidate.documentKey.length > 0) {
                        const identity = readFullIdentityInput(candidate);
                        if (!identity || identity.documentKey !== selection.documentKey) {
                            staleInput = true;
                        } else {
                            targetIdentity = identity;
                        }
                    } else {
                        const matches = outputs.filter(
                            (output) => output.cellHandle === candidate.cellHandle && output.outputId === candidate.outputId
                        );
                        if (matches.length !== 1) {
                            staleInput = true;
                        } else {
                            targetIdentity = matches[0].identity;
                        }
                    }
                } else {
                    cellFilter = candidate.cellHandle;
                }
            } else if (typeof candidate.documentKey === 'string' && candidate.documentKey.length > 0) {
                staleInput = true;
            }
        }
        if (staleInput) {
            await this.messageService.warn(STALE_OUTPUT_MESSAGE);
            restoreInvoker(invoker);
            return false;
        }
        if (targetIdentity) {
            const validated = await this.validateSelectedIdentity(selection, targetIdentity);
            if (!validated) {
                await this.messageService.warn(STALE_OUTPUT_MESSAGE);
                restoreInvoker(invoker);
                return false;
            }
            selection = validated.selection;
            targetIdentity = validated.record.identity;
        } else {
            const candidates = cellFilter !== undefined ? outputs.filter((output) => output.cellHandle === cellFilter) : outputs;
            if (candidates.length === 0) {
                if (outputs.length === 0) {
                    await this.messageService.info('This notebook has no cell outputs to show.', 'Run a cell and try again.');
                } else if (cellFilter !== undefined) {
                    await this.messageService.info('This cell has no outputs to show.', 'Run the cell and try again.');
                } else {
                    await this.messageService.info('This notebook has no cell outputs to show.', 'Run a cell and try again.');
                }
                restoreInvoker(invoker);
                return false;
            }
            let chosen: NotebookOutputRecord | undefined = candidates.length === 1 ? candidates[0] : undefined;
            if (!chosen) {
                const picked = await this.quickPickService.show<ValueQuickPickItem<NotebookOutputRecord>>(
                    this.outputPickItems(candidates),
                    {
                        title: 'Show Output in Results',
                        placeholder: 'Choose a current notebook output to inspect in the results dock'
                    }
                );
                if (!picked) {
                    restoreInvoker(invoker);
                    return false;
                }
                chosen = picked.value;
            }
            const validated = await this.validateSelectedIdentity(selection, chosen.identity);
            if (!validated) {
                await this.messageService.warn(STALE_OUTPUT_MESSAGE);
                restoreInvoker(invoker);
                return false;
            }
            selection = validated.selection;
            targetIdentity = validated.record.identity;
        }
        let widget: ResultsWidgetLike;
        try {
            widget = await this.ensureResultsWidgetAttached();
        } catch {
            await this.messageService.warn('Notebook Results could not be opened. Try again.');
            restoreInvoker(invoker);
            return false;
        }
        const afterAttach = await this.validateSelectedIdentity(selection, targetIdentity);
        if (!afterAttach) {
            await this.messageService.warn(STALE_OUTPUT_MESSAGE);
            restoreInvoker(invoker);
            return false;
        }
        selection = afterAttach.selection;
        targetIdentity = afterAttach.record.identity;
        try {
            await this.activateResultsWidget(widget);
        } catch {
            await this.messageService.warn('Notebook Results could not be opened. Try again.');
            restoreInvoker(invoker);
            return false;
        }
        const afterActivate = await this.validateSelectedIdentity(selection, targetIdentity);
        if (
            !afterActivate ||
            !this.resultsService.requestOutputFocus(afterActivate.record.identity, {
                workspaceTrusted: afterActivate.workspaceTrusted
            })
        ) {
            await this.messageService.warn(STALE_OUTPUT_MESSAGE);
            return false;
        }
        return true;
    }

    protected outputPickItems(outputs: readonly NotebookOutputRecord[]): Array<ValueQuickPickItem<NotebookOutputRecord>> {
        return outputs.map((output) => pickerItem(describeOutputPickerEntry(output), output));
    }

    /** Pin one current notebook output; capacity/error feedback is explicit and no dirty state changes. */
    async pinOutput(): Promise<boolean> {
        const invoker = captureInvoker();
        const state = await this.refreshLiveNotebookState();
        if (!state) {
            await this.messageService.info('Open a notebook in the main area to pin an output.');
            restoreInvoker(invoker);
            return false;
        }
        if (state.outputs.length === 0) {
            await this.messageService.info('This notebook has no cell outputs to pin.', 'Run a cell and try again.');
            restoreInvoker(invoker);
            return false;
        }
        const items = this.outputPickItems(state.outputs);
        const picked = await this.quickPickService.show<ValueQuickPickItem<NotebookOutputRecord>>(items, {
            title: 'Pin Output',
            placeholder: 'Choose a notebook output to freeze in memory (pins never modify the notebook)'
        });
        if (!picked) {
            restoreInvoker(invoker);
            return false;
        }
        const validated = await this.validateSelectedIdentity(state.selection, picked.value.identity);
        if (!validated) {
            await this.messageService.warn(STALE_OUTPUT_MESSAGE);
            restoreInvoker(invoker);
            return false;
        }
        const targetDisplayName = this.targetDisplayName(validated.selection.model);
        const result = this.resultsService.pinOutput(validated.record, targetDisplayName ? { targetDisplayName } : {}, {
            workspaceTrusted: validated.workspaceTrusted
        });
        if (!result.ok) {
            await this.messageService.warn(boundMessage(result.message));
            restoreInvoker(invoker);
            return false;
        }
        await this.messageService.info(
            boundMessage(
                `Pinned ${describeOutputForNotice(validated.record)}. Pins live in memory and never dirty the notebook; export or unpin when finished.`
            )
        );
        restoreInvoker(invoker);
        return true;
    }

    protected pinPickItems(pins: readonly PinnedResult[], workspaceTrusted: boolean): Array<ValueQuickPickItem<string>> {
        return pins.map((pin) => {
            let projection;
            try {
                projection = this.resultsService.projectPin(pin, { workspaceTrusted });
            } catch {
                projection = undefined;
            }
            const entry = describePinPickerEntry(pin, projection);
            const detail = `${entry.preview ? `${entry.preview} · ` : ''}${entry.detail}${pin.detached ? ' · Source detached' : ''}`;
            return { label: entry.label, description: entry.description, detail, value: pin.pinId };
        });
    }

    async unpinOutput(): Promise<boolean> {
        const invoker = captureInvoker();
        const workspaceTrusted = await this.isWorkspaceTrusted();
        const pins = this.resultsService.listPins();
        if (pins.length === 0) {
            await this.messageService.info('No pinned outputs. Use Pin Output on a notebook cell result first.');
            restoreInvoker(invoker);
            return false;
        }
        const items = this.pinPickItems(pins, workspaceTrusted);
        const picked = await this.quickPickService.show<ValueQuickPickItem<string>>(items, {
            title: 'Unpin Output',
            placeholder: 'Choose a frozen pin to remove from memory'
        });
        if (!picked) {
            restoreInvoker(invoker);
            return false;
        }
        const selectedPin = this.resultsService.getPin(picked.value);
        if (!selectedPin) {
            await this.messageService.warn(REMOVED_PIN_MESSAGE);
            restoreInvoker(invoker);
            return false;
        }
        let description = describePinForNotice(selectedPin);
        try {
            const latestTrust = await this.isWorkspaceTrusted();
            description = describePinForNotice(selectedPin, this.resultsService.projectPin(selectedPin, { workspaceTrusted: latestTrust }));
        } catch {
            description = describePinForNotice(selectedPin);
        }
        const removed = this.resultsService.unpinOutput(picked.value);
        if (!removed) {
            await this.messageService.warn(REMOVED_PIN_MESSAGE);
            restoreInvoker(invoker);
            return false;
        }
        await this.messageService.info(`Unpinned ${description}. The notebook was not modified.`);
        restoreInvoker(invoker);
        return true;
    }

    protected comparablePickItems(
        pins: readonly PinnedResult[],
        outputs: readonly NotebookOutputRecord[],
        workspaceTrusted: boolean
    ): Array<ValueQuickPickItem<ResultItemRef>> {
        const items: Array<ValueQuickPickItem<ResultItemRef>> = [];
        for (const pin of pins) {
            let projection;
            try {
                projection = this.resultsService.projectPin(pin, { workspaceTrusted });
            } catch {
                projection = undefined;
            }
            items.push(pickerItem(describePinPickerEntry(pin, projection), { kind: 'pin', pinId: pin.pinId }));
        }
        for (const output of outputs) {
            items.push(pickerItem(describeOutputPickerEntry(output), outputRefForRecord(output)));
        }
        return items;
    }

    protected async collectComparableChoices(): Promise<{
        readonly items: Array<ValueQuickPickItem<ResultItemRef>>;
        readonly selections: Map<string, LiveNotebookSelection>;
        readonly workspaceTrusted: boolean;
    }> {
        const workspaceTrusted = await this.isWorkspaceTrusted();
        const selection = await this.resolveSelectedNotebookSelection();
        let outputs: NotebookOutputRecord[] = [];
        if (selection && this.resultsService.isModelLive(selection.model)) {
            try {
                outputs = this.resultsService.listOutputs(selection.model as never, { workspaceTrusted });
            } catch {
                outputs = [];
            }
        }
        const pins = [...this.resultsService.listPins()];
        const selections = new Map<string, LiveNotebookSelection>();
        if (selection) {
            for (const output of outputs) {
                selections.set(resultRefKey(outputRefForRecord(output)), selection);
            }
        }
        return {
            items: this.comparablePickItems(pins, outputs, workspaceTrusted),
            selections,
            workspaceTrusted
        };
    }

    protected async validateChoice(
        ref: ResultItemRef,
        selectionForOutput: LiveNotebookSelection | undefined
    ): Promise<
        | {
              readonly ref: ResultItemRef;
              readonly selection?: LiveNotebookSelection;
              readonly record?: NotebookOutputRecord;
              readonly workspaceTrusted: boolean;
          }
        | undefined
    > {
        const workspaceTrusted = await this.isWorkspaceTrusted();
        if (ref.kind === 'pin') {
            if (!this.resultsService.getPin(ref.pinId)) {
                return undefined;
            }
            return { ref, workspaceTrusted };
        }
        if (!selectionForOutput || !ref.identity) {
            return undefined;
        }
        const revalidated = await this.revalidateSelection(selectionForOutput);
        if (!revalidated) {
            return undefined;
        }
        const record = this.resultsService.resolveOutputForModel(revalidated.selection.model as never, ref.identity, {
            workspaceTrusted: revalidated.workspaceTrusted
        });
        if (!record) {
            return undefined;
        }
        return {
            ref: outputRefForRecord(record),
            selection: revalidated.selection,
            record,
            workspaceTrusted: revalidated.workspaceTrusted
        };
    }

    protected staleChoiceMessage(ref: ResultItemRef): string {
        return ref.kind === 'pin' ? REMOVED_PIN_MESSAGE : STALE_OUTPUT_MESSAGE;
    }

    /**
     * Open or reveal the Results dock in Compare → Reference without requiring
     * an open notebook, outputs, pins or a kernel. The dock owns the trust gate
     * and the Reference session; this command only selects the mode.
     */
    async compareReferenceData(): Promise<boolean> {
        const invoker = captureInvoker();
        let widget: ResultsWidgetLike;
        try {
            widget = await this.ensureResultsWidget(true);
        } catch {
            await this.messageService.warn('Notebook Results could not be opened. Try again.');
            restoreInvoker(invoker);
            return false;
        }
        const requested = typeof widget.requestReferenceComparison === 'function' ? widget.requestReferenceComparison() : false;
        if (!requested || widget.isAttached === false) {
            await this.messageService.warn('Notebook Results could not be opened. Try again.');
            restoreInvoker(invoker);
            return false;
        }
        restoreInvoker(invoker);
        return true;
    }

    /** Compare two pins and/or current outputs; publishes the selection to the results dock. */
    async compareOutputs(): Promise<boolean> {
        const invoker = captureInvoker();
        let choices = await this.collectComparableChoices();
        if (choices.items.length < 2) {
            await this.messageService.info(
                'Compare needs at least two pins or current outputs. Pin or display another result, then run Compare Outputs again.'
            );
            restoreInvoker(invoker);
            return false;
        }
        const baseline = await this.quickPickService.show<ValueQuickPickItem<ResultItemRef>>(choices.items, {
            title: 'Compare Outputs: Baseline',
            placeholder: 'Choose the baseline pin or current output'
        });
        if (!baseline) {
            restoreInvoker(invoker);
            return false;
        }
        let baselineRef = baseline.value;
        let baselineSelection = choices.selections.get(resultRefKey(baselineRef));
        const baselineBefore = await this.validateChoice(baselineRef, baselineSelection);
        if (!baselineBefore) {
            await this.messageService.warn(this.staleChoiceMessage(baselineRef));
            restoreInvoker(invoker);
            return false;
        }
        baselineRef = baselineBefore.ref;
        baselineSelection = baselineBefore.selection ?? baselineSelection;

        choices = await this.collectComparableChoices();
        const remaining = choices.items.filter((item) => resultRefKey(item.value) !== resultRefKey(baselineRef));
        if (remaining.length === 0) {
            await this.messageService.info('Compare needs a second pin or output distinct from the baseline.');
            restoreInvoker(invoker);
            return false;
        }
        const latest = await this.quickPickService.show<ValueQuickPickItem<ResultItemRef>>(remaining, {
            title: 'Compare Outputs: Latest',
            placeholder: 'Choose the latest pin or current output'
        });
        if (!latest) {
            restoreInvoker(invoker);
            return false;
        }
        let latestRef = latest.value;
        const latestSelection = choices.selections.get(resultRefKey(latestRef));

        // Recheck the baseline after the second choice, then the latest choice.
        const baselineAfter = await this.validateChoice(baselineRef, baselineSelection);
        if (!baselineAfter) {
            await this.messageService.warn(this.staleChoiceMessage(baselineRef));
            restoreInvoker(invoker);
            return false;
        }
        baselineRef = baselineAfter.ref;
        const latestAfter = await this.validateChoice(latestRef, latestSelection);
        if (!latestAfter) {
            await this.messageService.warn(this.staleChoiceMessage(latestRef));
            restoreInvoker(invoker);
            return false;
        }
        latestRef = latestAfter.ref;

        let widget: ResultsWidgetLike;
        try {
            widget = await this.ensureResultsWidgetAttached();
        } catch {
            await this.messageService.warn('Notebook Results could not be opened. Try again.');
            restoreInvoker(invoker);
            return false;
        }
        const baselineAfterWait = await this.validateChoice(baselineRef, baselineAfter.selection ?? baselineSelection);
        if (!baselineAfterWait) {
            await this.messageService.warn(this.staleChoiceMessage(baselineRef));
            restoreInvoker(invoker);
            return false;
        }
        baselineRef = baselineAfterWait.ref;
        const latestAfterWait = await this.validateChoice(latestRef, latestAfter.selection ?? latestSelection);
        if (!latestAfterWait) {
            await this.messageService.warn(this.staleChoiceMessage(latestRef));
            restoreInvoker(invoker);
            return false;
        }
        latestRef = latestAfterWait.ref;
        const compared = this.resultsService.compareRefs(baselineRef, latestRef, {
            workspaceTrusted: latestAfterWait.workspaceTrusted
        });
        if (!compared.ok) {
            await this.messageService.warn(boundMessage(compared.message));
            restoreInvoker(invoker);
            return false;
        }
        try {
            await this.activateResultsWidget(widget);
        } catch {
            await this.messageService.warn('Notebook Results could not be opened. Try again.');
            return false;
        }
        if (this.resultsService.getCurrentComparison() !== compared.request) {
            await this.messageService.warn(
                baselineRef.kind === 'pin' || latestRef.kind === 'pin' ? REMOVED_PIN_MESSAGE : STALE_OUTPUT_MESSAGE
            );
            return false;
        }
        if (typeof widget.requestOutputComparisonFocus === 'function') {
            widget.requestOutputComparisonFocus();
        }
        if (!compared.comparison.compatible) {
            const reasons = compared.comparison.reasons
                .slice(0, 4)
                .map((reason) => boundMessage(reason))
                .join('; ');
            await this.messageService.warn(
                boundMessage(`Results are not directly comparable side by side: ${reasons || 'compatibility data is unavailable.'}`)
            );
            return true;
        }
        await this.messageService.info(
            'Comparison ready in Notebook Results. Differences are descriptive only; no statistical significance is inferred.'
        );
        return true;
    }

    /** Copy safe plain-text/stream preview for a pin or output. */
    async copyOutputText(): Promise<boolean> {
        const invoker = captureInvoker();
        const choices = await this.collectComparableChoices();
        if (choices.items.length === 0) {
            await this.messageService.info('No notebook outputs or pins are available to copy.');
            restoreInvoker(invoker);
            return false;
        }
        const picked = await this.quickPickService.show<ValueQuickPickItem<ResultItemRef>>(choices.items, {
            title: 'Copy Output Text',
            placeholder: 'Choose a pin or current output whose safe text preview should be copied'
        });
        if (!picked) {
            restoreInvoker(invoker);
            return false;
        }
        const validated = await this.validateChoice(picked.value, choices.selections.get(resultRefKey(picked.value)));
        if (!validated) {
            await this.messageService.warn(this.staleChoiceMessage(picked.value));
            restoreInvoker(invoker);
            return false;
        }
        let copy: CopyTextResult | undefined;
        if (validated.ref.kind === 'pin') {
            const pin = this.resultsService.getPin(validated.ref.pinId);
            copy = pin ? this.resultsService.getCopyTextForPin(pin) : undefined;
        } else {
            copy = validated.record ? this.resultsService.getCopyTextForOutput(validated.record) : undefined;
        }
        if (!copy) {
            await this.messageService.warn('This result has no safe plain-text preview to copy.');
            restoreInvoker(invoker);
            return false;
        }
        const clipboard = this.clipboard ?? new NotebookResultsClipboard();
        const copied = await clipboard.writeText(copy.text);
        if (!copied) {
            await this.messageService.warn('The clipboard is unavailable; no text was copied.');
            restoreInvoker(invoker);
            return false;
        }
        await this.messageService.info(
            copy.truncated
                ? `Copied the safe text preview for ${copy.mime} (shortened to the display limit).`
                : `Copied output text (${copy.mime}) to the clipboard.`
        );
        restoreInvoker(invoker);
        return true;
    }

    /** Route an explicitly authorized workspace artifact action through the verified service. */
    async openArtifact(input: unknown): Promise<OpenArtifactResult> {
        const result = await this.artifactService.openArtifactRequest(input);
        if (!result.ok) {
            await this.messageService.warn(boundMessage(result.message));
        }
        return result;
    }
}
