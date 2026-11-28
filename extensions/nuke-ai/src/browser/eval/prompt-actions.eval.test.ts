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
 * No-model prompt-action evals.
 *
 * Every case runs against the fake registry, context service, command bridge,
 * and chat service from `nuke-ai-eval-harness.ts`. No provider, network, DOM,
 * or Theia application is involved.
 */

import { describe, expect, it } from 'vitest';
import type { CommandRegistry } from '@theia/core/lib/common/command';
import { NUKE_AI_PROMPT_COMMAND } from 'nuke-core/lib/common/nuke-ai-command-protocol';
import { NukeAiCommandContribution } from '../actions/nuke-ai-commands';
import { createEvalPromptAction, createNukeAiEvalHarness, resolveEvalPromptActions } from './nuke-ai-eval-harness';

describe('prompt-action preconditions (no model)', () => {
    it('warns without opening a chat when the required context is missing', async () => {
        const harness = createNukeAiEvalHarness({ context: { hasFestimCase: false, activeFestimCase: undefined } });

        await harness.actionService.service.ask('Explain the case.', 'Explain FESTIM Case', undefined, {
            kind: 'context',
            field: 'hasFestimCase',
            message: 'Open or create a FESTIM case first.'
        });

        expect(harness.actionService.warnings).toEqual(['Open or create a FESTIM case first.']);
        expect(harness.actionService.sessions).toEqual([]);
        expect(harness.actionService.requests).toEqual([]);
        expect(harness.registry.invocations).toEqual([]);
    });

    it('warns without opening a chat when the required capability is missing', async () => {
        const harness = createNukeAiEvalHarness();

        await harness.actionService.service.ask('Diagnose the run.', 'Diagnose Run', undefined, {
            kind: 'capability',
            capability: 'nuke.eval.missingRunStatus',
            message: 'Open an active run first.'
        });

        expect(harness.actionService.warnings).toEqual(['Open an active run first.']);
        expect(harness.actionService.sessions).toEqual([]);
        expect(harness.actionService.requests).toEqual([]);
        expect(harness.registry.invocations).toEqual([]);
    });

    it('runs a read capability preflight and then opens the chat', async () => {
        const harness = createNukeAiEvalHarness();
        harness.capabilities.read('nuke.eval.getRunStatus', { data: { running: true } });
        harness.capabilities.write('nuke.eval.applyRunSettings');

        await harness.actionService.service.ask('Explain the active run.', 'Explain Run', undefined, {
            kind: 'capability',
            capability: 'nuke.eval.getRunStatus',
            message: 'Open an active run first.',
            isReady: (result) => (result.data as { running?: boolean } | undefined)?.running === true
        });

        expect(harness.registry.invokedIds()).toEqual(['nuke.eval.getRunStatus']);
        expect(harness.registry.invocationCount('nuke.eval.applyRunSettings')).toBe(0);
        expect(harness.actionService.warnings).toEqual([]);
        expect(harness.actionService.sessions).toHaveLength(1);
        expect(harness.actionService.requests).toHaveLength(1);
    });

    it('warns without opening a chat when a read precondition reports not ready', async () => {
        const harness = createNukeAiEvalHarness();
        harness.capabilities.read('nuke.eval.getRunStatus', { data: { running: false } });

        await harness.actionService.service.ask('Explain the active run.', 'Explain Run', undefined, {
            kind: 'capability',
            capability: 'nuke.eval.getRunStatus',
            message: 'Open an active run first.',
            isReady: (result) => (result.data as { running?: boolean } | undefined)?.running === true
        });

        expect(harness.actionService.warnings).toEqual(['Open an active run first.']);
        expect(harness.actionService.sessions).toEqual([]);
        expect(harness.actionService.requests).toEqual([]);
    });

    it.each(['write', 'execute', 'destructive'] as const)(
        'refuses a capability precondition with risk %s before invoking it',
        async (risk) => {
            const harness = createNukeAiEvalHarness();
            harness.capabilities.write('nuke.eval.applyGuardedChange', { risk });

            await harness.actionService.service.ask('Explain the guarded state.', 'Explain Guarded', undefined, {
                kind: 'capability',
                capability: 'nuke.eval.applyGuardedChange',
                message: 'The guarded capability is not available.'
            });

            expect(harness.registry.invocationCount('nuke.eval.applyGuardedChange')).toBe(0);
            expect(harness.actionService.warnings).toEqual(['The guarded capability is not available.']);
            expect(harness.actionService.loggedWarnings.join('\n')).toContain(`risk=${risk}`);
            expect(harness.actionService.sessions).toEqual([]);
            expect(harness.actionService.requests).toEqual([]);
        }
    );

    it('refuses a read capability that requires confirmation before invoking it', async () => {
        const harness = createNukeAiEvalHarness();
        harness.capabilities.read('nuke.eval.readGuardedState', { requiresConfirmation: true });

        await harness.actionService.service.ask('Explain the guarded state.', 'Explain Guarded', undefined, {
            kind: 'capability',
            capability: 'nuke.eval.readGuardedState',
            message: 'The guarded capability is not available.'
        });

        expect(harness.registry.invocationCount('nuke.eval.readGuardedState')).toBe(0);
        expect(harness.actionService.warnings).toEqual(['The guarded capability is not available.']);
        expect(harness.actionService.sessions).toEqual([]);
    });

    it('hides every prompt action when the generic NukeAI command is absent', async () => {
        const harness = createNukeAiEvalHarness();
        harness.promptActions.register(createEvalPromptAction({ requiredContext: ['hasFestimCase'] }));

        const actions = await resolveEvalPromptActions({
            registry: harness.promptActions,
            context: await harness.contextService.getContext(),
            commands: harness.commands,
            domain: 'eval'
        });

        expect(actions).toEqual([]);
        expect(harness.commands.getCommand(NUKE_AI_PROMPT_COMMAND)).toBeUndefined();
    });

    it('resolves registered actions after the generic command is registered', async () => {
        const harness = createNukeAiEvalHarness();
        harness.promptActions.register(createEvalPromptAction({ requiredContext: ['hasFestimCase'] }));
        harness.promptActions.register(
            createEvalPromptAction({
                id: 'nuke.eval.fixFinding',
                title: 'Fix finding',
                displayText: 'Fix the finding',
                requiredCapabilities: ['nuke.eval.previewFindingFix']
            })
        );
        harness.promptActions.register(
            createEvalPromptAction({
                id: 'nuke.eval.cadOnly',
                title: 'CAD only',
                displayText: 'CAD only',
                requiredContext: ['activeCadDocument']
            })
        );
        new NukeAiCommandContribution(harness.actionService.service).registerCommands(harness.commands as unknown as CommandRegistry);

        const actions = await resolveEvalPromptActions({
            registry: harness.promptActions,
            context: await harness.contextService.getContext(),
            commands: harness.commands,
            domain: 'eval',
            enabledCapabilities: new Set(['nuke.eval.previewFindingFix'])
        });

        expect(harness.commands.getCommand(NUKE_AI_PROMPT_COMMAND)).toBeDefined();
        expect(actions.map((action) => action.id)).toEqual(['nuke.eval.explainFinding', 'nuke.eval.fixFinding']);
    });

    it('forwards a domain prompt through the generic command without a model', async () => {
        const harness = createNukeAiEvalHarness();
        new NukeAiCommandContribution(harness.actionService.service).registerCommands(harness.commands as unknown as CommandRegistry);

        await harness.commands.executeCommand(NUKE_AI_PROMPT_COMMAND, {
            prompt: 'Summarize the active case. This is read-only.',
            displayText: 'Summarize Case'
        });

        expect(harness.actionService.sessions).toHaveLength(1);
        expect(harness.actionService.requests).toHaveLength(1);
        expect(harness.actionService.warnings).toEqual([]);
        expect(harness.actionService.errors).toEqual([]);
        expect(harness.registry.invocations).toEqual([]);
    });
});
