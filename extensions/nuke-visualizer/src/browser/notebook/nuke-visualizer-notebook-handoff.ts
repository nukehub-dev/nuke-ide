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
 * Verified notebook artifact-open handoff for Nuke Visualizer.
 *
 * `nuke.viz.openVerifiedArtifact` is executed by NotebookArtifactService only
 * after the artifact's workspace containment, fingerprint and single-use
 * preview authorization have been verified. The command still validates the
 * argument shape, workspace containment, file existence, and extension itself,
 * and routes the file only through existing visualizer/openmc openers or
 * output-viewer contributions. It never executes arbitrary commands, shell
 * commands, or files.
 *
 * @module nuke-visualizer/browser/notebook
 */

import { inject, injectable, optional } from '@theia/core/shared/inversify';
import { Command, CommandContribution, CommandRegistry, MessageService } from '@theia/core/lib/common';
import { URI } from '@theia/core/lib/common/uri';
import { OpenerService } from '@theia/core/lib/browser/opener-service';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import { OpenMCContribution } from '../plugins/openmc/openmc-contribution';
import { OutputViewerRegistry } from '../output-viewer/output-viewer-registry';

/** Command id executed by NotebookArtifactService for verified artifact opens. */
export const NUKE_VIZ_OPEN_VERIFIED_ARTIFACT_COMMAND_ID = 'nuke.viz.openVerifiedArtifact';

/** Command definition registered in the Visualizer command registry. */
export const OpenVerifiedVisualizerArtifactCommand: Command = {
    id: NUKE_VIZ_OPEN_VERIFIED_ARTIFACT_COMMAND_ID,
    label: 'Open Verified Visualizer Artifact',
    category: 'Visualizer'
};

/** Generic visualizer-supported file extensions routed through OpenerService. */
const GENERIC_VISUALIZER_EXTENSIONS = new Set([
    'h5m',
    'vtk',
    'vtu',
    'vtp',
    'vts',
    'vtr',
    'vti',
    'pvtu',
    'pvtp',
    'msh',
    'stl',
    'ply',
    'obj',
    'step',
    'stp',
    'brep',
    'xdmf',
    'xmf',
    'vtkhdf'
]);

/** OpenMC XML input filenames that have dedicated viewers. */
const OPENMC_XML_FILENAMES = new Set(['geometry.xml', 'materials.xml']);

interface StatLike {
    readonly isFile?: boolean;
    readonly isDirectory?: boolean;
    readonly isSymbolicLink?: boolean;
    readonly resource?: { readonly path?: { toString(): string } };
}

export interface VerifiedArtifactOpenResult {
    readonly ok: boolean;
    readonly status: 'opened' | 'invalid' | 'unsupported' | 'error';
    readonly uri?: string;
    readonly relativePath?: string;
    readonly route?: 'output-viewer' | 'openmc' | 'opener';
    readonly message: string;
}

type ParsedVerifiedArtifact =
    { readonly ok: true; readonly uri: URI; readonly kind?: string } | { readonly ok: false; readonly message: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizePathString(path: string): string {
    const replaced = path.replace(/\\/g, '/');
    const parts: string[] = [];
    for (const segment of replaced.split('/')) {
        if (!segment || segment === '.') {
            continue;
        }
        if (segment === '..') {
            parts.pop();
        } else {
            parts.push(segment);
        }
    }
    return `/${parts.join('/')}`;
}

function isPathContained(target: string, root: string): boolean {
    const normalizedTarget = normalizePathString(target);
    const normalizedRoot = normalizePathString(root);
    if (normalizedRoot === '/') {
        return normalizedTarget.startsWith('/');
    }
    return normalizedTarget === normalizedRoot || normalizedTarget.startsWith(`${normalizedRoot}/`);
}

function hasTraversalSegment(raw: string): boolean {
    return raw
        .replace(/\\/g, '/')
        .split('/')
        .some((segment) => segment === '..' || segment === '.');
}

/**
 * Accept either a file URI/path string or `{ uri, kind? }` from
 * NotebookArtifactService. `kind` is informational only and never selects a
 * command route.
 */
export function parseVerifiedArtifactInput(input: unknown): ParsedVerifiedArtifact {
    let rawUri: unknown;
    let kind: string | undefined;
    if (typeof input === 'string') {
        rawUri = input;
    } else if (isPlainObject(input)) {
        rawUri = input.uri;
        if (typeof input.kind === 'string' && input.kind.trim().length > 0) {
            kind = input.kind.trim().slice(0, 200);
        }
    } else {
        return { ok: false, message: 'A verified workspace artifact URI is required.' };
    }
    if (typeof rawUri !== 'string') {
        return { ok: false, message: 'A verified workspace artifact URI is required.' };
    }
    const raw = rawUri.trim();
    if (!raw || raw.length > 4_096 || /[\u0000-\u001f\u007f]/.test(raw)) {
        return { ok: false, message: 'The verified artifact URI is invalid.' };
    }
    let uri: URI;
    try {
        const schemeMatch = /^[A-Za-z][A-Za-z0-9+.-]*:/.exec(raw);
        if (schemeMatch) {
            uri = new URI(raw);
            if (uri.scheme !== 'file') {
                return { ok: false, message: 'Verified visualizer opens accept file workspace artifacts only.' };
            }
        } else {
            if (!raw.startsWith('/') || raw.startsWith('//')) {
                return { ok: false, message: 'Artifact paths must be absolute workspace files.' };
            }
            uri = URI.fromFilePath(raw);
        }
    } catch {
        return { ok: false, message: 'The verified artifact URI is malformed.' };
    }
    if (uri.query || uri.fragment) {
        return { ok: false, message: 'Verified artifact URIs must not carry query or fragment components.' };
    }
    const decodedPath = uri.path.toString();
    if (!decodedPath || !decodedPath.startsWith('/') || hasTraversalSegment(raw) || hasTraversalSegment(decodedPath)) {
        return { ok: false, message: 'Verified artifact paths must be normalized absolute workspace paths.' };
    }
    const canonical = uri.normalizePath();
    return { ok: true, uri: canonical, ...(kind ? { kind } : {}) };
}

/** Verified artifact-open command contribution. */
@injectable()
export class NukeVisualizerNotebookCommandContribution implements CommandContribution {
    constructor(
        @inject(MessageService) protected readonly messageService: MessageService,
        @inject(FileService) protected readonly fileService: FileService,
        @inject(WorkspaceService) protected readonly workspaceService: WorkspaceService,
        @inject(OpenerService) protected readonly openerService: OpenerService,
        @inject(OpenMCContribution) @optional() protected readonly openmcContribution?: OpenMCContribution,
        @inject(OutputViewerRegistry) @optional() protected readonly outputViewerRegistry?: OutputViewerRegistry
    ) {}

    registerCommands(commands: CommandRegistry): void {
        commands.registerCommand(OpenVerifiedVisualizerArtifactCommand, {
            execute: (input?: unknown) => this.openVerifiedArtifact(input),
            isVisible: () => false
        });
    }

    /**
     * Validate and route one verified artifact through an existing visualizer
     * opener. Returns a bounded result; never runs arbitrary commands.
     */
    async openVerifiedArtifact(input?: unknown): Promise<VerifiedArtifactOpenResult> {
        const parsed = parseVerifiedArtifactInput(input);
        if (!parsed.ok) {
            return this.failure('invalid', parsed.message);
        }
        const uri = parsed.uri;
        const path = normalizePathString(uri.path.toString());
        const roots = this.workspaceRoots();
        if (roots.length === 0) {
            return this.failure('invalid', 'No workspace folder is open for verified visualizer artifacts.');
        }
        if (!roots.some((root) => isPathContained(path, root))) {
            return this.failure('invalid', 'The artifact is outside the open workspace.');
        }
        let stat: StatLike;
        try {
            stat = (await this.fileService.resolve(uri, { resolveMetadata: true })) as unknown as StatLike;
        } catch {
            return this.failure('invalid', 'The verified artifact does not exist in the workspace.');
        }
        if (!stat || typeof stat !== 'object') {
            return this.failure('invalid', 'The verified artifact could not be resolved.');
        }
        if (stat.isSymbolicLink === true) {
            return this.failure('invalid', 'Symbolic links are not accepted as verified visualizer artifacts.');
        }
        if (stat.isDirectory === true || stat.isFile !== true) {
            return this.failure('invalid', 'The verified artifact must be a regular file.');
        }
        const resolvedPath = stat.resource?.path?.toString?.();
        if (resolvedPath && normalizePathString(resolvedPath) !== path) {
            return this.failure('invalid', 'The verified artifact resolves to a different path than requested.');
        }
        const baseName = uri.path.base.toLowerCase();
        const ext = uri.path.ext.toLowerCase().replace(/^\./, '');
        const relativePath = this.relativePath(path, roots);
        try {
            const viewer = this.outputViewerRegistry?.getHandlerFor(uri);
            if (viewer) {
                if (viewer.canHandle(uri) <= 0) {
                    return this.failure('unsupported', 'No output viewer accepts this artifact.');
                }
                await viewer.open(uri);
                return {
                    ok: true,
                    status: 'opened',
                    uri: uri.toString(),
                    relativePath,
                    route: 'output-viewer',
                    message: 'Opened the verified workspace artifact in its supported output viewer.'
                };
            }
            if (OPENMC_XML_FILENAMES.has(baseName) || ext === 'h5' || ext === 'hdf5') {
                if (!this.openmcContribution) {
                    return this.failure('unsupported', 'The OpenMC visualizer contribution is unavailable for this artifact.');
                }
                if (this.openmcContribution.canHandle(uri) <= 0) {
                    return this.failure('unsupported', 'Unsupported HDF5/OpenMC artifact for verified visualizer open.');
                }
                await this.openmcContribution.open(uri);
                return {
                    ok: true,
                    status: 'opened',
                    uri: uri.toString(),
                    relativePath,
                    route: 'openmc',
                    message: 'Opened the verified workspace artifact in the OpenMC viewer.'
                };
            }
            if (GENERIC_VISUALIZER_EXTENSIONS.has(ext)) {
                const opener = await this.openerService.getOpener(uri);
                await opener.open(uri);
                return {
                    ok: true,
                    status: 'opened',
                    uri: uri.toString(),
                    relativePath,
                    route: 'opener',
                    message: 'Opened the verified workspace artifact through the registered visualizer opener.'
                };
            }
            return this.failure('unsupported', 'Unsupported artifact extension for verified visualizer open.');
        } catch {
            return this.failure('error', 'The verified workspace artifact could not be opened.');
        }
    }

    protected workspaceRoots(): string[] {
        try {
            const roots = typeof this.workspaceService?.tryGetRoots === 'function' ? this.workspaceService.tryGetRoots() : [];
            return roots
                .map((root) => root?.resource?.path?.toString?.() ?? '')
                .filter((root) => root.length > 0)
                .map(normalizePathString);
        } catch {
            return [];
        }
    }

    protected relativePath(path: string, roots: readonly string[]): string {
        const root = roots.filter((candidate) => isPathContained(path, candidate)).sort((left, right) => right.length - left.length)[0];
        if (!root) {
            return path.split('/').pop() ?? path;
        }
        return root === '/' ? path.replace(/^\/+/, '') : path.slice(root.length).replace(/^\/+/, '');
    }

    protected async failure(status: 'invalid' | 'unsupported' | 'error', message: string): Promise<VerifiedArtifactOpenResult> {
        const bounded = message.length > 240 ? `${message.slice(0, 237)}...` : message;
        try {
            await this.messageService.warn(bounded);
        } catch {
            // The bounded failure result is still returned when notifications are unavailable.
        }
        return { ok: false, status, message: bounded };
    }
}
