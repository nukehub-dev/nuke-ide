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
 * Nuke Chat Agent
 *
 * The dedicated `NukeAI` chat agent. It uses the standard streaming chat
 * pipeline with a nuclear-engineering system prompt, the `#nukeContext`
 * variable, and the capability tools published by the in-process bridge.
 *
 * @module nuke-ai/browser/agent
 */

import { inject, injectable, optional } from '@theia/core/shared/inversify';
import { AISettingsService, LanguageModel, LanguageModelRequirement, PromptVariantSet } from '@theia/ai-core';
import { AbstractStreamParsingChatAgent, ChatAgentLocation } from '@theia/ai-chat/lib/common/chat-agents';
import { NUKE_CAPABILITY_TOOL_NAMES } from '../../common/nuke-capability-catalog';
import { NUKE_SYSTEM_PROMPT } from './nuke-system-prompt';

/** Tool names published by the capability bridge, in workflow order. */
export { NUKE_CAPABILITY_TOOL_NAMES };

/** Identifier of the dedicated NukeAI chat agent. */
export const NUKE_CHAT_AGENT_ID = 'NukeAI';

/** Prompt set that owns the NukeAI system instructions. */
export const NUKE_SYSTEM_PROMPT_ID = 'nuke-system';

/** Default variant of the NukeAI system prompt. */
export const NUKE_SYSTEM_PROMPT_VARIANT_ID = 'nuke-system-default';

/** The `#nukeContext` variable id exposed to the agent. */
export const NUKE_CONTEXT_VARIABLE_ID = 'nuke.context';

/** Dedicated chat agent for nuclear engineering workflows. */
@injectable()
export class NukeChatAgent extends AbstractStreamParsingChatAgent {
    readonly id = NUKE_CHAT_AGENT_ID;

    readonly name = 'NukeAI';

    description = 'Nuclear engineering assistant for CAD, DAGMC export, OpenMC projects and runs, and statepoint visualization in NukeIDE.';

    iconClass = 'codicon codicon-nuke-ai-torus';

    tags = ['nuke', 'nuclear', 'cad', 'openmc', 'visualizer'];

    locations = [ChatAgentLocation.Panel];

    languageModelRequirements: LanguageModelRequirement[] = [{ purpose: 'chat' }];

    protected defaultLanguageModelPurpose = 'chat';

    prompts: PromptVariantSet[] = [
        {
            id: NUKE_SYSTEM_PROMPT_ID,
            defaultVariant: {
                id: NUKE_SYSTEM_PROMPT_VARIANT_ID,
                template: NUKE_SYSTEM_PROMPT
            }
        }
    ];

    protected systemPromptId = NUKE_SYSTEM_PROMPT_ID;

    /**
     * Resolve the chat model, falling back to a ready model when the user
     * has not configured one for this agent: first the model pinned for a
     * sibling agent, then the first ready model in the registry.
     *
     * Theia's registry deliberately selects no model unless an identifier is
     * configured (per-agent settings or requirement), so a prompt-action
     * session created before any manual model selection fails with "Couldn't
     * find a ready language model". Explicit configuration still wins via the
     * base implementation, and a per-session selector override takes
     * precedence over both; this fallback only supplies a ready model instead
     * of failing the request outright.
     */
    @inject(AISettingsService)
    @optional()
    protected readonly aiSettingsService?: AISettingsService;

    protected override async selectLanguageModel(selector: LanguageModelRequirement): Promise<LanguageModel> {
        try {
            return await super.selectLanguageModel(selector);
        } catch (error) {
            const pinned = await this.siblingPinnedModel(selector.purpose);
            if (pinned !== undefined) {
                return pinned;
            }
            let models: LanguageModel[] = [];
            try {
                models = await this.languageModelRegistry.getLanguageModels();
            } catch {
                models = [];
            }
            const ready = models.find((model) => model.status.status === 'ready');
            if (ready === undefined) {
                throw error;
            }
            return ready;
        }
    }

    /**
     * Model the user pinned for a sibling agent in this extension, if any.
     *
     * Users who configured a chat model for NukeDiagnostics expect the same
     * model here; a sibling pin is a better default than an arbitrary ready
     * model (which may belong to a provider without a usable key). The agent
     * id is spelled out because the diagnostics module imports this one.
     */
    private async siblingPinnedModel(purpose: string): Promise<LanguageModel | undefined> {
        try {
            const settings = await this.aiSettingsService?.getAgentSettings('NukeDiagnostics');
            const identifier = settings?.languageModelRequirements?.find((requirement) => requirement.purpose === purpose)?.identifier;
            return identifier === undefined ? undefined : await this.resolveModelById(identifier);
        } catch {
            return undefined;
        }
    }

    variables = [NUKE_CONTEXT_VARIABLE_ID];

    functions = [...NUKE_CAPABILITY_TOOL_NAMES];
}
