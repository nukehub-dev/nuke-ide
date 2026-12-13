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
 * Nuke Chat Session Naming Agent
 *
 * Theia's `ChatSessionNamingAgent` resolves its model through the registry
 * alone (purpose `chat-session-naming`, identifier `default/fast`), which
 * finds no model when the user's ready models are neither the alias targets
 * nor pinned for that hidden agent — the usual prompt-action setup, where a
 * ready model was pinned for a Nuke chat agent instead. This subclass keeps
 * Theia's behavior whenever its selection resolves, and otherwise names the
 * session with the model that actually served it: the session's model
 * override, the last response's model, a sibling Nuke agent's pinned model,
 * then the first ready model.
 *
 * @module nuke-ai/browser/agent
 */

import { inject, injectable, optional } from '@theia/core/shared/inversify';
import { generateUuid } from '@theia/core';
import { AISettingsService, getTextOfResponse, LanguageModel, UserRequest } from '@theia/ai-core';
import { ChatSessionNamingAgent } from '@theia/ai-chat/lib/common/chat-session-naming-service';
import { CHAT_SESSION_NAMING_PROMPT } from '@theia/ai-chat/lib/common/chat-session-naming-prompt-template';
import { ChatSession } from '@theia/ai-chat/lib/common/chat-service';
import { NUKE_CHAT_AGENT_ID } from './nuke-chat-agent';
import { NUKE_DIAGNOSTICS_AGENT_ID } from './nuke-diagnostics-agent';
import { resolveNukeFallbackModel, resolveReadyModel } from './nuke-language-model-fallback';

/** Theia naming agent with the Nuke sibling-pinned / first-ready fallback. */
@injectable()
export class NukeChatSessionNamingAgent extends ChatSessionNamingAgent {
    @inject(AISettingsService)
    @optional()
    protected readonly aiSettingsService?: AISettingsService;

    override async generateChatSessionName(chatSession: ChatSession, otherNames: string[]): Promise<string> {
        const requirement = this.languageModelRequirements[0];
        let configured: LanguageModel | undefined;
        try {
            configured =
                requirement === undefined ? undefined : await this.lmRegistry.selectLanguageModel({ agent: this.id, ...requirement });
        } catch {
            configured = undefined;
        }
        if (configured !== undefined) {
            return super.generateChatSessionName(chatSession, otherNames);
        }
        const fallback = await this.fallbackNamingModel(chatSession);
        if (fallback === undefined) {
            // Preserve upstream errors, including "No language model found
            // for chat session naming" when truly nothing is ready.
            return super.generateChatSessionName(chatSession, otherNames);
        }
        return this.generateNameWithModel(fallback, chatSession, otherNames);
    }

    /**
     * Model to name with when Theia's own selection finds none: the session's
     * selector override first, then the model recorded on the last response,
     * then the sibling-pinned / first-ready fallback shared by the Nuke agents.
     */
    protected async fallbackNamingModel(chatSession: ChatSession): Promise<LanguageModel | undefined> {
        const overrideId = chatSession.model.settings?.commonSettings?.modelId;
        if (overrideId !== undefined) {
            const overridden = await resolveReadyModel(this.lmRegistry, overrideId);
            if (overridden !== undefined) {
                return overridden;
            }
        }
        const requests = chatSession.model.getRequests();
        const servingModelId = [...requests].reverse().find((request) => request.response.languageModel)?.response.languageModel;
        if (servingModelId !== undefined) {
            const serving = await resolveReadyModel(this.lmRegistry, servingModelId);
            if (serving !== undefined) {
                return serving;
            }
        }
        return resolveNukeFallbackModel(this.lmRegistry, this.aiSettingsService, 'chat', [NUKE_CHAT_AGENT_ID, NUKE_DIAGNOSTICS_AGENT_ID]);
    }

    /**
     * Naming request with an explicitly resolved model. Mirrors the tail of
     * {@link ChatSessionNamingAgent.generateChatSessionName}, which has no
     * seam for supplying a model other than its registry selection.
     */
    protected async generateNameWithModel(model: LanguageModel, chatSession: ChatSession, otherNames: string[]): Promise<string> {
        if (chatSession.model.getRequests().length < 1) {
            throw new Error('No chat request available to generate chat session name');
        }
        const conversation = chatSession.model
            .getRequests()
            .map(
                (req) =>
                    `<user>${req.message.parts.map((chunk) => chunk.promptText).join('')}</user>` +
                    (req.response.response ? `<assistant>${req.response.response.asString()}</assistant>` : '')
            )
            .join('\n\n');
        const listOfSessionNames = otherNames.map((name) => name).join(', ');
        const prompt = await this.promptService.getResolvedPromptFragment(CHAT_SESSION_NAMING_PROMPT.id, {
            conversation,
            listOfSessionNames
        });
        const message = prompt?.text;
        if (!message) {
            throw new Error('Unable to create prompt message for generating chat session name');
        }
        const variantInfo = this.promptService.getPromptVariantInfo(CHAT_SESSION_NAMING_PROMPT.id);
        const request: UserRequest & { agentId: string } = {
            messages: [
                {
                    actor: 'user',
                    text: message,
                    type: 'text'
                }
            ],
            requestId: generateUuid(),
            sessionId: generateUuid(),
            agentId: this.id,
            promptVariantId: variantInfo?.variantId,
            isPromptVariantCustomized: variantInfo?.isCustomized
        };
        const result = await this.languageModelService.sendRequest(model, request);
        const response = await getTextOfResponse(result);
        return response.replace(/\s+/g, ' ').substring(0, 100);
    }
}
