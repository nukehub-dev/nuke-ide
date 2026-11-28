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

import { afterEach, describe, it, expect, vi } from 'vitest';
import { NUKE_APPLIED_CHANGE_LIMIT, NukeChangeHistoryImpl } from './nuke-change-history';

afterEach(() => {
    vi.useRealTimers();
});

describe('NukeChangeHistory', () => {
    it('records changes newest first with plan metadata and a timestamp', () => {
        const history = new NukeChangeHistoryImpl();
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-01-02T03:04:05Z'));

        history.record({ token: 'token-1', title: 'First change', domain: 'festim', planId: 'plan-1', stepId: 'settings' });
        history.record({ token: 'token-2', title: 'Second change', domain: 'openmc' });

        expect(history.list()).toEqual([
            { token: 'token-2', title: 'Second change', domain: 'openmc', at: Date.now() },
            {
                token: 'token-1',
                title: 'First change',
                domain: 'festim',
                planId: 'plan-1',
                stepId: 'settings',
                at: Date.now()
            }
        ]);
    });

    it('keeps only the newest bounded entries', () => {
        const history = new NukeChangeHistoryImpl();

        for (let index = 0; index < NUKE_APPLIED_CHANGE_LIMIT + 5; index++) {
            history.record({ token: `token-${index}`, title: `Change ${index}`, domain: 'example' });
        }

        const entries = history.list();
        expect(entries).toHaveLength(NUKE_APPLIED_CHANGE_LIMIT);
        expect(entries[0].token).toBe(`token-${NUKE_APPLIED_CHANGE_LIMIT + 4}`);
        expect(entries[entries.length - 1].token).toBe('token-5');
    });

    it('ignores duplicate tokens and tokenless entries', () => {
        const history = new NukeChangeHistoryImpl();
        const listener = vi.fn();
        history.onDidChange(listener);

        history.record({ token: 'token-1', title: 'First', domain: 'example' });
        history.record({ token: 'token-1', title: 'Replacement', domain: 'example' });
        history.record({ token: '', title: 'Invalid', domain: 'example' });

        expect(history.list()).toHaveLength(1);
        expect(history.list()[0].title).toBe('First');
        expect(listener).toHaveBeenCalledTimes(1);
    });

    it('fires onDidChange for record and a non-empty clear', () => {
        const history = new NukeChangeHistoryImpl();
        const listener = vi.fn();
        history.onDidChange(listener);

        history.record({ token: 'token-1', title: 'First', domain: 'example' });
        expect(listener).toHaveBeenCalledTimes(1);

        history.clear();
        expect(history.list()).toEqual([]);
        expect(listener).toHaveBeenCalledTimes(2);

        history.clear();
        expect(listener).toHaveBeenCalledTimes(2);
    });

    it('returns copies that cannot mutate the stored entries', () => {
        const history = new NukeChangeHistoryImpl();
        history.record({ token: 'token-1', title: 'First', domain: 'example', planId: 'plan-1' });

        const entry = history.list()[0] as { title: string; planId?: string };
        entry.title = 'Changed';
        entry.planId = 'changed';

        expect(history.list()[0].title).toBe('First');
        expect(history.list()[0].planId).toBe('plan-1');
    });
});
