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
import { ContributionProvider } from '@theia/core/lib/common/contribution-provider';
import { ILogger } from '@theia/core/lib/common/logger';
import { NukeCapabilityContext } from '../../common/nuke-capability-protocol';
import {
    NUKE_PROMPT_ACTION_MAX_DESCRIPTION_LENGTH,
    NUKE_PROMPT_ACTION_MAX_DISPLAY_TEXT_LENGTH,
    NUKE_PROMPT_ACTION_MAX_PROMPT_LENGTH,
    NukePromptAction,
    NukePromptActionContribution,
    NukePromptContextField,
    compareNukePromptActions,
    isNukePromptContextSatisfied,
    resolveNukePromptActionPrompt,
    validateNukePromptAction
} from '../../common/nuke-prompt-action-protocol';
import { NukePromptActionRegistryImpl } from './nuke-prompt-action-registry';

function createLogger(): ILogger & { error: ReturnType<typeof vi.fn>; warn: ReturnType<typeof vi.fn> } {
    return {
        error: vi.fn(),
        warn: vi.fn()
    } as unknown as ILogger & { error: ReturnType<typeof vi.fn>; warn: ReturnType<typeof vi.fn> };
}

function action(overrides: Partial<NukePromptAction> = {}): NukePromptAction {
    return {
        id: 'nuke.festim.fixFinding',
        title: 'Fix with AI',
        description: 'Ask NukeAI to propose a fix for the selected finding.',
        group: 'Fix',
        prompt: 'Explain the selected finding and propose a scoped fix.',
        displayText: 'Fix FESTIM Finding',
        ...overrides
    };
}

function createRegistry(contributions: NukePromptActionContribution[] = []): {
    registry: NukePromptActionRegistryImpl;
    logger: ReturnType<typeof createLogger>;
} {
    const logger = createLogger();
    const provider: ContributionProvider<NukePromptActionContribution> = {
        getContributions: () => contributions
    };
    return { registry: new NukePromptActionRegistryImpl(provider, logger), logger };
}

const CONTEXT: NukeCapabilityContext = {
    workspaceRoots: ['/workspace'],
    activeExtension: 'festim-studio',
    activeDocument: { kind: 'festim', path: '/workspace/case.nuke-festim' },
    activeTab: { id: 'results', label: 'Results' },
    activePath: 'materials.1',
    selection: [{ kind: 'finding', id: 'missing-diffusion', label: 'Missing diffusion' }],
    runState: 'failed',
    validationSummary: { errors: 1, warnings: 2, valid: false }
};

describe('NukePromptActionRegistry', () => {
    it('runs contributions once, exposes actions, and resolves ready', async () => {
        const register = vi.fn((registry: NukePromptActionRegistryImpl) => registry.register(action()));
        const { registry } = createRegistry([{ registerPromptActions: register }]);
        const listener = vi.fn();
        registry.onDidChange(listener);

        await registry.ready;

        expect(registry.getAll().map((entry) => entry.id)).toEqual(['nuke.festim.fixFinding']);
        expect(register).toHaveBeenCalledTimes(1);
        expect(listener).toHaveBeenCalledTimes(1);
        await expect(registry.ready).resolves.toBeUndefined();
        expect(register).toHaveBeenCalledTimes(1);
    });

    it('awaits async contributions before ready', async () => {
        let release: (() => void) | undefined;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const { registry } = createRegistry([
            {
                registerPromptActions: async (target) => {
                    await gate;
                    target.register(action({ id: 'nuke.festim.explainFinding', title: 'Explain finding' }));
                }
            }
        ]);

        const ready = registry.ready;
        await Promise.resolve();
        expect(registry.getAll()).toEqual([]);
        release?.();
        await ready;
        expect(registry.getAll().map((entry) => entry.id)).toEqual(['nuke.festim.explainFinding']);
    });

    it('keeps the first registration for a duplicate id and logs it once', async () => {
        const { registry, logger } = createRegistry();
        registry.register(action({ title: 'First' }));
        registry.register(action({ title: 'Second' }));
        registry.register(action({ title: 'Third' }));

        expect(registry.getAll()).toHaveLength(1);
        expect(registry.get('nuke.festim.fixFinding')?.title).toBe('First');
        expect(logger.error).toHaveBeenCalledTimes(1);
    });

    it('rejects invalid actions without crashing', () => {
        const invalid: NukePromptAction[] = [
            action({ id: '' }),
            action({ id: 'festim.fixFinding' }),
            action({ id: 'nuke.Festim.fixFinding' }),
            action({ title: '   ' }),
            action({ displayText: '   ' }),
            action({ prompt: '   ' }),
            action({ prompt: 'x'.repeat(NUKE_PROMPT_ACTION_MAX_PROMPT_LENGTH + 1) }),
            action({ prompt: 42 as unknown as NukePromptAction['prompt'] }),
            action({ displayText: 'x'.repeat(NUKE_PROMPT_ACTION_MAX_DISPLAY_TEXT_LENGTH + 1) }),
            action({ description: 'x'.repeat(NUKE_PROMPT_ACTION_MAX_DESCRIPTION_LENGTH + 1) }),
            action({ requiredContext: ['notAField' as unknown as NukePromptContextField] }),
            action({ requiredCapabilities: ['not-a-capability'] }),
            action({ requiredCapabilities: Array(9).fill('nuke.festim.explainFinding') }),
            action({ command: 'rm -rf /' }),
            action({ capability: { id: 'not-a-capability' } })
        ];
        for (const entry of invalid) {
            const { registry, logger } = createRegistry();
            registry.register(entry);
            expect(registry.getAll()).toHaveLength(0);
            expect(logger.error).toHaveBeenCalledTimes(1);
        }
    });

    it('sorts by group, order, title, then id', () => {
        const { registry } = createRegistry();
        registry.register(action({ id: 'nuke.festim.zeta', title: 'Zeta', group: 'b', order: 1 }));
        registry.register(action({ id: 'nuke.festim.beta', title: 'Beta', group: 'a', order: 2 }));
        registry.register(action({ id: 'nuke.festim.alpha', title: 'Alpha', group: 'a', order: 1 }));
        registry.register(action({ id: 'nuke.festim.delta', title: 'Alpha', group: 'a', order: 1 }));
        registry.register(action({ id: 'nuke.festim.ungrouped', title: 'Delta' }));

        expect(registry.getAll().map((entry) => entry.id)).toEqual([
            'nuke.festim.ungrouped',
            'nuke.festim.alpha',
            'nuke.festim.delta',
            'nuke.festim.beta',
            'nuke.festim.zeta'
        ]);
    });

    it('returns undefined for a missing action and skips a failing contribution', async () => {
        const register = vi.fn((registry: NukePromptActionRegistryImpl) =>
            registry.register(action({ id: 'nuke.festim.survives', title: 'Survives' }))
        );
        const { registry, logger } = createRegistry([
            {
                registerPromptActions: () => {
                    throw new Error('contribution failed');
                }
            },
            { registerPromptActions: register }
        ]);

        await registry.ready;

        expect(registry.getAll().map((entry) => entry.id)).toEqual(['nuke.festim.survives']);
        expect(registry.get('nuke.festim.missing')).toBeUndefined();
        expect(logger.error).toHaveBeenCalledTimes(1);
    });

    it('fires onDidChange after later accepted registrations only', async () => {
        const { registry } = createRegistry([{ registerPromptActions: (target) => target.register(action()) }]);
        await registry.ready;
        const listener = vi.fn();
        registry.onDidChange(listener);

        registry.register(action({ id: 'nuke.festim.explainFinding', title: 'Explain finding' }));
        expect(listener).toHaveBeenCalledTimes(1);

        registry.register(action({ id: 'nuke.festim.explainFinding', title: 'Duplicate' }));
        registry.register(action({ id: 'invalid' }));
        expect(listener).toHaveBeenCalledTimes(1);
    });

    it('exports validation and comparison helpers for direct use', () => {
        expect(validateNukePromptAction(action())).toEqual([]);
        expect(validateNukePromptAction(action({ id: '   ' }))).toContain('id must match nuke.<domain>.<action>');
        expect(compareNukePromptActions(action({ title: 'A' }), action({ title: 'B' }))).toBeLessThan(0);
    });

    it('satisfies new context fields with presence and truthiness rules', () => {
        expect(isNukePromptContextSatisfied(CONTEXT, 'activeExtension')).toBe(true);
        expect(isNukePromptContextSatisfied(CONTEXT, 'activeDocument')).toBe(true);
        expect(isNukePromptContextSatisfied(CONTEXT, 'activeTab')).toBe(true);
        expect(isNukePromptContextSatisfied(CONTEXT, 'activePath')).toBe(true);
        expect(isNukePromptContextSatisfied(CONTEXT, 'selection')).toBe(true);
        expect(isNukePromptContextSatisfied(CONTEXT, 'runState')).toBe(true);
        expect(isNukePromptContextSatisfied(CONTEXT, 'validationSummary')).toBe(true);
        expect(isNukePromptContextSatisfied(CONTEXT, 'workspaceRoots')).toBe(true);
        expect(isNukePromptContextSatisfied({ workspaceRoots: [], selection: [] }, 'workspaceRoots')).toBe(false);
        expect(isNukePromptContextSatisfied({ workspaceRoots: [], selection: [] }, 'selection')).toBe(false);
        expect(isNukePromptContextSatisfied({ workspaceRoots: [], hasFestimCase: false }, 'hasFestimCase')).toBe(false);
        expect(isNukePromptContextSatisfied({ workspaceRoots: [], activeTab: { id: '' } }, 'activeTab')).toBe(false);
        expect(isNukePromptContextSatisfied({ workspaceRoots: [], activeDocument: { kind: 'cad', path: '' } }, 'activeDocument')).toBe(
            false
        );
        expect(isNukePromptContextSatisfied(undefined, 'activeCadDocument')).toBe(false);
    });

    it('resolves static and context-authored prompts defensively', () => {
        expect(resolveNukePromptActionPrompt(action(), CONTEXT)).toBe('Explain the selected finding and propose a scoped fix.');
        const contextual = action({
            prompt: (context) => `Explain ${context.selection?.length ?? 0} selected item(s).`
        });
        expect(resolveNukePromptActionPrompt(contextual, CONTEXT)).toBe('Explain 1 selected item(s).');
        expect(
            resolveNukePromptActionPrompt(
                action({
                    prompt: () => {
                        throw new Error('prompt failed');
                    }
                }),
                CONTEXT
            )
        ).toBeUndefined();
        expect(resolveNukePromptActionPrompt(action({ prompt: () => '   ' }), CONTEXT)).toBeUndefined();
        expect(resolveNukePromptActionPrompt(action({ prompt: () => 42 as unknown as string }), CONTEXT)).toBeUndefined();
        expect(
            resolveNukePromptActionPrompt(action({ prompt: 'x'.repeat(NUKE_PROMPT_ACTION_MAX_PROMPT_LENGTH + 10) }), CONTEXT)
        ).toHaveLength(NUKE_PROMPT_ACTION_MAX_PROMPT_LENGTH);
    });
});
