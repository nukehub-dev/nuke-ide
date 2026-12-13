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

import { describe, expect, it } from 'vitest';
import { ChatSessionNamingAgent } from '@theia/ai-chat/lib/common/chat-session-naming-service';
import { ChatSession } from '@theia/ai-chat/lib/common/chat-service';
import { NukeChatSessionNamingAgent } from './nuke-chat-session-naming-agent';

interface FakeModel {
    id: string;
    status: { status: string };
}

function model(id: string, status: string = 'ready'): FakeModel {
    return { id, status: { status } };
}

interface HarnessOptions {
    configured?: FakeModel;
    models?: FakeModel[];
    pins?: Record<string, string>;
    sessionModelId?: string;
    servingModelId?: string;
    name?: string;
}

function harness(options: HarnessOptions): { agent: NukeChatSessionNamingAgent; session: ChatSession; sentTo: FakeModel[] } {
    const agent = new NukeChatSessionNamingAgent();
    const models = options.models ?? [];
    const byId = (id: string): FakeModel | undefined => models.find((entry) => entry.id === id);
    const sentTo: FakeModel[] = [];
    (agent as unknown as { lmRegistry: unknown }).lmRegistry = {
        selectLanguageModel: async () => options.configured,
        getLanguageModels: async () => models,
        getLanguageModel: async (id: string) => byId(id),
        getReadyLanguageModel: async (id: string) => {
            const found = byId(id) ?? (options.configured?.id === id ? options.configured : undefined);
            return found?.status.status === 'ready' ? found : undefined;
        }
    };
    (agent as unknown as { languageModelService: unknown }).languageModelService = {
        sendRequest: async (lm: FakeModel) => {
            sentTo.push(lm);
            return { text: options.name ?? 'My   Session' };
        }
    };
    (agent as unknown as { promptService: unknown }).promptService = {
        getResolvedPromptFragment: async () => ({ text: 'naming prompt' }),
        getPromptVariantInfo: () => ({ variantId: 'naming-variant', isCustomized: false })
    };
    (agent as unknown as { aiSettingsService: unknown }).aiSettingsService = {
        getAgentSettings: async (agentId: string) =>
            options.pins?.[agentId] === undefined
                ? undefined
                : { languageModelRequirements: [{ purpose: 'chat', identifier: options.pins[agentId] }] }
    };
    const session = {
        model: {
            settings: options.sessionModelId === undefined ? undefined : { commonSettings: { modelId: options.sessionModelId } },
            getRequests: () => [
                {
                    message: { parts: [{ promptText: 'Hello' }] },
                    response: {
                        response: { asString: () => 'World' },
                        languageModel: options.servingModelId
                    }
                }
            ]
        }
    } as unknown as ChatSession;
    return { agent, session, sentTo };
}

describe('NukeChatSessionNamingAgent', () => {
    it('is a Theia naming agent with the upstream id', () => {
        const agent = new NukeChatSessionNamingAgent();

        expect(agent).toBeInstanceOf(ChatSessionNamingAgent);
        expect(agent.id).toBe(ChatSessionNamingAgent.ID);
        expect(agent.languageModelRequirements).toEqual([{ purpose: 'chat-session-naming', identifier: 'default/fast' }]);
    });

    it('uses the configured naming model through the upstream path', async () => {
        const configured = model('default/fast-model');
        const { agent, session, sentTo } = harness({ configured, models: [configured] });

        await expect(agent.generateChatSessionName(session, [])).resolves.toBe('My Session');
        expect(sentTo).toEqual([configured]);
    });

    it('names with the per-session selector model when upstream selection finds none', async () => {
        const override = model('override-model');
        const firstReady = model('first-ready');
        const { agent, session, sentTo } = harness({
            models: [firstReady, override],
            sessionModelId: 'override-model',
            pins: { NukeAI: 'first-ready' }
        });

        await agent.generateChatSessionName(session, []);

        expect(sentTo).toEqual([override]);
    });

    it('names with the model recorded on the last response', async () => {
        const serving = model('serving-model');
        const { agent, session, sentTo } = harness({ models: [model('other-ready'), serving], servingModelId: 'serving-model' });

        await agent.generateChatSessionName(session, []);

        expect(sentTo).toEqual([serving]);
    });

    it('prefers the model pinned for a Nuke agent over other ready models', async () => {
        const pinned = model('DeepSeek');
        const { agent, session, sentTo } = harness({ models: [model('other-ready'), pinned], pins: { NukeAI: 'DeepSeek' } });

        await agent.generateChatSessionName(session, []);

        expect(sentTo).toEqual([pinned]);
    });

    it('falls back to the first ready model', async () => {
        const ready = model('ready-model');
        const { agent, session, sentTo } = harness({ models: [model('off-model', 'unavailable'), ready] });

        await agent.generateChatSessionName(session, []);

        expect(sentTo).toEqual([ready]);
    });

    it('keeps the upstream error when no model is ready at all', async () => {
        const { agent, session, sentTo } = harness({ models: [model('off-model', 'unavailable')] });

        await expect(agent.generateChatSessionName(session, [])).rejects.toThrow('No language model found for chat session naming');
        expect(sentTo).toEqual([]);
    });
});
