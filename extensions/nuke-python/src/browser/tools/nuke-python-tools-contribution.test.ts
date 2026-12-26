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
vi.mock('@theia/editor/lib/browser', () => ({
    EditorManager: class EditorManager {},
    EditorWidget: class EditorWidget {},
    EDITOR_CONTEXT_MENU: ['editor_context_menu']
}));
vi.mock('@theia/workspace/lib/browser/workspace-service', () => ({ WorkspaceService: class WorkspaceService {} }));

import URI from '@theia/core/lib/common/uri';
import type { NukeToolsItem } from 'nuke-core/lib/common/nuke-tools-protocol';
import { NUKE_PYTHON_COMMAND_IDS, NUKE_PYTHON_COMMAND_LABELS } from '../commands/nuke-python-command-model';
import { NUKE_PYTHON_DEBUG_COMMAND_ID, NUKE_PYTHON_DEBUG_COMMAND_LABEL } from '../../common/nuke-python-debug';
import { NUKE_PYTHON_TOOLS_CATEGORY, NUKE_PYTHON_TOOLS_SECTION_ORDER, NukePythonToolsContribution } from './nuke-python-tools-contribution';

function makeEditor(id: string, uriString: string, languageId: string, label = 'app.py') {
    return {
        id,
        title: { label },
        editor: {
            uri: new URI(uriString),
            document: {
                languageId,
                version: 1,
                getText: () => 'x=1\n',
                getLineContent: () => 'x=1'
            },
            selection: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 }, direction: 'ltr' }
        },
        saveable: { dirty: false }
    };
}

function createWorkspace(hasWorkspace: boolean) {
    const listeners = new Set<() => void>();
    return {
        tryGetRoots: () => (hasWorkspace ? [{ resource: { path: { fsPath: () => '/workspace' } } }] : []),
        get roots(): Promise<unknown> {
            throw new Error('Sidebar enablement must not resolve workspace roots asynchronously.');
        },
        onWorkspaceChanged: (listener: () => void) => {
            listeners.add(listener);
            return {
                dispose: () => {
                    listeners.delete(listener);
                }
            };
        },
        fireWorkspaceChanged: () => {
            for (const listener of [...listeners]) {
                listener();
            }
        },
        listenerCount: () => listeners.size
    };
}

function createShell(initialMain: unknown) {
    let main = initialMain;
    const currentListeners = new Set<() => void>();
    const mainListeners = new Set<() => void>();
    return {
        getCurrentWidget: vi.fn((area: string) => (area === 'main' ? main : undefined)),
        onDidChangeCurrentWidget: (listener: () => void) => {
            currentListeners.add(listener);
            return {
                dispose: () => {
                    currentListeners.delete(listener);
                }
            };
        },
        mainPanel: {
            onDidChangeCurrent: (listener: () => void) => {
                mainListeners.add(listener);
                return {
                    dispose: () => {
                        mainListeners.delete(listener);
                    }
                };
            }
        },
        setMain: (widget: unknown): void => {
            main = widget;
        },
        fireCurrentChanged: (): void => {
            for (const listener of [...currentListeners]) {
                listener();
            }
            for (const listener of [...mainListeners]) {
                listener();
            }
        },
        listenerCount: () => currentListeners.size + mainListeners.size
    };
}

function createHarness(options: { main?: unknown; editors?: unknown[]; currentEditor?: unknown; hasWorkspace?: boolean } = {}) {
    const shell = createShell(options.main);
    const workspaceService = createWorkspace(options.hasWorkspace ?? true);
    const editors = options.editors ?? (options.main && (options.main as { editor?: unknown }).editor ? [options.main] : []);
    const currentEditor = options.currentEditor !== undefined ? options.currentEditor : editors[0];
    const editorManager = {
        currentEditor,
        activeEditor: currentEditor,
        all: editors,
        onCurrentEditorChanged: () => ({ dispose: () => undefined }),
        onActiveEditorChanged: () => ({ dispose: () => undefined })
    };
    const contribution = new NukePythonToolsContribution();
    Object.assign(contribution as unknown as Record<string, unknown>, {
        shell,
        editorManager,
        workspaceService
    });
    const items: NukeToolsItem[] = [];
    contribution.registerTools({ registerItem: (item) => items.push(item) });
    const item = (id: string): NukeToolsItem => {
        const found = items.find((entry) => entry.id === id);
        expect(found, `missing Nuke Tools item ${id}`).toBeDefined();
        return found!;
    };
    return { contribution, shell, workspaceService, editorManager, items, item };
}

function matchesQuery(item: NukeToolsItem, query: string): boolean {
    const haystack = [item.label, item.description ?? '', ...(item.keywords ?? []), ...item.category].join(' ').toLowerCase();
    return query
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .every((word) => haystack.includes(word));
}

function isEnabled(item: NukeToolsItem): boolean {
    return item.enabled?.() !== false;
}

describe('NukePythonToolsContribution', () => {
    it('registers stable Python items under one top-level category with exact command labels and order hints', () => {
        const editor = makeEditor('code-editor-opener:file:///workspace/app.py:1', 'file:///workspace/app.py', 'python');
        const harness = createHarness({ main: editor, editors: [editor], hasWorkspace: true });
        const ids = harness.items.map((item) => item.id);
        expect(ids).toEqual([
            NUKE_PYTHON_COMMAND_IDS.runFile,
            NUKE_PYTHON_COMMAND_IDS.runSelection,
            NUKE_PYTHON_COMMAND_IDS.openTerminal,
            NUKE_PYTHON_COMMAND_IDS.startRepl,
            NUKE_PYTHON_DEBUG_COMMAND_ID,
            NUKE_PYTHON_COMMAND_IDS.formatDocument,
            NUKE_PYTHON_COMMAND_IDS.lintDocument,
            NUKE_PYTHON_COMMAND_IDS.discoverTests,
            NUKE_PYTHON_COMMAND_IDS.runTests
        ]);
        expect(new Set(ids).size).toBe(ids.length);
        expect(harness.items.map((item) => item.commandId)).not.toContain(NUKE_PYTHON_COMMAND_IDS.stop);
        expect(harness.items.map((item) => item.commandId)).not.toContain(NUKE_PYTHON_COMMAND_IDS.stopAll);

        const expected = [
            [NUKE_PYTHON_COMMAND_IDS.runFile, NUKE_PYTHON_COMMAND_LABELS.runFile, 'Run', 'a', 'a', 'play'],
            [NUKE_PYTHON_COMMAND_IDS.runSelection, NUKE_PYTHON_COMMAND_LABELS.runSelection, 'Run', 'a', 'b', 'selection'],
            [NUKE_PYTHON_COMMAND_IDS.openTerminal, NUKE_PYTHON_COMMAND_LABELS.openTerminal, 'Run', 'a', 'c', 'terminal'],
            [NUKE_PYTHON_COMMAND_IDS.startRepl, NUKE_PYTHON_COMMAND_LABELS.startRepl, 'Run', 'a', 'd', 'repl'],
            [NUKE_PYTHON_DEBUG_COMMAND_ID, NUKE_PYTHON_DEBUG_COMMAND_LABEL, 'Run', 'a', 'e', 'debug-alt'],
            [NUKE_PYTHON_COMMAND_IDS.formatDocument, NUKE_PYTHON_COMMAND_LABELS.formatDocument, 'Quality', 'b', 'a', 'wand'],
            [NUKE_PYTHON_COMMAND_IDS.lintDocument, NUKE_PYTHON_COMMAND_LABELS.lintDocument, 'Quality', 'b', 'b', 'checklist'],
            [NUKE_PYTHON_COMMAND_IDS.discoverTests, NUKE_PYTHON_COMMAND_LABELS.discoverTests, 'Tests', 'c', 'a', 'beaker'],
            [NUKE_PYTHON_COMMAND_IDS.runTests, NUKE_PYTHON_COMMAND_LABELS.runTests, 'Tests', 'c', 'b', 'run-all']
        ] as const;
        for (const [id, label, group, categoryOrder, order, icon] of expected) {
            const item = harness.item(id);
            expect(item.label).toBe(label);
            expect(item.commandId).toBe(id);
            expect(item.category).toEqual([NUKE_PYTHON_TOOLS_CATEGORY, group]);
            expect(item.sectionOrder).toBe(NUKE_PYTHON_TOOLS_SECTION_ORDER);
            expect(item.sectionOrder).toBe('b');
            expect(item.categoryOrder).toBe(categoryOrder);
            expect(item.order).toBe(order);
            expect(item.icon).toBe(icon);
            expect(item.visible?.()).toBe(true);
            expect(item.description).toBeTruthy();
        }
    });

    it('makes Run Python File, Run Selection, Ruff, pytest, interpreter, console and selection searchable', () => {
        const editor = makeEditor('code-editor-opener:file:///workspace/app.py:1', 'file:///workspace/app.py', 'python');
        const harness = createHarness({ main: editor, editors: [editor], hasWorkspace: true });
        expect(matchesQuery(harness.item(NUKE_PYTHON_COMMAND_IDS.runFile), 'Run Python File')).toBe(true);
        expect(matchesQuery(harness.item(NUKE_PYTHON_COMMAND_IDS.runSelection), 'Run Selection')).toBe(true);
        expect(
            harness.items
                .filter((item) => matchesQuery(item, 'Ruff'))
                .map((item) => item.id)
                .sort()
        ).toEqual([NUKE_PYTHON_COMMAND_IDS.formatDocument, NUKE_PYTHON_COMMAND_IDS.lintDocument].sort());
        expect(
            harness.items
                .filter((item) => matchesQuery(item, 'pytest'))
                .map((item) => item.id)
                .sort()
        ).toEqual([NUKE_PYTHON_COMMAND_IDS.discoverTests, NUKE_PYTHON_COMMAND_IDS.runTests].sort());
        expect(harness.items.filter((item) => matchesQuery(item, 'interpreter')).length).toBeGreaterThanOrEqual(4);
        expect(harness.items.filter((item) => matchesQuery(item, 'console')).length).toBeGreaterThanOrEqual(3);
        expect(matchesQuery(harness.item(NUKE_PYTHON_COMMAND_IDS.runSelection), 'selection')).toBe(true);
        expect(harness.item(NUKE_PYTHON_COMMAND_IDS.runSelection).description).toContain('current line');
        expect(harness.item(NUKE_PYTHON_COMMAND_IDS.discoverTests).description).toContain('executes project code');
        expect(harness.item(NUKE_PYTHON_COMMAND_IDS.runTests).description).toContain('execute project code');
        expect(harness.item(NUKE_PYTHON_COMMAND_IDS.formatDocument).description).toContain('without saving');
        expect(harness.item(NUKE_PYTHON_COMMAND_IDS.lintDocument).description).toContain('without saving');
    });

    it('enables saved Python file actions and contextual shortcuts for the selected main editor', () => {
        const editor = makeEditor('code-editor-opener:file:///workspace/app.py:1', 'file:///workspace/app.py', 'python');
        const harness = createHarness({ main: editor, editors: [editor], hasWorkspace: true });
        expect(harness.items.every(isEnabled)).toBe(true);
        for (const item of harness.items) {
            if (item.enabled) {
                expect(item.disabledReason).toBeTruthy();
            }
        }
        expect(harness.contribution.getWorkbenchContext({ id: editor.id, label: editor.title.label })).toEqual({
            section: 'Python',
            detail: 'app.py',
            commandIds: [NUKE_PYTHON_COMMAND_IDS.runFile, NUKE_PYTHON_COMMAND_IDS.runSelection, NUKE_PYTHON_COMMAND_IDS.lintDocument]
        });
    });

    it('keeps Run Python File disabled for untitled files while exposing standalone editor and workspace prerequisites', () => {
        const editor = makeEditor('code-editor-opener:untitled:Untitled-1:2', 'untitled:Untitled-1', 'python', 'Untitled-1');
        const withWorkspace = createHarness({ main: editor, editors: [editor], hasWorkspace: true });
        const runFile = withWorkspace.item(NUKE_PYTHON_COMMAND_IDS.runFile);
        expect(isEnabled(runFile)).toBe(false);
        expect(runFile.disabledReason).toBe('Open a saved standalone Python file first.');
        expect(isEnabled(withWorkspace.item(NUKE_PYTHON_DEBUG_COMMAND_ID))).toBe(false);
        expect(isEnabled(withWorkspace.item(NUKE_PYTHON_COMMAND_IDS.runSelection))).toBe(true);
        expect(isEnabled(withWorkspace.item(NUKE_PYTHON_COMMAND_IDS.formatDocument))).toBe(true);
        expect(isEnabled(withWorkspace.item(NUKE_PYTHON_COMMAND_IDS.lintDocument))).toBe(true);
        expect(isEnabled(withWorkspace.item(NUKE_PYTHON_COMMAND_IDS.startRepl))).toBe(true);
        expect(isEnabled(withWorkspace.item(NUKE_PYTHON_COMMAND_IDS.discoverTests))).toBe(true);
        expect(isEnabled(withWorkspace.item(NUKE_PYTHON_COMMAND_IDS.runTests))).toBe(true);
        expect(isEnabled(withWorkspace.item(NUKE_PYTHON_COMMAND_IDS.openTerminal))).toBe(true);
        expect(withWorkspace.contribution.getWorkbenchContext({ id: editor.id, label: editor.title.label })).toEqual({
            section: 'Python',
            detail: 'Untitled-1',
            commandIds: [NUKE_PYTHON_COMMAND_IDS.runFile, NUKE_PYTHON_COMMAND_IDS.runSelection, NUKE_PYTHON_COMMAND_IDS.lintDocument]
        });

        const withoutWorkspace = createHarness({ main: editor, editors: [editor], hasWorkspace: false });
        expect(isEnabled(withoutWorkspace.item(NUKE_PYTHON_COMMAND_IDS.runSelection))).toBe(false);
        expect(withoutWorkspace.item(NUKE_PYTHON_COMMAND_IDS.runSelection).disabledReason).toContain('workspace folder');
        expect(isEnabled(withoutWorkspace.item(NUKE_PYTHON_COMMAND_IDS.formatDocument))).toBe(true);
        expect(isEnabled(withoutWorkspace.item(NUKE_PYTHON_COMMAND_IDS.lintDocument))).toBe(true);
        expect(isEnabled(withoutWorkspace.item(NUKE_PYTHON_COMMAND_IDS.startRepl))).toBe(false);
        expect(withoutWorkspace.item(NUKE_PYTHON_COMMAND_IDS.startRepl).disabledReason).toContain('workspace folder');
        expect(isEnabled(withoutWorkspace.item(NUKE_PYTHON_COMMAND_IDS.discoverTests))).toBe(false);
        expect(withoutWorkspace.item(NUKE_PYTHON_COMMAND_IDS.discoverTests).disabledReason).toContain('workspace folder');
        expect(isEnabled(withoutWorkspace.item(NUKE_PYTHON_COMMAND_IDS.runTests))).toBe(false);
        expect(withoutWorkspace.item(NUKE_PYTHON_COMMAND_IDS.runTests).disabledReason).toContain('workspace folder');
        expect(isEnabled(withoutWorkspace.item(NUKE_PYTHON_COMMAND_IDS.openTerminal))).toBe(true);

        const savedEditor = makeEditor('code-editor-opener:file:///workspace/app.py:1', 'file:///workspace/app.py', 'python');
        const savedWithoutWorkspace = createHarness({ main: savedEditor, editors: [savedEditor], hasWorkspace: false });
        expect(isEnabled(savedWithoutWorkspace.item(NUKE_PYTHON_COMMAND_IDS.runFile))).toBe(true);
        expect(isEnabled(savedWithoutWorkspace.item(NUKE_PYTHON_COMMAND_IDS.runSelection))).toBe(true);
        expect(isEnabled(savedWithoutWorkspace.item(NUKE_PYTHON_COMMAND_IDS.startRepl))).toBe(true);
        expect(isEnabled(savedWithoutWorkspace.item(NUKE_PYTHON_COMMAND_IDS.discoverTests))).toBe(false);
        expect(isEnabled(savedWithoutWorkspace.item(NUKE_PYTHON_COMMAND_IDS.runTests))).toBe(false);
    });

    it('disables editor-dependent actions for notebook cells, diff viewers, non-Python files, and no editor', () => {
        const notebook = makeEditor(
            'code-editor-opener:vscode-notebook-cell:/workspace/a.ipynb#c1:1',
            'vscode-notebook-cell:/workspace/a.ipynb#c1',
            'python',
            'a.ipynb'
        );
        const notebookHarness = createHarness({ main: notebook, editors: [notebook], hasWorkspace: false });
        expect(isEnabled(notebookHarness.item(NUKE_PYTHON_COMMAND_IDS.runFile))).toBe(false);
        expect(isEnabled(notebookHarness.item(NUKE_PYTHON_COMMAND_IDS.runSelection))).toBe(false);
        expect(isEnabled(notebookHarness.item(NUKE_PYTHON_COMMAND_IDS.formatDocument))).toBe(false);
        expect(isEnabled(notebookHarness.item(NUKE_PYTHON_COMMAND_IDS.lintDocument))).toBe(false);
        expect(isEnabled(notebookHarness.item(NUKE_PYTHON_DEBUG_COMMAND_ID))).toBe(false);
        expect(isEnabled(notebookHarness.item(NUKE_PYTHON_COMMAND_IDS.startRepl))).toBe(false);
        expect(isEnabled(notebookHarness.item(NUKE_PYTHON_COMMAND_IDS.discoverTests))).toBe(false);
        expect(isEnabled(notebookHarness.item(NUKE_PYTHON_COMMAND_IDS.openTerminal))).toBe(true);
        expect(notebookHarness.contribution.getWorkbenchContext({ id: notebook.id, label: notebook.title.label })).toBeUndefined();

        const diff = makeEditor('code-editor-opener:diff:///workspace/app.py:1', 'diff:///workspace/app.py', 'python');
        const diffHarness = createHarness({ main: diff, editors: [diff], hasWorkspace: true });
        expect(isEnabled(diffHarness.item(NUKE_PYTHON_COMMAND_IDS.runFile))).toBe(false);
        expect(isEnabled(diffHarness.item(NUKE_PYTHON_COMMAND_IDS.runSelection))).toBe(false);
        expect(isEnabled(diffHarness.item(NUKE_PYTHON_COMMAND_IDS.formatDocument))).toBe(false);
        expect(isEnabled(diffHarness.item(NUKE_PYTHON_COMMAND_IDS.lintDocument))).toBe(false);
        expect(isEnabled(diffHarness.item(NUKE_PYTHON_DEBUG_COMMAND_ID))).toBe(false);
        expect(diffHarness.contribution.getWorkbenchContext({ id: diff.id, label: diff.title.label })).toBeUndefined();

        const markdown = makeEditor('code-editor-opener:file:///workspace/notes.md:1', 'file:///workspace/notes.md', 'markdown');
        const markdownHarness = createHarness({ main: markdown, editors: [markdown], hasWorkspace: false });
        expect(isEnabled(markdownHarness.item(NUKE_PYTHON_COMMAND_IDS.runFile))).toBe(false);
        expect(isEnabled(markdownHarness.item(NUKE_PYTHON_COMMAND_IDS.runSelection))).toBe(false);
        expect(isEnabled(markdownHarness.item(NUKE_PYTHON_COMMAND_IDS.formatDocument))).toBe(false);
        expect(isEnabled(markdownHarness.item(NUKE_PYTHON_COMMAND_IDS.lintDocument))).toBe(false);
        expect(markdownHarness.contribution.getWorkbenchContext({ id: markdown.id, label: markdown.title.label })).toBeUndefined();

        const empty = createHarness({ main: undefined, editors: [], hasWorkspace: false });
        for (const id of [
            NUKE_PYTHON_COMMAND_IDS.runFile,
            NUKE_PYTHON_COMMAND_IDS.runSelection,
            NUKE_PYTHON_DEBUG_COMMAND_ID,
            NUKE_PYTHON_COMMAND_IDS.formatDocument,
            NUKE_PYTHON_COMMAND_IDS.lintDocument,
            NUKE_PYTHON_COMMAND_IDS.startRepl,
            NUKE_PYTHON_COMMAND_IDS.discoverTests,
            NUKE_PYTHON_COMMAND_IDS.runTests
        ]) {
            expect(isEnabled(empty.item(id))).toBe(false);
        }
        expect(isEnabled(empty.item(NUKE_PYTHON_COMMAND_IDS.openTerminal))).toBe(true);
        expect(empty.contribution.getWorkbenchContext({ id: 'missing', label: 'missing' })).toBeUndefined();
    });

    it('uses selected main widget identity and never a stale editor for same-label split editors', () => {
        const first = makeEditor('code-editor-opener:file:///workspace/a/app.py:11', 'file:///workspace/a/app.py', 'python', 'app.py');
        const second = makeEditor('code-editor-opener:file:///workspace/b/app.py:22', 'file:///workspace/b/app.py', 'python', 'app.py');
        const split = createHarness({
            main: second,
            editors: [first, second],
            currentEditor: first,
            hasWorkspace: true
        });
        expect(split.contribution.getWorkbenchContext({ id: first.id, label: first.title.label })).toBeUndefined();
        expect(split.contribution.getWorkbenchContext({ id: second.id, label: second.title.label })).toEqual({
            section: 'Python',
            detail: 'app.py',
            commandIds: [NUKE_PYTHON_COMMAND_IDS.runFile, NUKE_PYTHON_COMMAND_IDS.runSelection, NUKE_PYTHON_COMMAND_IDS.lintDocument]
        });

        const untitled = makeEditor('code-editor-opener:untitled:Untitled-1:33', 'untitled:Untitled-1', 'python', 'app.py');
        split.shell.setMain(untitled);
        split.editorManager.all = [first, second, untitled];
        split.editorManager.currentEditor = first;
        expect(isEnabled(split.item(NUKE_PYTHON_COMMAND_IDS.runFile))).toBe(false);
        expect(split.contribution.getWorkbenchContext({ id: first.id, label: first.title.label })).toBeUndefined();
        expect(split.contribution.getWorkbenchContext({ id: untitled.id, label: untitled.title.label })).toMatchObject({
            section: 'Python',
            detail: 'app.py'
        });

        const notebookMain = { id: 'notebook:file:///workspace/a.ipynb', title: { label: 'a.ipynb' } };
        const stale = createHarness({
            main: notebookMain,
            editors: [first],
            currentEditor: first,
            hasWorkspace: true
        });
        expect(isEnabled(stale.item(NUKE_PYTHON_COMMAND_IDS.runSelection))).toBe(false);
        expect(stale.contribution.getWorkbenchContext({ id: notebookMain.id, label: notebookMain.title.label })).toBeUndefined();
        expect(stale.contribution.getWorkbenchContext({ id: first.id, label: first.title.label })).toBeUndefined();
    });

    it('refreshes enabled state on workspace and workbench changes without async probes', () => {
        const editor = makeEditor('code-editor-opener:file:///workspace/app.py:1', 'file:///workspace/app.py', 'python');
        const harness = createHarness({ main: editor, editors: [editor], hasWorkspace: false });
        const listener = vi.fn();
        const discover = harness.item(NUKE_PYTHON_COMMAND_IDS.discoverTests);
        expect(discover.onDidChangeEnabled).toBeDefined();
        const subscription = discover.onDidChangeEnabled!(listener);
        expect(isEnabled(discover)).toBe(false);
        harness.workspaceService.fireWorkspaceChanged();
        expect(listener).toHaveBeenCalledTimes(1);
        harness.shell.fireCurrentChanged();
        const callsBeforeDispose = listener.mock.calls.length;
        expect(callsBeforeDispose).toBeGreaterThanOrEqual(2);
        subscription.dispose();
        harness.contribution.dispose();
        expect(harness.workspaceService.listenerCount()).toBe(0);
        expect(harness.shell.listenerCount()).toBe(0);
        harness.workspaceService.fireWorkspaceChanged();
        expect(listener).toHaveBeenCalledTimes(callsBeforeDispose);
    });
});
