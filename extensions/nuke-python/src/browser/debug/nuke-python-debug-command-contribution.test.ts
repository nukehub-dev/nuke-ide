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
vi.mock('@theia/editor/lib/browser', () => ({
    EditorManager: class EditorManager {},
    EDITOR_CONTEXT_MENU: ['editor_context_menu']
}));
vi.mock('@theia/workspace/lib/browser/workspace-service', () => ({ WorkspaceService: class WorkspaceService {} }));
vi.mock('@theia/workspace/lib/browser/workspace-trust-service', () => ({
    WorkspaceTrustService: class WorkspaceTrustService {}
}));
vi.mock('@theia/debug/lib/browser/debug-session-manager', () => ({
    DebugSessionManager: class DebugSessionManager {}
}));
vi.mock('@theia/core/lib/browser/shell/tab-bar-toolbar', () => ({
    TabBarToolbarContribution: Symbol('TabBarToolbarContribution'),
    TabBarToolbarRegistry: class TabBarToolbarRegistry {}
}));
vi.mock('nuke-core/lib/browser/services', () => ({ NukeCoreService: class NukeCoreService {} }));

import URI from '@theia/core/lib/common/uri';
import { NUKE_PYTHON_DEBUG_COMMAND, NukePythonDebugCommandContribution } from './nuke-python-debug-command-contribution';
import { NUKE_PYTHON_DEBUG_TYPE } from '../../common/nuke-python-debug';

const TARGET = {
    id: 'py-1',
    kind: 'venv' as const,
    displayName: 'Project venv',
    revision: 'rev-1'
};

function createHarness(options: { languageId?: string; dirtyTrust?: boolean } = {}) {
    const editorWidget = {
        editor: {
            uri: new URI('file:///workspace/src/app.py'),
            document: { languageId: options.languageId ?? 'python' }
        },
        saveable: { dirty: false }
    };
    const messages = { error: vi.fn(async () => undefined) };
    const contribution = new NukePythonDebugCommandContribution();
    const debugStart = vi.fn(async () => undefined);
    let selectedMain: unknown = editorWidget;
    const shell = {
        getCurrentWidget: vi.fn((area: string) => (area === 'main' ? selectedMain : undefined))
    };
    const setMainWidget = (widget: unknown): void => {
        selectedMain = widget;
    };
    Object.assign(contribution as unknown as Record<string, unknown>, {
        editorManager: { currentEditor: editorWidget, activeEditor: editorWidget, all: [editorWidget] },
        shell,
        messageService: messages,
        workspaceService: {
            roots: Promise.resolve([{ resource: { path: { fsPath: () => '/workspace' }, toString: () => 'file:///workspace' } }]),
            tryGetRoots: () => [{ resource: { path: { fsPath: () => '/workspace' }, toString: () => 'file:///workspace' } }]
        },
        workspaceTrustService: { getWorkspaceTrust: vi.fn(async () => options.dirtyTrust !== false) },
        debugSessionManager: { start: debugStart },
        nukeCore: {
            listPythonTargets: vi.fn(async () => ({ targets: [TARGET], selectedTargetId: TARGET.id })),
            resolvePythonTarget: vi.fn(async () => ({ target: TARGET }))
        }
    });
    return { contribution, debugStart, messages, editorWidget, shell, setMainWidget };
}

describe('NukePythonDebugCommandContribution', () => {
    it('starts a nuke-python launch config for the selected target and active workspace file', async () => {
        const harness = createHarness();
        await harness.contribution.debugCurrentFile();
        expect(harness.debugStart).toHaveBeenCalledWith({
            name: 'Debug app.py',
            workspaceFolderUri: 'file:///workspace',
            configuration: {
                type: NUKE_PYTHON_DEBUG_TYPE,
                request: 'launch',
                name: 'Debug app.py',
                program: '/workspace/src/app.py',
                args: [],
                cwd: '/workspace',
                targetId: TARGET.id,
                targetRevision: TARGET.revision,
                justMyCode: true,
                console: 'internalConsole'
            }
        });
        expect(harness.messages.error).not.toHaveBeenCalled();
    });

    it('rejects non-Python editors, notebook cells and untrusted workspaces', async () => {
        const nonPython = createHarness({ languageId: 'javascript' });
        await nonPython.contribution.debugCurrentFile();
        expect(nonPython.messages.error).toHaveBeenCalledWith('The active editor is not a Python document.');
        expect(nonPython.debugStart).not.toHaveBeenCalled();

        const untrusted = createHarness({ dirtyTrust: false });
        await untrusted.contribution.debugCurrentFile();
        expect(untrusted.messages.error).toHaveBeenCalledWith('Python debugging requires a trusted workspace.');
        expect(untrusted.debugStart).not.toHaveBeenCalled();

        const notebookCell = createHarness();
        notebookCell.editorWidget.editor.uri = new URI('vscode-notebook-cell://workspace/notebook.ipynb#cell-1');
        await notebookCell.contribution.debugCurrentFile();
        expect(notebookCell.messages.error).toHaveBeenCalledWith('Debugging notebook cells is not supported by Nuke Python.');
        expect(NUKE_PYTHON_DEBUG_COMMAND.id).toBe('nuke.python.debugFile');

        const stale = createHarness();
        stale.setMainWidget({ id: 'notebook:file:///workspace/a.ipynb', title: { label: 'a.ipynb' } });
        await stale.contribution.debugCurrentFile();
        expect(stale.messages.error).toHaveBeenCalledWith('Open a Python file first.');
        expect(stale.debugStart).not.toHaveBeenCalled();

        const diff = createHarness();
        diff.editorWidget.editor.uri = new URI('diff:///workspace/src/app.py');
        await diff.contribution.debugCurrentFile();
        expect(diff.messages.error).toHaveBeenCalledWith('The active editor is not a Python document.');
        expect(diff.debugStart).not.toHaveBeenCalled();
    });
});
