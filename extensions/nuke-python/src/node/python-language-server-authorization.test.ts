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

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { afterEach, describe, expect, it } from 'vitest';
import {
    PYTHON_BASEDPYRIGHT_SERVER_PATH_PREFERENCE,
    WORKSPACE_TRUST_ENABLED_PREFERENCE,
    WORKSPACE_TRUST_TRUSTED_FOLDERS_PREFERENCE,
    authorizePythonLanguageServer
} from './python-language-server-authorization';

const tempDirs: string[] = [];

function makeWorkspace(): { root: string; workspace: string } {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-python-lsp-auth-')));
    tempDirs.push(root);
    const workspace = path.join(root, 'workspace');
    fs.mkdirSync(workspace, { recursive: true });
    return { root, workspace };
}

function preferences(settings: Record<string, unknown>, ready: Promise<void> = Promise.resolve()) {
    return {
        ready,
        getPreferences: () => settings
    };
}

afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

describe('python language server backend authorization', () => {
    it('fails closed when preferences are missing, unreadable or malformed', async () => {
        const { workspace } = makeWorkspace();
        expect((await authorizePythonLanguageServer(undefined, workspace)).ok).toBe(false);
        expect(
            (await authorizePythonLanguageServer({ ready: Promise.reject(new Error('unreadable')), getPreferences: () => ({}) }, workspace))
                .ok
        ).toBe(false);
        expect(
            (
                await authorizePythonLanguageServer(
                    {
                        ready: Promise.resolve(),
                        getPreferences: () => {
                            throw new Error('unavailable');
                        }
                    },
                    workspace
                )
            ).ok
        ).toBe(false);
        expect((await authorizePythonLanguageServer(preferences({ [WORKSPACE_TRUST_ENABLED_PREFERENCE]: 'true' }), workspace)).ok).toBe(
            false
        );
        expect(
            (
                await authorizePythonLanguageServer(
                    preferences({
                        [WORKSPACE_TRUST_ENABLED_PREFERENCE]: true,
                        [WORKSPACE_TRUST_TRUSTED_FOLDERS_PREFERENCE]: workspace
                    }),
                    workspace
                )
            ).ok
        ).toBe(false);
    });

    it('follows NukeIDE default-disabled trust and requires trusted folder containment when enabled', async () => {
        const { root, workspace } = makeWorkspace();
        expect((await authorizePythonLanguageServer(preferences({}), workspace)).ok).toBe(true);
        expect((await authorizePythonLanguageServer(preferences({ [WORKSPACE_TRUST_ENABLED_PREFERENCE]: false }), workspace)).ok).toBe(
            true
        );
        const enabledWithoutFolders = await authorizePythonLanguageServer(
            preferences({
                [WORKSPACE_TRUST_ENABLED_PREFERENCE]: true,
                [WORKSPACE_TRUST_TRUSTED_FOLDERS_PREFERENCE]: []
            }),
            workspace
        );
        expect(enabledWithoutFolders).toMatchObject({ ok: false, error: { code: 'denied' } });
        const trusted = await authorizePythonLanguageServer(
            preferences({
                [WORKSPACE_TRUST_ENABLED_PREFERENCE]: true,
                [WORKSPACE_TRUST_TRUSTED_FOLDERS_PREFERENCE]: [pathToFileURL(root).href]
            }),
            workspace
        );
        expect(trusted.ok).toBe(true);
        const sibling = path.join(root, 'sibling');
        fs.mkdirSync(sibling, { recursive: true });
        expect(
            (
                await authorizePythonLanguageServer(
                    preferences({
                        [WORKSPACE_TRUST_ENABLED_PREFERENCE]: true,
                        [WORKSPACE_TRUST_TRUSTED_FOLDERS_PREFERENCE]: [pathToFileURL(sibling).href]
                    }),
                    workspace
                )
            ).ok
        ).toBe(false);

        // Symlinked trusted/workspace roots compare by real path.
        const link = path.join(root, 'workspace-link');
        fs.symlinkSync(workspace, link, 'dir');
        expect(
            (
                await authorizePythonLanguageServer(
                    preferences({
                        [WORKSPACE_TRUST_ENABLED_PREFERENCE]: true,
                        [WORKSPACE_TRUST_TRUSTED_FOLDERS_PREFERENCE]: [pathToFileURL(link).href]
                    }),
                    workspace
                )
            ).ok
        ).toBe(true);
    });

    it('accepts only a trimmed backend user preference server path', async () => {
        const { workspace } = makeWorkspace();
        expect(
            await authorizePythonLanguageServer(
                preferences({ [PYTHON_BASEDPYRIGHT_SERVER_PATH_PREFERENCE]: '  /opt/basedpyright/server.js  ' }),
                workspace
            )
        ).toEqual({ ok: true, serverPath: '/opt/basedpyright/server.js' });
        expect(
            await authorizePythonLanguageServer(preferences({ [PYTHON_BASEDPYRIGHT_SERVER_PATH_PREFERENCE]: '   ' }), workspace)
        ).toEqual({ ok: true });
        expect(await authorizePythonLanguageServer(preferences({ [PYTHON_BASEDPYRIGHT_SERVER_PATH_PREFERENCE]: 42 }), workspace)).toEqual({
            ok: true
        });
    });
});
