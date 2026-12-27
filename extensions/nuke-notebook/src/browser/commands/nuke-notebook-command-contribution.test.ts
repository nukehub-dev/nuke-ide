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

vi.mock('@theia/core/lib/browser', () => ({
    ApplicationShell: class ApplicationShell {},
    WidgetManager: class WidgetManager {}
}));
vi.mock('@theia/core/lib/common/message-service', () => ({ MessageService: class MessageService {} }));
vi.mock('@theia/core/lib/common/quick-pick-service', () => ({ QuickPickService: Symbol('QuickPickService') }));
vi.mock('@theia/workspace/lib/browser', () => ({ WorkspaceService: class WorkspaceService {} }));
vi.mock('@theia/notebook/lib/browser/notebook-open-handler', () => ({ NotebookOpenHandler: class NotebookOpenHandler {} }));
vi.mock('@theia/notebook/lib/browser/service/notebook-service', () => ({ NotebookService: class NotebookService {} }));
vi.mock('@theia/notebook/lib/browser/service/notebook-model-resolver-service', () => ({
    NotebookModelResolverService: class NotebookModelResolverService {}
}));
vi.mock('@theia/notebook/lib/browser/service/notebook-editor-widget-service', () => ({
    NotebookEditorWidgetService: class NotebookEditorWidgetService {}
}));
vi.mock('nuke-core/lib/browser/services', () => ({ EnvironmentActionsHelper: class EnvironmentActionsHelper {} }));
vi.mock('nuke-core/lib/browser/commands/nuke-core-commands', () => ({
    NukeCoreCommands: {
        CREATE_ENVIRONMENT: { id: 'nuke.core.createEnvironment', label: 'Nuke: Create Environment' }
    }
}));
vi.mock('../notebook-session-service', () => ({ NotebookSessionService: class NotebookSessionService {} }));
vi.mock('../kernel/kernel-controller', () => ({ NotebookKernelController: class NotebookKernelController {} }));

import { URI } from '@theia/core/lib/common';
import { CommonMenus } from '@theia/core/lib/browser/common-menus';
import type { NotebookReadiness, PythonTargetRef, TargetedInstallPlan } from 'nuke-core/lib/common/python-target-protocol';
import { NOTEBOOK_COMMANDS } from '../../common/notebook-commands';
import { NOTEBOOK_COMMAND_LABELS, NOTEBOOK_RESERVED_RESULT_KEYS, NOTEBOOK_UX_COMMAND_KEYS } from '../ux/notebook-command-labels';
import { NukeNotebookCommandContribution } from './nuke-notebook-command-contribution';

const NOW = 1_700_000_000_000;

const TARGET_A: PythonTargetRef = {
    id: 'conda:a',
    kind: 'conda',
    displayName: 'alpha',
    displayPath: '/opt/envs/alpha/bin/python',
    pythonVersion: '3.13.1',
    revision: 'rev-a'
};
const TARGET_B: PythonTargetRef = {
    id: 'venv:b',
    kind: 'venv',
    displayName: 'beta',
    displayPath: '/workspace/.venv/beta/bin/python',
    pythonVersion: '3.12.4',
    revision: 'rev-b'
};

function ready(target: PythonTargetRef, state: NotebookReadiness['state'] = 'ready', message?: string): NotebookReadiness {
    return {
        targetId: target.id,
        revision: target.revision,
        state,
        target,
        missingPackages: state === 'needsInstall' ? ['ipykernel'] : [],
        versionMismatches: [],
        ...(message ? { message } : {})
    };
}

function installPlan(target: PythonTargetRef): TargetedInstallPlan {
    return {
        targetId: target.id,
        revision: target.revision,
        missingPackages: ['ipykernel'],
        commands: [
            {
                label: 'Install (pip): ipykernel',
                command: '/opt/envs/alpha/bin/python -m pip install ipykernel',
                cwd: '/workspace'
            }
        ],
        skipped: []
    };
}

interface FakeNotebook {
    uri: URI;
    model: {
        uri: URI;
        cells: Array<Record<string, unknown>>;
        getCellByHandle(handle: number): Record<string, unknown> | undefined;
    };
    widget: Record<string, unknown>;
    viewModel: {
        selectedCell?: Record<string, unknown>;
        setSelectedCell: ReturnType<typeof vi.fn>;
    };
}

function createNotebook(options?: {
    uri?: string;
    id?: string;
    cells?: Array<Record<string, unknown>>;
    selectedHandle?: number;
}): FakeNotebook {
    const uri = new URI(options?.uri ?? 'file:///workspace/demo.ipynb');
    const cells = (
        options?.cells ?? [{ handle: 1, cellKind: 2, language: 'python', source: 'x = 1', outputs: [], internalMetadata: {} }]
    ).map((cell) => ({ ...cell }));
    const viewModel = {
        selectedCell: cells.find((cell) => cell.handle === options?.selectedHandle),
        setSelectedCell: vi.fn((cell: Record<string, unknown>, _scroll?: boolean) => {
            viewModel.selectedCell = cell;
        })
    };
    const model = {
        uri,
        cells,
        getCellByHandle: (handle: number) => cells.find((cell) => cell.handle === handle)
    };
    const widget = { id: options?.id ?? 'notebook:1', model, viewModel, getResourceUri: () => uri };
    return { uri, model, widget, viewModel };
}

function createHarness(active?: FakeNotebook) {
    const handlers = new Map<string, { command: { id: string; label?: string; category?: string }; handler: { execute: () => unknown } }>();
    const commandRegistry = {
        getCommand: vi.fn((id: string) => (id === 'nuke.core.createEnvironment' ? { id } : undefined)),
        executeCommand: vi.fn(async () => undefined),
        registerCommand: vi.fn((command: { id: string; label?: string; category?: string }, handler: { execute: () => unknown }) => {
            handlers.set(command.id, { command, handler });
        })
    };
    const session = {
        listTargetsWithReadiness: vi.fn(
            async (): Promise<Array<{ target: PythonTargetRef; selected: boolean; readiness: NotebookReadiness }>> => [
                { target: TARGET_A, selected: true, readiness: ready(TARGET_A) }
            ]
        ),
        getTargetReadiness: vi.fn(async (target: PythonTargetRef) => ready(target)),
        invalidateTargetReadiness: vi.fn(),
        resolveInstallTarget: vi.fn(async () => TARGET_A),
        prepareInstall: vi.fn(async (target: PythonTargetRef) => installPlan(target)),
        selectTargetForNotebook: vi.fn(async (_uri: URI, _target: PythonTargetRef, _options: unknown) => ({ ok: true })),
        interruptNotebook: vi.fn(async () => ({ ok: true })),
        restartNotebook: vi.fn(async () => ({ ok: true, generation: 2 })),
        shutdownNotebook: vi.fn(async () => ({ ok: true })),
        listSessions: vi.fn(() => []),
        getSessionState: vi.fn((): Record<string, unknown> | undefined => undefined),
        executeCellsFromKernel: vi.fn(async () => undefined)
    };
    const kernelFor = (target: PythonTargetRef) => ({ id: target.id, targetId: target.id, targetRevision: target.revision, target });
    const kernel = kernelFor(TARGET_B);
    const kernelController = {
        refreshKernels: vi.fn(async () => undefined),
        getKernelForTarget: vi.fn((id: string) => (id === TARGET_A.id ? kernelFor(TARGET_A) : id === TARGET_B.id ? kernel : undefined)),
        selectKernelForNotebook: vi.fn(async (k: typeof kernel, model: FakeNotebook['model'], options: unknown) =>
            session.selectTargetForNotebook(model.uri, k.target, options)
        )
    };
    const confirmInstall = vi.fn(async () => false);
    const notebookOpenHandler = { open: vi.fn(async (_uri: URI, _options?: unknown) => undefined) };
    const messageService = {
        info: vi.fn(async (_message: string, ..._actions: string[]) => undefined),
        warn: vi.fn(async (_message: string, ..._actions: string[]) => undefined),
        error: vi.fn(async (_message: string, ..._actions: string[]) => undefined)
    };
    const quickPick = {
        show: vi.fn(async (_items: unknown, _options?: unknown): Promise<unknown> => undefined)
    };
    const creationService = {
        createUntitledNotebook: vi.fn(async () => undefined)
    };
    const workspaceRoot = { resource: new URI('file:///workspace') };
    const workspaceService = { tryGetRoots: vi.fn(() => [workspaceRoot]) };
    const envActions = {
        runInstallerInTerminal: vi.fn(async (_options: unknown): Promise<boolean> => true),
        runCommandInTerminal: vi.fn(async (_options: unknown): Promise<boolean> => true),
        parseCommandString: vi.fn((command: string) => command.split(/\s+/).filter(Boolean))
    };
    const shell = {
        currentWidget: active?.widget as unknown,
        mainWidget: undefined as unknown,
        getCurrentWidget: function (area: string): unknown {
            if (area !== 'main') {
                return undefined;
            }
            return this.mainWidget !== undefined ? this.mainWidget : this.currentWidget;
        }
    };
    const contribution = new NukeNotebookCommandContribution();
    Object.assign(contribution as unknown as Record<string, unknown>, {
        confirmNotebookSupportInstall: confirmInstall,
        shell,
        session,
        kernelController,
        notebookService: {
            getNotebookEditorModel: vi.fn((uri: URI) => {
                const selected = (shell.mainWidget as FakeNotebook['widget'] | undefined)?.model as FakeNotebook['model'] | undefined;
                return selected?.uri.toString() === uri.toString()
                    ? selected
                    : active?.uri.toString() === uri.toString()
                      ? active.model
                      : undefined;
            })
        },
        notebookEditorWidgetService: { focusedEditor: undefined, currentEditor: undefined },
        notebookOpenHandler,
        commandRegistry,
        messageService,
        quickPick,
        creationService,
        workspaceService,
        envActions,
        now: () => NOW
    });
    contribution.registerCommands(commandRegistry as never);
    const run = async (id: string) => {
        const entry = handlers.get(id);
        if (!entry) {
            throw new Error(`Command not registered: ${id}`);
        }
        return entry.handler.execute();
    };
    return {
        contribution,
        handlers,
        confirmInstall,
        run,
        shell,
        commandRegistry,
        session: session as unknown as Record<string, ReturnType<typeof vi.fn>>,
        kernelController,
        kernel,
        notebookOpenHandler,
        messageService,
        quickPick,
        creationService,
        workspaceRoot,
        workspaceService,
        envActions
    };
}

function isTargetItem(item: unknown, targetId: string): boolean {
    if (!item || typeof item !== 'object' || !('value' in item)) {
        return false;
    }
    const value = (item as { value?: { kind?: string; target?: PythonTargetRef } }).value;
    return value?.kind === 'target' && value.target?.id === targetId;
}

function isActionItem(item: unknown, kind: string): boolean {
    if (!item || typeof item !== 'object' || !('value' in item)) {
        return false;
    }
    const value = (item as { value?: { kind?: string } }).value;
    return value?.kind === kind;
}

function pickTarget(targetId: string): (items: unknown) => Promise<unknown> {
    return async (items) => (items as unknown[]).find((item) => isTargetItem(item, targetId));
}

function pickAction(kind: string): (items: unknown) => Promise<unknown> {
    return async (items) => (items as unknown[]).find((item) => isActionItem(item, kind));
}

function pickValue(value: string, label?: string): (items: unknown) => Promise<unknown> {
    return async (items) =>
        (items as Array<{ value?: unknown; label?: string }>).find(
            (item) => item && item.value === value && (!label || item.label === label)
        );
}

function pickLabel(label: string): (items: unknown) => Promise<unknown> {
    return async (items) => (items as Array<{ label?: string }>).find((item) => item && item.label === label);
}

describe('NukeNotebookCommandContribution', () => {
    it('registers UX commands with exact labels and reserves results/output commands for the results workflow', () => {
        const harness = createHarness();
        const ids = Array.from(harness.handlers.keys());
        expect(ids).toEqual(NOTEBOOK_UX_COMMAND_KEYS.map((key) => NOTEBOOK_COMMANDS[key]));
        const expectedLabels: Record<string, string> = {
            [NOTEBOOK_COMMANDS.NEW_JUPYTER_NOTEBOOK]: 'New Jupyter Notebook',
            [NOTEBOOK_COMMANDS.CHOOSE_ENVIRONMENT]: 'Choose Notebook Environment',
            [NOTEBOOK_COMMANDS.OPEN_IN_JUPYTERLAB]: 'Open in JupyterLab',
            [NOTEBOOK_COMMANDS.USE_WORKSPACE_ENVIRONMENT]: 'Use Workspace Environment',
            [NOTEBOOK_COMMANDS.INSTALL_SUPPORT]: 'Install Notebook Support',
            [NOTEBOOK_COMMANDS.RESTART]: 'Restart Notebook Kernel',
            [NOTEBOOK_COMMANDS.INTERRUPT]: 'Interrupt Notebook',
            [NOTEBOOK_COMMANDS.SHUTDOWN]: 'Shutdown Notebook Session',
            [NOTEBOOK_COMMANDS.SHOW_SESSIONS]: 'Show Notebook Sessions',
            [NOTEBOOK_COMMANDS.TOGGLE_OUTLINE]: 'Toggle Notebook Outline',
            [NOTEBOOK_COMMANDS.JUMP_TO_FAILURE]: 'Jump to Failure',
            [NOTEBOOK_COMMANDS.JUMP_TO_RUNNING]: 'Jump to Running',
            [NOTEBOOK_COMMANDS.NEXT_ERROR]: 'Next Error',
            [NOTEBOOK_COMMANDS.PREVIOUS_ERROR]: 'Previous Error',
            [NOTEBOOK_COMMANDS.RUN_SECTION]: 'Run Notebook Section'
        };
        for (const [id, label] of Object.entries(expectedLabels)) {
            expect(harness.handlers.get(id)?.command.label).toBe(label);
            expect(harness.handlers.get(id)?.command.category).toBe('Nuke Notebook');
        }
        const reserved = NOTEBOOK_RESERVED_RESULT_KEYS.map((key) => NOTEBOOK_COMMANDS[key]);
        for (const reservedId of reserved) {
            expect(ids).not.toContain(reservedId);
            expect(harness.handlers.has(reservedId)).toBe(false);
        }
        expect(harness.handlers.get(NOTEBOOK_COMMANDS.NEW_JUPYTER_NOTEBOOK)?.command.label).toBe(
            NOTEBOOK_COMMAND_LABELS.NEW_JUPYTER_NOTEBOOK
        );
    });

    it('registers New Jupyter Notebook in the File/New menu', () => {
        const actions: Array<{ path: string[]; commandId: string; label?: string; order?: string }> = [];
        const contribution = new NukeNotebookCommandContribution();
        contribution.registerMenus({
            registerMenuAction: (path: string[], action: { commandId: string; label?: string; order?: string }) => {
                actions.push({ path, ...action });
            }
        } as never);
        expect(actions).toEqual([
            {
                path: CommonMenus.FILE_NEW_TEXT,
                commandId: NOTEBOOK_COMMANDS.NEW_JUPYTER_NOTEBOOK,
                label: 'New Jupyter Notebook',
                order: 'a2'
            }
        ]);
    });

    it('creates an untitled notebook through the built-in provider without writing a file', async () => {
        const harness = createHarness();
        await harness.run(NOTEBOOK_COMMANDS.NEW_JUPYTER_NOTEBOOK);

        expect(harness.creationService.createUntitledNotebook).toHaveBeenCalledTimes(1);
        expect(harness.creationService.createUntitledNotebook).toHaveBeenCalledWith();
        expect(harness.notebookOpenHandler.open).not.toHaveBeenCalled();
        expect(harness.messageService.error).not.toHaveBeenCalled();
    });

    it('reports a bounded error when untitled notebook creation fails', async () => {
        const harness = createHarness();
        harness.creationService.createUntitledNotebook.mockRejectedValueOnce(new Error('serializer unavailable'));
        await harness.run(NOTEBOOK_COMMANDS.NEW_JUPYTER_NOTEBOOK);
        expect(harness.messageService.error).toHaveBeenCalledTimes(1);
        const message = harness.messageService.error.mock.calls[0][0] as string;
        expect(message).toContain('Could not create a new notebook.');
        expect(message).toContain('serializer unavailable');
    });

    it('targets the selected main-area notebook while keyboard focus is in the Nuke Tools sidebar', async () => {
        const notebook = createNotebook();
        const harness = createHarness(notebook);
        harness.shell.currentWidget = { id: 'nuke-tools-sidebar', label: 'Nuke Tools' };
        harness.shell.mainWidget = notebook.widget;
        harness.session.listTargetsWithReadiness.mockResolvedValueOnce([
            { target: TARGET_A, selected: true, readiness: ready(TARGET_A) },
            { target: TARGET_B, selected: false, readiness: ready(TARGET_B) }
        ]);
        harness.quickPick.show.mockImplementationOnce(pickTarget(TARGET_B.id) as never);
        await harness.run(NOTEBOOK_COMMANDS.CHOOSE_ENVIRONMENT);
        expect(harness.session.selectTargetForNotebook).toHaveBeenCalledWith(notebook.uri, TARGET_B, { confirmSwitch: false });
        expect(harness.kernelController.selectKernelForNotebook).toHaveBeenCalledWith(harness.kernel, notebook.model, {
            confirmSwitch: false
        });
    });

    it('never falls back to stale focused/current notebook caches when the selected main widget is not that notebook', async () => {
        const notebook = createNotebook({ id: 'notebook:file:///workspace/demo.ipynb' });
        const harness = createHarness(notebook);
        (harness.contribution as unknown as Record<string, unknown>).notebookEditorWidgetService = {
            focusedEditor: notebook.widget,
            currentEditor: notebook.widget
        };
        for (const mainWidget of [{ id: 'file:///workspace/script.py' }, { id: 'terminal-1' }]) {
            harness.shell.currentWidget = notebook.widget;
            harness.shell.mainWidget = mainWidget;
            await harness.run(NOTEBOOK_COMMANDS.CHOOSE_ENVIRONMENT);
        }
        expect(harness.messageService.info).toHaveBeenCalledWith('Open a notebook to choose its Python environment.');
        expect(harness.session.listTargetsWithReadiness).not.toHaveBeenCalled();
        expect(harness.session.selectTargetForNotebook).not.toHaveBeenCalled();
    });

    it('routes same-name split notebooks by selected main widget identity instead of a stale focused editor', async () => {
        const notebookA = createNotebook({
            uri: 'file:///workspace/a/result.ipynb',
            id: 'notebook:file:///workspace/a/result.ipynb'
        });
        const notebookB = createNotebook({
            uri: 'file:///workspace/b/result.ipynb',
            id: 'notebook:file:///workspace/b/result.ipynb:1700000000000'
        });
        const harness = createHarness(notebookA);
        (harness.contribution as unknown as Record<string, unknown>).notebookEditorWidgetService = {
            focusedEditor: notebookA.widget,
            currentEditor: notebookA.widget
        };
        harness.shell.currentWidget = { id: 'nuke-tools-sidebar' };
        harness.shell.mainWidget = notebookB.widget;
        const listTargets = [
            { target: TARGET_A, selected: true, readiness: ready(TARGET_A) },
            { target: TARGET_B, selected: false, readiness: ready(TARGET_B) }
        ];
        harness.session.listTargetsWithReadiness.mockResolvedValue(listTargets);
        harness.quickPick.show.mockImplementation(pickTarget(TARGET_B.id) as never);
        await harness.run(NOTEBOOK_COMMANDS.CHOOSE_ENVIRONMENT);
        expect(harness.session.selectTargetForNotebook).toHaveBeenLastCalledWith(notebookB.uri, TARGET_B, { confirmSwitch: false });

        harness.session.selectTargetForNotebook.mockClear();
        harness.shell.mainWidget = notebookA.widget;
        await harness.run(NOTEBOOK_COMMANDS.CHOOSE_ENVIRONMENT);
        expect(harness.session.selectTargetForNotebook).toHaveBeenLastCalledWith(notebookA.uri, TARGET_B, { confirmSwitch: false });
    });

    it('shows bounded info messages and performs no session side effects without an active notebook', async () => {
        const harness = createHarness();
        await harness.run(NOTEBOOK_COMMANDS.CHOOSE_ENVIRONMENT);
        await harness.run(NOTEBOOK_COMMANDS.OPEN_IN_JUPYTERLAB);
        await harness.run(NOTEBOOK_COMMANDS.INSTALL_SUPPORT);
        await harness.run(NOTEBOOK_COMMANDS.RESTART);
        await harness.run(NOTEBOOK_COMMANDS.INTERRUPT);
        await harness.run(NOTEBOOK_COMMANDS.SHUTDOWN);
        await harness.run(NOTEBOOK_COMMANDS.TOGGLE_OUTLINE);
        await harness.run(NOTEBOOK_COMMANDS.JUMP_TO_FAILURE);
        await harness.run(NOTEBOOK_COMMANDS.RUN_SECTION);
        expect(harness.messageService.info).toHaveBeenCalledTimes(9);
        expect(harness.session.listTargetsWithReadiness).not.toHaveBeenCalled();
        expect(harness.session.selectTargetForNotebook).not.toHaveBeenCalled();
        expect(harness.session.interruptNotebook).not.toHaveBeenCalled();
        expect(harness.session.restartNotebook).not.toHaveBeenCalled();
        expect(harness.session.shutdownNotebook).not.toHaveBeenCalled();
        expect(harness.session.executeCellsFromKernel).not.toHaveBeenCalled();
    });

    it('opens a saved notebook in JupyterLab through a terminal command and guides on unsaved notebooks', async () => {
        const notebook = createNotebook();
        const harness = createHarness(notebook);
        await harness.run(NOTEBOOK_COMMANDS.OPEN_IN_JUPYTERLAB);
        expect(harness.envActions.runCommandInTerminal).toHaveBeenCalledWith({
            title: 'JupyterLab — demo.ipynb',
            cwd: '/workspace',
            args: ['jupyter', 'lab', '/workspace/demo.ipynb']
        });

        const untitled = createNotebook({ uri: 'untitled:/Untitled-notebook-1.ipynb' });
        const untitledHarness = createHarness(untitled);
        await untitledHarness.run(NOTEBOOK_COMMANDS.OPEN_IN_JUPYTERLAB);
        expect(untitledHarness.envActions.runCommandInTerminal).not.toHaveBeenCalled();
        expect(untitledHarness.messageService.warn).toHaveBeenCalledWith('Save this notebook to a file before opening it in JupyterLab.');
    });

    describe('environment picker', () => {
        it('selects a ready target without confirmation, then synchronizes the stock kernel selection', async () => {
            const notebook = createNotebook();
            const harness = createHarness(notebook);
            harness.session.listTargetsWithReadiness.mockResolvedValueOnce([
                { target: TARGET_A, selected: true, readiness: ready(TARGET_A) },
                { target: TARGET_B, selected: false, readiness: ready(TARGET_B) }
            ]);
            harness.quickPick.show.mockImplementationOnce(pickTarget(TARGET_B.id) as never);
            await harness.run(NOTEBOOK_COMMANDS.CHOOSE_ENVIRONMENT);

            const pickerItems = harness.quickPick.show.mock.calls[0][0] as unknown as Array<Record<string, unknown>>;
            expect(harness.quickPick.show.mock.calls[0][1]).toEqual({
                placeholder: 'Select Python environment for this notebook',
                activeItem: expect.objectContaining({ label: 'alpha' })
            });
            expect(pickerItems.some((item) => item.value && isActionItem(item, 'refresh'))).toBe(true);
            expect(pickerItems.some((item) => item.value && isActionItem(item, 'create'))).toBe(true);
            expect(harness.session.selectTargetForNotebook).toHaveBeenCalledWith(notebook.uri, TARGET_B, {
                confirmSwitch: false
            });
            expect(harness.kernelController.getKernelForTarget).toHaveBeenCalledWith(TARGET_B.id);
            expect(harness.kernelController.selectKernelForNotebook).toHaveBeenCalledWith(harness.kernel, notebook.model, {
                confirmSwitch: false
            });
        });

        it('leaves everything unchanged when the picker is cancelled', async () => {
            const harness = createHarness(createNotebook());
            harness.quickPick.show.mockResolvedValueOnce(undefined);
            await harness.run(NOTEBOOK_COMMANDS.CHOOSE_ENVIRONMENT);
            expect(harness.session.selectTargetForNotebook).not.toHaveBeenCalled();
            expect(harness.kernelController.selectKernelForNotebook).not.toHaveBeenCalled();
            expect(harness.session.prepareInstall).not.toHaveBeenCalled();
        });

        it('re-lists with refresh on Refresh and runs the Core Create Environment action', async () => {
            const harness = createHarness(createNotebook());
            harness.session.listTargetsWithReadiness.mockResolvedValue([{ target: TARGET_A, selected: true, readiness: ready(TARGET_A) }]);
            harness.quickPick.show
                .mockImplementationOnce(pickAction('refresh') as never)
                .mockImplementationOnce(pickAction('create') as never)
                .mockResolvedValueOnce(undefined);
            await harness.run(NOTEBOOK_COMMANDS.CHOOSE_ENVIRONMENT);
            expect(harness.session.listTargetsWithReadiness.mock.calls.map((call) => call[0])).toEqual([
                { refresh: false },
                { refresh: true },
                { refresh: true }
            ]);
            expect(harness.commandRegistry.executeCommand).toHaveBeenCalledWith('nuke.core.createEnvironment');
            expect(harness.session.selectTargetForNotebook).not.toHaveBeenCalled();
        });

        it('confirms switching a live session and keeps the old target when rejected', async () => {
            const notebook = createNotebook();
            const harness = createHarness(notebook);
            harness.session.getSessionState.mockReturnValue({
                target: TARGET_A,
                session: { sessionId: 's1', generation: 1 },
                status: 'ready'
            });
            harness.session.listTargetsWithReadiness.mockResolvedValue([
                { target: TARGET_A, selected: true, readiness: ready(TARGET_A) },
                { target: TARGET_B, selected: false, readiness: ready(TARGET_B) }
            ]);
            harness.quickPick.show
                .mockImplementationOnce(pickTarget(TARGET_B.id) as never)
                .mockImplementationOnce(pickLabel('Cancel') as never);
            await harness.run(NOTEBOOK_COMMANDS.CHOOSE_ENVIRONMENT);
            expect(harness.quickPick.show.mock.calls[1][1]).toEqual({
                placeholder: 'Switch environment for this notebook? Variables will be lost.'
            });
            const confirmItems = harness.quickPick.show.mock.calls[1][0] as unknown as Array<{ detail?: string }>;
            expect(confirmItems.some((item) => (item.detail ?? '').includes('clears variables'))).toBe(true);
            expect(harness.session.selectTargetForNotebook).not.toHaveBeenCalled();

            harness.quickPick.show
                .mockImplementationOnce(pickTarget(TARGET_B.id) as never)
                .mockImplementationOnce(pickLabel('Switch Environment') as never);
            harness.session.selectTargetForNotebook.mockResolvedValueOnce({
                ok: false,
                error: {
                    code: 'denied',
                    message: 'Switching notebook environments requires confirmation.',
                    retryable: false,
                    terminal: true
                }
            });
            await harness.run(NOTEBOOK_COMMANDS.CHOOSE_ENVIRONMENT);
            expect(harness.session.selectTargetForNotebook).toHaveBeenCalledWith(notebook.uri, TARGET_B, {
                confirmSwitch: true
            });
            expect(harness.messageService.warn).toHaveBeenCalledWith('Switching notebook environments requires confirmation.');
            expect(harness.kernelController.selectKernelForNotebook).toHaveBeenCalledOnce();

            harness.quickPick.show
                .mockImplementationOnce(pickTarget(TARGET_B.id) as never)
                .mockImplementationOnce(pickLabel('Switch Environment') as never);
            await harness.run(NOTEBOOK_COMMANDS.CHOOSE_ENVIRONMENT);
            expect(harness.kernelController.selectKernelForNotebook).toHaveBeenCalled();
        });

        it('explains unsupported and unavailable targets with no install option', async () => {
            for (const state of ['unsupported', 'unavailable'] as const) {
                const notebook = createNotebook();
                const harness = createHarness(notebook);
                const message = state === 'unsupported' ? 'Python 3.8 is not supported.' : 'Interpreter disappeared.';
                harness.session.listTargetsWithReadiness.mockResolvedValueOnce([
                    { target: TARGET_A, selected: true, readiness: ready(TARGET_A, state, message) }
                ]);
                harness.quickPick.show.mockImplementationOnce(pickTarget(TARGET_A.id) as never).mockResolvedValueOnce(undefined);
                await harness.run(NOTEBOOK_COMMANDS.CHOOSE_ENVIRONMENT);
                const options = harness.quickPick.show.mock.calls[1][0] as unknown as Array<{ label: string }>;
                expect(options.map((option) => option.label)).toEqual(['Choose another environment', 'Cancel']);
                expect(harness.messageService.warn.mock.calls[0][0]).toContain(TARGET_A.displayPath);
                expect(harness.messageService.warn.mock.calls[0][0]).toContain(message);
                expect(harness.session.prepareInstall).not.toHaveBeenCalled();
                expect(harness.session.selectTargetForNotebook).not.toHaveBeenCalled();
            }
        });

        it('offers explicit installation for needsInstall and selects the target only after it becomes ready', async () => {
            const notebook = createNotebook();
            const harness = createHarness(notebook);
            harness.session.listTargetsWithReadiness.mockResolvedValueOnce([
                { target: TARGET_A, selected: true, readiness: ready(TARGET_A, 'needsInstall', 'Missing packages: ipykernel.') }
            ]);
            harness.session.prepareInstall.mockResolvedValueOnce(installPlan(TARGET_A));
            harness.session.getTargetReadiness.mockResolvedValueOnce(ready(TARGET_A));
            harness.quickPick.show
                .mockImplementationOnce(pickTarget(TARGET_A.id) as never)
                .mockImplementationOnce(pickValue('install') as never);
            harness.confirmInstall.mockResolvedValueOnce(true);
            await harness.run(NOTEBOOK_COMMANDS.CHOOSE_ENVIRONMENT);

            const notReadyOptions = harness.quickPick.show.mock.calls[1][0] as unknown as Array<{ label: string }>;
            expect(notReadyOptions[0].label).toBe('Install notebook support');
            expect(harness.confirmInstall).toHaveBeenCalledWith(expect.objectContaining({ missingPackages: ['ipykernel'] }));
            expect(harness.envActions.parseCommandString).toHaveBeenCalledWith('/opt/envs/alpha/bin/python -m pip install ipykernel');
            expect(harness.envActions.runInstallerInTerminal).toHaveBeenCalledWith({
                title: 'Install (pip): ipykernel',
                cwd: '/workspace',
                args: ['/opt/envs/alpha/bin/python', '-m', 'pip', 'install', 'ipykernel']
            });
            expect(harness.session.getTargetReadiness).toHaveBeenCalledWith(TARGET_A, { force: true });
            expect(harness.session.invalidateTargetReadiness).toHaveBeenCalledWith(TARGET_A);
            expect(harness.session.selectTargetForNotebook).toHaveBeenCalledWith(notebook.uri, TARGET_A, {
                confirmSwitch: false
            });
            expect(harness.messageService.info).toHaveBeenCalledWith('Notebook support is ready in alpha.');
        });

        it('does not switch or start a kernel when not-ready flow is cancelled or chooses another environment', async () => {
            const harness = createHarness(createNotebook());
            harness.session.listTargetsWithReadiness.mockResolvedValue([
                { target: TARGET_A, selected: true, readiness: ready(TARGET_A, 'needsInstall') }
            ]);
            harness.quickPick.show
                .mockImplementationOnce(pickTarget(TARGET_A.id) as never)
                .mockImplementationOnce(pickLabel('Cancel') as never);
            await harness.run(NOTEBOOK_COMMANDS.CHOOSE_ENVIRONMENT);
            expect(harness.session.prepareInstall).not.toHaveBeenCalled();
            expect(harness.session.selectTargetForNotebook).not.toHaveBeenCalled();

            harness.quickPick.show
                .mockImplementationOnce(pickTarget(TARGET_A.id) as never)
                .mockImplementationOnce(pickLabel('Choose another environment') as never)
                .mockResolvedValueOnce(undefined);
            await harness.run(NOTEBOOK_COMMANDS.CHOOSE_ENVIRONMENT);
            expect(harness.session.prepareInstall).not.toHaveBeenCalled();
            expect(harness.session.selectTargetForNotebook).not.toHaveBeenCalled();
        });
    });

    it('allows another selection while an installer failure notification is still open', async () => {
        const h = createHarness(createNotebook());
        h.session.listTargetsWithReadiness.mockResolvedValueOnce([
            { target: TARGET_A, selected: true, readiness: ready(TARGET_A, 'needsInstall', 'Missing packages: ipykernel.') }
        ]);
        h.quickPick.show
            .mockImplementationOnce(pickTarget(TARGET_A.id) as never)
            .mockImplementationOnce(pickValue('install') as never)
            .mockResolvedValueOnce(undefined);
        h.confirmInstall.mockResolvedValueOnce(true);
        h.envActions.runInstallerInTerminal.mockResolvedValueOnce(false);
        h.messageService.error.mockReturnValueOnce(new Promise<never>(() => {}));
        await h.run(NOTEBOOK_COMMANDS.CHOOSE_ENVIRONMENT);
        expect(h.messageService.error).toHaveBeenCalledWith(expect.stringContaining('installation failed'));
        await h.run(NOTEBOOK_COMMANDS.CHOOSE_ENVIRONMENT);
        expect(h.quickPick.show).toHaveBeenCalledTimes(3);
    });

    it('joins an in-flight selection when execution requests a kernel for the same model', async () => {
        const h = createHarness(createNotebook());
        let release!: () => void;
        const block = new Promise<void>((resolve) => {
            release = resolve;
        });
        h.quickPick.show.mockImplementationOnce(pickTarget(TARGET_A.id) as never);
        h.kernelController.selectKernelForNotebook.mockImplementationOnce(async () => {
            await block;
            return { ok: true };
        });
        const choice = h.run(NOTEBOOK_COMMANDS.CHOOSE_ENVIRONMENT);
        await vi.waitFor(() => expect(h.kernelController.selectKernelForNotebook).toHaveBeenCalledOnce());
        const execution = h.run(NOTEBOOK_COMMANDS.CHOOSE_ENVIRONMENT);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(h.quickPick.show).toHaveBeenCalledOnce();
        release();
        await Promise.all([choice, execution]);
        await h.run(NOTEBOOK_COMMANDS.CHOOSE_ENVIRONMENT);
        expect(h.quickPick.show).toHaveBeenCalledTimes(2);
    });

    it('refreshes a cached kernel with the same id before binding the selected revision', async () => {
        const h = createHarness(createNotebook());
        const old = { ...h.kernel, targetId: TARGET_A.id, targetRevision: 'old' };
        h.kernelController.getKernelForTarget.mockReturnValueOnce(old);
        h.quickPick.show.mockImplementationOnce(pickTarget(TARGET_A.id) as never);
        await h.run(NOTEBOOK_COMMANDS.CHOOSE_ENVIRONMENT);
        expect(h.kernelController.refreshKernels).toHaveBeenCalledOnce();
        expect(h.session.selectTargetForNotebook).toHaveBeenCalledOnce();
        expect(h.session.selectTargetForNotebook).toHaveBeenCalledWith(expect.anything(), TARGET_A, { confirmSwitch: false });
    });

    it('refuses a stale registration if refreshing cannot find the selected revision', async () => {
        const h = createHarness(createNotebook());
        h.kernelController.getKernelForTarget.mockReturnValue({ ...h.kernel, targetId: TARGET_A.id, targetRevision: 'old' });
        h.quickPick.show.mockImplementationOnce(pickTarget(TARGET_A.id) as never);
        await h.run(NOTEBOOK_COMMANDS.CHOOSE_ENVIRONMENT);
        expect(h.session.selectTargetForNotebook).not.toHaveBeenCalled();
        expect(h.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('changed during selection'));
    });

    it('rejects an environment replaced during package review', async () => {
        const h = createHarness(createNotebook());
        h.confirmInstall.mockResolvedValueOnce(true);
        h.session.resolveInstallTarget.mockResolvedValueOnce({ ...TARGET_A, revision: 'changed' });
        await h.run(NOTEBOOK_COMMANDS.INSTALL_SUPPORT);
        expect(h.envActions.runInstallerInTerminal).not.toHaveBeenCalled();
    });
    it('asks for selection again after installation changes the conda revision', async () => {
        const h = createHarness(createNotebook());
        h.confirmInstall.mockResolvedValueOnce(true);
        h.session.resolveInstallTarget.mockResolvedValueOnce(TARGET_A).mockResolvedValueOnce({ ...TARGET_A, revision: 'changed' });
        await h.run(NOTEBOOK_COMMANDS.INSTALL_SUPPORT);
        expect(h.envActions.runInstallerInTerminal).toHaveBeenCalledOnce();
        expect(h.session.selectTargetForNotebook).not.toHaveBeenCalled();
        expect(h.quickPick.show).toHaveBeenCalledOnce();
    });

    it('requires an updated selection on stale startup but supports recovery after transport loss', async () => {
        const h = createHarness(createNotebook());
        h.session.getSessionState.mockReturnValue({ target: TARGET_A, targetConfirmed: true, error: { code: 'staleTarget' } });
        await h.run(NOTEBOOK_COMMANDS.RESTART);
        expect(h.quickPick.show).not.toHaveBeenCalled();
        expect(h.messageService.info).toHaveBeenCalledWith(expect.stringContaining('updated environment'));
        h.session.getSessionState.mockReturnValue({ target: TARGET_A, targetConfirmed: true, error: { code: 'transportLost' } });
        h.quickPick.show.mockImplementationOnce(pickLabel('Restart Notebook Kernel') as never);
        await h.run(NOTEBOOK_COMMANDS.RESTART);
        expect(h.session.restartNotebook).toHaveBeenCalledOnce();
    });
    describe('install support', () => {
        it('reports an already ready environment without asking for installation', async () => {
            const h = createHarness(createNotebook());
            h.session.prepareInstall.mockResolvedValueOnce({ ...installPlan(TARGET_A), commands: [], missingPackages: [] });
            await h.run(NOTEBOOK_COMMANDS.INSTALL_SUPPORT);
            expect(h.messageService.info).toHaveBeenCalledWith(expect.stringContaining('already installed'));
            expect(h.confirmInstall).not.toHaveBeenCalled();
        });
        it('cancels without running terminals or re-probing', async () => {
            const notebook = createNotebook();
            const harness = createHarness(notebook);
            harness.session.getSessionState.mockReturnValue({ target: TARGET_A });
            harness.session.prepareInstall.mockResolvedValueOnce(installPlan(TARGET_A));
            harness.quickPick.show.mockImplementationOnce(pickLabel('Cancel') as never);
            await harness.run(NOTEBOOK_COMMANDS.INSTALL_SUPPORT);
            expect(harness.envActions.runInstallerInTerminal).not.toHaveBeenCalled();
            expect(harness.session.getTargetReadiness).not.toHaveBeenCalled();
            expect(harness.session.invalidateTargetReadiness).not.toHaveBeenCalled();
        });

        it('shows an error and runs nothing when the plan has no commands', async () => {
            const harness = createHarness(createNotebook());
            harness.session.getSessionState.mockReturnValue({ target: TARGET_A });
            harness.session.prepareInstall.mockResolvedValueOnce({ ...installPlan(TARGET_A), commands: [] });
            await harness.run(NOTEBOOK_COMMANDS.INSTALL_SUPPORT);
            expect(harness.quickPick.show).not.toHaveBeenCalled();
            expect(harness.envActions.runInstallerInTerminal).not.toHaveBeenCalled();
            const message = harness.messageService.error.mock.calls[0][0] as string;
            expect(message).toContain('No install commands');
            expect(message).toContain('remains editable');
        });

        it('suppresses duplicate concurrent terminal installs for the same request key', async () => {
            const harness = createHarness(createNotebook());
            harness.session.getSessionState.mockReturnValue({ target: TARGET_A });
            harness.session.prepareInstall.mockResolvedValue(installPlan(TARGET_A));
            harness.session.getTargetReadiness.mockResolvedValue(ready(TARGET_A));
            harness.confirmInstall.mockResolvedValue(true);
            let release!: (value: boolean) => void;
            const terminal = new Promise<boolean>((resolve) => {
                release = resolve;
            });
            harness.envActions.runInstallerInTerminal.mockReturnValueOnce(terminal);

            const first = harness.run(NOTEBOOK_COMMANDS.INSTALL_SUPPORT);
            await vi.waitFor(() => expect(harness.envActions.runInstallerInTerminal).toHaveBeenCalledTimes(1));
            await harness.run(NOTEBOOK_COMMANDS.INSTALL_SUPPORT);
            expect(harness.envActions.runInstallerInTerminal).toHaveBeenCalledTimes(1);
            expect(harness.messageService.info).toHaveBeenCalledWith('Notebook support installation is already running for alpha.');
            release(true);
            await first;
            expect(harness.session.getTargetReadiness).toHaveBeenCalledTimes(1);
            expect(harness.session.getTargetReadiness).toHaveBeenCalledWith(TARGET_A, { force: true });
            expect(harness.session.invalidateTargetReadiness).toHaveBeenCalledWith(TARGET_A);
            expect(harness.messageService.info).toHaveBeenCalledWith('Notebook support is ready in alpha.');
        });

        it('re-probes exactly the target after failure and warns when packages remain missing', async () => {
            const harness = createHarness(createNotebook());
            harness.session.getSessionState.mockReturnValue({ target: TARGET_A });
            harness.session.prepareInstall.mockResolvedValueOnce(installPlan(TARGET_A));
            harness.session.getTargetReadiness.mockResolvedValueOnce(ready(TARGET_A, 'needsInstall', 'Missing packages: ipykernel.'));
            harness.confirmInstall.mockResolvedValueOnce(true);
            harness.envActions.runInstallerInTerminal.mockResolvedValueOnce(false);
            await harness.run(NOTEBOOK_COMMANDS.INSTALL_SUPPORT);
            expect(harness.session.getTargetReadiness).toHaveBeenCalledWith(TARGET_A, { force: true });
            expect(harness.session.invalidateTargetReadiness).toHaveBeenCalledWith(TARGET_A);
            expect(harness.session.selectTargetForNotebook).not.toHaveBeenCalled();
            const message = harness.messageService.error.mock.calls[0][0] as string;
            expect(message).toContain('failed or was cancelled for alpha');
            expect(message).toContain('Install notebook support');
        });

        it('warns when commands succeed but readiness is still not ready', async () => {
            const harness = createHarness(createNotebook());
            harness.session.getSessionState.mockReturnValue({ target: TARGET_A });
            harness.session.prepareInstall.mockResolvedValueOnce(installPlan(TARGET_A));
            harness.session.getTargetReadiness.mockResolvedValueOnce(ready(TARGET_A, 'unavailable', 'gone'));
            harness.confirmInstall.mockResolvedValueOnce(true);
            await harness.run(NOTEBOOK_COMMANDS.INSTALL_SUPPORT);
            expect(harness.envActions.runInstallerInTerminal).toHaveBeenCalledTimes(1);
            expect(harness.messageService.warn.mock.calls[0][0]).toContain('still reports: Unavailable — gone');
        });
    });

    describe('workspace environment and lifecycle', () => {
        it('selects the workspace target when there is no live session', async () => {
            const notebook = createNotebook();
            const harness = createHarness(notebook);
            harness.session.listTargetsWithReadiness.mockResolvedValueOnce([
                { target: TARGET_A, selected: true, readiness: ready(TARGET_A) },
                { target: TARGET_B, selected: false, readiness: ready(TARGET_B) }
            ]);
            await harness.run(NOTEBOOK_COMMANDS.USE_WORKSPACE_ENVIRONMENT);
            expect(harness.quickPick.show).not.toHaveBeenCalled();
            expect(harness.session.selectTargetForNotebook).toHaveBeenCalledWith(notebook.uri, TARGET_A, {
                confirmSwitch: false
            });
        });

        it('pins a live notebook unless the workspace switch is confirmed', async () => {
            const notebook = createNotebook();
            const harness = createHarness(notebook);
            harness.session.getSessionState.mockReturnValue({
                target: TARGET_B,
                session: { sessionId: 's1', generation: 1 },
                status: 'ready'
            });
            harness.session.listTargetsWithReadiness.mockResolvedValue([{ target: TARGET_A, selected: true, readiness: ready(TARGET_A) }]);
            harness.quickPick.show.mockImplementationOnce(pickLabel('Cancel') as never);
            await harness.run(NOTEBOOK_COMMANDS.USE_WORKSPACE_ENVIRONMENT);
            expect(harness.session.selectTargetForNotebook).not.toHaveBeenCalled();

            harness.quickPick.show.mockImplementationOnce(pickLabel('Switch Environment') as never);
            await harness.run(NOTEBOOK_COMMANDS.USE_WORKSPACE_ENVIRONMENT);
            expect(harness.session.selectTargetForNotebook).toHaveBeenCalledWith(notebook.uri, TARGET_A, {
                confirmSwitch: true
            });
        });

        it('reports when the notebook already uses the workspace environment', async () => {
            const harness = createHarness(createNotebook());
            harness.session.listTargetsWithReadiness.mockResolvedValueOnce([
                { target: TARGET_A, selected: true, readiness: ready(TARGET_A) }
            ]);
            harness.session.getSessionState.mockReturnValue({ target: TARGET_A });
            await harness.run(NOTEBOOK_COMMANDS.USE_WORKSPACE_ENVIRONMENT);
            expect(harness.messageService.info).toHaveBeenCalledWith('This notebook already uses alpha.');
            expect(harness.session.selectTargetForNotebook).not.toHaveBeenCalled();
        });

        it('interrupts and shows bounded errors', async () => {
            const notebook = createNotebook();
            const harness = createHarness(notebook);
            await harness.run(NOTEBOOK_COMMANDS.INTERRUPT);
            expect(harness.session.interruptNotebook).toHaveBeenCalledWith(notebook.uri);
            expect(harness.messageService.error).not.toHaveBeenCalled();

            harness.session.interruptNotebook.mockResolvedValueOnce({
                ok: false,
                error: {
                    code: 'busy',
                    message: 'The notebook session is busy.',
                    retryable: true,
                    terminal: false
                }
            });
            await harness.run(NOTEBOOK_COMMANDS.INTERRUPT);
            expect(harness.messageService.error).toHaveBeenCalledWith('The notebook session is busy.');
        });

        it('requires explicit confirmation before restarting and reports generation on success', async () => {
            const notebook = createNotebook();
            const harness = createHarness(notebook);
            harness.session.getSessionState.mockReturnValue({
                target: TARGET_A,
                session: { sessionId: 's1', generation: 1 },
                status: 'ready'
            });
            harness.quickPick.show.mockImplementationOnce(pickLabel('Cancel') as never);
            await harness.run(NOTEBOOK_COMMANDS.RESTART);
            expect(harness.session.restartNotebook).not.toHaveBeenCalled();

            harness.quickPick.show.mockImplementationOnce(pickLabel('Restart Notebook Kernel') as never);
            await harness.run(NOTEBOOK_COMMANDS.RESTART);
            expect(harness.session.restartNotebook).toHaveBeenCalledWith(notebook.uri, true);
            expect(harness.messageService.info).toHaveBeenCalledWith('Notebook kernel restarted (generation 2).');

            harness.quickPick.show.mockImplementationOnce(pickLabel('Restart Notebook Kernel') as never);
            harness.session.restartNotebook.mockResolvedValueOnce({
                ok: false,
                error: {
                    code: 'kernelExited',
                    message: 'The Python kernel exited.',
                    retryable: true,
                    terminal: true
                }
            });
            await harness.run(NOTEBOOK_COMMANDS.RESTART);
            expect(harness.messageService.error).toHaveBeenCalledWith('The Python kernel exited.');
        });

        it('confirms before shutdown and leaves the session alive on cancel', async () => {
            const notebook = createNotebook();
            const harness = createHarness(notebook);
            harness.session.getSessionState.mockReturnValue({
                target: TARGET_A,
                session: { sessionId: 's1', generation: 1 },
                status: 'ready'
            });
            harness.quickPick.show.mockImplementationOnce(pickLabel('Cancel') as never);
            await harness.run(NOTEBOOK_COMMANDS.SHUTDOWN);
            expect(harness.session.shutdownNotebook).not.toHaveBeenCalled();

            harness.quickPick.show.mockImplementationOnce(pickLabel('Shutdown Notebook Session') as never);
            await harness.run(NOTEBOOK_COMMANDS.SHUTDOWN);
            expect(harness.session.shutdownNotebook).toHaveBeenCalledWith(notebook.uri);
            expect(harness.messageService.info).toHaveBeenCalledWith('Notebook session shut down.');
        });
    });

    describe('session list', () => {
        it('reports when there are no caller sessions', async () => {
            const harness = createHarness(createNotebook());
            harness.session.listSessions.mockReturnValueOnce([]);
            await harness.run(NOTEBOOK_COMMANDS.SHOW_SESSIONS);
            expect(harness.messageService.info).toHaveBeenCalledWith('No active notebook sessions.');
            expect(harness.quickPick.show).not.toHaveBeenCalled();
        });

        it('formats caller sessions, disambiguates duplicate basenames and focuses or shuts down via second-level actions', async () => {
            const harness = createHarness(createNotebook());
            harness.session.listSessions.mockReturnValue([
                {
                    notebookUri: 'file:///workspace/a/notes.ipynb',
                    notebookName: 'notes.ipynb',
                    status: 'busy',
                    startedAt: NOW - 65_000,
                    interpreterDisplay: 'alpha · Python 3.13.1 (/opt/envs/alpha/bin/python)',
                    targetDisplayName: 'alpha'
                },
                {
                    notebookUri: 'file:///workspace/b/notes.ipynb',
                    notebookName: 'notes.ipynb',
                    status: 'ready',
                    startedAt: NOW - 5_000
                }
            ]);
            harness.quickPick.show
                .mockImplementationOnce(pickLabel('notes.ipynb') as never) // first row matches label; focus test uses first row
                .mockImplementationOnce(pickLabel('Shutdown') as never);
            await harness.run(NOTEBOOK_COMMANDS.SHOW_SESSIONS);
            const sessionItems = harness.quickPick.show.mock.calls[0][0] as unknown as Array<{
                label: string;
                description?: string;
                detail?: string;
            }>;
            expect(sessionItems).toHaveLength(2);
            expect(sessionItems[0].description).toBe('Running · 1m 5s · a/notes.ipynb');
            expect(sessionItems[1].description).toBe('Ready · 5s · b/notes.ipynb');
            expect(sessionItems[0].detail).toContain('alpha · Python 3.13.1');
            expect(harness.session.shutdownNotebook).toHaveBeenCalledTimes(1);
            expect(harness.session.shutdownNotebook.mock.calls[0][0].toString()).toBe('file:///workspace/a/notes.ipynb');

            harness.quickPick.show
                .mockImplementationOnce(async (items: unknown) => (items as Array<{ label?: string }>)[0])
                .mockImplementationOnce(pickLabel('Focus') as never);
            await harness.run(NOTEBOOK_COMMANDS.SHOW_SESSIONS);
            expect(harness.notebookOpenHandler.open.mock.calls[0][0].toString()).toBe('file:///workspace/a/notes.ipynb');
            expect(harness.notebookOpenHandler.open.mock.calls[0][1]).toEqual({ notebookType: 'jupyter-notebook' });
        });

        it('leaves a session untouched when the action picker is cancelled', async () => {
            const harness = createHarness(createNotebook());
            harness.session.listSessions.mockReturnValue([
                {
                    notebookUri: 'file:///workspace/demo.ipynb',
                    notebookName: 'demo.ipynb',
                    status: 'ready',
                    startedAt: NOW - 1_000
                }
            ]);
            harness.quickPick.show
                .mockImplementationOnce(async (items: unknown) => (items as Array<unknown>)[0])
                .mockResolvedValueOnce(undefined);
            await harness.run(NOTEBOOK_COMMANDS.SHOW_SESSIONS);
            expect(harness.session.shutdownNotebook).not.toHaveBeenCalled();
            expect(harness.notebookOpenHandler.open).not.toHaveBeenCalled();
        });
    });

    describe('outline and navigation', () => {
        const outlineCells = [
            { handle: 1, cellKind: 1, language: 'markdown', source: '# Setup', outputs: [], internalMetadata: {} },
            { handle: 2, cellKind: 2, language: 'python', source: 'a = 1', outputs: [], internalMetadata: {} },
            {
                handle: 3,
                cellKind: 2,
                language: 'python',
                source: 'b = 2',
                outputs: [],
                internalMetadata: { lastRunSuccess: false }
            },
            { handle: 4, cellKind: 1, language: 'markdown', source: '# Next', outputs: [], internalMetadata: {} },
            { handle: 5, cellKind: 2, language: 'python', source: 'c = 3', outputs: [], internalMetadata: {} }
        ];

        it('shows nested outline rows and navigates to a cell without executing it', async () => {
            const notebook = createNotebook({ cells: outlineCells });
            const harness = createHarness(notebook);
            harness.session.getSessionState.mockReturnValue({
                target: TARGET_A,
                status: 'ready',
                activeCellHandles: [],
                queuedCellHandles: []
            });
            harness.quickPick.show.mockImplementationOnce(async (items: unknown) => {
                return (items as Array<{ label?: string }>).find((item) => (item.label ?? '').includes('Setup'));
            });
            await harness.run(NOTEBOOK_COMMANDS.TOGGLE_OUTLINE);
            const outlineItems = harness.quickPick.show.mock.calls[0][0] as unknown as Array<{ label: string }>;
            expect(outlineItems.map((item) => item.label)).toEqual([
                '▾ Setup',
                '  a = 1',
                '  b = 2',
                '▾ Next',
                '  c = 3',
                'Outline view',
                'Collapse all headings',
                'Expand all headings'
            ]);
            expect(notebook.viewModel.setSelectedCell).toHaveBeenCalledWith(notebook.model.cells[0], true);
            expect(harness.session.executeCellsFromKernel).not.toHaveBeenCalled();
        });

        it('jumps to failure and running cells and steps between errors without running anything', async () => {
            const notebook = createNotebook({ cells: outlineCells, selectedHandle: 3 });
            const harness = createHarness(notebook);
            harness.session.getSessionState.mockReturnValue({
                target: TARGET_A,
                status: 'busy',
                activeCellHandles: [2],
                queuedCellHandles: []
            });
            await harness.run(NOTEBOOK_COMMANDS.JUMP_TO_FAILURE);
            expect(notebook.viewModel.setSelectedCell).toHaveBeenLastCalledWith(notebook.model.cells[2], true);

            await harness.run(NOTEBOOK_COMMANDS.JUMP_TO_RUNNING);
            expect(notebook.viewModel.setSelectedCell).toHaveBeenLastCalledWith(notebook.model.cells[1], true);

            // From a code cell before the failure, Next Error advances to the failed cell.
            notebook.viewModel.selectedCell = notebook.model.cells[1];
            await harness.run(NOTEBOOK_COMMANDS.NEXT_ERROR);
            expect(notebook.viewModel.setSelectedCell).toHaveBeenLastCalledWith(notebook.model.cells[2], true);

            // From a cell after the failure, Previous Error moves back to it.
            notebook.viewModel.selectedCell = notebook.model.cells[4];
            await harness.run(NOTEBOOK_COMMANDS.PREVIOUS_ERROR);
            expect(notebook.viewModel.setSelectedCell).toHaveBeenLastCalledWith(notebook.model.cells[2], true);

            expect(harness.session.executeCellsFromKernel).not.toHaveBeenCalled();
        });

        it('reports when there is no failed or running cell to jump to', async () => {
            const notebook = createNotebook({
                cells: [outlineCells[0], outlineCells[1]],
                selectedHandle: 2
            });
            const harness = createHarness(notebook);
            harness.session.getSessionState.mockReturnValue({
                target: TARGET_A,
                status: 'ready',
                activeCellHandles: [],
                queuedCellHandles: []
            });
            await harness.run(NOTEBOOK_COMMANDS.JUMP_TO_FAILURE);
            await harness.run(NOTEBOOK_COMMANDS.JUMP_TO_RUNNING);
            expect(harness.messageService.info).toHaveBeenCalledWith('No failed cell was found in this notebook.');
            expect(harness.messageService.info).toHaveBeenCalledWith('No cell is currently running.');
            expect(notebook.viewModel.setSelectedCell).not.toHaveBeenCalled();
        });

        it('runs only the resolved section snapshot for Run Notebook Section', async () => {
            const notebook = createNotebook({ cells: outlineCells, selectedHandle: 3 });
            const harness = createHarness(notebook);
            await harness.run(NOTEBOOK_COMMANDS.RUN_SECTION);
            expect(harness.session.executeCellsFromKernel).toHaveBeenCalledWith(notebook.uri, [2, 3]);

            // Selecting a Markdown cell with no preceding heading does not run anything.
            const noHeading = createNotebook({
                cells: [
                    { handle: 1, cellKind: 1, language: 'markdown', source: 'Intro text', outputs: [], internalMetadata: {} },
                    outlineCells[1]
                ],
                selectedHandle: 1
            });
            const noHeadingHarness = createHarness(noHeading);
            await noHeadingHarness.run(NOTEBOOK_COMMANDS.RUN_SECTION);
            expect(noHeadingHarness.session.executeCellsFromKernel).not.toHaveBeenCalled();
            expect(noHeadingHarness.messageService.info).toHaveBeenCalledWith(
                'Place the cursor in a code cell or under a Markdown heading to run a section.'
            );
        });
    });
});
