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

import { describe, expect, it, vi } from 'vitest';

vi.mock('./notebook-analysis-service', () => ({ NotebookAnalysisService: class NotebookAnalysisService {} }));

import { NOTEBOOK_COMMANDS } from '../../common/notebook-commands';
import { INSERT_ANALYSIS_COMMAND, NotebookAnalysisCommandContribution } from './notebook-analysis-commands';

describe('NotebookAnalysisCommandContribution', () => {
    it('registers the reserved insertAnalysis command and forwards optional args to the analysis service', async () => {
        const insertAnalysis = vi.fn(async () => ({ status: 'cancelled', message: 'cancelled' }));
        const contribution = new NotebookAnalysisCommandContribution();
        (contribution as unknown as { analysisService: unknown }).analysisService = { insertAnalysis };
        const registered = new Map<string, { command: { id: string; label?: string }; execute?: (...args: unknown[]) => unknown }>();
        contribution.registerCommands({
            registerCommand: (command: { id: string; label?: string }, handler?: { execute?: (...args: unknown[]) => unknown }) => {
                registered.set(command.id, { command, ...(handler ?? {}) });
                return { dispose: () => undefined };
            }
        } as any);
        expect([...registered.keys()]).toEqual([NOTEBOOK_COMMANDS.INSERT_ANALYSIS]);
        expect(registered.get(NOTEBOOK_COMMANDS.INSERT_ANALYSIS)?.command).toMatchObject({
            id: NOTEBOOK_COMMANDS.INSERT_ANALYSIS,
            label: 'Insert Analysis'
        });
        expect(INSERT_ANALYSIS_COMMAND.id).toBe('nuke.notebook.insertAnalysis');
        const args = {
            recipeId: 'openmc.summary',
            artifact: { uri: '/workspace/run/statepoint.h5', kind: 'openmc.statepoint' }
        };
        await registered.get(NOTEBOOK_COMMANDS.INSERT_ANALYSIS)?.execute?.(args);
        expect(insertAnalysis).toHaveBeenCalledWith(args);
    });
});
