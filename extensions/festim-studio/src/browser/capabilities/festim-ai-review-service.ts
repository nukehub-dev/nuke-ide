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
 * FESTIM AI review service.
 *
 * UI-facing bridge between the Results tab and the existing FESTIM
 * capabilities:
 *
 * - read calls (`explainFinding`, `summarizeRun`, `compareRuns`) invoke the
 *   registered read capabilities through nuke-core;
 * - finding fixes are previewed by the chat (via the neutral NukeAI prompt
 *   command) and stored in the shared {@link FestimChangeProposalService};
 * - apply invokes `nuke.festim.applyFindingFix`, which keeps the existing
 *   confirmation, stale-snapshot, scoped-write, and undo semantics;
 * - applied finding fixes are kept in a small in-session list so Results can
 *   offer Undo without persisting any token across reloads.
 *
 * The service never invents a proposal, never writes case state directly, and
 * does not import nuke-ai.
 *
 * @module festim-studio/browser/capabilities
 */

import { injectable, inject, optional } from '@theia/core/shared/inversify';
import { Disposable } from '@theia/core/lib/common/disposable';
import { CommandRegistry } from '@theia/core/lib/common/command';
import { Emitter, Event } from '@theia/core/lib/common/event';
import {
    NukeCapabilityContext,
    NukeCapabilityContextService,
    NukeCapabilityRegistry,
    NukeCapabilityResult
} from 'nuke-core/lib/common/nuke-capability-protocol';
import { NukeUndoService } from 'nuke-core/lib/browser/capabilities/nuke-undo-service';
import {
    NUKE_AI_FESTIM_PROMPT_COMMAND,
    NUKE_AI_PROMPT_COMMAND,
    NukeAiPromptCommandArgs
} from 'nuke-core/lib/common/nuke-ai-command-protocol';
import {
    NukePromptActionRegistry,
    isNukePromptContextSatisfied,
    resolveNukePromptActionPrompt
} from 'nuke-core/lib/common/nuke-prompt-action-protocol';
import type { NukeAskAiActionLike } from 'nuke-essentials/lib/theme/browser/components';
import { FestimStateManager } from '../festim-state-manager';
import type { FestimChangeProposal } from './festim-change-proposal-service';
import { FestimChangeProposalService, isFestimScopedChangeScope } from './festim-change-proposal-service';
import type { FestimReviewFinding } from './festim-ai-prompts';
import { FestimAiChangeHistory, type FestimAppliedAiChangeInput, type FestimRecentAiChange } from './festim-ai-change-history';
import { suggestFestimAskAiActions, type FestimAskAiSuggestion, type FestimAskAiSuggestionInput } from './festim-prompt-actions';

export type { FestimAppliedAiChangeInput, FestimRecentAiChange } from './festim-ai-change-history';
import { buildFindingFixPrompt, findingFixDisplayText } from './festim-ai-prompts';

/** Result of asking NukeAI to prepare a fix. */
export interface FestimAiAskResult {
    readonly ok: boolean;
    readonly message?: string;
}

/** Input for the run-summary read. */
export interface FestimAiRunSummaryInput {
    readonly runId?: number;
    readonly workingDirectory?: string;
    readonly logLines?: number;
}

/** Input for the run-comparison read. */
export interface FestimAiRunComparisonInput {
    readonly baselineRunId?: number;
    readonly candidateRunId?: number;
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * Bridge the Results UI to the existing FESTIM AI capabilities and the shared
 * proposal/undo services.
 */
@injectable()
export class FestimAiReviewService implements Disposable {
    protected readonly onDidChangeEmitter = new Emitter<void>();
    protected readonly onDidChangeAskAiActionsEmitter = new Emitter<void>();
    protected readonly subscriptions: Disposable[] = [];

    /** Fires when a proposal, undo token, or recent-change list changes. */
    readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;

    /** Fires when the available prompt actions or their context may have changed. */
    readonly onDidChangeAskAiActions: Event<void> = this.onDidChangeAskAiActionsEmitter.event;

    constructor(
        @inject(FestimChangeProposalService) protected readonly proposals: FestimChangeProposalService,
        @inject(NukeUndoService) protected readonly undoService: NukeUndoService,
        @inject(NukeCapabilityRegistry) protected readonly registry: NukeCapabilityRegistry,
        @inject(NukeCapabilityContextService) protected readonly contextService: NukeCapabilityContextService,
        @inject(CommandRegistry) protected readonly commands: CommandRegistry,
        @inject(FestimAiChangeHistory) protected readonly changeHistory: FestimAiChangeHistory,
        @inject(FestimStateManager) @optional() protected readonly stateManager?: FestimStateManager,
        @inject(NukePromptActionRegistry) @optional() protected readonly promptActions?: NukePromptActionRegistry
    ) {
        this.subscriptions.push(
            this.proposals.onDidChange(() => this.onDidChangeEmitter.fire()),
            this.undoService.onDidChange(() => this.onDidChangeEmitter.fire()),
            this.changeHistory.onDidChange(() => this.onDidChangeEmitter.fire()),
            this.contextService.onDidChangeContext(() => this.onDidChangeAskAiActionsEmitter.fire())
        );
        if (this.promptActions !== undefined) {
            this.subscriptions.push(this.promptActions.onDidChange(() => this.onDidChangeAskAiActionsEmitter.fire()));
        }
    }

    /** Pending finding-fix proposals created by the chat or a reused preview. */
    getPendingFindingFixes(): readonly FestimChangeProposal[] {
        const activeCase = this.stateManager?.projectPath;
        return this.proposals.all().filter((proposal) => {
            if (proposal.kind !== 'finding-fix') {
                return false;
            }
            if (activeCase === undefined || proposal.provenance === undefined) {
                return true;
            }
            return proposal.provenance.casePath === activeCase;
        });
    }

    /** Pending generic scoped-change proposals for the adapter-owned scopes. */
    getPendingScopedChanges(): readonly FestimChangeProposal[] {
        return this.proposals.all().filter((proposal) => proposal.kind === 'scoped-change' && isFestimScopedChangeScope(proposal.scope));
    }

    /** Applied finding fixes from this session, newest first. */
    getRecentChanges(): readonly (FestimRecentAiChange & { readonly undoAvailable: boolean })[] {
        return this.changeHistory.getRecentChanges().map((change) => ({
            ...change,
            undoAvailable: this.undoService.has(change.token)
        }));
    }

    /**
     * The neutral prompt command registered by NukeAI. Prefer the generic
     * command; the FESTIM alias stays as a one-release compatibility fallback.
     */
    getAskAiCommandId(): string | undefined {
        if (this.commands.getCommand(NUKE_AI_PROMPT_COMMAND) !== undefined) {
            return NUKE_AI_PROMPT_COMMAND;
        }
        if (this.commands.getCommand(NUKE_AI_FESTIM_PROMPT_COMMAND) !== undefined) {
            return NUKE_AI_FESTIM_PROMPT_COMMAND;
        }
        return undefined;
    }

    /** Whether the optional NukeAI extension registered a neutral prompt command. */
    canAskNukeAi(): boolean {
        return this.getAskAiCommandId() !== undefined;
    }

    /**
     * Resolve the registered FESTIM prompt actions against the current context.
     *
     * An action is returned only when the generic (or fallback) prompt command
     * exists, its required context fields are present, its required read
     * capabilities are enabled, and its prompt resolves to non-empty text.
     * Returning an empty list is the signal for the shared controls to hide.
     */
    async getAskAiActions(): Promise<readonly NukeAskAiActionLike[]> {
        const promptActions = this.promptActions;
        if (promptActions === undefined || !this.canAskNukeAi()) {
            return [];
        }
        try {
            await promptActions.ready;
            const context = await this.contextService.getContext();
            const enabled = new Set(this.registry.getEnabled(context).map((capability) => capability.id));
            const resolved: NukeAskAiActionLike[] = [];
            for (const action of promptActions.getAll()) {
                if (!action.id.startsWith('nuke.festim.')) {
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
        } catch {
            return [];
        }
    }

    /**
     * Rank at most `limit` read-only next actions from the current validation
     * and run state. Suggestions reference resolved actions only and never
     * apply an edit.
     */
    async getAskAiSuggestions(limit = 3): Promise<readonly FestimAskAiSuggestion[]> {
        const actions = await this.getAskAiActions();
        if (actions.length === 0) {
            return [];
        }
        let context: NukeCapabilityContext;
        try {
            context = await this.contextService.getContext();
        } catch {
            return [];
        }
        const input: FestimAskAiSuggestionInput = {
            errors: context.validationSummary?.errors ?? 0,
            warnings: context.validationSummary?.warnings ?? 0,
            ...(context.runState !== undefined ? { runState: context.runState } : {}),
            ...(context.hasFestimCase !== undefined ? { hasFestimCase: context.hasFestimCase } : {}),
            ...(context.activeCadDocument !== undefined && context.activeCadDocument.trim().length > 0
                ? { hasActiveCadDocument: true }
                : {})
        };
        return suggestFestimAskAiActions(actions, input, limit);
    }

    /**
     * Resolve one registered FESTIM prompt action against the current context
     * and open the neutral NukeAI command. This never invokes a capability and
     * never writes case state; the optional `capability`/`command` fields are
     * intentionally not executed.
     */
    async executeAskAiAction(actionId: string): Promise<FestimAiAskResult> {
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
            if (action === undefined || !action.id.startsWith('nuke.festim.')) {
                return { ok: false, message: `The ${actionId} action is not available in the current build.` };
            }
            const context = await this.contextService.getContext();
            if ((action.requiredContext ?? []).some((field) => !isNukePromptContextSatisfied(context, field))) {
                return {
                    ok: false,
                    message: `${action.title} needs more active FESTIM context; open a case or select the target item first.`
                };
            }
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

    /**
     * Open NukeAI with a finding-fix prompt. The chat owns the model call; this
     * service only forwards the domain-authored prompt through the neutral
     * command bridge. The generic command is preferred over the deprecated
     * FESTIM alias, and both keep the case precondition.
     */
    async askFindingFix(finding: FestimReviewFinding): Promise<FestimAiAskResult> {
        const commandId = this.getAskAiCommandId();
        if (commandId === undefined) {
            return {
                ok: false,
                message: 'NukeAI is not installed or enabled; install NukeAI to preview a finding fix.'
            };
        }
        const args: NukeAiPromptCommandArgs = {
            prompt: buildFindingFixPrompt(finding, this.stateManager?.projectPath),
            displayText: findingFixDisplayText(finding),
            precondition: {
                kind: 'context',
                field: 'hasFestimCase',
                message: 'Load a FESTIM case before asking NukeAI to fix a finding.'
            }
        };
        try {
            await this.commands.executeCommand(commandId, args);
            return { ok: true };
        } catch (error) {
            return { ok: false, message: `NukeAI could not open the fixing chat: ${errorMessage(error)}` };
        }
    }

    /** Read-only explanation for one validation or run-log finding. */
    explainFinding(finding: FestimReviewFinding): Promise<NukeCapabilityResult> {
        return this.invokeCapability('nuke.festim.explainFinding', { finding });
    }

    /** Read-only run summary over recorded history, CSV exports, and the log tail. */
    summarizeRun(input: FestimAiRunSummaryInput = {}): Promise<NukeCapabilityResult> {
        return this.invokeCapability('nuke.festim.summarizeRun', input);
    }

    /** Read-only comparison of two recorded runs. */
    compareRuns(input: FestimAiRunComparisonInput = {}): Promise<NukeCapabilityResult> {
        return this.invokeCapability('nuke.festim.compareRuns', input);
    }

    /** Cancel a pending proposal. This never writes case state. */
    cancelProposal(proposalId: string): void {
        this.proposals.remove(proposalId);
    }

    /**
     * Apply a pending finding fix through the existing capability. The caller
     * is responsible for showing an explicit confirmation first.
     */
    async applyFindingFix(proposalId: string): Promise<NukeCapabilityResult> {
        const proposal = this.proposals.get(proposalId);
        if (!proposal || proposal.kind !== 'finding-fix') {
            return { ok: false, message: 'This finding-fix preview is missing or has expired. Preview the fix again.' };
        }
        const result = await this.invokeCapability('nuke.festim.applyFindingFix', { proposalId });
        if (result.ok && result.undoToken !== undefined) {
            this.recordAppliedChange({ token: result.undoToken, title: proposal.summary, proposalId: proposal.id });
        }
        return result;
    }

    /**
     * Apply a pending generic scoped-change preview through the matching
     * capability. The caller is responsible for showing an explicit
     * confirmation first.
     */
    async applyScopedChange(proposalId: string): Promise<NukeCapabilityResult> {
        const proposal = this.proposals.get(proposalId);
        if (!proposal || proposal.kind !== 'scoped-change' || !isFestimScopedChangeScope(proposal.scope)) {
            return { ok: false, message: 'This scoped-change preview is missing or has expired. Preview the change again.' };
        }
        const result = await this.invokeCapability('nuke.festim.applyScopedChange', { proposalId });
        if (result.ok && result.undoToken !== undefined) {
            this.recordAppliedChange({ token: result.undoToken, title: proposal.summary, proposalId: proposal.id });
        }
        return result;
    }

    /** Apply a pending proposal through the capability that owns its kind. */
    applyProposal(proposal: FestimChangeProposal): Promise<NukeCapabilityResult> {
        return proposal.kind === 'finding-fix' ? this.applyFindingFix(proposal.id) : this.applyScopedChange(proposal.id);
    }

    /** Redeem an undo token from the in-session list. */
    async undo(token: string): Promise<NukeCapabilityResult> {
        const result = await this.undoService.undo(token);
        if (result.ok) {
            this.changeHistory.remove(token);
        }
        return result;
    }

    /**
     * Record one applied finding fix. The capability calls this after apply so
     * chat-driven and panel-driven applies share the same recent list.
     */
    recordAppliedChange(input: FestimAppliedAiChangeInput): void {
        this.changeHistory.record(input);
    }

    /** Invoke one enabled read/apply capability with the ambient context. */
    protected async invokeCapability(capabilityId: string, input: unknown): Promise<NukeCapabilityResult> {
        try {
            await this.registry.ready;
            const context = await this.contextService.getContext();
            const capability = this.registry.getEnabled(context).find((candidate) => candidate.id === capabilityId);
            if (capability === undefined) {
                return {
                    ok: false,
                    message: `The ${capabilityId} capability is not available in the current build or workspace.`
                };
            }
            return await capability.invoke(input, context);
        } catch (error) {
            return { ok: false, message: errorMessage(error) };
        }
    }

    dispose(): void {
        for (const subscription of this.subscriptions.splice(0)) {
            subscription.dispose();
        }
        this.onDidChangeEmitter.dispose();
        this.onDidChangeAskAiActionsEmitter.dispose();
    }
}
