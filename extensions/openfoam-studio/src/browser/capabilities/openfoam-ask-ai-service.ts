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
 * OpenFOAM Ask AI resolver and executor.
 *
 * Resolves the declarative OpenFOAM prompt actions against the current bounded
 * capability context and executes only the neutral nuke-ai prompt command. It
 * never imports nuke-ai, never invokes a capability directly, and never runs a
 * `capability` or `command` field from an action, so a prompt action cannot
 * bypass the preview/confirmation tools. When the optional extension is absent
 * the resolved action list is empty and every shared AI control hides.
 *
 * @module openfoam-studio/browser/capabilities
 */

import { injectable, inject, optional } from '@theia/core/shared/inversify';
import { Disposable } from '@theia/core/lib/common/disposable';
import { CommandRegistry } from '@theia/core/lib/common/command';
import { Emitter, Event } from '@theia/core/lib/common/event';
import { NukeCapabilityContextService, NukeCapabilityRegistry } from 'nuke-core/lib/common/nuke-capability-protocol';
import { NUKE_AI_PROMPT_COMMAND, NukeAiPromptCommandArgs } from 'nuke-core/lib/common/nuke-ai-command-protocol';
import {
    NukePromptActionRegistry,
    isNukePromptContextSatisfied,
    resolveNukePromptActionPrompt
} from 'nuke-core/lib/common/nuke-prompt-action-protocol';
import type { NukeAskAiActionLike } from 'nuke-essentials/lib/theme/browser/components';

/** Result of asking NukeAI to open an OpenFOAM chat request. */
export interface OpenFOAMAiAskResult {
    readonly ok: boolean;
    readonly message?: string;
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * Resolve OpenFOAM prompt actions and open the neutral NukeAI command.
 */
@injectable()
export class OpenFOAMAiAskService implements Disposable {
    protected readonly onDidChangeAskAiActionsEmitter = new Emitter<void>();
    protected readonly subscriptions: Disposable[] = [];
    protected resolvedActions: readonly NukeAskAiActionLike[] = [];
    protected resolvedKey = '';
    protected refreshInFlight: Promise<void> | undefined;
    protected refreshQueued = false;

    /** Fires when the resolved action list or the generic command availability changes. */
    readonly onDidChangeAskAiActions: Event<void> = this.onDidChangeAskAiActionsEmitter.event;

    constructor(
        @inject(CommandRegistry) protected readonly commands: CommandRegistry,
        @inject(NukeCapabilityContextService) protected readonly contextService: NukeCapabilityContextService,
        @inject(NukeCapabilityRegistry) protected readonly registry: NukeCapabilityRegistry,
        @inject(NukePromptActionRegistry) @optional() protected readonly promptActions?: NukePromptActionRegistry
    ) {
        this.subscriptions.push(this.contextService.onDidChangeContext(() => void this.refreshAskAiActions()));
        if (this.promptActions !== undefined) {
            this.subscriptions.push(this.promptActions.onDidChange(() => void this.refreshAskAiActions()));
        }
        void this.refreshAskAiActions();
    }

    /** The neutral prompt command registered by NukeAI, when present. */
    getAskAiCommandId(): string | undefined {
        return this.commands.getCommand(NUKE_AI_PROMPT_COMMAND) !== undefined ? NUKE_AI_PROMPT_COMMAND : undefined;
    }

    /** Whether the optional NukeAI extension registered the neutral prompt command. */
    canAskNukeAi(): boolean {
        return this.getAskAiCommandId() !== undefined;
    }

    /** Last resolved actions, synchronously, for render paths. */
    getResolvedActions(): readonly NukeAskAiActionLike[] {
        return this.resolvedActions;
    }

    /** One resolved action by id, synchronously. */
    findAction(actionId: string): NukeAskAiActionLike | undefined {
        return this.resolvedActions.find((action) => action.id === actionId);
    }

    /** Resolve the registered OpenFOAM prompt actions against the current context. */
    async getAskAiActions(): Promise<readonly NukeAskAiActionLike[]> {
        await this.refreshAskAiActions();
        return this.resolvedActions;
    }

    /**
     * Re-resolve the action list, coalescing concurrent refreshes and firing
     * {@link onDidChangeAskAiActions} only when the visible set changed.
     */
    refreshAskAiActions(): Promise<void> {
        if (this.refreshInFlight !== undefined) {
            // A context change can arrive while the startup pass is resolving;
            // run one more pass after it settles instead of keeping the stale
            // empty result until the next external event.
            this.refreshQueued = true;
            return this.refreshInFlight;
        }
        const refresh = this.resolveAskAiActions()
            .then((actions) => {
                const key = actions
                    .map((action) => `${action.id}:${action.title}:${action.group ?? ''}:${action.order ?? ''}`)
                    .join('\u0000');
                if (key === this.resolvedKey) {
                    return;
                }
                this.resolvedKey = key;
                this.resolvedActions = actions;
                this.onDidChangeAskAiActionsEmitter.fire();
            })
            .catch(() => {
                if (this.resolvedKey === '') {
                    return;
                }
                this.resolvedKey = '';
                this.resolvedActions = [];
                this.onDidChangeAskAiActionsEmitter.fire();
            })
            .finally(() => {
                this.refreshInFlight = undefined;
                if (this.refreshQueued) {
                    this.refreshQueued = false;
                    void this.refreshAskAiActions();
                }
            });
        this.refreshInFlight = refresh;
        return refresh;
    }

    /**
     * Resolve one registered OpenFOAM prompt action and open the neutral NukeAI
     * command. The optional `capability`/`command` fields are never executed.
     */
    async executeAskAiAction(actionId: string): Promise<OpenFOAMAiAskResult> {
        const promptActions = this.promptActions;
        if (promptActions === undefined) {
            return { ok: false, message: 'NukeAI prompt actions are not available in this build.' };
        }
        const commandId = this.getAskAiCommandId();
        if (commandId === undefined) {
            return { ok: false, message: 'NukeAI is not installed or enabled.' };
        }
        try {
            await promptActions.ready;
            const action = promptActions.get(actionId);
            if (action === undefined || !action.id.startsWith('nuke.openfoam.')) {
                return { ok: false, message: `The ${actionId} action is not available in the current build.` };
            }
            const context = await this.contextService.getContext();
            if ((action.requiredContext ?? []).some((field) => !isNukePromptContextSatisfied(context, field))) {
                const needsProject = !isNukePromptContextSatisfied(context, 'activeTab');
                return {
                    ok: false,
                    message: needsProject
                        ? `${action.title} needs an OpenFOAM project. Create or open one first.`
                        : `${action.title} needs the OpenFOAM Studio dashboard to be open first.`
                };
            }
            await this.registry.ready;
            const enabled = new Set(this.registry.getEnabled(context).map((capability) => capability.id));
            if ((action.requiredCapabilities ?? []).some((id) => !enabled.has(id))) {
                return { ok: false, message: `${action.title} is not available in the current build or workspace.` };
            }
            const prompt = resolveNukePromptActionPrompt(action, context);
            if (prompt === undefined) {
                return { ok: false, message: `${action.title} has no prompt for the current context.` };
            }
            const args: NukeAiPromptCommandArgs = { prompt, displayText: action.displayText };
            await this.commands.executeCommand(commandId, args);
            return { ok: true };
        } catch (error) {
            return { ok: false, message: `NukeAI could not open the action: ${errorMessage(error)}` };
        }
    }

    /** Resolve every registered OpenFOAM action that passes its preconditions. */
    protected async resolveAskAiActions(): Promise<readonly NukeAskAiActionLike[]> {
        const promptActions = this.promptActions;
        if (promptActions === undefined || !this.canAskNukeAi()) {
            return [];
        }
        await promptActions.ready;
        await this.registry.ready;
        const context = await this.contextService.getContext();
        const enabled = new Set(this.registry.getEnabled(context).map((capability) => capability.id));
        const resolved: NukeAskAiActionLike[] = [];
        for (const action of promptActions.getAll()) {
            if (!action.id.startsWith('nuke.openfoam.')) {
                continue;
            }
            if ((action.requiredContext ?? []).some((field) => !isNukePromptContextSatisfied(context, field))) {
                continue;
            }
            if ((action.requiredCapabilities ?? []).some((id) => !enabled.has(id))) {
                continue;
            }
            if (resolveNukePromptActionPrompt(action, context) === undefined) {
                continue;
            }
            resolved.push({
                id: action.id,
                title: action.title,
                displayText: action.displayText,
                ...(action.description !== undefined ? { description: action.description } : {}),
                ...(action.icon !== undefined ? { icon: action.icon } : {}),
                ...(action.group !== undefined ? { group: action.group } : {}),
                ...(action.order !== undefined ? { order: action.order } : {})
            });
        }
        return resolved;
    }

    dispose(): void {
        for (const subscription of this.subscriptions.splice(0)) {
            subscription.dispose();
        }
        this.onDidChangeAskAiActionsEmitter.dispose();
    }
}
