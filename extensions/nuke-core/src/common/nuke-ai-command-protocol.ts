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
 * Neutral NukeAI command bridge.
 *
 * Domain extensions cannot import the optional `nuke-ai` extension. These
 * command ids are the shared contract: `nuke-ai` registers them and a domain
 * widget executes one with a domain-authored prompt. When NukeAI is excluded
 * from the build the commands are absent, so the caller can hide its action
 * without importing AI packages.
 *
 * `NUKE_AI_PROMPT_COMMAND` is the generic command. `NUKE_AI_FESTIM_PROMPT_COMMAND`
 * stays as a compatibility alias for one release and always applies the FESTIM
 * case precondition.
 *
 * @module nuke-core/common
 */

import type { NukePromptPrecondition } from './nuke-prompt-action-protocol';
import { isNukePromptPrecondition } from './nuke-prompt-action-protocol';

/** Command registered by nuke-ai for a domain-authored chat request. */
export const NUKE_AI_PROMPT_COMMAND = 'nuke.ai.askWithPrompt';

/**
 * Command registered by nuke-ai for a FESTIM-scoped chat request.
 *
 * @deprecated Use {@link NUKE_AI_PROMPT_COMMAND}; this alias remains for one
 * release and forces the FESTIM case precondition.
 */
export const NUKE_AI_FESTIM_PROMPT_COMMAND = 'nuke.ai.askFestimWithPrompt';

/** Maximum prompt length accepted by the bridge, in characters. */
export const NUKE_AI_PROMPT_MAX_LENGTH = 12_000;

/** Maximum transcript label length accepted by the bridge, in characters. */
export const NUKE_AI_DISPLAY_TEXT_MAX_LENGTH = 200;

/** Maximum chat agent id length accepted by the bridge, in characters. */
export const NUKE_AI_AGENT_ID_MAX_LENGTH = 128;

/** Arguments for {@link NUKE_AI_PROMPT_COMMAND}. */
export interface NukeAiPromptCommandArgs {
    /** Prompt sent to the active chat. */
    readonly prompt: string;
    /** Short label shown in the chat transcript. */
    readonly displayText: string;
    /** Optional chat agent that owns the request. */
    readonly agentId?: string;
    /** Optional read-only preflight evaluated before the chat session opens. */
    readonly precondition?: NukePromptPrecondition;
}

/**
 * Arguments for {@link NUKE_AI_FESTIM_PROMPT_COMMAND}.
 *
 * @deprecated Use {@link NukeAiPromptCommandArgs}; the alias remains for one release.
 */
export type NukeAiFestimPromptCommandArgs = NukeAiPromptCommandArgs;

/** Whether a value is a usable {@link NukeAiPromptCommandArgs}. */
export function isNukeAiPromptCommandArgs(value: unknown): value is NukeAiPromptCommandArgs {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return false;
    }
    const record = value as Record<string, unknown>;
    if (
        typeof record.prompt !== 'string' ||
        record.prompt.trim().length === 0 ||
        record.prompt.length > NUKE_AI_PROMPT_MAX_LENGTH ||
        typeof record.displayText !== 'string' ||
        record.displayText.trim().length === 0 ||
        record.displayText.length > NUKE_AI_DISPLAY_TEXT_MAX_LENGTH
    ) {
        return false;
    }
    if (
        record.agentId !== undefined &&
        (typeof record.agentId !== 'string' || record.agentId.trim().length === 0 || record.agentId.length > NUKE_AI_AGENT_ID_MAX_LENGTH)
    ) {
        return false;
    }
    if (record.precondition !== undefined && !isNukePromptPrecondition(record.precondition)) {
        return false;
    }
    return true;
}

/**
 * Whether a value is a usable {@link NukeAiFestimPromptCommandArgs}.
 *
 * @deprecated Use {@link isNukeAiPromptCommandArgs}; the alias remains for one release.
 */
export function isNukeAiFestimPromptCommandArgs(value: unknown): value is NukeAiFestimPromptCommandArgs {
    return isNukeAiPromptCommandArgs(value);
}
