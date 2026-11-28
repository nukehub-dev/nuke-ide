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
import {
    NUKE_AI_AGENT_ID_MAX_LENGTH,
    NUKE_AI_DISPLAY_TEXT_MAX_LENGTH,
    NUKE_AI_FESTIM_PROMPT_COMMAND,
    NUKE_AI_PROMPT_COMMAND,
    NUKE_AI_PROMPT_MAX_LENGTH,
    isNukeAiFestimPromptCommandArgs,
    isNukeAiPromptCommandArgs
} from './nuke-ai-command-protocol';

describe('nuke-ai command protocol', () => {
    it('uses stable generic and compatibility command ids', () => {
        expect(NUKE_AI_PROMPT_COMMAND).toBe('nuke.ai.askWithPrompt');
        expect(NUKE_AI_FESTIM_PROMPT_COMMAND).toBe('nuke.ai.askFestimWithPrompt');
    });

    it('accepts a bounded prompt and display text', () => {
        expect(isNukeAiPromptCommandArgs({ prompt: 'Call nuke_festim_suggestFindingFix.', displayText: 'Fix finding' })).toBe(true);
        expect(
            isNukeAiPromptCommandArgs({
                prompt: 'x'.repeat(NUKE_AI_PROMPT_MAX_LENGTH),
                displayText: 'x'.repeat(NUKE_AI_DISPLAY_TEXT_MAX_LENGTH)
            })
        ).toBe(true);
    });

    it('accepts an optional agent and a read preflight', () => {
        const args = {
            prompt: 'Call nuke_cad_summarizeDocument.',
            displayText: 'Explain selection',
            agentId: 'nuke-ai',
            precondition: { kind: 'context', field: 'activeCadDocument', message: 'Open a CAD document first.' }
        };

        expect(isNukeAiPromptCommandArgs(args)).toBe(true);
        expect(
            isNukeAiPromptCommandArgs({
                prompt: 'Call nuke_openmc_getRunStatus.',
                displayText: 'Explain run',
                precondition: { kind: 'capability', capability: 'nuke.openmc.getRunStatus', message: 'Start a run first.' }
            })
        ).toBe(true);
    });

    it('rejects missing, empty, oversized, and non-object args', () => {
        expect(isNukeAiPromptCommandArgs(undefined)).toBe(false);
        expect(isNukeAiPromptCommandArgs({})).toBe(false);
        expect(isNukeAiPromptCommandArgs({ prompt: '   ', displayText: 'Fix finding' })).toBe(false);
        expect(isNukeAiPromptCommandArgs({ prompt: 'prompt', displayText: '   ' })).toBe(false);
        expect(isNukeAiPromptCommandArgs({ prompt: 'x'.repeat(NUKE_AI_PROMPT_MAX_LENGTH + 1), displayText: 'Fix' })).toBe(false);
        expect(isNukeAiPromptCommandArgs({ prompt: 'prompt', displayText: 'x'.repeat(NUKE_AI_DISPLAY_TEXT_MAX_LENGTH + 1) })).toBe(false);
        expect(isNukeAiPromptCommandArgs('prompt')).toBe(false);
    });

    it('rejects an invalid agent id or precondition', () => {
        expect(isNukeAiPromptCommandArgs({ prompt: 'prompt', displayText: 'Fix', agentId: '' })).toBe(false);
        expect(
            isNukeAiPromptCommandArgs({
                prompt: 'prompt',
                displayText: 'Fix',
                agentId: 'x'.repeat(NUKE_AI_AGENT_ID_MAX_LENGTH + 1)
            })
        ).toBe(false);
        expect(
            isNukeAiPromptCommandArgs({
                prompt: 'prompt',
                displayText: 'Fix',
                precondition: { kind: 'context', field: 'notAContextField', message: 'Missing.' }
            })
        ).toBe(false);
        expect(
            isNukeAiPromptCommandArgs({
                prompt: 'prompt',
                displayText: 'Fix',
                precondition: { kind: 'capability', capability: 'not-a-capability', message: 'Missing.' }
            })
        ).toBe(false);
        expect(isNukeAiPromptCommandArgs({ prompt: 'prompt', displayText: 'Fix', precondition: { kind: 'context' } })).toBe(false);
    });

    it('keeps the FESTIM validator as a compatibility alias', () => {
        const args = { prompt: 'Call nuke_festim_explainFinding.', displayText: 'Explain finding' };

        expect(isNukeAiFestimPromptCommandArgs(args)).toBe(true);
        expect(
            isNukeAiFestimPromptCommandArgs({ ...args, precondition: { kind: 'context', field: 'hasFestimCase', message: 'Open.' } })
        ).toBe(true);
        expect(isNukeAiFestimPromptCommandArgs({ prompt: '   ', displayText: 'Explain finding' })).toBe(false);
    });
});
