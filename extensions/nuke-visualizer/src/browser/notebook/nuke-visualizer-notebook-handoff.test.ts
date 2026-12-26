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
//    and/or other materials distributed with the distribution.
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

vi.mock('@theia/core/lib/common', () => ({ MessageService: class MessageService {}, CommandRegistry: class CommandRegistry {} }));
vi.mock('@theia/core/lib/browser/opener-service', () => ({ OpenerService: class OpenerService {} }));
vi.mock('@theia/filesystem/lib/browser/file-service', () => ({ FileService: class FileService {} }));
vi.mock('@theia/workspace/lib/browser', () => ({ WorkspaceService: class WorkspaceService {} }));
vi.mock('../plugins/openmc/openmc-contribution', () => ({ OpenMCContribution: class OpenMCContribution {} }));
vi.mock('../output-viewer/output-viewer-registry', () => ({ OutputViewerRegistry: class OutputViewerRegistry {} }));

import { URI } from '@theia/core/lib/common/uri';
import {
    NUKE_VIZ_OPEN_VERIFIED_ARTIFACT_COMMAND_ID,
    NukeVisualizerNotebookCommandContribution,
    OpenVerifiedVisualizerArtifactCommand,
    parseVerifiedArtifactInput
} from './nuke-visualizer-notebook-handoff';

interface FakeStat {
    isFile: boolean;
    isDirectory: boolean;
    isSymbolicLink?: boolean;
    resource?: { path: { toString(): string } };
}

function createHarness(
    options: {
        files?: Record<string, FakeStat>;
        roots?: string[];
        outputViewer?: { canHandle: ReturnType<typeof vi.fn>; open: ReturnType<typeof vi.fn> };
        openmcCanHandle?: number;
    } = {}
) {
    const files: Record<string, FakeStat> = options.files ?? {
        '/workspace/statepoint.100.h5': { isFile: true, isDirectory: false },
        '/workspace/geometry.h5m': { isFile: true, isDirectory: false },
        '/workspace/field.vtk': { isFile: true, isDirectory: false },
        '/workspace/data.h5': { isFile: true, isDirectory: false },
        '/workspace/tracks.h5': { isFile: true, isDirectory: false },
        '/workspace/notes.txt': { isFile: true, isDirectory: false },
        '/workspace/symlink.h5': { isFile: true, isDirectory: false, isSymbolicLink: true },
        '/workspace/folder': { isFile: false, isDirectory: true },
        '/workspace/redirected.h5': { isFile: true, isDirectory: false, resource: { path: { toString: () => '/workspace/other.h5' } } }
    };
    const messageService = { warn: vi.fn(async () => undefined), info: vi.fn(async () => undefined) };
    const fileService = {
        resolve: vi.fn(async (uri: URI) => {
            const path = uri.path.toString();
            const file = files[path];
            if (!file) {
                throw new Error('missing');
            }
            return file;
        })
    };
    const workspaceService = {
        tryGetRoots: () => (options.roots ?? ['/workspace']).map((root) => ({ resource: URI.fromFilePath(root) }))
    };
    const openedByOpener = vi.fn(async (_uri: URI) => undefined);
    const opener = { open: openedByOpener };
    const openerService = { getOpener: vi.fn(async (_uri: URI) => opener) };
    const openmcOpen = vi.fn(async (_uri: URI) => undefined);
    const openmcContribution = {
        canHandle: vi.fn((uri: URI) => {
            if (options.openmcCanHandle !== undefined) {
                return options.openmcCanHandle;
            }
            return uri.path.base.startsWith('statepoint') && uri.path.ext === '.h5' ? 200 : 0;
        }),
        open: openmcOpen
    };
    const outputViewerRegistry = {
        getHandlerFor: vi.fn(() => options.outputViewer)
    };
    const contribution = new NukeVisualizerNotebookCommandContribution(
        messageService as never,
        fileService as never,
        workspaceService as never,
        openerService as never,
        openmcContribution as never,
        outputViewerRegistry as never
    );
    return {
        contribution,
        messageService,
        fileService,
        workspaceService,
        openerService,
        openedByOpener,
        openmcContribution,
        openmcOpen,
        outputViewerRegistry
    };
}

describe('Visualizer notebook verified artifact handoff', () => {
    it('accepts a file URI string or { uri, kind } payload and rejects malformed input', () => {
        const fromString = parseVerifiedArtifactInput('file:///workspace/statepoint.100.h5');
        expect(fromString.ok).toBe(true);
        if (fromString.ok) {
            expect(fromString.uri.path.toString()).toBe('/workspace/statepoint.100.h5');
            expect(fromString.kind).toBeUndefined();
        }
        const fromObject = parseVerifiedArtifactInput({ uri: '/workspace/statepoint.100.h5', kind: 'openmc.statepoint' });
        expect(fromObject.ok).toBe(true);
        if (fromObject.ok) {
            expect(fromObject.kind).toBe('openmc.statepoint');
        }
        expect(parseVerifiedArtifactInput(undefined).ok).toBe(false);
        expect(parseVerifiedArtifactInput({}).ok).toBe(false);
        expect(parseVerifiedArtifactInput('relative/path.h5').ok).toBe(false);
        expect(parseVerifiedArtifactInput('https://example.test/statepoint.h5').ok).toBe(false);
        expect(parseVerifiedArtifactInput('file:///workspace/../secret.h5').ok).toBe(false);
        expect(parseVerifiedArtifactInput('file:///workspace/statepoint.h5?x=1').ok).toBe(false);
        expect(parseVerifiedArtifactInput('file:///workspace/statepoint.h5#frag').ok).toBe(false);
        expect(parseVerifiedArtifactInput('file:///workspace/statepoint.h5\u0000').ok).toBe(false);
    });

    it('routes statepoints through the existing OpenMC viewer contribution', async () => {
        const harness = createHarness();
        const uri = URI.fromFilePath('/workspace/statepoint.100.h5');
        const result = await harness.contribution.openVerifiedArtifact(uri.toString());
        expect(result).toMatchObject({
            ok: true,
            status: 'opened',
            route: 'openmc',
            uri: uri.toString(),
            relativePath: 'statepoint.100.h5'
        });
        expect(harness.openmcContribution.canHandle.mock.calls[0][0].toString()).toBe(uri.toString());
        expect(harness.openmcOpen.mock.calls[0][0].toString()).toBe(uri.toString());
        expect(harness.openerService.getOpener).not.toHaveBeenCalled();
        expect(harness.messageService.warn).not.toHaveBeenCalled();
    });

    it('accepts the validated { uri, kind } object shape and routes geometry/data files through the opener', async () => {
        const harness = createHarness();
        const geometry = URI.fromFilePath('/workspace/geometry.h5m');
        const geometryResult = await harness.contribution.openVerifiedArtifact({ uri: geometry.toString(), kind: 'cad.h5m' });
        expect(geometryResult).toMatchObject({ ok: true, status: 'opened', route: 'opener', relativePath: 'geometry.h5m' });
        expect(harness.openerService.getOpener.mock.calls[0][0].toString()).toBe(geometry.toString());
        expect(harness.openedByOpener.mock.calls[0][0].toString()).toBe(geometry.toString());
        expect(harness.openmcOpen).not.toHaveBeenCalled();

        const field = URI.fromFilePath('/workspace/field.vtk');
        const fieldResult = await harness.contribution.openVerifiedArtifact(field.toString());
        expect(fieldResult).toMatchObject({ ok: true, status: 'opened', route: 'opener', relativePath: 'field.vtk' });
        expect(harness.openedByOpener.mock.calls[1][0].toString()).toBe(field.toString());
    });

    it('prefers a registered output viewer over generic routing', async () => {
        const viewerOpen = vi.fn(async (_uri: URI) => undefined);
        const viewer = { canHandle: vi.fn((_uri: URI) => 200), open: viewerOpen };
        const harness = createHarness({ outputViewer: viewer });
        const uri = URI.fromFilePath('/workspace/tracks.h5');
        const result = await harness.contribution.openVerifiedArtifact(uri.toString());
        expect(result).toMatchObject({ ok: true, status: 'opened', route: 'output-viewer' });
        expect(viewer.canHandle.mock.calls[0][0].toString()).toBe(uri.toString());
        expect(viewerOpen.mock.calls[0][0].toString()).toBe(uri.toString());
        expect(harness.openmcOpen).not.toHaveBeenCalled();
        expect(harness.openerService.getOpener).not.toHaveBeenCalled();
    });

    it('rejects unsupported files, unknown H5 files, outside-workspace paths, symlinks and missing files', async () => {
        const harness = createHarness();
        const unsupported = await harness.contribution.openVerifiedArtifact(URI.fromFilePath('/workspace/notes.txt').toString());
        expect(unsupported).toMatchObject({ ok: false, status: 'unsupported' });
        expect(harness.messageService.warn).toHaveBeenCalled();

        const unknownH5 = await harness.contribution.openVerifiedArtifact(URI.fromFilePath('/workspace/data.h5').toString());
        expect(unknownH5).toMatchObject({ ok: false, status: 'unsupported' });
        expect(harness.openmcOpen).not.toHaveBeenCalled();

        const outside = await harness.contribution.openVerifiedArtifact('file:///elsewhere/statepoint.100.h5');
        expect(outside).toMatchObject({ ok: false, status: 'invalid' });
        const symlink = await harness.contribution.openVerifiedArtifact(URI.fromFilePath('/workspace/symlink.h5').toString());
        expect(symlink).toMatchObject({ ok: false, status: 'invalid' });
        const directory = await harness.contribution.openVerifiedArtifact(URI.fromFilePath('/workspace/folder').toString());
        expect(directory).toMatchObject({ ok: false, status: 'invalid' });
        const missing = await harness.contribution.openVerifiedArtifact(URI.fromFilePath('/workspace/missing.h5').toString());
        expect(missing).toMatchObject({ ok: false, status: 'invalid' });
        const redirected = await harness.contribution.openVerifiedArtifact(URI.fromFilePath('/workspace/redirected.h5').toString());
        expect(redirected).toMatchObject({ ok: false, status: 'invalid' });
        expect(harness.openmcOpen).not.toHaveBeenCalled();
        expect(harness.openedByOpener).not.toHaveBeenCalled();

        const noWorkspace = createHarness({ roots: [] });
        const noRootResult = await noWorkspace.contribution.openVerifiedArtifact(
            URI.fromFilePath('/workspace/statepoint.100.h5').toString()
        );
        expect(noRootResult).toMatchObject({ ok: false, status: 'invalid' });
    });

    it('registers the exact command id and executes the verified handler', async () => {
        expect(OpenVerifiedVisualizerArtifactCommand.id).toBe(NUKE_VIZ_OPEN_VERIFIED_ARTIFACT_COMMAND_ID);
        expect(NUKE_VIZ_OPEN_VERIFIED_ARTIFACT_COMMAND_ID).toBe('nuke.viz.openVerifiedArtifact');
        expect(OpenVerifiedVisualizerArtifactCommand.label).toBe('Open Verified Visualizer Artifact');
        const harness = createHarness();
        const registered = new Map<
            string,
            { command: { id: string; label?: string }; execute?: (arg?: unknown) => unknown; isVisible?: () => boolean }
        >();
        const registry = {
            registerCommand: vi.fn(
                (command: { id: string; label?: string }, handler: { execute?: (arg?: unknown) => unknown; isVisible?: () => boolean }) => {
                    registered.set(command.id, { command, ...handler });
                }
            )
        };
        harness.contribution.registerCommands(registry as never);
        const entry = registered.get('nuke.viz.openVerifiedArtifact');
        expect(entry?.command.id).toBe('nuke.viz.openVerifiedArtifact');
        expect(entry?.command.label).toBe('Open Verified Visualizer Artifact');
        expect(entry?.isVisible?.()).toBe(false);
        const result = await entry?.execute?.({
            uri: URI.fromFilePath('/workspace/statepoint.100.h5').toString(),
            kind: 'openmc.statepoint'
        });
        expect(result).toMatchObject({ ok: true, status: 'opened', route: 'openmc' });
        expect(harness.openmcOpen).toHaveBeenCalledTimes(1);
    });
});
