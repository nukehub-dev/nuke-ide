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

/**
 * Backend-owned authorization for experimental Python language server starts.
 *
 * The backend never trusts a frontend-supplied trust boolean or server path.
 * Both are derived from the authoritative user-scope preference provider
 * (which reads the IDE user settings file, ignoring workspace/folder values)
 * and revalidated before spawn and after initialize. NukeIDE ships with
 * `security.workspace.trust.enabled` disabled by default; when a user enables
 * workspace trust, the real workspace root must be inside a trusted folder.
 *
 * @module nuke-python/node
 */

import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import type { PythonToolError } from '../common/nuke-python-protocol';
import { makePythonError } from './python-process-utils';

export const PYTHON_BASEDPYRIGHT_SERVER_PATH_PREFERENCE = 'nuke.python.basedPyright.serverPath';
export const WORKSPACE_TRUST_ENABLED_PREFERENCE = 'security.workspace.trust.enabled';
export const WORKSPACE_TRUST_TRUSTED_FOLDERS_PREFERENCE = 'security.workspace.trust.trustedFolders';

export interface PythonLanguageServerUserPreferences {
    readonly ready?: Promise<void>;
    getPreferences(): Record<string, unknown>;
}

export type PythonLanguageServerAuthorization = { ok: true; serverPath?: string } | { ok: false; error: PythonToolError };

function denied(message: string): PythonLanguageServerAuthorization {
    return { ok: false, error: makePythonError('denied', message) };
}

function isSameOrInsidePath(root: string, target: string, platform: NodeJS.Platform): boolean {
    let normalizedRoot = path.resolve(root);
    let normalizedTarget = path.resolve(target);
    if (platform === 'win32') {
        normalizedRoot = normalizedRoot.toLowerCase();
        normalizedTarget = normalizedTarget.toLowerCase();
    }
    if (normalizedRoot === normalizedTarget) {
        return true;
    }
    const relative = path.relative(normalizedRoot, normalizedTarget);
    return relative.length > 0 && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function trustedFolderRealPath(raw: unknown): Promise<string | undefined> {
    if (typeof raw !== 'string' || raw.trim().length === 0) {
        return undefined;
    }
    const value = raw.trim();
    let candidatePath: string;
    if (/^file:/i.test(value)) {
        try {
            const parsed = new URL(value);
            if (parsed.protocol !== 'file:' || (parsed.hostname.length > 0 && parsed.hostname.toLowerCase() !== 'localhost')) {
                return undefined;
            }
            candidatePath = fileURLToPath(parsed);
        } catch {
            return undefined;
        }
    } else if (path.isAbsolute(value)) {
        candidatePath = value;
    } else {
        return undefined;
    }
    if (!path.isAbsolute(candidatePath)) {
        return undefined;
    }
    try {
        const real = await fs.promises.realpath(candidatePath);
        const stat = await fs.promises.stat(real);
        return stat.isDirectory() ? real : undefined;
    } catch {
        return undefined;
    }
}

async function isWorkspaceTrusted(
    settings: Record<string, unknown>,
    workspaceReal: string,
    platform: NodeJS.Platform,
    trustEnabledDefault: boolean
): Promise<boolean> {
    const rawEnabled = settings[WORKSPACE_TRUST_ENABLED_PREFERENCE];
    if (rawEnabled !== undefined && typeof rawEnabled !== 'boolean') {
        return false;
    }
    const trustEnabled = rawEnabled === undefined ? trustEnabledDefault : rawEnabled;
    if (!trustEnabled) {
        return true;
    }
    const rawFolders = settings[WORKSPACE_TRUST_TRUSTED_FOLDERS_PREFERENCE];
    if (!Array.isArray(rawFolders)) {
        return false;
    }
    for (const rawFolder of rawFolders) {
        const folderReal = await trustedFolderRealPath(rawFolder);
        if (folderReal && isSameOrInsidePath(folderReal, workspaceReal, platform)) {
            return true;
        }
    }
    return false;
}

/**
 * Resolve the backend-owned authorization for one workspace. Fails closed when
 * the preference provider is missing, unreadable or malformed.
 */
export async function authorizePythonLanguageServer(
    userPreferences: PythonLanguageServerUserPreferences | undefined,
    workspaceReal: string,
    options: { platform?: NodeJS.Platform; trustEnabledDefault?: boolean } = {}
): Promise<PythonLanguageServerAuthorization> {
    if (!userPreferences || typeof userPreferences.getPreferences !== 'function') {
        return denied('Python language server authorization is unavailable.');
    }
    try {
        if (userPreferences.ready) {
            await userPreferences.ready;
        }
    } catch {
        return denied('Python language server authorization is unavailable.');
    }
    let settings: Record<string, unknown>;
    try {
        const raw = userPreferences.getPreferences();
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            return denied('Python language server authorization is unavailable.');
        }
        settings = raw;
    } catch {
        return denied('Python language server authorization is unavailable.');
    }
    const trusted = await isWorkspaceTrusted(
        settings,
        workspaceReal,
        options.platform ?? process.platform,
        options.trustEnabledDefault ?? false
    );
    if (!trusted) {
        return denied('Python language server requires a trusted workspace.');
    }
    const rawServerPath = settings[PYTHON_BASEDPYRIGHT_SERVER_PATH_PREFERENCE];
    const serverPath = typeof rawServerPath === 'string' && rawServerPath.trim().length > 0 ? rawServerPath.trim() : undefined;
    return { ok: true, ...(serverPath ? { serverPath } : {}) };
}
