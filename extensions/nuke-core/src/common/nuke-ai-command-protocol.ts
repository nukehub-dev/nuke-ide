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
 * Domain extensions cannot import the optional `nuke-ai` extension. This
 * command id is the shared contract: `nuke-ai` registers it and a domain
 * widget executes it with a domain-authored prompt. When NukeAI is excluded
 * from the build the command is absent, so the caller can hide its action
 * without importing AI packages.
 *
 * @module nuke-core/common
 */

/** Command registered by nuke-ai for a domain-authored FESTIM chat request. */
export const NUKE_AI_FESTIM_PROMPT_COMMAND = 'nuke.ai.askFestimWithPrompt';

/** Maximum prompt length accepted by the bridge, in characters. */
export const NUKE_AI_PROMPT_MAX_LENGTH = 12_000;

/** Arguments for {@link NUKE_AI_FESTIM_PROMPT_COMMAND}. */
export interface NukeAiFestimPromptCommandArgs {
    /** Prompt sent to the active FESTIM context chat. */
    readonly prompt: string;
    /** Short label shown in the chat transcript. */
    readonly displayText: string;
}

/** Whether a value is a usable {@link NukeAiFestimPromptCommandArgs}. */
export function isNukeAiFestimPromptCommandArgs(value: unknown): value is NukeAiFestimPromptCommandArgs {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return false;
    }
    const record = value as Record<string, unknown>;
    return (
        typeof record.prompt === 'string' &&
        record.prompt.trim().length > 0 &&
        record.prompt.length <= NUKE_AI_PROMPT_MAX_LENGTH &&
        typeof record.displayText === 'string' &&
        record.displayText.trim().length > 0 &&
        record.displayText.length <= 200
    );
}
