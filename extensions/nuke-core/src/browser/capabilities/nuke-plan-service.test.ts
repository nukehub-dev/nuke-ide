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

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Event } from '@theia/core/lib/common/event';
import { NukeCapability, NukeCapabilityContext, NukeCapabilityRegistry, NukeCapabilityResult } from '../../common/nuke-capability-protocol';
import {
    NUKE_PLAN_MAX_PLANS,
    NUKE_PLAN_MAX_STEPS,
    NUKE_PLAN_TTL_MS,
    NukePlanDraft,
    NukePlanStepDraft
} from '../../common/nuke-plan-protocol';
import { NukeChangeHistoryImpl } from './nuke-change-history';
import { NukePlanServiceImpl } from './nuke-plan-service';
import { NukeUndoServiceImpl } from './nuke-undo-service';

afterEach(() => {
    vi.useRealTimers();
});

class TestRegistry implements NukeCapabilityRegistry {
    protected readonly capabilities = new Map<string, NukeCapability>();

    readonly ready: Promise<void> = Promise.resolve();
    readonly onDidChange: Event<void> = () => ({ dispose: () => undefined });

    register(capability: NukeCapability): void {
        this.capabilities.set(capability.id, capability);
    }

    get(id: string): NukeCapability | undefined {
        return this.capabilities.get(id);
    }

    getAll(): readonly NukeCapability[] {
        return Array.from(this.capabilities.values());
    }

    getEnabled(): readonly NukeCapability[] {
        return this.getAll();
    }
}

interface Harness {
    registry: TestRegistry;
    undo: NukeUndoServiceImpl;
    history: NukeChangeHistoryImpl;
    service: NukePlanServiceImpl;
}

function createHarness(capabilities: readonly NukeCapability[] = []): Harness {
    const registry = new TestRegistry();
    for (const capability of capabilities) {
        registry.register(capability);
    }
    const undo = new NukeUndoServiceImpl();
    const history = new NukeChangeHistoryImpl();
    const service = new NukePlanServiceImpl(registry, undo, history);
    return { registry, undo, history, service };
}

function fakeCapability(options: {
    id: string;
    risk: NukeCapability['risk'];
    invoke: NukeCapability['invoke'];
    when?: NukeCapability['when'];
}): NukeCapability {
    return {
        id: options.id,
        title: options.id,
        description: `Capability ${options.id}.`,
        category: ['Test'],
        inputSchema: { type: 'object', properties: {} },
        risk: options.risk,
        invoke: options.invoke,
        ...(options.when ? { when: options.when } : {})
    };
}

function previewCapability(
    id: string,
    proposal: string | (() => string | undefined),
    options: { applyCapability?: string; risk?: NukeCapability['risk']; warnings?: readonly string[] } = {}
): NukeCapability {
    return fakeCapability({
        id,
        risk: options.risk ?? 'read',
        invoke: vi.fn(async (): Promise<NukeCapabilityResult> => {
            const proposalId = typeof proposal === 'function' ? proposal() : proposal;
            if (proposalId === undefined) {
                return { ok: true };
            }
            return {
                ok: true,
                ...(options.warnings !== undefined ? { warnings: options.warnings } : {}),
                changeSet: {
                    id: proposalId,
                    title: id,
                    summary: `${id} preview`,
                    changes: [],
                    ...(options.applyCapability !== undefined ? { applyCapability: options.applyCapability } : {})
                }
            };
        })
    });
}

function applyCapability(id: string, invoke: NukeCapability['invoke']): NukeCapability {
    return fakeCapability({ id, risk: 'write', invoke: vi.fn(invoke) });
}

function context(overrides: Partial<NukeCapabilityContext> = {}): NukeCapabilityContext {
    return { workspaceRoots: ['/workspace'], ...overrides };
}

function step(id: string, previewCapabilityId: string, overrides: Partial<NukePlanStepDraft> = {}): NukePlanStepDraft {
    return {
        id,
        title: `Step ${id}`,
        previewCapability: previewCapabilityId,
        previewInput: { step: id },
        ...overrides
    };
}

function planDraft(steps: readonly NukePlanStepDraft[], overrides: Partial<NukePlanDraft> = {}): NukePlanDraft {
    return {
        title: 'Apply changes',
        summary: 'Apply the previewed changes.',
        steps,
        ...overrides
    };
}

function findingMessages(result: { findings: readonly { message: string }[] }): string {
    return result.findings.map((finding) => finding.message).join('\n');
}

describe('NukePlanService', () => {
    it('previews read-only steps and applies them in order with one plan-level undo', async () => {
        const { registry, undo, history, service } = createHarness();
        const order: string[] = [];
        registry.register(previewCapability('nuke.example.previewOne', 'proposal-1', { applyCapability: 'nuke.example.applyOne' }));
        registry.register(previewCapability('nuke.example.previewTwo', 'proposal-2', { applyCapability: 'nuke.example.applyTwo' }));
        const applyOne = applyCapability('nuke.example.applyOne', async () => ({
            ok: true,
            undoToken: undo.register({
                title: 'Undo one',
                undo: async () => {
                    order.push('one');
                    return { ok: true };
                }
            })
        }));
        const applyTwo = applyCapability('nuke.example.applyTwo', async () => ({
            ok: true,
            undoToken: undo.register({
                title: 'Undo two',
                undo: async () => {
                    order.push('two');
                    return { ok: true };
                }
            })
        }));
        registry.register(applyOne);
        registry.register(applyTwo);
        const applyContext = context();

        const preview = await service.preview(
            planDraft([step('one', 'nuke.example.previewOne'), step('two', 'nuke.example.previewTwo')]),
            applyContext
        );

        expect(preview.ok).toBe(true);
        expect(preview.plan?.status).toBe('previewed');
        expect(preview.plan?.domain).toBe('example');
        expect(preview.plan?.applyMode).toBe('sequential-rollback');
        expect(preview.plan?.steps.map((entry) => entry.proposalId)).toEqual(['proposal-1', 'proposal-2']);
        expect(preview.plan?.steps.map((entry) => entry.status)).toEqual(['previewed', 'previewed']);
        expect(preview.plan?.steps[0].applyCapability).toBeUndefined();
        expect(preview.plan?.steps[0].changeSet?.applyCapability).toBe('nuke.example.applyOne');
        expect(preview.plan?.expiresAt).toBe((preview.plan?.createdAt ?? 0) + NUKE_PLAN_TTL_MS);
        expect(vi.mocked(applyOne.invoke)).not.toHaveBeenCalled();

        const result = await service.apply(preview.plan!.id, { confirmed: true, context: applyContext });

        expect(result.ok).toBe(true);
        expect(result.plan?.status).toBe('applied');
        expect(result.appliedStepIds).toEqual(['one', 'two']);
        expect(result.rollback).toBe('none');
        expect(result.rollbackErrors).toEqual([]);
        expect(result.undoToken).toEqual(expect.any(String));
        expect(vi.mocked(applyOne.invoke)).toHaveBeenCalledWith({ proposalId: 'proposal-1' }, applyContext);
        expect(vi.mocked(applyTwo.invoke)).toHaveBeenCalledWith({ proposalId: 'proposal-2' }, applyContext);
        expect(history.list()).toEqual([
            expect.objectContaining({
                token: result.undoToken,
                title: 'Apply changes',
                domain: 'example',
                planId: preview.plan!.id
            })
        ]);

        const undoResult = await undo.undo(result.undoToken!);

        expect(undoResult.ok).toBe(true);
        expect(order).toEqual(['two', 'one']);
    });

    it.each(['write', 'execute', 'destructive'] as const)('rejects a %s preview capability before invoking it', async (risk) => {
        const { registry, service } = createHarness();
        const capability = previewCapability(`nuke.example.preview${risk}`, 'proposal-1', { risk });
        registry.register(capability);

        const result = await service.preview(planDraft([step('one', capability.id)]), context());

        expect(result.ok).toBe(false);
        expect(findingMessages(result)).toContain('read capabilities');
        expect(vi.mocked(capability.invoke)).not.toHaveBeenCalled();
        expect(service.list()).toEqual([]);
    });

    it('uses an explicit apply capability and apply input when supplied', async () => {
        const { registry, service } = createHarness();
        const preview = previewCapability('nuke.example.previewOne', 'proposal-1', { applyCapability: 'nuke.example.applyFromChangeSet' });
        const fromChangeSet = applyCapability('nuke.example.applyFromChangeSet', async () => ({ ok: true, undoToken: 'token-a' }));
        const explicit = applyCapability('nuke.example.applyExplicit', async () => ({ ok: true, undoToken: 'token-b' }));
        registry.register(preview);
        registry.register(fromChangeSet);
        registry.register(explicit);
        const previewResult = await service.preview(
            planDraft([
                step('one', preview.id, {
                    applyCapability: 'nuke.example.applyExplicit',
                    applyInput: { proposalId: 'proposal-1', mode: 'explicit' }
                })
            ]),
            context()
        );

        const result = await service.apply(previewResult.plan!.id, { confirmed: true, context: context() });

        expect(result.ok).toBe(true);
        expect(vi.mocked(fromChangeSet.invoke)).not.toHaveBeenCalled();
        expect(vi.mocked(explicit.invoke)).toHaveBeenCalledWith(
            { proposalId: 'proposal-1', mode: 'explicit' },
            expect.objectContaining({ workspaceRoots: ['/workspace'] })
        );
    });

    it('rejects a plan with more than the maximum number of steps', async () => {
        const { registry, service } = createHarness();
        const capability = previewCapability('nuke.example.previewAll', 'proposal-1');
        registry.register(capability);
        const steps = Array.from({ length: NUKE_PLAN_MAX_STEPS + 1 }, (_, index) => step(`step-${index}`, capability.id));

        const result = await service.preview(planDraft(steps), context());

        expect(result.ok).toBe(false);
        expect(findingMessages(result)).toContain(`at most ${NUKE_PLAN_MAX_STEPS}`);
        expect(vi.mocked(capability.invoke)).not.toHaveBeenCalled();
    });

    it('rejects duplicate step ids before invoking any preview', async () => {
        const { registry, service } = createHarness();
        const first = previewCapability('nuke.example.previewFirst', 'proposal-1');
        const second = previewCapability('nuke.example.previewSecond', 'proposal-2');
        registry.register(first);
        registry.register(second);

        const result = await service.preview(planDraft([step('same', first.id), step('same', second.id)]), context());

        expect(result.ok).toBe(false);
        expect(findingMessages(result)).toContain('Duplicate plan step id');
        expect(vi.mocked(first.invoke)).not.toHaveBeenCalled();
        expect(vi.mocked(second.invoke)).not.toHaveBeenCalled();
    });

    it('rejects two steps that reuse the same preview capability and proposal', async () => {
        const { registry, service } = createHarness();
        const capability = previewCapability('nuke.example.previewOne', 'proposal-1', { applyCapability: 'nuke.example.applyOne' });
        registry.register(capability);
        registry.register(applyCapability('nuke.example.applyOne', async () => ({ ok: true })));

        const result = await service.preview(planDraft([step('one', capability.id), step('two', capability.id)]), context());

        expect(result.ok).toBe(false);
        expect(findingMessages(result)).toContain('reuses proposal proposal-1');
        expect(service.list()).toEqual([]);
    });

    it('rejects a preview result without a change set', async () => {
        const { registry, service } = createHarness();
        const capability = previewCapability('nuke.example.previewOne', () => undefined);
        registry.register(capability);

        const result = await service.preview(planDraft([step('one', capability.id)]), context());

        expect(result.ok).toBe(false);
        expect(findingMessages(result)).toContain('did not return a changeSet');
        expect(service.list()).toEqual([]);
    });

    it('rejects a change set without a write apply capability', async () => {
        const missingHarness = createHarness();
        const missing = previewCapability('nuke.example.previewOne', 'proposal-1');
        missingHarness.registry.register(missing);

        const missingResult = await missingHarness.service.preview(planDraft([step('one', missing.id)]), context());

        expect(missingResult.ok).toBe(false);
        expect(findingMessages(missingResult)).toContain('did not name an apply capability');

        const readOnlyHarness = createHarness();
        const readOnly = previewCapability('nuke.example.previewTwo', 'proposal-2', { applyCapability: 'nuke.example.previewNotWrite' });
        readOnlyHarness.registry.register(readOnly);
        readOnlyHarness.registry.register(previewCapability('nuke.example.previewNotWrite', 'proposal-3'));

        const readOnlyResult = await readOnlyHarness.service.preview(planDraft([step('one', readOnly.id)]), context());

        expect(readOnlyResult.ok).toBe(false);
        expect(findingMessages(readOnlyResult)).toContain('read-only');
    });

    it('requires explicit confirmation before invoking a write capability', async () => {
        const { registry, service } = createHarness();
        const preview = previewCapability('nuke.example.previewOne', 'proposal-1', { applyCapability: 'nuke.example.applyOne' });
        const apply = applyCapability('nuke.example.applyOne', async () => ({ ok: true, undoToken: 'token-1' }));
        registry.register(preview);
        registry.register(apply);
        const draft = planDraft([step('one', preview.id)]);
        const previewResult = await service.preview(draft, context());

        const result = await service.apply(previewResult.plan!.id, { confirmed: false, context: context() });

        expect(result.ok).toBe(false);
        expect(result.message).toContain('confirmation');
        expect(vi.mocked(apply.invoke)).not.toHaveBeenCalled();
        expect(service.get(previewResult.plan!.id)?.status).toBe('previewed');
    });

    it('rejects an expired plan', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
        const { registry, service } = createHarness();
        const preview = previewCapability('nuke.example.previewOne', 'proposal-1', { applyCapability: 'nuke.example.applyOne' });
        const apply = applyCapability('nuke.example.applyOne', async () => ({ ok: true, undoToken: 'token-1' }));
        registry.register(preview);
        registry.register(apply);
        const previewResult = await service.preview(planDraft([step('one', preview.id)]), context());

        vi.advanceTimersByTime(NUKE_PLAN_TTL_MS + 1);
        const result = await service.apply(previewResult.plan!.id, { confirmed: true, context: context() });

        expect(result.ok).toBe(false);
        expect(result.message).toContain('expired');
        expect(vi.mocked(apply.invoke)).not.toHaveBeenCalled();
    });

    it('rejects a cancelled plan', async () => {
        const { registry, service } = createHarness();
        const preview = previewCapability('nuke.example.previewOne', 'proposal-1', { applyCapability: 'nuke.example.applyOne' });
        const apply = applyCapability('nuke.example.applyOne', async () => ({ ok: true, undoToken: 'token-1' }));
        registry.register(preview);
        registry.register(apply);
        const previewResult = await service.preview(planDraft([step('one', preview.id)]), context());

        service.cancel(previewResult.plan!.id);
        const result = await service.apply(previewResult.plan!.id, { confirmed: true, context: context() });

        expect(result.ok).toBe(false);
        expect(result.message).toContain('cancelled');
        expect(service.get(previewResult.plan!.id)?.status).toBe('cancelled');
        expect(vi.mocked(apply.invoke)).not.toHaveBeenCalled();
    });

    it('rejects an unknown plan', async () => {
        const { service } = createHarness();

        const result = await service.apply('missing-plan', { confirmed: true, context: context() });

        expect(result.ok).toBe(false);
        expect(result.plan).toBeUndefined();
        expect(result.rollback).toBe('none');
        expect(result.findings[0].message).toContain('No plan');
    });

    it('rolls back every completed step in reverse after a mid-plan failure', async () => {
        const { registry, undo, history, service } = createHarness();
        const order: string[] = [];
        let firstToken = '';
        registry.register(previewCapability('nuke.example.previewOne', 'proposal-1', { applyCapability: 'nuke.example.applyOne' }));
        registry.register(previewCapability('nuke.example.previewTwo', 'proposal-2', { applyCapability: 'nuke.example.applyTwo' }));
        registry.register(previewCapability('nuke.example.previewThree', 'proposal-3', { applyCapability: 'nuke.example.applyThree' }));
        registry.register(
            applyCapability('nuke.example.applyOne', async () => {
                firstToken = undo.register({
                    title: 'Undo one',
                    undo: async () => {
                        order.push('one');
                        return { ok: true };
                    }
                });
                return { ok: true, undoToken: firstToken };
            })
        );
        const applyTwo = applyCapability('nuke.example.applyTwo', async () => ({ ok: false, message: 'state moved on' }));
        const applyThree = applyCapability('nuke.example.applyThree', async () => ({ ok: true, undoToken: 'token-3' }));
        registry.register(applyTwo);
        registry.register(applyThree);
        const previewResult = await service.preview(
            planDraft([
                step('one', 'nuke.example.previewOne'),
                step('two', 'nuke.example.previewTwo'),
                step('three', 'nuke.example.previewThree')
            ]),
            context()
        );

        const result = await service.apply(previewResult.plan!.id, { confirmed: true, context: context() });

        expect(result.ok).toBe(false);
        expect(result.failedStepId).toBe('two');
        expect(result.appliedStepIds).toEqual(['one']);
        expect(result.rollback).toBe('complete');
        expect(result.rollbackErrors).toEqual([]);
        expect(result.plan?.status).toBe('failed');
        expect(result.plan?.steps.map((entry) => entry.status)).toEqual(['skipped', 'failed', 'previewed']);
        expect(order).toEqual(['one']);
        expect(undo.has(firstToken)).toBe(false);
        expect(vi.mocked(applyThree.invoke)).not.toHaveBeenCalled();
        expect(history.list()).toEqual([]);
    });

    it('reports a partial rollback when a completed step has no undo token', async () => {
        const { registry, service } = createHarness();
        registry.register(previewCapability('nuke.example.previewOne', 'proposal-1', { applyCapability: 'nuke.example.applyOne' }));
        registry.register(previewCapability('nuke.example.previewTwo', 'proposal-2', { applyCapability: 'nuke.example.applyTwo' }));
        registry.register(applyCapability('nuke.example.applyOne', async () => ({ ok: true })));
        registry.register(applyCapability('nuke.example.applyTwo', async () => ({ ok: false, message: 'cannot apply' })));
        const previewResult = await service.preview(
            planDraft([step('one', 'nuke.example.previewOne'), step('two', 'nuke.example.previewTwo')]),
            context()
        );

        const result = await service.apply(previewResult.plan!.id, { confirmed: true, context: context() });

        expect(result.ok).toBe(false);
        expect(result.rollback).toBe('partial');
        expect(result.rollbackErrors).toHaveLength(1);
        expect(result.rollbackErrors[0]).toContain('no undo token');
        expect(result.plan?.status).toBe('partial');
        expect(result.plan?.steps[0].status).toBe('applied');
        expect(result.plan?.steps[1].status).toBe('failed');
    });

    it('fails the plan-level undo when any step undo fails', async () => {
        const { registry, undo, service } = createHarness();
        const order: string[] = [];
        registry.register(previewCapability('nuke.example.previewOne', 'proposal-1', { applyCapability: 'nuke.example.applyOne' }));
        registry.register(previewCapability('nuke.example.previewTwo', 'proposal-2', { applyCapability: 'nuke.example.applyTwo' }));
        registry.register(
            applyCapability('nuke.example.applyOne', async () => ({
                ok: true,
                undoToken: undo.register({
                    title: 'Undo one',
                    undo: async () => {
                        order.push('one');
                        return { ok: false, message: 'state changed' };
                    }
                })
            }))
        );
        registry.register(
            applyCapability('nuke.example.applyTwo', async () => ({
                ok: true,
                undoToken: undo.register({
                    title: 'Undo two',
                    undo: async () => {
                        order.push('two');
                        return { ok: true };
                    }
                })
            }))
        );
        const previewResult = await service.preview(
            planDraft([step('one', 'nuke.example.previewOne'), step('two', 'nuke.example.previewTwo')]),
            context()
        );
        const applied = await service.apply(previewResult.plan!.id, { confirmed: true, context: context() });

        const undoResult = await undo.undo(applied.undoToken!);

        expect(undoResult.ok).toBe(false);
        expect(undoResult.message).toContain('could not be fully undone');
        expect(undoResult.message).toContain('state changed');
        expect(order).toEqual(['two', 'one']);
        expect(undo.has(applied.undoToken!)).toBe(true);
    });

    it('rejects an apply after the workspace or active documents change', async () => {
        const { registry, service } = createHarness();
        const preview = previewCapability('nuke.example.previewOne', 'proposal-1', { applyCapability: 'nuke.example.applyOne' });
        const apply = applyCapability('nuke.example.applyOne', async () => ({ ok: true, undoToken: 'token-1' }));
        registry.register(preview);
        registry.register(apply);

        const workspacePlan = await service.preview(planDraft([step('one', preview.id)]), context({ workspaceRoots: ['/workspace-a'] }));
        const workspaceResult = await service.apply(workspacePlan.plan!.id, {
            confirmed: true,
            context: context({ workspaceRoots: ['/workspace-b'] })
        });

        expect(workspaceResult.ok).toBe(false);
        expect(workspaceResult.message).toContain('changed since this plan was previewed');
        expect(vi.mocked(apply.invoke)).not.toHaveBeenCalled();

        const documentPlan = await service.preview(
            planDraft([step('two', preview.id)], { title: 'Document plan' }),
            context({ activeCadDocument: '/workspace/model.CAD' })
        );
        const documentResult = await service.apply(documentPlan.plan!.id, { confirmed: true, context: context() });

        expect(documentResult.ok).toBe(false);
        expect(documentResult.message).toContain('changed since this plan was previewed');
        expect(vi.mocked(apply.invoke)).not.toHaveBeenCalled();
    });

    it('rejects a plan that mixes capability domains', async () => {
        const { registry, service } = createHarness();
        const festim = previewCapability('nuke.festim.previewSettingsChange', 'proposal-1');
        const cad = previewCapability('nuke.cad.previewSelection', 'proposal-2');
        registry.register(festim);
        registry.register(cad);

        const result = await service.preview(planDraft([step('festim', festim.id), step('cad', cad.id)]), context());

        expect(result.ok).toBe(false);
        expect(findingMessages(result)).toContain('mix capability domains');
        expect(vi.mocked(festim.invoke)).not.toHaveBeenCalled();
        expect(vi.mocked(cad.invoke)).not.toHaveBeenCalled();
    });

    it('deep-clones stored plans and preview inputs', async () => {
        const { registry, service } = createHarness();
        const preview = previewCapability('nuke.example.previewOne', 'proposal-1', { applyCapability: 'nuke.example.applyOne' });
        registry.register(preview);
        registry.register(applyCapability('nuke.example.applyOne', async () => ({ ok: true })));
        const input = { nested: { value: 1 } };
        const previewResult = await service.preview(planDraft([step('one', preview.id, { previewInput: input })]), context());

        input.nested.value = 2;
        const stored = service.get(previewResult.plan!.id)!;
        (stored as { title: string }).title = 'Changed';
        (stored.steps[0].changeSet as { id: string }).id = 'changed-proposal';
        stored.steps[0].status = 'applied';

        const reread = service.get(previewResult.plan!.id)!;
        expect(reread.title).toBe('Apply changes');
        expect(reread.steps[0].changeSet?.id).toBe('proposal-1');
        expect(reread.steps[0].status).toBe('previewed');
        expect(reread.steps[0].previewInput).toEqual({ nested: { value: 1 } });
    });

    it('keeps at most the bounded number of plans', async () => {
        const { registry, service } = createHarness();
        let proposalIndex = 0;
        const preview = previewCapability('nuke.example.previewOne', () => `proposal-${proposalIndex++}`, {
            applyCapability: 'nuke.example.applyOne'
        });
        registry.register(preview);
        registry.register(applyCapability('nuke.example.applyOne', async () => ({ ok: true, undoToken: 'token-1' })));
        const ids: string[] = [];

        for (let index = 0; index < NUKE_PLAN_MAX_PLANS + 1; index++) {
            const result = await service.preview(planDraft([step(`step-${index}`, preview.id)], { title: `Plan ${index}` }), context());
            expect(result.ok).toBe(true);
            ids.push(result.plan!.id);
        }

        expect(service.list()).toHaveLength(NUKE_PLAN_MAX_PLANS);
        expect(service.get(ids[0])).toBeUndefined();
        expect(service.get(ids[NUKE_PLAN_MAX_PLANS])).toBeDefined();
    });
});
