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
 * CAD-side resolver/executor for neutral prompt actions.
 *
 * The service reads nuke-core's prompt-action registry, filters actions to
 * `nuke.cad.*`, checks their required context against the merged capability
 * context, and hides everything when the generic NukeAI prompt command is not
 * registered. Execution forwards only `{ prompt, displayText }` to that one
 * command; capability and command targets on an action are never invoked, so
 * Ask AI cannot start a write from a declarative action.
 *
 * @module nuke-cad/browser/capabilities
 */

import { inject, injectable } from '@theia/core/shared/inversify';
import { Disposable, DisposableCollection } from '@theia/core/lib/common/disposable';
import { Emitter, Event } from '@theia/core/lib/common/event';
import { CommandRegistry } from '@theia/core/lib/common/command';
import { NUKE_AI_PROMPT_COMMAND, NukeAiPromptCommandArgs } from 'nuke-core/lib/common/nuke-ai-command-protocol';
import { NukeCapabilityContextService } from 'nuke-core/lib/common/nuke-capability-protocol';
import {
    NukePromptAction,
    NukePromptActionRegistry,
    isNukePromptContextSatisfied,
    resolveNukePromptActionPrompt
} from 'nuke-core/lib/common/nuke-prompt-action-protocol';
import type { NukeAskAiActionLike } from 'nuke-essentials/lib/theme/browser/components';

/** Result of asking NukeAI to open one CAD prompt action. */
export interface NukeCadAskAiResult {
    readonly ok: boolean;
    readonly message?: string;
}

/** Reserved id prefix for CAD prompt actions. */
const CAD_ACTION_PREFIX = 'nuke.cad.';

/** Convert a registered prompt action into the shared menu shape. */
function toAskAiAction(action: NukePromptAction): NukeAskAiActionLike {
    return {
        id: action.id,
        title: action.title,
        displayText: action.displayText,
        ...(action.description !== undefined ? { description: action.description } : {}),
        ...(action.icon !== undefined ? { icon: action.icon } : {}),
        ...(action.group !== undefined ? { group: action.group } : {}),
        ...(action.order !== undefined ? { order: action.order } : {})
    };
}

/** Bounded error text for a rejected command. */
function errorMessage(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    return message.length > 512 ? `${message.slice(0, 512)}…` : message;
}

/**
 * Resolve and execute CAD prompt actions against the neutral NukeAI bridge.
 *
 * `getAskAiActions` returns an empty list when NukeAI is absent or another
 * domain owns the active surface; the shared menu renders nothing in that case.
 */
@injectable()
export class NukeCadAskAiService implements Disposable {
    protected readonly onDidChangeEmitter = new Emitter<void>();
    protected readonly toDispose = new DisposableCollection();

    /** Fires when prompt actions or the merged capability context change. */
    readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;

    constructor(
        @inject(NukePromptActionRegistry) protected readonly promptActions: NukePromptActionRegistry,
        @inject(CommandRegistry) protected readonly commands: CommandRegistry,
        @inject(NukeCapabilityContextService) protected readonly contextService: NukeCapabilityContextService
    ) {
        this.toDispose.push(this.promptActions.onDidChange(() => this.onDidChangeEmitter.fire()));
        this.toDispose.push(this.contextService.onDidChangeContext(() => this.onDidChangeEmitter.fire()));
    }

    /** Whether the optional NukeAI extension registered its neutral prompt command. */
    canAskNukeAi(): boolean {
        return this.commands.getCommand(NUKE_AI_PROMPT_COMMAND) !== undefined;
    }

    /**
     * Registered CAD actions whose required context is present on the active
     * CAD surface. An empty list is the signal for the shared controls to hide.
     */
    async getAskAiActions(): Promise<readonly NukeAskAiActionLike[]> {
        if (!this.canAskNukeAi()) {
            return [];
        }
        try {
            await this.promptActions.ready;
            const context = await this.contextService.getContext();
            const resolved: NukeAskAiActionLike[] = [];
            for (const action of this.promptActions.getAll()) {
                if (!action.id.startsWith(CAD_ACTION_PREFIX)) {
                    continue;
                }
                if ((action.requiredContext ?? []).some((field) => !isNukePromptContextSatisfied(context, field))) {
                    continue;
                }
                if (resolveNukePromptActionPrompt(action, context) === undefined) {
                    continue;
                }
                resolved.push(toAskAiAction(action));
            }
            return resolved;
        } catch {
            return [];
        }
    }

    /**
     * Open one CAD prompt action in the neutral chat command. The chat owns the
     * model call; this service never executes a capability or command target.
     */
    async executeAskAiAction(actionId: string): Promise<NukeCadAskAiResult> {
        if (!this.canAskNukeAi()) {
            return { ok: false, message: 'NukeAI is not installed or enabled.' };
        }
        try {
            await this.promptActions.ready;
            const action = this.promptActions.get(actionId);
            if (action === undefined || !action.id.startsWith(CAD_ACTION_PREFIX)) {
                return { ok: false, message: `The ${actionId} action is not available in the current build.` };
            }
            const context = await this.contextService.getContext();
            if ((action.requiredContext ?? []).some((field) => !isNukePromptContextSatisfied(context, field))) {
                return { ok: false, message: `${action.title} needs more active CAD context; select the target item first.` };
            }
            const prompt = resolveNukePromptActionPrompt(action, context);
            if (prompt === undefined) {
                return { ok: false, message: `${action.title} has no prompt for the current context.` };
            }
            const args: NukeAiPromptCommandArgs = { prompt, displayText: action.displayText };
            await this.commands.executeCommand(NUKE_AI_PROMPT_COMMAND, args);
            return { ok: true };
        } catch (error) {
            return { ok: false, message: `NukeAI could not open the action: ${errorMessage(error)}` };
        }
    }

    dispose(): void {
        this.toDispose.dispose();
        this.onDidChangeEmitter.dispose();
    }
}
