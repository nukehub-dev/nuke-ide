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
 * Nuke Python entries in the Nuke Tools sidebar.
 *
 * Registers the existing Python commands under one top-level Python category
 * and exposes contextual shortcuts for the selected main-area Python editor.
 * Enabled predicates stay synchronous and never probe environments or execute
 * project code.
 *
 * @module nuke-python/browser/tools
 */

import { inject, injectable } from '@theia/core/shared/inversify';
import { Emitter } from '@theia/core/lib/common/event';
import { ApplicationShell } from '@theia/core/lib/browser/shell/application-shell';
import { EditorManager } from '@theia/editor/lib/browser';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { NukeToolsContribution, NukeToolsItem, NukeToolsRegistry, NukeToolsWorkbench } from 'nuke-core/lib/common/nuke-tools-protocol';
import { NUKE_PYTHON_COMMAND_IDS, NUKE_PYTHON_COMMAND_LABELS } from '../commands/nuke-python-command-model';
import { NUKE_PYTHON_DEBUG_COMMAND_ID, NUKE_PYTHON_DEBUG_COMMAND_LABEL } from '../../common/nuke-python-debug';
import { describePythonEditor, getSelectedMainWidget, resolveSelectedMainEditor, widgetId } from '../nuke-python-editor-target';

export const NUKE_PYTHON_TOOLS_CATEGORY = 'Python';
export const NUKE_PYTHON_TOOLS_SECTION_ORDER = 'b';

type PythonToolGroup = 'Run' | 'Quality' | 'Tests';

interface ToolRegistrationOptions {
    readonly enabled?: () => boolean;
    readonly disabledReason?: string;
}

@injectable()
export class NukePythonToolsContribution implements NukeToolsContribution {
    @inject(ApplicationShell)
    protected readonly shell: ApplicationShell;

    @inject(EditorManager)
    protected readonly editorManager: EditorManager;

    @inject(WorkspaceService)
    protected readonly workspaceService: WorkspaceService;

    protected readonly onDidChangeEnabledEmitter = new Emitter<unknown>();
    protected readonly onDidChangeEnabled = this.onDidChangeEnabledEmitter.event;
    protected readonly disposables: { dispose(): void }[] = [];
    protected subscribed = false;

    getWorkbenchContext(widget: { id: string; label: string }): NukeToolsWorkbench | undefined {
        const main = this.selectedMainWidget();
        if (!main) {
            return undefined;
        }
        const mainId = widgetId(main);
        if (!mainId || mainId !== widget.id) {
            return undefined;
        }
        const described = describePythonEditor(resolveSelectedMainEditor(this.shell, this.editorManager));
        if (!described.ok) {
            return undefined;
        }
        return {
            section: NUKE_PYTHON_TOOLS_CATEGORY,
            detail: widget.label,
            commandIds: [NUKE_PYTHON_COMMAND_IDS.runFile, NUKE_PYTHON_COMMAND_IDS.runSelection, NUKE_PYTHON_COMMAND_IDS.lintDocument]
        };
    }

    registerTools(registry: NukeToolsRegistry): void {
        this.ensureSubscribed();
        const visible = (): boolean => true;
        const savedPythonFile = (): boolean => this.hasSavedPythonFile();
        const standalonePythonEditor = (): boolean => this.hasStandalonePythonEditor();
        const workspaceRoot = (): boolean => this.hasWorkspaceRoot();
        const selectionReady = (): boolean => standalonePythonEditor() && (savedPythonFile() || workspaceRoot());
        const replReady = (): boolean => workspaceRoot() || savedPythonFile();
        const sectionOrder = NUKE_PYTHON_TOOLS_SECTION_ORDER;
        const onDidChangeEnabled = this.onDidChangeEnabled;

        const registerItem = (
            id: string,
            label: string,
            commandId: string,
            categoryOrder: 'a' | 'b' | 'c',
            order: string,
            icon: string,
            description: string,
            keywords: string[],
            group: PythonToolGroup,
            options: ToolRegistrationOptions = {}
        ): void => {
            const item: NukeToolsItem = {
                id,
                label,
                commandId,
                category: [NUKE_PYTHON_TOOLS_CATEGORY, group],
                sectionOrder,
                categoryOrder,
                order,
                icon,
                description,
                keywords,
                visible
            };
            if (options.enabled) {
                item.enabled = options.enabled;
                if (options.disabledReason) {
                    item.disabledReason = options.disabledReason;
                }
                item.onDidChangeEnabled = onDidChangeEnabled;
            }
            registry.registerItem(item);
        };

        registerItem(
            NUKE_PYTHON_COMMAND_IDS.runFile,
            NUKE_PYTHON_COMMAND_LABELS.runFile,
            NUKE_PYTHON_COMMAND_IDS.runFile,
            'a',
            'a',
            'play',
            'Run the selected saved standalone Python file with the active Core interpreter.',
            ['python', 'file', 'script', 'run', 'execute', 'interpreter', 'console'],
            'Run',
            { enabled: savedPythonFile, disabledReason: 'Open a saved standalone Python file first.' }
        );

        registerItem(
            NUKE_PYTHON_COMMAND_IDS.runSelection,
            NUKE_PYTHON_COMMAND_LABELS.runSelection,
            NUKE_PYTHON_COMMAND_IDS.runSelection,
            'a',
            'b',
            'selection',
            'Run the selected code, or the current line when nothing is selected, in a persistent Python REPL.',
            ['selection', 'current line', 'cursor', 'execute', 'repl', 'console', 'interpreter'],
            'Run',
            {
                enabled: selectionReady,
                disabledReason: 'Open a standalone Python editor; unsaved files need a workspace folder.'
            }
        );

        registerItem(
            NUKE_PYTHON_COMMAND_IDS.openTerminal,
            NUKE_PYTHON_COMMAND_LABELS.openTerminal,
            NUKE_PYTHON_COMMAND_IDS.openTerminal,
            'a',
            'c',
            'terminal',
            'Open a terminal activated for the selected Python environment.',
            ['terminal', 'console', 'shell', 'environment', 'interpreter'],
            'Run'
        );

        registerItem(
            NUKE_PYTHON_COMMAND_IDS.startRepl,
            NUKE_PYTHON_COMMAND_LABELS.startRepl,
            NUKE_PYTHON_COMMAND_IDS.startRepl,
            'a',
            'd',
            'repl',
            'Start a persistent Python REPL for the selected Python environment.',
            ['repl', 'console', 'interactive', 'interpreter', 'selection'],
            'Run',
            { enabled: replReady, disabledReason: 'Open a workspace folder or a saved Python file first.' }
        );

        registerItem(
            NUKE_PYTHON_DEBUG_COMMAND_ID,
            NUKE_PYTHON_DEBUG_COMMAND_LABEL,
            NUKE_PYTHON_DEBUG_COMMAND_ID,
            'a',
            'e',
            'debug-alt',
            'Start a debug session for the selected saved standalone Python file.',
            ['debug', 'debugger', 'debugpy', 'breakpoint', 'python', 'interpreter'],
            'Run',
            { enabled: savedPythonFile, disabledReason: 'Open a saved standalone Python file first.' }
        );

        registerItem(
            NUKE_PYTHON_COMMAND_IDS.formatDocument,
            NUKE_PYTHON_COMMAND_LABELS.formatDocument,
            NUKE_PYTHON_COMMAND_IDS.formatDocument,
            'b',
            'a',
            'wand',
            'Format the active Python document with Ruff in memory without saving.',
            ['ruff', 'format', 'formatter', 'style', 'quality'],
            'Quality',
            { enabled: standalonePythonEditor, disabledReason: 'Open a standalone Python editor first.' }
        );

        registerItem(
            NUKE_PYTHON_COMMAND_IDS.lintDocument,
            NUKE_PYTHON_COMMAND_LABELS.lintDocument,
            NUKE_PYTHON_COMMAND_IDS.lintDocument,
            'b',
            'b',
            'checklist',
            'Lint the active Python document with Ruff and publish diagnostics without saving.',
            ['ruff', 'lint', 'check', 'diagnostics', 'problems', 'quality'],
            'Quality',
            { enabled: standalonePythonEditor, disabledReason: 'Open a standalone Python editor first.' }
        );

        registerItem(
            NUKE_PYTHON_COMMAND_IDS.discoverTests,
            NUKE_PYTHON_COMMAND_LABELS.discoverTests,
            NUKE_PYTHON_COMMAND_IDS.discoverTests,
            'c',
            'a',
            'beaker',
            'Discover pytest tests in the workspace; collection executes project code.',
            ['pytest', 'test', 'tests', 'discover', 'collect', 'collection'],
            'Tests',
            { enabled: workspaceRoot, disabledReason: 'Open a workspace folder before discovering Python tests.' }
        );

        registerItem(
            NUKE_PYTHON_COMMAND_IDS.runTests,
            NUKE_PYTHON_COMMAND_LABELS.runTests,
            NUKE_PYTHON_COMMAND_IDS.runTests,
            'c',
            'b',
            'run-all',
            'Run pytest tests for the active test file or a workspace target; runs execute project code.',
            ['pytest', 'test', 'tests', 'run', 'execute'],
            'Tests',
            { enabled: workspaceRoot, disabledReason: 'Open a workspace folder before running Python tests.' }
        );
    }

    dispose(): void {
        for (const disposable of this.disposables.splice(0)) {
            try {
                disposable.dispose();
            } catch {
                // Disposal is best-effort.
            }
        }
        this.onDidChangeEnabledEmitter.dispose();
        this.subscribed = false;
    }

    protected selectedMainWidget(): unknown {
        if (this.shell && typeof (this.shell as { getCurrentWidget?: unknown }).getCurrentWidget === 'function') {
            return getSelectedMainWidget(this.shell);
        }
        try {
            return this.editorManager?.currentEditor ?? this.editorManager?.activeEditor;
        } catch {
            return undefined;
        }
    }

    protected hasStandalonePythonEditor(): boolean {
        return describePythonEditor(resolveSelectedMainEditor(this.shell, this.editorManager)).ok;
    }

    protected hasSavedPythonFile(): boolean {
        const described = describePythonEditor(resolveSelectedMainEditor(this.shell, this.editorManager));
        return described.ok && described.info.isSavedFile;
    }

    protected hasWorkspaceRoot(): boolean {
        try {
            const service = this.workspaceService as unknown as { tryGetRoots?: () => unknown; roots?: unknown } | undefined;
            if (!service) {
                return false;
            }
            if (typeof service.tryGetRoots === 'function') {
                const roots = service.tryGetRoots();
                if (Array.isArray(roots)) {
                    return roots.length > 0;
                }
            }
            const roots = service.roots;
            return Array.isArray(roots) && roots.length > 0;
        } catch {
            return false;
        }
    }

    protected ensureSubscribed(): void {
        if (this.subscribed) {
            return;
        }
        this.subscribed = true;
        const notify = (): void => {
            this.onDidChangeEnabledEmitter.fire(undefined);
        };
        const subscribe = (eventSource: unknown, eventName: string): void => {
            if (!eventSource || typeof eventSource !== 'object') {
                return;
            }
            try {
                const candidate = eventSource as Record<string, unknown>;
                if (typeof candidate[eventName] !== 'function') {
                    return;
                }
                const disposable = (candidate[eventName] as (listener: () => void) => { dispose?: () => void } | undefined).call(
                    eventSource,
                    notify
                );
                const dispose = disposable?.dispose;
                if (typeof dispose === 'function') {
                    this.disposables.push({ dispose: () => dispose.call(disposable) });
                }
            } catch {
                // Event subscription is best-effort.
            }
        };
        subscribe(this.workspaceService, 'onWorkspaceChanged');
        subscribe(this.shell, 'onDidChangeCurrentWidget');
        subscribe((this.shell as unknown as { mainPanel?: unknown } | undefined)?.mainPanel, 'onDidChangeCurrent');
        subscribe(this.editorManager, 'onCurrentEditorChanged');
        subscribe(this.editorManager, 'onActiveEditorChanged');
    }
}
