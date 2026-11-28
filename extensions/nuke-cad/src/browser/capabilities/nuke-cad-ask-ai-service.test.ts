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

import { describe, expect, it, vi } from 'vitest';
import { Event } from '@theia/core/lib/common/event';
import type { CommandRegistry } from '@theia/core/lib/common/command';
import { NUKE_AI_PROMPT_COMMAND } from 'nuke-core/lib/common/nuke-ai-command-protocol';
import type { NukeCapabilityContext, NukeCapabilityContextService } from 'nuke-core/lib/common/nuke-capability-protocol';
import type { NukePromptAction, NukePromptActionRegistry } from 'nuke-core/lib/common/nuke-prompt-action-protocol';
import { NukeCadAskAiService } from './nuke-cad-ask-ai-service';
import {
    CAD_ASK_SELECTION_PROMPT_ACTION,
    CAD_CHANGE_FEATURE_PROMPT_ACTION,
    CAD_CREATE_FESTIM_CASE_PROMPT_ACTION,
    CAD_CREATE_FROM_TEMPLATE_PROMPT_ACTION,
    CAD_MESH_FOR_FESTIM_PROMPT_ACTION,
    CAD_PROMPT_ACTIONS
} from './nuke-cad-prompt-actions';

const BASE_CONTEXT: NukeCapabilityContext = {
    workspaceRoots: ['/workspace'],
    activeExtension: 'nuke-cad',
    activeCadDocument: '/workspace/part.py',
    activeDocument: { kind: 'nuke-cad', path: '/workspace/part.py' },
    activeTab: { id: 'viewport', label: 'Viewport' },
    selection: [{ kind: 'solid', id: 1, label: 'Fuel' }]
};

interface Harness {
    service: NukeCadAskAiService;
    executeCommand: ReturnType<typeof vi.fn>;
    setCommandRegistered: (registered: boolean) => void;
    setContext: (context: NukeCapabilityContext) => void;
}

function createHarness(context: NukeCapabilityContext = BASE_CONTEXT): Harness {
    let commandRegistered = true;
    let currentContext = context;
    const actionMap = new Map<string, NukePromptAction>(CAD_PROMPT_ACTIONS.map((action) => [action.id, action]));
    const promptActions = {
        register: () => undefined,
        get: (id: string) => actionMap.get(id),
        getAll: () => [...actionMap.values()],
        ready: Promise.resolve(),
        onDidChange: Event.None
    } as unknown as NukePromptActionRegistry;
    const executeCommand = vi.fn(async () => undefined);
    const commands = {
        getCommand: (id: string) => (commandRegistered && id === NUKE_AI_PROMPT_COMMAND ? { id } : undefined),
        executeCommand
    } as unknown as CommandRegistry;
    const contextService = {
        getContext: async () => currentContext,
        onDidChangeContext: Event.None
    } as unknown as NukeCapabilityContextService;
    return {
        service: new NukeCadAskAiService(promptActions, commands, contextService),
        executeCommand,
        setCommandRegistered: (registered) => {
            commandRegistered = registered;
        },
        setContext: (next) => {
            currentContext = next;
        }
    };
}

describe('NukeCadAskAiService', () => {
    it('hides every action when NukeAI is not installed', async () => {
        const harness = createHarness();
        harness.setCommandRegistered(false);

        expect(harness.service.canAskNukeAi()).toBe(false);
        expect(await harness.service.getAskAiActions()).toEqual([]);
        expect((await harness.service.executeAskAiAction(CAD_CHANGE_FEATURE_PROMPT_ACTION)).ok).toBe(false);
    });

    it('hides document-backed actions without CAD context', async () => {
        const harness = createHarness({ workspaceRoots: ['/workspace'], activeExtension: 'festim-studio' });

        const ids = (await harness.service.getAskAiActions()).map((action) => action.id);
        expect(ids).toEqual([CAD_CREATE_FROM_TEMPLATE_PROMPT_ACTION]);
        const result = await harness.service.executeAskAiAction(CAD_CHANGE_FEATURE_PROMPT_ACTION);
        expect(result.ok).toBe(false);
        expect(result.message).toContain('needs more active CAD context');
        expect(harness.executeCommand).not.toHaveBeenCalled();
    });

    it('filters actions by their required context', async () => {
        const harness = createHarness({ ...BASE_CONTEXT, selection: [] });

        const ids = (await harness.service.getAskAiActions()).map((action) => action.id);
        expect(ids).not.toContain(CAD_ASK_SELECTION_PROMPT_ACTION);
        expect(ids).toContain(CAD_CHANGE_FEATURE_PROMPT_ACTION);
        expect(ids).toContain(CAD_MESH_FOR_FESTIM_PROMPT_ACTION);
        expect(ids).toContain(CAD_CREATE_FESTIM_CASE_PROMPT_ACTION);
    });

    it('returns the selected action in stable menu shape', async () => {
        const actions = await createHarness().service.getAskAiActions();
        const askSelection = actions.find((action) => action.id === CAD_ASK_SELECTION_PROMPT_ACTION);

        expect(askSelection).toMatchObject({
            id: CAD_ASK_SELECTION_PROMPT_ACTION,
            title: 'Ask about this selection',
            group: 'Explain'
        });
        expect(askSelection?.description).toBeTruthy();
        expect(askSelection?.displayText).toBeTruthy();
    });

    it('executes only the neutral prompt command with prompt and displayText', async () => {
        const harness = createHarness();

        const result = await harness.service.executeAskAiAction(CAD_CHANGE_FEATURE_PROMPT_ACTION);

        expect(result).toEqual({ ok: true });
        expect(harness.executeCommand).toHaveBeenCalledTimes(1);
        const [commandId, args] = harness.executeCommand.mock.calls[0] as [string, Record<string, unknown>];
        expect(commandId).toBe(NUKE_AI_PROMPT_COMMAND);
        expect(Object.keys(args).sort()).toEqual(['displayText', 'prompt']);
        expect(args.displayText).toBe('Change a CAD feature parameter');
        expect(typeof args.prompt).toBe('string');
        expect((args.prompt as string).length).toBeGreaterThan(0);
    });

    it('rejects an unknown or non-CAD action id without executing a command', async () => {
        const harness = createHarness();

        expect((await harness.service.executeAskAiAction('nuke.festim.createProject')).ok).toBe(false);
        expect((await harness.service.executeAskAiAction('nuke.cad.missing')).ok).toBe(false);
        expect(harness.executeCommand).not.toHaveBeenCalled();
    });

    it('reports a missing required context instead of opening the chat', async () => {
        const harness = createHarness({ ...BASE_CONTEXT, selection: [] });

        const result = await harness.service.executeAskAiAction(CAD_ASK_SELECTION_PROMPT_ACTION);

        expect(result.ok).toBe(false);
        expect(result.message).toContain('needs more active CAD context');
        expect(harness.executeCommand).not.toHaveBeenCalled();
    });

    it('turns a command failure into a bounded message', async () => {
        const harness = createHarness();
        harness.executeCommand.mockRejectedValueOnce(new Error('chat agent unavailable'));

        const result = await harness.service.executeAskAiAction(CAD_MESH_FOR_FESTIM_PROMPT_ACTION);

        expect(result.ok).toBe(false);
        expect(result.message).toContain('chat agent unavailable');
    });
});
