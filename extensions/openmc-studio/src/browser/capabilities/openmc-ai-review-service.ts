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
 * OpenMC shared AI review service.
 *
 * UI-facing bridge between the Simulation tab review panel and the existing
 * OpenMC services. It reuses the shared proposal, plan, undo, and change-history
 * stores instead of keeping a second queue:
 *
 * - pending proposals come from {@link OpenMCChangeProposalService};
 * - previewed setup plans come from {@link NukePlanService} filtered to the
 *   `openmc` domain;
 * - apply delegates to the matching confirmation-gated capability through the
 *   registry, using the current merged context;
 * - cancel only removes a proposal or cancels a previewed plan and never
 *   writes project state;
 * - undo redeems an in-session token from {@link NukeUndoService};
 * - applied proposal changes are recorded in {@link NukeChangeHistory} with
 *   domain `openmc`; plan applies are already recorded by NukePlanService.
 *
 * @module openmc-studio/browser/capabilities
 */

import { injectable, inject, optional } from '@theia/core/shared/inversify';
import { Disposable } from '@theia/core/lib/common/disposable';
import { Emitter, Event } from '@theia/core/lib/common/event';
import { NukeCapabilityContextService, NukeCapabilityRegistry, NukeCapabilityResult } from 'nuke-core/lib/common/nuke-capability-protocol';
import { NukePlan } from 'nuke-core/lib/common/nuke-plan-protocol';
import { NukePlanService } from 'nuke-core/lib/browser/capabilities/nuke-plan-service';
import { NukeUndoService } from 'nuke-core/lib/browser/capabilities/nuke-undo-service';
import { NukeAppliedChange, NukeChangeHistory } from 'nuke-core/lib/browser/capabilities/nuke-change-history';
import { OpenMCStateManager } from '../openmc-state-manager';
import type { OpenMCChangeProposal, OpenMCChangeScope } from './openmc-change-proposal-service';
import { OpenMCChangeProposalService } from './openmc-change-proposal-service';
import { APPLY_FINDING_FIX_CAPABILITY_ID } from './openmc-finding-capabilities';
import { APPLY_SETUP_PLAN_CAPABILITY_ID } from './openmc-setup-plan-capabilities';

/** Domain recorded in the shared applied-change history. */
export const OPENMC_AI_CHANGE_DOMAIN = 'openmc';

/** Capability domain used by OpenMC setup plans. */
export const OPENMC_SETUP_PLAN_DOMAIN = 'openmc';

/** Write capability that applies one scoped proposal, keyed by proposal scope. */
export const OPENMC_APPLY_CAPABILITY_BY_SCOPE: Readonly<Record<OpenMCChangeScope, string>> = Object.freeze({
    settings: 'nuke.openmc.applySettings',
    materials: 'nuke.openmc.applyMaterialChange',
    tallies: 'nuke.openmc.applyTallyChange',
    project: 'nuke.openmc.applyProjectMetadata',
    geometry: 'nuke.openmc.applyGeometryChange',
    dagmc: 'nuke.openmc.applyDagmcChange',
    sources: 'nuke.openmc.applySourceChange'
});

/** Recent applied OpenMC change with undo availability. */
export interface OpenMcAiRecentChange extends NukeAppliedChange {
    readonly undoAvailable: boolean;
}

/** Resolve the apply capability for a stored proposal. */
export function openMcApplyCapabilityForProposal(proposal: Pick<OpenMCChangeProposal, 'kind' | 'scope'>): string {
    return proposal.kind === 'finding-fix' ? APPLY_FINDING_FIX_CAPABILITY_ID : OPENMC_APPLY_CAPABILITY_BY_SCOPE[proposal.scope];
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * Bridge the review panel to the shared OpenMC proposal, plan, undo, and
 * history services.
 */
@injectable()
export class OpenMCAiReviewService implements Disposable {
    protected readonly onDidChangeEmitter = new Emitter<void>();
    protected readonly subscriptions: Disposable[] = [];

    /** Fires when a proposal, plan, undo token, or recent-change list changes. */
    readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;

    constructor(
        @inject(OpenMCChangeProposalService) protected readonly proposals: OpenMCChangeProposalService,
        @inject(NukePlanService) protected readonly plans: NukePlanService,
        @inject(NukeUndoService) protected readonly undoService: NukeUndoService,
        @inject(NukeChangeHistory) protected readonly changeHistory: NukeChangeHistory,
        @inject(NukeCapabilityRegistry) protected readonly registry: NukeCapabilityRegistry,
        @inject(NukeCapabilityContextService) protected readonly contextService: NukeCapabilityContextService,
        @inject(OpenMCStateManager) @optional() protected readonly stateManager?: OpenMCStateManager
    ) {
        this.subscriptions.push(
            this.proposals.onDidChange(() => this.onDidChangeEmitter.fire()),
            this.plans.onDidChange(() => this.onDidChangeEmitter.fire()),
            this.undoService.onDidChange(() => this.onDidChangeEmitter.fire()),
            this.changeHistory.onDidChange(() => this.onDidChangeEmitter.fire())
        );
    }

    /** Live proposals for the active project or with no project snapshot. */
    getPendingProposals(): readonly OpenMCChangeProposal[] {
        const activeProject = this.stateManager?.projectPath;
        return this.proposals.all().filter((proposal) => {
            const previewProject = proposal.provenance?.projectPath;
            if (previewProject === undefined || activeProject === undefined) {
                return true;
            }
            return previewProject === activeProject;
        });
    }

    /** Previewed setup plans in the OpenMC domain, newest first. */
    getPendingPlans(): readonly NukePlan[] {
        return this.plans.list().filter((plan) => plan.domain === OPENMC_SETUP_PLAN_DOMAIN && plan.status === 'previewed');
    }

    /** Applied OpenMC changes from this session, newest first. */
    getRecentChanges(): readonly OpenMcAiRecentChange[] {
        return this.changeHistory
            .list()
            .filter((change) => change.domain === OPENMC_AI_CHANGE_DOMAIN)
            .map((change) => ({ ...change, undoAvailable: this.undoService.has(change.token) }));
    }

    /** Cancel a pending proposal. This never writes project state. */
    cancelProposal(proposalId: string): void {
        this.proposals.remove(proposalId);
    }

    /** Cancel a previewed setup plan. This never writes project state. */
    cancelPlan(planId: string): void {
        this.plans.cancel(planId);
    }

    /**
     * Apply one proposal through its matching capability. The caller shows the
     * shared confirmation first; the capability keeps its own stale and
     * cross-scope checks, undo registration, and confirmation contract.
     */
    async applyProposal(proposalId: string): Promise<NukeCapabilityResult> {
        const proposal = this.proposals.get(proposalId);
        if (proposal === undefined) {
            return { ok: false, message: 'This preview is missing or has expired. Preview the change again.' };
        }
        const capabilityId = openMcApplyCapabilityForProposal(proposal);
        const result = await this.invokeCapability(capabilityId, { proposalId });
        if (result.ok && result.undoToken !== undefined) {
            this.changeHistory.record({
                token: result.undoToken,
                title: proposal.summary,
                domain: OPENMC_AI_CHANGE_DOMAIN
            });
        }
        return result;
    }

    /**
     * Apply one previewed setup plan through `nuke.openmc.applySetupPlan`. The
     * capability re-checks drift and the full candidate, delegates to the plan
     * service, and records the plan-level history entry itself.
     */
    async applyPlan(planId: string): Promise<NukeCapabilityResult> {
        const plan = this.plans.get(planId);
        if (plan === undefined) {
            return { ok: false, message: 'This setup plan is missing or has expired. Preview it again.' };
        }
        if (plan.domain !== OPENMC_SETUP_PLAN_DOMAIN) {
            return { ok: false, message: 'This plan is not an OpenMC setup plan.' };
        }
        if (plan.status !== 'previewed') {
            return { ok: false, message: `This setup plan is ${plan.status} and cannot be applied.` };
        }
        return this.invokeCapability(APPLY_SETUP_PLAN_CAPABILITY_ID, { planId });
    }

    /** Redeem an in-session undo token. */
    async undo(token: string): Promise<NukeCapabilityResult> {
        try {
            return await this.undoService.undo(token);
        } catch (error) {
            return { ok: false, message: errorMessage(error) };
        }
    }

    /** Invoke one enabled capability with the current merged context. */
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
