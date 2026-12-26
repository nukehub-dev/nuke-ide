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
// POSSIBILITY OF SUCH DAMAGE. SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { describe, expect, it, vi } from 'vitest';
import {
    NUKE_VISUALIZER_OPEN_VERIFIED_ARTIFACT_COMMAND_ID,
    canOpenNotebookArtifactInVisualizer,
    openNotebookArtifactInVisualizer
} from './notebook-workbench-artifact-handoff';

function workspace(roots = ['/workspace']) {
    return {
        tryGetRoots: () => roots.map((path) => ({ resource: { scheme: 'file', path: { toString: () => path } } }))
    };
}

function commands(available = true) {
    return { getCommand: (id: string) => (available && id === NUKE_VISUALIZER_OPEN_VERIFIED_ARTIFACT_COMMAND_ID ? { id } : undefined) };
}

describe('verified Workbench artifact handoff', () => {
    it('requires an artifact service and registered Visualizer command', () => {
        expect(canOpenNotebookArtifactInVisualizer(undefined, commands())).toBe(false);
        expect(canOpenNotebookArtifactInVisualizer({ registerArtifactAction: vi.fn(), openArtifact: vi.fn() }, commands(false))).toBe(
            false
        );
        expect(canOpenNotebookArtifactInVisualizer({ registerArtifactAction: vi.fn(), openArtifact: vi.fn() }, commands())).toBe(true);
    });

    it('registers the exact command and opens with the single-use token', async () => {
        const registerArtifactAction = vi.fn(async () => ({
            ok: true as const,
            authorizationToken: 'token-1',
            uri: 'file:///workspace/run/statepoint.h5'
        }));
        const openArtifact = vi.fn(async () => ({
            ok: true as const,
            message: 'Opened the verified workspace artifact in the OpenMC viewer.'
        }));
        const result = await openNotebookArtifactInVisualizer({
            path: 'run/statepoint.h5',
            notebookUri: 'file:///workspace/study.ipynb',
            artifactService: { registerArtifactAction, openArtifact },
            workspaceService: workspace(),
            commandRegistry: commands()
        });
        expect(result).toEqual({ ok: true, message: 'Opened the verified workspace artifact in the OpenMC viewer.' });
        expect(registerArtifactAction).toHaveBeenCalledWith({
            uri: 'file:///workspace/run/statepoint.h5',
            commandId: NUKE_VISUALIZER_OPEN_VERIFIED_ARTIFACT_COMMAND_ID,
            invokeArgs: ['file:///workspace/run/statepoint.h5']
        });
        expect(openArtifact).toHaveBeenCalledWith({
            uri: 'file:///workspace/run/statepoint.h5',
            commandId: NUKE_VISUALIZER_OPEN_VERIFIED_ARTIFACT_COMMAND_ID,
            invokeArgs: ['file:///workspace/run/statepoint.h5'],
            authorizationToken: 'token-1'
        });
    });

    it('resolves artifacts only under the workspace root containing the notebook', async () => {
        const registerArtifactAction = vi.fn(async (input: { uri: string }) => ({
            ok: true as const,
            authorizationToken: 'token-b',
            uri: input.uri
        }));
        const openArtifact = vi.fn(async () => ({ ok: true as const, message: 'Opened workspace B artifact.' }));
        const result = await openNotebookArtifactInVisualizer({
            path: 'run/statepoint.h5',
            notebookUri: 'file:///workspace-b/study.ipynb',
            artifactService: { registerArtifactAction, openArtifact },
            workspaceService: workspace(['/workspace-a', '/workspace-b']),
            commandRegistry: commands()
        });
        expect(result).toEqual({ ok: true, message: 'Opened workspace B artifact.' });
        expect(registerArtifactAction).toHaveBeenCalledTimes(1);
        expect(registerArtifactAction).toHaveBeenCalledWith({
            uri: 'file:///workspace-b/run/statepoint.h5',
            commandId: NUKE_VISUALIZER_OPEN_VERIFIED_ARTIFACT_COMMAND_ID,
            invokeArgs: ['file:///workspace-b/run/statepoint.h5']
        });
        expect(openArtifact).toHaveBeenCalledWith({
            uri: 'file:///workspace-b/run/statepoint.h5',
            commandId: NUKE_VISUALIZER_OPEN_VERIFIED_ARTIFACT_COMMAND_ID,
            invokeArgs: ['file:///workspace-b/run/statepoint.h5'],
            authorizationToken: 'token-b'
        });
    });

    it('does not fall back to an identically named artifact in another workspace root', async () => {
        const registerArtifactAction = vi.fn(async (input: { uri: string }) => {
            if (input.uri === 'file:///workspace-a/run/statepoint.h5') {
                return { ok: false as const, message: 'The artifact does not exist in the workspace.' };
            }
            return { ok: true as const, authorizationToken: 'token-b', uri: input.uri };
        });
        const openArtifact = vi.fn(async () => ({ ok: true as const, message: 'Should not open.' }));
        const result = await openNotebookArtifactInVisualizer({
            path: 'run/statepoint.h5',
            notebookUri: 'file:///workspace-a/study.ipynb',
            artifactService: { registerArtifactAction, openArtifact },
            workspaceService: workspace(['/workspace-a', '/workspace-b']),
            commandRegistry: commands()
        });
        expect(result).toEqual({ ok: false, message: 'The artifact does not exist in the workspace.' });
        expect(registerArtifactAction).toHaveBeenCalledTimes(1);
        expect(registerArtifactAction).toHaveBeenCalledWith(expect.objectContaining({ uri: 'file:///workspace-a/run/statepoint.h5' }));
        expect(openArtifact).not.toHaveBeenCalled();
    });

    it('prefers a nested workspace root and fails closed when the notebook has no workspace location', async () => {
        const registerArtifactAction = vi.fn(async (input: { uri: string }) => ({
            ok: true as const,
            authorizationToken: 'token-nested',
            uri: input.uri
        }));
        const openArtifact = vi.fn(async () => ({ ok: true as const }));
        const nested = await openNotebookArtifactInVisualizer({
            path: 'results/run.h5',
            notebookUri: 'file:///workspace/project/study.ipynb',
            artifactService: { registerArtifactAction, openArtifact },
            workspaceService: workspace(['/workspace', '/workspace/project']),
            commandRegistry: commands()
        });
        expect(nested.ok).toBe(true);
        expect(registerArtifactAction).toHaveBeenCalledWith(expect.objectContaining({ uri: 'file:///workspace/project/results/run.h5' }));

        registerArtifactAction.mockClear();
        openArtifact.mockClear();
        const unsaved = await openNotebookArtifactInVisualizer({
            path: 'results/run.h5',
            notebookUri: 'untitled:Untitled-1.ipynb',
            artifactService: { registerArtifactAction, openArtifact },
            workspaceService: workspace(['/workspace']),
            commandRegistry: commands()
        });
        expect(unsaved).toMatchObject({ ok: false, message: expect.stringContaining('Save this notebook') });
        expect(registerArtifactAction).not.toHaveBeenCalled();
        expect(openArtifact).not.toHaveBeenCalled();

        const outside = await openNotebookArtifactInVisualizer({
            path: 'results/run.h5',
            notebookUri: 'file:///elsewhere/study.ipynb',
            artifactService: { registerArtifactAction, openArtifact },
            workspaceService: workspace(['/workspace']),
            commandRegistry: commands()
        });
        expect(outside).toMatchObject({ ok: false, message: expect.stringContaining('not inside an open workspace') });
        expect(registerArtifactAction).not.toHaveBeenCalled();
        expect(openArtifact).not.toHaveBeenCalled();
    });

    it('fails closed on unsafe paths, missing workspace, absent command and validation/opening errors', async () => {
        const base = {
            notebookUri: 'file:///workspace/study.ipynb',
            artifactService: { registerArtifactAction: vi.fn(), openArtifact: vi.fn() },
            workspaceService: workspace(),
            commandRegistry: commands()
        };
        await expect(openNotebookArtifactInVisualizer({ ...base, path: '../escape.h5' })).resolves.toMatchObject({
            ok: false,
            message: expect.stringContaining('safe workspace-relative path')
        });
        await expect(openNotebookArtifactInVisualizer({ ...base, path: '/abs.h5' })).resolves.toMatchObject({ ok: false });
        await expect(
            openNotebookArtifactInVisualizer({ ...base, path: 'run/statepoint.h5', workspaceService: undefined })
        ).resolves.toMatchObject({ ok: false, message: expect.stringContaining('No workspace folder') });
        await expect(
            openNotebookArtifactInVisualizer({ ...base, path: 'run/statepoint.h5', commandRegistry: commands(false) })
        ).resolves.toMatchObject({ ok: false, message: expect.stringContaining('Nuke Visualizer is not available') });
        const missing = {
            ...base,
            artifactService: {
                registerArtifactAction: vi.fn(async () => ({
                    ok: false as const,
                    message: 'The artifact does not exist in the workspace.'
                })),
                openArtifact: vi.fn()
            }
        };
        await expect(openNotebookArtifactInVisualizer({ ...missing, path: 'run/statepoint.h5' })).resolves.toEqual({
            ok: false,
            message: 'The artifact does not exist in the workspace.'
        });
        const stale = {
            ...base,
            artifactService: {
                registerArtifactAction: vi.fn(async () => ({
                    ok: true as const,
                    authorizationToken: 'token-1',
                    uri: 'file:///workspace/run/statepoint.h5'
                })),
                openArtifact: vi.fn(async () => ({
                    ok: false as const,
                    message: 'The artifact changed after preview approval. Preview the action again.'
                }))
            }
        };
        await expect(openNotebookArtifactInVisualizer({ ...stale, path: 'run/statepoint.h5' })).resolves.toMatchObject({
            ok: false,
            message: expect.stringContaining('changed')
        });
    });
});
