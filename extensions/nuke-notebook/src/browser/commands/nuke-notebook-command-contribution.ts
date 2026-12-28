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
 * Notebook UX commands: creation, environment picker/readiness and install
 * confirmation, session list, lifecycle controls, outline and error
 * navigation, and section execution.
 *
 * Handlers resolve the active notebook at execution time so disposed models
 * are never captured. Results/outputs/pin commands are owned by the results
 * workflow and are intentionally not registered here.
 *
 * @module nuke-notebook/browser/commands
 */

import { injectable, inject, optional } from '@theia/core/shared/inversify';
import { Command, CommandContribution, CommandRegistry, MenuContribution, MenuModelRegistry, URI } from '@theia/core/lib/common';
import { MessageService } from '@theia/core/lib/common/message-service';
import { QuickPickItem, QuickPickSeparator, QuickPickService } from '@theia/core/lib/common/quick-pick-service';
import { ApplicationShell, WidgetManager } from '@theia/core/lib/browser';
import { NOTEBOOK_INTERFACE_PREFERENCE, NukeNotebookPreferences, resolveNotebookInterfaceMode } from '../notebook-workbench-preferences';
import { NOTEBOOK_OUTLINE_WIDGET_ID } from '../outline/notebook-outline-constants';
import { CommonMenus } from '@theia/core/lib/browser/common-menus';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import { NotebookOpenHandler } from '@theia/notebook/lib/browser/notebook-open-handler';
import { NotebookService } from '@theia/notebook/lib/browser/service/notebook-service';
import type { NotebookCellModel } from '@theia/notebook/lib/browser/view-model/notebook-cell-model';
import { EnvironmentActionsHelper } from 'nuke-core/lib/browser/services';
import { NukeCoreCommands } from 'nuke-core/lib/browser/commands/nuke-core-commands';
import type { NotebookReadiness, PythonTargetRef, TargetedInstallPlan } from 'nuke-core/lib/common/python-target-protocol';

import { NOTEBOOK_COMMANDS, NOTEBOOK_LABELS } from '../../common/notebook-commands';
import { NOTEBOOK_VIEW_TYPE } from '../../common/nuke-notebook-protocol';
import type { NotebookError } from '../../common/nuke-notebook-protocol';
import { createNotebookError, isNotebookError } from '../../common/notebook-errors';
import { getModelId } from '../notebook-document-identity';
import { NotebookSessionService } from '../notebook-session-service';
import type { NotebookSessionState, NotebookSessionSummary, NotebookTargetReadinessRow } from '../notebook-session-service';
import { NotebookKernelController } from '../kernel/kernel-controller';
import { buildNotebookOutline, pruneCollapsedKeys } from '../results/notebook-outline-model';
import type { OutlineCellLike } from '../results/notebook-outline-model';
import {
    ENVIRONMENT_PICKER_PLACEHOLDER,
    buildEnvironmentPickerModel,
    buildEnvironmentPickerItems,
    createPickerInstance,
    formatPickerReadinessText,
    isSamePickerInstance,
    resolvePickerReadinessState
} from '../ux/notebook-environment-picker-model';
import type {
    EnvironmentPickerModel,
    EnvironmentPickerRow,
    PickerInstance,
    PickerReadinessState
} from '../ux/notebook-environment-picker-model';
import { buildInstallPreviewModel } from '../ux/notebook-install-preview';
import { restartDisabledReason } from '../ux/notebook-restart';
import type { InstallPreviewModel } from '../ux/notebook-install-preview';
import { buildSessionActionItems, buildSessionListModel } from '../ux/notebook-session-list-model';
import type { SessionActionItem, SessionListEntry } from '../ux/notebook-session-list-model';
import { NotebookCreationService } from '../ux/notebook-creation-service';
import { getSelectedCellHandle, resolveSelectedNotebookContext } from '../ux/notebook-active-context';
import type { ActiveNotebookContext } from '../ux/notebook-active-context';
import {
    buildOutlinePickerRows,
    deriveCellStates,
    findCellWithState,
    outlineHeadingKeys,
    resolveRunSectionHandles,
    toOutlineCells
} from '../ux/notebook-outline-navigation';
import type { NavigationCellLike, NavigationSessionStateLike } from '../ux/notebook-outline-navigation';
import { NOTEBOOK_COMMAND_LABELS, NOTEBOOK_UX_COMMAND_KEYS } from '../ux/notebook-command-labels';
import { readNotebookInterfaceMode } from '../editor/notebook-interface-mode';
import { NotebookWorkbenchRegistry } from '../workbench/notebook-workbench-registry';
import { canOpenNotebookInJupyterLab } from '../workbench/notebook-compatibility-guidance';

/** Commands registered by this contribution, with their user-visible labels. */
export const NOTEBOOK_UX_COMMANDS: readonly Command[] = NOTEBOOK_UX_COMMAND_KEYS.map((key) => ({
    id: NOTEBOOK_COMMANDS[key],
    label: NOTEBOOK_COMMAND_LABELS[key],
    category: NOTEBOOK_LABELS.PRODUCT_NAME
}));

type EnvironmentPickValue =
    | { readonly kind: 'target'; readonly target: PythonTargetRef; readonly row: EnvironmentPickerRow; readonly instance: PickerInstance }
    | { readonly kind: 'refresh'; readonly instance: PickerInstance }
    | { readonly kind: 'create'; readonly instance: PickerInstance };

type EnvironmentQuickPickItem = QuickPickItem & { readonly value: EnvironmentPickValue };

type InstallSupportOutcome = 'reselect' | 'ready' | 'failed' | 'cancelled' | 'busy';

type SessionQuickPickItem = QuickPickItem & {
    readonly value:
        { readonly kind: 'session'; readonly entry: SessionListEntry } | { readonly kind: 'action'; readonly action: SessionActionItem };
};

type OutlinePickValue =
    { readonly kind: 'row'; readonly handle: number } | { readonly kind: 'collapse-all' } | { readonly kind: 'expand-all' };

/** Normalize and bound user-facing text. */
export function boundedNotebookText(value: unknown, maxLength = 240): string {
    const raw = typeof value === 'string' ? value : value instanceof Error ? value.message : '';
    const normalized = raw.replace(/\s+/g, ' ').trim();
    if (normalized.length <= maxLength) {
        return normalized;
    }
    return `${normalized.slice(0, Math.max(0, maxLength - 3))}...`;
}

function boundedFailureMessage(fallback: string, error: unknown): string {
    if (isNotebookError(error)) {
        return boundedNotebookText(error.message, 360);
    }
    const detail = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
    const boundedDetail = boundedNotebookText(detail, 200);
    return boundedNotebookText(boundedDetail ? `${fallback} ${boundedDetail}` : fallback, 360);
}

function commandErrorFrom(error: unknown): NotebookError {
    if (isNotebookError(error)) {
        return error;
    }
    const detail = error instanceof Error ? error.message : typeof error === 'string' ? error : undefined;
    return createNotebookError('transportLost', detail);
}

function parseQuotedArguments(command: string): string[] {
    const args: string[] = [];
    let current = '';
    let quote = '';
    for (let index = 0; index < command.length; index++) {
        const character = command[index];
        if (quote) {
            if (character === quote) {
                quote = '';
            } else {
                current += character;
            }
            continue;
        }
        if (character === '"' || character === "'") {
            quote = character;
            continue;
        }
        if (/\s/.test(character)) {
            if (current) {
                args.push(current);
                current = '';
            }
            continue;
        }
        current += character;
    }
    if (current) {
        args.push(current);
    }
    return args;
}

function outlineDocumentKey(context: ActiveNotebookContext): string {
    return `${context.uri.toString()}#${getModelId(context.model)}`;
}

function readinessMatchesTarget(target: PythonTargetRef, readiness: NotebookReadiness | undefined): readiness is NotebookReadiness {
    return !!readiness && readiness.targetId === target.id && readiness.revision === target.revision;
}

@injectable()
export class NukeNotebookCommandContribution implements CommandContribution, MenuContribution {
    @inject(ApplicationShell)
    protected readonly shell: ApplicationShell;

    @inject(NotebookSessionService)
    protected readonly session: NotebookSessionService;

    @inject(NotebookKernelController)
    protected readonly kernelController: NotebookKernelController;

    @inject(NotebookService)
    protected readonly notebookService: NotebookService;

    @inject(NotebookOpenHandler)
    protected readonly notebookOpenHandler: NotebookOpenHandler;

    @inject(CommandRegistry)
    protected readonly commandRegistry: CommandRegistry;

    @inject(MessageService)
    protected readonly messageService: MessageService;

    @inject(QuickPickService)
    protected readonly quickPick: QuickPickService;

    @inject(NotebookCreationService)
    protected readonly creationService: NotebookCreationService;

    @inject(WorkspaceService)
    protected readonly workspaceService: WorkspaceService;

    @inject(EnvironmentActionsHelper)
    protected readonly envActions: EnvironmentActionsHelper;

    @inject(NukeNotebookPreferences)
    @optional()
    protected readonly preferences?: NukeNotebookPreferences;

    @inject(WidgetManager)
    @optional()
    protected readonly widgetManager?: WidgetManager;

    @inject(NotebookWorkbenchRegistry)
    @optional()
    protected readonly workbenchRegistry?: NotebookWorkbenchRegistry;

    /** Last notebook-environment choice per notebook URI, used to order the picker. */
    protected readonly previousTargetsByUri = new Map<string, string>();

    /** In-memory outline collapse keys per workspace/model id; not persisted. */
    protected readonly collapsedOutlineKeys = new Map<string, Set<string>>();

    /** Request keys of installs currently running in terminals. */
    protected readonly pendingInstalls = new Set<string>();

    /** Clock used for session elapsed time; overridable in tests. */
    protected readonly now: () => number = () => Date.now();

    registerCommands(commands: CommandRegistry): void {
        for (const command of NOTEBOOK_UX_COMMANDS) {
            commands.registerCommand(command, {
                execute: (...args: unknown[]) => this.executeNotebookCommand(command.id, args[0])
            });
        }
    }

    registerMenus(menus: MenuModelRegistry): void {
        menus.registerMenuAction(CommonMenus.FILE_NEW_TEXT, {
            commandId: NOTEBOOK_COMMANDS.NEW_JUPYTER_NOTEBOOK,
            label: NOTEBOOK_COMMAND_LABELS.NEW_JUPYTER_NOTEBOOK,
            order: 'a2'
        });
    }

    protected executeNotebookCommand(id: string, argument?: unknown): Promise<void> {
        switch (id) {
            case NOTEBOOK_COMMANDS.NEW_JUPYTER_NOTEBOOK:
                return this.newJupyterNotebook();
            case NOTEBOOK_COMMANDS.CHOOSE_ENVIRONMENT:
                return this.chooseEnvironment(argument);
            case NOTEBOOK_COMMANDS.OPEN_IN_JUPYTERLAB:
                return this.openInJupyterLab(argument);
            case NOTEBOOK_COMMANDS.USE_WORKSPACE_ENVIRONMENT:
                return this.useWorkspaceEnvironment();
            case NOTEBOOK_COMMANDS.INSTALL_SUPPORT:
                return this.installSupport();
            case NOTEBOOK_COMMANDS.RESTART:
                return this.restartNotebook();
            case NOTEBOOK_COMMANDS.INTERRUPT:
                return this.interruptNotebook();
            case NOTEBOOK_COMMANDS.SHUTDOWN:
                return this.shutdownNotebook();
            case NOTEBOOK_COMMANDS.SHOW_SESSIONS:
                return this.showSessions();
            case NOTEBOOK_COMMANDS.TOGGLE_OUTLINE:
                return this.toggleOutline();
            case NOTEBOOK_COMMANDS.JUMP_TO_FAILURE:
                return this.jumpToFailure();
            case NOTEBOOK_COMMANDS.JUMP_TO_RUNNING:
                return this.jumpToRunning();
            case NOTEBOOK_COMMANDS.NEXT_ERROR:
                return this.jumpToError('next');
            case NOTEBOOK_COMMANDS.PREVIOUS_ERROR:
                return this.jumpToError('previous');
            case NOTEBOOK_COMMANDS.RUN_SECTION:
                return this.runSection();
            default:
                return Promise.resolve();
        }
    }

    // -------------------------------------------------------------------------
    // Active notebook and workspace helpers
    // -------------------------------------------------------------------------

    protected async resolveActiveNotebook(argument?: unknown): Promise<ActiveNotebookContext | undefined> {
        const direct = this.resolveNotebookArgument(argument);
        if (direct) {
            return direct;
        }
        return resolveSelectedNotebookContext(this.shell, this.notebookService);
    }

    protected resolveNotebookArgument(argument: unknown): ActiveNotebookContext | undefined {
        if (!argument || typeof argument !== 'object') {
            return undefined;
        }
        const candidate = argument as {
            uri?: unknown;
            cells?: unknown;
            model?: unknown;
        };
        if (Array.isArray(candidate.cells) && candidate.uri && typeof (candidate.uri as { toString?: unknown }).toString === 'function') {
            const uri = candidate.uri as URI;
            return { model: candidate as unknown as ActiveNotebookContext['model'], uri };
        }
        if (
            candidate.model &&
            candidate.model !== argument &&
            Array.isArray((candidate.model as { cells?: unknown }).cells) &&
            (candidate.model as { uri?: unknown }).uri
        ) {
            const model = candidate.model as ActiveNotebookContext['model'];
            return { model, uri: model.uri };
        }
        if (candidate.uri && typeof (candidate.uri as { toString?: unknown }).toString === 'function' && !Array.isArray(candidate.cells)) {
            try {
                const model = this.notebookService.getNotebookEditorModel(candidate.uri as URI);
                if (model) {
                    return { model, uri: model.uri };
                }
            } catch {
                return undefined;
            }
        }
        return undefined;
    }

    protected async blockIfNativeDisabled(): Promise<boolean> {
        const controller = this.kernelController as unknown as { isNativeExecutionEnabled?: () => boolean };
        const enabled = typeof controller?.isNativeExecutionEnabled === 'function' ? controller.isNativeExecutionEnabled() : true;
        if (enabled) {
            return false;
        }
        await this.messageService.info(
            'Native notebook execution is unavailable. Check the notebook runtime status and select Retry to recheck readiness.'
        );
        return true;
    }

    protected async requireActiveNotebook(message: string, argument?: unknown): Promise<ActiveNotebookContext | undefined> {
        const context = await this.resolveActiveNotebook(argument);
        if (!context) {
            await this.messageService.info(message);
            return undefined;
        }
        return context;
    }

    protected safeSessionState(uri: URI): NotebookSessionState | undefined {
        try {
            if (typeof this.session.getSessionState === 'function') {
                return this.session.getSessionState(uri);
            }
        } catch {
            return undefined;
        }
        return undefined;
    }

    protected notebookName(uri: URI): string | undefined {
        try {
            const base = uri.path?.base;
            return base || undefined;
        } catch {
            return undefined;
        }
    }

    protected workspaceRootUris(): string[] {
        const roots = this.workspaceService?.tryGetRoots?.() ?? [];
        const result: string[] = [];
        for (const root of roots) {
            const resource = root?.resource;
            if (resource) {
                try {
                    result.push(resource.toString());
                } catch {
                    // ignore malformed root
                }
            }
        }
        return result;
    }

    protected defaultWorkingDirectory(): string {
        const roots = this.workspaceService?.tryGetRoots?.() ?? [];
        try {
            return roots[0]?.resource?.path?.toString?.() ?? '';
        } catch {
            return '';
        }
    }

    protected async reportFailure(fallback: string, error: unknown): Promise<void> {
        await this.messageService.error(boundedFailureMessage(fallback, error));
    }

    // -------------------------------------------------------------------------
    // New notebook
    // -------------------------------------------------------------------------

    protected async newJupyterNotebook(): Promise<void> {
        try {
            await this.creationService.createUntitledNotebook();
        } catch (error) {
            await this.reportFailure('Could not create a new notebook.', error);
        }
    }

    // -------------------------------------------------------------------------
    // Environment picker
    // -------------------------------------------------------------------------

    // Theia resolves a kernel again when Run is pressed before the picker has finished binding.
    private readonly pendingChoices = new WeakMap<ActiveNotebookContext['model'], Promise<void>>();

    protected async chooseEnvironment(argument?: unknown): Promise<void> {
        if (await this.blockIfNativeDisabled()) {
            return;
        }
        const context = await this.requireActiveNotebook('Open a notebook to choose its Python environment.', argument);
        if (!context) {
            return;
        }
        const pending = this.pendingChoices.get(context.model);
        if (pending) return pending;
        const choice = this.chooseForModel(context);
        this.pendingChoices.set(context.model, choice);
        try {
            await choice;
        } finally {
            this.pendingChoices.delete(context.model);
        }
    }

    // MessageService resolves on dismissal. Informational notices must not hold the
    // selection open, delay binding after install or swallow an immediate retry.
    private async chooseForModel(context: ActiveNotebookContext): Promise<void> {
        let refresh = false;
        for (;;) {
            let rows: NotebookTargetReadinessRow[];
            try {
                rows = await this.session.listTargetsWithReadiness({ refresh });
            } catch (error) {
                const failure = commandErrorFrom(error);
                void this.messageService.error(failure.message);
                return;
            }
            refresh = false;
            const uriString = context.uri.toString();
            const state = this.safeSessionState(context.uri);
            let storedPrevious = this.previousTargetsByUri.get(uriString);
            if (!storedPrevious && state?.target?.id) {
                storedPrevious = state.target.id;
                this.previousTargetsByUri.set(uriString, storedPrevious);
            }
            const name = this.notebookName(context.uri);
            const model = buildEnvironmentPickerModel({
                rows,
                previousTargetId: storedPrevious,
                currentTargetId: state?.target?.id,
                ...(name
                    ? { notebook: { uri: uriString, name, currentTargetId: state?.target?.id } }
                    : { notebook: { uri: uriString, currentTargetId: state?.target?.id } }),
                instance: createPickerInstance(uriString)
            });
            const selected = await this.showEnvironmentPicker(model);
            if (!selected) {
                return;
            }
            if (selected.kind === 'refresh') {
                refresh = true;
                continue;
            }
            if (selected.kind === 'create') {
                const createCommand = this.commandRegistry?.getCommand?.(NukeCoreCommands.CREATE_ENVIRONMENT.id);
                if (!createCommand) {
                    void this.messageService.warn('Create Environment is not available in this build.');
                    return;
                }
                try {
                    await this.commandRegistry.executeCommand(NukeCoreCommands.CREATE_ENVIRONMENT.id);
                } catch (error) {
                    void this.reportFailure('The Create Environment flow failed.', error);
                    return;
                }
                refresh = true;
                continue;
            }
            const target = selected.target;
            const row = selected.row;
            let readiness = readinessMatchesTarget(target, row.readiness) ? row.readiness : undefined;
            if (!readiness) {
                try {
                    readiness = await this.session.getTargetReadiness(target);
                } catch (error) {
                    void this.reportFailure('Could not check notebook support for the selected environment.', error);
                    return;
                }
            }
            const readinessState = resolvePickerReadinessState(target, readiness);
            if (readinessState !== 'ready') {
                const action = await this.chooseActionForNotReadyTarget(row, target, readinessState, readiness);
                if (action === 'choose-another') {
                    continue;
                }
                if (action === 'install') {
                    const outcome = await this.installNotebookSupport(target, context, readiness);
                    if (outcome === 'reselect') {
                        refresh = true;
                        continue;
                    }
                    if (outcome === 'ready') {
                        await this.selectNotebookTarget(context, target);
                    }
                    return;
                }
                return;
            }
            await this.selectNotebookTarget(context, target);
            return;
        }
    }

    protected async showEnvironmentPicker(model: EnvironmentPickerModel): Promise<EnvironmentPickValue | undefined> {
        const displayItems = buildEnvironmentPickerItems(model);
        const items: Array<EnvironmentQuickPickItem | QuickPickSeparator> = [];
        for (const item of displayItems) {
            if (item.kind === 'separator') {
                items.push({ type: 'separator', ...(item.label ? { label: item.label } : {}) });
            } else if (item.kind === 'target' && item.row) {
                items.push({
                    label: item.label,
                    description: item.description,
                    ...(item.detail ? { detail: item.detail } : {}),
                    id: item.id,
                    value: { kind: 'target', target: item.row.target, row: item.row, instance: model.instance }
                });
            } else if (item.kind === 'refresh') {
                items.push({
                    label: item.label,
                    description: item.description,
                    value: { kind: 'refresh', instance: model.instance }
                });
            } else if (item.kind === 'create') {
                items.push({
                    label: item.label,
                    description: item.description,
                    value: { kind: 'create', instance: model.instance }
                });
            }
        }
        const activeItem = items.find(
            (item): item is EnvironmentQuickPickItem =>
                !('type' in item) && item.value.kind === 'target' && item.value.target.id === model.activeTargetId
        );
        const selected = await this.quickPick.show(items, {
            placeholder: ENVIRONMENT_PICKER_PLACEHOLDER,
            ...(activeItem ? { activeItem } : {})
        });
        if (!selected || !('value' in selected)) {
            return undefined;
        }
        if (!isSamePickerInstance(selected.value.instance, model.instance)) {
            return undefined;
        }
        return selected.value;
    }

    protected async chooseActionForNotReadyTarget(
        row: EnvironmentPickerRow,
        target: PythonTargetRef,
        state: PickerReadinessState,
        readiness: NotebookReadiness | undefined
    ): Promise<'install' | 'choose-another' | 'cancel'> {
        const path = target.displayPath ? ` (${target.displayPath})` : '';
        const reason = readiness?.message ? ` ${boundedNotebookText(readiness.message, 160)}` : '';
        if (state !== 'needsInstall')
            void this.messageService.warn(
                boundedNotebookText(`${row.label}${path}: ${formatPickerReadinessText(state, readiness)}.${reason}`, 360)
            );
        type NotReadyItem = QuickPickItem & { readonly value: 'install' | 'choose-another' | 'cancel' };
        const items: NotReadyItem[] = [];
        if (state === 'needsInstall') {
            items.push({
                label: 'Install notebook support',
                description: 'Preview and explicitly install the required packages into this exact environment.',
                value: 'install'
            });
        }
        items.push({
            label: 'Choose another environment',
            description: 'Return to the Python environment list.',
            value: 'choose-another'
        });
        items.push({ label: 'Cancel', description: 'Leave the notebook environment unchanged.', value: 'cancel' });
        const selected = await this.quickPick.show(items, {
            placeholder: `Notebook support is not ready for ${row.label}`
        });
        if (selected?.value === 'install' && state === 'needsInstall') {
            return 'install';
        }
        return selected?.value === 'choose-another' ? 'choose-another' : 'cancel';
    }

    protected async confirmEnvironmentSwitch(target: PythonTargetRef, state: NotebookSessionState): Promise<boolean> {
        const targetLabel = (target.displayName || target.id).trim();
        const currentLabel = state.target ? state.target.displayName || state.target.id : 'the current environment';
        type SwitchItem = QuickPickItem & { readonly value: 'switch' | 'cancel' };
        const items: SwitchItem[] = [
            {
                label: 'Switch Environment',
                description: `Use ${targetLabel} for this notebook.`,
                detail: `Switching from ${currentLabel} stops the running kernel and clears variables. Saved notebook outputs remain in the notebook.`,
                value: 'switch'
            },
            {
                label: 'Cancel',
                description: 'Keep the current environment and running session.',
                value: 'cancel'
            }
        ];
        const selected = await this.quickPick.show(items, {
            placeholder: 'Switch environment for this notebook? Variables will be lost.'
        });
        return selected?.value === 'switch';
    }

    /**
     * Select a notebook target through the session service after confirming
     * live-session switches, then keep Theia's kernel binding in sync.
     */
    protected async selectNotebookTarget(context: ActiveNotebookContext, target: PythonTargetRef): Promise<boolean> {
        const state = this.safeSessionState(context.uri);
        const liveSession = !!state?.session;
        const sameTarget = !!state?.target && state.target.id === target.id && state.target.revision === target.revision;
        if (liveSession && !sameTarget) {
            const confirmed = await this.confirmEnvironmentSwitch(target, state);
            if (!confirmed) {
                return false;
            }
        }
        try {
            // Conda updates keep the logical target id, but replace the kernel revision.
            // Bind through the controller once so a cached kernel cannot undo the picker choice.
            const controller = this.kernelController;
            let kernel = controller.getKernelForTarget(target.id);
            if (!kernel || kernel.targetRevision !== target.revision) {
                await controller.refreshKernels();
                kernel = controller.getKernelForTarget(target.id);
            }
            if (!kernel || kernel.targetId !== target.id || kernel.targetRevision !== target.revision) {
                void this.messageService.warn('The environment changed during selection. Choose the environment again.');
                return false;
            }
            if (this.notebookService.getNotebookEditorModel(context.uri) !== context.model) {
                void this.messageService.warn('The notebook was closed or replaced. Choose an environment in the open notebook.');
                return false;
            }
            const result = await controller.selectKernelForNotebook(kernel, context.model, { confirmSwitch: liveSession });
            if (!result.ok) {
                void this.messageService.warn(
                    boundedNotebookText(result.error?.message ?? 'The notebook environment could not be changed.', 360)
                );
                return false;
            }
            this.previousTargetsByUri.set(context.uri.toString(), target.id);
            return true;
        } catch (error) {
            void this.messageService.warn(boundedFailureMessage('The notebook environment could not be selected.', error));
            return false;
        }
    }

    // -------------------------------------------------------------------------
    // External JupyterLab fallback
    // -------------------------------------------------------------------------

    protected async openInJupyterLab(argument?: unknown): Promise<void> {
        const context = await this.requireActiveNotebook('Open a notebook to open it in JupyterLab.', argument);
        if (!context) {
            return;
        }
        if (!canOpenNotebookInJupyterLab(context.model)) {
            await this.messageService.warn('Save this notebook to a file before opening it in JupyterLab.');
            return;
        }
        let filePath = '';
        try {
            filePath = context.uri.path.fsPath();
        } catch {
            filePath = '';
        }
        if (!filePath) {
            await this.messageService.warn('The notebook path is unavailable for JupyterLab.');
            return;
        }
        const normalized = filePath.replace(/\\/g, '/');
        const lastSlash = normalized.lastIndexOf('/');
        const directory = lastSlash > 0 ? filePath.slice(0, lastSlash) : this.defaultWorkingDirectory();
        const name = this.notebookName(context.uri) ?? 'Notebook';
        try {
            const launched = this.envActions.runCommandInTerminal({
                title: `JupyterLab — ${name}`,
                cwd: directory || this.defaultWorkingDirectory(),
                args: ['jupyter', 'lab', filePath]
            });
            void launched
                .then((ok) => {
                    if (!ok) {
                        void this.messageService.warn(
                            'JupyterLab exited before starting. Install JupyterLab in an available environment and run "jupyter lab".'
                        );
                    }
                })
                .catch((error) => {
                    void this.reportFailure('Could not start JupyterLab.', error);
                });
        } catch (error) {
            await this.reportFailure('Could not start JupyterLab.', error);
        }
    }

    // -------------------------------------------------------------------------
    // Install notebook support
    // -------------------------------------------------------------------------

    protected async installSupport(): Promise<void> {
        const context = await this.requireActiveNotebook('Open a notebook to install notebook support.');
        if (!context) {
            return;
        }
        const state = this.safeSessionState(context.uri);
        if (state?.target) {
            if ((await this.installNotebookSupport(state.target, context)) === 'reselect') {
                await this.chooseEnvironment(context.model);
            }
            return;
        }
        let rows: NotebookTargetReadinessRow[];
        try {
            rows = await this.session.listTargetsWithReadiness();
        } catch (error) {
            await this.reportFailure('Could not list Python environments for notebook support.', error);
            return;
        }
        const row = rows.find((entry) => entry.selected) ?? rows[0];
        if (!row) {
            await this.messageService.warn('No Python environment is available. Configure or create an environment first.');
            return;
        }
        if ((await this.installNotebookSupport(row.target, context, row.readiness)) === 'reselect') {
            await this.chooseEnvironment(context.model);
        }
    }

    protected async installNotebookSupport(
        target: PythonTargetRef,
        _context?: ActiveNotebookContext,
        readiness?: NotebookReadiness
    ): Promise<InstallSupportOutcome> {
        let plan: TargetedInstallPlan;
        try {
            plan = await this.session.prepareInstall(target);
        } catch (error) {
            void this.reportFailure('Unable to prepare notebook support installation.', error);
            return 'failed';
        }
        if (!plan || plan.targetId !== target.id || plan.revision !== target.revision) {
            void this.messageService.error(
                'The Python environment changed while preparing notebook support. Choose the environment again.'
            );
            return 'failed';
        }
        if (plan.error) {
            void this.messageService.error(boundedNotebookText(`Unable to prepare notebook support installation: ${plan.error}`, 360));
            return 'failed';
        }
        const commands = Array.isArray(plan.commands) ? plan.commands : [];
        if (commands.length === 0) {
            const skipped = (plan.skipped ?? [])
                .map((entry) => (typeof entry?.name === 'string' ? entry.name : ''))
                .filter((name) => name.length > 0);
            if (!skipped.length && plan.missingPackages?.length === 0) {
                const checked = await this.session.getTargetReadiness(target, { force: true }).catch(() => undefined);
                if (checked?.state === 'ready') {
                    void this.messageService.info(`Notebook support is already installed in ${target.displayName || target.id}.`);
                    return 'ready';
                }
            }
            const suffix = skipped.length > 0 ? ` Skipped conda-only entries: ${skipped.join(', ')}.` : '';
            void this.messageService.error(
                boundedNotebookText(
                    `No install commands are available for ${target.displayName || target.id}.${suffix} The notebook remains editable.`,
                    360
                )
            );
            return 'failed';
        }
        const normalizedPlan: TargetedInstallPlan = { ...plan, commands };
        const preview = buildInstallPreviewModel(target, normalizedPlan, readiness);
        if (this.pendingInstalls.has(preview.requestKey)) {
            void this.messageService.info(`Notebook support installation is already running for ${preview.targetLabel}.`);
            return 'busy';
        }
        const confirmed = await this.confirmNotebookSupportInstall(preview);
        if (!confirmed) {
            return 'cancelled';
        }
        if (this.pendingInstalls.has(preview.requestKey)) {
            void this.messageService.info(`Notebook support installation is already running for ${preview.targetLabel}.`);
            return 'busy';
        }
        this.pendingInstalls.add(preview.requestKey);
        let succeeded = true;
        try {
            const live = await this.session.resolveInstallTarget(target.id);
            if (!live || live.revision !== target.revision) {
                void this.messageService.warn('The environment changed during review. Choose it again before installing.');
                return 'failed';
            }
            for (const command of preview.commands) {
                const args = this.parseInstallArgs(command.command);
                if (args.length === 0) {
                    succeeded = false;
                    break;
                }
                let ok = false;
                try {
                    ok = await this.envActions.runInstallerInTerminal({
                        title: command.label,
                        cwd: command.cwd || this.defaultWorkingDirectory(),
                        args
                    });
                } catch (error) {
                    console.warn(
                        '[NukeNotebook] Notebook support install command failed:',
                        boundedNotebookText(error instanceof Error ? error.message : error, 200)
                    );
                    ok = false;
                }
                if (!ok) {
                    succeeded = false;
                    break;
                }
            }
        } finally {
            this.pendingInstalls.delete(preview.requestKey);
        }
        let fresh: NotebookReadiness | undefined;
        try {
            const current = await this.session.resolveInstallTarget(target.id);
            if (current && current.revision !== target.revision && succeeded) {
                this.session.invalidateTargetReadiness(target);
                void this.messageService.info('Installation finished. Select the updated environment to confirm its new version.');
                return 'reselect';
            }
            fresh = await this.session.getTargetReadiness(target, { force: true });
        } catch {
            fresh = undefined;
        }
        try {
            this.session.invalidateTargetReadiness?.(target);
        } catch {
            // ignore readiness cache invalidation failures
        }
        const freshState = resolvePickerReadinessState(target, fresh);
        if (!succeeded) {
            const detail = fresh ? ` Current readiness: ${formatPickerReadinessText(freshState, fresh)}.` : '';
            void this.messageService.error(
                boundedNotebookText(`Notebook support installation failed or was cancelled for ${preview.targetLabel}.${detail}`, 420)
            );
            return 'failed';
        }
        if (freshState === 'ready') {
            void this.messageService.info(boundedNotebookText(`Notebook support is ready in ${preview.targetLabel}.`, 360));
            return 'ready';
        }
        void this.messageService.warn(
            boundedNotebookText(
                `Notebook support installation finished, but ${preview.targetLabel} still reports: ${formatPickerReadinessText(freshState, fresh)}.`,
                420
            )
        );
        return 'failed';
    }

    protected async confirmNotebookSupportInstall(preview: InstallPreviewModel): Promise<boolean> {
        const { reviewNotebookInstall } = await import('../ux/notebook-install-dialog');
        return reviewNotebookInstall(preview);
    }

    protected parseInstallArgs(command: string): string[] {
        const raw = typeof command === 'string' ? command.trim() : '';
        if (!raw) {
            return [];
        }
        const helper = this.envActions as unknown as { parseCommandString?: (command: string) => string[] };
        if (typeof helper?.parseCommandString === 'function') {
            try {
                const parsed = helper.parseCommandString(raw);
                if (Array.isArray(parsed) && parsed.every((arg) => typeof arg === 'string')) {
                    return parsed;
                }
            } catch {
                // fall back to local tokenizer
            }
        }
        return parseQuotedArguments(raw);
    }

    // -------------------------------------------------------------------------
    // Workspace environment and session lifecycle
    // -------------------------------------------------------------------------

    protected async useWorkspaceEnvironment(): Promise<void> {
        if (await this.blockIfNativeDisabled()) {
            return;
        }
        const context = await this.requireActiveNotebook('Open a notebook to use the workspace Python environment.');
        if (!context) {
            return;
        }
        let rows: NotebookTargetReadinessRow[];
        try {
            rows = await this.session.listTargetsWithReadiness();
        } catch (error) {
            await this.reportFailure('Could not list Python environments.', error);
            return;
        }
        const workspaceRow = rows.find((entry) => entry.selected);
        if (!workspaceRow) {
            await this.messageService.warn('No workspace Python environment is selected.');
            return;
        }
        const target = workspaceRow.target;
        const state = this.safeSessionState(context.uri);
        const sameTarget = !!state?.target && state.target.id === target.id && state.target.revision === target.revision;
        if (sameTarget && !state?.error) {
            await this.messageService.info(`This notebook already uses ${target.displayName || target.id}.`);
            return;
        }
        await this.selectNotebookTarget(context, target);
    }

    protected async interruptNotebook(): Promise<void> {
        const context = await this.requireActiveNotebook('Open a notebook to interrupt its kernel.');
        if (!context) {
            return;
        }
        try {
            const result = await this.session.interruptNotebook(context.uri);
            if (!result?.ok) {
                await this.messageService.error(
                    boundedNotebookText(result?.error?.message ?? 'The notebook could not be interrupted.', 360)
                );
            }
        } catch (error) {
            await this.reportFailure('The notebook could not be interrupted.', error);
        }
    }

    protected async restartNotebook(): Promise<void> {
        const context = await this.requireActiveNotebook('Open a notebook to restart its kernel.');
        if (!context) {
            return;
        }
        const state = this.safeSessionState(context.uri);
        const reason = restartDisabledReason(state);
        if (reason) {
            await this.messageService.info(reason);
            return;
        }
        type RestartItem = QuickPickItem & { readonly value: 'restart' | 'cancel' };
        const items: RestartItem[] = [
            {
                label: 'Restart Notebook Kernel',
                description: 'Restart the Python process for the active notebook.',
                detail: 'Restarting clears variables in the running kernel. Notebook code and saved outputs are kept.',
                value: 'restart'
            },
            {
                label: 'Cancel',
                description: 'Keep the current kernel session and variables.',
                value: 'cancel'
            }
        ];
        const selected = await this.quickPick.show(items, {
            placeholder: 'Restart notebook kernel? Variables will be lost.'
        });
        if (selected?.value !== 'restart') {
            return;
        }
        try {
            const result = await this.session.restartNotebook(context.uri, true);
            if (result?.ok) {
                const generation = typeof result.generation === 'number' ? ` (generation ${result.generation})` : '';
                await this.messageService.info(`Notebook kernel restarted${generation}.`);
            } else {
                await this.messageService.error(
                    boundedNotebookText(result?.error?.message ?? 'The notebook kernel could not be restarted.', 360)
                );
            }
        } catch (error) {
            await this.reportFailure('The notebook kernel could not be restarted.', error);
        }
    }

    protected async shutdownNotebook(): Promise<void> {
        const context = await this.requireActiveNotebook('Open a notebook to shut down its session.');
        if (!context) {
            return;
        }
        const state = this.safeSessionState(context.uri);
        if (state && !state.session) {
            await this.messageService.info('This notebook has no active kernel session.');
            return;
        }
        type ShutdownItem = QuickPickItem & { readonly value: 'shutdown' | 'cancel' };
        const items: ShutdownItem[] = [
            {
                label: 'Shutdown Notebook Session',
                description: 'Stop the active notebook kernel session.',
                detail: 'Active cells are interrupted, variables are lost, and runtime files are removed. Code and saved outputs are kept.',
                value: 'shutdown'
            },
            { label: 'Cancel', description: 'Leave the notebook session running.', value: 'cancel' }
        ];
        const selected = await this.quickPick.show(items, { placeholder: 'Shutdown notebook session?' });
        if (selected?.value !== 'shutdown') {
            return;
        }
        try {
            const result = await this.session.shutdownNotebook(context.uri);
            if (result?.ok) {
                await this.messageService.info('Notebook session shut down.');
            } else {
                await this.messageService.error(
                    boundedNotebookText(result?.error?.message ?? 'The notebook session could not be shut down.', 360)
                );
            }
        } catch (error) {
            await this.reportFailure('The notebook session could not be shut down.', error);
        }
    }

    // -------------------------------------------------------------------------
    // Session list
    // -------------------------------------------------------------------------

    protected async showSessions(): Promise<void> {
        let sessions: NotebookSessionSummary[];
        try {
            sessions = this.session.listSessions();
        } catch (error) {
            await this.reportFailure('Could not list notebook sessions.', error);
            return;
        }
        if (!Array.isArray(sessions) || sessions.length === 0) {
            await this.messageService.info('No active notebook sessions.');
            return;
        }
        const entries = buildSessionListModel({
            sessions,
            now: this.now(),
            workspaceRoots: this.workspaceRootUris()
        });
        const items: SessionQuickPickItem[] = entries.map((entry) => ({
            label: entry.label,
            description: entry.description,
            detail: entry.detail,
            id: entry.id,
            value: { kind: 'session', entry }
        }));
        const selected = await this.quickPick.show(items, { placeholder: 'Select a notebook session' });
        if (!selected || !('value' in selected) || selected.value.kind !== 'session') {
            return;
        }
        const entry = selected.value.entry;
        const actionItems: SessionQuickPickItem[] = buildSessionActionItems(entry).map((action) => ({
            label: action.label,
            description: action.description,
            detail: entry.interpreterDisplay,
            value: { kind: 'action', action }
        }));
        const actionSelection = await this.quickPick.show(actionItems, {
            placeholder: `Choose an action for ${entry.label}`
        });
        if (!actionSelection || !('value' in actionSelection) || actionSelection.value.kind !== 'action') {
            return;
        }
        const action = actionSelection.value.action.value;
        if (action === 'focus') {
            try {
                await this.notebookOpenHandler.open(new URI(entry.notebookUri), { notebookType: NOTEBOOK_VIEW_TYPE });
            } catch (error) {
                await this.reportFailure('Could not focus the notebook session.', error);
            }
            return;
        }
        try {
            const result = await this.session.shutdownNotebook(new URI(entry.notebookUri));
            if (result?.ok) {
                await this.messageService.info(`Shut down ${entry.label}.`);
            } else {
                await this.messageService.error(
                    boundedNotebookText(result?.error?.message ?? 'The notebook session could not be shut down.', 360)
                );
            }
        } catch (error) {
            await this.reportFailure('The notebook session could not be shut down.', error);
        }
    }

    // -------------------------------------------------------------------------
    // Outline and navigation
    // -------------------------------------------------------------------------

    protected navigationCells(context: ActiveNotebookContext): NavigationCellLike[] {
        return context.model.cells as unknown as NavigationCellLike[];
    }

    protected stateForNavigation(context: ActiveNotebookContext): NavigationSessionStateLike | undefined {
        const state = this.safeSessionState(context.uri);
        if (!state) {
            return undefined;
        }
        return {
            activeCellHandles: state.activeCellHandles,
            queuedCellHandles: state.queuedCellHandles
        };
    }

    protected revealCell(context: ActiveNotebookContext, handle: number): boolean {
        const cells = context.model.cells as unknown as NotebookCellModel[];
        const cell =
            cells.find((entry) => entry.handle === handle) ??
            (typeof context.model.getCellByHandle === 'function' ? context.model.getCellByHandle(handle) : undefined);
        if (!cell) {
            return false;
        }
        const viewModel = context.viewModel ?? context.widget?.viewModel;
        if (!viewModel || typeof viewModel.setSelectedCell !== 'function') {
            return false;
        }
        viewModel.setSelectedCell(cell, true);
        return true;
    }

    protected notebookInterfaceMode(widget?: unknown): 'classic' | 'workbench' {
        const captured = readNotebookInterfaceMode(widget);
        if (captured) {
            return captured;
        }
        if (!this.preferences) {
            return 'classic';
        }
        try {
            return resolveNotebookInterfaceMode((this.preferences as unknown as Record<string, unknown>)[NOTEBOOK_INTERFACE_PREFERENCE]);
        } catch {
            return 'classic';
        }
    }

    protected async toggleOutlineDock(context: ActiveNotebookContext): Promise<void> {
        if (!this.widgetManager) {
            await this.messageService.warn('The Notebook Outline view is not available in this build.');
            return;
        }
        interface OutlineWidgetLike {
            readonly id: string;
            readonly isAttached?: boolean;
            readonly isVisible?: boolean;
            showNotebook?(model: unknown): void;
        }
        const existing = this.widgetManager.tryGetWidget(NOTEBOOK_OUTLINE_WIDGET_ID) as OutlineWidgetLike | undefined;
        if (existing && existing.isAttached === true && existing.isVisible !== false) {
            const area = this.shell.getAreaFor?.(existing as any);
            const expanded = area === undefined || this.shell.isExpanded?.(area) !== false;
            if (expanded) {
                await this.shell.closeWidget(existing.id);
                return;
            }
        }
        const widget =
            existing ?? ((await this.widgetManager.getOrCreateWidget(NOTEBOOK_OUTLINE_WIDGET_ID)) as unknown as OutlineWidgetLike);
        if (widget.isAttached !== true) {
            await this.shell.addWidget(widget as any, { area: 'right' });
        }
        widget.showNotebook?.(context.model);
        await this.shell.activateWidget(widget.id);
    }

    protected async toggleOutline(): Promise<void> {
        const context = await this.requireActiveNotebook('Open a notebook to view its outline.');
        if (!context) {
            return;
        }
        if (this.notebookInterfaceMode(context.widget) === 'workbench') {
            // Route Workbench outline toggling to the active editor's embedded
            // pane. Never materialize the global outline dock alongside it.
            if (!this.workbenchRegistry?.toggleOutline(context.model)) {
                await this.messageService.info('The notebook outline is not available in this editor.');
            }
            return;
        }
        const documentKey = outlineDocumentKey(context);
        const cells = toOutlineCells(this.navigationCells(context));
        const outline = buildNotebookOutline(documentKey, cells);
        if (outline.nodes.length === 0) {
            await this.messageService.info('This notebook has no outline items.');
            return;
        }
        const pruned = pruneCollapsedKeys(this.collapsedOutlineKeys.get(documentKey) ?? new Set<string>(), outline);
        this.collapsedOutlineKeys.set(documentKey, pruned);
        for (;;) {
            const collapsed = this.collapsedOutlineKeys.get(documentKey) ?? new Set<string>();
            const rows = buildOutlinePickerRows(outline, collapsed);
            const headingKeys = outlineHeadingKeys(outline);
            const items: Array<(QuickPickItem & { readonly value: OutlinePickValue }) | QuickPickSeparator> = rows.map((row) => ({
                label: row.label,
                description: row.description,
                ...(row.detail ? { detail: row.detail } : {}),
                value: { kind: 'row', handle: row.cellHandle }
            }));
            if (headingKeys.length > 0) {
                items.push({ type: 'separator', label: 'Outline view' });
                items.push({
                    label: 'Collapse all headings',
                    description: 'Hide section contents in this outline picker.',
                    value: { kind: 'collapse-all' }
                });
                items.push({
                    label: 'Expand all headings',
                    description: 'Show every section in this outline picker.',
                    value: { kind: 'expand-all' }
                });
            }
            const selected = await this.quickPick.show(items, { placeholder: 'Go to notebook outline item' });
            if (!selected || !('value' in selected)) {
                return;
            }
            if (selected.value.kind === 'collapse-all') {
                this.collapsedOutlineKeys.set(documentKey, new Set(headingKeys));
                continue;
            }
            if (selected.value.kind === 'expand-all') {
                this.collapsedOutlineKeys.set(documentKey, new Set());
                continue;
            }
            if (!this.revealCell(context, selected.value.handle)) {
                await this.messageService.info('The selected cell is no longer available.');
            }
            return;
        }
    }

    protected async jumpToFailure(): Promise<void> {
        const context = await this.requireActiveNotebook('Open a notebook to jump to a failed cell.');
        if (!context) {
            return;
        }
        const cells = this.navigationCells(context);
        const states = deriveCellStates(cells, this.stateForNavigation(context));
        const handle = findCellWithState(cells, states, ['failed'], undefined, 'next');
        if (handle === undefined) {
            await this.messageService.info('No failed cell was found in this notebook.');
            return;
        }
        if (!this.revealCell(context, handle)) {
            await this.messageService.info('The failed cell is no longer available.');
        }
    }

    protected async jumpToRunning(): Promise<void> {
        const context = await this.requireActiveNotebook('Open a notebook to jump to a running cell.');
        if (!context) {
            return;
        }
        const cells = this.navigationCells(context);
        const states = deriveCellStates(cells, this.stateForNavigation(context));
        const handle = findCellWithState(cells, states, ['running'], undefined, 'next');
        if (handle === undefined) {
            await this.messageService.info('No cell is currently running.');
            return;
        }
        if (!this.revealCell(context, handle)) {
            await this.messageService.info('The running cell is no longer available.');
        }
    }

    protected async jumpToError(direction: 'next' | 'previous'): Promise<void> {
        const context = await this.requireActiveNotebook(
            direction === 'next' ? 'Open a notebook to jump to the next error.' : 'Open a notebook to jump to the previous error.'
        );
        if (!context) {
            return;
        }
        const cells = this.navigationCells(context);
        const states = deriveCellStates(cells, this.stateForNavigation(context));
        const fromHandle = getSelectedCellHandle(context);
        const handle = findCellWithState(cells, states, ['failed'], fromHandle, direction);
        if (handle === undefined) {
            const message =
                fromHandle === undefined
                    ? 'No failed cell was found in this notebook.'
                    : direction === 'next'
                      ? 'No failed cell was found after the current cell.'
                      : 'No failed cell was found before the current cell.';
            await this.messageService.info(message);
            return;
        }
        if (!this.revealCell(context, handle)) {
            await this.messageService.info('The failed cell is no longer available.');
        }
    }

    protected async runSection(): Promise<void> {
        if (await this.blockIfNativeDisabled()) {
            return;
        }
        const context = await this.requireActiveNotebook('Open a notebook to run a section.');
        if (!context) {
            return;
        }
        const cells: OutlineCellLike[] = toOutlineCells(this.navigationCells(context));
        const resolution = resolveRunSectionHandles(outlineDocumentKey(context), cells, getSelectedCellHandle(context));
        if (resolution.handles.length === 0) {
            await this.messageService.info('Place the cursor in a code cell or under a Markdown heading to run a section.');
            return;
        }
        try {
            await this.session.executeCellsFromKernel(context.uri, [...resolution.handles]);
        } catch (error) {
            await this.reportFailure('The notebook section could not be run.', error);
        }
    }
}
