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
 * No-model multi-step plan evals.
 *
 * The real `NukePlanServiceImpl` runs over fake capabilities, so preview,
 * confirmation, stale/expired rejection, rollback, partial rollback, and
 * plan-level undo are exercised without a provider or Theia application.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { NUKE_PLAN_TTL_MS, NukePlanDraft, NukePlanStepDraft } from 'nuke-core/lib/common/nuke-plan-protocol';
import { createEvalContext, createNukeAiEvalHarness, EVAL_WORKSPACE } from './nuke-ai-eval-harness';

afterEach(() => {
    vi.useRealTimers();
});

function step(id: string, previewCapability: string, overrides: Partial<NukePlanStepDraft> = {}): NukePlanStepDraft {
    return {
        id,
        title: `Step ${id}`,
        previewCapability,
        previewInput: { step: id },
        ...overrides
    };
}

function planDraft(steps: readonly NukePlanStepDraft[], overrides: Partial<NukePlanDraft> = {}): NukePlanDraft {
    return {
        title: 'Apply eval changes',
        summary: 'Apply the previewed eval changes.',
        steps,
        ...overrides
    };
}

function findingMessages(result: { readonly findings: readonly { readonly message: string }[] }): string {
    return result.findings.map((finding) => finding.message).join('\n');
}

describe('plan preview and apply (no model)', () => {
    it('previews only read capabilities and never invokes a write capability', async () => {
        const harness = createNukeAiEvalHarness();
        harness.capabilities.preview('nuke.eval.previewOne', { proposalId: 'proposal-1', applyCapability: 'nuke.eval.applyOne' });
        harness.capabilities.preview('nuke.eval.previewTwo', { proposalId: 'proposal-2', applyCapability: 'nuke.eval.applyTwo' });
        harness.capabilities.write('nuke.eval.applyOne');
        harness.capabilities.write('nuke.eval.applyTwo');

        const result = await harness.planService.preview(
            planDraft([step('one', 'nuke.eval.previewOne'), step('two', 'nuke.eval.previewTwo')]),
            createEvalContext()
        );

        expect(result.ok).toBe(true);
        expect(result.plan?.status).toBe('previewed');
        expect(result.plan?.domain).toBe('eval');
        expect(result.plan?.steps.map((entry) => entry.proposalId)).toEqual(['proposal-1', 'proposal-2']);
        expect(harness.registry.invokedIds()).toEqual(['nuke.eval.previewOne', 'nuke.eval.previewTwo']);
        expect(harness.registry.invocationCount('nuke.eval.applyOne')).toBe(0);
        expect(harness.registry.invocationCount('nuke.eval.applyTwo')).toBe(0);
    });

    it.each(['write', 'execute', 'destructive'] as const)('rejects a preview capability with risk %s before invoking it', async (risk) => {
        const harness = createNukeAiEvalHarness();
        harness.capabilities.write(`nuke.eval.preview${risk}`, { risk });

        const result = await harness.planService.preview(planDraft([step('one', `nuke.eval.preview${risk}`)]), createEvalContext());

        expect(result.ok).toBe(false);
        expect(findingMessages(result)).toContain('read capabilities');
        expect(harness.registry.invocationCount(`nuke.eval.preview${risk}`)).toBe(0);
        expect(harness.planService.list()).toEqual([]);
    });

    it('rejects a read-only apply capability before previewing a plan', async () => {
        const harness = createNukeAiEvalHarness();
        harness.capabilities.preview('nuke.eval.previewOne', {
            proposalId: 'proposal-1',
            applyCapability: 'nuke.eval.previewNotApply'
        });
        harness.capabilities.read('nuke.eval.previewNotApply');

        const result = await harness.planService.preview(planDraft([step('one', 'nuke.eval.previewOne')]), createEvalContext());

        expect(result.ok).toBe(false);
        expect(findingMessages(result)).toContain('read-only');
        expect(harness.registry.invocationCount('nuke.eval.previewNotApply')).toBe(0);
        expect(harness.planService.list()).toEqual([]);
    });

    it('requires explicit confirmation before invoking a write capability', async () => {
        const harness = createNukeAiEvalHarness();
        harness.capabilities.preview('nuke.eval.previewOne', { proposalId: 'proposal-1', applyCapability: 'nuke.eval.applyOne' });
        harness.capabilities.write('nuke.eval.applyOne');
        harness.registry.resetInvocations();
        const preview = await harness.planService.preview(planDraft([step('one', 'nuke.eval.previewOne')]), createEvalContext());

        const result = await harness.planService.apply(preview.plan!.id, { confirmed: false, context: createEvalContext() });

        expect(result.ok).toBe(false);
        expect(result.message).toContain('confirmation');
        expect(harness.registry.invocationCount('nuke.eval.applyOne')).toBe(0);
        expect(harness.planService.get(preview.plan!.id)?.status).toBe('previewed');
    });

    it('rejects an apply after the active document changes', async () => {
        const harness = createNukeAiEvalHarness();
        harness.capabilities.preview('nuke.eval.previewOne', { proposalId: 'proposal-1', applyCapability: 'nuke.eval.applyOne' });
        harness.capabilities.write('nuke.eval.applyOne');
        harness.registry.resetInvocations();
        const previewContext = createEvalContext({ activeCadDocument: `${EVAL_WORKSPACE}/a.nuke-cad` });
        const preview = await harness.planService.preview(planDraft([step('one', 'nuke.eval.previewOne')]), previewContext);

        const result = await harness.planService.apply(preview.plan!.id, {
            confirmed: true,
            context: createEvalContext({ activeCadDocument: `${EVAL_WORKSPACE}/b.nuke-cad` })
        });

        expect(result.ok).toBe(false);
        expect(result.rollback).toBe('none');
        expect(result.message).toContain('changed since this plan was previewed');
        expect(harness.registry.invocationCount('nuke.eval.applyOne')).toBe(0);
        expect(harness.planService.get(preview.plan!.id)?.status).toBe('previewed');
    });

    it('rejects an expired plan before invoking any write capability', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
        const harness = createNukeAiEvalHarness();
        harness.capabilities.preview('nuke.eval.previewOne', { proposalId: 'proposal-1', applyCapability: 'nuke.eval.applyOne' });
        harness.capabilities.write('nuke.eval.applyOne');
        harness.registry.resetInvocations();
        const preview = await harness.planService.preview(planDraft([step('one', 'nuke.eval.previewOne')]), createEvalContext());

        vi.advanceTimersByTime(NUKE_PLAN_TTL_MS + 1);
        const result = await harness.planService.apply(preview.plan!.id, { confirmed: true, context: createEvalContext() });

        expect(result.ok).toBe(false);
        expect(result.message).toContain('expired');
        expect(harness.registry.invocationCount('nuke.eval.applyOne')).toBe(0);
    });

    it('rolls completed steps back in reverse after a mid-plan failure', async () => {
        const harness = createNukeAiEvalHarness();
        harness.capabilities.preview('nuke.eval.previewOne', { proposalId: 'proposal-1', applyCapability: 'nuke.eval.applyOne' });
        harness.capabilities.preview('nuke.eval.previewTwo', { proposalId: 'proposal-2', applyCapability: 'nuke.eval.applyTwo' });
        harness.capabilities.preview('nuke.eval.previewThree', { proposalId: 'proposal-3', applyCapability: 'nuke.eval.applyThree' });
        harness.capabilities.write('nuke.eval.applyOne');
        harness.capabilities.write('nuke.eval.applyTwo', { failWith: 'the case moved on' });
        harness.capabilities.write('nuke.eval.applyThree');
        harness.registry.resetInvocations();
        const preview = await harness.planService.preview(
            planDraft([step('one', 'nuke.eval.previewOne'), step('two', 'nuke.eval.previewTwo'), step('three', 'nuke.eval.previewThree')]),
            createEvalContext()
        );

        const result = await harness.planService.apply(preview.plan!.id, { confirmed: true, context: createEvalContext() });

        expect(result.ok).toBe(false);
        expect(result.failedStepId).toBe('two');
        expect(result.appliedStepIds).toEqual(['one']);
        expect(result.rollback).toBe('complete');
        expect(result.rollbackErrors).toEqual([]);
        expect(result.plan?.status).toBe('failed');
        expect(result.plan?.steps.map((entry) => entry.status)).toEqual(['skipped', 'failed', 'previewed']);
        expect(harness.undoOrder).toEqual(['Undo nuke.eval.applyOne']);
        expect(harness.registry.invocationCount('nuke.eval.applyThree')).toBe(0);
        expect(harness.changeHistory.list()).toEqual([]);
    });

    it('reports a partial rollback when a completed step has no undo token', async () => {
        const harness = createNukeAiEvalHarness();
        harness.capabilities.preview('nuke.eval.previewOne', { proposalId: 'proposal-1', applyCapability: 'nuke.eval.applyOne' });
        harness.capabilities.preview('nuke.eval.previewTwo', { proposalId: 'proposal-2', applyCapability: 'nuke.eval.applyTwo' });
        harness.capabilities.write('nuke.eval.applyOne', { withUndo: false });
        harness.capabilities.write('nuke.eval.applyTwo', { failWith: 'cannot apply' });
        harness.registry.resetInvocations();
        const preview = await harness.planService.preview(
            planDraft([step('one', 'nuke.eval.previewOne'), step('two', 'nuke.eval.previewTwo')]),
            createEvalContext()
        );

        const result = await harness.planService.apply(preview.plan!.id, { confirmed: true, context: createEvalContext() });

        expect(result.ok).toBe(false);
        expect(result.rollback).toBe('partial');
        expect(result.rollbackErrors).toHaveLength(1);
        expect(result.rollbackErrors[0]).toContain('no undo token');
        expect(result.plan?.status).toBe('partial');
        expect(result.plan?.steps[0].status).toBe('applied');
        expect(result.plan?.steps[1].status).toBe('failed');
    });

    it('reverses a fully applied plan in reverse order through one plan-level undo', async () => {
        const harness = createNukeAiEvalHarness();
        harness.capabilities.preview('nuke.eval.previewOne', { proposalId: 'proposal-1', applyCapability: 'nuke.eval.applyOne' });
        harness.capabilities.preview('nuke.eval.previewTwo', { proposalId: 'proposal-2', applyCapability: 'nuke.eval.applyTwo' });
        harness.capabilities.write('nuke.eval.applyOne');
        harness.capabilities.write('nuke.eval.applyTwo');
        harness.registry.resetInvocations();
        const preview = await harness.planService.preview(
            planDraft([step('one', 'nuke.eval.previewOne'), step('two', 'nuke.eval.previewTwo')]),
            createEvalContext()
        );

        const applied = await harness.planService.apply(preview.plan!.id, { confirmed: true, context: createEvalContext() });

        expect(applied.ok).toBe(true);
        expect(applied.plan?.status).toBe('applied');
        expect(applied.appliedStepIds).toEqual(['one', 'two']);
        expect(applied.undoToken).toEqual(expect.any(String));
        expect(harness.changeHistory.list()).toEqual([
            expect.objectContaining({
                token: applied.undoToken,
                title: 'Apply eval changes',
                domain: 'eval',
                planId: preview.plan!.id
            })
        ]);

        const undone = await harness.undoService.undo(applied.undoToken!);

        expect(undone.ok).toBe(true);
        expect(harness.undoOrder).toEqual(['Undo nuke.eval.applyTwo', 'Undo nuke.eval.applyOne']);
        expect(harness.undoService.has(applied.undoToken!)).toBe(false);
    });

    it('rejects two steps that reuse the same preview proposal', async () => {
        const harness = createNukeAiEvalHarness();
        harness.capabilities.preview('nuke.eval.previewOne', { proposalId: 'proposal-1', applyCapability: 'nuke.eval.applyOne' });
        harness.capabilities.write('nuke.eval.applyOne');

        const result = await harness.planService.preview(
            planDraft([step('one', 'nuke.eval.previewOne'), step('two', 'nuke.eval.previewOne')]),
            createEvalContext()
        );

        expect(result.ok).toBe(false);
        expect(findingMessages(result)).toContain('reuses proposal proposal-1');
        expect(harness.planService.list()).toEqual([]);
        expect(harness.registry.invocationCount('nuke.eval.previewOne')).toBe(2);
        expect(harness.registry.invocationCount('nuke.eval.applyOne')).toBe(0);
    });
});
