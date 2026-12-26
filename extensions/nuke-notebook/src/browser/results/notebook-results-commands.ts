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
import { WorkspaceTrustService } from '@theia/workspace/lib/browser/workspace-trust-service';
import { NOTEBOOK_COMMANDS } from '../../common/notebook-commands';
import { NotebookSessionService } from '../notebook-session-service';
import type { NotebookOutputRecord, ResultItemRef } from './notebook-results-service';
import { NotebookResultsService } from './notebook-results-service';
import { NotebookArtifactService } from './notebook-artifact-service';
import type { OpenArtifactResult } from './notebook-artifact-service';
import { writeClipboardText } from './notebook-results-widget-model';
import {
    NOTEBOOK_RESULTS_WIDGET_ID,
    describeOutputKind,
    describeOutputForNotice,
    describeOutputRecord,
    describeOutputRecordDetail,
    describePinForNotice
} from './notebook-results-widget-model';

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
}

/** Inspect the shell's current widget for an active notebook editor and model. */
export function getActiveNotebookEditor(shell: Pick<ApplicationShell, 'currentWidget'> | undefined): NotebookEditorWidget | undefined {
    const widget = shell?.currentWidget;
    if (widget instanceof NotebookEditorWidget) {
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
        commands.registerCommand(NotebookResultsCommands.COPY_OUTPUT_TEXT, {
            execute: () => this.copyOutputText()
        });
        commands.registerCommand(NotebookResultsCommands.OPEN_ARTIFACT, {
            execute: (input?: unknown) => this.openArtifact(input)
        });
    }

    protected async isWorkspaceTrusted(): Promise<boolean> {
        const current = this.trustService?.currentWorkspaceTrust;
        if (typeof current === 'boolean') {
            return current;
        }
        try {
            return (await this.trustService?.getWorkspaceTrust?.()) === true;
        } catch {
            return false;
        }
    }

    protected async refreshActiveNotebookOutputs(): Promise<{ editor: NotebookEditorWidget; outputs: NotebookOutputRecord[] } | undefined> {
        const editor = getActiveNotebookEditor(this.shell);
        const model = editor?.model;
        if (!editor || !model) {
            return undefined;
        }
        const workspaceTrusted = await this.isWorkspaceTrusted();
        const outputs = this.resultsService.setActiveNotebook(model as any, { workspaceTrusted });
        return { editor, outputs };
    }

    protected targetDisplayName(editor: NotebookEditorWidget): string | undefined {
        const model = editor.model;
        if (!model) {
            return undefined;
        }
        try {
            return this.sessionService?.getSessionState(model.uri)?.target?.displayName;
        } catch {
            return undefined;
        }
    }

    protected async ensureResultsWidget(activate: boolean): Promise<void> {
        const existing = this.widgetManager.tryGetWidget(NOTEBOOK_RESULTS_WIDGET_ID) as ResultsWidgetLike | undefined;
        const widget =
            existing ?? ((await this.widgetManager.getOrCreateWidget(NOTEBOOK_RESULTS_WIDGET_ID)) as unknown as ResultsWidgetLike);
        if (widget.isAttached !== true) {
            await this.shell.addWidget(widget as any, { area: 'right' });
        }
        if (activate) {
            await this.shell.activateWidget(widget.id);
        }
    }

    /** Open, reveal or hide the Notebook Results widget for the active notebook. */
    async toggleResults(): Promise<boolean> {
        const active = await this.refreshActiveNotebookOutputs();
        if (!active) {
            await this.messageService.info('Open a notebook to view its results.');
            return false;
        }
        const existing = this.widgetManager.tryGetWidget(NOTEBOOK_RESULTS_WIDGET_ID) as ResultsWidgetLike | undefined;
        if (existing && existing.isAttached === true && existing.isVisible !== false) {
            const area = this.shell.getAreaFor?.(existing as any);
            const expanded = area === undefined || this.shell.isExpanded?.(area) !== false;
            if (expanded) {
                await this.shell.closeWidget(existing.id);
                return true;
            }
        }
        await this.ensureResultsWidget(true);
        return true;
    }

    /**
     * Open the results dock focused on one current output. Accepts an optional
     * identity-like input (for adjacent cell/output actions), revalidates it
     * against freshly listed outputs and never acts on stale identities.
     */
    async showOutputInResults(input?: unknown): Promise<boolean> {
        const active = await this.refreshActiveNotebookOutputs();
        if (!active) {
            await this.messageService.info('Open a notebook to view its results.');
            return false;
        }
        if (active.outputs.length === 0) {
            await this.messageService.info('This notebook has no cell outputs to show.', 'Run a cell and try again.');
            return false;
        }
        let chosen: NotebookOutputRecord | undefined;
        let candidates: readonly NotebookOutputRecord[] = active.outputs;
        if (input && typeof input === 'object' && !Array.isArray(input)) {
            const candidate = input as { documentKey?: unknown; cellHandle?: unknown; outputId?: unknown };
            if (
                typeof candidate.documentKey === 'string' &&
                typeof candidate.cellHandle === 'number' &&
                typeof candidate.outputId === 'string'
            ) {
                chosen = active.outputs.find(
                    (output) =>
                        output.documentKey === candidate.documentKey &&
                        output.cellHandle === candidate.cellHandle &&
                        output.outputId === candidate.outputId
                );
                if (!chosen) {
                    await this.messageService.warn('The selected output is no longer current; open the results dock and choose it again.');
                    return false;
                }
            } else if (typeof candidate.cellHandle === 'number') {
                candidates = active.outputs.filter((output) => output.cellHandle === candidate.cellHandle);
                if (candidates.length === 0) {
                    await this.messageService.info('This cell has no outputs to show.', 'Run the cell and try again.');
                    return false;
                }
            }
        }
        if (!chosen && candidates.length === 1) {
            chosen = candidates[0];
        }
        if (!chosen) {
            const picked = await this.quickPickService.show<ValueQuickPickItem<NotebookOutputRecord>>(this.outputPickItems(candidates), {
                title: 'Show Output in Results',
                placeholder: 'Choose a current notebook output to inspect in the results dock'
            });
            if (!picked) {
                return false;
            }
            chosen = picked.value;
        }
        const fresh = this.resultsService.getCurrentOutput(active.editor.model as any, chosen.cellHandle, chosen.outputId, {
            workspaceTrusted: await this.isWorkspaceTrusted()
        });
        if (!fresh || fresh.documentKey !== chosen.documentKey) {
            await this.messageService.warn('The selected output changed; open the results dock and choose it again.');
            return false;
        }
        await this.ensureResultsWidget(true);
        if (!this.resultsService.requestOutputFocus(fresh.identity)) {
            await this.messageService.warn('The selected output is no longer current.');
            return false;
        }
        return true;
    }

    protected outputPickItems(outputs: readonly NotebookOutputRecord[]): Array<ValueQuickPickItem<NotebookOutputRecord>> {
        return outputs.map((output) => ({
            label: describeOutputRecord(output),
            description: `${output.primaryMime} · ${describeOutputKind(output.projection)}`,
            detail: describeOutputRecordDetail(output),
            value: output
        }));
    }

    /** Pin one current notebook output; capacity/error feedback is explicit and no dirty state changes. */
    async pinOutput(): Promise<boolean> {
        const active = await this.refreshActiveNotebookOutputs();
        if (!active) {
            await this.messageService.info('Open a notebook to pin an output.');
            return false;
        }
        if (active.outputs.length === 0) {
            await this.messageService.info('This notebook has no cell outputs to pin.', 'Run a cell and try again.');
            return false;
        }
        const items = this.outputPickItems(active.outputs);
        const picked = await this.quickPickService.show<ValueQuickPickItem<NotebookOutputRecord>>(items, {
            title: 'Pin Output',
            placeholder: 'Choose a notebook output to freeze in memory (pins never modify the notebook)'
        });
        if (!picked) {
            return false;
        }
        const targetDisplayName = this.targetDisplayName(active.editor);
        const result = this.resultsService.pinOutput(picked.value, targetDisplayName ? { targetDisplayName } : {});
        if (!result.ok) {
            await this.messageService.warn(boundMessage(result.message));
            return false;
        }
        await this.messageService.info(
            boundMessage(
                `Pinned ${describeOutputForNotice(picked.value)}. Pins live in memory and never dirty the notebook; export or unpin when finished.`
            )
        );
        return true;
    }

    async unpinOutput(): Promise<boolean> {
        const pins = this.resultsService.listPins();
        if (pins.length === 0) {
            await this.messageService.info('No pinned outputs. Use Pin Output on a notebook cell result first.');
            return false;
        }
        const items: Array<ValueQuickPickItem<string>> = pins.map((pin) => ({
            label: pin.label,
            description: `${pin.detached ? 'Detached source · ' : ''}${pin.targetDisplayName ?? 'No target recorded'}`,
            detail: `${pin.mime}${pin.field ? ` · field ${pin.field}` : ''}${pin.units ? ` · ${pin.units}` : ''} · pinned ${new Date(pin.pinnedAt).toISOString()}`,
            value: pin.pinId
        }));
        const picked = await this.quickPickService.show<ValueQuickPickItem<string>>(items, {
            title: 'Unpin Output',
            placeholder: 'Choose a frozen pin to remove from memory'
        });
        if (!picked) {
            return false;
        }
        const selectedPin = pins.find((pin) => pin.pinId === picked.value);
        let description = selectedPin ? describePinForNotice(selectedPin) : 'pinned result';
        if (selectedPin) {
            try {
                description = describePinForNotice(selectedPin, this.resultsService.projectPin(selectedPin));
            } catch {
                description = describePinForNotice(selectedPin);
            }
        }
        const removed = this.resultsService.unpinOutput(picked.value);
        if (!removed) {
            await this.messageService.warn('The selected pin is no longer available.');
            return false;
        }
        await this.messageService.info(`Unpinned ${description}. The notebook was not modified.`);
        return true;
    }

    protected comparablePickItems(activeKey: string | undefined): Array<ValueQuickPickItem<ResultItemRef>> {
        const items = this.resultsService.listComparableItems(activeKey ?? '__pins_only__');
        return items.map((item) => ({
            label: `${item.ref.kind === 'pin' ? 'Pin' : 'Current output'}: ${item.label}`,
            description: `${item.mime}${item.source ? ` · cell ${item.source.cellHandle}` : ''}`,
            detail: summarizeComparableData(item.data, item.mime),
            value: item.ref
        }));
    }

    /** Compare two pins and/or current outputs; publishes the selection to the results dock. */
    async compareOutputs(): Promise<boolean> {
        const active = await this.refreshActiveNotebookOutputs();
        const activeKey = active ? this.resultsService.getActiveDocumentKey() : undefined;
        const items = this.comparablePickItems(activeKey);
        if (items.length < 2) {
            await this.messageService.info(
                'Compare needs at least two pins or current outputs. Pin or display another result, then run Compare Outputs again.'
            );
            return false;
        }
        const baseline = await this.quickPickService.show<ValueQuickPickItem<ResultItemRef>>(items, {
            title: 'Compare Outputs: Baseline',
            placeholder: 'Choose the baseline pin or current output'
        });
        if (!baseline) {
            return false;
        }
        const remaining = items.filter((item) => JSON.stringify(item.value) !== JSON.stringify(baseline.value));
        if (remaining.length === 0) {
            await this.messageService.info('Compare needs a second pin or output distinct from the baseline.');
            return false;
        }
        const latest = await this.quickPickService.show<ValueQuickPickItem<ResultItemRef>>(remaining, {
            title: 'Compare Outputs: Latest',
            placeholder: 'Choose the latest pin or current output'
        });
        if (!latest) {
            return false;
        }
        const compared = this.resultsService.compareRefs(baseline.value, latest.value);
        if (!compared.ok) {
            await this.messageService.warn(boundMessage(compared.message));
            return false;
        }
        await this.ensureResultsWidget(true);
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
        const active = await this.refreshActiveNotebookOutputs();
        const activeKey = active ? this.resultsService.getActiveDocumentKey() : undefined;
        const items = this.comparablePickItems(activeKey);
        if (items.length === 0) {
            await this.messageService.info('No notebook outputs or pins are available to copy.');
            return false;
        }
        const picked = await this.quickPickService.show<ValueQuickPickItem<ResultItemRef>>(items, {
            title: 'Copy Output Text',
            placeholder: 'Choose a pin or current output whose safe text preview should be copied'
        });
        if (!picked) {
            return false;
        }
        const copy = this.resultsService.getCopyTextForRef(picked.value);
        if (!copy) {
            await this.messageService.warn('This result has no safe plain-text preview to copy.');
            return false;
        }
        const clipboard = this.clipboard ?? new NotebookResultsClipboard();
        const copied = await clipboard.writeText(copy.text);
        if (!copied) {
            await this.messageService.warn('The clipboard is unavailable; no text was copied.');
            return false;
        }
        await this.messageService.info(
            copy.truncated
                ? `Copied the safe text preview for ${copy.mime} (shortened to the display limit).`
                : `Copied output text (${copy.mime}) to the clipboard.`
        );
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

function summarizeComparableData(data: unknown, mime: string): string {
    const bound = (text: string, limit = 160): string => (text.length > limit ? `${text.slice(0, limit - 3)}...` : text);
    if (typeof data === 'string') {
        return bound(data.replace(/\s+/g, ' ').trim());
    }
    if (data && typeof data === 'object') {
        const candidate = data as { items?: unknown };
        if (Array.isArray(candidate.items)) {
            const items = candidate.items as Array<{ mime?: unknown; data?: unknown }>;
            const primary = items.find((item) => item.mime === mime) ?? items[0];
            if (primary && typeof primary.data === 'string') {
                const text = primary.data.replace(/\s+/g, ' ').trim();
                return bound(`${String(primary.mime ?? mime)} · ${text}`, 200);
            }
        }
        try {
            return bound(JSON.stringify(data), 200);
        } catch {
            // fall through to MIME summary
        }
    }
    return mime;
}
