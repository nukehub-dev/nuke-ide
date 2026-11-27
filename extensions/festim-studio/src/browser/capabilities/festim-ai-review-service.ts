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
import { NukeCapabilityContextService, NukeCapabilityRegistry, NukeCapabilityResult } from 'nuke-core/lib/common/nuke-capability-protocol';
import { NukeUndoService } from 'nuke-core/lib/browser/capabilities/nuke-undo-service';
import { NUKE_AI_FESTIM_PROMPT_COMMAND, NukeAiFestimPromptCommandArgs } from 'nuke-core/lib/common/nuke-ai-command-protocol';
import { FestimStateManager } from '../festim-state-manager';
import type { FestimChangeProposal } from './festim-change-proposal-service';
import { FestimChangeProposalService } from './festim-change-proposal-service';
import type { FestimReviewFinding } from './festim-ai-prompts';
import { FestimAiChangeHistory, type FestimAppliedAiChangeInput, type FestimRecentAiChange } from './festim-ai-change-history';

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
    protected readonly subscriptions: Disposable[] = [];

    /** Fires when a proposal, undo token, or recent-change list changes. */
    readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;

    constructor(
        @inject(FestimChangeProposalService) protected readonly proposals: FestimChangeProposalService,
        @inject(NukeUndoService) protected readonly undoService: NukeUndoService,
        @inject(NukeCapabilityRegistry) protected readonly registry: NukeCapabilityRegistry,
        @inject(NukeCapabilityContextService) protected readonly contextService: NukeCapabilityContextService,
        @inject(CommandRegistry) protected readonly commands: CommandRegistry,
        @inject(FestimAiChangeHistory) protected readonly changeHistory: FestimAiChangeHistory,
        @inject(FestimStateManager) @optional() protected readonly stateManager?: FestimStateManager
    ) {
        this.subscriptions.push(
            this.proposals.onDidChange(() => this.onDidChangeEmitter.fire()),
            this.undoService.onDidChange(() => this.onDidChangeEmitter.fire()),
            this.changeHistory.onDidChange(() => this.onDidChangeEmitter.fire())
        );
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

    /** Applied finding fixes from this session, newest first. */
    getRecentChanges(): readonly (FestimRecentAiChange & { readonly undoAvailable: boolean })[] {
        return this.changeHistory.getRecentChanges().map((change) => ({
            ...change,
            undoAvailable: this.undoService.has(change.token)
        }));
    }

    /** Whether the optional NukeAI extension registered the neutral prompt command. */
    canAskNukeAi(): boolean {
        return this.commands.getCommand(NUKE_AI_FESTIM_PROMPT_COMMAND) !== undefined;
    }

    /**
     * Open NukeAI with a finding-fix prompt. The chat owns the model call; this
     * service only forwards the domain-authored prompt through the neutral
     * command bridge.
     */
    async askFindingFix(finding: FestimReviewFinding): Promise<FestimAiAskResult> {
        if (!this.canAskNukeAi()) {
            return {
                ok: false,
                message: 'NukeAI is not installed or enabled; install NukeAI to preview a finding fix.'
            };
        }
        const args: NukeAiFestimPromptCommandArgs = {
            prompt: buildFindingFixPrompt(finding, this.stateManager?.projectPath),
            displayText: findingFixDisplayText(finding)
        };
        try {
            await this.commands.executeCommand(NUKE_AI_FESTIM_PROMPT_COMMAND, args);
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
    }
}
