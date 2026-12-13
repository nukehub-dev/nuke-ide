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
 * Tests the OpenMC prompt-action resolver against fake command, context, and
 * capability registries. No Theia boot and no AI runtime.
 */

import { describe, expect, it, vi } from 'vitest';
import { Event } from '@theia/core/lib/common/event';
import type { Command, CommandRegistry } from '@theia/core/lib/common/command';
import type {
    NukeCapability,
    NukeCapabilityContext,
    NukeCapabilityContextService,
    NukeCapabilityRegistry
} from 'nuke-core/lib/common/nuke-capability-protocol';
import type { NukePromptAction, NukePromptActionRegistry } from 'nuke-core/lib/common/nuke-prompt-action-protocol';
import { NUKE_AI_PROMPT_COMMAND } from 'nuke-core/lib/common/nuke-ai-command-protocol';
import { OpenMCAiAskService } from './openmc-ask-ai-service';
import { OPENMC_PROMPT_ACTIONS } from './openmc-prompt-actions';

const CONTEXT: NukeCapabilityContext = {
    workspaceRoots: ['/workspace'],
    activeExtension: 'openmc-studio',
    activeOpenmcProject: '/workspace/pincell.nuke-openmc',
    selection: [{ kind: 'tally', id: 1, label: 'Tally 1' }]
};

function fakePromptRegistry(actions: readonly NukePromptAction[] = OPENMC_PROMPT_ACTIONS): NukePromptActionRegistry {
    return {
        register: vi.fn(),
        get: (id) => actions.find((action) => action.id === id),
        getAll: () => actions,
        ready: Promise.resolve(),
        onDidChange: Event.None
    };
}

function fakeCommands(available: readonly string[] = [NUKE_AI_PROMPT_COMMAND]): {
    registry: CommandRegistry;
    execute: ReturnType<typeof vi.fn>;
} {
    const execute = vi.fn(async () => undefined);
    const registry = {
        getCommand: (id: string) => (available.includes(id) ? ({ id } as Command) : undefined),
        executeCommand: execute
    } as unknown as CommandRegistry;
    return { registry, execute };
}

function fakeContext(context: NukeCapabilityContext = CONTEXT): NukeCapabilityContextService {
    return {
        getContext: async () => context,
        onDidChangeContext: Event.None
    };
}

function fakeCapabilities(ids: readonly string[]): NukeCapabilityRegistry {
    const capabilities = ids.map(
        (id) =>
            ({
                id,
                title: id,
                description: id,
                category: ['OpenMC'],
                inputSchema: { type: 'object', properties: {} },
                risk: 'read',
                invoke: async () => ({ ok: true })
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

function createService(options?: {
    commands?: readonly string[];
    context?: NukeCapabilityContext;
    actions?: readonly NukePromptAction[];
    enabled?: readonly string[];
}): { service: OpenMCAiAskService; execute: ReturnType<typeof vi.fn> } {
    const commands = fakeCommands(options?.commands);
    const enabled = options?.enabled ?? [
        'nuke.openmc.suggestFindingFix',
        'nuke.openmc.diagnoseProject',
        'nuke.openmc.explainFinding',
        'nuke.openmc.previewSetupPlan',
        'nuke.openmc.summarizeSettings',
        'nuke.openmc.previewTallyChange',
        'nuke.openmc.summarizeTallies',
        'nuke.openmc.previewSourceChange',
        'nuke.openmc.summarizeSources',
        'nuke.openmc.previewMaterialChange',
        'nuke.openmc.summarizeMaterials',
        'nuke.openmc.summarizeProject',
        'nuke.openmc.diagnoseRun',
        'nuke.openmc.explainRun',
        'nuke.viz.compareStatepoints'
    ];
    const service = new OpenMCAiAskService(
        commands.registry,
        fakeContext(options?.context),
        fakeCapabilities(enabled),
        fakePromptRegistry(options?.actions)
    );
    return { service, execute: commands.execute };
}

describe('OpenMCAiAskService', () => {
    it('hides every action when the generic prompt command is absent', async () => {
        const { service } = createService({ commands: [] });
        expect(service.canAskNukeAi()).toBe(false);
        expect(await service.getAskAiActions()).toEqual([]);
        expect(service.getResolvedActions()).toEqual([]);
        service.dispose();
    });

    it('resolves openmc actions that satisfy context and read capabilities', async () => {
        const { service } = createService();
        const actions = await service.getAskAiActions();
        expect(actions.map((action) => action.id)).toEqual(OPENMC_PROMPT_ACTIONS.map((action) => action.id));
        expect(service.findAction('nuke.openmc.fixFinding')?.title).toBe('Fix a finding with AI');
        expect(service.findAction('nuke.openmc.compareStatepoints')).toBeDefined();
        expect(service.findAction('nuke.openmc.explainRun')?.title).toBe('Explain this run');
        service.dispose();
    });

    it('drops actions whose required context or capability is missing', async () => {
        const { service } = createService({
            context: { workspaceRoots: ['/workspace'] },
            enabled: ['nuke.viz.compareStatepoints']
        });
        const actions = await service.getAskAiActions();
        expect(actions.map((action) => action.id)).toEqual(['nuke.openmc.compareStatepoints', 'nuke.openmc.explainComparison']);
        service.dispose();
    });

    it('executes only the neutral command with the prompt and display text', async () => {
        const { service, execute } = createService();
        const result = await service.executeAskAiAction('nuke.openmc.addTally');
        expect(result.ok).toBe(true);
        expect(execute).toHaveBeenCalledTimes(1);
        const [commandId, args] = execute.mock.calls[0] as [string, { prompt: string; displayText: string }];
        expect(commandId).toBe(NUKE_AI_PROMPT_COMMAND);
        expect(args.displayText).toBe('Add an OpenMC tally');
        expect(args.prompt).toContain('nuke_openmc_previewTallyChange');
        service.dispose();
    });

    it('rejects unknown or non-openmc actions without running the command', async () => {
        const { service, execute } = createService({
            actions: [
                {
                    id: 'nuke.festim.fixFinding',
                    title: 'Fix',
                    displayText: 'Fix',
                    prompt: 'Fix it'
                }
            ]
        });
        expect((await service.executeAskAiAction('nuke.festim.fixFinding')).ok).toBe(false);
        expect((await service.executeAskAiAction('nuke.openmc.fixFinding')).ok).toBe(false);
        expect(execute).not.toHaveBeenCalled();
        service.dispose();
    });

    it('opens a finding-specific chat through the generic command', async () => {
        const { service, execute } = createService();
        const result = await service.askFindingFix({
            code: 'missing-diffusion',
            severity: 'error',
            category: 'materials',
            message: 'Material 1 has no nuclides',
            path: 'materials.1'
        });
        expect(result.ok).toBe(true);
        const [commandId, args] = execute.mock.calls[0] as [string, { prompt: string; displayText: string; precondition: unknown }];
        expect(commandId).toBe(NUKE_AI_PROMPT_COMMAND);
        expect(args.prompt).toContain('Material 1 has no nuclides');
        expect(args.prompt).toContain('nuke_openmc_suggestFindingFix');
        expect(args.displayText).toBe('Fix OpenMC finding missing-diffusion');
        expect(args.precondition).toMatchObject({ kind: 'context', field: 'activeExtension' });
        service.dispose();
    });

    it('opens the statepoint comparison with bounded file paths', async () => {
        const { service, execute } = createService();
        const files = Array.from({ length: 12 }, (_value, index) => `/workspace/statepoint-${index}.h5`);
        const result = await service.askStatepointComparison(files);
        expect(result.ok).toBe(true);
        const [, args] = execute.mock.calls[0] as [string, { prompt: string; displayText: string }];
        expect(args.displayText).toBe('Compare OpenMC statepoints');
        expect(args.prompt).toContain('/workspace/statepoint-0.h5');
        expect(args.prompt).not.toContain('/workspace/statepoint-11.h5');
        service.dispose();
    });
});
