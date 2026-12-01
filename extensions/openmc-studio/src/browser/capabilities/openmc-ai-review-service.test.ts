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
 * Tests the OpenMC review service against the real proposal, undo, and history
 * stores with fake plan and capability registries. No Theia boot.
 */

import { describe, expect, it, vi } from 'vitest';
import { Event } from '@theia/core/lib/common/event';

vi.mock('../openmc-state-manager', () => ({ OpenMCStateManager: class OpenMCStateManager {} }));
vi.mock('./openmc-finding-capabilities', () => ({ APPLY_FINDING_FIX_CAPABILITY_ID: 'nuke.openmc.applyFindingFix' }));
vi.mock('./openmc-setup-plan-capabilities', () => ({ APPLY_SETUP_PLAN_CAPABILITY_ID: 'nuke.openmc.applySetupPlan' }));

import type {
    NukeCapability,
    NukeCapabilityContext,
    NukeCapabilityContextService,
    NukeCapabilityRegistry,
    NukeCapabilityResult
} from 'nuke-core/lib/common/nuke-capability-protocol';
import type { NukePlan } from 'nuke-core/lib/common/nuke-plan-protocol';
import type { NukePlanApplyOptions, NukePlanApplyResult, NukePlanPreviewResult } from 'nuke-core/lib/common/nuke-plan-protocol';
import type { NukePlanService } from 'nuke-core/lib/browser/capabilities/nuke-plan-service';
import { NukeUndoServiceImpl } from 'nuke-core/lib/browser/capabilities/nuke-undo-service';
import { NukeChangeHistoryImpl } from 'nuke-core/lib/browser/capabilities/nuke-change-history';
import type { OpenMCStateManager } from '../openmc-state-manager';
import { OpenMCChangeProposalService } from './openmc-change-proposal-service';
import { APPLY_FINDING_FIX_CAPABILITY_ID } from './openmc-finding-capabilities';
import { APPLY_SETUP_PLAN_CAPABILITY_ID } from './openmc-setup-plan-capabilities';
import { OpenMCAiReviewService, openMcApplyCapabilityForProposal } from './openmc-ai-review-service';

const CONTEXT: NukeCapabilityContext = {
    workspaceRoots: ['/workspace'],
    activeExtension: 'openmc-studio',
    activeOpenmcProject: '/workspace/pincell.nuke-openmc'
};

class FakePlanService implements NukePlanService {
    readonly plans = new Map<string, NukePlan>();
    readonly cancelled: string[] = [];
    readonly onDidChange = Event.None;

    async preview(): Promise<NukePlanPreviewResult> {
        return { ok: false, findings: [], warnings: [] };
    }

    async apply(_planId: string, _options: NukePlanApplyOptions): Promise<NukePlanApplyResult> {
        return { ok: false, appliedStepIds: [], rollback: 'none', rollbackErrors: [], findings: [] };
    }

    get(planId: string): NukePlan | undefined {
        return this.plans.get(planId);
    }

    list(): readonly NukePlan[] {
        return [...this.plans.values()];
    }

    cancel(planId: string): void {
        this.cancelled.push(planId);
        const plan = this.plans.get(planId);
        if (plan !== undefined) {
            plan.status = 'cancelled';
        }
    }
}

function fakeContext(): NukeCapabilityContextService {
    return { getContext: async () => CONTEXT, onDidChangeContext: Event.None };
}

function fakeRegistry(
    implementations: Readonly<Record<string, (input: unknown) => Promise<NukeCapabilityResult>>>
): NukeCapabilityRegistry {
    const capabilities = Object.entries(implementations).map(
        (entry) =>
            ({
                id: entry[0],
                title: entry[0],
                description: entry[0],
                category: ['OpenMC'],
                inputSchema: { type: 'object', properties: {} },
                risk: 'write',
                requiresConfirmation: true,
                invoke: (_input: unknown) => entry[1](_input)
            }) as NukeCapability
    );
    return {
        register: vi.fn(),
        get: (id) => capabilities.find((capability) => capability.id === id),
        getAll: () => capabilities,
        getEnabled: () => capabilities,
        ready: Promise.resolve(),
        onDidChange: Event.None
    };
}

function createProposalService(): OpenMCChangeProposalService {
    return new OpenMCChangeProposalService();
}

function createService(options: {
    proposals: OpenMCChangeProposalService;
    plans?: FakePlanService;
    registry?: NukeCapabilityRegistry;
    undo?: NukeUndoServiceImpl;
    history?: NukeChangeHistoryImpl;
    projectPath?: string;
}): {
    service: OpenMCAiReviewService;
    plans: FakePlanService;
    undo: NukeUndoServiceImpl;
    history: NukeChangeHistoryImpl;
} {
    const plans = options.plans ?? new FakePlanService();
    const undo = options.undo ?? new NukeUndoServiceImpl();
    const history = options.history ?? new NukeChangeHistoryImpl();
    const stateManager = { projectPath: options.projectPath } as unknown as OpenMCStateManager;
    const service = new OpenMCAiReviewService(
        options.proposals,
        plans,
        undo,
        history,
        options.registry ?? fakeRegistry({}),
        fakeContext(),
        stateManager
    );
    return { service, plans, undo, history };
}

describe('OpenMCAiReviewService', () => {
    it('maps a proposal scope to its scoped apply capability', () => {
        expect(openMcApplyCapabilityForProposal({ kind: 'finding-fix', scope: 'materials' })).toBe(APPLY_FINDING_FIX_CAPABILITY_ID);
        expect(openMcApplyCapabilityForProposal({ kind: 'scoped-change', scope: 'settings' })).toBe('nuke.openmc.applySettings');
        expect(openMcApplyCapabilityForProposal({ kind: 'scoped-change', scope: 'dagmc' })).toBe('nuke.openmc.applyDagmcChange');
    });

    it('lists live proposals for the active project and keeps untethered scoped changes', () => {
        const proposals = createProposalService();
        const findingFix = proposals.create({
            kind: 'finding-fix',
            scope: 'materials',
            summary: 'Fix material',
            changes: [{ path: 'materials.1', label: 'Update material', kind: 'update' }],
            before: {},
            after: {},
            provenance: {
                source: 'validation',
                projectPath: '/workspace/other.nuke-openmc',
                scope: 'materials',
                validationBefore: { valid: false, errors: 1, warnings: 0, info: 0 },
                validationAfter: { valid: true, errors: 0, warnings: 0, info: 0 }
            }
        });
        const activeFinding = proposals.create({
            kind: 'finding-fix',
            scope: 'tallies',
            summary: 'Fix tally',
            changes: [{ path: 'tallies.1', label: 'Update tally', kind: 'update' }],
            before: {},
            after: {},
            provenance: {
                source: 'validation',
                projectPath: '/workspace/pincell.nuke-openmc',
                scope: 'tallies',
                validationBefore: { valid: false, errors: 1, warnings: 0, info: 0 },
                validationAfter: { valid: true, errors: 0, warnings: 0, info: 0 }
            }
        });
        const scoped = proposals.create({
            scope: 'settings',
            summary: 'Set batches',
            changes: [{ path: 'run.batches', label: 'Set batches', kind: 'update' }],
            before: {},
            after: {}
        });
        const { service } = createService({ proposals, projectPath: '/workspace/pincell.nuke-openmc' });
        const pending = service.getPendingProposals().map((proposal) => proposal.id);
        expect(pending).toEqual([scoped.id, activeFinding.id]);
        expect(pending).not.toContain(findingFix.id);
        service.dispose();
    });

    it('lists only previewed OpenMC-domain setup plans', () => {
        const proposals = createProposalService();
        const plans = new FakePlanService();
        plans.plans.set('plan-openmc', {
            id: 'plan-openmc',
            title: 'OpenMC setup',
            summary: 'Set up',
            steps: [],
            status: 'previewed',
            createdAt: 1,
            applyMode: 'sequential-rollback',
            domain: 'openmc'
        });
        plans.plans.set('plan-applied', {
            id: 'plan-applied',
            title: 'Applied',
            summary: 'Applied',
            steps: [],
            status: 'applied',
            createdAt: 2,
            applyMode: 'sequential-rollback',
            domain: 'openmc'
        });
        plans.plans.set('plan-other', {
            id: 'plan-other',
            title: 'Other',
            summary: 'Other',
            steps: [],
            status: 'previewed',
            createdAt: 3,
            applyMode: 'sequential-rollback',
            domain: 'festim'
        });
        const { service } = createService({ proposals, plans });
        expect(service.getPendingPlans().map((plan) => plan.id)).toEqual(['plan-openmc']);
        service.dispose();
    });

    it('applies a finding fix and records the undo token in the shared history', async () => {
        const proposals = createProposalService();
        const proposal = proposals.create({
            kind: 'finding-fix',
            scope: 'materials',
            summary: 'Fix material',
            changes: [{ path: 'materials.1', label: 'Update material', kind: 'update' }],
            before: {},
            after: {}
        });
        const invoke = vi.fn(async () => ({ ok: true, undoToken: 'undo-1' }));
        const { service, history } = createService({
            proposals,
            registry: fakeRegistry({ [APPLY_FINDING_FIX_CAPABILITY_ID]: invoke })
        });
        const result = await service.applyProposal(proposal.id);
        expect(result.ok).toBe(true);
        expect(invoke).toHaveBeenCalledWith({ proposalId: proposal.id });
        expect(history.list()).toHaveLength(1);
        expect(history.list()[0]).toMatchObject({ token: 'undo-1', title: 'Fix material', domain: 'openmc' });
        expect(service.getRecentChanges()[0]).toMatchObject({ token: 'undo-1', undoAvailable: false });
        service.dispose();
    });

    it('applies a scoped proposal through its scope capability', async () => {
        const proposals = createProposalService();
        const proposal = proposals.create({
            scope: 'settings',
            summary: 'Set batches',
            changes: [{ path: 'run.batches', label: 'Set batches', kind: 'update' }],
            before: {},
            after: {}
        });
        const invoke = vi.fn(async () => ({ ok: true, undoToken: 'undo-2' }));
        const { service } = createService({
            proposals,
            registry: fakeRegistry({ 'nuke.openmc.applySettings': invoke })
        });
        const result = await service.applyProposal(proposal.id);
        expect(result.ok).toBe(true);
        expect(invoke).toHaveBeenCalledWith({ proposalId: proposal.id });
        service.dispose();
    });

    it('applies a setup plan through applySetupPlan without adding a duplicate history entry', async () => {
        const proposals = createProposalService();
        const plans = new FakePlanService();
        plans.plans.set('plan-1', {
            id: 'plan-1',
            title: 'OpenMC setup',
            summary: 'Set up',
            steps: [],
            status: 'previewed',
            createdAt: 1,
            applyMode: 'sequential-rollback',
            domain: 'openmc'
        });
        const invoke = vi.fn(async () => ({ ok: true, undoToken: 'plan-undo' }));
        const history = new NukeChangeHistoryImpl();
        const { service } = createService({
            proposals,
            plans,
            history,
            registry: fakeRegistry({ [APPLY_SETUP_PLAN_CAPABILITY_ID]: invoke })
        });
        const result = await service.applyPlan('plan-1');
        expect(result.ok).toBe(true);
        expect(invoke).toHaveBeenCalledWith({ planId: 'plan-1' });
        expect(history.list()).toHaveLength(0);
        service.dispose();
    });

    it('cancels proposals and plans without writing', () => {
        const proposals = createProposalService();
        const proposal = proposals.create({
            scope: 'settings',
            summary: 'Set batches',
            changes: [],
            before: {},
            after: {}
        });
        const plans = new FakePlanService();
        plans.plans.set('plan-1', {
            id: 'plan-1',
            title: 'OpenMC setup',
            summary: 'Set up',
            steps: [],
            status: 'previewed',
            createdAt: 1,
            applyMode: 'sequential-rollback',
            domain: 'openmc'
        });
        const { service } = createService({ proposals, plans });
        service.cancelProposal(proposal.id);
        service.cancelPlan('plan-1');
        expect(proposals.get(proposal.id)).toBeUndefined();
        expect(plans.cancelled).toEqual(['plan-1']);
        service.dispose();
    });

    it('redeems undo tokens and reports expired tokens as unavailable', async () => {
        const proposals = createProposalService();
        const undo = new NukeUndoServiceImpl();
        const history = new NukeChangeHistoryImpl();
        const token = undo.register({ title: 'Fix material', undo: async () => ({ ok: true }) });
        history.record({ token, title: 'Fix material', domain: 'openmc' });
        const { service } = createService({ proposals, undo, history });
        expect(service.getRecentChanges()[0].undoAvailable).toBe(true);
        expect((await service.undo(token)).ok).toBe(true);
        expect(service.getRecentChanges()[0].undoAvailable).toBe(false);
        expect((await service.undo(token)).ok).toBe(false);
        service.dispose();
    });
});
