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
 * Shared active-session state consulted by the Jedi and language server
 * providers so only one provider owns hover/definition at a time.
 *
 * Kept free of Theia, Monaco and DOM imports so it is easy to test and can be
 * injected into the standalone language provider without creating a cycle.
 *
 * @module nuke-python/browser/intelligence
 */

import { injectable } from '@theia/core/shared/inversify';

export interface NukePythonLanguageServerActiveSession {
    sessionId: string;
    workspaceRoot: string;
}

/** Extract a filesystem path from a `file:` URI without Node path modules. */
export function filePathFromUriString(uriString: string | undefined): string | undefined {
    if (typeof uriString !== 'string' || !uriString.toLowerCase().startsWith('file:')) {
        return undefined;
    }
    try {
        const parsed = new URL(uriString);
        if (parsed.protocol !== 'file:' || (parsed.hostname.length > 0 && parsed.hostname.toLowerCase() !== 'localhost')) {
            return undefined;
        }
        let pathname = decodeURIComponent(parsed.pathname);
        if (/^\/[A-Za-z]:/.test(pathname)) {
            pathname = pathname.slice(1);
        }
        return pathname;
    } catch {
        return undefined;
    }
}

function normalizePathForCompare(value: string): string {
    const normalized = value.replace(/\\/g, '/').replace(/\/+$/, '');
    if (normalized.length === 0) {
        return '/';
    }
    if (/^[A-Za-z]:/.test(normalized)) {
        return normalized.toLowerCase();
    }
    return normalized;
}

/** True when `filePath` is inside `workspaceRoot` (or equal to it). */
export function isFilePathInsideWorkspaceRoot(filePath: string, workspaceRoot: string): boolean {
    const file = normalizePathForCompare(filePath);
    const root = normalizePathForCompare(workspaceRoot);
    if (root === '/') {
        return file.startsWith('/');
    }
    return file === root || file.startsWith(`${root}/`);
}

@injectable()
export class NukePythonLanguageServerState {
    private activeSession: NukePythonLanguageServerActiveSession | undefined;

    get isActive(): boolean {
        return Boolean(this.activeSession);
    }

    get sessionId(): string | undefined {
        return this.activeSession?.sessionId;
    }

    get workspaceRoot(): string | undefined {
        return this.activeSession?.workspaceRoot;
    }

    get active(): NukePythonLanguageServerActiveSession | undefined {
        return this.activeSession;
    }

    setActive(sessionId: string, workspaceRoot: string): void {
        this.activeSession = { sessionId, workspaceRoot };
    }

    clear(sessionId?: string): void {
        if (!this.activeSession) {
            return;
        }
        if (sessionId !== undefined && this.activeSession.sessionId !== sessionId) {
            return;
        }
        this.activeSession = undefined;
    }

    isActiveForModelUri(uriString: string | undefined): boolean {
        if (!this.activeSession || !uriString) {
            return false;
        }
        const filePath = filePathFromUriString(uriString);
        if (!filePath) {
            return false;
        }
        return isFilePathInsideWorkspaceRoot(filePath, this.activeSession.workspaceRoot);
    }
}
