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
 * Nuke Language Model Fallback
 *
 * Shared model resolution for the NukeAI agents and chat session naming:
 * a user-pinned model for a sibling agent wins over the first ready model
 * in the registry. Theia's frontend registry deliberately selects no model
 * unless an identifier is configured (per-agent settings or requirement),
 * so fresh sessions created before any manual model selection would fail
 * without this fallback.
 *
 * @module nuke-ai/browser/agent
 */

import { AISettingsService, FrontendLanguageModelRegistry, LanguageModel, LanguageModelRegistry } from '@theia/ai-core';

/** Resolve a concrete model or alias id to a ready model, or `undefined` when none is ready. */
export async function resolveReadyModel(
    languageModelRegistry: LanguageModelRegistry,
    idOrAlias: string
): Promise<LanguageModel | undefined> {
    try {
        const registry = languageModelRegistry as LanguageModelRegistry & Partial<FrontendLanguageModelRegistry>;
        if (typeof registry.getReadyLanguageModel === 'function') {
            return await registry.getReadyLanguageModel(idOrAlias);
        }
        const model = await registry.getLanguageModel(idOrAlias);
        return model?.status.status === 'ready' ? model : undefined;
    } catch {
        return undefined;
    }
}

/**
 * Fallback model for a Nuke agent (or session naming) with no configured model:
 * first the model the user pinned for a sibling agent for the same purpose,
 * then the first ready model in the registry. Sibling pins win because a user
 * who configured a model for one Nuke agent expects the same model on the
 * others, while an arbitrary first-ready model may belong to a provider
 * without a usable key.
 */
export async function resolveNukeFallbackModel(
    languageModelRegistry: LanguageModelRegistry,
    aiSettingsService: AISettingsService | undefined,
    purpose: string,
    siblingAgentIds: readonly string[]
): Promise<LanguageModel | undefined> {
    for (const siblingAgentId of siblingAgentIds) {
        try {
            const settings = await aiSettingsService?.getAgentSettings(siblingAgentId);
            const identifier = settings?.languageModelRequirements?.find((requirement) => requirement.purpose === purpose)?.identifier;
            if (identifier !== undefined) {
                const pinned = await resolveReadyModel(languageModelRegistry, identifier);
                if (pinned !== undefined) {
                    return pinned;
                }
            }
        } catch {
            // A sibling whose settings cannot be read simply does not pin a model.
        }
    }
    try {
        const models = await languageModelRegistry.getLanguageModels();
        return models.find((model) => model.status.status === 'ready');
    } catch {
        return undefined;
    }
}
