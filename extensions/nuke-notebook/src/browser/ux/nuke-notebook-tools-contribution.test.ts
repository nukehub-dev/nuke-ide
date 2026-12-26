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
import type { NukeToolsItem } from 'nuke-core/lib/common/nuke-tools-protocol';
import { NOTEBOOK_COMMANDS } from '../../common/notebook-commands';
import { NOTEBOOK_COMMAND_LABELS, NOTEBOOK_RESERVED_RESULT_KEYS } from './notebook-command-labels';
import { NukeNotebookToolsContribution } from './nuke-notebook-tools-contribution';

describe('NukeNotebookToolsContribution', () => {
    it('registers notebook UX commands in the Nuke Notebook Nuke Tools section', () => {
        const items: NukeToolsItem[] = [];
        new NukeNotebookToolsContribution().registerTools({ registerItem: (item) => items.push(item) });
        expect(items.length).toBeGreaterThanOrEqual(4);
        expect(items.every((item) => item.category[0] === 'Nuke Notebook')).toBe(true);
        expect(items.every((item) => item.visible?.() === true)).toBe(true);
        const commandIds = items.map((item) => item.commandId);
        expect(commandIds).toContain(NOTEBOOK_COMMANDS.NEW_JUPYTER_NOTEBOOK);
        expect(commandIds).toContain(NOTEBOOK_COMMANDS.CHOOSE_ENVIRONMENT);
        expect(commandIds).toContain(NOTEBOOK_COMMANDS.SHOW_SESSIONS);
        expect(commandIds).toContain(NOTEBOOK_COMMANDS.INSTALL_SUPPORT);
        expect(commandIds).toContain(NOTEBOOK_COMMANDS.OPEN_IN_JUPYTERLAB);
        for (const item of items) {
            expect(item.label).toBe(NOTEBOOK_COMMAND_LABELS[keyForCommandId(item.commandId)!]);
        }
    });

    it('does not register results/output commands reserved for the results workflow', () => {
        const items: NukeToolsItem[] = [];
        new NukeNotebookToolsContribution().registerTools({ registerItem: (item) => items.push(item) });
        const reserved = new Set<string>(NOTEBOOK_RESERVED_RESULT_KEYS.map((key) => NOTEBOOK_COMMANDS[key]));
        expect(items.some((item) => reserved.has(item.commandId))).toBe(false);
    });
});

function keyForCommandId(commandId: string): keyof typeof NOTEBOOK_COMMANDS | undefined {
    return (Object.keys(NOTEBOOK_COMMANDS) as Array<keyof typeof NOTEBOOK_COMMANDS>).find((key) => NOTEBOOK_COMMANDS[key] === commandId);
}
