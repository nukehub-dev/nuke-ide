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

vi.mock('../notebook-session-service', () => ({ NotebookSessionService: class NotebookSessionService {} }));
vi.mock('nuke-core/lib/browser/services', () => ({
    NukeEnvironmentDeletionRegistry: class NukeEnvironmentDeletionRegistry {}
}));

import type { NukeEnvironment } from 'nuke-core/lib/common/nuke-core-protocol';
import type { NotebookSessionSummary } from '../notebook-session-service';
import {
    NOTEBOOK_DELETION_PARTICIPANT_ID,
    NotebookEnvironmentDeletionParticipant,
    notebookSessionUsesEnvironment
} from './notebook-environment-deletion-participant';

const ENV: NukeEnvironment = {
    name: 'project',
    pythonPath: '/workspace/.venv/bin/python',
    envPath: '/workspace/.venv',
    type: 'venv'
};

function summary(overrides: Partial<NotebookSessionSummary>): NotebookSessionSummary {
    return {
        notebookUri: 'file:///workspace/a.ipynb',
        notebookName: 'a.ipynb',
        status: 'ready',
        session: { sessionId: 's1', generation: 1 },
        ...overrides
    };
}

describe('NotebookEnvironmentDeletionParticipant', () => {
    it('matches live notebook sessions by target display name or environment path', () => {
        expect(notebookSessionUsesEnvironment(summary({ targetDisplayName: 'project' }), ENV)).toBe(true);
        expect(
            notebookSessionUsesEnvironment(
                summary({ targetDisplayName: 'Other', interpreterDisplay: 'Other · Python 3.12 (/workspace/.venv/bin/python)' }),
                ENV
            )
        ).toBe(true);
        expect(notebookSessionUsesEnvironment(summary({ targetDisplayName: 'other', interpreterDisplay: 'other' }), ENV)).toBe(false);
    });

    it('reports affected notebook names and registers with Core deletion registry', async () => {
        const register = vi.fn(() => ({ dispose: vi.fn() }));
        const listSessions = vi.fn(() => [
            summary({ notebookName: 'analysis.ipynb', targetDisplayName: 'project' }),
            summary({ notebookUri: 'file:///workspace/b.ipynb', notebookName: 'b.ipynb', targetDisplayName: 'project' }),
            summary({ notebookName: 'other.ipynb', targetDisplayName: 'other' })
        ]);
        const participant = new NotebookEnvironmentDeletionParticipant();
        Object.assign(participant as unknown as Record<string, unknown>, {
            session: { listSessions },
            registry: { register }
        });
        (participant as unknown as { init: () => void }).init();
        expect(register).toHaveBeenCalledWith(participant);
        expect(await participant.getDeletionImpacts(ENV)).toEqual({
            participantId: NOTEBOOK_DELETION_PARTICIPANT_ID,
            summary: '2 active notebook sessions will lose this Python environment',
            detail: 'analysis.ipynb, b.ipynb'
        });
        expect(await participant.getDeletionImpacts({ ...ENV, name: 'unused' })).toBeUndefined();
        participant.dispose();
    });
});
