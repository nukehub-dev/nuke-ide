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

import { describe, expect, it, vi } from 'vitest';
import { Event } from '@theia/core/lib/common/event';
import type { Command, CommandRegistry } from '@theia/core/lib/common/command';
import type {
    NukeCapability,
    NukeCapabilityContext,
    NukeCapabilityContextService,
    NukeCapabilityRegistry,
    NukeCapabilityResult
} from 'nuke-core/lib/common/nuke-capability-protocol';
import { NUKE_AI_FESTIM_PROMPT_COMMAND, NUKE_AI_PROMPT_COMMAND } from 'nuke-core/lib/common/nuke-ai-command-protocol';
import type { NukePromptAction, NukePromptActionRegistry } from 'nuke-core/lib/common/nuke-prompt-action-protocol';
import { compareNukePromptActions } from 'nuke-core/lib/common/nuke-prompt-action-protocol';
import type { NukeUndoEntry, NukeUndoService } from 'nuke-core/lib/browser/capabilities/nuke-undo-service';
import { FestimAiReviewService } from './festim-ai-review-service';
import { FestimAiChangeHistory } from './festim-ai-change-history';
import { FestimChangeProposalService } from './festim-change-proposal-service';
import {
    FESTIM_PROMPT_ACTIONS,
    FESTIM_MAKE_RUNNABLE_PROMPT_ACTION,
    FESTIM_CREATE_3D_FROM_CAD_PROMPT_ACTION,
    FESTIM_CREATE_PROJECT_PROMPT_ACTION
} from './festim-prompt-actions';
import type { FestimStateManager } from '../festim-state-manager';

class FakeUndoService implements NukeUndoService {
    private counter = 0;
    private readonly entries = new Map<string, NukeUndoEntry>();

    readonly onDidChange = Event.None;

    register(entry: NukeUndoEntry): string {
        this.counter += 1;
        const token = `undo-${this.counter}`;
        this.entries.set(token, entry);
        return token;
    }

    has(token: string): boolean {
        return this.entries.has(token);
    }

    async undo(token: string): Promise<NukeCapabilityResult> {
        const entry = this.entries.get(token);
        if (!entry) {
            return { ok: false, message: 'This change can no longer be undone.' };
        }
        const result = await entry.undo();
        if (result.ok) {
            this.entries.delete(token);
        }
        return result;
    }
}

class FakeCapabilityRegistry implements NukeCapabilityRegistry {
    readonly capabilities = new Map<string, NukeCapability>();
    readonly ready = Promise.resolve();
    readonly onDidChange = Event.None;

    register(capability: NukeCapability): void {
        this.capabilities.set(capability.id, capability);
    }

    get(id: string): NukeCapability | undefined {
        return this.capabilities.get(id);
    }

    getAll(): readonly NukeCapability[] {
        return [...this.capabilities.values()];
    }

    getEnabled(context: NukeCapabilityContext): readonly NukeCapability[] {
        return [...this.capabilities.values()].filter((capability) => !capability.when || capability.when(context));
    }
}

class FakeContextService implements NukeCapabilityContextService {
    readonly onDidChangeContext = Event.None;

    constructor(private readonly context: NukeCapabilityContext = { workspaceRoots: ['/workspace'], hasFestimCase: true }) {}

    async getContext(): Promise<NukeCapabilityContext> {
        return this.context;
    }
}

class FakeCommandRegistry {
    readonly recorded: Array<{ commandId: string; args?: unknown }> = [];
    genericRegistered = true;
    aliasRegistered = true;
    readonly getCommand = vi.fn((commandId: string): Command | undefined => {
        if (commandId === NUKE_AI_PROMPT_COMMAND && this.genericRegistered) {
            return { id: commandId, label: 'NukeAI: Ask with a Domain Prompt' };
        }
        if (commandId === NUKE_AI_FESTIM_PROMPT_COMMAND && this.aliasRegistered) {
            return { id: commandId, label: 'NukeAI: Review FESTIM Finding' };
        }
        return undefined;
    });
    readonly executeCommand = vi.fn(async (commandId: string, args?: unknown): Promise<void> => {
        this.recorded.push({ commandId, args });
    });
}

class FakePromptActionRegistry implements NukePromptActionRegistry {
    readonly actions = new Map<string, NukePromptAction>();
    readonly ready = Promise.resolve();
    readonly onDidChange = Event.None;

    register(action: NukePromptAction): void {
        this.actions.set(action.id, action);
    }

    get(id: string): NukePromptAction | undefined {
        return this.actions.get(id);
    }

    getAll(): readonly NukePromptAction[] {
        return [...this.actions.values()].sort(compareNukePromptActions);
    }
}

function capability(id: string, invoke: (input: unknown, context: NukeCapabilityContext) => Promise<NukeCapabilityResult>): NukeCapability {
    return {
        id,
        title: id,
        description: id,
        category: ['FESTIM'],
        inputSchema: { type: 'object', properties: {} },
        risk: 'read',
        invoke
    };
}

function findingFixProposal(proposals: FestimChangeProposalService): string {
    return proposals.create({
        kind: 'finding-fix',
        scope: 'materials',
        summary: 'Fix missing-diffusion',
        changes: [{ path: 'materials.1', label: 'Material 1', kind: 'update', before: { d0: undefined }, after: { d0: 1e-7 } }],
        before: [{ id: 1, name: 'Tungsten' }],
        after: [{ id: 1, name: 'Tungsten', d0: 1e-7 }],
        finding: { code: 'missing-diffusion', category: 'materials', path: 'materials.1' },
        provenance: {
            source: 'active-case',
            casePath: '/workspace/case.nuke-festim',
            candidate: 'model-edits',
            scope: 'materials',
            finding: { code: 'missing-diffusion', category: 'materials', path: 'materials.1' },
            matchedValidationIssue: true,
            validationBefore: { valid: false, errors: 1, warnings: 0, info: 0 },
            validationAfter: { valid: true, errors: 0, warnings: 0, info: 0 }
        }
    }).id;
}

describe('FestimAiReviewService', () => {
    function harness(options: { promptActions?: boolean; context?: NukeCapabilityContext } = {}): {
        service: FestimAiReviewService;
        proposals: FestimChangeProposalService;
        undo: FakeUndoService;
        registry: FakeCapabilityRegistry;
        commands: FakeCommandRegistry;
        promptActions?: FakePromptActionRegistry;
    } {
        const proposals = new FestimChangeProposalService();
        const undo = new FakeUndoService();
        const registry = new FakeCapabilityRegistry();
        const commands = new FakeCommandRegistry();
        const promptActions = options.promptActions === false ? undefined : new FakePromptActionRegistry();
        if (promptActions !== undefined) {
            for (const action of FESTIM_PROMPT_ACTIONS) {
                promptActions.register(action);
            }
        }
        const service = new FestimAiReviewService(
            proposals,
            undo,
            registry,
            new FakeContextService(options.context),
            commands as unknown as CommandRegistry,
            new FestimAiChangeHistory(),
            undefined,
            promptActions
        );
        return { service, proposals, undo, registry, commands, ...(promptActions !== undefined ? { promptActions } : {}) };
    }

    it('lists only finding-fix proposals and cancels without invoking a capability', () => {
        const { service, proposals, registry } = harness();
        proposals.create({
            scope: 'settings',
            summary: 'Scoped settings change',
            changes: [{ path: 'settings.atol', label: 'atol', kind: 'update', before: 1, after: 2 }],
            before: { atol: 1 },
            after: { atol: 2 }
        });
        const fixId = findingFixProposal(proposals);
        const invoke = vi.fn();
        registry.register(capability('nuke.festim.applyFindingFix', invoke));

        expect(service.getPendingFindingFixes().map((proposal) => proposal.id)).toEqual([fixId]);
        service.cancelProposal(fixId);
        expect(service.getPendingFindingFixes()).toEqual([]);
        expect(invoke).not.toHaveBeenCalled();
    });

    it('hides finding fixes that belong to another saved case', () => {
        const proposals = new FestimChangeProposalService();
        findingFixProposal(proposals);
        const service = new FestimAiReviewService(
            proposals,
            new FakeUndoService(),
            new FakeCapabilityRegistry(),
            new FakeContextService(),
            new FakeCommandRegistry() as unknown as CommandRegistry,
            new FestimAiChangeHistory(),
            { projectPath: '/workspace/other.nuke-festim' } as unknown as FestimStateManager
        );
        expect(service.getPendingFindingFixes()).toEqual([]);
    });

    it('prefers the generic prompt command, keeps the FESTIM alias as fallback, and hides without NukeAI', async () => {
        const { service, commands } = harness();
        const finding = { category: 'materials', code: 'missing-diffusion', path: 'materials.1' };

        expect(service.getAskAiCommandId()).toBe(NUKE_AI_PROMPT_COMMAND);
        expect(service.canAskNukeAi()).toBe(true);
        expect(await service.askFindingFix(finding)).toEqual({ ok: true });
        expect(commands.executeCommand).toHaveBeenCalledWith(
            NUKE_AI_PROMPT_COMMAND,
            expect.objectContaining({
                prompt: expect.stringContaining('nuke_festim_suggestFindingFix'),
                displayText: expect.stringContaining('missing-diffusion'),
                precondition: expect.objectContaining({ kind: 'context', field: 'hasFestimCase' })
            })
        );
        const args = commands.recorded[0].args as { prompt: string };
        expect(args.prompt).toContain('nuke_festim_applyFindingFix');
        expect(args.prompt).toContain('explicitly confirm');
        expect(args.prompt).toContain('Never author raw model.py');

        commands.genericRegistered = false;
        expect(service.getAskAiCommandId()).toBe(NUKE_AI_FESTIM_PROMPT_COMMAND);
        expect(await service.askFindingFix(finding)).toEqual({ ok: true });
        expect(commands.recorded[1].commandId).toBe(NUKE_AI_FESTIM_PROMPT_COMMAND);

        commands.aliasRegistered = false;
        expect(service.canAskNukeAi()).toBe(false);
        const unavailable = await service.askFindingFix(finding);
        expect(unavailable.ok).toBe(false);
        expect(unavailable.message).toContain('NukeAI is not installed');
        expect(await service.getAskAiActions()).toEqual([]);
    });

    it('resolves read prompt actions from context and read-capability availability', async () => {
        const { service, registry, commands } = harness();
        for (const id of [
            'nuke.festim.suggestFindingFix',
            'nuke.festim.explainFinding',
            'nuke.festim.previewFestimChange',
            'nuke.festim.summarizeRun',
            'nuke.festim.compareRuns'
        ]) {
            registry.register(capability(id, async () => ({ ok: true })));
        }
        const actions = await service.getAskAiActions();
        expect(actions.map((action) => action.id)).toEqual([
            FESTIM_CREATE_PROJECT_PROMPT_ACTION,
            FESTIM_CREATE_3D_FROM_CAD_PROMPT_ACTION,
            'nuke.festim.explainFinding',
            'nuke.festim.fixFinding',
            'nuke.festim.makeRunnable',
            'nuke.festim.summarizeRun',
            'nuke.festim.compareRuns'
        ]);
        expect(actions.every((action) => action.displayText !== undefined)).toBe(true);

        expect(await service.getAskAiSuggestions()).toEqual([
            expect.objectContaining({ action: expect.objectContaining({ id: 'nuke.festim.fixFinding' }) })
        ]);

        const invoked = vi.fn();
        registry.register(capability('nuke.festim.applyFindingFix', invoked));
        const result = await service.executeAskAiAction(FESTIM_MAKE_RUNNABLE_PROMPT_ACTION);
        expect(result).toEqual({ ok: true });
        expect(invoked).not.toHaveBeenCalled();
        expect(commands.recorded.at(-1)?.commandId).toBe(NUKE_AI_PROMPT_COMMAND);
        expect((commands.recorded.at(-1)?.args as { prompt: string }).prompt).toContain('nuke_festim_previewFestimChange');
    });

    it('gates read actions on their capabilities without hiding the workspace-scoped create actions', async () => {
        const { service, registry } = harness();
        expect((await service.getAskAiActions()).map((action) => action.id)).toEqual([
            FESTIM_CREATE_PROJECT_PROMPT_ACTION,
            FESTIM_CREATE_3D_FROM_CAD_PROMPT_ACTION
        ]);

        registry.register(capability('nuke.festim.summarizeRun', async () => ({ ok: true })));
        expect((await service.getAskAiActions()).map((action) => action.id)).toEqual([
            FESTIM_CREATE_PROJECT_PROMPT_ACTION,
            FESTIM_CREATE_3D_FROM_CAD_PROMPT_ACTION,
            'nuke.festim.summarizeRun'
        ]);

        registry.register(capability('nuke.festim.importCadMesh', async () => ({ ok: true })));
        const actions = await service.getAskAiActions();
        expect(actions.map((action) => action.id)).toEqual([
            FESTIM_CREATE_PROJECT_PROMPT_ACTION,
            FESTIM_CREATE_3D_FROM_CAD_PROMPT_ACTION,
            'nuke.festim.summarizeRun'
        ]);
    });

    it('resolves the CAD creation action when an active CAD document is present', async () => {
        const { service } = harness({
            context: {
                workspaceRoots: ['/workspace'],
                activeCadDocument: '/workspace/part.nuke-cad'
            }
        });
        const actions = await service.getAskAiActions();
        expect(actions.map((action) => action.id)).toEqual([FESTIM_CREATE_PROJECT_PROMPT_ACTION, 'nuke.festim.create3dFromCad']);
    });

    it('invokes the read capabilities with the mapped inputs', async () => {
        const { service, registry } = harness();
        const explain = vi.fn(async () => ({ ok: true, message: 'explained' }));
        const summary = vi.fn(async () => ({ ok: true, message: 'summarized' }));
        const compare = vi.fn(async () => ({ ok: true, message: 'compared' }));
        registry.register(capability('nuke.festim.explainFinding', explain));
        registry.register(capability('nuke.festim.summarizeRun', summary));
        registry.register(capability('nuke.festim.compareRuns', compare));

        const finding = { category: 'materials', code: 'missing-diffusion' };
        expect((await service.explainFinding(finding)).message).toBe('explained');
        expect(explain).toHaveBeenCalledWith({ finding }, expect.objectContaining({ workspaceRoots: ['/workspace'] }));
        await service.summarizeRun({ runId: 2 });
        expect(summary).toHaveBeenCalledWith({ runId: 2 }, expect.anything());
        await service.compareRuns({ baselineRunId: 1, candidateRunId: 2 });
        expect(compare).toHaveBeenCalledWith({ baselineRunId: 1, candidateRunId: 2 }, expect.anything());
    });

    it('lists pending scoped-change proposals and applies them through the generic capability', async () => {
        const { service, proposals, registry } = harness();
        const scoped = proposals.create({
            scope: 'sources',
            summary: 'Update source value',
            changes: [{ path: 'sources.1', label: 'Update source implant', kind: 'update', before: { value: 1 }, after: { value: 2 } }],
            before: [{ id: 1, kind: 'particle', value: 1 }],
            after: [{ id: 1, kind: 'particle', value: 2 }]
        });
        const legacy = proposals.create({
            scope: 'settings',
            summary: 'Legacy settings',
            changes: [{ path: 'settings.atol', label: 'atol', kind: 'update', before: 1, after: 2 }],
            before: { atol: 1 },
            after: { atol: 2 }
        });
        const fixId = findingFixProposal(proposals);
        expect(service.getPendingFindingFixes().map((proposal) => proposal.id)).toEqual([fixId]);
        expect(service.getPendingScopedChanges().map((proposal) => proposal.id)).toEqual([scoped.id]);
        expect(service.getPendingScopedChanges().map((proposal) => proposal.id)).not.toContain(legacy.id);

        const apply = vi.fn(async (input: unknown): Promise<NukeCapabilityResult> => {
            expect(input).toEqual({ proposalId: scoped.id });
            return { ok: true, undoToken: 'undo-scoped' };
        });
        registry.register(capability('nuke.festim.applyScopedChange', apply));
        const result = await service.applyProposal(service.getPendingScopedChanges()[0]);
        expect(result.ok).toBe(true);
        expect(apply).toHaveBeenCalledTimes(1);
        expect(service.getRecentChanges()).toEqual([
            expect.objectContaining({ token: 'undo-scoped', title: 'Update source value', proposalId: scoped.id })
        ]);
    });

    it('applies through the capability, records the undo token, and undoes it', async () => {
        const { service, proposals, undo, registry } = harness();
        const fixId = findingFixProposal(proposals);
        let undone = false;
        undo.register({
            title: 'Undo finding fix',
            undo: async () => {
                undone = true;
                return { ok: true, message: 'restored' };
            }
        });
        const apply = vi.fn(async (input: unknown): Promise<NukeCapabilityResult> => {
            expect(input).toEqual({ proposalId: fixId });
            return { ok: true, undoToken: 'undo-1' };
        });
        registry.register(capability('nuke.festim.applyFindingFix', apply));

        const result = await service.applyFindingFix(fixId);
        expect(result.ok).toBe(true);
        expect(service.getRecentChanges()).toEqual([
            expect.objectContaining({ token: 'undo-1', title: 'Fix missing-diffusion', proposalId: fixId, undoAvailable: true })
        ]);
        expect(apply).toHaveBeenCalledTimes(1);

        const undoResult = await service.undo('undo-1');
        expect(undoResult.ok).toBe(true);
        expect(undone).toBe(true);
        expect(service.getRecentChanges()).toEqual([]);
    });

    it('rejects applying a scoped proposal and marks stale undo tokens unavailable', async () => {
        const { service, proposals, undo, registry } = harness();
        const scoped = proposals.create({
            scope: 'settings',
            summary: 'Scoped',
            changes: [{ path: 'settings.atol', label: 'atol', kind: 'update', before: 1, after: 2 }],
            before: { atol: 1 },
            after: { atol: 2 }
        });
        const apply = vi.fn();
        registry.register(capability('nuke.festim.applyFindingFix', apply));

        const result = await service.applyFindingFix(scoped.id);
        expect(result.ok).toBe(false);
        expect(result.message).toContain('missing or has expired');
        expect(apply).not.toHaveBeenCalled();

        undo.register({ title: 'Undo old', undo: async () => ({ ok: true, message: 'done' }) });
        service.recordAppliedChange({ token: 'undo-1', title: 'Old fix' });
        await undo.undo('undo-1');
        expect(service.getRecentChanges()[0].undoAvailable).toBe(false);
    });
});
