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
vi.mock('@theia/core/lib/common/message-service', () => ({ MessageService: class MessageService {} }));
vi.mock('@theia/notebook/lib/browser/service/notebook-service', () => ({ NotebookService: class NotebookService {} }));
vi.mock('@theia/notebook/lib/browser/notebook-editor-widget', () => ({
    NotebookEditorWidget: class NotebookEditorWidget {
        id = 'notebook:1';
        model: unknown;
    }
}));
vi.mock('@theia/workspace/lib/browser', () => ({ WorkspaceService: class WorkspaceService {} }));
vi.mock('@theia/workspace/lib/browser/workspace-trust-service', () => ({ WorkspaceTrustService: class WorkspaceTrustService {} }));
vi.mock('@theia/filesystem/lib/browser/file-service', () => ({ FileService: class FileService {} }));
vi.mock('@theia/filesystem/lib/browser/file-dialog', () => ({ FileDialogService: class FileDialogService {} }));
vi.mock('../notebook-session-service', () => ({ NotebookSessionService: class NotebookSessionService {} }));

import { BinaryBuffer } from '@theia/core/lib/common/buffer';
import { CellKind } from '@theia/notebook/lib/common';
import { NOTEBOOK_COMMANDS } from '../../common/notebook-commands';
import { NotebookEditorWidget } from '@theia/notebook/lib/browser/notebook-editor-widget';
import { ResultPinStore } from './notebook-results-pins';
import { NotebookResultsService } from './notebook-results-service';
import {
    NotebookResultsClipboard,
    NotebookResultsCommandContribution,
    NotebookResultsCommands,
    getActiveNotebookEditor
} from './notebook-results-commands';

function textItem(mime: string, text: string) {
    return { mime, data: BinaryBuffer.fromString(text) };
}

function makeModel(outputsByCell: Record<number, Array<{ outputId: string; outputs: any[]; metadata?: Record<string, unknown> }>>) {
    return {
        uri: { toString: () => 'file:///workspace/demo.ipynb' },
        dirty: false,
        applyEdits: vi.fn(),
        cells: Object.entries(outputsByCell).map(([handle, outputs]) => ({
            handle: Number(handle),
            id: `cell-${handle}`,
            source: 'print(1)',
            text: 'print(1)',
            language: 'python',
            cellKind: CellKind.Code,
            metadata: { id: `cell-${handle}` },
            internalMetadata: { executionOrder: 2 },
            outputs
        }))
    };
}

function plotly(ymin: number, ymax: number, yTitle = 'Flux [n/cm2-s]') {
    return {
        outputId: 'out-chart',
        outputs: [
            textItem(
                'application/vnd.plotly.v1+json',
                JSON.stringify({
                    data: [{ name: 'Run', mode: 'lines', x: [1, 2], y: [ymin, ymax] }],
                    layout: { xaxis: { title: { text: 'Distance [cm]' } }, yaxis: { title: { text: yTitle } } }
                })
            )
        ]
    };
}

function setup(options: { pinStore?: ResultPinStore; notebookService?: unknown } = {}) {
    const notebookListeners: Array<(model: unknown) => void> = [];
    const notebookService = {
        onDidRemoveNotebookDocument: (listener: (model: unknown) => void) => {
            notebookListeners.push(listener);
            return { dispose: () => undefined };
        },
        getNotebookEditorModel: vi.fn(() => undefined),
        ...(options.notebookService && typeof options.notebookService === 'object' ? options.notebookService : {})
    };
    const workspaceService = {
        workspace: { resource: { toString: () => 'file:///workspace/project' } },
        tryGetRoots: () => [{ resource: { toString: () => 'file:///workspace' } }]
    };
    const trustState = { trusted: true };
    const trustService = {
        get currentWorkspaceTrust() {
            return trustState.trusted;
        },
        getWorkspaceTrust: async () => trustState.trusted
    };
    const pinStore = options.pinStore ?? new ResultPinStore();
    const resultsService = new NotebookResultsService(notebookService as any, workspaceService as any, trustService as any, {
        now: () => 1_700_000_000_000,
        pinStore
    });
    const editor = new NotebookEditorWidget() as NotebookEditorWidget & { model: any; viewModel?: any };
    const shell = {
        currentWidget: undefined as unknown,
        activeWidget: undefined as { id: string } | undefined,
        mainWidget: undefined as unknown,
        getCurrentWidget: vi.fn((area: 'main') => (area === 'main' ? shell.mainWidget : undefined)),
        addWidget: vi.fn(async () => {
            widget.isAttached = true;
        }),
        activateWidget: vi.fn(async (id: string) => {
            shell.activeWidget = { id };
        }),
        closeWidget: vi.fn(async (id: string) => {
            if (shell.activeWidget?.id === id) {
                shell.activeWidget = undefined;
            }
        }),
        getAreaFor: vi.fn(() => 'right'),
        isExpanded: vi.fn(() => true)
    };
    const widget = {
        id: 'nuke-notebook-results',
        isAttached: false,
        isVisible: true,
        requestReferenceComparison: vi.fn(() => true),
        requestOutputComparisonFocus: vi.fn(() => true)
    };
    const widgetManager = {
        tryGetWidget: vi.fn(() => undefined as any),
        getOrCreateWidget: vi.fn(async (_id: string) => widget)
    };
    const quickPickService = { show: vi.fn() };
    const messageService = {
        info: vi.fn(async () => undefined),
        warn: vi.fn(async () => undefined),
        error: vi.fn(async () => undefined)
    };
    const artifactService = {
        openArtifactRequest: vi.fn(async () => ({
            ok: true,
            uri: 'file:///workspace/run/statepoint.h5',
            relativePath: 'run/statepoint.h5',
            commandId: 'nuke.viz.openVerified',
            result: { opened: true },
            message: 'Verified workspace artifact action completed.'
        }))
    };
    const clipboard = { writeText: vi.fn(async () => true) };
    const contribution = new NotebookResultsCommandContribution();
    const internals = contribution as unknown as Record<string, unknown>;
    internals.resultsService = resultsService;
    internals.shell = shell;
    internals.widgetManager = widgetManager;
    internals.quickPickService = quickPickService;
    internals.messageService = messageService;
    internals.trustService = trustService;
    internals.artifactService = artifactService;
    internals.clipboard = clipboard;
    internals.notebookService = notebookService;
    const registered = new Map<string, { command: any; execute?: (...args: any[]) => any }>();
    contribution.registerCommands({
        registerCommand: (command: any, implementation?: any) => {
            registered.set(command.id, { command, ...(implementation ?? {}) });
            return { dispose: () => undefined };
        }
    } as any);
    return {
        contribution,
        internals,
        resultsService,
        pinStore,
        trustState,
        notebookService,
        editor,
        shell,
        widget,
        widgetManager,
        quickPickService,
        messageService,
        artifactService,
        clipboard,
        registered
    };
}

function activeEditor(harness: ReturnType<typeof setup>, model: ReturnType<typeof makeModel>): NotebookEditorWidget {
    harness.editor.model = model;
    harness.shell.mainWidget = harness.editor;
    harness.shell.currentWidget = harness.editor;
    return harness.editor;
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

async function settle(): Promise<void> {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

describe('NotebookResultsCommandContribution registration', () => {
    it('registers exactly the reserved notebook command ids', () => {
        const harness = setup();
        expect([...harness.registered.keys()].sort()).toEqual(
            [
                NOTEBOOK_COMMANDS.TOGGLE_RESULTS,
                NOTEBOOK_COMMANDS.SHOW_OUTPUT_IN_RESULTS,
                NOTEBOOK_COMMANDS.PIN_OUTPUT,
                NOTEBOOK_COMMANDS.UNPIN_OUTPUT,
                NOTEBOOK_COMMANDS.COMPARE_OUTPUTS,
                NOTEBOOK_COMMANDS.COMPARE_REFERENCE_DATA,
                NOTEBOOK_COMMANDS.COPY_OUTPUT_TEXT,
                NOTEBOOK_COMMANDS.OPEN_ARTIFACT
            ].sort()
        );
        expect(NotebookResultsCommands.TOGGLE_RESULTS.id).toBe(NOTEBOOK_COMMANDS.TOGGLE_RESULTS);
        expect(NotebookResultsCommands.COMPARE_REFERENCE_DATA.id).toBe(NOTEBOOK_COMMANDS.COMPARE_REFERENCE_DATA);
        expect(NotebookResultsCommands.COMPARE_REFERENCE_DATA.label).toBe('Compare Reference Data');
        expect(NotebookResultsCommands.OPEN_ARTIFACT.id).toBe(NOTEBOOK_COMMANDS.OPEN_ARTIFACT);
    });

    it('opens Reference from no notebook and honors repeat requests without creating notebook state', async () => {
        const harness = setup();
        const created = (await harness.widgetManager.getOrCreateWidget('nuke-notebook-results')) as any;
        harness.widgetManager.getOrCreateWidget.mockClear();
        const command = harness.registered.get(NOTEBOOK_COMMANDS.COMPARE_REFERENCE_DATA)!;
        expect(command.command.label).toBe('Compare Reference Data');
        expect(await command.execute!()).toBe(true);
        expect(await command.execute!()).toBe(true);
        expect(harness.shell.addWidget).toHaveBeenCalledTimes(1);
        expect(harness.shell.activateWidget).toHaveBeenCalledWith('nuke-notebook-results');
        expect(created.requestReferenceComparison).toHaveBeenCalledTimes(2);
        expect(harness.messageService.info).not.toHaveBeenCalled();
        expect(harness.messageService.warn).not.toHaveBeenCalled();
        // Reaching the command twice does not fabricate a notebook/output/pin.
        expect(harness.shell.currentWidget).toBeUndefined();
        expect(harness.resultsService.listPins()).toEqual([]);
        expect(harness.resultsService.getCurrentComparison()).toBeUndefined();
    });

    it('reports failure when the Reference request cannot activate the results dock', async () => {
        const harness = setup();
        const created = (await harness.widgetManager.getOrCreateWidget('nuke-notebook-results')) as any;
        created.requestReferenceComparison.mockReturnValueOnce(false);
        const command = harness.registered.get(NOTEBOOK_COMMANDS.COMPARE_REFERENCE_DATA)!;
        expect(await command.execute!()).toBe(false);
        expect(harness.messageService.warn).toHaveBeenCalledWith('Notebook Results could not be opened. Try again.');
    });

    it('finds only a current NotebookEditorWidget with a model as active notebook', () => {
        const harness = setup();
        expect(getActiveNotebookEditor(harness.shell as any)).toBeUndefined();
        harness.shell.currentWidget = { id: 'other' };
        expect(getActiveNotebookEditor(harness.shell as any)).toBeUndefined();
        harness.editor.model = makeModel({ 1: [] });
        harness.shell.currentWidget = harness.editor;
        expect(getActiveNotebookEditor(harness.shell as any)).toBe(harness.editor);
    });
});

describe('NotebookResultsCommandContribution toggle and pin commands', () => {
    it('toggles the results widget for the active notebook and gives guidance without one', async () => {
        const harness = setup();
        const toggle = harness.registered.get(NOTEBOOK_COMMANDS.TOGGLE_RESULTS)!;
        expect(await toggle.execute!()).toBe(false);
        expect(harness.messageService.info).toHaveBeenCalledWith(expect.stringContaining('Open a notebook'));
        expect(harness.widgetManager.getOrCreateWidget).not.toHaveBeenCalled();

        const model = makeModel({ 1: [plotly(1, 2)] });
        activeEditor(harness, model);
        expect(await toggle.execute!()).toBe(true);
        expect(harness.resultsService.getActiveDocumentKey()).toBeDefined();
        expect(harness.widgetManager.getOrCreateWidget).toHaveBeenCalledWith('nuke-notebook-results');
        expect(harness.shell.addWidget).toHaveBeenCalledTimes(1);
        expect(harness.shell.activateWidget).toHaveBeenCalledTimes(1);

        // Second toggle closes the attached visible widget instead of opening another.
        harness.widget.isAttached = true;
        harness.widget.isVisible = true;
        harness.widgetManager.tryGetWidget.mockReturnValue(harness.widget);
        expect(await toggle.execute!()).toBe(true);
        expect(harness.shell.closeWidget).toHaveBeenCalledWith('nuke-notebook-results');
        expect(harness.shell.addWidget).toHaveBeenCalledTimes(1);
        expect(model.applyEdits).not.toHaveBeenCalled();
    });

    it('opens the results dock focused on one current output and rejects stale identities', async () => {
        const harness = setup();
        const model = makeModel({
            1: [plotly(1, 2), { outputId: 'out-text', outputs: [textItem('text/plain', 'plain result')] }]
        });
        activeEditor(harness, model);
        const show = harness.registered.get(NOTEBOOK_COMMANDS.SHOW_OUTPUT_IN_RESULTS)!;
        const focused: string[] = [];
        harness.resultsService.onDidRequestOutputFocus((identity) => focused.push(`${identity.cellHandle}:${identity.outputId}`));

        harness.quickPickService.show.mockImplementationOnce(async (items: any[]) => items[1]);
        expect(await show.execute!()).toBe(true);
        expect(harness.widgetManager.getOrCreateWidget).toHaveBeenCalledWith('nuke-notebook-results');
        expect(harness.shell.activateWidget).toHaveBeenCalledTimes(1);
        expect(focused).toEqual(['1:out-text']);
        expect(model.dirty).toBe(false);
        expect(model.applyEdits).not.toHaveBeenCalled();

        // A supplied identity from an earlier output list is revalidated and refused when stale.
        const stale = {
            documentKey: 'old-document',
            cellHandle: 1,
            outputId: 'out-text'
        };
        expect(await show.execute!(stale)).toBe(false);
        expect(harness.messageService.warn).toHaveBeenCalledWith('This output changed. Choose it again.');
        expect(focused).toHaveLength(1);

        // Cell-anchored requests filter to that cell's current outputs.
        harness.quickPickService.show.mockImplementationOnce(async (items: any[]) => items[0]);
        expect(await show.execute!({ cellHandle: 1 })).toBe(true);
        expect(focused).toHaveLength(2);
        expect(await show.execute!({ cellHandle: 99 })).toBe(false);
        expect(harness.messageService.info).toHaveBeenCalledWith(expect.stringContaining('no outputs'), expect.any(String));
    });

    it('pins a selected output without dirtying the notebook and reports capacity explicitly', async () => {
        const harness = setup();
        const model = makeModel({
            1: [plotly(1, 2), { outputId: 'out-text', outputs: [textItem('text/plain', 'plain result')] }]
        });
        activeEditor(harness, model);
        const pin = harness.registered.get(NOTEBOOK_COMMANDS.PIN_OUTPUT)!;
        harness.quickPickService.show.mockImplementationOnce(async (items: any[]) => items[0]);
        expect(await pin.execute!()).toBe(true);
        expect(harness.resultsService.listPins()).toHaveLength(1);
        expect(harness.resultsService.listPins()[0].label).toContain('Cell 1');
        expect(harness.messageService.info).toHaveBeenCalledWith(expect.stringContaining('Pinned'));
        expect(model.dirty).toBe(false);
        expect(model.applyEdits).not.toHaveBeenCalled();

        // Fill the store then verify a second pin warns without evicting the first.
        const limited = setup({ pinStore: new ResultPinStore({ maxPins: 1, maxBytes: 100_000 }) });
        const limitedModel = makeModel({ 1: [plotly(1, 2), { outputId: 'out-text', outputs: [textItem('text/plain', 'second')] }] });
        activeEditor(limited, limitedModel);
        const limitedPin = limited.registered.get(NOTEBOOK_COMMANDS.PIN_OUTPUT)!;
        limited.quickPickService.show.mockImplementationOnce(async (items: any[]) => items[0]);
        expect(await limitedPin.execute!()).toBe(true);
        limited.quickPickService.show.mockImplementationOnce(async (items: any[]) => items[1]);
        expect(await limitedPin.execute!()).toBe(false);
        expect(limited.resultsService.listPins()).toHaveLength(1);
        expect(limited.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('capacity'));
    });

    it('shows guidance when pinning in a notebook without outputs', async () => {
        const harness = setup();
        activeEditor(harness, makeModel({ 1: [] }));
        const pin = harness.registered.get(NOTEBOOK_COMMANDS.PIN_OUTPUT)!;
        expect(await pin.execute!()).toBe(false);
        expect(harness.quickPickService.show).not.toHaveBeenCalled();
        expect(harness.messageService.info).toHaveBeenCalledWith(expect.stringContaining('no cell outputs'), expect.any(String));
    });

    it('unpins a selected pin and guides when the store is empty', async () => {
        const harness = setup();
        const unpin = harness.registered.get(NOTEBOOK_COMMANDS.UNPIN_OUTPUT)!;
        expect(await unpin.execute!()).toBe(false);
        expect(harness.messageService.info).toHaveBeenCalledWith(expect.stringContaining('No pinned outputs'));

        const model = makeModel({ 1: [plotly(1, 2)] });
        activeEditor(harness, model);
        harness.quickPickService.show.mockImplementationOnce(async (items: any[]) => items[0]);
        await harness.registered.get(NOTEBOOK_COMMANDS.PIN_OUTPUT)!.execute!();
        expect(harness.resultsService.listPins()).toHaveLength(1);
        harness.quickPickService.show.mockImplementationOnce(async (items: any[]) => items[0]);
        expect(await unpin.execute!()).toBe(true);
        expect(harness.resultsService.listPins()).toHaveLength(0);
        expect(harness.messageService.info).toHaveBeenLastCalledWith(expect.stringContaining('Unpinned'));
    });
});

describe('NotebookResultsCommandContribution compare and copy commands', () => {
    it('guides when fewer than two items exist and otherwise publishes compatible comparisons', async () => {
        const harness = setup();
        const compare = harness.registered.get(NOTEBOOK_COMMANDS.COMPARE_OUTPUTS)!;
        expect(await compare.execute!()).toBe(false);
        expect(harness.messageService.info).toHaveBeenCalledWith(expect.stringContaining('at least two'));

        const modelA = makeModel({ 1: [plotly(1, 2)] });
        activeEditor(harness, modelA);
        harness.quickPickService.show.mockImplementationOnce(async (items: any[]) => items[0]);
        await harness.registered.get(NOTEBOOK_COMMANDS.PIN_OUTPUT)!.execute!();

        const modelB = makeModel({ 1: [plotly(3, 4)] });
        activeEditor(harness, modelB);
        harness.quickPickService.show.mockImplementationOnce(async (items: any[]) => items[0]);
        await harness.registered.get(NOTEBOOK_COMMANDS.PIN_OUTPUT)!.execute!();

        // Two pins exist; compare them. Selecting the baseline is the first show, latest the second.
        harness.quickPickService.show.mockImplementationOnce(async (items: any[]) => items[0]);
        harness.quickPickService.show.mockImplementationOnce(
            async (items: any[]) => items.find((item) => item.value.pinId !== 'pin-1700000000000-') ?? items[0]
        );
        harness.shell.currentWidget = harness.editor;
        expect(await compare.execute!()).toBe(true);
        expect(harness.resultsService.getCurrentComparison()?.result.compatible).toBe(true);
        expect(harness.messageService.info).toHaveBeenLastCalledWith(expect.stringContaining('no statistical significance'));
        expect(harness.messageService.warn).not.toHaveBeenCalled();
        expect(harness.widgetManager.getOrCreateWidget).toHaveBeenCalled();
    });

    it('shows bounded incompatibility reasons and side-by-side dock view', async () => {
        const harness = setup();
        const model = makeModel({ 1: [plotly(1, 2, 'Flux [n/cm2-s]'), plotly(1, 2, 'Flux [n/m2-s]')] });
        activeEditor(harness, model);
        const pin = harness.registered.get(NOTEBOOK_COMMANDS.PIN_OUTPUT)!;
        harness.quickPickService.show.mockImplementationOnce(async (items: any[]) => items[0]);
        await pin.execute!();
        harness.quickPickService.show.mockImplementationOnce(async (items: any[]) => items[1]);
        await pin.execute!();
        const pins = harness.resultsService.listPins();
        expect(pins).toHaveLength(2);
        // Pin overrides create a unit mismatch that survives title inference.
        harness.resultsService.unpinOutput(pins[1].pinId);
        harness.resultsService.listOutputs(model as any);
        const outputs = harness.resultsService.listOutputs(model as any);
        const p1 = harness.resultsService.pinOutput(outputs[0], { units: 'n/cm2-s', quantity: 'flux' });
        const p2 = harness.resultsService.pinOutput(outputs[1], { units: 'n/m2-s', quantity: 'flux' });
        expect(p1.ok && p2.ok).toBe(true);
        harness.quickPickService.show
            .mockImplementationOnce(async (items: any[]) => items.find((item) => item.value.kind === 'pin'))
            .mockImplementationOnce(async (items: any[]) => items.find((item) => item.value.kind === 'pin'));
        const compare = harness.registered.get(NOTEBOOK_COMMANDS.COMPARE_OUTPUTS)!;
        expect(await compare.execute!()).toBe(true);
        expect(harness.resultsService.getCurrentComparison()?.result.compatible).toBe(false);
        expect(harness.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('not directly comparable'));
        expect(harness.widgetManager.getOrCreateWidget).toHaveBeenCalled();
    });

    it('copies safe text, warns when no safe text exists, and handles clipboard failure', async () => {
        const harness = setup();
        const model = makeModel({
            1: [{ outputId: 'out-text', outputs: [textItem('text/plain', 'copy this result')] }],
            2: [{ outputId: 'out-image', outputs: [{ mime: 'image/png', data: BinaryBuffer.wrap(new Uint8Array([1, 2, 3])) }] }]
        });
        activeEditor(harness, model);
        const copy = harness.registered.get(NOTEBOOK_COMMANDS.COPY_OUTPUT_TEXT)!;
        harness.quickPickService.show.mockImplementationOnce(async (items: any[]) => items[0]);
        expect(await copy.execute!()).toBe(true);
        expect(harness.clipboard.writeText).toHaveBeenCalledWith('copy this result');
        expect(harness.messageService.info).toHaveBeenLastCalledWith(expect.stringContaining('Copied output text'));

        harness.quickPickService.show.mockImplementationOnce(async (items: any[]) => items[1]);
        expect(await copy.execute!()).toBe(false);
        expect(harness.messageService.warn).toHaveBeenLastCalledWith(expect.stringContaining('no safe plain-text'));

        harness.clipboard.writeText.mockResolvedValueOnce(false);
        harness.quickPickService.show.mockImplementationOnce(async (items: any[]) => items[0]);
        expect(await copy.execute!()).toBe(false);
        expect(harness.messageService.warn).toHaveBeenLastCalledWith(expect.stringContaining('clipboard is unavailable'));
    });

    it('routes OPEN_ARTIFACT through the verified artifact service and reports failures boundedly', async () => {
        const harness = setup();
        const open = harness.registered.get(NOTEBOOK_COMMANDS.OPEN_ARTIFACT)!;
        const input = {
            uri: 'file:///workspace/run/statepoint.h5',
            commandId: 'nuke.viz.openVerified',
            invokeArgs: ['file:///workspace/run/statepoint.h5'],
            authorizationToken: 'token'
        };
        const success = await open.execute!(input);
        expect(success).toMatchObject({ ok: true, commandId: 'nuke.viz.openVerified' });
        expect(harness.artifactService.openArtifactRequest).toHaveBeenCalledWith(input);
        expect(harness.messageService.warn).not.toHaveBeenCalled();

        harness.artifactService.openArtifactRequest.mockResolvedValueOnce({
            ok: false,
            reason: 'fingerprintChanged',
            message: 'The artifact changed after preview approval. Preview the action again.'
        } as any);
        const failed = await open.execute!(input);
        expect(failed).toMatchObject({ ok: false, reason: 'fingerprintChanged' });
        expect(harness.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('artifact changed'));
    });
});

describe('NotebookResultsCommandContribution selected-main routing and stale selections', () => {
    const STALE = 'This output changed. Choose it again.';

    it('routes palette commands from Tools, Results and terminal focus to the selected main notebook', async () => {
        const harness = setup();
        const model = makeModel({ 1: [plotly(11, 22)] });
        activeEditor(harness, model);
        const pin = harness.registered.get(NOTEBOOK_COMMANDS.PIN_OUTPUT)!;
        const show = harness.registered.get(NOTEBOOK_COMMANDS.SHOW_OUTPUT_IN_RESULTS)!;

        for (const focused of [{ id: 'nuke-tools-sidebar' }, { id: 'nuke-results-panel-live' }, { id: 'terminal-1' }]) {
            harness.shell.mainWidget = harness.editor;
            harness.shell.currentWidget = focused;
            harness.quickPickService.show.mockImplementationOnce(async (items: any[]) => items[0]);
            expect(await pin.execute!()).toBe(true);
        }
        expect(harness.resultsService.listPins()).toHaveLength(3);
        expect((harness.resultsService.listPins()[0].data as any).items[0].data).toContain('11');
        expect(model.applyEdits).not.toHaveBeenCalled();

        harness.shell.currentWidget = { id: 'nuke-tools-sidebar' };
        harness.quickPickService.show.mockImplementationOnce(async (items: any[]) => items[0]);
        expect(await show.execute!()).toBe(true);
        expect(harness.shell.activateWidget).toHaveBeenCalledWith('nuke-notebook-results');
        expect(harness.artifactService.openArtifactRequest).not.toHaveBeenCalled();
    });

    it('offers a notebook for live actions when the selected main editor is not a notebook and never uses a stale focused cache', async () => {
        const harness = setup();
        const model = makeModel({ 1: [plotly(1, 2), plotly(3, 4)] });
        activeEditor(harness, model);
        const listed = harness.resultsService.listOutputs(model as any);
        const pinA = harness.resultsService.pinOutput(listed[0], { label: 'Baseline' });
        const pinB = harness.resultsService.pinOutput(listed[1], { label: 'Latest' });
        expect(pinA.ok && pinB.ok).toBe(true);
        if (!pinA.ok || !pinB.ok) {
            return;
        }
        const pinSpy = vi.spyOn(harness.pinStore, 'pin');

        harness.shell.mainWidget = { id: 'file:///workspace/script.py' };
        harness.shell.currentWidget = harness.editor; // stale focused-editor cache
        const pin = harness.registered.get(NOTEBOOK_COMMANDS.PIN_OUTPUT)!;
        harness.quickPickService.show.mockClear();
        expect(await pin.execute!()).toBe(false);
        expect(harness.quickPickService.show).not.toHaveBeenCalled();
        expect(pinSpy).not.toHaveBeenCalled();
        expect(harness.messageService.info).toHaveBeenCalledWith(expect.stringMatching(/Open a notebook|Select a notebook/i));

        // Frozen pin-to-pin comparison remains available without a selected notebook.
        const compare = harness.registered.get(NOTEBOOK_COMMANDS.COMPARE_OUTPUTS)!;
        harness.quickPickService.show.mockImplementationOnce(async (items: any[]) => {
            expect(items).toHaveLength(2);
            return items.find((item) => item.value.kind === 'pin' && item.value.pinId === pinA.pin.pinId);
        });
        harness.quickPickService.show.mockImplementationOnce(async (items: any[]) =>
            items.find((item) => item.value.kind === 'pin' && item.value.pinId === pinB.pin.pinId)
        );
        expect(await compare.execute!()).toBe(true);
        expect(harness.resultsService.getCurrentComparison()?.result.compatible).toBe(true);

        const unpin = harness.registered.get(NOTEBOOK_COMMANDS.UNPIN_OUTPUT)!;
        harness.quickPickService.show.mockImplementationOnce(async (items: any[]) => items[0]);
        expect(await unpin.execute!()).toBe(true);
        expect(harness.resultsService.listPins()).toHaveLength(1);
    });

    it('closes an open Results dock even when the selected main editor is not a notebook', async () => {
        const harness = setup();
        activeEditor(harness, makeModel({ 1: [plotly(1, 2)] }));
        const toggle = harness.registered.get(NOTEBOOK_COMMANDS.TOGGLE_RESULTS)!;
        expect(await toggle.execute!()).toBe(true);
        expect(harness.shell.addWidget).toHaveBeenCalledTimes(1);
        harness.widget.isAttached = true;
        harness.widget.isVisible = true;
        harness.widgetManager.tryGetWidget.mockReturnValue(harness.widget);
        harness.shell.mainWidget = { id: 'welcome-page' };
        harness.shell.currentWidget = { id: 'welcome-page' };
        expect(await toggle.execute!()).toBe(true);
        expect(harness.shell.closeWidget).toHaveBeenCalledWith('nuke-notebook-results');
    });

    it('binds split and same-URI editor instances to the actual selected model', async () => {
        const harness = setup();
        const modelA = makeModel({ 1: [{ outputId: 'same-out', outputs: [textItem('text/plain', 'first-notebook')] }] });
        const modelB = makeModel({ 1: [{ outputId: 'same-out', outputs: [textItem('text/plain', 'second-notebook')] }] });
        modelB.uri = { toString: () => 'file:///workspace/demo.ipynb' };
        const first = activeEditor(harness, modelA) as NotebookEditorWidget & { model: any };
        first.id = 'notebook:file:///workspace/a/same.ipynb';
        const second = new NotebookEditorWidget() as NotebookEditorWidget & { model: any };
        second.id = 'notebook:file:///workspace/b/same.ipynb:1700000000000';
        second.model = modelB;
        harness.shell.mainWidget = second;
        harness.shell.currentWidget = first; // earlier focused instance must not authorize the new one
        const pin = harness.registered.get(NOTEBOOK_COMMANDS.PIN_OUTPUT)!;
        harness.quickPickService.show.mockImplementationOnce(async (items: any[]) => items[0]);
        expect(await pin.execute!()).toBe(true);
        const pins = harness.resultsService.listPins();
        expect(pins).toHaveLength(1);
        expect((pins[0].data as any).items[0].data).toBe('second-notebook');
        expect(pins[0].source.documentKey).toBe(harness.resultsService.getDocumentKey(modelB as any));
        expect(pins[0].source.documentKey).not.toBe(harness.resultsService.getDocumentKey(modelA as any));
    });

    it('refuses an output replaced with the same output id and changed bytes while a pin picker is open', async () => {
        const harness = setup();
        const model = makeModel({ 1: [plotly(1, 2), plotly(3, 4)] });
        activeEditor(harness, model);
        const pin = harness.registered.get(NOTEBOOK_COMMANDS.PIN_OUTPUT)!;
        const pinSpy = vi.spyOn(harness.pinStore, 'pin');
        harness.quickPickService.show.mockImplementationOnce(async (items: any[]) => {
            model.cells[0].outputs[0].outputs = [
                textItem(
                    'application/vnd.plotly.v1+json',
                    JSON.stringify({ data: [{ name: 'Run', mode: 'lines', x: [1, 2], y: [90, 91] }], layout: {} })
                )
            ];
            return items[0];
        });
        expect(await pin.execute!()).toBe(false);
        expect(pinSpy).not.toHaveBeenCalled();
        expect(harness.resultsService.listPins()).toHaveLength(0);
        expect(harness.messageService.warn).toHaveBeenCalledWith(STALE);
        expect(model.applyEdits).not.toHaveBeenCalled();
    });

    it('refuses a selection whose cell id changed while a picker is open', async () => {
        const harness = setup();
        const model = makeModel({ 1: [plotly(1, 2)] });
        activeEditor(harness, model);
        const pin = harness.registered.get(NOTEBOOK_COMMANDS.PIN_OUTPUT)!;
        const pinSpy = vi.spyOn(harness.pinStore, 'pin');
        harness.quickPickService.show.mockImplementationOnce(async (items: any[]) => {
            model.cells[0].id = 'other-cell-id';
            model.cells[0].metadata.id = 'other-cell-id';
            return items[0];
        });
        expect(await pin.execute!()).toBe(false);
        expect(pinSpy).not.toHaveBeenCalled();
        expect(harness.messageService.warn).toHaveBeenCalledWith(STALE);
    });

    it('re-lists with the latest trust after a picker wait', async () => {
        const harness = setup();
        const model = makeModel({ 1: [plotly(1, 2)] });
        activeEditor(harness, model);
        const pin = harness.registered.get(NOTEBOOK_COMMANDS.PIN_OUTPUT)!;
        const listSpy = vi.spyOn(harness.resultsService, 'listOutputs');
        const picker = deferred<any>();
        harness.quickPickService.show.mockImplementationOnce(() => picker.promise);
        const pending = pin.execute!();
        await settle();
        expect(harness.quickPickService.show).toHaveBeenCalledTimes(1);
        const items = harness.quickPickService.show.mock.calls[0][0] as any[];
        harness.trustState.trusted = false;
        picker.resolve(items[0]);
        expect(await pending).toBe(true);
        expect(listSpy.mock.calls.some((call) => call[1]?.workspaceTrusted === false)).toBe(true);
        expect(harness.resultsService.listPins()).toHaveLength(1);
    });

    it('refuses Show Output in Results when the output changes while widget creation is delayed', async () => {
        const harness = setup();
        const model = makeModel({ 1: [plotly(1, 2)] });
        activeEditor(harness, model);
        const show = harness.registered.get(NOTEBOOK_COMMANDS.SHOW_OUTPUT_IN_RESULTS)!;
        const focused: string[] = [];
        harness.resultsService.onDidRequestOutputFocus((identity) => focused.push(identity.outputId));
        const selected = harness.resultsService.listOutputs(model as any)[0];
        const delayed = deferred<any>();
        harness.widgetManager.getOrCreateWidget.mockImplementationOnce(() => delayed.promise);
        const pending = show.execute!({
            documentKey: selected.documentKey,
            cellHandle: selected.cellHandle,
            outputId: selected.outputId,
            cellId: selected.identity.cellId,
            runId: selected.identity.runId,
            executionGeneration: selected.identity.executionGeneration,
            revision: selected.identity.revision,
            payloadRevision: selected.identity.payloadRevision
        });
        await settle();
        model.cells[0].outputs = [{ outputId: 'out-chart', outputs: [textItem('text/plain', 'changed')] }];
        delayed.resolve(harness.widget);
        expect(await pending).toBe(false);
        expect(harness.messageService.warn).toHaveBeenCalledWith(STALE);
        expect(focused).toEqual([]);
        expect(harness.shell.activateWidget).not.toHaveBeenCalled();
    });

    it('re-lists and matches full identity after picker selection, never substituting a new value with the same output id', async () => {
        const harness = setup();
        const model = makeModel({
            1: [plotly(1, 2), { outputId: 'out-text', outputs: [textItem('text/plain', 'old text')] }]
        });
        activeEditor(harness, model);
        const show = harness.registered.get(NOTEBOOK_COMMANDS.SHOW_OUTPUT_IN_RESULTS)!;
        const focused: string[] = [];
        harness.resultsService.onDidRequestOutputFocus((identity) => focused.push(`${identity.cellHandle}:${identity.outputId}`));
        harness.quickPickService.show.mockImplementationOnce(async (items: any[]) => {
            model.cells[0].outputs[1] = { outputId: 'out-text', outputs: [textItem('text/plain', 'new text')] };
            return items[1];
        });
        expect(await show.execute!()).toBe(false);
        expect(harness.messageService.warn).toHaveBeenCalledWith(STALE);
        expect(focused).toEqual([]);
        expect(harness.shell.activateWidget).not.toHaveBeenCalled();
    });

    it('refuses stale explicit Show Output identities with the exact stale selection message', async () => {
        const harness = setup();
        const model = makeModel({ 1: [{ outputId: 'out-text', outputs: [textItem('text/plain', 'plain result')] }] });
        activeEditor(harness, model);
        const show = harness.registered.get(NOTEBOOK_COMMANDS.SHOW_OUTPUT_IN_RESULTS)!;
        const focused: string[] = [];
        harness.resultsService.onDidRequestOutputFocus((identity) => focused.push(identity.outputId));
        expect(await show.execute!({ documentKey: 'old-document', cellHandle: 1, outputId: 'out-text' })).toBe(false);
        expect(harness.messageService.warn).toHaveBeenCalledWith(STALE);
        expect(focused).toEqual([]);
    });

    it('preserves the prior comparison when a live output changes during the second compare picker', async () => {
        const harness = setup();
        const model = makeModel({
            1: [plotly(1, 2), { ...plotly(3, 4), outputId: 'out-chart-2' }]
        });
        activeEditor(harness, model);
        const listed = harness.resultsService.listOutputs(model as any);
        const pinA = harness.resultsService.pinOutput(listed[0], { label: 'Pin A' });
        const pinB = harness.resultsService.pinOutput(listed[1], { label: 'Pin B' });
        expect(pinA.ok && pinB.ok).toBe(true);
        const prior = harness.resultsService.compareRefs(
            { kind: 'pin', pinId: pinA.ok ? pinA.pin.pinId : '' },
            { kind: 'pin', pinId: pinB.ok ? pinB.pin.pinId : '' }
        );
        expect(prior.ok).toBe(true);
        const priorRequest = harness.resultsService.getCurrentComparison();
        const compare = harness.registered.get(NOTEBOOK_COMMANDS.COMPARE_OUTPUTS)!;
        harness.quickPickService.show.mockImplementationOnce(async (items: any[]) =>
            items.find((item) => item.value.kind === 'output' && item.value.outputId === 'out-chart')
        );
        harness.quickPickService.show.mockImplementationOnce(async (items: any[]) => {
            model.cells[0].outputs[0].outputs = [
                textItem(
                    'application/vnd.plotly.v1+json',
                    JSON.stringify({ data: [{ name: 'Run', mode: 'lines', x: [1, 2], y: [70, 71] }], layout: {} })
                )
            ];
            return items.find((item) => item.value.kind === 'output' && item.value.outputId === 'out-chart-2');
        });
        expect(await compare.execute!()).toBe(false);
        expect(harness.resultsService.getCurrentComparison()).toBe(priorRequest);
        expect(harness.messageService.warn).toHaveBeenCalledWith(STALE);
    });

    it('does not copy or alter clipboard when the picked live output changed', async () => {
        const harness = setup();
        const model = makeModel({
            1: [{ outputId: 'out-text', outputs: [textItem('text/plain', 'old copy')] }]
        });
        activeEditor(harness, model);
        const copy = harness.registered.get(NOTEBOOK_COMMANDS.COPY_OUTPUT_TEXT)!;
        harness.quickPickService.show.mockImplementationOnce(async (items: any[]) => {
            model.cells[0].outputs = [{ outputId: 'out-text', outputs: [textItem('text/plain', 'new copy')] }];
            return items.find((item) => item.value.kind === 'output');
        });
        expect(await copy.execute!()).toBe(false);
        expect(harness.clipboard.writeText).not.toHaveBeenCalled();
        expect(harness.messageService.warn).toHaveBeenCalledWith(STALE);
    });

    it('refuses to unpin a pin removed during the picker without calling the pin store twice', async () => {
        const harness = setup();
        const model = makeModel({ 1: [plotly(1, 2)] });
        activeEditor(harness, model);
        const listed = harness.resultsService.listOutputs(model as any);
        const pinned = harness.resultsService.pinOutput(listed[0]);
        expect(pinned.ok).toBe(true);
        const pinId = pinned.ok ? pinned.pin.pinId : '';
        const unpinSpy = vi.spyOn(harness.resultsService, 'unpinOutput');
        const unpin = harness.registered.get(NOTEBOOK_COMMANDS.UNPIN_OUTPUT)!;
        harness.quickPickService.show.mockImplementationOnce(async (items: any[]) => {
            harness.resultsService.unpinOutput(pinId);
            return items[0];
        });
        expect(await unpin.execute!()).toBe(false);
        expect(unpinSpy).toHaveBeenCalledTimes(1); // only the external removal
        expect(harness.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('no longer available'));
    });

    it('coalesces delayed widget creation and activation on double activation', async () => {
        const harness = setup();
        const model = makeModel({ 1: [plotly(1, 2)] });
        activeEditor(harness, model);
        const listed = harness.resultsService.listOutputs(model as any);
        const selected = listed[0];
        const input = {
            documentKey: selected.documentKey,
            cellHandle: selected.cellHandle,
            outputId: selected.outputId,
            cellId: selected.identity.cellId,
            runId: selected.identity.runId,
            executionGeneration: selected.identity.executionGeneration,
            revision: selected.identity.revision,
            payloadRevision: selected.identity.payloadRevision
        };
        const delayed = deferred<any>();
        harness.widgetManager.getOrCreateWidget.mockImplementationOnce(() => delayed.promise);
        const show = harness.registered.get(NOTEBOOK_COMMANDS.SHOW_OUTPUT_IN_RESULTS)!;
        const first = show.execute!(input);
        const second = show.execute!(input);
        await settle();
        expect(harness.widgetManager.getOrCreateWidget).toHaveBeenCalledTimes(1);
        delayed.resolve(harness.widget);
        expect(await Promise.all([first, second])).toEqual([true, true]);
        expect(harness.shell.addWidget).toHaveBeenCalledTimes(1);
        expect(harness.shell.activateWidget).toHaveBeenCalledTimes(1);
        expect(model.applyEdits).not.toHaveBeenCalled();
    });

    it('fails safely for a pending ready promise that resolves after the selected main widget switched', async () => {
        const harness = setup();
        const model = makeModel({ 1: [plotly(1, 2)] });
        const otherModel = makeModel({ 1: [plotly(5, 6)] });
        const readyEditor = new NotebookEditorWidget() as NotebookEditorWidget & { model?: any; ready?: Promise<any> };
        readyEditor.model = undefined;
        const delayed = deferred<any>();
        readyEditor.ready = delayed.promise;
        harness.shell.mainWidget = readyEditor;
        harness.shell.currentWidget = { id: 'nuke-tools-sidebar' };
        const pin = harness.registered.get(NOTEBOOK_COMMANDS.PIN_OUTPUT)!;
        const pending = pin.execute!();
        await settle();
        const otherEditor = new NotebookEditorWidget() as NotebookEditorWidget & { model: any };
        otherEditor.id = 'notebook:other';
        otherEditor.model = otherModel;
        harness.shell.mainWidget = otherEditor;
        delayed.resolve(model);
        expect(await pending).toBe(false);
        expect(harness.quickPickService.show).not.toHaveBeenCalled();
        expect(harness.resultsService.listPins()).toHaveLength(0);
    });

    it('rejects shape-compatible placeholders as selected main widgets', async () => {
        const harness = setup();
        const model = makeModel({ 1: [plotly(1, 2)] });
        harness.shell.mainWidget = {
            id: 'notebook:placeholder',
            model,
            getResourceUri: () => ({ toString: () => 'file:///workspace/demo.ipynb' })
        };
        harness.shell.currentWidget = harness.shell.mainWidget;
        const pin = harness.registered.get(NOTEBOOK_COMMANDS.PIN_OUTPUT)!;
        expect(await pin.execute!()).toBe(false);
        expect(harness.quickPickService.show).not.toHaveBeenCalled();
        expect(harness.resultsService.listPins()).toHaveLength(0);
    });

    it('refuses a picker selection when the model is removed while the picker is open', async () => {
        const harness = setup();
        const model = makeModel({ 1: [plotly(1, 2)] });
        activeEditor(harness, model);
        const pinSpy = vi.spyOn(harness.pinStore, 'pin');
        const pin = harness.registered.get(NOTEBOOK_COMMANDS.PIN_OUTPUT)!;
        harness.quickPickService.show.mockImplementationOnce(async (items: any[]) => {
            harness.resultsService.handleModelRemoved(model);
            return items[0];
        });
        expect(await pin.execute!()).toBe(false);
        expect(pinSpy).not.toHaveBeenCalled();
        expect(harness.messageService.warn).toHaveBeenCalledWith(STALE);
    });

    it('does not publish or activate a comparison when the model is removed during widget creation', async () => {
        const harness = setup();
        const model = makeModel({ 1: [plotly(1, 2), { ...plotly(3, 4), outputId: 'out-chart-2' }] });
        activeEditor(harness, model);
        const compare = harness.registered.get(NOTEBOOK_COMMANDS.COMPARE_OUTPUTS)!;
        harness.quickPickService.show.mockImplementationOnce(async (items: any[]) =>
            items.find((item) => item.value.outputId === 'out-chart')
        );
        harness.quickPickService.show.mockImplementationOnce(async (items: any[]) =>
            items.find((item) => item.value.outputId === 'out-chart-2')
        );
        harness.widgetManager.getOrCreateWidget.mockImplementationOnce(async () => {
            harness.resultsService.handleModelRemoved(model);
            return harness.widget;
        });
        expect(await compare.execute!()).toBe(false);
        expect(harness.resultsService.getCurrentComparison()).toBeUndefined();
        expect(harness.shell.activateWidget).not.toHaveBeenCalled();
        expect(harness.messageService.warn).toHaveBeenCalledWith(STALE);
    });

    it('restores the invoker element when a picker is cancelled', async () => {
        const harness = setup();
        activeEditor(harness, makeModel({ 1: [plotly(1, 2)] }));
        const focus = vi.fn();
        const invoker = { isConnected: true, focus };
        const originalDocument = (globalThis as any).document;
        (globalThis as any).document = { activeElement: invoker };
        try {
            const pin = harness.registered.get(NOTEBOOK_COMMANDS.PIN_OUTPUT)!;
            harness.quickPickService.show.mockResolvedValueOnce(undefined);
            expect(await pin.execute!()).toBe(false);
            expect(focus).toHaveBeenCalledTimes(1);
            expect(harness.pinStore.list()).toHaveLength(0);
        } finally {
            (globalThis as any).document = originalDocument;
        }
    });
});

describe('NotebookResultsClipboard', () => {
    it('returns false when navigator.clipboard is unavailable and true when guarded write succeeds', async () => {
        const originalNavigator = (globalThis as any).navigator;
        try {
            Object.defineProperty(globalThis, 'navigator', { value: undefined, configurable: true });
            const clipboard = new NotebookResultsClipboard();
            expect(await clipboard.writeText('hello')).toBe(false);
            Object.defineProperty(globalThis, 'navigator', {
                value: { clipboard: { writeText: async () => undefined } },
                configurable: true
            });
            expect(await clipboard.writeText('hello')).toBe(true);
            Object.defineProperty(globalThis, 'navigator', {
                value: {
                    clipboard: {
                        writeText: async () => {
                            throw new Error('denied');
                        }
                    }
                },
                configurable: true
            });
            expect(await clipboard.writeText('hello')).toBe(false);
        } finally {
            Object.defineProperty(globalThis, 'navigator', { value: originalNavigator, configurable: true });
        }
    });
});
