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

vi.mock('@theia/core/lib/browser/shell/application-shell', () => ({ ApplicationShell: class ApplicationShell {} }));
vi.mock('@theia/core/lib/common/message-service', () => ({ MessageService: class MessageService {} }));
vi.mock('@theia/core/lib/common/quick-pick-service', () => ({ QuickPickValue: {} }));
vi.mock('@theia/core/lib/browser/quick-input', () => ({
    QuickPickService: Symbol('QuickPickService'),
    QuickInputService: Symbol('QuickInputService')
}));
vi.mock('@theia/editor/lib/browser', () => ({
    EditorManager: class EditorManager {},
    EditorWidget: class EditorWidget {},
    EDITOR_CONTEXT_MENU: ['editor_context_menu']
}));
vi.mock('@theia/workspace/lib/browser/workspace-service', () => ({ WorkspaceService: class WorkspaceService {} }));
vi.mock('@theia/workspace/lib/browser/workspace-trust-service', () => ({
    WorkspaceTrustService: class WorkspaceTrustService {}
}));
vi.mock('@theia/filesystem/lib/browser/file-service', () => ({ FileService: class FileService {} }));
vi.mock('@theia/markers/lib/browser', () => ({ ProblemManager: class ProblemManager {} }));
vi.mock('@theia/terminal/lib/browser/base/terminal-service', () => ({ TerminalService: Symbol('TerminalService') }));
vi.mock('@theia/core/lib/browser/shell/tab-bar-toolbar', () => ({
    TabBarToolbarContribution: Symbol('TabBarToolbarContribution'),
    TabBarToolbarRegistry: class TabBarToolbarRegistry {}
}));
vi.mock('nuke-core/lib/browser/services', () => ({
    NukeCoreService: class NukeCoreService {},
    EnvironmentActionsHelper: class EnvironmentActionsHelper {}
}));
vi.mock('nuke-core/lib/browser/nuke-core-menus', () => ({ NukeMenus: { TOOLS: ['main', '7_tools'] } }));
vi.mock('../nuke-python-frontend-service', () => ({ NukePythonFrontendService: class NukePythonFrontendService {} }));
vi.mock('../nuke-python-output-controller', () => ({ NukePythonOutputController: class NukePythonOutputController {} }));
vi.mock('../nuke-python-preferences', () => ({ NukePythonPreferences: Symbol('NukePythonPreferences') }));
vi.mock('../intelligence/nuke-python-language-server-controller', () => ({
    NukePythonLanguageServerController: class NukePythonLanguageServerController {}
}));

import URI from '@theia/core/lib/common/uri';
import type { NukeEnvironment } from 'nuke-core/lib/common/nuke-core-protocol';
import type { PythonTargetRef } from 'nuke-core/lib/common/python-target-protocol';
import type { PythonOutputEvent } from '../../common/nuke-python-protocol';
import { NUKE_PYTHON_COMMANDS, NukePythonCommandContribution } from './nuke-python-command-contribution';

const TARGET: PythonTargetRef = {
    id: 'target-1',
    kind: 'venv',
    displayName: 'Project venv',
    displayPath: '/workspace/.venv/bin/python',
    revision: 'rev-1'
};

const VENV: NukeEnvironment = {
    name: 'project',
    pythonPath: '/workspace/.venv/bin/python',
    envPath: '/workspace/.venv',
    type: 'venv',
    isActive: true
};

const CONDA: NukeEnvironment = {
    name: 'conda',
    pythonPath: '/opt/conda/envs/conda/bin/python',
    envPath: '/opt/conda/envs/conda',
    type: 'conda'
};

interface HarnessState {
    source: string;
    languageId: string;
    version: number;
    dirty: boolean;
    fileExists: boolean;
    filePath: string;
    selection: {
        start: { line: number; character: number };
        end: { line: number; character: number };
        direction: 'ltr';
    };
    hasEditor: boolean;
}

function createDocument(state: HarnessState) {
    const getLines = () => state.source.split('\n');
    const document = {
        languageId: state.languageId,
        get version() {
            return state.version;
        },
        get dirty() {
            return state.dirty;
        },
        get lineCount() {
            return getLines().length;
        },
        getText: vi.fn((range?: { start: { line: number; character: number }; end: { line: number; character: number } }) => {
            if (!range) {
                return state.source;
            }
            const lines = getLines();
            if (range.start.line === range.end.line) {
                return (lines[range.start.line] ?? '').slice(range.start.character, range.end.character);
            }
            const parts = [(lines[range.start.line] ?? '').slice(range.start.character)];
            for (let index = range.start.line + 1; index < range.end.line; index += 1) {
                parts.push(lines[index] ?? '');
            }
            parts.push((lines[range.end.line] ?? '').slice(0, range.end.character));
            return parts.join('\n');
        }),
        getLineContent: vi.fn((lineNumber: number) => getLines()[lineNumber - 1] ?? ''),
        positionAt: vi.fn((offset: number) => {
            const before = state.source.slice(0, offset);
            const lines = before.split('\n');
            return { line: lines.length - 1, character: lines[lines.length - 1].length };
        })
    };
    return document;
}

function createEditorWidget(state: HarnessState) {
    const document = createDocument(state);
    const editor = {
        uri: new URI(`file://${state.filePath}`),
        document,
        get selection() {
            return state.selection;
        },
        replaceText: vi.fn(async () => true),
        executeEdits: vi.fn(() => true)
    };
    const saveable = {
        get dirty() {
            return state.dirty;
        },
        save: vi.fn(async () => {
            state.dirty = false;
            state.fileExists = true;
        })
    };
    return { editor, saveable, isDisposed: false };
}

function createHarness(options: Partial<HarnessState> = {}) {
    const state: HarnessState = {
        source: 'x=1\n',
        languageId: 'python',
        version: 3,
        dirty: false,
        fileExists: true,
        filePath: '/workspace/app.py',
        selection: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 }, direction: 'ltr' },
        hasEditor: true,
        ...options
    };
    const editorWidget = createEditorWidget(state);
    let selectedMain: unknown = state.hasEditor ? editorWidget : undefined;
    const editorManager = {
        currentEditor: state.hasEditor ? editorWidget : undefined,
        activeEditor: state.hasEditor ? editorWidget : undefined,
        all: state.hasEditor ? [editorWidget] : []
    };
    const shell = {
        getCurrentWidget: vi.fn((area: string) => (area === 'main' ? selectedMain : undefined))
    };
    const setMainWidget = (widget: unknown): void => {
        selectedMain = widget;
    };
    const messageService = {
        info: vi.fn(async () => undefined),
        warn: vi.fn(async () => undefined),
        error: vi.fn(async () => undefined)
    };
    const quickPick = { show: vi.fn() };
    const quickInput = { input: vi.fn() };
    const fileService = {
        resolve: vi.fn(async () => {
            if (!state.fileExists) {
                throw new Error('missing');
            }
            return { isFile: true };
        })
    };
    const workspaceService = {
        roots: Promise.resolve([{ resource: { path: { fsPath: () => '/workspace' } } }]),
        tryGetRoots: () => [{ resource: { path: { fsPath: () => '/workspace' } } }]
    };
    const workspaceTrustService = { getWorkspaceTrust: vi.fn(async (): Promise<boolean | undefined> => true) };
    const nukeCore = {
        listPythonTargets: vi.fn(async (): Promise<any> => ({ targets: [TARGET], selectedTargetId: TARGET.id })),
        resolvePythonTarget: vi.fn(async (): Promise<any> => ({ target: TARGET })),
        listEnvironments: vi.fn(async (): Promise<any> => [CONDA, VENV]),
        getSelectedEnvironment: vi.fn(async (): Promise<any> => VENV),
        getPythonCommand: vi.fn(async (): Promise<any> => VENV.pythonPath)
    };
    const outputListeners: ((event: any) => void)[] = [];
    const exitListeners: ((event: any) => void)[] = [];
    const frontend = {
        runFile: vi.fn(async (): Promise<any> => ({ ok: true, runId: 'run-1' })),
        startRepl: vi.fn(async (): Promise<any> => ({ ok: true, replId: 'repl-1' })),
        executeRepl: vi.fn(async (): Promise<any> => ({ ok: true })),
        stop: vi.fn(async (): Promise<any> => ({ ok: true, stopped: [] })),
        formatSource: vi.fn(async (): Promise<any> => ({ ok: true, changed: false })),
        lintSource: vi.fn(async (): Promise<any> => ({ ok: true, diagnostics: [] })),
        discoverTests: vi.fn(async (): Promise<any> => ({ ok: true, tests: [] })),
        runTests: vi.fn(async (): Promise<any> => ({ ok: true, events: [], exitCode: 0 })),
        onOutput: vi.fn((listener: (event: any) => void) => {
            outputListeners.push(listener);
            return { dispose: () => undefined };
        }),
        onExit: vi.fn((listener: (event: any) => void) => {
            exitListeners.push(listener);
            return { dispose: () => undefined };
        })
    };
    const outputController = {
        handleOutput: vi.fn(),
        handleExit: vi.fn(),
        appendSystemLine: vi.fn(),
        appendText: vi.fn(),
        reveal: vi.fn(),
        clear: vi.fn()
    };
    const problemManager = { setMarkers: vi.fn() };
    const terminal = {
        start: vi.fn(async () => 1),
        sendText: vi.fn()
    };
    const terminalService = {
        newTerminal: vi.fn(async () => terminal),
        open: vi.fn(async () => undefined)
    };
    const environmentActions = { openEnvTerminal: vi.fn(async () => undefined) };
    const preferences = { 'nuke.python.arguments': ['--flag', 'two words'] };
    const languageServerController = {
        start: vi.fn(async (): Promise<any> => ({ ok: true, session: { sessionId: 'session-1', serverName: 'basedpyright' } })),
        stop: vi.fn(async (): Promise<any> => ({ ok: true, stopped: true, sessionId: 'session-1' })),
        getStatus: vi.fn(async (): Promise<any> => ({
            ok: true,
            status: { state: 'running', serverName: 'basedpyright', openDocuments: 1 }
        }))
    };
    const contribution = new NukePythonCommandContribution();
    Object.assign(contribution as unknown as Record<string, unknown>, {
        messageService,
        quickPick,
        quickInput,
        editorManager,
        shell,
        workspaceService,
        workspaceTrustService,
        fileService,
        nukeCore,
        frontend,
        outputController,
        preferences,
        problemManager,
        terminalService,
        environmentActions,
        languageServerController
    });
    const registeredCommands = new Map<string, { command: any; handler: any }>();
    contribution.registerCommands({
        registerCommand: (command: any, handler: any) => {
            registeredCommands.set(command.id, { command, handler });
            return { dispose: () => undefined };
        }
    } as never);
    const menuSubmenus: { path: string[]; label: string }[] = [];
    const menuActions: { path: string[]; item: any }[] = [];
    contribution.registerMenus({
        registerSubmenu: (path: string[], label: string) => {
            menuSubmenus.push({ path, label });
            return { dispose: () => undefined };
        },
        registerMenuAction: (path: string[], item: any) => {
            menuActions.push({ path, item });
            return { dispose: () => undefined };
        }
    } as never);
    const toolbarItems: any[] = [];
    contribution.registerToolbarItems({
        registerItem: (item: any) => {
            toolbarItems.push(item);
            return { dispose: () => undefined };
        }
    } as never);
    const run = async (key: keyof typeof NUKE_PYTHON_COMMANDS): Promise<void> => {
        const entry = registeredCommands.get(NUKE_PYTHON_COMMANDS[key].id);
        expect(entry).toBeDefined();
        await entry!.handler.execute();
    };
    return {
        contribution,
        state,
        editorWidget,
        editorManager,
        shell,
        setMainWidget,
        messageService,
        quickPick,
        quickInput,
        fileService,
        workspaceService,
        workspaceTrustService,
        nukeCore,
        frontend,
        outputController,
        problemManager,
        terminal,
        terminalService,
        environmentActions,
        preferences,
        registeredCommands,
        menuSubmenus,
        menuActions,
        toolbarItems,
        outputListeners,
        exitListeners,
        languageServerController,
        run
    };
}

describe('NukePythonCommandContribution', () => {
    it('registers all commands always and scopes visible menu/toolbar actions to python editors', () => {
        const harness = createHarness();
        expect([...harness.registeredCommands.keys()].sort()).toEqual(
            [
                'nuke.python.runFile',
                'nuke.python.runSelection',
                'nuke.python.openTerminal',
                'nuke.python.startRepl',
                'nuke.python.stop',
                'nuke.python.stopAll',
                'nuke.python.formatDocument',
                'nuke.python.lintDocument',
                'nuke.python.discoverTests',
                'nuke.python.runTests',
                'nuke.python.startLanguageServer',
                'nuke.python.stopLanguageServer',
                'nuke.python.showLanguageServerStatus'
            ].sort()
        );
        const runFile = harness.registeredCommands.get('nuke.python.runFile')!;
        expect(runFile.command).toMatchObject({ label: 'Run Python File', category: 'Nuke Python' });
        expect(harness.registeredCommands.get('nuke.python.startLanguageServer')!.command).toMatchObject({
            label: 'Start Python Language Server',
            category: 'Nuke Python'
        });
        expect(harness.menuSubmenus).toContainEqual({ path: ['main', '7_tools', '8_python'], label: 'Python' });
        const pythonMenuActions = harness.menuActions.filter((entry) => entry.path[2] === '8_python');
        expect(pythonMenuActions).toHaveLength(13);
        expect(
            pythonMenuActions
                .filter((entry) => entry.item.commandId.startsWith('nuke.python.') && entry.item.when === undefined)
                .map((entry) => entry.item.commandId)
        ).toHaveLength(13);
        expect(pythonMenuActions.every((entry) => entry.item.when === undefined)).toBe(true);
        const editorMenuActions = harness.menuActions.filter((entry) => entry.path[0] === 'editor_context_menu');
        expect(editorMenuActions.length).toBe(9);
        expect(editorMenuActions.every((entry) => entry.item.when === 'editorLangId == python')).toBe(true);
        expect(harness.toolbarItems.length).toBe(5);
        expect(harness.toolbarItems.every((item) => item.when === 'resourceLangId == python')).toBe(true);
    });

    it('runs the active Python file with configured structured arguments and output header', async () => {
        const harness = createHarness();
        await harness.run('runFile');
        expect(harness.workspaceTrustService.getWorkspaceTrust).toHaveBeenCalled();
        expect(harness.frontend.runFile).toHaveBeenCalledTimes(1);
        const request = (harness.frontend.runFile.mock.calls[0] as any[])[0];
        expect(request).toEqual({
            targetId: 'target-1',
            targetRevision: 'rev-1',
            scriptPath: '/workspace/app.py',
            args: ['--flag', 'two words'],
            cwd: '/workspace',
            workspaceRoot: '/workspace'
        });
        expect(harness.outputController.appendSystemLine).toHaveBeenCalledWith(expect.stringContaining('Project venv'));
        expect(harness.outputController.appendSystemLine).toHaveBeenCalledWith(expect.stringContaining('cwd: /workspace'));
        expect(harness.outputController.reveal).toHaveBeenCalled();

        await harness.run('stop');
        expect(harness.frontend.stop).toHaveBeenCalledWith({ id: 'run-1' });
    });

    it('prompts for dirty files and revalidates target/file after the prompt', async () => {
        const harness = createHarness({ dirty: true, fileExists: true });
        harness.quickPick.show.mockResolvedValue({ label: 'Run Saved Version', value: 'saved' });
        await harness.run('runFile');
        const items = harness.quickPick.show.mock.calls[0][0];
        expect(items.map((item: { label: string }) => item.label)).toEqual(['Save and Run', 'Run Saved Version', 'Cancel']);
        expect(harness.editorWidget.saveable.save).not.toHaveBeenCalled();
        expect(harness.frontend.runFile).toHaveBeenCalledTimes(1);
        expect(harness.nukeCore.resolvePythonTarget).toHaveBeenCalledTimes(2);

        const saveHarness = createHarness({ dirty: true, fileExists: false });
        saveHarness.quickPick.show.mockResolvedValue({ label: 'Save and Run', value: 'save' });
        await saveHarness.run('runFile');
        const saveItems = saveHarness.quickPick.show.mock.calls[0][0];
        expect(saveItems.map((item: { label: string }) => item.label)).toEqual(['Save and Run', 'Cancel']);
        expect(saveHarness.editorWidget.saveable.save).toHaveBeenCalledTimes(1);
        expect(saveHarness.frontend.runFile).toHaveBeenCalledTimes(1);

        const cancelHarness = createHarness({ dirty: true, fileExists: true });
        cancelHarness.quickPick.show.mockResolvedValue({ label: 'Cancel', value: 'cancel' });
        await cancelHarness.run('runFile');
        expect(cancelHarness.frontend.runFile).not.toHaveBeenCalled();

        const dismissHarness = createHarness({ dirty: true, fileExists: true });
        dismissHarness.quickPick.show.mockResolvedValue(undefined);
        await dismissHarness.run('runFile');
        expect(dismissHarness.frontend.runFile).not.toHaveBeenCalled();
    });

    it('rejects untitled, non-Python, notebook cells, untrusted workspaces, and missing/stale targets', async () => {
        const untitled = createHarness({ filePath: '/workspace/app.py' });
        untitled.editorWidget.editor.uri = new URI('untitled:Untitled-1');
        await untitled.run('runFile');
        expect(untitled.messageService.error).toHaveBeenCalledWith('Save the file as a .py file before running.');
        expect(untitled.frontend.runFile).not.toHaveBeenCalled();

        const nonPython = createHarness({ languageId: 'markdown' });
        await nonPython.run('runFile');
        expect(nonPython.messageService.error).toHaveBeenCalledWith('The active editor is not a Python document.');
        expect(nonPython.frontend.runFile).not.toHaveBeenCalled();

        const notebook = createHarness();
        notebook.editorWidget.editor.uri = new URI('vscode-notebook-cell:/workspace/a.ipynb#cell');
        await notebook.run('runFile');
        expect(notebook.messageService.error).toHaveBeenCalledWith('Notebook cells are handled by Nuke Notebook, not Nuke Python.');

        const noEditor = createHarness({ hasEditor: false });
        await noEditor.run('runFile');
        expect(noEditor.messageService.error).toHaveBeenCalledWith('Open a Python file first.');

        const untrusted = createHarness();
        untrusted.workspaceTrustService.getWorkspaceTrust.mockResolvedValue(false);
        await untrusted.run('runFile');
        expect(untrusted.messageService.error).toHaveBeenCalledWith(expect.stringContaining('trusted workspace'));
        expect(untrusted.nukeCore.listPythonTargets).not.toHaveBeenCalled();

        const noTarget = createHarness();
        noTarget.nukeCore.listPythonTargets.mockResolvedValue({ targets: [], selectedTargetId: undefined });
        await noTarget.run('runFile');
        expect(noTarget.messageService.error).toHaveBeenCalledWith(expect.stringContaining('Choose Environment'));
        expect(noTarget.frontend.runFile).not.toHaveBeenCalled();

        const stale = createHarness();
        stale.nukeCore.resolvePythonTarget.mockResolvedValue({ error: 'staleTarget', message: 'changed' });
        await stale.run('runFile');
        expect(stale.messageService.error).toHaveBeenCalledWith(expect.stringContaining('changed'));
        expect(stale.frontend.runFile).not.toHaveBeenCalled();
    });

    it('runs selections through a persistent REPL, preserves indentation, and restarts when lost', async () => {
        const source = 'first\n    indented = 1\nlast';
        const harness = createHarness({ source, filePath: '/workspace/app.py' });
        harness.state.selection = {
            start: { line: 1, character: 0 },
            end: { line: 1, character: 14 },
            direction: 'ltr'
        };
        await harness.run('runSelection');
        expect(harness.messageService.error).not.toHaveBeenCalled();
        expect(harness.frontend.startRepl).toHaveBeenCalledWith({
            targetId: 'target-1',
            targetRevision: 'rev-1',
            replId: expect.any(String),
            cwd: '/workspace',
            workspaceRoot: '/workspace'
        });
        expect(harness.frontend.executeRepl).toHaveBeenCalledWith({
            replId: 'repl-1',
            source: '    indented ='
        });
        const firstReplId = (harness.frontend.startRepl.mock.calls[0] as any[])[0].replId;

        harness.state.selection = {
            start: { line: 2, character: 0 },
            end: { line: 2, character: 0 },
            direction: 'ltr'
        };
        await harness.run('runSelection');
        expect(harness.frontend.startRepl).toHaveBeenCalledTimes(1);
        expect(harness.frontend.executeRepl).toHaveBeenLastCalledWith({ replId: 'repl-1', source: 'last' });

        harness.frontend.executeRepl.mockResolvedValueOnce({
            ok: false,
            error: { code: 'notFound', message: 'gone' }
        });
        harness.frontend.startRepl.mockResolvedValue({ ok: true, replId: 'repl-2' });
        await harness.run('runSelection');
        expect(harness.frontend.startRepl).toHaveBeenCalledTimes(2);
        expect((harness.frontend.startRepl.mock.calls[1] as any[])[0].replId).not.toBe(firstReplId);
        expect(harness.frontend.executeRepl).toHaveBeenLastCalledWith({ replId: 'repl-2', source: 'last' });

        const untrusted = createHarness();
        untrusted.workspaceTrustService.getWorkspaceTrust.mockResolvedValue(undefined as never);
        await untrusted.run('runSelection');
        expect(untrusted.frontend.startRepl).not.toHaveBeenCalled();

        const scratch = createHarness({ source: 'line' });
        scratch.state.selection = { start: { line: 0, character: 0 }, end: { line: 0, character: 4 }, direction: 'ltr' };
        await scratch.run('runSelection');
        expect(scratch.frontend.executeRepl).toHaveBeenCalledWith({ replId: 'repl-1', source: 'line' });

        const blank = createHarness({ source: '   ' });
        await blank.run('runSelection');
        expect(blank.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('Select Python code'));
        expect(blank.frontend.startRepl).not.toHaveBeenCalled();
    });

    it('starts a REPL and handles active/all stop with tracking cleanup', async () => {
        const harness = createHarness();
        await harness.run('startRepl');
        expect(harness.frontend.startRepl).toHaveBeenCalledWith({
            targetId: 'target-1',
            targetRevision: 'rev-1',
            replId: expect.any(String),
            cwd: '/workspace',
            workspaceRoot: '/workspace'
        });
        expect(harness.outputController.appendSystemLine).toHaveBeenCalledWith(expect.stringContaining('Python REPL started'));
        expect(harness.outputController.reveal).toHaveBeenCalled();

        await harness.run('stop');
        expect(harness.frontend.stop).toHaveBeenCalledWith({ id: 'repl-1' });
        await harness.run('stopAll');
        expect(harness.frontend.stop).toHaveBeenLastCalledWith({});
    });

    it('forwards backend output/exit events to the output controller and tracks active ids', async () => {
        const harness = createHarness();
        expect(harness.outputListeners.length).toBeGreaterThan(0);
        const event: PythonOutputEvent = {
            schema: 1,
            id: 'pytest-1',
            kind: 'pytest',
            stream: 'system',
            text: 'Running\n'
        };
        harness.outputListeners[0](event);
        expect(harness.outputController.handleOutput).toHaveBeenCalledWith(event);
        harness.exitListeners[0]({ schema: 1, id: 'pytest-1', kind: 'pytest', exitCode: 0 });
        expect(harness.outputController.handleExit).toHaveBeenCalled();
        await harness.run('stop');
        expect(harness.frontend.stop).toHaveBeenCalledWith({});
    });

    it('opens an activated terminal for the matched environment', async () => {
        const condaHarness = createHarness();
        condaHarness.nukeCore.getSelectedEnvironment.mockResolvedValue(CONDA);
        condaHarness.nukeCore.getPythonCommand.mockResolvedValue(CONDA.pythonPath);
        condaHarness.nukeCore.listEnvironments.mockResolvedValue([CONDA, VENV]);
        await condaHarness.run('openTerminal');
        expect(condaHarness.environmentActions.openEnvTerminal).toHaveBeenCalledWith(CONDA);

        const venvHarness = createHarness();
        await venvHarness.run('openTerminal');
        expect(venvHarness.environmentActions.openEnvTerminal).not.toHaveBeenCalled();
        expect(venvHarness.terminalService.newTerminal).toHaveBeenCalledWith(
            expect.objectContaining({ title: 'Python (project)', cwd: '/workspace' })
        );
        expect(venvHarness.terminal.start).toHaveBeenCalled();
        expect(venvHarness.terminalService.open).toHaveBeenCalledWith(venvHarness.terminal, { mode: 'reveal' });
        expect(venvHarness.terminal.sendText).toHaveBeenCalledWith(expect.stringContaining('bin/activate'));

        const noMatch = createHarness();
        noMatch.nukeCore.listEnvironments.mockResolvedValue([]);
        noMatch.nukeCore.getSelectedEnvironment.mockResolvedValue(undefined);
        noMatch.nukeCore.getPythonCommand.mockResolvedValue(undefined);
        await noMatch.run('openTerminal');
        expect(noMatch.messageService.error).toHaveBeenCalledWith(expect.stringContaining('No Python environment matches'));
    });

    it('formats through Ruff with one edit and ignores stale or failed responses', async () => {
        const harness = createHarness({ source: 'x=1\n', version: 3 });
        harness.frontend.formatSource.mockResolvedValue({ ok: true, changed: true, source: 'x = 1\n' });
        await harness.run('formatDocument');
        expect(harness.frontend.formatSource).toHaveBeenCalledWith({
            targetId: 'target-1',
            targetRevision: 'rev-1',
            source: 'x=1\n',
            filePath: '/workspace/app.py',
            cwd: '/workspace'
        });
        expect(harness.editorWidget.editor.replaceText).toHaveBeenCalledWith({
            source: 'Nuke Python: Format',
            replaceOperations: [
                {
                    range: {
                        start: { line: 0, character: 0 },
                        end: { line: 1, character: 0 }
                    },
                    text: 'x = 1\n'
                }
            ]
        });
        expect(harness.editorWidget.saveable.save).not.toHaveBeenCalled();

        const stale = createHarness({ source: 'x=1\n', version: 3 });
        let resolveFormat!: (result: any) => void;
        stale.frontend.formatSource.mockReturnValue(
            new Promise((resolve) => {
                resolveFormat = resolve;
            })
        );
        const pending = stale.run('formatDocument');
        await new Promise((resolve) => setImmediate(resolve));
        stale.state.version = 4;
        resolveFormat({ ok: true, changed: true, source: 'x = 1\n' });
        await pending;
        expect(stale.editorWidget.editor.replaceText).not.toHaveBeenCalled();
        expect(stale.messageService.warn).toHaveBeenCalledWith(expect.stringContaining('changed'));

        const failed = createHarness();
        failed.frontend.formatSource.mockResolvedValue({ ok: false, changed: false, error: 'syntax error' });
        await failed.run('formatDocument');
        expect(failed.editorWidget.editor.replaceText).not.toHaveBeenCalled();
        expect(failed.messageService.warn).toHaveBeenCalledWith('syntax error');

        const unchanged = createHarness();
        unchanged.frontend.formatSource.mockResolvedValue({ ok: true, changed: false, source: 'x=1\n' });
        await unchanged.run('formatDocument');
        expect(unchanged.editorWidget.editor.replaceText).not.toHaveBeenCalled();
    });

    it('publishes Ruff lint diagnostics and ignores stale responses', async () => {
        const harness = createHarness({ source: 'import os\n' });
        harness.frontend.lintSource.mockResolvedValue({
            ok: true,
            diagnostics: [
                {
                    line: 1,
                    column: 8,
                    endLine: 1,
                    endColumn: 10,
                    severity: 'error',
                    code: 'F401',
                    message: '`os` imported but unused'
                }
            ]
        });
        await harness.run('lintDocument');
        expect(harness.problemManager.setMarkers).toHaveBeenCalledWith(harness.editorWidget.editor.uri, 'nuke-python-ruff', [
            {
                range: {
                    start: { line: 0, character: 7 },
                    end: { line: 0, character: 9 }
                },
                severity: 1,
                code: 'F401',
                source: 'Ruff',
                message: '`os` imported but unused'
            }
        ]);

        const stale = createHarness({ source: 'import os\n' });
        let resolveLint!: (result: any) => void;
        stale.frontend.lintSource.mockReturnValue(
            new Promise((resolve) => {
                resolveLint = resolve;
            })
        );
        const pending = stale.run('lintDocument');
        await new Promise((resolve) => setImmediate(resolve));
        stale.state.version += 1;
        resolveLint({
            ok: true,
            diagnostics: [{ line: 1, column: 1, endLine: 1, endColumn: 2, severity: 'warning', message: 'x' }]
        });
        await pending;
        expect(stale.problemManager.setMarkers).not.toHaveBeenCalled();

        const failed = createHarness();
        failed.frontend.lintSource.mockResolvedValue({ ok: false, diagnostics: [], error: 'ruff failed' });
        await failed.run('lintDocument');
        expect(failed.problemManager.setMarkers).not.toHaveBeenCalled();
        expect(failed.messageService.warn).toHaveBeenCalledWith('ruff failed');
    });

    it('discovers and runs tests from active test files, prompted targets, and remembered targets', async () => {
        const harness = createHarness({ filePath: '/workspace/tests/test_math.py', source: 'def test_x():\n    pass\n' });
        harness.frontend.discoverTests.mockResolvedValue({
            ok: true,
            tests: [{ nodeId: 'tests/test_math.py::test_x', file: '/workspace/tests/test_math.py', name: 'test_x', line: 1 }]
        });
        await harness.run('discoverTests');
        expect(harness.quickInput.input).not.toHaveBeenCalled();
        expect(harness.frontend.discoverTests).toHaveBeenCalledWith({
            targetId: 'target-1',
            targetRevision: 'rev-1',
            workspaceRoot: '/workspace',
            cwd: '/workspace',
            targets: ['tests/test_math.py']
        });
        expect(harness.outputController.appendSystemLine).toHaveBeenCalledWith(expect.stringContaining('tests/test_math.py::test_x'));
        expect(harness.outputController.reveal).toHaveBeenCalled();

        harness.state.filePath = '/workspace/src/app.py';
        harness.editorWidget.editor.uri = new URI('file:///workspace/src/app.py');
        harness.frontend.runTests.mockResolvedValue({
            ok: true,
            exitCode: 1,
            events: [
                { type: 'passed', nodeId: 'tests/test_math.py::test_x', duration: 0.01 },
                { type: 'failed', nodeId: 'tests/test_math.py::test_y', duration: 0.2, message: 'AssertionError: bad' }
            ]
        });
        await harness.run('runTests');
        expect(harness.quickInput.input).not.toHaveBeenCalled();
        expect(harness.frontend.runTests).toHaveBeenCalledWith({
            targetId: 'target-1',
            targetRevision: 'rev-1',
            workspaceRoot: '/workspace',
            cwd: '/workspace',
            targets: ['tests/test_math.py']
        });
        const summary = harness.outputController.appendSystemLine.mock.calls.map((call) => call[0] as string).join('\n');
        expect(summary).toContain('FAILED tests/test_math.py::test_y');
        expect(summary).toContain('AssertionError: bad');

        const prompted = createHarness({ filePath: '/workspace/src/app.py' });
        prompted.quickInput.input.mockResolvedValue('tests/test_b.py');
        await prompted.run('discoverTests');
        expect(prompted.quickInput.input).toHaveBeenCalled();
        expect(prompted.frontend.discoverTests).toHaveBeenCalledWith(expect.objectContaining({ targets: ['tests/test_b.py'] }));

        const invalid = createHarness({ filePath: '/workspace/src/app.py' });
        invalid.quickInput.input.mockResolvedValue('-k');
        await invalid.run('discoverTests');
        expect(invalid.messageService.error).toHaveBeenCalledWith(expect.stringContaining('cannot start with'));
        expect(invalid.frontend.discoverTests).not.toHaveBeenCalled();

        const cancelled = createHarness({ filePath: '/workspace/src/app.py' });
        cancelled.quickInput.input.mockResolvedValue(undefined);
        await cancelled.run('runTests');
        expect(cancelled.frontend.runTests).not.toHaveBeenCalled();

        const noWorkspace = createHarness();
        noWorkspace.workspaceService.roots = Promise.resolve([]);
        noWorkspace.workspaceService.tryGetRoots = () => [];
        await noWorkspace.run('discoverTests');
        expect(noWorkspace.messageService.error).toHaveBeenCalledWith(expect.stringContaining('Open a workspace folder'));

        const failing = createHarness({ filePath: '/workspace/tests/test_math.py' });
        failing.frontend.runTests.mockResolvedValue({ ok: false, events: [], error: 'pytest disappeared' });
        await failing.run('runTests');
        expect(failing.messageService.error).toHaveBeenCalledWith('pytest disappeared');
        expect(failing.outputController.appendSystemLine).toHaveBeenCalledWith(expect.stringContaining('pytest disappeared'));
    });

    it('reports errors when backend calls reject', async () => {
        const harness = createHarness();
        harness.frontend.runFile.mockRejectedValue(new Error('backend offline'));
        await harness.run('runFile');
        expect(harness.messageService.error).toHaveBeenCalledWith('backend offline');

        const formatHarness = createHarness();
        formatHarness.frontend.formatSource.mockRejectedValue(new Error('ruff unavailable'));
        await formatHarness.run('formatDocument');
        expect(formatHarness.messageService.warn).toHaveBeenCalledWith('ruff unavailable');

        const lintHarness = createHarness();
        lintHarness.frontend.lintSource.mockRejectedValue(new Error('lint offline'));
        await lintHarness.run('lintDocument');
        expect(lintHarness.messageService.warn).toHaveBeenCalledWith('lint offline');

        const testHarness = createHarness({ filePath: '/workspace/tests/test_math.py' });
        testHarness.frontend.discoverTests.mockRejectedValue(new Error('discover offline'));
        await testHarness.run('discoverTests');
        expect(testHarness.messageService.error).toHaveBeenCalledWith('discover offline');
    });

    it('starts, stops and reports the experimental language server only on explicit action', async () => {
        const harness = createHarness();
        expect(harness.languageServerController.start).not.toHaveBeenCalled();
        await harness.run('startLanguageServer');
        expect(harness.workspaceTrustService.getWorkspaceTrust).toHaveBeenCalled();
        expect(harness.languageServerController.start).toHaveBeenCalledWith({
            targetId: 'target-1',
            targetRevision: 'rev-1',
            workspaceRoot: '/workspace',
            activeUri: 'file:///workspace/app.py'
        });
        expect(harness.messageService.info).toHaveBeenCalledWith('Python language server started (basedpyright).');

        await harness.run('stopLanguageServer');
        expect(harness.languageServerController.stop).toHaveBeenCalledTimes(1);
        expect(harness.messageService.info).toHaveBeenCalledWith('Python language server stopped.');

        harness.languageServerController.stop.mockResolvedValue({ ok: true, stopped: false });
        await harness.run('stopLanguageServer');
        expect(harness.messageService.info).toHaveBeenCalledWith('Python language server is not running.');

        await harness.run('showLanguageServerStatus');
        expect(harness.languageServerController.getStatus).toHaveBeenCalledTimes(1);
        expect(harness.messageService.info).toHaveBeenCalledWith('Python language server: running | basedpyright | 1 open document(s)');

        harness.languageServerController.getStatus.mockResolvedValue({
            ok: true,
            status: { state: 'failed', lastError: 'process died' }
        });
        await harness.run('showLanguageServerStatus');
        expect(harness.messageService.info).toHaveBeenCalledWith('Python language server: failed | process died');

        const untitled = createHarness();
        untitled.editorWidget.editor.uri = new URI('untitled:Untitled-1');
        await untitled.run('startLanguageServer');
        expect(untitled.messageService.error).toHaveBeenCalledWith(
            'Save the Python file as a .py file before starting the language server.'
        );
        expect(untitled.languageServerController.start).not.toHaveBeenCalled();

        const missingFile = createHarness({ fileExists: false });
        await missingFile.run('startLanguageServer');
        expect(missingFile.messageService.error).toHaveBeenCalledWith('The saved Python file is unavailable.');
        expect(missingFile.languageServerController.start).not.toHaveBeenCalled();

        const untrusted = createHarness();
        untrusted.workspaceTrustService.getWorkspaceTrust.mockResolvedValue(false);
        await untrusted.run('startLanguageServer');
        expect(untrusted.messageService.error).toHaveBeenCalledWith('The Python language server requires a trusted workspace.');
        expect(untrusted.languageServerController.start).not.toHaveBeenCalled();

        const noWorkspace = createHarness();
        noWorkspace.workspaceService.roots = Promise.resolve([]);
        noWorkspace.workspaceService.tryGetRoots = () => [];
        await noWorkspace.run('startLanguageServer');
        expect(noWorkspace.messageService.error).toHaveBeenCalledWith(expect.stringContaining('Open a workspace folder containing'));
        expect(noWorkspace.languageServerController.start).not.toHaveBeenCalled();

        const failed = createHarness();
        failed.languageServerController.start.mockResolvedValue({
            ok: false,
            error: { code: 'unavailableServer', message: 'Install basedpyright in the selected environment' }
        });
        await failed.run('startLanguageServer');
        expect(failed.messageService.error).toHaveBeenCalledWith('Install basedpyright in the selected environment');
    });

    it('targets the selected main widget and never falls back to a stale current editor', async () => {
        const harness = createHarness();
        const staleEditor = createEditorWidget({
            source: 'stale = True\n',
            languageId: 'python',
            version: 1,
            dirty: false,
            fileExists: true,
            filePath: '/workspace/stale.py',
            selection: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 }, direction: 'ltr' },
            hasEditor: true
        });
        harness.editorManager.currentEditor = staleEditor;
        harness.editorManager.activeEditor = undefined;

        await harness.run('runFile');
        expect(harness.frontend.runFile).toHaveBeenCalledTimes(1);
        expect((harness.frontend.runFile.mock.calls[0] as any[])[0]).toMatchObject({
            scriptPath: '/workspace/app.py'
        });

        for (const selected of [
            { id: 'notebook:file:///workspace/a.ipynb', title: { label: 'a.ipynb' } },
            { id: 'terminal-1', title: { label: 'Terminal' } },
            { id: 'custom-widget', title: { label: 'Custom' } }
        ]) {
            const blocked = createHarness();
            blocked.editorManager.currentEditor = staleEditor;
            blocked.editorManager.activeEditor = staleEditor;
            blocked.setMainWidget(selected);
            await blocked.run('runFile');
            await blocked.run('runSelection');
            await blocked.run('formatDocument');
            await blocked.run('lintDocument');
            expect(blocked.messageService.error).toHaveBeenCalledWith('Open a Python file first.');
            expect(blocked.frontend.runFile).not.toHaveBeenCalled();
            expect(blocked.frontend.startRepl).not.toHaveBeenCalled();
            expect(blocked.frontend.formatSource).not.toHaveBeenCalled();
            expect(blocked.frontend.lintSource).not.toHaveBeenCalled();
        }

        const split = createHarness();
        const second = createEditorWidget({
            source: 'second = 2\n',
            languageId: 'python',
            version: 1,
            dirty: false,
            fileExists: true,
            filePath: '/workspace/second/app.py',
            selection: { start: { line: 0, character: 0 }, end: { line: 0, character: 6 }, direction: 'ltr' },
            hasEditor: true
        });
        split.editorManager.currentEditor = split.editorWidget;
        split.editorManager.all = [split.editorWidget, second];
        split.setMainWidget(second);
        await split.run('runFile');
        expect((split.frontend.runFile.mock.calls[0] as any[])[0]).toMatchObject({
            scriptPath: '/workspace/second/app.py'
        });
        await split.run('runSelection');
        expect(split.frontend.executeRepl).toHaveBeenCalledWith({ replId: 'repl-1', source: 'second' });
    });

    it('preserves the selected Python editor selection and target while focus is in the sidebar', async () => {
        const harness = createHarness({ source: 'first\n    selected = 1\nlast' });
        harness.state.selection = {
            start: { line: 1, character: 4 },
            end: { line: 1, character: 12 },
            direction: 'ltr'
        };
        harness.editorManager.activeEditor = undefined;
        harness.editorManager.currentEditor = undefined;

        await harness.run('runSelection');
        expect(harness.frontend.startRepl).toHaveBeenCalledWith(
            expect.objectContaining({
                targetId: 'target-1',
                targetRevision: 'rev-1',
                cwd: '/workspace',
                workspaceRoot: '/workspace'
            })
        );
        expect(harness.frontend.executeRepl).toHaveBeenCalledWith({ replId: 'repl-1', source: 'selected' });

        await harness.run('runFile');
        expect((harness.frontend.runFile.mock.calls[0] as any[])[0]).toMatchObject({
            scriptPath: '/workspace/app.py',
            targetId: 'target-1',
            targetRevision: 'rev-1'
        });
    });

    it('rejects diff viewers and untitled files where the contract requires a saved file', async () => {
        const diff = createHarness();
        diff.editorWidget.editor.uri = new URI('diff:///workspace/app.py');
        await diff.run('runFile');
        await diff.run('runSelection');
        await diff.run('formatDocument');
        await diff.run('lintDocument');
        expect(diff.messageService.error).toHaveBeenCalledWith('The active editor is not a Python document.');
        expect(diff.frontend.runFile).not.toHaveBeenCalled();
        expect(diff.frontend.startRepl).not.toHaveBeenCalled();
        expect(diff.frontend.formatSource).not.toHaveBeenCalled();
        expect(diff.frontend.lintSource).not.toHaveBeenCalled();

        const untitled = createHarness();
        untitled.editorWidget.editor.uri = new URI('untitled:Untitled-1');
        await untitled.run('runSelection');
        expect(untitled.frontend.startRepl).toHaveBeenCalledWith(
            expect.objectContaining({ cwd: '/workspace', workspaceRoot: '/workspace' })
        );
        expect(untitled.frontend.executeRepl).toHaveBeenCalledWith({ replId: 'repl-1', source: 'x=1' });
    });
});
