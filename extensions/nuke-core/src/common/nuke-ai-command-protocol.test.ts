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
import { NUKE_AI_FESTIM_PROMPT_COMMAND, NUKE_AI_PROMPT_MAX_LENGTH, isNukeAiFestimPromptCommandArgs } from './nuke-ai-command-protocol';

describe('nuke-ai command protocol', () => {
    it('uses the stable neutral command id', () => {
        expect(NUKE_AI_FESTIM_PROMPT_COMMAND).toBe('nuke.ai.askFestimWithPrompt');
    });

    it('accepts a bounded prompt and display text', () => {
        expect(isNukeAiFestimPromptCommandArgs({ prompt: 'Call nuke_festim_suggestFindingFix.', displayText: 'Fix finding' })).toBe(true);
        expect(
            isNukeAiFestimPromptCommandArgs({
                prompt: 'x'.repeat(NUKE_AI_PROMPT_MAX_LENGTH),
                displayText: 'Fix finding'
            })
        ).toBe(true);
    });

    it('rejects missing, empty, oversized, and non-object args', () => {
        expect(isNukeAiFestimPromptCommandArgs(undefined)).toBe(false);
        expect(isNukeAiFestimPromptCommandArgs({})).toBe(false);
        expect(isNukeAiFestimPromptCommandArgs({ prompt: '   ', displayText: 'Fix finding' })).toBe(false);
        expect(isNukeAiFestimPromptCommandArgs({ prompt: 'prompt', displayText: '   ' })).toBe(false);
        expect(isNukeAiFestimPromptCommandArgs({ prompt: 'x'.repeat(NUKE_AI_PROMPT_MAX_LENGTH + 1), displayText: 'Fix' })).toBe(false);
        expect(isNukeAiFestimPromptCommandArgs({ prompt: 'prompt', displayText: 'x'.repeat(201) })).toBe(false);
        expect(isNukeAiFestimPromptCommandArgs('prompt')).toBe(false);
    });
});
