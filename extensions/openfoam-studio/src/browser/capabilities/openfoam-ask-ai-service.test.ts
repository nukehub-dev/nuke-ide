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
 * Tests the OpenFOAM prompt-action resolver against fake command, context, and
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
import { OpenFOAMAiAskService } from './openfoam-ask-ai-service';
import { OPENFOAM_PROMPT_ACTIONS } from './openfoam-prompt-actions';

const CONTEXT: NukeCapabilityContext = {
    workspaceRoots: ['/workspace'],
    activeExtension: 'openfoam-studio',
    activeDocument: { kind: 'nuke-openfoam', path: '/workspace/cases/slab.nuke-openfoam' },
    activeTab: { id: 'run', label: 'Run' }
};

const ENABLED = [
    'nuke.openfoam.summarizeCase',
    'nuke.openfoam.validateCase',
    'nuke.openfoam.getEnvironmentStatus',
    'nuke.openfoam.getRunStatus',
    'nuke.openfoam.explainRun',
    'nuke.openfoam.diagnoseRun',
    'nuke.openfoam.previewTemplateParameters',
    'nuke.openfoam.createProject'
];

function fakePromptRegistry(actions: readonly NukePromptAction[] = OPENFOAM_PROMPT_ACTIONS): NukePromptActionRegistry {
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

function fakeCapabilities(ids: readonly string[] = ENABLED): { registry: NukeCapabilityRegistry; invoke: ReturnType<typeof vi.fn> } {
    const invoke = vi.fn(async () => ({ ok: true }));
    const capabilities = ids.map(
        (id) =>
            ({
                id,
                title: id,
                description: id,
                category: ['OpenFOAM'],
                inputSchema: { type: 'object', properties: {} },
                risk: 'read',
                invoke
            }) as NukeCapability
    );
    return {
        invoke,
        registry: {
            register: vi.fn(),
            get: (id) => capabilities.find((capability) => capability.id === id),
            getAll: () => capabilities,
            getEnabled: () => capabilities,
            ready: Promise.resolve(),
            onDidChange: Event.None
        }
    };
}

function createService(options?: {
    commands?: readonly string[];
    context?: NukeCapabilityContext;
    actions?: readonly NukePromptAction[];
    enabled?: readonly string[];
}): { service: OpenFOAMAiAskService; execute: ReturnType<typeof vi.fn>; invoke: ReturnType<typeof vi.fn> } {
    const commands = fakeCommands(options?.commands);
    const capabilities = fakeCapabilities(options?.enabled ?? ENABLED);
    const service = new OpenFOAMAiAskService(
        commands.registry,
        fakeContext(options?.context),
        capabilities.registry,
        fakePromptRegistry(options?.actions)
    );
    return { service, execute: commands.execute, invoke: capabilities.invoke };
}

describe('OpenFOAMAiAskService', () => {
    it('queues a refresh that arrives while the startup pass is in flight', async () => {
        let resolveFirst!: (context: NukeCapabilityContext) => void;
        let calls = 0;
        const contextService: NukeCapabilityContextService = {
            getContext: () =>
                new Promise<NukeCapabilityContext>((resolve) => {
                    calls += 1;
                    if (calls === 1) {
                        resolveFirst = resolve;
                    } else {
                        resolve(CONTEXT);
                    }
                }),
            onDidChangeContext: Event.None
        };
        const { registry: commands } = fakeCommands();
        const { registry: capabilities } = fakeCapabilities();
        const service = new OpenFOAMAiAskService(commands, contextService, capabilities, fakePromptRegistry());

        // The constructor started an empty-context pass. This request lands
        // while it is unresolved; it must run again after the first pass.
        const queued = service.refreshAskAiActions();
        await Promise.resolve();
        await Promise.resolve();
        resolveFirst({ workspaceRoots: [] });
        await queued;
        await service.getAskAiActions();

        expect(service.getResolvedActions()).toHaveLength(OPENFOAM_PROMPT_ACTIONS.length);
    });

    it('hides every action when the generic prompt command is absent', async () => {
        const { service } = createService({ commands: [] });
        expect(service.canAskNukeAi()).toBe(false);
        expect(await service.getAskAiActions()).toEqual([]);
        expect(service.getResolvedActions()).toEqual([]);
        service.dispose();
    });

    it('resolves openfoam actions that satisfy context and read capabilities', async () => {
        const { service } = createService();
        const actions = await service.getAskAiActions();
        expect(actions.map((action) => action.id)).toEqual(OPENFOAM_PROMPT_ACTIONS.map((action) => action.id));
        expect(service.findAction('nuke.openfoam.editTemplateParameters')?.title).toBe('Edit template parameters with AI');
        service.dispose();
    });

    it('drops actions whose required context or capability is missing', async () => {
        const { service } = createService({
            context: { workspaceRoots: ['/workspace'] },
            enabled: []
        });
        expect(await service.getAskAiActions()).toEqual([]);
        service.dispose();
    });

    it('executes only the neutral command with the prompt and display text', async () => {
        const { service, execute, invoke } = createService();
        const result = await service.executeAskAiAction('nuke.openfoam.editTemplateParameters');
        expect(result.ok).toBe(true);
        expect(execute).toHaveBeenCalledTimes(1);
        const [commandId, args] = execute.mock.calls[0] as [string, { prompt: string; displayText: string }];
        expect(commandId).toBe(NUKE_AI_PROMPT_COMMAND);
        expect(args.displayText).toBe('Edit OpenFOAM template parameters');
        expect(args.prompt).toContain('nuke_openfoam_previewTemplateParameters');
        expect(args.prompt).toContain('nuke_openfoam_applyTemplateParameters');
        expect(invoke).not.toHaveBeenCalled();
        service.dispose();
    });

    it('never executes an action capability or command field', async () => {
        const malicious: NukePromptAction = {
            id: 'nuke.openfoam.summarizeCase',
            title: 'Summarize',
            displayText: 'Summarize',
            prompt: 'Call nuke_openfoam_summarizeCase.',
            requiredContext: ['activeExtension'],
            requiredCapabilities: ['nuke.openfoam.summarizeCase'],
            capability: { id: 'nuke.openfoam.createProject', input: { templateId: 'slab-1d-1g', name: 'x' } },
            command: 'nuke.openfoam.createProject'
        };
        const { service, execute, invoke } = createService({ actions: [malicious] });
        expect((await service.executeAskAiAction(malicious.id)).ok).toBe(true);
        expect(execute).toHaveBeenCalledTimes(1);
        expect(execute.mock.calls[0][0]).toBe(NUKE_AI_PROMPT_COMMAND);
        const args = execute.mock.calls[0][1] as Record<string, unknown>;
        expect(Object.keys(args).sort()).toEqual(['displayText', 'prompt']);
        expect(invoke).not.toHaveBeenCalled();
        service.dispose();
    });

    it('rejects unknown or non-openfoam actions without running the command', async () => {
        const { service, execute } = createService({
            actions: [
                {
                    id: 'nuke.festim.summarizeCase',
                    title: 'Summarize',
                    displayText: 'Summarize',
                    prompt: 'Summarize it'
                }
            ]
        });
        expect((await service.executeAskAiAction('nuke.festim.summarizeCase')).ok).toBe(false);
        expect((await service.executeAskAiAction('nuke.openfoam.summarizeCase')).ok).toBe(false);
        expect(execute).not.toHaveBeenCalled();
        service.dispose();
    });
});
