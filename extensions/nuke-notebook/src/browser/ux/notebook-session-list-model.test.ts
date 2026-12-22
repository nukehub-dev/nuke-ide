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
import type { SessionSummaryLike } from './notebook-session-list-model';
import { buildSessionActionItems, buildSessionListModel, formatElapsedDuration, formatSessionState } from './notebook-session-list-model';

const NOW = 1_700_000_000_000;

function summary(overrides: Partial<SessionSummaryLike> & { notebookUri: string }): SessionSummaryLike {
    return {
        notebookName: overrides.notebookUri.split('/').pop() || 'notebook.ipynb',
        status: 'ready',
        startedAt: NOW - 5_000,
        interpreterDisplay: 'nuke · Python 3.13.1 (/opt/envs/nuke/bin/python)',
        ...overrides
    };
}

describe('notebook-session-list-model', () => {
    it('formats elapsed running time compactly', () => {
        expect(formatElapsedDuration(undefined)).toBe('—');
        expect(formatElapsedDuration(-1)).toBe('—');
        expect(formatElapsedDuration(Number.NaN)).toBe('—');
        expect(formatElapsedDuration(0)).toBe('0s');
        expect(formatElapsedDuration(999)).toBe('0s');
        expect(formatElapsedDuration(5_000)).toBe('5s');
        expect(formatElapsedDuration(59_999)).toBe('59s');
        expect(formatElapsedDuration(60_000)).toBe('1m');
        expect(formatElapsedDuration(65_000)).toBe('1m 5s');
        expect(formatElapsedDuration(3_600_000)).toBe('1h');
        expect(formatElapsedDuration(3_750_000)).toBe('1h 2m');
    });

    it('formats session state labels', () => {
        expect(formatSessionState('starting')).toBe('Starting');
        expect(formatSessionState('ready')).toBe('Ready');
        expect(formatSessionState('busy')).toBe('Running');
        expect(formatSessionState('interrupting')).toBe('Interrupting');
        expect(formatSessionState('restarting')).toBe('Restarting');
        expect(formatSessionState('shuttingDown')).toBe('Shutting down');
        expect(formatSessionState('stopped')).toBe('Stopped');
        expect(formatSessionState('failed')).toBe('Failed');
    });

    it('builds caller-scoped rows with elapsed time, state, interpreter and focus/shutdown actions', () => {
        const sessions: SessionSummaryLike[] = [
            summary({
                notebookUri: 'file:///workspace/demo.ipynb',
                status: 'busy',
                startedAt: NOW - 65_000,
                interpreterDisplay: 'nuke · Python 3.13.1 (/opt/envs/nuke/bin/python)'
            })
        ];
        const snapshot = JSON.parse(JSON.stringify(sessions));
        const entries = buildSessionListModel({ sessions, now: NOW, workspaceRoots: ['file:///workspace'] });

        expect(entries).toHaveLength(1);
        const entry = entries[0];
        expect(entry.label).toBe('demo.ipynb');
        expect(entry.notebookUri).toBe('file:///workspace/demo.ipynb');
        expect(entry.interpreterDisplay).toBe('nuke · Python 3.13.1 (/opt/envs/nuke/bin/python)');
        expect(entry.state).toBe('busy');
        expect(entry.stateText).toBe('Running');
        expect(entry.elapsedMs).toBe(65_000);
        expect(entry.elapsedText).toBe('1m 5s');
        expect(entry.description).toBe('Running · 1m 5s');
        expect(entry.pathLabel).toBeUndefined();
        expect(entry.canFocus).toBe(true);
        expect(entry.canShutdown).toBe(true);

        const actions = buildSessionActionItems(entry);
        expect(actions.map((action) => action.label)).toEqual(['Focus', 'Shutdown']);
        expect(actions.map((action) => action.value)).toEqual(['focus', 'shutdown']);

        expect(sessions).toEqual(snapshot);
        expect(entries).toHaveLength(sessions.length);
    });

    it('disambiguates duplicate basenames with workspace-relative or full paths', () => {
        const sessions: SessionSummaryLike[] = [
            summary({ notebookUri: 'file:///workspace/analysis/notes.ipynb', notebookName: 'notes.ipynb' }),
            summary({ notebookUri: 'file:///workspace/other/notes.ipynb', notebookName: 'notes.ipynb' }),
            summary({ notebookUri: 'file:///workspace/unique.ipynb', notebookName: 'unique.ipynb' }),
            summary({
                notebookUri: 'file:///elsewhere/notes.ipynb',
                notebookName: 'notes.ipynb',
                status: 'shuttingDown',
                startedAt: NOW - 30_000
            })
        ];
        const entries = buildSessionListModel({
            sessions,
            now: NOW,
            workspaceRoots: ['file:///workspace']
        });
        const workspaceNotes = entries.find((entry) => entry.notebookUri.endsWith('/analysis/notes.ipynb'))!;
        const otherNotes = entries.find((entry) => entry.notebookUri.endsWith('/other/notes.ipynb'))!;
        const unique = entries.find((entry) => entry.notebookUri.endsWith('/unique.ipynb'))!;
        const outside = entries.find((entry) => entry.notebookUri.startsWith('file:///elsewhere'))!;

        expect(workspaceNotes.pathLabel).toBe('analysis/notes.ipynb');
        expect(workspaceNotes.description).toContain('analysis/notes.ipynb');
        expect(otherNotes.pathLabel).toBe('other/notes.ipynb');
        expect(unique.pathLabel).toBeUndefined();
        expect(unique.description).not.toContain('unique.ipynb');
        expect(outside.pathLabel).toBe('/elsewhere/notes.ipynb');
        expect(outside.canShutdown).toBe(false);
        expect(outside.canFocus).toBe(true);
        expect(outside.description).toContain('Shutting down · 30s · /elsewhere/notes.ipynb');
    });

    it('falls back for missing interpreter and start time and handles non-file URIs', () => {
        const entries = buildSessionListModel({
            sessions: [
                {
                    notebookUri: 'untitled:Untitled-1',
                    notebookName: 'Untitled-1',
                    status: 'failed'
                }
            ],
            now: NOW
        });
        expect(entries[0].interpreterDisplay).toBe('Python environment');
        expect(entries[0].elapsedText).toBe('—');
        expect(entries[0].canFocus).toBe(false);
        expect(entries[0].canShutdown).toBe(false);
    });
});
