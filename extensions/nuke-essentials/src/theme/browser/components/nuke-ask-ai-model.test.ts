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
    NUKE_ASK_AI_DEFAULT_GROUP,
    compareNukeAskAiActions,
    groupNukeAskAiActions,
    isNukeAskAiActionDisabled,
    resolveNukeAskAiIconClass,
    resolveNukeAskAiLabel,
    type NukeAskAiActionLike
} from './nuke-ask-ai-model';

const ACTIONS: readonly NukeAskAiActionLike[] = [
    { id: 'nuke.festim.explainFinding', title: 'Explain finding', group: 'Explain', order: 2 },
    { id: 'nuke.festim.fixFinding', title: 'Fix with AI', group: 'Fix', order: 2 },
    { id: 'nuke.festim.makeRunnable', title: 'Make runnable', group: 'Fix', order: 1 },
    { id: 'nuke.festim.summarizeRun', title: 'Summarize run', group: 'Run' },
    { id: 'nuke.festim.ask', title: 'Ask about this case' }
];

describe('shared Ask AI model', () => {
    it('orders actions by group, order, title, and id', () => {
        const sorted = [...ACTIONS].sort(compareNukeAskAiActions);
        expect(sorted.map((action) => action.id)).toEqual([
            'nuke.festim.ask',
            'nuke.festim.explainFinding',
            'nuke.festim.makeRunnable',
            'nuke.festim.fixFinding',
            'nuke.festim.summarizeRun'
        ]);
    });

    it('treats a missing order as first inside its group', () => {
        const left: NukeAskAiActionLike = { id: 'nuke.a.one', title: 'One', group: 'Fix' };
        const right: NukeAskAiActionLike = { id: 'nuke.a.two', title: 'Two', group: 'Fix', order: 0 };
        expect(compareNukeAskAiActions(left, right)).toBeLessThan(0);
    });

    it('groups actions under their declared group and keeps the ungrouped bucket first', () => {
        const groups = groupNukeAskAiActions(ACTIONS);
        expect(groups.map((group) => group.label)).toEqual([NUKE_ASK_AI_DEFAULT_GROUP, 'Explain', 'Fix', 'Run']);
        expect(groups[0].actions.map((action) => action.id)).toEqual(['nuke.festim.ask']);
        expect(groups[2].actions.map((action) => action.id)).toEqual(['nuke.festim.makeRunnable', 'nuke.festim.fixFinding']);
    });

    it('keeps duplicate group names in one bucket', () => {
        const groups = groupNukeAskAiActions([
            { id: 'nuke.a.one', title: 'One', group: 'Fix' },
            { id: 'nuke.b.two', title: 'Two', group: 'Fix' }
        ]);
        expect(groups).toHaveLength(1);
        expect(groups[0].actions).toHaveLength(2);
    });

    it('detects only non-empty disabled reasons', () => {
        expect(isNukeAskAiActionDisabled({ id: 'nuke.a.one', title: 'One' })).toBe(false);
        expect(isNukeAskAiActionDisabled({ id: 'nuke.a.one', title: 'One', disabledReason: '   ' })).toBe(false);
        expect(isNukeAskAiActionDisabled({ id: 'nuke.a.one', title: 'One', disabledReason: 'No active case' })).toBe(true);
    });

    it('resolves codicon short names, full classes, and domain classes', () => {
        expect(resolveNukeAskAiIconClass(undefined)).toBe('codicon codicon-hubot');
        expect(resolveNukeAskAiIconClass('')).toBe('codicon codicon-hubot');
        expect(resolveNukeAskAiIconClass('hubot')).toBe('codicon codicon-hubot');
        expect(resolveNukeAskAiIconClass('codicon-git-compare')).toBe('codicon codicon-git-compare');
        expect(resolveNukeAskAiIconClass('codicon codicon-hubot')).toBe('codicon codicon-hubot');
        expect(resolveNukeAskAiIconClass('nuke-domain-icon-festim')).toBe('nuke-domain-icon-festim');
    });

    it('prefers an explicit label and falls back to the action title', () => {
        const action: NukeAskAiActionLike = { id: 'nuke.a.one', title: 'One' };
        expect(resolveNukeAskAiLabel(action, 'Custom')).toBe('Custom');
        expect(resolveNukeAskAiLabel(action, '   ')).toBe('One');
        expect(resolveNukeAskAiLabel(undefined, undefined)).toBeUndefined();
    });
});
