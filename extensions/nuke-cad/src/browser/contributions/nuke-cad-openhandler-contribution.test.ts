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

vi.mock('@theia/core/lib/browser', () => ({ ApplicationShell: class {}, WidgetManager: class {} }));
vi.mock('@theia/filesystem/lib/browser/file-service', () => ({ FileService: class {} }));
vi.mock('@theia/workspace/lib/browser', () => ({ WorkspaceService: class {} }));
vi.mock('../nuke-cad-preferences', () => ({ NukeCadPreferences: Symbol('NukeCadPreferences') }));
vi.mock('../widgets/cad-viewport/cad-viewport-widget', () => ({
    CadViewportWidget: class CadViewportWidget {
        static readonly ID = 'nuke-cad-viewport';
    }
}));
vi.mock('../widgets/outline-panel/outline-panel-widget', () => ({
    CadOutlinePanelWidget: class CadOutlinePanelWidget {
        static readonly ID = 'nuke-cad-outline';
    }
}));
vi.mock('../widgets/feature-tree/feature-tree-widget', () => ({
    CadFeatureTreeWidget: class CadFeatureTreeWidget {
        static readonly ID = 'nuke-cad-feature-tree';
    }
}));

import { URI } from '@theia/core/lib/common/uri';
import type { GeometryBuildResult } from '../../common/nuke-cad-protocol';
import { NUKE_CAD_SCHEMA_VERSION, type NukeCadDocument } from '../../common/cad-document';
import type { WorkspaceService } from '@theia/workspace/lib/browser';
import type { FileService } from '@theia/filesystem/lib/browser/file-service';
import type { NukeCadPreferences } from '../nuke-cad-preferences';
import type { CadModel } from '../state/nuke-cad-state-manager';
import { CadDocumentStore } from '../document/cad-document-store';
import type { DocumentReplacementEvent } from '../document/document-replacement';
import { NukeCadOpenHandler } from './nuke-cad-openhandler-contribution';

const WORKSPACE = '/workspace/project';
const SCRIPT_PATH = `${WORKSPACE}/pincell_model.py`;

const BUILD_RESULT: GeometryBuildResult = {
    success: true,
    solidCount: 1,
    faceCount: 6,
    triangleCount: 12,
    boundingBox: { min: [0, 0, 0], max: [2, 2, 2] }
};

interface Harness {
    handler: NukeCadOpenHandler;
    backendService: { buildGeometry: ReturnType<typeof vi.fn>; buildSandboxedScript: ReturnType<typeof vi.fn> };
    stateManager: { setModel: ReturnType<typeof vi.fn> };
    messageService: { error: ReturnType<typeof vi.fn>; warn: ReturnType<typeof vi.fn>; info: ReturnType<typeof vi.fn> };
    widget: {
        setLoading: ReturnType<typeof vi.fn>;
        showBuildError: ReturnType<typeof vi.fn>;
        openModel: ReturnType<typeof vi.fn>;
        recordRecentModel: ReturnType<typeof vi.fn>;
        beginModelOpen: ReturnType<typeof vi.fn>;
        isModelOpenCurrent: ReturnType<typeof vi.fn>;
        confirmModelReplacement: ReturnType<typeof vi.fn>;
    };
    store: CadDocumentStore;
    fileService: { read: ReturnType<typeof vi.fn>; createFolder: ReturnType<typeof vi.fn> };
}

function minimalDoc(name: string, overrides: Partial<NukeCadDocument> = {}): NukeCadDocument {
    return {
        version: NUKE_CAD_SCHEMA_VERSION,
        name,
        parameters: {},
        datums: [{ id: 'datum-xy', kind: 'XY', name: 'XY' }],
        bodies: [{ id: 'body-1', name: 'Body 1' }],
        sketches: [],
        features: [],
        curves: [],
        ...overrides
    };
}

function createHarness(options: { scriptAuthoring?: boolean; sandboxAvailable?: boolean; sandboxSuccess?: boolean } = {}): Harness {
    let openGeneration = 0;
    const widget = {
        id: 'nuke-cad-viewport',
        isAttached: true,
        setLoading: vi.fn(),
        showBuildError: vi.fn(),
        openModel: vi.fn(async () => undefined),
        recordRecentModel: vi.fn(),
        beginModelOpen: vi.fn(() => ++openGeneration),
        isModelOpenCurrent: vi.fn((token: number) => token === openGeneration),
        confirmModelReplacement: vi.fn(async () => true)
    };
    const backendService = {
        buildGeometry: vi.fn(async () => BUILD_RESULT),
        getScriptSandboxStatus: vi.fn(async () => ({
            available: options.sandboxAvailable ?? true,
            engine: 'bubblewrap' as const,
            ...(options.sandboxAvailable === false ? { reason: 'bwrap is missing.' } : {})
        })),
        buildSandboxedScript: vi.fn(async () =>
            options.sandboxSuccess === false
                ? { success: false, error: 'The sandbox rejected the script.' }
                : {
                      success: true,
                      solidCount: 1,
                      faceCount: 6,
                      triangleCount: 12,
                      boundingBox: { min: [0, 0, 0], max: [2, 2, 2] },
                      tessPath: `${WORKSPACE}/sandbox/model.tess.json`,
                      durationMs: 100,
                      exitCode: 0
                  }
        )
    };
    const stateManager = { setModel: vi.fn() };
    const messageService = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const store = new CadDocumentStore();
    const fileService = {
        read: vi.fn(async () => ({ value: { toString: () => '{}' } })),
        createFolder: vi.fn(async () => undefined)
    };
    const handler = new NukeCadOpenHandler();
    Object.assign(handler as unknown as Record<string, unknown>, {
        widgetManager: {
            getOrCreateWidget: vi.fn(async () => widget),
            getWidget: vi.fn(async () => widget)
        },
        shell: {
            addWidget: vi.fn(),
            revealWidget: vi.fn(),
            activateWidget: vi.fn()
        },
        backendService,
        stateManager,
        messageService,
        preferences: {
            'nukeCad.scriptAuthoringEnabled': options.scriptAuthoring ?? true,
            get: () => undefined
        } as unknown as NukeCadPreferences,
        workspaceService: {
            tryGetRoots: () => [{ resource: new URI(WORKSPACE) }]
        } as unknown as WorkspaceService,
        fileService: fileService as unknown as FileService,
        documentStore: store
    });
    return {
        handler,
        backendService: backendService as unknown as Harness['backendService'],
        stateManager: stateManager as unknown as Harness['stateManager'],
        messageService: messageService as unknown as Harness['messageService'],
        widget,
        store,
        fileService
    };
}

function defer<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

function openEvents(handler: NukeCadOpenHandler): DocumentReplacementEvent[] {
    const events: DocumentReplacementEvent[] = [];
    (
        handler as unknown as { replacementCoordinator: { onEvent: (listener: (event: DocumentReplacementEvent) => void) => void } }
    ).replacementCoordinator.onEvent((event) => events.push(event));
    return events;
}

describe('NukeCadOpenHandler script sandbox routing', () => {
    it('opens a .py through the sandbox when script authoring is enabled', async () => {
        const harness = createHarness({ scriptAuthoring: true });

        await harness.handler.open(new URI(SCRIPT_PATH));

        expect(harness.backendService.buildGeometry).not.toHaveBeenCalled();
        expect(harness.backendService.buildSandboxedScript).toHaveBeenCalledTimes(1);
        expect(harness.backendService.buildSandboxedScript).toHaveBeenCalledWith(
            expect.objectContaining({
                scriptPath: SCRIPT_PATH,
                workspaceRoot: WORKSPACE,
                timeoutSeconds: 120,
                memoryLimitMb: 4096,
                processLimit: 128,
                fileSizeLimitMb: 512
            })
        );
        expect(harness.stateManager.setModel).toHaveBeenCalledWith(
            expect.objectContaining({
                scriptPath: SCRIPT_PATH,
                sandboxed: true,
                result: expect.objectContaining({ success: true, sandboxed: true })
            } satisfies Partial<CadModel>)
        );
        expect(harness.messageService.error).not.toHaveBeenCalled();
    });

    it('refuses to open unsandboxed when the sandbox is unavailable', async () => {
        const harness = createHarness({ scriptAuthoring: true, sandboxAvailable: false });

        await harness.handler.open(new URI(SCRIPT_PATH));

        expect(harness.backendService.buildGeometry).not.toHaveBeenCalled();
        expect(harness.backendService.buildSandboxedScript).not.toHaveBeenCalled();
        expect(harness.stateManager.setModel).not.toHaveBeenCalled();
        expect(harness.widget.showBuildError).toHaveBeenCalledWith(expect.stringContaining('cannot be opened unsandboxed'));
        expect(harness.messageService.error).toHaveBeenCalledWith(expect.stringContaining('cannot be opened unsandboxed'));
    });

    it('keeps the trusted buildGeometry path when script authoring is disabled', async () => {
        const harness = createHarness({ scriptAuthoring: false });

        await harness.handler.open(new URI(SCRIPT_PATH));

        expect(harness.backendService.buildGeometry).toHaveBeenCalledWith(
            expect.objectContaining({ scriptPath: SCRIPT_PATH, sourceType: 'script' })
        );
        expect(harness.backendService.buildSandboxedScript).not.toHaveBeenCalled();
        expect(harness.stateManager.setModel).toHaveBeenCalledWith(
            expect.objectContaining({ scriptPath: SCRIPT_PATH, result: BUILD_RESULT })
        );
    });
});

describe('NukeCadOpenHandler replacement guards', () => {
    it('discards a built STEP result when the source document is edited during the build', async () => {
        const harness = createHarness({ scriptAuthoring: false });
        expect(harness.store.loadDocument(minimalDoc('A')).success).toBe(true);
        const events = openEvents(harness.handler);
        const build = defer<GeometryBuildResult>();
        harness.backendService.buildGeometry.mockImplementationOnce(() => build.promise);

        const pending = harness.handler.open(new URI(`${WORKSPACE}/slow.step`));
        await vi.waitFor(() => expect(harness.backendService.buildGeometry).toHaveBeenCalledTimes(1));
        expect(harness.store.addParameter('later', 1).success).toBe(true);
        const before = {
            json: harness.store.toJson(),
            dirty: harness.store.dirty,
            revision: harness.store.revision,
            epoch: harness.store.documentEpoch,
            selection: harness.store.selection,
            canUndo: harness.store.canUndo,
            undoDescription: harness.store.nextUndoDescription
        };
        build.resolve(BUILD_RESULT);
        await pending;

        expect(harness.stateManager.setModel).not.toHaveBeenCalled();
        expect(harness.widget.recordRecentModel).not.toHaveBeenCalled();
        expect(harness.store.toJson()).toBe(before.json);
        expect(harness.store.dirty).toBe(before.dirty);
        expect(harness.store.revision).toBe(before.revision);
        expect(harness.store.documentEpoch).toBe(before.epoch);
        expect(harness.store.selection).toEqual(before.selection);
        expect(harness.store.canUndo).toBe(before.canUndo);
        expect(harness.store.nextUndoDescription).toBe(before.undoDescription);
        expect(events).toEqual([
            expect.objectContaining({
                type: 'discarded',
                reason: 'stale',
                targetUri: new URI(`${WORKSPACE}/slow.step`).toString()
            })
        ]);
    });

    it('refuses to replace a dirty active document with a built model when confirmation is cancelled', async () => {
        const harness = createHarness({ scriptAuthoring: false });
        expect(harness.store.loadDocument(minimalDoc('A')).success).toBe(true);
        expect(harness.store.addParameter('width', 1).success).toBe(true);
        const before = harness.store.toJson();
        harness.widget.confirmModelReplacement.mockResolvedValueOnce(false);
        const events = openEvents(harness.handler);

        await harness.handler.open(new URI(`${WORKSPACE}/other.step`));

        expect(harness.widget.confirmModelReplacement).toHaveBeenCalledWith('open other.step');
        expect(harness.backendService.buildGeometry).not.toHaveBeenCalled();
        expect(harness.stateManager.setModel).not.toHaveBeenCalled();
        expect(harness.store.toJson()).toBe(before);
        expect(harness.store.dirty).toBe(true);
        expect(events).toEqual([
            expect.objectContaining({
                type: 'discarded',
                reason: 'rejected',
                targetUri: new URI(`${WORKSPACE}/other.step`).toString()
            })
        ]);
    });

    it('replaces a confirmed dirty document with a built model and closes the native document', async () => {
        const harness = createHarness({ scriptAuthoring: false });
        expect(harness.store.loadDocument(minimalDoc('A')).success).toBe(true);
        expect(harness.store.addParameter('width', 1).success).toBe(true);

        await harness.handler.open(new URI(`${WORKSPACE}/other.step`));

        expect(harness.widget.confirmModelReplacement).toHaveBeenCalledWith('open other.step');
        expect(harness.backendService.buildGeometry).toHaveBeenCalledTimes(1);
        expect(harness.stateManager.setModel).toHaveBeenCalled();
        expect(harness.store.hasDocument).toBe(false);
    });

    it('preserves the current document on a malformed native candidate without calling the viewport open', async () => {
        const harness = createHarness();
        expect(harness.store.loadDocument(minimalDoc('A')).success).toBe(true);
        harness.store.setUri('file:///work/A.nuke-cad');
        harness.store.markSaved();
        const before = { json: harness.store.toJson(), revision: harness.store.revision, epoch: harness.store.documentEpoch };
        harness.fileService.read.mockResolvedValue({ value: { toString: () => '{not-json' } });
        const events = openEvents(harness.handler);

        await harness.handler.open(new URI('file:///work/malformed.nuke-cad'));

        expect(harness.widget.openModel).not.toHaveBeenCalled();
        expect(harness.widget.showBuildError).toHaveBeenCalled();
        expect(harness.messageService.error).toHaveBeenCalled();
        expect(harness.store.toJson()).toBe(before.json);
        expect(harness.store.revision).toBe(before.revision);
        expect(harness.store.documentEpoch).toBe(before.epoch);
        expect(events).toEqual([
            expect.objectContaining({
                type: 'discarded',
                reason: 'invalid-candidate',
                targetUri: 'file:///work/malformed.nuke-cad'
            })
        ]);
    });

    it('treats reopening the same dirty URI as a no-op that preserves edits', async () => {
        const harness = createHarness();
        expect(harness.store.loadDocument(minimalDoc('A')).success).toBe(true);
        harness.store.setUri('file:///work/A.nuke-cad');
        harness.store.markSaved();
        expect(harness.store.addParameter('width', 1).success).toBe(true);
        harness.store.selectBody('body-1');
        const before = {
            json: harness.store.toJson(),
            dirty: harness.store.dirty,
            revision: harness.store.revision,
            selection: harness.store.selection,
            canUndo: harness.store.canUndo
        };
        harness.fileService.read.mockResolvedValue({
            value: { toString: () => JSON.stringify(minimalDoc('A')) }
        });
        const events = openEvents(harness.handler);

        await harness.handler.open(new URI('file:///work/A.nuke-cad'));

        expect(harness.widget.openModel).not.toHaveBeenCalled();
        expect(harness.messageService.error).not.toHaveBeenCalled();
        expect(harness.store.toJson()).toBe(before.json);
        expect(harness.store.dirty).toBe(before.dirty);
        expect(harness.store.revision).toBe(before.revision);
        expect(harness.store.selection).toEqual(before.selection);
        expect(harness.store.canUndo).toBe(before.canUndo);
        expect(events).toEqual([
            expect.objectContaining({
                type: 'accepted',
                outcome: 'no-op',
                targetUri: 'file:///work/A.nuke-cad'
            })
        ]);
    });

    it('refuses a dirty document replacement from a different native file when confirmation is cancelled', async () => {
        const harness = createHarness();
        expect(harness.store.loadDocument(minimalDoc('A')).success).toBe(true);
        harness.store.setUri('file:///work/A.nuke-cad');
        harness.store.markSaved();
        expect(harness.store.addParameter('width', 1).success).toBe(true);
        const before = harness.store.toJson();
        harness.fileService.read.mockResolvedValue({
            value: { toString: () => JSON.stringify(minimalDoc('B')) }
        });
        harness.widget.confirmModelReplacement.mockResolvedValueOnce(false);
        const events = openEvents(harness.handler);

        await harness.handler.open(new URI('file:///work/B.nuke-cad'));

        expect(harness.widget.confirmModelReplacement).toHaveBeenCalledWith('open B.nuke-cad');
        expect(harness.widget.openModel).not.toHaveBeenCalled();
        expect(harness.store.toJson()).toBe(before);
        expect(harness.store.dirty).toBe(true);
        expect(events).toEqual([
            expect.objectContaining({
                type: 'discarded',
                reason: 'rejected',
                targetUri: 'file:///work/B.nuke-cad'
            })
        ]);
    });

    it('reports a stale native replacement when the source changes while the viewport reopens', async () => {
        const harness = createHarness();
        expect(harness.store.loadDocument(minimalDoc('A')).success).toBe(true);
        harness.store.setUri('file:///work/A.nuke-cad');
        harness.store.markSaved();
        harness.fileService.read.mockResolvedValue({
            value: { toString: () => JSON.stringify(minimalDoc('B')) }
        });
        harness.widget.openModel.mockImplementation(async () => {
            expect(harness.store.addParameter('edited', 1).success).toBe(true);
        });
        const events = openEvents(harness.handler);

        await harness.handler.open(new URI('file:///work/B.nuke-cad'));

        expect(harness.store.document?.name).toBe('A');
        expect(harness.store.document?.parameters.edited).toBe(1);
        expect(events).toEqual([
            expect.objectContaining({
                type: 'discarded',
                reason: 'stale',
                targetUri: 'file:///work/B.nuke-cad'
            })
        ]);
    });

    it('delegates a confirmed dirty native replacement with the replacement guard already satisfied', async () => {
        const harness = createHarness();
        expect(harness.store.loadDocument(minimalDoc('A')).success).toBe(true);
        harness.store.setUri('file:///work/A.nuke-cad');
        harness.store.markSaved();
        expect(harness.store.addParameter('width', 1).success).toBe(true);
        harness.fileService.read.mockResolvedValue({
            value: { toString: () => JSON.stringify(minimalDoc('B')) }
        });
        harness.widget.openModel.mockImplementation(async (uri: URI) => {
            expect(harness.store.replaceDocument(minimalDoc('B')).success).toBe(true);
            harness.store.setUri(uri.toString());
            harness.store.markSaved();
        });
        const events = openEvents(harness.handler);

        await harness.handler.open(new URI('file:///work/B.nuke-cad'));

        expect(harness.widget.confirmModelReplacement).toHaveBeenCalledWith('open B.nuke-cad');
        expect(harness.widget.openModel).toHaveBeenCalledWith(expect.any(URI), { replacementConfirmed: true });
        expect(harness.store.document?.name).toBe('B');
        expect(events).toEqual([
            expect.objectContaining({
                type: 'accepted',
                outcome: 'replace',
                targetUri: 'file:///work/B.nuke-cad'
            })
        ]);
    });

    it('delegates a validated native replacement, accepts it after installation, and keeps the uri clean', async () => {
        const harness = createHarness();
        expect(harness.store.loadDocument(minimalDoc('A')).success).toBe(true);
        harness.store.setUri('file:///work/A.nuke-cad');
        harness.store.markSaved();
        harness.fileService.read.mockResolvedValue({
            value: { toString: () => JSON.stringify(minimalDoc('B')) }
        });
        harness.widget.openModel.mockImplementation(async (uri: URI) => {
            expect(harness.store.replaceDocument(minimalDoc('B')).success).toBe(true);
            harness.store.setUri(uri.toString());
            harness.store.markSaved();
        });
        const events = openEvents(harness.handler);

        await harness.handler.open(new URI('file:///work/B.nuke-cad'));

        expect(harness.widget.openModel).toHaveBeenCalledTimes(1);
        expect(harness.widget.openModel.mock.calls[0][0].toString()).toBe('file:///work/B.nuke-cad');
        expect(harness.store.document?.name).toBe('B');
        expect(harness.store.uri).toBe('file:///work/B.nuke-cad');
        expect(harness.store.dirty).toBe(false);
        expect(events).toEqual([
            expect.objectContaining({
                type: 'accepted',
                outcome: 'replace',
                targetUri: 'file:///work/B.nuke-cad'
            })
        ]);
    });
});
