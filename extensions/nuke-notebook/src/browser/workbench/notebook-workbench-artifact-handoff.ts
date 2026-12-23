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

/**
 * Verified Visualizer handoff for Workbench notebook provenance inputs.
 *
 * A notebook's reviewed provenance contributes only a normalized relative
 * workspace path. Opening it is always an explicit user action: the artifact
 * resolves exclusively against the workspace root containing the open
 * notebook (so multi-root workspaces never fall back to an identically named
 * file in another root), is validated and fingerprinted by
 * NotebookArtifactService, issued a single-use authorization for the exact
 * Visualizer command, and opened through that service. Missing/changed/
 * symlinked files, unsupported destinations and absent Visualizer commands
 * fail closed with a bounded message; metadata alone opens nothing.
 */

import { URI } from '@theia/core/lib/common/uri';

export const NUKE_VISUALIZER_OPEN_VERIFIED_ARTIFACT_COMMAND_ID = 'nuke.viz.openVerifiedArtifact';

interface ArtifactRegistrationSuccess {
    readonly ok: true;
    readonly authorizationToken: string;
    readonly uri: string;
}
interface ArtifactOperationFailure {
    readonly ok: false;
    readonly message: string;
}

export interface VerifiedArtifactServiceLike {
    registerArtifactAction(input: {
        readonly uri: string;
        readonly commandId: string;
        readonly invokeArgs?: readonly unknown[];
    }): Promise<ArtifactRegistrationSuccess | ArtifactOperationFailure>;
    openArtifact(request: {
        readonly uri: string;
        readonly commandId: string;
        readonly invokeArgs?: readonly unknown[];
        readonly authorizationToken?: string;
    }): Promise<{ readonly ok: true; readonly message?: string } | ArtifactOperationFailure>;
}

interface WorkspaceRootLike {
    readonly resource?: { readonly scheme?: string; readonly path?: { toString?(): string } };
}

export interface WorkspaceRootsLike {
    tryGetRoots?(): readonly WorkspaceRootLike[];
    readonly roots?: Promise<readonly WorkspaceRootLike[]>;
}

export interface CommandLookupLike {
    getCommand?(id: string): unknown;
}

export interface OpenNotebookArtifactRequest {
    readonly path: string;
    /** URI of the open notebook; selects its owning workspace root. */
    readonly notebookUri?: string;
    readonly artifactService?: VerifiedArtifactServiceLike;
    readonly workspaceService?: WorkspaceRootsLike;
    readonly commandRegistry?: CommandLookupLike;
}

export interface OpenNotebookArtifactResult {
    readonly ok: boolean;
    readonly message: string;
}

function normalizeRootPath(path: string): string {
    const replaced = path.replace(/\\/g, '/');
    if (replaced === '/') {
        return '/';
    }
    return replaced.replace(/\/+$/g, '') || '/';
}

async function workspaceRootPaths(workspaceService: WorkspaceRootsLike | undefined): Promise<string[]> {
    if (!workspaceService) {
        return [];
    }
    let roots: readonly WorkspaceRootLike[] = [];
    try {
        roots = workspaceService.tryGetRoots?.() ?? [];
    } catch {
        roots = [];
    }
    if (roots.length === 0) {
        try {
            roots = (await workspaceService.roots) ?? [];
        } catch {
            roots = [];
        }
    }
    const paths: string[] = [];
    for (const root of roots) {
        const resource = root?.resource;
        if (!resource || (resource.scheme !== undefined && resource.scheme !== 'file')) {
            continue;
        }
        const rootPath = resource.path?.toString?.();
        if (typeof rootPath === 'string' && rootPath.length > 0) {
            paths.push(normalizeRootPath(rootPath));
        }
    }
    return paths;
}

function isSafeRelativePath(path: string): boolean {
    if (typeof path !== 'string') {
        return false;
    }
    const normalized = path.trim().replace(/\\/g, '/');
    if (!normalized || normalized.startsWith('/') || normalized.length > 512) {
        return false;
    }
    return !normalized.split('/').some((segment) => !segment || segment === '.' || segment === '..');
}

function notebookFilePath(notebookUri: string | undefined): string | undefined {
    if (typeof notebookUri !== 'string') {
        return undefined;
    }
    const raw = notebookUri.trim();
    if (!raw || raw.length > 4_096) {
        return undefined;
    }
    try {
        const uri = new URI(raw);
        if (uri.scheme !== 'file') {
            return undefined;
        }
        const path = uri.path.toString();
        if (!path || !path.startsWith('/')) {
            return undefined;
        }
        return normalizeRootPath(path);
    } catch {
        return undefined;
    }
}

function isPathWithinRoot(path: string, root: string): boolean {
    if (root === '/') {
        return path.startsWith('/');
    }
    return path === root || path.startsWith(`${root}/`);
}

/** Resolve the owning workspace root for a notebook path, preferring nested roots. */
function resolveNotebookRoot(notebookPath: string, roots: readonly string[]): string | undefined {
    const containing = roots.filter((root) => isPathWithinRoot(notebookPath, root));
    if (containing.length === 0) {
        return undefined;
    }
    return containing.reduce((best, candidate) => (candidate.length > best.length ? candidate : best));
}

/** Check whether this build can route verified workspace artifacts to Visualizer. */
export function canOpenNotebookArtifactInVisualizer(
    artifactService: VerifiedArtifactServiceLike | undefined,
    commandRegistry: CommandLookupLike | undefined
): boolean {
    if (!artifactService || typeof artifactService.registerArtifactAction !== 'function') {
        return false;
    }
    try {
        return !!commandRegistry?.getCommand?.(NUKE_VISUALIZER_OPEN_VERIFIED_ARTIFACT_COMMAND_ID);
    } catch {
        return false;
    }
}

/** Validate, authorize and open one provenance-declared workspace artifact in Visualizer. */
export async function openNotebookArtifactInVisualizer(input: OpenNotebookArtifactRequest): Promise<OpenNotebookArtifactResult> {
    if (!isSafeRelativePath(input.path)) {
        return { ok: false, message: 'This notebook input has no safe workspace-relative path to open.' };
    }
    if (!input.artifactService) {
        return { ok: false, message: 'Verified workspace artifact actions are unavailable in this build.' };
    }
    if (!canOpenNotebookArtifactInVisualizer(input.artifactService, input.commandRegistry)) {
        return { ok: false, message: 'Nuke Visualizer is not available in this build.' };
    }
    const roots = await workspaceRootPaths(input.workspaceService);
    if (roots.length === 0) {
        return { ok: false, message: 'No workspace folder is open for verified artifact actions.' };
    }
    const notebookPath = notebookFilePath(input.notebookUri);
    if (!notebookPath) {
        return { ok: false, message: 'Save this notebook in a workspace folder to open verified artifacts.' };
    }
    const root = resolveNotebookRoot(notebookPath, roots);
    if (!root) {
        return { ok: false, message: 'This notebook is not inside an open workspace folder.' };
    }
    const relativePath = input.path.trim().replace(/\\/g, '/');
    const filePath = root === '/' ? `/${relativePath}` : `${root}/${relativePath}`;
    let uri: URI;
    try {
        uri = URI.fromFilePath(filePath);
    } catch {
        return { ok: false, message: 'The workspace artifact path could not be resolved.' };
    }
    const uriString = uri.toString();
    let registered: ArtifactRegistrationSuccess | ArtifactOperationFailure;
    try {
        registered = await input.artifactService.registerArtifactAction({
            uri: uriString,
            commandId: NUKE_VISUALIZER_OPEN_VERIFIED_ARTIFACT_COMMAND_ID,
            invokeArgs: [uriString]
        });
    } catch {
        return { ok: false, message: 'The workspace artifact could not be verified.' };
    }
    if (!registered.ok) {
        return {
            ok: false,
            message: typeof registered.message === 'string' ? registered.message : 'The artifact could not be verified in this workspace.'
        };
    }
    try {
        const opened = await input.artifactService.openArtifact({
            uri: registered.uri,
            commandId: NUKE_VISUALIZER_OPEN_VERIFIED_ARTIFACT_COMMAND_ID,
            invokeArgs: [registered.uri],
            authorizationToken: registered.authorizationToken
        });
        if (opened.ok) {
            return { ok: true, message: opened.message || 'Opened the verified workspace artifact in Nuke Visualizer.' };
        }
        return {
            ok: false,
            message: typeof opened.message === 'string' ? opened.message : 'The artifact could not be opened in Nuke Visualizer.'
        };
    } catch {
        return { ok: false, message: 'The artifact could not be opened in Nuke Visualizer.' };
    }
}
