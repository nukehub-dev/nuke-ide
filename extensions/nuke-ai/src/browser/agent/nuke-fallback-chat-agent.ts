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
 * Nuke Fallback Chat Agent
 *
 * Shared by the NukeAI chat agents: when the user has not configured a model
 * for the agent, the request falls back to a sibling-pinned model, then the
 * first ready model, instead of failing fresh sessions. When that fallback
 * actually serves a request, the resolved model is pinned into the session
 * settings so the per-session model selector shows the model that served the
 * request instead of an opaque "Default".
 *
 * @module nuke-ai/browser/agent
 */

import { inject, injectable, optional } from '@theia/core/shared/inversify';
import { AISettingsService, LanguageModel, LanguageModelRequirement } from '@theia/ai-core';
import { AbstractStreamParsingChatAgent } from '@theia/ai-chat/lib/common/chat-agents';
import { MutableChatRequestModel } from '@theia/ai-chat/lib/common/chat-model';
import { resolveNukeFallbackModel } from './nuke-language-model-fallback';

/** A Nuke chat agent whose model selection falls back instead of failing fresh sessions. */
@injectable()
export abstract class NukeFallbackChatAgent extends AbstractStreamParsingChatAgent {
    /**
     * Agents whose user-pinned model for the same purpose this agent may borrow.
     * Ids are spelled out per subclass to avoid import cycles between the agents.
     */
    protected abstract readonly fallbackSiblingAgentIds: readonly string[];

    @inject(AISettingsService)
    @optional()
    protected readonly aiSettingsService?: AISettingsService;

    /**
     * Resolve the chat model, falling back to a ready model when the user has
     * not configured one for this agent. Explicit configuration still wins via
     * the base implementation, and a per-session selector override is handled
     * before this is reached; this fallback only supplies a ready model
     * instead of failing the request outright.
     */
    protected override async selectLanguageModel(selector: LanguageModelRequirement): Promise<LanguageModel> {
        try {
            return await super.selectLanguageModel(selector);
        } catch (error) {
            const fallback = await resolveNukeFallbackModel(
                this.languageModelRegistry,
                this.aiSettingsService,
                selector.purpose,
                this.fallbackSiblingAgentIds
            );
            if (fallback === undefined) {
                throw error;
            }
            return fallback;
        }
    }

    /**
     * Resolve the model for a request and, when it came from the fallback
     * above (no model is configured for this agent), record it as the
     * session's model so the chat model selector reflects the model that
     * actually served the request. A configured agent default is left
     * unpinned: the selector's "Default" entry then truthfully tracks the
     * agent settings, and an explicit per-session override is never touched.
     */
    protected override async getLanguageModelForRequest(
        request: MutableChatRequestModel,
        languageModelPurpose: string
    ): Promise<LanguageModel> {
        const overrideId = request.session.settings?.commonSettings?.modelId;
        const model = await super.getLanguageModelForRequest(request, languageModelPurpose);
        if (overrideId !== undefined) {
            return model;
        }
        const requirement = this.languageModelRequirements.find((entry) => entry.purpose === languageModelPurpose) ?? {
            purpose: languageModelPurpose
        };
        let configured: LanguageModel | undefined;
        try {
            configured = await this.languageModelRegistry.selectLanguageModel({ agent: this.id, ...requirement });
        } catch {
            configured = undefined;
        }
        if (configured === undefined) {
            this.pinSessionModel(request, model);
        }
        return model;
    }

    /** Best-effort: record the fallback model that served the request on the session. */
    protected pinSessionModel(request: MutableChatRequestModel, model: LanguageModel): void {
        try {
            const sessionModel = request.session;
            const currentSettings = sessionModel.settings ?? {};
            const commonSettings = currentSettings.commonSettings ?? {};
            if (commonSettings.modelId === model.id) {
                return;
            }
            sessionModel.setSettings({ ...currentSettings, commonSettings: { ...commonSettings, modelId: model.id } });
        } catch {
            // Transparency must never fail the request it describes.
        }
    }
}
